import type { SubagentStep } from '../../shared/subagent/tasks';

// i18n-data: Only the opening request can ask for an investigation. Receipt instructions,
// review criteria and quoted upstream failures later in the prompt are not the assignment.
const analysisRequest =
  /^(?:任务[：:]\s*)?(?:请|帮我|please\s+)?(?:分析|解释|排查|诊断|定位|为什么|(?:analy[sz]e|diagnose|explain|investigate|why)\b)/i;
const failure =
  /(?:失败|报错|错误|拒绝|未授权|权限|只读|\b(?:fail(?:ed|ure)?|error|denied|denial|reject(?:ed|ion)|permission|read.only|unauthori[sz]ed)\b)/i;

/** Only a later retry of the same operation can clear a native refusal. */
export function unresolvedToolDenial(steps: SubagentStep[], summary: string) {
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
  if (!unmatched && !refused.size) return false;
  const text = summary.trim();
  if (/(?:^|\n)[ \t]*`?WORK_REVIEW_PASS\b/.test(text)) return true;
  if (/(?:^|\n)[ \t]*`?WORK_(?:NEEDS_INPUT|PROGRESS)`?$/.test(text)) return false;
  const request =
    steps
      .find((step) => step.kind === 'started')
      ?.input?.trim()
      .split('\n', 1)[0] ?? '';
  return !(analysisRequest.test(request) && failure.test(request) && failure.test(text));
}
