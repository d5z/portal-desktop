import { createStreamScheduler } from './scheduler';
import { PROGRESS_EVENTS, STALL_MS, STALL_GIVEUP_MS, isProgressEvent, makeStallTracker } from './progress';
import { readLlmResponse } from "../services/llm-response";
import { cleanContent } from '../../shared/lib/clean-content';
import { parseComposerCommands } from '../models/composer-commands';
import { workTaskReferences } from '../../shared/lib/navigation';
import { CHAT_SCENE_ACTIVITY_LABELS, type ChatSceneActivity } from '../../../shared/chat-activity';
import { ChatEventDecoder } from './sse';
import { withComposerCommandContext, usesIntelligentUICommand } from '../services/composer-command-context';
import { newToolActivity, completeToolActivity } from '../models/tool-activity';
import { stripLocalFileContext, stripClientMessageContext } from '../services/local-file-context';
import {registerAttachmentSource} from '../attachments/services/source';
import { MAX_ATTACHMENT_BYTES, LEGACY_WEB_ATTACHMENT_BYTES } from '../../../shared/attachment-limits';
import { messageReferences } from '../attachments/services/messages';
import { validateIntelligentUIContext } from "../../shared/intelligent-ui/context";
import { HistoryCache, normalizeHistoryRows, type HistoryMessage } from "../history/history-cache";
import { chatHistoryLimit } from '../../../shared/chat-history';
import type { ChatConnectorRecord } from '../../../shared/chat-connectors';
import { HOME_CHAT_PATH } from '../../../shared/home';
import { inCurrentScene, messageScene, MESSAGE_GROUP_GAP_MS, sceneItems, sceneTransitionNotice, stripSceneTransition, type MessageScene } from "../models/scenes";
import type { ActivityEntry, Attachment, ChatItem, ChatSendOptions, ChatState, ConfigResult, LlmConfig, Message, ReplyWaitDiagnostics, RuntimeOptions } from "../models/chat";

type ActiveStream = { stream_id: string; finished: boolean; origin?: string; scene_id?: string | null };
type RoutedEvent = Record<string, unknown> & { session_id?: string };
type SendSnapshot = { draft: string; files: Attachment[] };
export type StreamRuntime = ReturnType<typeof createStreamRuntime>;
interface StreamOptions extends RuntimeOptions {
  nextId(): number;
  resolveDefaultScene(scene: MessageScene): void;
  prepareMessage(text: string): string;
  prepareRequestMessage(text: string, scene: MessageScene, options?: { queuedMessage?: Message }): string;
  recoverScenes(details: { restarted: boolean }): Promise<void>;
  historyOwner(): StreamRuntime | null;
  selectedScene(): MessageScene;
  activeAutonomousOrigin(): string | undefined;
  restoredHistory: WeakSet<object>;
  onStopMarker(marker: Extract<ChatItem, { kind: 'separator' }>): void;
  onUserTextChanged(message: Message): void;
  routeEvent(type: string, data: RoutedEvent, settled: boolean, source: 'sse' | 'replay', proactive?: boolean): boolean;
  finishRoutes(): void;
  routeReplay(data: ActiveStream): boolean;
}

