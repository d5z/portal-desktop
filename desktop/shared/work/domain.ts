export const workCommandHint = '用 portal_work 处理事项，具体操作按需查 help。自定义目标先明确成果和验收条件，按交付拆任务、选执行器。独立任务可并行，依赖前置验收。待确认时用 goal.plan 起草可编辑方案，创建后附目标链接。';
export const workPageHint = '用户和你正并排查看事项。';
export const workDispatchReply = '收到各项启动回执后立即结束本轮，回复派发状态和可点击的任务标题。派发轮只确认启动。queued 表示等待空位，会自动启动，无需重新派发。任务在后台执行，Portal 完成回调唤醒 SBS，由 Being 查回结果并在原对话汇总交付。';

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
export const workQueueNotice = '正在等待内置 Subagent 空位，空位释放后会自动启动。';

export function workStatusSummary(item: WorkItem) {
  const accepted = item.stage === 'done' && (item.acceptedDeliveryVersion ?? workAcceptedDelivery(item)?.deliveryVersion);
  const version = accepted || workLatestDelivery(item)?.deliveryVersion;
  return [`任务：${item.title}`, `当前状态：${workQueuedLaunch(item) ? '排队中' : workStages[item.stage]}`,
    version && `${accepted ? '已验收交付' : '最近交付'}：v${version}`].filter(Boolean).join('\n');
}

export interface WorkCompletion {
  total: number;
  completed: number;
  cancelled: number;
  remaining: number;
  denominator: number;
  label: string;
}

/** Counts business tasks already selected for the requested scope. Total includes cancelled tasks. */
export function workCompletion(items: ReadonlyArray<{ stage: WorkStage }>): WorkCompletion {
  const total = items.length;
  const completed = items.filter(item => item.stage === 'done').length;
  const cancelled = items.filter(item => item.stage === 'cancelled').length;
  const denominator = total - cancelled;
  const label = [denominator ? `${completed} / ${denominator} 项已完成` : '', cancelled ? `${cancelled} 项已取消` : '']
    .filter(Boolean).join(' · ') || '暂无任务';
  return { total, completed, cancelled, remaining: denominator - completed, denominator, label };
}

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

export const newWorkGoalFields: WorkGoalFields = { title: '', outcome: '', acceptanceCriteria: [], status: 'active' };

export interface WorkChatSource { sceneId: string; seq: number }

export interface WorkCallbackReceipt {
  delivered: boolean;
  error?: string;
  retryAt?: number;
}

export interface WorkQuestion {
  id: string;
  prompt: string;
  options: string[];
  status: 'open' | 'deferred' | 'answered';
  answer?: string;
  resume?: { sceneId: string; taskId: string; submittedAt?: number; callback?: WorkCallbackReceipt };
}

export const workVerdicts = { pass: '通过', fail: '退回', unverified: '未核实' } as const;
export interface WorkCriterionReview {
  index: number;
  verdict: keyof typeof workVerdicts;
  evidence: string;
}

