import { t } from '../locales/work';
import { t as workText } from '../../shared/locales/work';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { SceneTask, SubagentStep } from '../../shared/subagent/tasks';
import { pathToFileURL } from 'node:url';
import { workDispatchReply } from '../../shared/work/prompts';
import {
  workDirectoryKey,
  workPlanVersionToken,
  workProjectProgress,
  workStatusSummary,
  workSubtaskProgress,
} from '../../shared/work/domain';
import { workUsage as usage, workCreationHint, projectHints } from './prompts';
import { prepareWorkProjectDirectory, workProjectName } from './projects';
import { directoryProject } from '../agent-bridge/project-identity';
import {
  workExecutors,
  workSessionTransport,
  WorkSessionStartError,
} from '../../shared/work/transport';
import { briefBytes, checkWorkFiles, followUpBytes } from '../../shared/work/attachments';
import { workCommandPayload, workCommands, workDocumentation } from './commands';
import { subagentModels, workModelSelection } from './model-selection';
import { AgentError, agentTaskId } from '../agent-bridge/protocol';
import { workSnapshot, taskDetail } from './queries/snapshot';
import { rootTaskId, workTaskSummary, openBlockers, withCurrentLaunch } from './queries/tasks';
import { resultPage } from './queries/results';
import { launchStatus, readLaunch } from './runs/dispatch';
import { runResultPhase } from './runs/collection';
import { projectRuleFields, projectGoal } from './routes/projects';
import { launchNativeSession } from './runs/sessions';
import type { WorkState } from './runtime';
import { internalLaunches, workDeletions, type WorkReview } from './permissions';

function contextPage(ctx: WorkState, snapshot: string, offset: number, endpoint: string) {
  const saved = ctx.contexts.get(snapshot);
  if (!saved || saved.endpoint !== endpoint || saved.expires < Date.now())
    throw new Error(t('snapshotExpired'));
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= saved.text.length)
    throw new Error(t('invalidContextPage'));
  const content = saved.text.slice(offset, offset + 12000);
  const nextOffset = offset + content.length;
  return JSON.stringify({
    task_id: saved.taskId,
    snapshot,
    format: 'json',
    offset,
    totalCharacters: saved.text.length,
    content,
    next:
      nextOffset < saved.text.length
        ? `@work context ${JSON.stringify({ snapshot, offset: nextOffset })}`
        : null,
    note: t('snapshotInstructions'),
  });
}

