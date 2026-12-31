import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BackgroundPortal } from '../../desktop/main/portal/background';
import { command, windowsPowerShellScript, type Command } from '../../desktop/main/portal/command';
import { launchAgent, unixRunner, windowsRunner } from '../../desktop/main/portal/runner';
import { parseConnection } from '../../desktop/main/chat/connection';
import type { Settings } from '../../desktop/shared/types';
const dirs: string[] = [];
// The command fixture models launchd state without starting a process.
beforeEach(() => {
  vi.spyOn(BackgroundPortal.prototype, 'waitReady').mockImplementation(async function (this: BackgroundPortal, candidate) {
    await this.refresh(candidate);
  });
});
afterEach(() => { vi.restoreAllMocks(); });
it.skipIf(process.platform !== 'win32')('retains native PowerShell failure identifiers and the affected path', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-command-error-')); dirs.push(root);
  const file = path.join(root, 'missing-file');
  const script = windowsPowerShellScript(`Get-Item -LiteralPath '${file.replaceAll("'", "''")}'`);
  const error = await command('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')]).catch(failure => failure);
  expect(error).toMatchObject({ exitCode: 1, path: expect.stringMatching(/powershell\.exe$/i) });
  expect(error.message).toContain('command=Get-Item errorId=PathNotFound');
  expect(error.message).toMatch(/hresult=0x[\da-f]{8}/i);
  expect(error.message).toContain(file);
});
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'beings-background-')); dirs.push(root);
  // Commands are mocked below. A small executable fixture still exercises real
  // copying/hashing without repeatedly copying the host's entire Node runtime.
  const binary = path.join(root, 'fixture-engine');
  await writeFile(binary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const settings: Settings = { endpoint: '', being: '', hasToken: true, portalName: 'test', portalBinary: binary, workspace: root, autoStart: false, backgroundEnabled: true, allowExec: false, kitsEnabled: false };
  const connection = parseConnection('https://example.org/test/?token=secret-credential');
  let loaded = false, disabled = false, fail = false, running = true;
  const calls: string[][] = [];
  const run: Command = async (_file, args) => {
    calls.push(args);
    if (args[0] === 'print-disabled') return disabled ? `"${service.label}" => disabled` : '';
    if (args[0] === 'print') { if (!loaded) throw new Error('not loaded'); return running ? 'state = running\npid = 12345' : 'state = not running\nlast exit code = 0'; }
    if (args[0] === 'bootstrap') {
      if (disabled) throw new Error('launchctl (5): Bootstrap failed: 5: Input/output error');
      if (fail) { fail = false; throw new Error('bootstrap failed'); }
      loaded = true;
    }
    if (args[0] === 'bootout') loaded = false;
    if (args[0] === 'disable') disabled = true;
    if (args[0] === 'enable') disabled = false;
    if (args[0] === 'kickstart') running = true;
    return '';
  };
  const service = new BackgroundPortal(path.join(root, 'profile'), run, 'darwin', root);
  return { root, settings, connection, service, run, calls, fail: () => { fail = true; }, exited: () => { running = false; } };
}
it.each(['disabled', 'true', 'unrelated', 'unavailable'])('recovers bootstrap error 5 with a %s disabled query', async state => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-disabled-')); dirs.push(root);
  const calls: string[][] = [];
  let attempts = 0, disabled = false;
  const background = new BackgroundPortal(root, async (_file, args): Promise<string> => {
    calls.push(args);
    if (args[0] === 'print') throw new Error('Could not find service');
    if (args[0] === 'enable') disabled = false;
    if (args[0] === 'bootstrap') {
      if (++attempts === 1) {
        // Simulate a late shutdown persisting its override after initial enable.
        disabled = state === 'disabled' || state === 'true';
        throw new Error('launchctl (5): Bootstrap failed: 5: Input/output error');
      }
      if (disabled) throw new Error('disabled override was not cleared');
    }
    if (args[0] === 'print-disabled') {
      if (state === 'unavailable') throw new Error('query failed');
      return state === 'unrelated' ? `"${background.label}.other" => disabled` : `"${background.label}" => ${state}`;
    }
    return '';
  }, 'darwin', root);
  await background.load({ label: background.label, root, file: path.join(root, 'service.plist'), existing: false });
  expect(attempts).toBe(2);
  const enables = calls.filter(args => args[0] === 'enable');
  expect(enables).toHaveLength(state === 'disabled' || state === 'true' ? 2 : 1);
  for (const args of enables) expect(args[1]).toBe(`gui/${process.getuid?.() ?? 0}/${background.label}`);
  if (enables.length === 2) expect(calls.map(args => args[0])).toEqual(['enable', 'print', 'bootstrap', 'print-disabled', 'enable', 'bootstrap']);
});

