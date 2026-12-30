import { EventEmitter } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { publicSceneTasks } from '../../desktop/main/subagent/tasks';
import { createDesktopNotifications } from '../../desktop/main/app/desktop-notifications';
import { WorkItems, type WorkData } from '../../desktop/main/work/items';
import { WorkNetwork } from '../../desktop/main/work/network';
import { AppModel } from '../../desktop/renderer/app/models/app';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import type { DesktopAPI } from '../../desktop/shared/types';

const shown: (EventEmitter & { content: { title: string; body: string } })[] = [];
vi.mock('electron', () => ({
  app: { once() {}, getAppPath: () => process.cwd() },
  nativeImage: { createFromPath() {} },
  Notification: class extends EventEmitter {
    static isSupported() {
      return true;
    }
    constructor(readonly content: { title: string; body: string }) {
      super();
    }
    show() {
      shown.push(this);
    }
    close() {
      this.emit('close');
    }
  },
}));
vi.mock('../../desktop/main/app/system-theme', () => ({
  systemUsesDarkColors: () => false,
  watchSystemTheme: () => () => {},
}));

const endpoint = 'fixture';
const title = 'Same title';
const reason = 'Missing input file';

async function fixture() {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-alerts-')));
  const tasks: SceneTask[] = [];
  const store = { connection: { endpoint } };
  const runtime = { directory, endpoint, pid: 7 };
  const ready = { pid: runtime.pid, nonce: 'fixture' };
  await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify(ready));
  await writeFile(
    path.join(directory, '.portal-work.json'),
    JSON.stringify({
      ...ready,
      port: 4321,
      token: 'fixture',
      workReceipts: true,
    }),
  );
  onTestFinished(async () => {
    shown.length = 0;
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });
  const fetcher = vi.fn<typeof fetch>(async (_, init) => {
    const { scene_id, brief } = JSON.parse(String(init?.body));
    const id = 'sub_' + scene_id;
    tasks.push({ id, sceneId: scene_id, brief, createdAt: Date.now(), status: 'running' });
    return Response.json({ task_id: id }, { status: 201 });
  });
  async function open() {
    const focused = vi.fn(() => false);
    const alerts = await createDesktopNotifications({
      directory,
      store,
      development: false,
      townGeneration: () => 1,
      isQuitting: () => false,
      showWindow: () => {},
      window: () => ({ isDestroyed: () => false, isVisible: () => true, isFocused: focused }),
    } as unknown as Parameters<typeof createDesktopNotifications>[0]);
    let takeTarget!: () => unknown;
    alerts.registerIpc(
      (channel, handler) => {
        if (channel === 'beings:notification-target') takeTarget = handler as () => unknown;
      },
      (operation) => operation(),
      () => {},
    );
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => runtime,
      fetcher,
    );
    network.sceneIds = () => ['first', 'second', 'other'];
    network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
    network.readDetails = async (_, ids) =>
      ids.map((taskId) => ({
        taskId,
        steps: [{ kind: 'message', at: Date.now(), output: 'Completed' }],
      }));
    network.onRunFailed = alerts.onRunFailed;
    // The existing blocker prompt can focus the window immediately.
    network.onBlockersChanged = (_, prompt) => {
      if (prompt) focused.mockReturnValue(true);
    };
    const start = async (scene: string) => {
      const item = JSON.parse(
        await network.context(
          'create ' + JSON.stringify({ title, executor: 'internal' }),
          undefined,
          scene,
        ),
      );
      const run = JSON.parse(
        await network.context('run ' + JSON.stringify({ item_id: item.id }), undefined, scene),
      );
      return { item, task: tasks.find((task) => task.id === run.task_id)! };
    };
    return { network, start, takeTarget, focused, service: alerts.service };
  }
  const client = await open();
  await client.service.save({ enabled: true, scenes: true });
  return {
    ...client,
    open,
    store,
    tasks,
    fetcher,
    ledger: () => new WorkItems(path.join(directory, 'work-projects', 'items')),
  };
}

