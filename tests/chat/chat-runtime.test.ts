import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatState } from "../../desktop/renderer/chat/models/chat";
import { ChatHost } from "../../desktop/renderer/shared/services/chat-host";
import { createChatRuntime } from "../support/scene-runtime";
import { ChatProxy } from "../../desktop/main/chat/proxy";
import { parseConnection } from "../../desktop/main/chat/connection";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Markdown,
  markdownText,
} from "../../desktop/renderer/shared/components/markdown";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("https://fixture.test/chat.html"));
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible" }),
  );
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) =>
    setTimeout(fn, 16),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const response = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });
const flush = () => vi.advanceTimersByTimeAsync(0);

describe("React chat runtime lifecycle", () => {
  it.each([
    { epoch: undefined, older: false },
    { epoch: 'E', older: false },
    { epoch: undefined, older: true },
    { epoch: 'first', older: true },
    { epoch: 'first', older: true, repeat: 'user' },
    { epoch: 'first', older: true, repeat: 'being' },
  ])('keeps a completed Home reply on late startup (epoch=$epoch, older=$older, repeat=$repeat)', async ({epoch, older, repeat}) => {
    vi.stubGlobal('location', new URL('beings://chat/?home_session=1'));
    let release!: (page: Response) => void;
    let replacement: string | undefined;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes('/api/history?') && !release)
        return new Promise<Response>(resolve => { release = resolve; });
      if (url.includes('/api/history?') && replacement)
        return response({ history_epoch: replacement, messages: [] });
      if (url.endsWith('/api/chat/stream'))
        return new Response('event: content_block_delta\ndata: {"delta":{"text":"会议改到周五下午"}}\n\nevent: message_stop\ndata: {}\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } });
      if (url.endsWith('/api/stream/active')) return new Response(null, { status: 204 });
      return response({ messages: [] });
    });
    const state = new ChatState(), runtime = createChatRuntime(state);
    const replies = () => state.items.filter(item => item.kind === 'message' && item.role === 'being');
    try {
      const startup = runtime.start();
      await flush();
      expect(release).toBeDefined();
      await runtime.send('会议改到几点');
      await flush();
      const completed = [{ text: '会议改到周五下午', streaming: false }];
      expect(replies()).toMatchObject(completed);
      const timeline = () => state.items.map(item => item.kind === 'run' ? item.outcome : item.text);
      const turn = ['会议改到几点', 'done', '会议改到周五下午'];
      expect(timeline()).toEqual(turn);
      const at = new Date(Date.now() - 60000).toISOString();
      const previousQuestion = repeat === 'user' ? '会议改到几点' : '上次的问题';
      const previousReply = repeat === 'being' ? '会议改到周五下午' : '上次的回复';
      const messages = older ? [
        { seq: 2, role: 'being', content: previousReply, at },
        { seq: 1, role: 'user', content: previousQuestion, at },
      ] : [];
      release(response({ history_epoch: epoch, messages }));
      await startup;
      if (!older) expect(timeline()).toEqual(turn);
      expect(replies()).toMatchObject(older ? [{ text: previousReply }, ...completed] : completed);
      expect(state.items.filter(item => item.kind === 'message').map(item => item.text)).toEqual([
        ...(older ? [previousQuestion, previousReply] : []), '会议改到几点', '会议改到周五下午',
      ]);
      expect(state.historyEpoch).toBe(epoch ?? null);
      if (!older && epoch) {
        replacement = 'E2';
        await runtime.refreshHistory();
        expect(state.historyEpoch).toBe('E2');
        expect(replies()).toEqual([]);
      }
    } finally { runtime.dispose(); }
  });
  it.each([false, true])('coalesces token bursts per frame and preserves the final text (early stop: %s)', async earlyStop => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/chat/stream')
      ? new Response(new ReadableStream({ start(controller) { stream = controller; } }), { headers: { 'Content-Type': 'text/event-stream' } })
      : response({ messages: [] })));
    const state = new ChatState(), runtime = createChatRuntime(state);
    const emit = (type: string, data: unknown) => stream.enqueue(new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
    const replies = () => state.items.filter(item => item.kind === 'message' && item.role === 'being');
    const listener = vi.fn();
    const unsubscribe = state.subscribe(listener);
    try {
      await runtime.send('测试流式输出');
      await flush();
      emit('content_block_delta', { delta: { text: '第一段' } });
      await flush();
      await vi.advanceTimersByTimeAsync(16);
      listener.mockClear();
      const historyRevision = state.historyRevision;
      for (const text of ['，第二段', '，第三段', '。']) {
        emit('content_block_delta', { delta: { text } });
        await flush();
      }
      expect(listener).not.toHaveBeenCalled();
      if (!earlyStop) {
        await vi.advanceTimersByTimeAsync(16);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(state.historyRevision).toBe(historyRevision);
        expect(replies()).toEqual([expect.objectContaining({ text: '第一段，第二段，第三段。', streaming: true })]);
      }
      emit('message_stop', {});
      stream.close();
      await flush();
      expect(state.historyRevision).toBeGreaterThan(historyRevision);
      expect(replies()).toEqual([expect.objectContaining({ text: '第一段，第二段，第三段。', streaming: false })]);
    } finally { unsubscribe(); runtime.dispose(); }
  });
  it('reconciles the clean server body with a local message carrying Portal metadata', async () => {
    vi.stubGlobal('location', new URL('beings://chat/?scene_id=desktop-fixture'));
    const scene = { scene_id: 'desktop-fixture', scene_meta: { client: 'test', scene_label: '桌面', portal_name: 'laptop', portal_status: 'connected' as const } };
    let saved = '';
    const proxy = new ChatProxy(() => parseConnection('https://fixture.test/alice/?token=fixture'), async (url, init) => {
      if (String(url).includes('/chat/stream')) {
        saved = (await new Request('https://fixture.test', init).json()).message;
        return new Response('event: message_stop\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      }
      return response({ messages: saved ? [{ seq: 1, role: 'user', content: saved, scene_id: scene.scene_id }] : [] });
    }, scene, undefined, true);
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => proxy.handle(new Request(url, init)));
    const state = new ChatState(), runtime = createChatRuntime(state);
    state.currentScene = { sceneId: scene.scene_id };
    try {
      await runtime.send('生成页面');
      await flush();
      expect(saved).toBe('生成页面');
      await runtime.refreshHistory();
      const messages = state.items.filter(item => item.kind === 'message' && item.role === 'user');
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ text: '生成页面', historySeq: 1 });
    } finally { runtime.dispose(); proxy.abortAll(); }
  });
  it("preserves catalog switch errors and candidates without replacing confirmed configuration", async () => {
    const failure = { ok: false, error: 'model not found', candidates: ['vendor/valid'] };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(failure, { status: 404 })));
    const state = new ChatState(), runtime = createChatRuntime(state);
    state.config = { provider: 'router', model: 'vendor/current' };
    try {
      expect(await runtime.applyConfigChange({ provider: 'router', model: 'vendor/missing' }))
        .toEqual({ ...failure, http_status: 404 });
      expect(state.config.model).toBe('vendor/current');
      expect(state.configStatusClass).toBe('error');
    } finally { runtime.dispose(); }
  });
  it.each([true, false])('checks a stale self-hosted PATCH echo without repeating the write (saved=%s)', async saved => {
    const original = { provider: 'self-hosted', model: 'glm5.3flash' };
    const target = { provider: 'self-hosted', model: 'deepseek-v41-flash-1017' };
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push((init.method || 'GET') + ' ' + new URL(url).pathname);
      return init.method === 'PATCH' ? response({ ok: true, config: original }) : response(saved ? target : original);
    });
    const state = new ChatState(), runtime = createChatRuntime(state);
    state.config = original;
    state.beingModel.setCurrent(original);
    try {
      const result = await runtime.applyConfigChange(target);
      expect(calls).toEqual(['PATCH /api/llm/config', 'GET /api/llm/config']);
      expect(result?.ok).toBe(saved);
      expect(state.configStatusClass).toBe(saved ? 'success' : 'error');
      expect(state.config).toEqual(saved ? target : original);
      expect(state.beingModel.label).toBe(state.config.model);
    } finally { runtime.dispose(); }
  });
  it('reconciles the details panel after a switch and on a cold read without trusting self-hosted names', async () => {
    const original = { provider: 'self-hosted', model: 'glm5.3flash' };
    const target = { provider: 'self-hosted', model: 'deepseek-v41-flash-1017' };
    const model = new ChatState().beingModel;
    const routes = { current: { ...original, name: target.model } };
    const request = vi.fn(async (path: string) => response(path.endsWith('/routes') ? routes : target));
    await model.refresh(request);
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/api/llm/routes', '/api/llm/config']);
    expect(model.current).toMatchObject(target);
    model.rememberCatalog('self-hosted', [{ id: target.model, name: original.model }]);
    expect(model.label).toBe(target.model);

    model.confirm(target);
    model.reconcile(target, original);
    expect(model.label).toBe(target.model);
    model.reconcile(original, original);
    expect(model.label).toBe(original.model);
    model.reconcile(null, target);
    expect(model.current).toBeNull();
    model.reconcile(undefined, original);
    expect(model.current).toMatchObject(original);

    const other = { provider: 'openai', model: 'previous' };
    const cold = new ChatState().beingModel;
    await cold.refresh(async path => response(path.endsWith('/routes') ? { current: other } : target));
    expect(cold.current).toMatchObject(target);
    cold.confirm(target);
    cold.reconcile(other, {});
    expect(cold.current).toMatchObject(target);
    const fallback = new ChatState().beingModel;
    await fallback.refresh(async path => {
      if (path.endsWith('/routes')) return response({ current: { ...other, name: 'Other' } });
      throw new Error('Config unavailable');
    });
    expect(fallback.label).toBe('Other');
  });
  it.each(['edit', 'remove', 'read-error'])('does not send stale text or incomplete attachments after %s during file reading', async change => {
    let reader!: { onload(): void; onerror(): void; result: string; readyState: number };
    vi.stubGlobal('FileReader', class {
      static LOADING = 1;
      readyState = 1;
      result = 'data:image/png;base64,YWJj';
      onload = () => {};
      onerror = () => {};
      readAsDataURL() { reader = this; }
    });
    const fetcher = vi.fn(async (url: string) => url.includes('/chat/stream')
      ? new Response('event: message_stop\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      : response({ messages: [] }));
    vi.stubGlobal('fetch', fetcher);
    const state = new ChatState(), runtime = createChatRuntime(state);
    state.draft = '原始草稿';
    runtime.handleFiles([new File(['abc'], 'image.png', { type: 'image/png' })]);
    const sending = runtime.send(state.draft);
    expect(fetcher).not.toHaveBeenCalled();
    if (change === 'edit') state.draft = '修改后的草稿';
    if (change === 'remove') runtime.removePending(0);
    reader.readyState = 2;
    if (change === 'read-error') reader.onerror(); else reader.onload();
    try {
      await sending;
      expect(fetcher).not.toHaveBeenCalled();
      expect(state.draft).toBe(change === 'edit' ? '修改后的草稿' : '原始草稿');
      expect(state.files).toHaveLength(change === 'edit' ? 1 : 0);
      if (change === 'read-error') {
        expect(state.items).toMatchObject([
          { role: 'system', text: expect.stringMatching(/无法读取附件.*image\.png/) },
        ]);
      }
    } finally { runtime.dispose(); }
  });
  it('stops an in-progress send when local registration fails and allows reselecting just that file', async () => {
    const register = vi.fn()
      .mockResolvedValueOnce('token-a')
      .mockRejectedValueOnce(new Error('EACCES: /private/original/b.txt'))
      .mockResolvedValueOnce('token-b');
    Object.assign(window, { beings: { registerAttachmentSource: register } });
    const host = new ChatHost('beings://chat/?scene_id=room', {
      ready: vi.fn(), openExamples: vi.fn(), edit: vi.fn(), copyText: vi.fn(),
    });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const state = new ChatState(undefined, host), runtime = createChatRuntime(state);
    const a = new File(['first'], 'a.txt'), b = new File(['second'], 'b.txt');
    try {
      state.draft = '请核对附件';
      runtime.handleFiles([a, b]);
      await runtime.send(state.draft);
      expect(fetcher).not.toHaveBeenCalled();
      expect(state.draft).toBe('请核对附件');
      expect(state.files).toMatchObject([{ blob: a, sourceToken: 'token-a' }]);
      expect(state.items).toMatchObject([
        { role: 'system', text: expect.stringMatching(/无法登记本机原件.*b\.txt.*重新选择/) },
      ]);
      expect(JSON.stringify(state.items)).not.toContain('/private/');
      runtime.handleFiles([b]);
      await flush();
      expect(state.files).toMatchObject([
        { blob: a, sourceToken: 'token-a' }, { blob: b, sourceToken: 'token-b' },
      ]);
    } finally { runtime.dispose(); }
  });
  it.each(['failed', 'timeout', 'memory'])('handles embedded attachment registration during send (%s)', async outcome => {
    vi.stubGlobal('location', new URL('beings://chat/?scene_id=room&revision=fixture'));
    const parent = { postMessage: vi.fn() };
    Object.assign(window, { parent });
    const fetcher = vi.fn(), onAdmission = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const state = new ChatState(), runtime = createChatRuntime(state);
    const file = new File(['abc'], 'notes.txt', { type: 'text/plain' });
    try {
      state.draft = '请核对附件';
      runtime.handleFiles([file]);
      const request = parent.postMessage.mock.calls.map(([data]) => data)
        .find(data => data.type === 'beings:attachment-source');
      expect(request).toMatchObject({ file, revision: 'fixture' });
      const sending = runtime.send(state.draft, null, { onAdmission });
      if (outcome === 'timeout') {
        await vi.advanceTimersByTimeAsync(14999);
        expect(onAdmission).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      } else {
        window.dispatchEvent(Object.assign(new Event('message'), {
          source: parent, origin: 'beings://desktop',
          data: {
            type: 'beings:attachment-source-result', id: request.id, revision: request.revision,
            token: null, ...(outcome === 'failed' && { failed: true }),
          },
        }));
      }
      await sending;
      expect(onAdmission).toHaveBeenCalledExactlyOnceWith(outcome === 'memory');
      if (outcome === 'memory') {
        expect(state.items).toMatchObject([
          { role: 'user', text: '请核对附件', queued: true, attachmentUploads: [{ name: file.name, blob: file }] },
        ]);
      } else {
        expect(fetcher).not.toHaveBeenCalled();
        expect(state.draft).toBe('请核对附件');
        expect(state.files).toHaveLength(0);
        expect(state.items).toMatchObject([
          { role: 'system', text: expect.stringMatching(/无法登记本机原件.*notes\.txt.*重新选择/) },
        ]);
      }
    } finally { runtime.dispose(); }
  });
  it("binds diagnostic sends to their original Being even if the proxy connection changes", async () => {
    const alice = parseConnection('https://fixture.test/alice/?token=alice-fixture');
    const bob = parseConnection('https://fixture.test/bob/?token=bob-fixture');
    vi.stubGlobal('location', new URL('beings://chat/?history_scope=' + encodeURIComponent(alice.endpoint) + '&scene_id=desktop-diagnostic'));
    const upstream = vi.fn(async () => response({ ok: true }));
    const proxy = new ChatProxy(() => bob, upstream);
    let result = 0;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const request = new Request(new URL(input, 'beings://chat'), init);
      const value = await proxy.handle(request); result = value.status; return value;
    });
    const state = new ChatState(), runtime = createChatRuntime(state);
    await runtime.send('Diagnostic fixture', []);
    expect(result).toBe(409);
    expect(upstream).not.toHaveBeenCalled();
    runtime.dispose();
  });
  it("initializes once and aborts requests and every scheduled resource on disposal", async () => {
    const calls: { url: string; signal: AbortSignal }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, signal: init.signal! });
        if (url.includes("/history")) return response({ messages: [] });
        if (url.includes("/stream/active"))
          return new Response(null, { status: 204 });
        if (url.includes("/llm/config"))
          return response({ sbs_enabled: false });
        if (url.endsWith("/health")) return new Response("OK fixture");
        return response({ name: "fixture" });
      }),
    );
    const state = new ChatState(),
      runtime = createChatRuntime(state);
    await runtime.start();
    await flush();
    await runtime.start();
    expect(calls.filter((call) => call.url.includes("/history"))).toHaveLength(
      1,
    );
    expect(state.sbsEnabled).toBe(false);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    runtime.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(calls.every((call) => call.signal.aborted)).toBe(true);
    const count = calls.length;
    await vi.advanceTimersByTimeAsync(60000);
    expect(calls).toHaveLength(count);
  });

  it("aborts a pending POST without starting another attempt", async () => {
    let attempts = 0;
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (!url.includes("/chat/stream")) return response({ messages: [] });
        attempts++;
        signals.push(init.signal!);
        return new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason), {once: true});
        });
      }),
    );
    const state = new ChatState(),
      runtime = createChatRuntime(state);
    const sending = runtime.send("one message");
    await flush();
    expect(attempts).toBe(1);
    await runtime.stopCurrentTurn();
    await sending;
    await vi.advanceTimersByTimeAsync(8000);
    expect(attempts).toBe(1);
    expect(signals[0].aborted).toBe(true);
    expect(state.streaming).toBe(false);
    expect(
      state.items.filter(
        (item) => item.kind === "message" && item.role === "user",
      ),
    ).toHaveLength(1);
    runtime.dispose();
  });

  it("ignores a stale initial SBS read after a confirmed toggle", async () => {
    let finishRead!: (value: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method === "PATCH")
          return response({ ok: true, config: { sbs_enabled: false } });
        return new Promise<Response>((resolve) => {
          finishRead = resolve;
        });
      }),
    );
    const state = new ChatState(),
      runtime = createChatRuntime(state);
    const read = runtime.loadSbsState();
    await flush();
    await runtime.toggleSbs();
    finishRead(response({ sbs_enabled: true }));
    await read;
    expect(state.sbsEnabled).toBe(false);
    expect(state.sbsKnown).toBe(true);
    runtime.dispose();
  });

  it.each(["current", "all"] as const)("keeps desktop send parameters through scope switches, a lost receipt and splices starting in %s", async initialScope => {
    vi.stubGlobal("location", new URL("beings://chat/?scene_id=desktop-fixture&scene_label=桌面·PC"));
    // Real desktop chat runs inside a parent frame. It must still send the
    // user's text without appending local-file preview instructions.
    vi.stubGlobal("parent", {});
    const scene = { scene_id: "desktop-fixture", scene_meta: { client: "portal-desktop/0.1.2", scene_label: "桌面·PC" } };
    const sent: Record<string, unknown>[] = [];
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const proxy = new ChatProxy(
      () => parseConnection("https://fixture.test/alice/?token=fixture"),
      async (url, init) => {
        if (!String(url).includes("/chat/stream")) return response({ messages: [] });
        sent.push(await new Request("https://fixture.test", init).json());
        if (sent.length === 1) return new Response('event: content_block_delta\ndata: {"delta":{"text":"第一条回复"}}\n\nevent: message_stop\ndata: {"session_id":"session-fixture"}\n\n', { headers: { "Content-Type": "text/event-stream" } });
        if (sent.length === 2) return new Response(null, { status: 503 });
        if (sent.length === 4) return new Response(null, { status: 202 });
        return new Response(new ReadableStream({
          start(controller) {
            stream = controller;
            controller.enqueue(new TextEncoder().encode('event: meta\ndata: {"stream_id":"stream-fixture","scene_id":"desktop-fixture","trace_id":"trace-fixture"}\n\nevent: content_block_delta\ndata: {"delta":{"text":"正常回复"}}\n\n'));
          },
        }), { headers: { "Content-Type": "text/event-stream" } });
      },
      scene,
    );
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => proxy.handle(new Request(url, init)));
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      // A 503 can arrive after the service has saved the question. Only send fresh input.
      state.historyScope = initialScope;
      await runtime.send("第一条");
      // send() resolves after dispatch; SSE completion updates session_id later.
      await flush();
      state.historyScope = initialScope === "current" ? "all" : "current";
      await runtime.refreshHistory(); // Refreshing a different view never changes send identity.
      const sending = runtime.send("继续讨论");
      await flush();
      expect(sent).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(8000);
      expect(sent).toHaveLength(2);
      expect(state.items.some(item => item.kind === "message" && item.retry)).toBe(false);
      await runtime.send("另一个问题");
      await flush();
      expect(sent).toHaveLength(3);
      state.historyScope = initialScope;
      await runtime.send("再补充一点", [], { mode: 'interrupt' });
      await flush();
      expect(sent).toEqual([
        { message: "第一条", ...scene },
        { message: "继续讨论", session_id: "session-fixture", ...scene },
        { message: "另一个问题", session_id: "session-fixture", ...scene },
        { message: "再补充一点", session_id: "session-fixture", ...scene },
      ]);
      stream.enqueue(new TextEncoder().encode('event: message_stop\ndata: {}\n\n'));
      stream.close();
      await sending;
      expect(state.items.some(item => item.kind === "message" && item.text === "正常回复")).toBe(true);
      expect(JSON.stringify(state.items.map(item => item.kind === "message" ? item.text : ""))).not.toMatch(/desktop-fixture|trace-fixture|scene_meta/);
      expect(state.items.filter(item => item.kind === "message").every(item => item.sceneId === "desktop-fixture")).toBe(true);
    } finally {
      runtime.dispose();
      proxy.abortAll();
    }
  });

  it("preserves the draft and attachments when the desktop scene is unavailable", async () => {
    vi.stubGlobal("location", new URL("beings://chat/"));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const state = new ChatState(), runtime = createChatRuntime(state);
    const files = [{ name: "notes.txt", type: "text/plain", size: 3, base64: "YWJj" }];
    state.draft = "暂存的消息";
    // Populate the composer through its runtime API, not a render-only field.
    vi.stubGlobal('FileReader', class {
      result = 'data:text/plain;base64,YWJj';
      readyState = 2;
      onload = () => {};
      readAsDataURL() { this.onload(); }
    });
    runtime.handleFiles([new File(['abc'], 'notes.txt', { type: 'text/plain' })]);
    await flush();
    try {
      await runtime.send(state.draft, files);
      expect(fetch).not.toHaveBeenCalled();
      expect(state.draft).toBe("暂存的消息");
      expect(state.files).toEqual([expect.objectContaining({name:'notes.txt',type:'text/plain',size:3,base64:'',blob:expect.any(Blob)})]);
      expect(state.items).toEqual([expect.objectContaining({ role: "system", text: expect.stringContaining("客户端对话不可用") })]);
      expect(state.streaming).toBe(false);
    } finally { runtime.dispose(); }
  });
});

