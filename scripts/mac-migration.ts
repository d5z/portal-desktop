import { execFileSync } from 'node:child_process';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { verifyMacSignature } from '../desktop/main/updates/mac-signature';
import signing from '../desktop/macos-signing.json';
import migration from '../desktop/github-migration.json';
import pkg from '../package.json';

// Both the GitHub updater and RC 1–3 check this exact executable before quitting.
// Sign a separate copy so the DMG and the ordinary Being ZIP stay identical.
export async function makeMacMigrationArchive(app: string, output: string, identity: string) {
  const root = await mkdtemp(path.join(output, '.migration-'));
  const copy = path.join(root, path.basename(app));
  const contents = path.join(copy, 'Contents');
  const archive = path.join(output, `portal-desktop-${migration.releaseVersion}-macos-${process.arch}.zip`);
  try {
    execFileSync('/usr/bin/ditto', [app, copy]);
    await rename(path.join(contents, 'MacOS', pkg.productName), path.join(contents, 'MacOS/Portal Desktop'));
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleExecutable', '-string', 'Portal Desktop', path.join(contents, 'Info.plist')]);
    const keychain = process.env.PORTAL_DESKTOP_MAC_KEYCHAIN;
    execFileSync('/usr/bin/codesign', ['--force', '--sign', identity,
      '--preserve-metadata=identifier,entitlements,flags,runtime',
      identity === '-' ? '--timestamp=none' : '--timestamp',
      ...(keychain ? ['--keychain', keychain] : []), copy], { stdio: 'inherit' });
    if (identity === '-') execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', copy]);
    else await verifyMacSignature(copy, signing.clientIdentifier);
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', copy, archive]);
    return archive;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
