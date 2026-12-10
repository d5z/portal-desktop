import { constants } from 'node:fs';
import { access, cp, mkdir, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const runtimeInstalls = new Map<string, Promise<string>>();
const runtimeIdPattern = /^[a-f0-9]{64}$/;
const cacheDirectory = (profile: string) => path.join(profile, 'portal-runtimes');
export const installedPortalRuntime = (profile: string, id: string) => path.join(cacheDirectory(profile), id);

/** Standalone engines may omit the sidecar; client packages always carry it. */
export async function portalRuntimeId(binary: string): Promise<string | undefined> {
  const text = await readFile(path.join(path.dirname(binary), 'portal-runtime/runtime.json'), 'utf8')
    .catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (text === undefined) return undefined;
  const value = JSON.parse(text);
  if (value.schema !== 1 || !runtimeIdPattern.test(value.id)) throw new Error('Portal 内置运行时清单无效。');
  return value.id;
}

async function runtimeManifestId(root: string) {
  const document = JSON.parse(await readFile(path.join(root, 'runtime.json'), 'utf8')) as {
    schema?: number; id?: string; python?: { path?: string }; node?: { path?: string }; pi?: { path?: string };
  };
  if (document.schema !== 1 || !runtimeIdPattern.test(document.id || '') ||
      !document.python?.path || !document.node?.path) return undefined;
  const paths = [document.python.path, document.node.path];
  if (document.pi) {
    if (!document.pi.path) return undefined;
    paths.push(document.pi.path);
  }
  for (const relative of paths) {
    if (!relative.split(/[\\/]/).every(part => part && part !== '.' && part !== '..')) return undefined;
    const executable = path.join(root, relative);
    if (!(await stat(executable)).isFile()) return undefined;
    await access(executable, relative === document.pi?.path || process.platform === 'win32' ? constants.R_OK : constants.X_OK);
  }
  return document.id;
}

/** Install one user-level runtime copy shared by foreground and background Portal. */
export async function ensurePortalRuntime(binary: string, directory: string, runtimeId?: string) {
  const id = runtimeId ?? await portalRuntimeId(binary);
  if (id === undefined) return undefined;
  const source = path.join(path.dirname(binary), 'portal-runtime');
  const root = installedPortalRuntime(directory, id);
  const installing = runtimeInstalls.get(root);
  if (installing) return installing;
  const install = (async () => {
    if (await runtimeManifestId(root).catch(() => undefined) === id) return root;
    if (await runtimeManifestId(source).catch(() => undefined) !== id) {
      throw new Error('Portal 内置 Python/Node 运行时损坏或版本不一致，请修复或重新安装客户端。');
    }
    await mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
    const temporary = `${root}.${randomUUID()}.tmp`;
    try {
      await cp(source, temporary, { recursive: true, verbatimSymlinks: true });
      await rm(root, { recursive: true, force: true });
      // Windows rejects directory renames while a scanner reads a child file.
      // Keep the completed copy and wait briefly for those handles to close.
      const deadline = Date.now() + 10_000;
      for (;;) {
        try { await rename(temporary, root); break; }
        catch (error) {
          if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error(`Portal 运行时目录重命名失败（已等待 10 秒）。\n${String(error)}`, { cause: error });
          await new Promise(resolve => setTimeout(resolve, Math.min(500, remaining)));
        }
      }
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch(cleanup => {
        throw new Error(`${String(error)}\n临时运行时清理失败：${String(cleanup)}`, { cause: error });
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
export async function prunePortalRuntimes(directory: string, retained: Set<string | undefined>, protectedPaths: Set<string>, onlyId?: string) {
  const cache = cacheDirectory(directory);
  const entries = await readdir(cache, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  if (!entries.length) return;
  const canonical = await realpath(cache);
  for (const entry of entries) {
    if (!entry.isDirectory() || !runtimeIdPattern.test(entry.name) || retained.has(entry.name) || (onlyId && entry.name !== onlyId)) continue;
    const root = path.join(cache, entry.name), resolved = path.join(canonical, entry.name);
    if (runtimeInstalls.has(root) || [...protectedPaths].some(file =>
      file === root || file.startsWith(root + path.sep) || file === resolved || file.startsWith(resolved + path.sep))) continue;
    // A matching directory name alone does not identify a managed runtime.
    if (await runtimeManifestId(root).catch(() => undefined) === entry.name) await rm(root, { recursive: true, force: true });
  }
}
