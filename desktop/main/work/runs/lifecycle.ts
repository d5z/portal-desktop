import { t } from '../../locales/work';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';
import {
  workAwaitingContinuation,
  workDependencyWait,
  workInputConfirmation,
  workPendingDependency,
  workQueuedLaunch,
  workLatestDelivery,
  workRunQuestions,
  type WorkItem,
  type WorkResult,
  type WorkStage,
} from '../../../shared/work/domain';
import type { WorkData } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { applyWorkOutcome } from '../execution';
import type { WorkState } from '../runtime';
import { rootTaskId } from '../queries/tasks';

export async function applyRunOutcome(
  ctx: WorkState,
  endpoint: string,
  data: WorkData,
  result?: WorkResult,
  item?: WorkItem,
) {
  const worker = workLatestDelivery(item);
  if (
    result?.status === 'done' &&
    item?.handoff?.runId === result.taskId &&
    worker &&
    worker.planVersion === (item.planHistory?.at(-1)?.version || 1)
  ) {
    const project = (await ctx.projects.list(endpoint, data)).find(
      (row) => row.id === item.projectId,
    );
    return applyWorkOutcome(data, result, item, { worker, goalId: project?.goalId });
  }
  applyWorkOutcome(data, result, item);
}

export function resultStatus(status: SceneTask['status']): status is WorkResult['status'] {
  return !isActiveTaskStatus(status) && status !== 'unknown';
}

export function awaitingResult(item: WorkItem, data: WorkData) {
  const active = item.activeRun;
  return (
    active &&
    (active.taskId.startsWith('agent_')
      ? data.pending.some(
          (row) =>
            row.taskId === active.taskId &&
            (active.submittedAt === undefined || row.submittedAt === active.submittedAt),
        )
      : !data.results.some((row) => row.taskId === active.taskId))
  );
}

// A fresh dispatch needs current inputs even if the task has run before.
export function requireWorkPrerequisites(item: WorkItem, rows: WorkItem[]) {
  const waiting = workDependencyWait(item, rows);
  if (waiting) throw new AgentError(waiting, 409);
}

