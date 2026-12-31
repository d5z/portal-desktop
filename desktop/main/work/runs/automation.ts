import { t } from '../../locales/work';
import { randomUUID } from 'node:crypto';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import {
  workDependencyIds,
  workFailureReason,
  workDependencyWait,
  workQueuedLaunch,
  workRunQuestions,
  type WorkItem,
  type WorkRule,
  type WorkWakeupTrigger,
} from '../../../shared/work/domain';
import type { WorkData } from '../items';
import type { WorkSnapshot } from '../../../shared/work/types';
import { AgentError } from '../../agent-bridge/protocol';
import { queueBlocker, setWorkStage } from '../execution';
import { awaitingResult, openBlockers } from '../queries/tasks';
import { ExecutorUnavailable, startItem, recoverLaunch } from './dispatch';
import { eligibleRule } from './lifecycle';
import type { WorkState } from '../runtime';

export function applyAutomation(
  ctx: WorkState,
  endpoint: string,
  current: WorkItem,
  input: unknown,
  snapshot: WorkSnapshot,
  state: WorkData,
  plan = false,
) {
  const body = input as {
    scene_id?: unknown;
    handoff?: unknown;
    wakeup?: unknown;
    dependsOn?: unknown;
  } | null;
  const sceneId = body?.scene_id;
  if (!body || typeof sceneId !== 'string' || (!plan && !sceneId.trim()))
    throw new AgentError(t('automationNotSaved'), 400);
  const changesHandoff = Object.hasOwn(body, 'handoff');
  const changesWakeup = Object.hasOwn(body, 'wakeup');
  if (!changesHandoff && !changesWakeup && !Object.hasOwn(body, 'dependsOn'))
    throw new AgentError(t('automationRequired'), 400);
  // Changing prerequisites can release a waiting rule or rewrite a legacy task_done trigger.
  const needsLocalScene = plan
    ? sceneId || body.wakeup || body.handoff
    : changesHandoff || changesWakeup || current.handoff || current.wakeup;
  if (needsLocalScene && !ctx.host.sceneIds().includes(sceneId))
    throw new AgentError(t('automationNotSaved'), 400);
  const ids = body.dependsOn;
  if (
    ids !== undefined &&
    (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && id))
  )
    throw new AgentError(t('prerequisiteListRequired'), 400);
  const validate = (raw: unknown, review = false) => {
    const rule = raw as { executor?: unknown; instruction?: unknown };
    const being = review && rule?.executor === 'being';
    if (being && !snapshot.portalWorkflowCallbacks)
      throw new AgentError(t('beingReviewUnsupported'), 503);
    if (
      !rule ||
      typeof rule.executor !== 'string' ||
      (!being && !snapshot.agents?.some((agent) => agent.id === rule.executor)) ||
      typeof rule.instruction !== 'string' ||
      !rule.instruction.trim() ||
      rule.instruction.length > 1000
    )
      throw new AgentError(t('executorInstructionsRequired'), 400);
    return {
      id: randomUUID(),
      executor: rule.executor,
      instruction: rule.instruction.trim(),
      sceneId,
      status: 'armed',
    } satisfies WorkRule;
  };
  let handoff: WorkItem['handoff'];
  if (body.handoff != null) {
    const rule = validate(body.handoff, true);
    const { requireHumanAcceptance } = body.handoff as { requireHumanAcceptance?: unknown };
    if (requireHumanAcceptance !== undefined && typeof requireHumanAcceptance !== 'boolean')
      throw new AgentError(t('manualAcceptanceChoice'), 400);
    if (requireHumanAcceptance && rule.executor === 'being')
      throw new AgentError(t('independentReviewer'), 400);
    handoff = {
      ...rule,
      kind: 'review',
      ...(requireHumanAcceptance && { requireHumanAcceptance }),
    };
  }
  let wakeup: WorkItem['wakeup'];
  if (body.wakeup != null) {
    const trigger = body.wakeup as Partial<WorkWakeupTrigger | { kind: 'ready' }> & {
      enabled?: boolean;
    };
    if (trigger.enabled !== undefined && typeof trigger.enabled !== 'boolean')
      throw new AgentError(t('automaticStartChoice'), 400);
    const rule = validate(body.wakeup);
    if (trigger.kind === 'ready') {
      // A ready step uses the existing scheduler and still waits for all prerequisites.
      wakeup = { ...rule, kind: 'at', at: Date.now() };
    } else if (
      trigger.kind === 'at' &&
      typeof trigger.at === 'number' &&
      Number.isFinite(trigger.at) &&
      trigger.at > Date.now()
    ) {
      wakeup = { ...rule, kind: 'at', at: trigger.at };
    } else if (trigger.kind === 'children_done' || trigger.kind === 'dependencies') {
      wakeup =
        trigger.kind === 'dependencies'
          ? { ...rule, kind: 'dependencies' }
          : { ...rule, kind: 'children_done' };
    } else if (trigger.kind === 'task_done' && typeof trigger.itemId === 'string') {
      wakeup = { ...rule, kind: 'task_done', itemId: trigger.itemId };
    } else throw new AgentError(t('invalidTrigger'), 400);
    if (trigger.enabled === false) wakeup.status = 'paused';
  }
  if (ctx.startingItems.has(endpoint + ':' + current.id))
    throw new AgentError(t('startingAutomation'), 409);
  if (
    (changesHandoff && current.handoff?.status === 'starting') ||
    ((changesWakeup || ids) && current.wakeup?.status === 'starting')
  )
    throw new AgentError(t('checkAutomaticDispatch'), 409);
  if (
    (handoff || wakeup) &&
    current.projectId &&
    !snapshot.projects.some((project) => project.id === current.projectId)
  )
    throw new AgentError(t('taskProjectUnavailable'), 409);
  if (changesHandoff) {
    if (current.workflow && !current.workflow.callback)
      throw new AgentError(t('reviewRuleLocked'), 409);
    if (
      current.handoff?.runId &&
      current.handoff.runId === current.activeRun?.taskId &&
      awaitingResult(current, state)
    )
      throw new AgentError(t('waitForReview'), 409);
    // A rejected workflow review left the item blocked. Only an explicit rule
    // save can resume it. Keep the original workflow receipt intact.
    const last = current.launches?.at(-1);
    if (
      !plan &&
      handoff &&
      current.stage === 'blocked' &&
      current.workflow?.reviewError &&
      current.handoff?.status === 'failed' &&
      last?.id === current.handoff.id &&
      last.sizeFailure === 'submission'
    )
      setWorkStage(current, 'review');
    current.handoff = handoff || undefined;
    current.projectHandoffDisabled = !handoff;
  }
  const queued = workQueuedLaunch(current);
  if (ids || changesWakeup) {
    if (
      ids &&
      ((queued && !queued.recovery.automatic) ||
        ['starting', 'unconfirmed'].includes(current.launches?.at(-1)?.status || ''))
    )
      throw new AgentError(t('dispatchPending'), 409);
    if (ids) {
      current.dependsOn = ids.length ? [...new Set<string>(ids)] : undefined;
      if (current.wakeup?.kind === 'task_done' && !changesWakeup) {
        const { itemId, ...rule } = current.wakeup;
        current.wakeup = ids.length ? { ...rule, kind: 'dependencies' } : undefined;
      }
    }
    if (changesWakeup) current.wakeup = wakeup;
    if (current.wakeup?.kind === 'task_done' && current.dependsOn?.length)
      throw new AgentError(t('existingPrerequisite'), 400);
    if (current.wakeup?.kind === 'dependencies' && !current.dependsOn?.length)
      throw new AgentError(t('missingPrerequisite'), 400);
    if (
      (ids || wakeup) &&
      workDependencyIds(current).some(
        (id) => !state.items.some((row) => row.id === id && row.projectId === current.projectId),
      )
    )
      throw new AgentError(t('prerequisiteProjectMismatch'), 400);
  }
  const trigger = queued?.recovery.automatic;
  if (trigger && current[trigger]?.id !== queued.id) current.launches?.pop();
  current.updatedAt = Math.max(Date.now(), current.updatedAt + 1);
}

