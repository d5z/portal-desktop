import {dispatchSnapshot} from '../../desktop/main/work/queries/snapshot';
import {codexDirectoryProjectId} from '../../desktop/main/agent-bridge/project-identity';
import {deletionPlan} from '../../desktop/shared/work/deletion';
import {publishResults} from '../../desktop/main/work/runs/callbacks';
import {initializeLocale,getLocale} from '../../desktop/shared/i18n';
import {createHash,randomUUID} from 'node:crypto';
import {it, expect,vi} from 'vitest';
import {mkdtemp,rm,readFile,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {WorkPermissions} from '../../desktop/main/work/permissions';
import {WorkNetwork} from '../../desktop/main/work/network';
import {nativeSourceScenes} from '../../desktop/main/work/items';
import {recordedTaskStatus} from '../../desktop/main/work/queries/tasks';
import {WorkState} from '../../desktop/main/work/runtime';
import {WorkCallbacks} from '../../desktop/main/work/callback-scope';
import {claimHistory} from '../../desktop/main/work/legacy';
import {workStorageKey,writeWorkJson} from '../../desktop/main/work/persist';
import {reviewedWorkCommand} from '../../desktop/main/work/commands';

it('claims history once without carrying grants, pending launches, callback retries or replacing current work',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'work-history-'));
 const endpoint='https://example.org/project';
 const key=workStorageKey(endpoint)+'.json';
 const file=path.join(root,'items',key);
 const state=(subject:string)=>{
 const current=()=>({endpoint,directory:root,subject,pid:10});
 return new WorkState(new WorkNetwork(()=>'',current,fetch,root),current,fetch,root,subject);
 };
 try {
 const old={items:[{id:'old',runIds:['run'],stage:'in_progress',executionDirectory:{source:'custom',directory:root},activeRun:{taskId:'run'},workflow:{},handoff:{},wakeup:{},launches:[{fallback:{}}],questions:[{resume:{taskId:'run'}}]}, {id:'same',title:'old'}],pending:[{taskId:'run'}],results:[{id:'result',taskId:'run',workdir:root,delivery:{retryAt:1}}],since:1};
 await writeWorkJson(file,old);
 await writeWorkJson(path.join(root,key),[{id:'legacy',name:'project',directory:root,createdAt:1,rules:{},registration:{id:'old'}}]);
 await writeWorkJson(path.join(root,'imports',key),{projectIds:['project'],taskIds:['task']});
 const ctx=state('one');
 await ctx.items.update(endpoint,d=>{d.items.push({id:'same',title:'current'} as any)});
 const accept=vi.fn(async()=>true);
 const claim=(owner:WorkState,confirm=accept)=>claimHistory(owner,endpoint,endpoint,confirm,()=>{});
 await claim(ctx,vi.fn(async()=>false));
 expect((await ctx.items.read(endpoint)).items).toHaveLength(1);
 await claim(ctx);
 await claim(ctx);
 const other=state('two');
 await claim(other);
 expect(accept).toHaveBeenCalledOnce();
 expect((await other.items.read(endpoint)).items).toEqual([]);
 const data=await ctx.items.read(endpoint);
 expect(data.items.map(i=>i.id)).toEqual(['same','old']);
 expect(data.items[0].title).toBe('current');
 expect(data.pending).toEqual([]);
 expect(data.items[1]).toMatchObject({stage:'blocked',questions:[{}]});
 for(const key of ['workflow','handoff','wakeup','activeRun','launches']) expect(data.items[1]).not.toHaveProperty(key);
 expect(data.results[0].deferCallback).toBe(true);
 expect(data.results[0].workdir).toBeUndefined();
 expect(data.results[0].archivedWorkdir).toBe(root);
 expect(data.items[1].executionDirectory).toBeUndefined();
 expect(await ctx.projects.permitsWorkdir(endpoint,root)).toBe(false);
 expect((await ctx.projects.list(endpoint))[0].rules).toBeUndefined();
 expect(await ctx.imports.read(endpoint)).toEqual({projectIds:[],taskIds:[]});
 expect(data.archivedProjectIds).toEqual(['project']);
 expect(data.archivedTaskIds).toEqual(['task']);
 expect(JSON.parse(await readFile(file,'utf8'))).toEqual(old);
 const from=path.join(root,'items',workStorageKey(endpoint,'one')+'.json');
 const original=await readFile(from,'utf8');
 const rotate=(confirm:()=>Promise<boolean>)=>claimHistory(other,endpoint,endpoint,confirm,()=>{},undefined,'one');
 await rotate(async()=>false);
 expect((await other.items.read(endpoint)).items).toEqual([]);
 const allow=vi.fn(async()=>true);
 await rotate(allow);
 await rotate(allow);
 expect(allow).toHaveBeenCalledOnce();
 expect((await other.items.read(endpoint)).items.map(item=>item.id)).toEqual(['same','old']);
 expect(await other.projects.permitsWorkdir(endpoint,root)).toBe(false);
 expect((await other.items.read(endpoint)).results[0].deferCallback).toBe(true);
 expect(await readFile(from,'utf8')).toBe(original);
 }finally{await rm(root,{recursive:true,force:true})}
});

