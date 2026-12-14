import { rootTaskId } from '../queries/tasks';
import { pluginWorkHistory, pluginWorkSession } from '../plugin-views';
import path from 'node:path';
import type { SceneTask } from '../../../shared/subagent';
import type { WorkProject } from '../../../shared/work/types';
import { workDirectoryKey } from '../../../shared/work/domain';
import { resolveExecutionDirectory } from '../projects';
import { directoryProject } from '../../agent-bridge/project-identity';
import { managedNativeSessions, nativeSourceScenes, workModelSelection } from '../items';
import { AgentError, agentTaskId } from '../../agent-bridge/protocol';
import { JsonRpcError } from '../../agent-bridge/json-rpc';
import { workRunLogPage } from '../reads';
import { workSnapshot, taskDetail } from '../queries/snapshot';
import { resultStatus } from '../runs/lifecycle';
import { recordContinuation, withContinuation, continuationVersions, continueNative } from '../runs/continuation';
import { portalRequest } from '../portal';
import type { WorkEndpoint, LaunchTransport, WorkState } from '../runtime';
import { workSourceResponse } from './results';

export async function executionDirectory(ctx: WorkState, endpoint: string, value: string, projects?: WorkProject[]) {
  const directory = await resolveExecutionDirectory(value);
  if (ctx.projects.isManagedDirectory(value) || ctx.projects.isManagedDirectory(directory)) {
    if (!ctx.projects.ownsExecutionDirectory(endpoint, directory) || workDirectoryKey(value) !== workDirectoryKey(directory))
      throw new AgentError('该默认工作目录不属于当前 Being，或指向了其他位置。', 403);
  } else if (!directoryProject(projects ?? (await workSnapshot(ctx)).projects, directory)) {
    throw new AgentError('请先添加此项目目录。', 403);
  }
  return directory;
}

export async function launchNativeSession(ctx: WorkState, task?: SceneTask) {
  if (!task?.executor || !task.nativeId) throw new AgentError('执行会话不存在。', 404);
  const adapter = ctx.host.bridge!.adapter(task.executor);
  if (!adapter.nativeSessionLaunch) throw new AgentError('此执行器不支持从这里打开原生会话。', 409);
  const launch = await adapter.nativeSessionLaunch(task.nativeId);
  if (launch.kind === 'work') return { task_id: task.id, openInWork: true, detail: launch.detail };
  if (!ctx.host.openNativeSession) throw new AgentError('此平台暂不支持打开原生客户端。', 501);
  await ctx.host.openNativeSession(launch);
  return { task_id: task.id };
}

