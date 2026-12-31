import { afterEach, expect, it, vi } from 'vitest';
import { ChatState, type ChatRuntime } from '../../desktop/renderer/chat/models/chat';
import { createChatBridge } from '../../desktop/renderer/chat/services/bridge';
import { workProgressRows } from '../../desktop/renderer/chat/models/work-progress';
import { sceneProgressReader } from '../../desktop/renderer/work/runtime/scene-progress';
import { workRequests } from '../../desktop/renderer/work/services/requests';
import { HistoryCache } from '../../desktop/renderer/chat/history/history-cache';
import { createComposerDraft } from '../../desktop/renderer/chat/runtime/composer-draft';
import { ENVIRONMENT } from '../../desktop/shared/environment';
import { initializeLocale, locale, localeRuntime } from '../../desktop/shared/i18n';
import { beingThemeDraftPrompt, isBeingThemeDraft } from '../../desktop/shared/theme';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
function fixture() {
  const window = new EventTarget(), parent = { postMessage: vi.fn() };
  vi.stubGlobal('window', window); vi.stubGlobal('parent', parent);
  vi.stubGlobal('location', new URL('beings://chat/?revision=fixture'));
  const state = new ChatState(), bridge = createChatBridge(state);
  const runtime = { loadSbsState: async () => false, send: vi.fn(), refreshHistory: vi.fn(async () => {}) };
  const reasoning = vi.fn();
  bridge.start(runtime as unknown as ChatRuntime, { reasoning, panel() {}, theme() {}, reading() {}, search() {}, jump() {}, reveal() {}, focus() {}, scope() {} });
  const send = (data: Record<string, unknown> = {}, origin = 'beings://desktop', source: unknown = parent) => {
    window.dispatchEvent(Object.assign(new Event('message'), { source, origin, data: {
      type: 'beings:scene-draft', revision: 'fixture', id: 'fixture-request', text: '一起看 Portal 日志\n> fixture', expiresAt: Date.now() + 2500, ...data,
    } }));
  };
  const results = () => parent.postMessage.mock.calls.map(call => call[0]).filter(message => message.type === 'beings:scene-draft-result');
  return { state, bridge, runtime, send, results, parent, reasoning };
}
it('preserves a generated theme request across language switches, edits and queue recovery', () => {
  const f = fixture();
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const previous = locale;
  const remove = localeRuntime.addLanguage({ id: 'qaa', label: 'Test', fallback: 'en' });
  const unload = localeRuntime.register('common', 'qaa', { themeDraft: 'Test palette:' });
  const controller = new AbortController();
  const composer = createComposerDraft(f.state, controller.signal, () => 1, vi.fn(), vi.fn());
  const define = () => f.send({ type: 'beings:define-theme' });
  try {
    f.state.desktopThemeContext = { variant: 'dark', surface: '#111111', foreground: '#ffffff', accent: '#123456' };
    initializeLocale('en');
    const legacy = beingThemeDraftPrompt();
    initializeLocale('qaa');
    expect(isBeingThemeDraft(legacy)).toBe(true);
    expect(isBeingThemeDraft(beingThemeDraftPrompt())).toBe(true);
    f.state.draft = 'Earlier note';
    define();
    f.state.draft += ' Navy';
    initializeLocale('zh');
    unload();
    remove();
    define();
    const text = 'Earlier note\n\nTest palette: Navy';
    expect(f.state.draft).toBe(text);
    expect(composer.requestGuide(text, {})).toContain('being-theme');
    const entry = composer.stageQueuedSend(text)!;
    expect(entry.message.text).toBe(text);
    expect(f.state.draft).toBe('');
    const saved = structuredClone(entry.sendOptions);
    const restored = composer.stageQueuedSend(text, [], saved)!;
    expect(composer.requestGuide(text + ' and green', restored.sendOptions)).toContain('being-theme');
    expect(composer.requestGuide('A normal note', restored.sendOptions)).toBe('');
    expect(composer.requestGuide('Test palette: ordinary text', {})).toBe('');
    expect(f.runtime.send).not.toHaveBeenCalled();
  } finally {
    f.bridge.dispose();
    controller.abort();
    unload();
    remove();
    initializeLocale(previous);
  }
});
it('publishes fresh scene status after the history epoch rolls over without requiring another request', () => {
  const f = fixture();
  f.state.historyEpoch = 'old';
  f.send({ type: 'beings:scene-history-status-request', revision: 'fixture', sceneIds: ['scene'] });
  const stopped = { role: 'system', type: 'marker', scene_id: 'scene', content: '[breath interrupted]' };
  f.bridge.observeHistory([{ ...stopped, seq: 70 }]);
  f.state.historyEpoch = 'new';
  f.bridge.resetHistoryStatuses();
  f.bridge.observeHistory([{ ...stopped, seq: 1 }]);
  expect(f.parent.postMessage.mock.calls.map(([data]) => data)
    .filter(data => data.type === 'beings:scene-history-status').map(data => data.activity))
    .toEqual([{ scene: 'stopped' }, {}, { scene: 'stopped' }]);
  f.bridge.dispose();
});
it('discards a local history read that finishes after an epoch reset', async () => {
  const f = fixture();
  const read = vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([{ seq: 1, role: 'user', content: 'outdated' }]);
  try {
    f.state.historyEpoch = 'old';
    f.send({ type: 'beings:local-history-request', revision: 'fixture', endpoint: location.origin, id: 'old' });
    f.state.historyEpoch = 'new';
    f.bridge.resetHistoryStatuses();
    await vi.waitFor(() => expect(f.parent.postMessage.mock.calls.map(([data]) => data)
      .filter(data => data.type === 'beings:local-history-result')).toEqual([
        { type: 'beings:local-history-result', revision: 'fixture', endpoint: location.origin, id: 'old', ok: false },
      ]));
  } finally {
    read.mockRestore();
    f.bridge.dispose();
  }
});
it('copies complete Markdown through the desktop bridge and waits for a trusted acknowledgement', async () => {
  const f = fixture();
  const text = '**完整正文**\n\n1. 第一条\n2. 第二条';
  const copied = f.bridge.copyText(text);
  const request = f.parent.postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'beings:chat-copy');
  expect(request).toMatchObject({ text, revision: 'fixture' });
  let completed = false;
  void copied.then(() => { completed = true; });
  f.send({ type: 'beings:chat-edit-result', id: request.id, revision: 'fixture', ok: true }, 'https://untrusted.example');
  await Promise.resolve();
  expect(completed).toBe(false);
  f.send({ type: 'beings:chat-edit-result', id: request.id, revision: 'fixture', ok: true });
  await expect(copied).resolves.toBeUndefined();
  f.bridge.dispose();
});
it('reports clipboard failure instead of claiming success', async () => {
  const f = fixture();
  const copied = f.bridge.copyText('正文');
  const request = f.parent.postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'beings:chat-copy');
  f.send({ type: 'beings:chat-edit-result', id: request.id, revision: 'fixture', ok: false });
  await expect(copied).rejects.toThrow('Copy failed');
  f.bridge.dispose();
});
it('refreshes history from the current trusted shell without changing drafts or sending messages', async () => {
  const f = fixture();
  f.state.draft = '保留草稿';
  const request = { type: 'beings:chat-refresh', revision: 'fixture', id: 'refresh-1' };
  f.send(request, 'https://untrusted.example');
  f.send({ ...request, revision: 'stale' });
  expect(f.runtime.refreshHistory).not.toHaveBeenCalled();
  f.send(request);
  await Promise.resolve();
  expect(f.runtime.refreshHistory).toHaveBeenCalledOnce();
  expect(f.state.draft).toBe('保留草稿');
  expect(f.runtime.send).not.toHaveBeenCalled();
  expect(f.parent.postMessage.mock.calls.map(call => call[0])).toContainEqual({ type: 'beings:chat-refreshed', revision: 'fixture', id: 'refresh-1', ok: true });
  f.bridge.dispose();
});
it('places a log quotation in the existing draft and never sends a chat request', () => {
  const f = fixture();
  f.send();
  expect(f.state.draft).toBe('一起看 Portal 日志\n> fixture');
  expect(f.results()).toEqual([{ type: 'beings:scene-draft-result', id: 'fixture-request', ok: true, revision: 'fixture' }]);
  expect(f.runtime.send).not.toHaveBeenCalled();
  f.send({ type: 'beings:diagnostics-send' });
  expect(f.runtime.send).not.toHaveBeenCalled();
  f.bridge.dispose();
});
it('places a Work draft in the main chat only after the scene switch completes', async () => {
  const f = fixture();
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  let finish!: () => void;
  Object.assign(f.runtime, { selectScene: () => new Promise<void>(resolve => { finish = resolve; }) });
  f.state.currentScene.sceneId = 'secondary';
  f.send({ type: 'beings:session-select', revision: 'fixture', scene: { scene_id: 'main', scene_meta: { scene_label: '主对话' } } });
  const text = '/work 帮我创建一个任务：';
  f.send({ sceneId: 'main', reference: false, text });
  expect(f.state.draft).toBe('');
  expect(f.results()).toEqual([]);
  f.state.currentScene.sceneId = 'main';
  finish();
  await Promise.resolve();
  expect(f.state.draft).toBe(text);
  expect(f.results()[0]).toMatchObject({ ok: true });
  expect(f.runtime.send).not.toHaveBeenCalled();
  f.bridge.dispose();
});
it('appends Work updates to an existing draft and leaves sending to the composer', () => {
  const f = fixture();
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  f.state.currentScene.sceneId = 'main';
  f.state.draft = '我写好的内容';
  f.state.files = [{ draftId: 1, name: 'note.txt', type: 'text/plain', base64: 'bm90ZQ==', size: 4 }];
  f.send({ sceneId: 'main', reference: false, append: true, text: '请同步任务当前的待验收状态。' });
  expect(f.state.draft).toBe('我写好的内容\n\n请同步任务当前的待验收状态。');
  expect(f.state.files).toHaveLength(1);
  expect(f.results()[0]).toMatchObject({ ok: true, appended: true });
  f.send({ type: 'beings:work-dispatch' });
  f.send({ type: 'beings:work-result' });
  expect(f.runtime.send).not.toHaveBeenCalled();
  f.bridge.dispose();
});
it.each(['draft', 'attachment'])('preserves an existing %s when a log reference is requested', kind => {
  const f = fixture();
  if (kind === 'draft') f.state.draft = 'existing draft';
  else f.state.files = [{ draftId: 1, name: 'private.txt', type: 'text/plain', base64: 'cHJpdmF0ZQ==', size: 7 }];
  const before = { draft: f.state.draft, files: [...f.state.files] };
  f.send();
  expect(f.results()[0]).toMatchObject({ ok: false });
  expect({ draft: f.state.draft, files: f.state.files }).toEqual(before);
  expect(f.runtime.send).not.toHaveBeenCalled();
  f.bridge.dispose();
});
it('ignores expired drafts, untrusted frames and requests after disposal', () => {
  const f = fixture();
  f.send({ expiresAt: Date.now() - 1 });
  f.send({}, 'https://untrusted.example'); f.send({}, 'beings://desktop', {});
  expect(f.state.draft).toBe(''); expect(f.results()).toEqual([]);
  f.bridge.dispose(); f.send(); expect(f.state.draft).toBe('');
  expect(f.runtime.send).not.toHaveBeenCalled();
});
it.each([undefined, 'previous'])('ignores a draft, direct reply and settings from a different frame revision (%s)', revision => {
  const f = fixture();
  try {
    f.send({ revision });
    f.send({ revision, type: 'beings:town-reply' });
    f.send({ revision, type: 'beings:reasoning-display', show: true });
    expect(f.state.draft).toBe('');
    expect(f.results()).toEqual([]);
    expect(f.runtime.send).not.toHaveBeenCalled();
    expect(f.reasoning).not.toHaveBeenCalled();
  } finally { f.bridge.dispose(); }
});
it('allows Town replies only outside CN and keeps the visible draft and attachments', () => {
  const f = fixture();
  f.state.draft = '保留手写草稿';
  f.state.files = [{ draftId: 1, name: 'private.txt', type: 'text/plain', base64: 'cHJpdmF0ZQ==', size: 7 }];
  f.send({ type: 'beings:town-reply', text: '请回复这条 Town 消息' });
  if (ENVIRONMENT === 'cn') expect(f.runtime.send).not.toHaveBeenCalled();
  else expect(f.runtime.send).toHaveBeenCalledWith('请回复这条 Town 消息', []);
  expect(f.state.draft).toBe('保留手写草稿');
  expect(f.state.files).toHaveLength(1);
  f.bridge.dispose();
});

