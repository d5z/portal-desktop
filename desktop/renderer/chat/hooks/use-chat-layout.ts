import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ComposerHandle } from '../../shared/components/rich-composer';
import type { ChatItem } from '../models/chat';
import { useMessageScroll } from './use-message-scroll';

// The scroll anchor and the composer share one viewport. Measure the dock after layout,
// including changes from wrapping text, attachments or a newly visible queue.
export function useChatLayout(visibleItems: ChatItem[], scrollLock: RefObject<boolean>) {
  const chatApp = useRef<HTMLDivElement>(null),
    messages = useRef<HTMLDivElement>(null),
    composer = useRef<ComposerHandle>(null),
    composerDock = useRef<HTMLDivElement>(null),
    composerArea = useRef<HTMLDivElement>(null);
  const [queueSlot, setQueueSlot] = useState<HTMLDivElement | null>(null);
  const messageElements = useRef(new Map<string, HTMLDivElement>());
  const reader = useMessageScroll(
    visibleItems,
    messages,
    messageElements,
    composerDock,
    scrollLock,
  );
  const { releaseAnchor } = reader;
  useLayoutEffect(() => {
    const app = chatApp.current,
      area = composerDock.current,
      container = messages.current;
    if (!app || !area || !container) return;
    const sync = () => {
      const { width, height } = area.getBoundingClientRect();
      if (!width) return;
      app.style.setProperty('--chat-composer-height', `${height}px`);
      if (scrollLock.current) {
        releaseAnchor();
        container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      }
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(area);
    return () => observer.disconnect();
  }, [scrollLock, releaseAnchor]);
  useLayoutEffect(() => {
    const area = composerArea.current;
    const row = area?.querySelector<HTMLElement>('#input-row');
    if (!area || !row) return;
    const syncLayout = () => {
      const input = row.querySelector<HTMLElement>('#input');
      if (!input) return;
      const paragraph = input.firstElementChild;
      const isSingleParagraph =
        input.childElementCount === 1 &&
        paragraph instanceof HTMLParagraphElement &&
        !paragraph.querySelector('br:not(.ProseMirror-trailingBreak)');
      let expanded = input.matches('textarea')
        ? (input as HTMLTextAreaElement).value.includes('\n')
        : !isSingleParagraph;
      if (isSingleParagraph && paragraph.textContent) {
        // Only the compact layout can tell us if the last glyph fits beside the controls.
        // A paragraph that wraps even at full width can stay expanded without a second layout.
        const lineHeight = parseFloat(getComputedStyle(paragraph).lineHeight);
        const wraps = () => Math.round(paragraph.offsetHeight / lineHeight) > 1;
        expanded = wraps();
        if (!expanded && area.hasAttribute('data-long-draft')) {
          area.removeAttribute('data-long-draft');
          expanded = wraps();
        }
      }
      area.toggleAttribute('data-long-draft', expanded);
    };
    syncLayout();
    const resize = new ResizeObserver(syncLayout);
    resize.observe(row);
    const draft = new MutationObserver(syncLayout);
    draft.observe(row, { childList: true, subtree: true, characterData: true });
    return () => {
      resize.disconnect();
      draft.disconnect();
    };
  }, []);

  return {
    queueSlot,
    setQueueSlot,
    chatApp,
    messages,
    composer,
    composerDock,
    composerArea,
    messageElements,
    reader,
  };
}
