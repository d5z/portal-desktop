import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { t as subagentText } from '../../desktop/main/locales/subagent';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { JsonRpcError, JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { antigravityQuestion } from '../../desktop/main/agent-bridge/antigravity-question';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { ClientCapabilityRuntime } from '../../desktop/main/capabilities/runtime';
import { workCapability } from '../../desktop/main/work/capability';
import { workCliCommand } from '../../desktop/main/work/commands';
import { WorkNetwork } from '../../desktop/main/work/network';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { WorkItems } from '../../desktop/main/work/items';
import * as persist from '../../desktop/main/work/persist';
import { openBlockers } from '../../desktop/main/work/queries/tasks';
import { shouldPromptWorkBlocker } from '../../desktop/shared/work/domain';
import { WorkTurnChanged, workSessionTransport } from '../../desktop/shared/work/transport';
import {
  withoutWorkOutputDirectory,
  workInputReceipt,
  workOutputDirectoryPrompt,
} from '../../desktop/shared/work/prompts';

async function launchCodex(choice: 'follow' | 'full-access' | 'ask' | 'auto-review' = 'follow') {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'town-native-question-')));
  const runtime = { directory: cwd, endpoint: 'being', pid: 7 };
  function open() {
    const adapter = new CodexAdapter([process.execPath]);
    adapter.permissionMode = () => 'full-access';
    const bridge = new AgentBridge([adapter]);
    if (choice !== 'follow') adapter.permission = () => choice;
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => runtime,
      async () => Response.json({ delivered: true }),
    );
    network.bridge = bridge;
    network.sceneIds = () => ['scene', 'other'];
    network.readTasks = async () => ({ endpoint: 'being', tasks: [] });
    return { adapter, bridge, network };
  }
  let client = open();
  function reopen() {
    client.bridge.close();
    client = open();
  }
  onTestFinished(async () => {
    client.bridge.close();
    vi.restoreAllMocks();
    await rm(cwd, { recursive: true, force: true });
  });
  const request = (resource: string, body?: object, scene = 'scene') =>
    client.network.handle(
      new Request('beings://desktop/api/' + resource, {
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
        headers: {
          'X-Being-Endpoint': 'being',
          'X-Work-Scene': scene,
          'Content-Type': 'application/json',
        },
      }),
    );
  let rpc!: JsonRpcProcess;
  const thread = {
    id: 'thread',
    cwd,
    createdAt: 1,
    updatedAt: 1,
    status: { type: 'active' },
    preview: 'Task',
  };
  const turns: {
    id: string;
    status: string;
    items: object[];
    startedAt: number;
    completedAt: number | null;
  }[] = [];
  const prepared = choice === 'ask' || choice === 'auto-review'
    ? {
        thread, approvalPolicy: 'on-request', approvalsReviewer: choice === 'ask' ? 'user' : 'auto_review',
        sandbox: choice === 'ask'
          ? { type: 'readOnly', networkAccess: false }
          : { type: 'workspaceWrite', networkAccess: true, writableRoots: [cwd], excludeTmpdirEnvVar: true, excludeSlashTmp: true },
      }
    : { thread, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } };
  const responses: Record<string, object> = {
    'thread/list': { data: [thread] },
    'thread/read': { thread },
    'project/list': { data: [{ id: 'project', name: 'project', roots: [{ path: cwd }] }] },
    'thread/start': prepared,
    'thread/resume': prepared,
  };
  vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(function (this: JsonRpcProcess) {
    rpc = this;
  });
  vi.spyOn(JsonRpcProcess.prototype, 'openSocket').mockRejectedValue(Error('no socket'));
  const resume = vi.fn<() => Promise<void>>();
  const readTurns = vi.fn<() => void>();
  const started = vi.fn<() => Promise<void | object>>();
  const calls = vi
    .spyOn(JsonRpcProcess.prototype, 'request')
    .mockImplementation(async (method, params) => {
      if (method === 'thread/resume') await resume();
      if (method === 'turn/start') {
        const turn = {
          id: ['turn', 'reply'][turns.length] ?? 'reply-' + turns.length,
          status: 'inProgress',
          items: [
            { id: 'request', type: 'userMessage', content: (params as { input: unknown }).input },
          ],
          startedAt: Math.floor(Date.now() / 1000),
          completedAt: null,
        };
        turns.push(turn);
        const receipt = { turn: { ...turn } };
        return ((await started()) ?? receipt) as never;
      }
      if (method === 'thread/turns/list') {
        readTurns();
        return {
          data: (params as { limit: number }).limit === 1 ? turns.slice(-1) : turns,
        } as never;
      }
      return (responses[method] ?? {}) as never;
    });
  const project = await (await request('subagent/projects', { directory: cwd })).json();
  const item = await (
    await request('work/items', {
      title: 'Test questions',
      executor: 'codex',
      projectId: project.id,
    })
  ).json();
  const route = 'work/items/' + item.id;
  const launch = await request(route + '/runs', { scene_id: 'scene' });
  expect(launch.status, await launch.clone().text()).toBe(201);
  const prompts: boolean[] = [];
  client.network.onBlockersChanged = (_, show) => prompts.push(show);
  async function finish(message: object, status = 'completed') {
    const turn = turns.at(-1)!;
    turn.status = status;
    turn.completedAt = turn.startedAt;
    turn.items.push({ type: 'agentMessage', id: 'question', ...message });
    thread.status.type = 'idle';
    thread.updatedAt = turn.completedAt;
    rpc.notification('turn/completed', { threadId: thread.id, turn });
    await client.network.collectResults();
    return (await request('work/blockers')).json();
  }
  const command = async (operation: string, input: object, signal?: AbortSignal) => {
    const parsed = workCliCommand(operation + ' --input ' + JSON.stringify(input), true);
    if ('help' in parsed) throw new Error(parsed.help);
    return JSON.parse(
      await client.network.context(parsed.command, signal, 'scene', parsed.workInput),
    );
  };
  return {
    ...client,
    native(method: string, body: object, planVersion?: string) {
      return client.network.native(
        new Request('beings://codex/' + method, {
          method: 'POST',
          headers: {
            'X-Being-Endpoint': 'being',
            'X-Work-Scene': 'scene',
            ...(planVersion && { 'X-Work-Plan-Version': planVersion }),
          },
          body: JSON.stringify({ threadId: thread.id, ...body }),
        }),
      );
    },
    runtime,
    readTurns,
    request,
    rpc,
    thread,
    turns,
    calls,
    route,
    prompts,
    finish,
    reopen,
    resume,
    started,
    command,
    itemId: item.id,
  };
}

async function answeredCodex() {
  const f = await launchCodex();
  const { request, route, finish } = f;
  const item = async () => (await request(route)).json();
  const source = path.join((await item()).activeRun.deliveryDirectory, 'report.md');
  await writeFile(source, 'First version');
  await finish({ text: '[Report](<' + source + '>)' });
  const [old] = (await item()).executions;
  const ready = { pid: 7, nonce: 'fixture' };
  await writeFile(path.join(f.thread.cwd, '.portal-ready.json'), JSON.stringify(ready));
  await writeFile(
    path.join(f.thread.cwd, '.portal-work.json'),
    JSON.stringify({
      ...ready,
      port: 4321,
      token: 'fixture',
      questionCallbacks: true,
    }),
  );
  const questions = route + '/questions';
  const question = await request(questions, { prompt: 'Format?', blocking: true });
  expect(question.ok, await question.clone().text()).toBe(true);
  const { id } = await question.json();
  expect((await request(questions, { id, action: 'answer', answer: 'HTML' })).status).toBe(200);
  const task_id = 'agent_codex_thread';
  const request_id = 'format-report';
  const input = { task_id, request_id, question_id: id, message: 'Update the report' };
  const send = (body = input) => f.command('run send', body);
  const status = () => f.command('run request-status', { operation: 'run.send', request_id });
  const summary = () => f.command('task get', { item_id: f.itemId });
  const checkOriginal = async () => {
    expect((await item()).executions[0]).toEqual(old);
    expect(old).toMatchObject({ resultId: task_id + ':turn', deliveryVersion: 1 });
    expect(old.files[0].path).not.toBe(source);
    expect(await readFile(old.files[0].path, 'utf8')).toBe('First version');
  };
  const pending = { question_id: id, run_id: task_id };
  expect((await summary()).pending_resume).toMatchObject(pending);
  return { ...f, send, status, summary, item, checkOriginal, input, pending };
}

const writerConflict = {
  code: -32603,
  message: 'thread-store conflict: thread history already has an active writer',
};

it.each([
  ['retry', 'abort'],
  ['retry', 'switch'],
  ['messages', 'abort'],
  ['messages', 'switch'],
])('stops Codex /%s when the request changes during the final journal read (%s)', async (action, change) => {
  const f = await launchCodex();
  await f.finish({ text: 'Failed' }, 'failed');
  const controller = new AbortController();
  f.resume.mockImplementationOnce(async () => {
    f.readTurns.mockImplementationOnce(() => {
      if (change === 'abort') controller.abort();
      else f.runtime.endpoint = 'another';
    });
  });
  const id = 'agent_codex_thread';
  const response = await f.network.handle(
    new Request('beings://desktop/api/subagent/tasks/' + id + '/' + action, {
      method: 'POST',
      headers: { 'X-Being-Endpoint': 'being', 'X-Work-Scene': 'scene' },
      body: JSON.stringify({
        input_turn_id: id + ':turn',
        ...(action === 'messages' && { message: 'Continue' }),
      }),
      signal: controller.signal,
    }),
  );
  expect(f.started).toHaveBeenCalledOnce();
  expect(response.status).toBe(409);
  expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
  expect(f.adapter.cli.busy()).toBe(false);
});

