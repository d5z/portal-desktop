import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import {
  personalPermissions,
  personalScopes,
  personalUserScopes,
} from '../../desktop/shared/home/feishu-cli-scopes';
import {
  localPersonalPath,
  personalPath,
  safePersonalURL,
  validOperation,
  validPersonalChange,
  type PersonalView,
} from '../../desktop/shared/home/feishu-cli';
import { AccessExpired, command, readResult } from '../../desktop/main/home/feishu-cli-runtime';
import { HomeConnectorResources } from '../../desktop/main/home/connector-resources';
import { appMethods } from '../../web/app-routes';

const env = vi.hoisted(() => ({ directory: '', secure: true }));
vi.mock('electron', () => ({
  app: { getPath: () => env.directory },
  safeStorage: {
    isEncryptionAvailable: () => env.secure,
    getSelectedStorageBackend: () => 'test',
    encryptString: (text: string) => Buffer.from(Buffer.from(text).toString('base64')),
    decryptString: (bytes: Buffer) => Buffer.from(bytes.toString(), 'base64').toString(),
  },
}));
const binding = 'a'.repeat(64);
const fixture = {
  being_id: 'sample',
  binding,
  enabled: [],
  pending: [],
  state: 'unavailable',
} as unknown as PersonalView;
const client = {
  accountId: 'test',
  authenticated: true,
  sessionVersion: 7,
  scopes: ['being:write'],
  request: vi.fn(),
};
const api = new HomeConnectorResources(client as never, {} as never, () => '');
const provider = vi.fn();
const signal = () => new AbortController().signal;
const change = (action: unknown) => ({ action, expected_being_id: fixture.being_id, binding });
const begin = { begin: { app_id: 'cli_fixture', app_secret: 'synthetic-fixture' } };
function local(action?: unknown) {
  return api.handle(
    new Request('beings://desktop' + localPersonalPath, {
      method: action ? 'PUT' : 'GET',
      headers: { 'X-Home-Session': '7', 'X-Home-Endpoint': '' },
      signal: signal(),
      body: action ? JSON.stringify(change(action)) : undefined,
    }),
  );
}
const getView = async (action?: unknown): Promise<PersonalView> => {
  const res = await local(action);
  expect(res.status).toBe(200);
  const data = await res.text();
  expect(data).not.toMatch(/synthetic-fixture|secret-device|token-[ab]|secret-refresh/);
  return JSON.parse(data);
};
beforeEach(async () => {
  env.directory = await mkdtemp(join(tmpdir(), 'fc-test-'));
  env.secure = true;
  client.scopes = ['being:write'];
  client.request.mockReset().mockResolvedValue(fixture);
  provider.mockReset();
  vi.stubGlobal('fetch', provider);
  vi.stubEnv('FEISHU_CLI_BIN', process.execPath);
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(env.directory, { recursive: true, force: true });
});

