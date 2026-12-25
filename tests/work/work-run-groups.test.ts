import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { workRunGroupSummary } from '../../desktop/main/work/run-groups';
import { t } from '../../desktop/renderer/locales/work';
import { WorkGroupMember } from '../../desktop/renderer/work/tasks/task-execution';
import type { SceneTask, SubagentTaskDetail } from '../../desktop/shared/subagent/tasks';
import type { WorkItem, WorkRunGroupView } from '../../desktop/shared/work/domain';
import { createDeliveryFixture } from './delivery-fixture';

type Fixture = Awaited<ReturnType<typeof createDeliveryFixture>>;

async function dispatch(f: Fixture, executor = 'internal') {
  const parent = await f.make('Parent');
  const a = await f.make('First', { parentId: parent.id, executor });
  const b = await f.make('Second', { parentId: parent.id });
  const base = 'work/items/' + parent.id + '/run-groups';
  const input = {
    scene_id: f.scene,
    request_id: 'pair',
    runs: [a, b].map((item) => ({ item_id: item.id, executor: item.executor })),
  };
  const get = (suffix = ''): Promise<WorkRunGroupView> => f.api(base + '/pair' + suffix);
  const replay = () => f.api(base, input);
  await replay();
  await vi.waitFor(async () => expect((await get()).runs.every((run) => run.run_id)).toBe(true));
  const [first, second] = (await get()).runs;
  const root = first.run_id!;
  const send = (id = root) => f.api('subagent/tasks/' + id + '/messages', { message: 'Continue' });
  return {
    a,
    parent,
    root,
    get,
    replay,
    send,
    finishOther: () =>
      f.finish(
        'Second delivered',
        f.tasks.find((task) => task.id === second.run_id),
      ),
  };
}

function member(run: WorkRunGroupView['runs'][number], item: WorkItem, ...destination: string[]) {
  const select = vi.fn();
  const row = WorkGroupMember({
    run,
    work: { select, snapshot: { endpoint: 'fixture', items: [item], tasks: [] } },
  });
  const html = renderToStaticMarkup(row);
  expect(select).not.toHaveBeenCalled();
  row.props.children[0].props.onClick();
  expect(select).toHaveBeenCalledWith(...destination);
  return html;
}

it.each([
  ['progress_only', 'Working\nWORK_PROGRESS', 'continue_run', 'parallelAwaitingContinuation'],
  ['needs_input', 'Choose a format\nWORK_NEEDS_INPUT', 'answer_executor', 'awaitingReply'],
  ['no_output', '', 'inspect_blocker', 'noFinalOutput'],
] as const)(
  'tracks Pi %s through a follow-up, delivery and restart',
  async (flag, text, kind, label) => {
    const f = await createDeliveryFixture();
    const { a, parent, get, replay, root, send, finishOther } = await dispatch(f);
    await finishOther();
    await f.finish(
      text,
      f.tasks.find((task) => task.id === root),
    );
    const initial = await get();
    expect(initial).toMatchObject({ status: 'attention', attention: true });
    const first = initial.runs[0];
    expect(first).toMatchObject({
      run_id: root,
      current_run_id: root,
      result_id: root,
      status: 'done',
      [flag]: true,
      attention: { kind, id: expect.any(String) },
    });
    expect(first.delivery_version).toBeUndefined();
    const detail = JSON.parse(await f.network.context(a.id, undefined, f.scene));
    expect(detail).toMatchObject({
      stage: 'blocked',
      attention: { kind, id: first.attention?.id },
    });
    const target = kind === 'answer_executor' ? [a.id] : [root, root];
    expect(member(first, await f.get(a), ...target)).toContain(t(label));
    expect(await replay()).toMatchObject({ status: initial.status, runs: initial.runs });
    expect(f.tasks).toHaveLength(2);
    const { task_id: continued } = await send();
    const running = await get();
    expect(running).toMatchObject({ status: 'running', attention: false });
    expect(running.runs[0]).toMatchObject({
      run_id: root,
      current_run_id: continued,
      status: 'running',
    });
    expect(running.runs[0].result_id).toBeUndefined();
    expect(member(running.runs[0], await f.get(a), root, continued)).toContain(t('running'));
    f.reopen();
    expect(await get()).toEqual(running);
    await f.finish('First delivered\nWORK_DELIVERED');
    const delivered = await get();
    expect(delivered).toMatchObject({ status: 'done', attention: false });
    expect(delivered.runs[0]).toMatchObject({
      run_id: root,
      current_run_id: continued,
      result_id: continued,
      delivery_version: 1,
      output: 'First delivered',
    });
    expect(member(delivered.runs[0], await f.get(a), root, continued)).toContain(t('inReview'));
    expect((await f.get(parent)).stage).toBe('todo');
    await f.reopen().collectResults();
    expect(await get()).toEqual(delivered);
    expect(
      JSON.parse(
        await f.network.context(
          'read-run-group ' +
            JSON.stringify({
              item_id: parent.id,
              request_id: 'pair',
            }),
          undefined,
          f.scene,
        ),
      ),
    ).toMatchObject(delivered);
    await send(continued);
    expect(await get()).toEqual(delivered);
    await f.finish('Another question\nWORK_NEEDS_INPUT');
    expect(await get()).toEqual(delivered);
  },
);

