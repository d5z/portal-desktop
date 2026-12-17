import { t } from '../../locales/work';
import { workDependencyIds, workGoalTasks, type WorkItem } from '../../../shared/work/domain';
import { workItemId } from '../../../shared/work/location';
import { editableStep, type PlanChange } from '../../../shared/work/plan';
import { AgentError } from '../../agent-bridge/protocol';
import { setWorkStage } from '../execution';
import {
  checkWorkDependencyCycle,
  saveWorkGoal,
  newWorkItem,
  workItemFields,
  recordPlanChange,
} from '../items';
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
  const snapshot = await workSnapshot(ctx);
  if (projectId && !snapshot.projects.some((row) => row.id === projectId))
    throw new AgentError(t('projectRequired'), 400);
  const ids = new Set<string>();
  for (const step of steps) {
    if (
      !step ||
      typeof step.id !== 'string' ||
      !workItemId.test(step.id) ||
      ids.has(step.id) ||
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
    if (
      (step.executor && !snapshot.agents?.some((agent) => agent.id === step.executor)) ||
      (step.wakeup && step.wakeup.executor !== step.executor)
    )
      throw new AgentError(t('chooseAnExecutor'), 400);
  }
  const result = await ctx.items.update(endpoint, (state) => {
    if (ctx.current().endpoint !== endpoint || snapshot.endpoint !== endpoint)
      throw new AgentError(t('beingChanged'), 409);
    if (scene_id && !ctx.host.sceneIds().includes(scene_id))
      throw new AgentError(t('currentConversationRequired'), 400);
    const existing = state.goals?.find((row) => row.id === targetId);
    if (
      (targetId && !existing) ||
      existing?.status === 'done' ||
      state.removedProjects?.some((row) => row.id === projectId)
    )
      throw new AgentError(t('planChanged'), 409);
    const goal = body.goal === undefined ? existing : saveWorkGoal(state, targetId, body.goal);
    if (!goal || goal.status !== 'active') throw new AgentError(t('planChanged'), 409);
    const members = new Set(workGoalTasks(state.items, goal.id, snapshot.projects));
    const changed = new Map<string, WorkItem>();
    for (const step of steps) {
      const { id, title, description, role, specification, acceptanceCriteria, executor } = step;
      const current = state.items.find((row) => row.id === id);
      if (
        current
          ? !members.has(current) ||
            current.projectId !== projectId ||
            current.updatedAt !== step.expectedUpdatedAt ||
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
      const fields = workItemFields(
        {
          ...(current ?? {
            projectId,
            parentId: '',
            goalIds: [goal.id],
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
        },
        current?.executor === assigned ? current.modelSelection : null,
      );
      fields.role = role.trim();
      if (!current) {
        const item = newWorkItem(id, fields, Date.now(), 'user', scene_id);
        state.items.push(item);
        changed.set(id, item);
      } else {
        recordPlanChange(current, fields, Date.now(), 'user');
        if (current.wakeup && current.wakeup.executor !== executor && step.wakeup === undefined)
          throw new AgentError(t('chooseAnExecutor'), 400);
        Object.assign(current, fields);
        changed.set(id, current);
      }
    }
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
      if (
        workDependencyIds(item).some(
          (id) => state.items.find((row) => row.id === id)?.stage === 'cancelled',
        )
      )
        throw new AgentError(t('stepInUse'), 409);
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
              (row.wakeup?.kind === 'children_done' &&
                state.items.find((item) => item.id === step.id)?.parentId === row.id)),
        )
      )
        throw new AgentError(t('stepInUse'), 409);
    return { ids: [...ids], goal };
  });
  return Response.json(result, { headers });
}
