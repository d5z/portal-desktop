import type { ChatItem, ChatState, Message } from '../models/chat';
import type { StreamRuntime } from '../runtime/stream';
import { visibleMessageText } from './reconcile';
import { inCurrentScene, messageScene } from '../models/scenes';
import { trimTranscript } from './transcript-window';
import type { HistoryCache, HistoryMessage } from './history-cache';
import { readHistoryPage } from './pagination';

export async function readBodies(cache: HistoryCache, messages: Message[]) {
  const rows = await cache.readMessages(messages.map((message) => message.historySeq!));
  return new Map(
    rows.map((row) => [row.seq, visibleMessageText(row.role, row.content, false, row.scene_id)]),
  );
}

// A single session owns both ends of the transcript and all outstanding reads.
// React supplies only the visible message IDs and the live follow position.
export function createTranscriptMemory(
  state: ChatState,
  owner: Pick<StreamRuntime, 'historySearchCache' | 'revealHistory' | 'fetchHistoryPage'>,
) {
  const controller = new AbortController();
  const lifetime = controller.signal;
  const inspected = new WeakSet<Message>();
  function createView() {
    const cache = owner.historySearchCache();
    const scene = state.currentScene;
    const { historyScope: scope, showSbsMessages } = state;
    const current = () =>
      !lifetime.aborted &&
      cache === owner.historySearchCache() &&
      scene === state.currentScene &&
      scope === state.historyScope &&
      showSbsMessages === state.showSbsMessages;
    function include(row: ChatItem | Pick<HistoryMessage, 'scene_id' | 'role'>) {
      const identity = 'kind' in row ? row : messageScene(row);
      if (scope === 'all') return true;
      if (!identity.sceneId && (!('role' in row) || row.role !== 'user')) return showSbsMessages;
      return inCurrentScene(identity, scene);
    }
    function page(
      before: number,
      window: { after?: number; direction: 'next' | 'prev' },
      present: Set<number>,
      active: () => boolean,
      signal?: AbortSignal,
    ) {
      let deadline: AbortSignal | undefined;
      return readHistoryPage(
        cache,
        before,
        window,
        (row) => !present.has(row.seq) && include(row),
        active,
        signal && Number.isFinite(before)
          ? (after, limit) => {
              deadline ??= AbortSignal.any([lifetime, signal, AbortSignal.timeout(8000)]);
              return owner.fetchHistoryPage(after, limit, deadline);
            }
          : undefined,
      );
    }
    return {
      cache,
      include,
      current,
      page,
      keep: null as Set<string> | null,
      following: () => true,
      bodies: new WeakSet<Message>(),
      runs: new WeakSet<Message>(),
      gaps: { prev: new WeakSet<ChatItem>(), next: new WeakSet<ChatItem>() },
    };
  }
  let view: ReturnType<typeof createView> | undefined;
  function currentView() {
    if (!view?.current()) view = createView();
    return view;
  }

  let paging: AbortController | undefined;
  async function loadOlderHistory(before?: number, signal = lifetime) {
    paging?.abort();
    const request = new AbortController();
    paging = request;
    const cancelled = AbortSignal.any([signal, request.signal, lifetime]);
    const reads = currentView();
    const present = new Set(
      state.items.flatMap((item) =>
        item.kind !== 'run' && item.historySeq && reads.include(item) ? [item.historySeq] : [],
      ),
    );
    // Search or scene restoration can prepend an earlier range while this page is in flight.
    const firstMessage = () =>
      state.items.find(
        (item) => item.kind === 'message' && item.historySeq && !item.queued && reads.include(item),
      );
    const boundary = firstMessage();
    const active = () => !cancelled.aborted && reads.current() && firstMessage() === boundary;
    try {
      const rows = await reads.page(
        before ?? (present.size ? Math.max(...present) : Infinity),
        { direction: 'prev' },
        present,
        active,
        before ? cancelled : undefined,
      );
      if (!rows || !active()) return null;
      const seqs = rows.map((row) => row.seq).filter(Boolean);
      const runs = seqs.length ? await reads.cache.activity.readRuns(seqs).catch(() => null) : null;
      if (!active()) return null;
      owner.revealHistory(rows);
      if (runs) {
        const revealed = new Set(seqs);
        let attached = false;
        for (const anchor of [...state.items]) {
          if (anchor.kind !== 'message' || !anchor.historySeq || !revealed.has(anchor.historySeq))
            continue;
          inspected.add(anchor);
          const linked = runs
            .get(anchor.historySeq)
            ?.filter((run) => !state.items.some((item) => item.id === run.id));
          if (!linked?.length) continue;
          for (const run of linked) run.progressMessageId = anchor.id;
          state.items.splice(
            state.items.indexOf(anchor) + (anchor.role === 'user' ? 1 : 0),
            0,
            ...linked,
          );
          attached = true;
        }
        if (attached) state.changed();
      }
      return rows.length;
    } finally {
      if (paging === request) paging = undefined;
    }
  }

  async function hydrateTranscript(ids: string[], signal = lifetime) {
    if (!ids.length || signal.aborted || lifetime.aborted) return;
    const reads = currentView();
    const wanted = new Set(ids);
    const active = () => !signal.aborted && reads.current() && !state.historyLoading;
    const missing = state.items.filter(
      (item): item is Message =>
        item.kind === 'message' && !!item.archived && !!item.historySeq && wanted.has(item.id),
    );
    const anchors = state.items.filter(
      (item): item is Message =>
        item.kind === 'message' && !!item.historySeq && wanted.has(item.id) && !inspected.has(item),
    );
    if (!missing.length && !anchors.length) return;
    const [bodies, runs] = await Promise.all([
      missing.length
        ? readBodies(reads.cache, missing).catch(() => new Map<number, string>())
        : new Map<number, string>(),
      anchors.length
        ? reads.cache.activity.readRuns(anchors.map((item) => item.historySeq!)).catch(() => null)
        : null,
    ]);
    if (!active()) return;
    let restored = false;
    if (runs)
      for (const anchor of anchors) {
        if (!state.items.includes(anchor)) continue;
        inspected.add(anchor);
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
      if (!message.archived || !state.items.includes(message)) continue;
      const text = bodies.get(message.historySeq!);
      message.text = text ?? '';
      message.historyContentError = text === undefined;
      message.archived = false;
      restored = true;
    }
    if (restored) {
      if (reads.keep) for (const id of wanted) reads.keep.add(id);
      state.changed();
    }
  }

  let release: (() => void) | undefined;
  function observeTranscript(ids: string[], following: () => boolean) {
    release?.();
    const reads = currentView();
    const { cache } = reads;
    const keep = new Set(ids);
    reads.keep = keep;
    reads.following = following;
    const active = () => !!reads.keep && reads.current() && !state.historyLoading;
    // Keep both ends of the loaded history navigable. Fill a gap from the side
    // the reader approaches, without advancing the server synchronization cursor.
    if (!reads.following()) {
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
          cache.needsGapRead(prior.historySeq, item.historySeq, reads.include)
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
        const nearby = () =>
          active() && !reads.following() && edges.some((edge) => reads.keep?.has(edge.id));
        void reads.page(before, { after, direction }, present, nearby, lifetime).then((rows) => {
          for (const edge of edges) reads.gaps[direction].delete(edge);
          if (rows?.length && nearby()) owner.revealHistory(rows);
        });
      }
    }
    const trim = (restored = false) => {
      if (!reads.keep || !active()) return;
      const changed = trimTranscript(state, cache, reads.keep, reads.following(), inspected);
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
        !inspected.has(item),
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
        if (!reads.keep || !active()) return;
        let restored = false;
        if (runs)
          for (const anchor of anchors) {
            if (!reads.keep.has(anchor.id) || !state.items.includes(anchor)) continue;
            inspected.add(anchor);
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
    const stop = () => {
      if (reads.keep === keep) reads.keep = null;
      unsubscribe();
      if (release === stop) release = undefined;
    };
    release = stop;
    return stop;
  }
  return {
    observeTranscript,
    hydrateTranscript,
    loadOlderHistory,
    dispose() {
      controller.abort();
      release?.();
      view = undefined;
    },
  };
}
