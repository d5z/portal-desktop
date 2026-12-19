import { useEffect, useRef, type RefObject } from 'react';
import type { ChatItem, ChatRuntime, ChatState } from '../models/chat';

// Keep the live edge available for reconciliation while the reader visits older turns.
export function useTranscriptMemory(
  { state, runtime }: { state: ChatState; runtime: ChatRuntime },
  items: ChatItem[],
  start: number,
  end: number,
  scrollLock: RefObject<boolean>,
) {
  const {
    historyRevision,
    historyLoading,
    historyEpoch,
    currentScene,
    historyScope,
    showSbsMessages,
  } = state;
  const following = scrollLock.current;
  // Metadata and body commits can repeat a range without a direction change.
  const previous = useRef({ start, upward: true });
  if (start !== previous.current.start)
    previous.current = { start, upward: start < previous.current.start };
  const { upward } = previous.current;
  // Move the prefetch edges in blocks. Keep at least 18 rows on the trailing
  // side for rapid reversals while giving the remaining 60-row reading budget
  // (~28-32 rows) ahead in the active scroll direction so prefetched pages stay
  // hydrated before the viewport reaches them.
  let from: number;
  let to: number;
  if (following) {
    from = Math.max(0, Math.floor((start - 12) / 8) * 8);
    to = Math.min(items.length, from + 56, Math.ceil((end + 12) / 8) * 8);
  } else if (upward) {
    to = Math.min(items.length, Math.ceil((end + 18) / 8) * 8);
    from = Math.max(0, Math.max(to - 60, Math.floor((start - 32) / 8) * 8));
  } else {
    from = Math.max(0, Math.floor((start - 18) / 8) * 8);
    to = Math.min(items.length, from + 60, Math.ceil((end + 32) / 8) * 8);
  }
  const ids =
    start === end
      ? null
      : JSON.stringify(
          items
            .slice(from, to)
            .flatMap((item) => (item.kind === 'message' ? item.sourceMessageIds || [item.id] : [])),
        );
  useEffect(() => {
    if (historyLoading || !ids) return;
    return runtime.observeTranscript(JSON.parse(ids), () => scrollLock.current);
  }, [
    runtime,
    ids,
    following,
    scrollLock,
    historyRevision,
    historyLoading,
    historyEpoch,
    currentScene,
    historyScope,
    showSbsMessages,
  ]);
}