it('keeps old native runs and selections historical when rotating identities', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-native-history-'));
  try {
    const endpoint = 'https://example.org/work';
    const owner = { directory: root, endpoint, subject: 'new', pid: 1 };
    const file = (folder: string, subject: string) =>
      path.join(root, folder, workStorageKey(endpoint, subject) + '.json');
    const managed = 'agent_codex_managed',
      selected = 'agent_codex_selected',
      current = 'agent_codex_current';
    const old = {
      items: [
        {
          id: 'old',
          stage: 'review',
          runIds: [managed],
          runRoots: { [managed]: managed },
          activeRun: { taskId: managed },
          executions: [{ taskId: managed, resultId: 'report' }],
        },
      ],
      pending: [],
      results: [
        { id: 'report', taskId: managed, sceneId: 'old-scene', summary: 'saved', status: 'done' },
      ],
      since: 1,
    };
    await writeWorkJson(file('items', 'old'), old);
    await writeWorkJson(file('imports', 'old'), { projectIds: [], taskIds: [selected] });
    await writeWorkJson(file('items', 'new'), {
      items: [],
      pending: [],
      since: 1,
      results: [{ id: 'current', taskId: current, sceneId: 's' }],
    });
    await writeWorkJson(file('imports', 'new'), { projectIds: [], taskIds: [current] });
    const host = new WorkNetwork(
      () => 'beings://desktop/',
      () => owner,
      fetch,
      root,
    );
    const bridge = {
      read: vi.fn(),
      selectedTasks: vi.fn(async () => []),
      invalidate: vi.fn(),
      snapshot: vi.fn(async () => ({ tasks: [{ id: managed, workdir: root }] })),
    };
    host.bridge = bridge as unknown as WorkNetwork['bridge'];
    await host.recoverHistory(
      async () => true,
      async () => undefined,
      'old',
    );
    const request = (id: string, action = '') =>
      host.handle(
        new Request('beings://desktop/api/subagent/tasks/' + id + action, {
          method: action.startsWith('/') ? 'POST' : 'GET',
          headers: {
            'X-Being-Endpoint': endpoint,
            'X-Work-Scene': 's',
            'Content-Type': 'application/json',
          },
          body: action.startsWith('/')
            ? JSON.stringify({ message: 'continue', request_id: 'next' })
            : undefined,
        }),
      );
    for (const id of [managed, selected])
      for (const action of ['', '/messages', '/cancel'])
        expect((await request(id, action)).status, id + action).toBe(404);
    expect(bridge.read).not.toHaveBeenCalled();
    expect(bridge.selectedTasks).not.toHaveBeenCalled();
    expect((await request(current, '?view=source')).status).toBe(200);
    const imported = JSON.parse(await readFile(file('items', 'new'), 'utf8'));
    expect(imported.items[0]).toMatchObject({
      runIds: [],
      archivedRunIds: [managed],
      executions: old.items[0].executions,
    });
    expect(imported.items[0].runRoots?.[managed]).toBeUndefined();
    expect(imported.results.find((row: any) => row.id === 'report')).toMatchObject(old.results[0]);
    expect(imported.archivedTaskIds).toEqual([selected]);
    // Selecting the same native session later cannot revive its previous identity's scene or status.
    expect(nativeSourceScenes(imported).has(managed)).toBe(false);
    imported.pending.push({ taskId: managed, sceneId: 'current-scene' });
    expect(nativeSourceScenes(imported).get(managed)).toBe('current-scene');
    expect(
      recordedTaskStatus(imported.results)({
        id: managed,
        latestTurnId: 'report',
        status: 'unknown',
      } as any).status,
    ).toBe('unknown');
    expect(JSON.parse(await readFile(file('items', 'old'), 'utf8'))).toEqual(old);
    const select = (id: string) =>
      host.handle(
        new Request('beings://desktop/api/work/imports', {
          method: 'PATCH',
          headers: {
            'X-Being-Endpoint': endpoint,
            'X-Work-Scene': 's',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ add: { taskIds: [id], projectIds: [] } }),
        }),
      );
    expect((await select(selected)).status).toBe(400);
    expect((await select(managed)).status).toBe(200);
    expect(bridge.snapshot).toHaveBeenCalledWith([managed]);
    expect((await request(managed, '?view=source')).status).toBe(404);
    expect(JSON.parse(await readFile(file('imports', 'new'), 'utf8')).taskIds).toEqual([
      current,
      managed,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('requires the exact live task, scene, owner, result and review rule or unanswered continuation',()=>{
 const callbacks=new WorkCallbacks();
 const owner={endpoint:'one',subject:'a',directory:''};
 const event={scene:'s',itemId:'i',taskId:'t'};
 const id=callbacks.register(owner,{...event,resultId:'r',ruleId:'rule'});
 expect(callbacks.resolve(id,'other',()=>true)).toBeUndefined();
 expect(callbacks.resolve(id,'s',()=>false)).toBeUndefined();
 const scope=callbacks.resolve(id,'s',o=>o===owner)!;
 const item:any={id:'i',stage:'review',executions:[{taskId:'t',resultId:'r'}],handoff:{id:'rule',sceneId:'s',executor:'being',status:'armed'}};
 const data:any={items:[item],results:[{id:'r',taskId:'t',status:'done'}]};
 const call=(name:string,input:any)=>scope.authorize(data,reviewedWorkCommand(name,input));
 expect(call('read-item',{item_id:'i'})).toBe('read');
 expect(call('read-item',{item_id:'other'})).toBeUndefined();
 expect(call('accept',{item_id:'i',resultId:'r'})).toBe('review');
 expect(call('accept',{item_id:'i',resultId:'old'})).toBeUndefined();
 expect(call('delete',{item_id:'i'})).toBeUndefined();
 item.handoff.requireHumanAcceptance=true;
 expect(call('accept',{item_id:'i',resultId:'r'})).toBeUndefined();
 item.executions.push({resultId:'new'});
 expect(call('read-delivery',{result_id:'r'})).toBeUndefined();
 item.runIds=['t'];item.questions=[{id:'q',status:'answered',resume:{taskId:'t',sceneId:'s'}}];
 const answer=callbacks.resolve(callbacks.register(owner,{...event,questionId:'q'}),'s',()=>true)!;
 const send=reviewedWorkCommand('send',{task_id:'t',question_id:'q',scene_id:'s',message:'continue'});
 expect(answer.authorize(data,send)).toBe('continue');
 item.questions[0].resume.resumedTaskId='next';
 expect(answer.authorize(data,send)).toBeUndefined();
});

it('does not reuse a review while another turn of the same native session is pending', () => {
  const callbacks = new WorkCallbacks();
  const owner = { endpoint: 'one', subject: 'a', directory: '' };
  const taskId = 'agent_codex_managed',
    resultId = taskId + ':first';
  const event = { scene: 's', itemId: 'i', taskId, resultId, ruleId: 'rule' };
  const scope = callbacks.resolve(callbacks.register(owner, event), 's', () => true)!;
  const item = {
    id: 'i',
    stage: 'review',
    activeRun: { taskId, submittedAt: 2 },
    executions: [{ taskId, resultId }],
    handoff: { id: 'rule', sceneId: 's', executor: 'being', status: 'started' },
  };
  const data: any = {
    items: [item],
    pending: [{ taskId, submittedAt: 2 }],
    results: [{ id: resultId, taskId, workItemId: 'i', status: 'done' }],
  };
  const accept = () =>
    scope.authorize(data, reviewedWorkCommand('accept', { item_id: 'i', resultId }));
  expect(accept()).toBeUndefined();
  data.pending = [];
  item.stage = 'in_progress';
  expect(accept()).toBeUndefined();
  item.stage = 'review';
  expect(accept()).toBe('review');
  const log = (turn_id: string) =>
    scope.authorize(data, reviewedWorkCommand('read-run-log', { task_id: taskId, turn_id }));
  expect(log(resultId)).toBe('read');
  expect(log(taskId + ':other')).toBeUndefined();
  item.executions.push({ taskId, resultId: taskId + ':second' });
  expect(accept()).toBeUndefined();
});

it('continues only the verified internal question without an extra approval',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'work-answer-'));
 try{
 const source={subject:'subject',endpoint:'owner',directory:root};
 const callbacks=new WorkCallbacks();
 const taskId='sub_'+randomUUID();
 const questionId=randomUUID();
 const event={scene:'s',itemId:'i',taskId,questionId};
 const binding=callbacks.resolve(callbacks.register(source,event),'s',o=>o===source)!;
 const resume={sceneId:'s',taskId};
 const data={items:[{id:'i',stage:'blocked',runIds:[taskId],questions:[{id:questionId,status:'answered',resume}]}]};
 const task={id:taskId,sceneId:'s'};
 const ctx={items:{read:async()=>data},host:{readTasks:async()=>({endpoint:source.endpoint,tasks:[task]})}} as unknown as WorkState;
 const confirm=vi.fn(async()=>false);
 const run=()=>new WorkPermissions(root).run(source,'s',reviewedWorkCommand('send',{task_id:taskId,question_id:questionId,scene_id:'s',message:'continue'}),{submission:binding,current:()=>true,confirm},ctx,async(_,review)=>review?.internalOnly?'internal':'ordinary');
 expect(await run()).toBe('internal');
 expect(confirm).not.toHaveBeenCalled();
 task.sceneId='other';
 expect(await run().catch(()=>false)).toBe(false);
 expect(confirm).not.toHaveBeenCalled();
 }finally{await rm(root,{recursive:true,force:true})}
});

