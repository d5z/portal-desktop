import { openHistoryDatabase } from './history-cache';

// Keep the source intact. A retry can replay committed batches until the marker
// is saved. No conversation may open a writer before the transfer finishes.
const marker = 'beings:chat-storage-v1';
let migration: Promise<void> | undefined;

export function migrateChatStorage() {
  if (localStorage.getItem(marker)) return Promise.resolve();
  return (migration ??= copyStorage().finally(() => {
    migration = undefined;
  }));
}

async function copyStorage() {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  frame.src = 'beings://chat/legacy-storage.html';
  const { port1, port2 } = new MessageChannel();
  const databases = new Map<string, IDBDatabase>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const reset = () => {
        clearTimeout(timeout);
        timeout = setTimeout(() => reject(new Error('Chat import stalled')), 30000);
      };
      reset();
      frame.onload = () =>
        frame.contentWindow?.postMessage('import-chat-v1', 'beings://chat', [port2]);
      frame.onerror = port1.onmessageerror = reject;
      port1.onmessage = ({ data }) => {
        reset();
        if (data.done) {
          try {
            for (const [key, value] of data.preferences)
              if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
            localStorage.setItem(marker, '1');
            resolve();
          } catch (error) {
            reject(error);
          }
          return;
        }
        if (data.failed) {
          reject(new Error('Chat import failed'));
          return;
        }
        void writeBatch(data, databases).then(() => port1.postMessage('next'), reject);
      };
      document.body.append(frame);
    });
  } finally {
    clearTimeout(timeout);
    port1.close();
    frame.remove();
    for (const db of databases.values()) db.close();
  }
}

async function writeBatch(
  {
    name,
    store,
    rows,
    keys,
  }: { name: string; store: string; rows: unknown[]; keys: IDBValidKey[] },
  databases: Map<string, IDBDatabase>,
) {
  const history = name.startsWith('loom-history-');
  const allowed = history
    ? ['messages', 'meta']
    : name === 'portal-scene-outbox'
      ? ['sends']
      : name === 'town-intelligent-ui'
        ? ['state']
        : [];
  if (!allowed.includes(store) || !Array.isArray(rows) || rows.length !== keys.length)
    throw new Error('Invalid chat import');
  let db = databases.get(name);
  if (!db) {
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = history ? openHistoryDatabase(name) : indexedDB.open(name, 1);
      if (!history)
        request.onupgradeneeded = () => {
          if (store === 'sends') request.result.createObjectStore(store, { keyPath: 'id' });
          else request.result.createObjectStore(store);
        };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    databases.set(name, db);
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const target = tx.objectStore(store);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    rows.forEach((row, index) => {
      const key = keys[index];
      const existing = target.getKey(key);
      existing.onsuccess = () => {
        if (existing.result === undefined)
          target.add(row, target.keyPath === null ? key : undefined);
      };
    });
  });
}
