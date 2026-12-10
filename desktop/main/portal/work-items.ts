import { workGoalId } from '../../shared/work-location';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { workPriorities, workStages, type WorkBlocker, type WorkGoal, type WorkGoalFields, type WorkGoalRevision, type WorkItem, type WorkItemFields, type WorkModelSelection, type WorkPlanVersion, type WorkResult } from '../../shared/work';
import type { WorkSplitRecord, SubmittedWorkSplit } from '../../shared/work-split';
import { AgentError } from '../agent-bridge/types';

export interface PendingWorkResult {
  taskId: string;
  sceneId: string;
  expectedTurn?: string;
  offlineNotified?: boolean;
  requestId?: string;
  message: string;
  submittedAt: number;
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  deferCallback?: boolean;
}
export interface WorkData {
  splits?: WorkSplitRecord[];
  blockers?: WorkBlocker[];
  goals?: WorkGoal[];
  // Commit removals with their tasks before the next project or import refresh.
  removedGoalIds?: string[];
  removedProjects?: Array<{ id: string; directory: string }>;
  items: WorkItem[];
  results: WorkResult[];
  pending: PendingWorkResult[];
  nativeSessionIds?: string[];
  removedItemRunIds?: string[];
  hiddenProjectSessionIds?: string[];
  since: number;
}

export function linkWorkChatSource(target: Pick<WorkItem, 'sourceSceneId' | 'chatSource'>, source: WorkItem['chatSource']) {
  if (!source || (target.sourceSceneId && target.sourceSceneId !== source.sceneId)) return;
  target.chatSource ??= source;
  target.sourceSceneId ??= target.chatSource.sceneId;
}

export function managedNativeSessions(data: WorkData) {
  const runs = [...data.items.flatMap(item => item.runIds), ...(data.removedItemRunIds || [])];
  return new Set([...(data.nativeSessionIds || []), ...runs.filter(id => id.startsWith('agent_'))]);
}

export function nativeSourceScenes(data: WorkData) {
  const scenes = new Map<string, string>();
  for (const row of [...data.results, ...data.pending]) {
    if (row.taskId.startsWith('agent_') && row.sceneId && !scenes.has(row.taskId)) scenes.set(row.taskId, row.sceneId);
  }
  return scenes;
}

export function workModelSelection(input: unknown, executor: string): WorkModelSelection | null | undefined {
  if (input === null || input === undefined) return input;
  const selection = input as Partial<WorkModelSelection>;
  if (typeof selection.model !== 'string' || !selection.model.trim() || selection.model.length > 256 ||
      (executor === 'deepseek' ? typeof selection.provider !== 'string' || !selection.provider.trim() || selection.provider.length > 256
        : executor !== 'codex' || selection.provider !== undefined))
    throw new AgentError('请选择此执行器的有效模型。', 400);
  return { model: selection.model, ...(selection.provider !== undefined ? { provider: selection.provider } : {}) };
}

export function workItemFields(input: unknown): WorkItemFields {
  const body = input as Partial<WorkItemFields> | null;
  if (!body || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200 ||
      typeof body.description !== 'string' || Buffer.byteLength(body.description) > 15000 ||
      (body.isolated !== undefined && typeof body.isolated !== 'boolean') ||
      typeof body.projectId !== 'string' || typeof body.executor !== 'string' ||
      typeof body.stage !== 'string' || !Object.hasOwn(workStages, body.stage) ||
      typeof body.priority !== 'string' || !Object.hasOwn(workPriorities, body.priority) ||
      !Array.isArray(body.labels) || body.labels.length > 20 || !body.labels.every(label => typeof label === 'string' && label.length <= 40) ||
      typeof body.dueDate !== 'string' || (body.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ||
        !Number.isFinite(Date.parse(body.dueDate)) || new Date(body.dueDate).toISOString().slice(0, 10) !== body.dueDate)) ||
      typeof body.parentId !== 'string') throw new AgentError('请检查工作标题、描述和属性。', 400);
  if (body.goal !== undefined && (typeof body.goal !== 'string' || Buffer.byteLength(body.goal) > 2000))
    throw new AgentError('goal 必须是字符串，最多 2000 字节。', 400);
  if (body.specification !== undefined && (typeof body.specification !== 'string' || Buffer.byteLength(body.specification) > 5000))
    throw new AgentError('specification 必须是字符串，最多 5000 字节。', 400);
  if (body.acceptanceCriteria !== undefined && (!Array.isArray(body.acceptanceCriteria) || body.acceptanceCriteria.length > 20 ||
      !body.acceptanceCriteria.every(value => typeof value === 'string' && Buffer.byteLength(value) <= 400)))
    throw new AgentError('acceptanceCriteria 必须是字符串数组，最多 20 项，每项最多 400 字节。', 400);
  return { title: body.title.trim(), description: body.description.trim(), projectId: body.projectId, executor: body.executor,
    ...(body.isolated === undefined ? {} : { isolated: body.isolated }),
    ...(body.goal === undefined ? {} : { goal: body.goal.trim() }),
    ...(body.specification === undefined ? {} : { specification: body.specification.trim() }),
    ...(body.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: body.acceptanceCriteria.map(value => value.trim()).filter(Boolean) }),
    ...(body.modelSelection === undefined ? {} : { modelSelection: workModelSelection(body.modelSelection, body.executor) }),
    stage: body.stage, priority: body.priority, labels: [...new Set(body.labels.map(label => label.trim()).filter(Boolean))],
    dueDate: body.dueDate, parentId: body.parentId };
}

