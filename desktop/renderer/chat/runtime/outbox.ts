import { inlineBytes, MAX_CHAT_REQUEST_BYTES } from '../../../shared/chat/content';
import { directImage, imagePreviews, imagesFirst } from '../attachments/services/image-previews';
import { HistoryCache, type HistoryMessage } from '../history/history-cache';
import { locale } from '../../../shared/i18n';
import { t } from '../../locales/chat-runtime';
import { t as commonText } from '../../shared/locales/common';
import { prepareAttachments } from '../attachments/services/attachments';
import { updateAttachmentSources } from '../attachments/services/source';
import {
  AttachmentMessages,
  messageReferences,
  type AttachmentMessage,
  type AttachmentRequest,
} from '../attachments/services/messages';
import { feedbackCommandDraft, parseComposerCommands } from '../models/composer-commands';
import type { SceneOutbox } from '../../../shared/chat/activity';
import type {
  Attachment,
  ChatRuntime,
  ChatItem,
  ChatState,
  ChatSendOptions,
  Message,
} from '../models/chat';
import type { MessageScene } from '../../shared/models/chat-activity';
import { attachmentSummary, computerUseError, queuedReplacement } from './composer-draft';
import { SceneQueueStore, type SavedSceneSend } from './queue';
import type { ActiveStream } from './recovery';
import type { SceneSession } from './types';

type QueueEntry = NonNullable<ReturnType<SceneSession['runtime']['stageQueuedSend']>>;
type QueuedSend = {
  session: SceneSession;
  entry: QueueEntry;
  saved: SavedSceneSend;
  controller: AbortController;
  persisted: boolean;
  claimed: boolean;
  cancelled: boolean;
  acknowledging?: boolean;
  attachmentReceipt?: boolean;
};

// A desktop document may still be backed by its original path. Check before
// the first IndexedDB rewrite, without buffering the entire file for upload.
async function unreadableDocuments(files: Attachment[]) {
  const missing: number[] = [];
  for (const [index, file] of files.entries()) {
    if (file.attachmentId || directImage(file) || file.uploadProgress?.phase === 'local') continue;
    if (!file.blob) {
      if (!file.base64) missing.push(index);
      continue;
    }
    try {
      await file.blob.slice(0, 1).arrayBuffer();
    } catch {
      missing.push(index);
    }
  }
  return missing;
}

function queuedUploads(files: Attachment[]) {
  return files.map((f) => ({
    name: f.name,
    size: f.size,
    mime: f.type,
    direct: directImage(f),
    blob: f.blob,
    progress:
      f.uploadProgress ||
      (f.attachmentId ? { phase: 'complete', loaded: f.size, total: f.size } : undefined),
  }));
}

function holdsQueue({ saved }: QueuedSend) {
  return !saved.direct && saved.phase !== 'failed';
}

class AttachmentOffline extends Error {}

function localDocuments(saved: SavedSceneSend) {
  return saved.files.filter(
    (file) =>
      !directImage(file) && (saved.attachment?.localRef || file.uploadProgress?.phase === 'local'),
  );
}
function localDocumentNames(saved: SavedSceneSend) {
  // Preserve each document's slot, leaving holes for the gateway cards.
  // IndexedDB preserves sparse arrays and older dense lists still render.
  const names: string[] = [];
  let index = 0;
  for (const file of saved.files) {
    if (directImage(file)) continue;
    if (saved.attachment?.localRef || file.uploadProgress?.phase === 'local')
      names[index] = file.name;
    index++;
  }
  return names;
}
function recoveryData(saved: SavedSceneSend) {
  const files = localDocuments(saved);
  if (!files.length || files.some((file) => !file.uploadKey)) return;
  return {
    key: saved.id,
    summaryOnly: !!saved.attachment?.localRef && !saved.text,
    text: files.some((file) => file.attachmentId) ? saved.text : '',
    files: files.map((file) => ({
      name: file.name,
      size: file.size,
      type: file.type,
      uploadKey: file.uploadKey!,
      uploadStage: file.uploadProgress?.uploadStage,
      recoveryHash: file.recoveryHash,
      attachmentId: file.attachmentId,
    })),
  };
}

// Heart has accepted this send, but the gateway can no longer serve its card.
// Only uploaded files have IDs. Other originals are displayed from local previews.
function acceptedAttachmentView(saved: SavedSceneSend, messageId: string): AttachmentMessage {
  const parts: AttachmentMessage['parts'] = [];
  if (saved.text) parts.push({ type: 'text', text: saved.text });
  for (const file of saved.files) {
    if (file.attachmentId)
      parts.push({
        type: 'attachment',
        attachment_id: file.attachmentId,
        name: file.name,
        mime: file.type,
        size: file.size,
        parse_status: 'unavailable',
      });
  }
  return {
    version: 1,
    message_id: messageId,
    channel: 'portal',
    scene_id: saved.scene.sceneId!,
    created_at: Math.floor(saved.createdAt / 1000),
    delivery_status: 'accepted',
    parts,
  };
}

// Only the outgoing Heart request needs Base64.
function encodeImage(file: Attachment, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!file.blob) return file;
  const blob = file.blob;
  return new Promise<Attachment>((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener('abort', abort, { once: true });
    reader.onloadend = () => {
      signal.removeEventListener('abort', abort);
      if (typeof reader.result === 'string')
        resolve({ ...file, base64: reader.result.split(',', 2)[1] });
      else reject(signal.reason ?? new Error(t('attachmentReadError', { name: file.name })));
    };
    reader.readAsDataURL(blob);
  });
}

