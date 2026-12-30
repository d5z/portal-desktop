import { afterEach, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { localFileChunkSize } from '../../desktop/shared/files/local';
import {
  localArchiveText,
  readLocalArchive,
} from '../../desktop/renderer/preview/lib/local-archive';
import { readZipDirectory } from '../../desktop/renderer/preview/lib/local-zip';

afterEach(() => {
  vi.unstubAllGlobals();
});

function source(bytes: Uint8Array, base = 0) {
  const read = vi.fn(async (id: string, offset: number, length: number) => {
    expect(id).toBe('preview');
    expect(length).toBeGreaterThan(0);
    expect(length).toBeLessThanOrEqual(localFileChunkSize);
    expect(offset).toBeGreaterThanOrEqual(base);
    return bytes.subarray(offset - base, offset - base + length);
  });
  vi.stubGlobal('window', { beings: { readLocalFileChunk: read } });
  return read;
}

it('lists only central directory names, including a name spanning IPC pages', async () => {
  const files: Record<string, Uint8Array> = {
    '项目/报告.pdf': new Uint8Array(2 * localFileChunkSize),
  };
  for (let i = 0; i < 8; i++) files['x'.repeat(55_000) + i] = new Uint8Array();
  const bytes = zipSync(files, { level: 0 });
  const read = source(bytes);
  const names = await readLocalArchive('preview', bytes.length, 'zip');
  expect(names).toBe(Object.keys(files).join('\n'));
  expect(names).toBe(localArchiveText(bytes, 'zip'));
  const directory = new DataView(bytes.buffer).getUint32(bytes.length - 6, true);
  expect(read.mock.calls.every(([, offset]) => offset >= directory)).toBe(true);
});

it.each([0, 6] as const)('reads only Word body bytes at compression level %i', async (level) => {
  const body = strToU8('<w:document>' + '正文'.repeat(100_000) + '</w:document>');
  const bytes = zipSync({
    'word/media/large.png': [new Uint8Array(2 * localFileChunkSize), { level: 0 }],
    'word/document.xml': [body, { level }],
  });
  const read = source(bytes);
  const [, doc] = await readZipDirectory('preview', bytes.length);
  expect(doc).toMatchObject({
    name: 'word/document.xml',
    originalSize: body.length,
    method: level ? 8 : 0,
  });
  expect(Buffer.compare(await doc.read(body.length), body)).toBe(0);
  expect(read.mock.calls.every(([, offset]) => offset >= 2 * localFileChunkSize)).toBe(true);
});

it('keeps XML safeguards and refuses an oversized body before reading its contents', async () => {
  const bytes = zipSync({ 'word/document.xml': strToU8('<!DOCTYPE document><document/>') });
  const read = source(bytes);
  await expect(readLocalArchive('preview', bytes.length, 'docx')).rejects.toThrow(
    'Invalid Word document',
  );
  const data = new DataView(bytes.buffer);
  const directory = data.getUint32(bytes.length - 6, true);
  data.setUint32(directory + 24, 8 * 1024 * 1024 + 1, true);
  read.mockClear();
  await expect(readLocalArchive('preview', bytes.length, 'docx')).rejects.toThrow('too large');
  expect(read.mock.calls.every(([, offset]) => offset >= directory)).toBe(true);
});

it('checks the real inflation size and propagates a closed preview', async () => {
  const bytes = zipSync({ 'word/document.xml': new Uint8Array(1 << 20) });
  const data = new DataView(bytes.buffer);
  data.setUint32(data.getUint32(bytes.length - 6, true) + 24, 32, true);
  const read = source(bytes);
  const [entry] = await readZipDirectory('preview', bytes.length);
  await expect(entry.read(32)).rejects.toThrow('too large');
  read.mockRejectedValueOnce(new DOMException('Preview closed', 'AbortError'));
  await expect(entry.read(32)).rejects.toMatchObject({ name: 'AbortError' });
});

it('handles ZIP comments and rejects invalid offsets, excessive entry counts and short reads', async () => {
  const zip = zipSync({ '说明.txt': strToU8('example') });
  const bytes = new Uint8Array(zip.length + 50);
  bytes.set(zip);
  const data = new DataView(bytes.buffer);
  data.setUint16(zip.length - 2, 50, true);
  const read = source(bytes);
  expect(await readLocalArchive('preview', bytes.length, 'zip')).toBe('说明.txt');
  read.mockResolvedValueOnce(new Uint8Array());
  await expect(readZipDirectory('preview', bytes.length)).rejects.toThrow('Incomplete');
  data.setUint32(zip.length - 6, bytes.length, true);
  await expect(readZipDirectory('preview', bytes.length)).rejects.toThrow('Invalid ZIP directory');
  data.setUint16(zip.length - 12, 10_001, true);
  await expect(readZipDirectory('preview', bytes.length)).rejects.toThrow('Too many');
});

it('handles ZIP64 directory and entry offsets beyond 4 GiB without allocating the prefix', async () => {
  const base = 2 ** 32;
  const entry = zipSync({ report: strToU8('abc') }, { level: 0 });
  const end = entry.length - 22;
  const directory = new DataView(entry.buffer).getUint32(end + 16, true);
  const record = end + 12;
  const locator = record + 56;
  const bytes = new Uint8Array(locator + 20 + 22);
  const data = new DataView(bytes.buffer);
  bytes.set(entry.subarray(0, end));
  data.setUint16(directory + 30, 12, true);
  data.setUint32(directory + 42, 0xffffffff, true);
  data.setUint16(end, 1, true);
  data.setUint16(end + 2, 8, true);
  data.setBigUint64(end + 4, BigInt(base), true);
  data.setUint32(record, 0x06064b50, true);
  data.setBigUint64(record + 4, 44n, true);
  data.setBigUint64(record + 24, 1n, true);
  data.setBigUint64(record + 32, 1n, true);
  data.setBigUint64(record + 40, BigInt(record - directory), true);
  data.setBigUint64(record + 48, BigInt(base + directory), true);
  data.setUint32(locator, 0x07064b50, true);
  data.setBigUint64(locator + 8, BigInt(base + record), true);
  data.setUint32(locator + 16, 1, true);
  bytes.set(entry.subarray(end), locator + 20);
  data.setUint32(bytes.length - 6, 0xffffffff, true);
  source(bytes, base);
  const [row] = await readZipDirectory('preview', base + bytes.length);
  expect(row.name).toBe('report');
  expect(await row.read(3)).toEqual(strToU8('abc'));
});
