import { t } from '../locales/common';
import styles from './remote-image.module.scss';
import viewerStyles from './image-viewer.module.scss';
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ImageViewer, type ImageViewerNavigation } from './image-viewer';
import {
  type ImageGalleryItem,
  MAX_REMOTE_IMAGE_BYTES,
  REMOTE_IMAGE_MIME,
  inlineImageBlob,
  remoteImageName,
  remoteImageSource,
} from '../../../shared/files/images';
import { registerRemoteImageBridge } from '../services/remote-image-bridge';
import {
  imageDimensionStyle,
  readImageDimensions,
  rememberImageDimensions,
} from '../lib/image-dimensions';
import { Icon } from '../icons/icon';
import { ErrorIndicator } from './error-indicator';

const GalleryContext = createContext<((src: string) => void) | null>(null);
const shellPreview = () => location.protocol === 'beings:' && parent !== window;
export function RemoteImageGroup({
  items,
  children,
}: {
  items: ImageGalleryItem[];
  children: ReactNode;
}) {
  const id = useId(),
    [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    if (!shellPreview()) return;
    const release = items.map((item) => registerRemoteImageBridge(item.src));
    parent.postMessage(
      {
        type: 'beings:remote-image-gallery-update',
        gallery: { id, items },
        revision: new URLSearchParams(location.search).get('revision'),
      },
      '*',
    );
    return () => release.forEach((stop) => stop());
  }, [id, items]);
  useEffect(
    () => () => {
      if (shellPreview())
        parent.postMessage(
          {
            type: 'beings:remote-image-gallery-update',
            gallery: { id, items: [] },
            revision: new URLSearchParams(location.search).get('revision'),
          },
          '*',
        );
    },
    [id],
  );
  const open = useCallback(
    (src: string) => {
      const item = items.find((item) => item.src === src);
      if (!item) return;
      if (shellPreview())
        parent.postMessage(
          {
            type: 'beings:remote-image-preview',
            ...item,
            gallery: { id, items },
            revision: new URLSearchParams(location.search).get('revision'),
          },
          '*',
        );
      else setSelected(src);
    },
    [id, items],
  );
  return (
    <GalleryContext.Provider value={open}>
      {children}
      {selected && items.length > 0 && (
        <RemoteImageGalleryPreview
          items={items}
          initialSrc={selected}
          onClose={() => setSelected(null)}
        />
      )}
    </GalleryContext.Provider>
  );
}

function RemoteGalleryThumbnail({
  src,
  load,
}: {
  src: string;
  load(src: string, signal: AbortSignal): Promise<Blob>;
}) {
  const thumbnail = useRef<HTMLImageElement>(null);
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const node = thumbnail.current!;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void load(src, controller.signal)
        .then((blob) => {
          if (controller.signal.aborted) return;
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        })
        .catch(() => {});
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src, load]);
  return <img ref={thumbnail} src={url} alt="" draggable={false} />;
}

export function RemoteImageGalleryPreview({
  items,
  initialSrc,
  onClose,
  load,
}: {
  items: ImageGalleryItem[];
  initialSrc: string;
  onClose(): void;
  load?(src: string, signal: AbortSignal): Promise<Blob>;
}) {
  const [selected, setSelected] = useState(initialSrc);
  const index = Math.max(
      0,
      items.findIndex((item) => item.src === selected),
    ),
    item = items[index];
  const src = item?.src;
  const loadCurrent = useCallback((signal: AbortSignal) => load!(src, signal), [load, src]);
  if (!item) return null;
  return (
    <RemoteImagePreview
      src={item.src}
      name={item.name}
      onClose={onClose}
      load={load ? loadCurrent : undefined}
      navigation={{
        index,
        total: items.length,
        items,
        renderThumbnail: load
          ? (item) => <RemoteGalleryThumbnail src={item.src} load={load} />
          : undefined,
        select: (next) => setSelected(items[next].src),
        previous: () => setSelected(items[Math.max(0, index - 1)].src),
        next: () => setSelected(items[Math.min(items.length - 1, index + 1)].src),
      }}
    />
  );
}

