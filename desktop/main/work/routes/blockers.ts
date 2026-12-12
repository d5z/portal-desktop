import { AgentError } from '../../agent-bridge/protocol';
import { setWorkStage } from '../execution';
import { openBlockers } from '../queries/tasks';
import { startItem } from '../runs/dispatch';
import { checkClose } from '../runs/lifecycle';
import type { WorkState } from '../runtime';

export async function answerBlocker(ctx: WorkState, endpoint: string, request: Request, headers: Record<string, string>) {
  const { id, action, note = '' } = await request.json();
  if (!['retry', 'abandon', 'ignore'].includes(action) || typeof note !== 'string' || note.length > 2000)
    throw new AgentError('请选择处理方式，备注限 2000 字。', 400);
  if (ctx.answeringBlockers.has(id)) throw new AgentError('正在处理这次审批。', 409);
  ctx.answeringBlockers.add(id);
  try {
    const data = await ctx.items.read(endpoint);
    const row = openBlockers(data).find(row => row.id === id);
    if (!row || ctx.current().endpoint !== endpoint) throw new AgentError('这次审批已失效，请查看最新任务。', 409);
    if (row.checkOnly && action !== 'ignore') throw new AgentError('请先核对执行器状态。', 409);
    const item = data.items.find(item => item.id === row.itemId);
    if (action === 'retry' && !row.rule) {
      let response: Response;
      if (row.launchId && item) {
        response = await startItem(ctx, endpoint, item.id, row.sceneId, request.signal, headers, undefined, {
          ...(item.dispatch?.id === row.launchId ? { dispatchId: row.launchId } : { requestId: row.launchId }),
          executor: row.executor || undefined, instruction: [row.instruction, note.trim()].filter(Boolean).join('\n'),
        });
      } else {
        if (row.taskId?.startsWith('sub_')) {
          const ledger = await ctx.host.readTasks();
          if (ledger.endpoint !== endpoint || ledger.tasks.some(task => task.parentTaskId === row.taskId))
            throw new AgentError('执行状态已变化，请查看最新运行后再处理阻塞。', 409);
        }
        const rework = data.results.filter(result => result.taskId === row.taskId).at(-1)?.status === 'done';
        const message = [rework ? '请根据审核意见返工：\n' + row.reason : note.trim() && '请重试上一轮任务。',
          note.trim() && '补充说明：' + note.trim()].filter(Boolean).join('\n\n');
        response = await ctx.host.handle(new Request(`beings://desktop/api/subagent/tasks/${row.taskId}/${message ? 'messages' : 'retry'}`, {
          method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': row.sceneId, 'Content-Type': 'application/json' },
          body: JSON.stringify(message ? { message } : {}),
          signal: request.signal,
        }));
      }
      if (!response.ok) return response;
    }
    await ctx.items.update(endpoint, async current => {
      if ((action !== 'retry' || row.rule) && !openBlockers(current).some(entry => entry.id === id))
        throw new AgentError('这次审批已失效。', 409);
      const owner = current.items.find(item => item.id === row.itemId);
      if (owner && action === 'abandon') {
        await checkClose(ctx, endpoint, [owner], 'cancelled', current);
        setWorkStage(owner, 'cancelled');
        delete owner.dispatch;
        for (const rule of [owner.wakeup, owner.handoff]) if (rule?.status === 'armed') rule.status = 'paused';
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
      current.blockers = current.blockers?.filter(entry => entry.id !== id);
    });
    return Response.json({ id, action }, { headers });
  } finally { ctx.answeringBlockers.delete(id); }
}
