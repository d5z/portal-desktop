import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { newWorkItem, WorkItems } from '../../desktop/main/work/items';
import { WorkNetwork } from '../../desktop/main/work/network';
import { workProgressRows } from '../../desktop/renderer/chat/models/work-progress';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import type { WorkItem, WorkStage } from '../../desktop/shared/work/domain';

function item(scene: string, stage: WorkStage, runId?: string) {
  const row = newWorkItem(
    'work_' + randomUUID(),
    {
      title: stage,
      description: '',
      executor: '',
      projectId: '',
      parentId: '',
      stage,
      labels: [],
      priority: 'none',
      dueDate: '',
    },
    Date.now(),
    'being',
    scene,
  );
  if (runId) row.runIds.push(runId);
  if (runId && stage === 'in_progress') row.activeRun = { taskId: runId };
  if (runId && stage === 'done')
    row.executions = [
      {
        taskId: runId,
        resultId: runId,
        executor: 'agv',
        status: 'done',
        at: Date.now(),
      },
    ];
  return row;
}

function adapter(id: string) {
  return {
    id,
    name: id,
    status: vi.fn(async () => ({ id, name: id, available: true })),
    list: vi.fn<AgentAdapter['list']>(async (ids) => ({
      projects: [],
      tasks: [...(ids ?? [])].map((nativeId): SceneTask => ({
        id: 'agent_' + id + '_' + nativeId,
        executor: id,
        nativeId,
        sceneId: '',
        createdAt: 1,
        status: 'running',
      })),
    })),
    read: vi.fn<AgentAdapter['read']>(),
    start: vi.fn<AgentAdapter['start']>(),
    send: vi.fn<AgentAdapter['send']>(),
    cancel: vi.fn<AgentAdapter['cancel']>(),
    close: vi.fn(),
  };
}

async function fixture(...items: WorkItem[]) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-query-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const runtime = { directory, endpoint: 'test' };
  const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
  await ledger.update(runtime.endpoint, (data) => {
    data.items = items;
  });
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => runtime,
  );
  const codex = adapter('codex');
  const agv = adapter('agv');
  network.bridge = new AgentBridge([codex, agv]);
  network.readTasks = vi.fn(async () => ({ endpoint: runtime.endpoint, tasks: [] }));
  const read = async (operation: string, input: object = {}) =>
    JSON.parse(await network.context(operation + ' ' + JSON.stringify(input), undefined, 'here'));
  const get = async (path: string) => {
    const response = await network.handle(new Request('beings://desktop/api/' + path, {
      headers: { 'X-Being-Endpoint': 'test', 'X-Work-Scene': 'here' },
    }), 'desktop');
    expect(response.status).toBe(200);
    return response.json();
  };
  return { network, agv, codex, read, runtime, get };
}

it('publishes project session visibility only to desktop progress and keeps the session history', async () => {
  const { network, read, get } = await fixture();
  const task = { id: 'sub_old', sceneId: 'here', status: 'failed' as const, createdAt: 1 };
  network.readTasks = async () => ({ endpoint: 'test', tasks: [task] });
  for (const projectVisible of [false, true]) {
    expect(await read('session-visibility', { task_id: task.id, projectVisible }))
      .toEqual({ id: task.id, projectVisible });
    const hiddenProjectSessionIds = projectVisible ? [] : [task.id];
    expect(await get('subagent/tasks')).toMatchObject({ tasks: [task], hiddenProjectSessionIds });
    expect(await get('work/progress')).toMatchObject({ hiddenProjectSessionIds });
    expect(await read('progress')).not.toHaveProperty('hiddenProjectSessionIds');
  }
});

it.each([true, false])('retains hidden follow-ups across history cutoffs (already started: %s) and supports restore', async started => {
  const { network, read, get } = await fixture();
  const root = { id: 'sub_root', sceneId: 'here', status: 'done' as const, createdAt: 1 };
  const next = { ...root, id: 'sub_next', parentTaskId: root.id, createdAt: 2 };
  const last = { ...next, id: 'sub_last', parentTaskId: next.id, createdAt: 3, status: 'failed' as const, endedAt: Date.now() + 30 };
  let tasks: SceneTask[] = started ? [root, next, last] : [root];
  network.readTasks = async () => ({ endpoint: 'test', tasks });
  await read('session-visibility', { task_id: root.id, projectVisible: false });
  if (!started) {
    tasks = [root, next, last];
    await network.collectResults();
  }
  tasks = [last];
  expect(workProgressRows(await get('work/progress'), tasks, 'here')).toEqual([]);
  await read('session-visibility', { task_id: last.id, projectVisible: true });
  expect(workProgressRows(await get('work/progress'), tasks, 'here')).toMatchObject([
    { id: last.id, signal: 'attention' },
  ]);
});

