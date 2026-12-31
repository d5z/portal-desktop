import { showConfirmation } from '../../desktop/main/app/confirmation';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { app, net, type BrowserWindow } from 'electron';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { MutationQueue } from '../../desktop/main/app/mutations';
import { SettingsStore, type SecretStorage } from '../../desktop/main/app/settings';
import { homeConnection, parseConnection } from '../../desktop/main/chat/connection';
import { homeSessionFile } from '../../desktop/main/app/profile';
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
import { SubagentModelNetwork } from '../../desktop/main/subagent/network';
import * as ready from '../../desktop/main/chat/ready';
import * as resources from '../../desktop/main/app/resources';
import * as runtime from '../../desktop/main/updates/runtime';
import type { PortalState } from '../../desktop/shared/host/portal';
import type { Snapshot } from '../../desktop/shared/types';
import { PortalRuntimeError } from '../../desktop/shared/errors';

vi.mock('../../desktop/main/app/confirmation', () => ({ showConfirmation: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => 'fixture-version' }, net: { fetch: vi.fn() } }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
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

function mockRelayModels() {
  return vi.mocked(net.fetch).mockReset().mockImplementation(async (url) => {
    const route = new URL(String(url)).pathname;
    if (route.endsWith('/api/status')) return Response.json({ name: 'Alice' });
    if (route.endsWith('/models'))
      return Response.json({ object: 'list', data: [{ id: 'glm5.3flash' }] });
    if (route.endsWith('/chat/completions'))
      return new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    throw new Error('Unexpected gateway request');
  });
}

async function relayFixture() {
  const { directory, controller, portal, store } = await createClient();
  const models = mockRelayModels();
  store.connection = null;
  store.settings.workspace = directory;
  const endpoint = 'https://echo.beings.town/Ab9';
  const queue = new MutationQueue();
  const upstream = {
    credential: 'fixture+header/initial=',
    heartId: 'Ab9',
    offline: false,
    conflicted: false,
  };
  const session = {
    version: 1,
    tokens: { subject: 'owner', access: 'access', refresh: 'refresh', expires: 0 },
  };
  await writeFile(
    path.join(directory, homeSessionFile),
    JSON.stringify({
      credential: storage.encryptString(JSON.stringify(session)).toString('base64'),
    }),
  );
  const client = new HomeClient(directory, storage, vi.fn(), async (url) => {
    const route = new URL(String(url)).pathname;
    if (route.endsWith('/native/oauth/token'))
      return Response.json({
        access_token: 'fixture-access',
        token_type: 'Bearer',
        expires_in: 3600,
        being_connection: {
          status: 'ready',
          endpoint,
          heart_being_id: 'Ab9',
          auth_mode: 'relay_header',
          credential: upstream.credential,
        },
      });
    if (route.endsWith('/v1/me'))
      return Response.json({
        user: { id: 'owner' },
        being: { id: 'profile', being_id: 'profile-id' },
        files_enabled: true,
        storage_enabled: true,
        storage: { status: 'ready' },
      });
    if (route.endsWith('/eligibility'))
      return Response.json({ state: 'active', can_redeem: false });
    if (route.endsWith('/onboarding'))
      return Response.json({ status: 'linked', being_id: 'profile-id' });
    if (route.endsWith('/first-use'))
      return Response.json({ version: '1', being_id: 'profile-id', requires_read: false });
    if (route.endsWith('/heart')) {
      if (upstream.offline) return new Response(null, { status: 503 });
      return Response.json({
        configured: true,
        conflicted: upstream.conflicted,
        origin: 'https://echo.beings.town',
        heart_being_id: upstream.heartId,
      });
    }
    throw new Error('Unexpected Home route');
  });
  await client.load();
  const home = new HomeService(
    client,
    { open: vi.fn(), close: vi.fn() },
    () => store.savedConnection,
    ({ desktopAccess }) => {
      store.connectionAllowed = desktopAccess === 'linked' || desktopAccess === 'legacy';
    },
  );
  const verify = vi.fn<typeof fetch>(async (input, init) => {
    expect(input).toBe(endpoint + '/api/status');
    expect(new Headers(init?.headers).get('X-Relay-Secret')).toBe(upstream.credential);
    return Response.json({ being_name: 'Fixture' });
  });
  vi.spyOn(ExternalPortalObserver.prototype, 'conflicts').mockResolvedValue([]);
  vi.spyOn(OrphanPortalRecovery.prototype, 'conflicts').mockResolvedValue([]);
  const start = vi.spyOn(portal, 'start').mockResolvedValue(portal.state);
  vi.spyOn(portal, 'waitReady').mockResolvedValue(undefined);
  const stop = vi.fn(async () => {});
  const restore = installHomeBeingConnection(client, home, store, {
    exclusive: queue.run,
    fetch: verify,
    stopPortal: stop,
    startPortal: (connection) => controller.startHomeConnection(connection, 'automatic'),
  });
  return { client, controller, directory, home, store, queue, upstream, endpoint, verify, models, start, stop, restore };
}

it('cancels a revoked Home launch before a catalog fallback, without pausing the next login', async () => {
  const { client, directory, home, store, queue, upstream, models, start, stop, restore } =
    await relayFixture();
  let finish!: (response: Response) => void;
  models.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  restore();
  await vi.waitFor(() => expect(models).toHaveBeenCalledOnce());
  const signal = models.mock.calls[0][1]?.signal;
  const file = store.settings.portalConfigPath!;
  const before = await readFile(file, 'utf8');
  upstream.conflicted = true;
  await home.refresh();
  expect(store.connection).toBeNull();
  // Even a gateway that finishes despite cancellation cannot trigger a probe.
  finish(new Response(null, { status: 503 }));
  await queue.revision;
  expect(signal?.aborted).toBe(true);
  expect(models).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
  expect(await readFile(file, 'utf8')).toBe(before);
  await expect(readFile(path.join(directory, 'portal-takeover.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  upstream.conflicted = false;
  await client.refreshBeingConnection();
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
});

it('discards a live profile edit revoked between response headers and the final event', async () => {
  const { controller, store, queue, endpoint, start, restore } = await relayFixture();
  restore();
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  await queue.revision;
  const file = store.settings.portalConfigPath!;
  const before = await readFile(file, 'utf8');
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(stream) { body = stream; } }));
  const network = new SubagentModelNetwork(
    () => 'beings://desktop/', String, async () => response, () => store.connection,
  );
  network.save = async (input, request) => {
    await controller.save(input, request);
    return { settings: store.snapshotSettings } as Snapshot;
  };
  const ticket = network.prepare({
    ...store.settings,
    subagentProfile: { action: 'add', endpoint },
    subagentSetup: { provider: 'openai', model: 'new-model', api_key: 'fixture', thinking: 'off' },
  }, store.snapshotSettings);
  const pending = network.handle(new Request(ticket.url, {
    method: 'POST', body: ticket.body, headers: { 'X-Subagent-Access': ticket.key },
  }));
  await vi.waitFor(() => expect(response.bodyUsed).toBe(true));
  store.connectionAllowed = false;
  body.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  body.close();
  expect((await pending).status).toBe(409);
  expect(() => network.result(ticket.key)).toThrow();
  expect(await readFile(file, 'utf8')).toBe(before);
  expect(start).toHaveBeenCalledOnce();
});

it('starts PRE Portal only after Home and Heart agree and rotates its private credential', async () => {
  const { client, home, store, upstream, endpoint, verify, models, start, stop, restore } =
    await relayFixture();
  upstream.heartId = 'ab9';
  restore();
  await vi.waitFor(() => expect(home.state.beingConnection).toBe('unavailable'));
  expect(verify).not.toHaveBeenCalled();
  expect(models).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  upstream.heartId = 'Ab9';
  await client.refreshBeingConnection();
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(home.state).toMatchObject({
    desktopAccess: 'linked',
    localPortalUnavailable: false,
    subagentModelsUnavailable: false,
  });
  expect(start.mock.calls[0][1]).toMatchObject({
    token: '',
    relaySecret: upstream.credential,
    link: endpoint,
  });
  expect(await readFile(store.settings.portalConfigPath!, 'utf8')).not.toContain(
    upstream.credential,
  );
  await client.refreshBeingConnection();
  upstream.credential = 'fixture+header/rotated=';
  await client.refreshBeingConnection();
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  expect(stop).toHaveBeenCalledOnce();
  expect(start.mock.calls[1][1].relaySecret).toBe(upstream.credential);
  expect(models).toHaveBeenLastCalledWith('https://101.132.86.87/llm/Ab9/v1/chat/completions',
    expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer ' + upstream.credential, 'X-Env': 'pre' }),
    }),
  );
  expect(await readFile(store.settings.portalConfigPath!, 'utf8')).not.toContain(upstream.credential);
  await store.load();
  expect(store.savedConnection).toMatchObject({
    token: '',
    relaySecret: upstream.credential,
    link: endpoint,
  });
});

