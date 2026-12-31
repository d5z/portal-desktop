import { t } from '../locales/work';
import { requestSizeDetails } from './request-size';
import { localizedLabels, listSeparator } from '../i18n';
import type { WorkModelGroup } from './types';

export const workStages = localizedLabels({
  backlog: () => t('backlog'),
  todo: () => t('toDo'),
  in_progress: () => t('inProgress'),
  delivery_failed: () => t('archiveFailed'),
  review: () => t('inReview'),
  blocked: () => t('blocked'),
  done: () => t('completed'),
  cancelled: () => t('cancelled'),
});
export type WorkStage = keyof typeof workStages;
export const workQueueNotice = () => t('queueNotice');

export function workStatusSummary(item: WorkItem, items: WorkItem[]) {
  const signal = workItemSignal(item, items);
  const accepted =
    item.stage === 'done' &&
    (item.acceptedDeliveryVersion ?? workAcceptedDelivery(item)?.deliveryVersion);
  const version = accepted || workLatestDelivery(item)?.deliveryVersion;
  return [
    t('taskTitle', { title: item.title }),
    t('currentStatusValue', { value: signal?.label || workStages[item.stage] }),
    version && t(accepted ? 'acceptedDelivery' : 'latestDelivery', { version }),
  ]
    .filter(Boolean)
    .join('\n');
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
  const completed = items.filter((item) => item.stage === 'done').length;
  const cancelled = items.filter((item) => item.stage === 'cancelled').length;
  const denominator = total - cancelled;
  const label =
    [
      denominator ? t('completionCount', { completed, denominator }) : '',
      cancelled ? t('cancelledCount', { cancelled }) : '',
    ]
      .filter(Boolean)
      .join(' · ') || t('noTasksYet');
  return { total, completed, cancelled, remaining: denominator - completed, denominator, label };
}

export const workPriorities = localizedLabels({
  none: () => t('none'),
  low: () => t('low'),
  medium: () => t('medium'),
  high: () => t('high'),
  urgent: () => t('urgent'),
});

export type WorkModelSelection = { model: string; provider?: string };

/** A gateway model can be saved under its profile ID or the live gateway ID. */
export function workModelGroup(groups: readonly WorkModelGroup[], selection: WorkModelSelection) {
  return groups.find((group) =>
    group.models.some(
      (entry) =>
        entry.id === selection.model &&
        (group.id === (selection.provider ?? '') ||
          (selection.provider && entry.savedProvider === selection.provider)),
    ),
  );
}

export function workTitleFromMessage(message: string) {
  return message.split(/\r?\n/, 1)[0].slice(0, 80).trimEnd();
}

export interface WorkGoalFields {
  title: string;
  outcome: string;
  acceptanceCriteria: string[];
  status: 'active' | 'done';
}

export const newWorkGoalFields: WorkGoalFields = {
  title: '',
  outcome: '',
  acceptanceCriteria: [],
  status: 'active',
};

export interface WorkChatSource {
  sceneId: string;
  seq: number;
}

export interface WorkCallbackReceipt {
  delivered: boolean;
  error?: string;
  retryAt?: number;
}

export interface WorkRunCheck {
  kind: 'input' | 'approval' | 'child' | 'silent' | 'offline';
  since: number;
  turnId?: string;
  requestId?: string;
  childIds?: string[];
  callback?: WorkCallbackReceipt;
}

/** A turn that ended by asking for input. Its answers continue the original session together. */
export interface WorkInputQuestion {
  prompt: string;
  options: string[];
  descriptions?: string[];
  multiSelect?: boolean;
}

export interface WorkInputRequest {
  id: string;
  questions: WorkInputQuestion[];
  /** Task and project goal versions at read time. Standalone sessions have no plan. */
  planVersion?: string;
}

export interface WorkQuestion {
  id: string;
  prompt: string;
  options: string[];
  status: 'open' | 'deferred' | 'answered';
  answer?: string;
  resume?: {
    sceneId: string;
    taskId: string;
    submittedAt?: number;
    callback?: WorkCallbackReceipt;
    resumedTaskId?: string;
    native?: {
      turnId: string;
      requestId: string;
      questionId: string;
      optionsOnly?: true;
      descriptions?: string[];
      expired?: true;
    };
  };
}

export const workVerdicts = localizedLabels({
  pass: () => t('pass'),
  fail: () => t('return'),
  unverified: () => t('unverified'),
});
export interface WorkCriterionReview {
  index: number;
  verdict: keyof typeof workVerdicts;
  evidence: string;
}

export interface WorkGoal extends WorkGoalFields {
  sourceSceneId?: string;
  chatSource?: WorkChatSource;
  chatUpdates?: WorkChatSource[];
  id: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  history: (Omit<WorkGoalFields, 'status'> & { version: number; at: number })[];
}

export interface WorkGoalRevision {
  goalId: string;
  version: number;
}
export function workGoalRevision(goal?: WorkGoal): WorkGoalRevision | undefined {
  return goal && { goalId: goal.id, version: goal.version };
}