async function openAlert(takeNotificationTarget: () => unknown) {
  const app = new AppModel({
    appearance: async () => 'light',
    snapshot: async () => ({
      settings: { hasToken: false, endpoint },
      portal: {},
      chatScene: { scene_id: 'other' },
    }),
    takeNotificationTarget,
  } as unknown as DesktopAPI);
  await app.initialize();
  expect(app.view).toBe('work');
  return app.work;
}

it('routes only the failed same-name run and retains the failure across receipt updates and restart', async () => {
  const f = await fixture();
  const [success, failure] = await Promise.all([f.start('first'), f.start('second')]);
  expect(success.item.id).not.toBe(failure.item.id);
  await f.network.collectResults();
  expect(shown).toHaveLength(0);
  const endedAt = Date.now();
  Object.assign(success.task, { status: 'done', endedAt, callback: 'sent' });
  Object.assign(failure.task, { status: 'failed', endedAt, error: reason, callback: 'pending' });
  await Promise.all([f.network.collectResults(), f.network.collectResults()]);
  const saved = await f.ledger().read(endpoint);
  expect(saved.results).toHaveLength(2);
  expect(saved.blockers).toMatchObject([
    { itemId: failure.item.id, taskId: failure.task.id, sceneId: 'second', reason },
  ]);
  expect(saved.items.find((row) => row.id === success.item.id)?.stage).toBe('review');
  expect(saved.items.find((row) => row.id === failure.item.id)?.stage).toBe('blocked');
  expect(shown).toHaveLength(1);
  expect(shown[0].content.title).toContain('失败');
  expect(shown[0].content.body).not.toContain(reason);
  expect(shown[0].content.body).not.toContain(title);
  f.focused.mockReturnValue(false);
  failure.task.callback = 'sent';
  await f.network.collectResults();
  const reopened = await f.open();
  await reopened.network.collectResults();
  expect(
    (await reopened.network.snapshot()).items?.find((row) => row.id === failure.item.id),
  ).toMatchObject({ stage: 'blocked', reason, latestCallback: 'sent' });
  expect(shown).toHaveLength(1);
  shown[0].emit('click');
  const work = await openAlert(f.takeTarget);
  expect(work.selectedId).toBe(failure.task.id);
  expect(work.resultTurnId).toBe(failure.task.id);
  expect(f.takeTarget()).toBeNull();
});

it.each(['together', 'separate'] as const)(
  'keeps both alerts addressable when two failures commit %s',
  async (mode) => {
    const f = await fixture();
    const pair = await Promise.all([f.start('first'), f.start('second')]);
    const changed = vi.fn(f.network.onBlockersChanged!);
    f.network.onBlockersChanged = changed;
    for (const { task } of pair) {
      Object.assign(task, { status: 'failed', endedAt: Date.now(), error: reason });
      if (mode === 'separate') await f.network.collectResults();
    }
    await f.network.collectResults();
    expect((await f.ledger().read(endpoint)).blockers).toHaveLength(2);
    expect(shown).toHaveLength(2);
    expect(changed).toHaveBeenCalledWith(endpoint, false);
    expect(f.focused()).toBe(false);
    const targets = [...shown].reverse().map((alert) => {
      alert.emit('click');
      const target = f.takeTarget();
      alert.emit('click');
      expect(f.takeTarget()).toBeNull();
      return target;
    });
    expect(targets).toEqual(
      expect.arrayContaining(
        pair.map(({ task }) => ({
          channel: 'scenes',
          endpoint,
          sceneId: task.sceneId,
          failedRun: { taskId: task.id, resultId: task.id },
        })),
      ),
    );
  },
);

