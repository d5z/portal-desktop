import { workExecutionDisabled } from '../../agent-bridge/permissions';
import { executorPrompt } from '../prompts';
import { workInputReceipt, workPromptStages } from '../../../shared/work/prompts';
import { internalRun, type InternalLaunch } from '../permissions';
import { t } from '../../locales/work';
import { t as sharedText } from '../../../shared/locales/work';
import { rootTaskId, taskReadStatuses } from '../queries/tasks';
import { workRunState } from '../reads';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import {
  workDirectoryMode,
  workAcceptedDelivery,
  workInputChanged,
  workPrerequisites,
  workBlockingQuestion,
  workFailure,
  workQueueNotice,
  workGoalRevision,
  workLatestDelivery,
  workTitleFromMessage,
  type WorkDirectory,
  type WorkGoalRevision,
  type WorkInputVersion,
  type WorkItem,
  type WorkLaunch,
  type WorkProjectRules,
  type WorkRule,
} from '../../../shared/work/domain';
import { prepareTaskWorktree } from '../worktree';
import { resolveExecutionDirectory } from '../projects';
import type { PendingWorkResult } from '../items';
import { AgentError, agentTaskId, executorFailure } from '../../agent-bridge/protocol';
import { queueBlocker, recordWorkExecution } from '../execution';
import { dispatchSnapshot } from '../queries/snapshot';
import {
  applyRunOutcome,
  requireCollectedRun,
  requireWorkPrerequisites,
  eligibleRule,
} from './lifecycle';
import { portalRequest } from '../portal';
import { startSession } from './sessions';
import { workDispatchBytes, workErrorResponse, type WorkState } from '../runtime';

export class ExecutorUnavailable extends AgentError {
  constructor(
    message: string,
    readonly canSwitch = true,
  ) {
    super(message, 409);
  }
}

type RunSelection = {
  internalOnly?: InternalLaunch;
  queueKey?: string;
  dispatchId?: string;
  requestId?: string;
  executor?: string;
  instruction?: string;
  fallbackExecutor?: string;
  replaces?: string;
};

export function launchStatus(ctx: WorkState, endpoint: string, item: WorkItem, lookup?: string) {
  const launches = item.launches || [];
  const index = lookup ? launches.findIndex((row) => row.id === lookup) : launches.length - 1;
  const original = index >= 0 ? launches[index] : undefined;
  // Retrying an ID appends a fresh primary receipt after the previous fallback.
  const replacement =
    original?.fallback &&
    launches.find((row, position) => position > index && row.replaces === original.id);
  const active = ctx.startingItems.get(endpoint + ':' + item.id);
  // Preflight owns this request before the first durable launch record exists.
  const saved = replacement || original;
  const preparing =
    active && (!lookup || active === lookup) && (active !== saved?.id || saved.status === 'failed');
  const launch = preparing ? undefined : saved;
  const existing =
    (!launch && !lookup) ||
    (!replacement &&
      lookup === 'initial' &&
      (!launch || (launch.status === 'failed' && !launch.fallback?.reason)))
      ? item.runIds.at(-1)
      : undefined;
  const taskId = launch?.taskId || existing;
  const switching =
    !replacement &&
    !!launch?.fallback?.reason &&
    item.stage !== 'done' &&
    item.stage !== 'cancelled';
  const status =
    preparing || switching
      ? 'starting'
      : launch?.status === 'starting' && active !== launch.id
        ? 'unconfirmed'
        : existing
          ? 'started'
          : launch?.status || 'not_started';
  return {
    work_id: item.id,
    request_id: preparing ? active : launch?.id,
    status,
    stage: item.stage,
    task_id: preparing || switching ? undefined : taskId,
    error: launch?.error,
    executor:
      launch?.recovery?.executor ??
      (launch?.replaces
        ? launches.find((row) => row.id === launch.replaces)?.fallback?.executor
        : undefined),
    ...(status === 'queued' && { message: workQueueNotice() }),
    fallback_executor: switching ? launch?.fallback?.executor : undefined,
  };
}

