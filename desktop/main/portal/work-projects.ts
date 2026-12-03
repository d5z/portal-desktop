import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { WorkProject } from '../../shared/types';
import { workDirectoryKey, workProjectGoals, type WorkProjectMaterial, type WorkProjectRules, type WorkRecordAudit } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';
import { changeWorkMaterials, recordWorkDecision, rememberWorkChatSource, isWorkDate, updateWorkRecord, workRecordAssignee, workRecordText } from './work-records';

export function codexDirectoryProjectId(directory: string) {
  return 'codex_project_cwd_' + createHash('sha256').update(workDirectoryKey(directory)).digest('hex').slice(0, 32);
}

export function codexProjectAliases(projects: WorkProject[]) {
  const aliases = new Map<string, string>();
  for (const project of projects) {
    if (project.executor === 'codex' && project.nativeId && project.directory) aliases.set(codexDirectoryProjectId(project.directory), project.id);
  }
  return aliases;
}

export function directoryProject<T extends Pick<WorkProject, 'directory'>>(projects: T[], directory: string) {
  if (!path.isAbsolute(directory)) return undefined;
  return projects.filter((project): project is T & { directory: string } => {
    if (!project.directory || !path.isAbsolute(project.directory)) return false;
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
      if (!Array.isArray(value) || !value.every(p => p && typeof p.id === 'string' && typeof p.name === 'string' &&
        (p.directory === undefined || typeof p.directory === 'string' && path.isAbsolute(p.directory)) && Number.isFinite(p.createdAt))) throw new Error('项目记录格式错误。');
      return value.map(row => row.goalId && !row.goalIds ? { ...row, goalIds: [row.goalId] } : row);
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  }
  async registered(endpoint: string) { return (await this.list(endpoint)).filter((project): project is WorkProject & { directory: string } => !project.executor && !!project.directory); }
  create(endpoint: string, name: string, creationId?: string, goalId?: string, chatSource?: import('../../shared/work').WorkChatSource) {
    const id = 'proj_' + (creationId || randomUUID());
    return this.update(endpoint, projects => {
      const existing = projects.find(row => row.id === id);
      if (existing) return existing;
      const project: WorkProject = { id, name, status: 'active', createdAt: Date.now(), ...(goalId && { goalIds: [goalId] }) };
      rememberWorkChatSource(project, chatSource);
      projects.push(project);
      return project;
    });
  }
  edit(endpoint: string, project: WorkProject, input: Record<string, unknown>, actor: WorkRecordAudit['actor'], openTasks: string[], chatSource?: import('../../shared/work').WorkChatSource) {
    return this.update(endpoint, projects => {
      const saved = projects.find(row => row.id === project.id) || { ...project };
      const fields: Partial<WorkProject> = {};
      if (input.name !== undefined) fields.name = workRecordText(input.name, '项目名称', 500, true);
      if (input.description !== undefined) fields.description = workRecordText(input.description, '项目范围', 15000);
      if (input.sharedRules !== undefined) fields.sharedRules = workRecordText(input.sharedRules, '共用规则', 6000);
      if (input.acceptanceCriteria !== undefined) {
        if (!Array.isArray(input.acceptanceCriteria) || input.acceptanceCriteria.length > 20) throw new AgentError('项目完成条件最多 20 条。', 400);
        fields.acceptanceCriteria = input.acceptanceCriteria.map(row => workRecordText(row, '完成条件', 500)).filter(Boolean);
      }
      if (input.dueDate !== undefined) {
        if (!isWorkDate(input.dueDate)) throw new AgentError('请选择有效期限。', 400);
        fields.dueDate = input.dueDate;
      }
      if (input.assignee !== undefined) fields.assignee = workRecordAssignee(input.assignee);
      const status = saved.status || 'active';
      if (input.action !== undefined) {
        if (input.expectedStatus !== undefined && input.expectedStatus !== status) throw new AgentError('项目状态已变化。', 409);
        switch (input.action) {
          case 'complete': {
            if (status === 'cancelled') throw new AgentError('请先重开项目。', 409);
            if (saved.acceptanceCriteria?.length && !workRecordText(input.basis ?? '', '完成依据', 5000)) throw new AgentError('请填写项目完成条件的核对依据。', 409);
            if (openTasks.length && input.retainOpenTasks !== true) throw new AgentError(`请确认保留 ${openTasks.length} 项未结任务：${openTasks.slice(0, 8).join('、')}`, 409);
            fields.status = 'done';
            break;
          }
          case 'cancel': fields.status = 'cancelled'; break;
          case 'reopen': fields.status = 'active'; break;
          case 'archive': fields.archived = true; break;
          case 'restore': fields.archived = false; break;
          default: throw new AgentError('请选择有效的项目操作。', 400);
        }
      }
      updateWorkRecord(saved, fields, input.expectedFields, actor);
      rememberWorkChatSource(saved, chatSource);
      if (fields.status === 'done' && typeof input.basis === 'string' && input.basis.trim())
        (saved.recordHistory ??= []).push({ field: 'basis', before: null, after: input.basis.trim().slice(0, 5000), at: Date.now(), actor });
      if (!projects.includes(saved)) projects.push(saved);
      return saved;
    });
  }
  async attachDirectory(endpoint: string, project: WorkProject, directory: string) {
    const resolved = await realpath(directory);
    if (!(await stat(resolved)).isDirectory()) throw new AgentError('请选择有效的执行目录。', 400);
    return this.update(endpoint, projects => {
      const saved = projects.find(row => row.id === project.id);
      if (!saved || saved.executor) throw new AgentError('请先同步本地项目。', 409);
      if (saved.directory && saved.directory !== resolved) throw new AgentError('已有授权目录需保留，可在执行资源入口单独添加目录。', 409);
      if (projects.some(row => row.id !== saved.id && row.directory === resolved && !row.executor))
        throw new AgentError('此目录已由另一个工作项目登记。', 409);
      updateWorkRecord(saved, { directory: resolved }, undefined, 'user');
      return saved;
    });
  }
  material(endpoint: string, project: WorkProject, input: { id: string } | WorkProjectMaterial, actor: WorkRecordAudit['actor'], replace?: boolean, expectedAt?: number) {
    return this.update(endpoint, projects => {
      const saved = projects.find(row => row.id === project.id) || { ...project };
      updateWorkRecord(saved, { materials: changeWorkMaterials(saved.materials || [], input, replace, expectedAt) }, undefined, actor);
      if (!projects.includes(saved)) projects.push(saved);
      return saved;
    });
  }
  outcome(endpoint: string, project: WorkProject, outcome: import('../../shared/work').WorkProjectOutcome, add: boolean, actor: WorkRecordAudit['actor']) {
    return this.update(endpoint, projects => {
      const saved = projects.find(row => row.id === project.id) || { ...project };
      const outcomes = (saved.outcomes || []).filter(row => row.resultId !== outcome.resultId);
      if (add) outcomes.push(outcome);
      updateWorkRecord(saved, { outcomes }, undefined, actor);
      if (!projects.includes(saved)) projects.push(saved);
      return saved;
    });
  }
  decision(endpoint: string, project: WorkProject, input: Record<string, unknown>, actor: WorkRecordAudit['actor']) {
    return this.update(endpoint, projects => {
      const saved = projects.find(row => row.id === project.id) || { ...project };
      const decisions = recordWorkDecision(saved.decisions || [], input, actor);
      updateWorkRecord(saved, { decisions }, undefined, actor);
      if (!projects.includes(saved)) projects.push(saved);
      return saved;
    });
  }
  async add(endpoint: string, input: unknown, goalId?: string, existingId?: string) {
    const value = input as { directory?: unknown } | null;
    if (!value || typeof value.directory !== 'string' || !path.isAbsolute(value.directory)) throw new Error('请选择项目目录。');
    const directory = await realpath(value.directory);
    if (!(await stat(directory)).isDirectory()) throw new Error('请选择文件夹作为项目目录。');
    return this.update(endpoint, projects => {
      const existing = projects.find(project => project.directory && workDirectoryKey(project.directory) === workDirectoryKey(directory));
      if (existing) {
        const goals = workProjectGoals(existing);
        if (goalId && (goals.length > 1 || goals.length === 1 && goals[0] !== goalId)) throw new AgentError('该项目已关联其他目标，请使用明确的目标关联操作。', 409);
        if (goalId) { existing.goalId = goalId; existing.goalIds = [goalId]; }
        delete existing.executor;
        delete existing.nativeId;
        return existing;
      }
      const project = { id: existingId || `proj_${randomUUID()}`, name: path.basename(directory) || directory, directory, createdAt: Date.now(), goalId, ...(goalId && { goalIds: [goalId] }) };
      projects.push(project);
      return project;
    });
  }
  setGoal(endpoint: string, project: WorkProject, goalId: string, expectedGoalId?: string) {
    return this.update(endpoint, projects => {
      const existing = projects.find(row => row.id === project.id || !!project.directory && !!row.directory && workDirectoryKey(row.directory) === workDirectoryKey(project.directory));
      const goals = workProjectGoals(existing || project);
      if (goals.length > 1) throw new AgentError('项目已有多个目标，旧命令有歧义。请指定目标 ID 后添加或解除直接关联。', 409);
      if (goals[0] && goals[0] !== goalId && goals[0] !== expectedGoalId)
        throw new AgentError('该项目已关联其他目标。', 409);
      if (existing) {
        existing.goalId = goalId || undefined;
        existing.goalIds = goalId ? [goalId] : [];
        return existing;
      }
      if (!project.directory || !path.isAbsolute(project.directory) || !Number.isFinite(project.createdAt))
        throw new AgentError('同步的项目目录信息无效。', 400);
      const linked = { ...project, goalId: goalId || undefined, goalIds: goalId ? [goalId] : [] };
      if (goalId) projects.push(linked);
      return linked;
    });
  }
  relateGoal(endpoint: string, project: WorkProject, goalId: string, add: boolean, actor: WorkRecordAudit['actor'], chatSource?: import('../../shared/work').WorkChatSource) {
    return this.update(endpoint, projects => {
      const saved = projects.find(row => row.id === project.id) || { ...project };
      const goals = workProjectGoals(saved);
      const next = add ? [...new Set([...goals, goalId])] : goals.filter(row => row !== goalId);
      updateWorkRecord(saved, { goalIds: next }, undefined, actor);
      if (!add && saved.goalId === goalId) delete saved.goalId;
      if (!projects.includes(saved)) projects.push(saved);
      rememberWorkChatSource(saved, chatSource);
      return saved;
    });
  }
  setRules(endpoint: string, project: WorkProject, rules: WorkProjectRules) {
    return this.update(endpoint, projects => {
      const existing = projects.find(row => row.id === project.id || !!project.directory && !!row.directory && workDirectoryKey(row.directory) === workDirectoryKey(project.directory));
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
      await copyFile(file, file + '.pre-project-goal-views', constants.COPYFILE_EXCL).catch(error => {
        if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error;
      });
      await writeFile(`${file}.tmp`, JSON.stringify(projects), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      this.onSaved?.(endpoint);
      return project;
    });
    this.writing = saved.catch(() => {});
    return saved;
  }
}
