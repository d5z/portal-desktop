import type { SceneTask, WorkProject } from '../../../shared/types';
import { Store } from '../../shared/models/store';
import type { WorkModel } from './work';
import {
  workFailedRuns, workItemState, workOwnerKinds, workUiStateOrder, workVerdictResults,
  type WorkAuthRule, type WorkClosed, type WorkCriterion, type WorkDataAdditions, type WorkDecision, type WorkDeliveryFile, type WorkEvent, type WorkEventActor, type WorkEventType,
  type WorkGoal, type WorkKeywordTouch, type WorkNextActor, type WorkOwner, type WorkOwnerKind, type WorkSettingsView, type WorkSource, type WorkUiState, type WorkVerdict,
  type WorkVerdictResult, type WorkViewItem,
} from './work-view';
import { workSample, workSampleAwayCount } from './work-view-fixtures';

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
  goals: WorkGoal[]; projects: WorkProject[]; people: WorkPerson[];
  /** 「规则与设置」 of the sample tasks. Real ones are read from the task service and kept by the board model. */
  settings?: WorkSettingsView;
}

/** 发生了什么 / 为什么 / 下一步点哪里. Every failure the board shows carries all three. */
export interface WorkProblem { what: string; why: string; next: string }

export const workBoardViews = [['mine', '该我动'], ['doing', '在做'], ['unclaimed', '待认领'], ['all', '全部']] as const;
export type WorkBoardViewId = typeof workBoardViews[number][0];
export interface WorkBoardFilter { state: 'open' | WorkUiState; owner: string; project: string }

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
   * Why it is the reader's move, in our own words. A task whose checks all passed and that waits for its Being to end
   * it carries that sentence too: it reads 在做 with no run out, and this says what it waits for. Empty otherwise.
   */
  why: string;
  /** What the executor said, word for word. It follows `why` and is shown apart from it, as a quotation. */
  said?: string;
  /** The newest execution ended without finishing its work (`workFailedRuns`). Read from the executions, never from `why`. */
  failed: boolean;
  /** Who judged the task done, when it was a Being and not the reader: 「Judy 判定做完」. Empty otherwise. */
  closedBy: string;
  project?: WorkProject;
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
export interface WorkCatchUp { events: WorkEvent[]; missing: number; problem?: WorkProblem; open: boolean }
export interface WorkDispatchDraft {
  title: string; owner?: WorkPerson; criteria: string[]; projectId: string;
  workdir?: NonNullable<WorkViewItem['workdirPolicy']>; goal: string; nonGoals: string;
}

/** The backend's label for `external_receipt` contains a word the interface must not print; see NOTES-ui.md. */
export const workSourceLabels: Record<WorkSource, string> = {
  self_report: '执行者自述', verified: '我方核验', human_confirmed: '人确认', external_receipt: '外部系统返回',
};
/** What the task service says of a task that is ready and that nobody took. The line under such a task says the same and how to take it. */
const workUnclaimedReason = '还没有人认领';
export const workUnclaimedHint = `还没有人负责。点右边的「${workOwnerKinds.unclaimed}」，交给自己或别人。`;
/** A task nobody was named for reads the same as one that was put back: 待认领. The task service counts both as unclaimed. */
export const workOwnerLabel = (owner: Pick<WorkOwner, 'kind' | 'id' | 'display'> | undefined) => !owner ? workOwnerKinds.unclaimed
  : owner.display || (owner.kind === 'human' ? '你' : owner.kind === 'unclaimed' ? workOwnerKinds.unclaimed : owner.id || workOwnerKinds[owner.kind]);
