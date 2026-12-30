import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { deliveryPreview } from '../../desktop/renderer/shared/services/delivery-preview';
import { HomeLibrary } from '../../desktop/renderer/home/models/home-library';

const path = 'north/note.txt';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const first = 'QA-NORTH-V1\n合成件 北岸 第一版';
const second = 'QA-NORTH-V2\n合成件 北岸 第二版';
const signal = new AbortController().signal;

describe('chat delivery preview identities', () => {
  it('does not pin a path response to the wrong receipt, even for equal lengths', async () => {
    let text = second;
    const preview = vi.fn(async () => ({
      path,
      name: 'note.txt',
      bytes: new TextEncoder().encode(text),
    }));
    const source = deliveryPreview({ preview });
    const receipt = { path, sha256: sha(first), size: Buffer.byteLength(first) };
    expect(Buffer.byteLength(second)).toBe(receipt.size);
    const mismatch = await source.load(receipt, signal);
    expect(mismatch.changedTo).toBe(sha(second));
    expect(await mismatch.blob.text()).toBe(second);
    text = first;
    const restored = await source.load(receipt, signal);
    expect(restored.changedTo).toBeUndefined();
    expect(await restored.blob.text()).toBe(first);
    text = second;
    const hit = await source.load({ path, sha256: sha(first).toUpperCase() }, signal);
    expect(await hit.blob.text()).toBe(first);
    expect(preview).toHaveBeenCalledTimes(2);
    const current = await source.load({ path, sha256: sha(second) }, signal);
    expect(await current.blob.text()).toBe(second);
    expect(current.changedTo).toBeUndefined();
  });

  it.each([true, false])(
    'never trusts a digest across identities or unversioned reads (cache=%s)',
    async (cache) => {
      let text = first;
      const files = {
        preview: async () => ({
          path,
          name: 'note.txt',
          bytes: new TextEncoder().encode(text),
        }),
      };
      const source = deliveryPreview(files, cache);
      const receipt = { path, sha256: sha(first) };
      await source.load(receipt, signal);
      text = second;
      const another = deliveryPreview(files, cache);
      expect((await another.load(receipt, signal)).changedTo).toBe(sha(second));
      const again = await source.load(receipt, signal);
      expect(again.changedTo).toBe(cache ? undefined : sha(second));
      const plain = await source.load({ path }, signal);
      expect(plain.changedTo).toBeUndefined();
      expect(await plain.blob.text()).toBe(second);
      text = first;
      expect(await (await source.load({ path }, signal)).blob.text()).toBe(first);
    },
  );

  it('keeps different unversioned sizes separate during parallel reads', async () => {
    let text = first;
    const source = deliveryPreview({
      preview: async () => ({ path, name: 'note.txt', bytes: new TextEncoder().encode(text) }),
    });
    const one = source.load({ path, size: Buffer.byteLength(text) }, signal);
    text = second + '\n';
    const two = source.load({ path, size: Buffer.byteLength(text) }, signal);
    expect(await (await one).blob.text()).toBe(first);
    expect(await (await two).blob.text()).toBe(text);
  });

  it('retains the selected digest on retry, then clears the warning for another card at the same path', async () => {
    const preview = vi
      .fn(async () => ({
        path,
        name: 'note.txt',
        bytes: new TextEncoder().encode(second),
      }))
      .mockRejectedValueOnce(new Error('offline'));
    const library = new HomeLibrary({ preview, download: vi.fn(), list: vi.fn() });
    const source = deliveryPreview({ preview });
    const entry = (sha256: string) => ({
      path,
      name: 'note.txt',
      size: 38,
      type: 'file' as const,
      read: (signal: AbortSignal) => source.open(path, { sha256 }, signal),
    });
    await library.open(entry(sha(first)));
    expect(library.previewError).toContain('offline');
    await library.open(library.selected!);
    expect(library.preview).toMatchObject({
      deliveredSha256: sha(first),
      changedTo: sha(second),
      bytes: new TextEncoder().encode(second),
    });
    await library.open(entry(sha(second)));
    expect(library.preview?.changedTo).toBeUndefined();
    expect(library.preview?.deliveredSha256).toBe(sha(second));
  });
});
