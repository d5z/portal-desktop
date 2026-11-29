import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { workCriterionResults, workLatestDelivery, workOwnerKinds, workPriorities, workSources, workVerdictResults, workWaitingKinds, type WorkCriterion, type WorkDecision, type WorkDecisionOption, type WorkDelivery, type WorkDeliveryFile, type WorkEvent, type WorkEventActor, type WorkGoal, type WorkGoalFields, type WorkGoalRevision, type WorkItem, type WorkItemFields, type WorkModelSelection, type WorkOwner, type WorkPlanVersion, type WorkResult, type WorkSource, type WorkVerdict, type WorkWaiting } from '../../shared/work';
import { AgentError } from '../agent-bridge/types';

export interface PendingWorkResult {
  taskId: string;
  sceneId: string;
  expectedTurn?: string;
  requestId?: string;
  message: string;
  submittedAt: number;
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
}
export interface WorkData {
  goals?: WorkGoal[];
  items: WorkItem[];
  results: WorkResult[];
  pending: PendingWorkResult[];
  nativeSessionIds?: string[];
  removedItemRunIds?: string[];
  hiddenProjectSessionIds?: string[];
  since: number;
  events?: WorkEvent[];
  decisions?: WorkDecision[];
  verdicts?: WorkVerdict[];
  eventSeq?: number;
}

/** Task endpoints answer `{ ok: false, error: { code, message } }`. The codes are the stable ones of the design's error contract. */
export class WorkError extends AgentError {
  constructor(readonly code: 'invalid_argument' | 'not_found' | 'already_exists' | 'version_conflict' | 'missing_evidence_source' | 'forbidden_boundary' | 'unspecified', message: string, status = 400) {
    super(message, status, JSON.stringify({ ok: false, error: { code, message } }));
  }
}

function requiredText(value: unknown, field: string, why: string, max = 2000) {
  if (typeof value !== 'string' || !value.trim()) throw new WorkError('invalid_argument', `缺少 ${field}：${why}`);
  if (value.length > max) throw new WorkError('invalid_argument', `${field} 不能超过 ${max} 个字符。`);
  return value.trim();
}

function optionalText(value: unknown, field: string, max = 2000) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > max) throw new WorkError('invalid_argument', `${field} 必须是不超过 ${max} 个字符的文本。`);
  return value.trim() || undefined;
}

function oneOf<T extends string>(value: unknown, field: string, values: Record<T, string>) {
  if (typeof value !== 'string' || !Object.hasOwn(values, value)) throw new WorkError('invalid_argument', `${field} 无效：只能是 ${Object.keys(values).join(' / ')}。`);
  return value as T;
}

function requiredSource(value: unknown) {
  if (value === undefined || value === null || value === '')
    throw new WorkError('missing_evidence_source', `缺少 source：必须写明这次变化的来源（${Object.keys(workSources).join(' / ')}）。`);
  return oneOf(value, 'source', workSources);
}

function workItem(data: WorkData, id: string) {
  const item = data.items.find(row => row.id === id);
  if (!item) throw new WorkError('not_found', `任务不存在：${id}`, 404);
  return item;
}

/** The source of a change whose request states none: a person acting confirms it, a Being acting reports it. */
export function workActorSource(actor: WorkEventActor): WorkSource {
  return actor.kind === 'human' ? 'human_confirmed' : actor.kind === 'being' ? 'self_report' : 'external_receipt';
}

export function workActorName(actor: WorkEventActor) {
  return actor.display || actor.id || actor.kind;
}

/** The next delivery version, counting runs and deliveries registered outside them. */
export function nextWorkDeliveryVersion(item: Pick<WorkItem, 'executions' | 'deliveries' | 'latestDelivery'>) {
  return Math.max(0, item.latestDelivery?.version || 0, ...(item.executions || []).map(run => run.deliveryVersion || 0),
    ...(item.deliveries || []).map(delivery => delivery.version)) + 1;
}

export type WorkEventInput = Omit<WorkEvent, 'seq' | 'id' | 'at' | 'readAt' | 'beingReadAt'> & { id?: string };

