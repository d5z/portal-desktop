import { expect, it, vi } from 'vitest';
import type { SaveSettings, Snapshot } from '../../desktop/shared/types';
import { SubagentModelNetwork } from '../../desktop/main/subagent/network';
import { probeSubagentModel } from '../../desktop/main/subagent/probe';
import { homeConnection } from '../../desktop/main/chat/connection';

const endpoint = 'beings://desktop/llm/alice/v1/chat/completions';
const model = { provider: 'portal-custom', model: 'glm5.3flash', thinking: 'medium', api: 'openai-completions', base_url: 'https://101.132.86.87/llm/alice/v1', api_key: 'private-token' };
const sse = 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const input: SaveSettings = { workspace: '/workspace', portalBinary: '/portal', portalName: 'desktop', autoStart: false, allowExec: true, kitsEnabled: true, subagentInherit: true };
const snapshot: Snapshot = { settings: { ...input, endpoint: 'https://example.org/alice', being: 'alice', hasToken: true }, portal: { phase: 'connected', message: '已连接', logs: [] } };

it('expires a model edit when another Home binding takes over the same Heart', async () => {
  const bind = (owner: string) => homeConnection({
    endpoint: 'https://echo.beings.town/alice', heart_being_id: 'alice',
    auth_mode: 'relay_header', credential: owner + '-fixture',
  }, owner)!;
  let active = bind('first');
  const upstream = vi.fn<typeof fetch>();
  const network = new SubagentModelNetwork(() => 'beings://desktop/', String, upstream, () => active);
  const applied = vi.fn();
  network.save = async (_, request) => {
    await probeSubagentModel({ ...model, self_hosted: true, api_key: active.relaySecret }, request);
    applied();
    return snapshot;
  };
  const prepare = () => {
    const pending = network.prepare(input, active);
    return new Request(pending.url, {
      method: 'POST', body: pending.body, headers: { 'X-Subagent-Access': pending.key },
    });
  };
  const first = prepare();
  active = bind('second');
  expect((await network.handle(first)).status).toBe(409);
  expect(upstream).not.toHaveBeenCalled();
  upstream.mockImplementationOnce(async () => {
    active = bind('third');
    return new Response(sse);
  });
  expect((await network.handle(prepare())).ok).toBe(false);
  expect(upstream).toHaveBeenCalledOnce();
  expect(applied).not.toHaveBeenCalled();
});
function fixture(shell = 'beings://desktop/') {
  const report = vi.fn(() => '安全错误信息');
  const upstream = vi.fn<typeof fetch>().mockImplementation(async () => new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } }));
  const network = new SubagentModelNetwork(() => shell, report, upstream);
  const save = vi.fn(async (_input: SaveSettings, request: typeof fetch) => { await probeSubagentModel({ ...model, self_hosted: true }, request); return snapshot; });
  network.save = save;
  const prepared = network.prepare(input, snapshot.settings);
  const request = (options: RequestInit = {}, url = endpoint) => new Request(url, {
    method: 'POST', body: prepared.body, ...options,
    headers: { 'Content-Type': 'application/json', Origin: new URL(shell).protocol + '//' + new URL(shell).host, 'X-Subagent-Access': prepared.key, ...options.headers },
  });
  return { network, report, upstream, save, request, prepared };
}

it.each(['beings://desktop/', 'http://localhost:5173/'])('relays the actual model body and response from %s', async shell => {
  const { network, upstream, save, request, prepared } = fixture(shell);
  expect(prepared.url).toBe(endpoint);
  const body = JSON.parse(prepared.body);
  expect(body).toMatchObject({ model: 'glm5.3flash', stream: true, reasoning_effort: 'high' });
  expect(body).not.toHaveProperty('tools');
  expect(body).not.toHaveProperty('tool_choice');
  expect(prepared.body).not.toMatch(/workspace|allowExec|portalBinary|private-token/);
  const response = await network.handle(request({ headers: { 'X-Env': 'cn' } }));
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(sse);
  expect(save).toHaveBeenCalledExactlyOnceWith(input, expect.any(Function), snapshot.settings.endpoint);
  expect(upstream).toHaveBeenCalledExactlyOnceWith(model.base_url + '/chat/completions', expect.objectContaining({ body: prepared.body, headers: expect.objectContaining({ authorization: 'Bearer private-token', 'X-Env': 'pre' }) }));
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(shell.slice(0, -1));
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('X-Upstream-URL')).toBe(model.base_url + '/chat/completions');
  expect(response.headers.get('Access-Control-Expose-Headers')).toBe('X-Upstream-URL');
  expect((await network.handle(request())).status).toBe(409);
  expect(network.result(prepared.key)).toEqual(snapshot);
  expect(() => network.result(prepared.key)).toThrow('尚未成功');
});

