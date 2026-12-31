import { ImagePreviewCache } from '../attachments/services/image-preview-cache';
import type { AttachmentMessage } from '../attachments/services/messages';
import { imageBlob } from '../attachments/services/image-previews';
import { remoteImageName } from '../../../shared/files/images';
import { ActivityDetails } from './activity-details';
import {
  imageMessageId,
  queuedMessageRef,
  userHistoryContent,
  MAX_CHAT_REQUEST_BYTES,
  type ImagePart,
} from '../../../shared/chat/content';
import {
  attachmentMessageId,
  localAttachmentMessageId,
  readLocalAttachmentNote,
} from '../../../shared/chat/guide';
import type { SceneSummary } from '../services/client-commands';
import { t } from '../../locales/chat-runtime';
import { messageScene } from '../models/scenes';
import type { ChatConnectorRecord } from '../../../shared/chat/connectors';

// Store and restore all scenes together; only network pages have a display preference.
// Changing the visible scope never changes the cache cursor.
// Store confirmed messages and the local Connector summaries that belong to them.
export interface HistoryMessage {
  seq: number;
  role: string;
  content: string;
  at?: string;
  from?: string;
  type?: string;
  scene_id?: string;
  scene_label?: string;
  /** Only set from the user row's wire metadata, never a local echo. */
  queuedRef?: string;
  attachmentRef?: string;
  /** A legacy caption match can be superseded by a later client_ref. */
  imageSource?: 'caption' | 'client_ref';
  missingImage?: boolean;
  connectorRecords?: ChatConnectorRecord[];
  // Local summary only. Tool traces remain session-only.
  replyFailure?: 'noReplyProduced' | 'workLoopStopped' | null;
  proactive?: boolean;
}

// Older clients cached the transport note as part of the user caption.
// Recover only the rows already being read, without rewriting the source cache.
function readCachedRow(row: HistoryMessage): HistoryMessage {
  if (row.role !== 'user') return row;
  const note = readLocalAttachmentNote(row.content);
  if (!note) return row;
  const restored = { ...row, content: note.text, attachmentRef: row.attachmentRef ?? note.ref };
  delete restored.missingImage;
  return restored;
}

/** A history page is an upsert, never a replacement for the local transcript. */
export function mergeHistoryRow(
  previous: HistoryMessage | undefined,
  incoming: HistoryMessage,
): HistoryMessage {
  // Overlapping recovery pages and late cache writes can replay an older
  // partial for the same sequence. Keep the final text and status together.
  if (previous?.from === 'final' && previous.content.trim() && incoming.from === 'partial')
    incoming = { ...incoming, content: previous.content, from: previous.from };

  // An empty snapshot is not a deletion: retain the last readable copy.
  const row: HistoryMessage = {
    seq: Number(incoming.seq),
    role: incoming.role,
    content: incoming.content.trim() ? incoming.content : previous?.content || incoming.content,
  };
  const attachment =
    previous?.attachmentRef &&
    (!incoming.attachmentRef ||
      incoming.imageSource === 'caption' ||
      (previous.imageSource === 'client_ref' && incoming.imageSource !== 'client_ref'))
      ? previous
      : incoming;
  if (row.role === 'user' && attachment.attachmentRef) {
    row.attachmentRef = attachment.attachmentRef;
    if (attachment.imageSource) row.imageSource = attachment.imageSource;
  } else if (incoming.missingImage || previous?.missingImage) row.missingImage = true;
  const proactive = incoming.proactive ?? previous?.proactive;
  if (typeof proactive === 'boolean') row.proactive = proactive;
  for (const key of ['at', 'from', 'type', 'scene_id', 'scene_label'] as const) {
    const value = key === 'scene_label' ? messageScene(incoming).sceneLabel : incoming[key];
    // Older servers and partial snapshots can omit scene metadata. Do not move
    // a known row out of its scene index when merging such a response.
    if (typeof value === 'string' && value) row[key] = value;
    else if (previous?.[key]) row[key] = previous[key];
  }
  if (previous?.connectorRecords) row.connectorRecords = previous.connectorRecords;
  if (
    row.role === 'user' &&
    previous?.role === 'user' &&
    row.scene_id === previous.scene_id &&
    row.content === previous.content &&
    previous.replyFailure !== undefined
  )
    row.replyFailure = previous.replyFailure;
  return row;
}