it('keeps the group running while another member needs an answer and scopes the question to its task', async () => {
  const f = await createDeliveryFixture();
  const { a, get, root } = await dispatch(f);
  await f.finish(
    'Choose a format\nWORK_NEEDS_INPUT',
    f.tasks.find((task) => task.id === root),
  );
  const { id } = await f.api('work/items/' + a.id + '/questions', {
    prompt: 'Which format?',
    blocking: true,
  });
  const view = await get('?wait_ms=1000');
  expect(view).toMatchObject({ status: 'running', attention: true, timed_out: false });
  expect(view.runs[0]).toMatchObject({
    result_id: root,
    question: { id, prompt: 'Which format?' },
    attention: { kind: 'answer_question', id },
  });
  expect(member(view.runs[0], await f.get(a), a.id)).toContain(t('awaitingReply'));
  expect(view.runs[1]).toMatchObject({ status: 'running' });
  expect(view.runs[1].attention).toBeUndefined();
});

it('selects the expected native turn when a single session resumes and pins its first delivery', async () => {
  const f = await createDeliveryFixture();
  const tasks: SceneTask[] = [];
  const turns: NonNullable<SubagentTaskDetail['turns']> = [];
  const id = 'agent_codex_session';
  function start(brief: string) {
    const turnId = 'turn' + (turns.length + 1);
    const activeTurnId = id + ':' + turnId;
    const createdAt = Date.now();
    tasks[0] = {
      id,
      executor: 'codex',
      nativeId: 'session',
      sceneId: '',
      workdir: f.project,
      status: 'running',
      activeTurnId,
      createdAt,
      brief,
    };
    turns.push({
      task: { ...tasks[0], id: activeTurnId },
      steps: [{ kind: 'started', input: brief, at: createdAt }],
    });
    return turnId;
  }
  const bridge = new AgentBridge([
    {
      id: 'codex',
      name: 'Codex',
      status: async () => ({ id: 'codex', name: 'Codex', available: true, canExecute: true }),
      list: async () => ({ projects: [], tasks }),
      start: async (_, brief, _model, created) => {
        start(brief);
        await created?.('session');
        return 'session';
      },
      send: async (_, message) => ({ turnId: start(message) }),
      read: async () => ({ taskId: id, steps: [], turns }),
      close() {},
      async cancel() {},
    },
  ]);
  f.network.bridge = bridge;
  onTestFinished(() => bridge.close());
  async function finish(output: string) {
    const turn = turns.at(-1)!;
    const endedAt = Date.now();
    Object.assign(turn.task, { status: 'done', endedAt });
    Object.assign(tasks[0], {
      status: 'done',
      endedAt,
      activeTurnId: undefined,
      latestTurnId: turn.task.id,
    });
    turn.steps.push({ kind: 'message', output, at: endedAt });
    bridge.invalidate();
    await f.network.collectResults();
  }
  const { get, a, send, finishOther } = await dispatch(f, 'codex');
  await finishOther();
  await finish('Checking\nWORK_PROGRESS');
  expect((await get()).runs[0]).toMatchObject({
    run_id: id,
    result_id: id + ':turn1',
    progress_only: true,
  });
  await send();
  const active = await get();
  expect(active).toMatchObject({ status: 'running', attention: false });
  expect(active.runs[0]).toMatchObject({ run_id: id, expected_turn_id: id + ':turn2' });
  expect(active.runs[0].result_id).toBeUndefined();
  expect(member(active.runs[0], await f.get(a), id, id + ':turn2')).toContain(t('running'));
  f.reopen().bridge = bridge;
  expect(await get()).toEqual(active);
  await finish('Ready\nWORK_DELIVERED');
  const pinned = await get();
  expect(pinned).toMatchObject({ status: 'done', attention: false });
  expect(pinned.runs[0]).toMatchObject({ result_id: id + ':turn2', delivery_version: 1 });
  await send();
  await finish('Revised\nWORK_DELIVERED');
  expect((await f.get(a)).executions?.at(-1)?.deliveryVersion).toBe(2);
  expect(await get()).toEqual(pinned);
  await send();
  await finish('Which version?\nA. First\nB. Revised\nWORK_NEEDS_INPUT');
  const [issue] = await f.api('work/blockers');
  const reply = { id: issue.id, action: 'retry', answers: ['Revised'] };
  tasks[0].latestTurnId = id + ':outside';
  bridge.invalidate();
  expect((await f.request('work/blockers', reply)).status).toBe(409);
  expect(turns).toHaveLength(4);
  tasks[0].latestTurnId = turns.at(-1)!.task.id;
  bridge.invalidate();
  await f.api('work/blockers', reply);
  expect(turns).toHaveLength(5);
  expect(turns.at(-1)?.steps[0].input).toMatch(/^Revised\n\n/);
  expect(await get()).toEqual(pinned);
});

