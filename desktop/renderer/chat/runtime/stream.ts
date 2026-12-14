import { createStreamScheduler } from './scheduler';
import { PROGRESS_EVENTS, STALL_MS, STALL_GIVEUP_MS, isProgressEvent, makeStallTracker } from './progress';
import { createChatTransport } from './transport';
import { createComposerFiles } from './composer-files';
import { createModelSettings } from './model-settings';
import {
  createHistoryReconciler, formatTime, formatHistoryTime, visibleMessageText, historyIdentity, type SpeechFragment,
} from '../history/reconcile';
import { cleanContent } from '../../shared/lib/clean-content';
import { parseComposerCommands } from '../models/composer-commands';
import { workTaskReferences } from '../../shared/lib/navigation';
import { CHAT_SCENE_ACTIVITY_LABELS, type ChatSceneActivity } from '../../../shared/chat-activity';
import { ChatEventDecoder } from './sse';
import { withComposerCommandContext, usesIntelligentUICommand } from '../services/composer-command-context';
import { RunActivity } from '../models/run-activity';
import { stripLocalFileContext, stripClientMessageContext } from '../services/local-file-context';
import { validateIntelligentUIContext } from "../../shared/intelligent-ui/context";
import { HistoryCache, cachedHistoryEpoch, historyCacheDatabaseName, normalizeHistoryRows, type HistoryMessage } from "../history/history-cache";
import { chatHistoryLimit } from '../../../shared/chat-history';
import type { ChatConnectorRecord } from '../../../shared/chat-connectors';
import { inCurrentScene, messageScene, MESSAGE_GROUP_GAP_MS, sceneItems, sceneTransitionNotice, stripSceneTransition, type MessageScene } from "../models/scenes";
import type { Run, Attachment, ChatItem, ChatSendOptions, ChatState, Message, ReplyWaitDiagnostics, RuntimeOptions } from "../models/chat";

type ActiveStream = { stream_id: string; finished: boolean; origin?: string; scene_id?: string | null };
type RoutedEvent = Record<string, unknown> & { session_id?: string; delta?: string | { text?: string } };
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
  completedReplyCursors: Map<string, number>;
  onStopMarker(marker: Extract<ChatItem, { kind: 'separator' }>): void;
  onUserTextChanged(message: Message): void;
  routeEvent(type: string, data: RoutedEvent, settled: boolean, source: 'sse' | 'replay', proactive?: boolean): boolean;
  finishRoutes(): void;
  routeReplay(data: ActiveStream): boolean;
}

