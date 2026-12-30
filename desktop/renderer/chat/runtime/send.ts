import type { chatResponseFailure } from '../../../shared/chat/network';
import { hasBrowserAttachments } from '../../shared/services/attachment-transport';
import type { StreamContext, StreamOptions } from './types';
import { imagePreviews } from '../attachments/services/image-previews';
import { chatContent, MAX_CHAT_REQUEST_BYTES } from '../../../shared/chat/content';
import type { AttachmentContext } from '../../../shared/chat/guide';
import { httpLimit } from '../models/model-limit';
import { replyFailure } from '../models/document-failure';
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
  attachmentDelivery?(
    status: 'sending' | 'accepted' | 'failed' | 'unknown',
    rejection?: { status: number; reason: string },
  ): Promise<void>;
};

export function createMessageSender(
  { state, turn, lifetime, transport, changed }: StreamContext,
  options: Pick<
    StreamOptions,
    'prepareMessage' | 'transitionNotice' | 'finishRoutes' | 'onWorkUncertain' | 'historyOwner'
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
  const { prepareSend, clearComposer, recovery } = composer;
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
  ) {
    const scene = { ...state.activeScene };
    const message = addMessageNotice(rejection || t('connectionFailed'), target, scene);
    if (!message) return;
    message.retry = () => {
      if (state.currentScene.sceneId !== scene.sceneId) {
        message.text = t('retryInOriginalConversation');
        changed();
        return;
      }
      removeMessage(message);
      return send(text, files, {
        isManualRetry: true,
        feedbackDraftId: target?.feedbackDraftId,
        guide,
        queuedMessage: target ?? undefined,
      });
    };
    message.notice = rejection ? 'rejected' : 'network';
    message.retryLabel = commonText('retry');
    changed();
    return message;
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

  async function recordAttachmentResponse(
    response: Response,
    failure: ReturnType<typeof chatResponseFailure>,
    deliver: NonNullable<StreamSendOptions['attachmentDelivery']>,
  ) {
    if (response.ok) return deliver('accepted');
    if (response.status >= 500 || response.status === 408 || failure === 'cancelled') {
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
    originalText: string,
    files: Attachment[],
    sendOptions: StreamSendOptions,
    guide: string,
    body: string,
    webImageRef?: string,
    computerRequest = false,
  ) {
    const spliceMsg = originalText.trim();
    const replyBaseline = new Set(state.items);
    const submittedAt = Date.now();
    const request = ++submission;
    const previousRun = turn.pendingReply && turn.run;
    turn.unresolvedReply = null;
    options.prepareMessage(spliceMsg);
    const localMessage = ensureUserMessage(
      sendOptions.queuedMessage,
      spliceMsg || `[${files.length} file(s)]`,
    );
    if (localMessage && sendOptions.feedbackDraftId)
      localMessage.feedbackDraftId = sendOptions.feedbackDraftId;
    if (!webImageRef) showInlineFiles(localMessage, files, spliceMsg);
    const saveWebImages = attachWebImages(localMessage, files, spliceMsg, webImageRef);
    noteLocalEcho('user', spliceMsg, state.currentScene, localMessage);
    const checkpoint =
      !sendOptions.uiAction && !sendOptions.preserveComposer && !files.length
        ? recovery.begin(originalText, history.historyCursor(), localMessage)
        : undefined;
    if (!sendOptions.uiAction && !sendOptions.queuedMessage && !sendOptions.preserveComposer)
      clearComposer();
    const controller = new AbortController();
    let res;
    try {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      res = await fetch(apiUrl('/api/chat/stream'), {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body,
      });
    } catch (e) {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('unknown');
      markInlineFiles(localMessage, false);
      if (!sendOptions.attachmentDelivery && !lifetime.aborted) {
        const timedOut = e instanceof Error && e.name === 'TimeoutError';
        if (request >= admitted) recovery.restore(checkpoint);
        addMessageNotice(
          timedOut ? '⚠ ' + t('sendTimeout') : t('deliveryUnconfirmedCheckHistory'),
          localMessage,
        );
      }
      return;
    }
    const failure = transport.responseFailure(res);
    if (res.ok && res.status !== 204 && !lifetime.aborted) recovery.confirm(checkpoint);
    if (res.ok) saveWebImages?.();
    sendOptions.onAdmission?.(res.ok);
    markInlineFiles(localMessage, res.ok);
    if (sendOptions.attachmentDelivery)
      await recordAttachmentResponse(res, failure, sendOptions.attachmentDelivery);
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
        localMessage,
      );
      return;
    }
    res.body?.cancel().catch(() => {});
    if (!sendOptions.attachmentDelivery && !lifetime.aborted && failure !== 'cancelled') {
      if (
        (failure === 'timeout' || res.status === 507 || res.status === 503) &&
        !sendOptions.preserveComposer &&
        request >= admitted
      )
        recovery.restore(checkpoint);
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
    if (
      ((state.desktop && !homeChat) || hasBrowserAttachments('write')) &&
      !state.currentScene.sceneId
    ) {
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
      await spliceSend(text, filesToSend, sendOptions, guide, body, webImageRef, computerRequest);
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
    turn.lastServerError = undefined;
    turn.settled = false;
    resetLiveProgress();
    turn.unresolvedReply = null;
    turn.autonomous = false;
    turn.autonomousOrigin = undefined;
    turn.proactiveReplay = false;
    turn.replayTransportOnly = false;
    setStreamScene(state.currentScene);

    const track =
      !isManualRetry &&
      !sendOptions.preserveComposer &&
      !sendOptions.uiAction &&
      !sendOptions.attachmentDelivery &&
      !filesToSend.length &&
      !sendOptions.workDispatch;
    const localMessage = isManualRetry
      ? sendOptions.queuedMessage
      : ensureUserMessage(
          sendOptions.queuedMessage ?? (track ? recovery.retry(text) : undefined),
          msg || `[${filesToSend.length} file(s)]`,
        );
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
      diagnostics: {},
    };
    const checkpoint = track
      ? recovery.begin(text, history.historyCursor(), localMessage)
      : undefined;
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
    const reconcileTimeout = (hint = t('sendTimeout')) => {
      const reply = turn.pendingReply;
      turn.pendingReply = null;
      stopCatchUpWatcher();
      recovery.restore(checkpoint);
      const notice = addMessageNotice('⚠ ' + hint, localMessage);
      setStatus('error');
      releasePost();
      if (!reply || !notice || !turn.run?.end || turn.run.outcome !== 'error') return;
      const unresolved = { reply, run: turn.run, sendTimeoutNoticeId: notice.id };
      turn.unresolvedReply = unresolved;
      void history.refreshHistory().then(() => {
        if (!lifetime.aborted && turn.unresolvedReply === unresolved) wait.settleHistoryReply();
      });
    };
    // Losing the response does not mean the server rolled back a work command.
    const workRequest =
      !homeChat &&
      !sendOptions.attachmentDelivery &&
      (sendOptions.workDispatch ||
        sendOptions.workChoice ||
        commands.includes('work') ||
        msg.includes('beings://work/'));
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
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      res = await sendRequest(
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(state.desktop && sendingScene.sceneId
              ? { 'X-Portal-Scene-Id': sendingScene.sceneId }
              : {}),
          },
          body,
          signal: sendController.signal,
        },
        // Web POSTs have no idempotency guarantee, including on 5xx.
        state.desktop &&
          !sendOptions.attachmentDelivery &&
          !homeChat &&
          !workRequest &&
          !computerRequest,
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
      if (
        (!homeChat || !state.desktop) &&
        !sendOptions.attachmentDelivery &&
        !lifetime.aborted &&
        e instanceof Error &&
        e.name === 'TimeoutError'
      ) {
        clearFetchRetryStatus();
        return reconcileTimeout();
      }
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
      recovery.restore(checkpoint);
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
    sendOptions.onAdmission?.(res.ok);
    markInlineFiles(localMessage, res.ok);
    if (sendOptions.attachmentDelivery)
      await recordAttachmentResponse(res, failure, sendOptions.attachmentDelivery);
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

    if (
      failure === 'timeout' &&
      !sendOptions.attachmentDelivery &&
      !workRequest &&
      !(homeChat && state.desktop && res.status >= 500)
    )
      return reconcileTimeout();
    if (
      !state.desktop &&
      !sendOptions.attachmentDelivery &&
      (res.status === 507 || res.status === 503)
    ) {
      res.body?.cancel().catch(() => {});
      return reconcileTimeout(res.status === 507 ? t('sendStorageFull') : t('sendUnavailable'));
    }
    if (res.ok && res.status !== 204) recovery.confirm(checkpoint);
    if (res.status === 202 || (homeChat && (res.status === 204 || res.status >= 500))) {
      // Accepted is not completed: release the POST reader, retain this scene's run.
      res.body?.cancel().catch(() => {});
      turn.pendingReply = {
        baseline: replyBaseline,
        submittedAt,
        requestMessageId: localMessage?.id,
        phase: res.status === 202 ? 'queued' : 'reply',
        diagnostics: { httpStatus: res.status },
      };
      releasePost();
      startCatchUpWatcher();
      return;
    }

    if (!res.ok) {
      recovery.confirm(checkpoint);
      turn.pendingReply = null;
      stopCatchUpWatcher();
      if (!sendOptions.attachmentDelivery) {
        const limit = res.status === 429 && failure === 'http' ? httpLimit(error) : undefined;
        const reason =
          limit?.detail ||
          sendFailureHint(failure, res.status) ||
          (error.trim() ? replyFailure(error, 'send', msg) : t('serviceUnavailable'));
        const notice =
          state.desktop && !workRequest && res.status < 500
            ? addSendFailureMessage(msg, filesToSend, guide, localMessage, reason)
            : addMessageNotice('⚠ ' + reason, localMessage);
        if (notice && limit) notice.modelLimit = limit.title;
      }
      setStatus('error');
      return releasePost();
    }

    if (request === admitted && turn.pendingReply)
      turn.pendingReply.diagnostics.httpStatus = res.status;
    await driveChatStream(
      res,
      msg,
      filesToSend,
      guide,
      !!sendOptions.attachmentDelivery || computerRequest,
      localMessage,
    );
  }

  async function driveChatStream(
    res: Response,
    msg: string,
    filesToSend: Attachment[],
    guide: string,
    recoverFromHistory = false,
    requestBubble?: Message | null,
  ) {
    let handedOff = false;
    try {
      const result = await consumeChatStream(res);
      if (result === 'done' && turn.pendingReply) {
        // The response ended. Check the original stream and history before releasing the queue.
        removeThinkingIndicator();
        settleReplyBoundary('sse-eof');
      }
      handedOff = result === 'handed_off';
    } catch (e) {
      handleStreamError(e, msg, filesToSend, guide, requestBubble, recoverFromHistory);
    } finally {
      if (!handedOff) {
        options.finishRoutes?.();
        finalizeSendCleanup();
      }
    }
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
    turn.pendingReply = null;
    stopCatchUpWatcher();
    if (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
      finalizePartialBubble();
      if (e.name === 'TimeoutError') {
        addTimeoutRetryMessage();
        setStatus('error');
      } else if (turn.stopped) {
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
        '⚠ ' + replyFailure(e instanceof Error ? e.message : undefined, 'send'),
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
