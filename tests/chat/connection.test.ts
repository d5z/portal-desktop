import { llmCatalogPath } from '../../desktop/shared/llm';
import { describe, expect, it, vi } from 'vitest';
import { chatFailureHeader, chatNetworkCodeHeader, chatResponseFailure } from '../../desktop/shared/chat/network';
import { createLocalRequestHandler } from '../../desktop/main/app/protocol';
import { parseConnection, redact } from '../../desktop/main/chat/connection';
import { upstreamRequest, ChatProxy } from '../../desktop/main/chat/proxy';

vi.mock('electron', () => ({ protocol: {}, session: {} }));

const connection = parseConnection('https://echo.example/alice/?token=fixture-token&relay_secret=relay-key');
describe('connection and credential boundary', () => {
  it('forwards a bounded history epoch only for history requests', () => {
    const epoch = 'x'.repeat(256);
    const forwarded = (route: string, value: string) =>
      new URL(upstreamRequest(new Request(`beings://chat/api/${route}?history_epoch=${value}`), connection).url).searchParams.get('history_epoch');
    expect(forwarded('history', epoch)).toBe(epoch);
    expect(forwarded('history', epoch + 'x')).toBeNull();
    expect(forwarded('status', epoch)).toBeNull();
  });
  it('keeps the catalog route as one query parameter through the proxy', () => {
    const route = 'local / 中文&route=second';
    const request = new Request('beings://chat' + llmCatalogPath(route));
    const url = new URL(upstreamRequest(request, connection).url);
    expect(url.pathname).toBe('/alice/api/llm/models');
    expect(url.searchParams.getAll('route')).toEqual([route]);
  });
  it('normalizes endpoint without exposing credentials', () => {
    expect(connection.endpoint).toBe('https://echo.example/alice');
    expect(connection.link).toBe('https://echo.example/alice/?token=fixture-token');
    expect(connection.relaySecret).toBe('relay-key');
  });
  it.each(['file:///etc/passwd', 'https://user:pass@echo.example/alice/?token=t', 'https://echo.example/?token=t', 'https://echo.example/alice/extra/?token=t', 'http://echo.example/alice/?token=t', 'https://echo.example/alice/', 'https://echo.example/alice/?token=a%26b'])(
    'rejects unsupported links: %s', value => expect(() => parseConnection(value)).toThrow());
  it('allows explicit local mock server', () => expect(parseConnection('http://127.0.0.1:9876/alice/?token=test').endpoint).toBe('http://127.0.0.1:9876/alice'));
  it('redacts credentials and terminal control colors', () => {
    expect(redact('\x1b[31mhttps://host/a?token=abc secret=xyz fixture-token\x1b[0m', ['fixture-token'])).toBe('https://host/a?token=[redacted] secret=[redacted] [redacted]');
  });
  it('restricts proxy paths, methods and renderer-supplied headers', () => {
    const req = new Request('beings://chat/api/llm/config?token=attacker&redirect=https://evil', { headers: { 'X-Relay-Secret': 'evil', Cookie: 'secret', Authorization: 'evil' } });
    const upstream = upstreamRequest(req, connection);
    expect(upstream.url).toBe('https://echo.example/alice/api/llm/config?token=fixture-token');
    expect(upstream.headers.get('X-Relay-Secret')).toBe('relay-key');
    expect(upstream.headers.has('cookie')).toBe(false);
    expect(upstream.headers.has('authorization')).toBe(false);
    for (const path of ['beings://chat/api/exec', 'beings://desktop/api/status', 'https://chat/api/status']) expect(() => upstreamRequest(new Request(path), connection)).toThrow();
    expect(() => upstreamRequest(new Request('beings://chat/api/history', { method: 'POST' }), connection)).toThrow();
    for (const [route, method] of [['start', 'POST'], ['poll', 'GET'], ['', 'DELETE']]) {
      expect(() => upstreamRequest(new Request('beings://chat/api/llm/oauth' + (route ? '/' + route : ''), { method }), connection)).toThrow();
    }
  });
  it('allows model catalog and key endpoints while isolating route queries and credentials', () => {
    const request = new Request('beings://chat/api/llm/models?route=openai-responses&token=evil&base_url=https://evil');
    const upstream = upstreamRequest(request, connection);
    expect(upstream.url).toBe('https://echo.example/alice/api/llm/models?route=openai-responses&token=fixture-token');
    expect(upstream.headers.get('X-Relay-Secret')).toBe('relay-key');
    expect(upstreamRequest(new Request('beings://chat/api/llm/routes'), connection).url).toContain('/api/llm/routes?token=');
    expect(upstreamRequest(new Request('beings://chat/api/llm/keys', { method: 'POST' }), connection).url).toContain('/api/llm/keys?token=');
    for (const [path, method] of [['routes', 'POST'], ['models', 'PATCH'], ['keys', 'GET']])
      expect(() => upstreamRequest(new Request('beings://chat/api/llm/' + path, { method }), connection)).toThrow();
  });
  it('forwards request bodies and preserves streamed chunks without buffering', async () => {
    let push!: ReadableStreamDefaultController<Uint8Array>;
    let captured: RequestInit | undefined;
    const scene = { scene_id: 'desktop-fixture', scene_meta: { client: 'portal-desktop/0.1.2', scene_label: '桌面·PC' } };
    const proxy = new ChatProxy(() => connection, async (_url, options) => {
      captured = options;
      return new Response(new ReadableStream({ start(controller) { push = controller; } }), { headers: { 'Content-Type': 'text/event-stream', 'Set-Cookie': 'private=1' } });
    }, scene);
    const body = { message: '你好\n这是一条普通消息。', session_id: 'session-fixture', attachments: [{ data: 'YWJj', media_type: 'text/plain' }] };
    const response = await proxy.handle(new Request('beings://chat/api/chat/stream', { method: 'POST', body: JSON.stringify({ ...body, scene_id: 'stale-room', scene_meta: { client: 'stale-client' } }) }));
    expect(await new Request('https://fixture.test', captured).json()).toEqual({ ...body, ...scene });
    expect(captured!.redirect).toBe('error');
    expect(response.headers.has('set-cookie')).toBe(false);
    const reader = response.body!.getReader();
    const meta = 'event: meta\ndata: {"scene_id":"desktop-fixture","trace_id":"trace-fixture"}\n\n';
    push.enqueue(new TextEncoder().encode(meta));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(meta);
    push.enqueue(new TextEncoder().encode('event: done\ndata: {}\n\n')); push.close();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: done');
    expect((await reader.read()).done).toBe(true);
  });
  it('bypasses upstream caching when refreshing SBS configuration', async () => {
    let enabled = false;
    const proxy = new ChatProxy(() => connection, async (_url, options) => {
      expect(options?.cache).toBe('no-store');
      return Response.json({ sbs_enabled: enabled });
    });
    const read = async () => (await proxy.handle(new Request('beings://chat/api/llm/config'))).json();
    expect(await read()).toEqual({ sbs_enabled: false });
    enabled = true;
    expect(await read()).toEqual({ sbs_enabled: true });
  });
  it('cancels upstream requests when switching connections', async () => {
    let signal: AbortSignal | undefined;
    const proxy = new ChatProxy(() => connection, async (_url, options) => {
      signal = options?.signal as AbortSignal;
      return new Response(new ReadableStream({ start() {} }));
    });
    const response = await proxy.handle(new Request('beings://chat/api/stream/active'));
    proxy.abortAll(); expect(signal!.aborted).toBe(true);
    await response.body!.cancel();
  });
  it('does not leak credential-bearing upstream errors', async () => {
    const proxy = new ChatProxy(() => connection, async () => { throw new Error(connection.link); });
    const response = await proxy.handle(new Request('beings://chat/api/status'));
    expect(response.status).toBe(502); expect(await response.text()).not.toContain(connection.token);
  });
  it('keeps upstream model failures byte-for-byte and rejects invalid mutation input at the proxy boundary', async () => {
    const calls: string[] = [];
    const proxy = new ChatProxy(() => connection, async (_url, init) => {
      calls.push(new TextDecoder().decode(init?.body as ArrayBuffer));
      return new Response('raw upstream failure', { status: 429, headers: { 'Content-Type': 'text/plain' } });
    });
    const patch = JSON.stringify({ thinking: 'high' });
    const response = await proxy.handle(new Request('beings://chat/api/llm/config', { method: 'PATCH', body: patch }));
    expect(response.status).toBe(429);
    expect(response.headers.get('content-type')).toBe('text/plain');
    expect(await response.text()).toBe('raw upstream failure');
    expect(calls).toEqual([patch]);
    for (const body of ['{', 'null', JSON.stringify({workspace:'/private'}), JSON.stringify({model:{invalid:true}})]) {
      expect((await proxy.handle(new Request('beings://chat/api/llm/config', { method:'PATCH',body }))).status).toBe(400);
    }
    expect(calls).toHaveLength(1);
  });

});

