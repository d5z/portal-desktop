import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatState } from '../../desktop/renderer/chat/models/chat';
import { createChatRuntime } from '../support/scene-runtime';

const original = '  第一行\n\n第二行 🐾  \n';
let posts: number;
let result: number | 'timeout';
let dispose: () => void;
let history: object[];

beforeEach(() => {
  posts = 0;
  result = 'timeout';
  history = [];
  vi.useFakeTimers();
  const saved = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: string) => {
    switch (new URL(input).pathname) {
      case '/api/history':
        return Response.json({ messages: history });
      case '/api/stream/active':
        return new Response(null, { status: 204 });
      case '/health':
        return new Response('OK fixture');
      case '/api/chat/stream':
        posts++;
        if (result === 'timeout') throw new DOMException('expired', 'TimeoutError');
        if (result === 503 || result === 507) {
          const code = result === 507 ? 'storage_full' : 'temporarily_unavailable';
          return Response.json({ code, error: code, message: code }, { status: result });
        }
        return new Response(null, { status: result });
      default:
        return Response.json({ sbs_enabled: false });
    }
  });
});
afterEach(() => {
  dispose?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function load(scene = 'room', scope = 'alice', portal = false) {
  dispose?.();
  vi.stubGlobal(
    'location',
    new URL('https://fixture.test/conversation.html?scene_id=' + scene + '&history_scope=' + scope),
  );
  const state = new ChatState();
  const runtime = createChatRuntime(
    state,
    portal ? { connection: { api: location.origin, token: '', portalFetch: fetch } } : {},
  );
  dispose = () => runtime.dispose();
  await runtime.start();
  await vi.advanceTimersByTimeAsync(20);
  return {
    state,
    runtime,
    async send() {
      state.draft = original;
      await runtime.send(state.draft);
      await vi.advanceTimersByTimeAsync(20);
    },
  };
}

it.each([
  ['timeout', false],
  [408, false],
  ['timeout', true],
  [504, true],
] as const)(
  'restores %s as exact editable text only after reload (Portal %s)',
  async (status, portal) => {
    result = status;
    const chat = await load('room', 'alice', portal);
    await chat.send();
    expect(posts).toBe(1);
    expect(chat.state.draft).toBe(original);
    const { state } = await load('room', 'alice', portal);
    expect(state.draft).toBe(original);
    expect(state.items.filter((item) => item.kind === 'message' && item.role === 'user')).toEqual(
      [],
    );
    expect(posts).toBe(1);
  },
);

it('isolates scenes and endpoints and persists edits until cleared', async () => {
  await (await load()).send();
  expect((await load('second')).state.draft).toBe('');
  expect((await load('room', 'bob')).state.draft).toBe('');
  (await load()).state.draft = 'edited';
  const { state } = await load();
  expect(state.draft).toBe('edited');
  state.draft = '';
  expect((await load()).state.draft).toBe('');
});
it('clears recovery when the user resubmits and receives 202', async () => {
  await (await load()).send();
  result = 202;
  await (await load()).send();
  expect((await load()).state.draft).toBe('');
  expect(posts).toBe(2);
});
it('clears untouched text on confirmed late history', async () => {
  const chat = await load();
  await chat.send();
  history = [
    { seq: 1, role: 'user', content: original.trim(), scene_id: 'room' },
    { seq: 2, role: 'being', content: 'answer', scene_id: 'room' },
  ];
  await chat.runtime.refreshHistory();
  expect(chat.state.draft).toBe('');
  expect((await load()).state.draft).toBe('');
});

it('preserves edits when late history confirms the original', async () => {
  const chat = await load();
  await chat.send();
  chat.state.draft = '下一条';
  history = [
    { seq: 1, role: 'user', content: original.trim(), scene_id: 'room' },
    { seq: 2, role: 'being', content: 'answer', scene_id: 'room' },
  ];
  await chat.runtime.refreshHistory();
  expect((await load()).state.draft).toBe('下一条');
});

it('retains the original without replacing a newer live draft', async () => {
  const chat = await load();
  const request = vi.fn(fetch);
  let expire!: () => void;
  vi.stubGlobal('fetch', (input: string, init: RequestInit) =>
    new URL(input).pathname === '/api/chat/stream'
      ? new Promise<Response>((_, reject) => {
          expire = () => reject(new DOMException('expired', 'TimeoutError'));
        })
      : request(input, init),
  );
  chat.state.draft = original;
  await chat.runtime.send(original);
  await vi.advanceTimersByTimeAsync(20);
  chat.state.draft = '继续输入';
  expire();
  await vi.advanceTimersByTimeAsync(20);
  expect(chat.state.draft).toBe('继续输入');
  expect((await load()).state.draft).toBe(original);
});

it('keeps the text editable when storage is blocked', async () => {
  const blocked = () => {
    throw new DOMException('blocked', 'SecurityError');
  };
  vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked });
  const chat = await load();
  await chat.send();
  expect(chat.state.draft).toBe(original);
});

