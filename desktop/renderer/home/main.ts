import { t } from '../locales/home';
import { t as commonText } from '../shared/locales/common';
import { localeRuntime, localeTag } from '../../shared/i18n';
import './home-viewer.scss';
import RFB from '@novnc/novnc/lib/rfb.js';
import type { BrowserState, BrowserInput, ViewerEvent } from '../../shared/home/viewer';
import { framePoint, keyModifiers } from './input';
import { dialoguePaletteForKey } from '../../shared/theme';
import { applyDesktopTheme } from '../shared/desktop-theme';
const api = window.homeViewer!;
const screen = document.querySelector<HTMLDivElement>('#screen')!;
const viewport = document.querySelector<HTMLDivElement>('#viewport')!;
const frame = document.querySelector<HTMLImageElement>('#frame')!;
const loader = document.querySelector<HTMLDivElement>('#loading')!;
const loadingText = document.querySelector<HTMLSpanElement>('#loading-text')!;
const status = document.querySelector<HTMLSpanElement>('#status')!;
const control = document.querySelector<HTMLButtonElement>('#control')!;
const keyboard = document.querySelector<HTMLTextAreaElement>('#keyboard')!;
const notice = document.querySelector<HTMLDivElement>('#notice')!;
const expandButton = document.getElementById('expand')!;
const expandLabel = document.createTextNode('');
expandButton.append(expandLabel);
function translateViewer() {
  document.documentElement.lang = localeTag;
  document.title = t('cloudComputerDisplay');
  viewport.setAttribute('aria-label', t('liveCloudComputerView'));
  frame.alt = t('liveCloudComputerView');
  loadingText.textContent = loadingLabel();
  expandButton.setAttribute('aria-label', t('enlargeCloudBrowser'));
  expandLabel.textContent = t('enlarge');
  keyboard.setAttribute('aria-label', t('cloudComputerKeyboardInput'));
}
let state: BrowserState | undefined;
let preview = true,
  visible = false,
  live = false,
  composing = false,
  busy = false,
  stopped = false;
let rfb: RFB | undefined, channel: Channel | undefined;
let reconnect: ReturnType<typeof setTimeout> | undefined,
  pollTimer: ReturnType<typeof setTimeout> | undefined;
let retry = 0,
  epoch = 0,
  lastRenew = 0,
  frameURL: string | undefined;
let mode: 'stream' | 'snapshot' | 'unavailable' | undefined;
let inputEpoch = 0;
let releasing = false,
  releaseUnconfirmed = false;
