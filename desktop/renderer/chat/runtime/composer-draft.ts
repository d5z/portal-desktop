import { hasBrowserAttachments } from '../../shared/services/attachment-transport';
import { chatImageMime, inlineBytes, MAX_CHAT_REQUEST_BYTES } from '../../../shared/chat/content';
import { fitsInlineGuide } from '../../../shared/chat/guide';
import { composerGuide, feedbackGuide } from '../services/composer-command-context';
import { parseComposerCommands } from '../models/composer-commands';
import { formatTime } from '../history/reconcile';
import { t } from '../../locales/chat-runtime';
import type {
  Attachment,
  PendingAttachment,
  ChatSendOptions,
  Message,
  ChatState,
} from '../models/chat';
import { pendingFolders, registerAttachmentSource } from '../attachments/services/source';
import {
  MAX_ATTACHMENT_BYTES,
  LEGACY_WEB_ATTACHMENT_BYTES,
} from '../../../shared/files/attachments';

type SendSnapshot = { draft: string; files: Attachment[] };

export function computerUseError(text: string, state: ChatState) {
  const { commands, rest } = parseComposerCommands(text);
  if (!commands.includes('computer-use')) return;
  if (!state.desktop || state.params.has('home_session')) return t('computerUseUnavailable');
  if (commands.includes('cloud')) return t('computerUseConflict');
  if (!rest.trim()) return t('computerUseTaskRequired');
}

