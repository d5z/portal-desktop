import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat-runtime';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';
import {
  workOverviewSignal,
  type WorkSceneProgress,
  type WorkTaskOverview,
} from '../../../shared/work/split';
import {
  workLaunchSession,
  workSessionStages,
  workThreadMatches,
  workThreads,
} from '../../../shared/work/view';
import { workStages } from '../../../shared/work/domain';
import { externalExecutorNames } from '../../../shared/work/executor';

export const runLabels = localized((): Record<SceneTask['status'], string> => ({
  running: t('runningStatus'),
  queued: t('queued'),
  done: t('finished'),
  failed: t('failed'),
  interrupted: t('interrupted'),
  unknown: t('runStatusUnknown'),
  cancelled: t('canceled'),
  budget_exhausted: t('runQuotaExhausted'),
  timeout: t('timedOut'),
}));

const executorLabels = localized((): Record<string, string> => ({
  being: 'Being',
  internal: t('builtInSubagent'),
  ...externalExecutorNames,
  deepseek: 'DeepSeek',
}));

export interface WorkProgressRow {
  id: string;
  title: string;
  status: string;
  signal: 'attention' | 'running' | 'unknown' | 'finished' | 'waiting';
  detail?: string;
  task?: WorkTaskOverview;
  sessionId?: string;
  runStatus?: SceneTask['status'];
  executor?: string;
  action: string;
  state?: ReturnType<typeof workOverviewSignal>;
}

export function openWorkQuestion(task: WorkTaskOverview) {
  if (task.stage !== 'done' && task.stage !== 'cancelled')
    return task.inputRequest?.questions[0] ?? task.questions?.find((q) => q.status === 'open');
}

export function workTaskProgress(task: WorkTaskOverview, live?: SceneTask): WorkProgressRow {
  const { id, title, stage, execution, result } = task;
  const executor = live?.runtimeExecutor || live?.executor || task.executor;
  const state = workOverviewSignal(task);
  const base = {
    id,
    title,
    task,
    state,
    sessionId: execution?.taskId,
    executor: executor && (executorLabels()[executor] || executor),
  };
  if (stage === 'done' || stage === 'cancelled')
    return {
      ...base,
      signal: 'finished',
      status: workStages[stage],
      action: stage === 'done' && result?.status === 'done' ? t('viewDelivery') : t('manageTask'),
    };
  if (state?.kind === 'queued')
    return {
      ...base,
      signal: 'waiting',
      status: state.label,
      runStatus: 'queued',
      executor: executorLabels().internal,
      detail: state.detail,
      action: t('viewTask'),
    };
  const runStatus = execution?.runId
    ? (live?.status ?? execution.status ?? 'unknown')
    : execution?.status;
  const outcome =
    stage === 'blocked' && result && workSessionStages[result.status] === 'blocked'
      ? result.status
      : runStatus;
  const failed = outcome && workSessionStages[outcome] === 'blocked';
  const unknown = runStatus === 'unknown' || (stage === 'in_progress' && !runStatus);
  const action =
    state?.kind === 'question'
      ? t('answerQuestion')
      : state?.kind === 'check'
        ? t('checkOriginalAssignment')
        : state?.kind === 'reviewing'
          ? t('viewReviewProgress')
          : state?.kind === 'review' && result?.status === 'done'
            ? t('reviewDelivery')
            : state?.kind === 'waiting' && task.prerequisiteId
              ? t('viewPrerequisite')
              : state?.kind === 'starting'
                ? t('viewProgress')
                : state?.kind === 'delivery_failed'
                  ? t('viewTask')
                  : t('manageTask');
  const signal =
    state?.kind === 'check'
      ? 'unknown'
      : state?.kind === 'reviewing'
        ? execution?.beingReview === 'sent' || execution?.beingReview === 'pending'
          ? 'waiting'
          : 'running'
        : state?.kind === 'waiting' || state?.kind === 'starting'
          ? 'waiting'
          : state || failed
            ? 'attention'
            : unknown
              ? 'unknown'
              : runStatus === 'running'
                ? 'running'
                : 'waiting';
  // Archiving a failed run changes its stage to blocked. Keep the specific cause
  // until a question or a later dispatch calls for a different action.
  const status =
    failed && (!state || (state.kind === 'blocked' && task.dispatch !== 'failed'))
      ? runLabels()[outcome]
      : (state?.label ??
        (unknown
          ? t('statusUnconfirmed')
          : stage === 'in_progress' && runStatus === 'running'
            ? workStages.in_progress
            : runStatus && (isActiveTaskStatus(runStatus) || stage === 'in_progress')
              ? runLabels()[runStatus]
              : workStages[stage]));
  const detail =
    state?.detail ||
    (state?.kind === 'blocked'
      ? task.waitingFor
      : state?.kind === 'review' && result?.status !== 'done'
        ? t('noDeliveryReadyForReview')
        : undefined);
  return { ...base, status, runStatus, signal, action, detail };
}

