import { createTranscript } from './transcript';
import {
  probeStream,
  settledReplayEvents,
  type ActiveStream,
  type ProbeVerdict,
  type RoutedEvent,
  PROGRESS_EVENTS,
  isProgressEvent,
} from './recovery';
import { t } from '../../locales/chat-runtime';
import { createStreamScheduler } from './scheduler';
import { createChatTransport, createConnectionMonitor } from './transport';
import { createComposerDraft } from './composer-draft';
import { createModelSettings } from './model-settings';
import type { StreamOptions } from './types';
import { createHistorySync } from '../history/sync';
import { messageScene } from '../models/scenes';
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
  let replayPrefixId: string | undefined;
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
  const transport = createChatTransport(state, options, lifetime, scheduler);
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
      if (!turn.replayingSettledReply && !(message.proactive && turn.pendingReply))
        anchorRunToMessage(message);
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
    return turn.status || 'connected';
  }

  const { applyDotClass, loadLlmConfig, applyConfigChange, toggleSbs, loadSbsState } =
    createModelSettings(state, options, lifetime, transport, scheduler, changed, effectiveDotClass);

  function setStatus(status: string) {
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
  const { reconcileHistory } = history;
  async function syncHistoryCursor() {
    await history.syncHistoryCursor();
    // A metadata sync can be the first source of a final receipt, even
    // while the original reader is still open. Reconcile it before polling.
    settleReply();
  }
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
    finalizeReplayStream: async () => {
      // Metadata alone cannot turn the prefix from the disconnected reader
      // into a final receipt. Reconcile it against the original question.
      if (hasUnchangedReplayPrefix()) {
        options.finishRoutes?.();
        await recoverViaHistory();
      } else finalizeReplayStream();
    },
  });
  const wait = createReplyWait(context, {
    onReplyConfirmed() {
      const owner = options.historyOwner();
      void (owner?.refreshBeingStatus ?? refreshBeingStatus)('reply');
    },
    activity,
    restoredHistory: options.restoredHistory,
    reconcileHistory,
    refreshHistory: history.refreshHistory,
    checkActiveStream,
    recoverViaHistory,
    publishStreamState,
  });
  const {
    stopCatchUpWatcher,
    settleReplyBoundary,
    isFinalReplyFor,
    findPendingReply,
    settleReply,
    settleHistoryReply,
    releaseReply,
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
    replayPrefixId = turn.delivery ? transcript.message?.id : undefined;
    if (transcript.message) setMessageStreaming(transcript.message, true);
    setStatus('thinking');
    pollActiveStream(streamId, fromSeq);
  }

  function hasUnchangedReplayPrefix() {
    return !!turn.delivery && !!replayPrefixId && transcript.message?.id === replayPrefixId;
  }

  // A vanished stream may have a persisted reply. Preserve visible partial
  // text while waiting for history to confirm the final reply.
  async function recoverViaHistory(source?: 'checked' | 'restart') {
    cancelPoll();
    const recoveryEpoch = ++turn.epoch; // Invalidate every older reader.
    const recoveryRequest = transport.revision;

    turn.reader?.abort();
    // A retired or replaced replay can end without a final event, just like
    // a finished replay that supplied no new text.
    const disconnected = !turn.streaming || hasUnchangedReplayPrefix();
    const streamId =
      turn.pendingReply?.streamId || turn.delivery?.reply.streamId || turn.recoveryId;
    const tracked = turn.pendingReply?.directReply !== undefined || !!turn.delivery;
    const partialMessage = transcript.message;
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

    const pending = turn.pendingReply;
    const historyChecked = source === 'checked';
    const previousItems = historyChecked ? null : new Set(state.items);
    if (!historyChecked) await reconcileHistory({ full: source === 'restart', preserve: true });
    if (lifetime.aborted || turn.epoch !== recoveryEpoch || transport.revision !== recoveryRequest)
      return false;
    const result = tracked ? findPendingReply(pending) : wait.findReplyResult(pending);
    const finalReply = result?.kind === 'message' ? result : undefined;
    const recovered =
      !!finalReply ||
      (!pending &&
        !!previousItems &&
        state.items.some((item) => !previousItems.has(item) && isFinalReplyFor(item, streamId)));
    if (recovered && partialMessage !== finalReply && !partialMessage?.historySeq)
      removeMessage(partialMessage);

    // A vanished disconnected stream leaves an actionable outbox entry.
    // Do not hold unrelated scenes waiting for a second history probe.
    if (tracked && disconnected && !finalReply) releaseReply();
    setStatus('connected');
    finishActivity();
    clearHint();
    settleReplyBoundary('history-recovery');
    if (turn.releasedReply) settleHistoryReply();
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
    if (turn.delivery && !transcript.message) {
      turn.recovery = null;
      const action = await applyProbeVerdict(verdict, r.streamId, r.localSeq);
      if (action === 'stalled') turn.recovery = r;
      return action;
    }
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
    settleReply();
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
    if (!turn.streaming) {
      await reconcileHistory();
      settleReply();
    }
  }

  let lastRefreshAt = 0;
  async function refreshOnRegainedAttention() {
    const now = Date.now();
    if (now - lastRefreshAt < 1500) return;
    lastRefreshAt = now;
    void loadSbsState();
    if (turn.streaming || turn.recovery) return;
    await reconcileHistory();
    settleReply();
    if (!turn.streaming) await checkActiveStream();
  }

  function recordSceneProgress(type: string, data: RoutedEvent, source: 'sse' | 'replay') {
    if (
      type === 'meta' &&
      (data.continuation === true || (data.stream_id && data.stream_id !== turn.streamId))
    )
      turn.lastServerError = undefined;
    if (type === 'meta')
      transcript.showContinuationMarker(data, (at) => {
        if (replayingInitialEvents) turn.replayRunStartedAt = at;
      });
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
    if (
      !turn.replayingSettledReply &&
      !(proactive && turn.pendingReply) &&
      !recordSceneProgress(type, data, source)
    )
      return;
    switch (type) {
      case 'meta':
        transcript.acceptPersisted(data, turn.streamId, source);
        if (data.continuation === true && !proactive && !turn.replayingSettledReply) {
          const previous = turn.pendingReply;
          if (previous?.followUp && (!previous.previous || previous.previous.continued)) {
            if (transcript.text) {
              finishReplyBubble(turn.streamId, source === 'sse');
              noteStreamEcho();
              transcript.resetReply();
            }
            if (!settleReply()) wait.activateFollowUp(previous);
          }
          const segment = turn.pendingReply?.previous;
          if (segment) segment.continued = true;
        }
        break;
      case 'content_block_delta':
        if (typeof data.delta !== 'string' && data.delta?.text) {
          replayPrefixId = undefined;
          appendStreamText(data.delta.text, proactive, data.stream_id, turn.streamId);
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

  function finishReplyBubble(streamId: string | null, live = false) {
    finalizePartialBubble(true);
    const message = transcript.message;
    if (message && !transcript.matchesStream(streamId)) message.replyStreamConflict = true;
    else if (message && streamId) message.replyStreamId = streamId;
    const pending = turn.pendingReply;
    if (
      live &&
      message &&
      pending?.permissionPlan &&
      !turn.routed &&
      !message.replyStreamConflict &&
      (!pending.streamId || pending.streamId === streamId)
    ) {
      message.permissionPlan = pending.permissionPlan;
    }
    const previous = turn.pendingReply?.previous;
    if (
      message &&
      previous?.answer &&
      !previous.continued &&
      streamId &&
      previous.streamId === streamId &&
      previous.answer !== message &&
      previous.answer.text === message.text
    ) {
      // History already rendered this segment. Its live echo is not the interrupt.
      removeMessage(message);
      transcript.resetReply();
      return;
    }
    // A direct POST can first learn its stream ID at the final boundary.
    // Only its own completed bubble can supply this missing identity.
    if (
      live &&
      message &&
      !turn.pendingReply?.streamId &&
      !turn.routed &&
      !turn.replayingSettledReply &&
      turn.delivery &&
      turn.pendingReply === turn.delivery.reply
    ) {
      turn.delivery.reply.directReply = message;
      if (streamId && !message.replyStreamConflict) turn.delivery.reply.streamId = streamId;
    }
  }

  function applyLiveEvent(eventType: string, data: RoutedEvent) {
    traceStreamEvent('sse', eventType, data, turn.seq);
    if (options.routeEvent?.(eventType, data, false, 'sse')) {
      if (eventType === 'message_stop')
        recordCompletedReply(data.stream_id || turn.streamId, turn.seq);
      return false;
    }
    // Ignore a repeated terminal error before it moves the run again.
    if (eventType === 'error' && repeatedServerError(data)) return false;
    applySceneEvent(eventType, data, 'sse', false);

    if (eventType === 'meta' && data.stream_id) {
      if (turn.pendingReply) turn.pendingReply.streamId ??= data.stream_id;
      if (turn.delivery && turn.delivery.reply === turn.pendingReply)
        turn.delivery.reply.streamId ??= data.stream_id;
      turn.streamId = data.stream_id;
      turn.lastStreamId = data.stream_id;
      void syncHistoryCursor();
    }

    if (eventType === 'message_stop') {
      // Commit this reply but allow later replies on the same stream.
      removeThinkingIndicator();
      const streamId = data.stream_id || turn.streamId;
      // Attachment processing can acknowledge intake without a text bubble.
      if (
        streamId &&
        turn.delivery?.attachment &&
        turn.delivery.reply === turn.pendingReply &&
        turn.delivery.reply.streamId === streamId &&
        transcript.matchesStream(streamId)
      )
        turn.delivery.confirm();
      finishReplyBubble(streamId, true);
      recordCompletedReply(data.stream_id || turn.streamId, turn.seq);
      noteStreamEcho();
      settleReplyBoundary('message-stop');
      transcript.resetReply();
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
    const failed = turn.pendingReply;
    turn.pendingReply = null;
    stopCatchUpWatcher();
    removeThinkingIndicator();
    finalizePartialBubble();
    addMessageNotice('⚠ ' + (data.message || t('replyFailed')), currentReplyBubble());
    if (!failed?.followUp) turn.streaming = false;
    setStatus('error');
    hideActivity();
    clearActivityLog();
    transcript.resetReply();
    if (failed?.followUp) wait.activateFollowUp(failed);
  }

  function finishLiveReply() {
    // The transport may close without a final message_stop.
    if (transcript.text) {
      removeThinkingIndicator();
      finishReplyBubble(turn.streamId, true);
      // EOF can finalize a reply without message_stop. Retain its echo before
      // releasing the live scene so a later history read does not append it again.
      noteStreamEcho();
      setStatus('connected');
      finishActivity();
    }

    settleReply();
  }

  function replayStream(data: ActiveStream) {
    const direct =
      turn.pendingReply?.diagnostics.httpStatus === 200 &&
      !(
        turn.pendingReply.directReply !== undefined &&
        data.origin &&
        data.origin !== 'human' &&
        data.stream_id !== turn.recoveryId
      );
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
    if (data.stream_id !== turn.lastStreamId) turn.lastServerError = undefined;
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
    // A continuation belongs to its destination. Preserve the source
    // transport's origin across routing and check ownership at the receiver.
    const proactive = routedPush ?? turn.proactiveReplay;
    try {
      // Both terminal events consume the replay segment. Capture the
      // reader before an error releases it so a stale poll cannot replay it.
      const streamId = turn.streamId;
      applyReplayEvent(eventType, eventData, seq, source, proactive);
      if ((eventType === 'message_stop' || eventType === 'error') && seq !== undefined)
        recordCompletedReply(streamId, seq);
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
    const sourceId = eventData.stream_id || turn.streamId;
    const routed =
      !eventData.stream_id && sourceId ? { ...eventData, stream_id: sourceId } : eventData;
    if (
      options.routeEvent?.(
        eventType,
        routed,
        turn.replayingSettledReply,
        source,
        proactive || turn.autonomous,
        turn.autonomousOrigin,
      )
    ) {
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
    if (
      proactive &&
      eventType === 'meta' &&
      eventData.continuation === true &&
      turn.pendingReply &&
      (!turn.pendingReply.streamId || turn.pendingReply.streamId === sourceId)
    ) {
      turn.proactiveReplay = false;
      proactive = false;
    }
    applySceneEvent(eventType, eventData, source, proactive || undefined);
    switch (eventType) {
      case 'message_stop':
        finalizeReplayReply(eventData.stream_id || turn.streamId);
        break;
      case 'error':
        cancelPoll();
        if (proactive && turn.pendingReply) {
          // The callback owns this failure. End only its replay, preserving
          // the queued request, its deadline and its history watcher.
          addMessageNotice('⚠ ' + (eventData.message || t('replyFailed')), currentReplyBubble());
          finalizeReplayStream();
          void reconcileHistory();
          break;
        }
        turn.streamId = null;
        failReply(eventData);
        clearHint();
        void reconcileHistory();
        break;
    }
  }

  // A reply boundary leaves the transport open for the next message.
  function finalizeReplayReply(streamId: string | null) {
    finishReplyBubble(streamId);
    if (!turn.replayingSettledReply) settleReplyBoundary('message-stop');
    const finished = !turn.pendingReply && !turn.replayingSettledReply;
    finishActivity(finished);
    if (finished) turn.settled = true;
    noteStreamEcho();
    transcript.resetReply();
    removeThinkingIndicator();
    setStatus('connected');
    clearHint();
    void syncHistoryCursor();
  }

  function finalizeReplayStream() {
    options.finishRoutes?.();

    cancelPoll();

    finishReplyBubble(turn.streamId);
    noteStreamEcho();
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
    prepareSend,
    isBusy: () =>
      (turn.streaming && !turn.replayTransportOnly && !turn.autonomous) ||
      !!turn.pendingReply ||
      !!turn.recovery ||
      sender.preparing,
    isSceneStreaming: () =>
      turn.streaming && !turn.autonomous && !turn.replayTransportOnly && !turn.settled,
    currentStreamId: () => turn.streamId ?? undefined,
    activeAutonomousOrigin: () =>
      turn.streaming && !turn.settled && !turn.autonomousHandedOff
        ? turn.autonomousOrigin
        : undefined,
    autonomousPhase: () =>
      turn.phase === 'tool' ? 'working' : turn.phase === 'text' ? 'replying' : 'thinking',

    settleReply,
    settleHistoryReply,
    acceptStopMarker,
    captureActivity,
    reconcileActivity,
    discoverActiveStream,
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
      autonomousOrigin?: string,
    ) => {
      if (type === 'meta' && !data.persisted) {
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
        turn.proactiveReplay = proactive;
        turn.streaming = true;
        publishStreamState();
      }
      const pending = turn.pendingReply;
      const expected = pending?.streamId ?? pending?.interruptedStreamId;
      const foreign = !!expected && !!data.stream_id && expected !== data.stream_id;
      const handoff = turn.routed && data.stream_id && expected === data.stream_id;
      // A global beating stream can first be discovered after a queued POST.
      // Only its complete, room-addressed answer can establish this handoff.
      const yielded =
        !expected &&
        pending?.phase === 'queued' &&
        turn.routed &&
        autonomousOrigin === 'beating' &&
        type === 'message_stop' &&
        data.stream_id &&
        transcript.message?.proactive &&
        transcript.matchesStream(data.stream_id);
      if (yielded && transcript.message) transcript.message.proactive = false;
      const push = foreign || (proactive && !handoff && !yielded);
      if (push && pending && (type === 'error' || type === 'message_stop')) {
        // The source reader owns deduplication and teardown, including errors.
        if (type === 'error') addMessageNotice('⚠ ' + (data.message || t('replyFailed')), null);
        if (turn.routed) {
          finalizePartialBubble();
          transcript.resetReply();
          turn.routed = false;
          turn.streaming = false;
          publishStreamState();
        }
        return;
      }
      if (type === 'message_stop' && data.session_id) turn.sessionId = data.session_id;
      processReplayEvent(type, data, undefined, settled, source, push);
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
