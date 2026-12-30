import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatState } from "../../desktop/renderer/chat/models/chat";
import { ChatHost } from "../../desktop/renderer/shared/services/chat-host";
import { sceneItems } from "../../desktop/renderer/chat/models/scenes";
import { createChatRuntime } from "../support/scene-runtime";
import { HistoryCache, type HistoryMessage } from "../../desktop/renderer/chat/history/history-cache";

const oldScene = { sceneId: "old-room", strict: true };
const old: HistoryMessage[] = [
  { seq: 1, role: "user", content: "几天前的问题", scene_id: "old-room", at: "2026-10-01T01:00:00Z" },
  { seq: 2, role: "being", content: "几天前的回复", scene_id: "old-room", at: "2026-10-01T01:00:01Z" },
  { seq: 3, role: "being", content: "[breath yielded]", type: "marker", scene_id: "old-room" },
];
const recent: HistoryMessage[] = Array.from({ length: 300 }, (_, i) => ({
  seq: i + 101, role: "being", content: `其他场景 ${i}`, scene_id: "recent-room", at: "2026-10-08T01:00:00Z",
}));
let network: HistoryMessage[], unavailable: boolean, queries: URL[], active: any;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("location", new URL("https://fixture.test/chat.html?scene_id=old-room&scene_strict=1"));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.spyOn(HistoryCache.prototype, "read").mockResolvedValue({ messages: recent, lastSeq: 400 });
  vi.spyOn(HistoryCache.prototype, "readScene").mockImplementation(async id => id === "old-room" ? old : recent);
  vi.spyOn(HistoryCache.prototype, "write").mockResolvedValue();
  network = []; unavailable = false; queries = []; active = null;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/history") {
      queries.push(url);
      if (unavailable) return Response.json({ error: "offline" }, { status: 503 });
      return Response.json({ messages: network.filter(m => m.seq > Number(url.searchParams.get("after") || 0)) });
    }
    if (url.pathname === "/api/stream/active") return active ? Response.json(active) : new Response(null, { status: 204 });
    if (url.pathname === "/api/chat/stream") return Response.json({ accepted: true }, { status: 202 });
    if (url.pathname === "/health") return new Response("OK fixture");
    return Response.json({ sbs_enabled: false });
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const visible = (state: ChatState) => sceneItems(state.items, "current", state.currentScene);
async function start(runtime: ReturnType<typeof createChatRuntime>) {
  const starting = runtime.start();
  await vi.advanceTimersByTimeAsync(600);
  await starting;
}

