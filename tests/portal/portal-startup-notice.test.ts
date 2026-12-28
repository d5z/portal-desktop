import { showConfirmation } from '../../desktop/main/app/confirmation';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { app, net, type BrowserWindow } from 'electron';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { MutationQueue } from '../../desktop/main/app/mutations';
import { SettingsStore, type SecretStorage } from '../../desktop/main/app/settings';
import { parseConnection } from '../../desktop/main/chat/connection';
import type { ChatProxy } from '../../desktop/main/chat/proxy';
import { installHomeBeingConnection } from '../../desktop/main/home/being-connection';
import { HomeClient } from '../../desktop/main/home/client';
import { HomeService } from '../../desktop/main/home/service';
import { BackgroundPortal } from '../../desktop/main/portal/background';
import { createPortalController } from '../../desktop/main/portal/controller';
import { ExternalPortalObserver } from '../../desktop/main/portal/external';
import { OrphanPortalRecovery } from '../../desktop/main/portal/orphan';
import { PortalSupervisor } from '../../desktop/main/portal/supervisor';
import { PortalTakeover } from '../../desktop/main/portal/takeover';
import * as ready from '../../desktop/main/chat/ready';
import * as resources from '../../desktop/main/app/resources';
import * as runtime from '../../desktop/main/updates/runtime';
import type { PortalState } from '../../desktop/shared/host/portal';
import { PortalRuntimeError } from '../../desktop/shared/errors';

