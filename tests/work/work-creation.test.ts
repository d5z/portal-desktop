import {ClientCapabilityRuntime} from '../../desktop/main/capabilities/runtime';
import {workCapability} from '../../desktop/main/work/capability';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { ClientCommandServer } from '../../desktop/main/portal/client-server';
import { workCliCommand } from '../../desktop/main/work/commands';
import { WorkItems } from '../../desktop/main/work/items';
import { WorkNetwork } from '../../desktop/main/work/network';
import * as persist from '../../desktop/main/work/persist';

const request = { request_id: 'save-report-1' };
const task = { ...request, title: 'Report', executor: 'agv', modelSelection: { model: 'test' } };

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-creation-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const runtime = { directory, endpoint: 'first' };
  const adapter = (id: string) => ({
    id,
    name: id,
    status: vi.fn(async () => ({
      id,
      name: id,
      available: true,
      capabilities: { models: id === 'agv' },
    })),
    list: vi.fn(async () => ({ projects: [], tasks: [] })),
    start: vi.fn<AgentAdapter['start']>(),
    read: vi.fn<AgentAdapter['read']>(),
    send: vi.fn<AgentAdapter['send']>(),
    cancel: vi.fn<AgentAdapter['cancel']>(),
    close: vi.fn(),
  });
  const agv = adapter('agv');
  const other = adapter('codex');
  const open = () => {
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => runtime,
    );
    network.bridge = new AgentBridge([agv, other]);
    network.sceneIds = () => ['scene', 'other'];
    network.readTasks = vi.fn(async () => ({ endpoint: runtime.endpoint, tasks: [] }));
    network.permissionMode = () => 'full-access';
    network.onChanged = vi.fn();
    const command = async (
      action: string,
      input: object,
      scene = 'scene',
      signal?: AbortSignal,
    ) => {
      const parsed = workCliCommand(`task ${action} --input ${JSON.stringify(input)}`, true);
      if ('help' in parsed) throw new Error(parsed.help);
      return JSON.parse(await network.context(parsed.command, signal, scene, parsed.workInput));
    };
    return { network, command };
  };
  return { ...open(), open, runtime, agv, other };
}

function pauseOperation() {
  let release!: () => void;
  let enter!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  return {
    entered,
    release,
    pause: () => {
      enter();
      return wait;
    },
  };
}

function pauseSource(network: WorkNetwork) {
  const gate = pauseOperation();
  network.resolveChatSource = async (_, sceneId) => {
    await gate.pause();
    return { sceneId, seq: 12 };
  };
  return gate;
}

it('validates the selected executor and model without loading session histories or probing peers', async () => {
  const { command, network, agv, other } = await fixture();
  expect(await command('create', task)).toMatchObject({
    executor: 'agv',
    modelSelection: task.modelSelection,
    stage: 'todo',
    runIds: [],
  });
  expect(network.readTasks).not.toHaveBeenCalled();
  expect(agv.list).not.toHaveBeenCalled();
  expect(other.status).not.toHaveBeenCalled();
  expect(agv.start).not.toHaveBeenCalled();
  await expect(command('create', { title: 'Bad', executor: 'missing' })).rejects.toThrow(/执行器/);
  await expect(
    command('create', { title: 'Bad', executor: 'agv', modelSelection: { model: '' } }),
  ).rejects.toThrow(/模型/);
  await expect(
    command('create', { title: 'Bad', executor: other.id, modelSelection: task.modelSelection }),
  ).rejects.toThrow(/模型/);
  expect(network.onChanged).toHaveBeenCalledTimes(1);
});

it('joins concurrent creates and replays the receipt offline without republishing the task', async () => {
  const { command, network, open } = await fixture();
  const [created, duplicate] = await Promise.all([
    command('create', task),
    command('create', task),
  ]);
  expect(duplicate.id).toBe(created.id);
  expect(network.onChanged).toHaveBeenCalledTimes(1);
  const reopened = open();
  reopened.network.bridge = undefined;
  reopened.network.resolveChatSource = vi.fn().mockRejectedValue(new Error('history is offline'));
  expect(await reopened.command('create', task)).toMatchObject({ id: created.id });
  await expect(reopened.command('create', { ...task, title: 'Another' })).rejects.toThrow(
    /不同的创建参数/,
  );
  expect(reopened.network.resolveChatSource).not.toHaveBeenCalled();
  expect(reopened.network.onChanged).not.toHaveBeenCalled();
});