describe("scene history cache fallback", () => {
  it('polls for new messages without reloading the same cached scene or invalidating settled rows', async () => {
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime);
      const revision = state.historyRevision;
      const reads = vi.mocked(HistoryCache.prototype.readScene).mock.calls.length;
      queries.length = 0;
      await vi.advanceTimersByTimeAsync(21000);
      expect(queries).toHaveLength(2);
      expect(HistoryCache.prototype.readScene).toHaveBeenCalledTimes(reads);
      expect(state.historyRevision).toBe(revision);
      network = [{seq: 401, role: 'being', content: 'new reply', scene_id: 'old-room'}];
      await vi.advanceTimersByTimeAsync(10000);
      expect(visible(state).at(-1)).toMatchObject({ text: 'new reply' });
    } finally { runtime.dispose(); }
  });
  it.each(["cache", "network"])("restores %s history without adding a trailing divider", async source => {
    vi.mocked(HistoryCache.prototype.read).mockResolvedValue(
      source === "cache" ? { messages: old, lastSeq: 3 } : null,
    );
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
    if (source === "network") network = old;
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime);
      expect(state.items.map(item => item.kind)).toEqual(["message", "message", "separator"]);
      expect(state.items.at(-1)).toMatchObject({ historySeq: 3, handoffMarker: true });
    } finally { runtime.dispose(); }
  });

  it("isolates attachment views for linked accounts without sending the cache scope upstream", async () => {
    const endpoint = "https://fixture.test/being";
    const stored = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => stored.get(key),
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const id = "msg_" + "a".repeat(64);
    const original = fetch;
    const requests: (string | null)[] = [];
    vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
      if (new URL(input).pathname === "/api/attachment-messages/" + id) {
        requests.push(new Headers(init.headers).get("X-Portal-Being-Endpoint"));
        return Response.json({
          version: 1, message_id: id, scene_id: "old-room", channel: "portal",
          created_at: 1, delivery_status: "accepted", parts: [{type: "text", text: String(requests.length)}],
        });
      }
      return original(input, init);
    });
    vi.mocked(HistoryCache.prototype.read).mockResolvedValue(null);
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
    network = [{ ...old[0], content: "[attachment-message:v1:" + id + "]" }];
    for (const account of ["a", "b", "a"]) {
      const params = new URLSearchParams({
        history_scope: endpoint, scene_id: "old-room",
        chat_cache_scope: "loom:" + account + ":" + encodeURIComponent(endpoint),
      });
      const host = new ChatHost("beings://chat/?" + params, {
        ready: vi.fn(), openExamples: vi.fn(), edit: vi.fn(), copyText: vi.fn(),
      });
      const state = new ChatState(undefined, host);
      const runtime = createChatRuntime(state);
      try {
        await start(runtime);
        const row = visible(state).find(item => item.kind === "message" && item.role === "user");
        expect(row?.kind === "message" && row.attachmentViews?.[0].parts).toEqual([
          { type: "text", text: account === "a" ? "1" : "2" },
        ]);
      } finally { runtime.dispose(); }
    }
    expect(requests).toEqual([endpoint, endpoint]);
  });

  it('hydrates local history when a preserving refresh wins startup without clearing live messages', async () => {
    const state = new ChatState(), runtime = createChatRuntime(state);
    const live = {kind:'message' as const,id:'pending-local',role:'user' as const,text:'尚未确认的消息',
      sceneId:'old-room',streaming:false,timestamp:'',label:'you',consecutive:false,createdAt:Date.now()};
    state.items.push(live);
    try {
      await runtime.refreshHistory();
      expect(visible(state).filter(m => m.kind === 'message').map(m => m.text))
        .toEqual([old[0].content, old[1].content, live.text]);
      expect(state.items).toContain(live);
      // Probe the history version before using a legacy cache's cursor.
      expect(queries.map(url => url.searchParams.get('after'))).toEqual([null, '400']);
      await start(runtime);
      expect(HistoryCache.prototype.read).toHaveBeenCalledTimes(1);
      expect(state.items).toContain(live);
      expect(visible(state).filter(m => m.kind === 'message')).toHaveLength(3);
    } finally { runtime.dispose(); }
  });

  it('retries from the cached cursor when the first legacy gap request fails', async () => {
    network = [401, 402, 403].map(seq => ({ ...old[0], seq, content: String(seq) }));
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ messages: [network[2]] }))
      .mockResolvedValueOnce(Response.json({ error: 'busy' }, { status: 503 }));
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await runtime.refreshHistory();
      expect(state.historyLoadFailed).toBe(true);
      expect(HistoryCache.prototype.write).not.toHaveBeenCalled();
      await runtime.refreshHistory();
      expect(queries[0].searchParams.get('after')).toBe('400');
      expect(visible(state).filter(item => item.kind === 'message').map(item => item.historySeq))
        .toEqual([1, 2, 401, 402, 403]);
      expect(state.historyLoadFailed).toBe(false);
    } finally { runtime.dispose(); }
  });

  it.each(['503', 'offline'])('keeps the legacy probe overlap even if the incremental read fails (%s)', async failure => {
    const row = (seq: number) => ({ ...old[0], seq, content: String(seq) });
    vi.mocked(HistoryCache.prototype.read).mockResolvedValue({ messages: [row(3), row(5)], lastSeq: 5 });
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
    network = [4, 5, 6, 7].map(row);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ messages: network }));
    if (failure === '503') vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    else vi.mocked(fetch).mockRejectedValueOnce(new TypeError('offline'));
    const state = new ChatState(), runtime = createChatRuntime(state);
    const seqs = () => visible(state).filter(row => row.kind === 'message').map(row => row.historySeq);
    try {
      await runtime.refreshHistory();
      expect(state.historyLoadFailed).toBe(true);
      expect(seqs()).toEqual([3, 4, 5]);
      expect(HistoryCache.prototype.write).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ seq: 4 })]), 5);
      network = [6, 7].map(row);
      await runtime.refreshHistory();
      expect(queries[0].searchParams.get('after')).toBe('5');
      expect(seqs()).toEqual([3, 4, 5, 6, 7]);
      expect(state.historyLoadFailed).toBe(false);
    } finally { runtime.dispose(); }
  });

  it('clears one-message form edits in all scenes on epoch change without losing drafts or the preference', async () => {
    vi.mocked(HistoryCache.prototype.read).mockResolvedValue(null);
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
    const state = new ChatState(), runtime = createChatRuntime(state);
    state.intelligentUIEnabled = true;
    try {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ history_epoch: 'old', messages: [] }));
      await runtime.refreshHistory();
      state.draft = 'first draft';
      state.setIntelligentUIForMessage(true);
      await runtime.selectScene({ sceneId: 'other-room', strict: true });
      state.draft = 'second draft';
      state.setIntelligentUIForMessage(true);
      await runtime.refreshHistory();
      expect(state.intelligentUIForMessage).toBe(true);
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ history_epoch: 'new', messages: [] }));
      await runtime.refreshHistory();
      expect(state.historyEpoch).toBe('new');
      expect(state.draft).toBe('second draft');
      expect(state.intelligentUIForMessage).toBe(false);
      await runtime.selectScene(oldScene);
      expect(state.draft).toBe('first draft');
      expect(state.intelligentUIForMessage).toBe(false);
      expect(state.intelligentUIEnabled).toBe(true);
    } finally { runtime.dispose(); }
  });

  it('isolates both form storage keys by history epoch and preserves unversioned keys', () => {
    const state = new ChatState();
    const keys = () => [
      state.intelligentUIStorageKey('scope', 'old-room'),
      state.intelligentUIStorageKey('scope', 'old-room', 1),
    ];
    expect(keys()).toEqual([
      JSON.stringify(['scope', state.name, 'old-room']),
      JSON.stringify(['scope', state.name, 'old-room', 1]),
    ]);
    state.historyEpoch = 'old';
    const previous = keys();
    state.historyEpoch = 'new';
    expect(keys()[0]).not.toBe(previous[0]);
    expect(keys()[1]).not.toBe(previous[1]);
  });

  it.each([409, 200])('restarts from the latest page when a history cursor changes epoch (%s)', async status => {
    vi.mocked(HistoryCache.prototype.read).mockResolvedValue(null);
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
    const requests: [string | null, string | null][] = [];
    const original = fetch;
    let epoch = 'old';
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const url = new URL(input);
      if (url.pathname !== '/api/history') return original(input, init);
      const cursor = url.searchParams.get('after');
      const requestedEpoch = url.searchParams.get('history_epoch');
      requests.push([cursor, requestedEpoch]);
      if (cursor && requestedEpoch !== epoch)
        return Response.json({code: 'history_cursor_expired', history_epoch: epoch}, {status});
      return Response.json({
        history_epoch: epoch,
        messages: cursor ? [] : [{...old[0], content: epoch}],
      });
    });
    const changed = vi.fn();
    const state = new ChatState(), runtime = createChatRuntime(state, {onHistoryEpochChanged: changed});
    try {
      await start(runtime);
      expect(state.historyEpoch).toBe('old');
      const selected = JSON.stringify({ surfaceId: 'previous', revision: 1, values: { field: 'old' } });
      state.recordIntelligentUISnapshot('old-room', selected, true);
      state.recordIntelligentUISnapshot('other-room', selected, true);
      const cached = runtime.historySearchCache();
      expect(visible(state).filter(row => row.kind === 'message').map(row => row.text)).toEqual(['old']);
      epoch = 'new+/=';
      await runtime.refreshHistory();
      expect(runtime.historySearchCache()).not.toBe(cached);
      expect(runtime.historySearchCache().epoch).toBe(epoch);
      expect(state.historyEpoch).toBe(epoch);
      expect(state.intelligentUISnapshots).toEqual({});
      const current = JSON.stringify({ surfaceId: 'current', revision: 1 });
      state.recordIntelligentUISnapshot('old-room', current);
      expect(state.intelligentUISnapshots['old-room']).toBe(current);
      expect(changed).toHaveBeenCalledTimes(2);
      expect(visible(state).filter(row => row.kind === 'message').map(row => row.text)).toEqual([epoch]);
      await runtime.refreshHistory();
      expect(state.intelligentUISnapshots['old-room']).toBe(current);
      expect(requests.slice(-3)).toEqual([['1', 'old'], [null, null], ['1', epoch]]);
    } finally { runtime.dispose(); }
  });

  it('does not import different history after the user confirmed the previous epoch', async () => {
    const url = new URL('beings://chat/?scene_id=old-room');
    const endpoint = 'https://fixture.test/being';
    url.searchParams.set('history_scope', endpoint);
    url.searchParams.set('chat_cache_scope', 'loom:account:' + encodeURIComponent(endpoint));
    vi.stubGlobal('location', url);
    vi.spyOn(HistoryCache.prototype, 'legacyImportComplete').mockResolvedValue(false);
    vi.spyOn(HistoryCache.prototype, 'legacyImportAvailable').mockResolvedValue(true);
    const copy = vi.spyOn(HistoryCache.prototype, 'importLegacy').mockResolvedValue({
      importedCount: 0, skippedCount: 0,
    });
    const runtime = createChatRuntime(new ChatState());
    try {
      await start(runtime);
      expect(await runtime.legacyHistoryAvailable()).toBe(true);
      expect(copy).not.toHaveBeenCalled();
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({history_epoch: 'replacement', messages: []}));
      await expect(runtime.importLegacyHistory()).rejects.toThrow('当前对话已切换');
      expect(copy).not.toHaveBeenCalled();
    } finally { runtime.dispose(); }
  });

  it('seeks an older cached target while offline without requesting history', async () => {
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
    vi.spyOn(HistoryCache.prototype, 'readAround').mockResolvedValue(old);
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime); unavailable = true;
      const count = queries.length;
      expect(await runtime.loadHistoryTarget(1, 'old-room')).toBe(true);
      expect(queries).toHaveLength(count);
      expect(visible(state).filter(m => m.kind === 'message').map(m => m.historySeq)).toEqual([1,2]);
    } finally { runtime.dispose(); }
  });
  it('fetches an uncached target by seq without advancing the forward sync cursor', async () => {
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
    vi.spyOn(HistoryCache.prototype, 'readAround').mockResolvedValue([]);
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime);
      network = [{...old[0],seq:800},{...old[1],seq:801}];
      expect(await runtime.loadHistoryTarget(800,'old-room')).toBe(true);
      expect(queries.at(-1)?.searchParams.get('after')).toBe('799');
      expect(queries.at(-1)?.searchParams.get('limit')).toBe('21');
      network = [];
      await runtime.refreshHistory();
      expect(queries.at(-1)?.searchParams.get('after')).toBe('400');
      expect(await runtime.loadHistoryTarget(999,'old-room')).toBe(false);
    } finally { runtime.dispose(); }
  });
  it('retries a failed upward read and fills a capped page without moving the sync cursor', async () => {
    vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime);
      unavailable = true;
      expect(await runtime.loadOlderHistory(81)).toBeNull();
      unavailable = false;
      const rows = Array.from({ length: 40 }, (_, i) => ({ ...old[0], seq: 41 + i }));
      const get = vi.mocked(fetch);
      get.mockResolvedValueOnce(Response.json({ messages: rows.slice(0, 15) }));
      get.mockResolvedValueOnce(Response.json({ messages: rows.slice(15) }));
      expect(await runtime.loadOlderHistory(81)).toBe(40);
      expect(get.mock.calls.slice(-2).map(([url]) => new URL(String(url)).searchParams.get('after'))).toEqual(['40', '55']);
      expect(HistoryCache.prototype.write).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({seq:80})]), 0);
      await runtime.refreshHistory();
      expect(queries.at(-1)?.searchParams.get('after')).toBe('400');
    } finally { runtime.dispose(); }
  });

  it('discards an older page if its scene changes while the request is in flight', async () => {
    vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime);
      vi.mocked(fetch).mockImplementationOnce(async () => {
        state.currentScene = { sceneId: 'another-room', strict: true };
        return Response.json({messages: [{...old[0], seq:80}]});
      });
      expect(await runtime.loadOlderHistory(81)).toBeNull();
      expect(state.items.some(item => item.kind==='message' && item.historySeq===80)).toBe(false);
    } finally { runtime.dispose(); }
  });

  it('loads older cached rows on demand without moving the forward sync cursor',async()=>{
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([{...old[0],seq:51},{...old[1],seq:52}]);
    const page=vi.spyOn(HistoryCache.prototype,'readBefore').mockResolvedValue([{seq:1,role:'user',content:'更早的问题',scene_id:'old-room'}]);
    const state=new ChatState(),runtime=createChatRuntime(state);
    try{
      await start(runtime);expect(page).not.toHaveBeenCalled();
      expect(await runtime.loadOlderHistory()).toBe(1);
      expect(page).toHaveBeenCalledWith(52,40,expect.any(Function),{direction:'prev'});
      const include=page.mock.calls[0][2]!;
      expect(include({seq:0,role:'user',content:'',scene_id:'other'})).toBe(false);
      expect(visible(state).some((item:any)=>item.text==='更早的问题')).toBe(true);
      await runtime.loadOlderHistory(1);
      expect(page).toHaveBeenLastCalledWith(1,40,expect.any(Function),{direction:'prev'});
      await runtime.refreshHistory();expect(queries.at(-1)?.searchParams.get('after')).toBe('400');
    }finally{runtime.dispose();}
  });

  it("fills cache gaps inside the initial window and merges overlapping network history once", async () => {
    const middle: HistoryMessage = { seq: 150, role: "user", content: "缓存窗口内的旧场景消息", scene_id: "old-room" };
    vi.mocked(HistoryCache.prototype.read).mockResolvedValue({
      messages: recent.filter(message => message.seq !== middle.seq), lastSeq: 400,
    });
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([...old, middle]);
    network = [middle, { seq: 401, role: "being", content: "接口新增回复", scene_id: "old-room" }];
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime);
      await runtime.refreshHistory();
      await runtime.selectScene({ sceneId: "recent-room", strict: true });
      await runtime.selectScene(oldScene);
      expect(visible(state).filter(m => m.kind === "message").map(m => m.text))
        .toEqual([old[0].content, old[1].content, middle.content, "接口新增回复"]);
      expect(HistoryCache.prototype.read).toHaveBeenCalledWith(60);
      expect(HistoryCache.prototype.readScene).toHaveBeenCalledWith("old-room",60);
      expect(state.items.filter(item => item.kind === "message" && item.historySeq === 150)).toHaveLength(1);
      expect(state.items.filter(item => item.kind === "message" && item.historySeq === 401)).toHaveLength(1);
    } finally { runtime.dispose(); }
  });

  it("does not treat a delayed cached reply as completion of a newly queued request", async () => {
    vi.mocked(HistoryCache.prototype.readScene).mockResolvedValueOnce([]);
    const activity = vi.fn();
    const state = new ChatState(), runtime = createChatRuntime(state, { onSceneActivity: activity });
    try {
      await start(runtime);
      await runtime.send("今天的新问题");
      await vi.advanceTimersByTimeAsync(0);
      await runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(2200);
      expect(visible(state).filter(m => m.kind === "message").map(m => m.text))
        .toEqual([old[0].content, old[1].content, "今天的新问题"]);
      expect(activity.mock.calls.at(-1)?.[0]["old-room"]).toBe("queued");
      network.push({ seq: 401, role: "being", content: "今天的新回复", scene_id: "old-room" });
      await vi.advanceTimersByTimeAsync(4000);
      expect(activity.mock.calls.at(-1)?.[0]["old-room"]).toBe("done");
    } finally { runtime.dispose(); }
  });

  it.each([false, true])("restores an old scene outside the global window when history is empty or unavailable (%s)", async offline => {
    unavailable = offline;
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      await start(runtime);
      expect(visible(state).filter(m => m.kind === "message").map(m => m.text)).toEqual(["几天前的问题", "几天前的回复"]);
      expect(state.items.filter(m => m.kind === "message").slice(0, 3).map(m => m.historySeq)).toEqual([1, 2, 101]);
      await runtime.refreshHistory();
      expect(state.items.filter(m => m.kind === "separator" && m.handoffMarker)).toHaveLength(1);
      expect(visible(state).filter(m => m.kind === "separator" && m.handoffMarker)).toHaveLength(0);
      expect(visible(state).filter(m => m.kind === "message")).toHaveLength(2);
      expect(queries.filter(url => url.searchParams.has("after")).every(url => url.searchParams.get("after") === "400")).toBe(true);
    } finally { runtime.dispose(); }
  });

  it("restores switched scenes without duplicating overlaps, clearing live objects, or skipping new messages", async () => {
    const state = new ChatState();
    state.currentScene = { sceneId: "recent-room", strict: true };
    const runtime = createChatRuntime(state);
    try {
      await start(runtime);
      const live = { kind: "message" as const, id: "live", role: "being" as const, text: "正在生成", streaming: true,
        timestamp: "", createdAt: Date.now(), sceneId: "recent-room", label: "being", consecutive: false };
      state.items.push(live);
      state.draft = "保留草稿";
      await runtime.selectScene(oldScene);
      expect(visible(state).filter(m => m.kind === "message").map(m => m.text)).toEqual([old[0].content, old[1].content]);
      await runtime.selectScene({ sceneId: "recent-room", strict: true });
      expect(state.items).toContain(live);
      expect(live.streaming).toBe(true);
      expect(state.draft).toBe("保留草稿");
      expect(visible(state).filter(m => m.kind === "message")).toHaveLength(301);
      network.push({ seq: 401, role: "being", content: "新消息", scene_id: "old-room" });
      await runtime.selectScene(oldScene);
      await runtime.refreshHistory();
      await runtime.refreshHistory();
      expect(visible(state).filter(m => m.kind === "message").map(m => m.text)).toEqual([old[0].content, old[1].content, "新消息"]);
      expect(queries.at(-1)?.searchParams.get("after")).toBe("401");
    } finally { runtime.dispose(); }
  });
});