/** The Being chat that last touched an item, or that launched it. Reports about the item go there. */
export function workScene(data: WorkData, workId?: string) {
  if (!workId) return;
  return data.events?.filter(event => event.workId === workId && event.actor.sceneId).at(-1)?.actor.sceneId
    || data.items.find(row => row.id === workId)?.launches?.at(-1)?.sceneId;
}

/** An event is saved in the same write as the change it describes. A repeated ID returns the saved event. */
export function recordWorkEvent(data: WorkData, input: WorkEventInput): WorkEvent {
  const events = data.events ??= [];
  const { id = randomUUID(), ...fields } = input;
  const saved = events.find(row => row.id === id);
  if (saved) return saved;
  const event: WorkEvent = { seq: data.eventSeq = (data.eventSeq || 0) + 1, id, at: Date.now(), ...fields };
  events.push(event);
  // A note changes no state, so it does not replace the item's last source.
  const item = event.type === 'note_added' ? undefined : data.items.find(row => row.id === event.workId);
  if (item) item.lastSource = event.source;
  return event;
}

function clearWaiting(data: WorkData, item: WorkItem, actor: WorkEventActor, detail: string) {
  if (!item.waiting) return;
  recordWorkEvent(data, { type: 'waiting_cleared', workId: item.id, actor, source: workActorSource(actor),
    title: `结束等待：${workWaitingKinds[item.waiting.kind]}${item.waiting.on ? `（${item.waiting.on}）` : ''}`, detail });
  delete item.waiting;
}

/**
 * Why an item cannot be completed, or nothing when it can. Completing is the one way an item becomes done, and only a
 * person confirming it gets through: a Being or an executor can ask for the check, never close the item.
 */
export function workCompletionGate(item: WorkItem, verdicts: readonly WorkVerdict[] | undefined, by: WorkEventActor, source: WorkSource) {
  const delivery = workLatestDelivery(item);
  const results = workCriterionResults(item, verdicts);
  const name = (rows: typeof results) => rows.map(row => `第 ${row.number} 条「${row.criterion.text}」`).join('、');
  const pending = results.filter(row => row.result === 'pending');
  const returned = results.filter(row => row.result === 'return');
  const open = [
    pending.length && (delivery ? `第 ${delivery.version} 版成果还有 ${pending.length} 条检查没有判定：${name(pending)}。` : `还没有成果，${pending.length} 条检查都还没有判定：${name(pending)}。`),
    returned.length && `${name(returned)}被退回，退回之后还没有新成果。`,
  ].filter(Boolean).join('');
  if (by.kind !== 'human' || source !== 'human_confirmed') return { code: 'forbidden_boundary', message: `${open}完成需要人确认。`, status: 403 } as const;
  // A person can close an item that never had a delivery to check. With a delivery, every criterion is judged first.
  if (open && delivery) return { code: 'unspecified', message: `${open}请先把每条检查判完，被退回的等新成果通过后，再确认完成。`, status: 409 } as const;
}

/** What a closed item answers to anything that would change how it ended. */
export function closedMessage(closed: NonNullable<WorkItem['closed']>) {
  return closed.outcome === 'done' ? '这个任务已经完成。' : '这个任务已经取消。';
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

/** Acceptance text as one check per line: blank lines go, and so does a leading `-`, `*` or list number (`1.`, `2)`, `3、`, `(4)`). */
function acceptanceLines(value: string | string[]) {
  return (Array.isArray(value) ? value : [value]).flatMap(text => text.split(/\r?\n/))
    .map(line => line.replace(/^\s*(?:[-*•]|[（(]\d{1,3}[)）]|\d{1,3}[.)、．](?!\d))\s*/, '').trim()).filter(Boolean);
}

