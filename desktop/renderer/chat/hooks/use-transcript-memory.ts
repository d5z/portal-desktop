import { useEffect, type RefObject } from 'react';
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
  // Move the prefetch edges in blocks. A one-row scroll should not rehydrate
  // a single body and invalidate the whole conversation on every frame.
  const from = Math.max(0, Math.floor((start - 12) / 8) * 8);
  const to = Math.ceil((end + 12) / 8) * 8;
  const ids = JSON.stringify(
    items
      .slice(from, to)
      .flatMap((item) => (item.kind === 'message' ? item.sourceMessageIds || [item.id] : [])),
  );
  useEffect(() => {
    if (historyLoading) return;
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
