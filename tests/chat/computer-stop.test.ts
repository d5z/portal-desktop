import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authorizeCapability } from '../../desktop/main/capabilities/policy';
import { ClientCapabilityRuntime } from '../../desktop/main/capabilities/runtime';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { ToolApproval, type ApprovalPrompt } from '../../desktop/main/chat/tool-approval';
import { PortalComputer } from '../../desktop/main/computer/capability';
import type { ComputerDriver } from '../../desktop/main/computer/driver';
import { ChatState } from '../../desktop/renderer/chat/models/chat';
import { ChatActivity } from '../../desktop/renderer/shared/components/chat-activity';
import type { PermissionMode } from '../../desktop/shared/security';
import { workDraftLink } from '../../desktop/shared/work/references';
import { createChatRuntime } from '../support/scene-runtime';

const endpoint = 'https://fixture.test';
const a = { scene_id: 'desktop-a', scene_meta: { client: 'test', scene_label: 'A' } };
const b = { scene_id: 'desktop-b', scene_meta: { client: 'test', scene_label: 'B' } };
const meta = { stream_id: 'stream-1', scene_id: a.scene_id };
const tool = { scene_id: a.scene_id, call_id: 'op1', name: 'portal_computer' };
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'location',
    new URL('beings://chat/?scene_id=desktop-a&scene_strict=1&history_scope=' + endpoint),
  );
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Entry = 'restore' | 'direct' | '进度？' | '停止！';
type Control = 'stop' | 'no-stop' | 'cancel-tool' | 'tool-only' | 'other-scene' | 'task';

function conversation(entry: Entry, status: number, current: typeof a, events: string[]) {
  const connection = { endpoint, being: 'fixture', token: '', relaySecret: '', link: '' };
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const emit = (event: string, data: object) =>
    stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const stops: unknown[] = [];
  const proxy = new ChatProxy(
    () => connection,
    async (url, init) => {
      switch (new URL(String(url)).pathname) {
        case '/api/stream/active':
          if (entry !== 'restore') return new Response(null, { status: 204 });
          events.push('GET active stream-1');
          return Response.json({
            ...meta,
            origin: 'human',
            finished: false,
            next_seq: 2,
            events: [{ seq: 1, event: 'tool_use', data: tool }],
          });
        case '/api/chat/stream': {
          const { scene_id, message } = JSON.parse(String(init!.body));
          if (scene_id === b.scene_id) return new Response(new ReadableStream());
          if (stream) {
            events.push(`splice ${message} 202`);
            return new Response(null, { status: 202 });
          }
          events.push('SSE stream-1');
          return new Response(
            new ReadableStream({
              start(out) {
                stream = out;
                init!.signal!.addEventListener('abort', () =>
                  out.error(new DOMException('Aborted', 'AbortError')),
                );
                emit('meta', meta);
              },
            }),
            { headers: { 'Content-Type': 'text/event-stream' } },
          );
        }
        case '/api/stop': {
          const request = new Request(url, init);
          const body = await request.json();
          stops.push([request.method, body, request.headers.has('X-Portal-Scene-Id')]);
          events.push(`service stop ${body.stream_id} ${status}`);
          if (!status) throw new TypeError('fixture connection lost');
          return new Response(null, { status });
        }
        case '/health':
          return new Response('OK fixture');
        default:
          return Response.json({ messages: [], sbs_enabled: false });
      }
    },
    current,
    (id) => [a, b].find((scene) => scene.scene_id === id),
  );
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => proxy.handle(new Request(url, init)));
  const state = new ChatState();
  const chat = createChatRuntime(state);
  return { chat, state, proxy, stops, emit };
}

