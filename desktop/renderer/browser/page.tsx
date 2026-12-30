import { t } from '../locales/preview';
import { WorkspaceDrawer } from '../shared/components/workspace-drawer';
import { Icon } from '../shared/icons/icon';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BrowserAction, BrowserState, BrowserBounds } from '../../shared/host/window';
import type { AppModel } from '../app/models/app';
import { PanelResizeHandle, usePanelWidth } from '../shared/components/panel-resize';
export function Browser({ model: app }: { model: AppModel }) {
  const [state, setState] = useState<BrowserState>({
    open: false,
    title: t('browser'),
    address: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
  });
  const [address, setAddress] = useState('');
  const panel = useRef<HTMLElement>(null),
    viewport = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null),
    dragging = useRef(false);
  const [width, setWidth] = usePanelWidth('browser', 640);
  const lastBounds = useRef<BrowserBounds | null>(null);
  const sendBounds = useCallback(() => {
    if (!viewport.current || !app.api) return;
    const rect =
      state.open &&
      !dragging.current &&
      !panel.current?.dataset.animating &&
      !panel.current?.hidden &&
      app.startup === 'ready' &&
      !document.querySelector('dialog[open]')
        ? viewport.current.getBoundingClientRect()
        : null;
    const visible = !!rect && rect.width > 0 && rect.height > 0;
    const { x, y, width, height } = visible ? rect : { x: 0, y: 0, width: 0, height: 0 };
    const bounds = { x, y, width, height, visible };
    const previous = lastBounds.current;
    if (
      previous &&
      previous.x === x &&
      previous.y === y &&
      previous.width === width &&
      previous.height === height &&
      previous.visible === visible
    )
      return;
    lastBounds.current = bounds;
    void app.api.browserBounds(bounds).catch((error) => {
      if (lastBounds.current === bounds) lastBounds.current = null;
      app.toast(error);
    });
  }, [app, state.open]);
  const setDragging = useCallback(
    (active: boolean) => {
      dragging.current = active;
      sendBounds();
    },
    [sendBounds],
  );
  useEffect(() => {
    if (!app.api) return;
    let active = true,
      received = false,
      wasOpen = false;
    const render = (next: BrowserState) => {
      if (!active) return;
      if (wasOpen && !next.open && app.beingInfoOpen) app.refreshBeingModel();
      wasOpen = next.open;
      setState(next);
      if (document.activeElement !== input.current) setAddress(next.address);
    };
    const stop = app.api.onBrowser((next) => {
      received = true;
      render(next);
    });
    void app.api
      .browserState()
      .then((next) => {
        if (!received) render(next);
      })
      .catch(app.toast);
    return () => {
      active = false;
      stop();
    };
  }, [app]);
  useLayoutEffect(sendBounds, [sendBounds, state.open, width, app.startup]);
  useEffect(() => {
    if (!state.open) return;
    let scheduled = 0;
    const layout = () => {
      if (!scheduled)
        scheduled = requestAnimationFrame(() => {
          scheduled = 0;
          sendBounds();
        });
    };
    const resize = new ResizeObserver(layout);
    if (viewport.current) resize.observe(viewport.current);
    const mutation = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            record.target instanceof HTMLDialogElement ||
            [...record.addedNodes, ...record.removedNodes].some(
              (node) =>
                node instanceof Element && (node.matches('dialog') || node.querySelector('dialog')),
            ),
        )
      )
        layout();
    });
    // Dynamic Kit dialogs must also hide the native WebContentsView.
    mutation.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    window.addEventListener('resize', layout);
    window.addEventListener('beings:drawer-motion', layout);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener('resize', layout);
      window.removeEventListener('beings:drawer-motion', layout);
      cancelAnimationFrame(scheduled);
    };
  }, [sendBounds, state.open]);
  const act = (action: BrowserAction) => void app.run(() => app.api.browserAction(action));
  return (
    <WorkspaceDrawer
      data-chat-preview=""
      id="browser-panel"
      ref={panel}
      aria-label={t('builtInBrowser')}
      open={state.open}
      onReplace={() => void app.run(() => app.api.browserAction('close'))}
      style={{ width }}
    >
      <PanelResizeHandle
        panel={panel}
        label={t('resizeBrowser')}
        width={width}
        onResize={setWidth}
        initial={640}
        min={280}
        max={1200}
        reserve={280}
        disabled={!state.open}
        onDraggingChange={setDragging}
      />
      <div className="browser-heading">
        <strong id="browser-title">{state.title}</strong>
        <button
          id="browser-external"
          title={t('openInDefaultBrowser')}
          aria-label={t('openInDefaultBrowser')}
          disabled={!state.address}
          onClick={() => act('external')}
        >
          <Icon
            name="arrow-up-right-16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </button>
        <button id="browser-close" aria-label={t('closeBrowser')} onClick={() => act('close')}>
          <Icon
            name="close"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          />
        </button>
      </div>
      <form
        id="browser-address-form"
        onSubmit={(event) => {
          event.preventDefault();
          input.current?.blur();
          if (address === state.address) act('reload');
          else void app.run(() => app.api.openBrowser(address));
        }}
      >
        <button
          type="button"
          id="browser-back"
          aria-label={t('back')}
          disabled={!state.canGoBack}
          onClick={() => act('back')}
        >
          <Icon
            name="chevron-left-20"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        </button>
        <button
          type="button"
          id="browser-forward"
          aria-label={t('forward')}
          disabled={!state.canGoForward}
          onClick={() => act('forward')}
        >
          <Icon
            name="chevron-right-20"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        </button>
        <button
          type="button"
          id="browser-reload"
          aria-label={state.loading ? t('stopLoading') : t('reloadPage')}
          onClick={() => act(state.loading ? 'stop' : 'reload')}
        >
          <Icon
            name={state.loading ? 'close' : 'refresh'}
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          />
        </button>
        <input
          id="browser-address"
          ref={input}
          aria-label={t('webAddress')}
          placeholder={t('enterUrl')}
          autoComplete="off"
          spellCheck={false}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
        <button type="submit">{t('go')}</button>
      </form>
      <div id="browser-viewport" ref={viewport}>
        <p id="browser-message" role="status">
          {state.download ? (
            <>
              {state.title}
              {state.download.status === 'completed' && (
                <>
                  <br />
                  <bdi>{state.download.path}</bdi>
                </>
              )}
            </>
          ) : (
            state.error ||
            (state.loading ? t('loadingPage') : state.address ? '' : t('browserHint'))
          )}
        </p>
      </div>
    </WorkspaceDrawer>
  );
}
