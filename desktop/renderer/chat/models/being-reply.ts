import { documentReply, replyFailure } from './document-failure';
import type { ChatItem, Message } from './chat';
import { t as chatText } from '../../locales/chat';
import { t } from '../../locales/chat-runtime';

export function modelErrorTitle(message: string) {
  if (/^LLM API error 429\b/.test(message)) return chatText('modelRateLimited');
}

// Provider errors may include a request dump after the status. Keep only a
// short message suitable for the transcript and its activity summary.
export function replyFailureMessage(
  value: unknown,
  source: 'stream' | 'send',
  fallback = t('replyFailed'),
  request = '',
) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fallback;
  const modelStatus = text.match(/^LLM API error \d{3}\b/)?.[0];
  const message = modelStatus ? text : replyFailure(text, source, request);
  if (
    message.length > 240 ||
    /[\r\n{}<>]|:\/\/|\bBearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|\bsk-/i.test(
      message,
    )
  )
    return modelStatus || fallback;
  return message;
}

// A server can publish history before the stream ends, even before the first
// delta. Only the row directly after this confirmed question belongs to it.
export function savedReplyFor(
  items: ChatItem[],
  message: Message,
  kind: 'complete' | 'partial' = 'complete',
) {
  if (!message.requestMessageId || message.proactive || message.historySeq) return;
  const request = items.findLast((item) => item.id === message.requestMessageId);
  if (request?.kind !== 'message' || !request.historySeq || request.sceneId !== message.sceneId)
    return;
  const seq = request.historySeq + 1;
  return items.findLast(
    (item): item is Message =>
      item.kind === 'message' &&
      item.role === 'being' &&
      item.historySeq === seq &&
      item.sceneId === message.sceneId &&
      !item.replyId &&
      (kind === 'partial' ? item.persistedFrom === 'partial' : !item.interim) &&
      !item.proactive &&
      !item.persistedStreamId,
  );
}

export function streamCompletion(items: ChatItem[], message: Message) {
  // A final row can include speech around tools. Never copy that whole row
  // into just the last fragment.
  if (message.uncertainBoundary || message.replyId !== message.id) return;
  const saved = savedReplyFor(items, message);
  if (saved?.text.startsWith(message.text)) return saved;
}

export function beingReplyBody(text: string, streaming = false) {
  const body = stripThinking(text, streaming);
  return documentReply(stripReplyTime(body, streaming));
}

// Only a leading [MM-DD HH:mm] followed by whitespace and prose is metadata.
const replyTime = /^\[(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]) (?:[01]\d|2[0-3]):[0-5]\d\]\s+/;

function stripReplyTime(text: string, streaming: boolean) {
  const body = text.trimStart();
  if (!body.startsWith('[')) return text;
  const prefix = replyTime.exec(body);
  if (prefix) {
    const rest = body.slice(prefix[0].length);
    return rest || (streaming ? '' : text);
  }
  // A delta can end anywhere inside the label, including before the separating space.
  const mask = '[00-00 00:00]';
  if (streaming && body.length <= mask.length && mask.startsWith(body.replace(/\d/g, '0')))
    return '';
  return text;
}

// Some Being replies put a thinking block in the first text delta instead of a
// reasoning event. Wait for a separate answer line before treating it as metadata.
function stripThinking(text: string, streaming: boolean) {
  const open = '<thinking>';
  const close = '</thinking>';
  if (!text.startsWith(open)) return streaming && open.startsWith(text) ? '' : text;
  const end = text.indexOf(close, open.length);
  if (end < 0) return streaming ? '' : text;
  const rest = text.slice(end + close.length);
  if (!rest.trim()) return streaming ? '' : text;
  return /^[ \t]*\r?\n/.test(rest) ? rest.trimStart() : text;
}
