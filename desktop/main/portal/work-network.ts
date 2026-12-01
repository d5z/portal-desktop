import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rmdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { SceneTask, SceneTaskSnapshot, SubagentStep, SubagentTaskDetail, WorkSnapshot } from '../../shared/types';
import { localFileReference } from '../../shared/local-file';
import type { WorkAgentConnection } from '../../shared/work-executor';
import { normalizeTownDisplay, validTownIdentity } from '../../shared/town-identity';
import { workBuiltInExecutor, workDispatchAgain, workDispatchReply, workFailedRuns, workFailureHeader, workFailureSentence, workNamed, workUnreachable, workGoalRevision, workItemState, workLatestDelivery, workLostReason, workNoCheckStop, workOwnerKinds, workTouches, workPlanVersionHeader, workPlanVersionToken, workSelfExecutor, workSelfRun, workStartButton, workTaskRequirements, workTitleFromMessage, workUiStateOrder, workUnpassedResults, workUpdateWords, workVerdictSummary, workWaitingKinds, workCriterionResults, type WorkDeliveryFile, type WorkEvent, type WorkEventActor, type WorkFailure, type WorkGoal, type WorkGoalRevision, type WorkItem, type WorkItemDraft, type WorkItemFields, type WorkItemView, type WorkLaunch, type WorkOrigin, type WorkProjectRules, type WorkResult, type WorkResultPage, type WorkRule, type WorkWakeupTrigger } from '../../shared/work';
import { WorkProjects, directoryProject } from './work-projects';
import { WorkImports } from './work-imports';
import { gateMessage } from '../../shared/work-gate-message';
import { taskAddChecks, taskChecksCap, taskChecksNextAction, taskChildFields, taskEndOutcomes, taskGoalCommands, taskGoalManual, taskManual, taskSelfEvidenceBytes, taskVerbs, type TaskVerb } from '../../shared/work-task';
import type { WorkDecision, WorkSettingsView, WorkTouchDeclaration } from '../../shared/work';
import { scheduleMessage } from '../../shared/work-schedule-message';
import type { ClientChat } from '../chat/proxy';
import { heldItem, turnGate } from './work-gate';
import { reapGroup } from './work-reap';
import { workHere, type WorkHere } from './work-here';
import { autoRun, schedule } from './work-next';
import { keywordChange, settingChange, workSettings, WorkSettings, type WorkSettingKey } from './work-settings';
import { judgeThreshold, thresholdAsk, touchDeclaration } from './work-threshold';
import { alignCriteria, requireBlockers, requireGoal, setItemGoal, clearWaiting, closedMessage, withdrawThresholdOnStart, managedNativeSessions, nativeSourceScenes, nextWorkDeliveryVersion, recordWorkEvent, workActorName, workActorSource, workGoalOfParent, workScene, WorkError, WorkItems, workItemFields, workModelSelection, workOrigin, workPlanVersion, type PendingWorkResult, type WorkData } from './work-items';
import { archiveRunDirectory, archiveWorkDeliveries, archiveWorkDelivery } from './work-deliveries';
import { TOOL_APPROVAL_TIMEOUT_MS } from '../../shared/security';
import { prepareRunWorkdir, workdirError } from './task-runtime';
import { AgentBridge, mergeProjects } from '../agent-bridge/registry';
import { AgentError, agentNoReply, agentTaskId, agentUnreachable, type AgentTurn, type ErrorNext } from '../agent-bridge/types';

const resultStatuses: Record<WorkResult['status'], string> = { done: '完成', failed: '失败', cancelled: '已取消', interrupted: '中断', timeout: '超时', budget_exhausted: '预算用尽' };

/** What the Being is told about an event. The seq is the one `@work events` reads from; `here` is 我在哪 as the event finds it. */
function wakeEnvelope(event: WorkEvent, here: string) {
  return { id: event.id, seq: event.seq, type: event.type, workId: event.workId, runId: event.runId, deliveryVersion: event.deliveryVersion,
    title: event.title, actor: event.actor, source: event.source,
    // What a person did on the page says which goal or task it was done to, and what was done.
    ...(event.cause?.by === 'human' ? { cause: event.cause } : {}),
    // Only the wake after a person allowed a dispatch that then started a self run. Other envelopes stay as they were.
    ...(event.type === 'decision_made' && event.runId ? { item_id: event.workId, run_id: event.runId, next_step: '直接 @task verify 再 @task end，不用再派发' } : {}),
    here };
}

/** How much of what an executor said when its run failed is kept with the run, in characters: its end, as a result's summary is cut for the Being. */
const workRunErrorCap = 2000;

/**
 * Files a run's result under its item. `late` marks a result of a run that is no longer the item's current one:
 * it is kept as an event and in the run history, but it gives the item no delivery and does not wake anyone.
 * `name` is the executor by the name it has on the page: what it reports itself, that it is done and what it
 * delivered, is said under that name (S7c 3). What the client read off the run record stays the system's.
 */
function recordWorkExecution(data: WorkData, item: WorkItem, result: WorkResult, name: string, late = false) {
  const executions = item.executions ??= [];
  let run = executions.find(row => row.resultId === result.id);
  const finished = !run;
  if (!run) {
    run = { resultId: result.id, taskId: result.taskId, status: result.status, executor: result.executor, at: result.at, planVersion: result.planVersion, goalRevision: result.goalRevision,
      ...(late ? { late: true as const } : {}), ...(result.lost ? { lost: true as const } : {}), ...(result.failure ? { failure: result.failure } : {}),
      ...(result.sideEffectsMayRemain ? { sideEffectsMayRemain: true as const } : {}),
      // A run that did not finish its work keeps what its executor said, so the round can show why. A lost run was called failed by the patrol: nobody said anything.
      ...(result.status !== 'done' && !result.lost && result.summary.trim() ? { error: result.summary.slice(-workRunErrorCap) } : {}) };
    executions.push(run);
  } else {
    run.planVersion ??= result.planVersion;
    run.goalRevision ??= result.goalRevision;
  }
  const delivers = result.status === 'done' && !run.late;
  const delivered = delivers && !run.deliveryVersion;
  if (delivers) {
    run.deliveryVersion ??= nextWorkDeliveryVersion(item);
    if (result.files?.length) run.files = result.files;
    result.deliveryVersion = run.deliveryVersion;
    item.latestDelivery = workLatestDelivery({ executions });
  }
  result.workItemId = item.id;
  const sceneId = result.sceneId || workScene(data, item.id);
  // An item that said it waits for exactly this run stops waiting when the run's result is in.
  if (finished && !late && item.waiting?.handle?.kind === 'run' && item.waiting.handle.ref === result.taskId)
    clearWaiting(data, item, { kind: 'system', id: result.executor }, `等的执行结束了：${resultStatuses[result.status]}`);
  const event = { workId: item.id, runId: result.taskId, deliveryVersion: run.deliveryVersion, actor: { kind: 'system', id: result.executor }, cause: { kind: 'run', ref: result.id } } as const;
  /** The executor's own report is said by the executor, under the name it has on the page. */
  const reported = { ...event, actor: { ...event.actor, display: name }, source: 'self_report' } as const;
  const summary = (result.sideEffectsMayRemain ? `${result.summary && `${result.summary}。`}${workUpdateWords.mayStillRun}` : result.summary).slice(0, 300);
  // "Done" is the executor's own claim until someone checks it, and a failure it answered is its own word too (S7d 5).
  // A run the patrol called lost said nothing: that one, and a run that was stopped or ran out of time or budget, is read from the run record.
  const own = result.status === 'done' || (result.status === 'failed' && !result.lost);
  if (finished) recordWorkEvent(data, { ...(own ? reported : { ...event, source: 'external_receipt' as const }), type: 'run_finished',
    title: `执行结束：${resultStatuses[result.status]}`, detail: late ? `这是较早一次执行的迟到结果，任务状态没有变。${summary}` : summary || undefined,
    // What is known of the failure from a field: the patrol called the run lost, or the executor's record says it is not signed in. Nothing an executor said is read for this.
    ...(result.failure ? { failure: result.failure } : {}),
    wake: !late && result.status !== 'done' && result.status !== 'cancelled' ? { class: 'failure', sceneId } : undefined });
  if (delivered) recordWorkEvent(data, { ...reported, type: 'delivery_ready',
    title: `成果就绪：第 ${run.deliveryVersion} 版${run.files?.length ? `，${run.files.length} 个文件` : ''}`, detail: result.filesNote, wake: { class: 'delivery_ready', sceneId } });
}

/**
 * The item's run has its result, so the item no longer waits on it. `activeRun` is present exactly while a started run's
 * result is still out; the run is kept as `settledRun`, the one a later result is compared with.
 */
function settleRun(item: WorkItem) {
  item.settledRun = item.activeRun;
  delete item.activeRun;
  item.updatedAt = Date.now();
}

/** Starting work needs something to check the result against, and an item that has ended does not start again. Every way a run starts comes through here. */
function requireStartable(item: WorkItem) {
  if (item.closed) throw new WorkError('already_exists', closedMessage(item.closed), 409);
  if (!item.criteria?.length) throw new WorkError('forbidden_boundary', '这件事还没有检查项，先用 @task note 加至少一条再开工。', 409,
    { next_action: `先用 ${taskAddChecks(item.id)} 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」`, retryable: false });
}

/** A run of the item is still out, so another one does not start. The answer names the run and how to look at it. */
function runStillOut(itemId: string, taskId: string) {
  return new AgentError('已有运行尚未结束。', 409, workSelfRun(taskId)
    ? { next_action: `这件任务你自己正在做（${taskId}）。先用 @task end 交代它的去向，再派给执行器`, retryable: true }
    : { next_action: `等 ${taskId} 的回报再派：用 @work results ${itemId} 看它交回了什么，用 @work ${taskId} 看它做到哪了`, retryable: true });
}

/** What the last collected run left behind: a delivery to look at, a failure to redo, or nothing when no run has ended. */
function lastRound(item: WorkItem): 'delivered' | 'failed' | undefined {
  const run = (item.executions || []).filter(row => !row.late).sort((a, b) => a.at - b.at).at(-1);
  const delivery = workLatestDelivery(item);
  if (run && Object.hasOwn(workFailedRuns, run.status) && (!delivery || delivery.at <= run.at)) return 'failed';
  return delivery ? 'delivered' : undefined;
}

/** A launch that is known not to have started a run. `rule` names the automatic rule that asked for it. */
function recordLaunchFailure(data: WorkData, item: WorkItem, reason: string, executor?: string, rule?: 'handoff' | 'wakeup', failure?: WorkFailure) {
  recordWorkEvent(data, { type: 'run_failed_to_start', workId: item.id, actor: { kind: 'system', id: executor }, source: 'external_receipt',
    cause: rule && { kind: 'system', ref: rule }, title: `没能开始执行：${item.title}`, detail: reason, ...(failure ? { failure } : {}) });
}

/**
 * What a route answered that the client knows of the failure for itself: it could not reach the executor, or the
 * executor did not answer in time. The answer carries a header for it that only the task service sets, where its own
 * connection failed or its own wait ran out (`AgentError.failure`, Portal's capability files, the request to Portal).
 * What the answer says is not read. `name` is the executor by the name it has on the page.
 */
function answerFailure(response: Response, name?: string): WorkFailure | undefined {
  const kind = response.headers.get(workFailureHeader);
  return kind === 'executor_unreachable' ? workUnreachable : kind === 'executor_no_reply' ? { kind, ...(name ? { executor: name } : {}) } : undefined;
}
/** The same of an error that was thrown. */
const errorFailure = (error: unknown, name?: string): WorkFailure | undefined => error instanceof AgentError && error.failure
  ? { ...error.failure, ...(error.failure.kind === 'executor_no_reply' && name ? { executor: name } : {}) } : undefined;
/** What a refused start said: the sentence of an answer `{ error }`, or the answer as it came. */
function answerSaid(text: string) {
  try { const { error } = JSON.parse(text); if (typeof error === 'string') return error; } catch { /* not ours */ }
  return text;
}
/** What the update of a start says that never got to a run: the reader's sentence first, then what the client saw fail. */
const failureReason = (failure: WorkFailure, said: string) => `${workFailureSentence(failure)}。${said}`;

/** A file-system failure said as what happened and where. Stores write `<file>.tmp` first, which tells a refused write from a refused read. */
function fileFailure({ code, path: file, syscall }: NodeJS.ErrnoException) {
  const where = file ? `：${file}` : '';
  if (code === 'ENOENT') return `找不到文件或目录${where}`;
  if (code !== 'EACCES' && code !== 'EPERM') return;
  if (['scandir', 'stat', 'lstat', 'realpath', 'access'].includes(syscall || '')) return `没有读取权限${where}`;
  return syscall === 'open' && !file?.endsWith('.tmp') ? `没有权限打开${where}` : `没有写权限${where}`;
}

/** What a Being is told of a dispatch that did not start because the executor could not be reached or did not answer: a code of its own, and that sending it again later can work (S7d 2). */
const notStarted = (failure: WorkFailure, message: string, status: number) =>
  new WorkError(failure.kind as 'executor_unreachable' | 'executor_no_reply', message, status, { next_action: workDispatchAgain, retryable: true });

/** Any failure as the answer a task endpoint gives: `{ ok: false, error: { code, message }, next_action?, retryable? }`. */
function workFailure(error: unknown) {
  const { message } = error as Error;
  return error instanceof WorkError ? error
    : error instanceof AgentError && error.failure ? notStarted(error.failure, message, error.status)
    : error instanceof AgentError ? new WorkError(error.status === 400 ? 'invalid_argument' : error.status === 404 ? 'not_found' : 'unspecified', message, error.status, error.next)
    : new WorkError('unspecified', fileFailure(error as NodeJS.ErrnoException) || message, 500);
}

/**
 * A refusal a route answered, as the error it was. Ours say `error` as a sentence or as `{ code, message }`, with
 * `next_action` and `retryable` beside it. An executor's own answer is anything, and is kept as the message.
 */
async function routeFailure(response: Response) {
  const text = await response.text();
  let body: ({ error?: string | { code: WorkError['code']; message: string } } & ErrorNext) | null = null;
  try { body = JSON.parse(text); } catch { /* an executor's own words */ }
  // What a refused dispatch names beside the sentence, the keywords that were found or the decision that was opened, is kept in the order it was said.
  const next = body?.next_action === undefined ? undefined : { ...(body.hits ? { hits: body.hits } : {}), ...(body.decision_id ? { decision_id: body.decision_id } : {}), next_action: body.next_action, retryable: body.retryable };
  const failure = answerFailure(response);
  if (failure) return notStarted(failure, typeof body?.error === 'string' ? body.error : text.slice(0, 300), response.status);
  return body && typeof body.error === 'object' ? new WorkError(body.error.code, body.error.message, response.status, next)
    : new AgentError(typeof body?.error === 'string' ? body.error : text.slice(0, 300), response.status, next);
}

/** The checks of `@task note` and of a child of `@task plan`: an array, one check each, kept as written. Left out, there are none. */
function taskChecks(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new WorkError('invalid_argument', 'checks 只收数组：一条检查项一个元素。', 400, { next_action: taskChecksNextAction, retryable: false });
  if (value.length > taskChecksCap || !value.every(text => typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= 400))
    throw new WorkError('invalid_argument', `checks 最多 ${taskChecksCap} 条，每条是一句不超过 400 字节的文字。`, 400, { next_action: taskChecksNextAction, retryable: false });
  return (value as string[]).map(text => text.trim());
}

/** What a Being is told when it starts a run it does itself. */
const workSelfReply = '这一次由你自己做，没有执行器在跑。做完或放下时用 @task end 交代去向，这次执行跟着结束。';

function rootTaskId(taskId: string, tasks: Map<string, SceneTask>) {
  let task = tasks.get(taskId);
  while (task?.parentTaskId && tasks.has(task.parentTaskId)) task = tasks.get(task.parentTaskId);
  return task?.id || taskId;
}

const workSessionPath = /^\/api\/work\/sessions\/((?:sub_|agent_)[a-zA-Z0-9_-]{1,160})$/;
const workGoalPath = /^\/api\/work\/goals(?:\/(goal_[0-9a-f-]{36}))?$/;
const workProjectPath = /^\/api\/subagent\/projects(?:\/[a-zA-Z0-9_-]{1,160})?$/;
const workAgentPath = /^\/api\/work\/agents(?:\/([a-z][a-z0-9-]*)(\/connect)?)?$/;
const workTaskPath = /^\/api\/work\/(?:events(?:\/read)?|gate|settings(?:\/revert|\/keywords)?|decisions(?:\/(decision_[0-9a-f-]+)\/(decide|defer))?|items\/(work_[0-9a-f-]+)\/(owner|waiting|criteria|verdicts|deliveries|complete|cancel|end|reopen)|rules(?:\/(rule_[0-9a-f-]+)(?:\/(revoke))?)?)$/;

function workCommandPayload(raw: string) {
  const json = raw.trim();
  const value = JSON.parse(json.startsWith("'") && json.endsWith("'") ? json.slice(1, -1) : json);
  const payload = typeof value === 'string' ? JSON.parse(value) : value;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new AgentError('请在 Work 命令后传入 JSON 对象。', 400);
  return payload;
}

/**
 * What a Being may no longer do to an executor directly (D10, S5c 交回后的第 2 条). Each of these started a run, or told one
 * what to do, with no item under it, no threshold in front of it and no event after it: a way round the five actions.
 * A person does all four from the page as before. `message` is for the person, `next_action` is for the Being.
 */
const workSideDoors = {
  start: { message: `这次没有开工：Being 想不经过任务、直接让执行器开工，这条路已经关了。活要先记成任务再派出去；你这边不用做什么，想自己开工可以在任务上点「${workStartButton(false)}」。`,
    next_action: '先记成任务：@task note {"title":"…","checks":["…"]}，再派出去：@task dispatch {"item_id":"<上一步返回的 id>","executor":"<执行器>","instruction":"…"}' },
  send: { message: '这句话没有送到执行器：Being 想不经过任务、直接接着上一轮往下说，这条路已经关了。要接着做得再派一轮；你这边不用做什么，想自己补一句可以打开那次会话直接说。',
    next_action: '等这一轮交回后再派一轮，把要补的话写进 instruction：@task dispatch {"item_id":"…","executor":"<执行器>","instruction":"…"}。成果已经交了又要改的，先 @task verify {"item_id":"…","check":1,"result":"return","evidence":"…"}' },
  steer: { message: '这句话没有送到执行器：Being 想不经过任务、直接给正在做的这一轮改方向，这条路已经关了。要改方向得停掉再派一轮；你这边不用做什么，想自己补一句可以打开那次会话直接说。',
    next_action: '先停掉这一轮：@work cancel {"task_id":"…"}，再派一轮，把新的方向写进 instruction：@task dispatch {"item_id":"…","executor":"<执行器>","instruction":"…"}' },
  retry: { message: `这次没有重试：Being 想不经过任务、直接让执行器把上一轮再做一遍，这条路已经关了。要再做一遍得再派一轮；你这边不用做什么，想自己再做一遍可以在任务上点「${workStartButton(true)}」。`,
    next_action: '再派一轮就是重试：@task dispatch {"item_id":"…","executor":"<执行器>","instruction":"…"}' },
} as const;
/** The commands that are one request to a route of this client, each with the method and the route it goes to (`routed`). */
const workRoutedCommands = {
  'create-goal': ['POST', '/api/work/goals'], 'update-goal': ['PATCH', '/api/work/goals'], 'link-project': ['PATCH', '/api/subagent/projects'],
  archive: ['PATCH', '/api/work/goals'], unarchive: ['PATCH', '/api/work/goals'], delete: ['DELETE', '/api/work/goals'],
  create: ['POST', '/api/work/items'], update: ['PATCH', '/api/work/items'], note: ['POST', '/api/work/items'],
  artifact: ['POST', '/api/work/items'], deliver: ['POST', '/api/work/items'], automate: ['POST', '/api/work/items'], decline: ['PATCH', '/api/work/items'],
} as const;

const workSideDoor = (door: keyof typeof workSideDoors) => new WorkError('forbidden_boundary', workSideDoors[door].message, 403, { next_action: workSideDoors[door].next_action, retryable: false });

/** The turn-end gate writes as the system (S7c 3). Its ID tells its updates from the scheduler's and the threshold's. */
const turnGateActor: WorkEventActor = { kind: 'system', id: 'turn-gate', display: '系统' };

const unsupportedWake = '这个 Portal 只接收 Codex 和 DeepSeek 的执行结果，这条动态没法主动告诉 Being。Being 下次读动态的时候能看到。';

type RunVersions = Pick<WorkResult, 'planVersion' | 'goalRevision'>;
type LaunchTransport = RunVersions & { key?: string;
  /** The Work item this launch belongs to. Portal returns it with the run's result so a late report finds its item. */
  workId?: string; onCreated?: (nativeId: string) => Promise<void>; onPortalSend?: (admission?: string) => Promise<void>;
  /** The empty directory this client made for an isolated run. It is not a project and does not become one. */
  runDirectory?: string };

