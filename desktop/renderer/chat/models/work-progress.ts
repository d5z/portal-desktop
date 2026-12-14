import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent';
import { workOverviewSignal, type WorkSceneProgress, type WorkTaskOverview } from '../../../shared/work/split';
import { workLaunchSession, workSessionStages, workThreads } from '../../../shared/work/view';
import { workStages } from '../../../shared/work/domain';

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
  state?: ReturnType<typeof workOverviewSignal>;
}

export function openWorkQuestion(task: WorkTaskOverview) {
  if (task.stage !== 'done' && task.stage !== 'cancelled') return task.questions?.find(q => q.status === 'open');
}

export function workTaskProgress(task: WorkTaskOverview, live?: SceneTask): WorkProgressRow {
  const { id, title, stage, execution, result } = task;
  const executor = live?.executor || task.executor;
  const state = workOverviewSignal(task);
  const base = { id, title, task, state, sessionId: execution?.taskId, executor: executor && (executorLabels[executor] || executor) };
  if (stage === 'done' || stage === 'cancelled') return { ...base, signal: 'finished', status: workStages[stage],
    action: stage === 'done' && result?.status === 'done' ? '查看交付' : '处理任务' };
  if (state?.kind === 'queued') return { ...base, signal: 'waiting', status: state.label, runStatus: 'queued',
    executor: executorLabels.internal, detail: state.detail, action: '查看任务' };
  const runStatus = execution?.runId ? live?.status ?? execution.status ?? 'unknown' : execution?.status;
  const outcome = stage === 'blocked' && result && workSessionStages[result.status] === 'blocked' ? result.status : runStatus;
  const failed = outcome && workSessionStages[outcome] === 'blocked';
  const unknown = runStatus === 'unknown' || stage === 'in_progress' && !runStatus;
  const action = state?.kind === 'question' ? '答复问题' : state?.kind === 'check' ? '核对原派发'
    : state?.kind === 'reviewing' ? '查看审核进度' : state?.kind === 'review' && result?.status === 'done' ? '审核交付'
    : state?.kind === 'waiting' && task.prerequisiteId ? '查看前置任务' : state?.kind === 'starting' ? '查看进度' : '处理任务';
  const signal = state?.kind === 'check' ? 'unknown' : state?.kind === 'reviewing' ? 'running'
    : state?.kind === 'waiting' || state?.kind === 'starting' ? 'waiting' : state || failed ? 'attention'
    : unknown ? 'unknown' : runStatus === 'running' ? 'running' : 'waiting';
  const status = state?.label ?? (failed ? runLabels[outcome] : unknown ? '状态待核对'
    : stage === 'in_progress' && runStatus === 'running' ? workStages.in_progress
    : runStatus && (isActiveTaskStatus(runStatus) || stage === 'in_progress') ? runLabels[runStatus] : workStages[stage]);
  const detail = state?.detail || (state?.kind === 'blocked' ? task.waitingFor
    : state?.kind === 'review' && result?.status !== 'done' ? '暂无可审核交付' : undefined);
  return { ...base, status, runStatus, signal, action, detail };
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
