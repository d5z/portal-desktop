import pkg from '../package.json' with { type: 'json' };
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { githubMigration, parseReleaseTag } from './release-tag.mjs';
import bridge from '../desktop/github-migration.json' with { type: 'json' };
import targets from './release-targets.json' with { type: 'json' };

const args = process.argv.slice(2);
const migration = args.at(-1) === '--github-migration';
if (migration) args.pop();
const [input, output, inputVersion, layout] = args;
if (!input || !output || !inputVersion || args.length > 4 || (layout && !['target', 'legacy'].includes(layout))) {
  throw new Error('Usage: stage-release.mjs artifacts output <tag|version> [target|legacy] [--github-migration]');
}
const tag = /^(?:cn-)?v/.test(inputVersion) ? inputVersion : 'v' + inputVersion;
const { base, version } = migration ? githubMigration(tag) : parseReleaseTag(tag);
const assetVersion = migration ? base : version;
const needsBridge = version === bridge.releaseVersion;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function files(root) {
  const result = [];
  for (const item of await readdir(root, { withFileTypes: true })) {
    const file = path.join(root, item.name);
    result.push(...(item.isDirectory() ? await files(file) : [file]));
  }
  return result;
}
function exactlyOne(items, label) {
  if (items.length !== 1) throw new Error(`Expected exactly one ${label}, got ${items.length}`);
  return items[0];
}
await mkdir(output, { recursive: true });
if ((await readdir(output)).length) throw new Error('Release staging directory must be empty; refusing to include stale assets.');
// Older runs used runner labels. Require a complete set matching the successful jobs.
const artifacts = (await readdir(input)).filter(name => name.startsWith(pkg.productName + '-') || name.startsWith('portal-desktop-'));
const prefix = artifacts.some(name => name.startsWith(pkg.productName + '-')) ? pkg.productName + '-' : 'portal-desktop-';
const key = layout ?? (targets.every(t => artifacts.includes(prefix + t.legacy)) ? 'legacy' : 'target');
if (artifacts.length > targets.length) throw new Error('Unexpected extra release artifacts');
for (const target of targets) {
  const { platform, arch, target: label } = target;
  const artifact = prefix + target[key];
  const contents = await files(path.join(input, artifact));
  const metadata = exactlyOne(contents.filter(f => path.basename(f) === 'runtime-bundle.json'), 'runtime manifest');
  const bundle = JSON.parse(await readFile(metadata, 'utf8'));
  if (bundle.schema !== 1 || bundle.clientVersion !== base || (bundle.releaseVersion ?? bundle.clientVersion) !== version ||
      bundle.platform !== platform || bundle.arch !== arch) throw new Error(`Mismatched ${label} manifest`);
  const legacyZipName = needsBridge && platform === 'darwin' ? `portal-desktop-${version}-${label}.zip` : undefined;
  const zip = exactlyOne(contents.filter(f => f.endsWith('.zip') && path.basename(f) !== legacyZipName), 'platform ZIP');
  const legacyZip = legacyZipName && exactlyOne(contents.filter(f => path.basename(f) === legacyZipName), 'migration ZIP');
  // .NET's Windows ZIP writer can use backslashes. Match normalized names,
  // but read the original entry literally without extracting archive paths.
  const archive = JSON.parse(execFileSync('python3', ['-c', String.raw`
import hashlib, json, plistlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names = [(name, name.replace('\\', '/')) for name in z.namelist()]
    def one(suffix):
        found = [raw for raw, normalized in names if normalized.lower().endswith(suffix.lower())]
        if len(found) != 1: raise ValueError('Expected exactly one entry ending in ' + suffix + ', found ' + str(len(found)))
        return found[0]
    manifest = z.read(one('resources/runtime-bundle.json'))
    binary = one('resources/heart-portal' + ('.exe' if sys.argv[2] == 'win32' else ''))
    digest = hashlib.sha256()
    with z.open(binary) as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''): digest.update(chunk)
    if sys.argv[3]:
        root = 'Being.app/Contents/'
        with zipfile.ZipFile(sys.argv[3]) as bridge:
            info = plistlib.loads(bridge.read(root + 'Info.plist'))
            if info['CFBundleExecutable'] != 'Portal Desktop' or info['CFBundleDisplayName'] != 'Being':
                raise ValueError('Invalid migration executable or display name')
            if bridge.getinfo(root + 'MacOS/Portal Desktop').file_size == 0:
                raise ValueError('Missing migration executable')
            for name in ['runtime-bundle.json', 'heart-portal', 'app.asar']:
                entry = root + 'Resources/' + name
                if hashlib.sha256(bridge.read(entry)).digest() != hashlib.sha256(z.read(entry)).digest():
                    raise ValueError('Mismatched migration resource: ' + name)
    print(json.dumps({'manifest': hashlib.sha256(manifest).hexdigest(), 'binary': digest.hexdigest()}))
`, zip, platform, legacyZip || ''], { encoding: 'utf8' }));
  if (archive.manifest !== sha(await readFile(metadata))) throw new Error(`${label} packaged manifest mismatch`);
  if (archive.binary !== bundle.sha256) throw new Error(`${label} engine checksum mismatch`);
  await copyFile(zip, path.join(output, `${pkg.productName}-${assetVersion}-${label}.zip`));
  await copyFile(metadata, path.join(output, `runtime-bundle-${label}.json`));
  if (legacyZip) await copyFile(legacyZip, path.join(output, `portal-desktop-${assetVersion}-${label}.zip`));
  if (platform === 'darwin') {
    // The native build checks DMG installation and ZIP parity before upload.
    const dmg = exactlyOne(contents.filter(f => f.endsWith('.dmg')), 'macOS DMG');
    await copyFile(dmg, path.join(output, `${pkg.productName}-${assetVersion}-${label}.dmg`));
  }
  if (platform === 'win32') {
    const setup = exactlyOne(contents.filter(f => /setup\.exe$/i.test(f)), 'Windows Setup');
    await copyFile(setup, path.join(output, `${pkg.productName}-${assetVersion}-${label}-Setup.exe`));
    if (needsBridge) await copyFile(setup, path.join(output, `portal-desktop-${assetVersion}-${label}-Setup.exe`));
  }
}
const sums = [];
for (const name of (await readdir(output)).sort()) sums.push(`${sha(await readFile(path.join(output, name)))}  ${name}`);
await writeFile(path.join(output, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
console.log(`Validated and staged ${sums.length} release assets for ${version}.`);
