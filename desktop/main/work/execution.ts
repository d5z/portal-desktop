import { t } from '../locales/work';
import { randomUUID } from 'node:crypto';
import {
  workLatestDelivery,
  workRunQuestions,
  type WorkBlocker,
  type WorkExecutionVersion,
  type WorkItem,
  type WorkResult,
  type WorkStage,
} from '../../shared/work/domain';
import type { WorkData } from './items';

export function setWorkStage(
  item: WorkItem,
  stage: WorkStage,
  acceptance?: { resultId: string; deliveryVersion?: number; planVersion?: number },
) {
  item.updatedAt = Date.now();
  if (item.stage === stage) return;
  if (item.launches?.at(-1)?.status === 'queued') item.launches.pop();
  if (acceptance) {
    item.acceptedResultId = acceptance.resultId;
    item.acceptedDeliveryVersion = acceptance.deliveryVersion;
    item.acceptedPlanVersion = acceptance.planVersion;
  } else if (stage === 'in_progress') {
    delete item.acceptedResultId;
    delete item.acceptedDeliveryVersion;
    delete item.acceptedPlanVersion;
  }
  (item.stageHistory ??= []).push({ from: item.stage, to: stage, at: item.updatedAt });
  item.stage = stage;
}

export function workRunRoot(item: WorkItem, taskId?: string) {
  return taskId && (item.runRoots?.[taskId] || taskId);
}

export function isReviewRun(item: WorkItem, taskId: string) {
  const root = workRunRoot(item, taskId);
  return (
    workRunRoot(item, item.handoff?.runId) === root ||
    workRunRoot(item, item.workflow?.reviewTaskId) === root
  );
}

export function setContinuedRun(item: WorkItem, active: NonNullable<WorkItem['activeRun']>) {
  const root = workRunRoot(item, active.taskId);
  if (item.handoff?.runId && workRunRoot(item, item.handoff.runId) === root)
    item.handoff.runId = active.taskId;
  if (item.workflow?.reviewTaskId && workRunRoot(item, item.workflow.reviewTaskId) === root)
    item.workflow.reviewTaskId = active.taskId;
  item.activeRun = active;
}

export function recordWorkExecution(item: WorkItem, result: WorkResult) {
  const executions = (item.executions ??= []);
  let run = executions.find((row) => row.resultId === result.id);
  if (!run) {
    run = {
      resultId: result.id,
      taskId: result.taskId,
      status: result.status,
      executor: result.executor,
      at: result.at,
      planVersion: result.planVersion,
      goalRevision: result.goalRevision,
    };
    // Classify once. A replay may arrive after the handoff has been replaced.
    if (result.status === 'done' && !isReviewRun(item, result.taskId)) {
      run.deliveryVersion = (workLatestDelivery(item)?.deliveryVersion ?? 0) + 1;
    }
    executions.push(run);
  } else {
    run.planVersion ??= result.planVersion;
    run.goalRevision ??= result.goalRevision;
  }
  if (run.deliveryVersion) {
    if (result.files?.length) run.files = result.files;
    result.deliveryVersion = run.deliveryVersion;
  }
  result.workItemId = item.id;
}

export function queueBlocker(data: WorkData, blocker: Omit<WorkBlocker, 'id'>) {
  data.blockers = (data.blockers || []).filter((row) =>
    blocker.itemId ? row.itemId !== blocker.itemId : row.taskId !== blocker.taskId,
  );
  data.blockers.push({ ...blocker, reason: blocker.reason.slice(0, 2000), id: randomUUID() });
}

/** Mutate the current WorkItems transaction. Project lookup and publication stay with WorkNetwork. */
export function applyWorkOutcome(
  data: WorkData,
  result: WorkResult | undefined,
  item: WorkItem | undefined,
  review?: { worker: WorkExecutionVersion; goalId?: string },
) {
  let stage: WorkStage = !result
    ? 'in_progress'
    : result.status === 'done'
      ? 'review'
      : result.status === 'cancelled'
        ? 'cancelled'
        : 'blocked';
  const waitingForContinuation = stage === 'review' && !!item && workRunQuestions(item).length > 0;
  if (review && result && !item?.handoff?.requireHumanAcceptance) {
    const { worker, goalId } = review;
    const goal = data.goals?.find((row) => row.id === goalId);
    if (worker.goalRevision?.goalId === goalId && worker.goalRevision?.version === goal?.version) {
      const verdict = result.summary.trim().split('\n').at(-1)?.trim();
      if (
        verdict === 'WORK_REVIEW_PASS ' + worker.resultId &&
        !waitingForContinuation &&
        !worker.reviews?.some((check) => check.verdict !== 'pass')
      )
        stage = 'done';
      if (verdict === 'WORK_REVIEW_REVISE ' + worker.resultId) stage = 'blocked';
    }
  }
  if (item) {
    if (
      stage === 'review' &&
      result &&
      item.handoff?.status === 'started' &&
      item.handoff.executor !== 'being' &&
      item.handoff.runId !== result.taskId
    ) {
      item.handoff.id = randomUUID();
      item.handoff.status = 'armed';
      delete item.handoff.runId;
    }
    setWorkStage(
      item,
      waitingForContinuation ? 'blocked' : stage,
      stage === 'done' ? review?.worker : undefined,
    );
  }
  if (data.blockers)
    data.blockers = data.blockers.filter(
      (row) => !(item && row.itemId === item.id) && !(result && row.taskId === result.taskId),
    );
  if (result && stage === 'blocked') {
    const launch = item?.launches?.at(-1);
    if (
      result.executorFailure &&
      launch?.taskId === result.taskId &&
      launch.fallback &&
      item?.activeRun?.submittedAt === undefined
    ) {
      launch.fallback.reason = result.summary;
      result.deferCallback = true;
      return;
    }
    const retryWorker = review?.worker;
    const fallback = {
      budget_exhausted: t('runBudgetExhausted'),
      timeout: t('runTimedOut'),
      interrupted: t('runInterrupted'),
      failed: t('executorFailure'),
    };
    queueBlocker(data, {
      itemId: item?.id,
      taskId: retryWorker?.taskId || result.taskId,
      title: item?.title || result.title,
      executor: retryWorker?.executor || result.executor,
      sceneId: result.sceneId,
      reason: result.summary || fallback[result.status as keyof typeof fallback],
    });
  }
}
