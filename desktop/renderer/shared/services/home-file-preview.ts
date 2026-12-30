import { postFilePreview } from './file-preview-bridge';

/** A relative workspace path and optional receipt digest cross the sandbox bridge, never a token or arbitrary URL. */
export function requestHomeFilePreview(
  path: string,
  action: 'preview' | 'download' | 'reveal' = 'preview',
  sha256?: string,
) {
  if (action === 'preview') {
    postFilePreview({ type: 'beings:home-file-preview', path, sha256 });
    return;
  }
  window.parent.postMessage(
    {
      type: 'beings:home-file-download',
      reveal: action === 'reveal',
      path,
      sha256,
      revision: new URLSearchParams(location.search).get('revision'),
    },
    '*',
  );
}
