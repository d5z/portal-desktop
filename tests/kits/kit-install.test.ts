import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { HomeKitPreparation } from '../../desktop/shared/home/api';
import { localKits } from '../../desktop/main/kits/catalog';
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, open, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { c as archive } from 'tar';
import { KitInstaller, archivePath, dotenv, downloadKit, unpackKit } from '../../desktop/main/kits/install';
import { kitRuntime, migrateKitCommands } from '../../desktop/main/kits/runtime';
import { SettingsStore } from '../../desktop/main/app/settings';
import * as fileOperations from '../../desktop/main/platform/file-operations';
import type { Settings } from '../../desktop/shared/types';
const dirs: string[] = [];
const python = path.resolve('resources/portal-runtime/python', process.platform === 'win32' ? 'python.exe' : 'bin/python3');
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
async function fixture(extra = {}, files: Record<string, string> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'beings-install-')); dirs.push(dir);
  const source = path.join(dir, 'source'); await mkdir(source);
  const manifest = { name: 'fixture-kit', version: '1', command: [process.execPath, '{{KIT_DIR}}/server.mjs'], tools: [{ name: 'ping', description: 'Ping' }], ...extra };
  await writeFile(path.join(source, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(path.join(source, 'server.mjs'), `import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line',line=>{ const r=JSON.parse(line); if(r.id==null)return;
if(r.method==='tools/call')throw Error('Installer must not invoke tools');
const result=r.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[{name:'ping',description:'真实工具',inputSchema:{type:'object'}}]};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n'); });`);
  for (const [name, value] of Object.entries(files)) await writeFile(path.join(source, name), value);
  const file = path.join(dir, 'kit.tar.gz'); await archive({ gzip: true, cwd: source, file }, ['manifest.json', 'server.mjs', ...Object.keys(files)]);
  const config = path.join(dir, 'portal.toml'); const kits = path.join(dir, 'kits');
  await writeFile(config, `kits_dir = ${JSON.stringify(kits)}\nkits_enabled = true\n`);
  const settings: Settings = { endpoint: '', being: '', hasToken: true, workspace: dir, portalBinary: process.execPath, portalName: 'test', autoStart: false, allowExec: false, kitsEnabled: true, portalConfigPath: config };
  const data = await readFile(file); const requests: any[] = [];
  const installer = new KitInstaller(async (url, options) => { requests.push([url, options]); return String(url).endsWith('/download') ? new Response(data) : Response.json({ name: manifest.name, version: manifest.version, manifest }); },
    {node: process.execPath, python, pnpm: path.resolve('node_modules/pnpm/bin/pnpm.mjs')});
  return { dir, source, data, kits, settings, installer, requests };
}
it('downloads and atomically activates a Kit for Portal without a manual import', async () => {
  const f = await fixture(); const plan = await f.installer.prepare('fixture-id', f.settings);
  expect(plan.tools).toBe(1); expect(plan.sha256).toHaveLength(64);
  await expect(stat(path.join(f.kits, plan.name))).rejects.toThrow();
  const result = await f.installer.install({ ticket: plan.ticket, environment: {} }, f.settings);
  expect(result.tools).toBe(1);
  const manifest = JSON.parse(await readFile(path.join(f.kits, plan.name, 'manifest.json'), 'utf8'));
  expect(manifest.tools[0].description).toBe('Ping');
  expect(manifest.tools[0].params.type).toBe('object');
  expect(manifest.command[1]).toBe(path.join(f.kits, plan.name) + '/server.mjs');
  expect(f.requests[0][1].headers.Authorization).toBeUndefined();
  await expect(f.installer.prepare('fixture-id', f.settings)).rejects.toThrow('同名');
});
it.skipIf(process.platform !== 'win32')('publishes the same Kit after a Windows reader releases its manifest', async () => {
  const f = await fixture();
  const plan = await f.installer.prepare('fixture-id', f.settings);
  const target = path.join(f.kits, plan.name);
  const move = fileOperations.renameFile;
  const moves = vi.spyOn(fileOperations, 'renameFile').mockImplementationOnce(async (from, to) => {
    const reader = await open(path.join(from, 'manifest.json'), 'r');
    try {
      await move(from, to);
    } catch (error) {
      expect(error).toMatchObject({ code: 'EPERM', failure: { win32Code: 5 } });
      expect(existsSync(target)).toBe(false);
      throw error;
    } finally {
      await reader.close();
    }
  });
  try {
    await f.installer.install({ ticket: plan.ticket, environment: {} }, f.settings);
    expect(moves.mock.calls.length).toBeGreaterThan(1);
    expect(new Set(moves.mock.calls.map(([from]) => from)).size).toBe(1);
    const receipt = JSON.parse(await readFile(path.join(target, '.beings-install.json'), 'utf8'));
    expect(receipt.sha256).toBe(plan.sha256);
    await expect(f.installer.install({ ticket: plan.ticket, environment: {} }, f.settings)).rejects.toThrow('已过期');
  } finally {
    moves.mockRestore();
  }
}, 40_000);

it.each([false, true])('installs a Node Kit through pnpm after approval (legacy lock: %s)', async legacy => {
  const pkg = {name: 'kit-test', version: '1.0.0', scripts: {postinstall: 'node install.cjs'}};
  const f = await fixture({command: ['node', '{{KIT_DIR}}/server.mjs']}, {
    'package.json': JSON.stringify(pkg),
    'install.cjs': "require('fs').writeFileSync('installed.txt', process.env.npm_config_user_agent)",
    ...(legacy && {'package-lock.json': JSON.stringify({lockfileVersion: 3, packages: {'': pkg}})}),
  });
  const plan = await f.installer.prepare('fixture-id', f.settings);
  expect(plan.dependency).toBe('npm'); // Existing Kit protocol.
  await expect(stat(path.join(f.kits, plan.name))).rejects.toThrow();
  vi.stubEnv('NODE_OPTIONS', '--require=missing-host-module');
  try {
    await f.installer.install({ticket: plan.ticket, environment: {}}, f.settings);
  } finally { vi.unstubAllEnvs(); }
  const installed = JSON.parse(await readFile(path.join(f.kits, plan.name, 'manifest.json'), 'utf8'));
  expect(installed.command[0]).toBe('node');
  expect(await readFile(path.join(f.kits, plan.name, 'installed.txt'), 'utf8')).toMatch(/^pnpm\//);
}, 15000);

it.each(['node', 'python', 'python3'])('keeps %s portable when the app moves', async interpreter => {
  const f = await fixture({command: [interpreter, '--version']});
  const plan = await f.installer.prepare('fixture-id', f.settings);
  await f.installer.install({ticket: plan.ticket, environment: {}}, f.settings);
  const installed = JSON.parse(await readFile(path.join(f.kits, plan.name, 'manifest.json'), 'utf8'));
  expect(installed.command).toEqual([interpreter, '--version']);
});

it.each([true, false])('migrates only receipted bundled Kit commands (previous app present: %s)', async present => {
  const f = await fixture();
  const previous = path.join(f.dir, 'old app', 'heart-portal');
  const runtime = await kitRuntime(f.dir, path.join(f.dir, 'current app', 'portal-runtime'), 'unused');
  const oldRuntime = await kitRuntime(undefined, path.join(path.dirname(previous), 'portal-runtime'), 'unused');
  if (present) {
    for (const file of [oldRuntime.node, oldRuntime.python]) {
      await mkdir(path.dirname(file), {recursive:true});
      await writeFile(file, 'old executable');
    }
  }
  const cases = [
    ['managed', oldRuntime.node, runtime.stable ? runtime.node : 'node'],
    ['python', oldRuntime.python, runtime.stable ? runtime.python : 'python3'],
    ['imported', oldRuntime.node, oldRuntime.node],
    ['author', process.execPath, process.execPath],
    ['local', path.join(f.kits, 'local', 'node'), path.join(f.kits, 'local', 'node')],
  ];
  for (const [name, command] of cases) {
    const dir = path.join(f.kits, name);
    await mkdir(dir, {recursive: true});
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({name, version: '1', command: [command, 'arg'], tools: [], extra: true}));
    if (name !== 'imported') await writeFile(path.join(dir, '.beings-install.json'), JSON.stringify({sha256:'a'.repeat(64)}));
  }
  await migrateKitCommands(f.settings, previous, runtime);
  for (const [name, , command] of cases) {
    const manifest = JSON.parse(await readFile(path.join(f.kits, name, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({command: [command, 'arg'], extra: true});
  }
});

it('upgrades writable Kits and retries a failed migration after configuration was saved', async () => {
  const f = await fixture();
  const previous = path.join(f.dir, 'old', 'heart-portal');
  const oldRuntime = await kitRuntime(undefined, path.join(f.dir, 'old', 'portal-runtime'), 'unused');
  const runtime = await kitRuntime(f.dir, path.join(f.dir, 'new', 'resources', 'portal-runtime'), 'unused');
  const safeStorage = {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'fixture',
    encryptString: (text: string) => Buffer.from(text), decryptString: (data: Buffer) => data.toString(),
  };
  const original = new SettingsStore(f.dir, safeStorage, previous);
  await original.save({ ...f.settings, connectionLink: 'https://example.org/demo/?token=fixture' });
  for (const name of ['blocked', 'writable']) {
    const dir = path.join(f.kits, name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ name, version: '1', command: [oldRuntime.node], tools: [] }));
    await writeFile(path.join(dir, '.beings-install.json'), JSON.stringify({ sha256: 'a'.repeat(64) }));
  }
  const commands = async () => (await localKits(f.settings)).kits.map(kit => kit.command[0]);
  const current = runtime.stable ? runtime.node : 'node';
  const app = { getPath: () => f.dir, getAppPath: () => path.join(f.dir, 'new') };
  vi.doMock('electron', () => ({ app, safeStorage }));
  const errorLog = { report: vi.fn() };
  const write = fileOperations.writeFileAtomically;
  const failure = new Error('Kit directory is read-only');
  const lock = vi.spyOn(fileOperations, 'writeFileAtomically').mockImplementation(async (file, ...args) => {
    if (file === path.join(f.kits, 'blocked', 'manifest.json')) throw failure;
    return write(file, ...args);
  });
  try {
    const { loadDesktopConfiguration } = await import('../../desktop/main/app/configuration');
    const boot = () => loadDesktopConfiguration(errorLog, runtime);
    const first = await boot();
    expect(first.store.settings.portalBinary).toBe(first.binary);
    expect(errorLog.report).toHaveBeenCalledWith('kit-runtime-migration', failure);
    expect(await commands()).toEqual([oldRuntime.node, current]);
    lock.mockRestore();
    const second = await boot();
    expect(await commands()).toEqual([current, current]);
    const reloaded = new SettingsStore(f.dir, safeStorage, second.binary);
    await reloaded.load();
    expect(reloaded.previousPortalBinary).toBeUndefined();
  } finally {
    lock.mockRestore();
    vi.doUnmock('electron');
  }
});

it.skipIf(process.platform === 'win32' || !existsSync(python)).each(['present', 'removed', 'interrupted'])(
  'keeps installed packages when migrating a legacy venv (%s)', async scenario => {
    const f = await fixture();
    const previous = path.join(f.dir, 'old app', 'heart-portal');
    const oldRoot = path.join(path.dirname(previous), 'portal-runtime');
    await mkdir(oldRoot, {recursive:true});
    await symlink(path.resolve('resources/portal-runtime/python'), path.join(oldRoot, 'python'));
    const runtime = await kitRuntime(f.dir, path.resolve('resources/portal-runtime'), 'unused');
    const dir = path.join(f.kits, 'legacy');
    const venv = path.join(dir, '.venv');
    const command = path.join(venv, 'bin/python');
    await mkdir(dir, {recursive:true});
    execFileSync(path.join(oldRoot, 'python/bin/python3'), ['-I', '-B', '-m', 'venv', '--without-pip', venv]);
    const site = execFileSync(command, ['-I', '-c', 'import site; print(site.getsitepackages()[0])'], {encoding:'utf8'}).trim();
    await writeFile(path.join(site, 'retained.py'), 'value = 42');
    const manifest = {name:'legacy', version:'1', command:[command], tools:[]};
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(path.join(dir, '.beings-install.json'), JSON.stringify({sha256:'a'.repeat(64)}));
    const config = path.join(venv, 'pyvenv.cfg');
    const original = await readFile(config, 'utf8');
    expect(original).toContain('home = ' + path.join(oldRoot, 'python/bin'));
    if (scenario === 'interrupted') {
      // The interpreter link was replaced but pyvenv.cfg was not committed.
      const link = path.join(venv, 'bin/python3');
      await rm(link);
      await symlink(runtime.python, link);
    }
    if (scenario !== 'present') await rm(oldRoot, {recursive:true});
    await migrateKitCommands(f.settings, previous, runtime);
    if (scenario === 'present') await rm(oldRoot, {recursive:true});
    expect(await readFile(config, 'utf8')).toContain('home = ' + path.dirname(runtime.python));
    expect(execFileSync(command, ['-I', '-c', 'import retained; print(retained.value)'], {encoding:'utf8'}).trim()).toBe('42');
  },
);

it('leaves a user-managed virtual environment in a receipted Kit alone', async () => {
  const f = await fixture();
  const previous = path.join(f.dir, 'old app', 'heart-portal');
  const runtime = await kitRuntime(f.dir, path.join(f.dir, 'new app', 'portal-runtime'), 'unused');
  const dir = path.join(f.kits, 'custom');
  const venv = path.join(dir, '.venv');
  const command = path.join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  await mkdir(path.dirname(command), {recursive:true});
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({name:'custom', version:'1', command:[command], tools:[]}));
  await writeFile(path.join(dir, '.beings-install.json'), JSON.stringify({sha256:'a'.repeat(64)}));
  const config = path.join(venv, 'pyvenv.cfg');
  const original = 'home = ' + path.join(f.dir, 'own-python') + '\n';
  await writeFile(config, original);
  await migrateKitCommands(f.settings, previous, runtime);
  expect(await readFile(config, 'utf8')).toBe(original);
});

it.skipIf(process.platform === 'win32')('keeps the bundled Node ahead of system tools when the application moves', async () => {
  const f = await fixture({command: ['node', '-p', 'process.versions.node']});
  const original = path.join(f.dir, 'old app', 'portal-runtime');
  const moved = path.join(f.dir, 'new app', 'portal-runtime');
  await mkdir(path.join(original, 'node/bin'), {recursive: true});
  await symlink(process.execPath, path.join(original, 'node/bin/node'));
  const manifest = JSON.parse(await readFile(path.join(f.source, 'manifest.json'), 'utf8'));
  const installer = new KitInstaller(async url => String(url).endsWith('/download') ? new Response(f.data)
    : Response.json({ name: manifest.name, version: manifest.version, manifest }), await kitRuntime(f.dir, original, 'unused'));
  const plan = await installer.prepare('fixture-id', f.settings);
  await installer.install({ticket: plan.ticket, environment: {}}, f.settings);
  const { command } = JSON.parse(await readFile(path.join(f.kits, plan.name, 'manifest.json'), 'utf8'));
  const run = () => execFileSync(command[0], command.slice(1), { encoding: 'utf8', env: { PATH: f.dir } }).trim();
  expect(run()).toBe(process.versions.node);
  await rename(path.dirname(original), path.dirname(moved));
  await kitRuntime(f.dir, moved, 'unused');
  expect(run()).toBe(process.versions.node);
});

it.skipIf(!existsSync(python))('creates a working Kit venv from the bundled Python without a host interpreter', async () => {
  const f = await fixture({command: ['python3', '{{KIT_DIR}}/server.py']}, {
    'requirements.txt': '--no-index\n',
    'server.py': 'import sys, pip; print(sys.base_prefix)',
  });
  const settings = {...f.settings, portalEnvironmentPath: f.dir};
  const plan = await f.installer.prepare('fixture-id', settings);
  vi.stubEnv('PYTHONHOME', path.join(f.dir, 'missing'));
  try {
    await f.installer.install({ticket:plan.ticket, environment:{}}, settings);
  } finally { vi.unstubAllEnvs(); }
  const {command} = JSON.parse(await readFile(path.join(f.kits, plan.name, 'manifest.json'), 'utf8'));
  expect(command[0]).toContain(path.join(f.kits, plan.name, '.venv'));
  expect(execFileSync(command[0], command.slice(1), {encoding:'utf8', env:{...process.env, PATH:f.dir}}).trim())
    .toEqual(path.resolve('resources/portal-runtime/python'));
}, 30000);

it('honors provision.platforms from a downloaded Windows-only Kit', async () => {
  const f = await fixture({ provision: { platforms: ['win32'] } });
  if (process.platform === 'win32') {
    const plan = await f.installer.prepare('fixture-id', f.settings);
    expect(plan.name).toBe('fixture-kit');
    await f.installer.discard(plan.ticket);
  } else {
    await expect(f.installer.prepare('fixture-id', f.settings)).rejects.toThrow('不支持当前系统');
  }
});
it('persists scoped environment in Portal dotenv without wrapping the command', async () => {
  const f = await fixture({ provision: { env: [{ name: 'FIXTURE_KEY', required: true }] } });
  const plan = await f.installer.prepare('fixture-id', f.settings);
  await expect(f.installer.install({ ticket: plan.ticket, environment: { FIXTURE_KEY: '' } }, f.settings)).rejects.toThrow('请填写');
  const secret = "key'with $shell\nand a \\\"quote";
  await f.installer.install({ ticket: plan.ticket, environment: { FIXTURE_KEY: secret } }, f.settings);
  const target = path.join(f.kits, plan.name); const manifest = JSON.parse(await readFile(path.join(target, 'manifest.json'), 'utf8'));
  expect(JSON.stringify(manifest)).not.toContain('key\'with');
  expect(await readFile(path.join(target, '.env'), 'utf8')).toBe(dotenv({ FIXTURE_KEY: secret }));
  expect(manifest.command[0]).toBe(process.execPath);
  await expect(stat(path.join(target, '.beings-launch.ps1'))).rejects.toThrow();
  await expect(stat(path.join(target, '.beings-launch.sh'))).rejects.toThrow();
});
it('allows an untouched optional environment field during installation', async () => {
  const f = await fixture({ provision: { env: [{ name: 'OPTIONAL_KEY', required: false }] } });
  const plan = await f.installer.prepare('fixture-id', f.settings);
  const result = await f.installer.install({ ticket: plan.ticket, environment: {} }, f.settings);
  expect(result.name).toBe(plan.name);
  await expect(stat(path.join(f.kits, plan.name, '.env'))).rejects.toThrow();
});
it('rejects changed settings and cancels staging without exposing an installed manifest', async () => {
  const f = await fixture();
  const plan = await f.installer.prepare('fixture-id', f.settings);
  await expect(f.installer.install({ ticket: plan.ticket, environment: {} }, { ...f.settings, portalName: 'changed' })).rejects.toThrow('配置已改变');
  await expect(stat(path.join(f.kits, plan.name))).rejects.toThrow();
  await f.installer.discard(plan.ticket);
  await expect(f.installer.install({ ticket: plan.ticket, environment: {} }, f.settings)).rejects.toThrow('已过期');
});
it('refuses traversal, Windows special paths, malicious redirects, oversized downloads and non-archives', async () => {
  for (const p of ['../escape', '/absolute', 'C:/evil', 'a\\b', 'a/../b', 'a:stream', 'CON', 'foo./bar']) expect(() => archivePath(p)).toThrow();
  expect(archivePath('./safe/file.js')).toBe('safe/file.js');
  let calls = 0;
  await expect(downloadKit('safe', async () => { calls++; return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }); })).rejects.toThrow('下载源');
  expect(calls).toBe(1);
  await expect(downloadKit('safe', async () => new Response('x', { headers: { 'content-length': String(65 * 1024 * 1024) } }))).rejects.toThrow('64 MB');
  const f = await fixture(); await expect(unpackKit(Buffer.from('<html>error</html>'), path.join(f.dir, 'bad'))).rejects.toThrow('tar.gz');
});
it.skipIf(process.platform === 'win32')('rejects archive symlinks before exposing files to Portal', async () => {
  const f = await fixture(); await symlink('/tmp', path.join(f.source, 'evil'));
  const file = path.join(f.dir, 'bad.tar.gz'); await archive({ gzip: true, cwd: f.source, file }, ['evil']);
  await expect(unpackKit(await readFile(file), path.join(f.dir, 'extract'))).rejects.toThrow('链接');
});
it('uses Grove provision fields missing from the archive and refuses a mismatched bundle', async () => {
  const f = await fixture(); const manifest = JSON.parse(await readFile(path.join(f.source, 'manifest.json'), 'utf8'));
  let name = manifest.name;
  const installer = new KitInstaller(async url => String(url).endsWith('/download') ? new Response(f.data) : Response.json({ name, version: manifest.version, manifest: { provision: { env: [{ name: 'CATALOG_KEY', description: 'From Grove', required: true }] } } }));
  const plan = await installer.prepare('fixture-id', f.settings);
  expect(plan.environment).toEqual([{ name: 'CATALOG_KEY', description: 'From Grove', required: true }]);
  await installer.discard(plan.ticket); name = 'different-kit';
  await expect(installer.prepare('fixture-id', f.settings)).rejects.toThrow('不一致');
});
it('does not download App repositories or entries without an installable Kit bundle', async () => {
  const f = await fixture();
  const fetcher = async (url: string | URL | Request) => {
    if (String(url).endsWith('/download')) throw new Error('Unexpected download');
    return Response.json({ name: 'fixture-kit', version: '1', kind: 'app', repo_url: 'https://github.com/example/app', has_bundle: false });
  };
  await expect(new KitInstaller(fetcher as typeof fetch).prepare('app-id', f.settings)).rejects.toThrow('App 没有 Kit bundle');
  const noBundle = async (url: string | URL | Request) => {
    if (String(url).endsWith('/download')) throw new Error('Unexpected download');
    return Response.json({ name: 'fixture-kit', version: '1', kind: 'kit', has_bundle: false });
  };
  await expect(new KitInstaller(noBundle as typeof fetch).prepare('kit-id', f.settings)).rejects.toThrow('没有可下载');
});