// Hold only the reply. The first input has already taken effect, even after cancellation.
function simulatedWindow(events: string[], holdObservation = false) {
  mkdirSync('test-results', { recursive: true });
  const dir = mkdtempSync('test-results/computer-stop-');
  const markers = dir + '/QA';
  const received: string[] = [];
  let release!: () => void;
  const receipt = new Promise<void>((resolve) => {
    release = resolve;
  });
  const driver: Pick<ComputerDriver, 'call' | 'close'> = {
    close() {},
    async call(operation, input, signal) {
      received.push(operation);
      events.push('driver ' + operation);
      signal.throwIfAborted();
      if (operation === 'computer.click') {
        expect(input.element).toBe(7);
        signal.throwIfAborted();
        appendFileSync(markers, '7\n');
        events.push('QA mark 7');
      }
      if (received.length === (holdObservation ? 1 : 2)) {
        const cancelled = () => events.push('driver signal aborted');
        signal.addEventListener('abort', cancelled, { once: true });
        await receipt;
        signal.removeEventListener('abort', cancelled);
        events.push('first receipt');
      }
      return {
        snapshot: {
          id: String(received.length),
          app: { name: 'QA', pid: 12 },
          window: { id: 34, title: 'QA' },
          elements: [{ index: 7, role: 'Button', enabled: true }],
        },
        action: { verified: true },
      };
    },
  };
  return {
    driver,
    received,
    release,
    marks: () => readFileSync(markers, 'utf8').trim().split('\n'),
    dispose: () => rmSync(dir, { recursive: true }),
  };
}

async function exercise(
  entry: Entry,
  permissionMode: PermissionMode,
  status: number,
  control: Control = 'stop',
) {
  const events: string[] = [];
  const current = control === 'other-scene' ? b : a;
  const { chat, state, proxy, stops, emit } = conversation(entry, status, current, events);
  const qa = simulatedWindow(events);
  const prompt = vi.fn(async () => true);
  const settings = { permissionMode, allowExec: true };
  const approvals = new ToolApproval(() => permissionMode, prompt);
  const scope = { turn: proxy.computerTurn.bind(proxy), input: proxy.computerInput.bind(proxy) };
  const computer = new PortalComputer(
    qa.driver,
    approvals,
    (source) => source.endpoint === endpoint && source.sceneId === current.scene_id,
    () => true,
    undefined,
    scope,
  );
  const tools = new ClientCapabilityRuntime([computer.capability()], (source, plan) =>
    authorizeCapability(source, plan, approvals, settings),
  );
  const toolRequest = new AbortController();
  let other: Response | undefined;
  try {
    await chat.start();
    if (entry !== 'restore') {
      await chat.send('run');
      await flush();
      if (entry !== 'direct') {
        await chat.send(entry, [], { mode: 'interrupt' });
        await flush();
        expect(events).toContain(`splice ${entry} 202`);
      }
      emit('tool_use', tool);
    }
    await flush();
    const run = state.items.find(
      (item) =>
        item.kind === 'run' &&
        item.entries.some((e) => e.type === 'tool' && e.toolCallId === 'op1'),
    );
    if (!run || run.kind !== 'run') throw new Error('Expected the live op1 run');
    expect(state.streaming).toBe(true);
    expect(stops).toEqual([]);
    expect(!!proxy.computerTurn(endpoint, a.scene_id)).toBe(entry === 'direct');
    events.push(`op1 active, grant=${!!scope.turn(endpoint, a.scene_id)}`);
    if (control === 'other-scene') {
      other = await proxy.handle(
        new Request('beings://chat/api/chat/stream', {
          method: 'POST',
          headers: { 'X-Portal-Scene-Id': b.scene_id },
          body: JSON.stringify({ message: 'B' }),
        }),
      );
    }
    const click = { operation: 'click', input: { element: 7 } };
    events.push('batch ' + (control === 'task' ? 'sub_1' : current.scene_id));
    const result = tools
      .invoke(
        {
          capability: 'computer',
          operation: 'computer.batch',
          supervised: permissionMode === 'supervised',
          allowExec: true,
          input: { steps: [{ operation: 'observe', input: { app: 'QA' } }, click, click] },
        },
        {
          endpoint,
          sceneId: current.scene_id,
          generation: 1,
          signal: toolRequest.signal,
          caller: control === 'task' ? 'subagent' : 'heart',
          taskId: control === 'task' ? 'sub_1' : undefined,
        },
      )
      .then(
        () => 'done',
        (error: Error) => error.name,
      );
    await flush();
    expect(prompt).toHaveBeenCalledTimes(permissionMode === 'supervised' ? 1 : 0);
    expect(qa.marks()).toEqual(['7']);
    if (control !== 'no-stop' && control !== 'tool-only') {
      events.push('stop button A');
      await chat.stopCurrentTurn();
      await flush();
      expect(stops).toEqual([['POST', { stream_id: 'stream-1' }, false]]);
      const html = renderToStaticMarkup(createElement(ChatActivity, { run }));
      if (!status || status === 202 || status === 503) {
        expect(state.streaming).toBe(true);
        expect(state.items.some((item) => item.kind === 'message' && item.notice === 'stop')).toBe(
          true,
        );
        expect(html).not.toContain('已停止');
        events.push('UI stop unconfirmed');
      } else {
        expect(run.status).toBe('stopped');
        expect(html).toContain('已停止');
        events.push('UI 已停止');
      }
    }
    expect(toolRequest.signal.aborted).toBe(false);
    if (control === 'cancel-tool' || control === 'tool-only') {
      events.push('independent tool cancel');
      toolRequest.abort();
    }
    events.push(`release, tool cancelled=${toolRequest.signal.aborted}`);
    qa.release();
    const outcome = await result;
    await flush();
    const received = qa.received,
      marks = qa.marks();
    if (process.env.PB35_TRACE)
      console.log(
        'PB35 ' +
          JSON.stringify({
            entry,
            permissionMode,
            status,
            control,
            events,
            received,
            marks,
            outcome,
          }),
      );
    const interrupted = control === 'stop' || toolRequest.signal.aborted;
    expect({ received, marks, outcome }).toEqual(
      interrupted
        ? { received: ['computer.observe', 'computer.click'], marks: ['7'], outcome: 'AbortError' }
        : {
            received: ['computer.observe', 'computer.click', 'computer.click'],
            marks: ['7', '7'],
            outcome: 'done',
          },
    );
    expect(events.includes('driver signal aborted')).toBe(interrupted);
    if (other) expect(proxy.computerTurn(endpoint, b.scene_id)?.aborted).toBe(false);
  } finally {
    qa.release();
    computer.close();
    chat.dispose();
    proxy.abortAll();
    await other?.body?.cancel();
    qa.dispose();
  }
}

