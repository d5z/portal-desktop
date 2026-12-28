import { withoutWorkOutputDirectory } from '../../desktop/shared/work/prompts';
import { expect, it } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { workCliCommand } from '../../desktop/main/work/commands';
import type { SceneTask, SubagentTaskDetail } from '../../desktop/shared/subagent/tasks';
import { createDeliveryFixture } from './delivery-fixture';

const handoff = { executor: 'being', instruction: '核实交付' };

async function nativeFixture(executor: string, review = false, notifyBeing = true) {
  const f = await createDeliveryFixture();
  const nativeId = 'session';
  const id = 'agent_' + executor + '_' + nativeId;
  const turns: NonNullable<SubagentTaskDetail['turns']> = [];
  const tasks: SceneTask[] = [];
  function submit(workdir: string, brief: string) {
    const createdAt = Date.now();
    const turnId = 'turn' + (turns.length + 1);
    const activeTurnId = id + ':' + turnId;
    tasks[0] = {
      id,
      nativeId,
      executor,
      workdir,
      sceneId: '',
      brief,
      createdAt,
      status: 'running',
      turns: turns.length + 1,
      activeTurnId,
    };
    turns.push({
      task: { ...tasks[0], id: activeTurnId },
      steps: [{ kind: 'started', input: brief, at: createdAt }],
    });
    return turnId;
  }
  const bridge = new AgentBridge([
    {
      id: executor,
      name: executor,
      status: async () => ({ id: executor, name: executor, available: true, canExecute: true }),
      list: async () => ({ projects: [], tasks }),
      start: async (workdir, brief, _, created) => {
        submit(workdir, brief);
        await created?.(nativeId);
        return nativeId;
      },
      send: async (_, message) => ({ turnId: submit(f.project, message) }),
      read: async () => ({ taskId: id, steps: [], turns }),
      close() {},
      async cancel() {},
    },
  ]);
  f.network.bridge = bridge;
  const run = async (operation: string, input: object) => {
    const parsed = workCliCommand(operation + ' --input ' + JSON.stringify(input), true);
    if ('help' in parsed) throw new Error(parsed.help);
    return JSON.parse(
      await f.network.context(parsed.command, undefined, f.scene, parsed.workInput),
    );
  };
  const item = await f.make('核对', { executor, notifyBeing });
  const base = 'work/items/' + item.id;
  if (review) await f.api(base + '/automation', { scene_id: f.scene, handoff });
  await f.api(base + '/runs', { scene_id: f.scene, executor, request_id: 'start' });
  const collect = async () => {
    bridge.invalidate();
    await f.network.collectResults();
  };
  async function finish(output: string) {
    const endedAt = Date.now();
    const turn = turns.at(-1)!;
    Object.assign(tasks[0], {
      status: 'done',
      endedAt,
      activeTurnId: undefined,
      latestTurnId: turn.task.id,
    });
    Object.assign(turn.task, { status: 'done', endedAt });
    turn.steps.push({ kind: 'message', output, at: endedAt });
    await collect();
    await collect();
  }
  return { f, id, item, base, bridge, tasks, turns, collect, finish, run };
}

it('repeats the original request with only the new output directory on explicit retry after refusal', async () => {
  const { f, turns, finish, item } = await nativeFixture('codex');
  turns[0].steps.push({ kind: 'tool-result', at: Date.now(), denied: true, failed: true });
  await finish('Access denied');
  const [blocker] = await f.api('work/blockers');
  await f.api('work/blockers', { id: blocker.id, action: 'retry' });
  expect(turns).toHaveLength(2);
  expect(withoutWorkOutputDirectory(turns[1].steps[0].input!)).toBe(item.title);
  await finish('Ready');
  expect((await f.get(item)).stage).toBe('review');
});