it('fills disjoint cached history after search without duplicates or moving the sync cursor', async () => {
  const rows: HistoryMessage[] = Array.from({length:200},(_,i)=>({seq:i+1,role:'being',content:`row ${i+1}`,scene_id:'old-room'}));
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({messages:rows.slice(-60),lastSeq:200});
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue(rows.slice(-60));
  vi.spyOn(HistoryCache.prototype,'readBefore').mockImplementation(async(before,limit,include)=>
    rows.filter(row=>row.seq<before && (!include || include(row))).slice(-limit));
  const state=new ChatState(),runtime=createChatRuntime(state);
  try {
    await start(runtime);
    runtime.revealHistory(rows.slice(19,40));
    state.historyScope='all';
    const result = state.items.find(item=>item.kind==='message' && item.historySeq===30);
    expect(await runtime.loadOlderHistory()).toBe(40);
    expect(state.items.some(item=>item.kind==='message' && item.historySeq===101)).toBe(true);
    for(let page=0;page<5;page++)await runtime.loadOlderHistory();
    expect(state.items.filter(item=>item.kind==='message').map(item=>item.historySeq)).toEqual(rows.map(row=>row.seq));
    expect(state.items.find(item=>item.kind==='message' && item.historySeq===30)).toBe(result);
    expect(await runtime.loadOlderHistory()).toBe(0);
    await runtime.refreshHistory();
    expect(queries.at(-1)?.searchParams.get('after')).toBe('200');
  }finally{runtime.dispose();}
});


