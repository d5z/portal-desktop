import {
  connectorNetworkPath,
  type HomeAppDetail,
  type HomeConnectorInstallation,
} from '../desktop/shared/home/api';
import type { WebConnection } from './connection';
import { appIdentity, appRequest } from './home';

export async function disconnectApp(
  scope: { connection: WebConnection; account: string; profile: string },
  confirmed: Extract<HomeAppDetail, { kind: 'cloud_connector' }>,
  requests: Map<string, { revision: number; id: string }>,
  signal: AbortSignal,
) {
  const { connection, account, profile } = scope;
  const me = await appIdentity(connection, signal);
  if (me.user.id !== account || me.being?.id !== profile) throw Error();

  const release = confirmed.app.release_id;
  const latest = await appRequest<HomeAppDetail>(
    connection,
    connectorNetworkPath('app-detail', [release]).slice('/api'.length),
    signal,
  );
  if (latest.kind !== 'cloud_connector' || latest.app.release_id !== release) throw Error();

  // Never extend a confirmation to accounts or installations added in another tab.
  const accounts = latest.connector.accounts;
  if (
    accounts.length !== confirmed.connector.accounts.length ||
    accounts.some((item) => {
      const old = confirmed.connector.accounts.find((entry) => entry.id === item.id);
      return (
        !old ||
        old.installation_ids.length !== item.installation_ids.length ||
        item.installation_ids.some((id) => !old.installation_ids.includes(id))
      );
    })
  )
    throw Error();

  for (const item of accounts) {
    for (const id of item.installation_ids) {
      const path = connectorNetworkPath('installation', [id]).slice('/api'.length);
      const read = async () => {
        const install = await appRequest<HomeConnectorInstallation>(connection, path, signal);
        if (install.id !== id || install.root_release_id !== release) throw Error();
        return install;
      };
      const install = await read();
      if (install.desired_state === 'removed') continue;
      signal.throwIfAborted();
      let operation = requests.get(id);
      if (!operation || operation.revision !== install.revision) {
        operation = { revision: install.revision, id: crypto.randomUUID() };
        requests.set(id, operation);
      }
      await appRequest(
        connection,
        connectorNetworkPath('lifecycle', [id]).slice('/api'.length),
        signal,
        'POST',
        {
          action: 'uninstall',
          expected_revision: operation.revision,
          request_id: operation.id,
        },
      );
      if ((await read()).desired_state !== 'removed') throw Error();
      requests.delete(id);
    }
    signal.throwIfAborted();
    await appRequest(
      connection,
      connectorNetworkPath('remove-account', [release, item.id]).slice('/api'.length),
      signal,
      'POST',
    );
  }
}