it('keeps the Work command at the start when offering to plan a new goal', () => {
  const f = fixture();
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  f.state.currentScene.sceneId = 'main';
  f.state.draft = '/doc 已写好的活动需求';
  const text = '帮我把下面的需求整理成一个目标，并拆成可执行的任务：';
  f.send({ sceneId: 'main', reference: false, append: true, text: '/work ' + text });
  expect(f.state.draft).toBe('/work /doc 已写好的活动需求\n\n' + text);
  expect(f.results()[0]).toMatchObject({ ok: true, appended: true });
  expect(f.runtime.send).not.toHaveBeenCalled();
  f.bridge.dispose();
});

it('forwards the explicit subagent configuration state from the trusted desktop shell', () => {
  const f = fixture();
  const updateSceneTasks = vi.fn();
  Object.assign(f.runtime, { updateSceneTasks });
  f.send({
    type: 'beings:scene-tasks', revision: 'fixture', endpoint: null,
    tasks: [], subagentReady: false, subagentConfigured: true, subagentEnabled: false,
  });
  expect(updateSceneTasks).toHaveBeenCalledWith([], false);
  expect(f.state.subagentConfigured).toBe(true);
  expect(f.state.subagentEnabled).toBe(false);
  f.bridge.dispose();
});

it('recovers alerts after cold and refresh failures without a focus event or a new work write', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const sessions = ['sub_removed', 'sub_visible'].map((id, createdAt) =>
    ({ id, sceneId: 'main', createdAt, status: 'failed' as const }));
  const alerts = () => workProgressRows(f.state.workSplits?.progress, sessions, 'main').map(row => row.id);
  const work = { endpoint: 'fixture', ...workRequests(() => 'fixture') };
  let hiddenProjectSessionIds: string[] | undefined;
  let reads = 0;
  let catalogs = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/internal/models')) {
      catalogs++;
      return Response.json([]);
    }
    reads++;
    return hiddenProjectSessionIds
      ? Response.json({ records: [], targets: [], hiddenProjectSessionIds })
      : Response.json({ error: 'unavailable' }, { status: 503 });
  });
  const reader = sceneProgressReader(work, 'main', progress =>
    f.send({ type: 'beings:work-splits', sceneId: 'main', progress }));
  try {
    await reader.refresh();
    expect(f.state.workSplits).toMatchObject({ unavailable: true, progress: null });
    expect(alerts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    hiddenProjectSessionIds = ['sub_removed'];
    await vi.advanceTimersByTimeAsync(2000);
    expect(alerts()).toEqual(['sub_visible']);
    expect(reads).toBe(3);
    expect(catalogs).toBe(2);
    expect(f.state.workSplits?.progress?.subagentModels).toEqual([]);
    expect(f.state.workSplits?.unavailable).toBe(false);

    hiddenProjectSessionIds = undefined;
    await reader.refresh();
    expect(f.state.workSplits?.unavailable).toBe(true);
    expect(alerts()).toEqual(['sub_visible']);
    hiddenProjectSessionIds = [];
    await vi.advanceTimersByTimeAsync(1000);
    expect(alerts()).toEqual(['sub_visible', 'sub_removed']);
    const confirmedReads = reads;
    await vi.advanceTimersByTimeAsync(60000);
    expect(reads).toBe(confirmedReads);
  } finally {
    reader.dispose();
    f.bridge.dispose();
  }
});