it.each(['abort', 'switch'])(
  'keeps the answered run.send retryable when its final Codex preflight is cancelled (%s)',
  async (change) => {
    const f = await answeredCodex();
    const controller = new AbortController();
    f.resume.mockImplementationOnce(async () => {
      f.readTurns.mockImplementationOnce(() => {
        if (change === 'abort') controller.abort();
        else f.runtime.endpoint = 'another';
      });
    });
    await expect(f.command('run send', f.input, controller.signal)).rejects.toThrow();
    expect(f.started).toHaveBeenCalledOnce();
    expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
    f.runtime.endpoint = 'being';
    expect(await f.status()).toMatchObject({ status: 'unknown' });
    expect((await f.summary()).pending_resume).toMatchObject(f.pending);
    await f.send();
    expect(f.started).toHaveBeenCalledTimes(2);
    expect(await f.status()).toMatchObject({ status: 'submitted' });
  },
);

it('keeps a slow Codex preflight cancellable past the run.send pending deadline', async () => {
  const f = await answeredCodex();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  const controller = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const resumed = new Promise<void>((resolve) => {
    f.resume.mockImplementationOnce(() => {
      resolve();
      return gate;
    });
  });
  const returned = vi.fn();
  const first = f.command('run send', f.input, controller.signal).then(returned);
  try {
    await Promise.race([resumed, first]);
    await vi.advanceTimersByTimeAsync(6001);
    expect(returned).not.toHaveBeenCalled();
    expect(await f.status()).toMatchObject({ status: 'pending' });
    controller.abort();
  } finally {
    release();
  }
  await expect(first).rejects.toThrow();
  expect(f.started).toHaveBeenCalledOnce();
  expect(await f.status()).toMatchObject({ status: 'unknown' });
});

it('returns a new Codex writer if recording the thread fails before its first turn', async () => {
  const f = await launchCodex();
  await f.finish({ text: 'First version' });
  f.calls.mockClear();
  const diskError = new Error('Disk full');
  let busyAtSave = false;
  await expect(
    f.adapter.start(f.thread.cwd, 'New task', undefined, async () => {
      busyAtSave = f.adapter.cli.busy();
      throw diskError;
    }),
  ).rejects.toBe(diskError);
  expect(f.calls.mock.calls.filter(([method]) => method === 'thread/unsubscribe')).toEqual([
    ['thread/unsubscribe', { threadId: f.thread.id }],
  ]);
  expect(busyAtSave).toBe(true);
  expect(f.adapter.cli.busy()).toBe(false);
  expect(f.started).toHaveBeenCalledOnce();
});

it('releases a resumed Codex writer on a permission change and lets the same request retry once', async () => {
  const f = await answeredCodex();
  f.calls.mockClear();
  f.resume.mockImplementationOnce(async () => {
    await f.bridge.setPermission('codex', 'ask');
  });
  const { task_id, ...body } = f.input;
  const response = await f.request('subagent/tasks/' + task_id + '/messages', body);
  expect(response.status).toBe(409);
  expect(f.started).toHaveBeenCalledOnce();
  expect(f.calls.mock.calls.filter(([method]) => method === 'thread/unsubscribe')).toEqual([
    ['thread/unsubscribe', { threadId: f.thread.id }],
  ]);
  expect(f.adapter.cli.busy()).toBe(false);
  expect(await f.status()).toMatchObject({ status: 'unknown' });
  expect((await f.summary()).pending_resume).toMatchObject(f.pending);
  await f.checkOriginal();
  await f.bridge.setPermission('codex', 'follow');
  await Promise.all([f.send(), f.send()]);
  expect(f.started).toHaveBeenCalledTimes(2);
  expect(await f.status()).toMatchObject({ status: 'submitted' });
});

it('returns the Codex writer when persisting the run.send intent fails', async () => {
  const f = await answeredCodex();
  f.resume.mockImplementationOnce(async () => {
    vi.spyOn(persist, 'writeWorkJson').mockRejectedValueOnce(new Error('Disk full'));
  });
  await expect(f.send()).rejects.toThrow();
  expect(f.started).toHaveBeenCalledOnce();
  expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
  expect(await f.status()).toMatchObject({ status: 'unknown' });
  expect((await f.summary()).pending_resume).toMatchObject(f.pending);
  await f.send();
  expect(f.started).toHaveBeenCalledTimes(2);
});

