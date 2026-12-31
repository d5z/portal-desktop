import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {HistoryCache} from '../../desktop/renderer/chat/history/history-cache';
import {ChatState} from '../../desktop/renderer/chat/models/chat';
import {createChatRuntime} from '../support/scene-runtime';
import {SceneQueueStore, type SavedSceneSend} from '../../desktop/renderer/chat/runtime/queue';
import {AttachmentMessageContent} from '../../desktop/renderer/chat/components/message-content';
import {attachmentProgress} from '../../desktop/renderer/chat/attachments/components/attachments';
const endpoint='https://echo.beings.town/alice', id='msg_'+'a'.repeat(64);
const file = () => ({name:'notes.txt',type:'text/plain',size:3,base64:'YWJj'});
let rows: Map<string,SavedSceneSend>, history: any[], delivery:string, jobState:string, posts:any[], requests:string[];
let failSend=false, sendStatus=202;
let parseForces: boolean[] = [];
const view = () => ({version:1,message_id:id,channel:'portal',scene_id:'room',scene_label:'Room',created_at:Math.floor(Date.now()/1000),delivery_status:delivery,
  parts:[{type:'text',text:'原始问题'},{type:'attachment',attachment_id:'att_one',name:'notes.txt',mime:'text/plain',size:3,job_id:parseForces.length?'job_one':undefined,parse_status:jobState==='succeeded'?'ready':'parsing',parse_result_id:jobState==='succeeded'?'result_one':null}]});