it('keeps a registered project independent of native session catalogs', async () => {
  const { command, network, runtime } = await fixture();
  const project = await network.handle(
    new Request('beings://desktop/api/subagent/projects', {
      method: 'POST',
      headers: { 'X-Being-Endpoint': runtime.endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Reports' }),
    }),
  );
  expect(project.ok).toBe(true);
  const projectId = (await project.json()).id;
  expect(await command('create', { ...task, projectId })).toMatchObject({ projectId });
  expect(network.readTasks).not.toHaveBeenCalled();
});

it('shows supported list inputs when a client guesses a page offset', async () => {
  const { command } = await fixture();
  await expect(command('list', { offset: 2 })).rejects.toThrow(/offset.*scope.*cursor/);
});

it('never resolves a missing confirmation in the unscoped conversation', async () => {
  const { command, network } = await fixture();
  await command('create', task, '');
  await expect(
    command('create-status', { ...request, splitRef: 'missing' }, ''),
  ).rejects.toMatchObject({ status: 400 });
  const splitRef = await network.saveSplit('first', 'scene', { title: 'Plan', body: 'Report' });
  const linked = await command('create', { ...task, splitRef }, '');
  expect(await command('create-status', { ...request, splitRef }, '')).toMatchObject({
    status: 'created',
    item_id: linked.id,
  });
});

it('reads a creation by its Being, scene and request ID before and after persistence and deletion', async () => {
  const { command, network, runtime, open } = await fixture();
  const pause = pauseSource(network);
  const creating = command('create', task);
  await pause.entered;
  let id: string;
  try {
    await expect(command('create', { ...task, title: 'Different' })).rejects.toThrow(
      /不同的创建参数/,
    );
    expect(await command('create-status', request)).toEqual({ ...request, status: 'pending' });
    expect(network.onChanged).not.toHaveBeenCalled();
  } finally {
    pause.release();
    id = (await creating).id;
  }
  expect(network.onChanged).toHaveBeenCalledTimes(1);
  const reopened = open();
  const status = () => reopened.command('create-status', request);
  expect(await status()).toMatchObject({ ...request, status: 'created', item_id: id });
  expect(
    await reopened.command('create-status', { ...request, scene_id: 'scene' }, 'other'),
  ).toEqual({ ...request, status: 'unknown' });
  await expect(reopened.command('create-status', { request_id: 'bad/id' })).rejects.toMatchObject({
    status: 400,
  });
  runtime.endpoint = 'second';
  expect(await status()).toEqual({ ...request, status: 'unknown' });
  runtime.endpoint = 'first';
  await reopened.command('delete', { item_id: id });
  expect(await status()).toMatchObject({ ...request, status: 'deleted' });
  await expect(reopened.command('create', task)).rejects.toThrow(/已删除/);
  expect(reopened.network.onChanged).toHaveBeenCalledTimes(1);
  expect(reopened.network.readTasks).not.toHaveBeenCalled();
});

it.each(['abort', 'switch'])(
  'prevents a late task write after %s during source lookup',
  async (action) => {
    const { command, network, runtime } = await fixture();
    const pause = pauseSource(network);
    const controller = new AbortController();
    const creating = command('create', task, 'scene', controller.signal);
    await pause.entered;
    if (action === 'abort') controller.abort();
    else runtime.endpoint = 'second';
    pause.release();
    await expect(creating).rejects.toThrow();
    const ledger = new WorkItems(path.join(runtime.directory, 'work-projects', 'items'));
    for (const endpoint of ['first', 'second'])
      expect((await ledger.read(endpoint)).items).toEqual([]);
    expect(network.onChanged).not.toHaveBeenCalled();
    runtime.endpoint = 'first';
    expect(await command('create-status', request)).toMatchObject({ status: 'unknown' });
  },
);

it('waits for a late preflight to pass before acknowledging a pending write', async () => {
  const { command, network } = await fixture();
  const source = pauseSource(network);
  const disk = pauseOperation();
  const write = persist.writeWorkJson;
  const spy = vi.spyOn(persist, 'writeWorkJson').mockImplementationOnce(async (...args) => {
    await disk.pause();
    return write(...args);
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const controller = new AbortController();
    const reply = vi.fn();
    const creating = command('create', task, 'scene', controller.signal).then(reply);
    await source.entered;
    await vi.advanceTimersByTimeAsync(6500);
    expect(reply).not.toHaveBeenCalled();
    source.release();
    await disk.entered;
    await creating;
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ...request, status: 'pending' }));
    controller.abort();
    const retry = command('create', task);
    disk.release();
    expect(await retry).toMatchObject({ stage: 'todo' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(network.onChanged).toHaveBeenCalledTimes(1);
  } finally {
    source.release();
    disk.release();
    spy.mockRestore();
    vi.useRealTimers();
  }
});

it.each(['lookup', 'write'])('handles a slow local command during %s', async (step) => {
  const { runtime, network, command, open, agv } = await fixture();
  const file = path.join(runtime.directory, 'client.json');
  let original!: Promise<string>;
  const server = new ClientCommandServer(
    file,
    () => runtime.endpoint,
    {},
    new ClientCapabilityRuntime([workCapability((command,signal,sceneId,input)=>{
      original = network.context(command, signal, sceneId,input);
      return original;
    })],async()=>{}),
  );
  await server.start();
  const { port, token } = JSON.parse(await readFile(file, 'utf8'));
  const gate = step === 'lookup' ? pauseSource(network) : pauseOperation();
  const write = persist.writeWorkJson;
  if (step === 'write')
    vi.spyOn(persist, 'writeWorkJson').mockImplementationOnce(async (...args) => {
      await gate.pause();
      return write(...args);
    });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const response = fetch(`http://127.0.0.1:${port}/command`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        endpoint: runtime.endpoint,
        verb: 'capability',
        sceneId: 'scene',
        call:{capability:'work',operation:'task.create',input:task,allowExec:true,supervised:false},
      }),
    });
    await gate.entered;
    await vi.advanceTimersByTimeAsync(step === 'lookup' ? 8001 : 6001);
    vi.useRealTimers();
    const { error, text } = await (await response).json();
    if (step === 'lookup') {
      expect(error).toContain('task.create-status');
      expect(error).toContain('request_id');
    } else {
      expect(error).toBeUndefined();
      expect(JSON.parse(text)).toMatchObject({
        ...request,
        status: 'pending',
        next_step: expect.stringContaining('task.create-status'),
        suggested_call: { operation: 'task.create-status', input: request },
      });
    }
    expect(network.onChanged).not.toHaveBeenCalled();
    expect(await command('create-status', request)).toMatchObject({
      status: step === 'lookup' ? 'unknown' : 'pending',
    });
    if (step === 'lookup') {
      // A fresh request can finish even if the cancelled lookup never responds.
      network.resolveChatSource = undefined;
      await command('create', task);
      gate.release();
      await expect(original).rejects.toThrow();
    } else {
      gate.release();
      await vi.waitFor(async () => {
        expect(await command('create-status', request)).toMatchObject({ status: 'created' });
      });
    }
    const reopened = open();
    const saved = await reopened.command('create-status', request);
    expect(saved.status).toBe('created');
    expect(await reopened.command('create', task)).toMatchObject({
      id: saved.item_id,
      stage: 'todo',
      runIds: [],
    });
    expect(network.onChanged).toHaveBeenCalledTimes(1);
    expect(agv.start).not.toHaveBeenCalled();
  } finally {
    gate.release();
    vi.useRealTimers();
    await original?.catch(() => {});
    vi.restoreAllMocks();
    await server.close();
  }
});

