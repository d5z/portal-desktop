import { useLocale } from '../../shared/hooks/use-locale';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { memo, useContext, useEffect, useState } from 'react';
import { workImageMime, type WorkAttachment } from '../../../shared/work/attachments';
import { rasterPreviewExtension } from '../../../shared/files/local';
import { MAX_HOME_PREVIEW } from '../../../shared/home/api';
import { useNearViewport } from '../../shared/hooks/use-near-viewport';
import { localImageBlob, withLocalThumbnail } from '../../shared/services/local-thumbnail';
import { ImageViewer } from '../../shared/components/image-viewer';
import { LocalFileAction } from '../../shared/components/local-file-context';
import { IconButton } from '../../shared/components/icon-button';
import { WorkIcon } from '../../shared/icons/work-icon';
import { workExecutors } from '../../../shared/work/transport';
import styles from '../work.module.scss';

type TileImage = string | { path: string } | null;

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

    const openLocal = useContext(LocalFileAction);
    const [loaded, setLoaded] = useState<{ source: typeof source; value: TileImage }>();
    const preview = loaded?.source === source ? loaded.value : undefined;
    const [opened, setOpened] = useState<string>();
    const image = source instanceof File ? workImageMime.test(source.type) : source.type !== 'file';
    const { ref, ready } = useNearViewport<HTMLSpanElement>(source.type !== 'localImage');
    useEffect(() => {
      setLoaded(undefined);
      setOpened(undefined);
      if (!image || !ready) return;
      const controller = new AbortController();
      let objectUrl: string | undefined;
      const blobUrl = (blob: Blob) => {
        if (controller.signal.aborted) return null;
        objectUrl = URL.createObjectURL(blob);
        return objectUrl;
      };
      const load = async (): Promise<TileImage> => {
        if (source instanceof File) return blobUrl(source);
        if (source.type === 'image')
          return /^data:image\/(png|jpeg|webp|gif);base64,/i.test(source.src) ? source.src : null;
        if (source.type === 'localImage' && rasterPreviewExtension.test(source.path)) {
          return withLocalThumbnail(source.path, controller.signal, async (file) => {
            if (!file.mime || !workImageMime.test(file.mime)) return null;
            // Large images open on demand through the same viewer as a local file link.
            if ((file.chunkedSize ?? file.bytes?.byteLength ?? 0) > MAX_HOME_PREVIEW)
              return { path: source.path };
            return blobUrl(await localImageBlob(file, controller.signal));
          });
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
        .then((value) => {
          if (!controller.signal.aborted) setLoaded({ source, value });
        });
      return () => {
        controller.abort();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }, [source, image, ready, endpoint, executor, sessionId]);
    const name = source.name || commonText('image');
    return (
      <span
        ref={ref}
        className={
          inline ? `${styles.attachmentTile} ${styles.inlineAttachment}` : styles.attachmentTile
        }
        data-image={image}
      >
        {typeof preview === 'string' ? (
          <button
            type="button"
            className={styles.attachmentPreview}
            aria-label={t('previewImageName', { name })}
            onClick={() => setOpened(preview)}
          >
            <img
              src={preview}
              alt={name}
              draggable={false}
              loading={remove ? 'eager' : 'lazy'}
              onError={() => setLoaded({ source, value: null })}
            />
          </button>
        ) : preview && openLocal ? (
          <button
            type="button"
            className={styles.attachmentName}
            title={name}
            aria-label={t('previewImageName', { name })}
            onClick={() => openLocal(preview.path)}
          >
            <WorkIcon name="file" width="16" height="16" />
            <span>{name}</span>
          </button>
        ) : (
          <span className={styles.attachmentName} title={name}>
            <WorkIcon name="file" width="16" height="16" />
            <span>
              {name}
              {image && preview !== undefined && !remove ? t('previewUnavailable') : ''}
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
        {opened && opened === preview && (
          <ImageViewer
            src={opened}
            name={name}
            actions={null}
            onClose={() => setOpened(undefined)}
          />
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
