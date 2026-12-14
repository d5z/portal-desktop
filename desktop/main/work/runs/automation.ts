import { randomUUID } from 'node:crypto';
import { isActiveTaskStatus } from '../../../shared/subagent';
import { workDependencyIds, workFailureReason, workPendingDependency, workQueuedLaunch, workRunQuestions, type WorkItem, type WorkRule, type WorkWakeupTrigger } from '../../../shared/work/domain';
import { checkWorkDependencyCycle } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { queueBlocker, setWorkStage } from '../execution';
import { workSnapshot } from '../queries/snapshot';
import { openBlockers } from '../queries/tasks';
import { ExecutorUnavailable, startItem, recoverLaunch } from './dispatch';
import { awaitingResult, eligibleRule } from './lifecycle';
import type { WorkState } from '../runtime';

export async function saveAutomation(ctx: WorkState, endpoint: string, item: WorkItem, input: unknown, headers: Record<string, string>, overview: boolean) {
  const body = input as { scene_id?: unknown; handoff?: unknown; wakeup?: unknown; dependsOn?: unknown } | null;
  const sceneId = body?.scene_id;
  if (typeof sceneId !== 'string' || !ctx.host.sceneIds().includes(sceneId)) throw new AgentError('请选择当前客户端对话。', 400);
  if (!body || (!Object.hasOwn(body, 'handoff') && !Object.hasOwn(body, 'wakeup') && !Object.hasOwn(body, 'dependsOn')))
    throw new AgentError('请指定前置任务、审核或自动启动设置。', 400);
  const ids = body.dependsOn;
  if (ids !== undefined && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id)))
    throw new AgentError('前置任务请传任务 ID 列表。', 400);
  const snapshot = await workSnapshot(ctx);
  const validate = (raw: unknown, review = false) => {
    const rule = raw as { executor?: unknown; instruction?: unknown };
    const being = review && rule?.executor === 'being';
    if (being && !snapshot.portalWorkflowCallbacks) throw new AgentError('当前 Portal 版本不支持 Being 自动审核。', 503);
    if (!rule || typeof rule.executor !== 'string' || (!being && !snapshot.agents?.some(agent => agent.id === rule.executor)) ||
      typeof rule.instruction !== 'string' || !rule.instruction.trim() || rule.instruction.length > 1000)
      throw new AgentError('请选择执行器并填写本轮指令。', 400);
    return { id: randomUUID(), executor: rule.executor, instruction: rule.instruction.trim(), sceneId, status: 'armed' } satisfies WorkRule;
  };
  let handoff: WorkItem['handoff'];
  if (body.handoff != null) {
    const rule = validate(body.handoff, true);
    const { requireHumanAcceptance } = body.handoff as { requireHumanAcceptance?: unknown };
    if (requireHumanAcceptance !== undefined && typeof requireHumanAcceptance !== 'boolean')
      throw new AgentError('请选择是否保留人工验收。', 400);
    if (requireHumanAcceptance && rule.executor === 'being')
      throw new AgentError('人工验收前的复核请选择独立执行器。', 400);
    handoff = { ...rule, kind: 'review', ...(requireHumanAcceptance && { requireHumanAcceptance }) };
  }
  let wakeup: WorkItem['wakeup'];
  if (body.wakeup != null) {
    const trigger = body.wakeup as Partial<WorkWakeupTrigger> & { enabled?: boolean };
    if (trigger.enabled !== undefined && typeof trigger.enabled !== 'boolean') throw new AgentError('请选择是否启用自动启动。', 400);
    const rule = validate(body.wakeup);
    if (trigger.kind === 'at' && typeof trigger.at === 'number' && Number.isFinite(trigger.at) && trigger.at > Date.now()) {
      wakeup = { ...rule, kind: 'at', at: trigger.at };
    } else if (trigger.kind === 'children_done' || trigger.kind === 'dependencies') {
      wakeup = trigger.kind === 'dependencies' ? { ...rule, kind: 'dependencies' } : { ...rule, kind: 'children_done' };
    } else if (trigger.kind === 'task_done' && typeof trigger.itemId === 'string') {
      wakeup = { ...rule, kind: 'task_done', itemId: trigger.itemId };
    } else throw new AgentError('请选择未来时间、同项目的其他任务或全部子任务。', 400);
    if (trigger.enabled === false) wakeup.status = 'paused';
  }
  const saved = await ctx.items.update(endpoint, state => {
    const current = state.items.find(row => row.id === item.id)!;
    if (ctx.startingItems.has(endpoint + ':' + item.id)) throw new AgentError('任务正在启动，请稍后修改自动规则。', 409);
    if ((Object.hasOwn(body, 'handoff') && current.handoff?.status === 'starting') ||
      ((Object.hasOwn(body, 'wakeup') || ids) && current.wakeup?.status === 'starting'))
      throw new AgentError('请先核对自动派发回执，再修改规则。', 409);
    if ((handoff || wakeup) && current.projectId && !snapshot.projects.some(project => project.id === current.projectId))
      throw new AgentError('任务所属项目当前不可用，请检查项目关联。', 409);
    if (Object.hasOwn(body, 'handoff')) {
      if (current.workflow && !current.workflow.callback)
        throw new AgentError('编排中的审核规则将在本次回执后解锁。', 409);
      if (current.handoff?.runId && current.handoff.runId === current.activeRun?.taskId && awaitingResult(current, state))
        throw new AgentError('请等待本轮审核结束后再修改审核规则。', 409);
      current.handoff = handoff || undefined;
      current.projectHandoffDisabled = !handoff;
    }
    const queued = workQueuedLaunch(current);
    if (ids || Object.hasOwn(body, 'wakeup')) {
      if (ids && (queued && !queued.recovery.automatic ||
          ['starting', 'unconfirmed'].includes(current.launches?.at(-1)?.status || '')))
        throw new AgentError('任务正在派发或排队，请先核对回执。', 409);
      if (ids) {
        current.dependsOn = ids.length ? [...new Set<string>(ids)] : undefined;
        if (current.wakeup?.kind === 'task_done' && !Object.hasOwn(body, 'wakeup')) {
          const { itemId, ...rule } = current.wakeup;
          current.wakeup = ids.length ? { ...rule, kind: 'dependencies' } : undefined;
        }
      }
      if (Object.hasOwn(body, 'wakeup')) current.wakeup = wakeup;
      if (current.wakeup?.kind === 'task_done' && current.dependsOn?.length)
        throw new AgentError('已有独立前置任务，请在执行设置中调整前置关系。', 400);
      if (current.wakeup?.kind === 'dependencies' && !current.dependsOn?.length)
        throw new AgentError('请至少选择一个前置任务，或同时移除自动启动规则。', 400);
      if ((ids || wakeup) && workDependencyIds(current).some(id => !state.items.some(row => row.id === id && row.projectId === current.projectId)))
        throw new AgentError('请选择同项目中的前置任务。', 400);
      checkWorkDependencyCycle(current, state.items);
    }
    const trigger = queued?.recovery.automatic;
    if (trigger && current[trigger]?.id !== queued.id) current.launches?.pop();
    current.updatedAt = Date.now();
    return current;
  });
  return Response.json(overview ? { id: saved.id } : saved, { headers });
}

