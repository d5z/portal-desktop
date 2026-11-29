export const workDispatchReply = '收到各项启动回执后立即结束本轮，回复派发状态和可点击的任务标题。任务在后台继续执行，用户可以在同一主对话另发一条消息查询。派发轮只确认启动，不读取执行结果、不等待回执通知。';

export const workStages = {
  backlog: '待规划',
  todo: '待办',
  in_progress: '进行中',
  review: '待审核',
  blocked: '已阻塞',
  done: '已完成',
  cancelled: '已取消',
} as const;
export type WorkStage = keyof typeof workStages;
export const workPriorities = { none: '无', low: '低', medium: '中', high: '高', urgent: '紧急' } as const;

export type WorkModelSelection = { model: string; provider?: string };

export function workTitleFromMessage(message: string) {
  return message.split(/\r?\n/, 1)[0].slice(0, 80).trimEnd();
}

export interface WorkGoalFields {
  title: string;
  outcome: string;
  acceptanceCriteria: string[];
  status: 'active' | 'done';
}

export interface WorkGoal extends WorkGoalFields {
  id: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  history: (Omit<WorkGoalFields, 'status'> & { version: number; at: number })[];
}

export interface WorkGoalRevision { goalId: string; version: number }
export function workGoalRevision(goal?: WorkGoal): WorkGoalRevision | undefined {
  return goal && { goalId: goal.id, version: goal.version };
}

export interface WorkPlanFields {
  goal?: string;
  specification?: string;
  acceptanceCriteria?: string[];
}

export interface WorkPlanVersion extends WorkPlanFields {
  version: number;
  title: string;
  description: string;
  at: number;
  source: 'user' | 'being';
}

export interface WorkDeliveryFile { source: string; path: string; name: string; sha256: string; bytes: number }
/** A delivery registered outside a run: the Being or a person says what was done and where the files are. */
export interface WorkDelivery {
  id: string;
  version: number;
  at: number;
  summary: string;
  files: WorkDeliveryFile[];
  /** Self-reported by a Being, or confirmed by a person. Never an executor's receipt. */
  source: Extract<WorkSource, 'self_report' | 'human_confirmed'>;
  registeredBy: string;
}
export interface WorkExecutionVersion {
  resultId: string;
  taskId: string;
  executor: string;
  at: number;
  status: WorkResult['status'];
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  deliveryVersion?: number;
  files?: WorkDeliveryFile[];
  /** The result came in after the item had moved on to a newer run. It is history only and never the item's state. */
  late?: true;
}

export interface WorkItemFields extends WorkPlanFields {
  title: string;
  description: string;
  projectId: string;
  executor: string;
  modelSelection?: WorkModelSelection | null;
  stage: WorkStage;
  priority: keyof typeof workPriorities;
  labels: string[];
  dueDate: string;
  parentId: string;
  /** Where a run of this item works. Absent means 'project'. */
  workdirPolicy?: 'project' | 'isolated' | 'none';
}

export interface WorkAssignee {
  townId: string;
  display?: string;
}

export interface WorkItem extends WorkItemFields {
  id: string;
  createdAt: number;
  updatedAt: number;
  runIds: string[];
  artifacts: string[];
  notes: { text: string; at: number }[];
  assignee?: WorkAssignee;
  stageHistory?: { from: WorkStage; to: WorkStage; at: number }[];
  planHistory?: WorkPlanVersion[];
  runPlans?: Record<string, number>;
  runGoals?: Record<string, WorkGoalRevision>;
  executions?: WorkExecutionVersion[];
  acceptedDeliveryVersion?: number;
  dispatch?: { id: string; sceneId: string; before: string; expiresAt: number; queued?: boolean; error?: string };
  launches?: WorkLaunch[];
  activeRun?: { taskId: string; submittedAt?: number };
  /** The run whose result was collected last. A result that comes in after it is still compared with this run. */
  settledRun?: { taskId: string; submittedAt?: number };
  handoff?: WorkRule & { kind: 'review' };
  projectHandoffDisabled?: boolean;
  wakeup?: WorkRule & WorkWakeupTrigger;
  owner?: WorkOwner;
  ownerHistory?: WorkOwner[];
  waiting?: WorkWaiting;
  criteria?: WorkCriterion[];
  lastSource?: WorkSource;
  latestDelivery?: WorkDeliveryRef;
  /** Deliveries registered outside a run, oldest first. Kept apart from executions so they never read as a run. */
  deliveries?: WorkDelivery[];
}

