import { chatImageMime } from '../../../../shared/chat/content';
import type { Attachment } from '../../models/chat';

export function directImage(file: Attachment) {
  return !file.attachmentId && chatImageMime.test(file.type);
}

// Stable sort keeps the order within each transport, including on queue restore.
export function imagesFirst(a: Attachment, b: Attachment) {
  return Number(directImage(b)) - Number(directImage(a));
}

export function imagePreviews(files: Attachment[]) {
  return files.filter(directImage).map(({ name, blob, type, base64 }) => {
    if (blob) return { name, blob };
    // The Web composer and its durable queue carry Base64 instead of a Blob.
    const data = atob(base64);
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    return { name, blob: new Blob([bytes], { type }) };
  });
}
