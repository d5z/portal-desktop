import {
  workDispatchStatus,
  type WorkItem,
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
  title: string;
  description: string;
  role: string;
  specification: string;
  acceptanceCriteria: string[];
  executor: string;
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
  goal?: Partial<WorkGoalFields> & { expectedVersion?: number };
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
