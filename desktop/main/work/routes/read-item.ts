import { t } from '../../locales/work';
import { pluginWorkQuestion } from '../plugin-views';
import { workTaskRequirements } from '../../../shared/work/prompts';
import { workSubtaskProgress } from '../../../shared/work/domain';
import type { WorkData } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import type { PluginWorkTaskDetail } from '../../../../plugins/sdk';
import {
  hasWorkOutput,
  workReadDelivery,
  workReadExcerpt,
  workReadPage,
  workReadTask,
  workReadText,
} from '../reads';
import { taskReadStatuses, openBlockers, withCurrentLaunch } from '../queries/tasks';
import { runningTurnId } from '../queries/snapshot';
import { reviewDelivery } from '../queries/results';
import { recoverLaunch } from '../runs/dispatch';
import type { WorkState } from '../runtime';
import { workSourceResponse } from './results';

export async function readItem(
  ctx: WorkState,
  endpoint: string,
  data: WorkData,
  id: string,
  action: string,
  query: URLSearchParams,
  headers: Record<string, string>,
) {
  if (!action) {
    if (!id) return Response.json(data.items, { headers });
    const item = data.items.find((row) => row.id === id);
    if (!item) return Response.json({ error: t('workItemNotFound') }, { status: 404, headers });
    if (query.get('view') === 'summary') {
      const section = query.get('section');
      if (section === 'requirements') {
        const requirements = workReadText(
          'requirements',
          'requirements',
          workTaskRequirements(item),
        );
        return Response.json(workReadPage(requirements, query.get('cursor')), { headers });
      }
      const children = data.items.filter((child) => child.parentId === id);
      if (section === 'children') {
        const rows = children.map((child) => ({
          id: child.id,
          title: workReadExcerpt(child.title, 120),
          stage: child.stage,
          executor: child.executor || undefined,
          modelSelection: child.modelSelection,
        }));
        return Response.json(workReadPage(rows, query.get('cursor')), { headers });
      }
      if (section === 'subtasks') {
        const tasks = await taskReadStatuses(ctx, endpoint, children, data.results);
        const blockers = new Map(openBlockers(data).map((row) => [row.itemId, row]));
        return Response.json(
          workReadPage(
            children.map((row) =>
              workReadTask(
                withCurrentLaunch(ctx, endpoint, row),
                tasks,
                blockers.get(row.id),
                data.items,
              ),
            ),
            query.get('cursor'),
          ),
          { headers },
        );
      }
      if (section !== null || query.has('cursor'))
        throw new AgentError(t('invalidDetailSection'), 400);
      const tasks = await taskReadStatuses(ctx, endpoint, [item], data.results);
      return Response.json(
        {
          ...workReadTask(
            withCurrentLaunch(ctx, endpoint, item),
            tasks,
            openBlockers(data).find((row) => row.itemId === id),
            data.items,
          ),
          child_count: children.length,
          subtask_progress: workSubtaskProgress(data.items, item.id),
        },
        { headers },
      );
    }
    if (query.get('view') === 'source')
      return workSourceResponse(
        item.chatSource?.sceneId || item.sourceSceneId,
        item.chatSource?.seq,
        headers,
      );
    if (query.get('view') !== 'overview') return Response.json(item, { headers });
    const {
      title,
      description,
      stage,
      projectId,
      priority,
      labels,
      dueDate,
      parentId,
      updatedAt,
      specification,
      acceptanceCriteria,
      acceptedResultId,
      acceptedDeliveryVersion,
      wakeup,
    } = item;
    const delivery = reviewDelivery(item, data.results);
    return Response.json(
      {
        id,
        kind: 'item',
        title,
        dependsOn: item.dependsOn,
        description,
        stage,
        projectId,
        goalIds: item.goalIds || [],
        priority,
        labels,
        dueDate,
        parentId,
        updatedAt,
        specification,
        acceptanceCriteria,
        ...(stage === 'done' && { acceptedResultId, acceptedDeliveryVersion }),
        planVersion: item.planHistory?.at(-1)?.version || 1,
        questions: item.questions?.map(pluginWorkQuestion),
        hasSource: !!(item.chatSource || item.sourceSceneId),
        subtaskProgress: workSubtaskProgress(data.items, item.id),
        ...(delivery?.status === 'done' &&
          !delivery.deliveryError && {
            delivery: {
              resultId: delivery.id,
              deliveryVersion: delivery.deliveryVersion,
              planVersion: delivery.planVersion,
            },
          }),
        dependencyWakeupStatus: wakeup?.kind === 'dependencies' ? wakeup.status : undefined,
        ...(wakeup &&
          wakeup.kind !== 'dependencies' && {
            wakeup: {
              kind: wakeup.kind,
              status: wakeup.status,
              ...(wakeup.kind === 'task_done' && { itemId: wakeup.itemId }),
            },
          }),
      } satisfies PluginWorkTaskDetail,
      { headers },
    );
  }
  if ((action === 'runs' || action === 'results') && query.get('view') === 'summary') {
    const item = data.items.find((row) => row.id === id);
    if (!item) throw new AgentError(t('workItemNotFound'), 404);
    if (action === 'results') {
      const rows = data.results
        .filter((result) => result.workItemId === id && hasWorkOutput(result))
        .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
        .map(workReadDelivery);
      return Response.json(workReadPage(rows, query.get('cursor')), { headers });
    }
    const tasks = await taskReadStatuses(ctx, endpoint, [item], data.results, { history: true });
    const recorded = item.executions || [];
    const activeId = item.stage === 'in_progress' ? item.activeRun?.taskId : undefined;
    const active = activeId && tasks.get(activeId);
    const activeTurn =
      active && active.executor && ctx.host.bridge?.adapter(active.executor).steer
        ? await runningTurnId(ctx, active, endpoint)
        : undefined;
    const unrecorded = [
      ...new Set([...(activeId ? [activeId] : []), ...item.runIds.slice().reverse()]),
    ].filter((id) => activeId === id || !recorded.some((row) => row.taskId === id));
    const rows = [
      ...unrecorded.map((id) => {
        const task = tasks.get(id);
        return {
          id: id === activeId ? 'active:' + id : id,
          run_id: id,
          turn_id: id === activeId ? activeTurn : undefined,
          status: task?.status || (activeId === id ? 'submitted' : 'unknown'),
          executor: task?.runtimeExecutor || task?.executor || item.executor || undefined,
          reason: workReadExcerpt(task?.error, 200),
        };
      }),
      ...recorded
        .slice()
        .reverse()
        .map((run) => ({
          id: run.resultId,
          run_id: run.taskId,
          status: run.status,
          executor: run.executor,
          at: run.at,
          result_id: run.resultId,
          progress_only: run.progressOnly,
          needs_input: run.needsInput,
          no_output: run.noOutput,
          delivery_version: run.deliveryVersion,
          delivery_error: workReadExcerpt(run.deliveryError, 500),
          delivery_directory: run.deliveryDirectory,
          ...(run.resultId !== run.taskId && { turn_id: run.resultId }),
          ...(run.status !== 'done' && {
            reason: workReadExcerpt(
              data.results.find((row) => row.id === run.resultId)?.summary,
              200,
            ),
          }),
        })),
    ];
    return Response.json(workReadPage(rows, query.get('cursor')), { headers });
  }
  if (action === 'dispatch') {
    const item = data.items.find((row) => row.id === id);
    if (!item) throw new AgentError(t('workItemNotFound'), 404);
    return Response.json(
      await recoverLaunch(ctx, endpoint, item, query.get('request_id') || undefined),
      { headers },
    );
  }
  return new Response(null, { status: 405, headers });
}