describe("React Markdown boundary", () => {
  it("keeps escaped tool names intact and links only standalone places", () => {
    const content = "调用 portal\\_work 和 portal\\_exec，在 Portal 查看。";
    const html = renderToStaticMarkup(createElement(Markdown, { content, chat: true, onPlace: () => {} }));
    expect(html).toContain("调用 portal_work 和 portal_exec，在 ");
    expect(html).toContain(">Portal</button>");
    expect(markdownText(content)).toBe("调用 portal_work 和 portal_exec，在 Portal 查看。");
  });

  it.each([
    "- [Open](/bonfire)",
    "| Where |\n| --- |\n| [Open](/bonfire) |",
  ])("prioritizes an explicit nested place link over an earlier keyword in %s", nested => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        content: "bonfire\n\n" + nested,
        onPlace: () => {},
      }),
    );
    expect(html).toContain("<p>bonfire</p>");
    expect(html.match(/class="chat-place-link"/g)).toHaveLength(1);
    expect(html).toContain(">Open</a>");
  });
  it("renders tables, highlighted code and text without executable HTML or unsafe links", () => {
    const content =
      '```javascript\nconst message = "<img onerror=alert(1)>";\n```\n\n| One | Two |\n| --- | --- |\n| A | B |\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n[x](https://user:password@example.com)';
    const html = renderToStaticMarkup(
      createElement(Markdown, { content, chat: true }),
    );
    expect(html).toContain("<table>");
    expect(html).toContain("hljs-keyword");
    expect(html).not.toMatch(
      /<script|<img|href="javascript:|href="https:\/\/user:/,
    );
    expect(html).toContain("&lt;script&gt;");
  });
  it("keeps code references inert and decorates only the first eligible place mention", () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        content: "`seeds`\n\nseeds and seeds",
        chat: true,
        onPlace: () => {},
      }),
    );
    expect(html.match(/class="chat-place-link"/g)).toHaveLength(1);
    expect(html).toContain("<code>seeds</code>");
    expect(markdownText("**标题** &amp; [链接](https://example.com)")).toBe(
      "标题 & 链接",
    );
  });
});
