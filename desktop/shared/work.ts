export const workDispatchReply = '收到各项启动回执后立即结束本轮，回复派发状态和可点击的任务标题。派发轮只确认启动。任务在后台执行，Portal 完成回调唤醒 SBS，由 Being 查回结果并在原对话汇总交付。';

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
export const workLifecycles = { open: '未结', done: '完成', cancelled: '取消' } as const;
export type WorkLifecycle = keyof typeof workLifecycles;
export interface WorkPhase { id: string; name: string; color: string }
export interface WorkLabel { id: string; name: string; archived?: boolean }
export interface WorkNumericField {
  id: string; name: string; type: 'number'; unit: string; scope: 'task'; writable: boolean; splitAt: number;
}
export interface WorkTaskSettings {
  numericFields?: WorkNumericField[];
  phases: WorkPhase[];
  defaultPhaseId: string;
  labels: WorkLabel[];
  revision: number;
}
export const workPhasePresets = {
  simple: [
    { id: 'todo', name: '待办', color: '#64748b' },
    { id: 'in_progress', name: '进行中', color: '#b37319' },
  ],
  engineering: [
    { id: 'todo', name: '待办', color: '#64748b' },
    { id: 'in_progress', name: '进行中', color: '#b37319' },
    { id: 'review', name: '待审', color: '#665aca' },
  ],
} satisfies Record<string, WorkPhase[]>;

export const workLifecycle = (item: { stage: WorkStage; lifecycle?: WorkLifecycle }): WorkLifecycle =>
  item.lifecycle ?? (item.stage === 'done' || item.stage === 'cancelled' ? item.stage : 'open');

export function workActionStage(item: WorkItem): WorkStage {
  const lifecycle = workLifecycle(item);
  if (lifecycle !== 'open') return lifecycle;
  if (item.executionFact === 'running') return 'in_progress';
  if (item.executionFact === 'review' || item.executionFact === 'blocked') return item.executionFact;
  return 'todo';
}

export function workStatusSummary(item: WorkItem) {
  const accepted = item.acceptedDeliveryVersion;
  const version = accepted || item.executions?.filter(run => run.deliveryVersion).at(-1)?.deliveryVersion;
  return [`任务：${item.title}`, `当前状态：${workStages[workActionStage(item)]}`,
    version && `${accepted ? '已验收交付' : '最近交付'}：v${version}`].filter(Boolean).join('\n');
}

export function workCompletion(items: ReadonlyArray<{ stage: WorkStage; lifecycle?: WorkLifecycle }>) {
  const total = items.length;
  const completed = items.filter(item => workLifecycle(item) === 'done').length;
  const cancelled = items.filter(item => workLifecycle(item) === 'cancelled').length;
  if (!total) return { total, completed, label: '暂无任务' };
  const finished = cancelled && completed + cancelled === total ? String(completed) : `${completed} / ${total}`;
  const label = `${finished} 项已完成` + (cancelled ? ` · ${cancelled} 项已取消` : '');
  return { total, completed, label };
}

export const workPriorities = { none: '无', low: '低', medium: '中', high: '高', urgent: '紧急' } as const;

export type WorkModelSelection = { model: string; provider?: string };

export function workTitleFromMessage(message: string) {
  return message.split(/\r?\n/, 1)[0].slice(0, 80).trimEnd();
}

export type WorkRecordStatus = 'active' | 'done' | 'cancelled';
export interface WorkRecordAudit { field: string; before: unknown; after: unknown; at: number; actor: 'user' | 'being' }
export interface WorkGoalMetric { name: string; unit: string; target: number }
export interface WorkGoalObservation {
  id: string; date: string; at: number; note: string; source: string; value?: number;
  metric?: WorkGoalMetric; corrects?: string;
}
export interface WorkProjectMaterial { id: string; title: string; source: string; at: number; authorizedProjectId?: string }
export interface WorkDecision {
  id: string; text: string; basis?: string; source?: string; revises?: string;
  at: number; actor: WorkRecordAudit['actor'];
}
export interface WorkDeadlineTime { time: string; timeZone: string }
export interface WorkGoalFields {
  title: string;
  outcome: string;
  acceptanceCriteria: string[];
  status: WorkRecordStatus;
}

export interface WorkChatSource { sceneId: string; seq: number }

