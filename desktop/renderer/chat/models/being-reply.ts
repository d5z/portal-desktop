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
