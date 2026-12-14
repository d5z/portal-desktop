import { t } from '../locales/work';
import { LEGACY_WEB_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES } from '../files/attachments';
export const workImageMime = /^image\/(png|jpeg|webp|gif)$/;
export const workImageAccept = 'image/png,image/jpeg,image/webp,image/gif';
export const deepseekUploadPath = '/api/session/uploadFileBinary';
export const subagentUploadPath = '/api/subagent/attachments';

export const briefBytes = 64 * 1024;
export const followUpBytes = 16_000;

// Non-image files become receipts. Portal also checks the final text after adding their paths.
export function sessionPromptError(
  action: 'start' | 'steer' | 'messages',
  bytes: number,
  fileReferences?: unknown,
) {
  const limit =
    action === 'messages' || (Array.isArray(fileReferences) && fileReferences.length)
      ? followUpBytes
      : briefBytes;
  if (bytes > limit)
    return action === 'start' ? t('instructionTooLong', { limit }) : t('followUpTooLong');
}

export function checkWorkFiles(mode: 'image' | 'file', files: readonly File[]) {
  if (mode === 'image') {
    if (files.some((file) => !workImageMime.test(file.type)))
      throw new Error(t('supportedImageFormats'));
    if (files.reduce((size, file) => size + file.size, 0) > LEGACY_WEB_ATTACHMENT_BYTES)
      throw new Error(t('imageSizeLimit'));
  } else if (files.some((file) => file.size > MAX_ATTACHMENT_BYTES))
    throw new Error(t('attachmentSizeLimit'));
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
