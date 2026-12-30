import { t } from '../../locales/work';
import { workDependencyIds, workQueuedLaunch } from '../../../shared/work/domain';
import { workChildrenByParent } from '../../../shared/work/plan';
import {
  checkWorkDependencyCycle,
  linkWorkChatSource,
  linkWorkSplit,
  workItemFields,
  recordPlanChange,
  requireWorkGoals,
} from '../items';
import { AgentError } from '../../agent-bridge/protocol';
import { requireWorkModel, workModelFields } from '../model-selection';
import { setWorkStage } from '../execution';
import { hasWorkProject } from '../queries/snapshot';
import { awaitingResult } from '../queries/tasks';
import { latestItemResult } from '../queries/results';
import { checkClose } from '../runs/lifecycle';
import type { WorkState } from '../runtime';

export async function saveTask(
  ctx: WorkState,
  request: Request,
  endpoint: string,
  id: string,
  headers: Record<string, string>,
  overview: boolean,
) {
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new AgentError(t('provideTaskProperties'), 400);
  if (!id && input.stage === 'delivery_failed') throw new AgentError(t('invalidTaskFields'), 400);
  if (
    ['workdir', 'directory', 'cwd', 'deliveryDirectory', 'runDeliveryDirectories'].some((key) =>
      Object.hasOwn(input, key),
    )
  )
    throw new AgentError(t('taskFolderOverride'), 400);
  const source = request.headers.has('X-Work-Scene') ? 'being' : 'user';
  const split =
    input.splitRef === undefined && input.quote === undefined
      ? undefined
      : { id: input.splitRef, sceneId: request.headers.get('X-Work-Scene'), quote: input.quote };
  const scene = request.headers.get('X-Work-Scene');
  const ref = input.sourceRef ?? input.splitRef;
  const executor =
    input.executor ??
    (id && input.modelSelection
      ? (await ctx.items.read(endpoint)).items.find((item) => item.id === id)?.executor
      : '');
  const model = workModelFields(input.modelSelection, executor);
  const beforeCommit = () => ctx.checkRequest(endpoint, request.signal);
  const prepare = async () => {
    beforeCommit();
    const adapter =
      executor && executor !== 'internal' ? ctx.host.bridge?.adapter(executor) : undefined;
    if (executor && executor !== 'internal' && !adapter)
      throw new AgentError(t('chooseAnExecutor'), 400);
    if (model) await requireWorkModel(ctx, endpoint, model, executor, await adapter?.status());
    if (input.projectId && !(await hasWorkProject(ctx, endpoint, input.projectId)))
      throw new AgentError(t('projectRequired'), 400);
    if (scene && (ref === undefined || typeof ref === 'string'))
      return ctx.host.resolveChatSource?.(endpoint, scene, ref, request.signal);
  };
  if (!id) {
    const fields = workItemFields(
      {
        description: '',
        projectId: '',
        executor: '',
        stage: 'todo',
        priority: 'none',
        labels: [],
        dueDate: '',
        parentId: '',
        ...input,
      },
      model,
    );
    const item = await ctx.items.create(
      endpoint,
      fields,
      source,
      split,
      scene || undefined,
      { signal: request.signal, prepare, beforeCommit },
      input.request_id,
      input.sourceRef,
    );
    if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
    return Response.json(
      overview ? { id: item.id, planVersion: item.planHistory?.at(-1)?.version || 1 } : item,
      { status: 201, headers },
    );
  }
  const chatSource = await prepare();
  const updated = await ctx.updateRequest(endpoint, request, async (current) => {
    const item = current.items.find((row) => row.id === id);
    if (!item) throw new AgentError(t('workItemNotFound'), 404);
    if (
      (model && input.executor === undefined && item.executor !== executor) ||
      (input.expectedProjectId !== undefined && item.projectId !== input.expectedProjectId) ||
      (input.expectedParentId !== undefined && item.parentId !== input.expectedParentId) ||
      (input.expectedPriority !== undefined && item.priority !== input.expectedPriority) ||
      (input.expectedDueDate !== undefined && item.dueDate !== input.expectedDueDate)
    )
      throw new AgentError(t('taskPropertiesChanged'), 409);
    if (
      input.addLabel !== undefined &&
      (typeof input.addLabel !== 'string' ||
        !input.addLabel.trim() ||
        input.addLabel.length > 40 ||
        Object.hasOwn(input, 'labels'))
    )
      throw new AgentError(t('invalidLabel'), 400);
    // A partial edit can keep a saved model even while its executor is offline.
    const fields = workItemFields(
      {
        ...item,
        ...input,
        ...(input.addLabel !== undefined && {
          labels: [...new Set([...item.labels, input.addLabel.trim()])],
        }),
      },
      model,
    );
    if (Object.hasOwn(input, 'goalIds')) requireWorkGoals(current, fields.goalIds);
    if (current.removedProjects?.some((project) => project.id === fields.projectId))
      throw new AgentError(t('projectDeleted'), 409);
    if (input.expectedResultId !== undefined) {
      const latest = latestItemResult(current.results, id);
      if (!latest || latest.id !== input.expectedResultId || latest.status !== 'done')
        throw new AgentError(t('deliveryChanged'), 409);
    }
    if (input.expectedStage !== undefined && item.stage !== input.expectedStage)
      throw new AgentError(t('taskStatusChanged'), 409);
    if (ctx.startingItems.has(endpoint + ':' + id)) throw new AgentError(t('startingEdit'), 409);
    if (
      (item.runIds.length || item.workspace) &&
      (!!item.isolated !== !!fields.isolated ||
        !!item.useWorkDirectory !== !!fields.useWorkDirectory)
    )
      throw new AgentError(t('workspaceLocked'), 409);
    const assigningProject = !item.projectId && !!fields.projectId;
    if (
      workQueuedLaunch(item) &&
      (fields.projectId !== item.projectId || fields.executor !== item.executor)
    )
      throw new AgentError(t('queuedEdit'), 409);
    if (!assigningProject && fields.projectId !== item.projectId) {
      if (
        item.dependsOn?.length ||
        current.items.some((row) => workDependencyIds(row).includes(id))
      )
        throw new AgentError(t('changePrerequisitesFirst'), 409);
      if (item.workspace || item.runIds.length) throw new AgentError(t('folderLockedByRuns'), 409);
      if (
        item.handoff?.status === 'armed' ||
        item.wakeup?.status === 'armed' ||
        item.wakeup?.status === 'paused'
      )
        throw new AgentError(t('folderLockedByRules'), 409);
      if (current.items.some((row) => row.parentId === id))
        throw new AgentError(t('removeOrMoveSubtasksFirst'), 409);
    }
    if (fields.parentId) {
      let ancestor: (typeof current.items)[number] | undefined = current.items.find(
        (row) => row.id === fields.parentId && row.projectId === fields.projectId,
      );
      if (!ancestor) throw new AgentError(t('parentProjectMismatch'), 400);
      while (ancestor) {
        if (ancestor.id === id) throw new AgentError(t('invalidParent'), 409);
        const parentId: string = ancestor.parentId;
        ancestor = current.items.find((row) => row.id === parentId);
      }
    }
    if (item.executor !== fields.executor) delete item.modelSelection;
    const version = item.planHistory?.at(-1)?.version || 1;
    if (input.expectedVersion !== undefined && input.expectedVersion !== version)
      throw new AgentError(t('taskRequirementsChanged'), 409);
    const at = Date.now();
    const excerpt = linkWorkSplit(current, split, item.id);
    if (excerpt) fields.confirmedExcerpt = excerpt;
    linkWorkChatSource(item, chatSource);
    if (recordPlanChange(item, fields, at, source)) {
      if (
        item.stage === 'done' &&
        fields.stage === 'done' &&
        (item.acceptedResultId || item.acceptedDeliveryVersion)
      )
        fields.stage = 'review';
    }
    await checkClose(ctx, endpoint, [item], fields.stage, current);
    if (assigningProject) {
      const family = new Map([[item.id, item]]);
      const children = workChildrenByParent(current.items);
      for (const member of family.values()) {
        if (member.workspace) throw new AgentError(t('worktreeExists'), 409);
        if (
          ctx.startingItems.has(endpoint + ':' + member.id) ||
          awaitingResult(member, current) ||
          ['queued', 'starting', 'unconfirmed'].includes(member.launches?.at(-1)?.status || '') ||
          (member.dispatch && !member.dispatch.error && member.dispatch.expiresAt > at)
        )
          throw new AgentError(t('assignAfterReceipts'), 409);
        for (const child of children.get(member.id) || []) family.set(child.id, child);
      }
      if (
        current.items.some((row) =>
          workDependencyIds(row).some((id) => family.has(row.id) !== family.has(id)),
        )
      )
        throw new AgentError(t('dependencyProjectConflict'), 409);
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
  return Response.json(
    overview ? { id: updated.id, planVersion: updated.planHistory?.at(-1)?.version || 1 } : updated,
    { headers },
  );
}
