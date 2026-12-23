import { afterEach, expect, test, vi } from 'vitest';
import { independentAccess, usableAccount } from '../../desktop/renderer/connectors/models/catalog';
import type { HomeConnectorInstallation } from '../../desktop/shared/home/api';
import { ConnectorSession } from '../../desktop/renderer/connectors/runtime/connector-session';
import type { HomeConnectorAPI, HomeConnectorEnableState } from '../../desktop/shared/home/api';

const waiting: HomeConnectorEnableState = {
  id: 'mail-auth',
  release_id: 'mail',
  connection_id: 'mail-account',
  installation_id: null,
  status: 'awaiting_account',
};
const key = 'portal.home.connector.intent.' + waiting.id;
const account = {
  id: 'mail-account',
  auth_type: 'oauth2',
  grant_revoked: false,
  installation_ids: ['install'],
  requires_adoption: false,
  status: 'ready',
  usable: true,
};
const context = { session: 1, endpoint: 'https://home.test', account: 'a', canWriteFiles: false };

afterEach(() => vi.unstubAllGlobals());

test('a Being access write must isolate one account and its live installation', () => {
  const install = { id: 'install', desired_state: 'enabled', status: 'ready' } as HomeConnectorInstallation;
  const other = { ...account, id: 'other', installation_ids: ['second'] };
  expect(independentAccess(account, [account, other], [install])).toBe(true);
  expect(independentAccess(account, [account, { ...other, installation_ids: ['install'] }], [install])).toBe(false);
  const multiple = { ...account, installation_ids: ['second', 'install'] };
  expect(independentAccess(multiple, [multiple], [install])).toBe(false);
  expect(independentAccess(multiple, [multiple], [install, { ...install, id: 'second' }])).toBe(false);
  expect(independentAccess(account, [account], [{ ...install, desired_state: 'removed' }])).toBe(false);
  expect(usableAccount(account, install)).toBe(true);
  for (const change of [{ grant_revoked: true }, { requires_adoption: true }, { usable: false }, { status: 'reauth_required' }])
    expect(usableAccount({ ...account, ...change }, install)).toBe(false);
  expect(usableAccount(account, { ...install, desired_state: 'disabled' })).toBe(false);
});

test('reconnecting an installation preserves the Being permission', async () => {
  const setBeingAccess = vi.fn();
  const lifecycle = vi.fn().mockResolvedValue({ accepted: true });
  const session = new ConnectorSession({
    installation: async () => ({desired_state: 'disabled', revision: 7}),
    beingAccess: async () => ({enabled: false, revision: 1}),
    lifecycle, setBeingAccess,
  } as unknown as HomeConnectorAPI, undefined, new Map());
  await session.restoreConnection('install');
  expect(lifecycle).toHaveBeenCalledWith('install', 'enable', 7, expect.any(String));
  expect(setBeingAccess).not.toHaveBeenCalled();
});

test('a late restore cannot put a cancelled authorization back into polling or storage', async () => {
  const saved: Record<string, string> = { [key]: waiting.id };
  vi.stubGlobal(
    'localStorage',
    Object.assign(saved, {
      getItem: (key: string) => saved[key],
      setItem: (key: string, value: string) => {
        saved[key] = value;
      },
      removeItem: (key: string) => {
        delete saved[key];
      },
    }),
  );
  let resolveRead!: (value: HomeConnectorEnableState) => void;
  const read = new Promise<HomeConnectorEnableState>((resolve) => {
    resolveRead = resolve;
  });
  const state = vi.fn().mockReturnValueOnce(read).mockResolvedValue(waiting);
  const cancel = vi.fn().mockResolvedValue({ ...waiting, status: 'cancelled' });
  const session = new ConnectorSession(
    { state, cancel } as unknown as HomeConnectorAPI,
    undefined,
    new Map(),
  );

  const restoring = session.restore();
  await session.cancel(waiting.id);
  resolveRead(waiting);
  await restoring;
  expect(session.forRelease(waiting.release_id)).toBeUndefined();
  expect(saved[key]).toBeUndefined();
});