it('keeps deleted task failures out of desktop alerts without changing history or hiding other work', async () => {
  const owner = item('here', 'blocked', 'sub_root');
  owner.runRoots = { sub_next: 'sub_root', sub_last: 'sub_root' };
  const { network, read, get } = await fixture(owner);
  const failed = { id: 'sub_root', sceneId: 'here', status: 'failed' as const, createdAt: 1 };
  const unrelated = { ...failed, id: 'sub_visible', createdAt: 4 };
  const tasks = [failed, unrelated];
  network.readTasks = async () => ({ endpoint: 'test', tasks });
  network.confirmCommand = async () => true;
  expect(await read('delete', { item_id: owner.id })).toEqual({ id: owner.id });
  const progress = await get('work/progress');
  expect(progress.targets).toEqual([]);
  expect(workProgressRows(progress, tasks, 'here').map(row => row.id)).toEqual([unrelated.id]);
  expect(workProgressRows(progress, [{ ...failed, id: 'sub_last', parentTaskId: 'sub_next' }], 'here')).toEqual([]);
  expect(await get('subagent/tasks')).toMatchObject({ tasks });
  expect(await read('progress')).not.toHaveProperty('hiddenProjectSessionIds');
});

it('filters the requested conversation before looking up external sessions and reuses saved receipts', async () => {
  const local = item('here', 'blocked');
  const other = item('elsewhere', 'in_progress', 'agent_codex_hidden');
  const done = item('elsewhere', 'done', 'agent_agv_finished');
  // Collection retains the original session link for later follow-ups.
  done.activeRun = { taskId: 'agent_agv_finished' };
  const { network, read, agv, codex } = await fixture(local, other, done);
  for (const operation of ['read-items', 'read-attention']) {
    for (const input of [{}, { scope: 'scene' }]) {
      expect((await read(operation, input)).entries).toMatchObject([{ id: local.id }]);
    }
  }
  expect(await read('read-item', { item_id: done.id })).toMatchObject({
    latest_run: { status: 'done' },
  });
  expect(codex.status).not.toHaveBeenCalled();
  expect(agv.status).not.toHaveBeenCalled();
  expect(network.readTasks).not.toHaveBeenCalled();
  expect((await read('read-items', { scope: 'all' })).entries).toHaveLength(3);
  expect(codex.list).toHaveBeenCalledWith(new Set(['hidden']));
  expect(agv.status).not.toHaveBeenCalled();
});

it('limits summaries to the active turn but keeps historical runs available through run.list', async () => {
  const current = item('here', 'in_progress', 'agent_agv_active');
  current.runIds.unshift('agent_codex_old');
  const { read, network, codex, agv } = await fixture(current);
  const input = { item_id: current.id };
  expect(await read('read-item', input)).toMatchObject({
    latest_run: { executor: 'agv', status: 'running' },
  });
  expect(agv.list).toHaveBeenCalledWith(new Set(['active']));
  expect(codex.status).not.toHaveBeenCalled();
  expect((await read('read-runs', input)).entries).toMatchObject([
    { run_id: 'agent_agv_active', status: 'running' },
    { run_id: 'agent_codex_old', status: 'running' },
  ]);
  expect(codex.list).toHaveBeenCalledWith(new Set(['old']));
  expect(network.readTasks).not.toHaveBeenCalled();
});

it('finds legacy Pi conversation links and status from a single read without probing native adapters', async () => {
  const legacy = item('', 'blocked', 'sub_legacy');
  const { network, agv, codex, read } = await fixture(legacy);
  network.readTasks = vi.fn<WorkNetwork['readTasks']>(async () => ({
    endpoint: 'test',
    tasks: [{ id: 'sub_legacy', sceneId: 'here', status: 'failed', createdAt: 1 }],
  }));
  expect((await read('read-items')).entries).toMatchObject([
    { id: legacy.id, latest_run: { status: 'failed' } },
  ]);
  expect(network.readTasks).toHaveBeenCalledTimes(1);
  expect(codex.status).not.toHaveBeenCalled();
  expect(agv.status).not.toHaveBeenCalled();
});

