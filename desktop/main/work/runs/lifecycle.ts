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
  type WorkLaunch,
  type WorkResult,
  type WorkStage,
} from '../../../shared/work/domain';
import type { WorkData } from '../items';
import { isReviewRun } from '../execution';
import { AgentError } from '../../agent-bridge/protocol';
import type { WorkState } from '../runtime';
import { awaitingResult, rootTaskId, workStageLocked } from '../queries/tasks';

export function resultStatus(status: SceneTask['status']): status is WorkResult['status'] {
  return !isActiveTaskStatus(status) && status !== 'unknown';
}

// Portal records the launch key before the HTTP receipt binds the task ID.
export function matchesPortalLaunch(launch: WorkLaunch, task: SceneTask) {
  const recovery = launch.recovery;
  return (
    recovery?.executor === 'internal' &&
    !task.parentTaskId &&
    task.session === `work-${recovery.key}` &&
    task.sceneId === (recovery.sourceSceneId || launch.sceneId)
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
  const closing = items.filter((item) => item.stage !== stage);
  if (
    stage === 'delivery_failed' &&
    closing.some((item) => item.stage !== 'cancelled' || !item.executions?.at(-1)?.deliveryError)
  )
    throw new AgentError(t('waitForNewDelivery'), 409);
  if (
    (stage === 'review' || stage === 'done') &&
    closing.some((item) => {
      const latest = item.executions?.at(-1);
      return (
        latest?.deliveryError ||
        workAwaitingContinuation(latest) ||
        (latest?.status === 'timeout' && latest.files?.length)
      );
    })
  )
    throw new AgentError(t('waitForNewDelivery'), 409);
  const terminal = stage === 'done' || stage === 'cancelled';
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
      workStageLocked(ctx, endpoint, item, data) ||
      (terminal && item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now())
    )
      throw new AgentError(
        !terminal
          ? t('moveAfterReceipt')
          : stage === 'cancelled'
            ? t('cancelAfterReceipt')
            : t('finishAfterReceipt'),
        409,
      );
  }
  if (!terminal) return;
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
  if (key === 'handoff') {
    const latest = item.executions?.at(-1);
    // Compare the versions actually reviewed. A later edit must not strand a queued review.
    if (
      latest &&
      isReviewRun(item, latest.taskId) &&
      (workLatestDelivery(item)?.planVersion ?? 1) !== (latest.planVersion ?? 1)
    )
      return false;
    return (
      item.stage === 'review' &&
      !workAwaitingContinuation(latest) &&
      !workPendingDependency(item, rows) &&
      (!item.workflow ||
        item.workflow.callback ||
        results.some(
          (result) => result.taskId === item.workflow?.workerTaskId && result.status === 'done',
        ))
    );
  }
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
