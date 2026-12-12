// Heartbeats and usage counters never extend a reply deadline.
export const PROGRESS_EVENTS = new Set([
  "content_block_delta",
  "thinking",
  "reasoning",
  "tool_use",
  "tool_result",
  "message_stop",
  "error",
]);

export function isProgressEvent(type: string, data: { text?: unknown; delta?: string | { text?: string } }) {
  if (type === 'content_block_delta') return typeof data.delta !== "string" && !!data.delta?.text;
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
      const delay =
        STALL_BACKOFF_MS[
          Math.min(this.backoffIdx, STALL_BACKOFF_MS.length - 1)
        ];
      this.backoffIdx++;
      this.nextProbeAt = now + delay;
      return { totalMs: now - this.firstStalledAt, nextInMs: delay };
    },
  };
}
