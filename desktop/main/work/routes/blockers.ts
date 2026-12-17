import { t } from '../../locales/work';
import { t as workText } from '../../../shared/locales/work';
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
) {
  const { id, action, note = '' } = await request.json();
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
      throw new AgentError(t('approvalExpired'), 409);
    if (row.checkOnly && action !== 'ignore')
      throw new AgentError(t('checkExecutorStatusFirst'), 409);
    const item = data.items.find((item) => item.id === row.itemId);
    if (action === 'retry' && !row.rule) {
      if (row.needsInput && !note.trim()) throw new AgentError(t('enterAFollowUpMessage'), 400);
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
        const rework = previous?.status === 'done';
        // i18n-ignore: Continue after a progress-only receipt in the original session.
        const message = previous?.progressOnly
          ? [note.trim() || '请继续原任务。', workText('reworkReceipt')].join('\n\n')
          : row.needsInput
            ? note.trim() + '\n\n' + workText('reworkReceipt')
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
              body: JSON.stringify(message ? { message } : {}),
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
      if (owner && note.trim()) owner.notes.push({ text: note.trim(), at: Date.now() });
      current.blockers = current.blockers?.filter((entry) => entry.id !== id);
    });
    return Response.json({ id, action }, { headers });
  } finally {
    ctx.answeringBlockers.delete(id);
  }
}
