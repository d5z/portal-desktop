import type { ChatItem, Message } from './chat';

// A delta can inherit its stream from metadata while the stop names another.
// Neither a matching prefix nor identical normalized text resolves that conflict.
export function hasReplyStreamConflict(message: Message) {
  return (
    !!message.replyStreamConflict ||
    !!(
      message.textStreamId &&
      message.replyStreamId &&
      message.textStreamId !== message.replyStreamId
    )
  );
}

// A server can publish history before the stream ends, even before the first
// delta. Only the row directly after this confirmed question belongs to it.
export function savedReplyFor(items: ChatItem[], message: Message) {
  if (
    !message.requestMessageId ||
    message.proactive ||
    message.historySeq ||
    hasReplyStreamConflict(message)
  )
    return;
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
      !item.interim &&
      !item.proactive &&
      (!item.persistedStreamId ||
        item.persistedStreamId === (message.replyStreamId ?? message.textStreamId)),
  );
}

export function streamCompletion(items: ChatItem[], message: Message) {
  // A final row can include speech around tools. Never copy that whole row
  // into just the last fragment.
  if (message.replyId !== message.id) return;
  const saved = savedReplyFor(items, message);
  if (saved?.text.startsWith(message.text)) return saved;
}

// Some Being replies put a thinking block in the first text delta instead of a
// reasoning event. Wait for a separate answer line before treating it as metadata.
export function beingReplyBody(text: string, streaming = false) {
  const open = '<thinking>';
  const close = '</thinking>';
  if (!text.startsWith(open)) return streaming && open.startsWith(text) ? '' : text;
  const end = text.indexOf(close, open.length);
  if (end < 0) return streaming ? '' : text;
  const rest = text.slice(end + close.length);
  if (!rest.trim()) return streaming ? '' : text;
  return /^[ \t]*\r?\n/.test(rest) ? rest.trimStart() : text;
}