it('pins the exact parent group, ordinary task and worker plus reviewer across notification retries',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'work-events-'));
 const locale=getLocale();
 const owner={directory:root,subject:'owner',endpoint:'endpoint',pid:9};
 const requests:{id:string,body:any}[]=[];
 let lost=true;
 const post:typeof fetch=async(_,init)=>{
   requests.push({id:new Headers(init?.headers).get('X-Work-Submission')!,body:JSON.parse(String(init?.body))});
   return lost?new Response(null,{status:503}):Response.json({delivered:true});
 };
 const host=new WorkNetwork(()=>'',()=>owner,post,root);
 const open=()=>new WorkState(host,()=>owner,post,root,owner.subject);
 try{
   initializeLocale('zh');
   await writeFile(path.join(root,'.portal-ready.json'),JSON.stringify({pid:owner.pid,nonce:'ready'}));
   await writeFile(path.join(root,'.portal-work.json'),JSON.stringify({pid:owner.pid,nonce:'ready',port:4321,token:'fixture'}));
   const ctx=open();
   const result=(id:string,item?:string)=>({id:id+':result',taskId:id,sceneId:'s',workItemId:item,title:id,status:'done' as const,at:1,executor:'codex',summary:'text',deferCallback:item==='flow'});
   const run=(id:string)=>({resultId:id+':result',taskId:id,status:'done'});
   await ctx.items.update(owner.endpoint,data=>{
     data.items.push(...[
       {id:'parent',runGroups:[{id:'group',launchId:'launch',runs:[{itemId:'child'}]}]},
       {id:'child',parentId:'parent',launches:[{id:'launch',taskId:'parallel'}],executions:[run('parallel')]},
       {id:'flow',activeRun:{taskId:'reviewer'},executions:[run('worker'),run('reviewer')],workflow:{workerTaskId:'worker',reviewTaskId:'reviewer',sceneId:'s'}}
     ].map(item=>({...item,title:item.id,stage:'review',runIds:[]} as any)));
     data.results.push(result('ordinary'),result('parallel','child'),result('worker','flow'),result('reviewer','flow'));
   });
   await publishResults(ctx,owner);
   expect(requests).toHaveLength(3);
   const snapshot=await ctx.items.read(owner.endpoint);
   const read=(id:string,op:string,args:Record<string,unknown>)=>{
     const req=requests.find(r=>r.body.task_id===id)!;
     expect(req.id).toBeTruthy();
     return host.callbackSubmission(req.id,'s')!.authorize(snapshot,reviewedWorkCommand(op,args));
   };
   expect(read('ordinary','read-run-log',{task_id:'ordinary'})).toBe('read');
   expect(read('ordinary','read-run-log',{task_id:'parallel'})).toBeUndefined();
   expect(read('parallel','read-run-group',{item_id:'parent',request_id:'group'})).toBe('read');
   expect(read('parallel','read-run-group',{item_id:'parent',request_id:'other'})).toBeUndefined();
   expect(read('worker','read-item-deliveries',{item_id:'flow'})).toBe('read');
   expect(read('worker','read-delivery',{result_id:'reviewer:result'})).toBe('read');
   expect(read('worker','accept',{item_id:'flow',resultId:'worker:result'})).toBeUndefined();
   const flow=snapshot.items.find(row=>row.id==='flow')!;
   flow.stage='done';
   flow.acceptedResultId='worker:result';
   expect(read('worker','read-item-deliveries',{item_id:'flow'})).toBe('read');
   expect(read('worker','read-delivery',{result_id:'reviewer:result'})).toBe('read');
   expect(read('worker','accept',{item_id:'flow',resultId:'worker:result'})).toBeUndefined();
   flow.acceptedResultId='other';
   expect(read('worker','read-item-deliveries',{item_id:'flow'})).toBeUndefined();
   flow.acceptedResultId='worker:result';
   flow.workflow!.reviewTaskId='other';
   expect(read('worker','read-item-deliveries',{item_id:'flow'})).toBeUndefined();
   const first=requests.splice(0);
   initializeLocale('en');
   lost=false;
   const restarted=open();
   await restarted.items.update(owner.endpoint,data=>{
     data.items.find(row=>row.id==='flow')!.title='Edited title';
     for(const row of data.results)if(row.delivery)row.delivery.retryAt=0;
     data.items.find(row=>row.id==='flow')!.workflow!.callback!.retryAt=0;
   });
   await publishResults(restarted,owner);
   expect(requests.map(r=>r.body)).toEqual(expect.arrayContaining(first.map(r=>r.body)));
   expect((await restarted.items.read(owner.endpoint)).callbackMessages).toEqual({});
   await publishResults(restarted,owner);
   expect(requests).toHaveLength(3);
 }finally{initializeLocale(locale);await rm(root,{recursive:true,force:true})}
});