// The current owner is mutable state. Every change is appended to ownerHistory.
export const workOwnerKinds = { human: '人', being: 'Being', executor: '执行器', unclaimed: '待认领' } as const;
export type WorkOwnerKind = keyof typeof workOwnerKinds;
export interface WorkOwner {
  kind: WorkOwnerKind;
  /** The executor name for an executor, the Town ID for a Being. */
  id?: string;
  display?: string;
  since: number;
  reason?: string;
}

// Who a state change comes from. A claim is never recorded as a verification.
export const workSources = {
  self_report: '执行者自述',
  verified: '我方核验',
  human_confirmed: '人确认',
  external_receipt: '外部回执',
} as const;
export type WorkSource = keyof typeof workSources;

export const workWaitingKinds = {
  human_decision: '等你决定',
  human_check: '等你检查',
  external: '等外部',
  resource: '等资源',
  authorization: '等授权',
} as const;
export type WorkWaitingKind = keyof typeof workWaitingKinds;
export interface WorkWaiting {
  kind: WorkWaitingKind;
  /** The person, interface or resource being waited for. */
  on?: string;
  detail?: string;
  since: number;
}

/** The newest delivery of an item, read from its executions. */
export interface WorkDeliveryRef { version: number; resultId?: string; runId?: string; at: number; files?: WorkDeliveryFile[];
  /** Present when the delivery was registered outside a run. */
  deliveryId?: string; source?: Extract<WorkSource, 'self_report' | 'human_confirmed'>; registeredBy?: string }

// Criteria are append-only and verdicts are immutable; a new judgement is a new verdict.
export interface WorkCriterion { id: string; text: string; addedAt: number; addedBy: string }
export const workVerdictResults = { pass: '通过', return: '退回', pending: '待看' } as const;
export type WorkVerdictResult = keyof typeof workVerdictResults;
export interface WorkVerdict {
  id: string;
  criterionId: string;
  deliveryVersion: number;
  result: WorkVerdictResult;
  /** What was seen or run, and where. */
  evidence: string;
  judgedAt: number;
  judgedBy: string;
  source: WorkSource;
}
export interface WorkVerdictSummary { pass: number; return: number; pending: number; total: number }

export const workDecisionStatus = { open: '待定', decided: '已定', deferred: '暂缓' } as const;
export type WorkDecisionStatus = keyof typeof workDecisionStatus;
export interface WorkDecisionOption { id: string; label: string; consequence: string }
export interface WorkDecision {
  id: string;
  workId?: string;
  question: string;
  options: WorkDecisionOption[];
  recommendation?: string;
  status: WorkDecisionStatus;
  /** The chosen option ID. */
  choice?: string;
  decidedBy?: string;
  decidedAt?: number;
  deferReason?: string;
  reviewAt?: number;
  /** How to settle the same kind of question next time. */
  rule?: string;
  createdAt: number;
  createdBy: string;
  /** The Being chat that opened it; the answer is reported there. */
  sceneId?: string;
}

