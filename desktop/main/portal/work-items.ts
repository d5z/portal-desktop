import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { workEditableFields, workLifecycle, workPhasePresets, workPriorities, workStages, type WorkBlocker, type WorkChatSource, type WorkEditableField, type WorkGoal, type WorkGoalFields, type WorkGoalMetric, type WorkGoalRevision, type WorkItem, type WorkItemFields, type WorkModelSelection, type WorkPlanVersion, type WorkResult, type WorkStage, type WorkTaskSettings } from '../../shared/work';
import type { WorkSplitRecord, SubmittedWorkSplit } from '../../shared/work-split';
import type { WorkCollaboration, WorkDelegation, WorkExecutionControl } from '../../shared/work-collaboration';
import { AgentError } from '../agent-bridge/types';
import { isWorkDate, rememberWorkChatSource, updateWorkRecord, workRecordAssignee, workRecordText } from './work-records';
import { freezeChildRule } from './work-ownership';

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
  reviews?: Record<string, import('../../shared/work-review').WorkReview>;
  focusWatches?: { taskId: string; at: number }[];
  focusRead?: string[];
  taskSettings?: WorkTaskSettings;
  collaboration?: WorkCollaboration[];
  delegations?: WorkDelegation[];
  executionControls?: WorkExecutionControl[];
  splits?: WorkSplitRecord[];
  blockers?: WorkBlocker[];
  goals?: WorkGoal[];
  items: WorkItem[];
  results: WorkResult[];
  pending: PendingWorkResult[];
  nativeSessionIds?: string[];
  itemCreationIds?: string[];
  removedItemRunIds?: string[];
  hiddenProjectSessionIds?: string[];
  since: number;
}

export function workTaskSettings(data: WorkData) {
  return data.taskSettings ??= { phases: structuredClone(workPhasePresets.simple), defaultPhaseId: 'todo', labels: [], revision: 0 };
}

export function workLegacyPhase(data: WorkData, stage: Exclude<WorkStage, 'done' | 'cancelled'>) {
  const settings = workTaskSettings(data);
  if (!settings.phases.some(phase => phase.id === stage)) {
    const name = workStages[stage];
    if (!settings.phases.some(phase => phase.name === name)) {
      settings.phases.push({ id: stage, name, color: '#64748b' });
      settings.revision++;
    } else return settings.phases.find(phase => phase.name === name)!.id;
  }
  return stage;
}

export function resolveWorkLabels(data: WorkData, names: string[], legacy = false) {
  const settings = workTaskSettings(data);
  return [...new Set(names.map(name => {
    // Preserve historical case variants. New selections prefer exact names, then existing case-insensitive matches.
    const match = settings.labels.find(row => row.name === name) ||
      (!legacy && settings.labels.find(row => row.name.toLocaleLowerCase() === name.toLocaleLowerCase()));
    if (match) return match.id;
    const label = { id: randomUUID(), name };
    settings.labels.push(label);
    settings.revision++;
    return label.id;
  }))];
}

export function syncWorkStage(item: WorkItem) {
  const phase = item.phaseId;
  const fact = item.executionFact;
  const stage: WorkStage = item.lifecycle === 'done' || item.lifecycle === 'cancelled' ? item.lifecycle
    : fact === 'running' ? 'in_progress' : fact === 'review' || fact === 'blocked' ? fact
      : phase && Object.hasOwn(workStages, phase) && phase !== 'done' && phase !== 'cancelled' ? phase as WorkStage : 'todo';
  if (stage !== item.stage) {
    (item.stageHistory ??= []).push({ from: item.stage, to: stage, at: Date.now() });
    item.stage = stage;
  }
}

