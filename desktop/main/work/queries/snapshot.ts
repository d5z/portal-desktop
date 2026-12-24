import { workResultFileUrl } from '../../../shared/work/location';
import { t } from '../../locales/work';
import path from 'node:path';
import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject, WorkSnapshot } from '../../../shared/work/types';
import {
  workAwaitingContinuation,
  workDirectoryKey,
  workReviewExecution,
  type WorkItem,
  type WorkRecentArtifact,
  type WorkResult,
} from '../../../shared/work/domain';
import { workSplitViews } from '../../../shared/work/split';
import { linkedWorktreeCommonDir } from '../worktree';
import { codexProjectAliases, namedWorkProject } from '../projects';
import { directoryProject } from '../../agent-bridge/project-identity';
import { managedNativeSessions, nativeSourceScenes } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { mergeProjects } from '../../agent-bridge/registry';
import { compareWorkResults, isRecentWorkArtifact } from '../../../shared/work/view';
import { rootTaskId, recordedTaskStatus, openBlockers, withCurrentLaunch } from './tasks';
import { portalCallbackState, resultPage } from './results';
import { portalCapability } from '../portal';
import type { WorkState } from '../runtime';

/** Only imported projects need the native session catalog and directory alias resolution. */
export async function hasWorkProject(ctx: WorkState, endpoint: string, id: string) {
  const local = await ctx.projects.list(endpoint);
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('connectionChanged'), 409);
  if (local.some((project) => project.id === id)) return true;
  const snapshot = await workSnapshot(ctx);
  if (ctx.current().endpoint !== endpoint || snapshot.endpoint !== endpoint)
    throw new AgentError(t('connectionChanged'), 409);
  return snapshot.projects.some((project) => project.id === id);
}

/** Imported projects may have only an archive ID, or a local row without a directory. */
export async function needsDispatchCatalog(
  ctx: WorkState,
  endpoint: string,
  projects: WorkProject[],
  projectIds: string[],
) {
  const placeholders = new Set<string>();
  for (const id of projectIds) {
    if (!id) continue;
    const project = projects.find((row) => row.id === id);
    if (!project) return true;
    if (project.directory === '') placeholders.add(id);
  }
  return (
    placeholders.size > 0 &&
    (await ctx.imports.read(endpoint)).projectIds.some((id) => placeholders.has(id))
  );
}

