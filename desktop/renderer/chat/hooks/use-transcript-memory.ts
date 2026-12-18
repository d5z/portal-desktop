import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { ChatItem, ChatRuntime, ChatState, Message } from '../models/chat';
import { visibleMessageText } from '../history/reconcile';
import { inCurrentScene, messageScene } from '../models/scenes';
import { trimTranscript } from '../history/transcript-window';
import type { HistoryCache, HistoryMessage } from '../history/history-cache';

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
  const { currentScene: scene, historyScope: scope, showSbsMessages } = state;
  // Overlapping windows share in-flight reads. A new scene or cache owns a
  // separate set so the previous page can neither pin nor restore its rows.
  const reads = useMemo(
    () => ({
      keep: null as Set<string> | null,
      bodies: new WeakSet<Message>(),
      runs: new WeakSet<Message>(),
      gaps: { prev: new WeakSet<ChatItem>(), next: new WeakSet<ChatItem>() },
      include(row: Pick<HistoryMessage, 'scene_id' | 'role'>) {
        const identity = messageScene(row);
        return (
          scope === 'all' ||
          inCurrentScene(identity, scene) ||
          (!identity.sceneId && row.role !== 'user' && showSbsMessages)
        );
      },
      current: () =>
        !state.historyLoading &&
        cache === runtime.historySearchCache() &&
        scene === state.currentScene &&
        scope === state.historyScope &&
        showSbsMessages === state.showSbsMessages,
    }),
    [cache, scene, scope, showSbsMessages, state, runtime],
  );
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
    reads.keep = keep;
    // Keep both ends of the loaded history navigable. Fill a gap from the side
    // the reader approaches, without advancing the server synchronization cursor.
    if (!scrollLock.current) {
      let prior: Exclude<ChatItem, { kind: 'run' }> | undefined;
      // Sequences are shared across scenes. The first gap may contain only
      // other conversations, so scan the nearby gaps together from each side.
      const present = new Set<number>();
      const gaps = new Map<'prev' | 'next', { after: number; before: number; edges: ChatItem[] }>();
      for (const item of state.items) {
        if (item.kind === 'run' || !item.historySeq) continue;
        present.add(item.historySeq);
        if (
          prior?.historySeq &&
          (keep.has(prior.id) || keep.has(item.id)) &&
          cache.mayHaveEvicted(prior.historySeq, item.historySeq, reads.include)
        ) {
          const direction = keep.has(prior.id) ? 'next' : 'prev';
          // The outer bounds of this batch can change on every scroll. A
          // surviving edge still owns its read until the cursor completes.
          const edge = direction === 'next' ? prior : item;
          if (!reads.gaps[direction].has(edge)) {
            reads.gaps[direction].add(edge);
            const gap = gaps.get(direction) ?? {
              after: prior.historySeq,
              before: item.historySeq,
              edges: [],
            };
            gap.edges.push(edge);
            gap.before = item.historySeq;
            gaps.set(direction, gap);
          }
        }
        prior = item;
      }
      for (const [direction, { after, before, edges }] of gaps) {
        void cache
          .readBefore(before, 40, (row) => !present.has(row.seq) && reads.include(row), {
            after,
            direction,
          })
          .then((rows) => {
            for (const edge of edges) reads.gaps[direction].delete(edge);
            if (
              rows.length &&
              !scrollLock.current &&
              reads.current() &&
              edges.some((edge) => reads.keep?.has(edge.id))
            )
              runtime.revealHistory(rows);
          });
      }
    }
    const trim = (restored = false) => {
      if (!reads.keep || !reads.current()) return;
      const changed = trimTranscript(
        state,
        cache,
        reads.keep,
        scrollLock.current,
        inspected.current,
      );
      if (changed || restored) state.changed();
    };
    const unsubscribe = cache.onCommit(trim);
    const missing = state.items.filter(
      (item, index): item is Message =>
        item.kind === 'message' &&
        !!item.archived &&
        !reads.bodies.has(item) &&
        (keep.has(item.id) || index >= state.items.length - 40),
    );
    const anchors = state.items.filter(
      (item): item is Message =>
        item.kind === 'message' &&
        !!item.historySeq &&
        keep.has(item.id) &&
        !reads.runs.has(item) &&
        !inspected.current.has(item),
    );
    // Let a prepend commit its new range before archiving the page it just read.
    if (!missing.length && !anchors.length) queueMicrotask(trim);
    else {
      for (const item of missing) reads.bodies.add(item);
      for (const item of anchors) reads.runs.add(item);
      void Promise.all([
        missing.length
          ? readBodies(cache, missing).catch(() => new Map<number, string>())
          : new Map<number, string>(),
        cache.activity.readRuns(anchors.map((item) => item.historySeq!)).catch(() => null),
      ]).then(([bodies, runs]) => {
        for (const item of missing) reads.bodies.delete(item);
        for (const item of anchors) reads.runs.delete(item);
        if (!reads.keep || !reads.current()) return;
        let restored = false;
        if (runs)
          for (const anchor of anchors) {
            if (!reads.keep.has(anchor.id) || !state.items.includes(anchor)) continue;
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
          if (!message.archived) continue;
          const index = state.items.indexOf(message);
          if (index < 0 || (!reads.keep.has(message.id) && index < state.items.length - 40))
            continue;
          const text = bodies.get(message.historySeq!);
          message.text = text ?? '';
          message.historyContentError = text === undefined;
          message.archived = false;
          restored = true;
        }
        trim(restored);
      });
    }
    return () => {
      reads.keep = null;
      unsubscribe();
    };
  }, [state, runtime, cache, ids, revision, following, scrollLock, loading, reads]);
}
