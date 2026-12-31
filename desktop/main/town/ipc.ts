import type { ChatScene } from '../../shared/chat/scenes';
import type { RegisterHandler } from '../app/ipc';
import { t } from '../../shared/locales/town';
import type { SecretStorage, SettingsStore } from '../app/settings';
import type { TownCredentials } from './credentials';
import { TOWN_ORIGIN, requiresTownAuth, type TownClient } from '../../shared/town/client';
import type { TownLive } from '../../shared/town/live';
import type { TownPost, TownQuery } from '../../shared/town/types';
import { requestTownPairCode } from '../../shared/town/pair-code';

export interface TownIpcOptions {
  handle: RegisterHandler;
  exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
  town: TownClient;
  currentScene(): ChatScene | undefined;
  townLive: TownLive;
  retryCredentials?(): Promise<void>;
  clearUnreadableCredentials?(): Promise<void>;
  readonly townCredentials?: TownCredentials;
  store: SettingsStore;
  secretStorage: SecretStorage;
  getWarning: () => string | undefined;
  clearWarning: () => void;
  open: (url: string) => void;
  fetcher?: typeof fetch;
  pairTimeoutMs?: number;
}

export function registerTownIpc(options: TownIpcOptions) {
  const { handle, exclusive, town, townLive, store, secretStorage } = options;
  let pairing: { id: string; controller: AbortController; committing: boolean } | undefined;
  const cancelPairing = (id?: string) => {
    if (!pairing || (id && pairing.id !== id)) return true;
    if (pairing.committing) return false;
    pairing.controller.abort();
    pairing = undefined;
    return true;
  };
  function writableCredentials(generation: number) {
    if (generation !== townLive.state.generation) throw new Error(t('restartPairing'));
    if (!options.townCredentials || store.connectionAllowed === false)
      throw new Error(t('restoringConnection'));
    return options.townCredentials;
  }
  function pairingSaved(generation: number) {
    writableCredentials(generation);
    town.clearCache();
    options.clearWarning();
    townLive.restart();
  }
  handle('beings:town', async (query: TownQuery) => {
    const generation = townLive.state.generation;
    const result = await town.query(query);
    if (generation !== townLive.state.generation)
      return { ok: false, code: 'auth', message: t('identityChanged') } as const;
    if (!result.ok && result.code === 'unpaired') {
      const warning = options.getWarning();
      if (warning) return { ...result, message: warning };
    }
    if (result.ok) townLive.remember(query, result.data);
    else if (
      result.code === 'auth' &&
      result.authReason !== 'missing' &&
      options.townCredentials?.token &&
      (requiresTownAuth(query) || query.kind === 'scroll')
    )
      townLive.rejectAuth(result.traceId, result.authReason);
    return result;
  });
  handle('beings:town-live', () => townLive.state);
  handle('beings:town-reconnect', () => {
    if (options.townCredentials) townLive.restart();
    else if (options.retryCredentials) return exclusive(options.retryCredentials);
  });
  handle('beings:town-send', (input: TownPost) => {
    const generation = townLive.state.generation;
    return exclusive(async () => {
      if (townLive.state.phase === 'restoring')
        return { ok: false, code: 'restoring', message: t('restoringConnection') };
      if (!options.townCredentials?.token)
        return { ok: false, code: 'unpaired', message: t('unpaired') };
      if (
        generation !== townLive.state.generation ||
        townLive.state.phase !== 'connected' ||
        !townLive.state.beingId
      )
        return { ok: false, code: 'auth', message: t('sendIdentityChanged') };
      const result = await town.send(input);
      if (generation !== townLive.state.generation)
        return { ok: false, code: 'auth', message: t('sendIdentityChanged') };
      if (!result.ok && result.code === 'auth' && result.authReason !== 'missing')
        townLive.rejectAuth(result.traceId, result.authReason);
      return result;
    });
  });
  handle('beings:town-auth', () => {
    const credentials = options.townCredentials;
    if (!credentials) return { configured: false, restoring: true };
    return {
      configured: Boolean(credentials.token),
      beingId: townLive.state.beingId,
      pairedBeingId: credentials.beingId || undefined,
      display: credentials.display || undefined,
      suggestedBeingId: store.settings.being,
      chatBeing: store.connection?.token ? store.connection.being : undefined,
      warning: options.getWarning(),
    };
  });
  handle('beings:town-pair-cancel', (id: string) => cancelPairing(id));
  handle('beings:town-auto-pair', async (input: { requestId: string; beingId: string }) => {
    const id = input?.requestId;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{16,64}$/.test(id))
      throw new Error(t('invalidPairRequest'));
    if (pairing) throw new Error(t('pairInProgress'));
    const generation = townLive.state.generation;
    const credentials = writableCredentials(generation);
    const connection = store.connection;
    if (!connection?.token) throw new Error(t('connectFirst'));
    if (input.beingId !== connection.being) throw new Error(t('beingChanged'));
    if (!secretStorage.isEncryptionAvailable()) throw new Error(t('credentialStoreUnavailable'));
    const scene = options.currentScene();
    const attempt = { id, controller: new AbortController(), committing: false };
    pairing = attempt;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      attempt.controller.abort();
    }, options.pairTimeoutMs ?? 90_000);
    const current = () => {
      attempt.controller.signal.throwIfAborted();
      if (
        pairing !== attempt ||
        options.currentScene()?.scene_id !== scene?.scene_id ||
        store.connection?.link !== connection.link ||
        townLive.state.generation !== generation
      )
        throw new Error(t('restartPairing'));
    };
    try {
      // Waiting for a Being must not hold the application's mutation queue.
      const code = await requestTownPairCode(
        connection,
        scene,
        attempt.controller.signal,
        options.fetcher,
      );
      current();
      const paired = await town.pair(
        { beingId: connection.being, code },
        attempt.controller.signal,
      );
      current();
      await exclusive(async () => {
        current();
        // Once the atomic local save begins, complete it before other changes.
        attempt.committing = true;
        clearTimeout(timer);
        await credentials.save(paired.token, paired.beingId, paired.display);
        pairingSaved(generation);
      });
    } catch (error) {
      if (timedOut) throw new Error(t('pairTimeout'));
      if (attempt.controller.signal.aborted) throw new Error(t('pairCanceled'));
      throw error;
    } finally {
      clearTimeout(timer);
      attempt.controller.abort();
      if (pairing === attempt) pairing = undefined;
    }
  });
  handle('beings:town-pair', (input: { beingId: string; code: string }) => {
    const generation = townLive.state.generation;
    return exclusive(async () => {
      const credentials = writableCredentials(generation);
      cancelPairing();
      if (!secretStorage.isEncryptionAvailable()) throw new Error(t('credentialStoreUnavailable'));
      const paired = await town.pair(input);
      writableCredentials(generation);
      await credentials.save(paired.token, paired.beingId, paired.display);
      pairingSaved(generation);
    });
  });
  handle('beings:town-token', (token: string) => {
    const generation = townLive.state.generation;
    return exclusive(async () => {
      if (token === '' && !options.townCredentials && options.clearUnreadableCredentials) {
        if (townLive.state.generation !== generation) throw new Error(t('restartPairing'));
        await options.clearUnreadableCredentials();
      } else {
        const credentials = writableCredentials(generation);
        cancelPairing();
        if (token === '') await credentials.clear();
        else await credentials.save(token);
      }
      pairingSaved(generation);
    });
  });
  handle('beings:town-open', async (route: string) => {
    if (
      typeof route !== 'string' ||
      !/^\/(?:grove|api\/(?:[a-z]+\/help|announcements\/[a-zA-Z0-9_-]{1,160}|grove\/[a-zA-Z0-9_-]+\/download)|(?:embers|scrolls|seeds)\/[a-zA-Z0-9_-]{1,160})?$/.test(
        route,
      )
    )
      throw new Error(t('unsupportedLink'));
    options.open(TOWN_ORIGIN + route);
  });
  return () => {
    cancelPairing();
  };
}
