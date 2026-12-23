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
        paragraph?.tagName === 'P' &&
        !paragraph.querySelector('br:not(.ProseMirror-trailingBreak)');
      let expanded = input.matches('textarea')
        ? (input as HTMLTextAreaElement).value.includes('\n')
        : !isSingleParagraph;
      if (isSingleParagraph && paragraph.textContent) {
        const range = row.ownerDocument.createRange();
        range.selectNodeContents(paragraph);
        const text = range.getBoundingClientRect();
        const style = getComputedStyle(input);
        const actions = Array.from(row.children).filter(
          (child) => !child.classList.contains('chat-composer'),
        );
        const available =
          row.clientWidth -
          actions.reduce((width, child) => width + child.getBoundingClientRect().width, 0) -
          actions.length * parseFloat(getComputedStyle(row).columnGap) -
          2 * (parseFloat(style.getPropertyValue('--chat-prompt-inline-text-inset')) || 0);
        expanded = text.height > parseFloat(style.lineHeight) + 2 || text.width > available;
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
