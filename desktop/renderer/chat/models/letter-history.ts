import type { ChatItem } from './chat';

// One local row per main transcript. It has no server sequence or sendable message body.
export const letterRowId = 'local:initial-letter';

export function withLetterHistory(items: ChatItem[], at: number): ChatItem[] {
  const result = items.filter((item) => item.id !== letterRowId);
  // Find the last preceding message so a single future-dated import cannot bury the letter.
  const after = result.findLastIndex(
    (item) => item.kind === 'message' && item.createdAt != null && item.createdAt <= at,
  );
  let index = after + 1;
  if (after < 0 && !result.some((item) => item.kind === 'message' && item.createdAt != null))
    index = result.length;
  result.splice(index, 0, { kind: 'separator', id: letterRowId, text: '', createdAt: at });
  return result;
}
