import { expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { macInstallLocation, validateMacApp } from '../desktop/main/updates/mac-package';
import { command } from '../desktop/main/portal/background';
import { macDmgIdentifier, verifyMacSignature } from '../desktop/main/updates/mac-signature';
import { assetName, stageInstaller } from '../desktop/main/updates/manual-installer';

// Deep equality enumerates every Buffer byte and can exhaust the CI worker's
// heap for app.asar. Stream the digest instead, including the release ZIP.
async function fileSha256(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

it('hashes package files across stream chunks and detects changed bytes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-package-hash-'));
  try {
    const file = path.join(root, 'fixture.asar');
    const bytes = Buffer.alloc(1024 * 1024 + 17, 0x5a);
    await writeFile(file, bytes);
    const original = await fileSha256(file);
    expect(original).toBe(createHash('sha256').update(bytes).digest('hex'));
    bytes[bytes.length - 1] ^= 1;
    await writeFile(file, bytes);
    expect(await fileSha256(file)).not.toBe(original);
  } finally { await rm(root, {recursive:true,force:true}); }
});

it.skipIf(process.platform !== 'darwin' || process.env.PORTAL_DESKTOP_MAC_PACKAGE_TESTS !== '1')(
  'installs the signed DMG and stages its matching Release ZIP without launching another client', async () => {
    const { version, productName } = JSON.parse(await readFile('package.json', 'utf8'));
    const out = path.resolve(process.env.PORTAL_DESKTOP_PACKAGE_OUT || 'out');
    const name = `${productName}-darwin-${process.arch}`;
    const packaged = path.join(out, name, `${productName}.app`);
    const bundle = await validateMacApp(packaged, version);
    const metadata = await readFile(path.join(packaged, 'Contents/Resources/runtime-bundle.json'), 'utf8');
    // The published metadata must describe the signed engine, not its pre-sign bytes.
    expect(metadata).toBe(await readFile('resources/runtime-bundle.json', 'utf8'));
    expect(bundle.clientVersion).toBe(version);
    const dmg = path.join(out, 'make', `${productName}-${version}-${process.arch}.dmg`);
    await verifyMacSignature(dmg, macDmgIdentifier);
    await command('/usr/bin/hdiutil', ['verify', dmg]);
    const archive = path.join(out, 'make/zip/darwin', process.arch, `${name}-${version}.zip`);
    const sums = `${await fileSha256(archive)}  ${assetName(version)}\n`;
    const root = await mkdtemp(path.join(os.tmpdir(), 'portal-real-mac-package-'));
    const mount = path.join(root, 'mounted');
    let mounted = false;
    try {
      const current = path.join(root, 'Applications/Portal Desktop.app');
      await mkdir(path.dirname(current)); await mkdir(mount);
      await command('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg]);
      mounted = true;
      expect(await readlink(path.join(mount, 'Applications'))).toBe('/Applications');
      const source = path.join(mount, `${productName}.app`);
      await expect(validateMacApp(source, version)).resolves.toEqual(bundle);
      await expect(macInstallLocation(path.join(source, 'Contents/MacOS/Portal Desktop'))).rejects.toThrow('不可写');
      await command('/usr/bin/ditto', [source, current], undefined, 120_000);
      await command('/usr/bin/hdiutil', ['detach', mount]); mounted = false;
      await expect(validateMacApp(current, version)).resolves.toEqual(bundle);
      for (const file of ['Info.plist', '_CodeSignature/CodeResources', 'Resources/app.asar', 'Resources/runtime-bundle.json']) {
        expect(await fileSha256(path.join(current, 'Contents', file)), file)
          .toBe(await fileSha256(path.join(packaged, 'Contents', file)));
      }
      const handoff = await stageInstaller(path.join(root, 'profile'), version, 'd5z/portal-desktop', path.join(current, 'Contents/MacOS/Portal Desktop'),
        (async (url: string | URL | Request) => new Response(String(url).endsWith('SHA256SUMS.txt') ? sums : Readable.toWeb(createReadStream(archive)) as ReadableStream)) as typeof fetch);
      const stage = (await readdir(path.dirname(current))).find(name => name.startsWith('.portal-desktop-update-'))!;
      const unpacked = path.join(path.dirname(current), stage, `${productName}.app`);
      expect(await readFile(path.join(unpacked, 'Contents/Resources/runtime-bundle.json'), 'utf8')).toBe(metadata);
      await handoff.discard();
      expect(await readdir(path.dirname(current))).toEqual(['Portal Desktop.app']);
    } finally {
      if (mounted) await command('/usr/bin/hdiutil', ['detach', mount]);
      await rm(root, { recursive: true, force: true });
    }
  }, 300_000);
