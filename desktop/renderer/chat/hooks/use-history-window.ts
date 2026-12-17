import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatItem } from '../models/chat';
export const HISTORY_WINDOW_PAGE = 40;
export function historyWindowStart(items: ChatItem[], firstId?: string) {
  const found = firstId ? items.findIndex((item) => item.id === firstId) : -1;
  const pageStart = Math.max(0, items.length - HISTORY_WINDOW_PAGE);
  // The global cache may paint just one row from this scene before its own
  // cache arrives. Fill at least a page instead of pinning that partial seed.
  return found >= 0 ? Math.min(found, pageStart) : pageStart;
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
  const start = historyWindowStart(items, following ? undefined : windows[scope]);
  // Save a stable boundary without dropping the user's reading position as messages arrive.
  if (items.length && windows[scope] !== items[start].id)
    setWindows((old) => ({ ...old, [scope]: items[start].id }));
  async function more() {
    if (request.current || (start === 0 && exhausted[scope] && exhausted[scope] === items[0]?.id))
      return;
    if (start > 0) {
      // Commit an in-memory page directly; toggling loading true/false in one
      // event is batched away by React and would leave the page unrevealed.
      setWindows((old) => ({
        ...old,
        [scope]: items[Math.max(0, start - HISTORY_WINDOW_PAGE)].id,
      }));
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    const first = items.find((item) => item.kind === 'message' && item.historySeq);
    const count = await loadOlder(
      first?.kind === 'message' ? first.historySeq : undefined,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    request.current = null;
    setLoading(false);
    if (count === 0) setExhausted((old) => ({ ...old, [scope]: items[0]?.id }));
    if (count) boundary.current = items[0]?.id;
  }
  useLayoutEffect(() => {
    if (loading || !boundary.current) return;
    const oldIndex = items.findIndex((item) => item.id === boundary.current);
    boundary.current = undefined;
    const next = items[Math.max(0, oldIndex - HISTORY_WINDOW_PAGE)];
    if (next) setWindows((old) => ({ ...old, [scope]: next.id }));
  }, [items, loading, scope]);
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
    const first = latest.current[Math.max(0, latest.current.length - HISTORY_WINDOW_PAGE)];
    if (first) setWindows((old) => (old[scope] === first.id ? old : { ...old, [scope]: first.id }));
  }
  return {
    items: items.slice(start),
    more,
    reveal,
    toLatest,
    loading,
    hasMore: start > 0 || !exhausted[scope] || exhausted[scope] !== items[0]?.id,
  };
}
