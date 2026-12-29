import { t } from '../../locales/chat-runtime';
import type { StreamContext } from './types';
import { t as commonText } from '../../shared/locales/common';
import { RunActivity } from '../models/run-activity';
import { CHAT_SCENE_ACTIVITY_LABELS, type ChatSceneActivity } from '../../../shared/chat/activity';
import type { Message } from '../models/chat';
import { STALL_MS } from './recovery';

export function createStreamActivity(
  { state, turn, scheduler, changed }: StreamContext,
  nextId: () => number,
) {
  const {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame,
    cancelAnimationFrame,
    listen,
    visibilityState,
  } = scheduler;
  function anchorRunToMessage(message: Message) {
    if (!turn.run || turn.run.end || turn.run.sceneId !== message.sceneId) return;
    if (
      message.role === 'being' &&
      message.requestMessageId &&
      turn.pendingReply?.splice &&
      message.requestMessageId !== turn.pendingReply.requestMessageId
    )
      return;
    const { progressMessageId } = turn.run;
    const previous = state.items.find((item) => item.id === progressMessageId);
    if (message.role === 'user' || previous?.kind !== 'message' || previous.role !== 'being')
      turn.run.progressMessageId = message.id;
  }
  // Read-only projection shared by the transcript and scene list. Transport,
  // history and queue ownership remain with their existing event handlers.
  function activeActivity(): ChatSceneActivity | null {
    if (turn.replayTransportOnly && !turn.pendingReply) return null;
    if (turn.recovery) return 'reconnecting';
    if (turn.pendingReply && (turn.pendingReply.phase !== 'processing' || !turn.streaming))
      return turn.pendingReply.phase === 'queued' ? 'queued' : 'waiting';
    if (!turn.streaming || turn.settled) return null;
    if (turn.phase === 'tool' && activityLog.latestTool) return 'working';
    return turn.phase === 'text' ? 'replying' : 'thinking';
  }
  function updateRun(finished = false) {
    if (turn.replayingSettledReply) return;
    if (turn.replayTransportOnly && !turn.pendingReply) return;
    if (turn.settled) return;
    // The HTTP receipt can finish the run before the aborted SSE reader cleans
    // up its thinking state. That cleanup must not create a second stopped run.
    if (turn.stopped && turn.run?.end) return;
    if (!turn.run || turn.run.end) {
      if ((!turn.streaming && !turn.pendingReply) || finished) return;
      turn.run = {
        ...state.activeScene,
        kind: 'run',
        autonomousOrigin: turn.autonomous ? turn.autonomousOrigin : undefined,
        streamId: turn.streamId || undefined,
        id: `run-${nextId()}`,
        progressMessageId: turn.pendingReply?.requestMessageId,
        remoteReply: !turn.pendingReply && !turn.autonomous && !turn.proactiveReplay,
        entries: [],
        start: turn.replayRunStartedAt ?? Date.now(),
        label: t('thinkingStatus'),
        hint: '',
        context: turn.context,
        arg: '',
      };
      state.items.push(turn.run);
      turn.replayRunStartedAt = undefined;
    }
    const run = turn.run;
    if (activityLog.length || !run.entries.length || turn.streaming)
      run.entries = snapshotActivity();
    const activity = activeActivity();
    const waiting = activity === 'queued' || activity === 'waiting' || activity === 'reconnecting';
    const lastTool = activity === 'working' ? activityLog.latestTool : undefined;
    run.waitingForReply = !!turn.pendingReply && waiting;
    run.replyWait = waiting ? turn.pendingReply?.diagnostics : undefined;
    run.arg = lastTool?.arg || '';
    run.hint = hint;
    if (finished || (!turn.streaming && !waiting)) {
      run.end = Date.now();
      const error = typeof turn.status === 'object' ? turn.status.error : undefined;
      run.outcome = turn.stopped ? 'stopped' : error ? 'error' : 'done';
      run.label = turn.stopped ? t('stopped') : error || (finished ? t('processed') : t('ended'));
      run.hint = '';
      run.status = run.outcome;
    } else {
      const status = activity || 'thinking';
      run.status = status;
      run.label =
        status === 'queued'
          ? t('messageReceived')
          : status === 'waiting' && turn.pendingReply?.interrupted
            ? t('waitingForReplyToResume')
            : status === 'working' && lastTool
              ? t('runningValue', { value: lastTool.name || commonText('tool') })
              : CHAT_SCENE_ACTIVITY_LABELS[status];
    }
  }
  const activityLog = new RunActivity();
  let hideTimer: ReturnType<typeof setTimeout> = null;
  let elapsedTimer: ReturnType<typeof setInterval> = null;
  let activityVisible = false;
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
    activityVisible = true;
    clearTimeout(hideTimer);
    clearInterval(elapsedTimer);
    elapsedTimer = setInterval(() => {
      if (turn.streaming) updateStallHint(stalledForMs());
      updateRun();
      changed();
    }, 1000);
    updateRun();
    changed();
  }

  // Explain a long wait before the watchdog starts probing.
  let hint = '';

  function setHint(text: string) {
    const next = text || '';
    if (hint === next) return;
    hint = next;
    updateRun();
    changed();
  }

  function clearHint() {
    setHint('');
  }

  function updateStallHint(stalledFor: number) {
    if (!turn.streaming) return;
    const budget = stallBudgetMs();
    if (stalledFor < budget * 0.6) {
      clearHint();
      return;
    }
    const secs = Math.round(stalledFor / 1000);
    if (turn.phase === 'tool') {
      setHint(
        t('toolRunning', { value: activityLog.latestTool?.name || commonText('tool'), secs }),
      );
    } else if (turn.phase === 'awaiting_first') {
      setHint(t('firstResponsePending', { secs }));
    } else {
      setHint(t('replyPending', { secs }));
    }
  }

  function hideActivity() {
    if (!elapsedTimer && !activityVisible && !hint) return;
    clearInterval(elapsedTimer);
    elapsedTimer = null;
    activityVisible = false;
    hint = '';
    updateRun();
    changed();
  }

  function finishActivity(finished = !turn.streaming && !turn.pendingReply) {
    activityLog.finishReasoning();
    updateRun(finished);
    clearInterval(elapsedTimer);
    elapsedTimer = null;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideActivity, 1500);
    changed();
    // The transport can close before history confirms the reply.
    if (!turn.streaming && !turn.pendingReply) activityLog.reset();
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

  let hiddenAt: number | null = null; // Only foreground time counts toward the stall budget.

  function resetLiveProgress() {
    turn.seq = 0;
    turn.phase = 'awaiting_first';
    turn.transportProgressAt = turn.lastProgressAt = Date.now();
    hiddenAt = visibilityState() === 'hidden' ? Date.now() : null;
    clearHint();
  }

  function stallBudgetMs() {
    return STALL_MS[turn.phase];
  }
  function stalledForMs() {
    const now = hiddenAt || Date.now();
    return Math.max(0, now - turn.transportProgressAt);
  }

  // Exclude the entire hidden interval from the next watchdog check.
  listen(globalThis.document, 'visibilitychange', () => {
    if (visibilityState() === 'hidden') {
      if (!hiddenAt) hiddenAt = Date.now();
    } else if (hiddenAt) {
      turn.lastProgressAt += Date.now() - hiddenAt;
      turn.transportProgressAt += Date.now() - hiddenAt;
      hiddenAt = null;
    }
  });

  function appendReasoning(delta: string) {
    const phase = activityLog.appendReasoning(delta);
    // Publish the first packet immediately, then batch previews until paint.
    if (phase === 'continued' && turn.run?.status === 'thinking' && elapsedTimer !== null) {
      if (delta && reasoningFrame === null) {
        reasoningFrame = requestAnimationFrame(() => {
          reasoningFrame = null;
          updateRun();
          state.frameChanged();
        });
      }
      return false;
    }

    return true;
  }
  return {
    activityLog,
    activeActivity,
    anchorRunToMessage,
    updateRun,
    clearActivityLog,
    snapshotActivity,
    showActivity,
    setHint,
    clearHint,
    updateStallHint,
    hideActivity,
    finishActivity,
    showThinkingIndicator,
    removeThinkingIndicator,
    resetLiveProgress,
    stalledForMs,
    stallBudgetMs,
    appendReasoning,
  };
}
