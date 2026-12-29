import { parseFeedbackDraft } from '../../../shared/chat/feedback';
import { t } from '../../locales/chat-runtime';
import type { ChatItem, ChatState, Message } from '../models/chat';
import type { MessageScene } from '../../shared/models/chat-activity';
import type { createStreamScheduler } from './scheduler';
import type { Splice } from './stream-turn';
import type { RoutedEvent } from './recovery';
import { messageScene, sceneItems, MESSAGE_GROUP_GAP_MS } from '../models/scenes';
import {
  type HistoryAppend,
  type HistoryOptions,
  type MarkerScene,
  type SpeechFragment,
  type createHistoryReconciler,
  breathMarkerLabel,
  formatTime,
  visibleMessageText,
} from '../history/reconcile';

// One writer for live SSE, replay and restored rows. Only the current epoch can
// paint buffered text. The reconciler owns persistence and echo matching.
export function createTranscript(
  state: ChatState,
  options: HistoryOptions,
  {
    lifetime,
    scheduler,
    changed,
    reconciler,
    epoch,
    anchor,
    onText,
  }: {
    lifetime: AbortSignal;
    scheduler: ReturnType<typeof createStreamScheduler>;
    changed(): void;
    reconciler(): ReturnType<typeof createHistoryReconciler>;
    epoch(): number;
    anchor(message: Message): void;
    onText(): void;
  },
) {
  const { requestAnimationFrame, cancelAnimationFrame } = scheduler;
  let streamMessage: Message | null = null,
    streamText = '';
  let lastMessageTime: number | null = null;
  // Exact text of completed progress segments in this reply, used only to
  // reconcile servers that persist progress and the final answer as one row.
  let streamReplyPrefix = '';
  let textFrame: number | null = null;
  function cancelTextFrame() {
    if (textFrame !== null) cancelAnimationFrame(textFrame);
    textFrame = null;
  }

  function updateMessage(message: Message | null, text: string) {
    if (!message) return;
    message.text =
      !message.streaming && message.persistedText !== undefined ? message.persistedText : text;
    changed();
  }
  function setMessageStreaming(message: Message | null, streaming: boolean) {
    if (!message) return;
    message.streaming = streaming;
    if (!streaming && message.persistedText !== undefined) message.text = message.persistedText;
    changed();
  }
  let progressBubbles: SpeechFragment[] = [];
  function splitStreamProgress() {
    if (!streamText) return;
    cancelTextFrame();
    if (streamMessage) {
      const visible = visibleMessageText('being', streamText, true);
      if (visible) {
        updateMessage(streamMessage, visible);
        streamMessage.interim = true;
        streamMessage.requestMessageId = undefined;
        progressBubbles.push({ message: streamMessage, text: streamText });
        anchor(streamMessage);
        setMessageStreaming(streamMessage, false);
        reconciler().noteLocalEcho('being', streamText, state.activeScene, streamMessage);
        streamReplyPrefix += streamText;
      } else removeMessage(streamMessage);
    }
    streamMessage = null;
    streamText = '';
  }
  function noteStreamEcho() {
    reconciler().noteLocalEcho(
      'being',
      streamText,
      state.activeScene,
      streamMessage,
      streamReplyPrefix ? [streamReplyPrefix + streamText] : [],
    );
    streamReplyPrefix = '';
    progressBubbles = [];
  }
  function removeMessage(message: Message | null) {
    if (!message) return;
    state.items = state.items.filter((item) => item !== message);
    changed();
  }
  let lastRole: Message['role'] | null = null;
  let lastSceneId: string | undefined;
  function addMessage(
    role: Message['role'],
    text: string,
    streaming = false,
    history?: { timestamp: string; createdAt?: number },
    batch?: HistoryAppend,
    scene: MessageScene = role === 'being' ? state.activeScene : state.currentScene,
    statusMessageId?: string,
    proactive?: boolean,
  ) {
    if (lifetime.aborted) return null;
    if (!streaming && role !== 'system')
      text = visibleMessageText(role, text, false, scene.sceneId);
    if (!text && !streaming) return null; // skip empty after cleaning

    const ts = history?.timestamp || formatTime();
    const label = role === 'user' ? 'you' : state.name;

    // Resolve message epoch for gap detection
    const msgTime = history?.createdAt ?? (history?.timestamp ? null : Date.now());
    // A global SBS reply may have been added by a different runtime. Include
    // the visible timeline so its newer timestamp breaks an old scene gap.
    const visibleTime =
      batch?.visibleTime ??
      sceneItems(state.items, state.historyScope, state.currentScene, state.showSbsMessages).reduce(
        (latest: number, item) =>
          item.kind === 'message' && item.createdAt !== undefined && Number.isFinite(item.createdAt)
            ? Math.max(latest, item.createdAt)
            : latest,
        0,
      );
    // lastMessageTime already tracks every new message within this batch.
    if (batch) batch.visibleTime = visibleTime;
    const prevMessageTime = Math.max(visibleTime, lastMessageTime || 0);

    // Time gap if >5min since last message — applies to both live and history
    let hasTimeGap = false;
    let breaksRoleGroup = false;
    if (prevMessageTime && msgTime) {
      const gap = msgTime - prevMessageTime;
      breaksRoleGroup = gap > MESSAGE_GROUP_GAP_MS;
      if (gap > 300000) {
        hasTimeGap = true;
      }
    }
    if (msgTime) lastMessageTime = Math.max(lastMessageTime || 0, msgTime);

    // Break consecutive grouping if there's a time gap (being's moments should be separate)
    const consecutive =
      role === lastRole &&
      scene.sceneId === lastSceneId &&
      role !== 'system' &&
      !hasTimeGap &&
      !breaksRoleGroup;
    lastRole = role;
    lastSceneId = scene.sceneId;

    const messageId = `message-${options.nextId()}`;
    const message: Message = {
      ...scene,
      kind: 'message',
      id: messageId,
      requestMessageId: role === 'being' && streaming ? requestMessageId : undefined,
      replyId:
        role === 'being' && streaming
          ? progressBubbles[0]?.message.replyId || messageId
          : undefined,
      turnId: role === 'user' ? `turn-${options.nextId()}` : undefined,
      feedbackDraftId: streaming && role === 'being' && !proactive ? feedbackDraftId : undefined,
      role,
      proactive,
      text,
      streaming,
      timestamp: ts,
      createdAt: msgTime || undefined,
      label,
      consecutive,
      statusMessageId,
    };
    state.items.push(message);
    if (role === 'being' && streaming) anchor(message);
    changed();
    return message;
  }

  // Do not append unmarked bytes to a known question. Keep the exact stream
  // prefix so a subsequent handoff can close the old segment in place.
  function isolateText(splice: Splice) {
    if (splice.unassigned) return;
    splice.unassigned = {
      owner: requestMessageId,
      prefix: streamMessage,
      text: streamText,
      suffix: '',
    };
    finalizePartialBubble();
    resetReply();
  }

  function closePrecedingText(splice: Splice, resume = false) {
    const part = splice.unassigned;
    if (!part) return;
    splice.unassigned = undefined;
    const fragment = part.fragment;
    if (!fragment || fragment.interim || fragment.historySeq || part.prefix?.historySeq) return;
    const text = part.text + part.suffix;
    const target = part.prefix ?? fragment;
    if (part.prefix) removeMessage(fragment);
    target.requestMessageId = part.owner;
    updateMessage(target, visibleMessageText('being', text, true));
    if (resume && !splice.previousStopped && !splice.ended && fragment === streamMessage) {
      streamMessage = target;
      streamText = text;
      requestMessageId = part.owner;
      setMessageStreaming(target, true);
      return;
    }
    setMessageStreaming(target, false);
    reconciler().noteLocalEcho('being', text, state.activeScene, target);
    if (fragment === streamMessage) resetReply();
  }

  // A handoff can beat a rejection. Keep the text for review, without
  // attributing it to a rejected request or guessing another owner.
  function rejectContinuation(id: string) {
    if (requestMessageId === id) requestMessageId = undefined;
    for (const item of state.items) {
      if (item.kind === 'message' && item.requestMessageId === id) {
        item.requestMessageId = undefined;
        item.uncertainBoundary = true;
      }
    }
    state.items = state.items.filter(
      (item) => item.kind !== 'separator' || item.continuationTurn !== id || item.historySeq,
    );
    changed();
  }

  function acceptContinuation(
    data: RoutedEvent,
    acceptedId: string | undefined,
    settled: boolean,
    replayStarted: (at: number) => void,
  ) {
    const scene = Object.prototype.hasOwnProperty.call(data, 'scene_id')
      ? messageScene(data)
      : state.activeScene;
    // Prefer the admitted request over a later rejected send. Replay and
    // continuations arriving before the 202 can still use the submitted row.
    let user = settled
      ? undefined
      : state.items.findLast(
          (item): item is Message =>
            item.kind === 'message' &&
            item.role === 'user' &&
            !item.queued &&
            (acceptedId ? item.id === acceptedId : reconciler().echoScenesMatch(item, scene)),
        );
    // A passive reader may only have a completed older exchange in its cache.
    // Its last user row cannot own a new continuation from another window.
    if (!acceptedId && user?.historySeq) {
      const seq = user.historySeq;
      if (
        state.items.some(
          (item) =>
            item.kind === 'message' &&
            item.role === 'being' &&
            !item.interim &&
            !item.proactive &&
            item.historySeq &&
            item.historySeq > seq &&
            reconciler().echoScenesMatch(item, scene),
        )
      )
        user = undefined;
    }
    // A shared reader can switch questions without a preceding message_stop.
    // Finish the old writer without confirming the newly admitted question.
    if (!user || requestMessageId !== user.id) {
      finalizePartialBubble();
      noteStreamEcho();
      resetReply(user?.id, user?.feedbackDraftId);
    }
    if (!user) return;
    if (user.createdAt !== undefined) replayStarted(Math.min(Date.now(), user.createdAt));
    const key = user.id;
    if (
      state.items.some(
        (item) =>
          item.kind === 'separator' &&
          (item.continuationTurn === key ||
            (item.marker &&
              item.historySeq &&
              item.yielded &&
              reconciler().echoScenesMatch(item, scene) &&
              ((user.createdAt !== undefined &&
                item.createdAt !== undefined &&
                item.createdAt >= user.createdAt) ||
                // Heart persists the yield marker immediately BEFORE the inserted user row.
                (user.historySeq && item.historySeq === user.historySeq - 1)))),
      )
    )
      return;
    const now = Date.now();
    // Heart persists the yield marker before the interrupting input. Match that
    // order immediately so history acknowledgement cannot move the separator
    // across the user's bubble and shift the visible conversation a second time.
    state.items.splice(state.items.indexOf(user), 0, {
      ...scene,
      kind: 'separator',
      id: `marker-${options.nextId()}`,
      marker: true,
      yielded: true,
      handoffMarker: true,
      continuationMarker: true,
      continuationTurn: key,
      interruptStartedAt: user.createdAt,
      createdAt: now,
      text: t('continuationTime', { value: formatTime() }),
    });
    changed();
  }

  function addBreathMarker(text: string, timestamp: string | null = null, scene: MarkerScene = {}) {
    if (reconciler().mergeContinuationMarker(text, scene)) return;
    const marker: Extract<ChatItem, { kind: 'separator' }> = {
      ...scene,
      kind: 'separator',
      id: `marker-${options.nextId()}`,
      marker: true,
      yielded: /^\[breath yielded/i.test(text || ''),
      handoffMarker: /^\[breath (?:yielded|superseded)/i.test(text || ''),
      stopMarker: /^\[breath interrupted/i.test(text || ''),
      text: `· ${breathMarkerLabel(text)} · ${timestamp || formatTime()} ·`,
    };
    const at = scene.createdAt;
    const index =
      at !== undefined && Number.isFinite(at)
        ? state.items.findIndex(
            (item) => (item.kind === 'run' ? item.start : (item.createdAt ?? -Infinity)) > at,
          )
        : -1;
    state.items.splice(index < 0 ? state.items.length : index, 0, marker);
    reconciler().orderHistoryItem(marker);
    if (marker.stopMarker) options.onStopMarker?.(marker);
    lastRole = 'system';
    changed();
  }

  /** Both SSE and replay share one visual writer. After the first bubble,
   * token bursts update the store only once per animation frame. */
  function appendStreamText(text: string, proactive?: boolean, beforeHandoff?: Splice) {
    if (beforeHandoff) isolateText(beforeHandoff);
    streamText += text;
    if (!streamMessage) {
      const visible = visibleMessageText('being', streamText, true);
      if (!visible) return;
      onText();
      streamMessage = addMessage(
        'being',
        visible,
        true,
        undefined,
        undefined,
        state.activeScene,
        undefined,
        proactive,
      );
    } else if (textFrame === null) {
      const rafEpoch = epoch();
      textFrame = requestAnimationFrame(() => {
        textFrame = null;
        if (rafEpoch !== epoch()) return;
        if (streamMessage?.streaming && streamText) {
          const visible = visibleMessageText('being', streamText, true);
          if (visible && visible !== streamMessage.text) {
            streamMessage.text = visible;
            state.frameChanged();
          }
        }
      });
    }
    const part = beforeHandoff?.unassigned;
    if (part) {
      part.fragment ??= streamMessage;
      if (part.fragment === streamMessage) part.suffix = streamText;
    }
  }
  function addMessageNotice(text: string, target?: Message | null, scene = state.activeScene) {
    const ownerScene = target
      ? {
          sceneId: target.sceneId,
          sceneLabel: target.sceneLabel,
          legacySceneId: target.legacySceneId,
        }
      : scene;
    return addMessage('system', text, false, undefined, undefined, ownerScene, target?.id);
  }

  function ensureUserMessage(queuedMessage: Message | undefined, text: string) {
    if (!queuedMessage) return addMessage('user', text);
    // A history read may have completed while this send was being prepared.
    if (!state.items.includes(queuedMessage)) state.items.push(queuedMessage);
    changed();
    return queuedMessage;
  }
  function finalizePartialBubble(completed = false) {
    cancelTextFrame();
    const visibleText = visibleMessageText('being', streamText, !completed);
    if (streamMessage && visibleText) {
      if (!completed) streamMessage.feedbackDraftId = undefined;
      setMessageStreaming(streamMessage, false);
      updateMessage(streamMessage, visibleText);
    } else if (streamMessage) {
      removeMessage(streamMessage);
      streamMessage = null;
    } else if (completed && visibleText) {
      streamMessage = addMessage('being', visibleText);
      if (streamMessage) {
        if (feedbackDraftId) streamMessage.feedbackDraftId = feedbackDraftId;
        anchor(streamMessage);
      }
    }
    // Only the final reply of a locally requested /feed can open the editor.
    // History, partial text and proactive messages never initiate a capture.
    if (
      completed &&
      feedbackDraftId &&
      streamMessage?.feedbackDraftId === feedbackDraftId &&
      !streamMessage.proactive &&
      !streamMessage.interim &&
      !lifetime.aborted &&
      state.isMainChat &&
      streamMessage.sceneId === state.currentScene.sceneId
    ) {
      const draft = parseFeedbackDraft(streamMessage.text);
      if (draft)
        state.host?.actions.editFeedbackDraft?.(
          streamMessage.id,
          draft.description,
          draft.category,
          feedbackDraftId,
        );
    }
  }

  function currentReplyBubble(): Message | undefined {
    const message = streamMessage || progressBubbles.at(-1)?.message;
    if (message?.text && state.items.includes(message)) return message;
  }

  // History may settle the pending status before the first streamed token.
  // The writer still owns this request until its own reply boundary.
  let requestMessageId: string | undefined;
  let feedbackDraftId: string | undefined;
  function resetReply(requestId?: string, draftId?: string) {
    requestMessageId = requestId;
    feedbackDraftId = draftId;
    cancelTextFrame();
    streamMessage = null;
    streamText = '';
    streamReplyPrefix = '';
    progressBubbles = [];
  }

  function flushReplay() {
    const visibleText = visibleMessageText('being', streamText, true);
    // Replay consumes a whole buffer synchronously. Flush its final text before
    // polling takes a new writer epoch and invalidates the queued render frame.
    // Otherwise only the first token is visible until another network event.
    cancelTextFrame();
    if (visibleText) {
      if (streamMessage) updateMessage(streamMessage, visibleText);
      else streamMessage = addMessage('being', visibleText, true);
    }

    return !!visibleText;
  }
  return {
    addMessage,
    addMessageNotice,
    removeMessage,
    addBreathMarker,
    acceptContinuation,
    rejectContinuation,
    closePrecedingText,
    ensureUserMessage,
    setMessageStreaming,
    appendStreamText,
    splitStreamProgress,
    noteStreamEcho,
    cancelTextFrame,
    finalizePartialBubble,
    currentReplyBubble,
    resetReply,
    flushReplay,
    resetGrouping() {
      lastRole = null;
      lastSceneId = undefined;
      lastMessageTime = null;
    },
    get message() {
      return streamMessage;
    },
    get text() {
      return streamText;
    },
    acceptPersisted(data: RoutedEvent, streamId: string | null, source: 'sse' | 'replay') {
      reconciler().acceptPersisted(
        data.persisted,
        streamId,
        progressBubbles,
        streamMessage,
        streamText,
        source,
      );
    },
  };
}
