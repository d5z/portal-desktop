import { fixtureKeyring, writeLegacy } from './credential-store';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { MutationQueue } from '../../desktop/main/app/mutations';
import { homeSessionFile } from '../../desktop/main/app/profile';
import type { SettingsStore } from '../../desktop/main/app/settings';
import { homeConnection, type Connection } from '../../desktop/main/chat/connection';
import { installHomeBeingConnection } from '../../desktop/main/home/being-connection';
import { HomeClient } from '../../desktop/main/home/client';
import { HomeService } from '../../desktop/main/home/service';
import { TownCredentials } from '../../desktop/main/town/credentials';
import { createDesktopTown } from '../../desktop/main/town/desktop';
import { ENVIRONMENT } from '../../desktop/shared/environment';
const { keyring } = fixtureKeyring();

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (b: Buffer) => b.reverse().toString(),
};
const binding = {
  status: 'ready',
  endpoint: 'https://heart.test/willow',
  heart_being_id: 'willow',
  auth_mode: 'loom_token',
  credential: 'fixture-loom-first',
};
const owner = { environment: ENVIRONMENT, accountId: 'owner', endpoint: binding.endpoint };
const token = 'fixture-private-town-token';

it.each(['verified', 'failed refresh', 'unbound'])(
  'keeps a legacy pairing through Home key refresh and clears it on logout (%s)',
  async (scenario) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'town-home-'));
    const log = new ClientErrorLog(directory);
    const other = new TownCredentials(directory, storage, { ...owner, accountId: 'other' }, keyring);
    const queue = new MutationQueue();
    let town: Awaited<ReturnType<typeof createDesktopTown>>;
    try {
      await other.save('other-account-town-token');
      await writeLegacy(directory, storage, token, 't_Willow', 'Willow');
      const session = {
        version: 1,
        tokens: { subject: owner.accountId, access: 'access', refresh: 'refresh', expires: 0 },
      };
      await writeFile(
        path.join(directory, homeSessionFile),
        JSON.stringify({
          credential: storage.encryptString(JSON.stringify(session)).toString('base64'),
        }),
      );
      let credential = binding.credential;
      let verifyHome!: () => void;
      const pendingHeart = new Promise<void>((resolve) => {
        verifyHome = resolve;
      });
      const client = new HomeClient(directory, storage, vi.fn(), async (url) => {
        const route = new URL(String(url)).pathname;
        if (route.endsWith('/native/oauth/token'))
          return Response.json({
            access_token: 'fixture-access',
            token_type: 'Bearer',
            expires_in: 3600,
            being_connection: { ...binding, credential },
          });
        if (route.endsWith('/native/oauth/revoke')) return new Response(null, { status: 204 });
        if (route.endsWith('/v1/me'))
          return Response.json({
            user: { id: 'owner' },
            being: { id: 'profile', being_id: 'profile-being' },
          });
        if (route.endsWith('/eligibility'))
          return Response.json({ state: 'active', can_redeem: false });
        if (route.endsWith('/onboarding'))
          return Response.json({ status: 'linked', being_id: 'profile-being' });
        if (route.endsWith('/first-use'))
          return Response.json({ version: '1', being_id: 'profile-being', requires_read: false });
        if (route.endsWith('/heart')) {
          if (credential !== binding.credential) await pendingHeart;
          return Response.json({
            configured: true,
            origin: 'https://heart.test',
            heart_being_id: 'willow',
          });
        }
        throw new Error('Unexpected Home route');
      });
      await client.load();
      let saved: Connection | null = homeConnection(binding, 'owner')!;
      const store = {
        connectionAllowed: false,
        settings: { being: 'willow' },
        get savedConnection() {
          return saved;
        },
        get connection(): Connection | null {
          return this.connectionAllowed ? saved : null;
        },
        forgetConnection: async () => {
          saved = null;
        },
        save: async (_settings: unknown, _persist: boolean, next: Connection) => {
          saved = next;
        },
      };
      const fetcher = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/client/stream' && url.searchParams.get('token') === token) {
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    'event: hello\ndata: {"anonymous":false,"town_id":"t_Willow","token_kind":"client"}\n\n',
                  ),
                );
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        if (
          url.pathname === '/api/messages' &&
          new Headers(init?.headers).get('authorization') === 'Bearer ' + token
        )
          return Response.json({ messages: [] });
        throw new Error('Unexpected Town request');
      });
      const settings = store as unknown as SettingsStore;
      town = await createDesktopTown({
        currentScene: () => undefined,
        keyring,
        directory,
        secretStorage: storage,
        store: settings,
        legacyConnection: settings.savedConnection,
        accountId: () => client.accountId,
        errorLog: log,
        fetcher,
        publish: vi.fn(),
        notify: vi.fn(),
        open: vi.fn(),
      });
      const handlers = new Map<string, (...args: any[]) => any>();
      town!.registerIpc((name, handler) => {
        handlers.set(name, handler);
      }, queue.run);
      const inbox = () => handlers.get('beings:town')!({ kind: 'inbox' });
      const home = new HomeService(
        client,
        { open: vi.fn(), close: vi.fn() },
        () => saved,
        (state) => {
          store.connectionAllowed = state.desktopAccess === 'linked';
          void town!.connectionChanged(state.desktopAccess);
        },
      );
      let resume!: () => void;
      let verifying = false;
      const wait = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const restore = installHomeBeingConnection(client, home, settings, {
        exclusive: queue.run,
        logoutTown: town!.logout,
        fetch: async () => {
          if (credential === 'fixture-loom-unavailable') throw new Error('offline');
          if (credential !== binding.credential) {
            verifying = true;
            await wait;
          }
          return Response.json({ being_name: 'Willow' });
        },
      });
      expect(await inbox()).toMatchObject({ code: 'restoring' });
      expect(fetcher).not.toHaveBeenCalled();
      restore();
      await vi.waitFor(() => expect(town!.live.state.phase).toBe('connected'));
      expect(await inbox()).toMatchObject({ ok: true });
      credential = 'fixture-loom-replacement';
      await client.refreshBeingConnection();
      expect(town!.live.state.phase).toBe('restoring');
      expect(store.savedConnection?.token).toBe(binding.credential);
      expect(await inbox()).toMatchObject({ code: 'restoring' });
      verifyHome();
      await vi.waitFor(() => expect(verifying).toBe(true));
      expect(handlers.get('beings:town-auth')!()).toEqual({ configured: false, restoring: true });
      expect(await inbox()).toMatchObject({ code: 'restoring' });
      expect(fetcher).toHaveBeenCalledTimes(2);
      resume();
      await vi.waitFor(() => expect(town!.live.state.phase).toBe('connected'));
      expect(store.connection?.token).toBe(credential);
      expect(await inbox()).toMatchObject({ ok: true });
      expect(fetcher).toHaveBeenCalledTimes(4);
      const original = new TownCredentials(directory, storage, owner, keyring);
      await original.load();
      expect(original.token).toBe(token);
      if (scenario === 'failed refresh') {
        credential = 'fixture-loom-unavailable';
        await client.refreshBeingConnection();
        await vi.waitFor(() => expect(home.state.beingConnection).toBe('unavailable'));
        // Persisted ownership survives a restart. The old key stays inaccessible.
        expect(store.savedConnection?.endpoint).toBe(binding.endpoint);
        expect(store.connection).toBeNull();
        expect(await inbox()).toMatchObject({ code: 'restoring' });
        await original.load();
        expect(original.token).toBe(token);
      }
      if (scenario === 'unbound') {
        let release!: () => void;
        const waitForSettings = new Promise<void>((resolve) => {
          release = resolve;
        });
        const settingsWrite = queue.run(() => waitForSettings);
        try {
          client.onBeingConnection!({ status: 'not_bound' }, client.sessionVersion);
          expect(town!.live.state.phase).toBe('restoring');
          expect(await inbox()).toMatchObject({ code: 'restoring' });
          expect(fetcher).toHaveBeenCalledTimes(4);
        } finally {
          release();
          await settingsWrite;
          await queue.revision;
        }
      }
      await queue.run(() => home.action('logout'));
      await original.load();
      await other.load();
      expect(original.token).toBe('');
      expect(other.token).toBe('other-account-town-token');
      expect(await inbox()).toMatchObject({ code: 'restoring' });
      expect(fetcher).toHaveBeenCalledTimes(4);
    } finally {
      town?.dispose();
      await log.flush();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.each(['other environment', 'manual Home link', 'explicit unpair'])(
  'recovers a legacy pairing only after verifying the owner (%s)',
  async (scenario) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'town-upgrade-'));
    const log = new ClientErrorLog(directory);
    const saved = homeConnection(binding, owner.accountId)!;
    const manual = scenario === 'manual Home link';
    let accountId = manual ? owner.accountId : 'other';
    let readable = false;
    const store = {
      connectionAllowed: !manual,
      connection: homeConnection(binding, accountId)!,
      settings: {},
    };
    const fetcher = vi.fn<typeof fetch>(
      (_, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    let town: Awaited<ReturnType<typeof createDesktopTown>>;
    try {
      await writeLegacy(directory, storage, token, 't_Willow');
      town = await createDesktopTown({
        currentScene: () => undefined,
        keyring,
        directory,
        legacyConnection: manual ? { ...saved, homeAccountId: undefined } : saved,
        store: store as unknown as SettingsStore,
        accountId: () => accountId,
        errorLog: log,
        fetcher,
        publish: vi.fn(),
        notify: vi.fn(),
        open: vi.fn(),
        secretStorage: {
          ...storage,
          decryptString(value) {
            if (!readable) throw new Error('locked');
            return storage.decryptString(value);
          },
        },
      });
      const handlers = new Map<string, (...args: any[]) => any>();
      town!.registerIpc((name, handler) => {
        handlers.set(name, handler);
      }, new MutationQueue().run);
      expect(town!.live.state.phase).toBe(manual ? 'restoring' : 'unpaired');
      store.connectionAllowed = false;
      await town!.connectionChanged('home');
      expect(town!.live.state.waitingFor).toBe('being');
      await expect(handlers.get('beings:town-token')!('')).rejects.toThrow();
      accountId = owner.accountId;
      store.connection = saved;
      store.connectionAllowed = true;
      await town!.connectionChanged('linked');
      expect(town!.live.state.waitingFor).toBe('storage');
      expect(await town!.client.query({ kind: 'inbox' })).toMatchObject({ code: 'restoring' });
      expect(fetcher).not.toHaveBeenCalled();
      await expect(handlers.get('beings:town-token')!('fixture-replacement-token')).rejects.toThrow();
      if (scenario === 'explicit unpair') {
        const other = new TownCredentials(directory, storage, { ...owner, endpoint: 'https://heart.test/river' }, keyring);
        await other.save('fixture-other-town-token');
        await handlers.get('beings:town-token')!('');
        expect(town!.live.state.phase).toBe('unpaired');
        expect(await town!.client.query({ kind: 'inbox' })).toMatchObject({ code: 'unpaired' });
        expect(fetcher).not.toHaveBeenCalled();
        const cleared = new TownCredentials(directory, storage, owner, keyring);
        await cleared.load();
        expect(cleared.token).toBe('');
        await other.load();
        expect(other.token).toBe('fixture-other-town-token');
        return;
      }
      readable = true;
      await handlers.get('beings:town-reconnect')!();
      expect(town!.credentials?.token).toBe(token);
      expect(town!.live.state.phase).toBe('connecting');
      expect(fetcher).toHaveBeenCalledOnce();
      await handlers.get('beings:town-token')!('');
      const restored = new TownCredentials(directory, storage, owner, keyring);
      await restored.load();
      expect(restored.token).toBe('');
    } finally {
      town?.dispose();
      await log.flush();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
