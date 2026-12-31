import { probeStream, settledReplayEvents } from '../../desktop/renderer/chat/runtime/recovery';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {ChatState} from '../../desktop/renderer/chat/models/chat';
import {replyBubbles} from '../../desktop/renderer/chat/models/reply-bubbles';
import {createChatRuntime} from '../support/scene-runtime';
import {sceneItems} from '../../desktop/renderer/chat/models/scenes';
import {ChatSceneStatuses} from '../../desktop/renderer/shared/models/chat-scene-statuses';
import {SceneQueueStore, type SavedSceneSend} from '../../desktop/renderer/chat/runtime/queue';
import {HomeChat} from '../../desktop/main/home/chat';
import type {HomeClient} from '../../desktop/main/home/client';
import {HOME_CHAT_PATH} from '../../desktop/shared/home/api';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('location', new URL('https://fixture.test/chat.html?scene_id=room&scene_strict=1'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), {visibilityState: 'visible'}));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', {onLine: true});
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();});

async function fixture(apiPrefix = "", options: any = {}) {
  let active: any = null;
  let readActive: (() => Promise<Response>) | undefined;
  const history: any[] = [], posts: any[] = [];
  let post: (() => Response | Promise<Response>) | undefined;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (apiPrefix) url.pathname = url.pathname.slice(apiPrefix.length);
    if (url.pathname === '/health') return new Response('OK fixture');
    if (url.pathname === '/api/history') return Response.json({messages: history.filter(m => m.seq > Number(url.searchParams.get('after') || 0))});
    if (url.pathname === '/api/stream/active') return readActive ? readActive() : active ? Response.json(active) : new Response(null, {status: 204});
    if (url.pathname === '/api/chat/stream') {
      posts.push(JSON.parse(String(init?.body)));
      if (post) return post();
      active = {stream_id: 'human-' + posts.length, scene_id: posts.at(-1).scene_id, origin: 'human', finished:false, next_seq:1, events:[]};
      return new Response(new ReadableStream({start(controller) {
        stream = controller;
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), {once:true});
        controller.enqueue(new TextEncoder().encode(`event: meta\ndata: ${JSON.stringify({stream_id:active.stream_id,scene_id:active.scene_id})}\n\n`));
      }}));
    }
    return Response.json({sbs_enabled:true});
  });
  vi.stubGlobal('fetch', fetcher);
  const state = new ChatState(), runtime = createChatRuntime(state, apiPrefix ? {connection:{api:"https://fixture.test" + apiPrefix,token:""}, ...options} : options);
  await runtime.start();
  return {state,runtime,history,posts,fetcher,
    setActive: (value:any) => {active=value;},
    setActiveRead: (value?:() => Promise<Response>) => {readActive=value;},
    setPost: (value:()=>Response | Promise<Response>) => {post=value;},
    closeStream: () => stream.close(),
    failStream: () => stream.error(new TypeError('Failed to fetch')),
    emit: (event:string, data:object) => stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
  };
}

const inventory = '再核对一遍库存';
it.each([429, 503, 'network'] as const)('clears only the matching direct send and its error after a late receipt (%s)', async failure => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&history_scope=fixture'));
  const f = await fixture();
  try {
    f.setPost(() => {
      if (failure === 'network') throw new TypeError('Lost response');
      return new Response('private upstream response', {status:failure});
    });
    await f.runtime.send(inventory);
    await vi.advanceTimersByTimeAsync(20);
    const user = f.state.items.find(item => item.kind === 'message' && item.role === 'user');
    if (user?.kind !== 'message') throw Error('Missing original text');
    const check = failure === 429 ? user.retry : user.reviewQueued;
    expect(check).toBeTypeOf('function');
    expect(user.queueNotice).not.toContain('private');
    expect(f.state.sendWillQueue).toBe(false);
    const { client_ref } = f.posts[0].scene_meta;
    const row = { role:'user', scene_id:'room', content:inventory };
    f.history.push({...row, seq:1, scene_meta:{client_ref:'send_' + crypto.randomUUID()}});
    await f.runtime.refreshHistory();
    expect(user.historySeq).toBeUndefined();
    expect(f.state.items.some(item => item.kind === 'run' && item.outcome === 'error')).toBe(true);
    f.history.push({...row, seq:2, scene_meta:{client_ref}});
    await Promise.all([check!(), check!()]);
    await vi.advanceTimersByTimeAsync(30);
    await check!();
    expect(f.posts).toHaveLength(1);
    expect(f.state.items.flatMap(item => item.kind === 'message' && item.role === 'user' ? [item.historySeq] : [])).toEqual([1, 2]);
    expect(f.state.items.some(item => item.kind === 'run' && item.outcome === 'error')).toBe(false);
    expect(user.retry || user.reviewQueued || user.resendUnconfirmed).toBeUndefined();
  } finally { f.runtime.dispose(); }
});

it('keeps the original across failed checks and another rejection without replaying an old action', async () => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&history_scope=fixture'));
  const f = await fixture();
  try {
    f.setPost(() => new Response(null, {status:429}));
    await f.runtime.send(inventory);
    await vi.advanceTimersByTimeAsync(20);
    const user = f.state.items.find(item => item.kind === 'message' && item.role === 'user');
    if (user?.kind !== 'message' || !user.retry) throw Error('Missing retry');
    const retry = user.retry;
    const respond = f.fetcher.getMockImplementation()!;
    f.fetcher.mockImplementation(async (input, init) =>
      new URL(input).pathname === '/api/history' ? new Response(null, {status:503}) : respond(input, init));
    await retry();
    expect(user.queueNotice).toContain('未能读取历史');
    expect(user.deliveryFailure).toContain('429');
    expect(user.text).toBe(inventory);
    expect(f.posts).toHaveLength(1);
    f.fetcher.mockImplementation(respond);
    f.state.draft = 'next';
    await Promise.all([retry(), retry()]);
    await vi.advanceTimersByTimeAsync(20);
    await retry();
    expect(user.retry).not.toBe(retry);
    expect(f.posts.map(post => post.message)).toEqual([inventory, inventory]);
    expect(user.queueNotice).toContain('429');
    f.setPost(() => new Response(null, {status:202}));
    await user.retry!();
    await vi.advanceTimersByTimeAsync(20);
    expect(new Set(f.posts.map(post => post.scene_meta.client_ref)).size).toBe(3);
    expect(f.posts).toHaveLength(3);
    expect(f.state.items.filter(item => item.kind === 'message' && item.role === 'user')).toEqual([user]);
    expect(user.retry || user.reviewQueued).toBeUndefined();
    expect(user.deliveryFailure).toBeUndefined();
    expect(f.state.draft).toBe('next');
  } finally { f.runtime.dispose(); }
});

it('does not post if the selected room changes while committing a direct retry', async () => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&history_scope=fixture'));
  const f = await fixture();
  try {
    f.setPost(() => new Response(null, {status:429}));
    await f.runtime.send(inventory);
    await vi.advanceTimersByTimeAsync(20);
    const user = f.state.items.find(item => item.kind === 'message' && item.role === 'user');
    if (user?.kind !== 'message' || !user.retry) throw Error('Missing retry');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const write = vi.spyOn(SceneQueueStore.prototype, 'write').mockImplementationOnce(() => gate);
    const retry = user.retry();
    await vi.advanceTimersByTimeAsync(20);
    expect(write).toHaveBeenCalledTimes(1);
    await f.runtime.selectScene({sceneId:'other',strict:true});
    release();
    await retry;
    expect(f.posts).toHaveLength(1);
    expect(user.queueNotice).toContain('切换回');
    expect(user.retry).toBeTypeOf('function');
  } finally { f.runtime.dispose(); }
});

it('keeps unconfirmed Home 204 text actionable without blocking new sends or reposting on check', async () => {
  vi.stubGlobal('location', new URL('beings://chat/?home_session=1&history_scope=home-north'));
  const f = await fixture(HOME_CHAT_PATH);
  try {
    f.setPost(() => new Response(null, {status:204}));
    await f.runtime.send(inventory);
    await vi.advanceTimersByTimeAsync(20);
    const user = f.state.items.find(item => item.kind === 'message' && item.role === 'user');
    if (user?.kind !== 'message' || !user.reviewQueued) throw Error('Missing receipt check');
    expect(f.state.sendWillQueue).toBe(false);
    await user.reviewQueued();
    expect(f.posts).toHaveLength(1);
    expect(user.text).toBe(inventory);
    expect(user.resendUnconfirmed).toBeTypeOf('function');
    f.setPost(() => new Response(null, {status:202}));
    await user.resendUnconfirmed!();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.posts.map(post => post.message)).toEqual([inventory, inventory]);
    expect(user.reviewQueued).toBeUndefined();
  } finally { f.runtime.dispose(); }
});

it('checks the trusted Home profile and the exact queued reference after response loss', async () => {
  vi.stubGlobal('location', new URL('beings://chat/?home_session=1&history_scope=home-north'));
  const disk = new Map<string, SavedSceneSend>();
  vi.spyOn(SceneQueueStore.prototype, 'read').mockImplementation(async () => structuredClone([...disk.values()]));
  vi.spyOn(SceneQueueStore.prototype, 'write').mockImplementation(async row => {
    if (typeof row === 'string') disk.delete(row);
    else disk.set(row.id, structuredClone(row));
  });
  const f = await fixture(HOME_CHAT_PATH);
  const home = new HomeChat({
    sessionVersion: 1,
    async request(path:string, init:RequestInit, read:(r:Response)=>Promise<Response>) {
      return read(await f.fetcher('beings://chat' + path, init));
    },
  } as unknown as HomeClient, () => {}, () => true, () => 'north');
  vi.stubGlobal('fetch', (input:string, init:RequestInit) => home.handle(new Request(input, init)));
  try {
    await f.runtime.send(inventory);
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {delta:{text:'已收到'}});
    await f.runtime.send(inventory);
    f.setPost(() => new Promise<Response>(() => {}));
    f.emit('message_stop', {});
    f.setActive(null);
    f.closeStream();
    await vi.advanceTimersByTimeAsync(4200);
    const {scene_id, scene_meta} = f.posts[1];
    expect(scene_id).toBe('being-home-north');
    expect(scene_meta.client_ref).toBe([...disk.values()][0].queuedRef);
    f.history.push(
      {seq:1, role:'user', content:inventory, scene_id},
      {seq:2, role:'being', content:'已收到', scene_id},
      {seq:3, role:'user', content:inventory, scene_id:'being-home-south', scene_meta},
    );
  } finally { f.runtime.dispose(); }
  const state = new ChatState(), resumed = createChatRuntime(state);
  try {
    await resumed.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(disk.size).toBe(1);
    const queued = state.items.find(item => item.kind === 'message' && item.queued);
    if (queued?.kind !== 'message') throw Error('Missing pending Home message');
    f.history.push({...f.history[2], seq:4, scene_id:'being-home-north'});
    await queued.reviewQueued!();
    await vi.advanceTimersByTimeAsync(100);
    expect(disk.size).toBe(0);
    expect(state.items.some(item => item.kind === 'message' && item.queued)).toBe(false);
    expect(f.posts).toHaveLength(2);
  } finally { resumed.dispose(); }
});

it.each([
  { second: inventory, delay: 3000, saved: false, lag: false },
  { second: inventory + '和单价', delay: 3000, saved: false, lag: false },
  { second: inventory, delay: 126000, saved: false, lag: false },
  { second: inventory, delay: 3000, saved: true, lag: false },
  { second: inventory, delay: 3000, saved: false, lag: true },
  { second: inventory, delay: 3000, saved: false, lag: 'empty' },
])('recovers a queued POST after restart ($second, $delay ms, saved=$saved, lag=$lag)', async ({ second, delay, saved, lag }) => {
  const disk = new Map<string, SavedSceneSend>();
  vi.spyOn(SceneQueueStore.prototype, 'read').mockImplementation(async () => structuredClone([...disk.values()]));
  vi.spyOn(SceneQueueStore.prototype, 'write').mockImplementation(async row => {
    if (typeof row === 'string') disk.delete(row);
    else disk.set(row.id, structuredClone(row));
  });
  const f = await fixture();
  if (lag) {
    const fetch = f.fetcher.getMockImplementation()!;
    f.fetcher.mockImplementation(async (input, init) => {
      if (new URL(input).pathname === '/api/history' && f.posts.length === 1) {
        // A successful empty read is distinct from a slow response with the first turn.
        if (lag === 'empty') return Response.json({messages: []});
        await new Promise(resolve => setTimeout(resolve, 6500));
      }
      return fetch(input, init);
    });
  }
  const user = { seq: 1, scene_id: 'room', role: 'user', content: inventory, at: new Date().toISOString() };
  const answer = { ...user, seq: 2, role: 'being', content: '已看到，核对中。' };
  try {
    await f.runtime.send(inventory);
    f.history.push(user, answer);
    f.emit('content_block_delta', { delta: { text: answer.content } });
    await vi.advanceTimersByTimeAsync(delay);
    await f.runtime.send(second);
    expect([...disk.values()]).toMatchObject([{ text: second, phase: 'queued' }]);
    expect(f.posts).toHaveLength(1);
    f.setPost(() => new Promise<Response>(() => {}));
    f.setActive(null);
    f.emit('message_stop', {});
    f.closeStream();
    await vi.advanceTimersByTimeAsync(lag === true ? 4000 : 2500);
    expect(f.posts.map(post => post.message)).toEqual([inventory, second]);
    expect([...disk.values()]).toMatchObject([{ text: second, phase: 'sending' }]);
    if (lag === 'empty') expect([...disk.values()][0].historyFloor?.seq).toBe(0);
    // Even identical server timestamps must not collapse distinct history sequences.
    if (saved) f.history.push({ ...user, seq: 3, scene_meta: { client_ref: f.posts[1].scene_meta.client_ref } });
  } finally { f.runtime.dispose(); }

  const state = new ChatState();
  const restarted = createChatRuntime(state);
  try {
    await restarted.start();
    await vi.advanceTimersByTimeAsync(12000);
    expect(f.posts).toHaveLength(2);
    const users = state.items.filter(item => item.kind === 'message').filter(item => item.role === 'user');
    expect(users.filter(item => item.historySeq).map(item => item.historySeq)).toEqual(saved ? [1, 3] : [1]);
    expect(users.filter(item => item.queued)).toMatchObject(saved ? [] : [
      { text: second, queuePhase: 'sending', queueNotice: expect.stringContaining('核对') },
    ]);
    expect(disk.size).toBe(saved ? 0 : 1);
  } finally { restarted.dispose(); }
});

it.each(['Web', 'Home'])('clears the previous room guide on the first ordinary %s send after reload', async (client) => {
  const home = client === 'Home';
  if (home) vi.stubGlobal('location', new URL('beings://chat/?home_session=1&scene_id=room'));
  const prefix = home ? '/v1/me/heart/chat' : '';
  const first = await fixture(prefix);
  try {
    await first.runtime.send('/doc 生成文档');
    await vi.advanceTimersByTimeAsync(50);
    expect(first.posts[0].scene_meta.guide).toContain('文档指南');
  } finally { first.runtime.dispose(); }
  const next = await fixture(prefix);
  try {
    await next.runtime.send('普通消息');
    await vi.advanceTimersByTimeAsync(50);
    expect(next.posts[0].scene_meta.guide).toBe('');
    next.setPost(() => new Response(null, { status: 202 }));
    await next.runtime.send('继续', [], { mode: 'interrupt' });
    await vi.advanceTimersByTimeAsync(50);
    expect(next.posts[1].scene_meta).not.toHaveProperty('guide');
  } finally { next.runtime.dispose(); }
});

