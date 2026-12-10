import { afterEach, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BackgroundPortal, type Command } from '../desktop/main/portal/background';
import { RuntimeUpdater, digest, restoreRuntimeMode, type RuntimeBundle } from '../desktop/main/updates/runtime';
import { parseConnection } from '../desktop/main/chat/connection';
import type { Settings } from '../desktop/shared/types';
import { portalConfig } from '../desktop/main/portal/supervisor';
import { ClientInstall } from '../desktop/main/updates/client-install';
import { PortalTakeover } from '../desktop/main/portal/takeover';
import { ClientErrorLog } from '../desktop/main/app/error-log';
import { createLogArchive } from '../desktop/main/app/log-archive';
import { strFromU8, unzipSync } from 'fflate';
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});
vi.mock('../desktop/main/portal/file-operations', async importOriginal => ({
  ...await importOriginal<typeof import('../desktop/main/portal/file-operations')>(),
  removeFile: rm,
}));
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture(platform: 'darwin' | 'win32' = 'darwin') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'town-upgrade-')); dirs.push(root);
  const profile = path.join(root, 'profile');
  const calls: string[] = []; let loaded = false, disabled = false;
  const run: Command = async (_file, args) => {
    const script = platform === 'win32' ? Buffer.from(args.at(-1)!, 'base64').toString('utf16le') : args.join(' ');
    calls.push(script);
    if (platform === 'win32') {
      if (script.includes('[Console]::In.ReadToEnd()')) return 'preserved-dpapi';
      if (script.includes('Disable-ScheduledTask')) { disabled = true; loaded = false; }
      if (script.includes('Enable-ScheduledTask')) { disabled = false; loaded = true; }
      if (script.includes('ConvertTo-Json')) return JSON.stringify({ enabled: !disabled, running: loaded, pid: loaded ? 1234 : undefined });
    } else {
      if (args[0] === 'print-disabled') return disabled ? `"${background.label}" => disabled` : '';
      if (args[0] === 'print') { if (!loaded) throw new Error('not loaded'); return 'state = running\npid = 1234'; }
      if (args[0] === 'disable') disabled = true;
      if (args[0] === 'enable') disabled = false;
      if (args[0] === 'bootstrap') {
        if (disabled) throw new Error('launchctl (5): Bootstrap failed: 5: Input/output error');
        loaded = true;
      }
      if (args[0] === 'bootout') loaded = false;
    }
    return '';
  };
  // Commands are mocked; stage fixture bytes instead of copying the host's Node binary.
  const oldBinary = path.join(root, 'old-engine');
  await writeFile(oldBinary, 'old executable');
  await chmod(oldBinary, 0o700);
  const settings: Settings = { endpoint: '', being: '', hasToken: true, portalName: 'test', portalBinary: oldBinary, workspace: root, autoStart: false, backgroundEnabled: true, allowExec: false, kitsEnabled: false };
  const connection = parseConnection('https://example.org/test/?token=fixture-secret');
  const background = new BackgroundPortal(profile, run, platform, root);
  await background.enable(settings, connection);
  const previous = { ...background.installedService! };
  const original = 'name = "test"\nworkspace = "unchanged"\n# custom tools and settings must survive\n';
  await writeFile(previous.configPath!, original);
  const binary = path.join(root, 'new-engine'); await writeFile(binary, 'new executable');
  const bundle: RuntimeBundle = { schema: 1, id: 'a'.repeat(64), clientVersion: '0.1.1', portalVersion: '0.8.1', sha256: digest(await readFile(binary)), platform, arch: process.arch };
  const updater = (ready: (service: any) => Promise<void> = async () => {}) => new RuntimeUpdater(profile, background, platform, ready);
  calls.length = 0;
  return { root, profile, background, previous, original, settings, connection, binary, bundle, calls, updater };
}
it('logs a denied cleanup with the locked file and keeps the committed new runtime', async () => {
  const f = await fixture('win32');
  const cleanupRoot = path.join(f.previous.root, 'portal-runtime');
  const lockedFile = path.join(cleanupRoot, 'python.exe');
  const errorLog = new ClientErrorLog(f.profile);
  f.background.onCleanupError = (target, outcome, error) => { errorLog.report('portal-runtime-cleanup', error, undefined, { target, outcome }); };
  const native = Object.assign(new Error('unlink denied'), { code: 'EPERM', errno: -4048, syscall: 'unlink', path: lockedFile });
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const updater = f.updater(async () => {
    vi.mocked(rm).mockImplementation((target, options) => target === cleanupRoot ? Promise.reject(native) : actual.rm(target, options));
  });
  try {
    expect((await updater.sync(f.binary, f.bundle, f.settings, f.connection)).phase).toBe('updated');
    expect(f.background.installedService?.bundleId).toBe(f.bundle.id);
    expect((await f.background.refresh()).running).toBe(true);
    expect(await updater.recover()).toBe(false);
    await errorLog.flush();
    const log = await readFile(errorLog.file, 'utf8');
    expect(log).toContain('新引擎已就绪且升级已提交');
    expect(log).toContain(JSON.stringify(lockedFile));
    expect(log).toContain('"code":"EPERM","errno":-4048,"syscall":"unlink"');
  } finally { vi.mocked(rm).mockImplementation(actual.rm); }
});
it('skips invalid persisted runtime IDs during cleanup and keeps profile data', async () => {
  const f = await fixture('win32');
  const sentinel = path.join(f.profile, 'preserved');
  await writeFile(sentinel, 'keep');
  await f.background.setService({ ...f.previous, runtimeId: '..' });
  const report = vi.fn();
  f.background.onCleanupError = report;
  expect((await f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).phase).toBe('updated');
  expect(await readFile(sentinel, 'utf8')).toBe('keep');
  expect(report).toHaveBeenCalledWith(path.join(f.profile, 'portal-service.json'), expect.any(String), expect.any(Error));
});

