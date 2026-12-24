import {randomUUID} from 'node:crypto';
import {it, expect,vi} from 'vitest';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {WorkPermissions} from '../../desktop/main/work/permissions';
import {WorkNetwork} from '../../desktop/main/work/network';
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
 expect(await ctx.imports.read(endpoint)).toMatchObject({taskIds:['task']});
 expect(JSON.parse(await readFile(file,'utf8'))).toEqual(old);
 }finally{await rm(root,{recursive:true,force:true})}
});

it('requires the exact live task, scene, owner, result and review rule or unanswered continuation',()=>{
 const callbacks=new WorkCallbacks();
 const owner={endpoint:'one',subject:'a',directory:''};
 const event={scene:'s',itemId:'i',taskId:'t'};
 const id=callbacks.register(owner,{...event,resultId:'r',ruleId:'rule'});
 expect(callbacks.resolve(id,'other',()=>true)).toBeUndefined();
 expect(callbacks.resolve(id,'s',()=>false)).toBeUndefined();
 const scope=callbacks.resolve(id,'s',o=>o===owner)!;
 const item:any={id:'i',stage:'review',executions:[{resultId:'r'}],handoff:{id:'rule',sceneId:'s',executor:'being',status:'armed'}};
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