it('preserves bootstrap failures other than error 5 without retrying', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-bootstrap-')); dirs.push(root);
  const calls: string[] = [];
  const failure = new Error('launchctl (13): Permission denied');
  const background = new BackgroundPortal(root, async (_file, args) => {
    calls.push(args[0]);
    if (args[0] === 'print') throw new Error('Could not find service');
    if (args[0] === 'bootstrap') throw failure;
    return '';
  }, 'darwin', root);
  await expect(background.load({ label: background.label, root, file: path.join(root, 'service.plist'), existing: false })).rejects.toBe(failure);
  expect(calls).toEqual(['enable', 'print', 'bootstrap']);
});

it.skipIf(process.platform === 'win32')('installs an independent runtime with restricted credentials, preserves it across client instances, and disables login recovery explicitly', async () => {
  const f = await fixture();
  await f.service.enable(f.settings, f.connection);
  expect(f.service.state).toMatchObject({ installed: true, enabled: true, running: true });
  const metadata = JSON.parse(await readFile(path.join(f.root, 'profile/portal-service.json'), 'utf8'));
  expect(await readFile(path.join(metadata.root, 'connection.url'), 'utf8')).toBe(f.connection.link);
  expect((await stat(path.join(metadata.root, 'connection.url'))).mode & 0o777).toBe(0o600);
  expect(await readFile(metadata.file, 'utf8')).not.toContain(f.connection.token);
  expect(await readFile(path.join(metadata.root, 'run.sh'), 'utf8')).not.toContain(f.connection.token);
  expect(await readFile(path.join(metadata.root, 'run.sh'), 'utf8')).toContain('HEART_PORTAL_CLIENT_FILE=');
  expect(metadata.environment.HEART_PORTAL_CLIENT_FILE).toMatch(/\.portal-client\.json$/);
  expect(await readFile(path.join(metadata.root, 'run.sh'), 'utf8')).toContain("HEART_PORTAL_MODEL_ENV='pre'");
  expect(JSON.stringify(f.calls)).not.toContain(f.connection.token);
  const reopened = new BackgroundPortal(path.join(f.root, 'profile'), f.run, 'darwin', f.root);
  await reopened.discover(f.settings, f.connection); await reopened.enable(f.settings, f.connection);
  expect(f.calls.filter(args => args[0] === 'bootstrap')).toHaveLength(1);
  await reopened.disable(); expect(reopened.state).toMatchObject({ enabled: false, running: false });
  await reopened.enable(f.settings, f.connection); expect(reopened.state.running).toBe(true);
});
it.skipIf(process.platform === 'win32')('restores the previous service and configuration when an update cannot start', async () => {
  const f = await fixture(); await f.service.enable(f.settings, f.connection);
  const manifest = path.join(f.root, 'profile/portal-service.json');
  const before = await readFile(manifest, 'utf8'); const metadata = JSON.parse(before);
  const plist = await readFile(metadata.file, 'utf8');
  f.fail();
  await expect(f.service.enable({ ...f.settings, portalName: 'changed' }, f.connection)).rejects.toThrow('bootstrap failed');
  expect(await readFile(manifest, 'utf8')).toBe(before);
  expect(await readFile(metadata.file, 'utf8')).toBe(plist);
  expect(f.service.state).toMatchObject({ enabled: true, running: true });
  expect((await stat(path.join(metadata.root, 'heart-portal'))).isFile()).toBe(true);
});
it.skipIf(process.platform === 'win32').each([true, false])('restores a legacy registration after candidate readiness fails (enabled=%s)', async enabled => {
  const f = await fixture();
  await f.service.enable(f.settings, f.connection);
  const previous = { ...f.service.installedService! };
  delete previous.binary;
  // Reproduce the old script too: clearing the manifest alone leaves a modern runner.
  const oldEngine = path.join(previous.root, 'heart-portal');
  const runner = path.join(previous.root, 'run.sh');
  const oldScript = `#!/bin/sh\nexport PORTAL_CONNECT_LINK="$(cat '${path.join(previous.root, 'connection.url')}')"\nexec '${oldEngine}' --config '${previous.configPath}'\n`;
  await writeFile(runner, oldScript);
  await f.service.setService(previous);
  if (!enabled) await f.service.disable();
  const manifest = path.join(f.root, 'profile', 'portal-service.json');
  const plist = await readFile(previous.file);
  vi.mocked(f.service.waitReady).mockImplementationOnce(async candidate => {
    expect(candidate.root).not.toBe(previous.root);
    expect(f.service.installedService).toEqual(previous);
    expect(JSON.parse(await readFile(manifest, 'utf8'))).toEqual(previous);
    throw new Error('runner activation failed');
  });
  await expect(f.service.enable(f.settings, f.connection, true)).rejects.toThrow('runner activation failed');
  expect(f.service.installedService).toEqual(previous);
  expect(JSON.parse(await readFile(manifest, 'utf8'))).toEqual(previous);
  expect(await readFile(previous.file)).toEqual(plist);
  if (enabled) {
    const script = await readFile(runner, 'utf8');
    expect(script).toContain(`exec '${f.service.macExecutable}' --config '${previous.configPath}'`);
    expect(script).not.toContain(`exec '${oldEngine}'`);
  }
  expect(await f.service.refresh()).toMatchObject({ enabled, running: enabled });
});
it.skipIf(process.platform === 'win32')('keeps the macOS executable path across configuration changes and migrates a saved UUID runner', async () => {
  const f = await fixture();
  await f.service.enable(f.settings, f.connection);
  const first = { ...f.service.installedService! };
  expect(first.binary).toBe(path.join(f.service.runtimeDirectory, 'heart-portal'));
  await f.service.enable({ ...f.settings, portalName: 'changed' }, f.connection);
  const second = { ...f.service.installedService! };
  expect(second.root).not.toBe(first.root);
  expect(second.binary).toBe(first.binary);
  expect(await readFile(path.join(second.root, 'run.sh'), 'utf8')).toContain(`exec '${first.binary}'`);
  // Pre-fix records have no stable binary field and must not take the reuse path.
  delete second.binary;
  await f.service.setService(second);
  await f.service.enable({ ...f.settings, portalName: 'changed' }, f.connection);
  expect(f.service.installedService!.root).not.toBe(second.root);
  expect(f.service.installedService!.binary).toBe(first.binary);
});
it.skipIf(process.platform === 'win32')('renders connection progress without exposing credentials and does not claim a stopped process is connected', async () => {
  const f = await fixture(); await f.service.enable(f.settings, f.connection);
  const metadata = JSON.parse(await readFile(path.join(f.root, 'profile/portal-service.json'), 'utf8'));
  await writeFile(path.join(metadata.root, 'portal.log'), 'Portal relay handshake OK\nsecret-credential\n');
  expect((await f.service.portalState()).phase).toBe('starting');
  expect(await f.service.portalState()).toMatchObject({ portalName: f.settings.portalName, beingEndpoint: f.connection.endpoint });
  await writeFile(path.join(metadata.root, '.portal-status-nonce'), 'test-nonce');
  const sample = { schema: 1, pid: 12345, nonce: 'test-nonce', boot_id: 'test-boot', sequence: 1, state: 'connected', updated_at_ms: Date.now() };
  await writeFile(path.join(metadata.root, '.portal-connection-status.json'), JSON.stringify(sample));
  expect((await f.service.portalState()).phase).toBe('connected');
  expect((await f.service.portalState()).logs.join('\n')).not.toContain(f.connection.token);
  await writeFile(path.join(metadata.root, 'portal.log'), 'Portal relay handshake OK\nrelay session ended\n');
  expect((await f.service.portalState()).phase).toBe('connected');
  await writeFile(path.join(metadata.root, '.portal-connection-status.json'), JSON.stringify({ ...sample, updated_at_ms: Date.now() - 180000 }));
  expect((await f.service.portalState()).phase).not.toBe('connected');
  await f.service.disable(); expect((await f.service.portalState()).phase).toBe('stopped');
});
it.skipIf(process.platform === 'win32')('does not adopt an existing service even when its configuration matches', async () => {
  const f = await fixture(); const runtime = path.join(f.root, 'runtime'); await mkdir(runtime);
  const agents = path.join(f.root, 'Library/LaunchAgents'); await mkdir(agents, { recursive: true });
  const label = 'town.beings.heart-portal.123abc'; const file = path.join(agents, label + '.plist');
  await writeFile(file, 'original-plist'); await writeFile(path.join(runtime, '.portal-connection.url'), f.connection.link);
  const settings = { ...f.settings, portalConfigPath: path.join(runtime, 'portal.toml') };
  const calls: string[][] = [];
  const run: Command = async (bin, args) => {
    calls.push(args);
    if (bin.endsWith('plutil')) return JSON.stringify({ Label: label, WorkingDirectory: runtime, KeepAlive: true, RunAtLoad: true, ProgramArguments: ['/bin/sh', path.join(runtime, 'scripts/portal-launchagent.sh')] });
    return args[0] === 'print' ? 'state = running\npid = 123' : '';
  };
  const service = new BackgroundPortal(path.join(f.root, 'profile'), run, 'darwin', f.root);
  await service.discover(settings, f.connection);
  expect(service.installedService).toBeNull();
  expect(service.state).toMatchObject({ existing: false, running: false });
  expect(calls.some(args => ['bootstrap', 'bootout'].includes(args[0]))).toBe(false);
  expect(await readFile(file, 'utf8')).toBe('original-plist');
  expect(calls).toEqual([]);
});
it('quotes filesystem paths and keeps launch registrations and wrappers free of credentials', async () => {
  const f = await fixture(); const weird = `/tmp/中文 a'b $HOME & <x>`;
  expect(launchAgent('safe-label', weird)).toContain('&amp; &lt;x&gt;');
  const script = unixRunner(weird, weird, { ...f.settings, workspace: weird }, path.join(weird, 'active-heart-portal'));
  expect(script).toContain("a'\\''b $HOME"); expect(script).toContain('exec ');
  const win = windowsRunner('C:\\a b', 'C:\\a b\\portal.toml', f.settings);
  expect(script).toContain('export HEART_PORTAL_DEFAULT_WORKSPACE=');
  expect(win).toContain('$env:HEART_PORTAL_DEFAULT_WORKSPACE=');
  for (const key of ['HEART_PORTAL_WORKSPACE', 'HEART_PORTAL_RELAY_STDIN', 'HEART_PORTAL_RELAY_SUBAGENT', 'HEART_PORTAL_RELAY_ENDPOINT', 'HEART_PORTAL_HEART_ID']) {
    expect(script).toContain('unset ' + key);
    expect(win).toContain('$env:' + key + '=$null');
  }
  expect(win).toContain('ConvertTo-SecureString'); expect(win).toContain('CreateNoWindow = $true');
  expect(win).toContain('Start-Sleep -Seconds 5'); expect(win).not.toContain(f.connection.token);
});
it('ignores an old adoption record without running its binary or losing its configuration reference', async () => {
  const f = await fixture();
  const profile = path.join(f.root, 'profile'); await mkdir(profile);
  const record = JSON.stringify({ label: 'old-portal', root: '/old/runtime', file: '', existing: true,
    kind: 'portable', binary: '/removed/heart-portal', configPath: '/old/config.toml' });
  await writeFile(path.join(profile, 'portal-service.json'), record);
  await f.service.discover(f.settings, f.connection);
  expect(f.service.installedService).toBeNull();
  expect(f.calls).toEqual([]);
  expect(await readFile(path.join(profile, 'portal-service.json'), 'utf8')).toBe(record);
  await expect(f.service.load(JSON.parse(record))).rejects.toThrow('仅支持启动客户端 Portal');
  expect(f.calls).toEqual([]);
});
it('registers Windows login supervision with DPAPI stdin and disables the task and its owned child on stop', async () => {
  const f = await fixture(); const scripts: string[] = []; const inputs: (string | undefined)[] = [];
  let enabled = true, running = true;
  const run: Command = async (_bin, args, input) => {
    const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le'); scripts.push(script); inputs.push(input);
    if (script.includes('[Console]::In.ReadToEnd()')) return 'encrypted-dpapi-value';
    if (script.includes('Disable-ScheduledTask')) { enabled = false; running = false; }
    if (script.includes('Enable-ScheduledTask')) { enabled = true; running = true; }
    if (script.includes('ConvertTo-Json')) return JSON.stringify({ enabled, running });
    return '';
  };
  const service = new BackgroundPortal(path.join(f.root, 'windows-profile'), run, 'win32', f.root);
  await service.enable(f.settings, f.connection);
  expect(service.state).toMatchObject({ enabled: true, running: true });
  expect(inputs.filter(Boolean)).toEqual([f.connection.link]);
  expect(scripts.join('\n')).not.toContain(f.connection.token);
  expect(scripts.join('\n')).toContain('-AtLogOn');
  expect(scripts.join('\n')).toContain('portal-background-v1.exe');
  expect(scripts.join('\n')).not.toContain('New-ScheduledTaskAction -Execute $powershell');
  expect(scripts.join('\n')).toContain('-RestartCount 5');
  const metadata = JSON.parse(await readFile(path.join(f.root, 'windows-profile/portal-service.json'), 'utf8'));
  expect(await readFile(path.join(metadata.root, 'connection.dpapi'), 'utf8')).toBe('encrypted-dpapi-value');
  await service.disable(); expect(service.state.enabled).toBe(false);
  expect(scripts.at(-2)).toContain('ExecutablePath -eq');
});

