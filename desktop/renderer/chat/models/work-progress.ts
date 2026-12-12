import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent';
import type { WorkSceneProgress, WorkTaskOverview } from '../../../shared/work/split';
import { workLaunchSession, workSessionStages, workThreads } from '../../../shared/work/view';
import { workQueueNotice, workStages } from '../../../shared/work/domain';

export const runLabels: Record<SceneTask['status'], string> = {
  running: '执行中', queued: '已排队', done: '执行结束', failed: '执行失败',
  interrupted: '执行中断', unknown: '运行状态未知', cancelled: '执行已取消',
  budget_exhausted: '执行额度已用尽', timeout: '执行超时',
};

const executorLabels: Record<string, string> = {
  being: 'Being', internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek',
};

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
}

export function openWorkQuestion(task: WorkTaskOverview) {
  if (task.stage !== 'done' && task.stage !== 'cancelled') return task.questions?.find(q => q.status === 'open');
}

export function workTaskProgress(task: WorkTaskOverview, live?: SceneTask): WorkProgressRow {
  const { id, title, stage, execution, dispatch, result } = task;
  const executor = live?.executor || task.executor;
  const base = { id, title, task, sessionId: execution?.taskId, executor: executor && (executorLabels[executor] || executor) };
  if (stage === 'done' || stage === 'cancelled') return { ...base, signal: 'finished', status: workStages[stage],
    action: stage === 'done' && result?.status === 'done' ? '查看交付' : '处理任务' };
  if (dispatch === 'queued') return { ...base, signal: 'waiting', status: runLabels.queued, runStatus: 'queued',
    executor: executorLabels.internal, detail: workQueueNotice, action: '查看任务' };

  const question = openWorkQuestion(task);
  const runStatus = execution?.runId ? live?.status ?? execution.status ?? 'unknown' : execution?.status;
  const outcome = stage === 'blocked' && result && workSessionStages[result.status] === 'blocked' ? result.status : runStatus;
  const failed = outcome && workSessionStages[outcome] === 'blocked';
  const attention = question || task.decision || failed || dispatch === 'failed' || stage === 'blocked' || stage === 'review';
  const unknown = dispatch === 'unconfirmed' || runStatus === 'unknown' || stage === 'in_progress' && !runStatus && dispatch !== 'starting';
  const status = question ? '待答复' : failed ? runLabels[outcome] : dispatch === 'failed' ? '执行失败'
    : stage === 'blocked' || stage === 'review' ? workStages[stage] : task.decision ? '待判断'
    : task.waitingFor ? '等待前置' : unknown ? '状态待核对' : dispatch === 'starting' ? '正在启动'
    : stage === 'in_progress' && runStatus === 'running' ? workStages.in_progress
    : runStatus && isActiveTaskStatus(runStatus) ? runLabels[runStatus]
    : stage === 'in_progress' && runStatus ? runLabels[runStatus] : workStages[stage];
  return { ...base, status, runStatus,
    signal: attention ? 'attention' : unknown ? 'unknown' : runStatus === 'running' ? 'running' : 'waiting',
    detail: question?.prompt || task.decision || task.waitingFor ||
      (stage === 'review' && result?.status !== 'done' ? '暂无可审核交付' : undefined),
    action: question ? '答复问题' : stage === 'review' && result?.status === 'done' ? '审核交付' : '处理任务' };
}

export function workProgressRows(progress: WorkSceneProgress | null | undefined, sessions: SceneTask[], sceneId?: string) {
  const tasks = new Map((progress?.targets || []).filter(task => task.id.startsWith('work_')).map(task => [task.id, task]));
  const linkedRuns = new Set([...tasks.values()].flatMap(({ execution }) => [
    ...(execution?.relatedIds || []), ...(execution?.taskId ? [execution.taskId] : []),
  ]));
  const rows: WorkProgressRow[] = [];
  const included = new Set(progress?.records.at(-1)?.targets.map(row => row.id) || []);
  const sessionsById = new Map(sessions.map(session => [session.id, session]));
  for (const task of tasks.values()) {
    const live = task.execution?.taskId ? sessionsById.get(task.execution.taskId) : undefined;
    const row = workTaskProgress(task, live);
    if (row.signal === 'waiting' && !task.dispatch && !task.waitingFor && !row.runStatus && !task.result && !included.has(task.id)) continue;
    if (row.signal === 'finished' && !task.result && !included.has(task.id)) continue;
    rows.push(row);
  }
  for (const thread of workThreads(sessions.filter(row => sceneId && row.sceneId === sceneId))) {
    if (thread.tasks.some(turn => linkedRuns.has(turn.id) || (turn.parentTaskId && linkedRuns.has(turn.parentTaskId)))) continue;
    const session = thread.tasks.at(-1)!;
    const root = sessionsById.get(thread.id)!;
    if (workLaunchSession.test(root.session || '')) continue;
    if (!['running', 'queued', 'unknown', 'failed', 'interrupted', 'timeout', 'budget_exhausted'].includes(session.status)) continue;
    rows.push({ id: root.id, title: root.brief || root.userMessage?.split('\n')[0] || '独立执行会话',
      status: runLabels[session.status], sessionId: session.id, runStatus: session.status,
      signal: isActiveTaskStatus(session.status) ? 'running' : session.status === 'unknown' ? 'unknown' : 'attention',
      executor: executorLabels[session.executor || ''] || session.executor, detail: session.error, action: '打开执行会话' });
  }
  return rows;
}
