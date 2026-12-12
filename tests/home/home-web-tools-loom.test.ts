import { expect, it, vi } from 'vitest';
import { parseConnection } from '../../desktop/main/chat/connection';
import { HomeClient } from '../../desktop/main/home/client';
import { HomeWebTools } from '../../desktop/main/home/web-tools';

vi.hoisted(() => { vi.stubGlobal('PORTAL_DESKTOP_HOME_DEV', true); });

it('discovers and invokes scoped web tools without Home login', async () => {
  const clock = vi.spyOn(Date, 'now');
  clock.mockReturnValue(10_000);
  const search = { name: 'web_search', description: 'Search public sources', inputSchema: { type: 'object', required: ['query'] } };
  const read = { name: 'web_read', description: 'Read public URLs', inputSchema: { type: 'object', required: ['urls'] } };
  const result = { content: [{ type: 'text', text: 'Rust Book https://doc.rust-lang.org/book/' }] };
  const longRead = { results: [{ url: 'https://doc.rust-lang.org/book/', title: 'The Rust Book', text: 'a'.repeat(19_999) + '📚end' }] };
  const longResult = { content: [{ type: 'text', text: JSON.stringify(longRead) }] };
  const readError = { isError: true, content: [{ type: 'text', text: 'Home could not read that URL' }] };
  let connection: ReturnType<typeof parseConnection> | null = parseConnection('https://heart.example/canopy/?token=loom-fixture');
  let exchanges = 0;
  let discoveries = 0;
  let failure: 'disconnect' | 'expired' | 'unbound' | 'read' | undefined;
  let readResponse = result;
  const calls: Array<{ name: string; arguments: unknown; request_id: string }> = [];
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    const headers = new Headers(init?.headers);
    expect(target.origin).toBe('https://dev.beings.town');
    expect(target.search).toBe('');
    expect(headers.has('Origin') || headers.has('Cookie')).toBe(false);
    const route = target.pathname.replace('/being-home/v1/subagent/web-tools/', '');
    if (route === 'exchange') {
      expect(init?.method).toBe('POST');
      expect(headers.get('Authorization')).toBe(`Bearer ${connection!.token}`);
      expect(JSON.parse(String(init?.body))).toEqual({ heart_origin: 'https://heart.example', being_id: connection!.being });
      if (failure === 'unbound') return Response.json({ error: 'access_denied' }, { status: 403 });
      return Response.json({ token: `web-token-${++exchanges}`, expires_in: 600 });
    }
    expect(headers.get('Authorization')).toBe(`Bearer web-token-${exchanges}`);
    if (route === 'catalog') {
      expect(init?.method ?? 'GET').toBe('GET');
      discoveries++;
      return Response.json([search, read, { ...read, name: 'unrelated' }]);
    }
    expect(route).toBe('call');
    expect(init?.method).toBe('POST');
    calls.push(JSON.parse(String(init?.body)));
    if (failure === 'disconnect') throw new Error('Lost after sending');
    if (failure === 'expired') return Response.json({ error: 'expired' }, { status: 401 });
    return Response.json(failure === 'read' ? readError : readResponse);
  });
  const storage = { isEncryptionAvailable: () => false, encryptString: Buffer.from, decryptString: String };
  const client = new HomeClient('', storage, async () => {}, fetcher);
  const web = new HomeWebTools('', client, () => connection);
  const execute = (command: object) => web.execute(JSON.stringify({ sessionId: 'sub_fixture', ...command }), new AbortController().signal).then(JSON.parse);
  const catalog = () => execute({ type: 'catalog' });
  const searchArgs = { query: 'Rust official docs', limit: 2 };
  const readArgs = { urls: ['https://doc.rust-lang.org/book/'] };
  try {
    const [first, second] = await Promise.all([catalog(), catalog()]);
    expect(first).toEqual({ scope: expect.any(String), tools: [search, read, expect.objectContaining({ name: 'web_read_page' })] });
    expect(first).toEqual(second);
    expect(exchanges).toBe(1);
    const authenticating = vi.spyOn(client, 'authenticating', 'get').mockReturnValue(true);
    expect(await catalog()).toEqual(first);
    authenticating.mockRestore();
    expect(exchanges).toBe(1);
    expect(discoveries).toBe(1);
    clock.mockReturnValue(40_000);
    expect(await catalog()).toEqual(first);
    expect(exchanges).toBe(1);
    expect(discoveries).toBe(2);

    const call = (name: string, args: object) => execute({ type: 'call', scope: first.scope, name, arguments: args });
    expect(await call(search.name, searchArgs)).toEqual(result);
    clock.mockReturnValue(610_000);
    expect(await call(read.name, readArgs)).toEqual(result);
    expect(exchanges).toBe(2);
    expect(calls).toEqual([[search.name, searchArgs], [read.name, readArgs]].map(([name, arguments_]) => ({
      name, arguments: arguments_, request_id: expect.stringMatching(/^[\da-f-]{36}$/),
    })));
    expect(calls[0].request_id).not.toBe(calls[1].request_id);
    await expect(call('unrelated', {})).rejects.toThrow('无效');
    expect(calls).toHaveLength(2);

    failure = 'read';
    expect(await call(read.name, readArgs)).toEqual(readError);
    failure = 'disconnect';
    await expect(call(search.name, searchArgs)).rejects.toThrow('network');
    expect(calls).toHaveLength(4);
    failure = 'expired';
    await expect(call(search.name, searchArgs)).rejects.toThrow('网页搜索和读取需要登录 Being Home');
    expect(calls).toHaveLength(5);
    failure = undefined;
    expect(await catalog()).toEqual(first);
    expect(exchanges).toBe(3);

    readResponse = longResult;
    const research = { type: 'call', scope: first.scope, researchId: 'research', arguments: readArgs };
    const firstPage = JSON.parse((await execute({ ...research, name: read.name })).content[0].text);
    expect(firstPage).toMatchObject({ url: readArgs.urls[0], title: 'The Rust Book', page: 1, next_cursor: expect.any(String) });
    const readPage = { ...research, sessionId: 'sub_followup', name: 'web_read_page', arguments: { cursor: firstPage.next_cursor } };
    const nextPage = JSON.parse((await execute(readPage)).content[0].text);
    expect(firstPage.text).toBe('a'.repeat(19_999));
    expect(nextPage).toMatchObject({ text: '📚end', page: 2, next_cursor: null, truncated: false });
    await expect(execute({ ...readPage, researchId: 'different' })).rejects.toThrow('当前会话没有');

    connection = parseConnection('https://heart.example/canopy/?token=loom-rotated');
    await expect(call(search.name, searchArgs)).rejects.toThrow('会话已失效');
    expect(calls).toHaveLength(6);
    const rotated = await catalog();
    expect(rotated.scope).not.toBe(first.scope);
    expect(exchanges).toBe(4);
    await expect(execute({ ...readPage, scope: rotated.scope })).rejects.toThrow('当前会话没有');
    connection = parseConnection('https://heart.example/unbound/?token=loom-other');
    failure = 'unbound';
    expect(await catalog()).toEqual({ scope: '', tools: [], loginRequired: true,
      diagnostic: expect.stringContaining('/v1/subagent/web-tools/exchange · HTTP 403 · access_denied') });
    expect(calls).toHaveLength(6);
    connection = null;
    expect(await catalog()).toEqual({ scope: '', tools: [] });
  } finally {
    web.close();
    clock.mockRestore();
  }
});

