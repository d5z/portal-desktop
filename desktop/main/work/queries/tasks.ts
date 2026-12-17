import type { WorkProject } from '../../../shared/work/types';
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
  workGoalProgress,
  workReviewExecution,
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
import { workReadPage, workReadTask } from '../reads';
import type { WorkState } from '../runtime';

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
    isolated: item.isolated,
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

export async function taskReadStatuses(
  ctx: WorkState,
  endpoint: string,
  items: WorkItem[],
  results: WorkResult[],
) {
  if (!items.some((item) => item.runIds.length || item.activeRun))
    return new Map<string, SceneTask>();
  const nativeIds = [
    ...new Set(
      items.flatMap((item) => [...item.runIds, ...(item.activeRun ? [item.activeRun.taskId] : [])]),
    ),
  ].filter((id) => id.startsWith('agent_'));
  const [snapshot, external] = await Promise.all([
    ctx.host.readTasks(),
    nativeIds.length ? ctx.host.bridge?.snapshot(nativeIds) : undefined,
  ]);
  if (snapshot.endpoint !== endpoint || ctx.current().endpoint !== endpoint)
    throw new AgentError(t('reloadWork'), 409);
  const withStatus = recordedTaskStatus(results);
  return new Map(
    [...snapshot.tasks, ...(external?.tasks || [])].map((task) => [task.id, withStatus(task)]),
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
  const data = await ctx.items.read(endpoint);
  const blockers = new Map(openBlockers(data).map((row) => [row.itemId, row]));
  const scoped =
    scope === 'scene'
      ? sceneWork(data, await ctx.projects.list(endpoint), scene).scoped.filter(
          (row): row is WorkItem => 'stage' in row,
        )
      : data.items;
  const tasks = await taskReadStatuses(ctx, endpoint, scoped, data.results);
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
  const items = scope
    ? scoped
    : data.items.filter(
        (item) =>
          item.sourceSceneId === scene ||
          item.chatUpdates?.some((source) => source.sceneId === scene) ||
          item.launches?.at(-1)?.sceneId === scene ||
          blockers.get(item.id)?.sceneId === scene ||
          item.runIds.some((run) => tasks.get(run)?.sceneId === scene),
      );
  const rank = {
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
  return workReadPage(rows, query.get('cursor'));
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
    const delivery = reviews.get(row.id);
    const currentPlanVersion = 'stage' in row ? (row.planHistory?.at(-1)?.version ?? 1) : undefined;
    const project = 'projectId' in row ? byProject.get(row.projectId) : undefined;
    const execution =
      'stage' in row
        ? {
            runPolicy: row.activeRun
              ? runStatuses.get(row.activeRun.taskId)?.runPolicy
              : result?.runPolicy,
            branch: row.workspace?.branch,
            runId: row.activeRun && row.activeRun.taskId + ':' + (row.activeRun.submittedAt || ''),
            taskId: row.activeRun?.taskId || row.runIds.at(-1),
            status: row.activeRun
              ? runStatuses.get(row.activeRun.taskId)?.status || ('unknown' as const)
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
        files: result.files?.map(({ name, path, source }) => ({ name, path, source })) || [],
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
