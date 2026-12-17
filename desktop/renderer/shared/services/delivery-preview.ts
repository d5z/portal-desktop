import type { BeingFile } from '../../../shared/files/being';
import { MAX_HOME_PREVIEW, type HomeFilesAPI } from '../../../shared/home/api';

type Receipt = Pick<BeingFile, 'path' | 'size' | 'sha256'>;

// Scope both the queue and immutable receipts to the active Home identity.
export function deliveryPreview(files: Pick<HomeFilesAPI, 'preview'>, cacheReceipts = true) {
  const cached = new Map<string, Blob>();
  const pending = new Map<string, { promise: Promise<Blob>; readers: Set<AbortSignal> }>();
  const queue: (() => void)[] = [];
  let used = 0,
    running = 0;

  async function read(file: Receipt, key: string, readers: Set<AbortSignal>) {
    if (running >= 2) await new Promise<void>((resolve) => queue.push(resolve));
    else running++;
    try {
      if (!readers.size) throw new DOMException('Offscreen', 'AbortError');
      const { bytes } = await files.preview(file.path);
      if (!readers.size || bytes.byteLength > MAX_HOME_PREVIEW) throw new Error('unavailable');
      const blob = new Blob([new Uint8Array(bytes)]);
      if (cacheReceipts && file.sha256) {
        used += blob.size;
        while (cached.size && (used > 24 * 1024 * 1024 || cached.size >= 48)) {
          const oldest = cached.keys().next().value!;
          used -= cached.get(oldest)!.size;
          cached.delete(oldest);
        }
        cached.set(key, blob);
      }
      return blob;
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }
  return {
    load(file: Receipt, signal: AbortSignal) {
      const key = JSON.stringify([file.path, file.sha256, file.size]);
      const hit = cached.get(key);
      if (hit) return Promise.resolve(hit);
      const existing = pending.get(key);
      const readers = existing?.readers ?? new Set<AbortSignal>();
      readers.add(signal);
      signal.addEventListener('abort', () => readers.delete(signal), { once: true });
      if (existing) return existing.promise;
      const promise = read(file, key, readers).finally(() => pending.delete(key));
      pending.set(key, { promise, readers });
      return promise;
    },
  };
}
