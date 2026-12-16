import { useLocale } from '../../shared/hooks/use-locale';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { memo, useEffect, useState } from 'react';
import { workImageMime, type WorkAttachment } from '../../../shared/work/attachments';
import { rasterPreviewExtension } from '../../../shared/files/local';
import { ImageViewer } from '../../shared/components/image-viewer';
import { IconButton } from '../../shared/components/icon-button';
import { WorkIcon } from '../../shared/icons/work-icon';
import { workExecutors } from '../../../shared/work/transport';
import styles from '../work.module.scss';

export const WorkAttachmentTile = memo(
  function WorkAttachmentTile({
    source,
    endpoint,
    executor,
    sessionId,
    remove,
    disabled,
    inline,
  }: {
    source: File | WorkAttachment;
    endpoint: string;
    executor?: string;
    sessionId?: string;
    remove?(): void;
    disabled?: boolean;
    inline?: boolean;
  }) {
    useLocale();

    const [src, setSrc] = useState<string | null>();
    const [open, setOpen] = useState(false);
    const image = source instanceof File ? workImageMime.test(source.type) : source.type !== 'file';
    useEffect(() => {
      setSrc(undefined);
      if (!image) return;
      const controller = new AbortController();
      let objectUrl: string | undefined;
      const blobUrl = (blob: Blob) => {
        if (controller.signal.aborted) return null;
        objectUrl = URL.createObjectURL(blob);
        return objectUrl;
      };
      const load = async (): Promise<string | null> => {
        if (source instanceof File) return blobUrl(source);
        if (source.type === 'image')
          return /^data:image\/(png|jpeg|webp|gif);base64,/i.test(source.src) ? source.src : null;
        if (source.type === 'localImage' && rasterPreviewExtension.test(source.path)) {
          const preview = await window.beings.previewLocalFile?.(source.path);
          if (preview) void window.beings.releaseLocalFilePreview?.(preview.id);
          if (preview?.bytes && preview.mime && workImageMime.test(preview.mime)) {
            return blobUrl(new Blob([new Uint8Array(preview.bytes)], { type: preview.mime }));
          }
        } else if (source.type === 'executorImage' && executor && sessionId) {
          return (
            (await workExecutors(endpoint)[executor]?.readImage?.(
              sessionId,
              source.reference,
              controller.signal,
            )) ?? null
          );
        }
        return null;
      };
      void load()
        .catch(() => null)
        .then((url) => {
          if (!controller.signal.aborted) setSrc(url);
        });
      return () => {
        controller.abort();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }, [source, image, endpoint, executor, sessionId]);
    const name = source.name || commonText('image');
    return (
      <span
        className={
          inline ? `${styles.attachmentTile} ${styles.inlineAttachment}` : styles.attachmentTile
        }
        data-image={image}
      >
        {src ? (
          <button
            type="button"
            className={styles.attachmentPreview}
            aria-label={t('previewImageName', { name })}
            onClick={() => setOpen(true)}
          >
            <img
              src={src}
              alt={name}
              draggable={false}
              loading={remove ? 'eager' : 'lazy'}
              onError={() => setSrc(null)}
            />
          </button>
        ) : (
          <span className={styles.attachmentName} title={name}>
            <WorkIcon name="file" width="16" height="16" />
            <span>
              {name}
              {image && src === null && !remove ? t('previewUnavailable') : ''}
            </span>
          </span>
        )}
        {remove && (
          <IconButton
            label={t('removeName', { name })}
            className={styles.removeAttachment}
            disabled={disabled}
            onClick={remove}
          >
            <WorkIcon name="close" width="14" height="14" />
          </IconButton>
        )}
        {open && src && (
          <ImageViewer src={src} name={name} actions={null} onClose={() => setOpen(false)} />
        )}
      </span>
    );
  },
  (previous, next) =>
    previous.endpoint === next.endpoint &&
    previous.executor === next.executor &&
    previous.sessionId === next.sessionId &&
    previous.remove === next.remove &&
    previous.disabled === next.disabled &&
    previous.inline === next.inline &&
    (previous.source === next.source ||
      (!(previous.source instanceof File) &&
        !(next.source instanceof File) &&
        JSON.stringify(previous.source) === JSON.stringify(next.source))),
);