export function RemoteImage({
  src,
  name,
  title,
  blob,
  onLoad,
  onError,
  showUnavailable,
}: {
  src: string;
  name: string;
  title?: string;
  blob?: Blob;
  onLoad?(): void;
  onError?(): void;
  showUnavailable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const sizeKey = /^(blob|data):/i.test(src) ? undefined : src;
  const [size, setSize] = useState(() =>
    sizeKey ? readImageDimensions('remote', sizeKey) : undefined,
  );
  const openGroup = useContext(GalleryContext);
  const label = name || t('image');
  const knownSize = (sizeKey ? readImageDimensions('remote', sizeKey) : undefined) ?? size;
  useEffect(
    () => (shellPreview() && /^https:/.test(src) ? registerRemoteImageBridge(src) : undefined),
    [src],
  );
  const loadLocal = useCallback(async () => blob!, [blob]);
  function show() {
    if (openGroup) {
      openGroup(src);
      return;
    }
    if (location.protocol === 'beings:' && parent !== window) {
      const local = blob || inlineImageBlob(src);
      parent.postMessage(
        {
          type: local ? 'beings:inline-image-preview' : 'beings:remote-image-preview',
          src,
          blob: local,
          name: label,
          revision: new URLSearchParams(location.search).get('revision'),
        },
        '*',
      );
    } else setOpen(true);
  }
  const failed = showUnavailable && failedSrc === src;
  return (
    <>
      {failed ? (
        <span className={styles.unavailable} data-slot="image-unavailable">
          <ErrorIndicator
            description={t('unableToLoadImageLabel', { label })}
            retry={{
              label: t('reloadLabel', { label }),
              run: () => {
                setFailedSrc(undefined);
                setAttempt((value) => value + 1);
              },
            }}
          />
        </span>
      ) : (
        <button
          type="button"
          className={styles.thumbnail}
          data-slot="image-thumbnail"
          aria-label={t('previewLabel', { label })}
          title={title || t('clickToEnlarge')}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            show();
          }}
        >
          <img
            key={attempt}
            src={src}
            alt={name}
            data-sized={knownSize ? '' : undefined}
            style={imageDimensionStyle(knownSize)}
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={(event) => {
              if (sizeKey) {
                const image = event.currentTarget;
                rememberImageDimensions('remote', sizeKey, image.naturalWidth, image.naturalHeight);
                setSize(readImageDimensions('remote', sizeKey));
              }
              onLoad?.();
            }}
            onError={() => {
              if (showUnavailable) setFailedSrc(src);
              onError?.();
            }}
          />
        </button>
      )}
      {open && (
        <RemoteImagePreview
          src={src}
          name={label}
          load={blob ? loadLocal : undefined}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function RemoteImagePreview({
  src,
  name,
  onClose,
  load,
  navigation,
}: {
  src: string;
  name: string;
  onClose(): void;
  load?(signal: AbortSignal): Promise<Blob>;
  navigation?: ImageViewerNavigation;
}) {
  const pending = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [image, setImage] = useState<{ url: string; src: string; blob: Blob } | null>(null);
  const loadedImage = image?.src === src ? image : null;
  const source = failed ? undefined : load ? loadedImage?.url : src;
  useLayoutEffect(() => {
    setLoading(true);
    setFailed(false);
    setError('');
    setSaving(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [src]);
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    let url = '';
    setLoading(true);
    setFailed(false);
    setImage(null);
    setError('');
    void load(controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImage({ url, src, blob });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setFailed(true);
        }
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [src, load, attempt]);
  async function download() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setError('');
    try {
      let blob = loadedImage?.blob;
      if (!blob) {
        const source =
          window.beings && /^https:/.test(src)
            ? 'beings://chat' + remoteImageSource(src, true)
            : src;
        const response = await fetch(source, { signal: controller.signal, credentials: 'omit' });
        if (!response.ok) throw new Error(t('imageDownloadFailedTryAgain'));
        blob = await response.blob();
      }
      if (!REMOTE_IMAGE_MIME.test(blob.type) || blob.size > MAX_REMOTE_IMAGE_BYTES)
        throw new Error(t('unsupportedImageFormatOrSize'));
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = remoteImageName(name, blob.type);
      document.body.append(link);
      link.click();
      link.remove();
      // The native download needs time to acquire the object URL, including after the preview closes.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      if (!controller.signal.aborted) setError(t('downloadFailedHint'));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setSaving(false);
      }
    }
  }
  return (
    <ImageViewer
      src={source}
      name={name}
      onClose={onClose}
      navigation={navigation}
      onLoad={() => {
        setLoading(false);
        setFailed(false);
      }}
      onError={() => {
        setLoading(false);
        setFailed(true);
      }}
      actions={
        <>
          {error ? (
            <ErrorIndicator
              description={error}
              retry={{ label: t('downloadAgain'), run: () => void download() }}
            />
          ) : (
            <button
              type="button"
              aria-label={t('downloadOriginalImage')}
              title={t('downloadOriginalImage')}
              aria-busy={saving}
              disabled={saving || loading || failed}
              onClick={() => void download()}
            >
              <Icon
                className={saving ? viewerStyles.spinner : undefined}
                name={saving ? 'chat-busy' : 'download'}
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </button>
          )}
        </>
      }
      notice={
        loading ? (
          <span role="status" aria-label={t('loadingOriginalImage')}>
            <Icon className={viewerStyles.spinner} name="chat-busy" width="20" height="20" />
          </span>
        ) : failed ? (
          <ErrorIndicator
            description={t('unableToLoadImage')}
            retry={{
              label: t('retry'),
              run: () => {
                setFailed(false);
                setLoading(true);
                setAttempt((value) => value + 1);
              },
            }}
          />
        ) : undefined
      }
    />
  );
}
