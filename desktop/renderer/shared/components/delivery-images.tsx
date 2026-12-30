import { useContext, useEffect, useState } from 'react';
import type { BeingFile } from '../../../shared/files/being';
import { ImageViewer } from './image-viewer';
import {
  DeliveryVersionNotice,
  HomeFilePreview,
  useDeliveryFile,
  useDeliveryURL,
} from './being-file-cover';
import { useNearViewport } from '../hooks/use-near-viewport';
import { t } from '../locales/common';
import { formatBytes } from '../lib/format-bytes';
import download from '../assets/delivery/download.svg';
import finder from '../assets/delivery/finder.svg';
import styles from './being-files.module.scss';

function Thumbnail({ file }: { file: BeingFile }) {
  const { ref, ready } = useNearViewport<HTMLCanvasElement>();
  const { blob, changedTo, error } = useDeliveryFile(file, ready);
  const [failed, setFailed] = useState<Blob>();
  useEffect(() => {
    if (!blob) return;
    let current = true;
    void createImageBitmap(blob)
      .then((image) => {
        const canvas = ref.current;
        if (current && canvas) {
          const ratio = Math.min(1, 600 / image.width, 600 / image.height);
          const width = Math.max(1, Math.round(image.width * ratio));
          const height = Math.max(1, Math.round(image.height * ratio));
          canvas.width = width;
          canvas.height = height;
          canvas.getContext('2d')?.drawImage(image, 0, 0, width, height);
        }
        image.close();
      })
      .catch(() => {
        if (current) setFailed(blob);
      });
    return () => {
      current = false;
    };
  }, [blob, ref]);
  return (
    <>
      <canvas ref={ref} key={blob ? 'loaded' : 'empty'} aria-hidden="true" />
      {changedTo ? (
        <span className={styles.imageChanged} title={file.sha256}>
          {t('deliveryChanged')} · {file.sha256?.slice(0, 8)}
        </span>
      ) : (
        (error || (blob && failed === blob)) && <span>{file.name}</span>
      )}
    </>
  );
}

export function DeliveryImages({
  files,
  open,
}: {
  files: BeingFile[];
  open: (path: string, action: 'download' | 'reveal') => void;
}) {
  const browser = useContext(HomeFilePreview)?.browser;
  const [index, select] = useState<number>();
  const current = files[index ?? 0];
  const { blob, changedTo, error, retry } = useDeliveryFile(current, index !== undefined, 'viewer');
  const url = useDeliveryURL(blob);
  const size = blob?.size ?? current.size;
  const [invalid, setInvalid] = useState('');

  return (
    <div className={styles.photos} data-count={files.length}>
      {files.slice(0, 4).map((file, i) => (
        <button
          key={file.path + i}
          type="button"
          title={file.sha256}
          aria-label={t('previewFileName', { name: file.name })}
          aria-description={file.sha256?.slice(0, 8)}
          onClick={() => select(i)}
        >
          <Thumbnail file={file} />
          {i === 3 && files.length > 4 && <b>+{files.length - 4}</b>}
        </button>
      ))}
      {index !== undefined && (
        <ImageViewer
          name={current.name}
          src={url}
          metadata={size === undefined ? undefined : formatBytes(size)}
          onError={() => setInvalid(url ?? '')}
          onLoad={() => setInvalid('')}
          notice={
            error || invalid === url ? (
              <button
                type="button"
                onClick={() => {
                  setInvalid('');
                  retry();
                }}
              >
                {t('deliveryFailed')} · {t('retry')}
              </button>
            ) : !url ? (
              '…'
            ) : (
              <DeliveryVersionNotice
                file={{ deliveredSha256: current.sha256, changedTo, currentOnly: !current.sha256 }}
              />
            )
          }
          onClose={() => select(undefined)}
          actions={
            <>
              <button
                type="button"
                title={t(current.sha256 ? 'downloadCurrent' : 'downloadOriginalImage')}
                aria-label={t(current.sha256 ? 'downloadCurrent' : 'downloadOriginalImage')}
                onClick={() => open(current.path, 'download')}
              >
                <img src={download} alt="" />
              </button>
              {!browser && (
                <button
                  type="button"
                  title={t('deliveryReveal')}
                  aria-label={t('deliveryReveal')}
                  onClick={() => open(current.path, 'reveal')}
                >
                  <img src={finder} alt="" />
                </button>
              )}
            </>
          }
          navigation={
            files.length > 1
              ? {
                  index,
                  total: files.length,
                  previous: () => select(index - 1),
                  next: () => select(index + 1),
                  select,
                  items: files.map((f) => ({ name: f.name, src: f.path })),
                  renderThumbnail: (_, i) => <Thumbnail file={files[i]} />,
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
