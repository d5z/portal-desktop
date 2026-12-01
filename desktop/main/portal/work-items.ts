import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { checkableEvidence, workCriterionResults, workEndOutcomes, workLatestDelivery, workOriginExcerpt, workOwnerKinds, workPriorities, workPutBackLeads, workSelfExecutor, workSelfRun, workSources, workStartedWith, workRuleCovers, workRulePlace, workTouchNames, workUnpassedResults, workUpdateWords, workVerdictResults, workWaitingKinds, workGoalNeedsConclusion, workGoalNeedsOwner, workHumanCause, workHumanChanges, type WorkGoalDraft, type WorkGoalOwnerDraft, type WorkHumanChange, type WorkAuthRule, type WorkTouchDeclaration, type WorkCriterion, type WorkDecision, type WorkDecisionOption, type WorkDelivery, type WorkDeliveryFile, type WorkEndOutcome, type WorkEvent, type WorkEventActor, type WorkGoal, type WorkOrigin, type WorkGoalRevision, type WorkItem, type WorkItemDraft, type WorkItemFields, type WorkModelSelection, type WorkOwner, type WorkPlanVersion, type WorkResult, type WorkSource, type WorkVerdict, type WorkWaitHandle, type WorkWaiting } from '../../shared/work';
import { taskAddChecks, taskChecksCap, taskCloseGoal, taskDispatchSelf } from '../../shared/work-task';
import type { WorkProject } from '../../shared/types';
import { AgentError, type ErrorNext } from '../agent-bridge/types';
import { gateDecisionDraft, gatePrompt } from './work-gate';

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
  /** Runs that were called lost, moved here from `pending`: no item waits for them, and a result that still comes in is collected as a late one. */
  lost?: PendingWorkResult[];
  nativeSessionIds?: string[];
  removedItemRunIds?: string[];
  hiddenProjectSessionIds?: string[];
  since: number;
  events?: WorkEvent[];
  decisions?: WorkDecision[];
  verdicts?: WorkVerdict[];
  eventSeq?: number;
  /** The authorization rules a person's answers made, oldest first. A revoked one stays, with when it was revoked. */
  authRules?: WorkAuthRule[];
}

/**
 * Task endpoints answer `{ ok: false, error: { code, message } }`. The codes are the stable ones of the design's error contract.
 * With `next`, the answer also says what to do about it: `next_action` and `retryable`, beside `error`.
 */