it('retains the local device grant on user_info failure and rotates it only on this device', async () => {
  provider
    .mockResolvedValueOnce(
      Response.json({
        device_code: 'secret-device',
        interval: 2,
        verification_uri_complete: 'https://accounts.feishu.cn/activate',
        expires_in: 600,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        access_token: 'token-a',
        refresh_token: 'secret-refresh',
        expires_in: 120,
        refresh_token_expires_in: 3600,
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: 'unavailable' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: { open_id: 'user1', name: 'Test User' } }))
    .mockResolvedValueOnce(
      Response.json({
        access_token: 'token-b',
        refresh_token: 'secret-refresh-b',
        expires_in: 3600,
        refresh_token_expires_in: 7200,
      }),
    );
  const pending = await getView(begin);
  expect(pending.state).toBe('pending');
  expect(provider.mock.calls[0][0]).toBe(
    'https://accounts.feishu.cn/oauth/v1/device_authorization',
  );
  expect((await getView()).verification_url).toBeNull();
  const connection_id = pending.connection_id;
  const poll = { poll: { connection_id } };
  await getView(poll);
  expect(provider).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 3000);
  expect((await local(poll)).status).toBe(502);
  expect((await getView()).state).toBe('pending');
  const connected = await getView(poll);
  expect(connected.account).toBe('Test User');
  expect(connected.enabled).toHaveLength(8);
  expect(connected.enabled).toContain('cli');
  expect(connected.enabled).toContain('create_event');
  expect(connected.enabled).toContain('create_document');
  expect(provider.mock.calls[3][0]).toContain('/user_info');
  const args = {
    tool: 'create_event',
    title: 'Meeting',
    calendar_id: 'calendar@group',
    start: 100,
    end: 200,
  };
  const run = { run: { connection_id, operation_id: randomUUID(), arguments: args } };
  await getView({ toggle: { connection_id, tool: 'create_event', enabled: false } });
  expect((await local(run)).status).toBe(403);
  expect(
    (await getView({ toggle: { connection_id, tool: 'create_event', enabled: true } })).enabled,
  ).toContain('create_event');
  // No real executable, no network and no write is retried after CLI launch failure.
  vi.setSystemTime(Date.now() + 70000);
  const { renew } = await import('../../desktop/main/home/feishu-cli-runtime');
  const dir = join(env.directory, 'feishu-personal');
  const [file] = await readdir(dir);
  const raw = await readFile(join(dir, file), 'utf8');
  expect(raw).not.toContain('synthetic-fixture');
  const g = JSON.parse(Buffer.from(raw, 'base64').toString());
  const updated = await renew(g, signal());
  expect(updated?.access).toBe('token-b');
  expect(updated?.refresh).toBe('secret-refresh-b');
  expect(provider.mock.calls[4][1].body.get('grant_type')).toBe('refresh_token');
  client.request.mockResolvedValueOnce({ ...fixture, binding: 'b'.repeat(64) });
  expect((await local(run)).status).toBe(409);
  expect((await getView({ disconnect: { connection_id } })).state).toBe('not_connected');
  expect(await readdir(dir)).toEqual([]);
  for (const [path, init] of client.request.mock.calls) {
    expect(path).toBe(personalPath);
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  }
});
it('restricts installation to the desktop and reuses an explicit executable', async () => {
  const install = { install: {} };
  expect(validPersonalChange(change(install), true)).toBe(true);
  expect(validPersonalChange(change(install))).toBe(false);
  expect(validPersonalChange(change({ install: { url: 'https://example.com' } }), true)).toBe(
    false,
  );
  expect(await getView(install)).toMatchObject({ state: 'not_connected' });
  expect(await readdir(env.directory)).toEqual([]);
  vi.stubEnv('FEISHU_CLI_BIN', 'relative/path');
  expect(await getView()).toMatchObject({ state: 'unavailable', local_cli: 'path' });
  expect((await local(install)).status).toBe(503);
  expect(provider).not.toHaveBeenCalled();
});
it('blocks local operations without secure storage or after the session loses write scope', async () => {
  env.secure = false;
  expect(await getView()).toMatchObject({ state: 'unavailable', local_cli: 'storage' });
  expect((await local({ install: {} })).status).toBe(503);
  expect((await local(begin)).status).toBe(503);
  env.secure = true;
  client.request.mockImplementationOnce(async () => {
    client.scopes = [];
    return fixture;
  });
  await expect(local(begin)).rejects.toThrow();
  expect(provider).not.toHaveBeenCalled();
});
it('accepts only the personal tool vocabulary and disallows local-to-Home forwarding', () => {
  expect(appMethods(localPersonalPath)).toHaveLength(0);
  expect(appMethods(personalPath)).toEqual(['GET', 'PUT']);
  expect(validPersonalChange(change(begin), true)).toBe(true);
  expect(validPersonalChange(change({ claim: { request_id: randomUUID() } }), true)).toBe(false);
  expect(validPersonalChange(change({ ...begin, run: {} }))).toBe(false);
  expect(safePersonalURL('https://accounts.feishu.cn.invalid/page')).toBeUndefined();
  expect(safePersonalURL('https://user@open.feishu.cn/')).toBeUndefined();
  expect(validOperation({ tool: 'read_document', document_id: '../token' })).toBe(false);
  expect(validOperation({ tool: 'list_chats', identity: 'bot' })).toBe(false);
  expect(validOperation({ tool: 'list_messages', chat_id: 'oc_valid' })).toBe(true);
  const key = randomUUID();
  const event = {
    tool: 'create_event',
    calendar_id: 'calendar@group',
    title: 'private title',
    start: 1,
    end: 60,
  } as const;
  const { args, body } = command(event, key);
  expect(args.slice(3, 5)).toEqual(['--as', 'user']);
  expect(args.join(' ')).not.toContain(event.title);
  expect(JSON.parse(body!).summary).toBe(event.title);
  expect(args.join(' ')).toContain(key.replaceAll('-', ''));
  expect(validOperation({ ...event, end: 1 })).toBe(false);
});

