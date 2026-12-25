import { t } from '../../locales/work';
import { t as workText } from '../../../shared/locales/work';
import { workLatestDelivery } from '../../../shared/work/domain';
import { AgentError } from '../../agent-bridge/protocol';
import { isReviewRun, setWorkStage } from '../execution';
import { executorPrompt } from '../prompts';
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
    if (!row || ctx.current().endpoint !== endpoint)
      throw new AgentError(t(answers === undefined ? 'approvalExpired' : 'answerChanged'), 409);
    if (row.checkOnly && action !== 'ignore')
      throw new AgentError(t('checkExecutorStatusFirst'), 409);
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
              .map(({ prompt }, index) =>
                t('executorAnswer', { prompt, answer: answers[index].trim() }),
              )
              .join('\n\n');
    }
    const item = data.items.find((item) => item.id === row.itemId);
    if (action === 'retry' && !row.rule) {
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
        if (row.taskId?.startsWith('sub_')) {
          const ledger = await ctx.host.readTasks();
          if (
            ledger.endpoint !== endpoint ||
            ledger.tasks.some((task) => task.parentTaskId === row.taskId)
          )
            throw new AgentError(t('blockerStatusChanged'), 409);
        }
        const previous = data.results.findLast((result) => result.taskId === row.taskId);
        // Native clients may have advanced the same session outside Work.
        const inputTurn =
          row.inputRequest && row.taskId?.startsWith('agent_')
            ? (item?.executions?.at(-1)?.resultId ?? previous?.id)
            : undefined;
        const rework = previous?.status === 'done';
        const reviewTarget =
          item && row.taskId && isReviewRun(item, row.taskId)
            ? workLatestDelivery(item)
            : undefined;
        // i18n-ignore: Continue an unfinished turn in the original session.
        const message = reviewTarget
          ? [reply, executorPrompt.review(reviewTarget, item?.handoff?.requireHumanAcceptance)]
              .filter(Boolean)
              .join('\n\n')
          : row.needsInput || previous?.progressOnly || previous?.noOutput
            ? [reply || '请继续原任务。', workText('reworkReceipt')].join('\n\n')
            : [
                // i18n-ignore: Retry instruction sent to the original executor.
                rework
                  ? '请根据审核意见返工：\n' + row.reason
                  : note.trim() && '请重试上一轮任务。',
                // i18n-ignore: Part of the same executor instruction.
                note.trim() && '补充说明：' + note.trim(),
              ]
                .filter(Boolean)
                .join('\n\n');
        response = await ctx.host.handle(
          new Request(
            `beings://desktop/api/subagent/tasks/${row.taskId}/${message ? 'messages' : 'retry'}`,
            {
              method: 'POST',
              headers: {
                'X-Being-Endpoint': endpoint,
                'X-Work-Scene': row.sceneId,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(message ? { message, input_turn_id: inputTurn } : {}),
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