function normalizeWorkData(data: WorkData) {
  workTaskSettings(data);
  for (const item of data.items) {
    if (item.lifecycle === undefined) {
      const oldStage = item.stage;
      item.lifecycle = workLifecycle(item);
      item.phaseId = oldStage === 'done' || oldStage === 'cancelled' ? '' : workLegacyPhase(data, oldStage);
      const taskId = item.activeRun?.taskId || item.runIds.at(-1);
      const last = item.executions?.at(-1);
      const status = oldStage === 'in_progress' && taskId
        ? item.executions?.filter(row => row.taskId === taskId).at(-1)?.status || data.results.filter(row => row.taskId === taskId).at(-1)?.status
        : last?.status || data.results.filter(row => row.taskId === taskId).at(-1)?.status;
      if (oldStage === 'in_progress' && taskId && (!status || data.pending.some(row => row.taskId === taskId))) item.executionFact = 'running';
      else if (oldStage === 'review' && status === 'done') item.executionFact = 'review';
      else if (oldStage === 'blocked' && (status && status !== 'done' || data.blockers?.some(row => row.itemId === item.id))) item.executionFact = 'blocked';
      else if (oldStage === 'cancelled' && status === 'cancelled') item.executionFact = 'cancelled';
      else if (item.acceptedDeliveryVersion || item.acceptedResultId) item.executionFact = 'accepted';
    }
    item.labelIds ??= resolveWorkLabels(data, item.labels, true);
    item.labels = item.labelIds.flatMap(id => data.taskSettings!.labels.find(label => label.id === id)?.name ?? []);
    syncWorkStage(item);
  }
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
      !isWorkDate(body.dueDate) || (body.planDate !== undefined && !isWorkDate(body.planDate)) ||
      typeof body.parentId !== 'string') throw new AgentError('请检查工作标题、描述和属性。', 400);
  const dueTime = body.dueTime;
  if (dueTime != null) {
    if (!body.dueDate || typeof dueTime.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dueTime.time) ||
        typeof dueTime.timeZone !== 'string' || !/^[A-Za-z_+-]+(?:\/[A-Za-z_+0-9-]+)*$/.test(dueTime.timeZone))
      throw new AgentError('请填写截止日、时刻和时区。', 400);
    try { new Intl.DateTimeFormat('en', { timeZone: dueTime.timeZone }); }
    catch { throw new AgentError('请选择有效的截止时区。', 400); }
  }
  if ((body.goal !== undefined && (typeof body.goal !== 'string' || Buffer.byteLength(body.goal) > 2000)) ||
      (body.specification !== undefined && (typeof body.specification !== 'string' || Buffer.byteLength(body.specification) > 5000)) ||
      (body.acceptanceCriteria !== undefined && (!Array.isArray(body.acceptanceCriteria) || body.acceptanceCriteria.length > 20 ||
        !body.acceptanceCriteria.every(value => typeof value === 'string' && Buffer.byteLength(value) <= 400))))
    throw new AgentError('请检查目标、规格和验收标准。', 400);
  return { title: body.title.trim(), description: body.description.trim(), projectId: body.projectId, executor: body.executor,
    ...(body.isolated === undefined ? {} : { isolated: body.isolated }),
    ...(body.goal === undefined ? {} : { goal: body.goal.trim() }),
    ...(body.specification === undefined ? {} : { specification: body.specification.trim() }),
    ...(body.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: body.acceptanceCriteria.map(value => value.trim()).filter(Boolean) }),
    ...(body.modelSelection === undefined ? {} : { modelSelection: workModelSelection(body.modelSelection, body.executor) }),
    stage: body.stage, priority: body.priority, labels: [...new Set(body.labels.map(label => label.trim()).filter(Boolean))],
    ...(body.planDate === undefined ? {} : { planDate: body.planDate }), dueDate: body.dueDate, ...(dueTime !== undefined && { dueTime: dueTime && { time: dueTime.time, timeZone: dueTime.timeZone } }), parentId: body.parentId };
}

const editableFields = Object.keys(workEditableFields) as WorkEditableField[];
const fieldValue = (item: WorkItem, field: WorkEditableField) =>
  item[field] ?? (field === 'planDate' ? '' : field === 'acceptanceCriteria' ? [] : null);

export function checkWorkProperties(item: WorkItem, input: Record<string, unknown>, expected: unknown) {
  if (expected === undefined) return;
  if (!expected || typeof expected !== 'object' || Array.isArray(expected))
    throw new AgentError('请提交修改前的属性值。', 400);
  for (const [key, original] of Object.entries(expected)) {
    if (!Object.hasOwn(workEditableFields, key) || !Object.hasOwn(input, key))
      throw new AgentError('只可核对本次修改的属性。', 400);
    const field = key as WorkEditableField;
    if (JSON.stringify(fieldValue(item, field)) !== JSON.stringify(original))
      throw new AgentError(`${workEditableFields[field]}已被修改。请核对当前值后再保存。`, 409);
  }
}

