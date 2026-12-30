import { TOWN_ENABLED } from '../../shared/environment';
import type { NotificationTarget } from '../../shared/host/system';
import { TOWN_ORIGIN, TownClient, type TownRequestEvent } from '../../shared/town/client';
import { TownLive } from '../../shared/town/live';
import type { TownLiveState } from '../../shared/town/types';
import type { ClientErrorLog } from '../app/error-log';
import type { RegisterHandler } from '../app/ipc';
import type { Exclusive } from '../app/mutations';
import type { SecretStorage, SettingsStore } from '../app/settings';
import { t } from '../locales/app';
import { TownCredentials } from './credentials';
import { registerTownIpc } from './ipc';

export async function createDesktopTown(options: {
  directory: string;
  secretStorage: SecretStorage;
  store: SettingsStore;
  clearCredentials: boolean;
  errorLog: ClientErrorLog;
  fetcher: typeof fetch;
  publish(state: TownLiveState): void;
  notify(target: NotificationTarget): void;
  open(url: string): void;
}) {
  if (!TOWN_ENABLED) return;
  const { directory, secretStorage, store, errorLog, fetcher } = options;
  const credentials = new TownCredentials(directory, secretStorage);
  let warning: string | undefined;
  try {
    if (options.clearCredentials) await credentials.clear();
    else await credentials.load();
  } catch (error) {
    warning = errorLog.report('town-credentials', error, t('townCredentialsFailed'));
  }
  const report = (event: TownRequestEvent) => {
    errorLog.info('town-request', JSON.stringify(event));
    if (event.failure) errorLog.report('town-request', JSON.stringify(event));
  };
  const token = () => (store.connectionAllowed ? credentials.token : '');
  const live = new TownLive(
    token,
    () => (store.connectionAllowed ? credentials.beingId : ''),
    options.publish,
    fetcher,
    TOWN_ORIGIN,
    () => credentials.display,
    options.notify,
    report,
  );
  const client = new TownClient(
    token,
    fetcher,
    TOWN_ORIGIN,
    () => live.state.beingId || '',
    report,
  );
  let cancelPairing: (() => void) | undefined;
  live.restart();
  return {
    client,
    live,
    credentials,
    get cancelPairing() {
      return cancelPairing;
    },
    clear: async () => {
      cancelPairing?.();
      await credentials.clear();
    },
    registerIpc(handle: RegisterHandler, exclusive: Exclusive) {
      cancelPairing = registerTownIpc({
        handle,
        exclusive,
        town: client,
        townLive: live,
        townCredentials: credentials,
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
