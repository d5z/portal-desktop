import type { SubagentStep } from '../../shared/subagent/tasks';

/** Only a later retry of the same operation can clear a native refusal. */
export function unresolvedToolDenial(steps: SubagentStep[]) {
  if (!steps.some((step) => step.denied)) return false;
  const calls = new Map<string, { operation: string; at: number; index: number }>();
  const refused = new Map<string, { at: number; index: number }>();
  let unmatched = false;
  for (const [index, step] of steps.entries()) {
    if (
      step.kind === 'tool' &&
      step.callId &&
      step.name &&
      step.input &&
      !['{}', '[]', 'null', '""'].includes(step.input.trim())
    ) {
      calls.set(step.callId, {
        operation: JSON.stringify([step.name, step.input]),
        at: step.at,
        index,
      });
    }
    if (step.kind !== 'tool-result') continue;
    const call = step.callId && calls.get(step.callId);
    if (!call) {
      if (step.denied) unmatched = true;
      continue;
    }
    if (step.denied) refused.set(call.operation, { at: step.at, index });
    else if (step.failed === false) {
      const refusal = refused.get(call.operation);
      if (refusal && call.index > refusal.index && call.at >= refusal.at)
        refused.delete(call.operation);
    }
  }
  return unmatched || refused.size > 0;
}