it('distinguishes explicit token expiry from tool permissions and wrong identities', () => {
  expect(() => readResult(JSON.stringify({ ok: false, error: { code: 99991677 } }))).toThrow(
    AccessExpired,
  );
  expect(() => readResult(JSON.stringify({ ok: false, error: { code: 99991668 } }))).toThrow(
    AccessExpired,
  );
  expect(() => readResult(JSON.stringify({ ok: false, error: { code: 99991672 } }))).not.toThrow(
    AccessExpired,
  );
  expect(() => readResult(JSON.stringify({ ok: true, identity: 'bot', data: {} }))).toThrow();
  expect(readResult(JSON.stringify({ ok: true, identity: 'user', data: { items: [] } }))).toEqual({
    items: [],
  });
});

it('invalidates a consumed device grant on explicit user_info access token rejection', async () => {
  provider
    .mockResolvedValueOnce(
      Response.json({
        device_code: 'secret-device',
        interval: 2,
        verification_uri_complete: 'https://accounts.feishu.cn/activate',
        expires_in: 600,
      }),
    )
    .mockResolvedValueOnce(Response.json({ access_token: 'token-a', expires_in: 600 }))
    .mockResolvedValueOnce(Response.json({ code: 99991677 }, { status: 401 }));
  const { connection_id } = await getView(begin);
  vi.setSystemTime(Date.now() + 3000);
  expect((await getView({ poll: { connection_id } })).state).toBe('expired');
  expect((await getView()).state).toBe('expired');
});

it('creates on this device, resumes the same request and keeps credentials out of Home', async () => {
  provider
    .mockResolvedValueOnce(
      Response.json({
        device_code: 'secret-device',
        user_code: 'user&test=1',
        expire_in: 600,
        interval: 2,
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: 'authorization_pending' }, { status: 400 }))
    .mockResolvedValueOnce(
      Response.json({ client_id: 'cli_fixture', client_secret: 'synthetic-fixture' }),
    )
    .mockResolvedValueOnce(
      Response.json({
        device_code: 'secret-device',
        expires_in: 300,
        verification_uri_complete: 'https://accounts.feishu.cn/login',
      }),
    );
  const start = await getView({ create: {} });
  const connection_id = start.connection_id;
  expect(start.state).toBe('creating');
  const registration = new URL(start.verification_url!);
  expect(registration.origin + registration.pathname).toBe('https://open.feishu.cn/page/launcher');
  expect(registration.searchParams.get('user_code')).toBe('user&test=1');
  expect(registration.searchParams.get('createOnly')).toBe('true');
  expect(registration.searchParams.has('clientID')).toBe(false);
  expect(registration.searchParams.has('test')).toBe(false);
  const addons = Buffer.from(registration.searchParams.get('addons')!, 'base64url');
  expect(JSON.parse(gunzipSync(addons).toString())).toEqual({
    preset: false,
    scopes: { user: personalUserScopes },
  });
  expect((await getView()).verification_url).toBeNull();
  expect((await local({ create: {} })).status).toBe(409);
  expect((await getView({ poll: { connection_id } })).verification_url).toBe(
    start.verification_url,
  );
  expect(provider).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 3000);
  expect((await getView({ poll: { connection_id } })).state).toBe('creating');
  vi.setSystemTime(Date.now() + 3000);
  expect((await getView({ poll: { connection_id } })).state).toBe('app_ready');
  expect((await getView()).app_id).toBe('cli_fixture');
  expect((await local({ authorize: { connection_id: randomUUID() } })).status).toBe(409);
  const auth = await getView({ authorize: { connection_id } });
  expect(auth.state).toBe('pending');
  expect(auth.connection_id).toBe(connection_id);
  expect(provider.mock.calls.at(-1)?.[1].body.get('scope')).toBe(personalScopes);
  expect(provider.mock.calls.map((c) => c[0])).toEqual([
    ...Array(3).fill('https://accounts.feishu.cn/oauth/v1/app/registration'),
    'https://accounts.feishu.cn/oauth/v1/device_authorization',
  ]);
  expect(JSON.stringify(client.request.mock.calls)).not.toMatch(
    /synthetic-fixture|secret-device|user&test|client_secret/,
  );
  expect((await getView({ disconnect: { connection_id } })).state).toBe('not_connected');
});

it('rejects a local bot reference and arbitrary parameters before contacting Feishu', async () => {
  for (const action of [
    { reuse_bot: { app_id: 'cli_test', channel_id: randomUUID() } },
    { create: { scope: 'other' } },
    { create: { redirect_uri: 'https://example.com' } },
  ])
    expect((await local(action)).ok).toBe(false);
  expect(provider).not.toHaveBeenCalled();
});