it.each(['dispose', 'being change', 'manual refresh'])('cancels a scheduled progress retry on %s', async change => {
  vi.useFakeTimers();
  const read = vi.fn().mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue({ records: [], targets: [] });
  const work = { endpoint: 'fixture', workRequest: read };
  vi.stubGlobal('fetch', async () => Response.json([]));
  const publish = vi.fn();
  const reader = sceneProgressReader(work, 'main', publish);
  await reader.refresh();
  expect(publish).toHaveBeenLastCalledWith(null);
  if (change === 'dispose') reader.dispose();
  if (change === 'being change') work.endpoint = 'other';
  if (change === 'manual refresh') await reader.refresh();
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledTimes(change === 'manual refresh' ? 2 : 1);
  if (change !== 'manual refresh') expect(publish).toHaveBeenCalledExactlyOnceWith(null);
  reader.dispose();
});

it('validates project visibility and retains the last confirmed list during a progress outage', () => {
  const f = fixture();
  const publish = (hiddenProjectSessionIds: unknown) => f.send({
    type: 'beings:work-splits', sceneId: 'main', progress: { records: [], targets: [], hiddenProjectSessionIds },
  });
  publish(['sub_old']);
  publish('sub_old');
  publish([42]);
  f.send({ type: 'beings:work-splits', sceneId: 'main', progress: null });
  expect(f.state.workSplits).toMatchObject({ unavailable: true, progress: { hiddenProjectSessionIds: ['sub_old'] } });
  publish([]);
  expect(f.state.workSplits).toMatchObject({ unavailable: false, progress: { hiddenProjectSessionIds: [] } });
  f.bridge.dispose();
});

