import { t } from '../locales/common';
import type { DesktopAPI } from '../../../shared/types';

const restartMessage = t('fileRevealUnavailable');

/** Empty string means the native reveal request was accepted. */
export async function revealLocalFile(
  api: Pick<DesktopAPI, 'revealLocalFile'>,
  path: string,
): Promise<string> {
  if (!api.revealLocalFile) return restartMessage;
  try {
    const result = await api.revealLocalFile(path);
    if (result === true || (result && typeof result === 'object' && result.ok)) return '';
    if (result && typeof result === 'object' && !result.ok) {
      if (result.reason === 'missing') return t('fileNoLongerAvailable');
      if (result.reason === 'permission') return t('fileRevealDenied');
      if (result.reason === 'invalid-path') return t('filePathInvalid');
    }
  } catch (error) {
    if (error instanceof Error && /No handler registered|No ipc handler/i.test(error.message))
      return restartMessage;
  }
  return t('unableToOpenContainingFolderTry');
}