export function createStreamRuntime(state: ChatState, options: StreamOptions) {
  const lifetimeController = new AbortController();
  const lifetime = lifetimeController.signal;
  const scheduler = createStreamScheduler(lifetime);
  const { setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame, cancelAnimationFrame, sleepAbortable } = scheduler;
  function recordCompletedReply(streamId: string | null, seq: number) {
    if (!streamId || seq <= (options.completedReplyCursors.get(streamId) ?? 0)) return;
    const cursors = options.completedReplyCursors;
    cursors.delete(streamId);
    cursors.set(streamId, seq);
    if (cursors.size > 64) cursors.delete(cursors.keys().next().value!);
  }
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
  const transport = createChatTransport(state, options, lifetime);
  const { apiUrl, fetch, traceNetwork, configHeaders, homeChat, cacheEndpoint } = transport;
  const historyLimit = () => Math.min(homeChat ? 100 : Infinity, chatHistoryLimit(state.historyLimit));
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
  let currentRun: Run | null = null;
  type PendingReply = { baseline: Set<ChatItem>; submittedAt: number; requestMessageId?: string; phase: "queued" | "processing" | "reply"; diagnostics: ReplyWaitDiagnostics; waitDeadline?: number; autonomousOrigin?: string; interrupted?: boolean; idleSince?: number; idleObservedAt?: number; terminalObservedAt?: number };
  let pendingReply: PendingReply | null = null;
  // A local timeout releases the queue; it does not prove the reply was lost.
  let timedOutReply: { reply: PendingReply; run: Run } | null = null;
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
  let progressBubbles: SpeechFragment[] = [];
  function anchorRunToMessage(message: Message) {
    if (!currentRun || currentRun.end || currentRun.sceneId !== message.sceneId) return;
    const { progressMessageId } = currentRun;
    const previous = state.items.find(item => item.id === progressMessageId);
    if (message.role === 'user' || previous?.kind !== 'message' || previous.role !== 'being')
      currentRun.progressMessageId = message.id;
  }
  function splitStreamProgress() {
    if (!streamText) return;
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
    if (livePhase === "tool" && activityLog.latestTool) return "working";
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
    if (activityLog.length || !run.entries.length || isStreaming)
      run.entries = snapshotActivity();
    const activity = activeActivity();
    const waiting = activity === "queued" || activity === "waiting" || activity === "reconnecting";
    const lastTool = activity === 'working' ? activityLog.latestTool : undefined;
    run.waitingForReply = !!pendingReply && waiting;
    run.replyWait = waiting ? pendingReply?.diagnostics : undefined;
    run.arg = lastTool?.arg || "";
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
  const composer = createComposerFiles(state, lifetime, updateSendButton, addMessage);
  const { prepareSend, waitForPendingFiles, handleFiles, removePending, clearComposer } = composer;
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

  const { applyDotClass, loadLlmConfig, applyConfigChange, toggleSbs, loadSbsState } =
    createModelSettings(state, options, lifetime, transport, scheduler, changed, effectiveDotClass);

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

  const activityLog = new RunActivity();
  let tuiTimer: ReturnType<typeof setTimeout> = null;
  let tuiElapsedTimer: ReturnType<typeof setInterval> = null;
  let tuiVisible = false;
  let turnContext = "";
  let reasoningFrame: number | null = null;

  function cancelReasoningFrame() {
    if (reasoningFrame !== null) cancelAnimationFrame(reasoningFrame);
    reasoningFrame = null;
  }

  function clearActivityLog() {
    activityLog.reset();
    cancelReasoningFrame();
    changed();
  }

  function snapshotActivity() {
    cancelReasoningFrame();
    return activityLog.snapshot();
  }

  function showActivity() {
    tuiVisible = true;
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

  function setTuiHint(text: string) {
    const next = text || "";
    if (tuiHintText === next) return;
    tuiHintText = next;
    updateRun();
    changed();
  }

  function clearTuiHint() {
    setTuiHint("");
  }

  function updateStallHint(stalledFor: number) {
    if (!isStreaming) return;
    const budget = stallBudgetMs();
    if (stalledFor < budget * 0.6) {
      clearTuiHint();
      return;
    }
    const secs = Math.round(stalledFor / 1000);
    if (livePhase === "tool") {
      setTuiHint(`${activityLog.latestTool?.name || "工具"} 执行中（${secs}s）…`);
    } else if (livePhase === "awaiting_first") {
      setTuiHint(`还没收到第一个回应（${secs}s），正在检查连接…`);
    } else {
      setTuiHint(`还在等待回应（${secs}s），正在检查连接…`);
    }
  }

  function tuiClear() {
    if (!tuiElapsedTimer && !tuiVisible && !tuiHintText) return;
    clearInterval(tuiElapsedTimer);
    tuiElapsedTimer = null;
    tuiVisible = false;
    tuiHintText = "";
    updateRun();
    changed();
  }

  function tuiDone(finished = !isStreaming && !pendingReply) {
    activityLog.finishReasoning();
    updateRun(finished);
    clearInterval(tuiElapsedTimer);
    tuiElapsedTimer = null;
    clearTimeout(tuiTimer);
    tuiTimer = setTimeout(tuiClear, 1500);
    changed();
    // The transport can close before history confirms the reply.
    if (!isStreaming && !pendingReply) activityLog.reset();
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
  let lastProgressTime = Date.now();
  let lastTransportProgressTime = lastProgressTime;
  let hiddenAt: any = null; // Only foreground time counts toward the stall budget.

  function resetLiveProgress() {
    liveSeq = 0;
    livePhase = "awaiting_first";
    lastTransportProgressTime = lastProgressTime = Date.now();
    hiddenAt = visibilityState() === "hidden" ? Date.now() : null;
    clearTuiHint();
  }

  function recordSceneProgress(type: string, data: RoutedEvent, source: 'sse' | 'replay') {
    if (type === "meta" && (data.continuation === true ||
        (data.stream_id && data.stream_id !== currentStreamId))) lastServerError = undefined;
    if (type === "meta") showContinuationMarker(data);
    if (!isProgressEvent(type, data)) return true;
    const active = type !== "message_stop" && type !== "error";
    if (active) {
      // Resume a callback's own log before matching the next tool event.
      const resume = autonomousStream && currentStreamId && currentRun?.streamId === currentStreamId &&
        currentRun.autonomousOrigin === autonomousOrigin;
      if (currentRun?.end) activityLog.reset(resume ? currentRun.entries : []);
      // A duplicate must not reopen the run, reset its wait or split a reply.
      if (type === "tool_use" && !activityLog.startTool(data, `tool-${options.nextId()}`)) return false;
      if (type === "tool_result" && !activityLog.finishTool(data)) return false;
      lastServerError = undefined;
      replayTransportOnly = false;
      autonomousHandedOff = false;
      if (currentRun?.end) {
        if (resume) {
          currentRun.end = undefined;
          currentRun.outcome = undefined;
          currentRun.status = undefined;
          currentRun.waitingForReply = false;
          currentRun.replyConfirmed = false;
        } else currentRun = null;
        userStoppedStream = false;
        tuiVisible = true;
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
    if (type === "thinking" || type === "reasoning") livePhase = "reasoning";
    return true;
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
    const recoveryRequest = transport.revision;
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
    if (lifetime.aborted || writerEpoch !== recoveryEpoch || transport.revision !== recoveryRequest) return false;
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
    const epoch = writerEpoch, request = transport.revision;
    const p = await probeStream(r.streamId, r.localSeq);
    if (lifetime.aborted || pendingRecovery !== r || writerEpoch !== epoch || transport.revision !== request) return "idle";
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
  function applySceneEvent(type: string, data: RoutedEvent, source: 'sse' | 'replay', proactive?: boolean) {
    if (!replayingSettledReply && !recordSceneProgress(type, data, source)) return;
    switch (type) {
      case "meta": {
        const persisted = data.persisted as { kind?: string; history_epoch?: unknown; stream_id?: string } | undefined;
        if (persisted?.kind === 'self' && persisted.stream_id && (!currentStreamId || currentStreamId === persisted.stream_id) &&
            typeof persisted.history_epoch === 'string' && persisted.history_epoch) {
          const owner = options.historyOwner() ?? { acceptHistoryEpoch };
          if (!owner.acceptHistoryEpoch(persisted.history_epoch, source === 'sse')) break;
        }
        acceptPersisted(data.persisted, currentStreamId, progressBubbles, streamMessage, streamText);
        break;
      }
      case "content_block_delta":
        if (typeof data.delta !== 'string' && data.delta?.text) appendStreamText(data.delta.text, proactive);
        break;
      case "thinking":
      case "reasoning": {
        const delta = data.text || (typeof data.delta === 'string' ? data.delta : data.delta?.text);
        if (typeof delta === 'string' && delta.trim()) splitStreamProgress();
        if (replayingSettledReply) break;
        const phase = activityLog.appendReasoning(typeof delta === "string" ? delta : "");
        // Publish the first packet immediately, then batch previews until paint.
        if (phase === "continued" && currentRun?.status === "thinking" && tuiElapsedTimer !== null) {
          if (delta && reasoningFrame === null) {
            reasoningFrame = requestAnimationFrame(() => {
              reasoningFrame = null;
              updateRun();
              state.frameChanged();
            });
          }
          break;
        }
        setStatus("thinking");
        showActivity();
        break;
      }
      case "tool_use": {
        splitStreamProgress();
        if (replayingSettledReply) break;
        livePhase = "tool";
        removeThinkingIndicator();
        toolCount++;
        showActivity();
        setStatus("thinking");
        break;
      }
      case "tool_result": {
        if (replayingSettledReply) break;
        // Keep the tool timeout budget while any parallel call is pending.
        livePhase = activityLog.latestTool ? "tool" : streamMessage?.streaming ? "text" : "reasoning";
        showActivity();
        break;
      }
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
            if (options.routeEvent?.(eventType, data, false, 'sse')) {
              if (eventType === 'message_stop') recordCompletedReply(data.stream_id || currentStreamId, liveSeq);
              continue;
            }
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
              recordCompletedReply(data.stream_id || currentStreamId, liveSeq);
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
              clearActivityLog();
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

  async function spliceSend(text: any, files = composer.snapshot(), sendOptions: any = {}) {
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
      if (currentRun?.end) clearActivityLog();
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
      clearActivityLog();
      showActivity();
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

    if (!Array.isArray(filesOverride) && composer.reading) {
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
      await spliceSend(text, filesOverride || composer.snapshot(), sendOptions);
      return;
    }
    // A new turn supersedes the previous terminal activity marker. Keep the
    // completed run in the transcript, but stop exposing its error/timeout/
    // stopped state as the live scene status while the new request starts.
    if (currentRun?.end) {
      currentRun = null;
      clearActivityLog();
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
      : composer.snapshot();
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
    clearActivityLog();
    showActivity();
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
      const epoch = writerEpoch, seq = liveSeq, request = transport.revision;
      const p = await probeStream(sid, seq);
      // Replay may finish or a newer reader may take over while this query is
      // in flight. A late "finished" verdict must not reopen the old run with
      // its already completed tool entries.
      if (lifetime.aborted || !isStreaming || writerEpoch !== epoch || liveSeq !== seq ||
          transport.revision !== request || (currentStreamId || lastStreamId) !== sid) return;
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
  let stopAttempt: { request: number; at: number; historyFloor: number; run: Run | null; confirmed: boolean; confirm: () => void } | undefined;
  function acceptStopMarker(marker: any) {
    const attempt = stopAttempt;
    if (!attempt || lifetime.aborted || attempt.request !== transport.revision || !marker.stopMarker ||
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
    const targetRequest = transport.revision;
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
    const sameTurn = () => !lifetime.aborted && isStreaming && transport.revision === targetRequest && (targetStreamId
      ? currentStreamId === targetStreamId
      : !currentStreamId && currentAbortController === targetReader && transport.revision === targetRequest);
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
        transport.revision === targetRequest && currentRun === targetRun;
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
    history.prune();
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
  const cacheName = historyCacheDatabaseName(cacheEndpoint);
  const epochKey = cacheName && `${cacheName}:epoch`;
  let historyEpoch = cachedHistoryEpoch(cacheEndpoint);
  const retiredEpochs = new Set<string>();
  let epochChecked = historyEpoch !== null;
  let historyCache = new HistoryCache(cacheEndpoint, historyEpoch);
  let needsFullHistory = false;

  function acceptHistoryEpoch(epoch: string, canSwitch: boolean): boolean {
    if (lifetime.aborted) return false;
    if (epoch === historyEpoch) return true;
    if (!canSwitch || retiredEpochs.has(epoch)) return false;
    if (historyEpoch) retiredEpochs.add(historyEpoch);
    historyEpoch = epoch;
    state.historyEpoch = epoch;
    prefetch.history?.then((response: Response) => response.body?.cancel()).catch(() => {});
    delete prefetch.history;
    epochChecked = true;
    needsFullHistory = true;
    lastHistorySeq = 0;
    historyCache.close();
    historyCache = new HistoryCache(cacheEndpoint, epoch);
    historyCacheSeeded = false;
    historyCachePending = [];
    recentHistory.clear();
    state.items = state.items.filter(item => (item.kind === 'run' || !item.historySeq) &&
      !(item.kind === 'separator' && item.id.startsWith('gap-')));
    history.resetEpoch();
    options.onHistoryEpochChanged?.();
    try { if (epochKey) localStorage.setItem(epochKey, epoch); } catch { /* In-memory history still works. */ }
    changed();
    return true;
  }

  function legacySource() {
    if (!epochChecked || needsFullHistory || state.historyLoadFailed || lifetime.aborted) return null;
    const endpoint = new URLSearchParams(location.search).get('history_scope');
    if (!endpoint || !cacheEndpoint.startsWith('loom:') ||
        !cacheEndpoint.endsWith(`:${encodeURIComponent(endpoint)}`)) return null;
    return new HistoryCache(endpoint, historyEpoch);
  }

  async function legacyHistoryAvailable() {
    const source = legacySource();
    const cache = historyCache;
    if (!source) return false;
    try {
      return !await cache.legacyImportComplete() && await source.legacyImportAvailable(cacheEndpoint) &&
        !lifetime.aborted && cache === historyCache;
    } finally { source.close(); }
  }

  function historyCursor(): number {
    return options.historyOwner()?.historyCursor() ?? lastHistorySeq;
  }

  function historyEpochQuery() {
    return historyEpoch ? `&history_epoch=${encodeURIComponent(historyEpoch)}` : '';
  }
  let historyCacheSeeded = false;
  let historyCachePending: any[] = [];
  const recentHistory = new Map<number, HistoryMessage>();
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

  const history = createHistoryReconciler(state, options, recentHistory, historyCursor, cacheHistory, changed);
  const {
    noteLocalEcho, bindPersisted, registerPersistedGroup, acceptPersisted,
    echoScenesMatch, orderHistoryItem, applyHistoryIdentity, mergePersistedHistory, consumeLocalEcho,
  } = history;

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
    const cache = historyCache;
    const cached = (await Promise.all(ids.map(id => cache.readScene(id,60)))).flat().sort((a, b) => a.seq - b.seq);
    if (lifetime.aborted || cache !== historyCache) return;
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
    incremental = incremental && epochChecked && !needsFullHistory;
    let cursor = lastHistorySeq;
    const limit = historyLimit();
    const messages = [];
    while (!lifetime.aborted) {
      const requestEpoch = historyEpoch;
      const path = `/api/history?limit=${limit}${incremental ? `&after=${cursor}${historyEpochQuery()}` : ''}`;
      let data;
      try {
        const res = prefetched || await fetch(apiUrl(path), { cache: "no-store", signal: timeoutSignal(8000) });
        prefetched = null;
        if (lifetime.aborted) return null;
        if (requestEpoch !== historyEpoch) {
          await res.body?.cancel();
          incremental = false;
          messages.length = 0;
          continue;
        }
        if (!res.ok && res.status !== 409) return messages.length ? normalizeHistoryRows(messages, true) : null;
        data = res.status === 204 ? { messages: [] } : await res.json();
        if (lifetime.aborted) return null;
        if (requestEpoch !== historyEpoch) {
          incremental = false;
          messages.length = 0;
          continue;
        }
        const epoch = typeof data.history_epoch === 'string' && data.history_epoch || null;
        if (res.status === 409) {
          if (!incremental || data.code !== 'history_cursor_expired' || !epoch || epoch === historyEpoch ||
              !acceptHistoryEpoch(epoch, true)) return null;
          incremental = false;
          messages.length = 0;
          continue;
        }
        epochChecked = true;
        if (epoch && epoch !== historyEpoch) {
          if (!acceptHistoryEpoch(epoch, true)) return null;
          messages.length = 0;
          if (incremental) {
            incremental = false;
            continue;
          }
        }
      } catch (error) {
        // Retain successfully fetched pages if a later page loses connection.
        if (messages.length) return normalizeHistoryRows(messages, true);
        throw error;
      }
      const cache = historyCache;
      const page = await cache.merge(normalizeHistoryRows(data.messages));
      if (cache !== historyCache) {
        incremental = false;
        messages.length = 0;
        continue;
      }
      if (!incremental) needsFullHistory = false;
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
        const cache = historyCache;
        const cached = await cache.read(60);
        if (lifetime.aborted || cache !== historyCache) return 0;
        if (cached) {
          if (!preserve) resetMessages();
          await renderHistoryBatched(cached.messages);
          lastHistorySeq = Math.max(lastHistorySeq, cached.lastSeq);
          historyCacheSeeded = true;
          hydrated = true;
          if (state.historyScope === "current") await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
        }
      }
      if (!hydrated && state.historyScope === "current") await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
      const incremental = hydrated || (!full && lastHistorySeq > 0);
      const probe = !epochChecked;
      const startingCache = historyCache;
      let recent = await takePrefetch("history");
      if (startingCache !== historyCache) {
        await recent?.body?.cancel();
        recent = null;
      }
      if (incremental && !probe && !needsFullHistory && recent) {
        const cache = historyCache;
        if (recent.ok && recent.status !== 204) {
          const data = await recent.json().catch(() => null);
          if (data && (data.history_epoch || null) === historyEpoch && cache === historyCache) {
            const older = await cache.merge(normalizeHistoryRows(data.messages).filter(row => row.seq <= lastHistorySeq));
            if (cache === historyCache && !lifetime.aborted) {
              void cache.write(older, lastHistorySeq);
              insertCachedHistory(older);
            }
          }
        } else await recent.body?.cancel();
        recent = null;
      }
      let msgs = await fetchHistory(incremental, recent);
      if (msgs && probe && !historyEpoch && incremental) {
        // Legacy servers have no epoch. Retain the full-page overlap while
        // still filling gaps from their existing cached cursor.
        const older = msgs.filter(row => row.seq <= lastHistorySeq);
        const gap = await fetchHistory(true);
        msgs = normalizeHistoryRows([...older, ...(gap ?? msgs)], true);
      }
      if (!msgs) {
        if (!lifetime.aborted && !state.historyLoadFailed) { state.historyLoadFailed = true; changed(); }
        return 0;
      }
      let added = 0;
      if (lifetime.aborted) return 0;

      if (!incremental && !preserve && startingCache === historyCache && !isStreaming) {
        resetMessages();
        await renderHistoryBatched(msgs);
        added = msgs.length;
      } else {
        added = appendHistoryRows(msgs);
      }

      if (msgs.length) {
        lastHistorySeq = Math.max(
          lastHistorySeq,
          ...msgs.map((m) => Number(m.seq) || 0),
        );
      }
      historyCacheSeeded = true;
      cacheHistory(msgs, lastHistorySeq);
      if (state.historyLoadFailed) { state.historyLoadFailed = false; changed(); }
      return added;
    } catch (e: any) {
      console.warn("reconcileHistory failed:", e);
      if (!lifetime.aborted && !state.historyLoadFailed) { state.historyLoadFailed = true; changed(); }
      return 0;
    }
  }

  // Reconcile persisted local echoes and retain simultaneous messages from other scenes.
  function appendHistoryRows(rows: HistoryMessage[]) {
    insertCachedHistory(rows.filter(row => row.seq <= lastHistorySeq));
    let added = 0;
    for (const row of rows) {
      if (row.seq <= lastHistorySeq) continue;
      if (isHistoryMarker(row)) {
        addBreathMarker(row.content, formatHistoryTime(row.at), historyIdentity(row));
      } else {
        const role = row.role === 'user' ? 'user' : 'being';
        const scene = messageScene(row);
        if (mergePersistedHistory(row) || consumeLocalEcho(role, row.content, scene, historyIdentity(row, scene))) continue;
        addHistoryMessage(row);
      }
      added++;
    }
    return added;
  }

  let cursorSyncInFlight: any = null;
  function syncHistoryCursor(): Promise<void> {
    const owner = options.historyOwner?.();
    if (owner) return owner.syncHistoryCursor();
    // Serialize metadata/reply syncs: a second stop must still fetch history
    // after an earlier in-flight metadata request completes.
    const previous = cursorSyncInFlight || reconcileInFlight || Promise.resolve();
    const pending = previous.then(() => reconcileHistory({ preserve: true })).then(() => {});
    cursorSyncInFlight = pending;
    void pending.finally(() => {
      if (cursorSyncInFlight === pending) cursorSyncInFlight = null;
    });
    return pending;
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
      ...reply?.diagnostics, toolCount: currentRun?.entries.filter(entry => entry.type === 'tool').length ?? 0 }));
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
    activityLog.finishReasoning();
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
    if (lifetime.aborted || isStreaming || transport.inFlight || !data?.stream_id) return;
    traceNetwork('active', {streamId: data.stream_id, origin: data.origin, activeSceneId: data.scene_id ?? null,
      finished: data.finished, nextSeq: data.next_seq, eventCount: data.events?.length || 0});
    if (data.finished) return;
    // Autonomous events without a scene stay global even when a room is selected.
    const replay = data.origin && data.origin !== 'human' && !Object.hasOwn(data, 'scene_id')
      ? {...data, scene_id: null} : data;
    replayStream(replay);
  }

  function captureActivity() {
    return {epoch: writerEpoch, request: transport.revision, reply: pendingReply, seq: liveSeq,
      progress: lastProgressTime, streamId: currentStreamId, busy: transport.inFlight > 0};
  }
  const STALE_STREAM_GRACE_MS = 30000;
  async function reconcileActivity(data: ActiveStream | null, snapshot: ReturnType<typeof captureActivity>, status: number) {
    // An old idle response must never reset a newer POST, reader or live event.
    const isCurrent = () => !lifetime.aborted && !snapshot.busy && !transport.inFlight && snapshot.epoch === writerEpoch &&
      snapshot.request === transport.revision && snapshot.reply === pendingReply &&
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
        transport.revision !== snapshot.request || isStreaming || transport.inFlight) return;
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
    if (lifetime.aborted || transport.inFlight || isStreaming) return;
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
    clearActivityLog();
    removeThinkingIndicator();
    resetLiveProgress();
    updateSendButton();

    const events = Array.isArray(data.events) ? data.events : [];
    const completedThrough = options.completedReplyCursors.get(data.stream_id) ?? 0;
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
      events.forEach((item: any, index: number) => {
        const seq = Number(item.seq) || undefined;
        if (seq !== undefined && seq <= completedThrough) return;
        processReplayEvent(item.event, item.data || {}, seq, index <= (settledThrough.get(eventScenes[index]) ?? -1));
      });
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
    if (!toolCount && !visibleText) showThinkingIndicator();
    showActivity();

    const lastSeq = Math.max(completedThrough, events.length
      ? Number(events[events.length - 1].seq) || 0
      : (Number(data.next_seq) || 1) - 1);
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
    try {
      applyReplayEvent(eventType, eventData, seq, source, proactive);
      if (eventType === 'message_stop' && seq !== undefined) recordCompletedReply(currentStreamId, seq);
    }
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
        clearActivityLog();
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
    const finished = !pendingReply && !replayingSettledReply;
    tuiDone(finished);
    if (finished) replyRunSettled = true;
    noteStreamEcho();
    streamMessage = null;
    streamText = "";
    removeThinkingIndicator();
    setStatus("connected");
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
    if (!options.historyOwner()) state.historyEpoch = historyEpoch;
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
  }
  return {
    start,
    waitForPendingFiles,
    captureSendSnapshot: () => ({ draft: state.draft, files: composer.snapshot() }),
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
        const { progressMessageId } = currentRun;
        const anchor = state.items.find(item => item.id === progressMessageId);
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
      const files = Array.isArray(filesOverride) ? [...filesOverride] : composer.snapshot();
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
    acceptHistoryEpoch,
    historyCursor,
    legacyHistoryAvailable,
    async importLegacyHistory() {
      await refreshHistory();
      if (!await legacyHistoryAvailable()) throw new Error('当前对话没有可导入的旧记录。');
      const source = legacySource();
      const cache = historyCache;
      const current = () => !lifetime.aborted && cache === historyCache;
      if (!source) throw new Error('当前对话已切换。');
      try {
        await cache.importLegacy(source, cacheEndpoint, current);
        const cached = await cache.read(60);
        if (current() && cached) {
          insertCachedHistory(cached.messages);
          if (state.historyScope === 'current') await restoreSceneHistory(options.selectedScene?.() || state.currentScene);
        }
      } finally { source.close(); }
    },
    historySearchCache() { return historyCache; },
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
        const cache = historyCache;
        const cached = await cache.readAround(seq, sceneId);
        if (lifetime.aborted || cache !== historyCache) return false;
        insertCachedHistory(cached);
        if (found()) return true;
      }
      if (!epochChecked || needsFullHistory) await reconcileHistory({ preserve: true });
      if (!epochChecked || needsFullHistory || lifetime.aborted) return false;
      const cache = historyCache;
      // A targeted read must not advance the global incremental sync cursor.
      try {
        const response = await fetch(apiUrl(`/api/history?after=${seq - 1}&limit=${refresh ? 1 : 21}${historyEpochQuery()}`), { cache: 'no-store', signal: timeoutSignal(8000) });
        if (response.status === 409 && historyEpoch) {
          await reconcileHistory({ preserve: true });
          return false;
        }
        if (!response.ok || lifetime.aborted || cache !== historyCache) return false;
        const data = await response.json();
        if ((data.history_epoch && data.history_epoch !== historyEpoch) || cache !== historyCache) return false;
        const merged = await cache.merge(normalizeHistoryRows(data.messages));
        const rows = merged.filter(row => refresh ? row.seq === seq : messageScene(row).sceneId === sceneId && row.seq >= seq).slice(0, 21);
        if (lifetime.aborted || cache !== historyCache) return false;
        insertCachedHistory(rows);
        await cache.write(rows, 0);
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
      const cache = historyCache;
      const rows=await cache.readBefore(before ?? (seqs.length?Math.max(...seqs):Infinity),40,
        row=>!present.has(row.seq) && include(row));
      if (cache !== historyCache) return 0;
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
