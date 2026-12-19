import { t } from '../locales/chat';
import type { RecentChatMessage } from '../../shared/chat/scenes';
import { historyText } from '../../shared/chat/content';
import { isHistoryQuestion } from '../../shared/chat/history';
import type { ChatProxy } from './proxy';

type Identity = { endpoint: string };
type HistoryState = {
  identity: Identity;
  cursor: number;
  epoch?: string;
  questions: RecentChatMessage[];
  pending?: Promise<RecentChatMessage[]>;
};

type HistoryRow = Pick<RecentChatMessage, 'seq' | 'role'> & {
  content: unknown;
  at?: string;
  scene_id?: string;
  scene_label?: string;
  scene_meta?: { scene_label?: string };
};

async function readPage(
  response: Response,
): Promise<{ messages: HistoryRow[] | null; epoch?: string }> {
  if ((!response.ok && response.status !== 409) || !response.body) {
    await response.body?.cancel();
    throw new Error(t('couldNotLoadRecentMessagesTry'));
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let text = '',
    bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 16 * 1024 * 1024) throw new Error(t('recentMessagesAreTooLargeTry'));
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const data = JSON.parse(text);
  const epoch =
    typeof data?.history_epoch === 'string' &&
    data.history_epoch.length > 0 &&
    data.history_epoch.length <= 256
      ? data.history_epoch
      : undefined;
  if (response.status === 409) {
    if (data?.code !== 'history_cursor_expired' || !epoch)
      throw new Error(t('couldNotLoadRecentMessagesTry'));
    return { messages: null, epoch };
  }
  if (!Array.isArray(data?.messages)) throw new Error(t('invalidFormatForRecentMessagesTry'));
  return { messages: data.messages, epoch };
}

/** Scan all scenes once, then read only new records. Keep at most 100 questions. */
export class RecentChatHistory {
  private state?: HistoryState;
  constructor(
    private proxy: Pick<ChatProxy, 'handle'>,
    private currentIdentity: () => Identity | null | undefined,
  ) {}

  async read(endpoint: string): Promise<RecentChatMessage[]> {
    const identity = this.currentIdentity();
    if (typeof endpoint !== 'string' || !endpoint || !identity || identity.endpoint !== endpoint)
      throw new Error(t('activityConnectionChanged'));
    if (this.state?.identity !== identity) this.state = { identity, cursor: 0, questions: [] };
    const state = this.state;
    if (state.pending) return state.pending;
    state.pending = this.sync(state).finally(() => {
      state.pending = undefined;
    });
    return state.pending;
  }

  private async sync(state: HistoryState): Promise<RecentChatMessage[]> {
    const signal = AbortSignal.timeout(60000);
    const check = () => {
      if (this.currentIdentity() !== state.identity)
        throw new Error(t('activityConnectionChanged'));
      signal.throwIfAborted();
    };
    while (true) {
      check();
      // `after=0` starts at the beginning; omitting it only returns the latest raw
      // records, which may contain no human questions during autonomous activity.
      const url = new URL(`beings://chat/api/history?limit=500&after=${state.cursor}`);
      if (state.epoch) url.searchParams.set('history_epoch', state.epoch);
      const response = await this.proxy.handle(
        new Request(url, {
          headers: { 'X-Portal-Being-Endpoint': state.identity.endpoint },
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        }),
      );
      const { messages: page, epoch } = await readPage(response);
      check();
      if (!page && epoch === state.epoch) throw new Error(t('couldNotLoadRecentMessagesTry'));
      if (epoch && epoch !== state.epoch) {
        state.epoch = epoch;
        if (state.cursor) {
          state.cursor = 0;
          state.questions = [];
          continue;
        }
      }
      // An expired empty history also needs a fresh request at cursor zero.
      if (!page) continue;
      if (!page.length) return [...state.questions];
      const advanced = page.filter(
        (row) => row && Number.isSafeInteger(row.seq) && row.seq > state.cursor,
      );
      if (!advanced.length) throw new Error(t('historyPaginationStalledTryAgainLater'));
      const questions: RecentChatMessage[] = [];
      for (const row of advanced) {
        if (row.role !== 'user') continue;
        const content = historyText(row.content);
        if (!content || !isHistoryQuestion({ ...row, content })) continue;
        questions.push({
          seq: row.seq,
          role: 'user',
          content: content.slice(0, 64000),
          at: typeof row.at === 'string' ? row.at : '',
          scene_id: typeof row.scene_id === 'string' ? row.scene_id : '',
          scene_label:
            typeof row.scene_label === 'string'
              ? row.scene_label
              : typeof row.scene_meta?.scene_label === 'string'
                ? row.scene_meta.scene_label
                : '',
        });
      }
      state.questions = [
        ...new Map([...state.questions, ...questions].map((row) => [row.seq, row])).values(),
      ]
        .sort((a, b) => b.seq - a.seq)
        .slice(0, 100);
      // Advance across replies, tools and markers too; none consume a question slot.
      state.cursor = Math.max(...advanced.map((row) => row.seq));
    }
  }
}
