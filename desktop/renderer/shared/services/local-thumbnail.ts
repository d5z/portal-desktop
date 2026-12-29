import { localFileChunkSize, type LocalFilePreview } from '../../../shared/files/local';

// A grid can reveal dozens of files at once. Leave room for actual previews in
// the host's handle pool, and give each slot back after the handle is released.
const waiting: (() => void)[] = [];
let running = 0;

export async function withLocalThumbnail<T>(
  path: string,
  signal: AbortSignal,
  consume: (file: LocalFilePreview) => Promise<T>,
) {
  if (!window.beings.previewLocalFile) return null;
  if (running >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    signal.throwIfAborted();
    const file = await window.beings.previewLocalFile(path);
    if (file === 'unsupported') return null;
    try {
      signal.throwIfAborted();
      return await consume(file);
    } finally {
      if (file.url || file.chunkedSize !== undefined)
        await window.beings.releaseLocalFilePreview?.(file.id);
    }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** Keep a browser-owned Blob for the lightbox or canvas without retaining the host URL. */
export async function localImageBlob(file: LocalFilePreview, signal: AbortSignal) {
  if (file.bytes) return new Blob([new Uint8Array(file.bytes)], { type: file.mime });
  const size = file.chunkedSize;
  if (!size) throw new Error('Missing image data');
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      signal.throwIfAborted();
      const chunk = await window.beings.readLocalFileChunk!(
        file.id,
        offset,
        Math.min(localFileChunkSize, size - offset),
      );
      signal.throwIfAborted();
      controller.enqueue(chunk);
      offset += chunk.length;
      if (offset === size) controller.close();
    },
  });
  return new Response(body, {
    headers: { 'Content-Type': file.mime || 'application/octet-stream' },
  }).blob();
}
