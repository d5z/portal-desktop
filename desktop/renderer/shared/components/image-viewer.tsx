import previousIcon from '../assets/delivery/previous.svg';
import nextIcon from '../assets/delivery/next.svg';
import closeIcon from '../assets/delivery/close.svg';
import { t } from '../locales/common';
import clsx from 'clsx';
import styles from './image-viewer.module.scss';
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons/icon';

export const ImageMessageTime = createContext('');
/** Shared top-layer viewer for generated images and uploaded attachments. */
export type ImageViewerNavigation = {
  index: number;
  total: number;
  previous(): void;
  next(): void;
  items: readonly { src: string; name: string }[];
  renderThumbnail?(item: { src: string; name: string }, index: number): ReactNode;
  select(index: number): void;
};
export function ImageViewer({
  src,
  name,
  onClose,
  actions,
  notice,
  metadata,
  onLoad,
  onError,
  navigation,
  ownerDocument = document,
}: {
  src?: string;
  name: string;
  onClose(): void;
  actions: ReactNode;
  notice?: ReactNode;
  metadata?: string;
  onLoad?(): void;
  onError?(): void;
  navigation?: ImageViewerNavigation;
  ownerDocument?: Document;
}) {
  const messageTime = useContext(ImageMessageTime);
  const desktop =
    ownerDocument.documentElement.dataset.chatHost === 'desktop' ||
    !!ownerDocument.getElementById('chat-frame');
  const dialog = useRef<HTMLDialogElement>(null),
    stage = useRef<HTMLDivElement>(null),
    image = useRef<HTMLImageElement>(null);
  const thumbnails = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null),
    [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const anchor = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const moved = useRef(false);
  const pressOnImage = useRef(false);
  const fit =
    natural.width && viewport.width
      ? Math.min(1, viewport.width / natural.width, viewport.height / natural.height)
      : 1;
  const scale = zoom ?? fit,
    minimum = Math.min(0.1, fit),
    ready = natural.width > 0;
  const canPan =
    natural.width * scale > viewport.width + 1 || natural.height * scale > viewport.height + 1;
  useLayoutEffect(() => {
    const viewer = dialog.current!;
    viewer.showModal();
    // Start on the preview so the first Tab enters the toolbar.
    viewer.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    setNatural({ width: 0, height: 0 });
    reset();
  }, [src]);
  useLayoutEffect(() => {
    const tray = thumbnails.current,
      selected = tray?.querySelector('[aria-current=true]');
    if (!tray || !selected) return;
    const bounds = tray.getBoundingClientRect(),
      button = selected.getBoundingClientRect();
    if (button.left < bounds.left + 3) tray.scrollLeft += button.left - bounds.left - 3;
    else if (button.right > bounds.right - 3) tray.scrollLeft += button.right - bounds.right + 3;
  }, [navigation?.index, navigation?.total, viewport.width]);
  useLayoutEffect(() => {
    const node = stage.current!;
    const resize = () => setViewport({ width: node.clientWidth, height: node.clientHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  function changeScale(next: number, point?: { x: number; y: number }) {
    if (!ready || !stage.current || !image.current) return;
    const target = Math.max(minimum, Math.min(8, next));
    if (target === scale) return;
    const bounds = stage.current.getBoundingClientRect(),
      picture = image.current.getBoundingClientRect();
    const clientX = point?.x ?? bounds.left + bounds.width / 2,
      clientY = point?.y ?? bounds.top + bounds.height / 2;
    anchor.current = {
      x: (clientX - picture.left) / scale,
      y: (clientY - picture.top) / scale,
      clientX,
      clientY,
    };
    setZoom(target);
  }
  function reset() {
    anchor.current = null;
    setZoom(null);
    stage.current?.scrollTo(0, 0);
  }
  useLayoutEffect(() => {
    const point = anchor.current,
      node = stage.current,
      picture = image.current;
    if (!point || !node || !picture) return;
    const bounds = picture.getBoundingClientRect();
    node.scrollLeft += bounds.left + point.x * scale - point.clientX;
    node.scrollTop += bounds.top + point.y * scale - point.clientY;
    anchor.current = null;
  }, [scale]);
  const wheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    changeScale(scale * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.003), {
      x: event.clientX,
      y: event.clientY,
    });
  });
  useEffect(() => {
    const node = stage.current!;
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      data-gallery={desktop || undefined}
      closedby="any"
      className={styles.viewer}
      aria-label={t('imagePreviewName', { name })}
      onClose={onClose}
      onKeyDown={(event) => {
        // Portals still bubble through React parents, including expanded intelligent UI.
        event.stopPropagation();
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey
        )
          return;
        if (navigation && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault();
          if (event.key === 'ArrowLeft' && navigation.index > 0) navigation.previous();
          if (event.key === 'ArrowRight' && navigation.index < navigation.total - 1)
            navigation.next();
        }
        if (event.key === ' ' && !(event.target as Element).closest('button,input')) {
          event.preventDefault();
          if (!event.repeat) {
            if (zoom === null) changeScale(fit * 2);
            else reset();
          }
        }
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          changeScale(scale * 1.25);
        }
        if (event.key === '-') {
          event.preventDefault();
          changeScale(scale / 1.25);
        }
        if (event.key === '0') {
          event.preventDefault();
          reset();
        }
      }}
    >
      {desktop && (
        <>
          <div className={styles.info}>
            <strong>{name}</strong>
            <small>
              {[ready && `${natural.width} × ${natural.height}`, metadata, messageTime]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </div>
          {navigation && navigation.total > 1 && (
            <>
              <span className={styles.counter}>
                {navigation.index + 1} / {navigation.total}
              </span>
              <button
                type="button"
                className={styles.previous}
                aria-label={t('galleryPrev')}
                disabled={navigation.index === 0}
                onClick={navigation.previous}
              >
                <img src={previousIcon} alt="" />
              </button>
              <button
                type="button"
                className={styles.next}
                aria-label={t('galleryNext')}
                disabled={navigation.index === navigation.total - 1}
                onClick={navigation.next}
              >
                <img src={nextIcon} alt="" />
              </button>
            </>
          )}
          <div className={styles.hint}>{t('galleryKeys')}</div>
        </>
      )}
      <div className={styles.toolbar}>
        <div className={styles.actions}>{actions}</div>
        <button
          type="button"
          aria-label={t('closeImagePreview')}
          title={t('closeEsc')}
          onClick={() => dialog.current?.close()}
        >
          {desktop ? (
            <img src={closeIcon} alt="" />
          ) : (
            <Icon name="chat-close" width="20" height="20" strokeWidth="1.5" />
          )}
        </button>
      </div>
      <div
        ref={stage}
        className={clsx(styles.stage, canPan && styles.canPan, dragging && styles.isDragging)}
        data-zoomed={zoom !== null || undefined}
        onPointerDown={(event) => {
          moved.current = false;
          pressOnImage.current = event.target === image.current;
          if (!pressOnImage.current || !canPan || event.button !== 0) return;
          const node = event.currentTarget;
          drag.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            left: node.scrollLeft,
            top: node.scrollTop,
          };
          node.setPointerCapture(event.pointerId);
          setDragging(true);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const origin = drag.current;
          if (!origin || origin.id !== event.pointerId) return;
          if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 4)
            moved.current = true;
          event.currentTarget.scrollLeft = origin.left - event.clientX + origin.x;
          event.currentTarget.scrollTop = origin.top - event.clientY + origin.y;
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
          drag.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDragging(false);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          setDragging(false);
        }}
        onClick={() => {
          if (!moved.current && !pressOnImage.current) dialog.current?.close();
        }}
        onDoubleClick={(event) => {
          if (!pressOnImage.current || moved.current) return;
          if (zoom !== null) reset();
          else changeScale(scale * 2, { x: event.clientX, y: event.clientY });
        }}
      >
        <div
          className={styles.canvas}
          data-ready={ready || undefined}
          style={{
            width: ready ? Math.max(viewport.width, natural.width * scale) : '100%',
            height: ready ? Math.max(viewport.height, natural.height * scale) : '100%',
          }}
        >
          {src && (
            <img
              ref={image}
              src={src}
              alt={name}
              draggable={false}
              style={
                ready
                  ? { width: natural.width * scale, height: natural.height * scale }
                  : { visibility: 'hidden' }
              }
              onLoad={(event) => {
                setNatural({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                });
                onLoad?.();
              }}
              onError={() => {
                setNatural({ width: 0, height: 0 });
                onError?.();
              }}
            />
          )}
        </div>
      </div>
      {notice && <div className={styles.notice}>{notice}</div>}
      <div className={styles.footer}>
        {navigation && navigation.total > 1 && (
          <div
            ref={thumbnails}
            className={styles.thumbnails}
            role="group"
            aria-label={t('imagesInThisBatch')}
          >
            {navigation.items.map((item, index) => (
              <button
                type="button"
                key={`${index}:${item.src}`}
                aria-label={t('viewName', { name: item.name })}
                aria-current={index === navigation.index ? 'true' : undefined}
                onClick={() => navigation.select(index)}
              >
                {navigation.renderThumbnail ? (
                  navigation.renderThumbnail(item, index)
                ) : (
                  <img
                    src={item.src}
                    alt=""
                    loading="lazy"
                    draggable={false}
                    referrerPolicy="no-referrer"
                  />
                )}
              </button>
            ))}
          </div>
        )}
        <div className={styles.controls} role="group" aria-label={t('imageZoom')}>
          <button
            type="button"
            disabled={!ready || scale <= minimum}
            aria-label={t('zoomOut')}
            title={t('zoomOutShortcut')}
            onClick={() => changeScale(scale / 1.25)}
          >
            −
          </button>
          <button
            type="button"
            disabled={!ready || scale >= 8}
            aria-label={t('zoomIn')}
            title={t('zoomInShortcut')}
            onClick={() => changeScale(scale * 1.25)}
          >
            +
          </button>
          <button
            type="button"
            disabled={!ready}
            aria-label={t('fitToWindow')}
            title={t('fitShortcut')}
            onClick={reset}
          >
            <Icon
              name="expand"
              width="17"
              height="17"
              stroke="currentColor"
              fill="none"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </button>
        </div>
      </div>
    </dialog>,
    ownerDocument.body,
  );
}
