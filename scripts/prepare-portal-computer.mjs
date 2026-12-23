import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function preparePortalComputer() {
  // macOS links its native provider into heart-portal during the Cargo build.
  if (!['win32', 'linux'].includes(process.platform)) return;
  const script = process.platform === 'linux' ? 'linux.py' : 'windows.ps1';
  const directory = path.join(root, 'resources/portal-computer');
  await mkdir(directory, { recursive: true });
  await copyFile(path.join(root, 'scripts/portal-computer', script), path.join(directory, script));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await preparePortalComputer();
}
