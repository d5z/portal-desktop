import { useLayoutEffect, useRef, useState } from 'react';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import type { ChatViewProps } from '../components/messages';
import type { ChatItem } from '../models/chat';
import type { HistoryScope } from '../models/scenes';
import { historyTargetBubble } from '../models/reply-bubbles';
import type { useChatLayout } from './use-chat-layout';
import type { useHistoryWindow } from './use-history-window';

export function useHistoryNavigation(
  { state, bridge, runtime }: ChatViewProps,
  {
    messages,
    messageElements,
    reader: { scrollLock, releaseAnchor },
  }: ReturnType<typeof useChatLayout>,
  historyWindow: ReturnType<typeof useHistoryWindow>,
  timelineItems: ChatItem[],
  clearSelection: () => void,
) {
  const pendingReveal = useRef<{ seq: number; sceneId?: string } | null>(null);
  const scopeScroll = useRef<Partial<Record<HistoryScope, { top: number; locked: boolean }>>>({});
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const changeScope = useMemoizedFn((scope: HistoryScope) => {
    if (scope === state.historyScope || (scope === 'current' && !state.currentScene.sceneId))
      return;
    if (messages.current)
      scopeScroll.current[state.historyScope] = {
        top: messages.current.scrollTop,
        locked: scrollLock.current,
      };
    releaseAnchor();
    state.historyScope = scope;
    clearSelection();
    setHighlighted(null);
    state.changed();
    // The desktop bridge needs a fresh server view when switching scenes.
    // Standalone Loom keeps one IndexedDB cursor and filters that cache locally.
    if (window.parent !== window) void runtime.refreshHistory();
  });
  useLayoutEffect(() => {
    scrollLock.current = true;
    releaseAnchor();
  }, [state.resetScroll, scrollLock, releaseAnchor]);
  useLayoutEffect(() => {
    const saved = scopeScroll.current[state.historyScope];
    releaseAnchor();
    scrollLock.current = saved?.locked ?? true;
    if (messages.current && saved) messages.current.scrollTop = saved.top;
  }, [state.historyScope, messages, scrollLock, releaseAnchor]);
  // Wait for both the scene and the history window to commit. Fixed frame
  // delays can scroll before the requested bubble has actually been mounted.
  useLayoutEffect(() => {
    const pending = pendingReveal.current;
    if (!pending || state.historyLoading) return;
    if (pending.sceneId && pending.sceneId !== state.currentScene.sceneId) {
      pendingReveal.current = null;
      return;
    }
    const message = historyTargetBubble(state.items, timelineItems, pending.seq);
    if (!message) return;
    const target = messageElements.current.get(message.id);
    releaseAnchor();
    scrollLock.current = false;
    if (!target) {
      historyWindow.reveal(message.id);
      return;
    }
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    setHighlighted(message.id);
    pendingReveal.current = null;
    if (pending.sceneId)
      bridge.send({
        type: 'beings:history-target-result',
        sceneId: pending.sceneId,
        seq: pending.seq,
        ok: true,
      });
  }, [
    state.historyLoading,
    state.currentScene.sceneId,
    state.items,
    timelineItems,
    messageElements,
    releaseAnchor,
    scrollLock,
    bridge,
    historyWindow,
  ]);

  return { pendingReveal, changeScope, highlighted, setHighlighted };
}
