import { expect, it, vi } from 'vitest';
import { parseConnection } from '../../desktop/main/chat/connection';
import type { HomeClient } from '../../desktop/main/home/client';
import { HomeFiles } from '../../desktop/main/home/files';
import { HomeService } from '../../desktop/main/home/service';

async function fixture() {
  const connection = parseConnection('https://heart.example/oak/?token=private-fixture');
  const me = {
    user: { id: 'user' },
    being: { id: 'profile', being_id: 'garden' },
    files_enabled: true,
    storage_enabled: true,
    storage: { status: 'ready' },
    computer_enabled: false,
  };
  const heart = { configured: true, heart_being_id: 'oak', origin: 'https://heart.example' };
  const content = vi.fn(async () => new Response('V1'));
  const request = vi.fn(
    async (
      route: string,
      _init?: RequestInit,
      read?: (res: Response, progress: () => void) => Promise<unknown>,
    ) => {
      switch (route) {
        case '/v1/me':
          return structuredClone(me);
        case '/v1/me/heart':
          return structuredClone(heart);
        case '/v1/me/eligibility':
          return { state: 'active', can_redeem: false };
        case '/v1/me/onboarding':
          return { status: 'linked', being_id: me.being.being_id };
        case '/v1/me/first-use':
          return { version: '1', requires_read: false, being_id: me.being.being_id };
        case '/v1/me/files/content?path=note.txt':
          return read!(await content(), () => {});
        default:
          throw new Error(route);
      }
    },
  );
  const client = {
    accountId: 'user',
    authenticated: true,
    sessionVersion: 1,
    cancelRequests: vi.fn(),
    request,
  } as unknown as HomeClient;
  const home = new HomeService(
    client,
    { open: vi.fn(), close: vi.fn() },
    () => connection,
    vi.fn(),
  );
  const files = new HomeFiles(client, home, { chooseDownload: vi.fn() });
  await home.refresh();
  return { me, heart, content, home, files, connection, request };
}

it('identifies a receipt with the access check that guarded its bytes and keeps the original preview shape', async () => {
  const { home, files, request } = await fixture();
  expect(home.state).toMatchObject({ canReadFiles: true, fileProfileId: 'profile' });
  expect(await files.preview('note.txt')).toEqual({
    name: 'note.txt',
    path: 'note.txt',
    bytes: new Uint8Array([86, 49]),
  });
  const { owner } = await files.preview('note.txt', true);
  expect(owner).toBeTruthy();
  expect(owner).not.toContain('private-fixture');
  await home.refresh();
  request.mockClear();
  expect((await home.fileAccess())()).toBe(owner);
  expect(request.mock.calls.map(([route]) => route)).toEqual(['/v1/me', '/v1/me/heart']);
});

it.each(['user', 'profile', 'being', 'heart', 'owner'])(
  'rejects a different %s before reading a delivery',
  async (field) => {
    const { me, heart, connection, files, content } = await fixture();
    if (field === 'user') me.user.id = 'other';
    if (field === 'profile') me.being.id = 'other';
    if (field === 'being') me.being.being_id = 'other';
    if (field === 'heart') heart.heart_being_id = 'other';
    if (field === 'owner') connection.homeAccountId = 'other';
    await expect(files.preview('note.txt', true)).rejects.toThrow();
    expect(content).not.toHaveBeenCalled();
  },
);

it.each(['refresh', 'refreshComputer', 'fileAccess'] as const)(
  'does not revive a delayed read after %s observes revocation and recovery',
  async (refresh) => {
    const { me, home, content, files } = await fixture();
    const old = (await home.fileAccess())();
    let release!: (response: Response) => void;
    content.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const delayed = files.preview('note.txt', true);
    await vi.waitFor(() => expect(content).toHaveBeenCalledOnce());
    me.files_enabled = false;
    if (refresh !== 'fileAccess') expect((await home[refresh]()).canReadFiles).toBe(false);
    await expect(home.fileAccess()).rejects.toThrow();
    expect(home.state.canReadFiles).toBe(false);
    me.files_enabled = true;
    if (refresh !== 'fileAccess') expect((await home[refresh]()).canReadFiles).toBe(true);
    expect((await home.fileAccess())()).not.toBe(old);
    expect(home.state.canReadFiles).toBe(true);
    release(new Response('V1'));
    await expect(delayed).rejects.toThrow();
  },
);

it('rechecks pending storage on the next preview without a separate Home refresh', async () => {
  const { me, home, files, request } = await fixture();
  me.storage.status = 'pending';
  expect((await home.refresh()).canReadFiles).toBe(false);
  me.storage.status = 'ready';
  request.mockClear();
  expect((await files.preview('note.txt')).bytes).toEqual(new Uint8Array([86, 49]));
  expect(request.mock.calls.map(([route]) => route)).toEqual([
    '/v1/me',
    '/v1/me/heart',
    '/v1/me/files/content?path=note.txt',
  ]);
  expect(home.state.canReadFiles).toBe(true);
});

it('invalidates a retry if another read confirms denial before Heart responds', async () => {
  const { me, home, files, request, content, heart } = await fixture();
  me.storage.status = 'pending';
  await home.refresh();
  me.storage.status = 'ready';
  let release!: (response: typeof heart) => void;
  request
    .mockClear()
    .mockResolvedValueOnce(structuredClone(me))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
  const retry = files.preview('note.txt');
  await vi.waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toBe('/v1/me/heart'));
  me.files_enabled = false;
  await expect(home.fileAccess()).rejects.toThrow();
  release(heart);
  await expect(retry).rejects.toThrow();
  expect(home.state.canReadFiles).toBe(false);
  expect(content).not.toHaveBeenCalled();
});

it('revokes file access as soon as the panel sees the denial, even if computer status fails', async () => {
  const { me, home } = await fixture();
  const check = await home.fileAccess();
  me.files_enabled = false;
  me.computer_enabled = true;
  const state = await home.refreshComputer();
  expect(state.error).toBeTruthy();
  expect(state.canReadFiles).toBe(false);
  expect(check).toThrow();
});