it('restores cached questions AND replies while an unaddressed SBS stream is active', async () => {
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    active = { stream_id: 'autonomous', origin: 'callback', scene_id: null, finished: false, next_seq: 2,
      events: [{ seq: 1, event: 'tool_use', data: { scene_id: null, name: 'wait', input: {} } }] };
    await vi.advanceTimersByTimeAsync(10020);
    expect(state.sbsStreamingOrigin).toBe('callback');
    vi.mocked(HistoryCache.prototype.readScene).mockImplementation(async id => id === 'old-room' ? old : []);
    await runtime.refreshHistory();
    expect(visible(state).filter(item => item.kind === 'message').map(item => item.text)).toEqual(['几天前的问题', '几天前的回复']);
    network = [
      { seq: 401, role: 'user', scene_id: 'old-room', content: '历史中的另一个问题' },
      { seq: 402, role: 'being', scene_id: 'old-room', content: '历史中的另一个回复' },
      { seq: 403, role: 'being', scene_id: 'other-room', content: '另一个场景的回复' },
    ];
    await runtime.refreshHistory();
    expect(visible(state).filter(item => item.kind === 'message').map(item => item.text)).toEqual(['几天前的问题', '几天前的回复', '历史中的另一个问题', '历史中的另一个回复']);
    await runtime.selectScene({ sceneId: 'other-room', strict: true });
    expect(visible(state).filter(item => item.kind === 'message').map(item => item.text)).toEqual(['另一个场景的回复']);
    await runtime.selectScene(oldScene);
    await runtime.refreshHistory();
    expect(state.items.filter(item => item.kind === 'message' && item.historySeq === 402)).toHaveLength(1);
  } finally { runtime.dispose(); }
});

