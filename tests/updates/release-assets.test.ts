import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import targets from '../../scripts/release-targets.json';

const execute = promisify(execFile);
const directories: string[] = [];
afterEach(async () => { for (const root of directories.splice(0)) await rm(root, { recursive: true, force: true }); });
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
// Publication assembles the three native CI artifacts on Linux using Python ZIP
// inspection; no Windows setup or disk image is executed by these tests.
async function releaseFixture(releaseVersion?: string, clientVersion = '0.1.4') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-release-assets-'));
  directories.push(root);
  const input = path.join(root, 'artifacts');
  for (const { target, platform, arch } of targets) {
    const directory = path.join(input, 'Being-' + target); await mkdir(directory, { recursive: true });
    const engine = Buffer.from(`fixture ${platform} ${arch}`);
    const bundle = Buffer.from(JSON.stringify({ schema: 1, clientVersion, releaseVersion, platform, arch, sha256: sha(engine) }));
    await writeFile(path.join(directory, 'runtime-bundle.json'), bundle);
    await execute('python3', ['-c', `
import sys, zipfile, plistlib
directory, manifest, ext, engine, version, target = sys.argv[1:]
for legacy in ([False, True] if not ext and version == '0.1.22-rc.4' else [False]):
    name = 'portal-desktop-' + version + '-' + target + '.zip' if legacy else 'app.zip'
    with zipfile.ZipFile(directory + '/' + name, 'w') as z:
        root = 'Being.app/Contents/'
        z.writestr(root+'Resources/runtime-bundle.json',manifest)
        z.writestr(root+'Resources/heart-portal'+ext,engine)
        z.writestr(root+'Resources/app.asar','fixture')
        executable = 'Portal Desktop' if legacy else 'Being'
        z.writestr(root+'MacOS/'+executable,'fixture')
        z.writestr(root+'Info.plist',plistlib.dumps(dict(CFBundleExecutable=executable,CFBundleDisplayName='Being')))
`, directory, bundle.toString(), platform === 'win32' ? '.exe' : '', engine.toString(), releaseVersion ?? '', target]);
    if (platform === 'win32') await writeFile(path.join(directory, 'App Setup.exe'), 'fixture setup');
    else await writeFile(path.join(directory, 'App.dmg'), `fixture signed disk image ${arch}`);
  }
  const stage = (name: string, layout?: 'target' | 'legacy', version = clientVersion, migration = false) => execute(process.execPath, [
    'scripts/stage-release.mjs', input, path.join(root, name), version, ...(layout ? [layout] : []), ...(migration ? ['--github-migration'] : []),
  ]);
  return { root, input, stage };
}