async function homePreparation(f: Awaited<ReturnType<typeof fixture>>): Promise<HomeKitPreparation> {
  const releaseId = '20000000-0000-8000-8000-000000000001';
  const sha256 = createHash('sha256').update(f.data).digest('hex');
  const manifest = JSON.parse(await readFile(path.join(f.source, 'manifest.json'), 'utf8'));
  return { sourceId: 'original-town-id', releaseId, archive: f.data, detail: {
    kind: 'local_kit', app: { release_id: releaseId, kit_id: 'town/original-town-id', name: 'Display name differs from manifest', icon_url: null, version: manifest.version, description: '', runtimes: ['local'], requires_accounts: false, account_providers: [], category: 'other', availability: 'listed', unavailable_reason: null, installation_ids: [], local_install: {kind: 'town', source_id: 'original-town-id'} },
    local_kit: { source_id: 'original-town-id', installer: 'desktop_legacy', tools: [], install_manifest: { ...manifest, command: {posix: [process.execPath, '{{KIT_HOME}}/server.mjs'], windows: [process.execPath, '{{KIT_HOME}}/server.mjs']}, provision: {env: [{name: 'OPTIONAL_KEY', required: false}]} }, bundle: { download_url: `v1/local-kit-bundles/${releaseId}/${sha256}`, sha256, size_bytes: f.data.length } },
  }};
}
it('installs a Home archive with its published manifest, portable paths and source receipt without Town', async () => {
  const f = await fixture(); const home = await homePreparation(f);
  const plan = await f.installer.prepare(home.sourceId, f.settings, home);
  expect(plan.environment).toEqual([{name:'OPTIONAL_KEY', description:'', required:false}]);
  expect(f.requests).toEqual([]);
  await f.installer.install({ticket:plan.ticket, environment:{}}, f.settings);
  const manifest = JSON.parse(await readFile(path.join(f.kits, plan.name, 'manifest.json'), 'utf8'));
  expect(manifest.command).toEqual([process.execPath, path.join(f.kits, plan.name) + '/server.mjs']);
  const kit = (await localKits(f.settings)).kits[0];
  expect(kit.installSource).toEqual({sourceId: home.sourceId, releaseId: home.releaseId, sha256: plan.sha256});
  expect(f.requests).toEqual([]);
});
it.each(['hash', 'size', 'source', 'release', 'missing', 'remote', 'name', 'version'] as const)('rejects invalid Home %s without falling back to Town or activating files', async issue => {
  const f = await fixture(); const home = await homePreparation(f);
  const local = home.detail.local_kit;
  if (issue === 'hash') home.archive = Uint8Array.from(f.data, value => value ^ 1);
  if (issue === 'size') local.bundle!.size_bytes++;
  if (issue === 'source') local.source_id = 'another-source';
  if (issue === 'release') home.detail.app.release_id = 'another-release';
  if (issue === 'missing') local.bundle = null;
  if (issue === 'remote') local.bundle!.download_url = 'https://beings.town/api/grove/original-town-id/download';
  if (issue === 'name') local.install_manifest.name = 'another-name';
  if (issue === 'version') local.install_manifest.version = '2';
  await expect(f.installer.prepare(home.sourceId, f.settings, home)).rejects.toThrow();
  expect((await localKits(f.settings)).kits).toEqual([]);
  expect(f.requests).toEqual([]);
});