it('keeps the recorded answer and clears only the rejected run.send intent on a late turn change', async () => {
  const f = await answeredCodex();
  f.resume.mockImplementationOnce(async () => {
    f.turns.push({ ...f.turns[0], id: 'external', items: [] });
  });
  await expect(f.send()).rejects.toThrow('work_turn_changed');
  expect(f.calls.mock.calls.slice(-2)).toEqual([
    ['thread/turns/list', { threadId: 'thread', limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' }],
    ['thread/unsubscribe', { threadId: 'thread' }],
  ]);
  f.reopen();
  expect(await f.status()).toMatchObject({ status: 'unknown' });
  expect((await f.summary()).pending_resume).toMatchObject(f.pending);
  expect((await f.item()).questions).toMatchObject([{ id: f.input.question_id, status: 'answered', answer: 'HTML' }]);
  await f.checkOriginal();
  await expect(f.send()).rejects.toThrow('work_turn_changed');
  expect(f.turns.map((turn) => turn.id)).toEqual(['turn', 'external']);
  expect(f.started).toHaveBeenCalledOnce();
});

it.each([
  writerConflict,
  { code: -32600, message: 'thread test-session already has an active writer' },
])(
  'releases a rejected Codex resume ($code) and submits the original request once after reopening',
  async (conflict) => {
    const f = await answeredCodex();
    f.calls.mockClear();
    f.resume.mockImplementationOnce(async () => {
      await f.request(f.route + '/notes', { value: 'Concurrent edit' });
      throw new JsonRpcError(conflict);
    });
    await expect(f.send()).rejects.toThrow(subagentText('codexWriterConflict'));
    expect(f.resume).toHaveBeenCalledOnce();
    expect(f.calls.mock.calls.some(([method]) => method === 'thread/unsubscribe')).toBe(false);
    expect(f.turns.map((turn) => turn.id)).toEqual(['turn']);
    expect(await f.status()).toMatchObject({ status: 'unknown' });
    f.reopen();
    expect((await f.item()).notes).toMatchObject([{ text: 'Concurrent edit' }]);
    expect((await f.summary()).pending_resume).toMatchObject(f.pending);
    await f.checkOriginal();
    expect(await f.status()).toMatchObject({ status: 'unknown' });
    await Promise.all([f.send(), f.send()]);
    expect(f.turns.map((turn) => turn.id)).toEqual(['turn', 'reply']);
    const followUp = await f.command('run history', { task_id: f.input.task_id });
    expect(followUp.entries[0].text).toContain('Format?\nHTML\n\nUpdate the report');
    expect((await f.summary()).pending_resume).toBeUndefined();
    await f.finish({ text: 'Second version' });
    f.reopen();
    expect(await f.status()).toMatchObject({
      status: 'submitted',
      turn_id: 'agent_codex_thread:reply',
    });
    await f.send();
    expect(f.started).toHaveBeenCalledTimes(2);
    expect((await f.item()).executions[1]).toMatchObject({
      resultId: 'agent_codex_thread:reply',
      deliveryVersion: 2,
    });
    await f.checkOriginal();
  },
);

it.each(['lost reply', 'missing turn ID', 'failed receipt write'])(
  'checks an accepted Codex turn without replay after a %s',
  async (failure) => {
    const f = await answeredCodex();
    f.calls.mockClear();
    // The same JSON-RPC error after turn/start cannot prove that nothing ran.
    f.started.mockImplementationOnce(async () => {
      if (failure === 'lost reply') throw new JsonRpcError(writerConflict);
      if (failure === 'missing turn ID') return { turn: { status: 'inProgress' } };
      vi.spyOn(persist, 'writeWorkJson').mockRejectedValueOnce(new Error('Disk full'));
    });
    await expect(f.send()).rejects.toThrow(f.input.request_id);
    expect(f.calls.mock.calls.some(([method]) => method === 'thread/unsubscribe')).toBe(false);
    f.reopen();
    const { task_id } = f.input;
    expect(await f.status()).toMatchObject({ status: 'unconfirmed', task_id });
    const history = await f.command('run history', { task_id });
    expect(history.entries[0].text).toContain(f.input.message);
    await expect(f.send()).rejects.toThrow(f.input.request_id);
    expect(await f.status()).toMatchObject({ status: 'unconfirmed' });
    expect(f.turns.map((turn) => turn.id)).toEqual(['turn', 'reply']);
    expect((await f.summary()).pending_resume).toMatchObject(f.pending);
    await f.checkOriginal();
  },
);

it.each(['delayed', 'immediate'])(
  'records one Codex follow-up with %s confirmation',
  async (timing) => {
    const f = await answeredCodex();
    if (timing === 'delayed') {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const accepted = new Promise<void>((resolve) => {
        f.started.mockImplementationOnce(() => {
          resolve();
          return gate;
        });
      });
      const controller = new AbortController();
      const first = f.command('run send', f.input, controller.signal);
      try {
        await Promise.race([first, accepted]);
        await vi.advanceTimersByTimeAsync(6001);
        expect(await first).toMatchObject({ status: 'pending', request_id: f.input.request_id });
        controller.abort();
        expect(await f.status()).toMatchObject({ status: 'pending' });
        await expect(f.send({ ...f.input, message: 'Changed' })).rejects.toThrow();
        expect((await f.summary()).pending_resume).toMatchObject(f.pending);
        await f.checkOriginal();
        await f.finish({ text: 'Second version' });
      } finally {
        release();
      }
    }
    expect(await f.send()).toEqual({ task_id: f.input.task_id });
    if (timing === 'delayed') {
      await f.network.collectResults();
      expect((await f.item()).executions[1]).toMatchObject({ deliveryVersion: 2 });
      expect(f.calls.mock.calls.filter(([method]) => method === 'thread/unsubscribe')).toHaveLength(2);
    }
    f.reopen();
    expect(await f.status()).toMatchObject({
      status: 'submitted',
      turn_id: 'agent_codex_thread:reply',
    });
    expect((await f.summary()).pending_resume).toBeUndefined();
    await f.send();
    expect(f.turns.map((turn) => turn.id)).toEqual(['turn', 'reply']);
    await f.checkOriginal();
  },
);

it.each(['', '核对图片'])('sends the new plan once with a Codex image and "%s"', async (caption) => {
  const f = await launchCodex();
  await f.finish({ text: 'First delivery' });
  await f.command('task update', {
    item_id: f.itemId,
    specification: '活动地点改为北馆',
    acceptanceCriteria: ['核对会场照片'],
  });
  const [task] = await f.adapter.selectedTasks(new Set([f.thread.id]));
  const url = 'data:image/png;base64,aW1hZ2U=';
  const transport = workSessionTransport(
    'codex',
    'being',
    'scene',
    (target, init) => f.network.native(new Request(target, init)),
    async () => url,
  );
  await transport.send(task, caption, {
    action: 'messages',
    files: [new File(['image'], 'hall.png', { type: 'image/png' })],
    turnId: task.latestTurnId,
    planVersion: '2',
  });
  const starts = f.calls.mock.calls.filter(([method]) => method === 'turn/start');
  expect(starts).toHaveLength(2);
  const { input } = starts[1][1] as { input: { type: string; text?: string }[] };
  expect(input).toHaveLength(2);
  expect(input).toContainEqual({ type: 'image', url });
  const text = input.find((part) => part.type === 'text')?.text ?? '';
  const item = await (await f.request(f.route)).json();
  const directory = item.activeRun.deliveryDirectory;
  expect(directory).toBeTruthy();
  expect(directory).not.toBe(item.executions[0].deliveryDirectory);
  expect(text.split(workOutputDirectoryPrompt(directory))).toEqual([
    withoutWorkOutputDirectory(text),
    '',
  ]);
  if (caption) expect(text.startsWith(caption)).toBe(true);
  expect(text).toContain('Test questions');
  expect(text.match(/活动地点改为北馆/g)).toEqual(['活动地点改为北馆']);
  expect(text).toContain('核对会场照片');
  await f.finish({ text: 'Second delivery' });
  const saved = await (await f.request(f.route)).json();
  expect(saved.executions.at(-1)).toMatchObject({ planVersion: 2, deliveryDirectory: directory });
});

it('does not resend an unchanged plan while the last Codex result is pending collection', async () => {
  const f = await launchCodex();
  await f.finish({ text: 'First delivery' });
  const description = '会场改为北馆';
  await f.command('task update', { item_id: f.itemId, description });
  const transport = workSessionTransport('codex', 'being', 'scene', (url, init) =>
    f.network.native(new Request(url, init)),
  );
  const send = async (message: string) => {
    const [task] = await f.adapter.selectedTasks(new Set([f.thread.id]));
    expect(task.status).toBe('done');
    await transport.send(task, message, {
      action: 'messages',
      turnId: task.latestTurnId,
      planVersion: '2',
    });
    const { activeRun } = await (await f.request(f.route)).json();
    const start = f.calls.mock.calls.findLast(([method]) => method === 'turn/start')![1];
    const { input } = start as { input: { text: string }[] };
    return { text: input[0].text, directory: activeRun.deliveryDirectory };
  };
  const first = await send('核对会场');
  expect(first.text).toContain(description);

  // Codex has finished the turn, but Work has not collected its receipt yet.
  vi.spyOn(f.network, 'collectResults').mockResolvedValueOnce(undefined);
  await f.finish({ text: 'Second delivery' });
  f.bridge.invalidate();
  const second = await send('核对日期');
  expect(f.started).toHaveBeenCalledTimes(3);
  expect(second.directory).toBeTruthy();
  expect(second.directory).not.toBe(first.directory);
  expect(second.text).toBe('核对日期' + workOutputDirectoryPrompt(second.directory));
});

it('continues the original Codex task with its new plan after its chat is removed', async () => {
  const f = await launchCodex();
  await f.finish({ text: 'First delivery' });
  await f.command('task update', {
    item_id: f.itemId,
    specification: '会场改为北馆',
    acceptanceCriteria: ['列明开幕日期'],
  });
  f.network.sceneIds = () => ['other'];
  const work = new WorkModel();
  work.configure('being');
  work.snapshot = await f.network.snapshot();
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    return new URL(url).hostname === 'codex'
      ? f.network.native(request)
      : f.network.handle(request);
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  work.select('agent_codex_thread');
  await vi.waitFor(() => expect(work.details).toHaveLength(1));
  expect(work.itemId).toBe(f.itemId);
  const task = work.selected!.tasks.at(-1)!;
  expect(task.sceneId).toBe('scene');
  work.drafts[work.selectedId] = '核对日期';
  await work.send(false, 'other');
  const starts = f.calls.mock.calls.filter(([method]) => method === 'turn/start');
  expect(starts).toHaveLength(2);
  const { input } = starts[1][1] as { input: { text: string }[] };
  expect(input).toHaveLength(1);
  for (const text of ['核对日期', 'Test questions', '会场改为北馆', '列明开幕日期'])
    expect(input[0].text).toContain(text);
  f.bridge.invalidate();
  await f.finish({ text: 'Second delivery' });
  const store = new WorkItems(path.join(f.thread.cwd, 'work-projects', 'items'));
  const { items, results } = await store.read('being');
  expect(items).toMatchObject([
    { id: f.itemId, executions: [{ planVersion: 1 }, { planVersion: 2 }] },
  ]);
  expect(results.find((row) => row.id === task.id + ':reply')).toMatchObject({
    workItemId: f.itemId,
    sceneId: 'scene',
    planVersion: 2,
  });
});

it('checks all Codex text blocks with the new plan before creating a directory or starting a turn', async () => {
  const f = await launchCodex();
  await f.finish({ text: 'First delivery' });
  const description = '北馆' + '甲'.repeat(4000);
  await f.command('task update', { item_id: f.itemId, description });
  const { deliveryDirectory } = await (await f.request(f.route)).json();
  const before = await readdir(deliveryDirectory);
  const send = async (text: string) => {
    expect((await f.native('thread/resume', {})).status).toBe(200);
    const input = [{ type: 'text', text }, { type: 'text', text: '核对' }];
    return f.native('turn/start', { input }, '2');
  };
  // Only the sum of the first block and the updated requirements exceeds 16,000 UTF-8 bytes.
  const rejected = await send('乙'.repeat(1500));
  expect(rejected.status).toBe(400);
  expect(await rejected.text()).toContain('16000');
  expect(f.started).toHaveBeenCalledOnce();
  expect(await readdir(deliveryDirectory)).toEqual(before);
  expect(f.adapter.cli.busy()).toBe(false);

  expect((await send('周五')).status).toBe(200);
  expect(f.started).toHaveBeenCalledTimes(2);
  const item = await (await f.request(f.route)).json();
  expect(await readdir(deliveryDirectory)).toHaveLength(before.length + 1);
  const start = f.calls.mock.calls.findLast(([method]) => method === 'turn/start')![1];
  expect(start).toMatchObject({
    input: [
      { type: 'text', text: '周五' },
      { type: 'text', text: expect.stringContaining(description) },
    ],
  });
  await f.finish({ text: 'Second delivery' });
  const saved = await (await f.request(f.route)).json();
  expect(saved.executions.at(-1)).toMatchObject({
    planVersion: 2,
    deliveryDirectory: item.activeRun.deliveryDirectory,
  });
});

it('binds a native image-only follow-up to its own output directory and preserves the attachment', async () => {
  const { native, request, route, finish, calls } = await launchCodex();
  await finish({ text: 'First delivery' });
  const image = { type: 'image', url: 'data:image/png;base64,AQID' };
  expect((await native('thread/resume', {})).status).toBe(200);
  expect((await native('turn/start', { input: [image] })).status).toBe(200);
  const item = await (await request(route)).json();
  const directory = item.activeRun.deliveryDirectory;
  expect(directory).toBeTruthy();
  expect(directory).not.toBe(item.executions[0].deliveryDirectory);
  expect(calls.mock.calls.findLast(([method]) => method === 'turn/start')![1]).toMatchObject({
    input: [image, { type: 'text', text: workOutputDirectoryPrompt(directory) }],
  });
  const source = path.join(directory, 'report.md');
  await writeFile(source, 'From image');
  await finish({ text: '[Report](<' + source + '>)' });
  const saved = await (await request(route)).json();
  expect(saved.executions.at(-1)).toMatchObject({
    deliveryDirectory: directory,
    deliveryVersion: 2,
    files: [{ source }],
  });
});

it.each([
  { text: 'Which month?' },
  { text: 'Please choose a format:\n1. PDF\n2. HTML' },
  { text: 'Which month?\nWORK_NEEDS_INPUT' },
  { text: 'Looking into it\nWORK_PROGRESS' },
  { text: 'In progress', phase: 'commentary' },
  { text: 'Which format?\nA. PDF\nB. HTML\nWORK_NEEDS_INPUT' },
  {
    text: 'Which format?',
    delivery: 'async',
    questions: [{ title: 'Which format?\nA. PDF\nB. HTML', options: null }],
  },
])('never prompts for choices inferred from Codex text "$text"', async (message) => {
  const { finish, prompts, request, route } = await launchCodex();
  const blockers = await finish(message);
  expect(prompts).not.toContain(true);
  expect(blockers.some(shouldPromptWorkBlocker)).toBe(false);
  const task = await (await request(route)).json();
  expect(task.inputRequest).toBeUndefined();
  expect(blockers).toEqual([]);
  expect(task).toMatchObject({
    stage: 'review',
    executions: [{ status: 'done', deliveryVersion: 1 }],
  });
});

it.each(['failed', 'interrupted'])(
  'keeps native %s status and retries the original Codex input without the legacy instructions',
  async (status) => {
    const { finish, request, route, turns, calls } = await launchCodex();
    const original = { type: 'localImage', path: '/tmp/example.png' };
    turns[0].items.push({
      type: 'userMessage',
      content: [{ type: 'text', text: 'Check the image\n' + workInputReceipt }, original],
    });
    const [blocker] = await finish({ text: 'Done\nWORK_DELIVERED' }, status);
    const task = await (await request(route)).json();
    expect(task).toMatchObject({ stage: 'blocked', executions: [{ status }] });
    expect(task.executions[0].deliveryVersion).toBeUndefined();
    const retry = await request('work/blockers', { id: blocker.id, action: 'retry' });
    expect(retry.status, await retry.clone().text()).toBe(200);
    const starts = calls.mock.calls.filter(([method]) => method === 'turn/start');
    expect(starts).toHaveLength(2);
    expect(starts[1][1]).toMatchObject({
      input: [
        {
          type: 'text',
          text: 'Test questions' + workOutputDirectoryPrompt(task.executions[0].deliveryDirectory),
        },
        { type: 'text', text: 'Check the image' },
        original,
      ],
    });
  },
);

it.each(['same turn', 'new draft', 'before request', 'before RPC'])(
  'binds text steering to the displayed Codex turn (%s)',
  async (timing) => {
    const f = await launchCodex();
    const id = 'agent_codex_thread';
    const work = new WorkModel();
    work.configure('being');
    work.snapshot = await f.network.snapshot();
    work.selectedId = id;
    work.details = [await f.network.detail(work.selected!.tasks.at(-1)!, 'being')];
    const shown = work.conversation.at(-1)!.task.id;
    expect(shown).toBe(id + ':turn');
    const message = '只核对首轮。Check the original turn.';
    work.drafts[id] = message;
    const writes: object[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const response = await f.network.handle(new Request(url, init));
      if (init.method === 'POST') {
        writes.push({ url, body: JSON.parse(init.body as string), status: response.status });
        if (timing === 'new draft') work.drafts[id] = 'Next instruction';
      }
      return response;
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    async function advance() {
      await f.finish({ text: 'First report' });
      await f.command('run send', { task_id: id, request_id: 'next', message: 'New work' });
    }
    if (timing === 'before request') await advance();
    if (timing === 'before RPC') {
      // The route has checked the old turn. Change it at the adapter boundary.
      const steer = f.adapter.steer.bind(f.adapter);
      vi.spyOn(f.adapter, 'steer').mockImplementationOnce(async (...args) => {
        await advance();
        return steer(...args);
      });
    }
    const conflict = timing === 'before request' || timing === 'before RPC';
    const [submission, duplicate] = await Promise.allSettled([work.send(), work.send()]);
    expect(duplicate.status).toBe('fulfilled');
    expect(f.turns.map((turn) => turn.id)).toEqual(conflict ? ['turn', 'reply'] : ['turn']);
    const received = f.calls.mock.calls.filter(([method]) => method === 'turn/steer');
    if (conflict) {
      expect({ received, draft: work.drafts[id] }).toEqual({ received: [], draft: message });
      expect(submission.status).toBe('rejected');
      expect(work.submissionIssue?.retry).toBeUndefined();
    } else {
      expect(submission.status).toBe('fulfilled');
      expect(received).toEqual([
        [
          'turn/steer',
          { threadId: 'thread', expectedTurnId: 'turn', input: [{ type: 'text', text: message }] },
        ],
      ]);
      expect(work.drafts[id]).toBe(timing === 'new draft' ? 'Next instruction' : '');
    }
    expect(writes).toEqual([
      {
        url: 'beings://desktop/api/subagent/tasks/' + id + '/steer',
        body: { message, expected_turn_id: shown },
        status: conflict ? 409 : 200,
      },
    ]);
  },
);

it('rejects unbound and foreign Codex steer requests without falling back to the active turn', async () => {
  const { request, calls } = await launchCodex();
  const statuses = [];
  for (const expected_turn_id of [undefined, 'turn', 'agent_codex_other:turn']) {
    const response = await request('subagent/tasks/agent_codex_thread/steer', {
      message: 'Do not redirect',
      expected_turn_id,
    });
    statuses.push(response.status);
  }
  expect(statuses).toEqual([409, 409, 409]);
  expect(calls.mock.calls.filter(([method]) => method === 'turn/steer')).toEqual([]);
});

it.each([false, true])(
  'preserves the original native image steer target (turn advanced during encoding = %s)',
  async (advance) => {
    const f = await launchCodex();
    const [task] = await f.adapter.selectedTasks(new Set([f.thread.id]));
    const image = new File(['image'], 'cover.png', { type: 'image/png' });
    const data = 'data:image/png;base64,aW1hZ2U=';
    const transport = workSessionTransport(
      'codex',
      'being',
      'scene',
      (url, init) => f.network.native(new Request(url, init)),
      async () => {
        if (advance) {
          await f.finish({ text: 'First report' });
          await f.command('run send', { task_id: task.id, request_id: 'next', message: 'New work' });
        }
        return data;
      },
    );
    const sent = transport.send(task, '', {
      action: 'steer',
      files: [image],
      turnId: task.activeTurnId,
    });
    if (advance) await expect(sent).rejects.toBeInstanceOf(WorkTurnChanged);
    else await sent;
    expect(f.started).toHaveBeenCalledTimes(advance ? 2 : 1);
    const received = f.calls.mock.calls.filter(([method]) => method === 'turn/steer');
    if (advance) expect(received).toEqual([]);
    else expect(received).toEqual([
      [
        'turn/steer',
        { threadId: 'thread', expectedTurnId: 'turn', input: [{ type: 'image', url: data }] },
      ],
    ]);
  },
);

it.each([false, true])(
  'retries only the failed turn shown in the session (native thread advanced = %s)',
  async (advanced) => {
    const { network, turns, finish, calls } = await launchCodex();
    const [blocker] = await finish({ text: 'Failed' }, 'failed');
    const work = new WorkModel();
    work.configure('being');
    work.snapshot = await network.snapshot();
    work.selectedId = blocker.taskId;
    const task = work.selected!.tasks.at(-1)!;
    work.details = [await network.detail(task, 'being')];
    expect(task.latestTurnId).toBe('agent_codex_thread:turn');
    if (advanced)
      turns.push({
        ...turns[0],
        id: 'external',
        items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Different task' }] }],
      });
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      network.handle(new Request(url, init)),
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const retry = work.retry(task, 'scene');
    if (advanced) await expect(retry).rejects.toThrow('409');
    else await retry;
    const starts = calls.mock.calls.filter(([method]) => method === 'turn/start');
    expect(starts).toHaveLength(advanced ? 1 : 2);
    if (!advanced)
      expect(starts[1][1]).toMatchObject({
        input: [{ type: 'text', text: expect.stringContaining('Test questions') }],
      });
  },
);

it('keeps native Codex forms across reload without restoring inferred choices or text fields', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'town-saved-questions-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const prompt = 'Which format?';
  const options = ['PDF', 'HTML'];
  const list = prompt + '\nA. PDF\nB. HTML';
  const store = new WorkItems(directory);
  await store.update('being', (data) => {
    data.blockers = [];
    for (const [index, summary] of [prompt, list, prompt, list].entries()) {
      const id = String(index);
      const row = {
        id,
        taskId: id,
        title: 'Report',
        sceneId: 'scene',
        executor: 'codex',
        needsInput: true as const,
      };
      data.results.push({ ...row, at: index, status: 'done', summary });
      data.blockers.push({
        ...row,
        reason: summary,
        inputRequest:
          index === 3
            ? undefined
            : { id, questions: [{ prompt, options: index === 2 ? [] : options }] },
      });
    }
  });
  const saved = await new WorkItems(directory).read('being');
  const rows = openBlockers(saved);
  expect(rows.map(shouldPromptWorkBlocker)).toEqual([true, false, false, false]);
  expect(rows.map((row) => row.inputRequest?.id)).toEqual(['0', undefined, undefined, undefined]);
  expect(saved.results.map((row) => row.summary)).toEqual([prompt, list, prompt, list]);
});

it.each(['legacy receipt', 'newer receipt'])(
  'retains a saved Codex blocker target across reload (%s)',
  async (scenario) => {
    const f = await launchCodex();
    const [blocker] = await f.finish({
      delivery: 'async',
      questions: [{ title: 'Which format?', options: ['PDF', 'HTML'] }],
      text: 'Which format?',
    });
    expect(blocker.inputTurnId).toBe('agent_codex_thread:turn');
    const items = new WorkItems(path.join(f.thread.cwd, 'work-projects', 'items'));
    await items.update('being', (data) => {
      if (scenario === 'legacy receipt') delete data.blockers![0].inputTurnId;
      else {
        const id = 'agent_codex_thread:external';
        const executions = data.items[0].executions!;
        executions.push({ ...executions[0], resultId: id });
        data.results.push({ ...data.results[0], id, summary: 'Other work' });
        f.turns.push({ ...f.turns[0], id: 'external', items: [] });
      }
    });
    f.reopen();
    expect((await (await f.request('work/blockers')).json())[0].inputRequest).toEqual(blocker.inputRequest);
    const answer = await f.request('work/blockers', { id: blocker.id, action: 'retry', answers: ['HTML'] });
    const resumed = scenario === 'legacy receipt';
    expect(answer.status).toBe(resumed ? 200 : 409);
    expect(f.started).toHaveBeenCalledTimes(resumed ? 2 : 1);
    expect(await (await f.request('work/blockers')).json()).toEqual(resumed ? [] : [blocker]);
  },
);

it('rejects replay if the same Codex turn becomes successful while acquiring the writer', async () => {
  const f = await launchCodex();
  const [blocker] = await f.finish({ text: 'Failed' }, 'failed');
  f.resume.mockImplementationOnce(async () => { f.turns[0].status = 'completed'; });
  const response = await f.request('work/blockers', { id: blocker.id, action: 'retry' });
  expect(response.status).toBe(409);
  expect(f.started).toHaveBeenCalledOnce();
  expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
  expect(await (await f.request('work/blockers')).json()).toEqual([blocker]);
});

it.each(['stable', 'before submission', 'while acquiring the writer', 'legacy journal', 'descending batch'])(
  'only resumes the Codex turn that asked the question (%s)',
  async (timing) => {
    const { bridge, request, thread, turns, calls, finish, prompts, route, resume } = await launchCodex();
    const advanced = timing !== 'stable';
    const [turn] = turns;
    const [blocker] = await finish({
      delivery: 'async',
      questions: [{ title: 'Which format?', options: ['PDF', 'HTML'] }],
      text: 'Which format?',
    });
    expect(prompts).toEqual([true]);
    expect(blocker.inputRequest.questions[0].options).toEqual(['PDF', 'HTML']);
    const [cached] = await bridge.selectedTasks([blocker.taskId]);
    expect(cached.latestTurnId).toBe('agent_codex_thread:turn');
    // Another client can finish a turn while the second-resolution updatedAt stays unchanged.
    const advance = () => turns.push({ ...turn, id: 'external', items: [] });
    if (timing === 'before submission') advance();
    else if (advanced) resume.mockImplementationOnce(async () => {
      advance();
      if (timing === 'descending batch') calls.mockResolvedValueOnce({ data: [...turns].reverse() });
      if (timing === 'legacy journal') {
        calls.mockRejectedValueOnce(new JsonRpcError({ code: -32601, message: 'method not found' }));
        calls.mockResolvedValueOnce({ thread: { ...thread, turns } });
      }
    });
    const answer = await request('work/blockers', {
      id: blocker.id,
      action: 'retry',
      answers: ['HTML'],
    });
    const started = calls.mock.calls.filter(([method]) => method === 'turn/start');
    const saved = await (await request(route)).json();
    const initial =
      'Test questions' + workOutputDirectoryPrompt(saved.executions[0].deliveryDirectory);
    expect(started[0][1]).toMatchObject({ input: [{ type: 'text', text: initial }] });
    expect(started).toHaveLength(advanced ? 1 : 2);
    expect(answer.status).toBe(advanced ? 409 : 200);
    if (advanced) {
      expect(await (await request('work/blockers')).json()).toEqual([blocker]);
      expect(saved.stage).toBe('blocked');
      if (timing === 'before submission') expect(resume).not.toHaveBeenCalled();
      else {
        expect(resume).toHaveBeenCalledOnce();
        expect(calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
        if (timing === 'legacy journal')
          expect(calls.mock.calls.at(-2)).toEqual(['thread/read', { threadId: 'thread', includeTurns: true }]);
      }
    } else {
      const answerText = (started[1][1] as { input: { text: string }[] }).input[0].text;
      expect(withoutWorkOutputDirectory(answerText)).toBe('HTML');
      expect(answerText).not.toContain(saved.executions[0].deliveryDirectory);
      expect(started[1][1]).toMatchObject({
        threadId: thread.id,
        input: [{ type: 'text', text: answerText }],
      });
    }
  },
);

it.each(['abort', 'change Being', 'stale plan'])(
  'releases the Codex writer if the plan or request changes before submission (%s)',
  async (change) => {
    const f = await launchCodex();
    await f.finish({ text: 'First delivery' });
    const [task] = await f.adapter.selectedTasks(new Set([f.thread.id]));
    const controller = new AbortController();
    const transport = workSessionTransport('codex', 'being', 'scene', (url, init) => {
      const request = new Request(url, { ...init, signal: controller.signal });
      if (request.url.endsWith('/turn/start') && change !== 'stale plan')
        f.readTurns.mockImplementationOnce(() => {
          // The lifecycle has checked this request, but the final journal read can outlive it.
          if (change === 'abort') controller.abort();
          else f.runtime.endpoint = 'another';
        });
      return f.network.native(request);
    });
    const sent = transport.send(task, 'Do not start', {
      action: 'messages',
      turnId: task.latestTurnId,
      planVersion: change === 'stale plan' ? '999' : undefined,
    });
    await expect(sent).rejects.toThrow('409');
    expect(f.started).toHaveBeenCalledOnce();
    expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
    expect(f.adapter.cli.busy()).toBe(false);
  },
);

it('releases the prepared Codex writer when the view changes during resume', async () => {
  const f = await launchCodex();
  await f.finish({ text: 'First delivery' });
  const work = new WorkModel();
  work.configure('being');
  work.snapshot = await f.network.snapshot();
  const id = 'agent_codex_thread';
  work.selectedId = id;
  work.details = [await f.network.detail(work.selected!.tasks.at(-1)!, 'being')];
  work.drafts[id] = 'Keep the draft';
  f.resume.mockImplementationOnce(async () => {
    work.selectedId = 'another';
  });
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => f.network.native(new Request(url, init)));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  await expect(work.send()).rejects.toBeInstanceOf(WorkTurnChanged);
  expect(work.drafts[id]).toBe('Keep the draft');
  expect(f.started).toHaveBeenCalledOnce();
  expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
  expect(f.adapter.cli.busy()).toBe(false);
});

it('binds Codex writer release and submission to the preparing request and Being', async () => {
  const f = await launchCodex();
  await f.finish({ text: 'First delivery' });
  const header = 'X-Work-Preparation-Id';
  const preflight = await f.network.native(
    new Request('beings://codex/thread/unsubscribe', { method: 'OPTIONS' }),
  );
  expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain(header);
  const native = (resource: string, owner?: string, endpoint = 'being') =>
    f.network.native(
      new Request('beings://codex/' + resource, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': endpoint, ...(owner && { [header]: owner }) },
        body: JSON.stringify({
          threadId: f.thread.id,
          ...(resource === 'turn/start' && { input: [{ type: 'text', text: 'Follow up' }] }),
        }),
      }),
    );
  f.calls.mockClear();
  expect((await native('thread/resume', 'first')).status).toBe(200);
  expect(f.calls.mock.calls.at(-1)).toEqual([
    'thread/resume',
    { threadId: 'thread', approvalPolicy: 'never', sandbox: 'danger-full-access' },
  ]);
  f.runtime.endpoint = 'another';
  expect((await native('thread/unsubscribe', 'first', 'another')).status).toBe(409);
  expect((await native('turn/start', 'first', 'another')).status).toBe(409);
  expect((await native('thread/unsubscribe', 'first')).status).toBe(200);
  expect(f.adapter.cli.busy()).toBe(false);
  f.runtime.endpoint = 'being';
  expect((await native('thread/resume', 'second')).status).toBe(200);
  expect((await native('thread/resume')).status).toBe(409);
  expect((await native('thread/resume', 'third')).status).toBe(409);
  for (const owner of [undefined, 'first']) {
    expect((await native('thread/unsubscribe', owner)).status).toBe(409);
    expect((await native('turn/start', owner)).status).toBe(409);
  }
  expect(f.adapter.cli.busy()).toBe(true);
  expect((await native('turn/start', 'second')).status).toBe(200);
  expect((await native('thread/unsubscribe', 'second')).status).toBe(409);
  expect(f.calls.mock.calls.filter(([method]) => method === 'thread/unsubscribe')).toHaveLength(1);
  expect(f.started).toHaveBeenCalledTimes(2);
});

it('keeps the Codex writer after a lost turn/start reply', async () => {
  const f = await launchCodex();
  await f.finish({ text: 'First delivery' });
  const [task] = await f.adapter.selectedTasks(new Set([f.thread.id]));
  const transport = workSessionTransport('codex', 'being', 'scene', (url, init) =>
    f.network.native(new Request(url, init)),
  );
  f.calls.mockClear();
  f.started.mockRejectedValueOnce(new Error('Lost receipt'));
  await expect(
    transport.send(task, 'Follow up', { action: 'messages', turnId: task.latestTurnId }),
  ).rejects.toThrow('Lost receipt');
  expect(f.started).toHaveBeenCalledTimes(2);
  expect(f.calls.mock.calls.at(-1)?.[0]).toBe('turn/start');
});

it.each(['same', 'encoding', 'resume', 'before start'])(
  'checks the Codex image follow-up predecessor at turn/start (advancement = %s)',
  async (timing) => {
    const f = await launchCodex();
    await f.finish({ text: 'First delivery' });
    const [task] = await f.adapter.selectedTasks(new Set([f.thread.id]));
    const advance = () => f.turns.push({ ...f.turns[0], id: 'external', items: [] });
    if (timing === 'resume') f.resume.mockImplementationOnce(async () => { advance(); });
    const image = new File(['image'], 'answer.png', { type: 'image/png' });
    const data = 'data:image/png;base64,aW1hZ2U=';
    const headers: (string | null)[] = [];
    const transport = workSessionTransport(
      'codex',
      'being',
      'scene',
      (url, init) => {
        const request = new Request(url, init);
        if (request.url.endsWith('/turn/start')) {
          headers.push(request.headers.get('X-Work-Turn-Id'));
          if (timing === 'before start') advance();
        }
        return f.network.native(request);
      },
      async () => {
        if (timing === 'encoding') advance();
        return data;
      },
    );
    const sent = transport.send(task, 'HTML', { action: 'messages', files: [image], turnId: task.latestTurnId });
    if (timing === 'same') await sent;
    else await expect(sent).rejects.toBeInstanceOf(WorkTurnChanged);
    expect(headers).toEqual([encodeURIComponent('agent_codex_thread:turn')]);
    const starts = f.calls.mock.calls.filter(([method]) => method === 'turn/start').slice(1);
    if (timing === 'same') {
      const item = await (await f.request(f.route)).json();
      expect(starts).toHaveLength(1);
      expect(starts[0][1]).toMatchObject({
        threadId: 'thread',
        input: [
          { type: 'text', text: 'HTML' + workOutputDirectoryPrompt(item.activeRun.deliveryDirectory) },
          { type: 'image', url: data },
        ],
      });
    } else {
      expect(starts).toEqual([]);
      expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
      expect((await (await f.request(f.route)).json()).stage).toBe('review');
    }
  },
);

it('leaves a free-text async Codex message in the conversation while the turn continues', async () => {
  const { bridge, network, rpc, request, route, thread, turns } = await launchCodex();
  const [turn] = turns;
  const item = {
    type: 'agentMessage',
    id: 'write-in',
    delivery: 'async',
    questions: [{ title: 'Which format?\nA. PDF\nB. HTML', options: null }],
    text: 'Which format?\nA. PDF\nB. HTML',
  };
  turn.items.push(item);
  rpc.notification('item/completed', { threadId: thread.id, turnId: turn.id, item });
  await network.collectResults();
  expect(bridge.nativeRequests.waiting('agent_codex_thread')).toBeUndefined();
  const task = await (await request(route)).json();
  expect(task.questions ?? []).toEqual([]);
});

it.each([false, true])(
  'answers an async Codex message only on its active turn (steer rejected = %s)',
  async (rejected) => {
    const { network, bridge, rpc, request, route, calls, thread, turns } = await launchCodex();
    const [turn] = turns;
    const item = {
      type: 'agentMessage',
      id: 'call-1',
      delivery: 'async',
      phase: 'final_answer',
      text: 'Which format?\n- PDF\n- HTML',
      questions: [
        { title: 'Which format?', options: ['PDF', 'HTML'] },
        { title: 'Which style?', options: null },
      ],
    };
    const notification = { threadId: thread.id, turnId: turn.id, item };
    const waiting = () => bridge.nativeRequests.waiting('agent_codex_thread');
    rpc.notification('item/completed', { ...notification, turnId: 'other' });
    rpc.notification('item/completed', { ...notification, item: { ...item, delivery: null } });
    expect(waiting()).toBeUndefined();
    turn.items.push(item);
    rpc.notification('item/completed', notification);
    rpc.notification('item/completed', notification);
    await vi.waitFor(() => expect(waiting()?.questions).toHaveLength(2));
    await network.collectResults();
    const { questions } = await (await request(route)).json();
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatchObject({ prompt: 'Which format?', options: ['PDF', 'HTML'] });
    const reply = (index: number, answer: string) =>
      request(route + '/questions', { id: questions[index].id, action: 'answer', answer });
    const steer = () => calls.mock.calls.filter(([method]) => method === 'turn/steer');
    expect((await reply(1, 'Simple')).status).toBe(200);
    expect(steer()).toHaveLength(0);
    if (rejected) calls.mockRejectedValueOnce(Error('no active turn'));
    expect((await reply(0, 'HTML')).status).toBe(rejected ? 409 : 200);
    expect(steer()).toEqual([
      [
        'turn/steer',
        {
          threadId: thread.id,
          expectedTurnId: turn.id,
          input: [{ type: 'text', text: 'Which format?\nHTML\n\nWhich style?\nSimple' }],
        },
      ],
    ]);
    expect(waiting()).toBeUndefined();
    expect((await reply(0, 'HTML')).status).toBe(rejected ? 409 : 200);
    expect(steer()).toHaveLength(1);
    expect(calls.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1);
    if (rejected) {
      const saved = await (await request(route)).json();
      expect(saved.questions.map((q: { status: string }) => q.status)).toEqual([
        'deferred',
        'deferred',
      ]);
    }
  },
);

it('keeps the original Codex choices when the async turn finishes before the user answers', async () => {
  const { network, bridge, rpc, request, route, thread, turns } = await launchCodex();
  const [turn] = turns;
  const item = {
    type: 'agentMessage',
    id: 'async-time',
    delivery: 'async',
    phase: 'final_answer',
    text: 'Timing?\n- Morning\n- Afternoon',
    questions: [{ title: 'Timing?', options: ['Morning', 'Afternoon'] }],
  };
  turn.items.push(item);
  rpc.notification('item/completed', { threadId: thread.id, turnId: turn.id, item });
  await vi.waitFor(() => expect(bridge.nativeRequests.waiting('agent_codex_thread')).toBeDefined());
  await network.collectResults();
  const [live] = (await (await request(route)).json()).questions;
  turn.status = 'completed';
  turn.completedAt = turn.startedAt;
  thread.status.type = 'idle';
  rpc.notification('turn/completed', { threadId: thread.id, turn });
  await network.collectResults();
  expect(
    (await request(route + '/questions', { id: live.id, action: 'answer', answer: 'Morning' }))
      .status,
  ).toBe(409);
  const [prompt] = await (await request('work/blockers')).json();
  expect(prompt?.inputRequest?.questions).toEqual([
    { prompt: 'Timing?', options: ['Morning', 'Afternoon'] },
  ]);
});

it('answers a multi-question Codex request once on its owning connection and expires withdrawn requests', async () => {
  const { adapter, bridge, network, request, rpc, calls, route } = await launchCodex();
  const taskId = 'agent_codex_thread',
    turnId = taskId + ':turn';
  const ids = { threadId: 'thread', turnId: 'turn' };
  const params = {
    ...ids,
    questions: [
      {
        id: 'format',
        question: 'Which format?',
        isOther: false,
        options: [{ label: 'PDF', description: 'Printable' }],
      },
      { id: 'style', question: 'Which style?', options: null },
    ],
  };
  const method = 'item/tool/requestUserInput';
  await expect(
    rpc.serverRequest(method, { ...params, turnId: 'foreign' }, 1),
  ).resolves.toBeUndefined();
  await expect(
    rpc.serverRequest(method, { ...params, threadId: 'foreign' }, 1),
  ).resolves.toBeUndefined();
  await expect(
    rpc.serverRequest(
      method,
      { ...params, questions: [{ ...params.questions[0], isSecret: true }] },
      2,
    ),
  ).resolves.toEqual({ answers: {} });
  const waiting = () => bridge.nativeRequests.waiting(taskId, turnId);
  expect(waiting()).toBeUndefined();
  const response = vi.fn();
  const pending = rpc.serverRequest(method, params, 0).then(response);
  await vi.waitFor(() =>
    expect(waiting()).toMatchObject({ kind: 'input', requestId: '0', turnId }),
  );
  const questions = async () => {
    await network.collectResults();
    return (await (await request(route)).json()).questions;
  };
  const [first, second] = await questions();
  expect(first).toMatchObject({
    options: ['PDF'],
    resume: {
      taskId,
      native: { turnId, requestId: '0', questionId: 'format', descriptions: ['Printable'] },
    },
  });
  expect(second).toMatchObject({
    prompt: 'Which style?',
    resume: { native: { questionId: 'style' } },
  });
  const reply = (id: string, answer: string, scene?: string) =>
    request(route + '/questions', { id, action: 'answer', answer }, scene);
  expect((await reply(first.id, 'PDF', 'other')).status).toBe(409);
  expect((await reply(first.id, 'TXT')).status).toBe(400);
  expect((await reply(second.id, 'Detailed')).status).toBe(200);
  // A failed history refresh does not cancel the RPC or its partially filled form.
  const list = vi.spyOn(adapter, 'list');
  list.mockRejectedValueOnce(Error('temporary listing failure'));
  bridge.invalidate();
  await network.collectResults();
  const offline = await (await request(route)).json();
  expect(offline.activeRun.check.kind).toBe('offline');
  const partialForm = [
    { id: first.id, status: 'open' },
    { id: second.id, status: 'answered', answer: 'Detailed' },
  ];
  expect(offline.questions).toMatchObject(partialForm);
  bridge.invalidate();
  expect(await questions()).toMatchObject(partialForm);
  expect(response).not.toHaveBeenCalled();
  expect((await reply(first.id, 'PDF')).status).toBe(200);
  await pending;
  expect(response).toHaveBeenCalledExactlyOnceWith({
    answers: { format: { answers: ['PDF'] }, style: { answers: ['Detailed'] } },
  });
  expect(waiting()).toBeUndefined();
  expect((await reply(first.id, 'PDF')).status).toBe(200);
  expect(calls.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1);

  const expired = rpc.serverRequest(method, params, 3);
  await vi.waitFor(() => expect(waiting()?.requestId).toBe('3'));
  const stale = (await questions()).at(-1);
  rpc.notification('serverRequest/resolved', { threadId: 'other', requestId: 3 });
  expect(waiting()?.requestId).toBe('3');
  rpc.notification('serverRequest/resolved', { threadId: 'thread', requestId: 3 });
  expect(await expired).toBeUndefined();
  expect((await reply(stale.id, 'invalid')).status).toBe(409);
  // A withdrawn RPC must still expire even when the session cannot be listed.
  list.mockRejectedValueOnce(Error('temporary listing failure'));
  bridge.invalidate();
  expect((await questions()).at(-1)).toMatchObject({
    status: 'deferred',
    resume: { native: { expired: true } },
  });

  let decide!: (yes: boolean) => void;
  adapter.confirmApproval = () =>
    new Promise((resolve) => {
      decide = resolve;
    });
  const approval = rpc.serverRequest(
    'item/commandExecution/requestApproval',
    { ...ids, itemId: 'command' },
    4,
  );
  expect(waiting()).toMatchObject({ kind: 'approval', requestId: '4' });
  expect((await reply(stale.id, 'allow')).status).toBe(409);
  decide(false);
  expect(await approval).toEqual({ decision: 'decline' });
  expect(waiting()).toBeUndefined();

  const child = {
    type: 'collabAgentToolCall',
    id: 'child-call',
    tool: 'wait',
    senderThreadId: 'thread',
    receiverThreadIds: ['child'],
  };
  rpc.notification('item/started', { ...ids, item: child });
  const live = async () => (await adapter.selectedTasks(new Set(['thread'])))[0];
  const observed = await live();
  expect(observed.waiting).toMatchObject({ kind: 'child', childIds: ['agent_codex_child'] });
  rpc.notification('item/agentMessage/delta', { threadId: 'unrelated', turnId: 'other' });
  expect((await live()).lastActivityAt).toBe(observed.lastActivityAt);
  const time = vi.spyOn(Date, 'now').mockReturnValue(observed.lastActivityAt! + 1000);
  rpc.notification('item/agentMessage/delta', { threadId: 'child', turnId: 'other' });
  expect((await live()).lastActivityAt).toBe(observed.lastActivityAt! + 1000);
  time.mockRestore();
  rpc.notification('item/completed', { ...ids, item: child });
  expect((await live()).waiting).toBeUndefined();

  const disconnected = rpc.serverRequest(method, params, 5);
  await vi.waitFor(() => expect(waiting()?.requestId).toBe('5'));
  const [partial, lost] = (await questions()).slice(-2);
  expect((await reply(partial.id, 'PDF')).status).toBe(200);
  // Simulate disconnection after persistence, just before the RPC reply.
  network.onChanged = () => {
    network.onChanged = undefined;
    adapter.close();
  };
  expect((await reply(lost.id, 'again')).status).toBe(409);
  expect(await disconnected).toBeUndefined();
  expect((await reply(lost.id, 'again')).status).toBe(409);
  const saved = (await (await request(route)).json()).questions;
  expect(saved[0]).toMatchObject({ status: 'answered', resume: { resumedTaskId: taskId } });
  for (const row of saved.slice(-2)) {
    expect(row).toMatchObject({ status: 'deferred', resume: { native: { expired: true } } });
    expect(row.resume.resumedTaskId).toBeUndefined();
  }
});

it('sends the original Antigravity form values, even when the option titles differ', () => {
  const request = antigravityQuestion(true, {
    mode: 'form',
    requestedSchema: {
      properties: {
        color: {
          title: 'Color',
          type: 'string',
          oneOf: [
            { const: 'green', title: 'Green option' },
            { const: 'blue', title: 'Blue option' },
          ],
        },
        email: { title: 'Email a copy?', type: 'boolean' },
      },
    },
  });
  expect(request!.questions[0]).toMatchObject({
    id: 'color',
    options: ['Green option', 'Blue option'],
    optionsOnly: true,
  });
  expect(
    request!.response(
      new Map([
        ['color', 'Blue option'],
        ['email', 'false'],
      ]),
    ),
  ).toEqual({ action: 'accept', content: { color: 'blue', email: false } });
  expect(
    antigravityQuestion(true, {
      mode: 'form',
      requestedSchema: { properties: { token: { type: 'string', format: 'password' } } },
    }),
  ).toBeUndefined();
});

it('pairs optional agy write-ins with their choices regardless of field order', () => {
  const request = antigravityQuestion(true, {
    mode: 'form',
    requestedSchema: {
      required: ['q1'],
      properties: {
        q1_other: { type: 'string', title: 'Write in another color' },
        q1: {
          type: 'string',
          title: 'Color',
          oneOf: [
            { const: 'other', title: 'Other' },
            { const: 'b', title: 'Blue', description: 'Default color' },
          ],
        },
        q2: { type: 'string', title: 'Size', enum: ['s', 'm'], enumNames: ['Small', 'Medium'] },
        q2_other: { type: 'string', title: 'Another size' },
      },
    },
  })!;
  expect(request.questions).toEqual([
    { id: 'q1', prompt: 'Color', options: ['Blue'], descriptions: ['Default color'] },
    { id: 'q2', prompt: 'Size', options: ['Small', 'Medium'] },
  ]);
  expect(
    request.response(
      new Map([
        ['q1', 'Blue'],
        ['q2', 'Medium'],
      ]),
    ),
  ).toEqual({
    action: 'accept',
    content: { q1: 'b', q2: 'm' },
  });
  expect(
    request.response(
      new Map([
        ['q1', 'Gray'],
        ['q2', 'Large'],
      ]),
    ),
  ).toEqual({
    action: 'accept',
    content: { q1: 'other', q1_other: 'Gray', q2_other: 'Large' },
  });
});

it('limits a Being delegation to one live native choice and sends its original option once', async () => {
  const { network, bridge, rpc, calls, route, request } = await launchCodex();
  const pending = rpc.serverRequest(
    'item/tool/requestUserInput',
    {
      threadId: 'thread',
      turnId: 'turn',
      questions: [
        {
          id: 'format',
          question: 'Which format?',
          options: [{ label: 'PDF', description: 'Printable' }, { label: 'HTML' }],
        },
        { id: 'style', question: 'Which style?', options: null },
      ],
    },
    0,
  );
  await vi.waitFor(() =>
    expect(
      bridge.nativeRequests.waiting('agent_codex_thread', 'agent_codex_thread:turn'),
    ).toBeDefined(),
  );
  await network.collectResults();
  const {
    questions: [first, second],
  } = await (await request(route)).json();
  const path = route + '/questions';
  const grant = (id: string) =>
    network.handle(
      new Request('beings://desktop/api/' + path, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': 'being', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action: 'delegate' }),
      }),
      'desktop',
    );
  expect((await grant(second.id)).status).toBe(409);
  const { sceneId, text, guide } = await (await grant(first.id)).json();
  expect(sceneId).toBe('scene');
  expect(text).toContain('Test questions');
  expect(guide).toContain('Printable');
  expect(guide).not.toContain('Which style?');
  const id = guide.match(/delegate_[0-9a-f-]{36}/)[0];
  const submit = (id: string, answer: string, scene = 'scene') =>
    request(path, { action: 'answer', id, answer }, scene);
  expect((await submit(id, '2', 'other')).status).toBe(409);
  expect((await submit(id, 'HTML')).status).toBe(400);
  expect((await request(path, { id: first.id, action: 'defer' })).status).toBe(200);
  expect((await request(path, { id: first.id, action: 'reopen' })).status).toBe(200);
  expect((await submit(id, '2')).status).toBe(409);
  const fresh = (await (await grant(first.id)).json()).guide.match(/delegate_[0-9a-f-]{36}/)[0];
  const replies = await Promise.all([submit(fresh, '2'), submit(fresh, '1')]);
  expect(replies.map((row) => row.status).sort()).toEqual([200, 409]);
  expect((await submit(second.id, 'Simple')).status).toBe(200);
  expect(await pending).toEqual({
    answers: {
      format: { answers: [replies[0].ok ? 'HTML' : 'PDF'] },
      style: { answers: ['Simple'] },
    },
  });
  expect(calls.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1);
});

