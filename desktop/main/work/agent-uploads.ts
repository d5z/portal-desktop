import { randomUUID } from 'node:crypto';
import { LEGACY_WEB_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES } from '../../shared/files/attachments';
import { workImageMime } from '../../shared/work/attachments';
import { t as sharedText } from '../../shared/locales/work';
import { AgentError } from '../agent-bridge/protocol';
import type { AgentFile } from '../agent-bridge/types';
import { stageAttachment } from '../chat/attachment-staging';
import { t } from '../locales/work';

type Upload = {
  file: AgentFile;
  endpoint: string;
  scene: string;
  executor: string;
  cleanup(): Promise<void>;
  timer: NodeJS.Timeout;
};

// External CLIs run independently of Portal. Their receipts never cross into Pi.
export class AgentUploads {
  private pending = new Map<string, Upload>();

  async upload(
    endpoint: string,
    scene: string,
    executor: string,
    query: URLSearchParams,
    request: Request,
  ) {
    const name = query.get('filename')?.trim();
    const mediaType = query.get('mediaType') ?? undefined;
    if (
      !name ||
      Buffer.byteLength(name) > 240 ||
      name === '.' ||
      name === '..' ||
      /[\x00-\x1f\x7f/\\:<>"|?*]/.test(name) ||
      (mediaType !== undefined && !workImageMime.test(mediaType))
    )
      throw new AgentError(t('invalidUpload'), 400);
    const limit = mediaType ? LEGACY_WEB_ATTACHMENT_BYTES : MAX_ATTACHMENT_BYTES;
    const tooLarge = () =>
      new AgentError(sharedText(mediaType ? 'imageSizeLimit' : 'attachmentSizeLimit'), 413);
    if (Number(request.headers.get('Content-Length')) > limit) throw tooLarge();
    const staged = await stageAttachment(request.body, limit, request.signal, tooLarge);
    if (!staged.size) {
      await staged.cleanup();
      throw new AgentError(t('invalidUpload'), 400);
    }
    const id = randomUUID();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      void staged.cleanup().catch(() => {});
    }, 15 * 60_000);
    timer.unref();
    const { filename, size, sha256, cleanup } = staged;
    this.pending.set(id, {
      file: { name, mediaType, filename, size, sha256 },
      endpoint,
      scene,
      executor,
      timer,
      cleanup,
    });
    return { receipt_id: id };
  }

  async submit<T>(
    endpoint: string,
    scene: string,
    executor: string,
    receipts: unknown,
    run: (files?: AgentFile[]) => Promise<T>,
  ) {
    if (receipts === undefined) return run();
    if (!Array.isArray(receipts) || !receipts.length || new Set(receipts).size !== receipts.length)
      throw new AgentError(t('invalidFileReceipt'), 400);
    const uploads = receipts.map((id) => {
      const upload = this.pending.get(id);
      if (
        !upload ||
        upload.endpoint !== endpoint ||
        upload.scene !== scene ||
        upload.executor !== executor
      )
        throw new AgentError(t('invalidFileReceipt'), 400);
      return upload;
    });
    const files = uploads.map((upload) => upload.file);
    if (
      files.reduce((n, file) => n + (file.mediaType ? file.size : 0), 0) >
      LEGACY_WEB_ATTACHMENT_BYTES
    )
      throw new AgentError(sharedText('imageSizeLimit'), 413);
    for (const id of receipts) this.pending.delete(id);
    for (const upload of uploads) clearTimeout(upload.timer);
    try {
      return await run(files);
    } finally {
      await Promise.all(uploads.map((upload) => upload.cleanup().catch(() => {})));
    }
  }
}
