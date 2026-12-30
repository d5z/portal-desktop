import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sceneItems } from "../../desktop/renderer/chat/models/scenes";
import { placeReplyActivity, replyBubbles } from "../../desktop/renderer/chat/models/reply-bubbles";
import { ChatState, type Message } from "../../desktop/renderer/chat/models/chat";
import { createChatRuntime } from "../support/scene-runtime";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("stream progress and persisted replies", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-10-09T06:49:00Z");
    vi.stubGlobal("location", new URL("https://fixture.test/chat.html?scene_id=desktop-test"));
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 16));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  });

  function fixture() {
    const history: any[] = [];
    let active: any = null;
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/api/history") return Response.json({ messages: history.filter(m => m.seq > Number(url.searchParams.get("after") || 0)) });
      if (url.pathname === "/api/stream/active") return active ? Response.json(active) : new Response(null, { status: 204 });
      if (url.pathname === "/health") return new Response("OK fixture");
      if (url.pathname === "/api/chat/stream" && stream) return Response.json({ queued: true }, { status: 202 });
      if (url.pathname === "/api/chat/stream") return new Response(new ReadableStream({ start(controller) { stream = controller; } }));
      return Response.json({ sbs_enabled: false });
    }));
    const state = new ChatState(), runtime = createChatRuntime(state);
    return { state, runtime, history,
      setActive: (value: any) => { active = value; },
      raw: (text: string) => stream.enqueue(new TextEncoder().encode(text)),
      event: (event: string, data: object) => stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify({ scene_id: "desktop-test", ...data })}\n\n`)),
      close: () => stream.close(),
      replies: () => state.items.filter((item): item is Message => item.kind === "message" && item.role === "being"),
    };
  }

  it.each(['history-first', 'thinking-first', 'text-first'])('keeps remote questions above replay activity (%s)', async order => {
    const f = fixture();
    const scene_id = 'desktop-test';
    const question = { seq: 1, role: 'user', scene_id, content: 'remote question' };
    if (order === 'history-first') f.history.push(question);
    try {
      await f.runtime.start();
      const events = [{ event: 'thinking', seq: 1, data: { scene_id, text: 'thinking' } },
        ...(order === 'text-first' ? [{ event: 'content_block_delta', seq: 2, data: { scene_id, delta: { text: 'answer' } } }] : [])];
      f.setActive({ stream_id: 'other-device', scene_id, origin: 'human', finished: false, events, next_seq: events.length + 1 });
      await vi.advanceTimersByTimeAsync(10000);
      if (order !== 'history-first') {
        f.history.push(question);
        await f.runtime.refreshHistory();
      }
      const timeline = placeReplyActivity(replyBubbles(f.state.items));
      expect(timeline.slice(0, 2)).toMatchObject([{ role: 'user', text: question.content }, { kind: 'run' }]);
      if (order === 'text-first') expect(timeline[2]).toMatchObject({ role: 'being', text: 'answer' });
    } finally { f.runtime.dispose(); }
  });

  it('joins a saved answer that arrives before the first delta without stealing a previous identical reply', async () => {
    const f = fixture();
    const scene_id = 'desktop-test';
    f.history.push({ seq: 1, role: 'being', scene_id, content: 'same answer' });
    try {
      await f.runtime.start();
      await f.runtime.send('next question');
      await vi.advanceTimersByTimeAsync(0);
      f.history.push(
        { seq: 2, role: 'user', scene_id, content: 'next question' },
        { seq: 3, role: 'being', scene_id, content: 'same answer' },
      );
      await f.runtime.refreshHistory();
      expect(f.replies().map(m => m.historySeq)).toEqual([1, 3]);
      f.event('content_block_delta', { delta: { text: 'same answer' } });
      f.event('message_stop', {});
      f.close();
      await vi.advanceTimersByTimeAsync(50);
      expect(f.replies().map(m => m.historySeq)).toEqual([1, 3]);
    } finally { f.runtime.dispose(); }
  });

  it('keeps an empty history reply visible as an error and refetches its seq below the sync cursor', async () => {
    const f = fixture();
    f.history.push({ seq: 1, role: 'assistant', content: '', scene_id: 'desktop-test' });
    try {
      await f.runtime.start();
      expect(f.replies()).toMatchObject([{ historySeq: 1, text: '', historyContentError: true }]);
      f.history[0].content = 'recovered reply';
      expect(await f.runtime.loadHistoryTarget(1, 'desktop-test', true)).toBe(true);
      expect(f.replies()).toMatchObject([{ historySeq: 1, text: 'recovered reply', historyContentError: false }]);
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/history?after=0&limit=1'))).toBe(true);
      f.runtime.revealHistory([{ ...f.history[0], content: '' }]);
      expect(f.replies()).toMatchObject([{ historySeq: 1, text: 'recovered reply', historyContentError: false }]);
      f.history.push({ seq: 2, role: 'assistant', content: '  ', scene_id: 'desktop-test' });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(2);
      expect(f.replies()[1]).toMatchObject({ historySeq: 2, text: '', historyContentError: true });
    } finally { f.runtime.dispose(); }
  });

  it.each(['live', 'replay', 'routed'])('shows consecutive duplicate model errors once through %s', async transport => {
    const f = fixture();
    const error = {message:'LLM API error 429 Too Many Requests: Rate exceeded.'};
    const errors = () => f.state.items.filter((item): item is Message => item.kind === 'message' && item.role === 'system');
    try {
      await f.runtime.start();
      if (transport !== 'replay') {
        await f.runtime.send('test rate limit');
        await vi.advanceTimersByTimeAsync(0);
        f.event('meta',{stream_id:'rate-limited'});
        const scene = transport === 'routed' ? {scene_id:'other-scene'} : {};
        f.event('error',{...error,...scene});f.event('error',{...error,...scene});
        f.close();await vi.advanceTimersByTimeAsync(20);
      } else {
        f.setActive({stream_id:'rate-limited',scene_id:'desktop-test',finished:false,next_seq:3,
          events:[{seq:1,event:'error',data:{scene_id:'desktop-test',...error}},{seq:2,event:'error',data:{scene_id:'desktop-test',...error}}]});
        await vi.advanceTimersByTimeAsync(15000);
      }
      expect(errors()).toHaveLength(1);
      expect(errors()[0]).toMatchObject({text:'⚠ '+error.message});
      if (transport === 'live') {
        const run = f.state.items.find(item => item.kind === 'run');
        expect(run).toMatchObject({outcome:'error',label:expect.stringContaining('模型服务暂时限流（429）')});
        expect(errors()[0].statusRunId).toBe(run?.id);
      }
      if (transport === 'routed') expect(errors()[0]).toMatchObject({sceneId:'other-scene'});
    } finally {f.runtime.dispose();}
  });

  it.each([
    ['Model context window exceeded', 'Model context window exceeded', 'Model context window exceeded'],
    ['LLM API error 429 Too Many Requests', '模型服务暂时限流（429），请稍后重试。', 'LLM API error 429 Too Many Requests'],
    ['LLM API error 401: {"token":"private-token"}', 'LLM API error 401', 'LLM API error 401'],
  ])('shows the failure on a partially streamed answer without exposing a payload (%s)', async (message, label, detail) => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send('stream failure');
      await vi.advanceTimersByTimeAsync(0);
      f.event('content_block_delta', {delta:{text:'partial answer'}});
      f.event('error', {message});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      const run = f.state.items.find(item => item.kind === 'run');
      expect(run).toMatchObject({outcome:'error',label});
      expect(f.state.items.find(item => item.kind === 'message' && item.role === 'system')).toMatchObject({
        text:'⚠ ' + detail, statusMessageId:f.replies()[0].id, statusRunId:run?.id,
      });
    } finally { f.runtime.dispose(); }
  });

  it('keeps distinct errors and the same error from a later stream', async () => {
    const f=fixture();
    const error={scene_id:'desktop-test',message:'rate limited'};
    const errors=()=>f.state.items.filter((item): item is Message=>item.kind==='message'&&item.role==='system');
    try {
      await f.runtime.start();
      f.setActive({stream_id:'first',scene_id:'desktop-test',finished:false,next_seq:4,events:[
        {seq:1,event:'error',data:error},{seq:2,event:'error',data:{...error,message:'different failure'}},{seq:3,event:'error',data:{...error,message:'different failure'}}]});
      await vi.advanceTimersByTimeAsync(10000);
      expect(errors().map(item=>item.text)).toEqual(['⚠ rate limited','⚠ different failure']);
      const repeated={...error,message:'different failure'};
      f.setActive({stream_id:'second',scene_id:'desktop-test',finished:false,next_seq:3,events:[
        {seq:1,event:'error',data:repeated},{seq:2,event:'error',data:repeated}]});
      await vi.advanceTimersByTimeAsync(10000);
      expect(errors().map(item=>item.text)).toEqual(['⚠ rate limited','⚠ different failure','⚠ different failure']);
    } finally {f.runtime.dispose();}
  });

  it('preserves pasted stream JSON in its original user bubble when history catches up', async () => {
    const f = fixture();
    const text = '查看这个 JSON ' + JSON.stringify({
      events: Array.from({ length: 100 }, (_, seq) => ({
        seq, event: 'content_block_delta', data: { delta: { text: '｜DSML｜' } },
      })),
    });
    const content = '【客户端场景与 Portal：测试场景；状态：已连接】\n\n' + text;
    try {
      await f.runtime.start();
      await f.runtime.send(text);
      await vi.advanceTimersByTimeAsync(0);
      const user = f.state.items.find(item => item.kind === 'message' && item.role === 'user');
      expect(user).toMatchObject({ text });
      f.event('content_block_delta', { delta: { text: '收到' } });
      f.event('message_stop', {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      f.history.push(
        { seq: 1, role: 'user', content, scene_id: 'desktop-test' },
        { seq: 2, role: 'assistant', content: '收到', scene_id: 'desktop-test' },
      );
      await f.runtime.refreshHistory();
      expect(f.state.items.filter(item => item.kind === 'message')).toMatchObject([
        { role: 'user', historySeq: 1, text }, { role: 'being', historySeq: 2, text: '收到' },
      ]);
      expect(f.state.items).toContain(user);
    } finally { f.runtime.dispose(); }
  });

  it('does not bind JSON with different string whitespace to the local user bubble', async () => {
    const f = fixture();
    const text = '{"value":"a  b"}';
    try {
      await f.runtime.start();
      await f.runtime.send(text);
      await vi.advanceTimersByTimeAsync(0);
      const user = f.state.items.find(item => item.kind === 'message' && item.role === 'user');
      f.runtime.revealHistory([
        { seq: 1, role: 'user', content: '{"value":"a b"}', scene_id: 'desktop-test' },
        { seq: 2, role: 'user', content: text, scene_id: 'desktop-test' },
      ]);
      expect(user).toMatchObject({ historySeq: 2, text });
      expect(f.state.items.filter(item => item.kind === 'message' && item.role === 'user')).toMatchObject([
        { historySeq: 1, text: '{"value":"a b"}' }, { historySeq: 2, text },
      ]);
      f.close();
    } finally { f.runtime.dispose(); }
  });

  it.each(['live', 'replay'])('does not render split tool markers or enter replying early through %s', async transport => {
    const f = fixture();
    const events: { event: string; data: object; seq: number }[] = [];
    const push = async (event: string, data: object) => {
      if (transport === 'live') {
        f.event(event, data);
        await vi.advanceTimersByTimeAsync(20);
      } else {
        events.push({ event, data: { scene_id: 'desktop-test', ...data }, seq: events.length + 1 });
        f.setActive({ stream_id: 'split-marker', finished: false, events, next_seq: events.length + 1 });
        await vi.advanceTimersByTimeAsync(events.length === 1 ? 10000 : 1000);
      }
    };
    const delta = (text: string) => push('content_block_delta', { delta: { text } });
    const activity = () => f.state.items.filter(item => item.kind === 'run').at(-1)?.status;
    try {
      await f.runtime.start();
      if (transport === 'live') {
        await f.runtime.send('check');
        await vi.advanceTimersByTimeAsync(0);
      }
      await delta('<');
      expect(f.replies()).toHaveLength(0);
      expect(activity()).not.toBe('replying');
      expect(f.state.thinking).toBe(true);
      await delta('｜DSML｜');
      await delta(' calls');
      expect(f.replies()).toHaveLength(0);
      await push('tool_use', { name: 'read_file' });
      expect(activity()).toBe('working');
      await push('tool_result', { name: 'read_file', summary: 'ok' });
      await delta('结果：1 <');
      expect(f.replies()).toMatchObject([{ text: '结果：1' }]);
      await delta(' 2');
      expect(f.replies()).toMatchObject([{ text: '结果：1 < 2' }]);
      expect(activity()).toBe('replying');
      await delta('<');
      await delta('｜DSML｜ calls');
      expect(f.replies()).toMatchObject([{ text: '结果：1 < 2' }]);
      await push('message_stop', {});
      expect(f.replies()).toMatchObject([{ text: '结果：1 < 2', streaming: false }]);
      if (transport === 'live') f.close();
    } finally { f.runtime.dispose(); }
  });

  it('holds a split thinking prefix until the answer arrives and keeps one reply after history sync', async () => {
    const f = fixture();
    const chunks = ['<', 'thi', 'nking>', 'internal', '</thin', 'king>', '\r', '\n\n'];
    const original = chunks.join('') + '收到';
    const delta = async (text: string) => {
      f.event('content_block_delta', { delta: { text } });
      await vi.advanceTimersByTimeAsync(20);
    };
    try {
      await f.runtime.start();
      await f.runtime.send(original);
      await vi.advanceTimersByTimeAsync(0);
      for (const chunk of chunks) {
        await delta(chunk);
        expect(f.replies()).toHaveLength(0);
        expect(f.state.thinking).toBe(true);
      }
      await delta('收');
      expect(f.replies()).toMatchObject([{ text: '收', streaming: true }]);
      await delta('到');
      f.event('message_stop', {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      expect(f.replies()).toMatchObject([{ text: '收到', streaming: false }]);
      f.history.push(
        { seq: 1, role: 'user', content: original, scene_id: 'desktop-test' },
        { seq: 2, role: 'assistant', content: original, scene_id: 'desktop-test' },
      );
      await f.runtime.refreshHistory();
      expect(f.state.items.filter(item => item.kind === 'message')).toMatchObject([
        { role: 'user', historySeq: 1, text: original },
        { role: 'being', historySeq: 2, text: '收到' },
      ]);
      expect(f.history[1].content).toBe(original);
    } finally { f.runtime.dispose(); }
  });

  it.each(['', '\nanswer'])('replays a thinking block with suffix %j without losing standalone examples', async suffix => {
    const f = fixture();
    const tag = '<thinking>sample</thinking>';
    const events = ['<thi', 'nking>sample</thinking>', suffix].filter(Boolean).map((text, i) => ({
      event: 'content_block_delta', seq: i + 1, data: { scene_id: 'desktop-test', delta: { text } },
    }));
    try {
      await f.runtime.start();
      f.setActive({ stream_id: 'prefixed', finished: false, events: [
        ...events, {event:'message_stop', seq: events.length + 1, data:{scene_id:'desktop-test'}},
      ], next_seq: events.length + 2 });
      await vi.advanceTimersByTimeAsync(10000);
      expect(f.replies()).toMatchObject([{ text: suffix ? 'answer' : tag, streaming: false }]);
    } finally { f.runtime.dispose(); }
  });

  it('hides only a leading, closed thinking block followed by an answer line on restore', async () => {
    const f = fixture();
    const tag = '<thinking>sample</thinking>';
    const literal = [tag, tag + ' example', 'before ' + tag + '\nafter',
      '```xml\n' + tag + '\nexample\n```', '<thinking>unfinished', '<think>sample</think>\nanswer'];
    const rows = [tag + '\nanswer', ...literal];
    f.history.push(...rows.map((content, index) => ({
      seq: index + 1, role: 'being', content, scene_id: 'desktop-test',
    })));
    try {
      await f.runtime.start();
      expect(f.replies().map(item => item.text)).toEqual(['answer', ...literal]);
    } finally { f.runtime.dispose(); }
  });

  it('renders framed multiline SSE, ignores untyped data and discards incomplete acknowledgements', async () => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send('分块协议测试');
      await vi.advanceTimersByTimeAsync(0);
      f.raw('event:content_block_delta\r\ndata:{"delta":\r\ndata:{"text":"你好🌱"}}\r');
      await vi.advanceTimersByTimeAsync(20);
      expect(f.replies()).toHaveLength(0);
      f.raw('\n\r\ndata:{"delta":{"text":"不应显示"}}\n\nevent:message_stop\ndata:{}\n\n');
      f.raw('event:meta\ndata:{"persisted":{"from":"final","kind":"self","seq":99}}\n');
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      expect(f.replies()).toHaveLength(1);
      expect(f.replies()[0]).toMatchObject({text:'你好🌱', streaming:false});
      expect(f.replies()[0].historySeq).toBeUndefined();
      expect(f.state.streaming).toBe(false);
    } finally { f.runtime.dispose(); }
  });

  it.each(['finished', 'gone', 'unavailable', 'streaming'])('rechecks a startup replay snapshot after history hydration (%s)', async latest => {
    let probes = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/api/history') return Response.json({messages: [{seq:1,role:'assistant',scene_id:'desktop-test',content:'已经完整落库的回复。'}]});
      if (url.pathname === '/health') return new Response('OK fixture');
      if (url.pathname === '/api/stream/active') {
        probes++;
        if (probes > 1 && latest === 'unavailable') return new Response(null, {status:503});
        if (probes > 1 && latest === 'gone') return new Response(null,{status:204});
        return Response.json({stream_id:'startup',scene_id:'desktop-test',origin:'human',finished:probes>1&&latest==='finished',
          events:[{seq:1,event:'content_block_delta',data:{scene_id:'desktop-test',delta:{text:probes===1?'已经完整':'下一段'}}},
            {seq:2,event:'content_block_delta',data:{scene_id:'desktop-test',delta:{text:'仍在输出'}}}],next_seq:3});
      }
      return Response.json({sbs_enabled:false});
    }));
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await runtime.start();
      const replies = state.items.filter((item): item is Message => item.kind==='message'&&item.role==='being');
      expect(probes).toBeGreaterThanOrEqual(2);
      expect(replies.map(reply=>reply.text)).toEqual(latest==='streaming'?['已经完整落库的回复。','下一段仍在输出']:['已经完整落库的回复。']);
      expect(state.streaming).toBe(latest==='streaming');
    } finally {runtime.dispose();}
  });

  it.each([false, true])('uses the tool result error flag even with PowerShell stderr (error=%s)', async isError => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send('run command');
      await vi.advanceTimersByTimeAsync(0);
      f.event('tool_use', { name: 'portal_exec', input: { shell: 'powershell', command: 'Write-Output "ok"' } });
      f.event('tool_result', {
        name: 'portal_exec', is_error: isError,
        summary: 'ok\n--- stderr ---\n#< CLIXML\n<Objs><Obj S="progress">正在准备首次使用模块。</Obj></Objs>',
      });
      await vi.advanceTimersByTimeAsync(100);
      const tools = f.state.items.flatMap(item => item.kind === 'run' ? item.entries : [])
        .filter(entry => entry.type === 'tool');
      expect(tools).toHaveLength(1);
      expect(tools[0]).toMatchObject({ done: true, error: isError });
    } finally { f.close(); f.runtime.dispose(); }
  });

  it('keeps one visible bubble through tools and reasoning, then starts a new reply at stop', async () => {
    const f = fixture();
    const bubbles = () => replyBubbles(f.state.items).filter((i): i is Message => i.kind === 'message' && i.role === 'being');
    try {
      await f.runtime.start();
      await f.runtime.send('continue');
      await vi.advanceTimersByTimeAsync(0);
      f.event('content_block_delta', { delta: { text: '先检查。' } });
      await vi.advanceTimersByTimeAsync(20);
      const id = bubbles()[0].id;
      for (const event of ['tool_use', 'reasoning']) {
        f.event(event, event === 'tool_use' ? { name: 'read', input: {} } : { text: '继续思考' });
        f.event('content_block_delta', { delta: { text: '继续。' } });
        await vi.advanceTimersByTimeAsync(20);
        expect(bubbles()).toHaveLength(1);
        expect(bubbles()[0]).toMatchObject({ id, streaming: true });
      }
      expect(bubbles()[0].text).toBe('先检查。\n\n继续。\n\n继续。');
      f.event('message_stop', {});
      f.event('content_block_delta', { delta: { text: '下一轮。' } });
      await vi.advanceTimersByTimeAsync(20);
      expect(bubbles()).toHaveLength(2);
      expect(bubbles()[1].text).toBe('下一轮。');
      f.event('message_stop', {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
    } finally { f.runtime.dispose(); }
  });

  it.each(["before", "after", "rendered-before"])("merges differing history text arriving %s persisted", async order => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("hello");
      await vi.advanceTimersByTimeAsync(0);
      f.event("content_block_delta", { delta: { text: "流式内容更多一些" } });
      await vi.advanceTimersByTimeAsync(20);
      const bubble = f.replies()[0];
      const row = { seq: 13317, role: "assistant", scene_id: order === "rendered-before" ? "canonical-scene" : "desktop-test", content: "落库内容" };
      if (order !== "after") {
        f.history.push(row);
        await f.runtime.refreshHistory();
        if (order === "rendered-before") expect(f.replies()).toHaveLength(2);
      }
      const persisted = { from: "final", kind: "self", seq: 13317, stream_id: "stream-test" };
      f.event("meta", { persisted });
      f.event("meta", { persisted });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      if (order === "after") f.history.push(
        { seq: 13316, role: "user", scene_id: "other-scene", content: "并发用户消息" }, row);

      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(1);
      if (order === "after") expect(f.state.items.some(item => item.kind === "message" && item.text === "并发用户消息")).toBe(true);
      expect(f.replies()[0]).toBe(bubble);
      expect(bubble).toMatchObject({ historySeq: 13317, text: "落库内容", streaming: false });
      if (order === 'after') expect(f.state.items.filter((item): item is Message => item.kind === 'message' && !!item.historySeq).map(item => item.historySeq))
        .toEqual([13316, 13317]);
      // Identical text with a different durable identity remains a new message.
      f.history.push({ ...row, seq: 13318 });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(2);
    } finally { f.runtime.dispose(); }
  });

  it.each(['before-meta', 'after-stop', 'tail-only', 'independent-prefix', 'after-tool'])('reconciles final speech across tools without repeating the prefix (%s)', async order => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send('检查');
      await vi.advanceTimersByTimeAsync(0);
      f.event('content_block_delta', {delta:{text:'先检查。'}});
      f.event('tool_use', {name:'read',input:{}});
      if (order === 'independent-prefix') {
        f.event('meta', {persisted:{from:'act_talk',kind:'self',seq:10,stream_id:'final-stream'}});
      }
      f.event('content_block_delta', {delta:{text:'检查完成。'}});
      if (order === 'after-tool') f.event('tool_use', {name:'read',input:{}});
      await vi.advanceTimersByTimeAsync(20);
      const first = f.replies()[0];
      const combined = !['tail-only','independent-prefix'].includes(order);
      const row = {seq:11,role:'assistant',scene_id:'desktop-test',content:combined?'先检查。检查完成。':'检查完成。'};
      if (order === 'before-meta') { f.history.push(row); await f.runtime.refreshHistory(); }
      f.event('meta', {persisted:{from:'final',kind:'self',seq:11,stream_id:'final-stream'}});
      f.event('message_stop', {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      if (order !== 'before-meta') f.history.push(row);
      await f.runtime.refreshHistory();
      const bubbles = replyBubbles(f.state.items).filter((item): item is Message => item.kind === 'message' && item.role === 'being');
      expect(bubbles).toHaveLength(1);
      expect(bubbles[0].text).toBe(combined ? row.content : '先检查。\n\n检查完成。');
      if (combined) {
        expect(f.replies()).toHaveLength(1);
        expect(f.replies()[0]).toBe(first);
        expect(first).toMatchObject({historySeq:11,interim:false,streaming:false});
      } else expect(f.replies()).toHaveLength(2);
      await f.runtime.refreshHistory();
      expect(replyBubbles(f.state.items).filter(item => item.kind === 'message' && item.role === 'being')).toHaveLength(1);
    } finally { f.runtime.dispose(); }
  });

  it.each(['before-meta', 'after-meta', 'after-final'])('reconciles combined act_talk history arriving %s', async order => {
    const f = fixture();
    const parts = ['两件事分开答：第一条已经记录。', '第二条也已记录，现在继续检查。'];
    const row = {seq:10, role:'assistant', scene_id:'desktop-test', content:parts.join('\n\n')};
    try {
      await f.runtime.start();
      await f.runtime.send('检查记录');
      await vi.advanceTimersByTimeAsync(0);
      for (const text of parts) {
        f.event('content_block_delta', {delta:{text}});
        f.event('tool_use', {name:'read', input:{}});
      }
      await vi.advanceTimersByTimeAsync(20);
      const first = f.replies()[0];
      if (order === 'before-meta') { f.history.push(row); await f.runtime.refreshHistory(); }
      f.event('meta', {persisted:{from:'act_talk', kind:'self', seq:10, stream_id:'talk-stream'}});
      await vi.advanceTimersByTimeAsync(20);
      if (order === 'after-meta') { f.history.push(row); await f.runtime.refreshHistory(); }
      f.event('content_block_delta', {delta:{text:'检查完成。'}});
      f.event('meta', {persisted:{from:'final', kind:'self', seq:11, stream_id:'talk-stream'}});
      f.event('message_stop', {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      if (order === 'after-final') f.history.push(row);
      f.history.push({seq:11, role:'assistant', scene_id:'desktop-test', content:'检查完成。'});
      await f.runtime.refreshHistory();
      await f.runtime.refreshHistory();
      expect(f.replies().map(message => message.text)).toEqual([row.content, '检查完成。']);
      expect(f.replies()[0]).toBe(first);
      expect(first).toMatchObject({historySeq:10, persistedFrom:'act_talk', streaming:false});
      const bubbles = replyBubbles(f.state.items).filter((item): item is Message => item.kind === 'message' && item.role === 'being');
      expect(bubbles.map(message => message.text).join('\n\n')).toBe(row.content + '\n\n检查完成。');
    } finally { f.runtime.dispose(); }
  });

  it.each(["act_talk", "partial"])("binds %s and final independently in one stream", async from => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("check");
      await vi.advanceTimersByTimeAsync(0);
      f.event("content_block_delta", { delta: { text: "过程" } });
      f.event("tool_use", { name: "read", input: {} });
      f.event("meta", { persisted: { from, kind: "self", seq: 10, stream_id: "one-stream" } });
      f.event("content_block_delta", { delta: { text: "终稿" } });
      f.event("meta", { persisted: { from: "final", kind: "self", seq: 11, stream_id: "one-stream" } });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      f.history.push({ seq: 10, role: "assistant", scene_id: "desktop-test", content: "过程落库" },
        { seq: 11, role: "assistant", scene_id: "desktop-test", content: "终稿落库" });
      await f.runtime.refreshHistory();
      expect(f.replies()).toMatchObject([
        { historySeq: 10, text: "过程落库", persistedFrom: from, interim: true },
        { historySeq: 11, text: "终稿落库", persistedFrom: "final" },
      ]);
    } finally { f.runtime.dispose(); }
  });

  it.each(['initial', 'refresh'])('keeps superseded markers out of the transcript after %s history', async phase => {
    const f = fixture();
    const marker = {seq:1, from:'system', type:'marker', content:'[breath superseded]', scene_id:'desktop-test'};
    try {
      if (phase === 'initial') f.history.push(marker);
      await f.runtime.start();
      if (phase === 'refresh') {
        f.history.push(marker);
        await f.runtime.refreshHistory();
      }
      const stored = f.state.items.find(item => item.kind === 'separator' && item.handoffMarker);
      expect(stored).toBeDefined();
      expect(sceneItems(f.state.items, 'all', f.state.currentScene)).not.toContain(stored);
    } finally { f.runtime.dispose(); }
  });

  it('keeps the continuation marker before the interrupt through history acknowledgement', async () => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send('first');
      await vi.advanceTimersByTimeAsync(20);
      f.event('content_block_delta', {delta:{text:'partial'}});
      await vi.advanceTimersByTimeAsync(20);
      await f.runtime.send('interrupt', [], {mode:'interrupt'});
      const submitted = new Date().toISOString();
      f.event('message_stop', {});
      f.event('meta', {continuation:true});
      await vi.advanceTimersByTimeAsync(20);
      const marker = f.state.items.find(item => item.kind === 'separator' && item.handoffMarker)!;
      const user = f.state.items.find(item => item.kind === 'message' && item.text === 'interrupt')!;
      expect(marker).toBeDefined();
      expect(f.state.items.indexOf(marker)).toBeLessThan(f.state.items.indexOf(user));
      const before = f.state.items.filter(item => item.kind !== 'run').map(item => item.id);
      f.history.push(
        {seq:1,from:'system',type:'marker',content:'[breath yielded]',scene_id:'desktop-test',at:submitted},
        {seq:2,role:'user',content:'interrupt',scene_id:'desktop-test',at:submitted},
      );
      await f.runtime.refreshHistory();
      f.event('meta', {continuation:true});
      await vi.advanceTimersByTimeAsync(20);
      expect(f.state.items.filter(item => item.kind !== 'run').map(item => item.id)).toEqual(before);
      expect(f.state.items.filter(item => item.kind === 'separator' && item.handoffMarker)).toHaveLength(1);
    } finally { f.close(); f.runtime.dispose(); }
  });

  // DevTools sample: partial 13349 -> stop -> continuation -> final 13352.
  // Heart persists all four tool-separated speech fragments as one partial row.
  it.each([
    ["before-meta", "stream"], ["after-stop", "stream"], ["after-final", "stream"],
    ["before-meta", "history"], ["after-stop", "history"], ["after-final", "history"],
    ["before-meta", "truncated"], ["after-stop", "truncated"], ["after-final", "truncated"],
  ])("collapses a combined interrupted reply with history %s and separators in %s", async (order, separators) => {
    const f = fixture();
    const parts = ["收到修复通报。", "三个初步结果。", "现在检查安装链路。", "客户端已有兼容识别逻辑。"]
      .map((text, index) => text + (separators === "stream" && index < 3 ? "\n\n" : ""));
    const partial = { seq: 13349, role: "assistant", scene_id: "desktop-test", content: (separators === "truncated" ? "好，我开始做 E2E 测试。\n\n先检查环境。\n\n链路清楚了：" : "") + parts.join(separators !== "stream" ? "\n\n" : "") };
    try {
      await f.runtime.start();
      await f.runtime.send("review plugin support");
      await vi.advanceTimersByTimeAsync(0);
      f.event("meta", { stream_id: "interrupted-stream" });
      for (const text of parts) {
        f.event("content_block_delta", { delta: { text } });
        f.event("tool_use", { name: "read", input: {} });
      }
      await vi.advanceTimersByTimeAsync(20);
      expect(f.replies()).toHaveLength(4);
      const first = f.replies()[0];
      await f.runtime.send("不用验证了");
      const interrupt = f.state.items.find(item => item.kind === "message" && item.role === "user" && item.text === "不用验证了")!;
      expect(interrupt).toBeDefined();
      if (order === "before-meta") {
        f.history.push(partial);
        await f.runtime.refreshHistory();
      }
      const persisted = { from: "partial", kind: "self", seq: 13349, stream_id: "interrupted-stream" };
      f.event("meta", { persisted });
      f.event("meta", { persisted });
      f.event("message_stop", {});
      f.event("meta", { continuation: true });
      await vi.advanceTimersByTimeAsync(20);
      if (order === "after-stop") {
        f.history.push(partial);
        await f.runtime.refreshHistory();
      }
      f.event("content_block_delta", { delta: { text: "收到，就此收手。" } });
      f.event("meta", { persisted: { from: "final", kind: "self", seq: 13352, stream_id: "interrupted-stream" } });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      if (order === "after-final") f.history.push(partial);
      f.history.push({ seq: 13352, role: "assistant", scene_id: "desktop-test", content: "收到，就此收手。" });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(2);
      expect(f.replies()[0]).toBe(first);
      expect(f.state.items.indexOf(first)).toBeLessThan(f.state.items.indexOf(interrupt));
      expect(f.state.items.indexOf(interrupt)).toBeLessThan(f.state.items.indexOf(f.replies()[1]));
      expect(f.replies()).toMatchObject([
        { historySeq: 13349, text: partial.content, persistedFrom: "partial", streaming: false },
        { historySeq: 13352, text: "收到，就此收手。", persistedFrom: "final", streaming: false },
      ]);
      // Neither continuation nor fallback may reuse the consumed fragments.
      f.history.push({ ...partial, seq: 13353 });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(3);
    } finally { f.runtime.dispose(); }
  });

  it.each(["al ready checked\n\nsecond paragraph", "already checked\nmissing middle\nsecond paragraph", "already checked\n\nsecond paragraph and unobserved ending"])("does not merge incompatible partial coverage: %s", async content => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("check");
      await vi.advanceTimersByTimeAsync(0);
      for (const text of ["already checked", "second paragraph"]) {
        f.event("content_block_delta", { delta: { text } });
        f.event("tool_use", { name: "read", input: {} });
      }
      f.event("meta", { persisted: { from: "partial", kind: "self", seq: 10, stream_id: "stream" } });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      f.history.push({ seq: 10, role: "assistant", scene_id: "desktop-test", content });
      await f.runtime.refreshHistory();
      expect(f.replies().map(message => message.text)).toEqual([
        "already checked", "second paragraph", content,
      ]);
      expect(f.replies().slice(0, 2).every(message => !message.historySeq)).toBe(true);
    } finally { f.runtime.dispose(); }
  });

  it.each([
    { seq: -1 }, { seq: "10" }, { kind: "user" }, { from: "unknown" }, { stream_id: "other-stream" },
  ])("ignores invalid or unrelated persisted metadata: %j", async override => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("hello");
      await vi.advanceTimersByTimeAsync(0);
      f.event("meta", { stream_id: "one-stream" });
      f.event("content_block_delta", { delta: { text: "reply" } });
      f.event("meta", { persisted: { from: "final", kind: "self", seq: 10, stream_id: "one-stream", ...override } });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      expect(f.replies()[0].historySeq).toBeUndefined();
      f.history.push({ seq: 10, role: "assistant", scene_id: "desktop-test", content: "reply" });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(1);
      expect(f.replies()[0].historySeq).toBe(10);
    } finally { f.runtime.dispose(); }
  });

  it("does not guess which progress bubble an ambiguous acknowledgement belongs to", async () => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("check");
      await vi.advanceTimersByTimeAsync(0);
      for (const text of ["第一段", "第二段"]) {
        f.event("content_block_delta", { delta: { text } });
        f.event("tool_use", { name: "read", input: {} });
      }
      f.event("meta", { persisted: { from: "act_talk", kind: "self", seq: 10, stream_id: "one-stream" } });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      expect(f.replies().every(m => !m.historySeq)).toBe(true);
      f.history.push({ seq: 10, role: "assistant", scene_id: "desktop-test", content: "第二段" });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(2);
      expect(f.replies()[1].historySeq).toBe(10);
    } finally { f.runtime.dispose(); }
  });

  it('uses the selected history limit and fills gaps even when the server caps pages', async () => {
    const history = [{ seq: 1, role: 'user', content: 'initial', scene_id: 'desktop-test' }];
    const queries: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/api/history') {
        queries.push(url);
        const after = url.searchParams.get('after');
        return Response.json({ messages: after === null ? history.slice(-Number(url.searchParams.get('limit'))) :
          history.filter(m => m.seq > Number(after)).slice(0, 10) });
      }
      if (url.pathname === '/api/stream/active') return new Response(null, { status: 204 });
      if (url.pathname === '/health') return new Response('OK fixture');
      return Response.json({ sbs_enabled: false });
    }));
    const state = new ChatState();
    state.historyLimit = 500;
    const runtime = createChatRuntime(state);
    try {
      const started = runtime.start();
      await vi.advanceTimersByTimeAsync(100);
      await started;
      expect(queries[0].searchParams.get('limit')).toBe('500');
      state.historyLimit = 25;
      for (let seq = 2; seq <= 81; seq++) history.push({ seq, role: 'user', content: `row ${seq}`, scene_id: 'desktop-test' });
      await runtime.refreshHistory();
      const incremental = queries.filter(url => url.searchParams.has('after'));
      expect(incremental.every(url => url.searchParams.get('limit') === '25')).toBe(true);
      expect(incremental.map(url => url.searchParams.get('after'))).toContain('71');
      expect(state.items.filter(item => item.kind === 'message')).toHaveLength(81);
    } finally { runtime.dispose(); }
  });

  it.each([
    ["message_stop", "final"], ["eof", "final"],
    ["message_stop", "combined"], ["eof", "combined"],
  ])("keeps one report after %s when history persists %s text", async (boundary, persistence) => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("review plugin support");
      await vi.advanceTimersByTimeAsync(0);
      f.event("content_block_delta", { delta: { text: "正在检查列表。" } });
      // The boundary can arrive before the pending animation frame renders.
      f.event("tool_use", { name: "read", input: {} });
      f.event("tool_result", { name: "read", summary: "done" });
      await vi.advanceTimersByTimeAsync(20);
      expect(f.replies().map(m => m.text)).toEqual(["正在检查列表。"]);
      expect(f.replies()[0]).toMatchObject({ streaming: false, interim: true });
      expect(f.state.items.some(i => i.kind === "run" && i.end)).toBe(false);

      // Process updates and the final answer have distinct creation times.
      await vi.advanceTimersByTimeAsync(19000);
      f.event("content_block_delta", { delta: { text: "列表检查完成。" } });
      f.event("reasoning", { text: "继续检查安装" });
      await vi.advanceTimersByTimeAsync(20);
      f.event("content_block_delta", { delta: { text: "Review 完成。\n\n最终报告。" } });
      if (boundary === "message_stop") f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);

      const report = "Review 完成。\n\n最终报告。";
      f.history.push({ seq: 1, role: "assistant", scene_id: "desktop-test", at: new Date().toISOString(),
        content: persistence === "combined" ? "正在检查列表。列表检查完成。" + report : report });
      await f.runtime.refreshHistory();
      await f.runtime.refreshHistory();
      expect(f.replies().map(m => m.text)).toEqual(["正在检查列表。", "列表检查完成。", report]);
      const bubbles = replyBubbles(f.state.items).filter((i): i is Message => i.kind === "message" && i.role === "being");
      expect(bubbles).toHaveLength(1);
      expect(bubbles[0].text).toBe("正在检查列表。\n\n列表检查完成。\n\n" + report);
      expect(bubbles[0].sourceMessageIds).toEqual(f.replies().map(m => m.id));
      expect(f.replies().at(-1)).toMatchObject({ historySeq: 1, streaming: false });
      expect(f.state.streaming).toBe(false);
      expect(f.state.thinking).toBe(false);
      expect(f.state.items.filter(i => i.kind === "run")).toMatchObject([{ label: "已回复", outcome: "done" }]);

      f.history.push({ seq: 2, role: "assistant", scene_id: "another-scene", content: report },
        { seq: 3, role: "assistant", scene_id: "desktop-test", content: "最终报告。" });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(5);
    } finally { f.runtime.dispose(); }
  });

  it("assigns persisted identity to the final answer when progress has identical text", async () => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("check twice");
      await vi.advanceTimersByTimeAsync(0);
      f.event("content_block_delta", { delta: { text: "检查完成。" } });
      f.event("tool_use", { name: "read", input: {} });
      f.event("tool_result", { name: "read", summary: "done" });
      f.event("content_block_delta", { delta: { text: "检查完成。" } });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      f.history.push({ seq: 1, role: "assistant", scene_id: "desktop-test", content: "检查完成。" });
      await f.runtime.refreshHistory();
      expect(f.replies()).toHaveLength(2);
      expect(f.replies()[0]).toMatchObject({ interim: true });
      expect(f.replies()[0].historySeq).toBeUndefined();
      expect(f.replies()[1]).toMatchObject({ historySeq: 1, streaming: false });
    } finally { f.runtime.dispose(); }
  });

  it("does not count a progress bubble as a completed reply", async () => {
    const f = fixture();
    try {
      await f.runtime.start();
      await f.runtime.send("review plugin support");
      await vi.advanceTimersByTimeAsync(0);
      f.event("content_block_delta", { delta: { text: "我先检查一下。" } });
      f.event("tool_use", { name: "read", input: {} });
      f.event("message_stop", {});
      f.close();
      await vi.advanceTimersByTimeAsync(20);
      expect(f.state.items.some(i => i.kind === "run" && i.label === "已回复")).toBe(false);
      expect(f.state.items.some(i => i.kind === "run" && i.waitingForReply)).toBe(true);
    } finally { f.runtime.dispose(); }
  });

  it.each(["final", "combined", "persisted", "partial", "truncated"])("reconciles %s history after replaying tool-separated text in another scene", async persistence => {
    const history: any[] = [];
    const scene = "other-scene";
    const events = [
      { seq: 1, event: "content_block_delta", data: { scene_id: scene, delta: { text: "检查中。" } } },
      { seq: 2, event: "tool_use", data: { scene_id: scene, name: "read", input: {} } },
      { seq: 3, event: "tool_result", data: { scene_id: scene, name: "read", summary: "done" } },
      { seq: 4, event: "content_block_delta", data: { scene_id: scene, delta: { text: "检查完成。" } } },
      { seq: 5, event: "message_stop", data: { scene_id: scene } },
    ];
    if (persistence === "persisted") {
      events.splice(4, 0, { seq: 5, event: "meta", data: { scene_id: scene,
        persisted: { from: "final", kind: "self", seq: 1, stream_id: "replay-progress" } } } as any);
      events[5].seq = 6;
    }
    if ((persistence === "partial" || persistence === "truncated")) {
      events.splice(4, 0, { seq: 5, event: "meta", data: { scene_id: scene,
        persisted: { from: "partial", kind: "self", seq: 1, stream_id: "replay-progress" } } } as any);
      events[5].seq = 6;
      events.push(
        { seq: 7, event: "meta", data: { scene_id: scene, continuation: true } } as any,
        { seq: 8, event: "content_block_delta", data: { scene_id: scene, delta: { text: "收到，就此收手。" } } },
        { seq: 9, event: "meta", data: { scene_id: scene,
          persisted: { from: "final", kind: "self", seq: 2, stream_id: "replay-progress" } } } as any,
        { seq: 10, event: "message_stop", data: { scene_id: scene } },
      );
    }
    let completed = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/api/history") return Response.json({ messages: history.filter(m => m.seq > Number(url.searchParams.get("after") || 0)) });
      if (url.pathname === "/health") return new Response("OK fixture");
      if (url.pathname === "/api/stream/active") {
        if (completed) return new Response(null, { status: 204 });
        if (url.searchParams.has("after")) {
          completed = true;
          history.push({ seq: 1, role: "assistant", scene_id: scene,
            content: (persistence === "partial" || persistence === "truncated") ? (persistence === "truncated" ? "恢复前已经说出的开头。\n\n检查中。\n\n检查完成。" : "检查中。\n\n检查完成。") : persistence === "combined" ? "检查中。检查完成。" : persistence === "persisted" ? "落库终稿。" : "检查完成。" });
          if ((persistence === "partial" || persistence === "truncated")) history.push({ seq: 2, role: "assistant", scene_id: scene, content: "收到，就此收手。" });
        }
        return Response.json({ stream_id: "replay-progress", origin: "human", finished: completed,
          events: completed ? events.slice(2) : events.slice(0, 2), next_seq: completed ? events.at(-1)!.seq + 1 : 3 });
      }
      return Response.json({ sbs_enabled: false });
    }));
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await runtime.start();
      await vi.advanceTimersByTimeAsync(600);
      await runtime.refreshHistory();
      const replies = state.items.filter((i): i is Message => i.kind === "message" && i.role === "being");
      expect(replies.map(i => i.text)).toEqual((persistence === "partial" || persistence === "truncated") ?
        [(persistence === "truncated" ? "恢复前已经说出的开头。\n\n检查中。\n\n检查完成。" : "检查中。\n\n检查完成。"), "收到，就此收手。"] : ["检查中。", persistence === "persisted" ? "落库终稿。" : "检查完成。"]);
      expect(replies[1]).toMatchObject({ sceneId: scene, historySeq: (persistence === "partial" || persistence === "truncated") ? 2 : 1, streaming: false });
      if ((persistence === "partial" || persistence === "truncated")) expect(replies[0]).toMatchObject({ historySeq: 1, persistedFrom: "partial", streaming: false });
      expect(replyBubbles(state.items).filter(i => i.kind === "message" && i.role === "being"))
        .toHaveLength(persistence === "partial" || persistence === "truncated" ? 2 : 1);
      expect(state.streaming).toBe(false);
    } finally { runtime.dispose(); }
  });
});