export const workActorLabel = (actor: WorkEventActor) => actor.display || (actor.kind === 'human' ? '你' : actor.kind === 'being' ? 'Being' : '系统');
/** A task a Being closed says so, by name, so the reader knows it was not their own confirmation and can reopen it. */
export const workClosedBy = (closed: WorkClosed | undefined) => closed?.outcome === 'done' && closed.by.kind === 'being' ? `${closed.by.display || 'Being'} 判定做完` : '';
export const workClock = (at: number) => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export function workAgo(at: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)} 小时前` : `${Math.floor(minutes / 1440)} 天前`;
}

const active = (run: Pick<WorkRun, 'status'>) => run.status === 'running' || run.status === 'queued';
/** How one round ended. This describes a single execution, never the task's state. */
export const workRoundEnd: Record<SceneTask['status'], string> = {
  queued: '还没开始', running: '还没结束', done: '结束了', failed: '没做成', cancelled: '被停掉了', interrupted: '被打断了',
  unknown: '还不知道结果', budget_exhausted: '用完了额度', timeout: '超过了时限',
};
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
  const { uiState: state, label, nextActor, stateReason } = 'label' in item ? item
    : workItemState(item, { runs, verdicts: data.verdicts.filter(verdict => criteria.has(verdict.criterionId)) });
  const version = item.latestDelivery?.version ?? Math.max(0, ...(item.executions || []).map(execution => execution.deliveryVersion || 0));
  const project = data.projects.find(row => row.id === item.projectId);
  const open = data.decisions.filter(decision => decision.workId === item.id && decision.status === 'open').length;
  // The task contract's reason does not count decisions, so an open one is named here. Everything else is its sentence.
  // A task nobody is responsible for moves only when someone takes it, so its line says how. Whatever else holds it up is said first.
  const unowned = (!item.owner || item.owner.kind === 'unclaimed') && !item.closed;
  const reason = nextActor === 'you' ? (open ? (open > 1 ? `有 ${open} 条决定等你` : '有一条决定等你') : stateReason)
    : state === 'doing' && nextActor === 'being' ? stateReason
    : unowned ? `${stateReason === workUnclaimedReason ? '' : `${stateReason}。`}${workUnclaimedHint}` : '';
  const last = runs.at(-1);
  // A run whose executor went silent was written down as failed. It is over for the task, whatever its executor still shows.
  const record = item.activeRun ? undefined : (item.executions || []).filter(row => !row.late).sort((a, b) => a.at - b.at).at(-1);
  const lost = record?.lost ? record : undefined;
  // A delivery registered after the failed run takes over, so the failure no longer describes where the task stands.
  const failedAt = lost ? lost.at : last && Object.hasOwn(workFailedRuns, last.status) ? last.endedAt ?? last.createdAt : undefined;
  const failed = failedAt !== undefined && (!item.latestDelivery || item.latestDelivery.at <= failedAt);
  // The executor's error closes the sentence unchanged. It is cut off whole, never reworded or shortened.
  const error = failed && !lost ? last?.error?.trim() : undefined;
  const said = error && reason.endsWith(error) ? error : undefined;
  return {
    item, state, label, nextActor, version, project, failed, said, closedBy: workClosedBy(item.closed),
    why: said ? reason.slice(0, -said.length) : reason,
    owner: workOwnerLabel(item.owner),
    active: !!item.activeRun || (!lost && runs.some(active)),
    lastActionAt: Math.max(item.updatedAt, ...data.events.filter(event => event.workId === item.id).map(event => event.at)),
    rounds: Math.max(item.runIds.length, item.executions?.length || 0),
    goal: data.goals.find(goal => goal.id === project?.goalId),
  };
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
    && (!filter.owner || task.owner === filter.owner) && (!filter.project || (task.item.projectId || 'unassigned') === filter.project))
    .sort((a, b) => byState(a, b) || b.lastActionAt - a.lastActionAt);
}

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
  let what = body, done = '';
  const marker = /[，,；;。]\s*(?:做到|要求|直到|保证|标准是)\s*/.exec(body);
  const tail = marker ? undefined : /[，,；;]\s*([^，,；;]+?)\s*(?:就|才)?算(?:做)?完/.exec(body);
  if (marker) { what = body.slice(0, marker.index); done = body.slice(marker.index + marker[0].length); }
  else if (tail) { what = body.slice(0, tail.index); done = tail[1]; }
  done = done.replace(/\s*(?:就|才)?算(?:做)?完(?:成)?[。.！!]?$/, '').replace(/为止[。.]?$/, '').replace(/[。.]$/, '');
  const project = data.projects.find(row => sentence.includes(row.name))?.id || projectId;
  return {
    title: what.replace(/[。.！!，,；;\s]+$/, '').slice(0, 80), owner,
    criteria: done.split(/[、；;]|并且|而且/).map(value => value.trim()).filter(Boolean),
    projectId: project, workdir: project ? 'project' : /不(?:需要|用)(?:工作)?目录/.test(sentence) ? 'none' : /(?:单独|空|隔离)的?(?:工作)?目录/.test(sentence) ? 'isolated' : undefined,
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

export const workCatchUpText = (catchUp: Pick<WorkCatchUp, 'events' | 'missing'>) => catchUp.missing
  ? `已补 ${catchUp.events.length} 条，另 ${catchUp.missing} 条取不到` : `你不在期间的 ${catchUp.events.length} 条动态，已补齐`;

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
  view: WorkBoardViewId = 'mine';
  filter: WorkBoardFilter = { state: 'open', owner: '', project: '' };
  mode: 'live' | 'sample' = 'live';
  /** Why sample tasks are on screen instead of real ones. */
  sampleWhy?: WorkProblem;
  /** Real tasks are on screen, but 动态 and 决定 could not be read. */
  partial?: WorkProblem;
  /** The last action that did not go through. */
  problem?: WorkProblem;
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

  constructor(readonly work: WorkModel, private readonly now: () => number = Date.now) { super(); }

  get openId() { return this.work.itemId; }
  open(id: string) { this.problem = undefined; this.leaveRules(); this.work.select(id); this.changed(); }
  show(view: WorkBoardViewId) { this.view = view; this.problem = undefined; this.leaveRules(); if (this.openId) this.work.select(''); this.changed(); }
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
  showProject(id: string) { this.filter = { state: 'open', owner: '', project: id }; this.show('all'); }

  get data(): WorkBoardData {
    if (this.mode === 'sample' && this.sample) return this.sample;
    const snapshot = this.work.snapshot as (WorkModel['snapshot'] & WorkDataAdditions) | undefined;
    const cache = this.liveCache;
    if (cache && cache.snapshot === snapshot && cache.events === this.events && cache.decisions === this.decisions && cache.being === this.being) return cache.data;
    const data: WorkBoardData = {
      items: snapshot?.items || [], events: this.events, decisions: this.decisions, verdicts: snapshot?.verdicts || [],
      goals: snapshot?.goals || [], projects: snapshot?.projects || [],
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
    const telling = this.events.filter(event => event.type === 'decision_made' && event.wake && !event.wake.at && this.now() - event.at < 3_600_000);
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
      const away = returning && seen > 0 ? pulled.events.filter(event => event.seq > seen) : [];
      const missing = pulled.failure ? Math.max(0, pulled.latest - Math.max(seen, ...pulled.events.map(event => event.seq))) : 0;
      if (away.length || missing) {
        this.catchUp = { events: away, missing, open: false, problem: missing ? {
          what: workCatchUpText({ events: away, missing }), why: whyFailed(pulled.failure), next: '点「再试一次」把剩下的补上。',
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
    this.sample = workSample(this.now());
    this.catchUp = { events: this.sample.events.slice(-workSampleAwayCount), missing: 0, open: false };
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
  private async act(what: string, next: string, live: () => Promise<unknown>, sample: (data: WorkBoardData) => void) {
    if (this.busy) return false;
    this.busy = true; this.problem = undefined; this.changed();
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
  private change(data: WorkBoardData, id: string, fields: Partial<WorkBoardItem>) {
    data.items = data.items.map(item => item.id === id ? { ...item, ...fields, updatedAt: this.now() } : item);
  }

  setOwner(id: string, person: WorkOwnerChoice, reason: string) {
    const kind = person.kind, name = person.display;
    return this.act(`没能把任务交给「${name}」`, '任务还在原来的人手上。点负责人再交一次。',
      () => this.request(`items/${id}/owner`, '交接', 'POST', { kind, id: person.id, display: name, reason }),
      data => {
        const item = data.items.find(row => row.id === id)!;
        const previous = workOwnerLabel(item.owner);
        const last = data.events.filter(event => event.workId === id).at(-1);
        const owner: WorkOwner = { kind, id: person.id, display: kind === 'unclaimed' ? undefined : name, since: this.now(), reason };
        this.change(data, id, { owner, ownerHistory: [...(item.ownerHistory || []), owner] });
        this.record(data, id, 'owner_changed', `${previous}交给${name}：${reason}`, `${previous}做到：${last?.title || '还没有动作记录'}`);
      });
  }
  addNote(id: string, text: string) {
    return this.act('这条留言没有发出去', '留言还在输入框里，点「留言」再发一次。',
      () => this.request(`items/${id}/notes`, '留言', 'POST', { value: text }),
      data => this.record(data, id, 'note_added', text));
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
    return this.act(`第 ${index + 1} 条的检查结果没有记下来`, '证据还在输入框里，再点一次「记下」。',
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
  complete(task: WorkTaskView) {
    return this.act('没能标记完成', '检查结果都还在。点「再试一次」，或再点一次「标记完成」。',
      () => this.request(`items/${task.item.id}/complete`, '标记完成', 'POST', { source: 'human_confirmed' }),
      data => {
        this.change(data, task.item.id, { closed: { outcome: 'done', at: this.now(), by: { kind: 'human', display: '你' } }, waiting: undefined, acceptedDeliveryVersion: task.version || undefined, lastSource: 'human_confirmed' });
        this.record(data, task.item.id, 'work_completed', '你确认做完了');
      });
  }
  cancel(id: string, reason: string) {
    return this.act('任务没有取消成', '任务保持原样。再点一次「取消任务」。',
      () => this.request(`items/${id}/cancel`, '取消任务', 'POST', { reason }),
      data => {
        this.change(data, id, { closed: { outcome: 'cancelled', at: this.now(), by: { kind: 'human', display: '你' }, reason }, waiting: undefined });
        this.record(data, id, 'work_cancelled', '你取消了这个任务', reason);
      });
  }
  /** Take a close back, whoever made it. The task is open again and its state is worked out from what happened, as before. */
  reopen(id: string) {
    return this.act('任务没有重新打开', '任务保持原样。再点一次「重新打开」。',
      () => this.request(`items/${id}/reopen`, '重新打开', 'POST', {}),
      data => {
        this.change(data, id, { closed: undefined, acceptedDeliveryVersion: undefined });
        this.record(data, id, 'work_reopened', '你重新打开了这个任务');
      });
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
    if (this.mode === 'sample') {
      const ids = new Set(unread.map(event => event.id)), at = this.now();
      this.sample = { ...this.sample!, events: this.sample!.events.map(event => ids.has(event.id) ? { ...event, readAt: at } : event) };
    } else {
      const done = await this.request('events/read', '标记已读', 'POST', { ids: unread.map(event => event.id) }).then(() => true, () => false);
      if (!done) return;
      const ids = new Set(unread.map(event => event.id)), at = this.now();
      this.events = this.events.map(event => ids.has(event.id) ? { ...event, readAt: at } : event);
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
    this.busy = true; this.problem = undefined; this.changed();
    let created: WorkBoardItem | undefined;
    let step = '任务没有建出来';
    try {
      if (this.mode === 'sample') {
        const data = this.sample!, at = this.now(), id = `work_sample_new_${data.items.length + 1}`;
        const who: WorkOwner | undefined = owner && { kind: owner.kind, id: owner.id, display: owner.kind === 'unclaimed' ? undefined : owner.display, since: at, reason: '派任务时指定' };
        data.items = [...data.items, {
          id, title: draft.title, description: '', projectId: draft.workdir === 'project' ? draft.projectId : '', priority: 'none',
          executor, labels: [], dueDate: '', parentId: '', createdAt: at, updatedAt: at,
          runIds: [], artifacts: [], notes: [], goal: draft.goal, nonGoals, ...(who ? { owner: who, ownerHistory: [who] } : {}), workdirPolicy: draft.workdir,
          criteria: criteria.map((text, index) => ({ id: `${id}_c${index + 1}`, text, addedAt: at, addedBy: '你' })),
        }];
        this.record(data, id, 'work_created', '你派了这个任务', doer ? `交给${doer.display}。` : '还没说谁来做。');
        this.sample = { ...data };
        return id;
      }
      created = await this.request<WorkBoardItem>('items', '建任务', 'POST', {
        title: draft.title, description: '', projectId: draft.workdir === 'project' ? draft.projectId : '', priority: 'none',
        executor, labels: [], dueDate: '', parentId: '', goal: draft.goal, nonGoals, workdirPolicy: draft.workdir,
      });
      step = '任务建好了，但「谁来做」没有写进去';
      if (owner) await this.request(`items/${created.id}/owner`, '交接', 'POST', { kind: owner.kind, id: owner.id, display: owner.display,
        reason: executor ? `派给${doer!.display}执行，我负责` : '派任务时指定' });
      step = '任务建好了，但「怎么算做完」没有写全';
      for (const text of criteria) await this.request(`items/${created.id}/criteria`, '加标准', 'POST', { text });
      step = '任务建好了，但没有开始执行';
      if (executor && this.sceneId && !workDraftMissing(draft).length) await this.request(`items/${created.id}/runs`, '开始执行', 'POST', { scene_id: this.sceneId });
      await this.load();
      return created.id;
    } catch (failure) {
      if (created) await this.load();
      this.problem = { what: step, why: whyFailed(failure), next: created ? '在「全部」里打开这个任务，把缺的补上。' : '这句话还在输入框里，点「再试一次」重新派。' };
      return;
    } finally { this.busy = false; this.changed(); }
  }
}