it('returns verified statuses and never treats an earlier receipt as completion of a stalled follow-up', async () => {
  const resumed = item('here', 'in_progress', 'agent_agv_reused');
  resumed.executions = item('here', 'done', 'agent_agv_reused').executions;
  const peer = item('here', 'in_progress', 'agent_codex_fast');
  const { read, agv, network } = await fixture(resumed, peer);
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  agv.list.mockImplementationOnce(async () => {
    enter();
    await slow;
    return { projects: [], tasks: [] };
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const list = read('read-items', { scope: 'all' });
    await entered;
    const single = read('read-item', { item_id: resumed.id });
    const check = expect(
      network.bridge!.selectedTasks(['agent_agv_reused'], { strict: true }),
    ).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(3000);
    await check;
    expect((await list).entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: peer.id,
          latest_run: expect.objectContaining({ status: 'running' }),
        }),
        expect.objectContaining({
          id: resumed.id,
          latest_run: expect.objectContaining({ status: 'submitted' }),
        }),
      ]),
    );
    expect((await single).latest_run.status).toBe('submitted');
    expect(agv.list).toHaveBeenCalledTimes(1);
  } finally {
    release();
    vi.useRealTimers();
  }
});

it('distinguishes an unavailable executor from an absent session on write checks', async () => {
  const agv = adapter('agv');
  const bridge = new AgentBridge([agv]);
  const check = () => bridge.selectedTasks(['agent_agv_absent'], { strict: true });
  agv.list.mockResolvedValueOnce({ projects: [], tasks: [] });
  expect(await check()).toEqual([]);
  agv.status.mockRejectedValueOnce(new Error('offline'));
  await expect(check()).rejects.toMatchObject({ status: 503 });
  agv.list.mockRejectedValueOnce(new Error('offline'));
  await expect(check()).rejects.toMatchObject({ status: 503 });
});

it('rejects a late status after the active Being changes', async () => {
  const active = item('here', 'in_progress', 'agent_agv_active');
  const { runtime, agv, read } = await fixture(active);
  agv.list.mockImplementationOnce(async () => {
    runtime.endpoint = 'different';
    return { projects: [], tasks: [] };
  });
  await expect(read('read-item', { item_id: active.id })).rejects.toThrow();
});

it('reads the requested Codex sessions and latest turns directly without discovering projects or threads', async () => {
  const { runtime, network, read } = await fixture(
    item('here', 'in_progress', 'agent_codex_known'),
    item('here', 'in_progress', 'agent_codex_empty'),
    item('here', 'in_progress', 'agent_codex_uncertain'),
    item('here', 'in_progress', 'agent_codex_missing'),
  );
  vi.stubEnv('CODEX_HOME', runtime.directory);
  const adapter = new CodexAdapter([process.execPath]);
  network.bridge = new AgentBridge([adapter]);
  vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(() => {});
  const rpc = vi
    .spyOn(JsonRpcProcess.prototype, 'request')
    .mockImplementation(async (method, params) => {
      const { threadId } = params as { threadId: string };
      if (threadId === 'missing') throw new Error('offline');
      if (method === 'thread/read')
        return {
          thread: { id: threadId, cwd: runtime.directory, updatedAt: 1, status: { type: 'idle' } },
        } as never;
      if (method === 'thread/turns/list')
        return {
          data:
            threadId === 'empty'
              ? []
              : [{ id: 'latest', status: threadId === 'known' ? 'inProgress' : 'unknown' }],
        } as never;
      return {} as never;
    });
  try {
    const { entries } = await read('read-items', { scope: 'scene' });
    const statuses = Object.fromEntries(
      entries.map(({ latest_run }: { latest_run: { id: string; status: string } }) => [
        latest_run.id,
        latest_run.status,
      ]),
    );
    expect(statuses).toEqual({
      agent_codex_known: 'running',
      agent_codex_empty: 'unknown',
      agent_codex_uncertain: 'unknown',
      agent_codex_missing: 'submitted',
    });
    expect(rpc.mock.calls.map(([method]) => method)).not.toContain('thread/list');
    expect(rpc.mock.calls.map(([method]) => method)).not.toContain('project/list');
    expect(rpc).toHaveBeenCalledWith(
      'thread/turns/list',
      expect.objectContaining({ threadId: 'known', limit: 1, sortDirection: 'desc' }),
    );
    await expect(
      network.bridge.selectedTasks(['agent_codex_missing'], { strict: true }),
    ).rejects.toMatchObject({ status: 503 });
  } finally {
    adapter.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});