export function recordWorkProperties(item: WorkItem, changes: Partial<WorkItem>, sceneId?: string, source?: WorkChatSource) {
  for (const field of editableFields) {
    if (!Object.hasOwn(changes, field)) continue;
    const before = fieldValue(item, field);
    const after = fieldValue({ ...item, [field]: changes[field] }, field);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    (item.propertyHistory ??= []).push({ field, before, after, actor: sceneId ? 'being' : 'user',
      at: Date.now(), ...(sceneId && { sceneId }), ...(source && { source }) });
  }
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
      data = readFile(this.file(endpoint), 'utf8').then(async text => {
        const saved = JSON.parse(text) as WorkData;
        const migrating = !saved.taskSettings || saved.items.some(item => item.lifecycle === undefined || item.labelIds === undefined);
        // Older clients stored an empty activeRun when retry returned a tool envelope.
        for (const item of saved.items) {
          if (item.activeRun && !item.activeRun.taskId) {
            delete item.activeRun;
            if (item.runPlans) delete item.runPlans.undefined;
            if (item.runGoals) delete item.runGoals.undefined;
          }
        }
        if (migrating) {
          const file = this.file(endpoint);
          await copyFile(file, file + '.pre-task-management', constants.COPYFILE_EXCL)
            .catch(error => { if (error.code !== 'EEXIST') throw error; });
          normalizeWorkData(saved);
          await this.write(endpoint, saved);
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
  private async write(endpoint: string, data: WorkData) {
    await mkdir(this.directory, { recursive: true });
    const file = this.file(endpoint);
    await writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  update<T>(endpoint: string, change: (data: WorkData) => T) {
    const write = this.writing.then(async () => {
      const previous = await this.read(endpoint);
      const data = structuredClone(previous);
      const value = await change(data);
      normalizeWorkData(data);
      await this.write(endpoint, data);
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
      const original = split.proposalSeq && records.find(row => row.sceneId === sceneId && row.proposalSeq === split.proposalSeq);
      if (original && original.id !== id) throw new AgentError('原方案已有提交，请核对收到的工作回执。', 409);
      if (!records.some(record => record.id === id)) {
        records.push({ id, sceneId, ...split, at: Date.now(), targetIds: split.scope ? [split.scope] : [] });
      }
      return id;
    });
  }
  saveGoal(endpoint: string, id: string | undefined, input: unknown, source?: WorkSplitSource, sceneId?: string, chatSource?: WorkChatSource) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AgentError('请提交目标属性。', 400);
    return this.update(endpoint, data => {
      const goals = data.goals ??= [];
      const goal = goals.find(row => row.id === id);
      if (id && !goal) throw new AgentError('目标不存在。', 404);
      const changes = input as Record<string, unknown>;
      const creationId = changes.creationId;
      if (creationId !== undefined && (id || typeof creationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(creationId)))
        throw new AgentError('新建目标请求无效。', 400);
      const createdId = 'goal_' + (creationId || randomUUID());
      const existing = !id && goals.find(row => row.id === createdId);
      if (existing) return existing;
      const actor = sceneId ? 'being' : 'user';
      const task = !id && changes.taskId !== undefined ? data.items.find(row => row.id === changes.taskId) : undefined;
      if (!id && changes.taskId !== undefined && !task) throw new AgentError('要关联的任务不存在。', 404);
      if (goal && changes.action === 'observe') {
        const date = changes.date;
        const value = changes.value;
        const note = workRecordText(changes.note ?? '', '观察说明', 6000);
        const observationSource = workRecordText(changes.source ?? '本人观察', '观察来源', 2000, true);
        const observations = goal.observations ??= [];
        const observationId = changes.observationId;
        if (typeof observationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(observationId)) throw new AgentError('进展记录请求无效。', 400);
        if (observations.some(row => row.id === observationId)) return goal;
        const original = typeof changes.corrects === 'string' ? observations.find(row => row.id === changes.corrects) : undefined;
        if (changes.corrects !== undefined && (!original || observations.some(row => row.corrects === original.id)))
          throw new AgentError('该观察已被更正，请重新打开进展记录。', 409);
        const metric = original ? original.metric : goal.metric;
        if (!isWorkDate(date) || !date || (!note && value === undefined) ||
          (value !== undefined && (!metric || typeof value !== 'number' || !Number.isFinite(value))))
          throw new AgentError('请填写观察日期及有效数值或说明。', 400);
        observations.push({ id: observationId, date: original?.date ?? date, note, source: observationSource, at: Date.now(),
          ...(typeof value === 'number' && { value }), ...(original && { corrects: original.id }), ...(metric && { metric: { ...metric } }) });
        goal.updatedAt = Date.now();
        return goal;
      }
      const fields = { title: '', outcome: '', acceptanceCriteria: [], status: 'active', ...goal, ...changes } as WorkGoalFields & { expectedVersion?: number };
      if (typeof fields.title !== 'string' || !fields.title.trim() || fields.title.length > 200)
        throw new AgentError('请填写目标标题，最多 200 个字符。', 400);
      if (typeof fields.outcome !== 'string' || Buffer.byteLength(fields.outcome) > 2500)
        throw new AgentError('预期结果须为文本，最多 2500 个 UTF-8 字节。', 400);
      if (!Array.isArray(fields.acceptanceCriteria) || fields.acceptanceCriteria.length > 12)
        throw new AgentError('请按列表提交验收条件，最多 12 条。', 400);
      const invalidCriterion = fields.acceptanceCriteria.findIndex(value => typeof value !== 'string' || Buffer.byteLength(value) > 400);
      if (invalidCriterion >= 0)
        throw new AgentError(`第 ${invalidCriterion + 1} 条验收条件须为文本，最多 400 个 UTF-8 字节。可将详细说明写入任务规格。`, 400);
      if (!['active', 'done', 'cancelled'].includes(fields.status)) throw new AgentError('请选择有效的目标状态。', 400);
      const criteria = { title: fields.title.trim(), outcome: fields.outcome.trim(), acceptanceCriteria: fields.acceptanceCriteria.map(value => value.trim()).filter(Boolean) };
      const at = Date.now();
      const record: Partial<WorkGoal> = {};
      if (changes.assignee !== undefined) record.assignee = workRecordAssignee(changes.assignee);
      if (changes.dueDate !== undefined) {
        if (!isWorkDate(changes.dueDate)) throw new AgentError('请选择有效期限。', 400);
        record.dueDate = changes.dueDate;
      }
      if (changes.metric !== undefined) {
        if (changes.metric === null) record.metric = undefined;
        else {
          const metric = changes.metric as Partial<WorkGoalMetric>;
          if (typeof metric.target !== 'number' || !Number.isFinite(metric.target)) throw new AgentError('请输入有效的目标值。', 400);
          record.metric = { target: metric.target, name: workRecordText(metric.name, '衡量方式', 300, true), unit: workRecordText(metric.unit, '单位', 100, true) };
        }
      }
      const action = changes.action;
      if (action !== undefined) {
        if (!goal || changes.expectedStatus !== undefined && changes.expectedStatus !== goal.status)
          throw new AgentError('目标状态已变化。', 409);
        if (action === 'achieve') {
          const basis = workRecordText(changes.basis, '达成依据', 6000, true);
          if (goal.status === 'cancelled') throw new AgentError('请先重开目标。', 409);
          (goal.recordHistory ??= []).push({ field: 'basis', before: null, after: basis, at, actor });
          record.status = 'done';
        } else if (action === 'cancel') record.status = 'cancelled';
        else if (action === 'reopen') record.status = 'active';
        else if (action === 'archive' || action === 'restore') record.archived = action === 'archive';
        else throw new AgentError('请选择有效的目标操作。', 400);
      } else if (changes.status !== undefined) {
        if (goal?.requiresAchievementBasis && fields.status === 'done' && goal.status !== 'done')
          throw new AgentError('请使用明确的达成操作并提交依据。', 409);
        record.status = fields.status;
      }
      if (goal) {
        if (fields.expectedVersion !== undefined && fields.expectedVersion !== goal.version) throw new AgentError('目标已更新，请重新打开目标再编辑。', 409);
        if (goal.title !== criteria.title || goal.outcome !== criteria.outcome || JSON.stringify(goal.acceptanceCriteria) !== JSON.stringify(criteria.acceptanceCriteria))
          goal.history.push({ ...criteria, version: ++goal.version, at });
        updateWorkRecord(goal, {
          ...(changes.title !== undefined && { title: criteria.title }),
          ...(changes.outcome !== undefined && { outcome: criteria.outcome }),
          ...(changes.acceptanceCriteria !== undefined && { acceptanceCriteria: criteria.acceptanceCriteria }), ...record,
        }, changes.expectedFields, actor);
        linkWorkSplit(data, source, goal.id);
        rememberWorkChatSource(goal, chatSource);
        goal.updatedAt = at;
        return goal;
      }
      const created: WorkGoal = { ...criteria, status: fields.status, ...record,
        ...(changes.status === undefined && { requiresAchievementBasis: true }), ...(sceneId && { sourceSceneId: sceneId }), id: createdId, version: 1,
        createdAt: at, updatedAt: at, history: [{ ...criteria, version: 1, at }] };
      linkWorkSplit(data, source, created.id);
      rememberWorkChatSource(created, chatSource);
      goals.push(created);
      if (task) updateWorkRecord(task, { goalIds: [...new Set([...(task.goalIds || []), created.id])] }, undefined, actor);
      return created;
    });
  }
  create(endpoint: string, fields: WorkItemFields, source: WorkPlanVersion['source'] = 'user', split?: WorkSplitSource, sceneId?: string, creationId?: string, legacyStage = false, goalId?: string, requestedPhase?: unknown, chatSource?: WorkChatSource) {
    return this.update(endpoint, data => createWorkItem(data, fields, source, split, sceneId, creationId, legacyStage, goalId, requestedPhase, chatSource));
  }
}

export function createWorkItem(data: WorkData, fields: WorkItemFields, source: WorkPlanVersion['source'], split?: WorkSplitSource,
  sceneId?: string, creationId?: string, legacyStage = false, goalId?: string, requestedPhase?: unknown, chatSource?: WorkChatSource) {
  const id = 'work_' + (creationId || randomUUID());
  if (creationId && data.itemCreationIds?.includes(creationId)) {
    if (!data.items.some(item => item.id === id)) throw new AgentError('原任务已删除，草稿仍可新建。', 410);
    throw new AgentError('此提交已处理，请查证原任务。', 409);
  }
  if (goalId && !data.goals?.some(goal => goal.id === goalId && !goal.archived)) throw new AgentError('请选择可用的目标。', 404);
  const parent = fields.parentId ? data.items.find(item => item.id === fields.parentId && !item.archived) : undefined;
  if (fields.parentId && (!parent || fields.projectId && fields.projectId !== parent.projectId)) throw new AgentError('请选择可用的父任务。', 400);
  if (parent) {
    fields.projectId = parent.projectId;
    freezeChildRule(parent, data.items);
  }
  const now = Date.now();
  const excerpt = linkWorkSplit(data, split, id);
  if (excerpt) fields = { ...fields, confirmedExcerpt: excerpt };
  const lifecycle = workLifecycle(fields);
  const settings = workTaskSettings(data);
  if (requestedPhase !== undefined && (typeof requestedPhase !== 'string' ||
      requestedPhase !== '' && !settings.phases.some(row => row.id === requestedPhase)))
    throw new AgentError('所选看板阶段已不可用，请更改预填项。', 409);
  const phaseId = lifecycle !== 'open' ? '' : typeof requestedPhase === 'string' ? requestedPhase : legacyStage && fields.stage !== 'done' && fields.stage !== 'cancelled'
    ? workLegacyPhase(data, fields.stage) : workTaskSettings(data).defaultPhaseId;
  const item: WorkItem = { ...fields, lifecycle, phaseId, labelIds: resolveWorkLabels(data, fields.labels), ...(goalId && { goalIds: [goalId] }), ...(sceneId && { sourceSceneId: sceneId }), id, createdAt: now, updatedAt: now, runIds: [], artifacts: [], notes: [],
    planHistory: [workPlanVersion(fields, 1, now, source)] };
  rememberWorkChatSource(item, chatSource);
  data.items.push(item);
  if (creationId) (data.itemCreationIds ??= []).push(creationId);
  return item;
}
