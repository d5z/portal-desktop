import { createHash, randomUUID } from 'node:crypto';
import { access, constants, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { WorkProject } from '../../shared/types';
import { workDirectoryKey, type WorkProjectRules } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';
import type { WorkData } from './work-items';

export function codexDirectoryProjectId(directory: string) {
  return 'codex_project_cwd_' + createHash('sha256').update(workDirectoryKey(directory)).digest('hex').slice(0, 32);
}

export function codexProjectAliases(projects: WorkProject[]) {
  const aliases = new Map<string, string>();
  for (const project of projects) {
    if (project.executor === 'codex' && project.nativeId) aliases.set(codexDirectoryProjectId(project.directory), project.id);
  }
  return aliases;
}

/** Display metadata applies to both local registrations and native discoveries. */
export function namedWorkProject(project: WorkProject, names?: WorkData['projectNames']) {
  if (!names) return project;
  const name = names[project.id] ?? (project.executor === 'codex' && project.nativeId
    ? names[codexDirectoryProjectId(project.directory)] : undefined);
  return typeof name === 'string' ? { ...project, name } : project;
}

export function workProjectName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 200) throw new AgentError('请填写项目名称，最多 200 个字符。', 400);
  return name;
}

export function directoryProject<T extends Pick<WorkProject, 'directory'>>(projects: T[], directory: string) {
  return projects.filter(project => {
    if (!project.directory) return false;
    // Rust canonical paths carry the Windows \\?\ prefix; Node realpath may not.
    const relative = path.relative(path.toNamespacedPath(project.directory), path.toNamespacedPath(directory));
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
  }).sort((a, b) => b.directory.length - a.directory.length)[0];
}

async function projectDirectory(value: unknown) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new AgentError('请选择项目目录。', 400);
  const directory = await realpath(value).catch(() => { throw new AgentError('项目目录不存在或无法访问。', 400); });
  if (!(await stat(directory)).isDirectory()) throw new AgentError('请选择文件夹作为项目目录。', 400);
  return directory;
}

export async function prepareWorkProjectDirectory(value: unknown, create: boolean) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new AgentError('请提供项目目录的绝对路径。', 400);
  if (!create) return { directory: await projectDirectory(value), create: false };
  const target = path.resolve(value);
  const existing = await realpath(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    if (!(await stat(existing)).isDirectory()) throw new AgentError('请选择文件夹作为项目目录。', 400);
    return { directory: existing, create: false };
  }
  const parent = await projectDirectory(path.dirname(target));
  return { directory: path.join(parent, path.basename(target)), create: true };
}

