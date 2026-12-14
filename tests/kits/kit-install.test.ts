import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { HomeKitPreparation } from '../../desktop/shared/home/api';
import { localKits } from '../../desktop/main/kits/catalog';
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { c as archive } from 'tar';
import { KitInstaller, archivePath, dotenv, downloadKit, unpackKit } from '../../desktop/main/kits/install';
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
  expect(installed.command[0]).toBe(process.execPath);
  expect(await readFile(path.join(f.kits, plan.name, 'installed.txt'), 'utf8')).toMatch(/^pnpm\//);
}, 15000);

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
