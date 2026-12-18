/** Ordered message bounds let scroll handlers locate a boundary with logarithmic layout reads. */
export function firstAfter(length: number, boundary: number, position: (index: number) => number) {
  let low = 0,
    high = length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (position(middle) <= boundary) low = middle + 1;
    else high = middle;
  }
  return low;
}

// Count alone can't bound the cost of reflow. A single Markdown reply can
// span many screens. Keep the immediate neighbours for keyboard navigation.
export function limitOverscan<T extends { index: number; size: number }>(
  rows: T[],
  range: { startIndex: number; endIndex: number } | null,
  height: number,
) {
  if (!range || !rows.length || height <= 0) return rows;
  const start = range.startIndex - rows[0].index;
  const end = range.endIndex - rows[0].index + 1;
  let first = start;
  let last = end;
  let before = 0;
  let after = 0;
  while (first > 0 && (first === start || before + rows[first - 1].size <= height))
    before += rows[--first].size;
  while (last < rows.length && (last === end || after + rows[last].size <= height))
    after += rows[last++].size;
  return first === 0 && last === rows.length ? rows : rows.slice(first, last);
}