it('ignores late Pi receipts, a new dispatch and questions unrelated to the cancelled group', async () => {
  const f = await createDeliveryFixture();
  const { a, parent, root, finishOther } = await dispatch(f);
  await finishOther();
  const child = await f.get(a);
  const group = (await f.get(parent)).runGroups![0];
  const next = 'sub_next';
  const late = {
    taskId: root,
    resultId: root,
    executor: 'internal',
    at: 1,
    status: 'done' as const,
    progressOnly: true as const,
  };
  child.runRoots = { [next]: root };
  child.activeRun = { taskId: next };
  child.executions = [late];
  const view = () =>
    workRunGroupSummary(
      { items: [child], results: [], pending: [], since: 0 },
      parent.id,
      group,
      false,
      () => ({ status: 'started', task_id: root }),
    ).runs[0];
  expect(view()).toMatchObject({ status: 'running', current_run_id: next });
  child.executions.unshift({
    taskId: next,
    resultId: next,
    executor: 'internal',
    at: 2,
    status: 'cancelled',
  });
  const pinned = view();
  expect(pinned).toMatchObject({ run_id: root, result_id: next, status: 'cancelled' });
  child.activeRun = { taskId: 'sub_new' };
  child.runIds.push('sub_new');
  child.executions.push({
    taskId: 'sub_new',
    resultId: 'sub_new',
    executor: 'internal',
    at: 3,
    status: 'done',
    deliveryVersion: 1,
  });
  child.questions = [{ id: 'new', prompt: 'Unrelated', options: [], status: 'open' }];
  expect(view()).toEqual(pinned);
});