it('keeps executor answers tied to the original Work request and a trusted reply', async () => {
  const f = fixture();
  f.state.currentScene.sceneId = 'main';
  const question = { prompt: '选择主题', options: ['深色', '浅色'], descriptions: ['夜间', '日间'] };
  const publish = (questions: unknown, planVersion: unknown = '2') => f.send({
    type: 'beings:work-splits',
    sceneId: 'main',
    progress: { records: [], targets: [{ id: 'work_one', stage: 'blocked', inputRequest: { id: 'turn-1', questions, planVersion } }] },
  });
  for (const questions of [[], [null], [{ ...question, options: [5] }],
    [{ ...question, descriptions: ['夜间'] }], [{ ...question, multiSelect: 'yes' }]]) publish(questions);
  publish([question], 2);
  expect(f.state.workSplits).toBeUndefined();
  publish([question]);
  expect(f.state.workSplits?.progress?.targets[0].inputRequest?.questions).toEqual([question]);
  const decision = { kind: 'input' as const, requestId: 'turn-1', planVersion: '2', answers: ['浅色'] };
  const pending = f.bridge.submitWorkDecision('work_one', decision);
  const request = f.parent.postMessage.mock.calls.at(-1)![0];
  expect(request).toMatchObject({ ...decision, type: 'beings:work-decision', revision: 'fixture', itemId: 'work_one', sceneId: 'main' });
  const reply = { type: 'beings:work-decision-result', id: request.id };
  f.send(reply, 'https://wrong.example');
  f.send({ ...reply, revision: 'old' });
  f.send({ ...reply, error: false });
  f.send({ ...reply, error: '问题已变化' });
  await expect(pending).rejects.toThrow('问题已变化');
  f.bridge.dispose();
});

