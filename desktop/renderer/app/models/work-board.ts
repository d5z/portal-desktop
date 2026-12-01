import type { SceneTask, WorkProject } from '../../../shared/types';
import { Store } from '../../shared/models/store';
import type { WorkModel } from './work';
import {
  workBuiltInExecutor, workDispatchedTo, workEventTypes, workFailedLead, workFailedRuns, workFailureSentence, workItemState, workNamed, workNoError, workNotStartedLead, workOwnerKinds, workStartedWith,
  workHumanCause, workUiStateOrder, workUpdateWords, workVerdictResults, workWaitingKinds,
  type WorkAuthRule, type WorkClosed, type WorkCriterion, type WorkDataAdditions, type WorkDecision, type WorkDeliveryFile, type WorkEvent, type WorkEventActor, type WorkEventType, type WorkFailure,
  type WorkGoal, type WorkGoalDraft, type WorkHumanChange, type WorkKeywordTouch, type WorkNextActor, type WorkOwner, type WorkOwnerKind, type WorkSettingsView, type WorkSource, type WorkUiState, type WorkVerdict,
  type WorkVerdictResult, type WorkViewItem, type WorkWaitingKind,
} from './work-view';
import { workSample, workSampleAwayCount } from './work-view-fixtures';

export { workStartButton, workStartedWith } from './work-view';

/** `nonGoals` has no field in the backend contract yet; see NOTES-ui.md. */
export type WorkBoardItem = WorkViewItem & { nonGoals?: string[] };
export interface WorkRun {
  id: string; title?: string; executor?: string; status: SceneTask['status'];
  createdAt: number; endedAt?: number; turns?: number; error?: string;
}
/** Someone who can do a task. An executor is on this list and is never an owner: a task given to one stays yours, and a run starts. */
export interface WorkPerson { kind: WorkOwnerKind | 'executor'; id?: string; display: string }
/** Who can be responsible for a task: a person, a Being, or nobody yet. */
export type WorkOwnerChoice = WorkPerson & { kind: WorkOwnerKind };
export interface WorkBoardData {
  items: WorkBoardItem[]; runs: WorkRun[]; events: WorkEvent[]; decisions: WorkDecision[]; verdicts: WorkVerdict[];
  /** Goals offered for new membership. Archived goals stay separately so existing tasks can still name why they exist. */
  goals: WorkGoal[]; archivedGoals?: WorkGoal[]; projects: WorkProject[]; people: WorkPerson[];
  /** 「规则与设置」 of the sample tasks. Real ones are read from the task service and kept by the board model. */
  settings?: WorkSettingsView;
}

/** 发生了什么 / 为什么 / 下一步点哪里. Every failure the board shows carries all three. */
export interface WorkProblem { what: string; why: string; next: string }

/** The ways `workViewTasks` picks tasks out. None of them is a place to go to: the home reads 等你 from the first, and 全部 is the last. */
export type WorkBoardViewId = 'mine' | 'doing' | 'unclaimed' | 'all';
/** The two pages of the board: the home, and every task behind its filters. */
export type WorkBoardPage = 'home' | 'all';
/**
 * The two ways to look at the home: by who has to move (`progress`), or by what the work is for (`goals`). The list,
 * the rows and the tasks are the same in both; what differs is what the rows are grouped by.
 */
export type WorkLens = 'progress' | 'goals';
/** Where the reader's choice of the two is kept. It is the reader's, not a Being's: one key for the whole client. */
export const workLensKey = 'work.home.lens';
/** What was kept, read as a choice. Nothing kept, or anything that is not one of the two, is `progress`. */
export const workLensOf = (kept: string | null): WorkLens => kept === 'goals' ? 'goals' : 'progress';
/** `project` and `goal` are an ID, `unassigned` for the tasks that have none, or empty for all of them. */
export interface WorkBoardFilter { state: 'open' | WorkUiState; owner: string; project: string; goal: string }

export interface WorkTaskView {
  item: WorkBoardItem;
  state: WorkUiState;
  /** The state in the words the reader sees, as the task contract worded it. */
  label: string;
  nextActor: WorkNextActor;
  owner: string;
  active: boolean;
  lastActionAt: number;
  rounds: number;
  version: number;
  /**
   * Why the task is in its state, in one sentence: what the task service gave as the reason, for every task that is not
   * over. An open decision and a task nobody is responsible for are said here, because the reason does not count them.
   * Empty for a task that is done or cancelled: its state word says all there is.
   */
  why: string;
  /**
   * What the executor said when its round failed, word for word and whole, kept folded under 「详细」 as a quotation. The
   * line never shows it (SPEC-UX4 7): the line is a sentence of ours, so the whole always says more than the line (S7d 3).
   */
  said?: string;
  /** What the client itself saw fail, kept folded under 「详细」. These are the client's own words, so they are no quotation (S7d 2). */
  more?: string;
  /**
   * A sentence of ours that follows `why`, in the reader's words. For a failure the task service says in a field
   * (`WorkFailure`, `workFailureSentence`) it is that sentence: the client could not reach the executor, the executor
   * did not answer in time, or the executor is not signed in. For any other failed round it is what the executor's
   * words come to (`workErrorWords`), and the words themselves are folded (`said`).
   */
  plain?: string;
  /**
   * What to do about a failed round, in a sentence of ours (`workErrorWords`). It names buttons of the page of the
   * task, so it is said there and not on a row, which has none of them (SPEC-UX4 12b 2).
   */
  next?: string;
  /** The newest execution ended without finishing its work (`workFailedRuns`). Read from the executions, never from `why`. */
  failed: boolean;
  /** The newest start of the task never got to a run: the client could not reach the executor, or the executor did not answer in time. */
  stalled: boolean;
  /** Who judged the task done, when it was a Being and not the reader: 「Judy 判定做完」, 「阿青判定做完」. Empty otherwise. */
  closedBy: string;
  project?: WorkProject;
  /** The goal the task counts for (`workGoalOf`). */
  goal?: WorkGoal;
}
export interface WorkCheck { criterion: WorkCriterion; index: number; verdict?: WorkVerdict; history: WorkVerdict[] }
/** Whether the Being was told of an answer to a decision: when it was, or why not yet. Absent while there is no update of the answer to read it from. */
export interface WorkTold { at?: number; error?: string; retrying: boolean }
/** Read from the update of the answer (`decision_made`), which carries the telling. The newest answer counts: a decision can be answered again. */
export function workTold(events: readonly WorkEvent[], decision: Pick<WorkDecision, 'id' | 'status'>): WorkTold | undefined {
  const wake = decision.status !== 'decided' ? undefined : events.filter(event => event.type === 'decision_made' && event.cause?.ref === decision.id).at(-1)?.wake;
  return wake && { at: wake.at, error: wake.at ? undefined : wake.error, retrying: !wake.at && wake.retryAt !== undefined };
}
/**
 * Whether the Being was told that a goal is its own (SPEC-UX4 1b). Read from the newest update a person's change of the
 * goal wrote that carries a telling. Absent for a goal that is not a Being's, and for one the Being made itself.
 */
export function workGoalTold(events: readonly WorkEvent[], goal: Pick<WorkGoal, 'id' | 'owner'>): WorkTold | undefined {
  const wake = goal.owner.kind !== 'being' ? undefined : events.filter(event => event.cause?.kind === 'goal' && event.cause.ref === goal.id && event.wake).at(-1)?.wake;
  return wake && { at: wake.at, error: wake.at ? undefined : wake.error, retrying: !wake.at && wake.retryAt !== undefined };
}
/** The Being's display name. With none, the page keeps saying Being (SPEC-UX7 2). */
export function workBeingName(name?: string) {
  const who = name?.trim();
  return who || 'Being';
}
/**
 * The failure that means a goal was not told: nothing under it was handled in a conversation, and none is open.
 * The task service writes Being here; the page swaps in the display name.
 */
const workGoalUntold = /这个目标下还没有\s*Being\s*在对话里处理过的任务，旁边也没有开着的对话/;
/**
 * The line that says it, under a decision that was answered and under a goal that is a Being's.
 * `name` is the display name of the Being who is responsible. Without one, the line keeps saying Being (SPEC-UX5 2).
 * With a name and an error, the line is only the short sentence. The error is folded under 「为什么没告诉到」 (SPEC-UX7 1).
 */
export const workToldText = (told: WorkTold, name?: string) => {
  const who = name?.trim();
  const toldLine = who ? `已告诉${who}` : '已告诉 Being';
  const missed = who ? `还没有告诉到${who}` : '还没有告诉到 Being';
  const telling = who ? `正在告诉${who}…` : '正在告诉 Being…';
  if (told.at) return `${toldLine} · ${workClock(told.at)}`;
  if (!told.error) return telling;
  if (who) return missed;
  return `${missed}：${told.error.replace(/[。.！!\s]+$/, '')}。${told.retrying ? '过一会儿会自动再试。' : ''}`;
};
/**
 * What is folded under 「为什么没告诉到」 when a named Being was not told (SPEC-UX7 1). The original is kept word for
 * word, with Being replaced by this Being's name. The plain sentence and the action are only for the failure that
 * names no conversation. Absent when there is no name: that line still carries the error itself.
 */
export function workToldWhy(error: string, name: string, retrying = false): { summary: string; text: string; action?: string } {
  const who = workBeingName(name);
  const original = workSitName(error.replace(/[。.！!\s]+$/, '').replace(/Being/g, who), who);
  const specific = workGoalUntold.test(error);
  const plain = specific ? workNamed('这个目标下还没有', who, '在对话里处理过的任务，也没有开着的对话。') : '';
  return {
    summary: '为什么没告诉到',
    text: `${plain}${original}。${retrying ? '过一会儿会自动再试。' : ''}`,
    action: specific ? workNamed('在', who, '开着对话时点「改一改」再保存一次，就会告诉到。') : undefined,
  };
}
/** 「让 … 一起看」: the Being's name when that Being is responsible, and the plain sentence when nobody of that kind is (SPEC-UX5 2). */
export const workLookTogether = (owner: { kind: string; display?: string } | undefined) => {
  const who = owner?.kind === 'being' ? owner.display?.trim() : '';
  return who ? `让${who}一起看` : '让 Being 一起看';
};
/**
 * Which option a decision recommends, and why (SPEC-UX4 2). A recommendation is one line of free words: it names its
 * option by the letter the card gives it (「A，因为…」), or by the label of the option, at its start. `reason`
 * is the rest, without the 「因为」 it opens with. One that names no option has no `id`, and `reason` is all of it.
 */
