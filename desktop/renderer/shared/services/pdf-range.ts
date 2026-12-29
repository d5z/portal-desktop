import type * as PdfJs from 'pdfjs-dist';
import { localFileChunkSize } from '../../../shared/files/local';

export function createPdfRange(
  { PDFDataRangeTransport }: typeof PdfJs,
  size: number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
  onError: () => void,
) {
  class PdfRange extends PDFDataRangeTransport {
    private closed = false;

    async requestDataRange(begin: number, end: number) {
      if (this.closed) return;
      try {
        // PDF.js can merge adjacent ranges and expects exactly one response per request.
        const length = end - begin;
        const first = await read(begin, Math.min(localFileChunkSize, length));
        if (this.closed) return;
        if (length <= localFileChunkSize) return this.onDataRange(begin, first);
        const data = new Uint8Array(length);
        data.set(first);
        for (let offset = localFileChunkSize; offset < length; offset += localFileChunkSize) {
          const bytes = await read(begin + offset, Math.min(localFileChunkSize, length - offset));
          if (this.closed) return;
          data.set(bytes, offset);
        }
        this.onDataRange(begin, data);
      } catch {
        if (!this.closed) onError();
      }
    }

    abort() {
      this.closed = true;
    }
  }

  return new PdfRange(size, null);
}