it('renders the selected cached scene before a pending history request resolves', async () => {
  const originalFetch = fetch;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (new URL(input).pathname === '/api/history') await pending;
    return originalFetch(input, init);
  }));
  const state = new ChatState(), runtime = createChatRuntime(state);
  const starting = runtime.start();
  try {
    await vi.advanceTimersByTimeAsync(50);
    expect(visible(state).filter(item => item.kind === 'message').map(item => item.text))
      .toEqual(['几天前的问题', '几天前的回复']);
  } finally { release(); await starting; runtime.dispose(); }
});

it('unions overlapping and unordered history by seq without deleting cache-only replies', async () => {
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({ messages: recent.filter(row => row.seq !== 399), lastSeq: 400 });
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    const rows: HistoryMessage[] = [
      { seq: 402, role: 'being', content: '新回复', scene_id: 'old-room' },
      { seq: 399, role: 'being', content: '此前缺失的回复', scene_id: 'old-room' },
      { seq: 401, role: 'user', content: '新问题', scene_id: 'old-room' },
    ];
    const originalFetch = fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if (new URL(input).pathname === '/api/history') return Response.json({ messages: [...rows, rows[0]] });
      return originalFetch(input, init);
    }));
    await runtime.refreshHistory();
    // The response overlaps after=400. It cannot establish that 400 is absent.
    expect(runtime.historySearchCache().coversRemoteGap(399, 401)).toBe(false);
    await runtime.refreshHistory();
    expect(visible(state).filter(item => item.kind === 'message').map(item => [item.historySeq, item.text]))
      .toEqual([[1, '几天前的问题'], [2, '几天前的回复'], [399, '此前缺失的回复'], [401, '新问题'], [402, '新回复']]);
  } finally { runtime.dispose(); }
});

