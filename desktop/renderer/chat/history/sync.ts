import { t } from '../../locales/chat-runtime';
import type { ChatItem, ChatState, Message, RuntimeOptions } from '../models/chat';
import type { MessageScene } from '../../shared/models/chat-activity';
import type { ChatConnectorRecord } from '../../../shared/chat/connectors';
import type { createChatTransport } from '../runtime/transport';
import { chatHistoryLimit, MAX_CHAT_HISTORY_LIMIT } from '../../../shared/chat/history';
import { HOME_CHAT_SCENE_HEADER } from '../../../shared/home/api';
import { messageScene } from '../models/scenes';
import {
  HistoryCache,
  cachedHistoryEpoch,
  historyCacheDatabaseName,
  normalizeHistoryRows,
  type HistoryMessage,
} from './history-cache';
import {
  createHistoryReconciler,
  historyIdentity,
  isHistoryMarker,
  type HistoryAppend,
  type HistoryOptions,
  type MarkerScene,
  type RefreshOptions,
} from './reconcile';

// The shared history owner serializes cursor updates. Reads for a selected scene
// or search target fill local gaps without advancing the conversation cursor.
export function createHistorySync(
  state: ChatState,
  options: HistoryOptions & Pick<RuntimeOptions, 'onHistoryRows' | 'onHistoryEpochChanged'>,
  {
    transport,
    lifetime,
    changed,
    resetMessages,
    addMessage,
    addBreathMarker,
  }: {
    transport: ReturnType<typeof createChatTransport>;
    lifetime: AbortSignal;
    changed(): void;
    resetMessages(): void;
    addMessage(
      role: 'user' | 'being',
      text: string,
      streaming: false,
      history: ReturnType<typeof historyIdentity>,
      batch: HistoryAppend,
      scene: MessageScene,
    ): Message | null;
    addBreathMarker(text: string, timestamp: string, scene: MarkerScene): void;
  },
) {
  const { fetch, apiUrl, homeChat, cacheEndpoint } = transport;
  const historyLimit = () =>
    Math.min(homeChat ? 100 : Infinity, chatHistoryLimit(state.historyLimit));
  let lastHistorySeq = 0;
  let tailLimit = 0;
  let reconcileInFlight: Promise<number> | null = null;
  const cacheName = historyCacheDatabaseName(cacheEndpoint);
  const epochKey = cacheName && `${cacheName}:epoch`;
  let historyEpoch = cachedHistoryEpoch(cacheEndpoint);
  const retiredEpochs = new Set<string>();
  let epochChecked = historyEpoch !== null;
  let historyCache = new HistoryCache(cacheEndpoint, historyEpoch);
  let needsFullHistory = false;

  function acceptHistoryEpoch(epoch: string, canSwitch: boolean): boolean {
    if (lifetime.aborted) return false;
    const owner = options.historyOwner();
    if (owner) return owner.acceptHistoryEpoch(epoch, canSwitch);
    if (epoch === historyEpoch) return true;
    if (!canSwitch || retiredEpochs.has(epoch)) return false;
    // A first version on an empty cache identifies the pending startup read.
    // A previous page (including an unversioned one) makes this a real reset.
    const firstVersion = !epochChecked && !historyCacheSeeded;
    if (historyEpoch) retiredEpochs.add(historyEpoch);
    historyEpoch = epoch;
    state.historyEpoch = epoch;
    void transport
      .takePrefetch('history')
      ?.then((response) => response?.body?.cancel())
      .catch(() => {});
    epochChecked = true;
    needsFullHistory = true;
    lastHistorySeq = 0;
    tailLimit = 0;
    historyCache.close();
    historyCache = new HistoryCache(cacheEndpoint, epoch);
    historyCacheSeeded = false;
    historyCachePending.length = 0;
    recentHistory.clear();
    if (!firstVersion) {
      // On reset, retire even completed replies that never received a sequence.
      const liveReplies = options.liveReplyIds();
      state.items = state.items.filter((item) => {
        if (item.kind === 'run') return true;
        if (item.historySeq) return false;
        if (item.kind !== 'message' || item.role !== 'being') return true;
        return item.replyId && liveReplies.has(item.replyId);
      });
      reconciler.resetEpoch();
    }
    options.onHistoryEpochChanged?.();
    try {
      if (epochKey) localStorage.setItem(epochKey, epoch);
    } catch {
      /* In-memory history still works. */
    }
    changed();
    return true;
  }

  function legacySource() {
    if (!epochChecked || needsFullHistory || state.historyLoadFailed || lifetime.aborted)
      return null;
    const endpoint = state.params.get('history_scope');
    if (
      !endpoint ||
      !cacheEndpoint.startsWith('loom:') ||
      !cacheEndpoint.endsWith(`:${encodeURIComponent(endpoint)}`)
    )
      return null;
    return new HistoryCache(endpoint, historyEpoch);
  }

  async function legacyHistoryAvailable(checkMissing = true) {
    // An epoch can arrive through SSE before the replacement page has loaded.
    if (needsFullHistory && !lifetime.aborted) await reconcileHistory({ preserve: true });
    const source = legacySource();
    const cache = historyCache;
    if (!source) return false;
    try {
      return (
        !(await cache.legacyImportComplete()) &&
        (await source.legacyImportAvailable(cacheEndpoint, checkMissing ? cache : undefined)) &&
        !lifetime.aborted &&
        cache === historyCache
      );
    } finally {
      source.close();
    }
  }

  function historyCursor(): number {
    return options.historyOwner()?.historyCursor() ?? lastHistorySeq;
  }

  function historyEpochQuery() {
    return historyEpoch ? `&history_epoch=${encodeURIComponent(historyEpoch)}` : '';
  }
  let historyCacheSeeded = false;
  const historyCachePending: { messages: HistoryMessage[]; cursor: number }[] = [];
  const recentHistory = new Map<number, HistoryMessage>();
  function cacheHistory(messages: HistoryMessage[], cursor: number) {
    // Some Heart versions return only the clean text and sequence. Keep the
    // attachment handle of an already reconciled local echo across reloads.
    const local = new Map<number, Partial<HistoryMessage>>();
    for (const item of state.items) {
      if (item.kind !== 'message' || !item.historySeq) continue;
      if (item.proactive !== undefined) local.set(item.historySeq, { proactive: item.proactive });
      if (item.role === 'user') {
        if (item.replyFailure !== undefined)
          local.set(item.historySeq, {
            ...local.get(item.historySeq),
            replyFailure: item.replyFailure,
          });
        const attachmentRef =
          item.attachmentRef ??
          (item.attachmentViews?.length === 1 ? item.attachmentViews[0].message_id : undefined);
        if (attachmentRef)
          local.set(item.historySeq, {
            ...local.get(item.historySeq),
            attachmentRef,
            imageSource: item.imageSource,
          });
      }
    }
    messages = messages.map((row) =>
      local.has(row.seq) ? { ...row, ...local.get(row.seq) } : row,
    );
    for (const message of messages) recentHistory.set(Number(message.seq), message);
    // Pending acknowledgements are capped at 40 groups in the reconciler.
    for (const seq of recentHistory.keys()) {
      if (recentHistory.size <= 40) break;
      recentHistory.delete(seq);
    }
    if (lifetime.aborted) return;
    options.onHistoryRows?.(messages);
    if (!historyCacheSeeded) {
      if (historyCachePending.length >= 200) historyCachePending.shift();
      historyCachePending.push({ messages, cursor });
      return;
    }
    void historyCache.write(messages, cursor);
    for (const batch of historyCachePending) void historyCache.write(batch.messages, batch.cursor);
    historyCachePending.length = 0;
  }

  const reconciler = createHistoryReconciler(
    state,
    options,
    recentHistory,
    historyCursor,
    acceptHistoryEpoch,
    cacheHistory,
    changed,
  );
  const {
    applyHistoryIdentity,
    mergePersistedHistory,
    consumeLocalEcho,
    insertCachedHistory,
    insertHistoryRows,
  } = reconciler;

  async function restoreSceneHistory(scene: MessageScene) {
    if (!scene.sceneId || !historyCacheSeeded || lifetime.aborted) return;
    const ids = [
      scene.sceneId,
      ...(!scene.strict && scene.legacySceneId ? [scene.legacySceneId] : []),
    ];
    const cache = historyCache;
    const cached = (await Promise.all(ids.map((id) => cache.readScene(id, 60))))
      .flat()
      .sort((a, b) => a.seq - b.seq);
    if (lifetime.aborted || cache !== historyCache) return;
    insertCachedHistory(cached);
  }

  function reconcileHistory(opts: RefreshOptions = {}): Promise<number> {
    // Ordinary refreshes must retain pending runs even before the first history seq.
    opts = { ...opts, preserve: opts.preserve ?? !opts.full };
    const owner = options.historyOwner?.();
    if (owner) return owner.reconcileHistory({ ...opts, preserve: true });
    if (reconcileInFlight) return reconcileInFlight;
    reconcileInFlight = reconcileHistoryOnce(opts).finally(() => {
      reconcileInFlight = null;
    });
    return reconcileInFlight;
  }

  async function refreshHistory(receiptAfter?: number): Promise<void> {
    const owner = options.historyOwner?.();
    if (owner) return owner.refreshHistory(receiptAfter);
    // Wait for older reads instead of reusing them, so a later call still
    // observes the latest shared cursor. Scope changes filter locally and
    // must not go through this path.
    while (reconcileInFlight || cursorSyncInFlight) {
      await Promise.all([reconcileInFlight, cursorSyncInFlight]);
    }
    if (lifetime.aborted) return;
    // Manual refresh can discover backfills. Idle cursor polls must not
    // invalidate the page the reader is still scrolling through.
    historyCache.remoteNext = new Map();
    // A partial can become final in place without another SSE receipt.
    // Revisit unfinished rows in the tail without replaying the whole archive.
    const tail = lastHistorySeq - historyLimit();
    for (const item of state.items) {
      if (
        item.kind === 'message' &&
        item.persistedFrom === 'partial' &&
        item.historySeq &&
        item.historySeq > tail
      )
        receiptAfter = Math.min(receiptAfter ?? lastHistorySeq, item.historySeq - 1);
    }
    await reconcileHistory({ preserve: true, receiptAfter });
  }

  function networkRows(data: { messages?: unknown; history_epoch?: unknown }, response: Response) {
    const rows = historyCache.networkRows(data.messages);
    // A page without the selected epoch cannot acknowledge an attempt in it.
    if ((data.history_epoch ?? null) === historyEpoch && !lifetime.aborted) {
      const scene = state.desktop && homeChat && response.headers.get(HOME_CHAT_SCENE_HEADER);
      options.onQueueReceipts?.(rows, scene ? decodeURIComponent(scene) : undefined);
    }
    return rows;
  }

  async function fetchHistory(
    incremental: boolean,
    prefetched: Response | null = null,
    receiptAfter?: number,
  ) {
    incremental = incremental && epochChecked && !needsFullHistory;
    // A receipt can arrive as metadata on a row already passed by the shared cursor.
    let cursor = Math.min(receiptAfter ?? lastHistorySeq, lastHistorySeq);
    const limit = historyLimit();
    const messages: HistoryMessage[] = [];
    // Keep pages already received, but an incomplete read cannot rule out a final reply.
    const result = (complete: boolean) => {
      // Each page is already normalized. Only overlap or an authoritative image
      // receipt can require reconciling a row from another page.
      const overlap = messages.some(
        (row, i) => row.imageSource === 'client_ref' || (i > 0 && messages[i - 1].seq >= row.seq),
      );
      return { rows: overlap ? normalizeHistoryRows(messages, true) : messages, complete };
    };
    while (!lifetime.aborted) {
      const requestEpoch = historyEpoch;
      const path = `/api/history?limit=${limit}${incremental ? `&after=${cursor}${historyEpochQuery()}` : ''}`;
      let data: { messages?: unknown; history_epoch?: unknown; code?: unknown };
      let res: Response;
      try {
        res =
          prefetched ||
          (await fetch(apiUrl(path), { cache: 'no-store', signal: AbortSignal.timeout(8000) }));
        prefetched = null;
        if (lifetime.aborted) return null;
        if (requestEpoch !== historyEpoch) {
          await res.body?.cancel();
          incremental = false;
          messages.length = 0;
          continue;
        }
        if (!res.ok && res.status !== 409) return messages.length ? result(false) : null;
        data = res.status === 204 ? { messages: [] } : await res.json();
        if (lifetime.aborted) return null;
        if (requestEpoch !== historyEpoch) {
          incremental = false;
          messages.length = 0;
          continue;
        }
        const epoch = (typeof data.history_epoch === 'string' && data.history_epoch) || null;
        if (res.status === 409) {
          if (
            !incremental ||
            data.code !== 'history_cursor_expired' ||
            !epoch ||
            epoch === historyEpoch ||
            !acceptHistoryEpoch(epoch, true)
          )
            return null;
          incremental = false;
          messages.length = 0;
          continue;
        }
        if (epoch && epoch !== historyEpoch) {
          if (!acceptHistoryEpoch(epoch, true)) return null;
          messages.length = 0;
          if (incremental) {
            incremental = false;
            continue;
          }
        }
      } catch (error) {
        // A later page may fail after a live receipt retired this entire cursor.
        // Keep partial results only while they still belong to this history.
        if (requestEpoch !== historyEpoch) {
          incremental = false;
          messages.length = 0;
          continue;
        }
        if (messages.length) return result(false);
        throw error;
      }
      if (!Array.isArray(data.messages)) return messages.length ? result(false) : null;
      epochChecked = true;
      const cache = historyCache;
      const page = await cache.merge(networkRows(data, res));
      if (cache !== historyCache) {
        incremental = false;
        messages.length = 0;
        continue;
      }
      if (!incremental) needsFullHistory = false;
      cache.rememberPage(page, { after: incremental ? cursor : 0 });
      // Keep overlap too: a cursor says where to request next, not which rows
      // the local cache contains (old versions may have left holes).
      messages.push(...page);
      const next = page.at(-1)?.seq ?? cursor;
      // Servers that ignore after= cannot cause an endless pagination loop.
      // The server may cap a page below the requested limit. Continue until
      // the cursor stops advancing so a larger preference cannot skip a gap.
      if (!incremental || next <= cursor) return result(true);
      cursor = next;
    }
    return null;
  }

  async function reconcileHistoryOnce({
    full = false,
    preserve = false,
    receiptAfter,
  }: RefreshOptions = {}) {
    if (full) historyCache.remoteNext = new Map();
    // A stream can start and finish while either the cache or the first page is pending.
    // Check the current transcript at each commit, even after streaming has stopped.
    const canReset = () =>
      !preserve &&
      !state.streaming &&
      !state.items.some(
        (item) => item.kind === 'message' && (item.historySeq || item.role === 'being'),
      );
    try {
      let hydrated = false;
      // The shell can select/refresh a scene before start() finishes reading
      // the outbox. That request uses preserve=true and may own the shared
      // reconciliation. Cache hydration must not depend on which caller wins.
      if (!historyCacheSeeded || (canReset() && (full || lastHistorySeq === 0))) {
        const cache = historyCache;
        const cached = await cache.read(60);
        if (lifetime.aborted || cache !== historyCache) return 0;
        if (cached) {
          if (canReset()) resetMessages();
          insertCachedHistory(cached.messages);
          lastHistorySeq = Math.max(lastHistorySeq, cached.lastSeq);
          historyCacheSeeded = true;
          hydrated = true;
          // Scene selection and manual refresh restore their own cached rows.
          // Periodic cursor checks must not rehydrate archived bodies.
          if (state.historyScope === 'current')
            await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
        }
      }
      const incremental = hydrated || (!full && lastHistorySeq > 0);
      const probe = !epochChecked;
      const startingCache = historyCache;
      let recent = (await transport.takePrefetch('history')) ?? null;
      if (startingCache !== historyCache) {
        await recent?.body?.cancel();
        recent = null;
      }
      if (incremental && !probe && !needsFullHistory && recent) {
        const cache = historyCache;
        if (recent.ok && recent.status !== 204) {
          const data = await recent.json().catch(() => null);
          if (data && (data.history_epoch || null) === historyEpoch && cache === historyCache) {
            const older = await cache.merge(
              networkRows(data, recent).filter((row) => row.seq <= lastHistorySeq),
            );
            if (cache === historyCache && !lifetime.aborted) {
              cache.rememberPage(older);
              insertHistoryRows(older);
              void cache.write(older, lastHistorySeq);
            }
          }
        } else await recent.body?.cancel();
        recent = null;
      }
      let page = await fetchHistory(incremental, recent, receiptAfter);
      if (page && probe && !historyEpoch && incremental) {
        // The probe can repair holes behind the cursor even if the next
        // request fails. Only the incremental read may advance the cursor.
        const older = page.rows.filter((row) => row.seq <= lastHistorySeq);
        if (older.length && startingCache === historyCache && !lifetime.aborted) {
          insertHistoryRows(older);
          cacheHistory(older, lastHistorySeq);
        }
        page = await fetchHistory(true);
      }
      if (!page) {
        if (!lifetime.aborted && !state.historyLoadFailed) {
          state.historyLoadFailed = true;
          changed();
        }
        return 0;
      }
      const msgs = page.rows;
      let added = 0;
      if (lifetime.aborted) return 0;

      // A delayed first page can predate local sends. Merge it in timeline
      // order, just like a late cache read, even if those sends have finished.
      if (!incremental && !historyCacheSeeded) {
        if (startingCache === historyCache && canReset()) resetMessages();
        insertHistoryRows(msgs);
        added = msgs.length;
      } else {
        added = appendHistoryRows(msgs);
      }

      if (msgs.length) lastHistorySeq = Math.max(lastHistorySeq, msgs.at(-1)!.seq);
      historyCacheSeeded = true;
      if (msgs.length || historyCachePending.length) cacheHistory(msgs, lastHistorySeq);
      const failed = !page.complete;
      if (state.historyLoadFailed !== failed) {
        state.historyLoadFailed = failed;
        changed();
      }
      return added;
    } catch (e) {
      console.warn('reconcileHistory failed:', e);
      if (!lifetime.aborted && !state.historyLoadFailed) {
        state.historyLoadFailed = true;
        changed();
      }
      return 0;
    }
  }

  // Reconcile persisted local echoes and retain simultaneous messages from other scenes.
  function appendHistoryRows(rows: HistoryMessage[]) {
    if (!rows.length) return 0;
    insertHistoryRows(rows.filter((row) => row.seq <= lastHistorySeq));
    // Search and live receipts can already be ahead of the shared cursor.
    const batch: HistoryAppend = {
      existing: new Set(),
      next: 0,
      remoteReplies: new Set(),
      hasUploads: false,
    };
    for (const item of state.items) {
      if (item.kind === 'run') {
        if (item.remoteReply && !item.end && item.sceneId) batch.remoteReplies.add(item.sceneId);
      } else if (item.historySeq) batch.existing.add(item.historySeq);
      else if (item.kind === 'message' && item.role === 'user' && item.attachmentViews?.length)
        batch.hasUploads = true;
    }
    let added = 0;
    // A merge can move an existing bubble and change its time. Only straight
    // appends can reuse the insertion point and the visible timestamp.
    function resetPosition() {
      batch.next = 0;
      batch.visibleTime = undefined;
    }
    for (const row of rows) {
      if (row.seq <= lastHistorySeq) continue;
      if (isHistoryMarker(row)) {
        const identity = historyIdentity(row);
        addBreathMarker(row.content, identity.timestamp, identity);
        resetPosition();
      } else {
        const role = row.role === 'user' ? 'user' : 'being';
        const scene = messageScene(row);
        if (mergePersistedHistory(row, batch)) {
          resetPosition();
          continue;
        }
        const identity = historyIdentity(row, scene);
        if (consumeLocalEcho(role, row.content, scene, identity, rows, batch)) {
          resetPosition();
          continue;
        }
        if ((row.attachmentRef || row.missingImage || role !== 'user') && !row.content.trim()) {
          insertHistoryRows([row]);
          resetPosition();
        } else {
          const rendered = addMessage(role, row.content, false, identity, batch, scene);
          if (rendered) applyHistoryIdentity(rendered, identity, batch);
        }
      }
      added++;
    }
    reconciler.reconcileTruncatedReplies();
    return added;
  }

  let cursorSyncInFlight: Promise<void> | null = null;
  function syncHistoryCursor(): Promise<void> {
    const owner = options.historyOwner?.();
    if (owner) return owner.syncHistoryCursor();
    // Serialize metadata/reply syncs: a second stop must still fetch history
    // after an earlier in-flight metadata request completes.
    const previous = cursorSyncInFlight || reconcileInFlight || Promise.resolve();
    const pending = previous.then(() => reconcileHistory({ preserve: true })).then(() => {});
    cursorSyncInFlight = pending;
    void pending.finally(() => {
      if (cursorSyncInFlight === pending) cursorSyncInFlight = null;
    });
    return pending;
  }

  return {
    async fetchHistoryPage(after: number, limit: number, signal: AbortSignal) {
      if (!epochChecked || needsFullHistory) return null;
      const remoteNext = historyCache.remoteNext;
      const max = homeChat ? 100 : MAX_CHAT_HISTORY_LIMIT;
      let size = Math.max(limit, tailLimit);
      try {
        while (!signal.aborted && remoteNext === historyCache.remoteNext) {
          const response = await fetch(
            apiUrl(`/api/history?after=${after}&limit=${size}${historyEpochQuery()}`),
            { cache: 'no-store', signal },
          );
          if (response.status === 204) return [];
          if (!response.ok) return null;
          const data = await response.json();
          if (
            signal.aborted ||
            remoteNext !== historyCache.remoteNext ||
            !Array.isArray(data.messages) ||
            (data.history_epoch && data.history_epoch !== historyEpoch)
          )
            return null;
          const rows = historyCache.networkRows(data.messages);
          // Some Hearts apply limit to the newest rows after the cursor. A full
          // page ending at the live edge cannot prove its leading gap is empty.
          const tail =
            rows.length === size && rows[0].seq > after + 1 && rows.at(-1)!.seq >= lastHistorySeq;
          if (tail && size < max) {
            size = Math.min(max, Math.max(size * 2, historyLimit() + limit));
            tailLimit = size;
            continue;
          }
          historyCache.rememberPage(rows, { after, includePrefix: !tail });
          return rows;
        }
        return null;
      } catch {
        return null;
      }
    },
    acceptHistoryEpoch,
    historyCursor,
    legacyHistoryAvailable,
    async importLegacyHistory() {
      const cache = historyCache;
      const current = () => !lifetime.aborted && cache === historyCache;
      await refreshHistory();
      if (!current()) throw new Error(t('conversationChanged'));
      const available = await legacyHistoryAvailable(false);
      if (!current()) throw new Error(t('conversationChanged'));
      if (!available) throw new Error(t('noLegacyHistory'));
      const source = legacySource();
      if (!source) throw new Error(t('legacyHistoryUnavailable'));
      try {
        const result = await cache.importLegacy(source, cacheEndpoint, current);
        console.info('[chat-legacy-import]', JSON.stringify({ event: 'committed', ...result }));
        if (!result.importedCount) return result;
        const cached = await cache.read(60);
        if (current() && cached) {
          insertCachedHistory(cached.messages);
          if (state.historyScope === 'current')
            await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
        }
        return result;
      } finally {
        source.close();
      }
    },
    historySearchCache() {
      return historyCache;
    },
    limit: historyLimit,
    reconciler,
    reconcileHistory,
    syncHistoryCursor,
    restoreSceneHistory,
    refreshHistory,
    dispose() {
      historyCache.close();
      historyCachePending.length = 0;
    },
    rememberConnectorRecord(seq: number, record: ChatConnectorRecord) {
      const items: ChatItem[] = state.items;
      const message = items.find(
        (item): item is Message =>
          item.kind === 'message' && item.role === 'being' && item.historySeq === seq,
      );
      if (!message) return;
      const records = message.connectorRecords ?? [];
      if (
        JSON.stringify(records.find((item) => item.key === record.key)) === JSON.stringify(record)
      )
        return;
      message.connectorRecords = [...records.filter((item) => item.key !== record.key), record];
      void historyCache.rememberConnectorRecord(
        recentHistory.get(seq) ?? {
          seq,
          role: 'assistant',
          content: message.persistedText ?? message.text,
          from: message.persistedFrom,
          at: message.createdAt ? new Date(message.createdAt).toISOString() : undefined,
          scene_id: message.sceneId,
          scene_label: message.sceneLabel,
        },
        record,
      );
      changed();
    },
    async loadHistoryTarget(seq: number, sceneId: string, refresh = false) {
      if (!Number.isSafeInteger(seq) || seq <= 0 || (!sceneId && !refresh) || lifetime.aborted)
        return false;
      const found = () =>
        state.items.some(
          (item) => item.kind === 'message' && item.historySeq === seq && item.sceneId === sceneId,
        );
      if (!refresh) {
        if (found()) return true;
        const cache = historyCache;
        const cached = await cache.readAround(seq, sceneId);
        if (lifetime.aborted || cache !== historyCache) return false;
        insertCachedHistory(cached);
        if (found()) return true;
      }
      if (!epochChecked || needsFullHistory) await reconcileHistory({ preserve: true });
      if (!epochChecked || needsFullHistory || lifetime.aborted) return false;
      const cache = historyCache;
      // A targeted read must not advance the global incremental sync cursor.
      try {
        const response = await fetch(
          apiUrl(`/api/history?after=${seq - 1}&limit=${refresh ? 1 : 21}${historyEpochQuery()}`),
          { cache: 'no-store', signal: AbortSignal.timeout(8000) },
        );
        if (response.status === 409 && historyEpoch) {
          await reconcileHistory({ preserve: true });
          return false;
        }
        if (!response.ok || lifetime.aborted || cache !== historyCache) return false;
        const data = await response.json();
        if ((data.history_epoch && data.history_epoch !== historyEpoch) || cache !== historyCache)
          return false;
        const merged = await cache.merge(cache.networkRows(data.messages));
        const rows = merged
          .filter((row) =>
            refresh ? row.seq === seq : messageScene(row).sceneId === sceneId && row.seq >= seq,
          )
          .slice(0, 21);
        if (lifetime.aborted || cache !== historyCache) return false;
        // A cache commit trims the transcript against the old viewport. Insert
        // the target afterwards so navigation can reveal it before it is evicted.
        await cache.write(rows, 0);
        if (lifetime.aborted || cache !== historyCache) return false;
        insertCachedHistory(rows);
        return refresh ? rows.some((row) => row.seq === seq && !!row.content.trim()) : found();
      } catch {
        return false;
      }
    },
  };
}
