import { t } from '../../../shared/locales/attachments';
import { displayTranscript } from '../services/audio-transcript';
import { useEffect, useState } from 'react';
import type { AttachmentPart } from '../services/messages';
import { parsedPage } from '../services/view';

const transcriptCache = new Map<string, string>();
function rememberTranscript(key: string, value: string) {
  transcriptCache.delete(key);
  transcriptCache.set(key, value);
  if (transcriptCache.size > 200) {
    const oldest = transcriptCache.keys().next().value;
    if (oldest !== undefined) transcriptCache.delete(oldest);
  }
}

export function useAttachmentTranscript(part: AttachmentPart, endpoint: string) {
  const cacheKey =
    part.parse_result_id && part.parse_status === 'ready'
      ? `${endpoint}\0${part.attachment_id}\0${part.parse_result_id}`
      : '';
  const [text, setText] = useState(() => (cacheKey ? (transcriptCache.get(cacheKey) ?? '') : '')),
    [error, setError] = useState(false),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!part.parse_result_id || part.parse_status !== 'ready') return;
    const key = `${endpoint}\0${part.attachment_id}\0${part.parse_result_id}`;
    if (attempt === 0 && transcriptCache.has(key)) {
      const cached = transcriptCache.get(key)!;
      setText(cached);
      setError(false);
      return;
    }
    const controller = new AbortController();
    setText('');
    setError(false);
    void (async () => {
      let cursor: string | null = null;
      const seen = new Set<string>();
      const segments: string[] = [];
      do {
        const page = await parsedPage(
          endpoint,
          part.attachment_id,
          part.parse_result_id!,
          cursor,
          controller.signal,
        );
        segments.push(...page.segments.map((segment: { text: string }) => segment.text));
        cursor = page.next_cursor || null;
        if (cursor && seen.has(cursor)) throw new Error(t('duplicatePage'));
        if (cursor) seen.add(cursor);
        if (seen.size > 200) throw new Error(t('transcriptTooLong'));
      } while (cursor);
      if (!controller.signal.aborted) {
        const formatted = displayTranscript(segments.join('\n'));
        rememberTranscript(key, formatted);
        setText(formatted);
      }
    })().catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [endpoint, part.attachment_id, part.parse_result_id, part.parse_status, attempt]);
  return {
    text,
    error,
    retry: () => {
      if (cacheKey) transcriptCache.delete(cacheKey);
      setAttempt(attempt + 1);
    },
  };
}
