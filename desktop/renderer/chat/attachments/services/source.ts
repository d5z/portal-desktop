import type { AttachmentRequest } from './messages';

// Keep local display metadata out of queued attachments and upload payloads.
export const pendingFolders = new WeakMap<Blob, string>();

// This local route only retains registrations created by the trusted file picker.
export async function updateAttachmentSources(
  request: AttachmentRequest,
  action: 'queue-sources' | 'draft-sources' | 'discard-draft-sources',
  tokens: string[],
) {
  if (!tokens.length) return;
  const response = await request('/api/local-downloads?action=' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens),
  });
  if (!response.ok) throw new Error('Could not save attachment sources');
}

/** File is structured-cloned to the trusted shell; no renderer-supplied path is accepted. */
export function registerAttachmentSource(
  file: File,
  host = false,
): Promise<string | null | undefined> {
  if (host) {
    const folder = window.beings.attachmentFolderName?.(file);
    if (folder) pendingFolders.set(file, folder);
    return window.beings.registerAttachmentSource?.(file) ?? Promise.resolve(undefined);
  }
  if (!window.parent || window.parent === window) return Promise.resolve(undefined);
  const id = crypto.randomUUID(),
    revision = new URLSearchParams(location.search).get('revision');
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
    };
    const receive = (event: MessageEvent) => {
      if (
        event.source !== window.parent ||
        !['beings://desktop', 'http://localhost:5173'].includes(event.origin)
      )
        return;
      if (
        event.data?.type === 'beings:attachment-source-result' &&
        event.data.id === id &&
        event.data.revision === revision
      ) {
        cleanup();
        const { folder, token, failed } = event.data;
        // In-memory files can legitimately have no native source token.
        if (failed === true) return reject(new Error('Attachment source registration failed'));
        if (typeof folder === 'string' && folder && !/[\\/]/.test(folder)) {
          pendingFolders.set(file, folder);
        }
        resolve(typeof token === 'string' ? token : undefined);
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Attachment source registration timed out'));
    }, 15000);
    window.addEventListener('message', receive);
    window.parent.postMessage({ type: 'beings:attachment-source', id, revision, file }, '*');
  });
}