let fitFrame = 0;
// Reparenting a native view can coalesce resize notifications. Reapply noVNC's
// public fit API after layout settles, including presentation and zoom changes.
function fitViewport() {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => {
    if (rfb) rfb.scaleViewport = true;
  });
}
const viewportResize = new ResizeObserver(fitViewport);
viewportResize.observe(viewport);
window.addEventListener('resize', fitViewport);
class Channel {
  id = -1;
  readyState = 0;
  protocol = '';
  binaryType = 'arraybuffer';
  onopen = (_event: Event) => {};
  onclose = (_event: CloseEvent) => {};
  onerror = (_event: Event) => {};
  onmessage = (_event: MessageEvent) => {};
  private pending: Extract<ViewerEvent, { type: 'stream' }>[] = [];
  constructor() {
    void api
      .request('connect')
      .then((id) => {
        if (this.readyState === 3) return;
        this.id = id;
        for (const event of this.pending) this.receive(event);
        this.pending = [];
      })
      .catch(() => this.finish());
  }
  receive(event: Extract<ViewerEvent, { type: 'stream' }>) {
    if (this.id === -1) {
      this.pending.push(event);
      return;
    }
    if (event.id !== this.id || this.readyState === 3) return;
    if (event.kind === 'open') {
      this.readyState = 1;
      this.onopen(new Event('open'));
    }
    if (event.kind === 'close') this.finish();
    if (event.kind === 'data' && event.data) {
      try {
        this.onmessage(new MessageEvent('message', { data: new Uint8Array(event.data).buffer }));
      } finally {
        api.ack(this.id, event.sequence!);
      }
    }
  }
  send(data: Uint8Array) {
    if (this.readyState === 1) api.send(this.id, new Uint8Array(data));
  }
  close() {
    if (this.readyState === 3) return;
    void api.request('disconnect').catch(() => {});
    this.finish();
  }
  private finish() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose(new CloseEvent('close', { code: 1006 }));
  }
}
function clearInput() {
  inputEpoch++;
  composing = false;
  keyboard.value = '';
  keyboard.blur();
}
function render() {
  const unknown = releaseUnconfirmed && !state;
  const controlling = !releasing && !!state?.can_control && !preview && visible && live;
  const ownsControl = !!state?.owns_control;
  document.body.classList.toggle('controlling', controlling);
  control.textContent = unknown || ownsControl ? t('returnToBeing') : t('takeControl');
  control.disabled =
    busy || unknown || (!ownsControl && (!state?.ready || !live || !!state.controlled_elsewhere));
  status.textContent = releasing
    ? t('returningControl')
    : unknown
      ? t('controlPending')
      : ownsControl
        ? controlling
          ? t('youreInControl')
          : live
            ? t('youreStillInControlPaused')
            : t('youreStillInControl')
        : state?.controlled_elsewhere
          ? t('anotherWindowHasControl')
          : t('viewOnly');
  keyboard.disabled = !controlling;
}
let loadingLabel = () => commonText('connecting');
translateViewer();
const stopTranslations = localeRuntime.subscribe(translateViewer);
window.addEventListener('pagehide', stopTranslations, { once: true });
render();
function loading(label: () => string) {
  loadingLabel = label;
  live = false;
  clearInput();
  loader.hidden = false;
  loadingText.textContent = label();
  render();
}
function painted() {
  live = true;
  retry = 0;
  loader.hidden = true;
  if (!releaseUnconfirmed) notice.hidden = true;
  void api.request('painted');
  render();
}
function showError(message = t('controlUnconfirmed')) {
  notice.textContent = message;
  notice.hidden = false;
  clearInput();
}
function background() {
  return getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
}
function stopStream() {
  epoch++;
  clearTimeout(reconnect);
  reconnect = undefined;
  const previous = rfb;
  rfb = undefined;
  previous?.disconnect();
  channel?.close();
  channel = undefined;
  screen.replaceChildren();
  frame.hidden = true;
  frame.removeAttribute('src');
  if (frameURL) URL.revokeObjectURL(frameURL);
  frameURL = undefined;
  live = false;
  clearInput();
}
function startStream() {
  if (stopped || rfb || reconnect || mode !== 'stream') return;
  loading(retry ? () => t('reconnecting') : () => commonText('connecting'));
  const current = epoch;
  channel = new Channel();
  const viewer = new RFB(screen, channel, { shared: true });
  rfb = viewer;
  viewer.viewOnly = true;
  viewer.focusOnClick = false;
  viewer.scaleViewport = true;
  viewer.resizeSession = false;
  viewer.showDotCursor = false;
  viewer.background = background();
  viewer.addEventListener('connect', () => {
    if (current !== epoch || rfb !== viewer) return;
    const canvas = screen.querySelector('canvas');
    if (canvas) {
      canvas.tabIndex = -1;
      canvas.setAttribute('aria-hidden', 'true');
    }
    fitViewport();
    painted();
  });
  viewer.addEventListener('disconnect', () => {
    if (current !== epoch || rfb !== viewer) return;
    rfb = undefined;
    screen.replaceChildren();
    loading(() => t('reconnecting'));
    reconnect = setTimeout(
      () => {
        reconnect = undefined;
        void poll();
      },
      Math.min(15_000, 1000 * 2 ** Math.min(retry++, 4)),
    );
  });
}
async function snapshot(current: number) {
  if (stopped || current !== epoch || mode !== 'snapshot') return;
  try {
    const data = await api.request('frame');
    if (current !== epoch) return;
    const next = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: 'image/jpeg' }));
    const image = new Image();
    image.src = next;
    try {
      await image.decode();
    } catch (error) {
      URL.revokeObjectURL(next);
      throw error;
    }
    if (current !== epoch) {
      URL.revokeObjectURL(next);
      return;
    }
    frame.src = next;
    frame.hidden = false;
    if (frameURL) URL.revokeObjectURL(frameURL);
    frameURL = next;
    painted();
  } catch {
    if (current === epoch) loading(() => t('reconnecting'));
  }
  if (current === epoch)
    reconnect = setTimeout(
      () => {
        reconnect = undefined;
        void snapshot(current);
      },
      live ? 500 : 3000,
    );
}
function accept(next: BrowserState) {
  if (releaseUnconfirmed && !next.owns_control) {
    releaseUnconfirmed = false;
    notice.hidden = true;
  } else if (releaseUnconfirmed && !state) {
    showError(t('returnUnconfirmedTryAgainOrWait'));
  }
  state = next;
  if (!next.can_control) clearInput();
  const nextMode = !next.ready
    ? 'unavailable'
    : next.live_view === undefined
      ? 'snapshot'
      : next.live_view.available && next.live_view.protocol === 'rfb'
        ? 'stream'
        : 'unavailable';
  if (nextMode !== mode) {
    stopStream();
    mode = nextMode;
    if (mode === 'snapshot') void snapshot(epoch);
  }
  if (mode === 'stream') startStream();
  if (mode === 'unavailable') loading(() => t('preparingDisplay'));
  render();
}
let pollVersion = 0;
let polling = false;
function schedulePoll() {
  if (!stopped) pollTimer = setTimeout(() => void poll(), visible ? 2000 : 10_000);
}
async function poll() {
  if (stopped || polling || releasing) return;
  const version = pollVersion;
  polling = true;
  clearTimeout(pollTimer);
  try {
    const next = await api.request('state');
    if (version !== pollVersion) return;
    accept(next);
    if (!preview && visible && live && state?.can_control && Date.now() - lastRenew > 25_000) {
      const renewed = await api.request('control', 'renew');
      if (version !== pollVersion) return;
      accept(renewed);
      lastRenew = Date.now();
    }
  } catch {
    if (version !== pollVersion) return;
    if (releaseUnconfirmed) {
      state = undefined;
      notice.hidden = true;
    }
    stopStream();
    mode = undefined;
    loading(() => t('reconnecting'));
  } finally {
    if (version === pollVersion) {
      polling = false;
      schedulePoll();
    }
  }
}
control.addEventListener('click', async () => {
  if (busy) return;
  const action = state?.owns_control ? 'release' : 'claim';
  busy = true;
  releasing = action === 'release';
  if (releasing) {
    // A state request started before release cannot confirm its outcome.
    pollVersion++;
    polling = false;
    clearTimeout(pollTimer);
    clearInput();
    releaseUnconfirmed = false;
    notice.hidden = true;
  }
  render();
  try {
    accept(await api.request('control', action));
    if (releasing) schedulePoll();
    lastRenew = Date.now();
    releaseUnconfirmed = false;
    notice.hidden = true;
  } catch {
    releaseUnconfirmed = action === 'release';
    if (releaseUnconfirmed) {
      releasing = false;
      state = undefined;
      render();
    } else showError();
    await poll();
  } finally {
    busy = false;
    releasing = false;
    render();
  }
});
document.querySelector('#expand')!.addEventListener('click', () => void api.request('expand'));
api.subscribe((event) => {
  if (event.type === 'stream') {
    channel?.receive(event);
    return;
  }
  localeRuntime.adoptHost(event.locale);
  const changed = preview !== event.preview || visible !== event.visible;
  preview = event.preview;
  visible = event.visible;
  document.body.classList.toggle('preview', preview);
  const variant = event.dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = variant;
  applyDesktopTheme(dialoguePaletteForKey(event.dialoguePreset, variant) ?? event.palette);
  if (rfb) rfb.background = background();
  fitViewport();
  if (changed) {
    clearInput();
    if (state) state.can_control = false;
    void poll();
  }
  render();
});
function input(value: BrowserInput) {
  if (releasing || !visible || preview || !live || !state?.can_control) return;
  const version = inputEpoch;
  void api
    .request('input', value)
    .then((next) => {
      if (version === inputEpoch) accept(next);
    })
    .catch(() => {
      showError();
      void poll();
    });
}
function point(event: MouseEvent) {
  const surface = mode === 'stream' ? screen.querySelector('canvas') : frame;
  if (!surface || !state) return null;
  const bounds = surface.getBoundingClientRect();
  return framePoint(event.clientX, event.clientY, bounds, state, {
    width: surface instanceof HTMLImageElement ? surface.naturalWidth : surface.width,
    height: surface instanceof HTMLImageElement ? surface.naturalHeight : surface.height,
  });
}
viewport.addEventListener('click', (event) => {
  if (!state?.can_control || preview) return;
  const p = point(event);
  if (!p) return;
  input({ action: state.view_mode === 'native' ? 'native_click' : 'click', ...p });
  keyboard.focus({ preventScroll: true });
});
viewport.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (!state?.can_control || state.view_mode !== 'native') return;
  const p = point(event);
  if (p) input({ action: 'native_click', button: 3, ...p });
  keyboard.focus({ preventScroll: true });
});
let scrollTimer: ReturnType<typeof setTimeout> | undefined,
  delta = 0,
  scrollPoint: { x: number; y: number } | null;
