import type { Attachment, ChatSendOptions } from '../models/chat';
import type { MessageScene } from '../../shared/models/chat-activity';
export interface SavedSceneSend {
  id: string;
  endpoint: string;
  scene: MessageScene;
  text: string;
  /** Presence (including an empty draft) suspends delivery until explicitly resolved. */
  editText?: string;
  revision?: number;
  /** Before v2, /computer selected the cloud even when the task began with "use". */
  commandVersion?: 2;
  files: Attachment[];
  createdAt: number;
  /** Stable ordering within the local outbox. Older rows fall back to createdAt. */
  order?: number;
  recovered?: 'draft' | 'uncertain';
  phase: 'queued' | 'preparing' | 'sending' | 'failed';
  previewEpoch?: string | null;
  error?: string;
  errorLocale?: import('../../../shared/i18n').Locale;
  attachment?: import('../attachments/services/attachments').AttachmentTransfer;
  sendOptions?: ChatSendOptions;
}

function draftKey(row: SavedSceneSend, revision: number) {
  return (
    'beings:pending-queue-edit:' +
    JSON.stringify([row.endpoint, row.scene.sceneId, row.id, revision])
  );
}

function pendingEdit(row: SavedSceneSend) {
  const key = draftKey(row, row.revision ?? 0);
  let pending: string | null = null;
  try {
    pending = sessionStorage.getItem(key);
  } catch {
    // Continue with the durable draft if session storage is disabled.
  }
  return { key, pending };
}

function sendOrder(a: SavedSceneSend, b: SavedSceneSend) {
  return (a.order ?? a.createdAt) - (b.order ?? b.createdAt);
}

