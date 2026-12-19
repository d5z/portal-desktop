import { useVirtualizer } from '@tanstack/react-virtual';
import { hasAttachmentMessage, originalMessageText } from './message-content';
import { listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { ChatActionTooltip } from '../../shared/components/chat-action-tooltip';
import { Icon } from '../../shared/icons/icon';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import {
  memo,
  useEffect,
  useSyncExternalStore,
  useMemo,
  useRef,
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import { submittedWorkSplits } from '../../../shared/work/split';
import { splitSchedulingHint } from '../models/scheduling';
import { markdownText } from '../../shared/components/markdown';
import { firstAfter } from '../models/scroll-position';
import type { useMessageScroll } from '../hooks/use-message-scroll';
import type { ChatItem, Message } from '../models/chat';

export function JumpToLatest({
  container,
  scrollLock,
  clearAnchor,
  status,
  trimHistory,
}: {
  trimHistory: () => void;
  status: Pick<ReturnType<typeof useMessageScroll>, 'subscribe' | 'getSnapshot'>;
  container: RefObject<HTMLDivElement | null>;
  scrollLock: RefObject<boolean>;
  clearAnchor: () => void;
}) {
  const { away, count } = useSyncExternalStore(status.subscribe, status.getSnapshot);
  const label = count ? t('messageCount', { count }) : t('latestMessages');
  return (
    <ChatActionTooltip
      className="chat-jump-tip"
      disabled={!away}
      content={count ? t('messagesBelow', { count }) : t('scrollToBottom')}
    >
      <button
        id="chat-jump-latest"
        type="button"
        hidden={!away}
        aria-label={t('scrollToBottom')}
        aria-description={count ? t('remainingMessages', { count }) : undefined}
        onClick={() => {
          clearAnchor();
          scrollLock.current = true;
          trimHistory();
          container.current?.scrollTo({ top: container.current.scrollHeight, behavior: 'instant' });
        }}
      >
        <span>{label}</span>
        <Icon name="chat-chevron-down" />
      </button>
    </ChatActionTooltip>
  );
}

function questionTitle(text: string, fallback = t('attachmentMessage')) {
  return (
    submittedWorkSplits(text)
      .map((split) => t('confirmPlan', { title: split.title }))
      .join(listSeparator) ||
    markdownText(splitSchedulingHint(text).text).slice(0, 240) ||
    fallback
  );
}

function IndexTick({
  message,
  index,
  active,
  hovered,
  buttons,
  hover,
  jump,
}: {
  message: Message;
  index: number;
  active: number;
  hovered: boolean;
  buttons: Map<string, HTMLButtonElement>;
  hover: (id: string | null) => void;
  jump: (id: string) => void;
}) {
  const { id } = message;
  const text = hasAttachmentMessage(message) ? originalMessageText(message) : message.text;
  const fallback = t('attachmentMessage');
  const title = useMemo(() => questionTitle(text, fallback), [text, fallback]);
  return (
    <button
      ref={(el) => {
        if (el) buttons.set(id, el);
        else buttons.delete(id);
      }}
      type="button"
      className="chat-index-tick"
      aria-label={t('jumpToQuestionValueText', { value: index + 1, text: title })}
      aria-describedby={hovered ? 'chat-index-preview' : undefined}
      aria-current={active === index ? 'location' : undefined}
      style={
        { '--tick-width': `${[26, 20, 15, 10][Math.abs(index - active)] || 6}px` } as CSSProperties
      }
      onMouseEnter={() => hover(id)}
      onFocus={() => hover(id)}
      onMouseLeave={() => hover(null)}
      onBlur={() => hover(null)}
      onClick={() => jump(id)}
    >
      <span aria-hidden="true" />
    </button>
  );
}

export const ChatIndex = memo(
  function ChatIndex({
    items,
    container,
    elements,
    reader,
    highlight,
  }: {
    items: ChatItem[];
    revision?: number;
    container: RefObject<HTMLDivElement | null>;
    elements: RefObject<Map<string, HTMLDivElement>>;
    reader: ReturnType<typeof useMessageScroll>;
    highlight: (id: string | null) => void;
  }) {
    const { scrollLock, viewport, navigate } = reader;
    const turns: { message: Message; position: number }[] = [];
    items.forEach((message, position) => {
      if (message.kind === 'message' && message.role === 'user') turns.push({ message, position });
    });
    const nav = useRef<HTMLElement>(null),
      ticks = useRef<HTMLDivElement>(null),
      buttons = useRef(new Map<string, HTMLButtonElement>()),
      preview = useRef<HTMLDivElement>(null);
    const focusTarget = useRef<string | null>(null);
    const virtual = useVirtualizer({
      count: turns.length,
      getScrollElement: () => ticks.current,
      estimateSize: () => 12,
      overscan: 4,
    });
    const rows = virtual.getVirtualItems();
    useLayoutEffect(() => {
      if (!focusTarget.current) return;
      const button = buttons.current.get(focusTarget.current);
      if (!button) return;
      focusTarget.current = null;
      button.focus();
    }, [rows]);
    const [active, setActive] = useState(0),
      [hovered, setHovered] = useState<string | null>(null),
      [top, setTop] = useState(12);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const updateActive = useMemoizedFn(() => {
      const messages = container.current;
      if (!messages) return;
      // Following the live tail already identifies the active turn. Avoid
      // forcing layout for historical bubbles on every streamed scroll frame.
      if (
        scrollLock.current ||
        messages.scrollHeight - messages.scrollTop - messages.clientHeight < 8
      ) {
        setActive(turns.length - 1);
        return;
      }
      const top = messages.getBoundingClientRect().top + 44;
      const next = Math.max(
        0,
        firstAfter(
          turns.length,
          top,
          (index) =>
            elements.current.get(turns[index].message.id)?.getBoundingClientRect().top ??
            (turns[index].position < (viewport.current?.range?.startIndex ?? 0)
              ? -Infinity
              : Infinity),
        ) - 1,
      );
      setActive(next);
    });
    function jump(id: string) {
      const messages = container.current;
      if (!messages) return;
      navigate(id, (target) => {
        messages.scrollTo({
          top:
            messages.scrollTop +
            target.getBoundingClientRect().top -
            messages.getBoundingClientRect().top -
            24,
          behavior: 'instant',
        });
        highlight(id);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => highlight(null), 1400);
        setHovered(null);
        updateActive();
      });
    }
    useEffect(() => () => clearTimeout(timer.current), []);
    useLayoutEffect(() => {
      const messages = container.current;
      if (!messages) return;
      let frame = 0;
      const schedule = () => {
        if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0;
            updateActive();
          });
      };
      const observer = new ResizeObserver(schedule);
      observer.observe(messages);
      messages.addEventListener('scroll', schedule, { passive: true });
      updateActive();
      return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        messages.removeEventListener('scroll', schedule);
      };
    }, [container, updateActive]);
    const firstTurnId = turns[0]?.message.id;
    useLayoutEffect(() => {
      updateActive();
    }, [items.length, turns.length, firstTurnId, updateActive]);
    useEffect(() => {
      if (active >= 0 && active < turns.length && !nav.current?.matches(':hover, :focus-within'))
        virtual.scrollToIndex(active, { align: 'center' });
    }, [active, turns.length, virtual]);
    const turn = hovered ? turns.find(({ message }) => message.id === hovered) : undefined;
    const start = turn?.position ?? -1;
    const replies: string[] = [];
    if (start >= 0)
      for (let position = start + 1; position < items.length; position++) {
        const item = items[position];
        if (item.kind !== 'message') continue;
        if (item.role === 'user') break;
        if (item.role === 'being') replies.push(markdownText(splitSchedulingHint(item.text).text));
        if (replies.join(' ').length >= 240) break;
      }
    const replyPreview = replies.join(' ');
    useLayoutEffect(() => {
      if (!hovered) return;
      const rect = buttons.current.get(hovered)?.getBoundingClientRect();
      if (rect)
        setTop(
          Math.max(
            12,
            Math.min(rect.top - 20, innerHeight - (preview.current?.offsetHeight || 0) - 12),
          ),
        );
    }, [hovered, replyPreview]);
    return (
      <>
        <nav ref={nav} id="chat-index" aria-label={t('conversationIndex')} hidden={!turns.length}>
          <div
            ref={ticks}
            id="chat-index-ticks"
            onScroll={() => setHovered(null)}
            onKeyDown={(event) => {
              const index = turns.findIndex(
                (turn) => buttons.current.get(turn.message.id) === event.target,
              );
              const next =
                event.key === 'ArrowDown'
                  ? Math.min(index + 1, turns.length - 1)
                  : event.key === 'ArrowUp'
                    ? Math.max(index - 1, 0)
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? turns.length - 1
                        : -1;
              if (next >= 0) {
                event.preventDefault();
                const id = turns[next].message.id;
                const button = buttons.current.get(id);
                if (button) button.focus();
                else {
                  focusTarget.current = id;
                  virtual.scrollToIndex(next);
                }
              }
              if (event.key === 'Escape') setHovered(null);
            }}
          >
            {rows.length > 0 && <div aria-hidden="true" style={{ height: rows[0].start }} />}
            {rows.map(({ index }) => {
              const { message } = turns[index];
              return (
                <IndexTick
                  key={message.id}
                  message={message}
                  index={index}
                  active={active}
                  hovered={hovered === message.id}
                  buttons={buttons.current}
                  hover={setHovered}
                  jump={jump}
                />
              );
            })}
            {rows.length > 0 && (
              <div
                aria-hidden="true"
                style={{ height: virtual.getTotalSize() - rows[rows.length - 1].end }}
              />
            )}
          </div>
        </nav>
        <div ref={preview} id="chat-index-preview" role="tooltip" hidden={!turn} style={{ top }}>
          <strong>
            {turn &&
              questionTitle(
                hasAttachmentMessage(turn.message)
                  ? originalMessageText(turn.message)
                  : turn.message.text,
              )}
          </strong>
          <p>{replyPreview.slice(0, 240) || t('noReplyYet')}</p>
        </div>
      </>
    );
  },
  (prev, next) =>
    prev.revision !== undefined &&
    prev.revision === next.revision &&
    prev.items.length === next.items.length &&
    prev.items[0] === next.items[0] &&
    prev.container === next.container &&
    prev.elements === next.elements &&
    prev.reader === next.reader &&
    prev.highlight === next.highlight,
);