export function workRecommended(decision: Pick<WorkDecision, 'options' | 'recommendation' | 'threshold'>): { id?: string; reason: string } {
  const text = decision.recommendation?.trim() || '';
  if (!text) return { reason: '' };
  const rest = (from: number) => text.slice(from).replace(/^[\s.．、，,：:；;。—-]+/, '').replace(/^因为/, '');
  // The options of a question about a dispatch have no letter on the card.
  const letter = decision.threshold ? undefined : /^([A-Za-z])(?![A-Za-z])/.exec(text)?.[1].toUpperCase();
  const lettered = letter ? decision.options[letter.charCodeAt(0) - 65] : undefined;
  if (lettered) return { id: lettered.id, reason: rest(1) };
  const named = decision.options.find(option => text.startsWith(option.label));
  return named ? { id: named.id, reason: rest(named.label.length) } : { reason: text };
}
export interface WorkCatchUp { events: WorkEvent[]; missing: number; problem?: WorkProblem; open: boolean }
export interface WorkDispatchDraft {
  title: string; owner?: WorkPerson; criteria: string[]; projectId: string;
  workdir?: NonNullable<WorkViewItem['workdirPolicy']>; goal: string; nonGoals: string;
  /** The goal the task is sent under, when it was sent from the row of one. Left out, the task takes the goal its directory gives new tasks, or none. */
  goalId?: string;
}

/**
 * Whose word an update is, as the tag under it says. Four short names of one make, like the names of the things a Being
 * asks about first (「撤不回的」「要花钱的」): each ends in 的 and can be read without knowing how tasks are kept.
 * The backend's own labels are for the record; the one for `external_receipt` contains a word the interface must not print.
 */
export const workSourceLabels: Record<WorkSource, string> = {
  self_report: '做的人自己说的', verified: '核对过的', human_confirmed: '人确认的', external_receipt: '系统记下的',
};
/** What the task service says of a task that is ready and that nobody took. The line under such a task says the same and how to take it. */
const workUnclaimedReason = '还没有人认领';
/**
 * On a row, which has no button to take the task with, the line says where that is done (SPEC-UX4 12b 2). On the page
 * of the task the same line names the two controls that are there.
 */
export const workUnclaimedHint = '还没有人负责，打开它交给自己或别人';
export const workUnclaimedOnPage = '还没有人负责。点「接手」自己来，或在「更多」里点「交给别人」。';
/** `why` as the page of the task says it: the line of a task nobody is responsible for names the buttons of that page. */
export const workWhyOnPage = (why: string) => why.endsWith(workUnclaimedHint) ? why.slice(0, -workUnclaimedHint.length) + workUnclaimedOnPage : why;
/**
 * The state word the page shows (SPEC-UX7 5). A queued task nobody owns reads 待认领. One somebody owns and that has
 * not started keeps the contract word 排队中. Every other state keeps the word the task arrived with.
 */
export function workStateWord(state: WorkUiState, label: string, owner: { kind: string } | undefined) {
  return state === 'queued' && (!owner || owner.kind === 'unclaimed') ? workOwnerKinds.unclaimed : label;
}
/** A task nobody was named for reads the same as one that was put back: 待认领. The task service counts both as unclaimed. */
export const workOwnerLabel = (owner: Pick<WorkOwner, 'kind' | 'id' | 'display'> | undefined) => !owner ? workOwnerKinds.unclaimed
  : owner.display || (owner.kind === 'human' ? '你' : owner.kind === 'unclaimed' ? workOwnerKinds.unclaimed : owner.id || workOwnerKinds[owner.kind]);
/**
 * Who wrote an update. The parts of the task service that ask before a dispatch, stop a turn that gave no account and
 * hand over the next task each had a name of their own in the record (门槛, 回合结束闸, 排程); to the reader all three are the system.
 */
const workSystemParts = ['threshold', 'turn-gate', 'scheduler'];
export const workActorLabel = (actor: WorkEventActor) => actor.kind === 'system' && workSystemParts.includes(actor.id || '') ? '系统'
  : actor.display || (actor.kind === 'human' ? '你' : actor.kind === 'being' ? 'Being' : '系统');
/** A task a Being closed says so, by name, so the reader knows it was not their own confirmation and can reopen it. */
export const workClosedBy = (closed: WorkClosed | undefined) => closed?.outcome === 'done' && closed.by.kind === 'being' ? workNamed('', closed.by.display || 'Being', '判定做完') : '';
/**
 * The page draws a Chinese name against the characters around it. A name that starts or ends with a Latin letter or a
 * digit keeps the space there, the same rule as `workNamed` (SPEC-UX6 2). The task contract still stores the sentence
 * with the space; only what the page shows closes it. A space between a number and a Chinese word is left as it is.
 */
