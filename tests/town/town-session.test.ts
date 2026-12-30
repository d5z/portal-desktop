import { expect, it, vi } from 'vitest';
import { SceneStore } from '../../desktop/renderer/shared/models/scene';
import { TownModel } from '../../desktop/renderer/town/models/town';
import type { TownLiveState, TownResult, TownServices } from '../../desktop/shared/town/types';

function connected(generation: number): TownLiveState {
  return {
    generation,
    revision: generation,
    sync: 1,
    phase: 'connected',
    beingId: 't_User' + generation,
    versions: { bonfire: 0, mail: 0, firesides: 0 },
    message: '',
  };
}

const success = (data: Record<string, unknown>): TownResult => ({
  ok: true,
  fetchedAt: '2026-12-14T00:00:00Z',
  data,
});

function restoring(generation: number): TownLiveState {
  return {
    ...connected(generation),
    phase: 'restoring',
    beingId: undefined,
    message: '正在恢复 Town 连接…',
  };
}

function bonfire(api: Partial<TownServices>) {
  const town = new TownModel(
    { townAuth: async () => ({ configured: true, beingId: 't_User2' }), ...api } as TownServices,
    vi.fn(),
    vi.fn(),
    new SceneStore(),
    vi.fn(),
    vi.fn(),
  );
  town.live = connected(1);
  town.view = town.tab = 'bonfire';
  return town;
}

it('refreshes a visible feed once after a new identity connects and discards old notices', async () => {
  let finish!: (value: TownResult) => void;
  const notices = new Promise<TownResult>((resolve) => {
    finish = resolve;
  });
  const query = vi
    .fn<TownServices['town']>()
    .mockReturnValueOnce(notices)
    .mockImplementation(async ({ kind }) =>
      kind === 'announcements' ? success({ items: [{ id: 'new' }] }) : success({ messages: [] }),
    );
  const town = bonfire({ town: query });
  const first = town.loadBonfireAnnouncements();
  town.receiveLive(connected(2));
  finish(success({ items: [{ id: 'old' }] }));
  await first;
  await vi.waitFor(() => expect(town.loading).toBe(false));
  expect(town.bonfireAnnouncements).toEqual([{ id: 'new' }]);
  expect(query.mock.calls.filter(([input]) => input.kind === 'bonfire')).toHaveLength(1);
});

it('keeps searches within the same identity and clears them when the reader changes', async () => {
  const town = bonfire({ town: async () => success({ messages: [] }) });
  town.view = 'mail';
  town.tab = 'inbox';
  town.me = 't_User1';
  town.setSearch('private subject');
  town.ringSearch = 'old room';
  town.receiveLive({ ...connected(1), revision: 2 });
  expect(town.search).toBe('private subject');
  expect(town.ringSearch).toBe('old room');

  town.receiveLive({ ...connected(2), revision: 3 });
  await vi.waitFor(() => expect(town.loading).toBe(false));
  expect(town.search).toBe('');
  expect(town.ringSearch).toBe('');
  expect(town.view).toBe('mail');
  expect(town.tab).toBe('inbox');
});

it('pauses private reads and drops old messages and late errors until the next identity is ready', async () => {
  let finish!: (result: TownResult) => void;
  const query = vi
    .fn<TownServices['town']>()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValue(success({ messages: [{ content: 'restored' }] }));
  const town = bonfire({ town: query, townAuth: async () => ({ configured: true }) });
  town.view = 'mail';
  town.tab = 'inbox';
  town.data = { messages: [{ content: 'old' }] };
  const previous = town.load(true);
  town.receiveLive(restoring(2));
  finish({ ok: false, code: 'auth', message: 'old error' });
  await previous;
  await town.load(true);
  expect(town.data).toBeNull();
  expect(town.error).toBeUndefined();
  expect(town.refreshError).toBe('');
  expect(town.waitingForConnection).toBe(true);
  expect(town.status).toContain('正在恢复 Town 连接');
  expect(query).toHaveBeenCalledTimes(1);
  town.receiveLive({ ...restoring(3), phase: 'connecting' });
  town.receiveLive({ ...connected(3), revision: 4 });
  await vi.waitFor(() => expect(town.data?.messages).toEqual([{ content: 'restored' }]));
  expect(town.me).toBe('t_User3');
  expect(town.waitingForConnection).toBe(false);
  expect(query).toHaveBeenCalledTimes(2);
});

it.each(['before', 'after'])(
  'resumes a paused first read when the initial live snapshot arrives %s the restoring response',
  async (order) => {
    const query = vi
      .fn<TownServices['town']>()
      .mockResolvedValueOnce({ ok: false, code: 'restoring', message: '正在恢复 Town 连接…' })
      .mockResolvedValueOnce({ ok: false, code: 'unpaired', message: '尚未配对 Town' });
    const town = bonfire({ town: query, townAuth: async () => ({ configured: false }) });
    town.live = undefined;
    town.view = 'mail';
    town.tab = 'sent';
    const loading = town.load();
    if (order === 'after') {
      await loading;
      expect(town.waitingForConnection).toBe(true);
      expect(town.error).toBeUndefined();
    }
    town.receiveLive({ ...restoring(2), phase: 'unpaired', message: '尚未配对 Town' });
    await loading;
    await vi.waitFor(() =>
      expect(town.error).toMatchObject({ auth: true, message: '尚未配对 Town' }),
    );
    expect(town.waitingForConnection).toBe(false);
    expect(query).toHaveBeenCalledTimes(2);
  },
);

