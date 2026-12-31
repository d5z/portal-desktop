import { PROGRESS_EVENTS } from '../../../shared/chat/sse';
import { createTranscript } from './transcript';
import {
  probeStream,
  settledReplayEvents,
  type ActiveStream,
  type ProbeVerdict,
  type RoutedEvent,
  isProgressEvent,
} from './recovery';
import { streamLimitTitle } from '../models/model-limit';
import { replyFailure } from '../models/document-failure';
import { t } from '../../locales/chat-runtime';
import { createStreamScheduler } from './scheduler';
import { createChatTransport, createConnectionMonitor } from './transport';
import { createComposerDraft } from './composer-draft';
import { createModelSettings } from './model-settings';
import type { StreamOptions } from './types';
import { createHistorySync } from '../history/sync';
import { modelErrorTitle, replyFailureMessage } from '../models/being-reply';
import { inCurrentScene, messageScene } from '../models/scenes';
import type { MessageScene } from '../../shared/models/chat-activity';
import type { ChatState } from '../models/chat';
import { StreamTurn } from './stream-turn';
import { createStreamActivity } from './stream-activity';
import { createReplyWait } from './reply-wait';
import { createStreamReader } from './stream-reader';
import { createStreamStop } from './stop';
import { createMessageSender } from './send';

