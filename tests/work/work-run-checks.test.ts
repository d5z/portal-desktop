import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { SceneTaskObserver } from '../../desktop/main/subagent/tasks';
import { readSubagentActivity } from '../../desktop/main/subagent/activity';
import { WorkItems } from '../../desktop/main/work/items';
import type { SceneTask, SubagentTaskDetail } from '../../desktop/shared/subagent/tasks';
import { createDeliveryFixture } from './delivery-fixture';

afterEach(() => vi.restoreAllMocks());

const minute = 60_000;

it('checks a quiet Pi run once without failing, retrying or letting other chat reset the clock', async () => {
  const f = await createDeliveryFixture({ workChecks: true });
  const item = await f.make('Slow computation');
  await f.run(item);
  const { id, createdAt } = f.tasks[0];
  const clock = vi.spyOn(Date, 'now').mockReturnValue(createdAt + 14 * minute);
  f.network.chatSending = () => true;
  await f.network.collectResults();
  expect(f.checks).toEqual([]);
  clock.mockReturnValue(createdAt + 16 * minute);
  await Promise.all([f.network.collectResults(), f.network.collectResults()]);
  expect(f.checks).toMatchObject([
    {
      kind: 'silent',
      item_id: item.id,
      task_id: id,
      scene_id: f.scene,
      since: createdAt,
      event_id: expect.stringMatching(new RegExp('^' + item.id + ':check:[a-f0-9]{64}$')),
    },
  ]);
  const summary = () => f.api('work/items/' + item.id + '?view=summary');
  expect(await summary()).toMatchObject({
    stage: 'in_progress',
    attention: { kind: 'check_run', id },
    latest_run: { status: 'running', check: { kind: 'silent', since: createdAt } },
  });
  expect(await f.api('work/attention')).toMatchObject([
    { id: item.id, check: { reason: expect.any(String) } },
  ]);
  expect(await f.api('work/blockers')).toEqual([]);
  await f.reopen().collectResults();
  expect(f.checks).toHaveLength(1);
  expect(f.tasks).toHaveLength(1);
  expect(f.callbacks).toEqual([]);
  f.details.set(id, {
    taskId: id,
    steps: [{ kind: 'tool-result', at: Date.now(), output: 'partial' }],
  });
  await f.network.collectResults();
  expect((await summary()).attention).toBeNull();
  expect(await f.api('work/attention')).toEqual([]);
  clock.mockReturnValue(createdAt + 32 * minute);
  await f.network.collectResults();
  expect(f.checks).toHaveLength(2);
  expect(f.checks[1].event_id).not.toBe(f.checks[0].event_id);
  await f.finish('Complete\nWORK_DELIVERED');
  expect(await summary()).toMatchObject({
    stage: 'review',
    attention: { kind: 'review_delivery' },
  });
});

async function native(start = true) {
  const f = await createDeliveryFixture({ workChecks: true });
  const nativeId = 'session',
    id = 'agent_codex_' + nativeId,
    turnId = id + ':original';
  const task: SceneTask = {
    id,
    nativeId,
    sceneId: '',
    executor: 'codex',
    workdir: f.project,
    createdAt: Date.now(),
    status: 'running',
    activeTurnId: turnId,
  };
  const turns: NonNullable<SubagentTaskDetail['turns']> = [];
  const launch = vi.fn(async (brief: string) => {
    task.createdAt = Date.now();
    task.brief = brief;
    turns.push({
      task: { ...task, id: turnId },
      steps: [{ kind: 'started', input: brief, at: task.createdAt }],
    });
    return nativeId;
  });
  const bridge = new AgentBridge([
    {
      id: 'codex',
      name: 'Codex',
      status: async () => ({ id: 'codex', name: 'Codex', available: true, canExecute: true }),
      list: async () => ({ projects: [], tasks: [task] }),
      start: async (_, brief, _model, created) => {
        await created?.(nativeId);
        return launch(brief);
      },
      send: async () => {
        throw new Error('Do not send again');
      },
      read: async () => ({ taskId: id, steps: [], turns }),
      close() {},
      async cancel() {},
    },
  ]);
  onTestFinished(() => bridge.close());
  f.network.bridge = bridge;
  const item = await f.make('Native', { executor: 'codex' });
  if (start)
    await f.api('work/items/' + item.id + '/runs', {
      request_id: 'initial',
      executor: 'codex',
      scene_id: f.scene,
    });
  const collect = async (reopen = false) => {
    if (reopen) f.reopen().bridge = bridge;
    bridge.invalidate();
    await f.network.collectResults();
  };
  const ledger = () => new WorkItems(path.join(f.root, 'work-projects', 'items'));
  const summary = () => f.api('work/items/' + item.id + '?view=summary');
  return { f, item, task, turns, turnId, id, nativeId, collect, ledger, summary, launch };
}