it.each(['', 'Try another approach'])(
  'does not replay a newer native failure for an earlier blocker (note %j)',
  async (note) => {
    const { finish, request, turns, calls } = await launchCodex();
    const [blocker] = await finish({ text: 'First failure' }, 'failed');
    turns.push({
      ...turns[0],
      id: 'elsewhere',
      items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Another request' }] }],
    });
    const reply = await request('work/blockers', { id: blocker.id, action: 'retry', note });
    expect(reply.status).toBe(409);
    expect(calls.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1);
    expect(await (await request('work/blockers')).json()).toEqual([blocker]);
  },
);

it('keeps decisions scoped to the source scene even in full access', async () => {
  const { finish, request } = await launchCodex();
  const [blocker] = await finish({ text: 'Failed' }, 'failed');
  expect(await (await request('work/blockers', undefined, 'other')).json()).toEqual([]);
  for (const action of ['ignore', 'abandon', 'retry']) {
    expect((await request('work/blockers', { id: blocker.id, action }, 'other')).status).toBe(409);
  }
  expect(await (await request('work/blockers')).json()).toEqual([blocker]);
});

it.each(['follow', 'full-access', 'ask', 'auto-review'] as const)(
  'uses the shared approval policy for single Codex operations in %s mode',
  async (choice) => {
    const { adapter, rpc, thread } = await launchCodex(choice);
    const prompt = vi.fn(async () => false);
    const approval = new ToolApproval(adapter.permissionMode, prompt);
    adapter.confirmApproval = approval.confirm.bind(approval);
    const request = (method: string, extra: object = {}) =>
      rpc.serverRequest('item/' + method + '/requestApproval', {
        threadId: thread.id, turnId: 'turn', itemId: 'tool', ...extra,
      }, 42);
    const full = choice === 'full-access' || choice === 'follow';
    for (const method of ['commandExecution', 'fileChange']) {
      expect(await request(method, { availableDecisions: ['accept', 'decline'] }))
        .toEqual({ decision: full ? 'accept' : 'decline' });
    }
    expect(prompt).toHaveBeenCalledTimes(full ? 0 : 2);
    expect(await request('commandExecution', { availableDecisions: ['acceptForSession'] }))
      .toEqual({ decision: 'cancel' });
    expect(await request('permissions', { permissions: { network: { enabled: true } } }))
      .toEqual({ permissions: {}, scope: 'turn' });
    expect(await request('fileChange', { grantRoot: '/other' })).toEqual({ decision: 'decline' });
    expect(await request('commandExecution', { additionalPermissions: { network: { enabled: true } } }))
      .toEqual({ decision: 'decline' });
    expect(prompt).toHaveBeenCalledTimes(full ? 3 : 5);
  },
);

