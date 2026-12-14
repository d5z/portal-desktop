import { messageScene } from '../models/scenes';
import type { createChatTransport } from './transport';

export type ActiveStream = {
  stream_id: string;
  finished: boolean;
  origin?: string;
  scene_id?: string | null;
  next_seq?: number;
  events?: { event: string; data?: RoutedEvent; seq?: number }[];
};
export type ReplayCursor = { streamId: string; localSeq: number };
export type RoutedEvent = Record<string, unknown> & {
  stream_id?: string;
  session_id?: string;
  message?: string;
  persisted?: {
    kind?: string;
    history_epoch?: string;
    stream_id?: string;
    seq?: number;
    from?: string;
  };
  delta?: string | { text?: string };
};

// A failed request is not evidence that a server has retired the stream.
export type ProbeVerdict =
  'gone' | 'unreachable' | 'superseded' | 'finished' | 'progressing' | 'stalled';

export function isActiveStream(value: unknown): value is ActiveStream {
  if (!value || typeof value !== 'object') return false;
  return (
    'stream_id' in value &&
    typeof value.stream_id === 'string' &&
    value.stream_id.length > 0 &&
    'finished' in value &&
    typeof value.finished === 'boolean'
  );
}

// Probe after the last observed sequence before replacing a slow connection.
export async function probeStream(
  transport: Pick<ReturnType<typeof createChatTransport>, 'fetch' | 'apiUrl'>,
  streamId: string,
  localSeq: number,
): Promise<ProbeVerdict> {
  try {
    const r = await transport.fetch(transport.apiUrl('/api/stream/active'), {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 204) return 'gone';
    if (!r.ok) return 'unreachable';
    const d: unknown = await r.json();
    if (!isActiveStream(d)) return 'unreachable';
    if (d.stream_id !== streamId) return 'superseded';
    const serverSeq = Math.max(0, (Number(d.next_seq) || 1) - 1);
    if (d.finished) return 'finished';
    if (serverSeq > localSeq) return 'progressing';
    return 'stalled';
  } catch {
    return 'unreachable';
  }
}

export function settledReplayEvents(
  events: NonNullable<ActiveStream['events']>,
  initialScene?: string,
) {
  // A fresh replay buffer contains already-settled replies too. Restore their
  // prose/acknowledgements, but do not time old tool logs as brand-new activity.
  const settledThrough = new Map<string | undefined, number>();
  let eventScene = initialScene;
  const eventScenes = events.map((item) => {
    if (Object.hasOwn(item.data || {}, 'scene_id')) eventScene = messageScene(item.data).sceneId;
    return eventScene;
  });
  events.forEach((item, index: number) => {
    // Only a later continuation proves these events belong to an older turn.
    // A stop without a continuation can be the reply a local 202 still awaits.
    if (item.event === 'meta' && item.data?.continuation === true)
      settledThrough.set(eventScenes[index], index - 1);
  });
  return eventScenes.map((scene, index) => index <= (settledThrough.get(scene) ?? -1));
}

// Heartbeats and usage counters never extend a reply deadline.
export const PROGRESS_EVENTS = new Set([
  'content_block_delta',
  'thinking',
  'reasoning',
  'tool_use',
  'tool_result',
  'message_stop',
  'error',
]);

export function isProgressEvent(
  type: string,
  data: { text?: unknown; delta?: string | { text?: string } },
) {
  if (type === 'content_block_delta') return typeof data.delta !== 'string' && !!data.delta?.text;
  if (type === 'thinking' || type === 'reasoning')
    return !!(data.text || (typeof data.delta === 'string' ? data.delta : data.delta?.text));
  return PROGRESS_EVENTS.has(type);
}

// Allow long-running tools more silence than text deltas.
export const STALL_MS = {
  awaiting_first: 75000,
  reasoning: 90000,
  text: 45000,
  tool: 300000,
};
const STALL_BACKOFF_MS = [30000, 60000, 120000];
export const STALL_GIVEUP_MS = 900000; // 15 min

export function makeStallTracker() {
  return {
    firstStalledAt: null as number | null,
    nextProbeAt: 0,
    backoffIdx: 0,
    reset() {
      this.firstStalledAt = null;
      this.nextProbeAt = 0;
      this.backoffIdx = 0;
    },
    dueForProbe() {
      return Date.now() >= this.nextProbeAt;
    },
    onStalled() {
      const now = Date.now();
      if (!this.firstStalledAt) this.firstStalledAt = now;
      const delay = STALL_BACKOFF_MS[Math.min(this.backoffIdx, STALL_BACKOFF_MS.length - 1)];
      this.backoffIdx++;
      this.nextProbeAt = now + delay;
      return { totalMs: now - this.firstStalledAt, nextInMs: delay };
    },
  };
}