export type StreamRuntime = ReturnType<typeof createStreamRuntime>;
export function createStreamRuntime(state: ChatState, options: StreamOptions) {
  const lifetimeController = new AbortController();
  const lifetime = lifetimeController.signal;
  const scheduler = createStreamScheduler(lifetime);

  const turn = new StreamTurn();
  let replayingInitialEvents = false;
  let replayedTool = false;
  function recordCompletedReply(streamId: string | null, seq: number) {
    if (!streamId || seq <= (options.completedReplyCursors.get(streamId) ?? 0)) return;
    const cursors = options.completedReplyCursors;
    cursors.delete(streamId);
    cursors.set(streamId, seq);
    if (cursors.size > 64) cursors.delete(cursors.keys().next().value!);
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
  const transport = createChatTransport(state, options, lifetime, turn);
  const context = { state, turn, lifetime, scheduler, transport, changed };

  const { apiUrl, fetch, traceNetwork, configHeaders } = transport;
  const monitor = createConnectionMonitor(state, transport, scheduler, lifetime, options, {
    changed() {
      applyDotClass();
      publishStreamState();
    },
    onReconnected,
    refreshOnRegainedAttention,
  });
  const { checkHealth, installLifecycleHooks, setConnState, refreshBeingStatus } = monitor;

  const activity = createStreamActivity(context, options.nextId);
  const {
    activityLog,
    activeActivity,
    anchorRunToMessage,
    updateRun,
    clearActivityLog,
    snapshotActivity,
    showActivity,
    setHint,
    clearHint,
    hideActivity,
    finishActivity,
    showThinkingIndicator,
    removeThinkingIndicator,
    resetLiveProgress,
    appendReasoning,
  } = activity;
  const transcript = createTranscript(state, options, {
    scheduler,
    lifetime,
    changed,
    epoch: () => turn.epoch,
    reconciler: () => history.reconciler,
    anchor: (message) => {
      if (!turn.replayingSettledReply) anchorRunToMessage(message);
    },
    onText() {
      turn.phase = 'text';
      removeThinkingIndicator();
      hideActivity();
      if (turn.run?.status !== 'replying') updateRun();
    },
  });
  const {
    addMessage,
    addMessageNotice,
    removeMessage,
    addBreathMarker,
    setMessageStreaming,
    appendStreamText,
    splitStreamProgress,
    noteStreamEcho,
    finalizePartialBubble,
    currentReplyBubble,
  } = transcript;
  const composer = createComposerDraft(
    state,
    lifetime,
    options.nextId,
    publishStreamState,
    addMessage,
    options.drafts,
  );
  const { prepareSend, handleFiles, removePending } = composer;
  // Connection problems take precedence over the reply indicator.
  function effectiveDotClass() {
    if (monitor.status === 'offline') return 'error';
    if (
      monitor.status === 'reconnecting' ||
      monitor.status === 'degraded' ||
      monitor.status === 'connecting'
    ) {
      return 'reconnecting';
    }
    return typeof turn.status === 'string' ? turn.status : 'error';
  }

  const { applyDotClass, loadLlmConfig, applyConfigChange, toggleSbs, loadSbsState } =
    createModelSettings(state, options, lifetime, transport, scheduler, changed, effectiveDotClass);

  function setStatus(status: StreamTurn['status']) {
    turn.status = status;
    applyDotClass();
    publishStreamState();
  }

  function resetMessages() {
    // Delivery and history acknowledgement are separate: a dequeued user
    // bubble must survive until its persisted row can take over its identity.
    state.items = state.items.filter(
      (item) =>
        item.kind === 'message' && (item.queued || (item.role === 'user' && !item.historySeq)),
    );
    history.reconciler.prune();
    turn.run = null;
    state.thinking = false;
    transcript.resetGrouping();
    state.resetScroll++;
    changed();
  }

  const history = createHistorySync(state, options, {
    transport,
    lifetime,
    changed,
    resetMessages,
    addMessage,
    addBreathMarker,
  });
  const { reconcileHistory, syncHistoryCursor } = history;
  const { noteLocalEcho } = history.reconciler;

  const {
    checkActiveStream,
    discoverActiveStream,
    consumeChatStream,
    pollActiveStream,
    cancelPoll,
  } = createStreamReader(context, {
    monitor,
    activity,
    publishStreamState,
    recoverViaHistory,
    queueDisconnectRecovery,
    replayStream,
    processReplayEvent,
    finalizeReplayStream,
  });
  const wait = createReplyWait(context, {
    historyCache: () => (options.historyOwner() ?? history).historySearchCache(),
    recovery: composer.recovery,
    refreshReplyStatus() {
      const owner = options.historyOwner();
      void (owner?.refreshBeingStatus ?? refreshBeingStatus)('reply');
    },
    activity,
    restoredHistory: options.restoredHistory,
    pauseQueue: options.pauseQueue,
    reconcileHistory,
    refreshHistory: history.refreshHistory,
    checkActiveStream,
    recoverViaHistory,
    publishStreamState,
  });
  const {
    stopCatchUpWatcher,
    settleReplyBoundary,
    findReplyResult,
    settlePendingReply,
    settleHistoryReply,
    captureActivity,
    reconcileActivity,
    recordProgress,
  } = wait;
  const { acceptStopMarker, stopCurrentTurn } = createStreamStop(context, {
    history,
    transcript,
    onStopped() {
      turn.stopped = true;
      turn.pendingReply = null;
      stopCatchUpWatcher();
      turn.recovery = null;
      clearHint();
      cancelPoll();
      if (turn.reader) turn.reader.abort();
      else {
        finalizePartialBubble();
        turn.streaming = false;
        finishActivity();
        publishStreamState();
      }
    },
  });
  const sender = createMessageSender(context, options, {
    activity,
    transcript,
    composer,
    history,
    wait,
    setStatus,
    publishStreamState,
    setStreamScene,
    async consumeChatStream(res) {
      resetLiveProgress();
      const result = await consumeChatStream(res, applyLiveEvent, finishLiveReply);
      if (typeof result !== 'object') return result;
      cutoverToReplay(result.streamId, result.localSeq);
      return 'handed_off';
    },
    queueDisconnectRecovery,
    retryTimedOutReply,
  });

  function repeatedServerError(data: RoutedEvent) {
    const message = data.message || 'unknown error';
    if (turn.lastServerError === message) return true;
    turn.lastServerError = message;
    return false;
  }
  function setStreamScene(scene: MessageScene) {
    state.activeScene = {
      ...scene,
      sceneLabel:
        scene.sceneLabel ||
        (scene.sceneId === state.currentScene.sceneId ? state.currentScene.sceneLabel : undefined),
    };
    changed();
  }
  function publishStreamState() {
    // SSE may finish while the stop receipt for that stream is still in flight.
    if (state.streaming && !turn.streaming) state.stopping = false;
    state.streaming = turn.streaming;
    updateRun();
    changed();
  }

  // Continue at the live cursor and keep the text already rendered.
  function cutoverToReplay(streamId: string, fromSeq: number) {
    cancelPoll();
    stopCatchUpWatcher();
    turn.reader?.abort();
    turn.reader = null;
    turn.recovery = null;
    turn.streaming = true;
    turn.streamId = streamId;
    turn.lastStreamId = streamId;
    turn.seq = fromSeq;
    turn.transportProgressAt = Date.now();
    if (transcript.message) setMessageStreaming(transcript.message, true);
    setStatus('thinking');
    pollActiveStream(streamId, fromSeq);
  }

  // A vanished stream may have a persisted reply. Preserve visible partial
  // text while waiting for history to confirm the final reply.
  async function recoverViaHistory(source?: 'checked' | 'restart') {
    cancelPoll();
    const recoveryEpoch = ++turn.epoch; // Invalidate every older reader.
    const recoveryRequest = transport.revision;

    turn.reader?.abort();
    const partialMessage = transcript.message;
    // Losing the reader after a provisional stop is not a clean EOF.
    if (turn.splice?.provisionalStop) turn.splice.provisionalStop.uncertainBoundary = true;
    endSharedReader();
    // History may have arrived while the reader was still draining. Resolve
    // only against this question, never a text-only echo from another room.
    if (partialMessage) {
      partialMessage.interim = partialMessage.persistedFrom !== 'final';
      finalizePartialBubble();
      history.reconciler.reconcileTruncatedReplies([partialMessage]);
    }
    transcript.resetReply();
    turn.streaming = false;
    turn.routed = false;
    if (turn.streamId) turn.lastStreamId = turn.streamId;
    turn.streamId = null;
    turn.reader = null;
    turn.recovery = null;
    removeThinkingIndicator();

    const previousItems = source === 'checked' ? null : new Set(state.items);
    if (previousItems) await reconcileHistory({ full: source === 'restart', preserve: true });
    if (lifetime.aborted || turn.epoch !== recoveryEpoch || transport.revision !== recoveryRequest)
      return false;
    const result = findReplyResult();
    const finalReply = result?.kind === 'message' ? result : undefined;
    const recovered =
      !!finalReply ||
      (!turn.pendingReply &&
        !!previousItems &&
        state.items.some(
          (item) =>
            item.kind === 'message' &&
            item.role === 'being' &&
            !item.interim &&
            !previousItems.has(item) &&
            inCurrentScene(item, partialMessage || state.activeScene),
        ));
    if (recovered && partialMessage !== finalReply && !partialMessage?.historySeq)
      removeMessage(partialMessage);

    setStatus('connected');
    finishActivity();
    clearHint();
    settleReplyBoundary('history-recovery');
    publishStreamState();
    return recovered;
  }

  async function applyProbeVerdict(verdict: ProbeVerdict, streamId: string, localSeq: number) {
    switch (verdict) {
      case 'progressing':
      case 'finished':
        cutoverToReplay(streamId, localSeq);
        return 'cutover';
      case 'gone':
      case 'superseded':
        await recoverViaHistory();
        return 'recovered';
      case 'stalled':
        setHint(t('waitingForAServerUpdate'));
        return 'stalled';
      case 'unreachable':
      default:
        setConnState(navigator.onLine === false ? 'offline' : 'reconnecting');
        return 'unreachable';
    }
  }

  function queueDisconnectRecovery(streamId: string, localSeq: number) {
    turn.recovery = { streamId, localSeq };
    setConnState(navigator.onLine === false ? 'offline' : 'reconnecting');
    setHint(t('connectionLostReconnecting'));
    runPendingRecovery().catch((err) => console.warn('recovery probe failed:', err));
  }

  async function runPendingRecovery() {
    const r = turn.recovery;
    if (!r) return 'idle';
    const epoch = turn.epoch,
      request = transport.revision;
    const verdict = await probeStream(transport, r.streamId, r.localSeq);
    if (
      lifetime.aborted ||
      turn.recovery !== r ||
      turn.epoch !== epoch ||
      transport.revision !== request
    )
      return 'idle';
    if (verdict === 'unreachable') {
      setConnState(navigator.onLine === false ? 'offline' : 'reconnecting');
      return 'unreachable'; // Keep the recovery request until the next successful health check.
    }
    // There is no reader left to wait on. Poll even a quiet stream from
    // the saved cursor instead of replaying its entire prefix on discovery.
    if (verdict === 'stalled') {
      cutoverToReplay(r.streamId, r.localSeq);
      return 'cutover';
    }
    return applyProbeVerdict(verdict, r.streamId, r.localSeq);
  }

  async function probeCurrentStream(sid: string) {
    const streaming = turn.streaming;
    const epoch = turn.epoch,
      seq = turn.seq,
      request = transport.revision;
    const verdict = await probeStream(transport, sid, seq);
    // Replay may finish or a newer reader may take over while this query is
    // in flight. A late "finished" verdict must not reopen the old run with
    // its already completed tool entries.
    if (
      lifetime.aborted ||
      turn.streaming !== streaming ||
      turn.epoch !== epoch ||
      turn.seq !== seq ||
      transport.revision !== request ||
      turn.recoveryId !== sid
    )
      return 'stale';
    return applyProbeVerdict(verdict, sid, seq);
  }

  async function retryTimedOutReply() {
    if (turn.recoveryId) {
      const action = await probeCurrentStream(turn.recoveryId);
      if (action === 'cutover' || action === 'recovered' || action === 'stale') return;
    }
    await reconcileHistory();
    await checkActiveStream();
  }

  async function onReconnected({ restarted = false } = {}) {
    void loadSbsState();
    if (restarted) {
      console.warn('server restarted (commit changed), abandoning in-flight stream');
      await recoverViaHistory('restart');
      return;
    }

    if (turn.recovery) {
      const action = await runPendingRecovery();
      if (action === 'cutover' || action === 'recovered') return;
    }

    const sid = turn.recoveryId;
    if (turn.streaming && sid) {
      await probeCurrentStream(sid);
      return;
    }

    if (!options.historyOwner() && !turn.streaming) await checkActiveStream();
    if (!turn.streaming) await reconcileHistory();
  }

  let lastRefreshAt = 0;
  async function refreshOnRegainedAttention() {
    const now = Date.now();
    if (now - lastRefreshAt < 1500) return;
    lastRefreshAt = now;
    void loadSbsState();
    if (turn.streaming || turn.recovery) return;
    await reconcileHistory();
    if (!turn.streaming) await checkActiveStream();
  }

  const personalTurns = new WeakSet<object>();
  const personalChecks = new WeakSet<object>();
  function recordSceneProgress(type: string, data: RoutedEvent, source: 'sse' | 'replay') {
    if (
      type === 'meta' &&
      (data.continuation === true || (data.stream_id && data.stream_id !== turn.streamId))
    )
      turn.lastServerError = undefined;
    if (!isProgressEvent(type, data)) return true;
    const active = type !== 'message_stop' && type !== 'error';
    if (active) {
      // Resume a callback's own log before matching the next tool event.
      const resume =
        turn.autonomous &&
        turn.streamId &&
        turn.run?.streamId === turn.streamId &&
        turn.run.autonomousOrigin === turn.autonomousOrigin;
      if (turn.run?.end) activityLog.reset(resume ? turn.run.entries : []);
      // A duplicate must not reopen the run, reset its wait or split a reply.
      if (type === 'tool_use' && !activityLog.startTool(data, `tool-${options.nextId()}`))
        return false;
      if (type === 'tool_result') {
        const entry = activityLog.finishTool(data);
        if (!entry) return false;
        if (entry.personalReference) {
          const reply = turn.pendingReply;
          if (
            source !== 'sse' ||
            turn.autonomous ||
            turn.replayTransportOnly ||
            data.persisted ||
            !reply ||
            (entry.ts ?? 0) < reply.submittedAt ||
            personalTurns.has(reply) ||
            (entry.personalStatusOnly && personalChecks.has(reply))
          ) {
            delete entry.personalReference;
          } else if (entry.personalStatusOnly) personalChecks.add(reply);
          else personalTurns.add(reply);
        }
        // An earlier parallel call may finish after the cutoff. Only a final
        // reply can resolve it for this request.
        if (
          turn.pendingReply &&
          entry.name === 'portal_work' &&
          (entry.ts ?? 0) >= turn.pendingReply.submittedAt &&
          entry.error &&
          /^工具循环已断开[：:]\s*portal_work\b/.test(entry.resultDetail?.trim() || '')
        )
          turn.pendingReply.workLoopStopped = true;
      }
      turn.lastServerError = undefined;
      turn.replayTransportOnly = false;
      turn.autonomousHandedOff = false;
      if (turn.run?.end) {
        if (resume) {
          turn.run.end = undefined;
          turn.run.outcome = undefined;
          turn.run.status = undefined;
          turn.run.waitingForReply = false;
          turn.run.replyConfirmed = false;
        } else turn.run = null;
        turn.stopped = false;
      }
      turn.settled = false;

      recordProgress(type, source);
    }
    turn.transportProgressAt = turn.lastProgressAt = Date.now();
    clearHint();
    if (type === 'thinking' || type === 'reasoning') turn.phase = 'reasoning';
    return true;
  }

  // Events are already routed to their scene. Each transport owns its cursor,
  // reply boundaries and teardown, but both write the same bubbles and activity.
  function applySceneEvent(
    type: string,
    data: RoutedEvent,
    source: 'sse' | 'replay',
    proactive?: boolean,
  ) {
    if (!turn.replayingSettledReply && !recordSceneProgress(type, data, source)) return;
    let splice = turn.replayingSettledReply ? undefined : turn.splice;
    switch (type) {
      case 'meta':
        if (data.continuation === true) {
          if (
            splice?.continued &&
            (splice.stoppedAfterContinuation ||
              transcript.message?.requestMessageId === splice.requestMessageId)
          )
            splice = turn.advanceSplice(splice);
          const accepted =
            turn.pendingReply?.diagnostics.httpStatus === 202 ? turn.pendingReply : null;
          if (splice) {
            if (!splice.continued) transcript.closePrecedingText(splice);
            splice.continued = true;
            splice.missingHandoff = false;
          }
          transcript.acceptContinuation(
            data,
            splice?.requestMessageId ?? accepted?.requestMessageId,
            turn.replayingSettledReply,
            (at) => {
              if (replayingInitialEvents) turn.replayRunStartedAt = at;
            },
          );
        }
        transcript.acceptPersisted(data, turn.streamId, source);
        break;
      case 'content_block_delta':
        if (typeof data.delta !== 'string' && data.delta?.text) {
          if (splice?.provisionalStop) splice.provisionalStop.uncertainBoundary = true;
          const beforeHandoff = splice && !splice.continued && !splice.previousStopped;
          if (splice && !beforeHandoff) splice.missingHandoff = false;
          appendStreamText(data.delta.text, proactive, beforeHandoff ? splice : undefined);
          if (turn.replayingSettledReply && transcript.message)
            turn.pendingReply?.baseline.add(transcript.message);
        }
        break;
      case 'message_stop':
        if (splice) {
          if (splice.continued) splice.stoppedAfterContinuation = true;
          if (transcript.message?.requestMessageId === splice.requestMessageId)
            splice = turn.advanceSplice(splice);
          if (!splice.continued) splice.previousStopped = true;
          // An overlapping writer can repeat its earlier stop out of order.
          if (
            (!splice.previousStopped || splice.overlappingText) &&
            transcript.message?.requestMessageId === splice.requestMessageId &&
            !(
              turn.streamId &&
              transcript.message.persistedStreamId === turn.streamId &&
              transcript.message.persistedFrom === 'final'
            )
          )
            splice.provisionalStop = transcript.message;
        }
        break;
      case 'thinking':
      case 'reasoning': {
        const delta = data.text || (typeof data.delta === 'string' ? data.delta : data.delta?.text);
        if (typeof delta === 'string' && delta.trim()) splitStreamProgress();
        if (turn.replayingSettledReply) break;

        if (!appendReasoning(typeof delta === 'string' ? delta : '')) break;
        setStatus('thinking');
        showActivity();
        break;
      }
      case 'tool_use': {
        splitStreamProgress();
        if (turn.replayingSettledReply) break;
        turn.phase = 'tool';
        removeThinkingIndicator();
        if (replayingInitialEvents) replayedTool = true;
        showActivity();
        setStatus('thinking');
        break;
      }
      case 'tool_result': {
        if (turn.replayingSettledReply) break;
        // Keep the tool timeout budget while any parallel call is pending.
        turn.phase = activityLog.latestTool
          ? 'tool'
          : transcript.message?.streaming
            ? 'text'
            : 'reasoning';
        showActivity();
        break;
      }
    }
  }

  function resetAfterStop() {
    const splice = turn.splice;
    transcript.resetReply(
      splice?.provisionalStop || splice?.unassigned
        ? undefined
        : (splice?.requestMessageId ?? turn.pendingReply?.requestMessageId),
    );
  }

  function applyLiveEvent(eventType: string, data: RoutedEvent) {
    traceStreamEvent('sse', eventType, data, turn.seq);
    // The transport ID belongs to the reader, even when the event is for another room.
    if (eventType === 'meta' && data.stream_id) {
      if (turn.streamId !== data.stream_id) {
        if (turn.streamId) state.stopping = false;
        turn.lastServerError = undefined;
      }
      turn.streamId = turn.lastStreamId = data.stream_id;
    }
    if (options.routeEvent?.(eventType, data, false, 'sse')) {
      if (eventType === 'message_stop')
        recordCompletedReply(data.stream_id || turn.streamId, turn.seq);
      return false;
    }
    // Ignore a repeated terminal error before it moves the run again.
    if (eventType === 'error' && repeatedServerError(data)) return false;
    applySceneEvent(eventType, data, 'sse', false);

    if (eventType === 'meta' && data.stream_id) void syncHistoryCursor();

    if (eventType === 'message_stop') {
      // Commit this reply but allow later replies on the same stream.
      removeThinkingIndicator();
      finalizePartialBubble(true);
      recordCompletedReply(data.stream_id || turn.streamId, turn.seq);
      noteStreamEcho();
      settleReplyBoundary('message-stop', transcript.message);
      resetAfterStop();
      if (data.session_id) turn.sessionId = data.session_id;
      setStatus('connected');
      finishActivity();
      clearHint();
      void syncHistoryCursor();
    }

    if (eventType === 'error') failReply(data);

    return true;
  }

  function failReply(data: RoutedEvent) {
    const requestId = turn.pendingReply?.requestMessageId;
    turn.pendingReply = null;
    stopCatchUpWatcher();
    removeThinkingIndicator();
    finalizePartialBubble();
    const limit = streamLimitTitle(data.message ?? '', data.code);
    const error = limit
      ? replyFailure(data.message, 'stream', '', 'HTTP 429')
      : replyFailureMessage(data.message, 'stream');
    const target = currentReplyBubble() ?? state.items.find((item) => item.id === requestId);
    const notice = addMessageNotice('⚠ ' + error, target?.kind === 'message' ? target : undefined);
    if (notice && turn.run && !turn.run.end) notice.statusRunId = turn.run.id;
    if (notice && limit) notice.modelLimit = limit;
    turn.streaming = false;
    setStatus({ error: modelErrorTitle(error) || error });
    hideActivity();
    clearActivityLog();
  }

  function endSharedReader() {
    const active = turn.splice;
    if (!active) return;
    for (const splice of turn.splices.size ? turn.splices.values() : [active]) {
      if (splice.ended) continue;
      splice.ended = true;
      const part = splice.unassigned;
      if (part?.prefix && state.items.includes(part.prefix))
        noteLocalEcho('being', part.text, part.prefix, part.prefix);
    }
  }

  function finishLiveReply() {
    // The transport may close without a final message_stop.
    if (transcript.text) {
      removeThinkingIndicator();
      finalizePartialBubble(true);
      // EOF can finalize a reply without message_stop. Retain its echo before
      // releasing the live scene so a later history read does not append it again.
      noteStreamEcho();
      setStatus('connected');
      finishActivity();
    }

    endSharedReader();
    settlePendingReply();
  }

  function replayStream(data: ActiveStream) {
    const direct = turn.pendingReply?.diagnostics.httpStatus === 200;
    if (!direct && options.routeReplay?.(data)) return;
    if (lifetime.aborted || transport.inFlight || turn.streaming) return;
    // If the stream already finished, its content is in history — skip replay to avoid duplicates
    if (data.finished || (turn.stopped && data.stream_id === turn.recoveryId)) return;
    // The Being's active slot may already belong to a different breath.
    // Resume the original cursor without replaying its tool log from scratch.
    if (direct) {
      if (data.stream_id === turn.recoveryId) cutoverToReplay(data.stream_id, turn.seq);
      return;
    }
    // This runtime may only own the replay transport. Event scene IDs, not
    // the selected desktop scene, determine which runtime has actual work.
    turn.replayTransportOnly = true;
    const scene = messageScene(data);
    turn.replaySceneId = scene.sceneId;
    turn.autonomous = !!data.origin && data.origin !== 'human' && !turn.replaySceneId;
    turn.autonomousOrigin = turn.autonomous ? data.origin : undefined;
    turn.proactiveReplay =
      typeof data.origin === 'string' && !!data.origin && data.origin !== 'human';
    turn.autonomousHandedOff = false;
    // Rediscovering a completed reply should keep its scene idle until the
    // same stream emits new progress, even while we poll for continuations.
    const completedThrough = options.completedReplyCursors.get(data.stream_id) ?? 0;
    turn.settled = completedThrough > 0 && !turn.pendingReply;
    if (Object.hasOwn(data, 'scene_id')) setStreamScene(scene);

    cancelPoll();

    turn.streaming = true;
    if (data.stream_id !== turn.lastStreamId) {
      state.stopping = false;
      turn.lastServerError = undefined;
    }
    turn.streamId = data.stream_id || null;
    if (turn.streamId) turn.lastStreamId = turn.streamId;
    turn.epoch++;
    transcript.resetReply();
    replayedTool = false;
    clearActivityLog();
    removeThinkingIndicator();
    resetLiveProgress();
    publishStreamState();

    const events = Array.isArray(data.events) ? data.events : [];
    const settled = turn.autonomous
      ? undefined
      : settledReplayEvents(events, state.activeScene.sceneId);
    turn.replayRunStartedAt = undefined;
    replayingInitialEvents = true;
    try {
      events.forEach((item, index) => {
        const seq = Number(item.seq) || undefined;
        if (seq !== undefined && seq <= completedThrough) return;
        processReplayEvent(item.event, item.data || {}, seq, settled?.[index] ?? false);
      });
    } finally {
      replayingInitialEvents = false;
      turn.replayRunStartedAt = undefined;
    }

    if (!turn.streaming) return; // An error in the buffered events already ended this replay.

    const visibleText = transcript.flushReplay();

    if (!turn.settled) {
      setStatus('thinking');
      if (!replayedTool && !visibleText) showThinkingIndicator();
      showActivity();
    }

    const lastSeq = Math.max(
      completedThrough,
      events.length ? Number(events[events.length - 1].seq) || 0 : (Number(data.next_seq) || 1) - 1,
    );
    turn.seq = lastSeq;
    pollActiveStream(data.stream_id, lastSeq);
  }

  function traceStreamEvent(transport: string, type: string, data: RoutedEvent, seq?: number) {
    // Keep lifecycle/reconciliation diagnostics; ordinary tokens need no JSON
    // serialization and console IPC on the rendering hot path.
    if (type === 'content_block_delta' && !data.persisted && !data.continuation) return;
    if (
      !['meta', 'message_stop', 'error', 'tool_use', 'tool_result', 'content_block_delta'].includes(
        type,
      )
    )
      return;
    traceNetwork('stream-event', {
      transport,
      type,
      streamId: data.stream_id || turn.streamId,
      eventSceneId: data.scene_id ?? null,
      seq,
      persistedSeq: data.persisted?.seq,
      persistedFrom: data.persisted?.from,
      continuation: data.continuation === true,
      ...(type === 'content_block_delta'
        ? {
            textLength:
              typeof data.delta !== 'string' && typeof data.delta?.text === 'string'
                ? data.delta.text.length
                : 0,
          }
        : {}),
    });
  }
  function processReplayEvent(
    eventType: string,
    eventData: RoutedEvent,
    seq?: number,
    settled = false,
    source: 'sse' | 'replay' = 'replay',
    routedPush?: boolean,
  ) {
    const previous = turn.replayingSettledReply;
    turn.replayingSettledReply = settled;
    // A continuation can switch this transport from autonomous work to a human reply.
    if (routedPush === undefined && eventType === 'meta' && eventData.continuation === true)
      turn.proactiveReplay = false;
    const proactive = (routedPush ?? turn.proactiveReplay) && !turn.pendingReply;
    try {
      applyReplayEvent(eventType, eventData, seq, source, proactive);
      if (eventType === 'message_stop' && seq !== undefined)
        recordCompletedReply(turn.streamId, seq);
    } finally {
      turn.replayingSettledReply = previous;
    }
  }
  function applyReplayEvent(
    eventType: string,
    eventData: RoutedEvent,
    seq: number | undefined,
    source: 'sse' | 'replay',
    proactive: boolean,
  ) {
    if (isProgressEvent(eventType, eventData)) turn.transportProgressAt = Date.now();
    traceStreamEvent(seq === undefined ? 'routed' : 'replay', eventType, eventData, seq);
    if (options.routeEvent?.(eventType, eventData, turn.replayingSettledReply, source, proactive)) {
      // SBS may hand the same transport to a room. Close the previous activity
      // segment without stopping the shared reader or the room's pending reply.
      if (
        turn.autonomous &&
        !turn.autonomousHandedOff &&
        PROGRESS_EVENTS.has(eventType) &&
        eventType !== 'message_stop' &&
        eventType !== 'error' &&
        (eventType !== 'content_block_delta' ||
          (typeof eventData.delta !== 'string' && eventData.delta?.text))
      ) {
        finalizePartialBubble();
        noteStreamEcho();
        transcript.resetReply();
        // Keep this segment before the newly routed room's activity. updateRun
        // moves live runs to the tail and would reorder the history boundary.
        if (turn.run && !turn.run.end) {
          turn.run.entries = snapshotActivity();
          turn.run.end = Date.now();
          turn.run.outcome = 'done';
          turn.run.status = 'done';
          turn.run.label = t('switchedToCurrentConversation');
          turn.run.hint = t('thisSbsActivityEndedFollowIts');
        }
        turn.replayTransportOnly = true;
        turn.autonomousHandedOff = true;
        changed();
      }
      return;
    }
    if (eventType === 'error' && repeatedServerError(eventData)) return;
    applySceneEvent(eventType, eventData, source, proactive || undefined);
    switch (eventType) {
      case 'message_stop':
        finalizeReplayReply();
        break;
      case 'error':
        cancelPoll();
        turn.streamId = null;
        failReply(eventData);
        clearHint();
        void reconcileHistory();
        break;
    }
  }

  // A reply boundary leaves the transport open for the next message.
  function finalizeReplayReply() {
    finalizePartialBubble(true);
    if (!turn.replayingSettledReply) settleReplyBoundary('message-stop', transcript.message);
    const finished = !turn.pendingReply && !turn.replayingSettledReply;
    finishActivity(finished);
    if (finished) turn.settled = true;
    noteStreamEcho();
    resetAfterStop();
    removeThinkingIndicator();
    setStatus('connected');
    clearHint();
    void syncHistoryCursor();
  }

  function finalizeReplayStream() {
    options.finishRoutes?.();

    cancelPoll();

    finalizePartialBubble(true);
    noteStreamEcho();
    endSharedReader();
    settleReplyBoundary('stream-finished');

    turn.streaming = false;
    turn.proactiveReplay = false;
    if (turn.streamId) turn.lastStreamId = turn.streamId;
    turn.streamId = null;
    transcript.resetReply();
    turn.recovery = null;
    setStatus('connected');
    finishActivity();
    clearHint();
    removeThinkingIndicator();
    publishStreamState();
    void syncHistoryCursor();
  }

  let started = false;
  async function start() {
    if (started || lifetime.aborted) return;
    started = true;
    if (!options.historyOwner()) state.historyEpoch = history.historySearchCache().epoch;
    transport.prefetch(history.limit());
    void refreshBeingStatus();
    await reconcileHistory({ full: true });
    if (lifetime.aborted) return;
    composer.recovery.reconcile();
    // Avoid a second full history reconciliation on the first health probe.
    setConnState('online');
    setStatus('connected');
    void loadSbsState();
    installLifecycleHooks();
    await checkActiveStream();
    if (!lifetime.aborted) {
      void checkHealth({ force: true });
      performance.mark('loom:ready');
    }
  }
  function dispose() {
    history.dispose();
    turn.epoch++;
    lifetimeController.abort();
    turn.reader?.abort();
  }
  return {
    start,
    captureSendSnapshot: () => ({ draft: state.draft, files: composer.snapshot() }),
    async prepareSend(...args: Parameters<typeof prepareSend>) {
      const [files, snapshot] = args;
      if (!files && snapshot && composer.recovery.isRetry(snapshot.draft)) {
        await history.refreshHistory();
        if (lifetime.aborted) return false;
        composer.recovery.reconcile();
        if (!composer.recovery.isRetry(snapshot.draft)) return false;
        if (state.historyLoadFailed) {
          addMessage('system', t('deliveryUnconfirmedCheckHistory'));
          return false;
        }
      }
      return prepareSend(...args);
    },
    isBusy: () =>
      (turn.streaming && !turn.replayTransportOnly && !turn.autonomous) ||
      !!turn.pendingReply ||
      turn.splices.size > 0 ||
      !!turn.recovery ||
      sender.preparing,
    isSceneStreaming: () =>
      turn.streaming && !turn.autonomous && !turn.replayTransportOnly && !turn.settled,
    activeAutonomousOrigin: () =>
      turn.streaming && !turn.settled && !turn.autonomousHandedOff
        ? turn.autonomousOrigin
        : undefined,
    autonomousPhase: () =>
      turn.phase === 'tool' ? 'working' : turn.phase === 'text' ? 'replying' : 'thinking',

    settleHistoryReply,
    acceptStopMarker,
    captureActivity,
    reconcileActivity,
    discoverActiveStream,
    clearSendError(messageId: string) {
      // Delivery was resolved, but the receipt makes no claim about a reply.
      state.items = state.items.filter(
        (item) =>
          item.kind !== 'run' || item.outcome !== 'error' || item.progressMessageId !== messageId,
      );
      if (turn.run?.outcome === 'error' && turn.run.progressMessageId === messageId) {
        turn.run = null;
        setStatus('connected');
      }
    },
    stageQueuedSend: composer.stageQueuedSend,
    noteLocalEcho,
    acceptHistoryEpoch: history.acceptHistoryEpoch,
    liveReplyId: () =>
      (turn.streaming || turn.recovery) && !turn.settled
        ? currentReplyBubble()?.replyId
        : undefined,
    historyCursor: history.historyCursor,
    legacyHistoryAvailable: history.legacyHistoryAvailable,
    importLegacyHistory: history.importLegacyHistory,
    historySearchCache: history.historySearchCache,
    bindPersisted: history.reconciler.bindPersisted,
    registerPersistedGroup: history.reconciler.registerPersistedGroup,
    revealHistory: history.reconciler.insertCachedHistory,
    rememberConnectorRecord: history.rememberConnectorRecord,
    loadHistoryTarget: history.loadHistoryTarget,
    fetchHistoryPage: history.fetchHistoryPage,
    restoreSceneHistory: history.restoreSceneHistory,
    reconcileHistory,
    syncHistoryCursor,
    replyCompletedAt: () => (turn.run?.replyConfirmed ? turn.run.end || 0 : 0),
    sceneActivity: () => {
      if (turn.replayTransportOnly && !turn.pendingReply && !turn.settled)
        return turn.streaming &&
          turn.replaySceneId &&
          turn.replaySceneId === state.currentScene.sceneId
          ? 'thinking'
          : null;
      const activity = activeActivity();
      if (activity) return activity;
      if (turn.run?.end) {
        if (turn.run.outcome === 'error' || turn.run.outcome === 'timeout') return turn.run.outcome;
        if (turn.run.outcome === 'stopped') return 'stopped';
        // A bare reasoning/stop boundary does not establish that a reply arrived.
        return turn.run.replyConfirmed ? 'done' : null;
      }
      return null;
    },
    get streamId() {
      return turn.streamId;
    },
    hasStream: (id: string) => turn.streaming && turn.streamId === id,
    recoverConnection: onReconnected,
    syncConnection: (next: string) => {
      monitor.syncConnection(next);
      applyDotClass();
    },
    acceptReplay: replayStream,
    acceptSceneEvent: (
      type: string,
      data: RoutedEvent,
      settled: boolean,
      source: 'sse' | 'replay',
      proactive = false,
      sourceStream?: string | null,
    ) => {
      if (turn.routed && !settled && sourceStream && sourceStream !== turn.routedStreamId) {
        turn.routedStreamId = sourceStream;
        state.stopping = false;
      }
      if (type === 'meta' && !data.persisted && data.continuation !== true) {
        turn.lastServerError = undefined;
        return;
      }
      if (type === 'usage') return;
      // A boundary is not the start of another run. Shared streams may replay
      // stops for idle scenes, which must not create an empty run.
      if (
        !settled &&
        !turn.streaming &&
        PROGRESS_EVENTS.has(type) &&
        type !== 'message_stop' &&
        type !== 'error'
      ) {
        turn.routed = true;
        turn.routedStreamId = sourceStream ?? null;
        state.stopping = false;
        turn.proactiveReplay = proactive;
        turn.streaming = true;
        publishStreamState();
      }
      if (type === 'message_stop' && data.session_id) turn.sessionId = data.session_id;
      processReplayEvent(type, data, undefined, settled, source, proactive);
      if (!settled && turn.routed && (type === 'message_stop' || type === 'error')) {
        turn.routed = false;
        turn.streaming = false;
        publishStreamState();
      }
    },
    finishRoutedStream: () => {
      if (!turn.routed) return;
      turn.routed = false;
      finalizeReplayStream();
    },
    dispose,
    send: sender.send,
    stopCurrentTurn,
    handleFiles,
    removePending,
    loadLlmConfig,
    applyConfigChange,
    toggleSbs,
    loadSbsState,
    refreshBeingStatus,
    refreshHistory: history.refreshHistory,
    refreshOnRegainedAttention,
    request: (path: string, init: RequestInit = {}) =>
      fetch(apiUrl(path), {
        ...init,
        headers: { ...configHeaders(), ...init.headers },
      }),
  };
}
