import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat-runtime';
import { t as commonText } from '../../shared/locales/common';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';
import {
  workOverviewSignal,
  type WorkSceneProgress,
  type WorkTaskOverview,
} from '../../../shared/work/split';
import { workLaunchSession, workSessionStages, workThreads } from '../../../shared/work/view';
import { workStages } from '../../../shared/work/domain';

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
  codex: 'Codex',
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
    return task.questions?.find((q) => q.status === 'open');
}

export function workTaskProgress(task: WorkTaskOverview, live?: SceneTask): WorkProgressRow {
  const { id, title, stage, execution, result } = task;
  const executor = live?.executor || task.executor;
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
  if (live ? live.waitingApproval : execution?.waitingApproval)
    return {
      ...base,
      signal: 'attention',
      status: commonText('waitingForPermission'),
      runStatus: live?.status ?? execution?.status,
      action: t('viewTask'),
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
  for (const thread of workThreads(sessions.filter((row) => sceneId && row.sceneId === sceneId))) {
    if (
      thread.tasks.some(
        (turn) =>
          linkedRuns.has(turn.id) || (turn.parentTaskId && linkedRuns.has(turn.parentTaskId)),
      )
    )
      continue;
    const session = thread.tasks.at(-1)!;
    const root = sessionsById.get(thread.id)!;
    if (workLaunchSession.test(root.session || '')) continue;
    if (
      ![
        'running',
        'queued',
        'unknown',
        'failed',
        'interrupted',
        'timeout',
        'budget_exhausted',
      ].includes(session.status)
    )
      continue;
    rows.push({
      id: root.id,
      title: root.brief || root.userMessage?.split('\n')[0] || t('standaloneRun'),
      status: statuses[session.status],
      sessionId: session.id,
      runStatus: session.status,
      signal: isActiveTaskStatus(session.status)
        ? 'running'
        : session.status === 'unknown'
          ? 'unknown'
          : 'attention',
      executor: executorLabels()[session.executor || ''] || session.executor,
      detail: session.error,
      action: t('openRun'),
    });
  }
  return rows;
}
