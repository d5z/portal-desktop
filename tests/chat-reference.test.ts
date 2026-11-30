import { afterEach, expect, it, vi } from 'vitest';
import { ChatState, type ChatRuntime, type ChatSendOptions } from '../desktop/renderer/chat/models/chat';
import { createChatBridge } from '../desktop/renderer/chat/services/bridge';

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
      type: 'beings:scene-draft', id: 'fixture-request', text: '一起看 Portal 日志\n> fixture', expiresAt: Date.now() + 2500, ...data,
    } }));
  };
  const results = () => parent.postMessage.mock.calls.map(call => call[0]).filter(message => message.type === 'beings:scene-draft-result');
  return { state, bridge, runtime, send, results, parent, reasoning };
}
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
  f.state.files = [{ name: 'note.txt', type: 'text/plain', base64: 'bm90ZQ==', size: 4 }];
  f.send({ sceneId: 'main', reference: false, append: true, text: '请同步任务当前的待审核状态。' });
  expect(f.state.draft).toBe('我写好的内容\n\n请同步任务当前的待审核状态。');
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
  else f.state.files = [{ name: 'private.txt', type: 'text/plain', base64: 'cHJpdmF0ZQ==', size: 7 }];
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
it('sends a Town reply request immediately without replacing the visible draft or attachments', async () => {
  const f = fixture();
  f.state.draft = '保留手写草稿';
  f.state.files = [{ name: 'private.txt', type: 'text/plain', base64: 'cHJpdmF0ZQ==', size: 7 }];
  f.send({ type: 'beings:town-reply', text: '请回复这条 Town 消息' });
  expect(f.runtime.send).toHaveBeenCalledWith('请回复这条 Town 消息', []);
  expect(f.state.draft).toBe('保留手写草稿');
  expect(f.state.files).toHaveLength(1);
  f.bridge.dispose();
});

it('sends Work home requests only into the selected scene and preserves the composer', async () => {
  const f = fixture();
  f.runtime.send.mockImplementation((_text, _files, options: ChatSendOptions) => {
    options.onAdmission?.(true);
    return new Promise<void>(() => {});
  });
  f.state.currentScene = { sceneId: 'main' };
  f.state.draft = '主对话草稿';
  const input = { type: 'beings:work-home-send', revision: 'fixture', text: '请分配任务' };
  f.send({ ...input, id: 'wrong-scene', sceneId: 'other' });
  f.send({ ...input, id: 'expired', sceneId: 'main', expiresAt: Date.now() - 1 });
  f.send({ ...input, id: 'main-send', sceneId: 'main' });
  f.send({ ...input, id: 'explicit-work', sceneId: 'main', text: '/doc /工作 整理交付说明' });
  await Promise.resolve();
  const options = { preserveComposer: true, onAdmission: expect.any(Function) };
  expect(f.runtime.send.mock.calls).toEqual([['/work 请分配任务', [], options], ['/doc /工作 整理交付说明', [], options]]);
  expect(f.state.draft).toBe('主对话草稿');
  const receipts = f.parent.postMessage.mock.calls.map(call => call[0]).filter(message => message.type === 'beings:work-home-send-result');
  expect(receipts.map(({ id, ok }) => ({ id, ok }))).toEqual([
    { id: 'wrong-scene', ok: false }, { id: 'expired', ok: false }, { id: 'main-send', ok: true }, { id: 'explicit-work', ok: true },
  ]);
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
