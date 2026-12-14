// This document runs only at the previous storage origin. The trusted shell
// initiates the transfer and acknowledges each batch after its transaction commits.
const shell = document.querySelector<HTMLMetaElement>('meta[name=shell]')!.content;
window.addEventListener('message', function receive(event) {
  if (
    event.source !== parent ||
    event.origin !== shell ||
    event.data !== 'import-chat-v1' ||
    !event.ports[0]
  )
    return;
  window.removeEventListener('message', receive);
  const port = event.ports[0];
  async function copy() {
    for (const { name } of await indexedDB.databases()) {
      if (
        !name ||
        !(
          name.startsWith('loom-history-') ||
          name === 'portal-scene-outbox' ||
          name === 'town-intelligent-ui'
        )
      )
        continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        for (const store of db.objectStoreNames) {
          if (!['messages', 'meta', 'sends', 'state'].includes(store)) continue;
          let after: IDBValidKey | undefined;
          while (true) {
            const source = db.transaction(store).objectStore(store);
            const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true);
            const count = store === 'sends' ? 1 : 256;
            const keys = source.getAllKeys(range, count);
            const rows = source.getAll(range, count);
            await new Promise<void>((resolve, reject) => {
              source.transaction.oncomplete = () => resolve();
              source.transaction.onabort = () => reject(source.transaction.error);
            });
            if (!keys.result.length) break;
            await new Promise<void>((resolve) => {
              port.onmessage = () => resolve();
              port.postMessage({ name, store, rows: rows.result, keys: keys.result });
            });
            if (keys.result.length < count) break;
            after = keys.result.at(-1);
          }
        }
      } finally {
        db.close();
      }
    }
    const preferences = Object.entries(localStorage).filter(([key]) =>
      /^(?:loom-history-.*:epoch$|beings:scene-sbs:|attachment-image-sizes-v1$|beings:closed-work-card:|beings:intelligent-ui)/.test(
        key,
      ),
    );
    port.postMessage({ done: true, preferences });
  }
  void copy().catch(() => port.postMessage({ failed: true }));
});
export {};
