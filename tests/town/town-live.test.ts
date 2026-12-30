import { expect, it, vi } from 'vitest';
import { initializeLocale, locale } from '../../desktop/shared/i18n';
import { liveStatusText } from '../../desktop/shared/town/live-message';
import { TownLive } from '../../desktop/shared/town/live';
import type { TownRequestEvent } from '../../desktop/shared/town/client';

it('clears the previous display on re-pairing and publishes the new name only after identity confirmation', async () => {
  let expected = 't_First', display = '柳树';
  const fetcher = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(`event: hello\ndata: ${JSON.stringify({ town_id: expected, anonymous: false, token_kind: 'client' })}\n\n`));
  } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const live = new TownLive(() => 'fixture-token', () => expected, () => {}, fetcher as typeof fetch, 'https://beings.town', () => display);
  try {
    live.restart();
    expect(live.state.display).toBeUndefined();
    await vi.waitFor(() => expect(live.state.phase).toBe('connected'));
    expect(live.state.message).toContain('柳树');
    expected = 't_Second'; display = '河流';
    live.restart();
    expect(live.state.display).toBeUndefined();
    await vi.waitFor(() => expect(live.state.phase).toBe('connected'));
    expect(live.state).toMatchObject({ beingId: 't_Second', display: '河流' });
    expect(live.state.message).not.toContain('柳树');
    live.rejectAuth();
    expect(live.state.display).toBeUndefined();
  } finally { live.dispose(); }
});

it('prefers the live Town display name and removes a parenthesized Town ID fallback', async () => {
  const fetcher = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(
      'event: hello\ndata: {"town_id":"t_Willow","display_name":"实时柳树","token_kind":"client","anonymous":false}\n\n',
    ));
  } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const live = new TownLive(() => 'fixture-token', () => 't_Willow', () => {}, fetcher as typeof fetch,
    'https://beings.town', () => '旧名称 (t_Willow)');
  try {
    live.restart();
    await vi.waitFor(() => expect(live.state.phase).toBe('connected'));
    expect(live.state.display).toBe('实时柳树');
  } finally { live.dispose(); }
});

it('keeps the saved pairing name when hello only supplies an opaque display ID', async () => {
  const fetcher = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(
      'event: hello\ndata: {"town_id":"t_Willow","display":"t_Willow","token_kind":"client","anonymous":false}\n\n',
    ));
  } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const live = new TownLive(() => 'fixture-token', () => 't_Willow', () => {}, fetcher as typeof fetch,
    'https://beings.town', () => '柳树 (t_Willow)');
  try {
    live.restart();
    await vi.waitFor(() => expect(live.state.phase).toBe('connected'));
    expect(live.state.display).toBe('柳树');
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { live.dispose(); }
});

it('does not connect or request pairing when no Town credential is configured', () => {
  const fetcher = vi.fn();
  const live = new TownLive(() => '', () => '', () => {}, fetcher);
  try {
    live.restart();
    expect(live.state.phase).toBe('unpaired');
    expect(fetcher).not.toHaveBeenCalled();
  } finally { live.dispose(); }
});

