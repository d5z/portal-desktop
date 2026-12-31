import { t } from '../../locales/work';
import { workPlanVersionHeader, workRunExecution } from '../../../shared/work/domain';
import { withoutWorkReceiptInstructions } from '../../../shared/work/prompts';
import { AgentError } from '../../agent-bridge/protocol';
import { setWorkStage } from '../execution';
import { openBlockers } from '../queries/tasks';
import { startItem } from '../runs/dispatch';
import { checkClose } from '../runs/lifecycle';
import type { WorkState } from '../runtime';

export async function answerBlocker(
  ctx: WorkState,
  endpoint: string,
  request: Request,
  headers: Record<string, string>,
  delegated?: { id: string; action: 'retry'; answers: string[] },
) {
  const { id, action, note = '', answers } = delegated ?? (await request.json());
  if (
    !['retry', 'abandon', 'ignore'].includes(action) ||
    typeof note !== 'string' ||
    note.length > 2000
  )
    throw new AgentError(t('blockerAction'), 400);
  if (ctx.answeringBlockers.has(id)) throw new AgentError(t('approvalInProgress'), 409);
  ctx.answeringBlockers.add(id);
  try {
    const data = await ctx.items.read(endpoint);
    const row = openBlockers(data).find((row) => row.id === id);
    const scene = request.headers.get('X-Work-Scene');
    if (!row || (scene !== null && row.sceneId !== scene) || ctx.current().endpoint !== endpoint)
      throw new AgentError(t(answers === undefined ? 'approvalExpired' : 'answerChanged'), 409);
    if (row.checkOnly && action !== 'ignore')
      throw new AgentError(t('checkExecutorStatusFirst'), 409);
    if (action === 'retry' && row.sizeFailure === 'submission')
      throw new AgentError(t('editBeforeDispatch'), 409);
    let reply = note.trim();
    if (answers !== undefined) {
      const questions = row.inputRequest?.questions;
      if (!questions || action !== 'retry' || reply) throw new AgentError(t('answerChanged'), 409);
      if (
        !Array.isArray(answers) ||
        answers.length !== questions.length ||
        answers.some((value) => typeof value !== 'string' || !value.trim() || value.length > 2000)
      )
        throw new AgentError(t('answerLength'), 400);
      reply =
        questions.length === 1
          ? answers[0].trim()
          : questions
              .map(({ prompt }, index) => prompt + '\n' + answers[index].trim())
              .join('\n\n');
    }
    const item = data.items.find((item) => item.id === row.itemId);
    if (action === 'retry' && !row.rule) {
      if (row.sizeFailure && !reply) throw new AgentError(t('narrowScopeToContinue'), 400);
      if (row.needsInput && !reply) throw new AgentError(t('enterAFollowUpMessage'), 400);
      let response: Response;
      if (row.launchId && item) {
        response = await startItem(
          ctx,
          endpoint,
          item.id,
          row.sceneId,
          request.signal,
          headers,
          undefined,
          {
            ...(item.dispatch?.id === row.launchId
              ? { dispatchId: row.launchId }
              : { requestId: row.launchId }),
            executor: row.executor || undefined,
            instruction: [row.instruction, note.trim()].filter(Boolean).join('\n'),
          },
        );
      } else {
        // A native session can advance outside Work, even to another failed turn.
        const execution = item && workRunExecution(item, row.taskId);
        const previous = data.results.findLast((result) => result.taskId === row.taskId);
        const native = row.taskId?.startsWith('agent_');
        const inputTurn = native ? (execution?.resultId ?? previous?.id) : undefined;
        // Older blockers have only the execution receipt. Never substitute a
        // newer receipt when the blocker already names its original turn.
        if (native && (!inputTurn || (row.inputTurnId && inputTurn !== row.inputTurnId)))
          throw new AgentError(t('blockerStatusChanged'), 409);
        const repeat = !reply && (execution ?? previous)?.status === 'done';
        // A completed turn cannot use the failed-turn retry endpoint. An explicit
        // retry without a note resends the original request in the same session.
        let message = reply;
        if (row.taskId?.startsWith('sub_')) {
          const ledger = await ctx.host.readTasks();
          if (
            ledger.endpoint !== endpoint ||
            ledger.tasks.some((task) => task.parentTaskId === row.taskId)
          )
            throw new AgentError(t('blockerStatusChanged'), 409);
          if (repeat) {
            const task = ledger.tasks.find((task) => task.id === row.taskId);
            const [detail] = await ctx.host.readDetails(endpoint, [row.taskId]);
            message =
              task?.userMessage ||
              detail?.steps.find((step) => step.kind === 'started')?.input ||
              '';
          }
        } else if (repeat && row.taskId) {
          const [task] =
            (await ctx.host.bridge?.selectedTasks([row.taskId], { strict: true })) ?? [];
          const turn = task && (await ctx.host.bridge!.read(task)).turns?.at(-1);
          if (!turn || turn.task.id !== inputTurn)
            throw new AgentError(t('blockerStatusChanged'), 409);
          message =
            turn.task.userMessage ||
            turn.steps.find((step) => step.kind === 'started')?.input ||
            '';
        }
        if (repeat) {
          message = withoutWorkReceiptInstructions(message);
          if (!message) throw new AgentError(t('originalInstructionsMissing'), 409);
        }
        const selected = request.headers.get(workPlanVersionHeader);
        response = await ctx.host.handle(
          new Request(
            `beings://desktop/api/subagent/tasks/${row.taskId}/${message ? 'messages' : 'retry'}`,
            {
              method: 'POST',
              headers: {
                'X-Being-Endpoint': endpoint,
                'X-Work-Scene': row.sceneId,
                ...(selected !== null && { [workPlanVersionHeader]: selected }),
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ message: message || undefined, input_turn_id: inputTurn }),
              signal: request.signal,
            },
          ),
        );
      }
      if (!response.ok) return response;
    }
    await ctx.items.update(endpoint, async (current) => {
      if (
        (action !== 'retry' || row.rule) &&
        !openBlockers(current).some((entry) => entry.id === id)
      )
        throw new AgentError(t('thisApprovalExpired'), 409);
      const owner = current.items.find((item) => item.id === row.itemId);
      if (owner && action === 'abandon') {
        await checkClose(ctx, endpoint, [owner], 'cancelled', current);
        setWorkStage(owner, 'cancelled');
        delete owner.dispatch;
        for (const rule of [owner.wakeup, owner.handoff])
          if (rule?.status === 'armed') rule.status = 'paused';
      }
      if (owner && action === 'retry' && row.rule) {
        const rule = owner[row.rule]!;
        rule.status = 'armed';
        delete rule.error;
        if (row.rule === 'handoff' && owner.handoff) delete owner.handoff.callback;
        if (note.trim()) rule.instruction += '\n' + note.trim();
        if (row.rule === 'handoff') {
          setWorkStage(owner, 'review');
          if (owner.workflow) delete owner.workflow.reviewError;
        }
      }
      if (owner && reply) owner.notes.push({ text: reply, at: Date.now() });
      current.blockers = current.blockers?.filter((entry) => entry.id !== id);
    });
    return Response.json(delegated ? { status: 'answered' } : { id, action }, { headers });
  } finally {
    ctx.answeringBlockers.delete(id);
  }
}
