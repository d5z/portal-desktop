import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SplitChatToggle } from '../desktop/renderer/shared/components/split-chat-toggle';
import { framePoint, keyModifiers } from '../desktop/renderer/home/input';
import type { BrowserState, BrowserInput } from '../desktop/shared/home/viewer';
import RFB from '@novnc/novnc/lib/rfb.js';
import type { HomeComputer } from '../desktop/shared/home/api';
import { t } from '../desktop/renderer/locales/home';
import { Icon } from '../desktop/renderer/shared/icons/icon';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { ComputerPresence } from '../desktop/renderer/home/components/computer-presence';
import { t as webText } from './locales';
import styles from './computer-preview.module.scss';

export default function ComputerPreview({
  portal,
  user,
  computer,
  open,
  disabled,
}: {
  portal: string;
  user: string;
  computer: HomeComputer;
  open: () => void;
  disabled: boolean;
}) {
  const { id, generation, being_profile_id: profile } = computer;
  const screen = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<'loading' | 'live' | 'retrying' | 'failed'>('loading');
  const [revision, setRevision] = useState(0);
  const live = phase === 'live';
  const failed = phase === 'failed';
  const panel = useRef<HTMLElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const channel = useRef<WebSocket | null>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const [layout, setLayout] = useState<'preview' | 'split' | 'wide'>('preview');
  const expanded = layout !== 'preview';
  useLayoutEffect(() => {
    if (expanded) closeButton.current?.focus({ preventScroll: true });
  }, [expanded]);
  const [control, setControl] = useState<BrowserState>();
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState(false);
  const command = useCallback(
    (action: 'claim' | 'release' | 'renew' | 'input', input?: BrowserInput) => {
      const socket = channel.current;
      if (socket?.readyState !== WebSocket.OPEN) return;
      if (action === 'claim' || action === 'release') setWaiting(true);
      socket.send(JSON.stringify({ action, input }));
    },
    [],
  );
  const giveBack = useCallback(() => {
    command('release');
    setControl(undefined);
    setProblem(false);
  }, [command]);
  function point(event: React.MouseEvent) {
    const el = screen.current?.querySelector('canvas,img');
    if (!el || !control) return;
    return framePoint(
      event.clientX,
      event.clientY,
      el.getBoundingClientRect(),
      control,
      el instanceof HTMLImageElement
        ? { width: el.naturalWidth, height: el.naturalHeight }
        : (el as HTMLCanvasElement),
    );
  }
  const wheel = useRef<{ timer: number; delta: number } | null>(null);
  const active = !!control;
  useEffect(() => {
    if (!active) return;
    keyboard.current?.focus({ preventScroll: true });
    return () => {
      if (wheel.current) clearTimeout(wheel.current.timer);
      wheel.current = null;
    };
  }, [active]);
  const native = control?.view_mode === 'native';
  const collapse = useCallback(() => {
    if (!panel.current?.hasAttribute('data-computer-expanded')) return;
    giveBack();
    setLayout('preview');
    requestAnimationFrame(() => expandButton.current?.focus({ preventScroll: true }));
  }, [giveBack]);
  useEffect(() => {
    const target = screen.current!;
    const url = new URL('api/v1/me/computer/preview', portal);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let release: (() => void) | undefined;
    let retry: number | undefined;
    let hideTimer: number | undefined;
    let attempts = 0;
    setPhase('loading');
    function connect() {
      if (document.hidden) return;
      const socket = new WebSocket(url);
      channel.current = socket;
      let renew: number | undefined;
      socket.addEventListener(
        'message',
        (event) => {
          if (typeof event.data !== 'string' || event.data === 'rfb') return;
          event.stopImmediatePropagation();
          if (!current) return;
          const next = JSON.parse(event.data);
          if (next.action === 'input' && next.active) return;
          clearInterval(renew);
          setWaiting(false);
          setProblem(!!next.error);
          if (
            !next.active ||
            document.hidden ||
            !panel.current?.hasAttribute('data-computer-expanded')
          ) {
            setControl(undefined);
            if (next.active) command('release');
            return;
          }
          setControl(next);
          renew = window.setInterval(() => command('renew'), 25000);
        },
        true,
      );
      let viewer: RFB | undefined;
      let current = true;
      let frame: string | undefined;
      const timer = window.setTimeout(() => socket.close(), 35000);
      const painted = () => {
        if (!current) return;
        clearTimeout(timer);
        attempts = 0;
        setPhase('live');
      };
      release = () => {
        current = false;
        release = undefined;
        channel.current = null;
        clearInterval(renew);
        setWaiting(false);
        setControl(undefined);
        setProblem(false);
        clearTimeout(timer);
        if (socket.readyState !== WebSocket.CLOSED) viewer?.disconnect();
        socket.close();
        if (frame) URL.revokeObjectURL(frame);
        target.replaceChildren();
      };
      socket.onopen = () => socket.send(JSON.stringify({ user, id, generation, profile }));
      socket.onmessage = ({ data }) => {
        if (!current) return;
        if (data === 'rfb') {
          try {
            viewer = new RFB(target, socket, { shared: true });
            viewer.viewOnly = true;
            viewer.focusOnClick = false;
            viewer.scaleViewport = true;
            viewer.resizeSession = false;
            viewer.background = 'transparent';
            viewer.addEventListener('connect', () => {
              const canvas = target.querySelector('canvas');
              if (canvas) canvas.tabIndex = -1;
              painted();
            });
            viewer.addEventListener('disconnect', () => {
              viewer = undefined;
              socket.close();
            });
          } catch {
            socket.close();
          }
        } else if (data instanceof Blob) {
          const img = new Image();
          if (frame) URL.revokeObjectURL(frame);
          frame = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
          img.alt = '';
          img.onload = () => {
            if (!current || frame !== img.src) return;
            target.replaceChildren(img);
            painted();
          };
          img.onerror = () => {
            if (current && frame === img.src) socket.close();
          };
          img.src = frame;
        } else socket.close();
      };
      socket.addEventListener('close', () => {
        if (!current) return;
        release?.();
        collapse();
        if (attempts++ < 2) {
          setPhase('retrying');
          retry = window.setTimeout(connect, attempts * 3000);
        } else setPhase('failed');
      });
    }
    function visibilityChanged() {
      clearTimeout(hideTimer);
      clearTimeout(retry);
      if (document.hidden) {
        if (panel.current?.hasAttribute('data-computer-expanded')) giveBack();
        // Avoid a fresh ticket and RFB handshake on brief tab switches.
        hideTimer = window.setTimeout(() => {
          release?.();
          collapse();
          setPhase('loading');
        }, 15000);
      } else if (!release) {
        attempts = 0;
        setPhase('loading');
        connect();
      }
    }
    connect();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      document.removeEventListener('visibilitychange', visibilityChanged);
      clearTimeout(hideTimer);
      clearTimeout(retry);
      release?.();
    };
  }, [portal, user, id, generation, profile, revision, command, giveBack, collapse]);
  return (
    <section
      ref={panel}
      data-computer-expanded={expanded ? layout : undefined}
      className={styles.preview}
      data-live={live}
      data-control={!!control}
      aria-label={expanded ? t('computerForBeing', { name: 'Being' }) : t('liveComputerView')}
      onKeyDown={(event) => {
        if (expanded && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          collapse();
        }
      }}
    >
      <header className={styles.heading}>
        <SplitChatToggle
          expanded={layout === 'split'}
          onToggle={() => setLayout(layout === 'wide' ? 'split' : 'wide')}
        />
        <h2>{t('computerForBeing', { name: 'Being' })}</h2>
        <button
          type="button"
          ref={closeButton}
          aria-label={t('closeCloudComputerPanel')}
          title={t('closePanel')}
          onClick={collapse}
        >
          <Icon name="chat-close" />
        </button>
      </header>
      <div
        className={styles.viewport}
        ref={screen}
        onClickCapture={(event) => {
          const pos = point(event);
          if (!pos) return;
          command('input', { action: native ? 'native_click' : 'click', ...pos });
          keyboard.current?.focus({ preventScroll: true });
        }}
        onContextMenuCapture={(event) => {
          event.preventDefault();
          const pos = point(event);
          if (native && pos) command('input', { action: 'native_click', ...pos, button: 3 });
        }}
        onWheelCapture={(event) => {
          const pos = point(event);
          if (!pos) return;
          const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 720 : 1;
          const delta = Math.max(
            -1800,
            Math.min(1800, Math.round(event.deltaY * step) + (wheel.current?.delta ?? 0)),
          );
          if (wheel.current) {
            wheel.current.delta = delta;
            return;
          }
          wheel.current = {
            delta,
            timer: window.setTimeout(() => {
              const delta_y = wheel.current?.delta;
              wheel.current = null;
              if (delta_y)
                command('input', { action: native ? 'native_scroll' : 'scroll', ...pos, delta_y });
            }, 80),
          };
        }}
      />
      {!live && (
        <div className={styles.message}>
          <ComputerPresence loading={!failed} />
          <strong role="status">
            {failed
              ? webText('previewFailed')
              : t(phase === 'retrying' ? 'reconnecting' : 'preparingDisplay')}
          </strong>
          {failed && (
            <button
              type="button"
              className="being-computer-primary"
              onClick={() => setRevision((n) => n + 1)}
            >
              {common('retry')}
            </button>
          )}
        </div>
      )}
      {live && (
        <>
          <button
            type="button"
            className={styles.expand}
            aria-label={t('enlargeCloudBrowser')}
            ref={expandButton}
            onClick={() => setLayout('split')}
          >
            <Icon name="expand" fill="none" stroke="currentColor" strokeWidth="1.6" />
            {t('enlarge')}
          </button>
          <div className={styles.bar}>
            <span role="status">
              {problem ? t('controlUnconfirmed') : control ? t('youreInControl') : t('viewOnly')}
            </span>
            <button
              type="button"
              disabled={waiting}
              onClick={() => (control ? giveBack() : command('claim'))}
            >
              {control ? t('returnToBeing') : t('takeControl')}
            </button>
          </div>
          {control && (
            <textarea
              ref={keyboard}
              className={styles.keyboard}
              aria-label={t('cloudComputerKeyboardInput')}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onKeyDown={(event) => {
                if (
                  event.nativeEvent.isComposing ||
                  event.key === 'Escape' ||
                  ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)
                )
                  return;
                if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)
                  return;
                event.preventDefault();
                event.stopPropagation();
                command('input', {
                  action: native ? 'native_key' : 'key',
                  key: event.key,
                  modifiers: keyModifiers(event.nativeEvent, native),
                });
              }}
              onChange={(event) => {
                if ((event.nativeEvent as InputEvent).isComposing) return;
                const text = event.target.value;
                if (text && text.length <= 4000)
                  command('input', { action: native ? 'native_type' : 'type', text });
                event.target.value = '';
              }}
            />
          )}
        </>
      )}
      {failed && (
        <button className={styles.open} type="button" disabled={disabled} onClick={open}>
          {webText('openComputer')}
        </button>
      )}
    </section>
  );
}
