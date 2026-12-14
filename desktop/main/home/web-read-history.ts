import { t } from '../locales/home';
// Page extracted text before it crosses the local command response limit.
import { randomUUID } from 'node:crypto';

const PAGE_CHARS = 20_000;
const MAX_PAGES = 40;
const MAX_READS = 8;

type TextBlock = { type: 'text'; text: string };
type Page = { url?: string; title?: string; text: string; lastInSource?: boolean };
type Reading = {
  owner: string;
  pages: Page[];
  truncated: boolean;
  original?: unknown;
  overview?: unknown;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export class WebReadHistory {
  private readings = new Map<string, Reading>();

  record(owner: string, value: unknown) {
    if (!object(value) || value.isError || !Array.isArray(value.content)) return value;
    const text = (value.content as unknown[]).filter(
      (block): block is TextBlock =>
        object(block) && block.type === 'text' && typeof block.text === 'string',
    );
    if (!text.length) return value;

    const id = randomUUID();
    const reading: Reading = { owner, pages: [], truncated: false };
    if (JSON.stringify(value).length <= PAGE_CHARS) reading.original = value;
    else {
      for (const block of text) {
        let response: unknown;
        try {
          response = JSON.parse(block.text);
        } catch {
          response = undefined;
        }
        const sources =
          object(response) && Array.isArray(response.results)
            ? response.results.filter(object)
            : [];
        const pages = sources.length
          ? sources.map((source) => ({
              url: typeof source.url === 'string' ? source.url : undefined,
              title: typeof source.title === 'string' ? source.title : undefined,
              text:
                typeof source.text === 'string'
                  ? source.text
                  : Array.isArray(source.highlights)
                    ? source.highlights.join('\n')
                    : '',
            }))
          : [{ text: block.text }];
        const batch = text.length === 1 && sources.length > 1 && sources.length <= MAX_PAGES;
        const previews = [];
        const previewChars = Math.min(2400, Math.floor(PAGE_CHARS / (pages.length + 1)));
        const chunks: Page[][] = pages.map(() => []);
        const offsets = pages.map(() => 0);
        const pending = pages.map((_, i) => i);
        let available = MAX_PAGES - reading.pages.length;
        while (pending.length && available > 0) {
          const i = pending[0];
          const page = pages[i];
          const start = offsets[i];
          let end = Math.min(start + PAGE_CHARS, page.text.length);
          if (end < page.text.length && /[\uDC00-\uDFFF]/.test(page.text[end])) end--;
          chunks[i].push({ ...page, text: page.text.slice(start, end) });
          offsets[i] = end;
          available--;
          // Batch reads share the cache. A finished source releases its remaining turns.
          if (end === page.text.length) pending.shift();
          else if (batch) pending.push(pending.shift()!);
        }
        if (pending.length) reading.truncated = true;
        for (const [i, parts] of chunks.entries()) {
          if (batch) {
            const page = pages[i];
            const { text: _body, highlights: _highlights, ...metadata } = sources[i];
            let end = Math.min(page.text.length, previewChars);
            if (end < page.text.length && /[\uDC00-\uDFFF]/.test(page.text[end])) end--;
            previews.push({
              ...metadata,
              text: page.text.slice(0, end),
              ...(end < page.text.length ? { source_cursor: `${id}.${reading.pages.length}` } : {}),
            });
            parts[parts.length - 1].lastInSource = true;
          }
          reading.pages.push(...parts);
        }
        if (batch && object(response)) {
          reading.overview = {
            ...value,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ...response,
                  results: previews,
                  truncated: reading.truncated,
                }),
              },
            ],
          };
        }
        if (reading.truncated) break;
      }
    }
    if (this.readings.size === MAX_READS) this.readings.delete(this.readings.keys().next().value!);
    this.readings.set(id, reading);
    return reading.overview ?? this.page(owner, `${id}.0`);
  }

  page(owner: string, cursor?: string) {
    const [id, indexText] = cursor ? cursor.split('.') : [];
    const reading = id
      ? ([id, this.readings.get(id)] as const)
      : [...this.readings].reverse().find(([, entry]) => entry.owner === owner);
    const index = indexText === undefined ? 0 : Number(indexText);
    if (!reading?.[1] || reading[1].owner !== owner || !Number.isSafeInteger(index) || index < 0)
      throw new Error(t('cacheUnavailable'));
    const [readingId, entry] = reading;
    if (!cursor && entry.overview) return entry.overview;
    if (entry.original !== undefined && index === 0) return entry.original;
    const page = entry.pages[index];
    if (!page) throw new Error(t('positionExpired'));
    const { lastInSource, ...content } = page;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ...content,
            page: index + 1,
            next_cursor:
              !lastInSource && index + 1 < entry.pages.length ? `${readingId}.${index + 1}` : null,
            truncated: entry.truncated,
          }),
        },
      ],
    };
  }
}