export interface WorkGoal extends WorkGoalFields {
  sourceSceneId?: string;
  chatSource?: WorkChatSource;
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
  confirmedExcerpt?: { splitId: string; text: string };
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
export interface WorkTaskDelivery {
  summary: string;
  files: Pick<WorkDeliveryFile, 'path' | 'name'>[];
  artifacts: string[];
  acceptance?: {
    accepted: boolean;
    deliveryVersion?: number;
    checks: { criterion: string; review?: WorkCriterionReview }[];
  };
}
export type WorkFileDiff = { lines: string[]; added: number; removed: number } | { message: string };
export interface WorkRecentArtifact {
  file: Pick<WorkDeliveryFile, 'path' | 'name'>;
  resultId: string;
  taskId: string;
  workItemId?: string;
  title: string;
  at: number;
  deliveryVersion?: number;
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
  reviews?: WorkCriterionReview[];
}

export type WorkOrderGroup = { field: 'projectId' | 'stage' | 'priority' | 'dueDate'; value: string };

export interface WorkItemFields extends WorkPlanFields {
  isolated?: boolean;
  title: string;
  description: string;
  projectId: string;
  /** Direct links to Goals. The task plan goal remains a separate text field. */
  goalIds?: string[];
  executor: string;
  modelSelection?: WorkModelSelection | null;
  stage: WorkStage;
  priority: keyof typeof workPriorities;
  labels: string[];
  dueDate: string;
  parentId: string;
}

export function workGoalTasks<T extends Pick<WorkItemFields, 'projectId' | 'goalIds'>>(
  items: readonly T[], goalId: string, projects: readonly { id: string; goalId?: string }[],
) {
  const linked = new Set(projects.filter(project => project.goalId === goalId).map(project => project.id));
  return items.filter(item => linked.has(item.projectId) || item.goalIds?.includes(goalId));
}

export function workProjectProgress(items: readonly Pick<WorkItem, 'projectId' | 'parentId' | 'stage'>[], projectId: string) {
  return workCompletion(items.filter(item => item.projectId === projectId && !item.parentId));
}

export function workSubtaskProgress(items: readonly Pick<WorkItem, 'parentId' | 'stage'>[], parentId: string) {
  return workCompletion(items.filter(item => item.parentId === parentId));
}

export function workGoalProgressTasks<T extends Pick<WorkItem, 'id' | 'projectId' | 'goalIds' | 'parentId'>>(
  items: readonly T[],
  goalId: string, projects: readonly { id: string; goalId?: string }[],
) {
  const candidates = workGoalTasks(items, goalId, projects).filter(item => !item.parentId || item.goalIds?.includes(goalId));
  const contributions = new Map(candidates.map(item => [item.id, item]));
  const parents = new Map(items.map(item => [item.id, item.parentId]));
  return [...contributions.values()].filter(item => {
    for (let parentId = item.parentId; parentId; parentId = parents.get(parentId) || '') {
      if (contributions.has(parentId)) return false;
    }
    return true;
  });
}

export function workGoalProgress(
  items: readonly Pick<WorkItem, 'id' | 'projectId' | 'goalIds' | 'parentId' | 'stage'>[],
  goalId: string, projects: readonly { id: string; goalId?: string }[],
) {
  return workCompletion(workGoalProgressTasks(items, goalId, projects));
}

export interface WorkAssignee {
  townId: string;
  display?: string;
}

export interface WorkItem extends WorkItemFields {
  /** Derived from the open blocker when reading a snapshot. */
  reason?: string;
  workspace?: { directory: string; branch: string };
  sourceSceneId?: string;
  chatSource?: WorkChatSource;
  id: string;
  createdAt: number;
  updatedAt: number;
  runIds: string[];
  artifacts: string[];
  notes: { text: string; at: number }[];
  questions?: WorkQuestion[];
  assignee?: WorkAssignee;
  stageHistory?: { from: WorkStage; to: WorkStage; at: number }[];
  planHistory?: WorkPlanVersion[];
  runPlans?: Record<string, number>;
  runGoals?: Record<string, WorkGoalRevision>;
  /** Internal follow-ups have their own task IDs within the original execution session. */
  runRoots?: Record<string, string>;
  executions?: WorkExecutionVersion[];
  acceptedResultId?: string;
  acceptedPlanVersion?: number;
  acceptedDeliveryVersion?: number;
  dispatch?: { id: string; sceneId: string; before: string; expiresAt: number; queued?: boolean; error?: string };
  launches?: WorkLaunch[];
  runGroups?: WorkRunGroup[];
  activeRun?: { taskId: string; submittedAt?: number };
  handoff?: WorkRule & { kind: 'review'; requireHumanAcceptance?: boolean; callback?: WorkCallbackReceipt & { resultId: string } };
  projectHandoffDisabled?: boolean;
  workflow?: { workerTaskId: string; sceneId: string; reviewTaskId?: string; reviewError?: string;
    callback?: WorkCallbackReceipt };
  wakeup?: WorkRule & WorkWakeupTrigger;
}

export interface WorkAttentionEntry {
  id: string;
  title: string;
  stage: WorkStage;
  questions?: WorkQuestion[];
  deliveryVersion?: number;
  projectId: string;
  project?: string;
  sourceSceneId?: string;
  reason?: string;
  latestResultId?: string;
}

/** Review reports have an execution record but do not create a delivery version. */
export function workLatestDelivery(item: WorkItem | undefined) {
  return item?.executions?.findLast(run => run.deliveryVersion);
}

// Reopening a task retains its acceptance history, but requires a new decision.
export function workAcceptedDelivery(item: WorkItem | undefined) {
  if (item?.stage !== 'done') return;
  if (item.acceptedResultId) return item.executions?.find(run => run.resultId === item.acceptedResultId);
  if (item.acceptedDeliveryVersion) return item.executions?.find(run => run.deliveryVersion === item.acceptedDeliveryVersion);
}

export function workReviewExecution(item: WorkItem | undefined) {
  const accepted = workAcceptedDelivery(item);
  if (accepted) return accepted;
  const latest = item?.executions?.at(-1);
  // A successful reviewer produces a report. The user accepts the worker's delivery.
  if (latest?.status === 'done' && !latest.deliveryVersion)
    return workLatestDelivery(item) ?? latest;
  return latest;
}

export function workNeedsAttention(item: Pick<WorkItem, 'stage' | 'questions' | 'reason' | 'launches'>, includeDeferred = false) {
  if (item.stage === 'done' || item.stage === 'cancelled') return false;
  if (workQueuedLaunch(item)) return false;
  return item.stage === 'review' || item.stage === 'blocked' || item.reason !== undefined ||
    !!item.questions?.some(q => q.status === 'open' || (includeDeferred && q.status === 'deferred'));
}

export function workAttentionItems(items: WorkItem[]) {
  return items.filter(item => workNeedsAttention(item, true))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function workDependencyWait(item: WorkItem, items: WorkItem[]): string | undefined {
  const rule = item.wakeup;
  if (rule?.kind === 'task_done') {
    const before = items.find(row => row.id === rule.itemId && row.projectId === item.projectId);
    if (!before) return '前置任务已移除，请调整执行依赖。';
    if (before.stage !== 'done') return '等待「' + before.title + '」验收完成。';
  }
  if (rule?.kind === 'children_done') {
    const children = items.filter(row => row.parentId === item.id);
    if (!children.length || children.some(row => row.stage !== 'done')) return '等待子任务全部验收完成。';
  }
}

export function workTaskWait(item: WorkItem, items: WorkItem[]) {
  if (item.stage === 'done' || item.stage === 'cancelled') return;
  const question = item.questions?.find(row => row.status === 'open');
  if (question) return '待你答复 · ' + question.prompt;
  if (workQueuedLaunch(item)) return workQueueNotice;
  if (item.stage === 'todo' || item.stage === 'backlog') return workDependencyWait(item, items);
  if (item.stage === 'review') {
    const delivery = workLatestDelivery(item);
    if (delivery) return '待核对交付 v' + delivery.deliveryVersion;
  }
}

export function workQuestionMatchesRun(item: WorkItem, resume: NonNullable<WorkQuestion['resume']>) {
  return (item.activeRun?.taskId || item.runIds.at(-1)) === resume.taskId && item.activeRun?.submittedAt === resume.submittedAt;
}

export function workRunQuestions(item: WorkItem) {
  return item.questions?.filter(question => question.resume && workQuestionMatchesRun(item, question.resume)) ?? [];
}

export function workBlockingQuestion(item: WorkItem) {
  return workRunQuestions(item).find(question => question.status !== 'answered');
}

interface WorkLaunchRecovery {
  key: string; executor: string; submittedAt: number; planVersion: number; goalRevision?: WorkGoalRevision;
  promptHash: string; nativeId?: string; portalAdmission?: string; instruction?: string; deferCallback?: boolean;
  workflowReview?: WorkRuleInput; workflowHandoff?: boolean; automatic?: 'handoff' | 'wakeup';
}

export type WorkLaunch = {
  id: string;
  sceneId: string;
  taskId?: string;
  error?: string;
  fallback?: { executor: string; instruction?: string; reason?: string };
  replaces?: string;
} & (
  | { status: 'queued'; capacity: number; recovery: WorkLaunchRecovery }
  | { status: 'starting' | 'started' | 'failed' | 'unconfirmed'; recovery?: WorkLaunchRecovery }
);

export function workQueuedLaunch(item: Pick<WorkItem, 'launches'>) {
  const launch = item.launches?.at(-1);
  return launch?.status === 'queued' ? launch : undefined;
}

export interface WorkRunGroup {
  id: string;
  sceneId: string;
  launchId: string;
  runs: { itemId: string; executor?: string; fallbackExecutor?: string; instruction?: string; error?: string }[];
}

export interface WorkRunGroupView {
  request_id: string;
  work_id: string;
  work_url: string;
  status: 'running' | 'attention' | 'done';
  attention: boolean;
  next_step?: string;
  runs: { item_id: string; work_url: string; title?: string; executor?: string; status: string; run_id?: string; result_id?: string;
    delivery_version?: number; output?: string; error?: string; question?: { id: string; prompt?: string } }[];
}

export type WorkWakeupTrigger = { kind: 'children_done' } | { kind: 'task_done'; itemId: string } | { kind: 'at'; at: number };
export type WorkRuleInput = { executor: string; instruction: string };
export function workTaskOwner(task: WorkItem, rules?: WorkProjectRules) {
  const review = task.stage === 'review' || (task.stage === 'in_progress' && !!task.activeRun && task.activeRun.taskId === task.handoff?.runId);
  const worker = task.executor || task.wakeup?.executor || rules?.executor;
  const executor = review ? task.handoff?.executor || (!task.projectHandoffDisabled ? rules?.handoff?.executor : undefined) : worker;
  return { review, executor, worker };
}

export interface WorkProjectRules { executor: string; instruction?: string; handoff?: WorkRuleInput; portalCallback?: boolean }
export interface WorkRule extends WorkRuleInput {
  id: string;
  sceneId: string;
  status: 'paused' | 'armed' | 'starting' | 'started' | 'failed';
  runId?: string;
  error?: string;
}

export class WorkSubmissionRejected extends Error {}

/** Compare project paths without changing the path sent to the executor. */
export function workDirectoryKey(directory: string): string {
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(directory)) {
    return directory.replaceAll('/', '\\').replace(/^\\\\\?\\UNC\\/i, '\\\\')
      .replace(/^\\\\\?\\/, '').replace(/\\+$/, '').toLowerCase();
  }
  return directory.replace(/\/+$/, '') || '/';
}

export async function workFailure(response: Response): Promise<{ reason: string; capacity?: number }> {
  const text = (await response.text()).trim();
  let reason = text;
  if (response.headers.get('content-type')?.includes('json') && text) {
    try {
      const data = JSON.parse(text);
      const message = data?.isError ? data.content?.[0]?.text : data?.error?.message || data?.message || data?.error;
      if (typeof message === 'string' && message.trim()) reason = message.trim();
    } catch { /* The executor may return plain text with a JSON content type. */ }
  }
  const full = response.status === 409 && /^([1-9]\d*)\/\1 sub-agent tasks already running; retry after a running task completes$/.exec(reason);
  if (full) return { reason: `内置 Subagent 的 ${full[1]} 个执行名额已满，请等待空位。`, capacity: Number(full[1]) };
  return { reason: reason.slice(0, 1600) || `执行器请求失败（HTTP ${response.status}）` };
}

export async function workFailureReason(response: Response) {
  return (await workFailure(response)).reason;
}

export interface WorkBlocker {
  id: string;
  title: string;
  executor: string;
  reason: string;
  sceneId: string;
  itemId?: string;
  taskId?: string;
  launchId?: string;
  checkOnly?: boolean;
  rule?: 'handoff' | 'wakeup';
  instruction?: string;
}

export interface WorkResult {
  workdir?: string;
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
  deferCallback?: boolean;
  executorFailure?: true;
  delivery?: { error: string; retryAt?: number };
  /** Direct callback state reported by the built-in Subagent ledger. */
  internalCallback?: import('../subagent').TaskCallbackState;
  /** Callback status shown with the work result, independent of review and read state. */
  portalCallback?: import('../subagent').TaskCallbackState | 'retrying' | 'waiting_review';
  workItemId?: string;
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  deliveryVersion?: number;
  files?: WorkDeliveryFile[];
}

export const workDeliveryInstruction = '在最终回复中，用 Markdown 文件链接列出本轮实际交付的文件。路径含空格或括号时用尖括号包裹；引用其他任务的文件时只写文件名。';
export const workContinuationContext = '\n\n当前任务要求（仅作本轮工作背景）\n';

export function workTaskRequirements(item: WorkPlanFields) {
  return [item.confirmedExcerpt && `用户确认的方案原文：\n${item.confirmedExcerpt.text}`,
    item.goal && `任务目标：${item.goal}`, item.specification && `规格：${item.specification}`,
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
