import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { antigravityQuestion } from '../../desktop/main/agent-bridge/antigravity-question';
import { WorkNetwork } from '../../desktop/main/work/network';

async function launchCodex() {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'town-native-question-')));
  const adapter = new CodexAdapter([process.execPath]);
  adapter.permissionMode = () => 'full-access';
  const bridge = new AgentBridge([adapter]);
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
  const prepared = { thread, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } };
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
  return { adapter, bridge, network, request, rpc, thread, turns, calls, route };
}

it.each([false, true])(
  'only resumes the Codex turn that asked the question (native thread advanced = %s)',
  async (advanced) => {
    const { bridge, network, request, rpc, thread, turns, calls } = await launchCodex();
    const [turn] = turns;
    turn.status = 'completed';
    turn.completedAt = turn.startedAt;
    turn.items.push({
      type: 'agentMessage',
      text: 'Which format?\n1. PDF\n2. HTML\nWORK_NEEDS_INPUT',
    });
    thread.status.type = 'idle';
    thread.updatedAt = turn.completedAt;
    rpc.notification('turn/completed', { threadId: thread.id, turn });
    await network.collectResults();
    const [blocker] = await (await request('work/blockers')).json();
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
    expect(started).toHaveLength(advanced ? 1 : 2);
    expect(answer.status).toBe(advanced ? 409 : 200);
    if (advanced) {
      expect(await (await request('work/blockers')).json()).toMatchObject([{ id: blocker.id }]);
    } else {
      expect(started[1][1]).toMatchObject({
        threadId: thread.id,
        input: [{ type: 'text', text: expect.stringMatching(/^HTML\n/) }],
      });
    }
  },
);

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
