import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { workCliCommand } from '../../desktop/main/work/commands';
import { WorkItems } from '../../desktop/main/work/items';
import { subagentModelGroups } from '../../desktop/main/work/model-selection';
import { WorkNetwork } from '../../desktop/main/work/network';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { sceneProgressReader } from '../../desktop/renderer/work/runtime/scene-progress';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import { workSessionTransport } from '../../desktop/shared/work/transport';

const primary = { provider: 'first-profile', model: 'model-a' };
const alternative = { provider: 'second-profile', model: 'model-b' };
const groups = [primary, alternative].map(({ provider, model }) => ({
  id: provider,
  name: provider,
  models: [{ id: model, name: model }],
}));
const endpoint = 'test-being';
const directories: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    directories.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

async function fixture(admission?: Promise<void>) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-subagent-models-')));
  directories.push(directory);
  const ready = { pid: 23, nonce: 'test' };
  await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify(ready));
  const capabilities = (modelSelection: boolean) =>
    writeFile(
      path.join(directory, '.portal-work.json'),
      JSON.stringify({
        ...ready,
        port: 4321,
        token: 'test',
        modelSelection,
      }),
    );
  await capabilities(true);
  const tasks: SceneTask[] = [];
  const runtime = { directory, endpoint, pid: ready.pid };
  const calls: { taskId: string; path: string; body: Record<string, unknown> }[] = [];
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => runtime,
    async (url, init) => {
      const taskId = 'sub_reply_' + calls.length;
      calls.push({
        taskId,
        path: new URL(String(url)).pathname,
        body: JSON.parse(String(init?.body)),
      });
      await admission;
      return Response.json({ task_id: taskId }, { status: 201 });
    },
  );
  network.subagentModels = async () => groups;
  network.readTasks = async () => ({ endpoint: runtime.endpoint, tasks, subagentReady: true });
  network.sceneIds = () => ['scene'];
  const transport: typeof fetch = (url, init) => network.handle(new Request(url, init));
  const request = (path: string, body?: object) =>
    transport('beings://desktop/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  const command = async (operation: string, input: object) => {
    const parsed = workCliCommand(operation + ' --input ' + JSON.stringify(input));
    if ('help' in parsed) throw new Error(parsed.help);
    return JSON.parse(await network.context(parsed.command, undefined, 'scene', parsed.workInput));
  };
  return { network, tasks, runtime, calls, transport, request, command, capabilities };
}

it('replays Pi session and follow-up receipts locally without adding client keys to Portal requests', async () => {
  const { command, calls, tasks } = await fixture();
  const start = { executor: 'internal', brief: 'Inspect local files', request_id: 'open-1' };
  const created = await command('run start-session', start);
  expect(created.task_id).toBe('sub_reply_0');
  expect(await command('run start-session', start)).toMatchObject({ task_id: created.task_id });
  tasks.push({
    id: created.task_id,
    status: 'done',
    brief: start.brief,
    sceneId: 'scene',
    createdAt: 1,
  });
  const followUp = { task_id: created.task_id, message: 'Check again', request_id: 'turn-1' };
  const turn = await command('run send', followUp);
  expect(turn.task_id).toBe('sub_reply_1');
  tasks.length = 0;
  expect(await command('run send', followUp)).toMatchObject({ task_id: turn.task_id });
  expect(
    await command('run request-status', { operation: 'run.send', request_id: 'turn-1' }),
  ).toMatchObject({ task_id: turn.task_id, status: 'submitted' });
  expect(calls).toHaveLength(2);
  expect(calls[0].body).not.toHaveProperty('request_id');
  expect(calls[1].body).toEqual({ message: followUp.message });
});

