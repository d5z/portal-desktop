import { chatNetworkCodeHeader, type chatResponseFailure } from '../../../shared/chat/network';
import { hasBrowserAttachments } from '../../shared/services/attachment-transport';
import type { Splice } from './stream-turn';
import type { StreamContext, StreamOptions } from './types';
import { imagePreviews } from '../attachments/services/image-previews';
import { chatContent, MAX_CHAT_REQUEST_BYTES } from '../../../shared/chat/content';
import type { AttachmentContext } from '../../../shared/chat/guide';
import { httpLimit } from '../models/model-limit';
import { t } from '../../locales/chat-runtime';
import { t as commonText } from '../../shared/locales/common';
import { feedbackFormat } from '../services/composer-command-context';
import { parseComposerCommands } from '../models/composer-commands';
import { replyFailureMessage } from '../models/being-reply';
import type { Message, ChatState, ChatSendOptions, Attachment } from '../models/chat';
import type { createStreamActivity } from './stream-activity';
import type { createComposerDraft } from './composer-draft';
import type { createTranscript } from './transcript';
import type { createReplyWait } from './reply-wait';
import type { createHistorySync } from '../history/sync';

function sendFailureHint(failure: ReturnType<typeof chatResponseFailure>, response: Response) {
  const { status } = response;
  switch (failure) {
    case 'timeout':
      return t('sendTimeout');
    case 'network':
      // Only the desktop proxy can classify a response as a local network failure.
      switch (response.headers.get(chatNetworkCodeHeader)) {
        case 'ERR_TUNNEL_CONNECTION_FAILED':
        case 'ERR_PROXY_CONNECTION_FAILED':
          return t('sendProxyFailed');
        case 'ERR_NAME_NOT_RESOLVED':
          return t('sendDnsFailed');
        case 'ERR_INTERNET_DISCONNECTED':
          return t('sendOffline');
        case 'ERR_CONNECTION_REFUSED':
          return t('sendConnectionRefused');
        case 'ERR_CONNECTION_RESET':
          return t('sendConnectionReset');
        default:
          return t('sendNetworkError');
      }
    case 'credentials':
      return t('invalidCredentialsReconnectToBeing');
    case 'forbidden':
      return t('sendForbidden');
    case 'disconnected':
      return t('connectBeforeSending');
    case 'client':
      return t('chatUnavailable');
    case 'http':
      if (status === 413) return t('sendTooLarge');
      if (status === 429) return t('sendRateLimited');
      if (status >= 500) return t('sendServiceError', { status });
  }
}

