import { ENVIRONMENT, TOWN_ENABLED } from '../../shared/environment';
import type { ChatScene } from '../../shared/chat/scenes';
import type { HomeDesktopAccess } from '../../shared/home/api';
import type { NotificationTarget } from '../../shared/host/system';
import { TOWN_ORIGIN, TownClient, type TownRequestEvent } from '../../shared/town/client';
import { TownLive } from '../../shared/town/live';
import type { TownLiveState } from '../../shared/town/types';
import type { ClientErrorLog } from '../app/error-log';
import type { RegisterHandler } from '../app/ipc';
import { MutationQueue, type Exclusive } from '../app/mutations';
import type { SecretStorage, SettingsStore } from '../app/settings';
import type { Connection } from '../chat/connection';
import { t } from '../locales/app';
import { TownCredentials, type TownCredentialScope } from './credentials';
import type { TownKeyring } from './keyring';
import { registerTownIpc } from './ipc';

// The verified endpoint includes the Being ID and never contains the chat token.
// A standalone Town pairing (no Home or direct link) belongs to this installation.
function scope(accountId: string, connection: Connection | null): TownCredentialScope {
  return { environment: ENVIRONMENT, accountId, endpoint: connection?.endpoint ?? '' };
}

export async function createDesktopTown(options: {
  directory: string;
  secretStorage: SecretStorage;
  keyring: TownKeyring;
  currentScene(): ChatScene | undefined;
  store: SettingsStore;
  legacyConnection: Connection | null | undefined;
  accountId(): string;
  errorLog: ClientErrorLog;
  fetcher: typeof fetch;
  publish(state: TownLiveState): void;
  notify(target: NotificationTarget): void;
  open(url: string): void;
}) {
  if (!TOWN_ENABLED) return;
  const { directory, secretStorage, store, errorLog, fetcher } = options;
  const migrations = new MutationQueue();
  const pairing = (owner: TownCredentialScope) =>
    new TownCredentials(directory, secretStorage, owner, options.keyring, (error) => {
      errorLog.report('town-credentials', error, t('townCredentialsFailed'));
    });
  let warning: string | undefined;
  const saved = options.legacyConnection;
  const owner = options.accountId();
  // Old profiles shared connection.json across environments. Preserve a known
  // Home binding until that account returns. Unqualified profiles predate DEV.
  const legacyOwner = saved?.homeAccountId
    ? {
        accountId: saved.homeAccountId,
        endpoint: saved.endpoint,
        environment: saved.homeAccountId === owner ? ENVIRONMENT : undefined,
      }
    : saved && owner
      ? scope(owner, saved)
      : saved !== undefined && store.connectionAllowed && !owner
        ? { ...scope('', saved), environment: 'pre' as const }
        : undefined;
  try {
    await TownCredentials.migrateLegacy(directory, legacyOwner, store.loadedConnectionDigest);
  } catch (error) {
    warning = errorLog.report('town-credentials', error, t('townCredentialsFailed'));
  }
  const report = (event: TownRequestEvent) => {
    errorLog.info('town-request', JSON.stringify(event));
    if (event.failure) errorLog.report('town-request', JSON.stringify(event));
  };
  let selection: TownCredentialScope | undefined;
  let lastHomeScope: TownCredentialScope | undefined;
  let credentials: TownCredentials | undefined;
  const token = () => (store.connectionAllowed ? (credentials?.token ?? '') : '');
  const live = new TownLive(
    token,
    () => credentials?.beingId ?? '',
    options.publish,
    fetcher,
    TOWN_ORIGIN,
    () => credentials?.display ?? '',
    options.notify,
    report,
  );
  const client = new TownClient(
    token,
    fetcher,
    TOWN_ORIGIN,
    () => live.state.beingId || '',
    report,
    () => !credentials || !store.connectionAllowed,
  );
  let cancelPairing: (() => void) | undefined;
  async function loadCredentials(next: TownCredentialScope) {
    const loading = pairing(next);
    try {
      const notice = await migrations.run(() => loading.load());
      if (selection === next && notice) warning = notice;
    } catch (error) {
      if (selection !== next) return;
      errorLog.report('town-credentials', error, t('townCredentialsFailed'));
      live.restart('storage');
      return;
    }
    if (selection !== next) return;
    credentials = loading;
    live.restart();
  }
  async function connectionChanged(access?: HomeDesktopAccess) {
    const account = options.accountId();
    const connection = store.connection;
    const next =
      store.connectionAllowed &&
      (!connection?.homeAccountId || connection.homeAccountId === account)
        ? scope(account, connection)
        : undefined;
    const waitingFor = access === 'home' ? 'being' : 'identity';
    if (
      next
        ? selection?.accountId === next.accountId && selection.endpoint === next.endpoint
        : !selection && live.state.waitingFor === waitingFor
    )
      return;
    cancelPairing?.();
    if (selection) warning = undefined;
    selection = next;
    credentials = undefined;
    client.clearCache();
    if (live.state.waitingFor !== waitingFor) live.restart(waitingFor);
    if (!next) return;
    if (account) lastHomeScope = next;
    await loadCredentials(next);
  }
  await connectionChanged();
  return {
    client,
    live,
    get credentials() {
      return credentials;
    },
    get cancelPairing() {
      return cancelPairing;
    },
    connectionChanged,
    async logout(accountId: string, connection: Connection | null) {
      if (!accountId || (connection?.homeAccountId && connection.homeAccountId !== accountId))
        return;
      // Home may already have removed the binding before an explicit logout.
      const current = connection ? scope(accountId, connection) : lastHomeScope;
      if (current?.accountId !== accountId) return;
      lastHomeScope = undefined;
      await migrations.run(() => pairing(current).clear());
    },
    dispose() {
      selection = undefined;
      credentials = undefined;
      cancelPairing?.();
      client.clearCache();
      live.dispose();
    },
    registerIpc(handle: RegisterHandler, exclusive: Exclusive) {
      cancelPairing = registerTownIpc({
        handle,
        exclusive,
        town: client,
        currentScene: options.currentScene,
        townLive: live,
        async retryCredentials() {
          if (selection && live.state.waitingFor === 'storage') {
            live.restart('identity');
            await loadCredentials(selection);
          }
        },
        async clearUnreadableCredentials() {
          const current = selection;
          if (!current || !store.connectionAllowed || live.state.waitingFor !== 'storage')
            throw new Error(t('townCredentialsFailed'));
          const cleared = pairing(current);
          await cleared.clear();
          if (current === selection) credentials = cleared;
        },
        get townCredentials() {
          return credentials;
        },
        store,
        secretStorage,
        fetcher,
        getWarning: () => warning,
        clearWarning: () => {
          warning = undefined;
        },
        open: options.open,
      });
    },
  };
}
