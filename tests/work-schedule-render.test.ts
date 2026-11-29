import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPluginServices, type PluginCallContext } from '../desktop/main/plugins/services';
import { ScheduleStatusRow } from '../desktop/renderer/chat/components/status-row';
import { ChatState, type ChatItem } from '../desktop/renderer/chat/models/chat';
import { searchEntries } from '../desktop/renderer/chat/services/conversation-search';
import { HistoryCache } from '../desktop/renderer/chat/services/history-cache';
import { createChatRuntime } from '../desktop/renderer/chat/services/runtime';
import { SceneQueueStore } from '../desktop/renderer/chat/services/scene-queue';
import { isHistoryQuestion } from '../desktop/shared/chat-history';
import { parsePluginManifest } from '../desktop/shared/plugins';
import { parseGateMessage } from '../desktop/shared/work-gate-message';
import { withWorkHere } from '../desktop/shared/work-here-block';
import { isClientMessage, parseScheduleMessage, scheduleMessage } from '../desktop/shared/work-schedule-message';

// S3 1.5: a message of the scheduler is kept by Heart as a user row, with 我在哪 in front of it. On the page it is a
// line from the system (排程 · 下一件), never a bubble of the person, like a message of the turn-end gate.

const id = 'work_1f0e8c2a-0000-4000-8000-000000000001';
const here = (title: string) => `目标：「${title}」（${id}）\n另外：排队 1 件，在做 0 件，等人 0 件，等别人 0 件`;
const next = withWorkHere(scheduleMessage('next', '订会议室'), here('订会议室'));
const due = withWorkHere(scheduleMessage('due', '定场地'), here('定场地'));
const history = [
  { seq: 1, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:00Z', content: withWorkHere('开始吧', here('搭报名表')) },
  { seq: 2, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:05Z', content: '报名表做完了' },
  { seq: 3, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:06Z', content: next },
  { seq: 4, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:09Z', content: '会议室订好了' },
  { seq: 5, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:10Z', content: due },
  { seq: 6, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:14Z', content: '场地也定了' },
];

describe('a schedule message', () => {
  it('has one fixed form, read back with or without 我在哪 in front of it', () => {
    expect(scheduleMessage('next', '订会议室')).toBe('【排程】下一件：『订会议室』。');
    expect(scheduleMessage('due', '定场地')).toBe('【排程】到点了：『定场地』。');
    expect(parseScheduleMessage(scheduleMessage('next', '订会议室'))).toEqual({ label: '排程 · 下一件', title: '订会议室' });
    expect(parseScheduleMessage(next)).toEqual({ label: '排程 · 下一件', title: '订会议室' });
    expect(parseScheduleMessage(due)).toEqual({ label: '排程 · 到点了', title: '定场地' });
    // A title may hold the marks the message is built with.
    expect(parseScheduleMessage(scheduleMessage('next', '改『首页』。再发'))).toEqual({ label: '排程 · 下一件', title: '改『首页』。再发' });
    // What a person typed is theirs, also when it talks about the scheduler or starts like its message.
    for (const typed of ['下一件：『订会议室』。', '【排程】是什么？', '【排程】下一件：『订会议室』。然后呢', '请看 【排程】下一件：『订会议室』。'])
      expect(parseScheduleMessage(typed)).toBeUndefined();
    // A lost run's message says after the title why it was called lost.
    const lost = scheduleMessage('lost', '写调研', '执行器失联超过 15 分钟。没能确认它起的进程都停了，可能还有副作用在跑。');
    expect(lost).toBe('【排程】执行失联：『写调研』。执行器失联超过 15 分钟。没能确认它起的进程都停了，可能还有副作用在跑。');
    expect(parseScheduleMessage(withWorkHere(lost, here('写调研')))).toEqual({ label: '排程 · 执行失联', title: '写调研' });
    expect(isClientMessage(lost)).toBe(true);
    expect(parseScheduleMessage('【排程】执行失联：『写调研』')).toBeUndefined();
    expect(isClientMessage(next)).toBe(true);
    expect(parseGateMessage(next)).toBeUndefined();
    expect(isClientMessage('开始吧')).toBe(false);
  });
});

describe('a schedule message in the conversation', () => {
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
      expect(shown.map(item => item.kind === 'message' ? [item.role, item.text] : ['system', item.kind === 'separator' && item.schedule])).toEqual([
        ['user', '开始吧'], ['being', '报名表做完了'],
        ['system', { label: '排程 · 下一件', title: '订会议室' }], ['being', '会议室订好了'],
        ['system', { label: '排程 · 到点了', title: '定场地' }], ['being', '场地也定了'],
      ]);
      // The person said one thing, and it is the only bubble of theirs.
      expect(state.items.filter(item => item.kind === 'message' && item.role === 'user')).toHaveLength(1);
      expect(state.items.some(item => item.kind === 'message' && item.text.includes('【排程】'))).toBe(false);
      const rows = state.items.filter((item): item is Extract<ChatItem, { kind: 'separator' }> => item.kind === 'separator' && !!item.schedule);
      expect(rows.map(item => item.text.replace(/ · [^·]* ·$/, ''))).toEqual(['· 排程 · 下一件', '· 排程 · 到点了']);
      expect(rows.map(item => item.historySeq)).toEqual([3, 5]);
      expect(rows.every(item => !item.gate)).toBe(true);

      // What the page draws for such an item.
      const html = renderToStaticMarkup(createElement(ScheduleStatusRow, { schedule: rows[0].schedule! }));
      expect(html).toContain('class="chat-status-row"');
      expect(html).toContain('data-tone="neutral"');
      expect(html).toContain('<strong>排程 · 下一件</strong>');
      expect(html).toContain('系统把「订会议室」递给了 Being。这不是你发的消息。');
      expect(html).not.toContain('【排程】');
      expect(renderToStaticMarkup(createElement(ScheduleStatusRow, { schedule: rows[1].schedule! }))).toContain('<strong>排程 · 到点了</strong>');
    } finally { runtime.dispose(); }
  });

  it('is not one of the person\'s questions, and is not found as something the person said', () => {
    expect(history.filter(isHistoryQuestion).map(row => row.seq)).toEqual([1]);
    expect(isHistoryQuestion({ role: 'user', content: '【排程】是什么？' })).toBe(true);
    expect(searchEntries(history, '会议室').map(row => row.id)).toEqual(['history-4']);
    expect(searchEntries(history, '排程')).toEqual([]);
    expect(searchEntries(history, '下一件')).toEqual([]);
    expect(searchEntries([...history, { seq: 7, role: 'user', scene_id: 'a', content: '排程是怎么排的？' }], '排程').map(row => row.id)).toEqual(['history-7']);
  });

  it('is left out of the history a plugin reads', async () => {
    const manifest = parsePluginManifest({ schemaVersion: 1, apiVersion: 1, minSdkVersion: '1.1.0', id: 'example.sdk', name: 'SDK fixture', version: '1.1.0', author: 'Test', description: 'SDK test', entry: 'index.html', capabilities: ['being.chat'], contributes: { views: [{ id: 'board', title: 'Board' }] } });
    const context: PluginCallContext = { manifest, signal: new AbortController().signal, emit: vi.fn(), check: vi.fn() };
    const handle = vi.fn(async (_request: Request) => Response.json({ messages: history.map(({ seq: _seq, ...row }) => row) }));
    const services = createPluginServices({ contextKey: () => 'a', being: () => ({ connected: true, name: 'Test Being', sceneId: 'a', sceneLabel: 'A' }), endpoint: () => 'http://localhost:9999',
      town: vi.fn(async () => ({ ok: true as const, data: { seeds: [] }, fetchedAt: '' })), proxy: { handle }, confirmChat: vi.fn(async () => true) });
    expect(await services.call('being.history', { limit: 10 }, context)).toEqual({ sceneId: 'a', messages: [
      { role: 'user', content: '开始吧', at: '2026-11-29T10:00:00Z' },
      { role: 'assistant', content: '报名表做完了', at: '2026-11-29T10:00:05Z' },
      { role: 'assistant', content: '会议室订好了', at: '2026-11-29T10:00:09Z' },
      { role: 'assistant', content: '场地也定了', at: '2026-11-29T10:00:14Z' },
    ] });
    // The limit counts what is shown: a schedule message does not take the place of one.
    expect((await services.call('being.history', { limit: 3 }, context) as { messages: { content: string }[] }).messages.map(row => row.content)).toEqual(['报名表做完了', '会议室订好了', '场地也定了']);
  });
});
