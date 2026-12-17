import { useEffect, useRef, type ComponentProps } from 'react';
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
  layout: { messages: container, reader, messageElements, composer },
  currentSceneName,
  homeChat,
  clearSelection,
  showAllScenes,
  ...rows
}: ChatFlowProps) {
  const { state, runtime } = rows.view;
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
          reader={reader}
          messageElements={messageElements}
          composer={composer}
        />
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
