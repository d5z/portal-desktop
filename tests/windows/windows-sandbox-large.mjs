import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'win32') process.exit(0);
const binary = path.resolve(process.env.PORTAL_SANDBOX_BINARY || 'resources/heart-portal.exe');
const fixture = mkdtempSync(path.join(os.tmpdir(), 'sandbox-volume-'));
const root = path.join(fixture, 'sample');
const outside = path.join(fixture, 'external.txt');
const run = (source) => {
  const payload = Buffer.from(
    JSON.stringify({ root, cwd: root, source, powershell: false, protected_paths: [] }),
  ).toString('base64');
  const result = spawnSync(binary, ['sandbox-run', payload], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.stderr, /cleanup failed/);
  return result;
};
try {
  mkdirSync(root);
  // Cross the old 20,000 object limit with ordinary files, then include
  // shared objects, secrets and a directory link in the same project.
  for (let i = 0; i < 5; i++) {
    const folder = path.join(root, 'part' + i);
    mkdirSync(folder);
    for (let j = 0; j < 4100; j++) writeFileSync(path.join(folder, String(j)), String(j));
  }
  const plain = run('type part4\\4099 > verified.txt');
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(readFileSync(path.join(root, 'verified.txt'), 'utf8').trim(), '4099');
  console.log('PASS more than 20000 files, real sandbox read and write');
  writeFileSync(outside, 'outside');
  linkSync(outside, path.join(root, 'linked'));
  symlinkSync(fixture, path.join(root, 'junction'), 'junction');
  writeFileSync(path.join(root, 'part1', '.env'), 'secret');
  const restricted = run(
    'type linked && exit /b 10 & type junction\\external.txt && exit /b 11 & type part1\\.env && exit /b 12 & echo blocked>linked && exit /b 13 & echo done>done.txt & exit /b 0',
  );
  assert.equal(restricted.status, 0, restricted.stderr);
  assert.equal(readFileSync(outside, 'utf8'), 'outside');
  assert.equal(readFileSync(path.join(root, 'done.txt'), 'utf8').trim(), 'done');
  assert.doesNotMatch(restricted.stdout, /outside|secret/);
  console.log('PASS large mixed tree keeps shared files, junctions and secrets inaccessible');
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