export class WorkError extends AgentError {
  constructor(readonly code: 'invalid_argument' | 'not_found' | 'already_exists' | 'version_conflict' | 'missing_evidence_source' | 'forbidden_boundary' | 'unspecified'
    /** A dispatch that did not start (D10): its words hit the keyword table and the Being declared nothing, or a person has to allow it first. */
    | 'threshold_unconfirmed' | 'threshold_ask'
    /** A dispatch that did not start because the client could not reach the executor, or the executor did not answer in time (S7d 2, 9). Sending it again later can work. */
    | 'executor_unreachable' | 'executor_no_reply', message: string, status = 400, next?: ErrorNext) {
    super(message, status, JSON.stringify({ ok: false, error: { code, message }, ...next }), undefined, next);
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

/** `at` is given by a writer that runs on a clock of its own (the scheduler); every other event is stamped when it is saved. */
export type WorkEventInput = Omit<WorkEvent, 'seq' | 'id' | 'at' | 'readAt' | 'beingReadAt'> & { id?: string; at?: number };

/** The Being chat that last touched an item, or that launched it. Reports about the item go there. */
export function workScene(data: WorkData, workId?: string) {
  if (!workId) return;
  return data.events?.filter(event => event.workId === workId && event.actor.sceneId).at(-1)?.actor.sceneId
    || data.items.find(row => row.id === workId)?.launches?.at(-1)?.sceneId;
}

/** The Being chat a goal was last worked in: the one that last touched a task under it. A goal no task is under has none. */
function goalScene(data: WorkData, goalId: string) {
  const under = new Set(data.items.filter(item => item.goalId === goalId).map(item => item.id));
  return data.events?.filter(event => event.workId && under.has(event.workId) && event.actor.sceneId).at(-1)?.actor.sceneId;
}

/**
 * What a person did to a task on the page, on the update that records it (SPEC-UX4 §1b). It wakes the Being only when
 * the task is the Being's after the change; `sceneId` is the chat the page was beside, for a task no chat has touched.
 */
function humanChange(data: WorkData, item: WorkItem, actor: WorkEventActor, what: WorkHumanChange, sceneId?: string) {
  if (actor.kind !== 'human') return {};
  return { cause: workHumanCause('task', item.id, what),
    ...(item.owner?.kind === 'being' ? { wake: { class: 'needs_you' as const, sceneId: workScene(data, item.id) || sceneId } } : {}) };
}

/** An event is saved in the same write as the change it describes. A repeated ID returns the saved event. */
export function recordWorkEvent(data: WorkData, input: WorkEventInput): WorkEvent {
  const events = data.events ??= [];
  const { id = randomUUID(), at = Date.now(), ...fields } = input;
  const saved = events.find(row => row.id === id);
  if (saved) return saved;
  const event: WorkEvent = { seq: data.eventSeq = (data.eventSeq || 0) + 1, id, at, ...fields };
  events.push(event);
  // A note changes no state, and neither does a turn the gate stopped, the message it sent or the scheduler handing an item over, so they do not replace the item's last source.
  const item = ['note_added', 'turn_blocked', 'gate_message_sent', 'schedule_next'].includes(event.type) ? undefined : data.items.find(row => row.id === event.workId);
  if (item) item.lastSource = event.source;
  return event;
}

export function clearWaiting(data: WorkData, item: WorkItem, actor: WorkEventActor, detail: string) {
  if (!item.waiting) return;
  const { kind, on, handle } = item.waiting;
  // A wait for a card that asks before a dispatch was a wait for a person's nod, and the update says that it is over in those words.
  const nod = handle?.kind === 'decision' && !!data.decisions?.find(row => row.id === handle.ref)?.threshold;
  recordWorkEvent(data, { type: 'waiting_cleared', workId: item.id, actor, source: workActorSource(actor),
    title: nod ? workUpdateWords.nodOver : workUpdateWords.waitingCleared(kind, on), detail });
  delete item.waiting;
}

/**
 * A run the Being did itself ends when the item is accounted for, closed, or given to someone else. `done` is a success;
 * anything else ends the run without calling it a failure. An item with no such run out is left as it is.
 *
 * `how` is where the Being said the item goes, when the run ends with its account (`endTurn`). It is kept with the run
 * and on the update, and the update says it: a stop to ask is 「停下来问你：…」 with the question, a stop to wait says
 * what for, and only work that was put down says 「放下了，没做完」 (S7c 2). Without `how` the run ended because the item
 * went to another owner or was cancelled: the work was put down.
 */
function endSelfRun(data: WorkData, item: WorkItem, at: number, how?: WorkEndOutcome, said?: Parameters<typeof workUpdateWords.selfRunEnded>[1]) {
  const run = item.activeRun;
  if (!run || !workSelfRun(run.taskId)) return;
  const done = how === 'done';
  (item.executions ??= []).push({ resultId: run.taskId, taskId: run.taskId, executor: workSelfExecutor, at, status: done ? 'done' : 'ended', ...(how && !done ? { endedAs: how } : {}) });
  // The system writes this: the Being said where the item goes, and that the run is over follows from it.
  recordWorkEvent(data, { type: 'run_finished', workId: item.id, runId: run.taskId, actor: { kind: 'system', id: workSelfExecutor }, source: 'external_receipt',
    ...(how ? { outcome: how } : {}), title: workUpdateWords.selfRunEnded(how, said) });
  item.settledRun = run;
  delete item.activeRun;
}

/**
 * 「这次可以」 lasts as long as the item it was said on is open and in hand. Once that item is ended as done, put back or
 * cancelled, the answer allows nothing: a task below asks again, and so does the item's own next dispatch, also after
 * the item is opened again. A rule a person made with 「这一类以后你自己定」 is not an answer of this kind and stays.
 */
function endGrants(data: WorkData, item: WorkItem, at: number, by: NonNullable<NonNullable<WorkDecision['threshold']>['endedBy']>) {
  for (const row of data.decisions!) if (row.workId === item.id && row.threshold && row.status === 'decided' && row.choice === 'once' && !row.threshold.endedAt)
    Object.assign(row.threshold, { endedAt: at, endedBy: by });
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
  const notRun = results.filter(row => row.result === 'not_run');
  const undeterminable = results.filter(row => row.result === 'undeterminable');
  const open = [
    pending.length && (delivery ? `第 ${delivery.version} 版成果还有 ${pending.length} 条检查没有判定：${name(pending)}。` : `还没有成果，${pending.length} 条检查都还没有判定：${name(pending)}。`),
    returned.length && `${name(returned)}被退回，退回之后还没有新成果。`,
    notRun.length && `${name(notRun)}没跑成，还没有重新检查。`,
    undeterminable.length && `${name(undeterminable)}判不了，还没有人下结论。`,
  ].filter(Boolean).join('');
  if (by.kind !== 'human' || source !== 'human_confirmed') return { code: 'forbidden_boundary', message: `${open}完成需要人确认。`, status: 403 } as const;
  // A person can close an item that never had a delivery to check. With a delivery, every criterion is judged first.
  if (open && delivery) return { code: 'unspecified', message: `${open}请先把每条检查判完，被退回的等新成果通过后，再确认完成。`, status: 409 } as const;
}

/**
 * Why an item cannot be ended as done, or the verdicts the completion rests on when it can. This is the gate of
 * `@work end` with `done`: the item has checks, every check has a pass on the latest delivery, and every pass can be
 * re-checked. A person's own judgement counts as it is. An executor's own report never counts, and any other pass
 * counts only with evidence that `checkableEvidence` accepts.
 */
export function workDoneGate(item: WorkItem, verdicts: readonly WorkVerdict[] | undefined):
  { code: 'forbidden_boundary' | 'missing_evidence_source'; message: string } | { verdictIds: string[] } {
  if (!item.criteria?.length)
    return { code: 'forbidden_boundary', message: `没有检查项，不能算做完。先用 ${taskAddChecks(item.id)} 写下怎么算做完，交出成果并逐条判定，再交代做完。` };
  const delivery = workLatestDelivery(item);
  const results = workCriterionResults(item, verdicts);
  const name = (row: typeof results[number]) => `第 ${row.number} 条「${row.criterion.text}」`;
  const unpassed = results.flatMap(row => row.result === 'pass' ? [] : [name(row) + (!row.verdict ? '还没有判定'
    : row.result === 'pending' ? '待看，还没有下结论' : workUnpassedResults[row.result as keyof typeof workUnpassedResults])]);
  if (unpassed.length) return { code: 'forbidden_boundary', message: `还不能算做完：${unpassed.join('；')}。${delivery
    ? `每条检查项对第 ${delivery.version} 版成果都要有「通过」的判定。` : '还没有成果：派给执行器的等它交回；自己做的用 @task verify 判第一条，带上 evidence（做了什么、在哪能看到），那句话登记成第 1 版成果。'}` };
  const weak = results.flatMap(row => {
    const { source, evidence } = row.verdict!;
    if (source === 'human_confirmed') return [];
    if (source === 'self_report') return [`${name(row)}的「通过」只有执行者自述`];
    return checkableEvidence(evidence) ? [] : [`${name(row)}的证据里没有可以复查的东西`];
  });
  if (weak.length) return { code: 'missing_evidence_source', message: `还不能算做完：${weak.join('；')}。用 @task verify 重新判定，证据里要有这三样之一：命令和它的退出码（写出 exit 或「退出码」）、文件路径和 sha256、回执编号（job / run / message id）。` };
  return { verdictIds: results.map(row => row.verdict!.id) };
}

/** A decision as it is asked: a question and at least two options, each with what choosing it leads to. */
function decisionDraft(input: { question?: unknown; options?: unknown; recommendation?: unknown; rule?: unknown }) {
  const question = requiredText(input.question, 'question', '请写明要决定的问题。', 500);
  if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 10)
    throw new WorkError('invalid_argument', 'options 至少要有 2 个选项（最多 10 个）：只有一条路就不需要决定。');
  const options = (input.options as Partial<WorkDecisionOption>[]).map((option, index) => ({
    id: optionalText(option?.id, `options[${index}].id`, 80) || 'opt_' + randomUUID(),
    label: requiredText(option?.label, `options[${index}].label`, '每个选项都要有名字。', 200),
    consequence: requiredText(option?.consequence, `options[${index}].consequence`, '每个选项都要写明选了它的后果。', 1000),
  }));
  if (new Set(options.map(option => option.id)).size !== options.length) throw new WorkError('invalid_argument', 'options 里的 id 不能重复。');
  return { question, options, recommendation: optionalText(input.recommendation, 'recommendation'), rule: optionalText(input.rule, 'rule', 1000) };
}

/**
 * The button a person started `itemId` with when that start withdrew `decision`, by the name it has on the page. It is
 * read from the update of the withdrawal, the way the page reads it.
 */
function startedWith(data: WorkData, decision: Pick<WorkDecision, 'id'>, itemId: string) {
  const events = data.events || [];
  const gone = events.find(event => event.type === 'decision_withdrawn' && event.cause?.ref === decision.id);
  return workStartedWith(events, { workId: itemId, seq: gone?.seq ?? Infinity });
}
/** What answering or deferring a withdrawn decision is refused with: it says why the question is gone. */
const withdrawnMessage = (data: WorkData, decision: WorkDecision) => decision.withdrawnBy === 'started'
  ? `这张决定卡已经作废：人自己点了「${startedWith(data, decision, decision.threshold?.itemId ?? decision.workId ?? '')}」，任务已经开工，这个问题不用再答。`
  : '这张决定卡已经作废：它所在的任务被放回了，问题随之撤回。';

/**
 * A person started `item` themselves and the executor has answered with a run. The question whether a dispatch of this
 * item may start (D10), still unanswered, is no longer a question: the card is withdrawn, the same way a card goes when
 * its item is put back, and an update says why. None of its options is taken: no choice, no rule, no 「这次可以」.
 */
export function withdrawThresholdOnStart(data: WorkData, item: WorkItem, actor: WorkEventActor) {
  for (const row of data.decisions || []) {
    if (row.threshold?.itemId !== item.id || (row.status !== 'open' && row.status !== 'deferred')) continue;
    Object.assign(row, { status: 'withdrawn', withdrawnBy: 'started', deferReason: undefined, reviewAt: undefined });
    // The execution the person's start led to is on the record by now. One before it makes the button 「再执行一轮」.
    const button = workStartedWith(data.events || [], { workId: item.id, seq: Infinity });
    recordWorkEvent(data, { type: 'decision_withdrawn', workId: item.id, actor, source: workActorSource(actor), cause: { kind: 'decision', ref: row.id },
      title: `决定作废：${row.question}`, detail: workUpdateWords.withdrawnByStart(button) });
    // Whoever waited for the card, the item itself or the top-level item above it, has nothing to wait for any more.
    for (const waiter of data.items) if (waiter.waiting?.handle?.kind === 'decision' && waiter.waiting.handle.ref === row.id)
      clearWaiting(data, waiter, actor, workUpdateWords.nodOverByStart(button));
  }
}

/** Saves a decision together with its `decision_opened` event. */
export function openDecision(data: WorkData, draft: ReturnType<typeof decisionDraft>, workId: string | undefined, actor: WorkEventActor, sceneId = actor.sceneId, threshold?: WorkDecision['threshold'], createdBy = workActorName(actor)) {
  const decision: WorkDecision = { id: 'decision_' + randomUUID(), workId, ...draft, status: 'open', createdAt: Date.now(), createdBy, sceneId, ...(threshold ? { threshold } : {}) };
  data.decisions!.push(decision);
  recordWorkEvent(data, { type: 'decision_opened', workId, actor, source: workActorSource(actor),
    cause: { kind: 'decision', ref: decision.id }, title: `待你决定：${draft.question}`, detail: draft.recommendation && `建议：${draft.recommendation}` });
  return decision;
}

/**
 * A delivery made outside a run gets the next version and does not pretend to be an executor's result: the record and
 * the event name who registered it. A person's is confirmed by the person; a Being's is its own report.
 */
function recordDelivery(data: WorkData, item: WorkItem, summary: string, files: WorkDeliveryFile[], actor: WorkEventActor) {
  const at = Date.now();
  const source = actor.kind === 'human' ? 'human_confirmed' as const : 'self_report' as const;
  const delivery: WorkDelivery = { id: 'delivery_' + randomUUID(), version: nextWorkDeliveryVersion(item), at, summary, files, source, registeredBy: workActorName(actor) };
  (item.deliveries ??= []).push(delivery);
  item.latestDelivery = { version: delivery.version, deliveryId: delivery.id, at, files: delivery.files, source, registeredBy: delivery.registeredBy };
  item.updatedAt = at;
  recordWorkEvent(data, { type: 'delivery_ready', workId: item.id, actor, source, deliveryVersion: delivery.version,
    cause: { kind: 'delivery', ref: delivery.id },
    title: `成果就绪：第 ${delivery.version} 版（${source === 'human_confirmed' ? '人确认' : 'Being 自报'}）${delivery.files.length ? `，${delivery.files.length} 个文件` : ''}`,
    detail: summary, wake: actor.kind === 'human' ? { class: 'delivery_ready', sceneId: workScene(data, item.id) } : undefined });
  return delivery;
}

/** A time the way a person reads it, in the machine's own zone. */
function clock(at: number) {
  const date = new Date(at), two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** What `@work end` takes. Which fields are needed depends on `outcome`. */
export interface WorkEndInput {
  outcome: unknown;
  /** Required for `putback`; with `done`, what was done. */
  reason?: unknown;
  /** With `putback` only, and only `'any'`: the owner gives the item up for whoever takes it. Without it the owner keeps the item. */
  handoff?: unknown;
  /** With `waiting`: what exactly is waited for, in words. */
  detail?: unknown;
  /**
   * `waiting` takes exactly one handle: one of the four below, or `external` (an executor outside Work).
   * `at` beside `external` is only the fallback time, not a second handle.
   */
  run_id?: unknown; decision_id?: unknown; at?: unknown; human_check?: unknown; external?: unknown;
  /** `ask` takes a decision: a question and at least two options. */
  question?: unknown; options?: unknown; recommendation?: unknown;
  actor: WorkEventActor;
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

/**
 * Rewrites the checks of a task to `texts`. A check whose text is unchanged keeps its id, so a verdict on it still
 * applies. A rewritten or added check gets a new id: a verdict on the old id does not move onto the new text.
 */
export function alignCriteria(previous: readonly WorkCriterion[] | undefined, texts: readonly string[], verdicts: readonly { criterionId: string }[], by: string, at: number) {
  const before = previous || [];
  const pool = [...before];
  const criteria = texts.map(text => {
    const index = pool.findIndex(row => row.text === text);
    if (index >= 0) return pool.splice(index, 1)[0];
    return { id: 'crit_' + randomUUID(), text, addedAt: at, addedBy: by };
  });
  const changed: { check: number; from: string | null; to: string | null; voided: boolean }[] = [];
  for (let i = 0; i < Math.max(before.length, criteria.length); i++) {
    const from = before[i]?.text ?? null;
    const to = criteria[i]?.text ?? null;
    if (from === to) continue;
    const dropped = !!before[i] && !criteria.some(row => row.id === before[i].id);
    changed.push({ check: i + 1, from, to, voided: dropped && verdicts.some(row => row.criterionId === before[i].id) });
  }
  return { criteria, changed };
}

/** `external` on `@task end` waiting: an executor Work does not run, named `codex:<id>` or `cursor:<id>`. */
export function readExternalHandle(value: unknown): { ref: string } | undefined {
  if (value === undefined || value === null) return undefined;
  const body = value as { kind?: unknown; ref?: unknown };
  if (!body || typeof body !== 'object' || Array.isArray(body) || body.kind !== 'external' || typeof body.ref !== 'string' || !body.ref.trim())
    throw new WorkError('invalid_argument', 'external 是 {"kind":"external","ref":"codex:<线程 id>"} 或 {"kind":"external","ref":"cursor:<任务 id>"}。');
  const ref = body.ref.trim();
  if (!/^[a-z][a-z0-9_-]*:\S+$/.test(ref))
    throw new WorkError('invalid_argument', `external.ref 要写成 执行器:编号，例如 codex:<线程 id>。收到的是 ${ref}。`);
  return { ref };
}

/** Acceptance text as one check per line: blank lines go, and so does a leading `-`, `*` or list number (`1.`, `2)`, `3、`, `(4)`). */
function acceptanceLines(value: string | string[]) {
  return (Array.isArray(value) ? value : [value]).flatMap(text => text.split(/\r?\n/))
    .map(line => line.replace(/^\s*(?:[-*•]|[（(]\d{1,3}[)）]|\d{1,3}[.)、．](?!\d))\s*/, '').trim()).filter(Boolean);
}

export function workItemFields(input: unknown): WorkItemDraft {
  const body = input as (Partial<Omit<WorkItemFields, 'acceptanceCriteria'>> & { acceptanceCriteria?: string | string[]; stage?: unknown }) | null;
  // An item has no stage to set. Saying so beats dropping the field: a caller that sent `stage: "done"` must not read the answer as a completion.
  if (body?.stage !== undefined) throw new AgentError('任务没有可以直接设置的阶段（stage）。状态由发生过的事推出来：认领、交接、等待、判定各有自己的命令；做完用 @task end 交代，取消由人操作。', 400);
  if (!body || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200 ||
      typeof body.description !== 'string' || Buffer.byteLength(body.description) > 15000 ||
      typeof body.projectId !== 'string' || (body.goalId !== undefined && typeof body.goalId !== 'string') || typeof body.executor !== 'string' ||
      typeof body.priority !== 'string' || !Object.hasOwn(workPriorities, body.priority) ||
      !Array.isArray(body.labels) || body.labels.length > 20 || !body.labels.every(label => typeof label === 'string' && label.length <= 40) ||
      typeof body.dueDate !== 'string' || (body.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ||
        !Number.isFinite(Date.parse(body.dueDate)) || new Date(body.dueDate).toISOString().slice(0, 10) !== body.dueDate)) ||
      typeof body.parentId !== 'string' ||
      (body.blockedBy !== undefined && (!Array.isArray(body.blockedBy) || !body.blockedBy.every(id => typeof id === 'string')))) throw new AgentError('请检查工作标题、描述和属性。', 400);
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
    ...(body.goalId === undefined ? {} : { goalId: body.goalId }),
    ...(body.workdirPolicy === undefined ? {} : { workdirPolicy: body.workdirPolicy }),
    ...(body.goal === undefined ? {} : { goal: body.goal.trim() }),
    ...(body.specification === undefined ? {} : { specification: body.specification.trim() }),
    ...(acceptanceCriteria === undefined ? {} : { acceptanceCriteria }),
    ...(body.modelSelection === undefined ? {} : { modelSelection: workModelSelection(body.modelSelection, body.executor) }),
    priority: body.priority, labels: [...new Set(body.labels.map(label => label.trim()).filter(Boolean))],
    dueDate: body.dueDate, parentId: body.parentId, ...(body.blockedBy === undefined ? {} : { blockedBy: [...new Set(body.blockedBy)] }) };
}

