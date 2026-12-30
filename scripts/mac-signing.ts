import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';

const machOMagic = new Set(['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']);

// Only an explicit choice in this checkout may use a developer's signing key.
export function localMacIdentity() {
  if (process.env.CI || process.env.CI_COMMIT_TAG || process.env.PORTAL_DESKTOP_RELEASE_TAG || !existsSync('.git')) return '-';
  const identity = execFileSync('git', ['config', '--local', '--default=-', '--get', 'portal.macDevelopmentIdentity'],
    { encoding: 'utf8' }).trim().toUpperCase();
  if (identity !== '-' && !/^[A-F0-9]{40}$/.test(identity))
    throw new Error('Set portal.macDevelopmentIdentity to a full signing certificate fingerprint.');
  return identity;
}

export function ignoreMacSigningFile(file: string) {
  // Portal was signed by upstream before its checksum manifest was generated.
  if (file.endsWith('/Contents/Resources/heart-portal')) return true;
  // PyInstaller signs the nested Qt frameworks and their containing application together.
  if (/\/Contents\/Resources\/beingdive\.app(?:\/|$)/.test(file)) return true;
  if (statSync(file).isDirectory()) return false;
  // osx-sign also discovers binary data (.pak, images, ASAR). These are sealed
  // by their containing bundle; separate signatures use nonportable xattrs.
  const descriptor = openSync(file, 'r');
  try {
    const magic = Buffer.alloc(4);
    return readSync(descriptor, magic, 0, magic.length, 0) !== 4 || !machOMagic.has(magic.toString('hex'));
  } finally { closeSync(descriptor); }
}