it('keeps a Home command out of the message and does not lose an oversized draft',async()=>{
  vi.stubGlobal('location',new URL('beings://chat/?home_session=1&scene_id=room'));
  const f = await fixture('/v1/me/heart/chat');
  try {
    f.state.draft='/ui 更新';
    f.state.intelligentUISnapshots.room=JSON.stringify({values:{x:'中'.repeat(1200)}});
    await f.runtime.send(f.state.draft);
    expect(f.posts).toHaveLength(0);
    expect(f.state.draft).toBe('/ui 更新');
    await f.runtime.send('/doc 生成文档');
    await vi.advanceTimersByTimeAsync(50);
    expect(f.posts[0]).toMatchObject({message:'/doc 生成文档',scene_meta:{guide:expect.stringContaining('文档指南')}});
  } finally {f.runtime.dispose();}
});

it.each([204, 503, 'offline'])('releases an unconfirmed Home send after a bounded wait (%s)', async status => {
  vi.stubGlobal('location', new URL('beings://chat/?home_session=1&scene_id=room'));
  const f = await fixture('/v1/me/heart/chat');
  try {
    f.setPost(() => {
      if (typeof status !== 'number') throw new TypeError('offline');
      return new Response(null, {status});
    });
    await f.runtime.send('await history');
    await vi.advanceTimersByTimeAsync(50);
    const run = f.state.items.find(item => item.kind === 'run')!;
    expect(run).toMatchObject({status:'waiting',waitingForReply:true});
    await vi.advanceTimersByTimeAsync(301000);
    expect(run).toMatchObject({outcome:'timeout',waitingForReply:false});
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

it('ignores delayed health results and browser events after the scene owner is disposed', async () => {
  const onConnection = vi.fn();
  const f = await fixture('', {onConnection});
  await vi.advanceTimersByTimeAsync(10);
  let finish!: (response: Response) => void;
  f.fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
  window.dispatchEvent(new Event('offline'));
  window.dispatchEvent(new Event('online'));
  expect(f.fetcher.mock.calls.at(-1)?.[0]).toContain('/health');
  expect(onConnection).toHaveBeenLastCalledWith('reconnecting');
  f.runtime.dispose();
  f.fetcher.mockClear();
  onConnection.mockClear();
  finish(new Response('OK replaced'));
  window.dispatchEvent(new Event('offline'));
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(60000);
  expect(onConnection).not.toHaveBeenCalled();
  expect(f.fetcher).not.toHaveBeenCalled();
});

it('batches reasoning packets while preserving immediate phase changes and the last fragment', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('think');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('reasoning', {scene_id:'room',text:'开始'});
    await vi.advanceTimersByTimeAsync(1);
    const run = f.state.items.find(item => item.kind === 'run')!;
    expect(run.entries[0].text).toBe('开始');
    const before = f.state.getVersion();
    const historyRevision = f.state.historyRevision;
    for (let i = 0; i < 80; i++) {
      f.emit('reasoning', {scene_id:'room',delta:{text:'想'}});
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(16);
    expect(f.state.getVersion() - before).toBe(5);
    expect(f.state.historyRevision).toBe(historyRevision);
    expect(run.entries[0].text).toBe('开始' + '想'.repeat(80));
    f.emit('reasoning', {scene_id:'room',text:'结束'});
    f.emit('tool_use', {scene_id:'room',id:'read-1',name:'read'});
    await vi.advanceTimersByTimeAsync(1);
    expect(f.state.historyRevision).toBeGreaterThan(historyRevision);
    expect(run).toMatchObject({status:'working',entries:[
      {type:'think',text:'开始' + '想'.repeat(80) + '结束',done:true}, {type:'tool',name:'read'},
    ]});
  } finally {f.runtime.dispose();}
});

it('keeps the other tool visible after an out-of-order result and a duplicate start', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('parallel calls');
    await vi.advanceTimersByTimeAsync(20);
    const first = { scene_id: 'room', id: 'a', name: 'read_file', input: JSON.stringify({ file_path: 'C:\\docs\\notes.txt' }) };
    f.emit('tool_use', first);
    f.emit('tool_use', { scene_id: 'room', id: 'b', name: 'browse_web', input: { url: 'https://example.org/path' } });
    f.emit('tool_use', first);
    await vi.advanceTimersByTimeAsync(1);
    const run = f.state.items.find(item => item.kind === 'run')!;
    expect(run.entries).toHaveLength(2);
    expect(run.entries[1]).toMatchObject({ label: '在浏览', arg: 'example.org' });
    f.emit('tool_result', { scene_id: 'room', tool_use_id: 'b', is_error: true, content: 'failed' });
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toMatchObject({ status: 'working', arg: 'notes.txt', label: '正在运行 read_file' });
    expect(run.entries[1]).toMatchObject({ done: true, error: true, result: 'failed' });
    f.emit('tool_result', { scene_id: 'room', tool_use_id: 'a', content: 'done' });
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toMatchObject({ status: 'thinking', arg: '' });
    expect(run.entries[0]).toMatchObject({ done: true, result: 'done' });
    f.emit('content_block_delta', { scene_id: 'room', delta: { text: 'one ' } });
    f.emit('tool_use', first);
    f.emit('content_block_delta', { scene_id: 'room', delta: { text: 'answer' } });
    f.emit('message_stop', { scene_id: 'room' });
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.filter(item => item.kind === 'message' && item.role === 'being'))
      .toMatchObject([{ text: 'one answer', streaming: false }]);
  } finally { f.runtime.dispose(); }
});

it('keeps the final tool result when a replay ends before the persisted reply arrives', async () => {
  const f = await fixture();
  try {
    f.setPost(() => Response.json({queued: true}, {status: 202}));
    await f.runtime.send('check');
    const active = {stream_id: 'resume', scene_id: 'room', origin: 'human', finished: false, next_seq: 3, events: [
      {seq: 1, event: 'tool_use', data: {scene_id: 'room', id: 'a', name: 'read_file'}},
      {seq: 2, event: 'tool_result', data: {scene_id: 'room', tool_use_id: 'a', content: 'report'}},
    ]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(2100);
    f.setActive({...active, finished: true, events: []});
    await vi.advanceTimersByTimeAsync(5000);
    const run = f.state.items.find(item => item.kind === 'run')!;
    expect(run).toMatchObject({status: 'waiting', entries: [{result: 'report'}]});
    f.history.push({seq: 1, role: 'being', from: 'final', scene_id: 'room', content: 'answer', at: new Date().toISOString()});
    await f.runtime.refreshHistory();
    expect(run).toMatchObject({outcome: 'done', entries: [{result: 'report'}]});
  } finally { f.runtime.dispose(); }
});

it.each(['timeout', 'reply'])('tracks a follow-up accepted after the previous reply boundary until %s', async outcome => {
  const f = await fixture();
  try {
    await f.runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('tool_use', {scene_id:'room',name:'read'});
    f.emit('tool_result', {scene_id:'room',content:'done'});
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'first answer'}});
    f.emit('message_stop', {scene_id:'room'});
    await vi.advanceTimersByTimeAsync(20);
    const first = f.state.items.find(i=>i.kind==='run')!;
    expect(first).toMatchObject({outcome:'done'});
    f.setPost(()=>Response.json({queued:true},{status:202}));
    await f.runtime.send('follow-up', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.posts).toHaveLength(2);
    const runs = f.state.items.filter(i=>i.kind==='run');
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({status:'queued',waitingForReply:true,entries:[]});
    if (outcome === 'reply') {
      f.emit('content_block_delta', {scene_id:'room',delta:{text:'follow-up answer'}});
      f.emit('message_stop', {scene_id:'room'});
    } else {
      f.setActive(null);
    }
    await vi.advanceTimersByTimeAsync(outcome === 'reply' ? 20 : 320000);
    expect(runs[1]).toMatchObject({outcome:outcome === 'reply' ? 'done' : 'timeout',end:expect.any(Number)});
    expect(first).toMatchObject({outcome:'done'});
    expect(f.state.items.filter(i=>i.kind==='run')).toHaveLength(2);
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it.each(['reasoning', 'tool_use', 'content_block_delta'])('confirms an empty reply on idle EOF after %s and releases another scene', async event => {
  const f = await fixture();
  try {
    await f.runtime.send('task without reply');
    await vi.advanceTimersByTimeAsync(20);
    f.emit(event, {scene_id:'room',text:'planning',name:'read',delta:{text:''}});
    await vi.advanceTimersByTimeAsync(20);
    f.closeStream();
    f.setActive(null);
    await vi.advanceTimersByTimeAsync(20);
    const run = f.state.items.find(i=>i.kind==='run')!;
    expect(run).toMatchObject({status:'waiting',waitingForReply:true});
    await f.runtime.selectScene({sceneId:'other',strict:true});
    f.setPost(()=>Response.json({queued:true},{status:202}));
    await f.runtime.send('next scene');
    expect(f.posts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2100);
    expect(run).toMatchObject({outcome:'error',label:'这一轮没有产出回复',waitingForReply:false});
    expect(f.posts).toHaveLength(2);
    expect(f.posts[1]).toMatchObject({message:expect.stringContaining('next scene'),scene_id:'other'});
    expect(f.state.items.some(i=>i.kind==='message' && i.queued)).toBe(false);
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it.each(['POST', 'reader before meta'])('keeps a failed %s visible without replaying a possibly accepted question', async failure => {
  const f = await fixture();
  try {
    await f.runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'first answer'}});
    f.emit('message_stop', {scene_id:'room'});
    f.closeStream();
    f.setActive(null);
    await vi.advanceTimersByTimeAsync(20);
    f.setPost(()=>{
      if (failure === 'POST') throw new TypeError('Failed to fetch');
      return new Response(new ReadableStream({start(controller) { controller.error(new TypeError('Failed to fetch')); }}));
    });
    await f.runtime.send('second question');
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.posts.map(post => post.message)).toEqual(['first', 'second question']);
    const hint = failure === 'POST' ? '网络连接失败' : '回复连接中断';
    expect(f.state.items.some(i=>i.kind==='message' && i.role==='system' && i.text.includes(hint))).toBe(true);
    expect(f.state.items.some(i=>i.kind==='message' && i.retry)).toBe(false);
    expect(f.state.sendWillQueue).toBe(false);
    vi.stubGlobal('FileReader', class {
      result = 'data:text/plain;base64,cHJpdmF0ZQ==';
      onload = () => {};
      readAsDataURL() { this.onload(); }
    });
    f.state.draft = 'unrelated draft';
    f.runtime.handleFiles([new File(['private'], 'private.txt', { type: 'text/plain' })]);
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.posts).toHaveLength(2);
    expect(f.state.draft).toBe('unrelated draft');
    expect(f.state.files.map(file => file.name)).toEqual(['private.txt']);
    expect(f.state.items.filter(i=>i.kind==='message' && i.text==='second question')).toHaveLength(1);
  } finally {f.runtime.dispose();}
});

it.each(['Web', 'Home'])('ignores desktop proxy headers on a %s authentication failure', async client => {
  const home = client === 'Home';
  if (home) vi.stubGlobal('location', new URL('beings://chat/?home_session=1&scene_id=room'));
  const f = await fixture(home ? '/v1/me/heart/chat' : '');
  try {
    f.setPost(() => new Response('private response', {
      status: 401, headers: { 'X-Portal-Chat-Error': 'cancelled' },
    }));
    await f.runtime.send('hello');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.posts).toHaveLength(1);
    expect(f.state.items).toContainEqual(expect.objectContaining({
      kind: 'message', role: 'system', text: expect.stringContaining('连接凭据无效，请重新连接 Being。'),
    }));
    expect(f.state.items).toContainEqual(expect.objectContaining({
      kind: 'run', outcome: 'error', label: '连接凭据无效，请重新连接 Being。',
    }));
  } finally { f.runtime.dispose(); }
});

it('does not restart the sidebar error interval when another scene changes', () => {
  const statuses = new ChatSceneStatuses();
  statuses.observe({room:'error'});
  const start = statuses.liveSince.get('room');
  vi.advanceTimersByTime(7000);
  statuses.observe({room:'error', other:'working'});
  expect(statuses.liveSince.get('room')).toBe(start);
  expect(statuses.current.room).toBe('error');
  statuses.observe({room:'thinking'});
  statuses.observe({room:'error'});
  expect(statuses.liveSince.get('room')).toBe(Date.now());
});

it('keeps a timed-out POST unconfirmed when another window sends identical text and gets an answer', async () => {
  const f = await fixture();
  try {
    f.setPost(() => new Response('', {status:408}));
    await f.runtime.send('lost receipt');
    await vi.advanceTimersByTimeAsync(20);
    const run = f.state.items.find(item => item.kind === 'run');
    const hasNotice = () => f.state.items.some(item =>
      item.kind === 'message' && item.text.includes('发送请求超时'));
    expect(f.state.streaming).toBe(false);
    expect(run).toMatchObject({outcome:'error',label:expect.stringContaining('发送请求超时')});
    expect(hasNotice()).toBe(true);
    f.history.push({seq:1,role:'being',scene_id:'room',content:'previous reply'});
    await vi.advanceTimersByTimeAsync(10020);
    expect(hasNotice()).toBe(true);
    f.history.push({seq:2,role:'user',scene_id:'room',content:'lost receipt'},
      {seq:3,role:'being',from:'final',scene_id:'room',content:'late answer'});
    await vi.advanceTimersByTimeAsync(10020);
    expect(run).toMatchObject({outcome:'error'});
    expect(hasNotice()).toBe(true);
    expect(f.state.items.some(i=>i.kind==='message' && i.historySeq===3 && i.text==='late answer')).toBe(true);
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

it.each([
  [() => new Response('该房间已归档', {status: 409}), '该房间已归档'],
  [() => Response.json({error: {message: '问题不能为空'}, request: 'private'}, {status: 400}), '问题不能为空'],
  [() => new Response('<html>private</html>', {status: 422}), 'HTTP 422'],
  [() => new Response('private', {status: 413}), '消息过大（HTTP 413）'],
  [() => new Response('private', {status: 429}), '请求过于频繁（HTTP 429）'],
] as const)('shows the rejection reason and omits raw response data (%s)', async (response, expected) => {
  const f = await fixture();
  try {
    f.setPost(response);
    await f.runtime.send('question');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(item => item.kind === 'run')).toMatchObject({
      outcome: 'error', label: expect.stringContaining(expected),
    });
    expect(JSON.stringify(f.state.items)).not.toContain('private');
  } finally { f.runtime.dispose(); }
});

it('clears a terminal scene error when the next turn starts', async () => {
  const activity = vi.fn();
  const f = await fixture('', { onSceneActivity: activity });
  try {
    f.setPost(() => Response.json({ error: 'temporary failure' }, { status: 400 }));
    await f.runtime.send('failed turn');
    await vi.advanceTimersByTimeAsync(20);
    expect(activity.mock.lastCall?.[0].room).toBe('error');

    f.setPost(() => Response.json({ queued: true }, { status: 202 }));
    await f.runtime.send('new turn');
    await vi.advanceTimersByTimeAsync(20);
    expect(activity.mock.lastCall?.[0].room).toBe('queued');
  } finally { f.runtime.dispose(); }
});

it.each([false, true])('tracks a fresh 200 stream returned to a follow-up through EOF (final reply: %s)', async replied => {
  const f = await fixture();
  try {
    await f.runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'first answer'}});
    f.emit('message_stop', {scene_id:'room'});
    await vi.advanceTimersByTimeAsync(20);
    const events = [
      {event:'meta',data:{stream_id:'human-2',scene_id:'room'}},
      {event:'reasoning',data:{scene_id:'room',text:'new task'}},
      ...(replied ? [{event:'content_block_delta',data:{scene_id:'room',delta:{text:'new answer'}}}] : []),
    ];
    f.setPost(()=>new Response(events.map(({event,data})=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')));
    await f.runtime.send('follow-up', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    f.closeStream();
    f.setActive(null);
    const runs = f.state.items.filter(i=>i.kind==='run');
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({status:replied ? 'done' : 'waiting'});
    await vi.advanceTimersByTimeAsync(2100);
    expect(runs[1]).toMatchObject({outcome:replied ? 'done' : 'error'});
    if (replied) {
      f.history.push(
        {seq: 1, role: 'user', scene_id: 'room', content: 'follow-up'},
        {seq: 2, role: 'assistant', scene_id: 'room', content: 'new answer in full'},
      );
      await f.runtime.refreshHistory();
      expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([
        {text: 'first answer'}, {text: 'new answer in full', historySeq: 2},
      ]);
    }
    expect(f.posts).toHaveLength(2);
    expect(f.state.sendWillQueue).toBe(false);
  } finally {f.runtime.dispose();}
});

it('still recovers a failed reader using the current stream identity', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('recover my answer');
    await vi.advanceTimersByTimeAsync(20);
    f.setActive({stream_id:'human-1',scene_id:'room',origin:'human',finished:true,next_seq:4,events:[
      {seq:2,event:'content_block_delta',data:{scene_id:'room',delta:{text:'recovered answer'}}},
      {seq:3,event:'message_stop',data:{scene_id:'room'}},
    ]});
    f.failStream();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.state.items.filter(i=>i.kind==='message' && i.text==='recovered answer')).toHaveLength(1);
    expect(f.state.items.some(i=>i.kind==='message' && i.retry)).toBe(false);
    expect(f.state.items.find(i=>i.kind==='run')).toMatchObject({outcome:'done'});
    expect(f.posts).toHaveLength(1);
  } finally {f.runtime.dispose();}
});

