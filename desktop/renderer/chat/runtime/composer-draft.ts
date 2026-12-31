import { createSendRecovery } from './send-recovery';
import type { ComposerDraftStore } from './draft-store';
import { attachmentFetch, usesAttachmentGateway } from '../../shared/services/attachment-transport';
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
import { registerAttachmentSource, updateAttachmentSources } from '../attachments/services/source';
import { imagesFirst } from '../attachments/services/image-previews';
import {
  MAX_ATTACHMENT_BYTES,
  LEGACY_WEB_ATTACHMENT_BYTES,
} from '../../../shared/files/attachments';

type SendSnapshot = { draft: string; files: Attachment[] };

function attachmentInputError(file: File, others: Attachment[], gateway: boolean) {
  if (!file.size) return t('emptyFile', { name: file.name });
  const maxBytes = gateway ? MAX_ATTACHMENT_BYTES : LEGACY_WEB_ATTACHMENT_BYTES;
  if (file.size > maxBytes)
    return t('attachmentLimit', { value: maxBytes / 1024 / 1024, name: file.name });
  if (inlineBytes([...others, file], gateway) > MAX_CHAT_REQUEST_BYTES)
    return t('attachmentEncodingLimit', {
      name: file.name,
      value: MAX_CHAT_REQUEST_BYTES / 1024 / 1024,
    });
}

export async function queuedReplacement(file: File, others: Attachment[], host: boolean) {
  const error = attachmentInputError(file, others, true);
  if (error) return error;
  const { name, type, size } = file;
  const replacement: Attachment = { name, type, size, base64: '', blob: file };
  try {
    if (chatImageMime.test(type)) replacement.blob = new Blob([await file.arrayBuffer()], { type });
    else replacement.sourceToken = (await registerAttachmentSource(file, host)) ?? undefined;
    return replacement;
  } catch {
    return t('attachmentReadError', { name });
  }
}

