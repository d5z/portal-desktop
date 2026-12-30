import { t } from '../locales/app';
import { ENVIRONMENT } from '../../shared/environment';
import { app, safeStorage } from 'electron';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { migrateKitCommands, type KitRuntime } from '../kits/runtime';
import { BackgroundPortal } from '../portal/background';
import { portalBinaryName } from '../portal/executable';
import { type ClientErrorLog } from './error-log';
import { nativeResource } from './resources';
import { SettingsStore } from './settings';

export async function loadDesktopConfiguration(
  errorLog: Pick<ClientErrorLog, 'report'>,
  runtime: KitRuntime,
) {
  const directory = app.getPath('userData');
  const binary = nativeResource(portalBinaryName());
  const secretStorage = {
    isEncryptionAvailable: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encryptString: (value: string) => safeStorage.encryptString(value),
    decryptString: (value: Buffer) => safeStorage.decryptString(value),
  };
  const store = new SettingsStore(directory, secretStorage, binary);
  let startupNotice: string | undefined;
  try {
    await store.load();
  } catch (error) {
    startupNotice = errorLog.report('settings-load', error, t('connectionLoadFailed'));
  }
  const initialConnection = startupNotice === undefined ? store.savedConnection : undefined;
  let configCandidates: string[] = [];
  const reusePreviousConfig = async () => {
    await store.reusePortalConfig(configCandidates);
    if (store.previousPortalBinary) {
      try {
        await migrateKitCommands(store.settings, store.previousPortalBinary, runtime);
        store.previousPortalBinary = undefined;
      } catch (error) {
        errorLog.report('kit-runtime-migration', error);
      }
    }
    if (store.connection && store.settings.portalConfigPath) await store.save(store.settings);
  };
  try {
    const savedService = JSON.parse(
      await readFile(path.join(directory, 'portal-service.json'), 'utf8').catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'null';
        throw error;
      }),
    );
    if (
      savedService &&
      (savedService.existing ||
        savedService.kind ||
        savedService.label !== new BackgroundPortal(directory).label)
    ) {
      configCandidates.push(savedService.configPath || path.join(savedService.root, 'portal.toml'));
    }
    // An explicitly selected profile is independent (including test profiles).
    // Its own saved service can still migrate, but it must not import the user's
    // global Being connection or workspace just because it is initially empty.
    if (ENVIRONMENT !== 'cn' && !store.connection && !process.env.PORTAL_DESKTOP_USER_DATA)
      configCandidates.push(
        path.join(os.homedir(), '.heart-portal/portal.toml'),
        path.join(os.homedir(), '.heart-portal/runtime/portal.toml'),
      );
    await reusePreviousConfig();
  } catch (error) {
    startupNotice = errorLog.report('portal-config-import', error, t('portalConfigReadFailed'));
  }
  return {
    directory,
    binary,
    secretStorage,
    store,
    initialConnection,
    startupNotice,
    reusePreviousConfig,
  };
}
