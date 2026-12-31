import { t } from './locales';
import type { ChatScene } from '../desktop/shared/chat/scenes';
import { TownClient, TOWN_ORIGIN, requiresTownAuth } from '../desktop/shared/town/client';
import { TownLive } from '../desktop/shared/town/live';
import { townDisplayName } from '../desktop/shared/town/identity';
import type { TownServices, TownLiveState } from '../desktop/shared/town/types';
import { readConnection, deploymentConnection, type WebConnection } from './connection';
import { WebTownPairing } from './auto-pair';
import { readCredential, writeCredential } from './credential-storage';
import {
  loadTownConnection,
  townRequestURL,
  townCredentialKey,
  pairingPrompt,
  type TownConnection,
} from './town-connection';

const KEY = 'town-web:town';
type Credential = { token: string; beingId: string; display: string };
const empty = (): Credential => ({ token: '', beingId: '', display: '' });

function currentPairing(key: string) {
  const saved = readCredential(key) as Credential | null;
  if (saved) return saved;
  // readCredential returns null for both an absent key and an explicit disconnect.
  // Only an absent key can inherit an older pairing.
  try {
    return localStorage.getItem(key) === 'null' ? empty() : null;
  } catch {
    return null;
  }
}

// The phone layout does not start Town. Only use a saved pairing for this Being.
export function savedTownName(target: TownConnection, connection: WebConnection) {
  const saved = readCredential(
    townCredentialKey(target, connection.endpoint),
  ) as Partial<Credential> | null;
  return saved?.beingId === connection.name && saved.token
    ? townDisplayName(saved.display, connection.name)
    : '';
}

export function createTownAPI(
  account?: WebConnection,
  currentScene: () => ChatScene | undefined = () => undefined,
): { api: TownServices; dispose(): void } {
  const owner = account ?? readConnection();
  const chatConnection = () => {
    if (account?.portalFetch) return account;
    const saved = readConnection();
    return saved?.endpoint === owner?.endpoint ? saved : null;
  };
  let credential = empty();
  let storageKey = KEY;
  let disposed = false;
  const connection = loadTownConnection();
  const listeners = new Set<(state: TownLiveState) => void>();
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== TOWN_ORIGIN) throw new Error(t('invalidTownAddress'));
    const target = await connection;
    init?.signal?.throwIfAborted();
    if (disposed) throw new Error(t('townConnectionClosed'));
    return fetch(townRequestURL(target, url.pathname + url.search), {
      ...init,
      credentials: 'omit',
    });
  };
  const client = new TownClient(
    () => credential.token,
    transport,
    TOWN_ORIGIN,
    () => live.state.beingId || credential.beingId,
  );
  const live = new TownLive(
    () => credential.token,
    () => credential.beingId,
    (state) => listeners.forEach((listener) => listener(state)),
    transport,
    TOWN_ORIGIN,
    () => credential.display,
  );
  const save = (next: Credential) => {
    if (disposed) throw new Error(t('townConnectionClosed'));
    writeCredential(storageKey, next.token ? next : null);
    client.clearCache();
    credential = next;
    live.restart();
  };
  const pairing = new WebTownPairing({
    prompt: async () => pairingPrompt(await connection),
    connection: chatConnection,
    currentScene,
    resolve: deploymentConnection,
    generation: () => live.state.generation,
    pair: (input, signal) => client.pair(input, signal),
    save: (result) => save({ ...result, display: result.display || '' }),
  });
  const unavailable = async (): Promise<never> => {
    throw new Error(t('useTheDesktopAppToManage'));
  };
  const open = async (value = TOWN_ORIGIN) => {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error(t('unsupportedLink'));
    window.open(url.href, '_blank', 'noopener,noreferrer');
  };
  const api: TownServices = {
    town: async (query) => {
      await ready;
      const generation = live.state.generation;
      const result = await client.query(query);
      if (generation !== live.state.generation)
        return {
          ok: false,
          code: 'auth',
          message: t('identityChanged'),
        };
      if (result.ok) live.remember(query, result.data);
      else if (
        result.code === 'auth' &&
        credential.token &&
        result.authReason !== 'missing' &&
        (requiresTownAuth(query) || query.kind === 'scroll')
      )
        live.rejectAuth(result.traceId, result.authReason);
      return result;
    },
    sendTown: async (input) => {
      await ready;
      const generation = live.state.generation;
      const result = await client.send(input);
      if (generation !== live.state.generation)
        return { ok: false, code: 'auth', message: t('identityChanged') };
      if (!result.ok && result.code === 'auth' && result.authReason !== 'missing')
        live.rejectAuth(result.traceId, result.authReason);
      return result;
    },
    townLive: async () => {
      await ready;
      return live.state;
    },
    onTownLive: (callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    reconnectTown: async () => live.restart(),
    townAuth: async () => {
      await ready;
      const chat = chatConnection();
      const chatBeing = chat?.beingId ?? chat?.name;
      return {
        configured: Boolean(credential.token),
        beingId: live.state.beingId || credential.beingId,
        display: live.state.display || credential.display,
        chatBeing,
        suggestedBeingId: chatBeing,
      };
    },
    pairTown: async (input) => {
      pairing.cancel();
      await ready;
      const generation = live.state.generation;
      const result = await client.pair(input);
      if (disposed || generation !== live.state.generation)
        throw new Error(t('yourTownIdentityChangedPairAgain'));
      save({ ...result, display: result.display || '' });
    },
    saveTownToken: async (token) => {
      await ready;
      if (token && !/^[a-zA-Z0-9._~-]{16,2048}$/.test(token))
        throw new Error(t('enterAValidTownCredential'));
      pairing.cancel();
      save({ ...empty(), token });
    },
    autoPairTown: async (input) => {
      await ready;
      return pairing.start(input);
    },
    cancelTownPair: async (id) => pairing.cancel(id),
    copyText: (text) => navigator.clipboard.writeText(text),
    openBrowser: open,
    openTownLink: async (route) => open(new URL(route, (await connection).townOrigin).href),
    localKits: async () => ({ directory: '', enabled: false, kits: [] }),
    deleteKit: unavailable,
    importKit: unavailable,
    prepareKit: unavailable,
    installKit: unavailable,
    discardKit: async () => {},
    openKits: unavailable,
  };
  const ready = connection.then((target) => {
    if (disposed) return;
    // Portal endpoints contain the account and Being. Direct links use their
    // normalized endpoint, so refreshing the chat token preserves the pairing.
    storageKey = townCredentialKey(target, owner?.endpoint);
    try {
      // A Being name alone cannot identify the endpoint of an older shared
      // pairing. Only the standalone same-origin gateway can inherit its key.
      const saved = currentPairing(storageKey);
      const legacy =
        !owner && target.townOrigin === TOWN_ORIGIN && target.apiBase === location.origin;
      const restored = saved ?? (legacy ? (readCredential(KEY) as Credential | null) : null);
      if (
        restored &&
        ['token', 'beingId', 'display'].every(
          (key) => typeof restored[key as keyof Credential] === 'string',
        )
      ) {
        credential = restored;
        if (!saved) {
          writeCredential(storageKey, restored);
          writeCredential(KEY, null);
        }
      }
    } catch {
      /* No saved connection. */
    }
    live.restart();
  });
  // Individual API calls surface initialization errors through the existing UI.
  void ready.catch(() => {});
  return {
    api,
    dispose: () => {
      disposed = true;
      pairing.cancel();
      client.clearCache();
      live.dispose();
      listeners.clear();
    },
  };
}