it('isolates identical file change IDs across threads and rejects consent after a permission change', async () => {
  const { adapter, rpc, thread } = await launchCodex();
  const event = {
    threadId: thread.id,
    turnId: 'turn',
    item: { type: 'fileChange', id: 'change', changes: [
      {kind: {type: 'add'}, path: '/demo/own.txt', diff: 'one\ntwo'},
    ] },
  };
  rpc.notification('item/started', event);
  rpc.notification('item/completed', { ...event, threadId: 'other' });
  const prompt = vi.fn(async () => {
    adapter.permission = () => 'ask';
    return true;
  });
  adapter.confirmApproval = prompt;
  const decision = await rpc.serverRequest(
    'item/fileChange/requestApproval',
    {
      threadId: thread.id,
      turnId: 'turn',
      itemId: 'change',
    },
    42,
  );
  expect(prompt).toHaveBeenCalledWith(
    expect.objectContaining({
      detail: expect.stringContaining('one\\ntwo'),
      preview: expect.stringContaining('own.txt\n"/demo/own.txt"\n\none\ntwo'),
    }),
    true,
  );
  expect(decision).toEqual({ decision: 'decline' });
});

it('rejects a dialog retry when another Codex turn finished while acquiring the writer', async () => {
  const f = await launchCodex();
  const [blocker] = await f.finish({ text: 'Failed' }, 'failed');
  const work = new WorkModel();
  work.configure('being');
  work.snapshot = await f.network.snapshot();
  work.selectedId = blocker.taskId;
  const task = work.selected!.tasks.at(-1)!;
  work.details = [await f.network.detail(task, 'being')];
  const posted: unknown[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      posted.push(JSON.parse(String(init.body)));
      if (posted.length === 1) return new Response('rate limited', { status: 429 });
    }
    return f.network.handle(new Request(url, init));
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  await expect(work.retry(task, 'scene')).rejects.toThrow('429');
  f.resume.mockImplementationOnce(async () => {
    f.turns.push({ ...f.turns[0], id: 'other', items: [] });
  });
  await expect(work.submissionIssue!.retry!()).rejects.toThrow('409');
  expect(posted).toEqual(Array(2).fill({ input_turn_id: 'agent_codex_thread:turn' }));
  expect(f.calls.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1);
  expect(f.calls.mock.calls.at(-1)).toEqual(['thread/unsubscribe', { threadId: 'thread' }]);
});

