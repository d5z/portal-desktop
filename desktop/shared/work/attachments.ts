import { LEGACY_WEB_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES } from '../attachment-limits';
export const workImageMime = /^image\/(png|jpeg|webp|gif)$/;
export const workImageAccept = 'image/png,image/jpeg,image/webp,image/gif';
export const deepseekUploadPath = '/api/session/uploadFileBinary';
export const subagentUploadPath = '/api/subagent/attachments';

export function checkWorkFiles(mode: 'image' | 'file', files: readonly File[]) {
  if (mode === 'image') {
    if (files.some(file => !workImageMime.test(file.type))) throw new Error('支持 PNG、JPEG、WebP 和 GIF 图片。');
    if (files.reduce((size, file) => size + file.size, 0) > LEGACY_WEB_ATTACHMENT_BYTES) throw new Error('每条消息的图片合计不能超过 10 MB。');
  } else if (files.some(file => file.size > MAX_ATTACHMENT_BYTES)) throw new Error('单个附件不能超过 128 MB。');
}

export type DeepSeekImageRef = {
  attachmentId: string;
  mediaType: string;
  bytes: number;
  width: number;
  height: number;
  name?: string;
  originalDimensions?: { width: number; height: number };
};

export type WorkAttachment =
  | { type: 'image'; name: string; src: string }
  | { type: 'localImage'; name: string; path: string }
  | { type: 'executorImage'; name: string; reference: unknown }
  | { type: 'file'; name: string };
