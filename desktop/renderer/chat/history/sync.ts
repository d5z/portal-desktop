import { t } from '../../locales/chat-runtime';
import type { ChatItem, ChatState, Message, RuntimeOptions } from '../models/chat';
import type { MessageScene } from '../../shared/models/chat-activity';
import type { ChatConnectorRecord } from '../../../shared/chat/connectors';
import type { createChatTransport } from '../runtime/transport';
import { chatHistoryLimit } from '../../../shared/chat/history';
import { inCurrentScene, messageScene } from '../models/scenes';
import {
  HistoryCache,
  cachedHistoryEpoch,
  historyCacheDatabaseName,
  normalizeHistoryRows,
  type HistoryMessage,
} from './history-cache';
import {
  createHistoryReconciler,
  formatHistoryTime,
  historyIdentity,
  isHistoryMarker,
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
      timestamp: string,
      at: string | undefined,
      scene: MessageScene,
    ): Message | null;
    addBreathMarker(text: string, timestamp: string, scene: MarkerScene): void;
  },
) {
  const { fetch, apiUrl, homeChat, cacheEndpoint } = transport;
  const historyLimit = () =>
    Math.min(homeChat ? 100 : Infinity, chatHistoryLimit(state.historyLimit));
  let lastHistorySeq = 0;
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
    historyCache.close();
    historyCache = new HistoryCache(cacheEndpoint, epoch);
    historyCacheSeeded = false;
    historyCachePending.length = 0;
    recentHistory.clear();
    // A completed stream may never receive a history sequence. Only keep
    // unnumbered Being messages that still belong to a live reply.
    const liveReplies = options.liveReplyIds();
    state.items = state.items.filter((item) => {
      if (item.kind === 'run') return true;
      if (item.historySeq) return false;
      if (item.kind !== 'message' || item.role !== 'being') return true;
      return item.replyId && liveReplies.has(item.replyId);
    });
    reconciler.resetEpoch();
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

  async function legacyHistoryAvailable() {
    // An epoch can arrive through SSE before the replacement page has loaded.
    if (needsFullHistory && !lifetime.aborted) await reconcileHistory({ preserve: true });
    const source = legacySource();
    const cache = historyCache;
    if (!source) return false;
    try {
      return (
        !(await cache.legacyImportComplete()) &&
        (await source.legacyImportAvailable(cacheEndpoint)) &&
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
      if (item.role === 'user' && item.attachmentViews?.length === 1)
        local.set(item.historySeq, { attachmentRef: item.attachmentViews[0].message_id });
    }
    messages = messages.map((row) =>
      local.has(row.seq) ? { ...row, ...local.get(row.seq) } : row,
    );
    for (const message of messages) recentHistory.set(Number(message.seq), message);
    // Pending acknowledgements are capped at 40 groups in the reconciler.
    while (recentHistory.size > 40) recentHistory.delete(recentHistory.keys().next().value!);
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
  const { applyHistoryIdentity, mergePersistedHistory, consumeLocalEcho, insertCachedHistory } =
    reconciler;

  function addHistoryMessage(message: HistoryMessage) {
    if ((message.attachmentRef || message.role !== 'user') && !message.content.trim()) {
      insertCachedHistory([message]);
      return;
    }
    const scene = messageScene(message);
    const rendered = addMessage(
      message.role === 'user' ? 'user' : 'being',
      message.content,
      false,
      formatHistoryTime(message.at),
      message.at,
      scene,
    );
    if (rendered) applyHistoryIdentity(rendered, historyIdentity(message, scene));
    return rendered;
  }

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

  async function refreshHistory(): Promise<void> {
    const owner = options.historyOwner?.();
    if (owner) return owner.refreshHistory();
    // Wait for older reads instead of reusing them, so a later call still
    // observes the latest shared cursor. Scope changes filter locally and
    // must not go through this path.
    while (reconcileInFlight || cursorSyncInFlight) {
      await Promise.all([reconcileInFlight, cursorSyncInFlight]);
    }
    if (!lifetime.aborted) await reconcileHistory({ preserve: true });
  }

  async function fetchHistory(incremental: boolean, prefetched: Response | null = null) {
    incremental = incremental && epochChecked && !needsFullHistory;
    let cursor = lastHistorySeq;
    const limit = historyLimit();
    const messages: HistoryMessage[] = [];
    while (!lifetime.aborted) {
      const requestEpoch = historyEpoch;
      const path = `/api/history?limit=${limit}${incremental ? `&after=${cursor}${historyEpochQuery()}` : ''}`;
      let data: { messages?: unknown; history_epoch?: unknown; code?: unknown };
      try {
        const res =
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
        if (!res.ok && res.status !== 409)
          return messages.length ? normalizeHistoryRows(messages, true) : null;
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
        epochChecked = true;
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
        if (messages.length) return normalizeHistoryRows(messages, true);
        throw error;
      }
      const cache = historyCache;
      const page = await cache.merge(normalizeHistoryRows(data.messages));
      if (cache !== historyCache) {
        incremental = false;
        messages.length = 0;
        continue;
      }
      if (!incremental) needsFullHistory = false;
      // Keep overlap too: a cursor says where to request next, not which rows
      // the local cache contains (old versions may have left holes).
      messages.push(...page);
      const next = Math.max(cursor, ...page.map((m) => Number(m.seq) || 0));
      // Servers that ignore after= cannot cause an endless pagination loop.
      // The server may cap a page below the requested limit. Continue until
      // the cursor stops advancing so a larger preference cannot skip a gap.
      if (!incremental || next <= cursor) return normalizeHistoryRows(messages, true);
      cursor = next;
    }
    return null;
  }

  async function reconcileHistoryOnce({ full = false, preserve = false } = {}) {
    preserve = preserve || state.items.some((item) => item.kind === 'message' && !!item.historySeq);
    try {
      let hydrated = false;
      // The shell can select/refresh a scene before start() finishes reading
      // the outbox. That request uses preserve=true and may own the shared
      // reconciliation. Cache hydration must not depend on which caller wins.
      if (!historyCacheSeeded || (!preserve && (full || lastHistorySeq === 0))) {
        const cache = historyCache;
        const cached = await cache.read(60);
        if (lifetime.aborted || cache !== historyCache) return 0;
        if (cached) {
          if (!preserve) resetMessages();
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
              normalizeHistoryRows(data.messages).filter((row) => row.seq <= lastHistorySeq),
            );
            if (cache === historyCache && !lifetime.aborted) {
              void cache.write(older, lastHistorySeq);
              insertCachedHistory(older);
            }
          }
        } else await recent.body?.cancel();
        recent = null;
      }
      let msgs = await fetchHistory(incremental, recent);
      if (msgs && probe && !historyEpoch && incremental) {
        // The probe can repair holes behind the cursor even if the next
        // request fails. Only the incremental read may advance the cursor.
        const older = msgs.filter((row) => row.seq <= lastHistorySeq);
        if (older.length && startingCache === historyCache && !lifetime.aborted) {
          insertCachedHistory(older);
          cacheHistory(older, lastHistorySeq);
        }
        msgs = await fetchHistory(true);
      }
      if (!msgs) {
        if (!lifetime.aborted && !state.historyLoadFailed) {
          state.historyLoadFailed = true;
          changed();
        }
        return 0;
      }
      let added = 0;
      if (lifetime.aborted) return 0;

      if (!incremental && !preserve && startingCache === historyCache && !state.streaming) {
        resetMessages();
        insertCachedHistory(msgs);
        added = msgs.length;
      } else {
        added = appendHistoryRows(msgs);
      }

      if (msgs.length) {
        lastHistorySeq = Math.max(lastHistorySeq, ...msgs.map((m) => Number(m.seq) || 0));
      }
      historyCacheSeeded = true;
      if (msgs.length || historyCachePending.length) cacheHistory(msgs, lastHistorySeq);
      if (state.historyLoadFailed) {
        state.historyLoadFailed = false;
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
    insertCachedHistory(rows.filter((row) => row.seq <= lastHistorySeq));
    let added = 0;
    for (const row of rows) {
      if (row.seq <= lastHistorySeq) continue;
      if (isHistoryMarker(row)) {
        addBreathMarker(row.content, formatHistoryTime(row.at), historyIdentity(row));
      } else {
        const role = row.role === 'user' ? 'user' : 'being';
        const scene = messageScene(row);
        if (
          mergePersistedHistory(row) ||
          consumeLocalEcho(role, row.content, scene, historyIdentity(row, scene))
        )
          continue;
        addHistoryMessage(row);
      }
      added++;
    }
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
    acceptHistoryEpoch,
    historyCursor,
    legacyHistoryAvailable,
    async importLegacyHistory() {
      const cache = historyCache;
      const current = () => !lifetime.aborted && cache === historyCache;
      await refreshHistory();
      if (!current()) throw new Error(t('conversationChanged'));
      const available = await legacyHistoryAvailable();
      if (!current()) throw new Error(t('conversationChanged'));
      if (!available) throw new Error(t('noLegacyHistory'));
      const source = legacySource();
      if (!source) throw new Error(t('legacyHistoryUnavailable'));
      try {
        await cache.importLegacy(source, cacheEndpoint, current);
        const cached = await cache.read(60);
        if (current() && cached) {
          insertCachedHistory(cached.messages);
          if (state.historyScope === 'current')
            await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
        }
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
        const merged = await cache.merge(normalizeHistoryRows(data.messages));
        const rows = merged
          .filter((row) =>
            refresh ? row.seq === seq : messageScene(row).sceneId === sceneId && row.seq >= seq,
          )
          .slice(0, 21);
        if (lifetime.aborted || cache !== historyCache) return false;
        insertCachedHistory(rows);
        await cache.write(rows, 0);
        return refresh ? rows.some((row) => row.seq === seq && !!row.content.trim()) : found();
      } catch {
        return false;
      }
    },
    async loadOlderHistory(before?: number, signal = lifetime) {
      const scene = options.selectedScene?.() || state.currentScene;
      const scope = state.historyScope,
        showSbsMessages = state.showSbsMessages;
      const include = (row: ChatItem | HistoryMessage) => {
        const identity = 'kind' in row ? row : messageScene(row);
        return (
          scope === 'all' ||
          inCurrentScene(identity, scene) ||
          (!identity.sceneId && (!('role' in row) || row.role !== 'user') && showSbsMessages)
        );
      };
      const seqs = state.items.flatMap((item) =>
        item.kind !== 'run' && item.historySeq && include(item) ? [item.historySeq] : [],
      );
      // Search and scene restoration can insert disjoint ranges. Read missing
      // rows below the newest loaded row so those gaps remain pageable.
      const present = new Set(seqs);
      const cache = historyCache;
      let rows = await cache.readBefore(
        before ?? (seqs.length ? Math.max(...seqs) : Infinity),
        40,
        (row) => !present.has(row.seq) && include(row),
        { direction: 'prev' },
      );
      const active = () =>
        !signal.aborted &&
        !lifetime.aborted &&
        cache === historyCache &&
        scope === state.historyScope &&
        scene.sceneId === (options.selectedScene?.() || state.currentScene).sceneId &&
        showSbsMessages === state.showSbsMessages;
      if (!active()) return null;
      // A cold cache only contains the startup page. Walk the preceding sequence
      // range with the existing forward API without moving the live sync cursor.
      if (!rows.length && before && before > 1 && epochChecked && !needsFullHistory) {
        const deadline = AbortSignal.any([lifetime, signal, AbortSignal.timeout(8000)]);
        let upper = before;
        try {
          while (upper > 1 && !rows.length) {
            const lower = Math.max(0, upper - 41);
            let after = lower;
            const page: HistoryMessage[] = [];
            // A server may cap the page. Finish this interval before going further back.
            while (after < upper - 1) {
              const response = await fetch(
                apiUrl(`/api/history?after=${after}&limit=40${historyEpochQuery()}`),
                { cache: 'no-store', signal: deadline },
              );
              if (!response.ok || !active()) return null;
              const data = await response.json();
              if (!active() || (data.history_epoch && data.history_epoch !== historyEpoch))
                return null;
              const batch = normalizeHistoryRows(data.messages).filter(
                (row) => row.seq > after && row.seq < upper,
              );
              if (!batch.length) break;
              page.push(...batch);
              after = batch[batch.length - 1].seq;
            }
            if (!page.length) break;
            const merged = await cache.merge(page);
            if (!active()) return null;
            await cache.write(merged, 0);
            if (!active()) return null;
            rows = merged.filter((row) => !present.has(row.seq) && include(row));
            upper = lower + 1;
          }
        } catch {
          return null;
        }
      }
      insertCachedHistory(rows);
      return rows.length;
    },
  };
}