export interface WorkPlanFields {
  role?: string;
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

export interface WorkDirectory {
  directory: string;
  source: 'portal' | 'custom' | 'project' | 'worktree' | 'managed';
}

export const worktreeFolderName = '.being-worktrees';

// A project assigned after the first run only groups the task. Reuse its directory.
export function workDirectoryMode(
  fields: Pick<WorkItemFields, 'isolated' | 'useWorkDirectory'>,
  project?: string,
  previous?: WorkDirectory,
) {
  if (fields.isolated) return 'isolated';
  if (fields.useWorkDirectory || !project || (previous && previous.source !== 'project'))
    return 'managed';
  return 'shared';
}

export interface WorkDeliveryFile {
  /** Read-only preview reference derived from a result and its original file order. */
  snapshotUrl?: string;
  source: string;
  path: string;
  name: string;
  sha256: string;
  bytes: number;
}
export type WorkFileReference = Pick<WorkDeliveryFile, 'path' | 'name' | 'snapshotUrl'> & {
  source?: string;
};

export interface WorkTaskDelivery {
  summary: string;
  files: WorkFileReference[];
  artifacts: string[];
  acceptance?: {
    accepted: boolean;
    deliveryVersion?: number;
    checks: { criterion: string; review?: WorkCriterionReview }[];
  };
}
export type WorkFileDiff =
  { lines: string[]; added: number; removed: number } | { message: string };
export interface WorkRecentArtifact {
  file: WorkFileReference;
  resultId: string;
  taskId: string;
  workItemId?: string;
  title: string;
  at: number;
  deliveryVersion?: number;
}
export interface WorkExecutionVersion {
  deliveryDirectory?: string;
  deliveryError?: string;
  /** Native sessions can report an earlier turn after its successor. */
  submittedAt?: number;
  runPolicy?: import('./executor').WorkRunPolicy;
  resultId: string;
  /** Adding a file revises the delivery without running its executor again. */
  supplementOf?: string;
  taskId: string;
  executor: string;
  at: number;
  status: WorkResult['status'];
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  needsInput?: true;
  progressOnly?: true;
  noOutput?: true;
  deliveryVersion?: number;
  files?: WorkDeliveryFile[];
  reviews?: WorkCriterionReview[];
}

export type WorkOrderGroup = {
  field: 'projectId' | 'stage' | 'priority' | 'dueDate';
  value: string;
};

export interface WorkItemFields extends WorkPlanFields {
  /** Omitted on existing tasks. Only an explicit false disables completion notifications. */
  notifyBeing?: boolean;
  isolated?: boolean;
  useWorkDirectory?: boolean;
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
  items: readonly T[],
  goalId: string,
  projects: readonly { id: string; goalId?: string }[],
) {
  const linked = new Set(
    projects.filter((project) => project.goalId === goalId).map((project) => project.id),
  );
  return items.filter((item) => linked.has(item.projectId) || item.goalIds?.includes(goalId));
}

export function workProjectProgress(
  items: readonly Pick<WorkItem, 'projectId' | 'parentId' | 'stage'>[],
  projectId: string,
) {
  return workCompletion(items.filter((item) => item.projectId === projectId && !item.parentId));
}

export function workSubtaskProgress(
  items: readonly Pick<WorkItem, 'parentId' | 'stage'>[],
  parentId: string,
) {
  return workCompletion(items.filter((item) => item.parentId === parentId));
}

export function workGoalProgressTasks<
  T extends Pick<WorkItem, 'id' | 'projectId' | 'goalIds' | 'parentId'>,
>(items: readonly T[], goalId: string, projects: readonly { id: string; goalId?: string }[]) {
  const candidates = workGoalTasks(items, goalId, projects).filter(
    (item) => !item.parentId || item.goalIds?.includes(goalId),
  );
  const contributions = new Map(candidates.map((item) => [item.id, item]));
  const parents = new Map(items.map((item) => [item.id, item.parentId]));
  return [...contributions.values()].filter((item) => {
    for (let parentId = item.parentId; parentId; parentId = parents.get(parentId) || '') {
      if (contributions.has(parentId)) return false;
    }
    return true;
  });
}

export function workGoalProgress(
  items: readonly Pick<WorkItem, 'id' | 'projectId' | 'goalIds' | 'parentId' | 'stage'>[],
  goalId: string,
  projects: readonly { id: string; goalId?: string }[],
) {
  return workCompletion(workGoalProgressTasks(items, goalId, projects));
}

export interface WorkAssignee {
  townId: string;
  display?: string;
}

export interface WorkItem extends WorkItemFields {
  /** Last admitted directory, retained across executor catalog cleanup. */
  executionDirectory?: WorkDirectory;
  /** Managed output root. Each submission owns a separate folder under it. */
  deliveryDirectory?: string;
  runDeliveryDirectories?: Record<string, string>;
  /** Snapshot of the most recently finished run, independent of result pagination. */
  latestCallback?: WorkResult['portalCallback'];
  /** Snapshot only. The main process checks the ledger again on every stage change. */
  stageLocked?: boolean;
  /** Derived from the open blocker when reading a snapshot. */
  reason?: string;
  inputRequest?: WorkInputRequest;
  workspace?: { directory: string; branch: string };
  sourceSceneId?: string;
  chatSource?: WorkChatSource;
  chatUpdates?: WorkChatSource[];
  id: string;
  createdAt: number;
  updatedAt: number;
  runIds: string[];
  artifacts: string[];
  notes: { text: string; at: number }[];
  questions?: WorkQuestion[];
  assignee?: WorkAssignee;
  stageHistory?: { from: WorkStage; to: WorkStage; at: number; usedEarlierInputs?: boolean }[];
  planHistory?: WorkPlanVersion[];
  runPlans?: Record<string, number>;
  runGoals?: Record<string, WorkGoalRevision>;
  /** Internal follow-ups have their own task IDs within the original execution session. */
  runRoots?: Record<string, string>;
  executions?: WorkExecutionVersion[];
  acceptedResultId?: string;
  acceptedPlanVersion?: number;
  acceptedDeliveryVersion?: number;
  dispatch?: {
    id: string;
    sceneId: string;
    before: string;
    expiresAt: number;
    queued?: boolean;
    error?: string;
  };
  launches?: WorkLaunch[];
  runGroups?: WorkRunGroup[];
  activeRun?: {
    taskId: string;
    deliveryDirectory?: string;
    submittedAt?: number;
    check?: WorkRunCheck;
    idleSince?: number;
  };
  handoff?: WorkRule & {
    kind: 'review';
    requireHumanAcceptance?: boolean;
    callback?: WorkCallbackReceipt & {
      resultId: string;
      deliveredAt?: number;
      startedAt?: number;
      followUp?: {
        planVersion: number;
        dueAt: number;
        closedAt?: number;
        receipt?: WorkCallbackReceipt & { deliveredAt?: number };
      };
    };
  };
  projectHandoffDisabled?: boolean;
  workflow?: {
    workerTaskId: string;
    sceneId: string;
    reviewTaskId?: string;
    reviewError?: string;
    callback?: WorkCallbackReceipt;
  };
  dependsOn?: string[];
  wakeup?: WorkRule & WorkWakeupTrigger;
}

export function workRunOwner(items: readonly WorkItem[], taskId: string) {
  return (
    items.find((item) => item.activeRun?.taskId === taskId) ??
    items.find((item) => item.runIds.includes(taskId) || item.runRoots?.[taskId])
  );
}

export interface WorkAttentionEntry {
  inputRequest?: WorkInputRequest;
  check?: { reason: string; prerequisiteId?: string };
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
  reviewing?: boolean;
}

export function workRunRoot(item: Pick<WorkItem, 'runRoots'>, taskId?: string) {
  return taskId && (item.runRoots?.[taskId] || taskId);
}

/** A launch keeps its dispatch room for retries. Follow-ups belong to the actual session. */
export function workRunScene(
  item: WorkItem,
  taskId = item.activeRun?.taskId || item.runIds.at(-1),
) {
  const root = workRunRoot(item, taskId);
  const launch = root
    ? item.launches?.findLast((entry) => entry.taskId === root)
    : item.launches?.at(-1);
  return launch?.recovery?.sourceSceneId || launch?.sceneId || item.sourceSceneId;
}

export function workAwaitingContinuation(
  run?: Pick<WorkExecutionVersion, 'needsInput' | 'progressOnly' | 'noOutput'>,
) {
  return !!(run?.needsInput || run?.progressOnly || run?.noOutput);
}

/** Supplements revise a delivery without running the worker or reviewer again. */
export function workRunExecution(
  item: Pick<WorkItem, 'executions'>,
  taskId: string | undefined,
  latestTurnId?: string,
) {
  return item.executions?.findLast(
    (run) => !run.supplementOf && (run.taskId === taskId || run.taskId === latestTurnId),
  );
}

/** Review reports, progress and requests for input are separate from delivery versions. */
export function workLatestDelivery(item: Pick<WorkItem, 'executions'> | undefined) {
  return item?.executions?.findLast((run) => run.deliveryVersion);
}

// Reopening a task retains its acceptance history, but requires a new decision.
export function workAcceptedDelivery(item: WorkItem | undefined) {
  if (item?.stage !== 'done') return;
  if (item.acceptedResultId)
    return item.executions?.find((run) => run.resultId === item.acceptedResultId);
  if (item.acceptedDeliveryVersion)
    return item.executions?.find((run) => run.deliveryVersion === item.acceptedDeliveryVersion);
}

export function workReviewExecution(item: WorkItem | undefined) {
  const accepted = workAcceptedDelivery(item);
  if (accepted) return accepted;
  const latest = item?.executions?.at(-1);
  if (latest?.deliveryError) return latest;
  // A report or a request for input leaves the previous delivery intact.
  if (workAwaitingContinuation(latest)) return workLatestDelivery(item);
  if (latest?.status === 'done' && !latest.deliveryVersion)
    return workLatestDelivery(item) ?? latest;
  return latest;
}

type ReviewState = Pick<
  WorkItem,
  | 'stage'
  | 'handoff'
  | 'wakeup'
  | 'executions'
  | 'runRoots'
  | 'launches'
  | 'activeRun'
  | 'planHistory'
  | 'acceptedResultId'
  | 'acceptedDeliveryVersion'
>;

function currentReview(item: ReviewState, items?: WorkItem[]) {
  const rule = item.handoff;
  if (!rule || rule.status === 'failed') return false;
  if (item.stage === 'in_progress') return !!item.activeRun && rule.runId === item.activeRun.taskId;
  if (item.stage !== 'review') return false;
  const delivery = workLatestDelivery(item);
  if (
    !delivery ||
    delivery.reviews?.some((check) => check.verdict !== 'pass') ||
    (delivery.planVersion ?? 1) !== (item.planHistory?.at(-1)?.version ?? 1) ||
    (rule.executor === 'being' &&
      items &&
      workInputs(item, delivery.taskId, items).some((input) => input.changed))
  )
    return false;
  if (rule.status === 'armed' || rule.status === 'starting') return true;
  // Reopening an accepted delivery does not send its callback a second time.
  if (
    item.acceptedResultId === delivery.resultId ||
    item.acceptedDeliveryVersion === delivery.deliveryVersion
  )
    return false;
  return (
    rule.executor === 'being' &&
    !!rule.callback?.delivered &&
    rule.callback.resultId === delivery.resultId &&
    !rule.callback.followUp?.closedAt &&
    (!rule.callback.followUp || rule.callback.followUp.planVersion === (delivery.planVersion ?? 1))
  );
}

export function workReviewFollowUpAt(item: ReviewState) {
  const dueAt = item.handoff?.callback?.followUp?.dueAt;
  const timer = item.wakeup;
  return dueAt && timer?.kind === 'at' && timer.status === 'armed'
    ? Math.max(dueAt, timer.at)
    : dueAt;
}

export function beingReviewState(item: ReviewState, items?: WorkItem[]) {
  const rule = item.handoff;
  if (rule?.executor !== 'being' || !currentReview(item, items)) return;
  const receipt = rule.callback;
  if (!receipt?.delivered || receipt.resultId !== workLatestDelivery(item)?.resultId)
    return 'pending' as const;
  if (!receipt.startedAt) return 'sent' as const;
  const dueAt = workReviewFollowUpAt(item);
  return dueAt && dueAt <= Date.now() ? ('due' as const) : ('started' as const);
}

export function workReviewing(item: ReviewState, items?: WorkItem[]) {
  if (item.handoff?.executor !== 'being') return currentReview(item, items);
  const state = beingReviewState(item, items);
  return !!state && state !== 'due';
}

export function workNeedsAttention(
  item: ReviewState &
    Pick<WorkItem, 'questions' | 'reason'> &
    Pick<WorkAttentionEntry, 'reviewing' | 'check'>,
  includeDeferred = false,
  items?: WorkItem[],
) {
  if (item.stage === 'done' || item.stage === 'cancelled' || workQueuedLaunch(item)) return false;
  return (
    (item.stage === 'review' && !(item.reviewing ?? workReviewing(item, items))) ||
    item.stage === 'delivery_failed' ||
    item.stage === 'blocked' ||
    item.reason !== undefined ||
    !!item.check ||
    !!item.questions?.some(
      (q) =>
        q.status === 'open' ||
        (includeDeferred && q.status === 'deferred' && !q.resume?.native?.expired),
    )
  );
}

export function workDispatchStatus(item: Pick<WorkItem, 'launches' | 'dispatch'>) {
  const latest = item.launches?.at(-1);
  if (latest?.fallback?.reason) return 'starting' as const;
  const launch = latest?.status;
  if (launch === 'queued' || launch === 'starting' || launch === 'unconfirmed') return launch;
  if (item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now())
    return 'pending' as const;
  return launch === 'failed' ? launch : undefined;
}

export function workTaskSignal(
  stage: WorkStage,
  dispatch: ReturnType<typeof workDispatchStatus>,
  reviewing: boolean,
  question?: string,
  reason?: string,
  waiting?: string,
  beingReview?: ReturnType<typeof beingReviewState>,
  progressOnly?: boolean,
  runCheck?: { kind?: WorkRunCheck['kind']; reason: string },
  deliveryError?: string,
) {
  if (stage === 'done' || stage === 'cancelled') return;
  if (dispatch === 'queued' && !waiting)
    return { kind: 'queued', label: t('queued'), detail: workQueueNotice() } as const;
  if (question) return { kind: 'question', label: t('awaitingReply'), detail: question } as const;
  if (stage === 'in_progress' && runCheck)
    return {
      kind: 'waiting',
      label: workRunCheckLabel(runCheck.kind),
      detail: runCheck.reason,
    } as const;
  if (dispatch === 'unconfirmed')
    return {
      kind: 'check',
      label: t('checkDispatch'),
      detail: reason || t('checkOriginalReceipt'),
    } as const;
  if (dispatch === 'starting' || dispatch === 'pending')
    return {
      kind: 'starting',
      label: dispatch === 'starting' ? t('starting') : t('scheduling'),
      detail: undefined,
    } as const;
  if (stage === 'blocked' && progressOnly && !dispatch)
    return { kind: 'waiting', label: t('awaitingContinuation'), detail: reason } as const;
  if (stage === 'delivery_failed')
    return { kind: 'delivery_failed', label: t('archiveFailed'), detail: deliveryError } as const;
  if (stage === 'blocked' || reason || dispatch === 'failed')
    return {
      kind: 'blocked',
      label: dispatch === 'failed' ? t('runFailed') : t('blocked'),
      detail: reason,
    } as const;
  if (reviewing)
    return {
      kind: 'reviewing',
      label:
        beingReview === 'sent'
          ? t('awaitingBeingReview')
          : beingReview === 'pending'
            ? t('sendingBeingReview')
            : t('automaticReviewInProgress'),
      detail: undefined,
    } as const;
  if (stage === 'review')
    return { kind: 'review', label: t('inReview'), detail: undefined } as const;
  if (waiting)
    return { kind: 'waiting', label: t('waitingOnDependencies'), detail: waiting } as const;
}

export function workItemSignal(item: WorkItem, items: WorkItem[], attention?: WorkAttentionEntry) {
  return workTaskSignal(
    item.stage,
    workDispatchStatus(item),
    workReviewing(item, items),
    (item.inputRequest ?? attention?.inputRequest)?.questions[0]?.prompt ||
      (item.questions ?? attention?.questions)?.find((question) => question.status === 'open')
        ?.prompt,
    item.reason ?? attention?.reason,
    workPendingDependency(item, items),
    beingReviewState(item, items),
    item.executions?.at(-1)?.progressOnly,
    item.activeRun?.check && {
      kind: item.activeRun.check.kind,
      reason: workRunCheckReason(item.activeRun.check),
    },
    item.executions?.at(-1)?.deliveryError ?? attention?.check?.reason,
  );
}

export function workRunCheckLabel(kind?: WorkRunCheck['kind']) {
  return t(kind === 'approval' ? 'awaitingToolApproval' : 'runNeedsCheck');
}

export function workRunCheckReason(check: WorkRunCheck) {
  switch (check.kind) {
    case 'approval':
      return t('runWaitingApproval');
    case 'input':
      return t('runWaitingInput');
    case 'child':
      return t('runWaitingChild');
    case 'silent':
      return t('runQuiet');
    case 'offline':
      return t('runTurnMissing');
  }
}

// A preview only. Actual dispatch still checks capacity, blockers and the saved rule.
export function workAcceptanceEffects(items: WorkItem[]) {
  const effects = new Map<string, WorkItem[]>();
  for (const item of items) {
    const rule = item.wakeup;
    if (
      rule?.status !== 'armed' ||
      (rule.kind === 'at' && rule.at > Date.now()) ||
      (item.stage !== 'todo' && item.stage !== 'blocked') ||
      workRunQuestions(item).length
    )
      continue;
    const inputs = workPrerequisites(item, items);
    const waiting = inputs.filter((row) => row.stage !== 'done');
    if (
      waiting.length !== 1 ||
      waiting[0].stage !== 'review' ||
      workDependencyIds(item).some((id) => !inputs.some((row) => row.id === id)) ||
      (rule.kind === 'children_done' && !inputs.some((row) => row.parentId === item.id))
    )
      continue;
    const id = waiting[0].id;
    const tasks = effects.get(id);
    if (tasks) tasks.push(item);
    else effects.set(id, [item]);
  }
  return effects;
}

export function workAcceptanceNotice(id: string, items: WorkItem[]) {
  const next = workAcceptanceEffects(items).get(id);
  return next && t('afterAcceptance', { titles: next.map((row) => row.title).join(listSeparator) });
}

export function workAttentionCheck(item: WorkItem, items: WorkItem[]): WorkAttentionEntry['check'] {
  if (item.stage === 'done' || item.stage === 'cancelled') return;
  if (item.stage === 'delivery_failed')
    return { reason: item.executions?.at(-1)?.deliveryError || t('archiveFailed') };
  if (workDispatchStatus(item) === 'unconfirmed') return { reason: t('checkOriginalReceipt') };
  const check = item.activeRun?.check;
  if (check && item.stage === 'in_progress') {
    if (
      check.kind === 'input' &&
      item.questions?.some(
        (q) => q.resume?.native && !q.resume.native.expired && q.status !== 'answered',
      )
    )
      return;
    return { reason: workRunCheckReason(check) };
  }
  if (!item.runIds.length) {
    const cancelled = workPrerequisites(item, items).find((row) => row.stage === 'cancelled');
    if (cancelled)
      return {
        reason: t('dependencyCancelled', { title: cancelled.title }),
        prerequisiteId: cancelled.id,
      };
  }
}

export function workAttentionItems(items: (WorkItem & Pick<WorkAttentionEntry, 'check'>)[]) {
  const effects = workAcceptanceEffects(items);
  const priority = (item: WorkItem) =>
    item.questions?.some((q) => q.status === 'open')
      ? Infinity
      : (effects.get(item.id)?.length ?? 0);
  return items
    .map((item) => ({ ...item, check: item.check ?? workAttentionCheck(item, items) }))
    .filter((item) => workNeedsAttention(item, true, items))
    .sort((a, b) => priority(b) - priority(a) || b.updatedAt - a.updatedAt);
}

// Older single-task rules carry their dependency on the wakeup itself.
export function workDependencyIds(item: WorkItem): string[] {
  return item.wakeup?.kind === 'task_done' ? [item.wakeup.itemId] : (item.dependsOn ?? []);
}

export function workPrerequisites(item: WorkItem, items: WorkItem[]) {
  const ids = workDependencyIds(item);
  const children = item.wakeup?.kind === 'children_done';
  if (!ids.length && !children) return [];
  return items.filter(
    (row) =>
      row.projectId === item.projectId &&
      (ids.includes(row.id) || (children && row.parentId === item.id)),
  );
}

export function workDependencyWait(item: WorkItem, items: WorkItem[]): string | undefined {
  const ids = workDependencyIds(item);
  const rows = workPrerequisites(item, items);
  if (ids.some((id) => !rows.some((row) => row.id === id))) return t('dependencyRemoved');
  const cancelled = rows.find((row) => row.stage === 'cancelled');
  if (cancelled) return t('dependencyCancelled', { title: cancelled.title });
  const pending = rows.filter((row) => row.stage !== 'done' && ids.includes(row.id));
  if (pending.length)
    return t('waitingForApproval', {
      value: pending.map((row) => t('dependencyTitle', { title: row.title })).join(listSeparator),
    });
  if (
    item.wakeup?.kind === 'children_done' &&
    (!rows.some((row) => row.parentId === item.id) || rows.some((row) => row.stage !== 'done'))
  )
    return t('waitingOnSubtasks');
}

/** A dependency gates the first launch, not follow-ups on an existing run. */
export function workPendingDependency(item: WorkItem, items: WorkItem[]) {
  if (item.runIds.length || item.stage === 'done' || item.stage === 'cancelled') return;
  return workDependencyWait(item, items);
}

export function hasWorkChoices(questions: WorkInputQuestion[]) {
  return questions.length > 0 && questions.every((row) => row.options.length > 0);
}

/** A live native field can be answered separately. A finished turn needs all fields. */
export function canDelegateWorkChoice(request: WorkQuestion | WorkInputRequest) {
  if ('questions' in request) return hasWorkChoices(request.questions);
  const resume = request.resume;
  return (
    request.status === 'open' &&
    !!resume?.native &&
    !resume.native.expired &&
    !resume.resumedTaskId &&
    request.options.length > 0
  );
}

export function workQuestionMatchesRun(
  item: WorkItem,
  resume: NonNullable<WorkQuestion['resume']>,
) {
  return (
    !resume.resumedTaskId &&
    !resume.native?.expired &&
    (item.activeRun?.taskId || item.runIds.at(-1)) === resume.taskId &&
    item.activeRun?.submittedAt === resume.submittedAt
  );
}

export function workRunQuestions(item: WorkItem) {
  return (
    item.questions?.filter(
      (question) => question.resume && workQuestionMatchesRun(item, question.resume),
    ) ?? []
  );
}

export function workBlockingQuestion(item: WorkItem) {
  return workRunQuestions(item).find((question) => question.status !== 'answered');
}

export interface WorkInputVersion {
  itemId: string;
  title: string;
  resultId: string;
  deliveryVersion: number;
  planVersion?: number;
}

export function workInputs(
  item: Pick<WorkItem, 'runRoots' | 'launches'>,
  taskId: string | undefined,
  items: WorkItem[],
) {
  const root = workRunRoot(item, taskId);
  if (!root) return [];
  const inputs = item.launches?.findLast((row) => row.taskId === root)?.recovery?.inputs;
  return (inputs ?? []).map((input) => ({ ...input, changed: workInputChanged(input, items) }));
}

export function workInputChanged(input: WorkInputVersion, items: WorkItem[]) {
  const upstream = items.find((row) => row.id === input.itemId);
  const accepted = workAcceptedDelivery(upstream);
  return (
    accepted?.resultId !== input.resultId ||
    accepted?.deliveryVersion !== input.deliveryVersion ||
    (upstream?.acceptedPlanVersion ?? accepted?.planVersion) !== input.planVersion
  );
}

/** Bind an explicit decision to both the inputs used and the upstream versions shown. */
export function workInputConfirmation(
  item: WorkItem,
  taskId: string | undefined,
  items: WorkItem[],
) {
  const changed = workInputs(item, taskId, items).filter((input) => input.changed);
  if (!changed.length) return;
  return JSON.stringify(
    changed.map((input) => {
      const upstream = items.find((row) => row.id === input.itemId);
      return [
        input.itemId,
        input.resultId,
        input.deliveryVersion,
        input.planVersion,
        upstream?.stage,
        upstream?.stageHistory?.length,
        upstream?.planHistory?.at(-1)?.version,
        workLatestDelivery(upstream)?.resultId,
        upstream?.acceptedResultId,
        upstream?.acceptedDeliveryVersion,
        upstream?.acceptedPlanVersion,
      ];
    }),
  );
}

// Only a recorded review of the same requirement provides evidence. Direct goal links
// without a matching execution revision still require confirmation for this goal.
export function workGoalEvidence(goal: WorkGoal, tasks: WorkItem[], items: WorkItem[]) {
  const checks = tasks.flatMap((item) => {
    const run = workAcceptedDelivery(item) ?? workLatestDelivery(item);
    if (!run?.reviews?.length || item.stage === 'cancelled') return [];
    const version = run.planVersion ?? 1;
    const plan = item.planHistory?.find((row) => row.version === version);
    const stale =
      (item.planHistory?.at(-1)?.version ?? 1) !== version ||
      (run.goalRevision?.goalId === goal.id && run.goalRevision.version !== goal.version) ||
      workInputs(item, run.taskId, items).some((input) => input.changed);
    const confirmed =
      item.stage === 'done' &&
      workAcceptedDelivery(item) === run &&
      run.goalRevision?.goalId === goal.id;
    return run.reviews.map((review) => ({
      criterion: plan?.acceptanceCriteria?.[review.index],
      itemId: item.id,
      resultId: run.resultId,
      deliveryVersion: run.deliveryVersion,
      verdict: review.verdict,
      index: review.index,
      status: stale
        ? ('stale' as const)
        : confirmed && review.verdict === 'pass'
          ? ('confirmed' as const)
          : ('pending' as const),
    }));
  });
  return goal.acceptanceCriteria.map((value) =>
    checks.filter((check) => check.criterion === value).map(({ criterion, ...match }) => match),
  );
}

interface WorkLaunchRecovery {
  deliveryDirectory?: string;
  checkCallback?: WorkCallbackReceipt;
  executionDirectory?: WorkDirectory;
  inputs?: WorkInputVersion[];
  key: string;
  executor: string;
  submittedAt: number;
  planVersion: number;
  goalRevision?: WorkGoalRevision;
  promptHash: string;
  nativeId?: string;
  portalAdmission?: string;
  sourceSceneId?: string;
  instruction?: string;
  deferCallback?: boolean;
  workflowReview?: WorkRuleInput;
  workflowHandoff?: boolean;
  automatic?: 'handoff' | 'wakeup';
}

export type WorkLaunch = {
  id: string;
  sceneId: string;
  taskId?: string;
  error?: string;
  sizeFailure?: 'submission';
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
  runs: {
    itemId: string;
    executor?: string;
    fallbackExecutor?: string;
    instruction?: string;
    error?: string;
  }[];
}

export interface WorkRunGroupView {
  request_id: string;
  work_id: string;
  work_url: string;
  status: 'running' | 'attention' | 'done';
  attention: boolean;
  next_step?: string;
  runs: {
    item_id: string;
    work_url: string;
    title?: string;
    executor?: string;
    /** Raw turn/launch status. A done turn can still require attention. */
    status: string;
    /** Dispatch root stays stable when a Pi follow-up starts another task. */
    run_id?: string;
    current_run_id?: string;
    expected_turn_id?: string;
    check_kind?: WorkRunCheck['kind'];
    result_id?: string;
    delivery_version?: number;
    progress_only?: true;
    needs_input?: true;
    no_output?: true;
    attention?: {
      kind:
        | 'answer_question'
        | 'answer_executor'
        | 'continue_run'
        | 'inspect_blocker'
        | 'check_delivery'
        | 'check_run';
      id?: string;
      reason?: string;
    };
    output?: string;
    error?: string;
    question?: { id: string; prompt?: string };
  }[];
}

export type WorkWakeupTrigger =
  | { kind: 'dependencies' }
  | { kind: 'children_done' }
  | { kind: 'task_done'; itemId: string }
  | { kind: 'at'; at: number };
export type WorkRuleInput = { executor: string; instruction: string };
export function workTaskOwner(task: WorkItem, rules?: WorkProjectRules) {
  const review =
    task.stage === 'review' ||
    (task.stage === 'in_progress' &&
      !!task.activeRun &&
      task.activeRun.taskId === task.handoff?.runId);
  const worker = task.executor || task.wakeup?.executor || rules?.executor;
  const executor = review
    ? task.handoff?.executor ||
      (!task.projectHandoffDisabled ? rules?.handoff?.executor : undefined)
    : worker;
  return { review, executor, worker };
}

export interface WorkProjectRules {
  executor: string;
  instruction?: string;
  handoff?: WorkRuleInput;
  portalCallback?: boolean;
}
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
    return directory
      .replaceAll('/', '\\')
      .replace(/^\\\\\?\\UNC\\/i, '\\\\')
      .replace(/^\\\\\?\\/, '')
      .replace(/\\+$/, '')
      .toLowerCase();
  }
  return directory.replace(/\/+$/, '') || '/';
}