/** Keeps pending sends and acknowledged image bytes awaiting local preview storage. */
export class SceneQueueStore {
  private database?: Promise<IDBDatabase>;
  private memory = new Map<string, SavedSceneSend>();
  private revisions = new Map<string, number | null>();
  private channel?: BroadcastChannel;
  private pendingDrafts = new Map<string, SavedSceneSend>();
  // A reload can discard an IndexedDB get callback before it queues its put.
  // Only the departing tab's uncommitted input needs a synchronous handoff.
  private savePending = () => {
    for (const row of this.pendingDrafts.values()) {
      const revision = this.revisions.get(row.id);
      if (revision == null || row.editText === undefined) continue;
      try {
        sessionStorage.setItem(draftKey(row, revision), row.editText);
      } catch {
        // Storage may be blocked. The previously committed hold still prevents delivery.
      }
    }
  };
  constructor(
    readonly endpoint: string,
    private superseded: (id: string) => void,
  ) {}
  static async hasPending(scope: string, sceneId: string) {
    if (!globalThis.indexedDB) throw new Error('IndexedDB unavailable');
    const store = new SceneQueueStore(scope, () => {});
    const db = await store.open();
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const request = db.transaction('sends').objectStore('sends').openCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve(false);
          const row: SavedSceneSend = cursor.value;
          if (row.endpoint === scope && row.scene.sceneId === sceneId) return resolve(true);
          cursor.continue();
        };
      });
    } finally {
      store.close();
    }
  }
  private open() {
    return (this.database ||= new Promise<IDBDatabase>((resolve, reject) => {
      const indexed = (globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB;
      if (!indexed) {
        reject(new Error('indexedDB unavailable'));
        return;
      }
      const request = indexed.open('portal-scene-outbox', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('sends', { keyPath: 'id' });
      request.onsuccess = () => {
        const db = request.result;
        if (typeof BroadcastChannel !== 'undefined') {
          this.channel = new BroadcastChannel('portal-scene-outbox');
          // A peer can finish a paused row while this tab has no reason to drain.
          this.channel.onmessage = ({ data: id }) => {
            if (typeof id !== 'string' || !this.revisions.has(id)) return;
            const check = db.transaction('sends').objectStore('sends').getKey(id);
            check.onsuccess = () => {
              if (check.result === undefined && this.revisions.delete(id)) this.superseded(id);
            };
          };
        }
        window.addEventListener('pagehide', this.savePending);
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }));
  }
  // Reassign only on explicit confirmation. The owner, hold and revision change
  // together, so even another open window cannot dispatch the old record.
  async legacy(source: string, claim: boolean, active: () => boolean) {
    if (!globalThis.indexedDB || !source || source === this.endpoint) return [];
    const db = await this.open();
    return new Promise<SavedSceneSend[]>((resolve, reject) => {
      const tx = db.transaction('sends', claim ? 'readwrite' : 'readonly');
      const cursor = tx.objectStore('sends').openCursor();
      const drafts: SavedSceneSend[] = [];
      const restored: string[] = [];
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c || !active()) {
          if (c) tx.abort();
          return;
        }
        const row: SavedSceneSend = c.value;
        if (row.endpoint === source && row.attachment?.delivery !== 'accepted') {
          if (claim && row.editText !== undefined) {
            const { key, pending } = pendingEdit(row);
            if (pending !== null) {
              row.editText = pending;
              restored.push(key);
            }
          }
          const draft = recoverSend(row, this.endpoint);
          drafts.push(draft);
          if (!claim) return;
          c.update(draft);
        }
        c.continue();
      };
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => {
        if (claim) for (const row of drafts) this.revisions.set(row.id, row.revision!);
        for (const key of restored) sessionStorage.removeItem(key);
        resolve(drafts.sort(sendOrder));
      };
    });
  }
  async read(): Promise<SavedSceneSend[]> {
    if (!(globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB)
      return [...this.memory.values()]
        .filter((row) => row.endpoint === this.endpoint)
        .sort(sendOrder);
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('sends', 'readwrite');
      const store = transaction.objectStore('sends');
      const request = store.getAll();
      const restored: string[] = [];
      const rows: SavedSceneSend[] = [];
      request.onsuccess = () => {
        for (const row of request.result as SavedSceneSend[]) {
          if (row.endpoint !== this.endpoint) continue;
          let revision = row.revision ?? 0;
          if (row.editText !== undefined) {
            const { key, pending } = pendingEdit(row);
            if (pending !== null) {
              row.editText = pending;
              row.revision = ++revision;
              store.put(row);
              restored.push(key);
            }
          }
          this.revisions.set(row.id, revision);
          rows.push(row);
        }
      };
      transaction.oncomplete = () => {
        for (const key of restored) sessionStorage.removeItem(key);
        resolve(rows.sort(sendOrder));
      };
      transaction.onabort = () => reject(transaction.error);
    });
  }
  create(row: SavedSceneSend) {
    this.revisions.set(row.id, null);
    return this.write(row);
  }
  async checkpoint(row: SavedSceneSend) {
    this.pendingDrafts.set(row.id, row);
    try {
      await this.write(row);
    } finally {
      if (this.pendingDrafts.get(row.id) === row) this.pendingDrafts.delete(row.id);
    }
  }
  async write(row: SavedSceneSend | string) {
    if (!(globalThis as typeof globalThis & { indexedDB?: IDBFactory }).indexedDB) {
      if (typeof row === 'string') this.memory.delete(row);
      else this.memory.set(row.id, row);
      return;
    }
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('sends', 'readwrite');
      const store = transaction.objectStore('sends');
      const id = typeof row === 'string' ? row : row.id;
      // Claim and checkpoint in the same transaction. An older tab cannot
      // overwrite an edit, take a second delivery, or recreate a removed row.
      const request = store.get(id);
      let revision: number | undefined;
      request.onsuccess = () => {
        const current: SavedSceneSend | undefined = request.result;
        const expected = this.revisions.get(id);
        if (
          (current && current.endpoint !== this.endpoint) ||
          (current ? (current.revision ?? 0) : null) !== expected
        )
          return;
        revision = (expected ?? 0) + 1;
        if (typeof row === 'string') store.delete(id);
        else
          store.put({
            ...row,
            revision,
            files: row.files.map(({ previewUrl: _preview, ...file }) => file),
          });
      };
      transaction.oncomplete = () => {
        if (revision === undefined) {
          this.revisions.delete(id);
          this.superseded(id);
          reject(new Error('Queue entry changed in another window'));
          return;
        }
        if (typeof row === 'string') {
          this.revisions.delete(id);
          this.channel?.postMessage(id);
        } else this.revisions.set(id, revision);
        resolve();
      };
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
  }
  close() {
    void this.database?.then((db) => {
      window.removeEventListener('pagehide', this.savePending);
      this.channel?.close();
      this.channel = undefined;
      db.close();
    });
    this.memory.clear();
  }
}

export function recoverSend(row: SavedSceneSend, endpoint: string): SavedSceneSend {
  const status = row.attachment?.delivery;
  return {
    id: row.id,
    endpoint,
    scene: row.scene,
    files: row.files,
    createdAt: row.createdAt,
    order: row.order,
    commandVersion: row.commandVersion,
    revision: (row.revision ?? 0) + 1,
    text: row.text,
    editText: row.editText,
    // A recovered draft is never part of automatic dispatch. Drop old
    // permission plans, Work dispatches and in-flight delivery state.
    phase: 'failed',
    recovered:
      row.phase === 'sending' || status === 'sending' || status === 'unknown'
        ? 'uncertain'
        : 'draft',
    attachment: row.attachment ? { delivery: 'pending' } : undefined,
  };
}