it('accepts a syncing desktop task but rejects an unrecognized status', () => {
  const f = fixture();
  const updateSceneTasks = vi.fn();
  Object.assign(f.runtime, { updateSceneTasks });
  const message = { type: 'beings:scene-tasks', revision: 'fixture', endpoint: null, subagentReady: true };
  const task = { id: 'a', sceneId: 'room', status: 'unknown', createdAt: 1 };
  f.send({ ...message, tasks: [task] });
  f.send({ ...message, tasks: [{ ...task, status: 'invalid' }] });
  f.send({ ...message, tasks: [task, null] });
  f.send({ ...message, tasks: [{ ...task, turns: '1' }] });
  f.send({ ...message, tasks: [{ ...task, parentTaskId: 42 }] });
  expect(updateSceneTasks).toHaveBeenCalledTimes(1);
  expect(updateSceneTasks).toHaveBeenCalledWith([task], true);
  f.bridge.dispose();
});

it('applies the Portal history limit only to finished turns when forwarding live work', () => {
  const f = fixture();
  const updateSceneTasks = vi.fn();
  Object.assign(f.runtime, { updateSceneTasks });
  const publish = (tasks: object[]) => f.send({ type: 'beings:scene-tasks', endpoint: null, tasks });
  const history = Array.from({ length: 200 }, (_, i) =>
    ({ id: 'sub_' + i, sceneId: 'room', status: 'done', createdAt: i }));
  const live = [
    { id: 'sub_live', sceneId: 'room', status: 'running', createdAt: 201 },
    { id: 'sub_queue', sceneId: 'room', status: 'queued', createdAt: 202 },
  ];
  publish([...history, ...live]);
  publish([...history, { ...live[0], status: 'failed' }]);
  expect(updateSceneTasks).toHaveBeenCalledExactlyOnceWith([...history, ...live], false);
  f.bridge.dispose();
});

