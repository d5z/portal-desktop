import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { SceneTask, SubagentStep } from '../../shared/subagent';
import { pathToFileURL } from 'node:url';
import { workDirectoryKey, workDispatchReply, workPlanVersionToken, workProjectProgress, workStatusSummary, workSubtaskProgress } from '../../shared/work/domain';
import { workFallbackInstructions, workPlanningInstructions, workSceneInstructions } from '../../shared/work/split';
import { prepareWorkProjectDirectory } from './projects';
import { directoryProject } from '../agent-bridge/project-identity';
import { workExecutors, workSessionTransport, WorkSessionStartError } from '../../shared/work/transport';
import { agvExecutor } from '../../shared/work/executor';
import { checkWorkFiles } from '../../shared/work/attachments';
import { workCommands } from './commands';
import { workModelSelection } from './items';
import { AgentError, agentTaskId } from '../agent-bridge/protocol';
import { workSnapshot, taskDetail } from './queries/snapshot';
import { rootTaskId, workTaskSummary, openBlockers } from './queries/tasks';
import { resultPage } from './queries/results';
import { launchStatus, recoverLaunch } from './runs/dispatch';
import { runResultPhase } from './runs/collection';
import { projectRuleFields, projectGoal } from './routes/projects';
import { launchNativeSession } from './routes/sessions';
import type { WorkState } from './runtime';

function workCommandPayload(raw: string) {
  const json = raw.trim();
  const value = JSON.parse(json.startsWith("'") && json.endsWith("'") ? json.slice(1, -1) : json);
  const payload = typeof value === 'string' ? JSON.parse(value) : value;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new AgentError('请在事项命令后传入 JSON 对象。', 400);
  return payload;
}

function contextPage(ctx: WorkState, snapshot: string, offset: number, endpoint: string) {
  const saved = ctx.contexts.get(snapshot);
  if (!saved || saved.endpoint !== endpoint || saved.expires < Date.now()) throw new Error('上下文快照已过期，请重新读取任务。');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= saved.text.length) throw new Error('上下文页码无效。');
  const content = saved.text.slice(offset, offset + 12000);
  const nextOffset = offset + content.length;
  return JSON.stringify({ task_id: saved.taskId, snapshot, format: 'json', offset, totalCharacters: saved.text.length, content, next: nextOffset < saved.text.length ? `@work context ${JSON.stringify({ snapshot, offset: nextOffset })}` : null, note: '按 offset 顺序拼接 content 得到完整 JSON；继续读取 next，直到 next 为 null。快照保留 10 分钟。' });
}

