import { browserBlocked } from '../../../shared/home/privacy';
import { t as privacy } from '../../locales/privacy';
import { PrivacyError, privacyRequest } from '../services/privacy';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { AnimatePresence } from 'motion/react';
import { DropdownMenuMotion } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { Icon } from '../../shared/icons/icon';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SplitChatToggle } from '../../shared/components/split-chat-toggle';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import type { HomeAPI, HomeAction, HomeState } from '../../../shared/home/api';
function ComputerPresence({ loading = false }: { loading?: boolean }) {
  return (
    <svg
      className="being-computer-presence"
      data-loading={loading || undefined}
      viewBox="0 0 48 48"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="7" y="9" width="34" height="26" rx="7" />
      <path d="M18 41h12m-6-6v6" />
      <path className="being-computer-eyes" d="M19 20v5m10-5v5" strokeWidth="3" />
    </svg>
  );
}
function ComputerLoading({ label }: { label: string }) {
  return (
    <span className="being-computer-preview-placeholder" role="status">
      <ComputerPresence loading />
      <span>{label}</span>
    </span>
  );
}
const initial: HomeState = { authenticated: false, authenticating: false, viewer: 'closed' };
export function BeingComputer({
  name,
  api,
  active,
  context,
  browserHost,
  available = true,
}: {
  name: string;
  api?: HomeAPI;
  active: boolean;
  context: string;
  browserHost?: HTMLElement | null;
  available?: boolean;
}) {
  const { confirm, cancel, dialog } = useConfirmation();
  const [resetting, setResetting] = useState(false);
  const [resetNote, setResetNote] = useState<{ context: string; error?: string }>();
  const [panelOpen, setPanelOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [width, setWidth] = usePanelWidth('cloud-browser', Math.round(innerWidth * 0.58));
  const panel = useRef<HTMLElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState(initial);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<HomeAction>();
  const [confirmation, setConfirmation] = useState<'bind' | 'stop' | 'recreate' | 'logout'>();
  const viewport = useRef<HTMLDivElement>(null);
  const previewViewport = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const autoOpen = useRef(false);
  const blocked = browserBlocked(state.computer);
  const viewing = !blocked && (state.viewer === 'loading' || state.viewer === 'page');
  const showPanel = panelOpen && available && viewing;
  useEffect(
    () =>
      api?.onExpand?.(() => {
        if (active && available && viewing) setPanelOpen(true);
      }),
    [api, active, available, viewing],
  );
  const collapse = () => {
    setPanelOpen(false);
    setMaximized(false);
    requestAnimationFrame(() => openButton.current?.focus());
  };
  useEffect(() => {
    if (showPanel) closeButton.current?.focus();
  }, [showPanel]);
  useEffect(() => {
    if (!viewing) setPreview(null);
  }, [viewing]);
  useEffect(() => {
    if (!state.authenticated || state.binding !== 'matched' || state.computer?.status === 'stopped')
      setPanelOpen(false);
  }, [state.authenticated, state.binding, state.computer?.status]);
  useEffect(() => {
    if (
      !api?.preview ||
      !viewing ||
      (!active && !showPanel) ||
      (showPanel && !menuOpen && !confirmation)
    )
      return;
    let cancelled = false;
    const capture = async () => {
      try {
        const image = await api.preview();
        if (!cancelled && image) setPreview(image);
      } catch {
        /* Opening remains available if preview is temporarily unavailable. */
      }
    };
    void capture();
    return () => {
      cancelled = true;
    };
  }, [api, active, showPanel, viewing, state.viewer, context, menuOpen, confirmation]);
  useEffect(() => {
    if (!active) {
      setMenuOpen(false);
      cancel();
    }
  }, [active, cancel]);
  useEffect(() => {
    cancel();
    setResetNote(undefined);
  }, [cancel, state.contextVersion]);
  useEffect(() => {
    if (!resetNote || resetNote.error) return;
    const timer = setTimeout(() => setResetNote(undefined), 2500);
    return () => clearTimeout(timer);
  }, [resetNote]);
  const resetBrowser = async () => {
    setMenuOpen(false);
    autoOpen.current = false;
    if (
      !api ||
      !state.contextVersion ||
      !(await confirm({
        title: privacy('reset'),
        message: privacy('resetMessage'),
        buttons: [commonText('cancel'), privacy('reset')],
      }))
    )
      return;
    setResetting(true);
    setResetNote(undefined);
    try {
      const result = await privacyRequest(api, state.contextVersion, 'reset_browser');
      if (result.status === 'cleared') setResetNote({ context: state.contextVersion });
    } catch (error) {
      setResetNote({
        context: state.contextVersion,
        error: error instanceof PrivacyError ? error.message : privacy('unknown'),
      });
    } finally {
      await api.refresh().catch(() => {});
      setResetting(false);
    }
  };
  useEffect(() => {
    autoOpen.current = false;
    setPreview(null);
    setPanelOpen(false);
  }, [context, state.contextVersion]);
  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [menuOpen]);
  const run = async (action: HomeAction) => {
    if (!api) return;
    setBusy(action);
    setConfirmation(undefined);
    setMenuOpen(false);
    if (action === 'close' || action === 'logout') setPanelOpen(false);
    try {
      const next = await api.action(action);
      setState(next);
      if (next.error && !next.pending) autoOpen.current = false;
    } catch {
      setState((previous) => ({ ...previous, error: t('couldntCompleteTheActionTryAgain') }));
    } finally {
      setBusy(undefined);
    }
  };
  useEffect(() => {
    if (!api) {
      setLoaded(true);
      return;
    }
    let mounted = true,
      received = false;
    const stop = api.subscribe((value) => {
      received = true;
      if (mounted) {
        setState(value);
        setLoaded(true);
      }
    });
    void api
      .state()
      .then((value) => {
        if (mounted && !received) {
          setState(value);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (mounted) {
          setLoaded(true);
          setState((previous) => ({ ...previous, error: t('homeLoadFailed') }));
        }
      });
    return () => {
      mounted = false;
      stop();
    };
  }, [api]);
  useEffect(() => {
    if (!api || (!active && !viewing)) return;
    let cancelled = false,
      timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const poll = async () => {
      try {
        const next = await api.refresh();
        if (!cancelled) {
          setState(next);
          setLoaded(true);
          failures = next.error ? failures + 1 : 0;
        }
      } catch {
        failures++;
      }
      if (!cancelled)
        timer = setTimeout(
          poll,
          Math.min(
            30_000,
            (state.pending ? 3000 : active || showPanel ? 15_000 : 30_000) *
              2 ** Math.min(failures, 3),
          ),
        );
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, active, context, viewing, showPanel, state.pending]);
  const openBrowser = useEffectEvent(() => run('open'));
  useEffect(() => {
    if (
      !active ||
      !autoOpen.current ||
      busy ||
      state.pending ||
      blocked ||
      !state.browserReady ||
      state.computer?.status !== 'running'
    )
      return;
    autoOpen.current = false;
    void openBrowser();
  }, [active, busy, blocked, state.pending, state.browserReady, state.computer?.status]);
  useLayoutEffect(() => {
    if (!api) return;
    if (!available || !viewing || (!active && !showPanel)) {
      void api.bounds({ x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => {});
      return;
    }
    let last = '',
      frame = 0;
    const layout = () => {
      const el = showPanel ? viewport.current : previewViewport.current;
      if (!el) return;
      const blocked =
        menuOpen ||
        !!confirmation ||
        !!el.closest('[hidden], [data-animating]') ||
        !!document.querySelector('dialog[open], [data-resizing="true"]');
      const b = el.getBoundingClientRect(),
        clip = el.closest('.being-info-content')?.getBoundingClientRect();
      // A scrolled-out region must not intercept another surface's input.
      const visible =
        !blocked &&
        b.width > 0 &&
        b.height > 0 &&
        b.y >= 0 &&
        b.bottom <= innerHeight &&
        b.x >= 0 &&
        b.right <= innerWidth &&
        (!clip ||
          (b.top >= clip.top &&
            b.bottom <= clip.bottom &&
            b.left >= clip.left &&
            b.right <= clip.right));
      const bounds = {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        visible,
        dark:
          document.documentElement.dataset.theme === 'dark' ||
          document.body.dataset.theme === 'dark',
        presentation: showPanel ? ('browser' as const) : ('preview' as const),
      };
      const value = JSON.stringify(bounds);
      if (value !== last) {
        last = value;
        void api.bounds(bounds).catch(() => {
          last = '';
        });
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(layout);
    };
    layout();
    const resize = new ResizeObserver(schedule);
    const target = showPanel ? viewport.current : previewViewport.current;
    if (target) resize.observe(target);
    const observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'hidden', 'data-resizing', 'class', 'data-theme'],
      childList: true,
    });
    window.addEventListener('beings:drawer-motion', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      observer.disconnect();
      window.removeEventListener('beings:drawer-motion', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
    };
  }, [api, active, available, viewing, showPanel, confirmation, menuOpen, maximized, browserHost]);
  // Only unmount or an actual hidden presentation hides the native view. Effect
  // dependency cleanup during maximize must not release the control lease.
  useEffect(
    () => () => {
      void api?.bounds({ x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => {});
    },
    [api],
  );
  const running = state.computer?.status === 'running';
  const pending =
    !!state.pending || ['starting', 'stopping'].includes(state.computer?.status || '');
  const ready =
    state.authenticated && state.binding === 'matched' && state.enabled && state.storageReady;
  let title = t('computerAsleep'),
    detail = '';
  let action: HomeAction | undefined = 'wake',
    label = t('wake');
  if (!api) {
    title = t('cloudComputer');
    detail = t('desktopLoginRequired');
    action = undefined;
  } else if (!loaded) {
    title = commonText('connecting');
    detail = '';
    action = undefined;
  } else if (state.authenticating) {
    title = t('waitingForSignIn');
    detail = t('authorizeInYourDefaultBrowserThen');
    action = 'cancel-login';
    label = t('cancelSignIn');
  } else if (!state.authenticated) {
    title = t('connectCloudComputer');
    detail = t('signInToUseYourCloud');
    action = 'login';
    label = t('signIn');
  } else if (state.needsInitialization) {
    title = t('prepareYourCloudComputer');
    detail = t('setUpYourBeingFirst');
    action = 'initialize';
    label = t('setUpBeing');
  } else if (state.binding === 'no-connection') {
    title = t('connectABeingFirst');
    detail = t('addABeingInConnectionSettings');
    action = undefined;
  } else if (state.binding === 'missing') {
    title = t('linkCurrentBeing');
    detail = t('linkNameToAccountValue', { name, value: state.username || '' });
    action = 'bind';
    label = t('linkBeing');
  } else if (state.binding === 'mismatch') {
    title = t('thisAccountIsLinkedToAnother');
    detail = t('accountSwitchRequired');
    action = 'logout';
    label = t('signOut');
  } else if (state.enabled === undefined) {
    title = commonText('connecting');
    detail = '';
    action = undefined;
  } else if (!state.enabled) {
    title = t('cloudComputerUnavailable');
    detail = t('computerDisabled');
    action = undefined;
  } else if (!state.storageReady) {
    title = t('preparingCloudStorage');
    detail = t('storagePending');
    action = undefined;
  } else if (pending) {
    title =
      state.pending === 'stop'
        ? t('stopping')
        : state.pending === 'recreate'
          ? t('restoring')
          : t('waking');
    detail = state.operation ? '' : t('resumePendingAction');
    action = state.operation
      ? undefined
      : state.pending === 'stop'
        ? 'stop'
        : state.pending === 'recreate'
          ? 'recreate'
          : 'wake';
    label = t('resume');
  } else if (blocked) {
    const scheduled =
      state.computer?.browser_reset_pending || state.computer?.browser_reset_state === 'pending';
    if (running) {
      title = scheduled ? privacy('resetting') : privacy('unavailable');
      action = undefined;
    } else detail = scheduled ? privacy('resetPending') : privacy('unavailable');
  } else if (running && !state.browserReady) {
    title = t('preparingBrowser');
    detail = '';
    action = undefined;
  } else if (running) {
    title = t('browserReady');
    detail = '';
    action = 'open';
    label = t('openBrowser');
  } else if (state.computer?.status === 'error') {
    title = t('computerNeedsRecovery');
    detail = t('rebuildTheRuntimeAndKeepWorkspace');
    action = 'recreate';
    label = t('restoreComputer');
  } else if (state.computer && state.computer.status !== 'stopped') {
    title = t('checkingComputerStatus');
    detail = t('refreshInAMomentAndTry');
    action = undefined;
  }
  if (ready && (state.viewer === 'expired' || state.viewer === 'error') && running) {
    title = state.viewer === 'expired' ? t('viewingSessionExpired') : t('browserDisconnected');
    detail = t('reopenToStartANewSession');
    label = t('reopen');
  }
  const loading = !loaded || !!busy || pending || (!!ready && running && !state.browserReady);
  const activate = (next: HomeAction) => {
    if (['bind', 'stop', 'recreate', 'logout'].includes(next)) {
      autoOpen.current = false;
      setMenuOpen(false);
      setConfirmation(next as typeof confirmation);
      return;
    }
    if (next === 'wake') autoOpen.current = true;
    void run(next);
  };
  const refresh = async () => {
    if (!api || refreshing) return;
    setResetNote(undefined);
    setRefreshing(true);
    try {
      setState(await api.refresh());
    } catch {
      setState((previous) => ({ ...previous, error: t('couldntRefreshTryAgainLater') }));
    } finally {
      setRefreshing(false);
    }
  };
  const controls = api && (
    <div
      className="being-computer-controls"
      ref={menu}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && menuOpen) {
          event.stopPropagation();
          setMenuOpen(false);
          menu.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
        }
      }}
    >
      <button
        type="button"
        className="topbar-icon-button"
        aria-label={t('refreshComputerStatus')}
        title={t('refreshStatus')}
        aria-busy={refreshing}
        disabled={!!busy || refreshing}
        onClick={() => void refresh()}
      >
        <Icon
          name="refresh"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </button>
      {state.authenticated && (
        <button
          type="button"
          className="topbar-icon-button"
          aria-label={t('moreComputerActions')}
          title={t('more')}
          aria-haspopup="true"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((value) => !value)}
        >
          <Icon
            name="more"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </button>
      )}
      <AnimatePresence>
        {menuOpen && (
          <DropdownMenuMotion className="being-computer-menu" aria-label={t('computerActions')}>
            {viewing && (
              <button type="button" disabled={!!busy} onClick={() => void run('open')}>
                {t('reconnectBrowser')}
              </button>
            )}
            {viewing && (
              <button
                type="button"
                onClick={() => {
                  autoOpen.current = false;
                  void run('close');
                }}
              >
                {t('closeBrowser')}
              </button>
            )}
            {api.connectorResources && ready && state.computer && !blocked && !pending && (
              <button
                type="button"
                disabled={!!busy || resetting}
                onClick={() => void resetBrowser()}
              >
                {privacy('reset')}
              </button>
            )}
            {ready && running && !pending && (
              <button type="button" disabled={!!busy} onClick={() => activate('stop')}>
                {t('stopComputer')}
              </button>
            )}
            <button type="button" disabled={!!busy} onClick={() => activate('logout')}>
              {t('signOutAction')}
            </button>
          </DropdownMenuMotion>
        )}
      </AnimatePresence>
    </div>
  );
  const feedback = (
    <>
      {resetNote && resetNote.context === state.contextVersion && (
        <p role={resetNote.error ? 'alert' : 'status'}>{resetNote.error ?? privacy('cleared')}</p>
      )}
      {state.error && (
        <p className="being-computer-error" role="alert">
          {state.error}
        </p>
      )}
      {confirmation && (
        <div
          className="being-computer-confirm"
          role="group"
          aria-label={t('confirmCloudComputerAction')}
        >
          <p>
            {confirmation === 'bind'
              ? t('allowAccountValueToAccessName', { name, value: state.username || '' })
              : confirmation === 'stop'
                ? t('stopComputerConfirm')
                : confirmation === 'recreate'
                  ? t('restoreComputerConfirm')
                  : t('signOutConfirm')}
          </p>
          <div>
            <button
              className="primary"
              type="button"
              disabled={!!busy}
              onClick={() => void run(confirmation)}
            >
              {t('confirm')}
              {confirmation === 'bind'
                ? t('link')
                : confirmation === 'stop'
                  ? t('stop')
                  : confirmation === 'recreate'
                    ? t('restore')
                    : t('exit')}
            </button>
            <button type="button" onClick={() => setConfirmation(undefined)}>
              {commonText('cancel')}
            </button>
          </div>
        </div>
      )}
    </>
  );
  return (
    <>
      {dialog}
      <figure className="being-computer" aria-busy={loading || state.viewer === 'loading'}>
        {viewing ? (
          <div className="being-computer-preview">
            <div
              ref={previewViewport}
              className="being-computer-live-preview"
              aria-label={t('liveComputerView')}
            >
              {preview && <img src={preview} alt="" />}
              {!preview && <ComputerLoading label={commonText('connecting')} />}
            </div>
            <button
              ref={openButton}
              type="button"
              className="being-computer-open"
              aria-label={t('enlargeCloudBrowser')}
              onClick={() => setPanelOpen(true)}
            >
              <Icon
                name="expand"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {t('enlarge')}
            </button>
          </div>
        ) : (
          <div className="being-computer-screen" data-connection={running ? 'running' : 'sleeping'}>
            <ComputerPresence loading={loading} />
            <strong role="status">
              {busy === 'wake' ? t('waking') : busy === 'open' ? commonText('connecting') : title}
            </strong>
            {detail && !busy && <p>{detail}</p>}
            {action && (!busy || action === 'cancel-login') && (
              <button
                className="primary being-computer-primary"
                type="button"
                disabled={!!busy && action !== 'cancel-login'}
                onClick={() => activate(action!)}
              >
                {busy && !state.authenticating ? t('pleaseWait') : label}
              </button>
            )}
          </div>
        )}
        <figcaption className="being-computer-footer">
          <span>{t('screenForBeing', { name })}</span>
          {!showPanel && controls}
        </figcaption>
        {!showPanel && feedback}
      </figure>
      {browserHost &&
        createPortal(
          <WorkspaceDrawer
            ref={panel}
            className="cloud-browser-pane"
            aria-label={t('cloudBrowser')}
            open={showPanel}
            data-maximized={maximized || undefined}
            style={{ width, flexBasis: width }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                if (confirmation) setConfirmation(undefined);
                else if (!menuOpen) collapse();
              }
            }}
          >
            <PanelResizeHandle
              panel={panel}
              label={t('resizeCloudBrowser')}
              width={width}
              onResize={setWidth}
              initial={Math.round(innerWidth * 0.58)}
              min={360}
              max={1800}
              reserve={320}
              disabled={!showPanel || maximized}
            />
            <header className="place-sheet-heading cloud-browser-heading">
              <div className="place-sheet-title-row">
                <div className="place-sheet-title-main">
                  {showPanel && (
                    <SplitChatToggle
                      expanded={!maximized}
                      onToggle={() => setMaximized((value) => !value)}
                    />
                  )}
                  <h2>{t('computerForBeing', { name })}</h2>
                </div>
                <button
                  ref={closeButton}
                  className="icon-button close"
                  type="button"
                  title={t('closePanel')}
                  aria-label={t('closeCloudComputerPanel')}
                  onClick={collapse}
                />
              </div>
            </header>
            <div
              className="being-computer-viewport"
              ref={viewport}
              aria-label={t('cloudBrowserView')}
            >
              {preview ? (
                <img src={preview} alt="" />
              ) : (
                <ComputerLoading label={commonText('connecting')} />
              )}
            </div>
            {showPanel && feedback}
          </WorkspaceDrawer>,
          browserHost,
        )}
    </>
  );
}