it('keeps a verified relay during a Home outage but stops on a confirmed binding mismatch', async () => {
  const { client, home, store, upstream, endpoint, start, stop, restore } = await relayFixture();
  restore();
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  upstream.offline = true;
  expect((await home.refresh()).desktopAccess).toBe('linked');
  expect(stop).not.toHaveBeenCalled();
  upstream.offline = false;
  upstream.heartId = 'Other';
  await client.refreshBeingConnection();
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(store.savedConnection?.endpoint).toBe(endpoint);
  expect(home.state.desktopAccess).not.toBe('linked');
  expect(start).toHaveBeenCalledOnce();
});

it.each(['refresh', 'library'])(
  'revokes queued approvals on a %s conflict and reconnects after verification',
  async (source) => {
    const { client, home, queue, upstream, start, stop, restore } = await relayFixture();
    restore();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    await queue.revision;
    let release!: () => void;
    const lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    void queue.run(() => lock);
    try {
      await client.refreshBeingConnection();
      await home.refresh();
      expect(queue.pending).toBe(2);
      upstream.conflicted = true;
      if (source === 'library') await expect(home.fileAccess()).rejects.toThrow();
      else await home.refresh();
      upstream.conflicted = false;
    } finally {
      release();
      await queue.revision;
    }
    expect(stop).toHaveBeenCalledOnce();
    expect(home.state.desktopAccess).not.toBe('linked');
    await home.refresh();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(home.state.desktopAccess).toBe('linked');
  },
);

