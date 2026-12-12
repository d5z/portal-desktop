import type { Attachment, ChatState } from '../models/chat';
import { registerAttachmentSource } from '../attachments/services/source';
import { MAX_ATTACHMENT_BYTES, LEGACY_WEB_ATTACHMENT_BYTES } from '../../../shared/attachment-limits';

type SendSnapshot = { draft: string; files: Attachment[] };

export function createComposerFiles(
  state: ChatState, lifetime: AbortSignal, updateSendButton: () => void,
  addMessage: (role: 'system', message: string) => void,
) {
  const pendingFiles: Attachment[] = [];
  const pendingFileReads = new Set<Promise<void>>();

  function releasePreviews() {
    for (const file of pendingFiles) if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
  }
  lifetime.addEventListener('abort', releasePreviews, { once: true });

  function handleFiles(fileList: Iterable<File>) {
    for (const file of fileList) {
      if (pendingFiles.length >= 100) { addMessage('system', '每条消息最多添加 100 个附件'); break; }
      if (!file.size) { addMessage('system', '不能添加空文件：' + file.name); continue; }
      const desktop = location.protocol === 'beings:';
      const maxBytes = desktop ? MAX_ATTACHMENT_BYTES : LEGACY_WEB_ATTACHMENT_BYTES;
      if (file.size > maxBytes) {
        addMessage('system', `每个附件最大 ${maxBytes / 1024 / 1024} MiB：${file.name}`);
        continue;
      }
      if (desktop) {
        const pending: Attachment = { name: file.name, type: file.type, size: file.size, base64: '', blob: file };
        if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
          pending.previewUrl = URL.createObjectURL(file);
        }
        const reading = registerAttachmentSource(file).then(token => { pending.sourceToken = token; }).catch(() => {});
        pendingFileReads.add(reading);
        void reading.finally(() => pendingFileReads.delete(reading));
        pendingFiles.push(pending);
        renderPendingFiles();
        continue;
      }
      const pending = {
        name: file.name,
        type: file.type,
        size: file.size,
        base64: "",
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
            const result = typeof reader.result === "string" ? reader.result : "";
            pending.base64 = result.split(",")[1] || result;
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
            addMessage("system", "⚠ 无法读取附件：" + file.name);
          }
          finish();
        };
        reader.onerror = fail;
        reader.onabort = finish;
      });
      pendingFileReads.add(reading);
      const abort = () => reader.abort();
      lifetime.addEventListener("abort", abort, { once: true });
      reading.finally(() => {
        lifetime.removeEventListener("abort", abort);
        pendingFileReads.delete(reading);
      });
      try { reader.readAsDataURL(file); }
      catch { fail(); }
    }
  }
  async function waitForPendingFiles() {
    while (pendingFileReads.size)
      await Promise.allSettled([...pendingFileReads]);
  }
  async function prepareSend(filesOverride?: Attachment[] | null, snapshot?: SendSnapshot | null) {
    if (Array.isArray(filesOverride)) return true;
    const draftBeforeRead = snapshot?.draft ?? state.draft;
    const filesBeforeRead = snapshot?.files ?? [...pendingFiles];
    if (pendingFileReads.size) await waitForPendingFiles();
    if (state.draft !== draftBeforeRead || pendingFiles.length !== filesBeforeRead.length ||
        filesBeforeRead.some((file, index) => pendingFiles[index] !== file)) {
      addMessage("system", "草稿或附件已变更，请确认后重新发送。");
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
    state.draft = "";
    state.composer.intelligentUI = false;
    releasePreviews();
    pendingFiles.length = 0;
    renderPendingFiles();
  }

  return {
    handleFiles, removePending, clearComposer, prepareSend, waitForPendingFiles,
    get reading() { return pendingFileReads.size > 0; },
    snapshot: () => [...pendingFiles],
  };
}
