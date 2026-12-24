import { expect, it, vi } from 'vitest';
import type { SettingsStore } from '../../desktop/main/app/settings';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { t } from '../../desktop/shared/locales/town';
import { TownCredentials } from '../../desktop/main/town/credentials';
import { registerTownIpc, type TownIpcOptions } from '../../desktop/main/town/ipc';
import { TownClient } from '../../desktop/shared/town/client';
import { TownLive } from '../../desktop/shared/town/live';
import type { TownAPI } from '../../desktop/shared/town/types';

function fixture(directory?: string) {
  const sender = { beingId: 't_Acorn', generation: 3 };
  const credentials = directory
    ? new TownCredentials(directory, {
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text).reverse(),
        decryptString: (buffer) => buffer.reverse().toString(),
      })
    : { token: '', pending: vi.fn(async () => []), savePending: vi.fn(async () => {}) };
  credentials.token = 'fixture-credential';
  let pending!: NonNullable<TownAPI['pendingTownPosts']>;
  const store = { connectionAllowed: true, connectionRevision: crypto.randomUUID(), approvalRevision: crypto.randomUUID() };
  const live = new TownLive(
    () => credentials.token,
    () => sender.beingId,
    () => {},
  );
  Object.assign(live.state, sender, { phase: 'connected' });
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
  const confirm = vi.fn<TownIpcOptions['confirm']>().mockResolvedValue(true);
  let send!: TownAPI['sendTown'];
  let beforeWrite = () => {};
  const stop = registerTownIpc({
    handle: (name, operation) => {
      if (name === 'beings:town-pending') pending = operation as typeof pending;
      if (name === 'beings:town-send') send = operation as TownAPI['sendTown'];
    },
    confirm,
    exclusive: async (operation) => {
      if (confirm.mock.calls.length) beforeWrite();
      return operation();
    },
    town: new TownClient(
      () => credentials.token,
      fetcher as typeof fetch,
      undefined,
      () => live.state.beingId || '',
    ),
    townLive: live,
    townCredentials: credentials as TownCredentials,
    store: store as SettingsStore,
    secretStorage: {} as TownIpcOptions['secretStorage'],
    getWarning: () => undefined,
    clearWarning: vi.fn(),
    open: vi.fn(),
  });
  const input = {
    kind: 'dm' as const,
    content: '正文\n**完整**',
    recipient: ' t_Maple ',
    replyTo: 'thread_4',
  };
  return {
    sender,
    credentials,
    store,
    live,
    fetcher,
    confirm,
    send,
    input,
    pending,
    stop,
    onCommit: (change: () => void) => {
      beforeWrite = change;
    },
  };
}

it('invalidates an approved post when access changes before submission', async () => {
  const { input, sender, confirm, fetcher, send, store, onCommit } = fixture();
  onCommit(() => { store.approvalRevision = crypto.randomUUID(); });
  expect(await send(input, sender)).toMatchObject({ ok: false });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(fetcher).not.toHaveBeenCalled();
});

it('reviews the complete message, canonical destination and sender once for each write', async () => {
  const { sender, input, send, confirm, fetcher, credentials } = fixture();
  input.content = '界'.repeat(31999) + '尾';
  confirm.mockResolvedValueOnce(false);
  const declined = send(input, sender);
  expect(await send(input, sender)).toMatchObject({ ok: false, code: 'forbidden' });
  expect(await declined).toMatchObject({ ok: false });
  expect(fetcher).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledTimes(1);
  const review = confirm.mock.calls[0][0];
  expect(review).toMatchObject({ scope: 'send', detail: input.content });
  expect(review.title).toContain(sender.beingId);
  expect(review.message).toContain('t_Maple');
  expect(review.message).toContain(input.replyTo);
  expect(JSON.stringify(review)).not.toContain(credentials.token);
  input.content = 'revised';
  expect(await send(input, sender)).toMatchObject({ ok: true });
  expect(confirm.mock.calls[1][0].detail).toBe(input.content);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toEqual({
    recipient: 't_Maple',
    reply_to: input.replyTo,
    content: input.content,
  });
});

