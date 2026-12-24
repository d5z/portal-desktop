import type { WorkProject } from '../../../shared/work/types';
import { workPageLimit, workResultFileUrl } from '../../../shared/work/location';
import { t } from '../../locales/work';
import type { SceneTask } from '../../../shared/subagent/tasks';
import {
  workQueueNotice,
  workAwaitingContinuation,
  beingReviewState,
  workDispatchStatus,
  workPrerequisites,
  workInputs,
  workReviewing,
  workCompletion,
  workPendingDependency,
  workGoalProgress,
  workReviewExecution,
  workRunExecution,
  type WorkItem,
  type WorkProjectRules,
  type WorkResult,
} from '../../../shared/work/domain';
import {
  workSplitViews,
  workSplitTarget,
  type WorkSceneProgress,
} from '../../../shared/work/split';
import type { WorkData } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { readLiveStatus } from '../../agent-bridge/registry';
import { workReadPage, workReadTask } from '../reads';
import type { WorkState } from '../runtime';

export function launchStatus(ctx: WorkState, endpoint: string, item: WorkItem, lookup?: string) {
  const launches = item.launches || [];
  const index = lookup ? launches.findIndex((row) => row.id === lookup) : launches.length - 1;
  const original = index >= 0 ? launches[index] : undefined;
  // Retrying an ID appends a fresh primary receipt after the previous fallback.
  const replacement =
    original?.fallback &&
    launches.find((row, position) => position > index && row.replaces === original.id);
  const active = ctx.startingItems.get(endpoint + ':' + item.id);
  // Preflight owns this request before the first durable launch record exists.
  const saved = replacement || original;
  const preparing =
    active && (!lookup || active === lookup) && (active !== saved?.id || saved.status === 'failed');
  const launch = preparing ? undefined : saved;
  const existing =
    (!launch && !lookup) ||
    (!replacement &&
      lookup === 'initial' &&
      (!launch || (launch.status === 'failed' && !launch.fallback?.reason)))
      ? item.runIds.at(-1)
      : undefined;
  const taskId = launch?.taskId || existing;
  const switching =
    !replacement &&
    !!launch?.fallback?.reason &&
    item.stage !== 'done' &&
    item.stage !== 'cancelled';
  const status =
    preparing || switching
      ? 'starting'
      : launch?.status === 'starting' && active !== launch.id
        ? 'unconfirmed'
        : existing
          ? 'started'
          : launch?.status || 'not_started';
  return {
    work_id: item.id,
    request_id: preparing ? active : launch?.id,
    status,
    stage: item.stage,
    task_id: preparing || switching ? undefined : taskId,
    error: launch?.error,
    executor:
      launch?.recovery?.executor ??
      (launch?.replaces
        ? launches.find((row) => row.id === launch.replaces)?.fallback?.executor
        : undefined),
    ...(status === 'queued' && { message: workQueueNotice() }),
    fallback_executor: switching ? launch?.fallback?.executor : undefined,
  };
}

export function rootTaskId(taskId: string, tasks: Map<string, SceneTask>, stopAt?: string) {
  let task = tasks.get(taskId);
  while (task?.parentTaskId && task.id !== stopAt && tasks.has(task.parentTaskId))
    task = tasks.get(task.parentTaskId);
  return task?.id || taskId;
}

export function workChildrenByParent(items: WorkItem[]) {
  const childrenByParent = new Map<string, WorkItem[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const children = childrenByParent.get(item.parentId);
    if (children) children.push(item);
    else childrenByParent.set(item.parentId, [item]);
  }
  return childrenByParent;
}

export function recordedTaskStatus(results: WorkResult[]) {
  const byTurn = new Map(results.map((row) => [row.id, row]));
  return (task: SceneTask): SceneTask => {
    const recorded = byTurn.get(task.latestTurnId || task.id);
    if (!recorded || recorded.archivedSession || (task.status !== 'unknown' && !recorded.runPolicy))
      return task;
    return {
      ...task,
      runPolicy: recorded.runPolicy,
      status: task.status === 'unknown' ? recorded.status : task.status,
    };
  };
}

// An interrupted launch stays on disk until its receipt is reconciled.
export function withCurrentLaunch(ctx: WorkState, endpoint: string, item: WorkItem): WorkItem {
  const launch = item.launches?.at(-1);
  if (
    launch?.status !== 'starting' ||
    ctx.startingItems.get(endpoint + ':' + item.id) === launch.id
  )
    return item;
  return {
    ...item,
    launches: [...item.launches!.slice(0, -1), { ...launch, status: 'unconfirmed' }],
  };
}