it('does not turn a rejected non-timeout request into a timeout draft', async () => {
  result = 403;
  await (await load()).send();
  expect((await load()).state.draft).toBe('');
});

it.each(['timeout', 408] as const)(
  'recovers the original interrupted follow-up on %s',
  async (status) => {
    const chat = await load();
    result = 202;
    await chat.runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    result = status;
    chat.state.draft = original;
    await chat.runtime.send(original, null, { mode: 'interrupt' });
    await vi.advanceTimersByTimeAsync(20);
    expect(posts).toBe(2);
    expect((await load()).state.draft).toBe(original);
    expect(posts).toBe(2);
  },
);

it.each([507, 503])('preserves the draft after Portal HTTP %s without another POST', async (status) => {
  result = status;
  const chat = await load('room', 'alice', true);
  await chat.send();
  await vi.advanceTimersByTimeAsync(310_000);
  await chat.runtime.refreshHistory();
  expect(chat.state.draft).toBe(original);
  const restored = await load('room', 'alice', true);
  expect(restored.state.draft).toBe(original);
  expect(posts).toBe(1);
});

it('removes an untouched draft when the server saved only the question before losing the receipt', async () => {
  const chat = await load('room', 'alice', true);
  result = 503;
  await chat.send();
  history = [{ seq: 1, role: 'user', content: original.trim(), scene_id: 'room' }];
  await chat.runtime.refreshHistory();
  expect(chat.state.draft).toBe('');
  const restored = await load('room', 'alice', true);
  expect(restored.state.draft).toBe('');
  expect(restored.state.items.filter((item) => item.kind === 'message' && item.role === 'user')).toHaveLength(1);
  expect(posts).toBe(1);
});

const savedQuestion = { seq: 1, role: 'user', content: original.trim(), scene_id: 'room' };

it('keeps unconfirmed Portal 204 text through the five-minute deadline and reload', async () => {
  result = 204;
  const chat = await load('room', 'alice', true);
  await chat.send();
  await vi.advanceTimersByTimeAsync(299_000);
  expect(chat.state.items.some((i) => i.kind === 'run' && i.status === 'waiting')).toBe(true);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(chat.state.items.some((i) => i.kind === 'run' && i.status === 'timeout')).toBe(true);
  expect(chat.state.draft).toBe(original);
  expect((await load('room', 'alice', true)).state.draft).toBe(original);
  expect(posts).toBe(1);
});

it('checkpoints before a POST can finish, without redispatching after reload', async () => {
  const transport = fetch;
  let sent = 0;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (new URL(url).pathname !== '/api/chat/stream') return transport(url, init);
    sent++;
    return new Promise<Response>((_, reject) =>
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }),
    );
  });
  await (await load('room', 'alice', true)).send();
  expect((await load('room', 'alice', true)).state.draft).toBe(original);
  expect(sent).toBe(1);
});

it.each(['startup', 'refresh', 'retry'])('checks saved history at %s without a second POST', async (phase) => {
  result = 503;
  await (await load('room', 'alice', true)).send();
  if (phase === 'startup') history = [savedQuestion];
  const chat = await load('room', 'alice', true);
  history = [savedQuestion];
  if (phase === 'refresh') await chat.runtime.refreshHistory();
  if (phase === 'retry') {
    await chat.runtime.send(chat.state.draft);
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(chat.state.draft).toBe('');
  expect(chat.state.items.filter(i => i.kind === 'message' && i.role === 'user')).toHaveLength(1);
  expect(posts).toBe(1);
});

it('does not confirm a later same-text send against older history', async () => {
  history = [savedQuestion];
  result = 503;
  await (await load('room', 'alice', true)).send();
  expect((await load('room', 'alice', true)).state.draft).toBe(original);
  expect(posts).toBe(1);
});

it('keeps an edited draft even when the user changes it back to the original text', async () => {
  result = 503;
  const chat = await load('room', 'alice', true);
  await chat.send();
  chat.state.draft = 'another draft';
  chat.state.draft = original;
  history = [savedQuestion];
  expect((await load('room', 'alice', true)).state.draft).toBe(original);
});

it('does not retry an ambiguous non-Portal 503', async () => {
  result = 503;
  await (await load()).send();
  await vi.advanceTimersByTimeAsync(5000);
  expect(posts).toBe(1);
  expect((await load()).state.draft).toBe(original);
});