export const workEventTypes = {
  work_created: '任务创建',
  work_updated: '任务更新',
  owner_changed: '负责人变更',
  run_started: '开始执行',
  run_finished: '执行结束',
  delivery_ready: '成果就绪',
  verdict_recorded: '记录判定',
  waiting_set: '进入等待',
  waiting_cleared: '结束等待',
  decision_opened: '待你决定',
  decision_made: '决定已下',
  decision_deferred: '决定暂缓',
  note_added: '留言',
  work_completed: '任务完成',
  work_cancelled: '任务取消',
  work_deleted: '任务删除',
  /** The launch never reached a running executor. A run that started and then failed is a `run_finished`. */
  run_failed_to_start: '没能开始执行',
} as const;
export type WorkEventType = keyof typeof workEventTypes;

/** `sceneId` is the Being chat an action came from; reports about the item go back to that chat. */
export interface WorkEventActor { kind: 'human' | 'being' | 'system'; id?: string; display?: string; sceneId?: string }
/** Why an event wakes the Being, and whether the report got through. Events without one are progress and stay silent. */
export interface WorkEventWake {
  class: 'needs_you' | 'delivery_ready' | 'failure';
  /** The Being chat the report goes to. */
  sceneId?: string;
  /** When Portal accepted the report. An event is reported once. */
  at?: number;
  error?: string;
  retryAt?: number;
}
export interface WorkEventCause { kind: 'run' | 'delivery' | 'decision' | 'owner' | 'human' | 'system'; ref?: string }
export interface WorkEvent {
  /** Increases by one per Being endpoint, starts at 1 and is never reused. */
  seq: number;
  /** Appending the same ID again returns the saved event. */
  id: string;
  type: WorkEventType;
  at: number;
  workId?: string;
  runId?: string;
  deliveryVersion?: number;
  actor: WorkEventActor;
  source: WorkSource;
  cause?: WorkEventCause;
  title: string;
  detail?: string;
  /** When the person read it. */
  readAt?: number;
  /** When the Being acknowledged it. */
  beingReadAt?: number;
  wake?: WorkEventWake;
}

export const workUiStates = {
  doing: '在做',
  waiting_you: '等你',
  waiting_others: '等别人',
  waiting_check: '等你检查',
  done: '已做完',
  cancelled: '已取消',
} as const;
export type WorkUiState = keyof typeof workUiStates;
export type WorkNextActor = 'you' | 'being' | 'executor' | 'nobody';

/** What Work adds when it returns an item: the state, next actor and reason are derived here, never in the page. */
export interface WorkItemView extends WorkItem {
  uiState: WorkUiState;
  nextActor: WorkNextActor;
  /** One sentence on why the item is in this state. */
  stateReason: string;
  criteriaCount: number;
  verdictSummary: WorkVerdictSummary;
}

export interface WorkStateInput {
  /** The item's runs, oldest first. Queued and running ones are active; the last one tells whether the item failed. */
  runs?: readonly { status: string; error?: string; at?: number }[];
  verdicts?: readonly WorkVerdict[];
  /** Defaults to the item's own waiting. */
  waiting?: WorkWaiting | null;
}

export function workLatestDelivery(item: Pick<WorkItem, 'latestDelivery' | 'executions'>): WorkDeliveryRef | undefined {
  if (item.latestDelivery) return item.latestDelivery;
  const run = item.executions?.filter(row => row.deliveryVersion).sort((a, b) => a.deliveryVersion! - b.deliveryVersion!).at(-1);
  return run && { version: run.deliveryVersion!, resultId: run.resultId, runId: run.taskId, at: run.at, ...(run.files ? { files: run.files } : {}) };
}

/** Each criterion with its newest verdict on the latest delivery. Verdicts on older deliveries do not carry over. */
export function workCriterionResults(item: Pick<WorkItem, 'criteria' | 'latestDelivery' | 'executions'>, verdicts: readonly WorkVerdict[] = []) {
  const version = workLatestDelivery(item)?.version;
  return (item.criteria || []).map((criterion, index) => ({ criterion, number: index + 1,
    result: verdicts.filter(row => row.criterionId === criterion.id && row.deliveryVersion === version).at(-1)?.result || 'pending' as WorkVerdictResult }));
}

