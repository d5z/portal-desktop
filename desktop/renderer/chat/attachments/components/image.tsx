import { attachmentContentURL } from '../services/view';
import { t } from '../../../shared/locales/attachments';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AttachmentGalleryPreview,
  type AttachmentPreview,
  type AttachmentPreviewImage,
} from '../../../shared/components/attachment-gallery';
import { imagePreviewSize, rememberImageSize } from '../services/image-preview-size';
import { useAttachmentDownloadBridge } from '../../../shared/components/attachment-download';

import { ChatHostContext, ChatOverlayRoot } from '../../../shared/components/chat-host';
type LoadedImage = AttachmentPreviewImage & { blob?: Blob };
const ImageGallery = createContext<{
  register(image: LoadedImage): () => void;
  open(image: LoadedImage, opener: HTMLButtonElement): void;
} | null>(null);

export function AttachmentImageGallery({
  images,
  endpoint,
  children,
}: {
  images: { id: string; name: string; src?: string }[];
  endpoint: string;
  children: ReactNode;
}) {
  const host = useContext(ChatHostContext);
  const overlay = useContext(ChatOverlayRoot);
  const loaded = useRef(new Map<string, LoadedImage>());
  const [preview, setPreview] = useState<AttachmentPreview | null>(null);
  const register = useCallback((image: LoadedImage) => {
    loaded.current.set(image.id, image);
    return () => {
      loaded.current.delete(image.id);
    };
  }, []);
  const open = useCallback(
    (image: LoadedImage, opener: HTMLButtonElement) => {
      // The desktop document can display scoped attachment URLs directly. Only
      // resolve off-grid originals once the user actually opens the gallery.
      if (
        overlay &&
        location.protocol === 'beings:' &&
        images.some((item) => item.id !== image.id && !loaded.current.has(item.id))
      ) {
        setPreview({
          selectedId: image.id,
          items: images.map(({ id, name, src }) =>
            id === image.id
              ? image
              : (loaded.current.get(id) ?? {
                  id,
                  name,
                  src: src || attachmentContentURL(endpoint, id, true),
                }),
          ),
        });
        return;
      }
      const items = images.flatMap(({ id }) => {
        const candidate = id === image.id ? image : loaded.current.get(id);
        return candidate ? [candidate] : [];
      });
      if (image.blob && (host || (parent !== window && location.protocol === 'beings:'))) {
        // The native viewer moves focus out of the chat frame. Return it to this thumbnail on close.
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          opener.focus({ preventScroll: true });
          port1.close();
        };
        const previewMessage = {
          type: 'beings:image-preview',
          revision: new URLSearchParams(location.search).get('revision'),
          id: image.id,
          name: image.name,
          blob: image.blob,
          endpoint,
          gallery:
            items.length > 1 ? items.map(({ id, name, blob }) => ({ id, name, blob })) : undefined,
        };
        if (host) host.notify(previewMessage, [port2]);
        else parent.postMessage(previewMessage, '*', [port2]);
      } else setPreview({ items, selectedId: image.id });
    },
    [endpoint, images, host, overlay],
  );
  const context = useMemo(() => ({ register, open }), [register, open]);

  return (
    <ImageGallery.Provider value={context}>
      {children}
      {preview && (
        <AttachmentGalleryPreview
          {...preview}
          endpoint={endpoint}
          onClose={() => setPreview(null)}
        />
      )}
    </ImageGallery.Provider>
  );
}

export function AttachmentImage({
  src,
  name,
  endpoint,
  id,
  blob,
  onImageLoad,
}: LoadedImage & {
  endpoint: string;
  onImageLoad?: (image: HTMLImageElement) => void;
}) {
  const { register, open } = useContext(ImageGallery)!;
  const overlayRoot = useContext(ChatOverlayRoot);
  const [size, setSize] = useState(() => imagePreviewSize(endpoint, id));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyError, setCopyError] = useState('');
  useAttachmentDownloadBridge(endpoint, id);
  useEffect(() => register({ src, name, id, blob }), [register, src, name, id, blob]);
  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (
        event.type === 'pointerdown' &&
        event.target instanceof Element &&
        event.target.closest('.attachment-image-context-menu')
      )
        return;
      setMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);
  async function copyImage() {
    setCopying(true);
    setCopyError('');
    try {
      const source: Blob =
        blob ||
        (await fetch(src).then(async (response) => {
          if (!response.ok) throw new Error(t('unableToReadImage'));
          return response.blob();
        }));
      const mime = source.type || 'image/png';
      if (!/^image\/(png|jpeg|gif|webp)$/.test(mime))
        throw new Error(t('cannotCopyThisImageFormat'));
      if (window.beings?.copyImage) await window.beings.copyImage(await source.arrayBuffer(), mime);
      else if (window.parent !== window && location.protocol === 'beings:') {
        const data = await source.arrayBuffer(),
          requestId = crypto.randomUUID();
        const revision = new URLSearchParams(location.search).get('revision') || '';
        await new Promise<void>((resolve, reject) => {
          const receive = (event: MessageEvent) => {
            if (
              event.source !== window.parent ||
              event.data?.type !== 'beings:image-copy-result' ||
              event.data.id !== requestId ||
              event.data.revision !== revision
            )
              return;
            cleanup();
            event.data.ok
              ? resolve()
              : reject(
                  new Error(
                    typeof event.data.error === 'string'
                      ? event.data.error
                      : t('unableToCopyImage'),
                  ),
                );
          };
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error(t('copyingImageTimedOut')));
          }, 5000);
          const cleanup = () => {
            clearTimeout(timer);
            window.removeEventListener('message', receive);
          };
          window.addEventListener('message', receive);
          window.parent.postMessage(
            { type: 'beings:image-copy', id: requestId, revision, mime, data },
            '*',
          );
        });
      } else {
        if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
          throw new Error(t('imageCopyingIsUnavailableHere'));
        await navigator.clipboard.write([new ClipboardItem({ [mime]: source })]);
      }
      setMenu(null);
    } catch (error) {
      setCopyError(error instanceof Error ? error.message : t('unableToCopyImage'));
    } finally {
      setCopying(false);
    }
  }
  // The menu is portaled so it is not clipped by the message list.
  return (
    <>
      <button
        type="button"
        className="attachment-image-thumbnail"
        style={
          size &&
          ({
            '--attachment-preview-width': `${size.width}px`,
            '--attachment-preview-height': `${size.height}px`,
          } as CSSProperties)
        }
        aria-label={t('previewName', { name })}
        onClick={(event) => open({ src, name, id, blob }, event.currentTarget)}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setCopyError('');
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        <img
          src={src}
          alt={name}
          draggable={false}
          onLoad={(event) => {
            const image = event.currentTarget;
            rememberImageSize(endpoint, id, image.naturalWidth, image.naturalHeight);
            setSize(imagePreviewSize(endpoint, id));
            onImageLoad?.(image);
          }}
        />
      </button>
      {menu &&
        createPortal(
          <div
            className="attachment-image-context-menu"
            role="menu"
            aria-label={t('imageActions')}
            style={{
              left: Math.max(8, Math.min(menu.x, window.innerWidth - 168)),
              top: Math.max(8, Math.min(menu.y, window.innerHeight - 72)),
            }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              disabled={copying}
              onClick={() => void copyImage()}
            >
              {copying ? t('copyingImage') : t('copyImage')}
            </button>
            {copyError && <p role="alert">{copyError}</p>}
          </div>,
          overlayRoot ?? document.body,
        )}
    </>
  );
}
