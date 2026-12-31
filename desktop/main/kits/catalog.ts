import { t } from '../locales/kits';
import { cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { parse } from 'smol-toml';
import { defaultKitDirectory } from '../portal/config';
import type { Settings } from '../../shared/types';
import type { KitLibrary, LocalKit } from '../../shared/host/tools';

const expand = (value: string, home: string) =>
  value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value;
export async function kitLocation(settings: Settings, home = os.homedir()) {
  let directory = defaultKitDirectory(home);
  const enabled = settings.kitsEnabled;
  if (settings.portalConfigPath) {
    const config = parse(
      (await readFile(settings.portalConfigPath, 'utf8')).replace(/^\uFEFF/, ''),
    );
    if (typeof config.kits_dir === 'string' && config.kits_dir.trim()) {
      const configured = expand(config.kits_dir, home);
      directory = path.resolve(path.dirname(settings.portalConfigPath), configured);
      // Match Portal's resolve_kits_compatible for older relative paths.
      if (!path.isAbsolute(configured)) {
        const legacy = path.resolve(settings.workspace, configured);
        if (legacy !== directory && (await stat(legacy).catch(() => undefined))?.isDirectory())
          directory = legacy;
      }
    }
  }
  return { directory, enabled, configPath: settings.portalConfigPath };
}
export async function readKit(
  directory: string,
  platform: string = process.platform,
): Promise<LocalKit> {
  const file = path.join(directory, 'manifest.json');
  if ((await stat(file)).size > 1024 * 1024) throw new Error(t('manifestLimit'));
  const manifest = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (typeof manifest.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(manifest.name))
    throw new Error(t('nameFormat'));
  const command = Array.isArray(manifest.command)
    ? manifest.command
    : manifest.command && typeof manifest.command === 'object'
      ? (process.platform === 'win32' ? manifest.command.windows : manifest.command.posix) || []
      : [];
  if (
    typeof manifest.version !== 'string' ||
    !manifest.version ||
    !command.length ||
    !command.every((v: unknown) => typeof v === 'string' && !v.includes('\0'))
  )
    throw new Error(t('manifestRequired'));
  if (
    !Array.isArray(manifest.tools) ||
    manifest.tools.length > 1000 ||
    !manifest.tools.every(
      (v: any) => v && typeof v.name === 'string' && typeof v.description === 'string',
    )
  )
    throw new Error(t('invalidTools'));
  if (
    manifest.platform !== undefined &&
    (!Array.isArray(manifest.platform) ||
      !manifest.platform.every((v: unknown) => typeof v === 'string'))
  )
    throw new Error(t('invalidPlatform'));
  const normalizePlatform = (value: string) =>
    value
      .toLowerCase()
      .replace(/^macos$/, 'darwin')
      .replace(/^win32$/, 'windows');
  const current = normalizePlatform(platform);
  const platforms = manifest.platform?.map(normalizePlatform);
  return {
    name: manifest.name,
    version: manifest.version,
    description: String(manifest.description || ''),
    directory,
    command,
    tools: manifest.tools.map((v: any) => ({
      name: v.name,
      description: v.description,
      params: v.params,
    })),
    compatible: !platforms || platforms.includes(current),
    eager: manifest.eager === true,
  };
}
export async function localKits(settings: Settings, home?: string): Promise<KitLibrary> {
  const location = await kitLocation(settings, home);
  let entries;
  try {
    entries = await readdir(location.directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...location, kits: [] };
    throw error;
  }
  const kits: LocalKit[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const directory = path.join(location.directory, entry.name);
    try {
      const kit = await readKit(directory);
      // Receipts are optional for imports and older installs; unreadable provenance does not hide a usable Kit.
      try {
        const receipt = JSON.parse(
          await readFile(path.join(directory, '.beings-install.json'), 'utf8'),
        );
        if (typeof receipt.sha256 === 'string' && /^[0-9a-f]{64}$/.test(receipt.sha256))
          kit.installSource = {
            sha256: receipt.sha256,
            ...(typeof receipt.sourceId === 'string' ? { sourceId: receipt.sourceId } : {}),
            ...(typeof receipt.releaseId === 'string' ? { releaseId: receipt.releaseId } : {}),
          };
      } catch {
        /* No trustworthy receipt; match the published manifest when viewing details. */
      }
      kits.push(kit);
    } catch (error) {
      kits.push({
        name: entry.name,
        directory,
        version: '',
        description: '',
        command: [],
        tools: [],
        compatible: false,
        eager: false,
        problem: t('loadFailed', {
          reason: error instanceof Error ? error.message : t('invalidManifest'),
        }),
      });
    }
  }
  return { ...location, kits };
}

export async function deleteLocalKit(
  settings: Settings,
  name: string,
  home = os.homedir(),
): Promise<void> {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(name))
    throw new Error(t('invalidName'));
  const { directory } = await kitLocation(settings, home);
  const target = path.join(directory, name);
  if (path.dirname(target) !== path.resolve(directory)) throw new Error(t('invalidPath'));
  let metadata;
  try {
    metadata = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!metadata.isDirectory()) throw new Error(t('notDirectory'));
  await rm(target, { recursive: true, force: false });
}

// Import only a directory chosen through the native file picker. Never run provision scripts.
// Stage outside kits_dir: Portal must never see a partially copied manifest during startup.
export async function importLocalKit(source: string, destination: string): Promise<LocalKit> {
  const canonicalSource = await realpath(source);
  await mkdir(path.dirname(destination), { recursive: true });
  const canonicalParent = await realpath(path.dirname(destination));
  if (canonicalParent === canonicalSource || canonicalParent.startsWith(canonicalSource + path.sep))
    throw new Error(t('nestedImport'));
  const kit = await readKit(source);
  if (!kit.compatible) throw new Error(t('unsupportedPlatform'));
  const target = path.join(destination, kit.name);
  try {
    await lstat(target);
    throw new Error(t('nameConflict'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let total = 0,
    count = 0;
  const inspect = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      const metadata = await lstat(file);
      if (metadata.isSymbolicLink() || (!metadata.isFile() && !metadata.isDirectory()))
        throw new Error(t('specialFiles'));
      if (++count > 20000 || (total += metadata.size) > 256 * 1024 * 1024)
        throw new Error(t('importLimit'));
      if (metadata.isDirectory()) await inspect(file);
    }
  };
  await inspect(canonicalSource);
  const stage = path.join(path.dirname(destination), '.beings-kit-' + randomUUID());
  try {
    await cp(canonicalSource, stage, {
      recursive: true,
      dereference: false,
      errorOnExist: true,
      force: false,
    });
    if (!(await lstat(stage)).isDirectory()) throw new Error(t('sourceChanged'));
    total = 0;
    count = 0;
    await inspect(stage);
    // Grove manifests can contain portable paths. Resolve KIT_DIR for the Rust loader.
    const manifestPath = path.join(stage, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.command = manifest.command.map((value: string) =>
      value.replaceAll('{{KIT_DIR}}', target),
    );
    if (manifest.command.some((value: string) => /\{\{.*\}\}/.test(value)))
      throw new Error(t('commandPlaceholders'));
    const { writeFile } = await import('node:fs/promises');
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    await readKit(stage);
    await mkdir(destination, { recursive: true });
    await rename(stage, target);
    return { ...kit, directory: target, command: manifest.command };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