export function workTaskSummary(item: WorkItem, rules?: WorkProjectRules) {
  const { id, title, stage, parentId, wakeup } = item;
  const acceptedDeliveryVersion = stage === 'done' ? item.acceptedDeliveryVersion : undefined;
  return {
    id,
    title,
    stage,
    projectId: item.projectId,
    dependsOn: item.dependsOn,
    goalIds: item.goalIds || [],
    workspace: item.workspace,
    executionDirectory: item.executionDirectory,
    isolated: item.isolated,
    useWorkDirectory: item.useWorkDirectory,
    parentId: parentId || undefined,
    acceptedDeliveryVersion,
    work_url: `beings://work/${id}`,
    executor: item.executor || item.wakeup?.executor || rules?.executor || undefined,
    modelSelection: item.modelSelection,
    reviewer:
      item.handoff?.executor ||
      (!item.projectHandoffDisabled ? rules?.handoff?.executor : undefined),
    wakeup: wakeup && {
      kind: wakeup.kind,
      status: wakeup.status,
      executor: wakeup.executor,
      ...(wakeup.kind === 'task_done'
        ? { itemId: wakeup.itemId }
        : wakeup.kind === 'at'
          ? { at: wakeup.at }
          : {}),
    },
  };
}

async function internalTasks(ctx: WorkState, endpoint: string) {
  const snapshot = await readLiveStatus(ctx.host.readTasks());
  if ((snapshot && snapshot.endpoint !== endpoint) || ctx.current().endpoint !== endpoint)
    throw new AgentError(t('reloadWork'), 409);
  return snapshot?.tasks ?? [];
}

export async function taskReadStatuses(
  ctx: WorkState,
  endpoint: string,
  items: WorkItem[],
  results: WorkResult[],
  options: { history?: boolean; internal?: SceneTask[] } = {},
) {
  const ids = new Set<string>();
  const active = new Set<string>();
  for (const item of items) {
    // A new turn can reuse the previous session. Its old receipt cannot confirm it.
    if (item.activeRun && item.stage === 'in_progress') {
      active.add(item.activeRun.taskId);
      ids.add(item.activeRun.taskId);
    }
    if (options.history) {
      for (const run of item.runIds) if (!workRunExecution(item, run)) ids.add(run);
    } else {
      const latest = item.activeRun?.taskId || item.runIds.at(-1);
      if (latest && !workRunExecution(item, latest)) ids.add(latest);
    }
  }
  if (!ids.size) return new Map<string, SceneTask>();
  const nativeIds = [...ids].filter((id) => id.startsWith('agent_'));
  const [internal, external] = await Promise.all([
    ids.size > nativeIds.length ? (options.internal ?? internalTasks(ctx, endpoint)) : [],
    nativeIds.length ? ctx.host.bridge?.selectedTasks(nativeIds) : undefined,
  ]);
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('reloadWork'), 409);
  const withStatus = recordedTaskStatus(results);
  return new Map(
    [...internal, ...(external ?? [])].map((task) => [
      task.id,
      active.has(task.id) && task.status === 'unknown' ? task : withStatus(task),
    ]),
  );
}

function sceneWork(data: WorkData, projects: WorkProject[], scene: string | null) {
  const records = workSplitViews(
    data.splits?.filter((record) => record.sceneId === scene),
    data.items,
    data.goals,
  );
  const linked = new Set(records.flatMap((record) => record.targets.map((target) => target.id)));
  const goalIds = new Set(
    data.goals
      ?.filter(
        (goal) =>
          goal.sourceSceneId === scene ||
          goal.chatUpdates?.some((source) => source.sceneId === scene) ||
          linked.has(goal.id),
      )
      .map((goal) => goal.id),
  );
  const goalProjects = new Set(
    projects
      .filter((project) => project.goalId && goalIds.has(project.goalId))
      .map((project) => project.id),
  );
  const scoped = [...data.items, ...(data.goals || [])].filter(
    (row) =>
      row.sourceSceneId === scene ||
      row.chatUpdates?.some((source) => source.sceneId === scene) ||
      linked.has(row.id) ||
      ('projectId' in row &&
        (goalProjects.has(row.projectId) || row.goalIds?.some((id) => goalIds.has(id)))) ||
      ('launches' in row && row.launches?.some((run) => run.sceneId === scene)) ||
      ('dispatch' in row && row.dispatch?.sceneId === scene),
  );
  return { records, scoped };
}

