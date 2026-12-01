import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { WorkProject, WorkProjectSource } from '../../shared/types';
import type { WorkProjectRules } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';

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
  constructor(private directory: string) {}
  private file(endpoint: string) { return path.join(this.directory, `${createHash('sha256').update(endpoint).digest('hex')}.json`); }
  async list(endpoint: string): Promise<WorkProject[]> {
    try {
      const value: unknown = JSON.parse(await readFile(this.file(endpoint), 'utf8'));
      if (!Array.isArray(value) || !value.every(p => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.directory === 'string' && path.isAbsolute(p.directory) && Number.isFinite(p.createdAt))) throw new Error('项目记录格式错误。');
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  async registered(endpoint: string) { return (await this.list(endpoint)).filter(project => !project.executor); }
  /** The projects a person or the Being registered. A directory that is listed because a run worked in it is not one of them. */
  async explicit(endpoint: string) { return (await this.list(endpoint)).filter(project => project.source === 'human' || project.source === 'being'); }
  /**
   * Puts a directory in the list, or finds it there. `source` says who is doing it. A directory somebody registered stays registered when a run works in it later.
   * `goalId` is the goal the directory gives its new tasks (`setGoal`).
   */
  async add(endpoint: string, input: unknown, source: WorkProjectSource, goalId?: string) {
    const value = input as { directory?: unknown } | null;
    if (!value || typeof value.directory !== 'string' || !path.isAbsolute(value.directory)) throw new Error('请选择项目目录。');
    const directory = await realpath(value.directory);
    if (!(await stat(directory)).isDirectory()) throw new Error('请选择文件夹作为项目目录。');
    return this.update(endpoint, projects => {
      const existing = projects.find(project => project.directory === directory);
      if (existing) {
        if (goalId) existing.goalId = goalId;
        delete existing.executor;
        delete existing.nativeId;
        if (existing.source !== 'human' && existing.source !== 'being') existing.source = source;
        return existing;
      }
      const project = { id: `proj_${randomUUID()}`, name: path.basename(directory) || directory, directory, createdAt: Date.now(), goalId, source };
      projects.push(project);
      return project;
    });
  }
  /**
   * The goal a directory gives the tasks that are made in it and name none, or '' for none. It says nothing of the tasks
   * that are there: each is under the goal it names itself. It is set and changed as often as wanted.
   */
  setGoal(endpoint: string, project: WorkProject, goalId: string) {
    return this.update(endpoint, projects => {
      const existing = projects.find(row => row.directory === project.directory);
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
  clearGoal(endpoint: string, goalId: string) {
    return this.update(endpoint, projects => {
      let cleared = 0;
      for (const project of projects) if (project.goalId === goalId) { delete project.goalId; cleared++; }
      return cleared;
    });
  }
  setRules(endpoint: string, id: string, rules: WorkProjectRules) {
    return this.update(endpoint, projects => {
      const project = projects.find(row => row.id === id);
      if (!project || project.executor) throw new AgentError('请先将目录添加为 Work 项目。', 404);
      project.rules = rules;
      return project;
    });
  }
  private update<T>(endpoint: string, change: (projects: WorkProject[]) => T) {
    const saved = this.writing.then(async () => {
      const projects = await this.list(endpoint);
      const result = change(projects);
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(`${file}.tmp`, JSON.stringify(projects), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      return result;
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
}
