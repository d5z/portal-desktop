import type { SceneTask } from '../../../shared/subagent';
import { workBlockingQuestion, workGoalRevision, workPlanVersionHeader, workPlanVersionToken, workQuestionMatchesRun, workRunQuestions, type WorkGoal, type WorkItem } from '../../../shared/work/domain';
import { nativeSourceScenes, type PendingWorkResult } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import type { AgentTurn } from '../../agent-bridge/types';
import { recordWorkExecution, setContinuedRun } from '../execution';
import { applyRunOutcome, requireCollectedRun } from './lifecycle';
import type { RunVersions, WorkState } from '../runtime';

export async function recordContinuation(ctx: WorkState, endpoint: string, root: string, taskId: string, { planVersion, goalRevision }: RunVersions, pending?: PendingWorkResult) {
  await ctx.items.update(endpoint, async data => {
    const item = data.items.find(row => row.runIds.includes(root));
    if (data.blockers) data.blockers = data.blockers.filter(row => !(item && row.itemId === item.id) && row.taskId !== root && row.taskId !== taskId);
    if (pending) data.pending.push({ ...pending, planVersion, goalRevision, sceneId: nativeSourceScenes(data).get(taskId) || pending.sceneId });
    if (!item) return;
    if (taskId !== root) (item.runRoots ??= {})[taskId] = root;
    if (!pending && planVersion) (item.runPlans ??= {})[taskId] = planVersion;
    if (!pending && goalRevision) (item.runGoals ??= {})[taskId] = goalRevision;
    setContinuedRun(item, { taskId, submittedAt: pending?.submittedAt });
    const outcome = pending ? undefined : data.results.find(result => result.taskId === taskId);
    if (outcome) {
      outcome.planVersion ??= planVersion;
      outcome.goalRevision ??= goalRevision;
      recordWorkExecution(item, outcome);
    }
    await applyRunOutcome(ctx, endpoint, data, outcome, item);
  });
}

export async function withContinuation<T>(ctx: WorkState, endpoint: string, root: string, submit: (owner?: WorkItem, goal?: WorkGoal, answers?: string) => Promise<T>,
  resume?: { id: string; taskId: string; sceneId: string | null }) {
  const owner = await requireCollectedRun(ctx, endpoint, root);
  const question = resume && owner?.questions?.find(row => row.id === resume.id);
  if (resume && (!owner || owner.stage === 'done' || owner.stage === 'cancelled' || question?.status !== 'answered' ||
      !question.resume || question.resume.taskId !== resume.taskId || question.resume.sceneId !== resume.sceneId || !workQuestionMatchesRun(owner, question.resume)))
    throw new AgentError('答复或原执行会话已变化，请先核对事项。', 409);
  if (!owner) return submit();
  if (workBlockingQuestion(owner)) throw new AgentError('请先答复当前执行的阻塞问题。', 409);
  if (owner.workflow && !owner.workflow.callback) throw new AgentError('任务正在编排中，请等执行和审核结束后续聊。', 409);
  const key = endpoint + ':' + owner.id;
  if (ctx.startingItems.has(key)) throw new AgentError('工作正在启动，请稍后续聊。', 409);
  ctx.startingItems.set(key, undefined);
  try {
    const [projects, data] = await Promise.all([ctx.projects.list(endpoint), ctx.items.read(endpoint)]);
    const project = projects.find(row => row.id === owner.projectId);
    const answers = question && workRunQuestions(owner).filter(row => row.status === 'answered')
      .map(row => `用户对「${row.prompt}」的答复：${row.answer}`).join('\n\n');
    return await submit(owner, data.goals?.find(goal => goal.id === project?.goalId), answers);
  }
  finally { ctx.startingItems.delete(key); }
}

export function continuationVersions(owner: WorkItem | undefined, goal: WorkGoal | undefined, request: Request): RunVersions {
  const selected = request.headers.get(workPlanVersionHeader);
  const planVersion = owner ? owner.planHistory?.at(-1)?.version || 1 : undefined;
  if (selected !== null && (!planVersion || selected !== workPlanVersionToken(planVersion, goal))) throw new AgentError('目标或任务要求已更新，请同步后重试。', 409);
  return { planVersion, goalRevision: workGoalRevision(goal) };
}

export async function continueNative(ctx: WorkState, endpoint: string, task: SceneTask, sceneId: string, message: string, request: Request, retryTurnId?: string, questionId?: string) {
  await withContinuation(ctx, endpoint, task.id, async (owner, goal, answers) => {
    const versions = retryTurnId ? owner?.executions?.filter(run => run.taskId === task.id).at(-1) || {} : continuationVersions(owner, goal, request);
    if (answers) message = `${answers}\n\n${message}`;
    if (!retryTurnId && Buffer.byteLength(message) > 16000) throw new AgentError('续聊内容过长，请缩短后重试。', 400);
    const submittedAt = Date.now();
    const turn: AgentTurn | void = await ctx.host.bridge!.send(task, message, retryTurnId);
    const pending = {
      taskId: task.id, sceneId, message, submittedAt,
      ...(turn && ('turnId' in turn ? { expectedTurn: task.id + ':' + turn.turnId } : { requestId: turn.requestId })),
    };
    await recordContinuation(ctx, endpoint, task.id, task.id, versions, pending);
  }, questionId === undefined ? undefined : { id: questionId, taskId: task.id, sceneId: request.headers.get('X-Work-Scene') });
}
