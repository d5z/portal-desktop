import { productName } from '../../../package.json';
import { t } from '../locales/updates';
import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import path from 'node:path';
import { command } from '../portal/command';
import { loadRuntimeBundle } from './runtime';
import { verifyMacSignature } from './mac-signature';
import signing from '../../macos-signing.json';
import migration from '../../github-migration.json';

export async function macInstallLocation(executable: string) {
  const current = path.resolve(executable, '../../..');
  if (!current.endsWith('.app')) throw new Error(t('macDirectory'));
  if ((await realpath(current)).includes('/AppTranslocation/')) {
    throw new Error(t('moveToApplications'));
  }
  try {
    await access(path.dirname(current), constants.W_OK);
  } catch {
    throw new Error(t('appReadOnly'));
  }
  return current;
}

// Check the whole application before stopping the old client, including assets
// outside the Portal executable's separate checksum manifest.
export async function validateMacApp(candidate: string, version: string) {
  const [base] = version.split('-');
  const plist = JSON.parse(
    await command('/usr/bin/plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      path.join(candidate, 'Contents/Info.plist'),
    ]),
  );
  if (
    plist.CFBundleIdentifier !== signing.clientIdentifier ||
    (plist.CFBundleExecutable !== productName &&
      !(version === migration.releaseVersion && plist.CFBundleExecutable === 'Portal Desktop')) ||
    plist.CFBundleShortVersionString !== base ||
    plist.CFBundleVersion !== base
  ) {
    throw new Error(t('identityMismatch'));
  }
  const executable = path.join(candidate, 'Contents/MacOS', plist.CFBundleExecutable);
  await access(executable, constants.X_OK);
  const { bundle, binary } = await loadRuntimeBundle(path.join(candidate, 'Contents/Resources'));
  if (bundle.clientVersion !== base || (bundle.releaseVersion ?? bundle.clientVersion) !== version)
    throw new Error(t('versionMismatch'));
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch;
  for (const file of [executable, binary]) {
    const architectures = (await command('/usr/bin/lipo', ['-archs', file])).trim().split(/\s+/);
    if (!architectures.includes(arch)) throw new Error(t('architectureMismatch'));
  }
  try {
    await verifyMacSignature(candidate, signing.clientIdentifier);
    await verifyMacSignature(binary, signing.portalIdentifier);
  } catch (cause) {
    throw new Error(t('signatureFailed'), { cause });
  }
  return bundle;
}