it('suspends an active stream during restoration and only resumes when explicitly restarted', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(
      'event: hello\ndata: {"town_id":"t_Willow","display_name":"柳树","token_kind":"client","anonymous":false}\n\n',
    ));
  } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const live = new TownLive(() => 'fixture-token', () => 't_Willow', () => {}, fetcher);
  try {
    live.restart();
    await vi.waitFor(() => expect(live.state.phase).toBe('connected'));
    const generation = live.state.generation;
    live.restart('identity');
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(live.state).toMatchObject({
      generation: generation + 1, phase: 'restoring', sync: 0,
      beingId: undefined, display: undefined, issue: undefined,
    });
    expect(liveStatusText(live.state)).toBe('正在恢复 Town 连接…');
    live.restart();
    await vi.waitFor(() => expect(live.state.phase).toBe('connected'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { live.dispose(); }
});

it.each([
  [401, 'invalid bearer token', 'Town 凭据已失效或被撤销，请重新配对。'],
  [401, 'missing credentials', 'Town 未收到凭据，请重试。'],
  [401, 'identity conflict', 'Town 身份验证失败，请重试。'],
  [403, 'forbidden', '当前 Being 无权访问'],
] as const)('distinguishes SSE HTTP %s %s without disclosing response data', async (status, error, message) => {
  const fetcher = vi.fn(async () => Response.json({ error, hint: 'fixture-token' }, { status }));
  const live = new TownLive(() => 'fixture-token', () => 't_Willow', () => {}, fetcher);
  try {
    live.restart();
    await vi.waitFor(() => expect(live.state.phase).toBe('auth-error'));
    expect(liveStatusText(live.state)).toContain(message);
    expect(live.state.message).toContain(live.state.issue!.traceId);
    expect(JSON.stringify(live.state)).not.toContain('fixture-token');
    expect(fetcher).toHaveBeenCalledOnce();
  } finally { live.dispose(); }
});

it('logs failed SSE requests and exposes the same trace ID in connection status', async () => {
  const events: TownRequestEvent[] = [];
  const fetcher = vi.fn(async () => new Response('', { status: 401 }));
  const live = new TownLive(() => 'fixture-token', () => 't_Willow', () => {}, fetcher as typeof fetch,
    'https://beings.town', () => '', () => {}, event => events.push(event));
  try {
    live.restart();
    await vi.waitFor(() => expect(live.state.phase).toBe('auth-error'));
    await vi.waitFor(() => expect(events).toHaveLength(1));
    const traceId = String(events[0].traceId);
    expect(live.state.message).toContain(traceId);
    expect(events[0]).toMatchObject({ route: '/api/client/stream', status: 401, failure: 'http-401', error: 'HTTP 401' });
    const options = (fetcher.mock.calls as unknown as [string, RequestInit][])[0][1];
    expect((options.headers as Record<string, string>).traceparent).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
  } finally { live.dispose(); }
});

it('accepts documented SSE payloads, decodes split UTF-8 and deduplicates REST/SSE IDs per channel', async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const fetcher = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const publish = vi.fn();
  const notify = vi.fn();
  const live = new TownLive(() => 'private-client-token', () => 'willow', publish, fetcher as typeof fetch, undefined, undefined, notify);
  try {
    live.restart();
    await vi.waitFor(() => expect(stream).toBeDefined());
    live.remember({ kind: 'bonfire' }, { messages: [{ seq: 1 }] });
    const encode = (type: string, data: unknown) => `event: ${type}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
    const message = { seq: 2, being_id: 'river', display_name: '河流', content: '只供主进程读取', at: '2026-09-11', via: 'client:phone', reply_to: 1 };
    const bytes = new TextEncoder().encode(encode('hello', { being_id: 'willow', token_kind: 'client', anonymous: false }) +
      encode('bonfire', { ...message, seq: 1 }) + encode('bonfire', message) + encode('bonfire', message) +
      encode('dm', { id: 'letter-1', sender_being_id: 'river', sender_name: '河流', recipient: 'willow', content: '私信', via: 'being' }) +
      encode('fireside', { fireside_id: 10, seq: 2, speaker_name: '河流', content: '围炉', via: 'client:phone' }) +
      encode('fireside', { fireside_id: 11, seq: 2, speaker_name: '河流', content: '另一围炉', via: 'being' }));
    for (let i = 0; i < bytes.length; i += 7) stream.enqueue(bytes.slice(i, i + 7));
    await vi.waitFor(() => expect(live.state.versions).toEqual({ bonfire: 1, mail: 1, firesides: 2 }));
    expect(live.state.firesideVersions).toEqual({ '10': 1, '11': 1 });
    expect(notify.mock.calls.map(([target]) => target)).toEqual([
      { channel: 'bonfire' }, { channel: 'mail' },
      { channel: 'firesides', firesideId: '10' }, { channel: 'firesides', firesideId: '11' },
    ]);
    expect(live.state).toMatchObject({ phase: 'connected', beingId: 'willow' });
    const [url, options] = (fetcher.mock.calls as unknown[][])[0];
    expect(url).toBe('https://beings.town/api/client/stream?token=private-client-token');
    expect(options).toMatchObject({ credentials: 'omit', redirect: 'error', headers: { Accept: 'text/event-stream', traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/) } });
    expect(JSON.stringify(publish.mock.calls)).not.toMatch(/private-client-token|只供主进程读取|私信|phone/);
  } finally { live.dispose(); }
});

it('filters self-sent and other-recipient events without suppressing live counters', async () => {
  const encode = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  const notify = vi.fn();
  const events = encode('hello', { town_id: 't_Willow', being_id: 'willow', anonymous: false, token_kind: 'client' }) +
    encode('dm', { id: '1', sender_town_id: 't_Willow', recipient_town_id: 't_River' }) +
    encode('dm', { id: '2', sender_town_id: 't_River', recipient_town_id: 't_Other' }) +
    encode('bonfire', { seq: 1, town_id: 't_Willow' }) +
    encode('fireside', { seq: 1, fireside_id: 10, being_id: 'willow' }) +
    encode('dm', { id: '3', sender_town_id: 't_River', recipient_town_id: 't_Willow', content: 'private body' });
  const fetcher = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(events));
  } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const live = new TownLive(() => 'token', () => 'willow', () => {}, fetcher as typeof fetch, undefined, undefined, notify);
  try {
    live.restart();
    await vi.waitFor(() => expect(live.state.versions.mail).toBe(3));
    expect(notify.mock.calls).toEqual([[{ channel: 'mail' }]]);
  } finally { live.dispose(); }
});

it.each([
  [{ being_id: 'other', token_kind: 'client', anonymous: false }, '与配对 Being 不一致'],
  [{ being_id: 'willow', token_kind: 'being', anonymous: false }, '未确认 client 身份'],
  [{ town_id: null, anonymous: true }, 'Town 未收到凭据，请重试。'],
] as const)(
  'rejects an unexpected identity or a non-client authentication path: %j', async (hello, message) => {
    const body = `event: hello\ndata: ${JSON.stringify(hello)}\n\n`;
    const fetcher = vi.fn(async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    const live = new TownLive(() => 'private-client-token', () => 'willow', () => {}, fetcher as typeof fetch);
    try {
      live.restart();
      await vi.waitFor(() => expect(live.state.phase).toBe('auth-error'));
      expect(live.state.beingId).toBeUndefined();
      expect(live.state.message).toContain(message);
      expect(live.state.message).not.toContain('失效');
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { live.dispose(); }
  });

it.each([401, 503])('translates a retained HTTP %s notice without retrying or changing the trace', async (status) => {
  const previous = locale;
  const fetcher = vi.fn(async () => new Response('', { status }));
  const live = new TownLive(() => 'fixture-token', () => 't_Willow', () => {}, fetcher);
  try {
    initializeLocale('zh');
    live.restart();
    await vi.waitFor(() => expect(live.state.issue).toBeDefined());
    const saved = structuredClone(live.state);
    const traceId = saved.issue!.traceId!;
    expect(saved.message).toContain(traceId);
    initializeLocale('en');
    const translated = liveStatusText(saved);
    expect(translated).toContain(status === 401 ? 'Town authentication failed' : 'SSE request returned HTTP 503');
    expect(translated).toContain(traceId);
    expect(live.state.message).toBe(saved.message);
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    live.dispose();
    initializeLocale(previous);
  }
});
