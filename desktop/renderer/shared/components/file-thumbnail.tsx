import { t } from '../locales/common';
import { useEffect, useRef, useState } from 'react';
import {
  MAX_HOME_PREVIEW,
  type HomeFilePreview,
  type HomeFilesAPI,
} from '../../../shared/home/api';
import type { LocalFilePreview } from '../../../shared/files/local';
import { FileTypeIcon } from './file-type-icon';
import TiltedCard from './react-bits/TiltedCard';
import { loadPdfDocument } from '../services/pdf-document';
import { createPdfRange } from '../services/pdf-range';
import { localImageBlob, withLocalThumbnail } from '../services/local-thumbnail';
import styles from './file-thumbnail.module.scss';

export function FileThumbnail({
  file,
  source,
  iconClassName,
  cover,
  onPageCount,
  onOpen,
}: {
  file: { name: string; path: string; size?: number };
  source?: 'local' | Pick<HomeFilesAPI, 'preview'>;
  iconClassName?: string;
  cover?: boolean;
  onPageCount?: (count: number) => void;
  onOpen?: () => void;
}) {
  const { name, path, size } = file;
  const host = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState<{ url: string; width: number; height: number }>();

  useEffect(() => {
    setThumbnail(undefined);
    const pdf = /\.pdf$/i.test(name);
    if (!source || (source === 'local' && (size === undefined || !window.beings?.previewLocalFile)))
      return;
    // Only automatic grid thumbnails use this budget. Opening the file is independent.
    if ((size ?? 0) > MAX_HOME_PREVIEW || (!pdf && !/\.(png|jpe?g|gif|webp|avif)$/i.test(name)))
      return;

    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | undefined;
    let documentTask: ReturnType<typeof loadPdfDocument> | undefined;
    let range: ReturnType<typeof createPdfRange> | undefined;
    let stopLoading: (() => void) | undefined;
    const closePdf = () => {
      range?.abort();
      stopLoading?.();
      const task = documentTask;
      documentTask = undefined;
      void task?.destroy().catch(() => {});
    };

    const render = async (file: LocalFilePreview | HomeFilePreview) => {
      const chunked = 'id' in file && file.chunkedSize ? file : undefined;
      const byteLength = file.bytes?.byteLength ?? chunked?.chunkedSize;
      if (signal.aborted || !byteLength || byteLength > MAX_HOME_PREVIEW) return;
      const canvas = document.createElement('canvas');
      // Keep only a 2x thumbnail in memory; opening the file still loads the original.
      if (pdf) {
        const pdfjs = await import('pdfjs-dist');
        if (signal.aborted) return;
        if (chunked)
          range = createPdfRange(
            pdfjs,
            byteLength,
            (offset, length) => window.beings.readLocalFileChunk!(chunked.id, offset, length),
            closePdf,
          );
        documentTask = loadPdfDocument(pdfjs, range ?? new Uint8Array(file.bytes!));
        const doc = await documentTask.promise;
        const page = await doc.getPage(1);
        if (signal.aborted) return;

        const original = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: cover
            ? Math.min(540 / original.width, 1024 / original.height)
            : Math.min(208 / original.width, 152 / original.height),
        });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        if (!signal.aborted) onPageCount?.(doc.numPages);
      } else {
        const image = await createImageBitmap(
          chunked ? await localImageBlob(chunked, signal) : new Blob([new Uint8Array(file.bytes!)]),
        );
        if (signal.aborted) {
          image.close();
          return;
        }
        const scale = Math.min(1, 208 / image.width, 152 / image.height);
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        image.close();
      }
      if (signal.aborted) return;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!signal.aborted && blob) {
        objectUrl = URL.createObjectURL(blob);
        const scale = Math.min(104 / canvas.width, 76 / canvas.height);
        setThumbnail({
          url: objectUrl,
          width: canvas.width * scale,
          height: canvas.height * scale,
        });
      }
    };

    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const load =
        source === 'local'
          ? withLocalThumbnail(path, signal, (file) => {
              if (!pdf) return render(file);
              // Destroying a PDF.js task during a range read can leave its promise
              // pending. A failed read or unmount still needs to release the host handle.
              const stopped = new Promise<void>((resolve) => {
                stopLoading = resolve;
              });
              return Promise.race([render(file), stopped]);
            })
          : source.preview(path).then(render);
      void load
        .catch(() => {
          if (cover && !signal.aborted) onPageCount?.(0);
        })
        .finally(closePdf);
    });
    observer.observe(host.current!);
    return () => {
      controller.abort();
      observer.disconnect();
      closePdf();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source, name, path, size, onPageCount, cover]);
  if (cover) return <div ref={host}>{thumbnail && <img src={thumbnail.url} alt="" />}</div>;

  const fallback = <FileTypeIcon path={file.path} className={iconClassName} glyph="chat-file" />;
  const previewLabel = t('previewThumbnailName', { name: file.name });
  return (
    <div className={styles.thumbnail} ref={host}>
      {thumbnail ? (
        <TiltedCard
          imageSrc={thumbnail.url}
          altText={file.name}
          captionText={previewLabel}
          containerWidth="100%"
          containerHeight="100%"
          imageWidth={`${(thumbnail.width / 104) * 100}%`}
          imageHeight={`${(thumbnail.height / 76) * 100}%`}
          radius={6}
          shadow={0.2}
          showTooltip={false}
          onClick={onOpen}
        />
      ) : onOpen ? (
        <button
          type="button"
          className={styles.thumbnailPreview}
          aria-label={previewLabel}
          onClick={onOpen}
        >
          {fallback}
        </button>
      ) : (
        fallback
      )}
    </div>
  );
}
