import type { StreamContext, StreamOptions } from './types';
import { t } from '../../locales/chat-runtime';
import { t as commonText } from '../../shared/locales/common';
import { parseComposerCommands } from '../models/composer-commands';
import { stripLocalFileContext, stripClientMessageContext } from '../services/local-file-context';
import { sceneTransitionNotice, stripSceneTransition } from '../models/scenes';
import type { Message, ChatState, ChatSendOptions, Attachment } from '../models/chat';
import type { createStreamActivity } from './stream-activity';
import type { createComposerDraft } from './composer-draft';
import type { createTranscript } from './transcript';
import type { createReplyWait } from './reply-wait';
import type { createHistorySync } from '../history/sync';

type StreamSendOptions = ChatSendOptions & {
  requestMessage?: string;
  queuedMessage?: Message;
  isManualRetry?: boolean;
  attachmentDelivery?(status: 'sending' | 'accepted' | 'failed' | 'unknown'): Promise<void>;
};

export function createMessageSender(
  { state, turn, lifetime, transport, changed }: StreamContext,
  options: Pick<
    StreamOptions,
    'prepareMessage' | 'prepareRequestMessage' | 'finishRoutes' | 'onWorkUncertain'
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
    requestMessage: string,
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
        requestMessage,
        queuedMessage: target ?? undefined,
      });
    };
    message.notice = rejection ? 'rejected' : 'network';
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
  }

  function finalizeSendCleanup() {
    cancelTextFrame();
    turn.reader = null;
    if (turn.streamId) turn.lastStreamId = turn.streamId;
    turn.streamId = null;
    turn.streaming = false;
    publishStreamState();
  }

  async function spliceSend(text: string, files: Attachment[], sendOptions: StreamSendOptions) {
    const replyBaseline = new Set(state.items);
    const submittedAt = Date.now();
    let spliceMsg = (text || '').trim();
    if (!spliceMsg && !files.length) return;
    turn.timedOutReply = null;
    spliceMsg = options.prepareMessage?.(spliceMsg || `[${files.length} file(s)]`) ?? spliceMsg;
    const requestMessage = composer.requestText(
      (sendOptions.requestMessage ?? spliceMsg) || `[${files.length} file(s)]`,
      sendOptions,
      state.currentScene.sceneId,
    );
    const localMessage = ensureUserMessage(
      sendOptions.queuedMessage,
      spliceMsg || `[${files.length} file(s)]`,
    );
    noteLocalEcho('user', requestMessage, state.currentScene, localMessage, [spliceMsg]);
    if (!sendOptions.uiAction && !sendOptions.queuedMessage && !sendOptions.preserveComposer)
      clearComposer();
    let res;
    try {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('sending');
      res = await fetch(apiUrl('/api/chat/stream'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: requestMessage,
          session_id: turn.sessionId,
          ...browserScenePayload(),
          ...(files.length
            ? {
                attachments: files.map((f) => ({
                  media_type: f.type || 'application/octet-stream',
                  data: f.base64,
                })),
              }
            : {}),
        }),
      });
    } catch (e) {
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('unknown');
      console.warn('splice send failed:', e);
      if (!sendOptions.attachmentDelivery)
        addMessageNotice(t('deliveryUnconfirmedCheckHistory'), localMessage);
      return;
    }
    sendOptions.onAdmission?.(res.ok);
    if (sendOptions.attachmentDelivery)
      await sendOptions.attachmentDelivery(
        res.ok ? 'accepted' : res.status >= 500 ? 'unknown' : 'failed',
      );
    if (res.status === 202 || (res.ok && res.body)) {
      // A reply can finish while its transport remains open. Accepted follow-ups
      // need their own visible wait, without inheriting the completed tool log.
      if (turn.run?.end) clearActivityLog();
      turn.settled = false;
      turn.pendingReply = {
        baseline: replyBaseline,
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
      console.warn('splice returned 200 with stale turn.streaming state. Reading the stream.');
      transcript.resetReply();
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
        requestMessage,
        !!sendOptions.attachmentDelivery,
        localMessage,
      );
      return;
    }
    res.body?.cancel().catch(() => {});
    if (!sendOptions.attachmentDelivery)
      addMessageNotice(t('serviceUnavailableWarning'), localMessage);
  }

  async function send(
    text: string,
    filesOverride: Attachment[] | null = null,
    sendOptions: StreamSendOptions = {},
  ) {
    if (lifetime.aborted || preparingSend) return;
    if (!composer.validContext(text, sendOptions)) return;
    if (!Array.isArray(filesOverride) && composer.reading) {
      preparingSend = true;
      try {
        if (!(await prepareSend(filesOverride))) return;
      } finally {
        preparingSend = false;
      }
      if (lifetime.aborted) return;
    }
    if (state.desktop && !homeChat && !state.currentScene.sceneId) {
      addMessage('system', t('chatUnavailable'));
      return;
    }
    if (turn.streaming) {
      await spliceSend(text, filesOverride || composer.snapshot(), sendOptions);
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
    const sendingScene = { ...state.currentScene };
    turn.stopped = false;
    const { isManualRetry = false } = sendOptions;
    let msg = (text || '').trim();
    const fromQueue = Array.isArray(filesOverride) && !isManualRetry;
    const filesToSend = Array.isArray(filesOverride) ? filesOverride : composer.snapshot();
    if (!msg && !filesToSend.length) return;
    if (!isManualRetry)
      msg = options.prepareMessage?.(msg || `[${filesToSend.length} file(s)]`) ?? msg;
    const requestMessage =
      isManualRetry && typeof sendOptions.requestMessage === 'string'
        ? stripLocalFileContext(sendOptions.requestMessage)
        : composer.requestText(
            sendOptions.requestMessage ??
              options.prepareRequestMessage?.(
                msg || `[${filesToSend.length} file(s)]`,
                sendingScene,
                sendOptions,
              ) ??
              msg,
            sendOptions,
            sendingScene.sceneId,
          );
    turn.context = sceneTransitionNotice(requestMessage);
    // Retire the previous writer before the POST. A history reset during
    // admission must not treat its final bubble as part of the new reply.
    transcript.resetReply();
    turn.streamId = turn.lastStreamId = null;
    turn.lastServerError = undefined;
    turn.settled = false;
    resetLiveProgress();
    turn.timedOutReply = null;
    turn.autonomous = false;
    turn.autonomousOrigin = undefined;
    turn.proactiveReplay = false;
    turn.replayTransportOnly = false;
    setStreamScene(state.currentScene);

    const localMessage = isManualRetry
      ? sendOptions.queuedMessage
      : ensureUserMessage(sendOptions.queuedMessage, msg || `[${filesToSend.length} file(s)]`);
    turn.pendingReply = {
      baseline: replyBaseline,
      submittedAt,
      requestMessageId: localMessage?.id,
      phase: 'processing',
      diagnostics: {},
    };
    if (!isManualRetry) {
      // Servers may persist the user body without the transport-only scene cue.
      noteLocalEcho(
        'user',
        requestMessage || `[${filesToSend.length} file(s)]`,
        sendingScene,
        localMessage,
        [stripSceneTransition(stripClientMessageContext(requestMessage))],
      );
      if (!fromQueue && !sendOptions.preserveComposer) clearComposer();
    }
    if (state.desktop) state.sendingMessageId = localMessage?.id;
    setStatus('thinking');
    clearActivityLog();
    showActivity();
    showThinkingIndicator();
    turn.streaming = true;
    publishStreamState();

    const body: {
      message: string;
      session_id?: string;
      attachments?: { media_type: string; data: string }[];
    } = {
      message: requestMessage || `[Sent ${filesToSend.length} file(s)]`,
      ...browserScenePayload(sendingScene),
    };
    if (turn.sessionId) body.session_id = turn.sessionId;
    if (filesToSend.length) {
      body.attachments = filesToSend.map((f) => ({
        media_type: f.type || 'application/octet-stream',
        data: f.base64,
      }));
    }

    let res;
    turn.reader = new AbortController();
    const sendController = turn.reader;
    // Losing the response does not mean the server rolled back a work command.
    const workRequest =
      !homeChat &&
      !sendOptions.attachmentDelivery &&
      (sendOptions.workDispatch ||
        parseComposerCommands(msg).commands.includes('work') ||
        msg.includes('beings://work/'));
    const reconcileWork = () => {
      turn.pendingReply = null;
      stopCatchUpWatcher();
      options.onWorkUncertain?.(sendingScene.sceneId);
      addMessageNotice(t('submissionUnconfirmed'), localMessage);
      removeThinkingIndicator();
      hideActivity();
      finalizeSendCleanup();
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
          body: JSON.stringify(body),
          signal: sendController.signal,
        },
        !sendOptions.attachmentDelivery && !homeChat && !workRequest,
        () => {
          removeThinkingIndicator();
          showFetchRetryStatus(localMessage);
        },
      );
    } catch (e) {
      if (workRequest && !(e instanceof Error && e.name === 'AbortError') && !lifetime.aborted)
        return reconcileWork();
      if (homeChat && !(e instanceof Error && e.name === 'AbortError') && !lifetime.aborted) {
        removeThinkingIndicator();
        hideActivity();
        if (turn.pendingReply) turn.pendingReply.phase = 'reply';
        finalizeSendCleanup();
        startCatchUpWatcher();
        return;
      }
      if (sendOptions.attachmentDelivery) {
        await sendOptions.attachmentDelivery('unknown');
        turn.pendingReply = null;
        removeThinkingIndicator();
        hideActivity();
      } else handleStreamError(e, msg, filesToSend, requestMessage, localMessage);
      finalizeSendCleanup();
      return;
    } finally {
      if (localMessage && state.sendingMessageId === localMessage.id) {
        state.sendingMessageId = undefined;
        changed();
      }
    }

    sendOptions.onAdmission?.(res.ok);
    if (sendOptions.attachmentDelivery)
      await sendOptions.attachmentDelivery(
        res.ok ? 'accepted' : res.status >= 500 ? 'unknown' : 'failed',
      );
    clearFetchRetryStatus();
    if (workRequest && res.status >= 500) {
      await res.text().catch(() => '');
      return reconcileWork();
    }
    setStatus('thinking');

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
      removeThinkingIndicator();
      hideActivity();
      finalizeSendCleanup();
      startCatchUpWatcher();
      return;
    }

    if (!res.ok) {
      turn.pendingReply = null;
      stopCatchUpWatcher();
      const error = await res.text().catch(() => '');
      if (!sendOptions.attachmentDelivery) {
        const reason = error.trim() || t('serviceUnavailable');
        if (state.desktop && !workRequest && res.status < 500)
          addSendFailureMessage(msg, filesToSend, requestMessage, localMessage, reason);
        else addMessageNotice('⚠ ' + reason, localMessage);
      }
      setStatus('error');
      removeThinkingIndicator();
      hideActivity();
      finalizeSendCleanup();
      return;
    }

    if (turn.pendingReply) turn.pendingReply.diagnostics.httpStatus = res.status;
    await driveChatStream(
      res,
      msg,
      filesToSend,
      requestMessage,
      !!sendOptions.attachmentDelivery,
      localMessage,
    );
  }

  async function driveChatStream(
    res: Response,
    msg: string,
    filesToSend: Attachment[],
    requestMessage = msg,
    attachmentAccepted = false,
    requestBubble?: Message | null,
  ) {
    let handedOff = false;
    try {
      const result = await consumeChatStream(res);
      if (result === 'done' && turn.pendingReply) {
        // Reasoning/tool events are not a final reply. Every unresolved EOF
        // needs a bounded wait, retaining any newer splice request's baseline.
        removeThinkingIndicator();
        settleReplyBoundary('sse-eof');
      }
      handedOff = result === 'handed_off';
    } catch (e) {
      if (attachmentAccepted) {
        finalizePartialBubble();
        addMessageNotice(t('replyInterruptedRefreshHistoryToSee'), currentReplyBubble());
      } else handleStreamError(e, msg, filesToSend, requestMessage, requestBubble);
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
    requestMessage = msg,
    requestBubble?: Message | null,
  ) {
    turn.pendingReply = null;
    stopCatchUpWatcher();
    clearFetchRetryStatus();
    removeThinkingIndicator();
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
      const sid = turn.recoveryId;
      if (sid) {
        finalizePartialBubble();
        queueDisconnectRecovery(sid, turn.seq);
        hideActivity();
      } else {
        addSendFailureMessage(msg, filesToSend, requestMessage, requestBubble);
        setStatus('error');
        hideActivity();
      }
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
