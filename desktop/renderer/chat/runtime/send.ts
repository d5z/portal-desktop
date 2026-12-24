import type { chatResponseFailure } from '../../../shared/chat/network';
import { hasBrowserAttachments } from '../../shared/services/attachment-transport';
import { deviceMessageHeader } from '../../../shared/devices';
import { permissionPlanHeader } from '../../../shared/security';
import type { PendingReply } from './stream-turn';
import type { StreamContext, StreamOptions } from './types';
import { imagePreviews } from '../attachments/services/image-previews';
import { chatContent, MAX_CHAT_REQUEST_BYTES } from '../../../shared/chat/content';
import type { AttachmentContext } from '../../../shared/chat/guide';
import { t } from '../../locales/chat-runtime';
import { t as commonText } from '../../shared/locales/common';
import { feedbackFormat } from '../services/composer-command-context';
import { parseComposerCommands } from '../models/composer-commands';
import type { Message, ChatState, ChatSendOptions, Attachment } from '../models/chat';
import type { createStreamActivity } from './stream-activity';
import type { createComposerDraft } from './composer-draft';
import type { createTranscript } from './transcript';
import type { createReplyWait } from './reply-wait';
import type { createHistorySync } from '../history/sync';

function sendFailureHint(failure: ReturnType<typeof chatResponseFailure>, status: number) {
  switch (failure) {
    case 'timeout':
      return t('sendTimeout');
    case 'network':
      return t('sendNetworkError');
    case 'credentials':
      return t('invalidCredentialsReconnectToBeing');
    case 'forbidden':
      return t('sendForbidden');
    case 'disconnected':
      return t('connectBeforeSending');
    case 'client':
      return t('chatUnavailable');
    case 'http':
      if (status >= 500) return t('sendServiceError', { status });
  }
}

type StreamSendOptions = ChatSendOptions & {
  guide?: string;
  attachmentContext?: AttachmentContext;
  queuedMessage?: Message;
  isManualRetry?: boolean;
  beforePost?: () => Promise<void>;
  received?: (status: number) => void;
  historyReceipt?: () => () => void;
  unconfirmed?: () => void;
  attachmentDelivery?(
    status: 'sending' | 'accepted' | 'failed' | 'unknown',
    rejection?: { status: number; reason: string },
  ): Promise<void>;
};

