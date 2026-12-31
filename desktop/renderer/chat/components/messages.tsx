import { t as replyText } from '../../locales/chat-runtime';
import { streamLimitTitle } from '../models/model-limit';
import { documentReadNotice } from '../models/document-failure';
import { letterRowId } from '../models/letter-history';
import { modelErrorTitle } from '../models/being-reply';
import { LetterArchive, LetterCard } from './letter-card';
import { useLocale } from '../../shared/hooks/use-locale';
import { t as activityText } from '../../shared/locales/activity';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { shortcutAria, shortcuts } from '../../shared/shortcuts';
import { attachmentProcessing } from '../attachments/components/processing';
import { beingFileBlocks } from '../../../shared/files/being';
import { connectorReplyText, type ChatConnectorRecord } from '../../../shared/chat/connectors';
import { imageGenerationBlocks } from '../../../shared/files/generation';
import { Icon } from '../../shared/icons/icon';
import { ChatActionTooltip } from '../../shared/components/chat-action-tooltip';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import {
  AttachmentMessageContent,
  AttachmentMessageStatus,
  hasAttachmentMessage,
  originalMessageText,
} from './message-content';
import { ImageGenerationAnswer } from './image-generation';
import { HISTORY_WINDOW_PAGE, type useHistoryWindow } from '../hooks/use-history-window';
import type { useMessageScroll } from '../hooks/use-message-scroll';
import {
  type groupVisibleMessages,
  messageMood,
  inferredPushMessages,
  isReplyActivity,
  quietProgressRuns,
} from '../models/reply-bubbles';
import { type PlaceTarget } from '../../shared/lib/navigation';
import { FeedbackDraft, useFeedbackEditor } from './feedback-draft';
import { ScheduledMessage } from './scheduling';
import { splitSchedulingHint, submittedPlanReceipts } from '../models/scheduling';
import { readBodies } from '../history/transcript-memory';
import { useTranscriptMemory } from '../hooks/use-transcript-memory';
import { limitOverscan, retainMountedRows } from '../models/scroll-position';
import {
  defaultRangeExtractor,
  elementScroll,
  observeElementRect,
  useVirtualizer,
} from '@tanstack/react-virtual';
import {
  memo,
  Fragment,
  useLayoutEffect,
  useEffect,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { type ChatState, type ChatRuntime, type ChatItem, type Message } from '../models/chat';
import { type Run } from '../../shared/models/chat-activity';
import { inCurrentScene, isGlobalBeingMessage, sceneName } from '../models/scenes';
import { isImageOnlyMarkdown } from '../../shared/components/markdown';
import { type ComposerHandle } from '../../shared/components/rich-composer';
import { ImageMessageTime } from '../../shared/components/image-viewer';
import { MessageHoverRow } from './message-hover-row';
import type { useMessageMenu } from '../../shared/components/message-menu';
import { startsTimeGroup, messageTimeLabel, fullMessageTime } from '../../shared/lib/message-time';
import { CopyMessage } from '../../shared/components/copy-message';

import { ChatActivity, HistoricalSubagentActivity } from '../../shared/components/chat-activity';
import { ChatStatusRow } from '../../shared/components/chat-status-row';
import { useConfirmation } from '../../shared/components/confirmation-dialog';

import { composerWorkReferences } from '../services/composer-command-context';
import type { ChatBridge } from '../services/bridge';
import { BeingThemePreview, extractBeingThemePreview } from './being-theme-preview';
import {
  ConnectorCard,
  ConnectorCardRenderer,
  ConnectorRecord,
  type CardEntry,
} from './connector-card';
import { connectorCards } from '../models/connector-cards';

const colors = {
  warm: 'rgba(255,140,80,0.08)',
  cool: 'rgba(88,166,255,0.06)',
  deep: 'rgba(188,140,255,0.08)',
  bright: 'rgba(255,210,80,0.07)',
  neutral: 'transparent',
};
export function TemperatureGlow({ items }: { items: ChatItem[] }) {
  const texts = items
    .filter(
      (item): item is Message =>
        item.kind === 'message' && item.role === 'being' && !item.streaming,
    )
    .slice(-6)
    .map((item) => item.text)
    .join('\u0000');
  const mood = useMemo(() => messageMood(texts.split('\u0000')), [texts]);
  return (
    <div
      id="temperature-glow"
      aria-hidden="true"
      style={{
        opacity: mood === 'neutral' ? 0 : 1,
        background: `radial-gradient(ellipse at 50% 100%, ${colors[mood]} 0%, transparent 70%)`,
      }}
    />
  );
}

function TextDeliveryStatus({ message }: { message: Message }) {
  const { confirm, dialog } = useConfirmation();
  const { retry, reviewQueued, resendUnconfirmed, queueBusy, queueNotice } = message;
  const check = reviewQueued ?? retry;
  return (
    <>
      <ChatStatusRow
        title={queueBusy ? t('checkingSubmission') : queueNotice || t('messageNeedsAttention')}
        detail={message.deliveryFailure}
        tone="error"
      >
        <button type="button" disabled={queueBusy} onClick={() => void check?.()}>
          {reviewQueued ? t('checkAgain') : message.retryLabel || commonText('retry')}
        </button>
        {resendUnconfirmed && (
          <button
            type="button"
            disabled={queueBusy}
            onClick={async () => {
              const confirmed = await confirm({
                title: t('resendOriginal'),
                message: t('confirmNotReceived'),
                detail: message.text,
                buttons: [commonText('cancel'), t('confirmedResend')],
              });
              if (confirmed) await resendUnconfirmed();
            }}
          >
            {t('resendOriginal')}
          </button>
        )}
      </ChatStatusRow>
      {dialog}
    </>
  );
}

export function SystemStatusRow({
  item,
  sceneLabel,
  children,
  inActions,
}: {
  item: Message;
  sceneLabel?: string;
  children?: ReactNode;
  inActions?: boolean;
}) {
  const warningPrefix = /^⚠\uFE0F?\s*/u;
  const warning = warningPrefix.test(item.text);
  const text = item.text.replace(warningPrefix, '');
  const rejected = item.notice === 'rejected';
  const networkFailure = item.notice === 'network';
  const timeout = item.notice === 'timeout';
  const stopPending = item.notice === 'stop' && !!item.retry;
  const modelError = warning && modelErrorTitle(text);
  const limit = item.modelLimit ?? (warning && streamLimitTitle(text));
  const title = limit
    ? t(limit)
    : rejected
      ? t('sendFailed')
      : networkFailure && warning
        ? t('networkErrorDeliveryUnconfirmed')
        : timeout
          ? t('noNewReplyYet')
          : stopPending
            ? replyText('stopRequestUnconfirmed')
            : modelError || text || t('conversationError');
  const error = rejected || warning || networkFailure || stopPending || timeout;
  const detail = stopPending
    ? t('stillReceivingAReplyYouCan')
    : (limit || modelError || rejected || networkFailure || timeout) && text !== title
      ? text
      : undefined;
  const retry = item.retry && {
    label: networkFailure
      ? t('resend')
      : timeout
        ? t('checkReplyStatus')
        : item.retryLabel || commonText('retry'),
    run: () => void item.retry?.(),
  };

  return (
    <ChatStatusRow
      title={title}
      detail={[sceneLabel, detail].filter(Boolean).join(' · ')}
      tone={error ? 'error' : item.notice === 'stop' ? 'stopped' : 'neutral'}
      retry={retry}
      inActions={inActions}
    >
      {error ? undefined : children}
    </ChatStatusRow>
  );
}

// Mutable message identities survive history reconciliation. The revision
// invalidates settled rows when their data or surrounding controls change.
// A prepend can move the time divider without changing the message or revision.
const TranscriptRow = memo(function TranscriptRow({
  item,
  groupTime,
  render,
}: {
  item: ChatItem;
  groupTime?: number;
  render: (item: ChatItem, groupTime?: number) => ReactNode;
  revision: object;
}) {
  useLocale();

  return render(item, groupTime);
});

export interface ChatViewProps {
  state: ChatState;
  runtime: ChatRuntime;
  bridge: ChatBridge;
  keywordNavigation: boolean;
  mobileWeb: boolean;
  compactActions?: boolean;
}

export function ChatMessages({
  view: { state, runtime, bridge, keywordNavigation, mobileWeb, compactActions },
  timelineItems,
  history,
  messages: { visibleTimeline, bubbleNotices },
  historyEndpoint,
  historyStorageScope,
  messageElements,
  messageMenu,
  composer,
  reader,
  highlighted,
  showReasoning,
  openFromFlow,
}: {
  view: ChatViewProps;
  timelineItems: ChatItem[];
  history: ReturnType<typeof useHistoryWindow>;
  messages: ReturnType<typeof groupVisibleMessages>;
  historyEndpoint: string;
  historyStorageScope: string;
  messageElements: RefObject<Map<string, HTMLDivElement>>;
  messageMenu: ReturnType<typeof useMessageMenu>;
  composer: RefObject<ComposerHandle | null>;
  reader: ReturnType<typeof useMessageScroll>;
  highlighted: string | null;
  showReasoning: boolean;
  openFromFlow(target: PlaceTarget): void;
}) {
  const { scrollLock, releaseAnchor } = reader;
  const progress =
    state.workSplits?.sceneId === state.currentScene.sceneId
      ? state.workSplits?.progress
      : undefined;
  const { isMainChat } = state;
  const archive = useContext(LetterArchive);
  const feedback = useFeedbackEditor(state, timelineItems, historyStorageScope);
  const inferredPushes = useMemo(
    () =>
      isMainChat && state.currentScene.sceneId
        ? inferredPushMessages(timelineItems, state.currentScene.sceneId)
        : undefined,
    // Settled history derivations do not change on streamed text frames.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.historyRevision, isMainChat, state.currentScene.sceneId],
  );
  const planScopeSceneId = state.mainSceneId || state.currentScene.sceneId;
  const planReceipts = useMemo(
    () => submittedPlanReceipts(timelineItems, planScopeSceneId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.historyRevision, planScopeSceneId],
  );
  const renderer = useContext(ConnectorCardRenderer);
  const webRenderer = mobileWeb && !state.desktop ? renderer : null;
  const ActionCard = webRenderer?.Card ?? ConnectorCard;
  const enableDesktopCards = !mobileWeb && state.desktop && state.embedded;
  const chatConnectorCards = useMemo(() => {
    if (webRenderer) return webRenderer.prepare(timelineItems, state.currentScene);
    if (enableDesktopCards)
      return { cards: connectorCards(timelineItems, state.currentScene, true), bodies: undefined };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.historyRevision, enableDesktopCards, webRenderer, state.currentScene]);
  const [cancelledConnectorCards, setCancelledConnectorCards] = useState(() => new Set<string>());
  const continuingConnectorTurn = useRef<string | null>(null);
  function continueConnectorTurn(turnId: string, sceneId?: string) {
    if (
      state.currentScene.sceneId !== sceneId ||
      state.sendWillQueue ||
      state.stopping ||
      continuingConnectorTurn.current
    )
      return;
    const latest = state.items.findLast(
      (item) =>
        item.kind === 'message' &&
        item.role === 'user' &&
        !item.queued &&
        inCurrentScene(item, state.currentScene),
    );
    if (latest?.id !== turnId) return;
    continuingConnectorTurn.current = turnId;
    releaseAnchor();
    scrollLock.current = true;
    void runtime.send(t('continue'), [], {
      preserveComposer: true,
      onAdmission: () => {
        continuingConnectorTurn.current = null;
      },
    });
  }
  const { progressRuns, latestRunByScene, failedRequests } = useMemo(() => {
    const latest = new Map<string | undefined, string>();
    const failedRequests = new Set<string>();
    for (const item of timelineItems) {
      if (item.kind === 'run' && item.outcome === 'error' && item.progressMessageId)
        failedRequests.add(item.progressMessageId);
      if (item.kind === 'run' && !item.autonomousOrigin) latest.set(item.sceneId, item.id);
    }
    return {
      progressRuns: quietProgressRuns(timelineItems),
      latestRunByScene: latest,
      failedRequests,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.historyRevision]);
  const timeGroups = new Map<string, number>();
  const visibleErrors = new Set<string>();
  let previousMessageTime: number | undefined;
  let precedingRuns: Run[] = [];
  for (const item of visibleTimeline) {
    if (item.kind === 'message' && item.statusRunId && item.text.startsWith('⚠'))
      visibleErrors.add(item.statusRunId);
    if (item.kind === 'run') {
      precedingRuns.push(item);
      continue;
    }
    if (
      item.kind === 'message' &&
      item.createdAt !== undefined &&
      Number.isFinite(item.createdAt)
    ) {
      if (startsTimeGroup(item.createdAt, previousMessageTime)) {
        const replyRun =
          item.role === 'being'
            ? precedingRuns.find((run) => isReplyActivity(run, item))
            : undefined;
        timeGroups.set(replyRun?.id || item.id, item.createdAt);
      }
      previousMessageTime = item.createdAt;
    }
    precedingRuns = [];
  }
  const activeMenuMessageId = messageMenu.opener
    ?.closest('[data-message-id]')
    ?.getAttribute('data-message-id');
  const attachmentMenuMessageId = messageMenu.attachmentOpener
    ?.closest('[data-message-id]')
    ?.getAttribute('data-message-id');
  const openSubagents =
    state.embedded && state.desktop
      ? (taskIds: string[], selectedId?: string) =>
          bridge.send({ type: 'beings:subagent-tasks-open', taskIds, selectedId })
      : undefined;
  const renderItem = (item: ChatItem, groupTime?: number) => {
    const connectorEntries = chatConnectorCards?.cards.get(item.id);
    const replySeq =
      connectorEntries && item.kind === 'message' && item.role === 'being' && !item.streaming
        ? item.sourceMessageIds
          ? state.items.findLast(
              (entry): entry is Message =>
                entry.kind === 'message' &&
                !!entry.historySeq &&
                !!item.sourceMessageIds?.includes(entry.id),
            )?.historySeq
          : item.historySeq
        : undefined;
    const groups = new Map<string, { entries: CardEntry[]; turnId?: string }>();
    const records: ChatConnectorRecord[] = [];
    for (const [key, entry] of connectorEntries ?? []) {
      if ('record' in entry) {
        if (entry.record.kind !== 'enable') {
          records.push(entry.record);
          continue;
        }
        const group = groups.get('tools') ?? { entries: [] as CardEntry[], turnId: undefined };
        group.entries.push({ key, savedRecord: entry.record });
        groups.set('tools', group);
        continue;
      }
      const groupKey =
        entry.action.kind === 'connect' || entry.action.kind === 'reauthorize' ? key : 'tools';
      const group = groups.get(groupKey) ?? { entries: [] as CardEntry[], turnId: undefined };
      group.entries.push({ key, action: entry.action, savedRecord: entry.savedRecord });
      group.turnId ??= entry.turnId;
      groups.set(groupKey, group);
    }
    const cards = connectorEntries && (
      <div className="chat-connector-footer">
        {records.map((record) => (
          <ConnectorRecord key={record.key} record={record} bridge={bridge} />
        ))}
        {Array.from(groups, ([key, { entries, turnId }]) => (
          <ActionCard
            key={key}
            entries={entries}
            bridge={bridge}
            cancelled={entries.every((entry) => cancelledConnectorCards.has(entry.key))}
            historySeq={replySeq}
            onRecord={runtime.rememberConnectorRecord}
            continueDisabled={state.sendWillQueue || state.stopping}
            onContinue={
              key === 'tools' &&
              turnId &&
              !entries.some((entry) => entry.action?.kind === 'dev_feishu_tool_lookup')
                ? () => continueConnectorTurn(turnId, item.sceneId)
                : undefined
            }
            onCancel={() =>
              setCancelledConnectorCards(
                (previous) => new Set([...previous, ...entries.map((entry) => entry.key)]),
              )
            }
          />
        ))}
      </div>
    );
    const timeDivider =
      groupTime === undefined ? null : (
        <time className="message-time-divider" dateTime={new Date(groupTime).toISOString()}>
          {messageTimeLabel(groupTime)}
        </time>
      );
    if (item.kind === 'separator' && item.stopMarker)
      return <ChatStatusRow key={item.id} title={activityText('stopped')} tone="stopped" />;
    if (item.kind === 'separator')
      return (
        <div key={item.id} className="breath-marker">
          {item.text}
        </div>
      );
    if (item.kind === 'run')
      return (
        <Fragment key={item.id}>
          {timeDivider}
          <ChatActivity
            run={item}
            showDetails={showReasoning}
            showProgress={progressRuns.has(item.id)}
            superseded={!item.autonomousOrigin && latestRunByScene.get(item.sceneId) !== item.id}
            errorAlreadyShown={visibleErrors.has(item.id)}
            onOpenSubagents={openSubagents}
            sceneLabel={
              state.historyScope === 'all'
                ? sceneName(item, state.currentScene, state.sceneNames)
                : undefined
            }
          />
        </Fragment>
      );
    const globalBeingMessage = isGlobalBeingMessage(item);
    const canWriteWorkPlan = globalBeingMessage
      ? isMainChat
      : inCurrentScene(item, state.currentScene);
    const showPushLabel =
      isMainChat &&
      item.role === 'being' &&
      (item.proactive ?? (globalBeingMessage || inferredPushes?.has(item.id) === true));
    const feedbackReply = feedback.replies?.get(item.id);
    const editingFeedback = item.id === feedback.replyId;
    const replyBody = chatConnectorCards?.bodies?.get(item.id) ?? item.text;
    const themePreview =
      (mobileWeb || state.desktop) && state.embedded && item.role === 'being' && !item.streaming
        ? extractBeingThemePreview(replyBody)
        : undefined;
    const attachment = hasAttachmentMessage(item);
    const processing = attachment ? attachmentProcessing(item) : null;
    const notices = (item.sourceMessageIds || [item.id]).flatMap(
      (id) => bubbleNotices.get(id) || [],
    );
    const documentWarning =
      mobileWeb && item.role === 'user'
        ? notices.find(
            (notice) =>
              !notice.modelLimit && !notice.notice && !notice.retry && notice.text.startsWith('⚠'),
          )
        : undefined;
    const recovery = documentWarning && documentReadNotice(item.text, documentWarning.text);
    const body = themePreview?.body ?? replyBody;
    const reply = item.role === 'being' ? connectorReplyText(body, !!cards) : body;
    const displayBody = body && !reply && !cards ? t('connectorLinkHidden') : reply;
    let text = splitSchedulingHint(attachment ? originalMessageText(item) : displayBody).text;
    if (feedbackReply)
      text = feedbackReply.draft?.description ?? feedbackReply.legacy ?? feedbackReply.notes;
    let mixedMedia = false;
    if (item.role === 'being') {
      if (text.includes('being.image-generation')) {
        const blocks = imageGenerationBlocks(text);
        mixedMedia = blocks.some((block) => block.kind === 'receipt');
        text = blocks
          .filter((block) => block.kind === 'text')
          .map((block) => block.text)
          .join('\n');
      }
      const files = beingFileBlocks(text);
      if (files.length) {
        mixedMedia = true;
        text = files
          .filter((block) => block.kind === 'text')
          .map((block) => block.text)
          .join('\n');
      }
    }
    const info = {
      text: text.trim() && (attachment || !isImageOnlyMarkdown(text)) ? text : '',
      time: item.createdAt,
      fallbackTime: item.timestamp,
      feedback:
        item.role !== 'system' && !feedback.replyId ? state.host?.actions.feedback : undefined,
      conversationJSON:
        item.role !== 'system'
          ? async () => {
              const scene = state.items.filter(
                (entry) =>
                  entry.sceneId === item.sceneId &&
                  (entry.kind !== 'message' || !entry.queued) &&
                  (entry.kind !== 'run' || !entry.autonomousOrigin),
              );
              const selected = scene.findIndex(
                (entry) => entry.id === item.id || item.sourceMessageIds?.includes(entry.id),
              );
              const isUser = (entry: ChatItem) => entry.kind === 'message' && entry.role === 'user';
              let start = selected;
              while (start >= 0 && !isUser(scene[start])) start--;
              const next =
                start >= 0 ? scene.findIndex((entry, i) => i > selected && isUser(entry)) : -1;
              const turn = start < 0 ? [item] : scene.slice(start, next >= 0 ? next : undefined);
              const archived = turn.filter(
                (entry): entry is Message => entry.kind === 'message' && !!entry.archived,
              );
              const bodies = archived.length
                ? await readBodies(runtime.historySearchCache(), archived)
                : undefined;
              if (archived.some((entry) => !bodies?.has(entry.historySeq!)))
                throw new Error(t('messageUnavailable'));
              return JSON.stringify(
                {
                  version: 1,
                  sceneId: item.sceneId ?? null,
                  selectedMessageId: item.id,
                  timeline: await Promise.all(
                    turn
                      .filter((entry) => entry.kind !== 'separator')
                      .map(async (entry) => {
                        if (entry.kind === 'run')
                          return {
                            ...entry,
                            entries: await Promise.all(
                              entry.entries.map(async (step) =>
                                step.readDetail ? { ...step, ...(await step.readDetail()) } : step,
                              ),
                            ),
                          };
                        const {
                          id,
                          kind,
                          role,
                          text,
                          timestamp,
                          createdAt,
                          historySeq,
                          replyId,
                          turnId,
                          streaming,
                          interim,
                          persistedStreamId,
                          statusRunId,
                        } = entry;
                        return {
                          id,
                          kind,
                          role,
                          text: bodies?.get(historySeq!) ?? text,
                          timestamp,
                          createdAt,
                          historySeq,
                          replyId,
                          turnId,
                          streaming,
                          interim,
                          persistedStreamId,
                          statusRunId,
                        };
                      }),
                  ),
                },
                null,
                2,
              );
            }
          : undefined,
    };
    const historicalActivity = item.subagentReceipts?.length ? (
      <HistoricalSubagentActivity tasks={item.subagentReceipts} onOpen={openSubagents} />
    ) : null;
    const instant = info.time === undefined ? undefined : new Date(info.time);
    const dateTime =
      instant && Number.isFinite(instant.getTime()) ? instant.toISOString() : undefined;
    const exactTime = fullMessageTime(info.time, info.fallbackTime);
    const shortTime = exactTime.match(/\d{1,2}:\d{2}/)?.[0];
    const channel = item.attachmentViews?.[0]?.channel;
    const sender =
      item.role === 'being' && (!channel || channel === 'portal')
        ? state.displayName || item.label
        : item.label;
    return (
      <Fragment key={item.id}>
        {timeDivider}
        {item.role === 'being' && historicalActivity}
        <div
          ref={(el) => {
            for (const id of item.sourceMessageIds || [item.id]) {
              if (el) messageElements.current.set(id, el);
              else messageElements.current.delete(id);
            }
          }}
          data-sending={state.sendingMessageId === item.id || undefined}
          data-unsent={(item.role === 'user' && !!item.retry) || undefined}
          data-message-id={item.id}
          data-history-seq={item.historySeq}
          data-reply-id={item.replyId}
          className={`message ${item.role}${item.persistedFrom === 'partial' ? ' message-partial' : ''}${item.consecutive ? ' consecutive' : ''}${highlighted === item.id || item.sourceMessageIds?.includes(highlighted || '') ? ' index-target' : ''}`}
        >
          {item.role === 'system' ? (
            <SystemStatusRow
              item={item}
              sceneLabel={
                state.historyScope === 'all'
                  ? sceneName(item, state.currentScene, state.sceneNames)
                  : undefined
              }
            >
              <CopyMessage appearance="chat" text={item.text} copy={bridge.copyText} />
            </SystemStatusRow>
          ) : webRenderer && cards && replyBody === '' && !attachment ? (
            cards
          ) : (
            <ImageMessageTime.Provider value={exactTime}>
              <MessageHoverRow
                sent={item.role === 'user'}
                showPushLabel={showPushLabel}
                sceneLabel={
                  state.historyScope === 'all' &&
                  !globalBeingMessage &&
                  !inCurrentScene(item, state.currentScene)
                    ? sceneName(item, state.currentScene, state.sceneNames)
                    : undefined
                }
                bodyProps={(hasExtraActions) =>
                  editingFeedback
                    ? { className: 'message-bubble-body' }
                    : {
                        className: 'message-bubble-body',
                        tabIndex: 0,
                        role: 'group',
                        'aria-label': t('messageFrom', {
                          value: item.role === 'user' ? t('you') : sender,
                        }),
                        'aria-haspopup': 'menu',
                        'aria-keyshortcuts': shortcutAria(shortcuts().context.keys),
                        onContextMenu: (event) =>
                          messageMenu.openMenu(event, { ...info, hasExtraActions }),
                        onKeyDown: (event) =>
                          messageMenu.openMenu(event, { ...info, hasExtraActions }),
                      }
                }
                mixedMedia={mixedMedia}
                time={
                  shortTime && (
                    <time className="message-hover-time" title={exactTime} dateTime={dateTime}>
                      {shortTime}
                    </time>
                  )
                }
                copy={
                  !editingFeedback &&
                  !compactActions &&
                  info.text && (
                    <CopyMessage appearance="chat" text={info.text} copy={bridge.copyText} />
                  )
                }
                menu={attachmentMenuMessageId === item.id ? messageMenu.attachmentTarget : null}
                feedback={
                  <div className="message-feedback">
                    {state.sendingMessageId === item.id && (
                      <small className="message-sending" role="status">
                        {t('sendingMessage')}
                      </small>
                    )}
                    {notices.map((notice) =>
                      recovery && notice === documentWarning ? null : (
                        <SystemStatusRow key={notice.id} item={notice} inActions />
                      ),
                    )}
                    {attachment ? (
                      <AttachmentMessageStatus message={item} processing={processing} />
                    ) : (
                      (item.retry || item.reviewQueued) && <TextDeliveryStatus message={item} />
                    )}
                  </div>
                }
                actions={(mediaActions, hasExtraActions) =>
                  !editingFeedback && (
                    <>
                      <ChatActionTooltip
                        content={t('moreMessageActions')}
                        disabled={activeMenuMessageId === item.id}
                      >
                        <button
                          type="button"
                          className="message-more"
                          aria-label={t('moreMessageActions')}
                          aria-haspopup="menu"
                          aria-expanded={activeMenuMessageId === item.id}
                          onClick={(event) =>
                            messageMenu.showMenu(
                              event.currentTarget,
                              { ...info, hasExtraActions },
                              { mode: compactActions ? 'compact' : 'more' },
                            )
                          }
                        >
                          <Icon name="chat-more" width="16" height="16" />
                        </button>
                      </ChatActionTooltip>
                      {mediaActions}
                    </>
                  )
                }
              >
                {item.historyContentError && !item.streaming && !item.text.trim() ? (
                  <ChatStatusRow
                    title={t('emptyMessageInHistory')}
                    detail={t('messageUnavailable')}
                    tone="error"
                    retry={{
                      label: t('reloadThisMessage'),
                      run: () =>
                        void runtime.loadHistoryTarget(item.historySeq!, item.sceneId || '', true),
                    }}
                  />
                ) : attachment ? (
                  <AttachmentMessageContent
                    message={item}
                    imageCache={runtime.historySearchCache()}
                    onLoaded={runtime.attachmentViewsLoaded}
                    processing={processing}
                    endpoint={item.attachmentEndpoint || historyEndpoint}
                    cacheScope={historyStorageScope}
                  />
                ) : feedback.edit && feedbackReply ? (
                  <FeedbackDraft
                    id={item.id}
                    reply={feedbackReply}
                    cardKey={feedback.cardKey(feedbackReply)}
                    edit={feedback.edit}
                    mount={editingFeedback ? feedback.mount : undefined}
                  />
                ) : (
                  <ImageGenerationAnswer
                    text={item.role === 'being' ? displayBody : ''}
                    streaming={item.streaming}
                    endpoint={historyEndpoint}
                    enabled={!mobileWeb}
                  >
                    {(text, blockId) => (
                      <ScheduledMessage
                        key={state.historyEpoch}
                        text={item.role === 'being' ? text : item.text}
                        messageId={item.id}
                        planReceipts={planReceipts.get(item.id)}
                        planDrafts={state.workPlanDrafts}
                        subagentModels={canWriteWorkPlan ? progress?.subagentModels : undefined}
                        planProgress={
                          item.role === 'user' &&
                          !item.queued &&
                          item.sceneId === state.currentScene.sceneId
                            ? (progress ?? undefined)
                            : undefined
                        }
                        sendWorkPlan={
                          canWriteWorkPlan
                            ? (message) =>
                                new Promise<void>((resolve, reject) => {
                                  const failed = () =>
                                    reject(new Error(t('submissionUnconfirmedCheckWorkFirst')));
                                  void runtime
                                    .send(message, [], {
                                      preserveComposer: true,
                                      onAdmission: (ok) => (ok ? resolve() : failed()),
                                    })
                                    .catch(reject);
                                })
                            : undefined
                        }
                        workPlanReadOnlyMessage={
                          canWriteWorkPlan
                            ? undefined
                            : globalBeingMessage
                              ? t('submitDraftInMainChat')
                              : t('openTheOriginalConversationToEdit')
                        }
                        workScope={() => {
                          if (globalBeingMessage) return '';
                          const at = state.items.findIndex(
                            (entry) =>
                              entry.id === item.id || item.sourceMessageIds?.includes(entry.id),
                          );
                          for (let i = at - 1; i >= 0; i--) {
                            const entry = state.items[i];
                            if (
                              entry.kind === 'message' &&
                              entry.role === 'user' &&
                              !entry.queued &&
                              entry.sceneId === item.sceneId
                            )
                              return composerWorkReferences(entry.text)
                                .filter((ref) => ref.kind === 'plan' || ref.kind === 'project')
                                .map((ref) => ref.markdown)
                                .join(' ');
                          }
                          return '';
                        }}
                        intelligentUI={item.role === 'being'}
                        commandLabels={item.role === 'user'}
                        feedbackCommand={
                          state.canRequestFeedback && item.sceneId === state.currentScene.sceneId
                        }
                        storageKey={
                          state.intelligentUIStorageKey(
                            historyStorageScope,
                            item.sceneId,
                            item.historySeq ?? item.id,
                          ) + (blockId ? `:${blockId}` : '')
                        }
                        onContinue={(text) => {
                          state.appendDraft(text);
                          composer.current?.focus();
                        }}
                        onEdit={
                          inCurrentScene(item, state.currentScene)
                            ? () => {
                                state.setIntelligentUIEnabled(true);
                                state.setIntelligentUIForMessage(true);
                                requestAnimationFrame(() => composer.current?.focus());
                              }
                            : undefined
                        }
                        onSnapshot={(text, _values, _apps, active) => {
                          state.recordIntelligentUISnapshot(item.sceneId || 'global', text, active);
                        }}
                        streaming={item.streaming}
                        onPlace={!keywordNavigation ? undefined : openFromFlow}
                      />
                    )}
                  </ImageGenerationAnswer>
                )}
                {themePreview &&
                  (themePreview.proposal ? (
                    <BeingThemePreview
                      proposal={themePreview.proposal}
                      apply={() =>
                        bridge.send({
                          type: 'beings:apply-theme-proposal',
                          proposal: themePreview.proposal,
                        })
                      }
                    />
                  ) : (
                    <p role="status">{t('invalidTheme')}</p>
                  ))}
              </MessageHoverRow>
              {recovery && (
                <div className="message-feedback" role="alert">
                  {recovery}
                </div>
              )}
              {cards}
            </ImageMessageTime.Provider>
          )}
        </div>
        {item.role === 'user' && historicalActivity}
        {item.role === 'user' && item.replyFailure && !failedRequests.has(item.id) && (
          <ChatStatusRow
            title={replyText(item.replyFailure)}
            detail={replyText(
              item.replyFailure === 'workLoopStopped'
                ? 'checkWorkReceipts'
                : 'checkBeforeResending',
            )}
          />
        )}
      </Fragment>
    );
  };
  // Live rows get the current render closure on every notification. Settled
  // rows reuse theirs across token frames and read the latest values on demand.
  const renderHistory = useMemoizedFn(renderItem);
  const historyRevision = useMemo(
    () => ({
      revision: state.historyRevision,
      feedbackReply: feedback.replyId,
      showReasoning,
      highlighted,
      activeMenuMessageId,
      attachmentMenuMessageId,
      target: messageMenu.attachmentTarget,
      cancelledConnectorCards,
      keywordNavigation,
      mobileWeb,
      compactActions,
      bridge,
      runtime,
    }),
    [
      state.historyRevision,
      feedback.replyId,
      showReasoning,
      highlighted,
      activeMenuMessageId,
      attachmentMenuMessageId,
      messageMenu.attachmentTarget,
      cancelledConnectorCards,
      keywordNavigation,
      mobileWeb,
      compactActions,
      bridge,
      runtime,
    ],
  );

  return (
    <>
      <VirtualTranscript
        items={visibleTimeline}
        reader={reader}
        state={state}
        runtime={runtime}
        history={history}
      >
        {(item, size) =>
          item.id === letterRowId ? (
            archive && <LetterCard {...archive} />
          ) : item.kind === 'message' && item.archived ? (
            <div
              className={item.role === 'user' ? 'scene-loading-sent' : 'scene-loading-reply'}
              aria-busy="true"
              style={{ height: size }}
            >
              <div className="scene-loading-bubble" aria-hidden="true">
                <i />
                <i />
              </div>
            </div>
          ) : (
            <TranscriptRow
              item={item}
              groupTime={timeGroups.get(item.id)}
              revision={historyRevision}
              render={
                item.kind === 'separator' ||
                (item.kind === 'run' && Boolean(item.end)) ||
                (item.kind === 'message' && !item.streaming && state.sendingMessageId !== item.id)
                  ? renderHistory
                  : renderItem
              }
            />
          )
        }
      </VirtualTranscript>
      {feedback.form}
    </>
  );
}

// Keep scroll-driven renders below the timeline, markdown and composer models.
function VirtualTranscript({
  state,
  runtime,
  items,
  history,
  reader,
  children,
}: {
  state: ChatState;
  runtime: ChatRuntime;
  items: ChatItem[];
  history: ReturnType<typeof useHistoryWindow>;
  reader: ReturnType<typeof useMessageScroll>;
  children: (item: ChatItem, size: number) => ReactNode;
}) {
  const keysCache = useRef<string[]>([]);
  const keys = useMemo(() => {
    const prev = keysCache.current;
    if (prev.length === items.length && items.every((item, index) => item.id === prev[index]))
      return prev;
    const next = items.map((item) => item.id);
    keysCache.current = next;
    return next;
  }, [items]);
  const previousKeys = useRef(keys);
  // TanStack shifts its range and offset during render. A StrictMode replay
  // must use the same pre-page coordinates until the new keys are committed.
  const offsetBeforeShift = useMemo(() => {
    const list = reader.viewport.current;
    if (!list?.range || previousKeys.current === keys) return;
    const { startIndex, endIndex } = list.range;
    const shifted = [startIndex, endIndex].some((index) => {
      const id = previousKeys.current[index];
      return keys[index] !== id && keys.includes(id);
    });
    return shifted ? list.scrollOffset : undefined;
  }, [keys, reader.viewport]);
  // Keep native input that arrived before its scroll event. Apply the prefix
  // correction only on the commit that replaces the previous keys.
  const beforeShift =
    previousKeys.current !== keys && offsetBeforeShift != null && !reader.scrollLock.current
      ? reader.container.current?.scrollTop
      : undefined;
  const pendingScroll =
    beforeShift === undefined ? 0 : beforeShift - (offsetBeforeShift ?? beforeShift);
  const currentRange = reader.viewport.current?.range;
  const readingId = reader.readingId;
  const reading = readingId ? keys.indexOf(readingId) : -1;
  // Mount the live tail directly on the first non-empty render so the initial
  // layout settles at the floor before paint instead of mounting index 0..N first.
  const enteringTail =
    reader.scrollLock.current &&
    keys.length > 0 &&
    (previousKeys.current.length === 0 ||
      ((reader.viewport.current?.scrollOffset ?? 0) <
        (reader.container.current?.scrollTop ?? 0) - 1 &&
        (currentRange?.endIndex ?? -1) < keys.length - 1));
  const tailRange = enteringTail
    ? { startIndex: Math.max(0, keys.length - 16), endIndex: keys.length - 1 }
    : null;
  // Restoring a long reply can move scrollTop by more than the entire buffer
  // before ResizeObserver reports its height. Keep the reader in both passes.
  function includeReader<T extends { startIndex: number; endIndex: number }>(range: T) {
    if (tailRange) return { ...range, ...tailRange };
    if (reading < 0 || (reading >= range.startIndex && reading <= range.endIndex)) return range;
    const startIndex = Math.min(range.startIndex, reading);
    const endIndex = Math.max(range.endIndex, reading);
    // A restored reply can put the estimate a page away. Mounting the gap
    // would evict the visible body from the prefetch window. A scrollbar jump
    // moves the old row off screen, so use the new range in that case.
    if (endIndex - startIndex >= HISTORY_WINDOW_PAGE) {
      const row = reader.viewport.current?.elementsCache
        .get(keys[reading])
        ?.getBoundingClientRect();
      const box = reader.container.current?.getBoundingClientRect();
      if (!row || !box || row.bottom <= box.top || row.top >= box.bottom) return range;
      return { ...range, startIndex: reading, endIndex: reading };
    }
    return { ...range, startIndex, endIndex };
  }
  // Initial bottom alignment measures speculative rows. Only keep extra rows
  // once the reader has actually left the live tail in this conversation.
  const browsing = !reader.scrollLock.current;
  const browsedScene = useRef<typeof state.currentScene | null>(null);
  const retainNearby = browsing || browsedScene.current === state.currentScene;
  useLayoutEffect(() => {
    if (browsing) browsedScene.current = state.currentScene;
    else if (!retainNearby) browsedScene.current = null;
  }, [browsing, retainNearby, state.currentScene]);
  const virtual = useVirtualizer<HTMLDivElement, HTMLDivElement, string>({
    count: keys.length,
    getScrollElement: () => reader.container.current,
    getItemKey: useMemo(() => (index: number) => keys[index], [keys]),
    estimateSize: () => 120,
    // A hidden pane reports 0 × 0 for both the viewport and its rows. Keep the
    // last visible range and fractional heights until the pane has a layout again.
    observeElementRect: (list, update) =>
      observeElementRect(list, (rect) => {
        if (rect.width || rect.height) update(rect);
      }),
    measureElement: (node, entry, list) => {
      const box = entry?.borderBoxSize[0];
      if (box?.inlineSize) return box.blockSize;
      const index = list.indexFromElement(node);
      return list.itemSizeCache.get(keys[index]) ?? node.getBoundingClientRect().height;
    },
    initialOffset: () => keys.length * 120,
    anchorTo: beforeShift === undefined ? 'start' : 'end',
    scrollToFn: (offset, options, list) => elementScroll(offset + pendingScroll, options, list),
    // Match the trailing body buffer. Only already-mounted rows use the extra space.
    overscan: retainNearby ? 18 : 5,
    rangeExtractor: (range) => defaultRangeExtractor(includeReader(range)),
  });
  // The reader compensates for wrapping and delayed media within a bubble.
  virtual.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  const candidates = virtual.getVirtualItems();
  const active = limitOverscan(
    candidates,
    tailRange ?? (virtual.range && includeReader(virtual.range)),
    virtual.scrollRect?.height ?? 0,
  );
  const rows = retainNearby
    ? retainMountedRows(candidates, active, virtual.elementsCache, HISTORY_WINDOW_PAGE)
    : active;
  const first = rows[0],
    last = rows.at(-1);
  useLayoutEffect(() => {
    reader.viewport.current = virtual;
    return () => {
      reader.viewport.current = null;
    };
  }, [reader.viewport, virtual]);
  // Re-arm the top marker after each prepend. Scrolling within a page
  // requires no history checks or timers.
  const edge = useRef<HTMLDivElement>(null);
  const more = useMemoizedFn(history.more);
  const firstHistoryKey = items.find((item) => item.kind === 'message' && item.historySeq)?.id;
  const firstKey = keys[0] ? `${keys[0]}\0${firstHistoryKey ?? ''}` : undefined;
  const canLoad = history.hasMore && !!firstKey && !reader.scrollLock.current;
  useEffect(() => {
    if (!canLoad || !edge.current || !reader.container.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        // A prepend and a scroll can move the same marker out and back in one batch.
        if (entries.at(-1)?.isIntersecting && !reader.scrollLock.current) void more();
      },
      { root: reader.container.current, rootMargin: '5000px 0px 0px' },
    );
    observer.observe(edge.current);
    return () => observer.disconnect();
  }, [canLoad, firstKey, reader.container, reader.scrollLock, more]);
  useTranscriptMemory(
    { state, runtime },
    items,
    active[0]?.index ?? 0,
    (active.at(-1)?.index ?? -1) + 1,
    reader.scrollLock,
  );
  // A placeholder acquires a message element after its cache read completes.
  const archived = rows
    .filter((row) => {
      const item = items[row.index];
      return item.kind === 'message' && item.archived;
    })
    .map((row) => row.key)
    .join('\0');
  const commitRange = useMemoizedFn(reader.commitRange);
  useLayoutEffect(() => {
    if (virtual.itemSizeCache.size > keys.length + 40) {
      const current = new Set(keys);
      for (const key of virtual.itemSizeCache.keys())
        if (!current.has(key)) virtual.itemSizeCache.delete(key);
    }
    // Removing the sending label can clamp scrollTop before the first reply
    // grows the transcript in the same frame. Record that shorter floor now,
    // even if the row IDs did not change, before it looks like an upward scroll.
    previousKeys.current = keys;
    commitRange(first?.index ?? 0, (last?.index ?? -1) + 1, beforeShift);
  }, [
    first?.index,
    last?.index,
    keys,
    commitRange,
    beforeShift,
    archived,
    virtual,
    state.sendingMessageId,
  ]);
  return (
    <>
      <div ref={edge} aria-hidden="true" />
      <div className="history-page-control">
        {!state.historyRefreshing && history.loading && (
          <div className="history-page-loading" role="status">
            <span aria-hidden="true" />
            {t('loadingOlderMessages')}
          </div>
        )}
      </div>
      {first && first.start > 0 && <div aria-hidden="true" style={{ height: first.start }} />}
      {rows.map((row) => (
        <div
          key={row.key}
          data-index={row.index}
          data-row-id={row.key}
          ref={virtual.measureElement}
          className="chat-virtual-row"
        >
          {children(items[row.index], row.size)}
        </div>
      ))}
      {last && last.index < keys.length - 1 && (
        <div aria-hidden="true" style={{ height: virtual.getTotalSize() - last.end }} />
      )}
    </>
  );
}