it.each([
  [200, 'application/json', '{"error":{"message":"quota exceeded"}}'],
  [200, 'text/event-stream', 'data: {"error":{"message":"quota exceeded"}}\n\n'],
  [500, 'text/html', '<html><body>500 Internal Server Error — openresty</body></html>'],
  [401, 'application/json', '{"error":{"message":"Invalid Loom token","code":"LOOM_AUTH_REQUIRED"}}'],
  [429, 'application/json', '{"error":{"code":"rate_limit"}}'],
] as const)('preserves upstream %s error bytes and content type', async (status, contentType, body) => {
  const { network, report, upstream, request, prepared } = fixture();
  upstream.mockResolvedValueOnce(new Response(body, { status, headers: { 'Content-Type': contentType } }));
  const response = await network.handle(request());
  expect(response.status).toBe(status);
  expect(response.headers.get('Content-Type')).toBe(contentType);
  expect(response.headers.get('X-Upstream-URL')).toBe(model.base_url + '/chat/completions');
  expect(decodeURIComponent(response.headers.get('X-Subagent-Error')!)).toContain(`HTTP ${status}`);
  expect(await response.text()).toBe(body);
  expect(report).not.toHaveBeenCalled();
  expect(() => network.result(prepared.key)).toThrow('尚未成功');
});

it('rejects an incomplete response instead of publishing an applied snapshot', async () => {
  const { network, upstream, request, prepared } = fixture();
  upstream.mockResolvedValueOnce(new Response('data: {"choices":[]}\n\n'));
  const response = await network.handle(request());
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('data: {"choices":[]}\n\n');
  expect(decodeURIComponent(response.headers.get('X-Subagent-Error')!)).toContain('未收到完整流式生成结果');
  expect(() => network.result(prepared.key)).toThrow('尚未成功');
});

it('reports transaction errors as 502 without returning their original message', async () => {
  const { network, report, save, request } = fixture();
  const error = new Error('secret-token');
  save.mockRejectedValue(error);
  const response = await network.handle(request());
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: '安全错误信息' });
  expect(report).toHaveBeenCalledWith(error);
});

it('rejects absent or invalid access keys and foreign origins before saving', async () => {
  const { network, save, request } = fixture();
  const missing = request();
  missing.headers.delete('X-Subagent-Access');
  for (const candidate of [missing, request({ headers: { 'X-Subagent-Access': 'wrong' } }), request({ headers: { Origin: 'https://foreign.example' } })]) {
    expect((await network.handle(candidate)).status).toBe(403);
  }
  expect(save).not.toHaveBeenCalled();
});

it('rejects other routes, methods and changed model bodies before saving', async () => {
  const { network, save, request } = fixture();
  expect((await network.handle(request({ method: 'GET', body: undefined }))).status).toBe(405);
  for (const url of ['beings://desktop/api/other', 'beings://foreign/v1/chat/completions', 'https://desktop/v1/chat/completions']) {
    expect((await network.handle(request({}, url))).status).toBe(404);
  }
  expect((await network.handle(request({}, 'beings://desktop/llm/bob/v1/chat/completions'))).status).toBe(400);
  expect((await network.handle(request({ body: '{"model":"different"}' }))).status).toBe(400);
  expect(save).not.toHaveBeenCalled();
});