export async function sessionRequest(ctx: WorkState, request: Request, runtime: WorkEndpoint, headers: Record<string, string>, session: RegExpExecArray): Promise<Response> {
  const [, id, action] = session;
  if (action === 'open') {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    const { endpoint, tasks } = await workSnapshot(ctx);
    if (endpoint !== runtime.endpoint || ctx.current().endpoint !== endpoint)
      throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
    return Response.json(await launchNativeSession(ctx, tasks.find(row => row.id === id)), { headers });
  }
  if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
  const input = await request.json();
  if (typeof input?.projectVisible !== 'boolean') throw new AgentError('请选择会话是否在项目列表中显示。', 400);
  const { endpoint, tasks } = await workSnapshot(ctx);
  if (endpoint !== runtime.endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (!byId.has(id) || rootTaskId(id, byId) !== id) throw new AgentError('执行会话不存在。', 404);
  await ctx.items.update(endpoint, data => {
    const hidden = new Set(data.hiddenProjectSessionIds);
    if (input.projectVisible) hidden.delete(id);
    else hidden.add(id);
    data.hiddenProjectSessionIds = [...hidden];
  });
  return Response.json({ id, projectVisible: input.projectVisible }, { headers });
}

export async function subagentRequest(ctx: WorkState, request: Request, runtime: WorkEndpoint, headers: Record<string, string>, url: URL, launch?: LaunchTransport): Promise<Response> {
  const view = url.searchParams.get('view');
  const overview = view === 'overview';
  const [, , , , id, action] = url.pathname.split('/');
  // History reads must not wait for every executor's project/session discovery.
  if (id && request.method === 'GET' && !action) {
    const source = view === 'source';
    if (id.startsWith('agent_')) {
      const [selection, data] = await Promise.all([ctx.imports.read(runtime.endpoint), ctx.items.read(runtime.endpoint)]);
      if (!selection.taskIds.includes(id) && !managedNativeSessions(data).has(id))
        return Response.json({ error: '会话尚未导入。' }, { status: 404, headers });
      if (source) return workSourceResponse(nativeSourceScenes(data).get(id), undefined, headers);
      const [, executor, nativeId] = /^agent_([^_]+)_(.+)$/.exec(id)!;
      const detail = await taskDetail(ctx, { id, executor, nativeId }, runtime.endpoint, data.results);
      if (view === 'log') return Response.json(workRunLogPage(detail, url.searchParams), { headers });
      if (overview) return pluginWorkHistory(detail, headers);
      const { records: _records, ...conversation } = detail;
      return Response.json(conversation, { headers });
    }
    const internal = await ctx.host.readTasks();
    const task = internal.tasks.find(task => task.id === id);
    if (!task) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
    if (source) return workSourceResponse(task.sceneId, undefined, headers);
    const [detail] = await ctx.host.readDetails(runtime.endpoint, [id]);
    if (view === 'log') return Response.json(workRunLogPage(detail, url.searchParams), { headers });
    return overview ? pluginWorkHistory(detail, headers) : Response.json(detail, { headers });
  }
  if (!id && request.method === 'GET' && request.headers.get('Cache-Control') === 'no-cache') ctx.host.bridge?.invalidate();
  // Portal owns existing Pi runs. Cancelling or continuing one must not wait on native executor discovery.
  const snapshot = id?.startsWith('sub_') ? undefined : await workSnapshot(ctx);
  const { endpoint, tasks } = snapshot ?? await ctx.host.readTasks();
  if (endpoint !== runtime.endpoint || ctx.current().endpoint !== runtime.endpoint)
    throw new AgentError('Being 已切换，请重试。', 409);
  let startInput;
  if (!id && request.method === 'GET') return Response.json(overview ? tasks.map(pluginWorkSession) : snapshot, { headers });
  if (!id && snapshot && request.method === 'POST') {
    const input = await request.json();
    if (!input || typeof input.brief !== 'string' || !input.brief.trim() || input.brief.length > 16000 || typeof input.scene_id !== 'string' || !ctx.host.sceneIds().includes(input.scene_id) || Object.keys(input).some(key => !['brief', 'workdir', 'scene_id', 'executor', 'modelSelection', 'attachments', 'file_receipts'].includes(key)))
      throw new AgentError('请提供任务说明和当前客户端对话。', 400);
    if (input.workdir !== undefined && (typeof input.workdir !== 'string' || !path.isAbsolute(input.workdir)))
      throw new AgentError('请提供有效的工作目录绝对路径。', 400);
    if (input.executor !== undefined && typeof input.executor !== 'string') throw new AgentError('执行器无效。', 400);
    const modelSelection = workModelSelection(input.modelSelection, snapshot.agents?.find(agent => agent.id === input.executor));
    const requested = input.workdir ?? await ctx.projects.allocateExecutionDirectory(runtime.endpoint);
    const workdir = await executionDirectory(ctx, runtime.endpoint, requested, snapshot.projects);
    const managed = ctx.projects.isManagedDirectory(workdir);
    if (ctx.current().endpoint !== runtime.endpoint) throw new AgentError('Being 已切换，请重试。', 409);
    if (input.executor && input.executor !== 'internal') {
      if (input.attachments !== undefined || input.file_receipts !== undefined) return Response.json({ error: '请使用该执行器的原生接口发送附件。' }, { status: 400, headers });
      const submittedAt = Date.now();
      const receipt = await ctx.host.bridge!.start(input.executor, workdir, input.brief, modelSelection ?? undefined,
        async nativeId => {
          await launch?.onCreated?.(nativeId);
          await ctx.items.rememberNative(runtime.endpoint, agentTaskId(input.executor, nativeId));
        }, managed).catch(error => {
        if (error instanceof JsonRpcError) launch?.onRejected?.();
        throw error;
      });
      await ctx.items.rememberNative(runtime.endpoint, receipt.task_id, { sceneId: input.scene_id, submittedAt, message: input.brief,
        planVersion: launch?.planVersion, goalRevision: launch?.goalRevision, deferCallback: launch?.deferCallback });
      return Response.json(receipt, { status: 201, headers });
    }
    if (!managed) {
      // Explicit submission authorizes the imported directory for the internal runtime.
      const directoryKey = workDirectoryKey(workdir);
      const workspaceOwner = snapshot.items?.find(item => item.workspace && workDirectoryKey(item.workspace.directory) === directoryKey);
      const ownerProject = workspaceOwner ? snapshot.projects.find(row => row.id === workspaceOwner.projectId)
        : snapshot.projects.find(row => row.directory && workDirectoryKey(row.directory) === directoryKey);
      await ctx.projects.add(runtime.endpoint, { directory: ownerProject?.directory || workdir }, undefined, ownerProject?.id);
    }
    startInput = { ...input, workdir };
  }
  const task = id ? tasks.find(task => task.id === id) : undefined;
  if (id && !task) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
  if (task && request.method === 'POST' && action === 'messages' && ['unknown', 'queued'].includes(task.status))
    throw new AgentError('请等执行状态明确后再续聊。', 409);
  let questionId: string | undefined;
  if (task && request.method === 'POST' && (action === 'messages' || action === 'retry')) {
    const input = await request.clone().json();
    if (input?.question_id !== undefined) {
      if (action !== 'messages' || typeof input.question_id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.question_id))
        throw new AgentError('请提交有效的阻塞问题 ID。', 400);
      questionId = input.question_id;
    }
    if (['workdir', 'directory', 'cwd'].some(key => Object.hasOwn(input ?? {}, key)))
      throw new AgentError('续聊和重试沿用原工作目录。', 400);
    if (task.workdir && ctx.projects.isManagedDirectory(task.workdir))
      await executionDirectory(ctx, runtime.endpoint, task.workdir, snapshot?.projects);
    else if (task.workdir) await resolveExecutionDirectory(task.workdir);
  }
  if (task && request.method === 'POST' && action === 'retry') {
    const last = task.executor ? (await taskDetail(ctx, task, runtime.endpoint)).turns?.at(-1) : undefined;
    const status = last?.task.status ?? task.status;
    if (!resultStatus(status) || status === 'done') throw new AgentError('只能重试未成功结束的运行。', 409);
    if (task.executor) {
      if (!last) throw new AgentError('找不到原始运行指令。', 409);
      const message = last.task.userMessage || last.steps.find(step => step.kind === 'started')?.input;
      await continueNative(ctx, runtime.endpoint, task, task.sceneId || request.headers.get('X-Work-Scene') || '', message || '', request, last.task.id);
      return Response.json({ task_id: task.id }, { status: 201, headers });
    }
  }
  if (task?.executor && request.method === 'POST' && action) {
    if (action === 'cancel') await ctx.host.bridge!.cancel(task);
    else {
      const input = await request.json();
      if (input?.attachments !== undefined || input?.file_receipts !== undefined) throw new AgentError('请使用执行器原生附件接口或事项的选文件命令。', 400);
      if (typeof input?.message !== 'string' || !input.message.trim() || input.message.length > 16000) return Response.json({ error: '请提供续聊内容。' }, { status: 400, headers });
      if (action === 'steer') {
        if (task.status !== 'running') throw new AgentError('这次运行已经结束，请改用续聊。', 409);
        await ctx.host.bridge!.steer(task, input.message);
      } else {
        await continueNative(ctx, runtime.endpoint, task, task.sceneId || request.headers.get('X-Work-Scene') || '', input.message, request, undefined, questionId);
      }
    }
    return Response.json({ task_id: id }, { headers });
  }
  if (request.method !== 'POST' || (id && !action)) return new Response(null, { status: 405, headers });
  const input = startInput ?? await request.json();
  delete input.executor;
  delete input.modelSelection;
  delete input.question_id;
  if (questionId !== undefined) delete input.scene_id;
  if (launch?.deferCallback) input.defer_callback = true;
  const continuing = task && (action === 'messages' || action === 'retry')
    ? rootTaskId(task.id, new Map(tasks.map(row => [row.id, row]))) : undefined;
  if (!continuing) return await portalRequest(ctx, runtime, url.pathname, input, request.signal, headers, launch);
  return await withContinuation(ctx, runtime.endpoint, continuing, async (owner, goal, answers) => {
    const versions = action === 'retry' ? { planVersion: owner?.runPlans?.[task!.id], goalRevision: owner?.runGoals?.[task!.id] }
      : continuationVersions(owner, goal, request);
    if (answers && typeof input.message === 'string') input.message = `${answers}\n\n${input.message}`;
    if (action === 'messages' && typeof input.message === 'string' && Buffer.byteLength(input.message) > 16000)
      throw new AgentError('续聊内容过长，请缩短后重试。', 400);
    const response = await portalRequest(ctx, runtime, url.pathname, input, request.signal, headers);
    if (!response.ok) return response;
    const receipt = await response.clone().json();
    // Portal retry returns a tool result. Continue returns the receipt directly.
    const run = action === 'retry' && Array.isArray(receipt.content)
      ? JSON.parse(receipt.content[0].text) : receipt;
    if (typeof run.task_id !== 'string' || !run.task_id) throw new AgentError('Portal 未返回执行轮次 ID，请查看原任务的运行记录。', 502);
    await recordContinuation(ctx, runtime.endpoint, continuing, run.task_id, versions);
    return response;
  }, questionId === undefined ? undefined : { id: questionId, taskId: task!.id, sceneId: request.headers.get('X-Work-Scene') });
}
