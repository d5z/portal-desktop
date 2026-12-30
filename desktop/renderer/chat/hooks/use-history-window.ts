import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatItem } from '../models/chat';
import { historyPageStart, HISTORY_WINDOW_PAGE } from '../history/pagination';
import { isReplyActivity } from '../models/reply-bubbles';

export { HISTORY_WINDOW_PAGE };
export function historyWindowStart(items: ChatItem[], firstId?: string) {
  const found = firstId ? items.findIndex((item) => item.id === firstId) : -1;
  // The global cache may paint just one row from this scene before its own
  // cache arrives. Fill at least a page instead of pinning that partial seed.
  const pageStart = historyPageStart(items, 1);
  let start = found >= 0 ? Math.min(found, pageStart) : pageStart;
  const first = items[start];
  if (first?.kind === 'message' && first.role === 'being') {
    while (start > 0) {
      const previous = items[start - 1];
      if (previous.kind !== 'run' || !isReplyActivity(previous, first)) break;
      start--;
    }
  }
  return start;
}
export function historyRevealStart(items: ChatItem[], firstId: string | undefined, id: string) {
  const index = items.findIndex((item) => item.id === id);
  return index < 0
    ? historyWindowStart(items, firstId)
    : Math.min(historyWindowStart(items, firstId), Math.max(0, index - 10));
}
/** Follow the latest page during live updates. Pin the first row only while reading history. */
export function useHistoryWindow(
  items: ChatItem[],
  scope: string,
  following: boolean,
  loadOlder: (before: number | undefined, signal: AbortSignal) => Promise<number | null>,
  prepare?: (ids: string[], signal: AbortSignal) => Promise<void>,
) {
  const [windows, setWindows] = useState<Record<string, string>>({});
  const [exhausted, setExhausted] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const boundary = useRef<string | undefined>(undefined);
  const latest = useRef(items);
  latest.current = items;
  useLayoutEffect(() => {
    setLoading(false);
    return () => {
      request.current?.abort();
      request.current = null;
      boundary.current = undefined;
    };
  }, [scope]);
  const firstHistoryIndex = items.findIndex((item) => item.kind === 'message' && !!item.historySeq);
  const firstHistory = firstHistoryIndex >= 0 ? items[firstHistoryIndex] : undefined;
  const firstHistorySeq = firstHistory?.kind === 'message' ? firstHistory.historySeq : undefined;
  const exhaustedId = firstHistory?.id ?? items[0]?.id;
  const isExhausted = !!exhaustedId && exhausted[scope] === exhaustedId;
  // Supplemental gateway rows (e.g. older unresolved audio attachments) carry
  // no Heart sequence. Withhold leading ones while older Heart pages remain so
  // they neither appear out of context above recent turns nor trap paging at 0.
  let floor = 0;
  if (firstHistory && firstHistorySeq !== 1 && !isExhausted && firstHistoryIndex > 0) {
    while (floor < firstHistoryIndex) {
      const entry = items[floor];
      if (entry.kind !== 'message' || entry.historySeq || !entry.id.startsWith('attachment-'))
        break;
      floor++;
    }
  }
  const start = Math.max(floor, historyWindowStart(items, following ? undefined : windows[scope]));
  // Save a stable boundary without dropping the user's reading position as messages arrive.
  if (items[start] && windows[scope] !== items[start].id)
    setWindows((old) => ({ ...old, [scope]: items[start].id }));
  async function more() {
    if (request.current || boundary.current || (start <= floor && (!firstHistory || isExhausted)))
      return;
    if (start > floor) {
      const anchorId = items[start]?.id;
      const nextStart = Math.max(floor, start - HISTORY_WINDOW_PAGE);
      const slice = items.slice(nextStart, start);
      if (!prepare || !slice.some((item) => item.kind === 'message' && item.archived)) {
        // Commit a resident page directly; toggling loading true/false in one
        // event is batched away by React and would leave the page unrevealed.
        setWindows((old) => ({ ...old, [scope]: items[nextStart].id }));
        return;
      }
      const controller = new AbortController();
      request.current = controller;
      try {
        await prepare(
          slice.flatMap((item) =>
            item.kind === 'message' ? item.sourceMessageIds || [item.id] : [],
          ),
          controller.signal,
        );
      } finally {
        if (request.current === controller) request.current = null;
      }
      if (controller.signal.aborted) return;
      const current = latest.current;
      const anchorIndex = anchorId ? current.findIndex((item) => item.id === anchorId) : start;
      const next =
        current[Math.max(floor, (anchorIndex >= 0 ? anchorIndex : start) - HISTORY_WINDOW_PAGE)];
      if (next) setWindows((old) => ({ ...old, [scope]: next.id }));
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    const count = await loadOlder(firstHistorySeq, controller.signal);
    if (controller.signal.aborted) return;
    request.current = null;
    setLoading(false);
    if (count === 0) {
      if (exhaustedId) setExhausted((old) => ({ ...old, [scope]: exhaustedId }));
      if (latest.current[0]) setWindows((old) => ({ ...old, [scope]: latest.current[0].id }));
    }
    if (count) boundary.current = firstHistory?.id;
  }
  useLayoutEffect(() => {
    if (loading || !boundary.current) return;
    const oldIndex = items.findIndex((item) => item.id === boundary.current);
    boundary.current = undefined;
    if (oldIndex < 0) return;
    const next = items[Math.max(floor, oldIndex - HISTORY_WINDOW_PAGE)];
    if (next) setWindows((old) => ({ ...old, [scope]: next.id }));
  }, [items, loading, scope, floor]);
  function reveal(id: string) {
    const index = latest.current.findIndex((item) => item.id === id);
    if (index >= 0)
      setWindows((old) => ({
        ...old,
        [scope]: latest.current[historyRevealStart(latest.current, old[scope], id)].id,
      }));
  }
  function toLatest() {
    // A late older-page result must not reopen history after explicit navigation to the latest messages.
    request.current?.abort();
    request.current = null;
    setLoading(false);
    boundary.current = undefined;
    const first = latest.current[Math.max(floor, historyWindowStart(latest.current))];
    if (first) setWindows((old) => (old[scope] === first.id ? old : { ...old, [scope]: first.id }));
  }
  return {
    items: items.slice(start),
    more,
    reveal,
    toLatest,
    loading,
    hasMore: start > floor || (!!firstHistory && !isExhausted),
  };
}