// Old caches kept the reference without its source. Only a server receipt can
// disambiguate two such rows, regardless of which one has the higher sequence.
function clearDisplacedImage(row: HistoryMessage, receipts: HistoryMessage[]) {
  if (
    row.attachmentRef &&
    row.imageSource !== 'client_ref' &&
    receipts.some(
      (receipt) =>
        receipt.scene_id === row.scene_id &&
        receipt.attachmentRef === row.attachmentRef &&
        receipt.seq !== row.seq,
    )
  ) {
    delete row.attachmentRef;
    delete row.imageSource;
  }
}

export function normalizeHistoryRows(
  messages: unknown,
  includeLocalRecords = false,
  onImages?: (row: HistoryMessage, images: ImagePart[]) => void,
): HistoryMessage[] {
  const rows = new Map<number, HistoryMessage>();
  if (!Array.isArray(messages)) return [];
  for (const message of messages) {
    if (!message || !Number.isSafeInteger(Number(message.seq)) || Number(message.seq) <= 0)
      continue;
    // Breath markers in the history protocol need not carry a chat role.
    const role =
      typeof message.role === 'string'
        ? message.role
        : message.from === 'system' || message.type === 'marker'
          ? 'system'
          : null;
    if (!role) continue;
    const user = role === 'user' ? userHistoryContent(message.content) : undefined;
    const content = user?.text ?? message.content;
    if (typeof content !== 'string') continue;
    const ref =
      message.scene_meta?.client_ref ?? (includeLocalRecords ? message.attachmentRef : undefined);
    const attachmentRef =
      typeof ref === 'string' &&
      (attachmentMessageId.test(ref) ||
        localAttachmentMessageId.test(ref) ||
        imageMessageId.test(ref))
        ? ref
        : user?.ref;
    const row = mergeHistoryRow(rows.get(Number(message.seq)), {
      ...message,
      role,
      content,
      attachmentRef,
      imageSource:
        message.scene_meta?.client_ref && attachmentRef && imageMessageId.test(attachmentRef)
          ? 'client_ref'
          : includeLocalRecords
            ? message.imageSource
            : undefined,
      missingImage:
        role === 'user' &&
        !attachmentRef &&
        (Array.isArray(message.content) || (includeLocalRecords && message.missingImage === true)),
    });
    // userHistoryContent validated every block. Keep image data out of message
    // rows, search results and cursor bookkeeping.
    if (onImages && user && Array.isArray(message.content))
      onImages(row, message.content.slice(message.content[0].type === 'text' ? 1 : 0));
    if (
      role === 'user' &&
      typeof ref === 'string' &&
      queuedMessageRef.test(ref) &&
      typeof message.scene_id === 'string' &&
      message.scene_id &&
      !includeLocalRecords
    )
      row.queuedRef = ref;
    if (includeLocalRecords && message.connectorRecords)
      row.connectorRecords = message.connectorRecords;
    if (
      includeLocalRecords &&
      row.role === 'user' &&
      (message.replyFailure === 'workLoopStopped' ||
        message.replyFailure === 'noReplyProduced' ||
        message.replyFailure === null)
    )
      row.replyFailure = message.replyFailure;
    rows.set(row.seq, row);
  }
  const ordered = [...rows.values()].sort((a, b) => a.seq - b.seq);
  if (includeLocalRecords) {
    const receipts = ordered.filter((row) => row.imageSource === 'client_ref');
    for (const row of ordered) clearDisplacedImage(row, receipts);
  }
  return ordered;
}

export function historyCacheDatabaseName(endpoint: string) {
  // Keep the environment segment in the database name and the epoch key.
  if (/^(?:home|loom):(?:(?:dev|cn):)?[^:]+:[^:]+$/.test(endpoint))
    return `loom-history-${encodeURIComponent(endpoint)}`;
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    // Credentials, query parameters, theme and frame revision are never identity.
    const scope = url.origin + url.pathname.replace(/\/+$/, '');
    return `loom-history-${encodeURIComponent(scope)}`;
  } catch {
    return null;
  }
}

export function cachedHistoryEpoch(endpoint: string): string | null {
  const name = historyCacheDatabaseName(endpoint);
  try {
    return name ? localStorage.getItem(`${name}:epoch`) : null;
  } catch {
    return null;
  }
}

function transactionDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () =>
      reject(tx.error || new Error('History cache transaction failed'));
  });
}

export function openHistoryDatabase(name: string) {
  const request = indexedDB.open(name, 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains('messages'))
      db.createObjectStore('messages', { keyPath: 'seq' });
    if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    const messages = request.transaction!.objectStore('messages');
    if (!messages.indexNames.contains('scene')) messages.createIndex('scene', 'scene_id');
  };
  return request;
}