it('delivers an addressed callback after the dispatch reply without another user turn', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('delegate this task');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'Accepted sub_123'}});
    f.emit('message_stop', {scene_id:'room'});
    f.closeStream();
    f.setActive(null);
    await vi.advanceTimersByTimeAsync(50);
    expect(f.state.streaming).toBe(false);

    f.setActive({stream_id:'completion', origin:'callback', scene_id:null, finished:false, next_seq:4, events:[
      {seq:1,event:'tool_use',data:{name:'portal_subagent_log',id:'lookup'}},
      {seq:2,event:'tool_result',data:{tool_use_id:'lookup',content:'verified outcome'}},
      {seq:3,event:'content_block_delta',data:{scene_id:'room',delta:{text:'The verified answer is 42.'}}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    f.setActive({stream_id:'completion', origin:'callback', scene_id:null, finished:true, next_seq:5, events:[
      {seq:4,event:'message_stop',data:{scene_id:'room'}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    const replies = sceneItems(f.state.items, 'current', {sceneId:'room',strict:true}, false)
      .flatMap(item => item.kind === 'message' && item.role === 'being' ? [item.text] : []);
    expect(replies).toEqual(['Accepted sub_123', 'The verified answer is 42.']);
    expect(f.posts).toHaveLength(1);
    expect(f.state.streaming).toBe(false);
  } finally { f.runtime.dispose(); }
});

it.each(['callback', 'beating'])('discovers SBS %s while idle, lets a room interrupt it, and routes its continuation back to that room', async origin => {
  const f = await fixture();
  try {
    const active = {stream_id:'sbs',origin,scene_id:null,finished:false,next_seq:3,events:[
      {seq:1,event:'content_block_delta',data:{scene_id:null,delta:{text:'SBS progress'}}},
      {seq:2,event:'tool_use',data:{scene_id:null,name:'wait'}},
    ]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.items.some(i=>i.kind==='message' && i.text==='SBS progress' && !i.sceneId)).toBe(true);
    expect(f.state.streaming).toBe(false);
    expect(f.state.sbsStreamingOrigin).toBe(origin);
    expect(f.state.items.find(i=>i.kind==='run' && !i.sceneId)).toMatchObject({autonomousOrigin:origin});
    f.state.historyScope = 'all';
    f.state.changed();
    await f.runtime.stopCurrentTurn();
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
    f.setPost(()=>Response.json({queued:true},{status:202}));
    await f.runtime.send('human interrupt');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.posts).toHaveLength(1);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({label:
      '消息已接收'});
    expect(f.state.items.some(i=>i.kind==='message' && i.queued)).toBe(false);
    f.setActive({...active,next_seq:4,events:[
      {seq:3,event:'content_block_delta',data:{scene_id:'room',delta:{text:'human reply'}}},
    ]});
    await vi.advanceTimersByTimeAsync(500);
    expect(f.state.streaming).toBe(true);
    expect(f.state.sbsStreamingOrigin).toBeUndefined();
    expect(f.state.items.find(i=>i.kind==='run' && !i.sceneId)).toMatchObject({end:expect.any(Number),label:'已切换到当前对话'});
    expect(f.state.items.filter(i=>i.kind==='run' && !i.end)).toHaveLength(1);
    f.setActive({...active,next_seq:5,events:[
      {seq:4,event:'message_stop',data:{scene_id:'room'}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.items.filter(i=>i.kind==='message' && i.text==='human reply')).toHaveLength(1);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({outcome:'done'});
    expect(f.state.streaming).toBe(false);
    // A later autonomous segment reuses the same aggregate activity record.
    f.setActive({...active,next_seq:6,events:[
      {seq:5,event:'reasoning',data:{scene_id:null,text:'SBS resumes'}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.sbsStreamingOrigin).toBe(origin);
    expect(f.state.streaming).toBe(false);
    expect(f.state.items.filter(i=>i.kind==='run' && !i.end)).toHaveLength(1);
    f.setActive({...active,finished:true,next_seq:7,events:[
      {seq:6,event:'message_stop',data:{scene_id:null}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.sbsStreamingOrigin).toBeUndefined();
    expect(f.state.items.filter(i=>i.kind==='run' && !i.end)).toHaveLength(0);
    const callback = f.state.items.find(item => item.kind === 'run' && !item.sceneId);
    expect(callback).toMatchObject({entries: [{type: 'tool'}, {type: 'think', text: 'SBS resumes', done: true}]});
  } finally {f.runtime.dispose();}
});

it('aggregates callback continuations and tool failures within one stream, but separates the next callback', async () => {
  const f = await fixture();
  try {
    const active = {stream_id:'callback-one',origin:'callback',scene_id:null,finished:false,next_seq:4,events:[
      {seq:1,event:'tool_use',data:{scene_id:null,name:'first'}},
      {seq:2,event:'tool_result',data:{scene_id:null,is_error:true,content:'failed'}},
      {seq:3,event:'message_stop',data:{scene_id:null}},
    ]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    const first = f.state.items.find(i=>i.kind==='run')!;
    expect(first).toMatchObject({end:expect.any(Number),streamId:'callback-one'});
    const start = first.kind==='run' ? first.start : 0;
    f.setActive({...active,next_seq:5,events:[
      {seq:4,event:'tool_use',data:{scene_id:null,name:'second'}},
    ]});
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.state.items.filter(i=>i.kind==='run')).toEqual([first]);
    expect(first).toMatchObject({end:undefined,start,entries:expect.arrayContaining([
      expect.objectContaining({name:'first',error:true}), expect.objectContaining({name:'second'})
    ])});
    expect(f.state.streaming).toBe(false);
    f.setActive({...active,finished:true,next_seq:8,events:[
      {seq:5,event:'tool_result',data:{scene_id:null,content:'done'}},
      {seq:6,event:'content_block_delta',data:{scene_id:null,delta:{text:'callback result'}}},
      {seq:7,event:'message_stop',data:{scene_id:null}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.items.filter(i=>i.kind==='run')).toEqual([first]);
    expect(first).toMatchObject({end:expect.any(Number),start});
    expect(first.kind==='run' && first.entries.filter(e=>e.type==='tool')).toHaveLength(2);
    f.setActive({stream_id:'callback-two',origin:'callback',scene_id:null,finished:false,next_seq:2,events:[
      {seq:1,event:'reasoning',data:{scene_id:null,text:'separate callback'}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    const runs=f.state.items.filter(i=>i.kind==='run');
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({streamId:'callback-two',entries:[expect.objectContaining({type:'think'})]});
  } finally {f.runtime.dispose();}
});

it('clears SBS between replies on an open transport and resumes on fresh progress', async () => {
  const f = await fixture();
  try {
    const active = {stream_id:'sbs-open',origin:'callback',scene_id:null,finished:false};
    f.setActive({...active,next_seq:2,events:[
      {seq:1,event:'reasoning',data:{scene_id:null,text:'first'}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.sbsStreamingOrigin).toBe('callback');
    f.setActive({...active,next_seq:3,events:[
      {seq:2,event:'message_stop',data:{scene_id:null}},
    ]});
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.state.sbsStreamingOrigin).toBeUndefined();
    expect(f.state.sbsActivityPhase).toBeUndefined();
    f.setActive({...active,next_seq:4,events:[
      {seq:3,event:'reasoning',data:{scene_id:null,text:'second'}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.sbsStreamingOrigin).toBe('callback');
  } finally { f.runtime.dispose(); }
});

it('identifies SBS before its first delta even when the discovery response omits scene_id', async () => {
  const f = await fixture();
  try {
    f.setActive({stream_id:'sbs-empty',origin:'callback',finished:false,next_seq:1,events:[]});
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.sbsStreamingOrigin).toBe('callback');
    expect(f.state.streaming).toBe(false);
    expect(f.state.items.filter(i=>i.kind==='run' && i.sceneId==='room')).toHaveLength(0);
    await f.runtime.stopCurrentTurn();
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it('hands off SBS status even before its first autonomous progress event', async () => {
  const f = await fixture();
  try {
    const active = {stream_id:'sbs-pending',origin:'callback',scene_id:null,finished:false,next_seq:1,events:[]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.sbsStreamingOrigin).toBe('callback');
    f.setActive({...active,next_seq:2,events:[
      {seq:1,event:'reasoning',data:{scene_id:'room',text:'working on room reply'}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.sbsStreamingOrigin).toBeUndefined();
    expect(f.state.streaming).toBe(true);
  } finally {f.runtime.dispose();}
});

it('uses the explicit room identity for a scene reply on an SBS-origin transport', async () => {
  const f = await fixture();
  try {
    f.setActive({stream_id:'sbs-addressed',origin:'callback',scene_id:'room',finished:false,next_seq:2,
      events:[{seq:1,event:'reasoning',data:{scene_id:'room',text:'room work'}}]});
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.streaming).toBe(true);
    expect(f.state.sbsStreamingOrigin).toBeUndefined();
    expect(f.state.items.find(i=>i.kind==='run')).toMatchObject({sceneId:'room',autonomousOrigin:undefined});
  } finally {f.runtime.dispose();}
});

it('brings in a short autonomous reply from history without refresh or focus', async () => {
  const f = await fixture();
  try {
    f.history.push({seq:1,role:'being',content:'short SBS result',at:new Date().toISOString()});
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.items.filter(i=>i.kind==='message' && i.text==='short SBS result')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.items.filter(i=>i.kind==='message' && i.text==='short SBS result')).toHaveLength(1);
  } finally {f.runtime.dispose();}
});

it('skips an already rendered reply when its live stream is discovered again for replay', async () => {
  const activity = vi.fn();
  const f = await fixture('', { onSceneActivity: activity });
  try {
    await f.runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    const text = {scene_id:'room',delta:{text:'same answer'}};
    const persisted = {scene_id:'room',persisted:{kind:'self',seq:9422,from:'final',stream_id:'human-1'}};
    const stop = {scene_id:'room'};
    f.emit('content_block_delta', text);
    f.emit('meta', persisted);
    f.emit('message_stop', stop);
    f.closeStream();
    await vi.advanceTimersByTimeAsync(20);
    const answers = () => f.state.items.filter(i => i.kind === 'message' && i.text === 'same answer');
    expect(answers()).toHaveLength(1);
    expect(answers()[0]).toMatchObject({historySeq:9422});
    expect(activity).toHaveBeenLastCalledWith({room:'done'});

    f.setActive({stream_id:'human-1',origin:'human',scene_id:'room',finished:false,next_seq:4,events:[
      {seq:1,event:'content_block_delta',data:text},
      {seq:2,event:'meta',data:persisted},
      {seq:3,event:'message_stop',data:stop},
    ]});
    await vi.advanceTimersByTimeAsync(11000);
    expect(answers()).toHaveLength(1);
    expect(activity).toHaveBeenLastCalledWith({room:'done'});
    expect(f.state.thinking).toBe(false);
    expect(f.fetcher.mock.calls.some(([url]) => new URL(url).searchParams.get('after') === '3' &&
      new URL(url).pathname === '/api/stream/active')).toBe(true);

    f.setActive({stream_id:'human-1',origin:'human',scene_id:'room',finished:true,next_seq:7,events:[
      {seq:4,event:'meta',data:{scene_id:'room',continuation:true}},
      {seq:5,event:'content_block_delta',data:text},
      {seq:6,event:'message_stop',data:stop},
    ]});
    await vi.advanceTimersByTimeAsync(2000);
    expect(answers()).toHaveLength(2);
  } finally {f.runtime.dispose();}
});

it('reports a failed replacement read and never revives retired rows on retry', async () => {
  const f = await fixture();
  try {
    const row = {seq:1, scene_id:'room', role:'being', from:'final', content:'old'};
    f.history.push(row);
    await f.runtime.refreshHistory();
    const replies = () => f.state.items.filter(i => i.kind === 'message' && i.role === 'being');
    expect(replies()).toMatchObject([{historySeq:1, text:'old'}]);
    f.fetcher.mockResolvedValueOnce(Response.json(
      {code:'history_cursor_expired', history_epoch:'new'}, {status:409},
    )).mockResolvedValueOnce(new Response(null, {status:503}));
    await f.runtime.refreshHistory();
    expect(f.state.historyLoadFailed).toBe(true);
    expect(f.state.historyEpoch).toBe('new');
    expect(replies()).toEqual([]);
    f.fetcher.mockResolvedValueOnce(Response.json({
      history_epoch:'new', messages:[{...row, content:'new', from:'partial'}],
    }));
    await f.runtime.refreshHistory();
    expect(f.state.historyLoadFailed).toBe(false);
    expect(replies()).toMatchObject([{historySeq:1, text:'new', persistedFrom:'partial'}]);
  } finally { f.runtime.dispose(); }
});

it.each(['before', 'after'])('keeps identical replies in known rooms separate when history arrives %s stop', async order => {
  const f = await fixture();
  try {
    f.state.sceneNames = {room:'A', other:'B'};
    await f.runtime.send('check');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room', delta:{text:'收到'}});
    await vi.advanceTimersByTimeAsync(20);
    const load = async () => {
      f.history.push({seq:1, scene_id:'other', role:'being', content:'收到', at:new Date().toISOString()});
      await f.runtime.refreshHistory();
    };
    if (order === 'before') await load();
    f.emit('message_stop', {scene_id:'room'});
    await vi.advanceTimersByTimeAsync(20);
    if (order === 'after') await load();
    const answers = () => f.state.items.filter(i => i.kind === 'message').filter(i => i.role === 'being');
    expect(answers().map(i => [i.sceneId, i.historySeq])).toEqual([
      ['room', undefined], ['other', 1],
    ]);
    f.history.push({seq:2, scene_id:'room', role:'being', content:'收到', at:new Date().toISOString()});
    await f.runtime.refreshHistory();
    expect(answers().map(i => [i.sceneId, i.historySeq])).toEqual([['other', 1], ['room', 2]]);
  } finally { f.runtime.dispose(); }
});

it.each(['cursor', 'overlap', 'reopened'])('refreshes a partial row finalized at the same sequence (%s)', async mode => {
  const f = await fixture();
  const text = '会议改到周五下午';
  try {
    if (mode !== 'reopened') {
      await f.runtime.send('会议时间');
      f.emit('content_block_delta', {scene_id:'room', delta:{text}});
      f.emit('message_stop', {scene_id:'room'});
      f.setActive(null);
      f.closeStream();
      await vi.advanceTimersByTimeAsync(150);
      await f.runtime.refreshHistory();
    }
    const original = f.state.items.find(item => item.kind === 'message' && item.role === 'being');
    f.history.push({seq:1, scene_id:'room', role:'user', content:'会议时间'},
      {seq:2, scene_id:'room', role:'being', from:'partial', content:'会议改到'});
    await f.runtime.refreshHistory();
    if (original) {
      const visible = replyBubbles(f.state.items).filter(item => item.kind === 'message' && item.role === 'being');
      expect(visible).toEqual([original]);
      expect(original).toMatchObject({text});
    }
    Object.assign(f.history[1], {from:'final', content:text});
    if (mode === 'overlap') f.fetcher.mockImplementationOnce(async () => Response.json({messages:f.history}));
    await f.runtime.refreshHistory();
    const answers = f.state.items.filter(item => item.kind === 'message' && item.role === 'being');
    expect(answers).toMatchObject([{text, historySeq:2, persistedFrom:'final', interim:false}]);
    if (original) expect(answers[0]).toBe(original);
  } finally { f.runtime.dispose(); }
});

it.each(['before', 'after', 'ahead'])('keeps the final SSE receipt across partial history (order: %s)', async order => {
  const f = await fixture();
  try {
    f.fetcher.mockResolvedValueOnce(Response.json({history_epoch:'current', messages:[]}));
    await f.runtime.refreshHistory();
    await f.runtime.send('check');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room', delta:{text:'周五下午开会'}});
    await vi.advanceTimersByTimeAsync(20);
    const load = async () => {
      f.history.push({seq:2, scene_id:'room', role:'being', from:'partial', content:'周五'});
      if (order === 'ahead')
        f.history.push({seq:3, scene_id:'other', role:'being', from:'final', content:'other reply'});
      await f.runtime.refreshHistory();
    };
    if (order !== 'after') await load();
    f.emit('meta', {scene_id:'room', persisted:{kind:'self', history_epoch:'current', seq:2, from:'final', stream_id:'human-1'}});
    f.emit('message_stop', {scene_id:'room'});
    await vi.advanceTimersByTimeAsync(20);
    if (order === 'after') await load();
    const answers = () => f.state.items.filter(i => i.kind === 'message' && i.role === 'being' && i.sceneId === 'room');
    expect(answers()).toMatchObject([{historySeq:2, text:'周五下午开会', persistedFrom:'final', interim:false}]);
    // An authoritative correction of the same final row must still win.
    f.fetcher.mockResolvedValueOnce(Response.json({ messages:[
      {seq:2, scene_id:'room', role:'being', from:'final', content:'周五下午三点开会'},
    ] }));
    await f.runtime.refreshHistory();
    expect(answers()).toMatchObject([{historySeq:2, text:'周五下午三点开会', persistedFrom:'final'}]);
  } finally { f.runtime.dispose(); }
});

it.each(['message_stop', 'EOF', 'EOF during the next POST'])('retires an unnumbered reply after %s when history changes', async boundary => {
  const f = await fixture();
  let finishPost: ((response: Response) => void) | undefined;
  try {
    f.fetcher.mockResolvedValueOnce(Response.json({history_epoch:'old',messages:[]}));
    await f.runtime.refreshHistory();
    await f.runtime.send('request a form');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'previous form'}});
    if (boundary === 'message_stop') f.emit('message_stop', {scene_id:'room'});
    else { f.setActive(null); f.closeStream(); }
    await vi.advanceTimersByTimeAsync(20);
    const replies = () => f.state.items.filter(item=>item.kind==='message' && item.role==='being');
    expect(replies()).toMatchObject([{text:'previous form',streaming:false}]);
    if (boundary === 'EOF during the next POST') {
      f.fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finishPost = resolve; }));
      await f.runtime.send('new request');
      await vi.advanceTimersByTimeAsync(20);
      expect(finishPost).toBeDefined();
      expect(f.state.streaming).toBe(true);
    }
    f.fetcher.mockResolvedValueOnce(Response.json({history_epoch:'new',messages:[
      {seq:1,role:'being',scene_id:'room',content:'replacement form'},
    ]}));
    await f.runtime.refreshHistory();
    expect(f.state.historyEpoch).toBe('new');
    expect(replies()).toMatchObject([{text:'replacement form'}]);
  } finally {
    finishPost?.(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(20);
    f.runtime.dispose();
  }
});

it('keeps current reply fragments, background streams and queued text through a history reset', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('question');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'progress'}});
    f.emit('reasoning', {scene_id:'room',text:'still working'});
    f.emit('content_block_delta', {scene_id:'other',delta:{text:'background'}});
    await vi.advanceTimersByTimeAsync(20);
    await f.runtime.send('later', []);
    const messages = () => f.state.items.filter(item=>item.kind==='message');
    const pending = messages();
    expect(pending).toMatchObject([
      {role:'user',text:'question'}, {text:'progress',streaming:false},
      {text:'background',streaming:true}, {role:'user',text:'later',queued:true},
    ]);
    f.fetcher.mockResolvedValueOnce(Response.json({history_epoch:'replacement',messages:[]}));
    await f.runtime.refreshHistory();
    expect(f.state.historyEpoch).toBe('replacement');
    for (const message of pending) expect(messages()).toContain(message);
    f.emit('content_block_delta', {scene_id:'other',delta:{text:' reply'}});
    f.emit('message_stop', {scene_id:'other'});
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'final'}});
    await vi.advanceTimersByTimeAsync(20);
    expect(messages().map(message=>message.text)).toContain('background reply');
    expect(messages().map(message=>message.text)).toContain('final');
  } finally { f.runtime.dispose(); }
});

it('binds reused sequence numbers to the current history and ignores a late retired receipt', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    const receipt = (epoch: string, seq = 1) => ({
      scene_id: 'room', persisted: {kind: 'self', seq, history_epoch: epoch, from: 'final', stream_id: 'human-1'},
    });
    for (const epoch of ['initial', 'replacement']) {
      f.emit('content_block_delta', {scene_id: 'room', delta: {text: epoch}});
      f.emit('meta', receipt(epoch));
      f.emit('message_stop', {scene_id: 'room'});
      await vi.advanceTimersByTimeAsync(20);
      expect(f.state.historyEpoch).toBe(epoch);
      expect(f.state.items.filter(item => item.kind === 'message' && item.historySeq))
        .toMatchObject([{historySeq: 1, text: epoch}]);
    }
    f.emit('meta', receipt('initial', 2));
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.historyEpoch).toBe('replacement');
    expect(f.state.items).toContainEqual(expect.objectContaining({historySeq: 1, text: 'replacement'}));
  } finally { f.runtime.dispose(); }
});

it('discards partial pages if the live stream changes history while the next page fails', async () => {
  const f = await fixture();
  try {
    f.history.push({seq: 1, role: 'being', scene_id: 'room', content: 'previous baseline'});
    await f.runtime.refreshHistory();
    await f.runtime.send('replace');
    await vi.advanceTimersByTimeAsync(20);
    const original = fetch;
    let failPage!: (error: Error) => void;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const url = new URL(input);
      if (url.pathname !== '/api/history') return original(input, init);
      const after = url.searchParams.get('after');
      if (after === '1')
        return Response.json({messages: [{seq: 2, role: 'being', scene_id: 'room', content: 'previous page'}]});
      if (after === '2') return new Promise<Response>((_, reject) => { failPage = reject; });
      return Response.json({history_epoch: 'replacement', messages: []});
    });
    const refreshing = f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id: 'room', delta: {text: 'live reply'}});
    f.emit('meta', {scene_id: 'room', persisted: {
      kind: 'self', seq: 1, history_epoch: 'replacement', from: 'final', stream_id: 'human-1',
    }});
    await vi.advanceTimersByTimeAsync(20);
    failPage(new Error('lost connection to previous history'));
    await refreshing;
    expect(f.state.historyEpoch).toBe('replacement');
    expect(f.state.items.filter(item => item.kind === 'message' && item.historySeq))
      .toMatchObject([{historySeq: 1, text: 'live reply'}]);
  } finally { f.runtime.dispose(); }
});

it('keeps one activity record when a refreshed human stream finishes after replay', async () => {
  const f = await fixture();
  try {
    const active = {stream_id:'refresh-human',origin:'human',finished:false,next_seq:5,events:[
      {seq:1,event:'reasoning',data:{scene_id:'room',text:'checking'}},
      {seq:2,event:'tool_use',data:{scene_id:'room',name:'read'}},
      {seq:3,event:'tool_result',data:{scene_id:'room',content:'done'}},
      {seq:4,event:'content_block_delta',data:{scene_id:'room',delta:{text:'answer'}}},
    ]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.items.filter(i=>i.kind==='run')).toHaveLength(1);
    f.setActive({...active,finished:true,next_seq:6,events:[{seq:5,event:'message_stop',data:{scene_id:'room'}}]});
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.state.items.filter(i=>i.kind==='run')).toHaveLength(1);
  } finally {f.runtime.dispose();}
});

it('retries the same replay cursor after an incomplete active snapshot', async () => {
  const f = await fixture();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const active = {stream_id: 'retry-poll', origin: 'human', scene_id: 'room', finished: false};
    f.setActive({...active, next_seq: 2, events: [
      {seq: 1, event: 'content_block_delta', data: {scene_id: 'room', delta: {text: 'first'}}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    f.setActive({});
    await vi.advanceTimersByTimeAsync(500);
    expect(f.state.streaming).toBe(true);
    f.setActive({...active, finished: true, next_seq: 4, events: [
      {seq: 2, event: 'content_block_delta', data: {scene_id: 'room', delta: {text: ' second'}}},
      {seq: 3, event: 'message_stop', data: {scene_id: 'room'}},
    ]});
    await vi.advanceTimersByTimeAsync(1000);
    const polls = f.fetcher.mock.calls.map(([url]) => new URL(url))
      .filter(url => url.pathname === '/api/stream/active' && url.searchParams.has('after'));
    expect(polls.map(url => url.searchParams.get('after'))).toEqual(['1', '1']);
    expect(f.state.streaming).toBe(false);
    expect(f.state.items.filter(item => item.kind === 'message')).toMatchObject([{text: 'first second'}]);
  } finally { f.runtime.dispose(); }
});

it('keeps replaying a stream that makes progress beyond 30 minutes', async () => {
  const f = await fixture();
  try {
    const active = {stream_id:'long-replay',origin:'human',finished:false,next_seq:2,events:[
      {seq:1,event:'reasoning',data:{scene_id:'room',text:'first step'}},
    ]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    const run = f.state.items.find(item => item.kind === 'run');
    expect(run).toBeDefined();
    for (let seq = 2; seq <= 94; seq++) {
      active.events = [{seq,event:'reasoning',data:{scene_id:'room',text:`step ${seq}`}}];
      active.next_seq = seq + 1;
      await vi.advanceTimersByTimeAsync(20000);
    }
    expect(f.state.streaming).toBe(true);
    expect(f.state.items.filter(item => item.kind === 'run')).toEqual([run]);
    f.setActive({...active,finished:true,next_seq:97,events:[
      {seq:95,event:'content_block_delta',data:{scene_id:'room',delta:{text:'long replay answer'}}},
      {seq:96,event:'message_stop',data:{scene_id:'room'}},
    ]});
    await vi.advanceTimersByTimeAsync(5500);
    expect(f.state.streaming).toBe(false);
    expect(f.state.items).toContainEqual(expect.objectContaining({kind:'message',text:'long replay answer'}));
  } finally { f.runtime.dispose(); }
});

it('recovers from replay inactivity even when empty deltas keep arriving', async () => {
  const f = await fixture();
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const active = {stream_id:'idle-replay',origin:'human',finished:false,next_seq:2,events:[
      {seq:1,event:'reasoning',data:{scene_id:'room',text:'first step'}},
    ]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    for (let seq = 2; seq <= 62; seq++) {
      f.setActive({...active,next_seq:seq + 1,events:[
        {seq,event:'content_block_delta',data:{scene_id:'room',delta:{text:''}}},
      ]});
      await vi.advanceTimersByTimeAsync(20000);
    }
    expect(warnings).toHaveBeenCalledWith('pollActiveStream: stalled past budget, falling back to history');
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally { f.runtime.dispose(); }
});

it('does not reopen a completed replay when an older reconnect probe returns late', async () => {
  const f = await fixture();
  let resolve!: (response: Response) => void;
  try {
    const active = {stream_id:'refresh-race',origin:'human',finished:false,next_seq:4,events:[
      {seq:1,event:'tool_use',data:{scene_id:'room',name:'read'}},
      {seq:2,event:'tool_result',data:{scene_id:'room',content:'done'}},
      {seq:3,event:'content_block_delta',data:{scene_id:'room',delta:{text:'answer'}}},
    ]};
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    f.setActiveRead(() => {
      f.setActiveRead();
      return new Promise(r => {resolve = r;});
    });
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(20);
    expect(resolve).toBeTypeOf('function');
    const finished = {...active,finished:true,next_seq:5,events:[{seq:4,event:'message_stop',data:{scene_id:'room'}}]};
    f.setActive(finished);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.state.items.filter(i=>i.kind==='run')).toHaveLength(1);
    resolve(Response.json(finished));
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.state.items.filter(i=>i.kind==='run')).toHaveLength(1);
    expect(f.state.streaming).toBe(false);
  } finally {f.runtime.dispose();}
});

it('clears a stale open reader after server completion, reconciles the reply and releases the next scene', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('first'); await vi.advanceTimersByTimeAsync(20);
    await f.runtime.selectScene({sceneId:'other',strict:true});
    await f.runtime.send('second');
    expect(f.posts).toHaveLength(1);
    f.history.push({seq:1,role:'user',content:'first',scene_id:'room'},
      {seq:2,role:'being',content:'server completed',scene_id:'room',at:new Date().toISOString()});
    f.setActive(null);
    await vi.advanceTimersByTimeAsync(12000);
    expect(f.posts).toHaveLength(2);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({outcome:'done'});
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it.each([null, {stream_id:'human-1', finished:true}])('keeps reading live SSE when the active snapshot gets ahead of the final reply (%j)', async active => {
  const f = await fixture();
  try {
    await f.runtime.send('wait for the final frame');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('tool_use', {scene_id:'room',id:'tool-1',name:'read'});
    f.emit('tool_result', {scene_id:'room',tool_use_id:'tool-1',content:'done'});
    await vi.advanceTimersByTimeAsync(60000);
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.streaming).toBe(true);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'the delayed final reply'}});
    f.emit('message_stop', {scene_id:'room'});
    f.closeStream();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({outcome:'done',replyConfirmed:true});
    expect(f.state.items.filter(i=>i.kind==='message' && i.text==='the delayed final reply')).toHaveLength(1);
  } finally {f.runtime.dispose();}
});

it.each(['', '/being/alice'])('ignores an idle response captured before a new send (API prefix: %s)', async apiPrefix => {
  const f = await fixture(apiPrefix);
  let resolve!: (response:Response)=>void;
  try {
    f.setActiveRead(()=>new Promise(r=>{resolve=r;}));
    await vi.advanceTimersByTimeAsync(10000);
    f.setActiveRead();
    await f.runtime.send('new task'); await vi.advanceTimersByTimeAsync(20);
    resolve(new Response(null,{status:204}));
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta',{scene_id:'room',delta:{text:'still live'}});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(i=>i.kind==='message' && i.text==='still live')).toMatchObject({streaming:true});
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({status:'replying'});
  } finally {f.runtime.dispose();}
});

it.each([{status:503,body:{}},{status:200,body:{}},{status:200,body:null}])('does not reset an active reader on an unavailable or malformed snapshot ($status, $body)', async ({status,body}) => {
  const f = await fixture();
  try {
    await f.runtime.send('active'); await vi.advanceTimersByTimeAsync(20);
    f.setActiveRead(async()=>Response.json(body, {status}));
    await vi.advanceTimersByTimeAsync(10020);
    f.emit('content_block_delta',{scene_id:'room',delta:{text:'preserved'}});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(i=>i.kind==='message' && i.text==='preserved')).toMatchObject({streaming:true});
  } finally {f.runtime.dispose();}
});

it('releases a vanished stream with no reply after the reader grace period so another scene can send', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('lost response'); await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta',{scene_id:'room',delta:{text:'unfinished fragment'}});
    f.setActive(null);
    await vi.advanceTimersByTimeAsync(45000);
    expect(f.state.streaming).toBe(false);
    expect(f.state.thinking).toBe(false);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({outcome:'error',waitingForReply:false});
    expect(f.state.items.find(i=>i.kind==='message' && i.text==='unfinished fragment')).toMatchObject({streaming:false,interim:true});
    await f.runtime.selectScene({sceneId:'other',strict:true});
    await f.runtime.send('next request');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.posts).toHaveLength(2);
    expect(f.state.items.some(i=>i.kind==='message' && i.queued)).toBe(false);
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it('keeps a server-confirmed running stream through idle checks and omits bodies from diagnostics', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('PRIVATE_MESSAGE_SENTINEL');
    await vi.advanceTimersByTimeAsync(40000);
    f.emit('content_block_delta',{scene_id:'room',delta:{text:'PRIVATE_RESPONSE_SENTINEL'}});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(i=>i.kind==='message' && i.text==='PRIVATE_RESPONSE_SENTINEL')).toMatchObject({streaming:true});
    const logs = vi.mocked(console.info).mock.calls.filter(call=>call[0]==='[chat-network]').map(call=>call[1]).join('\n');
    expect(logs).toContain('"status":200');
    expect(logs).not.toContain('PRIVATE_MESSAGE_SENTINEL');
    expect(logs).not.toContain('PRIVATE_RESPONSE_SENTINEL');
    expect(logs).not.toContain('content_block_delta');
  } finally {f.runtime.dispose();}
});

it.each([null, {stream_id:'completed', finished:true}])('releases a 202 orphan after consecutive idle confirmations (%j) and lets another scene send', async active => {
  const f = await fixture();
  try {
    f.setPost(()=>Response.json({queued:true},{status:202}));
    await f.runtime.send('accepted but never resumed');
    f.setActive(active);
    await vi.advanceTimersByTimeAsync(50000);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({status:'queued'});
    await f.runtime.selectScene({sceneId:'other',strict:true});
    await f.runtime.send('next scene');
    expect(f.posts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(22000);
    expect(f.posts).toHaveLength(2);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({outcome:'timeout',waitingForReply:false,
      replyWait:{httpStatus:202, active:{status:active ? 200 : 204, state:active ? 'finished' : 'idle'},history:{failed:false}}});
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it('restarts the orphan grace period after an unavailable observation', async () => {
  const f = await fixture();
  try {
    f.setPost(()=>Response.json({queued:true},{status:202}));
    await f.runtime.send('awaiting resume');
    await vi.advanceTimersByTimeAsync(50000);
    f.setActiveRead(async()=>Response.json({}, {status:503}));
    await vi.advanceTimersByTimeAsync(30000);
    f.setActiveRead();
    await vi.advanceTimersByTimeAsync(50000);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({status:'queued'});
    await vi.advanceTimersByTimeAsync(21000);
    expect(f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')).toMatchObject({outcome:'timeout'});
  } finally {f.runtime.dispose();}
});

it('does not insert an old room timestamp after a newer visible SBS reply', async () => {
  const f = await fixture();
  try {
    f.state.setShowSbsMessages(true);
    f.history.push({seq:1,role:'being',content:'old room reply',scene_id:'room',at:new Date(Date.now()-600000).toISOString()});
    await vi.advanceTimersByTimeAsync(10020);
    f.history.push({seq:2,role:'being',content:'new SBS reply',at:new Date().toISOString()});
    await vi.advanceTimersByTimeAsync(10020);
    const before = f.state.items.filter(i=>i.kind==='separator' && !i.marker).length;
    await f.runtime.send('interrupt after global reply');
    expect(f.state.items.filter(i=>i.kind==='separator' && !i.marker)).toHaveLength(before);
  } finally {f.runtime.dispose();}
});


it.each(['missing stop', 'normal stop', 'late stop', 'duplicate stop', 'late 202', 'error'])(
  'keeps a promoted 202 reply separate and drains the third question once (%s)',
  async order => {
    const f = await fixture();
    const { runtime, state } = f;
    const messages = () => state.items.filter(item => item.kind === 'message');
    const postTexts = () => f.posts.map(post => post.message);
    const text = (value: string) => f.emit('content_block_delta', {delta:{text:value}});
    const stop = () => f.emit('message_stop', {});
    try {
      await runtime.send('周一安排');
      await vi.advanceTimersByTimeAsync(20);
      text('周一开会');
      await vi.advanceTimersByTimeAsync(20);
      const [first, original] = messages();
      await runtime.send('周二安排');
      const second = messages().find(item => item.queued)!;
      let accept!: (response: Response) => void;
      f.setPost(() => new Promise<Response>(resolve => { accept = resolve; }));
      await second.interruptQueued!();
      await vi.advanceTimersByTimeAsync(0);
      if (order !== 'late 202') accept(new Response(null, {status:202}));
      await vi.advanceTimersByTimeAsync(20);
      await runtime.send('周三安排');
      const third = messages().find(item => item.queued)!;
      expect(postTexts()).toEqual(['周一安排', '周二安排']);

      // A 202 receipt alone cannot move the last token of the first answer.
      text('。');
      if (['normal stop', 'duplicate stop', 'late 202'].includes(order)) stop();
      if (order === 'duplicate stop') stop();
      f.emit('meta', {continuation:true, scene_id:'room'});
      if (order === 'late stop') stop();
      if (order === 'error') f.emit('error', {message:'fixture failure'});
      else {
        text('周二');
        f.emit('meta', {continuation:true, scene_id:'room'});
        text('出差');
        stop();
        if (order === 'duplicate stop') stop();
      }
      await vi.advanceTimersByTimeAsync(20);
      if (order === 'late 202') accept(new Response(null, {status:202}));
      await vi.advanceTimersByTimeAsync(20);
      expect(postTexts()).toHaveLength(2);
      f.setActive(null);
      f.setPost(() => new Response('event: content_block_delta\ndata: {"delta":{"text":"周三休息"}}\n\nevent: message_stop\ndata: {}\n\n'));
      f.closeStream();
      await vi.advanceTimersByTimeAsync(4200);

      expect.soft(postTexts()).toEqual(['周一安排', '周二安排', '周三安排']);
      expect.soft(state.sendWillQueue).toBe(false);
      expect.soft(original).toMatchObject({text:'周一开会。', requestMessageId:first.id, streaming:false});
      expect.soft(state.items.filter(i => i.kind === 'separator')).toMatchObject([{continuationTurn:second.id}]);
      if (order === 'error') {
        expect(state.items.find(i => i.kind === 'run')).toMatchObject({status:'error'});
        expect(messages().find(i => i.role === 'system')).toMatchObject({text:'⚠ fixture failure', statusMessageId:second.id});
      } else {
        expect(messages().filter(i => i.role === 'being')).toMatchObject([
          {text:'周一开会。', requestMessageId:first.id},
          {text:'周二出差', requestMessageId:second.id},
          {text:'周三休息', requestMessageId:third.id},
        ]);
        expect(messages()[1]).toBe(original);
      }
    } finally { runtime.dispose(); }
  },
);

it('does not confirm a 202 with the first answer when its first delta arrives after admission', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('周一安排');
    await vi.advanceTimersByTimeAsync(20);
    f.setPost(() => new Response(null, {status:202}));
    await f.runtime.send('周二安排', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {delta:{text:'周一开会'}});
    f.emit('message_stop', {});
    f.emit('meta', {continuation:true});
    f.closeStream();
    f.setActive(null);
    await vi.advanceTimersByTimeAsync(4200);
    expect(f.state.sendWillQueue).toBe(true);
    expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({status:'waiting'});
  } finally { f.runtime.dispose(); }
});

it.each(['room', 'other'])('splits a replay handed to the same scene without a first stop (reader: %s)', async reader => {
  const f = await fixture();
  try {
    f.history.push({seq:1, role:'user', scene_id:'room', content:'周二安排'});
    await f.runtime.refreshHistory();
    const question = f.state.items.find(i => i.kind === 'message' && i.role === 'user')!;
    f.setActive({stream_id:'shared', origin:'human', scene_id:reader, finished:false, next_seq:5, events:[
      {seq:1, event:'content_block_delta', data:{scene_id:'room', delta:{text:'周一开会'}}},
      {seq:2, event:'meta', data:{scene_id:'room', continuation:true}},
      {seq:3, event:'content_block_delta', data:{scene_id:'room', delta:{text:'周二出差'}}},
      {seq:4, event:'message_stop', data:{scene_id:'room'}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([
      {text:'周一开会', streaming:false},
      {text:'周二出差', requestMessageId:question.id, streaming:false},
    ]);
  } finally { f.runtime.dispose(); }
});

it('keeps the admitted question when another interrupt is rejected before continuation', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('周一安排');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {delta:{text:'周一开会'}});
    await vi.advanceTimersByTimeAsync(20);
    f.setPost(() => new Response(null, {status:202}));
    await f.runtime.send('周二安排', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    const second = f.state.items.find(i => i.kind === 'message' && i.text === '周二安排')!;
    f.setPost(() => new Response(null, {status:400}));
    await f.runtime.send('rejected', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    f.emit('meta', {continuation:true});
    f.emit('content_block_delta', {delta:{text:'周二出差'}});
    f.emit('message_stop', {});
    f.closeStream();
    f.setActive(null);
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(i => i.kind === 'separator')).toMatchObject({continuationTurn:second.id});
    expect(f.state.items.find(i => i.kind === 'message' && i.text === '周二出差')).toMatchObject({requestMessageId:second.id});
    expect(f.state.sendWillQueue).toBe(false);
  } finally { f.runtime.dispose(); }
});

it('separates settled replay segments even before the user history arrives', async () => {
  const f = await fixture();
  try {
    const delta = (seq: number, text: string) => ({seq, event:'content_block_delta', data:{delta:{text}}});
    const next = (seq: number) => ({seq, event:'meta', data:{continuation:true}});
    f.setActive({stream_id:'shared', origin:'human', scene_id:'room', finished:false, next_seq:7, events:[
      delta(1, '周一开会'), next(2), delta(3, '周二出差'), next(4), delta(5, '周三休息'),
      {seq:6, event:'message_stop', data:{}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.items.filter(i => i.kind === 'message').map(i => i.text)).toEqual(['周一开会', '周二出差', '周三休息']);
  } finally { f.runtime.dispose(); }
});

it('never uses a settled replay prefix to confirm the unanswered 202 after it', async () => {
  const f = await fixture();
  try {
    f.setPost(() => new Response(null, {status:202}));
    f.setActive({stream_id:'shared', origin:'human', scene_id:'room', finished:false, next_seq:4, events:[
      {seq:1, event:'content_block_delta', data:{delta:{text:'周一开会'}}},
      {seq:2, event:'meta', data:{continuation:true}},
      {seq:3, event:'message_stop', data:{}},
    ]});
    await f.runtime.send('周二安排');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(i => i.kind === 'message' && i.role === 'being')).toMatchObject({text:'周一开会', streaming:false});
    expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({status:'waiting'});
  } finally { f.runtime.dispose(); }
});

it.each([true, false])('shows an ordinary interrupt only on continuation and reconciles its history marker (scene metadata: %s)', async explicitScene => {
  const f = await fixture();
  try {
    void f.runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('reasoning', {scene_id:'room',text:'working'});
    await vi.advanceTimersByTimeAsync(20);
    f.setPost(()=>Response.json({queued:true},{status:202}));
    await f.runtime.send('change direction', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.find(i=>i.kind==='run')).toMatchObject({label:'消息已接收'});
    const markers = () => f.state.items.filter(i=>i.kind==='separator' && i.text.includes('先回应你'));
    expect(markers()).toHaveLength(0);
    const at = new Date().toISOString();
    f.emit('meta', {continuation:true,...(explicitScene ? {scene_id:'room'} : {})});
    await vi.advanceTimersByTimeAsync(20);
    expect(markers()).toHaveLength(1);
    f.emit('meta', {continuation:true,...(explicitScene ? {scene_id:'room'} : {})});
    f.history.push({seq:1,from:'system',type:'marker',content:'[breath yielded]',scene_id:'room',at});
    await vi.advanceTimersByTimeAsync(10020);
    await vi.advanceTimersByTimeAsync(20);
    expect(markers()).toHaveLength(1);
    expect(markers()[0]).toMatchObject({historySeq:1});
  } finally {f.runtime.dispose();}
});

it('keeps unaddressed persisted handoffs out of the current room SBS view', async () => {
  const f = await fixture();
  try {
    f.history.push({seq:1,from:'system',type:'marker',content:'[breath yielded]',at:new Date().toISOString()});
    await f.runtime.refreshHistory();
    expect(f.state.items.find(i=>i.kind==='separator' && i.marker)).toMatchObject({handoffMarker:true});
    expect(sceneItems(f.state.items,'current',{sceneId:'room',strict:true},true).some(i=>i.kind==='separator' && i.marker)).toBe(false);
    expect(sceneItems(f.state.items,'all',{sceneId:'room'},true).some(i=>i.kind==='separator' && i.marker)).toBe(false);
  } finally {f.runtime.dispose();}
});

it('restores one continuation marker from a refreshed stream with user history', async () => {
  const f = await fixture();
  try {
    f.history.push({seq:1,role:'user',content:'change direction',scene_id:'room',at:new Date().toISOString()});
    await vi.advanceTimersByTimeAsync(10020);
    f.setActive({stream_id:'refresh-interrupt',origin:'human',scene_id:'room',finished:false,next_seq:3,events:[
      {seq:1,event:'meta',data:{continuation:true,scene_id:'room'}},
      {seq:2,event:'reasoning',data:{scene_id:'room',text:'new direction'}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    expect(f.state.items.filter(i=>i.kind==='separator' && i.text.includes('先回应你'))).toHaveLength(1);
  } finally {f.runtime.dispose();}
});

it('does not turn the settled prefix of a resumed human stream into a zero-second run', async () => {
  const f = await fixture();
  try {
    const at = new Date(Date.now() - 6000).toISOString();
    f.history.push(
      {seq:10,from:'system',type:'marker',content:'[breath yielded]',scene_id:'room',at},
      {seq:11,role:'user',content:'change direction',scene_id:'room',at:new Date(Date.now() - 5900).toISOString()},
    );
    await f.runtime.refreshHistory();
    const events = Array.from({length:9}, (_, index) => [
      {seq:7147+index*2,event:'tool_use',data:{scene_id:'room',id:`old-${index}`,name:'old task'}},
      {seq:7148+index*2,event:'tool_result',data:{scene_id:'room',tool_use_id:`old-${index}`,content:'done'}},
    ]).flat();
    f.setActive({stream_id:'resumed-human',origin:'human',finished:false,next_seq:8745,events:[
      ...events,
      {seq:8534,event:'content_block_delta',data:{scene_id:'room',delta:{text:'earlier progress'}}},
      {seq:8535,event:'message_stop',data:{scene_id:'room'}},
      {seq:8536,event:'meta',data:{continuation:true,scene_id:'room'}},
      {seq:8742,event:'tool_use',data:{scene_id:'room',id:'new-tool',name:'current task'}},
      {seq:8744,event:'tool_result',data:{scene_id:'room',tool_use_id:'new-tool',content:'done'}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    const runs = f.state.items.filter(item => item.kind==='run');
    expect(runs).toHaveLength(1);
    expect(runs[0].entries.filter(entry=>entry.type==='tool').map(entry=>entry.name)).toEqual(['current task']);
    expect(f.state.items.some(item=>item.kind==='message' && item.text==='earlier progress')).toBe(true);
    expect(f.state.items.filter(item=>item.kind==='separator' && item.text.includes('先回应你'))).toHaveLength(1);
    expect(f.state.items.find(item=>item.kind==='separator' && item.text.includes('先回应你'))).toMatchObject({historySeq:10});
    f.setActive({stream_id:'resumed-human',origin:'human',finished:true,next_seq:8747,events:[
      {seq:8745,event:'content_block_delta',data:{scene_id:'room',delta:{text:'new answer'}}},
      {seq:8746,event:'message_stop',data:{scene_id:'room'}},
    ]});
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.state.items.filter(item=>item.kind==='run')).toHaveLength(1);
    expect(runs[0]).toMatchObject({outcome:'done'});
  } finally {f.runtime.dispose();}
});


it('does not drop unrelated durable replies from the same room during a newer live turn', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('new live question');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', { scene_id: 'room', delta: { text: 'new live reply' } });
    await vi.advanceTimersByTimeAsync(30);
    f.history.push({ seq: 1, role: 'user', scene_id: 'room', content: 'older question', at: '2026-10-01T01:00:00Z' },
      { seq: 2, role: 'being', scene_id: 'room', content: 'older durable reply', at: '2026-10-01T01:00:01Z' });
    await f.runtime.refreshHistory();
    expect(f.state.items.some(item => item.kind === 'message' && item.historySeq === 2 && item.text === 'older durable reply')).toBe(true);
    expect(f.state.items.some(item => item.kind === 'message' && item.text === 'new live reply' && item.streaming)).toBe(true);
  } finally { f.runtime.dispose(); }
});

it('keeps a scene wait deadline and progress independent of another scene on the shared SSE', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('finish this scene');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'stage reply'}});
    f.emit('meta', {scene_id:'room',persisted:{kind:'self',seq:10,from:'partial',stream_id:'human-1'}});
    f.emit('message_stop', {scene_id:'room'});
    await vi.advanceTimersByTimeAsync(20);
    const run = f.state.items.find(i=>i.kind==='run' && i.sceneId==='room')!;
    const waits = () => vi.mocked(console.info).mock.calls.filter(call=>call[0]==='[chat-reply-wait]')
      .map(call=>JSON.parse(call[1])).filter(e=>e.sceneId==='room');
    const initial = waits().find(e=>e.event==='started');
    expect(run).toMatchObject({status:'waiting'});
    await vi.advanceTimersByTimeAsync(60000);
    f.emit('content_block_delta', {scene_id:'other',delta:{text:'another scene answer'}});
    f.emit('meta', {scene_id:'other',persisted:{kind:'self',seq:11,from:'final',stream_id:'human-1'}});
    f.emit('message_stop', {scene_id:'other'});
    f.closeStream(); f.setActive(null);
    await vi.advanceTimersByTimeAsync(20);
    expect(run).toMatchObject({status:'waiting'});
    expect(waits().at(-1).lastProgressAt).toBe(initial.lastProgressAt);
    expect(waits().at(-1).waitDeadline).toBe(initial.waitDeadline);
    await vi.advanceTimersByTimeAsync(2100);
    expect(run).toMatchObject({outcome:'error',waitingForReply:false});
    expect(f.state.items.find(i=>i.kind==='message' && i.text==='another scene answer')).toMatchObject({sceneId:'other'});
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it('does not restart the reply wait when a tool event repeats after a boundary', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('read report');
    await vi.advanceTimersByTimeAsync(20);
    const start = { scene_id: 'room', id: 'read', name: 'read_file' };
    const result = { scene_id: 'room', tool_use_id: 'read', content: 'report' };
    f.emit('tool_use', start);
    f.emit('tool_result', result);
    f.emit('message_stop', { scene_id: 'room' });
    await vi.advanceTimersByTimeAsync(60000);
    const run = f.state.items.find(item => item.kind === 'run')!;
    expect(run).toMatchObject({ status: 'waiting' });
    f.emit('tool_use', start);
    f.emit('tool_result', result);
    f.closeStream();
    f.setActiveRead(async () => new Response(null, {status:503}));
    await vi.advanceTimersByTimeAsync(240020);
    expect(run).toMatchObject({ outcome: 'timeout', entries: [{ result: 'report' }] });
  } finally { f.runtime.dispose(); }
});

it('starts a fresh wait when its own scene resumes processing', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('resume later');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('reasoning', {scene_id:'room',text:'first phase'});
    f.emit('message_stop', {scene_id:'room'});
    await vi.advanceTimersByTimeAsync(60000);
    f.emit('tool_use', {scene_id:'room',id:'t',name:'read'});
    f.emit('tool_result', {scene_id:'room',tool_use_id:'t',content:'done'});
    f.emit('message_stop', {scene_id:'room'});
    f.closeStream(); f.setActiveRead(async () => new Response(null, {status:503}));
    await vi.advanceTimersByTimeAsync(240020);
    const run = f.state.items.find(i=>i.kind==='run')!;
    expect(run).toMatchObject({status:'waiting'});
    await vi.advanceTimersByTimeAsync(60000);
    expect(run).toMatchObject({outcome:'timeout'});
  } finally {f.runtime.dispose();}
});

it.each(['ack', 'history'])('recognizes a final %s for speech already split off before a tool', async source => {
  const f = await fixture();
  try {
    await f.runtime.send('read and answer');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'the answer'}});
    f.emit('tool_use', {scene_id:'room',id:'t',name:'read'});
    f.emit('tool_result', {scene_id:'room',tool_use_id:'t',content:'done'});
    await vi.advanceTimersByTimeAsync(20);
    const message = f.state.items.find(i=>i.kind==='message' && i.text==='the answer')!;
    expect(message).toMatchObject({interim:true});
    if (source === 'ack') f.emit('meta', {scene_id:'room',persisted:{kind:'self',seq:10,from:'final',stream_id:'human-1'}});
    else {
      f.history.push({seq:10,role:'being',from:'final',scene_id:'room',content:'the answer',at:new Date().toISOString()});
      await f.runtime.refreshHistory();
    }
    f.emit('message_stop', {scene_id:'room'});
    f.closeStream(); f.setActive(null);
    await vi.advanceTimersByTimeAsync(10020);
    expect(message).toMatchObject({interim:false,historySeq:10});
    expect(f.state.items.find(i=>i.kind==='run')).toMatchObject({outcome:'done',label:'已回复'});
    expect(f.state.items.filter(i=>i.kind==='message' && i.text==='the answer')).toHaveLength(1);
  } finally {f.runtime.dispose();}
});

it('reconciles a timed-out scene when its final reply arrives in history, without resending', async () => {
  const f = await fixture();
  try {
    f.setPost(()=>new Response(''));
    f.setActiveRead(async () => new Response(null, {status:503}));
    await f.runtime.send('late result');
    await vi.advanceTimersByTimeAsync(300100);
    const run = f.state.items.find(i=>i.kind==='run')!;
    expect(run).toMatchObject({outcome:'timeout'});
    f.history.push({seq:1,role:'being',from:'final',scene_id:'other',content:'other result',at:new Date().toISOString()},
      {seq:2,role:'being',from:'partial',scene_id:'room',content:'still working',at:new Date().toISOString()});
    await f.runtime.refreshHistory();
    expect(run).toMatchObject({outcome:'timeout'});
    f.history.push({seq:3,role:'being',from:'final',scene_id:'room',content:'late final result',at:new Date().toISOString()});
    await f.runtime.selectScene({sceneId:'other',strict:true});
    await f.runtime.refreshHistory();
    expect(run).toMatchObject({outcome:'done',status:'done',label:'已回复',hint:'',waitingForReply:false});
    expect(f.posts).toHaveLength(1);
    expect(f.fetcher.mock.calls.some(([url])=>new URL(url).pathname==='/api/stop')).toBe(false);
  } finally {f.runtime.dispose();}
});

it('does not let a newer request answer overwrite an older timeout in the same scene', async () => {
  const f = await fixture();
  try {
    f.setPost(()=>new Response(''));
    f.setActiveRead(async () => new Response(null, {status:503}));
    await f.runtime.send('old request');
    await vi.advanceTimersByTimeAsync(300100);
    const old = f.state.items.find(i=>i.kind==='run')!;
    await f.runtime.send('new request');
    await vi.advanceTimersByTimeAsync(20);
    f.history.push({seq:1,role:'being',from:'final',scene_id:'room',content:'new answer',at:new Date().toISOString()});
    await f.runtime.refreshHistory();
    expect(old).toMatchObject({outcome:'timeout'});
    expect(f.state.items.filter(i=>i.kind==='run').at(-1)).toMatchObject({outcome:'done',label:'已回复'});
  } finally {f.runtime.dispose();}
});

it('keeps the live reader when progress overtakes a watchdog probe', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('slow first token');
    await vi.advanceTimersByTimeAsync(74000);
    let finishProbe!: (response: Response) => void;
    f.setActiveRead(() => new Promise(resolve => { finishProbe = resolve; }));
    await vi.advanceTimersByTimeAsync(1100);
    f.setActiveRead();
    f.emit('content_block_delta', {scene_id: 'room', delta: {text: 'first'}});
    await vi.advanceTimersByTimeAsync(20);
    finishProbe(new Response(null, {status: 204}));
    await vi.advanceTimersByTimeAsync(20);
    const send = f.fetcher.mock.calls.find(([url]) => new URL(url).pathname === '/api/chat/stream');
    expect(send?.[1]?.signal?.aborted).toBe(false);
    f.emit('content_block_delta', {scene_id: 'room', delta: {text: ' and last'}});
    f.emit('message_stop', {scene_id: 'room'});
    f.closeStream();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being'))
      .toMatchObject([{text: 'first and last', streaming: false}]);
  } finally { f.runtime.dispose(); }
});

it.each(['live', 'replay'])('projects the same reasoning, tool and reply sequence from %s', async transport => {
  const f = await fixture();
  try {
    const events = [
      {event: 'reasoning', data: {text: 'check [rs'}},
      {event: 'thinking', data: {delta: {text: '1:Ab_-9='}}},
      {event: 'reasoning', data: {delta: '] and [rs1:other] file'}},
      {event: 'tool_use', data: {id: 'read-1', name: 'read'}},
      {event: 'tool_result', data: {tool_use_id: 'read-1', content: 'ok [rs1:tool]'}},
      {event: 'content_block_delta', data: {delta: {text: 'all [rs1:reply] '}}},
      {event: 'content_block_delta', data: {delta: {text: 'done'}}},
      {event: 'message_stop', data: {}},
    ].map(({event, data}, index) => ({seq: index + 1, event, data: {...data, scene_id: 'room'}}));
    if (transport === 'live') {
      await f.runtime.send('check');
      await vi.advanceTimersByTimeAsync(20);
      for (const {event, data} of events) f.emit(event, data);
    } else {
      f.setActive({stream_id: 'resume', scene_id: 'room', origin: 'human', finished: false, next_seq: events.length + 1, events});
      await vi.advanceTimersByTimeAsync(10000);
    }
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being'))
      .toMatchObject([{text: 'all [rs1:reply] done', streaming: false}]);
    expect(f.state.items.flatMap(i => i.kind === 'run' ? i.entries : [])).toMatchObject([
      {type: 'think', text: 'check [rs1:Ab_-9=] and [rs1:other] file', preview: 'check … and … file', done: true},
      {type: 'tool', name: 'read', resultDetail: 'ok [rs1:tool]', done: true},
    ]);
  } finally { f.runtime.dispose(); }
});

it('gives a live stream a fresh stall budget after reasoning resumes', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('long task');
    // First pause reaches the 75 s probe. Later progress keeps the same reader alive.
    await vi.advanceTimersByTimeAsync(80000);
    for (let i = 0; i < 16; i++) {
      f.emit('reasoning', {scene_id: 'room', text: 'working'});
      await vi.advanceTimersByTimeAsync(60000);
    }
    await vi.advanceTimersByTimeAsync(40000);
    const send = f.fetcher.mock.calls.find(([url]) => new URL(url).pathname === '/api/chat/stream');
    expect(send?.[1]?.signal?.aborted).toBe(false);
    f.emit('content_block_delta', {scene_id: 'room', delta: {text: 'finished'}});
    f.emit('message_stop', {scene_id: 'room'});
    f.closeStream();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([{text: 'finished'}]);
  } finally { f.runtime.dispose(); }
});

it('does not retire a stream when an active probe returns an incomplete response', async () => {
  const transport = { apiUrl: (path: string) => path, fetch: async () => Response.json({}) };
  expect(await probeStream(transport, 'live', 3)).toBe('unreachable');
  transport.fetch = async () => Response.json({stream_id: 'other', finished: false});
  expect(await probeStream(transport, 'live', 3)).toBe('superseded');
});

it('settles only the previous messages of the scene with a continuation', () => {
  expect(settledReplayEvents([
    {event: 'message_stop'},
    {event: 'meta', data: {scene_id: 'other'}},
    {event: 'message_stop'},
    {event: 'meta', data: {scene_id: 'room', continuation: true}},
    {event: 'message_stop'},
  ], 'room')).toEqual([true, false, false, false, false]);
});

it.each(['eof', 'message_stop', 'disconnect', 'replay'])(
  'completes a truncated reply in place when history races %s',
  async boundary => {
    for (const historyFirst of [false, true]) {
      const f = await fixture();
      const prefix = '在跑。\n\n**Dev 还没';
      const full = prefix + '切换，继续检查。**';
      const replies = () => f.state.items.filter(i => i.kind === 'message' && i.role === 'being');
      const sync = async () => {
        f.history.push(
          {seq: 1, role: 'user', scene_id: 'room', content: '你在跑么'},
          {seq: 2, role: 'assistant', scene_id: 'room', content: full, from: historyFirst ? undefined : 'final'},
        );
        await f.runtime.refreshHistory();
      };
      try {
        await f.runtime.send('你在跑么');
        await vi.advanceTimersByTimeAsync(20);
        f.emit('content_block_delta', {scene_id: 'room', delta: {text: prefix}});
        await vi.advanceTimersByTimeAsync(20);
        const bubble = replies()[0];
        expect(bubble).toMatchObject({text: prefix, streaming: true});
        if (historyFirst) {
          await sync();
          const visible = replyBubbles(f.state.items).filter(i => i.kind === 'message' && i.role === 'being');
          expect(visible).toEqual([bubble]);
        }
        if (boundary === 'replay') {
          f.setActive({stream_id: 'human-1', scene_id: 'room', origin: 'human', finished: false, next_seq: 2, events: []});
          f.failStream();
          await vi.advanceTimersByTimeAsync(100);
          f.setActive({stream_id: 'human-1', scene_id: 'room', origin: 'human', finished: true, next_seq: 2, events: []});
        } else {
          f.setActive(null);
          if (boundary === 'message_stop') f.emit('message_stop', {scene_id: 'room'});
          if (boundary === 'disconnect') f.failStream();
          else f.closeStream();
        }
        await vi.advanceTimersByTimeAsync(boundary === 'replay' ? 5000 : 100);
        if (!historyFirst) await sync();
        await f.runtime.refreshHistory();
        expect(replies()).toHaveLength(1);
        expect(replies()[0]).toBe(bubble);
        expect(bubble).toMatchObject({text: full, historySeq: 2, streaming: false, interim: false});
        expect(f.state.items.filter(i => i.kind === 'run')).toMatchObject([
          {progressMessageId: bubble.id, outcome: 'done'},
        ]);
        expect(f.posts).toHaveLength(1);
      } finally { f.runtime.dispose(); }
    }
  },
);

it.each(['room', 'other'])('checks the question before accepting identical text after disconnect in %s', async scene_id => {
  const f = await fixture();
  try {
    await f.runtime.send('检查');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id: 'room', delta: {text: '完成。'}});
    await vi.advanceTimersByTimeAsync(20);
    f.history.push(
      {seq: 1, role: 'user', scene_id: 'room', content: '检查'},
      {seq: 2, role: 'assistant', scene_id, content: '完成。'},
    );
    f.setActive(null);
    f.failStream();
    await vi.advanceTimersByTimeAsync(100);
    const replies = f.state.items.filter(i => i.kind === 'message' && i.role === 'being');
    if (scene_id === 'room') {
      expect(replies).toMatchObject([{historySeq: 2, interim: false}]);
      expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({outcome: 'done'});
    } else {
      expect(replies).toMatchObject([{sceneId: 'room', interim: true}, {sceneId: 'other', historySeq: 2}]);
      expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({status: 'waiting'});
    }
  } finally { f.runtime.dispose(); }
});

