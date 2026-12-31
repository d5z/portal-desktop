import { t } from '../../../shared/locales/attachments';
import { attachmentId, attachmentRecord, attachmentJSON, type AttachmentRequest } from './messages';
import { attachmentError } from '../../../../shared/files/attachments';
export interface UploadProgress {
  phase: string;
  uploadStage?: string;
  loaded: number;
  total: number;
  error?: string;
}
export async function uploadAttachment(
  request: AttachmentRequest,
  path: string,
  init: RequestInit,
  progress: (value: UploadProgress) => void,
) {
  let latest: UploadProgress = { phase: 'preparing', loaded: 0, total: 0 };
  const report = (value: UploadProgress) => {
    latest = value;
    progress(value);
  };
  const confirmed = (value: unknown) => {
    if (!attachmentRecord(value) || !attachmentId(value.attachment_id) || value.status !== 'ready')
      throw new Error(t('attachmentUploadUnconfirmedTryAgain'));
    return { ...value, attachment_id: value.attachment_id, status: value.status };
  };
  report(latest);
  try {
    const response = await request(path, {
      ...init,
      headers: { ...init.headers, Accept: 'application/x-ndjson' },
    });
    if (!response.headers.get('Content-Type')?.includes('application/x-ndjson'))
      return confirmed(await attachmentJSON(async () => response, path));
    const reader = response.body!.getReader(),
      decoder = new TextDecoder();
    let pending = '',
      attachment: unknown;
    try {
      for (;;) {
        const chunk = await reader.read();
        pending += decoder.decode(chunk.value, { stream: !chunk.done });
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (!line) continue;
          const event: unknown = JSON.parse(line);
          if (!attachmentRecord(event)) throw new Error(t('uploadConfirmationInterruptedTryAgain'));
          if (event.type === 'error') {
            await attachmentJSON(
              async () =>
                Response.json(
                  { error: event.error },
                  { status: (typeof event.status === 'number' && event.status) || 502 },
                ),
              path,
            );
          }
          if (
            event.type === 'progress' &&
            typeof event.phase === 'string' &&
            typeof event.loaded === 'number' &&
            typeof event.total === 'number'
          )
            report({ phase: event.phase, loaded: event.loaded, total: event.total });
          if (event.type === 'complete') attachment = event.attachment;
        }
        if (chunk.done) break;
      }
      if (!attachment || pending.trim())
        throw new Error(t('uploadConfirmationInterruptedTryAgain'));
      return confirmed(attachment);
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch (error) {
    const message = attachmentError(error);
    report({ ...latest, phase: 'failed', error: message });
    // Queue notices also display this exception; keep them sanitized like the card.
    throw Object.assign(new Error(message), {
      status:
        attachmentRecord(error) && typeof error.status === 'number' ? error.status : undefined,
    });
  }
}
