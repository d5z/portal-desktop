import { randomUUID } from 'node:crypto';
import { permissionSubject } from '../portal/service-record';
import type { RegisterHandler } from '../app/ipc';
import { t } from '../../shared/locales/town';
import type { SecretStorage, SettingsStore } from '../app/settings';
import type { TownCredentials } from './credentials';
import { TOWN_ORIGIN, townPostRequest, townRoute, type TownClient } from '../../shared/town/client';
import type { TownLive } from '../../shared/town/live';
import type { TownPost, TownQuery } from '../../shared/town/types';
import { requestTownPairCode } from '../../shared/town/pair-code';
import { validTownIdentity } from '../../shared/town/identity';
import type { ApprovalPrompt } from '../chat/tool-approval';

export interface TownIpcOptions {
  confirm: (prompt: ApprovalPrompt) => Promise<boolean>;
  handle: RegisterHandler;
  exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
  town: TownClient;
  townLive: TownLive;
  townCredentials: TownCredentials;
  store: SettingsStore;
  secretStorage: SecretStorage;
  getWarning: () => string | undefined;
  clearWarning: () => void;
  open: (url: string) => void;
  fetcher?: typeof fetch;
  pairTimeoutMs?: number;
}

export function registerTownIpc(options: TownIpcOptions) {
  const { handle, exclusive, town, townLive, townCredentials, store, secretStorage } = options;
  let pairing: { id: string; controller: AbortController; committing: boolean } | undefined;
  const cancelPairing = (id?: string) => {
    if (!pairing || (id && pairing.id !== id)) return true;
    if (pairing.committing) return false;
    pairing.controller.abort();
    pairing = undefined;
    return true;
  };
  handle('beings:town', async (query: TownQuery) => {
    const generation = townLive.state.generation;
    const result = await town.query(query);
    if (generation !== townLive.state.generation)
      return { ok: false, code: 'auth', message: t('identityChanged') } as const;
    if (result.ok) townLive.remember(query, result.data);
    else if (
      result.code === 'auth' &&
      townCredentials.token &&
      query.kind !== 'my-scrolls' &&
      townRoute(query).private
    )
      townLive.rejectAuth();
    return result;
  });
  handle('beings:town-live', () => townLive.state);
  let sending: AbortController | undefined;
  const restart = () => {
    sending?.abort();
    townLive.restart();
  };
  handle('beings:town-reconnect', restart);
  const postScope = (beingId: string) =>
    JSON.stringify([store.connection ? permissionSubject(store.connection) : null, beingId]);
  handle('beings:town-pending', (sender, dismissId) =>
    exclusive(async () => {
      const { beingId, generation } = townLive.state;
      const revision = store.connectionRevision;
      const current = () =>
        store.connectionAllowed &&
        revision === store.connectionRevision &&
        townCredentials.token &&
        townLive.state.phase === 'connected' &&
        beingId === townLive.state.beingId &&
        generation === townLive.state.generation;
      if (!beingId || sender?.beingId !== beingId || sender.generation !== generation || !current())
        return [];
      const scope = postScope(beingId);
      const drafts = await townCredentials.pending(scope);
      if (!current()) return [];
      if (!dismissId || sending) return drafts;
      const remaining = drafts.filter(({ id }) => id !== dismissId);
      if (remaining.length !== drafts.length) await townCredentials.savePending(scope, remaining);
      return current() ? remaining : [];
    }),
  );
  handle('beings:town-send', async (input: TownPost, sender) => {
    const { beingId, generation, sync } = townLive.state;
    const { token } = townCredentials;
    const { connectionRevision: revision, approvalRevision } = store;
    const current = () =>
      !store.switchingAccess &&
      approvalRevision === store.approvalRevision &&
      store.connectionAllowed &&
      revision === store.connectionRevision &&
      token === townCredentials.token &&
      generation === townLive.state.generation &&
      sync === townLive.state.sync &&
      beingId === townLive.state.beingId &&
      townLive.state.phase === 'connected';
    const changed = { ok: false, code: 'auth', message: t('sendIdentityChanged') } as const;
    if (
      !token ||
      !beingId ||
      sender?.beingId !== beingId ||
      sender.generation !== generation ||
      !current()
    )
      return changed;
    if (sending) return { ok: false, code: 'forbidden', message: t('sendPending') } as const;
    // IPC supplies a private copy. Review the same normalized values as the HTTP writer.
    const { body } = townPostRequest(input, beingId);
    if (
      Object.keys(input).some(
        (key) =>
          !['kind', 'content', 'replyTo'].includes(key) &&
          !(input.kind === 'dm' && key === 'recipient') &&
          !(input.kind === 'fireside' && key === 'firesideId'),
      )
    )
      return { ok: false, code: 'format', message: t('manualSend') } as const;
    if (
      input.kind === 'dm' &&
      (!validTownIdentity(body.recipient) || !body.recipient.startsWith('t_'))
    )
      return { ok: false, code: 'format', message: t('verifyRecipient') } as const;
    const target =
      input.kind === 'dm'
        ? t('sendDirect', { id: String(body.recipient) })
        : input.kind === 'fireside'
          ? t('sendMembers', { id: String(body.fireside_id) })
          : t('sendPublic');
    const reply = body.reply_to === undefined ? '' : t('sendReply', { id: String(body.reply_to) });
    const reviewed = JSON.stringify(input);
    const controller = new AbortController();
    sending = controller;
    try {
      const scope = postScope(beingId);
      const previous = await exclusive(() => townCredentials.pending(scope));
      if (controller.signal.aborted || !current()) return changed;
      const pending = previous.some(({ input: prior }) => {
        if (prior.kind !== input.kind) return false;
        const { body: old } = townPostRequest(prior, beingId);
        return old.recipient === body.recipient && old.fireside_id === body.fireside_id;
      });
      const allowed = await options.confirm({
        scope: 'send',
        title: t('sendFrom', { id: beingId }),
        message: target + reply + (pending ? '\n' + t('sendAgainRisk') : ''),
        detail: input.content,
        signal: controller.signal,
      });
      if (!allowed) return { ok: false, code: 'forbidden', message: t('sendCancelled') } as const;
      return await exclusive(async () => {
        if (controller.signal.aborted || !current()) return changed;
        if (reviewed !== JSON.stringify(input))
          return { ok: false, code: 'forbidden', message: t('sendChanged') } as const;
        const draft = { id: randomUUID(), input: structuredClone(input) };
        try {
          await townCredentials.savePending(scope, [...previous, draft]);
        } catch {
          return { ok: false, code: 'forbidden', message: t('draftWriteFailed') } as const;
        }
        if (controller.signal.aborted || !current() || reviewed !== JSON.stringify(input)) {
          await townCredentials.savePending(scope, previous);
          return changed;
        }
        const result = await town.send(draft.input);
        if (result.ok || result.code !== 'network') {
          // Never clear an earlier uncertain attempt based on a later receipt.
          const remaining = result.acceptedOnly
            ? [...previous, { ...draft, acceptedOnly: true }]
            : previous;
          await townCredentials.savePending(scope, remaining).catch(() => {
            // The durable pre-send copy remains available for manual verification.
          });
        }
        if (!result.ok && result.code === 'auth') townLive.rejectAuth();
        return result;
      });
    } finally {
      sending = undefined;
    }
  });
  handle('beings:town-auth', () => ({
    configured: Boolean(townCredentials.token),
    beingId: townLive.state.beingId,
    pairedBeingId: townCredentials.beingId || undefined,
    display: townCredentials.display || undefined,
    suggestedBeingId: store.settings.being,
    chatBeing: store.connection?.token ? store.connection.being : undefined,
    warning: options.getWarning(),
  }));
  handle('beings:town-pair-cancel', (id: string) => cancelPairing(id));
  handle('beings:town-auto-pair', async (input: { requestId: string; beingId: string }) => {
    const id = input?.requestId;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{16,64}$/.test(id))
      throw new Error(t('invalidPairRequest'));
    if (pairing) throw new Error(t('pairInProgress'));
    const connection = store.connection;
    if (!connection?.token) throw new Error(t('connectFirst'));
    if (input.beingId !== connection.being) throw new Error(t('beingChanged'));
    if (!secretStorage.isEncryptionAvailable()) throw new Error(t('credentialStoreUnavailable'));
    const attempt = { id, controller: new AbortController(), committing: false };
    pairing = attempt;
    const generation = townLive.state.generation;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      attempt.controller.abort();
    }, options.pairTimeoutMs ?? 90_000);
    const current = () => {
      attempt.controller.signal.throwIfAborted();
      if (
        pairing !== attempt ||
        store.connection?.link !== connection.link ||
        townLive.state.generation !== generation
      )
        throw new Error(t('restartPairing'));
    };
    try {
      // Waiting for a Being must not hold the application's mutation queue.
      const code = await requestTownPairCode(
        connection,
        id,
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
        await townCredentials.save(paired.token, paired.beingId, paired.display);
        options.clearWarning();
        restart();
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
  handle('beings:town-pair', (input: { beingId: string; code: string }) =>
    exclusive(async () => {
      cancelPairing();
      if (!secretStorage.isEncryptionAvailable()) throw new Error(t('credentialStoreUnavailable'));
      const paired = await town.pair(input);
      await townCredentials.save(paired.token, paired.beingId, paired.display);
      options.clearWarning();
      restart();
    }),
  );
  handle('beings:town-token', (token: string) =>
    exclusive(async () => {
      cancelPairing();
      await townCredentials.save(token);
      options.clearWarning();
      restart();
    }),
  );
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
    sending?.abort();
    cancelPairing();
  };
}