it('lists only the active Being’s models without a native bridge and discards late results', async () => {
  const { network, runtime, request, command } = await fixture();
  expect((await network.snapshot()).agents?.[0].capabilities?.models).toBe(true);
  expect(await (await request('work/agents/internal/models')).json()).toEqual(groups);
  expect(await command('run models', { executor: 'internal' })).toMatchObject({ groups });
  const pending = request('work/agents/internal/models');
  runtime.endpoint = 'other-being';
  expect((await pending).status).toBe(409);
});

it('keeps legacy Pi retries and strips only the verified local turn before calling Portal', async () => {
  const { tasks, command, calls } = await fixture();
  for (const id of ['sub_old', 'sub_next'])
    tasks.push({ id, sceneId: 'scene', createdAt: 1, status: 'failed' });
  await expect(command('run retry', { task_id: 'sub_next', input_turn_id: 'sub_old' }))
    .rejects.toThrow('work_turn_changed');
  expect(calls).toEqual([]);
  expect(await command('run retry', { task_id: 'sub_old' })).toEqual({ task_id: 'sub_reply_0' });
  expect(await command('run retry', { task_id: 'sub_next', input_turn_id: 'sub_next', modelSelection: alternative }))
    .toEqual({ task_id: 'sub_reply_1' });
  expect(calls).toEqual([
    { path: '/api/subagent/tasks/sub_old/retry', taskId: 'sub_reply_0', body: {} },
    { path: '/api/subagent/tasks/sub_next/retry', taskId: 'sub_reply_1', body: { modelSelection: alternative } },
  ]);
});

it('reads local scene progress independently of the model catalog and rejects a late Being switch', async () => {
  const { network, runtime, transport, command } = await fixture();
  const task = await command('task create', { title: 'Local progress' });
  const progress = () =>
    transport('beings://desktop/api/work/progress', {
      headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': 'scene' },
    });
  const catalog = vi.fn(async () => {
    throw new Error('unavailable configuration');
  });
  network.subagentModels = catalog;
  const response = await progress();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ targets: [{ id: task.id }] });
  expect(catalog).not.toHaveBeenCalled();
  const pending = progress();
  runtime.endpoint = 'other-being';
  expect((await pending).status).toBe(409);
});

function delayCatalog(network: WorkNetwork) {
  let release!: () => void;
  const pending = new Promise<typeof groups>((resolve) => {
    release = () => resolve(groups);
  });
  network.subagentModels = () => pending;
  return release;
}

it('publishes chat tasks before a delayed catalog, then updates the plan picker independently', async () => {
  const { network, transport, command } = await fixture();
  vi.stubGlobal('fetch', transport);
  const work = new WorkModel();
  work.configure(endpoint);
  const task = await command('task create', { title: 'Report' });
  const publish = vi.fn();
  const reader = sceneProgressReader(work, 'scene', publish);
  const release = delayCatalog(network);
  await reader.refresh();
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ targets: [expect.objectContaining({ id: task.id })] }),
  );
  expect(publish.mock.calls[0][0]).not.toHaveProperty('subagentModels');
  release();
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
  expect(publish.mock.calls[1][0]).toEqual({ ...publish.mock.calls[0][0], subagentModels: groups });

  network.subagentModels = async () => {
    throw new Error('unavailable');
  };
  await reader.refresh();
  await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(publish.mock.calls[0][0]));
  expect(publish).not.toHaveBeenCalledWith(null);
  reader.dispose();
});

it('invalidates the previous model catalog without hiding local tasks during a refresh', async () => {
  const { network, transport, command } = await fixture();
  vi.stubGlobal('fetch', transport);
  const work = new WorkModel();
  work.configure(endpoint);
  const first = await command('task create', { title: 'First' });
  const publish = vi.fn();
  const reader = sceneProgressReader(work, 'scene', publish);
  await reader.refresh();
  await vi.waitFor(() => expect(publish.mock.lastCall?.[0].subagentModels).toEqual(groups));
  const second = await command('task create', { title: 'Second' });
  let release!: () => void;
  network.subagentModels = () =>
    new Promise((resolve) => {
      release = () => resolve([]);
    });
  const refreshing = reader.refresh();
  expect(publish.mock.lastCall?.[0]).not.toHaveProperty('subagentModels');
  await refreshing;
  const local = publish.mock.lastCall?.[0];
  expect(local.targets).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: first.id }),
      expect.objectContaining({ id: second.id }),
    ]),
  );
  expect(local).not.toHaveProperty('subagentModels');
  release();
  await vi.waitFor(() =>
    expect(publish.mock.lastCall?.[0]).toEqual({ ...local, subagentModels: [] }),
  );
  reader.dispose();
});