/** Local dispatch needs executor capabilities and the task's prior runs, never a session catalog. */
export async function dispatchSnapshot(
  ctx: WorkState,
  endpoint: string,
  item: WorkItem,
  preferred: string,
  fallback?: string,
): Promise<WorkSnapshot> {
  const data = await ctx.items.read(endpoint);
  const projects = item.projectId ? await ctx.projects.list(endpoint, data) : [];
  if (await needsDispatchCatalog(ctx, endpoint, projects, [item.projectId]))
    return workSnapshot(ctx, 'dispatch');
  const project = projects.find((row) => row.id === item.projectId);
  const executor = preferred || project?.rules?.executor;

  const selected = new Set(executor ? [executor] : ctx.host.bridge?.executorIds());
  if (fallback) selected.add(fallback);
  const reviewer = item.handoff || (!item.projectHandoffDisabled && project?.rules?.handoff);
  if (reviewer && reviewer.executor !== 'being' && project?.rules?.portalCallback)
    selected.add(reviewer.executor);
  const nativeIds = item.runIds.filter((id) => id.startsWith('agent_'));
  const internal = !executor || selected.has('internal') || nativeIds.length !== item.runIds.length;
  selected.delete('internal');
  const runtime = ctx.current();
  if (runtime.endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
  const [snapshot, native, agents, capability] = await Promise.all([
    internal ? ctx.host.readTasks() : undefined,
    nativeIds.length ? ctx.host.bridge?.selectedTasks(nativeIds, { strict: true }) : undefined,
    Promise.all([...selected].map((id) => ctx.host.bridge?.descriptor(id))),
    portalCapability(runtime).catch(() => undefined),
  ]);
  return {
    endpoint: snapshot?.endpoint ?? endpoint,
    projects,
    goals: data.goals,
    tasks: [...(snapshot?.tasks ?? []), ...(native ?? []).map(recordedTaskStatus(data.results))],
    subagentReady: snapshot?.subagentReady,
    subagentEnabled: snapshot?.subagentEnabled,
    subagentDisabledAt: snapshot?.subagentDisabledAt,
    portalWorkflowCallbacks: capability?.workflowCallbacks === true,
    agents: [
      { id: 'internal', name: t('builtInSubagent'), available: !!snapshot?.subagentReady },
      ...agents.filter((agent) => agent !== undefined),
    ],
  };
}

export async function workSnapshot(
  ctx: WorkState,
  mode: boolean | 'dispatch-preview' | 'dispatch' = false,
): Promise<WorkSnapshot> {
  const readOnly = mode === true || mode === 'dispatch-preview';
  const dispatch = mode === 'dispatch-preview' || mode === 'dispatch';
  const { connectionRevision, approvalRevision } = ctx.current();
  const snapshot = await ctx.host.readTasks();
  const [selection, data] = await Promise.all([
    ctx.imports.read(snapshot.endpoint),
    ctx.items.read(snapshot.endpoint),
  ]);
  const managed = managedNativeSessions(data);
  const taskIds = new Set([...managed, ...selection.taskIds]);
  const external = await ctx.host.bridge?.snapshot([...taskIds]);
  const managedPaths = new Set(
    external?.tasks
      .filter((task) => ctx.projects.isManagedDirectory(task.workdir || ''))
      .map((task) => task.id),
  );
  const importedTaskIds = selection.taskIds.filter(
    (id) => !managed.has(id) && !managedPaths.has(id),
  );
  const imported =
    external?.projects.filter((project) => !ctx.projects.isManagedDirectory(project.directory)) ||
    [];
  const aliases = codexProjectAliases(imported);
  const selectedProjects = new Set(
    readOnly
      ? selection.projectIds.map((id) => aliases.get(id) || id)
      : await ctx.imports.reconcileProjects(snapshot.endpoint, selection, aliases),
  );
  const projectIds = new Set(selectedProjects);
  const tasks =
    external?.tasks
      .filter(
        (task) =>
          taskIds.has(task.id) &&
          (!managedPaths.has(task.id) ||
            (managed.has(task.id) &&
              ctx.projects.ownsExecutionDirectory(snapshot.endpoint, task.workdir!))),
      )
      .map(recordedTaskStatus(data.results)) || [];
  for (const task of tasks)
    if (task.projectId && !managedPaths.has(task.id)) projectIds.add(task.projectId);
  const workspaceDirs = new Set(
    data.items.flatMap((item) =>
      item.workspace ? [workDirectoryKey(item.workspace.directory)] : [],
    ),
  );
  const local = await ctx.projects.list(snapshot.endpoint, data);
  const registered = local.filter((project) => !project.executor && project.directory);
  const removed = (data.removedProjects || []).filter((project) => project.directory);
  const removedDirs = new Set(removed.map((row) => workDirectoryKey(row.directory)));
  for (const row of data.removedProjects ?? [])
    if (!row.directory) projectIds.delete(aliases.get(row.id) || row.id);
  const registeredRoots = [...registered, ...removed];
  const inferredParents = new Map<string, string>();
  for (const project of imported) {
    if (project.executor !== 'codex' || project.nativeId) continue;
    const parent = directoryProject(registeredRoots, project.directory);
    if (parent) inferredParents.set(project.id, parent.id);
  }
  const worktreeParents = new Map<string, string>();
  const rootProjects = new Map(
    [
      ...removed,
      ...registered,
      ...imported.filter(
        (project) =>
          project.nativeId &&
          projectIds.has(project.id) &&
          !removedDirs.has(workDirectoryKey(project.directory)) &&
          !workspaceDirs.has(workDirectoryKey(project.directory)),
      ),
    ].map((project) => [workDirectoryKey(path.join(project.directory, '.git')), project.id]),
  );
  if (rootProjects.size)
    await Promise.all(
      imported.map(async (project) => {
        if (
          project.executor !== 'codex' ||
          !projectIds.has(project.id) ||
          selectedProjects.has(project.id) ||
          inferredParents.has(project.id) ||
          local.some((row) => row.id === project.id) ||
          data.items.some((item) => item.projectId === project.id)
        )
          return;
        const common = await linkedWorktreeCommonDir(project.directory);
        const parent = common && rootProjects.get(workDirectoryKey(common));
        if (parent) worktreeParents.set(project.id, parent);
      }),
    );
  const visible = imported.filter(
    (project) =>
      projectIds.has(project.id) &&
      !inferredParents.has(project.id) &&
      !worktreeParents.has(project.id) &&
      !removedDirs.has(workDirectoryKey(project.directory)) &&
      !workspaceDirs.has(workDirectoryKey(project.directory)),
  );
  // Resolve a historical placeholder only for the duration of an explicit selection.
  const byId = new Map(visible.map((row) => [row.id, row]));
  const projects = mergeProjects(
    local.map((row) => {
      const source = byId.get(row.id);
      if (!source || row.directory) return row;
      byId.delete(row.id);
      if (
        !selectedProjects.has(row.id) ||
        registered.some(
          (project) => workDirectoryKey(project.directory) === workDirectoryKey(source.directory),
        )
      )
        return row;
      return {
        ...row,
        directory: source.directory,
        executor: source.executor,
        nativeId: source.nativeId,
      };
    }),
    [...byId.values()],
  );
  // A historical project remains visible until explicitly selected, without
  // contributing its discovered directory to execution or workspace matching.
  for (const id of data.archivedProjectIds ?? []) {
    if (projects.some((row) => row.id === id) || data.removedProjects?.some((row) => row.id === id))
      continue;
    const source = imported.find((row) => row.id === id);
    if (source)
      projects.push({ id, name: source.name, directory: '', createdAt: source.createdAt });
  }
  const projectByDirectory = new Map(
    projects
      .filter((project) => project.directory)
      .map((project) => [workDirectoryKey(project.directory), project]),
  );
  const resolvedProjectIds = new Map(projects.map((project) => [project.id, project.id]));
  const itemAliases = new Map<string, string>();
  for (const native of [...local, ...imported]) {
    if (!native.directory) continue;
    const project = projectByDirectory.get(workDirectoryKey(native.directory));
    if (!project) continue;
    resolvedProjectIds.set(native.id, project.id);
    if (!project.executor && project.id !== native.id) itemAliases.set(native.id, project.id);
  }
  for (const [inferred, parent] of inferredParents) {
    // A locally saved project at this exact directory retains its own goal and rules.
    if (!resolvedProjectIds.has(inferred) && resolvedProjectIds.has(parent)) {
      resolvedProjectIds.set(inferred, parent);
      itemAliases.set(inferred, parent);
    }
  }
  for (const [worktree, parent] of worktreeParents) {
    const id = resolvedProjectIds.get(parent);
    if (id && !resolvedProjectIds.has(worktree)) resolvedProjectIds.set(worktree, id);
  }
  for (const [inferred, native] of aliases) {
    const id = resolvedProjectIds.get(native);
    if (id && id !== inferred) itemAliases.set(inferred, id);
  }
  const projectAlias = (item: WorkItem, state: typeof data) => {
    const id = itemAliases.get(item.projectId);
    return id && !state.removedProjects?.some((project) => project.id === id) ? id : undefined;
  };
  const renamedAliases =
    data.projectNames &&
    [...itemAliases].some(([from, to]) => data.projectNames?.[from] && !data.projectNames[to]);
  const savedData =
    !readOnly && (renamedAliases || data.items.some((item) => itemAliases.has(item.projectId)))
      ? await ctx.items.update(snapshot.endpoint, (state) => {
          for (const item of state.items) {
            const id = projectAlias(item, state);
            if (id) item.projectId = id;
          }
          if (state.projectNames) {
            for (const [from, to] of itemAliases) {
              if (
                state.projectNames[from] &&
                !state.projectNames[to] &&
                !state.removedProjects?.some((project) => project.id === to)
              )
                state.projectNames[to] = state.projectNames[from];
            }
          }
          return state;
        })
      : data;
  const savedItems = savedData.items;
  const associated = nativeSourceScenes(data);
  const blockerReasons = new Map(openBlockers(data).map((row) => [row.itemId, row.reason]));
  const resultsById = new Map(data.results.map((result) => [result.id, result]));
  const runDirectories = new Map(
    [...snapshot.tasks, ...tasks].map((task) => [task.id, task.workdir]),
  );
  const itemProjections: NonNullable<WorkSnapshot['itemProjections']> = {};
  const items = savedItems.map((item) => {
    // Preview the same alias that dispatch will commit, without changing the ledger on denial.
    const alias = mode === 'dispatch-preview' && projectAlias(item, data);
    if (alias) item = { ...item, projectId: alias };
    const savedDirectory = item.executionDirectory;
    const result = resultsById.get(item.executions?.at(-1)?.resultId || '');
    // Earlier ledgers first recorded a workdir when collecting the outcome.
    if (!item.executionDirectory && item.runIds.length) {
      const directory =
        item.workspace?.directory || runDirectories.get(item.runIds.at(-1)!) || result?.workdir;
      if (directory)
        item = {
          ...item,
          executionDirectory: {
            directory,
            source: item.workspace
              ? 'worktree'
              : ctx.projects.ownsExecutionDirectory(snapshot.endpoint, directory)
                ? 'managed'
                : 'project',
          },
        };
    }
    if (result) item = { ...item, latestCallback: portalCallbackState(result, item, data.results) };
    if (blockerReasons.has(item.id)) item = { ...item, reason: blockerReasons.get(item.id) };
    if (item.executions?.some((run) => run.files?.length))
      item = {
        ...item,
        executions: item.executions.map((run) => {
          const files = resultsById.get(run.resultId)?.files;
          if (!files || !run.files) return run;
          return {
            ...run,
            files: run.files.map((file) => {
              const index = files.findIndex(
                (row) => row.path === file.path && row.source === file.source,
              );
              return index < 0
                ? file
                : { ...file, snapshotUrl: workResultFileUrl(run.resultId, index) };
            }),
          };
        }),
      };
    const view = withCurrentLaunch(ctx, snapshot.endpoint, item);
    const inferredDirectory = !savedDirectory && !!view.executionDirectory;
    const interruptedLaunch = view.launches !== item.launches;
    if (inferredDirectory || interruptedLaunch)
      itemProjections[item.id] = { inferredDirectory, interruptedLaunch };
    return view;
  });
  const internalReady = !!snapshot.subagentReady;
  const runtime = ctx.current();
  const workCapability =
    snapshot.endpoint === runtime.endpoint
      ? await portalCapability(runtime).catch(() => undefined)
      : undefined;
  const recentArtifacts = new Map<string, WorkRecentArtifact>();
  const deliveries = data.results.filter((result) => result.files?.length).sort(compareWorkResults);
  for (const result of deliveries) {
    for (const [index, file] of (result.files || []).entries()) {
      // Keep the recent list for finished deliverables. The run still holds every archived file.
      // Content-addressed snapshots can be shared by distinct source files.
      const key = JSON.stringify([file.source, file.path]);
      if (!isRecentWorkArtifact(file.name) || recentArtifacts.has(key)) continue;
      recentArtifacts.set(key, {
        file: {
          path: file.path,
          name: file.name,
          source: file.source,
          snapshotUrl: workResultFileUrl(result.id, index),
        },
        resultId: result.id,
        taskId: result.taskId,
        workItemId: result.workItemId,
        title: result.title.split('\n', 1)[0],
        at: result.at,
        deliveryVersion: result.deliveryVersion,
      });
      if (recentArtifacts.size === 50) break;
    }
    if (recentArtifacts.size === 50) break;
  }
  const goalProjectIds = new Set(
    projects.filter((project) => project.goalId).map((project) => project.id),
  );
  const knownGoals = new Set(data.goals?.map((goal) => goal.id));
  const deliveredGoalTasks = items.filter(
    (item) =>
      (item.stage === 'done' || item.stage === 'review') &&
      (goalProjectIds.has(item.projectId) || item.goalIds?.some((id) => knownGoals.has(id))),
  );
  const goalTaskDeliveries: NonNullable<WorkSnapshot['goalTaskDeliveries']> = {};
  if (deliveredGoalTasks.length) {
    const runs = new Map([...snapshot.tasks, ...tasks].map((task) => [task.id, task]));
    const owners = new Map(
      deliveredGoalTasks.flatMap((item) => item.runIds.map((id) => [id, item.id] as const)),
    );
    const latestByItem = new Map<string, WorkResult>();
    for (const result of data.results) {
      if (result.status !== 'done' || workAwaitingContinuation(result)) continue;
      const itemId = result.workItemId || owners.get(rootTaskId(result.taskId, runs));
      if (itemId && (latestByItem.get(itemId)?.at ?? -Infinity) < result.at)
        latestByItem.set(itemId, result);
    }
    for (const item of deliveredGoalTasks) {
      const acceptedResultId = item.stage === 'done' ? item.acceptedResultId : undefined;
      const acceptedVersion = item.stage === 'done' ? item.acceptedDeliveryVersion : undefined;
      const execution = workReviewExecution(item);
      const resultId = acceptedResultId || execution?.resultId;
      const result = resultId ? resultsById.get(resultId) : latestByItem.get(item.id);
      const summary = result?.summary.trim() || '';
      const archived = result?.files || execution?.files || [];
      const files = archived.map(({ path, name, source, snapshotUrl }, index) => ({
        path,
        name,
        source,
        snapshotUrl: result?.files ? workResultFileUrl(result.id, index) : snapshotUrl,
      }));
      const artifacts = item.artifacts.filter(
        (value) => !archived.some((file) => file.source === value || file.path === value),
      );
      const planVersion = execution?.planVersion ?? result?.planVersion;
      const reviewVersion = acceptedResultId
        ? (item.acceptedPlanVersion ?? planVersion)
        : planVersion;
      const criteria =
        item.planHistory?.find((plan) => plan.version === reviewVersion)?.acceptanceCriteria || [];
      const accepted = !!(acceptedResultId || acceptedVersion);
      const acceptance =
        accepted || criteria.length
          ? {
              accepted,
              deliveryVersion:
                acceptedVersion ?? execution?.deliveryVersion ?? result?.deliveryVersion,
              checks: criteria.map((criterion, index) => ({
                criterion,
                review:
                  reviewVersion === planVersion
                    ? execution?.reviews?.find((row) => row.index === index)
                    : undefined,
              })),
            }
          : undefined;
      if (summary || files.length || artifacts.length || acceptance) {
        goalTaskDeliveries[item.id] = { summary, files, artifacts, acceptance };
      }
    }
  }
  if (ctx.current().endpoint !== snapshot.endpoint) throw new Error(t('connectionChanged'));
  return {
    ...snapshot,
    workspace: {
      directory: ctx.projects.workspace(),
      managedRoot: ctx.projects.managedRoot(snapshot.endpoint),
    },
    connectionRevision,
    approvalRevision,
    items,
    itemProjections: Object.keys(itemProjections).length ? itemProjections : undefined,
    splits: workSplitViews(
      data.splits?.filter((row) => row.targetIds.length),
      savedItems,
      data.goals,
    ),
    recentArtifacts: [...recentArtifacts.values()],
    goals: data.goals || [],
    removedItemRunIds: data.removedItemRunIds,
    hiddenProjectSessionIds: data.hiddenProjectSessionIds,
    results: resultPage(data.results, undefined, data.items),
    goalTaskDeliveries,
    importedTaskIds,
    portalWorkflowCallbacks: workCapability?.workflowCallbacks === true,
    agents: [
      {
        id: 'internal',
        name: t('builtInSubagent'),
        available: internalReady,
        canExecute: internalReady,
        ...(internalReady
          ? {
              capabilities: {
                ...(ctx.host.subagentModels && { models: true }),
                steer: workCapability?.steerAttachments !== false,
                attachments:
                  workCapability?.files === true
                    ? ('file' as const)
                    : workCapability?.images === true
                      ? ('image' as const)
                      : undefined,
                steerAttachments: workCapability?.steerAttachments === true,
              },
            }
          : {}),
      },
      ...(external?.agents || []),
    ],
    // A selected import needs its real directory. Keep unresolved placeholders visible
    // in the UI, but never dispatch them as ordinary folderless projects.
    projects: projects
      .filter((project) => !dispatch || project.directory || !selectedProjects.has(project.id))
      .map((project) => namedWorkProject(project, savedData.projectNames)),
    tasks: [...snapshot.tasks, ...tasks].map((task) => ({
      ...task,
      sceneId: task.sceneId || associated.get(task.id) || '',
      projectId: ctx.projects.isManagedDirectory(task.workdir || '')
        ? ctx.projects.ownsExecutionDirectory(snapshot.endpoint, task.workdir!)
          ? resolvedProjectIds.get(path.basename(task.workdir!))
          : undefined
        : (task.projectId && resolvedProjectIds.get(task.projectId)) ||
          (task.workdir ? directoryProject(projects, task.workdir)?.id : undefined),
    })),
  };
}

export async function taskDetail(
  ctx: WorkState,
  task: Pick<SceneTask, 'id' | 'executor' | 'nativeId'>,
  endpoint: string,
  results?: WorkResult[],
) {
  if (!task.executor) return (await ctx.host.readDetails(endpoint, [task.id]))[0];
  const detail = await ctx.host.bridge!.read(task);
  if (!detail.turns?.length) return detail;
  const withStatus = recordedTaskStatus(results ?? (await ctx.items.read(endpoint)).results);
  return {
    ...detail,
    turns: detail.turns.map((turn) => ({ ...turn, task: withStatus(turn.task) })),
  };
}
