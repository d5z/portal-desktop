import { expect, it, vi } from 'vitest';
import { createSceneRuntime } from '../support/scene-runtime';
import { SceneQueueStore,recoverSend } from '../../desktop/renderer/chat/runtime/queue';
import { AttachmentMessages } from '../../desktop/renderer/chat/attachments/services/messages';

it.each([
  ['', 'save', 'final'],
  ['replacement', 'save', 'final'],
  ['replacement', 'cancel', 'final'],
  ['', 'cancel', 'original'],
  ['', 'recover', 'original'],
  ['  ', 'recover', 'updated'],
])('keeps a restored edit (%j) paused after a failed %s until confirming %s', async (editText, failure, confirmed) => {
  vi.useFakeTimers();
  const paused = {
    id: 'paused', endpoint: 'fixture', scene: {sceneId: 'a'}, text: 'original',
    editText, files: [], createdAt: 1, phase: 'queued' as const,
  };
  const read = vi.spyOn(SceneQueueStore.prototype, 'read').mockResolvedValue([failure==='recover'?recoverSend(paused,'new'):paused]);
  const write = vi.spyOn(SceneQueueStore.prototype, 'write').mockResolvedValue();
  const sent = vi.fn(async () => {});
  const state:any = {items:[],currentScene:{sceneId:'a'},draft:'',files:[],sceneTasks:[],changed:vi.fn()};
  const runtime = createSceneRuntime(state, {}, (local:any) => ({
    isBusy:()=>false,sceneActivity:()=>null,syncConnection:()=>{},dispose:()=>{},start:async()=>{},
    captureActivity:()=>({epoch:0,request:0,reply:null,seq:0,progress:0,streamId:null,busy:false}),reconcileActivity:async()=>{},reconcileHistory:async()=>0,settleHistoryReply:()=>{},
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
    if(failure==='recover'){
      expect(sent).not.toHaveBeenCalled();
      expect(item.retry).toBeTypeOf('function');
      await item.retry();
      await vi.advanceTimersByTimeAsync(2100);
    }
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
  const sent=vi.fn(async()=>{});
  const state:any={items:[],currentScene:{sceneId:'a'},draft:'',files:[],sceneTasks:[],changed:vi.fn()};
  const activity=vi.fn();
  const runtime=createSceneRuntime(state,{onSceneActivity:activity},(local:any)=>({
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
    expect(uncertain.queuePhase).toBe('sending');
    expect(activity.mock.lastCall?.[0].a).not.toBe('queued');
    await runtime.send('下一条',[]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).not.toHaveBeenCalled();
    expect(state.queued).toBe(2);
    expect(activity.mock.lastCall?.[0].a).toBe('queued');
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
    expect(state.items[0].queueNotice).toBe(errorLocale ? '请重试附件处理或删除这条排队消息。原始错误：Cannot parse report.pdf' : '附件解析失败：report.pdf');
    await state.items[0].cancelQueued();
    expect(activity.mock.lastCall?.[0].a).toBe('done');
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
  const sent = vi.fn(async (..._args:any[]) => {});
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

it.each(['sending','queued','preparing','failed'])('keeps a removed conversation’s %s record out of active dispatch', async phase => {
  vi.useFakeTimers();
  const blob = new Blob(['original bytes']);
  const row = {id:'detached',endpoint:'scope',scene:{sceneId:'old',sceneLabel:'旧对话'},text:'原文',createdAt:1,phase,
    files:[{name:'note.txt',type:'text/plain',size:blob.size,blob}],attachment:{messageId:'msg_'+'a'.repeat(64)}};
  const next = {id:'next',endpoint:'scope',scene:{sceneId:'main'},text:'新任务',createdAt:2,phase:'queued',files:[]};
  const read = vi.spyOn(SceneQueueStore.prototype,'read').mockResolvedValue([row,next] as any);
  const write = vi.spyOn(SceneQueueStore.prototype,'write').mockResolvedValue();
  const get = vi.spyOn(AttachmentMessages.prototype,'get');
  const update = vi.spyOn(AttachmentMessages.prototype,'update');
  const send = vi.fn(async()=>{});
  const state:any = {desktop:true,params:new URLSearchParams('delivery_scope=scope'),items:[],currentScene:{sceneId:'main'},draft:'',files:[],sceneTasks:[],changed:vi.fn(),
    removedSceneDrafts:[],host:{actions:{hasScene:(id:string)=>id==='main'}}};
  const runtime = createSceneRuntime(state,{},(local:any)=>({
    isBusy:()=>false,sceneActivity:()=>null,syncConnection:()=>{},dispose:()=>{},start:async()=>{},
    request:async()=>new Response(null,{status:204}),send,
    stageQueuedSend(text:string,files:any[],sendOptions:any={}) {
      const message={kind:'message',id:text,role:'user',text,queued:true,...local.currentScene};
      local.items.push(message);
      return {text,files,message,sendOptions};
    },
  }));
  try {
    await runtime.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledExactlyOnceWith('新任务',[],expect.any(Object));
    expect(get).not.toHaveBeenCalled();
    expect(state.sendWillQueue).toBe(false);
    expect(state.removedSceneDrafts).toHaveLength(1);
    const draft=state.removedSceneDrafts[0];
    expect(draft.text).toBe('原文');
    expect(draft.queueNotice).toContain('旧对话');
    expect(draft.queueNotice).toContain(phase==='sending'?'送达未确认':'不会自动发送');
    expect(await draft.attachmentUploads[0].blob.text()).toBe('original bytes');
    expect(draft.retry).toBeUndefined();
    expect(write).not.toHaveBeenCalledWith('detached');
    write.mockRejectedValueOnce(new Error('disk'));
    await draft.cancelQueued();
    expect(state.removedSceneDrafts).toHaveLength(1);
    await draft.cancelQueued();
    expect(write).toHaveBeenLastCalledWith('detached');
    expect(state.removedSceneDrafts).toHaveLength(0);
    expect(update).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {runtime.dispose();read.mockRestore();write.mockRestore();get.mockRestore();update.mockRestore();vi.useRealTimers();}
});

it.each([false, true])('holds only the uncertain scene, checking active work before independent dispatch (attachment=%s)', async attachment => {
  vi.useFakeTimers();
  const first:any = {id:'pending',endpoint:'fixture',scene:{sceneId:'a'},text:'旧稿',files:[],createdAt:1,phase:'sending',
    ...(attachment ? {attachment:{messageId:'msg_'+'b'.repeat(64),delivery:'unknown'}} : {})};
  const later={...first,id:'later',text:'原会话下一条',createdAt:2,phase:'queued',attachment:undefined};
  const read=vi.spyOn(SceneQueueStore.prototype,'read').mockResolvedValue([first,later]);
  const write=vi.spyOn(SceneQueueStore.prototype,'write').mockResolvedValue();
  const get=vi.spyOn(AttachmentMessages.prototype,'get').mockRejectedValue(new Error('offline'));
  let active=true;
  const request=vi.fn(async()=>active
    ? Response.json({stream_id:'active',origin:'human',finished:false,next_seq:0,events:[]})
    : new Response(null,{status:204}));
  const sent:string[]=[];
  const state:any={desktop:true,items:[],currentScene:{sceneId:'b'},draft:'',files:[],sceneTasks:[],changed:vi.fn()};
  const runtime=createSceneRuntime(state,{},(local:any)=>({
    isBusy:()=>false,sceneActivity:()=>null,syncConnection:()=>{},dispose:()=>{},start:async()=>{},
    waitForPendingFiles:async()=>{},request,send:async(text:string)=>{sent.push(local.currentScene.sceneId+':'+text);},
    stageQueuedSend(text:string,files:any[]=[],sendOptions:any={}) {
      const message:any={kind:'message',id:text,role:'user',text,queued:true,...local.currentScene};
      local.items.push(message);return {text,files,sendOptions,message};
    },
  }));
  try {
    await runtime.start();
    expect(state.sendWillQueue).toBe(false);
    await runtime.send('独立消息',[]);
    await vi.advanceTimersByTimeAsync(10);
    expect(request).toHaveBeenCalled();
    expect(sent).toEqual([]);
    active=false;
    await vi.advanceTimersByTimeAsync(2100);
    expect(sent).toEqual(['b:独立消息']);
    expect(write).not.toHaveBeenCalledWith('pending');
    expect(state.items[0].queuePhase).toBe('sending');
    expect(state.items[1].canInterruptQueued).toBe(false);
    await state.items[0].cancelQueued();
    await vi.advanceTimersByTimeAsync(10);
    expect(sent).toEqual(['b:独立消息','a:原会话下一条']);
  } finally {runtime.dispose();read.mockRestore();write.mockRestore();get.mockRestore();vi.useRealTimers();}
});

it.each(['queued','sending'] as const)('restores legacy %s messages and files without dispatching after restart',async phase=>{
 vi.useFakeTimers();
 const scene={sceneId:'a',sceneLabel:'original'};
 const files=[{name:'draft.png',base64:'',size:1,type:'image/png',blob:new Blob(['x'])}];
 const row=recoverSend({id:'old',revision:3,endpoint:'old',scene,files,text:'message',phase,createdAt:2,sendOptions:{permissionPlan:'old'}},'new');
 expect(row).toMatchObject({endpoint:'new',scene,phase:'failed',revision:4,recovered:phase==='sending'?'uncertain':'draft',files});
 expect(row.sendOptions).toBeUndefined();
 const read=vi.spyOn(SceneQueueStore.prototype,'read').mockResolvedValue([row]);
 const sent=vi.fn();
 const state:any={items:[],currentScene:scene,draft:'',files:[],sceneTasks:[],changed:vi.fn()};
 const runtime=createSceneRuntime(state,{},(local:any)=>({
   isBusy:()=>false,sceneActivity:()=>null,syncConnection:()=>{},dispose:()=>{},start:async()=>{},
   request:async()=>new Response(null,{status:204}),send:sent,
   stageQueuedSend(text:string,files:any[]){const message={kind:'message',id:text,role:'user',text,queued:true,...local.currentScene};local.items.push(message);return {text,files,message}}
 }));
 try {
 await runtime.start();
 await vi.advanceTimersByTimeAsync(5000);
 expect(sent).not.toHaveBeenCalled();
 expect(state.items[0].retry).toBeTypeOf('function');
 expect(state.items[0].queueNotice).toBeTruthy();
 }finally{runtime.dispose();read.mockRestore();vi.useRealTimers()}
});