export function createStreamRuntime(state: ChatState, options: StreamOptions) {
  const lifetimeController = new AbortController();
  const lifetime = lifetimeController.signal;
  const { setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame, cancelAnimationFrame, sleepAbortable } =
    createStreamScheduler(lifetime);
  function listen(target: EventTarget, event: string, handler: EventListener) {
    target?.addEventListener?.(event, handler, { signal: lifetime });
  }
  function visibilityState() {
    // Tests and non-browser consumers can remove the global document while a
    // previously scheduled health check is still settling. Treat that as a
    // visible page so the health monitor keeps its normal retry semantics.
    return globalThis.document?.visibilityState || "visible";
  }
  let publishQueued = false;
  function changed() {
    if (lifetime.aborted || publishQueued) return;
    publishQueued = true;
    queueMicrotask(() => {
      publishQueued = false;
      if (!lifetime.aborted) state.changed();
    });
  }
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
  function apiUrl(path: any) {
    return `${API_URL}${homeChat ? HOME_CHAT_PATH : ''}${path}${LOOM_TOKEN ? (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(LOOM_TOKEN) : ""}`;
  }
  const historyLimit = () => Math.min(homeChat ? 100 : Infinity, chatHistoryLimit(state.historyLimit));
  let chatRequestRevision = 0, chatRequestsInFlight = 0;
  function traceNetwork(event: string, details: Record<string, unknown>) {
    // Metadata only: never log URLs with credentials, message bodies or tool arguments.
    console.info('[chat-network]', JSON.stringify({event, at: new Date().toISOString(), sceneId: state.currentScene.sceneId || null, ...details}));
  }
  const fetch = async (input: any, init: any = {}) => {
    lifetime.throwIfAborted();
    const signal = init.signal
      ? AbortSignal.any([init.signal, lifetime])
      : lifetime;
    const requestScene = new Headers(init.headers).get("X-Portal-Scene-Id") || state.currentScene.sceneId;
    const report =
      init.method === "POST" &&
      new URL(input, location.href).pathname === "/api/chat/stream"
        ? await options.beforeSend?.(JSON.parse(init.body).message || "")
        : undefined;
    // Keep sends and model settings bound to this frame's Being during a connection change.
    const path = new URL(input, location.href).pathname;
    if (homeChat) {
      const headers = new Headers(init.headers);
      headers.set('X-Home-Session', homeSession);
      init = { ...init, headers };
    } else if (location.protocol === "beings:" && params.get("history_scope")) {
      const headers = new Headers(init.headers);
      headers.set("X-Portal-Being-Endpoint", params.get("history_scope")!);
      if (path === "/api/chat/stream" && requestScene)
        headers.set("X-Portal-Scene-Id", requestScene);
      init = { ...init, headers };
    }
    const chatSend = path.endsWith('/api/chat/stream') && init.method === 'POST';
    const traced = chatSend || path.endsWith('/api/stream/active') || path.endsWith('/api/stop');
    const startedAt = Date.now();
    if (chatSend) { chatRequestRevision++; chatRequestsInFlight++; }
    if (traced) traceNetwork('request', {path, method: init.method || 'GET', after: new URL(input, location.href).searchParams.get('after')});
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
  const prefetch: Record<string, any> = {};
  async function takePrefetch(key: any) {
    const pending = prefetch[key];
    delete prefetch[key];
    try {
      return pending ? await pending : null;
    } catch {
      return null;
    }
  }
  function configHeaders() {
    return {
      "Content-Type": "application/json",
      ...(RELAY_SECRET ? { "X-Relay-Secret": RELAY_SECRET } : {}),
    };
  }
  let configStatusTimer: any = null,
    configReadRevision = 0;
  function setConfigStatus(text: any, className = "") {
    clearTimeout(configStatusTimer);
    state.configStatus = text;
    state.configStatusClass = className;
    changed();
  }
  async function loadLlmConfig() {
    const revision = ++configReadRevision,
      sbsRevision = sbsConfigRevision;
    state.configLoading = true;
    changed();
    try {
      const res = await fetch(apiUrl("/api/llm/config"), { cache: "no-store" });
      const cfg = await readLlmResponse<LlmConfig>(res);
      if (!res.ok) throw new Error(cfg.error || "无法读取模型设置，请检查 Being 连接。");
      if (revision !== configReadRevision) return;
      state.config = cfg;
      if (
        sbsRevision === sbsConfigRevision &&
        typeof cfg.sbs_enabled === "boolean"
      )
        setSbsEnabled(cfg.sbs_enabled, false);
    } catch (e: any) {
      if (!lifetime.aborted && revision === configReadRevision)
        setConfigStatus(e.message, "error");
    } finally {
      if (revision === configReadRevision) {
        state.configLoading = false;
        changed();
      }
    }
  }
  async function applyConfigChange(patch: any) {
    ++configReadRevision;
    state.configLoading = false;
    setConfigStatus("正在应用设置…", "applying");
    try {
      const res = await fetch(apiUrl("/api/llm/config"), {
        method: "PATCH",
        headers: configHeaders(),
        body: JSON.stringify(patch),
      });
      const data = await readLlmResponse<ConfigResult>(res);
      if (data.needs_key) {
        setConfigStatus(data.error || "请填写该服务商的 API 密钥。", "error");
        return { ...data, ok: false, http_status: data.http_status || res.status };
      }
      if (!res.ok || !data.ok) {
        if (data.rolled_back && data.config) {
          state.config = data.config;
          if (typeof patch.model === "string") state.beingModel.confirm(data.config);
        }
        setConfigStatus(data.error || "设置未能保存，请稍后重试。", "error");
        return { ...data, ok: false, http_status: data.http_status || res.status };
      }
      if (data.config) {
        state.config = data.config;
        if (typeof patch.model === "string") state.beingModel.confirm(data.config);
      }
      setConfigStatus(
        data.rolled_back ? "已恢复上次可用配置" : "设置已更新",
        "success",
      );
      configStatusTimer = setTimeout(() => setConfigStatus(""), 3000);
      return data;
    } catch (e: any) {
      if (!lifetime.aborted) setConfigStatus(e.message, "error");
      return null;
    }
  }
  let currentRun: any = null;
  type PendingReply = { baseline: Set<ChatItem>; submittedAt: number; requestMessageId?: string; phase: "queued" | "processing" | "reply"; diagnostics: ReplyWaitDiagnostics; waitDeadline?: number; autonomousOrigin?: string; interrupted?: boolean; idleSince?: number; idleObservedAt?: number; terminalObservedAt?: number };
  let pendingReply: PendingReply | null = null;
  // A local timeout releases the queue; it does not prove the reply was lost.
  let timedOutReply: { reply: PendingReply; run: any } | null = null;
  let replyRunSettled = false;
  let replayTransportOnly = false;
  let replaySceneId: string | undefined;
  let autonomousStream = false;
  let autonomousOrigin: string | undefined;
  let proactiveReplay = false;
  let autonomousHandedOff = false;
  let replayingSettledReply = false;
  let replayingInitialEvents = false;
  let replayRunStartedAt: number | undefined;
  let lastServerError: string | undefined;
  function repeatedServerError(data: any) {
    const message = data.message || "unknown error";
    if (lastServerError === message) return true;
    lastServerError = message;
    return false;
  }
  function setStreamScene(scene: any) {
    state.activeScene = {
      ...scene,
      sceneLabel: scene.sceneLabel || (scene.sceneId === state.currentScene.sceneId ? state.currentScene.sceneLabel : undefined),
    };
    changed();
  }
  function updateMessage(message: any, text: any) {
    if (!message) return;
    message.text = !message.streaming && message.persistedText !== undefined ? message.persistedText : text;
    changed();
  }
  function setMessageStreaming(message: any, streaming: any) {
    if (!message) return;
    message.streaming = streaming;
    if (!streaming && message.persistedText !== undefined) message.text = message.persistedText;
    changed();
  }
  type SpeechFragment = { message: any; text: string };
  let progressBubbles: SpeechFragment[] = [];
  const handledPersisted = new Set<number>();
  const pendingPersistedGroups = new Map<number, { fragments: SpeechFragment[]; persisted: any }>();
  function anchorRunToMessage(message: Message) {
    if (!currentRun || currentRun.end || currentRun.sceneId !== message.sceneId) return;
    const previous = state.items.find((item: ChatItem) => item.id === currentRun.progressMessageId);
    if (message.role === 'user' || previous?.kind !== 'message' || previous.role !== 'being')
      currentRun.progressMessageId = message.id;
  }
  function splitStreamProgress(type: string, data: any) {
    const reasoning = (type === "thinking" || type === "reasoning") &&
      typeof (data.text || data.delta?.text || data.delta) === "string" &&
      (data.text || data.delta?.text || data.delta).trim();
    if (!streamText || (type !== "tool_use" && !reasoning)) return;
    cancelTextFrame();
    if (streamMessage) {
      const visible = cleanContent(streamText, true);
      if (visible) {
        updateMessage(streamMessage, visible);
        streamMessage.interim = true;
        progressBubbles.push({ message: streamMessage, text: streamText });
        anchorRunToMessage(streamMessage);
        setMessageStreaming(streamMessage, false);
        noteLocalEcho("being", streamText, state.activeScene, streamMessage);
        streamReplyPrefix += streamText;
      } else removeMessage(streamMessage);
    }
    streamMessage = null;
    streamText = "";
  }
  function noteStreamEcho() {
    noteLocalEcho("being", streamText, state.activeScene, streamMessage,
      streamReplyPrefix ? [streamReplyPrefix + streamText] : []);
    streamReplyPrefix = "";
    progressBubbles = [];
  }
  function removeMessage(message: any) {
    if (!message) return;
    state.items = state.items.filter((item: any) => item !== message);
    changed();
  }
  // Read-only projection shared by the transcript and scene list. Transport,
  // history and queue ownership remain with their existing event handlers.
  function activeActivity(): ChatSceneActivity | null {
    if (replayTransportOnly && !pendingReply) return null;
    if (pendingRecovery) return "reconnecting";
    if (pendingReply && (pendingReply.phase !== "processing" || !isStreaming))
      return pendingReply.phase === "queued" ? "queued" : "waiting";
    if (!isStreaming || replyRunSettled) return null;
    if (livePhase === "tool" && actionLog.some(entry => entry.type === "tool" && !entry.done && !entry.error)) return "working";
    return livePhase === "text" ? "replying" : "thinking";
  }
  function updateRun(finished = false) {
    if (replayingSettledReply) return;
    if (replayTransportOnly && !pendingReply) return;
    if (replyRunSettled) return;
    // The HTTP receipt can finish the run before the aborted SSE reader cleans
    // up its thinking state. That cleanup must not create a second stopped run.
    if (userStoppedStream && currentRun?.end) return;
    if (!currentRun || currentRun.end) {
      if ((!isStreaming && !pendingReply) || finished) return;
      currentRun = {
        ...state.activeScene,
        kind: "run",
        autonomousOrigin: autonomousStream ? autonomousOrigin : undefined,
        streamId: currentStreamId || undefined,
        id: `run-${options.nextId()}`,
        progressMessageId: pendingReply?.requestMessageId,
        entries: [],
        start: replayRunStartedAt ?? Date.now(),
        label: "思考中",
        hint: "",
        context: turnContext,
        arg: "",
      };
      state.items.push(currentRun);
      replayRunStartedAt = undefined;
    }
    const run = currentRun;
    if (actionLog.length || !run.entries.length || isStreaming)
      run.entries = snapshotActivity();
    const activity = activeActivity();
    const waiting = activity === "queued" || activity === "waiting" || activity === "reconnecting";
    const lastTool = activity === 'working' && actionLog.findLast(entry => entry.type === "tool" && !entry.done && !entry.error);
    run.waitingForReply = !!pendingReply && waiting;
    run.replyWait = waiting ? pendingReply?.diagnostics : undefined;
    run.arg = tuiCurrentArg;
    run.hint = tuiHintText;
    if (finished || (!isStreaming && !waiting)) {
      run.end = Date.now();
      run.outcome = userStoppedStream
        ? "stopped"
        : streamStatus === "error"
          ? "error"
          : "done";
      run.label = userStoppedStream
        ? "已停止"
        : streamStatus === "error"
          ? "运行中断"
          : finished
            ? "已处理"
            : "已结束";
      run.hint = "";
      run.status = run.outcome;
    } else {
      const status = activity || "thinking";
      run.status = status;
      run.label = status === "queued" ? "消息已接收"
        : status === "waiting" && pendingReply?.interrupted ? "等待接续回复"
        : status === "working" && lastTool ? `正在运行 ${lastTool.name || "工具"}`
        : CHAT_SCENE_ACTIVITY_LABELS[status];
    }
  }
  let sessionId: any = null;
  let isStreaming = false,
    streamMessage: any = null,
    streamText = "";
  // Exact text of completed progress segments in this reply, used only to
  // reconcile servers that persist progress and the final answer as one row.
  let streamReplyPrefix = "";
  let textFrame: number | null = null;
  function cancelTextFrame() {
    if (textFrame !== null) cancelAnimationFrame(textFrame);
    textFrame = null;
  }

  let connState = state.connection || "connecting";
  let streamStatus = "connected";
  let healthTimer: any = null;
  let healthBackoff = 0;
  let healthInFlight = false;
  let serverCommit: any = null;
  const HEALTH_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000, 60000];
  const HEALTH_OK_INTERVAL_MS = 15000;
  const jitter = (ms: any) => Math.round(ms * (0.75 + Math.random() * 0.5));
  let pendingFiles: Attachment[] = [];
  const pendingFileReads = new Set();
  let preparingSend = false;
  let toolCount = 0,
    connectTime: any = null;
  let lastMessageTime: any = null;
  let currentAbortController: any = null;
  let currentStreamId: string | null = null;
  let lastStreamId: any = null; // Used for recovery after the live stream has closed.
  // An aborted reader hands off to replay without closing the replacement.
  let externalCutover = null;
  // Only the current reader or poller can commit a change to the reply.
  let writerEpoch = 0;

  let activeStreamPollTimer: any = null;

  // liveSeq counts replay events, including continuation/persisted meta, excluding transport meta.
  let liveSeq = 0;
  let streamWatchdogAborted = false;
  let userStoppedStream = false;

  // Connection problems take precedence over the reply indicator.
  function effectiveDotClass() {
    if (connState === "offline") return "error";
    if (
      connState === "reconnecting" ||
      connState === "degraded" ||
      connState === "connecting"
    ) {
      return "reconnecting";
    }
    return streamStatus || "connected";
  }

  // ── SBS switch: the dot is the switch ──
  // The dot already carries the connection state (colour); SBS rides on top of it
  // as liveliness — breathing when the being's own heartbeat runs, dim and still
  // when it only wakes for you. applyDotClass publishes both layers together.
  let sbsEnabled = state.sbsEnabled;
  let sbsTransition = ""; // '' | 'waking' | 'sleeping'
  let sbsTransitionTimer: any = null;
  let sbsToggling = false;
  let sbsConfigRevision = 0;
  let sbsLoading: Promise<boolean | undefined> | null = null;

  function applyDotClass() {
    if (options.historyOwner?.()) sbsEnabled = state.sbsEnabled;
    state.sbsEnabled = sbsEnabled;
    state.dotClass = [
      effectiveDotClass(),
      sbsTransition ||
        (!sbsEnabled && effectiveDotClass() !== "thinking" ? "sbs-off" : ""),
    ]
      .filter(Boolean)
      .join(" ");
    changed();
  }

  // `animate` is false on load — a dot that ripples every time you open Loom
  // would be announcing a state change that did not happen.
  function setSbsEnabled(enabled: any, animate: any) {
    const changed = enabled !== sbsEnabled;
    sbsEnabled = enabled;
    sbsConfigRevision++;
    state.sbsKnown = true;
    options.onSbs?.(enabled);
    clearTimeout(sbsTransitionTimer);
    if (!animate || !changed) {
      sbsTransition = "";
      applyDotClass();
      return;
    }
    sbsTransition = enabled ? "waking" : "sleeping";
    applyDotClass();
    // Keyframe durations live in CSS (#status-dot.waking / .sleeping); these must
    // match, otherwise the class is dropped mid-animation and the dot snaps.
    sbsTransitionTimer = setTimeout(
      () => {
        sbsTransition = "";
        applyDotClass();
      },
      enabled ? 600 : 800,
    );
  }

  async function toggleSbs() {
    if (homeChat) return;
    if (sbsToggling) return;
    sbsToggling = true;
    try {
      const next = !sbsEnabled;
      const data = await applyConfigChange({
        sbs_enabled: next ? "on" : "off",
      });
      // Trust the server's echo, not our optimistic guess: a rejected patch must
      // leave the dot showing what the being is actually doing.
      if (data && data.ok && typeof data.config?.sbs_enabled === "boolean") {
        setSbsEnabled(data.config.sbs_enabled, true);
      }
    } finally {
      sbsToggling = false;
    }
  }

  function loadSbsState(): Promise<boolean | undefined> {
    if (homeChat) return Promise.resolve(undefined);
    const owner = options.historyOwner?.();
    if (owner) return owner.loadSbsState();
    // Initial loading and the desktop refresh can ask together. Share that read,
    // and never let an older response undo a newer confirmed config change.
    if (sbsLoading) return sbsLoading;
    const revision = sbsConfigRevision;
    sbsLoading = (async () => {
      try {
        const res = await fetch(apiUrl("/api/llm/config"), {
          cache: "no-store",
        });
        if (!res.ok) return;
        const cfg = await readLlmResponse<LlmConfig>(res);
        if (revision !== sbsConfigRevision) return sbsEnabled;
        if (typeof cfg.sbs_enabled !== "boolean") return;
        setSbsEnabled(cfg.sbs_enabled, false);
        return cfg.sbs_enabled;
      } catch (_: any) {
        return undefined;
      } finally {
        sbsLoading = null;
      }
    })();
    return sbsLoading;
  }

  function setStatus(state: any) {
    streamStatus = state;
    applyDotClass();
    updateSendButton();
  }

  const CONN_BANNER: Record<string, string | null> = {
    connecting: null,
    online: null,
    degraded: "连接不稳定，正在重试…",
    reconnecting: "重连中…",
    offline: "已离线，恢复网络后会自动继续",
  };

  function setConnState(next: any, detail: any = null) {
    if (connState === next) return;
    connState = next;
    state.connection = next;
    state.banner = CONN_BANNER[next]
      ? CONN_BANNER[next] + (detail ? `（${detail}）` : "")
      : "";
    options.onConnection?.(next);
    applyDotClass();
    updateSendButton();
  }

  // ═══ TUI Activity Bar ═══
  let tuiTimer: any = null;
  let tuiElapsedTimer: any = null;

  const tuiLabels: Record<string, string> = {
    thinking: "在思考",
    remember: "在回忆",
    learn: "在反思",
    search_web: "在搜索",
    browse_web: "在浏览",
    read_file: "在阅读",
    write_file: "在编写",
    run_command: "在执行",
    list_files: "在查看",
    portal_exec: "在执行",
    act: "在行动",
  };

  let tuiCurrentState: any = null;
  let tuiCurrentArg = "";
  let turnContext = "";

  // ── Per-breath activity log ─────────────────────────────────
  // Entries:
  //   { type: 'think', preview: string, ts: number, done?: boolean, duration?: number }
  //   { type: 'tool',  name, label, arg, ts, result?, error?, done? }
  let actionLog: ActivityEntry[] = [];
  const ACTION_LOG_MAX = 50;
  let activityLogClearTimer: any = null;
  let reasoningFrame: number | null = null;

  function truncate(s: any, n: any) {
    if (!s) return "";
    s = String(s);
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }

  function basename(p: any) {
    if (!p) return "";
    const s = String(p);
    const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
    return idx >= 0 ? s.slice(idx + 1) : s;
  }

  function extractKeyArg(input: any) {
    if (!input || typeof input !== "object") return "";
    // Prefer well-known keys per tool shape; fall back to first string value.
    if (typeof input.query === "string") return truncate(input.query, 60);
    if (typeof input.path === "string") return basename(input.path);
    if (typeof input.file_path === "string") return basename(input.file_path);
    if (typeof input.command === "string") return truncate(input.command, 50);
    if (typeof input.url === "string") {
      try {
        return new URL(input.url).hostname;
      } catch (_: any) {
        return truncate(input.url, 40);
      }
    }
    if (typeof input.topic === "string") return truncate(input.topic, 40);
    if (typeof input.content === "string") return truncate(input.content, 40);
    for (const v of Object.values(input)) {
      if (typeof v === "string" && v) return truncate(v, 40);
      if (typeof v === "number" || typeof v === "boolean") return String(v);
    }
    return "";
  }

  function parseToolInput(raw: any) {
    if (raw == null) return {};
    if (typeof raw === "object") return raw;
    if (typeof raw !== "string") return {};
    try {
      return JSON.parse(raw);
    } catch (_: any) {
      return {};
    }
  }

  function actionLogPush(entry: ActivityEntry) {
    entry.ts = entry.ts || Date.now();
    actionLog.push(entry);
    // Never evict an in-flight call that still needs its result paired.
    while (actionLog.length > ACTION_LOG_MAX) {
      const completed = actionLog.findIndex(item => item.done);
      if (completed < 0) break;
      actionLog.splice(completed, 1);
    }
  }

  // Live SSE, routed events and replay share tool identity and result semantics.
  function recordToolStart(data: Record<string, unknown>) {
    const entry = newToolActivity(actionLog, data, `tool-${options.nextId()}`, Date.now());
    if (!entry) return;
    removeThinkingIndicator();
    toolCount++;
    const prev = actionLog.at(-1);
    if (prev?.type === "think" && !prev.done) {
      prev.done = true;
      prev.duration = Math.max(1, Math.round((Date.now() - prev.ts!) / 1000));
    }
    entry.arg = extractKeyArg(parseToolInput(data.input));
    entry.label = tuiLabels[entry.name!] || "在行动";
    actionLogPush(entry);
    tuiSet(entry.name, null, { arg: entry.arg });
    setStatus("thinking");
  }

  function recordToolResult(data: Record<string, unknown>) {
    const entry = completeToolActivity(actionLog, data);
    const pending = actionLog.find(item => item.type === "tool" && !item.done);
    // A completed parallel tool must not shorten the watchdog budget for its peers.
    livePhase = pending ? "tool" : streamMessage?.streaming ? "text" : "reasoning";
    livePendingTool = pending?.name || null;
    if (pending) tuiSet(pending.name, null, { arg: pending.arg });
    else if (entry?.error) {
      tuiSet("error", (tuiLabels[entry.name!] || entry.name || "行动") + " ✗");
      tuiTimer = setTimeout(() => tuiSet("thinking"), 1500);
    } else tuiSet("thinking");
  }

  function actionLogFinalizePending() {
    // A reply boundary is not a tool result. Leave unresolved tools unconfirmed.
    const now = Date.now();
    for (const a of actionLog) {
      if (!a.done && a.type === "think") {
        a.done = true;
        a.duration = Math.max(1, Math.round((now - a.ts!) / 1000));
      }
    }
  }

  function cancelReasoningFrame() {
    if (reasoningFrame !== null) cancelAnimationFrame(reasoningFrame);
    reasoningFrame = null;
  }

  function actionLogClear() {
    actionLog = [];
    if (activityLogClearTimer) {
      clearTimeout(activityLogClearTimer);
      activityLogClearTimer = null;
    }
    cancelReasoningFrame();
    changed();
  }

  // A phase change or reply boundary also publishes the pending reasoning
  // text. Build its preview here, once per snapshot instead of once per token.
  function snapshotActivity() {
    cancelReasoningFrame();
    return actionLog.map(entry => entry.type === 'think'
      ? { ...entry, preview: truncate(entry.text?.trim(), 100) }
      : { ...entry });
  }

  function tuiSet(stateName: any, label: any = null, opts: any = {}) {
    tuiCurrentState = label || tuiLabels[stateName] || "在行动";
    tuiCurrentArg = opts.arg || "";
    clearTimeout(tuiTimer);
    clearInterval(tuiElapsedTimer);
    tuiElapsedTimer = setInterval(() => {
      if (isStreaming) updateStallHint(stalledForMs());
      updateRun();
      changed();
    }, 1000);
    updateRun();
    changed();
  }

  // Explain a long wait before the watchdog starts probing.
  let tuiHintText = "";

  function setTuiHint(text: any) {
    const next = text || "";
    if (tuiHintText === next) return;
    tuiHintText = next;
    updateRun();
    changed();
  }

  function clearTuiHint() {
    setTuiHint("");
  }

  function updateStallHint(stalledFor: any) {
    if (!isStreaming) return;
    const budget = stallBudgetMs();
    if (stalledFor < budget * 0.6) {
      clearTuiHint();
      return;
    }
    const secs = Math.round(stalledFor / 1000);
    if (livePhase === "tool") {
      setTuiHint(`${livePendingTool || "工具"} 执行中（${secs}s）…`);
    } else if (livePhase === "awaiting_first") {
      setTuiHint(`还没收到第一个回应（${secs}s），正在检查连接…`);
    } else {
      setTuiHint(`还在等待回应（${secs}s），正在检查连接…`);
    }
  }

  function tuiClear() {
    if (!tuiElapsedTimer && tuiCurrentState === null && !tuiCurrentArg && !tuiHintText) return;
    clearInterval(tuiElapsedTimer);
    tuiElapsedTimer = null;
    tuiCurrentState = null;
    tuiCurrentArg = "";
    tuiHintText = "";
    updateRun();
    changed();
  }

  function tuiDone() {
    actionLogFinalizePending();
    updateRun(!isStreaming && !pendingReply);
    clearInterval(tuiElapsedTimer);
    tuiElapsedTimer = null;
    clearTimeout(tuiTimer);
    tuiTimer = setTimeout(tuiClear, 1500);
    changed();
    // Keep the completed snapshot with its turn; clear live entries only after completion.
    if (activityLogClearTimer) clearTimeout(activityLogClearTimer);
    if (!isStreaming) activityLogClearTimer = setTimeout(actionLogClear, 3000);
  }

  let lastRole: any = null;
  let lastSceneId: any;
  function addMessage(
    role: any,
    text: any,
    streaming = false,
    timestamp: any = null,
    isoTime: any = null,
    scene: any = role === "being" ? state.activeScene : state.currentScene,
    statusMessageId?: string,
    proactive?: boolean,
  ) {
    if (lifetime.aborted) return null;
    if (!streaming && role !== "system") text = visibleMessageText(role, text);
    if (!text && !streaming) return null; // skip empty after cleaning

    const ts = timestamp || formatTime();
    const label = role === "user" ? "you" : state.name;

    // Resolve message epoch for gap detection
    const msgTime = isoTime
      ? new Date(isoTime).getTime()
      : timestamp
        ? null
        : Date.now();
    // A global SBS reply may have been added by a different runtime. Include
    // the visible timeline so its newer timestamp breaks an old scene gap.
    const prevMessageTime = sceneItems(state.items, state.historyScope, state.currentScene, state.showSbsMessages)
      .reduce((latest: number, item: any) => item.kind === 'message' && Number.isFinite(item.createdAt)
        ? Math.max(latest, item.createdAt) : latest, lastMessageTime || 0);

    // Time gap if >5min since last message — applies to both live and history
    let hasTimeGap = false;
    let breaksRoleGroup = false;
    if (prevMessageTime && msgTime) {
      const gap = msgTime - prevMessageTime;
      breaksRoleGroup = gap > MESSAGE_GROUP_GAP_MS;
      if (gap > 300000) {
        hasTimeGap = true;
      }
    }
    if (msgTime) lastMessageTime = Math.max(lastMessageTime || 0, msgTime);

    // Break consecutive grouping if there's a time gap (being's moments should be separate)
    const consecutive =
      role === lastRole && scene.sceneId === lastSceneId && role !== "system" && !hasTimeGap && !breaksRoleGroup;
    lastRole = role;
    lastSceneId = scene.sceneId;

    const messageId = `message-${options.nextId()}`;
    const message = {
      ...scene,
      kind: "message",
      id: messageId,
      replyId: role === "being" && streaming ? (progressBubbles[0]?.message.replyId || messageId) : undefined,
      turnId: role === "user" ? `turn-${options.nextId()}` : undefined,
      role,
      proactive,
      text,
      streaming,
      timestamp: ts,
      createdAt: msgTime || undefined,
      label,
      consecutive,
      statusMessageId,
    };
    state.items.push(message);
    if (role === 'being' && streaming && !replayingSettledReply) anchorRunToMessage(message);
    changed();
    return message;
  }

  // History markers describe an autonomous breath transition; render them as a
  // separator so SBS activity is visible without pretending it was a chat bubble.
  function isHistoryMarker(m: any) {
    return !!m && (m.from === "system" || m.type === "marker");
  }
  const BREATH_MARKER_LABELS: Array<[RegExp, string]> = [
    [/^\[breath yielded/i, "放下手头的事，转向你"],
    [/^\[breath interrupted/i, "已停止"],
    [/^\[breath superseded/i, "被新的对话取代"],
  ];
  function breathMarkerLabel(text: any) {
    const raw = (text || "").trim();
    for (const [re, label] of BREATH_MARKER_LABELS)
      if (re.test(raw)) return label;
    return raw.replace(/^\[|\]$/g, "");
  }
  function mergeContinuationMarker(text: any, scene: any) {
    if (!/^\[breath yielded/i.test(text || "") || !Number.isFinite(scene.createdAt)) return false;
    const marker = state.items.find((item: any) => item.continuationMarker && !item.historySeq &&
      echoScenesMatch(item, scene) && scene.createdAt >= item.interruptStartedAt &&
      scene.createdAt <= item.createdAt);
    if (!marker) return false;
    Object.assign(marker, scene);
    orderHistoryItem(marker);
    changed();
    return true;
  }
  function showContinuationMarker(data: any) {
    if (data?.continuation !== true) return;
    const scene = Object.prototype.hasOwnProperty.call(data, "scene_id") ? messageScene(data) : state.activeScene;
    const user = state.items.findLast((item): item is Message =>
      item.kind === "message" && item.role === "user" && echoScenesMatch(item, scene));
    // A continuation can be replayed after refresh. Anchor it to the user turn,
    // rather than requiring the ephemeral pendingReply to survive the reload.
    if (!user) return;
    if (replayingInitialEvents && user.createdAt !== undefined) replayRunStartedAt = Math.min(Date.now(), user.createdAt);
    const key = user.id;
    if (state.items.some((item: any) => item.continuationTurn === key ||
      (item.marker && item.historySeq && item.text.includes("转向你") &&
       echoScenesMatch(item, scene) && (user.createdAt !== undefined && item.createdAt >= user.createdAt ||
         // Heart persists the yield marker immediately BEFORE the inserted user row.
         (user.historySeq && item.historySeq === user.historySeq - 1))))) return;
    const now = Date.now();
    // Heart persists the yield marker before the interrupting input. Match that
    // order immediately so history acknowledgement cannot move the separator
    // across the user's bubble and shift the visible conversation a second time.
    state.items.splice(state.items.indexOf(user), 0, { ...scene, kind: "separator", id: `marker-${options.nextId()}`,
      marker: true, handoffMarker: true, continuationMarker: true, continuationTurn: key,
      interruptStartedAt: user.createdAt, createdAt: now,
      text: `· 放下手头的事，转向你 · ${formatTime()} ·` });
    changed();
  }
  function addBreathMarker(text: any, timestamp: any = null, scene: any = {}) {
    if (mergeContinuationMarker(text, scene)) return;
    const marker = {
      ...scene,
      kind: "separator",
      id: `marker-${options.nextId()}`,
      marker: true,
      handoffMarker: /^\[breath (?:yielded|superseded)/i.test(text || ''),
      stopMarker: /^\[breath interrupted/i.test(text || ''),
      text: `· ${breathMarkerLabel(text)} · ${timestamp || formatTime()} ·`,
    };
    const index = Number.isFinite(scene.createdAt) ? state.items.findIndex((item: any) =>
      (item.createdAt ?? item.start ?? -Infinity) > scene.createdAt) : -1;
    state.items.splice(index < 0 ? state.items.length : index, 0, marker);
    orderHistoryItem(marker);
    if (marker.stopMarker) options.onStopMarker?.(marker);
    lastRole = "system";
    changed();
  }

  /** Both SSE and replay share one visual writer. After the first bubble,
   * token bursts update the store only once per animation frame. */
  function appendStreamText(text: string, proactive?: boolean) {
    streamText += text;
    if (!streamMessage) {
      const visible = cleanContent(streamText, true);
      if (!visible) return;
      livePhase = "text";
      removeThinkingIndicator();
      tuiClear();
      if (currentRun?.status !== 'replying') updateRun();
      streamMessage = addMessage("being", visible, true, undefined, undefined, state.activeScene, undefined, proactive);
    } else if (textFrame === null) {
      const rafEpoch = writerEpoch;
      textFrame = requestAnimationFrame(() => {
        textFrame = null;
        if (rafEpoch !== writerEpoch) return;
        if (streamMessage?.streaming && streamText) {
          const visible = cleanContent(streamText, true);
          if (visible && visible !== streamMessage.text) {
            streamMessage.text = visible;
            state.frameChanged();
          }
        }
      });
    }
  }

  function showThinkingIndicator() {
    if (state.thinking) return;
    state.thinking = true;
    changed();
  }

  function removeThinkingIndicator() {
    if (!state.thinking) return;
    state.thinking = false;
    changed();
  }

  function formatTime() {
    return formatMessageTime(new Date());
  }
  function formatHistoryTime(iso: any) {
    return formatMessageTime(new Date(iso), iso);
  }
  function formatMessageTime(date: any, fallback = "") {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return fallback;
    const pad = (value: any) => String(value).padStart(2, "0");
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    const today = new Date();
    if (date.getFullYear() === today.getFullYear() &&
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate()) return time;
    return `${date.getFullYear()}年${pad(date.getMonth() + 1)}月${pad(date.getDate())}日 ${time}`;
  }
  function visibleMessageText(role: string, text: string) {
    return role === "user" ? stripSceneTransition(stripClientMessageContext(text)).trim() : cleanContent(text);
  }

  function handleFiles(fileList: Iterable<File>) {
    for (const file of fileList) {
      if (pendingFiles.length >= 100) { addMessage('system', '每条消息最多添加 100 个附件'); break; }
      if (!file.size) { addMessage('system', '不能添加空文件：' + file.name); continue; }
      const desktop = location.protocol === 'beings:';
      const maxBytes = desktop ? MAX_ATTACHMENT_BYTES : LEGACY_WEB_ATTACHMENT_BYTES;
      if (file.size > maxBytes) {
        addMessage('system', `每个附件最大 ${maxBytes / 1024 / 1024} MiB：${file.name}`);
        continue;
      }
      if (desktop) {
        const pending = {name:file.name, type:file.type, size:file.size, base64:'', blob:file, previewUrl:undefined as string | undefined,sourceToken:undefined as string | undefined};
        if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
          pending.previewUrl = URL.createObjectURL(file);
        }
        const reading=registerAttachmentSource(file).then(token=>{pending.sourceToken=token;}).catch(()=>{});
        pendingFileReads.add(reading);void reading.finally(()=>pendingFileReads.delete(reading));
        pendingFiles.push(pending); renderPendingFiles(); continue;
      }
      const pending = {
        name: file.name,
        type: file.type,
        size: file.size,
        base64: "",
        loading: true,
      };
      pendingFiles.push(pending);
      renderPendingFiles();
      const reader = new FileReader();
      let fail = () => {};
      const reading = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        reader.onload = () => {
          if (!lifetime.aborted && pendingFiles.includes(pending)) {
            const result = typeof reader.result === "string" ? reader.result : "";
            pending.base64 = result.split(",")[1] || result;
            pending.loading = false;
            renderPendingFiles();
          }
          finish();
        };
        fail = () => {
          if (!lifetime.aborted) {
            pendingFiles = pendingFiles.filter((item) => item !== pending);
            renderPendingFiles();
            addMessage("system", "⚠ 无法读取附件：" + file.name);
          }
          finish();
        };
        reader.onerror = fail;
        reader.onabort = finish;
      });
      pendingFileReads.add(reading);
      const abort = () => reader.abort();
      lifetime.addEventListener("abort", abort, { once: true });
      reading.finally(() => {
        lifetime.removeEventListener("abort", abort);
        pendingFileReads.delete(reading);
      });
      try { reader.readAsDataURL(file); }
      catch { fail(); }
    }
  }
  async function waitForPendingFiles() {
    while (pendingFileReads.size)
      await Promise.allSettled([...pendingFileReads]);
  }
  async function prepareSend(filesOverride?: Attachment[] | null, snapshot?: SendSnapshot | null) {
    if (Array.isArray(filesOverride)) return true;
    const draftBeforeRead = snapshot?.draft ?? state.draft;
    const filesBeforeRead = snapshot?.files ?? [...pendingFiles];
    if (pendingFileReads.size) await waitForPendingFiles();
    if (state.draft !== draftBeforeRead || pendingFiles.length !== filesBeforeRead.length ||
        filesBeforeRead.some((file, index) => pendingFiles[index] !== file)) {
      addMessage("system", "草稿或附件已变更，请确认后重新发送。");
      return false;
    }
    return true;
  }
  function renderPendingFiles() {
    state.files = [...pendingFiles];
    updateSendButton();
  }
  function removePending(idx: any) {
    const [removed] = pendingFiles.splice(idx, 1);
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    renderPendingFiles();
  }

  function clearComposer() {
    state.draft = "";
    state.composer.intelligentUI = false;
    for (const file of pendingFiles) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
    pendingFiles = [];
    renderPendingFiles();
  }

  async function sendRequest(init: RequestInit & { signal: AbortSignal }, retry: boolean, target?: Message) {
    const url = apiUrl("/api/chat/stream");
    if (!retry) return fetch(url, init);
    let networkRetries = 0;
    let serverRetried = false;
    while (true) {
      let delay = 1000;
      try {
        const response = await fetch(url, init);
        if (response.status < 500 || serverRetried) return response;
        serverRetried = true;
        await response.text();
      } catch (error) {
        if (!(error instanceof TypeError) || networkRetries === 3) throw error;
        delay *= 2 ** networkRetries++;
      }
      removeThinkingIndicator();
      showFetchRetryStatus(target);
      await sleepAbortable(delay, init.signal);
    }
  }

  let fetchRetryMessage: any = null;

  function showFetchRetryStatus(target?: Message) {
    setStatus("reconnecting");
    if (!fetchRetryMessage) {
      const message = addMessageNotice("连接中，正在重试...", target);
      fetchRetryMessage = message;
    }
  }

  function clearFetchRetryStatus() {
    if (fetchRetryMessage) {
      removeMessage(fetchRetryMessage);
      fetchRetryMessage = null;
    }
  }

  function addMessageNotice(text: string, target?: Message | null, scene = state.activeScene) {
    const ownerScene = target ? { sceneId: target.sceneId, sceneLabel: target.sceneLabel, legacySceneId: target.legacySceneId } : scene;
    return addMessage("system", text, false, undefined, undefined, ownerScene, target?.id);
  }

  function addNetworkFailureMessage(text: any, files: any, requestMessage: any, target?: Message | null) {
    const scene = { ...state.activeScene };
    const message = addMessageNotice("⚠ 网络连接失败，请检查网络后重试", target, scene);
    message.retry = () => {
      if (state.currentScene.sceneId !== scene.sceneId) {
        message.text = "请切换回这条消息所属的对话后重试。"; changed(); return;
      }
      removeMessage(message);
      return send(text, files?.length ? files : null, { isManualRetry: true, requestMessage, queuedMessage: target });
    };
    message.retryLabel = "重试";
    changed();
  }

  function addTimeoutRetryMessage() {
    const message = addMessageNotice("等了很久都没有新进展，可能是执行时间较长", currentReplyBubble());
    message.retryLabel = "检查一下";
    message.retry = async () => {
      removeMessage(message);
      const sid = currentStreamId || lastStreamId;
      if (sid) {
        const action = await applyProbeVerdict(
          await probeStream(sid, liveSeq),
          sid,
          liveSeq,
        );
        if (action === "cutover" || action === "recovered") return;
      }
      await reconcileHistory();
      await checkActiveStream();
    };
    changed();
  }

  let livePhase: keyof typeof STALL_MS = "awaiting_first";
  let livePendingTool: any = null;
  let lastProgressTime = Date.now();
  let lastTransportProgressTime = lastProgressTime;
  let hiddenAt: any = null; // Only foreground time counts toward the stall budget.

  function resetLiveProgress() {
    liveSeq = 0;
    livePhase = "awaiting_first";
    livePendingTool = null;
    lastTransportProgressTime = lastProgressTime = Date.now();
    hiddenAt = visibilityState() === "hidden" ? Date.now() : null;
    clearTuiHint();
  }

  function markProgress(type: string, data: any, source: 'sse' | 'replay') {
    if (type === "meta" && (data.continuation === true ||
        (data.stream_id && data.stream_id !== currentStreamId))) lastServerError = undefined;
    if (type === "meta") showContinuationMarker(data);
    if (!isProgressEvent(type, data)) return;
    const active = type !== "message_stop" && type !== "error";
    if (active) {
      lastServerError = undefined;
      replayTransportOnly = false;
      autonomousHandedOff = false;
      if (currentRun?.end) {
        // A reply boundary is not a new autonomous callback. Resume its single
        // activity record, retaining the full tool log and original start time.
        if (autonomousStream && currentStreamId && currentRun.streamId === currentStreamId &&
            currentRun.autonomousOrigin === autonomousOrigin) {
          actionLog = currentRun.entries.map((entry: any) => ({ ...entry }));
          currentRun.end = undefined;
          currentRun.outcome = undefined;
          currentRun.status = undefined;
          currentRun.waitingForReply = false;
          currentRun.replyConfirmed = false;
        } else {
          actionLog = [];
          currentRun = null;
        }
        userStoppedStream = false;
        tuiCurrentState = "思考中";
        tuiCurrentArg = "";
      }
      replyRunSettled = false;
      if (pendingReply) {
        pendingReply.terminalObservedAt = undefined;
        if (pendingReply.diagnostics.lastEvent?.type !== type || pendingReply.diagnostics.lastEvent.source !== source)
          pendingReply.diagnostics.lastEvent = {type, at: Date.now(), source};
        else pendingReply.diagnostics.lastEvent.at = Date.now();
        if (pendingReply.phase !== "processing") {
          logReplyWait("progress");
          pendingReply.phase = "processing";
          pendingReply.waitDeadline = undefined;
          pendingReply.diagnostics.boundary = undefined;
          pendingReply.diagnostics.history = undefined;
          pendingReply.diagnostics.active = undefined;
          stopCatchUpWatcher();
        }
      }
    }
    lastTransportProgressTime = lastProgressTime = Date.now();
    clearTuiHint();
    if (type === "tool_use") {
      livePhase = "tool";
      livePendingTool = (data && data.name) || "tool";
    } else if (type === "tool_result") {
      livePhase = "reasoning";
      livePendingTool = null;
    } else if (type === "thinking" || type === "reasoning")
      livePhase = "reasoning";
  }

  function stallBudgetMs() {
    return STALL_MS[livePhase];
  }
  function stalledForMs() {
    const now = hiddenAt || Date.now();
    return Math.max(0, now - lastTransportProgressTime);
  }

  function timeoutSignal(ms: any) {
    if (
      typeof AbortSignal !== "undefined" &&
      typeof AbortSignal.timeout === "function"
    ) {
      return AbortSignal.timeout(ms);
    }
    const ac = new AbortController();
    setTimeout(() => ac.abort(), ms);
    return ac.signal;
  }

  // Exclude the entire hidden interval from the next watchdog check.
  listen(globalThis.document, "visibilitychange", () => {
    if (visibilityState() === "hidden") {
      if (!hiddenAt) hiddenAt = Date.now();
    } else if (hiddenAt) {
      lastProgressTime += Date.now() - hiddenAt;
      lastTransportProgressTime += Date.now() - hiddenAt;
      hiddenAt = null;
    }
  });

  // Probe after the last observed sequence before replacing a slow connection.
  //
  async function probeStream(streamId: any, localSeq: any) {
    try {
      const r = await fetch(apiUrl("/api/stream/active"), {
        cache: "no-store",
        signal: timeoutSignal(8000),
      });
      if (r.status === 204) return { verdict: "gone" };
      if (!r.ok) return { verdict: "unreachable" };
      const d = await r.json();
      if (streamId && d.stream_id !== streamId)
        return { verdict: "superseded", data: d };
      const serverSeq = Math.max(0, (Number(d.next_seq) || 1) - 1);
      if (d.finished) return { verdict: "finished", serverSeq, data: d };
      if (serverSeq > localSeq)
        return { verdict: "progressing", serverSeq, data: d };
      return { verdict: "stalled", serverSeq, data: d };
    } catch (_: any) {
      return { verdict: "unreachable" };
    }
  }

  // Continue at the live cursor and keep the text already rendered.
  function cutoverToReplay(streamId: any, fromSeq: any) {
    if (activeStreamPollTimer) {
      clearTimeout(activeStreamPollTimer);
      activeStreamPollTimer = null;
    }
    const liveReader = currentAbortController;
    currentAbortController = null;
    if (liveReader && !liveReader.signal?.aborted) {
      externalCutover = { streamId, localSeq: fromSeq };
      try {
        liveReader.abort();
      } catch (_: any) {}
    }
    pendingRecovery = null;
    isStreaming = true;
    currentStreamId = streamId;
    lastStreamId = streamId;
    liveSeq = fromSeq;
    lastTransportProgressTime = Date.now();
    if (streamMessage) setMessageStreaming(streamMessage, true);
    setStatus("thinking");
    updateSendButton();
    pollActiveStream(streamId, fromSeq);
  }

  // A vanished stream may have a persisted reply. Preserve visible partial
  // text while waiting for history to confirm the final reply.
  async function recoverViaHistory(historyChecked = false) {
    if (activeStreamPollTimer) {
      clearTimeout(activeStreamPollTimer);
      activeStreamPollTimer = null;
    }
    const recoveryEpoch = ++writerEpoch; // Invalidate every older reader.
    const recoveryRequest = chatRequestRevision;
    const reader = currentAbortController;
    if (reader && !reader.signal.aborted) {
      externalCutover = { streamId: currentStreamId, localSeq: liveSeq };
      reader.abort();
    }
    const partialMessage = streamMessage;
    const partialText = streamText;
    streamMessage = null;
    streamText = "";
    streamReplyPrefix = "";
    progressBubbles = [];
    isStreaming = false;
    routedStreaming = false;
    if (currentStreamId) lastStreamId = currentStreamId;
    currentStreamId = null;
    currentAbortController = null;
    pendingRecovery = null;
    removeThinkingIndicator();

    const previousItems = historyChecked ? null : new Set(state.items);
    if (!historyChecked) await reconcileHistory();
    if (lifetime.aborted || writerEpoch !== recoveryEpoch || chatRequestRevision !== recoveryRequest) return false;
    const finalReply = findPendingReply();
    const recovered = !!finalReply || !!previousItems && state.items.some(item => item.kind === "message" && item.role === "being"
      && !item.interim && !previousItems.has(item) && inCurrentScene(item, partialMessage || state.activeScene));
    if (recovered) {
      // The saved reply supersedes the local partial bubble.
      if (partialMessage !== finalReply) removeMessage(partialMessage);
    } else if (partialMessage) {
      partialMessage.interim = partialMessage.persistedFrom !== 'final';
      setMessageStreaming(partialMessage, false);
      const visible = cleanContent(partialText);
      if (visible) updateMessage(partialMessage, visible);
      else removeMessage(partialMessage);
    }

    setStatus("connected");
    tuiDone();
    clearTuiHint();
    settleReplyBoundary('history-recovery');
    updateSendButton();
    return recovered;
  }

  async function applyProbeVerdict(p: any, streamId: any, localSeq: any) {
    switch (p.verdict) {
      case "progressing":
      case "finished":
        cutoverToReplay(streamId, localSeq);
        return "cutover";
      case "gone":
      case "superseded":
        await recoverViaHistory();
        return "recovered";
      case "stalled":
        setTuiHint("服务端还没有新进展，正在继续等待…");
        return "stalled";
      case "unreachable":
      default:
        setConnState(navigator.onLine === false ? "offline" : "reconnecting");
        return "unreachable";
    }
  }

  let pendingRecovery: any = null;

  function queueDisconnectRecovery(streamId: any, localSeq: any) {
    pendingRecovery = { streamId, localSeq };
    setConnState(navigator.onLine === false ? "offline" : "reconnecting");
    setTuiHint("连接中断了，正在自动恢复…");
    runPendingRecovery().catch((err) =>
      console.warn("recovery probe failed:", err),
    );
  }

  async function runPendingRecovery() {
    const r = pendingRecovery;
    if (!r) return "idle";
    const epoch = writerEpoch, request = chatRequestRevision;
    const p = await probeStream(r.streamId, r.localSeq);
    if (lifetime.aborted || pendingRecovery !== r || writerEpoch !== epoch || chatRequestRevision !== request) return "idle";
    if (p.verdict === "unreachable") {
      setConnState(navigator.onLine === false ? "offline" : "reconnecting");
      return "unreachable"; // Keep the recovery request until the next successful health check.
    }
    pendingRecovery = null;
    const action = await applyProbeVerdict(p, r.streamId, r.localSeq);
    if (action === "stalled") pendingRecovery = r;
    return action;
  }

  // Events are already routed to their scene. Each transport owns its cursor,
  // reply boundaries and teardown, but both write the same bubbles and activity.
  function applySceneEvent(type: string, data: Record<string, unknown> & { delta?: string | { text?: string } },
    source: 'sse' | 'replay', proactive?: boolean) {
    splitStreamProgress(type, data);
    if (replayingSettledReply && ['thinking', 'reasoning', 'tool_use', 'tool_result'].includes(type)) return;
    if (!replayingSettledReply) markProgress(type, data, source);
    switch (type) {
      case "meta":
        acceptPersisted(data);
        break;
      case "content_block_delta":
        if (typeof data.delta !== 'string' && data.delta?.text) appendStreamText(data.delta.text, proactive);
        break;
      case "thinking":
      case "reasoning": {
        const delta = data.text || (typeof data.delta === 'string' ? data.delta : data.delta?.text);
        const entry = actionLog.at(-1);
        if (entry?.type !== "think" || entry.done) {
          actionLogPush({ type: "think", text: typeof delta === "string" ? delta : "" });
        } else {
          if (typeof delta === 'string') entry.text = (entry.text || '') + delta;
          // Keep transport progress synchronous. Only the UI snapshot waits
          // for paint, and the first packet after a phase change stays immediate.
          if (currentRun?.status === "thinking" && tuiElapsedTimer !== null) {
            if (delta && reasoningFrame === null) {
              reasoningFrame = requestAnimationFrame(() => {
                reasoningFrame = null;
                updateRun();
                state.frameChanged();
              });
            }
            break;
          }
        }
        setStatus("thinking");
        tuiSet("thinking");
        break;
      }
      case "tool_use":
        recordToolStart(data);
        break;
      case "tool_result":
        recordToolResult(data);
        break;
    }
  }

  async function consumeChatStream(res: any) {
    routedStreaming = false;
    let streamTimeoutId: ReturnType<typeof setInterval> = null;
    let watchdogAborted = false;
    streamWatchdogAborted = false;
    userStoppedStream = false;
    let readerEpoch = writerEpoch;
    let sawServerError = false;
    let sawSceneEvent = false;
    let cutoverRequest: any = null;
    let historyRecoveryRequested = false;
    externalCutover = null;

    const killWatchdog = () => {
      if (streamTimeoutId) {
        clearInterval(streamTimeoutId);
        streamTimeoutId = null;
      }
    };
    const abortReader = () => {
      killWatchdog();
      try {
        currentAbortController?.abort();
      } catch (_: any) {}
    };
    const hardTimeout = () => {
      watchdogAborted = true;
      streamWatchdogAborted = true;
      abortReader();
    };

    // Probe the server before interrupting a quiet stream.
    async function onWatchdogExpired(tracker: ReturnType<typeof makeStallTracker>) {
      const sid = currentStreamId || lastStreamId;
      if (!sid) {
        hardTimeout();
        return;
      }

      const seq = liveSeq;
      const p = await probeStream(sid, seq);
      // The reader can finish, yield ownership or receive new events during the probe.
      if (streamTimeoutId === null || readerEpoch !== writerEpoch || liveSeq !== seq || (currentStreamId || lastStreamId) !== sid) return;

      switch (p.verdict) {
        case "progressing":
        case "finished":
          cutoverRequest = { streamId: sid, localSeq: liveSeq };
          abortReader();
          return;
        case "gone":
        case "superseded":
          historyRecoveryRequested = true;
          abortReader();
          return;
        case "stalled": {
          const { totalMs, nextInMs } = tracker.onStalled();
          if (totalMs >= STALL_GIVEUP_MS) {
            hardTimeout();
            return;
          }
          setTuiHint(
            `服务端也没有新进展，${Math.round(nextInMs / 1000)} 秒后再检查一次`,
          );
          return;
        }
        case "unreachable":
        default: {
          const { totalMs } = tracker.onStalled();
          setConnState(navigator.onLine === false ? "offline" : "reconnecting");
          if (totalMs >= STALL_GIVEUP_MS) hardTimeout();
          return;
        }
      }
    }

    try {
      const reader = res.body.getReader();
      const decoder = new ChatEventDecoder();
      const myEpoch = ++writerEpoch;
      readerEpoch = myEpoch;
      streamMessage = null;
      streamText = "";
      streamReplyPrefix = "";
      progressBubbles = [];
      toolCount = 0;
      resetLiveProgress();

      const stall = makeStallTracker();
      let watchdogBusy = false;

      streamTimeoutId = setInterval(() => {
        if (visibilityState() === "hidden") return;
        if (watchdogBusy || userStoppedStream) return;
        const stalledFor = stalledForMs();
        updateStallHint(stalledFor);
        if (stalledFor < stallBudgetMs()) return;
        if (!stall.dueForProbe()) return;
        watchdogBusy = true;
        onWatchdogExpired(stall)
          .catch((err) => console.warn("watchdog probe failed:", err))
          .finally(() => {
            watchdogBusy = false;
          });
      }, 5000);

      while (true) {
        const { done, value } = await reader.read();
        if (done || myEpoch !== writerEpoch) {
          killWatchdog();
          break;
        }
        // Only reply events count as progress. Transport bytes include heartbeats.

        for (const { event: eventType, data: rawData } of decoder.push(value)) {
          // Untyped data/keepalives are not entries in Heart's replay log.
          if (eventType === 'message') continue;
          try {
            const data = JSON.parse(rawData);

            // Initial transport meta has no replay sequence. Continuation and
            // persistence acknowledgements belong to the replay event log.
            if (eventType && (eventType !== "meta" || data.continuation === true || data.persisted)) {
              liveSeq++;
              if (isProgressEvent(eventType, data)) {
                lastTransportProgressTime = Date.now();
                stall.reset();
              }
            }

            traceStreamEvent('sse', eventType, data, liveSeq);
            if (options.routeEvent?.(eventType, data, false, 'sse')) continue;
            // Ignore a repeated terminal error before it moves the run again.
            if (eventType === "error" && repeatedServerError(data)) continue;
            if (PROGRESS_EVENTS.has(eventType)) sawSceneEvent = true;
            applySceneEvent(eventType, data, 'sse', false);

            if (eventType === "meta" && data.stream_id) {
              currentStreamId = data.stream_id;
              lastStreamId = data.stream_id;
              syncHistoryCursor();
            }

            if (eventType === "message_stop") {
              if (myEpoch !== writerEpoch) continue; // F2
              // Commit this reply but allow later replies on the same stream.
              removeThinkingIndicator();
              finalizePartialBubble(true);
              noteStreamEcho();
              settleReplyBoundary('message-stop');
              streamMessage = null;
              streamText = "";
              if (data.session_id) sessionId = data.session_id;
              setStatus("connected");
              tuiDone();
              clearTuiHint();
              syncHistoryCursor();
            }

            if (eventType === "error") {
              if (myEpoch !== writerEpoch) continue;
              sawServerError = true;
              pendingReply = null;
              stopCatchUpWatcher();
              removeThinkingIndicator();
              finalizePartialBubble();
              addMessageNotice("⚠ " + (data.message || "回复失败"), currentReplyBubble());
              isStreaming = false;
              setStatus("error");
              tuiClear();
              actionLogClear();
            }
          } catch (error: any) {
            if (rawData.startsWith('{') || rawData.startsWith('['))
              traceNetwork('sse-event-error', {kind: error?.name, streamId: currentStreamId, seq: liveSeq});
          }
        }
      }

      // The transport may close without a final message_stop.
      if (streamText && myEpoch === writerEpoch) {
        removeThinkingIndicator();
        finalizePartialBubble(true);
        // EOF can finalize a reply without message_stop. Retain its echo before
        // releasing the live scene so a later history read does not append it again.
        noteStreamEcho();
        setStatus("connected");
        tuiDone();
      }

      // A handoff can race the last read.
      if (myEpoch === writerEpoch) finishPendingReplyIfAnswered();
      const staleWriter = myEpoch !== writerEpoch;
      if (staleWriter) externalCutover = null;
      if (!staleWriter) traceNetwork('sse-exit', {reason: 'eof', streamId: currentStreamId || lastStreamId,
        seq: liveSeq, sawSceneEvent, awaitingReply: !!pendingReply});
      return {
        outcome: sawServerError ? "server_error" : "done",
        empty: !sawSceneEvent,
        handled: staleWriter,
        streamId: currentStreamId || lastStreamId,
        localSeq: liveSeq,
      };
    } catch (e: any) {
      if (readerEpoch !== writerEpoch) return {outcome: 'done', handled: true, empty: false};
      traceNetwork('sse-exit', {reason: watchdogAborted ? 'watchdog' : 'reader-error', kind: e?.name,
        streamId: currentStreamId || lastStreamId, seq: liveSeq, sawSceneEvent, awaitingReply: !!pendingReply});
      if (e.name === "AbortError" && externalCutover) {
        const ext = externalCutover;
        externalCutover = null;
        return {
          outcome: "switch_to_replay",
          handled: true,
          streamId: ext.streamId,
          localSeq: ext.localSeq,
        };
      }
      if (e.name === "AbortError" && cutoverRequest) {
        return {
          outcome: "switch_to_replay",
          streamId: cutoverRequest.streamId,
          localSeq: cutoverRequest.localSeq,
        };
      }
      if (e.name === "AbortError" && historyRecoveryRequested) {
        await recoverViaHistory();
        return {
          outcome: "done",
          handled: true,
          streamId: currentStreamId || lastStreamId,
          localSeq: liveSeq,
        };
      }
      throw e;
    } finally {
      killWatchdog();
      streamWatchdogAborted = watchdogAborted;
    }
  }

  function finalizeSendCleanup() {
    cancelTextFrame();
    currentAbortController = null;
    externalCutover = null;
    if (currentStreamId) lastStreamId = currentStreamId;
    currentStreamId = null;
    isStreaming = false;
    updateSendButton();
  }

  // Append to an active turn or consume the new stream if the turn has ended.
  function browserScenePayload(scene = state.currentScene) {
    // Desktop's trusted proxy supplies its persisted scene and client version.
    if (location.protocol === "beings:") return {};
    // loom-local b113faa: display names are not identities. Older servers may
    // only return a name; retain that fallback and explicit browser room IDs.
    const identity = [state.soul.being_id, state.soul.id, state.name]
      .find(value => typeof value === "string" && value.length > 0);
    return {
      scene_id: scene.sceneId || (identity ? `loom-${identity}` : null),
      scene_meta: { client: "loom/1.8.2", scene_label: scene.sceneLabel || "Loom" },
    };
  }

  function ensureUserMessage(queuedMessage: any, text: string) {
    if (!queuedMessage) return addMessage("user", text);
    // A history read may have completed while this send was being prepared.
    if (!state.items.includes(queuedMessage)) state.items.push(queuedMessage);
    changed();
    return queuedMessage;
  }

  function hasWorkFollowup(sceneId: string | undefined) {
    if (location.protocol !== 'beings:' || !sceneId) return false;
    const items: ChatState['items'] = state.items;
    let replies = 0;
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (item.kind !== 'message' || item.role !== 'being' || item.sceneId !== sceneId || item.streaming || item.interim) continue;
      if (workTaskReferences(item.text).length) return true;
      // A result reply may link only to the delivered file.
      if (++replies === 2) break;
    }
    return false;
  }

  async function spliceSend(text: any, files = pendingFiles, sendOptions: any = {}) {
    const replyBaseline = new Set(state.items);
    const submittedAt = Date.now();
    const interruptedOrigin = options.activeAutonomousOrigin?.();
    let spliceMsg = (text || "").trim();
    if (!spliceMsg && !files.length) return;
    timedOutReply = null;
    spliceMsg = options.prepareMessage?.(spliceMsg || `[${files.length} file(s)]`) ?? spliceMsg;
    const requestMessage = stripLocalFileContext(withComposerCommandContext((sendOptions.requestMessage ?? spliceMsg) || `[${files.length} file(s)]`, !!sendOptions.uiAction || (!!state.intelligentUIEnabled && (sendOptions.intelligentUI ?? state.intelligentUIForMessage)), sendOptions.uiSnapshot ?? state.intelligentUISnapshots?.[state.currentScene.sceneId || 'global'], sendOptions.uiAction, state.currentScene.sceneId, sendOptions.workDispatch, hasWorkFollowup(state.currentScene.sceneId), state.visibleWorkCommand, state.desktopThemeContext));
    const localMessage = ensureUserMessage(sendOptions.queuedMessage, spliceMsg || `[${files.length} file(s)]`);
    noteLocalEcho("user", requestMessage, state.currentScene, localMessage, [spliceMsg]);
    if (!sendOptions.uiAction && !sendOptions.queuedMessage && !sendOptions.preserveComposer) clearComposer();
    let res;
    try {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      res = await fetch(apiUrl("/api/chat/stream"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: requestMessage,
          session_id: sessionId,
          ...browserScenePayload(),
          ...(files.length
            ? {
                attachments: files.map((f) => ({
                  media_type: f.type || "application/octet-stream",
                  data: f.base64,
                })),
              }
            : {}),
        }),
      });
    } catch (e: any) {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('unknown');
      console.warn("splice send failed:", e);
      if (!sendOptions.attachmentDelivery) addMessageNotice("⚠ 发送结果待确认，请核对历史", localMessage);
      return;
    }
    sendOptions.onAdmission?.(res.ok);
    if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery(res.ok ? 'accepted' : res.status >= 500 ? 'unknown' : 'failed');
    if (res.status === 202 || (res.ok && res.body)) {
      // A reply can finish while its transport remains open. Accepted follow-ups
      // need their own visible wait, without inheriting the completed tool log.
      if (currentRun?.end) actionLogClear();
      replyRunSettled = false;
      pendingReply = { baseline: replyBaseline, submittedAt, requestMessageId: localMessage?.id, phase: res.status === 202 ? "queued" : "processing",
        diagnostics: {httpStatus: res.status}, autonomousOrigin: interruptedOrigin, interrupted: true };
      anchorRunToMessage(localMessage);
    }
    if (res.status === 202) {
      // Heart accepted this input for splice/yield. The Being decides whether
      // to resume, switch scene or delegate; 202 is not task completion.
      res.body?.cancel().catch(() => {});
      updateSendButton();
      startCatchUpWatcher();
      return;
    }
    if (res.ok && res.body) {
      console.warn("splice 收到 200，本地 isStreaming 状态已脏，转入流读取");
      currentStreamId = lastStreamId = null;
      isStreaming = false;
      setStatus("thinking");
      actionLogClear();
      tuiSet("thinking");
      showThinkingIndicator();
      isStreaming = true;
      updateSendButton();
      await driveChatStream(res, spliceMsg, [], requestMessage, !!sendOptions.attachmentDelivery, localMessage);
      return;
    }
    res.body?.cancel().catch(() => {});
    if (!sendOptions.attachmentDelivery) addMessageNotice("⚠ 服务暂时无法接收消息", localMessage);
  }

  async function send(text: any, filesOverride: any = null, sendOptions: any = {}) {
    if (lifetime.aborted || preparingSend) return;
    try { validateIntelligentUIContext(usesIntelligentUICommand(text || "") || !!sendOptions.uiAction || (!!state.intelligentUIEnabled && (sendOptions.intelligentUI ?? state.intelligentUIForMessage)), sendOptions.uiSnapshot ?? state.intelligentUISnapshots?.[state.currentScene.sceneId || 'global'], sendOptions.uiAction); }
    catch (error) { addMessage('system', error instanceof Error ? error.message : '智能 UI 上下文无效，未发送'); return; }

    if (!Array.isArray(filesOverride) && pendingFileReads.size) {
      preparingSend = true;
      try {
        if (!await prepareSend(filesOverride)) return;
      } finally {
        preparingSend = false;
      }
      if (lifetime.aborted) return;
    }
    if (location.protocol === "beings:" && !homeChat && !state.currentScene.sceneId) {
      addMessage("system", "客户端对话不可用，暂时无法发送消息。请检查启动提示并重启客户端。");
      return;
    }
    if (isStreaming) {
      await spliceSend(text, filesOverride || [...pendingFiles], sendOptions);
      return;
    }
    // A new turn supersedes the previous terminal activity marker. Keep the
    // completed run in the transcript, but stop exposing its error/timeout/
    // stopped state as the live scene status while the new request starts.
    if (currentRun?.end) {
      currentRun = null;
      actionLogClear();
      changed();
    }
    const replyBaseline = new Set(state.items);
    const submittedAt = Date.now();
    const sendingScene = { ...state.currentScene };
    const interruptedOrigin = options.activeAutonomousOrigin?.();
    userStoppedStream = false;
    const { isManualRetry = false } = sendOptions;
    let msg = (text || "").trim();
    const fromQueue = Array.isArray(filesOverride) && !isManualRetry;
    const filesToSend = Array.isArray(filesOverride)
      ? filesOverride
      : [...pendingFiles];
    if (!msg && !filesToSend.length) return;
    if (!isManualRetry) msg = options.prepareMessage?.(msg || `[${filesToSend.length} file(s)]`) ?? msg;
    const requestMessage = stripLocalFileContext(isManualRetry && typeof sendOptions.requestMessage === "string" ? sendOptions.requestMessage : withComposerCommandContext(sendOptions.requestMessage ??
      options.prepareRequestMessage?.(msg || `[${filesToSend.length} file(s)]`, sendingScene, sendOptions) ?? msg, !!sendOptions.uiAction || (!!state.intelligentUIEnabled && (sendOptions.intelligentUI ?? state.intelligentUIForMessage)), sendOptions.uiSnapshot ?? state.intelligentUISnapshots?.[state.currentScene.sceneId || 'global'], sendOptions.uiAction, sendingScene.sceneId, sendOptions.workDispatch, hasWorkFollowup(sendingScene.sceneId), state.visibleWorkCommand, state.desktopThemeContext));
    turnContext = sceneTransitionNotice(requestMessage);
    // Recovery identities belong to one request. A failed new POST (or reader
    // before its first meta event) must not probe the previous completed turn.
    currentStreamId = lastStreamId = null;
    lastServerError = undefined;
    replyRunSettled = false;
    resetLiveProgress();
    timedOutReply = null;
    autonomousStream = false;
    autonomousOrigin = undefined;
    proactiveReplay = false;
    replayTransportOnly = false;
    setStreamScene(state.currentScene);

    const localMessage = isManualRetry ? sendOptions.queuedMessage
      : ensureUserMessage(sendOptions.queuedMessage, msg || `[${filesToSend.length} file(s)]`);
    pendingReply = { baseline: replyBaseline, submittedAt, requestMessageId: localMessage?.id, phase: "processing", diagnostics: {} };
    if (!isManualRetry) {
      // Servers may persist the user body without the transport-only scene cue.
      noteLocalEcho("user", requestMessage || `[${filesToSend.length} file(s)]`, sendingScene, localMessage, [stripSceneTransition(stripClientMessageContext(requestMessage))]);
      if (!fromQueue && !sendOptions.preserveComposer) clearComposer();
    }
    setStatus("thinking");
    actionLogClear();
    tuiSet("thinking");
    showThinkingIndicator();
    isStreaming = true;
    updateSendButton();

    const body: any = { message: requestMessage || `[Sent ${filesToSend.length} file(s)]`, ...browserScenePayload(sendingScene) };
    if (sessionId) body.session_id = sessionId;
    if (filesToSend.length) {
      body.attachments = filesToSend.map((f) => ({
        media_type: f.type || "application/octet-stream",
        data: f.base64,
      }));
    }

    let res;
    currentAbortController = new AbortController();
    const sendController = currentAbortController;
    // Losing the response does not mean the server rolled back a work command.
    const workRequest = !homeChat && !sendOptions.attachmentDelivery &&
      (sendOptions.workDispatch || parseComposerCommands(msg).commands.includes('work') || msg.includes('beings://work/'));
    const reconcileWork = () => {
      pendingReply = null;
      stopCatchUpWatcher();
      options.onWorkUncertain?.(sendingScene.sceneId);
      addMessageNotice('尚未收到提交回执，请先到事项核对进度，避免重复派发。', localMessage);
      removeThinkingIndicator();
      tuiClear();
      finalizeSendCleanup();
    };
    try {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      res = await sendRequest({
        method: "POST",
        headers: { "Content-Type": "application/json", ...(location.protocol === "beings:" && sendingScene.sceneId ? { "X-Portal-Scene-Id": sendingScene.sceneId } : {}) },
        body: JSON.stringify(body),
        signal: sendController.signal,
      }, !sendOptions.attachmentDelivery && !homeChat && !workRequest, localMessage);
    } catch (e: any) {
      if (workRequest && e.name !== 'AbortError' && !lifetime.aborted) return reconcileWork();
      if (homeChat && e.name !== 'AbortError' && !lifetime.aborted) {
        removeThinkingIndicator(); tuiClear(); finalizeSendCleanup(); startCatchUpWatcher();
        return;
      }
      if (sendOptions.attachmentDelivery) {
        await sendOptions.attachmentDelivery('unknown');
        pendingReply = null; removeThinkingIndicator(); tuiClear();
      } else handleStreamError(e, msg, filesToSend, requestMessage, localMessage);
      finalizeSendCleanup();
      return;
    }

    sendOptions.onAdmission?.(res.ok);
    if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery(res.ok ? 'accepted' : res.status >= 500 ? 'unknown' : 'failed');
    clearFetchRetryStatus();
    if (workRequest && res.status >= 500) {
      await res.text().catch(() => '');
      return reconcileWork();
    }
    setStatus("thinking");

    if (res.status === 202 || (homeChat && (res.status === 204 || res.status >= 500))) {
      // Accepted is not completed: release the POST reader, retain this scene's run.
      res.body?.cancel().catch(() => {});
      pendingReply = { baseline: replyBaseline, submittedAt, requestMessageId: localMessage?.id, phase: res.status === 202 ? "queued" : "processing", diagnostics: {httpStatus: res.status}, autonomousOrigin: interruptedOrigin };
      removeThinkingIndicator();
      tuiClear();
      finalizeSendCleanup();
      startCatchUpWatcher();
      return;
    }

    if (!res.ok) {
      pendingReply = null;
      stopCatchUpWatcher();
      const error = await res.text().catch(() => '');
      if (!sendOptions.attachmentDelivery) addMessageNotice("⚠ " + (error.trim() || "服务暂时无法接收消息"), localMessage);
      setStatus("error");
      removeThinkingIndicator();
      tuiClear();
      finalizeSendCleanup();
      return;
    }

    if (pendingReply) pendingReply.diagnostics.httpStatus = res.status;
    await driveChatStream(res, msg, filesToSend, requestMessage, !!sendOptions.attachmentDelivery, localMessage);
  }

  async function driveChatStream(res: any, msg: any, filesToSend: any, requestMessage = msg, attachmentAccepted = false, requestBubble?: Message) {
    let handedOff = false;
    try {
      const result = await consumeChatStream(res);
      if (result.outcome === "done" && !result.handled && pendingReply) {
        // Reasoning/tool events are not a final reply. Every unresolved EOF
        // needs a bounded wait, retaining any newer splice request's baseline.
        removeThinkingIndicator();
        settleReplyBoundary('sse-eof');
      }
      if (result.outcome === "switch_to_replay") {
        handedOff = true;
        if (!result.handled) cutoverToReplay(result.streamId, result.localSeq);
      } else if (result.handled) {
        handedOff = true;
      }
      return result;
    } catch (e: any) {
      if (attachmentAccepted) {
        finalizePartialBubble();
        addMessageNotice('⚠ 回复连接中断，请刷新历史查看后续回复。', currentReplyBubble());
      }
      else handleStreamError(e, msg, filesToSend, requestMessage, requestBubble);
      return { outcome: "aborted", streamId: lastStreamId, localSeq: liveSeq };
    } finally {
      if (!handedOff) {
        options.finishRoutes?.();
        finalizeSendCleanup();
      }
    }
  }

  function finalizePartialBubble(completed = false) {
    cancelTextFrame();
    const visibleText = cleanContent(streamText, !completed);
    if (streamMessage && visibleText) {
      setMessageStreaming(streamMessage, false);
      updateMessage(streamMessage, visibleText);
    } else if (streamMessage) {
      removeMessage(streamMessage);
      streamMessage = null;
    } else if (completed && visibleText) {
      streamMessage = addMessage("being", visibleText);
      if (streamMessage && !replayingSettledReply) anchorRunToMessage(streamMessage);
    }
  }

  function currentReplyBubble(): Message | undefined {
    const message = streamMessage || progressBubbles.at(-1)?.message;
    if (message?.text && state.items.includes(message)) return message;
  }

  function handleStreamError(e: any, msg: any, filesToSend: any, requestMessage = msg, requestBubble?: Message) {
    pendingReply = null;
    stopCatchUpWatcher();
    clearFetchRetryStatus();
    removeThinkingIndicator();
    if (e.name === "AbortError") {
      const wasTimeout = streamWatchdogAborted;
      finalizePartialBubble();
      if (wasTimeout) {
        addTimeoutRetryMessage();
        setStatus("error");
      } else if (userStoppedStream) {
        // Advance the history cursor without duplicating the interrupted reply.
        noteStreamEcho();
        syncHistoryCursor();
        setStatus("connected");
      }
      tuiClear();
    } else if (e instanceof TypeError) {
      const sid = currentStreamId || lastStreamId;
      if (sid) {
        finalizePartialBubble();
        queueDisconnectRecovery(sid, liveSeq);
        tuiClear();
      } else {
        addNetworkFailureMessage(msg, filesToSend, requestMessage, requestBubble);
        setStatus("error");
        tuiClear();
      }
    } else {
      finalizePartialBubble();
      addMessageNotice("⚠ " + e.message, currentReplyBubble() || requestBubble);
      setStatus("error");
      tuiClear();
    }
    isStreaming = false;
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
      const r = await fetch(apiUrl(homeChat ? "/api/stream/active" : "/health"), {
        method: "GET",
        cache: "no-store",
        signal: timeoutSignal(6000),
      });
      if (!r.ok) throw new Error("health " + r.status);

      let commit = "";
      try {
        if (homeChat) await r.body?.cancel();
        else commit = (await r.text()).trim().split(/\s+/)[1] || "";
      } catch (_: any) {}
      const restarted = !!(serverCommit && commit && commit !== serverCommit);
      if (commit) serverCommit = commit;

      const wasDown = connState !== "online";
      healthBackoff = 0;
      if (!connectTime) connectTime = Date.now();
      setConnState("online");
      if (wasDown || restarted) {
        if (!homeChat) void refreshBeingStatus();
        // A recovery failure does not invalidate a successful health check.
        try {
          await options.recoverScenes?.({ restarted });
          await onReconnected({ restarted });
        } catch (err: any) {
          console.warn("onReconnected failed:", err);
        }
      }
    } catch (_: any) {
      setConnState(
        navigator.onLine === false
          ? "offline"
          : connState === "online"
            ? "degraded"
            : "reconnecting",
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
    if (
      visibilityState() === "hidden" &&
      connState === "online" &&
      !isStreaming
    )
      return;
    const base =
      connState === "online"
        ? HEALTH_OK_INTERVAL_MS
        : HEALTH_BACKOFF_MS[healthBackoff];
    healthTimer = setTimeout(() => checkHealth(), jitter(base));
  }

  async function onReconnected({ restarted = false } = {}) {
    void loadSbsState();
    if (restarted) {
      console.warn(
        "server restarted (commit changed), abandoning in-flight stream",
      );
      abandonLiveStream();
      await reconcileHistory({ full: true });
      return;
    }

    if (pendingRecovery) {
      const action = await runPendingRecovery();
      if (action === "cutover" || action === "recovered") return;
    }

    const sid = currentStreamId || lastStreamId;
    if (isStreaming && sid) {
      const epoch = writerEpoch, seq = liveSeq, request = chatRequestRevision;
      const p = await probeStream(sid, seq);
      // Replay may finish or a newer reader may take over while this query is
      // in flight. A late "finished" verdict must not reopen the old run with
      // its already completed tool entries.
      if (lifetime.aborted || !isStreaming || writerEpoch !== epoch || liveSeq !== seq ||
          chatRequestRevision !== request || (currentStreamId || lastStreamId) !== sid) return;
      await applyProbeVerdict(p, sid, seq);
      return;
    }

    if (!options.historyOwner?.() && !isStreaming && !activeStreamPollTimer) await checkActiveStream();
    if (!isStreaming) await reconcileHistory();
  }

  function abandonLiveStream() {
    if (activeStreamPollTimer) {
      clearTimeout(activeStreamPollTimer);
      activeStreamPollTimer = null;
    }
    try {
      currentAbortController?.abort();
    } catch (_: any) {}
    currentAbortController = null;
    externalCutover = null;
    writerEpoch++;
    pendingRecovery = null;
    if (currentStreamId) lastStreamId = currentStreamId;
    currentStreamId = null;
    isStreaming = false;
    streamMessage = null;
    streamText = "";
    streamReplyPrefix = "";
    progressBubbles = [];
    removeThinkingIndicator();
    tuiClear();
    clearTuiHint();
    setStatus("connected");
    updateSendButton();
  }

  let lastRefreshAt = 0;
  async function refreshOnRegainedAttention() {
    const now = Date.now();
    if (now - lastRefreshAt < 1500) return;
    lastRefreshAt = now;
    void loadSbsState();
    if (isStreaming || pendingRecovery) return;
    await reconcileHistory();
    if (!isStreaming) await checkActiveStream();
  }

  function installLifecycleHooks() {
    listen(globalThis.document, "visibilitychange", () => {
      if (visibilityState() !== "visible") {
        clearTimeout(healthTimer);
        return;
      }
      healthBackoff = 0;
      checkHealth({ force: true });
      refreshOnRegainedAttention().catch((err) =>
        console.warn("refresh on visible failed:", err),
      );
    });
    listen(globalThis.window, "online", () => {
      healthBackoff = 0;
      if (connState === "offline") setConnState("reconnecting");
      checkHealth({ force: true });
    });
    listen(globalThis.window, "offline", () => setConnState("offline"));
    listen(globalThis.window, "pageshow", (e: any) => {
      // Safari can restore a cached page without a visibility event.
      if (e.persisted) {
        healthBackoff = 0;
        checkHealth({ force: true });
      }
    });
    listen(globalThis.window, "focus", () => {
      if (connState !== "online") checkHealth({ force: true });
      refreshOnRegainedAttention().catch((err) =>
        console.warn("refresh on focus failed:", err),
      );
    });
  }

  function updateSendButton() {
    state.streaming = isStreaming;
    updateRun();
    changed();
  }

  let stopNotice: { streamId: string | null; message: any } | undefined;
  let stopAttempt: { request: number; at: number; historyFloor: number; run: any; confirmed: boolean; confirm: () => void } | undefined;
  function acceptStopMarker(marker: any) {
    const attempt = stopAttempt;
    if (!attempt || lifetime.aborted || attempt.request !== chatRequestRevision || !marker.stopMarker ||
        !marker.historySeq || marker.historySeq <= attempt.historyFloor ||
        !Number.isFinite(marker.createdAt) || marker.createdAt < Math.floor(attempt.at / 1000) * 1000 ||
        !echoScenesMatch(marker, attempt.run || state.currentScene)) return;
    // Only a durable interruption marker acknowledges a stop whose HTTP receipt
    // was lost. A partial reply or an ordinary message_stop is not confirmation.
    if (attempt.run) attempt.run.stopHistorySeq = marker.historySeq;
    attempt.confirm();
    changed();
  }
  async function stopCurrentTurn() {
    if (!isStreaming || state.stopping) return;
    const targetStreamId = currentStreamId;
    const targetReader = currentAbortController;
    const targetRequest = chatRequestRevision;
    const targetRun = currentRun;
    const markStoppedRun = () => {
      if (!targetRun || !state.items.includes(targetRun)) return;
      targetRun.end = targetRun.end || Date.now();
      targetRun.outcome = 'stopped';
      targetRun.status = 'stopped';
      targetRun.label = targetStreamId ? '已停止' : '已取消等待';
      targetRun.hint = '';
      targetRun.waitingForReply = false;
    };
    const sameTurn = () => !lifetime.aborted && isStreaming && chatRequestRevision === targetRequest && (targetStreamId
      ? currentStreamId === targetStreamId
      : !currentStreamId && currentAbortController === targetReader && chatRequestRevision === targetRequest);
    const attempt = { request: targetRequest, at: Date.now(), historyFloor: lastHistorySeq, run: targetRun, confirmed: false, confirm: () => {} };
    attempt.confirm = () => {
      if (attempt.confirmed) return;
      attempt.confirmed = true;
      if (stopNotice && stopNotice.streamId === targetStreamId) {
        removeMessage(stopNotice.message);
        stopNotice = undefined;
      }
      // A late acknowledgement must not abort a newer reader/turn.
      const endedTarget = !lifetime.aborted && targetStreamId && !isStreaming &&
        chatRequestRevision === targetRequest && currentRun === targetRun;
      if (!sameTurn() && !endedTarget) {
        // Servers may close SSE before delivering the HTTP stop receipt. Update
        // only the captured run, even if another turn is already streaming.
        if (!lifetime.aborted && targetStreamId && targetRun?.end && targetRun.outcome === 'done' && state.items.includes(targetRun)) {
          markStoppedRun();
        }
        return;
      }
      userStoppedStream = true;
      pendingReply = null;
      stopCatchUpWatcher();
      pendingRecovery = null;
      clearTuiHint();
      if (activeStreamPollTimer) {
        clearTimeout(activeStreamPollTimer);
        activeStreamPollTimer = null;
      }
      if (currentAbortController) currentAbortController.abort();
      else {
        finalizePartialBubble();
        isStreaming = false;
        tuiDone();
        updateSendButton();
      }
      markStoppedRun();
      if (!targetStreamId) {
        addMessage("system", "已取消本次等待；尚未取得执行标识，服务端是否已接收消息仍待核对。");
      }
      changed();
    };
    stopAttempt = attempt;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    state.stopping = true;
    changed();
    try {
      if (targetStreamId) {
        const response = await fetch(apiUrl("/api/stop"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ stream_id: targetStreamId }),
          signal: controller.signal,
        });
        // 202 is only admission, not confirmation. Keep observing the live turn.
        if (!response.ok || response.status === 202) {
          await response.body?.cancel();
          throw new Error('Stop not confirmed');
        }
        if (response.status !== 204) {
          const rawReceipt = await response.text();
          traceNetwork('stop-response', {contentType: response.headers.get('content-type'), length: rawReceipt.length});
          // Deployed Heart returns an empty 200 after stopping the breath.
          // JSON receipts still require an explicit positive acknowledgement;
          // a 202 or an arbitrary non-JSON body must never imply success.
          if (rawReceipt.trim() || response.status !== 200) {
            const receipt = JSON.parse(rawReceipt);
            if (!receipt || (receipt.ok !== true && receipt.stopped !== true) || receipt.ok === false || receipt.stopped === false ||
                (receipt.stream_id && receipt.stream_id !== targetStreamId)) throw new Error('Invalid stop receipt');
          }
        }
      }
      attempt.confirm();
    } catch {
      for (const item of state.items) if (item.kind === "separator" && item.stopMarker) acceptStopMarker(item);
      if (!attempt.confirmed && sameTurn()) {
        const notice = stopNotice && stopNotice.streamId === targetStreamId ? stopNotice.message
          : addMessageNotice("停止尚未确认，仍在接收回复", currentReplyBubble());
        stopNotice = { streamId: targetStreamId, message: notice };
        notice.notice = "stop";
        notice.statusRunId = targetRun?.id;
        notice.retryLabel = "再次停止";
        notice.retry = async () => {
          if (sameTurn()) await stopCurrentTurn();
          else { notice.retry = undefined; notice.text = "本轮处理已结束，无需再次停止。"; changed(); }
        };
      }
    } finally {
      clearTimeout(timeout);
      state.stopping = false;
      changed();
    }
  }

  function resetMessages() {
    // Delivery and history acknowledgement are separate: a dequeued user
    // bubble must survive until its persisted row can take over its identity.
    state.items = state.items.filter((item: any) => item.queued ||
      (item.kind === "message" && item.role === "user" && !item.historySeq));
    localEchoes = localEchoes.filter(echo => state.items.includes(echo.message));
    currentRun = null;
    state.thinking = false;
    lastRole = null;
    lastSceneId = undefined;
    lastMessageTime = null;
    state.resetScroll++;
    changed();
  }

  let lastHistorySeq = 0;
  let reconcileInFlight: any = null;
  const cacheEndpoint = location.protocol === "beings:"
    ? params.get("chat_cache_scope") || params.get("history_scope") || ""
    : params.get("history_scope") || API_URL;
  const historyCache = new HistoryCache(cacheEndpoint);
  let historyCacheSeeded = false;
  let historyCachePending: any[] = [];
  const recentHistory = new Map<number, any>();
  function cacheHistory(messages: HistoryMessage[], cursor: number) {
    const sources = new Map<number, boolean>();
    for (const item of state.items as ChatItem[]) {
      if (item.kind === 'message' && item.historySeq && item.proactive !== undefined)
        sources.set(item.historySeq, item.proactive);
    }
    messages = messages.map(row => {
      const proactive = sources.get(row.seq);
      return proactive === undefined ? row : { ...row, proactive };
    });
    for (const message of messages) recentHistory.set(Number(message.seq), message);
    while (recentHistory.size > 1000) recentHistory.delete(recentHistory.keys().next().value!);
    if (lifetime.aborted) return;
    options.onHistoryRows?.(messages);
    if (!historyCacheSeeded) {
      if (historyCachePending.length >= 200) historyCachePending.shift();
      historyCachePending.push({ messages, cursor });
      return;
    }
    void historyCache.write(messages, cursor);
    for (const batch of historyCachePending) void historyCache.write(batch.messages, batch.cursor);
    historyCachePending = [];
  }

  // Local echoes waiting for their history sequence.
  let localEchoes: any[] = [];
  const ECHO_SCENE_FALLBACK_MS = 2 * 60 * 1000;
  function normalizeEcho(text: any, role = "being") {
    const body = visibleMessageText(role, text || "");
    return role === "user" ? body.replace(/\r\n/g, "\n") : body.replace(/\s+/g, " ").trim();
  }
  function echoScene(echo: any) {
    return echo.message || echo.scene || {};
  }
  function echoTimesMatch(message: any, history: any) {
    const localTime = Number(message?.createdAt);
    const historyTime = Number(history?.createdAt);
    return !Number.isFinite(localTime) || !Number.isFinite(historyTime) ||
      Math.abs(localTime - historyTime) <= ECHO_SCENE_FALLBACK_MS;
  }
  // A persistence acknowledgement identifies a row, not the whole breath.
  // Ambiguous progress boundaries deliberately retain the legacy text fallback.
  function acceptPersisted(data: any) {
    const p = data.persisted;
    if (!p || p.kind !== "self" || !Number.isSafeInteger(p.seq) || p.seq <= 0 ||
        typeof p.stream_id !== "string" || !p.stream_id ||
        !["final", "act_talk", "partial"].includes(p.from) || handledPersisted.has(p.seq)) return;
    if (currentStreamId && currentStreamId !== p.stream_id) return;
    const progress = progressBubbles.filter(({ message }) =>
      (!message.historySeq || message.historySeq === p.seq) && state.items.includes(message));
    const current = streamMessage && (!streamMessage.historySeq || streamMessage.historySeq === p.seq) ? streamMessage : null;
    const fragments = [...progress, ...(current ? [{ message: current, text: streamText }] : [])];
    // Process speech and yielded partials can persist several tool-separated
    // fragments together, even when the last event already released the bubble.
    // Keep the exact raw fragments until history verifies this seq's coverage.
    if ((p.from !== "final" || !current) && fragments.length > 1) {
      registerPersistedGroup(fragments, p);
      rememberPersisted(p.seq);
      return;
    }
    const candidates = p.from === "final" && current ? [current] : fragments.map(fragment => fragment.message);
    if (candidates.length !== 1) return;
    const message = candidates[0];
    message.persistedFrom = p.from;
    message.persistedStreamId = p.stream_id;
    message.interim = p.from !== "final";
    bindPersisted(message, p.seq);
    // Some final rows cover all speech around tools; others contain only the
    // last fragment. Keep the tail binding, but let the exact durable row verify
    // whole-reply coverage before removing any earlier, unpersisted fragments.
    if (p.from === "final" && fragments.length > 1) registerPersistedGroup(fragments, p);
    rememberPersisted(p.seq);
  }
  function rememberPersisted(seq: number) {
    handledPersisted.add(seq);
    while (handledPersisted.size > 1000) handledPersisted.delete(handledPersisted.values().next().value!);
  }
  function registerPersistedGroup(fragments: SpeechFragment[], persisted: any): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.registerPersistedGroup(fragments, persisted);
    pendingPersistedGroups.set(persisted.seq, { fragments, persisted });
    while (pendingPersistedGroups.size > 40) pendingPersistedGroups.delete(pendingPersistedGroups.keys().next().value!);
    // History may already have advanced past this seq, including rows skipped
    // while the scene was live. Resolve now rather than waiting for another page.
    const existing = state.items.find((item): item is Message => item.kind === "message" && item.historySeq === persisted.seq);
    const row = recentHistory.get(persisted.seq) || (existing && {
      seq: persisted.seq, role: "assistant", content: existing.text,
    });
    if (row) mergePersistedHistory(row);
  }
  function persistedGroupTextMatches(fragments: SpeechFragment[], content: string) {
    const body = normalizeEcho(content);
    const texts = fragments.map(fragment => normalizeEcho(fragment.text));
    if (!texts.length || texts.some(text => !text)) return false;
    // Active-stream replay can start halfway through a reply (even halfway
    // through its first visible paragraph). The acknowledgement already pins
    // this group to one durable seq: verify the visible suffix, not an absent
    // prefix. Still require every fragment, in order, through the end of the row.
    for (let start = body.indexOf(texts[0]); start >= 0; start = body.indexOf(texts[0], start + 1)) {
      let remaining = body.slice(start);
      let matches = true;
      for (const text of texts) {
        remaining = remaining.trimStart();
        if (!remaining.startsWith(text)) { matches = false; break; }
        remaining = remaining.slice(text.length);
      }
      if (matches && !remaining.trim()) return true;
    }
    return false;
  }
  function resolvePersistedGroup(row: any) {
    const group = pendingPersistedGroups.get(Number(row.seq));
    if (!group || row.role === "user") return;
    const { fragments, persisted } = group;
    // Do not erase independently persisted speech, other scenes, or a group
    // whose boundaries cannot be confirmed from this exact history row.
    if (fragments.some(({ message }) => !state.items.includes(message) ||
        (message.historySeq && message.historySeq !== persisted.seq)) ||
        !persistedGroupTextMatches(fragments, row.content)) return;
    pendingPersistedGroups.delete(persisted.seq);
    const first = fragments[0].message;
    const members = new Set(fragments.map(fragment => fragment.message));
    const fragmentIds = new Set(fragments.map(fragment => fragment.message.id));
    moveMessageReferences(fragmentIds, first.id);
    for (const message of members) {
      // Detached references can still be touched by the pending animation/stop;
      // give them their identity too so they cannot register another local echo.
      message.historySeq = persisted.seq;
      message.persistedStreamId = persisted.stream_id;
      message.persistedFrom = persisted.from;
      message.interim = persisted.from !== 'final';
      message.streaming = false;
    }
    state.items = state.items.filter((item: any) => item === first ||
      (!members.has(item) && item.historySeq !== persisted.seq));
    localEchoes = localEchoes.filter(echo => !members.has(echo.message));
  }
  function bindPersisted(message: any, seq: number): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.bindPersisted(message, seq);
    const existing = state.items.find((item): item is Message => item !== message && item.kind === "message" && item.historySeq === seq);
    message.historySeq = seq;
    if (existing) {
      moveMessageReferences(new Set([existing.id]), message.id);
      state.items = state.items.filter((item: any) => item !== existing);
    }
    const row = recentHistory.get(seq);
    if (row) {
      mergePersistedHistory(row);
      if (message.proactive !== undefined && row.proactive !== message.proactive) cacheHistory([row], lastHistorySeq);
    }
    else if (existing) {
      applyHistoryIdentity(message, existing);
      message.persistedText = existing.text;
      if (!message.streaming) {
        message.text = existing.text;
        if (message.role === 'user') options.onUserTextChanged(message);
      }
    }
    localEchoes = localEchoes.filter(echo => echo.message !== message && echo.message !== existing);
    orderHistoryItem(message);
    changed();
  }
  function mergePersistedHistory(row: any) {
    resolvePersistedGroup(row);
    const message = state.items.find((item): item is Message => item.kind === "message" &&
      item.historySeq === Number(row.seq) && item.role === (row.role === "user" ? "user" : "being"));
    if (!message) return false;
    applyHistoryIdentity(message, historyIdentity(row));
    message.historyContentError = row.role !== 'user' && !row.content.trim() && !message.text.trim();
    if (row.content.trim()) {
      message.persistedText = visibleMessageText(row.role, row.content);
      if (!message.streaming && message.text !== message.persistedText) {
        message.text = message.persistedText;
        if (message.role === 'user') options.onUserTextChanged(message);
      }
    }
    changed();
    return true;
  }
  function historyEchoFor(role: any, texts: string[], scene: any, message: any) {
    // A previous reply may have identical text. Only a row added after this
    // live fragment can be its history echo; never steal an older reply's row.
    const localIndex = state.items.indexOf(message);
    const candidates = state.items.map((item: any, index: any) => ({ item, index })).filter(({ item, index }: any) =>
      index > localIndex && item !== message && item.kind === "message" && item.historySeq && !item.persistedStreamId &&
      item.role === role && texts.includes(normalizeEcho(item.text, role)));
    const exact = [...candidates].reverse().find(({ item }: any) => echoScenesMatch(item, message || scene));
    if (exact) return exact.item;
    if (role !== "being" || !message) return null;

    // A server can assign the canonical scene id while a reply is still live.
    // Only relax scene matching for the one persisted row appended after this
    // exact recent bubble; never collapse arbitrary equal text across scenes.
    const fallback = candidates.filter(({ item, index }: any) =>
      index > localIndex && echoTimesMatch(message, item));
    return fallback.length === 1 ? fallback[0].item : null;
  }
  function noteLocalEcho(role: any, text: any, scene: any = state.activeScene, localMessage: any = null, aliases: string[] = []): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.noteLocalEcho(role, text, scene, localMessage, aliases);
    if (localMessage?.historySeq) return;
    const t = normalizeEcho(text, role);
    if (!t) return;
    const texts = [t, ...aliases.map(alias => normalizeEcho(alias, role)).filter(Boolean)];
    const message = localMessage || [...state.items].reverse().find(item => item.kind === "message" && item.role === role && item.sceneId === scene.sceneId && normalizeEcho(item.text, role) === t);
    // History can win the race against message_stop. In that order the normal
    // history -> local echo matcher has not been registered yet, so reconcile
    // the already-rendered persisted row back into the live bubble here.
    const history = historyEchoFor(role, texts, scene, message);
    if (history && message) {
      applyHistoryIdentity(message, history);
      moveMessageReferences(new Set([history.id]), message.id);
      state.items = state.items.filter((item: any) => item !== history);
      changed();
      return;
    }
    localEchoes.push({ role, texts, scene: { ...scene }, message, notedAt: Date.now(), historyFloor: lastHistorySeq });
    if (localEchoes.length > 40) localEchoes.shift();
  }
  function moveMessageReferences(from: Set<string>, to: string) {
    for (const item of state.items as ChatItem[]) {
      if (item.kind === 'run' && item.progressMessageId && from.has(item.progressMessageId)) {
        item.progressMessageId = to;
      } else if (item.kind === 'message' && item.statusMessageId && from.has(item.statusMessageId)) {
        item.statusMessageId = to;
      }
    }
  }
  function echoScenesMatch(a: any = {}, b: any = {}) {
    if (!a.sceneId || !b.sceneId || a.sceneId === b.sceneId) return true;
    return a.legacySceneId === b.sceneId || b.legacySceneId === a.sceneId;
  }
  function applyHistoryIdentity(message: any, history: any) {
    if (!message || !history) return;
    if (message.proactive === undefined && typeof history.proactive === 'boolean') message.proactive = history.proactive;
    if (history.historySeq) message.historySeq = history.historySeq;
    if (history.connectorRecords) {
      const records = new Map<string, ChatConnectorRecord>();
      for (const record of history.connectorRecords) records.set(record.key, record);
      for (const record of message.connectorRecords ?? []) records.set(record.key, record);
      message.connectorRecords = [...records.values()];
    }
    if (history.persistedFrom) {
      message.persistedFrom = history.persistedFrom;
      message.interim = history.persistedFrom !== 'final';
    }
    if (history.timestamp) message.timestamp = history.timestamp;
    if (Number.isFinite(history.createdAt)) message.createdAt = history.createdAt;
    // Keep the live canonical scene when the server row uses its known legacy
    // alias. A missing live scene can safely adopt the persisted one.
    if (!message.sceneId && history.sceneId) {
      message.sceneId = history.sceneId;
      message.sceneLabel = history.sceneLabel;
    } else if (message.sceneId && history.sceneId && message.sceneId !== history.sceneId && !message.legacySceneId) {
      message.legacySceneId = history.sceneId;
    }
    orderHistoryItem(message);
  }
  function orderHistoryItem(message: ChatItem & { historySeq?: number }) {
    const items: (ChatItem & { historySeq?: number })[] = state.items;
    let index = items.indexOf(message);
    if (index < 0 || !message.historySeq) return;
    const seq = message.historySeq;
    function previousHistoryIndex(before: number) {
      for (let i = before - 1; i >= 0; i--) {
        const previousSeq = items[i].historySeq;
        if (previousSeq && previousSeq < seq) return i;
      }
      return -1;
    }
    // History seq remains authoritative for persisted items.
    const misplaced = items.some((item, i) => item.historySeq &&
      (i < index ? item.historySeq > seq : i > index && item.historySeq < seq));
    if (misplaced) {
      items.splice(index, 1);
      const next = items.findIndex(item => item.historySeq && item.historySeq > seq);
      index = next >= 0 ? next : previousHistoryIndex(items.length) + 1;
      items.splice(index, 0, message);
    }

    // Weixin uses a scene per inbound turn. Live activity for that scene can
    // arrive before its user history row, even after the run has finished.
    if (message.kind === "message" && message.role === "user" && message.sceneId?.startsWith("wx-turn-")) {
      const activity = items.findIndex((item, i) => i < index && item.sceneId === message.sceneId &&
        (item.kind === "run" || (item.kind === "message" && item.role === "being")));
      if (activity < 0) return;
      const previous = previousHistoryIndex(index);
      const target = Math.max(activity, previous + 1);
      if (target < index) {
        items.splice(index, 1);
        items.splice(target, 0, message);
      }
    }
  }
  function consumeLocalEcho(role: any, text: any, scene: any, history: any) {
    if (role === 'user') {
      const body = visibleMessageText(role, text || '');
      const ids = messageReferences(body);
      if (ids.length) {
        const matching = state.items.filter((item): item is Message => item.kind === 'message' && item.role === 'user' && !item.historySeq &&
          !!item.attachmentViews?.some(view => ids.includes(view.message_id)));
        if (matching.length) {
          const item = matching[0]; item.text = body; item.queued = false;
          options.onUserTextChanged(item);
          const views = new Map(matching.flatMap(m => m.attachmentViews || []).map(view => [view.message_id, view]));
          item.attachmentViews = ids.flatMap(id => views.get(id) ?? []);
          applyHistoryIdentity(item, history);
          state.items = state.items.filter((other: any) => other === item || !matching.includes(other));
          changed(); return true;
        }
      }
    }
    const t = normalizeEcho(text, role);
    if (!t) return false;
    const candidates = localEchoes.map((echo, index) => ({ echo, index })).filter(({ echo }) =>
      !echo.message?.historySeq && state.items.includes(echo.message) && echo.role === role && echo.texts.includes(t) &&
      // Full rebuilds also revisit old identical user text. It cannot confirm a
      // submission made after that history cursor was already observed.
      (role !== "user" || !history.historySeq || history.historySeq > echo.historyFloor));
    // A progress update and the final answer can legitimately have equal text.
    candidates.sort((a, b) => Number(!!a.echo.message?.interim) - Number(!!b.echo.message?.interim));
    const exact = candidates.find(({ echo }) => echoScenesMatch(scene, echoScene(echo)));
    let match = exact;
    if (!match && role === "being") {
      const fallback = candidates.filter(({ echo }) =>
        echo.message && !echo.message.historySeq &&
        Date.now() - echo.notedAt <= ECHO_SCENE_FALLBACK_MS &&
        echoTimesMatch(echo.message, history));
      if (fallback.length === 1) match = fallback[0];
    }
    if (!match) return false;
    const { echo, index } = match;
    if (echo.message) {
      if (scene.sceneId && !echo.message.sceneId) Object.assign(echo.message, scene);
      applyHistoryIdentity(echo.message, history);
      changed();
    }
    localEchoes.splice(index, 1);
    return true;
  }

  function historyIdentity(message: any, scene = messageScene(message)) {
    const time = message.at ? new Date(message.at).getTime() : undefined;
    return {
      ...scene,
      proactive: message.proactive,
      interim: message.from === "partial" || message.from === "act_talk",
      persistedFrom: ["final", "partial", "act_talk"].includes(message.from) ? message.from : undefined,
      historySeq: Number(message.seq) || undefined,
      connectorRecords: message.connectorRecords,
      timestamp: formatHistoryTime(message.at),
      createdAt: Number.isFinite(time) ? time : undefined,
    };
  }

  function addHistoryMessage(message: any) {
    if (message.role !== 'user' && !message.content.trim()) {
      insertCachedHistory([message]);
      return;
    }
    const scene = messageScene(message);
    const rendered = addMessage(
      message.role === "user" ? "user" : "being",
      message.content,
      false,
      formatHistoryTime(message.at),
      message.at,
      scene,
    );
    if (rendered) applyHistoryIdentity(rendered, historyIdentity(message, scene));
    return rendered;
  }

  async function restoreSceneHistory(scene: MessageScene) {
    if (!scene.sceneId || !historyCacheSeeded || lifetime.aborted) return;
    const ids = [scene.sceneId, ...(!scene.strict && scene.legacySceneId ? [scene.legacySceneId] : [])];
    const cached = (await Promise.all(ids.map(id => historyCache.readScene(id,60)))).flat().sort((a, b) => a.seq - b.seq);
    if (lifetime.aborted) return;
    insertCachedHistory(cached);
  }

  function insertCachedHistory(cached: any[]) {
    const present = new Set(state.items.map((item: any) => item.historySeq).filter(Boolean));
    let added = false;
    for (const message of normalizeHistoryRows(cached, true)) {
      // Cache rows can fill gaps anywhere in the timeline. Preserve live bubbles
      // using the same identity/echo reconciliation as network history.
      if (present.has(message.seq)) {
        if (!isHistoryMarker(message)) mergePersistedHistory(message);
        continue;
      }
      const identity = historyIdentity(message);
      if (isHistoryMarker(message) && mergeContinuationMarker(message.content, identity)) continue;
      const role = message.role === "user" ? "user" : "being";
      if (!isHistoryMarker(message) && (mergePersistedHistory(message) ||
          consumeLocalEcho(role, message.content, messageScene(message), identity))) continue;
      const text = isHistoryMarker(message)
        ? `· ${breathMarkerLabel(message.content)} · ${identity.timestamp} ·`
        : visibleMessageText(role, message.content);
      const historyContentError = !isHistoryMarker(message) && role === 'being' && !message.content.trim();
      if (!text && !historyContentError) continue;
      const item: ChatItem = isHistoryMarker(message)
        ? { ...identity, kind: "separator", id: `marker-${options.nextId()}`, marker: true, handoffMarker: /^\[breath (?:yielded|superseded)/i.test(message.content || ''), stopMarker: /^\[breath interrupted/i.test(message.content || ''), text }
        : { ...identity, kind: "message", id: `message-${options.nextId()}`, role, text, historyContentError,
            streaming: false, label: role === "user" ? "you" : state.name, consecutive: false };
      // Insert old records in sequence order without rebuilding live bubbles,
      // moving their tool runs, or changing the current stream's grouping state.
      const index = state.items.findIndex((existing: any) => existing.historySeq
        ? existing.historySeq > message.seq
        : existing.kind !== "separator" && (!identity.createdAt ||
            (existing.createdAt ?? existing.start ?? Infinity) >= identity.createdAt));
      state.items.splice(index < 0 ? state.items.length : index, 0, item);
      orderHistoryItem(item);
      if ('stopMarker' in item && item.stopMarker) options.onStopMarker?.(item);
      options.restoredHistory?.add(item);
      present.add(message.seq);
      added = true;
    }
    if (added) changed();
  }

  // Publish one coherent snapshot. The view windows the DOM itself; publishing
  // ten rows per frame made it anchor to an incomplete first page and flash.
  async function renderHistoryBatched(messages: any[]) {
    if (!messages?.length || lifetime.aborted) return;
    insertCachedHistory(messages);
    state.items.push({ kind: "separator", id: `gap-${options.nextId()}`, text: "· · ·" });
    changed();
  }

  function reconcileHistory(opts: {full?: boolean; preserve?: boolean} = {}): Promise<number> {
    // Ordinary refreshes must retain pending runs even before the first history seq.
    opts = { ...opts, preserve: opts.preserve ?? !opts.full };
    const owner = options.historyOwner?.();
    if (owner) return owner.reconcileHistory({ ...opts, preserve: true });
    if (reconcileInFlight) return reconcileInFlight;
    reconcileInFlight = reconcileHistoryOnce(opts).finally(() => {
      reconcileInFlight = null;
    });
    return reconcileInFlight;
  }

  async function refreshHistory(): Promise<void> {
    const owner = options.historyOwner?.();
    if (owner) return owner.refreshHistory();
    // Wait for older reads instead of reusing them, so a later call still
    // observes the latest shared cursor. Scope changes filter locally and
    // must not go through this path.
    while (reconcileInFlight || cursorSyncInFlight) {
      await Promise.all([reconcileInFlight, cursorSyncInFlight]);
    }
    if (!lifetime.aborted) await reconcileHistory({ preserve: true });
  }

  async function fetchHistory(incremental: any, prefetched = null) {
    let cursor = lastHistorySeq;
    const limit = historyLimit();
    const messages = [];
    while (!lifetime.aborted) {
      const path = `/api/history?limit=${limit}${incremental ? `&after=${cursor}` : ''}`;
      let data;
      try {
        const res = prefetched || await fetch(apiUrl(path), { cache: "no-store", signal: timeoutSignal(8000) });
        prefetched = null;
        if (!res.ok) return messages.length ? normalizeHistoryRows(messages, true) : null;
        data = res.status === 204 ? { messages: [] } : await res.json();
      } catch (error) {
        // Retain successfully fetched pages if a later page loses connection.
        if (messages.length) return normalizeHistoryRows(messages, true);
        throw error;
      }
      const page = await historyCache.merge(normalizeHistoryRows(data.messages));
      // Keep overlap too: a cursor says where to request next, not which rows
      // the local cache contains (old versions may have left holes).
      messages.push(...page);
      const next = Math.max(cursor, ...page.map((m: any) => Number(m.seq) || 0));
      // Servers that ignore after= cannot cause an endless pagination loop.
      // The server may cap a page below the requested limit. Continue until
      // the cursor stops advancing so a larger preference cannot skip a gap.
      if (!incremental || next <= cursor) return normalizeHistoryRows(messages, true);
      cursor = next;
    }
    return null;
  }

  async function reconcileHistoryOnce({ full = false, preserve = false } = {}) {
    preserve = preserve || state.items.some((item: {kind:string;historySeq?:number}) => item.kind === "message" && !!item.historySeq);
    try {
      let hydrated = false;
      // The shell can select/refresh a scene before start() finishes reading
      // the outbox. That request uses preserve=true and may own the shared
      // reconciliation. Cache hydration must not depend on which caller wins.
      if (!historyCacheSeeded || (!preserve && (full || lastHistorySeq === 0))) {
        const cached = await historyCache.read(60);
        if (lifetime.aborted) return 0;
        if (cached) {
          if (!preserve) resetMessages();
          await renderHistoryBatched(cached.messages);
          lastHistorySeq = Math.max(lastHistorySeq, cached.lastSeq);
          historyCacheSeeded = true;
          hydrated = true;
          if (state.historyScope === "current") await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
          // A larger initial page can recover older rows not yet cached. Do not
          // advance the saved cursor: after= must still fill any offline gap.
          // Render the cache first so a slow network cannot hide offline history.
          const recent = await takePrefetch('history');
          try {
            if (recent?.ok) {
              const data = await recent.json();
              const older = await historyCache.merge(normalizeHistoryRows(data.messages).filter(m => m.seq <= cached.lastSeq));
              if (older.length) {
                await historyCache.write(older, cached.lastSeq);
                if (!lifetime.aborted) insertCachedHistory(older.sort((a: any, b: any) => a.seq - b.seq));
              }
            } else await recent?.body?.cancel();
          } catch { /* A failed recent-page read must not hide cached history. */ }
          if (lifetime.aborted) return 0;
        }
      }
      if (!hydrated && state.historyScope === "current") await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
      const incremental = hydrated || (!full && lastHistorySeq > 0);
      // A cached cursor needs after=, not only the prefetched latest page:
      // an offline gap may contain more than one page of messages.
      if (hydrated) {
        prefetch.history?.then((res: any) => res.body?.cancel()).catch(() => {});
        delete prefetch.history;
      }
      const msgs = await fetchHistory(incremental, await takePrefetch("history"));
      if (!msgs) {
        if (!lifetime.aborted && !state.historyLoadFailed) { state.historyLoadFailed = true; changed(); }
        return 0;
      }
      let added = 0;
      let toCache = [];
      if (lifetime.aborted) return 0;

      if (!incremental && !preserve) {
        resetMessages();
        toCache = msgs;
        await renderHistoryBatched(toCache);
        added = toCache.length;
      } else {
        if (cursorSyncInFlight) await cursorSyncInFlight;
        const fresh = msgs.filter((m) => (Number(m.seq) || 0) > lastHistorySeq);
        insertCachedHistory(msgs.filter(m => m.seq <= lastHistorySeq));
        toCache = msgs;
        for (const m of fresh) {
          if (isHistoryMarker(m)) {
            addBreathMarker(m.content, formatHistoryTime(m.at), historyIdentity(m));
            added++;
            continue;
          }
          const role = m.role === "user" ? "user" : "being";
          const scene = messageScene(m);
          if (mergePersistedHistory(m) || consumeLocalEcho(role, m.content, scene, historyIdentity(m, scene))) continue;
          addHistoryMessage(m);
          added++;
        }
        if (added) changed();
      }

      if (msgs.length) {
        lastHistorySeq = Math.max(
          lastHistorySeq,
          ...msgs.map((m) => Number(m.seq) || 0),
        );
      }
      if (!incremental) historyCacheSeeded = true;
      cacheHistory(toCache, lastHistorySeq);
      if (state.historyLoadFailed) { state.historyLoadFailed = false; changed(); }
      return added;
    } catch (e: any) {
      console.warn("reconcileHistory failed:", e);
      if (!lifetime.aborted && !state.historyLoadFailed) { state.historyLoadFailed = true; changed(); }
      return 0;
    }
  }

  // Reconcile persisted local echoes and retain simultaneous messages from other scenes.
  let cursorSyncInFlight: any = null;
  function syncHistoryCursor(): Promise<void> {
    const owner = options.historyOwner?.();
    if (owner) return owner.syncHistoryCursor();
    // Serialize metadata/reply syncs: a second stop must still fetch history
    // after an earlier in-flight metadata request completes.
    const pending = (cursorSyncInFlight || Promise.resolve()).then(syncHistoryCursorOnce);
    cursorSyncInFlight = pending;
    void pending.finally(() => {
      if (cursorSyncInFlight === pending) cursorSyncInFlight = null;
    });
    return pending;
  }
  async function syncHistoryCursorOnce() {
    if (lifetime.aborted) return;
    try {
      const msgs = await fetchHistory(lastHistorySeq > 0 && historyCacheSeeded);
      if (!msgs) return;
      if (lifetime.aborted) return;
      if (msgs.length) {
        const fresh = msgs.filter(m => (Number(m.seq) || 0) > lastHistorySeq);
        insertCachedHistory(msgs.filter(m => m.seq <= lastHistorySeq));
        lastHistorySeq = Math.max(
          lastHistorySeq,
          ...msgs.map((m) => Number(m.seq) || 0),
        );
        for (const m of fresh) {
          const scene = messageScene(m);
          if (isHistoryMarker(m)) addBreathMarker(m.content, formatHistoryTime(m.at), historyIdentity(m));
          else {
            const role = m.role === "user" ? "user" : "being";
            // Only an exact persisted identity or a matched local echo can consume
            // history. A live scene may also contain older, unseen replies.
            if (!mergePersistedHistory(m) && !consumeLocalEcho(role, m.content, scene, historyIdentity(m, scene))) {
              addHistoryMessage(m);
            }
          }
        }
        changed();
        cacheHistory(msgs, lastHistorySeq);
      }
    } catch (_: any) {}
  }

  // A 202 response means the message was queued for a later SBS breath. Poll
  // history until that autonomous reply is persisted and render it incrementally.
  const CATCH_UP_INITIAL_MS = 2000;
  const CATCH_UP_MAX_INTERVAL_MS = 30000;
  const CATCH_UP_ABSOLUTE_MAX_MS = 5 * 60 * 1000;
  let catchUpTimer: any = null;
  let catchUpGeneration = 0;
  function logReplyWait(event: string, reply = pendingReply, timeoutReason?: 'server-idle' | 'deadline') {
    console.info("[chat-reply-wait]", JSON.stringify({ event, at: new Date().toISOString(),
      sceneId: state.currentScene.sceneId, streamId: currentStreamId || lastStreamId,
      runId: currentRun?.id, phase: reply?.phase, submittedAt: reply?.submittedAt,
      lastProgressAt: lastProgressTime, waitDeadline: reply?.waitDeadline, timeoutReason,
      ...reply?.diagnostics, toolCount: currentRun?.entries.filter((entry: ActivityEntry) => entry.type === 'tool').length ?? 0 }));
  }
  function stopCatchUpWatcher() {
    // Invalidate history reads already in flight, not just scheduled ticks.
    catchUpGeneration++;
    if (catchUpTimer) {
      clearTimeout(catchUpTimer);
      catchUpTimer = null;
    }
  }
  function settleReplyBoundary(boundary: NonNullable<ReplyWaitDiagnostics['boundary']>) {
    if (!pendingReply) return;
    if (pendingReply.phase !== 'queued') pendingReply.diagnostics.boundary = boundary;
    if (finishPendingReplyIfAnswered()) return;
    // Heart can end a breath during a scene switch without emitting a reply.
    // Keep the submitted request unresolved instead of showing a success check.
    pendingReply.phase = "reply";
    startCatchUpWatcher();
    updateSendButton();
  }
  function finishPendingReply(answer?: Message, idle = false) {
    if (!pendingReply) return;
    const failed = !answer;
    logReplyWait(failed ? "timeout" : "replied", pendingReply, failed ? idle ? 'server-idle' : 'deadline' : undefined);
    timedOutReply = failed && currentRun ? {reply: pendingReply, run: currentRun} : null;
    pendingReply = null;
    stopCatchUpWatcher();
    actionLogFinalizePending();
    if (currentRun && !currentRun.end) {
      if (answer) anchorRunToMessage(answer);
      currentRun.entries = snapshotActivity();
      currentRun.end = Date.now();
      currentRun.waitingForReply = false;
      currentRun.replyWait = failed ? timedOutReply?.reply.diagnostics : undefined;
      currentRun.replyConfirmed = !failed;
      currentRun.outcome = failed ? "timeout" : "done";
      currentRun.status = currentRun.outcome;
      currentRun.label = failed ? "等待超时，结果待确认" : "已回复";
      currentRun.hint = idle ? "服务端持续空闲 60 秒，仍未收到这条已接收消息的回复。已释放本地等待状态，未自动重发或停止后台任务。请刷新会话。" : failed ? "连续等待 5 分钟仍未确认最终回复。后台任务可能仍在运行，本次等待超时未发送停止指令。请刷新会话。" : "";
    }
    replyRunSettled = true;
    changed();
  }
  function findPendingReply(reply = pendingReply): Message | undefined {
    return reply ? state.items.find((item): item is Message => item.kind === "message" && item.role === "being"
      && !item.proactive && inCurrentScene(item, state.currentScene) && !item.streaming && !item.interim && !reply.baseline.has(item)
      && !options.restoredHistory?.has(item)
      && (!Number.isFinite(item.createdAt) || item.createdAt! >= Math.floor(reply.submittedAt / 1000) * 1000)) : undefined;
  }
  function finishPendingReplyIfAnswered() {
    const answer = findPendingReply();
    if (!answer) return false;
    finishPendingReply(answer);
    return true;
  }
  function startCatchUpWatcher() {
    stopCatchUpWatcher();
    if (!pendingReply || pendingReply.phase === "processing") return;
    const generation = catchUpGeneration;
    const reply = pendingReply;
    // A scene stop, shared EOF and recovery can settle the same wait repeatedly.
    // Only this scene's resumed processing starts a new waiting budget.
    const deadline = reply.waitDeadline ??= Date.now() + CATCH_UP_ABSOLUTE_MAX_MS;
    logReplyWait("started");
    let delay = CATCH_UP_INITIAL_MS;
    const tick = async () => {
      catchUpTimer = null;
      if (generation !== catchUpGeneration || pendingReply !== reply) return;
      await reconcileHistory({ preserve: true });
      // Progress, cancellation, or a new wait may arrive while history loads.
      if (generation !== catchUpGeneration || pendingReply !== reply) return;
      reply.diagnostics.history = {at: Date.now(), failed: !!state.historyLoadFailed};
      if (finishPendingReplyIfAnswered()) return;
      const active = await checkActiveStream();
      if (generation !== catchUpGeneration || pendingReply !== reply) return;
      reply.diagnostics.active = active;
      changed();
      if (!pendingReply || catchUpTimer) return;
      if (Date.now() >= deadline) { finishPendingReply(); return; }
      // A live stream may belong to an earlier turn; keep watching queued work.
      delay = Math.min(delay * 2, CATCH_UP_MAX_INTERVAL_MS);
      catchUpTimer = setTimeout(tick, Math.min(delay, Math.max(0, deadline - Date.now())));
    };
    catchUpTimer = setTimeout(tick, Math.min(delay, Math.max(0, deadline - Date.now())));
    void checkActiveStream();
  }

  async function checkActiveStream(): Promise<NonNullable<ReplyWaitDiagnostics['active']>> {
    const epoch = writerEpoch;
    let status: number | undefined;
    try {
      const prefetched = await takePrefetch("active");
      const res = prefetched ||
        (await fetch(apiUrl("/api/stream/active"), {
          cache: "no-store",
          signal: timeoutSignal(8000),
        }));
      status = res?.status;
      if (status === 204) return {at: Date.now(), status, state: 'idle'};
      if (!res?.ok) return {at: Date.now(), status, state: 'unavailable'};
      let data = await res.json();
      // Startup loads history after requesting this snapshot. A reply can finish
      // between the two responses: replaying that older buffer would briefly
      // duplicate the answer already restored from history.
      if (prefetched && data && !data.finished && state.items.some((item: any) => item.kind === 'message' && item.role === 'being' && item.historySeq)) {
        const fresh = await fetch(apiUrl('/api/stream/active'), {cache: 'no-store', signal: timeoutSignal(8000)});
        status = fresh.status;
        if (status === 204) return {at: Date.now(), status, state: 'idle'};
        if (fresh.ok) data = await fresh.json();
      }
      // A local send or another recovery may have taken ownership while the
      // discovery request was in flight. Do not replace that newer transport.
      if (!data || typeof data.stream_id !== 'string' || !data.stream_id || typeof data.finished !== 'boolean')
        return {at: Date.now(), status, state: 'unavailable'};
      if (!lifetime.aborted && epoch === writerEpoch && !isStreaming) discoverActiveStream(data);
      if (status !== undefined && status >= 300) return {at: Date.now(), status, state: 'unavailable'};
      return {at: Date.now(), status, state: data.finished ? 'finished' : 'running',
        streamId: data.stream_id, sceneId: messageScene(data).sceneId};
    } catch (e: any) {
      if (!lifetime.aborted) traceNetwork('active-check-error', {status, kind: e?.name});
      return {at: Date.now(), status, state: 'unavailable'};
    }
  }

  function discoverActiveStream(data: any) {
    if (lifetime.aborted || isStreaming || chatRequestsInFlight || !data?.stream_id) return;
    traceNetwork('active', {streamId: data.stream_id, origin: data.origin, activeSceneId: data.scene_id ?? null,
      finished: data.finished, nextSeq: data.next_seq, eventCount: data.events?.length || 0});
    if (data.finished) return;
    // Autonomous events without a scene stay global even when a room is selected.
    const replay = data.origin && data.origin !== 'human' && !Object.hasOwn(data, 'scene_id')
      ? {...data, scene_id: null} : data;
    replayStream(replay);
  }

  function captureActivity() {
    return {epoch: writerEpoch, request: chatRequestRevision, reply: pendingReply, seq: liveSeq,
      progress: lastProgressTime, streamId: currentStreamId, busy: chatRequestsInFlight > 0};
  }
  const STALE_STREAM_GRACE_MS = 30000;
  async function reconcileActivity(data: ActiveStream | null, snapshot: ReturnType<typeof captureActivity>, status: number) {
    // An old idle response must never reset a newer POST, reader or live event.
    const isCurrent = () => !lifetime.aborted && !snapshot.busy && !chatRequestsInFlight && snapshot.epoch === writerEpoch &&
      snapshot.request === chatRequestRevision && snapshot.reply === pendingReply &&
      snapshot.streamId === currentStreamId && snapshot.seq === liveSeq && snapshot.progress === lastProgressTime;
    if (!isCurrent()) return;
    const id = currentStreamId || pendingRecovery?.streamId;
    const terminal = !data || data.finished === true || (id && data.stream_id !== id);
    if (!terminal && pendingReply) pendingReply.terminalObservedAt = undefined;
    if (terminal && (isStreaming || pendingRecovery) &&
        (id || (routedStreaming && Date.now() - lastProgressTime >= STALE_STREAM_GRACE_MS))) {
      // Start the grace period at the first terminal snapshot, even if the
      // preceding tool ran silently for longer. New SSE progress restarts it.
      const terminalAt = currentAbortController && pendingReply ? pendingReply.terminalObservedAt ??= Date.now() : undefined;
      const drainingReader = terminalAt !== undefined && Date.now() - terminalAt < STALE_STREAM_GRACE_MS;
      if (drainingReader && !findPendingReply()) {
        await reconcileHistory({preserve: true});
        if (!isCurrent() || !findPendingReply()) return;
      }
      traceNetwork('reset-stale-stream', {streamId: id || null, reason: !data ? 'gone' : data.finished ? 'finished' : 'superseded'});
      await recoverViaHistory(drainingReader);
    } else {
      finishPendingReplyIfAnswered();
    }
    const reply = pendingReply;
    if (!reply || reply.phase !== 'queued' || isStreaming || pendingRecovery) return;
    if (data && data.finished !== true) { reply.idleSince = reply.idleObservedAt = undefined; return; }
    const now = Date.now();
    // Only consecutive, successful idle observations count. A failed poll or
    // any active stream must not turn a legitimate queue into a timeout.
    if (!reply.idleObservedAt || now - reply.idleObservedAt > 20000) reply.idleSince = now;
    reply.idleObservedAt = now;
    if (now - (reply.idleSince ?? now) < 60000) return;
    await reconcileHistory({preserve: true});
    if (lifetime.aborted || pendingReply !== reply || writerEpoch !== snapshot.epoch ||
        chatRequestRevision !== snapshot.request || isStreaming || chatRequestsInFlight) return;
    reply.diagnostics.history = {at: Date.now(), failed: !!state.historyLoadFailed};
    reply.diagnostics.active = {at: now, status, state: data ? 'finished' : 'idle',
      streamId: data?.stream_id, sceneId: data ? messageScene(data).sceneId : undefined};
    if (finishPendingReplyIfAnswered()) return;
    traceNetwork('reset-orphaned-wait', {reason: 'server-idle-without-reply', idleMs: now - reply.idleSince!});
    finishPendingReply(undefined, true);
    updateSendButton();
  }

  function replayStream(data: any) {
    if (options.routeReplay?.(data)) return;
    if (lifetime.aborted || chatRequestsInFlight || isStreaming) return;
    // If the stream already finished, its content is in history — skip replay to avoid duplicates
    if (data.finished) return;
    // This runtime may only own the replay transport. Event scene IDs, not
    // the selected desktop scene, determine which runtime has actual work.
    replayTransportOnly = true;
    const scene = messageScene(data);
    replaySceneId = scene.sceneId;
    autonomousStream = !!data.origin && data.origin !== 'human' && !replaySceneId;
    autonomousOrigin = autonomousStream ? data.origin : undefined;
    proactiveReplay = typeof data.origin === 'string' && !!data.origin && data.origin !== 'human';
    autonomousHandedOff = false;
    replyRunSettled = false;
    if (Object.hasOwn(data, "scene_id")) setStreamScene(scene);

    if (activeStreamPollTimer) {
      clearTimeout(activeStreamPollTimer);
      activeStreamPollTimer = null;
    }

    isStreaming = true;
    if (data.stream_id !== lastStreamId) lastServerError = undefined;
    currentStreamId = data.stream_id || null;
    if (currentStreamId) lastStreamId = currentStreamId;
    writerEpoch++;
    streamMessage = null;
    streamText = "";
    streamReplyPrefix = "";
    progressBubbles = [];
    toolCount = 0;
    actionLogClear();
    removeThinkingIndicator();
    resetLiveProgress();
    updateSendButton();

    const events = Array.isArray(data.events) ? data.events : [];
    // A fresh replay buffer contains already-settled replies too. Restore their
    // prose/acknowledgements, but do not time old tool logs as brand-new activity.
    const settledThrough = new Map<string | undefined, number>();
    let eventScene = state.activeScene.sceneId;
    const eventScenes = events.map((item: any) => {
      if (Object.hasOwn(item.data || {}, 'scene_id')) eventScene = messageScene(item.data).sceneId;
      return eventScene;
    });
    if (!autonomousStream) events.forEach((item: any, index: number) => {
      // Only a later continuation proves these events belong to an older turn.
      // A stop without a continuation can be the reply a local 202 still awaits.
      if (item.event === 'meta' && item.data?.continuation === true) settledThrough.set(eventScenes[index], index - 1);
    });
    replayRunStartedAt = undefined;
    replayingInitialEvents = true;
    try {
      events.forEach((item: any, index: number) => processReplayEvent(item.event, item.data || {}, Number(item.seq) || undefined,
        index <= (settledThrough.get(eventScenes[index]) ?? -1)));
    } finally { replayingInitialEvents = false; replayRunStartedAt = undefined; }

    if (!isStreaming) return; // An error in the buffered events already ended this replay.

    const visibleText = cleanContent(streamText, true);
    // Replay consumes a whole buffer synchronously. Flush its final text before
    // polling takes a new writer epoch and invalidates the queued render frame.
    // Otherwise only the first token is visible until another network event.
    cancelTextFrame();
    if (visibleText) {
      if (streamMessage) updateMessage(streamMessage, visibleText);
      else streamMessage = addMessage("being", visibleText, true);
    }

    setStatus("thinking");
    if (toolCount > 0) {
      tuiSet("act");
    } else if (visibleText) {
      tuiSet("thinking");
    } else {
      showThinkingIndicator();
      tuiSet("thinking");
    }

    const lastSeq = events.length
      ? Number(events[events.length - 1].seq) || 0
      : Math.max(0, (Number(data.next_seq) || 1) - 1);
    liveSeq = lastSeq;
    pollActiveStream(data.stream_id, lastSeq);
  }

  // Replay follows the server while it makes progress. As with live SSE,
  // only inactivity or a transport failure triggers recovery.
  const POLL_MAX_NET_FAILS = 6;

  function pollActiveStream(streamId: any, lastSeq: any) {
    let interval = 500;
    const MAX_INTERVAL = 5000;
    let cursor = lastSeq;
    let netFails = 0;
    const stall = makeStallTracker();
    const myEpoch = ++writerEpoch;

    const reschedule = () => {
      if (isStreaming && myEpoch === writerEpoch)
        activeStreamPollTimer = setTimeout(poll, interval);
    };

    const poll = async () => {
      activeStreamPollTimer = null;
      if (!isStreaming) return;
      if (myEpoch !== writerEpoch) return;
      if (currentStreamId && currentStreamId !== streamId) return;

      const progressBefore = lastTransportProgressTime;
      try {
        const res = await fetch(apiUrl(`/api/stream/active?after=${cursor}`), {
          cache: "no-store",
          signal: timeoutSignal(15000),
        });
        if (lifetime.aborted || !isStreaming || myEpoch !== writerEpoch) return;
        if (res.status === 204) {
          // Reconcile against history when the server has retired its replay buffer.
          await recoverViaHistory();
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const data = await res.json();
        if (lifetime.aborted || !isStreaming || myEpoch !== writerEpoch) return;
        netFails = 0;
        if (connState === "reconnecting" || connState === "offline") setConnState("online");
        traceNetwork('active-poll', {streamId: data.stream_id, origin: data.origin,
          activeSceneId: data.scene_id ?? null, finished: data.finished,
          nextSeq: data.next_seq, after: cursor, eventCount: data.events?.length || 0});
        if (data.stream_id !== streamId) {
          await recoverViaHistory();
          return;
        }
        if (replayTransportOnly && Object.hasOwn(data, 'scene_id')) {
          const sceneId = messageScene(data).sceneId;
          if (sceneId !== replaySceneId) {
            replaySceneId = sceneId;
            changed();
          }
        }

        const events = Array.isArray(data.events) ? data.events : [];
        for (const item of events) {
          const seq = Number(item.seq);
          if (Number.isFinite(seq) && seq <= cursor) continue;
          processReplayEvent(item.event, item.data || {}, Number(item.seq) || undefined);
          if (Number.isFinite(seq)) {
            cursor = Math.max(cursor, seq);
            liveSeq = cursor;
          }
          if (!isStreaming || myEpoch !== writerEpoch) return;
        }

        if (data.finished) {
          finalizeReplayStream();
          return;
        }
      } catch (e: any) {
        if (lifetime.aborted || !isStreaming || myEpoch !== writerEpoch) return;
        netFails++;
        console.warn("pollActiveStream error:", e);
        if (netFails >= 2) {
          setConnState(navigator.onLine === false ? "offline" : "reconnecting");
        }
        if (netFails >= POLL_MAX_NET_FAILS) {
          console.warn(
            "pollActiveStream: giving up polling, handing off to connection state machine",
          );
          queueDisconnectRecovery(streamId, cursor);
          isStreaming = false;
          updateSendButton();
          return;
        }
      }

      if (lastTransportProgressTime !== progressBefore) {
        interval = 500; // got data, poll fast
        stall.reset();
      } else {
        interval = Math.min(interval * 1.5, MAX_INTERVAL); // no data, slow down
        // Back off if the provider sends neither events nor a terminal signal.
        if (netFails === 0) {
          const stalledFor = stalledForMs();
          updateStallHint(stalledFor);
          if (stalledFor >= stallBudgetMs() && stall.dueForProbe()) {
            const { totalMs, nextInMs } = stall.onStalled();
            if (totalMs >= STALL_GIVEUP_MS) {
              console.warn(
                "pollActiveStream: stalled past budget, falling back to history",
              );
              await recoverViaHistory();
              return;
            }
            setTuiHint(
              `服务端也没有新进展，${Math.round(nextInMs / 1000)} 秒后再检查一次`,
            );
          }
        }
      }

      reschedule();
    };

    activeStreamPollTimer = setTimeout(poll, interval);
  }

  function traceStreamEvent(transport: string, type: string, data: any, seq?: number) {
    // Keep lifecycle/reconciliation diagnostics; ordinary tokens need no JSON
    // serialization and console IPC on the rendering hot path.
    if (type === 'content_block_delta' && !data.persisted && !data.continuation) return;
    if (!['meta', 'message_stop', 'error', 'tool_use', 'tool_result', 'content_block_delta'].includes(type)) return;
    traceNetwork('stream-event', {transport, type, streamId: data.stream_id || currentStreamId,
      eventSceneId: data.scene_id ?? null, seq, persistedSeq: data.persisted?.seq,
      persistedFrom: data.persisted?.from, continuation: data.continuation === true,
      ...(type === 'content_block_delta' ? {textLength: typeof data.delta?.text === 'string' ? data.delta.text.length : 0} : {})});
  }
  function processReplayEvent(eventType: any, eventData: any, seq?: number, settled = false, source: 'sse' | 'replay' = 'replay', routedPush?: boolean) {
    const previous = replayingSettledReply;
    replayingSettledReply = settled;
    // A continuation can switch this transport from autonomous work to a human reply.
    if (routedPush === undefined && eventType === 'meta' && eventData.continuation === true) proactiveReplay = false;
    const proactive = (routedPush ?? proactiveReplay) && !pendingReply;
    try { applyReplayEvent(eventType, eventData, seq, source, proactive); }
    finally { replayingSettledReply = previous; }
  }
  function applyReplayEvent(eventType: any, eventData: any, seq: number | undefined, source: 'sse' | 'replay', proactive: boolean) {
    if (isProgressEvent(eventType, eventData)) lastTransportProgressTime = Date.now();
    traceStreamEvent(seq === undefined ? 'routed' : 'replay', eventType, eventData, seq);
    if (options.routeEvent?.(eventType, eventData, replayingSettledReply, source, proactive)) {
      // SBS may hand the same transport to a room. Close the previous activity
      // segment without stopping the shared reader or the room's pending reply.
      if (autonomousStream && !autonomousHandedOff && PROGRESS_EVENTS.has(eventType) && eventType !== 'message_stop' && eventType !== 'error' &&
          (eventType !== 'content_block_delta' || eventData.delta?.text)) {
        finalizePartialBubble();
        noteStreamEcho();
        streamMessage = null;
        streamText = '';
        // Keep this segment before the newly routed room's activity. updateRun
        // moves live runs to the tail and would reorder the history boundary.
        if (currentRun && !currentRun.end) {
          currentRun.entries = snapshotActivity();
          currentRun.end = Date.now();
          currentRun.outcome = 'done';
          currentRun.status = 'done';
          currentRun.label = '已切换到当前对话';
          currentRun.hint = 'SBS 本段活动已结束，后续进展显示在对应对话。';
        }
        replayTransportOnly = true;
        autonomousHandedOff = true;
        changed();
      }
      return;
    }
    if (eventType === "error" && repeatedServerError(eventData)) return;
    applySceneEvent(eventType, eventData, source, proactive || undefined);
    switch (eventType) {
      case "message_stop":
        finalizeReplayReply();
        break;
      case "error":
        pendingReply = null;
        stopCatchUpWatcher();
        finalizePartialBubble();
        if (activeStreamPollTimer) clearTimeout(activeStreamPollTimer);
        activeStreamPollTimer = null;
        isStreaming = false;
        currentStreamId = null;
        removeThinkingIndicator();
        addMessageNotice("⚠ " + (eventData.message || "回复失败"), currentReplyBubble());
        setStatus("error");
        tuiClear();
        actionLogClear();
        updateSendButton();
        clearTuiHint();
        reconcileHistory();
        break;
    }
  }

  // A reply boundary leaves the transport open for the next message.
  function finalizeReplayReply() {
    finalizePartialBubble(true);
    if (!replayingSettledReply) settleReplyBoundary('message-stop');
    if (!pendingReply && !replayingSettledReply) {
      updateRun(true);
      replyRunSettled = true;
    }
    noteStreamEcho();
    streamMessage = null;
    streamText = "";
    removeThinkingIndicator();
    setStatus("connected");
    tuiDone();
    clearTuiHint();
    syncHistoryCursor();
  }

  function finalizeReplayStream() {
    options.finishRoutes?.();
    if (activeStreamPollTimer) clearTimeout(activeStreamPollTimer);
    activeStreamPollTimer = null;

    finalizePartialBubble(true);
    noteStreamEcho();
    settleReplyBoundary('stream-finished');

    isStreaming = false;
    proactiveReplay = false;
    if (currentStreamId) lastStreamId = currentStreamId;
    currentStreamId = null;
    streamMessage = null;
    streamText = "";
    pendingRecovery = null;
    setStatus("connected");
    tuiDone();
    clearTuiHint();
    removeThinkingIndicator();
    updateSendButton();
    syncHistoryCursor();
  }

  let routedStreaming = false;
  let started = false;
  async function refreshBeingStatus() {
    try {
      const res = await fetch(apiUrl("/api/status"), { cache: "no-store", signal: timeoutSignal(8000) });
      if (!res.ok || lifetime.aborted) return;
      const data = await res.json();
      const name = [data.being_name, data.name].find(value => typeof value === 'string' && value.trim())?.trim();
      if (!name || lifetime.aborted) return;
      state.name = name;
      options.onBeingName?.(name);
      state.soul = {
        ...data,
        name,
        role: data.role || "BEING",
        quote: data.description || data.tagline || data.quote || "",
        born: data.created || data.born || "—",
        status: data.status || "connected",
      };
      if (location.protocol !== "beings:" && !isStreaming) {
        options.resolveDefaultScene?.({
          ...messageScene(browserScenePayload()),
          legacySceneId: `loom-${name}`,
        });
      }
      changed();
    } catch {
      /* The health monitor owns connectivity errors. */
    }
  }
  async function start() {
    if (started || lifetime.aborted) return;
    started = true;
    for (const [key, path] of Object.entries({
      history: `/api/history?limit=${historyLimit()}`,
      active: "/api/stream/active",
    })) {
      prefetch[key] = fetch(apiUrl(path), { cache: "no-store", signal: timeoutSignal(8000) });
      prefetch[key].catch(() => {});
    }
    if (!homeChat) void refreshBeingStatus();
    await reconcileHistory({ full: true });
    if (lifetime.aborted) return;
    // Avoid a second full history reconciliation on the first health probe.
    setConnState("online");
    setStatus("connected");
    void loadSbsState();
    installLifecycleHooks();
    await checkActiveStream();
    if (!lifetime.aborted) {
      void checkHealth({ force: true });
      performance.mark("loom:ready");
    }
  }
  function dispose() {
    historyCache.close();
    historyCachePending = [];
    writerEpoch++;
    lifetimeController.abort();
    currentAbortController?.abort();
    for (const file of pendingFiles) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
  }
  return {
    start,
    waitForPendingFiles,
    captureSendSnapshot: () => ({ draft: state.draft, files: [...pendingFiles] }),
    prepareSend,
    isBusy: () => (isStreaming && !replayTransportOnly && !autonomousStream) || !!pendingReply || !!pendingRecovery || preparingSend,
    isSceneStreaming: () => isStreaming && !autonomousStream && !replayTransportOnly && !replyRunSettled,
    activeAutonomousOrigin: () => isStreaming && !autonomousHandedOff ? autonomousOrigin : undefined,
    autonomousPhase: () => livePhase === "tool" ? "working" : livePhase === "text" ? "replying" : "thinking",
    settleHistoryReply: () => {
      if (finishPendingReplyIfAnswered()) return;
      if (!pendingReply && timedOutReply && currentRun === timedOutReply.run && currentRun.outcome === 'timeout') {
        const answer = findPendingReply(timedOutReply.reply);
        if (!answer) return;
        // Only reconcile the latest unresolved request. A newer send clears
        // this reference, so its answer cannot retroactively finish this run.
        const anchor = state.items.find((item: ChatItem) => item.id === currentRun.progressMessageId);
        if (anchor?.kind !== 'message' || anchor.role !== 'being') currentRun.progressMessageId = answer.id;
        currentRun.end = Date.now();
        currentRun.outcome = currentRun.status = 'done';
        currentRun.replyConfirmed = true;
        currentRun.label = '已回复';
        currentRun.hint = '';
        currentRun.replyWait = undefined;
        logReplyWait('late-reply', timedOutReply.reply);
        timedOutReply = null;
        changed();
      }
    },
    acceptStopMarker,
    captureActivity,
    reconcileActivity,
    discoverActiveStream,
    stageQueuedSend(text: string, filesOverride: Attachment[] | null = null, sendOptions: ChatSendOptions = {}) {
    try { validateIntelligentUIContext(usesIntelligentUICommand(text || "") || !!sendOptions.uiAction || (!!state.intelligentUIEnabled && (sendOptions.intelligentUI ?? state.intelligentUIForMessage)), sendOptions.uiSnapshot ?? state.intelligentUISnapshots?.[state.currentScene.sceneId || 'global'], sendOptions.uiAction); }
    catch (error) { addMessage('system', error instanceof Error ? error.message : '智能 UI 上下文无效，未发送'); return null; }

      const msg = (text || "").trim();
      const files = Array.isArray(filesOverride) ? [...filesOverride] : [...pendingFiles];
      if (!msg && !files.length) return null;
      // An unsent draft must not change the active turn's grouping or run position.
      const message: Message = { ...state.currentScene, kind: "message", id: `message-${options.nextId()}`,
        turnId: `turn-${options.nextId()}`, role: "user", text: msg || `[发送了 ${files.length} 个文件: ${files.map(f => f.name).join(", ")}]`,
        streaming: false, timestamp: formatTime(), createdAt: Date.now(), label: "you", consecutive: false, queued: true };
      state.items.push(message);
      const entry = { text: msg, files, message, sendOptions: { intelligentUI: sendOptions.intelligentUI ?? (state.intelligentUIEnabled && state.intelligentUIForMessage), uiAction: sendOptions.uiAction, uiSnapshot: sendOptions.uiSnapshot ?? state.intelligentUISnapshots?.[state.currentScene.sceneId || 'global'], workDispatch: sendOptions.workDispatch } };
      if (!Array.isArray(filesOverride) && !sendOptions.preserveComposer) clearComposer();
      return entry;
    },
    noteLocalEcho,
    bindPersisted,
    registerPersistedGroup,
    revealHistory: (rows: any[]) => insertCachedHistory(rows),
    rememberConnectorRecord(seq: number, record: ChatConnectorRecord) {
      const items: ChatItem[] = state.items;
      const message = items.find((item): item is Message => item.kind === 'message' &&
        item.role === 'being' && item.historySeq === seq);
      if (!message) return;
      const records = message.connectorRecords ?? [];
      if (JSON.stringify(records.find(item => item.key === record.key)) === JSON.stringify(record)) return;
      message.connectorRecords = [...records.filter(item => item.key !== record.key), record];
      void historyCache.rememberConnectorRecord(recentHistory.get(seq) ?? {
        seq, role: 'assistant', content: message.persistedText ?? message.text, from: message.persistedFrom,
        at: message.createdAt ? new Date(message.createdAt).toISOString() : undefined,
        scene_id: message.sceneId, scene_label: message.sceneLabel,
      }, record);
      changed();
    },
    async loadHistoryTarget(seq: number, sceneId: string, refresh = false) {
      if (!Number.isSafeInteger(seq) || seq <= 0 || (!sceneId && !refresh) || lifetime.aborted) return false;
      const found = () => state.items.some((item: any) => item.kind === 'message' && item.historySeq === seq && item.sceneId === sceneId);
      if (!refresh) {
        if (found()) return true;
        const cached = await historyCache.readAround(seq, sceneId);
        if (lifetime.aborted) return false;
        insertCachedHistory(cached);
        if (found()) return true;
      }
      // A targeted read must not advance the global incremental sync cursor.
      try {
        const response = await fetch(apiUrl(`/api/history?after=${seq - 1}&limit=${refresh ? 1 : 21}`), { cache: 'no-store', signal: timeoutSignal(8000) });
        if (!response.ok || lifetime.aborted) return false;
        const data = await response.json();
        const merged = await historyCache.merge(normalizeHistoryRows(data.messages));
        const rows = merged.filter(row => refresh ? row.seq === seq : messageScene(row).sceneId === sceneId && row.seq >= seq).slice(0, 21);
        if (lifetime.aborted) return false;
        insertCachedHistory(rows);
        await historyCache.write(rows, 0);
        return refresh ? rows.some(row => row.seq === seq && !!row.content.trim()) : found();
      } catch { return false; }
    },
    async loadOlderHistory(before?: number) {
      const scene=options.selectedScene?.() || state.currentScene;
      const scope=state.historyScope, showSbsMessages=state.showSbsMessages;
      const include=(row:any)=>{const identity=row.kind ? row : messageScene(row);return scope==='all' || inCurrentScene(identity,scene) || (!identity.sceneId && row.role!=='user' && showSbsMessages);};
      const seqs=state.items.filter((item:any)=>item.historySeq && include(item)).map((item:any)=>item.historySeq);
      // Search and scene restoration can insert disjoint ranges. Read missing
      // rows below the newest loaded row so those gaps remain pageable.
      const present=new Set(seqs);
      const rows=await historyCache.readBefore(before ?? (seqs.length?Math.max(...seqs):Infinity),40,
        row=>!present.has(row.seq) && include(row));
      if(!lifetime.aborted)insertCachedHistory(rows);
      return rows.length;
    },
    restoreSceneHistory,
    reconcileHistory,
    syncHistoryCursor,
    replyCompletedAt: () => currentRun?.replyConfirmed ? currentRun.end || 0 : 0,
    sceneActivity: () => {
      if (replayTransportOnly && !pendingReply)
        return isStreaming && !replyRunSettled && replaySceneId && replaySceneId === state.currentScene.sceneId ? 'thinking' : null;
      const activity = activeActivity();
      if (activity) return activity;
      if (currentRun?.end) {
        if (currentRun.outcome === "error" || currentRun.outcome === "timeout") return currentRun.outcome;
        if (currentRun.outcome === "stopped") return "stopped";
        // A bare reasoning/stop boundary does not establish that a reply arrived.
        return currentRun.replyConfirmed ? "done" : null;
      }
      return null;
    },
    hasStream: (id: any) => isStreaming && currentStreamId === id,
    recoverConnection: onReconnected,
    syncConnection: (next: any) => { connState = next; applyDotClass(); },
    acceptReplay: replayStream,
    acceptSceneEvent: (type: string, data: RoutedEvent, settled: boolean, source: 'sse' | 'replay', proactive = false) => {
      if (type === "meta" && !data.persisted) { lastServerError = undefined; return; }
      if (type === "usage") return;
      // A boundary is not the start of another run. Shared streams may replay
      // stops for idle scenes, which must not create an empty run.
      if (!settled && !isStreaming && PROGRESS_EVENTS.has(type) && type !== "message_stop" && type !== "error") {
        routedStreaming = true;
        isStreaming = true;
        updateSendButton();
      }
      if (type === "message_stop" && data.session_id) sessionId = data.session_id;
      processReplayEvent(type, data, undefined, settled, source, proactive);
      if (!settled && routedStreaming && (type === "message_stop" || type === "error")) {
        routedStreaming = false;
        isStreaming = false;
        updateSendButton();
      }
    },
    finishRoutedStream: () => {
      if (!routedStreaming) return;
      routedStreaming = false;
      finalizeReplayStream();
    },
    dispose,
    send,
    stopCurrentTurn,
    handleFiles,
    removePending,
    loadLlmConfig,
    applyConfigChange,
    toggleSbs,
    loadSbsState,
    refreshHistory,
    refreshOnRegainedAttention,
    request: (path: any, init: any = {}) =>
      fetch(apiUrl(path), {
        ...init,
        headers: { ...configHeaders(), ...init.headers },
      }),
  };
}
