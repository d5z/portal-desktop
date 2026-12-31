import { MAX_ATTACHMENT_BYTES } from '../files/attachments';
import { readLocalAttachmentNote } from './guide';

// Inline media shares one JSON request. Gateway documents travel separately.
export const MAX_CHAT_REQUEST_BYTES = MAX_ATTACHMENT_BYTES;
export function inlineBytes(
  files: readonly { type: string; size: number; attachmentId?: string }[],
  desktop: boolean,
) {
  return files.reduce(
    (total, file) =>
      desktop && (file.attachmentId || !chatImageMime.test(file.type))
        ? total
        : total + 4 * Math.ceil(file.size / 3),
    0,
  );
}

export const chatImageMime = /^image\/(png|jpeg|gif|webp)$/;
export const queuedMessageRef =
  /^send_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const imageMessageId = /^img_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export type ImagePart = { type: 'image'; media_type: string; data: string };
type TextPart = { type: 'text'; text: string };

export function chatContent(
  text: string,
  files: readonly { type: string; base64: string }[],
  home: boolean,
) {
  const content: (TextPart | ImagePart)[] = [];
  const attachments = [];
  for (const file of files) {
    const part = { media_type: file.type || 'application/octet-stream', data: file.base64 };
    if (!home && chatImageMime.test(file.type)) content.push({ type: 'image', ...part });
    else attachments.push(part);
  }
  if (content.length && text) content.unshift({ type: 'text', text });
  return {
    ...(content.length ? { content } : { message: text }),
    ...(attachments.length && { attachments }),
  };
}

/** Older Heart receipts can retain the attachment note but omit the scene metadata. */
export function userHistoryContent(content: unknown): { text: string; ref?: string } | undefined {
  const text = typeof content === 'string' ? content : chatText({ content });
  if (text !== undefined) return readLocalAttachmentNote(text) ?? { text };
}

export function historyText(content: unknown) {
  return userHistoryContent(content)?.text;
}

/** Heart accepts either the original message or a caption followed by images. */
export function chatText(input: { message?: unknown; content?: unknown } | null) {
  if (input?.content === undefined)
    return typeof input?.message === 'string' ? input.message : undefined;
  const parts = input.content;
  if (input.message !== undefined || !Array.isArray(parts)) return;
  const start = parts[0]?.type === 'text' ? 1 : 0;
  const text = start ? parts[0].text : '';
  if (typeof text !== 'string' || parts.length <= start) return;
  for (let i = start; i < parts.length; i++) {
    const part = parts[i];
    if (
      part?.type !== 'image' ||
      typeof part.media_type !== 'string' ||
      !chatImageMime.test(part.media_type) ||
      typeof part.data !== 'string' ||
      !part.data ||
      part.data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(part.data)
    )
      return;
  }
  return text;
}