it.each(['same', 'before retry', 'during approval', 'during resume'])(
  'portal_work retries the selected run.list failure only (external turn = %s)',
  async (when) => {
    const f = await launchCodex();
    await f.finish({ text: 'Failed' }, 'failed');
    const advance = () => f.turns.push({
      ...f.turns[0],
      id: 'external',
      items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Different instructions' }] }],
    });
    const runtime = new ClientCapabilityRuntime(
      [workCapability((...args) => f.network.context(...args))],
      async (_, plan) => {
        if (plan.operation !== 'run.retry') return;
        expect(plan).toMatchObject({ tool: 'portal_work', effect: 'execute' });
        if (when === 'during approval' && Object.hasOwn(plan.input as object, 'input_turn_id')) advance();
      },
    );
    const invoke = async (operation: string, input: Record<string, unknown>) => JSON.parse(
      await runtime.invoke(
        { capability: 'work', operation, input, supervised: true, allowExec: true },
        { endpoint: 'being', sceneId: 'scene', generation: 1, caller: 'heart', signal: new AbortController().signal },
      ),
    );
    const [failure] = (await invoke('run.list', { item_id: f.itemId })).entries;
    const task_id = 'agent_codex_thread';
    expect(failure).toMatchObject({ status: 'failed', run_id: task_id, turn_id: task_id + ':turn' });
    const retry = (input_turn_id?: string) =>
      invoke('run.retry', { task_id: failure.run_id, ...(input_turn_id && { input_turn_id }) });
    if (when === 'before retry') advance();
    if (when === 'during resume') f.resume.mockImplementationOnce(async () => { advance(); });
    const starts = () => f.calls.mock.calls.filter(([method]) => method === 'turn/start');
    const first = structuredClone(starts()[0]);
    await expect(retry()).rejects.toThrow(/work_turn_changed.*input_turn_id/);
    expect(starts()).toEqual([first]);
    if (when === 'same') {
      expect(await retry(failure.turn_id)).toEqual({ task_id });
      await expect(retry(failure.turn_id)).rejects.toThrow('work_turn_changed');
      expect(starts()).toEqual([first, first]);
    } else {
      await expect(retry(failure.turn_id)).rejects.toThrow('work_turn_changed');
      expect(starts()).toEqual([first]);
      expect(f.turns.map(turn => turn.id)).toEqual(['turn', 'external']);
    }
  },
);
