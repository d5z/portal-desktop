import type { StreamContext } from './types';
import { t } from '../../locales/chat-runtime';
import type { createStreamActivity } from './stream-activity';
import type { ChatItem, Message } from '../models/chat';
import type { ReplyWaitDiagnostics } from '../../shared/models/chat-activity';
import type { HistoryOptions } from '../history/reconcile';
import type { createHistorySync } from '../history/sync';
import { inCurrentScene, messageScene } from '../models/scenes';
import type { ActiveStream } from './recovery';
import { markStoppedRun } from './stop';

// Follow a submitted message through progress, history confirmation and late replies.
export function createReplyWait(
  { state, turn, lifetime, transport, scheduler, changed }: StreamContext,
  {
    activity,
    historyCache,
    recovery,
    onReplyConfirmed,
    restoredHistory,
    reconcileHistory,
    refreshHistory,
    checkActiveStream,
    recoverViaHistory,
    publishStreamState,
  }: {
    activity: ReturnType<typeof createStreamActivity>;
    historyCache(): import('../history/history-cache').HistoryCache;
    recovery: ReturnType<typeof import('./send-recovery').createSendRecovery>;
    onReplyConfirmed(): void;
    restoredHistory: HistoryOptions['restoredHistory'];
    reconcileHistory: ReturnType<typeof createHistorySync>['reconcileHistory'];
    refreshHistory(): Promise<void>;
    checkActiveStream(): Promise<NonNullable<ReplyWaitDiagnostics['active']>>;
    recoverViaHistory(source?: 'checked'): Promise<boolean>;
    publishStreamState(): void;
  },
) {
  const { setTimeout, clearTimeout } = scheduler;
  const { activityLog, anchorRunToMessage, snapshotActivity } = activity;
  const { traceNetwork } = transport;
  // Queued sends and missing final receipts share one bounded history wait.
  const CATCH_UP_INITIAL_MS = 2000;
  const CATCH_UP_MAX_INTERVAL_MS = 30000;
  const CATCH_UP_ABSOLUTE_MAX_MS = 5 * 60 * 1000;
  let catchUpTimer: ReturnType<typeof setTimeout> = null;
  let catchUpGeneration = 0;
  function logReplyWait(
    event: string,
    reply = turn.pendingReply,
    timeoutReason?: 'server-idle' | 'deadline',
  ) {
    console.info(
      '[chat-reply-wait]',
      JSON.stringify({
        event,
        at: new Date().toISOString(),
        sceneId: state.currentScene.sceneId,
        streamId: turn.recoveryId,
        runId: turn.run?.id,
        phase: reply?.phase,
        submittedAt: reply?.submittedAt,
        lastProgressAt: turn.lastProgressAt,
        waitDeadline: reply?.waitDeadline,
        timeoutReason,
        ...reply?.diagnostics,
        toolCount: turn.run?.entries.filter((entry) => entry.type === 'tool').length ?? 0,
      }),
    );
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
    if (!turn.pendingReply) return;
    if (turn.pendingReply.phase !== 'queued') turn.pendingReply.diagnostics.boundary = boundary;
    if (settlePendingReply()) return;
    // Heart can end a breath during a scene switch without emitting a reply.
    // Keep the submitted request unresolved instead of showing a success check.
    turn.pendingReply.phase = 'reply';
    startCatchUpWatcher();
    publishStreamState();
  }
  function rememberFailure(id: string | undefined, reason: Message['replyFailure']) {
    if (!id) return;
    const request = state.items.find((item) => item.id === id);
    if (request?.kind !== 'message' || request.role !== 'user') return;
    if (reason === null && !request.replyFailure) return;
    request.replyFailure = reason;
    // The history echo can arrive before or after the terminal event.
    if (request.historySeq)
      void historyCache().rememberReplyFailure(request.historySeq, request.sceneId, reason);
  }
  function finishPendingReply(result: Message | 'no-reply' | 'server-idle' | 'deadline') {
    if (!turn.pendingReply) return;
    const answer = typeof result === 'object' ? result : undefined;
    const timeout = result === 'server-idle' || result === 'deadline' ? result : undefined;
    if (timeout) recovery.timeout(turn.pendingReply.requestMessageId);
    const cutoff = turn.pendingReply.workLoopStopped;
    const requestId = turn.pendingReply.requestMessageId;
    const outcome = answer ? 'done' : timeout ? 'timeout' : 'error';
    const event = cutoff ? 'work-loop-stopped' : 'no-reply';
    logReplyWait(answer ? 'replied' : timeout ? 'timeout' : event, turn.pendingReply, timeout);
    turn.unresolvedReply = !answer && turn.run ? { reply: turn.pendingReply, run: turn.run } : null;
    turn.pendingReply = null;
    stopCatchUpWatcher();
    activityLog.finishReasoning();
    if (turn.run && !turn.run.end) {
      if (answer) anchorRunToMessage(answer);
      turn.run.entries = snapshotActivity();
      turn.run.end = Date.now();
      turn.run.waitingForReply = false;
      turn.run.replyWait =
        outcome === 'timeout' ? turn.unresolvedReply?.reply.diagnostics : undefined;
      turn.run.replyConfirmed = !!answer;
      turn.run.status = turn.run.outcome = outcome;
      if (answer) {
        turn.run.label = t('replied');
        turn.run.hint = '';
      } else if (timeout) {
        turn.run.label = t('waitTimedOutResultUnconfirmed');
        turn.run.hint = timeout === 'server-idle' ? t('idleTimeout') : t('replyTimeout');
      } else {
        turn.run.label = cutoff ? t('workLoopStopped') : t('noReplyProduced');
        rememberFailure(requestId, cutoff ? 'workLoopStopped' : 'noReplyProduced');
        turn.run.hint = cutoff ? t('checkWorkReceipts') : t('checkBeforeResending');
      }
    }
    turn.settled = true;
    if (answer) onReplyConfirmed();
    if (!turn.streaming) activity.hideActivity();
    changed();
  }
  // History rows are ordered by sequence. Once the question has an echo,
  // only its own history segment can confirm a reply or an interruption.
  function findReplyResult(reply = turn.pendingReply) {
    if (!reply) return;
    const index = state.items.findLastIndex((item) => item.id === reply.requestMessageId);
    const request = state.items[index];
    const persisted = request?.kind === 'message' && request.historySeq;
    for (let i = persisted ? index + 1 : 0; i < state.items.length; i++) {
      const item = state.items[i];
      if (item.kind === 'run') continue;
      if (persisted && item.historySeq && item.sceneId === request.sceneId) {
        if (item.kind === 'message' && item.role === 'user') return;
        if (item.kind === 'separator' && (item.stopMarker || (item.handoffMarker && !item.yielded)))
          return item;
      }
      if (
        item.kind === 'message' &&
        item.role === 'being' &&
        !item.proactive &&
        inCurrentScene(item, state.currentScene) &&
        !item.streaming &&
        !item.interim &&
        !item.historyContentError &&
        !reply.baseline.has(item) &&
        !restoredHistory?.has(item) &&
        ((persisted && item.historySeq) ||
          !Number.isFinite(item.createdAt) ||
          item.createdAt! >= Math.floor(reply.submittedAt / 1000) * 1000)
      )
        return item;
    }
  }

  function interruptPendingReply(marker?: Extract<ChatItem, { kind: 'separator' }>) {
    const run = turn.run;
    if (!run) return;
    if (turn.pendingReply) {
      stopCatchUpWatcher();
      turn.pendingReply = null;
      activityLog.finishReasoning();
      run.entries = snapshotActivity();
    }
    turn.unresolvedReply = null;
    turn.settled = true;
    run.stopHistorySeq = marker?.historySeq;
    markStoppedRun(run, marker?.stopMarker ? t('stopped') : t('replacedByANewConversation'));
    changed();
  }

  function settlePendingReply() {
    const result = findReplyResult();
    if (!result) return false;
    if (result.kind === 'separator') interruptPendingReply(result);
    else finishPendingReply(result);
    return true;
  }
  function startCatchUpWatcher() {
    stopCatchUpWatcher();
    if (!turn.pendingReply || turn.pendingReply.phase === 'processing') return;
    const generation = catchUpGeneration;
    const reply = turn.pendingReply;
    // A scene stop, shared EOF and recovery can settle the same wait repeatedly.
    // Only this scene's resumed processing starts a new waiting budget.
    const deadline = (reply.waitDeadline ??= Date.now() + CATCH_UP_ABSOLUTE_MAX_MS);
    logReplyWait('started');
    let delay = CATCH_UP_INITIAL_MS;
    const { diagnostics } = reply;
    // A 202 follows a shared reader. Its EOF may belong to the previous input.
    const closed =
      diagnostics.httpStatus === 200 &&
      !!diagnostics.boundary &&
      diagnostics.boundary !== 'message-stop';
    const streamId = turn.recoveryId;
    const current = () =>
      !lifetime.aborted && generation === catchUpGeneration && turn.pendingReply === reply;
    const tick = async () => {
      catchUpTimer = null;
      if (!current()) return;
      const active = await checkActiveStream();
      if (!current()) return;
      diagnostics.active = active;
      const running = active.state === 'running' && active.streamId === streamId;
      const ended =
        closed &&
        (active.state === 'idle' ||
          active.state === 'finished' ||
          (active.state === 'running' && !!streamId && !running));
      // An in-flight read started before the terminal observation may miss the reply.
      if (ended) await refreshHistory();
      else await reconcileHistory({ preserve: true });
      if (!current()) return;
      diagnostics.history = { at: Date.now(), failed: state.historyLoadFailed };
      if (settlePendingReply()) return;
      if (ended && !state.historyLoadFailed && !turn.streaming && !transport.inFlight) {
        finishPendingReply('no-reply');
        return;
      }
      changed();
      if (!running && Date.now() >= deadline) {
        finishPendingReply('deadline');
        return;
      }
      delay = Math.min(delay * 2, CATCH_UP_MAX_INTERVAL_MS);
      catchUpTimer = setTimeout(tick, running ? delay : Math.min(delay, deadline - Date.now()));
    };
    catchUpTimer = setTimeout(
      tick,
      closed && reply.workLoopStopped ? 0 : Math.min(delay, Math.max(0, deadline - Date.now())),
    );
    if (!closed) void checkActiveStream();
  }

  function captureActivity() {
    return {
      epoch: turn.epoch,
      request: transport.revision,
      reply: turn.pendingReply,
      seq: turn.seq,
      progress: turn.lastProgressAt,
      streamId: turn.streamId,
      busy: transport.inFlight > 0,
    };
  }
  const STALE_STREAM_GRACE_MS = 30000;
  async function reconcileActivity(
    data: ActiveStream | null,
    snapshot: ReturnType<typeof captureActivity>,
    status: number,
  ) {
    // An old idle response must never reset a newer POST, reader or live event.
    const isCurrent = () =>
      !lifetime.aborted &&
      !snapshot.busy &&
      !transport.inFlight &&
      snapshot.epoch === turn.epoch &&
      snapshot.request === transport.revision &&
      snapshot.reply === turn.pendingReply &&
      snapshot.streamId === turn.streamId &&
      snapshot.seq === turn.seq &&
      snapshot.progress === turn.lastProgressAt;
    if (!isCurrent()) return;
    const id = turn.streamId || turn.recovery?.streamId;
    const terminal = !data || data.finished === true || (id && data.stream_id !== id);
    if (!terminal && turn.pendingReply) turn.pendingReply.terminalObservedAt = undefined;
    if (
      terminal &&
      (turn.streaming || turn.recovery) &&
      (id || (turn.routed && Date.now() - turn.lastProgressAt >= STALE_STREAM_GRACE_MS))
    ) {
      // Start the grace period at the first terminal snapshot, even if the
      // preceding tool ran silently for longer. New SSE progress restarts it.
      const terminalAt =
        turn.reader && turn.pendingReply
          ? (turn.pendingReply.terminalObservedAt ??= Date.now())
          : undefined;
      const drainingReader =
        terminalAt !== undefined && Date.now() - terminalAt < STALE_STREAM_GRACE_MS;
      if (drainingReader && !findReplyResult()) {
        await reconcileHistory({ preserve: true });
        if (!isCurrent() || !findReplyResult()) return;
      }
      traceNetwork('reset-stale-stream', {
        streamId: id || null,
        reason: !data ? 'gone' : data.finished ? 'finished' : 'superseded',
      });
      await recoverViaHistory(drainingReader ? 'checked' : undefined);
    } else {
      settlePendingReply();
    }
    const reply = turn.pendingReply;
    if (!reply || reply.phase !== 'queued' || turn.streaming || turn.recovery) return;
    if (data && data.finished !== true) {
      reply.idleSince = reply.idleObservedAt = undefined;
      return;
    }
    const now = Date.now();
    // Only consecutive, successful idle observations count. A failed poll or
    // any active stream must not turn a legitimate queue into a timeout.
    if (!reply.idleObservedAt || now - reply.idleObservedAt > 20000) reply.idleSince = now;
    reply.idleObservedAt = now;
    if (now - (reply.idleSince ?? now) < 60000) return;
    await reconcileHistory({ preserve: true });
    if (
      lifetime.aborted ||
      turn.pendingReply !== reply ||
      turn.epoch !== snapshot.epoch ||
      transport.revision !== snapshot.request ||
      turn.streaming ||
      transport.inFlight
    )
      return;
    reply.diagnostics.history = { at: Date.now(), failed: !!state.historyLoadFailed };
    reply.diagnostics.active = {
      at: now,
      status,
      state: data ? 'finished' : 'idle',
      streamId: data?.stream_id,
      sceneId: data ? messageScene(data).sceneId : undefined,
    };
    if (settlePendingReply()) return;
    traceNetwork('reset-orphaned-wait', {
      reason: 'server-idle-without-reply',
      idleMs: now - reply.idleSince!,
    });
    finishPendingReply('server-idle');
    publishStreamState();
  }

  function recordProgress(type: string, source: 'sse' | 'replay') {
    const reply = turn.pendingReply;
    if (!reply) return;
    reply.terminalObservedAt = undefined;
    const { diagnostics } = reply;
    if (diagnostics.lastEvent?.type !== type || diagnostics.lastEvent.source !== source)
      diagnostics.lastEvent = { type, at: Date.now(), source };
    else diagnostics.lastEvent.at = Date.now();
    if (reply.phase === 'processing') return;
    logReplyWait('progress');
    reply.phase = 'processing';
    reply.waitDeadline = undefined;
    diagnostics.boundary = undefined;
    diagnostics.history = undefined;
    diagnostics.active = undefined;
    stopCatchUpWatcher();
  }

  function settleHistoryReply() {
    recovery.reconcile();
    if (settlePendingReply()) return;
    if (
      !turn.pendingReply &&
      turn.unresolvedReply &&
      turn.run === turn.unresolvedReply.run &&
      (turn.run.outcome === 'timeout' || turn.run.outcome === 'error')
    ) {
      const { reply, sendTimeoutNoticeId } = turn.unresolvedReply;
      if (sendTimeoutNoticeId) {
        // Without a POST acknowledgement, a recent reply alone is not proof of delivery.
        const request = state.items.find((item) => item.id === reply.requestMessageId);
        if (request?.kind !== 'message' || !request.historySeq) return;
      }
      const answer = findReplyResult(reply);
      if (!answer) return;
      if (answer.kind === 'separator') return interruptPendingReply(answer);
      if (sendTimeoutNoticeId) {
        if (!answer.historySeq) return;
        state.items = state.items.filter((item) => item.id !== sendTimeoutNoticeId);
      }
      // Only reconcile the latest unresolved request. A newer send clears
      // this reference, so its answer cannot retroactively finish this run.
      const { progressMessageId } = turn.run;
      const anchor = state.items.find((item) => item.id === progressMessageId);
      if (anchor?.kind !== 'message' || anchor.role !== 'being')
        turn.run.progressMessageId = answer.id;
      turn.run.end = Date.now();
      turn.run.outcome = turn.run.status = 'done';
      turn.run.replyConfirmed = true;
      turn.run.label = t('replied');
      turn.run.hint = '';
      turn.run.replyWait = undefined;
      logReplyWait('late-reply', turn.unresolvedReply.reply);
      rememberFailure(reply.requestMessageId, null);
      turn.unresolvedReply = null;
      onReplyConfirmed();
      changed();
    }
  }
  return {
    stopCatchUpWatcher,
    startCatchUpWatcher,
    settleReplyBoundary,
    interruptPendingReply,
    findReplyResult,
    settlePendingReply,
    settleHistoryReply,
    captureActivity,
    reconcileActivity,
    recordProgress,
  };
}
