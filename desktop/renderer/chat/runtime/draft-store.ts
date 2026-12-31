import type { Attachment } from '../models/chat';
import { inlineBytes, MAX_CHAT_REQUEST_BYTES } from '../../../shared/chat/content';
import {
  LEGACY_WEB_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_BYTES,
} from '../../../shared/files/attachments';

type DraftFile = Pick<Attachment, 'name' | 'type' | 'size' | 'blob' | 'base64' | 'sourceToken'>;

function readFile(value: unknown, gateway: boolean): DraftFile | undefined {
  if (!value || typeof value !== 'object') return;
  const { name, type, size, blob, base64, sourceToken } = value as DraftFile;
  if (
    typeof name !== 'string' ||
    typeof type !== 'string' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > (gateway ? MAX_ATTACHMENT_BYTES : LEGACY_WEB_ATTACHMENT_BYTES)
  )
    return;
  if (gateway) {
    if (!(blob instanceof Blob) || blob.size !== size || blob.type !== type) return;
    if (sourceToken !== undefined && typeof sourceToken !== 'string') return;
    return { name, type, size, blob, base64: '', sourceToken };
  }
  if (
    typeof base64 === 'string' &&
    base64.length === 4 * Math.ceil(size / 3) &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  )
    return { name, type, size, base64 };
}

// One connection per chat host. Text edits never clone or rewrite the attachment bytes.
export class ComposerDraftStore {
  private database?: Promise<IDBDatabase>;

  constructor(private scope: string) {}

  private open() {
    return (this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('portal-composer-drafts', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('text');
        request.result.createObjectStore('files');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));
  }

  async read(scene: string | undefined, gateway: boolean) {
    const key = JSON.stringify([this.scope, scene ?? '']);
    const db = await this.open();
    const tx = db.transaction(['text', 'files']);
    const text = tx.objectStore('text').get(key);
    const files = tx.objectStore('files').get(key);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    const rows: unknown = files.result ?? [];
    const saved: DraftFile[] = [];
    let invalid = !Array.isArray(rows) || rows.length > 100;
    if (Array.isArray(rows) && rows.length <= 100) {
      for (const row of rows) {
        const file = readFile(row, gateway);
        if (file && inlineBytes([...saved, file], gateway) <= MAX_CHAT_REQUEST_BYTES)
          saved.push(file);
        else invalid = true;
      }
    }
    return { text: typeof text.result === 'string' ? text.result : '', files: saved, invalid };
  }

  async write(scene: string | undefined, change: { text?: string; files?: DraftFile[] }) {
    const key = JSON.stringify([this.scope, scene ?? '']);
    const db = await this.open();
    const tx = db.transaction(Object.keys(change), 'readwrite', { durability: 'strict' });
    for (const [name, value] of Object.entries(change)) {
      const store = tx.objectStore(name);
      if (value.length) store.put(value, key);
      else store.delete(key);
    }
    // Submit in the input event's microtask, even when a reload immediately follows.
    tx.commit();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  close() {
    void this.database?.then(
      (db) => db.close(),
      () => {},
    );
  }
}
