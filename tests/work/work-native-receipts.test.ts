import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { JsonRpcError, JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { t } from '../../desktop/main/locales/subagent';
import { ClientCapabilityRuntime } from '../../desktop/main/capabilities/runtime';
import { workCapability } from '../../desktop/main/work/capability';
import { cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { workCliCommand } from '../../desktop/main/work/commands';
import { WorkItems } from '../../desktop/main/work/items';
import { WorkNetwork } from '../../desktop/main/work/network';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';

const actions = ['start-session', 'send'] as const;
const request_id = 'same-request';

function pause() {
  let release!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    entered,
    release,
    block: () => {
      enter();
      return wait;
    },
  };
}

async function fixture(action: (typeof actions)[number], codex?: CodexAdapter) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-native-receipts-')));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const runtime = { directory: path.join(root, 'live'), endpoint: 'first' };
  await mkdir(runtime.directory);
  const executor = action === 'send' && !codex ? 'agv' : 'codex';
  const tasks: SceneTask[] = [];
  const lookup = vi.fn(async () => {});
  const accepted = vi.fn(async () => {});
  const agent: AgentAdapter = {
    id: executor,
    name: executor,
    status: async () => {
      await lookup();
      return {
        id: executor,
        name: executor,
        available: true,
        canExecute: true,
        capabilities: { models: true },
      };
    },
    list: async () => ({ projects: [], tasks }),
    start: async (workdir, brief, _, created) => {
      await accepted();
      const nativeId = 'session-' + tasks.length;
      tasks.push({
        id: `agent_${executor}_${nativeId}`,
        nativeId,
        executor,
        workdir,
        sceneId: '',
        brief,
        userMessage: brief,
        createdAt: Date.now(),
        status: 'done',
        turns: 1,
      });
      await created?.(nativeId);
      return nativeId;
    },
    send: async (id, message) => {
      await accepted();
      const task = tasks.find((row) => row.nativeId === id)!;
      task.userMessage = message;
      task.turns = task.turns! + 1;
      return { turnId: String(task.turns) };
    },
    read: async (id) => {
      const task = tasks.find((row) => row.nativeId === id)!;
      return {
        taskId: task.id,
        steps: [],
        turns: [
          {
            task: { ...task, id: task.id + ':' + task.turns },
            steps: [{ kind: 'started', input: task.userMessage, at: Date.now() }],
          },
        ],
      };
    },
    cancel: vi.fn(),
    close: vi.fn(),
  };
  if (codex) agent.send = codex.send.bind(codex);
  const peerList = vi.fn<AgentAdapter['list']>(async () => ({ projects: [], tasks: [] }));
  const open = (state = runtime) => {
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => state,
    );
    network.sceneIds = () => ['main', 'other'];
    network.bridge = new AgentBridge([
      { ...agent },
      {
        ...agent,
        id: 'peer',
        list: peerList,
        status: async () => ({ id: 'peer', name: 'peer', available: true }),
      },
    ]);
    network.readTasks = async () => ({ endpoint: state.endpoint, tasks: [] });
    const run = async (op: string, input: object, scene = 'main', signal?: AbortSignal) => {
      const parsed = workCliCommand(`run ${op} --input ${JSON.stringify(input)}`, true);
      if ('help' in parsed) throw new Error(parsed.help);
      return JSON.parse(await network.context(parsed.command, signal, scene, parsed.workInput));
    };
    const status = (scene?: string) =>
      run('request-status', { request_id, operation: 'run.' + action }, scene);
    return { network, run, status };
  };
  const current = open();
  const initial = { executor, brief: 'Start the report', modelSelection: { model: 'test' } };
  let input: object = { ...initial, request_id };
  if (action === 'send') {
    const { task_id } = await current.run('start-session', initial);
    await current.network.collectResults();
    accepted.mockClear();
    input = { task_id, message: 'Continue the report', request_id };
  }
  return { ...current, input, open, runtime, accepted, lookup, peerList, root, tasks };
}