/** `blockedBy` names items that exist, in the same project, and not the item itself. Checked where it is written, and nowhere after. */
export function requireBlockers(data: WorkData, fields: Pick<WorkItemFields, 'blockedBy' | 'projectId'>, self?: string) {
  const wrong = fields.blockedBy?.find(id => id === self || !data.items.some(item => item.id === id && item.projectId === fields.projectId));
  if (wrong !== undefined) throw new AgentError(wrong === self ? '任务不能依赖它自己。' : `blockedBy 只能填同项目里已有的任务：${wrong}`, 400);
}

/** A goal an item is put under exists and is still open. Checked where `goalId` is written, and nowhere after. */
export function requireGoal(data: WorkData, goalId: string) {
  if (!goalId) return;
  const goal = data.goals?.find(row => row.id === goalId);
  if (!goal) throw new AgentError(`目标不存在：${goalId}。goalId 要填一个在做的目标的 id，不归任何目标就填空串。`, 400);
  if (goal.archivedAt) throw new AgentError(`目标「${goal.title}」（${goalId}）已经归档，不能再往它下面放任务。要接着做，先取消归档。`, 400);
  if (goal.status !== 'active') throw new AgentError(`目标「${goal.title}」（${goalId}）已经做完，不能再往它下面放任务。要接着做，先把这个目标重新打开。`, 400);
}

/** What a task below another is told when it names a goal that is not its parent's. */
export const workGoalOfParent = () => new AgentError('子任务和父任务要属于同一个目标', 400, { next_action: '不带 goalId，子任务就跟父任务同一个目标；要换目标，改父任务的，它下面没结束的子任务会一起改', retryable: false });

/** Puts an item under a goal, and with it the items below it that have not ended: a task and the tasks below it are under one goal. */
export function setItemGoal(data: WorkData, item: WorkItem, goalId: string) {
  item.goalId = goalId;
  for (const child of data.items) if (child.parentId === item.id && !child.closed) setItemGoal(data, child, goalId);
}

/**
 * Where a new item came from. `sceneId` is the conversation of the request and is never taken from the body; `input` is
 * the `origin` its creator sent, `{ messageRef?, excerpt? }`. The excerpt is cut to `workOriginExcerpt`.
 */
export function workOrigin(input: unknown, sceneId?: string): WorkOrigin | undefined {
  const body = input as { messageRef?: string; excerpt?: string } | null | undefined;
  if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body)
    || (body.messageRef !== undefined && (typeof body.messageRef !== 'string' || body.messageRef.length > 128))
    || (body.excerpt !== undefined && typeof body.excerpt !== 'string')))
    throw new AgentError('请检查来源：origin 是 {messageRef?,excerpt?}，messageRef 不超过 128 个字符，excerpt 是那句原话。', 400);
  const messageRef = body?.messageRef?.trim(), excerpt = body?.excerpt?.trim().slice(0, workOriginExcerpt);
  const origin = { ...(sceneId ? { sceneId } : {}), ...(messageRef ? { messageRef } : {}), ...(excerpt ? { excerpt } : {}) };
  return Object.keys(origin).length ? origin : undefined;
}

export function workPlanVersion(fields: WorkItemDraft, version: number, at: number, source: WorkPlanVersion['source']): WorkPlanVersion {
  return { version, at, source, title: fields.title, description: fields.description,
    goal: fields.goal || '', specification: fields.specification || '', acceptanceCriteria: fields.acceptanceCriteria || [] };
}

