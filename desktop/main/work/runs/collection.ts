import { t } from '../../locales/work';
import { rootTaskId } from '../queries/tasks';
import path from 'node:path';
import {
  workTitleFromMessage,
  type WorkBlocker,
  type WorkResult,
} from '../../../shared/work/domain';
import { archiveWorkDeliveries } from '../deliveries';
import { AgentError, agentTaskId, executorFailure } from '../../agent-bridge/protocol';
import {
  isReviewRun,
  queueBlocker,
  recordWorkExecution,
  setContinuedRun,
  workReceiptMarker,
} from '../execution';
import { taskDetail } from '../queries/snapshot';
import { applyRunOutcome, resultStatus } from './lifecycle';
import { publishResults } from './callbacks';
import type { WorkEndpoint, WorkState } from '../runtime';

// Only concurrent reads or deliveries for the same Being share work.
export function runResultPhase(
  ctx: WorkState,
  runtime: WorkEndpoint,
  phase: 'collect' | 'publishResults',
) {
  const key = phase + ':' + runtime.endpoint;
  const existing = ctx.resultJobs.get(key);
  if (existing) return existing;
  const job = (phase === 'collect' ? collect(ctx, runtime) : publishResults(ctx, runtime)).finally(
    () => ctx.resultJobs.delete(key),
  );
  ctx.resultJobs.set(key, job);
  return job;
}

