import { useContext, useEffect, useState } from 'react';
import type { BeingFile } from '../../../shared/files/being';
import { ImageViewer } from './image-viewer';
import { HomeFilePreview, useDeliveryFile, useDeliveryURL } from './being-file-cover';
import { useNearViewport } from '../hooks/use-near-viewport';
import { readImageDimensions, rememberImageDimensions } from '../lib/image-dimensions';
import { t } from '../locales/common';
import { formatBytes } from '../lib/format-bytes';
import download from '../assets/delivery/download.svg';
import finder from '../assets/delivery/finder.svg';
import styles from './being-files.module.scss';

function Thumbnail({ file }: { file: BeingFile }) {
  const sizeKey = `${file.path}\0${file.sha256 ?? ''}\0${file.size ?? ''}`;
  const [size, setSize] = useState(() => readImageDimensions('delivery', sizeKey));
  const known = readImageDimensions('delivery', sizeKey) ?? size;
  const { ref, ready } = useNearViewport<HTMLCanvasElement>(Boolean(known));
  const { blob, error } = useDeliveryFile(file, ready);
  const [failed, setFailed] = useState(false);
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
          rememberImageDimensions('delivery', sizeKey, width, height);
          setSize({ width, height });
        }
        image.close();
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [blob, ref, sizeKey]);
  return (
    <>
      <canvas
        ref={ref}
        width={known?.width ?? 300}
        height={known?.height ?? 200}
        aria-hidden="true"
      />
      {(error || failed) && <span>{file.name}</span>}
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
  const { blob, error, retry } = useDeliveryFile(current, index !== undefined);
  const url = useDeliveryURL(blob);
  const size = current.size ?? blob?.size;
  const [invalid, setInvalid] = useState('');

  return (
    <div className={styles.photos} data-count={files.length}>
      {files.slice(0, 4).map((file, i) => (
        <button
          key={file.path + i}
          type="button"
          aria-label={t('previewFileName', { name: file.name })}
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
          onError={() => setInvalid(current.path)}
          onLoad={() => setInvalid('')}
          notice={
            error || invalid === current.path ? (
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
            ) : null
          }
          onClose={() => select(undefined)}
          actions={
            <>
              <button
                type="button"
                title={t('downloadOriginalImage')}
                aria-label={t('downloadOriginalImage')}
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