it('waits for the matching receipt before review-start and rechecks the owner on wakeup', async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'work-review-start-'));
  try {
    const owner={directory:root,subject:'subject',endpoint:'owner'};
    const event={scene:'s',itemId:'i',taskId:'worker',resultId:'result',ruleId:'rule'};
    const item={id:'i',stage:'review',executions:[{taskId:'worker',resultId:'result'}],
      handoff:{id:'rule',sceneId:'s',executor:'being',status:'started'}};
    const read=vi.fn(async()=>({items:[item],results:[{id:'result',taskId:'worker',status:'done'}]}));
    const ctx={items:{read}} as unknown as WorkState;
    const command=reviewedWorkCommand('review-start',{item_id:'i',resultId:'result',expectedVersion:1});
    const execute=vi.fn(async()=> 'started');
    const callbacks=new WorkCallbacks();
    for(const stale of [true,false]){
      let release!:()=>void;
      const receipt=new Promise<void>(resolve=>{release=resolve;});
      const binding=callbacks.resolve(callbacks.register(owner,{...event,receipt}),'s',o=>o===owner)!;
      let current=true;
      const review={submission:binding,current:()=>current,confirm:vi.fn(async()=>false)};
      const result=new WorkPermissions(root).run(owner,'s',command,review,ctx,execute);
      await Promise.resolve();
      expect(read).not.toHaveBeenCalled();
      current=!stale;
      release();
      if(stale)await expect(result).rejects.toThrow();
      else expect(await result).toBe('started');
      expect(review.confirm).not.toHaveBeenCalled();
    }
    expect(execute).toHaveBeenCalledOnce();
  } finally {await rm(root,{recursive:true,force:true})}
});

it('reviews only ambiguous old import links and never removes independently owned runs',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'work-links-'));
 try{
 const endpoint='https://example.org/link',subject='new';
 const current=()=>({endpoint,directory:root,subject,pid:1});
 const ctx=new WorkState(new WorkNetwork(()=>'',current,fetch,root),current,fetch,root,subject);
 const file=(folder:string,owner?:string)=>path.join(root,folder,workStorageKey(endpoint,owner)+'.json');
 const archive='agent_archive',keep='agent_keep',own='agent_own',active='agent_active';
 const selection={taskIds:[archive,keep,own,active],projectIds:['shared']};
 const data={items:[{id:'old',runIds:[archive,own],runRoots:{[archive]:archive,[own]:own}}],results:[{id:'turn',taskId:archive}],pending:[],since:1};
 await writeWorkJson(file('history-claims'),{subject,complete:true});
 await writeWorkJson(file('items'),data);
 await writeWorkJson(file('items',subject),{...data,nativeSessionIds:[own],pending:[{taskId:active}]});
 await writeWorkJson(file('imports'),selection);
 const before={...selection,projectIds:['shared','mine']};
 await writeWorkJson(file('imports',subject),before);
 const claim=(review:NonNullable<Parameters<typeof claimHistory>[7]>)=>claimHistory(ctx,endpoint,endpoint,async()=>false,()=>{},undefined,undefined,review);
 await claim(async(_,id)=>id===archive?'archive':'cancel');
 expect(await ctx.imports.read(endpoint)).toEqual(before);
 expect((await ctx.items.read(endpoint)).items[0].runIds).toEqual([archive,own]);
 const answers:string[]=[];
 const choose=async(_:string,id:string)=>{answers.push(id);return id===keep?'keep' as const:'archive' as const};
 await claim(choose);
 await claim(choose);
 expect(answers).toEqual([archive,keep,'shared']);
 expect(await ctx.imports.read(endpoint)).toEqual({taskIds:[keep,own,active],projectIds:['mine']});
 const after=await ctx.items.read(endpoint);
 expect(after.items[0]).toMatchObject({runIds:[own],archivedRunIds:[archive],runRoots:{[own]:own}});
 expect(after.items[0].runRoots?.[archive]).toBeUndefined();
 expect(after.results[0].archivedSession).toBe(true);
 expect(after.archivedProjectIds).toEqual(['shared']);
 expect(JSON.parse(await readFile(file('items'),'utf8'))).toEqual(data);
 }finally{await rm(root,{recursive:true,force:true})}
});