export async function taskReadPage(
  ctx: WorkState,
  request: Request,
  endpoint: string,
  query: URLSearchParams,
  attentionOnly: boolean,
) {
  const scope = query.get('scope');
  const scene = request.headers.get('X-Work-Scene');
  if (scope !== null && scope !== 'all' && scope !== 'scene')
    throw new AgentError(t('scopeValue'), 400);
  if (!scene && scope !== 'all') throw new AgentError(t('scopeRequired'), 400);
  const rawLimit = query.get('limit') ?? String(workPageLimit);
  const limit = Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > workPageLimit || String(limit) !== rawLimit)
    throw new AgentError(t('workPageLimit', { max: workPageLimit }), 400);
  const data = await ctx.items.read(endpoint);
  const blockers = new Map(openBlockers(data).map((row) => [row.itemId, row]));
  let items =
    scope === 'scene'
      ? sceneWork(data, await ctx.projects.list(endpoint), scene).scoped.filter(
          (row): row is WorkItem => 'stage' in row,
        )
      : data.items;
  if (attentionOnly || !scope)
    items = items.filter((item) => item.stage !== 'done' && item.stage !== 'cancelled');
  let internal: SceneTask[] | undefined;
  if (!scope) {
    const linked = (item: WorkItem) =>
      item.sourceSceneId === scene ||
      item.chatUpdates?.some((source) => source.sceneId === scene) ||
      item.launches?.at(-1)?.sceneId === scene ||
      blockers.get(item.id)?.sceneId === scene;
    // Older Pi runs may only identify their conversation in the Pi ledger.
    // Native adapters do not own conversation associations.
    if (items.some((item) => !linked(item) && item.runIds.some((run) => run.startsWith('sub_'))))
      internal = await internalTasks(ctx, endpoint);
    const related = new Set(internal?.filter((run) => run.sceneId === scene).map((run) => run.id));
    items = items.filter((item) => linked(item) || item.runIds.some((run) => related.has(run)));
  }
  const tasks = await taskReadStatuses(ctx, endpoint, items, data.results, { internal });
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
  const rank = {
    review_permission: 0,
    answer_question: 0,
    check_dispatch: 1,
    inspect_blocker: 1,
    check_delivery: 2,
    review_delivery: 3,
  };
  const rows = items
    .map((item) =>
      workReadTask(
        withCurrentLaunch(ctx, endpoint, item),
        tasks,
        blockers.get(item.id),
        data.items,
      ),
    )
    .filter((row) => (!attentionOnly && scope !== null) || row.attention)
    .sort(
      (a, b) =>
        (a.attention ? rank[a.attention.kind] : 4) - (b.attention ? rank[b.attention.kind] : 4) ||
        b.updated_at - a.updated_at ||
        a.id.localeCompare(b.id),
    );
  const page = workReadPage(rows, query.get('cursor'), limit);
  if (!scope && !attentionOnly && !page.entries.length) {
    return {
      ...page,
      scope: 'attention',
      suggested_call: { operation: 'task.list', input: { scope: 'scene', limit } },
    };
  }
  return page;
}

