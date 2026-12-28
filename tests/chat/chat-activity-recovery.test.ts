import { SceneQueueStore } from '../../desktop/renderer/chat/runtime/queue';
import { probeStream, settledReplayEvents, STALL_GIVEUP_MS, STALL_MS } from '../../desktop/renderer/chat/runtime/recovery';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {ChatState} from '../../desktop/renderer/chat/models/chat';
import {replyBubbles} from '../../desktop/renderer/chat/models/reply-bubbles';
import {createChatRuntime} from '../support/scene-runtime';
import {sceneItems} from '../../desktop/renderer/chat/models/scenes';
import {ChatSceneStatuses} from '../../desktop/renderer/shared/models/chat-scene-statuses';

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

async function fixture(apiPrefix = "", options: any = {}, initialMeta = true) {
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
        if (initialMeta) controller.enqueue(new TextEncoder().encode(`event: meta\ndata: ${JSON.stringify({stream_id:active.stream_id,scene_id:active.scene_id})}\n\n`));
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

it.each(['POST', 'reader before meta'])('does not replay a new %s after a completed stream', async failure => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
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
    await f.runtime.send('second never delivered');
    await vi.advanceTimersByTimeAsync(10000);
    const attempts = failure === 'POST' ? 5 : 2;
    expect(f.posts).toHaveLength(attempts);
    const notice = f.state.items.find(i=>i.kind==='message' && i.role==='system' && i.retry);
    if (failure !== 'POST') {
      expect(notice).toBeUndefined();
      return;
    }
    expect(notice).toMatchObject({retry:expect.any(Function),retryLabel:'重试'});
    expect(f.state.items.filter(i=>i.kind==='run').at(-1)).toMatchObject({outcome:'error'});
    // The failed reader is released. Its local copy holds this scene until review,
    // while the explicit retry still belongs to the original request.
    expect(f.state.sendWillQueue).toBe(true);
    expect(f.state.items.filter(i=>i.kind==='message' && i.queued)).toMatchObject([
      {sceneId:'room',text:'second never delivered',queuePhase:'sending'}
    ]);
    vi.stubGlobal('FileReader', class {
      result = 'data:text/plain;base64,cHJpdmF0ZQ==';
      onload = () => {};
      readAsDataURL() { this.onload(); }
    });
    f.state.draft = 'unrelated draft';
    f.runtime.handleFiles([new File(['private'], 'private.txt', { type: 'text/plain' })]);
    f.setPost(()=>Response.json({queued:true},{status:202}));
    if (notice?.kind === 'message') {
      await notice.retry!();
      expect(f.posts).toHaveLength(attempts);
      await notice.retry!();
    }
    await vi.advanceTimersByTimeAsync(20);
    expect(f.posts).toHaveLength(attempts + 1);
    expect(f.posts.at(-1)).toEqual(f.posts.at(-2));
    expect(f.state.draft).toBe('unrelated draft');
    expect(f.state.files.map(file => file.name)).toEqual(['private.txt']);
    expect(f.state.items.filter(i=>i.kind==='message' && !i.queued && i.text==='second never delivered')).toHaveLength(1);
    expect(f.state.items.filter(i=>i.kind==='message' && i.queued && i.text==='second never delivered')).toHaveLength(1);
    expect(f.state.items.filter(i=>i.kind==='run').at(-1)).toMatchObject({status:'queued'});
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

it('recovers a timed-out POST only after history confirms the question and its answer', async () => {
  const f = await fixture();
  try {
    f.setPost(() => new Response('', {status:408}));
    await f.runtime.send('lost receipt');
    await vi.advanceTimersByTimeAsync(20);
    const run = f.state.items.find(item => item.kind === 'run');
    const hasNotice = () => f.state.items.some(item =>
      item.kind === 'message' && item.text.includes('发送请求超时'));
    expect(f.state.streaming).toBe(false);
    expect(run).toMatchObject({outcome:'error'});
    expect(hasNotice()).toBe(true);
    f.history.push({seq:1,role:'being',scene_id:'room',content:'previous reply'});
    await vi.advanceTimersByTimeAsync(10020);
    expect(hasNotice()).toBe(true);
    f.history.push({seq:2,role:'user',scene_id:'room',content:'lost receipt'},
      {seq:3,role:'being',from:'final',scene_id:'room',content:'late answer'});
    await vi.advanceTimersByTimeAsync(10020);
    expect(run).toMatchObject({outcome:'done',replyConfirmed:true});
    expect(hasNotice()).toBe(false);
    expect(f.posts).toHaveLength(1);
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

async function desktopAttempt(initialMeta = true) {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
  const writes = vi.spyOn(SceneQueueStore.prototype, 'write');
  const f = await fixture('', {}, initialMeta);
  await f.runtime.send('核对本次提交');
  await vi.advanceTimersByTimeAsync(20);
  const store = writes.mock.contexts[0];
  if (!(store instanceof SceneQueueStore)) throw new Error('Expected a desktop queue');
  const attempt = writes.mock.calls[0][0];
  if (typeof attempt === 'string') throw new Error('Expected a saved attempt');
  const review = () => f.state.items.filter(i=>i.kind==='message' && i.queued);
  const prompts = () => f.state.items.filter(i=>i.kind==='message' && i.text.includes('发送结果待确认'));
  return {...f, writes, store, attempt, review, prompts};
}

it.each(['interrupted', 'superseded', 'no-reply'])(
  'settles the echoed desktop send without replay when history reports %s',
  async (reason) => {
    const f = await desktopAttempt(false);
    try {
      const scene_id = 'room';
      f.history.push({seq:1, role:'user', content:f.attempt.text, scene_id, at:new Date().toISOString()});
      f.setActive(null);
      f.closeStream();
      await vi.advanceTimersByTimeAsync(50);
      expect(f.review()).toHaveLength(1);
      if (reason !== 'no-reply')
        f.history.push({seq:2, role:'system', type:'marker', content:'[breath ' + reason + ']', scene_id});
      await vi.advanceTimersByTimeAsync(2200);
      expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({
        status: reason === 'no-reply' ? 'error' : 'stopped', waitingForReply:false,
      });
      expect(f.review()).toHaveLength(0);
      expect(f.prompts()).toHaveLength(0);
      expect(f.writes.mock.calls.filter(([id]) => id === f.attempt.id)).toHaveLength(1);
      expect(f.posts).toHaveLength(1);
    } finally { f.runtime.dispose(); }
  },
);

it.each(['stalled', 'offline'])(
  'recovers the original receipt after a reader timeout (%s)',
  async (mode) => {
    const f = await desktopAttempt();
    try {
      if (mode === 'offline')
        f.setActiveRead(async () => {
          throw new TypeError('offline');
        });
      await vi.advanceTimersByTimeAsync(STALL_MS.awaiting_first + 2 * STALL_GIVEUP_MS);
      const check = f.state.items.find((i) => i.kind === 'message' && i.notice === 'timeout');
      expect(check).toBeDefined();
      await checkDesktopReceipt(f, false);
      f.setActiveRead(undefined);
      f.setActive(null);
      for (const stream_id of ['other', 'human-1']) {
        f.history.push({
          seq: f.history.length + 1,
          scene_id: 'room',
          stream_id,
          role: 'being',
          from: 'final',
          content: '恢复的回复',
          at: new Date().toISOString(),
        });
        if (mode === 'offline' && stream_id === 'human-1' && check?.kind === 'message')
          await check.retry?.();
        else await f.runtime.refreshHistory();
        await vi.advanceTimersByTimeAsync(100);
        await checkDesktopReceipt(f, stream_id === 'human-1');
      }
      expect(f.state.items.some((i) => i.kind === 'message' && i.notice === 'timeout')).toBe(false);
      await checkFollowUp(f);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each([
  'early',
  'early-final',
  'after-original',
  'error',
  'same-second',
  'two',
  'reverse',
  'reverse-finished',
  'reverse-progress',
  'reverse-rejected',
  'first-error',
  'late-unbound',
  'late-first-id-at-yield',
  'reverse-delayed-both',
  'late-history',
  'rejected',
])('tracks interrupt segments through %s', async (order) => {
  vi.setSystemTime(Math.floor(Date.now() / 1000) * 1000);
  const f = await desktopAttempt(!['late-unbound', 'late-first-id-at-yield'].includes(order));
  try {
    const scene_id = 'room',
      stream_id = 'human-1';
    const tick = () => vi.advanceTimersByTimeAsync(50);
    const runs = () => f.state.items.filter((i) => i.kind === 'run');
    const reply = async (text: string) => {
      f.emit('content_block_delta', { scene_id, delta: { text } });
      f.emit('message_stop', { scene_id, stream_id });
      await tick();
    };
    const yieldToNext = async () => {
      f.emit('meta', { scene_id, continuation: true });
      await tick();
    };
    f.emit('reasoning', { scene_id, text: 'working' });
    await tick();
    const at = new Date().toISOString();
    await tick();
    let late: (() => void) | undefined;
    const interrupt = async (text: string) => {
      let admit!: (response: Response) => void;
      const admission = new Promise<Response>((resolve) => {
        admit = resolve;
      });
      f.setPost(() => admission);
      await f.runtime.send(text);
      await tick();
      const q = f.state.items.find(
        (i) => i.kind === 'message' && i.text === text && i.canInterruptQueued,
      );
      if (q?.kind !== 'message') throw Error('missing interrupt ' + text);
      await q.interruptQueued!();
      await tick();
      if (order === 'after-original') await reply('A');
      if (order === 'early' || order === 'after-original') await yieldToNext();
      if (order === 'early-final') {
        await yieldToNext();
        await reply('B');
      }
      if (order.startsWith('reverse') && text === 'second') {
        late = () =>
          admit(new Response(null, { status: order === 'reverse-rejected' ? 400 : 202 }));
        return;
      }
      admit(new Response(null, { status: order === 'rejected' ? 400 : 202 }));
      await tick();
      if (late && order !== 'reverse-rejected' && order !== 'reverse-delayed-both') {
        late();
        await tick();
      }
    };
    const finished =
      order === 'reverse-delayed-both' ||
      order === 'reverse-rejected' ||
      order === 'reverse-finished' ||
      order === 'reverse-progress';
    if (finished) await reply('A');
    if (order === 'reverse-progress') {
      f.emit('reasoning', { scene_id, text: 'more work on the same reader' });
      await tick();
    }
    await interrupt('second');
    if (order === 'rejected') {
      await reply('A');
      expect(runs().filter((r) => r.replyConfirmed)).toHaveLength(1);
      expect(runs().some((r) => r.waitingForReply)).toBe(false);
      expect(await f.store.read()).toEqual([]);
    } else if (order === 'reverse-rejected' || order === 'first-error') {
      await interrupt('third');
      if (!finished) await reply('A');
      await yieldToNext();
      if (order === 'first-error') {
        f.emit('error', { scene_id, stream_id, message: 'second failed' });
        await tick();
        await yieldToNext();
      }
      await reply('C');
      late?.();
      await tick();
      f.setActive(null);
      f.closeStream();
      await vi.advanceTimersByTimeAsync(301000);
      expect.soft(runs().filter((r) => r.replyConfirmed)).toHaveLength(2);
      expect.soft(runs().some((r) => r.waitingForReply || r.status === 'timeout')).toBe(false);
      expect.soft(runs().at(-1)?.replyConfirmed).toBe(true);
    } else if (order === 'reverse-delayed-both') {
      await interrupt('third');
      await yieldToNext();
      await reply('B');
      await yieldToNext();
      await reply('C');
      late?.();
      await tick();
      expect(runs().filter((r) => r.replyConfirmed)).toHaveLength(3);
    } else if (order.startsWith('late-')) {
      const originalAt = new Date().toISOString();
      await tick();
      if (order === 'late-first-id-at-yield') {
        f.emit('meta', { scene_id, stream_id, continuation: true });
        await tick();
      } else await yieldToNext();
      f.history.push({
        seq: 1,
        scene_id,
        stream_id,
        role: 'being',
        from: 'final',
        content: 'A',
        at: originalAt,
      });
      await f.runtime.refreshHistory();
      await tick();
      expect.soft(runs().at(-1)?.waitingForReply).toBe(true);
      expect.soft(runs().at(-1)?.replyConfirmed).not.toBe(true);
      expect.soft(await f.store.read()).toHaveLength(1);
      await reply('B');
      expect(runs().at(-1)?.replyConfirmed).toBe(true);
      f.setActive(null);
      f.closeStream();
      await tick();
      expect((await f.store.read()).map((s) => s.text)).toEqual(['核对本次提交']);
      expect(f.prompts()).toHaveLength(1);
    } else if (order === 'two' || order.startsWith('reverse')) {
      await interrupt('third');
      if (!finished) await reply('A');
      await yieldToNext();
      await reply('B');
      expect(runs().filter((r) => r.replyConfirmed)).toHaveLength(2);
      expect(runs().at(-1)?.waitingForReply).toBe(true);
      await yieldToNext();
      await reply('C');
      expect(runs().filter((r) => r.replyConfirmed)).toHaveLength(3);
    } else if (order === 'same-second') {
      await yieldToNext();
      f.history.push({
        seq: 1,
        scene_id,
        stream_id,
        role: 'being',
        from: 'final',
        content: 'A',
        at,
      });
      await f.runtime.refreshHistory();
      await tick();
      expect.soft(runs()[0].replyConfirmed).toBe(true);
      expect.soft(runs().at(-1)?.waitingForReply).toBe(true);
      expect(await f.store.read()).toHaveLength(0);
    } else {
      if (order === 'error') {
        await yieldToNext();
        f.emit('error', { scene_id, stream_id, message: 'follow-up failed' });
        await tick();
      } else if (order !== 'early-final') await reply('B');
      f.setActive(null);
      f.closeStream();
      await tick();
      if (order !== 'after-original')
        expect.soft((await f.store.read()).map((s) => s.text)).toEqual(['核对本次提交']);
      if (order !== 'error') expect(runs().at(-1)?.replyConfirmed).toBe(true);
    }
    expect(f.posts).toHaveLength(
      order === 'two' || order === 'first-error' || order.startsWith('reverse') ? 3 : 2,
    );
  } finally {
    f.runtime.dispose();
  }
});

it.each([
  ['callback', 'reasoning', 'error'],
  ['callback', 'content_block_delta', 'error'],
  ['callback', 'content_block_delta', 'message_stop'],
  ['beating', 'content_block_delta', 'error'],
  ['beating', 'reasoning', 'message_stop'],
])(
  'isolates routed %s %s then %s from an unnumbered queued request',
  async (origin, event, terminal) => {
    vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
    const f = await fixture();
    try {
      f.setPost(() => new Response(null, { status: 202 }));
      await f.runtime.send('original');
      await vi.advanceTimersByTimeAsync(50);
      const run = f.state.items.find((i) => i.kind === 'run')!;
      const scene_id = 'room',
        stream_id = 'push';
      f.setActive({
        scene_id: null,
        stream_id,
        origin,
        finished: false,
        next_seq: 4,
        events: [
          { seq: 1, event: 'meta', data: { scene_id: null, continuation: true } },
          { seq: 2, event, data: { scene_id, text: 'progress', delta: { text: 'push text' } } },
          { seq: 3, event: terminal, data: { scene_id, stream_id, message: 'push failed' } },
        ],
      });
      await vi.advanceTimersByTimeAsync(11000);
      expect.soft(run.waitingForReply).toBe(true);
      expect.soft(run.status).not.toBe('error');
      f.setActive(null);
      f.history.push({
        seq: 1,
        role: 'being',
        from: 'final',
        scene_id,
        stream_id: 'answer',
        content: 'actual reply',
        at: new Date().toISOString(),
      });
      await f.runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(100);
      expect(run.replyConfirmed).toBe(true);
      expect(f.posts).toHaveLength(1);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each(['isolated', 'global', 'room', 'implicit-id'])(
  'keeps the original numbered wait when a callback routes its error into the room (%s)',
  async (mode) => {
    const continuation = mode !== 'isolated';
    const f = await desktopAttempt();
    try {
      const scene_id = 'room';
      f.emit('reasoning', { scene_id, text: 'working' });
      await vi.advanceTimersByTimeAsync(100);
      f.setActive(null);
      f.closeStream();
      await vi.advanceTimersByTimeAsync(100);
      const run = f.state.items.find((i) => i.kind === 'run')!;
      f.setActive({
        scene_id: null,
        stream_id: 'another',
        origin: 'callback',
        finished: false,
        next_seq: continuation ? 3 : 2,
        events: [
          ...(continuation
            ? [
                {
                  seq: 1,
                  event: 'meta',
                  data: { scene_id: mode === 'room' ? scene_id : null, continuation: true },
                },
              ]
            : []),
          {
            seq: continuation ? 2 : 1,
            event: 'error',
            data: {
              scene_id,
              ...(mode === 'implicit-id' ? {} : { stream_id: 'another' }),
              message: 'callback only',
            },
          },
        ],
      });
      await vi.advanceTimersByTimeAsync(11000);
      expect.soft(run.status).not.toBe('error');
      expect
        .soft(f.state.items.some((i) => i.kind === 'message' && i.text.includes('callback only')))
        .toBe(true);
      f.setActive(null);
      f.history.push({
        seq: 1,
        scene_id,
        stream_id: 'human-1',
        role: 'being',
        from: 'final',
        content: 'original answer',
        at: new Date().toISOString(),
      });
      await f.runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(100);
      expect.soft(run.replyConfirmed).toBe(true);
      expect(await f.store.read()).toHaveLength(0);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each(['history-then-live', 'batch', 'continuation-first', 'continuation-after-text', 'admission-late'])(
  'keeps one receipt per segment when an interrupt races the original reply (%s)',
  async order => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room', stream_id = 'human-1';
      const advance = () => vi.advanceTimersByTimeAsync(100);
      f.emit('reasoning', { scene_id, text: 'working' });
      await advance();
      const first = { seq: 1, scene_id, stream_id, role: 'being', from: 'final',
        content: '原回复', at: new Date().toISOString() };
      if (order === 'continuation-first' || order === 'batch') await vi.advanceTimersByTimeAsync(1100);
      let admit!: (response: Response) => void;
      const admission = new Promise<Response>(resolve => { admit = resolve; });
      f.setPost(() => admission);
      if (order !== 'admission-late') admit(new Response(null, {status:202}));
      await f.runtime.send('插话');
      await advance();
      const queued = f.state.items.find(i => i.kind === 'message' && i.interruptQueued);
      if (queued?.kind !== 'message') throw Error('missing queued interrupt');
      await queued.interruptQueued!();
      await advance();
      const runs = () => f.state.items.filter(i => i.kind === 'run');
      const reply = (text:string) => {
        f.emit('content_block_delta', {scene_id, delta:{text}});
        f.emit('message_stop', {scene_id, stream_id});
      };
      const continuation = () => f.emit('meta', {scene_id, continuation:true});
      if (order === 'continuation-first') {
        continuation();
        await advance();
      }
      if (order === 'continuation-after-text') {
        f.emit('content_block_delta', {scene_id, delta:{text:first.content}});
        await advance();
        continuation();
        await advance();
      }
      f.history.push(first);
      if (order === 'batch') f.history.push({...first, seq:2, stream_id:'human-2',content:'插话回复', at:new Date().toISOString()});
      if (order === 'history-then-live') f.emit('meta', { scene_id, stream_id });
      else await f.runtime.refreshHistory();
      await advance();
      if (order === 'history-then-live') expect(await f.store.read()).toEqual([]);
      if (order === 'admission-late') {
        admit(new Response(null, {status:202}));
        await advance();
      }
      if (order === 'history-then-live' || order === 'admission-late') {
        reply(first.content);
        await advance();
        expect.soft(runs().at(-1)?.waitingForReply).toBe(true);
        expect.soft(f.state.items.filter(i => i.kind==='message' && i.text===first.content)).toHaveLength(1);
        continuation();
      }
      if (order !== 'batch') reply('插话回复');
      f.setActive(null);
      f.closeStream();
      await advance();
      expect.soft(runs().filter(run=>run.replyConfirmed)).toHaveLength(2);
      expect.soft(await f.store.read()).toEqual([]);
      expect.soft(f.posts).toHaveLength(2);
      await f.runtime.send('下一条');
      await vi.advanceTimersByTimeAsync(2000);
      expect(f.posts).toHaveLength(3);
    } finally { f.runtime.dispose(); }
  },
);

it.each(['error','message_stop'])('isolates the terminal event of an unrelated callback (%s)', async event => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
  const f = await fixture();
  try {
    f.setPost(() => new Response(null, {status:202}));
    await f.runtime.send('原请求');
    await vi.advanceTimersByTimeAsync(50);
    const run = f.state.items.find(i=>i.kind==='run')!;
    const scene_id='room', stream_id='callback-stream';
    f.setActive({scene_id,stream_id,origin:'callback',finished:false,next_seq:3,events:[
      {seq:1,event:'content_block_delta',data:{scene_id,delta:{text:'其他消息'}}},
      {seq:2,event,data:{scene_id,stream_id,message:'callback failed'}},
    ]});
    // The active snapshot can still include the same terminal segment on the next poll.
    await vi.advanceTimersByTimeAsync(21000);
    expect.soft(f.state.items.filter(i=>i.kind==='message' && i.text==='其他消息')).toHaveLength(1);
    expect.soft(run.waitingForReply).toBe(true);
    expect.soft(run.status).not.toBe('error');
    expect.soft(f.state.items.find(i=>i.kind==='message' && i.text==='其他消息')).toMatchObject({proactive:true});
    f.setActive(null);
    f.history.push({seq:1,scene_id,stream_id:'original',role:'being',from:'final',content:'原请求的回复',at:new Date().toISOString()});
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(100);
    expect(run.replyConfirmed).toBe(true);
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

it.each(['stop', 'history', 'EOF'])(
  'keeps an admitted interrupt separate from the original desktop receipt (%s)',
  async (boundary) => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room',
        stream_id = 'human-1';
      f.emit('reasoning', { scene_id, text: 'working' });
      await vi.advanceTimersByTimeAsync(30);
      const original = f.state.items.find((i) => i.kind === 'run')!;
      f.setPost(() => new Response(null, { status: 202 }));
      await f.runtime.send('追加的问题', [], { mode: 'interrupt' });
      await vi.advanceTimersByTimeAsync(50);
      expect(f.posts).toHaveLength(2);
      expect((await f.store.read()).map((row) => row.id)).toEqual([f.attempt.id]);
      if (boundary === 'history') {
        f.history.push({
          seq: 1,
          scene_id,
          stream_id,
          role: 'being',
          from: 'final',
          content: '第一条的回复',
          at: new Date().toISOString(),
        });
        await f.runtime.refreshHistory();
      } else {
        f.emit('content_block_delta', { scene_id, delta: { text: '第一条的回复' } });
        if (boundary === 'stop') f.emit('message_stop', { scene_id, stream_id });
        else {
          f.setActive(null);
          f.closeStream();
        }
      }
      await vi.advanceTimersByTimeAsync(100);
      expect.soft(await f.store.read()).toEqual([]);
      expect.soft(original.replyConfirmed).toBe(true);
      expect
        .soft(f.state.items.filter((i) => i.kind === 'run').at(-1))
        .toMatchObject({ waitingForReply: true });
      if (boundary === 'EOF') {
        f.history.push({
          seq: 1,
          scene_id,
          stream_id: 'next',
          role: 'being',
          from: 'final',
          content: '追加回复',
          at: new Date().toISOString(),
        });
        await f.runtime.refreshHistory();
      } else {
        f.emit('meta', { scene_id, continuation: true });
        f.emit('content_block_delta', { scene_id, delta: { text: '追加回复' } });
        f.emit('message_stop', { scene_id, stream_id });
        f.setActive(null);
        f.closeStream();
      }
      await vi.advanceTimersByTimeAsync(500);
      expect(f.state.items.filter((i) => i.kind === 'run' && i.replyConfirmed)).toHaveLength(2);
      expect(f.review()).toHaveLength(0);
      expect(f.prompts()).toHaveLength(0);
      expect(f.writes.mock.calls.filter(([value]) => value === f.attempt.id)).toHaveLength(1);
      await f.runtime.send('第三条独立消息');
      await vi.advanceTimersByTimeAsync(2000);
      expect(f.posts).toHaveLength(3);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each([false, true])(
  'preserves proactive replay while a 202 reply waits (continuation=%s)',
  async (continuation) => {
    vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
    const f = await fixture();
    try {
      f.setPost(() => new Response(null, { status: 202 }));
      await f.runtime.send('排队的请求');
      await vi.advanceTimersByTimeAsync(30);
      const scene_id = 'room',
        stream_id = 'push';
      const active = {
        scene_id,
        stream_id,
        origin: 'callback',
        finished: false,
        next_seq: 3,
        events: [
          { seq: 1, event: 'content_block_delta', data: { scene_id, delta: { text: '主动推送' } } },
          { seq: 2, event: 'message_stop', data: { scene_id, stream_id } },
        ],
      };
      f.setActive(active);
      await vi.advanceTimersByTimeAsync(11000);
      const run = f.state.items.find((i) => i.kind === 'run')!;
      expect
        .soft(f.state.items.find((i) => i.kind === 'message' && i.text === '主动推送'))
        .toMatchObject({ proactive: true });
      expect.soft(!!run.replyConfirmed).toBe(false);
      expect.soft(run.waitingForReply).toBe(true);
      if (continuation) {
        f.setActive({
          ...active,
          next_seq: 6,
          events: [
            { seq: 3, event: 'meta', data: { scene_id, continuation: true } },
            {
              seq: 4,
              event: 'content_block_delta',
              data: { scene_id, delta: { text: '实际回复' } },
            },
            { seq: 5, event: 'message_stop', data: { scene_id, stream_id } },
          ],
        });
        await vi.advanceTimersByTimeAsync(5000);
      } else {
        f.history.push({
          seq: 1,
          scene_id,
          stream_id: 'real',
          role: 'being',
          from: 'final',
          content: '实际回复',
          at: new Date().toISOString(),
        });
        await f.runtime.refreshHistory();
      }
      expect(run.replyConfirmed).toBe(true);
      expect(f.posts).toHaveLength(1);
    } finally {
      f.runtime.dispose();
    }
  },
);

// Observe the run, durable outbox and next user action together. A successful
// transcript assertion alone cannot detect a stranded sending row.
async function checkDesktopReceipt(
  f: Awaited<ReturnType<typeof desktopAttempt>>,
  confirmed: boolean,
) {
  const run = f.state.items.find((i) => i.kind === 'run')!;
  expect(!!run.replyConfirmed).toBe(confirmed);
  if (confirmed) expect(run).toMatchObject({ status: 'done', waitingForReply: false });
  expect(f.review()).toHaveLength(confirmed ? 0 : 1);
  expect(f.prompts()).toHaveLength(confirmed ? 0 : 1);
  expect(f.writes.mock.calls.filter(([row]) => row === f.attempt.id)).toHaveLength(
    confirmed ? 1 : 0,
  );
  const stored = await f.store.read();
  expect(stored.map((row) => row.id)).toEqual(confirmed ? [] : [f.attempt.id]);
  expect(f.posts).toHaveLength(1);
}

async function checkFollowUp(f: Awaited<ReturnType<typeof desktopAttempt>>) {
  f.setActive(null);
  f.setPost(() => new Response(null, { status: 202 }));
  await f.runtime.send('下一条独立消息');
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.posts).toHaveLength(2);
  expect(f.posts[1].message).toContain('下一条独立消息');
  expect(f.review()).toHaveLength(0);
}

it.each(
  ['text', 'tool', 'reasoning'].flatMap((split) =>
    ['stop', 'EOF', 'disconnect', 'replay'].map((end) => ({ split, end })),
  ),
)('settles a persisted desktop answer once across $split and $end', async ({ split, end }) => {
  const f = await desktopAttempt();
  try {
    const scene_id = 'room',
      stream_id = 'human-1';
    const delta = { scene_id, delta: { text: '最终答复' } };
    const ack = { scene_id, persisted: { kind: 'self', seq: 10, from: 'final', stream_id } };
    f.emit('content_block_delta', delta);
    let seq = 1;
    if (split === 'tool') {
      f.emit('tool_use', { scene_id, id: 'read-1', name: 'read' });
      f.emit('tool_result', { scene_id, tool_use_id: 'read-1', content: 'done' });
      seq += 2;
    } else if (split === 'reasoning') {
      f.emit('reasoning', { scene_id, text: 'progress' });
      seq++;
    }
    await vi.advanceTimersByTimeAsync(40);
    if (end === 'replay') {
      f.setActive({
        scene_id,
        stream_id,
        finished: true,
        next_seq: seq + 3,
        events: [
          { seq: seq + 1, event: 'meta', data: ack },
          { seq: seq + 2, event: 'message_stop', data: { scene_id, stream_id } },
        ],
      });
      f.failStream();
    } else {
      f.emit('meta', ack);
      f.emit('meta', ack);
      if (end === 'stop') f.emit('message_stop', { scene_id, stream_id });
      await vi.advanceTimersByTimeAsync(30);
      f.setActive(null);
      if (end === 'disconnect') f.failStream();
      else f.closeStream();
    }
    await vi.advanceTimersByTimeAsync(5000);
    await checkDesktopReceipt(f, true);
    expect(f.state.items.filter((i) => i.kind === 'message' && i.text === '最终答复')).toHaveLength(
      1,
    );
    await checkFollowUp(f);
  } finally {
    f.runtime.dispose();
  }
});

it.each(
  ['before ID', 'after ID', 'after EOF', 'after disconnect', 'after timeout'].flatMap((order) =>
    ['matching', 'other', 'push', 'partial', 'older'].map((evidence) => ({ order, evidence })),
  ),
)(
  'reconciles $evidence history $order without replaying the request',
  async ({ order, evidence }) => {
    const f = await desktopAttempt(false);
    try {
      const scene_id = 'room',
        stream_id = 'second-stream';
      const history = async (matching: boolean) => {
        f.history.push({
          seq: f.history.length + 1,
          role: 'being',
          scene_id,
          content: '同文回复',
          stream_id: !matching && evidence === 'other' ? 'another-stream' : stream_id,
          proactive: !matching && evidence === 'push',
          from: !matching && evidence === 'partial' ? 'partial' : 'final',
          at: new Date(
            !matching && evidence === 'older' ? f.attempt.createdAt - 60000 : Date.now(),
          ).toISOString(),
        });
        await f.runtime.refreshHistory();
        await vi.advanceTimersByTimeAsync(40);
      };
      if (order === 'before ID') {
        await history(false);
        expect(f.writes).not.toHaveBeenCalledWith(f.attempt.id);
      }
      f.emit('meta', { scene_id, stream_id });
      f.emit('reasoning', { scene_id, text: 'progress' });
      await vi.advanceTimersByTimeAsync(40);
      if (order === 'after ID') await history(false);
      f.setActive(null);
      if (order === 'after disconnect') f.failStream();
      else f.closeStream();
      await vi.advanceTimersByTimeAsync(order === 'after timeout' ? 301000 : 5000);
      if (order === 'after timeout') {
        expect(f.state.items.find((i) => i.kind === 'run')).toMatchObject({ status: 'timeout' });
        await checkDesktopReceipt(f, false);
      }
      if (order !== 'before ID' && order !== 'after ID') await history(false);
      if (evidence !== 'matching') {
        await checkDesktopReceipt(f, false);
        await history(true);
      }
      await checkDesktopReceipt(f, true);
      await history(true);
      await checkDesktopReceipt(f, true);
      await checkFollowUp(f);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each(['metadata only', 'unreachable after confirmation', 'unreachable before confirmation'])(
  'keeps the desktop receipt bound when recovery is unavailable (%s)',
  async (mode) => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room',
        stream_id = 'human-1';
      f.setActive(null);
      if (mode === 'metadata only') f.closeStream();
      else {
        f.setActiveRead(async () => {
          throw new TypeError('offline');
        });
        f.emit('content_block_delta', { scene_id, delta: { text: '中间内容' } });
        f.emit('reasoning', { scene_id, text: 'progress' });
        if (mode === 'unreachable after confirmation')
          f.emit('meta', {
            scene_id,
            persisted: { kind: 'self', seq: 1, from: 'final', stream_id },
          });
        await vi.advanceTimersByTimeAsync(40);
        f.failStream();
      }
      await vi.advanceTimersByTimeAsync(500);
      await checkDesktopReceipt(f, mode === 'unreachable after confirmation');
      f.setActiveRead(undefined);
      f.history.push({
        seq: 1,
        scene_id,
        stream_id,
        role: 'being',
        from: 'final',
        content: '中间内容',
        at: new Date().toISOString(),
      });
      await f.runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(50);
      await checkDesktopReceipt(f, true);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each([false, true])(
  'retains a removable local record if receipt cleanup fails (late=%s)',
  async (late) => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room',
        stream_id = 'human-1';
      f.writes.mockRejectedValueOnce(new Error('storage unavailable'));
      f.setActive(null);
      if (late) {
        f.emit('reasoning', { scene_id, text: 'progress' });
        await vi.advanceTimersByTimeAsync(30);
        f.closeStream();
        await vi.advanceTimersByTimeAsync(301000);
        f.history.push({
          seq: 1,
          stream_id,
          scene_id,
          role: 'being',
          from: 'final',
          content: '答复',
          at: new Date().toISOString(),
        });
        await f.runtime.refreshHistory();
      } else {
        f.emit('content_block_delta', { scene_id, delta: { text: '答复' } });
        f.emit('message_stop', { scene_id, stream_id });
        f.closeStream();
      }
      await vi.advanceTimersByTimeAsync(100);
      expect(f.state.items.find((i) => i.kind === 'run')?.replyConfirmed).toBe(true);
      expect(f.prompts()).toHaveLength(0);
      expect(f.review()).toMatchObject([
        { text: f.attempt.text, queueNoticeTone: 'error', cancelQueued: expect.any(Function) },
      ]);
      const [row] = f.review();
      if (row.kind === 'message') await row.cancelQueued!();
      expect(await f.store.read()).toEqual([]);
      expect(f.posts).toHaveLength(1);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each(['selection', 'replay', 'other activity'])(
  'matches a late receipt to its own run during %s',
  async (mode) => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room',
        stream_id = 'human-1';
      f.emit('reasoning', { scene_id, text: 'progress' });
      await vi.advanceTimersByTimeAsync(40);
      f.setActive(null);
      f.closeStream();
      await vi.advanceTimersByTimeAsync(301000);
      await checkDesktopReceipt(f, false);
      if (mode !== 'selection') {
        const id = mode === 'replay' ? stream_id : 'background';
        f.setActive({
          scene_id,
          stream_id: id,
          origin: mode === 'replay' ? 'human' : 'sbs',
          finished: false,
          next_seq: 3,
          events: [
            {
              seq: 1,
              event: 'content_block_delta',
              data: { scene_id, delta: { text: '恢复时的新消息' } },
            },
            { seq: 2, event: 'message_stop', data: { scene_id, stream_id: id } },
          ],
        });
        await vi.advanceTimersByTimeAsync(10500);
        if (mode === 'other activity') await checkDesktopReceipt(f, false);
      }
      if (mode !== 'replay') {
        f.history.push({
          seq: 1,
          scene_id,
          stream_id,
          role: 'being',
          from: 'final',
          content: '原问题的答复',
          at: new Date().toISOString(),
        });
        if (mode === 'selection')
          await f.runtime.selectScene({ sceneId: 'other', sceneLabel: '其他' });
        else await f.runtime.refreshHistory();
        await vi.advanceTimersByTimeAsync(40);
      }
      await checkDesktopReceipt(f, true);
      if (mode === 'other activity')
        expect(
          f.state.items
            .filter((i) => i.kind === 'run')
            .slice(1)
            .some((run) => run.replyConfirmed),
        ).toBe(false);
    } finally {
      f.runtime.dispose();
    }
  },
);

it.each(['other stream', 'push', 'partial', 'no history', 'unlinked', 'matching'])(
  'replaces a disconnected fragment only with the original final reply (%s)', async source => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room';
      const fragment = '尚未完成的报价明细';
      const replies = () => f.state.items.flatMap(i => i.kind === 'message' && i.role === 'being' ? [i.text] : []);
      f.emit('content_block_delta', {scene_id,delta:{text:fragment}});
      await vi.advanceTimersByTimeAsync(50);
      expect(replies()).toContain(fragment);
      f.setActive(null);
      if (source !== 'no history') f.history.push({
        seq:1,role:'being',scene_id,content:'历史消息',at:new Date().toISOString(),
        stream_id:source === 'unlinked' ? undefined : source === 'other stream' ? 'another' : 'human-1',
        from:source === 'partial' ? 'partial' : 'final', proactive:source === 'push',
      });
      f.failStream();
      await vi.advanceTimersByTimeAsync(5000);
      const run = f.state.items.find(i => i.kind === 'run')!;
      expect(!!run.replyConfirmed).toBe(source === 'matching');
      if (source === 'matching') expect(replies()).not.toContain(fragment);
      else expect(replies()).toContain(fragment);
      if (source !== 'no history') expect(replies()).toContain('历史消息');
      expect(f.review()).toHaveLength(source === 'matching' ? 0 : 1);
      expect(f.writes.mock.calls.filter(([id]) => id === f.attempt.id)).toHaveLength(source === 'matching' ? 1 : 0);
      expect(f.posts).toHaveLength(1);
    } finally { f.runtime.dispose(); }
  },
);

it.each(['other stop', 'other history', 'late other', 'unlinked', 'push', 'matched stop', 'matched history', 'late matched'])(
  'keeps reply status and the desktop delivery receipt on the same stream (%s)', async source => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room';
      const matched = source.includes('matched');
      const stream_id = matched || source === 'push' ? 'human-1' : source === 'unlinked' ? undefined : 'another';
      const late = source.startsWith('late');
      f.emit('reasoning',{scene_id,text:'progress'});
      if (source.endsWith('stop')) {
        f.emit('content_block_delta',{scene_id,delta:{text:'回复'}});
        f.emit('message_stop',{scene_id,stream_id});
      }
      await vi.advanceTimersByTimeAsync(30);
      const run = f.state.items.find(i => i.kind === 'run')!;
      f.setActive(null);
      f.closeStream();
      await vi.advanceTimersByTimeAsync(late ? 301000 : 100);
      const addHistory = async (id?: string, proactive = false) => {
        f.history.push({seq:f.history.length+1,role:'being',scene_id,stream_id:id,from:'final',
          content:'回复',proactive,at:new Date().toISOString()});
        await f.runtime.refreshHistory();
        await vi.advanceTimersByTimeAsync(50);
      };
      if (!source.endsWith('stop')) await addHistory(stream_id, source === 'push');
      if (!matched) {
        expect(run.replyConfirmed).not.toBe(true);
        expect(run.status).toBe(late ? 'timeout' : 'waiting');
        expect(f.review()).toHaveLength(1);
        expect(f.writes).not.toHaveBeenCalledWith(f.attempt.id);
        await addHistory('human-1');
      }
      expect(run).toMatchObject({replyConfirmed:true,outcome:'done'});
      expect(f.review()).toHaveLength(0);
      expect(f.prompts()).toHaveLength(0);
      expect(f.writes.mock.calls.filter(([id]) => id === f.attempt.id)).toHaveLength(1);
      expect(f.posts).toHaveLength(1);
    } finally { f.runtime.dispose(); }
  },
);

it.each(['waiting', 'timeout', 'disconnected'])(
  'keeps a desktop draft when same-stream history predates submission (%s)', async phase => {
    const f = await desktopAttempt();
    try {
      const scene_id = 'room';
      f.emit('reasoning', {scene_id, text: 'progress'});
      await vi.advanceTimersByTimeAsync(30);
      const run = f.state.items.find(i => i.kind === 'run')!;
      f.setActive(null);
      if (phase === 'disconnected') f.failStream();
      else f.closeStream();
      await vi.advanceTimersByTimeAsync(phase === 'timeout' ? 301000 : 5000);
      const addHistory = async (at: number) => {
        f.history.push({seq: f.history.length + 1, scene_id, role: 'being', stream_id: 'human-1',
          from: 'final', content: '回复', at: new Date(at).toISOString()});
        await f.runtime.refreshHistory();
        await vi.advanceTimersByTimeAsync(50);
      };
      await addHistory(f.attempt.createdAt - 60000);
      expect(run.replyConfirmed).not.toBe(true);
      if (phase !== 'disconnected') expect(run.status).toBe(phase);
      expect(f.review()).toHaveLength(1);
      expect(f.prompts()).toHaveLength(1);
      expect(f.writes).not.toHaveBeenCalledWith(f.attempt.id);
      await addHistory(Date.now());
      expect(run.replyConfirmed).toBe(true);
      expect(f.review()).toHaveLength(0);
      expect(f.prompts()).toHaveLength(0);
      expect(f.writes.mock.calls.filter(([id]) => id === f.attempt.id)).toHaveLength(1);
      expect(f.posts).toHaveLength(1);
    } finally { f.runtime.dispose(); }
  },
);

it.each([
  'numbered',
  'late numbered',
  'unnumbered',
  'late unnumbered',
  'direct stop',
  'direct numbered stop',
  'direct matching',
  'conflicting',
  'direct EOF',
])('requires the original desktop response when no stream ID was received (%s)', async (source) => {
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
  const f = await fixture();
  const writes = vi.spyOn(SceneQueueStore.prototype, 'write');
  try {
    const scene_id = 'room';
    const event = (type: string, data: object) =>
      'event: ' + type + '\ndata: ' + JSON.stringify({ scene_id, ...data }) + '\n\n';
    const direct = source.startsWith('direct');
    const late = source.startsWith('late');
    const body =
      event('reasoning', { text: 'progress' }) +
      (direct || source === 'conflicting'
        ? event('content_block_delta', {
            stream_id:
              source === 'conflicting'
                ? 'other'
                : source === 'direct matching'
                  ? 'only-at-end'
                  : undefined,
            delta: { text: '回复' },
          })
        : '') +
      (source === 'direct stop'
        ? event('message_stop', {})
        : ['direct numbered stop', 'direct matching', 'conflicting'].includes(source)
          ? event('message_stop', { stream_id: 'only-at-end' })
          : '');
    f.setPost(() => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    await f.runtime.send('无编号请求');
    await vi.advanceTimersByTimeAsync(late ? 301000 : 100);
    const run = f.state.items.find((i) => i.kind === 'run')!;
    if (source === 'conflicting') expect.soft(run.waitingForReply).not.toBe(true);
    if (!direct && source !== 'conflicting') {
      f.history.push({
        seq: 1,
        role: 'being',
        from: 'final',
        scene_id,
        content: '回复',
        stream_id: source.includes('unnumbered') ? undefined : 'independent',
        at: new Date().toISOString(),
      });
      await f.runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(50);
      expect(f.state.items.some((i) => i.kind === 'message' && i.historySeq === 1)).toBe(true);
      expect(run.status).toBe(late ? 'timeout' : 'waiting');
    }
    expect(!!run.replyConfirmed).toBe(direct);
    expect(f.state.items.filter((i) => i.kind === 'message' && i.queued)).toHaveLength(
      direct ? 0 : 1,
    );
    expect(writes.mock.calls.filter(([row]) => typeof row === 'string')).toHaveLength(
      direct ? 1 : 0,
    );
    expect(f.posts).toHaveLength(1);
  } finally {
    f.runtime.dispose();
  }
});

it.each(['stop', 'persisted', 'replay', 'history'])('acknowledges only the interrupted desktop POST with a final %s reply', async evidence => {
  const f = await desktopAttempt();
  try {
    const scene_id = 'room', stream_id = 'human-1';
    const delta = {scene_id,delta:{text:'明确回复'}};
    if (evidence === 'stop' || evidence === 'persisted') {
      f.emit('content_block_delta', delta);
      if (evidence === 'stop') f.emit('message_stop', {scene_id,stream_id});
      else f.emit('meta',{scene_id,persisted:{kind:'self',from:'final',seq:7,stream_id}});
      await vi.advanceTimersByTimeAsync(20);
    }
    if (evidence === 'history') f.history.push({seq:1,scene_id,stream_id,role:'being',from:'final',content:'明确回复'});
    f.setActive(evidence === 'replay' ? {scene_id,stream_id,finished:true,next_seq:3,events:[
      {seq:1,event:'content_block_delta',data:delta},
      {seq:2,event:'message_stop',data:{scene_id,stream_id}},
    ]} : null);
    f.failStream();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.state.items.some(i=>i.kind==='message' && i.text==='明确回复')).toBe(true);
    expect(f.writes.mock.calls.filter(([row])=>row===f.attempt.id)).toHaveLength(1);
    expect(f.review()).toHaveLength(0);
    expect(f.prompts()).toHaveLength(0);
    expect(f.posts).toHaveLength(1);
    f.setActive(null);
    f.setPost(()=>new Response(null,{status:202}));
    await f.runtime.send('后续独立请求');
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.posts).toHaveLength(2);
    expect(f.posts[1].message).toContain('后续独立请求');
  } finally { f.runtime.dispose(); }
});

it.each(['reasoning','tool_use','tool_result'])('offers immediate review for desktop %s EOF without a stream ID, including after timeout',async event=>{
  vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
  const f = await fixture();
  const writes = vi.spyOn(SceneQueueStore.prototype,'write');
  try {
    const data={scene_id:'room',id:'call',name:'read',text:'progress',tool_use_id:'call',content:'partial result'};
    const packet=(type:string)=>'event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n';
    f.setPost(()=>new Response((event==='tool_result'?packet('tool_use'):'')+packet(event),{headers:{'Content-Type':'text/event-stream'}}));
    await f.runtime.send('无标识的原文');
    for(const delay of [20,301000]){
      await vi.advanceTimersByTimeAsync(delay);
      expect(f.state.items.filter(i=>i.kind==='message' && i.queued)).toMatchObject([
        {sceneId:'room',text:'无标识的原文',queuePhase:'sending',cancelQueued:expect.any(Function)}
      ]);
      expect(f.state.items.filter(i=>i.kind==='message' && /原对话核对历史.*不会自动重发/.test(i.text))).toHaveLength(1);
      expect(writes.mock.calls.some(([row])=>typeof row==='string')).toBe(false);
      expect(f.posts).toHaveLength(1);
    }
    expect(f.state.items.find(i=>i.kind==='run')).toMatchObject({outcome:'timeout'});
    const draft=f.state.items.find(i=>i.kind==='message' && i.queued);
    if(draft?.kind==='message') await draft.cancelQueued!();
    expect(f.state.sendWillQueue).toBe(false);
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

it.each(['id', 'progress', 'partial', 'other scene', 'other stream', 'unrelated history', 'offline', 'empty stop', 'id EOF'])('offers immediate local review without a matching final receipt (%s)', async evidence => {
  const f = await desktopAttempt();
  try {
    if (evidence === 'progress') f.emit('reasoning',{scene_id:'room',text:'进展'});
    if (evidence === 'partial') f.emit('content_block_delta',{scene_id:'room',delta:{text:'半句'}});
    if (evidence === 'other scene' || evidence === 'other stream') {
      const scene_id = evidence === 'other scene' ? 'other' : 'room';
      f.emit('content_block_delta',{scene_id,delta:{text:'别的回复'}});
      f.emit('message_stop',{scene_id,stream_id:evidence === 'other stream' ? 'unrelated' : 'human-1'});
    }
    if (evidence === 'empty stop') f.emit('message_stop',{scene_id:'room'});
    if (evidence === 'unrelated history') f.history.push(
      {seq:1,scene_id:'room',role:'user',content:f.attempt.text,at:new Date().toISOString()},
      {seq:2,scene_id:'room',role:'being',stream_id:'other',from:'final',content:'旧回复'},
      {seq:3,scene_id:'other',role:'being',stream_id:'human-1',from:'final',content:'其他会话'},
      {seq:4,scene_id:'room',role:'being',stream_id:'human-1',from:'partial',content:'未完成'},
    );
    await vi.advanceTimersByTimeAsync(20);
    f.setActive(null);
    if (evidence === 'offline') f.setActiveRead(async()=>{throw new TypeError('offline');});
    if (evidence === 'id EOF') f.closeStream(); else f.failStream();
    await vi.advanceTimersByTimeAsync(100);
    expect(f.review()).toMatchObject([{sceneId:'room',queuePhase:'sending',text:f.attempt.text,cancelQueued:expect.any(Function)}]);
    expect(f.prompts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.writes).not.toHaveBeenCalledWith(f.attempt.id);
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

it.each([false,true])('expires a captured retry when its original scene disappears (warned=%s)', async warned => {
  vi.stubGlobal('location',new URL('beings://chat/?scene_id=room&scene_strict=1'));
  const writes = vi.spyOn(SceneQueueStore.prototype,'write');
  const f = await fixture();
  try {
    const available = new Set(['room','main']);
    Object.defineProperty(f.state,'host',{value:{actions:{hasScene:(id:string)=>available.has(id)}}});
    f.setPost(()=>{throw new TypeError('offline');});
    await f.runtime.send('原文不可改投');
    await vi.advanceTimersByTimeAsync(8000);
    const notice=f.state.items.find(i=>i.kind==='message' && i.notice==='network');
    const local=f.state.items.find(i=>i.kind==='message' && i.queued);
    if (notice?.kind!=='message' || !notice.retry || local?.kind!=='message') throw new Error('Missing recovery entry');
    const captured=notice.retry;
    if (warned) await captured();
    await local.cancelQueued!();
    available.delete('room');
    writes.mockClear();
    if (warned) {
      await f.runtime.selectScene({sceneId:'main',strict:true},'all');
      expect(notice.retry).toBeUndefined();
    }
    await captured();
    await vi.advanceTimersByTimeAsync(1000);
    expect(notice.text).toContain('原对话已移除，未重发');
    expect(notice.retry).toBeUndefined();
    expect(f.state.items.some(i=>i.kind==='message' && i.text==='原文不可改投' && !i.queued)).toBe(true);
    expect(writes).not.toHaveBeenCalled();
    expect(f.posts).toHaveLength(4);
  } finally { f.runtime.dispose(); }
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
      {event: 'reasoning', data: {text: 'check '}},
      {event: 'thinking', data: {delta: {text: 'file'}}},
      {event: 'tool_use', data: {id: 'read-1', name: 'read'}},
      {event: 'tool_result', data: {tool_use_id: 'read-1', content: 'ok'}},
      {event: 'content_block_delta', data: {delta: {text: 'all '}}},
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
      .toMatchObject([{text: 'all done', streaming: false}]);
    expect(f.state.items.flatMap(i => i.kind === 'run' ? i.entries : [])).toMatchObject([
      {type: 'think', text: 'check file', done: true},
      {type: 'tool', name: 'read', done: true},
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

it.each(
  ['eof', 'message_stop', 'disconnect', 'replay'].flatMap(boundary =>
    ['web', 'desktop', 'desktop-legacy'].flatMap(client =>
      [false, true].map(historyFirst => ({boundary, client, historyFirst})),
    ),
  ),
)(
  'completes a truncated reply in place when history races $boundary ($client, historyFirst=$historyFirst)',
  async ({boundary, client, historyFirst}) => {
    const desktop = client !== 'web';
    if (desktop) vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&scene_strict=1'));
    const f = await fixture();
    const prefix = '在跑。\n\n**Dev 还没';
    const full = prefix + '切换，继续检查。**';
    const replies = () => f.state.items.filter(i => i.kind === 'message' && i.role === 'being');
    const sync = async () => {
      f.history.push(
        {seq: 1, role: 'user', scene_id: 'room', content: '你在跑么'},
        {seq: 2, role: 'assistant', scene_id: 'room', content: full,
          from: !desktop && historyFirst ? undefined : 'final',
          stream_id: client === 'desktop' ? 'human-1' : undefined},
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
      if (desktop) {
        // A completed display alone is not a receipt after losing the connection.
        const needsReview = client === 'desktop-legacy' && (boundary === 'disconnect' || boundary === 'replay');
        expect(f.state.items.some(i => i.kind === 'message' && i.queued)).toBe(needsReview);
        expect(!!f.state.items.find(i => i.kind === 'run')?.replyConfirmed).toBe(!needsReview);
      }
      expect(f.posts).toHaveLength(1);
    } finally { f.runtime.dispose(); }
  },
);

it.each(['retired', 'superseded'])('keeps an unconfirmed desktop prefix when replay is %s', async end => {
  const f = await desktopAttempt();
  try {
    const scene_id = 'room', stream_id = 'human-1';
    f.emit('content_block_delta', {scene_id, delta: {text: 'part'}});
    await vi.advanceTimersByTimeAsync(20);
    const replies = () => f.state.items.filter(i => i.kind === 'message' && i.role === 'being');
    const bubble = replies()[0];
    f.setActive({stream_id, scene_id, origin: 'human', finished: false, next_seq: 2, events: []});
    f.failStream();
    await vi.advanceTimersByTimeAsync(100);
    f.history.push(
      {seq: 1, role: 'user', scene_id, content: f.attempt.text},
      {seq: 2, role: 'assistant', scene_id, from: 'final', content: 'part two'},
    );
    f.setActive(end === 'retired' ? null :
      {stream_id: 'other', scene_id, origin: 'human', finished: true, next_seq: 2, events: []});
    await vi.advanceTimersByTimeAsync(5000);
    expect(replies()).toEqual([bubble]);
    expect(bubble).toMatchObject({text: 'part two', historySeq: 2, streaming: false});
    await checkDesktopReceipt(f, false);
    expect(f.state.items.find(i => i.kind === 'run')).toMatchObject({outcome: 'done'});
    f.history.push({seq: 3, role: 'assistant', scene_id, from: 'final', stream_id, content: 'part two'});
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(50);
    await checkDesktopReceipt(f, true);
  } finally { f.runtime.dispose(); }
});

it.each(
  ['part elsewhere', 'part', '  part  '].flatMap(content =>
    [false, true].flatMap(historyFirst =>
      ['human-1', 'other'].map(stream_id => ({content, historyFirst, stream_id})),
    ),
  ),
)('matches desktop echoes against the text and stop streams ($content, historyFirst=$historyFirst, stop=$stream_id)', async ({content, historyFirst, stream_id}) => {
  const f = await desktopAttempt();
  try {
    const scene_id = 'room';
    const sync = async () => {
      f.history.push(
        {seq: 1, role: 'user', scene_id, content: f.attempt.text},
        {seq: 2, role: 'assistant', scene_id, from: 'final', stream_id, content},
      );
      await f.runtime.refreshHistory();
    };
    f.emit('content_block_delta', {scene_id, delta: {text: 'part'}});
    await vi.advanceTimersByTimeAsync(20);
    if (historyFirst) await sync();
    f.emit('message_stop', {scene_id, stream_id});
    f.setActive(null);
    f.closeStream();
    await vi.advanceTimersByTimeAsync(50);
    if (!historyFirst) await sync();
    const replies = replyBubbles(f.state.items).filter(i => i.kind === 'message' && i.role === 'being');
    if (stream_id === 'human-1') {
      expect(replies).toMatchObject([{historySeq: 2, persistedStreamId: stream_id}]);
      expect(f.writes).toHaveBeenCalledWith(f.attempt.id);
      return;
    }
    expect(replies).toMatchObject([
      {text: 'part', textStreamId: 'human-1'},
      {historySeq: 2, persistedStreamId: stream_id},
    ]);
    expect(replies[0]).not.toHaveProperty('historySeq', 2);
    expect(f.writes).not.toHaveBeenCalledWith(f.attempt.id);
  } finally { f.runtime.dispose(); }
});

it('does not treat replay metadata as completion of a disconnected desktop prefix', async () => {
  const f = await desktopAttempt();
  try {
    const scene_id = 'room', stream_id = 'human-1';
    f.emit('content_block_delta', {scene_id, delta: {text: 'part'}});
    await vi.advanceTimersByTimeAsync(20);
    f.setActive({stream_id, scene_id, origin:'human', finished:false, next_seq:2, events:[]});
    f.failStream();
    await vi.advanceTimersByTimeAsync(100);
    f.setActive({stream_id, scene_id, origin:'human', finished:true, next_seq:3,
      events:[{seq:2,event:'meta',data:{scene_id,stream_id}}]});
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.review()).toHaveLength(1);
    expect(f.writes).not.toHaveBeenCalledWith(f.attempt.id);
    f.history.push(
      {seq:1, role:'user', scene_id, content:f.attempt.text},
      {seq:2, role:'assistant', scene_id, stream_id, from:'final', content:'part two'},
    );
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(50);
    expect(f.review()).toHaveLength(0);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([
      {text:'part two', historySeq:2},
    ]);
    expect(f.posts).toHaveLength(1);
  } finally { f.runtime.dispose(); }
});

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
  {name: 'a different stream', stream_id: 'someone-else'},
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
