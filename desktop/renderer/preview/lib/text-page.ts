export const textPageBytes = 64 * 1024;
const overlap = 1024;

/** Adjacent pages compute the same cut independently, including after a direct jump. */
export async function readTextPage(
  size: number,
  page: number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
) {
  const start = page * textPageBytes;
  const end = Math.min(size, start + textPageBytes);
  const offset = Math.max(0, start - overlap);
  const bytes = await read(offset, Math.min(size, end + 1) - offset);
  function boundary(position: number) {
    const cut = position - offset;
    if (position === 0 || position === size) return cut;
    // Prefer complete lines. Even a single unbroken line can span many pages.
    const newline = bytes.subarray(cut - overlap, cut).lastIndexOf(10);
    if (newline !== -1) return cut - overlap + newline + 1;
    if (bytes[cut] === 10 && bytes[cut - 1] === 13) return cut - 1;
    let index = cut;
    while (index > cut - 3 && (bytes[index] & 0xc0) === 0x80) index--;
    return index;
  }
  // Strip a BOM at the start of the file only, never a U+FEFF inside the text.
  return new TextDecoder('utf-8', { ignoreBOM: page > 0 }).decode(
    bytes.subarray(boundary(start), boundary(end)),
  );
}