// The Being shares one durable send order across all of its scenes.
export function createSceneOutbox(
  state: ChatState,
  {
    sessions,
    cacheScope,
    requestActive,
    publish,
    onUserTextChanged,
    attachmentIds,
    attachmentRequest,
    attachmentEndpoint,
    messageViews,
    gatewayAttachments,
    historyCache,
  }: {
    sessions: ReadonlyMap<string | undefined, SceneSession>;
    cacheScope: string;
    requestActive(): Promise<{ active: ActiveStream | null } | undefined>;
    publish(): void;
    onUserTextChanged(message: Message): void;
    attachmentIds(message: Message): string[];
    attachmentRequest(sceneId?: string, signal?: AbortSignal): AttachmentRequest;
    attachmentEndpoint: string;
    messageViews: AttachmentMessages;
    gatewayAttachments: boolean;
    historyCache: ChatRuntime['historySearchCache'];
  },
) {
  const queueStore = new SceneQueueStore(cacheScope, (id) => {
    const queued = sendQueue.find((entry) => entry.saved.id === id);
    if (!queued || disposed) return;
    queued.cancelled = true;
    queued.controller.abort();
    detachQueued(queued);
    if (queued.entry.message.queued || (queued.saved.direct && !queued.entry.message.historySeq))
      state.items = state.items.filter((item) => item !== queued.entry.message);
    publish();
  });
  let disposed = false;
  const sendQueue: QueuedSend[] = [];
  const acceptedPreviews: SavedSceneSend[] = [];
  let drainScheduled = false,
    dispatching = false;
  let submission = Promise.resolve();
  let queueReady = false,
    drainTimer: ReturnType<typeof setTimeout> | undefined;
  let queueStoreClosed = false;
  function closeQueueStore() {
    if (queueStoreClosed) return;
    queueStoreClosed = true;
    queueStore.close();
  }
  function retryDrain() {
    if (!disposed && !drainTimer)
      drainTimer = setTimeout(() => {
        drainTimer = undefined;
        scheduleDrain();
      }, 2000);
  }

  async function saveSources(queued: QueuedSend, files: Attachment[]) {
    const tokens = files.flatMap((file) => file.sourceToken ?? []);
    // The main process can still bind in-memory originals at dispatch
    // if the local checkpoint is unavailable.
    await updateAttachmentSources(
      attachmentRequest(queued.saved.scene.sceneId, queued.controller.signal),
      'queue-sources',
      tokens,
    ).catch(() => {});
  }

  async function retryDirect(queued: QueuedSend) {
    const { saved, entry, session } = queued;
    const blocked = () => {
      if (state.currentScene.sceneId !== saved.scene.sceneId)
        return t('retryInOriginalConversation');
      if (state.historyEpoch !== saved.historyFloor?.epoch) return t('sendHistoryChanged');
      if ([...sessions.values()].some(busy) || sendQueue.some(holdsQueue))
        return t('retryWhenIdle');
    };
    if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
    const reason = blocked();
    if (reason) {
      entry.message.queueNotice = reason;
      return;
    }
    // Keep the prior reference live until the new checkpoint commits. A late
    // receipt or scene switch can still arrive during the IndexedDB transaction.
    const attempt = sendingAttempt(saved, session);
    await queueStore.write({ ...saved, ...attempt, phase: 'sending' });
    if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
    const changed = blocked();
    if (changed) {
      await queueStore.write(saved);
      entry.message.queueNotice = changed;
      return;
    }
    Object.assign(saved, attempt);
    void dispatchQueued(queued);
  }

  function offerRetry(queued: QueuedSend, confirmedMissing = false) {
    const { saved, entry, session } = queued;
    const action = confirmedMissing ? 'resendUnconfirmed' : 'retry';
    const { message } = entry;
    const index = saved.unreadableFiles?.[0];
    const needsSelection = index !== undefined && !saved.files[index].blob;
    const replace = (file: File) => recover(file);
    const retry = () => recover();
    if (saved.unreadableFiles) {
      message.queueNotice =
        index === undefined
          ? t('queuedFileReplaced')
          : needsSelection
            ? t('queuedFileReselect', { name: saved.files[index].name })
            : t('queuedFileUnreadable', { name: saved.files[index].name });
      message.queuedFileRecovery = { replace: index === undefined ? undefined : replace };
    }
    const notice = message.queueNotice;
    if (!confirmedMissing)
      entry.message.retryLabel =
        saved.attachment?.delivery === 'failed'
          ? t('retryMessageDelivery')
          : saved.files.every(directImage)
            ? commonText('retry')
            : t('retryAttachmentProcessing');
    message[action] = needsSelection ? undefined : retry;
    async function recover(file?: File) {
      if (
        (file
          ? message.queuedFileRecovery?.replace !== replace ||
            state.currentScene.sceneId !== saved.scene.sceneId
          : message[action] !== retry) ||
        queued.acknowledging ||
        disposed ||
        queued.claimed ||
        queued.cancelled ||
        saved.phase !== (confirmedMissing ? 'sending' : 'failed') ||
        !sendQueue.includes(queued)
      )
        return;
      queued.claimed = true;
      publish();
      try {
        if (saved.queuedRef || saved.attachment?.delivery === 'failed') {
          // A receipt that caught up before this click wins over a rejection.
          await session.runtime.refreshHistory(saved.historyFloor?.seq);
          if (saved.attachment && restoredSendWasAccepted(queued)) {
            await reconcileAttachment(queued);
            return;
          }
          if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
          if (state.historyLoadFailed) {
            message.queueNotice = t('queueCheckFailed');
            return;
          }
        }
        if (state.desktop && saved.attachment) {
          let files = saved.files;
          if (file && index !== undefined) {
            const replacement = await queuedReplacement(
              file,
              files.filter((_, i) => i !== index),
              !!state.host,
            );
            if (typeof replacement === 'string') {
              message.queueNotice = notice + ' ' + replacement;
              return;
            }
            files = [...files];
            files[index] = replacement;
            files.sort(imagesFirst);
          }
          const missing = await unreadableDocuments(files);
          if (disposed || queued.cancelled) return;
          if (file && missing.some((i) => files[i].blob === file)) {
            message.queueNotice = notice + ' ' + t('attachmentReadError', { name: file.name });
            return;
          }
          if (file || missing.length) {
            // Keep the same failed row until the user explicitly retries.
            const paused = { ...saved, files, unreadableFiles: missing, error: undefined };
            await queueStore.write(paused);
            if (file) await saveSources(queued, files);
            if (disposed || queued.cancelled) return;
            Object.assign(saved, paused);
            entry.files = files;
            message.attachmentUploads = queuedUploads(files);
            if (message.attachmentOnly) message.text = attachmentSummary(files);
            offerRetry(queued);
            return;
          }
        }
        if (saved.direct) {
          // A retry competes with normal submissions, but never interrupts them.
          submission = submission
            .then(() => retryDirect(queued))
            .catch(() => {
              entry.message.queueNotice = t('unableToSaveDeliveryStatusTry');
            });
          return await submission;
        }
        const next = {
          ...saved,
          phase: 'queued' as const,
          error: undefined,
          unreadableFiles: undefined,
          queuedRef: undefined,
          historyFloor: undefined,
        };
        await queueStore.write(next);
        if (disposed || queued.cancelled || queued.acknowledging) return;
        if (queued.attachmentReceipt && restoredSendWasAccepted(queued)) {
          await reconcileAttachment(queued);
          return;
        }
        Object.assign(saved, next);
        message.retry = undefined;
        message.queueNotice = undefined;
        message.queuedFileRecovery = undefined;
      } catch {
        message.queueNotice = (file ? notice + ' ' : '') + t('unableToSaveDeliveryStatusTry');
      } finally {
        queued.claimed = false;
        publish();
      }
    }
  }

  function offerResume(queued: QueuedSend) {
    const {
      saved,
      entry: { message },
    } = queued;
    message.resumeQueued = async () => {
      if (
        disposed ||
        !saved.pausedForReply ||
        saved.editText !== undefined ||
        queued.claimed ||
        !queued.persisted ||
        !sendQueue.includes(queued)
      )
        return;
      queued.claimed = true;
      publish();
      try {
        await queueStore.write({ ...saved, pausedForReply: undefined });
        if (disposed) return;
        saved.pausedForReply = undefined;
        message.resumeQueued = undefined;
        message.queueNotice = undefined;
      } catch {
        message.queueNotice = t('unableToSaveDeliveryStatusTry');
        message.queueNoticeTone = 'error';
      } finally {
        queued.claimed = false;
        publish();
      }
    };
  }

  function attachQueued(
    target: SceneSession,
    entry: QueueEntry,
    saved: SavedSceneSend,
    persisted = true,
  ): QueuedSend {
    const queued: QueuedSend = {
      session: target,
      entry,
      saved,
      persisted,
      claimed: false,
      cancelled: false,
      controller: new AbortController(),
    };
    if (!state.desktop && saved.files.some(directImage))
      entry.message.attachmentRef = 'img_' + saved.id;
    if (saved.attachment) {
      entry.message.attachmentEndpoint = attachmentEndpoint;
      if (saved.phase === 'sending' || saved.phase === 'failed') {
        entry.message.attachmentRef =
          saved.attachment.messageId ??
          saved.attachment.localRef ??
          (saved.files.some(directImage) ? 'img_' + saved.id : undefined);
        entry.message.localDocumentNames = localDocumentNames(saved);
        entry.message.documentSync = recoveryData(saved);
      }
      entry.message.attachmentUploads = queuedUploads(saved.files);
    }
    sendQueue.push(queued);
    entry.message.queuedDraft = saved.editText;
    if (saved.direct) entry.message.queued = false;
    else target.local.queued++;
    if (saved.phase === 'sending' && persisted) offerCheck(queued);
    entry.message.editQueued = async (text, mode = 'save') => {
      if (
        queued.claimed ||
        queued.cancelled ||
        !queued.persisted ||
        saved.phase !== 'queued' ||
        saved.attachment ||
        !sendQueue.includes(queued)
      )
        return false;
      // Open the editor only after the hold is durable. Subsequent input can
      // checkpoint while the user types, without making either text sendable.
      const claim = mode === 'save' || saved.editText === undefined;
      if (claim) queued.claimed = true;
      try {
        if (mode === 'draft') {
          if (claim) await queueStore.write({ ...saved, editText: text });
          else await queueStore.checkpoint({ ...saved, editText: text });
          if (disposed || queued.cancelled) return false;
          entry.message.queuedDraft = saved.editText = text;
          return true;
        }
        const error = computerUseError(text, state);
        if (error) {
          entry.message.queueNotice = error;
          entry.message.queueNoticeTone = 'error';
          return false;
        }
        // Removing /feed must also remove the reply schema when the queue drains or reloads.
        let sendOptions = entry.sendOptions;
        if (sendOptions?.feedbackDraftId && feedbackCommandDraft(text) === undefined)
          sendOptions = { ...sendOptions, feedbackDraftId: undefined };
        // An edited message is no longer the user's original choice request.
        if (sendOptions?.workChoice && text !== saved.text)
          sendOptions = { ...sendOptions, workChoice: undefined };
        await queueStore.write({ ...saved, text, sendOptions, editText: undefined });
        if (disposed || queued.cancelled) return false;
        entry.message.queuedDraft = saved.editText = undefined;
        saved.sendOptions = entry.sendOptions = sendOptions;
        entry.text = entry.message.text = saved.text = text;
        onUserTextChanged(entry.message);
        entry.message.queueNotice = undefined;
        entry.message.retry = undefined;
        return true;
      } catch {
        entry.message.queueNotice = t('unableToSaveEditsTryAgain');
        entry.message.queueNoticeTone = 'error';
        return false;
      } finally {
        if (claim) queued.claimed = false;
        if (claim || entry.message.queueNotice) publish();
      }
    };
    entry.message.moveQueued = async (offset: number) => {
      const peers = sendQueue.filter(
        (item) => item.session === queued.session && item.saved.phase === 'queued' && !item.claimed,
      );
      const destination = Math.max(
        0,
        Math.min(peers.length - 1, peers.indexOf(queued) + (offset < 0 ? -1 : 1)),
      );
      await entry.message.reorderQueued?.(peers[destination]?.entry.message.id || '');
    };
    entry.message.reorderQueued = async (targetId: string) => {
      if (queued.claimed || saved.phase !== 'queued' || !sendQueue.includes(queued)) return;
      const current = sendQueue.indexOf(queued);
      const peers = sendQueue.filter(
        (item) => item.session === queued.session && item.saved.phase === 'queued' && !item.claimed,
      );
      const peerIndex = peers.indexOf(queued),
        destination = peers.findIndex((item) => item.entry.message.id === targetId);
      if (peerIndex < 0 || destination < 0) return;
      if (destination === peerIndex) return;
      const other = peers[destination];
      const movingDown = peerIndex < destination;
      sendQueue.splice(current, 1);
      const targetIndex = sendQueue.indexOf(other) + (movingDown ? 1 : 0);
      sendQueue.splice(targetIndex, 0, queued);
      // The composer derives its rows from state.items, so mirror the queue
      // order there while leaving history and other scenes untouched.
      const ordered = sendQueue
        .filter((item) => item.session === queued.session)
        .map((item) => item.entry.message);
      const sceneQueueItems = new Set<ChatItem>(ordered);
      let cursor = 0;
      state.items = state.items.map((item) =>
        sceneQueueItems.has(item) ? ordered[cursor++] : item,
      );
      try {
        await Promise.all(
          sendQueue.map((item, index) => {
            if (item.claimed || item.saved.phase !== 'queued') return;
            item.saved.order = index;
            return queueStore.write(item.saved);
          }),
        );
        entry.message.reorderFailed = false;
        publish();
        scheduleDrain();
      } catch {
        entry.message.reorderFailed = true;
        publish();
      }
    };
    entry.message.cancelQueued = async () => {
      if (
        queued.acknowledging ||
        (queued.claimed && (!saved.attachment || saved.phase === 'sending'))
      )
        return;
      // A durable draft already blocks delivery. Keep it editable if deletion fails.
      if (saved.editText === undefined) {
        queued.cancelled = true;
        queued.controller.abort();
      }
      queued.claimed = true;
      // An uncertain send can only be removed locally; it may already be accepted.
      if (saved.attachment?.messageId && saved.phase !== 'sending') {
        try {
          await new AttachmentMessages(attachmentRequest(saved.scene.sceneId)).update(
            saved.attachment.messageId,
            { delivery_status: 'cancelled' },
          );
        } catch {
          entry.message.queueNotice = t('canceledLocallyServerSyncPending');
        }
      }
      try {
        await queueStore.write(saved.id);
        entry.onQueued?.();
      } catch {
        queued.claimed = false;
        entry.message.queueNotice = t('unableToSaveCancellationTryAgain');
        entry.message.queueNoticeTone = 'error';
        publish();
        return;
      }
      const index = sendQueue.indexOf(queued);
      if (index < 0) return;
      detachQueued(queued);
      state.items = state.items.filter((item) => item !== entry.message);
      publish();
    };
    if (saved.pausedForReply) offerResume(queued);
    entry.message.interruptQueued = () => {
      submission = submission.then(async () => {
        if (
          disposed ||
          saved.editText !== undefined ||
          saved.pausedForReply ||
          queued.claimed ||
          !sendQueue.includes(queued) ||
          !queued.persisted ||
          saved.phase !== 'queued' ||
          saved.attachment
        )
          return;
        if ([...sessions.values()].some((other) => other !== target && busy(other))) return;
        queued.claimed = true;
        try {
          await checkpointSending(queued);
          if (
            disposed ||
            saved.pausedForReply ||
            [...sessions.values()].some((other) => other !== target && busy(other))
          ) {
            await queueStore.write(saved);
            return;
          }
          // An interrupt must not serialize later input behind its entire stream.
          void dispatchQueued(queued);
        } catch {
          entry.message.queueNotice = t('unableToSaveDeliveryStatusTry');
          entry.message.queueNoticeTone = 'error';
        } finally {
          queued.claimed = false;
          publish();
        }
      });
      return submission;
    };
    return queued;
  }
  function detachQueued(queued: QueuedSend, sent = false) {
    const index = sendQueue.indexOf(queued);
    if (index < 0) return false;
    sendQueue.splice(index, 1);
    if (!queued.saved.direct)
      queued.session.local.queued = Math.max(0, queued.session.local.queued - 1);
    // A confirmed echo can keep this same bubble for the rest of the session.
    // Release the queue closures and the separate preview copy of each upload.
    const { message } = queued.entry;
    message.reviewQueued = undefined;
    message.resendUnconfirmed = undefined;
    message.deliveryFailure = undefined;
    message.cancelQueued = undefined;
    message.interruptQueued = undefined;
    message.resumeQueued = undefined;
    message.queuedDraft = undefined;
    message.editQueued = undefined;
    message.moveQueued = undefined;
    message.reorderQueued = undefined;
    message.retry = undefined;
    message.retryLabel = undefined;
    message.queuedFileRecovery = undefined;
    for (const upload of message.attachmentUploads ?? []) {
      if (!sent || !upload.direct) delete upload.blob;
    }
    if (sent) {
      message.queued = false;
      message.queueNotice = undefined;
    }
    return true;
  }
  async function cachePreviews(
    saved: SavedSceneSend,
    cache: ReturnType<typeof historyCache>,
    message?: Message,
  ) {
    const images = imagePreviews(saved.files);
    const localNames = localDocumentNames(saved);
    if (!images.length && !localNames.length) return true;
    const ref = saved.attachment?.messageId ?? saved.attachment?.localRef ?? 'img_' + saved.id;
    // A retry after a history reset belongs to the original transcript.
    const previous =
      saved.previewEpoch !== undefined && saved.previewEpoch !== cache.epoch
        ? new HistoryCache(cacheScope, saved.previewEpoch)
        : undefined;
    const stored = await (previous ?? cache)
      .savePreviews(saved.scene.sceneId ?? '', ref, {
        images,
        ...(localNames.length && { localNames, documentSync: recoveryData(saved) }),
      })
      .catch(() => false);
    if (previous) {
      previous.close();
      return stored;
    }
    if (disposed || cache !== historyCache()) return stored;
    if (message && stored) {
      for (const upload of message.attachmentUploads ?? []) delete upload.blob;
    } else if (!stored) {
      const target =
        message ??
        state.items.find(
          (item): item is Message =>
            item.kind === 'message' &&
            item.role === 'user' &&
            item.sceneId === saved.scene.sceneId &&
            item.attachmentRef === ref &&
            !!item.historySeq,
        );
      if (target) {
        target.localDocumentNames = localNames;
        target.documentSync = recoveryData(saved);
        if (images.length)
          target.attachmentUploads = images.map(({ name, blob }) => ({
            name,
            blob,
            direct: true,
            mime: blob.type,
            size: blob.size,
          }));
        target.queueNotice = localNames.length
          ? t('unableToCacheAttachments')
          : t('unableToCacheImages');
      }
    }
    return stored;
  }

  function plainText(row: Pick<SavedSceneSend, 'text' | 'files' | 'sendOptions'>) {
    return (
      !row.files.length &&
      !row.sendOptions?.workDispatch &&
      !row.sendOptions?.workChoice &&
      !row.sendOptions?.uiAction &&
      !row.text.includes('beings://work/') &&
      !parseComposerCommands(row.text).commands.length
    );
  }

  function sendingAttempt(saved: SavedSceneSend, session: SceneSession) {
    // A cursor is a lower bound, never proof that a later row is this request.
    return {
      createdAt: Date.now(),
      error: undefined,
      historyFloor: { epoch: state.historyEpoch, seq: session.runtime.historyCursor() },
      queuedRef: plainText(saved) ? 'send_' + crypto.randomUUID() : undefined,
    };
  }

  async function checkpointSending({ saved, session }: QueuedSend) {
    const attempt = sendingAttempt(saved, session);
    await queueStore.write({ ...saved, ...attempt, phase: 'sending' });
    Object.assign(saved, attempt);
  }

  function offerCheck(queued: QueuedSend) {
    const { message } = queued.entry;
    const notice = queued.saved.attachment
      ? t('deliveryUnconfirmed')
      : t('checkHistoryBeforeRemoval');
    message.queueNotice = queued.saved.direct
      ? queued.saved.error || t('deliveryUnconfirmed')
      : notice;
    message.reviewQueued = async function check() {
      if (
        message.reviewQueued !== check ||
        queued.acknowledging ||
        !queueReady ||
        disposed ||
        queued.claimed ||
        queued.saved.phase !== 'sending' ||
        !sendQueue.includes(queued)
      )
        return;
      queued.claimed = true;
      message.resendUnconfirmed = undefined;
      publish();
      try {
        await queued.session.runtime.refreshHistory(queued.saved.historyFloor?.seq);
        if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
        if (queued.saved.attachment && restoredSendWasAccepted(queued))
          await reconcileAttachment(queued);
        else if (state.historyLoadFailed) message.queueNotice = t('queueCheckFailed');
        else if (queued.saved.direct && queued.saved.historyFloor?.epoch !== state.historyEpoch)
          message.queueNotice = t('sendHistoryChanged');
        else if (queued.saved.direct) {
          // Empty history is not a negative receipt. Only the user can attest
          // non-delivery, and even then we check again before writing a new attempt.
          message.queueNotice = t('receiptNotFound');
          offerRetry(queued, true);
        } else message.queueNotice = notice;
      } catch {
        message.queueNotice = t('queueCheckFailed');
      } finally {
        queued.claimed = false;
        publish();
      }
    };
  }

  async function acknowledge(
    queued: QueuedSend,
    { fromHistory, previews }: { fromHistory?: boolean; previews?: Promise<boolean> },
  ) {
    if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
    queued.acknowledging = true;
    const { message } = queued.entry;
    // Do not discard a queued Web photo until its independent preview commits.
    const stored = !previews || (await previews);
    if (!stored) {
      queued.saved.attachment = { delivery: 'accepted' };
      queued.saved.previewEpoch = queued.saved.historyFloor?.epoch;
    }
    try {
      await queueStore.write(stored ? queued.saved.id : queued.saved);
    } catch {
      if (disposed || !sendQueue.includes(queued)) return;
      // Keep the accepted copy read-only if local cleanup could not commit.
      message.retry = undefined;
      queued.acknowledging = false;
      if (!message.queued) detachQueued(queued, true);
      message.queueNotice = stored
        ? t('deliveryStatusHasNotSyncedCheck')
        : t('deliveredImageNotSaved');
      publish();
      return;
    }
    if (disposed || !detachQueued(queued, !message.queued)) return;
    if (!stored) message.queueNotice = t('deliveredImageNotSaved');
    if (fromHistory && queued.saved.direct) queued.session.runtime.clearSendError(message.id);
    if (message.queued || (fromHistory && queued.saved.direct && !message.historySeq))
      state.items = state.items.filter((item) => item !== message);
    publish();
  }

  function observeReceipts(rows: HistoryMessage[], homeSceneId?: string) {
    if (disposed || !sendQueue.length) return;
    // Check wire receipts before history merges local captions or gateway cards.
    for (const queued of sendQueue) {
      const { saved } = queued;
      const { attachment, historyFloor } = saved;
      if (
        !attachment ||
        !historyFloor ||
        historyFloor.epoch !== state.historyEpoch ||
        (saved.phase !== 'sending' && saved.phase !== 'failed') ||
        queued.attachmentReceipt
      )
        continue;
      const ref = attachment.messageId ?? attachment.localRef ?? 'img_' + saved.id;
      if (
        !rows.some(
          (row) =>
            row.role === 'user' &&
            row.scene_id === saved.scene.sceneId &&
            row.seq > historyFloor.seq &&
            (row.attachmentRef === ref ||
              (!row.attachmentRef &&
                !!attachment.messageId &&
                messageReferences(row.content).includes(ref))) &&
            (!attachment.localRef ||
              (attachment.submittedText !== undefined &&
                row.content.replace(/\r\n/g, '\n').trim() ===
                  attachment.submittedText.replace(/\r\n/g, '\n').trim())),
        )
      )
        continue;
      queued.attachmentReceipt = true;
      if (!queued.claimed && queueReady) void reconcileAttachment(queued).then(publish);
    }
    for (const row of rows) {
      if (!row.queuedRef) continue;
      const queued = sendQueue.find(
        ({ saved }) =>
          (saved.phase === 'sending' || saved.phase === 'failed') &&
          saved.queuedRef === row.queuedRef &&
          (saved.scene.sceneId ?? homeSceneId) === row.scene_id &&
          saved.historyFloor &&
          saved.historyFloor.epoch === state.historyEpoch &&
          row.seq > saved.historyFloor.seq,
      );
      if (queued) void acknowledge(queued, { fromHistory: true });
    }
  }

  async function dispatchQueued(queued: QueuedSend, onAdmission?: ChatSendOptions['onAdmission']) {
    const { entry, saved, session } = queued;
    saved.phase = 'sending';
    const { message } = entry;
    state.items = [...state.items.filter((item) => item !== message), message];
    if (saved.direct && (message.retry || message.reviewQueued))
      session.runtime.clearSendError(message.id);
    message.queued = false;
    message.createdAt = saved.createdAt;
    message.queueNotice = undefined;
    message.retry = undefined;
    message.reviewQueued = undefined;
    message.resendUnconfirmed = undefined;
    let rejected = false;
    let error: string | undefined;
    try {
      await session.runtime.send(entry.text, entry.files, {
        ...entry.sendOptions,
        queuedMessage: message,
        queuedRef: saved.queuedRef,
        onAdmission,
        queuedDelivery(...[status, detail]) {
          if (status === 'accepted') void acknowledge(queued, { previews: detail });
          else {
            rejected = status === 'rejected';
            error = detail;
          }
        },
      });
    } catch {
      // A lost response cannot authorize another POST.
    } finally {
      onAdmission?.(false);
    }
    if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
    if (saved.queuedRef && (rejected || (saved.direct && error))) {
      const failed: SavedSceneSend = {
        ...saved,
        phase: rejected ? 'failed' : 'sending',
        error: error || t('submissionRejected'),
        errorLocale: locale,
      };
      try {
        await queueStore.write(failed);
        saved.phase = failed.phase;
        saved.error = failed.error;
        saved.errorLocale = failed.errorLocale;
      } catch {
        // Without a durable rejection, only offer a history check.
      }
    }
    if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
    // A display echo may already own a history row. Preserve that row independently.
    if (message.historySeq) {
      const fresh = session.runtime.stageQueuedSend(entry.text, entry.files, entry.sendOptions);
      if (fresh) {
        detachQueued(queued);
        const restored = attachQueued(session, fresh, saved);
        sendQueue.sort(
          (a, b) => (a.saved.order ?? a.saved.createdAt) - (b.saved.order ?? b.saved.createdAt),
        );
        if (saved.phase === 'failed') {
          fresh.message.queueNotice = saved.error;
          offerRetry(restored);
        }
        publish();
        return;
      }
    }
    message.queued = !saved.direct;
    message.queueNotice =
      saved.error || (saved.direct ? t('deliveryUnconfirmed') : t('checkHistoryBeforeRemoval'));
    if (saved.phase === 'failed') offerRetry(queued);
    else offerCheck(queued);
    publish();
  }

  function restoredSendWasAccepted(queued: QueuedSend) {
    if (queued.saved.attachment && queued.saved.historyFloor)
      return queued.attachmentReceipt && queued.saved.historyFloor.epoch === state.historyEpoch;
    const messageId = queued.saved.attachment?.messageId;
    if (messageId)
      return state.items.some(
        (item) =>
          item.kind === 'message' &&
          item.role === 'user' &&
          item.historySeq &&
          item.sceneId === queued.saved.scene.sceneId &&
          attachmentIds(item).includes(messageId),
      );
    if (queued.saved.phase !== 'sending' && queued.saved.attachment?.delivery !== 'failed')
      return false;
    if (queued.saved.attachment?.localRef) {
      const { localRef, submittedText } = queued.saved.attachment;
      if (submittedText === undefined) return false;
      return state.items.some(
        (item) =>
          item.kind === 'message' &&
          item.role === 'user' &&
          item.historySeq &&
          item.sceneId === queued.saved.scene.sceneId &&
          item.attachmentRef === localRef &&
          item.text.replace(/\r\n/g, '\n').trim() === submittedText.replace(/\r\n/g, '\n').trim(),
      );
    }
    if (queued.saved.attachment || queued.entry.message.attachmentRef)
      return state.items.some(
        (item) =>
          item.kind === 'message' &&
          item.role === 'user' &&
          item.historySeq &&
          item.sceneId === queued.saved.scene.sceneId &&
          item.imageSource !== 'caption' &&
          item.attachmentRef === 'img_' + queued.saved.id,
      );
    return false;
  }
  // Presentation also includes completed delegated tasks awaiting a summary.
  // Only runtime ownership can block sending; those ledger rows hold no stream.
  const busy = (session: SceneSession) => session.runtime.isBusy();
  async function queuedSave(next: QueuedSend) {
    if (next.cancelled) throw new DOMException(t('attachmentSendCanceled'), 'AbortError');
    await queueStore.write(next.saved);
  }
  function scheduleDrain() {
    if (
      disposed ||
      !queueReady ||
      drainTimer ||
      drainScheduled ||
      dispatching ||
      !sendQueue.some(holdsQueue)
    )
      return;
    drainScheduled = true;
    queueMicrotask(async () => {
      drainScheduled = false;
      if (disposed || dispatching || [...sessions.values()].some(busy)) {
        retryDrain();
        return;
      }
      const next = sendQueue.find(holdsQueue);
      if (
        !next ||
        next.saved.pausedForReply ||
        next.saved.editText !== undefined ||
        next.claimed ||
        next.cancelled ||
        next.session.local.stopping ||
        ['sending', 'failed'].includes(next.saved.phase) ||
        !next.persisted
      )
        return;
      next.claimed = true;
      dispatching = true;
      publish();
      try {
        // Refresh can erase local activity flags; check the actual breath first.
        const observation =
          next.saved.attachment && navigator.onLine === false
            ? undefined
            : await requestActive().catch(() => undefined);
        const active = observation?.active;
        if (!observation)
          next.entry.message.queueNotice ??= next.saved.attachment
            ? t('attachmentWaiting')
            : t('waitingForConnectionOrLocalStorage');
        if (
          !observation ||
          next.saved.pausedForReply ||
          (active && !active.finished && (!active.origin || active.origin === 'human')) ||
          disposed ||
          next.cancelled ||
          [...sessions.values()].some(busy)
        ) {
          retryDrain();
          return;
        }
        next.entry.message.queueNotice = undefined;
        const transfer = next.saved.attachment;
        if (transfer) {
          next.saved.phase = 'preparing';
          publish();
          if (state.desktop) {
            const missing = await unreadableDocuments(next.saved.files);
            if (disposed || next.cancelled) return;
            if (missing.length) {
              next.saved.unreadableFiles = missing;
              throw new Error(
                t('queuedFileUnreadable', { name: next.saved.files[missing[0]].name }),
              );
            }
          }
          await queuedSave(next);
          const request = attachmentRequest(next.saved.scene.sceneId, next.controller.signal);
          const views = new AttachmentMessages(request);
          const save = () => queuedSave(next);
          const checkConnection = async () => {
            if (navigator.onLine === false || !(await requestActive().catch(() => undefined)))
              throw new AttachmentOffline();
          };
          const show = (view: AttachmentMessage) => {
            if (disposed) return;
            state.items = state.items.filter(
              (item) => item === next.entry.message || item.id !== 'attachment-' + view.message_id,
            );
            messageViews.remember(view);
            next.entry.message.attachmentViews = [view];
            next.entry.message.attachmentEndpoint = attachmentEndpoint;
            publish();
          };
          // Already uploaded files belong to the pre-upgrade gateway transaction.
          const images = next.saved.files.filter(directImage);
          const files = next.saved.files.filter((file) => !directImage(file));
          if (inlineBytes(images, true) > MAX_CHAT_REQUEST_BYTES)
            throw new Error(
              t('chatRequestTooLarge', { value: MAX_CHAT_REQUEST_BYTES / 1024 / 1024 }),
            );
          const context = files.length
            ? await prepareAttachments({
                key: next.saved.id,
                text: next.saved.text,
                files,
                imageCount: images.length,
                localFallback: state.desktop,
                checkConnection,
                sceneId: next.saved.scene.sceneId!,
                sceneLabel: next.saved.scene.sceneLabel,
                transfer,
                request,
                signal: next.controller.signal,
                save,
                show,
                progress: (file, value) => {
                  next.entry.message.attachmentUploads![next.saved.files.indexOf(file)].progress =
                    value;
                  publish();
                },
              })
            : { client_ref: 'img_' + next.saved.id, attachment_sources: [], guide: '' };
          const encoded: Attachment[] = [];
          for (const image of images)
            encoded.push(await encodeImage(image, next.controller.signal));
          if (disposed || next.cancelled) return;
          if (navigator.onLine === false) throw new AttachmentOffline();
          // Another scene can start while parsing. Retain the prepared identifiers and wait.
          if ([...sessions.values()].some(busy)) {
            next.saved.phase = 'queued';
            await save();
            retryDrain();
            return;
          }
          // Place the user bubble before send creates the wait/run row. Moving
          // it on acknowledgement would leave that row under the last reply.
          state.items = [
            ...state.items.filter((item) => item !== next.entry.message),
            next.entry.message,
          ];
          const cache = historyCache();
          let previewsStored = true;
          // The guide alone is not a message. Reuse the file-only bubble's
          // summary unless Web sends its own parsed attachment envelope.
          const text =
            next.entry.text ||
            (files.length && (state.desktop || !context.guide) ? next.entry.message.text : '');
          const names = localDocumentNames(next.saved);
          const hasPreviews = images.length > 0 || names.length > 0;
          if (names.length) {
            next.entry.message.localDocumentNames = names;
            next.entry.message.documentSync = recoveryData(next.saved);
          }
          if (hasPreviews || transfer.localRef)
            next.entry.message.attachmentRef = context.client_ref;
          if (transfer.localRef) {
            next.entry.message.text = text;
            onUserTextChanged(next.entry.message);
          }
          await next.session.runtime.send(text, encoded, {
            ...next.entry.sendOptions,
            queuedMessage: next.entry.message,
            attachmentContext: context,
            attachmentDelivery: async (status, rejection) => {
              // The wire echo may arrive before the POST returns an error.
              if (status !== 'sending' && next.attachmentReceipt && restoredSendWasAccepted(next))
                status = 'accepted';
              transfer.rejectionStatus = status === 'failed' ? rejection?.status : undefined;
              if (status === 'sending') {
                next.controller.signal.throwIfAborted();
                next.saved.phase = 'sending';
                if (hasPreviews) next.saved.previewEpoch = cache.epoch;
                transfer.delivery = 'sending';
                transfer.unsentAfterDisconnect = undefined;
                transfer.submittedText = text.trim();
                next.saved.historyFloor = {
                  epoch: state.historyEpoch,
                  seq: next.session.runtime.historyCursor(),
                };
                try {
                  await save();
                } catch {
                  transfer.delivery = 'pending';
                  throw new Error(t('unableToSaveDeliveryStatusTry'));
                }
                if (transfer.messageId) {
                  // Once the local sending checkpoint is durable, a gateway
                  // metadata outage must not prevent the single Heart POST.
                  const view = await views
                    .update(transfer.messageId, { delivery_status: 'sending' })
                    .catch(async (error) => {
                      if (!state.desktop) throw error;
                      await checkConnection();
                    });
                  next.controller.signal.throwIfAborted();
                  if (view) show(view);
                  if (view?.delivery_status === 'accepted') {
                    transfer.delivery = 'unknown';
                    throw new Error(t('deliveryUnconfirmed'));
                  }
                }
                if (navigator.onLine === false) throw new AttachmentOffline();
                next.entry.message.queued = false;
              } else {
                transfer.delivery = status;
                if (status === 'accepted') detachQueued(next, true);
                else if (status === 'unknown') {
                  next.entry.message.queued = true;
                  offerCheck(next);
                } else {
                  next.saved.phase = 'failed';
                  next.saved.error = rejection?.reason;
                  next.saved.errorLocale = locale;
                  next.entry.message.queued = true;
                  next.entry.message.queueNotice = rejection?.reason;
                }
                publish();
                try {
                  await save();
                } catch {
                  next.entry.message.queueNotice = t('deliveryStatusHasNotSyncedCheck');
                }
                if (hasPreviews && status !== 'failed')
                  previewsStored = await cachePreviews(next.saved, cache, next.entry.message);
                const messageId = transfer.messageId;
                if (!messageId) return;
                // The Heart response owns the reply stream. A slow attachment
                // status write must not block reading SSE or starting catch-up.
                const sync = views.update(messageId, { delivery_status: status }).then(show, () => {
                  if (disposed) return;
                  if (state.desktop && status === 'accepted') {
                    const view = next.entry.message.attachmentViews?.[0];
                    show(
                      view
                        ? { ...view, delivery_status: status }
                        : acceptedAttachmentView(next.saved, messageId),
                    );
                    return;
                  }
                  next.entry.message.queueNotice = t('deliveryStatusHasNotSyncedCheck');
                  publish();
                });
                if (status !== 'accepted') await sync;
              }
            },
          });
          if (disposed) return;
          if (next.attachmentReceipt && restoredSendWasAccepted(next) && sendQueue.includes(next)) {
            await reconcileAttachment(next);
          } else if (transfer.delivery === 'failed') {
            next.entry.message.queueNotice = next.saved.error || t('submissionRejected');
            offerRetry(next);
          } else if (transfer.delivery === 'accepted') {
            if (previewsStored) await queueStore.write(next.saved.id);
          } else if (transfer.delivery === 'unknown' || transfer.delivery === 'sending') {
            next.entry.message.queued = true;
            offerCheck(next);
          } else {
            throw new Error(t('attachmentProcessingFailed'));
          }
          return;
        }
        await checkpointSending(next);
        if (disposed || next.saved.pausedForReply || [...sessions.values()].some(busy)) {
          // Storage yields to other submissions. Recheck ownership before send
          // and restore the retryable row if another turn or disposal won.
          next.saved.phase = 'queued';
          try {
            await queueStore.write(next.saved);
          } catch {
            /* The next load keeps the conservative sending row. */
          }
          retryDrain();
          return;
        }
        await dispatchQueued(next);
      } catch (error) {
        if (next.saved.attachment && !disposed && !next.cancelled) {
          if (error instanceof AttachmentOffline) {
            // A gateway "sending" write may have committed before we lost
            // connectivity. Only this pre-POST interruption can resume it.
            if (next.saved.phase === 'sending' && next.saved.attachment.messageId)
              next.saved.attachment.unsentAfterDisconnect = true;
            next.saved.phase = 'queued';
            next.saved.attachment.delivery = 'pending';
            next.saved.historyFloor = undefined;
            next.entry.message.queued = true;
            await queuedSave(next).catch(() => {});
            next.entry.message.queueNotice = t('uploadInterrupted');
            retryDrain();
            return;
          }
          next.saved.phase =
            next.saved.attachment.delivery === 'sending' ||
            next.saved.attachment.delivery === 'unknown'
              ? 'sending'
              : 'failed';
          next.saved.error = error instanceof Error ? error.message : undefined;
          next.saved.errorLocale = locale;
          try {
            await queueStore.write(next.saved);
          } catch {
            /* Keep existing conservative checkpoint. */
          }
          next.entry.message.queueNotice = next.saved.error || t('attachmentProcessingFailed');

          if (next.saved.phase === 'failed') offerRetry(next);
          else offerCheck(next);
        } else if (sendQueue.includes(next)) {
          next.entry.message.queueNotice = t('waitingForConnectionOrLocalStorage');
          next.entry.message.queueNoticeTone = 'neutral';
          retryDrain();
        }
      } finally {
        next.claimed = false;
        dispatching = false;
        if (disposed) closeQueueStore();
        publish();
      }
    });
  }

  async function restore(sessionFor: (scene: MessageScene) => SceneSession) {
    const saved = await queueStore.read();
    if (disposed) return;
    for (const row of saved) {
      // Never put an acknowledged upload back in the dispatch queue.
      if (row.attachment?.delivery === 'accepted') {
        if (row.phase === 'sending') {
          acceptedPreviews.push(row);
          continue;
        }
        // Older clients also saved the gateway's status during preparation.
        row.attachment.delivery = 'unknown';
        row.phase = 'sending';
      }
      const target = sessionFor(row.scene);
      let text = row.text;
      if (!row.commandVersion) {
        const { prefix, rest } = parseComposerCommands(text, 'legacy-queue');
        text = prefix.replace(/\/computer(?=\s|$)/giu, '/cloud') + rest;
        // Never migrate the persisted text of a previous attempt.
        if (row.phase !== 'sending') {
          row.text = text;
          row.commandVersion = 2;
        }
      }
      // An IndexedDB copy cannot attest that a previously missing original
      // is back. A local-only fallback needs a new selection after restart.
      for (const index of row.unreadableFiles ?? []) delete row.files[index].blob;
      const entry = target.runtime.stageQueuedSend(text, row.files, row.sendOptions);

      if (!entry) continue;
      // Older queues stored picker order. Keep preview and upload indexes together.
      if (row.attachment) row.files = entry.files;
      entry.message.createdAt = row.createdAt;
      if (row.phase === 'sending' && row.text) entry.message.text = row.text;
      if (row.attachment?.messageId) {
        try {
          entry.message.attachmentViews = [await messageViews.get(row.attachment.messageId, true)];
        } catch {
          /* Retain row for retry. */
        }
      }

      if (disposed) return;
      if (row.phase === 'preparing') row.phase = 'queued';
      const queued = attachQueued(target, entry, row);
      if (row.phase === 'failed') {
        // Give current-language recovery guidance while preserving the original diagnostic.
        entry.message.queueNotice = row.queuedRef
          ? row.error || t('submissionRejected')
          : row.error && row.errorLocale && row.errorLocale !== locale
            ? t('queueAttachmentDiagnostic', { detail: row.error })
            : row.error || t('queueAttachmentFailed');

        offerRetry(queued);
      }
    }
  }

  async function reconcileAttachment(queued: QueuedSend) {
    if (disposed || queued.acknowledging || !sendQueue.includes(queued)) return;
    queued.acknowledging = true;
    // A reload can interrupt the POST after Heart accepted it but before
    // the preview was committed. Recover it from the durable outbox first.
    let stored = true;
    if (queued.saved.files.some(directImage) || localDocumentNames(queued.saved).length) {
      queued.saved.attachment = { ...queued.saved.attachment, delivery: 'accepted' };
      stored = await cachePreviews(queued.saved, historyCache());
      if (disposed) return;
    }
    detachQueued(queued, true);
    state.items = state.items.filter(
      (item) => item !== queued.entry.message || (item.kind === 'message' && !!item.historySeq),
    );
    try {
      await queueStore.write(stored ? queued.saved.id : queued.saved);
    } catch {
      /* Reconciliation will retry after the next load. */
    }
  }

  async function reconcile(source: 'startup' | 'attachments') {
    if (source === 'startup') {
      for (const saved of acceptedPreviews.splice(0)) {
        const stored = await cachePreviews(saved, historyCache());
        if (disposed) return;
        if (stored) await queueStore.write(saved.id).catch(() => {});
      }
    }
    for (const queued of [...sendQueue]) {
      if (source === 'attachments' && (!queued.saved.attachment || queued.claimed)) continue;
      const { message } = queued.entry;
      if (source === 'startup' && message.documentSync && message.attachmentRef) {
        const previews = await historyCache()
          .readPreviews(message.sceneId ?? '', message.attachmentRef)
          .catch(() => undefined);
        if (disposed) return;
        if (previews?.documentSync?.key === message.documentSync.key)
          message.documentSync = previews.documentSync;
      }
      if (!restoredSendWasAccepted(queued)) continue;
      await reconcileAttachment(queued);
    }

    if (source === 'startup') {
      queueReady = true;
      // An earlier poll may have advanced past a row before its reference arrived.
      const pending = sendQueue.filter(
        ({ saved }) =>
          saved.phase === 'sending' &&
          saved.attachment &&
          saved.historyFloor &&
          saved.historyFloor.epoch === state.historyEpoch,
      );
      if (pending.length)
        void pending[0].session.runtime.refreshHistory(
          Math.min(...pending.map(({ saved }) => saved.historyFloor!.seq)),
        );
    }
  }

  function send(
    target: SceneSession,
    ...[text, override, options]: Parameters<ChatRuntime['send']>
  ) {
    const intelligentUI =
      options?.intelligentUI ?? (state.intelligentUIEnabled && state.intelligentUIForMessage);
    const captureUI =
      intelligentUI || options?.uiAction || parseComposerCommands(text).commands.includes('ui');
    const sendOptions: ChatSendOptions = {
      intelligentUI,
      uiSnapshot: captureUI
        ? (state.intelligentUISnapshots?.[target.local.currentScene.sceneId || 'global'] ?? '')
        : '',
      ...options,
    };
    let onAdmission = sendOptions.onAdmission;
    const reportAdmission = (accepted: boolean) => {
      const notify = onAdmission;
      onAdmission = undefined;
      notify?.(accepted);
    };
    if (onAdmission) sendOptions.onAdmission = reportAdmission;
    const dispatch = () => {
      const sending = target.runtime.send(text, override, sendOptions);
      if (sendOptions.onAdmission) {
        const finishUnaccepted = () => reportAdmission(false);
        void Promise.resolve(sending).then(finishUnaccepted, finishUnaccepted);
      }
    };
    // Detach structured UI values now, before any queued asynchronous work.
    if (sendOptions.uiAction) sendOptions.uiAction = structuredClone(sendOptions.uiAction);
    const sendSnapshot = Array.isArray(override) ? null : target.runtime.captureSendSnapshot();
    // Serialize only capture/dispatch decisions, never wait for a breath here.
    submission = submission.then(async () => {
      const prepared = await target.runtime.prepareSend(override, sendSnapshot);
      if (!prepared || disposed) {
        reportAdmission(false);
        return;
      }
      const othersBusy = [...sessions.values()].some((other) => other !== target && busy(other));
      const files = Array.isArray(override) ? override : sendSnapshot?.files || [];
      const hasAttachments = gatewayAttachments && files.length > 0;
      if (hasAttachments && !target.local.currentScene.sceneId) {
        dispatch();
        return;
      }
      const enqueue =
        sendOptions.workDispatch ||
        hasAttachments ||
        othersBusy ||
        (sendOptions.mode !== 'interrupt' && (sendQueue.some(holdsQueue) || busy(target)));
      // Never persist a direct message under a shared origin. Browsers
      // without IndexedDB keep the tab-local draft recovery path.
      const direct =
        !enqueue &&
        queueReady &&
        (state.desktop || typeof indexedDB !== 'undefined') &&
        !!(state.params.get('chat_cache_scope') || state.params.get('history_scope')) &&
        !!(target.local.currentScene.sceneId || state.params.has('home_session')) &&
        !sendOptions.preserveComposer &&
        !sendOptions.feedbackDraftId &&
        plainText({ text, files, sendOptions });
      if (enqueue || direct) {
        const entry = target.runtime.stageQueuedSend(text, override, sendOptions);
        if (!entry) {
          reportAdmission(false);
          return;
        }
        const tail = sendQueue.at(-1)?.saved;
        const saved: SavedSceneSend = {
          id: crypto.randomUUID(),
          endpoint: queueStore.endpoint,
          scene: { ...target.local.currentScene },
          text: entry.text,
          commandVersion: 2,
          files: entry.files,
          createdAt: entry.message.createdAt || Date.now(),
          order: (tail?.order ?? tail?.createdAt ?? -1) + 1,
          phase: 'queued',
          sendOptions: entry.sendOptions,
          ...(hasAttachments ? { attachment: { delivery: 'pending' } } : {}),
        };
        if (direct) {
          saved.direct = true;
          saved.phase = 'sending';
          Object.assign(saved, sendingAttempt(saved, target));
        }
        const queued = attachQueued(target, entry, saved, false);
        const persist = async () => {
          if (disposed || queued.claimed || queued.cancelled || queued.persisted) return;
          queued.claimed = true;
          publish();
          try {
            await queueStore.create(saved);
            entry.onQueued?.();
            if (state.desktop && saved.attachment) await saveSources(queued, saved.files);
            if (disposed || queued.cancelled) return;
            queued.persisted = true;
            entry.message.queueNotice = undefined;
            entry.message.retry = undefined;
            if (direct) void dispatchQueued(queued, sendOptions.onAdmission);
          } catch {
            entry.message.queueNotice = t('queuedMessageNotSavedRetryBefore');
            entry.message.queueNoticeTone = 'error';
            entry.message.retryLabel = t('retrySavingQueuedMessage');
            entry.message.retry = persist;
          } finally {
            queued.claimed = false;
            publish();
          }
        };
        await persist();
        if (onAdmission && sendOptions.preserveComposer && !queued.persisted) {
          detachQueued(queued);
          state.items = state.items.filter((item) => item !== entry.message);
        }
        if (!direct || !queued.persisted) reportAdmission(queued.persisted);
        publish();
      } else {
        dispatch();
      }
    });
    return submission;
  }
  function preparingMessage(target: SceneSession) {
    return sendQueue.find(
      (next) => next.session === target && next.saved.phase === 'preparing' && !next.cancelled,
    )?.entry.message;
  }

  return {
    // Keep the next unsent question in the durable outbox. The user can
    // still edit, explicitly resume or cancel it, including after restart.
    pauseQueue() {
      // A late 202 can settle the reply before its sending row finishes deletion.
      // Pause the next unsent question even while that receipt is being committed.
      const next = sendQueue.find((row) => row.saved.phase === 'queued');
      if (!next || next.saved.pausedForReply) return;
      next.saved.pausedForReply = true;
      offerResume(next);
      const claim = !next.claimed;
      if (claim) next.claimed = true;
      void queueStore
        .write(next.saved)
        .catch(() => {
          next.entry.message.queueNotice = t('unableToSaveDeliveryStatusTry');
          next.entry.message.queueNoticeTone = 'error';
        })
        .finally(() => {
          if (claim) next.claimed = false;
          publish();
        });
    },
    restore,
    observeReceipts,
    reconcile,
    send,
    preparingMessage,
    scheduleDrain,
    get ready() {
      return queueReady;
    },
    counts() {
      const counts: Record<string, SceneOutbox> = Object.create(null);
      for (const { session, saved } of sendQueue) {
        const id = session.local.currentScene.sceneId;
        if (!id || saved.direct) continue;
        const count = (counts[id] ??= { queued: 0, failed: 0 });
        if (saved.phase === 'failed') count.failed++;
        else count.queued++;
      }
      return counts;
    },
    updateQueueState(selected: SceneSession) {
      for (const queued of sendQueue) {
        const { saved, entry, claimed, persisted } = queued;
        entry.message.queuePhase = saved.phase;
        if (saved.direct) entry.message.deliveryFailure = saved.error;
        if (saved.pausedForReply && !entry.message.queueNotice)
          entry.message.queueNotice = t('queuePausedForReply');
        entry.message.queueHttpStatus =
          saved.phase === 'failed' ? saved.attachment?.rejectionStatus : undefined;
        entry.message.queueBusy =
          claimed || !!queued.acknowledging || (!!saved.direct && !queueReady);
        entry.message.canInterruptQueued =
          !saved.pausedForReply &&
          persisted &&
          !claimed &&
          saved.phase === 'queued' &&
          saved.editText === undefined &&
          !saved.attachment;
      }

      state.attachmentPending = !!preparingMessage(selected);
      state.sendWillQueue = sendQueue.some(holdsQueue) || [...sessions.values()].some(busy);
      state.canInterruptQueue = ![...sessions.values()].some(
        (session) => session !== selected && busy(session),
      );
    },
    dispose() {
      disposed = true;
      clearTimeout(drainTimer);
      for (const queued of [...sendQueue]) {
        queued.controller.abort();
        detachQueued(queued);
      }
      state.queued = 0;
      if (!dispatching) closeQueueStore();
    },
  };
}