export interface AttachmentPreviews {
  images: { name: string; blob: Blob }[];
  unavailable?: 'read' | 'size';
  localNames?: string[];
  documentSync?: import('../attachments/services/document-sync').DocumentSync;
}

// Older structured history has a sequence but no client_ref. This local key
// must never participate in receipt matching or be sent to Heart.
export function historyImageReference(seq: number) {
  return 'history:' + seq;
}

export class HistoryCache {
  // Only committed records may replace resident message bodies.
  private stored = new Set<number>();
  readonly activity = new ActivityDetails(() => {
    for (const listener of this.committed) listener();
  });
  // A backwards page already scanned the intervening scenes. Retain only the
  // routing fields of skipped rows near the reader, never the message bodies.
  private skipped = new Map<number, Pick<HistoryMessage, 'scene_id' | 'role'>>();

  // Only a single server page can confirm that two nonconsecutive numbers
  // are neighbors. Never infer this from a scene, a cache write or a search hit.
  remoteNext = new Map<number, number>();
  coversRemoteGap(after: number, before: number) {
    // A local-only message can split one confirmed server gap into several
    // smaller ones. Keep reading it from IndexedDB without probing either side.
    if ((this.remoteNext.get(after) ?? 0) >= before) return true;
    for (const [start, end] of this.remoteNext) if (start < after && end >= before) return true;
    return false;
  }

  rememberPage(rows: HistoryMessage[], { after = 0, includePrefix = false } = {}) {
    let previous = includePrefix ? after : undefined;
    for (const { seq } of rows) {
      // Overlap before the requested cursor can repair local rows, but tells
      // us nothing about the numbers between those rows and the cursor.
      if (seq <= after) continue;
      if (previous !== undefined) {
        if (seq > previous + 1) this.remoteNext.set(previous, seq);
        else this.remoteNext.delete(previous);
      }
      previous = seq;
    }
    // Cover the retained first page, two tail pages, viewport and both
    // 64-row margins. A prepend must not evict the edges still on screen.
    while (this.remoteNext.size > 320) this.remoteNext.delete(this.remoteNext.keys().next().value!);
  }

  release(seq: number) {
    this.stored.delete(seq);
  }

  needsGapRead(
    after: number,
    before: number,
    include: (row: Pick<HistoryMessage, 'scene_id' | 'role'>) => boolean,
  ) {
    // Search and scene restoration can also introduce gaps before the first eviction.
    for (let seq = after + 1; seq < before; seq++) {
      const row = this.skipped.get(seq);
      if (!row || include(row)) return true;
    }
    return false;
  }
  private committed = new Set<() => void>();
  onCommit(listener: () => void) {
    this.committed.add(listener);
    return () => {
      this.committed.delete(listener);
    };
  }
  hasStored(seq: number) {
    return this.stored.has(seq);
  }
  private previews = new ImagePreviewCache<AttachmentPreviews>(48);
  private previewListeners = new Set<(key: string, value: AttachmentPreviews) => void>();
  watchPreviews(
    scene: string,
    ref: string,
    seq: number | undefined,
    display: (value: AttachmentPreviews) => void,
  ) {
    // A later page can supply client_ref for an older, sequence-only photo.
    const fallback = seq && imageMessageId.test(ref) ? historyImageReference(seq) : undefined;
    const load = async () => {
      const local = await this.readPreviews(scene, ref);
      if (
        !fallback ||
        (local.images.length && local.images.every(({ blob }) => !(blob instanceof File)))
      )
        return local;
      const older = await this.readPreviews(scene, fallback);
      return older.images.length || older.unavailable ? older : local;
    };
    let pending = true;
    const listener = (key: string, value: AttachmentPreviews) => {
      if (key !== `${scene}\0${ref}` && (!fallback || key !== `${scene}\0${fallback}`)) return;
      pending = false;
      display(value);
    };
    this.previewListeners.add(listener);
    void load()
      .catch(() => ({ images: [], unavailable: 'read' as const }))
      .then((value) => {
        if (pending) display(value);
      });
    return () => {
      pending = false;
      this.previewListeners.delete(listener);
    };
  }
  private rememberPreviews(
    scene: string,
    ref: string,
    previews: AttachmentPreviews,
    notify = true,
  ) {
    if (this.closed) return;
    const key = `${scene}\0${ref}`;
    const bytes = previews.images.reduce((sum, image) => sum + image.blob.size, 0);
    this.previews.set(key, previews, bytes);
    if (notify) for (const listener of this.previewListeners) listener(key, previews);
  }
  peekPreviews(scene: string, ref: string) {
    return this.previews.get(`${scene}\0${ref}`);
  }
  // Keep the existing image record compatible with older clients. Only recovery metadata
  // are cached for local documents, never their contents or full paths.
  async savePreviews(scene: string, ref: string, previews: AttachmentPreviews) {
    const db = await this.open();
    if (!db || this.closed) return false;
    const tx = db.transaction('meta', 'readwrite');
    const meta = tx.objectStore('meta');
    const key = ['images', scene, ref];
    const sync = previews.documentSync;
    if (!sync) meta.put({ key, ...previews });
    else {
      // The outbox and a manual repair can finish in either order. Merge their
      // checkpoints in the same transaction so a later receipt cannot undo a repair.
      const read = meta.get(key);
      read.onsuccess = () => {
        const previous: AttachmentPreviews | undefined = read.result;
        if (previous?.documentSync?.key === sync.key) {
          const files = sync.files.map((file, index) => {
            const saved = previous.documentSync!.files[index];
            if (saved?.uploadKey !== file.uploadKey) return file;
            return {
              ...file,
              uploadedId: file.uploadedId ?? saved.uploadedId,
              syncedId: file.syncedId ?? saved.syncedId,
            };
          });
          previews = {
            ...previews,
            images: previews.images.length ? previews.images : previous.images,
            documentSync: { ...sync, files },
          };
        }
        meta.put({ key, ...previews });
        // Reserve the binding before creation. Discovery can see a committed
        // record even when the response with its message ID never arrived.
        for (const file of sync.files)
          if (file.uploadedId)
            meta.put({ key: ['document-sync', scene, [file.uploadedId]], text: '' });
        const batch = sync.files.flatMap((file) => file.attachmentId ?? []);
        if (batch.length) meta.put({ key: ['document-sync', scene, batch], text: sync.text });
      };
    }
    await transactionDone(tx);
    this.rememberPreviews(scene, ref, previews);
    return true;
  }

