import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { request } from 'node:http';
import { text } from 'node:stream/consumers';
import { expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { ClientCommandServer } from '../../desktop/main/portal/client-server';
import { parseConnection } from '../../desktop/main/chat/connection';
import { HomeClient } from '../../desktop/main/home/client';
import { HomeService } from '../../desktop/main/home/service';
import { HomeWebTools } from '../../desktop/main/home/web-tools';

const fixture = vi.hoisted(() => ({ socket: '', url: '' }));
const obsoleteDevice = '67adb99c-5c7b-4ec5-abd2-ed623eadd954';
vi.mock('ws', async importOriginal => {
  const actual = await importOriginal<typeof import('ws')>();
  return { ...actual, default: class extends actual.default {
    constructor(url: URL, options: import('ws').ClientOptions) {
      fixture.url = url.href;
      super(fixture.socket, options);
    }
  } };
});

it('discovers Home schemas and calls them over the authenticated native channel', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'home-web-tools-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const frames: Record<string, unknown>[] = [];
  let obsoleteRegistrations = 0;
  const registrations: Record<string, unknown>[] = [];
  const search = { name: 'web_search', description: 'Search', inputSchema: { type: 'object', required: ['query'] } };
  const read = { name: 'web_read', description: 'Read', inputSchema: { type: 'object', required: ['urls'] } };
  const searchResult = { content: [{ type: 'text', text: 'Rust documentation https://doc.rust-lang.org/' }] };
  const readResult = { content: [{ type: 'text', text: 'The Rust Book introduces systems programming with Rust.' }] };
  const readError = { isError: true, content: [{ type: 'text', text: 'upstream read failure' }] };
  let connection = parseConnection('https://heart.example/canopy/?token=fixture');
  let opened = 0;
  let failHandshake = false;
  let disconnectOnCall = false;
  const socketHeaders: object[] = [];
  server.on('connection', (socket, request) => {
    socketHeaders.push(request.headers);
    const scope = `channel-${++opened}`;
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      frames.push(frame);
      const send = (value: object) => socket.send(JSON.stringify(value));
      if (frame.type === 'hello') {
        const { protocol: _, incarnation_id: __, ...identity } = frame.hello;
        send({ type: 'welcome', context: { ...identity, channel_id: scope, ...(failHandshake ? { generation: 2 } : {}) } });
        send({ type: 'ping', nonce: 'fixture-nonce' });
      } else if (frame.type === 'catalog') {
        const page = frame.cursor ? { tools: [read] } : { tools: [search, { ...read, name: 'unrelated' }], nextCursor: 'page-2' };
        send({ type: 'native_result', request_id: frame.request_id, result: { result: 'catalog', page } });
      } else if (frame.type === 'call') {
        if (disconnectOnCall) { socket.terminate(); return; }
        const value = frame.call.call.name === 'web_search' ? searchResult
          : frame.call.call.arguments.urls[0] === 'https://doc.rust-lang.org/book/' ? readResult : readError;
        send({ type: 'native_result', request_id: frame.request_id, result: { result: 'tool_result', value } });
      }
    });
  });
  const store = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const target = new URL(String(url));
    const headers = new Headers(init?.headers);
    expect(target.origin).toBe('https://home.beings.town');
    expect(headers.has('Origin') || headers.has('Cookie')).toBe(false);
    if (target.pathname === '/native/oauth/revoke') return new Response(null, { status: 204 });
    expect(headers.get('Authorization')).toBe('Bearer home-token');
    if (target.pathname === '/v1/me') return Response.json({ user: { id: 'owner' }, being: { id: 'profile' } });
    if (target.pathname === '/v1/me/heart') return Response.json({ configured: true, heart_being_id: 'canopy', origin: 'https://heart.example' });
    if (target.pathname === '/v1/me/kit-hosts/registrations') {
      expect(init?.method).toBe('POST');
      const registration = JSON.parse(String(init?.body));
      if (registration.device_id === obsoleteDevice) {
        obsoleteRegistrations++;
        return Response.json({ error: 'kit_installation_plan_changed' }, { status: 409 });
      }
      registrations.push(registration);
      return Response.json({ target_id: 'native-fixture', generation: 1 });
    }
    throw new Error(`Unexpected Home route ${target.pathname}`);
  });
  const client = new HomeClient(directory, store, async () => {}, fetcher);
  const web = new HomeWebTools(directory, client, () => connection);
  const home = new HomeService(client, { open() {}, close() {} }, () => connection, () => {}, () => web.close());
  home.contextChanged();
  const key = path.join(directory, 'client.json');
  const commands = new ClientCommandServer(key, () => connection.endpoint, {'home-web':(request, signal) => web.execute(request.args, signal)});
  try {
    await once(server, 'listening');
    fixture.socket = `ws://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    await commands.start();
    const { port, token } = JSON.parse(await readFile(key, 'utf8'));
    // The OS can assign a loopback port that browser-style fetch blocks.
    const command = async (args: object) => {
      const req = request({ host: '127.0.0.1', port, path: '/command', method: 'POST',
        headers: { Authorization: `Bearer ${token}` } });
      const response = once(req, 'response');
      req.end(JSON.stringify({ endpoint: connection.endpoint, verb: 'home-web', args: JSON.stringify({ sessionId: 'sub_fixture', ...args }) }));
      const [message] = await response;
      return JSON.parse(await text(message));
    };
    const catalog = async () => JSON.parse((await command({ type: 'catalog' })).text);
    const call = (scope: string, name: string, args: object) => command({ type: 'call', name, scope, arguments: args });
    expect(await catalog()).toEqual({ scope: '', tools: [], loginRequired: true });
    expect(fetcher).not.toHaveBeenCalled();
    const tokens = { access: 'home-token', refresh: 'refresh-token', expires: Date.now() + 3600_000, subject: 'owner' };
    const deviceFile = path.join(directory, 'home-kit-device-id');
    await writeFile(deviceFile, obsoleteDevice);
    await writeFile(path.join(directory, 'home-session.json'), JSON.stringify({ credential: Buffer.from(JSON.stringify({ version: 1, tokens })).toString('base64') }));
    await client.load();

    const toolDefinitions = [search, read, expect.objectContaining({ name: 'web_read_page' })];
    expect(await catalog()).toEqual({ scope: 'channel-1', tools: toolDefinitions });
    expect(fixture.url).toBe('wss://home.beings.town/v1/me/kit-hosts/channel');
    expect(socketHeaders[0]).toMatchObject({ authorization: 'Bearer home-token' });
    expect(socketHeaders[0]).not.toHaveProperty('origin');
    expect(socketHeaders[0]).not.toHaveProperty('cookie');
    expect(registrations[0]).toMatchObject({ request_id: expect.any(String), device_id: expect.any(String),
      incarnation_id: expect.any(String), capabilities: { runtime: 'local', preserve_tool_errors: true, result_types: ['text'] } });
    expect(obsoleteRegistrations).toBe(1);
    expect(registrations[0].device_id).not.toBe(obsoleteDevice);
    expect(await readFile(deviceFile, 'utf8')).toBe(registrations[0].device_id);
    const heartId = createHash('sha256').update('{"being_id":"canopy","domain":"home-kit-heart-v1","origin":"https://heart.example"}').digest('hex');
    expect(frames[0]).toEqual({ type: 'hello', hello: { protocol: 'kit-home-host-v1', owner_id: 'owner', profile_id: 'profile',
      heart_origin: 'https://heart.example', heart_slug: 'canopy', heart_id: `heart_${heartId}`,
      target_id: 'native-fixture', generation: 1, incarnation_id: registrations[0].incarnation_id } });
    expect(frames).toContainEqual({ type: 'pong', nonce: 'fixture-nonce' });

    const searchArgs = { query: 'Rust 官方文档', limit: 2 };
    const readArgs = { urls: ['https://doc.rust-lang.org/book/'] };
    expect(await call('channel-1', search.name, searchArgs)).toEqual({ text: JSON.stringify(searchResult) });
    expect(await call('channel-1', read.name, readArgs)).toEqual({ text: JSON.stringify(readResult) });
    expect(frames.filter(frame => frame.type === 'call')).toEqual([[search.name, searchArgs], [read.name, readArgs]].map(([name, arguments_]) => ({
      type: 'call', session_id: 'sub_fixture', request_id: expect.any(String), rpc_id: expect.any(String),
      call: { entry: 'alias', call: { name, arguments: arguments_ } },
    })));
    expect(await call('channel-1', read.name, { urls: ['https://read-failure.example/'] })).toEqual({ text: JSON.stringify(readError) });
    expect(await call('channel-1', 'unrelated', {})).toHaveProperty('error');

    disconnectOnCall = true;
    expect(await call('channel-1', search.name, searchArgs)).toHaveProperty('error');
    expect(await call('channel-1', search.name, searchArgs)).toHaveProperty('error');
    expect(frames.filter(frame => frame.type === 'call')).toHaveLength(4);
    expect(opened).toBe(1);
    disconnectOnCall = false;

    failHandshake = true;
    expect(await command({ type: 'catalog' })).toHaveProperty('error');
    failHandshake = false;
    expect(await catalog()).toEqual({ scope: 'channel-3', tools: toolDefinitions });
    expect(registrations[2]).toMatchObject({ device_id: registrations[0].device_id, incarnation_id: registrations[0].incarnation_id });
    const frameCount = frames.length;
    const sessionId = 'sub_next';
    expect(JSON.parse((await command({ type: 'catalog', sessionId })).text)).toEqual({ scope: 'channel-3', tools: toolDefinitions });
    expect(frames).toHaveLength(frameCount);
    expect(await command({ type: 'call', sessionId, name: read.name, scope: 'channel-3', arguments: readArgs })).toEqual({ text: JSON.stringify(readResult) });
    expect(frames.slice(frameCount).map(frame => [frame.type, frame.session_id])).toEqual([
      ['catalog', sessionId], ['catalog', sessionId], ['call', sessionId],
    ]);
    const closing = once([...server.clients][0], 'close');
    connection = parseConnection('https://heart.example/other/?token=fixture');
    home.contextChanged();
    await closing;
    expect(await command({ type: 'catalog' })).toHaveProperty('error');
    expect(opened).toBe(3);
    await home.action('logout');
    expect(await catalog()).toEqual({ scope: '', tools: [], loginRequired: true });
    expect(await call('channel-3', search.name, searchArgs)).toEqual({ error: expect.stringContaining('点击「连接 Being Home」') });
  } finally {
    home.dispose();
    await commands.close();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