beforeEach(() => {
  vi.useFakeTimers(); rows=new Map(); history=[]; delivery='pending';jobState='succeeded';posts=[];requests=[];failSend=false;sendStatus=202;parseForces=[];
  // Accepted previews are cached per endpoint across runtime instances in a browser session.
  const storage = new Map<string,string>();
  vi.stubGlobal('sessionStorage',{getItem:(key:string)=>storage.get(key) ?? null,setItem:(key:string,value:string)=>storage.set(key,value)});
  vi.stubGlobal('location',new URL('beings://chat/?history_scope='+encodeURIComponent(endpoint)+'&scene_id=room'));
  vi.stubGlobal('document',Object.assign(new EventTarget(),{visibilityState:'visible',documentElement:{dataset:{chatHost:'desktop'}}}));vi.stubGlobal('window',new EventTarget());vi.stubGlobal('navigator',{onLine:true});
  vi.stubGlobal('requestAnimationFrame',(fn:()=>void)=>setTimeout(fn,16));vi.stubGlobal('cancelAnimationFrame',clearTimeout);
  vi.spyOn(HistoryCache.prototype,'savePreviews').mockResolvedValue(true);
  vi.spyOn(SceneQueueStore.prototype,'write').mockImplementation(async row=>{if(typeof row==='string')rows.delete(row);else rows.set(row.id,structuredClone(row));});
  vi.spyOn(SceneQueueStore.prototype,'read').mockImplementation(async ()=>structuredClone([...rows.values()]));
  vi.stubGlobal('fetch',vi.fn(async (input:string,init:RequestInit={})=>{
    const url=new URL(input);requests.push(url.pathname);
    if(url.pathname==='/api/stream/active')return new Response(null,{status:204});
    if(url.pathname==='/health')return new Response('OK fixture');
    if(url.pathname==='/api/history')return Response.json({messages:history});
    if(url.pathname==='/api/chat/stream'){posts.push(JSON.parse(init.body as string));if(failSend)throw new TypeError('connection lost');return Response.json({}, {status:sendStatus});}
    if(url.pathname==='/api/attachments')return Response.json({attachment_id:'att_one',status:'ready'});
    if(url.pathname==='/api/attachments/att_one/parse'){parseForces.push(JSON.parse(init.body as string).force);return Response.json({job_id:'job_one',attachment_id:'att_one',status:'pending'});}
    if(url.pathname==='/api/media-jobs/job_one')return Response.json({job_id:'job_one',attachment_id:'att_one',status:jobState,result_id:jobState==='succeeded'?'result_one':null,progress:{stage:'assembling',completed:2,total:2}});
    if(url.pathname==='/api/attachments/att_one/parsed')return Response.json({attachment_id:'att_one',parse_result_id:'result_one',complete:true,total_segments:1,segments:[{text:'解析资料'}],next_cursor:null});
    if(url.pathname==='/api/attachment-messages'&&init.method!=='POST')return Response.json({messages:rows.size&&delivery!=='accepted'?[view()]:[],next_cursor:null});
    if(url.pathname.startsWith('/api/attachment-messages')){if(init.method==='POST'){const body=JSON.parse(init.body as string);if(body.delivery_status)delivery=body.delivery_status;}return Response.json(view());}
    return Response.json({name:'Alice',being_id:'alice',presets:[]});
  }));
});
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();vi.unstubAllGlobals();});
async function start(){const state=new ChatState();const runtime=createChatRuntime(state);const starting=runtime.start();await vi.advanceTimersByTimeAsync(50);await starting;await vi.advanceTimersByTimeAsync(0);return {state,runtime};}
describe('desktop attachment queue and echo',()=>{
  it.each(['same batch', 'next refresh', 'next cached page', 'reference first', 'updated receipt'])(
    'assigns a photo to its explicit receipt, keeping the identical plain message (%s)',
    async order => {
      const {state,runtime}=await start();
      try {
        await runtime.send('春季报价单',[{...file(),name:'quote.png',type:'image/png'}]);
        await vi.advanceTimersByTimeAsync(0);
        const ref=posts[0].scene_meta.client_ref;
        const caption={role:'user',content:'春季报价单',scene_id:'room',at:new Date().toISOString()};
        const plain={...caption,seq:1};
        const photo={...caption,seq:2,scene_meta:{client_ref:ref}};
        const users=()=>state.items.filter(i=>i.kind==='message' && i.role==='user');
        const local=users()[0];
        const refresh=async()=>{
          const request=runtime.refreshHistory();
          await vi.advanceTimersByTimeAsync(50);
          await request;
        };
        if (order==='next cached page') {
          runtime.revealHistory([plain]);
          runtime.revealHistory([{...caption,seq:2,attachmentRef:ref}]);
        } else {
          if (order!=='same batch') {
            history=order==='updated receipt' ? [plain, {...caption,seq:2}] : [order==='reference first'?photo:plain];
            await refresh();
          }
          history=[plain,photo];
          await refresh();
        }
        expect(users()).toHaveLength(2);
        expect(users()[0]).toMatchObject({historySeq:1,text:caption.content});
        expect(users()[0]).not.toHaveProperty('attachmentRef',ref);
        expect(users()[0]).not.toHaveProperty('attachmentUploads',expect.any(Array));
        expect(users()[1]).toBe(local);
        expect(users()[1]).toMatchObject({historySeq:2,attachmentRef:ref,attachmentUploads:[{name:'quote.png'}]});
        expect(posts).toHaveLength(1);
      } finally {runtime.dispose();}
    },
  );

  it('keeps one photo bubble when history only echoes its caption, without swallowing a repeat', async () => {
    const {state,runtime}=await start();
    try {
      await runtime.send('描述图片',[{...file(),name:'photo.png',type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(0);
      const caption={role:'user',content:'描述图片',scene_id:'room',at:new Date().toISOString()};
      history=[{...caption,seq:1},{...caption,seq:2}];
      const refreshing=runtime.refreshHistory();await vi.advanceTimersByTimeAsync(50);await refreshing;
      expect(posts).toHaveLength(1);
      expect(state.items.filter(i=>i.kind==='message' && i.role==='user')).toMatchObject([
        {historySeq:1,attachmentRef:posts[0].scene_meta.client_ref,attachmentUploads:[{name:'photo.png'}]},
        {historySeq:2,text:'描述图片'},
      ]);
    } finally {runtime.dispose();}
  });

  it.each([116000, 180000])('ignores older (%i ms), other-room and conflicting image receipts before a caption-only echo', async age => {
    const {state,runtime}=await start();
    try {
      await runtime.send('caption',[{...file(),name:'photo.png',type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(0);
      const row={role:'user',content:'caption',scene_id:'room'};
      history=[
        {...row,seq:1,at:new Date(Date.now()-age).toISOString()},
        {...row,seq:2,scene_id:'other'},
        {...row,seq:3,scene_meta:{client_ref:'img_'+crypto.randomUUID()}},
        {...row,seq:4,content:posts[0].content},
      ];
      const refreshing=runtime.refreshHistory();await vi.advanceTimersByTimeAsync(50);await refreshing;
      const items=state.items.filter(i=>i.kind==='message' && i.role==='user');
      expect(items).toHaveLength(4);
      expect(items.find(i=>i.kind==='message' && i.attachmentUploads)).toMatchObject({
        historySeq:4,attachmentRef:posts[0].scene_meta.client_ref,
      });
    } finally {runtime.dispose();}
  });

  it('matches a same-caption image receipt by its client reference after a rejection', async () => {
    const {state,runtime}=await start();
    try {
      sendStatus=400;
      await runtime.send('caption',[{...file(),name:'A.png',type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(0);
      sendStatus=202;
      await runtime.send('caption',[{...file(),name:'B.png',type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(0);
      history=[{seq:1,role:'user',content:'caption',scene_id:'room',scene_meta:posts[1].scene_meta}];
      const refreshing=runtime.refreshHistory(); await vi.advanceTimersByTimeAsync(50); await refreshing;
      expect(state.items.find(i=>i.kind==='message' && i.historySeq===1)).toMatchObject({
        queued:false,attachmentRef:posts[1].scene_meta.client_ref,attachmentUploads:[{name:'B.png'}],
      });
      expect(state.items.find(i=>i.kind==='message' && i.queued)).toMatchObject({
        attachmentRef:posts[0].scene_meta.client_ref,attachmentUploads:[{name:'A.png'}],
      });
    } finally {runtime.dispose();}
  });

  it('keeps image-only Web messages after reload even with caption-only history', async()=>{
    vi.stubGlobal('location',new URL('https://fixture.test/?scene_id=room'));
    const current=await start();
    try {
      await current.runtime.send('',[{...file(),name:'A.png',type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(50);
      expect(posts[0].scene_meta.client_ref).toMatch(/^img_/);
      history=[{seq:1,role:'user',scene_id:'room',content:'',scene_meta:posts[0].scene_meta},
        {seq:2,role:'user',scene_id:'room',content:posts[0].content}];
    } finally {current.runtime.dispose();}
    const next=await start();
    try {
      const items=next.state.items.filter(i=>i.kind==='message' && i.role==='user');
      expect(items).toMatchObject([{historySeq:1,attachmentRef:posts[0].scene_meta.client_ref},{historySeq:2}]);
    } finally {next.runtime.dispose();}
  });

  it('does not persist previews for rejected Web photos',async()=>{
    vi.stubGlobal('location',new URL('https://fixture.test/?scene_id=room'));
    const store=vi.mocked(HistoryCache.prototype.savePreviews);
    sendStatus=400;
    const {runtime}=await start();
    try {
      await runtime.send('',[{...file(),name:'photo.png',type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(50);
      expect(posts).toHaveLength(1);
      expect(store).not.toHaveBeenCalled();
    } finally {runtime.dispose();}
  });

  it('reconciles a queued Web photo interrupted after admission without a caption', async()=>{
    const store=vi.mocked(HistoryCache.prototype.savePreviews);
    vi.stubGlobal('location',new URL('https://fixture.test/?scene_id=room'));
    const key=crypto.randomUUID(), ref='img_'+key;
    rows.set(key,{id:key,endpoint:location.origin,scene:{sceneId:'room'},text:'',createdAt:Date.now(),phase:'sending',
      // A legacy Web queue could also retain a picker File that no longer matches the POST.
      files:[{...file(),name:'photo.png',type:'image/png',blob:new File(['old'],'photo.png')}]});
    history=[{seq:1,role:'user',content:'',scene_meta:{client_ref:ref},scene_id:'room'}];
    const {state,runtime}=await start();
    try {
      expect(store).toHaveBeenCalledWith('room',ref,{images:[{name:'photo.png',blob:expect.any(Blob)}]});
      const {blob} = store.mock.calls[0][2].images[0];
      expect(blob.type).toBe('image/png');
      expect(await blob.text()).toBe('abc');
      expect(rows.size).toBe(0);
      expect(state.sendWillQueue).toBe(false);
      expect(posts).toHaveLength(0);
    } finally {runtime.dispose();}
  });

  it('retains an admitted photo when its first preview write fails and only retries storage', async()=>{
    const blob=new Blob(['abc'],{type:'image/png'});
    vi.stubGlobal('FileReader',class {
      result='data:image/png;base64,YWJj';
      onloadend=()=>{};
      readAsDataURL(){this.onloadend();}
    });
    const store=vi.mocked(HistoryCache.prototype.savePreviews).mockResolvedValue(false);
    const current=await start();
    try {
      await current.runtime.send('',[{name:'photo.png',type:blob.type,size:blob.size,base64:'',blob}]);
      await vi.advanceTimersByTimeAsync(0);
      expect([...rows.values()]).toMatchObject([{attachment:{delivery:'accepted'},files:[{blob:expect.any(Blob)}]}]);
      expect(current.state.items.find(i=>i.kind==='message' && i.role==='user')).toMatchObject({
        queued:false,queueNotice:expect.any(String),attachmentUploads:[{blob:expect.any(Blob)}],
      });
    } finally {current.runtime.dispose();}
    store.mockResolvedValue(true);
    const next=await start();
    try {
      expect(store).toHaveBeenCalledTimes(2);
      expect(rows.size).toBe(0);
      expect(posts).toHaveLength(1);
    } finally {next.runtime.dispose();}
  });

  it('keeps acknowledged bytes until preview storage recovers without blocking or resending', async()=>{
    const key=crypto.randomUUID(), ref='img_'+key;
    const blob=new Blob(['abc'],{type:'image/png'});
    const store=vi.mocked(HistoryCache.prototype.savePreviews).mockResolvedValue(false);
    rows.set(key,{id:key,endpoint,scene:{sceneId:'room'},text:'',createdAt:Date.now(),phase:'sending',
      attachment:{delivery:'sending'},files:[{name:'photo.png',type:blob.type,size:blob.size,base64:'',blob}]});
    history=[{seq:1,role:'user',content:'',scene_meta:{client_ref:ref},scene_id:'room'}];
    const current=await start();
    try {
      expect(rows.get(key)?.attachment?.delivery).toBe('accepted');
      expect(current.state.items.find(i=>i.kind==='message' && i.historySeq===1)).toMatchObject({
        queueNotice:expect.any(String),attachmentUploads:[{blob:expect.any(Blob)}],
      });
      expect(current.state.sendWillQueue).toBe(false);
    } finally {current.runtime.dispose();}
    store.mockResolvedValue(true);
    history=[];
    const next=await start();
    try {
      expect(store).toHaveBeenLastCalledWith('room',ref,{images:[{name:'photo.png',blob:expect.any(Blob)}]});
      expect(rows.size).toBe(0);
      expect(posts).toHaveLength(0);
    } finally {next.runtime.dispose();}
  });

  it('rejects an oversized combined image request before reading files or clearing the draft',async()=>{
    const {state,runtime}=await start();
    const read=vi.fn();
    vi.stubGlobal('FileReader',class {readAsArrayBuffer=read;abort(){}});
    try {
      state.draft='draft';
      runtime.handleFiles([{name:'a.png',type:'image/png',size:50*1024*1024},
        {name:'b.png',type:'image/png',size:50*1024*1024}] as File[]);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);
      expect(state.files).toHaveLength(1);
      expect(state.draft).toBe('draft');
      expect(posts).toHaveLength(0);
    } finally {runtime.dispose();}
  });

  it('leaves locally failed serialization retryable without starting a POST', async()=>{
    const {state,runtime}=await start();
    try {
      const stringify=JSON.stringify;
      vi.spyOn(JSON,'stringify').mockImplementation((body,...args:any[])=>{
        if (body?.content?.[0]?.type==='image') throw new RangeError('Invalid string length');
        return stringify(body,...args);
      });
      await runtime.send('',[{...file(),name:'a.png',type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(0);
      expect([...rows.values()][0].phase).toBe('failed');
      expect(state.items.some(i=>i.kind==='message' && i.retry)).toBe(true);
    } finally {runtime.dispose();}
  });

  it.each(['描述图片', ''])('sends ordered images directly to Heart with caption "%s"', async text => {
    const {state, runtime} = await start();
    try {
      const files = [
        {...file(), name:'first.png', type:'image/png'},
        {...file(), name:'second.jpg', type:'image/jpeg', base64:'ZGVm'},
      ];
      await runtime.send(text,files);
      await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(1);
      expect(posts[0].content).toEqual([
        ...(text ? [{type:'text',text}] : []),
        {type:'image',media_type:'image/png',data:'YWJj'},
        {type:'image',media_type:'image/jpeg',data:'ZGVm'},
      ]);
      expect(posts[0].message).toBeUndefined();
      expect(posts[0].attachments).toBeUndefined();
      expect(posts[0].scene_meta.client_ref).toMatch(/^img_/);
      expect(posts[0].scene_meta.guide).not.toMatch(/解析资料|first.png|second.jpg/);
      expect(requests.filter(path=>path.startsWith('/api/attachments') || path.startsWith('/api/media-jobs'))).toEqual([]);
      expect(rows.size).toBe(0);
      history=[{seq:1,role:'user',content:text,scene_meta:posts[0].scene_meta,scene_id:'room'}];
      const refreshing=runtime.refreshHistory();await vi.advanceTimersByTimeAsync(50);await refreshing;
      expect(state.items.filter(m=>m.kind==='message' && m.role==='user'))
        .toMatchObject([{historySeq:1, attachmentRef:posts[0].scene_meta.client_ref}]);
    } finally {runtime.dispose();}
  });

  it('recovers a preview from an interrupted acknowledgement without resending', async () => {
    const key = crypto.randomUUID();
    const ref = 'img_' + key;
    const blob = new Blob(['abc'], {type:'image/png'});
    const store = vi.mocked(HistoryCache.prototype.savePreviews);
    rows.set(key, {
      id:key,endpoint,scene:{sceneId:'room'},text:'',createdAt:Date.now(),phase:'sending',
      attachment:{delivery:'sending'},
      files:[{name:'photo.png',type:blob.type,size:blob.size,base64:'',blob}],
    });
    history=[{seq:1,role:'user',content:'',scene_meta:{client_ref:ref},scene_id:'room'}];
    const {runtime}=await start();
    try {
      expect(store).toHaveBeenCalledWith('room',ref,{images:[{name:'photo.png',blob:expect.any(Blob)}]});
      expect(rows.size).toBe(0);
      expect(posts).toHaveLength(0);
    } finally {runtime.dispose();}
  });

  it('keeps rejected images for retry without falling back to parsing',async()=>{
    sendStatus=400;
    const {state,runtime}=await start();
    try {
      await runtime.send('retry',[{...file(),name:'a.webp',type:'image/webp'}]);
      await vi.advanceTimersByTimeAsync(0);
      expect(rows.size).toBe(1);
      const message=state.items.find(item=>item.kind==='message' && item.retry);
      if(message?.kind!=='message')throw new Error('Missing retry');
      sendStatus=202;
      await message.retry!();
      await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(2);
      expect(posts[1].content).toEqual(posts[0].content);
      expect(posts[1].scene_meta.client_ref).toBe(posts[0].scene_meta.client_ref);
      expect(parseForces).toEqual([]);
      expect(rows.size).toBe(0);
    }finally{runtime.dispose();}
  });

  it('does not fetch the whole attachment history to reconcile the current turn', async () => {
    delivery = 'accepted';
    history = Array.from({ length: 250 }, (_, i) => ({
      seq: i + 1, role: 'user', scene_id: 'room',
      content: '[attachment-message:v1:' + (i === 249 ? id : 'msg_' + String(i).padStart(64, '0')) + ']',
    }));
    const { runtime } = await start();
    try {
      expect(requests.filter(path => path.startsWith('/api/attachment-messages/')))
        .toEqual(['/api/attachment-messages/' + id]);
    } finally { runtime.dispose(); }
  });

  it('releases the upload and queue callbacks once the server owns the file', async () => {
    const { state, runtime } = await start();
    try {
      await runtime.send('file', [{...file(), base64: '', blob: new Blob(['abc'])}]);
      await vi.advanceTimersByTimeAsync(0);
      expect(delivery).toBe('accepted');
      const message = state.items.find(item => item.kind === 'message' && item.role === 'user');
      if (message?.kind !== 'message') throw new Error('Missing upload');
      expect(message.attachmentViews?.[0].message_id).toBe(id);
      expect(message.attachmentUploads?.[0].blob).toBeUndefined();
      expect(message.editQueued).toBeUndefined();
      expect(message.moveQueued).toBeUndefined();
      expect(message.reorderQueued).toBeUndefined();
    } finally { runtime.dispose(); }
  });
  it('leaves unchanged history alone on status updates and picks up newly reconciled attachment references', async () => {
    const { state, runtime } = await start();
    try {
      delivery = 'accepted';
      const body = vi.fn(() => '普通消息');
      for (let i = 1; i <= 1000; i++) state.items.push({
        kind: 'message', id: String(i), role: i % 2 ? 'user' : 'being', historySeq: i, sceneId: 'room',
        streaming: false, timestamp: '', label: '', consecutive: false, get text() { return body(); },
      });
      runtime.updateSceneTasks([]);
      body.mockClear();
      for (let i = 0; i < 100; i++) runtime.updateSceneTasks([]);
      expect(body).not.toHaveBeenCalled();
      const row = { seq: 1001, role: 'user' as const, scene_id: 'room', content: '尚无附件' };
      runtime.revealHistory([row]);
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).not.toContain('/api/attachment-messages/' + id);
      runtime.revealHistory([{ ...row, content: '附件\n[attachment-message:v1:' + id + ']' }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(requests.filter(path => path === '/api/attachment-messages/' + id)).toHaveLength(1);
      expect(state.items.find(item => item.kind === 'message' && item.historySeq === row.seq))
        .toMatchObject({ attachmentViews: [{message_id: id}] });
      expect(body).not.toHaveBeenCalled();
    } finally { runtime.dispose(); }
  });

  it('only replaces the missing slot after saving and ignores an obsolete file picker', async () => {
    const { state, runtime } = await start();
    const missing = (name: string) => {
      const blob = new File(['abc'], name, { type: 'text/plain' });
      vi.spyOn(blob, 'slice').mockImplementation(() => { throw new DOMException('Moved', 'NotFoundError'); });
      return { ...file(), name, blob, base64: '', sourceToken: 'old', uploadKey: 'old-key' };
    };
    try {
      await runtime.send('', [file(), missing('brief.txt'), missing('notes-2.txt')]);
      await vi.advanceTimersByTimeAsync(0);
      const message = state.items.find(item => item.kind === 'message' && item.queued);
      if (message?.kind !== 'message') throw new Error('Missing queue item');
      const replace = message.queuedFileRecovery!.replace!;
      const [before] = rows.values();
      expect(before).toMatchObject({ phase: 'failed', unreadableFiles: [1, 2] });
      expect(message.queueNotice).toContain('brief.txt');
      const changed = new File(['updated'], 'new.txt', { type: 'text/plain' });
      await replace(new File([], 'empty.txt'));
      expect(message.queueNotice).toContain('empty.txt');
      vi.mocked(SceneQueueStore.prototype.write).mockRejectedValueOnce(new Error('storage full'));
      await replace(changed);
      expect(rows.get(before.id)).toBe(before);
      expect(message.attachmentUploads?.[1].name).toBe('brief.txt');
      await replace(changed);
      expect(message.queueNotice).toContain('notes-2.txt');
      expect(message.text).toContain('notes.txt, new.txt, notes-2.txt');
      await replace(new File(['stale'], 'stale.txt'));
      const saved = rows.get(before.id)!;
      expect(saved).toMatchObject({
        order: before.order, text: '', scene: before.scene, phase: 'failed', unreadableFiles: [2],
        files: [{name:'notes.txt'}, {name:'new.txt',size:7}, {name:'notes-2.txt'}],
      });
      expect(saved.files[1].sourceToken).toBeUndefined();
      expect(saved.files[1].uploadKey).toBeUndefined();
      expect(requests).not.toContain('/api/attachments');
      expect(posts).toHaveLength(0);
      await message.cancelQueued!();
      expect(rows.size).toBe(0);
    } finally { runtime.dispose(); }
  });

  it('lets ordinary messages pass a rejected attachment while keeping it retryable',async()=>{
    sendStatus=400;
    const {state,runtime}=await start();try {
      await runtime.send('bad attachment',[file()]);await vi.advanceTimersByTimeAsync(4000);
      const failed=state.items.find((m:any)=>m.retry) as any;
      expect(failed).toBeDefined();expect(state.attachmentPending).toBe(false);
      expect(failed.queuedFileRecovery).toBeUndefined();
      sendStatus=202;
      await runtime.send('continue without attachment',[]);await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(2);expect(posts[1].message).toContain('continue without attachment');
      expect(failed.retry).toBeTypeOf('function');expect(rows.size).toBe(1);
      await failed.cancelQueued();expect(rows.size).toBe(0);
    }finally{runtime.dispose();}
  });

  it.each(['upload', 'create', 'jobs', 'metadata'])('keeps the caption and original when the gateway fails at %s', async stage => {
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (input:string, init:RequestInit={}) => {
      const path = new URL(input).pathname;
      if (init.method === 'POST' && (
        (stage === 'upload' && path === '/api/attachments') ||
        (stage === 'create' && path === '/api/attachment-messages') ||
        (path === '/api/attachment-messages/' + id &&
          (stage === 'metadata' || (stage === 'jobs' && JSON.parse(init.body as string).jobs)))
      )) return Response.json({error:{code:'UNSUPPORTED_TYPE'}},{status:415});
      return original(input,init);
    });
    const {state,runtime} = await start();
    try {
      await runtime.send('原始问题',[{...file(),sourceToken:'original'}]);
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(()=>expect(posts).toHaveLength(1));
      expect(posts[0].message).toBe('原始问题');
      const meta=posts[0].scene_meta;
      expect(meta.client_ref).toMatch(['upload','create'].includes(stage) ? /^doc_[a-f0-9-]{36}$/ : /^msg_/);
      expect(meta.attachment_sources).toEqual([{token:'original',localOnly:true,...(stage!=='upload' && {id:'att_one'})}]);
      expect(meta.guide).toBe('');
      if (stage === 'upload' || stage === 'create') {
        expect(HistoryCache.prototype.savePreviews).toHaveBeenCalledWith('room',meta.client_ref,{
          images:[],localNames:['notes.txt'],documentSync:expect.objectContaining({files:[expect.objectContaining({name:'notes.txt',uploadKey:expect.any(String)})]}),
        });
      }
      expect(requests.some(path=>path.startsWith('/api/media-jobs/'))).toBe(false);
      expect(rows.size).toBe(0);
      expect(state.items.some((m:any)=>m.retry)).toBe(false);
    } finally {runtime.dispose();}
  });

  it('keeps image and local-only positions when the gateway rejects one upload',async()=>{
    const original=globalThis.fetch;
    vi.stubGlobal('fetch',async (input:string,init:RequestInit={})=>{
      const url=new URL(input);
      if(url.searchParams.get('filename')==='disk.dmg')throw new TypeError('network unavailable');
      if(url.pathname==='/api/attachment-messages' && init.method==='POST')
        expect(JSON.parse(init.body as string).attachment_ids).toEqual(['att_one']);
      return original(input,init);
    });
    const {runtime}=await start();
    try {
      await runtime.send('',[{...file(),name:'disk.dmg',sourceToken:'disk'},{...file(),name:'photo.png',type:'image/png'},{...file(),sourceToken:'notes'}]);
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(()=>expect(posts).toHaveLength(1));
      const {content,scene_meta:meta}=posts[0];
      expect(content[0].text).toContain('photo.png, disk.dmg, notes.txt');
      expect(content[1]).toEqual({type:'image',media_type:'image/png',data:'YWJj'});
      expect(meta.client_ref).toBe(id);
      expect(meta.attachment_sources).toEqual([{token:'disk',localOnly:true},{id:'att_one',token:'notes'}]);
      expect(meta.guide).toContain('附件："notes.txt"（第 3 个附件）');
      expect(meta.guide).not.toContain('第 2 个附件');
      expect(meta.guide).toContain('解析资料');
      expect(rows.size).toBe(0);
    } finally {runtime.dispose();}
  });

  it.each(['first', 'last', 'all'])('keeps rejected documents in place in the bubble and cached preview (%s)', async rejected => {
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (input:string, init:RequestInit = {}) => {
      const url = new URL(input);
      if (url.pathname === '/api/attachments' && (rejected === 'all' || url.searchParams.get('filename') === 'disk.dmg'))
        return Response.json({error:{code:'UNSUPPORTED_TYPE'}}, {status:415});
      return original(input, init);
    });
    const save = vi.mocked(HistoryCache.prototype.savePreviews).mockResolvedValue(false);
    const cache = new HistoryCache(endpoint);
    const {state, runtime} = await start();
    try {
      const docs = [{...file(), sourceToken:'notes'}, {...file(), name:'disk.dmg', sourceToken:'disk'}];
      if (rejected === 'first') docs.reverse();
      await runtime.send('原始问题', [...docs, {...file(), name:'photo.png', type:'image/png'}]);
      await vi.advanceTimersByTimeAsync(100);
      const message = state.items.find(i => i.kind === 'message' && i.role === 'user');
      if (message?.kind !== 'message') throw new Error('Missing attachment message');
      const expected = ['photo.png', ...docs.map(doc => doc.name)];
      const names = (html:string) => [...new Set(html.match(/photo\.png|notes\.txt|disk\.dmg/g))];
      // Failed storage keeps the bubble alive from its local uploads.
      expect(names(renderToStaticMarkup(createElement(AttachmentMessageContent, {message})))).toEqual(expected);
      await vi.waitFor(() => expect(save).toHaveBeenCalled());
      const [scene, ref, previews] = save.mock.calls[0];
      const lookup = vi.spyOn(cache, 'peekPreviews').mockReturnValue(structuredClone(previews));
      const restored = {...message, attachmentUploads:undefined, localDocumentNames:undefined};
      expect(names(renderToStaticMarkup(createElement(AttachmentMessageContent, {
        message:restored, imageCache:cache,
      })))).toEqual(expected);
      expect(lookup).toHaveBeenCalledWith(scene, ref);
    } finally { runtime.dispose(); cache.close(); }
  });

  it('keeps both parsed documents at their displayed positions after an inline image', async () => {
    const docs = [
      {name:'北场.txt', text:'编号 12｜开场 17:00'},
      {name:'南场.txt', text:'编号 35｜开场 19:30'},
    ];
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (input:string, init:RequestInit = {}) => {
      const {pathname, searchParams} = new URL(input);
      if (pathname === '/api/attachments') {
        const index = docs.findIndex(doc => doc.name === searchParams.get('filename'));
        return Response.json({attachment_id:'att_' + index, status:'ready'});
      }
      if (pathname.startsWith('/api/attachment-messages') && init.method === 'POST') {
        return Response.json({...view(), parts:docs.map(({name}, i) => ({
          type:'attachment', name, mime:'text/plain', size:3, parse_status:'ready',
          attachment_id:'att_' + i, job_id:'job_' + i,
        }))});
      }
      const job = /^\/api\/media-jobs\/job_(\d+)$/.exec(pathname);
      if (job) return Response.json({job_id:'job_' + job[1], attachment_id:'att_' + job[1],
        status:'succeeded', result_id:'result_' + job[1]});
      const parsed = /^\/api\/attachments\/att_(\d+)\/parsed$/.exec(pathname);
      if (parsed) return Response.json({attachment_id:'att_' + parsed[1], parse_result_id:'result_' + parsed[1],
        complete:true, total_segments:1, segments:[{text:docs[Number(parsed[1])].text}]});
      return original(input, init);
    });
    const {runtime} = await start();
    try {
      await runtime.send('只核对第 2 个附件', [
        {...file(), name:'标牌.png', type:'image/png'},
        ...docs.map(({name}) => ({...file(), name})),
      ]);
      await vi.advanceTimersByTimeAsync(100);
      expect(posts).toHaveLength(1);
      const {guide, attachment_sources} = posts[0].scene_meta;
      expect(attachment_sources).toEqual([{id:'att_0'}, {id:'att_1'}]);
      expect(guide.split('\n').filter((line:string) => /^(附件：|编号 )/.test(line))).toEqual([
        '附件："北场.txt"（第 2 个附件）', docs[0].text,
        '附件："南场.txt"（第 3 个附件）', docs[1].text,
      ]);
    } finally { runtime.dispose(); }
  });

  it.each([1, 2])('numbers a single document after %i inline image(s) across restart and retry', async count => {
    const images = [
      {...file(), name:'first.png', type:'image/png'},
      {...file(), name:'last.jpg', type:'image/jpeg', base64:'ZGVm'},
    ].slice(0, count);
    const names = [...images.map(image => image.name), 'notes.txt'];
    sendStatus = 422;
    let current = await start();
    try {
      await current.runtime.send('notes.txt', [file(), ...images]);
      await vi.advanceTimersByTimeAsync(100);
      expect(posts).toHaveLength(1);
      const saved = [...rows.values()][0];
      expect(saved.files.map(f => f.name)).toEqual(names);
      current.runtime.dispose();
      // Pre-upgrade queues persisted picker order, with the document first.
      saved.files.unshift(saved.files.pop()!);
      current = await start();
      const item = current.state.items.find(i => i.kind === 'message' && i.retry);
      if (item?.kind !== 'message') throw new Error('Missing retry');
      expect(item.attachmentUploads?.map(f => f.name)).toEqual(names);
      expect(posts).toHaveLength(1);
      sendStatus = 202;
      await item.retry!();
      await vi.advanceTimersByTimeAsync(100);
      expect(posts).toHaveLength(2);
      expect(posts[1]).toEqual(posts[0]);
      expect(posts[0].content).toEqual([
        {type:'text', text:'notes.txt'},
        ...images.map(image => ({type:'image', media_type:image.type, data:image.base64})),
      ]);
      expect(posts[0].scene_meta.guide).toContain(`附件："notes.txt"（第 ${count + 1} 个附件）`);
      expect(posts[0].scene_meta.attachment_sources).toEqual([{id:'att_one'}]);
      expect(requests.filter(p => p === '/api/attachments')).toHaveLength(1);
      expect(rows.size).toBe(0);
    } finally { current.runtime.dispose(); }
  });

  it('reconciles an unconfirmed local document only against its exact submission after restart',async()=>{
    const original=globalThis.fetch;
    vi.stubGlobal('fetch',async(input:string,init:RequestInit={})=>new URL(input).pathname==='/api/attachments'
      ? Response.json({error:{code:'UNSUPPORTED_TYPE'}},{status:415}) : original(input,init));
    failSend=true;
    let current=await start();
    try {
      await current.runtime.send('',[{...file(),name:'disk.dmg',sourceToken:'disk'}]);
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(()=>expect(posts).toHaveLength(1));
      const {message,scene_meta}=posts[0];
      expect(message).toContain('disk.dmg');
      expect([...rows.values()][0].attachment).toMatchObject({delivery:'unknown',submittedText:message,localRef:scene_meta.client_ref});
      current.runtime.dispose();
      const receipt={role:'user',content:message,scene_id:'room',scene_meta,at:new Date().toISOString()};
      history=[{...receipt,seq:1,scene_id:'other'},{...receipt,seq:2,content:'different'}];
      current=await start();
      await vi.advanceTimersByTimeAsync(100);
      expect(rows.size).toBe(1);
      history.push({...receipt,seq:3});
      await current.runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(2000);
      expect(rows.size).toBe(0);
      expect(posts).toHaveLength(1);
      expect(requests.some(path=>path.includes('/attachment-messages/doc_'))).toBe(false);
    }finally{current.runtime.dispose();}
  });

  it('retains the HTTP status and safe rejection code without persisting the response body',async()=>{
    const original=globalThis.fetch;
    vi.stubGlobal('fetch',async(input:string,init:RequestInit={})=>new URL(input).pathname==='/api/chat/stream'
      ? Response.json({error:{code:'INVALID_MESSAGE',message:'https://invalid.test/?token=private'}},{status:422}) : original(input,init));
    let current=await start();
    try {
      await current.runtime.send('',[file()]);
      await vi.advanceTimersByTimeAsync(100);
      expect(delivery).toBe('failed');
      expect(JSON.stringify([...rows.values()])).not.toContain('private');
      for(const restart of [false,true]){
        if(restart){current.runtime.dispose();current=await start();}
        const failed=current.state.items.find((m:any)=>m.retry);
        expect(failed).toMatchObject({queueHttpStatus:422,queueNotice:expect.stringMatching(/HTTP 422.*INVALID_MESSAGE/)});
      }
    }finally{current.runtime.dispose();}
  });
  it('merges discovered other-scene attachments chronologically with Heart history',async()=>{
    const now=Date.now();history=[{seq:1,role:'user',content:'最新提问',scene_id:'room',at:new Date(now).toISOString()},{seq:2,role:'assistant',content:'最新回复',scene_id:'room',at:new Date(now+1000).toISOString()}];
    const original=globalThis.fetch;
    vi.stubGlobal('fetch',vi.fn((input:string,init:RequestInit={})=>{
      if(new URL(input).pathname==='/api/attachment-messages' && init.method!=='POST')return Promise.resolve(Response.json({messages:[{...view(),scene_id:'samples',created_at:Math.floor(now/1000)-3600}],next_cursor:null}));
      return original(input,init);
    }));
    const {state,runtime}=await start();try{
      await vi.advanceTimersByTimeAsync(0);
      const messages=state.items.filter((item:any)=>item.kind==='message');
      expect(messages[0].id).toBe('attachment-'+id);
      expect(messages.findIndex((item:any)=>item.text==='最新提问')).toBeGreaterThan(0);
    }finally{runtime.dispose();}
  });

  it('keeps desktop files as Blobs and accepts files over the old 10 MiB limit',async()=>{
    const {state,runtime}=await start();try {
      const reader = vi.fn(); vi.stubGlobal('FileReader',reader);
      const file = new File([new Uint8Array(11 * 1024 * 1024)], 'large.bin', {type:'application/octet-stream'});
      runtime.handleFiles([file]);await vi.advanceTimersByTimeAsync(0);
      expect(state.files).toHaveLength(1);expect(state.files[0].blob).toBe(file);expect(state.files[0].base64).toBe('');expect(reader).not.toHaveBeenCalled();
      expect(requests.filter(path=>path==='/api/attachments')).toHaveLength(0);
      runtime.handleFiles([{name:'oversize.bin',size:128 * 1024 * 1024 + 1} as File]);await vi.advanceTimersByTimeAsync(0);
      expect(state.files).toHaveLength(1);expect(state.items.some((m:any)=>m.text?.includes('128 MiB'))).toBe(true);
    }finally{runtime.dispose();}
  });
  it('sends parsed context once, with a stable marker and no original base64',async()=>{
    const {state,runtime}=await start();try{
      await runtime.send('原始问题',[file()]);await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(1);expect(posts[0].message).toBe('原始问题');expect(posts[0].scene_meta.guide).toContain('解析资料');expect(posts[0].scene_meta.client_ref).toBe(id);expect(posts[0].attachments).toBeUndefined();
      expect(delivery).toBe('accepted');expect(rows.size).toBe(0);
      expect(state.items.some((m:any)=>m.attachmentViews?.[0].message_id===id)).toBe(true);
    }finally{runtime.dispose();}
  });
  it.each([200, 202])('keeps the attachment reply in the right turn while status sync is pending (%s)', async status => {
    const oldTime = new Date(Date.now() - 1000).toISOString();
    history = [{seq:1,role:'assistant',content:'上一条回复',scene_id:'room',at:oldTime}];
    const original = globalThis.fetch;
    let finishStatus!: () => void;
    const accepted = new Promise<void>(resolve => { finishStatus = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const pathname = new URL(input).pathname;
      if (pathname.startsWith('/api/attachment-messages') && init.method === 'POST' &&
          JSON.parse(init.body as string).delivery_status === 'accepted') await accepted;
      if (pathname === '/api/chat/stream') {
        posts.push(JSON.parse(init.body as string));
        return status === 200
          ? new Response('event: content_block_delta\ndata: {"delta":{"text":"附件回复"}}\n\nevent: message_stop\ndata: {}\n\n')
          : new Response(new ReadableStream(), {status: 202});
      }
      return original(input, init);
    }));
    const {state,runtime} = await start();
    try {
      await runtime.send('原始问题', [file()]);
      await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(1);
      const position = () => state.items.map(item => item.kind === 'message' ? item.text : item.kind);
      expect(position().indexOf('原始问题')).toBeGreaterThan(position().indexOf('上一条回复'));
      expect(position().indexOf('run')).toBeGreaterThan(position().indexOf('原始问题'));
      if (status === 202) {
        const at = new Date().toISOString();
        history.push({seq:2,role:'user',content:posts[0].message,scene_meta:posts[0].scene_meta,scene_id:'room',at},
          {seq:3,role:'assistant',content:'附件回复',scene_id:'room',at});
        await vi.advanceTimersByTimeAsync(2200);
      }
      expect(position().indexOf('附件回复')).toBeGreaterThan(position().indexOf('原始问题'));
      expect(state.streaming).toBe(false);
      expect(state.items.filter(item => item.kind === 'run').at(-1)?.waitingForReply).toBe(false);
    } finally {
      finishStatus();
      await vi.advanceTimersByTimeAsync(0);
      runtime.dispose();
    }
  });
  it('does not retry a Heart request with an unknown outcome, including after restart',async()=>{
    failSend=true;let current=await start();
    await current.runtime.send('',[file()]);await vi.advanceTimersByTimeAsync(0);expect(posts).toHaveLength(1);expect(delivery).toBe('unknown');
    current.runtime.dispose();current=await start();try{await vi.advanceTimersByTimeAsync(10000);expect(posts).toHaveLength(1);expect(rows.size).toBe(1);}finally{current.runtime.dispose();}
  });
  it('resumes the same parser job after restart without uploading or forcing a new parse',async()=>{
    jobState='running';let current=await start();await current.runtime.send('原始问题',[file()]);await vi.advanceTimersByTimeAsync(0);
    expect(posts).toHaveLength(0);expect([...rows.values()][0].files[0].jobId).toBe('job_one');current.runtime.dispose();await vi.advanceTimersByTimeAsync(0);
    const uploads=requests.filter(p=>p==='/api/attachments').length, parses=requests.filter(p=>p.endsWith('/parse')).length;
    jobState='succeeded';current=await start();try{await vi.advanceTimersByTimeAsync(0);expect(posts).toHaveLength(1);expect(requests.filter(p=>p==='/api/attachments')).toHaveLength(uploads);expect(requests.filter(p=>p.endsWith('/parse'))).toHaveLength(parses);}finally{current.runtime.dispose();}
  });
  function loseAttachmentDetails() {
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (input:string, init:RequestInit={}) => {
      const path = new URL(input).pathname;
      if (init.method !== 'POST' && path === '/api/attachment-messages/' + id)
        return Response.json({error:{code:'MESSAGE_NOT_FOUND'}},{status:404});
      if (init.method !== 'POST' && path === '/api/attachment-messages')
        return Response.json({messages:[]});
      return original(input,init);
    });
  }
  it.each(['reload during parsing','manual retry after rejection'])(
    'falls back to the original with the same reference when attachment details disappear on %s',
    async scenario => {
      const retry = scenario === 'manual retry after rejection';
      if (retry) sendStatus = 422;
      else jobState = 'running';
      let current = await start();
      try {
        await current.runtime.send('原始问题',[{...file(),sourceToken:'local-ref'}]);
        await vi.advanceTimersByTimeAsync(0);
        expect(posts).toHaveLength(retry ? 1 : 0);
        expect([...rows.values()][0]).toMatchObject({
          phase:retry ? 'failed' : 'preparing',attachment:{messageId:id},files:[{jobId:'job_one'}],
        });
        loseAttachmentDetails();
        if (retry) {
          const item = current.state.items.find(item => item.kind==='message' && item.retry);
          if (item?.kind!=='message') throw new Error('Missing retry');
          sendStatus = 202;
          await item.retry!();
        } else {
          current.runtime.dispose();
          current = await start();
        }
        await vi.advanceTimersByTimeAsync(3000);
        expect(posts).toHaveLength(retry ? 2 : 1);
        expect(posts.at(-1)).toMatchObject({message:'原始问题',scene_meta:{
          client_ref:id,guide:'',attachment_sources:[{id:'att_one',token:'local-ref',localOnly:true}],
        }});
        expect(requests.filter(path => path==='/api/attachments')).toHaveLength(1);
        expect(parseForces).toEqual([false]);
        expect(rows.size).toBe(0);
        expect(current.state.items.some(item => item.kind==='message' && item.retry)).toBe(false);
      } finally {current.runtime.dispose();}
    },
  );
  it.each(['accepted','sending','unknown'] as const)(
    'does not replay delivery in state %s on restart when the gateway has lost the attachment details',
    async status => {
      const key = crypto.randomUUID();
      rows.set(key,{id:key,endpoint,scene:{sceneId:'room'},createdAt:Date.now(),text:'原始问题',
        phase:'sending',attachment:{messageId:id,delivery:status},
        files:[{...file(),attachmentId:'att_one',sourceToken:'local-ref'}]});
      loseAttachmentDetails();
      const {state,runtime} = await start();
      try {
        await vi.advanceTimersByTimeAsync(5000);
        expect(posts).toHaveLength(0);
        expect(requests).not.toContain('/api/attachments');
        expect(rows.size).toBe(status==='accepted' ? 0 : 1);
        expect(state.items.some(item => item.kind==='message' && item.retry)).toBe(false);
      } finally {runtime.dispose();}
    },
  );
  it('stops polling when the runtime closes between parser requests', async () => {
    jobState = 'running';
    const {runtime} = await start();
    await runtime.send('原始问题', [file()]);
    await vi.advanceTimersByTimeAsync(0);
    const polls = () => requests.filter(path => path === '/api/media-jobs/job_one').length;
    expect(polls()).toBe(1);
    runtime.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(polls()).toBe(1);
    expect(posts).toHaveLength(0);
    expect([...rows.values()][0].files[0].jobId).toBe('job_one');
  });
  it('stops an in-flight upload through the same composer action',async()=>{
    const original=globalThis.fetch;let aborted=false;
    vi.stubGlobal('fetch',vi.fn((input:string,init:RequestInit={})=>{
      if(new URL(input).pathname==='/api/attachments')return new Promise<Response>((_resolve,reject)=>{
        const cancel=()=>{aborted=true;reject(new DOMException('Cancelled','AbortError'));};
        if(init.signal?.aborted)cancel();else init.signal?.addEventListener('abort',cancel,{once:true});
      });
      return original(input,init);
    }));
    const {state,runtime}=await start();try{
      await runtime.send('原始问题',[file()]);await vi.advanceTimersByTimeAsync(0);
      expect(state.attachmentPending).toBe(true);
      await runtime.stopCurrentTurn();await vi.advanceTimersByTimeAsync(3000);
      expect(aborted).toBe(true);expect(state.attachmentPending).toBe(false);
      expect(rows.size).toBe(0);expect(parseForces).toHaveLength(0);expect(posts).toHaveLength(0);
    }finally{runtime.dispose();}
  });
  it('uses the composer stop action to cancel parsing and never sends its result',async()=>{
    jobState='running';const {state,runtime}=await start();try{await runtime.send('原始问题',[file()]);await vi.advanceTimersByTimeAsync(0);
      expect(state.attachmentPending).toBe(true);expect(state.streaming).toBe(false);
      await runtime.stopCurrentTurn();expect(state.attachmentPending).toBe(false);expect(state.stopping).toBe(false);jobState='succeeded';await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toHaveLength(0);expect(delivery).toBe('cancelled');expect(rows.size).toBe(0);
    }finally{runtime.dispose();}
  });
  it('restores accepted attachments from history markers even when pending is empty',async()=>{
    delivery='accepted';history=[{seq:1,role:'user',content:`原始问题\n解析资料\n[attachment-message:v1:${id}]`,scene_id:'room',at:new Date().toISOString()}];
    const {state,runtime}=await start();try{await vi.advanceTimersByTimeAsync(0);
      const users=state.items.filter((m:any)=>m.kind==='message'&&m.role==='user') as any[];expect(users).toHaveLength(1);expect(users[0].attachmentViews[0].message_id).toBe(id);
      const markup=renderToStaticMarkup(createElement(AttachmentMessageContent,{message:users[0]}));expect(markup).toContain('原始问题');expect(markup).toContain('notes.txt');expect(markup).not.toContain('解析资料');expect(markup).not.toContain('attachment-message:v1');
    }finally{runtime.dispose();}
  });
  it('stops attachment polling once history has a completed accepted view',async()=>{
    delivery='accepted';history=[{seq:1,role:'user',content:`原始问题\n[attachment-message:v1:${id}]`,scene_id:'room',at:new Date().toISOString()}];
    const {runtime}=await start();try{
      await vi.advanceTimersByTimeAsync(50);
      const count=()=>requests.filter(path=>path.startsWith('/api/attachment-messages')).length;
      const initial=count();await vi.advanceTimersByTimeAsync(60000);
      expect(count()).toBe(initial);
    }finally{runtime.dispose();}
  });
  it('lets a user retry a definitive rejected send using the same files and parse jobs',async()=>{
    sendStatus=400;const {state,runtime}=await start();try {await runtime.send('原始问题',[{...file(),sourceToken:'local-ref'}]);await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(1);expect(delivery).toBe('failed');
      const item=state.items.find((m:any)=>m.retry) as any;expect(item).toBeDefined();sendStatus=202;await item.retry();await vi.advanceTimersByTimeAsync(0);
      expect(posts).toHaveLength(2);expect(delivery).toBe('accepted');expect(parseForces).toEqual([false]);
      for (const post of posts)
        expect(post.scene_meta.attachment_sources).toEqual([{id:'att_one',token:'local-ref'}]);
    }finally{runtime.dispose();}
  });
  it('waits through reloads and sends the completed parse even after several minutes', async () => {
    jobState = 'running';
    let current = await start();
    try {
      await current.runtime.send('请修改', [{ ...file(), sourceToken: 'local-ref' }]);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(posts).toHaveLength(0);
      current.runtime.dispose();
      current = await start();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(posts).toHaveLength(0);
      expect(current.state.attachmentPending).toBe(true);
      jobState = 'succeeded';
      await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toHaveLength(1);
      expect(posts[0].scene_meta.guide).toContain('解析资料');
      expect(posts[0].scene_meta.attachment_sources).toEqual([{id:'att_one',token:'local-ref'}]);
      expect(delivery).toBe('accepted');
      expect(rows.size).toBe(0);
    } finally { current.runtime.dispose(); }
  });

  it.each(['/parse','/media-jobs/job_one','/parsed'])('waits for %s until the user cancels', async route => {
    vi.spyOn(AbortSignal,'timeout').mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const original = globalThis.fetch;
    let aborted = false;
    vi.stubGlobal('fetch', (input:string, init: RequestInit = {}) => {
      if (!new URL(input).pathname.endsWith(route)) return original(input,init);
      return new Promise<Response>((_,reject) => {
        init.signal!.addEventListener('abort', () => {
          aborted = true;
          reject(init.signal!.reason);
        }, { once: true });
      });
    });
    const {runtime}=await start();
    try {
      await runtime.send('请修改',[{...file(),sourceToken:'local-ref'}]);
      await vi.advanceTimersByTimeAsync(180_000);
      expect(posts).toHaveLength(0);
      expect(aborted).toBe(false);
      await runtime.stopCurrentTurn();
      await vi.advanceTimersByTimeAsync(3000);
      expect(aborted).toBe(true);
      expect(posts).toHaveLength(0);
      expect(delivery).toBe('cancelled');
      expect(rows.size).toBe(0);
    } finally {runtime.dispose();}
  });
  it('waits for the job, then sends once with the source and no parse on failure',async()=>{
    jobState='running';
    const {state,runtime}=await start();
    try {
      await runtime.send('修改原件',[{...file(),sourceToken:'local-ref'}]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toHaveLength(0);
      jobState='failed';
      await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({message:'修改原件',scene_meta:{
        client_ref:id,guide:'',attachment_sources:[{id:'att_one',token:'local-ref',localOnly:true}],
      }});
      expect(posts[0].attachments).toBeUndefined();
      expect(parseForces).toEqual([false]);
      expect(requests.some(path=>path.endsWith('/parsed'))).toBe(false);
      expect(rows.size).toBe(0);
      expect(delivery).toBe('accepted');
      expect(state.items.some((m:any)=>m.retry)).toBe(false);
    } finally {runtime.dispose();}
  });
  it.each(['/parse','/media-jobs/job_one','/parsed'])('sends an attachment-only message when %s fails',async route=>{
    const original=globalThis.fetch;
    vi.stubGlobal('fetch', (input:string,init:RequestInit={}) =>
      new URL(input).pathname.endsWith(route)
        ? Promise.resolve(Response.json({error:'parser unavailable'},{status:503}))
        : original(input,init));
    const {runtime}=await start();
    try {
      await runtime.send('',[file()]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({message:expect.stringContaining('notes.txt'),scene_meta:{
        client_ref:id,guide:'',attachment_sources:[{id:'att_one',localOnly:true}],
      }});
      expect(rows.size).toBe(0);
      expect(delivery).toBe('accepted');
    } finally {runtime.dispose();}
  });
  it.each([['原始问题',true],['',true],['',false]] as const)('merges the attachment echo for "%s" with metadata=%s',async(text,hasMeta)=>{
    const {state,runtime}=await start();try{await runtime.send(text,[file()]);await vi.advanceTimersByTimeAsync(0);
      expect(posts[0].message).toEqual(text || expect.stringContaining('notes.txt'));
      history=[{seq:1,role:'user',content:posts[0].message,scene_meta:hasMeta ? posts[0].scene_meta : undefined,scene_id:'room',at:new Date().toISOString()}];
      const refreshing=runtime.refreshHistory();await vi.advanceTimersByTimeAsync(50);await refreshing;
      const users=state.items.filter((m:any)=>m.kind==='message'&&m.role==='user') as any[];
      expect(users).toHaveLength(1);expect(users[0].historySeq).toBe(1);expect(users[0].attachmentViews[0].message_id).toBe(id);
    }finally{runtime.dispose();}
  });
  it('does not display 100% success while results are assembling',()=>{
    expect(attachmentProgress({...view().parts[1],type:'attachment',progress:{stage:'assembling',completed:2,total:2},parse_status:'parsing'} as any)).toBe('正在整理完整结果');
  });
});

describe('PB-68 attachment and message delivery', () => {
  function queuedMessage(state: ChatState) {
    const item = state.items.find(item => item.kind === 'message' && item.queued);
    if (item?.kind !== 'message') throw new Error('Missing queued message');
    return item;
  }

  it.each([502, 408, 'disconnect'] as const)(
    'keeps the message available for review until Heart confirms delivery after %s',
    async failure => {
      if (failure === 'disconnect') failSend = true;
      else sendStatus = failure;
      const {state, runtime} = await start();
      try {
        await runtime.send('原始问题', [file()]);
        await vi.advanceTimersByTimeAsync(5000);
        expect(posts).toHaveLength(1);
        expect(delivery).toBe('unknown');
        expect([...rows.values()]).toMatchObject([{
          phase: 'sending', text: '原始问题', attachment: {messageId: id, delivery: 'unknown'},
          files: [{name: 'notes.txt', attachmentId: 'att_one'}],
        }]);
        const item = queuedMessage(state);
        expect(item.queueNotice).toContain('送达未确认');
        expect(item.retry).toBeUndefined();
        const receipt = {role: 'user', scene_id: 'room', content: posts[0].message, scene_meta: posts[0].scene_meta};
        history = [
          {...receipt, seq: 1, scene_id: 'other'},
          {...receipt, seq: 2, scene_meta: {client_ref: 'msg_' + 'b'.repeat(64)}},
        ];
        await item.reviewQueued!();
        expect(rows.size).toBe(1);
        expect(item.queueNotice).toContain('送达未确认');
        history.push({...receipt, seq: 3});
        await item.reviewQueued!();
        await vi.advanceTimersByTimeAsync(100);
        expect(rows.size).toBe(0);
        expect(state.queued).toBe(0);
        const confirmed = state.items.find(item => item.kind === 'message' && item.historySeq === 3);
        expect(confirmed).toMatchObject({
          attachmentRef: id, text: '原始问题', attachmentViews: [{delivery_status: 'accepted'}],
        });
        expect(confirmed?.kind === 'message' && confirmed.queueNotice).toBeUndefined();
        expect(posts).toHaveLength(1);
        expect(requests.filter(path => path === '/api/attachments')).toHaveLength(1);
      } finally { runtime.dispose(); }
    },
  );

  it('does not accept a caption-only image echo or a different image reference', async () => {
    failSend = true;
    const {state, runtime} = await start();
    try {
      await runtime.send('图片说明', [{...file(), name: 'sample.png', type: 'image/png'}]);
      await vi.advanceTimersByTimeAsync(100);
      const item = queuedMessage(state);
      const caption = {role: 'user', scene_id: 'room', content: '图片说明', at: new Date().toISOString()};
      history = [
        {...caption, seq: 1},
        {...caption, seq: 2, scene_meta: {client_ref: 'img_' + crypto.randomUUID()}},
      ];
      await item.reviewQueued!();
      expect(rows.size).toBe(1);
      expect(item.queueNotice).toContain('送达未确认');
      history.push({...caption, seq: 3, scene_meta: posts[0].scene_meta});
      await runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(100);
      expect(rows.size).toBe(0);
      expect(state.queued).toBe(0);
      expect(posts).toHaveLength(1);
    } finally { runtime.dispose(); }
  });

  it('checks for a late receipt before retrying a rejected message', async () => {
    sendStatus = 422;
    const {state, runtime} = await start();
    try {
      await runtime.send('原始问题', [file()]);
      await vi.advanceTimersByTimeAsync(100);
      const item = queuedMessage(state);
      expect(item.queueHttpStatus).toBe(422);
      expect(item.queueNotice).toContain('消息未送达');
      history = [{seq: 1, role: 'user', scene_id: 'room', content: posts[0].message, scene_meta: posts[0].scene_meta}];
      sendStatus = 202;
      await item.retry!();
      await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toHaveLength(1);
      expect(rows.size).toBe(0);
      expect(state.queued).toBe(0);
      expect(state.items.filter(item => item.kind === 'message' && item.role === 'user'))
        .toMatchObject([{historySeq: 1, text: '原始问题', attachmentViews: [{delivery_status: 'accepted'}]}]);
    } finally { runtime.dispose(); }
  });

  it.each(['before upload', 'during upload'] as const)(
    'waits for connectivity when the active stream check throws %s, then sends once',
    async stage => {
      const {state, runtime} = await start();
      const original = globalThis.fetch;
      let offline = stage === 'before upload';
      const keys: (string | null)[] = [];
      vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
        const path = new URL(input).pathname;
        if (path === '/api/attachments') {
          keys.push(new Headers(init.headers).get('Idempotency-Key'));
          if (stage === 'during upload' && keys.length === 1) {
            offline = true;
            throw new TypeError('Upload interrupted');
          }
        }
        if (offline && path === '/api/stream/active') throw new TypeError('Offline');
        return original(input, init);
      });
      try {
        await runtime.send('原始问题', [file()]);
        await vi.advanceTimersByTimeAsync(3000);
        expect(queuedMessage(state).queueNotice).toContain('消息尚未发送');
        expect([...rows.values()]).toMatchObject([{
          phase: 'queued', text: '原始问题', files: [file()],
        }]);
        expect(posts).toHaveLength(0);
        expect(keys).toHaveLength(stage === 'before upload' ? 0 : 1);
        offline = false;
        await vi.advanceTimersByTimeAsync(5000);
        expect(keys).toHaveLength(stage === 'before upload' ? 1 : 2);
        expect(keys[0]).toBeTruthy();
        expect(new Set(keys).size).toBe(1);
        expect(posts).toMatchObject([{message: '原始问题', scene_meta: {client_ref: id}}]);
        expect(rows.size).toBe(0);
        expect(delivery).toBe('accepted');
      } finally { runtime.dispose(); }
    },
  );

  it('resumes a lost gateway sending update only when Heart has not been called', async () => {
    const original = globalThis.fetch;
    let cut = true;
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const response = await original(input, init);
      if (cut && delivery === 'sending') {
        cut = false;
        vi.stubGlobal('navigator', {onLine: false});
        throw new TypeError('Lost gateway update response');
      }
      return response;
    });
    let current = await start();
    try {
      await current.runtime.send('原始问题', [file()]);
      await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toHaveLength(0);
      expect(delivery).toBe('sending');
      expect(queuedMessage(current.state).queueNotice).toContain('消息尚未发送');
      current.runtime.dispose();
      current = await start();
      expect(posts).toHaveLength(0);
      vi.stubGlobal('navigator', {onLine: true});
      await vi.advanceTimersByTimeAsync(5000);
      expect(posts).toMatchObject([{message: '原始问题', scene_meta: {client_ref: id}}]);
      expect(requests.filter(path => path === '/api/attachments')).toHaveLength(1);
      expect(rows.size).toBe(0);
    } finally { current.runtime.dispose(); }
  });

  it.each(['new', 'legacy', 'jobs', 'sending'] as const)('never treats gateway acceptance as a Heart receipt (%s)', async kind => {
    if (kind === 'new' || kind === 'legacy') delivery = 'accepted';
    else {
      const original = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
        const response = await original(input, init);
        if (new URL(input).pathname.endsWith('/' + id) && init.method === 'POST') {
          const body = JSON.parse(init.body as string);
          if (kind === 'jobs' ? body.jobs : body.delivery_status === 'sending') {
            delivery = 'accepted';
            return Response.json(view());
          }
        }
        return response;
      });
    }
    if (kind === 'legacy') {
      const key = crypto.randomUUID();
      rows.set(key, {id: key, endpoint, scene: {sceneId: 'room'}, createdAt: Date.now(),
        text: '原始问题', phase: 'failed', attachment: {messageId: id, delivery: 'accepted'},
        files: [{...file(), attachmentId: 'att_one'}]});
    }
    const {state, runtime} = await start();
    try {
      if (kind !== 'legacy') await runtime.send('原始问题', [file()]);
      await vi.advanceTimersByTimeAsync(5000);
      const item = queuedMessage(state);
      expect(item.queueNotice).toContain('送达未确认');
      expect(item.retry).toBeUndefined();
      expect(rows.size).toBe(1);
      history = [{role: 'user', seq: 1, content: '原始问题', scene_id: 'room', scene_meta: {client_ref: id}}];
      await item.reviewQueued!();
      await vi.advanceTimersByTimeAsync(100);
      expect(rows.size).toBe(0);
      expect(posts).toHaveLength(0);
    } finally { runtime.dispose(); }
  });

  it('retains a confirmed receipt when the original POST later times out', async () => {
    const original = globalThis.fetch;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const response = await original(input, init);
      if (new URL(input).pathname === '/api/chat/stream') await pending;
      return response;
    });
    sendStatus = 502;
    const {state, runtime} = await start();
    try {
      await runtime.send('原始问题', [file()]);
      await vi.advanceTimersByTimeAsync(100);
      history = [{role: 'user', seq: 1, content: posts[0].message, scene_id: 'room', scene_meta: posts[0].scene_meta}];
      await runtime.refreshHistory();
      await vi.advanceTimersByTimeAsync(100);
      finish();
      await vi.advanceTimersByTimeAsync(100);
      expect(rows.size).toBe(0);
      expect(posts).toHaveLength(1);
      expect(delivery).toBe('accepted');
      expect(state.items.filter(item => item.kind === 'message' && item.role === 'user'))
        .toMatchObject([{historySeq: 1, attachmentViews: [{delivery_status: 'accepted'}]}]);
    } finally { finish(); runtime.dispose(); }
  });

  it('allows retry if the sending checkpoint fails before the chat POST', async () => {
    const {state, runtime} = await start();
    const write = vi.mocked(SceneQueueStore.prototype.write);
    const persist = write.getMockImplementation()!;
    let failCheckpoint = true;
    write.mockImplementation(async row => {
      if (failCheckpoint && typeof row !== 'string' && row.phase === 'sending') {
        failCheckpoint = false;
        throw new Error('Storage unavailable');
      }
      await persist(row);
    });
    try {
      await runtime.send('原始问题', [file()]);
      await vi.advanceTimersByTimeAsync(100);
      expect(posts).toHaveLength(0);
      const item = queuedMessage(state);
      expect(item.queuePhase).toBe('failed');
      expect(item.queueNotice).toContain('无法保存发送状态');
      await item.retry!();
      await vi.advanceTimersByTimeAsync(3000);
      expect(posts).toMatchObject([{message: '原始问题', scene_meta: {client_ref: id}}]);
      expect(requests.filter(path => path === '/api/attachments')).toHaveLength(1);
      expect(rows.size).toBe(0);
    } finally { runtime.dispose(); }
  });
});

it('PB-127 verifies a lost create response before the only chat submission', async () => {
  const original=globalThis.fetch;
  const order:string[]=[];
  vi.stubGlobal('fetch',async(input:string,init:RequestInit={})=>{
    const path=new URL(input).pathname;
    if(path==='/api/attachment-messages'){
      if(init.method==='POST'){order.push('lost'); throw new TypeError('lost response');}
      if(order.length)order.push('verify');
    }
    if(path==='/api/chat/stream')order.push('chat');
    return original(input,init);
  });
  const {runtime}=await start();
  try{
    await runtime.send('原始问题',[file()]);
    await vi.advanceTimersByTimeAsync(100);
    expect(order.slice(0,3)).toEqual(['lost','verify','chat']);
    expect(posts).toHaveLength(1);
    expect(posts[0].scene_meta.client_ref).toBe(id);
    expect(HistoryCache.prototype.savePreviews).not.toHaveBeenCalled();
  }finally{runtime.dispose();}
});