it('uses run.history to steer and retry a standalone external session without an item ID', async () => {
  const { run, input, network, tasks, accepted } = await fixture('start-session');
  const { task_id } = await run('start-session', input);
  const task = tasks[0];
  task.status = 'running';
  const steer = vi.fn();
  network.bridge!.adapter('codex').steer = steer;
  const active = await run('history', { task_id });
  expect(active).toMatchObject({
    run_id: task_id,
    turn_id: task_id + ':1',
    status: 'running',
    entries: [expect.objectContaining({ text: expect.stringContaining('Start the report') })],
  });
  await run('steer', {
    task_id: active.run_id,
    expected_turn_id: active.turn_id,
    message: 'Check totals',
  });
  expect(steer).toHaveBeenCalledWith(task.nativeId, 'Check totals', active.turn_id);
  task.status = 'failed';
  network.bridge!.invalidate();
  const failed = await run('history', { task_id, turn_id: active.turn_id });
  expect(failed).toMatchObject({ status: 'failed', turn_id: active.turn_id });
  await run('retry', { task_id, input_turn_id: failed.turn_id });
  expect((await run('history', { task_id })).turn_id).toBe(task_id + ':2');
  await expect(run('retry', { task_id, input_turn_id: failed.turn_id })).rejects.toThrow(
    'work_turn_changed',
  );
  expect(accepted).toHaveBeenCalledTimes(2);
});

it('includes the selected turn in the log page byte budget, even when it has no entries', async () => {
  const { run, input, network, tasks } = await fixture('start-session');
  const { task_id } = await run('start-session', input);
  const turn_id = task_id + ':first';
  const first = { ...tasks[0], id: turn_id, status: 'failed' as const };
  const latest = { ...tasks[0], id: task_id + ':last', status: 'running' as const };
  const output = '结果'.repeat(2400);
  network.bridge!.adapter('codex').read = async () => ({
    taskId: task_id,
    steps: [],
    turns: [
      { task: first, steps: [{ kind: 'message', at: 1, output }] },
      { task: latest, steps: [] },
    ],
  });
  expect(await run('history', { task_id })).toMatchObject({
    turn_id: latest.id,
    status: 'running',
    entries: [],
  });
  let cursor: string | undefined;
  let result = '';
  do {
    const page = await run('history', { task_id, turn_id, cursor });
    expect(page).toMatchObject({ run_id: task_id, turn_id, status: 'failed' });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192);
    result += page.entries.map((entry: { text: string }) => entry.text).join('');
    cursor = page.next_cursor;
  } while (cursor);
  expect(result).toBe(output);
});

it.each(actions)(
  'joins an accepted run.%s and replays its receipt after collection and restart',
  async (action) => {
    const { run, input, network, accepted, open, status, runtime, root } = await fixture(action);
    const gate = pause();
    accepted.mockImplementationOnce(gate.block);
    const controller = new AbortController();
    const first = run(action, input, 'main', controller.signal);
    const changed = { ...input, [action === 'send' ? 'message' : 'brief']: 'Changed instructions' };
    try {
      await Promise.race([first, gate.entered]);
      controller.abort();
      expect(await status()).toMatchObject({ status: 'pending' });
      await expect(run(action, changed)).rejects.toThrow();
      // Simulate a crash after submission but before the adapter returns a receipt.
      const directory = path.join(root, 'interrupted');
      await cp(runtime.directory, directory, { recursive: true });
      const interrupted = open({ ...runtime, directory });
      expect(await interrupted.status()).toMatchObject({ status: 'unconfirmed' });
      await expect(interrupted.run(action, input)).rejects.toThrow();
      const retry = run(action, input);
      gate.release();
      const [original, repeated] = await Promise.all([first, retry]);
      expect(original.task_id).toMatch(/^agent_/);
      expect(repeated.task_id).toBe(original.task_id);
      await network.collectResults();
      const ledger = new WorkItems(path.join(runtime.directory, 'work-projects', 'items'));
      const saved = await ledger.read(runtime.endpoint);
      expect(saved.pending).toHaveLength(0);
      expect(saved.results).toHaveLength(action === 'send' ? 2 : 1);
      const reopened = open();
      expect(await reopened.status()).toMatchObject({
        status: 'submitted',
        task_id: original.task_id,
        ...(action === 'send' && { turn_id: saved.results.at(-1)!.id }),
      });
      expect((await reopened.run(action, input)).task_id).toBe(original.task_id);
      await expect(reopened.run(action, changed)).rejects.toThrow();
      expect(await reopened.status('other')).toMatchObject({ status: 'unknown' });
      runtime.endpoint = 'second';
      expect(await reopened.status()).toMatchObject({ status: 'unknown' });
      expect(accepted).toHaveBeenCalledTimes(1);
    } finally {
      gate.release();
      await first.catch(() => {});
    }
  },
);