/** Work reads the existing ledger; writes go to the selected Portal's bounded HTTP API. */
export class WorkNetwork {
  bridge?: AgentBridge;
  readTasks!: () => Promise<SceneTaskSnapshot>;
  readDetails!: (endpoint: string, ids: string[]) => Promise<SubagentTaskDetail[]>;
  chooseProject!: (suggestedDirectory?: string) => Promise<string | null>;
  /** Closes the folder chooser add-project opened. Absent where there is no window to close. */
  cancelProjectChoice?: () => void;
  log: (context: string, detail: string) => void = () => {};
  sceneIds: () => string[] = () => [];
  sceneLabel: (id: string) => string = id => id;
  /** The clock the scheduler reads: the hours a Being ran on its own, and whether a wait for a time has come. */
  now: () => number = Date.now;
  /** The chat proxy's own voice in a chat of this Being, for what the scheduler says outside a turn. Without it nothing is said there. */
  chat?: (endpoint: string, sceneId: string, person?: boolean) => ClientChat;
  private settings: WorkSettings;
  private projects: WorkProjects;
  private imports: WorkImports;
  private items: WorkItems;
  private runsDirectory: string;
  private startingItems = new Map<string, string | undefined>();
  /** What the person last said in each chat, by endpoint and scene, for the turn that follows it. `@task note` takes the origin of a new task from it. */
  private said = new Map<string, string>();
  /**
   * When each run that is out last showed a step, by run ID. Kept in memory only: after a restart the first collection
   * reads it again. A built-in run has no submission time on record, so it is counted from when this process first saw it out.
   */
  private seen = new Map<string, number>();
  /** How long add-project waits for the folder chooser before it closes the window and says nothing was registered. */
  projectChoiceWait = TOOL_APPROVAL_TIMEOUT_MS;
  private wakes: Promise<void> = Promise.resolve();
  private lostWakes: Promise<void> = Promise.resolve();
  /** The built-in runs Portal asked about (`interrupted`) and was answered `tell`: Portal reports them to the Being, so nothing about their loss is said from here. */
  private portalTells = new Set<string>();
  private collecting?: Promise<void>;
  private processingResults?: Promise<void>;
  private contexts = new Map<string, { endpoint: string; taskId: string; text: string; expires: number }>();
  private contextPage(snapshot: string, offset: number, endpoint: string) {
    const saved = this.contexts.get(snapshot);
    if (!saved || saved.endpoint !== endpoint || saved.expires < Date.now()) throw new Error('上下文快照已过期，请重新读取任务。');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= saved.text.length) throw new Error('上下文页码无效。');
    const content = saved.text.slice(offset, offset + 12000);
    const nextOffset = offset + content.length;
    return JSON.stringify({ task_id: saved.taskId, snapshot, format: 'json', offset, totalCharacters: saved.text.length, content, next: nextOffset < saved.text.length ? `@work context ${JSON.stringify({ snapshot, offset: nextOffset })}` : null, note: '按 offset 顺序拼接 content 得到完整 JSON；继续读取 next，直到 next 为 null。快照保留 10 分钟。' });
  }
  private resultPage(results: WorkResult[], before?: string | null): WorkResultPage {
    const ordered = [...results].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    const offset = before ? ordered.findIndex(row => row.id === before) + 1 : 0;
    const entries = ordered.slice(offset, offset + 50);
    return { entries, next: offset + entries.length < ordered.length ? entries.at(-1)!.id : '',
      unread: results.filter(row => !row.read).length };
  }
  private launchStatus(endpoint: string, item: WorkItem, lookup?: string) {
    const launch = lookup ? item.launches?.find(row => row.id === lookup) : item.launches?.at(-1);
    const active = this.startingItems.get(endpoint + ':' + item.id);
    const existing = (!launch && !lookup) || (lookup === 'initial' && (!launch || launch.status === 'failed')) ? item.runIds.at(-1) : undefined;
    const taskId = launch?.taskId || existing;
    const status = launch?.status === 'starting' && active !== launch.id ? 'unconfirmed'
      : existing ? 'started' : launch?.status || 'not_started';
    return { work_id: item.id, request_id: launch?.id, status, task_id: taskId, error: launch?.error,
      executor: launch?.recovery?.executor || item.executor || undefined };
  }
  constructor(private shellURL: () => string, private runtime: () => { directory: string; pid?: number; endpoint: string }, private fetcher: typeof fetch = fetch, private projectDirectory = path.join(runtime().directory, 'work-projects')) {
    this.projects = new WorkProjects(projectDirectory);
    this.imports = new WorkImports(path.join(projectDirectory, 'imports'));
    this.items = new WorkItems(path.join(projectDirectory, 'items'), endpoint => this.projects.list(endpoint));
    this.settings = new WorkSettings(path.join(projectDirectory, 'settings'));
    this.runsDirectory = path.join(runtime().directory, 'runs');
  }
  /** Whether a directory is one that an isolated run was given. */
  private async isolatedRun(directory: string) {
    const root = await realpath(this.runsDirectory).catch(() => undefined);
    return !!root && directory !== root && !!directoryProject([{ directory: root }], directory);
  }
  matches(pathname: string) { return pathname === '/api/work/imports' || workTaskPath.test(pathname) || workAgentPath.test(pathname) || workSessionPath.test(pathname) || workGoalPath.test(pathname) || workProjectPath.test(pathname) || /^\/api\/work\/(?:items(?:\/work_[0-9a-f-]+(?:\/(?:dispatch|runs|notes|artifacts|automation|assignee))?)?|results(?:\/read)?)$/.test(pathname) || /^\/api\/subagent\/tasks(?:\/(?:sub_|agent_)[a-zA-Z0-9_-]{1,160}(?:\/(?:messages|cancel|steer|retry))?)?$/.test(pathname); }
  async snapshot(): Promise<WorkSnapshot> {
    const snapshot = await this.readTasks();
    const [selection, data, { graceMinutes }] = await Promise.all([this.imports.read(snapshot.endpoint), this.items.read(snapshot.endpoint), this.settings.read(snapshot.endpoint)]);
    const taskIds = managedNativeSessions(data);
    for (const id of selection.taskIds) taskIds.add(id);
    const external = await this.bridge?.snapshot([...taskIds]);
    const projectIds = new Set(selection.projectIds);
    const tasks = external?.tasks.filter(task => taskIds.has(task.id)) || [];
    for (const task of tasks) if (task.projectId) projectIds.add(task.projectId);
    // A native executor calls every directory it ran in a project, and names it after the folder. The empty directory of
    // an isolated run is named by an ID and is no project of the person's, so it is not listed as one.
    const runRoots = [this.runsDirectory, await realpath(this.runsDirectory).catch(() => undefined)].filter((root): root is string => !!root);
    const ownRun = (directory: string) => runRoots.some(root => directory !== root && !!directoryProject([{ directory: root }], directory));
    const projects = mergeProjects(await this.projects.list(snapshot.endpoint), external?.projects.filter(project => projectIds.has(project.id) && !ownRun(project.directory)) || []);
    const associated = nativeSourceScenes(data);
    const items = data.items.map(item => {
      const launch = item.launches?.at(-1);
      return this.itemView(snapshot.endpoint, launch?.status === 'starting' && this.startingItems.get(snapshot.endpoint + ':' + item.id) !== launch.id
        ? { ...item, launches: [...item.launches!.slice(0, -1), { ...launch, status: 'unconfirmed' as const }] } : item, data, graceMinutes);
    });
    const internalReady = !!snapshot.subagentReady;
    const runtime = this.runtime();
    const workCapability = internalReady && snapshot.endpoint === runtime.endpoint ? await this.portalCapability(runtime).catch(() => undefined) : undefined;
    return { ...snapshot, items, goals: data.goals || [], removedItemRunIds: data.removedItemRunIds, hiddenProjectSessionIds: data.hiddenProjectSessionIds, results: this.resultPage(data.results),
      agents: [{ id: 'internal', name: '内置 Subagent', available: internalReady, canExecute: internalReady,
        ...(workCapability?.images === true ? { capabilities: { attachments: 'image' as const } } : {}) }, ...(external?.agents || [])], projects,
      tasks: [...snapshot.tasks, ...tasks].map(task => ({ ...task, sceneId: task.sceneId || associated.get(task.id) || '',
        projectId: projects.find(project => project.directory === external?.projects.find(native => native.id === task.projectId)?.directory)?.id || (task.workdir ? directoryProject(projects, task.workdir)?.id : undefined) })) };
  }
  collectResults() {
    const runtime = this.runtime();
    if (!runtime.endpoint) return Promise.resolve();
    return this.refreshResults(runtime).then(() => {
      return this.processingResults ??= this.publishResults(runtime).finally(() => { this.processingResults = undefined; });
    });
  }
  private refreshResults(runtime: ReturnType<WorkNetwork['runtime']>) {
    if (this.collecting) return this.collecting;
    this.collecting = this.collect(runtime).finally(() => { this.collecting = undefined; });
    return this.collecting;
  }
  private async collect(runtime: ReturnType<WorkNetwork['runtime']>) {
    const { endpoint } = runtime;
    const internal = await this.readTasks();
    if (internal.endpoint !== endpoint) return;
    // Match a newly completed run against ownership saved before its dispatch.
    const data = await this.items.read(endpoint);
    // A run that was called lost is still watched: its result may yet come in, late.
    const watched = [...data.pending, ...(data.lost || [])];
    const visibleNative = watched.length ? (await this.bridge?.snapshot(watched.map(row => row.taskId)))?.tasks || [] : [];
    const results: WorkResult[] = [];
    const known = new Set(data.results.map(row => row.id));
    const uncollected = internal.tasks.filter(task => task.endedAt && task.endedAt >= data.since && !known.has(task.id));
    const completed = uncollected.filter(task => task.status === 'done').slice(0, 200);
    const details = completed.length ? await this.readDetails(endpoint, completed.map(task => task.id)).catch(() => []) : [];
    const byTask = new Map(details.map(detail => [detail.taskId, detail]));
    for (const task of uncollected) {
      const detail = byTask.get(task.id);
      if (!this.resultStatus(task.status) || (task.status === 'done' && !detail)) continue;
      const summary = task.error || detail?.steps.filter(step => step.kind === 'message').at(-1)?.output || '';
      results.push({ id: task.id, taskId: task.id, sceneId: task.sceneId, executor: 'internal', status: task.status, title: task.brief || '内置 Subagent', summary, at: task.endedAt!,
        ...(task.sideEffectsMayRemain ? { sideEffectsMayRemain: true as const } : {}) });
    }
    const finished = new Set<string>();
    const nativeSubmissions = new Map<string, number>();
    /** Results of runs that had already been called lost. */
    const afterLoss = new Set(results.filter(result => data.results.some(row => row.lost && row.taskId === result.taskId)).map(result => result.id));
    for (const pending of watched) {
      const task = visibleNative.find(row => row.id === pending.taskId);
      // The running turn may be newer than the receipt we need to collect.
      if (!task || (!this.resultStatus(task.status) && (!pending.expectedTurn || task.activeTurnId === pending.expectedTurn))) continue;
      const detail = await this.detail(task, endpoint).catch(() => undefined);
      const turn = detail?.turns?.slice().reverse().find(({ task: run, steps }) => pending.expectedTurn
        ? run.id === pending.expectedTurn
        : steps.some(step => step.kind === 'started' && (pending.requestId
          ? step.requestId === pending.requestId
          : step.at >= pending.submittedAt - 1000 && step.input === pending.message)));
      if (!turn || !this.resultStatus(turn.task.status)) continue;
      finished.add(pending.taskId + ':' + pending.submittedAt);
      if (known.has(turn.task.id)) continue;
      known.add(turn.task.id);
      nativeSubmissions.set(turn.task.id, pending.submittedAt);
      if (data.lost?.includes(pending)) afterLoss.add(turn.task.id);
      results.push({ id: turn.task.id, taskId: task.id, sceneId: pending.sceneId, executor: task.executor!, planVersion: pending.planVersion, goalRevision: pending.goalRevision,
        status: turn.task.status, title: task.brief || task.executor!, at: turn.task.endedAt || Date.now(),
        summary: turn.task.error || turn.steps.filter(step => step.kind === 'message').at(-1)?.output || '',
        // Why it failed, where the executor's adapter read that in a field of the run's record. The words of the summary are not read for it.
        ...(turn.task.failure ? { failure: turn.task.failure } : {}) });
    }
    const { graceMinutes } = await this.settings.read(endpoint);
    const out = data.pending.filter(row => !finished.has(row.taskId + ':' + row.submittedAt));
    // What a run last showed is read again once what is known of it is older than half the grace period, so a run that is still working is never called lost.
    for (const pending of out) {
      const task = visibleNative.find(row => row.id === pending.taskId);
      if (!task || this.now() - Math.max(pending.submittedAt, this.seen.get(pending.taskId) || 0) <= graceMinutes * 30_000) continue;
      const detail = await this.detail(task, endpoint).catch(() => undefined);
      const shown = Math.max(0, ...(detail?.turns?.flatMap(turn => turn.steps) || detail?.steps || []).map(step => step.at));
      if (shown > (this.seen.get(pending.taskId) || 0)) this.seen.set(pending.taskId, shown);
    }
    // A run that showed nothing for the whole grace period is lost (D8). What it left running is stopped first; then the failure is written down, once.
    const lost = data.items.flatMap(item => this.lostRun(item, data, graceMinutes) || []).filter(row => out.includes(row));
    for (const pending of lost) {
      const [, executor, nativeId] = /^agent_([^_]+)_(.+)$/.exec(pending.taskId)!;
      const remains = await this.stopLost(executor, nativeId);
      const id = `${pending.taskId}:lost-${pending.submittedAt}`;
      nativeSubmissions.set(id, pending.submittedAt);
      results.push({ id, taskId: pending.taskId, sceneId: pending.sceneId, executor, planVersion: pending.planVersion, goalRevision: pending.goalRevision,
        status: 'failed', title: visibleNative.find(row => row.id === pending.taskId)?.brief || '失联的执行', at: this.now(), summary: workLostReason(graceMinutes), lost: true, failure: workUnreachable,
        ...(remains ? { sideEffectsMayRemain: true as const } : {}) });
    }
    // A built-in run is counted the same way, from what Portal last wrote down of it. While Portal cannot be read nothing new
    // shows and the count goes on. Its processes are Portal's to stop, so none is signalled from here and nothing is known to be gone.
    for (const item of data.items) {
      const id = item.activeRun?.taskId;
      if (!id?.startsWith('sub_') || !this.awaitingResult(item, data) || results.some(result => result.taskId === id)) continue;
      const task = internal.tasks.find(row => row.id === id);
      const last = this.seen.get(id) ?? this.now();
      this.seen.set(id, last);
      if (task && this.now() - last > graceMinutes * 30_000) {
        const [detail] = await this.readDetails(endpoint, [id]).catch(() => []);
        this.seen.set(id, Math.max(last, ...(detail?.steps || []).map(step => step.at)));
      }
      if (this.lostBuiltIn(item, data, graceMinutes)) results.push({ id: `${id}:lost`, taskId: id, sceneId: task?.sceneId || workScene(data, item.id) || '', executor: 'internal', status: 'failed', title: task?.brief || '失联的执行', at: this.now(),
        summary: workLostReason(graceMinutes), lost: true, failure: workUnreachable, sideEffectsMayRemain: true });
    }
    const runs = new Map([...internal.tasks, ...visibleNative].map(task => [task.id, task]));
    if (results.some(result => result.status === 'done')) {
      const projects = await this.projects.list(endpoint);
      await Promise.all(results.filter(result => result.status === 'done').map(async result => {
        const root = rootTaskId(result.taskId, runs);
        const session = runs.get(root)?.session;
        const item = data.items.find(row => row.runIds.includes(root) || row.launches?.some(launch => {
          const recovery = launch.recovery;
          return recovery && (recovery.executor === 'internal' ? session === `work-${recovery.key}`
            : recovery.nativeId && root === agentTaskId(recovery.executor, recovery.nativeId));
        }));
        const workdir = runs.get(root)?.workdir;
        if (item && workdir && await this.isolatedRun(workdir)) {
          // The run had this directory to itself, so the files in it are the delivery.
          try {
            const { files, omitted } = await archiveRunDirectory(path.join(this.projectDirectory, 'deliveries'), workdir);
            if (files.length) result.files = files;
            if (omitted) result.filesNote = `另有 ${omitted} 个文件没有收进清单（最多收 200 个，单个文件不超过 32 MB）。运行目录：${workdir}`;
          } catch (error) {
            result.filesNote = `没能读取运行目录 ${workdir}：${(error as Error).message}`;
          }
          return;
        }
        const directory = projects.find(row => row.id === item?.projectId)?.directory || runs.get(result.taskId)?.workdir;
        if (!item || !directory) return;
        const files = await archiveWorkDeliveries(path.join(this.projectDirectory, 'deliveries'), directory, result.summary);
        if (files.length) result.files = files;
      }));
    }
    // A result is of the item's current run when it is that run or one of its sub-runs. Anything else arrived late.
    const ofCurrentRun = (item: WorkItem, result: WorkResult) => {
      const active = item.activeRun ?? item.settledRun;
      if (!active) return rootTaskId(result.taskId, runs) === item.runIds.at(-1);
      if (result.taskId === active.taskId) return active.submittedAt === undefined || nativeSubmissions.get(result.id) === active.submittedAt;
      for (let task = runs.get(result.taskId); task?.parentTaskId; task = runs.get(task.parentTaskId)) if (task.parentTaskId === active.taskId) return true;
      return false;
    };
    if (results.length || finished.size) await this.items.update(endpoint, current => {
      const recorded = new Set(current.results.map(row => row.id));
      for (const result of results) {
        if (recorded.has(result.id)) continue;
        const root = rootTaskId(result.taskId, runs);
        // A lost follow-up of a built-in run cannot be traced to the item's first run while Portal's ledger cannot be read. It is the item's current run.
        const owner = current.items.find(row => row.runIds.includes(root)) || (result.lost ? current.items.find(row => row.activeRun?.taskId === result.taskId) : undefined);
        if (owner) {
          result.planVersion ??= owner.runPlans?.[result.taskId];
          if (result.executor === 'internal') result.goalRevision ??= owner.runGoals?.[result.taskId];
          recordWorkExecution(current, owner, result, this.executorName(result.executor), afterLoss.has(result.id) || !ofCurrentRun(owner, result));
        }
        current.results.push(result);
      }
      // A lost run leaves `pending`, so nothing waits for it any more, and stays watched in `lost` until its result comes in.
      const still = (row: PendingWorkResult) => !finished.has(row.taskId + ':' + row.submittedAt);
      const gone = (row: PendingWorkResult) => lost.some(other => other.taskId === row.taskId && other.submittedAt === row.submittedAt);
      if (current.lost || lost.length) current.lost = [...(current.lost || []).filter(still), ...current.pending.filter(gone)];
      current.pending = current.pending.filter(row => still(row) && !gone(row));
      for (const item of current.items) {
        const active = item.activeRun;
        if (active && results.some(result => result.taskId === active.taskId && (active.submittedAt === undefined || nativeSubmissions.get(result.id) === active.submittedAt)))
          settleRun(item);
      }
    });
    for (const row of [...watched.filter(row => finished.has(row.taskId + ':' + row.submittedAt)), ...lost]) this.seen.delete(row.taskId);
    for (const result of results) if (result.executor === 'internal') this.seen.delete(result.taskId);
  }
  /**
   * Whether the item's built-in run is lost: nothing new of it was seen for longer than the grace period (D8). Like
   * `lostRun` this is read every time, and `collect` is what writes the failure down.
   */
  private lostBuiltIn(item: WorkItem, data: WorkData, graceMinutes: number) {
    const id = item.activeRun?.taskId;
    const last = id?.startsWith('sub_') && this.awaitingResult(item, data) ? this.seen.get(id) : undefined;
    return last !== undefined && this.now() - last > graceMinutes * 60_000;
  }
  /**
   * The pending row of the item's native run, when that run is lost: nothing was seen of it for longer than the grace
   * period (D8), counted from the newer of its submission and the last step its executor showed. This is read every
   * time and stored nowhere; `collect` is what writes the failure down.
   */
  private lostRun(item: WorkItem, data: WorkData, graceMinutes: number) {
    const active = item.activeRun;
    const pending = active?.taskId.startsWith('agent_') ? data.pending.filter(row => row.taskId === active.taskId
      && (active.submittedAt === undefined || row.submittedAt === active.submittedAt)).at(-1) : undefined;
    return pending && this.now() - Math.max(pending.submittedAt, this.seen.get(pending.taskId) || 0) > graceMinutes * 60_000 ? pending : undefined;
  }
  /**
   * Stops what a lost run left running, as far as that can be known, and answers whether something of it may still be
   * running. The executor's own stop comes first. A process group is killed only when the executor says it started
   * that group for this one run (`runGroup`); a process that serves other runs too is never touched. With no such
   * group the executor's stop is all there is: when it was refused, nothing was stopped.
   */
  private async stopLost(executor: string, nativeId: string) {
    const adapter = this.bridge!.adapter(executor);
    const stopped = await adapter.cancel(nativeId).then(() => true, () => false);
    this.bridge!.invalidate();
    const group = adapter.runGroup?.(nativeId);
    return group === undefined ? !stopped : reapGroup(group);
  }
  private async publishResults(runtime: ReturnType<WorkNetwork['runtime']>) {
    const { endpoint } = runtime;
    if (this.runtime().endpoint !== endpoint) return;
    await this.publishLost(endpoint);
    await this.dispatchRules(endpoint);
    const { results, events = [] } = await this.items.read(endpoint);
    const scheduled = results.filter(row => row.executor !== 'internal' && row.status !== 'cancelled' && !row.delivered &&
      (!row.delivery || (row.delivery.retryAt !== undefined && row.delivery.retryAt <= Date.now()))).slice(0, 10);
    const eventsSupported = scheduled.length ? (await this.portalCapability(runtime).catch(() => undefined))?.events === true : false;
    const deliveries = await Promise.all(scheduled.map(async result => {
      // This report is also what wakes the Being for the run's delivery or failure, so the event rides on it instead of a second report.
      const event = events.find(row => row.wake && !row.wake.at && row.cause?.kind === 'run' && row.cause.ref === result.id);
      const payload = { task_id: result.taskId, event_id: result.id, scene_id: result.sceneId, executor: result.executor,
        title: result.title.slice(0, 200), status: result.status, summary: result.summary.slice(-2000), ...(event && eventsSupported ? { event: wakeEnvelope(event, await this.wakeHere(endpoint, event)) } : {}) };
      const response = await this.portalRequest(runtime, '/api/subagent/results', payload, AbortSignal.timeout(30_000), {}).catch(() => undefined);
      const status = response?.status;
      const retry = status === undefined || status >= 500 || status === 408 || status === 409 || status === 429;
      const error = status ? `回执送达失败（HTTP ${status}）` : '无法连接 Portal 回执接口';
      return { id: result.id, eventId: event?.id, delivered: !!response?.ok, delivery: response?.ok ? undefined : { error, retryAt: retry ? Date.now() + 30_000 : undefined } };
    }));
    if (deliveries.length) await this.items.update(endpoint, current => {
      for (const { id, eventId, ...delivery } of deliveries) {
        Object.assign(current.results.find(row => row.id === id)!, delivery);
        const wake = current.events!.find(row => row.id === eventId)?.wake;
        if (wake) Object.assign(wake, delivery.delivered ? { at: Date.now(), error: undefined, retryAt: undefined } : delivery.delivery);
      }
    });
    await this.publishWakes(runtime);
  }
  /**
   * Reports to the Being the events that wake it and that no executor result carries: a person's decision, a check a person returned.
   * A finished internal run is reported by Portal itself, a native one by publishResults, a lost internal one by publishLost. Each event is reported once.
   */
  private publishWakes(runtime: ReturnType<WorkNetwork['runtime']>) {
    // One round at a time: the next round reads what the previous one recorded, so no event is reported twice.
    return this.wakes = this.wakes.then(() => this.sendWakes(runtime)).catch(() => undefined);
  }
  private async sendWakes(runtime: ReturnType<WorkNetwork['runtime']>) {
    const { endpoint } = runtime;
    if (!endpoint || this.runtime().endpoint !== endpoint) return;
    const waiting = ((await this.items.read(endpoint)).events || []).filter(event => event.wake && !event.wake.at && event.cause?.kind !== 'run');
    if (!waiting.length) return;
    const supported = (await this.portalCapability(runtime).catch(() => undefined))?.events === true;
    const due = waiting.filter(({ wake }) => !wake!.error || (wake!.retryAt !== undefined && wake!.retryAt <= Date.now()) || (supported && wake!.error === unsupportedWake)).slice(0, 10);
    const outcomes = await Promise.all(due.map(async event => {
      if (!event.wake!.sceneId) return { id: event.id, error: event.cause?.kind === 'goal' ? '不知道该在哪个对话里告诉 Being：这个目标下还没有 Being 在对话里处理过的任务，旁边也没有开着的对话。'
        : '不知道该在哪个对话里告诉 Being：Being 还没有在任何对话里处理过这条任务。' };
      if (!supported) return { id: event.id, error: unsupportedWake };
      const response = await this.portalRequest(runtime, '/api/subagent/results', { event_id: event.id, scene_id: event.wake!.sceneId, title: event.title.slice(0, 200),
        summary: (event.detail || '').slice(0, 2000), event: wakeEnvelope(event, await this.wakeHere(endpoint, event)) }, AbortSignal.timeout(5000), {}).catch(() => undefined);
      if (response?.ok) return { id: event.id, at: Date.now() };
      const status = response?.status;
      const retry = status === undefined || status >= 500 || status === 408 || status === 409 || status === 429;
      return { id: event.id, error: status ? `没能告诉 Being（HTTP ${status}）：${(await response!.text()).slice(0, 200)}` : '连不上 Portal，没能告诉 Being', retryAt: retry ? Date.now() + 30_000 : undefined };
    }));
    await this.items.update(endpoint, current => {
      for (const { id, at, error, retryAt } of outcomes) {
        const wake = current.events!.find(row => row.id === id)!.wake!;
        if (!wake.at) Object.assign(wake, { at, error, retryAt });
      }
    });
  }
  /**
   * Tells the Being of the built-in runs that were called lost here. Portal reports the end of a built-in run itself,
   * but not this: nothing ended that Portal knows of, and Portal may be gone. So it is said in the chat the task is
   * worked on in, which needs no Portal, as a schedule message. A run is told of once, and not at all once Portal
   * reported how it ended or took the telling on itself (`interrupted`).
   */
  private publishLost(endpoint: string) {
    // One round at a time, and `interrupted` waits for the round on its way.
    return this.lostWakes = this.lostWakes.then(() => this.sendLost(endpoint)).catch(() => undefined);
  }
  private async sendLost(endpoint: string) {
    if (!this.chat) return;
    const { items, results, events = [] } = await this.items.read(endpoint);
    const due = results.filter(row => row.lost && row.executor === 'internal' && !this.portalTells.has(row.taskId) && !results.some(other => other.taskId === row.taskId && !other.lost))
      .flatMap(row => {
        const event = events.find(({ cause, wake }) => cause?.kind === 'run' && cause.ref === row.id && wake && !wake.at && (!wake.error || (wake.retryAt !== undefined && wake.retryAt <= Date.now())));
        const item = items.find(other => other.id === event?.workId);
        return event && item ? { event, item } : [];
      });
    if (!due.length) return;
    const { autoRunLimit } = await this.settings.read(endpoint);
    // One after the other: each is a turn of the Being.
    for (const { event, item } of due) {
      const { sceneId } = event.wake!;
      const sent = !!sceneId && await this.chat(endpoint, sceneId).send(scheduleMessage('lost', item.title, event.detail), autoRunLimit);
      await this.items.update(endpoint, current => {
        Object.assign(current.events!.find(row => row.id === event.id)!.wake!, sent ? { at: Date.now(), error: undefined, retryAt: undefined }
          : sceneId ? { error: '没能在对话里告诉 Being：对话没发出去，或者排程消息已经到了上限', retryAt: Date.now() + 30_000 }
          : { error: '不知道该在哪个对话里告诉 Being：Being 还没有在任何对话里处理过这条任务。' });
      });
      this.log('schedule', JSON.stringify({ event: sent ? 'lost-message-sent' : 'lost-message-not-sent', sceneId, itemId: item.id, taskId: event.runId }));
    }
  }
  /**
   * Portal asks this before it reports to the Being a built-in run it found interrupted: was the Being told already
   * that this run is lost? `told` when it was, and Portal then reports nothing. Otherwise `tell`, and the telling is
   * Portal's from then on. A telling that is on its way is waited for first.
   */
  async interrupted(taskId: string) {
    const { endpoint } = this.runtime();
    if (!endpoint) throw new Error('请先连接 Being。');
    this.portalTells.add(taskId);
    await this.lostWakes;
    const told = ((await this.items.read(endpoint)).events || []).some(({ cause, wake }) => cause?.kind === 'run' && cause.ref === `${taskId}:lost` && wake?.at);
    return told ? 'told' : 'tell';
  }
  private resultStatus(status: SceneTask['status']): status is WorkResult['status'] {
    return status !== 'queued' && status !== 'running' && status !== 'unknown';
  }

  private async recordContinuation(endpoint: string, root: string, taskId: string, { planVersion, goalRevision }: RunVersions, pending?: PendingWorkResult) {
    await this.items.update(endpoint, data => {
      const item = data.items.find(row => row.runIds.includes(root));
      if (pending) data.pending.push({ ...pending, planVersion, goalRevision, sceneId: nativeSourceScenes(data).get(taskId) || pending.sceneId });
      if (!item) return;
      if (!pending && planVersion) (item.runPlans ??= {})[taskId] = planVersion;
      if (!pending && goalRevision) (item.runGoals ??= {})[taskId] = goalRevision;
      item.activeRun = { taskId, submittedAt: pending?.submittedAt };
      item.updatedAt = Date.now();
      recordWorkEvent(data, { type: 'run_started', workId: item.id, runId: taskId, actor: { kind: 'system' }, source: 'external_receipt', title: '开始执行：续聊' });
      const outcome = pending ? undefined : data.results.find(result => result.taskId === taskId);
      if (outcome) {
        outcome.planVersion ??= planVersion;
        outcome.goalRevision ??= goalRevision;
        recordWorkExecution(data, item, outcome, this.executorName(outcome.executor));
        settleRun(item);
      }
    });
  }

  /** The chat the page was beside when a person did something on it, when it is one of this client's. A change the Being is to be told of is told there when no chat has touched the task or the goal yet. */
  private besideScene(sceneId: unknown) {
    return typeof sceneId === 'string' && this.sceneIds().includes(sceneId) ? sceneId : undefined;
  }

  private actor(request: Request): WorkEventActor {
    // Being commands identify themselves even when they have no active scene.
    const sceneId = request.headers.get('X-Work-Scene');
    return request.headers.get('X-Work-Actor') === 'being' || sceneId ? { kind: 'being', sceneId: sceneId || undefined } : { kind: 'human' };
  }

  /**
   * The saved item plus what the page shows for it. A run is active from its launch until its result is collected, or
   * until it has been silent for the Being's grace period: from then on it reads as failed, whether or not the patrol
   * has written that down yet.
   */
  private itemView(endpoint: string, item: WorkItem, data: WorkData, graceMinutes: number): WorkItemView {
    // Finished runs are the item's execution record; a failed one keeps the executor's own error text.
    const finished = (item.executions || []).filter(run => !run.late).sort((a, b) => a.at - b.at).map(run => ({ status: run.status as string, at: run.at, lost: run.lost, failure: run.failure, error: data.results.find(row => row.id === run.resultId)?.summary }));
    const active = this.startingItems.has(endpoint + ':' + item.id) ? [{ status: 'queued' }]
      : this.lostRun(item, data, graceMinutes) || this.lostBuiltIn(item, data, graceMinutes) ? [{ status: 'failed', at: this.now(), lost: true, failure: workUnreachable, error: workLostReason(graceMinutes) }]
      : this.awaitingResult(item, data) ? [{ status: 'running' }] : [];
    const input = { runs: [...finished, ...active], verdicts: data.verdicts };
    return { ...item, latestDelivery: workLatestDelivery(item), ...workItemState(item, input),
      criteriaCount: item.criteria?.length || 0, verdictSummary: workVerdictSummary(item, data.verdicts) };
  }

  private awaitingResult(item: WorkItem, data: Awaited<ReturnType<WorkItems['read']>>) {
    const active = item.activeRun;
    return active && (active.taskId.startsWith('agent_') ? data.pending.some(row => row.taskId === active.taskId
      && (active.submittedAt === undefined || row.submittedAt === active.submittedAt))
      : !data.results.some(row => row.taskId === active.taskId));
  }

  /**
   * Whether a launch or a run of the item is still out. Such an item is not closed: the result would arrive after the close.
   * A run the Being does itself is not out in this sense: no result of it will arrive, and it ends with the close.
   */
  private unsettled(endpoint: string, item: WorkItem, data: Awaited<ReturnType<WorkItems['read']>>) {
    return this.startingItems.has(endpoint + ':' + item.id) || ['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') ||
      (!!item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now()) || (!workSelfRun(item.activeRun?.taskId) && !!this.awaitingResult(item, data));
  }
  /**
   * The run of the item that is still out, if any: one a Being is doing itself, one whose result is pending, or one its
   * executor lists as queued or running. A run that was called lost is over for the item, whatever its executor still shows.
   */
  private runOut(item: WorkItem, data: WorkData, tasks: SceneTask[]) {
    if (workSelfRun(item.activeRun?.taskId)) return item.activeRun!.taskId;
    const roots = new Set(item.runIds);
    const byId = new Map(tasks.map(task => [task.id, task]));
    return data.pending.find(row => roots.has(row.taskId))?.taskId || tasks.find(task => (task.status === 'queued' || task.status === 'running')
      && roots.has(rootTaskId(task.id, byId)) && !data.lost?.some(row => row.taskId === rootTaskId(task.id, byId))
      && !data.results.some(row => row.lost && row.taskId === task.id))?.id;
  }

  private async requireCollectedRun(endpoint: string, root: string) {
    const data = await this.items.read(endpoint);
    const owner = data.items.find(item => item.runIds.includes(root));
    const activeTask = owner?.activeRun?.taskId;
    if (owner && (owner.goal || owner.specification || owner.acceptanceCriteria?.length ||
        (activeTask && (owner.runGoals?.[activeTask] || data.pending.some(row => row.taskId === activeTask && row.goalRevision)))) && this.awaitingResult(owner, data))
      throw new AgentError('请等待上一轮结束并收集交付，再开始下一轮。', 409);
    return owner;
  }

  private async withContinuation<T>(endpoint: string, root: string, submit: (owner?: WorkItem, goal?: WorkGoal) => Promise<T>) {
    const owner = await this.requireCollectedRun(endpoint, root);
    if (!owner) return submit();
    const key = endpoint + ':' + owner.id;
    if (this.startingItems.has(key)) throw new AgentError('工作正在启动，请稍后续聊。', 409);
    this.startingItems.set(key, undefined);
    try {
      return await submit(owner, (await this.items.read(endpoint)).goals?.find(goal => goal.id === owner.goalId));
    }
    finally { this.startingItems.delete(key); }
  }

  private continuationVersions(owner: WorkItem | undefined, goal: WorkGoal | undefined, request: Request): RunVersions {
    const selected = request.headers.get(workPlanVersionHeader);
    const planVersion = owner ? owner.planHistory?.at(-1)?.version || 1 : undefined;
    if (selected !== null && (!planVersion || selected !== workPlanVersionToken(planVersion, goal))) throw new AgentError('目标或任务要求已更新，请同步后重试。', 409);
    return { planVersion, goalRevision: workGoalRevision(goal) };
  }

  private async continueNative(endpoint: string, task: SceneTask, sceneId: string, message: string, request: Request, retry = false) {
    await this.withContinuation(endpoint, task.id, async (owner, goal) => {
      const versions = retry ? owner?.executions?.filter(run => run.taskId === task.id).at(-1) || {} : this.continuationVersions(owner, goal, request);
      if (Buffer.byteLength(message) > 16000) throw new AgentError('续聊内容过长，请缩短后重试。', 400);
      const submittedAt = Date.now();
      const turn: AgentTurn | void = await this.bridge!.send(task, message);
      const pending = {
        taskId: task.id, sceneId, message, submittedAt,
        ...(turn && ('turnId' in turn ? { expectedTurn: task.id + ':' + turn.turnId } : { requestId: turn.requestId })),
      };
      await this.recordContinuation(endpoint, task.id, task.id, versions, pending);
    });
  }

  private async saveAutomation(endpoint: string, item: WorkItem, input: unknown, headers: Record<string, string>, actor: WorkEventActor) {
    const body = input as { scene_id?: unknown; handoff?: unknown; wakeup?: unknown } | null;
    const sceneId = body?.scene_id;
    if (typeof sceneId !== 'string' || !this.sceneIds().includes(sceneId)) throw new AgentError('请选择当前客户端对话。', 400, { next_action: `先用 @task end {"item_id":"${item.id}","outcome":"waiting","human_check":true} 交代等待；请人在客户端对话里说话后，再回到该对话配置或派发。`, retryable: false });
    if (!body || (!Object.hasOwn(body, 'handoff') && !Object.hasOwn(body, 'wakeup')))
      throw new AgentError('请指定要配置的交接或唤醒。', 400);
    const snapshot = await this.snapshot();
    const validate = (raw: unknown) => {
      const rule = raw as { executor?: unknown; instruction?: unknown };
      if (!rule || typeof rule.executor !== 'string' || !snapshot.agents?.some(agent => agent.id === rule.executor) ||
        typeof rule.instruction !== 'string' || !rule.instruction.trim() || rule.instruction.length > 1000)
        throw new AgentError('请选择执行器并填写本轮指令。', 400);
      return { id: randomUUID(), executor: rule.executor, instruction: rule.instruction.trim(), sceneId, status: 'armed' } satisfies WorkRule;
    };
    const handoff = body.handoff == null ? body.handoff : { ...validate(body.handoff), kind: 'review' as const };
    let wakeup: WorkItem['wakeup'];
    if (body.wakeup != null) {
      const trigger = body.wakeup as Partial<WorkWakeupTrigger>;
      const rule = validate(body.wakeup);
      if (trigger.kind === 'at' && typeof trigger.at === 'number' && Number.isFinite(trigger.at) && trigger.at > Date.now()) {
        wakeup = { ...rule, kind: 'at', at: trigger.at };
      } else if (trigger.kind === 'children_done') {
        wakeup = { ...rule, kind: 'children_done' };
      } else if (trigger.kind === 'task_done' && typeof trigger.itemId === 'string' && trigger.itemId !== item.id &&
        snapshot.items?.some(row => row.id === trigger.itemId && row.projectId === item.projectId)) {
        wakeup = { ...rule, kind: 'task_done', itemId: trigger.itemId };
      } else throw new AgentError('请选择未来时间、同项目的其他任务或全部子任务。', 400);
    }
    const saved = await this.items.update(endpoint, state => {
      const current = state.items.find(row => row.id === item.id)!;
      if (this.startingItems.has(endpoint + ':' + item.id)) throw new AgentError('任务正在启动，请稍后修改自动规则。', 409);
      if ((handoff || wakeup) && !snapshot.projects.some(project => project.id === current.projectId))
        throw new AgentError('请先选择任务项目。', 400);
      if (Object.hasOwn(body, 'handoff')) {
        current.handoff = handoff || undefined;
        current.projectHandoffDisabled = !handoff;
      }
      if (Object.hasOwn(body, 'wakeup')) current.wakeup = wakeup;
      current.updatedAt = Date.now();
      recordWorkEvent(state, { type: 'work_updated', workId: current.id, actor, source: workActorSource(actor), title: '自动规则更新' });
      return current;
    });
    return Response.json(saved, { headers });
  }

  /** A handoff follows a delivery nobody has run on since. A wake-up starts an item that has no delivery to look at: never run, or its last run failed. */
  private eligibleRule(item: WorkItem, rows: WorkItem[], key: 'handoff' | 'wakeup') {
    if (item.closed || item.activeRun) return false;
    const delivered = lastRound(item) === 'delivered';
    if (key === 'handoff') return delivered;
    if (!item.wakeup || delivered) return false;
    const rule = item.wakeup;
    if (rule.kind === 'at') return rule.at <= Date.now();
    if (rule.kind === 'task_done') return rows.some(row => row.id === rule.itemId && row.projectId === item.projectId && row.closed?.outcome === 'done');
    const children = rows.filter(row => row.parentId === item.id);
    return children.length > 0 && children.every(row => row.closed?.outcome === 'done');
  }

  private async dispatchRules(endpoint: string) {
    const [state, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
    for (const item of state.items) {
      if (this.startingItems.has(endpoint + ':' + item.id)) continue;
      for (const key of ['handoff', 'wakeup'] as const) {
        const rule = item[key];
        if (!rule || (rule.status !== 'starting' && (rule.status !== 'armed' || !this.eligibleRule(item, state.items, key)))) continue;
        let failure = '上次启动时客户端退出，请核对运行记录后重新启用。';
        /** The client itself could not reach the executor the rule names, or got no answer from it in time. */
        let mark: WorkFailure | undefined;
        const name = this.executorName(rule.executor);
        if (rule.status === 'armed') {
          if (!this.sceneIds().includes(rule.sceneId)) failure = '来源对话已不可用，请从当前对话重新启用。';
          // Nothing can start without a check. The rule stops here, once, and says so; it is not tried again at every patrol.
          else if (!item.criteria?.length) failure = workNoCheckStop;
          else {
            const dependency = item.wakeup?.kind === 'task_done' ? item.wakeup.itemId : '';
            const related = key === 'handoff' ? [item] : state.items.filter(row => dependency ? row.id === dependency : row.parentId === item.id);
            const context = JSON.stringify(related.slice(0, 4).map(row => {
              const taskId = row.runIds.at(-1);
              const outcome = state.results.filter(result => result.taskId === taskId).at(-1);
              return { work_id: row.id, title: row.title.slice(0, 100), state: this.itemView(endpoint, row, state, graceMinutes).label, task_id: taskId, result: outcome?.summary.slice(-300) };
            }));
            try {
              const response = await this.startItem(endpoint, item.id, rule.sceneId, AbortSignal.timeout(30_000), {}, { key, rule, context });
              if (response.ok) continue;
              const body = await response.text();
              mark = answerFailure(response, name);
              failure = mark ? failureReason(mark, answerSaid(body).slice(0, 240)) : `启动失败（${response.status}）${body ? '：' + body.slice(0, 240) : ''}`;
            } catch (error) {
              if (error instanceof AgentError && error.status === 409) continue;
              mark = errorFailure(error, name);
              failure = mark ? failureReason(mark, (error as Error).message) : (error as Error).message;
            }
          }
        }
        await this.items.update(endpoint, current => {
          const saved = current.items.find(row => row.id === item.id)?.[key];
          if (saved?.id === rule.id && (saved.status === 'armed' || saved.status === 'starting')) {
            saved.status = 'failed';
            saved.error = failure;
            if (failure === workNoCheckStop) recordWorkEvent(current, { type: 'run_failed_to_start', workId: item.id, actor: { kind: 'system', id: rule.executor }, source: 'external_receipt',
              cause: { kind: 'system', ref: key }, title: workNoCheckStop, detail: '加上检查项以后，这条规则要重新打开才会再试：Being 用 @work automate，人在任务页的自动规则里重新启用。' });
            else recordLaunchFailure(current, current.items.find(row => row.id === item.id)!, failure, rule.executor, key, mark);
          }
        });
      }
    }
  }
  private async portalCapability(runtime: ReturnType<WorkNetwork['runtime']>) {
    const [ready, capability] = await Promise.all(['.portal-ready.json', '.portal-work.json'].map(file => readFile(path.join(runtime.directory, file), 'utf8').then(JSON.parse)));
    if (!runtime.pid || ready.pid !== runtime.pid || capability.pid !== runtime.pid || !ready.nonce || capability.nonce !== ready.nonce ||
        !Number.isInteger(capability.port) || capability.port < 1 || capability.port > 65535 || typeof capability.token !== 'string') return;
    return capability;
  }
  private async portalRequest(runtime: ReturnType<WorkNetwork['runtime']>, pathname: string, input: object, signal: AbortSignal, headers: Record<string, string>, launch?: LaunchTransport) {
    const capability = await this.portalCapability(runtime);
    // Portal is not there to be asked: the client's own connection to the built-in executor is gone.
    if (!capability) return Response.json({ error: '当前 Portal 未提供 Work 接口，请重启 Portal。' }, { status: 503, headers: { ...headers, [workFailureHeader]: workUnreachable.kind } });
    const current = this.runtime();
    if (current.endpoint !== runtime.endpoint || current.pid !== runtime.pid) return Response.json({ error: 'Portal 已切换，请重试。' }, { status: 409, headers });
    if (launch?.onPortalSend) await launch.onPortalSend(typeof capability.launchAdmission === 'string' && capability.launchAdmission || undefined);
    const response = await this.fetcher(`http://127.0.0.1:${capability.port}${pathname}`, {
      method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capability.token}`,
        ...(launch?.key ? { 'X-Work-Launch': launch.key } : {}), ...(launch?.workId ? { 'X-Work-Item': launch.workId } : {}) },
      signal, redirect: 'error',
    // The request did not get to Portal: the built-in executor was not reached. One that got there and had no answer when the client stopped
    // waiting is another thing (S7d 9): slow, not gone. A caller that gave up itself is neither.
    }).catch(error => {
      if (!signal.aborted) throw agentUnreachable(new AgentError('Work 请求失败，请检查 Portal 状态后重试。', 502));
      throw signal.reason?.name === 'TimeoutError' ? agentNoReply('等到时限，Portal 没有回这次请求。') : error;
    });
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: {
      ...headers, 'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
    } });
  }

  /**
   * The fields of a new or an edited item, with a project and an executor that exist. A new item that names no goal and
   * is below no other takes the goal its directory gives new items, while that goal is open. One that names a goal, `''`
   * for none included, is under the one it names.
   */
  private async itemFields(input: unknown, created: boolean): Promise<WorkItemDraft> {
    const fields = workItemFields(input);
    const snapshot = await this.snapshot();
    let next = fields;
    // A new task that names a goal and no project takes the goal's project, when that project is one of this Being's.
    if (created && !next.projectId && next.goalId) {
      const inherited = snapshot.goals?.find(row => row.id === next.goalId)?.projectId;
      if (inherited && snapshot.projects.some(row => row.id === inherited)) next = { ...next, projectId: inherited };
    }
    const project = snapshot.projects.find(row => row.id === next.projectId);
    if (next.projectId && !project) throw new AgentError('请选择可用的 Work 项目。', 400);
    if (next.executor && !snapshot.agents?.some(agent => agent.id === next.executor)) throw new AgentError('请选择执行器。', 400);
    if (!created || next.goalId !== undefined || next.parentId) return next;
    return { ...next, goalId: snapshot.goals?.find(goal => goal.id === project?.goalId && goal.status === 'active' && !goal.archivedAt)?.id ?? '' };
  }

  private async itemRequest(request: Request, pathname: string, endpoint: string, headers: Record<string, string>): Promise<Response> {
    const [, , , , id, action] = pathname.split('/');
    const [data, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
    const actor = this.actor(request);
    if (id?.startsWith('work_') && !action && request.method === 'DELETE') {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      const tasks = item.runIds.some(run => run.startsWith('sub_')) ? (await this.readTasks()).tasks : [];
      const byId = new Map(tasks.map(task => [task.id, task]));
      await this.items.update(endpoint, current => {
        const saved = current.items.find(row => row.id === id);
        if (!saved) throw new AgentError('工作不存在。', 404);
        const runs = new Set(saved.runIds);
        const launch = saved.launches?.at(-1);
        const dispatch = saved.dispatch;
        if (this.startingItems.has(endpoint + ':' + id) || launch?.status === 'starting' || launch?.status === 'unconfirmed' ||
          (dispatch && !dispatch.error && dispatch.expiresAt > Date.now()) || current.pending.some(row => runs.has(row.taskId)) ||
          tasks.some(task => (task.status === 'running' || task.status === 'queued') && runs.has(rootTaskId(task.id, byId))))
          throw new AgentError('请等派发或执行结束后再删除任务。', 409);
        for (const row of current.items) {
          if (row.parentId === id) {
            row.parentId = saved.parentId;
            row.updatedAt = Date.now();
          }
          // A task that is gone blocks nothing.
          if (row.blockedBy?.includes(id)) row.blockedBy = row.blockedBy.filter(blocker => blocker !== id);
          if (row.wakeup?.kind === 'task_done' && row.wakeup.itemId === id && row.wakeup.status === 'armed') {
            row.wakeup.status = 'failed';
            row.wakeup.error = '作为唤醒条件的任务已删除。';
          }
        }
        current.items.splice(current.items.indexOf(saved), 1);
        if (runs.size) current.removedItemRunIds = [...new Set([...(current.removedItemRunIds || []), ...runs])];
        // The item is gone; its events stay, and this one says where it went.
        recordWorkEvent(current, { type: 'work_deleted', workId: id, actor, source: workActorSource(actor), title: `任务删除：${saved.title}` });
      });
      return Response.json({ id }, { headers });
    }
    if (request.method === 'GET' && !action) {
      if (!id) return Response.json(data.items.map(item => this.itemView(endpoint, item, data, graceMinutes)), { headers });
      const item = data.items.find(row => row.id === id);
      return item ? Response.json(this.itemView(endpoint, item, data, graceMinutes), { headers }) : Response.json({ error: '工作不存在。' }, { status: 404, headers });
    }
    if (request.method === 'GET' && action === 'dispatch') {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      return Response.json(await this.recoverLaunch(endpoint, item), { headers });
    }
    if (!action && (request.method === 'POST' && !id || request.method === 'PATCH' && id)) {
      const input = await request.json();
      const fields = await this.itemFields(request.method === 'POST' ? {
        description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', ...input,
      } : input, !id);
      // The words a new item came from: the conversation of this request when it has one, and what its creator said of the message.
      const origin = id ? undefined : workOrigin(input.origin, actor.sceneId);
      const source = actor.kind === 'being' ? 'being' : 'user';
      // Whoever created or edited an item reads its state in the answer: a new one says 排队中 and why it cannot start yet.
      const view = async (item: WorkItem) => this.itemView(endpoint, item, await this.items.read(endpoint), graceMinutes);
      if (!id) return Response.json(await view(await this.items.create(endpoint, fields, source, origin)), { status: 201, headers });
      let criteriaChanged: { check: number; from: string | null; to: string | null; voided: boolean }[] = [];
      const updated = await this.items.update(endpoint, current => {
        const item = current.items.find(row => row.id === id);
        if (!item) throw new AgentError('工作不存在。', 404);
        if (this.startingItems.has(endpoint + ':' + id)) throw new AgentError('工作正在启动，请稍后修改。', 409);
        if (item.runIds.length && fields.projectId !== item.projectId) throw new AgentError('已有运行记录的工作不能更改项目目录。', 409);
        if (fields.projectId !== item.projectId && (item.handoff?.status === 'armed' || item.wakeup?.status === 'armed'))
          throw new AgentError('请先移除待触发的自动规则，再更改项目目录。', 409);
        const parent = fields.parentId ? current.items.find(row => row.id === fields.parentId && row.projectId === fields.projectId) : undefined;
        if (fields.parentId) {
          if (!parent) throw new AgentError('请选择同项目中的父任务。', 400);
          for (let ancestor: WorkItem | undefined = parent; ancestor;) {
            if (ancestor.id === id) throw new AgentError('父任务不能指向自己或自己的子任务。', 409);
            const parentId: string = ancestor.parentId;
            ancestor = current.items.find(row => row.id === parentId);
          }
        }
        // An edit that names no goal keeps the item's own, and an item moved below another goes under that one's goal. A goal the edit
        // changes is the parent's for an item below another, and any goal that is open for an item below none.
        const moved = fields.parentId !== item.parentId;
        const goalId = fields.goalId ?? (parent && moved ? parent.goalId : item.goalId);
        if (parent && (moved || goalId !== item.goalId) && goalId !== parent.goalId) throw workGoalOfParent();
        if (!parent && goalId !== item.goalId) requireGoal(current, goalId);
        const saved = { ...fields, goalId };
        if (fields.projectId !== item.projectId && current.items.some(row => row.parentId === id))
          throw new AgentError('请先移除或移动子任务。', 409);
        requireBlockers(current, { blockedBy: fields.blockedBy ?? item.blockedBy, projectId: fields.projectId }, id);
        if (item.projectId !== fields.projectId) delete item.dispatch;
        if (item.executor !== fields.executor) delete item.modelSelection;
        const version = item.planHistory?.at(-1)?.version || 1;
        if (input.expectedVersion !== undefined && input.expectedVersion !== version)
          throw new AgentError('任务要求已更新，请重新打开任务再编辑。', 409);
        const at = Date.now();
        const before = workPlanVersion(item, version, at, source);
        const after = workPlanVersion({ ...item, ...fields }, version, at, source);
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          (item.planHistory ??= [workPlanVersion(item, 1, item.createdAt, 'user')]).push({ ...after, version: version + 1 });
        }
        const edited = Object.entries(saved).some(([key, value]) => JSON.stringify(item[key as keyof WorkItemFields]) !== JSON.stringify(value));
        // The items below it that have not ended go under the goal with it, in this write.
        if (goalId !== item.goalId) setItemGoal(current, item, goalId);
        Object.assign(item, saved);
        if (fields.acceptanceCriteria) {
          const aligned = alignCriteria(item.criteria, fields.acceptanceCriteria, current.verdicts || [], workActorName(actor), at);
          if (aligned.criteria.length) item.criteria = aligned.criteria;
          else delete item.criteria;
          criteriaChanged = aligned.changed;
          if (aligned.changed.length) recordWorkEvent(current, { type: 'work_updated', workId: item.id, actor, source: workActorSource(actor),
            title: `检查项改写：${item.title}`,
            detail: `${aligned.changed.map(row => `第 ${row.check} 条${row.from ? `「${row.from}」` : ''}→${row.to ? `「${row.to}」` : '删了'}${row.voided ? '，旧判定作废' : ''}`).join('；')}。改写过的检查项，原来的判定作废，不再挂到新文本上。` });
        }
        if (edited) recordWorkEvent(current, { type: 'work_updated', workId: item.id, actor, source: workActorSource(actor), title: `任务更新：${item.title}` });
        return item;
      });
      return Response.json({ ...await view(updated), ...(criteriaChanged.length ? { criteriaChanged, criteria_note: '改写过的检查项，原来的判定作废，不再挂到新文本上。' } : {}) }, { headers });
    }
    if (action === 'assignee') {
      if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
      const input = await request.json();
      const assignee = input?.assignee;
      if (assignee !== null && (!validTownIdentity(assignee?.townId) || !assignee.townId.startsWith('t_')))
        throw new AgentError('请选择其他 Being，或填写完整的 Town ID。', 400);
      const updated = await this.items.update(endpoint, current => {
        const item = current.items.find(row => row.id === id);
        if (!item) throw new AgentError('工作不存在。', 404);
        if (assignee === null) delete item.assignee;
        else item.assignee = { townId: assignee.townId, display: normalizeTownDisplay(assignee.display) || undefined };
        item.updatedAt = Date.now();
        recordWorkEvent(current, { type: 'work_updated', workId: item.id, actor, source: workActorSource(actor),
          title: item.assignee ? `指派给 Being：${item.assignee.display || item.assignee.townId}` : '取消指派 Being' });
        return item;
      });
      return Response.json(updated, { headers });
    }
    if (!action || (request.method !== 'POST' && !(action === 'dispatch' && request.method === 'PATCH')))
      return new Response(null, { status: 405, headers });
    const item = data.items.find(row => row.id === id);
    if (!item) throw new AgentError('工作不存在。', 404);
    const input = await request.json();
    if (action === 'dispatch' && request.method === 'PATCH') {
      const declined = typeof input?.error === 'string' && input.error.trim() && input.error.length <= 240;
      if (typeof input?.dispatch_id !== 'string' || (typeof input.queued !== 'boolean' && !declined)) throw new AgentError('接管回执无效。', 400);
      await this.items.update(endpoint, state => {
        const dispatch = state.items.find(row => row.id === id)?.dispatch;
        const launch = state.items.find(row => row.id === id)?.launches?.find(row => row.id === input.dispatch_id);
        if (!dispatch || dispatch.id !== input.dispatch_id || (launch && launch.status !== 'failed')) return;
        if (declined) {
          if (dispatch.sceneId !== input.scene_id) throw new AgentError('请在任务来源对话报告派发结果。', 409);
          dispatch.error = input.error.trim();
        } else if (input.queued) {
          dispatch.queued = true;
          dispatch.expiresAt = Date.now() + 5 * 60_000;
        } else if (!dispatch.queued) dispatch.error = 'Being 对话未接收请求，可以重新派发。';
      });
      return Response.json({ id }, { headers });
    }
    if (action === 'notes' || action === 'artifacts') {
      let value = typeof input?.value === 'string' ? input.value.trim() : '';
      if (!value || value.length > (action === 'notes' ? 8000 : 2048)) throw new AgentError('请输入有效内容。', 400);
      let archive: Awaited<ReturnType<typeof archiveWorkDelivery>>;
      const lastResult = item.activeRun ? undefined : item.executions?.at(-1);
      if (action === 'artifacts' && input.result_id !== undefined && (!lastResult || input.result_id !== lastResult.resultId))
        throw new AgentError('只能给最新已结束的执行登记新交付。', 409);
      if (action === 'artifacts') {
        if (/^file:/i.test(value)) value = localFileReference(value) || value;
        const url = path.isAbsolute(value) ? null : URL.parse(value);
        if (url) {
          if (url.protocol !== 'https:' || url.username || url.password) throw new AgentError('请输入 HTTPS 链接或项目内的文件路径。', 400);
          value = url.href;
        } else {
          const project = (await this.snapshot()).projects.find(row => row.id === item.projectId);
          if (!project) throw new AgentError('请先选择项目目录。', 400);
          const file = await realpath(path.resolve(project.directory, value)).catch(() => '');
          if (!file || !directoryProject([project], file) || !(await stat(file)).isFile())
            throw new AgentError('请选择项目目录中的现有文件。', 400);
          value = file;
          if (lastResult?.status === 'done' && !lastResult.files?.some(saved => saved.source === file))
            archive = await archiveWorkDelivery(path.join(this.projectDirectory, 'deliveries'), project.directory, file);
        }
      }
      const updated = await this.items.update(endpoint, current => {
        const saved = current.items.find(row => row.id === id)!;
        if (action === 'notes') {
          saved.notes.push({ text: value, at: Date.now() });
          recordWorkEvent(current, { type: 'note_added', workId: saved.id, actor, source: workActorSource(actor), title: '留言', detail: value.slice(0, 500) });
        } else if (!saved.artifacts.includes(value)) {
          saved.artifacts.push(value);
          recordWorkEvent(current, { type: 'work_updated', workId: saved.id, actor, source: workActorSource(actor), title: `登记交付物：${value}` });
        }
        if (archive && !saved.activeRun && saved.executions?.at(-1)?.resultId === lastResult?.resultId) {
          const result = current.results.find(row => row.id === lastResult?.resultId);
          if (result && !result.files?.some(file => file.source === archive!.source)) {
            result.files = [...(result.files || []), archive];
            recordWorkExecution(current, saved, result, this.executorName(result.executor));
            if (saved.closed?.outcome === 'done') saved.acceptedDeliveryVersion = result.deliveryVersion;
          }
        }
        saved.updatedAt = Date.now();
        return saved;
      });
      return Response.json(updated, { status: 201, headers });
    }
    if (action === 'automation') return await this.saveAutomation(endpoint, item, input, headers, actor);
    if (typeof input?.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id)) throw new AgentError('请选择当前客户端对话。', 400, { next_action: `先用 @task end {"item_id":"${item.id}","outcome":"waiting","human_check":true} 交代等待；请人在客户端对话里说话后，再回到该对话配置或派发。`, retryable: false });
    if (action === 'dispatch') {
      if (typeof input.before !== 'string' || input.before === id) throw new AgentError('请选择有效的任务位置。', 400);
      const snapshot = await this.snapshot();
      const dispatch = await this.items.update(endpoint, state => {
        const saved = state.items.find(row => row.id === id)!;
        requireStartable(saved);
        if (this.startingItems.has(endpoint + ':' + id) || (saved.dispatch && !saved.dispatch.error && saved.dispatch.expiresAt > Date.now()))
          throw new AgentError('任务已在安排或执行中。', 409);
        if (['starting', 'unconfirmed'].includes(saved.launches?.at(-1)?.status || ''))
          throw new AgentError('上次派发结果尚未确认，请先查询已有运行。', 409);
        if ((saved.workdirPolicy || 'project') === 'project' && !snapshot.projects.some(project => project.id === saved.projectId))
          throw new AgentError('请先为任务选择项目目录。', 400);
        if (!snapshot.agents?.some(agent => agent.available && agent.canExecute !== false && (!saved.executor || agent.id === saved.executor)))
          throw new AgentError(saved.executor ? '指定的执行器当前不可用。' : '当前没有可用的执行器。', 409);
        const out = this.runOut(saved, state, snapshot.tasks);
        if (out) throw runStillOut(id, out);
        saved.dispatch = { id: randomUUID(), sceneId: input.scene_id, before: input.before, expiresAt: Date.now() + 10_000 };
        return saved.dispatch;
      });
      return Response.json(dispatch, { status: 201, headers });
    }
    const { dispatch_id, executor, request_id, instruction } = input;
    if (dispatch_id !== undefined && (typeof dispatch_id !== 'string' || executor === undefined))
      throw new AgentError('请提供接管请求 ID 和执行器。', 400);
    if (executor !== undefined && (typeof executor !== 'string' || !executor))
      throw new AgentError('请选择有效的执行器。', 400);
    if (request_id !== undefined && (dispatch_id !== undefined || typeof request_id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(request_id)))
      throw new AgentError('运行请求 ID 无效。', 400);
    if (instruction !== undefined && typeof instruction !== 'string') throw new AgentError('补充指令必须是文本。', 400);
    const declared = touchDeclaration(input);
    if (executor === workSelfExecutor) return this.startSelf(endpoint, id, actor, headers, declared, instruction?.trim());
    return this.startItem(endpoint, id, input.scene_id, request.signal, headers, undefined,
      { dispatchId: dispatch_id, requestId: request_id, executor, instruction: instruction?.trim(), requestedBy: this.actor(request), declared });
  }

  /**
   * A Being runs an item itself (D3: giving it to yourself is a dispatch too). No executor starts. The item gets a run
   * `self_<uuid>` that is out until the Being says where the item goes (`@task end`), so the turn gate, the budget and
   * the run history see the stretch the Being worked on it. The owner does not change.
   */
  private async startSelf(endpoint: string, id: string, actor: WorkEventActor, headers: Record<string, string>, declared?: WorkTouchDeclaration, instruction?: string) {
    const [{ tasks }, keywords] = await Promise.all([this.snapshot(), this.settings.keywords(endpoint)]);
    const taskId = 'self_' + randomUUID();
    const asked = await this.items.update(endpoint, data => {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      requireStartable(item);
      if (actor.kind !== 'being') throw new WorkError('forbidden_boundary', '派给自己只能由 Being 自己来做。', 403);
      if (item.owner?.kind === 'human') throw new WorkError('forbidden_boundary', '这件任务的负责人是人，不能派给自己。', 403,
        { next_action: '要接手，在对话里问人；人把它交给你以后再派给自己', retryable: false });
      const out = this.runOut(item, data, tasks);
      // A self run that is already out is this same stretch of work. Dispatching self again reuses it instead of refusing.
      if (out && workSelfRun(out)) return { reused: out };
      if (out) throw runStillOut(id, out);
      if (this.unsettled(endpoint, item, data)) throw new AgentError('任务已在安排或执行中。', 409);
      // The threshold comes last: the run would start now. When a person has to allow it first, the question is saved and nothing starts.
      const { ask, grant } = judgeThreshold(data, item, { actor, sceneId: actor.sceneId, executor: workSelfExecutor, instruction, declared, keywords });
      if (ask) return thresholdAsk(ask, data);
      // The run starts in this write, so a 「这次可以」 it goes ahead on is used up here.
      if (grant) grant.threshold!.usedAt = Date.now();
      // Giving a task nobody owns to itself is how a Being takes it: it owns the task from this run on.
      if (item.owner?.kind !== 'being') {
        const owner = { kind: 'being' as const, since: Date.now(), reason: '派给自己，认领了这件任务' };
        item.owner = owner;
        (item.ownerHistory ??= []).push({ ...owner });
        recordWorkEvent(data, { type: 'owner_changed', workId: id, actor, source: 'self_report', owner: { kind: 'being' }, title: workUpdateWords.ownerNow('being'), detail: owner.reason });
      }
      item.runIds.push(taskId);
      item.activeRun = { taskId };
      if (declared) (item.runTouches ??= {})[taskId] = declared;
      item.updatedAt = Date.now();
      // The system writes this when the dispatch is taken: it is on the record, and nobody's own account of the work.
      recordWorkEvent(data, { type: 'run_started', workId: id, runId: taskId, actor: { kind: 'system', id: workSelfExecutor }, source: 'external_receipt',
        title: workUpdateWords.started('Being 自己做'), requestedBy: { kind: 'being' } });
    });
    if (asked instanceof WorkError) throw asked;
    if (asked && typeof asked === 'object' && 'reused' in asked) return Response.json({ work_id: id, task_id: asked.reused, status: 'started', executor: workSelfExecutor, reused: true }, { status: 200, headers });
    return Response.json({ work_id: id, task_id: taskId, status: 'started', executor: workSelfExecutor, reused: false }, { status: 201, headers });
  }

  private async startItem(endpoint: string, id: string, sceneId: string, signal: AbortSignal, headers: Record<string, string>, automatic?: { key: 'handoff' | 'wakeup'; rule: WorkRule; context: string }, selection?: { dispatchId?: string; requestId?: string; executor?: string; instruction?: string;
    /** Who asked for this run. The threshold reads it, and the turn gate reads it from the `run_started` event. */
    requestedBy: WorkEventActor;
    /** What the Being declared this dispatch touches. */
    declared?: WorkTouchDeclaration }) {
    const dispatchId = selection?.dispatchId;
    const key = endpoint + ':' + id;
    const data = await this.items.read(endpoint);
    let current = data.items.find(row => row.id === id);
    if (!current) throw new AgentError('工作不存在。', 404);
    let launchId = automatic ? undefined : dispatchId || selection?.requestId;
    if (!automatic && !launchId) {
      const latest = current.launches?.at(-1);
      // A repeated submission is the launch still running, or the completed one the task still shows. A task waiting to be
      // redone (a failed run, or a check that was returned, did not run or could not be decided) gets a new launch instead of the old run's task_id.
      const running = latest && (latest.status === 'starting' || latest.status === 'unconfirmed' ||
        (latest.status === 'started' && !!latest.taskId && latest.taskId === current.activeRun?.taskId &&
          !data.results.some(row => row.taskId === latest.taskId)));
      const redo = lastRound(current) === 'failed' || workCriterionResults(current, data.verdicts).some(row => Object.hasOwn(workUnpassedResults, row.result));
      launchId = running || (latest && !redo) ? latest!.id : !latest && !current.runIds.length ? 'initial' : randomUUID();
    }
    if (launchId) {
      const saved = current.launches?.find(row => row.id === launchId);
      if (saved && saved.sceneId !== sceneId) throw new AgentError('请在任务来源对话重试派发。', 409);
      const status = await this.recoverLaunch(endpoint, current, launchId);
      if (status.status === 'started' || status.status === 'starting' || status.status === 'unconfirmed')
        return Response.json({ ...status, reused: true }, { status: status.status === 'started' ? 200 : 202, headers });
      if (this.startingItems.get(key) === launchId)
        return Response.json({ ...status, status: 'starting', request_id: launchId, reused: true }, { status: 202, headers });
      if (status.status === 'failed') current = (await this.items.read(endpoint)).items.find(row => row.id === id);
    }
    if (!current) throw new AgentError('工作不存在。', 404);
    // A repeated request has been answered with its original launch above. From here on a new run would start.
    requireStartable(current);
    if (workSelfRun(current.activeRun?.taskId)) throw runStillOut(id, current.activeRun!.taskId);
    if (this.startingItems.has(key)) throw new AgentError('工作正在启动。', 409);
    if (['starting', 'unconfirmed'].includes(current.launches?.at(-1)?.status || ''))
      throw new AgentError('上次派发结果尚未确认，请先查询已有运行。', 409);
    const confirmedFailure = current.launches?.some(row => row.id === dispatchId && row.status === 'failed');
    if (dispatchId !== undefined && (current.dispatch?.id !== dispatchId || current.dispatch.sceneId !== sceneId ||
        (!confirmedFailure && (current.dispatch.error || current.dispatch.expiresAt <= Date.now()))))
      throw new AgentError('Being 接管请求已变化，请重新交给 Being。', 409,
        { next_action: `这次的接管请求过期了或换了新的。用 @work ${id} 读任务上现在的 dispatch：有就带它的 id 重试，没有就不带 dispatch_id 重新 @work run`, retryable: true });
    if (dispatchId === undefined && current.dispatch && !current.dispatch.error && current.dispatch.expiresAt > Date.now())
      throw new AgentError('任务已交给 Being，启动时请使用接管请求 ID。', 409);
    // The threshold comes last: a new run would start now. When a person has to allow it first, the question is saved and nothing starts.
    const [keywords, registered] = await Promise.all([this.settings.keywords(endpoint), this.projects.explicit(endpoint)]);
    // A project a person or the Being registered is its own directory. Any other one, an executor's own project or a directory
    // that is listed only because a run worked in it, is looked up to see where it is.
    const elsewhere = (current.workdirPolicy || 'project') === 'project' && !registered.some(row => row.id === current!.projectId)
      ? (await this.snapshot()).projects.find(row => row.id === current!.projectId)?.directory : undefined;
    const judged = await this.items.update(endpoint, state => {
      const item = state.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      const { ask, grant } = judgeThreshold(state, item, { actor: automatic ? { kind: 'system', id: automatic.rule.executor } : selection!.requestedBy, sceneId,
        executor: selection?.executor, instruction: automatic ? automatic.rule.instruction : selection?.instruction, automatic: automatic?.key, declared: selection?.declared, keywords,
        outside: elsewhere && !directoryProject(registered, elsewhere) ? elsewhere : undefined });
      return { refusal: ask && thresholdAsk(ask, state), grant: grant?.id };
    });
    if (judged.refusal) throw judged.refusal;
    // A 「这次可以」 this dispatch goes ahead on is only held for now. It is used up when the executor has answered with a run (`finishLaunch`).
    const { grant } = judged;
    if (this.startingItems.has(key)) throw new AgentError('工作正在启动。', 409);
    signal.throwIfAborted();
    this.startingItems.set(key, launchId);
    let launch: WorkLaunch | undefined;
    let submitted = false;
    let refused = false;
    let runDirectory: string | undefined;
    try {
      if (launchId) launch = { id: launchId, sceneId, status: 'starting', ...(grant ? { grant } : {}), ...(selection?.requestedBy.kind === 'human' ? { byPerson: true as const } : {}) };
      const snapshot = await this.snapshot();
      if (snapshot.endpoint !== endpoint || this.runtime().endpoint !== endpoint) throw new AgentError('Being 已切换，请重试。', 409);
      // A run that is still out is named first, with how to look at it. What is left for the next check is a run that has ended and is not collected yet.
      const out = this.runOut(current, await this.items.read(endpoint), snapshot.tasks);
      if (out) throw runStillOut(id, out);
      const previousRun = current.runIds.at(-1);
      if (previousRun) await this.requireCollectedRun(endpoint, previousRun);
      const policy = current.workdirPolicy || 'project';
      const project = snapshot.projects.find(row => row.id === current.projectId);
      if (policy === 'project' && !project) throw new AgentError('请先为工作选择项目目录。', 400, {
        next_action: `已有项目先 @work projects 查 id；没有就 @work add-project {"directory":"<绝对路径>","reason":"登记这个工作目录"}，给 directory 不会弹窗。用返回的 project.id 在 @task note 中带 projectId 新建任务，再派发。`, retryable: false,
      });
      // A run that names an executor uses it, even when the task was planned for another one.
      const executor = selection?.executor || automatic?.rule.executor || current.executor || project?.rules?.executor;
      if (!executor) throw new AgentError('请先为任务选择执行器。', 400);
      // Every executor runs inside a directory. Starting this one anywhere would break what the task asked for.
      if (policy === 'none') throw new AgentError(`这条任务设为不使用工作目录（workdirPolicy: none），而执行器 ${executor} 必须在一个目录里运行，所以没有启动。要让执行器来做，请把 workdirPolicy 改成 isolated（每次运行一个空目录）或 project（项目目录）。`, 409);
      // A named executor that cannot run is an error the caller can act on, not a reason to use another one.
      if (selection?.executor && !snapshot.agents?.some(agent => agent.id === selection.executor && agent.available && agent.canExecute !== false)) {
        // An executor that is not there at all is one the client could not reach: it is named as the page names it, and nobody is told to pick another (S7d 2).
        // One that is there and may not run (its permission, its switch) was reached and said no.
        throw snapshot.agents?.some(agent => agent.id === selection.executor && agent.available)
          ? new AgentError(`所选执行器 ${selection.executor} 当前不可用，本次没有启动；请换一个可用执行器再派发。`, 409)
          : agentUnreachable(new AgentError(workNamed('', this.executorName(selection.executor), '现在连不上，这次没有开工。'), 409));
      }
      const planVersion = current.planHistory?.at(-1)?.version || 1;
      const goal = snapshot.goals?.find(row => row.id === current.goalId);
      const goalRevision = workGoalRevision(goal);
      const descriptionIncludesTitle = current.description === current.title || current.description.startsWith(current.title + '\n') || workTitleFromMessage(current.description) === current.title;
      const requirements = workTaskRequirements(current);
      let brief = [!descriptionIncludesTitle && current.title, current.description, requirements, selection?.instruction].filter(Boolean).join('\n\n');
      if (automatic) {
        await this.items.update(endpoint, state => {
          const item = state.items.find(row => row.id === id);
          if (!item) throw new AgentError('工作不存在。', 404);
          const rule = item[automatic.key];
          if (rule?.id !== automatic.rule.id || rule.status !== 'armed' || !this.eligibleRule(item, state.items, automatic.key))
            throw new AgentError('自动规则已变化。', 409);
          rule.status = 'starting';
        });
        brief = [
          current.title, automatic.rule.instruction,
          '以下原始任务和触发记录仅作背景。请按本轮指令执行。',
          current.description.slice(0, 1300),
          requirements,
          automatic.context,
        ].filter(Boolean).join('\n\n');
      }
      if (Buffer.byteLength(brief) > 16000) throw new AgentError('执行指令超过 16000 字节，请缩短后重新派发。', 400);
      const recovery = launch && { key: randomUUID(), executor, submittedAt: Date.now(), planVersion, goalRevision,
        promptHash: createHash('sha256').update(brief).digest('hex') };
      if (launch) {
        launch = { ...launch, recovery };
        await this.saveLaunch(endpoint, id, launch);
      }
      // The executor names the run only after it starts, so an isolated directory is named by this launch.
      const workdir = await prepareRunWorkdir(policy, { projectDirectory: project?.directory, runsDirectory: this.runsDirectory, runId: recovery?.key || randomUUID() });
      runDirectory = policy === 'isolated' ? workdir : undefined;
      const response = await this.handle(new Request('beings://desktop/api/subagent/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint },
        body: JSON.stringify({ brief, workdir, executor, scene_id: sceneId,
          modelSelection: !automatic && current.executor === executor ? current.modelSelection : undefined }),
        // A confirmed launch continues if the caller stops waiting for its receipt.
        signal: launch ? AbortSignal.timeout(60_000) : signal,
      }), recovery ? { key: recovery.key, workId: id, planVersion, goalRevision, runDirectory,
        onCreated: async nativeId => {
          launch = { ...launch!, recovery: { ...recovery, nativeId } };
          await this.saveLaunch(endpoint, id, launch);
          submitted = true;
        },
        onPortalSend: async portalAdmission => {
          if (portalAdmission) {
            launch = { ...launch!, recovery: { ...recovery, portalAdmission } };
            await this.saveLaunch(endpoint, id, launch);
          }
          submitted = true;
        },
      } : { workId: id, planVersion, goalRevision, runDirectory });
      if (!response.ok) {
        if (launch) {
          const failure = answerFailure(response, this.executorName(executor));
          // A request an executor of its own process did not answer in time ends this start: the client has stopped waiting, and whoever
          // started it tries again later (S7d 9). Portal can be asked afterwards whether it took the dispatch, so a start of the
          // built-in executor stays open until that is known, as any start does whose receipt was lost on the way.
          const stopped = failure?.kind === 'executor_no_reply' && executor !== workBuiltInExecutor.id;
          const status = submitted && !stopped && (response.status === 408 || response.status >= 500) ? 'unconfirmed' : 'failed';
          refused = status === 'failed';
          // The event tells what the executor answered, in the words it used. When the client never reached the executor, or
          // never had an answer, there is no such thing: the launch is marked, and the event says what the client itself saw fail.
          const answer = (await response.clone().text()).slice(0, 300);
          if (failure) await this.saveLaunch(endpoint, id, { ...launch, status, error: answerSaid(answer), failure, failedAt: Date.now() }, failureReason(failure, answerSaid(answer)));
          else await this.saveLaunch(endpoint, id, { ...launch, status, error: `执行器启动回执（HTTP ${response.status}）` }, `执行器没有接下这次任务（HTTP ${response.status}）${answer && `：${answer}`}`);
        }
        return response;
      }
      const receipt = await response.clone().json();
      await this.finishLaunch(endpoint, id, receipt.task_id, { executor, sceneId, launch, planVersion, goalRevision, handoff: project?.rules?.handoff, automatic: automatic?.key,
        requestedBy: selection?.requestedBy, declared: selection?.declared, grant });
      // The receipt names the executor this launch actually used, so a Being can tell when its choice was not followed.
      return launch
        ? Response.json({ ...receipt, executor, reused: false }, { status: response.status, headers: { ...headers, 'Content-Type': 'application/json' } })
        : new Response(response.body, { status: response.status, headers: { ...headers, 'Content-Type': 'application/json' } });
    } catch (error) {
      refused = !!launch && !submitted;
      const failure = errorFailure(error, launch?.recovery && this.executorName(launch.recovery.executor));
      if (launch) await this.saveLaunch(endpoint, id, { ...launch, status: submitted ? 'unconfirmed' : 'failed', error: (error as Error).message,
        ...(failure ? { failure, failedAt: Date.now() } : {}) }, failure && failureReason(failure, (error as Error).message));
      throw error;
    } finally {
      this.startingItems.delete(key);
      // No run used a directory whose launch is known to have failed. rmdir only removes it while it is still empty.
      if (runDirectory && refused) await rmdir(runDirectory).catch(() => {});
    }
  }

  /** An executor by the name it has on the page. Its ID is for the record (`actor.id`) and is not what an update says. */
  private executorName(id: string) {
    return id === workBuiltInExecutor.id ? workBuiltInExecutor.name : this.bridge?.name(id) || id;
  }

  private async finishLaunch(endpoint: string, id: string, taskId: string, options: {
    executor: string; sceneId: string; planVersion: number; goalRevision?: WorkGoalRevision; launch?: WorkLaunch; handoff?: WorkProjectRules['handoff'];
    automatic?: 'handoff' | 'wakeup'; pending?: PendingWorkResult; requestedBy?: WorkEventActor; declared?: WorkTouchDeclaration;
    /** The decision whose 「这次可以」 the launch went ahead on. */
    grant?: string;
  }) {
    return this.items.update(endpoint, state => {
      const saved = state.items.find(row => row.id === id)!;
      const recorded = saved.launches?.find(row => row.id === options.launch?.id);
      if (options.launch && (recorded?.recovery?.key !== options.launch.recovery?.key || recorded?.status === 'started')) return saved;
      // The executor has answered with a run. Only now is the 「这次可以」 the launch went ahead on used up.
      const grant = state.decisions!.find(row => row.id === options.grant)?.threshold;
      if (grant) grant.usedAt ??= Date.now();
      if (!saved.runIds.includes(taskId)) {
        saved.runIds.push(taskId);
        recordWorkEvent(state, { type: 'run_started', workId: saved.id, runId: taskId, actor: { kind: 'system', id: options.executor }, source: 'external_receipt',
          cause: options.automatic && { kind: 'system', ref: options.automatic }, title: workUpdateWords.started(this.executorName(options.executor)),
          requestedBy: options.requestedBy && { kind: options.requestedBy.kind, id: options.requestedBy.id } });
      }
      // A person started the item and the executor has answered with a run: whether this dispatch may start is no longer a
      // question (SPEC-S6b 6.3). A start the executor did not take never gets here, and leaves the card as it was.
      if (options.requestedBy?.kind === 'human' || recorded?.byPerson) withdrawThresholdOnStart(state, saved, options.requestedBy?.kind === 'human' ? options.requestedBy : { kind: 'human' });
      (saved.runPlans ??= {})[taskId] = options.planVersion;
      if (options.declared) (saved.runTouches ??= {})[taskId] = options.declared;
      if (options.goalRevision) (saved.runGoals ??= {})[taskId] = options.goalRevision;
      saved.activeRun = { taskId };
      saved.updatedAt = Date.now();
      const outcome = state.results.filter(row => row.taskId === taskId).at(-1);
      if (options.pending && !outcome && !state.pending.some(row => row.taskId === taskId)) state.pending.push(options.pending);
      if (outcome) {
        outcome.planVersion ??= options.planVersion;
        outcome.goalRevision ??= options.goalRevision;
        recordWorkExecution(state, saved, outcome, this.executorName(outcome.executor));
        settleRun(saved);
      }
      if (recorded) Object.assign(recorded, { status: 'started', taskId, error: undefined });
      if (!options.automatic) saved.executor = options.executor;
      if (saved.dispatch && saved.dispatch.id === options.launch?.id) {
        const before = state.items.find(row => row.id === saved.dispatch?.before);
        state.items.splice(state.items.indexOf(saved), 1);
        state.items.splice(before ? state.items.indexOf(before) : state.items.length, 0, saved);
      }
      delete saved.dispatch;
      if (!saved.handoff && !saved.projectHandoffDisabled && options.handoff)
        saved.handoff = { ...options.handoff, id: randomUUID(), sceneId: options.sceneId, kind: 'review', status: 'armed' };
      if (options.automatic) Object.assign(saved[options.automatic]!, { status: 'started', runId: taskId });
      return saved;
    });
  }

  private async recoverLaunch(endpoint: string, item: WorkItem, lookup?: string) {
    const status = this.launchStatus(endpoint, item, lookup);
    const launch = item.launches?.find(row => row.id === status.request_id);
    const recovery = launch?.recovery;
    if (status.status !== 'unconfirmed' || !launch || !recovery) return status;
    let taskId: string | undefined;
    let pending: PendingWorkResult | undefined;
    let notAccepted = false;
    if (recovery.executor === 'internal') {
      const snapshot = await this.readTasks();
      if (snapshot.endpoint === endpoint) taskId = snapshot.tasks.find(task => task.session === `work-${recovery.key}` && task.sceneId === launch.sceneId && !task.parentTaskId)?.id;
      if (!taskId && recovery.portalAdmission) {
        const runtime = this.runtime();
        if (runtime.endpoint !== endpoint) return status;
        const reply = await this.portalRequest(runtime, `/api/subagent/dispatches/${recovery.key}/resolve`,
          { admission: recovery.portalAdmission }, AbortSignal.timeout(3000), {}).then(response => response.ok ? response.json() : undefined).catch(() => undefined);
        if (reply?.status === 'started') taskId = reply.task_id;
        notAccepted = reply?.status === 'not_accepted';
      }
    } else if (recovery.nativeId) {
      const detail = await this.bridge?.adapter(recovery.executor).read(recovery.nativeId).catch(() => undefined);
      const turn = detail?.turns?.find(({ steps }) => steps.some(step => step.kind === 'started' && step.input &&
        createHash('sha256').update(step.input).digest('hex') === recovery.promptHash));
      if (turn) {
        taskId = agentTaskId(recovery.executor, recovery.nativeId);
        pending = { taskId, sceneId: launch.sceneId, expectedTurn: turn.task.id, message: '', submittedAt: recovery.submittedAt, planVersion: recovery.planVersion, goalRevision: recovery.goalRevision };
      }
    } else notAccepted = true;
    if (notAccepted && this.runtime().endpoint === endpoint) {
      const updated = await this.items.update(endpoint, data => {
        const saved = data.items.find(row => row.id === item.id);
        const original = saved?.launches?.find(row => row.id === launch.id && row.recovery?.key === recovery.key);
        if (saved && original && original.status !== 'started') {
          // Who can send it again is the one who sent it: a person presses the button the task has now, a Being dispatches once more.
          // A start whose request to the executor the client saw fail keeps that mark, now that it is known not to have started.
          Object.assign(original, { status: 'failed', error: `已确认原派发未被执行器接收，${original.byPerson ? `可以再点一次「${workStartButton(!!saved.runIds.length)}」` : '可以再派一次'}。`,
            ...(original.failure ? { failedAt: Date.now() } : {}) });
          if (saved.dispatch?.id === original.id) saved.dispatch.error = original.error;
          recordLaunchFailure(data, saved, original.failure ? failureReason(original.failure, original.error!) : original.error!, recovery.executor, undefined, original.failure);
        }
        return saved;
      });
      return updated ? this.launchStatus(endpoint, updated, launch.id) : status;
    }
    if (!taskId || this.runtime().endpoint !== endpoint) return status;
    const project = (await this.projects.list(endpoint)).find(row => row.id === item.projectId);
    const saved = await this.finishLaunch(endpoint, item.id, taskId, { launch, pending, executor: recovery.executor,
      sceneId: launch.sceneId, planVersion: recovery.planVersion, goalRevision: recovery.goalRevision, handoff: project?.rules?.handoff, grant: launch.grant });
    return this.launchStatus(endpoint, saved, launch.id);
  }
  /** `refusal` is what the executor answered when it turned the launch down. */
  /** `reason` is what the failure event says when it knows more than the launch's own error text. */
  private async saveLaunch(endpoint: string, id: string, launch: WorkLaunch, reason?: string) {
    await this.items.update(endpoint, state => {
      const item = state.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      item.launches = [...(item.launches || []).filter(row => row.id !== launch.id), launch];
      if (item.dispatch?.id === launch.id && launch.status === 'failed') item.dispatch.error = launch.error;
      if (launch.status === 'failed') recordLaunchFailure(state, item, reason || launch.error || '', launch.recovery?.executor, undefined, launch.failure);
    });
  }
  /** Finishes a folder choice the Being was told is still open, and reports it as an event in the chat that asked. */
  private async completeProjectChoice(endpoint: string, sceneId: string | undefined, goalId: string | undefined, chosen: string | null) {
    if (this.runtime().endpoint !== endpoint) return;
    try {
      if (!chosen) return await this.reportProjectChoice(endpoint, sceneId, '项目添加已取消', '用户关闭了选目录窗口，没有添加项目。');
      const project = await this.projects.add(endpoint, { directory: chosen }, 'human', goalId);
      await this.reportProjectChoice(endpoint, sceneId, `项目已添加：${project.name}`, `目录：${project.directory}。项目 ID：${project.id}。`);
    } catch (error) {
      await this.reportProjectChoice(endpoint, sceneId, '项目添加失败', (error as Error).message).catch(() => undefined);
    }
  }
  private async reportProjectChoice(endpoint: string, sceneId: string | undefined, title: string, detail: string) {
    // A note is the one event with no item; the wake carries it to the Being like a person's decision does.
    await this.items.appendEvent(endpoint, { type: 'note_added', actor: { kind: 'human', sceneId }, source: 'human_confirmed', title, detail,
      ...(sceneId ? { wake: { class: 'needs_you' as const, sceneId } } : {}) });
    await this.publishWakes(this.runtime());
  }
  /** The goal a directory is to give its new tasks: one that is open, or none. */
  private async projectGoal(endpoint: string, goalId: unknown) {
    if (goalId === '' || goalId === undefined) return undefined;
    if (typeof goalId !== 'string') throw new AgentError('请选择当前 Work 中的目标。', 400);
    requireGoal(await this.items.read(endpoint), goalId);
    return goalId;
  }

  private async goalRequest(request: Request, endpoint: string, id: string | undefined, headers: Record<string, string>) {
    if (request.method === 'GET') {
      const [data, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
      if (!id) return Response.json(data.goals || [], { headers });
      const goal = data.goals?.find(row => row.id === id);
      if (!goal) throw new AgentError('目标不存在。', 404);
      // The tasks of a goal are the ones that name it, with or without a directory. `projects` are the directories that give it to their new tasks.
      const tasks = data.items.filter(item => item.goalId === id).map(item => this.itemView(endpoint, item, data, graceMinutes));
      // How far the goal is: the tasks that are done out of the ones that were not cancelled, and how many wait for the person.
      return Response.json({ ...goal, work_url: `beings://work/${id}`,
        done: tasks.filter(item => item.uiState === 'done').length, total: tasks.filter(item => item.uiState !== 'cancelled').length,
        waiting: tasks.filter(item => item.nextActor === 'you').length,
        tasks: tasks.map(item => ({ id: item.id, title: item.title, uiState: item.uiState, label: item.label, nextActor: item.nextActor, projectId: item.projectId,
          acceptedDeliveryVersion: item.acceptedDeliveryVersion, work_url: `beings://work/${item.id}` })),
        projects: (await this.projects.list(endpoint)).filter(project => project.goalId === id) }, { headers });
    }
    if (id && request.method === 'DELETE') {
      const deleted = await this.items.deleteGoal(endpoint, id, this.actor(request));
      await this.projects.clearGoal(endpoint, id);
      return Response.json({ id: deleted.id, title: deleted.title, deleted: true }, { headers });
    }
    if (request.method !== (id ? 'PATCH' : 'POST')) return new Response(null, { status: 405, headers });
    const input = await request.json();
    if (id && Object.hasOwn(input || {}, 'archived')) {
      if (typeof input.archived !== 'boolean') throw new AgentError('请选择归档或取消归档。', 400);
      const goal = await this.items.setGoalArchived(endpoint, id, input.archived, this.actor(request));
      return Response.json({ ...goal, work_url: `beings://work/${goal.id}` }, { headers });
    }
    const goal = await this.items.saveGoal(endpoint, id, input, { actor: this.actor(request), sceneId: this.besideScene(input?.scene_id) });
    // What a person did to a goal of the Being's is told to the Being, the way an answer to a decision is.
    void this.publishWakes(this.runtime());
    const projectHint = !id && !goal.projectId ? '这个目标还没带项目目录。带上已有项目的 projectId，目标下新建、没写项目的任务会默认用它。' : undefined;
    return Response.json({ ...goal, work_url: `beings://work/${goal.id}`, ...(projectHint ? { project_hint: projectHint } : {}) }, { status: id ? 200 : 201, headers });
  }

  /** 我在哪 of this Being, from the store as it stands. */
  private async whereAmI(endpoint: string) {
    const [data, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
    // One store belongs to one Being, so every Being-owned item in it is this Being's.
    return workHere({ items: data.items.map(item => this.itemView(endpoint, item, data, graceMinutes)), events: data.events || [], verdicts: data.verdicts || [],
      being: {}, goals: data.goals });
  }
  /** What a wake-up carries: the whole text when the event is about the item in the Being's hands, which the event itself put there when they were empty; the count line for any other. */
  private async wakeHere(endpoint: string, event: WorkEvent) {
    const here = await this.whereAmI(endpoint);
    return here.held?.id === event.workId ? here.text : here.count;
  }
  /** What the chat proxy puts in front of a message to the Being: 我在哪 while a task is in its hands, and nothing when none is, so chat stays chat. */
  async workHere(endpoint: string) {
    const here = await this.whereAmI(endpoint);
    return here.held && here.text;
  }

  /**
   * The newest event seq of this Being. The chat proxy takes it when it sends a turn and gives it back to `afterTurn`.
   *
   * A message from the person is a person looking, which starts the scheduler's counts again. It is recorded only while
   * a count is running, so a chat that touches no task still writes nothing.
   *
   * `said` is what the person said, and is absent for a message the client sent itself. It is kept for the turn that
   * follows, where a task the Being takes down comes from these words, and dropped when that turn ends.
   */
  async turnStart(endpoint: string, sceneId: string, said?: string) {
    const chat = JSON.stringify([endpoint, sceneId]);
    if (said === undefined) this.said.delete(chat);
    else this.said.set(chat, said);
    const data = await this.items.read(endpoint);
    const run = autoRun(data.events || [], this.now());
    if (said !== undefined && (run.done || run.running))
      return (await this.items.appendEvent(endpoint, { type: 'person_spoke', at: this.now(), actor: { kind: 'human' }, source: 'human_confirmed', title: '人在对话里发了消息' })).seq;
    return data.eventSeq || 0;
  }

  /**
   * The turn-end gate, held as far as a client can hold it: Heart ends the turn, so this runs after it. The chat proxy
   * calls it when a turn of the main conversation has ended, i.e. its stream was read to the end.
   *
   * With no task in the Being's hands, or with the task accounted for, nothing happens: chat stays chat. Otherwise the block
   * is recorded and `send` puts a gate message into the same chat, which gives the Being another turn to say where the
   * task goes. That turn ends here too. A task blocked `gateBlockLimit` times since the person last spoke (`since` is the
   * seq at that moment) goes to a person as a decision, and no further message is sent.
   *
   * `send` answers whether the Being took the message. It refuses once the chat has had its `gateMessageCap` messages,
   * and `spent` says so beforehand: a turn that would be stopped with no message left to send goes to a person the same
   * way, whichever task it is about. That is the Being accounting for one task per turn and leaving the next one open.
   *
   * A turn the gate lets end goes to the scheduler when the Being put down what it had in it: its last account in this
   * turn was done or putback. A turn that was stopped or went to a person is never scheduled from.
   */
  async afterTurn(endpoint: string, sceneId: string, turnStartSeq: number, chat: ClientChat & { since: number }) {
    const { since, send, spent } = chat;
    this.said.delete(JSON.stringify([endpoint, sceneId]));
    const data = await this.items.read(endpoint);
    // One store belongs to one Being, so every Being-owned item in it is this Being's.
    const gate = turnGate({ items: data.items, events: data.events || [], turnStartSeq, blocksSince: since, being: {} });
    if (gate.verdict === 'pass') {
      const said = data.events?.filter(event => event.type === 'turn_ended' && event.seq > turnStartSeq && event.actor.kind === 'being').at(-1)?.outcome;
      if (gate.why === 'ended' && (said === 'done' || said === 'putback')) await this.scheduleNext(endpoint, sceneId, chat);
      return;
    }
    if (gate.verdict === 'escalate' || spent()) {
      const { decision } = await this.items.escalateGate(endpoint, gate.itemId);
      this.log('turn-gate', JSON.stringify({ event: 'escalated', sceneId, itemId: gate.itemId, decisionId: decision.id }));
      return;
    }
    const { title } = data.items.find(row => row.id === gate.itemId)!;
    const n = gate.blocksSoFar + 1;
    const message = gateMessage(title, gate.itemId, n);
    await this.items.recordGateBlock(endpoint, gate.itemId);
    const sent = await send(message);
    if (sent) await this.items.appendEvent(endpoint, { type: 'gate_message_sent', workId: gate.itemId, actor: turnGateActor,
      source: 'external_receipt', title: workUpdateWords.reminded(n, title), detail: message });
    this.log('turn-gate', JSON.stringify({ event: sent ? 'message-sent' : 'message-not-sent', sceneId, itemId: gate.itemId, n }));
  }

  /**
   * The scheduler, with the Being's hands empty: it hands over the next item, or stops and asks a person when the Being
   * has run on its own up to a limit. `schedule` decides; this records what it decided and says it in the chat.
   *
   * The `schedule_next` event is saved before the message goes out: it is what puts the item into the Being's hands, so
   * 我在哪 in front of that message is about this item.
   */
  private async scheduleNext(endpoint: string, sceneId: string, chat: ClientChat) {
    const [data, settings] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
    const plan = schedule({ items: data.items.map(item => this.itemView(endpoint, item, data, settings.graceMinutes)), events: data.events || [], being: {}, settings,
      now: this.now(), capped: chat.spent(settings.autoRunLimit) });
    if (!plan) return;
    if ('stop' in plan) {
      const decision = await this.items.stopAutoRun(endpoint, plan.stop, sceneId, this.now());
      this.log('schedule', JSON.stringify({ event: 'budget-stop', sceneId, decisionId: decision.id }));
      return;
    }
    await this.items.recordScheduleNext(endpoint, plan.next.id, plan.rule, this.now());
    const sent = await chat.send(scheduleMessage('next', plan.next.title), settings.autoRunLimit);
    this.log('schedule', JSON.stringify({ event: sent ? 'message-sent' : 'message-not-sent', sceneId, itemId: plan.next.id, rule: plan.rule }));
  }

  /**
   * Ends the waits for a time that has come. The bootstrap calls it on its result-collection tick, so nothing fires
   * while the client is closed and a wait that ran out then ends at the first tick after the start.
   *
   * With the Being's hands empty the first of those items comes into them, and the Being is told in the chat it works
   * on the item in. With another item in its hands only the events are recorded: the scheduler puts the item first
   * once that other one is accounted for.
   */
  async wakeDue() {
    const { endpoint } = this.runtime();
    if (!endpoint) return;
    if ((await this.pollExternal(endpoint)).length) await this.publishWakes(this.runtime());
    const woken = await this.items.wakeDue(endpoint, this.now());
    if (!woken.length) return;
    const data = await this.items.read(endpoint);
    const { held } = heldItem({ items: data.items, events: data.events || [], being: {} });
    const sceneId = held && woken.find(event => event.workId === held.item.id && event.seq === held.since)?.wake?.sceneId;
    if (!held || !sceneId || !this.chat) return;
    const sent = await this.chat(endpoint, sceneId).send(scheduleMessage('due', held.item.title), (await this.settings.read(endpoint)).autoRunLimit);
    this.log('schedule', JSON.stringify({ event: sent ? 'due-message-sent' : 'due-message-not-sent', sceneId, itemId: held.item.id }));
  }

  /**
   * Codex threads Work was asked to wait for. There is no completion push from Portal or from the Codex kit, so the
   * same tick that ends a timed wait reads the thread. A read that fails, or a thread still running, changes nothing:
   * Work does not pretend an executor finished. `cursor:` has no kit here and is never polled; the Being hands that back
   * with `@task notify-external`.
   */
  private async pollExternal(endpoint: string) {
    if (!this.bridge) return [];
    const waiting = (await this.items.read(endpoint)).items.filter(item => item.waiting?.handle?.kind === 'external' && item.waiting.handle.ref.startsWith('codex:'));
    const finished = new Map<string, string>();
    for (const item of waiting) {
      const ref = item.waiting!.handle!.ref;
      if (finished.has(ref)) continue;
      const nativeId = ref.slice('codex:'.length);
      if (!nativeId) continue;
      try {
        const detail = await this.bridge.read({ executor: 'codex', nativeId, id: `agent_codex_${nativeId}`, sceneId: '', status: 'unknown', createdAt: 0 });
        const turns = detail.turns ?? [];
        if (!turns.length) continue;
        const status = turns.at(-1)!.task.status;
        if (status === 'running' || status === 'queued' || status === 'unknown') continue;
        finished.set(ref, `Codex 线程 ${nativeId} 的状态是 ${status}，不再是进行中。`);
      } catch {
        // The adapter is not there, or the thread could not be read. Leave the wait.
      }
    }
    const events = [];
    for (const [ref, why] of finished) events.push(...await this.items.settleExternal(endpoint, ref, why, this.now()));
    return events;
  }
  /**
   * The three settings and the last five changes to them, for the page and for `@work config`. With them, what the
   * threshold goes by: the keyword table with its last five changes, and every authorization rule, revoked ones too.
   */
  private async settingsView(endpoint: string): Promise<WorkSettingsView> {
    const [settings, keywords, data] = await Promise.all([this.settings.read(endpoint), this.settings.keywords(endpoint), this.items.read(endpoint)]);
    const events = data.events || [];
    const changed = events.filter(event => event.type === 'settings_changed');
    const row = ({ id, at, actor, detail, readAt }: WorkEvent) => ({ id, at, by: actor.kind, reason: detail ?? null, ...(readAt ? { readAt } : {}) });
    // What 「撤回上一次改动」 would do now: the person's own last change, set back to the value before it.
    const last = changed.filter(event => event.setting && event.actor.kind === 'human').at(-1)?.setting as { key: WorkSettingKey; from: number } | undefined;
    return { settings, meta: workSettings,
      changes: changed.filter(event => event.setting).slice(-5).map(event => ({ ...row(event), ...event.setting! })),
      keywords, keywordChanges: changed.filter(event => event.keyword).slice(-5).map(event => ({ ...row(event), ...event.keyword! })),
      rules: data.authRules || [],
      // What the Being did by itself and a person may not have seen: the directories it registered, and every change of its own that has no read mark yet.
      projects: events.filter(event => event.type === 'project_registered' && event.project).slice(-5).map(event => ({ ...row(event), directory: event.project!.directory })),
      unseen: events.filter(event => (event.type === 'settings_changed' || event.type === 'project_registered') && event.actor.kind === 'being' && !event.readAt).map(event => event.id),
      revert: last && settings[last.key] !== last.from ? { key: last.key, from: settings[last.key], to: last.from } : null };
  }
  /**
   * The Being registered a directory as a project by itself (D10, S5c 第 3 条). It counts, and it is not stopped: what
   * keeps it safe is that a person sees it. One event says who, when, which directory and why, and stays among what the
   * person has not seen until 「规则与设置」 is opened. A directory a person or the Being had registered before is no news.
   */
  private async registerOwnProject(endpoint: string, directory: string, reason: unknown, sceneId: string | undefined, goalId?: string) {
    const known = (await this.projects.explicit(endpoint)).some(row => row.directory === directory);
    const project = await this.projects.add(endpoint, { directory }, 'being', goalId);
    const why = typeof reason === 'string' ? reason.trim().slice(0, 1000) : '';
    if (!known) await this.items.appendEvent(endpoint, { type: 'project_registered', actor: { kind: 'being', sceneId }, source: 'self_report',
      project: { id: project.id, directory: project.directory }, title: workUpdateWords.projectRegistered(project.directory), detail: why || undefined });
    return { project, recorded: !known, why };
  }
  /** One word is added to the keywords of an entry or removed from it, and the event says who did it and why. A word that is already there changes nothing. */
  private async changeKeyword(endpoint: string, input: { touch?: unknown; add?: unknown; remove?: unknown; reason?: unknown }, actor: WorkEventActor) {
    const { touch, word, change, reason, changed } = await this.settings.updateKeywords(endpoint, keywords => {
      const made = keywordChange(keywords, input, actor);
      keywords[made.touch] = made.change === 'added' ? [...new Set([...keywords[made.touch], made.word])] : keywords[made.touch].filter(row => row !== made.word);
      return made;
    });
    if (changed) await this.items.appendEvent(endpoint, { type: 'settings_changed', actor, source: workActorSource(actor), keyword: { touch, word, change },
      title: `设置改动：「${workTouches[touch]}」这一类${change === 'added' ? '加了' : '删了'}「${word}」这个词`, detail: reason || undefined });
    return this.settingsView(endpoint);
  }
  /**
   * A person allowed a dispatch the threshold had stopped, this once or from now on. It starts now, as it was asked for.
   *
   * The answer stands whether or not the run starts. 「这次可以」 is used up by a run that started and by nothing else, so
   * when the start fails the task says so, where the person and the Being both read it, and says the same dispatch can be sent again.
   */
  private async resumeDispatch(endpoint: string, decision: WorkDecision) {
    const { itemId, dispatch } = decision.threshold!;
    if (decision.choice === 'no') return;
    let failure: string | undefined;
    let startedRun: string | undefined;
    try {
      if (dispatch.automatic) await this.dispatchRules(endpoint);
      else {
        const actor: WorkEventActor = { kind: dispatch.by, ...(dispatch.by === 'being' ? { sceneId: dispatch.sceneId } : {}) };
        const response = dispatch.executor === workSelfExecutor ? await this.startSelf(endpoint, itemId, actor, {}, dispatch.declared, dispatch.instruction)
          : await this.startItem(endpoint, itemId, dispatch.sceneId!, AbortSignal.timeout(30_000), {}, undefined,
            { executor: dispatch.executor, instruction: dispatch.instruction, requestedBy: actor, declared: dispatch.declared });
        if (!response.ok) failure = `执行器没有接下这次任务（HTTP ${response.status}）`;
        else if (dispatch.executor === workSelfExecutor) {
          const body = await response.json() as { task_id?: string };
          if (typeof body.task_id === 'string') startedRun = body.task_id;
        }
      }
    } catch (error) {
      failure = (error as Error).message;
    }
    if (startedRun) await this.items.update(endpoint, data => {
      const event = data.events?.filter(row => row.type === 'decision_made' && row.cause?.ref === decision.id).at(-1);
      if (!event) return;
      event.runId = startedRun;
      const step = `item_id ${itemId}，run_id ${startedRun}。下一步直接 @task verify 再 @task end，不用再 @task dispatch。`;
      event.detail = event.detail ? `${event.detail}。${step}` : step;
    });
    await this.items.update(endpoint, data => {
      const item = data.items.find(row => row.id === itemId);
      if (!item) return;
      // A rule that starts by itself stops when its start fails, and keeps why.
      const rule = dispatch.automatic && item[dispatch.automatic];
      if (rule && rule.status === 'failed') failure = rule.error;
      // A launch whose receipt did not come may have started. Nothing is said about it until that is known.
      if (failure === undefined || item.launches?.at(-1)?.status === 'unconfirmed') return;
      recordWorkEvent(data, { type: 'run_failed_to_start', workId: itemId, actor: { kind: 'system', id: dispatch.executor }, source: 'external_receipt', cause: { kind: 'decision', ref: decision.id },
        title: '人批准了这次派发，没能开工；可以原样再派一次',
        detail: `没能开工的原因：${failure}。${rule ? '这是自动规则的派发：重新启用这条规则，它会按原样再派，不用再问人。' : workUpdateWords.resendUnchanged}` });
    });
  }
  /** One setting changes, and the event says who changed what and why. A value that is already the current one changes nothing. */
  private async changeSetting(endpoint: string, input: { key?: unknown; value?: unknown; reason?: unknown }, actor: WorkEventActor) {
    const { key, from, to, reason } = await this.settings.update(endpoint, values => {
      const change = settingChange(values, input);
      values[change.key] = change.to;
      return change;
    });
    // The title is what a person reads among the updates, so it names the setting in the page's words. The key stays in `setting`.
    if (from !== to) await this.items.appendEvent(endpoint, { type: 'settings_changed', actor, source: workActorSource(actor), setting: { key, from, to },
      title: `设置改动：${workSettings[key].label} ${from}→${to} ${workSettings[key].unit}`, detail: reason || undefined });
    return this.settingsView(endpoint);
  }
  /** A person takes back their own last change: the setting goes back to what it was before it. A Being takes back nothing. */
  private async revertSetting(endpoint: string, actor: WorkEventActor) {
    if (actor.kind !== 'human') throw new WorkError('forbidden_boundary', '撤回只能由人来做，撤回的是人自己的上一次改动。你要改配置，用 @work config {key,value,reason?}。', 403);
    const last = (await this.items.read(endpoint)).events?.filter(event => event.type === 'settings_changed' && event.actor.kind === 'human' && event.setting).at(-1)?.setting;
    if (!last) throw new WorkError('not_found', '没有可以撤回的改动：你还没有改过设置。', 404);
    const key = last.key as keyof Awaited<ReturnType<WorkSettings['read']>>;
    const from = await this.settings.update(endpoint, values => {
      const current = values[key];
      values[key] = last.from;
      return current;
    });
    if (from !== last.from) await this.items.appendEvent(endpoint, { type: 'settings_changed', actor, source: workActorSource(actor), setting: { key, from, to: last.from },
      title: `撤回设置改动：${workSettings[key].label} ${from}→${last.from} ${workSettings[key].unit}`, detail: '撤回上一次改动' });
    return this.settingsView(endpoint);
  }

  /** The turn-end gate, read only: whether the Being may stop here or still owes an account of the item in its hands. `afterTurn` is what enforces it. */
  private async gate(endpoint: string, turnStartSeq: unknown) {
    if (!Number.isSafeInteger(turnStartSeq) || (turnStartSeq as number) < 0)
      throw new WorkError('invalid_argument', 'turn_start_seq 必须是不小于 0 的整数：这一轮开始时 @work events 返回的 latest。');
    const data = await this.items.read(endpoint);
    // One store belongs to one Being, so every Being-owned item in it is this Being's.
    return turnGate({ items: data.items, events: data.events || [], turnStartSeq: turnStartSeq as number, being: {} });
  }

  /** `@work end` and its HTTP route: where the item goes when the turn ends. A `done` is refused while a run of the item is still out. */
  private async endItem(endpoint: string, itemId: string, input: Record<string, unknown>, actor: WorkEventActor) {
    const { end, decision } = await this.items.endTurn(endpoint, itemId, { outcome: input.outcome, reason: input.reason, handoff: input.handoff, detail: input.detail, run_id: input.run_id,
      decision_id: input.decision_id, at: input.at, human_check: input.human_check, external: input.external, question: input.question, options: input.options, recommendation: input.recommendation, actor },
    (item, data) => {
      if (this.unsettled(endpoint, item, data))
        throw new WorkError('forbidden_boundary', '还不能算做完：这个任务还有执行在途。等它结束、读过结果再交代做完；现在想停下来等它，用 outcome: waiting 带 run_id。', 409);
    });
    return { end: { outcome: end.outcome, handle: end.handle ?? null, verdictIds: end.verdictIds ?? null }, ...(decision ? { decision } : {}) };
  }

  /** Events, decisions, the turn gate and the owner, waiting, criteria, verdict, complete, cancel, end and reopen actions of an item. Answers `{ ok: true, data }` or `{ ok: false, error: { code, message } }`. */
  private async taskRequest(request: Request, url: URL, endpoint: string, headers: Record<string, string>, [, decisionId, decisionAction, itemId, itemAction, ruleId, ruleAction]: RegExpExecArray) {
    const ok = (data: unknown, status = 200) => Response.json({ ok: true, data }, { status, headers });
    const actor = this.actor(request);
    try {
      if (request.method === 'GET' && url.pathname === '/api/work/events') {
        const integer = (name: string, fallback: number, min: number, max: number) => {
          const raw = url.searchParams.get(name);
          const value = raw === null ? fallback : Number(raw);
          if (raw === '' || !Number.isSafeInteger(value) || value < min || value > max)
            throw new WorkError('invalid_argument', `${name} 必须是 ${min} 到 ${max} 之间的整数，收到的是「${raw}」。`);
          return value;
        };
        return ok(await this.items.events(endpoint, { since: integer('since', 0, 0, Number.MAX_SAFE_INTEGER), limit: integer('limit', 100, 1, 500),
          workId: url.searchParams.get('workId') || undefined }));
      }
      if (request.method === 'GET' && url.pathname === '/api/work/decisions') return ok(await this.items.decisions(endpoint, url.searchParams.get('workId') || undefined));
      if (url.pathname === '/api/work/gate') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const raw = url.searchParams.get('turn_start_seq');
        return ok(await this.gate(endpoint, raw === null || raw === '' ? undefined : Number(raw)));
      }
      const json = () => request.json().catch(() => { throw new WorkError('invalid_argument', '请求体不是合法的 JSON。'); });
      if (url.pathname === '/api/work/settings') {
        if (request.method === 'GET') return ok(await this.settingsView(endpoint));
        if (request.method !== 'PUT') return new Response(null, { status: 405, headers });
        return ok(await this.changeSetting(endpoint, await json() ?? {}, actor));
      }
      if (url.pathname === '/api/work/settings/keywords') {
        if (request.method !== 'PUT') return new Response(null, { status: 405, headers });
        return ok(await this.changeKeyword(endpoint, await json() ?? {}, actor));
      }
      if (url.pathname.startsWith('/api/work/rules')) {
        if (request.method === 'GET') return ruleId ? new Response(null, { status: 405, headers }) : ok((await this.items.read(endpoint)).authRules || []);
        // A rule is a person's standing answer. A Being reads them and changes none: it would be allowing itself.
        if (actor.kind !== 'human') throw new WorkError('forbidden_boundary', '授权规则只有人能撤，也只由人拍板生成。你能读：@work config。同类的事要再做，照常派发，没有规则就会问人。', 403);
        if (request.method !== 'POST' || ruleAction !== 'revoke') return new Response(null, { status: 405, headers });
        return ok(await this.items.revokeRule(endpoint, ruleId, { revokedBy: (await json())?.revokedBy, actor }));
      }
      if (request.method !== 'POST' || url.pathname === '/api/work/events') return new Response(null, { status: 405, headers });
      if (url.pathname === '/api/work/settings/revert') return ok(await this.revertSetting(endpoint, actor));
      const body = await json();
      const input = body && typeof body === 'object' ? body : {};
      if (url.pathname === '/api/work/events/read') return ok((await this.items.markEventsRead(endpoint, input.ids, actor.kind === 'being' ? 'being' : 'human'))
        .map(({ id, readAt, beingReadAt }) => ({ id, readAt, beingReadAt })));
      if (url.pathname === '/api/work/decisions') return ok(await this.items.addDecision(endpoint, {
        workId: input.workId, question: input.question, options: input.options, recommendation: input.recommendation, rule: input.rule, actor }), 201);
      if (decisionAction === 'decide') {
        const decision = await this.items.decide(endpoint, decisionId, { choice: input.choice, decidedBy: input.decidedBy, note: input.note, actor });
        // A dispatch the threshold stopped starts before the Being is told, so what it wakes up to is the run and not only the answer.
        if (decision.threshold) await this.resumeDispatch(endpoint, decision);
        const answered = decision.threshold ? (await this.items.read(endpoint)).decisions!.find(row => row.id === decision.id)! : decision;
        // The person's answer does not wait for the Being to be told. A report that fails stays on its event and is retried with the next result collection.
        void this.publishWakes(this.runtime());
        // 「接着做」 on the scheduler's question hands over the next item right away. Any answer by a person started the counts again.
        const stopped = (await this.items.read(endpoint)).events?.some(event => event.type === 'budget_stop' && event.cause?.ref === decision.id);
        if (stopped && actor.kind === 'human' && decision.choice === 'continue' && decision.sceneId && this.chat)
          void this.scheduleNext(endpoint, decision.sceneId, this.chat(endpoint, decision.sceneId, true)).catch(error => this.log('schedule', String(error)));
        return ok(answered);
      }
      if (decisionAction === 'defer') return ok(await this.items.deferDecision(endpoint, decisionId, { reason: input.reason, reviewAt: input.reviewAt, actor }));
      const view = async () => {
        const [data, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
        return this.itemView(endpoint, data.items.find(row => row.id === itemId)!, data, graceMinutes);
      };
      if (itemAction === 'deliveries') {
        const item = (await this.items.read(endpoint)).items.find(row => row.id === itemId);
        if (!item) throw new WorkError('not_found', `任务不存在：${itemId}`, 404);
        const files = await this.archivedDeliveryFiles(item, input.files);
        const delivery = await this.items.registerDelivery(endpoint, itemId, { summary: input.summary, files, actor });
        void this.publishWakes(this.runtime());
        return ok({ delivery, item: await view() }, 201);
      }
      let created: object | undefined;
      let said: object | undefined;
      if (itemAction === 'owner') {
        // A person who gives the task to an executor stays responsible for it, and says which executor (`executor`). The update names it as the page does.
        if (input.executor !== undefined && (typeof input.executor !== 'string' || input.kind !== 'human' || actor.kind !== 'human' || !(await this.snapshot()).agents?.some(agent => agent.id === input.executor)))
          throw new WorkError('invalid_argument', 'executor 无效：只在人把任务交给一个执行器、自己当负责人时带，并且要是一个已有的执行器。');
        await this.items.setOwner(endpoint, itemId, { kind: input.kind, id: input.id, display: input.display, reason: input.reason, actor, sceneId: this.besideScene(input.scene_id),
          ...(input.executor ? { dispatchedTo: this.executorName(input.executor) } : {}) });
      }
      else if (itemAction === 'waiting') {
        // A null body, or a null kind, ends the wait. Only the object form has room for the required detail.
        const ending = body === null || input.kind === null;
        await this.items.setWaiting(endpoint, itemId, ending ? null : { kind: input.kind, on: input.on, detail: input.detail }, { actor, reason: ending ? input.detail : undefined });
      } else if (itemAction === 'criteria') created = { criterion: await this.items.addCriterion(endpoint, itemId, input.text, actor) };
      else if (itemAction === 'verdicts') created = { verdict: await this.items.addVerdict(endpoint, itemId, { criterionId: input.criterionId, deliveryVersion: input.deliveryVersion,
        result: input.result, evidence: input.evidence, source: input.source, judgedBy: workActorName(actor), actor }) };
      else if (itemAction === 'complete') await this.items.completeWork(endpoint, itemId, { source: input.source, by: actor, note: input.note },
        (item, data) => { if (this.unsettled(endpoint, item, data)) throw new AgentError('请先确认派发并等待执行结束、收集交付后再结案。', 409); });
      else if (itemAction === 'end') said = await this.endItem(endpoint, itemId, input, actor);
      else if (itemAction === 'reopen') await this.items.reopenWork(endpoint, itemId, { reason: input.reason, by: actor, sceneId: this.besideScene(input.scene_id) });
      else await this.items.cancelWork(endpoint, itemId, { reason: input.reason, by: actor, sceneId: this.besideScene(input.scene_id) });
      // What a person did to a task of the Being's is told to the Being: a check they returned, and a task they gave it, cancelled or opened again.
      if (itemAction === 'verdicts' || itemAction === 'reopen' || itemAction === 'owner' || itemAction === 'cancel') void this.publishWakes(this.runtime());
      return ok({ item: await view(), ...created, ...said }, created ? 201 : 200);
    } catch (error) {
      const failure = workFailure(error);
      return new Response(failure.body, { status: failure.status, headers: { ...headers, 'Content-Type': failure.contentType } });
    }
  }

  /**
   * Archives the files of a delivery registered outside a run. They must already exist in the project directory.
   * Missing or unreadable files are refused instead of silently dropped, because the delivery is what later checks look at.
   */
  private async archivedDeliveryFiles(item: WorkItem, input: unknown) {
    const values = input === undefined ? [] : input;
    if (!Array.isArray(values) || values.length > 20 || !values.every(value => typeof value === 'string' && value.trim() && value.length <= 1024))
      throw new WorkError('invalid_argument', 'files 必须是项目内文件路径的数组（最多 20 个）。');
    if (!values.length) return [];
    const project = (await this.snapshot()).projects.find(row => row.id === item.projectId);
    if (!project) throw new WorkError('invalid_argument', '这个任务没有项目目录，不能归档文件；只说明做了什么时请省略 files。');
    const files: WorkDeliveryFile[] = [];
    for (const value of values as string[]) {
      const reference = /^file:/i.test(value) ? localFileReference(value) || value : value;
      const file = await realpath(path.resolve(project.directory, reference)).catch(() => '');
      if (!file || !directoryProject([project], file) || !(await stat(file)).isFile())
        throw new WorkError('invalid_argument', `请选择项目目录中的现有文件：${value}`);
      const saved = await archiveWorkDelivery(path.join(this.projectDirectory, 'deliveries'), project.directory, file);
      if (!saved) throw new WorkError('invalid_argument', `没能归档文件（单个文件不超过 32 MB）：${value}`);
      files.push(saved);
    }
    return files;
  }

  /**
   * The Being's side of a task: it reads who has to move, takes and hands over items, waits, judges, asks, and says where an
   * item goes when its turn ends. It closes an item only through `@work end` with `done`, which the checks have to allow.
   */
  private async taskCommand(endpoint: string, command: string, input: Record<string, unknown>, sceneId?: string) {
    const actor: WorkEventActor = { kind: 'being', sceneId };
    const view = async (itemId: string, extra: object = {}) => {
      const [data, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
      const { id, title, uiState, label, nextActor, stateReason, owner, waiting, verdictSummary } = this.itemView(endpoint, data.items.find(row => row.id === itemId)!, data, graceMinutes);
      return JSON.stringify({ work_id: id, work_url: `beings://work/${id}`, title, uiState, label, nextActor, stateReason, owner: owner ?? null, waiting: waiting ?? null, verdictSummary, ...extra });
    };
    const itemId = input.item_id as string;
    if (command === 'complete') throw new WorkError('forbidden_boundary', '没有 @work complete。做完用 @task end 交代：@task end {"item_id":"…","outcome":"done","reason":"做了什么"}。它要求每条检查项对最新成果都有通过的判定，证据能复查。', 403);
    if (command === 'gate') return JSON.stringify(await this.gate(endpoint, input.turn_start_seq));
    if (command === 'config') {
      // Two fields are about the person's side of the page (what they have not seen, what their take-back would do). The Being is not given them.
      const { unseen: _unseen, revert: _revert, ...config } = input.touch !== undefined || input.add !== undefined || input.remove !== undefined ? await this.changeKeyword(endpoint, input, actor)
        : input.key === undefined && input.value === undefined ? await this.settingsView(endpoint) : await this.changeSetting(endpoint, input, actor);
      return JSON.stringify(config);
    }
    if (command === 'board' || command === 'events' || command === 'here') {
      // A result that just came in belongs on the board, in the events and in 我在哪 before the Being reads them.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.refreshResults(this.runtime()).catch(() => undefined), new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]).finally(() => clearTimeout(timer));
    }
    if (command === 'events') {
      const integer = (name: 'since' | 'limit', fallback: number, min: number, max: number) => {
        const value = input[name] === undefined ? fallback : input[name];
        if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) throw new WorkError('invalid_argument', `${name} 必须是 ${min} 到 ${max} 之间的整数。`);
        return value as number;
      };
      const { events, latest, hasMore } = await this.items.events(endpoint, { since: integer('since', 0, 0, Number.MAX_SAFE_INTEGER), limit: integer('limit', 100, 1, 500),
        workId: typeof input.workId === 'string' ? input.workId : undefined });
      // The Being tool transport clips oversized lines. Keep each event on its own line.
      return `{"latest":${latest},"hasMore":${hasMore},"events":[\n${events.map(event => JSON.stringify(event)).join(',\n')}\n]}`;
    }
    // The text comes first: it is what the Being reads, and the same one a message from the person and a wake-up carry.
    if (command === 'here') {
      const { text, ...here } = await this.whereAmI(endpoint);
      return JSON.stringify({ text, ...here }, null, 1);
    }
    if (command === 'ack') {
      const events = input.upTo !== undefined ? await this.items.acknowledgeEvents(endpoint, input.upTo as number) : await this.items.markEventsRead(endpoint, input.ids as string[], 'being');
      return JSON.stringify({ acknowledged: events.length, seqs: events.map(event => event.seq) });
    }
    if (command === 'board') {
      const views = { mine: '我负责或该我动的', doing: '在做的', unclaimed: '待认领的', all: '全部', open: '还没结束的' };
      const selected = input.view === undefined ? 'open' : input.view as keyof typeof views;
      if (!Object.hasOwn(views, selected) || (selected === 'open' && input.view !== undefined)) throw new WorkError('invalid_argument', 'view 无效：只能是 mine / doing / unclaimed / all，不传就是所有还没结束的任务。');
      const [data, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
      const order = { being: 0, you: 1, executor: 2, nobody: 3 };
      const rows = data.items.map(item => this.itemView(endpoint, item, data, graceMinutes)).filter(item => {
        const closed = item.uiState === 'done' || item.uiState === 'cancelled';
        return selected === 'all' || (selected === 'open' && !closed) || (selected === 'doing' && item.uiState === 'doing')
          || (selected === 'mine' && !closed && (item.owner?.kind === 'being' || item.nextActor === 'being'))
          || (selected === 'unclaimed' && !closed && (!item.owner || item.owner.kind === 'unclaimed'));
      }).sort((a, b) => workUiStateOrder[a.uiState] - workUiStateOrder[b.uiState] || order[a.nextActor] - order[b.nextActor] || b.updatedAt - a.updatedAt).map(item => {
        const goal = data.goals?.find(row => row.id === item.goalId);
        const doneWhen = item.criteria?.length ? item.criteria.map(row => row.text) : item.acceptanceCriteria?.length ? item.acceptanceCriteria : null;
        const delivery = item.latestDelivery;
        // id is what @work create returned and what item_id takes; work_id stays for the callers that read it.
        return { id: item.id, work_id: item.id, work_url: `beings://work/${item.id}`, title: item.title, uiState: item.uiState, label: item.label, nextActor: item.nextActor, owner: item.owner ?? null, waiting: item.waiting ?? null,
          latestDelivery: delivery ? { version: delivery.version, runId: delivery.runId, at: delivery.at, fileCount: delivery.files?.length || 0, files: delivery.files?.slice(0, 20).map(file => file.path),
            ...(delivery.source ? { source: delivery.source, registeredBy: delivery.registeredBy ?? null } : {}) } : null,
          verdictSummary: item.verdictSummary,
          // What a Being needs to pick an item up again. A missing field is null, never a guess.
          resume: { why: item.goal || goal?.outcome || goal?.title || null, doneWhen,
            owner: item.owner ? item.owner.display || item.owner.id || workOwnerKinds[item.owner.kind] : workOwnerKinds.unclaimed,
            waitingOn: item.waiting ? [workWaitingKinds[item.waiting.kind], item.waiting.on, item.waiting.detail].filter(Boolean).join('：') : null,
            pickUp: item.stateReason } };
      });
      return `{"view":${JSON.stringify(selected)},"latest":${data.eventSeq || 0},"items":[\n${rows.map(row => JSON.stringify(row)).join(',\n')}\n]}`;
    }
    if (command === 'decisions') return JSON.stringify(await this.items.decisions(endpoint, typeof itemId === 'string' ? itemId : undefined));
    if (command === 'decide-open') return JSON.stringify(await this.items.addDecision(endpoint, { workId: itemId, question: input.question as string,
      options: input.options as [], recommendation: input.recommendation as string | undefined, actor }));
    if (typeof itemId !== 'string' || !itemId) throw new WorkError('invalid_argument', '缺少 item_id：请指明是哪条任务。');
    if (command === 'end') return view(itemId, await this.endItem(endpoint, itemId, input, actor));
    if (command === 'reopen') await this.items.reopenWork(endpoint, itemId, { reason: input.reason as string | undefined, by: actor });
    else if (command === 'claim') await this.items.setOwner(endpoint, itemId, { kind: 'being', reason: input.reason as string, actor });
    else if (command === 'handoff') {
      const to = input.to as { kind?: unknown; id?: unknown; display?: unknown } | undefined;
      // An executor is not an owner. `setOwner` refuses it and says what to use instead.
      if (to?.kind !== 'human' && to?.kind !== 'being' && to?.kind !== 'executor') throw new WorkError('invalid_argument', 'to.kind 无效：只能交给 human（人）或 being。自己接手用 @task dispatch 派给自己（executor 填 self）。');
      await this.items.setOwner(endpoint, itemId, { kind: to.kind as 'human' | 'being', id: to.id as string | undefined, display: to.display as string | undefined, reason: input.reason as string, actor });
    } else if (command === 'wait') {
      await this.items.setWaiting(endpoint, itemId, input.clear === true ? null : { kind: input.kind, on: input.on, detail: input.detail } as never,
        { actor, reason: input.clear === true ? input.detail as string : undefined });
    } else if (command === 'criteria') return view(itemId, { criterion: await this.items.addCriterion(endpoint, itemId, input.text as string, actor) });
    else return view(itemId, { verdict: await this.items.addVerdict(endpoint, itemId, { criterionId: input.criterionId as string, deliveryVersion: input.deliveryVersion as number | undefined,
      result: input.result as never, evidence: input.evidence as string, source: 'verified', judgedBy: workActorName(actor), actor }) });
    return view(itemId);
  }

  /**
   * A Being starts an item: `@work run` and `@task dispatch`. The answer comes within 6 seconds. A start that takes
   * longer goes on by itself, and the answer is the launch as it stands then.
   */
  private async beingRun(endpoint: string, input: { item_id?: string; scene_id?: string; dispatch_id?: string; request_id?: string; executor?: unknown; instruction?: unknown; touches?: unknown; touches_reason?: unknown }, signal: AbortSignal | undefined, sceneId: string | undefined) {
    const operation = this.handle(new Request(`beings://desktop/api/work/items/${encodeURIComponent(input.item_id!)}/runs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint, 'X-Work-Actor': 'being', ...(sceneId ? { 'X-Work-Scene': sceneId } : {}) },
      body: JSON.stringify({ scene_id: sceneId || input.scene_id, dispatch_id: input.dispatch_id, request_id: input.request_id, executor: input.executor, instruction: input.instruction,
        touches: input.touches, touches_reason: input.touches_reason }),
      signal,
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const response = await Promise.race([operation, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 6000); })]).finally(() => clearTimeout(timer));
    if (response) return response;
    const item = (await this.items.read(endpoint)).items.find(row => row.id === input.item_id);
    if (!item) throw new Error('Work 任务不存在或不属于当前 Being。');
    const lookup = input.dispatch_id || input.request_id;
    const status = lookup ? this.launchStatus(endpoint, item, lookup) : this.launchStatus(endpoint, item);
    // A launch that is still being prepared has not been saved yet; report it instead of the last finished one.
    const pending = this.startingItems.get(endpoint + ':' + item.id);
    const launching = pending && (!lookup || pending === lookup);
    return Response.json({ ...status, ...(launching ? { status: 'starting', request_id: pending, reused: false } : { reused: !!status.request_id }) });
  }

  /**
   * `@task`: the seven verbs a Being works its tasks with. `args` is the verb and, after a space, a JSON object. No
   * verb, or `help`, answers the manual. Beside the seven it takes the commands about goals (`taskGoalCommands`), each
   * the `@work` command of that name, and `help goal` answers the manual of those.
   *
   * Every other answer has one shape: `{ ok: true, … }`, or `{ ok: false, error: { code, message }, next_action?, retryable? }`.
   * A refusal is an answer too and is not thrown, so the Being reads it whole. An answer about a task names it `item_id`
   * and says `label` and `nextActor`: one name for one value, on a board row and everywhere else.
   */
  async task(args: string, signal?: AbortSignal, sceneId?: string) {
    let quote = '';
    let escaped = false;
    for (let i = 0; i < args.length; i++) {
      const char = args[i];
      if (escaped) { escaped = false; continue; }
      if (char === '\\' && quote !== "'") { escaped = true; continue; }
      if (quote) {
        if (char === quote) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '|') {
        return new WorkError('invalid_argument', '@task 是客户端命令，不经过 shell，不能用管道。', 400,
          { next_action: `去掉管道后直接执行：@task ${args.slice(0, i).trimEnd()}`, retryable: false }).body;
      }
    }
    const separator = args.indexOf(' ');
    const verb = separator < 0 ? args : args.slice(0, separator);
    const rest = separator < 0 ? '' : args.slice(separator + 1).trim();
    if (verb === 'help' && rest === 'goal') return taskGoalManual;
    if (!verb || verb === 'help') return taskManual;
    const goal = (response: (endpoint: string) => Promise<Response>) => this.taskGoal(response).catch(error => workFailure(error).body);
    // Reading goals takes no JSON: `goals`, and `goal` with the id of one.
    if (verb === 'goals' || verb === 'goal') return goal(endpoint => this.readGoals(endpoint, verb === 'goal' ? rest : '', signal));
    let input: Record<string, unknown> = {};
    try {
      if (separator >= 0) input = workCommandPayload(rest);
    } catch {
      return new WorkError('invalid_argument', `@task ${verb} 后面要跟一个 JSON 对象。`, 400, { next_action: '照 @task help 里那个动词的例子改', retryable: false }).body;
    }
    if ((taskGoalCommands as readonly string[]).includes(verb)) return goal(endpoint => this.routed(endpoint, verb as typeof taskGoalCommands[number], input, signal, sceneId));
    return this.taskVerb(verb, input, signal, sceneId).catch(error => workFailure(error).body);
  }

  private async taskVerb(verb: string, input: Record<string, unknown>, signal: AbortSignal | undefined, sceneId: string | undefined) {
    const endpoint = this.runtime().endpoint;
    if (!endpoint) throw new WorkError('unspecified', '请先连接 Being。', 409);
    if (!Object.hasOwn(taskVerbs, verb))
      throw new WorkError('invalid_argument', `没有 @task ${verb}。`, 400, { next_action: `动词只有 ${Object.keys(taskVerbs).join('、')}，用法看 @task help`, retryable: false });
    // A field the verb does not take is refused, not dropped: `acceptanceCriteria` sent to note would otherwise make a task with no check and say nothing.
    const fields: readonly string[] = taskVerbs[verb as TaskVerb];
    const stray = Object.keys(input).filter(key => !fields.includes(key));
    if (stray.length) throw new WorkError('invalid_argument', `@task ${verb} 不收这些字段：${stray.join('、')}。`, 400,
      { next_action: verb === 'here' && stray.includes('item_id') ? '@task here 不带字段；要看某件任务用 @work <task_id>，把 <task_id> 换成该任务的 item_id' : fields.length ? `@task ${verb} 能填的字段：${fields.join('、')}` : `@task ${verb} 不带字段`, retryable: false });
    const actor: WorkEventActor = { kind: 'being', sceneId };
    const ok = (body: object) => JSON.stringify({ ok: true, ...body });
    /** What every answer about a task says of it, under the names a board row uses. */
    const view = async (id: string) => {
      const [data, { graceMinutes }] = await Promise.all([this.items.read(endpoint), this.settings.read(endpoint)]);
      const { title, label, nextActor, stateReason } = this.itemView(endpoint, data.items.find(row => row.id === id)!, data, graceMinutes);
      return { item_id: id, title, label, nextActor, stateReason };
    };
    const item = async (id: unknown) => {
      const found = (await this.items.read(endpoint)).items.find(row => row.id === id);
      if (!found) throw new WorkError('not_found', `任务不存在：${JSON.stringify(id)}`, 404, { next_action: '用 @task board 看有哪些任务，item_id 照抄那一行的', retryable: false });
      return found;
    };
    /** A task the Being takes down is its own from the start and waits in the queue. Its checks are kept as written, one check each. */
    const draft = async (said: Record<string, unknown>, parent?: WorkItem) => {
      const checks = taskChecks(said.checks);
      if (said.workdir !== undefined && !['project', 'isolated', 'none'].includes(said.workdir as string))
        throw new WorkError('invalid_argument', 'workdir 只能是 project、isolated 或 none。', 400, { next_action: '不要工作目录的任务写 "workdir":"none"；不写就是项目目录', retryable: false });
      return { ...await this.itemFields({ title: said.title, description: '', goal: said.goal, projectId: said.projectId ?? parent?.projectId ?? '', goalId: said.goal_id, workdirPolicy: said.workdir,
        executor: said.executor ?? '', priority: said.priority ?? 'none', labels: [], dueDate: said.dueDate ?? '', parentId: parent?.id ?? '', blockedBy: said.blockedBy }, true),
        ...(checks.length ? { acceptanceCriteria: checks } : {}) };
    };
    const take = (fields: WorkItemDraft, origin?: WorkOrigin, declared?: WorkTouchDeclaration) => this.items.create(endpoint, fields, 'being', origin, { kind: 'being', reason: 'Being 自己记下的任务' }, declared);

    if (verb === 'here') {
      const { text, held, others } = JSON.parse(await this.taskCommand(endpoint, 'here', {}, sceneId)) as WorkHere;
      if (!held) return JSON.stringify({ ok: true, text, others }, null, 1);
      const { id, uiState: _state, checks, lastEnd, ...rest } = held;
      return JSON.stringify({ ok: true, text, item_id: id, ...rest, checks: checks.map(({ number, ...row }) => ({ check: number, ...row })),
        ...(lastEnd ? { lastEnd: { ...lastEnd, outcome: lastEnd.outcome === 'putback' ? 'drop' : lastEnd.outcome } } : {}), others }, null, 1);
    }
    if (verb === 'board') {
      const board = JSON.parse(await this.taskCommand(endpoint, 'board', input, sceneId)) as { view: string;
        items: { id: string; title: string; label: string; nextActor: string; verdictSummary: { total: number }; resume: { why: string | null; owner: string; pickUp: string } }[] };
      // The Being tool transport clips oversized lines. Keep each task on its own line.
      return `{"ok":true,"view":${JSON.stringify(board.view)},"items":[\n${board.items.map(row => JSON.stringify({ item_id: row.id, title: row.title, label: row.label, nextActor: row.nextActor,
        stateReason: row.resume.pickUp, owner: row.resume.owner, goal: row.resume.why, checks: row.verdictSummary.total })).join(',\n')}\n]}`;
    }
    if (verb === 'note' && input.item_id !== undefined) {
      // With an `item_id` it adds checks to a task that exists, and changes nothing else of it.
      const { id } = await item(input.item_id);
      const others = Object.keys(input).filter(key => key !== 'item_id' && key !== 'checks');
      const checks = taskChecks(input.checks);
      if (others.length || !checks.length) throw new WorkError('invalid_argument', others.length ? `带 item_id 的 @task note 只给已有任务补检查项，不改别的：${others.join('、')} 不收。` : '没有要加的检查项：checks 至少一条。', 400,
        { next_action: `只带 item_id 和 checks：${taskAddChecks(id)}`, retryable: false });
      const { criteria } = await this.items.addCriteria(endpoint, id, checks, actor);
      return ok({ ...await view(id), checks: criteria!.length, added: checks.length });
    }
    if (verb === 'note') {
      const parent = input.parent === undefined ? undefined : await item(input.parent);
      // Without an origin of its own, a task taken down in the turn after a message of the person comes from those words.
      const said = this.said.get(JSON.stringify([endpoint, sceneId]));
      const created = await take(await draft(input, parent), workOrigin(input.origin ?? (said ? { excerpt: said } : undefined), sceneId), touchDeclaration(input));
      return ok({ ...await view(created.id), checks: created.criteria?.length || 0, ...(created.origin ? { origin: created.origin } : {}), ...(created.touches ? { touches: created.touches } : {}) });
    }
    if (verb === 'plan') {
      const children = input.children;
      if (!Array.isArray(children) || !children.length || !children.every(child => child && typeof child === 'object' && !Array.isArray(child)
        && Object.keys(child).every(key => (taskChildFields as readonly string[]).includes(key))))
        throw new WorkError('invalid_argument', `children 是要拆出的子任务，至少一条，每条只收 ${taskChildFields.join('、')}。`, 400,
          { next_action: '照这个改：children:[{"title":"…","checks":["…"]}]', retryable: false });
      const data = await this.items.read(endpoint);
      // One store belongs to one Being, so every Being-owned item in it is this Being's.
      const parent = input.item_id === undefined ? heldItem({ items: data.items, events: data.events || [], being: {} }).held?.item : await item(input.item_id);
      if (!parent) throw new WorkError('invalid_argument', '手上没有任务，要写明拆的是哪一件。', 400, { next_action: '带上 item_id 再发一次；@task board 里有每件任务的 item_id', retryable: false });
      // Every child is checked before the first one is made.
      const drafts: { fields: WorkItemDraft; declared?: WorkTouchDeclaration }[] = [];
      for (const child of children) drafts.push({ fields: await draft(child, parent), declared: touchDeclaration(child) });
      const rows: string[] = [];
      for (const { fields, declared } of drafts) {
        const created = await take(fields, workOrigin(undefined, sceneId), declared);
        rows.push(JSON.stringify({ ...await view(created.id), checks: created.criteria?.length || 0, ...(created.touches ? { touches: created.touches } : {}) }));
      }
      return `${ok(await view(parent.id)).slice(0, -1)},"children":[\n${rows.join(',\n')}\n]}`;
    }
    if (verb === 'dispatch') {
      const target = await item(input.item_id), { id } = target;
      let dispatchScene = sceneId;
      if (!dispatchScene) {
        const data = await this.items.read(endpoint);
        const parent = data.items.find(row => row.id === target.parentId);
        dispatchScene = [workScene(data, id), target.origin?.sceneId, workScene(data, parent?.id), parent?.origin?.sceneId]
          .find(candidate => candidate && this.sceneIds().includes(candidate));
        if (!dispatchScene) throw new WorkError('invalid_argument', '这一轮不在客户端对话里，这件任务也没有可接回的对话，派不出去。', 400,
          { next_action: `先 @task end {"item_id":"${id}","outcome":"waiting","human_check":true} 交代在等，等人在对话里说话时再派；如果是人让你做的，回到那个对话里再派。`, retryable: false });
      }
      const response = await this.beingRun(endpoint, { item_id: id, executor: input.executor, instruction: input.instruction, touches: input.touches, touches_reason: input.touches_reason }, signal, dispatchScene);
      if (!response.ok) throw await routeFailure(response);
      const { task_id, status, executor, reused } = await response.json();
      const next_step = reused ? `已经有一次 self 执行在途（${task_id}）。直接 @task verify 再 @task end，不用再派发。`
        : input.executor === workSelfExecutor ? workSelfReply : workDispatchReply;
      return ok({ ...await view(id), run_id: task_id, status, executor, reused, ...(!sceneId ? { scene_notice: `这一轮不在对话里，按任务原来的对话「${this.sceneLabel(dispatchScene!)}」派出` } : {}), next_step });
    }
    if (verb === 'end') {
      const ending = await item(input.item_id), { id } = ending;
      if (!(taskEndOutcomes as readonly unknown[]).includes(input.outcome))
        throw new WorkError('invalid_argument', `outcome 只能是 ${taskEndOutcomes.join(' / ')}。`, 400, { next_action: 'done 是做完，waiting 是在等，ask 是要问，drop 是放回（带 reason）', retryable: false });
      // What the Being did itself is handed in by judging its checks, so that is what it is told to do first.
      if (input.outcome === 'done' && workSelfRun(ending.activeRun?.taskId) && !workLatestDelivery(ending))
        throw new WorkError('forbidden_boundary', '还不能算做完：这件任务的检查项还没有判过。', 409,
          { next_action: `先用 @task verify 逐条判（check 从 1 到 ${ending.criteria?.length || 0}，证据要能复查），每条都通过再交代 done`, retryable: false });
      const { end, decision } = await this.endItem(endpoint, id, { ...input, outcome: input.outcome === 'drop' ? 'putback' : input.outcome }, actor);
      return ok({ ...await view(id), outcome: input.outcome, handle: end.handle, ...(decision ? { decision_id: decision.id } : {}) });
    }
    if (verb === 'show') {
      const target = await item(input.item_id);
      const data = await this.items.read(endpoint);
      const project = target.projectId ? (await this.projects.list(endpoint)).find(row => row.id === target.projectId) : undefined;
      const goal = target.goalId ? data.goals?.find(row => row.id === target.goalId) : undefined;
      const checks = workCriterionResults(target, data.verdicts || []).map(row => ({
        check: row.number, text: row.criterion.text, result: row.result, criterionId: row.criterion.id,
        ...(row.verdict?.evidence ? { evidence: row.verdict.evidence } : {}),
      }));
      const decisions = (data.decisions || []).filter(row => (row.workId === target.id || row.threshold?.itemId === target.id) && (row.status === 'open' || row.status === 'deferred'))
        .map(row => ({ id: row.id, status: row.status, question: row.question }));
      const history = (data.events || []).filter(event => event.workId === target.id);
      const recent = history.slice(-10).map(event => ({ seq: event.seq, type: event.type, title: event.title, ...(event.detail ? { detail: event.detail.slice(0, 240) } : {}) }));
      const more = (note: string) => history.length > 10 || note
        ? `${note || `这里只有最近 10 条，一共 ${history.length} 条。`}更早的用 @work events {"workId":"${target.id}","since":0}`
        : `动态一共 ${history.length} 条，都在上面。`;
      let shown: Record<string, unknown> = { ...await view(target.id), checks, run_id: target.activeRun?.taskId ?? null, decisions,
        project: project ? { id: project.id, name: project.name, directory: project.directory } : target.projectId ? { id: target.projectId } : null,
        goal: goal ? { id: goal.id, title: goal.title } : null, events: recent, events_total: history.length, events_more: more('') };
      const bytes = () => Buffer.byteLength(JSON.stringify({ ok: true, ...shown }));
      if (bytes() > 8192) shown = { ...shown, checks: checks.map(row => ({ ...row, ...(row.evidence ? { evidence: row.evidence.slice(0, 80) } : {}) })) };
      if (bytes() > 8192) shown = { ...shown, events: recent.map(event => ({ seq: event.seq, type: event.type, title: event.title.slice(0, 80) })), events_more: more('回包太长，动态只留标题。') };
      if (bytes() > 8192) shown = { ...shown, events: [], events_more: more('回包太长，动态没有放进这条回包。') };
      return ok(shown);
    }
    if (verb === 'notify-external') {
      const ref = typeof input.ref === 'string' ? input.ref.trim() : '';
      if (!/^[a-z][a-z0-9_-]*:\S+$/.test(ref)) throw new WorkError('invalid_argument', 'ref 要写成 执行器:编号，和 @task end 的 external.ref 一样，例如 codex:<线程 id>。', 400,
        { next_action: '@task notify-external {"ref":"codex:…"}', retryable: false });
      const woken = await this.items.settleExternal(endpoint, ref, `Being 交回：${ref} 结束了。`, this.now());
      if (!woken.length) throw new WorkError('not_found', `没有任务在等 ${ref}。`, 404, { next_action: 'ref 要和当时 @task end 的 external.ref 一模一样', retryable: false });
      await this.publishWakes(this.runtime());
      return ok({ ref, woken: woken.map(event => ({ item_id: event.workId, scene_id: event.wake?.sceneId ?? null })) });
    }
    const target = await item(input.item_id);
    const { check } = input;
    const criterion = typeof check === 'number' ? target.criteria?.[check - 1] : target.criteria?.find(row => row.id === check);
    if (!criterion) throw new WorkError('not_found', `这件任务没有这条检查项：${JSON.stringify(check)}`, 404,
      { next_action: target.criteria?.length ? `check 填 1 到 ${target.criteria.length} 的序号，或那条检查项的编号（@task here 里的 criterionId）` : '这件任务还没有检查项，没有可判的', retryable: false });
    // What the Being did itself has no executor to hand it in. The first check it judges hands it in: the evidence of that
    // verdict says what was done and where it can be seen, and is registered as the delivery, the Being's own report.
    const selfReport = !workLatestDelivery(target);
    let openedSelf: string | undefined;
    let announcedSelf = false;
    if (selfReport && !workSelfRun(target.activeRun?.taskId)) {
      const snapshot = await this.readTasks();
      const out = this.runOut(target, await this.items.read(endpoint), snapshot.endpoint === endpoint ? snapshot.tasks : []);
      // A run Work started and has not collected yet is out too, even when the task list has not caught up.
      const busy = out || (target.activeRun?.taskId && !workSelfRun(target.activeRun.taskId) ? target.activeRun.taskId : undefined);
      if (busy && !workSelfRun(busy)) throw new WorkError('version_conflict', '这个任务还没有交出成果，不能记录判定。', 409,
        { next_action: '等它交回成果再判', retryable: true });
      // Nothing is running. Open the self run the Being would have had to dispatch, through the same threshold.
      const response = await this.startSelf(endpoint, target.id, actor, {}, touchDeclaration(input));
      if (!response.ok) throw await routeFailure(response);
      const started = await response.json() as { task_id?: string; reused?: boolean };
      if (typeof started.task_id === 'string') openedSelf = started.task_id;
      announcedSelf = !started.reused && !!openedSelf;
    }
    if (selfReport) {
      if (!openedSelf && !workSelfRun(target.activeRun?.taskId)) throw new WorkError('version_conflict', '这个任务还没有交出成果，不能记录判定。', 409,
        { next_action: `自己做的：先 @task dispatch {"item_id":"${target.id}","executor":"self"}，做完再判；派给执行器的：等它交回成果再判`, retryable: false });
      const { evidence } = input;
      if (typeof evidence !== 'string' || !evidence.trim() || Buffer.byteLength(evidence.trim()) > taskSelfEvidenceBytes)
        throw new WorkError('invalid_argument', `自己做的任务，第一次判要带 evidence：一句不超过 ${taskSelfEvidenceBytes} 字节的话，写做了什么、在哪能看到。这句话登记成第 1 版成果。`, 400,
          { next_action: `补上 evidence 再发一次：@task verify {"item_id":"${target.id}","check":${target.criteria!.indexOf(criterion) + 1},"result":${JSON.stringify(input.result ?? '…')},"evidence":"做了什么、在哪能看到"}`, retryable: false });
    }
    await this.items.addVerdict(endpoint, target.id, { criterionId: criterion.id, result: input.result as never, evidence: input.evidence as string, source: 'verified', judgedBy: workActorName(actor), actor, selfReport });
    const data = await this.items.read(endpoint);
    return ok({ ...await view(target.id), check: target.criteria!.indexOf(criterion) + 1, criterionId: criterion.id, result: input.result,
      ...(announcedSelf ? { opened_self: true, run_id: openedSelf, note: `这件在排队，没有执行器在跑，已自动开了一次 self 执行 ${openedSelf} 并登记。判定记在这次执行上。` } : {}),
      verdictSummary: workVerdictSummary(data.items.find(row => row.id === target.id)!, data.verdicts) });
  }

  /** `goals` and `goal <id>`: the goals of this Being, or one of them with the tasks that are under it. */
  private readGoals(endpoint: string, goalId: string, signal?: AbortSignal) {
    return this.handle(new Request(`beings://desktop/api/work/goals${goalId ? '/' + encodeURIComponent(goalId) : ''}`, {
      headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Actor': 'being' }, signal,
    }));
  }
  /**
   * A command that is one request to a route of this client. The routes take the whole of a task or a goal, as the page
   * sends it. `update` and `update-goal` say what changes, and what they leave out stays as it is. A task names its goal
   * as `goal_id`, with `""` for none.
   */
  private async routed(endpoint: string, command: keyof typeof workRoutedCommands, input: Record<string, any>, signal: AbortSignal | undefined, sceneId: string | undefined) {
    const [method, resource] = workRoutedCommands[command];
    const suffix = command === 'note' ? '/notes' : command === 'artifact' ? '/artifacts' : command === 'deliver' ? '/deliveries' : command === 'automate' ? '/automation' : command === 'decline' ? '/dispatch' : '';
    const target = command === 'create' || command === 'create-goal' ? '' : '/' + encodeURIComponent(
      command === 'update-goal' || command === 'archive' || command === 'unarchive' || command === 'delete'
        ? input.goal_id : command === 'link-project' ? input.project_id : input.item_id || input.task_id);
    let body = input;
    if (command === 'automate' || command === 'decline') body = { ...input, scene_id: sceneId || input.scene_id };
    else if (command === 'link-project') body = { goalId: input.goal_id };
    // A goal the Being makes is the Being's to move on, unless it says whose it is.
    else if (command === 'create-goal') body = { owner: { kind: 'being' }, ...input };
    else if (command === 'archive' || command === 'unarchive') body = { archived: command === 'archive' };
    else if (command === 'update-goal') {
      const goal = (await this.items.read(endpoint)).goals?.find(row => row.id === input.goal_id);
      if (goal) body = { title: goal.title, outcome: goal.outcome, acceptanceCriteria: goal.acceptanceCriteria, status: goal.status, ...input };
    } else if (command === 'update') {
      const item = (await this.items.read(endpoint)).items.find(row => row.id === (input.item_id || input.task_id));
      if (item) body = { title: item.title, description: item.description, projectId: item.projectId, executor: item.executor, priority: item.priority, labels: item.labels,
        dueDate: item.dueDate, parentId: item.parentId, ...input };
    }
    if ((command === 'create' || command === 'update') && input.goal_id !== undefined) body = { ...body, goalId: input.goal_id };
    return this.handle(new Request('beings://desktop' + resource + target + suffix, {
      method, headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint, 'X-Work-Actor': 'being', ...(sceneId ? { 'X-Work-Scene': sceneId } : {}) },
      body: JSON.stringify(body), signal,
    }));
  }
  /** A command about goals that `@task` takes beside its seven verbs, answered in the shape every `@task` answer has. */
  private async taskGoal(response: (endpoint: string) => Promise<Response>) {
    const endpoint = this.runtime().endpoint;
    if (!endpoint) throw new WorkError('unspecified', '请先连接 Being。', 409);
    const answered = await response(endpoint);
    if (!answered.ok) throw await routeFailure(answered);
    const body = await answered.json();
    return JSON.stringify(Array.isArray(body) ? { ok: true, goals: body } : { ok: true, ...body });
  }

  async detail(task: import('../../shared/types').SceneTask, endpoint: string) {
    return task.executor ? this.bridge!.read(task) : (await this.readDetails(endpoint, [task.id]))[0];
  }
  async context(id: string, signal?: AbortSignal, sceneId?: string) {
    const endpoint = this.runtime().endpoint;
    if (!endpoint) throw new Error('请先连接 Being。');
    if (id.startsWith('context ')) {
      const page = workCommandPayload(id.slice('context '.length));
      return this.contextPage(page.snapshot, page.offset, endpoint);
    }
    if (id.startsWith('status ')) {
      const item = (await this.items.read(endpoint)).items.find(row => row.id === id.slice('status '.length));
      if (!item) throw new Error('Work 任务不存在或不属于当前 Being。');
      return JSON.stringify(await this.recoverLaunch(endpoint, item));
    }
    const separator = id.indexOf(' ');
    const command = separator < 0 ? id : id.slice(0, separator);
    // Refused before anything is read or sent: no executor hears of it.
    if (Object.hasOwn(workSideDoors, command)) throw new Error(workSideDoor(command as keyof typeof workSideDoors).body);
    if (['here', 'board', 'events', 'ack', 'claim', 'handoff', 'wait', 'criteria', 'verdict', 'decide-open', 'decisions', 'complete', 'end', 'gate', 'reopen', 'config'].includes(command))
      // A refusal that says what to do next reaches the Being whole, as the commands that go through a route already do. Any other one stays its sentence.
      return this.taskCommand(endpoint, command, separator < 0 ? {} : workCommandPayload(id.slice(separator + 1)), sceneId).catch(error => {
        throw error instanceof AgentError && error.next ? new Error(error.body) : error;
      });
    if (id === 'goals' || id.startsWith('goal ') || /^goal_[0-9a-f-]{36}$/.test(id)) {
      const response = await this.readGoals(endpoint, command === 'goal' ? id.slice(separator + 1).trim() : id === 'goals' ? '' : id, signal);
      if (!response.ok) throw new Error(await response.text());
      return response.text();
    }
    if (command === 'run') {
      const input = workCommandPayload(id.slice(separator + 1));
      const response = await this.beingRun(endpoint, input, signal, sceneId);
      if (!response.ok) throw new Error(await response.text());
      return JSON.stringify({ ...await response.json(), work_id: input.item_id, work_url: `beings://work/${input.item_id}`,
        next_step: input.executor === workSelfExecutor ? workSelfReply : workDispatchReply });
    }
    if (Object.hasOwn(workRoutedCommands, command)) {
      const response = await this.routed(endpoint, command as keyof typeof workRoutedCommands, workCommandPayload(id.slice(separator + 1)), signal, sceneId);
      if (!response.ok) throw new Error(await response.text());
      return response.text();
    }
    if (command === 'results' || command === 'result') {
      // Read the saved outcome even if another executor's history is slow.
      let tasks: SceneTask[] = [];
      const legacy = command === 'results' && separator >= 0 ? this.readTasks().then(snapshot => {
        if (snapshot.endpoint === endpoint) tasks = snapshot.tasks;
      }) : Promise.resolve();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled([this.refreshResults(this.runtime()), legacy]),
        new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]).finally(() => clearTimeout(timer));
      const data = await this.items.read(endpoint);
      const results = sceneId ? data.results.filter(result => result.sceneId === sceneId) : data.results;
      if (command === 'result') {
        const result = results.find(row => row.id === id.slice(separator + 1));
        if (!result) throw new Error('该结果不在当前 Being 对话中。');
        return JSON.stringify(result);
      }
      let entries: unknown[];
      if (separator < 0) entries = this.resultPage(results).entries;
      else {
        const ids = new Set(id.slice(separator + 1).trim().split(/\s+/));
        const items = data.items.filter(item => ids.has(item.id));
        if (items.length !== ids.size) throw new Error('Work 任务不存在或不属于当前 Being。');
        const runs = new Map(tasks.map(task => [task.id, task]));
        const { graceMinutes } = await this.settings.read(endpoint);
        entries = items.map(item => this.itemView(endpoint, item, data, graceMinutes)).map(item => ({
          work_id: item.id, work_url: `beings://work/${item.id}`, title: item.title, uiState: item.uiState, label: item.label,
          result: item.activeRun ? null
            : this.resultPage(results.filter(row => row.workItemId === item.id || item.runIds.includes(rootTaskId(row.taskId, runs)))).entries[0] ?? null,
        }));
      }
      // The Being tool transport clips oversized lines. Keep each result on its own line.
      return `[\n${entries.map(entry => JSON.stringify(entry)).join(',\n')}\n]`;
    }
    if (id === 'add-project' || id.startsWith('add-project ')) {
      const input = id === 'add-project' ? {} : workCommandPayload(id.slice('add-project '.length));
      if (input.directory !== undefined && (typeof input.directory !== 'string' || !path.isAbsolute(input.directory))) throw new Error('请提供绝对项目目录。');
      if (input.create !== undefined && typeof input.create !== 'boolean') throw new Error('create 只能是 true 或 false。');
      if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 1000)) throw new Error('reason 是一句不超过 1000 个字符的话：为什么登记这个目录。');
      const goalId = await this.projectGoal(endpoint, input.goal_id);
      let directory: string;
      let created: boolean | undefined;
      // The person picks the folder in the chooser. A directory the Being names is the Being's own registration.
      const source = input.directory === undefined ? 'human' : 'being';
      if (input.directory === undefined) {
        const choice = this.chooseProject();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let expired = false;
        const first = await Promise.race([
          choice.then(chosen => ({ chosen })),
          new Promise<undefined>(resolve => { timer = setTimeout(() => { expired = true; resolve(undefined); }, this.projectChoiceWait); }),
        ]).finally(() => clearTimeout(timer));
        if (expired) {
          // Closing is destroying the visible window the chooser is parented to. Where that is not wired, the window
          // cannot be closed from here and a late answer is still reported.
          const canClose = !!this.cancelProjectChoice;
          if (canClose) this.cancelProjectChoice!();
          void choice.then(chosen => {
            if (chosen || !canClose) void this.completeProjectChoice(endpoint, sceneId, goalId, chosen).catch(() => undefined);
          }).catch(() => undefined);
          return JSON.stringify({ ok: false, error: 'timeout', message: canClose
            ? '选目录窗口已关闭，没有登记。你没有选到目录，项目没有加。若窗口没来得及关上、用户后来选了目录或取消了，结果会作为事件发到当前对话。'
            : '等选目录超时，没有登记。这里关不掉选目录窗口；用户后来选了或取消了，结果会作为事件发到当前对话。' });
        }
        if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('项目添加已取消或 Being 已切换。');
        if (!first?.chosen) return JSON.stringify({ cancelled: true });
        directory = first.chosen;
      } else {
        const requested = path.resolve(input.directory);
        const info = await stat(requested).catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        });
        if (info && !info.isDirectory()) throw new Error('该路径不是文件夹，不能作为项目目录。');
        if (!info && input.create !== true) throw new Error(`项目目录不存在：${requested}。如需新建，请带 create:true。`);
        if (!info) await mkdir(requested, { recursive: true });
        directory = await realpath(requested);
        const home = await realpath(homedir()).catch(() => homedir());
        if (path.parse(directory).root === directory) throw new Error('不能把文件系统根目录添加为项目目录。');
        if (path.relative(directory, home) === '') throw new Error('不能把用户主目录本身添加为项目目录，请选择它下面的子目录。');
        created = !info;
      }
      const usage = '用返回的 project.id 往这个项目里记任务：@task note {"title":"…","projectId":"<project.id>","checks":["…"]}，再用 @task dispatch 一件件派出。';
      if (source === 'human') return JSON.stringify({ project: await this.projects.add(endpoint, { directory }, source, goalId), usage });
      // The Being named the directory itself. It is registered, and a person is shown that it was, with the reason as the Being wrote it.
      const { project, recorded, why } = await this.registerOwnProject(endpoint, directory, input.reason, sceneId, goalId);
      this.log('work-project-added', JSON.stringify({ directory, created, source: 'being' }));
      return JSON.stringify({ project, usage, ...(recorded ? { recorded: why ? '这次登记记了一条动态，人打开「规则与设置」会看到目录和你写的理由。'
        : '这次登记记了一条动态，人会看到「没写理由」。下次带上 reason：一句话说为什么登记这个目录。' } : {}) });
    }
    if (id.startsWith('directory ')) {
      const directory: unknown = JSON.parse(id.slice('directory '.length));
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('项目目录无效。');
      const resolved = await realpath(directory);
      return JSON.stringify({ allowed: !!directoryProject(await this.projects.registered(endpoint), resolved) || await this.isolatedRun(resolved) });
    }
    // Stopping a run is the one thing a Being still does to a run directly: it starts nothing and tells an executor nothing new.
    if (id.startsWith('cancel ')) {
      const input = workCommandPayload(id.slice('cancel '.length));
      const sourceScene = sceneId || input.scene_id;
      const response = await this.handle(new Request(`beings://desktop/api/subagent/tasks/${input.task_id}/cancel`, {
        method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', 'X-Work-Actor': 'being', ...(typeof sourceScene === 'string' ? { 'X-Work-Scene': sourceScene } : {}) },
        body: '{}', signal,
      }));
      if (!response.ok) throw new Error(await response.text());
      return response.text();
    }
    const snapshot = await this.snapshot();
    if (id === 'agents') return JSON.stringify(snapshot.agents);
    if (id === 'projects') return JSON.stringify({ projects: snapshot.projects, usage: '往项目里记任务：@task note {"title":"…","projectId":"<项目的 id>","checks":["…"]}；任务的状态看 @task board。' });
    if (!id) return JSON.stringify({ agents: snapshot.agents, projects: snapshot.projects, items: snapshot.items, tasks: snapshot.tasks.map(({ userMessage: _message, ...task }) => task) });
    if (id.startsWith('project ')) {
      const project = snapshot.projects.find(project => project.id === id.slice('project '.length));
      if (!project) throw new Error('项目不存在或不属于当前 Being。');
      return JSON.stringify({ project, goal: snapshot.goals?.find(goal => goal.id === project.goalId), items: snapshot.items?.filter(item => item.projectId === project.id), tasks: snapshot.tasks.filter(task => task.projectId === project.id).map(({ userMessage: _message, ...task }) => task) });
    }
    const item = snapshot.items?.find(row => row.id === id);
    if (!item && !snapshot.tasks.some(task => task.id === id)) throw new Error('Work 任务不存在或不属于当前 Being。');
    const tasks = snapshot.tasks;
    const byId = new Map(tasks.map(task => [task.id, task]));
    const roots = new Set(item?.runIds || []);
    if (!item) {
      let root = byId.get(id)!;
      while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
      roots.add(root.id);
    }
    const chain = tasks.filter(task => {
      let ancestor = task;
      while (ancestor.parentTaskId && byId.has(ancestor.parentTaskId)) ancestor = byId.get(ancestor.parentTaskId)!;
      return roots.has(ancestor.id);
    }).sort((a, b) => a.createdAt - b.createdAt);
    const details = await Promise.all(chain.map(task => this.detail(task, snapshot.endpoint)));
    if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('上下文读取已取消或 Being 已切换。');
    const summarize = (steps: SubagentStep[]) => steps.map(({ attachments, ...step }) => attachments?.length
      ? { ...step, attachments: attachments.map(({ type, name }) => ({ type, name })) } : step);
    const conversation = details.map(({ taskId, steps, turns }, index) => ({
      taskId, steps: summarize(steps), turns: turns?.map(turn => ({ task: turn.task, steps: summarize(turn.steps) })),
      request: chain[index].userMessage || chain[index].brief,
    }));
    const text = JSON.stringify({ item, tasks: chain, conversation });
    if (text.length <= 12000) return text;
    for (const [key, saved] of this.contexts) if (saved.expires < Date.now() || saved.endpoint !== endpoint) this.contexts.delete(key);
    if (this.contexts.size >= 8) this.contexts.delete(this.contexts.keys().next().value!);
    const token = randomUUID();
    this.contexts.set(token, { endpoint, taskId: id, text, expires: Date.now() + 600000 });
    return this.contextPage(token, 0, endpoint);
  }

  nativeHost(host: string) { return this.bridge?.hasNative(host) || false; }
  async native(request: Request): Promise<Response> {
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
    if (request.headers.get('Origin') && request.headers.get('Origin') !== origin) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': `Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}` } });
    const endpoint = this.runtime().endpoint;
    if (!endpoint || request.headers.get('X-Being-Endpoint') !== endpoint) return new Response(null, { status: 409, headers });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    try {
      const url = new URL(request.url);
      const sceneId = request.headers.get('X-Work-Scene');
      const adapter = this.bridge!.adapter(url.hostname);
      const response = await adapter.native!(request, {
        created: async nativeId => { await this.items.rememberNative(endpoint, agentTaskId(adapter.id, nativeId)); },
        turn: async (nativeId, submit) => {
          if (!sceneId || !this.sceneIds().includes(sceneId)) return (await submit()).response;
          const root = agentTaskId(adapter.id, nativeId);
          return this.withContinuation(endpoint, root, async (owner, goal) => {
            const versions = request.headers.has(workPlanVersionHeader) ? this.continuationVersions(owner, goal, request) : {};
            const submittedAt = Date.now();
            const { response, receipt } = await submit();
            if (receipt && response.ok) {
              const turn = 'turnId' in receipt ? { expectedTurn: root + ':' + receipt.turnId } : receipt;
              await this.recordContinuation(endpoint, root, root, versions, { taskId: root, sceneId, submittedAt, message: '', ...turn });
            }
            return response;
          });
        },
      });
      this.bridge!.invalidate();
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: { ...headers, 'Content-Type': response.headers.get('content-type') || 'application/json' } });
    } catch (error) {
      return error instanceof AgentError ? new Response(error.body, { status: error.status, headers: { ...headers, 'Content-Type': error.contentType } }) : Response.json({ error: (error as Error).message }, { status: 502, headers });
    }
  }
  async handle(request: Request, launch?: LaunchTransport): Promise<Response> {
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
    const source = request.headers.get('Origin');
    if (source && source !== origin) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE', 'Access-Control-Allow-Headers': `Cache-Control, Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}` } });
    const url = new URL(request.url);
    if (!this.matches(url.pathname)) return new Response(null, { status: 404, headers });
    const runtime = this.runtime();
    const agent = workAgentPath.exec(url.pathname);
    if ((!runtime.endpoint && !agent) || request.headers.get('X-Being-Endpoint') !== runtime.endpoint) return Response.json({ error: 'Being 连接已变化，请重新打开 Work。' }, { status: 409, headers });
    try {
      if (agent) {
        const [, id, connect] = agent;
        if (!id && request.method === 'GET') {
          this.bridge?.invalidate();
          const [snapshot, external] = await Promise.all([this.readTasks(), this.bridge?.connections()]);
          const ready = !!snapshot.subagentReady;
          const internal: WorkAgentConnection = { id: 'internal', name: '内置 Subagent', available: ready, canExecute: ready,
            ...(ready ? {} : { diagnostic: 'unavailable', message: '请在模型设置中检查 Subagent 配置和 Portal 运行状态。' }) };
          return Response.json([internal, ...(external || [])], { headers });
        }
        if (!this.bridge) throw new AgentError('执行器连接服务尚未就绪。', 503);
        if (id && connect && request.method === 'POST') {
          await this.bridge.connect(id);
          return Response.json({ restartRequired: true }, { headers });
        }
        if (id && !connect && request.method === 'PATCH') {
          const body = await request.json().catch(() => null);
          if (typeof body?.enabled !== 'boolean') throw new AgentError('请选择是否允许此执行器在 Work 中执行。', 400);
          return Response.json(await this.bridge.setExecutionEnabled(id, body.enabled), { headers });
        }
        return new Response(null, { status: 405, headers });
      }
      const goal = workGoalPath.exec(url.pathname);
      if (goal) return await this.goalRequest(request, runtime.endpoint, goal[1], headers);
      const taskRoute = workTaskPath.exec(url.pathname);
      if (taskRoute) return await this.taskRequest(request, url, runtime.endpoint, headers, taskRoute);
      if (url.pathname.startsWith('/api/work/items')) return await this.itemRequest(request, url.pathname, runtime.endpoint, headers);
      const session = workSessionPath.exec(url.pathname);
      if (session) {
        if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
        const [, id] = session;
        const input = await request.json();
        if (typeof input?.projectVisible !== 'boolean') throw new AgentError('请选择会话是否在项目列表中显示。', 400);
        const { endpoint, tasks } = await this.snapshot();
        if (endpoint !== runtime.endpoint) throw new AgentError('Being 连接已变化，请重新打开 Work。', 409);
        const byId = new Map(tasks.map(task => [task.id, task]));
        if (!byId.has(id) || rootTaskId(id, byId) !== id) throw new AgentError('执行会话不存在。', 404);
        await this.items.update(endpoint, data => {
          const hidden = new Set(data.hiddenProjectSessionIds);
          if (input.projectVisible) hidden.delete(id);
          else hidden.add(id);
          data.hiddenProjectSessionIds = [...hidden];
        });
        return Response.json({ id, projectVisible: input.projectVisible }, { headers });
      }
      if (url.pathname.startsWith('/api/subagent/projects/')) {
        if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
        const id = url.pathname.split('/').at(-1)!;
        const rules = (await request.json()) as (WorkProjectRules & { goalId?: unknown }) | null;
        if (rules && Object.hasOwn(rules, 'goalId')) {
          if (typeof rules.goalId !== 'string') throw new AgentError('请选择有效的所属目标。', 400);
          const goalId = await this.projectGoal(runtime.endpoint, rules.goalId);
          const project = (await this.projects.list(runtime.endpoint)).find(row => row.id === id)
            || (await this.snapshot()).projects.find(row => row.id === id);
          if (!project) throw new AgentError('此项目尚未同步到 Work。', 404);
          const saved = await this.projects.setGoal(runtime.endpoint, project, goalId || '');
          // The directory gives the goal to its new tasks from now on. Its tasks that are under no goal and have not ended come under it too;
          // one that is under another goal stays there. `filled` says how many came.
          const filled = goalId ? await this.items.update(runtime.endpoint, data => {
            requireGoal(data, goalId);
            const loose = data.items.filter(item => item.projectId === saved.id && !item.closed && !item.goalId);
            for (const item of loose) item.goalId = goalId;
            return loose.length;
          }) : 0;
          return Response.json({ ...saved, filled }, { headers });
        }
        const { agents } = await this.snapshot();
        if (!rules || typeof rules.executor !== 'string' || (rules.executor && !agents?.some(agent => agent.id === rules.executor)) ||
          (rules.handoff !== undefined && (!rules.handoff || !agents?.some(agent => agent.id === rules.handoff?.executor) ||
            typeof rules.handoff.instruction !== 'string' || !rules.handoff.instruction.trim() || rules.handoff.instruction.length > 1000)))
          throw new AgentError('请选择可用的项目执行器，并填写审核指令。', 400);
        const saved = await this.projects.setRules(runtime.endpoint, id, {
          executor: rules.executor, handoff: rules.handoff && { executor: rules.handoff.executor, instruction: rules.handoff.instruction.trim() },
        });
        return Response.json(saved, { headers });
      }
      if (!['GET', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers });
      if (url.pathname === '/api/work/results' && request.method === 'GET') {
        return Response.json(this.resultPage((await this.items.read(runtime.endpoint)).results, url.searchParams.get('before')), { headers });
      }
      if (url.pathname === '/api/work/results/read' && request.method === 'POST') {
        const { id } = await request.json();
        await this.items.update(runtime.endpoint, data => {
          const result = data.results.find(row => row.id === id);
          if (!result) throw new AgentError('工作结果不存在。', 404);
          result.read = true;
        });
        return Response.json({ id }, { headers });
      }
      if (url.pathname === '/api/work/imports') {
        if (request.method === 'POST') {
          const input = await request.json();
          try { const selection = await this.imports.save(runtime.endpoint, input); this.bridge?.invalidate(); return Response.json(selection, { headers }); }
          catch (error) { return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
        }
        const [selection, data] = await Promise.all([this.imports.read(runtime.endpoint), this.items.read(runtime.endpoint)]);
        const managed = managedNativeSessions(data);
        const taskIds = selection.taskIds.filter(id => !managed.has(id));
        const external = await this.bridge?.snapshot(taskIds);
        return Response.json({ ...selection, taskIds, projects: external?.projects || [],
          tasks: external?.tasks.filter(task => !managed.has(task.id)) || [], agents: external?.agents || [] }, { headers });
      }
      if (url.pathname === '/api/subagent/projects') {
        if (request.method === 'GET') return Response.json(await this.projects.registered(runtime.endpoint), { headers });
        const input = await request.json();
        const goalId = await this.projectGoal(runtime.endpoint, input?.goalId);
        try {
          const actor = this.actor(request);
          if (actor.kind !== 'being' || typeof input?.directory !== 'string') return Response.json(await this.projects.add(runtime.endpoint, input, 'human', goalId), { status: 201, headers });
          // The directory is the one the store would keep, so a second registration of it is told from the first.
          const directory = path.isAbsolute(input.directory) ? await realpath(input.directory).catch(() => input.directory as string) : input.directory;
          return Response.json((await this.registerOwnProject(runtime.endpoint, directory, input.reason, actor.sceneId, goalId)).project, { status: 201, headers });
        }
        catch (error) { if (error instanceof AgentError) throw error; return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
      }
      const [, , , , id, action] = url.pathname.split('/');
      // The same refusal a Being gets for the command, for a request that says it is a Being's and never went through one.
      if (request.method === 'POST' && request.headers.get('X-Work-Actor') === 'being' && url.pathname.startsWith('/api/subagent/tasks')) {
        const door = !id ? 'start' : action === 'messages' ? 'send' : action === 'steer' || action === 'retry' ? action : undefined;
        if (door) throw workSideDoor(door);
      }
      // History reads must not wait for every executor's project/session discovery.
      if (id && request.method === 'GET' && !action) {
        if (id.startsWith('agent_')) {
          const [selection, data] = await Promise.all([this.imports.read(runtime.endpoint), this.items.read(runtime.endpoint)]);
          if (!selection.taskIds.includes(id) && !managedNativeSessions(data).has(id))
            return Response.json({ error: '会话尚未导入。' }, { status: 404, headers });
          const [, executor, nativeId] = /^agent_([^_]+)_(.+)$/.exec(id)!;
          const detail = await this.bridge!.adapter(executor).read(nativeId);
          const { records: _records, ...conversation } = detail;
          return Response.json(conversation, { headers });
        }
        const internal = await this.readTasks();
        if (!internal.tasks.some(task => task.id === id)) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
        return Response.json((await this.readDetails(runtime.endpoint, [id]))[0], { headers });
      }
      if (!id && request.method === 'GET' && request.headers.get('Cache-Control') === 'no-cache') this.bridge?.invalidate();
      const snapshot = await this.snapshot();
      if (!id && request.method === 'GET') return Response.json(snapshot, { headers });
      if (!id && request.method === 'POST') {
        const input = await request.clone().json();
        if (!input || typeof input.brief !== 'string' || !input.brief.trim() || input.brief.length > 16000 || typeof input.workdir !== 'string' || !path.isAbsolute(input.workdir) || typeof input.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id) || Object.keys(input).some(key => !['brief', 'workdir', 'scene_id', 'executor', 'modelSelection', 'attachments'].includes(key))) return Response.json({ error: '请提供任务说明、项目目录和当前客户端对话。' }, { status: 400, headers });
        if (input.executor !== undefined && typeof input.executor !== 'string') return Response.json({ error: '执行器无效。' }, { status: 400, headers });
        const modelSelection = workModelSelection(input.modelSelection, input.executor);
        const workdir = await realpath(input.workdir).catch(error => { throw workdirError(error, input.workdir); });
        const isolated = launch?.runDirectory === workdir;
        if (!isolated && !directoryProject(snapshot.projects, workdir)) return Response.json({ error: '请先添加此项目目录。' }, { status: 403, headers });
        if (input.executor && input.executor !== 'internal') {
          if (input.attachments !== undefined) return Response.json({ error: '请使用该执行器的原生接口发送附件。' }, { status: 400, headers });
          const submittedAt = Date.now();
          // No bridge to the executors: the client has nothing to reach this one through.
          if (!this.bridge) throw agentUnreachable(new AgentError('执行器连接服务尚未就绪。', 503));
          const receipt = await this.bridge.start(input.executor, workdir, input.brief, modelSelection ?? undefined, launch?.onCreated);
          await this.items.rememberNative(runtime.endpoint, receipt.task_id, { sceneId: input.scene_id, submittedAt, message: input.brief,
            planVersion: launch?.planVersion, goalRevision: launch?.goalRevision });
          return Response.json(receipt, { status: 201, headers });
        }
        // Explicit submission authorizes the imported directory for the internal runtime. Nobody registered it by that: it is listed because a run works in it.
        if (!isolated) await this.projects.add(runtime.endpoint, { directory: input.workdir }, 'run');
      }
      if (id && !snapshot.tasks.some(task => task.id === id)) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
      const task = snapshot.tasks.find(task => task.id === id);
      if (task && request.method === 'GET' && !action) return Response.json(await this.detail(task, runtime.endpoint), { headers });
      if (task && request.method === 'POST' && action === 'retry') {
        if (!this.resultStatus(task.status) || task.status === 'done') throw new AgentError(`只有没做成的那一轮才能点「${workStartButton(true)}」。`, 409);
        if (task.executor) {
          const last = (await this.detail(task, runtime.endpoint)).turns?.at(-1);
          const message = last?.task.userMessage || last?.steps.find(step => step.kind === 'started')?.input;
          if (!message) throw new AgentError('找不到原始运行指令。', 409);
          await this.continueNative(runtime.endpoint, task, task.sceneId || request.headers.get('X-Work-Scene') || '', message, request, true);
          return Response.json({ task_id: task.id }, { status: 201, headers });
        }
      }
      if (task?.executor && request.method === 'POST' && action) {
        if (action === 'cancel') await this.bridge!.cancel(task);
        else {
          const input = await request.json();
          if (typeof input?.message !== 'string' || !input.message.trim() || input.message.length > 16000) return Response.json({ error: '请提供续聊内容。' }, { status: 400, headers });
          if (action === 'steer') {
            if (task.status !== 'running') throw new AgentError('这次运行已经结束，请改用续聊。', 409);
            await this.bridge!.steer(task, input.message);
          } else {
            await this.continueNative(runtime.endpoint, task, task.sceneId || request.headers.get('X-Work-Scene') || '', input.message, request);
          }
        }
        return Response.json({ task_id: id }, { headers });
      }
      if (request.method !== 'POST' || (id && !action)) return new Response(null, { status: 405, headers });
      const input = await request.json();
      delete input.executor;
      delete input.modelSelection;
      const continuing = task && (action === 'messages' || action === 'retry')
        ? rootTaskId(task.id, new Map(snapshot.tasks.map(row => [row.id, row]))) : undefined;
      if (!continuing) return await this.portalRequest(runtime, url.pathname, input, request.signal, headers, launch);
      return await this.withContinuation(runtime.endpoint, continuing, async (owner, goal) => {
        const versions = action === 'retry' ? { planVersion: owner?.runPlans?.[task!.id], goalRevision: owner?.runGoals?.[task!.id] }
          : this.continuationVersions(owner, goal, request);
        if (action === 'messages' && typeof input.message === 'string' && Buffer.byteLength(input.message) > 16000)
          throw new AgentError('续聊内容过长，请缩短后重试。', 400);
        const response = await this.portalRequest(runtime, url.pathname, input, request.signal, headers);
        if (!response.ok) return response;
        const receipt = await response.clone().json();
        await this.recordContinuation(runtime.endpoint, continuing, receipt.task_id, versions);
        return response;
      });
    } catch (error) {
      // An error of the client's own connection to the executor, or of its own wait for an answer, says so in a header (`answerFailure`), next to whatever it says in words.
      if (error instanceof AgentError) return new Response(error.body, { status: error.status, headers: { ...headers, 'Content-Type': error.contentType,
        ...(error.failure ? { [workFailureHeader]: error.failure.kind } : {}) } });
      const failure = error as NodeJS.ErrnoException;
      // Only a Portal that has not written its Work capability files gets this answer. Such a Portal cannot be asked for anything.
      const capabilityFiles = ['.portal-ready.json', '.portal-work.json'].map(file => path.join(this.runtime().directory, file));
      if (failure.code === 'ENOENT' && capabilityFiles.includes(failure.path!))
        return Response.json({ error: '当前 Portal 不支持 Work 续聊，请更新并重启 Portal。' }, { status: 503, headers: { ...headers, [workFailureHeader]: workUnreachable.kind } });
      const reason = fileFailure(failure);
      if (reason) return Response.json({ error: reason }, { status: 500, headers });
      return Response.json({ error: 'Work 请求失败，请检查 Portal 状态后重试。' }, { status: 502, headers });
    }
  }
}
