import { internalLaunches } from '../permissions';
import { t } from '../../locales/work';
import { rootTaskId } from '../queries/tasks';
import { pluginWorkHistory, pluginWorkSession } from '../plugin-views';
import path from 'node:path';
import { resolveExecutionDirectory } from '../projects';
import { managedNativeSessions, nativeSourceScenes } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { workRunLogPage } from '../reads';
import { workSnapshot, taskDetail } from '../queries/snapshot';
import { resultStatus } from '../runs/lifecycle';
import {
  recordContinuation,
  withContinuation,
  continuationVersions,
  continueNative,
  followUpMessage,
} from '../runs/continuation';
import { portalRequest } from '../portal';
import { workModelSelection } from '../model-selection';
import { executionDirectory, launchNativeSession, startSession } from '../runs/sessions';
import type { WorkEndpoint, WorkState } from '../runtime';
import { sessionPromptError } from '../../../shared/work/attachments';
import { workSourceResponse } from './results';

export async function sessionRequest(
  ctx: WorkState,
  request: Request,
  runtime: WorkEndpoint,
  headers: Record<string, string>,
  session: RegExpExecArray,
): Promise<Response> {
  const [, id, action] = session;
  if (action === 'open') {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    const { endpoint, tasks } = await workSnapshot(ctx);
    if (endpoint !== runtime.endpoint || ctx.current().endpoint !== endpoint)
      throw new AgentError(t('connectionChanged'), 409);
    return Response.json(
      await launchNativeSession(
        ctx,
        tasks.find((row) => row.id === id),
      ),
      { headers },
    );
  }
  if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
  const input = await request.json();
  if (typeof input?.projectVisible !== 'boolean')
    throw new AgentError(t('visibilityRequired'), 400);
  const { endpoint, tasks } = await workSnapshot(ctx);
  if (endpoint !== runtime.endpoint) throw new AgentError(t('connectionChanged'), 409);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  if (!byId.has(id) || rootTaskId(id, byId) !== id)
    throw new AgentError(t('runSessionNotFound'), 404);
  await ctx.items.update(endpoint, (data) => {
    const hidden = new Set(data.hiddenProjectSessionIds);
    if (input.projectVisible) hidden.delete(id);
    else hidden.add(id);
    data.hiddenProjectSessionIds = [...hidden];
  });
  return Response.json({ id, projectVisible: input.projectVisible }, { headers });
}