export async function startItem(
  ctx: WorkState,
  endpoint: string,
  id: string,
  sceneId: string,
  signal: AbortSignal,
  headers: Record<string, string>,
  automatic?: { key: 'handoff' | 'wakeup'; rule: WorkRule },
  selection?: RunSelection,
) {
  const dispatchId = selection?.dispatchId;
  const key = endpoint + ':' + id;
  const data = await ctx.items.read(endpoint);
  let current = data.items.find((row) => row.id === id);
  if (!current) throw new AgentError(t('workItemNotFound'), 404);
  const latest = current.launches?.at(-1);
  if (
    selection?.queueKey &&
    (latest?.status !== 'queued' || latest.recovery?.key !== selection.queueKey)
  )
    throw new AgentError(t('theQueuedTaskChanged'), 409);
  if (
    !selection?.queueKey &&
    selection?.replaces &&
    (latest?.id !== selection.replaces ||
      !latest.fallback?.reason ||
      current.stage === 'done' ||
      current.stage === 'cancelled')
  )
    throw new AgentError(t('fallbackStopped'), 409);
  const workflowHandoff =
    automatic?.key === 'handoff' && !!current.workflow && !current.workflow.callback;
  const launchId = automatic?.rule.id || dispatchId || selection?.requestId || 'initial';
  const saved = current.launches?.find((row) => row.id === launchId);
  if (saved && saved.sceneId !== sceneId) throw new AgentError(t('retryInSourceChat'), 409);
  const status = await recoverLaunch(ctx, endpoint, current, launchId);
  if (
    (status.status === 'queued' && !selection?.queueKey) ||
    status.status === 'started' ||
    status.status === 'starting' ||
    status.status === 'unconfirmed'
  )
    return Response.json(status, { status: status.status === 'started' ? 200 : 202, headers });
  if (status.status === 'failed')
    current = (await ctx.items.read(endpoint)).items.find((row) => row.id === id);
  if (!current) throw new AgentError(t('workItemNotFound'), 404);
  // Another caller may have reserved the same launch while this one read the ledger.
  if (ctx.startingItems.get(key) === launchId)
    return Response.json(
      { ...status, status: 'starting', request_id: launchId },
      { status: 202, headers },
    );
  if (ctx.startingItems.has(key)) throw new AgentError(t('theTaskIsStarting'), 409);
  if (latest?.status === 'queued' && !selection?.queueKey)
    throw new AgentError(t('queuedNotice'), 409);
  if (['starting', 'unconfirmed'].includes(current.launches?.at(-1)?.status || ''))
    throw new AgentError(t('unconfirmedDispatch'), 409);
  if (workBlockingQuestion(current)) throw new AgentError(t('blockingAnswerRequired'), 409);
  if (!automatic) requireWorkPrerequisites(current, data.items);
  const confirmedFailure = current.launches?.some(
    (row) => row.id === dispatchId && row.status === 'failed',
  );
  if (
    dispatchId !== undefined &&
    (current.dispatch?.id !== dispatchId ||
      current.dispatch.sceneId !== sceneId ||
      (!selection?.queueKey &&
        !confirmedFailure &&
        (current.dispatch.error || current.dispatch.expiresAt <= Date.now())))
  )
    throw new AgentError(t('takeoverChanged'), 409);
  if (
    dispatchId === undefined &&
    current.dispatch &&
    !current.dispatch.error &&
    current.dispatch.expiresAt > Date.now()
  )
    throw new AgentError(t('takeoverRequired'), 409);
  signal.throwIfAborted();
  const runtime = ctx.current();
  ctx.startingItems.set(key, launchId);
  const replaces = selection?.replaces ?? saved?.replaces;
  let launch: WorkLaunch = { id: launchId, sceneId, status: 'starting', replaces };
  let submitted = false;
  let selectedExecutor =
    automatic?.rule.executor ||
    (replaces || selection?.queueKey
      ? selection?.executor
      : current.executor || selection?.executor) ||
    '';
  try {
    // Finish writes that acquired the ledger before the launch reservation.
    const latestState = await ctx.items.readAfterWrites(endpoint);
    if (latestState.items.find((row) => row.id === id)?.updatedAt !== current.updatedAt)
      throw new AgentError(t('planChanged'), 409);
    const snapshot = await dispatchSnapshot(
      ctx,
      endpoint,
      current,
      selectedExecutor,
      selection?.fallbackExecutor,
    );
    const runtime = ctx.current();
    const selected =
      snapshot.endpoint === endpoint &&
      runtime.endpoint === endpoint &&
      ctx.host.isCurrentRuntime(runtime);
    // Disabling revokes the original queued intent even when the engine was
    // offline until the user re-enabled it. Never route it to a fallback.
    if (
      selected &&
      selection?.queueKey &&
      latest?.recovery &&
      snapshot.subagentDisabledAt !== undefined &&
      latest.recovery.submittedAt <= snapshot.subagentDisabledAt
    )
      throw new AgentError(workExecutionDisabled(), 403);
    if (selection?.queueKey && (!selected || !snapshot.subagentReady))
      return Response.json(status, { status: 202, headers });
    if (!selected) throw new AgentError(t('beingChanged'), 409);
    const previousRun = current.runIds.at(-1);
    if (previousRun) await requireCollectedRun(ctx, endpoint, previousRun);
    const roots = new Set(current.runIds);
    const byId = new Map(snapshot.tasks.map((task) => [task.id, task]));
    if (
      current.runIds.some((runId) => {
        const task = byId.get(runId);
        return task
          ? task.status === 'unknown'
          : !latestState.results.some((row) => row.taskId === runId);
      })
    )
      throw new AgentError(t('waitForPreviousTurn'), 409);
    const busy = snapshot.tasks.some(
      (task) => isActiveTaskStatus(task.status) && roots.has(rootTaskId(task.id, byId)),
    );
    if (busy || (await ctx.items.read(endpoint)).pending.some((row) => roots.has(row.taskId)))
      throw new AgentError(t('runActive'), 409);
    const projectId =
      snapshot.items?.find((item) => item.id === current.id)?.projectId ?? current.projectId;
    const project = snapshot.projects.find((row) => row.id === projectId);
    if (projectId && !project) throw new AgentError(t('taskProjectUnavailable'), 409);
    const rules = project?.rules;
    const executor =
      selectedExecutor ||
      rules?.executor ||
      snapshot.agents?.find((agent) => agent.available && agent.canExecute !== false)?.id;
    selectedExecutor = executor || '';
    if (!executor) throw new AgentError(t('noExecutorsAvailable'), 400);
    if (
      selection?.internalOnly &&
      !internalRun(
        current,
        sceneId,
        executor,
        selection.fallbackExecutor,
        rules,
        selection.internalOnly.submission,
        launchId,
      )
    )
      throw new AgentError(t('connectionChanged'), 409);
    if (!ctx.host.sceneIds().includes(sceneId) && (selection?.replaces || selection?.queueKey))
      throw new AgentError(t('redispatchInCurrentChat'), 409);
    if (
      executor === 'internal'
        ? snapshot.subagentEnabled === false
        : ctx.host.bridge && !ctx.host.bridge.executionEnabled(executor)
    )
      throw new AgentError(workExecutionDisabled(), 403);
    if (selection?.fallbackExecutor) {
      const fallback = snapshot.agents?.find((row) => row.id === selection.fallbackExecutor);
      if (!fallback || fallback.id === executor) throw new AgentError(t('invalidFallback'), 400);
      launch.fallback = { executor: fallback.id, instruction: selection.instruction };
    }
    const agent = snapshot.agents?.find((row) => row.id === executor);
    if (
      (selection?.executor || selection?.fallbackExecutor) &&
      (!agent?.available || agent.canExecute === false)
    )
      throw new ExecutorUnavailable(
        agent?.message || t('executorEnvironmentUnavailable', { executor }),
      );
    const reviewer =
      current.handoff || (!current.projectHandoffDisabled ? rules?.handoff : undefined);
    const beingReview = reviewer?.executor === 'being';
    const workflowReview =
      current.notifyBeing !== false &&
      !beingReview &&
      automatic?.key !== 'handoff' &&
      rules?.portalCallback
        ? reviewer
        : undefined;
    // A Being review is an explicit assignment, independent of completion notifications.
    const workflowCallback = beingReview || !!workflowReview || workflowHandoff;
    const deferCallback = current.notifyBeing === false || workflowCallback;
    if (workflowCallback && !snapshot.portalWorkflowCallbacks)
      throw new AgentError(t('orchestrationReceiptsUnsupported'), 503);
    if (
      workflowReview &&
      !snapshot.agents?.some(
        (agent) =>
          agent.id === workflowReview.executor && agent.available && agent.canExecute !== false,
      )
    )
      throw new ExecutorUnavailable(
        t('reviewerUnavailable', { executor: workflowReview.executor }),
        false,
      );
    const reviewDefault = workflowReview && {
      executor: workflowReview.executor,
      instruction: workflowReview.instruction,
    };
    const planVersion = current.planHistory?.at(-1)?.version || 1;
    const goal = snapshot.goals?.find((row) => row.id === project?.goalId);
    const goalRevision = workGoalRevision(goal);
    const descriptionIncludesTitle =
      current.description === current.title ||
      current.description.startsWith(current.title + '\n') ||
      workTitleFromMessage(current.description) === current.title;
    const reviewTarget = automatic?.key === 'handoff' ? workLatestDelivery(current) : undefined;
    const sections: string[] = [];
    const seen = new Set<string>();
    const add = (value: string | undefined, label = '') => {
      const text = value?.trim();
      if (text && !seen.has(text)) {
        seen.add(text);
        sections.push(label + text);
      }
    };
    if (!descriptionIncludesTitle) add(current.title, executorPrompt.task);
    if (automatic?.key !== 'handoff') add(current.role, executorPrompt.role);
    add(automatic?.rule.instruction);
    add(current.description, descriptionIncludesTitle ? executorPrompt.task : '');
    add(current.goal, executorPrompt.delivery);
    add(current.specification, current.goal ? '' : executorPrompt.delivery);
    add(current.confirmedExcerpt?.text);
    if (automatic?.key !== 'handoff') add(rules?.instruction);
    if (!automatic) add(selection?.instruction);
    const upstream =
      automatic?.key === 'handoff'
        ? [current]
        : automatic || !previousRun
          ? workPrerequisites(current, data.items)
          : [];
    const versions: WorkInputVersion[] = [];
    const fullInputs = new Map<number, string>();
    for (const row of upstream) {
      const review = automatic?.key === 'handoff';
      const delivery = review ? reviewTarget : workAcceptedDelivery(row);
      if (!review && delivery?.deliveryVersion)
        versions.push({
          itemId: row.id,
          title: row.title,
          resultId: delivery.resultId,
          deliveryVersion: delivery.deliveryVersion,
          planVersion: row.acceptedPlanVersion ?? delivery.planVersion,
        });
      const taskId = row.activeRun?.taskId || row.runIds.at(-1);
      const outcome = delivery
        ? data.results.find((result) => result.id === delivery.resultId)
        : data.results.findLast((result) => result.taskId === taskId);
      // Review and downstream work read the same files, even if the worktree changes.
      const files = (delivery?.files || outcome?.files)?.map((file) => {
        const relative = outcome?.workdir && path.relative(outcome.workdir, file.source);
        return relative && relative !== file.name
          ? executorPrompt.snapshotName(relative.split(path.sep).join('/')) + file.path
          : file.path;
      });
      const text = files?.length
        ? executorPrompt.snapshotInput + files.join('\n')
        : outcome?.summary;
      const limit = review ? 1400 : 300;
      const excerpt =
        !files?.length && text && text.length > limit ? '…' + text.slice(-limit) : text;
      const section = sections.length;
      if (review) add(excerpt, executorPrompt.reviewInput);
      else add(executorPrompt.prerequisite(row.title, excerpt, workPromptStages[row.stage]));
      if (sections.length > section && text && text !== excerpt)
        fullInputs.set(
          section,
          review
            ? executorPrompt.reviewInput + text
            : executorPrompt.prerequisite(row.title, text, workPromptStages[row.stage]),
        );
    }
    if (reviewTarget)
      add(executorPrompt.review(reviewTarget, current.handoff?.requireHumanAcceptance));
    if (current.acceptanceCriteria?.length)
      add(current.acceptanceCriteria.join('\n'), executorPrompt.acceptance);
    let brief = sections.join('\n');
    const previousDirectory =
      (!reviewTarget && current.executionDirectory?.directory) ||
      (reviewTarget &&
        latestState.results.find((result) => result.id === reviewTarget.resultId)?.workdir) ||
      byId.get(reviewTarget?.taskId || previousRun || '')?.workdir ||
      (previousRun &&
        latestState.results.findLast((result) => result.taskId === previousRun && result.workdir)
          ?.workdir);
    const previous: WorkDirectory | undefined = previousDirectory
      ? {
          directory: previousDirectory,
          source:
            current.executionDirectory?.source ??
            (ctx.projects.ownsExecutionDirectory(endpoint, previousDirectory)
              ? 'managed'
              : 'project'),
        }
      : undefined;
    const mode = workDirectoryMode(current, project?.directory, previous);
    let executionDirectory: WorkDirectory;
    if (reviewTarget && previous) {
      executionDirectory = previous;
    } else if (mode === 'isolated') {
      if (!project?.directory) throw new AgentError(t('separateWorktreeFolder'), 422);
      const workspace = await prepareTaskWorktree(
        await resolveExecutionDirectory(project.directory),
        current,
      );
      executionDirectory = { directory: workspace.directory, source: 'worktree' };
      if (!current.workspace)
        await ctx.items.update(endpoint, (state) => {
          state.items.find((row) => row.id === id)!.workspace = workspace;
        });
      brief += executorPrompt.worktree + workspace.directory;
    } else if (mode === 'shared' && project?.directory) {
      executionDirectory = { directory: project.directory, source: 'project' };
    } else if (previous && previous.source !== 'project') {
      if (!ctx.projects.ownsExecutionDirectory(endpoint, previous.directory))
        throw new AgentError(t('defaultDirectoryMoved'), 403);
      executionDirectory = previous;
    } else {
      executionDirectory = {
        directory: await ctx.projects.allocateExecutionDirectory(endpoint, id),
        source: 'portal',
      };
    }
    const workdir = executionDirectory.directory;
    if (Buffer.byteLength(brief) > workDispatchBytes)
      throw new AgentError(sharedText('instructionTooLong', { limit: workDispatchBytes }), 400);
    const delivery = automatic ? undefined : workLatestDelivery(current);
    const inputs = [
      ...(current.questions || [])
        .filter((q) => q.status === 'answered')
        .map((q) => `${q.prompt}：${q.answer}`),
      ...(delivery?.reviews || [])
        .filter((check) => check.verdict !== 'pass')
        .map((check) => executorPrompt.recheck(check.index, check.evidence)),
      ...(delivery?.files?.map((file) => file.source) || []),
      ...(reviewTarget?.files?.length ? [] : current.artifacts.slice(-5)),
    ];
    for (const input of new Set(inputs)) {
      if (!seen.has(input) && Buffer.byteLength(brief + '\n' + input) <= workDispatchBytes)
        brief += '\n' + input;
    }
    if (!reviewTarget) {
      const receipt = '\n' + workInputReceipt;
      if (Buffer.byteLength(brief + receipt) <= workDispatchBytes) brief += receipt;
    }
    // Expand excerpts only after reserving the task, decisions, workspace and receipt instructions.
    if (fullInputs.size) {
      const suffix = brief.slice(sections.join('\n').length);
      let remaining = workDispatchBytes - Buffer.byteLength(brief);
      for (const [index, text] of fullInputs) {
        const extra = Buffer.byteLength(text) - Buffer.byteLength(sections[index]);
        if (extra > remaining) continue;
        sections[index] = text;
        remaining -= extra;
      }
      brief = sections.join('\n') + suffix;
    }
    const sourceSceneId =
      current.sourceSceneId && ctx.host.sceneIds().includes(current.sourceSceneId)
        ? current.sourceSceneId
        : sceneId;
    const recovery = {
      executionDirectory,
      sourceSceneId,
      key: randomUUID(),
      executor,
      submittedAt: Date.now(),
      planVersion,
      goalRevision,
      inputs: versions.length ? versions : undefined,
      promptHash: createHash('sha256').update(brief).digest('hex'),
      instruction: selection?.instruction,
      workflowReview: reviewDefault,
      deferCallback: deferCallback || undefined,
      workflowHandoff: workflowHandoff || undefined,
      automatic: automatic?.key,
    };
    launch = { ...launch, recovery };
    // Portal preflight can be interrupted. Keep the previous queue or rule until we can record the admission.
    if (executor !== 'internal')
      await saveLaunch(ctx, endpoint, id, launch, undefined, automatic?.key);
    // A confirmed launch continues if the caller stops waiting for its receipt.
    let checkpointed = false;
    const response = await startSession(
      ctx,
      runtime,
      {
        brief,
        workdir,
        executor,
        scene_id: sourceSceneId,
        modelSelection:
          automatic?.key !== 'handoff' && current.executor === executor
            ? current.modelSelection
            : undefined,
      },
      AbortSignal.timeout(60_000),
      headers,
      {
        key: recovery.key,
        submissionId: selection?.internalOnly?.submissionId,
        planVersion,
        goalRevision,
        deferCallback,
        onRejected: () => {
          submitted = false;
        },
        onCreated: async (nativeId) => {
          launch = { ...launch, recovery: { ...recovery, nativeId } };
          await saveLaunch(ctx, endpoint, id, launch);
          submitted = true;
        },
        beforePortalSubmit: async (portalAdmission) => {
          launch = { ...launch, recovery: { ...recovery, portalAdmission } };
          await saveLaunch(ctx, endpoint, id, launch, undefined, automatic?.key);
          checkpointed = true;
        },
        onSubmit: () => {
          submitted = true;
        },
      },
    ).catch((error) => {
      // Only a local state conflict can leave the queue or rule untouched.
      // Portal capability errors are returned responses and must reach the blocker.
      if (
        executor === 'internal' &&
        !submitted &&
        error instanceof AgentError &&
        error.status === 409
      )
        return error;
      return workErrorResponse(error, headers);
    });
    if (response instanceof AgentError)
      return automatic || selection?.queueKey
        ? Response.json(status, { status: 202, headers })
        : workErrorResponse(response, headers);
    if (!response.ok) {
      // A switch during the durable checkpoint can still prevent the POST.
      // Restore only this attempt, preserving concurrent edits or revocation.
      if (
        executor === 'internal' &&
        !submitted &&
        (checkpointed || !ctx.host.isCurrentRuntime(runtime))
      ) {
        if (checkpointed)
          await ctx.items.update(endpoint, (state) => {
            const item = state.items.find((row) => row.id === id);
            const attempt = item?.launches?.find((row) => row.recovery?.key === recovery.key);
            if (!item || attempt?.status !== 'starting') return;
            item.launches = item.launches!.filter((row) => row !== attempt);
            if (saved) item.launches.push(saved);
            const rule = automatic && item[automatic.key];
            if (rule?.id === launchId && rule.status === 'starting') rule.status = 'armed';
          });
        return automatic || selection?.queueKey
          ? Response.json(status, { status: 202, headers })
          : response;
      }
      const failureStatus =
        submitted && (response.status === 408 || response.status >= 500) ? 'unconfirmed' : 'failed';
      const { reason, capacity } = await workFailure(response.clone());
      if (executor === 'internal' && capacity) {
        // Each admission needs a fresh key, but a competing launch must not move us to the back.
        if (selection?.queueKey && latest?.recovery)
          recovery.submittedAt = latest.recovery.submittedAt;
        const saved = await saveLaunch(ctx, endpoint, id, {
          ...launch,
          status: 'queued',
          capacity,
          recovery,
        });
        return Response.json(launchStatus(ctx, endpoint, saved), { status: 202, headers });
      }
      const switching = await failLaunch(
        ctx,
        endpoint,
        id,
        launch,
        failureStatus,
        reason,
        response.status === 429 ||
          response.status === 402 ||
          response.status === 503 ||
          executorFailure.test(reason),
        automatic ? undefined : { executor, instruction: selection?.instruction },
        headers,
      );
      return switching || response;
    }
    const receipt = await response.clone().json();
    await finishLaunch(ctx, endpoint, id, receipt.task_id, {
      executor,
      sceneId: sourceSceneId,
      launch,
      planVersion,
      goalRevision,
      handoff: reviewDefault || rules?.handoff,
      workflow: !!reviewDefault,
      automatic: automatic?.key,
    });
    return new Response(response.body, {
      status: response.status,
      headers: { ...headers, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    // Snapshot reads can themselves detect the switch before any checkpoint.
    if (!submitted && (selection?.queueKey || automatic) && !ctx.host.isCurrentRuntime(runtime))
      return Response.json(status, { status: 202, headers });
    const switching = await failLaunch(
      ctx,
      endpoint,
      id,
      launch,
      submitted ? 'unconfirmed' : 'failed',
      (error as Error).message,
      error instanceof ExecutorUnavailable && error.canSwitch,
      automatic ||
        (!selection?.replaces &&
          error instanceof AgentError &&
          error.status === 409 &&
          !(error instanceof ExecutorUnavailable))
        ? undefined
        : { executor: selectedExecutor, instruction: selection?.instruction },
      headers,
    );
    if (switching) return switching;
    throw error;
  } finally {
    ctx.startingItems.delete(key);
  }
}

async function failLaunch(
  ctx: WorkState,
  endpoint: string,
  id: string,
  launch: WorkLaunch,
  status: 'failed' | 'unconfirmed',
  reason: string,
  maySwitch: boolean,
  attempt: { executor: string; instruction?: string } | undefined,
  headers: Record<string, string>,
) {
  const fallback = status === 'failed' && maySwitch ? launch.fallback : undefined;
  if (fallback) fallback.reason = reason;
  await saveLaunch(
    ctx,
    endpoint,
    id,
    { ...launch, status, error: reason },
    fallback ? undefined : attempt,
  );
  if (fallback)
    return Response.json(
      {
        work_id: id,
        request_id: launch.id,
        status: 'starting',
        fallback_executor: fallback.executor,
        error: reason,
      },
      { status: 202, headers },
    );
}

async function finishLaunch(
  ctx: WorkState,
  endpoint: string,
  id: string,
  taskId: string,
  options: {
    executor: string;
    sceneId: string;
    planVersion: number;
    goalRevision?: WorkGoalRevision;
    launch?: WorkLaunch;
    handoff?: WorkProjectRules['handoff'];
    workflow?: boolean;
    automatic?: 'handoff' | 'wakeup';
    pending?: PendingWorkResult;
  },
) {
  return ctx.items.update(endpoint, async (state) => {
    const saved = state.items.find((row) => row.id === id)!;
    const recorded = saved.launches?.find((row) => row.id === options.launch?.id);
    if (
      options.launch &&
      (recorded?.recovery?.key !== options.launch.recovery?.key || recorded?.status === 'started')
    )
      return saved;
    if (options.launch?.recovery?.executionDirectory)
      saved.executionDirectory = options.launch.recovery.executionDirectory;
    if (!saved.runIds.includes(taskId)) saved.runIds.push(taskId);
    (saved.runPlans ??= {})[taskId] = options.planVersion;
    if (options.goalRevision) (saved.runGoals ??= {})[taskId] = options.goalRevision;
    if (options.automatic !== 'handoff' && saved.handoff?.status === 'started') {
      saved.handoff.id = randomUUID();
      saved.handoff.status = 'armed';
      delete saved.handoff.runId;
      delete saved.handoff.callback;
    }
    if (options.workflow) saved.workflow = { workerTaskId: taskId, sceneId: options.sceneId };
    else if (options.automatic !== 'handoff') delete saved.workflow;
    if (options.automatic === 'handoff' && saved.workflow && !saved.workflow.callback)
      saved.workflow.reviewTaskId = taskId;
    const rule = options.automatic && saved[options.automatic];
    if (rule && rule.id === options.launch?.id)
      Object.assign(rule, { status: 'started', runId: taskId });
    saved.activeRun = { taskId };
    const outcome = state.results.filter((row) => row.taskId === taskId).at(-1);
    if (options.pending && !outcome && !state.pending.some((row) => row.taskId === taskId))
      state.pending.push(options.pending);
    if (outcome) {
      outcome.planVersion ??= options.planVersion;
      outcome.goalRevision ??= options.goalRevision;
      recordWorkExecution(saved, outcome);
    }
    if (recorded) Object.assign(recorded, { status: 'started', taskId, error: undefined });
    await applyRunOutcome(ctx, endpoint, state, outcome, saved);
    if (options.automatic !== 'handoff') {
      if (saved.executor !== options.executor) delete saved.modelSelection;
      saved.executor = options.executor;
    }
    if (saved.dispatch && saved.dispatch.id === options.launch?.id) {
      const before = state.items.find(
        (row) => row.id === saved.dispatch?.before && row.stage === saved.stage,
      );
      state.items.splice(state.items.indexOf(saved), 1);
      state.items.splice(before ? state.items.indexOf(before) : state.items.length, 0, saved);
    }
    delete saved.dispatch;
    if (!saved.handoff && !saved.projectHandoffDisabled && options.handoff)
      saved.handoff = {
        ...options.handoff,
        id: randomUUID(),
        sceneId: options.sceneId,
        kind: 'review',
        status: 'armed',
      };
    if (options.workflow && saved.handoff) saved.handoff.sceneId = options.sceneId;
    return saved;
  });
}

export async function readLaunch(
  ctx: WorkState,
  endpoint: string,
  item: WorkItem,
  lookup?: string,
) {
  const receipt = await recoverLaunch(ctx, endpoint, item, lookup);
  if (receipt.status !== 'started' || !receipt.task_id) return receipt;
  // A launch receipt stays valid even when the matching run has since paused.
  const tasks = await taskReadStatuses(ctx, endpoint, [item], []);
  const task = tasks.get(receipt.task_id);
  return {
    ...receipt,
    execution_status: workRunState(task) ?? 'unknown',
    ...(task?.waitingApproval && {
      work_url: `beings://work/${item.id}`,
      next_step: t('waitingForLocalApproval'),
    }),
  };
}

export async function recoverLaunch(
  ctx: WorkState,
  endpoint: string,
  item: WorkItem,
  lookup?: string,
) {
  const status = launchStatus(ctx, endpoint, item, lookup);
  const launch = item.launches?.find((row) => row.id === status.request_id);
  const recovery = launch?.recovery;
  if (status.status !== 'unconfirmed' || !launch || !recovery) return status;
  const sourceSceneId = recovery.sourceSceneId || launch.sceneId;
  const automatic = recovery.automatic || (recovery.workflowHandoff ? 'handoff' : undefined);
  let taskId: string | undefined;
  let pending: PendingWorkResult | undefined;
  let notAccepted = false;
  if (recovery.executor === 'internal') {
    const snapshot = await ctx.host.readTasks();
    if (snapshot.endpoint === endpoint)
      taskId = snapshot.tasks.find(
        (task) =>
          task.session === `work-${recovery.key}` &&
          task.sceneId === sourceSceneId &&
          !task.parentTaskId,
      )?.id;
    if (!taskId && recovery.portalAdmission) {
      const runtime = ctx.current();
      if (runtime.endpoint !== endpoint) return status;
      const reply = await portalRequest(
        ctx,
        runtime,
        `/api/subagent/dispatches/${recovery.key}/resolve`,
        { admission: recovery.portalAdmission },
        AbortSignal.timeout(3000),
        {},
      )
        .then((response) => (response.ok ? response.json() : undefined))
        .catch(() => undefined);
      if (reply?.status === 'started') taskId = reply.task_id;
      notAccepted = reply?.status === 'not_accepted';
    }
  } else if (recovery.nativeId) {
    const detail = await ctx.host.bridge
      ?.adapter(recovery.executor)
      .read(recovery.nativeId)
      .catch(() => undefined);
    const turn = detail?.turns?.find(({ steps }) =>
      steps.some(
        (step) =>
          step.kind === 'started' &&
          step.input &&
          createHash('sha256').update(step.input).digest('hex') === recovery.promptHash,
      ),
    );
    if (turn) {
      taskId = agentTaskId(recovery.executor, recovery.nativeId);
      pending = {
        taskId,
        sceneId: sourceSceneId,
        expectedTurn: turn.task.id,
        message: '',
        submittedAt: recovery.submittedAt,
        planVersion: recovery.planVersion,
        goalRevision: recovery.goalRevision,
        deferCallback:
          recovery.deferCallback || !!recovery.workflowReview || recovery.workflowHandoff,
      };
    }
  } else notAccepted = true;
  if (notAccepted && ctx.current().endpoint === endpoint) {
    const updated = await ctx.items.update(endpoint, (data) => {
      const saved = data.items.find((row) => row.id === item.id);
      const original = saved?.launches?.find(
        (row) => row.id === launch.id && row.recovery?.key === recovery.key,
      );
      if (saved && original && original.status !== 'started') {
        Object.assign(original, { status: 'failed', error: t('dispatchNotReceived') });
        if (!automatic)
          queueBlocker(data, {
            itemId: saved.id,
            launchId: original.id,
            title: saved.title,
            executor: recovery.executor,
            sceneId: original.sceneId,
            reason: original.error!,
            instruction:
              recovery.instruction ??
              data.blockers?.find((row) => row.itemId === saved.id && row.launchId === original.id)
                ?.instruction,
          });
        if (saved.dispatch?.id === original.id) saved.dispatch.error = original.error;
      }
      return saved;
    });
    return updated ? launchStatus(ctx, endpoint, updated, launch.id) : status;
  }
  if (!taskId || ctx.current().endpoint !== endpoint) return status;
  const project = (await ctx.projects.list(endpoint)).find((row) => row.id === item.projectId);
  const saved = await finishLaunch(ctx, endpoint, item.id, taskId, {
    launch,
    pending,
    executor: recovery.executor,
    sceneId: sourceSceneId,
    planVersion: recovery.planVersion,
    goalRevision: recovery.goalRevision,
    handoff: recovery.workflowReview || project?.rules?.handoff,
    workflow: !!recovery.workflowReview,
    automatic,
  });
  return launchStatus(ctx, endpoint, saved, launch.id);
}

async function saveLaunch(
  ctx: WorkState,
  endpoint: string,
  id: string,
  launch: WorkLaunch,
  attempt?: { executor: string; instruction?: string },
  startRule?: 'handoff' | 'wakeup',
) {
  return ctx.items.update(endpoint, (state) => {
    const item = state.items.find((row) => row.id === id);
    if (!item) throw new AgentError(t('workItemNotFound'), 404);
    if (
      launch.status === 'starting' &&
      !launch.recovery?.nativeId &&
      launch.recovery?.inputs?.some((input) => workInputChanged(input, state.items))
    )
      throw new AgentError(t('prerequisiteChanged'), 409);
    if (startRule) {
      const rule = item[startRule];
      if (
        rule?.id !== launch.id ||
        rule.status !== 'armed' ||
        !eligibleRule(item, state.items, state.results, startRule)
      )
        throw new AgentError(t('automationRulesChanged'), 409);
      rule.status = 'starting';
    } else if (launch.status === 'starting' && !launch.recovery?.nativeId) {
      // A prerequisite can be reopened while executor discovery and directory checks run.
      requireWorkPrerequisites(item, state.items);
    }
    if (launch.status === 'queued') {
      const rule = launch.recovery?.automatic && item[launch.recovery.automatic];
      if (rule?.id === launch.id) rule.status = 'armed';
      if (item.dispatch?.id === launch.id) item.dispatch.expiresAt = 0;
    }
    if ((launch.status === 'failed' || launch.status === 'unconfirmed') && attempt)
      queueBlocker(state, {
        title: item.title,
        itemId: id,
        launchId: launch.id,
        checkOnly: launch.status === 'unconfirmed',
        sceneId: launch.sceneId,
        reason: launch.error || t('dispatchFailed'),
        ...attempt,
      });
    item.launches = [...(item.launches || []).filter((row) => row.id !== launch.id), launch];
    if (item.dispatch?.id === launch.id && launch.status === 'failed')
      item.dispatch.error = launch.error;
    return item;
  });
}
