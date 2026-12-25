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
  fromShell: boolean,
): Promise<Response> {
  const [, id, action] = agent;
  const scene = request.headers.has('X-Work-Scene');
  const local = !scene && fromShell;
  if (!id && request.method === 'GET') {
    ctx.host.bridge?.invalidate();
    const [snapshot, external] = await Promise.all([
      ctx.host.readTasks(),
      ctx.host.bridge?.connections(() => ctx.host.onChanged?.(runtime.endpoint)),
    ]);
    const ready = !!snapshot.subagentReady;
    const internal: WorkAgentConnection = {
      id: 'internal',
      ...ctx.host.bridge?.newSessionSettings('internal'),
      updateMode: ctx.host.bridge?.updateMode,
      checkingUpdates: ctx.host.bridge?.checkingUpdates,
      ...ctx.host.bridge?.permissionSettings('internal'),
      name: t('builtInSubagent'),
      available: ready,
      canExecute: ready,
      ...(ctx.host.subagentModels && { capabilities: { models: true } }),
      ...(ready ? {} : { diagnostic: 'unavailable', message: t('checkSubagent') }),
    };
    const rows = [internal, ...(external || [])];
    if (scene) {
      for (const row of rows) {
        delete row.command;
        delete row.executable;
        if (row.runtime) row.runtime = { ...row.runtime, loginCommand: undefined };
      }
    }
    return Response.json(rows, { headers });
  }
  if (id === 'internal' && action === 'models' && request.method === 'GET')
    return Response.json(await subagentModels(ctx, runtime.endpoint), { headers });
  if (!ctx.host.bridge) throw new AgentError(t('connectionNotReady'), 503);
  if (request.method === 'PATCH' && !action) {
    const body = await request.json().catch(() => null);
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      new URL(request.url).search
    )
      throw new AgentError(t('executionPermissionRequired'), 400);
    const bridge = ctx.host.bridge;
    let saved;
    if (id && typeof body.enabled === 'boolean')
      saved = await bridge.setExecutionEnabled(id, body.enabled);
    else if (id && Object.hasOwn(body, 'permission'))
      saved = await bridge.setPermission(id, body.permission);
    else {
      if (!local) return new Response(null, { status: 403, headers });
      if (!id && Object.hasOwn(body, 'updateMode')) {
        saved = await bridge.setUpdateMode(body.updateMode);
        void bridge.checkUpdates();
      } else if (!id && Object.hasOwn(body, 'defaultAgent'))
        saved = await bridge.setDefaultAgent(body.defaultAgent);
      else throw new AgentError(t('executionPermissionRequired'), 400);
    }
    ctx.host.onChanged?.(runtime.endpoint);
    return Response.json(saved, { headers });
  }
  if (
    (action === 'login' || action === 'choose-executable' || action === 'reset-executable') &&
    request.method === 'POST'
  ) {
    if (!local) return new Response(null, { status: 403, headers });
    if (request.body || new URL(request.url).search)
      throw new AgentError(t('invalidExecutorSource'), 400);
    if (action === 'login') {
      await ctx.host.bridge.login(id);
      return Response.json({ opened: true }, { headers });
    }
    const choose = action === 'choose-executable' ? ctx.host.chooseAgentExecutable : null;
    if (choose === undefined) throw new AgentError(t('connectionNotReady'), 503);
    const result = await ctx.host.bridge.configureExecutable(id, choose, () =>
      ctx.checkRequest(runtime.endpoint, request.signal),
    );
    if (result.changed) ctx.host.onChanged?.(runtime.endpoint);
    return Response.json(result, { headers });
  }
  if (action === 'models' && request.method === 'GET') {
    const adapter = ctx.host.bridge.adapter(id);
    if (!adapter.models) throw new AgentError(t('localCatalogMissing'), 404);
    return Response.json(await adapter.models(request.signal), { headers });
  }
  if (
    (action === 'install' || action === 'upgrade' || action === 'source') &&
    request.method === 'POST'
  ) {
    const choice = action === 'source' ? await request.json().catch(() => null) : undefined;
    if (
      action === 'source' &&
      (!choice ||
        Object.keys(choice).length !== 1 ||
        (choice.source !== 'managed' && choice.source !== 'external'))
    )
      throw new AgentError(t('invalidExecutorSource'), 400);
    const result = await ctx.host.bridge.install(id, choice?.source ?? action);
    if (result.changed) ctx.host.onChanged?.(runtime.endpoint);
    return Response.json(
      { installed: true, ...result },
      { status: action === 'install' ? 201 : 200, headers },
    );
  }
  if (action === 'connect' && request.method === 'POST') {
    await ctx.host.bridge.connect(id);
    ctx.host.onChanged?.(runtime.endpoint);
    return Response.json({ restartRequired: true }, { headers });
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
        (
          await ctx.host.bridge?.snapshot(selection.taskIds, { projectIds: added })
        )?.projects.filter((project) => !ctx.projects.isManagedDirectory(project.directory)) || [];
      const aliases = codexProjectAliases(catalog);
      const selected = new Set(added.map((id) => aliases.get(id) || id));
      const restored = new Set(
        catalog
          .filter((project) => selected.has(project.id))
          .map((project) => workDirectoryKey(project.directory)),
      );
      if (
        removed.some(
          (project) => project.directory && restored.has(workDirectoryKey(project.directory)),
        )
      ) {
        await ctx.projects.pruneRemoved(runtime.endpoint);
        await ctx.items.update(runtime.endpoint, (data) => {
          data.removedProjects = data.removedProjects?.filter(
            (project) => !project.directory || !restored.has(workDirectoryKey(project.directory)),
          );
        });
      }
    }
    ctx.host.bridge?.invalidate();
    ctx.host.onChanged?.(runtime.endpoint);
    return Response.json(selection, { headers });
  }
  if (request.method !== 'GET') return new Response(null, { status: 405, headers });
  if (request.headers.get('Cache-Control') === 'no-cache') ctx.host.bridge?.invalidate();
  const [selection, data] = await Promise.all([
    ctx.imports.read(runtime.endpoint),
    ctx.items.read(runtime.endpoint),
  ]);
  const managed = managedNativeSessions(data);
  const taskIds = selection.taskIds.filter((id) => !managed.has(id));
  const external = await ctx.host.bridge?.snapshot(taskIds, { discover: true });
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
  const projectIds = (
    await ctx.imports.reconcileProjects(runtime.endpoint, selection, codexProjectAliases(projects))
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