it('retries relay Portal manually and applies model settings only for supported bindings', async () => {
  const { controller, portal, store, directory } = await homeFixture();
  await store.forgetConnection();
  const connection = homeConnection(
    {
      endpoint: 'https://echo.beings.town/alice',
      heart_being_id: 'alice',
      auth_mode: 'relay_header',
      credential: 'fixture+header/only=',
    },
    'account',
  )!;
  await store.save({ ...store.settings, workspace: directory }, true, connection);
  const models = mockRelayModels();
  const start = vi.spyOn(portal, 'start').mockResolvedValue(portal.state);
  vi.spyOn(portal, 'waitReady').mockResolvedValue(undefined);
  await controller.start();
  await controller.start(true);
  expect(await controller.subagentConfig()).toMatchObject({
    enabled: true,
    profiles: [{ selfHosted: true, isDefault: true }],
    model: 'glm5.3flash',
    api_key_configured: true,
  });
  await controller.save({ ...store.settings, portalName: 'new-name' });
  expect(start).toHaveBeenCalledTimes(3);
  expect(start.mock.calls.at(-1)?.[0].portalName).toBe('new-name');
  await controller.save({ ...store.settings, subagentEnabled: false });
  expect((await controller.subagentConfig()).enabled).toBe(false);
  await controller.save({ ...store.settings, subagentEnabled: true });
  expect((await controller.subagentConfig()).enabled).toBe(true);
  expect(start).toHaveBeenCalledTimes(5);
  models.mockClear();
  const unsupported = { ...connection, endpoint: 'https://other.example/alice' };
  await expect(controller.startHomeConnection(unsupported, 'manual')).rejects.toThrow('鉴权');
  expect(models).not.toHaveBeenCalled();
  await expect(readFile(path.join(directory, 'portal-takeover.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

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

it.each([
  ['signed-out', '1.0.0', '', '1.1.0', 'restart'],
  ['signed-out', '1.1.0', '', '1.1.0', 'running'],
  ['signed-out', '1.1.0', '-rc.1', '1.1.0-rc.2', 'restart'],
  ['signed-out', '1.1.0', '-beta.2', '1.1.0-rc.2', 'restart'],
  ['signed-out', '1.1.0', '-rc.2', '1.1.0', 'restart'],
  ['home', '1.1.0', '-beta.2', '1.1.0-beta.2', 'running'],
  ['rollback', '1.0.0', '', '1.1.0', 'restart'],
  ['rollback', '1.1.0', '', '1.1.0', 'running'],
] as const)('checks the running client during %s recovery (%s%s → %s)', async (mode, base, suffix, target, stage) => {
  const { directory, store, controller, background, portal } = await createClient();
  vi.spyOn(app, 'getVersion').mockReturnValue(base);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_SUFFIX', suffix);
  if (mode === 'signed-out') store.connection = null;
  if (mode === 'home') store.connection = { ...store.connection!, homeAccountId: 'account' };
  if (mode === 'rollback') {
    vi.spyOn(runtime.RuntimeUpdater.prototype, 'recover').mockResolvedValue(true);
    vi.spyOn(background, 'installedService', 'get').mockReturnValue({
      label: background.label, root: directory, file: '', existing: false,
    });
    vi.spyOn(background, 'portalState').mockResolvedValue(portal.state);
  }
  const file = path.join(directory, 'client-install.json');
  await writeFile(file, JSON.stringify({ schema: 1, from: '1.0.0', target, services: [], foreground: false }));
  await controller.restoreStartup();
  const result = controller.diagnostics();
  expect(result.client).toMatchObject({ stage, currentVersion: base + suffix, targetVersion: target });
  expect(result.client?.message).toContain(base + suffix);
  expect(result.client?.message).toContain(target);
  if (stage === 'restart') expect(result.client?.message).toContain('重试');
  if (mode === 'rollback') {
    expect(result.runtime.phase).toBe('error');
    expect(result.runtime.message).toContain('已恢复');
  } else {
    expect(result.runtime).toEqual({ phase: stage === 'running' ? 'current' : 'error', message: result.client?.message });
  }
  expect(result.install).toBeNull();
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps a blocked rollback visible across background polls until recovery can retry', async () => {
  const { directory, controller, background, portal } = await createClient();
  const journal = path.join(directory, 'runtime-update.json');
  await writeFile(journal, '{"schema":9}');
  await controller.restoreStartup();
  expect(controller.recoveryBlocked).toBe(true);
  const observe = vi.spyOn(background, 'observe').mockResolvedValue({
    portal: { phase: 'stopped', message: '', logs: [] }, background: background.state, stoppedSince: undefined,
  });
  vi.useFakeTimers();
  const stop = controller.startPolling();
  try {
    await vi.advanceTimersByTimeAsync(2000);
    expect(portal.state.phase).toBe('error');
    expect(observe).not.toHaveBeenCalled();
    await rm(journal);
    vi.spyOn(ready, 'verifyBeingConnection').mockRejectedValue(new Error('offline'));
    await controller.restoreStartup('manual');
    expect(controller.recoveryBlocked).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(observe).toHaveBeenCalledOnce();
  } finally { stop(); }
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