it('keeps a search target in sequence when a large catch-up overlaps it across scenes and pages', async () => {
  const rows = Array.from({ length: 1200 }, (_, i) => ({
    ...old[1], seq: 401 + i, content: `reply ${401 + i}`, from: 'final',
    scene_id: i % 4 === 0 ? 'other-room' : 'old-room',
  }));
  rows[1199].at = '2026-10-01T01:10:00Z';
  const partial = { ...rows[599], content: 'unfinished reply', from: 'partial' };
  vi.spyOn(HistoryCache.prototype, 'readAround').mockResolvedValue([partial]);
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    expect(await runtime.loadHistoryTarget(1000, 'old-room')).toBe(true);
    const target = visible(state).at(-1)!;
    expect(target).toMatchObject({ historySeq: 1000, text: partial.content });
    state.historyLimit = 1000;
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ messages: rows.slice(0, 600).reverse() }))
      .mockResolvedValueOnce(Response.json({ messages: [partial, ...rows.slice(600)] }));
    await runtime.refreshHistory();
    const added = state.items.flatMap(item =>
      item.kind === 'message' && item.historySeq && item.historySeq > 400 ? [item.historySeq] : [],
    );
    expect(added).toEqual(rows.map(row => row.seq));
    const messages = visible(state).filter(item => item.kind === 'message');
    expect(messages.map(item => item.historySeq)).toEqual([
      1, 2, ...rows.filter(row => row.scene_id === 'old-room').map(row => row.seq),
    ]);
    expect(messages.find(item => item.historySeq === 1000)).toMatchObject({
      id: target.id, text: 'reply 1000', persistedFrom: 'final',
    });
    expect(messages.slice(-2)).toMatchObject([
      { historySeq: 1599, consecutive: true }, { historySeq: 1600, consecutive: false },
    ]);
    expect(queries.at(-1)?.searchParams.get('after')).toBe('1600');
  } finally { runtime.dispose(); }
});

it('retains successful incremental pages when a later page fails, then resumes at the saved seq', async () => {
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    const originalFetch = fetch;
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === '/api/history') {
        const after = Number(url.searchParams.get('after'));
        if (after === 400) return Response.json({ messages: [{ seq: 401, role: 'user', content: '分页提问', scene_id: 'old-room' }] });
        if (fail) throw new Error('lost connection on second page');
        return Response.json({ messages: after === 401 ? [{ seq: 402, role: 'being', content: '分页回复', scene_id: 'old-room' }] : [] });
      }
      return originalFetch(input, init);
    }));
    await runtime.refreshHistory();
    expect(visible(state).filter(item => item.kind === 'message').map(item => item.historySeq)).toEqual([1, 2, 401]);
    expect(HistoryCache.prototype.write).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ seq: 401 })]), 401);
    fail = false;
    await runtime.refreshHistory();
    expect(visible(state).filter(item => item.kind === 'message').map(item => item.historySeq)).toEqual([1, 2, 401, 402]);
  } finally { runtime.dispose(); }
});

it('fills an uncached interval before accepting an older disconnected cache hit', async () => {
  const all = Array.from({ length: 100 }, (_, i) => ({
    ...old[0],
    seq: i + 1,
    content: 'msg' + (i + 1),
  }));
  const cached = [...all.slice(0, 5), ...all.slice(40)];
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({
    messages: cached.slice(-60),
    lastSeq: 100,
  });
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue(cached.slice(-60));
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockImplementation(
    async (before, limit, include, window) =>
      cached
        .filter((row) => row.seq < before && row.seq > (window?.after ?? 0))
        .reverse()
        .filter((row) => !include || include(row))
        .slice(0, limit)
        .reverse(),
  );
  const state = new ChatState(),
    runtime = createChatRuntime(state);
  try {
    await start(runtime);
    network = all;
    const sequences = () =>
      visible(state).flatMap((row) =>
        row.kind === 'message' && row.historySeq ? [row.historySeq] : [],
      );
    unavailable = true;
    expect(await runtime.loadOlderHistory(41)).toBeNull();
    expect(sequences()[0]).toBe(41);
    unavailable = false;
    for (let i = 0; i < 3; i++) {
      if (!(await runtime.loadOlderHistory(sequences()[0]))) break;
    }
    expect(sequences()).toEqual(all.map((row) => row.seq));
    await runtime.refreshHistory();
    expect(queries.at(-1)?.searchParams.get('after')).toBe('100');
  } finally {
    runtime.dispose();
  }
});

