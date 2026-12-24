import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {waitForChatReady} from '../support/desktop.mjs';

export async function verifyHistory({page,chat,call,callbacks,directory,sendCount,change,restart}){
  const read = r=>{assert(!r.error && !r.result.isError,JSON.stringify(r));return JSON.parse(r.result.content[0].text)};
  const initial=await page.evaluate(()=>window.beings.snapshot());
  const {endpoint,workspace}=initial.settings;
  const scene=initial.chatScene.scene_id;
  const item=await chat.step(page,'Create review task',async meta=>read(await call('', 'portal_work',{operation:'task.create',input:{title:'Check current delivery'}},meta)));
  const before=sendCount();
  const name='Old draft '+randomUUID();
  await page.evaluate(async ({endpoint,scene,name})=>{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('portal-scene-outbox',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('sends',{keyPath:'id'});
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('sends','readwrite');
      tx.objectStore('sends').put({id:crypto.randomUUID(),endpoint,scene:{sceneId:scene},text:name,
        files:[{name:'legacy.png',size:1,type:'image/png',base64:'eA==',blob:new Blob(['x'])}],createdAt:Date.now(),phase:'sending'});
      tx.objectStore('sends').put({id:crypto.randomUUID(),endpoint,scene:{sceneId:scene},text:'Original paused text',editText:'',
        files:[],createdAt:Date.now(),phase:'queued',order:0});
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
    });
    db.close();
  },{endpoint,scene,name});
  const folder=path.join(directory,'profile','work-projects','items');
  const file=key=>path.join(folder,createHash('sha256').update(key).digest('hex')+'.json');
  const active=file(JSON.stringify([initial.deliveryScope.slice('direct:'.length),endpoint]));
  const legacy=file(endpoint);
  const taskId='sub_'+randomUUID().replaceAll('-','');
  const oldId='work_'+randomUUID();
  const managed='agent_codex_'+randomUUID();
  const selected='agent_codex_'+randomUUID();
  const selections=path.join(folder,'..','imports');
  const importsFor=ledger=>path.join(selections,path.basename(ledger));
  page=await restart(async()=>{
    const data=JSON.parse(await readFile(active,'utf8'));
    const work=data.items.find(row=>row.id===item.id);
    await writeFile(legacy,JSON.stringify({items:[{...work,id:oldId,title:'Historical item'}],results:[],pending:[],since:1}));
    await mkdir(selections,{recursive:true});
    await writeFile(importsFor(active),JSON.stringify({projectIds:[],taskIds:[selected]}));
    data.items.push({...work,id:'work_'+randomUUID(),title:'Archived session',runIds:[managed]});
    const run={resultId:taskId,taskId,executor:'internal',status:'done',at:Date.now(),planVersion:1,deliveryVersion:1,files:[]};
    Object.assign(work,{stage:'review',activeRun:{taskId},runIds:[taskId],executions:[run],handoff:{id:randomUUID(),status:'armed',sceneId:scene,executor:'being',instruction:'verify'}});
    data.results.push({...run,id:taskId,workItemId:work.id,sceneId:scene,title:'Check current delivery',summary:'ready for review'});
    await writeFile(active,JSON.stringify(data));
  });
  await page.getByRole('button',{name:'确认归属并导入',exact:true}).click();
  await waitForChatReady(page);
  await page.getByRole('button',{name:'将旧版待发送记录恢复为草稿'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'将旧版待发送记录恢复为草稿'}).click();
  await page.locator('.composer-queue-item').filter({hasText:name}).waitFor();
  const paused=page.locator('.composer-queue-item').filter({hasText:'Original paused text'});
  await paused.locator('[data-queue-edit]').waitFor();
  assert.equal(await paused.locator('.composer-queue-steer').count(),0);
  assert.equal(sendCount(),before);
  for(let n=0;n<100 && !callbacks.length;n++)await delay(100);
  assert.equal(callbacks.length,1);
  const {submission,body}=callbacks[0];
  assert(submission && !JSON.stringify(body).includes(submission));
  const meta={scene_id:scene,portal_submission:submission,portal_step:'review'};
  const get=id=>call('','portal_work',{operation:'task.get',id},meta);
  assert(JSON.stringify(read(await get(item.id))).includes(item.id));
  assert((await get(oldId)).result.isError);
  assert((await call('','portal_work',{operation:'task.list'},meta)).result.isError);
  assert((await call('','portal_file_list',{path:workspace},meta)).result.isError);
  const input={item_id:item.id,resultId:taskId,expectedVersion:1};
  read(await call('','portal_work',{operation:'delivery.review-start',input},meta));
  read(await call('','portal_work',{operation:'delivery.accept',input},meta));
  assert(JSON.stringify(read(await get(item.id))).includes(item.id));
  const data=JSON.parse(await readFile(active,'utf8'));
  assert.equal(data.items.find(row=>row.id===item.id).stage,'done');
  assert.equal(data.items.find(row=>row.id===item.id).activeRun.taskId,taskId);
  assert.equal(data.items.filter(row=>row.id===oldId).length,1);
  assert.equal(JSON.parse(await readFile(legacy,'utf8')).items.length,1);
  console.log('PASS explicit history claim, held attachment draft and task-bound v2 callback review');
  const rotated=await change('another-token');
  assert.notEqual(rotated.deliveryScope,initial.deliveryScope);
  assert.equal(rotated.settings.workspace,workspace);
  const imported=file(JSON.stringify([rotated.deliveryScope.slice('direct:'.length),endpoint]));
  await page.getByText(/上一个直连身份的项目/).waitFor();
  await page.getByRole('button',{name:'确认归属并导入',exact:true}).click();
  for(let n=0;n<100;n++){
    const rows=await readFile(imported,'utf8').then(JSON.parse).catch(()=>null);
    if(rows?.items.some(row=>row.id===item.id))break;
    await delay(100);
  }
  const history=JSON.parse(await readFile(imported,'utf8'));
  assert(history.items.some(row=>row.id===item.id && row.stage==='done' && !row.handoff && !row.activeRun));
  assert(history.items.some(row=>row.archivedRunIds?.includes(managed) && !row.runIds.includes(managed)));
  assert(history.archivedTaskIds.includes(selected));
  assert(JSON.parse(await readFile(importsFor(active),'utf8')).taskIds.includes(selected));
  const live=await readFile(importsFor(imported),'utf8').then(JSON.parse).catch(error=>{
    if(error.code!=='ENOENT')throw error;
    return {taskIds:[]};
  });
  assert(!live.taskIds.includes(selected));
  assert(history.results.find(row=>row.id===taskId).deferCallback);
  assert(JSON.parse(await readFile(active,'utf8')).items.find(row=>row.id===item.id).handoff);
  page=await restart();
  await waitForChatReady(page);
  assert.equal((await page.evaluate(()=>window.beings.snapshot())).settings.workspace,workspace);
  assert.equal(await page.locator('.composer-queue-item').count(),0);
  assert.equal(sendCount(),before);
  assert.equal(callbacks.length,1);
  console.log('PASS explicit shared dedicated workspace, confirmed prior Work import and no replay');
  const separate=await change('third-token',false);
  assert.notEqual(separate.settings.workspace,workspace);
  await page.getByText(/上一个直连身份的项目/).waitFor();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByText(/更早直连身份的项目/).waitFor();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  page=await restart();
  await waitForChatReady(page);
  const loaded=await page.evaluate(()=>window.beings.snapshot());
  assert.equal(loaded.settings.workspace,separate.settings.workspace);
  assert.equal(loaded.deliveryScope,separate.deliveryScope);
  const declined=file(JSON.stringify([loaded.deliveryScope.slice('direct:'.length),endpoint]));
  assert(!(await readFile(declined,'utf8').then(JSON.parse).catch(()=>null))?.items.some(row=>row.id===item.id));
  assert.equal(callbacks.length,1);
  console.log('PASS dedicated directory and identity survive managed TOML reload, declined import stays isolated');
}
