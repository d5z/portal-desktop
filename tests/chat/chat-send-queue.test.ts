import { expect, it, vi } from 'vitest';
import { createChatRuntime, createSceneRuntime } from '../support/scene-runtime';
import { ChatState, type Message } from '../../desktop/renderer/chat/models/chat';
import { SceneQueueStore, type SavedSceneSend } from '../../desktop/renderer/chat/runtime/queue';
import { AttachmentMessages } from '../../desktop/renderer/chat/attachments/services/messages';
import type { StreamRuntime } from '../../desktop/renderer/chat/runtime/stream';

const acceptSend: StreamRuntime['send'] = async (_text, _files, options) => {
  options?.queuedDelivery?.('accepted');
};

it.each([
  ['', 'save', 'final'],
  ['replacement', 'save', 'final'],
  ['replacement', 'cancel', 'final'],
  ['', 'cancel', 'original'],
])('keeps a restored edit (%j) paused after a failed %s until confirming %s', async (editText, failure, confirmed) => {
  vi.useFakeTimers();
  const read = vi.spyOn(SceneQueueStore.prototype, 'read').mockResolvedValue([{
    id: 'paused', endpoint: 'fixture', scene: {sceneId: 'a'}, text: 'original',
    editText, files: [], createdAt: 1, phase: 'queued',
  }]);
  const write = vi.spyOn(SceneQueueStore.prototype, 'write').mockResolvedValue();
  const sent = vi.fn(acceptSend);
  const state:any = {items:[],currentScene:{sceneId:'a'},draft:'',files:[],sceneTasks:[],changed:vi.fn()};
  const runtime = createSceneRuntime(state, {}, (local:any) => ({
    isBusy:()=>false,sceneActivity:()=>null,syncConnection:()=>{},dispose:()=>{},start:async()=>{},
    request:async()=>new Response(null,{status:204}),send:sent,
    stageQueuedSend(text:string,files:any[]=[],sendOptions:any={}) {
      const message = {kind:'message',id:text,role:'user',text,queued:true,...local.currentScene};
      local.items.push(message);
      return {text,files,sendOptions,message};
    },
  }));
  try {
    await runtime.start();
    await vi.advanceTimersByTimeAsync(2100);
    const [item] = state.items;
    expect(item.queuedDraft).toBe(editText);
    expect(item.canInterruptQueued).toBe(false);
    await item.interruptQueued();
    expect(write).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    write.mockRejectedValueOnce(new Error('storage full'));
    if (failure === 'cancel') {
      await item.cancelQueued();
      expect(write).toHaveBeenCalledWith('paused');
      expect(state.items).toContain(item);
      expect(item.queueNoticeTone).toBe('error');
    } else expect(await item.editQueued('final')).toBe(false);
    await vi.advanceTimersByTimeAsync(2100);
    expect(item.text).toBe('original');
    expect(item.queuedDraft).toBe(editText);
    expect(sent).not.toHaveBeenCalled();
    expect(item.canInterruptQueued).toBe(false);
    expect(await item.editQueued('updated', 'draft')).toBe(true);
    await vi.advanceTimersByTimeAsync(2100);
    expect(sent).not.toHaveBeenCalled();
    // The editor confirms the original text on Escape and the new text on save.
    expect(await item.editQueued(confirmed)).toBe(true);
    await vi.advanceTimersByTimeAsync(2100);
    expect(sent).toHaveBeenCalledExactlyOnceWith(confirmed, [], expect.any(Object));
  } finally {
    runtime.dispose();
    read.mockRestore();
    write.mockRestore();
    vi.useRealTimers();
  }
});

