import { ChatApprovalSlot, type ApprovalReceipt } from '../../shared/components/chat-host';
import { useCallback, useState, useContext, type ComponentProps } from 'react';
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
export function useChatFlow({ state, runtime }: ChatViewProps) {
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
    (before) => runtime.loadOlderHistory(before),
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
