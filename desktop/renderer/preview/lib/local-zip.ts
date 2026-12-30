import { strFromU8 } from 'fflate';
import { localFileChunkSize } from '../../../shared/files/local';

export const maxArchiveEntries = 10_000;
export const maxArchiveNames = 2 * 1024 * 1024;

export interface LocalZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  originalSize: number;
  read(maxBytes: number): Promise<Uint8Array<ArrayBuffer>>;
}

type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// The end record follows the directory and precedes an optional 16-bit-length comment.
async function locateDirectory(read: ReadRange, size: number) {
  let tail = view(await read(size - 22, 22));
  let at = 0;
  if (tail.getUint32(0, true) !== 0x06054b50 || tail.getUint16(20, true)) {
    const length = Math.min(size, 22 + 0xffff);
    tail = view(await read(size - length, length));
    at = length - 22;
    while (
      tail.getUint32(at, true) !== 0x06054b50 ||
      at + 22 + tail.getUint16(at + 20, true) !== length
    ) {
      if (at === 0) throw new Error('Invalid ZIP directory');
      at--;
    }
  }
  if (tail.getUint32(at + 4, true)) throw new Error('Multi-volume ZIP is unsupported');
  const count = tail.getUint16(at + 10, true);
  const length = tail.getUint32(at + 12, true);
  const offset = tail.getUint32(at + 16, true);
  const end = size - tail.byteLength + at;
  if (count !== 0xffff && length !== 0xffffffff && offset !== 0xffffffff)
    return { count, length, offset, end };

  // ZIP64 stores the real directory offset and sizes in a separate end record.
  const locator = view(await read(end - 20, 20));
  if (locator.getUint32(0, true) !== 0x07064b50) throw new Error('Invalid ZIP64 locator');
  const recordOffset = Number(locator.getBigUint64(8, true));
  const record = view(await read(recordOffset, 56));
  if (record.getUint32(0, true) !== 0x06064b50 || record.getBigUint64(16, true))
    throw new Error('Invalid ZIP64 directory');
  return {
    count: Number(record.getBigUint64(32, true)),
    length: Number(record.getBigUint64(40, true)),
    offset: Number(record.getBigUint64(48, true)),
    end: recordOffset,
  };
}

// ZIP64 extra fields contain only the values whose 32-bit slot overflowed, in header order.
function entrySizes(header: DataView, extra: DataView) {
  const fields = [24, 20, 42].map((at) => header.getUint32(at, true));
  if (!fields.includes(0xffffffff)) return fields;
  for (let at = 0; at + 4 <= extra.byteLength;) {
    const type = extra.getUint16(at, true);
    const length = extra.getUint16(at + 2, true);
    at += 4;
    if (at + length > extra.byteLength) throw new Error('Invalid ZIP extra field');
    if (type === 1) {
      const sizes = new DataView(extra.buffer, extra.byteOffset + at, length);
      let index = 0;
      return fields.map((size) =>
        size === 0xffffffff ? Number(sizes.getBigUint64(index++ * 8, true)) : size,
      );
    }
    at += length;
  }
  throw new Error('Missing ZIP64 entry sizes');
}

// Limit actual output too. A false uncompressed size must not let an entry expand unchecked.
async function readEntry(
  read: ReadRange,
  entry: LocalZipEntry,
  offset: number,
  directory: number,
  maxBytes: number,
) {
  const { method, compressedSize, originalSize } = entry;
  if (originalSize > maxBytes) throw new Error('Archive entry too large');
  const header = view(await read(offset, 30));
  let cursor = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const end = cursor + compressedSize;
  if (
    header.getUint32(0, true) !== 0x04034b50 ||
    header.getUint16(6, true) & 1 ||
    header.getUint16(8, true) !== method ||
    (method !== 0 && method !== 8) ||
    (method === 0 && compressedSize !== originalSize) ||
    end > directory
  )
    throw new Error('Invalid or unsupported ZIP entry');
  // Feed Deflate in smaller pieces than the IPC pages. A single compressed page
  // can expand to hundreds of MiB before the consumer sees its first output.
  const inputSize = method === 8 ? 4 * 1024 : localFileChunkSize;
  let pending = new Uint8Array();
  const compressed = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (!pending.length) {
        if (cursor === end) return controller.close();
        pending = (await read(cursor, Math.min(localFileChunkSize, end - cursor))).slice();
        cursor += pending.length;
      }
      controller.enqueue(pending.subarray(0, inputSize));
      pending = pending.subarray(inputSize);
    },
  });
  const stream =
    method === 8 ? compressed.pipeThrough(new DecompressionStream('deflate-raw')) : compressed;
  const reader = stream.getReader();
  const body = new Uint8Array(originalSize);
  let written = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (written + value.length > originalSize) {
      await reader.cancel();
      throw new Error('Archive entry too large');
    }
    body.set(value, written);
    written += value.length;
  }
  if (written !== originalSize) throw new Error('Incomplete ZIP entry');
  return body;
}

export async function readZipDirectory(id: string, size: number): Promise<LocalZipEntry[]> {
  const read: ReadRange = async (offset, length) => {
    if (offset < 0 || offset + length > size) throw new Error('Invalid ZIP range');
    const bytes = await window.beings.readLocalFileChunk!(id, offset, length);
    if (bytes.length !== length) throw new Error('Incomplete ZIP range');
    return bytes;
  };
  const { count, offset, length, end } = await locateDirectory(read, size);
  if (count > maxArchiveEntries) throw new Error('Too many archive entries');
  const limit = offset + length;
  if (limit > end) throw new Error('Invalid ZIP directory');
  // Keep one page. Even with a maximum-length name, extra data and comment,
  // an entire directory record fits in one local file chunk.
  let page: Uint8Array = new Uint8Array();
  let start = offset;
  async function directoryBytes(cursor: number, length: number) {
    if (cursor + length > limit) throw new Error('Incomplete ZIP directory');
    if (cursor + length > start + page.length) {
      start = cursor;
      page = await read(start, Math.min(localFileChunkSize, limit - start));
    }
    return page.subarray(cursor - start, cursor - start + length);
  }
  let cursor = offset;
  let names = 0;
  const entries: LocalZipEntry[] = [];
  while (entries.length < count) {
    const header = view(await directoryBytes(cursor, 46));
    if (header.getUint32(0, true) !== 0x02014b50) throw new Error('Invalid ZIP directory entry');
    const nameLength = header.getUint16(28, true);
    const extraLength = header.getUint16(30, true);
    const next = cursor + 46 + nameLength + extraLength + header.getUint16(32, true);
    if (next > limit) throw new Error('Incomplete ZIP directory entry');
    const fields = await directoryBytes(cursor + 46, nameLength + extraLength);
    const name = strFromU8(fields.subarray(0, nameLength), !(header.getUint16(8, true) & 2048));
    names += name.length;
    if (names > maxArchiveNames) throw new Error('Archive listing too large');
    const [originalSize, compressedSize, local] = entrySizes(
      header,
      view(fields.subarray(nameLength)),
    );
    const entry: LocalZipEntry = {
      name,
      originalSize,
      compressedSize,
      method: header.getUint16(10, true),
      read: (maxBytes) => readEntry(read, entry, local, offset, maxBytes),
    };
    entries.push(entry);
    cursor = next;
  }
  return entries;
}
