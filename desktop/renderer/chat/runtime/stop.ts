import type { StreamContext } from './types';
import { t } from '../../locales/chat-runtime';
import type { ChatItem, Message } from '../models/chat';
import type { Run } from '../../shared/models/chat-activity';
import type { createHistorySync } from '../history/sync';
import type { createTranscript } from './transcript';

export function markStoppedRun(run: Run, label: string) {
  run.end ??= Date.now();
  run.outcome = run.status = 'stopped';
  run.label = label;
  run.hint = '';
  run.waitingForReply = false;
  run.replyWait = undefined;
}

// Either the stop receipt or a persisted interruption marker can confirm the same request.
export function createStreamStop(
  { state, turn, lifetime, transport, scheduler, changed }: StreamContext,
  {
    history,
    transcript,
    onStopped,
  }: {
    history: ReturnType<typeof createHistorySync>;
    transcript: ReturnType<typeof createTranscript>;
    onStopped(): void;
  },
) {
  const { fetch, apiUrl, traceNetwork } = transport;
  const { setTimeout, clearTimeout } = scheduler;
  const { echoScenesMatch } = history.reconciler;
  const { removeMessage, addMessage, addMessageNotice, currentReplyBubble } = transcript;
  let stopNotice: { streamId: string | null; message: Message } | undefined;
  let stopAttempt:
    | {
        request: number;
        at: number;
        historyFloor: number;
        run: Run | null;
        confirmed: boolean;
        confirm: () => void;
      }
    | undefined;
  function acceptStopMarker(marker: Extract<ChatItem, { kind: 'separator' }>) {
    const attempt = stopAttempt;
    if (
      !attempt ||
      lifetime.aborted ||
      attempt.request !== transport.revision ||
      !marker.stopMarker ||
      !marker.historySeq ||
      marker.historySeq <= attempt.historyFloor ||
      marker.createdAt === undefined ||
      !Number.isFinite(marker.createdAt) ||
      marker.createdAt < Math.floor(attempt.at / 1000) * 1000 ||
      !echoScenesMatch(marker, attempt.run || state.currentScene)
    )
      return;
    // Only a durable interruption marker acknowledges a stop whose HTTP receipt
    // was lost. A partial reply or an ordinary message_stop is not confirmation.
    if (attempt.run) attempt.run.stopHistorySeq = marker.historySeq;
    attempt.confirm();
    changed();
  }
  async function stopCurrentTurn() {
    if (!turn.streaming || state.stopping) return;
    const streamId = () =>
      turn.streamId ||
      (turn.routed && state.desktop && !transport.homeChat ? turn.routedStreamId : null);
    const targetStreamId = streamId();
    const targetReader = turn.reader;
    const sender =
      !targetStreamId && targetReader && transport.readerSends.get(targetReader.signal);
    const targetRequest = transport.revision;
    const targetRun = turn.run;
    const sameTurn = () =>
      !lifetime.aborted &&
      turn.streaming &&
      transport.revision === targetRequest &&
      (targetStreamId
        ? streamId() === targetStreamId
        : !turn.streamId && turn.reader === targetReader);
    const attempt = {
      request: targetRequest,
      at: Date.now(),
      historyFloor: history.historyCursor(),
      run: targetRun,
      confirmed: false,
      confirm: () => {},
    };
    attempt.confirm = () => {
      if (attempt.confirmed) return;
      attempt.confirmed = true;
      if (stopNotice && stopNotice.streamId === targetStreamId) {
        removeMessage(stopNotice.message);
        stopNotice = undefined;
      }
      // A late acknowledgement must not abort a newer reader/turn.
      const endedTarget =
        !lifetime.aborted &&
        targetStreamId &&
        !turn.streaming &&
        transport.revision === targetRequest &&
        turn.run === targetRun;
      if (!sameTurn() && !endedTarget) {
        // Servers may close SSE before delivering the HTTP stop receipt. Update
        // only the captured run, even if another turn is already streaming.
        if (
          !lifetime.aborted &&
          targetStreamId &&
          targetRun?.end &&
          targetRun.outcome === 'done' &&
          state.items.includes(targetRun)
        ) {
          markStoppedRun(targetRun, t('stopped'));
        }
        return;
      }

      onStopped();
      if (targetRun && state.items.includes(targetRun))
        markStoppedRun(targetRun, targetStreamId ? t('stopped') : t('stoppedWaiting'));
      if (!targetStreamId) {
        addMessage('system', t('waitCanceled'));
      }
      changed();
    };
    stopAttempt = attempt;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    state.stopping = true;
    changed();
    try {
      // The proxy can already have decoded meta while the first frame is still
      // in transit. Explicitly retire this reader without stopping the service.
      if (sender) {
        const response = await fetch(apiUrl('/api/stop'), {
          method: 'POST',
          headers: { 'X-Portal-Chat-Send': sender },
          signal: controller.signal,
        });
        if (response.status !== 204) throw new Error('Local input stop not confirmed');
      }
      if (targetStreamId) {
        const response = await fetch(apiUrl('/api/stop'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(state.desktop &&
              !transport.homeChat && {
                'X-Portal-Stop-Stream': encodeURIComponent(targetStreamId),
              }),
          },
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
          traceNetwork('stop-response', {
            contentType: response.headers.get('content-type'),
            length: rawReceipt.length,
          });
          // Deployed Heart returns an empty 200 after stopping the breath.
          // JSON receipts still require an explicit positive acknowledgement;
          // a 202 or an arbitrary non-JSON body must never imply success.
          if (rawReceipt.trim() || response.status !== 200) {
            const receipt = JSON.parse(rawReceipt);
            if (
              !receipt ||
              (receipt.ok !== true && receipt.stopped !== true) ||
              receipt.ok === false ||
              receipt.stopped === false ||
              (receipt.stream_id && receipt.stream_id !== targetStreamId)
            )
              throw new Error('Invalid stop receipt');
          }
        }
      }
      attempt.confirm();
    } catch {
      for (const item of state.items)
        if (item.kind === 'separator' && item.stopMarker) acceptStopMarker(item);
      if (!attempt.confirmed && sameTurn()) {
        const notice =
          stopNotice && stopNotice.streamId === targetStreamId
            ? stopNotice.message
            : addMessageNotice(
                t(sender ? 'computerStopUnconfirmed' : 'stopRequestUnconfirmed'),
                currentReplyBubble(),
              );
        if (!notice) return;
        stopNotice = { streamId: targetStreamId, message: notice };
        notice.notice = 'stop';
        notice.statusRunId = targetRun?.id;
        notice.retryLabel = t('stopAgain');
        notice.retry = async () => {
          if (sameTurn()) await stopCurrentTurn();
          else {
            notice.retry = undefined;
            notice.text = t('turnAlreadyEnded');
            changed();
          }
        };
      }
    } finally {
      clearTimeout(timeout);
      if (stopAttempt === attempt) state.stopping = false;
      changed();
    }
  }

  return { stopCurrentTurn, acceptStopMarker };
}