it('displays an imported project without its directory until explicitly selected',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'archived-project-'));
 try{
 const endpoint='https://example.org/project',subject='new',id='project';
 const current=()=>({endpoint,directory:root,subject,pid:1});
 const host=new WorkNetwork(()=>'',current,fetch,root);
 const file=(owner:string)=>path.join(root,'imports',workStorageKey(endpoint,owner)+'.json');
 const selection={taskIds:[],projectIds:[id]};
 await writeWorkJson(file('old'),selection);
 host.readTasks=async()=>({endpoint,tasks:[]} as any);
 host.bridge={snapshot:async()=>({tasks:[],projects:[{id,name:'example',directory:root,createdAt:1,executor:'codex'}]})} as any;
 await host.recoverHistory(async()=>true,async()=>undefined,'old');
 const project=async()=>(await host.snapshot()).projects.find(row=>row.id===id);
 expect(await project()).toMatchObject({id,name:'example',directory:''});
 await writeWorkJson(file(subject),selection);
 expect(await project()).toMatchObject({id,directory:root});
 }finally{await rm(root,{recursive:true,force:true})}
});

it('binds engine completion to its current identity, scene, terminal result and exact group',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'work-completion-'));
 try{
 const endpoint='https://example.org/internal',subject='new',taskId='sub_task',scene='s';
 let owner={endpoint,directory:root,subject,pid:1};
 const host=new WorkNetwork(()=>'',()=>owner,fetch,root);
 const file=path.join(root,'items',workStorageKey(endpoint,subject)+'.json');
 const data={items:[{id:'parent',runGroups:[{id:'group',launchId:'launch',runs:[{itemId:'child'}]}]},{id:'child',parentId:'parent',launches:[{id:'launch',taskId}],executions:[{resultId:taskId,taskId}]}],results:[{id:taskId,taskId,workItemId:'child',sceneId:scene,status:'done',executor:'internal',internalCallback:'sent'}],pending:[],since:1};
 await writeWorkJson(file,data);
 const id=randomUUID();
 await expect(host.bindCompletion(id,scene,{taskId,subject:'wrong'})).rejects.toThrow();
 await expect(host.bindCompletion(id,'other',{taskId,subject})).rejects.toThrow();
 await host.bindCompletion(id,scene,{taskId,subject});
 const scope=host.callbackSubmission(id,scene)!;
 const check=(name:string,input:Record<string,string>)=>scope.authorize(data as any,reviewedWorkCommand(name,input));
 expect(check('read-run-log',{task_id:taskId})).toBe('read');
 expect(check('read-run-log',{task_id:'sub_other'})).toBeUndefined();
 expect(check('read-run-group',{item_id:'parent',request_id:'group'})).toBe('read');
 expect(check('read-run-group',{item_id:'parent',request_id:'other'})).toBeUndefined();
 expect(check('accept',{item_id:'child',result_id:taskId})).toBeUndefined();
 data.results[0].internalCallback='suppressed';
 await writeWorkJson(file,data);
 const reloaded=new WorkNetwork(()=>'',()=>owner,fetch,root);
 await expect(reloaded.bindCompletion(randomUUID(),scene,{taskId,subject})).rejects.toThrow();
 owner={...owner,subject:'other'};
 expect(host.callbackSubmission(id,scene)).toBeUndefined();
 }finally{await rm(root,{recursive:true,force:true})}
});

it('compares deletion consent against stored deliveries even when the view decorates them',()=>{
 const item={id:'task',title:'result',parentId:'',runIds:['run'],executions:[{resultId:'report',files:[{name:'output',path:'file',sha256:'original'}]}]};
 const source={items:[item],projects:[],approvalRevision:'initial',connectionRevision:'first'};
 const version=(input:unknown)=>deletionPlan({kind:'item',id:item.id,cascade:false},input as any)!.version;
 const view=structuredClone(source);
 Object.assign(view.items[0],{latestCallback:'sent',reason:'display'});
 Object.assign(view.items[0].executions[0].files[0],{snapshotUrl:'beings://preview'});
 expect(version(view)).toBe(version(source));
 expect(version({...view,approvalRevision:'next'})).not.toBe(version(source));
 expect(version({...view,connectionRevision:'next'})).not.toBe(version(source));
 view.items[0].executions[0].files[0].sha256='changed';
 expect(version(view)).not.toBe(version(source));
});

function reviewedDelete(
  host: WorkNetwork,
  view: Awaited<ReturnType<WorkNetwork['snapshot']>>,
  kind: 'item' | 'project',
  id: string,
) {
  const plan = deletionPlan({ kind, id, cascade: kind === 'project' }, view)!;
  const route = kind === 'item' ? 'work/items/' + id : 'subagent/projects/' + id + '?deleteTasks=true';
  return host.handle(
    new Request('beings://desktop/api/' + route, {
      method: 'DELETE',
      headers: {
        'X-Being-Endpoint': view.endpoint,
        'If-Match': '"' + createHash('sha256').update(plan.version).digest('hex') + '"',
      },
    }),
  );
}