export function workItemFields(input: unknown): WorkItemFields {
  const body = input as (Partial<Omit<WorkItemFields, 'acceptanceCriteria'>> & { acceptanceCriteria?: string | string[]; stage?: unknown }) | null;
  // An item has no stage to set. Saying so beats dropping the field: a caller that sent `stage: "done"` must not read the answer as a completion.
  if (body?.stage !== undefined) throw new AgentError('任务没有可以直接设置的阶段（stage）。状态由发生过的事推出来：认领、交接、等待、判定各有自己的命令；完成由人确认，取消由人操作。', 400);
  if (!body || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200 ||
      typeof body.description !== 'string' || Buffer.byteLength(body.description) > 15000 ||
      typeof body.projectId !== 'string' || typeof body.executor !== 'string' ||
      typeof body.priority !== 'string' || !Object.hasOwn(workPriorities, body.priority) ||
      !Array.isArray(body.labels) || body.labels.length > 20 || !body.labels.every(label => typeof label === 'string' && label.length <= 40) ||
      typeof body.dueDate !== 'string' || (body.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ||
        !Number.isFinite(Date.parse(body.dueDate)) || new Date(body.dueDate).toISOString().slice(0, 10) !== body.dueDate)) ||
      typeof body.parentId !== 'string') throw new AgentError('请检查工作标题、描述和属性。', 400);
  if ((body.goal !== undefined && (typeof body.goal !== 'string' || Buffer.byteLength(body.goal) > 2000)) ||
      (body.specification !== undefined && (typeof body.specification !== 'string' || Buffer.byteLength(body.specification) > 5000)) ||
      (body.acceptanceCriteria !== undefined && typeof body.acceptanceCriteria !== 'string' &&
        (!Array.isArray(body.acceptanceCriteria) || !body.acceptanceCriteria.every(value => typeof value === 'string'))))
    throw new AgentError('请检查目标、规格和验收标准。', 400);
  const acceptanceCriteria = body.acceptanceCriteria === undefined ? undefined : acceptanceLines(body.acceptanceCriteria);
  if (acceptanceCriteria && (acceptanceCriteria.length > 20 || acceptanceCriteria.some(value => Buffer.byteLength(value) > 400)))
    throw new AgentError('验收标准最多 20 条，每条不超过 400 字节。', 400);
  if (body.workdirPolicy !== undefined && !['project', 'isolated', 'none'].includes(body.workdirPolicy))
    throw new AgentError('workdirPolicy 只能是 project、isolated 或 none。', 400);
  return { title: body.title.trim(), description: body.description.trim(), projectId: body.projectId, executor: body.executor,
    ...(body.workdirPolicy === undefined ? {} : { workdirPolicy: body.workdirPolicy }),
    ...(body.goal === undefined ? {} : { goal: body.goal.trim() }),
    ...(body.specification === undefined ? {} : { specification: body.specification.trim() }),
    ...(acceptanceCriteria === undefined ? {} : { acceptanceCriteria }),
    ...(body.modelSelection === undefined ? {} : { modelSelection: workModelSelection(body.modelSelection, body.executor) }),
    priority: body.priority, labels: [...new Set(body.labels.map(label => label.trim()).filter(Boolean))],
    dueDate: body.dueDate, parentId: body.parentId };
}

export function workPlanVersion(fields: WorkItemFields, version: number, at: number, source: WorkPlanVersion['source']): WorkPlanVersion {
  return { version, at, source, title: fields.title, description: fields.description,
    goal: fields.goal || '', specification: fields.specification || '', acceptanceCriteria: fields.acceptanceCriteria || [] };
}

