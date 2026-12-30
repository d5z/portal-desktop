import { expect, it } from 'vitest';
import {
  builtInTemplates,
  instantiate,
  planTemplate,
} from '../../desktop/renderer/work/plan/templates';

it('starts parallel research and staged delivery as editable, manual work', () => {
  const [research, development] = builtInTemplates();
  const [needs, options, findings] = instantiate(research);
  expect(needs.dependsOn).toEqual([]);
  expect(options.dependsOn).toEqual([]);
  expect(findings.dependsOn).toEqual([needs.id, options.id]);
  const [implementation, review, delivery] = instantiate(development);
  expect(review.dependsOn).toEqual([implementation.id]);
  expect(delivery.dependsOn).toEqual([implementation.id, review.id]);
  for (const step of [needs, options, findings, implementation, review, delivery]) {
    expect(step).toMatchObject({ wakeup: null, handoff: null, executor: '' });
    expect(step.role).toBeTruthy();
    expect(step.specification).toBeTruthy();
    expect(step.acceptanceCriteria).toHaveLength(1);
  }
});

it('copies only the selected hierarchy and edges with new IDs and no execution state', () => {
  const [root, child, other] = instantiate(builtInTemplates()[0]);
  root.parentId = 'external';
  child.parentId = root.id;
  other.parentId = child.id;
  other.executor = 'internal';
  other.expectedUpdatedAt = 1234;
  other.isolated = true;
  other.wakeup = { executor: 'internal', kind: 'ready', enabled: true, instruction: 'run' };
  other.handoff = { executor: 'being', instruction: 'approve' };
  const json = JSON.stringify(
    planTemplate(
      'Saved',
      [child, other, root],
      [
        ['external', root.id],
        [child.id, other.id],
        [root.id, 'external'],
      ],
    ),
  );
  for (const omitted of [
    'external',
    child.id,
    other.id,
    root.id,
    'isolated',
    'expectedUpdatedAt',
    'wakeup',
    'handoff',
  ])
    expect(json).not.toContain(omitted);
  const template = JSON.parse(json);
  const [copy, nested, top] = instantiate(template);
  expect(top.parentId).toBeUndefined();
  expect(top.dependsOn).toEqual([]);
  expect(copy.parentId).toBe(top.id);
  expect(nested).toMatchObject({
    parentId: copy.id,
    dependsOn: [copy.id],
    wakeup: null,
    handoff: null,
    executor: other.executor,
  });
  const ids = [...instantiate(template), copy, nested, top].map((step) => step.id);
  expect(new Set(ids).size).toBe(ids.length);
});

it('reads flat templates and rejects broken references from local storage', () => {
  const row = {
    title: 'Legacy',
    description: '',
    specification: '',
    role: '',
    executor: '',
    acceptanceCriteria: [],
  };
  const flat = { name: 'Saved', steps: [row, row], edges: [[0, 1] as [number, number]] };
  const [first, second] = instantiate(flat);
  expect(second.dependsOn).toEqual([first.id]);
  expect(second.parentId).toBeUndefined();
  expect(() => instantiate({ ...flat, edges: [[2, 1]] })).toThrow();
  expect(() =>
    instantiate({
      ...flat,
      steps: [
        { ...row, parent: 1 },
        { ...row, parent: 0 },
      ],
    }),
  ).toThrow();
});