export async function checkClose(
  ctx: WorkState,
  endpoint: string,
  items: WorkItem[],
  stage: WorkStage,
  data: WorkData,
  acceptance?: { acceptChangedInputs?: string },
) {
  if (
    (stage === 'review' || stage === 'done') &&
    items.some((item) => item.stage !== stage && workAwaitingContinuation(item.executions?.at(-1)))
  )
    throw new AgentError(t('waitForNewDelivery'), 409);
  if (stage !== 'done' && stage !== 'cancelled') return;
  const closing = items.filter((item) => item.stage !== stage);
  for (const item of closing) {
    if (stage === 'done') {
      // A finished run is checked against its actual input snapshot below.
      if (!item.runIds.length) requireWorkPrerequisites(item, data.items);
      if (workQueuedLaunch(item)) throw new AgentError(t('queuedTask'), 409);
      if (workRunQuestions(item).length) throw new AgentError(t('waitForResolution'), 409);
      const delivery = workLatestDelivery(item);
      const legacy = delivery
        ? undefined
        : data.results.findLast((row) => row.workItemId === item.id && row.status === 'done');
      if (
        workInputConfirmation(item, delivery?.taskId ?? legacy?.taskId, data.items) !==
        acceptance?.acceptChangedInputs
      )
        throw new AgentError(t('acceptanceInputsChanged'), 409);
      if (delivery?.reviews?.some((row) => row.verdict !== 'pass'))
        throw new AgentError(t('reviewOutstanding'), 409);
      const resultId = delivery?.resultId ?? legacy?.id;
      const acceptedVersion = item.acceptedPlanVersion ?? delivery?.planVersion ?? 1;
      if (
        !acceptance &&
        resultId &&
        (item.acceptedResultId !== resultId ||
          acceptedVersion !== (item.planHistory?.at(-1)?.version || 1))
      )
        throw new AgentError(t('acceptBeforeClosing'), 409);
    }
    if (
      stage === 'done' &&
      item.workflow &&
      (item.handoff?.status === 'armed' || item.handoff?.status === 'starting') &&
      !item.workflow.callback
    )
      throw new AgentError(t('waitForOrchestration'), 409);
    if (
      ctx.startingItems.has(endpoint + ':' + item.id) ||
      ['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') ||
      (item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now()) ||
      awaitingResult(item, data)
    )
      throw new AgentError(
        stage === 'cancelled' ? t('cancelAfterReceipt') : t('finishAfterReceipt'),
        409,
      );
  }
  // Portal can continue a failed internal session before Work receives the new run.
  const internalRoots = new Set(
    closing.flatMap((item) => item.runIds.filter((id) => id.startsWith('sub_'))),
  );
  if (internalRoots.size) {
    const snapshot = await ctx.host.readTasks();
    if (snapshot.endpoint !== endpoint || ctx.current().endpoint !== endpoint)
      throw new AgentError(t('connectionChanged'), 409);
    const byId = new Map(snapshot.tasks.map((task) => [task.id, task]));
    const collected = new Set(data.results.map((result) => result.id));
    if (
      snapshot.tasks.some(
        (task) =>
          (isActiveTaskStatus(task.status) ||
            (task.endedAt &&
              task.endedAt >= data.since &&
              resultStatus(task.status) &&
              !collected.has(task.id))) &&
          internalRoots.has(rootTaskId(task.id, byId)),
      )
    )
      throw new AgentError(t('waitForBuiltInRun'), 409);
  }
  const nativeIds = new Set(
    closing.flatMap((item) => item.runIds.filter((id) => id.startsWith('agent_'))),
  );
  if (!nativeIds.size || !ctx.host.bridge) return;
  // A user can continue a linked session directly in its native client.
  ctx.host.bridge.invalidate();
  const { tasks } = await ctx.host.bridge.snapshot([...nativeIds]);
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('connectionChanged'), 409);
  if ([...activeRunRoots(tasks)].some((id) => nativeIds.has(id)))
    throw new AgentError(t('waitForNativeRun'), 409);
}

export async function requireCollectedRun(ctx: WorkState, endpoint: string, root: string) {
  const data = await ctx.items.read(endpoint);
  const owner = data.items.find((item) => item.runIds.includes(root));
  const activeTask = owner?.activeRun?.taskId;
  if (
    owner &&
    (owner.goal ||
      owner.specification ||
      owner.acceptanceCriteria?.length ||
      (activeTask &&
        (owner.runGoals?.[activeTask] ||
          data.pending.some((row) => row.taskId === activeTask && row.goalRevision)))) &&
    awaitingResult(owner, data)
  )
    throw new AgentError(t('waitForPreviousTurn'), 409);
  return owner;
}

export function eligibleRule(
  item: WorkItem,
  rows: WorkItem[],
  results: WorkResult[],
  key: 'handoff' | 'wakeup',
) {
  if (key === 'handoff')
    return (
      item.stage === 'review' &&
      !workAwaitingContinuation(item.executions?.at(-1)) &&
      !workPendingDependency(item, rows) &&
      (!item.workflow ||
        item.workflow.callback ||
        results.some(
          (result) => result.taskId === item.workflow?.workerTaskId && result.status === 'done',
        ))
    );
  if (!item.wakeup || (item.stage !== 'todo' && item.stage !== 'blocked')) return false;
  const rule = item.wakeup;
  return (rule.kind !== 'at' || rule.at <= Date.now()) && !workDependencyWait(item, rows);
}

export function activeRunRoots(tasks: SceneTask[]) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return new Set(
    tasks
      .filter((task) => isActiveTaskStatus(task.status))
      .map((task) => rootTaskId(task.id, byId)),
  );
}
