import { t } from '../../locales/preview';
import { useEffect, useRef, useState } from 'react';
import type { getDocument, PDFDataRangeTransport, PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocument } from '../../shared/services/pdf-document';
import { createPdfRange } from '../../shared/services/pdf-range';

function PdfPage({ pdf, page }: { pdf: PDFDocumentProxy; page: number }) {
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false),
    [ratio, setRatio] = useState(0.707),
    [error, setError] = useState('');
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setVisible(entries[0].isIntersecting), {
      root: host.current?.closest('.pdf-pages'),
      rootMargin: '600px',
    });
    if (host.current) observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const target = canvas.current;
    if (!visible || !target) return;
    let disposed = false,
      render: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
    void pdf
      .getPage(page)
      .then((p) => {
        if (disposed) return;
        const native = p.getViewport({ scale: 1 });
        setRatio(native.width / native.height);
        const viewport = p.getViewport({ scale: Math.min(3, 1500 / native.width) });
        target.width = viewport.width;
        target.height = viewport.height;
        render = p.render({ canvas: target, viewport });
        return render.promise;
      })
      .catch(() => {
        if (!disposed) setError(t('pageUnavailableOpenTheOriginalFile'));
      });
    return () => {
      disposed = true;
      render?.cancel();
      target.width = 0;
      target.height = 0;
    };
  }, [pdf, page, visible]);
  return (
    <div ref={host} className="pdf-page" style={{ aspectRatio: ratio }}>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <canvas ref={canvas} aria-label={t('pdfPagePage', { page })} />
      )}
    </div>
  );
}
type PdfSource =
  { blob: Blob; local?: never } | { local: { id: string; size: number }; blob?: never };

export function PdfPreview({ blob, local }: PdfSource) {
  const id = local?.id;
  const size = local ? local.size : blob.size;
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let disposed = false,
      range: PDFDataRangeTransport | undefined,
      task: ReturnType<typeof getDocument> | undefined;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      range?.abort();
      void task?.destroy();
    };
    const fail = () => {
      if (disposed) return;
      setError(t('pdfUnavailable'));
      dispose();
    };
    setPdf(null);
    setError('');
    void import('pdfjs-dist')
      .then(async (pdfjs) => {
        if (disposed) return;
        range = createPdfRange(
          pdfjs,
          size,
          blob
            ? async (offset, length) =>
                new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer())
            : (offset, length) => window.beings.readLocalFileChunk!(id!, offset, length),
          fail,
        );
        task = loadPdfDocument(pdfjs, range);
        const doc = await task.promise;
        if (!disposed) setPdf(doc);
      })
      .catch(fail);
    return dispose;
  }, [blob, id, size]);
  return (
    <div className="pdf-pages" aria-label={t('continuousPdfPages')}>
      {error ? (
        <p role="alert">{error}</p>
      ) : !pdf ? (
        <p role="status">{t('loadingPages')}</p>
      ) : (
        Array.from({ length: pdf.numPages }, (_, i) => <PdfPage key={i} pdf={pdf} page={i + 1} />)
      )}
    </div>
  );
}
