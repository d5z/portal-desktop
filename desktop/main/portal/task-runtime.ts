import { t } from '../locales/portal';
import { constants } from 'node:fs';
import { access, cp, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { renameFile as rename, removeFile as rm } from '../platform/file-operations';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readPortalJson } from './read-json';
import { PortalRuntimeError } from '../../shared/errors';

const runtimeInstalls = new Map<string, Promise<string>>();
export const portalRuntimeDirectory = (profile: string) => path.join(profile, 'portal-runtimes');
export const installedPortalRuntime = (profile: string, id: string) =>
  path.join(portalRuntimeDirectory(profile), id);
const renameTimeoutMs = 10_000;
export const isRuntimeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Standalone engines may omit the sidecar; client packages always carry it. */
export async function portalRuntimeId(binary: string): Promise<string | undefined> {
  const manifest = path.join(path.dirname(binary), 'portal-runtime/runtime.json');
  const invalidManifest = t('invalidBundledRuntime');
  const value = await readPortalJson<{ schema: number; id: string }>(
    manifest,
    invalidManifest,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (value === undefined) return undefined;
  if (value?.schema !== 1 || !isRuntimeId(value.id))
    throw Object.assign(new Error(invalidManifest), { path: manifest });
  return value.id;
}

async function runtimeManifestId(root: string) {
  const document = await readPortalJson<{
    schema?: number;
    id?: string;
    python?: { path?: string };
    node?: { path?: string };
    pi?: { path?: string };
  }>(path.join(root, 'runtime.json'), t('invalidRuntime'));
  if (
    document?.schema !== 1 ||
    !isRuntimeId(document.id) ||
    !document.python?.path ||
    !document.node?.path
  )
    return undefined;
  const paths = [document.python.path, document.node.path];
  if (document.pi) {
    if (!document.pi.path) return undefined;
    paths.push(document.pi.path);
  }
  for (const relative of paths) {
    if (!relative.split(/[\\/]/).every((part) => part && part !== '.' && part !== '..'))
      return undefined;
    const executable = path.join(root, relative);
    if (!(await stat(executable)).isFile()) return undefined;
    await access(
      executable,
      relative === document.pi?.path || process.platform === 'win32'
        ? constants.R_OK
        : constants.X_OK,
    );
  }
  return document.id;
}

/** Install one user-level runtime copy shared by foreground and background Portal. */
export async function ensurePortalRuntime(binary: string, directory: string, runtimeId?: string) {
  const id = runtimeId ?? (await portalRuntimeId(binary));
  if (id === undefined) return undefined;
  const source = path.join(path.dirname(binary), 'portal-runtime');
  const root = installedPortalRuntime(directory, id);
  const installing = runtimeInstalls.get(root);
  if (installing) return installing;
  const install = (async () => {
    if ((await runtimeManifestId(root).catch(() => undefined)) === id) return root;
    const invalidRuntime = t('runtimeDamaged');
    const sourceId = await runtimeManifestId(source).catch((cause) => {
      throw Object.assign(new Error(invalidRuntime, { cause }), {
        path: path.join(source, 'runtime.json'),
      });
    });
    if (sourceId !== id) {
      throw Object.assign(new Error(invalidRuntime), { path: path.join(source, 'runtime.json') });
    }
    await mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
    const temporary = `${root}.${randomUUID()}.tmp`;
    try {
      await cp(source, temporary, { recursive: true, verbatimSymlinks: true });
      await rm(root, { recursive: true, force: true });
      // Windows rejects directory renames while a scanner reads a child file.
      // Keep the completed copy and wait briefly for those handles to close.
      const deadline = Date.now() + renameTimeoutMs;
      for (;;) {
        try {
          await rename(temporary, root);
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY')) throw error;
          const remaining = deadline - Date.now();
          if (remaining <= 0)
            throw new PortalRuntimeError('runtime-directory-busy', {
              path: root,
              cause: error,
              detail: t('runtimeRenameFailed', {
                seconds: renameTimeoutMs / 1000,
                error: String(error),
              }),
            });
          await new Promise((resolve) => setTimeout(resolve, Math.min(500, remaining)));
        }
      }
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch((cleanup) => {
        const detail = t('tempCleanupFailed', {
          error: String(error),
          cleanupError: String(cleanup),
        });
        const failures = new AggregateError([error, cleanup], detail);
        if (error instanceof PortalRuntimeError)
          throw new PortalRuntimeError(error.reason, { path: error.path, cause: failures, detail });
        throw failures;
      });
      throw error;
    }
    return root;
  })();
  runtimeInstalls.set(root, install);
  try {
    return await install;
  } finally {
    runtimeInstalls.delete(root);
  }
}

/** Reconcile Desktop's installed cache, including candidates left without a service record. */
export async function prunePortalRuntimes(
  directory: string,
  retained: Set<string | undefined>,
  protectedPaths: Set<string>,
  onlyId?: string,
) {
  const cache = portalRuntimeDirectory(directory);
  const entries = await readdir(cache, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    },
  );
  if (!entries.length) return;
  const canonical = await realpath(cache);
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      !isRuntimeId(entry.name) ||
      retained.has(entry.name) ||
      (onlyId && entry.name !== onlyId)
    )
      continue;
    const root = path.join(cache, entry.name),
      resolved = path.join(canonical, entry.name);
    if (
      runtimeInstalls.has(root) ||
      [...protectedPaths].some(
        (file) =>
          file === root ||
          file.startsWith(root + path.sep) ||
          file === resolved ||
          file.startsWith(resolved + path.sep),
      )
    )
      continue;
    // A matching directory name alone does not identify a managed runtime.
    if ((await runtimeManifestId(root).catch(() => undefined)) === entry.name)
      await rm(root, { recursive: true, force: true });
  }
}
