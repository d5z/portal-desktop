import { t } from '../../locales/chat';
import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  size,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { ChatOverlayRoot } from '../../shared/components/chat-host';

export function ComposerQueueContent({
  text,
  summary,
  notice,
  names,
  image,
  position,
  dragging,
  progress,
  status,
}: {
  text: string;
  summary: string;
  notice?: string;
  names: string[];
  image?: { src?: string; blob?: Blob };
  position: number;
  dragging: boolean;
  progress?: string;
  status: ReactNode;
}) {
  const overlayRoot = useContext(ChatOverlayRoot) ?? undefined;
  const [open, setOpen] = useState(false);
  const [objectUrl, setObjectUrl] = useState('');
  const blob = image?.blob;
  useEffect(() => {
    const url = blob ? URL.createObjectURL(blob) : '';
    setObjectUrl(url);
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [blob]);
  useEffect(() => {
    if (dragging) setOpen(false);
  }, [dragging]);
  const { context, refs, floatingStyles } = useFloating({
    open: open && !dragging,
    onOpenChange(next) {
      if (next && dragging) return;
      setOpen(next);
    },
    placement: 'top-start',
    strategy: overlayRoot ? 'absolute' : 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableHeight, elements }) {
          elements.floating.style.setProperty(
            '--queue-preview-available-height',
            `${availableHeight}px`,
          );
        },
      }),
    ],
  });
  const click = useClick(context);
  const dismiss = useDismiss(context);
  const role = useRole(context, { role: 'dialog' });
  const { getReferenceProps, getFloatingProps } = useInteractions([click, dismiss, role]);
  const src = blob ? objectUrl : image?.src;
  return (
    <div className="composer-queue-copy">
      {status}
      <button
        type="button"
        className="composer-queue-preview-trigger"
        ref={refs.setReference}
        {...getReferenceProps({
          'aria-label': t('queuedPreview', {
            position,
            value: summary.replace(/\s+/g, ' ').slice(0, 80),
          }),
        })}
      >
        {src && (
          <img
            className="composer-queue-thumbnail"
            src={src}
            alt={t('imageAttachment')}
            draggable={false}
          />
        )}
        <span className="composer-queue-content">{text || summary}</span>
        {progress && <span className="composer-queue-status">{progress}</span>}
      </button>
      {open && !dragging && (
        <FloatingPortal root={overlayRoot}>
          <FloatingFocusManager context={context} modal={false} initialFocus={-1}>
            <div
              ref={refs.setFloating}
              style={floatingStyles}
              className="composer-queue-preview"
              {...getFloatingProps({
                'aria-label': t('queuedMessagePreview'),
                tabIndex: 0,
              })}
            >
              {notice && <div>{notice}</div>}
              {(text || !names.length) && <div>{text || summary}</div>}
              {!!names.length && (
                <ul aria-label={t('queuedAttachments')}>
                  {names.map((name, index) => (
                    <li key={index}>{name}</li>
                  ))}
                </ul>
              )}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </div>
  );
}
