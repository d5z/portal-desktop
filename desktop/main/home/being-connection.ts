import { matchesHomeHeart, type HomeHeart } from '../../shared/home/api';
import { homeConnection, supportsHomePortal, type Connection } from '../chat/connection';
import { verifyBeingConnection } from '../chat/ready';
import { MutationQueue, type Exclusive } from '../app/mutations';
import type { SettingsStore } from '../app/settings';
import type { HomeClient } from './client';
import type { HomeService } from './service';

export function installHomeBeingConnection(
  homeClient: HomeClient,
  home: HomeService,
  store: SettingsStore,
  options: {
    exclusive?: Exclusive;
    fetch: typeof fetch;
    startPortal?(connection: Connection): Promise<void>;
    stopPortal?(logoutConnection?: Connection): Promise<void>;
    logoutTown?(accountId: string, connection: Connection | null): Promise<void>;
  },
) {
  let epoch = 0;
  let active: Connection | undefined;
  let portalReady = false;
  const clearConnection = async (logoutConnection?: Connection) => {
    active = undefined;
    portalReady = false;
    const forgotten = store.forgetConnection();
    home.contextChanged();
    await Promise.all([forgotten, options.stopPortal?.(logoutConnection)]);
  };
  // Switching bindings and refreshing the Heart credential only suspend Town.
  home.clearDesktopConnection = async (accountId) => {
    const connection = store.savedConnection;
    await Promise.all([
      clearConnection(connection ?? undefined),
      options.logoutTown?.(accountId, connection),
    ]);
  };
  home.cancelAutomaticConnection = () => {
    epoch++;
  };
  const run = options.exclusive ?? new MutationQueue().run;
  let pending: { session: number; apply: (heart: HomeHeart) => void } | undefined;
  home.onAccessRevoked = () => {
    if (!active) return;
    // Invalidate an approval waiting behind a settings write. A new binding
    // still awaiting the current Heart check already superseded that approval.
    if (!pending) epoch++;
    // Retain the encrypted record for recovery, but never leave a device
    // connected to a Heart that Home has explicitly stopped authorizing.
    const previous = active;
    const session = homeClient.sessionVersion;
    home.setAutomaticConnection(session, 'unavailable');
    void run(async () => {
      if (active !== previous) return;
      active = undefined;
      portalReady = false;
      await options.stopPortal?.();
    }).catch(() => {
      if (session === homeClient.sessionVersion && !active)
        home.setAutomaticConnection(session, 'unavailable', false, true);
    });
  };
  home.onAccessReady = (heart) => {
    const task = pending;
    pending = undefined;
    if (task?.session === homeClient.sessionVersion) task.apply(heart);
  };
  homeClient.onBeingConnection = (binding, session) => {
    pending = undefined;
    const revision = ++epoch;
    const account = homeClient.accountId;
    const current = () => revision === epoch && session === homeClient.sessionVersion;
    const payload =
      binding && typeof binding === 'object' ? (binding as Record<string, unknown>) : undefined;
    const candidate =
      account && payload?.status === 'ready' ? homeConnection(payload, account) : undefined;
    const status =
      payload?.status === 'not_bound' ? 'not_bound' : binding == null ? 'legacy' : 'unavailable';
    const canStartPortal = supportsHomePortal(candidate);
    const retained = active?.homeAccountId === account;
    const same =
      candidate &&
      active?.homeAccountId === account &&
      active.endpoint === candidate.endpoint &&
      active.being === candidate.being &&
      active.relayEndpoint === candidate.relayEndpoint &&
      active.authMode === candidate.authMode &&
      active.token === candidate.token &&
      active.relaySecret === candidate.relaySecret;
    const droppingBinding =
      !candidate &&
      !!store.savedConnection?.homeAccountId &&
      (!account || status !== 'unavailable' || !retained);
    // Stop using the old identity immediately, even while a settings write is pending.
    if (candidate ? !same : droppingBinding || status === 'not_bound')
      home.setAutomaticConnection(session, 'checking');
    const apply = async () => {
      if (!current()) return;
      if (!candidate) {
        if (droppingBinding && store.savedConnection?.homeAccountId) await clearConnection();
        if (current()) {
          home.setAutomaticConnection(
            session,
            status,
            status === 'unavailable' && retained && !!active,
            !!active && !portalReady,
          );
          if (account) void home.refresh();
        }
        return;
      }
      if (!same || !active) {
        const previous = store.savedConnection;
        if (
          previous &&
          (previous.homeAccountId !== account ||
            previous.endpoint !== candidate.endpoint ||
            previous.being !== candidate.being)
        )
          await clearConnection();
        else if (active) {
          // The old link is locked. Keep its ownership on disk until the
          // verified replacement can be committed, even if the app restarts.
          active = undefined;
          portalReady = false;
          await options.stopPortal?.();
        }
        if (!current()) return;
        await verifyBeingConnection(candidate, options.fetch);
        if (!current()) return;
        store.directLoom = false;
        await store.save(store.settings, true, candidate);
        if (!current()) return;
        active = candidate;
        home.contextChanged();
      }
      home.setAutomaticConnection(session, 'ready', true, !canStartPortal);
      await home.refresh();
      if (!current() || home.state.desktopAccess !== 'linked') return;
      if (canStartPortal && !portalReady && options.startPortal) {
        await options.startPortal(candidate);
        if (!current()) return;
        portalReady = true;
      }
    };
    const connect = () => {
      const operation = run(apply);
      void operation.catch(() => {
        if (current())
          home.setAutomaticConnection(
            session,
            'unavailable',
            !!active && active.homeAccountId === account,
            !portalReady,
          );
      });
    };
    if (!candidate) {
      connect();
      return;
    }
    pending = {
      session,
      apply: (heart) => {
        if (!current()) return;
        if (!matchesHomeHeart(candidate, heart)) {
          if (active) home.onAccessRevoked?.();
          else home.setAutomaticConnection(session, 'unavailable');
          return;
        }
        connect();
      },
    };
    void home.refresh();
  };
  return () => {
    if (homeClient.authenticated) {
      const session = homeClient.sessionVersion;
      home.setAutomaticConnection(session, 'checking');
      void homeClient
        .refreshBeingConnection()
        .catch(() => {
          if (session === homeClient.sessionVersion)
            home.setAutomaticConnection(session, 'unavailable');
        })
        .finally(() => {
          void home.refresh();
        });
    }
  };
}
