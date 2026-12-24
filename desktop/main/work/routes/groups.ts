import { runGroupHint } from '../prompts';
import { groupApprovals, internalLaunches } from '../permissions';
import { t } from '../../locales/work';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { workFailureReason, type WorkItem } from '../../../shared/work/domain';
import { workRequestId } from '../../../shared/work/location';
import { AgentError } from '../../agent-bridge/protocol';
import { pendingGroupRuns, workRunGroupRuns, workRunGroupSummary } from '../run-groups';
import { launchStatus } from '../queries/tasks';
import { startItem } from '../runs/dispatch';
import type { WorkState } from '../runtime';

export async function runGroupRequest(
  ctx: WorkState,
  request: Request,
  endpoint: string,
  itemId: string,
  requestId: string | undefined,
  headers: Record<string, string>,
) {
  if (request.method === 'POST') {
    const input = await request.json().catch(() => null);
    const id = requestId ?? input?.request_id;
    const sceneId = input?.scene_id;
    if (typeof id !== 'string' || !workRequestId.test(id))
      throw new AgentError(t('parallelRequestIdRequired'), 400);
    const scene = request.headers.get('X-Work-Scene');
    if (
      typeof sceneId !== 'string' ||
      !ctx.host.sceneIds().includes(sceneId) ||
      (scene && scene !== sceneId)
    )
      throw new AgentError(t('subtaskSourceRequired'), 400);
    const runs = requestId ? undefined : workRunGroupRuns(input.runs);
    const group = await ctx.updateRequest(endpoint, request, (data) => {
      const parent = data.items.find((item) => item.id === itemId);
      if (!parent) throw new AgentError(t('workItemNotFound'), 404);
      const existing = parent.runGroups?.find((row) => row.id === id);
      if (existing) {
        if (
          existing.sceneId !== sceneId ||
          (runs &&
            JSON.stringify(existing.runs.map(({ error, ...run }) => run)) !== JSON.stringify(runs))
        )
          throw new AgentError(t('dispatchGroupConflict'), 409);
        return existing;
      }
      if (!runs) throw new AgentError(t('groupNotFound'), 404);
      if (
        runs.some(
          (run) => !data.items.some((item) => item.id === run.itemId && item.parentId === itemId),
        )
      )
        throw new AgentError(t('parallelChildrenOnly'), 400);
      const launchId =
        'group-' +
        createHash('sha256')
          .update(JSON.stringify([itemId, id]))
          .digest('hex')
          .slice(0, 32);
      const created = { id, sceneId, launchId, runs };
      (parent.runGroups ??= []).push(created);
      return created;
    });
    const key = endpoint + ':' + group.launchId;
    const state = await ctx.items.read(endpoint);
    if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
    if (!ctx.startingGroups.has(key)) {
      const children = new Map(state.items.map((item) => [item.id, item]));
      const receipt = (item: WorkItem) => launchStatus(ctx, endpoint, item, group.launchId);
      const pending = pendingGroupRuns(ctx, endpoint, children, group, !!requestId);
      const approved = groupApprovals.get(request);
      if (!pending.length)
        return Response.json(workRunGroupSummary(state, itemId, group, false, receipt), {
          headers,
        });
      ctx.startingGroups.add(key);
      void Promise.allSettled(
        pending.map(async (run) => {
          let error: string | undefined;
          try {
            const child = children.get(run.itemId);
            if (!child || child.parentId !== itemId) throw new AgentError(t('subtaskMoved'), 409);
            if (child.stage === 'done' || child.stage === 'cancelled')
              throw new AgentError(t('theSubtaskHasEnded'), 409);
            if (
              receipt(child).status !== 'unconfirmed' &&
              run.executor &&
              child.executor &&
              child.executor !== run.executor
            )
              throw new AgentError(t('subtaskExecutorMismatch'), 409);
            // A project that reappeared after review still needs its own approval.
            if (approved && !approved.includes(run.itemId))
              throw new AgentError(t('taskProjectUnavailable'), 409);
            const response = await startItem(
              ctx,
              endpoint,
              run.itemId,
              sceneId,
              AbortSignal.timeout(60_000),
              {},
              undefined,
              {
                requestId: group.launchId,
                internalOnly: internalLaunches.get(request),
                executor: run.executor,
                fallbackExecutor: run.fallbackExecutor,
                instruction: run.instruction,
              },
            );
            if (!response.ok) error = await workFailureReason(response);
          } catch (reason) {
            error = reason instanceof Error ? reason.message : String(reason);
          }
          if (error || run.error)
            await ctx.items.update(endpoint, (data) => {
              const member = data.items
                .find((item) => item.id === itemId)
                ?.runGroups?.find((row) => row.id === id)
                ?.runs.find((row) => row.itemId === run.itemId);
              if (member) member.error = error;
            });
        }),
      ).finally(() => ctx.startingGroups.delete(key));
    }
    return Response.json(
      {
        request_id: id,
        work_id: itemId,
        work_url: `beings://work/${itemId}`,
        status: 'submitted',
        next_step: runGroupHint,
      },
      { status: 202, headers },
    );
  }
  if (request.method !== 'GET' || !requestId) return new Response(null, { status: 405, headers });
  const wait = Number(new URL(request.url).searchParams.get('wait_ms') ?? 0);
  if (!Number.isInteger(wait) || wait < 0 || wait > 5000) throw new AgentError(t('waitRange'), 400);
  const deadline = Date.now() + wait;
  while (true) {
    if (ctx.current().endpoint !== endpoint) throw new AgentError(t('connectionChanged'), 409);
    const data = await ctx.items.read(endpoint);
    const group = data.items
      .find((item) => item.id === itemId)
      ?.runGroups?.find((row) => row.id === requestId);
    if (!group) throw new AgentError(t('groupNotFound'), 404);
    const summary = workRunGroupSummary(
      data,
      itemId,
      group,
      ctx.startingGroups.has(endpoint + ':' + group.launchId),
      (item) => launchStatus(ctx, endpoint, item, group.launchId),
    );
    const remaining = deadline - Date.now();
    if (summary.status !== 'running' || summary.attention || remaining <= 0)
      return Response.json(
        { ...summary, timed_out: wait > 0 && summary.status === 'running' && !summary.attention },
        { headers },
      );
    await delay(Math.min(300, remaining), undefined, { signal: request.signal });
  }
}
