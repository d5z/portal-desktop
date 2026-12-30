import { ENVIRONMENT, HEART_MODELS_ENABLED } from '../../../shared/environment';
import { chatNetworkFailure, chatResponseFailure } from '../../../shared/chat/network';
import { messageMarker } from '../attachments/services/messages';
import {
  GuideDelivery,
  type AttachmentContext,
  fitsInlineGuide,
  attachmentContextHeading,
} from '../../../shared/chat/guide';
import type { createStreamScheduler } from './scheduler';
import type { StreamTurn } from './stream-turn';
import { messageScene } from '../models/scenes';
import type { MessageScene } from '../../shared/models/chat-activity';
import { t } from '../../locales/chat-runtime';
import type { ChatState, RuntimeOptions } from '../models/chat';
import { HOME_CHAT_PATH } from '../../../shared/home/api';

export function createChatTransport(
  state: ChatState,
  options: RuntimeOptions,
  lifetime: AbortSignal,
  turn?: Pick<StreamTurn, 'reader' | 'streamId'>,
) {
  const params = state.params;
  const homeSession = state.desktop ? params.get('home_session') : null;
  const portalFetch = options.connection?.portalFetch;
  const homeChat = homeSession !== null || !!portalFetch;
  const responseFailure = (response: Response) =>
    chatResponseFailure(response, state.desktop && !homeChat);
  const API_URL = state.desktop
    ? 'beings://chat'
    : options.connection?.api || params.get('api') || location.origin;
  const LOOM_TOKEN = state.desktop ? '' : (options.connection?.token ?? params.get('token') ?? '');
  const RELAY_SECRET = state.desktop
    ? ''
    : options.connection?.relaySecret ||
      params.get('relay_secret') ||
      params.get('secret') ||
      LOOM_TOKEN;
  function apiUrl(path: string) {
    return `${API_URL}${homeSession !== null ? HOME_CHAT_PATH : ''}${path}${LOOM_TOKEN ? (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(LOOM_TOKEN) : ''}`;
  }
  // A 202 has its own request id but keeps the previous reader.
  const readerSends = new WeakMap<AbortSignal, string>();
  let chatRequestRevision = 0,
    chatRequestsInFlight = 0;
  function traceNetwork(event: string, details: Record<string, unknown>) {
    // Metadata only: never log URLs with credentials, message bodies or tool arguments.
    console.info(
      '[chat-network]',
      JSON.stringify({
        event,
        at: new Date().toISOString(),
        sceneId: state.currentScene.sceneId || null,
        ...details,
      }),
    );
  }
  // The desktop proxy merges trusted Portal metadata before deduplicating.
  const guides = !state.desktop || homeChat ? new GuideDelivery() : undefined;
  const fetch = async (input: string, init: RequestInit = {}) => {
    lifetime.throwIfAborted();
    const signal = init.signal ? AbortSignal.any([init.signal, lifetime]) : lifetime;
    const headers = new Headers(init.headers);
    const requestScene = headers.get('X-Portal-Scene-Id') || state.currentScene.sceneId;
    const url = new URL(input, location.href);
    const path = url.pathname;
    const chatSend = path.endsWith('/api/chat/stream') && init.method === 'POST';
    const payload =
      chatSend && (guides || options.beforeSend) ? JSON.parse(init.body as string) : undefined;
    const report =
      payload && !homeChat
        ? await options.beforeSend?.(payload.message ?? payload.content[0]?.text ?? '')
        : undefined;
    // Web has no Portal scene.context reader. Use the existing attachment envelope
    // for long excerpts and file-only sends, keeping the local draft untouched.
    if (!state.desktop && payload?.scene_meta?.client_ref) {
      const meta = payload.scene_meta;
      const guide: string = meta.guide ?? '';
      const start = guide.indexOf(attachmentContextHeading + '\n');
      const caption =
        payload.message ?? (payload.content?.[0]?.type === 'text' ? payload.content[0].text : '');
      if (start >= 0 && (!caption || !fitsInlineGuide(guide))) {
        const text = [caption, guide.slice(start), messageMarker(meta.client_ref)]
          .filter(Boolean)
          .join('\n\n');
        if (payload.content) {
          if (payload.content[0]?.type === 'text') payload.content[0].text = text;
          else payload.content.unshift({ type: 'text', text });
        } else payload.message = text;
        meta.guide = guide.slice(0, start).trimEnd();
        init = { ...init, body: JSON.stringify(payload) };
      }
    }
    const pending = chatSend ? guides?.prepare(payload.scene_meta.guide ?? '') : undefined;
    if (pending && pending.guide !== payload.scene_meta.guide) {
      payload.scene_meta.guide = pending.guide;
      init = { ...init, body: JSON.stringify(payload) };
    }
    // Keep sends and model settings bound to this frame's Being during a connection change.
    if (homeSession !== null) {
      headers.set('X-Home-Session', homeSession);
      init = { ...init, headers };
    } else if (state.desktop && params.get('history_scope')) {
      headers.set('X-Portal-Being-Endpoint', params.get('history_scope')!);
      if (chatSend && requestScene) {
        const id = crypto.randomUUID();
        state.desktopSends.set(requestScene, id);
        if (init.signal) readerSends.set(init.signal, id);
        headers.set('X-Portal-Chat-Send', id);
      } else if (path === '/api/stream/active' && turn?.reader && !turn.streamId) {
        // A splice can probe the original reader before its first SSE meta.
        const sender = readerSends.get(turn.reader.signal);
        if (sender) headers.set('X-Portal-Chat-Send', sender);
      }
      if ((path === '/api/chat/stream' || path === '/api/stop') && requestScene)
        headers.set('X-Portal-Scene-Id', requestScene);
      init = { ...init, headers };
    }
    const traced = chatSend || path.endsWith('/api/stream/active') || path.endsWith('/api/stop');
    const startedAt = Date.now();
    if (chatSend) {
      chatRequestRevision++;
      chatRequestsInFlight++;
    }
    if (traced)
      traceNetwork('request', {
        path,
        method: init.method || 'GET',
        after: url.searchParams.get('after'),
      });
    try {
      const response = await (portalFetch ?? globalThis.fetch)(input, { ...init, signal });
      if (homeChat && response.status === 401) options.onHomeConflict?.();
      else if (homeChat && response.status === 409) {
        const data = await response
          .clone()
          .json()
          .catch(() => undefined);
        if (/^heart_(?:not_configured|.*conflict|.*binding)/.test(data?.error || ''))
          options.onHomeConflict?.();
      }
      if (traced)
        traceNetwork('response', {
          path,
          status: response.status,
          failure: responseFailure(response),
          durationMs: Date.now() - startedAt,
        });
      if (response.ok) pending?.accept();
      report?.(response.ok);
      return response;
    } catch (error) {
      const { failure, code } = chatNetworkFailure(error, signal);
      if (traced)
        traceNetwork(failure === 'cancelled' ? 'cancelled' : 'network-error', {
          path,
          failure,
          kind: error instanceof Error ? error.name : undefined,
          code,
          durationMs: Date.now() - startedAt,
        });
      report?.(false);
      throw error;
    } finally {
      if (chatSend) chatRequestsInFlight--;
    }
  };
  // Start both reads together. Reconciliation consumes each response at most once.
  type StartupRead = 'history' | 'active';
  const pending = new Map<StartupRead, Promise<Response | null>>();
  function prefetch(limit: number) {
    const read = (path: string) =>
      fetch(apiUrl(path), {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
    pending.set('history', read('/api/history?limit=' + limit));
    pending.set('active', read('/api/stream/active'));
  }

  function takePrefetch(key: StartupRead) {
    const response = pending.get(key);
    pending.delete(key);
    return response;
  }

  function configHeaders() {
    return {
      'Content-Type': 'application/json',
      ...(RELAY_SECRET ? { 'X-Relay-Secret': RELAY_SECRET } : {}),
    };
  }
  const cacheEndpoint = state.desktop
    ? params.get('chat_cache_scope') || params.get('history_scope') || ''
    : params.get('history_scope') || API_URL;

  function browserScenePayload(
    scene = state.currentScene,
    guide = '',
    attachment?: AttachmentContext,
    webImageRef?: string,
    queuedRef?: string,
  ) {
    const meta = {
      ...(guide && { guide }),
      ...(queuedRef && { client_ref: queuedRef }),
      ...(!state.desktop && attachment && { client_ref: attachment.client_ref }),
    };
    if (homeChat && !portalFetch) return { scene_meta: meta };
    // Desktop's trusted proxy supplies its persisted scene and client version.
    if (state.desktop) {
      if (attachment) return { scene_meta: { ...attachment, guide } };
      return guide || queuedRef ? { scene_meta: meta } : {};
    }
    // loom-local b113faa: display names are not identities. Older servers may
    // only return a name; retain that fallback and explicit browser room IDs.
    const identity = [state.soul.being_id, state.soul.id, state.name].find(
      (value) => typeof value === 'string' && value.length > 0,
    );
    return {
      scene_id: scene.sceneId || (identity ? `loom-${identity}` : null),
      scene_meta: {
        client: 'loom/1.8.2',
        scene_label: scene.sceneLabel || 'Loom',
        ...meta,
        ...(webImageRef && { client_ref: webImageRef }),
      },
    };
  }
  function sendRequest(init: RequestInit & { signal: AbortSignal }) {
    // The server can commit a non-idempotent POST even if its response is lost.
    return fetch(apiUrl('/api/chat/stream'), init);
  }

  return {
    readerSends,
    browserScenePayload,
    sendRequest,
    responseFailure,
    apiUrl,
    fetch,
    prefetch,
    takePrefetch,
    traceNetwork,
    configHeaders,
    homeChat,
    // Web Portal supports the model routes. Native Home sessions only expose chat.
    canConfigureSbs: HEART_MODELS_ENABLED && homeSession === null,
    cacheEndpoint,
    get revision() {
      return chatRequestRevision;
    },
    get inFlight() {
      return chatRequestsInFlight;
    },
  };
}

// The connection owner serializes probes and keeps exactly one backoff timer.
export function createConnectionMonitor(
  state: ChatState,
  transport: ReturnType<typeof createChatTransport>,
  scheduler: ReturnType<typeof createStreamScheduler>,
  lifetime: AbortSignal,
  options: RuntimeOptions & {
    recoverScenes(details: { restarted: boolean }): Promise<void>;
    resolveDefaultScene(scene: MessageScene): void;
  },
  {
    changed,
    onReconnected,
    refreshOnRegainedAttention,
  }: {
    changed(): void;
    onReconnected(details: { restarted: boolean }): Promise<void>;
    refreshOnRegainedAttention(): Promise<void>;
  },
) {
  const { setTimeout, clearTimeout, listen, visibilityState } = scheduler;
  const { fetch, apiUrl, browserScenePayload, homeChat } = transport;
  const probeActiveStream = homeChat || ENVIRONMENT === 'cn';
  let connState = state.connection || 'connecting';
  let healthTimer: ReturnType<typeof setTimeout> = null;
  let healthBackoff = 0;
  let healthInFlight = false;
  let serverCommit: string | null = null;
  const HEALTH_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000, 60000];
  const HEALTH_OK_INTERVAL_MS = 15000;
  const jitter = (ms: number) => Math.round(ms * (0.75 + Math.random() * 0.5));
  const CONN_BANNER: Record<string, string | null> = {
    connecting: null,
    online: null,
    degraded: t('connectionUnstableRetrying'),
    reconnecting: t('reconnecting'),
    offline: t('offlineWillResumeWhenConnected'),
  };

  function setConnState(next: string, detail: string | null = null) {
    if (lifetime.aborted || connState === next) return;
    connState = next;
    state.connection = next;
    const banner = CONN_BANNER[next];
    state.banner = banner && detail ? t('connectionDetail', { banner, detail }) : banner || '';
    options.onConnection?.(next);
    changed();
  }

  // Probe outstanding recovery even if the connection stayed healthy.
  let healthForcePending = false;

  async function checkHealth({ force = false } = {}) {
    // A forced check bypasses backoff while sharing an in-flight probe.
    if (healthInFlight) {
      if (force) healthForcePending = true;
      return;
    }
    healthInFlight = true;
    clearTimeout(healthTimer);
    try {
      const r = await fetch(apiUrl(probeActiveStream ? '/api/stream/active' : '/health'), {
        method: 'GET',
        cache: 'no-store',
        signal: AbortSignal.timeout(6000),
      });
      if (!r.ok) throw new Error('health ' + r.status);

      let commit = '';
      try {
        if (probeActiveStream) await r.body?.cancel();
        else commit = (await r.text()).trim().split(/\s+/)[1] || '';
      } catch {}
      if (lifetime.aborted) return;
      const restarted = !!(serverCommit && commit && commit !== serverCommit);
      if (commit) serverCommit = commit;

      const wasDown = connState !== 'online';
      healthBackoff = 0;

      setConnState('online');
      if (wasDown || restarted) {
        void refreshBeingStatus();
        // A recovery failure does not invalidate a successful health check.
        try {
          await options.recoverScenes({ restarted });
          if (lifetime.aborted) return;
          await onReconnected({ restarted });
        } catch (err) {
          console.warn('onReconnected failed:', err);
        }
      }
    } catch {
      setConnState(
        navigator.onLine === false
          ? 'offline'
          : connState === 'online'
            ? 'degraded'
            : 'reconnecting',
      );
      healthBackoff = Math.min(healthBackoff + 1, HEALTH_BACKOFF_MS.length - 1);
    } finally {
      healthInFlight = false;
      if (healthForcePending) {
        healthForcePending = false;
        setTimeout(() => checkHealth({ force: true }), 0);
      } else {
        scheduleHealth();
      }
    }
  }

  function scheduleHealth() {
    clearTimeout(healthTimer);
    if (visibilityState() === 'hidden' && connState === 'online' && !state.streaming) return;
    const base = connState === 'online' ? HEALTH_OK_INTERVAL_MS : HEALTH_BACKOFF_MS[healthBackoff];
    healthTimer = setTimeout(() => checkHealth(), jitter(base));
  }

  function installLifecycleHooks() {
    listen(globalThis.document, 'visibilitychange', () => {
      if (visibilityState() !== 'visible') {
        clearTimeout(healthTimer);
        return;
      }
      healthBackoff = 0;
      void checkHealth({ force: true });
      refreshOnRegainedAttention().catch((err) => console.warn('refresh on visible failed:', err));
    });
    listen(globalThis.window, 'online', () => {
      healthBackoff = 0;
      if (connState === 'offline') setConnState('reconnecting');
      void checkHealth({ force: true });
    });
    listen(globalThis.window, 'offline', () => setConnState('offline'));
    listen(globalThis.window, 'pageshow', (e) => {
      // Safari can restore a cached page without a visibility event.
      if ('persisted' in e && e.persisted) {
        healthBackoff = 0;
        void checkHealth({ force: true });
      }
    });
    listen(globalThis.window, 'focus', () => {
      if (connState !== 'online') void checkHealth({ force: true });
      refreshOnRegainedAttention().catch((err) => console.warn('refresh on focus failed:', err));
    });
  }

  let statusRevision = 0;
  // Only poll a gateway after a successful status read. Manual refresh can retry.
  let statusAvailable = !homeChat;
  async function refreshBeingStatus(reason: 'initial' | 'reply' = 'initial') {
    if (reason === 'reply' && !statusAvailable) return;
    const revision = ++statusRevision;
    try {
      const res = await fetch(apiUrl('/api/status'), {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (lifetime.aborted || revision !== statusRevision) return;
      if (homeChat) statusAvailable = res.ok;
      if (!res.ok) return;
      const data = await res.json();
      if (!data || lifetime.aborted || revision !== statusRevision) return;
      const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
      const registeredName = text(data.being_name) || text(data.name);
      const displayName = [text(data.my_name), registeredName].find(
        (name) => name && name.length <= 128,
      );
      if (displayName) options.onBeingName?.(displayName);
      const renamed = displayName && displayName !== state.displayName;
      if (renamed) state.displayName = displayName;
      // Only the registered name can identify a legacy Loom scene or storage key.
      if (homeChat || reason === 'reply' || !registeredName) {
        if (renamed) changed();
        return;
      }
      state.name = registeredName;
      state.soul = {
        ...data,
        name: registeredName,
        role: data.role || 'BEING',
        quote: data.description || data.tagline || data.quote || '',
        born: data.created || data.born || '—',
        status: data.status || 'connected',
      };
      if (!state.desktop && !state.streaming) {
        options.resolveDefaultScene({
          ...messageScene(browserScenePayload()),
          legacySceneId: `loom-${registeredName}`,
        });
      }
      changed();
    } catch {
      /* The health monitor owns connectivity errors. */
    }
  }

  return {
    checkHealth,
    installLifecycleHooks,
    setConnState,
    refreshBeingStatus,
    get status() {
      return connState;
    },
    syncConnection(next: string) {
      connState = next;
    },
  };
}