it('keeps a successful first read when the initial live snapshot arrives mid-request', async () => {
  const query = vi.fn<TownServices['town']>().mockResolvedValue(success({ messages: [] }));
  const town = bonfire({ town: query });
  town.live = undefined;
  town.view = 'mail';
  town.tab = 'inbox';
  const loading = town.load();
  town.receiveLive(connected(2));
  await loading;
  expect(query).toHaveBeenCalledOnce();
  expect(town.data).toEqual({ messages: [] });
  expect(town.me).toBe('t_User2');
});

it('shows a successful inbox read when the live stream was denied while loading', async () => {
  const messages = [{ content: 'readable' }];
  const town = bonfire({ town: async () => success({ messages }) });
  town.live = { ...restoring(2), phase: 'connecting' };
  town.view = 'mail';
  town.tab = 'inbox';
  const loading = town.load();
  town.receiveLive({
    ...restoring(2),
    revision: 3,
    phase: 'auth-error',
    issue: { kind: 'auth-error', authReason: 'permissionDenied' },
  });
  await loading;
  expect(town.data?.messages).toEqual(messages);
  expect(town.error).toBeUndefined();
  expect(town.live.phase).toBe('auth-error');
  town.content = 'draft';
  expect(town.canSend).toBe(false);
});

it('offers the correct retry for a missing Being connection and a locked key store', async () => {
  const action = vi.fn();
  const reconnectTown = vi.fn();
  const query = vi.fn();
  const town = bonfire({
    home: { action } as unknown as TownServices['home'],
    reconnectTown,
    town: query,
  });
  town.view = 'mail';
  town.tab = 'inbox';
  town.receiveLive({ ...restoring(2), waitingFor: 'being' });
  expect(town.status).toContain('请检查 Being 连接');
  expect(town.pairing.status).toBe(town.status);
  await town.reconnect();
  expect(action).toHaveBeenCalledWith('retry-being');
  expect(reconnectTown).not.toHaveBeenCalled();
  town.receiveLive({ ...restoring(3), waitingFor: 'storage' });
  expect(town.status).toContain('系统密钥库');
  expect(town.pairing.status).toBe(town.status);
  await town.reconnect();
  expect(reconnectTown).toHaveBeenCalledOnce();
  expect(query).not.toHaveBeenCalled();
});

it('keeps the public bookshelf available during identity restoration', async () => {
  const query = vi.fn<TownServices['town']>(async () => success({ scrolls: [{ id: 'story' }] }));
  const town = bonfire({ town: query });
  town.live = restoring(2);
  town.show('embers');
  await vi.waitFor(() => expect(town.data?.scrolls).toEqual([{ id: 'story' }]));
  expect(town.waitingForConnection).toBe(false);
  expect(town.error).toBeUndefined();
});

it('allows only explicit unpairing when the current credential cannot be read', async () => {
  const saveTownToken = vi.fn();
  const pairTown = vi.fn();
  const town = bonfire({
    townAuth: async () => ({ configured: false, restoring: true }),
    saveTownToken,
    pairTown,
  });
  town.view = 'chat';
  town.live = { ...restoring(2), waitingFor: 'being' };
  await town.pairing.show();
  expect(town.pairing.canUnpair).toBe(false);
  await town.pairing.saveToken(true);
  town.receiveLive({ ...restoring(3), waitingFor: 'storage' });
  await vi.waitFor(() => expect(town.pairing.loading).toBe(false));
  expect(town.pairing.canUnpair).toBe(true);
  town.pairing.token = 'fixture-new-town-token';
  await town.pairing.saveToken(false);
  await town.pairing.saveToken(false, true);
  expect(saveTownToken).not.toHaveBeenCalled();
  expect(pairTown).not.toHaveBeenCalled();
  await town.pairing.saveToken(true);
  expect(saveTownToken).toHaveBeenCalledExactlyOnceWith('');
});

it('reloads my scrolls after the live connection confirms the restored Town identity', async () => {
  const query = vi
    .fn<TownServices['town']>()
    .mockResolvedValueOnce({ ok: false, code: 'restoring', message: '正在确认 Town 身份' })
    .mockResolvedValueOnce(success({ scrolls: [{ id: 'my-scroll' }] }));
  const town = bonfire({ town: query });
  town.live = { ...restoring(2), phase: 'connecting' };
  town.view = 'scrolls';
  town.tab = 'my-scrolls';
  await town.load();
  expect(town.waitingForConnection).toBe(true);
  expect(town.status).toBe('正在确认 Town 身份');
  town.receiveLive({ ...connected(2), revision: 3 });
  await vi.waitFor(() => expect(town.data?.scrolls).toEqual([{ id: 'my-scroll' }]));
  expect(town.waitingForConnection).toBe(false);
  expect(query).toHaveBeenCalledTimes(2);
});