it('explains a system denial without copying native details or losing the failed run', async () => {
  const f = await fixture();
  const { item, task } = await f.start('first');
  Object.assign(task, { status: 'failed', endedAt: Date.now(), error: reason });
  await f.network.collectResults();
  expect(shown).toHaveLength(1);
  shown[0].emit('failed', {}, 'Error Domain=UNErrorDomain Code=1 "private detail"');
  shown[0].emit('click');
  expect(f.takeTarget()).toBeNull();
  expect(f.service.state.message).toContain('UNErrorDomain 1');
  expect(f.service.state.message).toContain('待你处理');
  expect(f.service.state.message).not.toContain('private detail');
  const reopened = await f.open();
  await reopened.network.collectResults();
  expect(shown).toHaveLength(1);
  expect((await f.ledger().read(endpoint)).blockers).toMatchObject([
    { itemId: item.id, taskId: task.id, reason },
  ]);
});

it.each([
  ['The operation couldn’t be completed. (UNErrorDomain error 1.)', true],
  ['无法完成操作。（UNErrorDomain错误1。）', true],
  ['Error Domain=UNErrorDomain Code=10', false],
] as const)('recognizes only the system denial code in %s', async (error, denied) => {
  const f = await fixture();
  f.service.test();
  shown[0].emit('failed', {}, error);
  expect(f.service.state.message.includes('UNErrorDomain 1')).toBe(denied);
});

it.each(['enabled', 'scenes', 'focused', 'other-being', 'background'] as const)(
  'keeps a single failure in Work without replay after %s',
  async (mode) => {
    const f = await fixture();
    if (mode === 'enabled' || mode === 'scenes') await f.service.save({ [mode]: false });
    if (mode === 'focused') f.focused.mockReturnValue(true);
    const { item, task } = await f.start('first');
    if (mode === 'other-being') f.store.connection.endpoint = 'other';
    Object.assign(task, { status: 'failed', error: reason, endedAt: Date.now(), callback: 'sent' });
    await f.network.collectResults();
    const expected = mode === 'background' ? 1 : 0;
    expect(shown).toHaveLength(expected);
    f.store.connection.endpoint = endpoint;
    f.focused.mockReturnValue(false);
    await f.service.save({ enabled: true, scenes: true });
    await f.network.collectResults();
    const restored = await f.open();
    await restored.network.collectResults();
    expect((await restored.network.snapshot()).items).toMatchObject([
      { id: item.id, stage: 'blocked', reason },
    ]);
    expect(shown).toHaveLength(expected);
  },
);

function nativeAgent(nativeId: string) {
  const task: SceneTask = {
    id: 'agent_codex_' + nativeId,
    executor: 'codex',
    nativeId,
    sceneId: 'first',
    status: 'running',
    createdAt: Date.now(),
  };
  const turn = task.id + ':1';
  const start = vi.fn(
    async (
      _directory: string,
      _message: string,
      _model: unknown,
      onCreated?: (id: string) => Promise<void>,
    ) => {
      await onCreated?.(nativeId);
      return nativeId;
    },
  );
  const bridge = new AgentBridge([
    {
      id: 'codex',
      name: 'Fixture',
      status: async () => ({ id: 'codex', name: 'Fixture', available: true }),
      list: async () => ({ projects: [], tasks: start.mock.calls.length ? [task] : [] }),
      start,
      read: async () => ({
        taskId: task.id,
        steps: [],
        turns: [
          {
            task: { ...task, id: turn },
            steps: [
              { kind: 'started', at: Date.now(), input: start.mock.calls[0][1] },
              { kind: 'message', at: Date.now(), output: 'Run report' },
            ],
          },
        ],
      }),
      send: async () => {},
      cancel: async () => {},
      close: () => {},
    },
  ]);
  return { task, turn, start, bridge };
}