it.each(actions)(
  'cancels run.%s before submission and lets the original ID retry',
  async (action) => {
    const { run, input, accepted, status, lookup } = await fixture(action);
    const gate = pause();
    lookup.mockImplementationOnce(gate.block);
    const controller = new AbortController();
    const first = run(action, input, 'main', controller.signal);
    try {
      await Promise.race([first, gate.entered]);
      controller.abort();
      expect(await status()).toMatchObject({ status: 'unknown' });
    } finally {
      gate.release();
    }
    await expect(first).rejects.toThrow();
    expect(accepted).not.toHaveBeenCalled();
    expect((await run(action, input)).task_id).toMatch(/^agent_/);
    expect(accepted).toHaveBeenCalledTimes(1);
  },
);

it.each(actions)(
  'gives a slow unkeyed run.%s a lookup ID before the client deadline',
  async (action) => {
    const { run, input, accepted } = await fixture(action);
    const gate = pause();
    accepted.mockImplementationOnce(gate.block);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const unkeyed = run(action, { ...input, request_id: undefined });
      await Promise.race([unkeyed, gate.entered]);
      await vi.advanceTimersByTimeAsync(7999);
      const pending = await unkeyed;
      const operation = 'run.' + action;
      expect(pending).toMatchObject({
        operation,
        status: 'pending',
        request_id: expect.any(String),
      });
      const key = { request_id: pending.request_id };
      expect(pending.suggested_call.operation).toBe('run.request-status');
      expect(await run('request-status', pending.suggested_call.input)).toMatchObject({
        operation,
        ...key,
        status: 'pending',
      });
      gate.release();
      const { task_id } = await run(action, { ...input, ...key });
      expect(await run('request-status', { operation, ...key })).toMatchObject({
        status: 'submitted',
        task_id,
      });
      expect(accepted).toHaveBeenCalledTimes(1);
    } finally {
      gate.release();
      vi.useRealTimers();
    }
  },
);

it('separates request IDs by operation and conversation', async () => {
  const { run, input, status, accepted } = await fixture('start-session');
  const original = await run('start-session', input);
  const other = await run('start-session', input, 'other');
  expect(other.task_id).not.toBe(original.task_id);
  expect(await status('other')).toMatchObject({ task_id: other.task_id });
  const followUp = { task_id: original.task_id, message: 'New turn', request_id };
  expect(await run('send', followUp)).toMatchObject({ task_id: original.task_id });
  expect(accepted).toHaveBeenCalledTimes(3);
});

it('rejects malformed native request IDs before the executor receives work', async () => {
  const { run, input, accepted } = await fixture('send');
  await expect(run('send', { ...input, request_id: 'bad/id' })).rejects.toThrow();
  await expect(run('request-status', { request_id, operation: 'run.start' })).rejects.toThrow();
  expect(accepted).not.toHaveBeenCalled();
});

