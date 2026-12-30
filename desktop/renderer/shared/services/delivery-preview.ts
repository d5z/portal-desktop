import type { BeingFile } from '../../../shared/files/being';
import {
  MAX_HOME_PREVIEW,
  type HomeFilePreview,
  type HomeFilesAPI,
} from '../../../shared/home/api';
import { t } from '../locales/common';

type Receipt = Pick<BeingFile, 'path' | 'sha256' | 'size'>;
type Content = { blob: Blob; changedTo?: string };
type Source = Pick<HomeFilesAPI, 'preview'> & {
  checkFileAccess?: (signal: AbortSignal) => Promise<string>;
  onInvalidate?: () => void;
};
type Mounted = { verified?: Blob; listeners: Set<(blob?: Blob) => void> };
export type DeliveryVersion = Pick<BeingFile, 'sha256'>;
export type DeliveryPreview = HomeFilePreview & {
  deliveredSha256?: string;
  changedTo?: string;
  currentOnly?: boolean;
};

const receiptKey = (file: Receipt) => JSON.stringify([file.path, file.sha256?.toLowerCase()]);

// One queue and one set of immutable, verified receipts per Home session.
export function deliveryPreview(files: Source, cacheReceipts = true) {
  const cached = new Map<string, Blob>();
  const pending = new Map<string, { promise: Promise<Content>; readers: Set<AbortSignal> }>();
  const mounted = new Map<string, Mounted>();
  const queue: (() => void)[] = [];
  let owner: string | undefined;
  let generation = 0,
    used = 0,
    running = 0;

  function invalidate() {
    generation++;
    pending.clear();
    cached.clear();
    used = 0;
    for (const view of mounted.values()) {
      view.verified = undefined;
      for (const notify of view.listeners) notify(undefined);
    }
    files.onInvalidate?.();
  }

  function check(ticket: number) {
    if (ticket !== generation) throw new Error(t('approvalChanged'));
  }

  async function revalidate(ticket: number, signal: AbortSignal) {
    if (!files.checkFileAccess) return;
    try {
      const current = await files.checkFileAccess(signal);
      if (current !== owner) throw new Error(t('approvalChanged'));
    } catch (error) {
      if (!signal.aborted && ticket === generation) invalidate();
      throw error;
    }
  }

  async function read(file: Receipt, key: string, readers: Set<AbortSignal>) {
    const ticket = generation;
    const active = () => {
      if (!readers.size) throw new DOMException('Offscreen', 'AbortError');
      check(ticket);
    };
    if (running >= 2) await new Promise<void>((resolve) => queue.push(resolve));
    else running++;
    try {
      active();
      let result: HomeFilePreview;
      try {
        result = await files.preview(file.path);
      } catch (error) {
        // A failed read may be a revoked grant or just a missing file.
        active();
        if (owner) await revalidate(ticket, AbortSignal.timeout(15000));
        throw error;
      }
      active();
      if (files.checkFileAccess) {
        if (!result.owner || (owner !== undefined && owner !== result.owner)) {
          invalidate();
          throw new Error(t('approvalChanged'));
        }
        owner = result.owner;
      }
      if (result.bytes.byteLength > MAX_HOME_PREVIEW) throw new Error(t('deliveryFailed'));
      // Copy the exact returned view once. The digest and the renderer use this same snapshot.
      const data = new Uint8Array(result.bytes);
      const blob = new Blob([data]);
      if (!file.sha256) return { blob };
      const digest = await crypto.subtle.digest('SHA-256', data);
      active();
      const actual = Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('');
      if (actual !== file.sha256.toLowerCase()) return { blob, changedTo: actual };
      if (cacheReceipts) {
        used += blob.size;
        while (cached.size && (used > 24 * 1024 * 1024 || cached.size >= 48)) {
          const oldest = cached.keys().next().value!;
          used -= cached.get(oldest)!.size;
          cached.delete(oldest);
        }
        cached.set(key, blob);
      }
      return { blob };
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }

  async function load(
    file: Receipt,
    signal: AbortSignal,
    mode: 'cover' | 'viewer' = 'cover',
  ): Promise<Content> {
    signal.throwIfAborted();
    const ticket = generation;
    const key = receiptKey(file);
    const hit = cached.get(key) ?? mounted.get(key)?.verified;
    if (hit) {
      await revalidate(ticket, signal);
      signal.throwIfAborted();
      check(ticket);
      const view = mounted.get(key);
      if (view) view.verified = hit;
      return { blob: hit };
    }
    // Only a live read of the same receipt can be joined. A path and size are mutable.
    let flight = pending.get(key);
    if (!flight?.readers.size) {
      const readers = new Set([signal]);
      const promise = read(file, key, readers).finally(() => {
        if (pending.get(key)?.readers === readers) pending.delete(key);
      });
      flight = { promise, readers };
      if (file.sha256) pending.set(key, flight);
    }
    const { readers, promise } = flight;
    readers.add(signal);
    const cancel = () => readers.delete(signal);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const content = await promise;
      signal.throwIfAborted();
      check(ticket);
      const view = mounted.get(key);
      if (view && !content.changedTo) {
        // While mounted, the visible cover still owns its Blob after history eviction.
        if (file.sha256 && cacheReceipts) view.verified = content.blob;
        if (mode === 'viewer') for (const notify of view.listeners) notify(content.blob);
      }
      return content;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  return {
    load,
    watch(file: Receipt, notify: (blob?: Blob) => void) {
      const key = receiptKey(file);
      const view = mounted.get(key) ?? { listeners: new Set() };
      view.listeners.add(notify);
      mounted.set(key, view);
      return () => {
        view.listeners.delete(notify);
        if (!view.listeners.size) mounted.delete(key);
      };
    },
    async open(
      path: string,
      version: DeliveryVersion | undefined,
      signal: AbortSignal,
    ): Promise<DeliveryPreview> {
      const ticket = generation;
      const sha256 = version?.sha256;
      const { blob, changedTo } = await load({ path, sha256 }, signal, 'viewer');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      signal.throwIfAborted();
      check(ticket);
      return {
        path,
        name: path.split('/').pop()!,
        bytes,
        deliveredSha256: sha256,
        changedTo,
        currentOnly: !!version && !sha256,
      };
    },
  };
}
