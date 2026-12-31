import type { WorkProject } from '../../../shared/work/types';
import { workChildrenByParent } from '../../../shared/work/plan';
import { workPageLimit, workResultFileUrl } from '../../../shared/work/location';
import { t } from '../../locales/work';
import type { SceneTask } from '../../../shared/subagent/tasks';
import {
  workAwaitingContinuation,
  beingReviewState,
  workDispatchStatus,
  workPrerequisites,
  workInputs,
  workReviewing,
  workCompletion,
  workPendingDependency,
  workPlanVersionToken,
  workRunCheckReason,
  workGoalProgress,
  workReviewExecution,
  workRunExecution,
  type WorkBlocker,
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

export function awaitingResult(
  item: WorkItem,
  data: WorkData,
  resultsById?: ReadonlyMap<string, WorkResult>,
) {
  const active = item.activeRun;
  return (
    active &&
    (active.taskId.startsWith('agent_')
      ? data.pending.some(
          (row) =>
            row.taskId === active.taskId &&
            (active.submittedAt === undefined || row.submittedAt === active.submittedAt),
        )
      : !(
          resultsById?.has(active.taskId) ??
          data.results.some((row) => row.taskId === active.taskId)
        ))
  );
}

export function workStageLocked(
  ctx: WorkState,
  endpoint: string,
  item: WorkItem,
  data: WorkData,
  resultsById?: ReadonlyMap<string, WorkResult>,
) {
  const launch = item.launches?.at(-1);
  return (
    ctx.startingItems.has(endpoint + ':' + item.id) ||
    launch?.status === 'starting' ||
    launch?.status === 'unconfirmed' ||
    !!awaitingResult(item, data, resultsById)
  );
}

export function rootTaskId(taskId: string, tasks: Map<string, SceneTask>, stopAt?: string) {
  let task = tasks.get(taskId);
  while (task?.parentTaskId && task.id !== stopAt && tasks.has(task.parentTaskId))
    task = tasks.get(task.parentTaskId);
  return task?.id || taskId;
}

export function recordedTaskStatus(results: WorkResult[]) {
  const byTurn = new Map(results.map((row) => [row.id, row]));
  return (task: SceneTask): SceneTask => {
    const recorded = byTurn.get(task.latestTurnId || task.id);
    if (!recorded || (task.status !== 'unknown' && !recorded.runPolicy)) return task;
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
    ctx.startingItems.get(endpoint + ':' + item.id)?.id === launch.id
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
    deliveryDirectory: item.deliveryDirectory,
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
    answer_question: 0,
    answer_executor: 0,
    check_dispatch: 1,
    check_dependency: 1,
    check_run: 1,
    inspect_blocker: 1,
    continue_run: 2,
    start_review: 2,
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
  local: boolean,
): Promise<WorkSceneProgress> {
  const [data, projects] = await Promise.all([
    ctx.items.read(endpoint),
    ctx.projects.list(endpoint),
  ]);
  const byProject = new Map(projects.map((row) => [row.id, row]));
  const taskNames = new Map(data.items.map((row) => [row.id, row.title]));
  const childrenByParent = workChildrenByParent(data.items);
  const { records, scoped } = sceneWork(data, projects, scene);
  const blockers = new Map(openBlockers(data, projects).map((row) => [row.itemId, row]));
  const reviews = new Map(
    data.items
      .filter(
        (item) =>
          item.stage === 'review' ||
          item.stage === 'delivery_failed' ||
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
            progressOnly: recorded?.progressOnly,
            deliveryError: delivery?.deliveryError,
            check: row.activeRun?.check && workRunCheckReason(row.activeRun.check),
            checkKind: row.activeRun?.check?.kind,
            status: row.activeRun
              ? recorded?.status ||
                runStatuses.get(row.activeRun.taskId)?.status ||
                ('unknown' as const)
              : undefined,
            relatedIds: row.runIds,
            reviewer:
              row.handoff?.executor ||
              (!row.projectHandoffDisabled ? project?.rules?.handoff?.executor : undefined),
            reviewing: workReviewing(row, data.items),
            beingReview: beingReviewState(row, data.items),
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
      decision: blockers.get(row.id)?.reason,
      inputRequest: blockers.get(row.id)?.inputRequest,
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
  return {
    records,
    targets,
    hiddenProjectSessionIds: local
      ? [...(data.hiddenProjectSessionIds ?? []), ...(data.removedItemRunIds ?? [])]
      : undefined,
  };
}

export function openBlockers(data: WorkData, projects?: WorkProject[]) {
  return (data.blockers || []).flatMap<WorkBlocker>((row) => {
    if (row.checkOnly && row.taskId)
      return data.pending.some(
        (pending) =>
          pending.taskId === row.taskId &&
          (row.checkSubmittedAt === undefined || row.checkSubmittedAt === pending.submittedAt),
      )
        ? [row]
        : [];
    if (!row.itemId)
      return data.pending.some((pending) => pending.taskId === row.taskId) ? [] : [row];
    const item = data.items.find((item) => item.id === row.itemId);
    if (!item || item.stage === 'done' || item.stage === 'cancelled') return [];
    if (row.rule) return item[row.rule]?.status === 'failed' ? [row] : [];
    if (row.launchId)
      return item.launches?.at(-1)?.id === row.launchId &&
        item.launches.at(-1)?.status === (row.checkOnly ? 'unconfirmed' : 'failed')
        ? [row]
        : [];
    if (item.stage !== 'blocked') return [];
    // The question survives edits. Pair it with the plan shown by this reader, never its launch plan.
    if (row.inputRequest && projects) {
      const project = projects.find((project) => project.id === item.projectId);
      const goal = data.goals?.find((goal) => goal.id === project?.goalId);
      const planVersion = workPlanVersionToken(item.planHistory?.at(-1)?.version ?? 1, goal);
      row = { ...row, inputRequest: { ...row.inputRequest, planVersion } };
    }
    // Derive this from the receipt so saved blockers from older clients are quiet too.
    const run = item.executions?.at(-1);
    return run?.progressOnly && run.taskId === row.taskId
      ? [{ ...row, progressOnly: true }]
      : [row];
  });
}
