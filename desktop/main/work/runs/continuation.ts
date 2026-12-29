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
import { sessionPromptError } from '../../../shared/work/attachments';
import { withoutWorkOutputDirectory } from '../../../shared/work/prompts';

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

export async function withContinuation<T>(
  ctx: WorkState,
  endpoint: string,
  root: string,
  submit: (owner?: WorkItem, goal?: WorkGoal, answers?: string) => Promise<T>,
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
  if (!owner) return submit();
  if (workBlockingQuestion(owner)) throw new AgentError(t('blockingAnswerRequired'), 409);
  if (owner.workflow && !owner.workflow.callback)
    throw new AgentError(t('continuationDuringReview'), 409);
  const key = endpoint + ':' + owner.id;
  if (ctx.startingItems.has(key)) throw new AgentError(t('startingFollowUp'), 409);
  ctx.startingItems.set(key, undefined);
  try {
    const [projects, data] = await Promise.all([
      ctx.projects.list(endpoint),
      ctx.items.read(endpoint),
    ]);
    const project = projects.find((row) => row.id === owner.projectId);
    const answers =
      question &&
      workRunQuestions(owner)
        .filter((row) => row.status === 'answered')
        .map((row) => row.prompt + '\n' + row.answer)
        .join('\n\n');
    return await submit(
      owner,
      data.goals?.find((goal) => goal.id === project?.goalId),
      answers,
    );
  } finally {
    ctx.startingItems.delete(key);
  }
}

export function continuationVersions(
  owner: WorkItem | undefined,
  goal: WorkGoal | undefined,
  request: Request,
): RunVersions {
  const selected = request.headers.get(workPlanVersionHeader);
  const planVersion = owner ? owner.planHistory?.at(-1)?.version || 1 : undefined;
  if (selected !== null && (!planVersion || selected !== workPlanVersionToken(planVersion, goal)))
    throw new AgentError(t('goalOrRequirementsChanged'), 409);
  return { planVersion, goalRevision: workGoalRevision(goal) };
}

export function planContinuationOutput(
  ctx: WorkState,
  endpoint: string,
  owner: WorkItem | undefined,
  root: string,
) {
  if (owner && !isReviewRun(owner, root))
    return planDeliveryDirectory(ctx.projectDirectory, endpoint, owner.id);
}

export async function followUpMessage(
  ctx: WorkState,
  endpoint: string,
  owner: WorkItem | undefined,
  root: string,
  message: string,
  answers?: string,
) {
  let text = answers ? `${answers}\n\n${message}` : message;
  const output = text.trim() ? await planContinuationOutput(ctx, endpoint, owner, root) : undefined;
  if (output) text = withoutWorkOutputDirectory(text) + output.prompt;
  const error = sessionPromptError('messages', Buffer.byteLength(text));
  if (error) throw new AgentError(error, 400);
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
    async (owner, goal, answers) => {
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
        : continuationVersions(owner, goal, request);
      if (!retryTurnId) {
        const prompt = await followUpMessage(ctx, endpoint, owner, task.id, message, answers);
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