it.each(actions)(
  'keeps run.%s unconfirmed if an executor loses the reply after accepting',
  async (action) => {
    const { run, input, accepted, open } = await fixture(action);
    accepted.mockRejectedValueOnce(new Error('Lost reply'));
    await expect(run(action, input)).rejects.toThrow(request_id);
    const reopened = open();
    expect(await reopened.status()).toMatchObject({ status: 'unconfirmed' });
    await expect(reopened.run(action, input)).rejects.toThrow(request_id);
    expect(accepted).toHaveBeenCalledTimes(1);
  },
);

it.each(actions)(
  'allows run.%s while another executor cannot list its sessions',
  async (action) => {
    const { run, input, peerList, network, accepted } = await fixture(action);
    const gate = pause();
    peerList.mockImplementationOnce(async () => {
      await gate.block();
      return { projects: [], tasks: [] };
    });
    network.bridge!.invalidate();
    const submission = run(action, input);
    try {
      await expect(Promise.race([submission, gate.entered])).resolves.toMatchObject({
        task_id: expect.stringMatching(action === 'send' ? /^agent_agv_/ : /^agent_codex_/),
      });
      expect(accepted).toHaveBeenCalledTimes(1);
    } finally {
      gate.release();
      await submission;
    }
  },
);

it.each(['disconnect', 'switch'])(
  'does not write an abandoned goal after %s during source lookup',
  async (reason) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'review-goal-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    let endpoint = 'A';
    const open = () =>
      new WorkNetwork(
        () => 'beings://desktop/',
        () => ({ endpoint, directory }),
      );
    const network = open();
    network.sceneIds = () => ['main'];
    const controller = new AbortController();
    const lookup = pause();
    network.resolveChatSource = async (_endpoint, _scene, _ref, signal) => {
      signal.addEventListener('abort', lookup.release, { once: true });
      await lookup.block();
      return undefined;
    };
    let handler: Promise<string> | undefined;
    const runtime = new ClientCapabilityRuntime(
      [workCapability((...args) => (handler = network.context(...args)))],
      async () => {},
    );
    const pending = runtime.invoke(
      {
        capability: 'work',
        operation: 'goal.create',
        input: { title: 'aborted' },
        supervised: false,
        allowExec: true,
      },
      {
        endpoint,
        sceneId: 'main',
        generation: 1,
        caller: 'heart',
        signal: controller.signal,
      },
    );
    await Promise.race([pending, lookup.entered]);
    if (reason === 'switch') {
      endpoint = 'B';
      lookup.release();
    } else controller.abort();
    await expect(pending).rejects.toThrow();
    await handler?.catch(() => {});
    endpoint = 'A';
    expect(
      JSON.parse(await open().context('goals')).map((g: { title: string }) => g.title),
    ).toEqual([]);
  },
);

it.each([6001, 8001])(
  'only returns a pending start after admission with %i ms preflight',
  async (delay) => {
    const { network, lookup, accepted, input, status, run } = await fixture('start-session');
    const gate = pause();
    lookup.mockImplementationOnce(gate.block);
    let handler: Promise<string> | undefined;
    const runtime = new ClientCapabilityRuntime(
      [workCapability((...args) => (handler = network.context(...args)))],
      async () => {},
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = runtime.invoke(
        {
          capability: 'work',
          operation: 'run.start-session',
          input: { ...input },
          allowExec: true,
          supervised: false,
        },
        {
          endpoint: 'first',
          sceneId: 'main',
          generation: 1,
          caller: 'heart',
          signal: new AbortController().signal,
        },
      );
      await Promise.race([gate.entered, pending]);
      if (delay > 8000) {
        const timeout = expect(pending).rejects.toThrow('timeout');
        await vi.advanceTimersByTimeAsync(delay);
        await timeout;
        gate.release();
        await handler?.catch(() => {});
        expect(accepted).not.toHaveBeenCalled();
        expect(await status()).toMatchObject({ status: 'unknown' });
        expect((await run('start-session', input)).task_id).toMatch(/^agent_/);
        expect(accepted).toHaveBeenCalledOnce();
        return;
      }
      await vi.advanceTimersByTimeAsync(delay);
      gate.release();
      const receipt = JSON.parse(await pending);
      await handler?.catch(() => {});
      expect(receipt).toMatchObject({ status: 'pending', request_id });
      // Join the admitted operation to wait for its final write. A cancelled
      // preflight must never require a second invocation to start the work.
      expect(accepted).toHaveBeenCalledOnce();
      const result = await run('start-session', input);
      expect(await status()).toMatchObject({ status: 'submitted', task_id: result.task_id });
      expect(accepted).toHaveBeenCalledOnce();
    } finally {
      gate.release();
      vi.useRealTimers();
    }
  },
);