it.each(['collect first', 'restart', 'refused', 'unconfirmed'])(
  'handles a rate-limited native launch with a Portal backup (%s)',
  async (mode) => {
    const f = await fixture();
    const { task, bridge, turn } = nativeAgent('primary');
    f.network.bridge = bridge;
    Object.assign(task, { status: 'failed', error: 'rate limit' });
    const { id } = JSON.parse(
      await f.network.context(
        'create ' + JSON.stringify({ title, executor: 'codex' }),
        undefined,
        'first',
      ),
    );
    let checkpoint: WorkData | undefined;
    const remember = WorkItems.prototype.rememberNative;
    vi.spyOn(WorkItems.prototype, 'rememberNative').mockImplementation(async function (
      this: WorkItems,
      ...args
    ) {
      await remember.apply(this, args);
      if (!args[2]) return;
      checkpoint = await f.ledger().read(endpoint);
      if (mode === 'collect first') await f.network.collectResults();
    });
    if (mode === 'refused' || mode === 'unconfirmed')
      f.fetcher.mockImplementation(async () =>
        Response.json({ error: reason }, { status: mode === 'refused' ? 403 : 503 }),
      );
    const response = await f.network.handle(
      new Request(`beings://desktop/api/work/items/${id}/runs`, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scene_id: 'first',
          request_id: 'primary',
          fallback_executor: 'internal',
        }),
      }),
    );
    expect(response.status).toBe(201);
    expect(checkpoint?.items[0].runIds).toEqual([]);
    if (mode === 'restart') {
      // Reopen the durable state between the native receipt and binding it to the item.
      await f.ledger().update(endpoint, (data) => Object.assign(data, checkpoint));
    }
    const client = mode === 'restart' ? await f.open() : f;
    client.network.bridge = bridge;
    await client.network.collectResults();
    await client.network.collectResults();
    const saved = await f.ledger().read(endpoint);
    expect(saved.results).toMatchObject([{ id: turn, workItemId: id, deferCallback: true }]);
    expect(f.fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/api/subagent/tasks',
    ]);
    const launch = saved.items[0].launches!.at(-1)!;
    expect(launch.replaces).toBe('primary');
    if (mode === 'unconfirmed') {
      expect(launch.status).toBe('unconfirmed');
      expect(saved.blockers).toMatchObject([{ checkOnly: true }]);
      expect(shown).toHaveLength(0);
      return;
    }
    expect(client.focused()).toBe(false);
    if (mode !== 'refused') {
      expect(saved.items[0].activeRun?.taskId).toBe('sub_first');
      expect(shown).toHaveLength(0);
      return;
    }
    expect(launch.status).toBe('failed');
    expect(saved.blockers).toMatchObject([{ itemId: id, launchId: launch.id, reason }]);
    const reopened = await f.open();
    reopened.network.bridge = bridge;
    await reopened.network.collectResults();
    expect(shown).toHaveLength(1);
    shown[0].emit('click');
    const work = await openAlert(client.takeTarget);
    expect(work.itemId).toBe(id);
    expect(work.dispatchFailure).toEqual({
      itemId: id,
      launchId: launch.id,
      blockerId: saved.blockers![0].id,
    });
    work.openPanel('items');
    expect(work.dispatchFailure).toBeUndefined();
  },
);