async function collect(ctx: WorkState, runtime: WorkEndpoint) {
  const { endpoint } = runtime;
  const internal = await ctx.host.readTasks();
  if (internal.endpoint !== endpoint || ctx.current().endpoint !== endpoint) return;
  // Match a newly completed run against ownership saved before its dispatch.
  const data = await ctx.items.read(endpoint);
  const external = data.pending.length
    ? await ctx.host.bridge?.snapshot(data.pending.map((row) => row.taskId))
    : undefined;
  const visibleNative = external?.tasks || [];
  const results: WorkResult[] = [];
  const existing = new Map(data.results.map((row) => [row.id, row]));
  const known = new Set(existing.keys());
  const callbackChanges = internal.tasks.filter(
    (task) =>
      task.callback &&
      existing.has(task.id) &&
      existing.get(task.id)?.internalCallback !== task.callback,
  );
  const uncollected = internal.tasks.filter(
    (task) => task.endedAt && task.endedAt >= data.since && !known.has(task.id),
  );
  const completed = uncollected.filter((task) => task.status === 'done').slice(0, 200);
  const details = completed.length
    ? await ctx.host
        .readDetails(
          endpoint,
          completed.map((task) => task.id),
        )
        .catch(() => [])
    : [];
  const byTask = new Map(details.map((detail) => [detail.taskId, detail]));
  for (const task of uncollected) {
    const detail = byTask.get(task.id);
    if (!resultStatus(task.status) || (task.status === 'done' && !detail)) continue;
    const summary =
      task.error || detail?.steps.filter((step) => step.kind === 'message').at(-1)?.output || '';
    results.push({
      id: task.id,
      taskId: task.id,
      sceneId: task.sceneId,
      executor: 'internal',
      status: task.status,
      title: task.brief || t('builtInSubagent'),
      summary,
      at: task.endedAt!,
      ...(task.callback && { internalCallback: task.callback }),
      executorFailure: task.executorFailure,
    });
  }
  const finished = new Set<string>();
  const nativeSubmissions = new Map<string, { submittedAt: number; message?: string }>();
  for (const pending of data.pending) {
    const task = visibleNative.find((row) => row.id === pending.taskId);
    // The running turn may be newer than the receipt we need to collect.
    if (
      !task ||
      (task.status !== 'unknown' &&
        !resultStatus(task.status) &&
        (!pending.expectedTurn || task.activeTurnId === pending.expectedTurn))
    )
      continue;
    const detail = await taskDetail(ctx, task, endpoint, data.results).catch(() => undefined);
    let turn = detail?.turns
      ?.slice()
      .reverse()
      .find(({ task: run, steps }) =>
        pending.expectedTurn
          ? run.id === pending.expectedTurn
          : steps.some(
              (step) =>
                step.kind === 'started' &&
                (pending.requestId
                  ? step.requestId === pending.requestId
                  : step.at >= pending.submittedAt - 1000 && step.input === pending.message),
            ),
      );
    if (
      turn?.task.status === 'unknown' &&
      task.status === 'unknown' &&
      task.nativeId &&
      task.executor &&
      external?.agents.find((row) => row.id === task.executor)?.canExecute
    ) {
      const originalTurn = turn.task.id;
      const reconciled = await ctx.host.bridge
        ?.adapter(task.executor)
        .reconcileDetached?.(task.nativeId)
        .catch(() => undefined);
      turn = reconciled?.turns?.find((row) => row.task.id === originalTurn);
    }
    if (!turn || !resultStatus(turn.task.status)) continue;
    finished.add(pending.taskId + ':' + pending.submittedAt);
    if (known.has(turn.task.id)) continue;
    known.add(turn.task.id);
    nativeSubmissions.set(turn.task.id, {
      submittedAt: pending.submittedAt,
      message:
        pending.message ||
        turn.task.userMessage ||
        turn.steps.find((step) => step.kind === 'started')?.input,
    });
    results.push({
      id: turn.task.id,
      taskId: task.id,
      sceneId: pending.sceneId,
      runPolicy: pending.runPolicy,
      executor: task.executor!,
      planVersion: pending.planVersion,
      goalRevision: pending.goalRevision,
      deferCallback: pending.deferCallback,
      status: turn.task.status,
      title: task.brief || task.executor!,
      at: turn.task.endedAt || Date.now(),
      summary:
        turn.task.error ||
        (turn.task.status === 'interrupted'
          ? t('interruptedCheckArtifacts')
          : turn.steps.filter((step) => step.kind === 'message').at(-1)?.output || ''),
      executorFailure:
        turn.task.status === 'failed' && executorFailure.test(turn.task.error || '')
          ? true
          : undefined,
    });
  }
  const availabilityChanges = data.pending.flatMap((pending) => {
    const agent = external?.agents.find((row) => pending.taskId.startsWith(`agent_${row.id}_`));
    if (!agent) return [];
    const unknown =
      visibleNative.some((task) => task.id === pending.taskId && task.status === 'unknown') &&
      !finished.has(pending.taskId + ':' + pending.submittedAt);
    const unavailable = !agent.available || unknown;
    if (Boolean(pending.offlineNotified) === unavailable) return [];
    return [{ pending, agent, unavailable, unknown }];
  });
  const runs = new Map([...internal.tasks, ...visibleNative].map((task) => [task.id, task]));
  // Portal can continue an internal run directly, without going through the Work route.
  const followups = internal.tasks
    .filter((task) => task.parentTaskId && task.status !== 'unknown')
    .sort((a, b) => b.createdAt - a.createdAt);
  const resumedParents = new Set(followups.map((task) => task.parentTaskId));
  const supersededBlocker = (row: WorkBlocker) =>
    !row.itemId && !!row.taskId && resumedParents.has(row.taskId);
  const continuationRoots = followups.flatMap((task) => {
    const root = rootTaskId(task.id, runs);
    const owner = data.items.find((row) => row.runIds.includes(root));
    return owner && root !== task.id && owner.runRoots?.[task.id] !== root
      ? [{ ownerId: owner.id, taskId: task.id, root }]
      : [];
  });
  const continuations = data.items.flatMap((item) => {
    if (item.stage !== 'blocked' && item.stage !== 'in_progress' && item.stage !== 'review')
      return [];
    const previous = item.activeRun?.taskId || item.runIds.at(-1);
    if (!previous?.startsWith('sub_')) return [];
    const next = followups.find(
      (task) => task.id !== previous && rootTaskId(task.id, runs, previous) === previous,
    );
    return next ? [{ item, previous, next }] : [];
  });
  // Existing Work receipts can still contain the generic reason from an older client.
  const revisedErrors = data.results.flatMap((old) => {
    const reason = runs.get(old.taskId)?.error;
    return old.executor === 'internal' &&
      old.status === 'failed' &&
      reason &&
      reason !== old.summary
      ? [{ old, reason }]
      : [];
  });
  if (results.some((result) => result.status === 'done')) {
    const projects = await ctx.projects.list(endpoint);
    await Promise.all(
      results
        .filter((result) => result.status === 'done')
        .map(async (result) => {
          const root = rootTaskId(result.taskId, runs);
          const session = runs.get(root)?.session;
          const item = data.items.find(
            (row) =>
              row.runIds.includes(root) ||
              row.launches?.some((launch) => {
                const recovery = launch.recovery;
                return (
                  recovery &&
                  (recovery.executor === 'internal'
                    ? session === `work-${recovery.key}`
                    : recovery.nativeId &&
                      root === agentTaskId(recovery.executor, recovery.nativeId))
                );
              }),
          );
          const directory =
            runs.get(result.taskId)?.workdir ||
            runs.get(root)?.workdir ||
            item?.executionDirectory?.directory ||
            item?.workspace?.directory ||
            (item?.useWorkDirectory
              ? undefined
              : projects.find((row) => row.id === item?.projectId)?.directory);
          result.workdir = directory;
          if (
            (!item && (!directory || !ctx.projects.ownsExecutionDirectory(endpoint, directory))) ||
            (item && isReviewRun(item, root))
          )
            return;
          const marker = workReceiptMarker.exec(result.summary.trim())?.[1];
          if (marker && marker !== 'WORK_DELIVERED') return;
          const version = result.planVersion ?? item?.runPlans?.[result.taskId];
          const plan = item?.planHistory?.find((row) => row.version === version) ?? item;
          try {
            const files = await archiveWorkDeliveries(
              path.join(ctx.projectDirectory, 'deliveries'),
              directory,
              result.summary,
              plan,
            );
            if (files.length) result.files = files;
          } catch (error) {
            if (!(error instanceof AgentError)) throw error;
            result.deliveryError = error.message;
          }
        }),
    );
  }
  if (
    results.length ||
    finished.size ||
    availabilityChanges.length ||
    revisedErrors.length ||
    callbackChanges.length ||
    continuations.length ||
    continuationRoots.length ||
    data.blockers?.some(supersededBlocker)
  )
    await ctx.items.update(endpoint, async (current) => {
      for (const task of callbackChanges) {
        const result = current.results.find((row) => row.id === task.id);
        if (result) result.internalCallback = task.callback;
      }
      for (const { ownerId, taskId, root } of continuationRoots) {
        const owner = current.items.find((row) => row.id === ownerId);
        if (owner) (owner.runRoots ??= {})[taskId] = root;
      }
      for (const { old, reason } of revisedErrors) {
        const result = current.results.find(
          (row) => row.id === old.id && row.summary === old.summary,
        );
        if (result) result.summary = reason;
        const blocker = current.blockers?.find(
          (row) => row.taskId === old.taskId && row.reason === old.summary,
        );
        if (blocker) blocker.reason = reason;
      }
      for (const { pending, agent, unavailable, unknown } of availabilityChanges) {
        const saved = current.pending.find(
          (row) => row.taskId === pending.taskId && row.submittedAt === pending.submittedAt,
        );
        if (!saved) continue;
        saved.offlineNotified = unavailable;
        if (!unavailable) {
          current.blockers = current.blockers?.filter(
            (row) => !row.checkOnly || row.taskId !== saved.taskId,
          );
        } else {
          const owner = current.items.find((item) => item.runIds.includes(saved.taskId));
          queueBlocker(current, {
            title: owner?.title || workTitleFromMessage(saved.message) || t('runSession'),
            taskId: saved.taskId,
            itemId: owner?.id,
            executor: agent.id,
            sceneId: saved.sceneId,
            reason: unknown ? t('unconfirmedResult') : agent.message || t('executorOffline'),
            checkOnly: true,
          });
        }
      }
      const resumed = new Set<string>();
      for (const { item, previous, next } of continuations) {
        const saved = current.items.find((row) => row.id === item.id);
        if (
          !saved ||
          saved.stage !== item.stage ||
          (saved.activeRun?.taskId || saved.runIds.at(-1)) !== previous
        )
          continue;
        const planVersion = saved.runPlans?.[previous];
        const goalRevision = saved.runGoals?.[previous];
        if (planVersion !== undefined) (saved.runPlans ??= {})[next.id] = planVersion;
        if (goalRevision) (saved.runGoals ??= {})[next.id] = goalRevision;
        setContinuedRun(saved, { taskId: next.id });
        resumed.add(saved.id);
      }
      const recorded = new Set(current.results.map((row) => row.id));
      for (const result of results) {
        if (recorded.has(result.id)) continue;
        const root = rootTaskId(result.taskId, runs);
        const owner = current.items.find((row) => row.runIds.includes(root));
        if (owner) {
          result.planVersion ??= owner.runPlans?.[result.taskId];
          if (result.executor === 'internal')
            result.goalRevision ??= owner.runGoals?.[result.taskId];
          const request =
            result.executor === 'internal'
              ? (runs.get(result.taskId)?.userMessage ??
                byTask.get(result.taskId)?.steps.find((step) => step.kind === 'started')?.input)
              : nativeSubmissions.get(result.id)?.message;
          recordWorkExecution(owner, result, request);
        }
        if (!owner) await applyRunOutcome(ctx, endpoint, current, result);
        current.results.push(result);
      }
      current.pending = current.pending.filter(
        (row) => !finished.has(row.taskId + ':' + row.submittedAt),
      );
      current.blockers = current.blockers?.filter((row) => !supersededBlocker(row));
      for (const item of current.items) {
        const active = item.activeRun;
        if (active && resumed.has(item.id)) {
          const outcome = current.results.find((result) => result.id === active.taskId);
          if (outcome && recorded.has(outcome.id)) {
            outcome.planVersion ??= item.runPlans?.[active.taskId];
            outcome.goalRevision ??= item.runGoals?.[active.taskId];
            recordWorkExecution(item, outcome);
          }
          await applyRunOutcome(ctx, endpoint, current, outcome, item);
          continue;
        }
        if (item.stage !== 'in_progress') continue;
        const root = item.runIds.at(-1);
        const outcome = results
          .filter((result) =>
            active
              ? result.taskId === active.taskId &&
                (active.submittedAt === undefined ||
                  nativeSubmissions.get(result.id)?.submittedAt === active.submittedAt)
              : rootTaskId(result.taskId, runs) === root,
          )
          .sort((a, b) => b.at - a.at)[0];
        if (outcome) await applyRunOutcome(ctx, endpoint, current, outcome, item);
      }
    });
}
