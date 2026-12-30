import { TOWN_ENABLED } from '../../shared/environment';
import { showConfirmation } from '../app/confirmation';
import type { RegisterHandler } from '../app/ipc';
import { t } from '../locales/kits';
import { dialog, shell, type BrowserWindow } from 'electron';
import { mkdir } from 'node:fs/promises';
import type { KitInstaller } from './install';
import { deleteLocalKit, importLocalKit, kitLocation, localKits, readKit } from './catalog';
import type { SettingsStore } from '../app/settings';
import type { HomeKitPreparation } from '../../shared/home/api';
import type { HomeConnectors } from '../home/connectors';
import type { KitInstallInput } from '../../shared/host/tools';

export interface KitsIpcOptions {
  handle: RegisterHandler;
  exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
  window: () => BrowserWindow | null;
  store: SettingsStore;
  kitInstaller: KitInstaller;
  homeConnectors: HomeConnectors;
}

export function registerKitsIpc(options: KitsIpcOptions) {
  const { handle, exclusive, window, store, kitInstaller } = options;
  handle('beings:kits', () => localKits(store.settings));
  handle('beings:kit-delete', (name: string) =>
    exclusive(async () => {
      const library = await localKits(store.settings);
      const kit = library.kits.find((item) => item.name === name);
      if (!kit) return { deleted: false, name };
      await deleteLocalKit(store.settings, name);
      return { deleted: true, name };
    }),
  );
  if (TOWN_ENABLED)
    handle('beings:kit-prepare', (id: string) =>
      exclusive(async () => {
        if (!store.connection) throw new Error(t('connectFirst'));
        return kitInstaller.prepare(id, store.settings);
      }),
    );
  handle('beings:kit-prepare-home', (input: Omit<HomeKitPreparation, 'detail'>) =>
    exclusive(async () => {
      if (!store.connection) throw new Error(t('connectFirst'));
      const detail = options.homeConnectors.localKitSource(input.releaseId);
      return kitInstaller.prepare(input.sourceId, store.settings, { ...input, detail });
    }),
  );
  handle('beings:kit-install', (input: KitInstallInput) =>
    exclusive(() => kitInstaller.install(input, store.settings)),
  );
  handle('beings:kit-discard', (ticket: string) => exclusive(() => kitInstaller.discard(ticket)));
  handle('beings:kits-open', async () => {
    const { directory } = await kitLocation(store.settings);
    await mkdir(directory, { recursive: true });
    const error = await shell.openPath(directory);
    if (error) throw new Error(error);
  });
  handle('beings:kit-import', () =>
    exclusive(async () => {
      const currentWindow = window();
      if (!currentWindow) return { installed: false };
      const choice = await dialog.showOpenDialog(currentWindow, {
        title: t('chooseDirectory'),
        properties: ['openDirectory'],
      });
      if (choice.canceled) return { installed: false };
      const kit = await readKit(choice.filePaths[0]);
      const { directory } = await kitLocation(store.settings);
      if (!kit.compatible) throw new Error(t('unsupportedPlatform'));
      const review = await showConfirmation(currentWindow, {
        title: t('importTitle'),
        message: t('confirmImport', { name: kit.name, version: kit.version }),
        detail: t('importDetails', {
          description: kit.description,
          toolCount: kit.tools.length,
          command: kit.command.join(' '),
          directory,
          startup: kit.eager ? t('prewarm') : t('runAsUser'),
        }),
        buttons: [t('cancel'), t('import')],
      });
      if (review.response !== 1) return { installed: false };
      const installed = await importLocalKit(choice.filePaths[0], directory);
      return { installed: true, name: installed.name };
    }),
  );
}
