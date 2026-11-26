import { access, cp, mkdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { WorkItem } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';

/** Names what is actually wrong with a run's directory. `creating` tells a failed write from a failed read. */
export function workdirError(error: NodeJS.ErrnoException, directory: string, creating = false) {
  const target = error.path || directory;
  if (error.code === 'ENOENT') return new AgentError(`工作目录不存在：${target}。请先建好这个目录，或给任务换一个目录。`, 400);
  if (error.code === 'EACCES' || error.code === 'EPERM')
    return new AgentError(creating ? `没有写权限：${target}。请检查这个位置的写权限。` : `没有访问权限：${target}。请检查这个目录的读取权限。`, 403);
  return new AgentError(`无法使用工作目录 ${target}：${error.message}`, 500);
}

/**
 * The directory one run works in.
 * `project` uses the project directory as before. `isolated` makes an empty directory for this run alone:
 * nothing is copied or linked into it, and what the run leaves there is its output. `none` has no directory.
 */
export async function prepareRunWorkdir(policy: NonNullable<WorkItem['workdirPolicy']>, options: { projectDirectory?: string; runsDirectory: string; runId: string }) {
  if (policy === 'none') return undefined;
  if (policy === 'project') {
    if (!options.projectDirectory) throw new AgentError('请先为工作选择项目目录。', 400);
    const directory = options.projectDirectory;
    await realpath(directory).catch(error => { throw workdirError(error, directory); });
    return directory;
  }
  const directory = path.join(options.runsDirectory, options.runId);
  await mkdir(directory, { recursive: true, mode: 0o700 }).catch(error => { throw workdirError(error, directory, true); });
  return realpath(directory);
}

/** Standalone engines may omit the sidecar; client packages always carry it. */
export async function portalRuntimeId(binary: string): Promise<string | undefined> {
  const text = await readFile(path.join(path.dirname(binary), 'portal-runtime/runtime.json'), 'utf8')
    .catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (text === undefined) return undefined;
  const value = JSON.parse(text);
  if (value.schema !== 1 || !/^[a-f0-9]{64}$/.test(value.id)) throw new Error('Portal 内置运行时清单无效。');
  return value.id;
}

async function runtimeManifestId(root: string) {
  const document = JSON.parse(await readFile(path.join(root, 'runtime.json'), 'utf8')) as {
    schema?: number; id?: string; python?: { path?: string }; node?: { path?: string };
  };
  if (document.schema !== 1 || !/^[a-f0-9]{64}$/.test(document.id || '') ||
      !document.python?.path || !document.node?.path ||
      !document.python.path.split(/[\\/]/).every(part => part && part !== '.' && part !== '..') ||
      !document.node.path.split(/[\\/]/).every(part => part && part !== '.' && part !== '..')) return undefined;
  await access(path.join(root, document.python.path));
  await access(path.join(root, document.node.path));
  return document.id;
}

/** Install one user-level runtime copy shared by foreground and background Portal. */
export async function ensurePortalRuntime(binary: string, directory: string, runtimeId?: string) {
  const id = runtimeId ?? await portalRuntimeId(binary);
  if (id === undefined) return undefined;
  const source = path.join(path.dirname(binary), 'portal-runtime');
  const sourceId = await runtimeManifestId(source);
  if (sourceId !== id) throw new Error('Portal 内置运行时清单与版本不一致。');
  const root = path.join(directory, 'portal-runtimes', id);
  if (await runtimeManifestId(root).catch(() => undefined) === id) return root;
  await mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
  const temporary = `${root}.${randomUUID()}.tmp`;
  try {
    await cp(source, temporary, { recursive: true, verbatimSymlinks: true });
    await rm(root, { recursive: true, force: true });
    await rename(temporary, root);
  } finally { await rm(temporary, { recursive: true, force: true }); }
  return root;
}