for (const entry of ['restore', '进度？', '停止！'] as const) {
  for (const mode of ['supervised', 'full-access'] as const) {
    it.each([200, 204])(`stops the remaining ${mode} batch after ${entry} and HTTP %i`, (status) =>
      exercise(entry, mode, status),
    );
  }
  it(`honors independent tool cancellation after ${entry}`, () =>
    exercise(entry, 'supervised', 200, 'cancel-tool'));
  it(`runs both clicks without a stop button after ${entry}`, () =>
    exercise(entry, 'supervised', 200, 'no-stop'));
}
it('honors tool cancellation alone with the chat still active', () =>
  exercise('restore', 'supervised', 200, 'tool-only'));
it('stops a direct send', () => exercise('direct', 'supervised', 200));
it.each([202, 503])('halts local input even when HTTP %i leaves chat stop unconfirmed', (status) =>
  exercise('restore', 'supervised', status),
);
it('leaves a concurrent conversation running', () =>
  exercise('restore', 'full-access', 200, 'other-scene'));
it('leaves a separate task in the same conversation running', () =>
  exercise('restore', 'full-access', 200, 'task'));

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

// Two chat runtimes share the same authenticated proxy and serialized fake driver.
function race(mode: PermissionMode = 'full-access', holdObservation = false, stopStatus = 204) {
  const events: string[] = [];
  const qa = simulatedWindow(events, holdObservation);
  let connection = { endpoint, being: 'fixture', token: '', relaySecret: '', link: '' };
  let active: object | undefined;
  const readers: ReadableStreamDefaultController<Uint8Array>[] = [];
  const replies: ReturnType<typeof gate>[] = [];
  const upstream: string[] = [];
  const emit = (event: string, data: object) =>
    readers
      .at(-1)!
      .enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const proxy = new ChatProxy(
    () => connection,
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/health') return new Response('OK fixture');
      if (path === '/api/stream/active')
        return active ? Response.json(active) : new Response(null, { status: 204 });
      if (path === '/api/chat/stream') {
        const { message, scene_id } = JSON.parse(String(init!.body));
        events.push('send ' + message);
        if (message === 'splice') return new Response(null, { status: 202 });
        return new Response(
          new ReadableStream({
            start(out) {
              readers.push(out);
              init!.signal!.addEventListener('abort', () =>
                out.error(new DOMException('Aborted', 'AbortError')),
              );
              if (message === 'pre-meta') return;
              emit('meta', { stream_id: message, scene_id });
              emit('tool_use', { ...tool, scene_id, call_id: message });
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      }
      if (path === '/api/stop') {
        const request = new Request(url, init);
        const { stream_id } = await request.json();
        expect([...request.headers.keys()].filter((key) => key.startsWith('x-portal-'))).toEqual(
          [],
        );
        events.push('upstream ' + stream_id);
        const reply = replies[upstream.length];
        upstream.push(stream_id);
        await reply?.wait;
        events.push('receipt ' + stream_id + ' ' + stopStatus);
        return new Response(null, { status: stopStatus });
      }
      return Response.json({ messages: [], sbs_enabled: false });
    },
    a,
    (id) => [a, b].find((scene) => scene.scene_id === id),
  );
  let bufferFirstFrame = false;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const response = await proxy.handle(new Request(url, init));
    if (!bufferFirstFrame || !url.endsWith('/api/chat/stream') || response.status !== 200)
      return response;
    // Hold delivery between the main process reader and the renderer.
    const reader = response.body!.getReader();
    await reader.read();
    events.push('meta buffered');
    return new Response(
      new ReadableStream({
        start(out) {
          init.signal!.addEventListener('abort', () =>
            out.error(new DOMException('Aborted', 'AbortError')),
          );
        },
        cancel() {
          return reader.cancel();
        },
      }),
      { headers: response.headers },
    );
  });
  const prompt = vi.fn(async (_request: ApprovalPrompt) => true);
  const approvals = new ToolApproval(() => mode, prompt);
  const computer = new PortalComputer(
    qa.driver,
    approvals,
    ({ endpoint, sceneId }) => endpoint === connection.endpoint && sceneId === a.scene_id,
    () => true,
    undefined,
    { turn: proxy.computerTurn.bind(proxy), input: proxy.computerInput.bind(proxy) },
  );
  const runtime = new ClientCapabilityRuntime([computer.capability()], (context, plan) =>
    authorizeCapability(context, plan, approvals, { allowExec: true }),
  );
  const windows: ReturnType<typeof createChatRuntime>[] = [];
  const open = async (scene = a) => {
    vi.stubGlobal(
      'location',
      new URL(
        `beings://chat/?scene_id=${scene.scene_id}&scene_strict=1&history_scope=${connection.endpoint}`,
      ),
    );
    const state = new ChatState();
    const chat = createChatRuntime(state);
    windows.push(chat);
    await chat.start();
    await flush();
    return { chat, state };
  };
  const batch = (taskId?: string) => {
    events.push('invoke ' + (taskId ?? 'chat'));
    const click = { operation: 'click', input: { element: 7 } };
    return runtime
      .invoke(
        {
          capability: 'computer',
          operation: 'computer.batch',
          allowExec: true,
          supervised: mode === 'supervised',
          input: { steps: [{ operation: 'observe', input: { app: 'QA' } }, click, click] },
        },
        {
          caller: taskId ? 'subagent' : 'heart',
          taskId,
          endpoint: connection.endpoint,
          sceneId: a.scene_id,
          generation: 1,
          signal: new AbortController().signal,
        },
      )
      .then(
        () => 'done',
        (error: Error) => error.name,
      );
  };
  return {
    open,
    batch,
    qa,
    prompt,
    proxy,
    events,
    upstream,
    emit,
    task(operation: string, input: Record<string, unknown>) {
      return runtime.invoke(
        { capability: 'computer', operation, input, allowExec: true, supervised: false },
        {
          caller: 'subagent',
          taskId: 'sub_fixture',
          endpoint: connection.endpoint,
          sceneId: a.scene_id,
          generation: 1,
          signal: new AbortController().signal,
        },
      );
    },
    bufferMeta() {
      bufferFirstFrame = true;
    },
    holdStop() {
      const reply = gate();
      replies.push(reply);
      return reply.release;
    },
    restore(id: string, source = a, progress = 'tool_use') {
      active = {
        stream_id: id,
        scene_id: source.scene_id,
        origin: 'human',
        finished: false,
        next_seq: 4,
        events: [
          ...(source === b
            ? [{ seq: 1, event: 'reasoning', data: { scene_id: b.scene_id, text: 'B' } }]
            : []),
          ...(progress === 'tool_use'
            ? [{ seq: 2, event: 'meta', data: { scene_id: a.scene_id, continuation: true } }]
            : []),
          {
            seq: 3,
            event: progress,
            data: { ...tool, call_id: id, text: 'A', delta: { text: 'A' } },
          },
        ],
      };
    },
    changeEndpoint() {
      connection = { ...connection, endpoint: 'https://second.test' };
      proxy.abortAll();
      computer.close();
    },
    finish() {
      emit('content_block_delta', { scene_id: a.scene_id, delta: { text: 'completed' } });
      emit('message_stop', { scene_id: a.scene_id });
      readers.at(-1)!.close();
    },
    dispose() {
      if (process.env.PB35_TRACE)
        console.log('PB35 ' + JSON.stringify({ mode, events, received: qa.received, upstream }));
      qa.release();
      for (const reply of replies) reply.release();
      for (const chat of windows) chat.dispose();
      proxy.abortAll();
      computer.close();
      qa.dispose();
    },
  };
}

for (const mode of ['supervised', 'full-access'] as const) {
  it.each(['direct', 'restore', 'splice', 'other-service', 'same-stream', 'pre-meta'] as const)(
    `${mode} checks the stream of a competing window before stopping %s`,
    async (next) => {
      const f = race(mode);
      try {
        f.restore('old');
        const old = await f.open();
        if (next === 'other-service') f.changeEndpoint();
        f.restore(next === 'restore' ? 'new' : 'old');
        const fresh = await f.open();
        if (next === 'direct' || next === 'splice' || next === 'pre-meta') {
          const message = next === 'pre-meta' ? 'pre-meta' : 'new';
          await fresh.chat.send(message, [], { mode: 'interrupt' });
          await flush();
          if (next === 'splice') {
            await fresh.chat.send('splice', [], { mode: 'interrupt' });
            await flush();
          }
          expect(f.events).toContain('send ' + message);
        }
        expect(old.state.streaming).toBe(true);
        const result = f.batch();
        await flush();
        expect(f.qa.marks()).toEqual(['7']);
        f.events.push('old window stop');
        await old.chat.stopCurrentTurn();
        if (next === 'pre-meta') {
          f.emit('meta', { ...meta, stream_id: 'new' });
          await flush();
        }
        f.qa.release();
        const outcome = await result;
        expect([outcome, f.qa.marks().length]).toEqual(
          next === 'same-stream' ? ['AbortError', 1] : ['done', 2],
        );
        expect(f.prompt).toHaveBeenCalledTimes(mode === 'supervised' ? 1 : 0);
      } finally {
        f.dispose();
      }
    },
  );

  it.each(['owner', 'routed'] as const)(
    `${mode} isolates the %s side of a shared replay`,
    async (side) => {
      const f = race(mode);
      try {
        f.restore('shared', b);
        const { chat, state } = await f.open();
        expect(state.streaming).toBe(true);
        const result = f.batch();
        await flush();
        if (side === 'owner') await chat.selectScene({ sceneId: b.scene_id, strict: true });
        expect(state.streaming).toBe(true);
        f.events.push('stop ' + side);
        await chat.stopCurrentTurn();
        f.qa.release();
        const outcome = await result;
        expect(state.streaming).toBe(true);
        expect([f.upstream, outcome, f.qa.marks().length]).toEqual(
          side === 'routed' ? [[], 'AbortError', 1] : [[], 'done', 2],
        );
      } finally {
        f.dispose();
      }
    },
  );

  it(`${mode} handles another stop before the previous HTTP receipt`, async () => {
    const f = race(mode);
    try {
      const { chat, state } = await f.open();
      await chat.send('old');
      await flush();
      const releaseOld = f.holdStop();
      const releaseNew = f.holdStop();
      f.events.push('stop old');
      const first = chat.stopCurrentTurn();
      await flush();
      f.finish();
      await flush();
      const readyAfterEof = !state.stopping;
      await chat.send('new');
      await flush();
      expect(f.events).toContain('send new');
      const batch = f.batch();
      await flush();
      expect(f.qa.marks()).toEqual(['7']);
      f.events.push('stop new');
      const second = chat.stopCurrentTurn();
      await flush();
      const beforeReceipt = f.events.includes('driver signal aborted');
      releaseOld();
      await first;
      const stillStopping = state.stopping;
      f.qa.release();
      const outcome = await batch;
      releaseNew();
      await second;
      expect({
        readyAfterEof,
        beforeReceipt,
        stillStopping,
        outcome,
        stops: f.upstream,
        marks: f.qa.marks(),
      }).toEqual({
        readyAfterEof: true,
        beforeReceipt: true,
        stillStopping: true,
        outcome: 'AbortError',
        stops: ['old', 'new'],
        marks: ['7'],
      });
    } finally {
      f.dispose();
    }
  });

  it(`${mode} keeps a failed stop local to the stopped stream across replays`, async () => {
    const f = race(mode, false, 503);
    try {
      f.restore('old');
      const { chat, state } = await f.open();
      f.events.push('stop old');
      await chat.stopCurrentTurn();
      expect(state.streaming).toBe(true);
      f.qa.release();
      await f.open();
      f.events.push('replay old');
      const late = await f.batch();
      const dispatched = f.qa.received.length;
      f.restore('new');
      await f.open();
      f.events.push('replay new');
      const fresh = await f.batch();
      expect([late, dispatched, fresh, f.qa.marks()]).toEqual([
        'AbortError',
        0,
        'done',
        ['7', '7'],
      ]);
      expect(f.prompt).toHaveBeenCalledTimes(mode === 'supervised' ? 1 : 0);
      expect(f.proxy.computerTurn(endpoint, a.scene_id)).toBeUndefined();
    } finally {
      f.dispose();
    }
  });

  it(`${mode} stops a batch even if it enters the capability after the button`, async () => {
    const f = race(mode);
    try {
      f.restore('slow');
      const { chat } = await f.open();
      const release = f.holdStop();
      f.events.push('stop before dispatch');
      const stop = chat.stopCurrentTurn();
      await flush();
      const batch = f.batch();
      f.qa.release();
      const outcome = await batch;
      release();
      await stop;
      expect([outcome, f.qa.received]).toEqual(['AbortError', []]);
      const task = await f.batch('sub_alone');
      expect([task, f.qa.marks()]).toEqual(['done', ['7', '7']]);
    } finally {
      f.dispose();
    }
  });
}

it('retires a direct grant on stop before the receipt', async () => {
  const f = race('supervised');
  try {
    const { chat } = await f.open();
    await chat.send('direct');
    await flush();
    const grant = f.proxy.computerTurn(endpoint, a.scene_id);
    expect(grant?.aborted).toBe(false);
    const release = f.holdStop();
    f.events.push('stop direct');
    const stop = chat.stopCurrentTurn();
    await flush();
    const retired = grant?.aborted;
    release();
    await stop;
    expect(retired).toBe(true);
  } finally {
    f.dispose();
  }
});

it.each(['reasoning', 'content_block_delta'])(
  'does not stop a transport shared via %s',
  async (progress) => {
    const f = race();
    try {
      f.restore('shared', b, progress);
      const { chat, state } = await f.open(b);
      expect(state.streaming).toBe(true);
      f.events.push('stop owner');
      await chat.stopCurrentTurn();
      expect([f.upstream, state.streaming]).toEqual([[], true]);
    } finally {
      f.dispose();
    }
  },
);

it('does not release a task snapshot for a rejected, late foreground batch', async () => {
  const f = race();
  try {
    f.restore('active');
    const { chat } = await f.open();
    const result = await f.task('computer.observe', { app: 'QA' });
    const snapshot = JSON.parse(result).snapshot;
    f.events.push('stop active');
    await chat.stopCurrentTurn();
    f.qa.release();
    const late = await f.batch();
    await f.task('computer.click', { snapshot_id: snapshot.id, element: 7 });
    expect([late, f.qa.received]).toEqual(['AbortError', ['computer.observe', 'computer.click']]);
  } finally {
    f.dispose();
  }
});

it('cancels pending approval and dispatches nothing if allow-once arrives late', async () => {
  const f = race('supervised');
  const permission = gate();
  try {
    f.restore('approval');
    const { chat } = await f.open();
    f.prompt.mockImplementationOnce(async (prompt) => {
      expect(prompt.allowTurn).toBeUndefined();
      f.events.push('approval waiting');
      await permission.wait;
      return true;
    });
    const outcome = f.batch();
    await flush();
    f.events.push('stop approval');
    await chat.stopCurrentTurn();
    expect(f.prompt.mock.calls[0][0].signal.aborted).toBe(true);
    permission.release();
    f.qa.release();
    expect(await outcome).not.toBe('done');
    expect(f.qa.received).toEqual([]);
  } finally {
    permission.release();
    f.dispose();
  }
});

it('does not let an old scene notification revoke a newer approved send', async () => {
  const f = race('supervised');
  try {
    const { chat, state } = await f.open();
    await chat.send('old');
    await flush();
    const old = state.desktopSends?.get(a.scene_id);
    f.finish();
    await flush();
    const item = 'work_' + crypto.randomUUID();
    await chat.send(workDraftLink('New task', item));
    await flush();
    const current = state.desktopSends?.get(a.scene_id);
    const grant = f.proxy.computerTurn(endpoint, a.scene_id)!;
    const outcome = f.batch();
    await flush();
    f.events.push('old terminal IPC');
    f.proxy.endComputerTurn(endpoint, a.scene_id, old ?? null);
    f.qa.release();
    expect(await outcome).toBe('done');
    expect(grant.aborted).toBe(false);
    expect(f.proxy.mentionsWorkItem(endpoint, a.scene_id, item)).toBe(true);
    expect(current).toBeTruthy();
    expect(current).not.toBe(old);
    f.proxy.endComputerTurn(endpoint, a.scene_id, current);
    expect(grant.aborted).toBe(true);
    expect(f.proxy.mentionsWorkItem(endpoint, a.scene_id, item)).toBe(false);
  } finally {
    f.dispose();
  }
});

it.each(['direct', 'replacement'])('never transfers a live approval to a %s replay', async (id) => {
  const f = race('supervised');
  try {
    const { chat } = await f.open();
    await chat.send('direct');
    await flush();
    const grant = f.proxy.computerTurn(endpoint, a.scene_id)!;
    f.prompt.mockImplementationOnce(async (p) => {
      p.allowTurn!();
      return true;
    });
    f.qa.release();
    expect(await f.batch()).toBe('done');
    f.restore(id);
    await f.open();
    f.events.push('restored ' + id);
    expect(await f.batch()).toBe('done');
    expect([grant.aborted, f.prompt.mock.calls.length]).toEqual(
      id === 'direct' ? [false, 1] : [true, 2],
    );
    if (id !== 'direct') expect(f.prompt.mock.calls.at(-1)![0].allowTurn).toBeUndefined();
  } finally {
    f.dispose();
  }
});

it('checks the service target before forwarding a stop with conflicting local and remote ids', async () => {
  const f = race();
  try {
    f.restore('target');
    await f.open();
    const response = await f.proxy.handle(
      new Request('beings://chat/api/stop', {
        method: 'POST',
        headers: {
          'X-Portal-Scene-Id': a.scene_id,
          'X-Portal-Being-Endpoint': endpoint,
          'X-Portal-Stop-Stream': 'target',
        },
        body: JSON.stringify({ stream_id: 'different' }),
      }),
    );
    expect([response.status, f.upstream]).toEqual([409, []]);
  } finally {
    f.dispose();
  }
});

for (const mode of ['supervised', 'full-access'] as const) {
  it(`stops ${mode} restored input if the service connection fails`, () =>
    exercise('restore', mode, 0));

  it(`stops ${mode} before the first click when observe is pending`, async () => {
    const f = race(mode, true);
    try {
      f.restore('observing');
      const { chat } = await f.open();
      const result = f.batch();
      await flush();
      expect(f.qa.received).toEqual(['computer.observe']);
      f.events.push('stop before click');
      await chat.stopCurrentTurn();
      f.qa.release();
      expect(await result).toBe('AbortError');
      expect(f.qa.received).toEqual(['computer.observe']);
    } finally {
      f.dispose();
    }
  });

  it.each([200, 204, 202, 503])(`keeps ${mode} direct stop isolated at HTTP %i`, (status) =>
    exercise('direct', mode, status),
  );

  it.each([204, 200])(
    `${mode} cancels pre-meta input after a splice and active %i`,
    async (status) => {
      const f = race(mode);
      try {
        const { chat, state } = await f.open();
        await chat.send('pre-meta');
        await flush();
        if (status === 200) f.restore('pre-meta');
        await chat.send('splice', [], { mode: 'interrupt' });
        await flush();
        expect(f.events).toContain('send splice');
        expect(state.streaming).toBe(true);
        expect(f.proxy.computerTurn(endpoint, a.scene_id)).toBeUndefined();
        const outcome = f.batch();
        await flush();
        expect(f.qa.marks()).toEqual(['7']);
        f.events.push('stop before meta');
        await chat.stopCurrentTurn();
        f.qa.release();
        expect([await outcome, f.qa.marks(), f.upstream]).toEqual(['AbortError', ['7'], []]);
        expect(state.items.some((item) => item.kind === 'message' && item.notice === 'stop')).toBe(
          false,
        );
      } finally {
        f.dispose();
      }
    },
  );

  it(`${mode} stops after a splice even when meta is buffered before renderer delivery`, async () => {
    const f = race(mode);
    try {
      const { chat, state } = await f.open();
      f.bufferMeta();
      await chat.send('buffered');
      await flush();
      expect(f.events).toContain('meta buffered');
      await chat.send('splice', [], { mode: 'interrupt' });
      await flush();
      expect(f.events).toContain('send splice');
      expect(state.streaming).toBe(true);
      const result = f.batch();
      await flush();
      expect(f.qa.marks()).toEqual(['7']);
      f.events.push('stop before delivery');
      await chat.stopCurrentTurn();
      f.qa.release();
      expect([await result, f.qa.marks(), f.upstream]).toEqual(['AbortError', ['7'], []]);
    } finally {
      f.dispose();
    }
  });

  it(`${mode} stops the replacement stream when the same reader changes id`, async () => {
    const f = race(mode);
    try {
      const { chat } = await f.open();
      await chat.send('old');
      await flush();
      const previous = f.proxy.computerTurn(endpoint, a.scene_id)!;
      f.emit('meta', { ...meta, stream_id: 'replacement', continuation: true });
      f.emit('tool_use', { ...tool, call_id: 'replacement' });
      await flush();
      const outcome = f.batch();
      await flush();
      const retired = previous.aborted;
      f.events.push('stop replacement');
      await chat.stopCurrentTurn();
      f.qa.release();
      expect([await outcome, f.qa.marks(), f.upstream, retired]).toEqual([
        'AbortError',
        ['7'],
        ['replacement'],
        true,
      ]);
    } finally {
      f.dispose();
    }
  });
}

it.each(['original', 'replacement', 'already-routed'])(
  'stops only the routed room after live handoff to %s',
  async (id) => {
    const f = race();
    try {
      const { chat, state } = await f.open(b);
      await chat.send('original');
      await flush();
      await chat.selectScene({ sceneId: a.scene_id, strict: true });
      if (id === 'already-routed') f.emit('reasoning', { scene_id: a.scene_id, text: 'A' });
      f.emit('meta', { ...meta, stream_id: id, continuation: true });
      f.emit('tool_use', tool);
      await flush();
      expect(state.streaming).toBe(true);
      const other = f.proxy.computerInput(endpoint, b.scene_id);
      const outcome = f.batch();
      await flush();
      expect(f.qa.marks()).toEqual(['7']);
      await chat.stopCurrentTurn();
      f.qa.release();
      expect([await outcome, f.qa.marks(), f.upstream]).toEqual(['AbortError', ['7'], []]);
      expect(other?.aborted).toBe(false);
    } finally {
      f.dispose();
    }
  },
);

it.each(['send', 'restore'])('rejects an old reader stop after a competing %s', async (next) => {
  const f = race();
  try {
    if (next === 'send') f.bufferMeta();
    const old = await f.open();
    await old.chat.send(next === 'send' ? 'buffered' : 'pre-meta');
    await flush();
    if (next === 'restore') f.restore('new');
    const fresh = await f.open();
    if (next === 'send') {
      await fresh.chat.send('new');
      await flush();
      expect(f.events.filter((event) => event === 'meta buffered')).toHaveLength(2);
    }
    const result = f.batch();
    await flush();
    expect(f.qa.marks()).toEqual(['7']);
    f.events.push('old window stop before delivery');
    await old.chat.stopCurrentTurn();
    expect(
      old.state.items.find((item) => item.kind === 'message' && item.notice === 'stop'),
    ).toMatchObject({ text: expect.stringContaining('电脑操作'), retryLabel: '再次停止' });
    f.qa.release();
    expect([await result, f.qa.marks(), f.upstream]).toEqual(['done', ['7', '7'], []]);
    expect(fresh.state.streaming).toBe(true);
  } finally {
    f.dispose();
  }
});