it.each(['normal', 'busy', 'lost', 'writer-after-start', 'other'] as const)(
  'handles Codex run.send receipts for %s',
  async (scenario) => {
    const adapter = new CodexAdapter([process.execPath]);
    adapter.permissionMode = () => 'full-access';
    onTestFinished(() => {
      adapter.close();
      vi.restoreAllMocks();
    });
    const thread = { id: 'session-0', status: { type: 'idle' }, createdAt: 1 };
    const writer = new JsonRpcError({
      code: -32603,
      message: 'thread-store conflict: thread session-0 already has an active writer',
    });
    let busy = scenario === 'busy';
    const starts: string[] = [];
    vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(() => {});
    vi.spyOn(JsonRpcProcess.prototype, 'openSocket').mockRejectedValue(Error('isolated'));
    vi.spyOn(JsonRpcProcess.prototype, 'notify').mockImplementation(() => {});
    const rpc = vi
      .spyOn(JsonRpcProcess.prototype, 'request')
      .mockImplementation(async (method, params) => {
        switch (method) {
          case 'initialize':
            return {} as never;
          case 'thread/read':
            return { thread } as never;
          case 'thread/turns/list':
            return { data: [], nextCursor: null } as never;
          case 'thread/resume':
            if (busy) throw writer;
            if (scenario === 'other')
              throw new JsonRpcError({ code: -32603, message: 'internal error' });
            return {
              thread,
              approvalPolicy: 'never',
              sandbox: { type: 'dangerFullAccess' },
            } as never;
          case 'turn/start':
            starts.push((params as { threadId: string }).threadId);
            // Even the same diagnostic is ambiguous after dispatch.
            if (scenario === 'writer-after-start') throw writer;
            if (scenario === 'lost') throw new Error('response lost after acceptance');
            return { turn: { id: '2', status: 'inProgress' } } as never;
          default:
            throw Error(method);
        }
      });
    const client = await fixture('send', adapter);
    const { run, input, status, open } = client;
    if (busy) {
      await expect(run('send', input)).rejects.toThrow(t('codexWriterConflict'));
      expect(await status()).toMatchObject({ status: 'unknown' });
      expect(starts).toEqual([]);
      await expect(
        adapter.native(
          new Request('beings://codex/thread/resume', {
            method: 'POST',
            body: JSON.stringify({ threadId: thread.id }),
          }),
        ),
      ).rejects.toBe(writer);
      busy = false;
    }
    if (scenario === 'other') {
      // A resume failure occurs before admission, so no turn was dispatched.
      await expect(run('send', input)).rejects.toThrow('internal error');
      expect(await status()).toMatchObject({ status: 'unknown' });
      expect(await open().status()).toMatchObject({ status: 'unknown' });
      expect(starts).toEqual([]);
      return;
    }
    const uncertain = scenario !== 'normal' && scenario !== 'busy';
    const check = async (client: ReturnType<typeof open>) => {
      const result = client.run('send', input);
      if (uncertain) await expect(result).rejects.toThrow('run.request-status');
      else expect(await result).toMatchObject({ task_id: 'agent_codex_session-0' });
      expect(await client.status()).toMatchObject(
        uncertain
          ? { status: 'unconfirmed' }
          : { status: 'submitted', turn_id: 'agent_codex_session-0:2' },
      );
    };
    await check(client);
    rpc.mockClear();
    await check(open());
    expect(rpc).not.toHaveBeenCalled();
    expect(starts).toEqual([thread.id]);
  },
);
