import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent';
import { workDependencyWait, workPendingDependency, workQueuedLaunch, workLatestDelivery, workRunQuestions, type WorkItem, type WorkResult, type WorkStage } from '../../../shared/work/domain';
import type { WorkData } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { applyWorkOutcome } from '../execution';
import type { WorkState } from '../runtime';
import { rootTaskId } from '../queries/tasks';

export const executorFailure = /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|rate[_ ]limit|usage limit|too many requests|econnrefused|econnreset|connection (?:refused|reset|failed)|unable to connect|model (?:not found|unavailable)|model[^\n]{0,100}(?:does not exist|not supported))\b|额度(?:已用尽|耗尽|不足)|执行器连接失败|限流/i;

export async function applyRunOutcome(ctx: WorkState, endpoint: string, data: WorkData, result?: WorkResult, item?: WorkItem) {
  const worker = workLatestDelivery(item);
  if (result?.status === 'done' && item?.handoff?.runId === result.taskId && worker &&
      worker.planVersion === (item.planHistory?.at(-1)?.version || 1)) {
    const project = (await ctx.projects.list(endpoint, data)).find(row => row.id === item.projectId);
    return applyWorkOutcome(data, result, item, { worker, goalId: project?.goalId });
  }
  applyWorkOutcome(data, result, item);
}

export function resultStatus(status: SceneTask['status']): status is WorkResult['status'] {
  return !isActiveTaskStatus(status) && status !== 'unknown';
}

export function awaitingResult(item: WorkItem, data: WorkData) {
  const active = item.activeRun;
  return active && (active.taskId.startsWith('agent_') ? data.pending.some(row => row.taskId === active.taskId
    && (active.submittedAt === undefined || row.submittedAt === active.submittedAt))
    : !data.results.some(row => row.taskId === active.taskId));
}

// Closed tasks hide dependency notices, but moving one back into execution still requires its inputs.
export function requireWorkPrerequisites(item: WorkItem, rows: WorkItem[]) {
  if (item.runIds.length) return;
  const waiting = workDependencyWait(item, rows);
  if (waiting) throw new AgentError(waiting, 409);
}

export async function checkClose(ctx: WorkState, endpoint: string, items: WorkItem[], stage: WorkStage, data: WorkData, accepting = false) {
  if (stage !== 'done' && stage !== 'cancelled') return;
  const closing = items.filter(item => item.stage !== stage);
  for (const item of closing) {
    if (stage === 'done') {
      requireWorkPrerequisites(item, data.items);
      if (workQueuedLaunch(item)) throw new AgentError('任务尚在排队，请先等待执行或取消任务。', 409);
      if (workRunQuestions(item).length)
        throw new AgentError('请等阻塞问题处理完、原会话续跑完成后再验收或完成任务。', 409);
      const delivery = workLatestDelivery(item);
      if (delivery?.reviews?.some(row => row.verdict !== 'pass'))
        throw new AgentError('这版交付还有退回或未核实的验收项，请先复核。', 409);
      const resultId = delivery?.resultId ?? data.results.filter(row => row.workItemId === item.id && row.status === 'done').at(-1)?.id;
      const acceptedVersion = item.acceptedPlanVersion ?? delivery?.planVersion ?? 1;
      if (!accepting && resultId && (item.acceptedResultId !== resultId || acceptedVersion !== (item.planHistory?.at(-1)?.version || 1)))
        throw new AgentError('请打开交付并按当前版本验收，再结案。', 409);
    }
    if (stage === 'done' && item.workflow && (item.handoff?.status === 'armed' || item.handoff?.status === 'starting') && !item.workflow.callback)
      throw new AgentError('请等待编排审核结束后再结案。', 409);
    if (ctx.startingItems.has(endpoint + ':' + item.id) || ['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') ||
        (item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now()) || awaitingResult(item, data))
      throw new AgentError(stage === 'cancelled' ? '派发或执行尚未结束，请先核对派发、停止运行并等待回执，再取消任务。' : '请先确认派发并等待执行结束、收集交付后再结案。', 409);
  }
  // Portal can continue a failed internal session before Work receives the new run.
  const internalRoots = new Set(closing.flatMap(item => item.runIds.filter(id => id.startsWith('sub_'))));
  if (internalRoots.size) {
    const snapshot = await ctx.host.readTasks();
    if (snapshot.endpoint !== endpoint || ctx.current().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
    const byId = new Map(snapshot.tasks.map(task => [task.id, task]));
    const collected = new Set(data.results.map(result => result.id));
    if (snapshot.tasks.some(task => (isActiveTaskStatus(task.status) ||
        (task.endedAt && task.endedAt >= data.since && resultStatus(task.status) && !collected.has(task.id))) &&
        internalRoots.has(rootTaskId(task.id, byId))))
      throw new AgentError('内置执行尚未结束或收集回执，请稍后再完成或取消任务。', 409);
  }
  const nativeIds = new Set(closing.flatMap(item => item.runIds.filter(id => id.startsWith('agent_'))));
  if (!nativeIds.size || !ctx.host.bridge) return;
  // A user can continue a linked session directly in its native client.
  ctx.host.bridge.invalidate();
  const { tasks } = await ctx.host.bridge.snapshot([...nativeIds]);
  if (ctx.current().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
  if ([...activeRunRoots(tasks)].some(id => nativeIds.has(id)))
    throw new AgentError('原生会话正在执行，请等执行结束后再完成或取消任务。', 409);
}

export async function requireCollectedRun(ctx: WorkState, endpoint: string, root: string) {
  const data = await ctx.items.read(endpoint);
  const owner = data.items.find(item => item.runIds.includes(root));
  const activeTask = owner?.activeRun?.taskId;
  if (owner && (owner.goal || owner.specification || owner.acceptanceCriteria?.length ||
      (activeTask && (owner.runGoals?.[activeTask] || data.pending.some(row => row.taskId === activeTask && row.goalRevision)))) && awaitingResult(owner, data))
    throw new AgentError('请等待上一轮结束并收集交付，再开始下一轮。', 409);
  return owner;
}

export function eligibleRule(item: WorkItem, rows: WorkItem[], results: WorkResult[], key: 'handoff' | 'wakeup') {
  if (key === 'handoff') return item.stage === 'review' && !workPendingDependency(item, rows) && (!item.workflow || item.workflow.callback ||
    results.some(result => result.taskId === item.workflow?.workerTaskId && result.status === 'done'));
  if (!item.wakeup || (item.stage !== 'todo' && item.stage !== 'blocked')) return false;
  const rule = item.wakeup;
  return (rule.kind !== 'at' || rule.at <= Date.now()) && !workDependencyWait(item, rows);
}

export function activeRunRoots(tasks: SceneTask[]) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  return new Set(tasks.filter(task => isActiveTaskStatus(task.status)).map(task => rootTaskId(task.id, byId)));
}