export function workVerdictSummary(item: Pick<WorkItem, 'criteria' | 'latestDelivery' | 'executions'>, verdicts: readonly WorkVerdict[] = []): WorkVerdictSummary {
  const summary = { pass: 0, return: 0, pending: 0, total: item.criteria?.length || 0 };
  for (const { result } of workCriterionResults(item, verdicts)) summary[result]++;
  return summary;
}

/** A run that ended without finishing its work. A cancelled run cancels the item instead. */
export const workFailedRuns = { failed: '失败', timeout: '超时', budget_exhausted: '预算用尽', interrupted: '中断' } as const;

/**
 * The only place that derives an item's state, who has to move and why. The order of the checks is the contract:
 * cancelled, waiting for you, waiting for others, waiting for your check, done, running, failed, then the delivery.
 */
function workState(item: WorkItem, { runs = [], verdicts = [], waiting = item.waiting }: WorkStateInput = {}): { state: WorkUiState; nextActor: WorkNextActor; reason: string } {
  const owner = item.owner;
  if (item.stage === 'cancelled') return { state: 'cancelled', nextActor: 'nobody', reason: '任务已取消' };
  const waitingFor = waiting && `${workWaitingKinds[waiting.kind]}${[waiting.on, waiting.detail].some(Boolean) ? '：' + [waiting.on, waiting.detail].filter(Boolean).join('，') : ''}`;
  if (waiting?.kind === 'human_decision' || waiting?.kind === 'authorization') return { state: 'waiting_you', nextActor: 'you', reason: waitingFor! };
  if (waiting?.kind === 'external' || waiting?.kind === 'resource') return { state: 'waiting_others', nextActor: 'nobody', reason: waitingFor! };
  if (waiting?.kind === 'human_check') return { state: 'waiting_check', nextActor: 'you', reason: waitingFor! };
  if (item.stage === 'done') return { state: 'done', nextActor: 'nobody', reason: '已做完' };
  const active = runs.find(run => run.status === 'running' || run.status === 'queued');
  if (active) return { state: 'doing', nextActor: 'executor', reason: active.status === 'queued' ? '已经派出去，等执行器开始' : '执行器正在做' };
  const delivery = workLatestDelivery(item);
  // A failed run with no newer delivery needs a person: nothing else will pick the item up. A delivery registered after it takes over.
  const last = runs.at(-1);
  if (last && Object.hasOwn(workFailedRuns, last.status) && (!delivery || delivery.at <= (last.at ?? Infinity)))
    return { state: 'waiting_you', nextActor: owner?.kind === 'being' ? 'being' : 'you',
      reason: `上一轮${workFailedRuns[last.status as keyof typeof workFailedRuns]}：${last.error?.trim() || '执行器没有给出错误信息'}` };
  if (delivery && item.acceptedDeliveryVersion !== delivery.version) {
    const results = workCriterionResults(item, verdicts);
    if (!results.length) return { state: 'waiting_check', nextActor: 'you', reason: `第 ${delivery.version} 版成果已就绪，等你检查` };
    const pending = results.filter(row => row.result === 'pending').length;
    if (pending) return { state: 'waiting_check', nextActor: 'you', reason: `第 ${delivery.version} 版成果还有 ${pending} 条检查没看` };
    const returned = results.filter(row => row.result === 'return');
    // Only a person completes an item, so a fully passed delivery still waits for one.
    if (!returned.length) return { state: 'waiting_you', nextActor: 'you', reason: '全部检查已通过，等你确认完成' };
    return { state: 'doing', nextActor: owner?.kind === 'being' ? 'being' : 'executor', reason: `第 ${returned.map(row => row.number).join('、')} 条被退回，等重做` };
  }
  const name = owner?.display || owner?.id;
  if (owner?.kind === 'human') return { state: 'doing', nextActor: 'you', reason: '你在做' };
  if (owner?.kind === 'being') return { state: 'doing', nextActor: 'being', reason: `${name || 'Being'} 在做` };
  if (owner?.kind === 'executor') return { state: 'doing', nextActor: 'executor', reason: `已交给${name ? ' ' + name : '执行器'}，还没有开始` };
  return { state: 'doing', nextActor: 'nobody', reason: '还没有人认领' };
}

