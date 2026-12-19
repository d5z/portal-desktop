import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { buildRelease } from './release-tag.mjs';
import { checkPortalCapabilities } from './portal-capabilities.mjs';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export async function writeRuntimeBundle() {
  const binary = path.resolve('resources', process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal');
  checkPortalCapabilities(binary);
  const { base, version } = buildRelease();
  const portalVersion = /\b(\d+\.\d+\.\d+)\b/.exec(execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 15000 }))?.[1];
  if (!portalVersion) throw new Error('Cannot identify bundled Portal');
  const sha256 = sha(await readFile(binary));
  const runner = sha(Buffer.concat(await Promise.all(['background.ts', 'command.ts', 'runner.ts', 'executable.ts', 'windows.ts', 'windows-log-copy.ts', 'supervisor.ts', 'task-runtime.ts', 'config.ts', '../platform/runtime-environment.ts']
    .map(file => readFile(path.join('desktop/main/portal', file))))));
  const taskRuntime = JSON.parse(await readFile('resources/portal-runtime/runtime.json', 'utf8'));
  const taskRuntimeId = taskRuntime.id;
  const id = sha(`${version}:${sha256}:${runner}:${taskRuntimeId}`);
  await writeFile('resources/runtime-bundle.json', JSON.stringify({ schema: 1, id, clientVersion: base, releaseVersion: version, portalVersion, sha256, taskRuntimeId, platform: process.platform, arch: process.arch }, null, 2));
}