it('shows every source in a long batch and opens an individual cached original', async () => {
  const { WebReadHistory } = await import('../../desktop/main/home/web-read-history');
  const history = new WebReadHistory();
  const results = ['a', 'b', 'c'].map(key => ({ url: 'https://example.org/' + key, title: key,
    publishedDate: '2026-11-24', text: key.repeat(27_000) }));
  const statuses = [{ url: 'https://example.org/d', status: 'error' }];
  const unpack = (value: any) => JSON.parse(value.content[0].text);
  const overview = unpack(history.record('task', { content: [{ type: 'text', text: JSON.stringify({ results, statuses }) }] }));
  expect(overview.statuses).toEqual(statuses);
  expect(overview.results.map((r: any) => r.title)).toEqual(['a', 'b', 'c']);
  expect(overview.results[1].text).toBe('b'.repeat(2400));
  expect(unpack(history.page('task'))).toEqual(overview);
  const cursor = overview.results[1].source_cursor;
  const middle = unpack(history.page('task', cursor));
  expect(middle.text).toBe('b'.repeat(20_000));
  expect(unpack(history.page('task', middle.next_cursor))).toMatchObject({ text: 'b'.repeat(7000), next_cursor: null });
  expect(() => history.page('other', cursor)).toThrow('当前会话没有');
});


it('uses spare batch capacity for a long source without losing its final evidence', async () => {
  const { WebReadHistory } = await import('../../desktop/main/home/web-read-history');
  const history = new WebReadHistory();
  const long = 'x'.repeat(400_000) + 'end of source';
  const results = [long, 'short'].map((text, i) => ({ url: 'https://example.org/' + i, text }));
  const unpack = (value: any) => JSON.parse(value.content[0].text);
  const overview = unpack(history.record('task', { content: [{ type: 'text', text: JSON.stringify({ results }) }] }));
  expect(overview.truncated).toBe(false);
  let cursor = overview.results[0].source_cursor;
  let collected = '';
  while (cursor) {
    const page = unpack(history.page('task', cursor));
    collected += page.text;
    cursor = page.next_cursor;
  }
  expect(collected).toBe(long);
  expect(overview.results[1].text).toBe('short');
});