// Keep confirmed plans and goals scoped to their own steps. A direct batch can be
// followed by independent runs in the same scene without another chat receipt.
export function workDockStepIds(
  context: { id: string; stepIds?: string[] } | null | undefined,
  progress: WorkSceneProgress | null | undefined,
  rows: WorkProgressRow[],
  sceneId?: string,
) {
  const steps = context?.stepIds;
  if (!steps || !context.id.startsWith('work_') || !progress || !sceneId) return steps;
  const ids = new Set(steps);
  const batch = progress.targets.filter((task) => ids.has(task.id));
  const lastCreated = Math.max(...batch.map((task) => task.createdAt));
  for (const { task, signal } of rows) {
    if (
      task &&
      task.createdAt > lastCreated &&
      task.sourceSceneId === sceneId &&
      !task.chatSource &&
      !task.goalId &&
      !task.goalIds?.length &&
      signal !== 'finished'
    )
      ids.add(task.id);
  }
  return [...ids];
}

export function workProgressRows(
  progress: WorkSceneProgress | null | undefined,
  sessions: SceneTask[],
  sceneId?: string,
  statuses = runLabels(),
) {
  const tasks = new Map(
    (progress?.targets || [])
      .filter((task) => task.id.startsWith('work_'))
      .map((task) => [task.id, task]),
  );
  const linkedRuns = new Set(
    [...tasks.values()].flatMap(({ execution }) => [
      ...(execution?.relatedIds || []),
      ...(execution?.taskId ? [execution.taskId] : []),
    ]),
  );
  const rows: WorkProgressRow[] = [];
  const included = new Set(progress?.records.at(-1)?.targets.map((row) => row.id) || []);
  const sessionsById = new Map(sessions.map((session) => [session.id, session]));
  for (const task of tasks.values()) {
    const live = task.execution?.taskId ? sessionsById.get(task.execution.taskId) : undefined;
    const row = workTaskProgress(task, live);
    if (
      row.signal === 'waiting' &&
      !task.dispatch &&
      !task.waitingFor &&
      !row.runStatus &&
      !task.result &&
      !included.has(task.id)
    )
      continue;
    if (row.signal === 'finished' && !task.result && !included.has(task.id)) continue;
    rows.push(row);
  }
  const hidden = new Set(progress?.hiddenProjectSessionIds);
  for (const thread of workThreads(sessions.filter((row) => sceneId && row.sceneId === sceneId))) {
    if (workThreadMatches(thread.tasks, linkedRuns)) continue;
    const session = thread.tasks.at(-1)!;
    const executor = session.runtimeExecutor || session.executor;
    const root = sessionsById.get(thread.id)!;
    if (workLaunchSession.test(root.session || '')) continue;
    if (session.status === 'done' || session.status === 'cancelled') continue;
    const signal = isActiveTaskStatus(session.status)
      ? 'running'
      : session.status === 'unknown'
        ? 'unknown'
        : 'attention';
    // Portal history can arrive before this scene's first Work snapshot. Only
    // failure alerts need to wait for the root session's project visibility.
    if (signal === 'attention' && (!progress || workThreadMatches(thread.tasks, hidden))) continue;
    rows.push({
      id: root.id,
      title: root.brief || root.userMessage?.split('\n')[0] || t('standaloneRun'),
      status: statuses[session.status],
      sessionId: session.id,
      runStatus: session.status,
      signal,
      executor: executorLabels()[executor || ''] || executor,
      detail: session.error,
      action: t('openRun'),
    });
  }
  return rows;
}
