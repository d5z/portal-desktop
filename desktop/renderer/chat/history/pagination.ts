import type { HistoryCache, HistoryMessage } from './history-cache';

const pageSize = 40;
type Range = { after: number; before: number };

// The sequence belongs to the whole conversation. Measure coverage in cursor
// order before applying the scene filter. A search hit may be many pages away.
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
  const advance = (seq: number) => {
    const after = forward ? edge : seq;
    const before = forward ? seq : edge;
    if (before > after + 1) gaps.push({ after, before });
    edge = seq;
  };
  const cached = await cache.readBefore(
    before,
    pageSize,
    (row) => {
      if (fetchPage) advance(row.seq);
      return include(row);
    },
    window,
  );
  if (!active()) return null;
  if (!fetchPage) return cached;
  if (!cached.length) advance(forward ? before : (window.after ?? 0));

  // A restored page can predate the server's entire response. Check its
  // oldest edge once instead of revealing a single cached row per request.
  if (!forward && cached.length && gaps.length > 1 && gaps[0].before === before) {
    const batch = await fetchPage(cached[0].seq, pageSize);
    if (!active()) return null;
    if (!batch) return navigator.onLine === false ? cached : null;
    if (batch.length && batch[0].seq >= before) return cached;
  }

  // A forward response can cross several gaps. Reuse that evidence only
  // within this scan so that future backfills remain visible.
  let nextRemote = 0;
  for (const gap of gaps) {
    if (forward && gap.before <= nextRemote) continue;
    const adjacent = cached.filter((row) =>
      forward ? row.seq <= gap.after : row.seq >= gap.before,
    );
    if (adjacent.length) return adjacent;
    let width = pageSize;
    while (gap.before > gap.after + 1) {
      // The API seeks forward. Start near the reader for backwards reads,
      // widening only across empty intervals (sequence numbers can be sparse).
      const lower = forward ? gap.after : Math.max(gap.after, gap.before - width - 1);
      let after = lower;
      let visible: HistoryMessage[] = [];
      let page: HistoryMessage[] = [];
      while (after < gap.before - 1) {
        const batch = await fetchPage(after, pageSize);
        if (!active()) return null;
        if (!batch) return cached.length && navigator.onLine === false ? cached : null;
        if (forward) nextRemote = batch[0]?.seq ?? 0;
        const rows = batch.filter((row) => row.seq > after && row.seq < gap.before);
        if (rows.length) {
          page.push(...rows);
          after = rows[rows.length - 1].seq;
        }
        // Forward reads can publish the first matching batch. Backwards reads
        // must finish the interval even when the server caps its response.
        const done =
          forward || !rows.length || after === gap.before - 1 || batch.at(-1)!.seq >= gap.before;
        if (!done && page.length < pageSize) continue;
        if (!page.length) break;
        const merged = await cache.merge(page);
        if (!active()) return null;
        await cache.write(merged, 0);
        if (!active()) return null;
        const matches = merged.filter(include);
        visible = forward ? matches.slice(0, pageSize) : [...visible, ...matches].slice(-pageSize);
        if (done) break;
        page = [];
      }
      if (visible.length) return visible;
      if (forward) {
        if (after === lower) break;
        gap.after = after;
      } else {
        width = after === lower ? width * 2 : pageSize;
        gap.before = lower + 1;
      }
    }
  }
  return cached;
}