it.each([false, true])('removes a restored uncertain send locally and resumes the queue (attachment=%s)', async attachment => {
  vi.useFakeTimers();
  const row:any={id:'uncertain',endpoint:'fixture',scene:{sceneId:'a'},text:'上次发送',files:[],createdAt:Date.now(),phase:'sending',
    ...(attachment ? {attachment:{messageId:'msg_'+'a'.repeat(64),delivery:'unknown'}} : {})};
  const read=vi.spyOn(SceneQueueStore.prototype,'read').mockResolvedValue([row]);
  const write=vi.spyOn(SceneQueueStore.prototype,'write').mockResolvedValue();
  const get=vi.spyOn(AttachmentMessages.prototype,'get').mockRejectedValue(new Error('offline'));
  const update=vi.spyOn(AttachmentMessages.prototype,'update');
  const sent=vi.fn(acceptSend);
  const state:any={items:[],currentScene:{sceneId:'a'},draft:'',files:[],sceneTasks:[],changed:vi.fn()};
  const runtime=createSceneRuntime(state,{},(local:any)=>({
    isBusy:()=>false,sceneActivity:()=>null,syncConnection:()=>{},dispose:()=>{},start:async()=>{},
    waitForPendingFiles:async()=>{},request:async()=>new Response(null,{status:204}),send:sent,
    stageQueuedSend(text:string,files:any[]=[],sendOptions:any={}) {
      const message:any={kind:'message',id:text,role:'user',text,queued:true,...local.currentScene};
      local.items.push(message);return {text,files,sendOptions,message};
    },
  }));
  try {
    await runtime.start();
    const uncertain=state.items[0];
    await runtime.send('下一条',[]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).not.toHaveBeenCalled();
    expect(state.queued).toBe(2);
    await uncertain.cancelQueued();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledWith('uncertain');
    expect(update).not.toHaveBeenCalled();
    expect(sent).toHaveBeenCalledExactlyOnceWith('下一条',[],expect.any(Object));
    expect(state.queued).toBe(0);
    expect(state.items).not.toContain(uncertain);
  } finally {runtime.dispose();read.mockRestore();write.mockRestore();get.mockRestore();update.mockRestore();vi.useRealTimers();}
});

it.each([undefined, 'en'])('explains a restored failed send from %s and clears its status on removal', async errorLocale => {
  const row:any={id:'failed',endpoint:'fixture',scene:{sceneId:'a'},text:'附件任务',files:[],createdAt:1,phase:'failed',errorLocale,error:errorLocale ? 'Cannot parse report.pdf' : '附件解析失败：report.pdf'};
  const read=vi.spyOn(SceneQueueStore.prototype,'read').mockResolvedValue([row]);
  const write=vi.spyOn(SceneQueueStore.prototype,'write').mockResolvedValue();
  const activity=vi.fn();
  const state:any={items:[],currentScene:{sceneId:'a'},draft:'',files:[],sceneTasks:[],changed:vi.fn()};
  const runtime=createSceneRuntime(state,{onSceneActivity:activity},(local:any)=>({
    isBusy:()=>false,sceneActivity:()=> 'done',syncConnection:()=>{},dispose:()=>{},start:async()=>{},
    stageQueuedSend(text:string,files:any[]){const message:any={kind:'message',id:'failed',role:'user',text,queued:true,...local.currentScene};local.items.push(message);return {text,files,message};},
  }));
  try {
    await runtime.start();
    expect(activity.mock.lastCall?.[0].a).toBe('send-failed');
    expect(activity.mock.lastCall?.[1]?.a).toEqual({queued:0,failed:1});
    expect(state.items[0].queueNotice).toBe(errorLocale ? '请重试附件处理或删除这条排队消息。原始错误：Cannot parse report.pdf' : '附件解析失败：report.pdf');
    await state.items[0].cancelQueued();
    expect(activity.mock.lastCall?.[0].a).toBe('done');
    expect(activity.mock.lastCall?.[1]).toBeUndefined();
    expect(write).toHaveBeenCalledWith('failed');
  } finally {runtime.dispose();read.mockRestore();write.mockRestore();}
});