vi.mock('../../desktop/main/app/confirmation', () => ({ showConfirmation: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => 'fixture-version' }, net: { fetch: vi.fn() } }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const storage: SecretStorage = {
  isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString(),
};

async function createClient(startupNotice?: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-startup-notice-'));
  const errorLog = new ClientErrorLog(directory);
  cleanups.push(async () => { await errorLog.flush(); await rm(directory, { recursive: true, force: true }); });
  const store = new SettingsStore(directory, storage, '/unused/portal');
  store.connection = parseConnection('https://example.org/alice/?token=fixture');
  const portal = new PortalSupervisor(directory);
  const background = new BackgroundPortal(directory);
  const send = vi.fn();
  const controller = await createPortalController({
    directory, binary: '/unused/portal', store, portal, background, errorLog, startupNotice,
    mutations: new MutationQueue(), proxy: { portalStateChanged: vi.fn() } as unknown as ChatProxy,
    window: () => ({
      isDestroyed: () => false,
      webContents: { send, isDestroyed: () => false, mainFrame: { isDestroyed: () => false, detached: false } },
    }) as unknown as BrowserWindow,
    isQuitting: () => false,
    reusePreviousConfig: async () => {
      if (store.connection && store.settings.portalConfigPath) await store.save(store.settings);
    },
    connectionChanged: () => {},
    cleanup: async () => {}, quit: () => {}, resumeAfterFailedShutdown: async () => {},
  });
  return { directory, controller, store, portal, background, send, errorLog };
}

it('keeps direct Portal permissions private through config reuse, verification and startup', async () => {
  const { directory, store, controller, portal, background } = await createClient();
  const config = path.join(directory, 'imported.toml');
  await writeFile(config, '[subagent]\nenabled=false\n');
  const previous = { permissionMode: 'supervised', allowExec: false } as const;
  const next = { permissionMode: 'full-access', allowExec: true } as const;
  await store.save({ ...store.settings, ...previous, workspace: directory, portalConfigPath: config, backgroundEnabled: false });
  const disk = async () => JSON.parse(await readFile(path.join(directory, 'connection.json'), 'utf8')).settings;
  const checkPending = async () => {
    expect(store.settings).toMatchObject(next);
    expect(store.effectivePermissions).toEqual(previous);
    expect(await disk()).toMatchObject(previous);
  };
  const verify = vi.spyOn(ready, 'verifyBeingConnection').mockImplementation(checkPending);
  verify.mockImplementationOnce(async () => {
    await checkPending();
    throw new Error('connection verification failed');
  });
  vi.spyOn(PortalTakeover.prototype, 'run').mockImplementation(async (_connection, _intent, start) => { await start(false); return true; });
  const start = vi.spyOn(portal, 'start').mockResolvedValue(portal.state);
  vi.spyOn(portal, 'waitReady').mockImplementation(checkPending);
  vi.spyOn(background, 'portalState').mockResolvedValue(portal.state);

  const save = () => controller.save({ ...store.settings, ...next });
  await expect(save()).rejects.toThrow('connection verification failed');
  expect(start).not.toHaveBeenCalled();
  expect(store.settings).toMatchObject(previous);
  expect(store.effectivePermissions).toEqual(previous);
  expect(await disk()).toMatchObject(previous);

  await save();
  expect(verify).toHaveBeenCalledTimes(2);
  expect(portal.waitReady).toHaveBeenCalledOnce();
  expect(store.effectivePermissions).toEqual(next);
  expect(await disk()).toMatchObject(next);
});

async function fixture(startupNotice?: string) {
  const client = await createClient(startupNotice);
  vi.mocked(net.fetch).mockRejectedValue(new TypeError('fetch failed'));
  await client.controller.restoreStartup();
  expect(client.controller.notice).toContain('无法验证 Being 连接');
  return client;
}

async function homeFixture() {
  const client = await createClient();
  const { directory, store } = client;
  const home = { ...store.connection!, homeAccountId: 'account', authMode: 'loom_token' as const };
  await store.save({ ...store.settings, workspace: directory }, true, home);
  await writeFile(store.settings.portalConfigPath!, '[subagent]\nenabled=false\nmodel_source="custom"\n[subagent.model]\nprovider="openai"\nmodel="saved"\n');
  vi.spyOn(ExternalPortalObserver.prototype, 'conflicts').mockResolvedValue([]);
  vi.spyOn(OrphanPortalRecovery.prototype, 'conflicts').mockResolvedValue([]);
  return { ...client, home };
}

it('retains the native Home startup failure when a background check also fails', async () => {
  const { directory, controller, home, portal, errorLog, background } = await homeFixture();
  const file = path.join(directory, '.portal-ready.json');
  const cause = Object.assign(new Error('access denied'), { code: 'EACCES', syscall: 'unlink', path: file });
  const failure = new PortalRuntimeError('ready-file-unavailable', { path: file, cause });
  vi.spyOn(portal, 'start').mockRejectedValue(failure);
  await expect(controller.startHomeConnection(home, 'automatic')).rejects.toThrow(failure.message);
  expect(controller.notice).toBe(failure.message);
  await errorLog.flush();
  const errors = await readFile(errorLog.file, 'utf8');
  for (const field of ['"code":"EACCES"', '"syscall":"unlink"', JSON.stringify(file)]) expect(errors).toContain(field);
  vi.spyOn(background, 'observe').mockRejectedValue(new Error('background unavailable'));
  vi.useFakeTimers();
  const stop = controller.startPolling();
  try {
    await vi.advanceTimersByTimeAsync(1000);
    expect(background.observe).toHaveBeenCalledOnce();
    expect(portal.state.message).toBe(failure.message);
  } finally { stop(); }
});

it('pauses automatic Home launches after an early exit but lets Start retry and clear the warning', async () => {
  const { directory, controller, home, portal } = await homeFixture();
  vi.mocked(net.fetch).mockResolvedValueOnce(Response.json({ name: 'alice' }));
  const start = vi.spyOn(portal, 'start').mockResolvedValue(portal.state);
  vi.spyOn(portal, 'waitReady').mockRejectedValueOnce(new Error('early exit')).mockResolvedValue(undefined);

  const record = path.join(directory, 'portal-takeover.json');
  await expect(controller.startHomeConnection(home, 'automatic')).rejects.toThrow('early exit');
  expect(portal.state).toMatchObject({ phase: 'error', managed: false, beingEndpoint: home.endpoint });
  expect(controller.notice).toContain('启动未完成');
  expect(JSON.parse(await readFile(record, 'utf8'))).toMatchObject({ phase: 'blocked', identity: 'example.org/alice' });
  await expect(controller.startHomeConnection(home, 'automatic')).rejects.toThrow('启动已暂停');
  expect(start).toHaveBeenCalledOnce();
  expect(controller.notice).toBeTruthy();

  await controller.start();
  expect(start).toHaveBeenCalledTimes(2);
  expect(controller.notice).toBeUndefined();
  expect(controller.diagnostics().takeover).toBe('');
  await expect(readFile(record, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each([true, false])('clears a blocked Home launch only when the previous engine recovers (recovered=%s)', async recovered => {
  const { directory, controller, store, portal } = await homeFixture();
  vi.spyOn(ready, 'verifyBeingConnection').mockResolvedValue(undefined);
  vi.spyOn(portal, 'managing', 'get').mockReturnValueOnce(true).mockReturnValue(false);
  const start = vi.spyOn(portal, 'start').mockResolvedValue(portal.state);
  const check = vi.spyOn(portal, 'waitReady').mockRejectedValueOnce(new Error('candidate failed'));
  if (recovered) check.mockResolvedValueOnce(undefined);
  else check.mockRejectedValueOnce(new Error('rollback failed'));
  await expect(controller.save({ ...store.settings, subagentEnabled: true })).rejects.toThrow('candidate failed');
  expect(start).toHaveBeenCalledTimes(2);
  const record = path.join(directory, 'portal-takeover.json');
  if (recovered) {
    await expect(readFile(record)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(controller.notice).toBeUndefined();
  } else {
    expect(JSON.parse(await readFile(record, 'utf8')).phase).toBe('blocked');
    expect(controller.notice).toBeTruthy();
  }
});

it.each([
  ['example.org/alice', 'blocked', true],
  ['example.org/bob', 'blocked', false],
  ['example.org/alice', 'starting', false],
] as const)('Home logout clears only a blocked takeover for the signed-out Being (%s, %s)', async (identity, phase, cleared) => {
  const { directory, controller, store } = await createClient();
  store.connection = { ...store.connection!, homeAccountId: 'account', authMode: 'loom_token' };
  store.connectionAllowed = false;
  const record = path.join(directory, 'portal-takeover.json');
  const contents = JSON.stringify({ schema: 1, identity, phase, replacing: true, message: 'paused' });
  await writeFile(record, contents);
  const client = new HomeClient(directory, storage, vi.fn());
  const home = new HomeService(client, { open: vi.fn(), close: vi.fn() }, () => store.savedConnection, vi.fn());
  installHomeBeingConnection(client, home, store, {
    fetch: vi.fn(),
    stopPortal: async connection => { if (connection) await controller.clearLogoutFailure(connection); },
  });
  expect((await home.action('logout')).error).toBeUndefined();
  expect(store.savedConnection).toBeNull();
  if (cleared) await expect(readFile(record, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  else expect(await readFile(record, 'utf8')).toBe(contents);
});

it.each([false, true])('classifies the same bundle validation failure using the installation handoff (%s)', async handoff => {
  const { directory, controller, errorLog } = await fixture();
  if (handoff) await writeFile(path.join(directory, 'client-install.json'), JSON.stringify({
    schema: 1, from: '1.0.0', target: '1.1.0', services: [], foreground: false,
  }));
  vi.spyOn(ready, 'verifyBeingConnection').mockResolvedValue(undefined);
  vi.spyOn(resources, 'isPackagedClient').mockReturnValue(true);
  vi.spyOn(PortalTakeover.prototype, 'run').mockImplementation(async (_connection, _intent, start) => { await start(false); return true; });
  vi.spyOn(runtime, 'loadRuntimeBundle').mockRejectedValue(new Error('安装包内 Portal 校验失败。'));
  const title = handoff ? 'Portal 更新未完成' : '本地 Portal 启动未完成';
  await controller.restoreStartup();
  expect(showConfirmation).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ title }));
  await errorLog.flush();
  const log = await readFile(errorLog.file, 'utf8');
  expect(log).toContain(JSON.stringify(title));
  expect(log).toContain('校验客户端附带的 Portal');
  if (handoff) expect(log).toContain('"fromClientVersion":"1.0.0"');
});

it('clears the startup connection warning before a recovered background Portal notifies the renderer', async () => {
  const { controller, store, portal, background, send } = await fixture();
  const observe = vi.spyOn(background, 'observe').mockResolvedValue({
    portal: { phase: 'connected', beingEndpoint: store.connection!.endpoint, message: '已连接', logs: [] },
    background: background.state, stoppedSince: undefined,
  });
  send.mockImplementation(() => expect(controller.notice).toBeUndefined());
  vi.useFakeTimers();
  const stop = controller.startPolling();
  try {
    await vi.advanceTimersByTimeAsync(1000);
    expect(observe).toHaveBeenCalledOnce();
    expect(portal.state.phase).toBe('connected');
    expect(send).toHaveBeenCalledWith('beings:portal-state', expect.objectContaining({ phase: 'connected' }));
    portal.emit('state', { ...portal.state, phase: 'reconnecting' });
    expect(controller.notice).toBeUndefined();
  } finally { stop(); }
});

it('reports a normal startup failure with its stage and file in the log and a short startup notice', async () => {
  const { controller, errorLog } = await fixture();
  vi.spyOn(ready, 'verifyBeingConnection').mockResolvedValue(undefined);
  const file = path.join(errorLog.directory, 'missing-service.json');
  vi.spyOn(PortalTakeover.prototype, 'run').mockImplementation(async () => {
    await readFile(file);
    return true;
  });
  await controller.restoreStartup('manual');
  expect(showConfirmation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    title: '本地 Portal 启动未完成', message: '所需文件不存在，请检查配置后重试。',
  }));
  await errorLog.flush();
  const detail = await readFile(errorLog.file, 'utf8');
  for (const text of ['[portal-startup]', '检查旧实例与服务接管记录', '"intent":"manual"', `"clientVersion":"${app.getVersion()}"`,
    '"code":"ENOENT"', '"syscall":"open"', JSON.stringify(file)]) expect(detail).toContain(text);
});

it('retains the warning until the same Being is connected and preserves unrelated startup notices', async () => {
  const { controller, store, portal } = await fixture('其他配置需要处理');
  const state: PortalState = { phase: 'running', beingEndpoint: store.connection!.endpoint, message: '运行中', logs: [] };
  portal.emit('state', state);
  expect(controller.notice).toContain('无法验证 Being 连接');
  portal.emit('state', { ...state, phase: 'connected', beingEndpoint: 'https://example.org/other' });
  expect(controller.notice).toContain('无法验证 Being 连接');
  portal.emit('state', { ...state, phase: 'connected' });
  expect(controller.notice).toBe('其他配置需要处理');
});

it('logs connection checks and real state changes without duplicating polling or engine output', async () => {
  const { portal, store, errorLog } = await fixture();
  const state: PortalState = { phase: 'reconnecting', beingEndpoint: store.connection!.endpoint,
    pid: 123, managed: true, message: 'Relay 正在重试', logs: ['private engine output'] };
  portal.emit('state', state);
  portal.emit('state', { ...state, logs: ['more engine output'] });
  portal.emit('state', { ...state, phase: 'connected', message: '已连接' });
  await errorLog.flush();
  const log = await readFile(errorLog.runtimeFile, 'utf8');
  expect(log).toContain('[portal-being-check]');
  expect(log).toContain('"stage":"request"');
  expect(log.match(/\[portal-state-change\]/g)).toHaveLength(2);
  expect(log).toContain('"pid":123');
  expect(log).not.toMatch(/private engine output|more engine output|\?token=/);
});

it('captures an error summary once per state change while engine logs keep arriving', async () => {
  const { portal, store, errorLog } = await fixture();
  const report = vi.spyOn(errorLog, 'report');
  const state: PortalState = { phase: 'error', beingEndpoint: store.connection!.endpoint,
    pid: 123, managed: true, message: 'Relay 拒绝了 Portal 握手，仍在自动重试。', logs: ['first rejection'] };
  portal.emit('state', state);
  portal.emit('state', { ...state, logs: ['first rejection', 'retry scheduled'] });
  portal.emit('state', { ...state, logs: ['first rejection', 'retry scheduled', 'more output'] });
  expect(report.mock.calls.filter(([context]) => context === 'portal-runtime')).toEqual([
    ['portal-runtime', 'first rejection'],
  ]);
  portal.emit('state', { ...state, pid: 456, logs: ['new process rejection'] });
  expect(report.mock.calls.filter(([context]) => context === 'portal-runtime')).toHaveLength(2);
});
