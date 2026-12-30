import {
  workDispatchStatus,
  type WorkItem,
  type WorkItemFields,
  type WorkGoalFields,
  type WorkRuleInput,
  type WorkWakeupTrigger,
} from './domain';

export type EditableTrigger = Exclude<WorkWakeupTrigger, { kind: 'task_done' }> | { kind: 'ready' };

export function editableTrigger(rule: WorkWakeupTrigger): EditableTrigger {
  if (rule.kind === 'at')
    return rule.at <= Date.now() ? { kind: 'ready' } : { kind: 'at', at: rule.at };
  return { kind: rule.kind === 'task_done' ? 'dependencies' : rule.kind };
}

export interface PlanStep {
  id: string;
  expectedUpdatedAt?: number;
  parentId?: string;
  title: string;
  description: string;
  role: string;
  specification: string;
  acceptanceCriteria: string[];
  executor: string;
  modelSelection?: WorkItemFields['modelSelection'];
  isolated?: boolean;
  useWorkDirectory?: boolean;
  dependsOn: string[];
  // Omission retains the actual rule, including its original conversation and state.
  wakeup?: (WorkRuleInput & EditableTrigger & { enabled: boolean }) | null;
  handoff?: (WorkRuleInput & { requireHumanAcceptance?: boolean }) | null | 'project';
  cancel?: boolean;
}

export interface GoalPlan {
  scene_id: string;
  projectId: string;
  steps: PlanStep[];
}

export interface PlanChange extends GoalPlan {
  targetId: string;
  expectedUpdatedAt?: number;
  goal?: Partial<WorkGoalFields> & { expectedVersion?: number };
}

export function workChildrenByParent<T extends { parentId?: string }>(items: readonly T[]) {
  const childrenByParent = new Map<string, T[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const children = childrenByParent.get(item.parentId);
    if (children) children.push(item);
    else childrenByParent.set(item.parentId, [item]);
  }
  return childrenByParent;
}

export function taskPlanMembers(items: WorkItem[], taskId: string) {
  const root = items.find((row) => row.id === taskId);
  if (!root) return [];
  const children = workChildrenByParent(items);
  const family = new Set([root]);
  for (const item of family) for (const child of children.get(item.id) ?? []) family.add(child);
  return [...family];
}

export function editableStep(item: WorkItem) {
  const dispatch = workDispatchStatus(item);
  return (
    (item.stage === 'todo' || item.stage === 'backlog') &&
    !item.runIds.length &&
    !item.activeRun &&
    !item.workspace &&
    !item.workflow &&
    !item.acceptedResultId &&
    !item.acceptedDeliveryVersion &&
    (!dispatch || dispatch === 'failed') &&
    item.wakeup?.status !== 'starting' &&
    item.handoff?.status !== 'starting'
  );
}