it.each(['prev', 'next'])('repairs a visible search gap from the %s edge before eviction', async direction => {
  const rows = Array.from({length: 7}, (_, i) => ({
    ...old[0], seq: i + 1, content: 'row ' + (i + 1), scene_id: i % 2 ? 'other' : 'old-room',
  }));
  const edges = [rows[0], rows[6]];
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({messages: edges, lastSeq: 7});
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue(edges);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    network = rows;
    const messages = () => visible(state).filter(item => item.kind === 'message');
    const edge = messages()[direction === 'prev' ? 1 : 0];
    const stop = runtime.observeTranscript([edge.id], () => false);
    await vi.advanceTimersByTimeAsync(1);
    expect(messages().map(row => row.historySeq)).toEqual([1, 3, 5, 7]);
    expect(HistoryCache.prototype.write).toHaveBeenCalledWith(rows.slice(1, 6), 0);
    stop();
  } finally { runtime.dispose(); }
});

it.each(['scene', 'dispose', 'unmount', 'overlap'])('owns pending transcript reads across %s', async change => {
  const state = new ChatState(), runtime = createChatRuntime(state);
  let finish!: (rows: HistoryMessage[]) => void;
  const read = vi.spyOn(HistoryCache.prototype, 'readMessages').mockReturnValue(
    new Promise(resolve => { finish = resolve; }),
  );
  try {
    await start(runtime);
    const message = visible(state).find(item => item.kind === 'message')!;
    message.archived = true;
    message.text = '';
    const stop = runtime.observeTranscript([message.id], () => true);
    if (change === 'scene') state.currentScene = {sceneId: 'another-room', strict: true};
    if (change === 'dispose') runtime.dispose();
    if (change === 'unmount') stop();
    if (change === 'overlap') {
      runtime.observeTranscript([message.id], () => true);
      stop();
    }
    finish(old);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledOnce();
    expect(message.text).toBe(change === 'overlap' ? old[0].content : '');
    expect(message.archived).toBe(change !== 'overlap');
  } finally { if (change !== 'dispose') runtime.dispose(); }
});

it('discards an older page superseded within the same scene', async () => {
  const state = new ChatState(), runtime = createChatRuntime(state);
  let release!: (rows: HistoryMessage[]) => void;
  const page = vi.spyOn(HistoryCache.prototype, 'readBefore')
    .mockReturnValueOnce(new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce([]);
  try {
    await start(runtime);
    const earlier = runtime.loadOlderHistory(81);
    const latest = runtime.loadOlderHistory(1);
    expect(await latest).toBe(0);
    release([{...old[0], seq: 80}]);
    expect(await earlier).toBeNull();
    expect(page).toHaveBeenCalledTimes(2);
    expect(visible(state).some(row => row.kind === 'message' && row.historySeq === 80)).toBe(false);
  } finally { runtime.dispose(); }
});

it('keeps older history reachable across a full interval of absent sequences', async () => {
  const latest = { ...old[0], seq: 121, content: 'latest' };
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({ messages: [latest], lastSeq: 121 });
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([latest]);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    network = [old[0], latest];
    expect(await runtime.loadOlderHistory(121)).toBe(1);
    expect(visible(state)[0]).toMatchObject({ historySeq: 1 });
  } finally { runtime.dispose(); }
});

it('ignores an older page if a search changed its boundary in the same scene', async () => {
  const latest = { ...old[0], seq: 81, content: 'latest' };
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({ messages: [latest], lastSeq: 81 });
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([latest]);
  let finish!: (rows: HistoryMessage[]) => void;
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    const pending = runtime.loadOlderHistory(81);
    runtime.revealHistory([old[0]]);
    finish([{ ...old[1], seq: 80 }]);
    expect(await pending).toBeNull();
    expect(visible(state).filter(row => row.kind === 'message').map(row => row.historySeq)).toEqual([1,81]);
  } finally { runtime.dispose(); }
});

it('does not recheck sparse neighbors while scrolling a synced page, but finds later backfills after refresh', async () => {
  const rows = [1, 5, 9, 13].map(seq => ({...old[0], seq, content: 'row ' + seq}));
  network = rows;
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue(null);
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockImplementation(async (before, limit, include, window) =>
    rows.filter(row => row.seq > (window?.after ?? 0) && row.seq < before && include?.(row)).slice(0, limit));
  const state = new ChatState(), runtime = createChatRuntime(state);
  const scroll = async () => {
    queries.length = 0;
    const stop = runtime.observeTranscript(visible(state).map(item => item.id), () => false);
    await vi.advanceTimersByTimeAsync(1);
    stop();
  };
  try {
    await start(runtime);
    await scroll();
    expect(queries).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10001);
    expect(queries.at(-1)?.searchParams.get('after')).toBe('13');
    await scroll();
    expect(queries).toHaveLength(0);
    await runtime.refreshHistory();
    await scroll();
    expect(queries).toHaveLength(1);
    await scroll();
    expect(queries).toHaveLength(0);
    network = [rows[0], rows[1], {...old[1], seq: 7}, rows[2], rows[3]];
    await runtime.refreshHistory();
    await scroll();
    expect(queries).toHaveLength(1);
    expect(visible(state).filter(item => item.kind === 'message').map(item => item.historySeq))
      .toEqual([1, 5, 7, 9, 13]);
  } finally { runtime.dispose(); }
});

