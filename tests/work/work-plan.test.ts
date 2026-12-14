import { workPlanMessage } from '../../desktop/renderer/shared/lib/work-plan-message';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { readWorkPlan, WorkPlan } from '../../desktop/renderer/shared/components/work-plan';

const legacyPlan = {
  kind: 'task',
  title: 'Prepare the report',
  summary: 'Review all deliverables.',
  questions: [{ question: 'Which edition?', options: ['Annual', 'Quarterly'] }],
  criteria: ['Include the sources'],
  steps: [
    { title: 'Gather evidence', instruction: 'Collect data', executor: 'deepseek', after: 0 },
    { title: 'Draft findings', instruction: 'Write report', executor: 'codex', after: 1 },
  ],
};

it('renders saved plan questions, dependencies and string criteria in read-only history', () => {
  const plan = readWorkPlan(JSON.stringify(legacyPlan))!;
  expect(plan.steps.map((step) => step.after)).toEqual([[], [1]]);
  const html = renderToStaticMarkup(createElement(WorkPlan, { plan }));
  expect(html).toMatch(/<fieldset[^>]* disabled=""/);
  for (const text of [
    'Which edition?',
    'Annual',
    'Quarterly',
    'Gather evidence',
    'Draft findings',
    'Include the sources',
  ]) {
    expect(html).toContain(text);
  }
  const details = html.match(/aria-label="2\. Draft findings" aria-describedby="([^"]+)"/)?.[1];
  expect(details).toBeTruthy();
  expect(html).toContain('id="' + details + '"');
});

it('rejects a plan that depends on a later step before rendering the graph', () => {
  const steps = [{ ...legacyPlan.steps[0], after: [2] }, legacyPlan.steps[1]];
  expect(readWorkPlan(JSON.stringify({ ...legacyPlan, steps }))).toBeUndefined();
});

it('only forwards explicitly selected model ids for included built-in tasks', () => {
  const hidden = { provider: 'injected', model: 'untrusted' };
  const plan = readWorkPlan(
    JSON.stringify({
      ...legacyPlan,
      questions: [],
      steps: legacyPlan.steps.map((step) => ({
        ...step,
        executor: 'internal',
        modelSelection: hidden,
      })),
    }),
  )!;
  expect(plan.steps.every((step) => !step.modelSelection)).toBe(true);
  const steps = plan.steps.map((step, i) => ({
    ...step,
    included: true,
    modelSelection: { provider: 'saved-' + i, model: 'same-name', api_key: 'private' },
  }));
  const message = workPlanMessage({
    plan,
    title: plan.title,
    summary: plan.summary,
    answers: [],
    reviewer: '',
    note: '',
    steps: [
      ...steps,
      { ...steps[0], included: false, modelSelection: hidden },
      { ...steps[1], executor: 'codex', modelSelection: hidden },
    ],
    manual: false,
    standalone: false,
    startNow: true,
    incompleteGoal: false,
    criteria: [],
  });
  expect(
    Array.from(message.matchAll(/modelSelection=(.*)/g), ([, value]) => JSON.parse(value)),
  ).toEqual([
    { provider: 'saved-0', model: 'same-name' },
    { provider: 'saved-1', model: 'same-name' },
  ]);
  expect(message).not.toMatch(/private|injected/);
});