it.each(['account', 'scene', 'tasks'])(
  'ignores late plan models after a change of %s',
  async (change) => {
    const { network, transport } = await fixture();
    vi.stubGlobal('fetch', transport);
    const work = new WorkModel();
    work.configure(endpoint);
    const publish = vi.fn();
    const reader = sceneProgressReader(work, 'scene', publish);
    const release = delayCatalog(network);
    await reader.refresh();
    expect(publish).toHaveBeenCalledTimes(1);
    if (change === 'scene') reader.dispose();
    else if (change === 'account') work.configure('other-being');
    else {
      network.subagentModels = async () => [];
      await reader.refresh();
    }
    publish.mockClear();
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(publish).not.toHaveBeenCalled();
    reader.dispose();
  },
);

it('lists gateway IDs once and keeps saved and unsaved task selections valid after a default switch', async () => {
  const { network, request, command } = await fixture();
  const config = {
    provider: 'portal-custom',
    model: primary.model,
    thinking: 'medium',
    inherit_model: true,
    api_key_configured: true,
  };
  const saved = {
    ...config,
    id: primary.provider,
    name: primary.model,
    isDefault: true,
    selfHosted: true,
  };
  const imported = { ...saved, id: 'custom', selfHosted: false, isDefault: false };
  let live: string[] | null = [primary.model, 'family/new'];
  network.subagentModels = async (purpose) =>
    subagentModelGroups({ ...config, profiles: [saved, imported] }, live, purpose);
  const { groups } = await command('run models', { executor: 'internal' });
  expect(groups.map((g: { id: string }) => g.id)).toEqual(['self-hosted', 'custom']);
  expect(groups[0].models).toEqual([
    { id: primary.model, name: primary.model, savedProvider: primary.provider },
    { id: 'family/new', name: 'family/new' },
  ]);
  const save = (provider: string, model: string) =>
    request('work/items', {
      title: 'Release',
      executor: 'internal',
      modelSelection: { provider, model },
    });
  expect((await save(primary.provider, primary.model)).ok).toBe(true);
  expect((await save('custom', 'family/new')).status).toBe(400);
  expect((await save('self-hosted', 'family/new')).ok).toBe(true);
  expect((await save('self-hosted', 'absent')).status).toBe(400);
  // An empty catalog hides the group but old tasks can still resolve a saved ID.
  live = [];
  expect((await command('run models', { executor: 'internal' })).groups).toEqual([groups[1]]);
  expect(await (await request('work/agents/internal/models')).json()).toEqual([groups[1]]);
  expect((await save('self-hosted', primary.model)).ok).toBe(true);
  expect((await save(primary.provider, primary.model)).ok).toBe(true);
  expect((await save('self-hosted', 'family/new')).status).toBe(400);
  expect((await save('self-hosted', '')).status).toBe(400);
  live = null;
  expect((await command('run models', { executor: 'internal' })).groups).toEqual([groups[1]]);
  expect(await (await request('work/agents/internal/models')).json()).toEqual([groups[1]]);
  expect((await save(primary.provider, primary.model)).ok).toBe(true);
});

