import { t } from '../../locales/work';
import type { SceneTask } from '../../../shared/subagent/tasks';
import {
  workBlockingQuestion,
  workGoalRevision,
  workPlanVersionHeader,
  workPlanVersionToken,
  workQuestionMatchesRun,
  workRunExecution,
  workRunQuestions,
  type WorkGoal,
  type WorkItem,
} from '../../../shared/work/domain';
import { nativeSourceScenes, type PendingWorkResult } from '../items';
import { AgentError, workTurnChanged } from '../../agent-bridge/protocol';
import type { AgentTurn } from '../../agent-bridge/types';
import { applyWorkOutcome, isReviewRun, recordWorkExecution, setContinuedRun } from '../execution';
import { requireCollectedRun } from './lifecycle';
import { bindDeliveryDirectory, planDeliveryDirectory } from './output';
import type { RunVersions, WorkState } from '../runtime';
import type { RunSubmission } from './requests';
import { followUpBytes, sessionPromptError } from '../../../shared/work/attachments';
import { timeoutFileHint, withoutWorkOutputDirectory } from '../../../shared/work/prompts';
import { executorPrompt } from '../prompts';

export function pendingTurn(root: string, turn: AgentTurn) {
  return 'turnId' in turn
    ? { expectedTurn: root + ':' + turn.turnId, runPolicy: turn.runPolicy }
    : { requestId: turn.requestId, runPolicy: turn.runPolicy };
}

export function deferContinuationCallback(owner?: WorkItem) {
  return (
    owner?.notifyBeing === false ||
    (owner?.handoff?.executor === 'being' && ['armed', 'started'].includes(owner.handoff.status))
  );
}

export async function recordContinuation(
  ctx: WorkState,
  endpoint: string,
  root: string,
  taskId: string,
  { planVersion, goalRevision, deliveryDirectory }: RunVersions,
  pending?: PendingWorkResult,
  submission?: RunSubmission,
) {
  await ctx.items.update(endpoint, (data) => {
    submission?.record(data, taskId, true, pending?.expectedTurn);
    const item = data.items.find((row) => row.runIds.includes(root));
    if (data.blockers)
      data.blockers = data.blockers.filter(
        (row) =>
          row.checkSubmittedAt !== undefined ||
          (!(item && row.itemId === item.id) && row.taskId !== root && row.taskId !== taskId),
      );
    if (pending)
      data.pending.push({
        ...pending,
        deferCallback: deferContinuationCallback(item),
        planVersion,
        goalRevision,
        deliveryDirectory,
        sceneId: nativeSourceScenes(data).get(taskId) || pending.sceneId,
      });
    if (!item) return;
    if (deliveryDirectory)
      bindDeliveryDirectory(item, deliveryDirectory, pending ? undefined : taskId);
    if (taskId !== root) (item.runRoots ??= {})[taskId] = root;
    if (!pending && planVersion) (item.runPlans ??= {})[taskId] = planVersion;
    if (!pending && goalRevision) (item.runGoals ??= {})[taskId] = goalRevision;
    setContinuedRun(item, { taskId, submittedAt: pending?.submittedAt, deliveryDirectory });
    const outcome = pending ? undefined : data.results.find((result) => result.taskId === taskId);
    if (outcome) {
      outcome.planVersion ??= planVersion;
      outcome.goalRevision ??= goalRevision;
      outcome.deliveryDirectory ??= deliveryDirectory;
      recordWorkExecution(item, outcome);
    }
    applyWorkOutcome(data, outcome, item);
  });
}

interface Continuation {
  owner?: WorkItem;
  goal?: WorkGoal;
  answers?: string;
  pendingPlanVersion?: number;
}

export async function withContinuation<T>(
  ctx: WorkState,
  endpoint: string,
  root: string,
  submit: (continuation: Continuation) => Promise<T>,
  resume?: { id: string; taskId: string; sceneId: string | null },
) {
  const owner = await requireCollectedRun(ctx, endpoint, root);
  const question = resume && owner?.questions?.find((row) => row.id === resume.id);
  if (
    resume &&
    (!owner ||
      owner.stage === 'done' ||
      owner.stage === 'cancelled' ||
      question?.status !== 'answered' ||
      !question.resume ||
      question.resume.taskId !== resume.taskId ||
      question.resume.sceneId !== resume.sceneId ||
      !workQuestionMatchesRun(owner, question.resume))
  )
    throw new AgentError(t('answerChanged'), 409);
  if (!owner) return submit({});
  if (workBlockingQuestion(owner)) throw new AgentError(t('blockingAnswerRequired'), 409);
  if (owner.workflow && !owner.workflow.callback)
    throw new AgentError(t('continuationDuringReview'), 409);
  const key = endpoint + ':' + owner.id;
  if (ctx.startingItems.has(key)) throw new AgentError(t('startingFollowUp'), 409);
  ctx.startingItems.set(key, undefined);
  try {
    const [projects, data] = await Promise.all([
      ctx.projects.list(endpoint),
      ctx.items.readAfterWrites(endpoint),
    ]);
    const current = data.items.find((item) => item.id === owner.id);
    if (!current || current.planHistory?.at(-1)?.version !== owner.planHistory?.at(-1)?.version)
      throw new AgentError(t('goalOrRequirementsChanged'), 409);
    const project = projects.find((row) => row.id === owner.projectId);
    const answers =
      question &&
      workRunQuestions(owner)
        .filter((row) => row.status === 'answered')
        .map((row) => row.prompt + '\n' + row.answer)
        .join('\n\n');
    // A native turn can finish before the collector has recorded its execution.
    const active = current.activeRun;
    const pending =
      active?.taskId === root &&
      data.pending.findLast(
        (row) =>
          row.taskId === root &&
          (active.submittedAt === undefined || row.submittedAt === active.submittedAt),
      );
    return await submit({
      owner: current,
      goal: data.goals?.find((goal) => goal.id === project?.goalId),
      answers,
      pendingPlanVersion: pending ? pending.planVersion : undefined,
    });
  } finally {
    ctx.startingItems.delete(key);
  }
}

