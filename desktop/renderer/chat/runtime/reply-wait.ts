import type { PendingReply } from './stream-turn';
import type { StreamContext } from './types';
import { t } from '../../locales/chat-runtime';
import type { createStreamActivity } from './stream-activity';
import type { ChatItem, Message } from '../models/chat';
import type { ReplyWaitDiagnostics, Run } from '../../shared/models/chat-activity';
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
    onReplyConfirmed,
    restoredHistory,
    reconcileHistory,
    refreshHistory,
    checkActiveStream,
    recoverViaHistory,
    publishStreamState,
  }: {
    activity: ReturnType<typeof createStreamActivity>;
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
  // Reserve ownership before the POST. An open reader can outlive its
  // previous reply, so even the first splice must have a place in the chain.
  function reserveFollowUp(segment: PendingReply) {
    let tail = turn.pendingReply;
    if (tail) {
      while (tail.followUp) tail = tail.followUp;
      tail.followUp = segment;
      return;
    }
    // New reasoning can reopen the reader after its reply was settled.
    // Its first continuation still belongs to this head, never to its tail.
    segment.previous = { streamId: turn.streamId ?? undefined, continued: false };
    if (turn.settled) {
      activity.clearActivityLog();
      turn.run = null;
    }
    turn.settled = false;
    turn.pendingReply = segment;
  }

  function acceptFollowUp(segment: PendingReply) {
    if (lifetime.aborted) return;
    if (segment.provisional) {
      const { answer, run } = segment.provisional;
      segment.provisional = undefined;
      confirmReply(segment, answer, run);
    } else if (turn.pendingReply === segment || turn.releasedReply?.reply === segment) {
      if (!settleReply() && turn.pendingReply === segment) startCatchUpWatcher();
    }
  }

  function discardFollowUp(segment: PendingReply, rejected: boolean) {
    if (turn.pendingReply === segment) {
      stopCatchUpWatcher();
      turn.pendingReply = null;
      const next = segment.followUp;
      if (rejected && next && segment.previous?.continued) {
        // The server skipped this rejected input. Keep the open continuation
        // and its evidence with the next candidate until admission is known.
        next.previous = segment.previous;
        next.streamId = segment.streamId;
        segment.followUp = undefined;
        turn.pendingReply = next;
        if (turn.run) turn.run.progressMessageId = next.requestMessageId;
        publishStreamState();
        if (!settleReply()) startCatchUpWatcher();
        return;
      }
      if (turn.run && !turn.run.end) activity.finishActivity(true);
      activateFollowUp(segment);
      publishStreamState();
      return;
    }
    let prior = turn.pendingReply;
    while (prior?.followUp && prior.followUp !== segment) prior = prior.followUp;
    if (prior?.followUp === segment) prior.followUp = segment.followUp;
  }

  function activateFollowUp(reply: PendingReply, answer?: Message) {
    const next = reply.followUp;
    if (!next) return;
    reply.followUp = undefined;
    // Split the activity at the reader boundary, independently of HTTP arrival
    // order. Only a later positive admission may confirm this completed segment.
    if (!answer && turn.run && reply.interrupted && reply.diagnostics.httpStatus === undefined) {
      answer = findPendingReply(reply);
      if (answer) reply.provisional = { answer, run: turn.run };
    }
    // Retain the snapshot from submission. A single history read may have
    // delivered both answers. Only exclude evidence owned by the first turn.
    next.previous = {
      streamId: reply.streamId ?? turn.streamId ?? undefined,
      answer,
      continued: false,
    };
    for (const item of reply.baseline) next.baseline.add(item);
    if (answer) next.baseline.add(answer);
    else if (turn.run && turn.delivery?.reply === reply)
      turn.delivery.yielded = { run: turn.run, next };
    if (turn.run && !turn.run.end) activity.finishActivity(true);
    activity.clearActivityLog();
    turn.run = null;
    turn.settled = false;
    turn.pendingReply = next;
    startCatchUpWatcher();
    publishStreamState();
    if (answer) settleReply();
  }

  function settleReplyBoundary(boundary: NonNullable<ReplyWaitDiagnostics['boundary']>) {
    if (turn.pendingReply && turn.pendingReply.phase !== 'queued')
      turn.pendingReply.diagnostics.boundary = boundary;
    if (!turn.pendingReply) return;
    if (
      turn.pendingReply.directReply === undefined &&
      !turn.delivery &&
      !turn.pendingReply.previous
    ) {
      if (settlePendingReply()) return;
    } else if (settleReply()) return;
    // Heart can end a breath during a scene switch without emitting a reply.
    // Keep the submitted request unresolved instead of showing a success check.
    turn.pendingReply.phase = 'reply';
    startCatchUpWatcher();
    publishStreamState();
  }
  function timeoutReply(idle = false) {
    const reply = turn.pendingReply;
    if (!reply) return;
    logReplyWait('timeout', reply, idle ? 'server-idle' : 'deadline');
    releaseReply();
    activityLog.finishReasoning();
    if (turn.run && !turn.run.end) {
      turn.run.entries = snapshotActivity();
      turn.run.end = Date.now();
      turn.run.waitingForReply = false;
      turn.run.replyWait = reply.diagnostics;
      turn.run.replyConfirmed = false;
      turn.run.outcome = turn.run.status = 'timeout';
      turn.run.label = t('waitTimedOutResultUnconfirmed');
      turn.run.hint = idle ? t('idleTimeout') : t('replyTimeout');
    }
    turn.settled = true;
    if (!turn.streaming) activity.hideActivity();
    changed();
  }
  function finishPendingReply(result: Message | 'no-reply' | 'server-idle' | 'deadline') {
    if (!turn.pendingReply) return;
    const answer = typeof result === 'object' ? result : undefined;
    const timeout = result === 'server-idle' || result === 'deadline' ? result : undefined;
    const cutoff = turn.pendingReply.workLoopStopped;
    const outcome = answer ? 'done' : timeout ? 'timeout' : 'error';
    const event = cutoff ? 'work-loop-stopped' : 'no-reply';
    logReplyWait(answer ? 'replied' : timeout ? 'timeout' : event, turn.pendingReply, timeout);
    const unresolved = !answer && turn.run ? { reply: turn.pendingReply, run: turn.run } : null;
    // A late answer to a tracked POST still needs its original stream identity.
    if (unresolved && unresolved.reply.directReply !== undefined) {
      turn.releasedReply = unresolved;
      turn.unresolvedReply = null;
    } else turn.unresolvedReply = unresolved;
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
  function releaseReply() {
    const reply = turn.pendingReply;
    if (!reply) return;
    turn.releasedReply = turn.run ? { reply, run: turn.run } : null;
    turn.pendingReply = null;
    stopCatchUpWatcher();
  }

  function isFinalReplyFor(item: ChatItem, streamId?: string | null): item is Message {
    if (
      item.kind !== 'message' ||
      item.role !== 'being' ||
      item.proactive ||
      item.replyStreamConflict ||
      item.streaming ||
      item.interim ||
      !item.text.trim() ||
      !inCurrentScene(item, state.currentScene)
    )
      return false;
    if (!streamId) return true;
    // Unnumbered legacy web history can still settle its original wait.
    // Desktop sends with a known stream require a matching final receipt.
    if (item.replyStreamId) return item.replyStreamId === streamId;
    if (item.persistedStreamId !== streamId) return !state.desktop && !item.persistedStreamId;
    return item.persistedFrom === 'final';
  }

  function belongsToSegment(item: Message, reply: PendingReply) {
    const previous = reply.previous;
    const id = item.replyStreamId || item.persistedStreamId;
    if (previous) {
      if (
        previous.answer?.historySeq &&
        item.historySeq &&
        item.historySeq <= previous.answer.historySeq
      )
        return false;
      if (!previous.continued && (!id || id === previous.streamId)) return false;
      // A timestamp after an interrupt is not proof of authorship: the
      // original response can still be written before the reader yields.
      // Shared-stream history needs an earlier confirmed boundary, or a
      // direct bubble from the continuation itself.
      if (
        !previous.answer &&
        item.historySeq &&
        !item.replyStreamId &&
        (!previous.streamId || !reply.streamId || !id || id === previous.streamId)
      )
        return false;
      if (
        item.historySeq &&
        item.createdAt !== undefined &&
        item.createdAt < reply.submittedAt &&
        id === previous.streamId
      )
        return false;
    }
    const yielded = turn.delivery?.reply === reply && turn.delivery.yielded;
    if (!yielded) return true;
    // A continuation may reuse the stream ID. Never let its live response
    // clear the earlier POST. Only independent, dated history can do that.
    const next = yielded.next;
    return (
      !!item.historySeq &&
      ((!!next.streamId && next.streamId !== reply.streamId) ||
        (item.createdAt !== undefined && item.createdAt < next.submittedAt))
    );
  }

  function findPendingReply(reply = turn.pendingReply): Message | undefined {
    return reply
      ? state.items.find(
          (item): item is Message =>
            (!!reply.streamId || reply.directReply === undefined || reply.directReply === item) &&
            isFinalReplyFor(item, reply.streamId) &&
            belongsToSegment(item, reply) &&
            !reply.baseline.has(item) &&
            !restoredHistory?.has(item) &&
            (!Number.isFinite(item.createdAt) ||
              item.createdAt! >= Math.floor(reply.submittedAt / 1000) * 1000),
        )
      : undefined;
  }
  // One submission owns both the activity and its durable send. History,
  // live events and replay contribute evidence, never independent receipts.
  function settleReply() {
    if (lifetime.aborted || turn.replayingSettledReply) return;
    const delivery = turn.delivery;
    if (delivery?.yielded) {
      const prior = findPendingReply(delivery.reply);
      if (prior) {
        const { run, next } = delivery.yielded;
        next.baseline.add(prior);
        if (next.previous) next.previous.answer = prior;
        confirmReply(delivery.reply, prior, run);
      }
    }
    const pending = turn.pendingReply;
    const released = turn.releasedReply;
    const reply = pending ?? released?.reply;
    if (!reply || (reply.interrupted && reply.diagnostics.httpStatus === undefined)) return;
    const answer = findPendingReply(reply);
    if (!answer) {
      // Only an interruption in the echoed question's own history segment can end it.
      if (pending && !pending.previous && delivery?.reply === pending && !delivery.attachment) {
        const result = findReplyResult(pending);
        if (result?.kind === 'separator') {
          delivery.confirm();
          interruptPendingReply(result);
          return true;
        }
      }
      return;
    }
    if (pending) {
      turn.pendingReply = null;
      stopCatchUpWatcher();
      activityLog.finishReasoning();
    }
    turn.releasedReply = null;
    confirmReply(reply, answer, pending ? turn.run : released?.run, !!pending);
    activateFollowUp(reply, answer);
    return answer;
  }

  function confirmReply(reply: PendingReply, answer: Message, run?: Run | null, pending = false) {
    if (turn.delivery?.reply === reply) turn.delivery.confirm();
    if (run && run.outcome !== 'stopped') {
      anchorRunToMessage(answer, run);
      if (pending && !run.end) run.entries = snapshotActivity();
      run.end = Date.now();
      run.waitingForReply = false;
      run.replyWait = undefined;
      run.replyConfirmed = true;
      run.outcome = run.status = 'done';
      run.label = t('replied');
      run.hint = '';
    }
    if (run === turn.run) {
      turn.settled = true;
      onReplyConfirmed();
    }
    logReplyWait(pending ? 'replied' : 'late-reply', reply);
    changed();
  }
  function hasRequestEcho(reply: PendingReply) {
    return state.items.some(
      (item) =>
        item.kind === 'message' &&
        item.role === 'user' &&
        item.id === reply.requestMessageId &&
        item.historySeq,
    );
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
    const tracked = reply.directReply !== undefined || !!turn.delivery || !!reply.previous;
    const closed =
      (!tracked || (!reply.previous && !turn.delivery?.attachment)) &&
      diagnostics.httpStatus === 200 &&
      !!diagnostics.boundary &&
      diagnostics.boundary !== 'message-stop';
    const streamId = turn.recoveryId;
    const current = () =>
      !lifetime.aborted && generation === catchUpGeneration && turn.pendingReply === reply;
    const tick = async () => {
      catchUpTimer = null;
      if (generation !== catchUpGeneration || turn.pendingReply !== reply) return;
      if (tracked) {
        await reconcileHistory({ preserve: true });
        if (!current()) return;
        diagnostics.history = { at: Date.now(), failed: !!state.historyLoadFailed };
        if (settleReply()) return;
      }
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
      else if (!tracked) await reconcileHistory({ preserve: true });
      if (!current()) return;
      diagnostics.history = { at: Date.now(), failed: state.historyLoadFailed };
      if (tracked ? settleReply() : settlePendingReply()) return;
      if (ended && !state.historyLoadFailed && !turn.streaming && !transport.inFlight) {
        // EOF alone is not a receipt. Require server evidence for a tracked send.
        const echoed = hasRequestEcho(reply);
        if (!tracked || echoed || reply.workLoopStopped) {
          if (echoed && turn.delivery?.reply === reply && !turn.delivery.attachment)
            turn.delivery.confirm();
          finishPendingReply('no-reply');
          return;
        }
      }
      changed();
      if (!turn.pendingReply || catchUpTimer) return;
      if (!running && Date.now() >= deadline) {
        if (tracked) timeoutReply();
        else finishPendingReply('deadline');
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
      const findResult =
        turn.pendingReply?.directReply !== undefined ? findPendingReply : findReplyResult;
      if (drainingReader && !findResult()) {
        await reconcileHistory({ preserve: true });
        if (!isCurrent() || !findResult()) return;
      }
      traceNetwork('reset-stale-stream', {
        streamId: id || null,
        reason: !data ? 'gone' : data.finished ? 'finished' : 'superseded',
      });
      await recoverViaHistory(drainingReader ? 'checked' : undefined);
    } else {
      settleReply();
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
    if (settleReply()) return;
    traceNetwork('reset-orphaned-wait', {
      reason: 'server-idle-without-reply',
      idleMs: now - reply.idleSince!,
    });
    timeoutReply(true);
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
    if (
      turn.pendingReply?.directReply !== undefined ||
      turn.delivery ||
      turn.pendingReply?.previous ||
      turn.releasedReply
    ) {
      settleReply();
      return;
    }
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
        turn.unresolvedReply.historyConfirmed?.();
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
      turn.unresolvedReply = null;
      onReplyConfirmed();
      changed();
    }
  }
  return {
    stopCatchUpWatcher,
    startCatchUpWatcher,
    settleReplyBoundary,
    activateFollowUp,
    reserveFollowUp,
    acceptFollowUp,
    discardFollowUp,
    timeoutReply,
    isFinalReplyFor,
    findPendingReply,
    hasRequestEcho,
    settleReply,
    settleHistoryReply,
    interruptPendingReply,
    findReplyResult,
    releaseReply,
    captureActivity,
    reconcileActivity,
    recordProgress,
  };
}