export function createComposerDraft(
  state: ChatState,
  lifetime: AbortSignal,
  nextId: () => number,
  updateSendButton: () => void,
  addMessage: (role: 'system', message: string) => void,
) {
  const pendingFiles: PendingAttachment[] = [];
  const pendingFileReads = new Set<Promise<void>>();

  // Unconfirmed text belongs to this tab and scene, never to history or the dispatch queue.
  const scope = state.params.get('chat_cache_scope') || state.params.get('history_scope');
  const key =
    !state.desktop && scope
      ? 'beings:timeout-draft:' + JSON.stringify([scope, state.currentScene.sceneId])
      : undefined;
  const composer = state.composer;
  function saveRecovery(text: string) {
    if (!key) return;
    try {
      if (text) sessionStorage.setItem(key, text);
      else sessionStorage.removeItem(key);
    } catch {
      // The live composer still works when browser storage is unavailable.
    }
  }
  if (key && !composer.text) {
    try {
      composer.text = sessionStorage.getItem(key) || '';
      if (composer.text) composer.saveRecovery = saveRecovery;
    } catch {
      // Storage may be blocked.
    }
  }

  function recoverTimeout(text: string) {
    if (!key || !text.trim()) return;
    saveRecovery(text);
    if (!composer.text) {
      composer.text = text;
      composer.saveRecovery = saveRecovery;
    }
    return () => {
      if (composer.saveRecovery === saveRecovery) {
        if (composer.text === text) state.draft = '';
      } else saveRecovery('');
    };
  }

  function releasePreviews() {
    for (const file of pendingFiles) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
  }
  lifetime.addEventListener('abort', releasePreviews, { once: true });

  function handleFiles(fileList: Iterable<File>) {
    for (const file of fileList) {
      if (pendingFiles.length >= 100) {
        addMessage('system', t('upTo100AttachmentsPerMessage'));
        break;
      }
      if (!file.size) {
        addMessage('system', t('emptyFile', { name: file.name }));
        continue;
      }
      const gateway =
        (state.desktop && !state.params.has('home_session')) || hasBrowserAttachments('write');
      const maxBytes = gateway ? MAX_ATTACHMENT_BYTES : LEGACY_WEB_ATTACHMENT_BYTES;
      if (file.size > maxBytes) {
        addMessage(
          'system',
          t('attachmentLimit', { value: maxBytes / 1024 / 1024, name: file.name }),
        );
        continue;
      }
      if (inlineBytes([...pendingFiles, file], gateway) > MAX_CHAT_REQUEST_BYTES) {
        addMessage(
          'system',
          t('chatRequestTooLarge', { value: MAX_CHAT_REQUEST_BYTES / 1024 / 1024 }),
        );
        continue;
      }
      if (gateway && !chatImageMime.test(file.type)) {
        const pending: PendingAttachment = {
          draftId: nextId(),
          name: file.name,
          type: file.type,
          size: file.size,
          base64: '',
          blob: file,
        };
        if (state.desktop) {
          const folder = state.host && window.beings.attachmentFolderName?.(file);
          if (folder) pendingFolders.set(file, folder);
          const reading = (
            state.host
              ? (window.beings.registerAttachmentSource?.(file) ?? Promise.resolve(undefined))
              : registerAttachmentSource(file)
          )
            .then((token) => {
              pending.sourceToken = token ?? undefined;
              if (!state.host && !lifetime.aborted && pendingFiles.includes(pending)) {
                renderPendingFiles();
              }
            })
            .catch(() => {});
          pendingFileReads.add(reading);
          void reading.finally(() => pendingFileReads.delete(reading));
        }
        pendingFiles.push(pending);
        renderPendingFiles();
        continue;
      }
      const pending: PendingAttachment = {
        draftId: nextId(),
        name: file.name,
        type: file.type,
        size: file.size,
        base64: '',
        blob: file,
        loading: true,
      };
      pendingFiles.push(pending);
      renderPendingFiles();
      const reader = new FileReader();
      let fail = () => {};
      const reading = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        reader.onload = () => {
          if (!lifetime.aborted && pendingFiles.includes(pending)) {
            if (reader.result instanceof ArrayBuffer) {
              // IndexedDB can keep a File tied to its source path. Snapshot the actual
              // bytes so queued sends and previews survive moving the original.
              pending.blob = new Blob([reader.result], { type: file.type });
              pending.previewUrl = URL.createObjectURL(pending.blob);
            } else if (reader.result) {
              pending.base64 = reader.result.split(',')[1] || reader.result;
            }
            pending.loading = false;
            renderPendingFiles();
          }
          finish();
        };
        fail = () => {
          if (!lifetime.aborted) {
            const index = pendingFiles.indexOf(pending);
            if (index >= 0) pendingFiles.splice(index, 1);
            renderPendingFiles();
            addMessage('system', t('attachmentReadError', { name: file.name }));
          }
          finish();
        };
        reader.onerror = fail;
        reader.onabort = finish;
      });
      pendingFileReads.add(reading);
      const abort = () => reader.abort();
      lifetime.addEventListener('abort', abort, { once: true });
      void reading.finally(() => {
        lifetime.removeEventListener('abort', abort);
        pendingFileReads.delete(reading);
      });
      try {
        if (gateway) reader.readAsArrayBuffer(file);
        else reader.readAsDataURL(file);
      } catch {
        fail();
      }
    }
  }
  async function prepareSend(filesOverride?: Attachment[] | null, snapshot?: SendSnapshot | null) {
    if (Array.isArray(filesOverride)) return true;
    const draftBeforeRead = snapshot?.draft ?? state.draft;
    const filesBeforeRead = snapshot?.files ?? [...pendingFiles];
    while (pendingFileReads.size) await Promise.allSettled([...pendingFileReads]);
    if (
      state.draft !== draftBeforeRead ||
      pendingFiles.length !== filesBeforeRead.length ||
      filesBeforeRead.some((file, index) => pendingFiles[index] !== file)
    ) {
      addMessage('system', t('draftChanged'));
      return false;
    }
    return true;
  }
  function renderPendingFiles() {
    state.files = [...pendingFiles];
    updateSendButton();
  }
  function removePending(idx: number) {
    const [removed] = pendingFiles.splice(idx, 1);
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    renderPendingFiles();
  }

  function clearComposer() {
    state.draft = '';
    state.composer.intelligentUI = false;
    releasePreviews();
    pendingFiles.length = 0;
    renderPendingFiles();
  }

  function stageQueuedSend(
    text: string,
    filesOverride: Attachment[] | null = null,
    sendOptions: ChatSendOptions = {},
  ) {
    if (requestGuide(text, sendOptions) === null) return null;
    const msg = (text || '').trim();
    const files = Array.isArray(filesOverride) ? [...filesOverride] : [...pendingFiles];
    if (!msg && !files.length) return null;
    // An unsent draft must not change the active turn's grouping or run position.
    const message: Message = {
      ...state.currentScene,
      kind: 'message',
      id: `message-${nextId()}`,
      turnId: `turn-${nextId()}`,
      role: 'user',
      attachmentOnly: !msg,
      text:
        msg ||
        t('attachmentNames', {
          length: files.length,
          value: files.map((f) => f.name).join(', '),
        }),
      streaming: false,
      timestamp: formatTime(),
      createdAt: Date.now(),
      label: 'you',
      consecutive: false,
      queued: true,
    };
    state.items.push(message);
    const entry = {
      text: state.desktop || files.length ? msg : text,
      files,
      message,
      sendOptions: {
        feedbackDraftId: sendOptions.feedbackDraftId,
        intelligentUI:
          sendOptions.intelligentUI ??
          (state.intelligentUIEnabled && state.intelligentUIForMessage),
        uiAction: sendOptions.uiAction,
        uiSnapshot:
          sendOptions.uiSnapshot ??
          state.intelligentUISnapshots?.[state.currentScene.sceneId || 'global'],
        workDispatch: sendOptions.workDispatch,
        workChoice: sendOptions.workChoice,
        themeDraftPrompt:
          sendOptions.themeDraftPrompt ??
          (filesOverride ? undefined : state.composer.themeDraftPrompt),
      },
    };
    if (!Array.isArray(filesOverride) && !sendOptions.preserveComposer) clearComposer();
    return entry;
  }
  function requestGuide(
    text: string,
    sendOptions: ChatSendOptions,
    sceneId = state.currentScene.sceneId,
  ) {
    try {
      if (sendOptions.feedbackDraftId) return feedbackGuide;
      if (sendOptions.workChoice) return sendOptions.workChoice;
      const error = computerUseError(text, state);
      if (error) {
        addMessage('system', error);
        return null;
      }
      const guide = composerGuide(
        text,
        !!sendOptions.uiAction ||
          (!!state.intelligentUIEnabled &&
            (sendOptions.intelligentUI ?? state.intelligentUIForMessage)),
        sendOptions.uiSnapshot ?? state.intelligentUISnapshots?.[sceneId || 'global'],
        sendOptions.uiAction,
        sceneId,
        sendOptions.workDispatch,
        state.visibleWorkCommand,
        state.desktopThemeContext,
        sendOptions.themeDraftPrompt ?? state.composer.themeDraftPrompt,
        state.workSplits?.sceneId === sceneId && !!state.workSplits?.progress?.targets.length,
      );
      if ((!state.desktop || state.params.has('home_session')) && !fitsInlineGuide(guide)) {
        addMessage('system', t('guideTooLong'));
        return null;
      }
      return guide;
    } catch (error) {
      addMessage('system', error instanceof Error ? error.message : t('invalidInterfaceContext'));
      return null;
    }
  }

  return {
    recoverTimeout,
    stageQueuedSend,
    requestGuide,
    handleFiles,
    removePending,
    clearComposer,
    prepareSend,
    get reading() {
      return pendingFileReads.size > 0;
    },
    snapshot: () => [...pendingFiles],
  };
}
