import type { ChatState, RuntimeOptions } from '../models/chat';
import { HOME_CHAT_PATH } from '../../../shared/home';

export function createChatTransport(state: ChatState, options: RuntimeOptions, lifetime: AbortSignal) {
  const params = new URL(location.href).searchParams;
  const homeSession = location.protocol === 'beings:' ? params.get('home_session') : null;
  const homeChat = homeSession !== null;
  const API_URL =
    location.protocol === "beings:"
      ? "beings://chat"
      : options.connection?.api || params.get("api") || location.origin;
  const LOOM_TOKEN =
    location.protocol === "beings:" ? "" : options.connection?.token ?? params.get("token") ?? "";
  const RELAY_SECRET =
    location.protocol === "beings:"
      ? ""
      : options.connection?.relaySecret || params.get("relay_secret") || params.get("secret") || LOOM_TOKEN;
  function apiUrl(path: string) {
    return `${API_URL}${homeChat ? HOME_CHAT_PATH : ''}${path}${LOOM_TOKEN ? (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(LOOM_TOKEN) : ""}`;
  }
  let chatRequestRevision = 0, chatRequestsInFlight = 0;
  function traceNetwork(event: string, details: Record<string, unknown>) {
    // Metadata only: never log URLs with credentials, message bodies or tool arguments.
    console.info('[chat-network]', JSON.stringify({event, at: new Date().toISOString(), sceneId: state.currentScene.sceneId || null, ...details}));
  }
  const fetch = async (input: string, init: RequestInit = {}) => {
    lifetime.throwIfAborted();
    const signal = init.signal
      ? AbortSignal.any([init.signal, lifetime])
      : lifetime;
    const headers = new Headers(init.headers);
    const requestScene = headers.get("X-Portal-Scene-Id") || state.currentScene.sceneId;
    const url = new URL(input, location.href);
    const path = url.pathname;
    const report =
      init.method === "POST" &&
      path === "/api/chat/stream"
        ? await options.beforeSend?.(JSON.parse(init.body as string).message || "")
        : undefined;
    // Keep sends and model settings bound to this frame's Being during a connection change.
    if (homeChat) {
      headers.set('X-Home-Session', homeSession);
      init = { ...init, headers };
    } else if (location.protocol === "beings:" && params.get("history_scope")) {
      headers.set("X-Portal-Being-Endpoint", params.get("history_scope")!);
      if (path === "/api/chat/stream" && requestScene)
        headers.set("X-Portal-Scene-Id", requestScene);
      init = { ...init, headers };
    }
    const chatSend = path.endsWith('/api/chat/stream') && init.method === 'POST';
    const traced = chatSend || path.endsWith('/api/stream/active') || path.endsWith('/api/stop');
    const startedAt = Date.now();
    if (chatSend) { chatRequestRevision++; chatRequestsInFlight++; }
    if (traced) traceNetwork('request', {path, method: init.method || 'GET', after: url.searchParams.get('after')});
    try {
      const response = await globalThis.fetch(input, { ...init, signal });
      if (homeChat && response.status === 401) options.onHomeConflict?.();
      else if (homeChat && response.status === 409) {
        const data = await response.clone().json().catch(() => undefined);
        if (/^heart_(?:not_configured|.*conflict|.*binding)/.test(data?.error || '')) options.onHomeConflict?.();
      }
      if (traced) traceNetwork('response', {path, status: response.status, durationMs: Date.now() - startedAt});
      report?.(response.ok);
      return response;
    } catch (error: any) {
      if (traced) traceNetwork('network-error', {path, kind: error?.name});
      report?.(false);
      throw error;
    } finally {
      if (chatSend) chatRequestsInFlight--;
    }
  };
  function configHeaders() {
    return {
      "Content-Type": "application/json",
      ...(RELAY_SECRET ? { "X-Relay-Secret": RELAY_SECRET } : {}),
    };
  }
  const cacheEndpoint = location.protocol === "beings:"
    ? params.get("chat_cache_scope") || params.get("history_scope") || ""
    : params.get("history_scope") || API_URL;

  return {
    apiUrl, fetch, traceNetwork, configHeaders, homeChat, cacheEndpoint,
    get revision() { return chatRequestRevision; },
    get inFlight() { return chatRequestsInFlight; },
  };
}
