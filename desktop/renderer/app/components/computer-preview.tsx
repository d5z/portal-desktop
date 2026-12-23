import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatSceneActivity } from '../../../shared/chat/activity';
import type { ComputerPointer, ComputerPreviewFrame, PortalAPI } from '../../../shared/host/portal';
import { t } from '../../locales/portal';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import styles from './computer-preview.module.scss';

function previewDescription({
  appName: app,
  image,
  live,
  paused,
  unavailable,
  reason,
}: ComputerPreviewFrame) {
  if (image) return t(live ? 'liveWindowPreview' : 'stillWindowPreview', { app });
  if (!unavailable) return t(paused ? 'pausedWindowPreview' : 'startingWindowPreview', { app });
  switch (reason) {
    case 'permission':
      return t('windowPreviewPermission', { app });
    case 'window':
      return t('windowPreviewMissing', { app });
    case 'protected':
      return t('windowPreviewProtected', { app });
    case 'locked':
      return t('windowPreviewLocked', { app });
    case 'timeout':
      return t('windowPreviewTimeout', { app });
    case 'transport':
      return t('windowPreviewDisconnected', { app });
    default:
      return t('unavailableWindowPreview', { app });
  }
}

interface Props {
  api: Pick<PortalAPI, 'onComputerPreview' | 'controlComputerPreview'>;
  endpoint: string;
  sceneId: string;
  activity?: ChatSceneActivity;
}

function PreviewPointer({ pointer }: { pointer: ComputerPointer }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 2400);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <span
      className={styles.pointer}
      data-computer-pointer={pointer.kind}
      style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}
    >
      <svg
        viewBox="0 0 24 24"
        style={{ transform: `scale(${pointer.x > 0.85 ? -1 : 1}, ${pointer.y > 0.85 ? -1 : 1})` }}
      >
        <path d="M3 5.7C2.3 3.7 3.7 2.3 5.7 3l14.1 5.2c2 .7 2 3.3.1 4.1l-5 2.1a1 1 0 0 0-.5.5l-2.1 5c-.8 1.9-3.4 1.9-4.1-.1Z" />
      </svg>
    </span>
  );
}

export function ComputerPreview({ api, endpoint, sceneId, activity }: Props) {
  const [frame, setFrame] = useState<ComputerPreviewFrame | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [aspectRatio, setAspectRatio] = useState(0);
  const session = useRef<{ id: string; dismissed: boolean } | null>(null);

  useLayoutEffect(() => {
    const unsubscribe = api.onComputerPreview?.((next) => {
      if (!next) {
        session.current = null;
        setFrame(null);
        return;
      }
      if (next.endpoint !== endpoint || next.sceneId !== sceneId) return;
      if (session.current?.id !== next.id) {
        session.current = { id: next.id, dismissed: false };
        setExpanded(false);
        setAspectRatio(0);
        void api.controlComputerPreview?.(next.id, 'watch');
      }
      if (!session.current.dismissed) setFrame(next);
    });
    return () => {
      unsubscribe?.();
      if (session.current) void api.controlComputerPreview?.(session.current.id, 'end');
      session.current = null;
    };
  }, [api, endpoint, sceneId]);

  // A tool request ends between steps. Scene activity spans those gaps and
  // stays active while a delegated task is running.
  useLayoutEffect(() => {
    if (
      !session.current ||
      (activity &&
        ['thinking', 'working', 'replying', 'waiting', 'reconnecting'].includes(activity))
    )
      return;
    void api.controlComputerPreview?.(session.current.id, 'end');
    session.current.dismissed = true;
    setFrame(null);
  }, [activity, api]);

  if (!frame) return null;
  const dismiss = () => {
    if (session.current) session.current.dismissed = true;
    setFrame(null);
    void api.controlComputerPreview?.(frame.id, 'dismiss');
  };
  const description = previewDescription(frame);
  return (
    <aside
      className={styles.preview}
      data-computer-preview=""
      data-expanded={expanded}
      data-live={frame.live}
      aria-label={description}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (expanded) setExpanded(false);
        else dismiss();
      }}
    >
      {frame.image ? (
        <IconButton
          data-preview-expand=""
          className={styles.picture}
          label={t(expanded ? 'shrinkWindowPreview' : 'expandWindowPreview')}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <img
            key={frame.id}
            src={frame.image}
            alt={description}
            draggable={false}
            onLoad={({ currentTarget }) =>
              setAspectRatio(currentTarget.naturalWidth / currentTarget.naturalHeight)
            }
          />
          {frame.live && frame.pointer && aspectRatio > 0 && (
            <span className={styles.imageBounds} style={{ aspectRatio }} aria-hidden="true">
              <PreviewPointer key={frame.pointer.seq} pointer={frame.pointer} />
            </span>
          )}
          <span className={styles.expand}>
            <Icon
              name={expanded ? 'lucide-minimize-2' : 'lucide-maximize-2'}
              width={15}
              height={15}
            />
          </span>
          <span className={styles.caption} aria-hidden="true">
            {frame.live ? <i /> : <span>{t('windowPreviewStill')}</span>}
            <bdi>{frame.appName}</bdi>
          </span>
        </IconButton>
      ) : (
        <span role="status" className={styles.status}>
          {description}
        </span>
      )}
      {frame.live && frame.image && (
        <IconButton
          key={frame.id}
          data-preview-reveal=""
          className={styles.reveal}
          label={t('revealPreviewApp')}
          onClick={() => void api.controlComputerPreview?.(frame.id, 'reveal')}
        >
          <Icon name="chat-external-link" width={15} height={15} />
        </IconButton>
      )}
      <IconButton
        data-preview-close=""
        className={styles.close}
        label={t('closeWindowPreview')}
        onClick={dismiss}
      >
        <Icon name="chat-close" width={17} height={17} />
      </IconButton>
    </aside>
  );
}
