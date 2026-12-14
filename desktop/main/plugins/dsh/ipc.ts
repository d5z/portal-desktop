import { showConfirmation } from '../../app/confirmation';
import type { RegisterHandler } from '../../app/ipc';
import { t } from '../../locales/plugins';
import { dialog, type BrowserWindow } from 'electron';
import type { DshPluginManager } from './manager';
export function registerDshIpc(
  handle: RegisterHandler,
  manager: DshPluginManager,
  window: () => BrowserWindow | null,
) {
  handle('beings:dsh-state', async () => {
    await manager.whenReady();
    await manager.refreshModelCompatibility();
    return manager.state();
  });
  handle('beings:dsh-install', async (source?: string) => {
    const owner = window();
    if (!owner) return false;
    if (!source) {
      const choice = await dialog.showOpenDialog(owner, {
        title: t('selectPlugin'),
        properties: ['openDirectory', 'openFile'],
      });
      if (choice.canceled || !choice.filePaths[0]) return false;
      source = choice.filePaths[0];
    }
    const prepared = await manager.prepare(source);
    let installed = false;
    try {
      const p = prepared.entry.plugin;
      const existing = manager.state().plugins.find((plugin) => plugin.id === p.id);
      const choice = await showConfirmation(owner, {
        title: t('installThirdParty'),
        message: t('thirdPartyInstallQuestion', {
          action: existing ? t('update') : t('installEnable'),
          id: p.id,
          version: p.version,
        }),
        detail: t('installWarning', {
          updateNotice: existing ? t('updateNotice', { version: existing.version }) : '',
          description: p.description,
          source,
        }),
        checkboxLabel: t('allowScripts'),
        buttons: [t('cancel'), t('installEnable')],
      });
      if (choice.response !== 1) return false;
      if (choice.checkboxChecked) await prepared.build();
      const enabled = await manager.install(prepared.entry);
      installed = true; // Keep the installed package for a later retry, even when activation failed.
      if (!enabled) throw new Error(t('activationFailed', { id: p.id }));
      return true;
    } finally {
      if (!installed) await prepared.discard();
    }
  });
  handle('beings:dsh-enable', (id, enabled) => manager.enable(id, enabled));
  handle('beings:dsh-activation-failures', (failures) => manager.reportFailures(failures));
  handle('beings:dsh-configure', (id, config) => manager.configure(id, config));
  handle('beings:dsh-remove', async (id: string) => {
    const owner = window();
    if (!owner) return false;
    const choice = await showConfirmation(owner, {
      title: t('removeThirdParty'),
      message: t('confirmUninstall', { id }),
      detail: t('retainData'),
      buttons: [t('cancel'), t('uninstall')],
    });
    if (choice.response !== 1) return false;
    await manager.remove(id);
    return true;
  });
}
