import { expect, it } from 'vitest';
import { workCommandHint } from '../../desktop/shared/work/prompts';
import { workCliCommand } from '../../desktop/main/work/commands';

const call = (name: string, input: object) =>
  workCliCommand(name.replace('.', ' ') + ' --input ' + JSON.stringify(input), true);

function help(name = '') {
  const result = workCliCommand(name.replace('.', ' ') + ' --help', true);
  if (!('help' in result)) throw Error(name);
  return JSON.parse(result.help);
}

it('publishes a compact index and a validated example for every Work operation', () => {
  const operations = new Set<string>();
  for (const group of help().groups) {
    const index = help(group);
    expect(Buffer.byteLength(JSON.stringify(index))).toBeLessThan(4096);
    for (const row of index.actions) {
      const name = row.operation;
      operations.add(name);
      expect(Object.keys(row).sort()).toEqual(['description', 'operation', 'required']);
      expect(row.description.length).toBeGreaterThan(0);
      const [entry] = help(name).actions;
      expect(entry.operation).toBe(name);
      expect(entry.inputSchema).toMatchObject({
        type: 'object',
        required: row.required,
        additionalProperties: false,
      });
      expect(entry.toolExample).toEqual({ operation: name, input: expect.any(Object) });
      const input = entry.toolExample.input;
      const cliName = name.replace('.', ' ');
      const syntax = workCliCommand(cliName + ' --help');
      if (!('help' in syntax)) throw Error(name);
      const command = JSON.parse(syntax.help).actions[0].command;
      const args = command.includes('--input')
        ? ' --input ' + JSON.stringify(input)
        : entry.requiredId ? ' ' + input[entry.requiredId] : '';
      const cli = workCliCommand(cliName + args);
      const typed = workCliCommand(entry.toolExample, true);
      expect(typed, name).toEqual(call(name, input));
      expect(typed, name).toEqual(cli);
      expect(typed, name).toMatchObject({ operation: name, workInput: input });
      expect(workCliCommand({ operation: name + '.help' }, true)).toEqual(
        workCliCommand(name.replace('.', ' ') + ' --help', true),
      );
      expect(() => call(name, { ...input, unknown_field: true }), name).toThrow(
        /invalid_parameter/,
      );
      for (const key of row.required) {
        expect(Object.hasOwn(input, key), name + ' ' + key).toBe(true);
        const incomplete = { ...input };
        delete incomplete[key];
        expect(() => call(name, incomplete), name + ' ' + key).toThrow(/invalid_parameter/);
      }
    }
  }
  expect(operations.has('delivery.retry-archive')).toBe(true);
  expect(operations.size).toBe(52);
});

it('normalizes both ID forms and preserves positional CLI and no-input operations', () => {
  for (const name of [
    'goal.get',
    'project.get',
    'task.get',
    'task.detail',
    'task.delete',
    'run.history',
    'run.cancel',
    'run.retry',
    'delivery.get',
  ]) {
    const { requiredId, toolExample } = help(name).actions[0];
    const { input } = toolExample;
    const id = input[requiredId];
    const arg = name.replace('.', ' ') + ' ' + id;
    expect(workCliCommand(arg, true)).toEqual(call(name, input));
    if (['goal.get', 'project.get', 'task.get', 'run.history', 'delivery.get'].includes(name))
      expect(workCliCommand(arg)).toEqual(call(name, input));
  }
  for (const name of [
    'goal.plan',
    'goal.list',
    'project.list',
    'run.executors',
    'task.list',
    'project.add',
  ]) {
    expect(call(name, {})).toEqual(workCliCommand(name.replace('.', ' '), true));
  }
  expect(() => workCliCommand('task delete work_x')).toThrow(/--input/);
});

it('accepts every /work example at the same boundary used by Portal', () => {
  for (const line of workCommandHint.split('\n').filter((line) => line.startsWith('{'))) {
    const { operation, input, id } = JSON.parse(line);
    const result = id
      ? workCliCommand(operation.replace('.', ' ') + ' ' + id, true)
      : call(operation, input);
    expect(result).toHaveProperty('command');
  }
});

