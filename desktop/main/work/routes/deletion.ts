import { createHash } from 'node:crypto';
import { workDeletions } from '../permissions';
import { t } from '../../locales/work';
import { t as commonText } from '../../../shared/locales/common';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';
import { workQueuedLaunch, type WorkItem } from '../../../shared/work/domain';
import { deletionPlan, type WorkDeletion } from '../../../shared/work/deletion';
import { AgentError } from '../../agent-bridge/protocol';
import { namedWorkProject } from '../projects';
import type { WorkData } from '../items';
import type { WorkState } from '../runtime';
import { workSnapshot } from '../queries/snapshot';
import { activeRunRoots } from '../runs/lifecycle';

function deletionBlocked(
  ctx: WorkState,
  endpoint: string,
  item: WorkItem,
  data: WorkData,
  activeRuns: Set<string>,
) {
  const launch = item.launches?.at(-1);
  const dispatch = item.dispatch;
  return (
    ctx.startingItems.has(endpoint + ':' + item.id) ||
    launch?.status === 'starting' ||
    launch?.status === 'unconfirmed' ||
    (dispatch && !dispatch.error && dispatch.expiresAt > Date.now()) ||
    item.runIds.some((id) => activeRuns.has(id) || data.pending.some((row) => row.taskId === id))
  );
}

function removeItems(data: WorkData, plan: NonNullable<ReturnType<typeof deletionPlan>>) {
  const removed = new Map(plan.removed.map((item) => [item.id, item]));
  data.items = data.items.filter((item) => !removed.has(item.id));
  for (const row of plan.children) {
    row.parentId = removed.get(row.parentId)!.parentId;
    row.updatedAt = Date.now();
  }
  for (const row of plan.dependents) {
    row.updatedAt = Date.now();
    const failure = { status: 'failed', error: t('prerequisiteDeleted') } as const;
    if (row.wakeup && ['armed', 'paused'].includes(row.wakeup.status))
      Object.assign(row.wakeup, failure);
    const queued = workQueuedLaunch(row);
    if (queued && (!row.runIds.length || queued.recovery.automatic === 'wakeup'))
      Object.assign(queued, failure);
  }
  const runs = plan.removed.flatMap((item) => item.runIds);
  if (runs.length)
    data.removedItemRunIds = [...new Set([...(data.removedItemRunIds || []), ...runs])];
}

