import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { PortalSupervisor } from '../../desktop/main/portal/supervisor';
import * as foreground from '../../desktop/main/portal/foreground-record';
import * as status from '../../desktop/main/portal/status';
import { portalConfig } from '../../desktop/main/portal/config';
import { homeConnection, parseConnection } from '../../desktop/main/chat/connection';
import type { Settings } from '../../desktop/shared/types';

const settings: Settings = { endpoint: '', being: '', hasToken: true, workspace: os.tmpdir(), portalBinary: process.execPath, portalName: 'test-portal', autoStart: false, allowExec: false, kitsEnabled: false };
beforeAll(async () => {
  // Each macOS profile stages a private executable. Spawn is mocked, so avoid copying Node every time.
  if (process.platform !== 'darwin') return;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portal-stub-'));
  settings.portalBinary = path.join(dir, 'heart-portal');
  await writeFile(settings.portalBinary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  return () => rm(dir, { recursive: true, force: true });
});
const connection = parseConnection('https://example.org/alice/?token=private-token');
const relay = homeConnection({
  endpoint: 'https://echo.beings.town/A_b9', heart_being_id: 'A_b9',
  auth_mode: 'relay_header', credential: 'fixture+/%&=secret',
}, 'owner')!;
const directories: string[] = [];
afterEach(async () => { vi.useRealTimers(); for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture(Supervisor = PortalSupervisor) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beings-portal-')); directories.push(dir);
  const children: any[] = [];
  const spawn = vi.fn(() => {
    const child = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    child.kill.mockImplementation(() => { queueMicrotask(() => child.emit('exit', 0)); return true; });
    children.push(child); return child;
  });
  const portal = new Supervisor(dir, spawn as any);
  return { dir, portal, spawn, children };
}
describe('Portal supervision', () => {
  it('passes only the validated CN instance URL in the environment and the credential over stdin', async () => {
    vi.resetModules();
    vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', 'cn');
    try {
      const { homeConnection } = await import('../../desktop/main/chat/connection');
      const { PortalSupervisor } = await import('../../desktop/main/portal/supervisor');
      const f = await fixture(PortalSupervisor);
      const endpoint = 'https://api.beings.global/ZoneA/Case%7eSensitive/';
      const credential = 'fixture+/%&=secret';
      const cn = homeConnection({ endpoint, heart_being_id: 'A_b9', auth_mode: 'relay_header', credential }, 'owner')!;
      await f.portal.start(settings, cn, { HEART_PORTAL_RELAY_ENDPOINT: 'wss://example.org/_relay', HEART_PORTAL_HEART_ID: 'other' });
      const call = f.spawn.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
      expect(call[2].env).toMatchObject({
        PORTAL_CONNECT_LINK: endpoint, HEART_PORTAL_RELAY_STDIN: '1', HEART_PORTAL_RELAY_SUBAGENT: '1',
        HEART_PORTAL_DEFAULT_KITS_DIR: path.join(os.homedir(), '.heart-portal-cn', 'kits'),
        HEART_PORTAL_DEFAULT_WORKSPACE: settings.workspace,
        HEART_PORTAL_MODEL_ENV: 'cn',
        HEART_PORTAL_HEART_ID: 'A_b9',
        HEART_PORTAL_RELAY_ENDPOINT: 'wss://api.beings.global/A_b9/_relay',
      });
      expect(JSON.stringify(call)).not.toContain(credential);
      expect(f.children[0].stdin.read().toString()).toBe(credential + '\n');
      await f.portal.stop();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
  it('sends the Home relay credential only on each new child’s private stdin', async () => {
    const f = await fixture();
    await f.portal.start(settings, relay, { PORTAL_CONNECT_LINK: connection.link, HEART_PORTAL_RELAY_STDIN: '0',
      HEART_PORTAL_RELAY_ENDPOINT: 'wss://api.beings.global/A_b9/_relay', HEART_PORTAL_HEART_ID: 'other' });
    const checkLaunch = (index: number) => {
      const call = f.spawn.mock.calls[index] as unknown as [string, string[], { env: NodeJS.ProcessEnv; stdio: string[] }];
      expect(call[2].stdio).toEqual(['pipe', 'pipe', 'pipe']);
      expect(call[2].env.PORTAL_CONNECT_LINK).toBe(relay.endpoint);
      expect(call[2].env.HEART_PORTAL_RELAY_STDIN).toBe('1');
      expect(call[2].env.HEART_PORTAL_RELAY_SUBAGENT).toBe('1');
      expect(call[2].env.HEART_PORTAL_RELAY_ENDPOINT).toBeUndefined();
      expect(call[2].env.HEART_PORTAL_HEART_ID).toBeUndefined();
      expect(JSON.stringify(call).includes(relay.relaySecret)).toBe(false);
      const child = f.children[index];
      expect(child.stdin.writableEnded).toBe(true);
      expect(child.stdin.read().toString()).toBe(relay.relaySecret + '\n');
    };
    checkLaunch(0);
    expect(await readFile(path.join(f.dir, 'desktop-portal.toml'), 'utf8')).not.toContain(relay.relaySecret);
    f.children[0].stderr.write(relay.relaySecret + '\n');
    expect(f.portal.state.logs).toEqual(['[redacted]']);
    vi.useFakeTimers();
    f.children[0].emit('exit', 1);
    await vi.advanceTimersByTimeAsync(5000);
    checkLaunch(1);
    f.children[0].stdin.emit('error', Object.assign(new Error(relay.relaySecret), { code: 'EPIPE' }));
    expect(f.portal.state).toMatchObject({ phase: 'starting', logs: [] });
    f.children[1].emit('exit', 0);
    await f.portal.stop();
  });
  it('rejects a relay credential outside a supported Home binding before spawning', async () => {
    const f = await fixture();
    await expect(f.portal.start(settings, { ...relay, homeAccountId: undefined })).rejects.toThrow();
    await expect(f.portal.start(settings, { ...relay, endpoint: 'https://example.org/A_b9' })).rejects.toThrow();
    expect(f.spawn).not.toHaveBeenCalled();
  });
  it('stops a revoked Home startup before spawning or during readiness checks', async () => {
    const f = await fixture();
    const preparing = new AbortController();
    const launch = f.portal.start(settings, relay, {}, preparing.signal);
    preparing.abort();
    await expect(launch).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.spawn).not.toHaveBeenCalled();
    const checking = new AbortController();
    await f.portal.start(settings, relay, {}, checking.signal);
    const ready = f.portal.waitReady();
    checking.abort();
    await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.portal.managing).toBe(false);
    expect(f.spawn).toHaveBeenCalledOnce();
  });
  it('starts each Windows child with no previous readiness file for readers to hold open', async () => {
    const f = await fixture();
    const previous = path.join(f.dir, '.portal-ready.json');
    const start = f.spawn.getMockImplementation()!;
    const observed: boolean[] = [];
    f.spawn.mockImplementation(() => {
      observed.push(existsSync(previous));
      return start();
    });
    const platform = process.platform;
    const record = vi.spyOn(foreground, 'saveForegroundRecord').mockImplementation(() => {});
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await writeFile(previous, JSON.stringify({ pid: 12345, nonce: 'old' }));
      await f.portal.start(settings, connection);
      const env = (f.spawn.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }])[2].env;
      expect(env.HEART_PORTAL_READY_FILE).toBe(previous);
      await writeFile(previous, JSON.stringify({ pid: 12345, nonce: env.HEART_PORTAL_READY_NONCE }));
      vi.useFakeTimers();
      f.children[0].emit('exit', 0);
      await vi.advanceTimersByTimeAsync(5000);
      f.children[1].emit('exit', 0);
      expect(observed).toEqual([false, false]);
      await mkdir(previous, { recursive: true });
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.spawn).toHaveBeenCalledTimes(2);
      expect(f.portal.managing).toBe(false);
      expect(f.portal.state.phase).toBe('error');
      await expect(f.portal.start(settings, connection)).rejects.toMatchObject({ reason: 'ready-file-unavailable' });
      expect(f.portal.managing).toBe(false);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      record.mockRestore();
      await f.portal.stop();
    }
  });
  it('rejects an exit during the last readiness read without promising a retry', { timeout: 15_000 }, async () => {
    const f = await fixture();
    await f.portal.start(settings, connection);
    const phases: string[] = [];
    f.portal.on('state', state => phases.push(state.phase));
    vi.useFakeTimers();
    const read = vi.spyOn(status, 'readPortalReady').mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 2000);
      f.children[0].emit('exit', 1);
      return true;
    });
    try {
      await Promise.all([
        expect(f.portal.waitReady()).rejects.toThrow('启动检查期间退出'),
        vi.advanceTimersByTimeAsync(100),
      ]);
      expect(phases).not.toContain('reconnecting');
      expect(f.portal.managing).toBe(false);
    } finally { read.mockRestore(); }
  });
  it('keeps previous Being output out of a failed foreground launch', { timeout: 15_000 }, async () => {
    const f = await fixture();
    f.portal.state = { phase: 'stopped', beingEndpoint: 'https://example.org/previous', message: '', logs: ['previous output'] };
    await f.portal.start(settings, connection);
    f.children[0].stderr.write('new launch failed\n');
    f.children[0].emit('exit', 1);
    await expect(f.portal.waitReady()).rejects.toThrow();
    expect(f.portal.state.logs).toEqual(['new launch failed']);
  });
  it('isolates managed interpreters from developer shell settings and keeps the project PATH', async () => {
    const f = await fixture();
    const overrides = {
      PYTHONHOME: '/missing', PYTHONPATH: '/outside', PYTHONUSERBASE: '/outside',
      PYTHONEXECUTABLE: '/missing/python', PYTHONPLATLIBDIR: 'lib64',
      VIRTUAL_ENV: '/outside', NODE_OPTIONS: '--require=/missing', NODE_PATH: '/outside',
    };
    try {
      for (const [key, value] of Object.entries(overrides)) vi.stubEnv(key, value);
      vi.stubEnv('HEART_PORTAL_MODEL_ENV', 'cn');
      vi.stubEnv('HEART_PORTAL_WORKSPACE', '/other-workspace');
      vi.stubEnv('HEART_PORTAL_DEFAULT_WORKSPACE', '/other-default');
      vi.stubEnv('HEART_PORTAL_DEFAULT_KITS_DIR', '/other-kits');
      await f.portal.start(settings, connection, { HEART_PORTAL_RUNTIME_DIR: f.dir });
      const [, , options] = f.spawn.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }];
      for (const key of Object.keys(overrides)) expect(options.env[key]).toBeUndefined();
      expect(options.env.PYTHONNOUSERSITE).toBe('1');
      expect(options.env.HEART_PORTAL_RUNTIME_DIR).toBe(f.dir);
      expect(options.env.HEART_PORTAL_MODEL_ENV).toBe('pre');
      expect(options.env.HEART_PORTAL_WORKSPACE).toBeUndefined();
      expect(options.env.HEART_PORTAL_DEFAULT_WORKSPACE).toBe(settings.workspace);
      expect(options.env.HEART_PORTAL_DEFAULT_KITS_DIR).toBe(path.join(os.homedir(), '.heart-portal', 'kits'));
      expect(options.env.PATH!.split(path.delimiter).slice(0, 2)).toEqual([
        path.join(f.dir, process.platform === 'win32' ? 'python' : 'python/bin'),
        path.join(f.dir, 'node/bin'),
      ]);
      expect(process.env.NODE_OPTIONS).toBe(overrides.NODE_OPTIONS);
    } finally {
      vi.unstubAllEnvs();
      // The fake PID must never reach Windows taskkill.
      f.children[0]?.emit('exit', 0);
      await f.portal.stop();
    }
  });
  it('batches log snapshots without losing lines and flushes them on a state transition', async () => {
    const f = await fixture();
    await f.portal.start(settings, connection);
    vi.useFakeTimers();
    const states = vi.fn(), logs = vi.fn();
    f.portal.on('state', states); f.portal.on('log', logs);
    try {
      for (let i = 0; i < 100; i++) f.children[0].stdout.write(`line ${i}\n`);
      expect(logs).toHaveBeenCalledTimes(100);
      expect(f.portal.state.logs).toHaveLength(100);
      expect(states).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(250);
      expect(states).toHaveBeenCalledTimes(1);
      f.children[0].stdout.write('last line\n');
      f.children[0].emit('exit', 0);
      expect(states).toHaveBeenCalledTimes(2);
      expect(states.mock.calls[1][0]).toMatchObject({ phase: 'reconnecting', logs: expect.arrayContaining(['last line']) });
      await vi.advanceTimersByTimeAsync(250);
      expect(states).toHaveBeenCalledTimes(2);
    } finally { await f.portal.stop(); }
  }, 15_000);
  it('reuses an existing config without overwriting tools or environment', async () => {
    const f = await fixture();
    const config = path.join(f.dir, 'existing.toml');
    const source = 'workspace = "/existing"\n[tools]\nscreenshot = true\n[security]\nexec_allowlist = ["git"]\n';
    await writeFile(config, source);
    await f.portal.start({ ...settings, portalConfigPath: config, portalEnvironmentPath: '/custom/bin:/usr/bin' }, connection,
      { TOOL_FIXTURE_SETTING: 'preserved', HEART_PORTAL_SUPERVISED: '0', HEART_PORTAL_RELAY_STDIN: '1', HEART_PORTAL_RELAY_SUBAGENT: '1' });
    const call = f.spawn.mock.calls[0] as unknown as [string, string[], any];
    expect(call[1]).toContain(config);
    expect(call[1]).toEqual(['--config', expect.any(String), '--name', settings.portalName,
      '--exec-enabled', 'false', '--kits-enabled', 'false', '--permission-mode', 'supervised']);
    if (process.platform === 'win32') expect(call[2].env.PATH.split(';')[0]).toBe('/custom/bin:/usr/bin');
    else expect(call[2].env.PATH).toBe('/custom/bin:/usr/bin');
    expect(call[2].env.TOOL_FIXTURE_SETTING).toBe('preserved');
    expect(call[2].env.PORTAL_CONNECT_LINK).toBe(connection.link);
    expect(call[2].env.HEART_PORTAL_RELAY_STDIN).toBeUndefined();
    expect(call[2].env.HEART_PORTAL_RELAY_SUBAGENT).toBeUndefined();
    expect(call[2].stdio[0]).toBe('ignore');
    expect(f.children[0].stdin.writableEnded).toBe(false);
    expect(call[2].env.HEART_PORTAL_SUPERVISED).toBe('1');
    expect(call[2].env.HEART_PORTAL_CLIENT_FILE).toBe(path.join(f.dir, '.portal-client.json'));
    expect(await readFile(config, 'utf8')).toBe(source);
    await expect(readFile(path.join(f.dir, 'desktop-portal.toml'))).rejects.toThrow();
    f.children[0].emit('exit', 0); await f.portal.stop();
  });
  it.skipIf(process.platform === 'win32')('writes scoped config, keeps secrets off argv, ignores log spoofing, reads structured status and stops only its child', async () => {
    const f = await fixture();
    await f.portal.start(settings, connection); await f.portal.start(settings, connection);
    expect(f.portal.state).toMatchObject({ portalName: settings.portalName, beingEndpoint: connection.endpoint });
    expect(f.spawn).toHaveBeenCalledTimes(1);
    const call = f.spawn.mock.calls[0] as unknown as [string, string[], any];
    expect(call[1].join(' ')).not.toContain(connection.token);
    expect(call[2].env.PORTAL_CONNECT_LINK).toBe(connection.link);
    expect(call[2].env.HEART_PORTAL_SUPERVISED).toBe('1');
    expect(call[2].shell).toBe(false);
    const toml = await readFile(path.join(f.dir, 'desktop-portal.toml'), 'utf8');
    expect(toml).toContain('exec = false'); expect(toml).not.toContain(connection.token);
    const child = f.children[0];
    child.stdout.write('Portal relay hand'); expect(f.portal.state.phase).toBe('starting');
    child.stdout.write('shake OK — starting MCP server\n'); expect(f.portal.state.phase).toBe('starting');
    const status = { schema: 1, pid: child.pid, nonce: call[2].env.HEART_PORTAL_STATUS_NONCE, boot_id: 'test-boot', sequence: 1, state: 'connected', updated_at_ms: Date.now() };
    await writeFile(call[2].env.HEART_PORTAL_STATUS_FILE, JSON.stringify(status));
    await vi.waitFor(() => expect(f.portal.state.phase).toBe('connected'), { timeout: 2500 });
    expect(f.portal.state).toMatchObject({ pid: child.pid, managed: true, runtimePath: f.dir, conflict: false });
    const unchanged = vi.fn(); f.portal.on('state', unchanged);
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(unchanged).not.toHaveBeenCalled();
    f.portal.off('state', unchanged);
    child.stdout.write('private-'); child.stdout.write('token\n');
    expect(f.portal.state.logs.join('\n')).not.toContain('private-token');
    child.stdout.write('relay session error after 20s: retry in 2s\n'); expect(f.portal.state.phase).toBe('connected');
    await writeFile(call[2].env.HEART_PORTAL_STATUS_FILE, JSON.stringify({ ...status, sequence: 2, state: 'retrying' }));
    await vi.waitFor(() => expect(f.portal.state.phase).toBe('reconnecting'), { timeout: 2500 });
    await f.portal.stop(); expect(f.portal.state.phase).toBe('stopped');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });
  it('restarts after controlled exits without waiting for inherited pipes and cancels pending restarts on stop', async () => {
    const f = await fixture(); await f.portal.start(settings, connection); vi.useFakeTimers();
    f.children[0].emit('exit', 0);
    expect(f.portal.state.phase).toBe('reconnecting');
    expect(f.children[0].stdout.destroyed).toBe(true);
    await vi.advanceTimersByTimeAsync(5000); expect(f.spawn).toHaveBeenCalledTimes(2);
    f.children[1].emit('exit', 0); await f.portal.stop();
    await vi.advanceTimersByTimeAsync(10000); expect(f.spawn).toHaveBeenCalledTimes(2);
  });
  it('fails an upgrade startup check after the first exit and cancels its pending restart', async () => {
    const f = await fixture(); await f.portal.start(settings, connection);
    f.children[0].emit('exit', 1);
    await expect(f.portal.waitReady()).rejects.toThrow('启动检查期间退出');
    expect(f.portal.managing).toBe(false);
    expect(f.portal.state.phase).toBe('stopped');
    expect(f.spawn).toHaveBeenCalledTimes(1);
  });
  it.each([1, 73])('does not retry an instance conflict returned with exit code %s', async code => {
    const f = await fixture(); await f.portal.start(settings, connection); vi.useFakeTimers();
    f.children[0].stderr.write('another Portal instance is already running for this relay/Being\n');
    f.children[0].emit('exit', code);
    expect(f.portal.state.phase).toBe('external');
    await vi.advanceTimersByTimeAsync(60000); expect(f.spawn).toHaveBeenCalledTimes(1);
    expect(f.children[0].kill).not.toHaveBeenCalled();
  });
  it('caps rapid crash recovery and log memory', async () => {
    const f = await fixture(); await f.portal.start(settings, connection); vi.useFakeTimers();
    f.children[0].stdout.write(Array.from({ length: 400 }, (_, i) => `line ${i}\n`).join(''));
    expect(f.portal.state.logs).toHaveLength(300);
    for (let i = 0; i < 6; i++) { f.children[i].emit('exit', 1); await vi.advanceTimersByTimeAsync(5000); }
    expect(f.portal.state.phase).toBe('error'); expect(f.spawn).toHaveBeenCalledTimes(6);
  });
  it.skipIf(process.platform === 'win32')('reports an unconfirmed stop instead of hanging or claiming success', async () => {
    const f = await fixture();
    await f.portal.start(settings, connection);
    f.children[0].kill.mockImplementation(() => false);
    vi.useFakeTimers();
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      const result = expect(f.portal.stop()).rejects.toThrow('not confirmed');
      await vi.advanceTimersByTimeAsync(18_000);
      await result;
      expect(f.portal.state.phase).toBe('error');
    } finally { kill.mockRestore(); f.children[0].emit('exit', 0); }
  });
  it('escapes Windows workspace paths for TOML', () => {
    expect(portalConfig({ ...settings, workspace: 'C:\\Users\\me\\中文 "space"' })).toContain('workspace = "C:\\\\Users\\\\me\\\\中文 \\"space\\""');
  });
});