it('allows trusted CORS preflight without an access key or ready handler', async () => {
  const { network, save, request } = fixture('http://localhost:5173/');
  network.save = undefined;
  const preflight = request({ method: 'OPTIONS', body: undefined });
  preflight.headers.delete('X-Subagent-Access');
  const response = await network.handle(preflight);
  expect(response.status).toBe(204);
  expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST');
  expect(response.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type, X-Subagent-Access');
  expect(save).not.toHaveBeenCalled();
});

it('rejects malformed bodies and returns 503 until the transaction is bound', async () => {
  const { network, save, request } = fixture();
  expect((await network.handle(request({ body: '{broken' }))).status).toBe(400);
  expect(save).not.toHaveBeenCalled();
  network.save = undefined;
  expect((await network.handle(request())).status).toBe(503);
});

it.each([
  [401, 'text/plain', 'Invalid credential private-token'],
  [200, 'application/json', '{"error":{"message":"quota exceeded private-token"}}'],
  [200, 'text/event-stream', 'data: {"error":{"message":"quota exceeded private-token"}}\n\n'],
  [200, 'text/event-stream', sse.replace('OK', 'OK private-token')],
] as const)('masks the exact upstream credential if echoed in %s %s', async (status, type, body) => {
  const { network, upstream, request, prepared } = fixture();
  upstream.mockResolvedValueOnce(new Response(body, { status, headers: { 'Content-Type': type } }));
  const response = await network.handle(request());
  expect(response.status).toBe(status);
  expect(response.headers.get('Content-Type')).toBe(type);
  expect(decodeURIComponent(response.headers.get('X-Subagent-Error') || '')).not.toContain(model.api_key);
  expect(await response.text()).toBe(body.replace(model.api_key, '[redacted]'));
  if (body.includes('OK')) expect(network.result(prepared.key)).toEqual(snapshot);
  else expect(() => network.result(prepared.key)).toThrow();
});

it('limits catalog reads to the active Loom connection and the gateway models path', async () => {
  const { being, endpoint } = snapshot.settings;
  const connection = { being, endpoint, token: 'private-token', relaySecret: 'relay', link: '' };
  const upstream = vi.fn<typeof fetch>();
  const active = vi.fn(() => connection);
  const network = new SubagentModelNetwork(() => 'beings://desktop/', String, upstream, active);
  const path = 'beings://desktop/llm/alice/v1/models';
  const request = (url = path, method = 'GET', owner = endpoint, origin = 'beings://desktop') =>
    new Request(url, { method, headers: { Origin: origin, 'X-Portal-Being-Endpoint': owner } });
  const preflight = await network.handle(request(path, 'OPTIONS'));
  expect(preflight.headers.get('Access-Control-Allow-Methods')).toBe('GET');
  expect(preflight.headers.get('Access-Control-Allow-Headers')).toBe('X-Portal-Being-Endpoint');
  expect((await network.handle(request(path, 'POST'))).status).toBe(405);
  expect((await network.handle(request(path, 'GET', endpoint, 'beings://chat'))).status).toBe(403);
  expect((await network.handle(request(path, 'GET', 'https://another.test/alice'))).status).toBe(409);
  expect((await network.handle(request(path.replace('alice', 'bob')))).status).toBe(409);
  expect((await network.handle(request(path + '?url=other'))).status).toBe(409);
  active.mockReturnValueOnce({ ...connection, token: '' });
  expect((await network.handle(request())).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();

  upstream.mockResolvedValueOnce(new Response('raw rejection private-token', {
    status: 429, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  }));
  const response = await network.handle(request());
  expect(upstream).toHaveBeenCalledExactlyOnceWith(model.base_url + '/models', {
    method: 'GET', headers: { authorization: 'Bearer private-token', 'X-Env': 'pre' },
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal: expect.any(AbortSignal),
  });
  expect(response.status).toBe(429);
  expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
  expect(await response.text()).toBe('raw rejection [redacted]');
  expect(network.useGatewayDefault()).toBe(true);
  upstream.mockResolvedValueOnce(Response.json({ object: 'list', data: [{ id: 'live' }] }));
  const recovered = await network.handle(request());
  expect(await recovered.json()).toEqual({ object: 'list', data: [{ id: 'live' }] });
  expect(network.useGatewayDefault()).toBe(false);

  upstream.mockImplementationOnce(async () => {
    active.mockReturnValue({ ...connection, token: 'changed' });
    return Response.json({ object: 'list', data: [{ id: 'stale' }] });
  });
  expect((await network.handle(request())).status).toBe(409);
});

it('times out a stalled settings catalog even with a renderer cancellation signal', async () => {
  const { being, endpoint } = snapshot.settings;
  const connection = { being, endpoint, token: 'private-token', relaySecret: 'relay', link: '' };
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  try {
    const upstream: typeof fetch = (_, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('timeout')));
    });
    const network = new SubagentModelNetwork(() => 'beings://desktop/', String, upstream, () => connection);
    const pending = network.handle(new Request('beings://desktop/llm/alice/v1/models', {
      headers: { 'X-Portal-Being-Endpoint': endpoint },
    }));
    expect(timeout).toHaveBeenCalledWith(5000);
    deadline.abort();
    expect((await pending).status).toBe(502);
    expect(network.useGatewayDefault()).toBe(true);
  } finally {
    timeout.mockRestore();
  }
});

it.each(['failed', 'empty'])('retries the Work catalog when the last read was %s and shares usable IDs for dispatch', async (state) => {
  const { being, endpoint } = snapshot.settings;
  const connection = { being, endpoint, token: 'private-token', relaySecret: 'relay', link: '' };
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(state === 'empty' ? Response.json({ object: 'list', data: [] }) : new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ object: 'list', data: [{ id: 'saved' }, { id: 'live' }] }));
  const active = vi.fn(() => connection);
  const network = new SubagentModelNetwork(() => 'beings://desktop/', String, upstream, active);
  expect(network.useGatewayDefault()).toBe(false);
  expect(await network.workModelIds()).toEqual(state === 'empty' ? [] : null);
  expect(network.useGatewayDefault()).toBe(true);
  active.mockReturnValueOnce({ ...connection, token: 'rotated' });
  expect(network.useGatewayDefault()).toBe(false);
  const reads = await Promise.all([network.workModelIds(), network.workModelIds()]);
  expect(reads).toEqual([['saved', 'live'], ['saved', 'live']]);
  expect(network.useGatewayDefault()).toBe(false);
  expect(await network.workModelIds()).toEqual(['saved', 'live']);
  expect(upstream).toHaveBeenCalledTimes(2);
});