export interface WorkSplitSource { id: string; sceneId: string | null; quote?: unknown }

export function linkWorkSplit(data: WorkData, source: WorkSplitSource | undefined, targetId: string) {
  if (!source) return;
  const record = data.splits?.find(row => row.id === source.id && row.sceneId === source.sceneId);
  if (!record) throw new AgentError('找不到本次对话确认的拆分记录。', 400);
  const { quote } = source;
  if (quote !== undefined && (typeof quote !== 'string' || !quote.trim() || quote.length > 2000 || !record.body.includes(quote)))
    throw new AgentError('请从本次确认方案正文中逐字引用本任务的要求，最多 2000 字。', 400);
  if (!record.targetIds.includes(targetId)) record.targetIds.push(targetId);
  if (typeof quote === 'string') return { splitId: record.id, text: quote };
}

export function workPlanVersion(fields: WorkItemFields, version: number, at: number, source: WorkPlanVersion['source']): WorkPlanVersion {
  return { version, at, source, title: fields.title, description: fields.description,
    ...(fields.confirmedExcerpt && { confirmedExcerpt: fields.confirmedExcerpt }),
    goal: fields.goal || '', specification: fields.specification || '', acceptanceCriteria: fields.acceptanceCriteria || [] };
}

export class WorkItems {
  private loads = new Map<string, Promise<WorkData>>();
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string, private onSaved?: (endpoint: string, previous: WorkData, current: WorkData) => void) {}
  private file(endpoint: string) {
    return path.join(this.directory, createHash('sha256').update(endpoint).digest('hex') + '.json');
  }
  read(endpoint: string) {
    let data = this.loads.get(endpoint);
    if (!data) {
      data = readFile(this.file(endpoint), 'utf8').then(text => {
        const saved = JSON.parse(text) as WorkData;
        // Older clients stored an empty activeRun when retry returned a tool envelope.
        for (const item of saved.items) {
          if (item.activeRun && !item.activeRun.taskId) {
            delete item.activeRun;
            if (item.runPlans) delete item.runPlans.undefined;
            if (item.runGoals) delete item.runGoals.undefined;
          }
        }
        for (const row of [...saved.items, ...(saved.goals || [])]) {
          if (row.chatSource && !row.sourceSceneId) row.sourceSceneId = row.chatSource.sceneId;
        }
        return saved;
      }, error => {
        if (error.code !== 'ENOENT') throw error;
        return { items: [], results: [], pending: [], since: Date.now() };
      });
      this.loads.set(endpoint, data);
    }
    return data;
  }
  update<T>(endpoint: string, change: (data: WorkData) => T) {
    const write = this.writing.then(async () => {
      const previous = await this.read(endpoint);
      const data = structuredClone(previous);
      const value = await change(data);
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
      await rename(file + '.tmp', file);
      this.loads.set(endpoint, Promise.resolve(data));
      this.onSaved?.(endpoint, previous, data);
      return value;
    });
    this.writing = write.catch(() => {});
    return write;
  }
  rememberNative(endpoint: string, taskId: string, pending?: Omit<PendingWorkResult, 'taskId'>) {
    return this.update(endpoint, data => {
      data.nativeSessionIds = [...new Set([...(data.nativeSessionIds || []), taskId])];
      if (pending) data.pending.push({ taskId, ...pending });
    });
  }
  saveSplit(endpoint: string, sceneId: string, split: SubmittedWorkSplit) {
    const id = createHash('sha256').update(JSON.stringify([sceneId, split])).digest('hex').slice(0, 24);
    return this.update(endpoint, data => {
      const records = data.splits ??= [];
      if (!records.some(record => record.id === id)) {
        records.push({ id, sceneId, ...split, at: Date.now(), targetIds: split.scope ? [split.scope] : [] });
      }
      return id;
    });
  }
  saveGoal(endpoint: string, id: string | undefined, input: unknown, source?: WorkSplitSource, sceneId?: string, chatSource?: WorkItem['chatSource']) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AgentError('请提交目标属性。', 400);
    return this.update(endpoint, data => {
      const goals = data.goals ??= [];
      const goal = goals.find(row => row.id === id);
      if (id && !goal) throw new AgentError('目标不存在。', 404);
      const fields = { ...goal, ...input } as Partial<WorkGoalFields> & { expectedVersion?: number };
      if (typeof fields.title !== 'string' || !fields.title.trim() || fields.title.length > 200)
        throw new AgentError('请填写目标标题，最多 200 个字符。', 400);
      if (typeof fields.outcome !== 'string' || Buffer.byteLength(fields.outcome) > 2500)
        throw new AgentError('预期结果须为文本，最多 2500 个 UTF-8 字节。', 400);
      if (!Array.isArray(fields.acceptanceCriteria) || fields.acceptanceCriteria.length > 12)
        throw new AgentError('请按列表提交验收条件，最多 12 条。', 400);
      const invalidCriterion = fields.acceptanceCriteria.findIndex(value => typeof value !== 'string' || Buffer.byteLength(value) > 400);
      if (invalidCriterion >= 0)
        throw new AgentError(`第 ${invalidCriterion + 1} 条验收条件须为文本，最多 400 个 UTF-8 字节。可将详细说明写入任务规格。`, 400);
      if (fields.status !== 'active' && fields.status !== 'done') throw new AgentError('目标状态须为 active 或 done。', 400);
      const criteria = { title: fields.title.trim(), outcome: fields.outcome.trim(), acceptanceCriteria: fields.acceptanceCriteria.map(value => value.trim()).filter(Boolean) };
      const status = fields.status;
      const at = Date.now();
      if (goal) {
        if (fields.expectedVersion !== undefined && fields.expectedVersion !== goal.version) throw new AgentError('目标已更新，请重新打开目标再编辑。', 409);
        if (goal.title !== criteria.title || goal.outcome !== criteria.outcome || JSON.stringify(goal.acceptanceCriteria) !== JSON.stringify(criteria.acceptanceCriteria))
          goal.history.push({ ...criteria, version: ++goal.version, at });
        linkWorkSplit(data, source, goal.id);
        linkWorkChatSource(goal, chatSource);
        Object.assign(goal, criteria, { status, updatedAt: at });
        return goal;
      }
      const created = { ...criteria, status, ...(sceneId && { sourceSceneId: sceneId }), ...(chatSource && { chatSource }), id: 'goal_' + randomUUID(), version: 1,
        createdAt: at, updatedAt: at, history: [{ ...criteria, version: 1, at }] };
      linkWorkSplit(data, source, created.id);
      goals.push(created);
      return created;
    });
  }
  linkGoal(endpoint: string, id: string, goalId: unknown, add: boolean) {
    if (typeof goalId !== 'string' || !workGoalId.test(goalId)) throw new AgentError('请选择有效的目标。', 400);
    return this.update(endpoint, data => {
      const item = data.items.find(record => record.id === id);
      if (!item) throw new AgentError('任务不存在。', 404);
      if (!data.goals?.some(goal => goal.id === goalId)) throw new AgentError('目标不存在或不属于当前 Being。', 404);
      const links = new Set(item.goalIds);
      const changed = add ? !links.has(goalId) : links.has(goalId);
      if (changed) {
        if (add) links.add(goalId);
        else links.delete(goalId);
        item.goalIds = [...links];
        item.updatedAt = Date.now();
      }
      return { id, goalIds: item.goalIds || [] };
    });
  }

  create(endpoint: string, fields: WorkItemFields, source: WorkPlanVersion['source'] = 'user', split?: WorkSplitSource, sceneId?: string, chatSource?: WorkItem['chatSource']) {
    return this.update(endpoint, data => {
      if (data.removedProjects?.some(project => project.id === fields.projectId))
        throw new AgentError('项目已删除，请重新选择项目。', 409);
      if (fields.parentId && !data.items.some(item => item.id === fields.parentId && item.projectId === fields.projectId))
        throw new AgentError('请选择同项目中的父任务。', 400);
      const now = Date.now();
      const id = 'work_' + randomUUID();
      const excerpt = linkWorkSplit(data, split, id);
      if (excerpt) fields = { ...fields, confirmedExcerpt: excerpt };
      const item: WorkItem = { ...fields, ...(sceneId && { sourceSceneId: sceneId }), ...(chatSource && { chatSource }), id, createdAt: now, updatedAt: now, runIds: [], artifacts: [], notes: [],
        planHistory: [workPlanVersion(fields, 1, now, source)] };
      data.items.push(item);
      return item;
    });
  }
}
