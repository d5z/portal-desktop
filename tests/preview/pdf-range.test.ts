import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { expect, it, vi } from 'vitest';
import { localFileChunkSize } from '../../desktop/shared/files/local';
import { createPdfRange } from '../../desktop/renderer/shared/services/pdf-range';
import { loadPdfDocument } from '../../desktop/renderer/shared/services/pdf-document';

it('opens a PDF over 128 MiB using only the page tree and cross-reference ranges', async ({
  onTestFinished,
}) => {
  vi.stubGlobal('location', new URL('beings://desktop/'));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
  ];
  let header = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = header.length;
    header += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  // A sparse, unused stream separates the page from the cross-reference table.
  const streamSize = 129 * 1024 * 1024;
  offsets.push(String(header.length).padStart(10, '0') + ' 00000 n \n');
  header += `4 0 obj\n<< /Length ${streamSize} >>\nstream\n`;
  const tailStart = header.length + streamSize;
  const end = '\nendstream\nendobj\n';
  const xref = tailStart + end.length;
  const trailer = `${end}xref\n0 5\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const read = vi.fn(async (offset: number, length: number) => {
    const bytes = new Uint8Array(length).fill(32);
    if (offset === 0) bytes.set(new TextEncoder().encode(header));
    if (offset + length > tailStart)
      bytes.set(new TextEncoder().encode(trailer), tailStart - offset);
    return bytes;
  });
  const failed = vi.fn();
  const range = createPdfRange(pdfjs, tailStart + trailer.length, read, failed);
  const task = loadPdfDocument(pdfjs, range);
  onTestFinished(() => task.destroy());
  const page = await (await task.promise).getPage(1);
  expect(page.view).toEqual([0, 0, 200, 300]);
  expect(failed).not.toHaveBeenCalled();
  expect(read.mock.calls.some(([offset, length]) => offset + length > xref)).toBe(true);
  expect(read.mock.calls.reduce((total, [, length]) => total + length, 0)).toBeLessThan(
    1024 * 1024,
  );
});

it('splits merged PDF ranges across IPC reads and responds to PDF.js only once', async () => {
  const size = localFileChunkSize + 123;
  const read = vi.fn(async (offset: number, length: number) =>
    new Uint8Array(length).fill(offset > localFileChunkSize ? 2 : 1),
  );
  const range = createPdfRange(pdfjs, size, read, vi.fn());
  const response = vi.spyOn(range, 'onDataRange').mockImplementation(() => {});
  await range.requestDataRange(23, size);
  expect(read.mock.calls).toEqual([
    [23, localFileChunkSize],
    [23 + localFileChunkSize, 100],
  ]);
  expect(response).toHaveBeenCalledTimes(1);
  const [start, bytes] = response.mock.calls[0];
  expect(start).toBe(23);
  expect(bytes?.length).toBe(size - 23);
  expect(bytes?.[localFileChunkSize - 1]).toBe(1);
  expect(bytes?.[localFileChunkSize]).toBe(2);
});

it('drops cancelled reads and reports failures while the preview is open', async () => {
  const read = vi.fn().mockRejectedValue(new Error('changed file'));
  const failed = vi.fn();
  const range = createPdfRange(pdfjs, 123, read, failed);
  await range.requestDataRange(0, 123);
  expect(failed).toHaveBeenCalledOnce();
  const pending = range.requestDataRange(0, 123);
  range.abort();
  await pending;
  await range.requestDataRange(0, 123);
  expect(read).toHaveBeenCalledTimes(2);
  expect(failed).toHaveBeenCalledOnce();
});

it('stops a merged request before its second IPC read on close', async () => {
  const read = vi.fn(async () => new Uint8Array(localFileChunkSize));
  const failed = vi.fn();
  const range = createPdfRange(pdfjs, localFileChunkSize + 1, read, failed);
  const response = vi.spyOn(range, 'onDataRange');
  const pending = range.requestDataRange(0, localFileChunkSize + 1);
  range.abort();
  await pending;
  expect(read).toHaveBeenCalledOnce();
  expect(response).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
});