export function continuationVersions({ owner, goal }: Continuation, request: Request): RunVersions {
  const selected = request.headers.get(workPlanVersionHeader);
  const planVersion = owner ? owner.planHistory?.at(-1)?.version || 1 : undefined;
  if (selected !== null && (!planVersion || selected !== workPlanVersionToken(planVersion, goal)))
    throw new AgentError(t('goalOrRequirementsChanged'), 409);
  return { planVersion, goalRevision: workGoalRevision(goal) };
}

export async function followUpMessage(
  ctx: WorkState,
  endpoint: string,
  { owner, answers, pendingPlanVersion }: Continuation,
  taskId: string,
  message: string | unknown[],
) {
  // Native composers may send only attachments. Keep their order and existing text ranges.
  const parts = typeof message === 'string' ? undefined : message;
  const blocks = parts?.filter(
    (part): part is { type: 'text'; text: string } =>
      !!part &&
      typeof part === 'object' &&
      'type' in part &&
      part.type === 'text' &&
      'text' in part &&
      typeof part.text === 'string',
  );
  const last = blocks?.at(-1);
  let text = typeof message === 'string' ? message : (last?.text ?? '');
  if (answers) text = `${answers}\n\n${text}`;
  const hasInput = !!parts || !!text.trim();
  // Pi continues a child task, while native sessions reuse the same task ID across turns.
  const run = owner && workRunExecution(owner, taskId);
  const previous = pendingPlanVersion ?? run?.planVersion ?? owner?.runPlans?.[taskId];
  const plan = hasInput ? owner?.planHistory?.at(-1) : undefined;
  const updated = plan && plan.version !== (previous ?? 1);
  const review = owner && isReviewRun(owner, taskId);
  const output =
    owner && hasInput && !review
      ? await planDeliveryDirectory(ctx.projectDirectory, endpoint, owner.id)
      : undefined;
  if (output) text = withoutWorkOutputDirectory(text);
  if (updated) text += '\n\n' + executorPrompt.updatedPlan(plan, !!review);
  const drafts = output && !pendingPlanVersion && run?.status === 'timeout' && run.files;
  if (drafts && drafts.length)
    text += timeoutFileHint + JSON.stringify(drafts.map((file) => file.path));
  if (output) text += output.prompt;
  // Unchanged native turns retain their executor's existing prompt limits.
  if (!parts || updated || drafts) {
    const bytes =
      Buffer.byteLength(text) +
      (blocks?.slice(0, -1).reduce((sum, block) => sum + Buffer.byteLength(block.text), 0) ?? 0);
    const error = sessionPromptError('messages', bytes);
    if (error)
      throw new AgentError(
        updated
          ? t('dispatchTooLong', { limit: followUpBytes, excess: bytes - followUpBytes })
          : error,
        400,
      );
  }
  if (parts && (output || updated)) {
    if (last) last.text = text;
    else parts.push({ type: 'text', text });
  }
  return { text, deliveryDirectory: await output?.create() };
}

export async function continueNative(
  ctx: WorkState,
  endpoint: string,
  task: SceneTask,
  sceneId: string,
  message: string,
  request: Request,
  options: {
    retryTurnId?: string;
    inputTurnId?: string;
    questionId?: string;
    submission?: RunSubmission;
    fileReceipts?: unknown;
  },
) {
  const { retryTurnId, questionId, submission, fileReceipts } = options;
  await withContinuation(
    ctx,
    endpoint,
    task.id,
    async (continuation) => {
      const { owner } = continuation;
      // A saved answer belongs to the collected execution, even when the caller
      // only supplied question_id and the native session has since advanced.
      const inputTurnId =
        questionId && owner ? workRunExecution(owner, task.id)?.resultId : options.inputTurnId;
      if (
        questionId &&
        (!inputTurnId || (options.inputTurnId && options.inputTurnId !== inputTurnId))
      )
        throw workTurnChanged(t('answerChanged'));
      const versions: RunVersions = retryTurnId
        ? owner?.executions?.find(
            (run) => run.taskId === task.id && run.resultId === retryTurnId,
          ) || {}
        : continuationVersions(continuation, request);
      if (!retryTurnId) {
        const prompt = await followUpMessage(ctx, endpoint, continuation, task.id, message);
        message = prompt.text;
        versions.deliveryDirectory = prompt.deliveryDirectory;
      }
      ctx.checkRequest(endpoint, request.signal);
      const submittedAt = Date.now();
      const turn = await ctx.uploads.submit(
        endpoint,
        sceneId,
        task.runtimeExecutor || task.executor!,
        fileReceipts,
        (files) => {
          const target = retryTurnId ?? (inputTurnId ? { inputTurnId } : undefined);
          return ctx.host.bridge!.send(
            task,
            message,
            target,
            files,
            submission?.admit ?? (() => ctx.checkRequest(endpoint, request.signal)),
          );
        },
      );
      const pending = {
        taskId: task.id,
        sceneId,
        message,
        submittedAt,
        ...(turn && pendingTurn(task.id, turn)),
      };
      await recordContinuation(ctx, endpoint, task.id, task.id, versions, pending, submission);
    },
    questionId === undefined
      ? undefined
      : { id: questionId, taskId: task.id, sceneId: request.headers.get('X-Work-Scene') },
  );
}
