import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatState, type Message } from '../../desktop/renderer/chat/models/chat';
import { createSceneRuntime } from '../../desktop/renderer/chat/runtime/scenes';
import { createStreamRuntime, type StreamRuntime } from '../../desktop/renderer/chat/runtime/stream';
import { HistoryCache } from '../../desktop/renderer/chat/history/history-cache';
import { SceneQueueStore } from '../../desktop/renderer/chat/runtime/queue';

function historySession() {
  const state = new ChatState();
  const streams: StreamRuntime[] = [];
  const runtime = createSceneRuntime(state, {}, (local, options) => {
    const stream = createStreamRuntime(local, options);
    streams.push(stream);
    return stream;
  });
  return { state, runtime, streams };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('location', new URL('https://fixture.test/chat.html?scene_id=a'));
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

const queuedRef = 'send_12345678-1234-4234-9234-123456789abc';
it.each([
  ['exact', 3, null, 'a', queuedRef, true],
  ['before cursor', 2, null, 'a', queuedRef, false],
  ['replaced epoch', 3, 'replacement', 'a', queuedRef, false],
  ['another room', 3, null, 'b', queuedRef, false],
  ['another attempt', 3, null, 'a', queuedRef.slice(0,-1)+'d', false],
  ['no receipt', 3, null, 'a', undefined, false],
  ['empty', 0, null, 'a', undefined, false],
  ['failed', 0, null, 'a', undefined, false],
  ['legacy', 3, null, 'a', queuedRef, false],
] as const)('checks history without replaying a POST (%s)', async (kind, seq, epoch, scene, ref, accepted) => {
  const text = '再核对一遍库存';
  const createdAt = Date.now();
  vi.mocked(SceneQueueStore.prototype.read).mockResolvedValue([{
    id: 'pending', endpoint: 'fixture', scene: { sceneId: 'a' }, text, files: [], createdAt,
    phase: 'sending', ...(kind === 'legacy' ? {} : { queuedRef, historyFloor: { epoch: null, seq: 2 } }),
  }]);
  const post = vi.fn(() => new Promise<Response>(() => {}));
  const history = { seq, role: 'user', scene_id: scene, scene_meta: {client_ref:ref}, content: text,
    at: new Date(createdAt + (accepted ? 86400000 : 0)).toISOString() };
  let visible = false;
  vi.stubGlobal('fetch', async (input: string) => {
    switch (new URL(input).pathname) {
      case '/api/history':
        if (visible && kind === 'failed') return new Response(null, {status:503});
        return Response.json({ messages: visible && seq ? [history] : [], history_epoch: epoch });
      case '/api/stream/active': return new Response(null, { status: 204 });
      case '/api/chat/stream': return post();
      default: return Response.json({});
    }
  });
  const { state, runtime } = historySession();
  try {
    await runtime.start();
    const item = state.items.find((i): i is Message => i.kind === 'message' && !!i.queued)!;
    expect(item.retry).toBeUndefined();
    visible = true;
    const check = item.reviewQueued!;
    await Promise.all([check(), check()]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(state.queued).toBe(accepted ? 0 : 1);
    expect(post).not.toHaveBeenCalled();
    if (accepted) expect(SceneQueueStore.prototype.write).toHaveBeenCalledExactlyOnceWith('pending');
    else expect(SceneQueueStore.prototype.write).not.toHaveBeenCalled();
    if (kind === 'failed') expect(item.queueNotice).toContain('未能读取历史');
  } finally { runtime.dispose(); }
});

it.each([['direct', 'network'], ['cross-scene', 'network'], ['direct', 'cache'], ['cross-scene', 'cache']])('keeps %s user bubbles through %s rebuilds, acceptance, streaming and history confirmation', async (mode, source) => {
  const text = '这条消息必须一直可见';
  const history: any[] = [{ seq: 1, role: 'user', scene_id: mode === 'direct' ? 'a' : 'b', content: text }];
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  let accept!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === '/api/history') return Response.json({ messages: history.filter(m => m.seq > Number(url.searchParams.get('after') || 0)) });
    if (url.pathname === '/api/stream/active') return new Response(null, { status: 204 });
    if (url.pathname === '/health') return new Response('OK fixture');
    if (url.pathname === '/api/chat/stream') return new Promise<Response>(resolve => { accept = resolve; });
    return Response.json({ sbs_enabled: false });
  }));
  const { state, runtime, streams } = historySession();
  const users = () => state.items.filter((i): i is Message => i.kind === 'message' && i.role === 'user' && i.text === text && i.historySeq !== 1);
  const rebuild = async () => {
    const pending = streams[0].reconcileHistory({ full: true });
    await vi.advanceTimersByTimeAsync(100);
    await pending;
  };
  try {
    const starting = runtime.start();
    await vi.advanceTimersByTimeAsync(100);
    await starting;
    if (source === 'cache') vi.mocked(HistoryCache.prototype.read).mockImplementation(async () => ({ messages: [...history], lastSeq: history.at(-1).seq }));
    if (mode === 'cross-scene') {
      await runtime.send('另一个场景正在工作');
      await runtime.selectScene({ sceneId: 'b', strict: true });
    }
    await runtime.send(text);
    const bubble = users()[0];
    expect(bubble).toBeDefined();
    if (mode === 'cross-scene') {
      expect(bubble.queued).toBe(true);
      await rebuild();
      expect(users()).toEqual([bubble]);
      history.push({ seq: 2, role: 'assistant', scene_id: 'a', content: '完成' });
      accept(Response.json({ queued: true }, { status: 202 }));
      await vi.advanceTimersByTimeAsync(2500);
      await runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(2500);
      expect(bubble.queued).toBe(false);
    }
    // Observe every published state, not merely the final successful request.
    const snapshots: any[][] = [];
    state.subscribe(() => snapshots.push([...users()]));
    await rebuild(); // POST still pending; history does not contain this user.
    expect(users()).toEqual([bubble]);
    accept(new Response(new ReadableStream({ start(controller) { controllers.push(controller); } })));
    await vi.advanceTimersByTimeAsync(20);
    controllers[0].enqueue(new TextEncoder().encode(`event: content_block_delta\ndata: ${JSON.stringify({ scene_id: state.currentScene.sceneId, delta: { text: '正在处理' } })}\n\n`));
    await vi.advanceTimersByTimeAsync(20);
    await rebuild();
    expect(users()).toEqual([bubble]);
    history.push({ seq: 3, role: 'user', scene_id: state.currentScene.sceneId, content: text });
    await rebuild();
    expect(users()).toEqual([bubble]);
    expect(bubble.historySeq).toBe(3);
    await runtime.refreshHistory();
    expect(users()).toHaveLength(1);
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.every(items => items.length === 1 && items[0] === bubble)).toBe(true);
  } finally { controllers.forEach(controller => controller.close()); runtime.dispose(); }
});