export function createMessageSender(
  { state, turn, lifetime, transport, changed }: StreamContext,
  options: Pick<
    StreamOptions,
    | 'prepareMessage'
    | 'transitionNotice'
    | 'finishRoutes'
    | 'onWorkUncertain'
    | 'historyOwner'
    | 'activeSbsStream'
  >,
  {
    activity,
    transcript,
    composer,
    history,
    wait,
    setStatus,
    publishStreamState,
    setStreamScene,
    consumeChatStream,
    queueDisconnectRecovery,
    retryTimedOutReply,
  }: {
    activity: ReturnType<typeof createStreamActivity>;
    transcript: ReturnType<typeof createTranscript>;
    composer: ReturnType<typeof createComposerDraft>;
    history: ReturnType<typeof createHistorySync>;
    wait: ReturnType<typeof createReplyWait>;
    setStatus(status: string): void;
    publishStreamState(): void;
    setStreamScene(scene: ChatState['currentScene']): void;
    consumeChatStream(res: Response): Promise<'done' | 'server_error' | 'handed_off'>;
    queueDisconnectRecovery(streamId: string, seq: number): void;
    retryTimedOutReply(): Promise<void>;
  },
) {
  const { apiUrl, fetch, homeChat, browserScenePayload, sendRequest } = transport;
  const deviceNoticeHeaders = (message?: Message | null): Record<string, string> =>
    state.desktop && !homeChat && message ? { [deviceMessageHeader]: message.id } : {};
  const {
    removeMessage,
    addMessage,
    addMessageNotice,
    currentReplyBubble,
    ensureUserMessage,
    cancelTextFrame,
    finalizePartialBubble,
    noteStreamEcho,
  } = transcript;
  const { prepareSend, clearComposer } = composer;
  const { syncHistoryCursor } = history;
  const { noteLocalEcho } = history.reconciler;
  const {
    clearActivityLog,
    anchorRunToMessage,
    removeThinkingIndicator,
    showThinkingIndicator,
    showActivity,
    hideActivity,
    resetLiveProgress,
  } = activity;
  const { stopCatchUpWatcher, startCatchUpWatcher, settleReplyBoundary } = wait;
  let preparingSend = false;
  let submission = 0;
  let admitted = 0;
  let fetchRetryMessage: Message | null = null;

  function showFetchRetryStatus(target?: Message | null) {
    setStatus('reconnecting');
    if (!fetchRetryMessage) {
      const message = addMessageNotice(t('connectingRetrying'), target);
      fetchRetryMessage = message;
    }
  }

  function clearFetchRetryStatus() {
    if (fetchRetryMessage) {
      removeMessage(fetchRetryMessage);
      fetchRetryMessage = null;
    }
  }

  function addSendFailureMessage(
    text: string,
    files: Attachment[],
    guide: string,
    target?: Message | null,
    rejection?: string,
    delivery?: StreamSendOptions,
  ) {
    const scene = { ...state.activeScene };
    const message = addMessageNotice(rejection || t('connectionFailed'), target, scene);
    const revision = transport.revision;
    let warned = false;
    if (!message) return;
    message.retry = () => {
      if (scene.sceneId && state.host?.actions.hasScene?.(scene.sceneId) === false) {
        message.retry = undefined;
        message.text = t('retrySceneRemoved');
        changed();
        return;
      }
      if (revision !== transport.revision || state.currentScene.sceneId !== scene.sceneId) {
        message.text = t('retryInOriginalConversation');
        changed();
        return;
      }
      if (state.desktop && delivery && !warned) {
        warned = true;
        message.text = t('duplicateSendRisk');
        message.retryLabel = t('confirmResend');
        changed();
        return;
      }
      if (!message.retry || lifetime.aborted || turn.streaming || turn.pendingReply) return;
      message.retry = undefined;
      removeMessage(message);
      return send(text, files, {
        beforePost: delivery?.beforePost,
        received: delivery?.received,
        historyReceipt: delivery?.historyReceipt,
        unconfirmed: delivery?.unconfirmed,
        isManualRetry: true,
        feedbackDraftId: target?.feedbackDraftId,
        guide,
        queuedMessage: target ?? undefined,
      });
    };
    message.notice = rejection && !delivery ? 'rejected' : 'network';
    message.retryLabel = commonText('retry');
    changed();
  }

  function addTimeoutRetryMessage() {
    const message = addMessageNotice(t('stillWaitingForProgressThisTask'), currentReplyBubble());
    if (!message) return;
    message.notice = 'timeout';
    message.retryLabel = t('checkNow');
    const revision = transport.revision;
    message.retry = async () => {
      removeMessage(message);
      if (revision === transport.revision) await retryTimedOutReply();
    };
    changed();
    return message;
  }

  function finalizeSendCleanup() {
    cancelTextFrame();
    turn.reader = null;
    if (turn.streamId) turn.lastStreamId = turn.streamId;
    turn.streamId = null;
    turn.streaming = false;
    publishStreamState();
  }

  function releasePost() {
    removeThinkingIndicator();
    hideActivity();
    finalizeSendCleanup();
  }

  function showInlineFiles(message: Message | null | undefined, files: Attachment[], text: string) {
    if (state.desktop || !message || !files.length || message.attachmentViews?.length) return;
    message.attachmentOnly = !text;
    message.attachmentUploads = files.map((file) => ({
      name: file.name,
      size: file.size,
      mime: file.type,
      blob: file.blob,
      progress: { phase: 'sending', loaded: 0, total: file.size },
    }));
  }
  function markInlineFiles(message: Message | null | undefined, accepted: boolean) {
    if (
      state.desktop ||
      message?.attachmentRef ||
      !message?.attachmentUploads ||
      message.attachmentViews?.length
    )
      return;
    for (const file of message.attachmentUploads)
      file.progress = {
        phase: accepted ? 'complete' : 'failed',
        loaded: accepted ? file.size : 0,
        total: file.size,
      };
    changed();
  }
  function attachWebImages(
    message: Message | null | undefined,
    files: Attachment[],
    caption: string,
    ref?: string,
  ) {
    if (!message || !ref) return;
    const images = imagePreviews(files);
    message.attachmentRef = ref;
    message.attachmentOnly = !caption;
    message.attachmentUploads = images.map(({ name, blob }) => ({
      name,
      blob,
      direct: true,
      mime: blob.type,
      size: blob.size,
    }));
    const cache = (options.historyOwner() ?? history).historySearchCache();
    return () => {
      void cache
        .savePreviews(message.sceneId ?? '', ref, { images })
        .catch(() => false)
        .then((stored) => {
          if (lifetime.aborted) return;
          if (stored) {
            for (const upload of message.attachmentUploads ?? []) delete upload.blob;
          } else {
            message.queueNotice = t('unableToCacheImages');
            changed();
          }
        });
    };
  }

  async function checkpoint(write: () => Promise<void>, message?: Message | null) {
    const revision = transport.revision;
    const scene = state.currentScene.sceneId;
    try {
      await write();
    } catch {
      if (!lifetime.aborted) addMessageNotice(t('draftNotSent'), message);
      return false;
    }
    return (
      !lifetime.aborted && revision === transport.revision && scene === state.currentScene.sceneId
    );
  }

  function received(response: Response, options: StreamSendOptions) {
    // A successful stream header alone does not prove the conversation contains this turn.
    if (!response.ok || response.status === 202) options.received?.(response.status);
    if (response.status >= 500 || response.status === 408) options.unconfirmed?.();
    options.onAdmission?.(response.ok);
    if (response.status === 202) return 'accepted';
    if (response.ok) return 'streaming';
    return response.status >= 500 || response.status === 408 ? 'unknown' : 'failed';
  }

  async function recordAttachmentResponse(
    response: Response,
    outcome: ReturnType<typeof received>,
    deliver: NonNullable<StreamSendOptions['attachmentDelivery']>,
  ) {
    if (response.ok) return deliver('accepted');
    const failure = transport.responseFailure(response);
    if (outcome === 'unknown' || failure === 'cancelled') {
      response.body?.cancel().catch(() => {});
      return deliver('unknown');
    }
    // Keep arbitrary response bodies and credentials out of the durable outbox.
    const body = await response.json().catch(() => null);
    const code = body?.error?.code ?? body?.code;
    const hint = sendFailureHint(failure, response.status);
    const reason = [
      t('attachmentDeclined', { status: response.status }),
      hint,
      typeof code === 'string' && /^[a-z][a-z0-9_-]{1,63}$/i.test(code) && code,
    ]
      .filter(Boolean)
      .join(' ');
    return deliver('failed', { status: response.status, reason });
  }

  async function spliceSend(
    spliceMsg: string,
    files: Attachment[],
    sendOptions: StreamSendOptions,
    guide: string,
    body: string,
    webImageRef?: string,
    computerRequest = false,
  ) {
    const replyBaseline = new Set(state.items);
    const submittedAt = Date.now();
    const request = ++submission;
    const previousRun = turn.pendingReply && turn.run;
    turn.unresolvedReply = null;
    options.prepareMessage(spliceMsg);
    turn.releasedReply = null;
    const localMessage = ensureUserMessage(
      sendOptions.queuedMessage,
      spliceMsg || `[${files.length} file(s)]`,
    );
    if (localMessage && sendOptions.feedbackDraftId)
      localMessage.feedbackDraftId = sendOptions.feedbackDraftId;
    if (!webImageRef) showInlineFiles(localMessage, files, spliceMsg);
    const saveWebImages = attachWebImages(localMessage, files, spliceMsg, webImageRef);
    noteLocalEcho('user', spliceMsg, state.currentScene, localMessage);
    if (!sendOptions.uiAction && !sendOptions.queuedMessage && !sendOptions.preserveComposer)
      clearComposer();
    const controller = new AbortController();
    const segment: PendingReply = {
      baseline: replyBaseline,
      submittedAt,
      requestMessageId: localMessage?.id,
      phase: 'processing',
      diagnostics: {},
      interrupted: true,
    };
    let reserved = false;
    let res;
    try {
      if (sendOptions.beforePost && !(await checkpoint(sendOptions.beforePost, localMessage)))
        return;
      if (lifetime.aborted) return;
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      if (state.desktop) {
        wait.reserveFollowUp(segment);
        reserved = true;
      }
      res = await fetch(apiUrl('/api/chat/stream'), {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...deviceNoticeHeaders(localMessage),
          ...(state.desktop && !homeChat && sendOptions.permissionPlan
            ? { [permissionPlanHeader]: sendOptions.permissionPlan }
            : {}),
        },
        body,
      });
    } catch (e) {
      if (reserved) wait.discardFollowUp(segment, false);
      sendOptions.unconfirmed?.();
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('unknown');
      markInlineFiles(localMessage, false);
      if (!sendOptions.attachmentDelivery && !lifetime.aborted)
        addMessageNotice(
          e instanceof Error && e.name === 'TimeoutError'
            ? '⚠ ' + t('sendTimeout')
            : t('deliveryUnconfirmedCheckHistory'),
          localMessage,
        );
      return;
    }
    const failure = transport.responseFailure(res);
    if (res.ok) saveWebImages?.();
    const outcome = received(res, sendOptions);
    markInlineFiles(localMessage, res.ok);
    if (sendOptions.attachmentDelivery && (!state.desktop || outcome !== 'streaming'))
      await recordAttachmentResponse(res, outcome, sendOptions.attachmentDelivery);
    segment.diagnostics.httpStatus = res.status;
    if (res.status === 202 && !segment.diagnostics.lastEvent && !segment.diagnostics.boundary)
      segment.phase = 'queued';
    if (reserved && res.status !== 202 && (!res.ok || !res.body || turn.pendingReply !== segment))
      wait.discardFollowUp(segment, outcome === 'failed');
    if (reserved && res.status === 202) {
      res.body?.cancel().catch(() => {});
      publishStreamState();
      wait.acceptFollowUp(segment);
      return;
    }
    if (res.status === 202 || (res.ok && res.body)) {
      // Follow-ups may be admitted out of order. Only a newer accepted send
      // replaces the reader or the reply being tracked for this scene.
      if (lifetime.aborted || turn.stopped || request < admitted) {
        res.body?.cancel().catch(() => {});
        return;
      }
      admitted = request;
      // A fresh SSE response replaces the previous reader. A 202 continues it.
      if (res.status !== 202) {
        if (turn.pendingReply) {
          finalizePartialBubble();
          noteStreamEcho();
          wait.interruptPendingReply();
          turn.reader?.abort();
        }
        turn.reader = controller;
        turn.recovery = null;
      }
      // A reply can finish while its transport remains open. Accepted follow-ups
      // need their own visible wait, without inheriting the completed tool log.
      if (turn.run?.end) clearActivityLog();
      turn.settled = false;
      turn.pendingReply = {
        baseline:
          res.status === 202 && !previousRun?.replyConfirmed ? replyBaseline : new Set(state.items),
        submittedAt,
        requestMessageId: localMessage?.id,
        phase: res.status === 202 ? 'queued' : 'processing',
        diagnostics: { httpStatus: res.status },
        interrupted: true,
      };
      if (localMessage) anchorRunToMessage(localMessage);
    }
    if (res.status === 202) {
      // Heart accepted this input for splice/yield. The Being decides whether
      // to resume, switch scene or delegate; 202 is not task completion.
      res.body?.cancel().catch(() => {});
      publishStreamState();
      startCatchUpWatcher();
      return;
    }
    if (res.ok && res.body) {
      transcript.resetReply(localMessage?.id, sendOptions.feedbackDraftId);
      turn.streamId = turn.lastStreamId = null;
      turn.streaming = false;
      setStatus('thinking');
      clearActivityLog();
      showActivity();
      showThinkingIndicator();
      turn.streaming = true;
      publishStreamState();
      await driveChatStream(
        res,
        spliceMsg,
        files,
        guide,
        !!sendOptions.attachmentDelivery || computerRequest,
        sendOptions,
        localMessage,
      );
      return;
    }
    res.body?.cancel().catch(() => {});
    if (!sendOptions.attachmentDelivery && !lifetime.aborted && failure !== 'cancelled') {
      const failureHint = sendFailureHint(failure, res.status);
      addMessageNotice(
        computerRequest && res.status >= 500
          ? t('deliveryUnconfirmedCheckHistory')
          : failureHint
            ? '⚠ ' + failureHint
            : t('serviceUnavailableWarning'),
        localMessage,
      );
    }
  }

  async function send(
    text: string,
    filesOverride: Attachment[] | null = null,
    sendOptions: StreamSendOptions = {},
  ) {
    if (lifetime.aborted || preparingSend) return;
    if (!Array.isArray(filesOverride) && composer.reading) {
      preparingSend = true;
      try {
        if (!(await prepareSend(filesOverride))) return;
      } finally {
        preparingSend = false;
      }
      if (lifetime.aborted) return;
    }
    if (((state.desktop && !homeChat) || hasBrowserAttachments()) && !state.currentScene.sceneId) {
      addMessage('system', t('chatUnavailable'));
      return;
    }
    const hint = sendOptions.guide ?? composer.requestGuide(text, sendOptions);
    if (hint === null) return;
    const guide = [hint, sendOptions.attachmentContext?.guide].filter(Boolean).join('\n');
    const msg = (text || '').trim();
    const { commands } = parseComposerCommands(msg);
    const computerRequest = commands.includes('computer-use');
    const filesToSend = filesOverride ?? composer.snapshot();
    if (!msg && !filesToSend.length && !sendOptions.attachmentContext) return;
    const interruptedStreamId = options.activeSbsStream();
    const sendingScene = { ...state.currentScene };
    // Keep the response schema out of the local bubble, outbox and queued edits.
    const content = chatContent(
      sendOptions.feedbackDraftId ? msg + '\n\n' + feedbackFormat : msg,
      filesToSend,
      homeChat,
    );
    const webImageRef =
      !state.desktop && !sendOptions.attachmentContext && 'content' in content
        ? (sendOptions.queuedMessage?.attachmentRef ?? 'img_' + crypto.randomUUID())
        : undefined;
    // A local encoding failure cannot have reached Heart. Keep it retryable and
    // leave an unqueued draft intact, including during an interrupt.
    let body: string;
    try {
      body = JSON.stringify({
        ...content,
        ...browserScenePayload(sendingScene, guide, sendOptions.attachmentContext, webImageRef),
        ...(turn.sessionId && { session_id: turn.sessionId }),
      });
    } catch {
      if (sendOptions.attachmentDelivery) throw new Error(t('chatEncodingFailed'));
      addMessage('system', t('chatEncodingFailed'));
      return;
    }
    if (
      filesToSend.length &&
      body.length * 3 > MAX_CHAT_REQUEST_BYTES &&
      new Blob([body]).size > MAX_CHAT_REQUEST_BYTES
    ) {
      const detail = t('chatRequestTooLarge', { value: MAX_CHAT_REQUEST_BYTES / 1024 / 1024 });
      if (sendOptions.attachmentDelivery) throw new Error(detail);
      addMessage('system', detail);
      return;
    }
    // A queued message can be promoted while the previous reply awaits history.
    if (turn.streaming || turn.pendingReply) {
      await spliceSend(msg, filesToSend, sendOptions, guide, body, webImageRef, computerRequest);
      return;
    }
    // A new turn supersedes the previous terminal activity marker. Keep the
    // completed run in the transcript, but stop exposing its error/timeout/
    // stopped state as the live scene status while the new request starts.
    if (turn.run?.end) {
      turn.run = null;
      clearActivityLog();
      changed();
    }
    const replyBaseline = new Set(state.items);
    const submittedAt = Date.now();
    turn.stopped = false;
    const { isManualRetry = false } = sendOptions;
    const fromQueue = Array.isArray(filesOverride) && !isManualRetry;
    const request = ++submission;
    admitted = request;
    if (!isManualRetry) options.prepareMessage(msg);
    turn.context = options.transitionNotice(sendingScene, sendOptions);
    turn.streamId = turn.lastStreamId = null;
    turn.delivery = undefined;
    turn.lastServerError = undefined;
    turn.settled = false;
    resetLiveProgress();
    turn.releasedReply = null;
    turn.autonomous = false;
    turn.autonomousOrigin = undefined;
    turn.proactiveReplay = false;
    turn.replayTransportOnly = false;
    setStreamScene(state.currentScene);

    const localMessage = isManualRetry
      ? sendOptions.queuedMessage
      : ensureUserMessage(sendOptions.queuedMessage, msg || `[${filesToSend.length} file(s)]`);
    if (!webImageRef) showInlineFiles(localMessage, filesToSend, msg);
    const saveWebImages = attachWebImages(localMessage, filesToSend, msg, webImageRef);
    if (localMessage && sendOptions.feedbackDraftId)
      localMessage.feedbackDraftId = sendOptions.feedbackDraftId;
    transcript.resetReply(localMessage?.id, localMessage?.feedbackDraftId);
    turn.pendingReply = {
      baseline: replyBaseline,
      submittedAt,
      requestMessageId: localMessage?.id,
      phase: 'processing',
      directReply:
        sendOptions.received || (state.desktop && sendOptions.attachmentDelivery)
          ? null
          : undefined,
      diagnostics: {},
    };
    if (!isManualRetry) {
      noteLocalEcho('user', msg, sendingScene, localMessage);
      if (!fromQueue && !sendOptions.preserveComposer) clearComposer();
    }
    state.sendingMessageId = localMessage?.id;
    setStatus('thinking');
    clearActivityLog();
    showActivity();
    showThinkingIndicator();
    turn.streaming = true;
    publishStreamState();

    let res;
    turn.reader = new AbortController();
    const sendController = turn.reader;
    // A lost POST receipt is ambiguous. Release input immediately and check history
    // without sending the question again or taking ownership of another turn.
    const reconcileTimeout = () => {
      const reply = turn.pendingReply;
      turn.pendingReply = null;
      stopCatchUpWatcher();
      const notice = addMessageNotice('⚠ ' + t('sendTimeout'), localMessage);
      setStatus('error');
      releasePost();
      if (!reply || !notice || !turn.run?.end || turn.run.outcome !== 'error') return;
      const unresolved = {
        reply,
        run: turn.run,
        sendTimeoutNoticeId: notice.id,
        historyConfirmed: sendOptions.historyReceipt?.(),
      };
      turn.unresolvedReply = unresolved;
      void history.refreshHistory().then(() => {
        if (!lifetime.aborted && turn.unresolvedReply === unresolved) wait.settleHistoryReply();
      });
    };
    // Losing the response does not mean the server rolled back a work command.
    const workRequest =
      !homeChat &&
      !sendOptions.attachmentDelivery &&
      (sendOptions.workDispatch || commands.includes('work') || msg.includes('beings://work/'));
    const reconcileUnconfirmed = () => {
      turn.pendingReply = null;
      stopCatchUpWatcher();
      if (workRequest) options.onWorkUncertain?.(sendingScene.sceneId);
      addMessageNotice(
        t(workRequest ? 'submissionUnconfirmed' : 'deliveryUnconfirmedCheckHistory'),
        localMessage,
      );
      releasePost();
    };
    try {
      if (sendOptions.beforePost && !(await checkpoint(sendOptions.beforePost, localMessage))) {
        if (!lifetime.aborted && turn.reader === sendController) {
          turn.pendingReply = null;
          removeThinkingIndicator();
          hideActivity();
          setStatus('error');
          finalizeSendCleanup();
        }
        return;
      }
      if (lifetime.aborted) return;
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      res = await sendRequest(
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...deviceNoticeHeaders(localMessage),
            ...(state.desktop && sendingScene.sceneId
              ? {
                  'X-Portal-Scene-Id': sendingScene.sceneId,
                  ...(sendOptions.permissionPlan
                    ? { [permissionPlanHeader]: sendOptions.permissionPlan }
                    : {}),
                }
              : {}),
          },
          body,
          signal: sendController.signal,
        },
        !sendOptions.attachmentDelivery && !homeChat && !workRequest && !computerRequest,
        () => {
          removeThinkingIndicator();
          showFetchRetryStatus(localMessage);
        },
      );
    } catch (e) {
      markInlineFiles(localMessage, false);
      // An interrupt may have replaced this POST before it received headers.
      if (turn.reader !== sendController) return;
      if (sendOptions.attachmentDelivery) {
        await sendOptions.attachmentDelivery('unknown');
        if (turn.reader !== sendController) return;
      }
      if (state.desktop && !lifetime.aborted) sendOptions.unconfirmed?.();
      if (request < admitted) {
        clearFetchRetryStatus();
        return releasePost();
      }
      if (
        !sendOptions.attachmentDelivery &&
        (workRequest || computerRequest) &&
        !(e instanceof Error && e.name === 'AbortError') &&
        !lifetime.aborted
      )
        return reconcileUnconfirmed();
      if (homeChat && !(e instanceof Error && e.name === 'AbortError') && !lifetime.aborted) {
        if (turn.pendingReply) turn.pendingReply.phase = 'reply';
        releasePost();
        startCatchUpWatcher();
        return;
      }
      if (sendOptions.attachmentDelivery) {
        turn.pendingReply = null;
        return releasePost();
      }
      if (e instanceof Error && e.name === 'TimeoutError') {
        clearFetchRetryStatus();
        return reconcileTimeout();
      }
      if (state.desktop && !homeChat && sendOptions.unconfirmed) {
        addSendFailureMessage(
          msg,
          filesToSend,
          guide,
          localMessage,
          t('deliveryUnconfirmed'),
          sendOptions,
        );
        setStatus('error');
        turn.pendingReply = null;
        return releasePost();
      }
      handleStreamError(e, msg, filesToSend, guide, localMessage);
      finalizeSendCleanup();
      return;
    } finally {
      if (localMessage && state.sendingMessageId === localMessage.id) {
        state.sendingMessageId = undefined;
        changed();
      }
    }

    if (turn.reader !== sendController) {
      res.body?.cancel().catch(() => {});
      return;
    }
    const failure = transport.responseFailure(res);
    if (res.ok) saveWebImages?.();
    const outcome = received(res, sendOptions);
    markInlineFiles(localMessage, res.ok);
    if (sendOptions.attachmentDelivery && (!state.desktop || outcome !== 'streaming'))
      await recordAttachmentResponse(res, outcome, sendOptions.attachmentDelivery);
    // Both recording delivery and reading an error body can outlive this POST.
    const error =
      !res.ok &&
      !sendOptions.attachmentDelivery &&
      request === admitted &&
      !(homeChat && res.status >= 500)
        ? await res.text().catch(() => '')
        : '';
    if (turn.reader !== sendController) {
      res.body?.cancel().catch(() => {});
      return;
    }
    clearFetchRetryStatus();
    // A newer 202 can still need this POST's SSE reader, but owns the wait.
    if (request < admitted && (res.status === 202 || !res.ok || !res.body)) {
      res.body?.cancel().catch(() => {});
      return releasePost();
    }
    if (failure === 'cancelled') {
      turn.pendingReply = null;
      return releasePost();
    }
    if (!sendOptions.attachmentDelivery && (workRequest || computerRequest) && res.status >= 500)
      return reconcileUnconfirmed();
    setStatus('thinking');

    if (res.status === 202 || (homeChat && (res.status === 204 || res.status >= 500))) {
      if (res.status === 204) {
        sendOptions.unconfirmed?.();
        addMessageNotice(t('deliveryUnconfirmed'), localMessage);
      }
      // Accepted is not completed: release the POST reader, retain this scene's run.
      res.body?.cancel().catch(() => {});
      turn.pendingReply = {
        baseline: replyBaseline,
        submittedAt,
        requestMessageId: localMessage?.id,
        interruptedStreamId,
        phase: res.status === 202 ? 'queued' : 'reply',
        diagnostics: { httpStatus: res.status },
      };
      releasePost();
      startCatchUpWatcher();
      return;
    }

    if (failure === 'timeout' && !sendOptions.attachmentDelivery && !workRequest)
      return reconcileTimeout();
    if (state.desktop && !homeChat && !sendOptions.attachmentDelivery && outcome === 'unknown') {
      res.body?.cancel().catch(() => {});
      turn.pendingReply = null;
      stopCatchUpWatcher();
      removeThinkingIndicator();
      hideActivity();
      addSendFailureMessage(
        msg,
        filesToSend,
        guide,
        localMessage,
        t('deliveryUnconfirmed'),
        sendOptions,
      );
      setStatus('error');
      finalizeSendCleanup();
      return;
    }
    if (!res.ok) {
      turn.pendingReply = null;
      stopCatchUpWatcher();
      if (!sendOptions.attachmentDelivery) {
        const reason =
          sendFailureHint(failure, res.status) || error.trim() || t('serviceUnavailable');
        if (state.desktop && !workRequest && res.status < 500)
          addSendFailureMessage(msg, filesToSend, guide, localMessage, reason);
        else addMessageNotice('⚠ ' + reason, localMessage);
      }
      setStatus('error');
      return releasePost();
    }

    if (request === admitted && turn.pendingReply) {
      turn.pendingReply.diagnostics.httpStatus = res.status;
      if (state.desktop && !homeChat)
        turn.pendingReply.permissionPlan = res.headers.get(permissionPlanHeader) ?? undefined;
    }
    await driveChatStream(
      res,
      msg,
      filesToSend,
      guide,
      !!sendOptions.attachmentDelivery || computerRequest,
      sendOptions,
      localMessage,
    );
  }

  async function driveChatStream(
    res: Response,
    msg: string,
    filesToSend: Attachment[],
    guide: string,
    recoverFromHistory: boolean,
    { attachmentDelivery, received: receipt, unconfirmed }: StreamSendOptions,
    requestBubble?: Message | null,
  ) {
    let handedOff = false;
    let confirmed = false;
    let notice: Message | null = null;
    let timeoutNotice: Message | undefined;
    function confirm() {
      if (confirmed || lifetime.aborted) return;
      confirmed = true;
      if (turn.delivery?.confirm === confirm) turn.delivery = undefined;
      receipt?.(res.status);
      if (notice) removeMessage(notice);
      if (timeoutNotice) removeMessage(timeoutNotice);
    }
    if ((receipt || (state.desktop && attachmentDelivery)) && turn.pendingReply) {
      turn.pendingReply.directReply = null;
      turn.delivery = { reply: turn.pendingReply, attachment: !!attachmentDelivery, confirm };
    }
    function offerReview() {
      if (confirmed || lifetime.aborted || attachmentDelivery || notice) return;
      unconfirmed?.();
      notice = addMessageNotice(t('deliveryUnconfirmed'), requestBubble);
    }
    function markUnconfirmed() {
      if (wait.settleReply()) return;
      wait.releaseReply();
      removeThinkingIndicator();
      hideActivity();
      finalizePartialBubble();
      offerReview();
    }
    try {
      const result = await consumeChatStream(res);
      if (
        result === 'server_error' &&
        !attachmentDelivery &&
        turn.delivery?.confirm === confirm &&
        !turn.delivery.yielded
      )
        confirm();
      if (result === 'done' && turn.pendingReply) {
        const pending = turn.pendingReply;
        const bare = !pending.diagnostics.lastEvent && !pending.diagnostics.boundary;
        // Empty responses and heartbeats alone cannot keep the composer busy.
        // Only wait for a history marker when this question actually reached history.
        if (state.desktop && !confirmed && bare && receipt && !attachmentDelivery) {
          await history.refreshHistory();
          if (lifetime.aborted || turn.pendingReply !== pending) return;
        }
        if (
          state.desktop &&
          !confirmed &&
          (pending.directReply?.replyStreamConflict ||
            (bare && (!receipt || attachmentDelivery || !wait.hasRequestEcho(pending))))
        ) {
          markUnconfirmed();
        } else {
          // Reasoning/tool events are not a final reply. Every unresolved EOF
          // needs a bounded wait, retaining any newer splice request's baseline.
          removeThinkingIndicator();
          settleReplyBoundary('sse-eof');
        }
      }
      handedOff = result === 'handed_off';
    } catch (e) {
      if (state.desktop && e instanceof TypeError && !turn.recoveryId) {
        markUnconfirmed();
      } else if (state.desktop && attachmentDelivery && !confirmed) {
        markUnconfirmed();
        addMessageNotice(t('replyInterruptedRefreshHistoryToSee'), currentReplyBubble());
      } else
        timeoutNotice = handleStreamError(
          e,
          msg,
          filesToSend,
          guide,
          requestBubble,
          recoverFromHistory,
        );
    } finally {
      // Progress may arrive without a stream ID. A pending history check or a
      // cancelled local wait must not hide an unresolved durable send.
      if (state.desktop && (unconfirmed || turn.recoveryId)) offerReview();
      if (
        turn.delivery?.confirm === confirm &&
        (attachmentDelivery ||
          (!turn.delivery.reply.streamId && turn.delivery.reply !== turn.pendingReply))
      )
        turn.delivery = undefined;
      if (!handedOff) {
        options.finishRoutes?.();
        finalizeSendCleanup();
      }
    }
    // Keep the original bytes on an unconfirmed EOF or a lost connection.
    if (state.desktop) await attachmentDelivery?.(confirmed ? 'accepted' : 'unknown');
  }

  function handleStreamError(
    e: unknown,
    msg: string,
    filesToSend: Attachment[],
    guide: string,
    requestBubble?: Message | null,
    recoverFromHistory = false,
  ) {
    clearFetchRetryStatus();
    removeThinkingIndicator();
    // Keep the same pending question and partial writer through replay. Only
    // the recovered reply or history can decide whether the answer is final.
    if (!turn.stopped && e instanceof TypeError && turn.recoveryId) {
      if (turn.delivery) {
        finalizePartialBubble();
        if (wait.settleReply()) return;
      }
      queueDisconnectRecovery(turn.recoveryId, turn.seq);
      hideActivity();
      return;
    }
    if (recoverFromHistory && !turn.stopped) {
      if (transcript.message && transcript.message.persistedFrom !== 'final')
        transcript.message.interim = true;
      finalizePartialBubble();
      addMessageNotice(t('replyInterruptedRefreshHistoryToSee'), currentReplyBubble());
      settleReplyBoundary('history-recovery');
      return;
    }
    const timedOut = e instanceof Error && e.name === 'TimeoutError';
    if (!timedOut) turn.pendingReply = null;
    stopCatchUpWatcher();
    if (timedOut) {
      finalizePartialBubble();
      turn.streaming = false;
      if (wait.settleReply()) return;
      wait.timeoutReply();
      setStatus('error');
      hideActivity();
      return addTimeoutRetryMessage();
    }
    if (e instanceof Error && e.name === 'AbortError') {
      finalizePartialBubble();
      if (turn.stopped) {
        // Advance the history cursor without duplicating the interrupted reply.
        noteStreamEcho();
        void syncHistoryCursor();
        setStatus('connected');
      }
      hideActivity();
    } else if (e instanceof TypeError) {
      addSendFailureMessage(msg, filesToSend, guide, requestBubble);
      setStatus('error');
      hideActivity();
    } else {
      finalizePartialBubble();
      addMessageNotice(
        '⚠ ' + (e instanceof Error ? e.message : t('replyFailed')),
        currentReplyBubble() || requestBubble,
      );
      setStatus('error');
      hideActivity();
    }
    turn.streaming = false;
  }

  return {
    send,
    get preparing() {
      return preparingSend;
    },
  };
}