export async function resolveExecutionDirectory(value: string) {
  if (!path.isAbsolute(value)) throw new AgentError('请使用工作目录的绝对路径。', 400);
  try {
    const directory = await realpath(value);
    if (!(await stat(directory)).isDirectory()) throw new AgentError('工作目录不是文件夹。', 400);
    await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    return directory;
  } catch (error) {
    if (error instanceof AgentError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new AgentError('工作目录不存在，请恢复原目录后重试。', 404);
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new AgentError('工作目录无法读写，请检查目录权限。', 403);
    throw new AgentError('无法访问工作目录：' + (error as Error).message, 500);
  }
}

type PreparedProjectDirectory = Awaited<ReturnType<typeof prepareWorkProjectDirectory>>;

/** Work projects belong to one Being. Imported project metadata carries no directory permission. */
export class WorkProjects {
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private onSaved?: (endpoint: string) => void,
    private workData?: (endpoint: string) => Promise<WorkData>) {}
  private file(endpoint: string) { return path.join(this.directory, `${createHash('sha256').update(endpoint).digest('hex')}.json`); }
  private get executionRoot() { return path.join(this.directory, 'execution'); }
  private executionProfile(endpoint: string) {
    return path.join(this.executionRoot, createHash('sha256').update(endpoint).digest('hex'));
  }
  isManagedDirectory(directory: string) {
    return !!directory && !!directoryProject([{ directory: this.executionRoot }], directory);
  }
  ownsExecutionDirectory(endpoint: string, directory: string) {
    return workDirectoryKey(path.dirname(directory)) === workDirectoryKey(this.executionProfile(endpoint)) &&
      /^(?:work|session)_[0-9a-f-]{36}$/.test(path.basename(directory));
  }
  async allocateExecutionDirectory(endpoint: string, id = 'session_' + randomUUID()) {
    const profile = this.executionProfile(endpoint);
    const directory = path.join(profile, id);
    // Check each component before descending so a replaced directory cannot redirect creation.
    try {
      const parent = path.dirname(this.directory);
      const base = await realpath(parent);
      for (const folder of [this.directory, this.executionRoot, profile, directory]) {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const expected = path.join(base, path.relative(parent, folder));
        if (workDirectoryKey(await realpath(folder)) !== workDirectoryKey(expected))
          throw new AgentError('默认工作目录指向了其他位置。', 403);
      }
    } catch (error) {
      if (error instanceof AgentError) throw error;
      throw new AgentError('无法创建默认工作目录：' + (error as Error).message, 500);
    }
    return directory;
  }
  private requireProjectDirectory(directory: string) {
    if (this.isManagedDirectory(directory)) throw new AgentError('应用管理的执行目录不能登记为项目。', 403);
  }
  async list(endpoint: string, data?: WorkData): Promise<WorkProject[]> {
    try {
      const value: unknown = JSON.parse(await readFile(this.file(endpoint), 'utf8'));
      if (!Array.isArray(value) || !value.every(p => p && typeof p.id === 'string' && typeof p.name === 'string' &&
        typeof p.directory === 'string' && (p.directory === '' || path.isAbsolute(p.directory)) && Number.isFinite(p.createdAt))) throw new Error('项目记录格式错误。');
      data ??= await this.workData?.(endpoint);
      const removed = new Set(data?.removedProjects?.map(project => project.id));
      const removedGoals = new Set(data?.removedGoalIds);
      return (value as WorkProject[]).filter(project => !removed.has(project.id)).map(project =>
        namedWorkProject(project.goalId && removedGoals.has(project.goalId) ? { ...project, goalId: undefined } : project, data?.projectNames));
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  async registered(endpoint: string) { return (await this.list(endpoint)).filter(project => !project.executor); }
  async add(endpoint: string, input: unknown, goalId?: string, existingId?: string, prepared?: PreparedProjectDirectory) {
    const value = input as { name?: unknown; directory?: unknown } | null;
    const name = value?.name === undefined && value?.directory !== undefined ? '' : workProjectName(value?.name);
    const directory = prepared?.directory ?? (value?.directory === undefined ? '' : await projectDirectory(value.directory));
    this.requireProjectDirectory(directory);
    return this.update(endpoint, async (projects, data) => {
      if (goalId && data?.removedGoalIds?.includes(goalId)) throw new AgentError('目标不存在。', 404);
      const existing = directory && projects.find(project => project.directory && workDirectoryKey(project.directory) === workDirectoryKey(directory));
      if (existing) {
        if (goalId && existing.goalId && existing.goalId !== goalId) throw new AgentError('该项目已关联其他目标。', 409);
        if (goalId) existing.goalId = goalId;
        delete existing.executor;
        delete existing.nativeId;
        return existing;
      }
      if (prepared?.create) await mkdir(directory);
      const project = { id: existingId || `proj_${randomUUID()}`, name: name || path.basename(directory) || directory, directory, createdAt: Date.now(), goalId };
      projects.push(project);
      return project;
    });
  }
  async attachDirectory(endpoint: string, id: string, input: unknown, prepared?: PreparedProjectDirectory) {
    const directory = prepared?.directory ?? await projectDirectory(input);
    this.requireProjectDirectory(directory);
    return this.update(endpoint, async projects => {
      const project = projects.find(row => row.id === id);
      if (!project) throw new AgentError('此项目尚未同步到事项。', 404);
      const key = workDirectoryKey(directory);
      if (project.directory && workDirectoryKey(project.directory) !== key) throw new AgentError('该项目已有目录。', 409);
      if (projects.some(row => row.id !== id && row.directory && workDirectoryKey(row.directory) === key))
        throw new AgentError('该目录已关联其他项目。', 409);
      if (prepared?.create && !project.directory) await mkdir(directory);
      project.directory = directory;
      return project;
    });
  }
  setGoal(endpoint: string, project: WorkProject, goalId: string, expectedGoalId?: string) {
    return this.update(endpoint, (projects, data) => {
      if (goalId && data?.removedGoalIds?.includes(goalId)) throw new AgentError('目标不存在。', 404);
      if (data?.removedProjects?.some(removed => removed.id === project.id))
        throw new AgentError('此项目尚未同步到事项。', 404);
      const existing = projects.find(row => row.id === project.id ||
        (row.directory && project.directory && workDirectoryKey(row.directory) === workDirectoryKey(project.directory)));
      const currentGoalId = existing?.goalId || '';
      if (currentGoalId !== goalId && (expectedGoalId !== undefined ? currentGoalId !== expectedGoalId : !!currentGoalId))
        throw new AgentError('项目所属目标已变化，请重新查看关联。', 409);
      if (existing) {
        existing.goalId = goalId || undefined;
        return existing;
      }
      if (!path.isAbsolute(project.directory) || !Number.isFinite(project.createdAt))
        throw new AgentError('同步的项目目录信息无效。', 400);
      const linked = { ...project, goalId: goalId || undefined };
      if (goalId) projects.push(linked);
      return linked;
    });
  }
  setRules(endpoint: string, project: WorkProject, apply: (current?: WorkProjectRules) => WorkProjectRules) {
    return this.update(endpoint, (projects, data) => {
      if (data?.removedProjects?.some(removed => removed.id === project.id))
        throw new AgentError('此项目尚未同步到事项。', 404);
      const existing = projects.find(row => row.id === project.id ||
        (row.directory && project.directory && workDirectoryKey(row.directory) === workDirectoryKey(project.directory)));
      const rules = apply(existing?.rules ?? project.rules);
      if (existing) {
        existing.rules = rules;
        return existing;
      }
      const saved = { ...project, rules };
      projects.push(saved);
      return saved;
    });
  }
  pruneRemoved(endpoint: string) {
    return this.update(endpoint, () => {});
  }
  withProjects<T>(endpoint: string, operation: (projects: WorkProject[], data?: WorkData) => T | Promise<T>) {
    const saved = this.writing.then(async () => {
      const data = await this.workData?.(endpoint);
      return operation(await this.list(endpoint, data), data);
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
  private update<T>(endpoint: string, change: (projects: WorkProject[], data?: WorkData) => T | Promise<T>) {
    return this.withProjects(endpoint, async (projects, data) => {
      const project = await change(projects, data);
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(`${file}.tmp`, JSON.stringify(projects), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      this.onSaved?.(endpoint);
      return project;
    });
  }
}