it.each(['agv', 'deepseek'])(
  'keeps %s tool refusal, follow-up and review bound to separate receipts',
  async (executor) => {
    const { f, id, item, base, turns, finish, run } = await nativeFixture(executor, true);
    const at = Date.now();
    turns[0].steps.push(
      { kind: 'tool', name: 'write', callId: 'a', input: 'report.txt', at },
      { kind: 'tool-result', callId: 'a', failed: true, denied: true, at },
    );
    await finish('已核对首项\nWORK_PROGRESS');
    const first = turns[0].task.id;
    expect(await run('task get', { item_id: item.id })).toMatchObject({
      stage: 'blocked',
      attention: { kind: 'inspect_blocker', id: expect.any(String) },
      delivery: { status: 'none' },
      latest_run: { result_id: first, no_output: true },
    });
    expect((await f.get(item)).handoff?.callback).toBeUndefined();
    expect(f.callbacks).toMatchObject([
      {
        event_id: first,
        receipt: { item_id: item.id, result_id: first, outcome: 'no_output' },
      },
    ]);
    const send = { task_id: id, request_id: 'continue1', message: '继续核对' };
    await run('run send', send);
    await run('run send', send);
    expect(turns).toHaveLength(2);
    expect(withoutWorkOutputDirectory(turns[1].steps[0].input!)).toBe(send.message);
    await finish('核对完成');
    const second = turns[1].task.id;
    expect(f.callbacks).toHaveLength(2);
    expect(f.callbacks[1]).toMatchObject({
      event_id: second + ':being-review',
      receipt: { item_id: item.id, result_id: second, outcome: 'review' },
    });
    const attention = async () => (await run('task attention', { scope: 'all' })).entries;
    expect(await attention()).toMatchObject([
      {
        id: item.id,
        stage: 'review',
        attention: { kind: 'start_review', id: second },
        being_review: { status: 'sent' },
      },
    ]);
    const claim = { resultId: second, expectedVersion: 1 };
    expect((await f.request(base + '/review-start', { ...claim, resultId: first })).status).toBe(
      409,
    );
    await f.api(base + '/review-start', claim);
    expect(await attention()).toEqual([]);
    const previous = (await run('delivery get', { result_id: first })).entries[0];
    expect(previous).toMatchObject({
      id: first,
      no_output: true,
      collected_at: expect.any(Number),
      callback_ack_at: expect.any(Number),
    });
    expect(previous.callback_ack_at).toBeGreaterThanOrEqual(previous.collected_at);
    const history = await run('run history', { task_id: id, turn_id: first });
    expect(history.entries.at(-1).text).toContain('已核对首项');
    await f.accept(item);
    await f.reopen().collectResults();
    expect(f.callbacks).toHaveLength(2);
  },
);

it.each([true, false])(
  'delivers a built-in input request once without starting review (workReceipts %s)',
  async (workReceipts) => {
    const f = await createDeliveryFixture({ workReceipts });
    const item = await f.make('核对');
    await f.api('work/items/' + item.id + '/automation', { scene_id: f.scene, handoff });
    await f.run(item);
    await f.ask('需要格式', ['HTML', 'PDF']);
    await f.reopen().collectResults();
    expect(f.callbacks).toHaveLength(1);
    const taskId = f.tasks[0].id;
    expect(f.callbacks[0]).toMatchObject({
      event_id: taskId + ':workflow',
      summary: expect.stringContaining(taskId),
    });
    if (workReceipts)
      expect(f.callbacks[0]).toMatchObject({
        receipt: { item_id: item.id, result_id: taskId, outcome: 'needs_input' },
      });
    else expect(f.callbacks[0]).not.toHaveProperty('receipt');
    expect((await f.get(item)).handoff?.callback).toBeUndefined();
    expect((await f.network.snapshot()).items?.find((row) => row.id === item.id)).toMatchObject({
      latestCallback: 'sent',
      stage: 'blocked',
    });
  },
);

it('does not turn a muted run into a review request', async () => {
  const { f, finish } = await nativeFixture('codex', false, false);
  await finish('稍后继续\nWORK_PROGRESS');
  expect(f.callbacks).toEqual([]);
});

it('keeps the original warning across an incomplete list and resolves the exact session before notifying', async () => {
  const { f, bridge, tasks, collect, finish } = await nativeFixture('codex');
  const task = tasks[0];
  task.status = 'unknown';
  await collect();
  const blockers = () => f.api('work/blockers');
  const original = await blockers();
  expect(original).toMatchObject([{ checkOnly: true, taskId: task.id }]);
  tasks.length = 0;
  await collect();
  expect(await blockers()).toEqual(original);
  task.status = 'running';
  bridge.adapter('codex').selectedTasks = async () => [task];
  await collect();
  expect(await blockers()).toEqual([]);
  expect(f.callbacks).toEqual([]);
  tasks.push(task);
  await finish('已完成\nWORK_DELIVERED');
  expect(f.callbacks).toMatchObject([{ receipt: { outcome: 'delivery' } }]);
});

