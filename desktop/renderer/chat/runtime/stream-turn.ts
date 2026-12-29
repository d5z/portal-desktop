import type { ChatItem, Message } from '../models/chat';
import type { Run, ReplyWaitDiagnostics } from '../../shared/models/chat-activity';
import type { ReplayCursor, STALL_MS } from './recovery';

// Local observations for one follow-up, including events that precede its
// HTTP receipt. Neither a transport cursor nor a session ID identifies a reply.
export type Splice = {
  request: number;
  requestMessageId: string;
  previousStopped: boolean;
  overlappingText: boolean;
  continued?: boolean;
  stoppedAfterContinuation?: boolean;
  missingHandoff?: boolean;
  ended?: boolean;
  // Text between submission and the first observable boundary.
  unassigned?: {
    owner?: string;
    prefix: Message | null;
    text: string;
    fragment?: Message | null;
    suffix: string;
  };
  // This stop may be late or a duplicate from the preceding segment.
  provisionalStop?: Message;
};

type PendingReply = {
  baseline: Set<ChatItem>;
  submittedAt: number;
  requestMessageId?: string;
  phase: 'queued' | 'processing' | 'reply';
  diagnostics: ReplyWaitDiagnostics;
  waitDeadline?: number;
  interrupted?: boolean;
  splice?: Splice;
  workLoopStopped?: boolean;
  idleSince?: number;
  idleObservedAt?: number;
  terminalObservedAt?: number;
};

// One scene owns the current reader and reply. A transport may stay open
// across several replies, and an accepted reply may outlive its reader.
export class StreamTurn {
  run: Run | null = null;
  private pending: PendingReply | null = null;
  // HTTP receipts can race each other and the shared SSE reader. Keep the
  // handoffs in submission order independently of the newest visible wait.
  readonly splices = new Map<number, Splice>();
  get pendingReply() {
    return this.pending;
  }
  set pendingReply(reply: PendingReply | null) {
    // Completing a wait retires its older submissions, even if their HTTP
    // responses are still in flight. A newer submission still owns its events.
    if (!reply?.splice && this.pending?.splice)
      this.retireSplicesThrough(this.pending.splice.request);
    this.pending = reply;
  }
  retireSplicesThrough(request: number) {
    for (const id of this.splices.keys()) if (id <= request) this.splices.delete(id);
  }
  get splice() {
    return this.splices.values().next().value ?? this.pendingReply?.splice;
  }
  advanceSplice(current: Splice) {
    if (this.splices.size < 2) return current;
    this.splices.delete(current.request);
    return this.splice!;
  }
  // Keep late results available after a timeout or a tool loop cutoff.
  unresolvedReply: {
    reply: PendingReply;
    run: Run;
    sendTimeoutNoticeId?: string;
    confirmDraft?: () => void;
  } | null = null;
  settled = false;
  stopped = false;
  context = '';
  status: 'connected' | 'thinking' | 'reconnecting' | { error: string } = 'connected';
  phase: keyof typeof STALL_MS = 'awaiting_first';
  lastProgressAt = Date.now();

  sessionId: string | null = null;
  streamId: string | null = null;
  lastStreamId: string | null = null;
  reader: AbortController | null = null;
  streaming = false;
  routed = false;
  routedStreamId: string | null = null;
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