export async function dispatchRules(ctx: WorkState, endpoint: string) {
  let state = await ctx.items.read(endpoint);
  const recovering = state.items.filter(item => {
    const launch = item.launches?.at(-1);
    return launch?.recovery &&
      (launch.status === 'starting' || launch.status === 'unconfirmed') && !ctx.startingItems.has(endpoint + ':' + item.id);
  });
  if (recovering.length) {
    await Promise.allSettled(recovering.map(item => recoverLaunch(ctx, endpoint, item)));
    state = await ctx.items.read(endpoint);
  }
  const waiting = new Set(openBlockers(state).map(row => row.itemId));
  const queued = state.items.flatMap(item => {
    const launch = workQueuedLaunch(item);
    return launch ? [{ item, launch }] : [];
  }).sort((a, b) => a.launch.recovery.submittedAt - b.launch.recovery.submittedAt);
  const internal = queued.length && ctx.current().pid ? await ctx.host.readTasks() : undefined;
  let accepting = internal?.endpoint === endpoint && internal.subagentReady;
  let running = internal?.tasks.filter(task => isActiveTaskStatus(task.status)).length ?? 0;
  const ordered = queued.length ? [...queued.map(row => row.item), ...state.items.filter(item => !workQueuedLaunch(item))] : state.items;
  for (const item of ordered) {
    if (waiting.has(item.id) || ctx.startingItems.has(endpoint + ':' + item.id) ||
        workRunQuestions(item).length) continue;
    const queuedLaunch = workQueuedLaunch(item);
    if (queuedLaunch) {
      if (!accepting || running >= queuedLaunch.capacity) continue;
      const { id, recovery, sceneId, fallback, replaces } = queuedLaunch;
      if (recovery.automatic ? !eligibleRule(item, state.items, state.results, recovery.automatic)
        : workPendingDependency(item, state.items)) continue;
      if (!recovery.automatic) {
        await startItem(ctx, endpoint, item.id, sceneId, AbortSignal.timeout(30_000), {}, undefined, {
          queueKey: recovery.key, executor: recovery.executor, instruction: recovery.instruction,
          ...(item.dispatch?.id === id ? { dispatchId: id } : { requestId: id }),
          fallbackExecutor: fallback?.executor, replaces,
        }).catch(error => { if (!(error instanceof AgentError)) throw error; });
      }
    }
    for (const key of ['handoff', 'wakeup'] as const) {
      if (queuedLaunch && queuedLaunch.recovery.automatic !== key) continue;
      const rule = item[key];
      if (!rule || (key === 'handoff' && rule.executor === 'being') || (rule.status !== 'starting' && (rule.status !== 'armed' || !eligibleRule(item, state.items, state.results, key)))) continue;
      let failure = '上次启动时客户端退出，请核对运行记录后重新启用。';
      if (rule.status === 'armed') {
        if (!ctx.host.sceneIds().includes(rule.sceneId)) failure = '来源对话已不可用，请从当前对话重新启用。';
        else {
          try {
            const response = await startItem(ctx, endpoint, item.id, rule.sceneId, AbortSignal.timeout(30_000), {}, { key, rule }, queuedLaunch ? { queueKey: queuedLaunch.recovery.key } : undefined);
            if (response.ok) continue;
            failure = await workFailureReason(response);
          } catch (error) {
            if (error instanceof AgentError && error.status === 409 && !(error instanceof ExecutorUnavailable)) continue;
            failure = (error as Error).message;
          }
        }
      }
      const { items } = await ctx.items.read(endpoint);
      const launch = items.find(row => row.id === item.id)?.launches?.find(row => row.id === rule.id);
      if (launch?.status === 'starting' || launch?.status === 'unconfirmed') continue;
      if (rule.status === 'starting' && launch?.error) failure = launch.error;
      await ctx.items.update(endpoint, current => {
        const owner = current.items.find(row => row.id === item.id);
        const saved = owner?.[key];
        if (saved?.id === rule.id && (saved.status === 'armed' || saved.status === 'starting')) {
          saved.status = 'failed';
          saved.error = failure;
          if (owner) queueBlocker(current, { itemId: owner.id, title: owner.title, executor: saved.executor,
            rule: key, sceneId: saved.sceneId, reason: failure });
          if (owner?.workflow && !owner.workflow.callback && key === 'handoff') {
            owner.workflow.reviewError = failure;
            setWorkStage(owner, 'blocked');
          }
        }
      });
    }
    if (queuedLaunch) {
      // A rejected launch used no slot. A fresh capacity refusal supersedes our ledger snapshot.
      const saved = (await ctx.items.read(endpoint)).items.find(row => row.id === item.id);
      const launch = saved?.launches?.find(row => row.id === queuedLaunch.id);
      if (launch?.status === 'queued') {
        if (launch.recovery.key !== queuedLaunch.recovery.key) accepting = false;
      } else if (launch && launch.status !== 'failed') running++;
    }
  }
}
