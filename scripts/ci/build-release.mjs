import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const { RELEASE_PLATFORM, RELEASE_ARCH, RELEASE_ARTIFACT } = process.env;
if (process.platform !== RELEASE_PLATFORM || process.arch !== RELEASE_ARCH) throw new Error('Release runner OS/Node architecture does not match its assigned target.');
if (process.env.PORTAL_DESKTOP_MAC_LOCAL_TEST === '1') throw new Error('Release builds cannot use ad-hoc signing.');
const source = JSON.parse(readFileSync('release-source.json', 'utf8'));
if (source.sha !== process.env.CI_COMMIT_SHA || source.tag !== process.env.CI_COMMIT_TAG) throw new Error('Release source differs from the validated tag.');
if (process.platform === 'darwin' && !process.env.MACOS_FINALIZE_SCRIPT) throw new Error('Configure MACOS_FINALIZE_SCRIPT for notarization and stapling before building a release.');
if (process.platform === 'win32' && !process.env.PORTAL_DESKTOP_BASELINE_SETUP) throw new Error('Provision a verified previous Windows installer as PORTAL_DESKTOP_BASELINE_SETUP.');
const out = path.resolve(process.env.PORTAL_DESKTOP_PACKAGE_OUT || 'out');
function run(file, args) {
  const result = spawnSync(file, args, { stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
// npm ships its executable JS entry point in this project's dependencies;
// invoking it through Node also works with Windows runners without a shell.
const npm = path.resolve('node_modules/npm/bin/npm-cli.js');
run(process.execPath, [npm, 'run', 'typecheck']);
run(process.execPath, [npm, 'run', 'make']);
run(process.execPath, [npm, 'run', 'test:all', '--', '--reuse-package']);
if (process.platform === 'darwin') {
  // Adapter must notarize/staple the app, rebuild ZIP/DMG from that app, sign
  // and notarize/staple DMG. Final checksums are generated later on Linux.
  run(process.execPath, ['scripts/ci/private-release-step.mjs', 'MACOS_FINALIZE_SCRIPT', out, source.tag]);
  const { productName } = JSON.parse(readFileSync('package.json', 'utf8'));
  const app = path.join(out, `${productName}-darwin-${process.arch}`, `${productName}.app`);
  const dmg = path.join(out, 'make', `${productName}-${source.version}-${process.arch}.dmg`);
  run('xcrun', ['stapler', 'validate', app]);
  run('xcrun', ['stapler', 'validate', dmg]);
  run('spctl', ['--assess', '--type', 'execute', app]);
  run(process.execPath, [npm, 'run', 'test:macos-package']);
  run(process.execPath, [npm, 'run', 'test:macos-upgrade']);
} else {
  process.env.PORTAL_DESKTOP_REQUIRE_HISTORICAL_BASELINE = '1';
  run(process.execPath, [npm, 'run', 'test:windows-upgrade']);
}
const destination = path.resolve('artifacts', RELEASE_ARTIFACT);
mkdirSync(destination, { recursive: true });
cpSync(path.join(out, 'make'), path.join(destination, 'make'), { recursive: true });
cpSync('resources/runtime-bundle.json', path.join(destination, 'runtime-bundle.json'));
