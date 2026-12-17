import { ChatApprovalSlot, type ApprovalReceipt } from '../../shared/components/chat-host';
import {
  useCallback,
  useEffect,
  useState,
  useContext,
  useLayoutEffect,
  useRef,
  type ComponentProps,
} from 'react';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { t } from '../../locales/chat';
import GradualBlur from '../../shared/components/react-bits/GradualBlur';
import { ChatMessages, type ChatViewProps } from './messages';
import { SceneLoading } from './scene-loading';
import type { useChatLayout } from '../hooks/use-chat-layout';
import { withScheduling } from '../models/scheduling';
import { sceneItems } from '../models/scenes';
import { useHistoryWindow } from '../hooks/use-history-window';
import { groupVisibleMessages, replyBubbles, placeReplyActivity } from '../models/reply-bubbles';

// Navigation, the visible rows and the turn index share one history window per session.
export function useChatFlow({ state, runtime }: ChatViewProps, following: boolean) {
  const workState =
    state.workSplits?.sceneId === state.currentScene.sceneId ? state.workSplits : undefined;
  const progress = workState?.progress;
  const timelineItems = replyBubbles(
    sceneItems(
      withScheduling(
        state.items.filter((item) => item.kind !== 'message' || !item.queued),
        state.sceneTasks,
        state.currentScene,
        progress,
      ),
      state.historyScope,
      state.currentScene,
      state.showSbsMessages,
    ),
  );
  const historyWindow = useHistoryWindow(
    state.historyLoading ? [] : placeReplyActivity(timelineItems),
    JSON.stringify([state.historyScope, state.currentScene.sceneId, state.showSbsMessages]),
    following,
    runtime.loadOlderHistory,
  );
  const groupedMessages = groupVisibleMessages(historyWindow.items);
  return { workState, progress, timelineItems, historyWindow, groupedMessages };
}

type ChatFlowProps = Pick<
  ComponentProps<typeof ChatMessages>,
  | 'view'
  | 'historyEndpoint'
  | 'historyStorageScope'
  | 'messageMenu'
  | 'highlighted'
  | 'showReasoning'
  | 'openFromFlow'
> & {
  flow: ReturnType<typeof useChatFlow>;
  layout: ReturnType<typeof useChatLayout>;
  currentSceneName: string;
  homeChat: boolean;
  clearSelection(): void;
  showAllScenes(): void;
};