export async function workContext(
  ctx: WorkState,
  id: string,
  signal?: AbortSignal,
  sceneId?: string,
  review?: WorkReview,
) {
  const { endpoint, connectionRevision } = ctx.current();
  if (!endpoint) throw new Error(t('connectABeingFirst'));
  if (/^work_[0-9a-f-]{36}$/.test(id)) id = 'read-item ' + JSON.stringify({ item_id: id });
  if (id.startsWith('context ')) {
    const page = workCommandPayload(id.slice('context '.length));
    return contextPage(ctx, page.snapshot, page.offset, endpoint);
  }
  const help = workDocumentation(id);
  if (help !== undefined) return help;
  const separator = id.indexOf(' ');
  const command = separator < 0 ? id : id.slice(0, separator);
  if (
    separator >= 0 &&
    ['status', 'results', 'result', 'goal', 'project'].includes(command) &&
    /[|<>&;]/.test(id)
  )
    throw new AgentError(t('singleCommandRequired'), 400);
  if (id.startsWith('status ')) {
    const item = (await ctx.items.read(endpoint)).items.find(
      (row) => row.id === id.slice('status '.length),
    );
    if (!item) throw new Error(t('taskMissing'));
    return JSON.stringify(await readLaunch(ctx, endpoint, item));
  }
  if (id === 'goals' || id.startsWith('goal ') || /^goal_[0-9a-f-]{36}$/.test(id)) {
    const goalId = command === 'goal' ? id.slice(separator + 1).trim() : id === 'goals' ? '' : id;
    const response = await ctx.host.handle(
      new Request(
        `beings://desktop/api/work/goals${goalId ? '/' + encodeURIComponent(goalId) : ''}`,
        {
          headers: { 'X-Being-Endpoint': endpoint },
          signal,
        },
      ),
    );
    if (!response.ok) throw new Error(await response.text());
    return response.text();
  }

  if (id === 'contacts') {
    const response = await ctx.host.contactDirectory(signal ?? new AbortController().signal);
    if (!response.ok) throw new Error(await response.text());
    return pagedContext(ctx, endpoint, id, await response.text());
  }
  if (['share', 'delivery-file', 'reveal-file'].includes(command)) {
    const input = workCommandPayload(id.slice(separator + 1));
    const { items } = await ctx.items.read(endpoint);
    const item = items.find((row) => row.id === input.item_id);
    if (!item) throw new AgentError(t('workItemNotFound'), 404);
    if (command === 'share')
      return JSON.stringify({
        work_url: `beings://work/${item.id}`,
        content: workStatusSummary(withCurrentLaunch(ctx, endpoint, item), items),
      });
    const file = item.executions
      ?.find((run) => run.resultId === input.resultId)
      ?.files?.find((file) => file.source === input.source);
    if (!file) throw new AgentError(t('fileVersionNotFound'), 404);
    return JSON.stringify(
      command === 'reveal-file'
        ? await ctx.host.revealFile(file.path)
        : { ...file, url: pathToFileURL(file.path).href },
    );
  }
  if (['models', 'start-with-files', 'send-with-files', 'steer-with-files'].includes(command)) {
    const input = workCommandPayload(id.slice(separator + 1));
    const dataURL = async (file: File) =>
      `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString('base64')}`;
    const transport: typeof fetch = (url, init) => {
      if (ctx.current().endpoint !== endpoint) throw new AgentError(t('connectionChanged'), 409);
      const request = new Request(url, { ...init, signal });
      return new URL(request.url).hostname === 'desktop'
        ? ctx.host.handle(request)
        : ctx.host.native(request);
    };
    if (command === 'models') {
      if (input.executor === 'internal')
        return pagedContext(
          ctx,
          endpoint,
          command,
          JSON.stringify({
            groups: await subagentModels(ctx, endpoint),
            usesConfiguredModel: true,
          }),
        );
      const adapter = ctx.host.bridge?.adapter(input.executor);
      if (!adapter) throw new AgentError(t('chooseAnAvailableExecutor'), 400);
      const native = workExecutors(endpoint, sceneId, transport, dataURL);
      const source = Object.hasOwn(native, adapter.id) ? native[adapter.id] : adapter;
      if (!source.models) throw new AgentError(t('localCatalogMissing'), 404);
      const groups = await source.models(signal ?? new AbortController().signal);
      return pagedContext(ctx, endpoint, command, JSON.stringify({ groups }));
    }
    const snapshot = await workSnapshot(ctx);
    const starting = command === 'start-with-files';
    const task = starting ? undefined : snapshot.tasks.find((row) => row.id === input.task_id);
    if (!starting && !task) throw new AgentError(t('runSessionNotFound'), 404);
    const project = starting
      ? snapshot.projects.find((row) => row.id === input.project_id)
      : undefined;
    if (starting && input.project_id !== undefined && !project)
      throw new AgentError(t('selectBeingProject'), 404);
    if (starting && ['workdir', 'directory', 'cwd'].some((key) => Object.hasOwn(input, key)))
      throw new AgentError(t('fileLaunchDirectory'), 400);
    const executor = starting ? input.executor || 'internal' : task?.executor || 'internal';
    const agent = snapshot.agents?.find((row) => row.id === executor);
    const mode = agent?.capabilities?.attachments;
    const steering = command === 'steer-with-files';
    if (
      !agent?.available ||
      agent.canExecute === false ||
      !mode ||
      (steering && !agent.capabilities?.steerAttachments)
    )
      throw new AgentError(t('executorAttachmentsUnsupported'), 409);
    const message = input.message ?? '';
    if (
      typeof message !== 'string' ||
      Buffer.byteLength(message) > (starting || steering ? briefBytes : followUpBytes)
    )
      throw new AgentError(t('invalidAttachmentDescription'), 400);
    if (!sceneId || !ctx.host.sceneIds().includes(sceneId))
      throw new AgentError(t('currentConversationRequired'), 400);
    const files = await ctx.host.chooseFiles(mode, project?.name || task?.brief || executor);
    if (!files.length) return JSON.stringify({ cancelled: true });
    if (signal?.aborted || ctx.current().endpoint !== endpoint)
      throw new Error(t('cancelledOrChanged'));
    checkWorkFiles(mode, files);
    const session = workSessionTransport(
      executor,
      endpoint,
      task?.sceneId || sceneId,
      transport,
      dataURL,
    );
    if (starting) {
      const model =
        executor === 'internal'
          ? input.modelSelection
          : await workModelSelection(
              ctx,
              endpoint,
              input.modelSelection,
              executor,
              snapshot.agents,
            );
      const directory =
        project?.directory ||
        (executor === 'internal' ? '' : await ctx.projects.allocateExecutionDirectory(endpoint));
      try {
        return JSON.stringify(
          await session.start(directory, message, model ?? undefined, files, !project?.directory),
        );
      } catch (error) {
        if (error instanceof WorkSessionStartError)
          throw new Error(
            t('sessionCreatedUnconfirmed', {
              value: agentTaskId(executor, error.nativeId),
              message: error.message,
            }),
          );
        throw error;
      }
    }
    const latest = (await workSnapshot(ctx)).tasks.find((row) => row.id === task!.id);
    if (
      !latest ||
      ['queued', 'unknown'].includes(latest.status) ||
      (latest.status === 'running') !== steering
    )
      throw new AgentError(t('runStatusChanged'), 409);
    const turnId =
      steering && executor === 'codex'
        ? (await taskDetail(ctx, latest, endpoint)).turns?.at(-1)?.task.id.split(':')[1]
        : undefined;
    const owner = !steering && snapshot.items?.find((item) => item.runIds.includes(latest.id));
    const projectGoalId = owner
      ? snapshot.projects.find((row) => row.id === owner.projectId)?.goalId
      : undefined;
    const planVersion = owner
      ? workPlanVersionToken(
          owner.planHistory?.at(-1)?.version || 1,
          snapshot.goals?.find((row) => row.id === projectGoalId),
        )
      : undefined;
    return JSON.stringify(
      await session.send(latest, message, {
        action: steering ? 'steer' : 'messages',
        modelSelection: input.modelSelection,
        files,
        turnId,
        planVersion,
      }),
    );
  }
  if (Object.hasOwn(workCommands(), command)) {
    const spec = workCommands()[command];
    const input = separator < 0 ? {} : workCommandPayload(id.slice(separator + 1));
    if (command === 'ask' && Object.hasOwn(input, 'id'))
      throw new AgentError(t('questionUseAnswer'), 400);
    if (command === 'answer' && !Object.hasOwn(input, 'id'))
      throw new AgentError(t('questionIdRequired'), 400);
    let commandScene = sceneId;
    if (!commandScene && input.scene_id !== undefined) {
      if (typeof input.scene_id !== 'string' || !ctx.host.sceneIds().includes(input.scene_id))
        throw new AgentError(t('currentConversationRequired'), 400);
      commandScene = input.scene_id;
    }
    // Dedicated Work tools may omit transport metadata. A saved confirmation
    // already owns its source scene; keep that association when applying it.
    if (!commandScene && typeof input.splitRef === 'string')
      commandScene = (await ctx.items.read(endpoint)).splits?.find(
        (row) => row.id === input.splitRef,
      )?.sceneId;
    const body = { ...input };
    const pathname = spec.path.replace(/:(\w+)/g, (_match, key: string) => {
      const value = body[key];
      const valid = key === 'result_id' ? /^[a-zA-Z0-9_:-]{1,320}$/ : /^[a-zA-Z0-9_-]+$/;
      if (typeof value !== 'string' || !valid.test(value))
        throw new AgentError(t('requiredCommandKey', { key }), 400);
      delete body[key];
      return encodeURIComponent(value);
    });
    const url = new URL(pathname, 'beings://desktop');
    if (spec.method === 'DELETE') {
      for (const [key, value] of Object.entries(body)) {
        if (!spec.query?.includes(key))
          throw new AgentError(t('unsupportedDeleteKey', { key }), 400);
        if (typeof value !== 'boolean') throw new AgentError(t('invalidCascadeOption'), 400);
        url.searchParams.set(key, String(value));
      }
    } else if (spec.confirm) {
      const retry =
        command === 'retry' || (command === 'resolve-blocker' && input.action === 'retry');
      const detail = (retry ? workText('retryRisk') + '\n' : '') + JSON.stringify(input, null, 2);
      const allowed = review
        ? await review.confirm(
            spec.confirm,
            detail,
            undefined,
            undefined,
            retry ? 'retry' : 'impact',
          )
        : await ctx.host.confirmCommand(
            spec.confirm,
            detail,
            signal ?? new AbortController().signal,
          );
      if (!allowed) return JSON.stringify({ cancelled: true });
      if (review && !review.current()) throw new Error(t('cancelledOrChanged'));
      const current = ctx.current();
      if (
        signal?.aborted ||
        current.endpoint !== endpoint ||
        current.connectionRevision !== connectionRevision
      )
        throw new Error(t('cancelledOrChanged'));
    }
    if (spec.requiresScene) body.scene_id = commandScene;
    if (command === 'link-project') {
      if (typeof input.goal_id !== 'string' || Object.hasOwn(body, 'goalId'))
        throw new AgentError(t('goalIdRequired'), 400);
      body.goalId = input.goal_id;
      delete body.goal_id;
    }
    if (command === 'rename-project' && !Object.hasOwn(body, 'name'))
      throw new AgentError(t('provideANewProjectName'), 400);
    if (
      command === 'project-rules' &&
      Object.keys(body).some((key) => !projectRuleFields.includes(key))
    )
      throw new AgentError(t('projectRulesOnly'), 400);
    if (command === 'result-page' && input.before) url.searchParams.set('before', input.before);
    if (spec.view) {
      url.searchParams.set('view', spec.view);
      for (const [key, value] of Object.entries(body)) {
        if (!spec.query?.includes(key) || typeof value !== 'string')
          throw new AgentError(t('invalidReadKey', { key }), 400);
        url.searchParams.set(key, value);
      }
    }
    const hasBody = spec.method === 'PATCH' || spec.method === 'POST';
    if (ctx.current().endpoint !== endpoint) throw new AgentError(t('connectionChanged'), 409);
    const request = new Request(url, {
      method: spec.method,
      headers: {
        'X-Being-Endpoint': endpoint,
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        // Presence identifies a Being command even when its transport omits the scene.
        'X-Work-Scene': commandScene || '',
      },
      body: hasBody ? JSON.stringify(body) : undefined,
      signal,
    });
    if (review && spec.method === 'DELETE') workDeletions.set(request, review);
    if (review && (review.internalOnly || command === 'start')) {
      const { submission, submissionId } = review;
      internalLaunches.set(request, { submission, submissionId });
    }
    const operation = ctx.host.handle(request);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const response =
      command === 'run'
        ? await Promise.race([
            operation,
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), 6000);
            }),
          ]).finally(() => clearTimeout(timer))
        : await operation;
    const workLink = {
      work_id: input.item_id,
      work_url: `beings://work/${input.item_id}`,
      next_step: workDispatchReply,
    };
    if (response) {
      if (!response.ok)
        throw new Error(
          (await response.text()) || t('operationFailed', { status: response.status }),
        );
      if (command === 'create')
        return JSON.stringify({ ...(await response.json()), next_step: workCreationHint });
      if (command === 'run') return JSON.stringify({ ...(await response.json()), ...workLink });
      if (command === 'start')
        return JSON.stringify({ ...(await response.json()), next_step: workDispatchReply });
      const text = await response.text();
      return !spec.view && (spec.method === 'GET' || command === 'file-diff')
        ? pagedContext(ctx, endpoint, command, text)
        : text;
    }
    const item = (await ctx.items.read(endpoint)).items.find((row) => row.id === input.item_id);
    if (!item) throw new Error(t('taskMissing'));
    const launchId = input.dispatch_id || input.request_id || 'initial';
    const status = launchStatus(ctx, endpoint, item, launchId);
    const stillStarting =
      status.status === 'not_started' &&
      ctx.startingItems.get(endpoint + ':' + item.id) === launchId;
    return JSON.stringify({
      ...status,
      ...workLink,
      ...(stillStarting ? { status: 'starting', request_id: launchId } : {}),
    });
  }
  if (command === 'results' || command === 'result') {
    // Read the saved outcome even if another executor's history is slow.
    let tasks: SceneTask[] = [];
    const legacy =
      command === 'results' && separator >= 0
        ? ctx.host.readTasks().then((snapshot) => {
            if (snapshot.endpoint === endpoint) tasks = snapshot.tasks;
          })
        : Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([runResultPhase(ctx, ctx.current(), 'collect'), legacy]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1500);
      }),
    ]).finally(() => clearTimeout(timer));
    const data = await ctx.items.read(endpoint);
    const results = sceneId
      ? data.results.filter((result) => result.sceneId === sceneId)
      : data.results;
    if (command === 'result') {
      const result = results.find((row) => row.id === id.slice(separator + 1));
      if (!result) throw new Error(t('resultOutsideConversation'));
      return JSON.stringify(result);
    }
    let entries: unknown[];
    if (separator < 0) entries = resultPage(results).entries;
    else {
      const ids = new Set(
        id
          .slice(separator + 1)
          .trim()
          .split(/\s+/),
      );
      const items = data.items.filter((item) => ids.has(item.id));
      if (items.length !== ids.size) throw new Error(t('taskMissing'));
      const runs = new Map(tasks.map((task) => [task.id, task]));
      const blockers = openBlockers(data).filter((row) => !sceneId || row.sceneId === sceneId);
      entries = items.map((item) => ({
        pendingDecisions: blockers
          .filter((row) => row.itemId === item.id)
          .map(({ executor, reason, checkOnly }) => ({ executor, reason, checkOnly })),
        work_id: item.id,
        work_url: `beings://work/${item.id}`,
        title: item.title,
        stage: item.stage,
        result:
          item.stage === 'in_progress' && item.activeRun
            ? null
            : (resultPage(
                results.filter(
                  (row) =>
                    row.workItemId === item.id ||
                    item.runIds.includes(rootTaskId(row.taskId, runs)),
                ),
              ).entries[0] ?? null),
      }));
    }
    // The Being tool transport clips oversized lines. Keep each result on its own line.
    return `[\n${entries.map((entry) => JSON.stringify(entry)).join(',\n')}\n]`;
  }
  if (command === 'add-project' || command === 'attach-directory') {
    const input = separator < 0 ? {} : workCommandPayload(id.slice(separator + 1));
    return registerWorkProject(ctx, command === 'attach-directory', input, signal, review);
  }
  if (id.startsWith('directory ')) {
    const directory: unknown = JSON.parse(id.slice('directory '.length));
    if (typeof directory !== 'string' || !path.isAbsolute(directory))
      throw new Error(t('invalidProjectFolder'));
    const resolved = await realpath(directory);
    if (ctx.projects.isManagedDirectory(directory) || ctx.projects.isManagedDirectory(resolved))
      return JSON.stringify({
        allowed:
          ctx.projects.ownsExecutionDirectory(endpoint, resolved) &&
          workDirectoryKey(directory) === workDirectoryKey(resolved),
      });
    return JSON.stringify({
      allowed: !!directoryProject(await ctx.projects.registered(endpoint), resolved),
    });
  }
  const snapshot = await workSnapshot(ctx);
  if (command === 'open-codex') {
    const { task_id } = workCommandPayload(id.slice(separator + 1));
    const task = snapshot.tasks.find((row) => row.id === task_id && row.executor === 'codex');
    await launchNativeSession(ctx, task);
    return JSON.stringify({ task_id });
  }
  if (id === 'recent-artifacts')
    return pagedContext(ctx, endpoint, id, JSON.stringify(snapshot.recentArtifacts || []));
  if (id === 'sessions')
    return pagedContext(
      ctx,
      endpoint,
      id,
      JSON.stringify(snapshot.tasks.map(({ userMessage: _message, ...task }) => task)),
    );
  if (id === 'agents') return JSON.stringify(snapshot.agents);
  if (!id || id === 'projects') {
    const projects = snapshot.projects.map((project) => ({
      ...project,
      progress: workProjectProgress(snapshot.items || [], project.id),
    }));
    return pagedContext(
      ctx,
      endpoint,
      id || 'overview',
      JSON.stringify({
        projectProgressScope: 'top_level_items',
        agents: snapshot.agents,
        projects,
        items: id ? undefined : snapshot.items,
        tasks: id ? undefined : snapshot.tasks.map(({ userMessage: _message, ...task }) => task),
        usage,
      }),
    );
  }
  if (id.startsWith('project ')) {
    const project = snapshot.projects.find((project) => project.id === id.slice('project '.length));
    if (!project) throw new Error(t('projectMissing'));
    const items = snapshot.items?.filter((item) => item.projectId === project.id) || [];
    return pagedContext(
      ctx,
      endpoint,
      id,
      JSON.stringify({
        project,
        projectProgressScope: 'top_level_items',
        progress: workProjectProgress(items, project.id),
        goal: snapshot.goals?.find((goal) => goal.id === project.goalId),
        items,
        tasks: snapshot.tasks
          .filter((task) => task.projectId === project.id)
          .map(({ userMessage: _message, ...task }) => task),
        usage,
      }),
    );
  }
  if (separator >= 0) throw new AgentError(t('unknownCommand', { command }), 400);
  const item = snapshot.items?.find((row) => row.id === id);
  if (!item && !snapshot.tasks.some((task) => task.id === id)) throw new Error(t('taskMissing'));
  const tasks = snapshot.tasks;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const roots = new Set(item?.runIds || []);
  if (!item) {
    let root = byId.get(id)!;
    while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
    roots.add(root.id);
  }
  const chain = tasks
    .filter((task) => {
      let ancestor = task;
      while (ancestor.parentTaskId && byId.has(ancestor.parentTaskId))
        ancestor = byId.get(ancestor.parentTaskId)!;
      return roots.has(ancestor.id);
    })
    .sort((a, b) => a.createdAt - b.createdAt);
  const details = await Promise.all(chain.map((task) => taskDetail(ctx, task, snapshot.endpoint)));
  if (signal?.aborted || ctx.current().endpoint !== endpoint)
    throw new Error(t('contextReadCancelled'));
  const summarize = (steps: SubagentStep[]) =>
    steps.map(({ attachments, ...step }) =>
      attachments?.length
        ? { ...step, attachments: attachments.map(({ type, name }) => ({ type, name })) }
        : step,
    );
  const conversation = details.map(({ taskId, steps, turns }, index) => ({
    taskId,
    steps: summarize(steps),
    turns: turns?.map((turn) => ({ task: turn.task, steps: summarize(turn.steps) })),
    request: chain[index].userMessage || chain[index].brief,
  }));
  const project = item && snapshot.projects.find((row) => row.id === item.projectId);
  const children =
    item &&
    snapshot.items
      ?.filter((row) => row.parentId === item.id)
      .map((row) => workTaskSummary(row, project?.rules));
  const text = JSON.stringify({
    item,
    splits:
      item && snapshot.splits?.filter((row) => row.targets.some((target) => target.id === item.id)),
    project: project && { id: project.id, name: project.name, goalId: project.goalId },
    children,
    subtaskProgress: item && workSubtaskProgress(snapshot.items || [], item.id),
    tasks: chain,
    conversation,
  });
  return pagedContext(ctx, endpoint, id, text);
}