it('documents and preserves the retry target across Portal and command-line inputs', () => {
  const [retry] = help('run.retry').actions;
  expect(retry.description).toContain('run.list');
  for (const action of [retry, help('run.steer').actions[0]]) {
    expect(action.inputSchema.properties.task_id.description).toContain('run_id');
    expect(action.description).toContain('run.history');
  }
  expect(retry.inputSchema.properties.input_turn_id.description).toContain('turn_id');
  const cli = workCliCommand('run retry --help');
  if (!('help' in cli)) throw Error('No help');
  expect(JSON.parse(cli.help).actions[0].fields).toBe(retry.fields);
  expect(retry.fields).toBe('task_id, input_turn_id?, modelSelection?');
  const input = { task_id: 'agent_codex_demo', input_turn_id: 'agent_codex_demo:failed' };
  const parsed = workCliCommand({ operation: 'run.retry', input }, true);
  expect(parsed).toEqual({ command: 'retry', operation: 'run.retry', workInput: input });
  expect(workCliCommand('run retry --input ' + JSON.stringify(input))).toEqual(parsed);
  expect(() => call('run.retry', { task_id: input.task_id, expected_turn_id: input.input_turn_id }))
    .toThrow(/"field":"expected_turn_id"/);
  for (const input_turn_id of [null, 123, '  '])
    expect(() => call('run.retry', { ...input, input_turn_id })).toThrow(/"field":"input_turn_id"/);
});

it('explains both missing goal title and misplaced list scope without supplying a write', () => {
  const input = { request_id: 'qa_goal', scope: 'scene' };
  expect.assertions(3);
  try {
    workCliCommand({ operation: 'goal.create', input }, true);
  } catch (error) {
    expect(JSON.parse((error as Error).message)).toMatchObject({
      error: 'invalid_parameter', field: 'title', message: expect.stringMatching(/input\.title.*scope.*request_id/),
      suggested_call: { operation: 'goal.create.help' },
    });
  }
  expect(() => call('goal.create', { ...input, title: 'Report' })).toThrow(/"field":"scope"/);
  expect(call('goal.create', { request_id: input.request_id, title: 'Report' })).toMatchObject({
    workInput: { request_id: 'qa_goal', title: 'Report' },
  });
});

it('makes input errors actionable without guessing or resending a write', () => {
  expect.assertions(9);
  for (const [name, input, field] of [
    ['task.list', { scope: 'current' }, 'scope'],
    ['task.list', { limit: '2' }, 'limit'],
    ['run.start', { item_id: 'work_x', modelSelection: {} }, 'modelSelection'],
    ['task.create', { title: 'no write', scope: 'scene', scene_id: 'scene' }, 'scope'],
    [
      'task.update',
      { item_id: 'work_x', instruction: 'no write', section: 'requirements' },
      'instruction',
    ],
    ['task.create', { title: 'wrong fields', projectID: 'x' }, 'projectID'],
    ['task.update', { item_id: 'work_x', goal_ids: ['x'], goalIds: [] }, 'goal_ids'],
    ['run.send', { task_id: 'work_x', message: 'hello' }, 'task_id'],
    ['task.get', { item_id: 'work_x', cursor: 'a' }, 'cursor'],
  ] as const) {
    try {
      call(name, input);
    } catch (err) {
      const info = JSON.parse((err as Error).message);
      expect(info).toMatchObject({
        error: 'invalid_parameter',
        field,
        suggested_call:
          name === 'task.list' && field === 'scope'
            ? { operation: name, input: { scope: 'scene' } }
            : { operation: name + '.help' },
      });
    }
  }
});