export function workUiState(item: WorkItem, input?: WorkStateInput): WorkUiState { return workState(item, input).state; }
export function workNextActor(item: WorkItem, input?: WorkStateInput): WorkNextActor { return workState(item, input).nextActor; }
/** Why the item is in its state, in one sentence. The page and a Being's resume both show this text. */
export function workStateReason(item: WorkItem, input?: WorkStateInput): string { return workState(item, input).reason; }

export interface WorkLaunch {
  id: string;
  sceneId: string;
  status: 'starting' | 'started' | 'failed' | 'unconfirmed';
  taskId?: string;
  error?: string;
  recovery?: { key: string; executor: string; submittedAt: number; planVersion: number; goalRevision?: WorkGoalRevision; promptHash: string; nativeId?: string; portalAdmission?: string };
}

export type WorkWakeupTrigger = { kind: 'children_done' } | { kind: 'task_done'; itemId: string } | { kind: 'at'; at: number };
export type WorkRuleInput = { executor: string; instruction: string };
export interface WorkProjectRules { executor: string; handoff?: WorkRuleInput }
export interface WorkRule extends WorkRuleInput {
  id: string;
  sceneId: string;
  status: 'armed' | 'starting' | 'started' | 'failed';
  runId?: string;
  error?: string;
}

export interface WorkResult {
  id: string;
  taskId: string;
  sceneId: string;
  executor: string;
  status: 'done' | 'failed' | 'cancelled' | 'interrupted' | 'timeout' | 'budget_exhausted';
  title: string;
  summary: string;
  at: number;
  read?: boolean;
  delivered?: boolean;
  delivery?: { error: string; retryAt?: number };
  workItemId?: string;
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  deliveryVersion?: number;
  files?: WorkDeliveryFile[];
  /** Why the file list of an isolated run is incomplete: files left out, or the directory could not be read. */
  filesNote?: string;
}

export const workDeliveryInstruction = '在最终回复中，用 Markdown 文件链接列出本轮实际交付的文件。路径含空格或括号时用尖括号包裹；引用其他任务的文件时只写文件名。';
export const workContinuationContext = '\n\n当前任务要求（仅作本轮工作背景）\n';

export function workTaskRequirements(item: WorkPlanFields) {
  return [item.goal && `任务目标：${item.goal}`, item.specification && `规格：${item.specification}`,
    item.acceptanceCriteria?.length && `验收标准：\n${item.acceptanceCriteria.map(value => `- ${value}`).join('\n')}`].filter(Boolean).join('\n\n');
}

// The full text for runs originally sent before Work stopped appending project context.
export function legacyWorkPlanPrompt(item: WorkPlanFields, goal?: Pick<WorkGoal, 'version' | 'title' | 'outcome' | 'acceptanceCriteria'>) {
  const context = [goal && [`所属长期目标（v${goal.version}）：${goal.title}`, goal.outcome,
    goal.acceptanceCriteria.length && `长期目标的验收条件：\n${goal.acceptanceCriteria.map(value => `- ${value}`).join('\n')}`].filter(Boolean).join('\n'),
    workTaskRequirements(item)].filter(Boolean);
  return context.length ? [...context, workDeliveryInstruction].join('\n\n') : '';
}

export const workPlanVersionHeader = 'X-Work-Plan-Version';
export function workPlanVersionToken(version: number, goal?: WorkGoal) {
  return goal ? `${version}:${goal.id}:${goal.version}` : String(version);
}

export interface WorkResultPage {
  entries: WorkResult[];
  next: string;
  unread: number;
}