export class WorkItems {
  private loads = new Map<string, Promise<WorkData>>();
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  private file(endpoint: string) {
    return path.join(this.directory, createHash('sha256').update(endpoint).digest('hex') + '.json');
  }
  read(endpoint: string) {
    let data = this.loads.get(endpoint);
    if (!data) {
      data = readFile(this.file(endpoint), 'utf8').then(text => JSON.parse(text) as WorkData, error => {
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
      // Files saved before events, decisions and verdicts existed gain them on their first write.
      data.events ??= [];
      data.decisions ??= [];
      data.verdicts ??= [];
      data.eventSeq ??= 0;
      const value = change(data);
      await mkdir(this.directory, { recursive: true });
      const file = this.file(endpoint);
      await writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
      await rename(file + '.tmp', file);
      this.loads.set(endpoint, Promise.resolve(data));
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
  saveGoal(endpoint: string, id: string | undefined, input: unknown) {
    const fields = input as Partial<WorkGoalFields> & { expectedVersion?: number } | null;
    if (!fields || typeof fields.title !== 'string' || !fields.title.trim() || fields.title.length > 200 ||
        typeof fields.outcome !== 'string' || Buffer.byteLength(fields.outcome) > 2500 ||
        !Array.isArray(fields.acceptanceCriteria) || fields.acceptanceCriteria.length > 12 ||
        !fields.acceptanceCriteria.every(value => typeof value === 'string' && Buffer.byteLength(value) <= 400) ||
        (fields.status !== 'active' && fields.status !== 'done'))
      throw new AgentError('请检查目标标题、预期结果和验收条件。', 400);
    const criteria = { title: fields.title.trim(), outcome: fields.outcome.trim(), acceptanceCriteria: fields.acceptanceCriteria.map(value => value.trim()).filter(Boolean) };
    const status = fields.status;
    return this.update(endpoint, data => {
      const goals = data.goals ??= [];
      const goal = goals.find(row => row.id === id);
      const at = Date.now();
      if (id) {
        if (!goal) throw new AgentError('目标不存在。', 404);
        if (fields.expectedVersion !== undefined && fields.expectedVersion !== goal.version) throw new AgentError('目标已更新，请重新打开目标再编辑。', 409);
        if (goal.title !== criteria.title || goal.outcome !== criteria.outcome || JSON.stringify(goal.acceptanceCriteria) !== JSON.stringify(criteria.acceptanceCriteria))
          goal.history.push({ ...criteria, version: ++goal.version, at });
        Object.assign(goal, criteria, { status, updatedAt: at });
        return goal;
      }
      const created = { ...criteria, status, id: 'goal_' + randomUUID(), version: 1,
        createdAt: at, updatedAt: at, history: [{ ...criteria, version: 1, at }] };
      goals.push(created);
      return created;
    });
  }
  create(endpoint: string, fields: WorkItemFields, source: WorkPlanVersion['source'] = 'user') {
    return this.update(endpoint, data => {
      if (fields.parentId && !data.items.some(item => item.id === fields.parentId && item.projectId === fields.projectId))
        throw new AgentError('请选择同项目中的父任务。', 400);
      const now = Date.now();
      const actor: WorkEventActor = { kind: source === 'being' ? 'being' : 'human' };
      // Acceptance text alone gives nothing to judge, so each line also becomes a check the result has to pass.
      const criteria = fields.acceptanceCriteria?.map((text): WorkCriterion => ({ id: 'crit_' + randomUUID(), text, addedAt: now, addedBy: workActorName(actor) }));
      const item: WorkItem = { ...fields, id: 'work_' + randomUUID(), createdAt: now, updatedAt: now, runIds: [], artifacts: [], notes: [],
        planHistory: [workPlanVersion(fields, 1, now, source)], ...(criteria?.length ? { criteria } : {}) };
      data.items.push(item);
      recordWorkEvent(data, { type: 'work_created', workId: item.id, actor, source: workActorSource(actor), title: `任务创建：${item.title}`,
        detail: criteria?.length ? `带 ${criteria.length} 条检查项：${criteria.map(row => row.text).join('；')}` : undefined });
      return item;
    });
  }
  appendEvent(endpoint: string, input: WorkEventInput) {
    return this.update(endpoint, data => recordWorkEvent(data, input));
  }
  /** Events after `since`, oldest first. `latest` is the endpoint's newest seq, whatever the filter. */
  async events(endpoint: string, { since = 0, limit = 100, workId }: { since?: number; limit?: number; workId?: string } = {}) {
    const data = await this.read(endpoint);
    const events = (data.events || []).filter(event => event.seq > since && (!workId || event.workId === workId));
    return { events: events.slice(0, limit), latest: data.eventSeq || 0, hasMore: events.length > limit };
  }
  /** A person's read sets `readAt`, a Being's sets `beingReadAt`, so the page can show that the Being has seen an event. */
  async markEventsRead(endpoint: string, ids: string[], reader: 'human' | 'being' = 'human') {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(id => typeof id === 'string'))
      throw new WorkError('invalid_argument', '缺少 ids：请传入要标记已读的动态 ID 数组（1 到 500 个）。');
    return this.update(endpoint, data => {
      const events = (data.events || []).filter(event => ids.includes(event.id));
      const missing = ids.filter(id => !events.some(event => event.id === id));
      if (missing.length) throw new WorkError('not_found', `动态不存在：${missing.join('、')}`, 404);
      const now = Date.now();
      for (const event of events) event[reader === 'being' ? 'beingReadAt' : 'readAt'] ??= now;
      return events;
    });
  }
  /** The Being acknowledges everything up to a seq it has read. */
  async acknowledgeEvents(endpoint: string, upTo: number) {
    if (!Number.isSafeInteger(upTo) || upTo < 1) throw new WorkError('invalid_argument', 'upTo 必须是读到的最后一条动态的 seq（正整数）。');
    return this.update(endpoint, data => {
      const latest = data.eventSeq || 0;
      if (upTo > latest) throw new WorkError('invalid_argument', `upTo 是 ${upTo}，但最新一条动态的 seq 是 ${latest}。只能确认已经存在的动态。`);
      const now = Date.now();
      // Only the ones not read before are marked and returned, so a repeated ack changes nothing.
      const events = (data.events || []).filter(event => event.seq <= upTo && !event.beingReadAt);
      for (const event of events) event.beingReadAt = now;
      return events;
    });
  }
  /** Open decisions first, then deferred, then decided; newest first within each. */
  async decisions(endpoint: string, workId?: string) {
    const order = { open: 0, deferred: 1, decided: 2 };
    return ((await this.read(endpoint)).decisions || []).filter(row => !workId || row.workId === workId)
      .sort((a, b) => order[a.status] - order[b.status] || b.createdAt - a.createdAt);
  }
  async addDecision(endpoint: string, input: { workId?: string; question: string; options: Partial<WorkDecisionOption>[]; recommendation?: string; rule?: string; actor: WorkEventActor }) {
    const question = requiredText(input.question, 'question', '请写明要决定的问题。', 500);
    if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 10)
      throw new WorkError('invalid_argument', 'options 至少要有 2 个选项（最多 10 个）：只有一条路就不需要决定。');
    const options = input.options.map((option, index) => ({
      id: optionalText(option?.id, `options[${index}].id`, 80) || 'opt_' + randomUUID(),
      label: requiredText(option?.label, `options[${index}].label`, '每个选项都要有名字。', 200),
      consequence: requiredText(option?.consequence, `options[${index}].consequence`, '每个选项都要写明选了它的后果。', 1000),
    }));
    if (new Set(options.map(option => option.id)).size !== options.length) throw new WorkError('invalid_argument', 'options 里的 id 不能重复。');
    const workId = optionalText(input.workId, 'workId', 80);
    const recommendation = optionalText(input.recommendation, 'recommendation');
    const rule = optionalText(input.rule, 'rule', 1000);
    return this.update(endpoint, data => {
      if (workId) workItem(data, workId);
      const decision: WorkDecision = { id: 'decision_' + randomUUID(), workId, question, options, recommendation, status: 'open', rule,
        createdAt: Date.now(), createdBy: workActorName(input.actor), sceneId: input.actor.sceneId };
      data.decisions!.push(decision);
      recordWorkEvent(data, { type: 'decision_opened', workId, actor: input.actor, source: workActorSource(input.actor),
        cause: { kind: 'decision', ref: decision.id }, title: `待你决定：${question}`, detail: recommendation && `建议：${recommendation}` });
      return decision;
    });
  }
  async decide(endpoint: string, id: string, input: { choice: string; decidedBy: string; note?: string; actor: WorkEventActor }) {
    const decidedBy = requiredText(input.decidedBy, 'decidedBy', '请写明是谁做的决定。', 200);
    const note = optionalText(input.note, 'note');
    return this.update(endpoint, data => {
      const decision = data.decisions!.find(row => row.id === id);
      if (!decision) throw new WorkError('not_found', `决定不存在：${id}`, 404);
      if (decision.status === 'decided')
        throw new WorkError('already_exists', `这个决定已经由 ${decision.decidedBy} 定了：${decision.options.find(row => row.id === decision.choice)?.label}`, 409);
      const option = decision.options.find(row => row.id === input.choice);
      if (!option) throw new WorkError('invalid_argument',
        `choice 不在选项里${typeof input.choice === 'string' ? `：${input.choice}` : ''}。可选：${decision.options.map(row => `${row.id}（${row.label}）`).join('、')}`);
      Object.assign(decision, { status: 'decided', choice: option.id, decidedBy, decidedAt: Date.now(), deferReason: undefined, reviewAt: undefined });
      recordWorkEvent(data, { type: 'decision_made', workId: decision.workId, actor: { ...input.actor, display: decidedBy }, source: workActorSource(input.actor),
        cause: { kind: 'decision', ref: decision.id }, title: `决定已下：${decision.question} → ${option.label}`, detail: note,
        // A person's answer is what the Being was waiting for.
        wake: input.actor.kind === 'human' ? { class: 'needs_you', sceneId: decision.sceneId || workScene(data, decision.workId) } : undefined });
      return decision;
    });
  }
  async deferDecision(endpoint: string, id: string, input: { reason: string; reviewAt: number; actor: WorkEventActor }) {
    const reason = requiredText(input.reason, 'reason', '暂缓必须写明原因。', 1000);
    if (typeof input.reviewAt !== 'number' || !Number.isFinite(input.reviewAt))
      throw new WorkError('invalid_argument', '缺少 reviewAt：暂缓必须写明什么时候再看（毫秒时间戳）。');
    if (input.reviewAt <= Date.now()) throw new WorkError('invalid_argument', 'reviewAt 必须是将来的时间。');
    return this.update(endpoint, data => {
      const decision = data.decisions!.find(row => row.id === id);
      if (!decision) throw new WorkError('not_found', `决定不存在：${id}`, 404);
      if (decision.status === 'decided') throw new WorkError('already_exists', `这个决定已经由 ${decision.decidedBy} 定了，不能再暂缓。`, 409);
      Object.assign(decision, { status: 'deferred', deferReason: reason, reviewAt: input.reviewAt });
      recordWorkEvent(data, { type: 'decision_deferred', workId: decision.workId, actor: input.actor, source: workActorSource(input.actor),
        cause: { kind: 'decision', ref: decision.id }, title: `决定暂缓：${decision.question}`, detail: reason });
      return decision;
    });
  }
  async setOwner(endpoint: string, itemId: string, input: Pick<WorkOwner, 'kind' | 'id' | 'display'> & { reason: string; actor: WorkEventActor }) {
    const kind = oneOf(input.kind, 'kind', workOwnerKinds);
    const reason = requiredText(input.reason, 'reason', '换负责人必须写明理由。', 1000);
    const id = optionalText(input.id, 'id', 200);
    const display = optionalText(input.display, 'display', 100);
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const owner: WorkOwner = { kind, id, display, since: Date.now(), reason };
      item.owner = owner;
      (item.ownerHistory ??= []).push({ ...owner });
      item.updatedAt = owner.since;
      recordWorkEvent(data, { type: 'owner_changed', workId: item.id, actor: input.actor, source: workActorSource(input.actor),
        title: `负责人改为 ${display || id || workOwnerKinds[kind]}`, detail: reason });
      return item;
    });
  }
  /** Pass null to stop waiting; `reason` then states what ended the wait. */
  async setWaiting(endpoint: string, itemId: string, waiting: Pick<WorkWaiting, 'kind' | 'on' | 'detail'> | null, { actor, reason }: { actor: WorkEventActor; reason?: string }) {
    if (waiting === null) {
      const proof = requiredText(reason, 'detail', '结束等待必须写清凭据，例如收到了什么回执、谁做了什么决定。', 1000);
      return this.update(endpoint, data => {
        const item = workItem(data, itemId);
        if (!item.waiting) throw new WorkError('unspecified', '这个任务现在不在等待中，没有可结束的等待。', 409);
        clearWaiting(data, item, actor, proof);
        item.updatedAt = Date.now();
        return item;
      });
    }
    const kind = oneOf(waiting?.kind, 'kind', workWaitingKinds);
    const on = optionalText(waiting.on, 'on', 200);
    const detail = optionalText(waiting.detail, 'detail', 1000);
    if (!on && !detail) throw new WorkError('invalid_argument', '缺少 on 或 detail：进入等待必须写清在等谁、等什么。');
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      item.waiting = { kind, on, detail, since: Date.now() };
      item.updatedAt = item.waiting.since;
      recordWorkEvent(data, { type: 'waiting_set', workId: item.id, actor, source: workActorSource(actor),
        title: `进入等待：${workWaitingKinds[kind]}${on ? `（${on}）` : ''}`, detail: detail || reason });
      return item;
    });
  }
  /** Criteria are only ever added. A changed requirement is a new criterion. */
  async addCriterion(endpoint: string, itemId: string, text: string, by: WorkEventActor) {
    const value = requiredText(text, 'text', '请写明这条检查项要验什么。', 400);
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const criterion: WorkCriterion = { id: 'crit_' + randomUUID(), text: value, addedAt: Date.now(), addedBy: workActorName(by) };
      (item.criteria ??= []).push(criterion);
      item.updatedAt = criterion.addedAt;
      recordWorkEvent(data, { type: 'work_updated', workId: item.id, actor: by, source: workActorSource(by), title: `新增检查项：${value}` });
      return criterion;
    });
  }
  /** A verdict judges one criterion on the latest delivery. Judging the same pair again adds a verdict and keeps the earlier ones. */
  async addVerdict(endpoint: string, itemId: string, input: Pick<WorkVerdict, 'criterionId' | 'result' | 'evidence' | 'judgedBy' | 'source'> & { deliveryVersion?: number; actor: WorkEventActor }) {
    const criterionId = requiredText(input.criterionId, 'criterionId', '请指明判的是哪条检查项。', 80);
    const result = oneOf(input.result, 'result', workVerdictResults);
    const evidence = requiredText(input.evidence, 'evidence', '判定必须写明证据：看到什么、跑了什么、在哪一行。', 4000);
    const source = requiredSource(input.source);
    const judgedBy = requiredText(input.judgedBy, 'judgedBy', '请写明是谁判的。', 200);
    if (input.deliveryVersion !== undefined && !Number.isInteger(input.deliveryVersion))
      throw new WorkError('invalid_argument', 'deliveryVersion 必须是成果的版本号（整数）。');
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const criterion = item.criteria?.find(row => row.id === criterionId);
      if (!criterion) throw new WorkError('not_found', `检查项不属于这个任务：${criterionId}`, 404);
      const delivery = workLatestDelivery(item);
      if (!delivery) throw new WorkError('version_conflict', '这个任务还没有交出成果，不能记录判定。', 409);
      if (input.deliveryVersion !== undefined && input.deliveryVersion !== delivery.version)
        throw new WorkError('version_conflict', `判定针对的是第 ${input.deliveryVersion} 版成果，当前最新是第 ${delivery.version} 版。请看过最新一版再判。`, 409);
      const verdict: WorkVerdict = { id: 'verdict_' + randomUUID(), criterionId, deliveryVersion: delivery.version, result, evidence, judgedAt: Date.now(), judgedBy, source };
      data.verdicts!.push(verdict);
      item.updatedAt = verdict.judgedAt;
      recordWorkEvent(data, { type: 'verdict_recorded', workId: item.id, runId: delivery.runId, deliveryVersion: delivery.version, actor: input.actor, source,
        cause: { kind: 'delivery', ref: delivery.resultId }, title: `检查${workVerdictResults[result]}：${criterion.text}`, detail: evidence,
        // A check a person returned means work for the Being's side.
        wake: result === 'return' && input.actor.kind === 'human' ? { class: 'needs_you', sceneId: workScene(data, item.id) } : undefined });
      return verdict;
    });
  }
  /**
   * Records a delivery made outside a run, e.g. a fix finished in another editor while the last run failed.
   * It gets the next version and does not pretend to be an executor's result: the event and the record name the registrant.
   */
  async registerDelivery(endpoint: string, itemId: string, input: { summary: string; files: WorkDeliveryFile[]; actor: WorkEventActor }) {
    const summary = requiredText(input.summary, 'summary', '请写明这次交付做了什么、在哪里改的。', 4000);
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const at = Date.now();
      const source = input.actor.kind === 'human' ? 'human_confirmed' as const : 'self_report' as const;
      const delivery: WorkDelivery = { id: 'delivery_' + randomUUID(), version: nextWorkDeliveryVersion(item), at, summary,
        files: input.files, source, registeredBy: workActorName(input.actor) };
      (item.deliveries ??= []).push(delivery);
      item.latestDelivery = { version: delivery.version, deliveryId: delivery.id, at, files: delivery.files, source, registeredBy: delivery.registeredBy };
      item.updatedAt = at;
      recordWorkEvent(data, { type: 'delivery_ready', workId: item.id, actor: input.actor, source, deliveryVersion: delivery.version,
        cause: { kind: 'delivery', ref: delivery.id },
        title: `成果就绪：第 ${delivery.version} 版（${source === 'human_confirmed' ? '人确认' : 'Being 自报'}）${delivery.files.length ? `，${delivery.files.length} 个文件` : ''}`,
        detail: summary, wake: input.actor.kind === 'human' ? { class: 'delivery_ready', sceneId: workScene(data, item.id) } : undefined });
      return delivery;
    });
  }
  /**
   * A person confirms the item is done. This and `cancelWork` are the only two writers of `closed`.
   * `guard` runs inside the write and throws to refuse closing, e.g. while a run is still in flight.
   */
  async completeWork(endpoint: string, itemId: string, input: { source: WorkSource; by: WorkEventActor; note?: string }, guard?: (item: WorkItem, data: WorkData) => void) {
    const source = requiredSource(input.source);
    const note = optionalText(input.note, 'note');
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      if (item.closed) throw new WorkError('already_exists', closedMessage(item.closed), 409);
      guard?.(item, data);
      const refusal = workCompletionGate(item, data.verdicts, input.by, source);
      if (refusal) throw new WorkError(refusal.code, refusal.message, refusal.status);
      clearWaiting(data, item, input.by, '任务完成，等待随之结束。');
      item.updatedAt = Date.now();
      item.closed = { outcome: 'done', at: item.updatedAt, by: input.by, reason: note };
      item.acceptedDeliveryVersion = workLatestDelivery(item)?.version;
      recordWorkEvent(data, { type: 'work_completed', workId: item.id, deliveryVersion: item.acceptedDeliveryVersion, actor: input.by, source,
        title: `任务完成：${item.title}`, detail: note });
      return item;
    });
  }
  /** A person cancels the item. A cancelled run does not come here: it ends the run, not the item. */
  async cancelWork(endpoint: string, itemId: string, input: { reason: string; by: WorkEventActor }) {
    const reason = requiredText(input.reason, 'reason', '取消任务必须写明原因。', 1000);
    if (input.by.kind !== 'human') throw new WorkError('forbidden_boundary', '取消任务要由人来做。你可以用 @work wait 把它标成等你决定，写明为什么建议取消。', 403);
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      if (item.closed) throw new WorkError('already_exists', closedMessage(item.closed), 409);
      clearWaiting(data, item, input.by, '任务取消，等待随之结束。');
      item.updatedAt = Date.now();
      item.closed = { outcome: 'cancelled', at: item.updatedAt, by: input.by, reason };
      recordWorkEvent(data, { type: 'work_cancelled', workId: item.id, actor: input.by, source: workActorSource(input.by), title: `任务取消：${item.title}`, detail: reason });
      return item;
    });
  }
}