export async function subagentRequest(
  ctx: WorkState,
  request: Request,
  runtime: WorkEndpoint,
  headers: Record<string, string>,
  url: URL,
): Promise<Response> {
  const view = url.searchParams.get('view');
  const overview = view === 'overview';
  const [, , , , id, action] = url.pathname.split('/');
  // History reads must not wait for every executor's project/session discovery.
  if (id && request.method === 'GET' && !action) {
    const source = view === 'source';
    if (id.startsWith('agent_')) {
      const [selection, data] = await Promise.all([
        ctx.imports.read(runtime.endpoint),
        ctx.items.read(runtime.endpoint),
      ]);
      if (!selection.taskIds.includes(id) && !managedNativeSessions(data).has(id))
        return Response.json({ error: t('sessionNotImportedYet') }, { status: 404, headers });
      if (source) return workSourceResponse(nativeSourceScenes(data).get(id), undefined, headers);
      const [, executor, nativeId] = /^agent_([^_]+)_(.+)$/.exec(id)!;
      const detail = await taskDetail(
        ctx,
        { id, executor, nativeId },
        runtime.endpoint,
        data.results,
      );
      if (view === 'log')
        return Response.json(workRunLogPage(detail, url.searchParams), { headers });
      if (overview) return pluginWorkHistory(detail, headers);
      const { records: _records, ...conversation } = detail;
      return Response.json(conversation, { headers });
    }
    const internal = await ctx.host.readTasks();
    if (internal.endpoint !== runtime.endpoint || ctx.current().endpoint !== runtime.endpoint)
      throw new AgentError(t('beingChanged'), 409);
    const task = internal.tasks.find((task) => task.id === id);
    if (!task) return Response.json({ error: t('taskNotFound') }, { status: 404, headers });
    if (source) return workSourceResponse(task.sceneId, undefined, headers);
    const [detail] = await ctx.host.readDetails(runtime.endpoint, [id]);
    if (view === 'log') return Response.json(workRunLogPage(detail, url.searchParams), { headers });
    return overview ? pluginWorkHistory(detail, headers) : Response.json(detail, { headers });
  }
  if (!id && request.method === 'POST') {
    const input = await request.json();
    if (
      !input ||
      typeof input.brief !== 'string' ||
      typeof input.scene_id !== 'string' ||
      Object.keys(input).some(
        (key) =>
          ![
            'brief',
            'workdir',
            'scene_id',
            'executor',
            'modelSelection',
            'attachments',
            'file_receipts',
          ].includes(key),
      )
    )
      throw new AgentError(t('sessionFieldsRequired'), 400);
    if (
      input.workdir !== undefined &&
      (typeof input.workdir !== 'string' || !path.isAbsolute(input.workdir))
    )
      throw new AgentError(t('invalidWorkdir'), 400);
    if (input.executor !== undefined && typeof input.executor !== 'string')
      throw new AgentError(t('invalidExecutor'), 400);
    const error = sessionPromptError('start', Buffer.byteLength(input.brief), input.file_receipts);
    if (error) throw new AgentError(error, 400);
    const submissionId = internalLaunches.get(request)?.submissionId;
    return startSession(
      ctx,
      runtime,
      input,
      request.signal,
      headers,
      submissionId ? { submissionId } : undefined,
    );
  }
  if (!id && request.method === 'GET' && request.headers.get('Cache-Control') === 'no-cache')
    ctx.host.bridge?.invalidate();
  // Portal owns existing Pi runs. Cancelling or continuing one must not wait on native executor discovery.
  const snapshot = id?.startsWith('sub_') ? undefined : await workSnapshot(ctx);
  const { endpoint, tasks } = snapshot ?? (await ctx.host.readTasks());
  if (endpoint !== runtime.endpoint || ctx.current().endpoint !== runtime.endpoint)
    throw new AgentError(t('beingChanged'), 409);
  if (!id && request.method === 'GET')
    return Response.json(overview ? tasks.map(pluginWorkSession) : snapshot, { headers });
  const task = id ? tasks.find((task) => task.id === id) : undefined;
  if (id && !task) return Response.json({ error: t('taskNotFound') }, { status: 404, headers });
  if (request.method !== 'POST' || !task || !action)
    return new Response(null, { status: 405, headers });
  if (action === 'pause') {
    if (
      task.executor ||
      !task.canMoveWorkspace ||
      !(task.status === 'running' || task.waitingApproval)
    )
      throw new AgentError(t('taskMoveChanged'), 409);
    return portalRequest(ctx, runtime, url.pathname, {}, request.signal, headers);
  }
  if (action === 'messages' && ['unknown', 'queued'].includes(task.status))
    throw new AgentError(t('waitForRunStatus'), 409);
  const input = task.executor && action === 'cancel' ? {} : await request.json();
  if (
    input?.modelSelection !== undefined &&
    (task.executor || (action !== 'messages' && action !== 'retry'))
  )
    throw new AgentError(t('invalidExecutorModel'), 400);
  if (action === 'steer' && typeof input?.message === 'string') {
    const error = sessionPromptError(action, Buffer.byteLength(input.message), input.file_receipts);
    if (error) throw new AgentError(error, 400);
  }
  // Only the desktop picker can supply the local engine's directory binding.
  if (Object.hasOwn(input ?? {}, 'relocation')) throw new AgentError(t('invalidWorkdir'), 400);
  const move = input?.workspaceChoice;
  if (
    move !== undefined &&
    (action !== 'messages' ||
      task.executor ||
      !task.canMoveWorkspace ||
      task.status !== 'interrupted' ||
      typeof move !== 'string' ||
      typeof input.message !== 'string' ||
      !input.message.trim() ||
      Object.keys(input).some((key) => key !== 'workspaceChoice' && key !== 'message') ||
      tasks.some((row) => row.parentTaskId === task.id))
  )
    throw new AgentError(t('taskMoveChanged'), 409);
  let questionId: string | undefined;
  if (action === 'messages' || action === 'retry') {
    if (input?.question_id !== undefined) {
      if (
        action !== 'messages' ||
        typeof input.question_id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(input.question_id)
      )
        throw new AgentError(t('invalidQuestionId'), 400);
      questionId = input.question_id;
    }
    if (['workdir', 'directory', 'cwd'].some((key) => Object.hasOwn(input ?? {}, key)))
      throw new AgentError(t('originalWorkdirRequired'), 400);
    if (move === undefined && task.workdir && ctx.projects.isManagedDirectory(task.workdir))
      await executionDirectory(ctx, runtime.endpoint, task.workdir, snapshot?.projects);
    else if (move === undefined && task.workdir) await resolveExecutionDirectory(task.workdir);
  }
  if (action === 'retry') {
    const last = task.executor
      ? (await taskDetail(ctx, task, runtime.endpoint)).turns?.at(-1)
      : undefined;
    const status = last?.task.status ?? task.status;
    if (!resultStatus(status) || status === 'done')
      throw new AgentError(t('retryUnsuccessfulOnly'), 409);
    if (task.executor) {
      if (!last) throw new AgentError(t('originalInstructionsMissing'), 409);
      const message =
        last.task.userMessage || last.steps.find((step) => step.kind === 'started')?.input;
      await continueNative(
        ctx,
        runtime.endpoint,
        task,
        task.sceneId || request.headers.get('X-Work-Scene') || '',
        message || '',
        request,
        last.task.id,
      );
      return Response.json({ task_id: task.id }, { status: 201, headers });
    }
  }
  if (task.executor) {
    if (action === 'cancel') await ctx.host.bridge!.cancel(task);
    else {
      if (input?.attachments !== undefined || input?.file_receipts !== undefined)
        throw new AgentError(t('nativeAttachmentRequired'), 400);
      if (typeof input?.message !== 'string' || !input.message.trim())
        return Response.json({ error: t('enterAFollowUpMessage') }, { status: 400, headers });
      if (action === 'steer') {
        if (task.status !== 'running') throw new AgentError(t('runEnded'), 409);
        await ctx.host.bridge!.steer(task, input.message);
      } else {
        await continueNative(
          ctx,
          runtime.endpoint,
          task,
          task.sceneId || request.headers.get('X-Work-Scene') || '',
          input.message,
          request,
          undefined,
          questionId,
        );
      }
    }
    return Response.json({ task_id: id }, { headers });
  }
  delete input.executor;
  delete input.question_id;
  // Existing Pi sessions inherit their scene. Work uses X-Work-Scene for the
  // answer check below, and Portal rejects scene_id on a follow-up.
  delete input.scene_id;
  if (action !== 'messages' && action !== 'retry')
    return portalRequest(ctx, runtime, url.pathname, input, request.signal, headers);
  // Omitted means inherit the last turn. An explicit null resets to the current default.
  const model = await workModelSelection(
    ctx,
    endpoint,
    input.modelSelection === undefined ? task.modelSelection : input.modelSelection,
    'internal',
  );
  if (input.modelSelection !== undefined) input.modelSelection = model;
  const continuing = rootTaskId(task.id, new Map(tasks.map((row) => [row.id, row])));
  return await withContinuation(
    ctx,
    runtime.endpoint,
    continuing,
    async (owner, goal, answers) => {
      const versions =
        action === 'retry'
          ? { planVersion: owner?.runPlans?.[task.id], goalRevision: owner?.runGoals?.[task.id] }
          : continuationVersions(owner, goal, request);
      if (action === 'messages' && typeof input.message === 'string')
        input.message = followUpMessage(input.message, answers);
      if (move !== undefined) {
        if (owner && (owner.stage === 'done' || owner.stage === 'cancelled' || owner.workspace))
          throw new AgentError(t('taskMoveChanged'), 409);
        const relocation = ctx.host.takeTaskWorkspace?.(task.id, move);
        if (!relocation) throw new AgentError(t('taskMoveChanged'), 409);
        delete input.workspaceChoice;
        input.relocation = relocation;
      }
      const response = await portalRequest(
        ctx,
        runtime,
        url.pathname,
        input,
        request.signal,
        headers,
      );
      if (!response.ok) return response;
      const receipt = await response.clone().json();
      // Older Portal versions wrapped retry receipts in a tool result.
      const run =
        action === 'retry' && Array.isArray(receipt.content)
          ? JSON.parse(receipt.content[0].text)
          : receipt;
      if (typeof run.task_id !== 'string' || !run.task_id)
        throw new AgentError(t('missingTurnId'), 502);
      await recordContinuation(ctx, runtime.endpoint, continuing, run.task_id, versions);
      return response;
    },
    questionId === undefined
      ? undefined
      : { id: questionId, taskId: task.id, sceneId: request.headers.get('X-Work-Scene') },
  );
}
