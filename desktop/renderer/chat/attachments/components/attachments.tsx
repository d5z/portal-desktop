import { t } from '../../../shared/locales/attachments';
import { t as commonText } from '../../../shared/locales/common';
import { imagePreviewSize, rememberImageSize } from '../services/image-preview-size';
import { AttachmentFilePreview } from './file-preview';
import { AttachmentImage } from './image';
import { AttachmentAudio } from './audio';
import { AttachmentDownload } from '../../../shared/components/attachment-download';
import { useEffect, useState, type ReactNode } from 'react';
import type { AttachmentPart } from '../services/messages';
import {
  attachmentFetch,
  attachmentContentPath,
} from '../../../shared/services/attachment-transport';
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
  const { ref, ready } = useNearViewport<HTMLDivElement>(!!localImage);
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
          style={imagePreviewSize(endpoint, part.attachment_id)}
          role="status"
          aria-label={t('imageName', { name: part.name })}
          aria-busy="true"
        />
      ) : (
        <div className="attachment-deferred">{part.name}</div>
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
  const [imageBlob, setImageBlob] = useState<Blob>();
  const [preview, setPreview] = useState(''),
    [previewError, setPreviewError] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const image = /^image\/(png|jpeg|gif|webp)$/.test(part.mime);
  useEffect(() => {
    if (!image || localImage) return;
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
        // Decode before swapping the skeleton, so the image never has zero height.
        const decoded = new Image();
        decoded.src = url;
        await decoded.decode();
        if (controller.signal.aborted) return;
        rememberImageSize(
          endpoint,
          part.attachment_id,
          decoded.naturalWidth,
          decoded.naturalHeight,
        );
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
  }, [endpoint, part.attachment_id, image, localImage, previewAttempt]);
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
            onImageLoad={(img) =>
              rememberImageSize(endpoint, part.attachment_id, img.naturalWidth, img.naturalHeight)
            }
          />
        ) : previewError ? (
          <div
            className="attachment-image-failure"
            style={imagePreviewSize(endpoint, part.attachment_id)}
          >
            <ChatStatusRow
              title={previewError}
              detail={part.name}
              tone="error"
              inActions
              retry={{
                label: t('reloadImage'),
                run: () => {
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
            style={imagePreviewSize(endpoint, part.attachment_id)}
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
