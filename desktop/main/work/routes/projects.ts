import { t } from '../../locales/work';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject } from '../../../shared/work/types';
import {
  workDependencyIds,
  workGoalEvidence,
  workGoalProgress,
  workGoalTasks,
  workProjectProgress,
  workQueuedLaunch,
  type WorkItem,
  type WorkProjectRules,
} from '../../../shared/work/domain';
import { workProjectName } from '../projects';
import type { WorkData } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import type { PluginWorkProject } from '../../../../plugins/sdk';
import { workSnapshot } from '../queries/snapshot';
import { workTaskSummary } from '../queries/tasks';
import { activeRunRoots } from '../runs/lifecycle';
import type { WorkEndpoint, WorkState } from '../runtime';
import { workSourceResponse } from './results';

export const projectRuleFields = ['executor', 'instruction', 'handoff', 'portalCallback'];

export async function projectGoal(ctx: WorkState, endpoint: string, goalId: unknown) {
  if (goalId === '' || goalId === undefined) return undefined;
  const goal = (await ctx.items.read(endpoint)).goals?.find((row) => row.id === goalId);
  if (!goal) throw new AgentError(t('chooseAGoalInWork'), 400);
  return goal.id;
}

export function deletionBlocked(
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

export function removeItems(data: WorkData, items: WorkItem[]) {
  const removed = new Map(items.map((item) => [item.id, item]));
  data.items = data.items.filter((item) => !removed.has(item.id));
  for (const row of data.items) {
    const parent = removed.get(row.parentId);
    if (parent) {
      row.parentId = parent.parentId;
      row.updatedAt = Date.now();
    }
    if (!workDependencyIds(row).some((id) => removed.has(id))) continue;
    row.updatedAt = Date.now();
    const failure = { status: 'failed', error: t('prerequisiteDeleted') } as const;
    if (row.wakeup && ['armed', 'paused'].includes(row.wakeup.status))
      Object.assign(row.wakeup, failure);
    const queued = workQueuedLaunch(row);
    if (queued && (!row.runIds.length || queued.recovery.automatic === 'wakeup'))
      Object.assign(queued, failure);
  }
  const runs = items.flatMap((item) => item.runIds);
  if (runs.length)
    data.removedItemRunIds = [...new Set([...(data.removedItemRunIds || []), ...runs])];
}

function removeProjects(
  ctx: WorkState,
  endpoint: string,
  data: WorkData,
  projects: WorkProject[],
  deleteTasks: boolean,
  tasks: SceneTask[],
) {
  const ids = new Set(projects.map((project) => project.id));
  const items = data.items.filter((item) => ids.has(item.projectId));
  const activeRuns = activeRunRoots(tasks);
  if (
    tasks.some(
      (task) => task.projectId && ids.has(task.projectId) && isActiveTaskStatus(task.status),
    ) ||
    items.some((item) => deletionBlocked(ctx, endpoint, item, data, activeRuns))
  )
    throw new AgentError(t('waitBeforeDeletingProject'), 409);
  if (deleteTasks) removeItems(data, items);
  else
    for (const item of items) {
      item.projectId = '';
      item.updatedAt = Date.now();
    }
  (data.removedProjects ??= []).push(...projects.map(({ id, directory }) => ({ id, directory })));
}

async function deleteProject(
  ctx: WorkState,
  endpoint: string,
  id: string,
  deleteTasks: boolean,
  headers: Record<string, string>,
) {
  const snapshot = await workSnapshot(ctx);
  if (snapshot.endpoint !== endpoint) throw new AgentError(t('connectionChanged'), 409);
  const project = snapshot.projects.find((row) => row.id === id);
  if (!project) throw new AgentError(t('projectNotSynced'), 404);
  await ctx.items.update(endpoint, (data) => {
    if (data.removedProjects?.some((row) => row.id === id))
      throw new AgentError(t('projectNotSynced'), 404);
    removeProjects(ctx, endpoint, data, [project], deleteTasks, snapshot.tasks);
  });
  return Response.json({ id }, { headers });
}

export async function goalRequest(
  ctx: WorkState,
  request: Request,
  endpoint: string,
  id: string | undefined,
  headers: Record<string, string>,
) {
  if (request.method === 'GET') {
    const data = await ctx.items.read(endpoint);
    if (!id) {
      const projects = await ctx.projects.list(endpoint, data);
      return Response.json(
        (data.goals || []).map((goal) => ({
          ...goal,
          progress: workGoalProgress(data.items, goal.id, projects),
        })),
        { headers },
      );
    }
    const goal = data.goals?.find((row) => row.id === id);
    if (!goal) throw new AgentError(t('goalNotFound'), 404);
    if (new URL(request.url).searchParams.get('view') === 'source')
      return workSourceResponse(
        goal.chatSource?.sceneId || goal.sourceSceneId,
        goal.chatSource?.seq,
        headers,
      );
    const allProjects = await ctx.projects.list(endpoint, data);
    const projects = allProjects.filter((project) => project.goalId === id);
    const rules = new Map(allProjects.map((project) => [project.id, project.rules]));
    const linked = workGoalTasks(data.items, id, projects);
    const tasks = linked.map((item) => workTaskSummary(item, rules.get(item.projectId)));
    return Response.json(
      {
        ...goal,
        criterionEvidence: workGoalEvidence(goal, linked, data.items),
        splits: data.splits?.filter((row) => row.targetIds.includes(goal.id)),
        work_url: `beings://work/${id}`,
        tasks,
        progress: workGoalProgress(data.items, id, projects),
        projects: projects.map((project) => ({
          ...project,
          progress: workProjectProgress(data.items, project.id),
          tasks: tasks.filter((task) => task.projectId === project.id),
        })),
      },
      { headers },
    );
  }
  if (id && request.method === 'DELETE') {
    const deleteProjects = new URL(request.url).searchParams.get('deleteProjects');
    if (deleteProjects !== null && deleteProjects !== 'true' && deleteProjects !== 'false')
      throw new AgentError(t('deleteLinkedProjectsChoice'), 400);
    const snapshot = deleteProjects === 'true' ? await workSnapshot(ctx) : undefined;
    if (snapshot && snapshot.endpoint !== endpoint)
      throw new AgentError(t('connectionChanged'), 409);
    const removeGoal = (projects: WorkProject[]) =>
      ctx.items.update(endpoint, (data) => {
        const index = data.goals?.findIndex((row) => row.id === id) ?? -1;
        if (index < 0) throw new AgentError(t('goalNotFound'), 404);
        const linked = projects.filter(
          (project) =>
            project.goalId === id && !data.removedProjects?.some((row) => row.id === project.id),
        );
        if (linked.length) removeProjects(ctx, endpoint, data, linked, true, snapshot?.tasks || []);
        data.goals!.splice(index, 1);
        for (const item of data.items) {
          if (item.goalIds?.includes(id))
            item.goalIds = item.goalIds.filter((goalId) => goalId !== id);
        }
        (data.removedGoalIds ??= []).push(id);
      });
    // Keep goal association edits ordered with the ledger commit.
    if (deleteProjects === 'true') await ctx.projects.withProjects(endpoint, removeGoal);
    else await removeGoal([]);
    return Response.json({ id }, { headers });
  }
  if (request.method !== (id ? 'PATCH' : 'POST'))
    return new Response(null, { status: 405, headers });
  const body = await request.json().catch(() => null);
  const sceneId = request.headers.get('X-Work-Scene');
  const ref = body?.sourceRef ?? body?.splitRef;
  const chatSource =
    sceneId && (ref === undefined || typeof ref === 'string')
      ? await ctx.host.resolveChatSource?.(endpoint, sceneId, ref, request.signal)
      : undefined;
  const goal = await ctx.items
    .saveGoal(
      endpoint,
      id,
      body,
      body?.splitRef === undefined ? undefined : { id: body.splitRef, sceneId },
      sceneId || undefined,
      chatSource,
    )
    .catch((error) => {
      if (error instanceof AgentError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      throw new AgentError(code ? t('goalSaveStatus', { code }) : t('goalSaveFailed'), 500);
    });
  const overview = new URL(request.url).searchParams.get('view') === 'overview';
  return Response.json(
    overview
      ? { id: goal.id, version: goal.version }
      : { ...goal, work_url: `beings://work/${goal.id}` },
    { status: id ? 200 : 201, headers },
  );
}

export async function projectRequest(
  ctx: WorkState,
  request: Request,
  runtime: WorkEndpoint,
  headers: Record<string, string>,
  url: URL,
): Promise<Response> {
  const overview = url.searchParams.get('view') === 'overview';
  const id = url.pathname.split('/').at(-1)!;
  if (request.method === 'DELETE') {
    const deleteTasks = url.searchParams.get('deleteTasks');
    if (deleteTasks !== null && deleteTasks !== 'true' && deleteTasks !== 'false')
      throw new AgentError(t('deleteProjectTasksChoice'), 400);
    return await deleteProject(ctx, runtime.endpoint, id, deleteTasks === 'true', headers);
  }
  if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new AgentError(t('projectFieldsRequired'), 400);
  const allowed = Object.hasOwn(input, 'name')
    ? ['name']
    : Object.hasOwn(input, 'directory')
      ? ['directory']
      : Object.hasOwn(input, 'goalId')
        ? ['goalId', 'expectedGoalId']
        : projectRuleFields;
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new AgentError(t('invalidProjectRequest'), 400);
  if (Object.hasOwn(input, 'name')) {
    const name = workProjectName(input.name);
    const local = await ctx.projects.list(runtime.endpoint);
    const snapshot = !local.some((project) => project.id === id)
      ? await workSnapshot(ctx)
      : undefined;
    if (
      ctx.current().endpoint !== runtime.endpoint ||
      (snapshot && snapshot.endpoint !== runtime.endpoint)
    )
      throw new AgentError(t('connectionChanged'), 409);
    if (!(snapshot?.projects || local).some((project) => project.id === id))
      throw new AgentError(t('projectNotSynced'), 404);
    // Store the display name against the current project ID.
    await ctx.items
      .update(runtime.endpoint, (data) => {
        if (data.removedProjects?.some((project) => project.id === id))
          throw new AgentError(t('projectNotSynced'), 404);
        data.projectNames = { ...data.projectNames, [id]: name };
      })
      .catch((error) => {
        if (error instanceof AgentError) throw error;
        throw new AgentError(t('projectRenameFailed'), 500);
      });
    return Response.json({ id, name }, { headers });
  }
  const rules = input as WorkProjectRules & {
    directory?: unknown;
    goalId?: unknown;
    expectedGoalId?: unknown;
  };
  if (Object.hasOwn(rules, 'directory')) {
    return Response.json(
      await ctx.projects.attachDirectory(runtime.endpoint, id, rules.directory),
      { headers },
    );
  }
  if (Object.hasOwn(rules, 'goalId')) {
    if (
      typeof rules.goalId !== 'string' ||
      (rules.expectedGoalId !== undefined && typeof rules.expectedGoalId !== 'string')
    )
      throw new AgentError(t('chooseAValidParentGoal'), 400);
    const goalId = await projectGoal(ctx, runtime.endpoint, rules.goalId);
    const project =
      (
        await (overview
          ? ctx.projects.registered(runtime.endpoint)
          : ctx.projects.list(runtime.endpoint))
      ).find((row) => row.id === id) ||
      (!overview && (await workSnapshot(ctx)).projects.find((row) => row.id === id));
    if (!project) throw new AgentError(t('projectNotSynced'), 404);
    const saved = await ctx.projects.setGoal(
      runtime.endpoint,
      project,
      goalId || '',
      rules.expectedGoalId,
    );
    return Response.json(overview ? { id: saved.id, goalId: saved.goalId } : saved, { headers });
  }
  if (!Object.keys(input).length) throw new AgentError(t('rulesRequired'), 400);
  const { agents, projects, portalWorkflowCallbacks } = await workSnapshot(ctx);
  const project = projects.find((row) => row.id === id);
  if (!project) throw new AgentError(t('projectNotSynced'), 404);
  const saved = await ctx.projects.setRules(runtime.endpoint, project, (current) => {
    const { executor, instruction, handoff, portalCallback } = {
      executor: '',
      ...current,
      ...input,
    } as Omit<WorkProjectRules, 'handoff'> & { handoff?: WorkProjectRules['handoff'] | null };
    if (
      typeof executor !== 'string' ||
      (Object.hasOwn(input, 'executor') &&
        executor &&
        !agents?.some((agent) => agent.id === executor)) ||
      (instruction !== undefined &&
        (typeof instruction !== 'string' || instruction.length > 1000)) ||
      (portalCallback !== undefined && typeof portalCallback !== 'boolean') ||
      (portalCallback && !handoff) ||
      (Object.hasOwn(input, 'handoff') &&
        handoff !== null &&
        (!handoff ||
          Object.keys(handoff).some((key) => !['executor', 'instruction'].includes(key)) ||
          (handoff.executor !== 'being' &&
            !agents?.some((agent) => agent.id === handoff.executor)) ||
          typeof handoff.instruction !== 'string' ||
          !handoff.instruction.trim() ||
          handoff.instruction.length > 1000))
    )
      throw new AgentError(t('invalidReviewSettings'), 400);
    if (
      (input.portalCallback === true ||
        (Object.hasOwn(input, 'handoff') && handoff?.executor === 'being')) &&
      !portalWorkflowCallbacks
    )
      throw new AgentError(t('orchestrationReceiptsUnsupported'), 503);
    return {
      executor,
      instruction: instruction?.trim() || undefined,
      handoff: handoff
        ? { executor: handoff.executor, instruction: handoff.instruction.trim() }
        : undefined,
      portalCallback: portalCallback || undefined,
    };
  });
  return Response.json(saved, { headers });
}

export async function projectListRequest(
  ctx: WorkState,
  request: Request,
  runtime: WorkEndpoint,
  headers: Record<string, string>,
  overview: boolean,
): Promise<Response> {
  if (request.method === 'GET') {
    const projects = await ctx.projects.registered(runtime.endpoint);
    if (!overview) return Response.json(projects, { headers });
    const { items } = await ctx.items.read(runtime.endpoint);
    return Response.json(
      projects.map(({ id, name, goalId, directory }): PluginWorkProject => ({
        id,
        name,
        goalId,
        hasDirectory: !!directory,
        progress: workProjectProgress(items, id),
      })),
      { headers },
    );
  }
  const input = await request.json();
  const goalId = await projectGoal(ctx, runtime.endpoint, input?.goalId);
  try {
    return Response.json(await ctx.projects.add(runtime.endpoint, input, goalId), {
      status: 201,
      headers,
    });
  } catch (error) {
    if (error instanceof AgentError) throw error;
    return Response.json({ error: (error as Error).message }, { status: 400, headers });
  }
}