it.each(['invalid', 'missing', 'permissionDenied'] as const)(
  'stops waiting for my scrolls when the stream reports %s credentials',
  async (authReason) => {
    const reconnectTown = vi.fn();
    const town = bonfire({
      reconnectTown,
      town: async () => ({ ok: false, code: 'restoring', message: '正在确认 Town 身份' }),
    });
    town.live = { ...restoring(2), phase: 'connecting' };
    town.view = 'scrolls';
    town.tab = 'my-scrolls';
    await town.load();
    expect(town.waitingForConnection).toBe(true);
    town.receiveLive({
      ...restoring(2),
      revision: 3,
      phase: 'auth-error',
      issue: { kind: 'auth-error', authReason },
    });
    expect(town.waitingForConnection).toBe(false);
    const message = { invalid: '被撤销', missing: '未收到凭据', permissionDenied: '无权访问' }[authReason];
    expect(town.error?.message).toContain(message);
    expect(town.error?.auth).toBe(authReason === 'invalid');
    await town.load(true);
    expect(town.waitingForConnection).toBe(false);
    expect(town.error?.message).toContain(message);
    await town.retry();
    expect(town.pairing.open).toBe(authReason === 'invalid');
    expect(reconnectTown).toHaveBeenCalledTimes(authReason === 'invalid' ? 0 : 1);
  },
);

it('prevents pairing during recovery and updates the open form when saved credentials return', async () => {
  const saveTownToken = vi.fn();
  const pairTown = vi.fn();
  const autoPairTown = vi.fn();
  const townAuth = vi
    .fn<TownServices['townAuth']>()
    .mockResolvedValueOnce({ configured: false, restoring: true })
    .mockResolvedValue({ configured: true, pairedBeingId: 't_User3', display: '柳树' });
  const town = bonfire({ townAuth, saveTownToken, pairTown, autoPairTown });
  town.view = 'chat';
  town.live = undefined;
  await town.pairing.show();
  expect(town.pairing.status).toContain('正在恢复 Town 连接');
  await town.pairing.saveToken(true);
  await town.pairing.saveToken(false, true);
  await town.pairing.autoPair();
  expect(saveTownToken).not.toHaveBeenCalled();
  expect(pairTown).not.toHaveBeenCalled();
  expect(autoPairTown).not.toHaveBeenCalled();
  town.receiveLive(connected(3));
  await vi.waitFor(() => expect(town.pairing.status).toContain('已保存配对：柳树'));
  expect(town.pairing.status).toContain('Town 已连接');
  expect(town.pairing.being).toBe('t_User3');
  town.receiveLive({
    ...connected(3),
    revision: 4,
    phase: 'auth-error',
    beingId: undefined,
    message: 'Town 凭据已失效或被撤销，请重新配对。',
  });
  expect(town.pairing.status).toContain('撤销');
  expect(town.pairing.status).not.toContain('已保存配对');
});

it('resets seed filters and pagination before loading the new identity', async () => {
  const query = vi.fn<TownServices['town']>(async () => success({ seeds: [] }));
  const town = bonfire({ town: query });
  town.view = town.tab = 'seeds';
  town.seedFilters = { q: 'old', domain: 'domain', tag: 'tag', kit: 'kit', lifecycle: 'stale' };
  town.offset = 24;
  town.receiveLive(connected(2));
  await vi.waitFor(() => expect(town.loading).toBe(false));
  expect(town.offset).toBe(0);
  expect(query).toHaveBeenCalledExactlyOnceWith({
    kind: 'seeds',
    offset: 0,
    q: '',
    domain: '',
    tag: '',
    kit: '',
    lifecycle: '',
  });
});

it('keeps the second sender busy with their own draft when an earlier send settles', async () => {
  const requests: ((value: TownResult) => void)[] = [];
  const sendTown = vi.fn<TownServices['sendTown']>(
    () => new Promise((resolve) => requests.push(resolve)),
  );
  const town = bonfire({
    sendTown,
    town: async ({ kind }) => success(kind === 'announcements' ? { items: [] } : { messages: [] }),
  });
  town.compose();
  town.content = 'first';
  const first = town.send();
  town.receiveLive(connected(2));
  town.compose();
  expect(town.content).toBe('');
  town.content = 'second';
  const second = town.send();
  expect(sendTown).toHaveBeenCalledTimes(2);
  requests[0](success({}));
  await first;
  expect(town.sendBusy).toBe(true);
  expect(town.content).toBe('second');
  await town.send();
  expect(sendTown).toHaveBeenCalledTimes(2);
  requests[1](success({}));
  await second;
  expect(town.sendBusy).toBe(false);
  expect(town.content).toBe('');
});
