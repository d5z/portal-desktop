import { withoutWorkOutputDirectory } from '../../desktop/shared/work/prompts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, onTestFinished, vi } from 'vitest';
import { workTaskProgress } from '../../desktop/renderer/chat/models/work-progress';
import type { WorkSceneProgress } from '../../desktop/shared/work/split';
import { taskStageChoices } from '../../desktop/renderer/work/tasks/task-row';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { workItemSignal } from '../../desktop/shared/work/domain';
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
    b,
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
  ['needs_input', 'answer_executor', 'awaitingReply'],
  ['no_output', 'inspect_blocker', 'noFinalOutput'],
] as const)(
  'tracks Pi %s through a group follow-up, delivery and restart',
  async (flag, kind, label) => {
    const f = await createDeliveryFixture();
    const { a, parent, get, replay, root, send, finishOther } = await dispatch(f);
    await finishOther();
    const task = f.tasks.find((task) => task.id === root)!;
    if (flag === 'needs_input') await f.ask('Choose a format', ['HTML', 'PDF'], task);
    else await f.deny(task);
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
    await f.finish('First delivered');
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
    await f.ask('Another question', ['Yes', 'No']);
    expect(await get()).toEqual(delivered);
  },
);

it.each(['Working\nWORK_PROGRESS', 'Which format?\nA. PDF\nB. HTML\nWORK_NEEDS_INPUT', ''])(
  'closes the Pi group on native completion with output %j',
  async (output) => {
    const f = await createDeliveryFixture();
    const { a, get, root, finishOther } = await dispatch(f);
    await finishOther();
    await f.finish(
      output,
      f.tasks.find((task) => task.id === root),
    );
    expect(await get()).toMatchObject({
      status: 'done',
      attention: false,
      runs: [
        { run_id: root, status: 'done', delivery_version: 1 },
        { status: 'done', delivery_version: 1 },
      ],
    });
    expect((await f.get(a)).stage).toBe('review');
    expect(await f.api('work/blockers')).toEqual([]);
  },
);

