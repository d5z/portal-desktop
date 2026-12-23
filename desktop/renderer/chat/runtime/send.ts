import { deviceMessageHeader } from '../../../shared/devices';
import { permissionPlanHeader } from '../../../shared/security';
import type { PendingReply } from './stream-turn';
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
  beforePost?: () => Promise<void>;
  received?: (status: number) => void;
  unconfirmed?: () => void;
  attachmentDelivery?(status: 'sending' | 'accepted' | 'failed' | 'unknown'): Promise<void>;
};

export function createMessageSender(
  { state, turn, lifetime, transport, changed }: StreamContext,
  options: Pick<
    StreamOptions,
    | 'prepareMessage'
    | 'prepareRequestMessage'
    | 'finishRoutes'
    | 'onWorkUncertain'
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

  function addNetworkFailureMessage(
    text: string,
    files: Attachment[],
    requestMessage: string,
    target?: Message | null,
    delivery?: StreamSendOptions,
  ) {
    const scene = { ...state.activeScene };
    const message = addMessageNotice(
      state.desktop ? t('deliveryUnconfirmed') : t('connectionFailed'),
      target,
      scene,
    );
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
      if (state.desktop && !warned) {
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
        unconfirmed: delivery?.unconfirmed,
        isManualRetry: true,
        requestMessage,
        queuedMessage: target ?? undefined,
      });
    };
    message.notice = 'network';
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
    return message;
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

  async function spliceSend(text: string, files: Attachment[], sendOptions: StreamSendOptions) {
    const replyBaseline = new Set(state.items);
    const submittedAt = Date.now();
    let spliceMsg = (text || '').trim();
    if (!spliceMsg && !files.length) return;
    turn.releasedReply = null;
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
        headers: { 'Content-Type': 'application/json', ...deviceNoticeHeaders(localMessage) },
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
      if (reserved) wait.discardFollowUp(segment, false);
      if (sendOptions.attachmentDelivery) await sendOptions.attachmentDelivery('unknown');
      sendOptions.unconfirmed?.();
      console.warn('splice send failed:', e);
      if (!sendOptions.attachmentDelivery)
        addMessageNotice(t('deliveryUnconfirmedCheckHistory'), localMessage);
      return;
    }
    const outcome = received(res, sendOptions);
    if (sendOptions.attachmentDelivery && outcome !== 'streaming')
      await sendOptions.attachmentDelivery(outcome);
    if (reserved && res.status !== 202 && (!res.ok || !res.body || turn.pendingReply !== segment))
      wait.discardFollowUp(segment, outcome === 'failed');
    if (res.status === 202 || (res.ok && res.body)) {
      segment.diagnostics.httpStatus = res.status;
      if (res.status === 202 && !segment.diagnostics.lastEvent && !segment.diagnostics.boundary)
        segment.phase = 'queued';
      // An early handoff (or even its final reply) already owns its run.
      if (!reserved || res.status !== 202) {
        if (turn.run?.end) clearActivityLog();
        turn.settled = false;
        turn.pendingReply = segment;
        if (localMessage) anchorRunToMessage(localMessage);
      }
    }
    if (res.status === 202) {
      // Heart accepted this input for splice/yield. The Being decides whether
      // to resume, switch scene or delegate; 202 is not task completion.
      res.body?.cancel().catch(() => {});
      publishStreamState();
      wait.acceptFollowUp(segment);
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
      await driveChatStream(res, spliceMsg, files, requestMessage, sendOptions, localMessage);
      return;
    }
    res.body?.cancel().catch(() => {});
    if (outcome === 'streaming') {
      sendOptions.unconfirmed?.();
      await sendOptions.attachmentDelivery?.('unknown');
    }
    if (!sendOptions.attachmentDelivery)
      addMessageNotice(
        outcome === 'failed' ? t('serviceUnavailableWarning') : t('deliveryUnconfirmed'),
        localMessage,
      );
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
    const interruptedStreamId = options.activeSbsStream();
    turn.context = sceneTransitionNotice(requestMessage);
    // Retire the previous writer before the POST. A history reset during
    // admission must not treat its final bubble as part of the new reply.
    transcript.resetReply();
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
    turn.pendingReply = {
      baseline: replyBaseline,
      submittedAt,
      requestMessageId: localMessage?.id,
      phase: 'processing',
      directReply: sendOptions.received || sendOptions.attachmentDelivery ? null : undefined,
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
          body: JSON.stringify(body),
          signal: sendController.signal,
        },
        !state.desktop && !sendOptions.attachmentDelivery && !homeChat && !workRequest,
        () => {
          removeThinkingIndicator();
          showFetchRetryStatus(localMessage);
        },
      );
    } catch (e) {
      if (!lifetime.aborted) sendOptions.unconfirmed?.();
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
      } else handleStreamError(e, msg, filesToSend, requestMessage, localMessage, sendOptions);
      finalizeSendCleanup();
      return;
    }

    const outcome = received(res, sendOptions);
    if (sendOptions.attachmentDelivery && outcome !== 'streaming')
      await sendOptions.attachmentDelivery(outcome);
    clearFetchRetryStatus();
    if (workRequest && outcome === 'unknown') {
      await res.text().catch(() => '');
      return reconcileWork();
    }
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
      removeThinkingIndicator();
      hideActivity();
      finalizeSendCleanup();
      startCatchUpWatcher();
      return;
    }

    if (state.desktop && !homeChat && !sendOptions.attachmentDelivery && outcome === 'unknown') {
      res.body?.cancel().catch(() => {});
      turn.pendingReply = null;
      stopCatchUpWatcher();
      removeThinkingIndicator();
      hideActivity();
      addNetworkFailureMessage(msg, filesToSend, requestMessage, localMessage, sendOptions);
      setStatus('error');
      finalizeSendCleanup();
      return;
    }
    if (!res.ok) {
      turn.pendingReply = null;
      stopCatchUpWatcher();
      const error = await res.text().catch(() => '');
      if (!sendOptions.attachmentDelivery)
        addMessageNotice('⚠ ' + (error.trim() || t('serviceUnavailable')), localMessage);
      setStatus('error');
      removeThinkingIndicator();
      hideActivity();
      finalizeSendCleanup();
      return;
    }

    if (turn.pendingReply) {
      turn.pendingReply.diagnostics.httpStatus = res.status;
      if (state.desktop && !homeChat)
        turn.pendingReply.permissionPlan = res.headers.get(permissionPlanHeader) ?? undefined;
    }
    await driveChatStream(res, msg, filesToSend, requestMessage, sendOptions, localMessage);
  }

  async function driveChatStream(
    res: Response,
    msg: string,
    filesToSend: Attachment[],
    requestMessage: string,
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
    if ((receipt || attachmentDelivery) && turn.pendingReply) {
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
        if (
          state.desktop &&
          !confirmed &&
          (turn.pendingReply.directReply?.replyStreamConflict ||
            (!turn.pendingReply.diagnostics.lastEvent && !turn.pendingReply.diagnostics.boundary))
        ) {
          // EOF with no reply evidence is not an acknowledgement.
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
      } else if (attachmentDelivery && !confirmed) {
        markUnconfirmed();
        addMessageNotice(t('replyInterruptedRefreshHistoryToSee'), currentReplyBubble());
      } else timeoutNotice = handleStreamError(e, msg, filesToSend, requestMessage, requestBubble);
    } finally {
      // Progress may arrive without a stream ID. A pending history check or a
      // cancelled local wait must not hide an unresolved durable send.
      if (state.desktop && (unconfirmed || turn.recoveryId)) offerReview();
      if (
        turn.delivery?.confirm === confirm &&
        (!turn.delivery.reply.streamId || attachmentDelivery)
      )
        turn.delivery = undefined;
      if (!handedOff) {
        options.finishRoutes?.();
        finalizeSendCleanup();
      }
    }
    // Keep the original bytes on an unconfirmed EOF or a lost connection.
    await attachmentDelivery?.(confirmed ? 'accepted' : 'unknown');
  }

  function handleStreamError(
    e: unknown,
    msg: string,
    filesToSend: Attachment[],
    requestMessage = msg,
    requestBubble?: Message | null,
    delivery?: StreamSendOptions,
  ) {
    // Keep this submission's baseline while its stream is being recovered.
    const timedOut = e instanceof Error && e.name === 'TimeoutError';
    if (!timedOut && !(e instanceof TypeError && turn.delivery?.reply.streamId && turn.recoveryId))
      turn.pendingReply = null;
    stopCatchUpWatcher();
    clearFetchRetryStatus();
    removeThinkingIndicator();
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
      const sid = turn.recoveryId;
      if (sid) {
        finalizePartialBubble();
        wait.settleReply();
        queueDisconnectRecovery(sid, turn.seq);
        hideActivity();
      } else {
        addNetworkFailureMessage(msg, filesToSend, requestMessage, requestBubble, delivery);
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