it('requests the reviewed user template from existing apps and never downgrades on invalid_scope', async () => {
  expect(personalUserScopes).toHaveLength(200);
  expect([...new Set(personalUserScopes)].sort()).toEqual(personalUserScopes);
  expect(createHash('sha256').update(personalScopes).digest('hex')).toBe(
    '5a4e483aee027284f5a7a3cf1c3dc51f79337855296820062f820e987d51095d',
  );
  expect(personalPermissions).toEqual({ scopes: { user: personalScopes.split(' ') } });
  expect(personalUserScopes).toEqual(
    expect.arrayContaining([
      'im:message.send_as_user',
      'base:record:delete',
      'docs:document:export',
    ]),
  );
  for (const scope of personalUserScopes) {
    expect(scope).not.toMatch(
      /^(?:mail:|attendance:|okr:|docs:permission\.|base:role:|wiki:member:|im:message:send_as_bot|im:chat:update$|calendar:calendar(?:\.event)?:update$|base:(?:app|form):update$)/,
    );
  }
  provider.mockResolvedValueOnce(Response.json({ error: 'invalid_scope' }, { status: 400 }));
  const response = await local(begin);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: 'feishu_cli_invalid_scope' });
  expect(provider).toHaveBeenCalledTimes(1);
  expect(provider.mock.calls[0][1].body.get('scope')).toBe(personalScopes);
  expect((await getView()).state).toBe('not_connected');
});

it('uses the minimum Feishu calendar page and keeps only the first 20 items', () => {
  for (const op of [
    { tool: 'list_calendars' },
    { tool: 'list_events', calendar_id: 'test@group.calendar.feishu.cn' },
  ] as const) {
    const { args, body } = command(op, randomUUID());
    expect(JSON.parse(args[args.indexOf('--params') + 1])).toEqual({ page_size: 50 });
    expect(body).toBeUndefined();
  }
  const items = Array.from({ length: 50 }, (_, i) => i);
  for (const field of ['items', 'calendar_list']) {
    const data = {
      [field]: items,
      has_more: false,
      page_token: 'p',
      next_page_token: 'q',
      sync_token: 's',
      next_sync_token: 't',
    };
    expect(readResult(JSON.stringify({ ok: true, identity: 'user', data }))).toEqual({
      [field]: items.slice(0, 20),
      has_more: true,
    });
  }
});

it('stores and rotates long user tokens for the expanded Feishu permission template', async () => {
  const access = 'token-a'.repeat(1500);
  const refresh = 'secret-refresh'.repeat(800);
  provider
    .mockResolvedValueOnce(
      Response.json({
        device_code: 'secret-device',
        interval: 2,
        verification_uri_complete: 'https://accounts.feishu.cn/activate',
        expires_in: 600,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        access_token: access,
        refresh_token: refresh,
        expires_in: 120,
        refresh_token_expires_in: 3600,
      }),
    )
    .mockResolvedValueOnce(Response.json({ data: { open_id: 'user1' } }))
    .mockResolvedValueOnce(
      Response.json({
        access_token: 'token-b',
        refresh_token: 'secret-refresh-b',
        expires_in: 3600,
        refresh_token_expires_in: 7200,
      }),
    );
  const { connection_id } = await getView(begin);
  vi.setSystemTime(Date.now() + 3000);
  expect((await getView({ poll: { connection_id } })).state).toBe('connected');
  expect(provider.mock.calls[2][1].headers.Authorization).toBe('Bearer ' + access);
  vi.setSystemTime(Date.now() + 90000);
  const { renew } = await import('../../desktop/main/home/feishu-cli-runtime');
  const dir = join(env.directory, 'feishu-personal');
  const [file] = await readdir(dir);
  const raw = await readFile(join(dir, file), 'utf8');
  const grant = JSON.parse(Buffer.from(raw, 'base64').toString());
  expect((await renew(grant, signal()))?.refresh).toBe('secret-refresh-b');
  expect(provider.mock.calls[3][1].body.get('refresh_token')).toBe(refresh);
  expect((await getView()).state).toBe('connected');
});