// These cases launch native Python ZIP inspection and the publication process.
describe('release staging', { timeout: 30_000 }, () => {
it.each(['cn-v0.1.22', 'cn-v0.1.23', 'v0.1.22', 'v0.1.22-rc.5', 'v0.1.23-rc.1', 'v0.1.22-beta.1'])('does not publish a GitHub changelog for %s', async tag => {
  await expect(execute(process.execPath, ['scripts/publish-changelog.mjs', tag], { env: {} }))
    .rejects.toThrow('Only stable releases');
});

it('publishes the exact RC 4 version with numeric GitHub asset links only after publication', async () => {
  const fixture = `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import assert from 'node:assert/strict';
    const assets = ['macos-arm64.dmg','macos-arm64.zip','macos-x64.dmg','macos-x64.zip',
      'windows-x64-Setup.exe','windows-x64.zip'].map(suffix => {
        const name = 'Being-0.1.22-' + suffix;
        return { name, state: 'uploaded', browser_download_url: 'https://example.org/' + name };
      });
    cp.execFile = (cmd, args, done) => {
      assert.equal(cmd, 'gh');
      assert.deepEqual(args, ['api', 'repos/d5z/portal-desktop/releases/tags/v0.1.22']);
      done(null, { stdout: JSON.stringify({ tag_name: 'v0.1.22', draft: process.env.DRAFT === '1',
        prerelease: false, body: 'RC notes', html_url: 'https://example.org/release', assets }) });
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://beings.town/api/admin/changelog');
      assert.equal(options.method, 'POST');
      const payload = JSON.parse(options.body);
      assert.equal(payload.version, 'v0.1.22-rc.4');
      assert.equal(payload.group, 'desktop');
      assert.ok(payload.body_markdown.startsWith('RC notes'));
      for (const asset of assets) assert.ok(payload.body_markdown.includes(asset.browser_download_url));
      return Response.json({ url: '/changelog/example' }, { status: 201 });
    };
    process.argv[2] = 'v0.1.22-rc.4';
    await import('./scripts/publish-changelog.mjs');
  `;
  const args = ['--input-type=module', '-e', fixture];
  const env = { GH_REPO: 'd5z/portal-desktop', CHANGELOG_KEY: 'fixture' };
  await expect(execute(process.execPath, args, { env: { ...env, DRAFT: '1' } })).rejects.toThrow('not a public release');
  expect((await execute(process.execPath, args, { env })).stdout).toContain('/changelog/example');
});

it.skipIf(process.platform === 'win32')('publishes both Mac architectures and Windows with separate installers, ZIPs, manifests and checksums', async () => {
  const { root, stage } = await releaseFixture();
  await stage('release', 'target');
  const output = path.join(root, 'release');
  const files = await readdir(output);
  expect(files.sort()).toEqual(['Being-0.1.4-macos-arm64.dmg', 'Being-0.1.4-macos-arm64.zip',
    'Being-0.1.4-macos-x64.dmg', 'Being-0.1.4-macos-x64.zip',
    'Being-0.1.4-windows-x64-Setup.exe', 'Being-0.1.4-windows-x64.zip',
    'SHA256SUMS.txt', 'runtime-bundle-macos-arm64.json', 'runtime-bundle-macos-x64.json', 'runtime-bundle-windows-x64.json']);
  const sums = await readFile(path.join(output, 'SHA256SUMS.txt'), 'utf8');
  const expected = await Promise.all(files.filter(name => name !== 'SHA256SUMS.txt')
    .map(async name => `${sha(await readFile(path.join(output, name)))}  ${name}`));
  expect(sums).toBe(expected.join('\n') + '\n');
  await expect(stage('release')).rejects.toThrow('must be empty');
});

it.skipIf(process.platform === 'win32')('stages the CN source tag with numeric public filenames', async () => {
  const { root, stage } = await releaseFixture('0.1.22', '0.1.22');
  await stage('cn', 'target', 'cn-v0.1.22');
  const files = await readdir(path.join(root, 'cn'));
  expect(files).toContain('Being-0.1.22-macos-arm64.dmg');
  expect(files).toContain('Being-0.1.22-windows-x64-Setup.exe');
  expect(files.some(name => /cn-|rc\./.test(name))).toBe(false);
});

it.skipIf(process.platform === 'win32')('stages the exact RC 4 build with numeric Being filenames and matching checksums only on GitHub', async () => {
  const { root, stage } = await releaseFixture('0.1.22-rc.4', '0.1.22');
  await stage('github', 'target', 'v0.1.22', true);
  const output = path.join(root, 'github');
  const sums = (await readFile(path.join(output, 'SHA256SUMS.txt'), 'utf8')).trim().split('\n');
  for (const { target, platform } of targets) {
    const name = 'Being-0.1.22-' + target + (platform === 'win32' ? '-Setup.exe' : '.zip');
    expect(sums).toContain(sha(await readFile(path.join(output, name))) + '  ' + name);
    const legacy = name.replace('Being-', 'portal-desktop-');
    const bytes = await readFile(path.join(output, legacy));
    expect(sums).toContain(sha(bytes) + '  ' + legacy);
    expect(sha(bytes) === sha(await readFile(path.join(output, name)))).toBe(platform === 'win32');
    expect(JSON.parse(await readFile(path.join(output, 'runtime-bundle-' + target + '.json'), 'utf8')))
      .toMatchObject({ clientVersion: '0.1.22', releaseVersion: '0.1.22-rc.4' });
  }
  await stage('api', 'target', 'v0.1.22-rc.4');
  const api = await readdir(path.join(root, 'api'));
  for (const { target, platform } of targets) {
    const asset = 'portal-desktop-0.1.22-rc.4-' + target + (platform === 'win32' ? '-Setup.exe' : '.zip');
    expect(api).toContain(asset);
    expect(sha(await readFile(path.join(root, 'api', asset)))).toBe(sha(await readFile(path.join(output, asset.replace('-rc.4', '')))));
  }
  await expect(stage('stable', 'target')).rejects.toThrow('Mismatched');
  await expect(stage('later', 'target', 'v0.1.23', true)).rejects.toThrow('migration requires');
  for (const version of ['0.1.22', '0.1.22-beta.1', '0.1.22-rc.3']) {
    const other = await releaseFixture(version, '0.1.22');
    await expect(other.stage('github', 'target', 'v0.1.22', true)).rejects.toThrow('Mismatched');
  }
});

it.skipIf(process.platform === 'win32')('refuses a missing migration ZIP or a renamed copy of the standard Being ZIP', async () => {
  const { input, stage } = await releaseFixture('0.1.22-rc.4', '0.1.22');
  const dir = path.join(input, 'Being-macos-arm64');
  const file = path.join(dir, 'portal-desktop-0.1.22-rc.4-macos-arm64.zip');
  await rm(file);
  await expect(stage('missing', 'target', 'v0.1.22', true)).rejects.toThrow('migration ZIP');
  await writeFile(file, await readFile(path.join(dir, 'app.zip')));
  await expect(stage('invalid', 'target', 'v0.1.22-rc.4')).rejects.toThrow('Invalid migration executable');
});

it.skipIf(process.platform === 'win32').each(['beta.2', 'rc.1'])('stages %s packages only under their embedded release version', async suffix => {
  const version = '0.1.4-' + suffix;
  const { root, stage } = await releaseFixture(version);
  await stage('release', 'target', 'v' + version);
  const files = await readdir(path.join(root, 'release'));
  expect(files).toHaveLength(10);
  expect(files.filter(name => name.startsWith('Being-'))).toEqual([
    `Being-${version}-macos-arm64.dmg`, `Being-${version}-macos-arm64.zip`,
    `Being-${version}-macos-x64.dmg`, `Being-${version}-macos-x64.zip`,
    `Being-${version}-windows-x64-Setup.exe`, `Being-${version}-windows-x64.zip`,
  ]);
  await expect(stage('stable')).rejects.toThrow('Mismatched');
  await expect(stage('other', 'target', '0.1.4-beta.3')).rejects.toThrow('Mismatched');
});

it.skipIf(process.platform === 'win32')('accepts complete historical runs without mixing runner and target IDs', async () => {
  const { root, input, stage } = await releaseFixture();
  await stage('current');
  await rename(path.join(input, 'Being-macos-arm64'), path.join(input, 'Being-macos-14'));
  await expect(stage('mixed')).rejects.toThrow('Being-macos-arm64');
  await rename(path.join(input, 'Being-macos-x64'), path.join(input, 'Being-macos-15-intel'));
  await rename(path.join(input, 'Being-windows-x64'), path.join(input, 'Being-windows-latest'));
  await expect(stage('wrong-jobs', 'target')).rejects.toThrow('Being-macos-arm64');
  for (const { legacy } of targets) await rename(path.join(input, 'Being-' + legacy), path.join(input, 'portal-desktop-' + legacy));
  await stage('previous', 'legacy');
  expect(await readFile(path.join(root, 'previous', 'SHA256SUMS.txt'), 'utf8'))
    .toBe(await readFile(path.join(root, 'current', 'SHA256SUMS.txt'), 'utf8'));
});

it.skipIf(process.platform === 'win32').each(['Being-macos-arm64', 'Being-macos-x64'])(
  'requires exactly one DMG and ZIP for %s', async artifact => {
    const { input, stage } = await releaseFixture();
    const mac = path.join(input, artifact);
    await rm(path.join(mac, 'App.dmg'));
    await expect(stage('missing-dmg')).rejects.toThrow('macOS DMG');
    await writeFile(path.join(mac, 'App.dmg'), 'fixture signed disk image');
    await writeFile(path.join(mac, 'Duplicate.dmg'), 'duplicate');
    await expect(stage('duplicate-dmg')).rejects.toThrow('macOS DMG');
    await rm(path.join(mac, 'Duplicate.dmg'));
    await writeFile(path.join(mac, 'Duplicate.zip'), 'duplicate');
    await expect(stage('duplicate-zip')).rejects.toThrow('platform ZIP');
    await rm(path.join(mac, 'Duplicate.zip'));
    await rm(path.join(mac, 'app.zip'));
    await expect(stage('missing-zip')).rejects.toThrow('platform ZIP');
  });

it.skipIf(process.platform === 'win32')('refuses to publish an incomplete release without the Intel artifact', async () => {
  const { input, stage } = await releaseFixture();
  await rm(path.join(input, 'Being-macos-x64'), { recursive: true });
  await expect(stage('missing-intel')).rejects.toThrow('Being-macos-x64');
});

it.skipIf(process.platform === 'win32')('rejects Intel manifests for the wrong architecture and tampered packaged engines', async () => {
  const { input, stage } = await releaseFixture();
  const intel = path.join(input, 'Being-macos-x64');
  const manifest = path.join(intel, 'runtime-bundle.json');
  const original = await readFile(manifest);
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(original.toString()), arch: 'arm64' }));
  await expect(stage('wrong-arch')).rejects.toThrow('Mismatched macos-x64 manifest');
  await writeFile(manifest, original);
  await execute('python3', ['-c', 'import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n z.writestr("App/resources/runtime-bundle.json",sys.argv[2])\n z.writestr("App/resources/heart-portal","wrong engine")',
    path.join(intel, 'app.zip'), original.toString()]);
  await expect(stage('wrong-engine')).rejects.toThrow('macos-x64 engine checksum mismatch');
});

});