it('persists native questions, expires closed inputs and pauses the clock for approval', async () => {
  const { f, item, task, turnId, collect, summary, launch } = await native();
  const at = task.createdAt;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at + minute);
  task.waiting = {
    kind: 'input',
    turnId,
    requestId: 'q',
    since: Date.now(),
    questions: [
      {
        id: 'format',
        prompt: 'Which format?',
        options: ['CSV', 'PDF'],
        optionsOnly: true,
        descriptions: ['table', 'document'],
      },
    ],
  };
  await collect();
  const [q] = (await f.get(item)).questions!;
  expect(q).toMatchObject({
    status: 'open',
    prompt: 'Which format?',
    options: ['CSV', 'PDF'],
    resume: {
      taskId: task.id,
      sceneId: f.scene,
      native: {
        turnId,
        requestId: 'q',
        questionId: 'format',
        optionsOnly: true,
        descriptions: ['table', 'document'],
      },
    },
  });
  expect(await summary()).toMatchObject({
    attention: { kind: 'answer_question', id: q.id },
    latest_run: { check: { kind: 'input' } },
  });
  await collect(true);
  expect((await f.get(item)).questions).toEqual([q]);
  expect(f.checks).toMatchObject([{ kind: 'input', turn_id: turnId }]);
  task.waiting = { kind: 'approval', turnId, requestId: 'permission', since: Date.now() };
  await collect();
  clock.mockReturnValue(at + 30 * minute);
  await collect(true);
  expect((await f.get(item)).questions).toMatchObject([
    { status: 'deferred', resume: { native: { expired: true } } },
  ]);
  expect(f.checks.map((row) => row.kind)).toEqual(['input', 'approval']);
  expect(await summary()).toMatchObject({
    stage: 'in_progress',
    attention: { kind: 'check_run' },
    latest_run: { check: { kind: 'approval' } },
  });
  delete task.waiting;
  await collect();
  expect(await f.api('work/attention')).toEqual([]);
  clock.mockReturnValue(at + 44 * minute);
  await collect();
  expect(f.checks).toHaveLength(2);
  clock.mockReturnValue(at + 46 * minute);
  await collect();
  expect(f.checks.at(-1)?.kind).toBe('silent');
  expect(launch).toHaveBeenCalledTimes(1);
});

it('uses only the activity of children explicitly awaited by the observed native turn', async () => {
  const { f, task, turnId, collect, summary } = await native();
  const at = task.createdAt;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at + 16 * minute);
  task.waiting = { kind: 'child', turnId, requestId: 'wait', since: at, childIds: ['sub_child'] };
  const child: SceneTask = {
    id: 'sub_child',
    sceneId: f.scene,
    status: 'running',
    createdAt: at,
    lastActivityAt: at + 12 * minute,
  };
  const unrelated = { ...child, id: 'sub_other' };
  f.tasks.push(child, unrelated);
  await collect();
  expect(f.checks).toEqual([]);
  clock.mockReturnValue(at + 28 * minute);
  unrelated.lastActivityAt = Date.now();
  await collect();
  expect(f.checks).toMatchObject([{ kind: 'child', turn_id: turnId }]);
  expect(await summary()).toMatchObject({
    latest_run: { check: { kind: 'child', child_ids: [child.id] } },
  });
  child.lastActivityAt = Date.now();
  await collect();
  expect((await summary()).attention).toBeNull();
});

it.each(['expectedTurn', 'requestId'])(
  'only clears an offline warning for the matching %s and records the late result once',
  async (binding) => {
    const { f, item, task, turns, turnId, collect, ledger, summary } = await native();
    const original = turns[0];
    original.steps[0].requestId = 'request-A';
    await ledger().update('fixture', (data) => {
      if (binding === 'expectedTurn') data.pending[0].expectedTurn = turnId;
      else data.pending[0].requestId = 'request-A';
    });
    task.status = 'unknown';
    await collect(true);
    const blockers = await f.api('work/blockers');
    expect(blockers).toMatchObject([{ itemId: item.id, checkOnly: true }]);
    task.status = 'running';
    task.activeTurnId = task.id + ':other';
    turns.push({
      task: { ...task, id: task.activeTurnId },
      steps: [{ kind: 'started', requestId: 'request-B', input: task.brief, at: Date.now() }],
    });
    await collect();
    await collect(true);
    expect(await f.api('work/blockers')).toEqual(blockers);
    expect(f.checks).toMatchObject([{ kind: 'offline', task_id: task.id }]);
    expect((await ledger().read('fixture')).pending).toMatchObject([{ offlineNotified: true }]);
    expect((await f.get(item)).executions || []).toEqual([]);
    Object.assign(original.task, { status: 'done', endedAt: Date.now() });
    original.steps.push({ kind: 'message', at: Date.now(), output: 'Delivered A\nWORK_DELIVERED' });
    await collect();
    await collect(true);
    expect(await f.api('work/blockers')).toEqual([]);
    expect(await summary()).toMatchObject({ stage: 'review', latest_run: { result_id: turnId } });
    expect(f.callbacks).toMatchObject([{ event_id: turnId }]);
    expect((await f.get(item)).executions).toMatchObject([
      { resultId: turnId, deliveryVersion: 1 },
    ]);
  },
);