it('does not publish a failed write after returning pending', async () => {
  const { network, command } = await fixture();
  const gate = pauseOperation();
  const write = vi.spyOn(persist, 'writeWorkJson').mockImplementationOnce(async () => {
    await gate.pause();
    throw new Error('disk full');
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const creation = command('create', task);
    await gate.entered;
    await vi.advanceTimersByTimeAsync(6001);
    expect(await creation).toMatchObject({ ...request, status: 'pending' });
    gate.release();
    vi.useRealTimers();
    await vi.waitFor(async () => {
      expect(await command('create-status', request)).toMatchObject({ status: 'unknown' });
    });
    expect(network.onChanged).not.toHaveBeenCalled();
    const created = await command('create', task);
    expect(await command('create-status', request)).toMatchObject({
      status: 'created',
      item_id: created.id,
    });
    expect(network.onChanged).toHaveBeenCalledTimes(1);
  } finally {
    gate.release();
    write.mockRestore();
    vi.useRealTimers();
  }
});

it('discards a failed write and allows retry with the original request', async () => {
  const { network, command } = await fixture();
  const write = vi.spyOn(persist, 'writeWorkJson').mockRejectedValueOnce(new Error('disk full'));
  try {
    await expect(command('create', task)).rejects.toThrow();
    expect(await command('create-status', request)).toMatchObject({ status: 'unknown' });
    expect(network.onChanged).not.toHaveBeenCalled();
    const created = await command('create', task);
    expect(await command('create-status', request)).toMatchObject({
      status: 'created',
      item_id: created.id,
    });
  } finally {
    write.mockRestore();
  }
});

it('commits note and question receipts with the task across retries and reloads', async () => {
  const { command, open } = await fixture();
  const { id: item_id } = await command('create', task);
  const note = { item_id, value: 'status', request_id: 'note-1' };
  await Promise.all([command('note', note), command('note', note)]);
  const { command: again } = open();
  expect((await again('note', note)).notes).toHaveLength(1);
  await expect(again('note', { ...note, value: 'other' })).rejects.toThrow();
  const ask = { item_id, prompt: 'Continue?', request_id: 'question-1' };
  const first = await again('ask', ask);
  const { command: reopen } = open();
  expect((await reopen('ask', ask)).id).toBe(first.id);
  await expect(reopen('ask', { ...ask, prompt: 'Other?' })).rejects.toThrow();
  expect((await reopen('ask', ask, 'other')).id).not.toBe(first.id);
});