export function ChatFlow({
  flow: { historyWindow, groupedMessages, timelineItems },
  layout: { messages: container, reader, messageElements, composer, setQueueSlot },
  currentSceneName,
  homeChat,
  clearSelection,
  showAllScenes,
  ...rows
}: ChatFlowProps) {
  const { state, runtime } = rows.view;
  const approvalSlot = useContext(ChatApprovalSlot);
  const [receipts, setReceipts] = useState<ApprovalReceipt[]>([]);
  const bindApproval = useCallback(
    (node: HTMLDivElement | null) => {
      approvalSlot?.(
        node
          ? { node, remember: (receipt) => setReceipts((previous) => [...previous, receipt]) }
          : null,
      );
    },
    [approvalSlot],
  );
  const preloadFrame = useRef(0);
  const preload = useMemoizedFn(() => {
    const el = container.current;
    if (
      el &&
      !reader.scrollLock.current &&
      !state.historyLoading &&
      historyWindow.hasMore &&
      // A jump first seeks an estimated offset, then aligns the mounted bubble.
      // Only prepend once the virtualizer has observed that final position.
      Math.abs((reader.viewport.current?.scrollOffset ?? 0) - el.scrollTop) < 1 &&
      el.scrollTop < Math.max(800, el.clientHeight * 1.5)
    )
      void historyWindow.more();
  });
  useEffect(() => () => cancelAnimationFrame(preloadFrame.current), []);
  const { visibleItems } = groupedMessages;
  const scope = JSON.stringify([
    state.currentScene.sceneId,
    state.historyEpoch,
    state.historyScope,
    state.showSbsMessages,
  ]);
  const previous = useRef<{ scope: string; tail?: string } | null>(null);
  useLayoutEffect(() => {
    // Only animate a new suffix. Paging, switching scenes and stream patches reuse rows.
    const last = previous.current;
    const end = visibleItems.findLastIndex(
      (item) =>
        item.kind === 'message' &&
        item.role !== 'system' &&
        (item.text || item.attachmentUploads?.length || item.attachmentViews?.length),
    );
    const tail = visibleItems[end]?.id;
    previous.current = { scope, tail };
    if (
      (!state.desktop && !rows.view.mobileWeb) ||
      !reader.scrollLock.current ||
      !last ||
      last.scope !== scope ||
      last.tail === tail ||
      state.historyLoading ||
      state.historyRefreshing ||
      !tail ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    const start = last.tail ? visibleItems.findLastIndex((item) => item.id === last.tail) + 1 : 0;
    const now = Date.now();
    let stagger = 0;
    for (let i = start; i <= end; i++) {
      const item = visibleItems[i];
      if (
        item.kind !== 'message' ||
        item.role === 'system' ||
        (!item.text && !item.attachmentUploads?.length && !item.attachmentViews?.length) ||
        (!item.streaming &&
          state.sendingMessageId !== item.id &&
          (item.historySeq || !item.createdAt || Math.abs(now - item.createdAt) > 2000))
      )
        continue;
      const row = messageElements.current.get(item.id);
      if (!row || row.dataset.arrival) continue;
      const bubble = row.querySelector<HTMLElement>('.message-bubble-body');
      if (!bubble) continue;
      const sent = item.role === 'user';
      let x = 0,
        y = 12;
      if (sent) {
        const input = row.ownerDocument.getElementById('input-row')?.getBoundingClientRect();
        const target = bubble.getBoundingClientRect();
        if (input?.width && target.width) {
          x = Math.min(0, input.left + 48 - target.left);
          y = Math.max(24, Math.min(88, input.top - target.top));
        }
      }
      row.dataset.arrival = item.role;
      bubble.animate(
        [
          { translate: `${x}px ${y}px`, scale: sent ? '0.9' : '0.98', opacity: 0 },
          { translate: '0 0', scale: '1', opacity: 1 },
        ],
        {
          duration: sent ? 310 : 230,
          delay: stagger,
          fill: 'backwards',
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
      );
      stagger = Math.min(160, stagger + 55);
    }
  }, [scope, state, rows.view.mobileWeb, visibleItems, messageElements, reader.scrollLock]);
  return (
    <>
      <div
        id="messages"
        ref={container}
        tabIndex={0}
        aria-label={t('conversationMessages')}
        aria-busy={state.historyLoading || state.historyRefreshing}
        onClickCapture={reader.onClickCapture}
        onWheel={(event) => {
          reader.onWheel(event);
          if (event.deltaY < 0 && event.currentTarget.scrollTop === 0) preload();
        }}
        onTouchStart={reader.onTouchStart}
        onTouchMove={reader.onTouchMove}
        onScroll={() => {
          reader.onScroll();
          clearSelection();
          // Record the new virtual range before anchoring a prepended page.
          if (!preloadFrame.current && !reader.scrollLock.current)
            preloadFrame.current = requestAnimationFrame(() => {
              preloadFrame.current = 0;
              preload();
            });
        }}
      >
        {state.historyLoading && <SceneLoading sceneName={currentSceneName} />}
        {!state.historyLoading && state.historyRefreshing && (
          <div className="chat-refresh-overlay">
            <div className="chat-refresh-status" role="status">
              <span aria-hidden="true" />
              {t('refreshingConversation')}
            </div>
          </div>
        )}
        {!state.historyLoading &&
          !state.historyRefreshing &&
          state.historyLoadFailed &&
          !visibleItems.some(
            (item) => item.kind === 'message' && item.historySeq && item.text.trim(),
          ) && (
            <div className="chat-scope-empty" role="status">
              <span>
                {visibleItems.length
                  ? t('conversationRefreshFailed')
                  : t('unableToLoadChatHistory')}
              </span>
              <button type="button" onClick={() => void runtime.refreshHistory()}>
                {t('retryLoadingHistory')}
              </button>
            </div>
          )}
        {!state.historyLoading &&
          !state.historyRefreshing &&
          !state.historyLoadFailed &&
          !visibleItems.some((item) => item.kind === 'message') &&
          !state.thinking && (
            <div className="chat-scope-empty" role="status">
              {homeChat ? t('firstMessageHint') : t('noChatHistoryYet')}
              {!state.mainSceneId && state.historyScope === 'current' && (
                <button type="button" onClick={showAllScenes}>
                  {t('viewMessagesInAllConversations')}
                </button>
              )}
            </div>
          )}
        <div className="history-page-control">
          {historyWindow.loading && (
            <div className="history-page-loading" role="status">
              <span aria-hidden="true" />
              {t('loadingOlderMessages')}
            </div>
          )}
        </div>

        <ChatMessages
          {...rows}
          timelineItems={timelineItems}
          messages={groupedMessages}
          receipts={receipts}
          reader={reader}
          messageElements={messageElements}
          composer={composer}
        />
        {approvalSlot && !state.historyLoading && (
          <div
            key={state.currentScene.sceneId}
            ref={bindApproval}
            data-epoch={state.historyEpoch ?? ''}
            data-after={
              visibleItems.findLast(
                (item) =>
                  item.kind === 'message' &&
                  (!item.sceneId || item.sceneId === state.currentScene.sceneId),
              )?.id
            }
            className="chat-approval-slot"
            data-scene={state.currentScene.sceneId}
          />
        )}
        {state.desktop && <div className="chat-queue-slot" ref={setQueueSlot} />}
      </div>
      {document.documentElement.dataset.chatHost === 'desktop' && (
        <>
          <GradualBlur
            className="chat-edge-blur"
            position="top"
            height="calc(48px + var(--chat-top-inset, 0px))"
            strength={0.75}
            layers={6}
            autoHide
            container={container}
            curve="bezier"
            exponential={false}
            tint="var(--chat-edge-tint)"
            duration={0}
            zIndex={2}
          />
          <GradualBlur
            className="chat-edge-blur"
            position="bottom"
            height="calc(var(--chat-composer-clearance) + var(--chat-composer-blur-lead))"
            strength={1}
            layers={6}
            autoHide
            container={container}
            curve="bezier"
            exponential={false}
            tint="var(--chat-edge-tint)"
            duration={0}
            zIndex={2}
          />
        </>
      )}
    </>
  );
}
