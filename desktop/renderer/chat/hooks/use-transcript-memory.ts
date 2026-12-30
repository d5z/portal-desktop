import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import type { ChatItem, ChatRuntime, ChatState, Message } from '../models/chat';

// Keep the live edge available for reconciliation while the reader visits older turns.
export function useTranscriptMemory(
  { state, runtime }: { state: ChatState; runtime: ChatRuntime },
  items: ChatItem[],
  firstRow: number,
  afterRow: number,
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
  // Restoring a message can insert tool rows. Counting those rows would move
  // the prefetch boundary and immediately evict the message we just restored.
  const { messages, offsets } = useMemo(() => {
    const messages: Message[] = [];
    const offsets = [0];
    for (const item of items) {
      if (item.kind === 'message') messages.push(item);
      offsets.push(messages.length);
    }
    return { messages, offsets };
  }, [items]);
  const start = offsets[firstRow];
  const end = offsets[afterRow];
  // A prepend changes the index of the same first message without a reversal.
  const id = messages[start]?.id;
  const previous = useRef({ id, upward: true });
  const prior = previous.current;
  const previousStart = prior.id === id ? start : messages.findIndex((m) => m.id === prior.id);
  const upward =
    previousStart < 0 || (previousStart === start ? prior.upward : start < previousStart);
  useLayoutEffect(() => {
    previous.current = { id, upward };
  }, [id, upward]);
  // Move the prefetch edges in blocks. Keep at least 18 messages on the trailing
  // side for rapid reversals while giving the remaining 60-message reading budget
  // (~28-32 rows) ahead in the active scroll direction so prefetched pages stay
  // hydrated before the viewport reaches them.
  let from: number;
  let to: number;
  if (following) {
    from = Math.max(0, Math.floor((start - 12) / 8) * 8);
    to = Math.min(messages.length, from + 56, Math.ceil((end + 12) / 8) * 8);
  } else if (upward) {
    to = Math.min(messages.length, Math.ceil((end + 18) / 8) * 8);
    from = Math.max(0, Math.max(to - 60, Math.floor((start - 32) / 8) * 8));
  } else {
    from = Math.max(0, Math.floor((start - 18) / 8) * 8);
    to = Math.min(messages.length, from + 60, Math.ceil((end + 32) / 8) * 8);
  }
  // An empty conversation still receives cache commits for other scenes. Only
  // defer eviction while a non-empty transcript is waiting for its first layout.
  const empty = items.length === 0;
  const awaitingLayout = !empty && firstRow === afterRow;
  const ids = useMemo(
    () =>
      awaitingLayout
        ? null
        : JSON.stringify(messages.slice(from, to).flatMap((m) => m.sourceMessageIds || [m.id])),
    [awaitingLayout, messages, from, to],
  );
  useEffect(() => {
    if (historyLoading || !ids) return;
    return runtime.observeTranscript(JSON.parse(ids), () => empty || scrollLock.current);
  }, [
    runtime,
    ids,
    empty,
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