export async function workContext(ctx: WorkState, id: string, signal?: AbortSignal, sceneId?: string) {
  const endpoint = ctx.current().endpoint;
  if (!endpoint) throw new Error('请先连接 Being。');
  if (/^work_[0-9a-f-]{36}$/.test(id)) id = 'read-item ' + JSON.stringify({ item_id: id });
  if (id.startsWith('context ')) {
    const page = workCommandPayload(id.slice('context '.length));
    return contextPage(ctx, page.snapshot, page.offset, endpoint);
  }
  if (id === 'plan') return workPlanningInstructions;
  const separator = id.indexOf(' ');
  const command = separator < 0 ? id : id.slice(0, separator);
  if (separator >= 0 && ['status', 'results', 'result', 'goal', 'project'].includes(command) && /[|<>&;]/.test(id))
    throw new AgentError('请在 portal_exec 中单独执行一条 @work 命令，移除管道、重定向和拼接的 shell 命令。', 400);
  if (id.startsWith('status ')) {
    const item = (await ctx.items.read(endpoint)).items.find(row => row.id === id.slice('status '.length));
    if (!item) throw new Error('事项任务不存在或不属于当前 Being。');
    return JSON.stringify(await recoverLaunch(ctx, endpoint, item));
  }
  if (id === 'goals' || id.startsWith('goal ') || /^goal_[0-9a-f-]{36}$/.test(id)) {
    const goalId = command === 'goal' ? id.slice(separator + 1).trim() : id === 'goals' ? '' : id;
    const response = await ctx.host.handle(new Request(`beings://desktop/api/work/goals${goalId ? '/' + encodeURIComponent(goalId) : ''}`, {
      headers: { 'X-Being-Endpoint': endpoint }, signal,
    }));
    if (!response.ok) throw new Error(await response.text());
    return response.text();
  }
  if (id === 'help' || id === '--help') return JSON.stringify({
    syntax: '在 portal_exec 中单独执行一条 @work 命令，不加 shell 管道或重定向。写操作使用命令名 + JSON 对象，路径中的 :item_id 等占位符是必填字段。无参数命令直接调用。',
    scene: workSceneInstructions,
    fallback: workFallbackInstructions,
    example: '@work run {"item_id":"<事项 ID>","scene_id":"<当前场景 ID>","executor":"codex"}',
    cli: '通过 portal_exec 调用 heart-portal work --help 或 @work cli --help。命令组和具体动作都支持 --help。',
    commands: workCommands,
    context: ['plan', 'progress', 'goals', 'goal <goal_id>', 'projects', 'project <project_id>', 'agents',
      'add-project {"name":"…","goal_id":"…","directory":"<绝对路径>","create_directory":true}; 选择已有目录时省略 create_directory，创建目录时父目录须已存在。「始终允许」直接登记指定目录，「每次询问」先确认目录。',
      'attach-directory {"project_id":"…","directory":"<绝对路径>","create_directory":true}; 为无目录项目关联或新建目录，使用同一权限规则。',
      '<work_id> (task summary)', 'status <work_id> (dispatch receipt)', 'result <result_id>', 'results [work_id …]', 'context {snapshot,offset} (legacy)',
      'models {executor}', 'share {item_id} (status draft; send via Town only when requested)',
      'start-with-files {project_id?,executor?,modelSelection?,message?}; user selects attachments in the client',
      'send-with-files {task_id,message?}', 'steer-with-files {task_id,message?}', 'sessions', 'recent-artifacts', 'contacts',
      'open-codex {task_id}', 'delivery-file {item_id,resultId,source} (preview link)', 'reveal-file {item_id,resultId,source}'],
  });
  if (id === 'contacts') {
    const response = await ctx.host.contactDirectory(signal ?? new AbortController().signal);
    if (!response.ok) throw new Error(await response.text());
    return pagedContext(ctx, endpoint, id, await response.text());
  }
  if (['share', 'delivery-file', 'reveal-file'].includes(command)) {
    const input = workCommandPayload(id.slice(separator + 1));
    const item = (await ctx.items.read(endpoint)).items.find(row => row.id === input.item_id);
    if (!item) throw new AgentError('工作不存在。', 404);
    if (command === 'share') return JSON.stringify({ work_url: `beings://work/${item.id}`, content: workStatusSummary(item) });
    const file = item.executions?.find(run => run.resultId === input.resultId)?.files?.find(file => file.source === input.source);
    if (!file) throw new AgentError('找不到指定的文件版本。', 404);
    return JSON.stringify(command === 'reveal-file' ? await ctx.host.revealFile(file.path) : { ...file, url: pathToFileURL(file.path).href });
  }
  if (['models', 'start-with-files', 'send-with-files', 'steer-with-files'].includes(command)) {
    const input = workCommandPayload(id.slice(separator + 1));
    const dataURL = async (file: File) => `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString('base64')}`;
    const transport: typeof fetch = (url, init) => {
      const request = new Request(url, { ...init, signal });
      return new URL(request.url).hostname === 'desktop' ? ctx.host.handle(request) : ctx.host.native(request);
    };
    if (command === 'models') {
      if (input.executor === 'internal') return JSON.stringify({ groups: [], usesConfiguredModel: true });
      if (input.executor === agvExecutor.id) {
        const groups = await ctx.host.bridge?.adapter(agvExecutor.id).models?.(signal ?? new AbortController().signal);
        if (!groups) throw new AgentError('Antigravity CLI 模型目录尚未就绪。', 503);
        return pagedContext(ctx, endpoint, command, JSON.stringify({ groups }));
      }
      const native = workExecutors(endpoint, sceneId, transport, dataURL);
      if (!Object.hasOwn(native, input.executor)) throw new AgentError('请选择可用的执行器。', 400);
      return pagedContext(ctx, endpoint, command, JSON.stringify({ groups: await native[input.executor].models(signal ?? new AbortController().signal) }));
    }
    const snapshot = await workSnapshot(ctx);
    const starting = command === 'start-with-files';
    const task = starting ? undefined : snapshot.tasks.find(row => row.id === input.task_id);
    if (!starting && !task) throw new AgentError('执行会话不存在。', 404);
    const project = starting ? snapshot.projects.find(row => row.id === input.project_id) : undefined;
    if (starting && input.project_id !== undefined && !project) throw new AgentError('请选择当前 Being 的事项项目。', 404);
    if (starting && ['workdir', 'directory', 'cwd'].some(key => Object.hasOwn(input, key)))
      throw new AgentError('选文件启动暂不支持覆盖工作目录。请使用已授权项目或默认工作空间。', 400);
    const executor = starting ? input.executor || 'internal' : task?.executor || 'internal';
    const agent = snapshot.agents?.find(row => row.id === executor);
    const mode = agent?.capabilities?.attachments;
    const steering = command === 'steer-with-files';
    if (!agent?.available || agent.canExecute === false || !mode || (steering && !agent.capabilities?.steerAttachments))
      throw new AgentError('执行器当前无法接收此操作的附件。', 409);
    const message = input.message ?? '';
    if (typeof message !== 'string' || message.length > 16000) throw new AgentError('请输入有效的附件说明。', 400);
    if (!sceneId || !ctx.host.sceneIds().includes(sceneId)) throw new AgentError('请选择当前客户端对话。', 400);
    const files = await ctx.host.chooseFiles(mode, project?.name || task?.brief || executor);
    if (!files.length) return JSON.stringify({ cancelled: true });
    if (signal?.aborted || ctx.current().endpoint !== endpoint) throw new Error('操作已取消或 Being 已切换。');
    checkWorkFiles(mode, files);
    const session = workSessionTransport(executor, endpoint, task?.sceneId || sceneId, transport, dataURL);
    if (starting) {
      const model = workModelSelection(input.modelSelection, executor);
      const directory = project?.directory || (executor === 'internal' ? '' : await ctx.projects.allocateExecutionDirectory(endpoint));
      try { return JSON.stringify(await session.start(directory, message, model ?? undefined, files, !project?.directory)); }
      catch (error) {
        if (error instanceof WorkSessionStartError)
          throw new Error(`已创建会话 ${agentTaskId(executor, error.nativeId)}，请先核对首轮执行。原因：${error.message}`);
        throw error;
      }
    }
    const latest = (await workSnapshot(ctx)).tasks.find(row => row.id === task!.id);
    if (!latest || ['queued', 'unknown'].includes(latest.status) || (latest.status === 'running') !== steering)
      throw new AgentError('运行状态已变化，请重新查看会话。', 409);
    const turnId = steering && executor === 'codex' ? (await taskDetail(ctx, latest, endpoint)).turns?.at(-1)?.task.id.split(':')[1] : undefined;
    const owner = !steering && snapshot.items?.find(item => item.runIds.includes(latest.id));
    const projectGoalId = owner ? snapshot.projects.find(row => row.id === owner.projectId)?.goalId : undefined;
    const planVersion = owner ? workPlanVersionToken(owner.planHistory?.at(-1)?.version || 1, snapshot.goals?.find(row => row.id === projectGoalId)) : undefined;
    return JSON.stringify(await session.send(latest, message, { action: steering ? 'steer' : 'messages', files, turnId, planVersion }));
  }
  if (Object.hasOwn(workCommands, command)) {
    const spec = workCommands[command];
    const input = separator < 0 ? {} : workCommandPayload(id.slice(separator + 1));
    if (command === 'ask' && Object.hasOwn(input, 'id')) throw new AgentError('请用 task.answer 操作已有问题。', 400);
    if (command === 'answer' && !Object.hasOwn(input, 'id')) throw new AgentError('请在参数中提供要操作的问题 ID。', 400);
    let commandScene = sceneId;
    if (!commandScene && input.scene_id !== undefined) {
      if (typeof input.scene_id !== 'string' || !ctx.host.sceneIds().includes(input.scene_id)) throw new AgentError('请选择当前客户端对话。', 400);
      commandScene = input.scene_id;
    }
    // Dedicated Work tools may omit transport metadata. A saved confirmation
    // already owns its source scene; keep that association when applying it.
    if (!commandScene && typeof input.splitRef === 'string')
      commandScene = (await ctx.items.read(endpoint)).splits?.find(row => row.id === input.splitRef)?.sceneId;
    const body = { ...input };
    const pathname = spec.path.replace(/:(\w+)/g, (_match, key: string) => {
      const value = body[key];
      const valid = key === 'result_id' ? /^[a-zA-Z0-9_:-]{1,320}$/ : /^[a-zA-Z0-9_-]+$/;
      if (typeof value !== 'string' || !valid.test(value)) throw new AgentError('事项命令需要有效的 ' + key, 400);
      delete body[key];
      return encodeURIComponent(value);
    });
    const url = new URL(pathname, 'beings://desktop');
    let deletionScope = '';
    if (spec.method === 'DELETE') {
      for (const [key, value] of Object.entries(body)) {
        if (!spec.query?.includes(key)) throw new AgentError('此删除操作不支持参数 ' + key + '。', 400);
        if (typeof value !== 'boolean') throw new AgentError('级联选项必须是明确的布尔值。', 400);
        url.searchParams.set(key, String(value));
      }
      if (command === 'delete-goal')
        deletionScope = (input.deleteProjects === true ? '同时删除该目标所属的项目及其任务。' : '保留关联项目和任务，仅解除它们与该目标的关系。') + '\n';
      if (command === 'delete-project')
        deletionScope = (input.deleteTasks === true ? '同时删除该项目下的事项任务。' : '保留任务并移到未分配项目。') + ' 保留原生会话和实际文件。\n';
    }
    if (spec.confirm) {
      const livePermissionMode = command === 'delete' || command === 'resolve-blocker'
        || (command === 'delete-goal' && !input.deleteProjects)
        || (command === 'delete-project' && !input.deleteTasks);
      if (!livePermissionMode || ctx.host.permissionMode() !== 'full-access') {
        const allowed = await ctx.host.confirmCommand(spec.confirm, deletionScope + JSON.stringify(input, null, 2), signal ?? new AbortController().signal, livePermissionMode);
        if (!allowed) return JSON.stringify({ cancelled: true });
      }
      if (signal?.aborted || ctx.current().endpoint !== endpoint) throw new Error('操作已取消或 Being 已切换。');
    }
    if (spec.requiresScene) body.scene_id = commandScene;
    if (command === 'link-project') {
      if (typeof input.goal_id !== 'string' || Object.hasOwn(body, 'goalId'))
        throw new AgentError('请通过 goal_id 指定所属目标，解除关联时传空字符串。', 400);
      body.goalId = input.goal_id;
      delete body.goal_id;
    }
    if (command === 'rename-project' && !Object.hasOwn(body, 'name')) throw new AgentError('请提供新的项目名称。', 400);
    if (command === 'project-rules' && Object.keys(body).some(key => !projectRuleFields.includes(key)))
      throw new AgentError('请仅提交要修改的项目执行和审核规则。', 400);
    if (command === 'result-page' && input.before) url.searchParams.set('before', input.before);
    if (spec.view) {
      url.searchParams.set('view', spec.view);
      for (const [key, value] of Object.entries(body)) {
        if (!spec.query?.includes(key) || typeof value !== 'string') throw new AgentError('无效的事项读取参数 ' + key, 400);
        url.searchParams.set(key, value);
      }
    }
    const hasBody = spec.method === 'PATCH' || spec.method === 'POST';
    const operation = ctx.host.handle(new Request(url, {
      method: spec.method, headers: { 'X-Being-Endpoint': endpoint, ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        // Presence identifies a Being command even when its transport omits the scene.
        'X-Work-Scene': commandScene || '' },
      body: hasBody ? JSON.stringify(body) : undefined, signal,
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const response = command === 'run' ? await Promise.race([
      operation,
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 6000); }),
    ]).finally(() => clearTimeout(timer)) : await operation;
    const workLink = { work_id: input.item_id, work_url: `beings://work/${input.item_id}`, next_step: workDispatchReply };
    if (response) {
      if (!response.ok) throw new Error(await response.text() || '事项操作失败，请核对对象 ID（' + response.status + '）。');
      if (command === 'create') return JSON.stringify({ ...await response.json(), next_step: '指定了审核方式时，先用 @work automate 保存，再开工。' });
      if (command === 'run') return JSON.stringify({ ...await response.json(), ...workLink });
      if (command === 'start') return JSON.stringify({ ...await response.json(), next_step: workDispatchReply });
      const text = await response.text();
      return !spec.view && (spec.method === 'GET' || command === 'file-diff') ? pagedContext(ctx, endpoint, command, text) : text;
    }
    const item = (await ctx.items.read(endpoint)).items.find(row => row.id === input.item_id);
    if (!item) throw new Error('事项任务不存在或不属于当前 Being。');
    const launchId = input.dispatch_id || input.request_id || 'initial';
    const status = launchStatus(ctx, endpoint, item, launchId);
    const stillStarting = status.status === 'not_started' && ctx.startingItems.get(endpoint + ':' + item.id) === launchId;
    return JSON.stringify({ ...status, ...workLink, ...(stillStarting ? { status: 'starting', request_id: launchId } : {}) });
  }
  if (command === 'results' || command === 'result') {
    // Read the saved outcome even if another executor's history is slow.
    let tasks: SceneTask[] = [];
    const legacy = command === 'results' && separator >= 0 ? ctx.host.readTasks().then(snapshot => {
      if (snapshot.endpoint === endpoint) tasks = snapshot.tasks;
    }) : Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled([runResultPhase(ctx, ctx.current(), 'collect'), legacy]),
      new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]).finally(() => clearTimeout(timer));
    const data = await ctx.items.read(endpoint);
    const results = sceneId ? data.results.filter(result => result.sceneId === sceneId) : data.results;
    if (command === 'result') {
      const result = results.find(row => row.id === id.slice(separator + 1));
      if (!result) throw new Error('该结果不在当前 Being 对话中。');
      return JSON.stringify(result);
    }
    let entries: unknown[];
    if (separator < 0) entries = resultPage(results).entries;
    else {
      const ids = new Set(id.slice(separator + 1).trim().split(/\s+/));
      const items = data.items.filter(item => ids.has(item.id));
      if (items.length !== ids.size) throw new Error('事项任务不存在或不属于当前 Being。');
      const runs = new Map(tasks.map(task => [task.id, task]));
      const blockers = openBlockers(data).filter(row => !sceneId || row.sceneId === sceneId);
      entries = items.map(item => ({
        pendingDecisions: blockers.filter(row => row.itemId === item.id).map(({ executor, reason, checkOnly }) => ({ executor, reason, checkOnly })),
        work_id: item.id, work_url: `beings://work/${item.id}`, title: item.title, stage: item.stage,
        result: item.stage === 'in_progress' && item.activeRun ? null
          : resultPage(results.filter(row => row.workItemId === item.id || item.runIds.includes(rootTaskId(row.taskId, runs)))).entries[0] ?? null,
      }));
    }
    // The Being tool transport clips oversized lines. Keep each result on its own line.
    return `[\n${entries.map(entry => JSON.stringify(entry)).join(',\n')}\n]`;
  }
  if (command === 'add-project' || command === 'attach-directory') {
    if (signal?.aborted) throw new Error('项目添加已取消或 Being 已切换。');
    const input = separator < 0 ? {} : workCommandPayload(id.slice(separator + 1));
    const attach = command === 'attach-directory';
    if (attach && (typeof input.project_id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(input.project_id)))
      throw new AgentError('请提供已有项目的 project_id。', 400);
    if (input.create_directory !== undefined && (typeof input.create_directory !== 'boolean' || input.directory === undefined))
      throw new AgentError('create_directory 需要同时提供项目目录的绝对路径。', 400);
    const goalId = attach ? undefined : await projectGoal(ctx, endpoint, input.goal_id);
    const prepared = input.directory !== undefined || attach ? await prepareWorkProjectDirectory(input.directory, input.create_directory === true) : undefined;
    let directory = prepared?.directory;
    if (prepared) {
      if (ctx.host.permissionMode() !== 'full-access' && !await ctx.host.confirmCommand(prepared.create ? '创建并登记事项项目目录' : '登记事项项目目录',
        prepared.directory, signal ?? new AbortController().signal, true)) return JSON.stringify({ cancelled: true });
    } else if (input.name === undefined) {
      directory = await ctx.host.chooseProject() || undefined;
      if (!directory && !signal?.aborted) return JSON.stringify({ cancelled: true });
    }
    if (signal?.aborted || ctx.current().endpoint !== endpoint) throw new Error('项目添加已取消或 Being 已切换。');
    const project = attach ? await ctx.projects.attachDirectory(endpoint, input.project_id, directory, prepared)
      : await ctx.projects.add(endpoint, { directory, name: input.name }, goalId, undefined, prepared);
    return JSON.stringify({ project, usage: project.directory ? '用返回的项目 ID 建待办，再派发任务。' : '用返回的项目 ID 建待办。任务默认在独立工作空间执行，需要访问特定目录时用 attach-directory。' });
  }
  if (id.startsWith('directory ')) {
    const directory: unknown = JSON.parse(id.slice('directory '.length));
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('项目目录无效。');
    const resolved = await realpath(directory);
    if (ctx.projects.isManagedDirectory(directory) || ctx.projects.isManagedDirectory(resolved))
      return JSON.stringify({ allowed: ctx.projects.ownsExecutionDirectory(endpoint, resolved) && workDirectoryKey(directory) === workDirectoryKey(resolved) });
    return JSON.stringify({ allowed: !!directoryProject(await ctx.projects.registered(endpoint), resolved) });
  }
  const snapshot = await workSnapshot(ctx);
  if (command === 'open-codex') {
    const { task_id } = workCommandPayload(id.slice(separator + 1));
    const task = snapshot.tasks.find(row => row.id === task_id && row.executor === 'codex');
    await launchNativeSession(ctx, task);
    return JSON.stringify({ task_id });
  }
  if (id === 'recent-artifacts') return pagedContext(ctx, endpoint, id, JSON.stringify(snapshot.recentArtifacts || []));
  if (id === 'sessions') return pagedContext(ctx, endpoint, id, JSON.stringify(snapshot.tasks.map(({ userMessage: _message, ...task }) => task)));
  if (id === 'agents') return JSON.stringify(snapshot.agents);
  const usage = [
    '用 portal_work 查看目标、项目、任务、执行和交付命令。也可通过 portal_exec 执行 heart-portal work --help 或 @work cli --help。',
    '用 task create 登记任务，再用 run executors 和 run start 派发。普通独立任务和无目录项目用默认工作空间。需要访问特定目录时才用 project list 查已授权目录。派发成功后回复用户并结束当前轮。',
    workSceneInstructions,
    '已知事项 ID 先用 task.get 读摘要；需要执行、交付和日志时再用 run.list、delivery.for-task、delivery.get 或 run.history。需要判断本轮有哪些事情要处理时用 task.attention。',
    '同一次派发重试沿用 request_id；启动未确认时用 run.status。结构化读取的 next_cursor 作为同一操作的 cursor 续读，其余参数保持一致。',
  ].join('\n');
  if (!id || id === 'projects') {
    const projects = snapshot.projects.map(project => ({ ...project, progress: workProjectProgress(snapshot.items || [], project.id) }));
    return pagedContext(ctx, endpoint, id || 'overview', JSON.stringify({ projectProgressScope: 'top_level_items', agents: snapshot.agents, projects, items: id ? undefined : snapshot.items,
      tasks: id ? undefined : snapshot.tasks.map(({ userMessage: _message, ...task }) => task), usage }));
  }
  if (id.startsWith('project ')) {
    const project = snapshot.projects.find(project => project.id === id.slice('project '.length));
    if (!project) throw new Error('项目不存在或不属于当前 Being。');
    const items = snapshot.items?.filter(item => item.projectId === project.id) || [];
    return pagedContext(ctx, endpoint, id, JSON.stringify({ project, projectProgressScope: 'top_level_items',
      progress: workProjectProgress(items, project.id), goal: snapshot.goals?.find(goal => goal.id === project.goalId), items,
      tasks: snapshot.tasks.filter(task => task.projectId === project.id).map(({ userMessage: _message, ...task }) => task), usage }));
  }
  if (separator >= 0) throw new AgentError('未识别的事项命令「' + command + '」。请用 @work help 查看命令与参数。', 400);
  const item = snapshot.items?.find(row => row.id === id);
  if (!item && !snapshot.tasks.some(task => task.id === id)) throw new Error('事项任务不存在或不属于当前 Being。');
  const tasks = snapshot.tasks;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const roots = new Set(item?.runIds || []);
  if (!item) {
    let root = byId.get(id)!;
    while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
    roots.add(root.id);
  }
  const chain = tasks.filter(task => {
    let ancestor = task;
    while (ancestor.parentTaskId && byId.has(ancestor.parentTaskId)) ancestor = byId.get(ancestor.parentTaskId)!;
    return roots.has(ancestor.id);
  }).sort((a, b) => a.createdAt - b.createdAt);
  const details = await Promise.all(chain.map(task => taskDetail(ctx, task, snapshot.endpoint)));
  if (signal?.aborted || ctx.current().endpoint !== endpoint) throw new Error('上下文读取已取消或 Being 已切换。');
  const summarize = (steps: SubagentStep[]) => steps.map(({ attachments, ...step }) => attachments?.length
    ? { ...step, attachments: attachments.map(({ type, name }) => ({ type, name })) } : step);
  const conversation = details.map(({ taskId, steps, turns }, index) => ({
    taskId, steps: summarize(steps), turns: turns?.map(turn => ({ task: turn.task, steps: summarize(turn.steps) })),
    request: chain[index].userMessage || chain[index].brief,
  }));
  const project = item && snapshot.projects.find(row => row.id === item.projectId);
  const children = item && snapshot.items?.filter(row => row.parentId === item.id).map(row => workTaskSummary(row, project?.rules));
  const text = JSON.stringify({ item, splits: item && snapshot.splits?.filter(row => row.targets.some(target => target.id === item.id)), project: project && { id: project.id, name: project.name, goalId: project.goalId },
    children, subtaskProgress: item && workSubtaskProgress(snapshot.items || [], item.id), tasks: chain, conversation });
  return pagedContext(ctx, endpoint, id, text);
}

function pagedContext(ctx: WorkState, endpoint: string, id: string, text: string) {
  if (text.length <= 12000) return text;
  for (const [key, saved] of ctx.contexts) if (saved.expires < Date.now() || saved.endpoint !== endpoint) ctx.contexts.delete(key);
  if (ctx.contexts.size >= 8) ctx.contexts.delete(ctx.contexts.keys().next().value!);
  const token = randomUUID();
  ctx.contexts.set(token, { endpoint, taskId: id, text, expires: Date.now() + 600000 });
  return contextPage(ctx, token, 0, endpoint);
}