it('queues same-scene input, allows priority interruption and cancellation, then drains in order', async () => {
  vi.useFakeTimers();
  const rows = new Map<string, any>();
  const read = vi.spyOn(SceneQueueStore.prototype, 'read').mockImplementation(async () => [...rows.values()]);
  const write = vi.spyOn(SceneQueueStore.prototype, 'write').mockImplementation(async row => {
    if (typeof row === 'string') rows.delete(row); else rows.set(row.id, structuredClone(row));
  });
  const activity: Record<string, boolean> = {a: true, b: false};
  const sent = vi.fn(acceptSend);
  const state: any = {items:[], currentScene:{sceneId:'a'}, draft:'', files:[], sceneTasks:[], changed:vi.fn()};
  const runtime = createSceneRuntime(state, {}, (local:any) => ({
    isBusy:()=>activity[local.currentScene.sceneId], sceneActivity:()=>null,
    syncConnection:()=>{}, waitForPendingFiles:async()=>{}, refreshHistory:async()=>{},
    request:async()=>new Response(null,{status:204}), send:sent, dispose:()=>{}, start:async()=>{},
    stageQueuedSend(text:string, files:any[] = [], sendOptions:any = {}) {
      const message:any={kind:'message', id:Math.random(),role:'user',text,queued:true,createdAt:Date.now(),...local.currentScene};
      local.items.push(message); return {text,files,message,sendOptions};
    },
  }));
  try {
    await runtime.start();
    const files = [{name:'note.txt',base64:'YWJj',type:'text/plain',size:3}];
    await runtime.send('first',files);
    await runtime.send('priority',[],{intelligentUI:true});
    await runtime.send('cancel',[]);
    expect(sent).not.toHaveBeenCalled();
    expect(state.queued).toBe(3);
    expect(rows.size).toBe(3);
    const [first, priority, cancel] = state.items;
    await first.editQueued?.('edited first');
    expect(first.text).toBe('edited first');
    expect([...rows.values()].some(row => row.text === 'edited first')).toBe(true);
    await cancel.moveQueued?.(-1);
    expect(state.items.map((item:any) => item.text)).toEqual(['edited first', 'cancel', 'priority']);
    await cancel.cancelQueued();
    expect(state.queued).toBe(2);
    await runtime.send('/feed last', [], {feedbackDraftId:'queued-draft'});
    const last = state.items.at(-1);
    await last.editQueued('/feed update');
    expect([...rows.values()].find(row => row.text === '/feed update').sendOptions.feedbackDraftId).toBe('queued-draft');
    await last.editQueued('last');
    expect([...rows.values()].find(row => row.text === 'last').sendOptions.feedbackDraftId).toBeUndefined();
    // IndexedDB reads in UUID order. A reused position could put "last" ahead of "priority" on restart.
    const positions = new Map([...rows.values()].map(row => [row.text, row.order]));
    expect(positions.get('last')).toBeGreaterThan(positions.get('priority'));
    await state.items.at(-1).cancelQueued();
    await priority.interruptQueued();
    expect(sent).toHaveBeenCalledWith('priority',[],expect.objectContaining({queuedMessage:priority,intelligentUI:true}));
    expect(priority.queued).toBe(false);
    expect(state.items).toEqual([first,priority]);
    expect(state.queued).toBe(1);
    await runtime.send('direct',[],{mode:'interrupt'});
    expect(sent.mock.calls.at(-1)?.[0]).toBe('direct');
    await runtime.selectScene({sceneId:'b'});
    await runtime.send('other-scene',[],{mode:'interrupt'});
    expect(state.canInterruptQueue).toBe(false);
    const other = state.items.find((item:any)=>item.text==='other-scene');
    await other.interruptQueued();
    expect(sent).toHaveBeenCalledTimes(2);
    activity.a = false;
    runtime.updateSceneTasks([]);
    await vi.advanceTimersByTimeAsync(2100);
    expect(sent.mock.calls.map(call=>call[0])).toEqual(['priority','direct','edited first','other-scene']);
    expect(sent.mock.calls[2][1]).toEqual(files);
    expect(rows.size).toBe(0);
    expect(state.items.filter((item:any)=>item.queued)).toHaveLength(0);
  } finally {runtime.dispose(); read.mockRestore(); write.mockRestore(); vi.useRealTimers();}
});