it.each(['explicit', 'split'])(
  'replays a legacy %s task creation receipt with a model choice',
  async (kind) => {
    const { runtime, command, network } = await fixture();
    const ledger = new WorkItems(path.join(runtime.directory, 'work-projects', 'items'));
    const requestId = kind === 'explicit' ? 'original' : undefined;
    const splitRef =
      kind === 'split'
        ? await ledger.saveSplit(endpoint, 'scene', { title: 'Report', body: 'Draft' })
        : undefined;
    // Earlier clients serialized the model immediately before the stage in creation receipts.
    const original = await ledger.create(
      endpoint,
      {
        title: 'Report',
        description: '',
        projectId: '',
        executor: 'internal',
        modelSelection: null,
        stage: 'todo',
        priority: 'none',
        labels: [],
        dueDate: '',
        parentId: '',
      },
      'being',
      splitRef ? { id: splitRef, sceneId: 'scene' } : undefined,
      'scene',
      undefined,
      requestId,
    );
    const replay = await command('task create', {
      title: 'Report',
      executor: 'internal',
      modelSelection: null,
      request_id: requestId,
      splitRef,
    });
    expect(replay.id).toBe(original.id);
    expect((await network.snapshot()).items).toHaveLength(1);
  },
);

it('saves and dispatches each goal child with its own configured profile', async () => {
  let admit!: () => void;
  const pending = new Promise<void>((resolve) => {
    admit = resolve;
  });
  const { command, network, calls } = await fixture(pending);
  const goal = await command('goal create', { title: 'Publication' });
  const parent = await command('task create', { title: 'Release', goalIds: [goal.id] });
  const tasks = await Promise.all(
    [primary, alternative].map(async (modelSelection, index) =>
      command('task create', {
        title: 'Chapter ' + index,
        executor: 'internal',
        modelSelection,
        parentId: parent.id,
        goalIds: [goal.id],
      }),
    ),
  );
  await command('task update', { item_id: tasks[0].id, description: 'Updated chapter' });
  const parallel = {
    item_id: parent.id,
    request_id: 'chapters',
    runs: tasks.map(({ id }) => ({ item_id: id })),
  };
  await command('run parallel', parallel);
  // Both calls must reach Portal before either gets a receipt.
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  admit();
  await vi.waitFor(async () => {
    const saved = (await network.snapshot()).items!;
    for (let i = 0; i < tasks.length; i++) {
      const child = saved.find((item) => item.id === tasks[i].id)!;
      expect(child.runIds).toHaveLength(1);
      expect(child.modelSelection).toEqual(tasks[i].modelSelection);
    }
  });
  const status = await command('run group', { item_id: parent.id, request_id: 'chapters' });
  for (const [i, child] of tasks.entries()) {
    const receipt = status.runs.find((row: { item_id: string }) => row.item_id === child.id);
    expect(receipt.status).toBe('running');
    const sent = calls.find((call) => call.taskId === receipt.run_id)!;
    expect(sent.body.brief).toContain(child.title);
    expect(sent.body.modelSelection).toEqual([primary, alternative][i]);
  }
  await command('run parallel', parallel);
  expect(calls).toHaveLength(2);
});

it('rejects mismatched and removed profiles at save and launch without default fallback', async () => {
  const { command, request, calls, network } = await fixture();
  const fields = { title: 'Release', executor: 'internal', modelSelection: primary };
  const item = await command('task create', fields);
  for (const modelSelection of [
    { model: primary.model },
    { ...primary, model: alternative.model },
  ]) {
    const response = await request('work/items', { ...fields, modelSelection });
    expect(response.status).toBe(400);
  }
  network.subagentModels = async () => groups.slice(1);
  await expect(command('run start', { item_id: item.id })).rejects.toThrow('Subagent');
  expect(calls).toEqual([]);
});