it('creates a title-only docx as the user without putting the title into argv', () => {
  const doc = { tool: 'create_document' as const, title: '私人标题' };
  const { args, body } = command(doc, randomUUID());
  expect(args.slice(0, 5)).toEqual(['api', 'POST', '/open-apis/docx/v1/documents', '--as', 'user']);
  expect(args.join(' ')).not.toContain(doc.title);
  expect(JSON.parse(body!)).toEqual({ title: doc.title });
  for (const title of ['', ' ', 'a\nb', '汉'.repeat(81)])
    expect(validOperation({ ...doc, title })).toBe(false);
  expect(validOperation({ ...doc, folder_token: 'other' })).toBe(false);
});

it('uses reviewed personal commands and binds a new task to the CLI user', () => {
  const id = randomUUID();
  const op = {
    tool: 'cli' as const,
    command: 'task.tasks.create',
    data: { summary: '本人的待办' },
  };
  const build = command(op, id, 'ou_owner');
  expect(build.args).toEqual(['task', 'tasks', 'create', '--as', 'user', '--json', '--data', '-']);
  expect(JSON.parse(build.body!)).toEqual({
    summary: '本人的待办',
    client_token: id.replaceAll('-', ''),
    members: [{ type: 'user', role: 'assignee', id: 'ou_owner' }],
  });
  expect(() => command(op, id)).toThrow();
  expect(
    command({ tool: 'cli', command: 'im.+chat-search', params: { query: 'abc' } }, id).args,
  ).toEqual(['im', '+chat-search', '--as', 'user', '--query=abc']);
  for (const bad of [
    { tool: 'cli', command: 'drive.+version-get' },
    { tool: 'cli', command: 'sheets.+dropdown-update' },
    { tool: 'cli', command: 'base.+form-questions-update' },
    { ...op, data: { summary: 'abc', members: [] } },
    { ...op, command: 'task.tasks.delete' },
    { ...op, params: { as: 'bot' } },
    { ...op, command: '__proto__' },
    { ...op, command: 'api' },
    { ...op, data: {} },
    { tool: 'cli', command: 'task.tasks.list', params: { page_size: 101 } },
    { tool: 'cli', command: 'docs.+create', params: { content: '@secret' } },
    { tool: 'cli', command: 'task.tasks.get', params: { task_guid: '../../auth' } },
    { tool: 'cli', command: 'docs.+fetch', params: { doc: 'file:///path/to/doc' } },
  ])
    expect(validOperation(bad)).toBe(false);
});

