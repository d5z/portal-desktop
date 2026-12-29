import type { TextPreviewEncoding } from '../../../shared/files/text-preview';

export const textPageBytes = 64 * 1024;
const overlap = 1024;

/** Adjacent pages compute the same cut independently, including after a direct jump. */
export async function readTextPage(
  size: number,
  page: number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
  encoding: TextPreviewEncoding = 'utf-8',
) {
  const width = encoding === 'utf-8' ? 1 : 2;
  const start = page * textPageBytes;
  const end = Math.min(size, start + textPageBytes);
  const offset = Math.max(0, start - overlap);
  const bytes = await read(offset, Math.min(size, end + width) - offset);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const unit = (at: number) =>
    width === 1 ? bytes[at] : view.getUint16(at, encoding === 'utf-16le');
  function boundary(position: number) {
    const cut = position - offset;
    if (position === 0 || position + width > size) return cut;
    // Prefer complete lines. Even a single unbroken line can span many pages.
    for (let at = cut - width; at >= cut - overlap; at -= width)
      if (unit(at) === 10) return at + width;
    if (unit(cut) === 10 && unit(cut - width) === 13) return cut - width;
    // A low surrogate belongs with the preceding high surrogate.
    if (width === 2) return (unit(cut) & 0xfc00) === 0xdc00 ? cut - width : cut;
    let index = cut;
    while (index > cut - 3 && (bytes[index] & 0xc0) === 0x80) index--;
    return index;
  }
  // Strip a BOM at the start of the file only, never a U+FEFF inside the text.
  return new TextDecoder(encoding, { ignoreBOM: page > 0 }).decode(
    bytes.subarray(boundary(start), boundary(end)),
  );
}