it('forwards model changes, inheritance and explicit default resets to Portal only on eligible turns', async () => {
  const { tasks, transport, request, calls, network, capabilities } = await fixture();
  const session = workSessionTransport('internal', endpoint, 'scene', transport);
  await session.start('', 'Start', primary);
  expect(calls[0].body).toMatchObject({ modelSelection: primary, brief: 'Start' });
  const task: SceneTask = {
    id: 'sub_1',
    sceneId: 'scene',
    createdAt: 1,
    status: 'failed',
    modelSelection: primary,
  };
  tasks.push(task);
  await session.send(task, 'Inherit', { action: 'messages' });
  await session.send(task, 'Change', { action: 'messages', modelSelection: alternative });
  await session.send(task, 'Reset', { action: 'messages', modelSelection: null });
  expect(calls[1].body).toEqual({ message: 'Inherit' });
  expect(calls[2].body).toEqual({ message: 'Change', modelSelection: alternative });
  expect(calls[3].body).toEqual({ message: 'Reset', modelSelection: null });
  const retry = await request('subagent/tasks/sub_1/retry', { modelSelection: alternative });
  expect(retry.status).toBe(201);
  expect(calls[4].body).toEqual({ modelSelection: alternative });
  task.status = 'running';
  await session.send(task, 'Adjust', { action: 'steer', modelSelection: alternative });
  await session.send(task, '', { action: 'cancel', modelSelection: alternative });
  expect(calls[5].body).toEqual({ message: 'Adjust' });
  expect(calls[6].body).toEqual({});
  task.status = 'done';
  network.subagentModels = async () => groups.slice(1);
  await expect(session.send(task, 'No fallback', { action: 'messages' })).rejects.toThrow(
    'Subagent',
  );
  await capabilities(false);
  await expect(session.start('', 'Old Portal', alternative)).rejects.toThrow('Portal');
  expect(calls).toHaveLength(7);
  await session.start('', 'Default');
  expect(calls[7].body).not.toHaveProperty('modelSelection');
});

it('keeps the next model per session through steering, failed submissions and switches', async () => {
  const work = new WorkModel();
  work.configure(endpoint);
  const task: SceneTask = {
    id: 'sub_one',
    sceneId: 'scene',
    status: 'running',
    createdAt: 1,
    modelSelection: primary,
  };
  const other: SceneTask = { ...task, id: 'sub_two' };
  work.snapshot = { endpoint, tasks: [task, other], subagentReady: true };
  work.selectedId = task.id;
  const posts: unknown[] = [];
  let reject = false;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      if (reject) return Response.json({ error: 'rejected' }, { status: 400 });
      return Response.json({ task_id: 'sub_next' });
    }
    return Response.json(url.endsWith(task.id) ? { taskId: task.id, steps: [] } : work.snapshot);
  });
  expect(work.runs.sessionModel).toEqual(primary);
  work.runs.selectSessionModel(alternative);
  work.drafts[task.id] = 'Adjust this turn';
  await work.send();
  expect(posts[0]).not.toHaveProperty('modelSelection');
  work.selectedId = other.id;
  expect(work.runs.sessionModel).toEqual(primary);
  work.selectedId = task.id;
  work.snapshot.tasks[0].status = 'failed';
  expect(work.runs.sessionModel).toEqual(alternative);
  work.drafts[task.id] = 'New turn';
  reject = true;
  await expect(work.send()).rejects.toThrow('rejected');
  expect(posts[1]).toEqual({ message: 'New turn', modelSelection: alternative });
  expect(work.runs.sessionModel).toEqual(alternative);
  expect(work.drafts[task.id]).toBe('New turn');
  reject = false;
  await expect(work.retry(task, 'scene')).rejects.toThrow();
  expect(posts).toHaveLength(2);
  await work.retry(work.selected!.tasks.at(-1)!, 'scene');
  expect(posts[2]).toEqual({ modelSelection: alternative });
  work.runs.selectSessionModel(null);
  await work.send();
  expect(posts[3]).toEqual({ message: 'New turn', modelSelection: null });
  work.runs.selectSessionModel(alternative);
  work.configure('other');
  expect(work.runs.sessionModel).toBeUndefined();
});