export async function dispatchRules(ctx: WorkState, endpoint: string) {
  let state = await ctx.items.read(endpoint);
  const recovering = state.items.filter((item) => {
    const launch = item.launches?.at(-1);
    return (
      launch?.recovery &&
      (launch.status === 'starting' || launch.status === 'unconfirmed') &&
      !ctx.startingItems.has(endpoint + ':' + item.id)
    );
  });
  if (recovering.length) {
    await Promise.allSettled(recovering.map((item) => recoverLaunch(ctx, endpoint, item)));
    state = await ctx.items.read(endpoint);
  }
  const waiting = new Set(openBlockers(state).map((row) => row.itemId));
  const queued = state.items
    .flatMap((item) => {
      const launch = workQueuedLaunch(item);
      return launch ? [{ item, launch }] : [];
    })
    .sort((a, b) => a.launch.recovery.submittedAt - b.launch.recovery.submittedAt);
  const internal = queued.length && ctx.current().pid ? await ctx.host.readTasks() : undefined;
  let accepting = internal?.endpoint === endpoint && internal.subagentReady;
  let running = internal?.tasks.filter((task) => isActiveTaskStatus(task.status)).length ?? 0;
  const ordered = queued.length
    ? [...queued.map((row) => row.item), ...state.items.filter((item) => !workQueuedLaunch(item))]
    : state.items;
  for (const item of ordered) {
    if (
      waiting.has(item.id) ||
      ctx.startingItems.has(endpoint + ':' + item.id) ||
      workRunQuestions(item).length
    )
      continue;
    const queuedLaunch = workQueuedLaunch(item);
    if (queuedLaunch) {
      if (!accepting || running >= queuedLaunch.capacity) continue;
      const { id, recovery, sceneId, fallback, replaces } = queuedLaunch;
      if (
        recovery.automatic
          ? !eligibleRule(item, state.items, state.results, recovery.automatic)
          : workDependencyWait(item, state.items)
      )
        continue;
      if (!recovery.automatic) {
        await startItem(
          ctx,
          endpoint,
          item.id,
          sceneId,
          AbortSignal.timeout(30_000),
          {},
          undefined,
          {
            queueKey: recovery.key,
            executor: recovery.executor,
            instruction: recovery.instruction,
            ...(item.dispatch?.id === id ? { dispatchId: id } : { requestId: id }),
            fallbackExecutor: fallback?.executor,
            replaces,
          },
        ).catch((error) => {
          if (!(error instanceof AgentError)) throw error;
        });
      }
    }
    for (const key of ['handoff', 'wakeup'] as const) {
      if (queuedLaunch && queuedLaunch.recovery.automatic !== key) continue;
      const rule = item[key];
      if (
        !rule ||
        (key === 'handoff' && rule.executor === 'being') ||
        (rule.status !== 'starting' &&
          (rule.status !== 'armed' || !eligibleRule(item, state.items, state.results, key)))
      )
        continue;
      let failure = t('interruptedLaunch');
      if (rule.status === 'armed') {
        if (!ctx.host.sceneIds().includes(rule.sceneId)) failure = t('reenableInCurrentChat');
        else {
          try {
            const response = await startItem(
              ctx,
              endpoint,
              item.id,
              rule.sceneId,
              AbortSignal.timeout(30_000),
              {},
              { key, rule },
              queuedLaunch ? { queueKey: queuedLaunch.recovery.key } : undefined,
            );
            if (response.ok) continue;
            failure = await workFailureReason(response);
          } catch (error) {
            if (
              error instanceof AgentError &&
              error.status === 409 &&
              !(error instanceof ExecutorUnavailable)
            )
              continue;
            failure = (error as Error).message;
          }
        }
      }
      const { items } = await ctx.items.read(endpoint);
      const launch = items
        .find((row) => row.id === item.id)
        ?.launches?.find((row) => row.id === rule.id);
      if (launch?.status === 'starting' || launch?.status === 'unconfirmed') continue;
      if (rule.status === 'starting' && launch?.error) failure = launch.error;
      await ctx.items.update(endpoint, (current) => {
        const owner = current.items.find((row) => row.id === item.id);
        const saved = owner?.[key];
        if (saved?.id === rule.id && (saved.status === 'armed' || saved.status === 'starting')) {
          saved.status = 'failed';
          saved.error = failure;
          if (owner)
            queueBlocker(current, {
              itemId: owner.id,
              title: owner.title,
              executor: saved.executor,
              rule: key,
              sceneId: saved.sceneId,
              reason: failure,
              sizeFailure: launch?.sizeFailure,
            });
          if (owner?.workflow && !owner.workflow.callback && key === 'handoff') {
            owner.workflow.reviewError = failure;
            setWorkStage(owner, 'blocked');
          }
        }
      });
    }
    if (queuedLaunch) {
      // A rejected launch used no slot. A fresh capacity refusal supersedes our ledger snapshot.
      const saved = (await ctx.items.read(endpoint)).items.find((row) => row.id === item.id);
      const launch = saved?.launches?.find((row) => row.id === queuedLaunch.id);
      if (launch?.status === 'queued') {
        if (launch.recovery.key !== queuedLaunch.recovery.key) accepting = false;
      } else if (launch && launch.status !== 'failed') running++;
    }
  }
}
