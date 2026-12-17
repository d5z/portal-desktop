import { workDependencyIds, type WorkItem } from '../../../shared/work/domain';
import { editableTrigger, type PlanStep } from '../../../shared/work/plan';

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
    executor: wakeup?.executor || executor,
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

export function planRows(items: WorkItem[], members: WorkItem[]) {
  const ids = new Set(members.map((item) => item.id));
  const links = new Map<string, string[]>();
  for (const item of items) {
    for (const id of [...workDependencyIds(item), item.parentId].filter(Boolean)) {
      if (!links.has(id)) links.set(id, []);
      if (!links.has(item.id)) links.set(item.id, []);
      links.get(id)!.push(item.id);
      links.get(item.id)!.push(id);
    }
  }
  for (const id of ids) for (const next of links.get(id) ?? []) ids.add(next);
  return items.filter((item) => ids.has(item.id) && item.stage !== 'cancelled');
}

export function stepGraph(steps: PlanStep[], parents: Map<string, string>) {
  const edges: [string, string][] = [];
  const incoming = new Map(steps.map((step) => [step.id, new Set(step.dependsOn)]));
  for (const step of steps) {
    const ids = incoming.get(step.id)!;
    if (step.wakeup?.kind === 'children_done')
      for (const child of steps) if (parents.get(child.id) === step.id) ids.add(child.id);
    for (const id of ids) if (incoming.has(id)) edges.push([id, step.id]);
  }
  const columns: string[][] = [];
  const remaining = new Set(incoming.keys());
  while (remaining.size) {
    const ready = [...remaining].filter(
      (id) => ![...incoming.get(id)!].some((dep) => remaining.has(dep)),
    );
    if (!ready.length) return { cycle: true, edges, columns: [steps.map((step) => step.id)] };
    columns.push(ready);
    for (const id of ready) remaining.delete(id);
  }
  return { cycle: false, edges, columns };
}
