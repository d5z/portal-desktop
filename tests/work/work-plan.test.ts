import { workPlanMessage } from '../../desktop/renderer/shared/lib/work-plan-message';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { readWorkPlan, WorkPlan } from '../../desktop/renderer/shared/components/work-plan';
import { PlanRowEditor } from '../../desktop/renderer/shared/components/work-plan/row-editor';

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

it.each(['goal', 'task'])('treats omitted dependencies as independent in a %s plan', (kind) => {
  const independent = { title: 'Check sources', instruction: 'Verify references', executor: '' };
  const steps = [
    independent,
    legacyPlan.steps[1],
    { ...independent, title: 'Check layout' },
    { ...legacyPlan.steps[1], title: 'Publish', after: [2, 3] },
  ];
  const plan = readWorkPlan(JSON.stringify({ ...legacyPlan, kind, steps }));
  expect(plan?.steps.map((step) => step.after)).toEqual([[], [1], [], [2, 3]]);
});

it.each([null, false, '', '1', -1, 1.5, 2, [0], [1, 2]])(
  'rejects an explicitly invalid dependency %j',
  (after) => {
    const steps = [legacyPlan.steps[0], { ...legacyPlan.steps[1], after }];
    expect(readWorkPlan(JSON.stringify({ ...legacyPlan, steps }))).toBeUndefined();
  },
);

it('rejects a plan that depends on a later step before rendering the graph', () => {
  const steps = [{ ...legacyPlan.steps[0], after: [2] }, legacyPlan.steps[1]];
  expect(readWorkPlan(JSON.stringify({ ...legacyPlan, steps }))).toBeUndefined();
});

const saved = { provider: 'saved-profile', model: 'report-model' };
const gateway = {
  id: 'self-hosted',
  name: 'Gateway',
  models: [{ id: saved.model, name: saved.model, savedProvider: saved.provider }],
};
const cases = [
  { label: 'pending', groups: undefined, blocked: true },
  { label: 'removed', groups: [], blocked: true },
  {
    label: 'same name, different provider',
    groups: [{ ...gateway, models: [{ id: saved.model, name: saved.model }] }],
    blocked: true,
  },
  { label: 'saved gateway alias', groups: [gateway], blocked: false },
  { label: 'default', groups: undefined, blocked: false, useDefault: true },
  { label: 'external executor', groups: [], blocked: false, executor: 'codex' },
];

it.each(cases)(
  'checks $label before saving a step and submitting its plan',
  ({ groups, blocked, useDefault, executor }) => {
    const plan = readWorkPlan(JSON.stringify(legacyPlan))!;
    const step = {
      ...plan.steps[0],
      executor: executor ?? 'internal',
      modelSelection: useDefault ? undefined : saved,
    };
    const form = renderToStaticMarkup(
      createElement(PlanRowEditor, {
        editor: { kind: 'step', index: 0, value: step },
        steps: [{ ...step, included: true }],
        criteria: [],
        names: { internal: 'Subagent', codex: 'Codex' },
        manual: false,
        subagentModels: groups,
        setSteps: () => {},
        setEditor: () => {},
        setCriteria: () => {},
      }),
    );
    const footerButtons = (html: string) =>
      html.slice(html.lastIndexOf('<footer')).match(/<button[^>]*>/g) ?? [];
    const save = footerButtons(form).at(-1);
    expect(save?.includes('disabled=""')).toBe(blocked);
    for (const manual of [false, true]) {
      const card = renderToStaticMarkup(
        createElement(WorkPlan, {
          plan: { ...plan, steps: [step] },
          subagentModels: groups,
          manual,
          prepare: () => {},
          send: manual ? undefined : async () => {},
        }),
      );
      const buttons = footerButtons(card);
      expect(buttons).toHaveLength(manual ? 1 : 3);
      for (const button of buttons) expect(button.includes('disabled=""')).toBe(blocked);
      if (blocked) {
        for (const html of [form, card])
          expect(html).toMatch(/role="(?:alert|status)"[^>]*>[^<]*report-model/);
      }
    }
  },
);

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
