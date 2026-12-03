import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { WorkProject } from '../../shared/types';
import { workDirectoryKey, type WorkProjectRules } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';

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

export function directoryProject<T extends Pick<WorkProject, 'directory'>>(projects: T[], directory: string) {
  return projects.filter(project => {
    // Rust canonical paths carry the Windows \\?\ prefix; Node realpath may not.
    const relative = path.relative(path.toNamespacedPath(project.directory), path.toNamespacedPath(directory));
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
  }).sort((a, b) => b.directory.length - a.directory.length)[0];
}

/** Work projects belong to one Being. Imported project metadata carries no directory permission. */
export class WorkProjects {
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private onSaved?: (endpoint: string) => void) {}
  private file(endpoint: string) { return path.join(this.directory, `${createHash('sha256').update(endpoint).digest('hex')}.json`); }
  async list(endpoint: string): Promise<WorkProject[]> {
    try {
      const value: unknown = JSON.parse(await readFile(this.file(endpoint), 'utf8'));
      if (!Array.isArray(value) || !value.every(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.directory === 'string' && path.isAbsolute(p.directory) && Number.isFinite(p.createdAt))) throw new Error('项目记录格式错误。');
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  async registered(endpoint: string) { return (await this.list(endpoint)).filter(project => !project.executor); }
  async add(endpoint: string, input: unknown, goalId?: string, existingId?: string) {
    const value = input as { directory?: unknown } | null;
    if (!value || typeof value.directory !== 'string' || !path.isAbsolute(value.directory)) throw new Error('请选择项目目录。');
    const directory = await realpath(value.directory);
    if (!(await stat(directory)).isDirectory()) throw new Error('请选择文件夹作为项目目录。');
    return this.update(endpoint, projects => {
      const existing = projects.find(project => workDirectoryKey(project.directory) === workDirectoryKey(directory));
      if (existing) {
        if (goalId && existing.goalId && existing.goalId !== goalId) throw new AgentError('该项目已关联其他目标。', 409);
        if (goalId) existing.goalId = goalId;
        delete existing.executor;
        delete existing.nativeId;
        return existing;
      }
      const project = { id: existingId || `proj_${randomUUID()}`, name: path.basename(directory) || directory, directory, createdAt: Date.now(), goalId };
      projects.push(project);
      return project;
    });
  }
  setGoal(endpoint: string, project: WorkProject, goalId: string, expectedGoalId?: string) {
    return this.update(endpoint, projects => {
      const existing = projects.find(row => workDirectoryKey(row.directory) === workDirectoryKey(project.directory));
      if (existing?.goalId && existing.goalId !== goalId && existing.goalId !== expectedGoalId)
        throw new AgentError('该项目已关联其他目标。', 409);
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
  setRules(endpoint: string, project: WorkProject, rules: WorkProjectRules) {
    return this.update(endpoint, projects => {
      const existing = projects.find(row => workDirectoryKey(row.directory) === workDirectoryKey(project.directory));
      if (existing) {
        existing.rules = rules;
        return existing;
      }
      const saved = { ...project, rules };
      projects.push(saved);
      return saved;
    });
  }
  private update(endpoint: string, change: (projects: WorkProject[]) => WorkProject) {
    const saved = this.writing.then(async () => {
      const projects = await this.list(endpoint);
      const project = change(projects);
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(`${file}.tmp`, JSON.stringify(projects), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      this.onSaved?.(endpoint);
      return project;
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
}