it.each([
  { order: 'collect first', scenario: 'backup succeeds' },
  { order: 'bind first', scenario: 'backup succeeds' },
  { order: 'collect first', scenario: 'backup fails' },
  { order: 'bind first', scenario: 'backup fails' },
  { order: 'collect first', scenario: 'same-scene peer' },
  { order: 'collect first', scenario: 'no fallback' },
  { order: 'collect first', scenario: 'non-switchable error' },
])('classifies a fast Portal failure ($order, $scenario)', async ({ order, scenario }) => {
  const f = await fixture();
  const changed = vi.fn(f.network.onBlockersChanged!);
  f.network.onBlockersChanged = changed;
  const failed = vi.fn(f.network.onRunFailed!);
  f.network.onRunFailed = failed;
  const alerts = () =>
    failed.mock.calls.map(([, , target]) =>
      'resultId' in target ? target.resultId : target.launchId,
    );
  const primary = 'sub_primary';
  const { task: backup, turn, start, bridge } = nativeAgent('backup');
  f.network.bridge = bridge;
  const limited = scenario !== 'non-switchable error';
  const switching = limited && scenario !== 'no fallback';
  const peers = scenario === 'same-scene peer' ? ['sub_independent'] : [];
  const { id } = JSON.parse(
    await f.network.context(
      'create ' + JSON.stringify({ title, executor: 'internal' }),
      undefined,
      'first',
    ),
  );
  let early: WorkData | undefined;
  f.fetcher
    .mockImplementationOnce(async (_, init) => {
      const key = new Headers(init?.headers).get('X-Work-Launch');
      const { scene_id } = JSON.parse(String(init?.body));
      const now = Date.now();
      f.tasks.push(
        ...publicSceneTasks(
          {
            tasks: [primary, ...peers].map((task_id) => ({
              task_id,
              scene_id,
              session:
                'work-' + (task_id === primary ? key : '73600000-0000-4000-8000-000000000001'),
              brief_head: title,
              status: 'failed',
              error: limited ? 'HTTP 429' : 'HTTP 403',
              created_ms: now,
              ended_ms: now,
            })),
          },
          new Set(['first']),
        ),
      );
      // The same task is already terminal in both orders. Only move collection across the receipt.
      if (order === 'collect first') {
        await f.network.collectResults();
        early = await f.ledger().read(endpoint);
      }
      return Response.json({ task_id: primary }, { status: 201 });
    })
    .mockImplementation(async () => Response.json({ delivered: true }));
  const response = await f.network.handle(
    new Request(`beings://desktop/api/work/items/${id}/runs`, {
      method: 'POST',
      headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scene_id: 'second', // Dispatch from another scene while retaining the item's source.
        request_id: 'first-run',
        fallback_executor: scenario === 'no fallback' ? undefined : 'codex',
      }),
    }),
  );
  expect(response.status).toBe(201);
  if (order === 'bind first') await f.network.collectResults();
  else {
    expect(early?.items[0].runIds).toEqual([]);
    expect(early?.results[0]).toMatchObject({ id: primary, status: 'failed', sceneId: 'first' });
    if (switching) expect.soft(early?.blockers?.map((row) => row.taskId) ?? []).toEqual(peers);
  }
  await f.network.collectResults();
  const saved = await f.ledger().read(endpoint);
  expect(saved.results.find((r) => r.id === primary)).toMatchObject({
    workItemId: id,
    status: 'failed',
  });
  const expected = switching ? peers : [primary];
  expect(saved.blockers?.map((b) => b.taskId) ?? []).toEqual(expected);
  expect(start).toHaveBeenCalledTimes(switching ? 1 : 0);
  expect.soft(alerts()).toEqual(expected);
  expect.soft(shown).toHaveLength(expected.length);
  if (!switching) return;

  expect.soft(changed.mock.calls.map(([, prompt]) => prompt)).toEqual(peers.map(() => false));
  expect(saved.items[0].activeRun?.taskId).toBe(backup.id);
  const success = scenario === 'backup succeeds';
  backup.endedAt = Date.now();
  backup.status = success ? 'done' : 'failed';
  if (!success) backup.error = 'rate limit';
  await f.network.collectResults();
  await f.network.collectResults();
  const final = await f.ledger().read(endpoint);
  const decisions = success ? [] : [...peers, turn];
  expect(final.items[0].stage).toBe(success ? 'review' : 'blocked');
  expect(final.blockers?.map((b) => b.inputTurnId ?? b.taskId) ?? []).toEqual(decisions);
  expect(alerts()).toEqual(decisions);
  expect(shown).toHaveLength(decisions.length);
  expect(start).toHaveBeenCalledTimes(1);
  if (!success) {
    shown.at(-1)!.emit('click');
    expect(f.takeTarget()).toMatchObject({ failedRun: { taskId: backup.id, resultId: turn } });
  }
});