describe('Being request diagnostics', () => {
  const request = () => new Request('beings://chat/api/stream/active?after=123');
  it.each(['timeout', 'cancel'] as const)('separates header %s from network failure even when Electron throws AbortError', async mode => {
    vi.useFakeTimers();
    try {
      const log = vi.fn();
      const proxy = new ChatProxy(() => connection, async (_, init) => new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }), undefined, undefined, false, log);
      const pending = proxy.handle(request());
      if (mode === 'cancel') proxy.abortAll();
      else await vi.advanceTimersByTimeAsync(30_000);
      const response = await pending;
      expect(response.headers.has(chatNetworkCodeHeader)).toBe(false);
      if (mode === 'cancel') {
        expect(chatResponseFailure(response, true)).toBe('cancelled');
        expect(log).not.toHaveBeenCalled();
      } else {
        expect(response.status).toBe(504);
        expect(chatResponseFailure(response, true)).toBe('timeout');
        expect(log).toHaveBeenCalledExactlyOnceWith({
          source: 'client', stage: 'headers', path: '/api/stream/active', method: 'GET',
          status: 504, durationMs: 30_000, failure: 'timeout', code: 'TimeoutError',
        });
      }
    } finally { vi.useRealTimers(); }
  });

  it('reports an interrupted fetch as a network failure when the client did not abort', async () => {
    const proxy = new ChatProxy(() => connection, async () => {
      throw new DOMException('interrupted', 'AbortError');
    });
    const response = await proxy.handle(request());
    expect(response.status).toBe(502);
    expect(chatResponseFailure(response, true)).toBe('network');
    expect(response.headers.has(chatNetworkCodeHeader)).toBe(false);
  });

  it.each([
    'ERR_TUNNEL_CONNECTION_FAILED',
    'ERR_PROXY_CONNECTION_FAILED',
    'ERR_NAME_NOT_RESOLVED',
    'ERR_INTERNET_DISCONNECTED',
    'ERR_CONNECTION_REFUSED',
    'ERR_CONNECTION_RESET',
  ])('exposes only the local network code %s to the desktop shell', async code => {
    const log = vi.fn();
    const proxy = new ChatProxy(() => connection, async () => {
      throw new Error(`net::${code} ${connection.link} ${connection.relaySecret}`);
    }, undefined, undefined, false, log);
    const response = await createLocalRequestHandler('', proxy)(request());
    expect(response.status).toBe(502);
    expect(chatResponseFailure(response, true)).toBe('network');
    expect(chatResponseFailure(response, false)).toBe('http');
    expect(response.headers.get(chatNetworkCodeHeader)).toBe(code);
    expect(response.headers.get('Access-Control-Expose-Headers')?.split(', ')).toEqual(
      expect.arrayContaining([chatFailureHeader, chatNetworkCodeHeader]),
    );
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ failure: 'network', code, source: 'client' }));
    expect(JSON.stringify([log.mock.calls, [...response.headers], await response.text()]))
      .not.toMatch(/fixture-token|relay-key|echo\.example|after=123|net::/);
  });

  it('keeps Chromium timeout codes in diagnostics only', async () => {
    const log = vi.fn();
    const proxy = new ChatProxy(() => connection, async () => {
      throw new Error('net::ERR_CONNECTION_TIMED_OUT ' + connection.link);
    }, undefined, undefined, false, log);
    const response = await proxy.handle(request());
    expect(response.status).toBe(504);
    expect(chatResponseFailure(response, true)).toBe('timeout');
    expect(response.headers.has(chatNetworkCodeHeader)).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ failure: 'timeout', code: 'ERR_CONNECTION_TIMED_OUT' }));
  });

  it.each([[401, 'credentials'], [403, 'forbidden'], [408, 'timeout'], [504, 'timeout'], [502, 'http']] as const)(
    'preserves upstream HTTP %i and strips forged local failure headers', async (status, failure) => {
      const log = vi.fn();
      const body = '   raw-private-body\n';
      const proxy = new ChatProxy(() => connection, async () => new Response(body, {
        status, headers: {
          'Content-Type': 'text/plain',
          [chatFailureHeader]: 'network',
          [chatNetworkCodeHeader]: 'ERR_TUNNEL_CONNECTION_FAILED',
        },
      }), undefined, undefined, false, log);
      const response = await proxy.handle(request());
      expect(response.status).toBe(status);
      expect(response.headers.get('Content-Type')).toBe('text/plain');
      expect(response.headers.has(chatFailureHeader)).toBe(false);
      expect(response.headers.has(chatNetworkCodeHeader)).toBe(false);
      expect(await response.text()).toBe(body);
      expect(chatResponseFailure(response, true)).toBe(failure);
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ status, failure, source:'upstream' }));
      expect(JSON.stringify(log.mock.calls)).not.toContain('raw-private-body');
    },
  );
});
