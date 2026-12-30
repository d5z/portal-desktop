import type { StreamContext } from './types';
import { t } from '../../locales/chat-runtime';
import type { createStreamActivity } from './stream-activity';
import type { ReplyWaitDiagnostics } from '../../shared/models/chat-activity';
import type { createConnectionMonitor } from './transport';
import { messageScene } from '../models/scenes';
import { ChatEventDecoder, PROGRESS_EVENTS } from '../../../shared/chat/sse';
import {
  isActiveStream,
  probeStream,
  makeStallTracker,
  STALL_GIVEUP_MS,
  isProgressEvent,
  type ActiveStream,
  type ReplayCursor,
  type RoutedEvent,
} from './recovery';

// Live SSE and replay share one writer epoch, cursor and foreground stall budget.
export function createStreamReader(
  { state, turn, lifetime, transport, scheduler, changed }: StreamContext,
  {
    monitor,
    activity,
    publishStreamState,
    recoverViaHistory,
    queueDisconnectRecovery,
    replayStream,
    processReplayEvent,
    finalizeReplayStream,
  }: {
    monitor: ReturnType<typeof createConnectionMonitor>;
    activity: ReturnType<typeof createStreamActivity>;
    publishStreamState(): void;
    recoverViaHistory(): Promise<boolean>;
    queueDisconnectRecovery(streamId: string, seq: number): void;
    replayStream(data: ActiveStream): void;
    processReplayEvent(type: string, data: RoutedEvent, seq?: number): void;
    finalizeReplayStream(): void;
  },
) {
  const { apiUrl, fetch, traceNetwork } = transport;
  const { setInterval, clearInterval, setTimeout, clearTimeout, visibilityState } = scheduler;
  const { setHint, stalledForMs, updateStallHint, stallBudgetMs } = activity;
  const { setConnState } = monitor;
  let activeStreamPollTimer: ReturnType<typeof setTimeout> = null;

  function cancelPoll() {
    clearTimeout(activeStreamPollTimer);
    activeStreamPollTimer = null;
  }
  async function checkActiveStream(): Promise<NonNullable<ReplyWaitDiagnostics['active']>> {
    const epoch = turn.epoch;
    const request = transport.revision;
    let status: number | undefined;
    try {
      const prefetched = await transport.takePrefetch('active');
      const res =
        prefetched ||
        (await fetch(apiUrl('/api/stream/active'), {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        }));
      status = res.status;
      if (status === 204) return { at: Date.now(), status, state: 'idle' };
      if (!res.ok) return { at: Date.now(), status, state: 'unavailable' };
      let data: unknown = await res.json();
      if (!isActiveStream(data)) return { at: Date.now(), status, state: 'unavailable' };
      // Startup loads history after requesting this snapshot. A reply can finish
      // between the two responses: replaying that older buffer would briefly
      // duplicate the answer already restored from history.
      if (
        prefetched &&
        !data.finished &&
        state.items.some(
          (item) => item.kind === 'message' && item.role === 'being' && item.historySeq,
        )
      ) {
        const fresh = await fetch(apiUrl('/api/stream/active'), {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        });
        status = fresh.status;
        if (status === 204) return { at: Date.now(), status, state: 'idle' };
        if (!fresh.ok) return { at: Date.now(), status, state: 'unavailable' };
        data = await fresh.json();
        if (!isActiveStream(data)) return { at: Date.now(), status, state: 'unavailable' };
      }
      // A local send or another recovery may have taken ownership while the
      // discovery request was in flight. Do not replace that newer transport.
      if (
        !lifetime.aborted &&
        epoch === turn.epoch &&
        request === transport.revision &&
        !turn.streaming
      )
        discoverActiveStream(data);
      return {
        at: Date.now(),
        status,
        state: data.finished ? 'finished' : 'running',
        streamId: data.stream_id,
        sceneId: messageScene(data).sceneId,
      };
    } catch (e) {
      if (!lifetime.aborted)
        traceNetwork('active-check-error', {
          status,
          kind: e instanceof Error ? e.name : undefined,
        });
      return { at: Date.now(), status, state: 'unavailable' };
    }
  }

  function discoverActiveStream(data: ActiveStream) {
    if (lifetime.aborted || turn.streaming || transport.inFlight) return;
    traceNetwork('active', {
      streamId: data.stream_id,
      origin: data.origin,
      activeSceneId: data.scene_id ?? null,
      finished: data.finished,
      nextSeq: data.next_seq,
      eventCount: data.events?.length || 0,
    });
    if (data.finished) return;
    // Autonomous events without a scene stay global even when a room is selected.
    const replay =
      data.origin && data.origin !== 'human' && !Object.hasOwn(data, 'scene_id')
        ? { ...data, scene_id: null }
        : data;
    replayStream(replay);
  }

  async function consumeChatStream(
    res: Response,
    onEvent: (type: string, data: RoutedEvent) => boolean,
    onEnd: () => void,
  ): Promise<'done' | 'server_error' | 'handed_off' | ReplayCursor> {
    turn.routed = false;
    let streamTimeoutId: ReturnType<typeof setInterval> = null;
    let watchdogAborted = false;
    turn.stopped = false;
    const myEpoch = ++turn.epoch;
    let sawServerError = false;
    let sawSceneEvent = false;
    let cutoverRequest: ReplayCursor | null = null;
    let historyRecoveryRequested = false;
    const killWatchdog = () => {
      if (streamTimeoutId) {
        clearInterval(streamTimeoutId);
        streamTimeoutId = null;
      }
    };
    const abortReader = () => {
      killWatchdog();
      turn.reader?.abort();
    };
    const hardTimeout = () => {
      watchdogAborted = true;
      abortReader();
    };

    // Probe the server before interrupting a quiet stream.
    async function onWatchdogExpired(tracker: ReturnType<typeof makeStallTracker>) {
      const sid = turn.recoveryId;
      if (!sid) {
        hardTimeout();
        return;
      }

      const seq = turn.seq;
      const verdict = await probeStream(transport, sid, seq);
      // The reader can finish, yield ownership or receive new events during the probe.
      if (
        streamTimeoutId === null ||
        myEpoch !== turn.epoch ||
        turn.seq !== seq ||
        turn.recoveryId !== sid
      )
        return;

      switch (verdict) {
        case 'progressing':
        case 'finished':
          cutoverRequest = { streamId: sid, localSeq: turn.seq };
          abortReader();
          return;
        case 'gone':
        case 'superseded':
          historyRecoveryRequested = true;
          abortReader();
          return;
        case 'stalled': {
          const { totalMs, nextInMs } = tracker.onStalled();
          if (totalMs >= STALL_GIVEUP_MS) {
            hardTimeout();
            return;
          }
          setHint(t('serverIdle', { value: Math.round(nextInMs / 1000) }));
          return;
        }
        case 'unreachable':
        default: {
          const { totalMs } = tracker.onStalled();
          setConnState(navigator.onLine === false ? 'offline' : 'reconnecting');
          if (totalMs >= STALL_GIVEUP_MS) hardTimeout();
          return;
        }
      }
    }

    try {
      if (!res.body) throw new TypeError(t('serviceUnavailable'));
      const reader = res.body.getReader();
      const decoder = new ChatEventDecoder();

      const stall = makeStallTracker();
      let watchdogBusy = false;

      streamTimeoutId = setInterval(() => {
        if (visibilityState() === 'hidden') return;
        if (watchdogBusy || turn.stopped) return;
        const stalledFor = stalledForMs();
        updateStallHint(stalledFor);
        if (stalledFor < stallBudgetMs()) return;
        if (!stall.dueForProbe()) return;
        watchdogBusy = true;
        onWatchdogExpired(stall)
          .catch((err) => console.warn('watchdog probe failed:', err))
          .finally(() => {
            watchdogBusy = false;
          });
      }, 5000);

      while (true) {
        const { done, value } = await reader.read();
        if (done || myEpoch !== turn.epoch) {
          killWatchdog();
          break;
        }
        // Only reply events count as progress. Transport bytes include heartbeats.

        for (const { event: eventType, data: rawData } of decoder.push(value)) {
          // Untyped data/keepalives are not entries in Heart's replay log.
          if (eventType === 'message') continue;
          let data: RoutedEvent;
          try {
            data = JSON.parse(rawData);
          } catch (error) {
            if (rawData.startsWith('{') || rawData.startsWith('['))
              traceNetwork('sse-event-error', {
                kind: error instanceof Error ? error.name : undefined,
                streamId: turn.streamId,
                seq: turn.seq,
              });
            continue;
          }
          if (!data || typeof data !== 'object') continue;
          // Initial transport meta has no replay sequence. Continuation and
          // persistence acknowledgements belong to the replay event log.
          if (eventType && (eventType !== 'meta' || data.continuation === true || data.persisted)) {
            turn.seq++;
            if (isProgressEvent(eventType, data)) {
              turn.transportProgressAt = Date.now();
              stall.reset();
            }
          }

          if (!onEvent(eventType, data)) continue;
          if (PROGRESS_EVENTS.has(eventType)) sawSceneEvent = true;
          if (eventType === 'error') sawServerError = true;
        }
      }

      if (myEpoch !== turn.epoch) return 'handed_off';
      onEnd();
      traceNetwork('sse-exit', {
        reason: 'eof',
        streamId: turn.recoveryId,
        seq: turn.seq,
        sawSceneEvent,
        awaitingReply: !!turn.pendingReply,
      });
      return sawServerError ? 'server_error' : 'done';
    } catch (e) {
      if (myEpoch !== turn.epoch) return 'handed_off';
      traceNetwork('sse-exit', {
        reason: watchdogAborted ? 'watchdog' : 'reader-error',
        kind: e instanceof Error ? e.name : undefined,
        streamId: turn.recoveryId,
        seq: turn.seq,
        sawSceneEvent,
        awaitingReply: !!turn.pendingReply,
      });
      // A reply delta proves the POST reached Heart even without a replay ID.
      // Reconcile the partial bubble before offering any resend.
      if (
        !state.desktop &&
        e instanceof TypeError &&
        sawSceneEvent &&
        !turn.recoveryId &&
        !sawServerError &&
        !turn.stopped &&
        !lifetime.aborted
      ) {
        killWatchdog();
        await recoverViaHistory();
        return 'handed_off';
      }
      if (e instanceof Error && e.name === 'AbortError') {
        if (watchdogAborted) throw new DOMException('Stream stalled', 'TimeoutError');
        if (cutoverRequest) return cutoverRequest;
        if (historyRecoveryRequested) {
          await recoverViaHistory();
          return 'handed_off';
        }
      }
      throw e;
    } finally {
      killWatchdog();
    }
  }

  // Replay follows the server while it makes progress. As with live SSE,
  // only inactivity or a transport failure triggers recovery.
  const POLL_MAX_NET_FAILS = 6;

  function pollActiveStream(streamId: string, lastSeq: number) {
    let interval = 500;
    const MAX_INTERVAL = 5000;
    let cursor = lastSeq;
    let netFails = 0;
    const stall = makeStallTracker();
    const myEpoch = ++turn.epoch;

    const reschedule = () => {
      if (turn.streaming && myEpoch === turn.epoch)
        activeStreamPollTimer = setTimeout(poll, interval);
    };

    const poll = async () => {
      activeStreamPollTimer = null;
      if (!turn.streaming) return;
      if (myEpoch !== turn.epoch) return;
      if (turn.streamId && turn.streamId !== streamId) return;

      const progressBefore = turn.transportProgressAt;
      try {
        const res = await fetch(apiUrl(`/api/stream/active?after=${cursor}`), {
          cache: 'no-store',
          signal: AbortSignal.timeout(15000),
        });
        if (lifetime.aborted || !turn.streaming || myEpoch !== turn.epoch) return;
        if (res.status === 204) {
          // Reconcile against history when the server has retired its replay buffer.
          await recoverViaHistory();
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const data: unknown = await res.json();
        if (lifetime.aborted || !turn.streaming || myEpoch !== turn.epoch) return;
        if (!isActiveStream(data)) throw new TypeError('Invalid active stream response');
        netFails = 0;
        if (monitor.status === 'reconnecting' || monitor.status === 'offline')
          setConnState('online');
        traceNetwork('active-poll', {
          streamId: data.stream_id,
          origin: data.origin,
          activeSceneId: data.scene_id ?? null,
          finished: data.finished,
          nextSeq: data.next_seq,
          after: cursor,
          eventCount: data.events?.length || 0,
        });
        if (data.stream_id !== streamId) {
          await recoverViaHistory();
          return;
        }
        if (turn.replayTransportOnly && Object.hasOwn(data, 'scene_id')) {
          const sceneId = messageScene(data).sceneId;
          if (sceneId !== turn.replaySceneId) {
            turn.replaySceneId = sceneId;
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
            turn.seq = cursor;
          }
          if (!turn.streaming || myEpoch !== turn.epoch) return;
        }

        if (data.finished) {
          finalizeReplayStream();
          return;
        }
      } catch (e) {
        if (lifetime.aborted || !turn.streaming || myEpoch !== turn.epoch) return;
        netFails++;
        console.warn('pollActiveStream error:', e);
        if (netFails >= 2) {
          setConnState(navigator.onLine === false ? 'offline' : 'reconnecting');
        }
        if (netFails >= POLL_MAX_NET_FAILS) {
          console.warn(
            'pollActiveStream: giving up polling, handing off to connection state machine',
          );
          queueDisconnectRecovery(streamId, cursor);
          turn.streaming = false;
          publishStreamState();
          return;
        }
      }

      if (turn.transportProgressAt !== progressBefore) {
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
              console.warn('pollActiveStream: stalled past budget, falling back to history');
              await recoverViaHistory();
              return;
            }
            setHint(t('serverIdle', { value: Math.round(nextInMs / 1000) }));
          }
        }
      }

      reschedule();
    };

    activeStreamPollTimer = setTimeout(poll, interval);
  }

  return {
    cancelPoll,
    checkActiveStream,
    discoverActiveStream,
    pollActiveStream,
    consumeChatStream,
  };
}
