import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GateStatusRow } from '../desktop/renderer/chat/components/status-row';
import { ChatState, type ChatItem } from '../desktop/renderer/chat/models/chat';
import { searchEntries } from '../desktop/renderer/chat/services/conversation-search';
import { HistoryCache } from '../desktop/renderer/chat/services/history-cache';
import { createChatRuntime } from '../desktop/renderer/chat/services/runtime';
import { SceneQueueStore } from '../desktop/renderer/chat/services/scene-queue';
import { isHistoryQuestion } from '../desktop/shared/chat-history';
import { gateMessage } from '../desktop/shared/work-gate-message';

// S1b 1.3: a message of the turn-end gate is kept by Heart as a user row. On the page it is a line from the system
// (闸 · 第 1 次), never a bubble of the person.

const title = '做活动报名页';
const id = 'work_1f0e8c2a-0000-4000-8000-000000000001';
const history = [
  { seq: 1, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:00Z', content: '报名页做得怎么样了' },
  { seq: 2, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:05Z', content: '还在做' },
  { seq: 3, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:06Z', content: gateMessage(title, id, 1) },
  { seq: 4, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:09Z', content: '我再看看' },
  { seq: 5, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:10Z', content: gateMessage(title, id, 2) },
  { seq: 6, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:14Z', content: '先放回去' },
];

describe('a gate message in the conversation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('location', new URL('https://fixture.test/loom.html?scene_id=a'));
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    vi.spyOn(HistoryCache.prototype, 'read').mockResolvedValue(null);
    vi.spyOn(HistoryCache.prototype, 'write').mockResolvedValue();
    vi.spyOn(HistoryCache.prototype, 'readScene').mockResolvedValue([]);
    vi.spyOn(SceneQueueStore.prototype, 'read').mockResolvedValue([]);
    vi.spyOn(SceneQueueStore.prototype, 'write').mockResolvedValue();
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each(['network', 'cache'])('is a system line and not the person\'s bubble when the history comes from the %s', async source => {
    if (source === 'cache') vi.mocked(HistoryCache.prototype.read).mockResolvedValue({ messages: history, lastSeq: 6 });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/api/history') return source === 'cache' ? Response.json({ messages: [] })
        : Response.json({ messages: history.filter(row => row.seq > Number(url.searchParams.get('after') || 0)) });
      if (url.pathname === '/api/stream/active') return new Response(null, { status: 204 });
      if (url.pathname === '/health') return new Response('OK fixture');
      return Response.json({ sbs_enabled: false });
    }));
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      const starting = runtime.start();
      await vi.advanceTimersByTimeAsync(100);
      await starting;

      const shown = state.items.filter(item => item.kind === 'message' || (item.kind === 'separator' && item.marker));
      expect(shown.map(item => item.kind === 'message' ? [item.role, item.text] : ['system', item.kind === 'separator' && item.gate])).toEqual([
        ['user', '报名页做得怎么样了'], ['being', '还在做'],
        ['system', { title, itemId: id, n: 1 }], ['being', '我再看看'],
        ['system', { title, itemId: id, n: 2 }], ['being', '先放回去'],
      ]);
      // The person said one thing, and it is the only bubble of theirs.
      const bubbles = state.items.filter(item => item.kind === 'message' && item.role === 'user');
      expect(bubbles).toHaveLength(1);
      expect(state.items.some(item => item.kind === 'message' && item.text.includes('回合结束闸'))).toBe(false);
      const gates = state.items.filter((item): item is Extract<ChatItem, { kind: 'separator' }> => item.kind === 'separator' && !!item.gate);
      expect(gates.map(item => item.text.replace(/ · [^·]* ·$/, ''))).toEqual(['· 闸 · 第 1 次', '· 闸 · 第 2 次']);
      expect(gates.map(item => item.historySeq)).toEqual([3, 5]);

      // What the page draws for such an item.
      const html = renderToStaticMarkup(createElement(GateStatusRow, { gate: gates[0].gate! }));
      expect(html).toContain('class="chat-status-row"');
      expect(html).toContain('data-tone="neutral"');
      expect(html).toContain('<strong>闸 · 第 1 次</strong>');
      expect(html).toContain(`「${title}」这一轮没交代去向，系统已自动提醒 Being 交代。这不是你发的消息。`);
      expect(html).not.toContain('回合结束闸');
      expect(renderToStaticMarkup(createElement(GateStatusRow, { gate: gates[1].gate! }))).toContain('<strong>闸 · 第 2 次</strong>');
    } finally { runtime.dispose(); }
  });

  it('is not one of the person\'s questions, and is not found as something the person said', () => {
    expect(history.filter(isHistoryQuestion).map(row => row.seq)).toEqual([1]);
    expect(isHistoryQuestion({ role: 'user', content: '回合结束闸是什么？' })).toBe(true);
    expect(searchEntries(history, '报名页').map(row => row.id)).toEqual(['history-1']);
    expect(searchEntries(history, '回合结束闸')).toEqual([]);
    expect(searchEntries([...history, { seq: 7, role: 'user', scene_id: 'a', content: '回合结束闸是什么？' }], '回合结束闸').map(row => row.id)).toEqual(['history-7']);
  });
});
