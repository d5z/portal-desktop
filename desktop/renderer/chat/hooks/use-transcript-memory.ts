import { useEffect, useRef, type RefObject } from 'react';
import type { ChatItem, ChatRuntime, ChatState, Message } from '../models/chat';
import { visibleMessageText } from '../history/reconcile';
import { inCurrentScene, messageScene } from '../models/scenes';
import { trimTranscript } from '../history/transcript-window';
import type { HistoryCache } from '../history/history-cache';

export async function readBodies(cache: HistoryCache, messages: Message[]) {
  const rows = await cache.readMessages(messages.map((message) => message.historySeq!));
  return new Map(rows.map((row) => [row.seq, visibleMessageText(row.role, row.content)]));
}

// Keep the live edge available for reconciliation while the reader visits older turns.
export function useTranscriptMemory(
  { state, runtime }: { state: ChatState; runtime: ChatRuntime },
  items: ChatItem[],
  start: number,
  end: number,
  scrollLock: RefObject<boolean>,
) {
  const cache = runtime.historySearchCache();
  const revision = state.historyRevision;
  const loading = state.historyLoading;
  const inspected = useRef(new WeakSet<Message>());
  const following = scrollLock.current;
  // Move the prefetch edges in blocks. A one-row scroll should not rehydrate
  // a single body and invalidate the whole conversation on every frame.
  const from = Math.max(0, Math.floor((start - 12) / 8) * 8);
  const to = Math.ceil((end + 12) / 8) * 8;
  const ids = JSON.stringify(
    items
      .slice(from, to)
      .flatMap((item) => (item.kind === 'message' ? item.sourceMessageIds || [item.id] : [])),
  );
  useEffect(() => {
    // A scene load hides the window until both the local and remote rows arrive.
    // Its empty range must not evict this scene's older messages from a shared cache.
    if (loading) return;
    const keep = new Set<string>(JSON.parse(ids));
    // Keep both ends of the loaded history navigable. Fill a gap from the side
    // the reader approaches, without advancing the server synchronization cursor.
    let active = true;
    if (!scrollLock.current) {
      let prior: Exclude<ChatItem, { kind: 'run' }> | undefined;
      for (const item of state.items) {
        if (item.kind === 'run' || !item.historySeq) continue;
        if (
          prior?.historySeq &&
          cache.mayHaveEvicted(prior.historySeq, item.historySeq) &&
          (keep.has(prior.id) || keep.has(item.id))
        ) {
          const after = prior.historySeq;
          const direction = keep.has(prior.id) ? 'next' : 'prev';
          const scene = state.currentScene;
          const scope = state.historyScope;
          void cache
            .readBefore(
              item.historySeq,
              40,
              (row) => {
                const identity = messageScene(row);
                return (
                  scope === 'all' ||
                  inCurrentScene(identity, scene) ||
                  (!identity.sceneId && row.role !== 'user' && state.showSbsMessages)
                );
              },
              { after, direction },
            )
            .then((rows) => {
              if (
                active &&
                !scrollLock.current &&
                cache === runtime.historySearchCache() &&
                scope === state.historyScope &&
                scene.sceneId === state.currentScene.sceneId &&
                rows.length
              )
                runtime.revealHistory(rows);
            });
          break;
        }
        prior = item;
      }
    }
    const trim = (restored = false) => {
      if (state.historyLoading || cache !== runtime.historySearchCache()) return;
      const changed = trimTranscript(state, cache, keep, scrollLock.current, inspected.current);
      if (changed || restored) state.changed();
    };
    const unsubscribe = cache.onCommit(trim);
    const missing = state.items.filter(
      (item, index): item is Message =>
        item.kind === 'message' &&
        !!item.archived &&
        (keep.has(item.id) || index >= state.items.length - 40),
    );
    const anchors = state.items.filter(
      (item): item is Message =>
        item.kind === 'message' &&
        !!item.historySeq &&
        keep.has(item.id) &&
        !inspected.current.has(item),
    );
    if (!missing.length && !anchors.length) trim();
    else
      void Promise.all([
        missing.length
          ? readBodies(cache, missing).catch(() => new Map<number, string>())
          : new Map<number, string>(),
        cache.activity.readRuns(anchors.map((item) => item.historySeq!)).catch(() => null),
      ]).then(([bodies, runs]) => {
        if (!active || cache !== runtime.historySearchCache()) return;
        let restored = false;
        if (runs)
          for (const anchor of anchors) {
            if (!state.items.includes(anchor)) continue;
            inspected.current.add(anchor);
            const linked = runs
              .get(anchor.historySeq!)
              ?.filter((run) => !state.items.some((item) => item.id === run.id));
            if (!linked?.length) continue;
            for (const run of linked) run.progressMessageId = anchor.id;
            state.items.splice(
              state.items.indexOf(anchor) + (anchor.role === 'user' ? 1 : 0),
              0,
              ...linked,
            );
            restored = true;
          }
        for (const message of missing) {
          const text = bodies.get(message.historySeq!);
          if (!message.archived) continue;
          message.text = text ?? '';
          message.historyContentError = text === undefined;
          message.archived = false;
          restored = true;
        }
        trim(restored);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [state, runtime, cache, ids, revision, following, scrollLock, loading]);
}
