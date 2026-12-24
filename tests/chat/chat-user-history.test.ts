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
  ['cut', 'unknown'],
  ['empty', 'unknown'],
  ['admitted', 'accepted'],
  ['reply', 'accepted'],
  ['rejected', 'failed'],
  ['timeout', 'unknown'],
  ['gateway', 'unknown'],
])('records an attachment receipt from evidence, not headers (%s)', async (kind, expected) => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=a&history_scope=fixture&delivery_scope=partition'));
  const cancel = vi.fn();
  const post = vi.fn(() => {
    if (kind === 'cut') return new Response(new ReadableStream({ start(c) {c.error(new TypeError('lost'));} }));
    if (kind === 'empty') return new Response('');
    if (kind === 'reply') return new Response('event: meta\ndata: {"stream_id":"receipt","scene_id":"a"}\n\nevent: message_stop\ndata: {}\n\n');
    if (kind === 'gateway' || kind === 'timeout')
      return new Response(new ReadableStream({ cancel }), { status: kind === 'timeout' ? 408 : 504 });
    return new Response(null, {status:kind === 'admitted' ? 202 : 400});
  });
  vi.stubGlobal('fetch', async (url:string, init:RequestInit) => {
    if (!url.endsWith('/api/chat/stream')) return Response.json({messages:[]});
    expect(new Headers(init.headers).get('X-Portal-Delivery-Scope')).toBe('partition');
    return post();
  });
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

it('marks an interrupted desktop response as unconfirmed before reloading when no event arrived', async () => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=a&history_scope=fixture&delivery_scope=partition'));
  const post=vi.fn(()=>new Response(new ReadableStream({start(c){c.error(new TypeError('connection dropped'));}})));
  vi.stubGlobal('fetch', async (url:string) => url.endsWith('/api/chat/stream') ? post() : Response.json({messages:[]}));
  const {state,runtime,streams}=historySession();
  const received=vi.fn();
  try {
    await streams[0].send('保留原稿',[],{received});
    const texts = state.items.map((row:any)=>row.text).join(' ');
    expect(texts).toContain('发送结果待确认');
    expect(texts).toContain('原对话核对历史');
    expect(texts).toContain('不会自动重发');
    expect(texts).not.toContain('查看后续回复');
    expect(received).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
  } finally {runtime.dispose();}
});

it.each(['lost','cut','empty','heartbeat','no-content','timeout'])('offers local review after automatic retries for unconfirmed desktop text (%s)',async kind=>{
  vi.stubGlobal('location',new URL('beings://chat/?scene_id=a&history_scope=fixture&delivery_scope=partition'));
  const post=vi.fn(()=>{
    if(kind==='lost')throw new TypeError('before headers');
    if(kind==='cut')return new Response(new ReadableStream({start(c){c.error(new TypeError('lost'));}}));
    if(kind==='no-content'||kind==='timeout')return new Response(null,{status:kind==='timeout'?504:204});
    return new Response(kind==='heartbeat'?': keepalive\n\nevent: usage\ndata: {}\n\n':'');
  });
  const history = vi.fn(() => Response.json({ messages: [] }));
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/api/chat/stream') ? post() :
    new URL(url).pathname === '/api/history' ? history() : Response.json({ messages: [] }));
  const {state,runtime,streams}=historySession();
  try {
    const create=vi.spyOn(SceneQueueStore.prototype,'create');
    await runtime.send('本机核实');
    history.mockClear();
    const retryable=kind==='lost'||kind==='timeout';
    await vi.advanceTimersByTimeAsync(retryable?8000:100);
    if (kind === 'timeout') expect(history).toHaveBeenCalled();
    const text=state.items.map((item:any)=>item.text).join(' ');
    if (kind === 'timeout') {
      expect(text).toContain('发送请求超时');
      expect(text).toContain('确认消息未送达后再重发');
    } else {
      expect(text).toContain('发送结果待确认');
      expect(text).toContain('原对话核对历史');
      expect(text).toContain('不会自动重发');
    }
    expect(streams[0].isBusy()).toBe(false);
    const pending=state.items.filter((item:any)=>item.queued) as Message[];
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({text:'本机核实',sceneId:'a',queuePhase:'sending'});
    expect(pending[0].queueNotice).toContain('先在原对话核对历史');
    const store=vi.mocked(SceneQueueStore.prototype.write);
    const record=store.mock.calls[0][0];
    expect(create).toHaveBeenCalledExactlyOnceWith(record);
    expect(record).toMatchObject({text:'本机核实',phase:'sending'});
    await pending[0].cancelQueued!();
    expect(store).toHaveBeenLastCalledWith((record as {id:string}).id);
    expect(state.items).not.toContain(pending[0]);
    expect(post).toHaveBeenCalledTimes(kind==='lost'?4:kind==='timeout'?2:1);
  } finally { runtime.dispose(); }
});

it('settles a desktop gateway timeout when history confirms both sides of the same turn', async () => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=a&history_scope=fixture&delivery_scope=partition'));
  const post = vi.fn(() => new Response(null, { status: 504 }));
  const text = 'check late receipt';
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/api/chat/stream')) return post();
    if (new URL(url).pathname !== '/api/history') return Response.json({});
    return Response.json({ messages: [
      { seq: 1, role: 'user', scene_id: 'a', content: text },
      { seq: 2, role: 'assistant', scene_id: 'a', content: 'late reply' },
    ] });
  });
  const { state, runtime } = historySession();
  try {
    await runtime.send(text);
    await vi.advanceTimersByTimeAsync(8000);
    expect(post).toHaveBeenCalledTimes(2);
    expect(state.items.find(item => item.kind === 'run')).toMatchObject({ outcome: 'done', replyConfirmed: true });
    expect(state.items.filter(item => item.kind === 'message' && item.queued)).toHaveLength(0);
  } finally { runtime.dispose(); }
});