export function workSitName(text: string, name: string): string {
  if (!name || !text.includes(name)) return text;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const before = /^[A-Za-z0-9]/.test(name) ? text : text.replace(new RegExp(`([\\u4e00-\\u9fff]) (${escaped})`, 'g'), '$1$2');
  return /[A-Za-z0-9]$/.test(name) ? before : before.replace(new RegExp(`(${escaped}) ([\\u4e00-\\u9fff])`, 'g'), '$1$2');
}
export const workClock = (at: number) => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export function workAgo(at: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)} 小时前` : `${Math.floor(minutes / 1440)} 天前`;
}

const active = (run: Pick<WorkRun, 'status'>) => run.status === 'running' || run.status === 'queued';
/**
 * What an executor's error comes to, and what to do about it, in the reader's words (SPEC-UX4 7). The error is read
 * for the five things below and for nothing else; anything it does not name is 「执行时出错了」. The page says `said`
 * and then `next`, and shows the error itself only folded under 「详细」.
 *
 * This reads what an executor said, which S7c 1 and S7d 4 forbade: an executor that reports a timeout of its own
 * database is said to have been silent. SPEC-UX4 7 decided for the plain sentence and keeps the words one click away.
 */
export function workErrorWords(raw: string): { said: string; next: string } {
  if (/ECONNREFUSED|connect.*refused/i.test(raw)) return { said: '执行器没在运行', next: '在 Portal 里确认执行器已启动，再点「再执行一轮」' };
  if (/ETIMEDOUT|timeout/i.test(raw)) return { said: '执行器太久没有回话', next: '可以再执行一轮；连着两次就看看执行器日志' };
  if (/ENOENT/.test(raw)) return { said: '找不到要用的文件或程序', next: '检查任务的工作目录还在不在' };
  if (/EACCES|permission denied/i.test(raw)) return { said: '没有权限', next: '去系统设置给 Portal 授权' };
  return { said: '执行时出错了', next: '展开下面的原文看具体是什么' };
}
/**
 * A failure as the page says it under a line that begins `上一轮失败：`: a sentence of ours (`plain`), what to do about
 * it (`next`), and what is kept folded under 「详细」.
 *
 * `failure` is what the task service knows of the failure from a field (`WorkFailure`): its sentence is said as it is.
 * Where the client could not reach the executor, or had no answer from it, what was kept is the task service's own
 * account (`more`, no quotation). Without the field, the sentence is what the executor's words come to
 * (`workErrorWords`), and the words are folded whole (`said`).
 */
export function workFailureWords(said: string | undefined, failure?: WorkFailure): Pick<WorkTaskView, 'plain' | 'next' | 'said' | 'more'> {
  if (failure?.kind === 'not_signed_in') return { plain: workFailureSentence(failure), said };
  if (failure) return { plain: workFailureSentence(failure), more: said };
  if (!said) return {};
  const words = workErrorWords(said);
  return { plain: words.said, next: words.next, said };
}
/** How one round ended. This describes a single execution, never the task's state. */
export const workRoundEnd: Record<SceneTask['status'], string> = {
  queued: '还没开始', running: '还没结束', done: '结束了', failed: '没做成', cancelled: '被停掉了', interrupted: '被打断了',
  unknown: '还不知道结果', budget_exhausted: '用完了额度', timeout: '超过了时限',
};
/**
 * How a round the Being did itself ended, on the line of that round. `endedAs` is where the Being said the task goes:
 * a stop to ask or to wait put nothing down. A record made before has no `endedAs`, and its turn is read from `lastEnd`
 * when the round is the newest one.
 */
export function workSelfRoundEnd(execution: { status: string; endedAs?: 'done' | 'waiting' | 'ask' | 'putback' } | undefined) {
  if (!execution) return '还在做';
  if (execution.status === 'done') return '做完了';
  return execution.endedAs === 'ask' ? '停下来问你' : execution.endedAs === 'waiting' ? '停下来等' : '放下了，没做完';
}
/** What one execution left behind. */
export function workRunOutcome(run: Pick<WorkRun, 'status'> | undefined, version?: number) {
  if (run && active(run)) return workRoundEnd[run.status];
  if (version) return `交了第 ${version} 版成果`;
  if (!run) return '这次执行的记录还没同步过来';
  return run.status === 'unknown' ? workRoundEnd.unknown : `${workRoundEnd[run.status]}，没有交成果`;
}

export function workTaskView(data: WorkBoardData, item: WorkBoardItem): WorkTaskView {
  const runs = data.runs.filter(run => item.runIds.includes(run.id)).sort((a, b) => a.createdAt - b.createdAt);
  const criteria = new Set(item.criteria?.map(criterion => criterion.id));
  // The task service derived the state of a real task, and it is shown as given. Only a sample task is derived here, by the same function.
  const { uiState: state, label: given, nextActor, stateReason, failure } = 'label' in item ? item
    : workItemState(item, { runs, verdicts: data.verdicts.filter(verdict => criteria.has(verdict.criterionId)) });
  const version = item.latestDelivery?.version ?? Math.max(0, ...(item.executions || []).map(execution => execution.deliveryVersion || 0));
  const project = data.projects.find(row => row.id === item.projectId);
  const open = data.decisions.filter(decision => decision.workId === item.id && decision.status === 'open').length;
  // Every task that is not over says why it is where it is: the task contract's own sentence. It does not count decisions, so an open
  // one is named here. A task nobody is responsible for moves only when someone takes it, so its line says how, after whatever else holds it up.
  const unowned = (!item.owner || item.owner.kind === 'unclaimed') && !item.closed;
  const reason = state === 'done' || state === 'cancelled' ? ''
    : nextActor === 'you' ? (open ? (open > 1 ? `有 ${open} 条决定等你` : '有一条决定等你') : stateReason)
    : unowned ? `${stateReason === workUnclaimedReason ? '' : `${stateReason}。`}${workUnclaimedHint}` : stateReason;
  const last = runs.at(-1);
  // A run whose executor went silent was written down as failed. It is over for the task, whatever its executor still shows.
  const record = item.activeRun ? undefined : (item.executions || []).filter(row => !row.late).sort((a, b) => a.at - b.at).at(-1);
  const lost = record?.lost ? record : undefined;
  // A delivery registered after the failed run takes over, so the failure no longer describes where the task stands.
  const failedAt = lost ? lost.at : last && Object.hasOwn(workFailedRuns, last.status) ? last.endedAt ?? last.createdAt : undefined;
  const failed = failedAt !== undefined && (!item.latestDelivery || item.latestDelivery.at <= failedAt);
  // The task service closes its sentence about a failed round with the executor's error, unchanged. It is cut off whole and
  // kept whole under 「详细」; the line says what it comes to. It is read from that sentence and not from the executor's
  // own record of the run, which may not have it.
  const lead = (Object.keys(workFailedRuns) as (keyof typeof workFailedRuns)[]).map(workFailedLead).find(lead => reason.startsWith(lead));
  const error = lead && reason.slice(lead.length) !== workNoError ? reason.slice(lead.length) : undefined;
  // A start that never got to a run: the task service's own sentence, and under it what the client saw fail. Why a round failed is the
  // task service's to say too, in a field of the state (`failure`). The reason's words are not read for either.
  const stalled = !!failure && reason.startsWith(workNotStartedLead);
  const words = stalled ? { plain: reason.slice(workNotStartedLead.length), more: item.launches?.at(-1)?.error || undefined }
    : lead && (error || failure) ? workFailureWords(error, failure) : {};
  const owner = workOwnerLabel(item.owner);
  return {
    item, state, label: workStateWord(state, given, item.owner), nextActor, version, project, failed, stalled, ...words, closedBy: workClosedBy(item.closed),
    why: workSitName(stalled ? workNotStartedLead : lead && words.plain ? lead : reason, owner),
    owner,
    active: !!item.activeRun || (!lost && runs.some(active)),
    lastActionAt: Math.max(item.updatedAt, ...data.events.filter(event => event.workId === item.id).map(event => event.at)),
    rounds: Math.max(item.runIds.length, item.executions?.length || 0),
    goal: workGoalOf(item, data),
  };
}

/**
 * The goal a task counts for: the one it names (`goalId`). Where the task is done, its project, has nothing to do with
 * it, and a task below another names the goal of the one above it, so nothing is looked up for either.
 */
export function workGoalOf(item: Pick<WorkBoardItem, 'goalId'>, data: Pick<WorkBoardData, 'goals' | 'archivedGoals'>): WorkGoal | undefined {
  return [...data.goals, ...(data.archivedGoals || [])].find(row => row.id === item.goalId);
}
/**
 * One update as the page says it: who, what, and the line under it. `said` is what an executor said word for word, when
 * `detail` says it in the reader's words. `more` is what the sentence left out to stay short and nobody's words, the
 * whole path of a directory: both are kept folded under 「详细」.
 */
export interface WorkEventWords { who: string; title: string; detail?: string; said?: string; more?: string }
export const workMayStillRun = workUpdateWords.mayStillRun;
/**
 * What the task service wrote before it wrote its updates in a reader's words (S7b). A record made then still has
 * these: a title that begins with the task system's own name for the kind of update (交代去向, 门槛放行, 授权规则生成),
 * the sentences below, an executor by its ID, a directory by its whole path.
 */
const before = {
  titled: (event: WorkEvent) => event.title.startsWith(`${workEventTypes[event.type]}：`),
  withdrawnByStart: '人自己点了「开始」，这件任务已经开工。这张没有人答的卡随之作废，不用再答；三个选项一个都没有选。',
  stillRunning: '没能确认它起的进程都停了，可能还有副作用在跑。',
  dispatchedTo: /^派给(\S+(?: \S+)*)执行，我负责$/,
  // What the task service wrote before S7c: these sentences were its own terms, or said something that was not so.
  /** A person gave the task to an executor, with or without the spaces round its name. */
  gaveTo: /^派给 ?(\S+(?: \S+)*?) ?执行，我负责$/,
  /** What the task service wrote before S7d for the same: 「你交给 Codex 去做」 under 「你：」, and the reason again under it. */
  handedTo: /^你交给 ?(\S+(?: \S+)*?) ?去做$/,
  ownerNow: /^负责人改为 (.+)$/,
  reminded: /^闸消息已发（第 (\d+) 次）：([\s\S]*)$/,
  /** 「进入等待：等外部（GitHub 回执）」: the kind of the wait by its name then, and whom it named. */
  waiting: /^(?:进入等待|结束等待)：([^（]+)(?:（([\s\S]+)）)?$/,
  /** Every run a Being did itself and did not finish was said to be put down, also one that only stopped to ask. */
  putDown: '执行结束：放下了，没做完',
  declaredNone: '申报不碰门槛：',
  resend: '照常过门槛。',
};
/** The kind of a wait by the name an update gave it. 「等授权」 is what the wait for a nod was called first. */
const waitingKind = (name: string) => name === '等授权' ? 'authorization' : (Object.keys(workWaitingKinds) as WorkWaitingKind[]).find(kind => workWaitingKinds[kind] === name);
/** Why someone is the owner, as it was written. 「派给Codex执行」, as the page wrote it before, gets the spaces round the name it has now. */
export const workOwnerReason = (reason: string) => {
  const name = before.dispatchedTo.exec(reason)?.[1];
  return name ? workDispatchedTo(name) : reason;
};
/**
 * An update as the page says it. The task service writes every update in the words a reader would use, and the page
 * shows them as stored: a person and a Being that reads the record back read the same sentence.
 *
 * Three things are the page's own. Who wrote it is said by a name a reader knows. What an executor said when its run
 * failed is said in the reader's words where the task service marked why in a field (`WorkFailure`), with the original folded.
 * And the whole path of a directory a Being registered is folded, because the sentence names only its last part.
 *
 * A record made before the task service wrote this way (`before`) is worded here, from the fields the update carries
 * (its type, the outcome, what it asked about, who asked for the run), by the sentences the task service writes now.
 * `people` are the executors by the names they have on the page.
 */
export function workEventWords(event: WorkEvent, data: Pick<WorkBoardData, 'events' | 'decisions' | 'items'> & { people?: readonly WorkPerson[] }): WorkEventWords {
  const { threshold: asked, detail } = event;
  const decision = (id?: string) => data.decisions.find(row => row.id === id);
  const button = () => workStartedWith(data.events, event);
  const executor = (id: string) => id === workBuiltInExecutor.id ? workBuiltInExecutor.name : data.people?.find(person => person.kind === 'executor' && person.id === id)?.display;
  // What an executor reports itself, that it is done and what it delivered, is said under the executor's name (S7c 3).
  // A record made before has only its ID there: the name is the one the executor has on the page.
  const own = ((event.type === 'run_finished' && event.source === 'self_report') || event.type === 'delivery_ready') && event.actor.kind === 'system' && !event.actor.display;
  const who = (own && executor(event.actor.id || '')) || workActorLabel(event.actor);
  // What the waits of a turn are, said by the thing the wait is checked against: a card that asks before a dispatch waits for a nod.
  const waits = (turn: WorkEvent) => turn.handle && (turn.handle.kind === 'decision' && decision(turn.handle.ref)?.threshold ? 'nod' : turn.handle.kind);
  /**
   * The update is the end of a round an executor did not finish, and its detail is what the executor said of that: the
   * record of the round says how it ended. An update with no round to read (a sample one) is such a one when it handed nothing in.
   */
  const failedRun = () => {
    if (event.failure || event.outcome || event.actor.kind !== 'system') return false;
    const record = event.runId ? data.items.find(item => item.id === event.workId)?.executions?.find(row => row.taskId === event.runId) : undefined;
    // A round with a record is one that failed only when the record says so. A record that does not say how it ended
    // (a lost one, kept for what it may still be changing) is not an error to translate.
    return record ? !!record.status && record.status !== 'done' && !record.lost
      : !event.runId && !event.deliveryVersion && event.source === 'external_receipt';
  };
  if (event.type === 'run_finished' && event.title === before.putDown && !event.outcome) {
    // The run ended with the account the Being gave in the same write, which is the next update of the task. A stop to ask or to wait put nothing down.
    const turn = data.events.find(row => row.workId === event.workId && row.seq === event.seq + 1 && row.type === 'turn_ended');
    if (turn?.outcome === 'ask' || turn?.outcome === 'waiting')
      return { who, detail, title: workUpdateWords.selfRunEnded(turn.outcome, { question: turn.detail, waits: waits(turn) }) };
  }
  // The executor's own record of the run says it is not signed in, and the task service wrote that in a field. The update says
  // what that comes to, and what the executor said is folded under it. Without the field its words are shown as it said them.
  if (event.type === 'run_finished' && detail && event.failure?.kind === 'not_signed_in') return { who, title: event.title, detail: workFailureSentence(event.failure), said: detail };
  if (event.type === 'run_finished' && detail && event.source !== 'self_report' && !failedRun()) return { who, title: event.title, detail: detail.replace(before.stillRunning, workMayStillRun) };
  // Any other round that failed says why in the executor's words. The update says what they come to and what to do, and they are folded under it (SPEC-UX4 7).
  if (event.type === 'run_finished' && detail && failedRun()) {
    const words = workErrorWords(detail);
    return { who, title: event.title, detail: `${words.said}。${words.next}`, said: detail };
  }
  if (event.type === 'owner_changed') {
    const name = before.ownerNow.exec(event.title)?.[1], gave = detail && before.gaveTo.exec(detail)?.[1];
    // 「负责人改为 你」 under a task its owner had just given to an executor said nothing of that. The executor is named in the reason,
    // and the reason is not said again under the sentence that names it (S7d 8).
    if (name && gave && event.owner?.kind === 'human') return { who, title: workUpdateWords.handedTo(gave) };
    if (name) return { who, detail: detail && workOwnerReason(detail), title: workUpdateWords.ownerNow(event.owner?.kind || (name === workOwnerKinds.unclaimed ? 'unclaimed' : 'human'), name) };
    const handed = before.handedTo.exec(event.title)?.[1];
    if (handed) return { who, title: workUpdateWords.handedTo(handed), detail: gave ? undefined : detail };
  }
  if (event.type === 'gate_message_sent') {
    const [, n, title] = before.reminded.exec(event.title) || [];
    if (n) return { who, detail, title: workUpdateWords.reminded(n, title) };
  }
  if (event.type === 'threshold_declined' && before.titled(event) && asked?.hits?.length)
    return { who, detail, title: workUpdateWords.declined([...new Set(asked.hits.map(hit => hit.touch))]) };
  if (event.type === 'work_created' && detail?.includes(before.declaredNone)) return { who, title: event.title, detail: detail.replace(before.declaredNone, `${workUpdateWords.declaredNone()}：`) };
  if (event.type === 'run_failed_to_start' && detail?.endsWith(before.resend)) return { who, title: event.title, detail: detail.replace(/原样是指[\s\S]*$/, workUpdateWords.resendUnchanged) };
  if (event.type === 'project_registered' && event.project)
    return { who, title: workUpdateWords.projectRegistered(event.project.directory), detail, more: event.project.directory };
  if (event.type === 'run_started') {
    // A record made before names its executor by its ID (「开始执行：codex」): it is said by the name the executor has on the page.
    const id = event.actor.id || '', name = id === workBuiltInExecutor.id ? workBuiltInExecutor.name : data.people?.find(person => person.kind === 'executor' && person.id === id)?.display;
    return { who, title: id && name && event.title === workUpdateWords.started(id) ? workUpdateWords.started(name) : event.title, detail };
  }
  if (event.type === 'owner_changed' && detail) return { who, title: event.title, detail: workOwnerReason(detail) };
  if (event.type === 'decision_withdrawn' && detail === before.withdrawnByStart) return { who, title: event.title, detail: workUpdateWords.withdrawnByStart(button()) };
  if (!before.titled(event)) return { who, title: event.title, detail };
  if (event.type === 'schedule_next') return { who, detail, title: workUpdateWords.nextUp(event.title.slice(workEventTypes.schedule_next.length + 1)) };
  if ((event.type === 'turn_ended' || event.type === 'waiting_set') && asked) return { who, ...workUpdateWords.held(asked) };
  if (event.type === 'turn_ended' && event.outcome) return { who, detail, title: workUpdateWords.turnEnded(event.outcome, waits(event)) };
  if (event.type === 'threshold_passed' && asked) return { who, ...(event.requestedBy?.kind === 'human' ? workUpdateWords.pressed(asked) : workUpdateWords.passed(asked)) };
  if (event.type === 'rule_created' || event.type === 'rule_revoked')
    return { who, title: event.title.replace(`${workEventTypes[event.type]}：`, ''), detail: event.type === 'rule_created' ? workUpdateWords.ruleRevocable : undefined };
  if (event.type === 'waiting_cleared') {
    // The wait that ended is the one the task's last turn or wait set. When it was for a card that asks before a dispatch, it was for the reader's nod.
    const wait = data.events.filter(row => row.workId === event.workId && row.seq < event.seq && (row.type === 'turn_ended' || row.type === 'waiting_set')).at(-1);
    const card = decision(wait?.handle?.kind === 'decision' ? wait.handle.ref : wait?.threshold?.decisions?.[0]);
    if (card?.threshold) return { who, title: workUpdateWords.nodOver, detail: card.withdrawnBy === 'started' ? workUpdateWords.nodOverByStart(button()) : detail };
  }
  if (event.type === 'waiting_set' || event.type === 'waiting_cleared') {
    const [, name, on] = before.waiting.exec(event.title) || [], kind = name && waitingKind(name);
    if (kind) return { who, detail, title: event.type === 'waiting_set' ? workUpdateWords.waitingSet(kind, on) : kind === 'authorization' ? workUpdateWords.nodOver : workUpdateWords.waitingCleared(kind, on) };
  }
  return { who, title: event.title, detail };
}

/**
 * The updates of one task as 动态 lists them, oldest first (S7d 7). An update that only says again what the one next to
 * it says is left out of the list. The record keeps it, and a Being that reads the record back reads every one.
 *
 * A Being that asks writes the question as a card, and then that it stopped to ask: right after the card of the same
 * question, the second says nothing new. A Being that puts a task back for someone to take writes that it put the task
 * down, and then that the task is 待认领, both with the one reason: the two are one line, the second.
 * What is told apart is read from the fields of the updates (the decision, the outcome, the owner), not from their words.
 */
export function workTimeline(events: readonly WorkEvent[]) {
  return events.filter((event, index) => {
    if (event.type !== 'turn_ended') return true;
    // Only a question the Being put itself. A dispatch that was stopped until the reader allows it says what to do about its card, and
    // what the task service asks when a Being left a task without an account is the task service's own update.
    if (event.outcome === 'ask' && event.handle?.kind === 'decision' && event.actor.kind === 'being' && !event.threshold) {
      // Between the card and this update there is at most the end of the round the Being was doing itself.
      const card = events.slice(0, index).reverse().find(row => row.type !== 'run_finished');
      return !(card?.type === 'decision_opened' && card.cause?.ref === event.handle.ref);
    }
    const next = events[index + 1];
    return !(event.outcome === 'putback' && event.handoff && next?.type === 'owner_changed' && next.owner?.kind === 'unclaimed' && next.detail === event.detail);
  });
}

const finished = (task: WorkTaskView) => task.state === 'done' || task.state === 'cancelled';
const byState = (a: WorkTaskView, b: WorkTaskView) => workUiStateOrder[a.state] - workUiStateOrder[b.state];
/** Ordered by state (`workUiStateOrder`), not by time. Time only breaks ties. */
export function workViewTasks(tasks: readonly WorkTaskView[], view: WorkBoardViewId, filter: WorkBoardFilter) {
  if (view === 'mine') return tasks.filter(task => task.nextActor === 'you').sort((a, b) =>
    byState(a, b) || (a.item.waiting?.since ?? a.lastActionAt) - (b.item.waiting?.since ?? b.lastActionAt));
  // 在做 is a run that is out, or a task whose checks all passed and that its Being has not ended yet.
  if (view === 'doing') return tasks.filter(task => task.state === 'doing' && task.nextActor !== 'you' && (task.active || task.nextActor === 'being'))
    .sort((a, b) => b.lastActionAt - a.lastActionAt);
  if (view === 'unclaimed') return tasks.filter(task => (!task.item.owner || task.item.owner.kind === 'unclaimed') && !finished(task))
    .sort((a, b) => (a.item.owner?.since ?? 0) - (b.item.owner?.since ?? 0));
  return tasks.filter(task => (filter.state === 'open' ? !finished(task) : task.state === filter.state)
    && (!filter.owner || task.owner === filter.owner) && (!filter.project || (task.item.projectId || 'unassigned') === filter.project)
    && (!filter.goal || (task.goal?.id || 'unassigned') === filter.goal))
    .sort((a, b) => byState(a, b) || b.lastActionAt - a.lastActionAt);
}

/** Nothing to show yet: no task and no goal. A project alone is a directory with nothing to do in it, and the reader still starts from nothing. */
export const workHomeEmpty = (data: Pick<WorkBoardData, 'items' | 'goals'>) => !data.items.length && !data.goals.length;

/** One row per criterion: the latest judgement on `version`, and everything said about it before. */
export function workChecks(data: Pick<WorkBoardData, 'verdicts'>, item: WorkBoardItem, version: number): WorkCheck[] {
  return (item.criteria || []).map((criterion, index) => {
    // Newest first. Judgements are append-only, so a later position breaks a tie in time.
    const all = data.verdicts.map((verdict, position) => ({ verdict, position })).filter(row => row.verdict.criterionId === criterion.id)
      .sort((a, b) => b.verdict.judgedAt - a.verdict.judgedAt || b.position - a.position).map(row => row.verdict);
    const verdict = all.find(row => row.deliveryVersion === version);
    return { criterion, index, verdict, history: all.filter(row => row !== verdict) };
  });
}
/**
 * What a top-level task that waits for the reader's check hands over: one conclusion, the evidence of each check, where
 * the result is, and one count of the tasks below it. The tree under it is the Being's working memory and is not laid out.
 */
export interface WorkHanded {
  version: number;
  /** What was said about the newest result when it was registered. Absent when nothing was said. */
  conclusion?: { text: string; by: string; at: number };
  checks: WorkCheck[];
  files: WorkDeliveryFile[];
  links: string[];
  /** The tasks directly below: how many there are, and how many of them are not over, are done, were cancelled. */
  below: { total: number; open: number; done: number; cancelled: number };
}
export function workHanded(data: Pick<WorkBoardData, 'items' | 'verdicts'>, task: Pick<WorkTaskView, 'item' | 'state' | 'version'>): WorkHanded | undefined {
  const { item, version } = task;
  if (item.parentId || task.state !== 'waiting_check') return;
  const said = item.deliveries?.find(delivery => delivery.version === version);
  const below = data.items.filter(row => row.parentId === item.id);
  const count = (outcome: WorkClosed['outcome']) => below.filter(row => row.closed?.outcome === outcome).length;
  return {
    version, checks: workChecks(data, item, version), links: item.artifacts,
    conclusion: said?.summary.trim() ? { text: said.summary.trim(), by: said.registeredBy, at: said.at } : undefined,
    files: said?.files || item.executions?.find(execution => execution.deliveryVersion === version)?.files || (item.latestDelivery?.version === version ? item.latestDelivery.files : undefined) || [],
    below: { total: below.length, open: below.filter(row => !row.closed).length, done: count('done'), cancelled: count('cancelled') },
  };
}
export const workAllPassed = (checks: readonly WorkCheck[]) => checks.length > 0 && checks.every(check => check.verdict?.result === 'pass');
/** A pass the reader wrote. An executor's pass is not one: the reader still confirms it in their own words. */
export const workHumanPassed = (check: WorkCheck) => check.verdict?.result === 'pass' && check.verdict.source === 'human_confirmed';

/** How a sentence says where to work: with no directory, or in an empty one of its own. */
const noDirectory = /不(?:需要|用)(?:工作)?目录/, ownDirectory = /(?:单独|空|隔离)的?(?:工作)?目录/;
/** Turn one sentence into a task draft. Whatever it cannot find stays empty: the task goes out without it, and the line under the box says so. */
export function workDraftFromSentence(sentence: string, data: Pick<WorkBoardData, 'people' | 'projects'>, projectId = ''): WorkDispatchDraft {
  let body = sentence.trim();
  let owner: WorkPerson | undefined;
  const lead = /^(?:请|让|叫|交给|派给)?\s*@?\s*/.exec(body)![0];
  const rest = body.slice(lead.length);
  for (const person of data.people) {
    if (person.kind === 'unclaimed') continue;
    const names = person.kind === 'human' ? ['我自己', '我'] : [person.display];
    const name = names.find(value => rest.toLowerCase().startsWith(value.toLowerCase()));
    if (!name || (person.kind === 'human' && !/^(?:我自己|我)(?:来|去)/.test(rest))) continue;
    owner = person;
    body = rest.slice(name.length).replace(/^\s*(?:来|去|帮我|帮忙|负责)?[\s，,：:]*/, '');
    break;
  }
  // Who does it can also be said after what is to be done, in a clause that says nothing else: 「…，Codex 来做，…」.
  if (!owner) for (const person of data.people) {
    if (person.kind === 'unclaimed') continue;
    const names = (person.kind === 'human' ? ['我自己', '我'] : [person.display]).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const clause = new RegExp(`[，,]\\s*(?:由|让|请|交给)?\\s*(?:${names})\\s*(?:来做|去做|负责|来|做)\\s*(?=$|[，,；;。])`, 'i').exec(body);
    if (!clause) continue;
    owner = person;
    body = body.slice(0, clause.index) + body.slice(clause.index + clause[0].length);
    break;
  }
  let what = body, done = '';
  const marker = /[，,；;。]\s*(?:做到|要求|直到|保证|标准是)\s*/.exec(body);
  const tail = marker ? undefined : /[，,；;]\s*([^，,；;]+?)\s*(?:就|才)?算(?:做)?完/.exec(body);
  if (marker) { what = body.slice(0, marker.index); done = body.slice(marker.index + marker[0].length); }
  else if (tail) { what = body.slice(0, tail.index); done = tail[1]; }
  done = done.replace(/\s*(?:就|才)?算(?:做)?完(?:成)?[。.！!]?$/, '').replace(/为止[。.]?$/, '').replace(/[。.]$/, '');
  const project = data.projects.find(row => sentence.includes(row.name))?.id || projectId;
  // Where to work is said once and kept once. A piece of the sentence that says only that, an aside in brackets that names the kind of
  // directory or a clause that is nothing but 「不需要目录」, sets the working directory and is taken out of the title.
  const title = what.replace(/[（(]([^（()）]*)[）)]/g, (aside, inner: string) => noDirectory.test(inner) || ownDirectory.test(inner) ? '' : aside)
    .replace(/[，,]\s*不(?:需要|用)(?:工作)?目录(?=\s*(?:$|[，,；;。]))/, '');
  return {
    title: title.replace(/[。.！!，,；;\s]+$/, '').slice(0, 80), owner,
    criteria: done.split(/[、；;]|并且|而且/).map(value => value.trim()).filter(Boolean),
    projectId: project, workdir: project ? 'project' : noDirectory.test(sentence) ? 'none' : ownDirectory.test(sentence) ? 'isolated' : undefined,
    goal: '', nonGoals: '',
  };
}
/** What the sentence did not say, of the three things a run needs. A task goes out without them, and starts once it has them. */
export function workDraftMissing(draft: WorkDispatchDraft) {
  const missing: ('owner' | 'criteria' | 'workdir')[] = [];
  if (!draft.owner) missing.push('owner');
  if (!draft.criteria.some(value => value.trim())) missing.push('criteria');
  if (!draft.workdir || (draft.workdir === 'project' && !draft.projectId)) missing.push('workdir');
  return missing;
}

/** How many updates the reader has not read. It says nothing of where the reader was: the same line shows after an hour away and a minute after their own click. */
export const workCatchUpText = (catchUp: Pick<WorkCatchUp, 'events' | 'missing'>) => catchUp.missing
  ? `读到 ${catchUp.events.length} 条新动态，另 ${catchUp.missing} 条没读到` : `有 ${catchUp.events.length} 条新动态`;
/** The same on the line over the home, where it is a link after the sentence that says how things stand: 「7 条新动态」. */
export const workCatchUpLink = (catchUp: Pick<WorkCatchUp, 'events' | 'missing'>) => catchUp.missing
  ? `${catchUp.events.length} 条新动态，另 ${catchUp.missing} 条没读到` : `${catchUp.events.length} 条新动态`;

/** A failed call to the task service, named the way the interface talks about it. */
export class WorkRequestFailure extends Error {
  constructor(readonly service: string, readonly status?: number, readonly reason?: string) { super(reason || service); }
}
const whyFailed = (failure: unknown) => !(failure instanceof WorkRequestFailure) ? (failure as Error).message
  : failure.status === undefined ? `连不上本机的任务服务，「${failure.service}」这个请求没有发出去`
  : failure.status === 404 && (!failure.reason || failure.reason === 'Not found') ? `本机的任务服务还没有「${failure.service}」这个接口，返回 404`
  : `${failure.reason || '任务服务没有说明原因'}（「${failure.service}」返回 ${failure.status}）`;

/** The last update this reader has seen, kept across restarts so coming back can say what arrived meanwhile. */
const seenKey = (endpoint: string) => `beings:work-seen:${endpoint}`;

export class WorkBoardModel extends Store {
  page: WorkBoardPage = 'home';
  /** How the home is grouped. Only the reader changes it, and it stays as they left it. */
  lens: WorkLens = workLensOf(localStorage.getItem(workLensKey));
  /** The row of the home whose preview is open, by where the row is on the page. One at a time. */
  peekId = '';
  /**
   * The row of the home the keyboard is on, by where the row is on the page (SPEC-UX4 12). It is the one row of the
   * list a Tab stops at, and the row focus goes back to when the task that was opened from it is closed with Esc.
   */
  rowKey = '';
  /** Focus is owed to `rowKey`: a task was opened from that row and has been closed. The list takes it when it is drawn. */
  rowReturn = false;
  /** What 「+ 新建」 has open under the line over the home: the box that sends a task, or the form of a goal. */
  adding?: 'task' | 'goal';
  filter: WorkBoardFilter = { state: 'open', owner: '', project: '', goal: '' };
  mode: 'live' | 'sample' = 'live';
  /** Why sample tasks are on screen instead of real ones. */
  sampleWhy?: WorkProblem;
  /** Real tasks are on screen, but 动态 and 决定 could not be read. */
  partial?: WorkProblem;
  /** The last action that did not go through. */
  problem?: WorkProblem;
  /** The task `problem` is about, where it is about one: the list says it under the row of that task (SPEC-UX4 5). */
  problemAt = '';
  catchUp?: WorkCatchUp;
  busy = false;
  loaded = false;
  being?: WorkPerson;
  sceneId = '';
  private sample?: WorkBoardData;
  private preferSample = false;
  private events: WorkEvent[] = [];
  private decisions: WorkDecision[] = [];
  /** 「规则与设置」 was opened and not closed since. A task that is opened over it, from a link, takes its place. */
  rulesShown = false;
  /** 「规则与设置」 is on screen in place of the list. */
  get rulesOpen() { return this.rulesShown && !this.openId; }
  /** What the Being changed that the reader had not seen when 「规则与设置」 was opened. They stay marked for as long as it is open. */
  fresh: ReadonlySet<string> = new Set();
  /** Real tasks are on screen, but 「规则与设置」 could not be read. */
  settingsProblem?: WorkProblem;
  /** The three settings, the keywords and the rules of this Being, as the task service last answered them. */
  private config?: WorkSettingsView;
  private seq = 0;
  private liveCache?: { snapshot: unknown; events: WorkEvent[]; decisions: WorkDecision[]; being?: WorkPerson; data: WorkBoardData };
  private taskCache?: { data: WorkBoardData; tasks: WorkTaskView[] };

  /** `sampleOf` makes the sample tasks: the ones of `workSample`, or another set of them for a preview. */
  constructor(readonly work: WorkModel, private readonly now: () => number = Date.now, private readonly sampleOf: (now: number) => WorkBoardData = workSample) { super(); }

  get openId() { return this.work.itemId; }
  open(id: string) { this.problem = undefined; this.peekId = ''; this.adding = undefined; this.leaveRules(); this.work.select(id); this.changed(); }
  /** Put the open task away and go back to the list it was opened from, with focus on its row. */
  back() { if (!this.openId) return; this.rowReturn = true; this.work.select(''); this.changed(); }
  /** The keyboard moved to a row of the home, or the reader pressed one. */
  setRow(key: string) { if (this.rowKey !== key) { this.rowKey = key; this.changed(); } }
  /** Open what 「+ 新建」 opens, or put it away (`undefined`). */
  setAdding(kind?: 'task' | 'goal') { this.adding = kind; this.problem = undefined; this.changed(); }
  /** Go to the home or to 全部. Whatever was open over it, a task or 「规则与设置」, is put away. */
  show(page: WorkBoardPage) { this.page = page; this.problem = undefined; this.peekId = ''; this.leaveRules(); if (this.openId) this.work.select(''); this.changed(); }
  setLens(lens: WorkLens) { this.lens = lens; this.peekId = ''; localStorage.setItem(workLensKey, lens); this.changed(); }
  /** Open the preview of a row, or close it when it is the one that is open. Opening one closes the other. */
  peek(row: string) { this.peekId = this.peekId === row ? '' : row; this.changed(); }
  /** The settings, the keywords and the rules: the task service's, or the sample ones. Absent until they are read. */
  get settings() { return this.mode === 'sample' ? this.sample?.settings : this.config; }
  /** The authorization rules of this Being, revoked ones too. */
  get rules(): WorkAuthRule[] { return this.settings?.rules || []; }
  /** How many changes the Being made that the reader has not seen. */
  get unseen() { return this.settings?.unseen.length || 0; }
  /** Open 「规则与设置」. Opening it is seeing what the Being changed: the count goes, and those changes stay marked while it is open. */
  openRules() {
    if (this.openId) this.work.select('');
    this.rulesShown = true; this.problem = undefined; this.fresh = new Set();
    this.changed();
    return this.see();
  }
  closeRules() { this.leaveRules(); this.problem = undefined; this.changed(); }
  private leaveRules() { this.rulesShown = false; this.fresh = new Set(); }
  /** Marks what the Being changed as read by the reader. There is no call of its own for it: each change is an update, and is read as one. */
  private async see() {
    const ids = this.settings?.unseen || [];
    if (!ids.length) return;
    this.fresh = new Set([...this.fresh, ...ids]);
    const seen = new Set(ids);
    const rest = (view: WorkSettingsView) => ({ ...view, unseen: view.unseen.filter(id => !seen.has(id)) });
    if (this.mode === 'sample') this.sample = { ...this.sample!, settings: rest(this.sample!.settings!) };
    else {
      const endpoint = this.work.endpoint;
      for (let from = 0; from < ids.length; from += 500) {
        const done = await this.request('events/read', '标记已读', 'POST', { ids: ids.slice(from, from + 500) }).then(() => true, () => false);
        if (!done || endpoint !== this.work.endpoint) { this.changed(); return; }
      }
      if (this.config) this.config = rest(this.config);
    }
    this.changed();
  }
  /** 全部, narrowed to one project. */
  showProject(id: string) { this.filter = { state: 'open', owner: '', project: id, goal: '' }; this.show('all'); }

  get data(): WorkBoardData {
    if (this.mode === 'sample' && this.sample) return this.sample;
    const snapshot = this.work.snapshot as (WorkModel['snapshot'] & WorkDataAdditions) | undefined;
    const cache = this.liveCache;
    if (cache && cache.snapshot === snapshot && cache.events === this.events && cache.decisions === this.decisions && cache.being === this.being) return cache.data;
    const goals = snapshot?.goals || [];
    const data: WorkBoardData = {
      items: snapshot?.items || [], events: this.events, decisions: this.decisions, verdicts: snapshot?.verdicts || [],
      goals: goals.filter(goal => !goal.archivedAt), archivedGoals: goals.filter(goal => !!goal.archivedAt), projects: snapshot?.projects || [],
      runs: this.work.threads.map(({ id, tasks }) => ({
        id, title: tasks[0].brief?.split('\n')[0], executor: tasks[0].executor || 'internal', status: tasks.at(-1)!.status,
        createdAt: tasks[0].createdAt, endedAt: tasks.at(-1)!.endedAt, turns: tasks.at(-1)!.turns, error: tasks.at(-1)!.error,
      })),
      people: [
        { kind: 'human', display: '你' }, ...(this.being ? [this.being] : []),
        ...this.work.executorChoices.map(agent => ({ kind: 'executor' as const, id: agent.id, display: agent.name })),
        { kind: 'unclaimed', display: workOwnerKinds.unclaimed },
      ],
    };
    this.liveCache = { snapshot, events: this.events, decisions: this.decisions, being: this.being, data };
    return data;
  }
  get tasks() {
    const data = this.data;
    if (this.taskCache?.data !== data) this.taskCache = { data, tasks: data.items.map(item => workTaskView(data, item)) };
    return this.taskCache.tasks;
  }
  get task() { return this.tasks.find(task => task.item.id === this.openId); }
  /** Executions that were started without a task. They only exist in real data. */
  get looseRuns() {
    if (this.mode === 'sample') return [];
    const linked = new Set([...this.data.items.flatMap(item => item.runIds), ...(this.work.snapshot?.removedItemRunIds || []), ...(this.work.snapshot?.hiddenProjectSessionIds || [])]);
    return this.data.runs.filter(run => !linked.has(run.id));
  }

  /** The chat the page is beside, for what a person does to a task of a Being: that is where the Being is told of it (SPEC-UX4 1b). */
  private get beside() { return this.sceneId ? { scene_id: this.sceneId } : {}; }
  private async request<T>(path: string, service: string, method = 'GET', body?: object): Promise<T> {
    const response = await fetch(`beings://desktop/api/work/${path}`, {
      method, headers: { 'X-Being-Endpoint': this.work.endpoint, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    }).catch(() => undefined);
    if (!response) throw new WorkRequestFailure(service);
    const value = response.headers.get('Content-Type')?.includes('application/json') ? await response.json() : undefined;
    if (!response.ok || value?.ok === false) {
      throw new WorkRequestFailure(service, response.status, value?.error?.message ?? (typeof value?.error === 'string' ? value.error : undefined));
    }
    return value?.ok === true && 'data' in value ? value.data : value;
  }
  private async pull(since: number) {
    const events: WorkEvent[] = [];
    let latest = since;
    for (let cursor = since; ;) {
      const page = await this.request<{ events: WorkEvent[]; latest: number; hasMore: boolean }>(`events?since=${cursor}&limit=100`, '动态')
        .catch((failure: WorkRequestFailure) => failure);
      if (page instanceof WorkRequestFailure) return { events, latest, failure: page };
      events.push(...page.events);
      latest = page.latest;
      if (!page.hasMore || !page.events.length) return { events, latest };
      cursor = page.events.at(-1)!.seq;
    }
  }

  /** Read tasks, then 动态 and 决定. Falls back to labelled sample tasks only when no real task can be read. */
  async load() {
    const endpoint = this.work.endpoint;
    await this.work.refresh();
    if (endpoint === this.work.endpoint) await this.sync(true);
  }
  /** `returning` is true when the reader comes back (launch, tab shown again, network restored). */
  async sync(returning = false) {
    const endpoint = this.work.endpoint;
    const first = !this.loaded, since = this.seq;
    const [pulled, decisions, settings] = await Promise.all([
      this.pull(since), this.request<WorkDecision[]>('decisions', '决定').catch((failure: WorkRequestFailure) => failure),
      // An answer that is not the settings is a failure too: a service from before them answers something else here.
      this.request<WorkSettingsView>('settings', '规则与设置').then(view => view?.settings && view.keywords && view.meta && Array.isArray(view.unseen) ? view
        : new WorkRequestFailure('规则与设置', 200, '任务服务返回的内容里没有设置'), (failure: WorkRequestFailure) => failure),
    ]);
    if (endpoint !== this.work.endpoint) return;
    const failure = pulled.failure || (decisions instanceof WorkRequestFailure ? decisions : undefined);
    this.loaded = true;
    if (pulled.events.length) {
      const known = new Set(this.events.map(event => event.id));
      this.events = [...this.events, ...pulled.events.filter(event => !known.has(event.id))];
      this.seq = Math.max(this.seq, ...pulled.events.map(event => event.seq));
    }
    if (!(decisions instanceof WorkRequestFailure)) this.decisions = decisions;
    // An answer to a decision is told to the Being a few seconds after it is given. Until it has been, that update is read
    // again, so the card can say when the Being was told. One that is an hour old is left as it is.
    // The same for what a person did to a goal or a task that is the Being's (SPEC-UX4 1b): the page of the goal says when the Being was told.
    const telling = this.events.filter(event => (event.type === 'decision_made' || event.cause?.by === 'human') && event.wake && !event.wake.at && this.now() - event.at < 3_600_000);
    if (telling.length) {
      const page = await this.request<{ events: WorkEvent[] }>(`events?since=${Math.min(...telling.map(event => event.seq)) - 1}&limit=100`, '动态').catch(() => undefined);
      if (endpoint !== this.work.endpoint) return;
      const again = new Map(page?.events?.map(event => [event.id, event]));
      if (telling.some(event => again.get(event.id)?.wake?.at || again.get(event.id)?.wake?.error !== event.wake!.error)) this.events = this.events.map(event => again.get(event.id) || event);
    }
    if (settings instanceof WorkRequestFailure) this.settingsProblem = { what: '「规则与设置」读不到', why: whyFailed(settings), next: '任务照常显示。点「再试一次」重读。' };
    else { this.config = settings; this.settingsProblem = undefined; }
    if (!this.work.snapshot) {
      this.useSample({
        what: '现在显示的是样例任务，不是你的真实任务',
        why: failure ? whyFailed(failure) : this.work.syncError || '任务列表还没有读到',
        next: '任务服务接通以后点「再试一次」，会换成真实任务。',
      });
    } else if (!this.preferSample) {
      this.mode = 'live';
      this.sampleWhy = undefined;
      this.partial = failure && {
        what: '动态和决定读不到', why: whyFailed(failure),
        next: '任务照常显示。点「再试一次」重读；想先看完整的样子，点「看样例」。',
      };
      const seen = first ? Number(localStorage.getItem(seenKey(endpoint))) || 0 : since;
      // New to the reader is what someone else wrote and the reader has not read. What the reader just did themselves is not news to
      // them, and neither is the execution that started because they pressed the button.
      const away = returning && seen > 0 ? pulled.events.filter(event => event.seq > seen && event.actor.kind !== 'human' && event.requestedBy?.kind !== 'human' && !event.readAt) : [];
      const missing = pulled.failure ? Math.max(0, pulled.latest - Math.max(seen, ...pulled.events.map(event => event.seq))) : 0;
      if (away.length || missing) {
        this.catchUp = { events: away, missing, open: false, problem: missing ? {
          what: workCatchUpText({ events: away, missing }), why: whyFailed(pulled.failure), next: '点「再试一次」把剩下的读回来。',
        } : undefined };
      }
      if (this.seq) localStorage.setItem(seenKey(endpoint), String(this.seq));
    }
    this.changed();
    // What the Being changes while 「规则与设置」 is open is seen there too.
    if (this.rulesOpen) await this.see();
  }
  private useSample(why: WorkProblem) {
    this.mode = 'sample';
    this.sampleWhy = why;
    this.partial = undefined;
    if (this.sample) return;
    this.sample = this.sampleOf(this.now());
    // The newest updates of the sample arrived while the reader was away. A sample with no update has none to count.
    const away = this.sample.events.slice(-workSampleAwayCount);
    this.catchUp = away.length ? { events: away, missing: 0, open: false } : undefined;
  }
  showSample() {
    this.preferSample = true;
    this.useSample({ what: '现在显示的是样例任务，不是你的真实任务', why: '你点了「看样例」', next: '点「回到真实任务」换回来。' });
    if (this.openId) this.work.select('');
    this.changed();
    if (this.rulesOpen) void this.see();
  }
  async retry() {
    this.preferSample = false;
    this.problem = undefined;
    if (this.openId && this.mode === 'sample') this.work.select('');
    await this.load();
  }
  toggleCatchUp() { if (this.catchUp) { this.catchUp = { ...this.catchUp, open: !this.catchUp.open }; this.changed(); } }
  dismissCatchUp() { this.catchUp = undefined; this.changed(); }

  watch() {
    const resume = () => { if (document.visibilityState === 'visible' && this.loaded) void this.sync(true); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && this.mode === 'live' && !this.partial && !this.busy && this.loaded) void this.sync();
    }, 5000);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('online', resume); };
  }

  /** Run one action against the task service, or against the sample copy when samples are on screen. */
  private async act(what: string, next: string, live: () => Promise<unknown>, sample: (data: WorkBoardData) => void, at = '') {
    if (this.busy) return false;
    this.busy = true; this.problem = undefined; this.problemAt = at; this.changed();
    try {
      if (this.mode === 'sample') { sample(this.sample!); this.sample = { ...this.sample! }; }
      else { await live(); await this.load(); }
      return true;
    } catch (failure) {
      this.problem = { what, why: whyFailed(failure), next };
      return false;
    } finally { this.busy = false; this.changed(); }
  }
  private record(data: WorkBoardData, workId: string, type: WorkEventType, title: string, detail?: string, deliveryVersion?: number) {
    const seq = Math.max(0, ...data.events.map(event => event.seq)) + 1;
    data.events = [...data.events, {
      seq, id: `event_sample_${seq}`, type, at: this.now(), workId, actor: { kind: 'human', display: '你' }, source: 'human_confirmed',
      title, ...(detail ? { detail } : {}), ...(deliveryVersion ? { deliveryVersion } : {}),
    }];
  }
  /**
   * Marks the update just recorded as something a person did on the page, as the task service does (SPEC-UX4 1b). When
   * what it was done to is a Being's afterwards, the update tells the Being, and a sample Being is told at once.
   */
  private byPerson(data: WorkBoardData, kind: 'goal' | 'task', ref: string, what: WorkHumanChange, beings: boolean) {
    data.events = data.events.map((event, index) => index < data.events.length - 1 ? event
      : { ...event, cause: workHumanCause(kind, ref, what), ...(beings ? { wake: { class: 'needs_you' as const, at: this.now() } } : {}) });
  }
  /**
   * Save a goal: a new one (`id` empty) or a change to one. Who pushes it is part of what is saved. The task service
   * writes down what a person did to a goal, and tells the Being when the goal is the Being's afterwards; the sample
   * copy does the same to itself. Answers whether it was saved.
   */
  saveGoal(id: string, fields: WorkGoalDraft, expectedVersion?: number) {
    return this.act(id ? '目标的改动没有存下来' : '目标没有建出来', '你写的还在，再点一次。',
      () => this.work.saveGoal(id, { ...fields, ...(this.sceneId ? { scene_id: this.sceneId } : {}) }, expectedVersion),
      data => {
        const at = this.now(), before = data.goals.find(row => row.id === id);
        const { owner: named, conclusion, ...said } = fields;
        const draft = named || { kind: before!.owner.kind, id: before!.owner.id, display: before!.owner.display };
        const closing = said.status === 'done' ? (conclusion ?? before?.conclusion ?? '').trim() : '';
        const told = { ...said, ...(closing ? { conclusion: closing } : {}) };
        const record = (goalId: string, what: WorkHumanChange, detail?: string) => {
          this.record(data, '', what === 'created' ? 'goal_created' : 'goal_updated', workUpdateWords.goalChanged(what as Parameters<typeof workUpdateWords.goalChanged>[0], said.title), detail);
          this.byPerson(data, 'goal', goalId, what, draft.kind === 'being');
        };
        if (!before) {
          const goalId = `goal_sample_new_${data.goals.length + 1}`;
          data.goals = [...data.goals, { ...told, id: goalId, version: 1, createdAt: at, updatedAt: at, owner: { ...draft, since: at }, history: [{ ...told, owner: draft, version: 1, at }] }];
          record(goalId, 'created', `${workUpdateWords.goalOwner(draft)}${draft.kind === 'unclaimed' ? `。${workUpdateWords.goalUnclaimed}` : ''}`);
          return;
        }
        const edited = before.title !== said.title || before.outcome !== said.outcome || JSON.stringify(before.acceptanceCriteria) !== JSON.stringify(said.acceptanceCriteria);
        const concluded = (before.conclusion ?? '') !== closing, closed = before.status !== said.status;
        const handed = before.owner.kind !== draft.kind || (before.owner.id ?? '') !== (draft.id ?? '');
        const version = before.version + (edited || concluded || handed ? 1 : 0);
        const { conclusion: _was, ...kept } = before;
        data.goals = data.goals.map(row => row.id !== id ? row : { ...kept, ...told, version, updatedAt: at, owner: handed ? { ...draft, since: at } : before.owner,
          history: version === before.version ? before.history : [...before.history, { ...told, owner: draft, version, at }] });
        if (edited || (concluded && !closed)) record(id, 'edited');
        if (closed) record(id, said.status === 'done' ? 'done' : 'reopened', closing || undefined);
        if (handed) record(id, 'owner', workUpdateWords.goalOwner(draft));
      });
  }
  private change(data: WorkBoardData, id: string, fields: Partial<WorkBoardItem>) {
    data.items = data.items.map(item => item.id === id ? { ...item, ...fields, updatedAt: this.now() } : item);
  }

  setOwner(id: string, person: WorkOwnerChoice, reason: string) {
    const kind = person.kind, name = person.display;
    return this.act(`没能把任务交给「${name}」`, '任务还在原来的人手上。点负责人再交一次。',
      () => this.request(`items/${id}/owner`, '交接', 'POST', { kind, id: person.id, display: name, reason, ...this.beside }),
      data => {
        const item = data.items.find(row => row.id === id)!;
        const previous = workOwnerLabel(item.owner);
        const last = data.events.filter(event => event.workId === id).at(-1);
        const owner: WorkOwner = { kind, id: person.id, display: kind === 'unclaimed' ? undefined : name, since: this.now(), reason };
        this.change(data, id, { owner, ownerHistory: [...(item.ownerHistory || []), owner] });
        this.record(data, id, 'owner_changed', `${previous}交给${name}：${reason}`, `${previous}做到：${last?.title || '还没有动作记录'}`);
        this.byPerson(data, 'task', id, 'owner', kind === 'being');
      }, id);
  }
  addNote(id: string, text: string) {
    return this.act('这条留言没有发出去', '留言还在输入框里，点「留言」再发一次。',
      () => this.request(`items/${id}/notes`, '留言', 'POST', { value: text }),
      data => this.record(data, id, 'note_added', text), id);
  }
  decide(decision: WorkDecision, choice: string) {
    const option = decision.options.find(row => row.id === choice)!;
    return this.act('这条决定没有记下来', '选项还在，再点一次你要选的那个。',
      () => this.request(`decisions/${decision.id}/decide`, '决定', 'POST', { choice, decidedBy: '你' }),
      data => {
        data.decisions = data.decisions.map(row => row.id === decision.id
          ? { ...row, status: 'decided', choice, decidedBy: '你', decidedAt: this.now(), deferReason: undefined, reviewAt: undefined } : row);
        // 「这一类以后你自己定」 on a question about a dispatch makes one rule for each thing the dispatch would touch, as the task service does.
        const asked = decision.threshold;
        if (asked && choice === 'always' && data.settings) {
          const project = data.items.find(row => row.id === asked.itemId)?.projectId || '';
          const rules = data.settings.rules;
          data.settings = { ...data.settings, rules: [...rules, ...asked.touches.map((touch, index) => ({
            id: `rule_sample_${rules.length + index + 1}`, project, touch, by: '你', at: this.now(), fromDecision: decision.id }))] };
        }
        const item = data.items.find(row => row.id === decision.workId);
        if (!item) return;
        if (item.waiting?.kind === 'human_decision' || (asked && item.waiting?.kind === 'authorization')) this.change(data, item.id, { waiting: undefined });
        this.record(data, item.id, 'decision_made', `你定了：${option.label}`, decision.question);
        // The answer is what the Being waits for, and the card says when it was told. A sample Being is told at once.
        data.events = data.events.map((event, index) => index < data.events.length - 1 ? event
          : { ...event, cause: { kind: 'decision' as const, ref: decision.id }, wake: { class: 'needs_you' as const, at: this.now() } });
      });
  }
  /** Take an authorization rule back. From then on the same kind of dispatch asks again. */
  revokeRule(rule: WorkAuthRule) {
    return this.act('这条规则没有撤销成', '规则还在用。再点一次「撤销」。', () => this.request(`rules/${rule.id}/revoke`, '授权规则', 'POST', { revokedBy: '你' }),
      data => this.setting(data, view => ({ ...view, rules: view.rules.map(row => row.id === rule.id ? { ...row, revokedAt: this.now(), revokedBy: '你' } : row) })));
  }
  private setting(data: WorkBoardData, change: (view: WorkSettingsView) => WorkSettingsView) { if (data.settings) data.settings = change(data.settings); }
  /**
   * Change one of the three settings. A larger value needs a reason: the page asks for it before this is called, and
   * the task service refuses without it, in the same words.
   */
  changeSetting(key: string, value: number, reason: string) {
    return this.act('这个数没有改成', '数还是原来的。照上面说的改好，再点一次「改成这个数」。',
      () => this.request('settings', '规则与设置', 'PUT', { key, value, ...(reason ? { reason } : {}) }),
      data => this.setting(data, view => {
        const from = view.settings[key];
        return from === value ? view : { ...view, settings: { ...view.settings, [key]: value }, revert: { key, from: value, to: from },
          changes: [...view.changes, { id: `event_sample_setting_${this.now()}_${view.changes.length}`, at: this.now(), by: 'human' as const, key, from, to: value, reason: reason || null }].slice(-5) };
      }));
  }
  /** Take back the reader's own last change of a setting: it is set to what it was before that change. */
  revertSetting() {
    return this.act('上一次改动没有撤回', '数还是现在这样。再点一次「撤回上一次改动」。',
      () => this.request('settings/revert', '规则与设置', 'POST', {}),
      data => this.setting(data, view => {
        const last = view.revert;
        return !last ? view : { ...view, settings: { ...view.settings, [last.key]: last.to }, revert: { key: last.key, from: last.to, to: last.from },
          changes: [...view.changes, { id: `event_sample_setting_${this.now()}_${view.changes.length}`, at: this.now(), by: 'human' as const, key: last.key, from: last.from, to: last.to, reason: '撤回上一次改动' }].slice(-5) };
      }));
  }
  /** Add a word to the keywords of one kind, or remove one. Removing needs a reason; adding needs none. */
  changeKeyword(touch: WorkKeywordTouch, word: string, change: 'added' | 'removed', reason = '') {
    return this.act(change === 'added' ? `「${word}」没有加上` : `「${word}」没有删掉`, change === 'added' ? '词还在输入框里，再点一次「加上」。' : '词还在表里。再点一次「删掉这个词」。',
      () => this.request('settings/keywords', '规则与设置', 'PUT', change === 'added' ? { touch, add: word } : { touch, remove: word, reason }),
      data => this.setting(data, view => {
        const words = view.keywords[touch];
        return words.includes(word) === (change === 'added') ? view : { ...view,
          keywords: { ...view.keywords, [touch]: change === 'added' ? [...words, word] : words.filter(row => row !== word) },
          keywordChanges: [...view.keywordChanges, { id: `event_sample_keyword_${this.now()}_${view.keywordChanges.length}`, at: this.now(), by: 'human' as const, touch, word, change, reason: reason || null }].slice(-5) };
      }));
  }
  defer(decision: WorkDecision, reason: string, reviewAt: number) {
    return this.act('「先不决定」没有记下来', '理由和时间还在，再点一次「先放着」。',
      () => this.request(`decisions/${decision.id}/defer`, '决定', 'POST', { reason, reviewAt }),
      data => {
        data.decisions = data.decisions.map(row => row.id === decision.id ? { ...row, status: 'deferred', deferReason: reason, reviewAt } : row);
        if (decision.workId) this.record(data, decision.workId, 'work_updated', `这条决定先放着，${workClock(reviewAt)} 再看`, reason);
      });
  }
  judge(id: string, criterion: WorkCriterion, index: number, version: number, result: WorkVerdictResult, evidence: string) {
    const again = result === 'return' ? '这句话还在，再点一次「退回这一条」。' : result === 'pending' ? '再点一次「撤回」。' : '再点一次「都没问题，完成」。';
    return this.act(`第 ${index + 1} 条没有记下来`, again,
      () => this.request(`items/${id}/verdicts`, '检查', 'POST', { criterionId: criterion.id, result, evidence, source: 'human_confirmed' }),
      data => {
        data.verdicts = [...data.verdicts, {
          id: `verdict_sample_${data.verdicts.length + 1}`, criterionId: criterion.id, deliveryVersion: version, result, evidence,
          judgedAt: this.now(), judgedBy: '你', source: 'human_confirmed',
        }];
        this.record(data, id, 'verdict_recorded', `第 ${index + 1} 条${workVerdictResults[result]}`, evidence, version);
      });
  }
  addCriterion(id: string, text: string) {
    return this.act('这条标准没有加上', '文字还在输入框里，再点一次「加一条」。',
      () => this.request(`items/${id}/criteria`, '加标准', 'POST', { text }),
      data => {
        const item = data.items.find(row => row.id === id)!;
        const criteria = [...(item.criteria || []), { id: `${id}_c${(item.criteria?.length || 0) + 1}`, text, addedAt: this.now(), addedBy: '你' }];
        this.change(data, id, { criteria });
        this.record(data, id, 'work_updated', `加了第 ${criteria.length} 条标准`, text);
      });
  }
  /**
   * Rewrite 要做什么. Criteria are not edited here: they can only be added. `workdir` is given when the working directory
   * changes: `project:<id>` is that project's directory, `isolated` an empty one per execution, `none` no directory.
   * A task keeps its project when its directory becomes an empty one or none.
   */
  edit(task: WorkTaskView, { workdir, ...fields }: { title: string; goal: string; nonGoals: string[]; specification: string; workdir?: string }) {
    const { item } = task;
    const where = workdir === undefined ? {} : workdir.startsWith('project:') ? { projectId: workdir.slice('project:'.length), workdirPolicy: 'project' as const }
      : { workdirPolicy: workdir as 'isolated' | 'none' };
    const next = {
      title: fields.title, description: item.description, projectId: item.projectId, executor: item.executor, modelSelection: item.modelSelection,
      priority: item.priority, labels: item.labels, dueDate: item.dueDate, parentId: item.parentId,
      goal: fields.goal, specification: fields.specification, acceptanceCriteria: item.acceptanceCriteria, nonGoals: fields.nonGoals, ...where,
    };
    return this.act('改动没有存下来', '你写的还在表单里，再点一次「存下来」。',
      () => this.request(`items/${item.id}`, '改任务', 'PATCH', { ...next, expectedVersion: item.planHistory?.at(-1)?.version || 1 }),
      data => {
        this.change(data, item.id, { ...fields, ...where });
        this.record(data, item.id, 'work_updated', workdir === undefined ? '你改了「要做什么」' : '你改了「要做什么」和工作目录');
      });
  }
  /**
   * Put a task under a goal, or under none (`''`). The tasks below it that have not ended go with it. Where the task is
   * done has nothing to do with it: its project stays as it is.
   */
  setGoal(task: WorkTaskView, goalId: string) {
    const { item } = task;
    return this.act(goalId ? '没能归到这个目标下' : '没能移出这个目标', `任务还是原样。再点一次「${goalId ? '归进去' : '移出目标'}」。`,
      () => this.request(`items/${item.id}`, '归目标', 'PATCH', {
        title: item.title, description: item.description, projectId: item.projectId, executor: item.executor,
        priority: item.priority, labels: item.labels, dueDate: item.dueDate, parentId: item.parentId, goalId,
      }),
      data => {
        const moved = new Set([item.id]);
        for (let grew = true; grew;) {
          grew = false;
          for (const row of data.items) if (!moved.has(row.id) && moved.has(row.parentId) && !row.closed) { moved.add(row.id); grew = true; }
        }
        data.items = data.items.map(row => moved.has(row.id) ? { ...row, goalId } : row);
      });
  }
  complete(task: WorkTaskView) {
    return this.act('没能标记完成', '检查结果都还在，再点一次同一个按钮。',
      () => this.request(`items/${task.item.id}/complete`, '标记完成', 'POST', { source: 'human_confirmed' }),
      data => {
        this.change(data, task.item.id, { closed: { outcome: 'done', at: this.now(), by: { kind: 'human', display: '你' } }, waiting: undefined, acceptedDeliveryVersion: task.version || undefined, lastSource: 'human_confirmed' });
        this.record(data, task.item.id, 'work_completed', '你确认做完了');
      }, task.item.id);
  }
  cancel(id: string, reason: string) {
    return this.act('任务没有取消成', '任务保持原样。再点一次「取消任务」。',
      () => this.request(`items/${id}/cancel`, '取消任务', 'POST', { reason, ...this.beside }),
      data => {
        const beings = data.items.find(row => row.id === id)?.owner?.kind === 'being';
        this.change(data, id, { closed: { outcome: 'cancelled', at: this.now(), by: { kind: 'human', display: '你' }, reason }, waiting: undefined });
        this.record(data, id, 'work_cancelled', '你取消了这个任务', reason);
        this.byPerson(data, 'task', id, 'cancelled', beings);
      });
  }
  /** Take a close back, whoever made it. The task is open again and its state is worked out from what happened, as before. */
  reopen(id: string) {
    return this.act('任务没有重新打开', '任务保持原样。再点一次「重新打开」。',
      () => this.request(`items/${id}/reopen`, '重新打开', 'POST', { ...this.beside }),
      data => {
        this.change(data, id, { closed: undefined, acceptedDeliveryVersion: undefined });
        this.record(data, id, 'work_reopened', '你重新打开了这个任务');
        this.byPerson(data, 'task', id, 'reopened', data.items.find(row => row.id === id)?.owner?.kind === 'being');
      }, id);
  }
  /** Ask the task's executor for one more round. */
  start(task: WorkTaskView) {
    const { item } = task;
    const launch = item.launches?.at(-1);
    const requestId = launch?.status === 'starting' || launch?.status === 'unconfirmed' ? launch.id : item.runIds.length ? crypto.randomUUID() : undefined;
    return this.act('这次执行没有开始', '任务保持原样。再点一次同一个按钮。',
      () => this.request(`items/${item.id}/runs`, '开始执行', 'POST', { scene_id: this.sceneId, request_id: requestId }),
      data => {
        const id = `sub_sample_round_${data.runs.length + 1}`;
        data.runs = [...data.runs, { id, executor: item.executor, status: 'running', createdAt: this.now() }];
        this.change(data, item.id, { runIds: [...item.runIds, id], activeRun: { taskId: id, submittedAt: this.now() } });
        this.record(data, item.id, 'run_started', `开始第 ${item.runIds.length + 1} 轮`);
      });
  }
  /** Opening a task counts as reading what others wrote on it. Your own lines are marked by whoever receives them. */
  async markRead(id: string) {
    const unread = this.data.events.filter(event => event.workId === id && !event.readAt && event.actor.kind !== 'human');
    if (!unread.length) return;
    const ids = new Set(unread.map(event => event.id));
    if (this.mode === 'sample') {
      const at = this.now();
      this.sample = { ...this.sample!, events: this.sample!.events.map(event => ids.has(event.id) ? { ...event, readAt: at } : event) };
    } else {
      const done = await this.request('events/read', '标记已读', 'POST', { ids: unread.map(event => event.id) }).then(() => true, () => false);
      if (!done) return;
      const at = this.now();
      this.events = this.events.map(event => ids.has(event.id) ? { ...event, readAt: at } : event);
    }
    // The line at the top counts what is new to the reader, and what they have just read is not. With none left it goes.
    // One that also says how much could not be read stays as it is, until that has been read again.
    if (this.catchUp && !this.catchUp.missing) {
      const left = this.catchUp.events.filter(event => !ids.has(event.id));
      this.catchUp = left.length ? { ...this.catchUp, events: left } : undefined;
    }
    this.changed();
  }

  /**
   * Send the draft of a sentence out. The task is made at once, with who is responsible and how it is judged as far as
   * the sentence said: nobody named leaves it unclaimed, and no finish line leaves it without a check. It is started
   * when the sentence left nothing out. Answers the ID of the new task.
   * A task sent to an executor is yours: the executor runs it and you stay responsible.
   */
  async dispatch(draft: WorkDispatchDraft) {
    if (this.busy) return;
    const doer = draft.owner;
    const executor = doer?.kind === 'executor' ? doer.id || '' : '';
    const owner: WorkOwnerChoice | undefined = doer && (doer.kind === 'executor' ? { kind: 'human', display: '你' } : { ...doer, kind: doer.kind });
    const criteria = draft.criteria.map(value => value.trim()).filter(Boolean);
    const nonGoals = draft.nonGoals.split('\n').map(value => value.trim()).filter(Boolean);
    this.busy = true; this.problem = undefined; this.problemAt = ''; this.changed();
    let created: WorkBoardItem | undefined;
    let step = '任务没有建出来';
    try {
      if (this.mode === 'sample') {
        const data = this.sample!, at = this.now(), id = `work_sample_new_${data.items.length + 1}`;
        const who: WorkOwner | undefined = owner && { kind: owner.kind, id: owner.id, display: owner.kind === 'unclaimed' ? undefined : owner.display, since: at, reason: '派任务时指定' };
        // As the task service does it: a task that names no goal takes the one its directory gives new tasks, while that goal is open.
        const given = data.projects.find(project => draft.workdir === 'project' && project.id === draft.projectId)?.goalId;
        data.items = [...data.items, {
          id, title: draft.title, description: '', projectId: draft.workdir === 'project' ? draft.projectId : '', priority: 'none',
          goalId: draft.goalId ?? data.goals.find(goal => goal.id === given && goal.status === 'active' && !goal.archivedAt)?.id ?? '',
          executor, labels: [], dueDate: '', parentId: '', createdAt: at, updatedAt: at,
          runIds: [], artifacts: [], notes: [], goal: draft.goal, nonGoals, ...(who ? { owner: who, ownerHistory: [who] } : {}), workdirPolicy: draft.workdir,
          criteria: criteria.map((text, index) => ({ id: `${id}_c${index + 1}`, text, addedAt: at, addedBy: '你' })),
        }];
        this.record(data, id, 'work_created', '你派了这个任务', doer ? `交给${doer.display}。` : '还没说谁来做。');
        this.byPerson(data, 'task', id, 'created', owner?.kind === 'being');
        this.sample = { ...data };
        return id;
      }
      created = await this.request<WorkBoardItem>('items', '建任务', 'POST', {
        title: draft.title, description: '', projectId: draft.workdir === 'project' ? draft.projectId : '', priority: 'none',
        executor, labels: [], dueDate: '', parentId: '', goal: draft.goal, nonGoals, workdirPolicy: draft.workdir,
        ...(draft.goalId === undefined ? {} : { goalId: draft.goalId }),
      });
      step = '任务建好了，但「谁来做」没有写进去';
      // Given to an executor, the task is the reader's own: the request names the executor, and the update says whom it went to.
      if (owner) await this.request(`items/${created.id}/owner`, '交接', 'POST', { kind: owner.kind, id: owner.id, display: owner.display,
        reason: executor ? workDispatchedTo(doer!.display) : '派任务时指定', ...(executor ? { executor } : {}) });
      step = '任务建好了，但「怎么算做完」没有写全';
      for (const text of criteria) await this.request(`items/${created.id}/criteria`, '加标准', 'POST', { text });
      step = '任务建好了，但没有开始执行';
      if (executor && this.sceneId && !workDraftMissing(draft).length) await this.request(`items/${created.id}/runs`, '开始执行', 'POST', { scene_id: this.sceneId });
      await this.load();
      return created.id;
    } catch (failure) {
      if (created) await this.load();
      this.problem = { what: step, why: whyFailed(failure), next: created ? '任务已经在列表里：打开它，把缺的补上。' : '这句话还在输入框里，再点一次「派出去」。' };
      return;
    } finally { this.busy = false; this.changed(); }
  }
}