it('keeps the registration failure when deleting the candidate directory also fails', async () => {
  const f = await fixture('win32');
  const register = new Error('registration failed');
  const cleanup = new Error('delete failed');
  vi.spyOn(f.background, 'registerWindows').mockRejectedValueOnce(register);
  const report = vi.fn();
  f.background.onCleanupError = report;
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(rm).mockImplementation((file, options) => options?.recursive ? Promise.reject(cleanup) : actual.rm(file, options));
  try {
    await expect(f.background.enable({ ...f.settings, portalBinary: f.binary }, f.connection)).rejects.toBe(register);
    expect(report).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('清理'), cleanup);
  } finally { vi.mocked(rm).mockImplementation(actual.rm); }
});

it('captures the failed candidate and redacted stderr before rollback removes its directory', async () => {
  const f = await fixture();
  await f.background.discover(f.settings, f.connection);
  const log = new ClientErrorLog(f.profile);
  f.background.onCandidateDiagnostics = (root, logs) => log.info('portal-rollback-candidate', JSON.stringify({ root, logs }));
  let candidateRoot = '';
  const apiKey = 'independent model credential';
  await expect(f.updater(async service => {
    candidateRoot = service.root;
    await writeFile(path.join(candidateRoot, 'supervisor.err.log'), 'start failed: ' + f.connection.token);
    await writeFile(path.join(candidateRoot, 'portal.err.log.previous'), JSON.stringify({ api_key: apiKey, detail: 'last engine error' }));
    await writeFile(path.join(candidateRoot, 'supervisor.log'), 'conflict: engine exit=73');
    throw new Error('candidate failed');
  }).sync(f.binary, f.bundle, f.settings, f.connection)).rejects.toThrow('已恢复旧服务');
  await log.flush();
  const archive = await createLogArchive({ logsDirectory: log.directory, runtimeDirectories: [], destination: f.root, secrets: [] });
  const files = unzipSync(await readFile(archive));
  for (const output of [await readFile(log.runtimeFile, 'utf8'), strFromU8(files['client/client-runtime.log'])]) {
    expect(output).toContain(JSON.stringify(candidateRoot));
    expect(output).toContain('last engine error');
    expect(output).toContain('conflict: engine exit=73');
    expect(output).toContain('start failed: [redacted]');
    expect(output).not.toContain(apiKey);
    expect(output).not.toContain(f.connection.token);
  }
  await expect(readFile(path.join(candidateRoot, 'supervisor.err.log'))).rejects.toMatchObject({ code: 'ENOENT' });
});