it.each(['network','cache'])('restores older assistant replies during an active scene %s rebuild',async source=>{
  const history=[{seq:1,role:'user',scene_id:'a',content:'old question'},{seq:2,role:'assistant',scene_id:'a',content:'old answer'}];
  vi.stubGlobal('fetch',vi.fn(async(input:string)=>{
    const url=new URL(input);
    if(url.pathname==='/api/history')return Response.json({messages:history.filter(m=>m.seq>Number(url.searchParams.get('after')||0))});
    if(url.pathname==='/api/stream/active')return new Response(null,{status:204});
    if(url.pathname==='/health')return new Response('OK fixture');
    if(url.pathname==='/api/chat/stream')return new Promise<Response>(()=>{});
    return Response.json({sbs_enabled:false});
  }));
  const { state, runtime, streams } = historySession();
  const replies=()=>state.items.filter((m:any)=>m.kind==='message'&&m.text==='old answer');
  try{
    const starting=runtime.start();await vi.advanceTimersByTimeAsync(100);await starting;
    expect(replies()).toHaveLength(1);
    if(source==='cache')vi.mocked(HistoryCache.prototype.read).mockResolvedValue({messages:history,lastSeq:2});
    await runtime.send('new question');
    for(let repeat=0;repeat<2;repeat++){
      const pending=streams[0].reconcileHistory({full:true});await vi.advanceTimersByTimeAsync(100);await pending;
      expect(replies()).toHaveLength(1);
      expect(replies()[0]).toMatchObject({historySeq:2,sceneId:'a'});
      const messages=state.items.filter((m:any)=>m.kind==='message');
      expect(messages.map((m:any)=>m.text)).toEqual(['old question','old answer','new question']);
    }
  }finally{runtime.dispose();}
});

it.each([
  ['admitted', 'accepted'],
  ['rejected', 'failed'],
  ['timeout', 'unknown'],
  ['gateway', 'unknown'],
])('records the attachment response and releases uncertain error bodies (%s)', async (kind, expected) => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=a&history_scope=fixture'));
  const cancel = vi.fn();
  const post = vi.fn(() => {
    if (kind === 'gateway' || kind === 'timeout')
      return new Response(new ReadableStream({ cancel }), { status: kind === 'timeout' ? 408 : 504 });
    return new Response(null, {status:kind === 'admitted' ? 202 : 400});
  });
  vi.stubGlobal('fetch', async (url:string) =>
    url.endsWith('/api/chat/stream') ? post() : Response.json({messages:[]}));
  const { runtime, streams }=historySession();
  const delivery=vi.fn(async()=>{});
  try {
    await streams[0].send('attachment', [], {attachmentDelivery:delivery});
    expect(post).toHaveBeenCalledTimes(1);
    if (kind === 'gateway' || kind === 'timeout') expect(cancel).toHaveBeenCalledOnce();
    expect(delivery.mock.calls).toEqual([
      ['sending'],
      kind === 'rejected' ? [expected, {status:400, reason:expect.stringContaining('HTTP 400')}] : [expected],
    ]);
  } finally { runtime.dispose(); }
});
