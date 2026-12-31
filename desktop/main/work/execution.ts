import { t } from '../locales/work';
import { randomUUID } from 'node:crypto';
import { unresolvedToolDenial } from '../agent-bridge/denial';
import type { SceneTask, SubagentStep } from '../../shared/subagent/tasks';
import { timeoutProgress } from '../../shared/work/view';
import {
  hasWorkChoices,
  workAwaitingContinuation,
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
import { toolInputQuestions } from './input-questions';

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
  if (
    workRunRoot(item, item.handoff?.runId) === root ||
    workRunRoot(item, item.workflow?.reviewTaskId) === root
  )
    return true;
  // Replacing an automation rule does not change the role of its earlier sessions.
  const launch = item.launches?.findLast((row) => row.taskId === root)?.recovery;
  return launch?.automatic === 'handoff' || !!launch?.workflowHandoff;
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

/** Only use a closing message as the report. Earlier text may just announce a tool call. */
export function workTurnOutput(
  task: Pick<SceneTask, 'status' | 'error' | 'executor' | 'resultPreview' | 'requestTooLarge'>,
  steps: SubagentStep[] | undefined,
): Pick<WorkResult, 'summary' | 'needsInput' | 'noOutput' | 'inputQuestions' | 'sizeFailure'> {
  if (task.status === 'timeout')
    return {
      summary: [task.error || t('runTimedOut'), timeoutProgress(steps, task.resultPreview)].join(
        '\n',
      ),
    };
  steps ??= [];
  if (task.requestTooLarge)
    return {
      summary: task.error || t('executorFailure'),
      sizeFailure:
        steps.findLast((step) => step.kind === 'tool')?.name === 'portal_file_read'
          ? 'afterRead'
          : 'model',
    };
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
  const codex = task.executor === 'codex';
  if (unresolvedToolDenial(steps))
    return { noOutput: true, summary: summary.trim() || t('noAnswerAfterToolFailure') };
  const questionTool = codex
    ? /^request_user_input(?:_async)?$/
    : /^(?:ask_question|ask_user_question|AskUserQuestion|request_user_input(?:_async)?)$/;
  const call = steps.findLast((step) => step.kind === 'tool' && questionTool.test(step.name || ''));
  if (call) {
    const reply = steps.findLast(
      (step) => step.kind === 'tool-result' && step.callId === call.callId,
    );
    if (!reply || (!codex && reply.failed)) {
      const questions = toolInputQuestions(call.input);
      const showForm = codex ? hasWorkChoices(questions) : questions.length > 0;
      return {
        needsInput: true,
        summary: questions.map((question) => question.prompt).join('\n') || summary,
        ...(showForm && { inputQuestions: questions }),
      };
    }
  }
  return { summary };
}

export function recordWorkExecution(item: WorkItem, result: WorkResult, submittedAt?: number) {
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
      deliveryDirectory: result.deliveryDirectory,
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
      const questions = workRunQuestions(item).filter((q) => q.resume?.taskId === result.taskId);
      if (questions.some((question) => question.status !== 'answered')) {
        result.needsInput = true;
        delete result.noOutput;
      }
      if (result.needsInput) run.needsInput = true;
      else if (result.noOutput) run.noOutput = true;
      else if (result.progressOnly) run.progressOnly = true;
      else if (result.deliveryError) run.deliveryError = result.deliveryError;
      else if (!isReviewRun(item, result.taskId))
        run.deliveryVersion = (workLatestDelivery(item)?.deliveryVersion ?? 0) + 1;
    }
    if ((run.deliveryVersion || run.status === 'timeout') && result.files?.length)
      run.files = result.files;
    executions.push(run);
  } else {
    run.planVersion ??= result.planVersion;
    run.goalRevision ??= result.goalRevision;
    run.deliveryDirectory ??= result.deliveryDirectory;
  }
  if (workAwaitingContinuation(run)) {
    delete result.deliveryError;
    if (run.needsInput) result.needsInput = true;
    else if (run.progressOnly) result.progressOnly = true;
    else result.noOutput = true;
    delete result.files;
  } else if (run.deliveryError) {
    result.deliveryError = run.deliveryError;
    delete result.files;
  } else if (run.status === 'timeout') {
    result.files = run.files;
  } else if (run.deliveryVersion) {
    // A replay cannot replace the file list bound to an existing result ID.
    delete result.deliveryError;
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
  const files = [...(result.files ?? delivery.files ?? [])];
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
    deliveryDirectory: result.deliveryDirectory,
    archivedWorkdir: result.archivedWorkdir,
    read: true,
    deferCallback: true,
  });
}

export function blockerReason(reason: string) {
  return reason.trim().slice(0, 2000);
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
    reason: blockerReason(blocker.reason),
    id,
    ...(questions?.length && { inputRequest: { id, questions } }),
  });
}

export function applyWorkOutcome(data: WorkData, result: WorkResult | undefined, item?: WorkItem) {
  const waitingForContinuation =
    result?.status === 'done' && !!item && workRunQuestions(item).length > 0;
  const stage: WorkStage = !result
    ? 'in_progress'
    : result.status === 'done' && !workAwaitingContinuation(result) && !waitingForContinuation
      ? result.deliveryError
        ? 'delivery_failed'
        : 'review'
      : result.status === 'cancelled'
        ? 'cancelled'
        : 'blocked';
  if (item) {
    if (
      stage === 'review' &&
      result &&
      item.handoff?.status === 'started' &&
      item.handoff.executor !== 'being' &&
      !isReviewRun(item, result.taskId)
    ) {
      item.handoff.id = randomUUID();
      item.handoff.status = 'armed';
      delete item.handoff.runId;
    }
    setWorkStage(item, stage);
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
        taskId: result.taskId,
        ...(result.taskId.startsWith('agent_') && { inputTurnId: result.id }),
        title: item?.title || result.title,
        executor: result.executor,
        sceneId: result.sceneId,
        reason: result.progressOnly
          ? t('progressOnly', { message: result.summary.trim() }).trim()
          : result.needsInput
            ? t('reworkNeedsInput', { message: result.summary.trim() }).trim()
            : result.summary.trim() ||
              (result.noOutput
                ? t('noFinalOutput')
                : fallback[result.status as keyof typeof fallback]),
        needsInput: result.needsInput,
        sizeFailure: result.sizeFailure,
      },
      result.needsInput ? result.inputQuestions : undefined,
    );
  }
}
