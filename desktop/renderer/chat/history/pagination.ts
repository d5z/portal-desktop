import type { ChatItem } from '../models/chat';
import type { HistoryCache, HistoryMessage } from './history-cache';

export const HISTORY_WINDOW_PAGE = 40;

// Activity can be archived or restored independently of its message. Both the
// visible page and the in-memory history must keep the same message boundaries.
export function historyPageStart(items: ChatItem[], pages: number) {
  let start = items.length;
  let remaining = pages * HISTORY_WINDOW_PAGE;
  while (start > 0 && remaining > 0) {
    start--;
    if (items[start].kind !== 'run') remaining--;
  }
  return start;
}

type Range = { after: number; before: number; index: number };

// Scan the global sequence before filtering by scene. A missing number may
// belong to another room or be absent from the server altogether.
export async function readHistoryPage(
  cache: HistoryCache,
  before: number,
  window: { after?: number; direction: 'prev' | 'next' },
  include: (row: HistoryMessage) => boolean,
  active: () => boolean,
  fetchPage?: (after: number, limit: number) => Promise<HistoryMessage[] | null>,
) {
  const forward = window.direction === 'next';
  const gaps: Range[] = [];
  let edge = forward ? (window.after ?? 0) : before;
  let index = 0;
  const advance = (seq: number) => {
    const after = forward ? edge : seq;
    const before = forward ? seq : edge;
    if (before > after + 1 && !cache.coversRemoteGap(after, before))
      gaps.push({ after, before, index });
    edge = seq;
    index++;
  };
  const cached = await cache.readBefore(
    before,
    HISTORY_WINDOW_PAGE,
    (row) => {
      if (fetchPage) advance(row.seq);
      return include(row);
    },
    window,
  );
  if (!active()) return null;
  if (!fetchPage) return cached;
  // A viewport repair has two explicit edges. An ordinary prepend can stop
  // at the oldest local hit instead of searching all the way back to zero.
  if (!cached.length || (window.after !== undefined && cached.length < HISTORY_WINDOW_PAGE))
    advance(forward ? before : (window.after ?? 0));

  // A search hit can be thousands of messages away. Read nearby gaps together
  // but approach a large missing range one page at a time from the visible edge.
  const small = (gap: Range) => gap.before - gap.after - 1 <= HISTORY_WINDOW_PAGE;
  const adjacent = (gap: Range) =>
    cached.filter((row) => (forward ? row.seq <= gap.after : row.seq >= gap.before));
  for (let i = 0; i < gaps.length;) {
    const first = gaps[i++];
    const group = [first];
    if (small(first)) {
      while (i < gaps.length && small(gaps[i]) && gaps[i].index - first.index < HISTORY_WINDOW_PAGE)
        group.push(gaps[i++]);
    } else {
      const local = adjacent(first);
      if (local.length) return local;
    }
    // An earlier page can also cover later gaps from the same local scan.
    if (group.every((gap) => cache.coversRemoteGap(gap.after, gap.before))) continue;
    const last = group.at(-1)!;
    const start = forward ? first.after : last.after;
    let end = forward ? last.before : first.before;
    let width = HISTORY_WINDOW_PAGE;
    // The server accepts only "after". Estimate the span of one older page
    // from confirmed skips in the neighboring page, leaving room to see its
    // boundary in the response. The actual cursor below still verifies it.
    if (!forward && !small(first)) {
      let seq = end;
      for (let row = 1; row < HISTORY_WINDOW_PAGE; row++) {
        const next = cache.remoteNext.get(seq);
        if (!next || next - seq > HISTORY_WINDOW_PAGE) break;
        width += next - seq - 1;
        seq = next;
      }
    }
    while (end > start + 1) {
      const lower = forward || group.length > 1 ? start : Math.max(start, end - width - 1);
      let cursor = lower;
      const visible: HistoryMessage[] = [];
      let pending: HistoryMessage[] = [];
      let done = false;
      let received = 0;
      while (cursor < end - 1) {
        const batch = await fetchPage(cursor, HISTORY_WINDOW_PAGE);
        if (!active()) return null;
        if (!batch) {
          const local = navigator.onLine === false ? cached : adjacent(first);
          return local.length ? local : null;
        }
        const through = batch.at(-1)?.seq ?? cursor;
        done = through <= cursor || through >= end - 1;
        // Keep local-only messages and attachment metadata. Only records missing
        // from IndexedDB need to be merged and committed, across all scenes.
        for (const row of batch) {
          if (row.seq <= cursor || row.seq >= end) continue;
          received++;
          if (group.some((gap) => row.seq > gap.after && row.seq < gap.before)) pending.push(row);
        }
        cursor = Math.max(cursor, through);
        if (pending.length && (done || forward || pending.length >= HISTORY_WINDOW_PAGE)) {
          const merged = await cache.merge(pending);
          if (!active()) return null;
          await cache.write(merged, 0);
          if (!active()) return null;
          visible.push(...merged.filter(include));
          if (!forward && visible.length > HISTORY_WINDOW_PAGE)
            visible.splice(0, visible.length - HISTORY_WINDOW_PAGE);
          pending = [];
        }
        // A forward page can stop at the last confirmed row. A backwards page
        // must reach the near edge even when the server truncates responses.
        if (done || (forward && visible.length)) break;
      }
      const local = lower > start ? [] : gaps[i] ? adjacent(gaps[i]) : cached;
      const page = [...local.filter((row) => done || row.seq <= cursor), ...visible].sort(
        (a, b) => a.seq - b.seq,
      );
      if (page.length)
        return forward ? page.slice(0, HISTORY_WINDOW_PAGE) : page.slice(-HISTORY_WINDOW_PAGE);
      if (forward) break;
      width = received ? HISTORY_WINDOW_PAGE : width * 2;
      end = lower + 1;
    }
  }
  return cached;
}
