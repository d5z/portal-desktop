import { AttachmentMessages, type AttachmentMessage, type AttachmentRequest } from './messages';
import { uploadAttachment } from './transfer';

export async function documentHash(bytes: Blob | Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    bytes instanceof Blob ? await bytes.arrayBuffer() : bytes,
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface DocumentSync {
  key: string;
  text: string;
  files: {
    name: string;
    size: number;
    type: string;
    uploadKey: string;
    recoveryHash?: string;
    attachmentId?: string;
    syncedId?: string;
  }[];
}

export async function findBinding(
  views: AttachmentMessages,
  scene: string,
  ids: string[],
  text: string,
) {
  const matches = (await views.list()).filter((view) => {
    const parts = view.parts.filter((part) => part.type === 'attachment');
    return (
      view.channel === 'portal' &&
      view.scene_id === scene &&
      view.parts
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('') === text &&
      parts.length === ids.length &&
      parts.every((part, i) => part.attachment_id === ids[i])
    );
  });
  if (matches.length > 1) throw new Error('Ambiguous attachment binding');
  return matches[0];
}

// Never invoke the chat runtime here. Replay the original reservation key or
// create a separate file-only record for a file excluded from the first batch.
export async function syncDocument(
  request: AttachmentRequest,
  scene: string,
  sync: DocumentSync,
  index: number,
  original?: File,
) {
  const file = sync.files[index];
  const views = new AttachmentMessages(request);
  const batch = file.attachmentId ? sync.files.filter((f) => f.attachmentId) : [file];
  const text = file.attachmentId ? sync.text : '';
  let ids = batch.map((f) => f.attachmentId!);
  if (!file.attachmentId) {
    if (
      !original ||
      original.name !== file.name ||
      original.size !== file.size ||
      !file.recoveryHash ||
      (await documentHash(original)) !== file.recoveryHash
    )
      throw new Error('Select the original file');
    const uploaded = await uploadAttachment(
      request,
      '/api/attachments?filename=' + encodeURIComponent(file.name),
      {
        method: 'POST',
        headers: {
          'Idempotency-Key': file.uploadKey,
          'Content-Type': file.type || 'application/octet-stream',
        },
        body: original,
      },
      () => {},
    );
    ids = [uploaded.attachment_id];
  }
  const view: AttachmentMessage =
    (await findBinding(views, scene, ids, text)) ??
    (await views.create(file.attachmentId ? sync.key : file.uploadKey, {
      scene_id: scene,
      text,
      attachment_ids: ids,
    }));
  const parts = view.parts.filter((p) => p.type === 'attachment');
  if (
    view.scene_id !== scene ||
    view.channel !== 'portal' ||
    parts.length !== ids.length ||
    parts.some((p, i) => p.attachment_id !== ids[i]) ||
    view.delivery_status === 'cancelled'
  )
    throw new Error('Attachment binding mismatch');
  return {
    ...sync,
    files: sync.files.map((f) => (batch.includes(f) ? { ...f, syncedId: view.message_id } : f)),
  };
}