  // File-only repairs appear in gateway discovery, but belong to an existing
  // message. Check their keys without loading images or scanning history.
  async repairedDocuments(records: AttachmentMessage[]) {
    const ids = new Set<string>();
    if (!records.length) return ids;
    const db = await this.open();
    if (!db || this.closed) return ids;
    const tx = db.transaction('meta', 'readonly');
    const meta = tx.objectStore('meta');
    for (const { channel, scene_id, message_id, parts } of records) {
      if (channel !== 'portal') continue;
      const batch = parts.flatMap((part) => (part.type === 'attachment' ? part.attachment_id : []));
      const read = meta.get(['document-sync', scene_id, batch]);
      read.onsuccess = () => {
        if (!read.result) return;
        const text = parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
        if (read.result.text === text) ids.add(message_id);
      };
    }
    await transactionDone(tx);
    return ids;
  }

  async readPreviews(scene: string, ref: string): Promise<AttachmentPreviews> {
    const cached = this.peekPreviews(scene, ref);
    if (cached) return cached;
    const db = await this.open();
    if (!db || this.closed) return { images: [], unavailable: 'read' };
    const tx = db.transaction('meta', 'readonly');
    const result = tx.objectStore('meta').get(['images', scene, ref]);
    await transactionDone(tx);
    const found = {
      images: result.result?.images ?? [],
      localNames: result.result?.localNames,
      documentSync: result.result?.documentSync,
    };
    this.rememberPreviews(scene, ref, found, false);
    return found;
  }

  networkRows(messages: unknown) {
    return normalizeHistoryRows(messages, false, (row, parts) => {
      const scene = row.scene_id ?? '';
      const ref = row.attachmentRef ?? historyImageReference(row.seq);
      if (row.attachmentRef && !imageMessageId.test(row.attachmentRef)) return;
      void this.restoreImages(scene, ref, parts);
    });
  }

  private async restoreImages(scene: string, ref: string, parts: ImagePart[]) {
    const saved = await this.readPreviews(scene, ref).catch(() => undefined);
    if (this.closed) return;
    // Old Web clients could persist a File whose original path is no longer readable.
    if (saved?.images.length && saved.images.every(({ blob }) => !(blob instanceof File))) return;
    if (parts.reduce((sum, part) => sum + part.data.length, 0) > MAX_CHAT_REQUEST_BYTES) {
      this.rememberPreviews(scene, ref, { images: [], unavailable: 'size' });
      return;
    }
    const images = parts.map(({ media_type, data }, index) => ({
      name: saved?.images[index]?.name ?? remoteImageName('image-' + (index + 1), media_type),
      blob: imageBlob(media_type, data),
    }));
    // The history itself is durable. It remains viewable when browser storage is blocked.
    if (!(await this.savePreviews(scene, ref, { images }).catch(() => false)))
      this.rememberPreviews(scene, ref, { images });
  }

