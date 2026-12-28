import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { antigravityQuestion } from '../../desktop/main/agent-bridge/antigravity-question';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { WorkNetwork } from '../../desktop/main/work/network';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { WorkItems } from '../../desktop/main/work/items';
import { openBlockers } from '../../desktop/main/work/queries/tasks';
import { shouldPromptWorkBlocker } from '../../desktop/shared/work/domain';
import {
  withoutWorkOutputDirectory,
  workInputReceipt,
  workOutputDirectoryPrompt,
} from '../../desktop/shared/work/prompts';

async function launchCodex(choice: 'follow' | 'full-access' | 'ask' | 'auto-review' = 'follow') {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'town-native-question-')));
  const adapter = new CodexAdapter([process.execPath]);
  adapter.permissionMode = () => 'full-access';
  const bridge = new AgentBridge([adapter]);
  if (choice !== 'follow') adapter.permission = () => choice;
  onTestFinished(async () => {
    bridge.close();
    vi.restoreAllMocks();
    await rm(cwd, { recursive: true, force: true });
  });
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ directory: cwd, endpoint: 'being' }),
  );
  network.bridge = bridge;
  network.sceneIds = () => ['scene', 'other'];
  network.readTasks = async () => ({ endpoint: 'being', tasks: [] });
  const request = (resource: string, body?: object, scene = 'scene') =>
    network.handle(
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
  const calls = vi
    .spyOn(JsonRpcProcess.prototype, 'request')
    .mockImplementation(async (method, params) => {
      if (method === 'turn/start') {
        const turn = {
          id: turns.length ? 'reply' : 'turn',
          status: 'inProgress',
          items: [
            { id: 'request', type: 'userMessage', content: (params as { input: unknown }).input },
          ],
          startedAt: Math.floor(Date.now() / 1000),
          completedAt: null,
        };
        turns.push(turn);
        return { turn } as never;
      }
      if (method === 'thread/turns/list')
        return {
          data: (params as { limit: number }).limit === 1 ? turns.slice(-1) : turns,
        } as never;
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
  network.onBlockersChanged = (_, show) => prompts.push(show);
  async function finish(message: object, status = 'completed') {
    const turn = turns.at(-1)!;
    turn.status = status;
    turn.completedAt = turn.startedAt;
    turn.items.push({ type: 'agentMessage', id: 'question', ...message });
    thread.status.type = 'idle';
    thread.updatedAt = turn.completedAt;
    rpc.notification('turn/completed', { threadId: thread.id, turn });
    await network.collectResults();
    return (await request('work/blockers')).json();
  }
  return { adapter, bridge, network, request, rpc, thread, turns, calls, route, prompts, finish };
}

it('binds a native image-only follow-up to its own output directory and preserves the attachment', async () => {
  const { network, request, route, finish, calls, thread } = await launchCodex();
  await finish({ text: 'First delivery' });
  const native = (method: string, body: object) =>
    network.native(
      new Request('beings://codex/' + method, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': 'being', 'X-Work-Scene': 'scene' },
        body: JSON.stringify({ threadId: thread.id, ...body }),
      }),
    );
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

it.each([false, true])(
  'only resumes the Codex turn that asked the question (native thread advanced = %s)',
  async (advanced) => {
    const { bridge, request, thread, turns, calls, finish, prompts, route } = await launchCodex();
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
    if (advanced) turns.push({ ...turn, id: 'external', items: [] });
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
      expect(await (await request('work/blockers')).json()).toMatchObject([{ id: blocker.id }]);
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
