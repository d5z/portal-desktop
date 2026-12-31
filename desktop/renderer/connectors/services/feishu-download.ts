import { isPersonalId, personalDownloadLimit } from '../../../shared/home/feishu-cli';

const chunkBytes = 3 * 1024 * 1024;
const legacyBytes = 4 * 1024 * 1024;

// Only return a Blob after all authenticated parts have been consumed.
export async function collectDownload(
  first: string,
  signal: AbortSignal,
  take: (id: string) => Promise<unknown>,
) {
  let id = first;
  let expected = 0;
  let received = 0;
  let extension = '';
  const parts: Blob[] = [];
  const seen = new Set<string>();
  for (;;) {
    signal.throwIfAborted();
    if (!isPersonalId(id) || seen.has(id)) throw new Error();
    seen.add(id);
    const part = (await take(id)) as Record<string, unknown>;
    signal.throwIfAborted();
    if (!part || typeof part.extension !== 'string') throw new Error();
    if (id === first) extension = part.extension;
    if (part.extension !== extension) throw new Error();
    const legacy = id === first && typeof part.content === 'string' && !('chunk' in part);
    const content = legacy ? part.content : part.chunk;
    const limit = legacy ? legacyBytes : chunkBytes;
    if (typeof content !== 'string' || !content || content.length > Math.ceil(limit / 3) * 4)
      throw new Error();
    const binary = atob(content);
    if (!binary.length || binary.length > limit) throw new Error();
    if (legacy) {
      if ('next' in part || 'total' in part) throw new Error();
      expected = binary.length;
    } else {
      if (
        typeof part.total !== 'number' ||
        !Number.isSafeInteger(part.total) ||
        part.total <= chunkBytes ||
        part.total > personalDownloadLimit
      )
        throw new Error();
      if (id === first) expected = part.total;
      if (part.total !== expected || binary.length !== Math.min(chunkBytes, expected - received))
        throw new Error();
    }
    const data = new Uint8Array(binary.length);
    for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i);
    parts.push(new Blob([data]));
    received += data.length;
    if (received === expected) {
      if (!legacy && part.next !== null) throw new Error();
      return { extension, blob: new Blob(parts, { type: 'application/octet-stream' }) };
    }
    if (!isPersonalId(part.next)) throw new Error();
    id = part.next;
  }
}
