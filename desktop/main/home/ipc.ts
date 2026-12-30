import { t } from '../locales/home';
import type { RegisterHandler } from '../app/ipc';
import type { HomeAction, HomeBounds } from '../../shared/home/api';
import type { HomeService } from './service';
import type { HomeViewer } from './viewer';
import type { HomeFiles } from './files';
import type { HomeConnectors } from './connectors';
import type { ConnectorNetwork } from './network';
export function registerHomeIpc(
  handle: RegisterHandler,
  home: HomeService,
  viewer: HomeViewer,
  files: HomeFiles,
  connectors?: HomeConnectors,
  network?: ConnectorNetwork,
  logout?: import('../app/mutations').Exclusive,
) {
  handle('beings:home-files-access', async () => {
    const check = await home.fileAccess();
    return check();
  });
  handle('beings:home-files-list', (path: unknown) => files.list(path));
  handle('beings:home-files-preview', (path: unknown, includeOwner?: boolean) =>
    files.preview(path, includeOwner === true),
  );
  handle(
    'beings:home-files-download',
    (path: unknown, reveal?: boolean, sha256?: string, previewSha256?: string) =>
      files.download(path, reveal === true, sha256, previewSha256),
  );
  handle('beings:home-state', () => {
    home.contextChanged();
    return home.state;
  });
  handle('beings:home-refresh', () => home.refresh());
  handle('beings:home-refresh-computer', () => home.refreshComputer());
  handle('beings:home-action', (action: HomeAction) => {
    if (
      ![
        'login',
        'cancel-login',
        'initialize',
        'bind',
        'wake',
        'stop',
        'recreate',
        'open',
        'close',
        'logout',
        'retry-being',
        'manage-binding',
      ].includes(action)
    )
      throw new Error(t('unsupportedAction'));
    if (action === 'logout') home.cancelAutomaticConnection?.();
    return action === 'logout' && logout ? logout(() => home.action(action)) : home.action(action);
  });
  handle('beings:home-preview', () => {
    home.contextChanged();
    return viewer.preview();
  });
  handle('beings:home-bounds', (bounds: HomeBounds) => viewer.setBounds(bounds));
  if (connectors) {
    handle('beings:home-connector-open', (url: string) => connectors.openAuthorization(url));
    if (network) {
      network.connectors = connectors;
      handle('beings:home-connector-network-key', () => network.key);
    }
  }
}