export function attachmentSummary(files: Attachment[]) {
  return t('attachmentNames', { length: files.length, value: files.map((f) => f.name).join(', ') });
}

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
  drafts?: ComposerDraftStore,
) {
  const pendingFiles: PendingAttachment[] = [];
  const pendingFileReads = new Set<Promise<void>>();
  const failedReads = new WeakSet<Attachment>();
  const gateway = usesAttachmentGateway(state.desktop, state.params);
  const scene = state.currentScene.sceneId;
  const composer = state.composer;
  const recovery = createSendRecovery(state);
  let textEdited = false;
  let restoring: Promise<void> | undefined;

  function saveFailed() {
    if (lifetime.aborted || composer.draftError === 'save') return;
    composer.draftError = 'save';
    state.changed();
  }

  let staged: (() => void) | undefined;
  function save(change: Parameters<ComposerDraftStore['write']>[1]) {
    if (!drafts || lifetime.aborted) return;
    // A new edit replaces the whole previous draft, including any attachments
    // that are still waiting for the outbox to take ownership.
    if (staged) change = { text: '', files: [], ...change };
    staged = undefined;
    void drafts.write(scene, change).catch(saveFailed);
  }

  if (drafts) {
    composer.saveDraft = (text) => {
      textEdited = true;
      save({ text });
    };
    const read = drafts
      .read(scene, gateway)
      .then((saved) => {
        if (lifetime.aborted) return;
        if (!textEdited && (saved.text || saved.files.length)) {
          // A newer unsent draft takes precedence over an earlier Web POST checkpoint.
          composer.saveRecovery = undefined;
          composer.text = saved.text;
        }
        for (const file of saved.files) {
          const previewUrl =
            file.blob && chatImageMime.test(file.type) ? URL.createObjectURL(file.blob) : undefined;
          pendingFiles.push({ ...file, draftId: nextId(), previewUrl });
        }
        if (saved.invalid) composer.draftError = 'restore';
        if (saved.text || saved.files.length || saved.invalid) renderPendingFiles();
      })
      .catch(() => {
        if (lifetime.aborted) return;
        composer.draftError = 'restore';
        state.changed();
      })
      .finally(() => {
        pendingFileReads.delete(read);
        restoring = undefined;
      });
    restoring = read;
    pendingFileReads.add(read);
  }

  function saveFiles() {
    if (!drafts || lifetime.aborted) return;
    const files = pendingFiles
      .filter((file) => !file.loading)
      .map(({ name, type, size, blob, base64, sourceToken }) => {
        if (!gateway) return { name, type, size, base64 };
        // The database stores binary content without a renderer URL or a source path.
        const bytes = blob instanceof File ? new Blob([blob], { type }) : blob;
        return { name, type, size, base64, blob: bytes, sourceToken };
      });
    save({ files });
  }

  function draftSources(action: 'draft-sources' | 'discard-draft-sources', tokens: string[]) {
    const endpoint = state.params.get('history_scope') || '';
    return updateAttachmentSources(
      (path, init) => attachmentFetch(endpoint, path, { ...init, signal: lifetime }),
      action,
      tokens,
    ).catch(saveFailed);
  }

  function finishRead(reading: Promise<void>) {
    pendingFileReads.delete(reading);
    // One attachment snapshot per selection, even for multi-file drops.
    if (!pendingFileReads.size) saveFiles();
  }

  function releasePreviews() {
    for (const file of pendingFiles) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
  }
  lifetime.addEventListener(
    'abort',
    () => {
      composer.saveDraft = undefined;
      releasePreviews();
    },
    { once: true },
  );

  function rejectFile(pending: PendingAttachment, reason: string) {
    const index = pendingFiles.indexOf(pending);
    if (lifetime.aborted || index < 0) return;
    failedReads.add(pending);
    removePending(index);
    addMessage('system', reason);
  }

  function handleFiles(fileList: Iterable<File>) {
    if (restoring) {
      // The picker may reset its live FileList as soon as this handler returns.
      const selected = [...fileList];
      void restoring.then(() => {
        if (!lifetime.aborted) handleFiles(selected);
      });
      return;
    }
    const previousCount = pendingFiles.length;
    for (const file of fileList) {
      if (pendingFiles.length >= 100) {
        addMessage('system', t('upTo100AttachmentsPerMessage'));
        break;
      }
      const error = attachmentInputError(file, pendingFiles, gateway);
      if (error) {
        addMessage('system', error);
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
          const reading = registerAttachmentSource(file, !!state.host)
            .then(async (token) => {
              if (lifetime.aborted || !pendingFiles.includes(pending)) return;
              pending.sourceToken = token ?? undefined;
              if (!state.host) renderPendingFiles();
              if (token && drafts) await draftSources('draft-sources', [token]);
            })
            .catch(() => rejectFile(pending, t('attachmentSourceError', { name: file.name })));
          pendingFileReads.add(reading);
          void reading.finally(() => finishRead(reading));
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
              // A browser File can still depend on the picker path after a successful read.
              if (chatImageMime.test(file.type)) delete pending.blob;
            }
            pending.loading = false;
            renderPendingFiles();
          }
          finish();
        };
        fail = () => {
          rejectFile(pending, t('attachmentReadError', { name: file.name }));
          finish();
        };
        reader.onerror = fail;
        reader.onabort = fail;
      });
      pendingFileReads.add(reading);
      const abort = () => reader.abort();
      lifetime.addEventListener('abort', abort, { once: true });
      void reading.finally(() => {
        lifetime.removeEventListener('abort', abort);
        finishRead(reading);
      });
      try {
        if (gateway) reader.readAsArrayBuffer(file);
        else reader.readAsDataURL(file);
      } catch {
        fail();
      }
    }
    if (!pendingFileReads.size && pendingFiles.length !== previousCount) saveFiles();
  }
  async function prepareSend(filesOverride?: Attachment[] | null, snapshot?: SendSnapshot | null) {
    if (Array.isArray(filesOverride)) return true;
    const draftBeforeRead = snapshot?.draft ?? state.draft;
    const filesBeforeRead = snapshot?.files ?? [...pendingFiles];
    while (pendingFileReads.size) await Promise.allSettled([...pendingFileReads]);
    // Keep the file-specific error visible when Send was pressed during a read.
    if (filesBeforeRead.some((file) => failedReads.has(file))) return false;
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
    if (state.desktop && removed?.sourceToken && drafts)
      void draftSources('discard-draft-sources', [removed.sourceToken]);
    renderPendingFiles();
    saveFiles();
  }

  function clearComposer(queued = false) {
    composer.intelligentUI = false;
    composer.draftError = undefined;
    releasePreviews();
    pendingFiles.length = 0;
    state.updateComposerText('');
    renderPendingFiles();
    if (!drafts) return;
    if (!queued) {
      save({ text: '', files: [] });
      return;
    }
    // Keep the durable copy until queue creation succeeds. A delayed receipt
    // must never erase the next draft, even if it has the same text.
    const discard = () => {
      if (staged === discard) save({ text: '', files: [] });
    };
    staged = discard;
    return discard;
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
    if (gateway) files.sort(imagesFirst);
    // An unsent draft must not change the active turn's grouping or run position.
    const message: Message = {
      ...state.currentScene,
      kind: 'message',
      id: `message-${nextId()}`,
      turnId: `turn-${nextId()}`,
      role: 'user',
      attachmentOnly: !msg,
      text: msg || attachmentSummary(files),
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
    const onQueued =
      !filesOverride && !sendOptions.preserveComposer ? clearComposer(true) : undefined;
    return { ...entry, onQueued };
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
    recovery,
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
