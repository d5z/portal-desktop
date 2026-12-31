import { chatImageMime } from '../../../../shared/chat/content';
import type { Attachment } from '../../models/chat';

export function directImage(file: Attachment) {
  return !file.attachmentId && chatImageMime.test(file.type);
}

// Stable sort keeps the order within each transport, including on queue restore.
export function imagesFirst(a: Attachment, b: Attachment) {
  return Number(directImage(b)) - Number(directImage(a));
}

export function imageBlob(type: string, base64: string) {
  const data = atob(base64);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  return new Blob([bytes], { type });
}

export function imagePreviews(files: Attachment[]) {
  // Older Web queues can hold both the sent bytes and a path-backed File.
  return files.filter(directImage).map(({ name, blob, type, base64 }) => ({
    name,
    blob: base64 || !blob ? imageBlob(type, base64) : blob,
  }));
}
