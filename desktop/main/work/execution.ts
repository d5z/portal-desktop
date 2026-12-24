import { t } from '../locales/work';
import { randomUUID } from 'node:crypto';
import {
  workAwaitingContinuation,
  workLatestDelivery,
  workRunRoot,
  workRunQuestions,
  type WorkBlocker,
  type WorkDeliveryFile,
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

export function isReviewRun(item: WorkItem, taskId: string) {
  const root = workRunRoot(item, taskId);
  return (
    workRunRoot(item, item.handoff?.runId) === root ||
    workRunRoot(item, item.workflow?.reviewTaskId) === root
  );
}

export function setContinuedRun(item: WorkItem, active: NonNullable<WorkItem['activeRun']>) {
  const root = workRunRoot(item, active.taskId);
  for (const question of workRunQuestions(item)) {
    const resume = question.resume;
    if (
      question.status === 'answered' &&
      resume &&
      root &&
      workRunRoot(item, resume.taskId) === root
    )
      resume.resumedTaskId = active.taskId;
  }
  if (item.handoff?.runId && workRunRoot(item, item.handoff.runId) === root)
    item.handoff.runId = active.taskId;
  if (item.workflow?.reviewTaskId && workRunRoot(item, item.workflow.reviewTaskId) === root)
    item.workflow.reviewTaskId = active.taskId;
  item.activeRun = active;
}

// i18n-data: Legacy executors can ask for clarification without an outcome marker.
const noFileEdits =
  /(?:没有|未)(?:修改|改动|更改)(?:过)?(?:任何)?(?:文件|代码)(?=[\s。！.，,]|$)|\b(?:(?:haven['’]t|have not|didn['’]t|did not) (?:changed?|modif(?:y|ied)|edit(?:ed)?) (?:any )?files?|no (?:files (?:were )?(?:changed|modified)|changes (?:were )?made))\b/i;
const asksForDetails =
  /^(?:请(?:先|再|您|你)?(?:补充|提供|明确|说明|告诉我|指出)|(?:please|could you|can you) (?:clarify|specify|provide)\b|(?:具体|需要|要|是|哪|怎么|如何|what|which|where)[^\n。！!]*[?？]$)/i;

export const workReceiptMarker =
  /(?:^|\n)[ \t]*`?(WORK_NEEDS_INPUT|WORK_DELIVERED|WORK_PROGRESS)`?$/;

function workerReceipt(
  previous: WorkExecutionVersion | undefined,
  result: WorkResult,
  requireReceipt: boolean,
) {
  const summary = result.summary.trim();
  const receipt = workReceiptMarker.exec(summary);
  if (receipt) result.summary = summary.slice(0, receipt.index).trimEnd();
  if (receipt?.[1] === 'WORK_PROGRESS') return 'progress';
  if (receipt?.[1] === 'WORK_NEEDS_INPUT') return 'input';
  if (result.deliveryError) return 'input';
  if (receipt?.[1] === 'WORK_DELIVERED' && result.summary) return 'delivery';
  // Legacy first turns may deliver plain text. A blocker reply still requires a receipt
  // even if the executor has not delivered the first version yet.
  if (!previous && !requireReceipt) return receipt && !result.files?.length ? 'input' : 'delivery';

  let hasNewFile = false;
  for (const file of result.files ?? []) {
    const old = previous?.files?.find((entry) => entry.source === file.source);
    if (!old) hasNewFile = true;
    else if (old.sha256 !== file.sha256) return 'delivery';
  }
  // A link to a different file may just illustrate the executor's question.
  if (noFileEdits.test(summary) || asksForDetails.test(summary)) return 'input';
  if (result.files?.length) return hasNewFile ? 'delivery' : 'input';
  // Ordinary follow-ups can still deliver a revised text without a protocol marker.
  return requireReceipt || !result.summary.trim() ? 'input' : 'delivery';
}

export function recordWorkExecution(item: WorkItem, result: WorkResult, request?: string) {
  const executions = (item.executions ??= []);
  let run = executions.find((row) => row.resultId === result.id);
  if (!run) {
    run = {
      resultId: result.id,
      taskId: result.taskId,
      status: result.status,
      runPolicy: result.runPolicy,
      executor: result.executor,
      at: result.at,
      planVersion: result.planVersion,
      goalRevision: result.goalRevision,
    };
    // Classify once. A replay may arrive after the handoff has been replaced.
    if (result.status === 'done' && !isReviewRun(item, result.taskId)) {
      const previous = workLatestDelivery(item);
      const requireReceipt =
        (request?.includes('WORK_DELIVERED') && request.includes('WORK_NEEDS_INPUT')) ||
        (!!previous &&
          workRunQuestions(item).some((question) => question.resume?.taskId === result.taskId));
      const outcome = workerReceipt(previous, result, requireReceipt);
      if (outcome === 'input') run.needsInput = true;
      else if (outcome === 'progress') run.progressOnly = true;
      else run.deliveryVersion = (previous?.deliveryVersion ?? 0) + 1;
    }
    if (run.deliveryVersion && result.files?.length) run.files = result.files;
    executions.push(run);
  } else {
    run.planVersion ??= result.planVersion;
    run.goalRevision ??= result.goalRevision;
  }
  if (workAwaitingContinuation(run)) {
    if (run.needsInput) result.needsInput = true;
    else result.progressOnly = true;
    delete result.files;
  } else if (run.deliveryVersion) {
    // A replay cannot replace the file list bound to an existing result ID.
    result.files = run.files;
    result.deliveryVersion = run.deliveryVersion;
  }
  result.workItemId = item.id;
}

export function supplementWorkDelivery(
  data: WorkData,
  item: WorkItem,
  delivery: WorkExecutionVersion,
  result: WorkResult,
  file: WorkDeliveryFile,
) {
  const files = [...(delivery.files ?? result.files ?? [])];
  const index = files.findIndex((entry) => entry.source === file.source);
  if (index === -1) files.push(file);
  else {
    if (files[index].sha256 === file.sha256) return;
    files[index] = file;
  }
  const id = delivery.taskId + ':supplement:' + randomUUID();
  const at = Math.max(Date.now(), result.at + 1);
  const deliveryVersion = delivery.deliveryVersion! + 1;
  item.executions!.push({
    ...delivery,
    resultId: id,
    supplementOf: result.id,
    at,
    files,
    deliveryVersion,
    reviews: undefined,
  });
  // Only a delivered invitation that nobody has started may be replaced.
  // A review already in progress leaves its revised delivery to the user.
  const rule = item.handoff;
  if (
    rule?.executor === 'being' &&
    rule.status === 'started' &&
    rule.callback?.delivered &&
    !rule.callback.startedAt &&
    rule.callback.resultId === result.id &&
    item.stage === 'review' &&
    item.acceptedResultId !== result.id
  ) {
    rule.status = 'armed';
  }
  // Preserve the executor's original report. Supplements are not run completions.
  data.results.push({
    id,
    at,
    files,
    deliveryVersion,
    workItemId: item.id,
    taskId: delivery.taskId,
    executor: delivery.executor,
    status: delivery.status,
    planVersion: delivery.planVersion,
    goalRevision: delivery.goalRevision,
    runPolicy: delivery.runPolicy,
    sceneId: result.sceneId,
    summary: result.summary,
    title: result.title,
    workdir: result.workdir,
    archivedWorkdir: result.archivedWorkdir,
    read: true,
    deferCallback: true,
  });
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
  const waitingForContinuation =
    result?.status === 'done' && !!item && workRunQuestions(item).length > 0;
  let stage: WorkStage = !result
    ? 'in_progress'
    : result.status === 'done' && !workAwaitingContinuation(result) && !waitingForContinuation
      ? 'review'
      : result.status === 'cancelled'
        ? 'cancelled'
        : 'blocked';
  if (stage === 'review' && review && result && !item?.handoff?.requireHumanAcceptance) {
    const { worker, goalId } = review;
    const goal = data.goals?.find((row) => row.id === goalId);
    if (worker.goalRevision?.goalId === goalId && worker.goalRevision?.version === goal?.version) {
      const verdict = result.summary.trim().split('\n').at(-1)?.trim();
      if (
        verdict === 'WORK_REVIEW_PASS ' + worker.resultId &&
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
    setWorkStage(item, stage, stage === 'done' ? review?.worker : undefined);
  }
  if (data.blockers)
    data.blockers = data.blockers.filter(
      (row) => !(item && row.itemId === item.id) && !(result && row.taskId === result.taskId),
    );
  if (result && stage === 'blocked' && !waitingForContinuation) {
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
      reason:
        result.deliveryError ??
        (result.progressOnly
          ? t('progressOnly', { message: result.summary.trim() }).trim()
          : result.needsInput
            ? t('reworkNeedsInput', { message: result.summary.trim() }).trim()
            : result.summary || fallback[result.status as keyof typeof fallback]),
      needsInput: result.needsInput,
    });
  }
}
