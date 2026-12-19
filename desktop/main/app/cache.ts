import { session, type BrowserWindow } from 'electron';
import { browserPartition } from '../browser/browser';
import { t } from '../locales/app';
import { removeFile } from '../platform/file-operations';
import { cachedInstallers } from '../updates/installer-cache';
import { showConfirmation } from './confirmation';

export async function clearClientCache(
  window: BrowserWindow | null,
  directory: string,
  version: string,
) {
  if (!window) return false;
  const sessions = [session.defaultSession, session.fromPartition(browserPartition)];
  const sizes = await Promise.all(sessions.map((jar) => jar.getCacheSize()));
  const installers = await cachedInstallers(directory, version);
  const megabytes = (bytes: number[]) => Math.round(bytes.reduce((a, b) => a + b, 0) / 1_000_000);
  const choice = await showConfirmation(window, {
    title: t('clearCache'),
    message: t('webCacheSize', { size: megabytes(sizes) }),
    detail: t('cachePreserved'),
    checkboxLabel: installers.size
      ? t('removeInstallers', { count: installers.size, size: megabytes([...installers.values()]) })
      : undefined,
    buttons: [t('cancel'), t('clearCache')],
  });
  if (choice.response !== 1) return false;
  for (const jar of sessions) {
    await jar.clearCache();
    await jar.clearCodeCaches({});
  }
  if (choice.checkboxChecked) {
    // Recheck the directory and file types after the confirmation dialog.
    for (const [file, size] of await cachedInstallers(directory, version)) {
      if (installers.get(file) === size) await removeFile(file, { force: true });
    }
  }
  return true;
}