test('leaving settings stops queued polling and keeps authorization IDs for the next visit', async () => {
  const removeItem = vi.fn();
  vi.stubGlobal('localStorage', { setItem: vi.fn(), removeItem });
  const confirm = vi.fn(async (id: string) => ({ ...waiting, id }));
  const advance = vi.fn(async (id: string) => ({ ...waiting, id, status: 'ready' }));
  const session = new ConnectorSession(
    { confirm, advance } as unknown as HomeConnectorAPI,
    undefined,
    new Map(),
  );
  await session.confirm('first', {}, false);
  await session.confirm('second', {}, false);
  const publish = vi.fn();
  const poll = session.synchronize(false, publish, vi.fn());
  session.clear();
  await poll;

  expect(advance).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
  expect(removeItem).not.toHaveBeenCalled();
});

test('a late confirmation cannot restore chat authorization or polling after a session change', async () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { setItem });
  const intents = new Map();
  const session = new ConnectorSession(
    {} as HomeConnectorAPI,
    { context: vi.fn(), request: vi.fn().mockResolvedValue(waiting) },
    intents,
  );
  const confirmation = session.confirm(waiting.id, {}, false, {
    key: 'chat-action',
    context,
    action: {
      kind: 'reauthorize',
      releaseId: waiting.release_id,
      connectionId: account.id,
      reference: 'chat-action',
      expires_at: '2030-01-01T00:00:00Z',
    },
    detail: { name: 'Mail', accounts: [], methods: [], skills: [] },
  });
  session.clear();
  await expect(confirmation).rejects.toMatchObject({ name: 'AbortError' });
  expect(intents.size).toBe(0);
  expect(session.forRelease(waiting.release_id)).toBeUndefined();
  expect(setItem).not.toHaveBeenCalled();
});

test('restoring an installation cannot grant access to a different Being after enable', async () => {
  const setBeingAccess = vi.fn();
  const lifecycle = vi.fn(async () => {
    session.clear();
    return { accepted: true };
  });
  const session = new ConnectorSession(
    {
      installation: async () => ({ desired_state: 'disabled', revision: 1 }),
      beingAccess: async () => ({ enabled: false, revision: 0 }),
      lifecycle,
      setBeingAccess,
    } as unknown as HomeConnectorAPI,
    undefined,
    new Map(),
  );
  await expect(session.restoreConnection('install')).rejects.toMatchObject({ name: 'AbortError' });
  expect(lifecycle).toHaveBeenCalledOnce();
  expect(setBeingAccess).not.toHaveBeenCalled();
});

test('a session change stops a queued cancellation before reading the next account', async () => {
  const state = vi.fn().mockResolvedValue(waiting);
  const session = new ConnectorSession(
    { state, cancel: vi.fn() } as unknown as HomeConnectorAPI,
    undefined,
    new Map(),
  );
  const cancellation = session.cancel(waiting.id);
  session.clear();
  await expect(cancellation).rejects.toMatchObject({ name: 'AbortError' });
  expect(state).not.toHaveBeenCalled();
});

test('a session change during installation lookup stops uninstall and account removal', async () => {
  const lifecycle = vi.fn().mockResolvedValue({ accepted: true });
  const removeAccount = vi.fn();
  const session = new ConnectorSession(
    {
      installation: async () => {
        session.clear();
        return { desired_state: 'enabled', revision: 1 };
      },
      lifecycle,
      removeAccount,
    } as unknown as HomeConnectorAPI,
    undefined,
    new Map(),
  );
  const removal = session.removeAccounts(waiting.release_id, [account]);
  await expect(removal).rejects.toMatchObject({ name: 'AbortError' });
  expect(lifecycle).not.toHaveBeenCalled();
  expect(removeAccount).not.toHaveBeenCalled();
});

test('leaving a replacement flow during lookup prevents uninstalling the old account', async () => {
  const request = vi.fn().mockResolvedValue({ desired_state: 'enabled', revision: 1 });
  const session = new ConnectorSession(
    {} as HomeConnectorAPI,
    { context: vi.fn(), request },
    new Map(),
  );
  let current = true;
  const removal = session.removeReplacedAccount(
    context,
    waiting.release_id,
    account,
    () => current,
  );
  current = false;
  await removal;
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith(context, '/v1/me/kit-installations/install');
});