it('keeps the group running while another member needs an answer and scopes the question to its task', async () => {
  const f = await createDeliveryFixture();
  const { a, get, root } = await dispatch(f);
  await f.ask(
    'Choose a format',
    ['HTML', 'PDF'],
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
  function ask(prompt: string, options: string[]) {
    turns.at(-1)!.steps.push({
      kind: 'tool',
      name: 'request_user_input_async',
      callId: 'question',
      input: JSON.stringify({ questions: [{ prompt, options }] }),
      at: Date.now(),
    });
  }
  async function finish(output?: string) {
    const turn = turns.at(-1)!;
    const endedAt = Date.now();
    Object.assign(turn.task, { status: 'done', endedAt });
    Object.assign(tasks[0], {
      status: 'done',
      endedAt,
      activeTurnId: undefined,
      latestTurnId: turn.task.id,
    });
    if (output !== undefined) turn.steps.push({ kind: 'message', output, at: endedAt });
    bridge.invalidate();
    await f.network.collectResults();
  }
  const { get, a, send, finishOther } = await dispatch(f, 'codex');
  await finishOther();
  ask('Which format?', ['TXT', 'HTML']);
  await finish();
  expect((await get()).runs[0]).toMatchObject({
    run_id: id,
    result_id: id + ':turn1',
    needs_input: true,
    attention: { kind: 'answer_executor' },
  });
  const [question] = await f.api('work/blockers');
  await f.api('work/blockers', { id: question.id, action: 'retry', answers: ['HTML'] });
  expect(withoutWorkOutputDirectory(turns[1].steps[0].input!)).toBe('HTML');
  const active = await get();
  expect(active).toMatchObject({ status: 'running', attention: false });
  expect(active.runs[0]).toMatchObject({ run_id: id, expected_turn_id: id + ':turn2' });
  expect(active.runs[0].result_id).toBeUndefined();
  expect(member(active.runs[0], await f.get(a), id, id + ':turn2')).toContain(t('running'));
  f.reopen().bridge = bridge;
  expect(await get()).toEqual(active);
  await finish('Checking\nWORK_PROGRESS');
  const pinned = await get();
  expect(pinned).toMatchObject({ status: 'done', attention: false });
  expect(pinned.runs[0]).toMatchObject({
    result_id: id + ':turn2',
    delivery_version: 1,
    output: 'Checking\nWORK_PROGRESS',
  });
  await send();
  await finish('Revised\nWORK_DELIVERED');
  expect((await f.get(a)).executions?.at(-1)?.deliveryVersion).toBe(2);
  expect(await get()).toEqual(pinned);
  await send();
  ask('Which version?', ['First', 'Revised']);
  await finish('Ready\nWORK_DELIVERED');
  const [issue] = await f.api('work/blockers');
  expect(issue.inputRequest.questions[0].options).toEqual(['First', 'Revised']);
  const reply = { id: issue.id, action: 'retry', answers: ['Revised'] };
  tasks[0].latestTurnId = id + ':outside';
  bridge.invalidate();
  expect((await f.request('work/blockers', reply)).status).toBe(409);
  expect(turns).toHaveLength(4);
  tasks[0].latestTurnId = turns.at(-1)!.task.id;
  bridge.invalidate();
  await f.api('work/blockers', reply);
  expect(turns).toHaveLength(5);
  expect(withoutWorkOutputDirectory(turns.at(-1)!.steps[0].input!)).toBe('Revised');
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

it('shows every Pi approval in its own group member and keeps both runs attached until settlement', async () => {
  const f = await createDeliveryFixture({ workChecks: true });
  const { a, b, get, root } = await dispatch(f);
  const dialogs = new ApprovalDialogs(
    () => {},
    undefined,
    () => 'fixture',
  );
  f.network.approvalWaitSince = (endpoint, task) => dialogs.taskWaitSince(endpoint, task);
  const [first, second] = (await get()).runs;
  const ask = (taskId: string) =>
    dialogs.request({
      taskId,
      title: 'File',
      message: 'Write',
      detail: 'report.txt',
      signal: new AbortController().signal,
    });
  const one = ask(root);
  const two = ask(second.run_id!);
  expect(dialogs.taskWaitSince('other', root)).toBeUndefined();
  await f.network.collectResults();
  await f.network.collectResults();
  const pending = await get();
  expect(pending).toMatchObject({ status: 'running', attention: true });
  for (const [index, row] of pending.runs.entries()) {
    expect(row).toMatchObject({ check_kind: 'approval', attention: { kind: 'check_run' } });
    const item = await f.get(index === 0 ? a : b);
    expect(member(row, item, row.run_id!, row.run_id!)).toContain('等待审批');
    expect(workItemSignal(item, [item])?.label).toBe('等待审批');
  }
  const progress: WorkSceneProgress = await f.api('work/progress');
  const target = progress.targets.find((item) => item.id === a.id)!;
  expect(workTaskProgress(target)).toMatchObject({ signal: 'waiting', status: '等待审批' });
  const locked = (await f.network.snapshot()).items!.find((item) => item.id === a.id)!;
  expect(taskStageChoices(locked).map((option) => option.value)).toEqual(['in_progress']);
  expect(f.checks.map((row) => row.kind)).toEqual(['approval', 'approval']);
  expect((await f.request('work/items/' + a.id, { stage: 'review' }, 'PATCH')).status).toBe(409);
  expect(
    (await f.request('work/items/order', { id: a.id, before: '', stage: 'blocked' })).status,
  ).toBe(409);
  expect(
    (await f.request('work/items/batch', { ids: [first.item_id, second.item_id], stage: 'todo' }))
      .status,
  ).toBe(409);
  dialogs.answer(dialogs.current()!.id, true);
  expect(await one).toBe(true);
  await f.network.collectResults();
  const next = await get();
  expect(next.runs[0].attention).toBeUndefined();
  expect(next.runs[1].check_kind).toBe('approval');
  dialogs.answer(dialogs.current()!.id, false);
  expect(await two).toBe(false);
  await f.deny(f.tasks.find((task) => task.id === second.run_id)!);
  await f.finish(
    'Done',
    f.tasks.find((task) => task.id === root),
  );
  const settled = await get();
  expect(settled).toMatchObject({ status: 'attention', attention: true });
  expect(settled.runs[0].delivery_version).toBe(1);
  const unlocked = (await f.network.snapshot()).items!.find((item) => item.id === a.id)!;
  expect(taskStageChoices(unlocked).some((option) => option.value === 'done')).toBe(true);
  expect(settled.runs[1]).toMatchObject({
    no_output: true,
    attention: { kind: 'inspect_blocker' },
  });
  expect(settled.runs[1].delivery_version).toBeUndefined();
  expect(f.tasks).toHaveLength(2);
});

it('identifies a failed archive by its native result in the group and task views', async () => {
  const f = await createDeliveryFixture();
  const child = { ...(await f.make('Report')), executor: 'codex' };
  const taskId = 'agent_codex_session';
  const resultId = taskId + ':turn2';
  child.runIds = [taskId];
  child.stage = 'delivery_failed';
  child.executions = [
    {
      taskId,
      resultId,
      status: 'done',
      executor: 'codex',
      at: 2,
      deliveryError: 'Missing report.md',
    },
  ];
  const group = workRunGroupSummary(
    { items: [child], results: [], pending: [], since: 0 },
    'parent',
    { id: 'pair', launchId: 'dispatch', sceneId: f.scene, runs: [{ itemId: child.id }] },
    false,
    () => ({ status: 'started', task_id: taskId }),
  );
  expect(group.runs[0]).toMatchObject({
    status: 'done',
    result_id: resultId,
    attention: { kind: 'check_delivery', id: resultId, reason: 'Missing report.md' },
  });
  expect(member(group.runs[0], child, child.id)).toContain('交付归档失败');
});