export async function workFailure(
  response: Response,
): Promise<{ reason: string; capacity?: number; turnChanged?: true }> {
  const text = (await response.text()).trim();
  if (response.status === 413)
    return { reason: t('submissionTooLarge', { details: requestSizeDetails(text) }) };
  let reason = text;
  let detail;
  if (response.headers.get('content-type')?.includes('json') && text) {
    try {
      const data = JSON.parse(text);
      if (response.status === 409 && data?.code === 'work_turn_changed')
        return { reason: t('turnChanged'), turnChanged: true };
      detail = data?.structuredContent;
      const message = data?.isError
        ? data.content?.[0]?.text
        : data?.error?.message || data?.message || data?.error;
      if (typeof message === 'string' && message.trim()) reason = message.trim();
    } catch {
      /* The executor may return plain text with a JSON content type. */
    }
  }
  if (response.status === 409) {
    // Older Portal builds only supplied the tool's English error text.
    const capacity =
      detail === undefined
        ? Number(
            /^([1-9]\d*)\/\1 sub-agent tasks already running; retry after a running task completes$/.exec(
              reason,
            )?.[1],
          )
        : detail?.code === 'subagent_capacity_reached' && detail.capacity;
    if (Number.isSafeInteger(capacity) && capacity > 0)
      return { reason: t('subagentAtCapacity', { capacity }), capacity };
  }
  return {
    reason: reason.slice(0, 1600) || t('executorRequestFailed', { status: response.status }),
  };
}

