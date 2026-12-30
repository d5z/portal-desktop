import { postFilePreview } from './file-preview-bridge';
import type { DeliveryVersion } from './delivery-preview';

/** Only a relative path and optional receipt digest cross the sandbox bridge. */
export function requestHomeFilePreview(
  path: string,
  action: 'preview' | 'download' | 'reveal' = 'preview',
  version?: DeliveryVersion,
) {
  if (action === 'preview') {
    postFilePreview({ type: 'beings:home-file-preview', path, sha256: version?.sha256 });
    return;
  }
  window.parent.postMessage(
    {
      type: 'beings:home-file-download',
      reveal: action === 'reveal',
      path,
      sha256: version?.sha256,
      revision: new URLSearchParams(location.search).get('revision'),
    },
    '*',
  );
}
