import { t } from '../../locales/work';
import { t as workText } from '../../../shared/locales/work';
import {
  workDependencyIds,
  workGoalTasks,
  workPrerequisites,
  type WorkGoal,
  type WorkItem,
} from '../../../shared/work/domain';
import { workItemId } from '../../../shared/work/location';
import type { WorkModelGroup } from '../../../shared/work/types';
import {
  editableStep,
  taskPlanMembers,
  workChildrenByParent,
  type PlanChange,
} from '../../../shared/work/plan';
import { AgentError } from '../../agent-bridge/protocol';
import { setWorkStage } from '../execution';
import {
  checkWorkDependencyCycle,
  saveWorkGoal,
  newWorkItem,
  workItemFields,
  recordPlanChange,
  type WorkData,
} from '../items';
import { requireWorkModel, subagentModels, workModelFields } from '../model-selection';
import { workSnapshot } from '../queries/snapshot';
import { applyAutomation } from '../runs/automation';
import type { WorkState } from '../runtime';

export async function savePlan(
  ctx: WorkState,
  request: Request,
  endpoint: string,
  headers: Record<string, string>,
) {
  const body: PlanChange = await request.json().catch(() => null);
  if (
    !body ||
    typeof body.projectId !== 'string' ||
    typeof body.targetId !== 'string' ||
    typeof body.scene_id !== 'string' ||
    !Array.isArray(body.steps) ||
    !body.steps.length
  )
    throw new AgentError(t('invalidTaskFields'), 400);
  const { steps, projectId, targetId, scene_id } = body;
  const taskPlan = workItemId.test(targetId);
  const snapshot = await workSnapshot(ctx);
  const project = snapshot.projects.find((row) => row.id === projectId);
  if (projectId && !project) throw new AgentError(t('projectRequired'), 400);
  const ids = new Set<string>();
  let models: WorkModelGroup[] | undefined;
  for (const step of steps) {
    if (
      !step ||
      typeof step.id !== 'string' ||
      !workItemId.test(step.id) ||
      ids.has(step.id) ||
      (step.parentId !== undefined && typeof step.parentId !== 'string') ||
      (step.cancel !== undefined && typeof step.cancel !== 'boolean')
    )
      throw new AgentError(t('invalidTaskFields'), 400);
    ids.add(step.id);
    if (step.cancel) continue;
    if (
      (step.wakeup != null && typeof step.wakeup.enabled !== 'boolean') ||
      typeof step.executor !== 'string' ||
      typeof step.role !== 'string' ||
      step.role.length > 200 ||
      !Array.isArray(step.dependsOn) ||
      typeof step.specification !== 'string' ||
      !Array.isArray(step.acceptanceCriteria)
    )
      throw new AgentError(t('invalidTaskFields'), 400);
    const agent = snapshot.agents?.find((row) => row.id === step.executor);
    if ((step.executor && !agent) || (step.wakeup && step.wakeup.executor !== step.executor))
      throw new AgentError(t('chooseAnExecutor'), 400);
    step.modelSelection = workModelFields(step.modelSelection, step.executor);
    if (step.modelSelection) {
      if (step.executor === 'internal') models ??= await subagentModels(ctx, endpoint, 'validate');
      await requireWorkModel(ctx, endpoint, step.modelSelection, step.executor, agent, models);
    }
  }
  const applyPlan = (state: WorkData, projects = snapshot.projects) => {
    if (snapshot.endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
    if (scene_id && !ctx.host.sceneIds().includes(scene_id))
      throw new AgentError(t('currentConversationRequired'), 400);
    if (state.removedProjects?.some((row) => row.id === projectId))
      throw new AgentError(t('planChanged'), 409);
    const byId = new Map(state.items.map((item) => [item.id, item]));
    let goal: WorkGoal | undefined;
    if (taskPlan) {
      const root = byId.get(targetId);
      if (
        !root ||
        body.goal !== undefined ||
        root.projectId !== projectId ||
        root.updatedAt !== body.expectedUpdatedAt ||
        root.stage === 'done' ||
        root.stage === 'cancelled'
      )
        throw new AgentError(t('planChanged'), 409);
    } else {
      goal = state.goals?.find((row) => row.id === targetId);
      if (targetId && goal?.status !== 'active') throw new AgentError(t('planChanged'), 409);
      if (body.goal !== undefined) goal = saveWorkGoal(state, targetId, body.goal);
      if (goal?.status !== 'active') throw new AgentError(t('planChanged'), 409);
    }
    const members = new Set(
      goal ? workGoalTasks(state.items, goal.id, projects) : taskPlanMembers(state.items, targetId),
    );
    const added: WorkItem[] = [];
    const changed = new Map<string, WorkItem>();
    for (const step of steps) {
      const { id, title, description, role, specification, acceptanceCriteria, executor } = step;
      const current = byId.get(id);
      if (
        current
          ? !members.has(current) ||
            current.projectId !== projectId ||
            current.updatedAt !== step.expectedUpdatedAt ||
            (step.parentId !== undefined && current.parentId !== step.parentId) ||
            (step.cancel && id === targetId) ||
            !editableStep(current) ||
            ctx.startingItems.has(endpoint + ':' + id)
          : step.expectedUpdatedAt !== undefined || step.cancel
      )
        throw new AgentError(t('planChanged'), 409);
      if (step.cancel && current) {
        setWorkStage(current, 'cancelled');
        delete current.wakeup;
        delete current.handoff;
        continue;
      }
      // A task can use a different executor for automatic launches. Keep its manual assignment
      // and model when only the launch rule or dependencies change.
      const assigned = current?.wakeup?.executor === executor ? current.executor : executor;
      if (step.modelSelection && assigned !== executor)
        throw new AgentError(t('invalidExecutorModel'), 400);
      if (step.isolated && !current?.isolated && !project?.directory)
        throw new AgentError(t('separateWorktreeFolder'), 400);
      const fields = workItemFields(
        {
          ...(current ?? {
            projectId,
            parentId: step.parentId ?? (goal ? '' : targetId),
            goalIds: goal ? [goal.id] : [],
            stage: 'todo',
            priority: 'none',
            labels: [],
            dueDate: '',
          }),
          title,
          description,
          specification,
          acceptanceCriteria,
          executor: assigned,
          ...(step.isolated !== undefined && { isolated: step.isolated }),
          ...(step.useWorkDirectory !== undefined && { useWorkDirectory: step.useWorkDirectory }),
        },
        step.modelSelection !== undefined && assigned === executor
          ? step.modelSelection
          : current?.executor === assigned
            ? current.modelSelection
            : null,
      );
      fields.role = role.trim();
      if (!current) {
        const item = newWorkItem(id, fields, Date.now(), 'user', scene_id);
        state.items.push(item);
        byId.set(id, item);
        added.push(item);
        if (goal && !item.parentId) members.add(item);
        changed.set(id, item);
      } else {
        recordPlanChange(current, fields, Date.now(), 'user');
        if (current.wakeup && current.wakeup.executor !== executor && step.wakeup === undefined)
          throw new AgentError(t('chooseAnExecutor'), 400);
        Object.assign(current, fields);
        changed.set(id, current);
      }
    }
    // Follow only new parent links, from known members. A disconnected branch or a parent
    // cycle cannot be reached, even when children were submitted before their parents.
    const children = workChildrenByParent(added);
    for (const parent of members) {
      if (parent.projectId !== projectId || parent.stage === 'done' || parent.stage === 'cancelled')
        continue;
      for (const child of children.get(parent.id) ?? []) members.add(child);
    }
    if (added.some((item) => !members.has(item))) throw new AgentError(t('invalidPlanParent'), 409);
    // Validate links only against the final graph. A reversed edge can briefly form a cycle.
    for (const step of steps) {
      const item = changed.get(step.id);
      if (!item) continue;
      const { dependsOn, wakeup, handoff } = step;
      applyAutomation(
        ctx,
        endpoint,
        item,
        {
          scene_id,
          dependsOn,
          ...(wakeup !== undefined && { wakeup }),
          ...(handoff !== undefined && { handoff: handoff === 'project' ? null : handoff }),
        },
        snapshot,
        state,
        true,
      );
      if (wakeup?.enabled && item.stage === 'backlog') setWorkStage(item, 'todo');
      if (handoff === 'project') delete item.projectHandoffDisabled;
    }
    for (const item of changed.values()) {
      const cancelled = workPrerequisites(item, state.items).find(
        (row) => row.stage === 'cancelled',
      );
      if (cancelled)
        throw new AgentError(workText('dependencyCancelled', { title: cancelled.title }), 409);
      checkWorkDependencyCycle(item, state.items);
    }
    for (const step of steps)
      if (
        step.cancel &&
        state.items.some(
          (row) =>
            row.stage !== 'cancelled' &&
            (row.parentId === step.id ||
              workDependencyIds(row).includes(step.id) ||
              (row.wakeup?.kind === 'children_done' && byId.get(step.id)?.parentId === row.id)),
        )
      )
        throw new AgentError(t('stepInUse'), 409);
    return { ids: [...ids], goal };
  };
  // A project may have been unlinked while the model catalog was loading.
  const result =
    projectId && !taskPlan
      ? await ctx.projects.withProjects(endpoint, (projects) =>
          ctx.updateRequest(endpoint, request, (state) => applyPlan(state, projects)),
        )
      : await ctx.updateRequest(endpoint, request, applyPlan);
  return Response.json(result, { headers });
}
