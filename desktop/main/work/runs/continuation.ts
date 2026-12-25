import { t } from '../../locales/work';
import type { SceneTask } from '../../../shared/subagent/tasks';
import {
  workBlockingQuestion,
  workGoalRevision,
  workPlanVersionHeader,
  workPlanVersionToken,
  workQuestionMatchesRun,
  workRunQuestions,
  type WorkGoal,
  type WorkItem,
} from '../../../shared/work/domain';
import { nativeSourceScenes, type PendingWorkResult } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import type { AgentTurn } from '../../agent-bridge/types';
import { recordWorkExecution, setContinuedRun } from '../execution';
import { applyRunOutcome, requireCollectedRun } from './lifecycle';
import type { RunVersions, WorkState } from '../runtime';
import type { RunSubmission } from './requests';
import { sessionPromptError } from '../../../shared/work/attachments';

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
  { planVersion, goalRevision }: RunVersions,
  pending?: PendingWorkResult,
  submission?: RunSubmission,
) {
  await ctx.items.update(endpoint, async (data) => {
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
        sceneId: nativeSourceScenes(data).get(taskId) || pending.sceneId,
      });
    if (!item) return;
    if (taskId !== root) (item.runRoots ??= {})[taskId] = root;
    if (!pending && planVersion) (item.runPlans ??= {})[taskId] = planVersion;
    if (!pending && goalRevision) (item.runGoals ??= {})[taskId] = goalRevision;
    setContinuedRun(item, { taskId, submittedAt: pending?.submittedAt });
    const outcome = pending ? undefined : data.results.find((result) => result.taskId === taskId);
    if (outcome) {
      outcome.planVersion ??= planVersion;
      outcome.goalRevision ??= goalRevision;
      recordWorkExecution(item, outcome);
    }
    await applyRunOutcome(ctx, endpoint, data, outcome, item);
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
        .map(
          (row) =>
            // i18n-ignore: Resume the original conversation with the recorded answer.
            `用户对「${row.prompt}」的答复：${row.answer}`,
        )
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

export function followUpMessage(message: string, answers?: string) {
  const text = answers ? `${answers}\n\n${message}` : message;
  const error = sessionPromptError('messages', Buffer.byteLength(text));
  if (error) throw new AgentError(error, 400);
  return text;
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
      const versions = retryTurnId
        ? owner?.executions?.filter((run) => run.taskId === task.id).at(-1) || {}
        : continuationVersions(owner, goal, request);
      if (!retryTurnId) message = followUpMessage(message, answers);
      ctx.checkRequest(endpoint, request.signal);
      const submittedAt = Date.now();
      const turn = await ctx.uploads.submit(
        endpoint,
        sceneId,
        task.runtimeExecutor || task.executor!,
        fileReceipts,
        async (files) => {
          await submission?.admit();
          return ctx.host.bridge!.send(task, message, retryTurnId, files);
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
