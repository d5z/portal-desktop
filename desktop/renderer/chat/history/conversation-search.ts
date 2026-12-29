import { t } from '../../locales/chat-runtime';
import { visibleUserText } from '../services/user-message-text';
import { beingReplyBody } from '../models/being-reply';
import {
  mergeHistoryRow,
  normalizeHistoryRows,
  type HistoryCache,
  type HistoryMessage,
} from './history-cache';
import { messageScene, stripSceneTransition } from '../models/scenes';
export interface SearchEntry {
  id: string;
  text: string;
  sceneId: string;
  sceneLabel: string;
  role: string;
  at: string;
}
function searchEntry(row: HistoryMessage, text: string): SearchEntry {
  const scene = messageScene(row);
  return {
    id: `history-${row.seq}`,
    text,
    sceneId: scene.sceneId || '',
    sceneLabel: scene.sceneLabel || '',
    role: row.role,
    at: row.at || '',
  };
}

export function searchEntries(rows: HistoryMessage[], query: string): SearchEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  return rows
    .filter((row) => ['user', 'being', 'assistant'].includes(row.role))
    .flatMap((row) => {
      const text =
          row.role === 'user'
            ? visibleUserText(row.content, row.scene_id)
            : stripSceneTransition(beingReplyBody(row.content)),
        position = text.toLocaleLowerCase().indexOf(needle);
      if (position < 0) return [];
      const start = Math.max(0, position - 55);
      const end = Math.max(start + 220, position + needle.length);
      const excerpt = (start ? '…' : '') + text.slice(start, end) + (text.length > end ? '…' : '');
      return [searchEntry(row, structuredClone(excerpt))];
    })
    .reverse()
    .slice(0, 200);
}
export class ConversationSearch {
  private matches = new Map<number, HistoryMessage>();
  private cache?: HistoryCache;
  private cursor = 0;
  private epoch?: string;
  private loading?: { signal: AbortSignal; promise: Promise<void> };
  private query = '';

  constructor(
    private request: (path: string, init?: RequestInit) => Promise<Response>,
    private currentCache?: () => HistoryCache,
  ) {}

  get rows() {
    return this.currentCache?.() === this.cache
      ? [...this.matches.values()].sort((a, b) => a.seq - b.seq)
      : [];
  }

  entries(query: string) {
    return query === this.query
      ? this.rows.reverse().map((row) => searchEntry(row, row.content))
      : [];
  }

  // Search holds short excerpts only. Navigation reads the original by sequence.
  private collect(page: HistoryMessage[]) {
    for (const incoming of page) {
      const row = mergeHistoryRow(this.matches.get(incoming.seq), incoming);
      const excerpt = this.query
        ? searchEntries([row], this.query)[0]?.text
        : structuredClone(
            (row.role === 'user' ? visibleUserText(row.content, row.scene_id) : row.content).slice(
              0,
              720,
            ),
          );
      if (excerpt === undefined) this.matches.delete(row.seq);
      else this.matches.set(row.seq, { ...row, content: excerpt });
    }
    if (this.matches.size > 200)
      this.matches = new Map(this.rows.slice(-200).map((row) => [row.seq, row]));
  }

  async sync(signal: AbortSignal, progress: () => void, query = '') {
    const cache = this.currentCache?.();
    if (
      cache === this.cache &&
      query === this.query &&
      this.loading &&
      !this.loading.signal.aborted
    )
      return this.loading.promise;
    const current = () =>
      !signal.aborted && cache === this.currentCache?.() && this.query === query;
    const loading = (async () => {
      if (cache !== this.cache || this.query !== query) {
        this.cache = cache;
        this.query = query;
        this.epoch = cache?.epoch ?? undefined;
        this.cursor = 0;
        this.matches.clear();
      }
      if (cache) {
        const local = await cache.read(200, false);
        if (!current()) return;
        let batch = local?.messages ?? [];
        this.collect(batch);
        progress();
        while (current() && batch.length === 200 && this.matches.size < 200) {
          batch = await cache.readBefore(batch[0].seq, 200);
          if (!current()) return;
          this.collect(batch);
        }
      }
      while (current()) {
        const version = this.epoch ? `&history_epoch=${encodeURIComponent(this.epoch)}` : '';
        const response = await this.request(
          `/api/history?limit=500&after=${this.cursor}${version}`,
          {
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
            cache: 'no-store',
          },
        );
        if (!current() || response.status === 204) return;
        if (!response.ok && response.status !== 409) throw new Error(t('couldNotLoadChatHistory'));
        const data = await response.json();
        if (!current()) return;
        const epoch = (typeof data.history_epoch === 'string' && data.history_epoch) || undefined;
        // A live cache belongs to the runtime. Search must never switch it independently.
        if (cache && (response.status === 409 || epoch !== (cache.epoch ?? undefined))) {
          this.matches.clear();
          this.cursor = 0;
          progress();
          throw new Error(t('couldNotLoadChatHistory'));
        }
        if (
          response.status === 409 &&
          (data.code !== 'history_cursor_expired' || !epoch || epoch === this.epoch)
        )
          throw new Error(t('couldNotLoadChatHistory'));
        if (epoch && epoch !== this.epoch) {
          this.epoch = epoch;
          if (this.cursor || response.status === 409) {
            this.matches.clear();
            this.cursor = 0;
            progress();
            continue;
          }
        }
        const page = normalizeHistoryRows(data.messages).filter((row) => row.seq > this.cursor);
        if (!page.length) break;
        this.collect(page);
        this.cursor = page[page.length - 1].seq;
        progress();
      }
    })().finally(() => {
      if (this.loading?.promise === loading) this.loading = undefined;
    });
    this.loading = { signal, promise: loading };
    return loading;
  }
}