const item_id = 'work_x';
const group = { item_id, request_id: 'g1' };
const child = { item_id: 'work_ab' };
const rule = { executor: 'internal', instruction: 'Run' };
it.each([
  ['task.create', { title: '   ' }, 'title'],
  ['task.create', { title: 'x', modelSelection: { model: 'm', provider: 'p' } }, 'executor'],
  ['task.automate', { item_id }, 'input'],
  ['run.start-session', { brief: 'go', executor: 'codex', file_receipts: ['r'] }, 'file_receipts'],
  [
    'run.start-session',
    {
      brief: 'go',
      executor: 'deepseek',
      modelSelection: { provider: 'a'.repeat(257), model: 'm' },
    },
    'modelSelection.provider',
  ],
  ['task.create', { title: 'x'.repeat(201) }, 'title'],
  ['task.create', { title: 'x', stage: 'pending' }, 'stage'],
  ['task.create', { title: 'x', priority: 'top' }, 'priority'],
  ['task.create', { title: 'x', dueDate: '2026-02-29' }, 'dueDate'],
  ['task.create', { title: 'x', goal: '文'.repeat(667) }, 'goal'],
  ['task.create', { title: 'x', acceptanceCriteria: ['文'.repeat(134)] }, 'acceptanceCriteria[0]'],
  ['task.create', { title: 'x', labels: Array(21).fill('a') }, 'labels'],
  ['task.update', { item_id, labels: ['a', 'x'.repeat(41)] }, 'labels[1]'],
  ['task.update', { item_id, labels: [], addLabel: 'a' }, 'addLabel'],
  [
    'task.create',
    { title: 'x', executor: 'internal', modelSelection: { model: 'm' } },
    'modelSelection.provider',
  ],
  [
    'task.update',
    { item_id, executor: 'codex', modelSelection: { provider: 'p', model: 'm' } },
    'modelSelection.provider',
  ],
  ['task.ask', { item_id, prompt: '?', options: ['a', false] }, 'options[1]'],
  ['task.answer', { item_id, id: 'q', action: 'answer' }, 'answer'],
  ['task.automate', { item_id, wakeup: { ...rule, kind: 'at' } }, 'wakeup.at'],
  ['task.automate', { item_id, wakeup: { ...rule, kind: 'task_done' } }, 'wakeup.itemId'],
  [
    'task.automate',
    { item_id, handoff: { ...rule, executor: 'being', requireHumanAcceptance: true } },
    'handoff.requireHumanAcceptance',
  ],
  ['project.rules', { project_id: 'proj_x', handoff: { ...rule, extra: true } }, 'handoff.extra'],
  ['project.add', { name: 'p', create_directory: true }, 'create_directory'],
  ['goal.create', { title: 'g', status: 'todo' }, 'status'],
  ['run.start', { ...group, dispatch_id: 'd' }, 'request_id'],
  ['run.start', { item_id, dispatch_id: 'd' }, 'dispatch_id'],
  ['run.parallel', { ...group, runs: [child] }, 'runs'],
  ['run.parallel', { ...group, runs: [child, {}] }, 'runs[1].item_id'],
  [
    'run.parallel',
    { ...group, runs: [child, { item_id: 'work_cd', modelSelection: {} }] },
    'runs[1].modelSelection',
  ],
  [
    'run.send',
    { task_id: 'sub_x', question_id: '00000000-0000-4000-8000-000000000001' },
    'message',
  ],
  [
    'run.start-session',
    { brief: 'go', attachments: [{ name: 'x', data: 'a', mediaType: 'image/tiff' }] },
    'attachments[0].mediaType',
  ],
  ['run.group', { ...group, wait_ms: '5001' }, 'wait_ms'],
  ['delivery.accept', { item_id, resultId: 'sub_x', expectedVersion: 0 }, 'expectedVersion'],
  [
    'delivery.review-criterion',
    { item_id, resultId: 'sub_x', planVersion: 1, verdict: 'maybe', index: 0, evidence: 'ok' },
    'verdict',
  ],
] as const)('rejects %s before dispatch and identifies the field in %j', (name, input, field) => {
  expect.assertions(1);
  try {
    call(name, input);
  } catch (error) {
    expect(JSON.parse((error as Error).message)).toMatchObject({
      error: 'invalid_parameter',
      field,
      allowed: expect.any(Array),
      suggested_call: { operation: name + '.help' },
    });
  }
});

it('keeps nullable edits, valid model choices, trigger options and exact byte limits', () => {
  const modelSelection = { provider: 'p', model: 'm' };
  for (const executor of ['internal', 'deepseek']) {
    expect(call('task.create', { title: 'x', executor, modelSelection })).toHaveProperty('command');
  }
  expect(
    call('task.create', {
      title: 'x',
      executor: 'codex',
      modelSelection: { model: 'm' },
      dueDate: '2024-02-29',
      goal: '文'.repeat(666) + 'ab',
    }),
  ).toHaveProperty('command');
  expect(
    call('task.update', { item_id, dueDate: '', modelSelection: null, executor: 'codex' }),
  ).toHaveProperty('command');
  expect(call('task.update', { item_id, modelSelection })).toHaveProperty('command');
  expect(call('task.automate', { item_id, wakeup: null, handoff: null })).toHaveProperty('command');
  expect(
    call('task.automate', { item_id, wakeup: { ...rule, kind: 'ready' }, dependsOn: [] }),
  ).toHaveProperty('command');
  expect(call('task.answer', { item_id, id: 'q', action: 'defer' })).toHaveProperty('command');
  expect(call('run.retry', { task_id: 'sub_x', modelSelection: null })).toHaveProperty('command');
  expect(call('run.group', { ...group, wait_ms: '5000' })).toHaveProperty('command');
});
