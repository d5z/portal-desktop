import { t } from '../../../shared/locales/attachments';
import { t as commonText } from '../../../shared/locales/common';
import { AttachmentFilePreview } from './file-preview';
import { AttachmentImage } from './image';
import { AttachmentAudio } from './audio';
import { AttachmentDownload } from '../../../shared/components/attachment-download';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import type { AttachmentPart } from '../services/messages';
import {
  attachmentFetch,
  attachmentContentPath,
} from '../../../shared/services/attachment-transport';
import { ImagePreviewCache } from '../services/image-preview-cache';
import { useNearViewport } from '../../../shared/hooks/use-near-viewport';
import { ChatStatusRow } from '../../../shared/components/chat-status-row';
export function attachmentProgress(part: AttachmentPart) {
  const p = part.progress;
  if (part.parse_status === 'ready') return t('parsingComplete');
  if (part.parse_status === 'failed') return t('parsingFailed');
  if (p?.stage === 'assembling') return t('assemblingFullResults');
  if (typeof p?.completed === 'number' && Number.isFinite(p.completed))
    return t('processingProgress', {
      completed: p.completed,
      totalSuffix: Number.isFinite(p.total) ? ` / ${p.total}` : '',
      unit: p.unit === 'page' ? t('pages') : t('sections'),
    });
  return (
    (
      {
        receiving: t('receiving'),
        uploaded: t('uploadedWaitingToParse'),
        parsing: t('parsing'),
        unavailable: t('attachmentUnavailable'),
      } as Record<string, string>
    )[part.parse_status] || t('waitingToProcess')
  );
}
const seenAttachmentCards = new Set<string>();
const cachedAttachmentImageBlobs = new ImagePreviewCache<Blob>(64);
function rememberSeenCard(key: string) {
  seenAttachmentCards.delete(key);
  seenAttachmentCards.add(key);
  if (seenAttachmentCards.size > 400) {
    const oldest = seenAttachmentCards.values().next().value;
    if (oldest !== undefined) seenAttachmentCards.delete(oldest);
  }
}

export function AttachmentCard({
  part,
  endpoint,
  localImage,
  processing,
  showExcerpt,
}: {
  part: AttachmentPart;
  endpoint: string;
  localImage?: { src: string; blob: Blob };
  processing?: ReactNode;
  showExcerpt?: boolean;
}) {
  const cardKey = `${endpoint}\0${part.attachment_id}`;
  const { ref, ready } = useNearViewport<HTMLDivElement>(
    !!localImage || seenAttachmentCards.has(cardKey),
  );
  useEffect(() => {
    if (ready) rememberSeenCard(cardKey);
  }, [ready, cardKey]);
  return (
    <div ref={ref} className="attachment-card-host">
      {ready ? (
        <LoadedAttachmentCard
          showExcerpt={showExcerpt}
          part={part}
          endpoint={endpoint}
          localImage={localImage}
        />
      ) : part.mime.startsWith('image/') ? (
        <div
          className="attachment-image-placeholder attachment-image-skeleton"
          role="status"
          aria-label={t('imageName', { name: part.name })}
          aria-busy="true"
        />
      ) : (
        <div
          className="attachment-deferred"
          data-file={!part.mime.startsWith('audio/') || undefined}
        >
          {part.name}
        </div>
      )}
      {processing}
    </div>
  );
}
function LoadedAttachmentCard({
  showExcerpt,
  part,
  endpoint,
  localImage,
}: {
  showExcerpt?: boolean;
  part: AttachmentPart;
  endpoint: string;
  localImage?: { src: string; blob: Blob };
}) {
  const cacheKey = `${endpoint}\0${part.attachment_id}`;
  const [imageBlob, setImageBlob] = useState<Blob>();
  const [preview, setPreview] = useState(''),
    [previewError, setPreviewError] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const image = /^image\/(png|jpeg|gif|webp)$/.test(part.mime);
  useLayoutEffect(() => {
    if (!image || localImage) return;
    const hit = cachedAttachmentImageBlobs.get(cacheKey);
    if (!hit) return;
    const url = URL.createObjectURL(hit);
    setImageBlob(hit);
    setPreview(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [cacheKey, image, localImage, previewAttempt]);
  useEffect(() => {
    if (!image || localImage || cachedAttachmentImageBlobs.get(cacheKey)) return;
    const controller = new AbortController();
    let url = '';
    void attachmentFetch(endpoint, attachmentContentPath(part.attachment_id, true), {
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok || !/^image\/(png|jpeg|gif|webp)$/.test(r.headers.get('content-type') || ''))
          throw new Error(t('imagePreviewUnavailable'));
        const blob = await r.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        // Keep the skeleton visible until the first frame is ready.
        const decoded = new Image();
        decoded.src = url;
        await decoded.decode();
        if (controller.signal.aborted) return;
        cachedAttachmentImageBlobs.set(cacheKey, blob, blob.size);
        setImageBlob(blob);
        setPreview(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreviewError(t('imagePreviewUnavailable'));
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [cacheKey, endpoint, part.attachment_id, image, localImage, previewAttempt]);
  if (showExcerpt !== false && part.mime.startsWith('audio/'))
    return <AttachmentAudio part={part} endpoint={endpoint} />;
  if (image)
    return (
      <section className="attachment-image-card" aria-label={part.name}>
        {localImage?.src || preview ? (
          <AttachmentImage
            blob={localImage?.blob || imageBlob}
            src={localImage?.src || preview}
            name={part.name}
            endpoint={endpoint}
            id={part.attachment_id}
          />
        ) : previewError ? (
          <div className="attachment-image-failure">
            <ChatStatusRow
              title={previewError}
              detail={part.name}
              tone="error"
              inActions
              retry={{
                label: t('reloadImage'),
                run: () => {
                  cachedAttachmentImageBlobs.delete(cacheKey);
                  setPreviewError('');
                  setPreviewAttempt((n) => n + 1);
                },
              }}
            >
              <AttachmentDownload
                iconOnly
                endpoint={endpoint}
                id={part.attachment_id}
                name={part.name}
              >
                {commonText('downloadOriginalImage')}
              </AttachmentDownload>
            </ChatStatusRow>
          </div>
        ) : (
          <div
            className="attachment-image-placeholder attachment-image-skeleton"
            role="status"
            aria-label={t('loadingImageName', { name: part.name })}
            aria-busy="true"
          />
        )}
      </section>
    );
  return (
    <section
      className="attachment-card"
      data-compact={showExcerpt === false || undefined}
      data-format={part.name.split('.').pop()?.toLowerCase()}
      aria-label={part.name}
    >
      <AttachmentFilePreview part={part} endpoint={endpoint} showExcerpt={showExcerpt} />
    </section>
  );
}