export async function deleteWorkRecord(
  ctx: WorkState,
  request: Request,
  endpoint: string,
  target: WorkDeletion,
  headers: Record<string, string>,
) {
  const { kind, id, cascade } = target;
  const review = workDeletions.get(request);
  const { connectionRevision, approvalRevision } = ctx.current();
  const scene = request.headers.get('X-Work-Scene');
  const changed = () => new AgentError(commonText('workDeleteChanged'), 409);
  function checkSource() {
    const current = ctx.current();
    if (
      request.signal.aborted ||
      (review && !review.current()) ||
      current.endpoint !== endpoint ||
      current.connectionRevision !== connectionRevision ||
      current.switchingAccess ||
      current.approvalRevision !== approvalRevision ||
      (scene && !ctx.host.sceneIds().includes(scene))
    )
      throw changed();
  }
  checkSource();
  const saved = await ctx.items.read(endpoint);
  let projects = kind === 'item' ? [] : await ctx.projects.list(endpoint, saved);
  const relevant = (row: (typeof projects)[number]) =>
    kind === 'project' ? row.id === id : row.goalId === id;
  const localProjects = projects.filter(relevant);
  const catalog =
    (kind === 'project' && !localProjects.length) ||
    (localProjects.some((row) => !row.directory) &&
      (await ctx.imports.read(endpoint)).projectIds.some((key) =>
        localProjects.some((row) => row.id === key && !row.directory),
      ));
  if (catalog) {
    const view = await workSnapshot(ctx, true);
    if (view.endpoint !== endpoint) throw changed();
    projects = view.projects;
  }
  const plan = deletionPlan(target, { ...saved, projects, connectionRevision, approvalRevision });
  if (!plan)
    throw new AgentError(
      kind === 'item'
        ? t('workItemNotFound')
        : kind === 'goal'
          ? t('goalNotFound')
          : t('projectNotSynced'),
      404,
    );

  checkSource();
  const expected = request.headers.get('If-Match');
  if (expected !== null && scene === null) {
    // The desktop dialog reviewed the snapshot. Being commands always ask here.
    if (expected !== '"' + createHash('sha256').update(plan.version).digest('hex') + '"')
      throw changed();
  } else {
    const title =
      kind === 'goal' ? t('deleteGoal') : kind === 'project' ? t('deleteProject') : t('deleteTask');
    const scope =
      kind === 'goal'
        ? cascade
          ? t('deleteGoalProjects')
          : t('keepGoalProjects')
        : kind === 'project'
          ? cascade
            ? t('alsoDeleteTasksInThisProject')
            : t('moveToUnassigned')
          : '';
    const detail = [
      scene && t('deleteSource', { id: JSON.stringify(scene) }),
      scope,
      plan.summary,
      plan.detail,
    ]
      .filter(Boolean)
      .join('\n');
    const live = scene !== null && !cascade;
    const allowed = review
      ? await review.confirm(title, detail, undefined, plan.count)
      : (live && ctx.host.permissionMode() === 'full-access') ||
        (await ctx.host.confirmCommand(
          title,
          detail,
          request.signal,
          live,
          scene || undefined,
          plan.count,
        ));
    if (!allowed) return Response.json({ cancelled: true }, { headers });
    checkSource();
  }

  let tasks: SceneTask[] = [];
  if (catalog || kind === 'project' || (kind === 'goal' && cascade)) {
    ctx.host.bridge?.invalidate();
    const view = await workSnapshot(ctx, true);
    if (view.endpoint !== endpoint) throw changed();
    tasks = view.tasks;
    projects = view.projects;
  } else if (kind === 'item') {
    const runs = plan.removed[0].runIds;
    const nativeIds = runs.filter((run) => run.startsWith('agent_'));
    if (nativeIds.length) ctx.host.bridge?.invalidate();
    const [internal, external] = await Promise.all([
      runs.some((run) => run.startsWith('sub_')) ? ctx.host.readTasks() : undefined,
      nativeIds.length ? ctx.host.bridge?.snapshot(nativeIds) : undefined,
    ]);
    if (internal && internal.endpoint !== endpoint) throw changed();
    tasks = [...(internal?.tasks || []), ...(external?.tasks || [])];
  }
  const active = activeRunRoots(tasks);
  // Order project associations with the ledger mutation, after consent.
  await ctx.projects.withProjects(endpoint, (local) =>
    ctx.items.update(
      endpoint,
      (data) => {
        checkSource();
        // The catalog supplies the selected directory, but local goal/rule changes
        // must still invalidate consent inside the project transaction.
        if (catalog && JSON.stringify(local.filter(relevant)) !== JSON.stringify(localProjects))
          throw changed();
        const current = (catalog ? projects : local)
          .filter((row) => !data.removedProjects?.some((removed) => removed.id === row.id))
          .map((row) => namedWorkProject(row, data.projectNames));
        const actual = deletionPlan(target, {
          ...data,
          projects: current,
          connectionRevision,
          approvalRevision,
        });
        if (!actual || actual.version !== plan.version) throw changed();
        const blocked = (item: WorkItem) => deletionBlocked(ctx, endpoint, item, data, active);
        if (kind === 'item' && actual.removed.some(blocked))
          throw new AgentError(t('waitBeforeDeleting'), 409);
        if (actual.deleteProjects) {
          const ids = new Set(actual.projects.map((row) => row.id));
          if (
            tasks.some(
              (task) =>
                task.projectId && ids.has(task.projectId) && isActiveTaskStatus(task.status),
            ) ||
            actual.members.some(blocked)
          )
            throw new AgentError(t('waitBeforeDeletingProject'), 409);
          if (!cascade)
            for (const item of actual.members) {
              item.projectId = '';
              item.updatedAt = Date.now();
            }
          (data.removedProjects ??= []).push(
            ...actual.projects.map(({ id, directory }) => ({ id, directory })),
          );
        }
        if (actual.removed.length) removeItems(data, actual);
        if (actual.goal) {
          data.goals = data.goals!.filter((row) => row.id !== id);
          for (const item of actual.unlinked) {
            if (item.goalIds?.includes(id))
              item.goalIds = item.goalIds.filter((goalId) => goalId !== id);
          }
          (data.removedGoalIds ??= []).push(id);
        }
      },
      checkSource,
    ),
  );
  return Response.json({ id }, { headers });
}