type StreamSendOptions = ChatSendOptions & {
  guide?: string;
  attachmentContext?: AttachmentContext;
  queuedMessage?: Message;
  queuedRef?: string;
  queuedDelivery?: (
    ...result:
      | [status: 'accepted', previews?: Promise<boolean>]
      | [status: 'rejected' | 'unknown', reason: string]
  ) => void;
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
    setStatus(status: StreamContext['turn']['status']): void;
    publishStreamState(): void;
    setStreamScene(scene: ChatState['currentScene']): void;
    consumeChatStream(res: Response): Promise<'done' | 'server_error' | 'handed_off'>;
    queueDisconnectRecovery(streamId: string, seq: number): void;
    retryTimedOutReply(): Promise<void>;
  },
) {
  const { homeChat, browserScenePayload, sendRequest } = transport;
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
  function recordDelivery(
    response: Response,
    sendOptions: StreamSendOptions,
    saveWebImages?: () => Promise<boolean>,
  ) {
    const failure = transport.responseFailure(response);
    // Only trusted proxy failures before a connection was established are safe
    // to retry. A reset, a timeout or an upstream 502 may follow acceptance.
    const rejected =
      (response.status >= 400 &&
        response.status < 500 &&
        failure !== 'timeout' &&
        failure !== 'cancelled') ||
      failure === 'client' ||
      (failure === 'network' &&
        [
          'ERR_NAME_NOT_RESOLVED',
          'ERR_CONNECTION_REFUSED',
          'ERR_PROXY_CONNECTION_FAILED',
          'ERR_TUNNEL_CONNECTION_FAILED',
          'ERR_INTERNET_DISCONNECTED',
        ].includes(response.headers.get(chatNetworkCodeHeader) ?? ''));
    // The POST belongs to this entry even if a newer interrupt owns the reader.
    // Keep raw response bodies out of the durable outbox.
    if (homeChat && response.status === 204 && sendOptions.queuedRef)
      sendOptions.queuedDelivery?.('unknown', t('deliveryUnconfirmed'));
    else if (response.ok) {
      const previews = saveWebImages?.();
      sendOptions.queuedDelivery?.('accepted', previews);
    } else
      sendOptions.queuedDelivery?.(
        rejected ? 'rejected' : 'unknown',
        sendFailureHint(failure, response) ||
          (rejected ? t('sendRejected', { status: response.status }) : t('deliveryUnconfirmed')),
      );
    return { failure, rejected } as const;
  }

  function addSendFailureMessage(
    text: string,
    files: Attachment[],
    guide: string,
    target: Message | null | undefined,
    rejection: string,
  ) {
    const scene = { ...state.activeScene };
    const message = addMessageNotice(rejection, target, scene);
    if (!message) return;
    message.retry = () => {
      if (!message.retry) return;
      if (state.currentScene.sceneId !== scene.sceneId) {
        message.text = t('retryInOriginalConversation');
        changed();
        return;
      }
      message.retry = undefined;
      removeMessage(message);
      return send(text, files, {
        isManualRetry: true,
        feedbackDraftId: target?.feedbackDraftId,
        guide,
        queuedMessage: target ?? undefined,
      });
    };
    message.notice = 'rejected';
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
    const scene = message.sceneId ?? '';
    return async () => {
      message.imageDelivered = true;
      const stored = await cache.savePreviews(scene, ref, { images }).catch(() => false);
      if (!lifetime.aborted && message.attachmentRef === ref) {
        if (stored) {
          for (const upload of message.attachmentUploads ?? []) delete upload.blob;
        } else message.queueNotice = t('deliveredImageNotSaved');
        changed();
      }
      return stored;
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
    const hint = sendFailureHint(failure, response);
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
      !sendOptions.queuedRef &&
      !sendOptions.uiAction &&
      !sendOptions.preserveComposer &&
      !files.length
        ? recovery.begin(originalText, history.historyCursor(), localMessage)
        : undefined;
    if (!sendOptions.uiAction && !sendOptions.queuedMessage && !sendOptions.preserveComposer)
      clearComposer();
    // Waiting for the original POST's headers does not yet imply a shared
    // reader. It may itself return 202 and leave history as the only source.
    const splice: Splice | undefined =
      localMessage && turn.streaming && !state.sendingMessageId
        ? {
            request,
            requestMessageId: localMessage.id,
            previousStopped: turn.settled,
            overlappingText: !!transcript.text,
            missingHandoff: turn.splices.size > 0,
          }
        : undefined;
    if (splice) {
      // If the previous handoff is already writing, isolate its next bytes
      // just as we would for the first interruption of the original POST.
      const active = turn.splice;
      if (active?.continued && transcript.message?.requestMessageId === active.requestMessageId)
        turn.splices.delete(active.request);
      turn.splices.set(request, splice);
    }
    const controller = new AbortController();
    let res;
    let submitted = false;
    try {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      submitted = true;
      res = await sendRequest({
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body,
      });
    } catch (e) {
      if (!submitted) throw e;
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('unknown');
      markInlineFiles(localMessage, false);
      sendOptions.queuedDelivery?.(
        'unknown',
        t(e instanceof Error && e.name === 'TimeoutError' ? 'sendTimeout' : 'sendNetworkError'),
      );
      if (!sendOptions.attachmentDelivery && !sendOptions.queuedDelivery && !lifetime.aborted) {
        const timedOut = e instanceof Error && e.name === 'TimeoutError';
        if (request >= admitted) recovery.restore(checkpoint);
        addMessageNotice(
          timedOut ? '⚠ ' + t('sendTimeout') : t('deliveryUnconfirmedCheckHistory'),
          localMessage,
        );
      }
      return;
    } finally {
      if ((res?.status !== 202 || turn.stopped || lifetime.aborted) && turn.splices.delete(request))
        changed();
    }
    const { failure, rejected } = recordDelivery(res, sendOptions, saveWebImages);
    // Only a definite rejection lets the preceding writer reclaim its tail.
    if (splice && !lifetime.aborted && !turn.stopped && rejected) {
      if (request >= admitted) transcript.closePrecedingText(splice, true);
      if (splice.continued) transcript.rejectContinuation(splice.requestMessageId);
    }
    if (res.ok && res.status !== 204 && !lifetime.aborted) recovery.confirm(checkpoint);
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
        turn.retireSplicesThrough(request);
        if (turn.pendingReply) {
          finalizePartialBubble();
          noteStreamEcho();
          wait.interruptPendingReply();
          turn.reader?.abort();
        }
        turn.reader = controller;
        turn.recovery = null;
      }
      // A whole segment can end while the receipt is in flight. End its
      // activity separately, without crediting its text to either question.
      if (res.status === 202 && splice?.previousStopped && splice.unassigned && turn.pendingReply) {
        stopCatchUpWatcher();
        turn.pendingReply = null;
        activity.finishActivity(true);
        if (turn.run) {
          turn.run.replyConfirmed = false;
          turn.run.label = t('ended');
        }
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
        splice: res.status === 202 ? splice : undefined,
      };
      if (localMessage) anchorRunToMessage(localMessage);
    }
    if (res.status === 202) {
      // Heart accepted this input for splice/yield. The Being decides whether
      // to resume, switch scene or delegate; 202 is not task completion.
      res.body?.cancel().catch(() => {});
      if (splice?.previousStopped && !splice.continued && !transcript.text && !splice.unassigned)
        transcript.resetReply(splice.requestMessageId, sendOptions.feedbackDraftId);
      publishStreamState();
      if (splice?.ended) settleReplyBoundary('sse-eof');
      else if (!wait.settlePendingReply()) startCatchUpWatcher();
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
      await driveChatStream(res, !!sendOptions.attachmentDelivery || computerRequest, localMessage);
      return;
    }
    res.body?.cancel().catch(() => {});
    if (
      !sendOptions.attachmentDelivery &&
      !sendOptions.queuedDelivery &&
      !lifetime.aborted &&
      failure !== 'cancelled'
    ) {
      if (
        (failure === 'timeout' || res.status === 507 || res.status === 503) &&
        !sendOptions.preserveComposer &&
        request >= admitted
      )
        recovery.restore(checkpoint);
      const reason = sendFailureHint(failure, res) || t('sendRejected', { status: res.status });
      addMessageNotice(
        computerRequest && res.status >= 500 ? t('deliveryUnconfirmedCheckHistory') : '⚠ ' + reason,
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
        ...browserScenePayload(
          sendingScene,
          guide,
          sendOptions.attachmentContext,
          webImageRef,
          sendOptions.queuedRef,
        ),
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
      await spliceSend(text, filesToSend, sendOptions, body, webImageRef, computerRequest);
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
    state.stopping = false;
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
      !sendOptions.queuedRef &&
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
    const reconcileTimeout = (error = t('sendTimeout')) => {
      const reply = turn.pendingReply;
      turn.pendingReply = null;
      stopCatchUpWatcher();
      recovery.restore(checkpoint);
      const confirmDraft = checkpoint && recovery.isRetry(text);
      const notice = sendOptions.queuedDelivery
        ? null
        : addMessageNotice('⚠ ' + error, localMessage);
      setStatus({ error });
      releasePost();
      // Only reconcile a recovered Web draft. Identical text alone cannot confirm other sends.
      if (!confirmDraft) {
        void history.refreshHistory();
        return;
      }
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
      if (!sendOptions.queuedDelivery)
        addMessageNotice(
          t(workRequest ? 'submissionUnconfirmed' : 'deliveryUnconfirmedCheckHistory'),
          localMessage,
        );
      releasePost();
    };
    let submitted = false;
    try {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      submitted = true;
      res = await sendRequest({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(state.desktop && sendingScene.sceneId
            ? { 'X-Portal-Scene-Id': sendingScene.sceneId }
            : {}),
        },
        body,
        signal: sendController.signal,
      });
    } catch (e) {
      markInlineFiles(localMessage, false);
      sendOptions.queuedDelivery?.(
        'unknown',
        t(e instanceof Error && e.name === 'TimeoutError' ? 'sendTimeout' : 'sendNetworkError'),
      );
      // An interrupt may have replaced this POST before it received headers.
      if (turn.reader !== sendController) return;
      if (sendOptions.attachmentDelivery) {
        if (!submitted) {
          turn.pendingReply = null;
          releasePost();
          throw e;
        }
        await sendOptions.attachmentDelivery('unknown');
        if (turn.reader !== sendController) return;
      }
      if (request < admitted) return releasePost();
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
      )
        return reconcileTimeout();
      if (
        homeChat &&
        !sendOptions.queuedRef &&
        !(e instanceof Error && e.name === 'AbortError') &&
        !lifetime.aborted
      ) {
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
      if (e instanceof TypeError || sendOptions.queuedDelivery) {
        turn.pendingReply = null;
        stopCatchUpWatcher();
        const error = t('sendNetworkError');
        if (!sendOptions.queuedDelivery) addMessageNotice('⚠ ' + error, localMessage);
        setStatus({ error });
        return releasePost();
      }
      handleStreamError(e, localMessage);
      finalizeSendCleanup();
      return;
    } finally {
      if (localMessage && state.sendingMessageId === localMessage.id) {
        state.sendingMessageId = undefined;
        changed();
      }
    }

    const { failure, rejected } = recordDelivery(res, sendOptions, saveWebImages);
    if (turn.reader !== sendController) {
      res.body?.cancel().catch(() => {});
      return;
    }
    sendOptions.onAdmission?.(res.ok);
    markInlineFiles(localMessage, res.ok);
    if (sendOptions.attachmentDelivery)
      await recordAttachmentResponse(res, failure, sendOptions.attachmentDelivery);
    // Both recording delivery and reading an error body can outlive this POST.
    let rejection: unknown;
    let limit: ReturnType<typeof httpLimit> | undefined;
    if (
      !res.ok &&
      !sendOptions.attachmentDelivery &&
      request === admitted &&
      !(homeChat && res.status >= 500)
    ) {
      if (res.status === 429 && failure === 'http') {
        const body = await res.text().catch(() => '');
        const model = httpLimit(body);
        if (model.title !== 'modelRequestRejected' || /^LLM API error 429\b/.test(body))
          limit = model;
      } else if (res.headers.get('content-type')?.startsWith('text/plain')) {
        rejection = await res.text().catch(() => '');
      } else {
        const body = await res.json().catch(() => null);
        rejection = body?.error?.message ?? body?.message ?? body?.error;
      }
    }
    if (turn.reader !== sendController) {
      res.body?.cancel().catch(() => {});
      return;
    }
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
    if (homeChat && res.status === 204 && sendOptions.queuedRef)
      return reconcileTimeout(t('deliveryUnconfirmed'));
    if (res.ok && res.status !== 204) recovery.confirm(checkpoint);
    if (
      res.status === 202 ||
      (homeChat && (res.status === 204 || (!sendOptions.queuedRef && res.status >= 500)))
    ) {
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
      const reason =
        limit?.detail ||
        sendFailureHint(failure, res) ||
        replyFailureMessage(rejection, 'send', t('sendRejected', { status: res.status }), msg);
      if (!sendOptions.attachmentDelivery && !sendOptions.queuedDelivery) {
        const notice =
          state.desktop && !workRequest && rejected
            ? addSendFailureMessage(msg, filesToSend, guide, localMessage, reason)
            : addMessageNotice('⚠ ' + reason, localMessage);
        if (notice && limit) notice.modelLimit = limit.title;
      }
      // The attachment outbox owns its notice, including clearing it on a late receipt.
      if (!sendOptions.attachmentDelivery) setStatus({ error: reason });
      return releasePost();
    }

    if (request === admitted && turn.pendingReply)
      turn.pendingReply.diagnostics.httpStatus = res.status;
    await driveChatStream(res, !!sendOptions.attachmentDelivery || computerRequest, localMessage);
  }

  async function driveChatStream(
    res: Response,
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
      handleStreamError(e, requestBubble, recoverFromHistory);
    } finally {
      if (!handedOff) {
        options.finishRoutes?.();
        finalizeSendCleanup();
      }
    }
  }

  function handleStreamError(
    e: unknown,
    requestBubble?: Message | null,
    recoverFromHistory = false,
  ) {
    removeThinkingIndicator();
    // Keep the same pending question and partial writer through replay. Only
    // the recovered reply or history can decide whether the answer is final.
    if (!turn.stopped && e instanceof TypeError && turn.recoveryId) {
      queueDisconnectRecovery(turn.recoveryId, turn.seq);
      hideActivity();
      return;
    }
    if ((recoverFromHistory || e instanceof TypeError) && !turn.stopped) {
      if (transcript.message && transcript.message.persistedFrom !== 'final')
        transcript.message.interim = true;
      finalizePartialBubble();
      addMessageNotice(
        t('replyInterruptedRefreshHistoryToSee'),
        currentReplyBubble() || requestBubble,
      );
      settleReplyBoundary('history-recovery');
      return;
    }
    turn.pendingReply = null;
    stopCatchUpWatcher();
    if (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
      finalizePartialBubble();
      if (e.name === 'TimeoutError') {
        addTimeoutRetryMessage();
        setStatus({ error: t('replyStalled') });
      } else if (turn.stopped) {
        // Advance the history cursor without duplicating the interrupted reply.
        noteStreamEcho();
        void syncHistoryCursor();
        setStatus('connected');
      }
      hideActivity();
    } else {
      finalizePartialBubble();
      const error = replyFailureMessage(e instanceof Error ? e.message : undefined, 'send');
      addMessageNotice('⚠ ' + error, currentReplyBubble() || requestBubble);
      setStatus({ error });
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
