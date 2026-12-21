import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { macInstallLocation, validateMacApp } from '../../desktop/main/updates/mac-package';
import { command } from '../../desktop/main/portal/command';
import * as signature from '../../desktop/main/updates/mac-signature';
import migration from '../../desktop/github-migration.json';
import { stageInstaller } from '../../desktop/main/updates/manual-installer';

// Deep equality enumerates every Buffer byte and can exhaust the CI worker's
// heap for app.asar. Stream the digest instead, including the release ZIP.
async function fileSha256(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const mode = process.env.PORTAL_DESKTOP_MAC_PACKAGE_TESTS;
it.skipIf(process.platform !== 'darwin' || (mode !== '1' && mode !== 'adhoc'))(
  'installs the signed DMG and stages its matching Release ZIP without launching another client', async () => {
    if (mode === 'adhoc') {
      // Check the actual seals and identifiers without requiring a Developer ID in artifact builds.
      vi.spyOn(signature, 'verifyMacSignature').mockImplementation(async (file, identifier) => {
        await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', `=identifier "${identifier}"`, file], undefined, 120_000);
      });
    }
    const { version, productName } = JSON.parse(await readFile('package.json', 'utf8'));
    const out = path.resolve(process.env.PORTAL_DESKTOP_PACKAGE_OUT || 'out');
    const name = `${productName}-darwin-${process.arch}`;
    const packaged = path.join(out, name, `${productName}.app`);
    const releaseVersion = JSON.parse(await readFile('resources/runtime-bundle.json', 'utf8')).releaseVersion ?? version;
    const bundle = await validateMacApp(packaged, releaseVersion);
    const metadata = await readFile(path.join(packaged, 'Contents/Resources/runtime-bundle.json'), 'utf8');
    // The published metadata must describe the signed engine, not its pre-sign bytes.
    expect(metadata).toBe(await readFile('resources/runtime-bundle.json', 'utf8'));
    expect(bundle.clientVersion).toBe(version);
    const dmg = path.join(out, 'make', `${productName}-${version}-${process.arch}.dmg`);
    await signature.verifyMacSignature(dmg, signature.macDmgIdentifier);
    await command('/usr/bin/hdiutil', ['verify', dmg]);
    const archive = path.join(out, 'make/zip/darwin', process.arch, `${name}-${version}.zip`);
    const artifact = { downloadUrl: 'https://fixture/download', size: (await stat(archive)).size, sha256: await fileSha256(archive) };
    const root = await mkdtemp(path.join(os.tmpdir(), 'portal-real-mac-package-'));
    const mount = path.join(root, 'mounted');
    let mounted = false;
    try {
      if (releaseVersion === migration.releaseVersion) {
        const legacy = path.join(out, 'make', `portal-desktop-${releaseVersion}-macos-${process.arch}.zip`);
        const copy = path.join(root, 'bridge', 'Being.app');
        await command('/usr/bin/ditto', ['-xk', legacy, path.dirname(copy)], undefined, 120_000);
        const plist = path.join(copy, 'Contents/Info.plist');
        for (const [key, value] of Object.entries({ CFBundleExecutable: 'Portal Desktop', CFBundleDisplayName: 'Being', CFBundleName: 'Being' })) {
          expect((await command('/usr/bin/plutil', ['-extract', key, 'raw', plist])).trim()).toBe(value);
        }
        expect(await validateMacApp(copy, migration.releaseVersion)).toEqual(bundle);
        expect(await fileSha256(path.join(copy, 'Contents/Resources/app.asar')))
          .toBe(await fileSha256(path.join(packaged, 'Contents/Resources/app.asar')));
      }
      const current = path.join(root, 'Applications/Being.app');
      await mkdir(path.dirname(current)); await mkdir(mount);
      await command('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg]);
      mounted = true;
      expect(await readlink(path.join(mount, 'Applications'))).toBe('/Applications');
      const source = path.join(mount, `${productName}.app`);
      expect(await validateMacApp(source, releaseVersion)).toEqual(bundle);
      await expect(macInstallLocation(path.join(source, 'Contents/MacOS/Being'))).rejects.toThrow('不可写');
      await command('/usr/bin/ditto', [source, current], undefined, 120_000);
      await command('/usr/bin/hdiutil', ['detach', mount]); mounted = false;
      expect(await validateMacApp(current, releaseVersion)).toEqual(bundle);
      for (const file of ['Info.plist', '_CodeSignature/CodeResources', 'Resources/app.asar', 'Resources/runtime-bundle.json']) {
        expect(await fileSha256(path.join(current, 'Contents', file)), file)
          .toBe(await fileSha256(path.join(packaged, 'Contents', file)));
      }
      const handoff = await stageInstaller(path.join(root, 'profile'), releaseVersion, artifact, path.join(current, 'Contents/MacOS/Being'),
        async () => new Response(Readable.toWeb(createReadStream(archive)) as ReadableStream));
      const stage = (await readdir(path.dirname(current))).find(name => name.startsWith('.portal-desktop-update-'))!;
      const unpacked = path.join(path.dirname(current), stage, `${productName}.app`);
      expect(await readFile(path.join(unpacked, 'Contents/Resources/runtime-bundle.json'), 'utf8')).toBe(metadata);
      await handoff.discard();
      expect(await readdir(path.dirname(current))).toEqual(['Being.app']);
    } finally {
      if (mounted) await command('/usr/bin/hdiutil', ['detach', mount]);
      await rm(root, { recursive: true, force: true });
    }
  }, 300_000);
