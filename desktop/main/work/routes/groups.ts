import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { workFailureReason, type WorkItem } from '../../../shared/work/domain';
import { AgentError } from '../../agent-bridge/protocol';
import { workRunGroupId, workRunGroupRuns, workRunGroupSummary } from '../run-groups';
import { launchStatus, startItem } from '../runs/dispatch';
import type { WorkState } from '../runtime';

export async function runGroupRequest(ctx: WorkState, request: Request, endpoint: string, itemId: string, requestId: string | undefined, headers: Record<string, string>) {
  if (request.method === 'POST') {
    const input = await request.json().catch(() => null);
    const id = requestId ?? input?.request_id;
    const sceneId = input?.scene_id;
    if (typeof id !== 'string' || !workRunGroupId.test(id)) throw new AgentError('并行派发需要有效的 request_id。', 400);
    const scene = request.headers.get('X-Work-Scene');
    if (typeof sceneId !== 'string' || !ctx.host.sceneIds().includes(sceneId) || (scene && scene !== sceneId))
      throw new AgentError('请使用当前对话派发子任务。', 400);
    const runs = requestId ? undefined : workRunGroupRuns(input.runs);
    request.signal.throwIfAborted();
    const group = await ctx.items.update(endpoint, data => {
      const parent = data.items.find(item => item.id === itemId);
      if (!parent) throw new AgentError('工作不存在。', 404);
      const existing = parent.runGroups?.find(row => row.id === id);
      if (existing) {
        if (existing.sceneId !== sceneId || (runs && JSON.stringify(existing.runs.map(({ error, ...run }) => run)) !== JSON.stringify(runs)))
          throw new AgentError('此 request_id 已用于另一组派发，请使用原参数或新的 ID。', 409);
        return existing;
      }
      if (!runs) throw new AgentError('找不到该组并行派发。', 404);
      if (runs.some(run => !data.items.some(item => item.id === run.itemId && item.parentId === itemId)))
        throw new AgentError('只能并行派发当前事项的直接子任务。', 400);
      const launchId = 'group-' + createHash('sha256').update(JSON.stringify([itemId, id])).digest('hex').slice(0, 32);
      const created = { id, sceneId, launchId, runs };
      (parent.runGroups ??= []).push(created);
      return created;
    });
    const key = endpoint + ':' + group.launchId;
    const state = await ctx.items.read(endpoint);
    if (ctx.current().endpoint !== endpoint) throw new AgentError('Being 已切换，请重试。', 409);
    if (!ctx.startingGroups.has(key)) {
      const children = new Map(state.items.map(item => [item.id, item]));
      const receipt = (item: WorkItem) => launchStatus(ctx, endpoint, item, group.launchId);
      const pending = group.runs.filter(run => {
        const child = children.get(run.itemId);
        const status = child && receipt(child).status;
        return requestId ? status === 'not_started' && !run.error : status !== 'started' && status !== 'starting' && status !== 'queued';
      });
      if (!pending.length) return Response.json(workRunGroupSummary(state, itemId, group, false, receipt), { headers });
      ctx.startingGroups.add(key);
      void Promise.allSettled(pending.map(async run => {
        let error: string | undefined;
        try {
          const child = children.get(run.itemId);
          if (!child || child.parentId !== itemId)
            throw new AgentError('子任务已移除或移动。', 409);
          if (child.stage === 'done' || child.stage === 'cancelled')
            throw new AgentError('子任务已结束。', 409);
          if (receipt(child).status !== 'unconfirmed' && run.executor && child.executor && child.executor !== run.executor)
            throw new AgentError('派发执行器与子任务当前配置不一致，请先更新子任务。', 409);
          const response = await startItem(ctx, endpoint, run.itemId, sceneId, AbortSignal.timeout(60_000), {}, undefined,
            { requestId: group.launchId, executor: run.executor, fallbackExecutor: run.fallbackExecutor, instruction: run.instruction });
          if (!response.ok) error = await workFailureReason(response);
        } catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
        if (error || run.error) await ctx.items.update(endpoint, data => {
          const member = data.items.find(item => item.id === itemId)?.runGroups?.find(row => row.id === id)?.runs.find(row => row.itemId === run.itemId);
          if (member) member.error = error;
        });
      })).finally(() => ctx.startingGroups.delete(key));
    }
    return Response.json({ request_id: id, work_id: itemId, work_url: `beings://work/${itemId}`,
      status: 'submitted', next_step: '用 portal_work run.group 读取同一 request_id 的子任务运行和交付。' }, { status: 202, headers });
  }
  if (request.method !== 'GET' || !requestId) return new Response(null, { status: 405, headers });
  const wait = Number(new URL(request.url).searchParams.get('wait_ms') ?? 0);
  if (!Number.isInteger(wait) || wait < 0 || wait > 5000) throw new AgentError('wait_ms 必须为 0 到 5000 的整数。', 400);
  const deadline = Date.now() + wait;
  while (true) {
    if (ctx.current().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
    const data = await ctx.items.read(endpoint);
    const group = data.items.find(item => item.id === itemId)?.runGroups?.find(row => row.id === requestId);
    if (!group) throw new AgentError('找不到该组并行派发。', 404);
    const summary = workRunGroupSummary(data, itemId, group, ctx.startingGroups.has(endpoint + ':' + group.launchId),
      item => launchStatus(ctx, endpoint, item, group.launchId));
    const remaining = deadline - Date.now();
    if (summary.status !== 'running' || summary.attention || remaining <= 0)
      return Response.json({ ...summary, timed_out: wait > 0 && summary.status === 'running' && !summary.attention }, { headers });
    await delay(Math.min(300, remaining), undefined, { signal: request.signal });
  }
}