it('matches the stored deletion version for inferred directories and interrupted launches', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-delete-'));
  try {
    const endpoint = 'https://example.org/project',
      subject = 'new';
    const task = {
      id: 'sub_test',
      workdir: root,
      status: 'done' as const,
      brief: 'Tracked',
      sceneId: 'room',
      createdAt: 1,
      endedAt: 2,
    };
    const open = () => {
      const host = new WorkNetwork(
        () => 'beings://desktop/',
        () => ({ endpoint, directory: root, subject, pid: 1 }),
        fetch,
        root,
      );
      host.readTasks = async () => ({ endpoint, tasks: [task] });
      return host;
    };
    const tracked = await open().handle(
      new Request('beings://desktop/api/work/sessions/' + task.id + '/track', {
        method: 'POST',
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: task.id, turnId: '' }),
      }),
    );
    expect(tracked.status).toBe(200);
    const { id } = await tracked.json();
    const file = path.join(root, 'items', workStorageKey(endpoint, subject) + '.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const [item] = data.items;
    expect(item.executionDirectory).toBeUndefined();
    const write = (extra: object) => writeWorkJson(file, { ...data, items: [{ ...item, ...extra }] });
    const view = await open().snapshot();
    expect(view.items?.[0].executionDirectory?.directory).toBe(root);
    await write({ executionDirectory: view.items?.[0].executionDirectory });
    expect((await reviewedDelete(open(), view, 'item', id)).status).toBe(409);
    const launches = [{ id: 'launch', status: 'starting' }];
    await write({ launches });
    const interrupted = await open().snapshot();
    expect(interrupted.items?.[0].launches?.[0].status).toBe('unconfirmed');
    const target = { kind: 'item' as const, id, cascade: false };
    expect(deletionPlan(target, interrupted)?.version).toBe(
      deletionPlan(target, { projects: [], items: [{ ...item, launches }] })?.version,
    );
    expect((await reviewedDelete(open(), interrupted, 'item', id)).status).toBe(409);
    await write({});
    expect((await reviewedDelete(open(), view, 'item', id)).status).toBe(200);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([false, true])(
  'restores only an explicitly reselected archived project (local=%s)',
  async (local) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'work-reselect-'));
    try {
      const endpoint = 'https://example.org/project',
        subject = 'new',
        id = 'project';
      const current = () => ({ endpoint, directory: root, subject, pid: 1 });
      const host = new WorkNetwork(() => 'beings://desktop/', current, fetch, root);
      const old = workStorageKey(endpoint, 'old') + '.json';
      const selection = { taskIds: [], projectIds: [id] };
      await writeWorkJson(path.join(root, 'imports', old), selection);
      if (local)
        await writeWorkJson(path.join(root, old), [
          { id, name: 'Saved', directory: root, createdAt: 1, goalId: 'goal' },
        ]);
      host.readTasks = async () => ({ endpoint, tasks: [] }) as any;
      host.bridge = {
        invalidate: vi.fn(),
        snapshot: async () => ({
          tasks: [],
          projects: [
            {
              id,
              name: 'Discovered',
              directory: root,
              createdAt: 2,
              executor: 'codex',
              nativeId: 'native',
            },
          ],
        }),
      } as any;
      await host.recoverHistory(
        async () => true,
        async () => undefined,
        'old',
      );
      const request = (route: string, method: string, input: object) =>
        host.handle(
          new Request('beings://desktop/api/work/' + route, {
            method,
            headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          }),
        );
      const view = await host.snapshot();
      expect(view.projects).toMatchObject([{ id, directory: '' }]);
      if (!local) expect((await reviewedDelete(host, view, 'project', id)).status).toBe(200);
      const add = { ...selection, projectIds: [codexDirectoryProjectId(root)] };
      const select = async () => expect((await request('imports', 'PATCH', { add })).status).toBe(200);
      await select();
      const selected = await host.snapshot();
      expect(selected.projects).toMatchObject([
        { id, directory: root, ...(local ? { goalId: 'goal', name: 'Saved' } : {}) },
      ]);
      if (local) {
        expect((await request('imports', 'PATCH', { remove: selection })).status).toBe(200);
        expect((await host.snapshot()).projects).toMatchObject([{ id, directory: '' }]);
        await select();
      }
      const created = await request('items', 'POST', { title: 'After selection', projectId: id });
      expect(created.ok, await created.text()).toBe(true);
      const ctx = new WorkState(host, current, fetch, root, subject);
      const [item] = (await ctx.items.read(endpoint)).items;
      const dispatch = await dispatchSnapshot(ctx, endpoint, item, 'internal');
      expect(dispatch.projects).toMatchObject([{ id, directory: root }]);
      expect((await reviewedDelete(host, await host.snapshot(), 'project', id)).status).toBe(200);
      expect((await host.snapshot()).projects).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it('registers a reselected directory once through built-in dispatch and recovers an older duplicate', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-registered-')));
  try {
    const endpoint = 'https://example.org/project',
      subject = 'current',
      id = 'external';
    const current = () => ({ endpoint, subject, directory: root, pid: 1 });
    const submit = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).workdir).toBe(root);
      return Response.json({ task_id: 'sub_' + randomUUID() });
    });
    const host = new WorkNetwork(() => 'beings://desktop/', current, submit, root);
    host.sceneIds = () => ['room'];
    host.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
    host.bridge = {
      invalidate: vi.fn(),
      snapshot: async () => ({
        tasks: [],
        projects: [{ id, name: 'Imported', directory: root, createdAt: 2, executor: 'codex' }],
      }),
    } as any;
    const ctx = new WorkState(host, current, submit, root, subject);
    const saved = { id, name: 'Local name', goalId: 'goal', directory: '', createdAt: 1 };
    await ctx.projects.importHistory(endpoint, [saved], () => {});
    const rules = { executor: 'internal', instruction: 'Use local rules' };
    await ctx.projects.setRules(endpoint, saved, () => rules);
    await ctx.imports.save(endpoint, { taskIds: [], projectIds: [id] }, false);
    const key = workStorageKey(endpoint, subject) + '.json';
    const local = path.join(root, key);
    const post = (route: string, body: object) =>
      host.handle(
        new Request('beings://desktop/api/work/items' + route, {
          method: 'POST',
          headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    const launch = async () => {
      const created = await post('', { title: 'Build', projectId: id, executor: 'internal' });
      expect(created.status, await created.clone().text()).toBe(201);
      const item = await created.json();
      const result = await post('/' + item.id + '/runs', { scene_id: 'room', request_id: 'build' });
      expect(result.ok, await result.text()).toBe(true);
    };
    await writeWorkJson(path.join(root, '.portal-ready.json'), { pid: 1, nonce: 'fixture' });
    await writeWorkJson(path.join(root, '.portal-work.json'), {
      pid: 1,
      nonce: 'fixture',
      port: 4321,
      token: 'fixture',
      executorPermissions: true,
    });
    await launch();
    const registered = { ...saved, directory: root, rules };
    expect(JSON.parse(await readFile(local, 'utf8'))).toEqual([registered]);
    await launch();
    expect(submit).toHaveBeenCalledTimes(2);
    expect((await host.snapshot()).projects).toEqual([registered]);
    await writeWorkJson(local, [
      { ...saved, rules },
      { id, name: 'Imported', directory: root, createdAt: 2 },
    ]);
    const reopened = await host.snapshot();
    expect(reopened.projects).toEqual([registered]);
    expect((await reviewedDelete(host, reopened, 'project', id)).status).toBe(200);
    expect((await host.snapshot()).projects).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([true, false])('rechecks the resolved directory for dispatch grants after project reselection (local=%s)', async (local) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-grant-')));
  try {
    const endpoint = 'https://example.org/project',
      subject = 'current',
      id = 'external';
    const current = () => ({ endpoint, subject, directory: root });
    const host = new WorkNetwork(() => 'beings://desktop/', current, fetch, root);
    host.readTasks = async () => ({ endpoint, tasks: [] });
    let directory = root;
    host.bridge = {
      snapshot: async () => ({
        tasks: [],
        projects: [{ id, name: 'Imported', directory, createdAt: 2, executor: 'codex', nativeId: 'native' }],
      }),
    } as any;
    const ctx = new WorkState(host, current, fetch, root, subject);
    const item = {
      id: 'work_item',
      projectId: id,
      runIds: [],
      executor: 'codex',
      title: 'Example',
      stage: 'todo',
      parentId: '',
    };
    await writeWorkJson(path.join(root, 'items', workStorageKey(endpoint, subject) + '.json'), {
      items: [item],
      archivedProjectIds: [id],
      pending: [],
      results: [],
      since: 1,
    });
    if (local)
      await ctx.projects.importHistory(
        endpoint,
        [{ id, name: 'Saved', directory: '', createdAt: 1 }],
        () => {},
      );
    const permissions = new WorkPermissions(root);
    const confirm = vi.fn(
      async (_message: string, _detail: string): Promise<boolean | 'always'> => 'always',
    );
    const execute = vi.fn(async () => JSON.stringify({ status: 'done' }));
    const run = () =>
      permissions.run(
        current(),
        'room',
        'run {"item_id":"work_item","executor":"codex"}',
        { submission: {}, current: () => true, confirm },
        ctx,
        execute,
      );
    expect(JSON.parse(await run())).toEqual({ status: 'done' });
    expect(JSON.parse(await run())).toEqual({ status: 'done' });
    expect(confirm).toHaveBeenCalledTimes(1);
    await ctx.imports.save(endpoint, { taskIds: [], projectIds: [id] }, false);
    confirm.mockResolvedValueOnce(false);
    expect(JSON.parse(await run())).toEqual({ cancelled: true });
    expect(confirm.mock.calls.at(-1)?.[1]).toContain(root);
    confirm.mockImplementationOnce(async () => {
      directory = path.join(root, 'items');
      return true;
    });
    await expect(run()).rejects.toThrow();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(JSON.parse(await run())).toEqual({ status: 'done' });
    expect(confirm.mock.calls.at(-1)?.[1]).toContain(directory);
    expect(JSON.parse(await run())).toEqual({ status: 'done' });
    expect(confirm).toHaveBeenCalledTimes(4);
    directory = root;
    confirm.mockResolvedValueOnce(false);
    expect(JSON.parse(await run())).toEqual({ cancelled: true });
    expect(confirm).toHaveBeenCalledTimes(5);
    expect(execute).toHaveBeenCalledTimes(4);
    if (!local) {
      const alias = codexDirectoryProjectId(root);
      await ctx.items.update(endpoint, (data) => {
        data.items[0].projectId = alias;
      });
      confirm.mockResolvedValueOnce(false);
      expect(JSON.parse(await run())).toEqual({ cancelled: true });
      expect(confirm.mock.calls.at(-1)?.[1]).toContain(root);
      const saved = (await ctx.items.read(endpoint)).items[0];
      expect(saved.projectId).toBe(alias);
      const actual = await dispatchSnapshot(ctx, endpoint, saved, 'codex');
      expect(actual.items?.[0].projectId).toBe(id);
      expect(actual.projects.find((row) => row.id === id)?.directory).toBe(root);
      await ctx.items.update(endpoint, (data) => {
        data.items[0].projectId = 'unavailable';
      });
      await expect(run()).rejects.toMatchObject({ status: 409 });
      expect(confirm).toHaveBeenCalledTimes(6);
      expect(execute).toHaveBeenCalledTimes(4);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function dispatchFixture(root: string) {
  const endpoint = 'https://example.org/reviewed', subject = 'current';
  const current = () => ({ directory: root, workspace: root, endpoint, subject, pid: 12 });
  const capability = { pid: current().pid, nonce: 'test', port: 4010, token: 'test', executorPermissions: true };
  for (const file of ['.portal-work.json', '.portal-ready.json'])
    await writeWorkJson(path.join(root, file), capability);
  const submit = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json({ task_id: 'sub_' + randomUUID() }, { status: 201 }),
  );
  const host = new WorkNetwork(() => 'beings://desktop/', current, submit, root);
  host.sceneIds = () => ['source', 'review'];
  host.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  // Seed and inspect the same ledger instance used by reviewWork and the launch routes.
  const ctx = host['state'];
  const command = async (name: string, input: object) =>
    JSON.parse(await host.context(name + ' ' + JSON.stringify(input), undefined, 'source'));
  const confirm = vi.fn(async (_message: string, _detail: string): Promise<boolean | 'always'> => true);
  const reviewed = async (name: string, input: object) =>
    JSON.parse(await host.reviewWork(name + ' ' + JSON.stringify(input), 'review',
      new AbortController().signal, { submission: {}, current: () => true, confirm }));
  return { ctx, host, submit, endpoint, command, reviewed, confirm };
}

it('blocks a reselected unresolved placeholder at approval and actual launch without changing ordinary empty projects', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-placeholder-')));
  try {
    const { ctx, host, submit, endpoint, command, reviewed, confirm } = await dispatchFixture(root);
    const id = 'imported';
    await ctx.projects.importHistory(endpoint, [{ id, name: 'Saved', directory: '', createdAt: 1 }], () => {});
    const create = async () => command('create', { title: 'Task', projectId: id, executor: 'internal' });
    const first = await create(), second = await create();
    const run = (item_id: string) => ({ item_id, executor: 'internal' });
    confirm.mockResolvedValueOnce('always');
    await reviewed('run', run(first.id));
    expect(submit).toHaveBeenCalledOnce();
    expect(JSON.parse(String(submit.mock.calls[0][1]?.body)).workdir).toContain(first.id);
    host.bridge = { snapshot: async () => ({ projects: [], tasks: [] }) } as any;
    await ctx.imports.save(endpoint, { projectIds: [id], taskIds: [] }, false);
    await expect(reviewed('run', run(second.id))).rejects.toMatchObject({ status: 409 });
    expect(confirm).toHaveBeenCalledOnce();
    await expect(command('run', run(second.id))).rejects.toThrow();
    expect(submit).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('isolates unresolved group members and preserves started receipts across retry and resume', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-group-scope-')));
  try {
    const { ctx, host, submit, endpoint, command, reviewed, confirm } = await dispatchFixture(root);
    const parent = await command('create', { title: 'Parent' });
    const child = (title: string) => command('create', { title, parentId: parent.id });
    const a = await child('Available'), b = await child('Unavailable');
    const group = { item_id: parent.id, request_id: 'group' };
    const batch = { ...group, runs: [a, b].map(({ id }) => ({ item_id: id, executor: 'internal' })) };
    const id = 'missing';
    await ctx.items.update(endpoint, (data) => {
      data.items.find((item) => item.id === b.id)!.projectId = id;
    });
    await ctx.imports.save(endpoint, { projectIds: [id], taskIds: [] }, false);
    let available = false;
    host.bridge = {
      invalidate: vi.fn(),
      snapshot: async () => ({ tasks: [], projects: available
        ? [{ id, name: 'Restored', directory: root, createdAt: 2, executor: 'codex' }] : [] }),
    } as any;
    const parallel = () => reviewed('run-parallel', batch);
    const resume = () => reviewed('resume-run-group', group);
    confirm.mockResolvedValueOnce(false);
    expect(await parallel()).toEqual({ cancelled: true });
    expect(submit).not.toHaveBeenCalled();
    expect(await parallel()).toMatchObject({ status: 'submitted' });
    const readGroup = () => command('read-run-group', group);
    await vi.waitFor(async () => {
      expect((await readGroup()).runs).toMatchObject([{ status: 'running' }, { status: 'failed' }]);
    });
    const first = (await readGroup()).runs[0].run_id;
    expect(first).toBeTruthy();
    expect(submit).toHaveBeenCalledOnce();
    await ctx.items.update(endpoint, (data) => {
      data.items.find((item) => item.id === a.id)!.projectId = 'gone-after-launch';
    });
    expect((await resume()).runs[0].run_id).toBe(first);
    expect(submit).toHaveBeenCalledOnce();
    available = true;
    confirm.mockResolvedValueOnce(false);
    expect(await parallel()).toEqual({ cancelled: true });
    expect(confirm.mock.calls.at(-1)?.[1]).toContain(root);
    expect(submit).toHaveBeenCalledOnce();
    expect(await parallel()).toMatchObject({ status: 'submitted' });
    await vi.waitFor(async () => {
      expect((await readGroup()).runs).toMatchObject([{ run_id: first }, { status: 'running' }]);
    });
    expect((await parallel()).runs[0].run_id).toBe(first);
    expect((await resume()).runs[0].run_id).toBe(first);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledTimes(4);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('resumes only reviewed group members when an unresolved project returns during confirmation', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-resume-')));
  try {
    const { ctx, host, submit, endpoint, command, reviewed, confirm } = await dispatchFixture(root);
    const parent = await command('create', { title: 'Parent' });
    const child = (title: string) => command('create', { title, parentId: parent.id });
    const a = await child('Ready'), b = await child('Missing');
    const group = { item_id: parent.id, request_id: 'resume' };
    const id = 'imported';
    await ctx.items.update(endpoint, (data) => {
      data.items.find((item) => item.id === b.id)!.projectId = id;
      data.items.find((item) => item.id === parent.id)!.runGroups = [{
        id: group.request_id, sceneId: 'review', launchId: randomUUID(),
        runs: [a, b].map((child) => ({ itemId: child.id, executor: 'internal' })),
      }];
    });
    await ctx.imports.save(endpoint, { projectIds: [id], taskIds: [] }, false);
    let directory = path.join(root, 'unavailable');
    host.bridge = {
      invalidate: vi.fn(),
      snapshot: async () => ({
        tasks: [], projects: [{ id, name: 'Imported', directory, createdAt: 1, executor: 'codex' }],
      }),
    } as any;
    confirm.mockImplementationOnce(async () => {
      directory = root;
      return true;
    });
    const resume = () => reviewed('resume-run-group', group);
    expect(await resume()).toMatchObject({ status: 'submitted' });
    await vi.waitFor(async () => {
      expect((await command('read-run-group', group)).runs).toMatchObject([
        { status: 'running' }, { status: 'failed' },
      ]);
    });
    expect((await resume()).runs[1].status).toBe('failed');
    expect(submit).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
