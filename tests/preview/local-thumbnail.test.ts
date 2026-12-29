import { afterEach, expect, it, vi } from 'vitest';
import { localFileChunkSize } from '../../desktop/shared/files/local';
import {
  localImageBlob,
  withLocalThumbnail,
} from '../../desktop/renderer/shared/services/local-thumbnail';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps large lists below the preview handle capacity and releases handles even on failure', async () => {
  const active = new Set<string>();
  let peak = 0;
  const releaseLocalFilePreview = vi.fn(async (id: string) => active.delete(id));
  vi.stubGlobal('window', {
    beings: {
      previewLocalFile: async (id: string) => {
        active.add(id);
        peak = Math.max(peak, active.size);
        return { id, chunkedSize: 1_000_000 };
      },
      releaseLocalFilePreview,
    },
  });
  const { signal } = new AbortController();
  const results = await Promise.allSettled(
    Array.from({ length: 40 }, (_, index) =>
      withLocalThumbnail(String(index), signal, async (file) => {
        if (file.id === '3') throw new Error('Invalid PDF');
        return file.id;
      }),
    ),
  );
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  expect(peak).toBeLessThan(32);
  expect(releaseLocalFilePreview).toHaveBeenCalledTimes(40);
  expect(active.size).toBe(0);
});

it('keeps the complete image available after releasing its local handle', async () => {
  const bytes = new Uint8Array(localFileChunkSize + 2).fill(7);
  bytes.set([1, 2], localFileChunkSize);
  const releaseLocalFilePreview = vi.fn();
  const readLocalFileChunk = vi.fn(async (_id: string, offset: number, length: number) =>
    bytes.slice(offset, offset + length),
  );
  vi.stubGlobal('window', {
    beings: {
      previewLocalFile: async () => ({ id: 'img', mime: 'image/png', chunkedSize: bytes.length }),
      readLocalFileChunk,
      releaseLocalFilePreview,
    },
  });
  const { signal } = new AbortController();
  const image = await withLocalThumbnail('img.png', signal, (file) => localImageBlob(file, signal));
  expect(releaseLocalFilePreview).toHaveBeenCalledWith('img');
  expect(readLocalFileChunk.mock.calls).toEqual([
    ['img', 0, localFileChunkSize],
    ['img', localFileChunkSize, 2],
  ]);
  expect(image?.type).toBe('image/png');
  expect(image?.size).toBe(bytes.length);
  expect(await image?.slice(-2).arrayBuffer()).toEqual(new Uint8Array([1, 2]).buffer);
});

it('stops a disposed thumbnail between chunks and releases its capability once', async () => {
  const controller = new AbortController();
  const releaseLocalFilePreview = vi.fn();
  const readLocalFileChunk = vi.fn(async () => {
    controller.abort();
    return new Uint8Array(localFileChunkSize);
  });
  vi.stubGlobal('window', {
    beings: {
      previewLocalFile: async () => ({ id: 'img', mime: 'image/png', chunkedSize: 1_000_000 }),
      readLocalFileChunk,
      releaseLocalFilePreview,
    },
  });
  await expect(
    withLocalThumbnail('img.png', controller.signal, (file) =>
      localImageBlob(file, controller.signal),
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(readLocalFileChunk).toHaveBeenCalledOnce();
  expect(releaseLocalFilePreview).toHaveBeenCalledExactlyOnceWith('img');
});
