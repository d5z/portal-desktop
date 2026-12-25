import { isHistoryQuestion } from '../../../shared/chat/history';
import type { ChatSceneActivity } from '../../../shared/chat/activity';
import { normalizeHistoryRows, type HistoryCache, type HistoryMessage } from './history-cache';

// New questions and replies clear previous execution labels. Unrelated rows leave them alone.
function historyStatus(row: HistoryMessage): 'stopped' | null | undefined {
  if (row.proactive) return;
  if (row.from === 'system' || row.type === 'marker') {
    if (/^\[breath interrupted\b/i.test(row.content)) return 'stopped';
    return;
  }
  if (isHistoryQuestion(row)) return null;
  if (
    (row.role === 'being' || row.role === 'assistant') &&
    row.from !== 'partial' &&
    row.from !== 'act_talk' &&
    row.content.trim()
  )
    return null;
}

export class SceneHistoryStatuses {
  private latest = new Map<string, { seq: number; status: 'stopped' | null }>();
  private published = '';

  constructor(
    private sceneIds: Set<string>,
    private publish: (activity: Record<string, ChatSceneActivity>) => void,
  ) {}

  observe(rows: HistoryMessage[]) {
    for (const row of rows) {
      const id = row.scene_id;
      if (!id || !this.sceneIds.has(id) || row.seq < (this.latest.get(id)?.seq ?? 0)) continue;
      const status = historyStatus(row);
      if (status !== undefined) this.latest.set(id, { seq: row.seq, status });
    }
    const outcomes = Object.fromEntries(
      [...this.latest].flatMap(([id, { status }]) => (status ? [[id, status]] : [])),
    );
    const signature = JSON.stringify(outcomes);
    if (signature === this.published) return;
    this.published = signature;
    this.publish(outcomes);
  }

  reset() {
    this.latest.clear();
    this.observe([]);
  }

  async recover(
    cache: HistoryCache,
    request: (path: string, init: RequestInit) => Promise<Response>,
    signal: AbortSignal,
  ) {
    const cached = (
      await Promise.all(
        [...this.sceneIds].map((id) =>
          cache.readScene(id, 1, (row) => historyStatus(row) !== undefined),
        ),
      )
    ).flat();
    signal.throwIfAborted();
    this.observe(cached);

    const missing = new Set([...this.sceneIds].filter((id) => !this.latest.has(id)));
    if (!missing.size) return;
    // Walk the existing history cursor once for scenes outside the startup window.
    const scanSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    const found = new Map<string, HistoryMessage>();
    let cursor = 0;
    let epoch = cache.epoch;
    const remoteNext = cache.remoteNext;
    while (true) {
      const response = await request(
        `/api/history?limit=500&after=${cursor}${epoch ? `&history_epoch=${encodeURIComponent(epoch)}` : ''}`,
        { cache: 'no-store', signal: scanSignal },
      );
      if (!response.ok && response.status !== 409) {
        await response.body?.cancel();
        return;
      }
      const data = response.status === 204 ? {} : await response.json();
      scanSignal.throwIfAborted();
      if (
        response.status === 409 &&
        (data.code !== 'history_cursor_expired' ||
          typeof data.history_epoch !== 'string' ||
          !data.history_epoch ||
          data.history_epoch === epoch)
      )
        return;
      if (
        typeof data.history_epoch === 'string' &&
        data.history_epoch &&
        data.history_epoch !== epoch
      ) {
        const restart = cursor > 0 || response.status === 409;
        if (this.latest.size || found.size) {
          found.clear();
          this.reset();
          for (const id of this.sceneIds) missing.add(id);
        }
        epoch = data.history_epoch;
        cursor = 0;
        if (restart) continue;
      }
      const page = normalizeHistoryRows(data.messages);
      const next = page.at(-1)?.seq ?? cursor;
      if (next <= cursor) break;
      // The status scan sees the global page before filtering by scene.
      // Share only confirmed neighbors, never the possibly truncated prefix.
      if (epoch === cache.epoch && remoteNext === cache.remoteNext)
        cache.rememberPage(page, { after: cursor });
      for (const row of page) {
        if (
          row.seq > cursor &&
          row.scene_id &&
          missing.has(row.scene_id) &&
          historyStatus(row) !== undefined
        )
          found.set(row.scene_id, row);
      }
      cursor = next;
    }
    // Keep recovered records available offline without moving the transcript's sync cursor.
    if (found.size && epoch === cache.epoch) await cache.write([...found.values()], 0);
    signal.throwIfAborted();
    this.observe([...found.values()]);
  }
}