  async readMessages(seqs: number[]) {
    const db = await this.open();
    if (!db || this.closed) return [];
    const tx = db.transaction('messages', 'readonly');
    const done = transactionDone(tx);
    const store = tx.objectStore('messages');
    const reads = seqs.map((seq) => store.get(seq));
    await done;
    const rows = reads.flatMap((read) => (read.result ? [readCachedRow(read.result)] : []));
    // Search can reinsert an entire context using this path, bypassing readBefore.
    for (const row of rows) this.stored.add(row.seq);
    return rows;
  }

  private database: IDBDatabase | null = null;
  private opening?: Promise<IDBDatabase | null>;
  private closed = false;
  private name: string | null;
  constructor(
    endpoint: string,
    readonly epoch = cachedHistoryEpoch(endpoint),
  ) {
    const name = historyCacheDatabaseName(endpoint);
    this.name = name && this.epoch ? `${name}:epoch:${encodeURIComponent(this.epoch)}` : name;
  }

  private open(): Promise<IDBDatabase | null> {
    if (this.closed || !this.name || typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (this.opening) return this.opening;
    this.opening = new Promise((resolve) => {
      let settled = false;
      const finish = (db: IDBDatabase | null) => {
        if (settled) {
          db?.close();
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.database = db;
        resolve(db);
      };
      const timer = setTimeout(() => finish(null), 1500);
      try {
        const request = openHistoryDatabase(this.name!);
        request.onsuccess = () => {
          const db = request.result;
          if (this.closed) {
            db.close();
            finish(null);
            return;
          }
          db.onversionchange = () => this.close();
          finish(db);
        };
        request.onerror = () => finish(null);
        // A blocked open falls back to the network after the timeout.
      } catch {
        finish(null);
      }
    });
    return this.opening;
  }

  async read(
    limit = Infinity,
    track = true,
  ): Promise<{ messages: HistoryMessage[]; lastSeq: number } | null> {
    try {
      const db = await this.open();
      if (!db || this.closed) return null;
      // Read messages and cursor from the same snapshot.
      const tx = db.transaction(['messages', 'meta'], 'readonly');
      const done = transactionDone(tx);
      void done.catch(() => {});
      const messages: HistoryMessage[] = [];
      let lastSeq: number | undefined;
      const meta = tx.objectStore('meta').get('state');
      meta.onsuccess = () => {
        const saved = meta.result?.lastSeq;
        if (Number.isSafeInteger(saved) && saved >= 0) lastSeq = saved;
      };
      const cursor = tx.objectStore('messages').openCursor(null, 'prev');
      cursor.onsuccess = () => {
        if (!cursor.result || messages.length >= limit) return;
        messages.push(readCachedRow(cursor.result.value));
        cursor.result.continue();
      };
      await done;
      if (!messages.length) return null;
      if (track) for (const row of messages) this.stored.add(row.seq);
      // Targeted reads can cache rows beyond the fully synchronized range.
      // Only legacy databases without metadata may infer a cursor from rows.
      return {
        messages: messages.reverse(),
        lastSeq: lastSeq ?? messages.reduce((seq, message) => Math.max(seq, message.seq), 0),
      };
    } catch {
      return null;
    }
  }

  /** Scan without moving the cursor. Only transcript reads need eviction tracking. */
  async readBefore(
    before: number,
    limit: number,
    include: (message: HistoryMessage) => boolean = () => true,
    window?: { after?: number; direction?: 'next' | 'prev' },
  ): Promise<HistoryMessage[]> {
    try {
      const db = await this.open();
      if (!db || this.closed) return [];
      const tx = db.transaction('messages', 'readonly'),
        done = transactionDone(tx),
        messages: HistoryMessage[] = [];
      const direction = window?.direction ?? 'prev';
      const after = window?.after ?? 0;
      const range = IDBKeyRange.bound(after, before, true, true);
      const store = tx.objectStore('messages') as IDBObjectStore & {
        getAllRecords?(options: {
          query: IDBKeyRange;
          direction: IDBCursorDirection;
          count: number;
        }): IDBRequest<{ value: HistoryMessage }[]>;
      };
      const visit = (value: HistoryMessage) => {
        const row = readCachedRow(value);
        if (include(row)) messages.push(row);
        else if (window) {
          this.skipped.set(row.seq, { scene_id: row.scene_id, role: row.role });
          if (this.skipped.size > 160) this.skipped.delete(this.skipped.keys().next().value!);
        }
      };
      // A per-row cursor can spend the whole scroll gesture waiting for callbacks
      // before the first network gap is known. Scan one page per IDB request.
      if (store.getAllRecords) {
        const read = store.getAllRecords.bind(store);
        const scan = (query: IDBKeyRange) => {
          const batch = read({ query, direction, count: limit });
          batch.onsuccess = () => {
            for (const { value } of batch.result) {
              visit(value);
              if (messages.length >= limit) return;
            }
            if (batch.result.length < limit) return;
            const edge = batch.result.at(-1)!.value.seq;
            scan(
              direction === 'next'
                ? IDBKeyRange.bound(edge, before, true, true)
                : IDBKeyRange.bound(after, edge, true, true),
            );
          };
        };
        scan(range);
      } else {
        const cursor = store.openCursor(range, direction);
        cursor.onsuccess = () => {
          if (!cursor.result) return;
          visit(cursor.result.value);
          if (messages.length < limit) cursor.result.continue();
        };
      }
      await done;
      if (window) for (const row of messages) this.stored.add(row.seq);
      return direction === 'next' ? messages : messages.reverse();
    } catch {
      return [];
    }
  }

  /** Seek to a confirmed message and read only its nearby scene context. */
  async readAround(seq: number, sceneId: string, radius = 10): Promise<HistoryMessage[]> {
    try {
      const db = await this.open();
      if (!db || this.closed || !Number.isSafeInteger(seq) || seq <= 0 || !sceneId) return [];
      const tx = db.transaction('messages', 'readonly'),
        done = transactionDone(tx);
      const rows: HistoryMessage[] = [];
      for (const direction of ['prev', 'next'] as const) {
        let count = 0;
        const cursor = tx
          .objectStore('messages')
          .index('scene')
          .openCursor(IDBKeyRange.only(sceneId), direction);
        cursor.onsuccess = () => {
          if (!cursor.result || count >= radius + (direction === 'next' ? 1 : 0)) return;
          const row = cursor.result.value as HistoryMessage;
          if (direction === 'prev' && row.seq >= seq) {
            cursor.result.continuePrimaryKey(sceneId, seq - 1);
            return;
          }
          if (direction === 'next' && row.seq < seq) {
            cursor.result.continuePrimaryKey(sceneId, seq);
            return;
          }
          rows.push(readCachedRow(row));
          count++;
          cursor.result.continue();
        };
      }
      await done;
      for (const row of rows) this.stored.add(row.seq);
      return rows.sort((a, b) => a.seq - b.seq);
    } catch {
      return [];
    }
  }

  /** Read cached room rows without changing the global sync cursor. */
  async readScene(
    sceneId: string,
    limit = Infinity,
    include: (message: HistoryMessage) => boolean = () => true,
  ): Promise<HistoryMessage[]> {
    try {
      const db = await this.open();
      if (!db || this.closed || !sceneId) return [];
      const tx = db.transaction('messages', 'readonly');
      const done = transactionDone(tx);
      const messages: HistoryMessage[] = [];
      // Equal index keys are ordered by the primary key (seq).
      const cursor = tx
        .objectStore('messages')
        .index('scene')
        .openCursor(IDBKeyRange.only(sceneId), 'prev');
      cursor.onsuccess = () => {
        if (!cursor.result || messages.length >= limit) return;
        const row = readCachedRow(cursor.result.value);
        if (include(row)) messages.push(row);
        cursor.result.continue();
      };
      await done;
      for (const row of messages) this.stored.add(row.seq);
      return messages.reverse();
    } catch {
      return [];
    }
  }

  // Scan the complete cache, not the 300-message visible window. Exact scene
  // equality deliberately excludes legacy/unaddressed messages from @context.
  private async scan(visit: (message: HistoryMessage) => boolean): Promise<void> {
    const db = await this.open();
    if (!db || this.closed) throw new Error('Local history cache unavailable');
    const tx = db.transaction('messages', 'readonly');
    const done = transactionDone(tx);
    const request = tx.objectStore('messages').openCursor(null, 'prev');
    request.onsuccess = () => {
      if (request.result && visit(readCachedRow(request.result.value))) request.result.continue();
    };
    await done;
  }

  async context(sceneId: string, limit = 50): Promise<HistoryMessage[]> {
    const messages: HistoryMessage[] = [];
    await this.scan((message) => {
      if (message.scene_id === sceneId) messages.push(message);
      return messages.length < Math.max(1, Math.min(limit, 50));
    });
    return messages.reverse();
  }

  async scenes(): Promise<SceneSummary[]> {
    const scenes = new Map<string, SceneSummary>();
    await this.scan((message) => {
      if (!message.scene_id) return true;
      const scene = scenes.get(message.scene_id) || { sceneId: message.scene_id, messageCount: 0 };
      scene.messageCount++;
      if (!scene.label && message.scene_label) scene.label = message.scene_label;
      if (message.at && (!scene.lastActive || message.at > scene.lastActive))
        scene.lastActive = message.at;
      scenes.set(scene.sceneId, scene);
      return true;
    });
    return [...scenes.values()];
  }

  async legacyImportAvailable(target: string, destination?: HistoryCache): Promise<boolean> {
    if (
      !this.name ||
      typeof indexedDB === 'undefined' ||
      !(await indexedDB.databases()).some((db) => db.name === this.name)
    )
      return false;
    const db = await this.open();
    if (!db || this.closed) return false;
    const tx = db.transaction(['messages', 'meta'], 'readonly');
    const done = transactionDone(tx);
    const owner = tx.objectStore('meta').get('legacy-import-owner');
    const messages = tx.objectStore('messages');
    const keys = destination ? messages.getAllKeys() : messages.getAllKeys(undefined, 1);
    await done;
    if (!keys.result.length || (owner.result && owner.result.target !== target)) return false;
    // At confirmation the write transaction counts duplicates, including newly synced rows.
    if (!destination) return true;
    const current = await destination.open();
    if (!current || destination.closed) return false;
    const read = current.transaction('messages', 'readonly');
    const range = IDBKeyRange.bound(keys.result[0], keys.result[keys.result.length - 1]);
    const existing = read.objectStore('messages').getAllKeys(range);
    await transactionDone(read);
    const present = new Set(existing.result);
    return keys.result.some((seq) => !present.has(seq));
  }

  async importLegacy(source: HistoryCache, target: string, current: () => boolean) {
    const sourceDb = await source.open();
    if (!sourceDb || !current()) throw new Error(t('legacyHistoryUnavailable'));
    // Claim the exact legacy database once. The source messages stay untouched.
    const claim = sourceDb.transaction(['messages', 'meta'], 'readwrite');
    const claimed = transactionDone(claim);
    const meta = claim.objectStore('meta');
    const owner = meta.get('legacy-import-owner');
    owner.onsuccess = () => {
      if (!current() || (owner.result && owner.result.target !== target)) claim.abort();
      else if (!owner.result) meta.put({ key: 'legacy-import-owner', target });
    };
    const rows = claim.objectStore('messages').getAll();
    await claimed;

    const db = await this.open();
    if (!db || !current()) throw new Error(t('conversationChanged'));
    const tx = db.transaction(['messages', 'meta'], 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore('messages');
    let importedCount = 0;
    for (const row of rows.result as HistoryMessage[]) {
      const existing = store.getKey(row.seq);
      existing.onsuccess = () => {
        if (!current()) {
          tx.abort();
          return;
        }
        if (existing.result === undefined) {
          store.add(readCachedRow(row));
          importedCount++;
        }
      };
    }
    const destination = tx.objectStore('meta');
    const cursor = destination.get('state');
    cursor.onsuccess = () => {
      if (!cursor.result) destination.put({ key: 'state', lastSeq: 0 });
    };
    destination.put({ key: 'legacy-import-complete' });
    await done;
    return { importedCount, skippedCount: rows.result.length - importedCount };
  }

  async legacyImportComplete(): Promise<boolean> {
    const db = await this.open();
    if (!db || this.closed) return false;
    const tx = db.transaction('meta', 'readonly');
    const done = transactionDone(tx);
    const result = tx.objectStore('meta').get('legacy-import-complete');
    await done;
    return !!result.result;
  }

  /** Merge by identity before display, including cached rows outside the visible window. */
  async merge(messages: HistoryMessage[]): Promise<HistoryMessage[]> {
    if (!messages.length) return messages;
    try {
      const db = await this.open();
      if (!db || this.closed) return messages;
      const tx = db.transaction('messages', 'readonly');
      const done = transactionDone(tx);
      const merged = [...messages];
      for (let index = 0; index < messages.length; index++) {
        const request = tx.objectStore('messages').get(messages[index].seq);
        request.onsuccess = () => {
          merged[index] = mergeHistoryRow(
            request.result && readCachedRow(request.result),
            messages[index],
          );
        };
      }
      await done;
      return merged;
    } catch {
      return messages;
    }
  }

  async write(messages: HistoryMessage[], cursor: number) {
    try {
      const db = await this.open();
      if (!db || this.closed) return;
      const rows = normalizeHistoryRows(messages, true);
      const tx = db.transaction(['messages', 'meta'], 'readwrite');
      const done = transactionDone(tx);
      void done.catch(() => {});
      const store = tx.objectStore('messages');
      const meta = tx.objectStore('meta');
      const receipts = rows.filter((row) => row.imageSource === 'client_ref');
      function writeRow(m: HistoryMessage) {
        // Read/merge/write within one transaction; concurrent pages cannot
        // erase scene metadata or any row absent from the incoming page.
        const previous = store.get(m.seq);
        previous.onsuccess = () => {
          const row = mergeHistoryRow(previous.result && readCachedRow(previous.result), m);
          if (m.replyFailure !== undefined && row.replyFailure === undefined)
            row.replyFailure = m.replyFailure;
          clearDisplacedImage(row, receipts);
          if (!row.scene_id || !row.attachmentRef || !imageMessageId.test(row.attachmentRef))
            return store.put(row);
          // Keep the confirmed sequence across restarts. Pending caption keys
          // share its prefix, so a later receipt only reads that photo's claims.
          const key = ['image-ref', row.scene_id, row.attachmentRef];
          if (row.imageSource !== 'client_ref') {
            const owner = meta.get(key);
            owner.onsuccess = () => {
              if (!owner.result) meta.put({ key: [...key, row.seq], seq: row.seq });
              else if (owner.result.seq !== row.seq) {
                delete row.attachmentRef;
                delete row.imageSource;
              }
              store.put(row);
            };
            return;
          }
          store.put(row);
          meta.put({ key, seq: row.seq });
          const range = IDBKeyRange.bound([...key, 0], [...key, Infinity]);
          const claims = meta.getAll(range);
          meta.delete(range);
          claims.onsuccess = () => {
            for (const { seq } of claims.result) {
              if (seq === row.seq) continue;
              const old = store.get(seq);
              old.onsuccess = () => {
                if (!old.result) return;
                const prior = readCachedRow(old.result);
                clearDisplacedImage(prior, [row]);
                store.put(prior);
              };
            }
          };
        };
      }
      const previous = meta.get('state');
      previous.onsuccess = () => {
        // Queue the row reads in IndexedDB's next task, outside the UI commit.
        // The cursor and the rows still share this one read/write transaction.
        for (const row of rows) writeRow(row);
        if (
          Number.isSafeInteger(cursor) &&
          cursor >= 0 &&
          (!previous.result || cursor > (Number(previous.result.lastSeq) || 0))
        ) {
          meta.put({ key: 'state', lastSeq: cursor, updatedAt: new Date().toISOString() });
        }
      };
      await done;
      for (const row of rows) {
        this.stored.add(row.seq);
        this.skipped.delete(row.seq);
      }
      if (rows.length) for (const listener of this.committed) listener();
    } catch {
      // Private browsing/quota errors must not break chat or advance a disk cursor.
    }
  }

  async rememberReplyFailure(
    seq: number,
    scene: string | undefined,
    reason: HistoryMessage['replyFailure'],
  ) {
    try {
      const db = await this.open();
      if (!db || this.closed) return;
      const tx = db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      const request = store.get(seq);
      request.onsuccess = () => {
        const row = request.result;
        if (row?.role === 'user' && row.scene_id === scene)
          store.put({ ...row, replyFailure: reason });
      };
      await transactionDone(tx);
    } catch {
      // Storage may be unavailable. Keep the original live notice.
    }
  }

  async rememberConnectorRecord(message: HistoryMessage, record: ChatConnectorRecord) {
    try {
      const db = await this.open();
      if (!db || this.closed) return;
      const tx = db.transaction('messages', 'readwrite');
      const store = tx.objectStore('messages');
      const request = store.get(message.seq);
      request.onsuccess = () => {
        const row = readCachedRow(request.result ?? message);
        const records = row.connectorRecords ?? [];
        store.put({
          ...row,
          connectorRecords: [...records.filter((item) => item.key !== record.key), record],
        });
      };
      await transactionDone(tx);
    } catch {
      // A local storage failure cannot interrupt the live card or the reply.
    }
  }

  close() {
    this.closed = true;
    this.activity.close();
    this.committed.clear();
    this.stored.clear();
    this.skipped.clear();
    this.remoteNext.clear();
    this.previews.clear();
    this.previewListeners.clear();
    this.database?.close();
    this.database = null;
  }
}
