import type { LocalFileRevealResult } from '../../../shared/files/local';
import { t } from '../locales/common';

type PathResult = LocalFileRevealResult | { ok: false; reason: 'unavailable' } | null;

export function requestLocalPathAction(
  path: string,
  type: 'beings:local-directory-open' | 'beings:local-file-copy-path',
) {
  if (window.parent === window)
    return type === 'beings:local-directory-open'
      ? window.beings?.openLocalDirectory?.(path)
      : window.beings?.copyLocalFilePath?.(path);
  const revision = new URLSearchParams(location.search).get('revision');
  return new Promise<PathResult>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (result: PathResult) => {
      clearTimeout(timer);
      port1.close();
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 5000);
    port1.onmessage = (event) => finish(event.data);
    window.parent.postMessage({ type, path, revision }, '*', [port2]);
  });
}

export async function copyLocalFilePath(path: string) {
  try {
    const result = await requestLocalPathAction(path, 'beings:local-file-copy-path');
    if (result?.ok) return t('copied');
    if (result?.reason === 'missing') return t('fileMissingOnThisComputerCheck');
    if (result?.reason === 'permission') return t('fileRevealDenied');
    if (result?.reason === 'invalid-path') return t('filePathInvalid');
  } catch {
    // A clipboard failure must not fall back to copying the unverified reference.
  }
  return t('copyFailedTryAgain');
}
