import { t } from '../../locales/chat-runtime';
import { stripClientMessageContext } from '../services/local-file-context';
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
export function searchEntries(rows: HistoryMessage[], query: string): SearchEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  return rows
    .filter((row) => ['user', 'being', 'assistant'].includes(row.role))
    .flatMap((row) => {
      const text = stripSceneTransition(
          row.role === 'user'
            ? stripClientMessageContext(row.content)
            : beingReplyBody(row.content),
        ),
        position = text.toLocaleLowerCase().indexOf(needle);
      if (position < 0) return [];
      const scene = messageScene(row),
        start = Math.max(0, position - 55);
      const end = Math.max(start + 220, position + needle.length);
      return [
        {
          id: `history-${row.seq}`,
          text: (start ? '…' : '') + text.slice(start, end) + (text.length > end ? '…' : ''),
          sceneId: scene.sceneId || '',
          sceneLabel: scene.sceneLabel || '',
          role: row.role,
          at: row.at || '',
        },
      ];
    })
    .reverse()
    .slice(0, 200);
}
export class ConversationSearch {
  private remoteRows: HistoryMessage[] = [];
  private localRows: HistoryMessage[] = [];
  private cache?: HistoryCache;
  private cursor = 0;
  private epoch?: string;
  private loading?: Promise<void>;

  constructor(
    private request: (path: string, init?: RequestInit) => Promise<Response>,
    private currentCache?: () => HistoryCache,
  ) {}

  get rows(): HistoryMessage[] {
    if (this.currentCache?.() !== this.cache) return [];
    const rows = new Map(this.localRows.map((row) => [row.seq, row]));
    for (const row of this.remoteRows) rows.set(row.seq, mergeHistoryRow(rows.get(row.seq), row));
    return [...rows.values()].sort((a, b) => a.seq - b.seq);
  }

  async sync(signal: AbortSignal, progress: () => void) {
    const cache = this.currentCache?.();
    if (cache === this.cache && this.loading) return this.loading;
    const current = () => !signal.aborted && cache === this.currentCache?.();
    const loading = (async () => {
      if (cache !== this.cache) {
        this.cache = cache;
        this.epoch = cache?.epoch ?? undefined;
        this.cursor = 0;
        this.remoteRows = [];
        this.localRows = [];
      }
      if (cache) {
        const local = await cache.read();
        if (!current()) return;
        this.localRows = local?.messages ?? [];
        progress();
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
          this.remoteRows = [];
          this.localRows = [];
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
            this.remoteRows = [];
            this.cursor = 0;
            progress();
            continue;
          }
        }
        const page = normalizeHistoryRows(data.messages).filter((row) => row.seq > this.cursor);
        if (!page.length) break;
        this.remoteRows.push(...page);
        this.cursor = page[page.length - 1].seq;
        progress();
      }
    })().finally(() => {
      if (this.loading === loading) this.loading = undefined;
    });
    this.loading = loading;
    return loading;
  }
}