export async function sceneProgress(
  ctx: WorkState,
  endpoint: string,
  scene: string | null,
): Promise<WorkSceneProgress> {
  const [data, projects] = await Promise.all([
    ctx.items.read(endpoint),
    ctx.projects.list(endpoint),
  ]);
  const byProject = new Map(projects.map((row) => [row.id, row]));
  const taskNames = new Map(data.items.map((row) => [row.id, row.title]));
  const childrenByParent = workChildrenByParent(data.items);
  const { records, scoped } = sceneWork(data, projects, scene);
  const blockers = new Map(openBlockers(data).map((row) => [row.itemId, row.reason]));
  const reviews = new Map(
    data.items
      .filter(
        (item) =>
          item.stage === 'review' ||
          item.stage === 'done' ||
          (item.stage === 'blocked' && workAwaitingContinuation(item.executions?.at(-1))),
      )
      .map((item) => [item.id, workReviewExecution(item)]),
  );
  const latest = new Map<string, WorkResult>();
  for (const result of data.results) {
    if (!result.workItemId || workAwaitingContinuation(result)) continue;
    const review = reviews.get(result.workItemId);
    if (review && result.id !== review.resultId) continue;
    const previous = latest.get(result.workItemId);
    if (
      !previous ||
      result.at > previous.at ||
      (result.at === previous.at && result.id.localeCompare(previous.id) < 0)
    )
      latest.set(result.workItemId, result);
  }
  const active = scoped.filter((row): row is WorkItem => 'stage' in row && !!row.activeRun);
  const runStatuses = await taskReadStatuses(ctx, endpoint, active, data.results).catch(
    () => new Map<string, SceneTask>(),
  );
  const targets = scoped.map((row) => {
    const result = latest.get(row.id);
    const recorded =
      'stage' in row && row.stage !== 'in_progress' && row.activeRun
        ? workRunExecution(row, row.activeRun.taskId)
        : undefined;
    const delivery = reviews.get(row.id);
    const currentPlanVersion = 'stage' in row ? (row.planHistory?.at(-1)?.version ?? 1) : undefined;
    const project = 'projectId' in row ? byProject.get(row.projectId) : undefined;
    const execution =
      'stage' in row
        ? {
            runPolicy:
              row.activeRun && !recorded
                ? runStatuses.get(row.activeRun.taskId)?.runPolicy
                : result?.runPolicy,
            branch: row.workspace?.branch,
            runId: row.activeRun && row.activeRun.taskId + ':' + (row.activeRun.submittedAt || ''),
            taskId: row.activeRun?.taskId || row.runIds.at(-1),
            waitingApproval:
              row.activeRun && runStatuses.get(row.activeRun.taskId)?.waitingApproval,
            status: row.activeRun
              ? recorded?.status ||
                runStatuses.get(row.activeRun.taskId)?.status ||
                ('unknown' as const)
              : undefined,
            relatedIds: row.runIds,
            reviewer:
              row.handoff?.executor ||
              (!row.projectHandoffDisabled ? project?.rules?.handoff?.executor : undefined),
            reviewing: workReviewing(row),
            beingReview: beingReviewState(row),
          }
        : undefined;
    const progress =
      'stage' in row
        ? { subtaskProgress: workCompletion(childrenByParent.get(row.id) || []) }
        : { progress: workGoalProgress(data.items, row.id, projects) };
    const waitingFor = 'stage' in row ? workPendingDependency(row, data.items) : undefined;
    const dispatch =
      'stage' in row ? workDispatchStatus(withCurrentLaunch(ctx, endpoint, row)) : undefined;
    const launchReferences =
      'stage' in row
        ? row.launches?.flatMap((launch) =>
            launch.sceneId === scene && launch.status === 'started' && launch.taskId
              ? [{ taskId: launch.taskId, requestId: launch.id }]
              : [],
          )
        : undefined;
    return {
      ...workSplitTarget(row),
      ...progress,
      dispatch,
      launchReferences,
      sourceSceneId: row.sourceSceneId,
      chatSource: row.chatSource,
      chatUpdates: row.chatUpdates?.filter((source) => source.sceneId === scene),
      projectId: project?.id,
      project: project?.name,
      goalId: 'projectId' in row ? project?.goalId || '' : undefined,
      goalIds: 'projectId' in row ? row.goalIds || [] : undefined,
      execution,
      parent: 'parentId' in row ? taskNames.get(row.parentId) : undefined,
      description: ('description' in row
        ? row.description || row.specification
        : row.outcome
      )?.slice(0, 600),
      criteria: row.acceptanceCriteria,
      currentPlanVersion,
      deliveryPlanVersion: delivery && (delivery.planVersion ?? 1),
      upstreamChanged:
        delivery && 'stage' in row
          ? workInputs(row, delivery.taskId, data.items).some((input) => input.changed)
          : undefined,
      unresolvedChecks: delivery?.reviews?.filter((check) => check.verdict !== 'pass').length,
      decision: blockers.get(row.id),
      questions: 'questions' in row ? row.questions : undefined,
      waitingFor,
      prerequisiteId:
        waitingFor && 'stage' in row
          ? workPrerequisites(row, data.items).find((item) => item.stage !== 'done')?.id
          : undefined,
      result: result && {
        id: result.id,
        at: result.at,
        status: result.status,
        summary: result.summary.slice(0, 1200),
        files:
          result.files?.map(({ name, path, source }, index) => ({
            name,
            path,
            source,
            snapshotUrl: workResultFileUrl(result.id, index),
          })) || [],
      },
    };
  });
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
  return { records, targets };
}

export function openBlockers(data: WorkData) {
  return (data.blockers || []).filter((row) => {
    if (row.checkOnly && row.taskId)
      return data.pending.some((pending) => pending.taskId === row.taskId);
    if (!row.itemId) return !data.pending.some((pending) => pending.taskId === row.taskId);
    const item = data.items.find((item) => item.id === row.itemId);
    if (!item || item.stage === 'done' || item.stage === 'cancelled') return false;
    if (row.rule) return item[row.rule]?.status === 'failed';
    if (row.launchId)
      return (
        item.launches?.at(-1)?.id === row.launchId &&
        item.launches.at(-1)?.status === (row.checkOnly ? 'unconfirmed' : 'failed')
      );
    return item.stage === 'blocked';
  });
}