export async function workFailureReason(response: Response) {
  return (await workFailure(response)).reason;
}

export interface WorkBlocker {
  sizeFailure?: 'submission' | WorkResult['sizeFailure'];
  inputRequest?: WorkInputRequest;
  /** Native sessions reuse a task ID. Pin the turn that raised this blocker. */
  inputTurnId?: string;
  id: string;
  title: string;
  executor: string;
  reason: string;
  sceneId: string;
  itemId?: string;
  taskId?: string;
  launchId?: string;
  checkOnly?: boolean;
  /** Connect an offline warning to the original pending turn, even after a new send. */
  checkSubmittedAt?: number;
  needsInput?: true;
  progressOnly?: true;
  rule?: 'handoff' | 'wakeup';
  instruction?: string;
}

/** Unstructured requests from older sessions remain available for manual follow-up. */
export function shouldPromptWorkBlocker(row: WorkBlocker) {
  return !row.progressOnly && (!row.needsInput || !!row.inputRequest);
}

// Rejected dispatches have no task or turn. A retry can reuse the launch ID.
export type WorkDispatchFailure = { itemId: string; launchId: string; blockerId: string };
export type WorkFailureTarget = { taskId: string; resultId: string } | WorkDispatchFailure;

export interface WorkResult {
  sizeFailure?: 'model' | 'afterRead';
  /** Retry only the activity read. The original output folder may have changed by then. */
  pendingActivity?: { fileNotice?: string };
  /** Original output folder for this turn, distinct from both cwd and immutable snapshots. */
  deliveryDirectory?: string;
  inputQuestions?: WorkInputQuestion[];
  runPolicy?: import('./executor').WorkRunPolicy;
  workdir?: string;
  /** Original base for absolute links embedded in an immutable delivery. */
  archivedWorkdir?: string;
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
  collectedAt?: number;
  callbackAckAt?: number;
  deferCallback?: boolean;
  executorFailure?: true;
  deliveryError?: string;
  delivery?: { error: string; retryAt?: number };
  /** Direct callback state reported by the built-in Subagent ledger. */
  internalCallback?: import('../subagent/tasks').TaskCallbackState;
  /** Callback status shown with the work result, independent of review and read state. */
  portalCallback?: import('../subagent/tasks').TaskCallbackState | 'retrying' | 'waiting_review';
  workItemId?: string;
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  needsInput?: true;
  progressOnly?: true;
  noOutput?: true;
  deliveryVersion?: number;
  files?: WorkDeliveryFile[];
}

export const workTurnIdHeader = 'X-Work-Turn-Id';
export const workPreparationIdHeader = 'X-Work-Preparation-Id';
export const workPlanVersionHeader = 'X-Work-Plan-Version';
export function workPlanVersionToken(version: number, goal?: WorkGoal) {
  return goal ? `${version}:${goal.id}:${goal.version}` : String(version);
}

export interface WorkResultPage {
  entries: WorkResult[];
  next: string;
  unread: number;
}
