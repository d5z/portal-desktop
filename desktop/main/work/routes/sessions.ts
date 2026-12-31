import { withoutWorkReceiptInstructions } from '../../../shared/work/prompts';
import { t } from '../../locales/work';
import { t as subagentText } from '../../locales/subagent';
import { submitRunRequest, type RunSubmission } from '../runs/requests';
import { recordedTaskStatus, rootTaskId } from '../queries/tasks';
import { pluginWorkHistory, pluginWorkSession } from '../plugin-views';
import path from 'node:path';
import { resolveExecutionDirectory } from '../projects';
import { randomUUID } from 'node:crypto';
import { workTaskList, workThreads } from '../../../shared/work/view';
import { recordWorkExecution, applyWorkOutcome } from '../execution';
import { managedNativeSessions, nativeSourceScenes, newWorkItem } from '../items';
import { AgentError, agentTaskId, workTurnChanged } from '../../agent-bridge/protocol';
import { workRunLogPage } from '../reads';
import {
  assertTurnTargetSupported,
  requireSteerTurn,
  workSnapshot,
  taskDetail,
} from '../queries/snapshot';
import { resultStatus } from '../runs/lifecycle';
import {
  deferContinuationCallback,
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
  if (action === 'track') {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    const input = await request.json().catch(() => null);
    const native = id.startsWith('agent_');
    if (native) ctx.host.bridge?.invalidate();
    const snapshot = await workSnapshot(ctx);
    const { endpoint } = snapshot;
    if (endpoint !== runtime.endpoint || ctx.current().endpoint !== endpoint)
      throw new AgentError(t('beingChanged'), 409);
    const thread = workThreads(snapshot.tasks).find((row) => row.id === id);
    const latest = thread?.tasks.at(-1);
    if (!thread || !latest) throw new AgentError(t('runSessionNotFound'), 404);
    if (latest.historyOnly) throw new AgentError(subagentText('historyOnly'), 409);
    let resultId = native ? latest.latestTurnId : latest.id;
    if (native && !resultId) {
      // Some executors only identify individual turns in the session history.
      const { results } = await ctx.items.read(endpoint);
      if (results.some((row) => row.taskId === id && !row.workItemId)) {
        const turn = (await taskDetail(ctx, latest, endpoint, results)).turns?.at(-1)?.task;
        if (turn && turn.status !== 'done') throw new AgentError(t('runStatusChanged'), 409);
        resultId = turn?.id;
      }
    }
    const receipt = await ctx.items.update(runtime.endpoint, (data) => {
      if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
      const existing = data.items.find((item) => item.runIds.includes(id));
      if (existing) return { id: existing.id };
      const row = workTaskList(data, [thread], 'project').find((row) => row.id === id);
      if (
        !row ||
        latest.status !== 'done' ||
        input?.taskId !== latest.id ||
        (latest.latestTurnId ?? '') !== input.turnId ||
        data.pending.some((pending) => pending.taskId === id) ||
        data.items.some((owner) => {
          const launch = owner.launches?.at(-1);
          const recovery = launch?.recovery;
          return (
            (launch?.status === 'starting' || launch?.status === 'unconfirmed') &&
            recovery?.nativeId &&
            agentTaskId(recovery.executor, recovery.nativeId) === id
          );
        }) ||
        data.removedProjects?.some((project) => project.id === row.projectId)
      )
        throw new AgentError(t('runStatusChanged'), 409);
      const result = data.results.find((run) => run.taskId === latest.id && run.id === resultId);
      if (result && (result.workItemId || result.status !== 'done'))
        throw new AgentError(t('runStatusChanged'), 409);
      // Imported histories may have no local delivery. Keep the conversation without inventing a result.
      const item = newWorkItem(
        'work_' + randomUUID(),
        {
          title: row.title,
          description: Buffer.byteLength(row.description) <= 15000 ? row.description : '',
          projectId: row.projectId,
          executor: row.executor,
          stage: 'todo',
          priority: 'none',
          labels: [],
          dueDate: '',
          parentId: '',
        },
        Date.now(),
        'user',
        row.sourceSceneId,
      );
      item.runIds = [id];
      const collecting =
        !result && latest.id.startsWith('sub_') && latest.endedAt && latest.endedAt >= data.since;
      if (result || collecting)
        item.activeRun = { taskId: latest.id, deliveryDirectory: result?.deliveryDirectory };
      if (collecting) item.stage = 'in_progress';
      if (latest.id !== id) item.runRoots = { [latest.id]: id };
      if (result) {
        result.planVersion = 1;
        recordWorkExecution(item, result);
        applyWorkOutcome(data, result, item);
      }
      data.items.unshift(item);
      return { id: item.id };
    });
    return Response.json(receipt, { headers });
  }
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
  const thread = workThreads(tasks).find((row) => row.id === id);
  if (!thread) throw new AgentError(t('runSessionNotFound'), 404);
  await ctx.items.update(endpoint, (data) => {
    const hidden = new Set(data.hiddenProjectSessionIds);
    // Later turns can outlive the original root in Portal's bounded history.
    for (const turn of thread.tasks) {
      if (input.projectVisible) {
        hidden.delete(turn.id);
        if (turn.parentTaskId) hidden.delete(turn.parentTaskId);
      } else hidden.add(turn.id);
    }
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
            'request_id',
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
    return submitRunRequest(
      ctx,
      runtime.endpoint,
      request,
      headers,
      'run.start-session',
      undefined,
      input,
      (submission) => startSession(ctx, runtime, input, request.signal, headers, { submission }),
    );
  }
  if (!id && request.method === 'GET') {
    if (request.headers.get('Cache-Control') === 'no-cache') ctx.host.bridge?.invalidate();
    const snapshot = await workSnapshot(ctx);
    if (snapshot.endpoint !== runtime.endpoint || ctx.current().endpoint !== runtime.endpoint)
      throw new AgentError(t('beingChanged'), 409);
    if (!overview && !request.headers.has('X-Work-Scene') && ctx.host.bridge)
      snapshot.agents = snapshot.agents?.map((row) => ({
        ...row,
        ...ctx.host.bridge!.newSessionSettings(row.id),
      }));
    return Response.json(overview ? snapshot.tasks.map(pluginWorkSession) : snapshot, { headers });
  }
  if (request.method !== 'POST' || !id || !action)
    return new Response(null, { status: 405, headers });
  const input = id.startsWith('agent_') && action === 'cancel' ? {} : await request.json();
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new AgentError(t('commandJsonRequired'), 400);
  if (action !== 'steer' && input.expected_turn_id !== undefined)
    throw new AgentError(t('steerTargetOnly'), 400);
  const submit = async (submission?: RunSubmission) => {
    const { endpoint, tasks } = id.startsWith('agent_')
      ? await nativeSession(ctx, runtime.endpoint, id)
      : await ctx.host.readTasks();
    if (endpoint !== runtime.endpoint || ctx.current().endpoint !== runtime.endpoint)
      throw new AgentError(t('beingChanged'), 409);
    const task = tasks.find((task) => task.id === id);
    if (!task) return Response.json({ error: t('taskNotFound') }, { status: 404, headers });
    if (request.signal.aborted) throw new AgentError(t('cancelledOrChanged'), 409);
    if (action === 'messages' && ['unknown', 'queued'].includes(task.status))
      throw new AgentError(t('waitForRunStatus'), 409);
    if (
      action === 'messages' &&
      task.requestTooLarge &&
      (typeof input.message !== 'string' || !input.message.trim())
    )
      throw new AgentError(t('narrowScopeToContinue'), 400);
    if (action === 'retry' && !task.executor) {
      // Portal addresses a single turn by task ID. Never forward Work's local condition.
      if (input.input_turn_id !== undefined && input.input_turn_id !== task.id)
        throw workTurnChanged(t('retryTurnChanged'));
      if (task.requestTooLarge) throw new AgentError(t('narrowScopeToContinue'), 409);
      delete input.input_turn_id;
    } else if (action === 'retry' || input.input_turn_id !== undefined) {
      if (input.input_turn_id === undefined) throw workTurnChanged(t('retryTurnRequired'));
      if (!task.executor || !['messages', 'retry'].includes(action))
        throw new AgentError(t('invalidQuestionId'), 400);
      assertTurnTargetSupported(ctx, task);
      if (
        typeof input.input_turn_id !== 'string' ||
        !input.input_turn_id.startsWith(task.id + ':') ||
        !input.input_turn_id.slice(task.id.length + 1).trim() ||
        task.status === 'running' ||
        (task.latestTurnId && task.latestTurnId !== input.input_turn_id)
      )
        throw workTurnChanged(t(action === 'retry' ? 'retryTurnChanged' : 'answerChanged'));
    }
    if (
      input?.modelSelection !== undefined &&
      (task.executor || (action !== 'messages' && action !== 'retry'))
    )
      throw new AgentError(t('invalidExecutorModel'), 400);
    if (action === 'steer') {
      const error = sessionPromptError(
        action,
        typeof input.message === 'string' ? Buffer.byteLength(input.message) : 0,
        input.file_receipts,
      );
      if (error) throw new AgentError(error, 400);
      await requireSteerTurn(ctx, task, endpoint, input.expected_turn_id);
      ctx.checkRequest(endpoint, request.signal);
      if (!task.executor) delete input.expected_turn_id;
    }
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
      if (task.workdir && ctx.projects.isManagedDirectory(task.workdir))
        await executionDirectory(ctx, runtime.endpoint, task.workdir);
      else if (task.workdir) await resolveExecutionDirectory(task.workdir);
    }
    if (action === 'retry') {
      const last = task.executor
        ? (await taskDetail(ctx, task, runtime.endpoint)).turns?.at(-1)
        : undefined;
      if (task.executor && last?.task.id !== input.input_turn_id)
        throw workTurnChanged(t('retryTurnChanged'));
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
          withoutWorkReceiptInstructions(message || ''),
          request,
          { retryTurnId: last.task.id },
        );
        return Response.json({ task_id: task.id }, { status: 201, headers });
      }
    }
    if (task.executor) {
      if (action === 'cancel') await ctx.host.bridge!.cancel(task);
      else {
        if (
          input.attachments !== undefined ||
          (input.file_receipts !== undefined &&
            (action !== 'messages' || ctx.host.bridge?.hasNative(task.executor)))
        )
          throw new AgentError(t('nativeAttachmentRequired'), 400);
        if (typeof input?.message !== 'string' || !input.message.trim())
          return Response.json({ error: t('enterAFollowUpMessage') }, { status: 400, headers });
        if (action === 'steer') {
          await ctx.host.bridge!.steer(task, input.message, input.expected_turn_id);
        } else {
          await continueNative(
            ctx,
            runtime.endpoint,
            task,
            task.sceneId || request.headers.get('X-Work-Scene') || '',
            input.message,
            request,
            {
              inputTurnId: input.input_turn_id,
              questionId,
              submission,
              fileReceipts: input.file_receipts,
            },
          );
        }
      }
      return Response.json({ task_id: id }, { headers });
    }
    delete input.defer_callback;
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
      async (continuation) => {
        const { owner } = continuation;
        const versions =
          action === 'retry'
            ? {
                planVersion: owner?.runPlans?.[task.id],
                goalRevision: owner?.runGoals?.[task.id],
                deliveryDirectory: owner?.runDeliveryDirectories?.[task.id],
              }
            : continuationVersions(continuation, request);
        if (action === 'messages' && typeof input.message === 'string') {
          const prompt = await followUpMessage(ctx, endpoint, continuation, task.id, input.message);
          input.message = prompt.text;
          versions.deliveryDirectory = prompt.deliveryDirectory;
        }
        if (deferContinuationCallback(owner)) input.defer_callback = true;
        const response = await portalRequest(
          ctx,
          runtime,
          url.pathname,
          input,
          request.signal,
          headers,
          { submission },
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
        await recordContinuation(
          ctx,
          runtime.endpoint,
          continuing,
          run.task_id,
          versions,
          undefined,
          submission,
        );
        return response;
      },
      questionId === undefined
        ? undefined
        : { id: questionId, taskId: task.id, sceneId: request.headers.get('X-Work-Scene') },
    );
  };
  return action === 'messages'
    ? submitRunRequest(ctx, runtime.endpoint, request, headers, 'run.send', id, input, submit)
    : submit();
}

async function nativeSession(ctx: WorkState, endpoint: string, id: string) {
  const [selection, data] = await Promise.all([
    ctx.imports.read(endpoint),
    ctx.items.read(endpoint),
  ]);
  const managed = managedNativeSessions(data).has(id);
  if (!managed && !selection.taskIds.includes(id))
    throw new AgentError(t('sessionNotImportedYet'), 404);
  const tasks = (await ctx.host.bridge?.selectedTasks([id], { strict: true })) ?? [];
  const sceneId = nativeSourceScenes(data).get(id);
  // A running follow-up may share its session ID with an older collected turn.
  const active = data.pending.some((turn) => turn.taskId === id);
  const withStatus = recordedTaskStatus(data.results);
  return {
    endpoint,
    tasks: tasks
      .filter(
        (task) =>
          !ctx.projects.isManagedDirectory(task.workdir || '') ||
          (managed && ctx.projects.ownsExecutionDirectory(endpoint, task.workdir!)),
      )
      .map((task) => (active && task.status === 'unknown' ? task : withStatus(task)))
      .map((task) => ({ ...task, sceneId: task.sceneId || sceneId || '' })),
  };
}
