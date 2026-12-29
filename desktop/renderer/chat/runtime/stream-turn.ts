import type { ChatItem } from '../models/chat';
import type { Run, ReplyWaitDiagnostics } from '../../shared/models/chat-activity';
import type { ReplayCursor, STALL_MS } from './recovery';

type PendingReply = {
  baseline: Set<ChatItem>;
  submittedAt: number;
  requestMessageId?: string;
  phase: 'queued' | 'processing' | 'reply';
  diagnostics: ReplyWaitDiagnostics;
  waitDeadline?: number;
  interrupted?: boolean;
  workLoopStopped?: boolean;
  idleSince?: number;
  idleObservedAt?: number;
  terminalObservedAt?: number;
};

// One scene owns the current reader and reply. A transport may stay open
// across several replies, and an accepted reply may outlive its reader.
export class StreamTurn {
  run: Run | null = null;
  pendingReply: PendingReply | null = null;
  // A timeout or a tool loop cutoff releases the queue without discarding a late answer.
  unresolvedReply: { reply: PendingReply; run: Run; sendTimeoutNoticeId?: string } | null = null;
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
