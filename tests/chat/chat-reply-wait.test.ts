import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatState, type Message } from '../../desktop/renderer/chat/models/chat';
import { type Run } from '../../desktop/renderer/shared/models/chat-activity';
import { ChatActivity } from '../../desktop/renderer/shared/components/chat-activity';
import { createChatRuntime } from '../support/scene-runtime';
import { placeReplyActivity, replyBubbles } from '../../desktop/renderer/chat/models/reply-bubbles';
import { sceneItems } from '../../desktop/renderer/chat/models/scenes';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('location', new URL('https://fixture.test/chat.html?scene_id=desktop-test'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function fixture(initial: 'live' | 'queued' | 'empty' | Promise<Response> = 'live') {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let sends = 0;
  let historyRead: (() => Promise<Response>) | undefined;
  let activeRead: (() => Response) | undefined;
  const activity = vi.fn();
  const fetcher = vi.fn(async (input: string) => {
    const path = new URL(input).pathname;
    if (path === '/api/history') return historyRead ? historyRead() : Response.json({ messages: [] });
    if (path === '/api/stream/active') return activeRead ? activeRead() : new Response(null, {status: 204});
    if (path === '/health') return new Response('OK fixture');
    if (path === '/api/chat/stream') {
      if (++sends > 1 || initial === 'queued') return Response.json({queued: true}, {status: 202});
      if (initial instanceof Promise) return initial;
      if (initial === 'empty') return new Response('');
      return new Response(new ReadableStream({start(controller) { stream = controller; }}));
    }
    return Response.json({sbs_enabled: false});
  });
  vi.stubGlobal('fetch', fetcher);
  const state = new ChatState(), runtime = createChatRuntime(state, {onSceneActivity: activity});
  state.subagentReady = true;
  await runtime.start();
  await runtime.send('long task');
  await vi.advanceTimersByTimeAsync(20);
  return { state, runtime, activity, fetcher,
    runs: () => state.items.filter((i): i is Run => i.kind === 'run' && i.sceneId === 'desktop-test'),
    emit(event: string, data: object = {}, scene_id = 'desktop-test') {
      stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify({scene_id, ...data})}\n\n`));
    },
    finishStream() { stream.close(); },
    setHistory(read: () => Promise<Response>) { historyRead = read; },
    setActive(read: () => Response) { activeRead = read; },
    close() { runtime.dispose(); try { stream?.close(); } catch {} },
  };
}

it.each(['idle', 'finished', 'replaced'])('checks the original stream and fresh history before reporting no reply (%s)', async state => {
  const f = await fixture();
  try {
    f.emit('meta', {stream_id: 'original'});
    f.emit('reasoning', {text: 'thinking'});
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.runs()[0].status).toBe('waiting');
    f.emit('meta', {continuation:true});
    f.emit('tool_use', {name:'read', id:'call'});
    f.emit('tool_result', {tool_use_id:'call', content:'ok'});
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    f.fetcher.mockClear();
    if (state !== 'idle') f.setActive(() => Response.json({
      stream_id: state === 'finished' ? 'original' : 'other',
      finished: state === 'finished', origin: 'callback',
      events:[{seq:1,event:'content_block_delta',data:{delta:{text:'unrelated'}}}],
    }));
    f.finishStream();
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/api/stream/active','/api/history']);
    const run = f.runs()[0];
    expect(run).toMatchObject({status:'error', label:'这一轮没有产出回复', waitingForReply:false, replyConfirmed:false});
    expect(f.state.sendWillQueue).toBe(false);
    expect(f.state.items.some(item => item.kind === 'message' && item.text === 'unrelated')).toBe(false);
    const html = renderToStaticMarkup(createElement(ChatActivity,{run,showDetails:false}));
    expect(html).toContain('已执行的工具操作不会回滚');
    expect(html).not.toContain('最终回复待确认');
    f.setHistory(async () => Response.json({messages:[{seq:1,role:'being',from:'final',content:'late answer',scene_id:'desktop-test'}]}));
    await f.runtime.refreshHistory();
    expect(run).toMatchObject({status:'done',replyConfirmed:true,hint:''});
    expect(f.fetcher.mock.calls.some(([url]) => new URL(url).pathname === '/api/chat/stream')).toBe(false);
  } finally { f.close(); }
});

it('resumes a running stream at the EOF cursor and keeps its tool log', async () => {
  const f = await fixture();
  try {
    f.emit('meta', {stream_id:'original'});
    f.emit('tool_use', {id:'call',name:'read'});
    f.emit('tool_result', {tool_use_id:'call',content:'report'});
    const stream = {stream_id:'original', scene_id:'desktop-test', origin:'human'};
    f.setActive(() => Response.json({...stream,finished:false,next_seq:3,events:[]}));
    f.finishStream();
    await vi.advanceTimersByTimeAsync(3100);
    expect(f.runs()[0].end).toBeUndefined();
    expect(f.fetcher.mock.calls.some(([url]) => new URL(url).searchParams.get('after') === '2' && new URL(url).pathname === '/api/stream/active')).toBe(true);
    f.setActive(() => Response.json({...stream,finished:true,next_seq:5,events:[
      {seq:3,event:'content_block_delta',data:{delta:{text:'recovered'}}},
      {seq:4,event:'message_stop',data:{}},
    ]}));
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.runs()).toMatchObject([{status:'done', entries:[{result:'report'}]}]);
    expect(f.fetcher.mock.calls.filter(([url])=>new URL(url).pathname==='/api/chat/stream')).toHaveLength(1);
  } finally { f.close(); }
});

it('reads history again after a pre-EOF request returns an empty page', async () => {
  const f = await fixture();
  let finish!: () => void;
  try {
    f.setHistory(() => new Promise(resolve => {
      finish = () => resolve(Response.json({messages:[]}));
    }));
    f.emit('meta', {stream_id:'original'});
    await vi.advanceTimersByTimeAsync(20);
    f.finishStream();
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.runs()[0].status).toBe('waiting');
    f.setHistory(async () => Response.json({messages:[
      {seq:1,role:'being',from:'final',content:'final answer',scene_id:'desktop-test'},
    ]}));
    finish();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0]).toMatchObject({status:'done',replyConfirmed:true});
  } finally { f.close(); }
});

it('keeps reading past a message stop and the wait deadline while Heart confirms the same stream', async () => {
  const f = await fixture();
  try {
    f.setActive(() => Response.json({stream_id:'original',finished:false,next_seq:2,events:[]}));
    f.emit('meta', {stream_id:'original'});
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(301000);
    expect(f.runs()[0].end).toBeUndefined();
    f.emit('meta', {continuation:true});
    f.emit('content_block_delta', {delta:{text:'answer'}});
    f.emit('message_stop');
    f.finishStream();
    f.setActive(() => new Response(null,{status:204}));
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()).toMatchObject([{status:'done',replyConfirmed:true}]);
  } finally { f.close(); }
});

it('does not treat a failed history read or a partial page as proof of an empty reply', async () => {
  const f = await fixture();
  try {
    const scene_id = 'desktop-test';
    f.emit('meta', {stream_id:'original'});
    await vi.advanceTimersByTimeAsync(20);
    f.setHistory(async () => Response.json({messages:[{seq:1,role:'user',content:'long task',scene_id}]}));
    await f.runtime.refreshHistory();
    let reads = 0;
    f.setHistory(async () => ++reads === 1 ? Response.json({messages:[{seq:2,role:'being',from:'partial',content:'working',scene_id}]}) : new Response(null,{status:503}));
    f.finishStream();
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.runs()[0]).toMatchObject({status:'waiting',replyWait:{history:{failed:true}}});
    f.setHistory(async () => Response.json({messages:[{seq:3,role:'being',from:'final',content:'report',scene_id}]}));
    await vi.advanceTimersByTimeAsync(4100);
    expect(f.runs()[0]).toMatchObject({status:'done',replyConfirmed:true});
  } finally { f.close(); }
});

const cutoff = '工具循环已断开：portal_work 用同样参数失败了 4 次。这一轮之后不再执行工具，请直接回应。';

it('ends an unanswered Work loop cutoff on EOF and reconciles a late answer on refresh', async () => {
  const f = await fixture();
  try {
    f.emit('tool_use', {id:'g', name:'portal_work', input:{operation:'goal.create'}});
    f.emit('tool_result', {tool_use_id:'g', is_error:true, content:cutoff});
    f.emit('reasoning', {text:'checking'});
    f.finishStream();
    await vi.advanceTimersByTimeAsync(100);
    const run = f.runs()[0];
    expect(run).toMatchObject({status:'error', outcome:'error', replyConfirmed:false, waitingForReply:false});
    expect(f.state.sendWillQueue).toBe(false);
    for (const showDetails of [true,false]) {
      const html = renderToStaticMarkup(createElement(ChatActivity,{run,showDetails}));
      expect(html).toContain('事项工具连续失败');
      expect(html).toContain('避免重复派发');
      expect(html).not.toContain('最终回复待确认');
    }
    const scene_id='desktop-test';
    const messages = [{seq:1,role:'user',content:'long task',scene_id}];
    f.setHistory(async()=>Response.json({messages}));
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(301000);
    expect(run.status).toBe('error');
    messages.push({seq:2,role:'being',content:'No task created',scene_id});
    await f.runtime.refreshHistory();
    expect(run).toMatchObject({status:'done', replyConfirmed:true, hint:''});
    expect(f.fetcher.mock.calls.filter(([url])=>new URL(url).pathname==='/api/chat/stream')).toHaveLength(1);
  } finally { f.close(); }
});

it('keeps a Work cutoff when an earlier concurrent call finishes afterwards', async () => {
  const f = await fixture();
  try {
    f.emit('tool_use', { id: 'list', name: 'portal_work', input: { operation: 'task.list' } });
    f.emit('tool_use', { id: 'create', name: 'portal_work', input: { operation: 'goal.create' } });
    f.emit('tool_result', { tool_use_id: 'create', is_error: true, content: cutoff });
    f.emit('tool_result', { tool_use_id: 'list', content: '[]' });
    f.finishStream();
    await vi.advanceTimersByTimeAsync(100);
    expect(f.runs()[0]).toMatchObject({ status: 'error', waitingForReply: false });
    expect(f.state.sendWillQueue).toBe(false);
  } finally { f.close(); }
});

it('does not assign an earlier tool cutoff to a newly queued input on the same stream', async () => {
  const f = await fixture();
  try {
    f.emit('tool_use', {id:'previous',name:'portal_work'});
    await vi.advanceTimersByTimeAsync(30);
    await f.runtime.send('next request', null, {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(30);
    f.emit('tool_result',{tool_use_id:'previous',is_error:true,content:cutoff});
    f.finishStream();
    await vi.advanceTimersByTimeAsync(50);
    expect(f.runs().at(-1)).toMatchObject({status:'waiting',waitingForReply:true});
  } finally { f.close(); }
});

it('allows a final explanation following the loop cutoff and a message boundary', async () => {
  const f = await fixture();
  try {
    f.emit('tool_use', {id:'g', name:'portal_work'});
    f.emit('tool_result', {tool_use_id:'g', is_error:true, content:cutoff});
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(30);
    expect(f.runs()[0].status).toBe('waiting');
    f.emit('content_block_delta', {delta:{text:'Missing title'}});
    f.finishStream();
    await vi.advanceTimersByTimeAsync(30);
    expect(f.runs()[0]).toMatchObject({status:'done', replyConfirmed:true});
  } finally { f.close(); }
});

it.each([
  ['portal_work',true,'invalid_parameter'],
  ['portal_work',false,cutoff],
  ['read_file',true,cutoff],
] as const)('does not infer a cutoff from a normal result of %s',async(name,is_error,content)=>{
  const f=await fixture();
  try {
    f.emit('tool_use',{id:'g',name});
    f.emit('tool_result',{tool_use_id:'g',is_error,content});
    f.finishStream();
    await vi.advanceTimersByTimeAsync(30);
    expect(f.runs()[0].status).toBe('waiting');
  } finally { f.close(); }
});

it.each(['interrupted', 'superseded'])('ends an empty SSE wait when history confirms the breath was %s', async reason => {
  const f = await fixture('empty');
  try {
    const run = f.runs()[0];
    expect(run).toMatchObject({status:'waiting', replyWait:{boundary:'sse-eof'}});
    const scene_id = 'desktop-test';
    const rows = [
      {seq:1, role:'user', content:'long task', scene_id},
      {seq:2, role:'being', from:'partial', content:'partial', scene_id},
      {seq:3, role:'system', type:'marker', content:'[breath ' + reason + ']', scene_id},
    ];
    f.setHistory(async () => Response.json({messages:rows}));
    await vi.advanceTimersByTimeAsync(2100);
    expect(run).toMatchObject({status:'stopped', outcome:'stopped', waitingForReply:false});
    expect(run.replyWait).toBeUndefined();
    expect(f.activity.mock.lastCall?.[0][scene_id]).toBe('stopped');
    expect(f.state.sendWillQueue).toBe(false);
    expect(sceneItems(f.state.items, 'current', f.state.currentScene).some(i => i.kind === 'separator' && i.marker)).toBe(false);
    await f.runtime.send('next question');
    await vi.advanceTimersByTimeAsync(20);
    rows.push({seq:4,role:'user',content:'next question',scene_id}, {seq:5,role:'being',content:'new answer',scene_id});
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(301000);
    expect(f.runs().map(r => r.status)).toEqual(['stopped', 'done']);
    expect(f.fetcher.mock.calls.some(([url]) => new URL(url).pathname === '/api/stop')).toBe(false);
  } finally { f.close(); }
});

it('does not stop a pending reply for old markers, another room, or a yield', async () => {
  const f = await fixture('queued');
  try {
    const scene_id = 'desktop-test';
    const marker = {role:'system', type:'marker', content:'[breath interrupted]', scene_id};
    f.setHistory(async () => Response.json({messages:[
      {...marker, seq:1},
      {seq:2, role:'user', content:'long task', scene_id},
      {...marker, seq:3, scene_id:'other'},
      {...marker, seq:4, content:'[breath yielded]'},
    ]}));
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.runs()[0]).toMatchObject({status:'queued', waitingForReply:true});
  } finally { f.close(); }
});

it('keeps activity anchored above the first commentary across tools, later speech and completion', async () => {
  const f = await fixture();
  try {
    f.emit('content_block_delta', {delta: {text: '先核对材料。'}});
    await vi.advanceTimersByTimeAsync(50);
    const run = f.runs()[0];
    const firstId = run.progressMessageId;
    expect(f.state.items.find(item => item.id === firstId)).toMatchObject({role: 'being'});
    for (const text of ['材料已核对，继续检查。', '检查完成。']) {
      f.emit('tool_use', {id: text, name: 'read_file', input: {path: '/tmp/fixture.txt'}});
      f.emit('tool_result', {toolCallId: text, content: 'ok'});
      f.emit('content_block_delta', {delta: {text}});
      await vi.advanceTimersByTimeAsync(50);
      expect(run.progressMessageId).toBe(firstId);
      const timeline = placeReplyActivity(replyBubbles(f.state.items));
      expect(timeline.findIndex(item => item.id === run.id)).toBeLessThan(timeline.findIndex(item => item.id === firstId));
    }
    f.emit('message_stop');
    f.finishStream();
    await vi.advanceTimersByTimeAsync(50);
    expect(run).toMatchObject({status: 'done', progressMessageId: firstId});
  } finally { f.close(); }
});

it('resumes a server-queued input and keeps a long task active, then waits afresh for its final reply', async () => {
  const f = await fixture();
  try {
    f.emit('reasoning', {text: 'started'});
    await vi.advanceTimersByTimeAsync(20);
    await f.runtime.send('follow-up accepted into the live stream', null, {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0]).toMatchObject({status: 'queued', waitingForReply: true});
    expect(f.activity.mock.lastCall?.[0]['desktop-test']).toBe('queued');
    for (let i = 0; i < 22; i++) {
      f.emit('tool_use', {name: 'portal_exec', input: {command: 'fixture'}});
      await vi.advanceTimersByTimeAsync(20);
      expect(f.runs()[0].status).toBe('working');
      f.emit('tool_result', {is_error: i === 0, content: i === 0 ? 'failed command' : 'ok'});
      await vi.advanceTimersByTimeAsync(30000);
    }
    expect(f.runs()).toHaveLength(1);
    expect(f.runs()[0]).toMatchObject({status: 'thinking', waitingForReply: false});
    expect(f.runs()[0].end).toBeUndefined();
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0]).toMatchObject({status: 'waiting', label: '等待接续回复'});
    await vi.advanceTimersByTimeAsync(240000);
    expect(f.runs()[0].end).toBeUndefined();
    f.emit('content_block_delta', {delta: {text: 'final answer'}});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0].status).toBe('replying');
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0]).toMatchObject({status: 'done', outcome: 'done', label: '已回复'});
    expect(f.runs()[0].entries.filter(e => e.error)).toHaveLength(1);
  } finally { f.close(); }
});

it('ignores an overdue history check that completes after tool progress cancelled the wait', async () => {
  const f = await fixture();
  let finishRead: (() => void) | undefined;
  try {
    await f.runtime.send('queued follow-up', null, {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    f.setHistory(() => new Promise(resolve => { finishRead = () => resolve(Response.json({messages: []})); }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(finishRead).toBeTypeOf('function');
    await vi.advanceTimersByTimeAsync(298000);
    f.emit('tool_use', {name: 'portal_exec', input: {}});
    await vi.advanceTimersByTimeAsync(20);
    finishRead!();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0]).toMatchObject({status: 'working', waitingForReply: false});
    expect(f.runs()[0].end).toBeUndefined();
  } finally { finishRead?.(); f.close(); }
});

it('keeps a 202 pending until the idle timeout without stopping the server', async () => {
  const f = await fixture('queued');
  try {
    expect(f.runs()[0].status).toBe('queued');
    await vi.advanceTimersByTimeAsync(300100);
    expect(f.runs()[0]).toMatchObject({status: 'timeout', outcome: 'timeout', label: '等待超时，结果待确认'});
    expect(f.runs()[0].replyWait).toMatchObject({httpStatus: 202,
      active: {status: 204, state: 'idle'}, history: {failed: false}});
    expect(f.runs()[0].replyWait?.boundary).toBeUndefined();
    expect(f.runs()[0].replyWait?.lastEvent).toBeUndefined();
    expect(f.activity.mock.lastCall?.[0]['desktop-test']).toBe('timeout');
    expect(f.fetcher.mock.calls.some(([url]) => new URL(url).pathname === '/api/stop')).toBe(false);
  } finally { f.close(); }
});

it('does not let another scene or empty deltas extend the current wait, and preserves unknown tool results', async () => {
  const f = await fixture();
  try {
    f.emit('tool_use', {name: 'portal_exec', input: {}});
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0].entries.find(e => e.type === 'tool')?.done).not.toBe(true);
    for (let i = 0; i < 10; i++) {
      f.emit('content_block_delta', {delta: {text: ''}});
      f.emit('reasoning', {text: ''});
      f.emit('tool_use', {name: 'other_tool'}, 'other-scene');
      f.emit('tool_result', {is_error: false, content: 'ok'}, 'other-scene');
      await vi.advanceTimersByTimeAsync(30000);
    }
    expect(f.runs()[0].status).toBe('timeout');
    expect(f.runs()[0].replyWait).toMatchObject({boundary: 'message-stop', lastEvent: {type: 'tool_use', source: 'sse'}});
    const html = renderToStaticMarkup(createElement(ChatActivity, {run: f.runs()[0]}));
    expect(html).not.toContain('结果未确认');
    expect(html).not.toContain('class="run-entry"');
  } finally { f.close(); }
});

it('reports the last tool result, EOF and failed recovery checks for the same reply without logging content', async () => {
  const f = await fixture();
  try {
    f.setActive(() => new Response('upstream busy', {status: 503}));
    f.setHistory(async () => new Response('history unavailable', {status: 502}));
    f.emit('meta', {stream_id: 'fixture-stream'});
    f.emit('reasoning', {text: 'private reasoning text'});
    f.emit('tool_use', {id: 'tool-1', name: 'portal_exec', input: {command: 'private tool argument'}});
    f.emit('tool_result', {tool_use_id: 'tool-1', is_error: true, content: 'private tool result'});
    f.finishStream();
    await vi.advanceTimersByTimeAsync(2100);
    const run = f.runs()[0];
    const expected = {httpStatus: 200, boundary: 'sse-eof', lastEvent: {type: 'tool_result', source: 'sse'},
      active: {status: 503, state: 'unavailable'}, history: {failed: true}};
    expect(run).toMatchObject({status: 'waiting', replyWait: expected});
    const waiting = renderToStaticMarkup(createElement(ChatActivity, {run, showDetails: false}));
    expect(waiting).toContain('已读到 SSE 响应末尾，最终回复待确认。');
    expect(waiting).not.toContain('请刷新会话。');
    await vi.advanceTimersByTimeAsync(298000);
    expect(run).toMatchObject({status: 'timeout', replyWait: expected});
    expect(run.hint).toContain('请刷新会话。');
    expect(renderToStaticMarkup(createElement(ChatActivity, {run, showDetails: false}))).toContain('请刷新会话。');
    const logs = vi.mocked(console.info).mock.calls;
    const wait = logs.filter(([tag]) => tag === '[chat-reply-wait]').map(([, line]) => JSON.parse(line));
    expect(wait.at(-1)).toMatchObject({...expected, event: 'timeout', timeoutReason: 'deadline',
      sceneId: 'desktop-test', streamId: 'fixture-stream', runId: run.id, toolCount: 1});
    expect(JSON.stringify(logs)).not.toMatch(/private |upstream busy|history unavailable/);
  } finally { f.close(); }
});

it('cancels the initial 202 wait when replay discovers progress and accepts a reply after five minutes', async () => {
  const f = await fixture('queued');
  let seq = 0;
  let events: object[] = [];
  try {
    f.setActive(() => Response.json({stream_id: 'queued-stream', scene_id: 'desktop-test', origin: 'human',
      finished: false, next_seq: seq += events.length, events: events.splice(0)}));
    events.push({event: 'tool_use', data: {scene_id: 'desktop-test', name: 'portal_exec', input: {}}});
    await f.runtime.refreshOnRegainedAttention();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()[0].status).toBe('working');
    for (let i = 0; i < 12; i++) {
      events.push({event: 'tool_result', data: {scene_id: 'desktop-test', is_error: false, content: 'ok'}},
        {event: 'tool_use', data: {scene_id: 'desktop-test', name: 'portal_exec', input: {}}});
      await vi.advanceTimersByTimeAsync(30000);
    }
    expect(f.runs()[0].end).toBeUndefined();
    events.push({event: 'content_block_delta', data: {scene_id: 'desktop-test', delta: {text: 'completed'}}},
      {event: 'message_stop', data: {scene_id: 'desktop-test'}});
    await vi.advanceTimersByTimeAsync(30000);
    expect(f.runs()[0]).toMatchObject({status: 'done', outcome: 'done'});
  } finally { f.close(); }
});

it('shows the waiting timeout without tool alerts in the collapsed activity summary', () => {
  const run: Run = {kind: 'run', id: 'r', start: 1, end: 664001, status: 'timeout', outcome: 'timeout',
    label: '等待超时，结果待确认', hint: '后台任务可能仍在运行', arg: '',
    entries: [{type: 'tool', done: true}, {type: 'tool', done: true, error: true}, {type: 'tool'}]};
  const html = renderToStaticMarkup(createElement(ChatActivity, {run}));
  const summary = html.split('</summary>')[0];
  expect(summary).toContain('data-status="timeout"');
  expect(summary).not.toContain('class="run-entry"');
  expect(summary).not.toContain('1 次工具调用失败');
  expect(summary).not.toContain('结果未确认');
  expect(summary).not.toContain('含失败项');
});

it.each(['human', 'beating'])('discovers a queued reply in a %s stream without focus or reconnect', async origin => {
  const f = await fixture('queued');
  try {
    // The original SBS stream can keep its global identity after yielding.
    const scene = origin === 'beating' ? {} : {scene_id: 'desktop-test'};
    f.setActive(() => Response.json({stream_id: 'yielded-stream', ...scene, origin,
      finished: false, next_seq: 3, events: [
        {seq: 1, event: 'content_block_delta', data: {scene_id: 'desktop-test', delta: {text: 'reply after yield'}}},
        {seq: 2, event: 'message_stop', data: {scene_id: 'desktop-test'}},
      ]}));
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.state.items.filter(i => i.kind === 'message' && i.text === 'reply after yield')).toHaveLength(1);
    expect(f.runs()[0]).toMatchObject({status: 'done', outcome: 'done'});
  } finally { f.close(); }
});

it('does not settle a retry with delayed old history or a persisted yielded partial', async () => {
  const f = await fixture('queued');
  try {
    const old = new Date(Date.now() - 7 * 60 * 1000).toISOString();
    const now = new Date().toISOString();
    f.setHistory(async () => Response.json({messages: [
      {seq: 1, role: 'being', content: 'old reply', scene_id: 'desktop-test', at: old},
      {seq: 2, role: 'being', content: 'yielded partial', from: 'partial', scene_id: 'desktop-test', at: now},
      {seq: 3, from: 'system', type: 'marker', content: '[breath yielded]', at: old},
    ]}));
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.runs()[0]).toMatchObject({status: 'queued', waitingForReply: true});
    const request = f.state.items.find(i => i.kind === 'message' && i.role === 'user' && i.text === 'long task');
    expect(request).toBeDefined();
    expect(f.runs()[0].progressMessageId).toBe(request?.id);
    expect(f.state.items.filter(i => i.kind === 'separator' && !i.marker)).toHaveLength(0);
    // A delayed marker's old timestamp must not override durable seq order.
    // The unconfirmed user bubble remains intact until its own history arrives.
    expect(f.state.items.flatMap(i => 'historySeq' in i && i.historySeq ? [i.historySeq] : []))
      .toEqual([1, 2, 3]);
    f.setHistory(async () => Response.json({messages: [
      {seq: 4, role: 'being', content: 'final reply', from: 'final', scene_id: 'desktop-test', at: new Date().toISOString()},
    ]}));
    await vi.advanceTimersByTimeAsync(4100);
    const answer = f.state.items.find(i => i.kind === 'message' && i.historySeq === 4);
    expect(answer).toBeDefined();
    expect(f.runs()[0]).toMatchObject({status: 'done', outcome: 'done', progressMessageId: answer?.id});
  } finally { f.close(); }
});

it('does not count the shared replay reader as another busy scene when sending to the only active scene', async () => {
  const posts = vi.fn();
  vi.stubGlobal('fetch', async (input: string) => {
    const path = new URL(input).pathname;
    if (path === '/api/history') return Response.json({messages: []});
    if (path === '/health') return new Response('OK fixture');
    if (path === '/api/stream/active') return Response.json({stream_id:'shared-reader',origin:'human',finished:false,next_seq:2,
      events:[{seq:1,event:'reasoning',data:{scene_id:'scene-b',text:'B is working'}}]});
    if (path === '/api/chat/stream') { posts(); return Response.json({queued:true},{status:202}); }
    return Response.json({sbs_enabled:false});
  });
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await runtime.start();
    await vi.advanceTimersByTimeAsync(20);
    await runtime.selectScene({sceneId:'scene-b',strict:true});
    await runtime.send('interrupt B', null, {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    expect(posts).toHaveBeenCalledTimes(1);
    expect(state.items.some(i => i.kind === 'message' && i.queued)).toBe(false);
  } finally { runtime.dispose(); }
});

it('keeps a replacement stream active when the first POST is still awaiting headers', async () => {
  let replacement!: ReadableStreamDefaultController<Uint8Array>;
  let posts = 0;
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === '/api/history') return Response.json({messages:[]});
    if (path === '/api/stream/active') return new Response(null, {status:204});
    if (path === '/health') return new Response('OK fixture');
    if (path === '/api/chat/stream') {
      if (++posts === 1) return new Promise((_, reject) =>
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
      return new Response(new ReadableStream({start(controller) { replacement = controller; }}));
    }
    return Response.json({sbs_enabled:false});
  });
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await runtime.start();
    await runtime.send('first');
    await vi.advanceTimersByTimeAsync(20);
    await runtime.send('replacement', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    expect(state.streaming).toBe(true);
    replacement.enqueue(new TextEncoder().encode('event: content_block_delta\ndata: {"delta":{"text":"new answer"}}\n\n'));
    replacement.close();
    await vi.advanceTimersByTimeAsync(20);
    expect(state.items.filter(i => i.kind === 'run')).toMatchObject([
      {status:'stopped'}, {status:'done', replyConfirmed:true},
    ]);
  } finally { runtime.dispose(); }
});

it.each(['before', 'during'])('retires the unanswered run when EOF arrives %s the interrupt request', async order => {
  const f = await fixture();
  try {
    f.emit('reasoning', {text:'previous reasoning'});
    await vi.advanceTimersByTimeAsync(20);
    const oldRun = f.runs()[0];
    const original = f.fetcher.getMockImplementation()!;
    let accept!: (response: Response) => void;
    f.fetcher.mockImplementation(input => new URL(input).pathname === '/api/chat/stream'
      ? new Promise<Response>(resolve => { accept = resolve; }) : original(input));
    if (order === 'before') {
      f.finishStream();
      await vi.advanceTimersByTimeAsync(20);
    }
    await f.runtime.send('replacement', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(0);
    if (order === 'during') {
      f.finishStream();
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(oldRun.status).toBe('waiting');
    accept(new Response('event: content_block_delta\ndata: {"delta":{"text":"new answer"}}\n\nevent: message_stop\ndata: {}\n\n'));
    await vi.advanceTimersByTimeAsync(20);
    expect(oldRun).toMatchObject({status:'stopped', waitingForReply:false, entries:[{text:'previous reasoning'}]});
    expect(oldRun.replyWait).toBeUndefined();
    expect(f.runs()[1]).toMatchObject({status:'done', replyConfirmed:true, entries:[]});
    expect(f.activity.mock.lastCall?.[0]['desktop-test']).toBe('done');
  } finally { f.close(); }
});

// Live capture: the old final/stop arrived 9ms before the interrupt POST's 200.
it('keeps the completed run with its reply when an interrupt races a new stream', async () => {
  const f = await fixture();
  try {
    f.emit('content_block_delta', {delta:{text:'上一轮答复'}});
    await vi.advanceTimersByTimeAsync(20);
    const oldRun = f.runs()[0];
    const original = f.fetcher.getMockImplementation()!;
    let accept!: (response: Response) => void;
    f.fetcher.mockImplementation(input => new URL(input).pathname === '/api/chat/stream'
      ? new Promise<Response>(resolve => { accept = resolve; }) : original(input));
    const sending = f.runtime.send('新的问题', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(0);
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    const user = f.state.items.find(item => item.kind === 'message' && item.text === '新的问题')!;
    expect(oldRun).toMatchObject({status:'done'});
    expect(f.state.items.indexOf(oldRun)).toBeLessThan(f.state.items.indexOf(user));
    accept(new Response('event: reasoning\ndata: {"text":"正在处理新问题"}\n\nevent: message_stop\ndata: {}\n\n'));
    await sending;
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs()).toHaveLength(2);
    expect(f.state.items.indexOf(f.runs()[1])).toBeGreaterThan(f.state.items.indexOf(user));
    expect(f.runs()[1].label).toBe('等待接续回复');
  } finally { f.close(); }
});

it('projects one status into the transcript and scene list without changing reply content', async () => {
  const f = await fixture();
  const check = (status: string) => {
    expect(f.runs().at(-1)?.status).toBe(status);
    expect(f.activity.mock.lastCall?.[0]['desktop-test']).toBe(status);
  };
  try {
    f.emit('reasoning', {text:'检查中'});
    await vi.advanceTimersByTimeAsync(20);
    check('thinking');
    f.emit('tool_use', {name:'read_file', id:'read-1', input:{}});
    await vi.advanceTimersByTimeAsync(20);
    check('working');
    f.emit('tool_result', {name:'read_file', tool_use_id:'read-1', is_error:true, content:'missing file'});
    await vi.advanceTimersByTimeAsync(20);
    check('thinking'); // A failed tool is not a failed turn.
    await f.runtime.send('补充问题', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    check('queued');
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    check('waiting');
    f.emit('meta', {continuation:true});
    f.emit('content_block_delta', {delta:{text:''}});
    await vi.advanceTimersByTimeAsync(20);
    check('waiting'); // Transport markers alone are not model progress.
    f.emit('content_block_delta', {delta:{text:'完整答复'}});
    await vi.advanceTimersByTimeAsync(20);
    check('replying');
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    check('done');
    const order = f.state.items.map(item => item.id);
    const replies = f.state.items.filter((item): item is Message => item.kind === 'message' && item.role === 'being');
    expect(replies.map(item => item.text)).toEqual(['完整答复']);
    expect(f.runs().at(-1)?.replyConfirmed).toBe(true);
    f.runs().at(-1)!.label = 'Translated completion label';
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(20);
    check('done');
    expect(f.state.items.map(item => item.id)).toEqual(order);
    expect(f.state.items.filter(item => item.kind === 'message' && item.role === 'being')).toEqual(replies);
  } finally { f.close(); }
});


it('keeps activity above the reply and starts the next turn without the previous text phase', async () => {
  const f = await fixture();
  try {
    const firstRun = f.runs()[0];
    const runIndex = f.state.items.indexOf(firstRun);
    f.emit('content_block_delta', {delta:{text:'first reply'}});
    await vi.advanceTimersByTimeAsync(20);
    expect(f.state.items.indexOf(firstRun)).toBe(runIndex);
    const reply = f.state.items.find(item => item.kind === 'message' && item.role === 'being');
    expect(runIndex).toBeLessThan(f.state.items.indexOf(reply!));
    f.emit('message_stop');
    f.finishStream();
    await vi.advanceTimersByTimeAsync(20);
    const original = f.fetcher.getMockImplementation()!;
    let accept!: (response: Response) => void;
    f.fetcher.mockImplementation(input => new URL(input).pathname === '/api/chat/stream'
      ? new Promise<Response>(resolve => { accept = resolve; }) : original(input));
    const sending = f.runtime.send('next turn');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs().at(-1)?.status).toBe('thinking');
    expect(f.activity.mock.lastCall?.[0]['desktop-test']).toBe('thinking');
    accept(Response.json({queued:true}, {status:202}));
    await sending;
  } finally { f.close(); }
});

it('keeps a queued follow-up pending when the first answer arrives during submission', async () => {
  const f = await fixture();
  try {
    const original = f.fetcher.getMockImplementation()!;
    let accept!: (response: Response) => void;
    f.fetcher.mockImplementation(input => new URL(input).pathname === '/api/chat/stream'
      ? new Promise<Response>(resolve => { accept = resolve; }) : original(input));
    await f.runtime.send('second question', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(0);
    f.emit('content_block_delta', {delta:{text:'first answer'}});
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    accept(new Response(null, {status:202}));
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.runs().map(run => run.status)).toEqual(['done', 'queued']);
    f.emit('meta', {continuation:true});
    f.emit('content_block_delta', {delta:{text:'second answer'}});
    f.emit('message_stop');
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs().map(run => run.status)).toEqual(['done', 'done']);
    expect(f.state.items.find(item => item.id === f.runs()[1].progressMessageId)).toMatchObject({text:'second answer'});
  } finally { f.close(); }
});

it.each([200, 202])('ignores a late %i from an older interrupt after the replacement has answered', async status => {
  const f = await fixture();
  try {
    const original = f.fetcher.getMockImplementation()!;
    const receipts: ((response: Response) => void)[] = [];
    f.fetcher.mockImplementation(input => new URL(input).pathname === '/api/chat/stream'
      ? new Promise<Response>(resolve => receipts.push(resolve)) : original(input));
    await f.runtime.send('first change', [], {mode:'interrupt'});
    await f.runtime.send('second change', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(0);
    receipts[1](new Response('event: content_block_delta\ndata: {"delta":{"text":"latest answer"}}\n\n'));
    await vi.advanceTimersByTimeAsync(20);
    receipts[0](new Response('event: content_block_delta\ndata: {"delta":{"text":"obsolete answer"}}\n\n', {status}));
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs().map(run => run.status)).toEqual(['stopped', 'done']);
    expect(f.state.items.filter(i => i.kind === 'message' && i.role === 'being')).toMatchObject([{text:'latest answer'}]);
    expect(f.state.sendWillQueue).toBe(false);
  } finally { f.close(); }
});

it('does not credit another persisted turn with answering the unanswered interrupted question', async () => {
  const f = await fixture('empty');
  try {
    await vi.advanceTimersByTimeAsync(2100);
    expect(f.runs()[0].status).toBe('error');
    const scene_id = 'desktop-test';
    f.setHistory(async () => Response.json({messages:[
      {seq:1, role:'user', content:'long task', scene_id},
      {seq:2, role:'system', type:'marker', content:'[breath interrupted]', scene_id},
      {seq:3, role:'user', content:'other question', scene_id},
      {seq:4, role:'being', content:'other answer', scene_id},
    ]}));
    await f.runtime.refreshHistory();
    expect(f.runs()[0]).toMatchObject({status:'stopped', stopHistorySeq:2});
    expect(f.runs()[0].replyWait).toBeUndefined();
  } finally { f.close(); }
});

it.each(['202', 'timeout'])('a delayed initial %s cannot displace a queued follow-up', async result => {
  let accept!: (response:Response) => void;
  let reject!: (error: Error) => void;
  const f = await fixture(new Promise<Response>((resolve, fail) => { accept = resolve; reject = fail; }));
  try {
    await f.runtime.send('follow up', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    if (result === 'timeout') reject(new DOMException('expired', 'TimeoutError'));
    else accept(new Response(null, {status:202}));
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs().at(-1)?.status).toBe('queued');
    const scene_id = 'desktop-test';
    f.setHistory(async () => Response.json({messages:[
      {seq:1,role:'user',content:'long task',scene_id},
      {seq:2,role:'system',type:'marker',content:'[breath interrupted]',scene_id},
      {seq:3,role:'user',content:'follow up',scene_id},
      {seq:4,role:'being',content:'follow-up answer',scene_id},
    ]}));
    await f.runtime.refreshHistory();
    expect(f.runs().at(-1)).toMatchObject({status:'done',replyConfirmed:true});
    expect(f.state.sendWillQueue).toBe(false);
  } finally { f.close(); }
});

it('keeps the replacement reader when an earlier HTTP error body finishes late', async () => {
  let finishError!: () => void;
  const f = await fixture(Promise.resolve(new Response(new ReadableStream({start(controller) {
    finishError = () => controller.close();
  }}), {status:400})));
  try {
    const original = f.fetcher.getMockImplementation()!;
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    f.fetcher.mockImplementation(input => new URL(input).pathname === '/api/chat/stream'
      ? Promise.resolve(new Response(new ReadableStream({start(controller) { stream = controller; }}))) : original(input));
    await f.runtime.send('replacement', [], {mode:'interrupt'});
    await vi.advanceTimersByTimeAsync(20);
    finishError();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs().at(-1)?.status).toBe('thinking');
    stream.enqueue(new TextEncoder().encode('event: content_block_delta\ndata: {"delta":{"text":"new answer"}}\n\n'));
    stream.close();
    await vi.advanceTimersByTimeAsync(20);
    expect(f.runs().at(-1)).toMatchObject({status:'done',replyConfirmed:true});
  } finally { f.close(); }
});