it('routes a standalone subagent failure without a Work item or a callback', async () => {
  const f = await fixture();
  await f.network.collectResults();
  const id = 'sub_standalone';
  f.tasks.push({
    id,
    sceneId: 'first',
    status: 'failed',
    createdAt: Date.now(),
    endedAt: Date.now(),
    error: reason,
  });
  await f.network.collectResults();
  expect((await f.ledger().read(endpoint)).blockers).toMatchObject([{ taskId: id, reason }]);
  expect(shown).toHaveLength(1);
  shown[0].emit('click');
  expect(f.takeTarget()).toMatchObject({
    sceneId: 'first',
    failedRun: { taskId: id, resultId: id },
  });
});

it.each(['done', 'cancelled', 'timeout', 'interrupted', 'budget_exhausted'] as const)(
  'uses the %s outcome independently of a rejected receipt',
  async (status) => {
    const f = await fixture();
    const { task } = await f.start('first');
    Object.assign(task, { status, endedAt: Date.now(), callback: 'failed' });
    await f.network.collectResults();
    const saved = await f.ledger().read(endpoint);
    expect(saved.results).toMatchObject([{ id: task.id, status }]);
    if (status === 'done' || status === 'cancelled') {
      expect(shown).toHaveLength(0);
      return;
    }
    expect(saved.blockers?.[0]?.reason).toBeTruthy();
    expect(shown).toHaveLength(1);
    f.store.connection.endpoint = 'other';
    shown[0].emit('click');
    expect(f.takeTarget()).toBeNull();
  },
);

it('keeps native turn identity through HTTP retry and a second failure in the same session', async () => {
  const f = await fixture();
  const task: SceneTask = {
    id: 'agent_codex_one',
    executor: 'codex',
    nativeId: 'one',
    sceneId: 'first',
    status: 'failed',
    createdAt: Date.now(),
  };
  const turns = ['a', 'b'].map((id) => ({
    task: { ...task, id: task.id + ':' + id, error: reason },
    steps: [],
  }));
  const bridge = {
    snapshot: async () => ({ agents: [], tasks: [task] }),
    read: async () => ({ taskId: task.id, steps: [], turns }),
  } as unknown as NonNullable<WorkNetwork['bridge']>;
  f.fetcher
    .mockImplementationOnce(async () => new Response(null, { status: 503 }))
    .mockImplementation(async () => Response.json({ delivered: true }));
  for (const turn of turns) {
    await f.ledger().rememberNative(endpoint, task.id, {
      message: title,
      sceneId: task.sceneId,
      expectedTurn: turn.task.id,
      submittedAt: Date.now(),
    });
    const client = await f.open();
    client.network.bridge = bridge;
    await client.network.collectResults();
    client.focused.mockReturnValue(false);
    const result = (await f.ledger().read(endpoint)).results.at(-1)!;
    expect(result).toMatchObject({ id: turn.task.id, status: 'failed', summary: reason });
    if (turn === turns[0]) {
      expect(result.delivery?.retryAt).toBeDefined();
      vi.spyOn(Date, 'now').mockReturnValue(result.delivery!.retryAt!);
      await client.network.collectResults();
      expect((await f.ledger().read(endpoint)).results[0].delivered).toBe(true);
    }
    expect(shown).toHaveLength(1);
    shown.pop()!.emit('click');
    expect(client.takeTarget()).toMatchObject({
      endpoint,
      sceneId: 'first',
      failedRun: { taskId: task.id, resultId: turn.task.id },
    });
  }
  const events = f.fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(events.map((event) => event.event_id)).toEqual([
    turns[0].task.id,
    turns[0].task.id,
    turns[1].task.id,
  ]);
  expect(events[1]).toEqual(events[0]);
  expect(events[0]).toMatchObject({ status: 'failed', scene_id: 'first', task_id: task.id });
});