it('resets a stopped Windows failure marker on explicit load and exports supervisor evidence from its saved runtime', async () => {
  const f = await fixture(); let running = false;
  const run: Command = async (_bin, args) => {
    const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
    if (script.includes('[Console]::In.ReadToEnd()')) return 'dpapi-fixture';
    if (script.includes('Enable-ScheduledTask')) running = true;
    if (script.includes('ConvertTo-Json')) return JSON.stringify({ enabled: true, running, pid: running ? 12345 : undefined });
    return running ? 'Running' : 'Ready';
  };
  const background = new BackgroundPortal(path.join(f.root, 'windows-profile'), run, 'win32');
  await background.enable(f.settings, f.connection);
  const service = background.installedService!;
  running = false;
  await writeFile(path.join(service.root, '.portal-start-failure'), 'crash-limit');
  await writeFile(path.join(service.root, '.portal-start-attempt'), '1 6');
  await writeFile(path.join(service.root, 'portal.err.log.previous'), 'prior engine crash');
  await writeFile(path.join(service.root, 'supervisor.log'), 'engine-exit pid=12345 code=17');
  await writeFile(path.join(service.root, 'supervisor.err.log'), 'decrypt failed ' + f.connection.token);
  const state = await background.portalState();
  expect(state).toMatchObject({ phase: 'error', managed: true, runtimePath: service.root });
  expect(state.logs.join('\n')).toContain('prior engine crash');
  expect(state.logs.join('\n')).toContain('code=17');
  expect(state.logs.join('\n')).toContain('decrypt failed');
  expect(state.logs.join('\n')).not.toContain(f.connection.token);
  await background.load(service);
  expect((await background.refresh()).running).toBe(true);
  expect(background.installedService!.root).toBe(service.root);
  await expect(readFile(path.join(service.root, '.portal-start-failure'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(path.join(service.root, '.portal-start-attempt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.skipIf(process.platform === 'win32')('shows terminal startup failure and explicitly restarts a loaded but exited service', async () => {
  const f = await fixture(); await f.service.enable(f.settings, f.connection);
  const root = f.service.installedService!.root;
  f.exited();
  await writeFile(path.join(root, '.portal-start-failure'), 'conflict');
  await writeFile(path.join(root, '.portal-start-attempt'), `${Math.floor(Date.now() / 1000)} 6`);
  expect(await f.service.portalState()).toMatchObject({ phase: 'error', message: expect.stringContaining('同一个 Being') });
  await writeFile(path.join(root, '.portal-start-failure'), 'crash-limit');
  expect(await f.service.portalState()).toMatchObject({ phase: 'error', message: expect.stringContaining('已停止自动重试') });
  await f.service.enable(f.settings, f.connection);
  expect(f.calls.filter(args => args[0] === 'kickstart')).toHaveLength(1);
  expect(f.service.state.running).toBe(true);
  await expect(readFile(path.join(root, '.portal-start-failure'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(path.join(root, '.portal-start-attempt'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.skipIf(process.platform === 'win32')('rebuilds background policy on every permission change and reuses equivalent default settings', async () => {
  const f = await fixture();
  for (const mode of ['full-access', 'supervised'] as const) {
    const previousRoot = f.service.installedService?.root;
    await f.service.enable({ ...f.settings, permissionMode: mode }, f.connection);
    const service = f.service.installedService!;
    expect(service.root).not.toBe(previousRoot);
    expect(await readFile(path.join(service.root, 'run.sh'), 'utf8')).toContain(`'--permission-mode' '${mode}'`);
    expect(await readFile(service.configPath!, 'utf8')).toContain(`permission_mode = "${mode}"`);
  }
  const defaultRoot = f.service.installedService!.root;
  await f.service.enable(f.settings, f.connection);
  expect(f.service.installedService!.root).toBe(defaultRoot);
});

it('replaces a stale or missing background engine at the same source path before reusing settings', async () => {
  const f = await fixture();
  const binary = path.join(f.root, 'source-engine');
  await writeFile(binary, 'old-engine', { mode: 0o700 });
  const settings = { ...f.settings, portalBinary: binary, permissionMode: 'supervised' as const };
  await f.service.enable(settings, f.connection);
  const original = f.service.installedService!.root;
  await writeFile(binary, 'new-engine');
  await f.service.enable(settings, f.connection);
  const updated = f.service.installedService!.root;
  expect(updated).not.toBe(original);
  expect(await readFile(path.join(updated, 'heart-portal'), 'utf8')).toBe('new-engine');
  await f.service.enable(settings, f.connection);
  expect(f.service.installedService!.root).toBe(updated);
  await rm(path.join(updated, 'heart-portal'));
  await f.service.enable(settings, f.connection);
  expect(f.service.installedService!.root).not.toBe(updated);
  expect(await readFile(path.join(f.service.installedService!.root, 'heart-portal'), 'utf8')).toBe('new-engine');
  expect(f.service.installedService!.rollback?.root).toBe(original);
  expect(await readFile(path.join(original, 'heart-portal'), 'utf8')).toBe('old-engine');
}, 30_000);

it('refreshes a service when only its bundled interpreters change and reuses the shared runtime', async () => {
  const f = await fixture();
  const source = path.join(f.root, 'portal-runtime');
  await mkdir(path.join(source, 'python'), { recursive: true });
  await mkdir(path.join(source, 'node'), { recursive: true });
  for (const id of ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]) {
    await writeFile(path.join(source, 'runtime.json'), JSON.stringify({ schema: 1, id, python: { version: '3', path: 'python/interpreter' }, node: { version: '24', path: 'node/interpreter' } }));
    await writeFile(path.join(source, 'interpreter'), id);
    await writeFile(path.join(source, 'python/interpreter'), id, { mode: 0o755 });
    await writeFile(path.join(source, 'node/interpreter'), id, { mode: 0o755 });
    const previous = f.service.installedService?.root;
    await f.service.enable(f.settings, f.connection);
    const current = f.service.installedService!.root;
    expect(current).not.toBe(previous);
    const shared = path.join(f.root, 'profile', 'portal-runtimes', id);
    expect(JSON.parse(await readFile(path.join(shared, 'runtime.json'), 'utf8')).id).toBe(id);
    expect(await readFile(path.join(current, 'run.sh'), 'utf8')).toContain(`HEART_PORTAL_RUNTIME_DIR='${shared}'`);
    if (previous) await expect(stat(path.join(previous, 'portal-runtime'))).rejects.toMatchObject({ code: 'ENOENT' });
    await f.service.enable(f.settings, f.connection);
    expect(f.service.installedService!.root).toBe(current);
  }
  const runtimes = path.join(f.root, 'profile', 'portal-runtimes');
  expect((await readdir(runtimes)).sort()).toEqual(['b'.repeat(64), 'c'.repeat(64)]);
  const current = f.service.installedService!;
  expect(current.rollback?.runtimeId).toBe('b'.repeat(64));
  expect(await readFile(path.join(current.rollback!.environment!.HEART_PORTAL_RUNTIME_DIR, 'python/interpreter'), 'utf8')).toBe('b'.repeat(64));
  expect((await readdir(f.service.runtimeDirectory, { withFileTypes: true })).filter(entry => entry.isDirectory())).toHaveLength(2);
});