function pagedContext(ctx: WorkState, endpoint: string, id: string, text: string) {
  if (text.length <= 12000) return text;
  for (const [key, saved] of ctx.contexts)
    if (saved.expires < Date.now() || saved.endpoint !== endpoint) ctx.contexts.delete(key);
  if (ctx.contexts.size >= 8) ctx.contexts.delete(ctx.contexts.keys().next().value!);
  const token = randomUUID();
  ctx.contexts.set(token, { endpoint, taskId: id, text, expires: Date.now() + 600000 });
  return contextPage(ctx, token, 0, endpoint);
}

async function registerWorkProject(
  ctx: WorkState,
  attach: boolean,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  review?: WorkReview,
) {
  const runtime = ctx.current();
  const { endpoint } = runtime;
  const check = () => {
    if (
      !endpoint ||
      signal?.aborted ||
      !ctx.host.isCurrentRuntime(runtime) ||
      (review && !review.current())
    )
      throw new Error(t('projectCreationCancelled'));
  };
  check();
  const projectId = typeof input.project_id === 'string' ? input.project_id : '';
  if (attach && !/^[A-Za-z0-9_-]{1,160}$/.test(projectId))
    throw new AgentError(t('projectIdRequired'), 400);
  if (review && !input.directory) throw new AgentError(t('absoluteProjectPath'), 400);
  if (
    input.create_directory !== undefined &&
    (typeof input.create_directory !== 'boolean' || input.directory === undefined)
  )
    throw new AgentError(t('createDirectoryPath'), 400);
  const goalId = attach ? undefined : await projectGoal(ctx, endpoint, input.goal_id);
  const prepared =
    input.directory !== undefined || attach
      ? await prepareWorkProjectDirectory(input.directory, input.create_directory === true, check)
      : undefined;
  let directory = prepared?.directory;
  if (prepared) {
    const name = attach
      ? projectId
      : input.name === undefined
        ? path.basename(prepared.directory) || prepared.directory
        : workProjectName(input.name);
    const registration =
      review &&
      (await ctx.projects.registration(
        endpoint,
        prepared,
        review.submission,
        attach ? projectId : '',
        name,
        goalId,
        runtime.workspace,
      ));
    check();
    const existing = registration?.project;
    if (registration?.reused && existing) {
      const { id, name, directory, goalId, createdAt } = existing;
      return JSON.stringify({
        project: { id, name, directory, goalId, createdAt },
        usage: projectHints.linked,
      });
    }
    const targetGoal = goalId || existing?.goalId;
    const detail = [
      t('projectReviewName', { name: JSON.stringify(existing?.name ?? name) }),
      existing?.id,
      targetGoal && t('projectReviewGoal', { id: JSON.stringify(targetGoal) }),
      prepared.directory,
    ]
      .filter(Boolean)
      .join('\n');
    const message = prepared.create ? t('createProjectDirectory') : t('registerProjectDirectory');
    const allowed = review
      ? await review.confirm(message, detail, 'directory')
      : await ctx.host.confirmCommand(message, detail, signal ?? new AbortController().signal);
    if (!allowed) return JSON.stringify({ cancelled: true });
    if (prepared.review) prepared.review.remember = allowed === 'always';
  } else if (input.name === undefined) {
    directory = (await ctx.host.chooseProject()) || undefined;
    if (!directory && !signal?.aborted) return JSON.stringify({ cancelled: true });
  }
  check();
  const project = attach
    ? await ctx.projects.attachDirectory(endpoint, projectId, directory, prepared)
    : await ctx.projects.add(
        endpoint,
        { directory, name: input.name },
        goalId,
        undefined,
        prepared,
      );
  return JSON.stringify({
    project,
    usage: project.directory ? projectHints.linked : projectHints.standalone,
  });
}