it('reminds once for an unconfirmed native launch, recovers its original turn and never resubmits', async () => {
  const { f, item, task, nativeId, turnId, turns, collect, ledger, summary, launch } =
    await native(false);
  const prompt = 'original dispatch';
  await ledger().update('fixture', (data) => {
    data.items[0].launches = [
      {
        id: 'initial',
        sceneId: f.scene,
        status: 'starting',
        recovery: {
          key: randomUUID(),
          executor: 'codex',
          submittedAt: task.createdAt,
          planVersion: 1,
          nativeId,
          promptHash: createHash('sha256').update(prompt).digest('hex'),
        },
      },
    ];
  });
  await collect(true);
  await collect();
  await collect(true);
  expect(f.checks).toMatchObject([
    { kind: 'unconfirmed', item_id: item.id, launch_id: 'initial', scene_id: f.scene },
  ]);
  expect(await summary()).toMatchObject({
    dispatch: 'unconfirmed',
    attention: { kind: 'check_dispatch' },
  });
  turns.push({
    task: { ...task, id: turnId },
    steps: [{ kind: 'started', input: prompt, at: task.createdAt }],
  });
  await collect();
  await collect(true);
  expect(await summary()).toMatchObject({
    stage: 'in_progress',
    attention: null,
    latest_run: { id: task.id },
  });
  expect((await ledger().read('fixture')).pending).toMatchObject([{ expectedTurn: turnId }]);
  expect(launch).not.toHaveBeenCalled();
  expect(f.checks).toHaveLength(1);
});

it('keeps checks local on a legacy Portal and retries after the original scene supports checks', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Waiting');
  await f.run(item);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(f.tasks[0].createdAt + 16 * minute);
  await f.network.collectResults();
  const blocked = (await f.get(item)).activeRun?.check;
  expect(blocked).toMatchObject({
    kind: 'silent',
    callback: { delivered: false, retryAt: expect.any(Number) },
  });
  expect(f.checks).toEqual([]);
  expect(f.callbacks).toEqual([]);
  const file = path.join(f.root, '.portal-work.json');
  const capability = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...capability, workChecks: true }));
  clock.mockReturnValue(blocked!.callback!.retryAt!);
  f.reopen().sceneIds = () => ['unrelated'];
  await f.network.collectResults();
  expect(f.checks).toEqual([]);
  await f.reopen().collectResults();
  await f.reopen().collectResults();
  expect(f.checks).toMatchObject([{ kind: 'silent', scene_id: f.scene, item_id: item.id }]);
});

it('does not turn a muted task into an unsolicited reminder or miss its local check', async () => {
  const f = await createDeliveryFixture({ workChecks: true });
  const item = await f.make('Muted', { notifyBeing: false });
  await f.run(item);
  vi.spyOn(Date, 'now').mockReturnValue(f.tasks[0].createdAt + 16 * minute);
  await f.network.collectResults();
  expect((await f.get(item)).activeRun?.check).toMatchObject({ kind: 'silent' });
  expect(f.checks).toEqual([]);
  expect(f.callbacks).toEqual([]);
});

it('binds a live native run once and rejects another turn’s waiting request', async () => {
  const { f, task, turnId, collect, ledger, summary, item } = await native();
  await collect();
  expect((await ledger().read('fixture')).pending).toMatchObject([{ expectedTurn: turnId }]);
  const other = task.id + ':other';
  task.activeTurnId = other;
  task.waiting = {
    kind: 'input',
    turnId: other,
    requestId: 'new',
    since: Date.now(),
    questions: [{ id: 'question', prompt: 'Unrelated?', options: [] }],
  };
  vi.spyOn(Date, 'now').mockReturnValue(task.createdAt + 16 * minute);
  await collect(true);
  expect((await f.get(item)).questions ?? []).toEqual([]);
  expect(await summary()).toMatchObject({
    latest_run: { status: 'unknown', check: { kind: 'offline', turn_id: turnId } },
  });
  expect(f.checks).toMatchObject([{ kind: 'offline', turn_id: turnId }]);
});

