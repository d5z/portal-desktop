import type { ReactNode, RefObject } from 'react';
import { t } from '../../locales/chat';
import GradualBlur from '../../shared/components/react-bits/GradualBlur';
import type { useHistoryWindow } from '../hooks/use-history-window';
import type { useMessageScroll } from '../hooks/use-message-scroll';
import type { ChatItem } from '../models/chat';
import type { ChatViewProps } from './messages';
import { SceneLoading } from './scene-loading';

export function MessageViewport({
  view: { state, runtime },
  container,
  reader,
  historyWindow,
  visibleItems,
  currentSceneName,
  homeChat,
  clearSelection,
  showAllScenes,
  children,
}: {
  view: ChatViewProps;
  container: RefObject<HTMLDivElement | null>;
  reader: ReturnType<typeof useMessageScroll>;
  historyWindow: ReturnType<typeof useHistoryWindow>;
  visibleItems: ChatItem[];
  currentSceneName: string;
  homeChat: boolean;
  clearSelection(): void;
  showAllScenes(): void;
  children: ReactNode;
}) {
  return (
    <>
      <div
        id="messages"
        ref={container}
        tabIndex={0}
        aria-label={t('conversationMessages')}
        aria-busy={state.historyLoading || state.historyRefreshing}
        onClickCapture={reader.onClickCapture}
        onWheel={reader.onWheel}
        onTouchStart={reader.onTouchStart}
        onTouchMove={reader.onTouchMove}
        onScroll={(event) => {
          reader.onScroll();
          clearSelection();
          const { scrollTop, clientHeight } = event.currentTarget;
          if (
            !state.historyLoading &&
            scrollTop < Math.max(800, clientHeight * 1.5) &&
            !reader.scrollLock.current &&
            historyWindow.hasMore
          )
            void historyWindow.more();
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

        {children}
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
