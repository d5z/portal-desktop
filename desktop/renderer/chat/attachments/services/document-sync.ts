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
  summaryOnly?: boolean;
  files: {
    name: string;
    size: number;
    type: string;
    uploadKey: string;
    recoveryHash?: string;
    uploadStage?: string;
    attachmentId?: string;
    // A separate upload must never join the original message's ordered batch.
    uploadedId?: string;
    syncedId?: string;
  }[];
}

function matchesBinding(view: AttachmentMessage, scene: string, ids: string[], text: string) {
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
}

export async function findBinding(
  views: AttachmentMessages,
  scene: string,
  ids: string[],
  text: string,
) {
  const matches = (await views.list()).filter((view) => matchesBinding(view, scene, ids, text));
  if (matches.length > 1) throw new Error('Ambiguous attachment binding');
  return matches[0];
}

export type DocumentSyncStage = 'original' | 'read' | 'upload' | 'verify' | 'create';

// Never invoke the chat runtime here. Replay the original reservation key or
// create a separate file-only record for a file excluded from the first batch.
export async function syncDocument(
  request: AttachmentRequest,
  scene: string,
  sync: DocumentSync,
  index: number,
  original?: File,
  checkpoint?: (next: DocumentSync) => Promise<void>,
  onStage?: (stage: DocumentSyncStage) => void,
) {
  const file = sync.files[index];
  const views = new AttachmentMessages(request);
  const text = file.attachmentId ? sync.text : '';
  let ids: string[];
  if (file.attachmentId) {
    ids = sync.files.flatMap((f) => f.attachmentId ?? []);
  } else if (file.uploadedId) {
    ids = [file.uploadedId];
  } else {
    onStage?.('original');
    if (
      !original ||
      original.name !== file.name ||
      original.size !== file.size ||
      !file.recoveryHash
    )
      throw new Error('Select the original file');
    onStage?.('read');
    if ((await documentHash(original)) !== file.recoveryHash) {
      onStage?.('original');
      throw new Error('Select the original file');
    }
    onStage?.('upload');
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
    const uploadedId = uploaded.attachment_id;
    ids = [uploadedId];
    sync = { ...sync, files: sync.files.map((f, i) => (i === index ? { ...f, uploadedId } : f)) };
    await checkpoint?.(sync);
  }
  onStage?.('verify');
  let view = await findBinding(views, scene, ids, text);
  if (!view) {
    onStage?.('create');
    view = await views.create(file.attachmentId ? sync.key : file.uploadKey, {
      scene_id: scene,
      text,
      attachment_ids: ids,
    });
    if (!matchesBinding(view, scene, ids, text)) throw new Error('Attachment binding mismatch');
  }
  if (view.delivery_status === 'cancelled') throw new Error('Attachment binding cancelled');
  return {
    ...sync,
    files: sync.files.map((f, i) => {
      const included = file.attachmentId ? !!f.attachmentId : i === index;
      return included ? { ...f, syncedId: view.message_id } : f;
    }),
  };
}