it('caches only Pi progress timestamps and ignores heartbeat and billing writes', async () => {
  const f = await createDeliveryFixture({ workChecks: true });
  const item = await f.make('Streaming');
  await f.run(item);
  const { id, createdAt } = f.tasks[0];
  await writeFile(
    path.join(f.root, 'ledger.json'),
    JSON.stringify({
      tasks: [
        {
          task_id: id,
          scene_id: f.scene,
          status: 'running',
          created_ms: createdAt,
        },
      ],
    }),
  );
  const observer = new SceneTaskObserver(
    () => {},
    () => new Set([f.scene]),
  );
  onTestFinished(() => observer.close());
  const read = vi.fn(async () => [await readSubagentActivity(f.root, id)]);
  f.network.readTasks = async () => ({
    endpoint: 'fixture',
    tasks: await observer.configure(f.root),
  });
  f.network.readDetails = read;
  const journal = path.join(f.root, 'task-' + id + '.jsonl');
  const append = (kind: string, at: number) =>
    appendFile(journal, JSON.stringify({ kind, at, output: 'delta' }) + '\n');
  await append('message-delta', createdAt);
  await append('heartbeat', createdAt + 16 * minute);
  vi.spyOn(Date, 'now').mockReturnValue(createdAt + 16 * minute);
  await f.network.collectResults();
  await f.network.collectResults();
  expect(read).toHaveBeenCalledTimes(1);
  expect(f.checks).toMatchObject([{ kind: 'silent', since: createdAt }]);
  await append('billing', Date.now());
  await f.network.collectResults();
  expect(read).toHaveBeenCalledTimes(2);
  expect((await f.get(item)).activeRun?.check?.kind).toBe('silent');
  await append('message-delta', Date.now());
  await f.network.collectResults();
  expect(read).toHaveBeenCalledTimes(3);
  expect((await f.get(item)).activeRun?.check).toBeUndefined();
  expect(f.checks).toHaveLength(1);
});

it('keeps the first check when the same native session starts and finishes another tracked turn', async () => {
  const { f, item, task, turns, turnId, collect, ledger } = await native();
  await collect();
  task.status = 'unknown';
  await collect();
  const warning = await f.api('work/blockers');
  expect(warning).toMatchObject([{ checkOnly: true }]);
  const next = task.id + ':second';
  const submittedAt = Date.now() + 1;
  task.activeTurnId = next;
  task.status = 'running';
  turns.push({
    task: { ...task, id: next },
    steps: [{ kind: 'started', input: 'Second', at: submittedAt }],
  });
  await ledger().update('fixture', (data) => {
    data.pending.push({
      taskId: task.id,
      expectedTurn: next,
      message: 'Second',
      sceneId: f.scene,
      submittedAt,
    });
    data.items.find((row) => row.id === item.id)!.activeRun = { taskId: task.id, submittedAt };
  });
  await collect(true);
  expect((await f.get(item)).activeRun?.check).toBeUndefined();
  expect(await f.api('work/blockers')).toEqual(warning);
  const [entry] = await f.api('work/attention');
  expect(entry.check.reason).toBe(warning[0].reason);
  expect(entry.reason).toBeUndefined();
  expect(f.checks).toHaveLength(1);
  Object.assign(task, { status: 'done', activeTurnId: undefined, latestTurnId: next });
  Object.assign(turns[1].task, { status: 'done', endedAt: submittedAt + 50 });
  turns[1].steps.push({ kind: 'message', at: submittedAt + 50, output: 'Second delivery' });
  await collect(true);
  expect(await f.api('work/blockers')).toEqual(warning);
  expect((await ledger().read('fixture')).pending).toMatchObject([{ expectedTurn: turnId }]);
  Object.assign(turns[0].task, { status: 'done', endedAt: submittedAt - 1 });
  turns[0].steps.push({ kind: 'message', at: submittedAt - 1, output: 'First delivery' });
  await collect(true);
  expect(await f.api('work/blockers')).toEqual([]);
  expect((await ledger().read('fixture')).pending).toHaveLength(0);
  expect((await f.get(item)).executions?.map((row) => [row.resultId, row.deliveryVersion])).toEqual(
    [
      [turnId, undefined],
      [next, 1],
    ],
  );
});
