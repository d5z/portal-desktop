import { t } from '../../locales/plugins';
import { applyEntryPatches, entryListSchema } from '@deepseek-ai/cordis-plugin-include';
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { satisfies, validRange } from 'semver';
import path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { load } from 'js-yaml';
import { createRequire } from 'node:module';

export function packageName(name: unknown): asserts name is string {
  if (
    typeof name !== 'string' ||
    name.length > 214 ||
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
  )
    throw new Error(t('invalidNpmName'));
}
export async function containedFile(root: string, relative: unknown) {
  if (typeof relative !== 'string' || path.isAbsolute(relative))
    throw new Error(t('relativeEntry'));
  const base = await realpath(root),
    file = await realpath(path.resolve(base, relative));
  if (!file.startsWith(base + path.sep)) throw new Error(t('entryOutside'));
  return file;
}
export async function readDshPackage(
  root: string,
  requireDeclaration = true,
  allowUnbuiltClient = false,
) {
  const data = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  packageName(data.name);
  if ((requireDeclaration && !data.dsh) || typeof data.version !== 'string')
    throw new Error(t('pluginDeclarationMissing'));
  data.dsh ??= {};
  if (data.dsh.client?.platform && !['web', 'all'].includes(data.dsh.client.platform))
    throw new Error(t('unsupportedPlatform', { platform: data.dsh.client.platform }));
  if (
    data.engines?.dsh &&
    (!validRange(data.engines.dsh) ||
      !satisfies('0.2.1-rc.5', data.engines.dsh, { includePrerelease: true }))
  )
    throw new Error(t('unsupportedDsh', { dsh: data.engines.dsh }));
  if (
    data.dsh.client?.inject &&
    (!Array.isArray(data.dsh.client.inject) ||
      data.dsh.client.inject.some((name: unknown) => typeof name !== 'string'))
  )
    throw new Error(t('invalidInject'));
  const patchFile = data.dsh.bundle?.patch;
  let rows: EntryOptions[] = [];
  if (patchFile) {
    const patches = load(await readFile(await containedFile(root, patchFile), 'utf8'), {
      schema: entryListSchema,
    });
    if (!Array.isArray(patches)) throw new Error(t('invalidPatchList'));
    for (const operation of patches) {
      if (
        !operation ||
        typeof operation !== 'object' ||
        Object.keys(operation).some(
          (k) =>
            ![
              'id',
              'insert',
              'name',
              'config',
              'group',
              'disabled',
              'inject',
              'isolate',
              'intercept',
            ].includes(k),
        )
      )
        throw new Error(t('invalidPatch'));
    }
    rows = applyEntryPatches([], patches, (message, ...args) => {
      throw new Error(t('invalidBundleRef', { message, details: args.join(' ') }));
    });
    let total = 0;
    const validate = (entries: EntryOptions[]) => {
      for (const row of entries) {
        if (++total > 100) throw new Error(t('moduleLimit'));
        if (!row || typeof row.name !== 'string') throw new Error(t('invalidBundleRow'));
        if (!row.name.startsWith('cordis:')) packageName(row.name);
        row.id ||= row.name;
        if (row.group) {
          if (!Array.isArray(row.config)) throw new Error(t('invalidGroup'));
          validate(row.config);
        }
      }
    };
    validate(rows);
  } else if (data.main || typeof data.exports === 'string' || data.exports?.['.'])
    rows.push({ id: data.name, name: data.name });
  if (rows.length > 100) throw new Error(t('moduleLimit'));
  let client: string | undefined;
  if (data.dsh.client) {
    const entry = data.exports?.['./client'];
    const file = typeof entry === 'string' ? entry : entry?.default || entry?.browser;
    try {
      client = await containedFile(root, file);
    } catch (error) {
      if (!allowUnbuiltClient || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return { data, rows, client };
}
export async function resolvePackageEntry(root: string, name: string) {
  const require = createRequire(path.join(root, 'package.json'));
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  if (name === manifest.name) {
    const entry = typeof manifest.exports === 'string' ? manifest.exports : manifest.exports?.['.'];
    return containedFile(
      root,
      (typeof entry === 'string' ? entry : entry?.default || entry?.import) ||
        manifest.main ||
        'index.js',
    );
  }
  return require.resolve(name);
}

/** Resolve a dependency manifest even when package.json is hidden by exports. */
export async function resolvePackageRoot(root: string, name: string) {
  let directory = path.dirname(await resolvePackageEntry(root, name));
  for (;;) {
    try {
      const data = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
      if (data.name === name) return directory;
    } catch {}
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error(t('packageMissing', { name }));
    directory = parent;
  }
}
