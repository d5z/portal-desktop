import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { deliveryPreview } from '../../desktop/renderer/shared/services/delivery-preview';
import { MAX_HOME_PREVIEW } from '../../desktop/shared/home/api';

const path = 'north/note.txt';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const first = { path, sha256: sha('V1') };
const content = (text: string, owner = 'a') => ({
  path,
  name: 'note.txt',
  bytes: new TextEncoder().encode(text),
  owner,
});
const signal = new AbortController().signal;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

it('does not accept an unrelated, forged or cross-instance cover as proof of a receipt', async () => {
  const foreign = await deliveryPreview({ preview: async () => content('V1') }).load(first, signal);
  const source = deliveryPreview({ preview: async () => content('V2') });
  for (const verified of [
    foreign.blob,
    new Blob(['V3']),
    new Blob([new Uint8Array(MAX_HOME_PREVIEW + 1)]),
  ]) {
    const version = { ...first, verified };
    const file = await source.open(path, version, signal);
    expect(file.changedTo).toBe(sha('V2'));
    expect(text(file.bytes)).toBe('V2');
  }
});

it('drops cached bytes after a grant expires or the Home profile changes', async () => {
  let owner = 'a';
  const preview = vi.fn(async () => content('V1', owner));
  const api = { preview, checkFileAccess: async () => owner };
  const source = deliveryPreview(api);
  await source.load(first, signal);
  preview.mockImplementation(async () => content('V2', owner));
  expect(text((await source.open(path, first, signal)).bytes)).toBe('V1');
  expect(preview).toHaveBeenCalledTimes(1);
  owner = 'b';
  await expect(source.open(path, first, signal)).rejects.toThrow();
  owner = 'a';
  expect((await source.open(path, first, signal)).changedTo).toBe(sha('V2'));
});

it('does not rejoin a cancelled read or let its cleanup remove a newer flight', async () => {
  const old = deferred<ReturnType<typeof content>>();
  const next = deferred<ReturnType<typeof content>>();
  const preview = vi.fn().mockReturnValueOnce(old.promise).mockReturnValue(next.promise);
  const source = deliveryPreview({ preview });
  const controller = new AbortController();
  const late = source.load(first, controller.signal);
  const rejected = expect(late).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  const reopened = source.load(first, signal);
  old.resolve(content('V2'));
  await rejected;
  const second = source.load(first, signal);
  next.resolve(content('V1'));
  expect((await reopened).changedTo).toBeUndefined();
  expect((await second).blob).toBe((await reopened).blob);
  expect(preview).toHaveBeenCalledTimes(2);
});

it('never deduplicates unversioned path reads, even when size and path are identical', async () => {
  let value = 'V1';
  const source = deliveryPreview({ preview: async () => content(value) });
  const previous = source.load({ path, size: 2 }, signal);
  value = 'V2';
  const current = source.load({ path, size: 2 }, signal);
  expect(await (await previous).blob.text()).toBe('V1');
  expect(await (await current).blob.text()).toBe('V2');
});

it('hashes and renders the same immutable subarray even when the producer reuses its buffer', async () => {
  const data = new TextEncoder().encode('xV1x');
  const source = deliveryPreview({
    preview: async () => ({ ...content(''), bytes: data.subarray(1, 3) }),
  });
  const preview = source.open(path, first, signal);
  await Promise.resolve();
  data[2] = 50;
  const file = await preview;
  expect(text(file.bytes)).toBe('V1');
  expect(sha(text(file.bytes))).toBe(file.deliveredSha256);
  file.bytes.fill(0);
  expect(text((await source.open(path, first, signal)).bytes)).toBe('V1');
});

it('refuses already aborted readers and cancelled cache hits', async () => {
  const preview = vi.fn(async () => content('V1'));
  const source = deliveryPreview({ preview });
  await expect(source.load(first, AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(preview).not.toHaveBeenCalled();
  await source.load(first, signal);
  await expect(source.open(path, first, AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  });
});

it('keeps a mounted verified cover usable across eviction, then releases it on unmount', async () => {
  const preview = vi.fn(async () => content('V1'));
  const source = deliveryPreview({ preview, checkFileAccess: async () => 'a' });
  const stop = source.watch(first, vi.fn());
  await source.load(first, signal);
  for (let i = 0; i < 48; i++) await source.load({ ...first, path: i + '.txt' }, signal);
  preview.mockImplementation(async () => content('V2'));
  expect(text((await source.open(path, first, signal)).bytes)).toBe('V1');
  stop();
  expect((await source.open(path, first, signal)).changedTo).toBe(sha('V2'));
});

it('does not publish a preview if another reader observed revocation during byte conversion', async () => {
  let owner = 'a';
  const source = deliveryPreview({
    preview: async () => content('V1'),
    checkFileAccess: async () => owner,
  });
  const cached = await source.load(first, signal);
  const gate = deferred<ArrayBuffer>();
  const started = deferred<void>();
  vi.spyOn(cached.blob, 'arrayBuffer').mockImplementationOnce(() => {
    started.resolve();
    return gate.promise;
  });
  const opening = source.open(path, first, signal);
  await started.promise;
  owner = 'b';
  await expect(source.load(first, signal)).rejects.toThrow();
  gate.resolve(new TextEncoder().encode('V1').buffer);
  await expect(opening).rejects.toThrow();
});

it('clears covers on a failed read after a grant is revoked but keeps them for an unrelated missing file', async () => {
  let allowed = true;
  const preview = vi.fn(async () => content('V1'));
  const cleared = vi.fn();
  const source = deliveryPreview({
    preview,
    checkFileAccess: async () => {
      if (!allowed) throw Error('revoked');
      return 'a';
    },
  });
  source.watch(first, cleared);
  await source.load(first, signal);
  preview.mockRejectedValue(Error('missing'));
  await expect(source.open('missing.txt', undefined, signal)).rejects.toThrow();
  expect(text((await source.open(path, first, signal)).bytes)).toBe('V1');
  allowed = false;
  await expect(source.open('missing.txt', undefined, signal)).rejects.toThrow();
  expect(cleared).toHaveBeenLastCalledWith(undefined);
});