it.each([
  {name: 'another scene', scene_id: 'other'},
  {name: 'a saved partial', from: 'partial'},
  {name: 'a progress report', from: 'act_talk'},
  {name: 'a proactive message', proactive: true},
  {name: 'another question', seq: 3},
])('keeps a matching prefix separate from $name', async ({name: _name, ...identity}) => {
  const f = await fixture();
  try {
    await f.runtime.send('检查');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id: 'room', delta: {text: '检查完成'}});
    f.closeStream();
    await vi.advanceTimersByTimeAsync(20);
    f.history.push({seq: 1, role: 'user', scene_id: 'room', content: '检查'});
    if (identity.seq === 3)
      f.history.push({seq: 2, role: 'user', scene_id: 'room', content: '再检查一次'});
    f.history.push({seq: 2, role: 'assistant', scene_id: 'room', content: '检查完成，已更新。', ...identity});
    await f.runtime.refreshHistory();
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([
      {text: '检查完成'}, {text: '检查完成，已更新。'},
    ]);
  } finally { f.runtime.dispose(); }
});

it.each(['disconnected', 'restarted'])('retains unfinished text and reports no final reply when the server has %s and lost its stream', async reason => {
  const f = await fixture();
  try {
    await f.runtime.send('first question');
    await vi.advanceTimersByTimeAsync(20);
    f.emit('content_block_delta', {scene_id:'room',delta:{text:'unfinished'}});
    await vi.advanceTimersByTimeAsync(20);
    f.setActive(null);
    if (reason === 'restarted') {
      const original = f.fetcher.getMockImplementation()!;
      f.fetcher.mockImplementation((url, init) => new URL(url).pathname === '/health'
        ? Promise.resolve(new Response('OK changed')) : original(url, init));
      window.dispatchEvent(new Event('online'));
    } else f.failStream();
    await vi.advanceTimersByTimeAsync(100);
    expect(f.state.items.find(i => i.kind === 'message' && i.text === 'unfinished')).toMatchObject({streaming:false, interim:true});
    expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({status:'waiting', waitingForReply:true});
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({outcome:'error'});
    expect(f.state.sendWillQueue).toBe(false);
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

it('resumes at the last cursor after disconnecting while the server is quiet', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('question');
    await vi.advanceTimersByTimeAsync(20);
    const first = {scene_id:'room', delta:{text:'part one'}};
    f.emit('content_block_delta', first);
    await vi.advanceTimersByTimeAsync(20);
    const active = {stream_id:'human-1',scene_id:'room',origin:'human',finished:false,next_seq:2,
      events:[{seq:1,event:'content_block_delta',data:first}]};
    f.setActive(active);
    f.failStream();
    await vi.advanceTimersByTimeAsync(10100);
    f.setActive({...active,finished:true,next_seq:4,events:[
      {seq:2,event:'content_block_delta',data:{scene_id:'room',delta:{text:' and two'}}},
      {seq:3,event:'message_stop',data:{scene_id:'room'}},
    ]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([
      {text:'part one and two', streaming:false},
    ]);
    expect(f.state.items.filter(i => i.kind === 'run')).toMatchObject([{status:'done',replyConfirmed:true}]);
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

it('recovers the reply for an accepted attachment without resending the attachment', async () => {
  const f = await fixture();
  const attachmentDelivery = vi.fn(async () => {});
  try {
    const options = {preserveComposer:true, attachmentDelivery};
    await f.runtime.send('accepted attachment', [], options);
    await vi.advanceTimersByTimeAsync(20);
    f.setActive(null);
    f.failStream();
    await vi.advanceTimersByTimeAsync(100);
    expect(f.state.thinking).toBe(false);
    expect(attachmentDelivery.mock.calls).toEqual([['sending'],['accepted']]);
    f.history.push({seq:1,role:'being',from:'final',scene_id:'room',content:'late answer'});
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.state.items.filter(i => i.kind === 'run')).toMatchObject([{status:'done',replyConfirmed:true}]);
    expect(f.posts).toHaveLength(1);
    expect(f.state.sendWillQueue).toBe(false);
  } finally { f.runtime.dispose(); }
});

it('keeps older durable answers out of the current question even within the same second', async () => {
  const f = await fixture();
  try {
    f.setPost(() => new Response(''));
    await f.runtime.send('new question');
    await vi.advanceTimersByTimeAsync(20);
    const at = new Date().toISOString();
    f.history.push({seq:1, role:'being', from:'final', scene_id:'room',content:'delayed old answer',at},
      {seq:2,role:'user',scene_id:'room',content:'new question',at});
    await f.runtime.refreshHistory();
    expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({status:'waiting'});
    f.history.push({seq:3,role:'being',from:'final',scene_id:'room',content:'correct answer',at});
    await f.runtime.refreshHistory();
    const answer = f.state.items.find(i => i.kind === 'message' && i.historySeq === 3)!;
    expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({status:'done',progressMessageId:answer.id});
  } finally { f.runtime.dispose(); }
});

async function sharedReader(options: { late?: boolean; early?: boolean } = {}) {
  const f = await fixture();
  const advance = (ms = 20) => vi.advanceTimersByTimeAsync(ms);
  const messages = () => f.state.items.filter(item => item.kind === 'message');
  const answers = () => messages().filter(item => item.role === 'being');
  const runs = () => f.state.items.filter(item => item.kind === 'run');
  const posts = () => f.posts.map(item => item.message);
  const delta = (text: string) => f.emit('content_block_delta', {scene_id:'room', delta:{text}});
  const stop = () => f.emit('message_stop', {scene_id:'room', session_id:'session-A'});
  const next = () => f.emit('meta', {scene_id:'room', continuation:true});
  await f.runtime.send('周一安排');
  await advance();
  if (!options.early) delta('周一开会');
  await advance();
  await f.runtime.send('周二安排');
  const second = messages().find(item => item.queued)!;
  let accept!: () => void;
  f.setPost(() => new Promise<Response>(resolve => {
    accept = () => resolve(new Response(null, {status:202}));
  }));
  await second.interruptQueued!();
  await advance();
  if (!options.late) accept();
  await advance();
  await f.runtime.send('周三安排');
  const third = messages().find(item => item.queued)!;
  f.setPost(() => new Response('event: content_block_delta\ndata: {"delta":{"text":"周三休息"}}\n\nevent: message_stop\ndata: {}\n\n'));
  const close = () => { f.setActive(null); f.closeStream(); };
  return {...f, advance, messages, answers, runs, posts, delta, stop, next, accept, close, second, third};
}

it.each(['both admitted', 'late third receipt'])('keeps successive interrupts on their own questions (%s)', async order => {
  const f = await sharedReader();
  try {
    const late = order === 'late third receipt';
    if (late) {
      f.next();
      f.delta('周二出差');
      await f.advance();
    }
    let admit!: () => void;
    f.setPost(() => new Promise<Response>(resolve => {
      admit = () => resolve(new Response(null, {status:202}));
    }));
    await f.third.interruptQueued!();
    await f.advance();
    if (!late) {
      admit();
      await f.advance();
      f.next();
      f.delta('周二出差');
    }
    f.stop();
    f.next();
    f.delta('周三休息');
    f.stop();
    f.close();
    await f.advance();
    if (late) admit();
    await f.advance(4200);
    expect(f.answers()).toMatchObject([
      {text:'周一开会'}, {text:'周二出差', requestMessageId:f.second.id},
      {text:'周三休息', requestMessageId:f.third.id},
    ]);
    expect(f.runs().at(-1)).toMatchObject({replyConfirmed:true, progressMessageId:f.answers()[2].id});
    expect(f.state.sendWillQueue).toBe(false);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
  } finally { f.runtime.dispose(); }
});

it('advances past a tool-only handoff and dispatches the next queued question once', async () => {
  const f = await sharedReader();
  try {
    f.setPost(() => new Response(null, {status:202}));
    await f.third.interruptQueued!();
    await f.advance();
    await f.runtime.send('周四安排');
    f.setPost(() => new Response('event: content_block_delta\ndata: {"delta":{"text":"周四开会"}}\n\nevent: message_stop\ndata: {}\n\n'));
    f.stop();
    f.next();
    f.emit('tool_use', {scene_id:'room', name:'lookup', call_id:'test'});
    f.emit('tool_result', {scene_id:'room', name:'lookup', call_id:'test', result:'done'});
    f.stop();
    f.next();
    f.delta('周三休息');
    f.stop();
    f.close();
    await f.advance(4200);
    expect(f.answers()[1]).toMatchObject({text:'周三休息', requestMessageId:f.third.id});
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排','周四安排']);
  } finally { f.runtime.dispose(); }
});

it.each([false,true])('holds a fourth question on missing handoffs (second already writing: %s)', async writing => {
  const f = await sharedReader();
  try {
    if (writing) {
      f.next();
      f.delta('周二出差');
      await f.advance();
    }
    f.setPost(() => new Response(null, {status:202}));
    await f.third.interruptQueued!();
    await f.advance();
    await f.runtime.send('周四安排');
    f.delta('未标记');
    f.stop();
    f.close();
    await f.advance(4200);
    expect(f.answers().at(-1)?.text).toBe('未标记');
    expect(f.answers().at(-1)?.requestMessageId).toBeUndefined();
    const fourth = f.messages().find(item => item.queued)!;
    expect(fourth.resumeQueued).toBeTypeOf('function');
    await fourth.resumeQueued!();
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排','周四安排']);
  } finally { f.runtime.dispose(); }
});

it.each(['error', 'rejection'])('retires an old interrupt after the newer 202 and a late %s', async outcome => {
  const f = await fixture();
  const tick = (ms=20) => vi.advanceTimersByTimeAsync(ms);
  try {
    await f.runtime.send('A');
    await tick();
    f.emit('content_block_delta', {delta:{text:'A1'}});
    await tick();
    let reply!: (status:number) => void;
    f.setPost(() => new Promise(resolve => { reply = status => resolve(new Response(null,{status})); }));
    await f.runtime.send('B', [], {mode:'interrupt'});
    await tick();
    f.setPost(() => new Response(null, {status:202}));
    await f.runtime.send('C', [], {mode:'interrupt'});
    await tick();
    await f.runtime.send('D');
    f.setPost(() => new Response('event: content_block_delta\ndata: {"delta":{"text":"D1"}}\n\nevent: message_stop\ndata: {}\n\n'));
    if (outcome === 'error') f.emit('error',{message:'end'});
    else {
      f.emit('message_stop', {});
      f.emit('meta', {continuation:true});
      f.emit('content_block_delta', {delta:{text:'未确认'}});
      f.emit('message_stop', {});
    }
    f.setActive(null);
    f.closeStream();
    await tick(4200);
    reply(outcome === 'error' ? 202 : 400);
    await tick(4200);
    if (outcome === 'rejection') {
      const messages = f.state.items.filter(item => item.kind === 'message');
      const unknown = messages.find(item => item.text === '未确认')!;
      expect(unknown.requestMessageId).toBeUndefined();
      await messages.find(item => item.text === 'D')!.resumeQueued!();
      await tick(4200);
    }
    expect(f.posts.map(post => post.message)).toEqual(['A','B','C','D']);
  } finally { f.runtime.dispose(); }
});

it.each(['no-meta','interleaved-stop','first delta after admission','late no-meta','late interleaved-stop','late first delta','duplicate interleaved-stop'])(
  'preserves ambiguous shared text and holds the next send (%s)', async order => {
    const early = order.includes('first');
    const late = order.startsWith('late');
    const f = await sharedReader({early, late});
    try {
      const split = order.endsWith('interleaved-stop');
      if (split) {
        if (order.startsWith('duplicate')) f.stop();
        f.next();
        f.delta('周二');
        f.stop();
        await f.advance();
        expect.soft(f.runs().some(run => run.replyConfirmed)).toBe(false);
        f.delta('出差');
      } else f.delta('周二出差');
      await f.advance();
      if (!early) expect.soft(f.answers()[0].text).toBe('周一开会');
      f.stop();
      f.close();
      await f.advance(4200);
      if (late) f.accept();
      await f.advance(320000);
      expect.soft(f.posts()).toEqual(['周一安排','周二安排']);
      expect.soft(f.third.queued).toBe(true);
      expect.soft(f.answers().map(item => item.text)).toEqual(
        early ? ['周二出差'] : split ? ['周一开会','周二','出差'] : ['周一开会','周二出差'],
      );
      expect.soft(f.answers().at(-1)?.requestMessageId).toBeUndefined();
      expect.soft(f.runs().some(run => run.replyConfirmed || run.status === 'timeout')).toBe(false);
      expect.soft(f.runs().at(-1)?.label).toContain('无法确认');
      // Only an explicit action can dispatch the unsent question.
      await f.third.resumeQueued?.();
      await f.advance(4200);
      expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
      expect(f.answers().at(-1)?.requestMessageId).toBe(f.third.id);
    } finally { f.runtime.dispose(); }
  },
);

it.each([false, true])('waits for splice admission past EOF without crediting two runs (first token late: %s)', async early => {
  const f = await sharedReader({early, late:true});
  try {
    f.next();
    f.delta('周二出差');
    f.stop();
    f.close();
    await f.advance(4200);
    expect.soft(f.posts()).toEqual(['周一安排','周二安排']);
    const secondAnswer = f.answers().find(item => item.requestMessageId === f.second.id)!;
    expect.soft(f.runs().some(run => run.replyConfirmed && run.progressMessageId === secondAnswer.id)).toBe(false);
    f.accept();
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
    for (const user of [f.second, f.third]) {
      const answer = f.answers().find(item => item.requestMessageId === user.id)!;
      expect(f.runs().filter(run => run.progressMessageId === answer.id && run.replyConfirmed)).toHaveLength(1);
    }
  } finally { f.runtime.dispose(); }
});

it.each(['另一个窗口', '周二安排'])('does not credit a concurrent history segment to a splice (%s)', async content => {
  const f = await sharedReader();
  try {
    f.history.push(
      {seq:1, scene_id:'room', role:'user', content},
      {seq:2, scene_id:'room', role:'assistant', content:'周二出差', from:'final'},
    );
    await f.runtime.refreshHistory();
    await f.advance();
    expect.soft(f.runs().some(run => run.replyConfirmed)).toBe(false);
    f.next();
    f.delta('真正接续的答复');
    f.stop();
    f.close();
    await f.advance(4100);
    expect(f.answers().find(item => item.text === '真正接续的答复')?.requestMessageId).toBe(f.second.id);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
  } finally { f.runtime.dispose(); }
});

it.each([false,true])('honours a final row boundary without assigning the next delta by history seq (matching stream: %s)', async matching => {
  const f = await sharedReader();
  try {
    f.emit('meta',{scene_id:'room',persisted:{kind:'self',stream_id: matching ? 'human-1' : 'other',seq:72,from:'final'}});
    f.delta('周二出差');
    f.stop();
    f.close();
    await f.advance(4200);
    expect(f.answers().map(item => item.text)).toEqual(['周一开会','周二出差']);
    expect(f.answers()[0].historySeq).toBe(matching ? 72 : undefined);
    expect(f.answers()[1].historySeq).toBeUndefined();
    expect(f.answers()[1].requestMessageId).toBeUndefined();
    expect(f.posts()).toEqual(['周一安排','周二安排']);
  } finally { f.runtime.dispose(); }
});

it.each([true,false])('applies a shared replay once across a disconnect and scene switch (overlap: %s)', async overlap => {
  const f = await sharedReader();
  try {
    f.next();
    f.delta('周二');
    await f.advance();
    await f.runtime.selectScene({sceneId:'other', strict:true});
    const events = [
      {seq:3,event:'content_block_delta',data:{scene_id:'room',delta:{text:'周二'}}},
      {seq:4,event:'content_block_delta',data:{scene_id:'room',delta:{text:'出差'}}},
      {seq:5,event:'message_stop',data:{scene_id:'room'}},
      {seq:6,event:'message_stop',data:{scene_id:'room'}},
    ];
    f.setActive({stream_id:'human-1',scene_id:'room',finished:true,next_seq:7,events:events.slice(overlap ? 0 : 1)});
    f.failStream();
    await f.advance(4200);
    expect(f.fetcher.mock.calls.some(([url]) => new URL(url).searchParams.get('after') === '3')).toBe(true);
    expect(f.state.currentScene.sceneId).toBe('other');
    expect(f.answers()).toMatchObject([
      {sceneId:'room',text:'周一开会'},
      {sceneId:'room',text:'周二出差',requestMessageId:f.second.id},
      {sceneId:'room',text:'周三休息',requestMessageId:f.third.id},
    ]);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
  } finally { f.runtime.dispose(); }
});

it.each([false,true])('holds the unsent question through history and idle polling (explicit empty continuation: %s)', async continued => {
  const f = await sharedReader();
  try {
    if (continued) f.next();
    else f.delta('周二出差');
    f.stop();
    f.close();
    await f.advance(2200);
    f.history.push(
      {seq:1,scene_id:'room',role:'user',content:'周一安排'},
      {seq:2,scene_id:'room',role:'assistant',content:'周一开会'},
      {seq:3,scene_id:'room',role:'user',content:'周二安排'},
      {seq:4,scene_id:'room',role:'assistant',content:'周二出差'},
    );
    await f.runtime.refreshHistory();
    await f.advance(320000);
    expect(f.posts()).toEqual(['周一安排','周二安排']);
    expect(f.answers().map(item => item.text)).toEqual(['周一开会','周二出差']);
    expect(f.answers()[1].requestMessageId).toBeUndefined();
    expect(f.runs().at(-1)?.replyConfirmed).toBe(false);
    expect(f.third.resumeQueued).toBeTypeOf('function');
    const resume = f.third.resumeQueued!;
    await Promise.all([resume(), resume()]);
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
  } finally { f.runtime.dispose(); }
});

it('ignores a closed historical exchange in a passive window receiving a continuation', async () => {
  const f = await fixture();
  try {
    f.history.push(
      {seq:1,scene_id:'room',role:'user',content:'周二安排'},
      {seq:2,scene_id:'room',role:'assistant',content:'旧回答'},
    );
    await f.runtime.refreshHistory();
    f.setActive({stream_id:'shared', origin:'human', scene_id:'room', finished:false, next_seq:5, events:[
      {seq:1,event:'content_block_delta',data:{delta:{text:'周一开会'}}},
      {seq:2,event:'meta',data:{continuation:true}},
      {seq:3,event:'content_block_delta',data:{delta:{text:'周二出差'}}},
      {seq:4,event:'message_stop',data:{}},
    ]});
    await vi.advanceTimersByTimeAsync(10020);
    const replies = f.state.items.filter(i => i.kind === 'message' && i.role === 'being');
    expect(replies).toMatchObject([{text:'旧回答'}, {text:'周一开会'}, {text:'周二出差'}]);
    expect(replies.at(-1)).not.toHaveProperty('requestMessageId', expect.any(String));
    expect(f.state.items.some(i => i.kind === 'separator' && i.continuationTurn)).toBe(false);
    expect(f.posts).toHaveLength(0);
  } finally { f.runtime.dispose(); }
});

it.each([false, true])('keeps the replayed stop between two deltas provisional (persisted final: %s)', async persisted => {
  const f = await sharedReader();
  try {
    f.next();
    f.delta('周二');
    if (persisted) f.emit('meta',{scene_id:'room', persisted:{kind:'self',seq:72,from:'final',stream_id:'human-1'}});
    await f.advance();
    const after = persisted ? 4 : 3;
    f.setActive({stream_id:'human-1', scene_id:'room', finished:true, next_seq:after+4, events:[
      {seq:after+1,event:'message_stop',data:{scene_id:'room'}},
      {seq:after+2,event:'content_block_delta',data:{scene_id:'room',delta:{text:'出差'}}},
      {seq:after+3,event:'message_stop',data:{scene_id:'room'}},
    ]});
    f.failStream();
    await f.advance(4200);
    expect(f.answers()[1]).toMatchObject({text:'周二', requestMessageId:f.second.id});
    expect(f.answers()[1].historySeq).toBe(persisted ? 72 : undefined);
    expect(f.answers()[2].requestMessageId).toBeUndefined();
    expect(f.posts()).toEqual(persisted ? ['周一安排','周二安排','周三安排'] : ['周一安排','周二安排']);
    expect(f.runs()[0].replyConfirmed).toBe(persisted);
  } finally { f.runtime.dispose(); }
});

it('keeps a paused question on disk and allows cancellation after restart', async () => {
  const disk = new Map<string, SavedSceneSend>();
  vi.spyOn(SceneQueueStore.prototype,'read').mockImplementation(async () => structuredClone([...disk.values()]));
  vi.spyOn(SceneQueueStore.prototype,'write').mockImplementation(async row => {
    if (typeof row === 'string') disk.delete(row);
    else disk.set(row.id,structuredClone(row));
  });
  const f = await sharedReader();
  try {
    f.delta('未标记');
    f.stop();
    f.close();
    await f.advance();
    expect([...disk.values()]).toMatchObject([{text:'周三安排',phase:'queued',pausedForReply:true}]);
  } finally { f.runtime.dispose(); }
  const state = new ChatState();
  const runtime = createChatRuntime(state);
  try {
    await runtime.start();
    await f.advance(320000);
    const third = state.items.find(i => i.kind === 'message' && i.queued);
    if (third?.kind !== 'message') throw Error('Expected a held queue entry');
    expect(third.resumeQueued).toBeTypeOf('function');
    await third.cancelQueued!();
    await f.advance();
    expect(disk.size).toBe(0);
    expect(f.posts()).toEqual(['周一安排','周二安排']);
  } finally { runtime.dispose(); }
});

it('restores the old writer if an interrupt is rejected during its tail', async () => {
  const f = await fixture();
  try {
    await f.runtime.send('周一安排');
    await vi.advanceTimersByTimeAsync(20);
    const delta = (text:string) => f.emit('content_block_delta',{delta:{text}});
    delta('周一');
    await vi.advanceTimersByTimeAsync(20);
    let reject!: () => void;
    f.setPost(() => new Promise(resolve => { reject = () => resolve(new Response(null,{status:400})); }));
    await f.runtime.send('拒绝',[],{mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    delta('开');
    await vi.advanceTimersByTimeAsync(20);
    reject();
    await vi.advanceTimersByTimeAsync(20);
    delta('会');
    f.emit('message_stop',{});
    f.closeStream();
    await vi.advanceTimersByTimeAsync(4200);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([{text:'周一开会'}]);
    expect(f.posts).toHaveLength(2);
  } finally { f.runtime.dispose(); }
});

it('holds the unsent question after a shared reply deadline without content', async () => {
  const f = await sharedReader();
  try {
    f.next();
    f.stop();
    f.close();
    await f.advance(320000);
    expect(f.posts()).toEqual(['周一安排','周二安排']);
    expect(f.runs().at(-1)?.replyConfirmed).toBe(false);
    expect(f.third.resumeQueued).toBeTypeOf('function');
    await f.third.resumeQueued!();
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
  } finally { f.runtime.dispose(); }
});

it.each([false,true])('checks the reader ID before treating a persisted final as an interleaved stop boundary (identified: %s)', async identified => {
  const f = await fixture();
  try {
    let reader!: ReadableStreamDefaultController<Uint8Array>;
    f.setPost(() => new Response(new ReadableStream({start(c) { reader = c; }})));
    const event = (type:string, data:object) =>
      reader.enqueue(new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({scene_id:'room',...data})}\n\n`));
    await f.runtime.send('周一安排');
    await vi.advanceTimersByTimeAsync(20);
    if (identified) event('meta',{stream_id:'shared'});
    event('content_block_delta',{delta:{text:'周一开会'}});
    await vi.advanceTimersByTimeAsync(20);
    f.setPost(() => new Response(null, {status:202}));
    await f.runtime.send('周二安排', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    event('meta',{continuation:true});
    event('content_block_delta',{delta:{text:'周二'}});
    event('meta',{persisted:{kind:'self',stream_id:'shared',from:'final',seq:72}});
    event('message_stop',{});
    event('content_block_delta',{delta:{text:'出差'}});
    event('message_stop',{});
    reader.close();
    await vi.advanceTimersByTimeAsync(4200);
    const runs = f.state.items.filter(i => i.kind === 'run');
    expect(runs.some(r => r.replyConfirmed)).toBe(identified);
    expect(f.posts).toHaveLength(2);
  } finally { f.runtime.dispose(); }
});

it.each([false,true])('keeps the same handoff requirement on replay after a scene switch (continuation: %s)', async continued => {
  const f = await sharedReader();
  try {
    await f.runtime.selectScene({sceneId:'other',strict:true});
    const events = [
      ...(continued ? [{event:'meta',data:{continuation:true}}] : []),
      {event:'content_block_delta',data:{delta:{text:'周二出差'}}},
      {event:'message_stop',data:{session_id:'session-A'}},
    ].map(({event,data},i) => ({seq:i+2,event,data:{scene_id:'room',...data}}));
    f.setActive({stream_id:'human-1',scene_id:'room',finished:true,next_seq:events.length+2,events});
    f.failStream();
    await f.advance(4200);
    expect(f.state.currentScene.sceneId).toBe('other');
    expect(f.answers()[0]).toMatchObject({sceneId:'room',text:'周一开会'});
    expect(f.answers()[1]).toMatchObject({sceneId:'room',text:'周二出差'});
    expect(f.answers()[1].requestMessageId).toBe(continued ? f.second.id : undefined);
    expect(f.posts()).toEqual(continued ? ['周一安排','周二安排','周三安排'] : ['周一安排','周二安排']);
    if (!continued) expect(f.third.resumeQueued).toBeTypeOf('function');
  } finally { f.runtime.dispose(); }
});

it.each([
  {late:false, queued:false}, {late:true, queued:false},
  {late:false, queued:true}, {late:true, queued:true},
])('routes the handoff to B after C returns 400 (late B receipt: $late, D queued before EOF: $queued)', async ({late, queued}) => {
  const f = await fixture();
  const advance = (ms = 20) => vi.advanceTimersByTimeAsync(ms);
  const messages = () => f.state.items.filter(item => item.kind === 'message');
  const snapshot = () => ({
    markers: f.state.items.filter(item => item.kind === 'separator').map(item => item.continuationTurn),
    answers: messages().filter(item => item.role === 'being').map(item => [item.text, item.requestMessageId]),
    notices: messages().filter(item => item.role === 'system').map(item => item.statusMessageId),
    waiting: f.state.items.some(item => item.kind === 'run' && item.waitingForReply),
    willQueue: f.state.sendWillQueue,
    queued: messages().filter(item => item.queued).map(item => item.text),
    posts: f.posts.map(item => item.message),
  });
  const delta = (text:string) => f.emit('content_block_delta', {delta:{text}});
  const stop = () => f.emit('message_stop', {});
  try {
    await f.runtime.send('A');
    await advance();
    delta('A1');
    await advance();
    let acceptB!: () => void;
    f.setPost(() => new Promise(resolve => {
      acceptB = () => resolve(new Response(null, {status:202}));
    }));
    await f.runtime.send('B', [], {mode:'interrupt'});
    await advance();
    if (!late) acceptB();
    await advance();
    f.setPost(() => new Response(null, {status:400}));
    await f.runtime.send('C', [], {mode:'interrupt'});
    await advance();
    const [a,b,c] = messages().filter(item => item.role === 'user');
    expect.soft(snapshot().notices).toEqual([c.id]);
    stop();
    f.emit('meta', {continuation:true});
    delta('B1');
    await advance();
    const during = snapshot();
    expect.soft(during.markers).toEqual([b.id]);
    expect.soft(f.state.items[f.state.items.indexOf(b)-1]).toMatchObject({kind:'separator', continuationTurn:b.id});
    expect.soft(during.answers).toEqual([['A1',a.id],['B1',b.id]]);
    if (late) acceptB();
    await advance();
    f.setPost(() => new Response('event: content_block_delta\ndata: {"delta":{"text":"D1"}}\n\nevent: message_stop\ndata: {}\n\n'));
    if (queued) await f.runtime.send('D');
    stop();
    await advance();
    const beforeEof = snapshot();
    expect.soft(beforeEof.posts).toEqual(['A','B','C']);
    expect.soft(beforeEof.queued).toEqual(queued ? ['D'] : []);
    f.setActive(null);
    f.closeStream();
    await advance(20);
    const afterEof = snapshot();
    expect.soft(afterEof.waiting).toBe(false);
    const b1 = messages().find(item => item.text === 'B1')!;
    expect.soft(f.state.items.filter(item => item.kind === 'run' && item.replyConfirmed && item.progressMessageId === b1.id)).toHaveLength(1);
    if (!queued) {
      expect.soft(afterEof.willQueue).toBe(false);
      await f.runtime.send('D');
    }
    await advance(20);
    if (!queued) expect.soft(snapshot().posts).toEqual(['A','B','C','D']);
    await advance(4180);
    const d = messages().find(item => item.role === 'user' && item.text === 'D')!;
    expect(snapshot()).toEqual({
      markers:[b.id], answers:[['A1',a.id],['B1',b.id],['D1',d.id]], notices:[c.id],
      waiting:false, willQueue:false, queued:[], posts:['A','B','C','D'],
    });
  } finally { f.runtime.dispose(); }
});

it.each([false,true])('pauses the next queued question even when the admitted splice cleanup is pending (late: %s)', async late => {
  const disk = new Map<string, SavedSceneSend>();
  let release!: () => void;
  const cleared = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(SceneQueueStore.prototype,'read').mockImplementation(async () => structuredClone([...disk.values()]));
  vi.spyOn(SceneQueueStore.prototype,'write').mockImplementation(async row => {
    if (typeof row === 'string') {
      await cleared;
      disk.delete(row);
    } else disk.set(row.id,structuredClone(row));
  });
  const f = await sharedReader({ late });
  try {
    f.delta('周二出差');
    f.stop();
    f.close();
    await f.advance(4200);
    if (late) f.accept();
    await f.advance();
    release();
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排']);
    expect([...disk.values()]).toMatchObject([{text:'周三安排',phase:'queued',pausedForReply:true}]);
    await f.third.resumeQueued!();
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
  } finally { release(); f.runtime.dispose(); }
});

it('rechecks the pause after the user promotes a queued message while its checkpoint is pending', async () => {
  const f = await sharedReader();
  let release!: () => void;
  const writing = new Promise<void>(resolve => { release = resolve; });
  const write = SceneQueueStore.prototype.write;
  vi.spyOn(SceneQueueStore.prototype, 'write').mockImplementation(async function(this: SceneQueueStore, row) {
    if (typeof row !== 'string' && row.text === '周三安排' && row.phase === 'sending') await writing;
    return write.call(this, row);
  });
  try {
    const promotion = f.third.interruptQueued!();
    await f.advance();
    f.delta('没有分界');
    f.stop();
    f.close();
    await f.advance();
    release();
    await promotion;
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排']);
    expect(f.third.queuePhase).toBe('queued');
    await f.third.resumeQueued!();
    await f.advance(4200);
    expect(f.posts()).toEqual(['周一安排','周二安排','周三安排']);
  } finally { release(); f.runtime.dispose(); }
});
