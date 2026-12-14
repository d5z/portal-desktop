import path from 'node:path';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';

export const sh = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export function portalBinaryName(platform = process.platform) {
  return platform === 'win32' ? 'heart-portal.exe' : 'heart-portal';
}

export const serviceDirectory = (profile: string) => path.join(profile, 'portal-service');
export const macExecutable = (profile: string) =>
  path.join(serviceDirectory(profile), portalBinaryName('darwin'));

export function macRuntimeActivation(source: string, binary: string): string {
  // Keep the executable's physical path stable for TCC. Never overwrite a
  // mapped Mach-O in place; the selected service retains its rollback copy.
  return `if ! /usr/bin/cmp -s ${sh(source)} ${sh(binary)}; then
  /bin/cp -p ${sh(source)} ${sh(binary + '.next')}
  /bin/chmod 700 ${sh(binary + '.next')}
  /bin/mv -f ${sh(binary + '.next')} ${sh(binary)}
fi
`;
}
export async function prepareForegroundExecutable(profile: string, source: string) {
  if (process.platform !== 'darwin') return source;
  const binary = macExecutable(profile);
  await mkdir(path.dirname(binary), { recursive: true, mode: 0o700 });
  await promisify(execFile)('/bin/sh', [
    '-c',
    'set -eu\numask 077\n' + macRuntimeActivation(source, binary),
  ]);
  return binary;
}