viewport.addEventListener(
  'wheel',
  (event) => {
    if (!state?.can_control || preview || !live) return;
    event.preventDefault();
    scrollPoint = point(event);
    if (!scrollPoint) return;
    delta = Math.max(
      -1800,
      Math.min(
        1800,
        delta +
          event.deltaY *
            (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1),
      ),
    );
    if (!scrollTimer) {
      const version = inputEpoch;
      scrollTimer = setTimeout(() => {
        scrollTimer = undefined;
        if (version === inputEpoch && scrollPoint)
          input({
            action: state?.view_mode === 'native' ? 'native_scroll' : 'scroll',
            ...scrollPoint,
            delta_y: Math.round(delta),
          });
        delta = 0;
      }, 80);
    }
  },
  { passive: false },
);
function sendText(value: string) {
  if (value.length > 4000) {
    notice.textContent = t('pasteLimit');
    notice.hidden = false;
    return;
  }
  if (value) input({ action: state?.view_mode === 'native' ? 'native_type' : 'type', text: value });
}
function text() {
  const value = keyboard.value;
  keyboard.value = '';
  sendText(value);
}
keyboard.addEventListener('compositionstart', () => {
  composing = true;
});
keyboard.addEventListener('compositionend', () => {
  composing = false;
  text();
});
keyboard.addEventListener('input', (event) => {
  if (!composing && !(event as InputEvent).isComposing) text();
});
keyboard.addEventListener('keydown', (event) => {
  if (event.isComposing || ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
  if (
    (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') ||
      (event.shiftKey && event.key === 'Insert')) &&
    !event.altKey
  )
    return;
  if (event.key.length > 1 || event.ctrlKey || event.metaKey || event.altKey) {
    event.preventDefault();
    event.stopPropagation();
    input({
      action: state?.view_mode === 'native' ? 'native_key' : 'key',
      key: event.key,
      modifiers: keyModifiers(event, state?.view_mode === 'native'),
    });
  }
});
keyboard.addEventListener('paste', (event) => {
  event.preventDefault();
  const value = event.clipboardData?.getData('text/plain');
  if (value) sendText(value);
});
window.addEventListener('pagehide', () => {
  viewportResize.disconnect();
  cancelAnimationFrame(fitFrame);
  stopped = true;
  clearTimeout(pollTimer);
  clearTimeout(scrollTimer);
  stopStream();
});
void api.request('ready').then(() => poll());
