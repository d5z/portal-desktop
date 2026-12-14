import { workDependencyIds, workQueuedLaunch } from '../../../shared/work/domain';
import { checkWorkDependencyCycle, linkWorkChatSource, linkWorkSplit, workItemFields, workPlanVersion, requireWorkGoals } from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { setWorkStage } from '../execution';
import { workSnapshot } from '../queries/snapshot';
import { workChildrenByParent } from '../queries/tasks';
import { latestItemResult } from '../queries/results';
import { awaitingResult, checkClose } from '../runs/lifecycle';
import type { WorkState } from '../runtime';

export async function saveTask(ctx: WorkState, request: Request, endpoint: string, id: string,
  headers: Record<string, string>, overview: boolean) {
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AgentError('请提交任务属性。', 400);
  if (['workdir', 'directory', 'cwd'].some(key => Object.hasOwn(input, key)))
    throw new AgentError('任务不支持单独指定工作目录。请在项目设置中选择已授权目录。', 400);
  const source = request.headers.has('X-Work-Scene') ? 'being' : 'user';
  const split = input.splitRef === undefined && input.quote === undefined ? undefined
    : { id: input.splitRef, sceneId: request.headers.get('X-Work-Scene'), quote: input.quote };
  const scene = request.headers.get('X-Work-Scene');
  const ref = input.sourceRef ?? input.splitRef;
  const chatSource = scene && typeof ref === 'string' ? await ctx.host.resolveChatSource?.(endpoint, scene, ref, request.signal) : undefined;
  const snapshot = input.projectId || input.executor || input.modelSelection ? await workSnapshot(ctx) : undefined;
  if (input.projectId && !snapshot?.projects.some(project => project.id === input.projectId))
    throw new AgentError('请选择可用的事项项目。', 400);
  if (input.executor && !snapshot?.agents?.some(agent => agent.id === input.executor)) throw new AgentError('请选择执行器。', 400);
  if (!id) {
    const fields = workItemFields({ description: '', projectId: '', executor: '', stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '', ...input }, snapshot?.agents);
    const item = await ctx.items.create(endpoint, fields, source, split, scene || undefined, chatSource, input.request_id, input.sourceRef);
    return Response.json(overview ? { id: item.id, planVersion: item.planHistory?.at(-1)?.version || 1 } : item, { status: 201, headers });
  }
  const updated = await ctx.items.update(endpoint, async current => {
    const item = current.items.find(row => row.id === id);
    if (!item) throw new AgentError('工作不存在。', 404);
    if ((input.expectedProjectId !== undefined && item.projectId !== input.expectedProjectId) ||
        (input.expectedParentId !== undefined && item.parentId !== input.expectedParentId) ||
        (input.expectedPriority !== undefined && item.priority !== input.expectedPriority) ||
        (input.expectedDueDate !== undefined && item.dueDate !== input.expectedDueDate))
      throw new AgentError('任务属性已变化，请重新查看后修改。', 409);
    if (input.addLabel !== undefined && (typeof input.addLabel !== 'string' || !input.addLabel.trim() ||
        input.addLabel.length > 40 || Object.hasOwn(input, 'labels')))
      throw new AgentError('请选择有效的标签，每次只添加一个。', 400);
    // A partial edit can keep a saved model even while its executor is offline.
    const fields = workItemFields({ ...item, modelSelection: undefined, ...input,
      ...(input.addLabel !== undefined && { labels: [...new Set([...item.labels, input.addLabel.trim()])] }) }, snapshot?.agents);
    if (Object.hasOwn(input, 'goalIds')) requireWorkGoals(current, fields.goalIds);
    if (current.removedProjects?.some(project => project.id === fields.projectId))
      throw new AgentError('项目已删除，请重新选择项目。', 409);
    if (input.expectedResultId !== undefined) {
      const latest = latestItemResult(current.results, id);
      if (!latest || latest.id !== input.expectedResultId || latest.status !== 'done')
        throw new AgentError('交付结果已变化，请查看最新结果再验收。', 409);
    }
    if (input.expectedStage !== undefined && item.stage !== input.expectedStage)
      throw new AgentError('任务状态已变化，请关闭编辑后重新查看。', 409);
    if (ctx.startingItems.has(endpoint + ':' + id)) throw new AgentError('工作正在启动，请稍后修改。', 409);
    if ((item.runIds.length || item.workspace) && fields.isolated !== undefined && !!item.isolated !== fields.isolated)
      throw new AgentError('已经开始执行的任务不能更换工作区。', 409);
    const assigningProject = !item.projectId && !!fields.projectId;
    if (workQueuedLaunch(item) && (fields.projectId !== item.projectId || fields.executor !== item.executor))
      throw new AgentError('任务尚在排队，暂时无法更改项目或执行器。', 409);
    if (!assigningProject && fields.projectId !== item.projectId) {
      if (item.dependsOn?.length || current.items.some(row => workDependencyIds(row).includes(id)))
        throw new AgentError('请先调整前置任务，再更改项目。', 409);
      if (item.workspace || item.runIds.length) throw new AgentError('已有运行记录的工作不能更改项目目录。', 409);
      if (item.handoff?.status === 'armed' || item.wakeup?.status === 'armed' || item.wakeup?.status === 'paused')
        throw new AgentError('请先移除待触发的自动规则，再更改项目目录。', 409);
      if (current.items.some(row => row.parentId === id)) throw new AgentError('请先移除或移动子任务。', 409);
    }
    if (fields.parentId) {
      let ancestor: (typeof current.items)[number] | undefined = current.items.find(row => row.id === fields.parentId && row.projectId === fields.projectId);
      if (!ancestor) throw new AgentError('请选择同项目中的父任务。', 400);
      while (ancestor) {
        if (ancestor.id === id) throw new AgentError('父任务不能指向自己或自己的子任务。', 409);
        const parentId: string = ancestor.parentId;
        ancestor = current.items.find(row => row.id === parentId);
      }
    }
    if (item.executor !== fields.executor) delete item.modelSelection;
    const version = item.planHistory?.at(-1)?.version || 1;
    if (input.expectedVersion !== undefined && input.expectedVersion !== version)
      throw new AgentError('任务要求已更新，请重新打开任务再编辑。', 409);
    const at = Date.now();
    const excerpt = linkWorkSplit(current, split, item.id);
    if (excerpt) fields.confirmedExcerpt = excerpt;
    linkWorkChatSource(item, chatSource);
    const before = workPlanVersion(item, version, at, source);
    const after = workPlanVersion({ ...item, ...fields }, version, at, source);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      (item.planHistory ??= [workPlanVersion(item, 1, item.createdAt, 'user')]).push({ ...after, version: version + 1 });
      if (item.stage === 'done' && fields.stage === 'done' && (item.acceptedResultId || item.acceptedDeliveryVersion)) fields.stage = 'review';
    }
    await checkClose(ctx, endpoint, [item], fields.stage, current);
    if (assigningProject) {
      const family = new Map([[item.id, item]]);
      const children = workChildrenByParent(current.items);
      for (const member of family.values()) {
        if (member.workspace) throw new AgentError('任务已有独立工作树，请先处理原工作区。', 409);
        if (ctx.startingItems.has(endpoint + ':' + member.id) || awaitingResult(member, current) ||
            ['queued', 'starting', 'unconfirmed'].includes(member.launches?.at(-1)?.status || '') ||
            (member.dispatch && !member.dispatch.error && member.dispatch.expiresAt > at))
          throw new AgentError('请等待任务派发和执行回执后再分配项目。', 409);
        for (const child of children.get(member.id) || []) family.set(child.id, child);
      }
      if (current.items.some(row => workDependencyIds(row).some(id => family.has(row.id) !== family.has(id))))
        throw new AgentError('分配会使前置任务与依赖任务分属不同项目，请先调整前置任务。', 409);
      for (const member of family.values()) {
        member.projectId = fields.projectId;
        member.updatedAt = at;
        delete member.dispatch;
      }
    }
    if (item.stage !== fields.stage || item.projectId !== fields.projectId) delete item.dispatch;
    setWorkStage(item, fields.stage);
    const parentChanged = item.parentId !== fields.parentId;
    Object.assign(item, fields);
    if (parentChanged) checkWorkDependencyCycle(item, current.items);
    return item;
  });
  return Response.json(overview ? { id: updated.id, planVersion: updated.planHistory?.at(-1)?.version || 1 } : updated, { headers });
}