it('reuses a checked server interval across local-only messages in both scroll directions', async () => {
  const local = [39439, 39445, 39470, 39486, 39504].map(seq => ({
    ...old[0], seq, content: 'row ' + seq,
  }));
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({messages: local, lastSeq: 39504});
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue(local);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockImplementation(async (before, limit, include, window) => {
    const rows = local.filter(row => row.seq > (window?.after ?? 0) && row.seq < before);
    if (window?.direction === 'prev') rows.reverse();
    const page = rows.filter(row => include?.(row)).slice(0, limit);
    return window?.direction === 'prev' ? page.reverse() : page;
  });
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    network = [local[0], local[3], local[4]];
    queries.length = 0;
    const messages = () => visible(state).filter(item => item.kind === 'message');
    for (const indices of [[0, 1, 2, 3], [2], [1], [3], [0, 1, 2, 3]]) {
      const stop = runtime.observeTranscript(indices.map(i => messages()[i].id), () => false);
      await vi.advanceTimersByTimeAsync(1);
      stop();
    }
    expect(queries.map(url => url.searchParams.get('after'))).toEqual(['39439']);
    expect(messages().map(row => row.historySeq)).toEqual(local.map(row => row.seq));
  } finally { runtime.dispose(); }
});

function stubTailHistory(source: HistoryMessage[]) {
  const original = fetch;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname !== '/api/history') return original(input, init);
    const after = Number(url.searchParams.get('after'));
    const limit = Number(url.searchParams.get('limit'));
    queries.push(url);
    return Promise.resolve(Response.json({messages: source.filter(row => row.seq > after).slice(-limit)}));
  });
}

it('recovers older rows when after returns only the newest limit rows', async () => {
  const source = Array.from({length: 180}, (_, i) => ({
    ...old[0], seq: 4 * i + 1, content: 'row ' + i,
  }));
  const tail = source.slice(-100);
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue(null);
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue([]);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
  stubTailHistory(source);
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    queries.length = 0;
    const seqs = () => visible(state).filter(row => row.kind === 'message').map(row => row.historySeq);
    expect(seqs()).toEqual(tail.map(row => row.seq));
    for (let page = 0; page < 3 && seqs()[0] !== 1; page++) {
      const count = await runtime.loadOlderHistory(seqs()[0]);
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(40);
      expect(seqs()).toEqual(source.slice(-seqs().length).map(row => row.seq));
    }
    expect(seqs()).toEqual(source.map(row => row.seq));
    expect(queries.length).toBeLessThanOrEqual(5);
    await runtime.refreshHistory();
    expect(queries.at(-1)?.searchParams.get('after')).toBe(String(source.at(-1)!.seq));
  } finally { runtime.dispose(); }
});

it('reveals the nearest newer messages after expanding a tail-limited response', async () => {
  const source = Array.from({length: 131}, (_, i) => ({
    ...old[0], seq: 120 + i, content: 'row ' + i,
  }));
  const edges = [source[0], source.at(-1)!];
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({messages: edges, lastSeq: 250});
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue(edges);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    stubTailHistory(source);
    const stop = runtime.observeTranscript([visible(state)[0].id], () => false);
    await vi.advanceTimersByTimeAsync(1);
    stop();
    expect(visible(state).filter(row => row.kind === 'message').map(row => row.historySeq))
      .toEqual([...source.slice(0, 41), source.at(-1)!].map(row => row.seq));
  } finally { runtime.dispose(); }
});

it('stops scanning a sparse visible gap when the server has reached its far edge', async () => {
  const edges = [old[0], { ...old[1], seq: 4002 }];
  vi.mocked(HistoryCache.prototype.read).mockResolvedValue({messages: edges, lastSeq: 4002});
  vi.mocked(HistoryCache.prototype.readScene).mockResolvedValue(edges);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
  const state = new ChatState(), runtime = createChatRuntime(state);
  try {
    await start(runtime);
    network = edges;
    queries.length = 0;
    const stop = runtime.observeTranscript([visible(state)[0].id], () => false);
    await vi.advanceTimersByTimeAsync(1);
    stop();
    expect(queries).toHaveLength(1);
  } finally { runtime.dispose(); }
});

it.each([true, false])('paginates with shared replies %s in the selected scene, independently of the startup scene', async show => {
  const state = new ChatState(), runtime = createChatRuntime(state);
  vi.spyOn(HistoryCache.prototype, 'readBefore').mockResolvedValue([]);
  try {
    await start(runtime);
    state.setShowSbsMessages(!show);
    await runtime.selectScene({ sceneId: 'another-room', strict: true });
    state.setShowSbsMessages(show);
    network = [{ ...old[1], scene_id: undefined, seq: 40 }];
    expect(await runtime.loadOlderHistory(41)).toBe(show ? 1 : 0);
  } finally { runtime.dispose(); }
});
