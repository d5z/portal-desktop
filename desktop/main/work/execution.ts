import { t } from '../locales/work';
import { randomUUID } from 'node:crypto';
import { unresolvedToolDenial } from '../agent-bridge/denial';
import type { SceneTask, SubagentStep } from '../../shared/subagent/tasks';
import {
  workAwaitingContinuation,
  workInputs,
  workLatestDelivery,
  workRunRoot,
  workRunQuestions,
  type WorkBlocker,
  type WorkDeliveryFile,
  type WorkExecutionVersion,
  type WorkInputQuestion,
  type WorkItem,
  type WorkResult,
  type WorkStage,
} from '../../shared/work/domain';
import type { WorkData } from './items';
import { textInputQuestions, toolInputQuestions } from './input-questions';

export function setWorkStage(
  item: WorkItem,
  stage: WorkStage,
  acceptance?: {
    resultId: string;
    deliveryVersion?: number;
    planVersion?: number;
    usedEarlierInputs?: boolean;
  },
) {
  item.updatedAt = Date.now();
  if (item.stage === stage) return;
  const followUp = item.handoff?.callback?.followUp;
  if (followUp && item.stage === 'review') followUp.closedAt ??= item.updatedAt;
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
  (item.stageHistory ??= []).push({
    from: item.stage,
    to: stage,
    at: item.updatedAt,
    ...(acceptance?.usedEarlierInputs && { usedEarlierInputs: true }),
  });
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
// i18n-data: A standalone denial only counts when the last tool actually failed.
const deniedOperation =
  /^(?:(?:拒绝访问|访问被拒绝|操作被拒绝?|权限不足)(?:[，,。]\s*无法(?:完成|执行|继续)(?:操作|任务)?)?|(?:access|permission) denied|operation (?:denied|rejected))[。.]?$/i;

export const workReceiptMarker =
  /(?:^|\n)[ \t]*`?(WORK_NEEDS_INPUT|WORK_DELIVERED|WORK_PROGRESS)`?$/;

/** Only a closing message can deliver work. Earlier text may just announce a tool call. */
export function workTurnOutput(
  task: Pick<SceneTask, 'status' | 'error'>,
  steps: SubagentStep[],
): Pick<WorkResult, 'summary' | 'needsInput' | 'noOutput' | 'inputQuestions'> {
  if (task.status !== 'done')
    return {
      summary:
        task.error ||
        (task.status === 'interrupted'
          ? t('interruptedCheckArtifacts')
          : steps.findLast((step) => step.kind === 'message')?.output || ''),
    };
  const last = steps.findLast(
    (step) => step.kind === 'message' || step.kind === 'tool' || step.kind === 'tool-result',
  );
  const summary = last?.kind === 'message' && last.phase !== 'commentary' ? last.output || '' : '';
  if (unresolvedToolDenial(steps, summary))
    return {
      noOutput: true,
      summary: summary.replace(workReceiptMarker, '').trim() || t('noAnswerAfterToolFailure'),
    };
  const call = steps.findLast(
    (step) =>
      step.kind === 'tool' &&
      /^(?:ask_question|ask_user_question|AskUserQuestion|request_user_input(?:_async)?)$/.test(
        step.name || '',
      ),
  );
  if (call) {
    const reply = steps.findLast(
      (step) => step.kind === 'tool-result' && step.callId === call.callId,
    );
    if (!reply || reply.failed || !reply.output?.trim()) {
      const questions = toolInputQuestions(call.input);
      return {
        needsInput: true,
        summary: questions.map((question) => question.prompt).join('\n') || summary,
        ...(questions.length && { inputQuestions: questions }),
      };
    }
  }
  if (!summary.trim() && task.error) return { noOutput: true, summary: task.error };
  const terminalTool = steps.findLast((step) => step.kind === 'tool-result');
  if (terminalTool?.failed) {
    const text = summary.trim();
    const marker = workReceiptMarker.exec(text);
    const report = marker?.[1] === 'WORK_DELIVERED' ? text.slice(0, marker.index).trim() : text;
    if (!report || deniedOperation.test(report))
      return { noOutput: true, summary: report || t('noAnswerAfterToolFailure') };
  }
  return { summary };
}

function clarification(prompt: string) {
  const choices = textInputQuestions(prompt);
  if (choices.length) return choices;
  if (prompt && prompt.length <= 1000) return [{ prompt, options: [] }];
}

function turnReceipt(
  previous: WorkExecutionVersion | undefined,
  result: WorkResult,
  requireReceipt: boolean,
) {
  const summary = result.summary.trim();
  const receipt = workReceiptMarker.exec(summary);
  if (receipt) result.summary = summary.slice(0, receipt.index).trimEnd();
  if (result.needsInput) return 'input';
  if (result.noOutput) return 'empty';
  if (receipt?.[1] === 'WORK_PROGRESS') return 'progress';
  if (receipt?.[1] === 'WORK_NEEDS_INPUT') {
    result.inputQuestions = clarification(result.summary);
    return 'input';
  }
  if (!result.summary.trim() && !result.files?.length) return 'empty';
  if (result.deliveryError) return 'input';
  if (receipt?.[1] === 'WORK_DELIVERED' && result.summary) return 'delivery';
  if (!result.files?.length && summary.includes('\n')) {
    const questions = textInputQuestions(summary, true);
    if (questions.length) {
      result.inputQuestions = questions;
      return 'input';
    }
  }
  // A legacy first-turn document can itself start with a question or request.
  if (!previous && !requireReceipt && (result.files?.length || summary.includes('\n')))
    return 'delivery';

  let hasNewFile = false;
  for (const file of result.files ?? []) {
    const old = previous?.files?.find((entry) => entry.source === file.source);
    if (!old) hasNewFile = true;
    else if (old.sha256 !== file.sha256) return 'delivery';
  }
  // A link to a different file may just illustrate the executor's question.
  if (asksForDetails.test(summary)) {
    result.inputQuestions = clarification(summary);
    return 'input';
  }
  if (previous && noFileEdits.test(summary)) return 'input';
  if (result.files?.length) return hasNewFile ? 'delivery' : 'input';
  // Ordinary follow-ups can still deliver a revised text without a protocol marker.
  return requireReceipt ? 'input' : 'delivery';
}

export function recordWorkExecution(
  item: WorkItem,
  result: WorkResult,
  request?: string,
  submittedAt?: number,
) {
  const executions = (item.executions ??= []);
  let run = executions.find((row) => row.resultId === result.id);
  if (!run) {
    const successor =
      submittedAt === undefined
        ? -1
        : executions.findIndex(
            (row) =>
              row.taskId === result.taskId &&
              row.submittedAt !== undefined &&
              row.submittedAt > submittedAt,
          );
    run = {
      submittedAt,
      resultId: result.id,
      taskId: result.taskId,
      status: result.status,
      runPolicy: result.runPolicy,
      executor: result.executor,
      at: result.at,
      planVersion: result.planVersion,
      goalRevision: result.goalRevision,
    };
    // Keep late history, but never promote an older turn over a recorded successor.
    if (successor >= 0) {
      executions.splice(successor, 0, run);
      result.workItemId = item.id;
      return;
    }
    // Classify once. A replay may arrive after the handoff has been replaced.
    if (result.status === 'done') {
      const review = isReviewRun(item, result.taskId);
      const previous = review ? undefined : workLatestDelivery(item);
      const questions = workRunQuestions(item).filter((q) => q.resume?.taskId === result.taskId);
      if (questions.some((question) => question.status !== 'answered')) {
        result.needsInput = true;
        delete result.noOutput;
      }
      const requireReceipt =
        !review &&
        ((request?.includes('WORK_DELIVERED') && request.includes('WORK_NEEDS_INPUT')) ||
          (!!previous && questions.length > 0));
      const outcome = turnReceipt(previous, result, requireReceipt);
      if (outcome === 'input') run.needsInput = true;
      else if (outcome === 'progress') run.progressOnly = true;
      else if (outcome === 'empty') run.noOutput = true;
      else if (!review) run.deliveryVersion = (previous?.deliveryVersion ?? 0) + 1;
    }
    if (run.deliveryVersion && result.files?.length) run.files = result.files;
    executions.push(run);
  } else {
    run.planVersion ??= result.planVersion;
    run.goalRevision ??= result.goalRevision;
  }
  if (workAwaitingContinuation(run)) {
    if (run.needsInput) result.needsInput = true;
    else if (run.progressOnly) result.progressOnly = true;
    else result.noOutput = true;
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
  // Preserve the executor's original report. This revision has no new completion callback.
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

export function queueBlocker(
  data: WorkData,
  blocker: Omit<WorkBlocker, 'id' | 'inputRequest'>,
  questions?: WorkInputQuestion[],
) {
  data.blockers = (data.blockers || []).filter((row) =>
    blocker.checkSubmittedAt !== undefined || row.checkSubmittedAt !== undefined
      ? row.taskId !== blocker.taskId || row.checkSubmittedAt !== blocker.checkSubmittedAt
      : blocker.itemId
        ? row.itemId !== blocker.itemId
        : row.taskId !== blocker.taskId,
  );
  const id = randomUUID();
  data.blockers.push({
    ...blocker,
    reason: blocker.reason.slice(0, 2000),
    id,
    ...(questions?.length && { inputRequest: { id, questions } }),
  });
}

/** Mutate the current WorkItems transaction. Project lookup and publication stay with WorkNetwork. */
export function applyWorkOutcome(
  data: WorkData,
  result: WorkResult | undefined,
  item: WorkItem | undefined,
  review?: { worker: WorkExecutionVersion; goalId?: string },
) {
  // Standalone sessions have no item on which to record an execution.
  if (!item && result?.status === 'done' && !result.noOutput && !result.needsInput) {
    const summary = result.summary.trim();
    const receipt = workReceiptMarker.exec(summary);
    if (receipt?.[1] === 'WORK_NEEDS_INPUT') {
      result.summary = summary.slice(0, receipt.index).trimEnd();
      result.needsInput = true;
      result.inputQuestions = clarification(result.summary);
    }
  }
  const waitingForContinuation =
    result?.status === 'done' && !!item && workRunQuestions(item).length > 0;
  let stage: WorkStage = !result
    ? 'in_progress'
    : result.status === 'done' && !workAwaitingContinuation(result) && !waitingForContinuation
      ? 'review'
      : result.status === 'cancelled'
        ? 'cancelled'
        : 'blocked';
  if (stage === 'review' && review && result && item && !item.handoff?.requireHumanAcceptance) {
    const { worker, goalId } = review;
    const goal = data.goals?.find((row) => row.id === goalId);
    if (worker.goalRevision?.goalId === goalId && worker.goalRevision?.version === goal?.version) {
      const verdict = result.summary.trim().split('\n').at(-1)?.trim();
      if (
        verdict === 'WORK_REVIEW_PASS ' + worker.resultId &&
        !worker.reviews?.some((check) => check.verdict !== 'pass') &&
        !workInputs(item, worker.taskId, data.items).some((input) => input.changed)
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
      (row) =>
        row.checkSubmittedAt !== undefined ||
        (!(item && row.itemId === item.id) && !(result && row.taskId === result.taskId)),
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
    // Only a revision verdict sends work back to its author. Finish an incomplete review in place.
    const retryWorker = workAwaitingContinuation(result) ? undefined : review?.worker;
    const fallback = {
      budget_exhausted: t('runBudgetExhausted'),
      timeout: t('runTimedOut'),
      interrupted: t('runInterrupted'),
      failed: t('executorFailure'),
    };
    queueBlocker(
      data,
      {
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
              : result.summary.trim() ||
                (result.noOutput
                  ? t('noFinalOutput')
                  : fallback[result.status as keyof typeof fallback])),
        needsInput: result.needsInput,
      },
      result.needsInput && !result.deliveryError ? result.inputQuestions : undefined,
    );
  }
}