export class WorkItems {
  private loads = new Map<string, Promise<WorkData>>();
  private writing: Promise<unknown> = Promise.resolve();
  /** `projects` are the directories of an endpoint with the goal each gives new items. Only a file from before an item named its goal is read against them. */
  constructor(private directory: string, private projects: (endpoint: string) => Promise<Pick<WorkProject, 'id' | 'goalId'>[]> = async () => []) {}
  private file(endpoint: string) {
    return path.join(this.directory, createHash('sha256').update(endpoint).digest('hex') + '.json');
  }
  read(endpoint: string) {
    let data = this.loads.get(endpoint);
    if (!data) {
      data = readFile(this.file(endpoint), 'utf8').then(async text => {
        const saved = JSON.parse(text) as WorkData;
        // A file from before owners were only people and Beings: an item an executor owned reads as one nobody owns. The file is not rewritten for it.
        for (const item of saved.items) if ((item.owner?.kind as string) === 'executor') item.owner = { kind: 'unclaimed', since: item.owner!.since, reason: item.owner!.reason };
        // A file from before a goal said who moves it on (Air, both goals, and every history row): nobody does, from the moment it was made.
        // The same read fills a history row that has no owner. The file is not rewritten for it.
        for (const goal of saved.goals || []) {
          if (!goal.owner?.kind || !Object.hasOwn(workOwnerKinds, goal.owner.kind)) goal.owner = { kind: 'unclaimed', since: goal.createdAt };
          const owner = { kind: goal.owner.kind, ...(goal.owner.id ? { id: goal.owner.id } : {}), ...(goal.owner.display ? { display: goal.owner.display } : {}) };
          for (const version of goal.history || []) if (!version.owner?.kind || !Object.hasOwn(workOwnerKinds, version.owner.kind)) version.owner = { ...owner };
        }
        // A file from before an item named its goal: each item is under the goal its directory had, or under none. The next write saves that, and
        // from then on the directory is not asked again.
        const unnamed = saved.items.filter(item => item.goalId === undefined);
        if (unnamed.length) {
          const projects = await this.projects(endpoint);
          for (const item of unnamed) item.goalId = projects.find(project => project.id === item.projectId)?.goalId ?? '';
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
  /**
   * `by` is who saves it, and the chat the page was beside when a person did. What a person does to a goal on the page
   * is written down as an update each (SPEC-UX4 §1b): made, edited, marked done, opened again, given to someone else.
   * The Being reads them with `@work events`, and is woken by one only when the goal is the Being's after the change.
   * What a Being does to a goal itself writes none: it knows.
   */
  saveGoal(endpoint: string, id: string | undefined, input: unknown, by: { actor: WorkEventActor; sceneId?: string }) {
    const fields = input as Partial<WorkGoalDraft> & { expectedVersion?: number } | null;
    if (!fields || typeof fields.title !== 'string' || !fields.title.trim() || fields.title.length > 200 ||
        typeof fields.outcome !== 'string' || Buffer.byteLength(fields.outcome) > 2500 ||
        !Array.isArray(fields.acceptanceCriteria) || fields.acceptanceCriteria.length > 12 ||
        !fields.acceptanceCriteria.every(value => typeof value === 'string' && Buffer.byteLength(value) <= 400) ||
        (fields.status !== 'active' && fields.status !== 'done'))
      throw new AgentError('请检查目标标题、预期结果和验收条件。', 400);
    if (fields.conclusion !== undefined && (typeof fields.conclusion !== 'string' || Buffer.byteLength(fields.conclusion) > 2500))
      throw new AgentError('结论是一段不超过 2500 字节的文字。', 400);
    const named = fields.owner;
    if (named !== undefined && (!named || typeof named !== 'object' || !Object.hasOwn(workOwnerKinds, named.kind)
        || (named.id !== undefined && (typeof named.id !== 'string' || named.id.length > 200)) || (named.display !== undefined && (typeof named.display !== 'string' || named.display.length > 100))))
      throw new AgentError(`谁来推进这个目标填错了：owner.kind 只能是 ${Object.keys(workOwnerKinds).join(' / ')}。`, 400);
    if (!id && !named) throw new AgentError(workGoalNeedsOwner, 400);
    const namedProject = (fields as { projectId?: unknown }).projectId;
    if (namedProject !== undefined && (typeof namedProject !== 'string' || namedProject.length > 80))
      throw new AgentError('projectId 是已有项目的 id，一段不超过 80 个字符的文本。', 400);
    const projectId = typeof namedProject === 'string' ? namedProject.trim() : undefined;
    const criteria = { title: fields.title.trim(), outcome: fields.outcome.trim(), acceptanceCriteria: fields.acceptanceCriteria.map(value => value.trim()).filter(Boolean) };
    const status = fields.status;
    const { actor } = by;
    return this.update(endpoint, data => {
      const goals = data.goals ??= [];
      const goal = goals.find(row => row.id === id);
      if (id && !goal) throw new AgentError('目标不存在。', 404);
      const owner: WorkGoalOwnerDraft = named ? { kind: named.kind, ...(named.id?.trim() ? { id: named.id.trim() } : {}), ...(named.display?.trim() ? { display: named.display.trim() } : {}) }
        : { kind: goal!.owner.kind, ...(goal!.owner.id ? { id: goal!.owner.id } : {}), ...(goal!.owner.display ? { display: goal!.owner.display } : {}) };
      /** The update a person's change wrote. Only the last one of a save wakes the Being, and only when the goal is the Being's after it. */
      const account = (saved: WorkGoal, whats: WorkHumanChange[], detail: (what: WorkHumanChange) => string | undefined) => {
        if (actor.kind !== 'human') return;
        whats.forEach((what, index) => recordWorkEvent(data, { type: what === 'created' ? 'goal_created' : 'goal_updated', actor, source: 'human_confirmed',
          cause: workHumanCause('goal', saved.id, what), title: workUpdateWords.goalChanged(what as keyof typeof workHumanChanges.goal, saved.title), detail: detail(what),
          ...(what === 'created' || what === 'owner' ? { owner: { kind: owner.kind, id: owner.id } } : {}),
          ...(saved.owner.kind === 'being' && index === whats.length - 1 ? { wake: { class: 'needs_you' as const, sceneId: by.sceneId || goalScene(data, saved.id) } } : {}) }));
      };
      // A goal that is done says what it came to; one that is open has no conclusion. A done goal that is edited without one keeps the one it has.
      const conclusion = status === 'done' ? (fields.conclusion ?? goal?.conclusion ?? '').trim() : '';
      if (status === 'done' && !conclusion) throw new AgentError(workGoalNeedsConclusion, 400, id ? {
        next_action: `带上结论再发一次：${taskCloseGoal(id)}`, retryable: false } : undefined);
      // What the goal says, as its history keeps it. The conclusion is part of it: the one a goal had stays in the versions before it was opened again.
      const said = { ...criteria, ...(conclusion ? { conclusion } : {}) };
      const at = Date.now();
      if (goal) {
        if (fields.expectedVersion !== undefined && fields.expectedVersion !== goal.version) throw new AgentError('目标已更新，请重新打开目标再编辑。', 409);
        const edited = goal.title !== said.title || goal.outcome !== said.outcome || JSON.stringify(goal.acceptanceCriteria) !== JSON.stringify(said.acceptanceCriteria);
        const concluded = (goal.conclusion ?? '') !== conclusion;
        const closed = goal.status !== status;
        const handed = goal.owner.kind !== owner.kind || (goal.owner.id ?? '') !== (owner.id ?? '');
        if (edited || concluded || handed) goal.history.push({ ...said, owner, version: ++goal.version, at });
        delete goal.conclusion;
        Object.assign(goal, said, { status, updatedAt: at }, handed ? { owner: { ...owner, since: at } } : {});
        if (projectId !== undefined) {
          if (projectId) goal.projectId = projectId;
          else delete goal.projectId;
        }
        account(goal, [...(edited || (concluded && !closed) ? ['edited' as const] : []), ...(closed ? [status === 'done' ? 'done' as const : 'reopened' as const] : []), ...(handed ? ['owner' as const] : [])],
          what => what === 'done' ? conclusion : what === 'owner' ? workUpdateWords.goalOwner(owner) : undefined);
        return goal;
      }
      const created: WorkGoal = { ...said, status, id: 'goal_' + randomUUID(), version: 1,
        createdAt: at, updatedAt: at, owner: { ...owner, since: at }, history: [{ ...said, owner, version: 1, at }],
        ...(projectId ? { projectId } : {}) };
      goals.push(created);
      account(created, ['created'], () => `${workUpdateWords.goalOwner(owner)}${owner.kind === 'unclaimed' ? `。${workUpdateWords.goalUnclaimed}` : ''}`);
      return created;
    });
  }
  /** Archiving is independent of completion and versions: it only changes where the goal is listed. */
  setGoalArchived(endpoint: string, id: string, archived: boolean, actor: WorkEventActor) {
    return this.update(endpoint, data => {
      const goal = data.goals?.find(row => row.id === id);
      if (!goal) throw new AgentError('目标不存在。', 404);
      if (!!goal.archivedAt === archived) return goal;
      const at = Date.now();
      if (archived) goal.archivedAt = at;
      else delete goal.archivedAt;
      goal.updatedAt = at;
      const what: WorkHumanChange = archived ? 'archived' : 'unarchived';
      recordWorkEvent(data, { type: 'goal_updated', actor, source: workActorSource(actor),
        cause: actor.kind === 'human' ? workHumanCause('goal', goal.id, what) : { kind: 'goal', ref: goal.id },
        title: workUpdateWords.goalChanged(what, goal.title) });
      return goal;
    });
  }
  deleteGoal(endpoint: string, id: string, actor: WorkEventActor) {
    return this.update(endpoint, data => {
      const index = data.goals?.findIndex(row => row.id === id) ?? -1;
      if (index < 0) throw new AgentError('目标不存在。', 404);
      const tasks = data.items.filter(item => item.goalId === id).length;
      if (tasks) {
        const message = `这个目标下面有 ${tasks} 件任务，删了就看不出它们是为什么做的。可以归档：从列表里收起来，随时能拿回来。`;
        throw new AgentError(message, 409, { next_action: `建议改为归档：@task archive {"goal_id":"${id}"}`, retryable: false });
      }
      const [goal] = data.goals!.splice(index, 1);
      const what: WorkHumanChange = 'deleted';
      recordWorkEvent(data, { type: 'goal_updated', actor, source: workActorSource(actor),
        cause: actor.kind === 'human' ? workHumanCause('goal', goal.id, what) : { kind: 'goal', ref: goal.id },
        title: workUpdateWords.goalChanged(what, goal.title) });
      return goal;
    });
  }
  /** `owner` is given when the creator is responsible for the item from the start: a Being that took it down with `@task note` or `@task plan`. */
  create(endpoint: string, fields: WorkItemDraft, source: WorkPlanVersion['source'] = 'user', origin?: WorkOrigin, owner?: Pick<WorkOwner, 'kind' | 'reason'>, declared?: WorkTouchDeclaration) {
    return this.update(endpoint, data => {
      const parent = fields.parentId ? data.items.find(item => item.id === fields.parentId && item.projectId === fields.projectId) : undefined;
      if (fields.parentId && !parent) throw new AgentError('请选择同项目中的父任务。', 400);
      // A task below another is under its parent's goal, whatever has become of that goal. Any other task names a goal that is open, or none.
      const goalId = fields.goalId ?? parent?.goalId ?? '';
      if (parent && goalId !== parent.goalId) throw workGoalOfParent();
      if (!parent) requireGoal(data, goalId);
      requireBlockers(data, fields);
      const now = Date.now();
      const actor: WorkEventActor = { kind: source === 'being' ? 'being' : 'human' };
      // Acceptance text alone gives nothing to judge, so each line also becomes a check the result has to pass.
      const criteria = fields.acceptanceCriteria?.map((text): WorkCriterion => ({ id: 'crit_' + randomUUID(), text, addedAt: now, addedBy: workActorName(actor) }));
      const item: WorkItem = { ...fields, goalId, blockedBy: fields.blockedBy ?? [], id: 'work_' + randomUUID(), createdAt: now, updatedAt: now, runIds: [], artifacts: [], notes: [],
        planHistory: [workPlanVersion(fields, 1, now, source)], ...(criteria?.length ? { criteria } : {}), ...(origin ? { origin } : {}),
        ...(owner ? { owner: { ...owner, since: now }, ownerHistory: [{ ...owner, since: now }] } : {}),
        ...(declared ? { touches: declared.touches, ...(declared.reason ? { touchesReason: declared.reason } : {}) } : {}) };
      data.items.push(item);
      recordWorkEvent(data, { type: 'work_created', workId: item.id, actor, source: workActorSource(actor), title: `任务创建：${item.title}`,
        detail: [criteria?.length ? `带 ${criteria.length} 条检查项：${criteria.map(row => row.text).join('；')}` : '',
          declared ? declared.touches.length ? `申报碰到：${workTouchNames(declared.touches)}` : workUpdateWords.declaredNone(declared.reason) : ''].filter(Boolean).join('。') || undefined,
        ...(owner ? { owner: { kind: owner.kind } } : {}), ...(declared ? { threshold: { touches: declared.touches, reason: declared.reason } } : {}),
        ...humanChange(data, item, actor, 'created') });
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
  /**
   * Open decisions first, then deferred, then decided; newest first within each. Two decisions opened in the same
   * millisecond keep that order too: the one saved later comes first.
   */
  async decisions(endpoint: string, workId?: string) {
    const order = { open: 0, deferred: 1, decided: 2, withdrawn: 3 };
    return ((await this.read(endpoint)).decisions || []).map((row, saved) => ({ row, saved })).filter(({ row }) => !workId || row.workId === workId)
      .sort((a, b) => order[a.row.status] - order[b.row.status] || b.row.createdAt - a.row.createdAt || b.saved - a.saved).map(({ row }) => row);
  }
  async addDecision(endpoint: string, input: { workId?: string; question: string; options: Partial<WorkDecisionOption>[]; recommendation?: string; rule?: string; actor: WorkEventActor }) {
    const draft = decisionDraft(input);
    const workId = optionalText(input.workId, 'workId', 80);
    return this.update(endpoint, data => {
      if (workId) workItem(data, workId);
      return openDecision(data, draft, workId, input.actor);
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
      if (decision.status === 'withdrawn') throw new WorkError('already_exists', withdrawnMessage(data, decision), 409);
      // Whether a dispatch may cross a threshold is a person's to say. A Being that answered it would be allowing itself.
      if (decision.threshold && input.actor.kind !== 'human') throw new WorkError('forbidden_boundary', '这张卡问的是这件事能不能开工，只有人能拍板。等人拍，拍了你会被叫醒。', 403);
      const option = decision.options.find(row => row.id === input.choice);
      if (!option) throw new WorkError('invalid_argument',
        `choice 不在选项里${typeof input.choice === 'string' ? `：${input.choice}` : ''}。可选：${decision.options.map(row => `${row.id}（${row.label}）`).join('、')}`);
      Object.assign(decision, { status: 'decided', choice: option.id, decidedBy, decidedAt: Date.now(), deferReason: undefined, reviewAt: undefined });
      // An item that was waiting for exactly this decision stops waiting with it. A threshold decision is on the top-level item and is about the one that was dispatched.
      const about = decision.threshold?.itemId ?? decision.workId;
      const waiter = data.items.find(row => row.id === about);
      if (waiter?.waiting?.handle?.kind === 'decision' && waiter.waiting.handle.ref === decision.id) {
        clearWaiting(data, waiter, input.actor, `决定已下：${option.label}`);
        waiter.updatedAt = decision.decidedAt!;
      }
      if (decision.threshold && waiter) {
        const { touches, words, dispatch } = decision.threshold;
        // 「这一类以后你自己定」 makes the rules: one for each entry, and one for each keyword of an entry nobody declared.
        if (option.id === 'always') for (const touch of touches) for (const keyword of words?.[touch] ?? [undefined]) {
          const rule: WorkAuthRule = { id: 'rule_' + randomUUID(), project: waiter.projectId, touch, ...(keyword ? { keyword } : {}), by: decidedBy, at: decision.decidedAt!, fromDecision: decision.id };
          (data.authRules ??= []).push(rule);
          recordWorkEvent(data, { type: 'rule_created', workId: waiter.id, actor: { ...input.actor, display: decidedBy }, source: 'human_confirmed', cause: { kind: 'decision', ref: decision.id },
            title: `${workRulePlace(!!waiter.projectId)}${workRuleCovers(touch, keyword)}，以后不用先问`, detail: workUpdateWords.ruleRevocable, threshold: { touches: [touch], rules: [rule.id] } });
        }
        // 「不行」 to a rule that would have started by itself stops the rule: it does not ask again at every patrol.
        const rule = dispatch.automatic && waiter[dispatch.automatic];
        if (option.id === 'no' && rule && rule.status === 'armed') Object.assign(rule, { status: 'failed', error: '人没有批准这次自动开工。' });
      }
      recordWorkEvent(data, { type: 'decision_made', workId: about, actor: { ...input.actor, display: decidedBy }, source: workActorSource(input.actor),
        cause: { kind: 'decision', ref: decision.id }, title: `决定已下：${decision.question} → ${option.label}`, detail: note,
        // A person's answer is what the Being was waiting for.
        wake: input.actor.kind === 'human' ? { class: 'needs_you', sceneId: decision.sceneId || workScene(data, about) } : undefined });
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
      if (decision.status === 'withdrawn') throw new WorkError('already_exists', withdrawnMessage(data, decision), 409);
      Object.assign(decision, { status: 'deferred', deferReason: reason, reviewAt: input.reviewAt });
      recordWorkEvent(data, { type: 'decision_deferred', workId: decision.workId, actor: input.actor, source: workActorSource(input.actor),
        cause: { kind: 'decision', ref: decision.id }, title: `决定暂缓：${decision.question}`, detail: reason });
      return decision;
    });
  }
  /** A person takes an authorization rule back. It stays on the record with when and by whom, and from now on covers nothing: the same kind of dispatch asks again. */
  async revokeRule(endpoint: string, id: string, input: { revokedBy: string; actor: WorkEventActor }) {
    const revokedBy = requiredText(input.revokedBy, 'revokedBy', '请写明是谁撤销的。', 200);
    const actor = { ...input.actor, display: revokedBy };
    return this.update(endpoint, data => {
      const rule = data.authRules?.find(row => row.id === id);
      if (!rule) throw new WorkError('not_found', `授权规则不存在：${id}`, 404);
      if (rule.revokedAt) throw new WorkError('already_exists', `这条授权规则已经由 ${rule.revokedBy} 撤销了。`, 409);
      Object.assign(rule, { revokedAt: Date.now(), revokedBy });
      recordWorkEvent(data, { type: 'rule_revoked', actor, source: 'human_confirmed', cause: { kind: 'decision', ref: rule.fromDecision },
        title: `${workRuleCovers(rule.touch, rule.keyword)}，重新要先问`, threshold: { touches: [rule.touch], rules: [rule.id] } });
      return rule;
    });
  }
  /** `dispatchedTo` is the executor a person gave the task to while staying its owner, by the name it has on the page: the update says that, and not that the owner changed to themselves. */
  async setOwner(endpoint: string, itemId: string, input: Pick<WorkOwner, 'kind' | 'id' | 'display'> & { reason: string; actor: WorkEventActor; dispatchedTo?: string; sceneId?: string }) {
    if ((input.kind as string) === 'executor') throw new WorkError('invalid_argument', '执行器不能当负责人：负责人只能是人、Being 或待认领，执行器只负责跑。', 400,
      { next_action: '要让执行器做，用 @task dispatch（任务还是你负责）', retryable: false });
    const kind = oneOf(input.kind, 'kind', workOwnerKinds);
    const reason = requiredText(input.reason, 'reason', '换负责人必须写明理由。', 1000);
    const id = optionalText(input.id, 'id', 200);
    const display = optionalText(input.display, 'display', 100);
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const owner: WorkOwner = { kind, id, display, since: Date.now(), reason };
      if (kind !== 'being') endSelfRun(data, item, owner.since);
      item.owner = owner;
      (item.ownerHistory ??= []).push({ ...owner });
      item.updatedAt = owner.since;
      recordWorkEvent(data, { type: 'owner_changed', workId: item.id, actor: input.actor, source: workActorSource(input.actor), owner: { kind, id },
        // 「交给 Codex 去做」 says who does it and that the person stays its owner: the reason, which says the same, is not said again under it (S7d 8).
        ...(input.dispatchedTo ? { title: workUpdateWords.handedTo(input.dispatchedTo) } : { title: workUpdateWords.ownerNow(kind, display || id), detail: reason }),
        ...humanChange(data, item, input.actor, 'owner', input.sceneId) });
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
        title: workUpdateWords.waitingSet(kind, on), detail: detail || reason });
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
  /** `@task note` with an `item_id`: checks added to a task that exists, all of them in one write or none. The task has `taskChecksCap` at most. */
  async addCriteria(endpoint: string, itemId: string, texts: string[], by: WorkEventActor) {
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const had = item.criteria?.length || 0;
      if (had + texts.length > taskChecksCap) throw new WorkError('invalid_argument', `这件任务已有 ${had} 条检查项，再加 ${texts.length} 条就超过 ${taskChecksCap} 条了。`, 400,
        { next_action: `最多还能加 ${taskChecksCap - had} 条；检查项只能加不能改，挑最要紧的加`, retryable: false });
      const at = Date.now();
      const added = texts.map((text): WorkCriterion => ({ id: 'crit_' + randomUUID(), text, addedAt: at, addedBy: workActorName(by) }));
      (item.criteria ??= []).push(...added);
      item.updatedAt = at;
      for (const criterion of added) recordWorkEvent(data, { type: 'work_updated', workId: item.id, actor: by, source: workActorSource(by), title: `新增检查项：${criterion.text}` });
      return item;
    });
  }
  /** A verdict judges one criterion on the latest delivery. Judging the same pair again adds a verdict and keeps the earlier ones. */
  async addVerdict(endpoint: string, itemId: string, input: Pick<WorkVerdict, 'criterionId' | 'result' | 'evidence' | 'judgedBy' | 'source'> & { deliveryVersion?: number; actor: WorkEventActor;
    /** The item has no delivery yet and the judge did the work itself: its evidence is registered as the delivery this verdict judges, in the same write. */
    selfReport?: boolean }) {
    const criterionId = requiredText(input.criterionId, 'criterionId', '请指明判的是哪条检查项。', 80);
    const result = oneOf(input.result, 'result', workVerdictResults);
    const evidence = requiredText(input.evidence, 'evidence', '判定必须写明证据：看到什么、跑了什么、在哪一行。', 4000);
    const source = requiredSource(input.source);
    // The done gate takes a person's confirmation as it is, without evidence. The side the gate holds cannot sign for the person.
    if (input.actor.kind === 'being' && source === 'human_confirmed')
      throw new WorkError('forbidden_boundary', '人确认只能由人记录。你自己的判定用 verified，证据里写出可以复查的东西；要人确认，就请人来看（@task end 的 waiting 带 human_check:true）。', 403);
    const judgedBy = requiredText(input.judgedBy, 'judgedBy', '请写明是谁判的。', 200);
    if (input.deliveryVersion !== undefined && !Number.isInteger(input.deliveryVersion))
      throw new WorkError('invalid_argument', 'deliveryVersion 必须是成果的版本号（整数）。');
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const criterion = item.criteria?.find(row => row.id === criterionId);
      if (!criterion) throw new WorkError('not_found', `检查项不属于这个任务：${criterionId}`, 404);
      if (input.selfReport && !workLatestDelivery(item)) recordDelivery(data, item, evidence, [], input.actor);
      const delivery = workLatestDelivery(item);
      if (!delivery) throw new WorkError('version_conflict', '这个任务还没有交出成果，不能记录判定。', 409);
      if (input.deliveryVersion !== undefined && input.deliveryVersion !== delivery.version)
        throw new WorkError('version_conflict', `判定针对的是第 ${input.deliveryVersion} 版成果，当前最新是第 ${delivery.version} 版。请看过最新一版再判。`, 409);
      const verdict: WorkVerdict = { id: 'verdict_' + randomUUID(), criterionId, deliveryVersion: delivery.version, result, evidence, judgedAt: Date.now(), judgedBy, source };
      data.verdicts!.push(verdict);
      item.updatedAt = verdict.judgedAt;
      recordWorkEvent(data, { type: 'verdict_recorded', workId: item.id, runId: delivery.runId, deliveryVersion: delivery.version, actor: input.actor, source,
        cause: { kind: 'delivery', ref: delivery.resultId }, title: `检查${workVerdictResults[result]}：${criterion.text}`, detail: evidence, result,
        // A check a person returned, could not run or could not decide means work for the Being's side.
        wake: Object.hasOwn(workUnpassedResults, result) && input.actor.kind === 'human' ? { class: 'needs_you', sceneId: workScene(data, item.id) } : undefined });
      return verdict;
    });
  }
  /** Records a delivery made outside a run, e.g. a fix finished in another editor while the last run failed (`recordDelivery`). */
  async registerDelivery(endpoint: string, itemId: string, input: { summary: string; files: WorkDeliveryFile[]; actor: WorkEventActor }) {
    const summary = requiredText(input.summary, 'summary', '请写明这次交付做了什么、在哪里改的。', 4000);
    return this.update(endpoint, data => recordDelivery(data, workItem(data, itemId), summary, input.files, input.actor));
  }
  /**
   * A person confirms the item is done. `closed` has three writers: this, `endTurn` with `done`, and `cancelWork`.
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
      endSelfRun(data, item, item.updatedAt, 'done');
      endGrants(data, item, item.updatedAt, 'done');
      item.closed = { outcome: 'done', at: item.updatedAt, by: input.by, reason: note };
      item.acceptedDeliveryVersion = workLatestDelivery(item)?.version;
      recordWorkEvent(data, { type: 'work_completed', workId: item.id, deliveryVersion: item.acceptedDeliveryVersion, actor: input.by, source,
        title: `任务完成：${item.title}`, detail: note });
      return item;
    });
  }
  /** A person cancels the item. A cancelled run does not come here: it ends the run, not the item. */
  async cancelWork(endpoint: string, itemId: string, input: { reason: string; by: WorkEventActor; sceneId?: string }) {
    const reason = requiredText(input.reason, 'reason', '取消任务必须写明原因。', 1000);
    if (input.by.kind !== 'human') throw new WorkError('forbidden_boundary', '取消任务要由人来做。你可以用 @task end 的 ask 问人要不要取消，写明为什么建议取消。', 403);
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      if (item.closed) throw new WorkError('already_exists', closedMessage(item.closed), 409);
      clearWaiting(data, item, input.by, '任务取消，等待随之结束。');
      item.updatedAt = Date.now();
      endSelfRun(data, item, item.updatedAt);
      endGrants(data, item, item.updatedAt, 'cancelled');
      item.closed = { outcome: 'cancelled', at: item.updatedAt, by: input.by, reason };
      recordWorkEvent(data, { type: 'work_cancelled', workId: item.id, actor: input.by, source: workActorSource(input.by), title: `任务取消：${item.title}`, detail: reason,
        ...humanChange(data, item, input.by, 'cancelled', input.sceneId) });
      return item;
    });
  }
  /**
   * A person takes a close back: the item is open again and its state is derived from what happened to it, as before.
   * Whatever a Being closed, a person can overturn here. A Being cannot reopen anything.
   */
  async reopenWork(endpoint: string, itemId: string, input: { reason?: string; by: WorkEventActor; sceneId?: string }) {
    const reason = optionalText(input.reason, 'reason', 1000);
    if (input.by.kind !== 'human') throw new WorkError('forbidden_boundary', '重新打开要由人来做。你觉得结错了，用 @work note 留言说明，或开一张决定卡请人定。', 403);
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      const closed = item.closed;
      if (!closed) throw new WorkError('unspecified', '这个任务没有结束，不需要重新打开。', 409);
      delete item.closed;
      delete item.acceptedDeliveryVersion;
      item.updatedAt = Date.now();
      const who = closed.by.kind === 'human' ? closed.by.display || '人' : closed.by.kind === 'being' ? closed.by.display || 'Being' : '系统';
      recordWorkEvent(data, { type: 'work_reopened', workId: item.id, actor: input.by, source: 'human_confirmed', title: `重新打开：${item.title}`,
        detail: [`之前由${who}${closed.outcome === 'done' ? '判定做完' : '取消'}`, reason].filter(Boolean).join('。'),
        // An item a person opened again is work for the Being when it is the Being's, like a check a person returned. One that is a person's, or nobody's, is only written down.
        ...humanChange(data, item, input.by, 'reopened', input.sceneId) });
      return item;
    });
  }
  /**
   * `@work end`: whoever has the item says where it goes when the turn ends, one of four. The checks and the record are
   * one write, and the write appends a `turn_ended` event that carries the outcome and what it rests on.
   *
   * - `done`: the item has checks, each with a pass on the latest delivery that can be re-checked (`workDoneGate`). Writes `closed`.
   * - `waiting`: names a real thing that is still out: a run of this item, an open decision on it, a time to come, or
   *   unjudged checks of its latest delivery for a person to look at.
   * - `ask`: opens a decision and waits for the person's answer.
   * - `putback`: with a reason. The wait goes and the item is 排队中 again. The owner stays: it stopped for now and the
   *   item is still its own. With `handoff: 'any'` the owner says it gives the item to someone else, and the item is
   *   unclaimed (待认领) from then on. Which of the two it is, is said by that field and never read out of the reason.
   *
   * A Being ends only items it owns. `guard` runs inside the write before a `done` and throws to refuse it, e.g. while a run is still out.
   */
  async endTurn(endpoint: string, itemId: string, input: WorkEndInput, guard?: (item: WorkItem, data: WorkData) => void) {
    const outcome: WorkEndOutcome = oneOf(input.outcome, 'outcome', workEndOutcomes);
    const { actor } = input;
    const reason = outcome === 'putback' ? requiredText(input.reason, 'reason', '放回必须写明理由：为什么现在不接着做。', 1000) : optionalText(input.reason, 'reason', 1000);
    const detail = optionalText(input.detail, 'detail', 1000);
    const draft = outcome === 'ask' ? decisionDraft(input) : undefined;
    if (input.handoff !== undefined && (outcome !== 'putback' || input.handoff !== 'any'))
      throw new WorkError('invalid_argument', 'handoff 只能是 "any"，并且只跟放回一起用：带上它是把这件任务交给别人接，任务进待认领；不带是自己先停一下，任务还归你。');
    const external = outcome === 'waiting' ? readExternalHandle(input.external) : undefined;
    const handles = (['run_id', 'decision_id', 'at', 'human_check'] as const).filter(key => input[key] !== undefined && input[key] !== null);
    if (outcome === 'waiting') {
      if (external) {
        const extra = handles.filter(key => key !== 'at');
        if (extra.length) throw new WorkError('invalid_argument', `external 是在等 Work 外面的执行器，不能再带 ${extra.join('、')}。兜底时间只加 at。`);
        if (handles.includes('at') && (typeof input.at !== 'number' || !Number.isFinite(input.at))) throw new WorkError('invalid_argument', 'at 必须是毫秒时间戳（数字）。');
      } else if (handles.length !== 1) throw new WorkError('invalid_argument', `在等必须带一个句柄，说清等的是什么：run_id（这个任务在途的执行）、decision_id（这个任务上待定的决定）、at（将来的时间，毫秒时间戳）、human_check:true（请人看最新成果）或 external（Work 外面的执行器，{"kind":"external","ref":"codex:<id>"}，可再带 at 作兜底）。${handles.length ? `这次带了 ${handles.length} 个：${handles.join('、')}。` : '这次一个也没带。'}`);
      else {
        const [key] = handles;
        if ((key === 'run_id' || key === 'decision_id') && (typeof input[key] !== 'string' || !input[key].trim()))
          throw new WorkError('invalid_argument', `${key} 必须是编号文本。`);
        if (key === 'at' && (typeof input.at !== 'number' || !Number.isFinite(input.at))) throw new WorkError('invalid_argument', 'at 必须是毫秒时间戳（数字）。');
        if (key === 'human_check' && input.human_check !== true) throw new WorkError('invalid_argument', 'human_check 只能是 true。');
      }
    }
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      if (item.closed) throw new WorkError('already_exists', `${closedMessage(item.closed)}已经结束的任务没有去向可交代。`, 409);
      // One store belongs to one Being, so an item a Being owns is this Being's.
      if (actor.kind === 'being' && item.owner?.kind !== 'being') {
        const owner = item.owner;
        throw new WorkError('forbidden_boundary', owner && owner.kind !== 'unclaimed'
          ? `这个任务的负责人是${owner.display || owner.id || workOwnerKinds[owner.kind]}，不是你。只有负责人能交代它的去向。`
          : `这个任务的负责人是待认领，还不是你。先用 ${taskDispatchSelf(item.id)} 派给自己（待认领的任务这样就归你），再交代它的去向。`, 403);
      }
      const at = Date.now();
      let handle: WorkWaitHandle | undefined;
      let verdictIds: string[] | undefined;
      let decision: WorkDecision | undefined;
      let source = workActorSource(actor);
      let said = reason;
      // Decisions on the item nobody has answered, and the one that asks whether this item may be dispatched, which is on its top-level item. A person who deferred one has not answered it either.
      const unanswered = data.decisions!.filter(row => (row.workId === item.id || row.threshold?.itemId === item.id) && (row.status === 'open' || row.status === 'deferred'));
      if (outcome === 'done') {
        // A question that was put to a person is answered before the item it is about is called done.
        const open = unanswered.filter(row => row.status === 'open');
        if (open.length) throw new WorkError('forbidden_boundary', `还不能算做完：这件任务上有 ${open.length} 张决定卡还没有人答：${open.map(row => `「${row.question}」`).join('、')}。`, 409,
          { next_action: `等人答：@task end {"item_id":"${item.id}","outcome":"waiting","decision_id":"${open[0].id}"}，答了你会被叫醒；不等了就先撤回那张卡：@task end {"item_id":"${item.id}","outcome":"drop","reason":"…"}，放回时卡随之作废`, retryable: false });
        guard?.(item, data);
        const gate = workDoneGate(item, data.verdicts);
        if ('code' in gate) throw new WorkError(gate.code, gate.message, 409);
        ({ verdictIds } = gate);
        clearWaiting(data, item, actor, '任务做完，等待随之结束。');
        // The close names who judged it done, so the page can say so.
        const by: WorkEventActor = { ...actor, ...(actor.kind === 'being' && item.owner ? { id: actor.id ?? item.owner.id, display: actor.display ?? item.owner.display } : {}) };
        // Every pass was checked against the gate, which is more than the actor's own word.
        source = actor.kind === 'human' ? 'human_confirmed' : 'verified';
        item.closed = { outcome: 'done', at, by, reason };
        item.acceptedDeliveryVersion = workLatestDelivery(item)?.version;
        recordWorkEvent(data, { type: 'work_completed', workId: item.id, deliveryVersion: item.acceptedDeliveryVersion, actor: by, source, title: `任务完成：${item.title}`, detail: reason });
      } else if (outcome === 'waiting') {
        const [key] = handles;
        let waiting: WorkWaiting;
        if (external) {
          if (typeof input.at === 'number' && input.at <= at) throw new WorkError('invalid_argument', `兜底的 at 必须是将来的时间（毫秒时间戳）。收到的是 ${input.at}，也就是 ${clock(input.at)}，已经过去了。`);
          handle = { kind: 'external', ref: external.ref, ...(typeof input.at === 'number' ? { at: input.at } : {}) };
          waiting = { kind: 'external', on: external.ref, detail: detail || `等 ${external.ref} 结束`, since: at, handle };
        } else if (key === 'run_id') {
          const ref = (input.run_id as string).trim();
          if (workSelfRun(ref)) throw new WorkError('invalid_argument', `${ref} 是你自己在做的这一次，没有执行器会交回结果，不能拿来等。在等别的就带那个句柄（decision_id、at 或 human_check:true）；现在不做了就放回（outcome: drop）。`);
          const out = item.activeRun?.taskId === ref || item.launches?.some(row => (row.id === ref || row.taskId === ref) && (row.status === 'starting' || row.status === 'unconfirmed'));
          if (!out) {
            if (item.runIds.includes(ref) || item.launches?.some(row => row.id === ref || row.taskId === ref))
              throw new WorkError('invalid_argument', `执行 ${ref} 已经结束，不能再等它。先读它的结果（@work results ${item.id}），再交代去向。`);
            throw new WorkError('not_found', `这个任务没有在途的执行 ${ref}。${item.activeRun ? `在途的是 ${item.activeRun.taskId}。` : '它现在没有在途的执行。'}`, 404,
              item.activeRun ? undefined : { next_action: `这件没有在跑的执行。要自己做：${taskDispatchSelf(item.id)}。要等 Work 外面的执行器：@task end {"item_id":"${item.id}","outcome":"waiting","external":{"kind":"external","ref":"codex:<id>"}}。要等一个时间，带 at。`, retryable: false });
          }
          handle = { kind: 'run', ref };
          waiting = { kind: 'external', on: '执行器', detail: detail || '等这次执行交回结果', since: at, handle };
        } else if (key === 'decision_id') {
          const ref = (input.decision_id as string).trim();
          const waited = data.decisions!.find(row => row.id === ref);
          if (!waited || (waited.workId !== item.id && waited.threshold?.itemId !== item.id)) throw new WorkError('not_found', `这个任务上没有这个决定：${ref}`, 404);
          if (waited.status !== 'open') throw new WorkError('invalid_argument', waited.status === 'decided'
            ? `这个决定已经定了（${waited.options.find(row => row.id === waited.choice)?.label}），没有可等的。按决定接着做，或交代别的去向。`
            : waited.status === 'withdrawn' ? `这个决定已经作废了（${waited.withdrawnBy === 'started' ? `人自己点「${startedWith(data, waited, waited.threshold?.itemId ?? item.id)}」开了工，问题不用再答` : '任务放回时撤回的'}），不能拿来等。还要人定，就重新问一次（outcome: ask）。`
            : '这个决定被暂缓了，不是待定的，不能拿来等。要人现在定，就重新问一次（outcome: ask）。');
          handle = { kind: 'decision', ref };
          waiting = { kind: waited.threshold ? 'authorization' : 'human_decision', detail: detail || waited.question, since: at, handle };
        } else if (key === 'at') {
          const when = input.at as number;
          if (when <= at) throw new WorkError('invalid_argument', `at 必须是将来的时间（毫秒时间戳）。收到的是 ${when}，也就是 ${clock(when)}，已经过去了。`);
          handle = { kind: 'at', ref: String(when) };
          waiting = { kind: 'schedule', detail: [`到 ${clock(when)}`, detail].filter(Boolean).join('，'), since: at, handle };
        } else {
          const delivery = workLatestDelivery(item);
          const pending = workCriterionResults(item, data.verdicts).filter(row => row.result === 'pending');
          if (!delivery) throw new WorkError('invalid_argument', '还没有成果，没有可以请人看的。先交出成果，再请人检查。');
          if (!pending.length) throw new WorkError('invalid_argument', item.criteria?.length
            ? `第 ${delivery.version} 版成果的检查项都判过了，没有待看的。全部通过就交代做完（outcome: done），有没通过的就重做或放回。`
            : `这个任务没有检查项，没有可以请人逐条看的。先用 ${taskAddChecks(item.id)} 加检查项。`);
          handle = { kind: 'check', ref: String(delivery.version) };
          waiting = { kind: 'human_check', detail: detail || `第 ${delivery.version} 版成果还有 ${pending.length} 条检查待看`, since: at, handle };
        }
        item.waiting = waiting;
        said = waiting.detail;
      } else if (outcome === 'ask') {
        decision = openDecision(data, draft!, item.id, actor);
        handle = { kind: 'decision', ref: decision.id };
        item.waiting = { kind: 'human_decision', detail: decision.question, since: at, handle };
        said = decision.question;
      } else {
        clearWaiting(data, item, actor, `${workPutBackLeads[input.handoff ? 'handedOver' : 'kept']}：${reason}`);
        // What was asked about the item goes back with it: nobody is on it, so nobody waits for the answer.
        for (const row of unanswered) {
          Object.assign(row, { status: 'withdrawn', withdrawnBy: 'putback', deferReason: undefined, reviewAt: undefined });
          recordWorkEvent(data, { type: 'decision_withdrawn', workId: item.id, actor, source: workActorSource(actor), cause: { kind: 'decision', ref: row.id },
            title: `决定作废：${row.question}`, detail: '任务被放回，这张没有人答的决定卡随之作废。' });
          // An item below this one that waited for the card to be dispatched has nothing to wait for any more.
          for (const waiter of data.items) if (waiter !== item && waiter.waiting?.handle?.kind === 'decision' && waiter.waiting.handle.ref === row.id)
            clearWaiting(data, waiter, actor, '等的那张决定卡作废了，等待随之结束。');
        }
      }
      // What is waited for is said by the thing the wait is checked against. A card that asks before a dispatch waits for a person's nod.
      const waits = handle && (handle.kind === 'decision' && item.waiting?.kind === 'authorization' ? 'nod' : handle.kind);
      endSelfRun(data, item, at, outcome, { question: decision?.question, waits });
      if (outcome === 'done' || outcome === 'putback') endGrants(data, item, at, outcome);
      item.updatedAt = at;
      item.lastEnd = { outcome, at, by: actor, reason: said, handle, ...(input.handoff ? { handoff: 'any' as const } : {}) };
      recordWorkEvent(data, { type: 'turn_ended', workId: item.id, actor, source, outcome, handle, verdictIds, ...(input.handoff ? { handoff: 'any' as const } : {}),
        cause: handle?.kind === 'run' ? { kind: 'run', ref: handle.ref } : handle?.kind === 'decision' ? { kind: 'decision', ref: handle.ref } : undefined,
        title: workUpdateWords.turnEnded(outcome, waits), detail: said });
      // Put back for someone else to take: nobody is responsible from here on, so the item waits in 待认领 and not in the owner's queue.
      if (input.handoff) {
        item.owner = { kind: 'unclaimed', since: at, reason };
        (item.ownerHistory ??= []).push({ ...item.owner });
        recordWorkEvent(data, { type: 'owner_changed', workId: item.id, actor, source: workActorSource(actor), owner: { kind: 'unclaimed' },
          title: workUpdateWords.ownerNow('unclaimed'), detail: reason });
      }
      return { item, end: { outcome, handle, verdictIds }, decision };
    });
  }
  /** The gate stopped a turn that left this item without an account. `turnGate` counts these until the item's next `turn_ended`. */
  async recordGateBlock(endpoint: string, itemId: string) {
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      return recordWorkEvent(data, { type: 'turn_blocked', workId: item.id, actor: { kind: 'system' }, source: 'external_receipt',
        title: `没交代被拦：${item.title}`, detail: gatePrompt(item.title) });
    });
  }
  /**
   * The gate gives up stopping the Being and asks a person instead: it opens the decision `turnGate` drafted and marks the
   * item as waiting for it, with 人 · 受阻 next to the owner. The owner does not change. This is the account the Being did
   * not give, recorded as a `turn_ended` by the system, so the gate lets the next turn end and the count starts over.
   */
  async escalateGate(endpoint: string, itemId: string) {
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      if (item.closed) throw new WorkError('already_exists', `${closedMessage(item.closed)}已经结束的任务不需要转给人决定。`, 409);
      // The gate writes as the system (S7c 3). The decision it opens still says that the gate made it (`createdBy`), which is how a second call finds it.
      const actor: WorkEventActor = { kind: 'system', id: 'turn-gate', display: '系统' };
      const open = item.waiting?.handle?.kind === 'decision' ? data.decisions!.find(row => row.id === item.waiting!.handle!.ref && row.status === 'open' && row.createdBy === turnGateName) : undefined;
      // Asked once. A second call while the person has not answered returns the same decision.
      if (open) return { item, decision: open };
      const draft = gateDecisionDraft(item.title);
      // The answer goes back to the chat the Being works on this item in.
      const decision = openDecision(data, { ...draft, recommendation: undefined, rule: undefined }, item.id, actor, workScene(data, item.id), undefined, turnGateName);
      const at = Date.now();
      const handle: WorkWaitHandle = { kind: 'decision', ref: decision.id };
      item.waiting = { kind: 'human_decision', detail: '人 · 受阻：连续两轮没交代去向', since: at, handle };
      item.updatedAt = at;
      item.lastEnd = { outcome: 'ask', at, by: actor, reason: draft.question, handle };
      recordWorkEvent(data, { type: 'turn_ended', workId: item.id, actor, source: 'external_receipt', outcome: 'ask', handle, cause: { kind: 'decision', ref: decision.id },
        title: workUpdateWords.turnEnded('ask'), detail: draft.question });
      return { item, decision };
    });
  }
  /**
   * The waits for a time that has come end here, each with an event that wakes the Being. The scheduler tells the Being
   * itself, in the chat, so the event is marked as reported and never goes to Portal.
   */
  async wakeDue(endpoint: string, now: number) {
    // A pure external handle is not a time. Only its fallback `at`, once that time has come and nobody called back, is.
    const due = (item: WorkItem) => {
      const handle = item.waiting?.handle;
      if (!handle) return false;
      if (handle.kind === 'at') return Number(handle.ref) <= now;
      return handle.kind === 'external' && handle.at !== undefined && handle.at <= now;
    };
    if (!(await this.read(endpoint)).items.some(due)) return [];
    return this.update(endpoint, data => data.items.filter(due).map(item => {
      const fallback = item.waiting?.handle?.kind === 'external';
      const ref = item.waiting?.handle?.ref;
      delete item.waiting;
      item.updatedAt = now;
      return recordWorkEvent(data, { type: 'waiting_cleared', at: now, workId: item.id, actor: scheduler, source: 'external_receipt',
        title: fallback ? `等了够久还没有外部回执：${item.title}` : `到点了：${item.title}`,
        ...(fallback ? { detail: `句柄 ${ref} 到了兜底时间，还没有结束回调。` } : {}),
        wake: { class: 'needs_you', sceneId: workScene(data, item.id), at: now } });
    }));
  }
  /**
   * An executor outside Work finished. Every item waiting on this exact ref stops waiting and the Being is woken in the
   * chat the wait was set from. Nothing is woken when no item is waiting on the ref.
   */
  async settleExternal(endpoint: string, ref: string, why: string, now = Date.now()) {
    return this.update(endpoint, data => data.items.filter(item => item.waiting?.handle?.kind === 'external' && item.waiting.handle.ref === ref).map(item => {
      delete item.waiting;
      item.updatedAt = now;
      return recordWorkEvent(data, { type: 'waiting_cleared', at: now, workId: item.id, actor: { kind: 'system', id: 'external' }, source: 'external_receipt',
        title: `外部执行器结束了：${item.title}`, detail: why,
        wake: { class: 'needs_you', sceneId: workScene(data, item.id) } });
    }));
  }
  /** The scheduler handed the Being its next item. `rule` is the line of the order that put it first. */
  async recordScheduleNext(endpoint: string, itemId: string, rule: number, at: number) {
    return this.update(endpoint, data => {
      const item = workItem(data, itemId);
      return recordWorkEvent(data, { type: 'schedule_next', at, workId: item.id, rule, actor: scheduler, source: 'external_receipt',
        title: workUpdateWords.nextUp(item.title), detail: rule ? `排序第 ${rule} 条：${scheduleRules[rule]}` : scheduleRules[rule] });
    });
  }
  /**
   * The scheduler stops handing items over and asks a person: a decision in the Being's chat, and the `budget_stop`
   * event that points at it. Either answer is a person looking, which starts both counts again.
   */
  async stopAutoRun(endpoint: string, question: string, sceneId: string, at: number) {
    return this.update(endpoint, data => {
      const decision = openDecision(data, { question, options: [
        { id: 'continue', label: '接着做', consequence: '计数清零，继续往下排。' },
        { id: 'look', label: '我先看看', consequence: '停着等你。' },
      ], recommendation: undefined, rule: undefined }, undefined, scheduler, sceneId, undefined, schedulerName);
      recordWorkEvent(data, { type: 'budget_stop', at, actor: scheduler, source: 'external_receipt', cause: { kind: 'decision', ref: decision.id }, title: '自己跑到上限，停下等人', detail: question });
      return decision;
    });
  }
}

/**
 * The scheduler and the turn-end gate write as the system (S7c 3): to a reader both are the task service, and neither
 * name means anything to them. Which of the two wrote an update is told by the actor's ID. A decision either of them
 * opens keeps the name it had in `createdBy`, which is a record of who asked and is not shown as a speaker.
 */
const scheduler: WorkEventActor = { kind: 'system', id: 'scheduler', display: '系统' };
const schedulerName = '排程', turnGateName = '回合结束闸';
/** The order the scheduler picks by (D6), by the number a `schedule_next` event carries. Line 3, going on with the item in hand, is not the scheduler's; 0 is no line at all. */
export const scheduleRules: Record<number, string> = { 0: '只有这一件能开工', 1: '有人在等', 2: '优先级高', 4: '到期日早', 5: '创建得早', 6: '编号在前' };
