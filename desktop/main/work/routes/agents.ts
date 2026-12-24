import { t } from '../../locales/work';
import { pluginWorkSession } from '../plugin-views';
import { workDirectoryKey } from '../../../shared/work/domain';
import { codexProjectAliases, namedWorkProject } from '../projects';
import type { WorkAgentConnection } from '../../../shared/work/executor';
import { managedNativeSessions } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import type { PluginWorkImports } from '../../../../plugins/sdk';
import type { WorkEndpoint, WorkState } from '../runtime';
import { subagentModels } from '../model-selection';

export async function agentRequest(
  ctx: WorkState,
  request: Request,
  runtime: WorkEndpoint,
  headers: Record<string, string>,
  agent: RegExpExecArray,
): Promise<Response> {
  const [, id, action] = agent;
  if (!id && request.method === 'GET') {
    ctx.host.bridge?.invalidate();
    const [snapshot, external, configured] = await Promise.all([
      ctx.host.readTasks(),
      ctx.host.bridge?.connections(),
      ctx.host.internalExecutionEnabled?.(),
    ]);
    const enabled = configured ?? snapshot.subagentEnabled ?? true;
    const ready = enabled && !!snapshot.subagentReady;
    const internal: WorkAgentConnection = {
      id: 'internal',
      ...ctx.host.bridge?.permissionSettings('internal'),
      name: t('builtInSubagent'),
      enabled,
      available: ready,
      canExecute: ready,
      ...(ctx.host.subagentModels && { capabilities: { models: true } }),
      ...(ready || !enabled ? {} : { diagnostic: 'unavailable', message: t('checkSubagent') }),
    };
    return Response.json([internal, ...(external || [])], { headers });
  }
  if (id === 'internal' && action === 'models' && request.method === 'GET')
    return Response.json(await subagentModels(ctx, runtime.endpoint), { headers });
  if (!ctx.host.bridge) throw new AgentError(t('connectionNotReady'), 503);
  if (action === 'models' && request.method === 'GET') {
    const adapter = ctx.host.bridge.adapter(id);
    if (!adapter.models) throw new AgentError(t('localCatalogMissing'), 404);
    return Response.json(await adapter.models(request.signal), { headers });
  }
  if (action === 'install' && request.method === 'POST') {
    await ctx.host.bridge.install(id);
    ctx.host.onChanged?.(runtime.endpoint);
    return Response.json({ installed: true }, { status: 201, headers });
  }
  if (action === 'connect' && request.method === 'POST') {
    await ctx.host.bridge.connect(id);
    ctx.host.onChanged?.(runtime.endpoint);
    return Response.json({ restartRequired: true }, { headers });
  }
  if (id && !action && request.method === 'PATCH') {
    const body = await request.json().catch(() => null);
    if (
      !body ||
      Object.keys(body).length !== 1 ||
      (typeof body.enabled !== 'boolean' && !Object.hasOwn(body, 'permission'))
    )
      throw new AgentError(t('executionPermissionRequired'), 400);
    if (id === 'internal' && typeof body.enabled === 'boolean') {
      if (!ctx.host.setInternalExecution) throw new AgentError(t('connectionNotReady'), 503);
      await ctx.host.setInternalExecution(runtime.endpoint, body.enabled);
      ctx.host.onChanged?.(runtime.endpoint);
      return Response.json({ id, enabled: body.enabled }, { headers });
    }
    const saved = await ('permission' in body
      ? ctx.host.bridge.setPermission(id, body.permission)
      : ctx.host.bridge.setExecutionEnabled(id, body.enabled));
    ctx.host.onChanged?.(runtime.endpoint);
    return Response.json(saved, { headers });
  }
  return new Response(null, { status: 405, headers });
}

export async function importRequest(
  ctx: WorkState,
  request: Request,
  runtime: WorkEndpoint,
  headers: Record<string, string>,
  overview: boolean,
): Promise<Response> {
  if (request.method === 'POST' || request.method === 'PATCH') {
    const input = await request.json();
    const patch = request.method === 'PATCH';
    const selection = await ctx.imports.save(runtime.endpoint, input, patch).catch((error) => {
      throw new AgentError(error.message, 400);
    });
    const added: string[] = (patch ? input.add : input)?.projectIds || [];
    const removed = added.length
      ? (await ctx.items.read(runtime.endpoint)).removedProjects
      : undefined;
    if (added.length && removed?.length) {
      const catalog =
        (await ctx.host.bridge?.snapshot(selection.taskIds))?.projects.filter(
          (project) => !ctx.projects.isManagedDirectory(project.directory),
        ) || [];
      const aliases = codexProjectAliases(catalog);
      const resolve = (id: string) => aliases.get(id) || id;
      const selected = new Set(selection.projectIds.map(resolve));
      const addedIds = new Set(added.map(resolve));
      const restored = catalog.filter((row) => selected.has(row.id) && addedIds.has(row.id));
      const directories = new Set(restored.map((row) => workDirectoryKey(row.directory)));
      const ids = new Set(restored.map((row) => row.id));
      const isRestored = (row: { id: string; directory: string }) =>
        row.directory ? directories.has(workDirectoryKey(row.directory)) : ids.has(resolve(row.id));
      if (removed.some(isRestored)) {
        await ctx.projects.pruneRemoved(runtime.endpoint);
        await ctx.items.update(runtime.endpoint, (data) => {
          data.removedProjects = data.removedProjects?.filter((row) => !isRestored(row));
        });
      }
    }
    ctx.host.bridge?.invalidate();
    ctx.host.onChanged?.(runtime.endpoint);
    return Response.json(selection, { headers });
  }
  if (request.method !== 'GET') return new Response(null, { status: 405, headers });
  const [selection, data] = await Promise.all([
    ctx.imports.read(runtime.endpoint),
    ctx.items.read(runtime.endpoint),
  ]);
  const managed = managedNativeSessions(data);
  const taskIds = selection.taskIds.filter((id) => !managed.has(id));
  const external = await ctx.host.bridge?.snapshot(taskIds);
  const projects =
    external?.projects
      .filter((project) => !ctx.projects.isManagedDirectory(project.directory))
      .map((project) => namedWorkProject(project, data.projectNames)) || [];
  const removedDirs = new Set(
    data.removedProjects
      ?.filter((row) => row.directory)
      .map((row) => workDirectoryKey(row.directory)),
  );
  const removedIds = new Set(
    projects
      .filter((project) => removedDirs.has(workDirectoryKey(project.directory)))
      .map((project) => project.id),
  );
  const aliases = codexProjectAliases(projects);
  for (const row of data.removedProjects ?? [])
    if (!row.directory) removedIds.add(aliases.get(row.id) || row.id);
  const projectIds = (
    await ctx.imports.reconcileProjects(runtime.endpoint, selection, aliases)
  ).filter((id) => !removedIds.has(id));
  const tasks =
    external?.tasks.filter(
      (task) => !managed.has(task.id) && !ctx.projects.isManagedDirectory(task.workdir || ''),
    ) || [];
  if (overview)
    return Response.json(
      {
        projectIds,
        taskIds,
        projects: projects.map(({ id, name, executor }) => ({ id, name, executor })),
        sessions: tasks.map(pluginWorkSession),
      } satisfies PluginWorkImports,
      { headers },
    );
  return Response.json(
    {
      projectIds,
      taskIds,
      projects,
      tasks,
      agents: external?.agents.filter((agent) => agent.capabilities?.historyImport !== false) || [],
    },
    { headers },
  );
}