it('keeps the desktop proof during renewal and rotates it on a new sign-in', async () => {
  const proofs: string[] = [];
  const query = async () => {
    client.request.mockImplementationOnce(async (_url, init, decode) => {
      proofs.push(init.headers['X-Feishu-Desktop-Session']);
      return decode(Response.json(fixture));
    });
    const response = await api.handle(
      new Request('beings://desktop' + personalPath, {
        headers: {
          'X-Home-Session': String(client.sessionVersion),
          'X-Home-Endpoint': '',
          'X-Feishu-Desktop-Session': 'fake',
        },
      }),
    );
    expect(response.ok).toBe(true);
    expect(await response.text()).not.toContain(proofs.at(-1));
  };
  try {
    await query();
    // The access token can rotate while sessionVersion stays unchanged.
    await query();
    client.sessionVersion++;
    await query();
    expect(proofs[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(proofs[0]).toBe(proofs[1]);
    expect(proofs[1]).not.toBe(proofs[2]);
  } finally {
    client.sessionVersion = 7;
  }
});

it('consumes the current desktop turn once without prompting for catalog writes', async () => {
  const connection_id = randomUUID();
  const deadline = Math.floor(Date.now() / 1000) + 50;
  const args = {
    tool: 'cli',
    command: 'calendar.events.delete',
    params: { calendar_id: 'cal', event_id: 'test' },
    data: {},
  };
  async function claim() {
    const request_id = randomUUID();
    client.request.mockImplementationOnce(async (_url, _init, decode) =>
      decode(
        Response.json({
          ...fixture,
          result: { accepted: true, approved_operation: args, deadline },
        }),
      ),
    );
    const res = await api.handle(
      new Request('beings://desktop' + personalPath, {
        headers: { 'X-Home-Session': '7', 'X-Home-Endpoint': '' },
        method: 'PUT',
        body: JSON.stringify(change({ turn_claim: { request_id, connection_id } })),
      }),
    );
    expect(res.ok).toBe(true);
    return { connection_id, operation_id: request_id, arguments: args, deadline };
  }
  const run = await claim();
  // The isolated fixture has no local grant. Only the original claim may reach the grant check.
  expect((await local({ run })).status).toBe(409);
  expect((await local({ run })).status).toBe(403);
  const other = await claim();
  expect(
    (
      await local({
        run: { ...other, arguments: { ...args, params: { ...args.params, event_id: 'other' } } },
      })
    ).status,
  ).toBe(403);
  expect((await local({ run: other })).status).toBe(403);
  const expired = await claim();
  client.sessionVersion++;
  try {
    await api.handle(
      new Request('beings://desktop' + personalPath, {
        headers: { 'X-Home-Session': String(client.sessionVersion), 'X-Home-Endpoint': '' },
      }),
    );
  } finally {
    client.sessionVersion = 7;
  }
  expect((await local({ run: expired })).status).toBe(403);
});

it('executes allowed writes directly and forbids injected CLI options', () => {
  const id = randomUUID();
  for (const op of [
    {
      tool: 'cli' as const,
      command: 'calendar.events.delete',
      params: { calendar_id: 'cal', event_id: 'event' },
    },
    { tool: 'cli' as const, command: 'task.tasks.delete', params: { task_guid: 'task' } },
    {
      tool: 'cli' as const,
      command: 'im.+messages-send',
      params: { 'chat-id': 'oc_example', text: 'sample' },
    },
    {
      tool: 'cli' as const,
      command: 'base.+record-batch-create',
      params: { 'base-token': 'b', 'table-id': 't', json: { records: [{}] } },
    },
  ]) {
    expect(validOperation(op)).toBe(true);
    const { args } = command(op, id, 'ou_1');
    expect(args[args.indexOf('--as') + 1]).toBe('user');
    expect(args.includes('--yes')).toBe(op.command === 'task.tasks.delete');
    expect(validOperation({ ...op, params: { ...op.params, yes: true } })).toBe(false);
  }
  for (const [cmd, params] of [
    ['task.tasks.patch', { task_guid: 'g' }],
    ['im.+messages-send', { 'chat-id': 'oc_1', 'user-id': 'ou_1', text: 'sample' }],
    ['drive.+upload', { file: 'doc.txt' }],
    ['drive.+download', { output: 'path' }],
    ['apps.+db-execute', {}],
    ['wiki.+delete-space', {}],
    ['drive.+sync', {}],
  ])
    expect(validOperation({ tool: 'cli', command: cmd, params })).toBe(false);
  for (const [name, params] of [
    ['drive.+upload', {}],
    ['drive.+download', { 'file-token': 'test' }],
  ] as const) {
    const op = { tool: 'cli' as const, command: name, params };
    expect(() => command(op, id)).toThrow();
    expect(command(op, id, 'ou_test', true).args).toContain('--as');
  }
  const target = { approve: true, request_id: id, connection_id: randomUUID() };
  const req = {
    expected_being_id: 'being',
    binding,
    action: { turn_review: { ...target, upload: { extension: 'txt', content: 'YQ==' } } },
  };
  expect(validPersonalChange({ ...req, action: { turn_review: target } })).toBe(false);
  expect(
    validPersonalChange({ ...req, action: { turn_review: { ...target, approve: false } } }),
  ).toBe(true);
  expect(validPersonalChange(req)).toBe(true);
  expect(validPersonalChange(req, true)).toBe(false);
  expect(
    validPersonalChange({
      ...req,
      action: { turn_review: { ...req.action.turn_review, command: 'task.tasks.delete' } },
    }),
  ).toBe(false);
});

it('blocks multi-target deletion and classifies allowed batch writes as writes', async () => {
  const { personalSummary } =
    await import('../../desktop/renderer/connectors/services/feishu-chat');
  const { entry } = await import('../../desktop/shared/home/feishu-cli-catalog');
  for (const name of [
    'sheets.+dropdown-update',
    'im.+feed-shortcut-create',
    'markdown.+patch',
    'sheets.+filter-update',
  ])
    expect(entry(name)?.write).toBe(true);
  for (const [cmd, params] of [
    ['sheets.+cells-clear', { range: 'A1:B2' }],
    ['sheets.+dropdown-delete', { ranges: ['Sheet!B3', 'Sheet!B5'] }],
    ['base.+record-remove-attachment', { 'file-token': 'a,b' }],
    ['minutes.+todo', { 'minute-token': 't', todos: '[]' }],
  ])
    expect(validOperation({ tool: 'cli', command: cmd, params })).toBe(false);
  expect(
    personalSummary({ tool: 'cli', command: 'task.tasks.delete', params: { task_guid: 'g' } }, {}),
  ).toContain(entry('task.tasks.delete')?.label);
});