it.each(['codex', 'agv', 'gemini', 'deepseek', 'claude'])(
  'keeps completed %s turns in review across an empty reply and a follow-up',
  async (executor) => {
    const { f, id, item, turns, finish, run } = await nativeFixture(executor, true);
    await finish('');
    const first = turns[0].task.id;
    expect(await run('task get', { item_id: item.id })).toMatchObject({
      stage: 'review',
      latest_run: { id, status: 'done', result_id: first },
      delivery: { id: first, version: 1, status: 'available' },
    });
    const send = { task_id: id, request_id: 'continue1', message: '继续核对' };
    await run('run send', send);
    await run('run send', send);
    expect(turns).toHaveLength(2);
    expect(withoutWorkOutputDirectory(turns[1].steps[0].input!)).toBe(send.message);
    await finish('需要补充日期吗？\nWORK_NEEDS_INPUT');
    await f.reopen().collectResults();
    expect(await f.api('work/blockers')).toEqual([]);
    expect(await f.get(item)).toMatchObject({
      stage: 'review',
      executions: [
        { resultId: first, deliveryVersion: 1 },
        { resultId: turns[1].task.id, deliveryVersion: 2 },
      ],
    });
    expect(f.callbacks).toMatchObject(
      turns.map(({ task }) => ({
        event_id: task.id + ':being-review',
        receipt: { item_id: item.id, result_id: task.id, outcome: 'review' },
      })),
    );
  },
);

it('continues a failed AGV question with the exact answer in its original session', async () => {
  const { f, id, item, turns, finish, run } = await nativeFixture('agv', true);
  const at = Date.now();
  turns[0].steps.push(
    {
      kind: 'tool',
      name: 'ask_question',
      callId: 'ask',
      input: JSON.stringify({ question: 'Which format?', options: ['HTML', 'PDF'] }),
      at,
    },
    { kind: 'tool-result', callId: 'ask', failed: true, at },
  );
  await finish('');
  const [blocker] = await f.api('work/blockers');
  expect(await run('task get', { item_id: item.id })).toMatchObject({
    stage: 'blocked',
    delivery: { status: 'none' },
    latest_run: { id, needs_input: true },
  });
  expect(f.callbacks).toMatchObject([{ receipt: { outcome: 'needs_input' } }]);
  expect(turns).toHaveLength(1);
  await f.api('work/blockers', { id: blocker.id, action: 'retry', answers: ['PDF'] });
  expect(turns).toHaveLength(2);
  expect(withoutWorkOutputDirectory(turns[1].steps[0].input!)).toBe('PDF');
  await finish('核对完成');
  expect((await f.get(item)).executions).toMatchObject([
    { taskId: id, needsInput: true },
    { taskId: id, deliveryVersion: 1 },
  ]);
});

it('points a combined callback at the unfinished reviewer while keeping the worker delivery', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('核实报告');
  await f.api(
    'subagent/projects/' + item.projectId,
    {
      executor: 'internal',
      handoff: { executor: 'internal', instruction: '核对内容' },
      portalCallback: true,
    },
    'PATCH',
  );
  await f.run(item);
  await f.finish('一版报告');
  expect(f.callbacks).toHaveLength(0);
  const [worker, reviewer] = f.tasks;
  expect(reviewer).toBeDefined();
  await f.ask('请确认核对范围', ['摘要', '全文']);
  await f.reopen().collectResults();
  expect(f.callbacks).toMatchObject([
    {
      task_id: worker.id,
      event_id: worker.id + ':workflow',
      workflow: { work_id: item.id, review_task_id: reviewer.id },
      receipt: { item_id: item.id, result_id: reviewer.id, outcome: 'needs_input' },
    },
  ]);
  const saved = await f.get(item);
  expect(saved.executions).toMatchObject([
    { deliveryVersion: 1 },
    { taskId: reviewer.id, needsInput: true },
  ]);
});
