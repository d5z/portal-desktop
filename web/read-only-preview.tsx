import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc/lib/rfb.js';
import type { HomeComputer } from '../desktop/shared/home/api';
import { portalRequest, portalResponse, type Portal } from './portal';
import { t } from './locales';
import { t as homeText } from '../desktop/renderer/locales/home';
import { SplitChatToggle } from '../desktop/renderer/shared/components/split-chat-toggle';
import { Icon } from '../desktop/renderer/shared/icons/icon';
import styles from './computer-preview.module.scss';

type View = {
  computer_id: string;
  generation: number;
  base_url: string;
  stream_url: string;
  expires_at: string;
};

export default function ReadOnlyPreview({
  portal,
  user,
  computer,
  disabled,
  error,
  open,
}: {
  portal: Portal;
  user: string;
  computer: HomeComputer;
  disabled: boolean;
  error: string;
  open: () => void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const [phase, set] = useState<'loading' | 'live' | 'ended'>('loading');
  const [layout, setLayout] = useState<'preview' | 'split' | 'wide'>('preview');
  const expanded = layout !== 'preview';
  const expandButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (expanded) closeButton.current?.focus({ preventScroll: true });
    else if (restoreFocus.current) expandButton.current?.focus({ preventScroll: true });
    restoreFocus.current = expanded;
  }, [expanded]);
  function collapse() {
    setLayout('preview');
  }

  const { id, generation } = computer;
  useEffect(() => {
    const target = screen.current;
    if (!target) return;
    const controller = new AbortController();
    const { signal } = controller;
    const path = '/desktop/' + id + '/browser/preview/';
    const base = new URL(path.slice(1), portal.api);
    let viewer: RFB | undefined;
    let renewal: number | undefined;
    let expiration: number | undefined;
    let poll: number | undefined;
    let imageURL = '';
    let issued = false;
    function stop() {
      if (signal.aborted) return;
      controller.abort();
      clearTimeout(poll);
      clearTimeout(renewal);
      clearTimeout(expiration);
      viewer?.disconnect();
      target?.replaceChildren();
      if (imageURL) URL.revokeObjectURL(imageURL);
      if (issued)
        void portalRequest(portal, path + 'revoke', AbortSignal.timeout(5000), user, {}).catch(
          () => undefined,
        );
    }
    function end() {
      if (!signal.aborted) set('ended');
      stop();
    }
    async function grant(renew: boolean) {
      const view: View = await portalRequest(
        portal,
        renew ? path + 'renew' : '/v1/me/computer/live-view-session',
        signal,
        user,
        {},
      );
      signal.throwIfAborted();
      const ttl = Date.parse(view.expires_at) - Date.now();
      if (
        view.computer_id !== id ||
        view.generation !== generation ||
        view.base_url !== base.pathname ||
        view.stream_url !== base.pathname + 'stream' ||
        !(ttl > 10000)
      )
        throw Error();
      issued = true;
      clearTimeout(expiration);
      expiration = window.setTimeout(end, ttl);
      renewal = window.setTimeout(() => void grant(true).catch(end), ttl * 0.75);
    }
    async function snapshot() {
      const response = await portalResponse(portal, path + 'frame', signal, user);
      if (response?.headers.get('content-type') !== 'image/jpeg') throw Error();
      const blob = await response.blob();
      signal.throwIfAborted();
      const img = new Image();
      img.alt = homeText('liveComputerView');
      if (imageURL) URL.revokeObjectURL(imageURL);
      imageURL = URL.createObjectURL(blob);
      img.src = imageURL;
      target?.replaceChildren(img);
      set('live');
      poll = window.setTimeout(() => void snapshot().catch(end), 1000);
    }
    async function start() {
      await grant(false);
      const state = await portalRequest(portal, path + 'state', signal, user);
      signal.throwIfAborted();
      if (state.can_control !== false) throw Error();
      if (state.live_view?.protocol !== 'rfb' || !state.live_view.available) return snapshot();
      const url = new URL('stream', base);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const options = { shared: true, wsProtocols: ['binary'] };
      viewer = new RFB(target!, url.href, options);
      viewer.viewOnly = true;
      viewer.focusOnClick = false;
      viewer.scaleViewport = true;
      viewer.resizeSession = false;
      viewer.addEventListener('connect', () => {
        if (!signal.aborted) set('live');
      });
      viewer.addEventListener('disconnect', end);
      viewer.addEventListener('securityfailure', end);
    }
    void start().catch(end);
    window.addEventListener('pagehide', end);
    return () => {
      window.removeEventListener('pagehide', end);
      stop();
    };
  }, [portal, user, id, generation]);
  return (
    <section
      className={styles.preview}
      data-live={phase === 'live'}
      data-readonly-preview=""
      data-computer-expanded={expanded ? layout : undefined}
      aria-label={homeText('liveComputerView')}
      onKeyDown={(event) => {
        if (expanded && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          collapse();
        }
      }}
    >
      {expanded && (
        <header className={styles.heading}>
          <SplitChatToggle
            expanded={layout === 'split'}
            onToggle={() => setLayout(layout === 'wide' ? 'split' : 'wide')}
          />
          <h2>{homeText('computerForBeing', { name: 'Being' })}</h2>
          <div className={styles.bar}>
            <span>{homeText('readOnly')}</span>
            <button type="button" disabled={disabled} onClick={open} title={t('controlWindow')}>
              {t('takeOverComputer')}
              <Icon name="arrow-up-right-16" />
            </button>
          </div>
          <button
            className="icon-button close"
            type="button"
            ref={closeButton}
            aria-label={t('collapsePreview')}
            title={t('collapsePreview')}
            onClick={collapse}
          />
        </header>
      )}
      <div ref={screen} className={styles.viewport} />
      {phase !== 'live' && (
        <span role="status">
          {phase === 'ended' ? t('previewStopped') : homeText('preparingDisplay')}
        </span>
      )}
      {expanded && error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}
      {!expanded && (
        <button
          type="button"
          ref={expandButton}
          className={styles.enlarge}
          aria-label={homeText('enlargeCloudBrowser')}
          onClick={() => setLayout('split')}
        >
          <span className={styles.expandHint} aria-hidden="true">
            <Icon name="expand" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <span>{homeText('enlarge')}</span>
          </span>
        </button>
      )}
    </section>
  );
}
