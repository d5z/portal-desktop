// Page extracted text before it crosses the local command response limit.
import { randomUUID } from 'node:crypto';

const PAGE_CHARS = 20_000;
const MAX_PAGES = 40;
const MAX_READS = 8;

type TextBlock = { type: 'text'; text: string };
type Page = { url?: string; title?: string; text: string };
type Reading = { owner: string; pages: Page[]; truncated: boolean; original?: unknown };

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export class WebReadHistory {
  private readings = new Map<string, Reading>();

  record(owner: string, value: unknown) {
    if (!object(value) || value.isError || !Array.isArray(value.content)) return value;
    const text = (value.content as unknown[]).filter((block): block is TextBlock =>
      object(block) && block.type === 'text' && typeof block.text === 'string');
    if (!text.length) return value;

    const reading: Reading = { owner, pages: [], truncated: false };
    if (JSON.stringify(value).length <= PAGE_CHARS) reading.original = value;
    else {
      for (const block of text) {
        let response: unknown;
        try { response = JSON.parse(block.text); } catch { response = undefined; }
        const sources = object(response) && Array.isArray(response.results) ? response.results.filter(object) : [];
        const pages = sources.length ? sources.map(source => ({
          url: typeof source.url === 'string' ? source.url : undefined,
          title: typeof source.title === 'string' ? source.title : undefined,
          text: typeof source.text === 'string' ? source.text : Array.isArray(source.highlights) ? source.highlights.join('\n') : '',
        })) : [{ text: block.text }];
        for (const page of pages) {
          for (let offset = 0; ; ) {
            if (reading.pages.length === MAX_PAGES) {
              reading.truncated = true;
              break;
            }
            let end = Math.min(offset + PAGE_CHARS, page.text.length);
            // Keep both UTF-16 code units of a character on the same page.
            if (end < page.text.length && /[\uDC00-\uDFFF]/.test(page.text[end])) end--;
            reading.pages.push({ ...page, text: page.text.slice(offset, end) });
            if (end === page.text.length) break;
            offset = end;
          }
          if (reading.truncated) break;
        }
        if (reading.truncated) break;
      }
    }
    const id = randomUUID();
    if (this.readings.size === MAX_READS) this.readings.delete(this.readings.keys().next().value!);
    this.readings.set(id, reading);
    return this.page(owner, `${id}.0`);
  }

  page(owner: string, cursor?: string) {
    const [id, indexText] = cursor ? cursor.split('.') : [];
    const reading = id ? [id, this.readings.get(id)] as const : [...this.readings].reverse().find(([, entry]) => entry.owner === owner);
    const index = indexText === undefined ? 0 : Number(indexText);
    if (!reading?.[1] || reading[1].owner !== owner || !Number.isSafeInteger(index) || index < 0)
      throw new Error('当前会话没有可读取的已缓存网页，或续读位置已失效。');
    const [readingId, entry] = reading;
    if (entry.original !== undefined && index === 0) return entry.original;
    const page = entry.pages[index];
    if (!page) throw new Error('网页续读位置已失效。');
    return { content: [{ type: 'text', text: JSON.stringify({
      ...page, page: index + 1, next_cursor: index + 1 < entry.pages.length ? `${readingId}.${index + 1}` : null,
      truncated: entry.truncated,
    }) }] };
  }
}
