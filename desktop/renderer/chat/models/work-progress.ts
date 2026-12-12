import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent';
import type { WorkSceneProgress, WorkTaskOverview } from '../../../shared/work/split';
import { workLaunchSession, workThreads } from '../../../shared/work/view';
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

export function workProgressRows(progress: WorkSceneProgress | null | undefined, sessions: SceneTask[], sceneId?: string) {
  const tasks = new Map((progress?.targets || []).filter(task => task.id.startsWith('work_')).map(task => [task.id, task]));
  const linkedRuns = new Set([...tasks.values()].flatMap(({ execution }) => [
    ...(execution?.relatedIds || []), ...(execution?.taskId ? [execution.taskId] : []),
  ]));
  const rows: WorkProgressRow[] = [];
  const included = new Set(progress?.records.at(-1)?.targets.map(row => row.id) || []);
  const sessionsById = new Map(sessions.map(session => [session.id, session]));
  for (const task of tasks.values()) {
    const closed = task.stage === 'done' || task.stage === 'cancelled';
    const question = !closed && task.questions?.find(q => q.status === 'open');
    if (task.dispatch === 'queued') {
      rows.push({ id: task.id, title: task.title, task, signal: 'waiting', status: runLabels.queued, runStatus: 'queued',
        executor: executorLabels.internal, detail: workQueueNotice, action: '查看任务' });
      continue;
    }
    const execution = task.execution;
    const live = execution?.taskId ? sessionsById.get(execution.taskId) : undefined;
    const runStatus = execution?.runId ? live?.status ?? execution.status ?? 'unknown' : execution?.status;
    const running = runStatus && isActiveTaskStatus(runStatus);
    const failure = task.dispatch === 'failed' || task.stage === 'blocked' || !!runStatus &&
      ['failed', 'interrupted', 'budget_exhausted', 'timeout'].includes(runStatus);
    const unknown = task.dispatch === 'unconfirmed' || runStatus === 'unknown' || task.stage === 'in_progress' && !runStatus && task.dispatch !== 'starting';
    const waiting = task.dispatch === 'pending' || task.dispatch === 'starting';
    const stageLabel = closed ? workStages[task.stage] : question ? '待答复' : task.stage === 'review' ? '待审核'
      : failure && task.stage === 'blocked' ? '已阻塞' : failure ? '执行失败'
      : unknown ? '状态待核对' : running ? runLabels[runStatus] : waiting ? task.dispatch === 'starting' ? '派发确认中' : '待派发' : workStages[task.stage];
    if (!question && !failure && !running && !unknown && !waiting && task.stage !== 'review' && !task.result && !included.has(task.id)) continue;
    rows.push({ id: task.id, title: task.title, status: stageLabel, task, sessionId: execution?.taskId, runStatus,
      executor: executorLabels[live?.executor || task.executor || ''] || live?.executor || task.executor,
      signal: closed ? 'finished' : question || failure || task.stage === 'review' ? 'attention'
        : unknown ? 'unknown' : running ? 'running' : 'waiting',
      detail: question ? question.prompt : task.decision || task.waitingFor ||
        (runStatus && (question || task.stage === 'review' || failure) ? runLabels[runStatus] : undefined),
      action: question ? '答复问题' : task.stage === 'review' ? '查看交付' : '查看任务' });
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