it('does not infer a recipient, accept attachments, or substitute the current sender', async () => {
  const { sender, input, send, confirm, fetcher } = fixture();
  for (const invalid of [
    { ...input, recipient: 'Maple' },
    { ...input, attachments: ['one'] },
    { ...input, firesideId: '3' },
  ])
    expect(await send(invalid, sender)).toMatchObject({ ok: false, code: 'format' });
  expect(await send(input, { ...sender, generation: sender.generation - 1 })).toMatchObject({
    ok: false,
    code: 'auth',
  });
  expect(await send(input, { ...sender, beingId: 't_New' })).toMatchObject({
    ok: false,
    code: 'auth',
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  'account',
  'access',
  'token',
  'generation',
  'sync',
  'identity',
  'status',
  'content',
  'recipient',
  'reply',
  'attachment',
])('invalidates a decision when %s changes before commit', async (field) => {
  const { sender, input, send, store, live, credentials, confirm, fetcher, onCommit } = fixture();
  onCommit(() => {
    switch (field) {
      case 'account':
        store.connectionRevision = crypto.randomUUID();
        break;
      case 'access':
        store.connectionAllowed = false;
        break;
      case 'token':
        credentials.token += '-changed';
        break;
      case 'generation':
        live.state.generation++;
        break;
      case 'sync':
        live.state.sync++;
        break;
      case 'identity':
        live.state.beingId = 't_Hazel';
        break;
      case 'status':
        live.state.phase = 'reconnecting';
        break;
      case 'content':
        input.content += '!';
        break;
      case 'recipient':
        input.recipient = 't_Another';
        break;
      case 'reply':
        input.replyTo = 'thread_2';
        break;
      case 'attachment':
        Object.assign(input, { attachment: 'extra' });
        break;
    }
  });
  expect(await send(input, sender)).toMatchObject({ ok: false });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(fetcher).not.toHaveBeenCalled();
});

it('normalizes the room number for review and never resends after a lost response', async () => {
  const { sender, send, confirm, fetcher } = fixture();
  fetcher.mockRejectedValueOnce(new Error('disconnected'));
  const input = { kind: 'fireside' as const, firesideId: '0072', content: 'one post', replyTo: 12 };
  expect(await send(input, sender)).toMatchObject({ ok: false, code: 'network' });
  expect(confirm.mock.calls[0][0].message).toMatch(/72.*12/);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toEqual({
    fireside_id: 72,
    reply_to: 12,
    message: input.content,
  });
});

it('cancels a queued review during teardown even if a late confirmation arrives', async () => {
  const { sender, input, send, stop, confirm, fetcher } = fixture();
  let approve!: (value: boolean) => void;
  confirm.mockReturnValueOnce(
    new Promise((resolve) => {
      approve = resolve;
    }),
  );
  const result = send(input, sender);
  await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
  stop();
  approve(true);
  expect(confirm.mock.calls[0][0].signal.aborted).toBe(true);
  expect(await result).toMatchObject({ ok: false });
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([202, 408, 503])('restores a scoped Town draft after %s without replay', async (status) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'town-drafts-'));
  try {
    const first = fixture(dir);
    first.fetcher.mockResolvedValueOnce(new Response(null, { status }));
    const result = await first.send(first.input, first.sender);
    expect(result).toMatchObject(
      status === 202 ? { ok: true, acceptedOnly: true } : { ok: false, code: 'network' },
    );
    first.stop();
    const [file] = await readdir(dir);
    expect((await readFile(path.join(dir, file))).includes(first.input.content)).toBe(false);
    const { pending, sender, send, confirm, input, fetcher, live } = fixture(dir);
    const drafts = await pending(sender);
    expect(drafts).toMatchObject([{ input }]);
    live.state.beingId = 't_Elm';
    expect(await pending({ ...sender, beingId: live.state.beingId })).toEqual([]);
    live.state.beingId = sender.beingId;
    confirm.mockResolvedValueOnce(false);
    await send({ ...input, content: 'edited' }, sender);
    expect(confirm.mock.calls[0][0].message).toContain(t('sendAgainRisk'));
    expect(fetcher).not.toHaveBeenCalled();
    await send(input, sender);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await pending(sender)).toEqual(drafts);
    expect(await pending(sender, drafts[0].id)).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('blocks outgoing requests when the durable checkpoint fails or the sender changes during it', async () => {
  const { credentials, send, input, sender, fetcher, store } = fixture();
  const save = vi.spyOn(credentials, 'savePending');
  save.mockRejectedValueOnce(new Error('unavailable'));
  expect(await send(input, sender)).toMatchObject({ ok: false, message: t('draftWriteFailed') });
  save.mockImplementationOnce(async () => {
    store.connectionRevision = crypto.randomUUID();
  });
  expect(await send(input, sender)).toMatchObject({ ok: false, code: 'auth' });
  expect(save.mock.calls.at(-1)?.[1]).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
});
