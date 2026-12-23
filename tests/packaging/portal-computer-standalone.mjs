import { checkPortalCapabilities } from '../../scripts/portal-capabilities.mjs';
// Run against a local release bundle. Upstream source and CLI are not needed.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { listPackage, extractFile } from '@electron/asar';

if (process.platform !== 'darwin') {
  console.log('SKIP: inspect a macOS app bundle on macOS.');
  process.exit(0);
}
const root = path.resolve(process.argv[2] ?? `out/Being-darwin-${process.arch}/Being.app`);
const resources = path.join(root, 'Contents/Resources');
const archive = path.join(resources, 'app.asar');
const executable = path.join(resources, 'heart-portal');
const portal = readFileSync(executable);
const bundled = [...readdirSync(root, { recursive: true }), ...listPackage(archive)];
const separateDriver = /(?:^|[\\/])(?:Portal Computer\.app(?:[\\/]|$)|portal-computer(?:\.exe)?$)/i;
assert.equal(
  bundled.find((file) => separateDriver.test(file)),
  undefined,
  'macOS must not package a second Portal Computer app or executable',
);
const dependency = /(?:^|[\\/])(?:@?stablyai|orca(?:[-_. /\\]|$)|orcacomputeruse)/i;
assert.equal(
  bundled.find((file) => dependency.test(file)),
  undefined,
  'Unexpected third-party runtime in release',
);
const client = extractFile(archive, '.vite/build/main.js').toString('utf8');
assert.match(client, /portal_computer/);
assert.doesNotMatch(client, /Portal Computer\.app/);
assert.match(client, /--desktop-computer/);
assert.doesNotMatch(client, /--window-preview/);
checkPortalCapabilities(executable);
const foreign =
  /\b(?:ORCA_[A-Z_]+|OrcaComputerUse\w*|orca-computer-use|orca:\/\/|orca computer|orca\.app|orca\.sock|com\.stablyai|stablyai\/orca)\b/i;
for (const [name, data] of [
  ['main', client],
  ['preload', extractFile(archive, '.vite/build/preload.js')],
  ['Portal', portal],
]) {
  const hit = foreign.exec(data.toString('latin1'));
  assert(!hit, `${name}: found external runtime reference ${hit?.[0]}`);
}
const { portalIdentifier } = JSON.parse(
  readFileSync(new URL('../../desktop/macos-signing.json', import.meta.url), 'utf8'),
);
execFileSync('/usr/bin/codesign', [
  '--verify', '--strict', '-R', `=identifier "${portalIdentifier}"`, executable,
]);
const linked = execFileSync('/usr/bin/otool', ['-L', executable], { encoding: 'utf8' })
  .trim()
  .split('\n')
  .slice(1);
assert.ok(linked.some((line) => line.includes('/ScreenCaptureKit.framework/')));
for (const line of linked)
  assert.match(line.trim(), /^(?:\/System\/Library\/|\/usr\/lib\/|@rpath\/libswift)/);
console.log(
  `PASS: inspected ${bundled.length} paths and ${linked.length} native links. Signed Portal embeds the desktop driver. No separate computer executable or Orca runtime references.`,
);
