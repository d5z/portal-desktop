import { t } from '../../../shared/locales/attachments';
import { documentHash, findBinding } from './document-sync';
import { uploadAttachment, type UploadProgress } from './transfer';
import type { Attachment } from '../../models/chat';
import type { AttachmentContext } from '../../../../shared/chat/guide';
import {
  attachmentContextHeading,
  attachmentJSON,
  attachmentId as validId,
  attachmentRecord,
  attachmentProgressData,
  AttachmentMessages,
  type AttachmentMessage,
  type AttachmentRequest,
} from './messages';

export interface AttachmentTransfer {
  messageId?: string;
  localRef?: string;
  rejectionStatus?: number;
  submittedText?: string;
  unsentAfterDisconnect?: boolean;
  delivery?: 'pending' | 'sending' | 'accepted' | 'unknown' | 'failed' | 'cancelled';
}
export async function readParsed(
  request: AttachmentRequest,
  attachmentId: string,
  resultId: string,
  budget = 100000,
) {
  let cursor: string | null = null,
    count = 0,
    total: number | undefined,
    text = '',
    truncated = false;
  const seen = new Set<string>();
  do {
    const page = await attachmentJSON(
      request,
      `/api/attachments/${encodeURIComponent(attachmentId)}/parsed?limit=100&parse_result_id=${encodeURIComponent(resultId)}` +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    );
    if (
      !attachmentRecord(page) ||
      page.attachment_id !== attachmentId ||
      page.parse_result_id !== resultId ||
      page.complete !== true ||
      (attachmentRecord(page.coverage) && page.coverage.complete === false) ||
      !Array.isArray(page.segments) ||
      typeof page.total_segments !== 'number' ||
      !Number.isSafeInteger(page.total_segments) ||
      page.total_segments < 0 ||
      (total !== undefined && total !== page.total_segments)
    )
      throw new Error(t('parsedContentChanged'));
    total = page.total_segments;
    for (const segment of page.segments) {
      if (!attachmentRecord(segment) || typeof segment.text !== 'string')
        throw new Error(t('invalidParsedSection'));
      const part = `\n${JSON.stringify(segment.location || {})}\n${segment.text}\n`;
      const remaining = Math.max(0, budget - text.length);
      text += part.slice(0, remaining);
      if (part.length > remaining) truncated = true;
      count++;
    }
    const next = page.next_cursor;
    if (
      next != null &&
      (typeof next !== 'string' || (next && (seen.has(next) || !page.segments.length)))
    )
      throw new Error(t('invalidAttachmentPagination'));
    cursor = next ?? null;
    if (cursor) seen.add(cursor);
    if (count > total!) throw new Error(t('attachmentSectionCountMismatch'));
  } while (cursor);
  if (count !== total) throw new Error(t('missingAttachmentSections'));
  if (truncated && /[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  return { text, truncated };
}
function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 1500);
    signal.addEventListener('abort', abort, { once: true });
  });
}
export async function prepareAttachments(input: {
  key: string;
  text: string;
  files: Attachment[];
  imageCount?: number;
  localFallback?: boolean;
  checkConnection?: () => Promise<void>;
  sceneId: string;
  sceneLabel?: string;
  transfer: AttachmentTransfer;
  request: AttachmentRequest;
  signal: AbortSignal;
  save: () => Promise<void>;
  show: (view: AttachmentMessage) => void;
  progress?: (file: Attachment, value: UploadProgress) => void;
}): Promise<AttachmentContext> {
  const { files, imageCount = 0, request, signal, transfer, save, show } = input;
  const views = new AttachmentMessages(request);
  // Only desktop can resolve an original without a gateway record. Cancellation
  // and failed outbox checkpoints must still stop dispatch.
  function gatewayFailure(error: unknown) {
    signal.throwIfAborted();
    if (!input.localFallback) throw error;
    return undefined;
  }
  function originals(client_ref: string): AttachmentContext {
    return {
      client_ref,
      guide: '',
      attachment_sources: files.map((file) => ({
        id: file.attachmentId,
        token: file.sourceToken,
        localOnly: true,
      })),
    };
  }
  signal.throwIfAborted();
  if (transfer.localRef) return originals(transfer.localRef);
  for (const file of files) {
    signal.throwIfAborted();
    if (file.uploadProgress?.phase === 'local') continue;
    if (!file.uploadKey) {
      file.uploadKey = crypto.randomUUID();
      await save();
    }
    if (!file.attachmentId) {
      // Decode only pre-migration persisted rows; new desktop files stay binary.
      const bytes = file.blob || Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
      const attachment = await uploadAttachment(
        request,
        '/api/attachments?filename=' + encodeURIComponent(file.name),
        {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'Idempotency-Key': file.uploadKey,
            ...(file.sourceToken ? { 'X-Portal-Attachment-Source': file.sourceToken } : {}),
          },
          body: bytes,
        },
        (value) => {
          if (input.localFallback && value.phase === 'failed') return;
          file.uploadProgress = value;
          input.progress?.(file, value);
        },
      ).catch(async (error) => {
        gatewayFailure(error);
        // Keep the queued bytes and reservation key while Heart is also offline.
        await input.checkConnection?.();
        return undefined;
      });
      if (attachment) file.attachmentId = attachment.attachment_id;
      else file.recoveryHash = await documentHash(bytes).catch(() => undefined);
      signal.throwIfAborted();
      file.uploadProgress = attachment
        ? { phase: 'complete', loaded: file.size, total: file.size }
        : { phase: 'local', uploadStage: file.uploadProgress?.phase, loaded: 0, total: file.size };
      input.progress?.(file, file.uploadProgress);
      file.base64 = '';
      delete file.blob;
      delete file.previewUrl;
      await save();
    }
  }
  signal.throwIfAborted();
  const uploaded = files.filter((file) => file.attachmentId);
  let view: AttachmentMessage | undefined;
  if (transfer.messageId) {
    // Only resume a known unsent message or a rejection the user chose to retry.
    // Keep its reference so a later receipt still matches the gateway record.
    view = await views.get(transfer.messageId, true).catch((error) => {
      if (transfer.delivery !== 'pending' && transfer.delivery !== 'failed') throw error;
      return gatewayFailure(error);
    });
    if (!view) return originals(transfer.messageId);
  } else if (uploaded.length)
    view = await views
      .create(input.key, {
        text: input.text,
        scene_id: input.sceneId,
        scene_label: input.sceneLabel,
        attachment_ids: uploaded.map((file) => file.attachmentId),
      })
      .catch(async (error) => {
        gatewayFailure(error);
        if (
          attachmentRecord(error) &&
          typeof error.status === 'number' &&
          error.status >= 400 &&
          error.status < 500
        )
          return undefined;
        // The gateway may have committed before the response was lost.
        return findBinding(
          views,
          input.sceneId,
          uploaded.map((file) => file.attachmentId!),
          input.text,
        ).catch(gatewayFailure);
      });
  if (!view) {
    if (uploaded.length) await input.checkConnection?.();
    transfer.localRef = 'doc_' + input.key;
    await save();
    return originals(transfer.localRef);
  }
  transfer.messageId = view.message_id;
  if (transfer.unsentAfterDisconnect && view.delivery_status === 'sending')
    view = { ...view, delivery_status: 'pending' };
  // An existing gateway record can prevent replay but cannot acknowledge a Heart POST.
  transfer.delivery =
    view.delivery_status === 'accepted'
      ? 'unknown'
      : (view.delivery_status as AttachmentTransfer['delivery']);
  await save();
  show(view);
  if (['accepted', 'sending', 'unknown', 'cancelled'].includes(view.delivery_status))
    throw new Error(t('duplicateSend'));
  for (const file of uploaded) {
    signal.throwIfAborted();
    if (file.jobId) continue;
    const part = view.parts.find(
      (p) => p.type === 'attachment' && p.attachment_id === file.attachmentId,
    );
    if (part?.type === 'attachment' && part.job_id) file.jobId = part.job_id;
    else {
      const job = await attachmentJSON(request, `/api/attachments/${file.attachmentId}/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ options: {}, force: false }),
      }).catch(() => undefined);
      if (!attachmentRecord(job) || !validId(job.job_id) || job.attachment_id !== file.attachmentId)
        continue;
      file.jobId = job.job_id;
    }
    await save();
  }
  signal.throwIfAborted();
  const jobs = uploaded.flatMap((file) =>
    file.jobId ? [{ attachment_id: file.attachmentId, job_id: file.jobId }] : [],
  );
  if (jobs.length || view.delivery_status !== 'pending') {
    const registered = await views
      .update(view.message_id, {
        ...(jobs.length && { jobs }),
        delivery_status: 'pending',
      })
      .catch(gatewayFailure);
    if (!registered) return originals(view.message_id);
    view = registered;
    show(view);
    if (view.delivery_status === 'accepted') {
      transfer.delivery = 'unknown';
      throw new Error(t('duplicateSend'));
    }
  }

  // Wait for all jobs and keep their original file order.
  const results = await Promise.all(
    files.map(async (file) => {
      const part = view.parts.find(
        (p) => p.type === 'attachment' && p.attachment_id === file.attachmentId,
      );
      let parsed;
      while (file.jobId && !signal.aborted) {
        const job = await attachmentJSON(request, `/api/media-jobs/${file.jobId}`).catch(
          () => undefined,
        );
        if (
          !attachmentRecord(job) ||
          job.attachment_id !== file.attachmentId ||
          job.job_id !== file.jobId
        )
          break;
        if (job.status === 'succeeded') {
          if (typeof job.result_id === 'string' && job.result_id) {
            parsed = await readParsed(
              request,
              file.attachmentId!,
              job.result_id,
              Math.floor(100000 / files.length),
            ).catch(() => undefined);
            if (parsed && part?.type === 'attachment') part.parse_result_id = job.result_id;
          }
          break;
        }
        if (job.status !== 'pending' && job.status !== 'retry' && job.status !== 'running') break;
        if (part?.type === 'attachment') {
          part.progress = attachmentProgressData(job.progress) ? job.progress : undefined;
          part.parse_status = 'parsing';
          show({ ...view });
        }
        await delay(signal);
      }
      if (!signal.aborted && part?.type === 'attachment') {
        part.parse_status = parsed ? 'ready' : 'failed';
        show({ ...view });
      }
      return parsed;
    }),
  );
  signal.throwIfAborted();
  const contexts: string[] = [];
  const sources: AttachmentContext['attachment_sources'] = [];
  for (const [index, file] of files.entries()) {
    const parsed = results[index];
    sources.push({
      id: file.attachmentId,
      token: file.sourceToken,
      ...(!parsed && { localOnly: true }),
    });
    if (parsed) {
      // i18n-ignore: Serialized attachment context must match the history parser.
      const heading = `附件：${JSON.stringify(file.name)}${imageCount + files.length > 1 ? `（第 ${imageCount + index + 1} 个附件）` : ''}`;
      // i18n-ignore: Cloud excerpts must be distinguished from the complete original.
      contexts.push(
        `${heading}\n${parsed.truncated ? '以下为节选，非全文；完整内容可在附件详情下载。' : '以下为完整解析内容。'}\n${parsed.text}`,
      );
    }
  }
  return {
    client_ref: view.message_id,
    attachment_sources: sources,
    guide: contexts.length ? `${attachmentContextHeading}\n${contexts.join('\n\n')}` : '',
  };
}