function restoredTextQueue(ids: string[], statuses: number[]) {
  vi.useFakeTimers();
  vi.stubGlobal('location', new URL('https://fixture.test/?scene_id=a'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  const text = '再核对一遍库存';
  const disk = new Map<string, SavedSceneSend>();
  for (const id of ids)
    disk.set(id, { id, endpoint: 'fixture', scene: { sceneId: 'a' }, text, files: [],
      createdAt: Date.now(), phase: 'queued', order: disk.size });
  const read = vi.spyOn(SceneQueueStore.prototype, 'read').mockImplementation(async () =>
    structuredClone([...disk.values()]));
  const write = vi.spyOn(SceneQueueStore.prototype, 'write').mockImplementation(async row => {
    if (typeof row === 'string') disk.delete(row);
    else disk.set(row.id, structuredClone(row));
  });
  const incoming: string[] = [];
  const posts: { ref: string; checkpoint?: string }[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    switch (url.pathname) {
      case '/api/history':
        return Response.json({ messages: incoming.map((ref, i) => ({
          seq: i + 1, role: 'user', content: text, scene_id: 'a', scene_meta: { client_ref: ref },
        })).filter(row => row.seq > Number(url.searchParams.get('after'))) });
      case '/api/stream/active': return new Response(null, { status: 204 });
      case '/health': return new Response('OK fixture');
      case '/api/chat/stream': {
        const ref = JSON.parse(String(init.body)).scene_meta.client_ref;
        const row = [...disk.values()].find(row => row.queuedRef === ref && row.phase === 'sending');
        posts.push({ ref, checkpoint: row?.id });
        return new Response(null, { status: statuses.shift() ?? 503 });
      }
      default: return Response.json({ sbs_enabled: false });
    }
  });
  const state = new ChatState(), runtime = createChatRuntime(state);
  const queue = () => state.items.filter((item): item is Message => item.kind === 'message' && !!item.queued);
  return { disk, write, incoming, posts, runtime, queue, dispose() {
    runtime.dispose();
    read.mockRestore();
    write.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  } };
}

it('keeps three identical sends distinct when earlier receipts are replayed', async () => {
  const f = restoredTextQueue(['first', 'second', 'third'], [503, 503, 202]);
  try {
    await f.runtime.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.posts.map(post => post.checkpoint)).toEqual(['first']);
    expect(f.disk.get('first')?.phase).toBe('sending');
    expect(f.queue().filter(item => item.queuePhase === 'sending')).toHaveLength(1);
    f.incoming.push(f.posts[0].ref);
    await f.runtime.refreshHistory();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.posts.map(post => post.checkpoint)).toEqual(['first', 'second']);
    expect([...f.disk.keys()]).toEqual(['second', 'third']);
    const held = f.queue().find(item => item.queuePhase === 'sending')!;
    expect(held.retry).toBeUndefined();
    const check = held.reviewQueued!;
    f.incoming.push(f.posts[0].ref);
    await Promise.all([check(), check()]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.posts).toHaveLength(2);
    expect([...f.disk.keys()]).toEqual(['second', 'third']);
    f.incoming.push(f.posts[1].ref);
    await check();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.posts.map(post => post.checkpoint)).toEqual(['first', 'second', 'third']);
    expect(new Set(f.posts.map(post => post.ref)).size).toBe(3);
    expect(f.disk.size).toBe(0);
    expect(f.queue()).toHaveLength(0);
  } finally { f.dispose(); }
});

it('commits an explicit retry once and ignores a stale callback after another rejection', async () => {
  const f = restoredTextQueue(['pending'], [429, 429, 202]);
  try {
    await f.runtime.start();
    await vi.advanceTimersByTimeAsync(0);
    const retry = f.queue()[0].retry!;
    expect(f.disk.get('pending')?.phase).toBe('failed');
    f.write.mockRejectedValueOnce(new Error('storage full'));
    await Promise.all([retry(), retry()]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(f.posts).toHaveLength(1);
    expect(f.disk.get('pending')?.phase).toBe('failed');
    expect(f.queue()[0].queuePhase).toBe('failed');
    await Promise.all([retry(), retry()]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(f.posts).toHaveLength(2);
    expect(f.disk.get('pending')?.phase).toBe('failed');
    const nextRetry = f.queue()[0].retry!;
    await retry();
    await vi.advanceTimersByTimeAsync(2500);
    expect(f.posts).toHaveLength(2);
    await nextRetry();
    await vi.advanceTimersByTimeAsync(2500);
    expect(f.posts.map(post => post.checkpoint)).toEqual(['pending', 'pending', 'pending']);
    expect(new Set(f.posts.map(post => post.ref)).size).toBe(3);
    expect(f.disk.size).toBe(0);
    expect(f.queue()).toHaveLength(0);
  } finally { f.dispose(); }
});

it('keeps an unconfirmed checkpoint if the server rejection could not be saved', async () => {
  const f = restoredTextQueue(['pending'], [429]);
  try {
    const commit = f.write.getMockImplementation()!;
    f.write.mockImplementation(async row => {
      if (typeof row !== 'string' && row.phase === 'failed') throw new Error('storage full');
      await commit(row);
    });
    await f.runtime.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.disk.get('pending')).toMatchObject({ phase: 'sending', queuedRef: f.posts[0].ref });
    const [held] = f.queue();
    expect(held.queuePhase).toBe('sending');
    expect(held.retry).toBeUndefined();
    await held.reviewQueued!();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.posts).toHaveLength(1);
    expect(f.queue()).toEqual([held]);
  } finally { f.dispose(); }
});

it('checks for a late receipt before a double click can retry a rejected POST', async () => {
  const f = restoredTextQueue(['pending'], [429, 202]);
  try {
    await f.runtime.start();
    await vi.advanceTimersByTimeAsync(0);
    const retry = f.queue()[0].retry!;
    expect(f.disk.get('pending')?.phase).toBe('failed');
    f.incoming.push(f.posts[0].ref);
    await Promise.all([retry(), retry()]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(f.posts).toHaveLength(1);
    expect(f.disk.size).toBe(0);
    expect(f.queue()).toHaveLength(0);
  } finally { f.dispose(); }
});