it('requests one-click subagent enablement and waits for the trusted shell result', async () => {
  const f = fixture();
  const enabled = f.bridge.enableSubagent();
  const request = f.parent.postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'beings:subagent-enable');
  expect(request).toMatchObject({ revision: 'fixture' });
  f.send({ type: 'beings:subagent-enable-result', id: request.id, revision: 'fixture', ok: true });
  await expect(enabled).resolves.toBe(true);
  f.bridge.dispose();
});

it('publishes SBS activity changes to the header without repeating unchanged state and unsubscribes on close', () => {
  const f = fixture();
  const activity = () => f.parent.postMessage.mock.calls.map(call=>call[0]).filter(m=>m.type==='beings:sbs-activity');
  expect(activity()).toEqual([{type:'beings:sbs-activity',origin:null,phase:null,revision:'fixture'}]);
  f.state.sbsStreamingOrigin='callback';f.state.changed();f.state.changed();
  expect(activity().at(-1)).toMatchObject({origin:'callback'});
  expect(activity()).toHaveLength(2);
  f.state.sbsActivityPhase='working';f.state.changed();f.state.changed();
  expect(activity().at(-1)).toMatchObject({origin:'callback',phase:'working'});
  expect(activity()).toHaveLength(3);
  f.state.sbsStreamingOrigin=undefined;f.state.changed();
  expect(activity().at(-1)).toMatchObject({origin:null});
  f.bridge.dispose();f.state.sbsStreamingOrigin='callback';f.state.changed();
  expect(activity()).toHaveLength(4);
});

it('accepts only boolean reasoning preferences from the trusted parent', () => {
  const f = fixture();
  f.send({type: 'beings:reasoning-display', show: true}, 'https://untrusted.example');
  f.send({type: 'beings:reasoning-display', show: true}, 'beings://desktop', {});
  f.send({type: 'beings:reasoning-display', show: 'true'});
  expect(f.reasoning).not.toHaveBeenCalled();
  f.send({type: 'beings:reasoning-display', show: true});
  f.send({type: 'beings:reasoning-display', show: false});
  expect(f.reasoning.mock.calls).toEqual([[true], [false]]);
  f.bridge.dispose();
});

it('requests shell preferences after the chat listener is ready', () => {
  const f = fixture();
  expect(f.parent.postMessage.mock.calls.map(call => call[0])).toContainEqual({type:'beings:appearance-request',revision:'fixture'});
  f.bridge.dispose();
});

it('replaces and clears plugin appearance without retaining colors from the previous theme', () => {
  const values = new Map<string,string>(), attributes = new Set<string>();
  vi.stubGlobal('document', {documentElement: {
    style: {setProperty: (key:string,value:string)=>values.set(key,value), removeProperty: (key:string)=>values.delete(key)},
    toggleAttribute: (key:string,on:boolean)=>on ? attributes.add(key) : attributes.delete(key),
  }});
  vi.stubGlobal('CSS', {supports: (_property:string,value:string)=>value !== 'invalid'});
  const f=fixture();
  const first={type:'beings:dsh-appearance',theme:'dark',colors:{'--bg':'#282a36','--text':'#f8f8f2','--chat-sent':'#44475a','--unexpected':'red'},fonts:{'--font-sans':'Arial'}};
  f.send(first,'https://untrusted.example');expect(values.size).toBe(0);
  f.send(first);
  expect(values.get('--chat-sent')).toBe('#44475a');expect(values.has('--unexpected')).toBe(false);
  expect(attributes.has('data-plugin-theme')).toBe(true);
  f.send({type:'beings:dsh-appearance',theme:'light',colors:{'--bg':'white','--text':'invalid'},fonts:{}});
  expect(values.get('--bg')).toBe('white');expect(values.has('--text')).toBe(false);
  expect(values.has('--chat-sent')).toBe(false);expect(values.has('--font-sans')).toBe(false);
  f.send({type:'beings:dsh-appearance',theme:'light',colors:{}});
  expect(values.size).toBe(0);expect(attributes.has('data-plugin-theme')).toBe(false);
  f.bridge.dispose();
});