for (const platform of ['darwin', 'win32'] as const) {
  it.each([true, false])(`restores the pre-install enabled=%s state after a failed ${platform} client/runtime upgrade`, async enabled => {
    const f = await fixture(platform);
    if (!enabled) await f.background.disable();
    const install = new ClientInstall(f.profile, f.background);
    const intent = await install.prepare('0.1.8', '0.1.9', f.connection, false);
    expect(intent.services[0].enabled).toBe(enabled);
    expect((await f.background.refresh()).enabled).toBe(false);
    await expect(f.updater(async () => { throw new Error('candidate failed'); })
      .sync(f.binary, f.bundle, f.settings, f.connection, intent)).rejects.toThrow('已恢复旧服务');
    expect(f.background.installedService).toEqual(f.previous);
    expect((await f.background.refresh()).enabled).toBe(enabled);
    expect(f.background.state.running).toBe(enabled);
  });

  it(`recovers a failed ${platform} rollback before evaluating the persisted takeover hold`, async () => {
    const f = await fixture(platform), install = new ClientInstall(f.profile, f.background);
    const intent = await install.prepare('0.1.8', '0.1.9', f.connection, false);
    const options = { discover: async () => [], stop: async () => {}, preflight: async () => {} };
    const takeover = new PortalTakeover(f.profile, options);
    const register = f.background.installRegistration.bind(f.background);
    let failRestore = true;
    vi.spyOn(f.background, 'installRegistration').mockImplementation(async service => {
      if (platform === 'win32' && failRestore && service.root === f.previous.root) throw new Error('registration unavailable');
      await register(service);
    });
    const load = f.background.load.bind(f.background);
    vi.spyOn(f.background, 'load').mockImplementation(async service => {
      if (failRestore && service.root === f.previous.root) throw new Error('service unavailable');
      await load(service);
    });
    await expect(takeover.run(f.connection, 'automatic', async () => { await f.updater(async () => { throw new Error('candidate failed'); })
      .sync(f.binary, f.bundle, f.settings, f.connection, intent); })).rejects.toThrow('恢复未完成');
    const start = vi.fn(async () => {}), restarted = new PortalTakeover(f.profile, options);
    expect(await restarted.run(f.connection, 'automatic', start)).toBe(false);
    failRestore = false;
    expect(await f.updater().recover(intent)).toBe(true);
    await install.resume(intent);
    await restarted.clearRuntimeFailure(f.connection);
    expect(await restarted.run(f.connection, 'automatic', start)).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
    expect(f.background.installedService).toEqual(f.previous);
    expect(f.background.state.running).toBe(true);
    expect(await install.read()).toBeNull();
    await expect(readFile(path.join(f.profile, 'runtime-update.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it(`repairs a missing ${platform} engine even when its recorded bundle is current`, async () => {
    const f = await fixture(platform);
    await f.background.setService({ ...f.previous, bundleId: f.bundle.id });
    const name = platform === 'win32' ? 'heart-portal.exe' : 'heart-portal';
    await rm(path.join(f.previous.root, name));
    expect((await f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).phase).toBe('updated');
    expect(await readFile(path.join(f.background.installedService!.root, name), 'utf8')).toBe('new executable');
    expect(await readFile(f.background.installedService!.configPath!, 'utf8')).toBe(f.original);
  });

  it(`preserves customized legacy ${platform} configs without ownership metadata`, async () => {
    const f = await fixture(platform);
    const old = { ...f.previous };
    delete old.generatedConfig;
    await f.background.setService(old);
    await f.updater().sync(f.binary, f.bundle, { ...f.settings, portalConfigPath: old.configPath }, f.connection);
    expect(f.background.installedService!.configPath).toBe(old.configPath);
    expect(f.background.installedService!.generatedConfig).toBe(false);
    expect(await readFile(old.configPath!, 'utf8')).toBe(f.original);
  });

  it.each(['missing', 'invalid'])(`rejects a %s ${platform} config before stopping the existing service`, async kind => {
    const f = await fixture(platform);
    if (kind === 'missing') await rm(f.previous.configPath!);
    else await writeFile(f.previous.configPath!, 'workspace = [');
    await expect(f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).rejects.toThrow();
    expect(f.calls).toEqual([]);
    expect(f.background.installedService).toEqual(f.previous);
    expect(f.background.state.running).toBe(true);
    await expect(readFile(path.join(f.profile, 'runtime-update.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it(`replaces a legacy service with the current client config when ownership metadata is missing (${platform})`, async () => {
    const f = await fixture(platform);
    const legacy = portalConfig(f.settings).replace('screenshot = true', 'screenshot = false');
    await writeFile(f.previous.configPath!, legacy);
    // This is the shape written by pre-generatedConfig clients.
    const old = { ...f.previous };
    delete old.generatedConfig;
    await f.background.setService(old);
    await f.updater().sync(f.binary, f.bundle, { ...f.settings, portalConfigPath: old.configPath }, f.connection);
    const service = f.background.installedService!;
    expect(service.generatedConfig).toBe(true);
    expect(await readFile(service.configPath!, 'utf8')).toContain('screenshot = true');
  });

  it(`refreshes untouched ${platform} client defaults during upgrade while preserving the previous file`, async () => {
    const f = await fixture(platform);
    const legacy = portalConfig(f.settings).replace('screenshot = true', 'screenshot = false');
    await writeFile(f.previous.configPath!, legacy);
    await f.updater().sync(f.binary, f.bundle, f.settings, f.connection);
    const service = f.background.installedService!;
    expect(service.generatedConfig).toBe(true);
    expect(service.configPath).toBe(path.join(service.root, 'portal.toml'));
    expect(await readFile(service.configPath!, 'utf8')).toContain('screenshot = true');
    expect(await readFile(f.previous.configPath!, 'utf8')).toBe(legacy);
  });
  it(`keeps an explicitly imported ${platform} screenshot opt-out intact during upgrade`, async () => {
    const f = await fixture(platform);
    const legacy = portalConfig(f.settings).replace('screenshot = true', 'screenshot = false');
    await writeFile(f.previous.configPath!, legacy);
    // An imported config is not client-generated metadata.
    await f.background.setService({ ...f.background.installedService!, generatedConfig: false });
    await f.updater().sync(f.binary, f.bundle, { ...f.settings, portalConfigPath: f.previous.configPath }, f.connection);
    expect(f.background.installedService!.generatedConfig).toBe(false);
    expect(await readFile(f.background.installedService!.configPath!, 'utf8')).toBe(legacy);
  });
  it(`updates the ${platform} engine and supervisor together, preserving exact config and credentials`, async () => {
    const f = await fixture(platform); let checked = false;
    const result = await f.updater(async service => {
      checked = true;
      expect(await readFile(path.join(service.root, platform === 'darwin' ? 'heart-portal' : 'heart-portal.exe'), 'utf8')).toBe('new executable');
      expect(await readFile(service.configPath, 'utf8')).toBe(f.original);
    }).sync(f.binary, f.bundle, f.settings, f.connection);
    expect(checked).toBe(true); expect(result.phase).toBe('updated');
    expect(f.background.installedService!.root).not.toBe(f.previous.root);
    expect(await readFile(f.previous.configPath!, 'utf8')).toBe(f.original);
    const credential = platform === 'darwin' ? 'connection.url' : 'connection.dpapi';
    expect(await readFile(path.join(f.background.installedService!.root, credential))).toEqual(await readFile(path.join(f.previous.root, credential)));
    expect(f.calls.findIndex(s => s.includes(platform === 'darwin' ? 'bootout' : 'Disable-ScheduledTask'))).toBeLessThan(f.calls.findIndex(s => s.includes(platform === 'darwin' ? 'bootstrap' : 'Register-ScheduledTask')));
    f.calls.length = 0;
    expect((await f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).phase).toBe('current');
    expect(f.calls).toEqual([]);
  });
  it(`rolls back ${platform} registration, running state and source on startup failure`, async () => {
    const f = await fixture(platform);
    await expect(f.updater(async () => { throw new Error('bad engine'); }).sync(f.binary, f.bundle, f.settings, f.connection)).rejects.toThrow('已恢复旧服务');
    expect(f.background.installedService).toEqual(f.previous);
    expect(f.background.state.running).toBe(true);
    expect(await readFile(f.previous.configPath!, 'utf8')).toBe(f.original);
    await expect(readFile(path.join(f.profile, 'runtime-update.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it(`automatically starts a disabled ${platform} service after a client upgrade`, async () => {
    const f = await fixture(platform); await f.background.disable(); f.calls.length = 0;
    await f.updater().sync(f.binary, f.bundle, f.settings, f.connection);
    expect(f.background.state.enabled).toBe(true); expect(f.background.state.running).toBe(true);
    expect(f.calls.some(s => s.includes(platform === 'darwin' ? 'bootstrap' : 'Enable-ScheduledTask'))).toBe(true);
  });
  it(`keeps ${platform} login startup disabled for a foreground-only client after upgrading a saved service`, async () => {
    const f = await fixture(platform);
    const settings = { ...f.settings, backgroundEnabled: false, autoStart: false };
    await f.background.disable();
    await f.updater().sync(f.binary, f.bundle, settings, f.connection);
    const start = vi.fn(async () => {
      expect(f.background.state.enabled).toBe(false);
      expect(f.background.state.running).toBe(false);
    });
    await restoreRuntimeMode(f.background, settings, start, true);
    expect(start).toHaveBeenCalledTimes(1);
    // A settings-only restoration (start=false) does not initiate a foreground process.
    await restoreRuntimeMode(f.background, settings, start, false);
    expect(start).toHaveBeenCalledTimes(1);
  });
  it(`retries an enabled but exited ${platform} service on ordinary client startup without enabling a stopped service`, async () => {
    const f = await fixture(platform);
    const load = vi.spyOn(f.background, 'load').mockResolvedValue(undefined);
    const foreground = vi.fn();
    f.background.state = { ...f.background.state, enabled: true, running: false };
    await restoreRuntimeMode(f.background, f.settings, foreground, false);
    expect(load).toHaveBeenCalledWith(f.background.installedService);
    load.mockClear();
    f.background.state = { ...f.background.state, enabled: true, running: true };
    await restoreRuntimeMode(f.background, f.settings, foreground, false);
    f.background.state = { ...f.background.state, enabled: false, running: false };
    await restoreRuntimeMode(f.background, f.settings, foreground, false);
    expect(load).not.toHaveBeenCalled();
    expect(foreground).not.toHaveBeenCalled();
  });
}
it('activates the exact bundled engine once even when the old service used a different binary, and rejects corrupt packages', async () => {
  const f = await fixture();
  const current = await readFile(f.binary);
  expect((await f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).phase).toBe('updated');
  expect(await readFile(path.join(f.background.installedService!.root, 'heart-portal'))).toEqual(current);
  expect(f.background.installedService!.bundleId).toBe(f.bundle.id);
  f.calls.length = 0;
  expect((await f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).phase).toBe('current');
  expect(f.calls).toEqual([]);
  await writeFile(f.binary, 'corrupted');
  await expect(f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).rejects.toThrow('校验失败');
  expect(f.calls).toEqual([]);
});
it.each(['..', '.', 'alias-of-previous'])('rejects an unsafe recovery directory before unloading the service (%s)', async segment => {
  const f = await fixture();
  const staging = f.background.runtimeDirectory;
  const root = segment === 'alias-of-previous' ? staging + path.sep + '.' + path.sep + path.basename(f.previous.root)
    : staging + path.sep + segment;
  const journal = path.join(f.profile, 'runtime-update.json');
  await writeFile(journal, JSON.stringify({ schema: 1, previous: f.previous, candidate: { ...f.previous, root }, enabled: true }));
  const unload = vi.spyOn(f.background, 'unload');
  await expect(f.updater().recover()).rejects.toMatchObject({ path: journal });
  expect(unload).not.toHaveBeenCalled();
  expect(await readFile(f.previous.configPath!, 'utf8')).toBe(f.original);
});

it('recovers an interrupted runtime switch before retrying any upgrade', async () => {
  const f = await fixture();
  const candidate = { ...f.previous, root: path.join(f.background.runtimeDirectory, 'interrupted') };
  await mkdir(candidate.root, { recursive: true });
  await writeFile(path.join(f.profile, 'runtime-update.json'), JSON.stringify({ schema: 1, previous: f.previous, candidate, enabled: true, previousPlist: await readFile(f.previous.file, 'utf8') }));
  await f.background.unload(f.previous);
  await f.background.installRegistration(candidate);
  await f.background.setService(candidate);
  expect(await f.updater().recover()).toBe(true);
  expect(f.background.installedService).toEqual(f.previous); expect(f.background.state.running).toBe(true);
  expect(await f.updater().recover()).toBe(false);
});

it('does not adopt or upgrade an independent runtime recorded by an older client', async () => {
  const f = await fixture();
  const legacy = { ...f.previous, existing: true, kind: 'portable' as const, binary: '/missing/old-portal' };
  vi.spyOn(f.background, 'refresh').mockResolvedValue(f.background.state);
  await f.background.setService(legacy);
  f.calls.length = 0;
  expect((await f.updater().sync(f.binary, f.bundle, f.settings, f.connection)).phase).toBe('skipped');
  expect(f.calls).toEqual([]);
  expect(await readFile(f.previous.configPath!, 'utf8')).toBe(f.original);
});

it('does not resurrect independent runtimes from an old interrupted migration journal', async () => {
  const f = await fixture();
  const previous = { ...f.previous, existing: true, kind: 'portable' as const, binary: '/missing/old-portal' };
  const candidate = { ...f.previous, root: path.join(f.background.runtimeDirectory, 'interrupted') };
  await mkdir(candidate.root, { recursive: true });
  await writeFile(path.join(f.profile, 'runtime-update.json'), JSON.stringify({ schema: 1, previous, candidate, enabled: true, external: [previous] }));
  const load = vi.spyOn(f.background, 'load');
  expect(await f.updater().recover()).toBe(true);
  expect(load).not.toHaveBeenCalled();
  expect(f.background.installedService).toBeNull();
  expect(await readFile(f.previous.configPath!, 'utf8')).toBe(f.original);
});

it.each(['darwin', 'win32'] as const)('stages the bundled Python/Node tree with the %s engine update', async platform => {
  const f = await fixture(platform);
  const runtime = path.join(path.dirname(f.binary), 'portal-runtime');
  await mkdir(path.join(runtime, 'python'), { recursive: true });
  await mkdir(path.join(runtime, 'node'), { recursive: true });
  const id = 'c'.repeat(64);
  await writeFile(path.join(runtime, 'runtime.json'), JSON.stringify({ schema: 1, id, python: { version: '3', path: 'python/interpreter' }, node: { version: '24', path: 'node/interpreter' } }));
  await writeFile(path.join(runtime, 'python/interpreter'), 'bundled-interpreter', { mode: 0o755 });
  await writeFile(path.join(runtime, 'node/interpreter'), 'bundled-node', { mode: 0o755 });
  const result = await f.updater().sync(f.binary, { ...f.bundle, taskRuntimeId: id }, f.settings, f.connection);
  expect(result.phase).toBe('updated');
  expect(await readFile(path.join(f.profile, 'portal-runtimes', id, 'python/interpreter'), 'utf8')).toBe('bundled-interpreter');
  expect(f.background.installedService!.environment?.HEART_PORTAL_RUNTIME_DIR).toBe(path.join(f.profile, 'portal-runtimes', id));
});
