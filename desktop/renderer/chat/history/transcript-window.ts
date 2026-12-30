import type { ChatItem, ChatState, Message } from '../models/chat';
import type { HistoryCache } from './history-cache';
import { historyPageStart } from './pagination';

// Keep two pages at the live edge. While reading, retain the first loaded page
// for backward pagination and a margin wider than one page around the viewport.
export function trimTranscript(
  state: ChatState,
  cache: HistoryCache,
  keep: Set<string>,
  following: boolean,
  inspected: WeakSet<Message>,
) {
  let changed = false;
  const rows = state.items;
  const messages = new Map(
    rows.flatMap((item) => (item.kind === 'message' ? [[item.id, item] as const] : [])),
  );
  const first = rows.findIndex((item) => keep.has(item.id));
  const last = rows.findLastIndex((item) => keep.has(item.id));
  const previous = new Map<string | undefined, Message>();
  const remove = new Set<ChatItem>();
  const pinned = new Set<Message>();
  const links = new Map<ChatItem, Message>();
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i];
    if (item.kind === 'message' && item.role === 'user') previous.set(item.sceneId, item);
    if (item.kind !== 'run') continue;
    const anchor = item.progressMessageId
      ? messages.get(item.progressMessageId)
      : previous.get(item.sceneId);
    const seq = anchor?.historySeq;
    if (i < rows.length - 6 && item.end) cache.activity.archive(item, seq);
    if (!anchor) continue;
    if (!seq || !cache.activity.stored(item, seq)) pinned.add(anchor);
    else links.set(item, anchor);
  }
  // Count messages and separators for index retention. Heavy bodies and tool
  // entries still share the smaller live buffer below.
  const evictBefore = historyPageStart(rows, 2);
  for (let i = 0; i < rows.length - 40; i++) {
    const message = rows[i];
    const distant = first >= 0 && i >= 40 && (i < first - 64 || i > last + 64);
    const evict = (following || distant) && i < evictBefore;
    if (
      evict &&
      message.kind === 'separator' &&
      message.historySeq &&
      cache.hasStored(message.historySeq)
    ) {
      remove.add(message);
      cache.release(message.historySeq);
      continue;
    }
    if (
      message.kind !== 'message' ||
      !message.historySeq ||
      message.queued ||
      message.streaming ||
      message.role === 'system' ||
      message.historyContentError ||
      message.retry ||
      keep.has(message.id) ||
      !cache.hasStored(message.historySeq)
    )
      continue;
    if (evict && !pinned.has(message)) {
      remove.add(message);
      cache.release(message.historySeq);
    } else if (!message.archived) {
      message.text = message.role === 'user' ? structuredClone(message.text.slice(0, 240)) : '';
      message.persistedText = undefined;
      message.archived = true;
      changed = true;
    }
  }
  for (const [run, anchor] of links)
    if (remove.has(anchor) || (anchor.archived && !keep.has(anchor.id))) {
      remove.add(run);
      inspected.delete(anchor);
    }
  if (remove.size) {
    state.items = rows.filter((item) => !remove.has(item));
    changed = true;
  }
  return changed;
}
