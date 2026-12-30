import type { LocalFileRevealResult } from '../../../shared/files/local';
import { t } from '../locales/common';

function requestCopy(path: string) {
  if (window.parent === window) return window.beings?.copyLocalFilePath?.(path);
  const revision = new URLSearchParams(location.search).get('revision');
  return new Promise<LocalFileRevealResult | null>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (result: LocalFileRevealResult | null) => {
      clearTimeout(timer);
      port1.close();
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 5000);
    port1.onmessage = (event) => finish(event.data);
    window.parent.postMessage({ type: 'beings:local-file-copy-path', path, revision }, '*', [port2]);
  });
}

export async function copyLocalFilePath(path: string) {
  try {
    const result = await requestCopy(path);
    if (result?.ok) return t('copied');
    if (result?.reason === 'missing') return t('fileMissingOnThisComputerCheck');
    if (result?.reason === 'permission') return t('fileRevealDenied');
    if (result?.reason === 'invalid-path') return t('filePathInvalid');
  } catch {
    // A clipboard failure must not fall back to copying the unverified reference.
  }
  return t('copyFailedTryAgain');
}