export interface WorkGoal extends WorkGoalFields {
  chatSources?: WorkChatSource[];
  sourceSceneId?: string;
  id: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  history: (Omit<WorkGoalFields, 'status'> & { version: number; at: number })[];
  assignee?: WorkResponsibility;
  dueDate?: string;
  archived?: boolean;
  requiresAchievementBasis?: boolean;
  metric?: WorkGoalMetric;
  observations?: WorkGoalObservation[];
  recordHistory?: WorkRecordAudit[];
}

export function latestGoalObservations(goal: WorkGoal) {
  const observations = goal.observations || [];
  const corrected = new Set(observations.flatMap(row => row.corrects || []));
  return observations.map((row, index) => ({ row, index })).filter(({ row }) => !corrected.has(row.id))
    .sort((a, b) => b.row.date.localeCompare(a.row.date) || b.index - a.index).map(({ row }) => row);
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
export type WorkFileDiff = { lines: string[]; added: number; removed: number } | { message: string };
export interface WorkRecentArtifact {
  file: Pick<WorkDeliveryFile, 'path' | 'name'>;
  resultId: string;
  taskId: string;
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
}

export interface WorkItemFields extends WorkPlanFields {
  phaseId?: string;
  isolated?: boolean;
  title: string;
  description: string;
  projectId: string;
  executor: string;
  modelSelection?: WorkModelSelection | null;
  stage: WorkStage;
  priority: keyof typeof workPriorities;
  labels: string[];
  planDate?: string;
  dueDate: string;
  dueTime?: WorkDeadlineTime | null;
  parentId: string;
}

export interface WorkAssignee {
  townId: string;
  display?: string;
}

export type WorkResponsibility = WorkAssignee | { role: 'self' | 'being' };
export const workEditableFields = {
  title: '标题', description: '说明', acceptanceCriteria: '完成条件',
  assignee: '负责人', priority: '优先级', planDate: '计划日', dueDate: '截止日', dueTime: '截止时刻', labels: '标签',
} as const;
export type WorkEditableField = keyof typeof workEditableFields;
export interface WorkPropertyChange {
  field: WorkEditableField;
  before: WorkItem[WorkEditableField] | null;
  after: WorkItem[WorkEditableField] | null;
  actor: 'user' | 'being';
  at: number;
  sceneId?: string;
  source?: WorkChatSource;
}

export interface WorkItem extends WorkItemFields {
  lifecycle?: WorkLifecycle;
  archived?: boolean;
  labelIds?: string[];
  executionFact?: 'running' | 'review' | 'blocked' | 'cancelled' | 'accepted';
  taskHistory?: { field: 'lifecycle' | 'phase' | 'archived'; before: string; after: string; actor: 'user' | 'being'; at: number }[];
  workspace?: { directory: string; branch: string };
  workspaceProjectId?: string;
  runEnvironments?: Record<string, WorkRunEnvironment>;
  goalIds?: string[];
  referenceProjectIds?: string[];
  recordHistory?: WorkRecordAudit[];
  sourceSceneId?: string;
  materials?: WorkProjectMaterial[];
  decisions?: WorkDecision[];
  selfStartedAt?: number;
  chatSources?: WorkChatSource[];
  numericValues?: Record<string, number>;
  completionJudgement?: { version: number; basis: string; exception?: string };
  id: string;
  createdAt: number;
  updatedAt: number;
  runIds: string[];
  artifacts: string[];
  notes: { text: string; at: number }[];
  assignee?: WorkResponsibility;
  propertyHistory?: WorkPropertyChange[];
  stageHistory?: { from: WorkStage; to: WorkStage; at: number }[];
  planHistory?: WorkPlanVersion[];
  runPlans?: Record<string, number>;
  runGoals?: Record<string, WorkGoalRevision>;
  executions?: WorkExecutionVersion[];
  acceptedResultId?: string;
  acceptedDeliveryVersion?: number;
  dispatch?: { id: string; sceneId: string; before: string; expiresAt: number; queued?: boolean; error?: string };
  launches?: WorkLaunch[];
  activeRun?: { taskId: string; submittedAt?: number };
  handoff?: WorkRule & { kind: 'review'; callback?: { resultId: string; delivered: boolean; retryAt?: number; error?: string } };
  projectHandoffDisabled?: boolean;
  workflow?: { workerTaskId: string; sceneId: string; reviewTaskId?: string; reviewError?: string;
    callback?: { delivered: boolean; error?: string; retryAt?: number } };
  wakeup?: WorkRule & WorkWakeupTrigger;
}

export interface WorkAttentionEntry {
  id: string;
  title: string;
  stage: 'review' | 'blocked';
  projectId: string;
  project?: string;
  sourceSceneId?: string;
  reason?: string;
  latestResultId?: string;
}

export function workAttentionItems(items: WorkItem[], blockers: readonly { itemId?: string }[] = []) {
  const blocked = new Set(blockers.map(row => row.itemId));
  return items.flatMap(item => {
    if (item.archived || workLifecycle(item) !== 'open') return [];
    const stage = blocked.has(item.id) || item.executionFact === 'blocked' ? 'blocked' as const
      : item.executionFact === 'review' ? 'review' as const : undefined;
    return stage ? [{ ...item, stage }] : [];
  })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function workDependencyWait(item: WorkItem, items: WorkItem[]): string | undefined {
  const rule = item.wakeup;
  if (rule?.kind === 'task_done') {
    const before = items.find(row => row.id === rule.itemId && row.projectId === item.projectId);
    if (!before) return '前置任务已移除，请调整执行依赖。';
    if (workLifecycle(before) !== 'done') return '等待「' + before.title + '」验收完成。';
  }
  if (rule?.kind === 'children_done') {
    const children = workRuleChildren(item, items);
    if (!children.length || rule.childIds && children.length !== rule.childIds.length || children.some(row => workLifecycle(row) !== 'done'))
      return '等待原约定的子任务全部验收完成。';
  }
}

export interface WorkLaunch {
  id: string;
  sceneId: string;
  status: 'starting' | 'started' | 'failed' | 'unconfirmed';
  taskId?: string;
  error?: string;
  recovery?: { key: string; executor: string; submittedAt: number; planVersion: number; goalRevision?: WorkGoalRevision; promptHash: string; nativeId?: string; portalAdmission?: string; deferCallback?: boolean; workflowReview?: WorkRuleInput; workflowHandoff?: boolean; environment?: WorkRunEnvironment };
}

export interface WorkProjectOutcome { itemId: string; taskId: string; resultId: string; deliveryVersion?: number; title: string }

export interface WorkRunEnvironment {
  projectId: string; directory: string; registeredDirectory: string;
  branch?: string; sharedRules?: string; rules?: WorkProjectRules; materialVersions?: { id: string; at: number; title: string }[];
}
export type WorkWakeupTrigger = { kind: 'children_done'; childIds?: string[] } | { kind: 'task_done'; itemId: string } | { kind: 'at'; at: number };
export function workProjectGoals(project?: { goalId?: string; goalIds?: string[] }) {
  return project?.goalIds ?? (project?.goalId ? [project.goalId] : []);
}
export function workRuleChildren(item: WorkItem, items: WorkItem[]) {
  const ids = item.wakeup?.kind === 'children_done' ? item.wakeup.childIds : undefined;
  return ids ? ids.flatMap(id => items.find(row => row.id === id) || []) : items.filter(row => row.parentId === item.id);
}
export type WorkRuleInput = { executor: string; instruction: string };
export function workTaskOwner(task: WorkItem, rules?: WorkProjectRules) {
  const review = task.executionFact === 'review' || (task.executionFact === 'running' && !!task.activeRun && task.activeRun.taskId === task.handoff?.runId);
  const executor = review ? task.handoff?.executor || (!task.projectHandoffDisabled ? rules?.handoff?.executor : undefined)
    : task.executor || task.wakeup?.executor || rules?.executor;
  return { review, executor };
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

export async function workFailureReason(response: Response): Promise<string> {
  const text = await response.text();
  if (response.headers.get('content-type')?.includes('json') && text) {
    try {
      const data = JSON.parse(text);
      const reason = data?.error?.message || data?.message || data?.error;
      if (typeof reason === 'string' && reason.trim()) return reason.trim().slice(0, 1600);
    } catch { /* The executor may return plain text with a JSON content type. */ }
  }
  return text.trim().slice(0, 1600) || `执行器请求失败（HTTP ${response.status}）`;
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
  delivery?: { error: string; retryAt?: number };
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
