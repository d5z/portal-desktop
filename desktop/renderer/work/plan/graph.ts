import { workDependencyIds, type WorkItem } from '../../../shared/work/domain';
import { editableTrigger, workChildrenByParent, type PlanStep } from '../../../shared/work/plan';

export function readStep(item: WorkItem): PlanStep {
  const {
    id,
    updatedAt,
    title,
    description,
    specification,
    acceptanceCriteria,
    role,
    executor,
    parentId,
    modelSelection,
    isolated,
    useWorkDirectory,
    wakeup,
    handoff,
  } = item;
  return {
    id,
    expectedUpdatedAt: updatedAt,
    title,
    description,
    role: role || '',
    specification: specification || '',
    acceptanceCriteria: acceptanceCriteria || [],
    parentId,
    executor: wakeup?.executor || executor,
    modelSelection: wakeup && wakeup.executor !== executor ? undefined : modelSelection,
    isolated,
    useWorkDirectory,
    dependsOn: workDependencyIds(item),
    wakeup: wakeup
      ? {
          ...editableTrigger(wakeup),
          executor: wakeup.executor,
          instruction: wakeup.instruction,
          enabled: wakeup.status === 'armed',
        }
      : null,
    handoff: handoff
      ? {
          executor: handoff.executor,
          instruction: handoff.instruction,
          requireHumanAcceptance: !!handoff.requireHumanAcceptance,
        }
      : item.projectHandoffDisabled
        ? null
        : 'project',
  };
}

export function planRows(items: WorkItem[], members: WorkItem[], rootId: string) {
  const ids = new Set(members.map((item) => item.id));
  const links = new Map<string, string[]>();
  for (const item of items) {
    // Opening a subtask must not pull its entire family into the editor.
    const parent = item.id === rootId ? '' : item.parentId;
    for (const id of [...workDependencyIds(item), parent].filter(Boolean)) {
      if (!links.has(id)) links.set(id, []);
      if (!links.has(item.id)) links.set(item.id, []);
      links.get(id)!.push(item.id);
      links.get(item.id)!.push(id);
    }
  }
  for (const id of ids) for (const next of links.get(id) ?? []) ids.add(next);
  return items.filter((item) => ids.has(item.id) && item.stage !== 'cancelled');
}

export type PlanView = 'order' | 'hierarchy';

export function parentSteps(steps: PlanStep[], currentId: string) {
  const excluded = new Set([currentId]);
  const children = workChildrenByParent(steps);
  for (const id of excluded) for (const child of children.get(id) ?? []) excluded.add(child.id);
  return steps.filter((row) => !excluded.has(row.id));
}

export function stepGraph(steps: PlanStep[], view: PlanView = 'order') {
  const edges: [string, string][] = [];
  const incoming = new Map(
    steps.map((step) => [
      step.id,
      new Set(view === 'order' ? step.dependsOn : step.parentId ? [step.parentId] : []),
    ]),
  );
  if (view === 'order') {
    const waiting = new Set(
      steps.filter((s) => s.wakeup?.kind === 'children_done').map((s) => s.id),
    );
    for (const step of steps)
      if (step.parentId && waiting.has(step.parentId)) incoming.get(step.parentId)!.add(step.id);
  }
  for (const step of steps) {
    const ids = incoming.get(step.id)!;
    for (const id of ids) if (incoming.has(id)) edges.push([id, step.id]);
  }
  const columns: string[][] = [];
  const remaining = new Set(incoming.keys());
  while (remaining.size) {
    const ready = [...remaining].filter(
      (id) => ![...incoming.get(id)!].some((dep) => remaining.has(dep)),
    );
    if (!ready.length)
      return { cycle: true, edges, incoming, columns: [steps.map((step) => step.id)] };
    columns.push(ready);
    for (const id of ready) remaining.delete(id);
  }
  return { cycle: false, edges, incoming, columns };
}
