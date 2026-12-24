import type { ChatItem, Message } from '../models/chat';
import type { Run, ReplyWaitDiagnostics } from '../../shared/models/chat-activity';
import type { ReplayCursor, STALL_MS } from './recovery';

export type PendingReply = {
  baseline: Set<ChatItem>;
  submittedAt: number;
  /** First stream of this submission, retained through timeout and replay. */
  streamId?: string;
  /** A tracked desktop POST without a stream ID can only use its own response. */
  directReply?: Message | null;
  permissionPlan?: string;
  requestMessageId?: string;
  phase: 'queued' | 'processing' | 'reply';
  diagnostics: ReplyWaitDiagnostics;
  waitDeadline?: number;
  interrupted?: boolean;
  workLoopStopped?: boolean;
  // A routed callback may only take over a request sent into that active stream.
  interruptedStreamId?: string;
  // An accepted interrupt shares the reader but cannot consume the preceding answer.
  followUp?: PendingReply;
  // A subsequent continuation can arrive before the admission for this segment.
  provisional?: { answer: Message; run: Run };
  // A 202 changes the admission state, not the owner of the shared reader.
  previous?: { streamId?: string; answer?: Message; continued: boolean };
  idleSince?: number;
  idleObservedAt?: number;
  terminalObservedAt?: number;
};

// One scene owns the current reader and reply. A transport may stay open
// across several replies, and an accepted reply may outlive its reader.
export class StreamTurn {
  run: Run | null = null;
  pendingReply: PendingReply | null = null;
  // A timeout or disconnected reader releases the queue, not the identity of the last wait.
  // A timeout or a tool loop cutoff releases the queue without discarding a late answer.
  unresolvedReply: {
    reply: PendingReply;
    run: Run;
    sendTimeoutNoticeId?: string;
    historyConfirmed?: () => void;
  } | null = null;
  releasedReply: { reply: PendingReply; run: Run } | null = null;
  settled = false;
  stopped = false;
  context = '';
  status = 'connected';
  phase: keyof typeof STALL_MS = 'awaiting_first';
  lastProgressAt = Date.now();

  sessionId: string | null = null;
  // Only this POST or evidence tied to its own stream can acknowledge the send.
  delivery?: {
    reply: PendingReply;
    attachment: boolean;
    confirm(): void;
    // The reader can yield before history catches up with the original POST.
    yielded?: { run: Run; next: PendingReply };
  };
  streamId: string | null = null;
  lastStreamId: string | null = null;
  reader: AbortController | null = null;
  streaming = false;
  routed = false;
  recovery: ReplayCursor | null = null;
  lastServerError?: string;
  transportProgressAt = this.lastProgressAt;
  // Only the current reader or poller may commit events at this cursor.
  epoch = 0;
  seq = 0;

  autonomous = false;
  autonomousOrigin?: string;
  autonomousHandedOff = false;
  proactiveReplay = false;
  replayTransportOnly = false;
  replaySceneId?: string;
  replayingSettledReply = false;
  replayRunStartedAt?: number;

  get recoveryId() {
    return this.streamId || this.lastStreamId;
  }
}
