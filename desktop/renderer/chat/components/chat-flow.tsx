import { FeishuPersonalSlot } from '../../shared/components/feishu-personal-slot';
import { personalReceipt } from '../models/tool-activity';
import { inCurrentScene } from '../models/scenes';
import { LetterArchive } from './letter-card';
import { withLetterHistory, letterRowId } from '../models/letter-history';
import { ChatApprovalSlot, useChatNameForCopy } from '../../shared/components/chat-host';
import { useContext, useLayoutEffect, useMemo, useRef, type ComponentProps } from 'react';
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
  const { historyRevision, historyScope, currentScene, showSbsMessages } = state;
  const visibleSceneItems = useMemo(
    () =>
      sceneItems(
        withScheduling(
          state.items.filter((item) => item.kind !== 'message' || !item.queued),
          state.sceneTasks,
          currentScene,
          progress,
        ),
        historyScope,
        currentScene,
        showSbsMessages,
      ),
    // state.items & sceneTasks structural changes always bump historyRevision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [historyRevision, progress, historyScope, currentScene, showSbsMessages],
  );
  const timelineItems = replyBubbles(visibleSceneItems);
  const placedItems = useMemo(
    () => (state.historyLoading ? [] : placeReplyActivity(timelineItems)),
    [state.historyLoading, timelineItems],
  );
  const letter = useContext(LetterArchive);
  const main = state.isMainChat;
  const letterAt = main && !state.historyLoading ? letter?.at : undefined;
  const history = useMemo(
    () => (letterAt === undefined ? placedItems : withLetterHistory(placedItems, letterAt)),
    [placedItems, letterAt],
  );
  const historyWindow = useHistoryWindow(
    history,
    JSON.stringify([
      state.historyEpoch,
      state.historyScope,
      state.currentScene.sceneId,
      state.showSbsMessages,
    ]),
    following,
    runtime.loadOlderHistory,
    runtime.hydrateTranscript,
  );
  const groupedMessages = useMemo(
    () => groupVisibleMessages(historyWindow.items),
    [historyWindow.items],
  );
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
  const name = useChatNameForCopy(state.displayName);
  const approvalSlot = useContext(ChatApprovalSlot);
  const PersonalCard = useContext(FeishuPersonalSlot);
  // Only accept the current scene's most recent, user-initiated tool receipt.
  let personal: string | undefined;
  if (PersonalCard && !state.historyLoading) {
    for (let i = timelineItems.length - 1; i >= 0; i--) {
      const item = timelineItems[i];
      if (!inCurrentScene(item, state.currentScene)) continue;
      if (item.kind === 'message' && item.role === 'user') break;
      if (item.kind !== 'run' || item.autonomousOrigin || item.outcome === 'stopped') continue;
      const receipt = personalReceipt(item.entries);
      if (receipt?.personalReference && !receipt.personalStatusOnly) {
        personal = receipt.personalReference;
        break;
      }
      personal ??= receipt?.personalReference;
    }
  }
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
    if (state.historyLoading) {
      previous.current = null;
      return;
    }
    const last = previous.current;
    const end = visibleItems.findLastIndex(
      (item) =>
        item.kind === 'message' &&
        item.role !== 'system' &&
        (item.text ||
          item.attachmentRef ||
          item.missingImage ||
          item.attachmentUploads?.length ||
          item.attachmentViews?.length),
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
        (!item.text &&
          !item.attachmentRef &&
          !item.missingImage &&
          !item.attachmentUploads?.length &&
          !item.attachmentViews?.length) ||
        (!item.streaming &&
          state.sendingMessageId !== item.id &&
          (item.historySeq || !item.createdAt || Math.abs(now - item.createdAt) > 2000))
      )
        continue;
      const sent = item.role === 'user';
      // The desktop queue already showed the document cards and caption in the conversation.
      if (
        sent &&
        state.desktop &&
        item.queuePhase &&
        item.attachmentUploads?.some((file) => !file.direct)
      )
        continue;
      const row = messageElements.current.get(item.id);
      if (!row || row.dataset.arrival) continue;
      const bubble = row.querySelector<HTMLElement>('.message-bubble-body');
      if (!bubble) continue;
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
      {PersonalCard && !state.historyLoading && (
        <PersonalCard
          scene={JSON.stringify([
            state.historyScope,
            state.currentScene.sceneId,
            state.showSbsMessages,
          ])}
          reference={personal}
        />
      )}
      <div
        id="messages"
        ref={container}
        tabIndex={0}
        aria-label={t('conversationMessages')}
        aria-busy={state.historyLoading || state.historyRefreshing || historyWindow.loading}
        onClickCapture={reader.onClickCapture}
        onWheel={(event) => {
          reader.onWheel(event);
          if (
            event.deltaY < 0 &&
            event.currentTarget.scrollTop === 0 &&
            historyWindow.hasMore &&
            !state.historyLoading
          )
            void historyWindow.more();
        }}
        onTouchStart={reader.onTouchStart}
        onTouchMove={reader.onTouchMove}
        onScroll={() => {
          reader.onScroll();
          clearSelection();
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
          !visibleItems.some((item) => item.kind === 'message' || item.id === letterRowId) &&
          !state.thinking && (
            <div className="chat-scope-empty" role="status">
              {homeChat ? t('firstMessageHint', { name }) : t('noChatHistoryYet')}
              {!state.mainSceneId && state.historyScope === 'current' && (
                <button type="button" onClick={showAllScenes}>
                  {t('viewMessagesInAllConversations')}
                </button>
              )}
            </div>
          )}
        <ChatMessages
          {...rows}
          history={historyWindow}
          timelineItems={timelineItems}
          messages={groupedMessages}
          reader={reader}
          messageElements={messageElements}
          composer={composer}
        />
        {approvalSlot && (
          <div
            key={state.currentScene.sceneId}
            ref={approvalSlot}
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
            height="var(--chat-transcript-top)"
            strength={0.75}
            layers={6}
            curve="bezier"
            exponential={false}
            tint="var(--chat-edge-tint)"
            duration={0}
            zIndex={2}
          />
          <GradualBlur
            className="chat-edge-blur"
            position="bottom"
            height="calc(var(--chat-composer-clearance) + var(--chat-composer-blur-lead) * 2 / 3)"
            strength={2 / 3}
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
