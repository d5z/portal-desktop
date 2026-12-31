import { t } from '../../locales/work';
import { withoutWorkOutputDirectory } from '../../../shared/work/prompts';
import { rootTaskId } from '../queries/tasks';
import {
  workTitleFromMessage,
  type WorkBlocker,
  type WorkResult,
} from '../../../shared/work/domain';
import { archiveTimeoutFiles, archiveWorkResult, DeliveryArchive } from '../deliveries';
import { agentTaskId, executorFailure } from '../../agent-bridge/protocol';
import { agentSnapshotCacheMs } from '../../agent-bridge/registry';
import {
  applyWorkOutcome,
  blockerReason,
  isReviewRun,
  queueBlocker,
  recordWorkExecution,
  setContinuedRun,
  workTurnOutput,
} from '../execution';
import { taskDetail } from '../queries/snapshot';
import { matchesPortalLaunch, resultStatus } from './lifecycle';
import { publishResults } from './callbacks';
import { planRunChecks, workQuietMs } from './checks';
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
  if (internal.endpoint !== endpoint) return;
  // Match a newly completed run against ownership saved before its dispatch.
  const data = await ctx.items.read(endpoint);
  const external = data.pending.length
    ? await ctx.host.bridge?.snapshot(data.pending.map((row) => row.taskId))
    : undefined;
  const visibleNative = new Map(external?.tasks.map((task) => [task.id, task]));
  // A native history listing can omit a known session. Resolve it by id before
  // reporting lost contact. Never clear a warning just because a row vanished.
  const bridge = ctx.host.bridge;
  if (bridge && external) {
    const missing = data.pending.filter(
      ({ taskId }) =>
        !visibleNative.has(taskId) &&
        external.agents.some(
          (agent) =>
            agent.available &&
            taskId.startsWith(`agent_${agent.id}_`) &&
            bridge.adapter(agent.id).selectedTasks,
        ),
    );
    if (missing.length) {
      for (const task of await bridge.selectedTasks(missing.map((row) => row.taskId)))
        visibleNative.set(task.id, task);
    }
  }
  const results: WorkResult[] = [];
  const existing = new Map(data.results.map((row) => [row.id, row]));
  const known = new Set(existing.keys());
  const callbackChanges = internal.tasks.filter(
    (task) =>
      task.callback &&
      existing.has(task.id) &&
      existing.get(task.id)?.internalCallback !== task.callback,
  );
  // A very short follow-up can finish before Portal returns its task ID. Wait
  // for recordContinuation to bind that ID to its own output folder.
  const internalById = new Map(internal.tasks.map((task) => [task.id, task]));
  const submitting = new Set(
    data.items
      .filter((item) => ctx.startingItems.has(endpoint + ':' + item.id))
      .flatMap((item) => item.runIds),
  );
  const candidates = internal.tasks.filter((task) => {
    const old = existing.get(task.id);
    if (old) {
      // Older clients may have recorded only a generic error.
      return (
        !!old.pendingActivity ||
        (old.status === 'failed' &&
          !!task.error &&
          (task.error !== old.summary || (!!task.requestTooLarge && !old.sizeFailure)))
      );
    }
    return (
      task.endedAt &&
      task.endedAt >= data.since &&
      !(task.parentTaskId && submitting.has(rootTaskId(task.id, internalById)))
    );
  });
  const completed = candidates
    .filter((task) => task.status === 'done' || task.status === 'timeout' || task.requestTooLarge)
    .slice(0, 200);
  const details = completed.length
    ? await ctx.host
        .readDetails(
          endpoint,
          completed.map((task) => task.id),
        )
        .catch(() => [])
    : [];
  const byTask = new Map(details.map((detail) => [detail.taskId, detail]));
  const revisions: {
    old: WorkResult;
    update: Pick<WorkResult, 'summary' | 'sizeFailure' | 'pendingActivity'>;
  }[] = [];
  for (const task of candidates) {
    const detail = byTask.get(task.id);
    if (!resultStatus(task.status) || (task.status === 'done' && !detail)) continue;
    const old = existing.get(task.id);
    if (old?.pendingActivity && !detail) continue;
    const output = workTurnOutput(task, detail?.steps);
    const pendingActivity =
      !detail && (task.status === 'timeout' || task.requestTooLarge) ? {} : undefined;
    if (old) {
      const notice = old.pendingActivity?.fileNotice;
      revisions.push({
        old,
        update: {
          summary: notice ? notice + '\n' + output.summary : output.summary,
          sizeFailure: output.sizeFailure,
          pendingActivity,
        },
      });
      continue;
    }
    results.push({
      id: task.id,
      taskId: task.id,
      sceneId: task.sceneId,
      executor: 'internal',
      status: task.status,
      title: withoutWorkOutputDirectory(task.brief || '') || t('builtInSubagent'),
      ...output,
      pendingActivity,
      at: task.endedAt!,
      ...(task.callback && { internalCallback: task.callback }),
      executorFailure: task.executorFailure,
    });
  }
  const observed = new Map(internal.tasks.map((task) => [task.id, task]));
  const finished = new Set<string>();
  const confirmed = new Set<string>();
  const boundTurns = new Map<string, string>();
  const monitored = new Map(
    data.items.flatMap((item) =>
      item.stage === 'in_progress' && item.activeRun
        ? [[item.activeRun.taskId, item.activeRun] as const]
        : [],
    ),
  );
  const nativeSubmissions = new Map<string, number>();
  for (const pending of data.pending) {
    const task = visibleNative.get(pending.taskId);
    if (!task) continue;
    const key = pending.taskId + ':' + pending.submittedAt;
    const activeAt = monitored.get(task.id)?.submittedAt;
    const observing = activeAt === undefined || activeAt === pending.submittedAt;
    if (task.status === 'running' || task.status === 'queued') {
      if (pending.expectedTurn && task.activeTurnId === pending.expectedTurn) {
        confirmed.add(key);
        if (observing) observed.set(task.id, task);
        if (
          !monitored.has(task.id) ||
          Date.now() - (task.lastActivityAt ?? pending.submittedAt) < workQuietMs ||
          task.waiting
        )
          continue;
      } else if (
        !pending.expectedTurn &&
        !pending.offlineNotified &&
        !task.waiting &&
        !monitored.get(task.id)?.check &&
        (!monitored.has(task.id) ||
          (!task.activeTurnId && Date.now() - pending.submittedAt < workQuietMs))
      ) {
        // A live session alone is not proof of a particular turn.
        continue;
      }
    }
    // The running turn may be newer than the receipt we need to collect.
    const detail = await taskDetail(ctx, task, endpoint, data.results).catch(() => undefined);
    let turn = detail?.turns?.find(({ task: run, steps }) =>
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
    if (!turn) continue;
    if (!resultStatus(turn.task.status)) {
      if (
        task.status === 'running' &&
        turn.task.status === 'running' &&
        (!task.activeTurnId || task.activeTurnId === turn.task.id)
      ) {
        confirmed.add(key);
        if (!pending.expectedTurn) boundTurns.set(key, turn.task.id);
        if (observing)
          observed.set(task.id, {
            ...task,
            activeTurnId: turn.task.id,
            lastActivityAt: Math.max(task.lastActivityAt ?? 0, turn.steps.at(-1)?.at ?? 0),
          });
      }
      continue;
    }
    finished.add(key);
    if (observing) observed.set(task.id, turn.task);
    if (known.has(turn.task.id)) continue;
    known.add(turn.task.id);
    nativeSubmissions.set(turn.task.id, pending.submittedAt);
    results.push({
      id: turn.task.id,
      taskId: task.id,
      sceneId: pending.sceneId,
      deliveryDirectory: pending.deliveryDirectory,
      runPolicy: pending.runPolicy,
      executor: task.runtimeExecutor || task.executor!,
      planVersion: pending.planVersion,
      goalRevision: pending.goalRevision,
      deferCallback: pending.deferCallback,
      status: turn.task.status,
      title: withoutWorkOutputDirectory(task.brief || '') || task.runtimeExecutor || task.executor!,
      at: turn.task.endedAt || Date.now(),
      ...workTurnOutput(turn.task, turn.steps),
      executorFailure:
        turn.task.status === 'failed' && executorFailure.test(turn.task.error || '')
          ? true
          : undefined,
    });
  }
  const unavailableTurns = new Set<(typeof data.pending)[number]>();
  const availabilityChanges = data.pending.flatMap((pending) => {
    const task = visibleNative.get(pending.taskId);
    const agent = external?.agents.find((row) =>
      task?.runtimeExecutor
        ? row.id === task.runtimeExecutor
        : pending.taskId.startsWith(`agent_${row.id}_`),
    );
    if (!agent) return [];
    // A just-submitted turn can still be absent or show the preceding turn
    // for one snapshot. An existing warning needs positive evidence to clear.
    const stale =
      pending.offlineNotified || Date.now() - pending.submittedAt >= agentSnapshotCacheMs;
    const key = pending.taskId + ':' + pending.submittedAt;
    const unknown =
      agent.available &&
      !confirmed.has(key) &&
      (task?.status === 'unknown' ||
        (stale &&
          (!task ||
            resultStatus(task.status) ||
            pending.offlineNotified ||
            !!pending.expectedTurn ||
            (!!pending.requestId && !!task.activeTurnId)))) &&
      !finished.has(key);
    const unavailable = (!agent.available || unknown) && !finished.has(key);
    if (unavailable) unavailableTurns.add(pending);
    if (Boolean(pending.offlineNotified) === unavailable) return [];
    return [{ pending, agent, unavailable, unknown }];
  });
  const runs = new Map(
    [...internal.tasks, ...visibleNative.values()].map((task) => [task.id, task]),
  );
  // Reuse only the timestamp of actual task activity. Journal writes such as
  // accounting and heartbeat records invalidate the cache without resetting the timer.
  const activity = new Map<string, { revision: string; at: number }>();
  const quiet = internal.tasks.filter((task) => {
    if (!monitored.has(task.id) || task.status !== 'running') return false;
    // Pi remains running while its desktop approval is open, including behind another card.
    const since = ctx.host.approvalWaitSince?.(endpoint, task.id);
    if (since !== undefined) {
      observed.set(task.id, {
        ...task,
        activeTurnId: task.id,
        waiting: { kind: 'approval', turnId: task.id, requestId: task.id, since },
      });
      return false;
    }
    if (Date.now() - (task.lastActivityAt ?? task.createdAt) < workQuietMs) return false;
    const cached = ctx.runActivity?.endpoint === endpoint && ctx.runActivity.tasks.get(task.id);
    if (
      !cached ||
      (cached.revision !== task.activityRevision && Date.now() - cached.at >= workQuietMs)
    )
      return true;
    activity.set(task.id, cached);
    observed.set(task.id, { ...task, lastActivityAt: cached.at });
    return false;
  });
  if (quiet.length) {
    const details = await ctx.host
      .readDetails(
        endpoint,
        quiet.map((task) => task.id),
      )
      .catch(() => []);
    for (const detail of details) {
      const task = observed.get(detail.taskId);
      if (!task) continue;
      const at = Math.max(
        task.lastActivityAt ?? task.createdAt,
        detail.lastActivityAt ?? 0,
        detail.steps.at(-1)?.at ?? 0,
      );
      observed.set(task.id, { ...task, lastActivityAt: at });
      if (task.activityRevision) activity.set(task.id, { revision: task.activityRevision, at });
    }
  }
  if (ctx.current().endpoint === endpoint) ctx.runActivity = { endpoint, tasks: activity };
  const checks = planRunChecks(data, runs, observed, unavailableTurns, bridge?.nativeRequests);
  // Portal can continue an internal run directly, without going through the Work route.
  const followups = internal.tasks
    .filter(
      (task) =>
        task.parentTaskId &&
        task.status !== 'unknown' &&
        !submitting.has(rootTaskId(task.id, runs)),
    )
    .sort((a, b) => b.createdAt - a.createdAt);
  const resumedParents = new Set(followups.map((task) => task.parentTaskId));
  const supersededBlocker = (row: WorkBlocker) =>
    !!row.taskId &&
    ((!row.itemId && resumedParents.has(row.taskId)) ||
      (row.checkSubmittedAt !== undefined &&
        finished.has(row.taskId + ':' + row.checkSubmittedAt)));
  const continuationRoots = followups.flatMap((task) => {
    const root = rootTaskId(task.id, runs);
    const owner = data.items.find((row) => row.runIds.includes(root));
    return owner && root !== task.id && owner.runRoots?.[task.id] !== root
      ? [{ ownerId: owner.id, taskId: task.id, root }]
      : [];
  });
  const continuations = data.items.flatMap((item) => {
    if (!['blocked', 'in_progress', 'review', 'delivery_failed'].includes(item.stage)) return [];
    const previous = item.activeRun?.taskId || item.runIds.at(-1);
    if (!previous?.startsWith('sub_')) return [];
    const next = followups.find(
      (task) => task.id !== previous && rootTaskId(task.id, runs, previous) === previous,
    );
    return next ? [{ item, previous, next }] : [];
  });
  await using archive = new DeliveryArchive();
  const outputs = results.filter(
    (result) => result.status === 'done' || result.status === 'timeout',
  );
  if (outputs.length) {
    const projects = await ctx.projects.list(endpoint);
    await Promise.all(
      outputs.map(async (result) => {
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
                  : recovery.nativeId && root === agentTaskId(recovery.executor, recovery.nativeId))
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
        if (result.executor === 'internal') {
          result.deliveryDirectory = item?.runDeliveryDirectories?.[result.taskId];
          if (!result.deliveryDirectory && result.taskId === root && session)
            result.deliveryDirectory = item?.launches?.find(
              (launch) => launch.recovery && session === `work-${launch.recovery.key}`,
            )?.recovery?.deliveryDirectory;
        }
        if (
          (!item && (!directory || !ctx.projects.ownsExecutionDirectory(endpoint, directory))) ||
          (item && isReviewRun(item, root))
        )
          return;
        if (result.needsInput || result.noOutput) return;
        if (result.status === 'timeout') {
          const { files, notice } = await archiveTimeoutFiles(
            ctx.projectDirectory,
            result.deliveryDirectory,
            archive,
          );
          result.summary = notice + '\n' + result.summary;
          if (result.pendingActivity) result.pendingActivity.fileNotice = notice;
          if (files.length) result.files = files;
          return;
        }
        Object.assign(result, await archiveWorkResult(ctx.projectDirectory, result, item, archive));
      }),
    );
  }
  if (
    results.length ||
    checks.size ||
    boundTurns.size ||
    finished.size ||
    availabilityChanges.length ||
    revisions.length ||
    callbackChanges.length ||
    continuations.length ||
    continuationRoots.length ||
    data.blockers?.some(supersededBlocker)
  ) {
    const applyResults = (current: typeof data) => {
      for (const item of current.items) checks.get(item.id)?.(item);
      // Once an original request has been matched, future polls address that exact turn.
      for (const pending of current.pending) {
        const turn = boundTurns.get(pending.taskId + ':' + pending.submittedAt);
        if (turn) pending.expectedTurn ??= turn;
      }
      for (const task of callbackChanges) {
        const result = current.results.find((row) => row.id === task.id);
        if (result) result.internalCallback = task.callback;
      }
      for (const { ownerId, taskId, root } of continuationRoots) {
        const owner = current.items.find((row) => row.id === ownerId);
        if (owner) (owner.runRoots ??= {})[taskId] = root;
      }
      // Portal appends parents before children. Keep the visibility of later
      // turns even after both the original root and its first child expire.
      for (const key of ['hiddenProjectSessionIds', 'removedItemRunIds'] as const) {
        if (!followups.length || !current[key]?.length) continue;
        const ids = new Set(current[key]);
        for (const { id, parentTaskId } of internal.tasks)
          if (parentTaskId && ids.has(parentTaskId)) ids.add(id);
        current[key] = [...ids];
      }
      for (const { old, update } of revisions) {
        const result = current.results.find(
          (row) => row.id === old.id && row.summary === old.summary,
        );
        if (!result) continue;
        const blocker = current.blockers?.find(
          (row) =>
            row.taskId === old.taskId &&
            !row.checkOnly &&
            row.reason === blockerReason(old.summary),
        );
        Object.assign(result, update);
        if (blocker) {
          blocker.reason = blockerReason(result.summary);
          blocker.sizeFailure = result.sizeFailure;
        }
      }
      for (const { pending, agent, unavailable, unknown } of availabilityChanges) {
        const saved = current.pending.find(
          (row) => row.taskId === pending.taskId && row.submittedAt === pending.submittedAt,
        );
        if (!saved) continue;
        saved.offlineNotified = unavailable;
        if (!unavailable) {
          current.blockers = current.blockers?.filter(
            (row) =>
              !row.checkOnly ||
              row.taskId !== saved.taskId ||
              (row.checkSubmittedAt !== undefined && row.checkSubmittedAt !== saved.submittedAt),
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
            checkSubmittedAt: saved.submittedAt,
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
        result.collectedAt = Date.now();
        const root = rootTaskId(result.taskId, runs);
        const owner = current.items.find((row) => row.runIds.includes(root));
        if (owner) {
          result.planVersion ??= owner.runPlans?.[result.taskId];
          if (result.executor === 'internal')
            result.goalRevision ??= owner.runGoals?.[result.taskId];
          recordWorkExecution(owner, result, nativeSubmissions.get(result.id));
        } else {
          // Persist a fast primary failure now. finishLaunch will apply its fallback
          // when the receipt binds it, without a transient standalone decision.
          const task = internalById.get(result.taskId);
          const awaitingFallback =
            result.executorFailure &&
            current.items.some(({ launches }) => {
              const launch = launches?.at(-1);
              if (
                !launch?.fallback ||
                (launch.status !== 'starting' && launch.status !== 'unconfirmed')
              )
                return false;
              if (task) return matchesPortalLaunch(launch, task);
              // Native sessions persist their first pending turn before finishLaunch.
              const recovery = launch.recovery;
              return (
                recovery?.nativeId &&
                agentTaskId(recovery.executor, recovery.nativeId) === result.taskId &&
                (recovery.sourceSceneId || launch.sceneId) === result.sceneId &&
                recovery.deliveryDirectory === result.deliveryDirectory
              );
            });
          if (awaitingFallback) result.deferCallback = true;
          else applyWorkOutcome(current, result);
        }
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
          applyWorkOutcome(current, outcome, item);
          continue;
        }
        if (item.stage !== 'in_progress') continue;
        const root = item.runIds.at(-1);
        const outcome = results
          .filter((result) =>
            active
              ? result.taskId === active.taskId &&
                (active.submittedAt === undefined ||
                  nativeSubmissions.get(result.id) === active.submittedAt)
              : rootTaskId(result.taskId, runs) === root,
          )
          .sort((a, b) => b.at - a.at)[0];
        if (outcome) applyWorkOutcome(current, outcome, item);
      }
    };
    await ctx.items.update(endpoint, applyResults, true, archive);
  }
}
