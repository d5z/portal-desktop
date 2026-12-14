import { t } from '../../locales/preview';
import { useEffect, useRef, useState } from 'react';
import type { getDocument, PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocument } from '../../shared/services/pdf-document';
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
export function PdfPreview({ blob }: { blob: Blob }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let disposed = false,
      task: ReturnType<typeof getDocument> | undefined;
    setPdf(null);
    setError('');
    void Promise.all([import('pdfjs-dist'), blob.arrayBuffer()])
      .then(([pdfjs, data]) => {
        if (disposed) return;
        task = loadPdfDocument(pdfjs, new Uint8Array(data));
        return task.promise.then((doc) => {
          if (!disposed) setPdf(doc);
        });
      })
      .catch(() => {
        if (!disposed) setError(t('pdfUnavailable'));
      });
    return () => {
      disposed = true;
      void task?.destroy();
    };
  }, [blob]);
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
