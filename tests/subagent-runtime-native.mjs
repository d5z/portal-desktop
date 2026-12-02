// Real Portal + pinned Pi + bundled interpreters; deterministic local model service.
// Never sends fixtures or credentials to a production model.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {WebSocketServer} from 'ws';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {portalSource} from '../scripts/portal-source.mjs';
import {once} from 'node:events';
import {constants} from 'node:fs';
import {cp,mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {parse,stringify} from 'smol-toml';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
const root=await mkdtemp(path.join(os.tmpdir(),'subagent-native-'));
const modelModule=path.join(root,'model-settings.cjs');
await build({entryPoints:['desktop/main/portal/subagent-setup.ts'],bundle:true,platform:'node',format:'cjs',outfile:modelModule});
const {saveSubagentPreferences,syncSubagentModel}=createRequire(import.meta.url)(modelModule);
const webModule=path.join(root,'home-web.cjs');
await build({
 stdin:{contents:`export { HomeClient } from './desktop/main/home/client';
 export { HomeWebTools } from './desktop/main/home/web-tools';`,resolveDir:process.cwd()},
 define:{PORTAL_DESKTOP_HOME_DEV:'true'},bundle:true,platform:'node',format:'cjs',outfile:webModule,
});
const {HomeClient,HomeWebTools}=createRequire(import.meta.url)(webModule);
const workspace=path.join(root,'中文 workspace');await mkdir(workspace);
const configFile=path.join(root,'portal.toml');
const windows=process.platform==='win32';
const budgetOnly=process.argv.includes('--budget-only');
const binary=path.resolve(process.env.PORTAL_SUBAGENT_BINARY|| (windows ? 'resources/heart-portal.exe' : 'resources/heart-portal'));
const sourceRuntime=process.env.PORTAL_SUBAGENT_RUNTIME||path.join(path.dirname(binary),'portal-runtime');
const runtimeManifest=JSON.parse(await readFile(path.join(sourceRuntime,'runtime.json'),'utf8'));
const sharedRuntime=path.join(root,'portal-runtimes',runtimeManifest.id);
await mkdir(path.dirname(sharedRuntime),{recursive:true});
await cp(sourceRuntime,sharedRuntime,{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE});
let child,relay,seq=0,diagnostics='',generation=0,webToolsAvailable=false,denyWebExchange=false,inheritModel=true,permissionMode;
let exchangeGate, webCatalogReads=0, longReads=0, releaseLive, interruptedModelClosed=false;
let releaseStressStream, approvalDisconnected=false;
const capacityCases=['capacityAlpha','capacityBeta','capacityGamma'];
const stressChunk='流式校验😀'.repeat(20);
const stressDeltas=512;
const complexProject='complex-project';
const complexFiles=Array.from({length:8},(_,index)=>`complex-input-${index+1}.json`);
const livePrompts=[];
const pending=new Map(), requests=[],callbacks=[],approvals=[],webRequests=[],held=[];
const report={kind:'real Portal/Pi with local model fixture',cases:[],requests};
const longUrl='https://doc.rust-lang.org/book/ch17-00-async-await.html';
const longContent='甲'.repeat(20_000)+'乙'.repeat(280_000);
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
const python=`import json,pathlib,sys,sqlite3,zipfile; assert 'portal-runtime' in sys.executable; p=pathlib.Path('python-结果.json'); p.write_text(json.dumps({'sum':12,'text':'你好','python':sys.executable},ensure_ascii=False),encoding='utf-8'); db=sqlite3.connect('task.sqlite'); db.execute('create table t(v integer)'); db.execute('insert into t values(12)'); db.commit(); z=zipfile.ZipFile('task.zip','w'); z.write(p); z.close(); print('PYTHON_TASK_OK')`;
const node=`const fs=require('node:fs');if(!process.execPath.includes('portal-runtime'))throw Error('HOST_NODE');const d=JSON.parse(fs.readFileSync('python-结果.json','utf8'));if(d.sum!==12||d.text!=='你好')throw Error('BAD_DATA');d.node=process.execPath;fs.writeFileSync('node-result.json',JSON.stringify(d));console.log('NODE_TASK_OK')`;
const steps={
 python:[['portal_exec',{command:`python3 -c ${quote(python)}`}]],
 node:[['portal_exec',{command:`node -e ${quote(node)}`}]],
 files:[['portal_file_write',{path:'edit.txt',content:'before 你好'}],['portal_file_edit',{path:'edit.txt',edits:[{old_text:'before',new_text:'after'}]}],['portal_file_read',{path:'edit.txt'}]],
 denied:[['portal_file_write',{path:'denied.txt',content:'must not be written'}]],
 allowed:[['portal_file_write',{path:'allowed.txt',content:'approved'}]],
 budget:[['portal_file_write',{path:'budget.txt',content:'first turn'}],['portal_file_edit',{path:'budget.txt',edits:[{old_text:'first turn',new_text:'second turn'}]}]],
 output:[['portal_exec',{command:`node -e ${quote("process.stdout.write('START'+'x'.repeat(30000)+'END')")}`}]],
 commandFailure:[['portal_exec',{command:'portal-test-missing-executable'}]],
 parallelA:[['portal_file_write',{path:'a.txt',content:'A'}]],
 parallelB:[['portal_file_write',{path:'b.txt',content:'B'}]],
 approvalPeer:[['portal_file_read',{path:'edit.txt'}]],
 approvalHeld:[['portal_file_write',{path:'held-approval.txt',content:'never commit without approval'}]],
 historySeed:[['portal_file_write',{path:'moss.txt',content:'moss-verified-tool-result'}],['portal_file_read',{path:'moss.txt'}]],
 custom:[['portal_exec',{command:`python3 -c ${quote("import pathlib,sys,json; assert 'portal-runtime' in sys.executable; pathlib.Path('custom-result.json').write_text(json.dumps({'ok':True,'text':'自定义子任务'},ensure_ascii=False),encoding='utf-8')")} && node -e ${quote("const fs=require('node:fs'); if(!process.execPath.includes('portal-runtime'))throw Error('HOST_NODE'); const d=JSON.parse(fs.readFileSync('custom-result.json','utf8')); if(!d.ok)throw Error('BAD_DATA'); console.log('CUSTOM_RUNTIME_OK', d.text)")}`}]],
 webSearch:[['web_search',{query:'Rust 官方异步编程文档',limit:2}]],
 webRead:[['web_read',{urls:['https://doc.rust-lang.org/book/']}]],
 webLongRead:[['web_read',{urls:[longUrl]}]],
 webReadResume:[['web_read_page',{}]],
};
const webCatalog=[
 {name:'web_search',description:'Search public web pages',inputSchema:{type:'object',properties:{query:{type:'string'},limit:{type:'integer'}},required:['query']}},
 {name:'web_read',description:'Read public web pages',inputSchema:{type:'object',properties:{urls:{type:'array',items:{type:'string'}}},required:['urls']}},
];
const webResults={web_search:'Asynchronous Programming — https://doc.rust-lang.org/book/ch17-00-async-await.html',web_read:'https://doc.rust-lang.org/book/ — The Rust Programming Language'};
const loginHint='网页搜索和读取需要登录 Being Home。请在右侧「Being 信息」中打开「电脑」，点击「连接 Being Home」，登录后重试。';
const completeResult='CASE_DONE:deliveryRejected\n'+'跨重启可读的完整结果。'.repeat(350);
const webConnection={endpoint:'https://fixture-heart.example/fixture',being:'fixture',token:'loom-fixture'};
const webClient=new HomeClient(root,{},async()=>{},async(url,init)=>{
 assert.equal(url.origin,'https://dev.beings.town');
 const headers=new Headers(init.headers);
 if(url.pathname==='/being-home/v1/subagent/web-tools/exchange'){
  assert.equal(headers.get('Authorization'),'Bearer loom-fixture');
  assert.deepEqual(JSON.parse(init.body),{heart_origin:'https://fixture-heart.example',being_id:'fixture'});
  await exchangeGate;
  return denyWebExchange?Response.json({error:'access_denied'},{status:403}):Response.json({token:'scoped-web-fixture',expires_in:600});
 }
 assert.equal(headers.get('Authorization'),'Bearer scoped-web-fixture');
 if(url.pathname==='/being-home/v1/subagent/web-tools/catalog'){
  webCatalogReads++;
  return Response.json(webCatalog);
 }
 assert.equal(url.pathname,'/being-home/v1/subagent/web-tools/call');
 const {name,request_id,arguments:args}=JSON.parse(init.body);
 assert.match(request_id,/^[0-9a-f-]{36}$/);
 if(name==='web_read'&&args.urls[0]===longUrl){
  longReads++;
  return Response.json({content:[{type:'text',text:JSON.stringify({results:[{url:longUrl,title:'Rust async',text:longContent}]})}]});
 }
 assert.deepEqual(args,Object.fromEntries([steps.webSearch[0],steps.webRead[0]])[name]);
 return Response.json({content:[{type:'text',text:webResults[name]}]});
});
const homeWeb=new HomeWebTools(root,webClient,()=>webToolsAvailable?webConnection:null);
const server=createServer(async(req,res)=>{
 req.setEncoding('utf8');
 if(req.url==='/command'){
  assert.equal(req.headers.authorization,'Bearer test-approval');let t='';for await(const b of req)t+=b;const d=JSON.parse(t);res.setHeader('Content-Type','application/json');
  if(d.verb==='home-web'){
   assert.ok(['subagent-test-scene','isolated-scene'].includes(d.sceneId));
   const args=JSON.parse(d.args);webRequests.push(args);
   try { res.end(JSON.stringify({text:await homeWeb.execute(d.args,AbortSignal.timeout(35000))})); }
   catch(error) { res.end(JSON.stringify({error:error.message})); }
   return;
  }
  approvals.push(d);
  if(d.args.includes('held-approval.txt')){
   res.once('close',()=>{approvalDisconnected=true;});
   held.push(res);return;
  }
  res.end(JSON.stringify({text:d.args.includes('denied.txt')?'deny':'allow-once'}));return;
 }
 if(req.url?.includes('/v1/chat/completions')){
  let raw='';for await(const b of req)raw+=b;const d=JSON.parse(raw);if(d.stream===false){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'OK'},finish_reason:'stop'}]}));return;}const text=JSON.stringify(d.messages);
  const promptIndex=d.messages.findLastIndex(message=>message.role==='user'&&/CASE:[A-Za-z]+/.test(JSON.stringify(message.content)));
  const name=JSON.stringify(d.messages[promptIndex]?.content||'').match(/CASE:([A-Za-z]+)/)?.[1]||'unknown';
  const currentMessages=d.messages.slice(promptIndex+1);
  if(name==='unknown'){res.setHeader('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');return;}
  requests.push({case:name,mode:permissionMode,model:d.model,tools:d.tools?.map(t=>t.function.name),authorized:req.headers.authorization==='Bearer fixture-model-key'});
  if(name==='historyResume'||name==='historyNext'){
   assert.match(text,/prior artifact: Moss Report/);
   assert.ok(d.messages.some(message=>message.role==='tool'&&JSON.stringify(message.content).includes('moss-verified-tool-result')));
   assert.doesNotMatch(text,/<work_history>/);
  }
  if(name==='retryHistory' && requests.filter(row=>row.case===name).length===2){
   assert.ok(currentMessages.some(message=>message.role==='tool'&&message.content.includes('moss-verified-tool-result')));
   res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'fixture credential expired'}}));return;
  }
  if(name==='retryHistory' && requests.filter(row=>row.case===name).length===3){
   assert.ok(d.messages.some(message=>message.role==='tool'&&message.content.includes('moss-verified-tool-result')),'retry must retain the original tool evidence');
  }
  if(name==='historyIsolated') assert.doesNotMatch(text,/prior artifact: Moss Report/);
  if(name==='live') livePrompts.push(text);
  if(name==='transient'&&requests.filter(r=>r.case===name).length===1){
   res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'503 fixture overloaded',type:'server_error'}}));return;
  }
  if(name==='webSearch'||name==='webRead'){
   const system=d.messages.find(m=>m.role==='system').content;
   for(const tool of webCatalog){
    assert.match(system,new RegExp(`prefer ${tool.name}`));
    assert.deepEqual(d.tools.find(t=>t.function.name===tool.name).function.parameters.required,tool.inputSchema.required);
   }
   if(permissionMode==='read-only') assert.ok(d.tools.some(t=>t.function.name==='portal_file_read') &&
    !d.tools.some(t=>['portal_exec','portal_file_write'].includes(t.function.name)));
   const result=currentMessages.find(m=>m.role==='tool');
   if(result) assert.equal(result.content,webResults[steps[name][0][0]]);
  }
  if(name==='webUnavailable'||name==='webDenied'||name==='webSlow') assert.ok(!d.tools.some(t=>webCatalog.some(tool=>tool.name===t.function.name)));
  if(['webUnavailable','webDenied','webSlow'].includes(name)){
   const system=d.messages.find(m=>m.role==='system').content;
   assert.equal(system.includes(loginHint),name==='webDenied');
  }
  if(name==='output'){
   const result=currentMessages.find(m=>m.role==='tool');
   if(result){
    const text=JSON.stringify(result.content);
    assert(text.includes('START')&&text.includes('END')&&text.includes('output truncated'));
    assert(text.length<16100);
   }
  }
  if(name==='commandFailure'){
   const result=currentMessages.find(m=>m.role==='tool');
   if(result){
    assert.match(JSON.stringify(result.content),/command_not_found/);
    assert.match(JSON.stringify(result.content),/Python\/Node/);
   }
  }
  if(name==='auth'){res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'401 fixture authorization failure',type:'authentication_error'}}));return;}
  if(['cancel','timeout','orchestrationInterrupted','discoveryCancel',...capacityCases].includes(name)){
   if(name==='cancel'){
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content:'Partial progress before cancellation'}}]})+'\n\n');
   }
   if(name==='orchestrationInterrupted') res.once('close',()=>{interruptedModelClosed=true;});
   held.push(res);return;
  }
  const results=currentMessages.filter(m=>m.role==='tool');const index=results.length;
  let step=steps[name]?.[index];
  if(name==='retryHistory'&&requests.filter(row=>row.case===name).length===1)step=['portal_file_read',{path:'moss.txt'}];
  let batch;
  if(name==='complexPipeline'){
   if(index===0)step=['portal_file_read',{path:`${complexProject}/complex-summary.json`}];
   else if(index===1){
    assert.match(results[0].content,/not found|no such file|does not exist/i);
    batch=complexFiles.map(file=>['portal_file_read',{path:`${complexProject}/${file}`}]);
   }else if(index===9){
    for(let i=1;i<=8;i++)assert.match(results[i].content,new RegExp(`"units":${i}\\b`));
    step=['portal_exec',{command:'python -m venv --without-pip .venv',workdir:complexProject}];
   }else if(index===10){
    const aggregate="import glob,json,pathlib,sys; assert sys.prefix!=sys.base_prefix; products=[json.loads(pathlib.Path(p).read_text()) for p in sorted(glob.glob('complex-input-*.json'))]; pathlib.Path('complex-summary.json').write_text(json.dumps({'items':len(products),'total':sum(p['units'] for p in products)})); print('AGGREGATE_READY')";
    step=['portal_exec',{command:`python -c ${quote(aggregate)}`,workdir:complexProject,background:true}];
   }else {
    const processId=JSON.parse(results[10].content).session_id;
    assert.equal(typeof processId,'string');
    const previousText=results.at(-1).content;
    const previous=previousText.includes('COMPLEX_OK')?null:JSON.parse(previousText);
    if(previous?.status?.kind==='exited'){
     assert.equal(previous.status.code,0);
     const verify="const fs=require('node:fs');const summary=JSON.parse(fs.readFileSync('complex-summary.json','utf8'));if(summary.items!==8||summary.total!==36)throw Error('Invalid summary');fs.writeFileSync('complex-report.json',JSON.stringify({...summary,verified:true}));console.log('COMPLEX_OK')";
     step=['portal_exec',{command:`node -e ${quote(verify)}`,workdir:complexProject}];
    }else if(previous===null){
     step=['portal_file_read',{path:`${complexProject}/complex-report.json`}];
    }else if(previous.verified===true){
     assert.deepEqual(previous,{items:8,total:36,verified:true});
    }else{
     assert.ok(index<17,'background process must exit within the pipeline budget');
     step=['portal_process',{action:'poll',session_id:processId,offset:previous.next_offset??0,timeout_ms:1000}];
    }
   }
  }
  if(name==='webLongRead'&&index===1){
   const page=JSON.parse(results[0].content);
   assert.equal(page.url,longUrl);assert.equal(page.title,'Rust async');assert.ok(page.text==='甲'.repeat(20_000),'first page must preserve the full Chinese text');
   assert.match(page.next_cursor,/^[0-9a-f-]{36}\.1$/);
   step=['web_read_page',{cursor:page.next_cursor}];
  }
  if(name==='webLongRead'&&index===2)assert.ok(JSON.parse(results[1].content).text==='乙'.repeat(20_000),'second page must preserve the full Chinese text');
  if(name==='webReadResume'&&index===1)assert.equal(JSON.parse(results[0].content).url,longUrl);
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const chunk=(delta,finish=null)=>res.write('data: '+JSON.stringify({id:'fixture-'+requests.length,object:'chat.completion.chunk',created:1,model:d.model,choices:[{index:0,delta,finish_reason:finish}]})+'\n\n');
  if(name==='live'&&livePrompts.length===1){
   chunk({role:'assistant',content:'Drafting the initial answer'});
   await new Promise(resolve=>{releaseLive=resolve;});
  }
  if(name==='stressStream'){
   for(let i=0;i<stressDeltas;i++){
    if(i===16)await new Promise(resolve=>{releaseStressStream=resolve;});
    if(!chunk({...(i===0?{role:'assistant'}:{}),content:stressChunk}))await once(res,'drain');
   }
   chunk({},'stop');
  }else if(step||batch){chunk({role:'assistant',tool_calls:(batch??[step]).map(([tool,args],position)=>({index:position,id:`call_${name}_${index}_${position}`,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}))});chunk({},'tool_calls');}
  else {chunk({role:'assistant',content:name==='webDenied'?loginHint:name==='deliveryRejected'?completeResult:name==='complexPipeline'?results.at(-1).content:'CASE_DONE:'+name});chunk({},'stop');}
  res.write('data: '+JSON.stringify({id:'fixture-'+requests.length,object:'chat.completion.chunk',created:1,model:d.model,choices:[],usage:name==='budget'?{prompt_tokens:450000,completion_tokens:100,total_tokens:450100,prompt_tokens_details:{cached_tokens:400000}}:{prompt_tokens:20,completion_tokens:10,total_tokens:30}})+'\n\n');
  res.end('data: [DONE]\n\n');return;
 }
 if(new URL(req.url,'http://127.0.0.1').pathname.endsWith('/api/callback')){
  let body='';for await(const chunk of req)body+=chunk;
  const callback=JSON.parse(body);
  callbacks.push(callback);
  if(callback.result?.brief?.startsWith('CASE:holdAcknowledgement')&&callbacks.filter(item=>item.task_id===callback.task_id).length===1){held.push(res);return;}
  if(callback.result?.brief?.startsWith('CASE:lostResponse')&&callbacks.filter(item=>item.task_id===callback.task_id).length===1){res.destroy();return;}
  if(callback.result?.brief?.startsWith('CASE:callbackBusy')&&callbacks.filter(item=>item.task_id===callback.task_id).length===1){res.writeHead(503);res.end('{}');return;}
  if(callback.result?.brief?.startsWith('CASE:deliveryRejected')){res.writeHead(403);res.end('{}');return;}
 }
 res.setHeader('Content-Type','application/json');res.end('{}');
});
const wss=new WebSocketServer({server,path:'/_relay'});
wss.on('connection',socket=>{let ready=false;socket.on('message',b=>{const d=JSON.parse(b);if(!ready){ready=true;relay=socket;generation++;socket.send(JSON.stringify({ok:true,relay_keepalive:'text-v1'}));return;}if(d.type==='keepalive'){socket.send(JSON.stringify({type:'keepalive_ack'}));return;}const q=pending.get(d.id);if(q){clearTimeout(q.timer);pending.delete(d.id);d.error?q.reject(Error(JSON.stringify(d.error))):q.resolve(d.result);}});});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
await writeFile(path.join(root,'client.json'),JSON.stringify({port,token:'test-approval'}));
const until=async(fn,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out: '+diagnostics.slice(-5000));};
const rpc=(method,params,meta)=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timed out '+method));},20000);pending.set(id,{resolve,reject,timer});relay.send(JSON.stringify({jsonrpc:'2.0',id,method,params,meta}));});
const call=async(name,args={},scene='subagent-test-scene')=>{const r=await rpc('tools/call',{name,arguments:args,_meta:{scene_id:scene}});assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);};
async function start(mode='full-access',signal='SIGTERM'){
 if(child){const done=once(child,'exit');child.kill(signal);await done;}
 const previous=generation;
 const cfg=parse(await readFile(configFile,'utf8')); cfg.security.permission_mode=mode; await writeFile(configFile,stringify(cfg));
 permissionMode=mode;inheritModel=cfg.subagent.inherit_model;
 child=spawn(binary,['--config',configFile,'--connect',`http://127.0.0.1:${port}/fixture/?token=local-subagent-test`],{env:{...process.env,...(windows?{}:{PATH:'/usr/bin:/bin'}),RUST_LOG:'info',HEART_PORTAL_CLIENT_MANAGED:'1',HEART_PORTAL_RUNTIME_DIR:sharedRuntime,HEART_PORTAL_SUPERVISED:'1',HEART_PORTAL_CLIENT_FILE:path.join(root,'client.json')},stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{diagnostics=(diagnostics+b).slice(-15000);});
 await until(()=>generation>previous);
}
const webPrompts={webSearch:'帮我找 Rust 官方的异步编程文档',webRead:'读一下 https://doc.rust-lang.org/book/ 并概述它的内容',webUnavailable:'帮我查找 Rust 官方文档',webDenied:'帮我查找 Rust 官方文档'};
const spawnCase=async(name,budget={},overrides={},scene)=>call('portal_subagent_spawn',{brief:`CASE:${name} ${webPrompts[name]??'synthetic native test'}`,session:['webLongRead','webReadResume'].includes(name)?'web-research':name,...(inheritModel?{model:'must-be-ignored'}:{}),budget:{max_turns:10,max_tokens:10000,timeout_secs:60,...budget},...overrides},scene);
const finish=async(task,ms=40000)=>until(async()=>{const s=await call('portal_subagent_status',{task_id:task.task_id});return s.status==='running'?false:s;},ms);
const waitTasks=(task_ids,timeout_ms,scene)=>call('portal_subagent_wait',{task_ids,timeout_ms},scene);
async function run(name,status='done',budget){const task=await spawnCase(name,budget);const result=await finish(task);assert.equal(result.status,status,JSON.stringify(result));const log=await call('portal_subagent_log',{task_id:task.task_id});report.cases.push({name,mode:permissionMode,status:result.status,turns:result.turns,log:JSON.stringify(log).slice(-3000)});console.log('PASS',name,result.status,permissionMode);return result;}
async function readFinal(taskId,limit,callbackStatus){
 const pages=[];
 let offset=0;
 while(true){
  const page=await call('portal_subagent_log',{task_id:taskId,stream:'result',offset,limit});
  assert.equal(page.status.kind,'done');
  if(callbackStatus)assert.equal(page.callback,callbackStatus);
  pages.push(page.output);
  if(page.next_offset===page.total_output_bytes)return pages.join('');
  assert.ok(page.next_offset>offset);
  offset=page.next_offset;
 }
}
async function runBudgetCases() {
 await run('auth','failed');
 const uncapped=await run('budget','done',{max_turns:1,max_tokens:1});
 assert.equal(uncapped.budget.max_turns,0);assert.equal(uncapped.budget.max_tokens,0);
 assert.ok(uncapped.turns>1);assert.ok(uncapped.tokens.total>400000);
 assert.ok(uncapped.tokens.cache_read>=400000);
 assert.equal(await readFile(path.join(workspace,'budget.txt'),'utf8'),'second turn');
 const delivered=await until(()=>callbacks.find(item=>item.task_id===uncapped.task_id));
 await until(async()=>(await call('portal_subagent_status',{task_id:uncapped.task_id})).callback==='sent');
 assert.equal(delivered.result.status,'done');
 assert.deepEqual(delivered.result.tokens,uncapped.tokens);
 assert.equal(delivered.result.budget_limit_reached,null);
 report.budget=uncapped;
 const cancelled=await spawnCase('cancel');
 await until(async()=>(await call('portal_subagent_status',{task_id:cancelled.task_id})).result_head?.includes('Partial progress'));
 const cancelResult=await call('portal_subagent_control',{action:'cancel',task_id:cancelled.task_id});
 assert.match(cancelResult.partial_result,/Partial progress/);
 assert.equal((await finish(cancelled)).status,'cancelled');report.cases.push({name:'cancel',status:'cancelled'});console.log('PASS cancel');
 await run('timeout','timeout',{timeout_secs:30});
 assert.equal(callbacks.some(item=>item.task_id===cancelled.task_id),false);
 if(budgetOnly){
  await start();
  const restored=await call('portal_subagent_status',{task_id:uncapped.task_id});
  assert.equal(restored.status,'done');assert.equal(restored.turns,uncapped.turns);
  assert.equal(restored.tokens.total,uncapped.tokens.total);
  report.cases.push({name:'restart-ledger',status:'done'});
  console.log('PASS restart-ledger');
 }
}
async function runWebCases() {
 webToolsAvailable=true;
 for(const name of ['webSearch','webRead']){
  const {task_id}=await run(name);
  const [tool,args]=steps[name][0];
  const forwarded=webRequests.filter(r=>r.sessionId===task_id);
  assert.match(forwarded[1]?.scope,/^[0-9a-f-]{36}$/);
  assert.match(forwarded[1]?.researchId,/^[0-9a-f]{64}$/);
  assert.deepEqual(forwarded,[
   {type:'catalog',sessionId:task_id},{type:'call',sessionId:task_id,scope:forwarded[1].scope,researchId:forwarded[1].researchId,name:tool,arguments:args},
  ]);
  const activity=(await readFile(path.join(root,'state',`task-${task_id}.jsonl`),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(activity.some(step=>step.kind==='tool'&&step.name===tool));
  assert.ok(activity.some(step=>step.kind==='tool-result'&&step.output===webResults[tool]&&step.failed===false));
 }
 webToolsAvailable=false;
 homeWeb.close();
}
try{
 // Install Portal's pinned Pi into this fixture; a clean CI host has no user-level Pi.
 const piSource=await readFile(path.join(portalSource,'portal/src/subagent/pi_daemon.rs'),'utf8');
 const piPackage=piSource.match(/PI_NPM_PACKAGE: &str = "([^"]+)"/)[1];
 const piVersion=piSource.match(/PI_PINNED_VERSION: &str = "([^"]+)"/)[1];
 const runtimeNode=path.join(sharedRuntime,runtimeManifest.node.path);
 const npm=path.join(sharedRuntime,'node',windows?'bin':'lib','node_modules/npm/bin/npm-cli.js');
 const piRoot=path.join(root,'pi');
 await promisify(execFile)(runtimeNode,[npm,'install','--prefix',piRoot,'--no-audit','--no-fund',`${piPackage}@${piVersion}`],{timeout:120000,env:{...process.env,PATH:path.dirname(runtimeNode)+path.delimiter+(windows?process.env.PATH:'/usr/bin:/bin')}});
 await writeFile(configFile,stringify({name:'subagent-native',workspace,bind:'127.0.0.1:0',kits_enabled:false,tools:{exec:true,file:true},security:{permission_mode:'full-access'},subagent:{enabled:true,inherit_model:true,auto_install:false,command:[runtimeNode,path.join(piRoot,'node_modules',piPackage,'dist/cli.js')],state_dir:path.join(root,'state'),model:{provider:'portal-custom',model:'inherited-one',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'}}}));
 await start();
 const tools=await rpc('tools/list',{});assert(tools.tools.some(t=>t.name==='portal_subagent_spawn'));
 assert(tools.tools.some(t=>t.name==='portal_subagent_wait'));
 const status=await call('portal_subagent_status');assert(status.command_resolved);assert(!JSON.stringify(status).includes('fixture-model-key'));
 if (budgetOnly) {
 await runBudgetCases();
 } else {
 await run('python');await run('node');await run('files');await run('output');await run('commandFailure');
 assert.equal(await readFile(path.join(workspace,'edit.txt'),'utf8'),'after 你好');
 const result=JSON.parse(await readFile(path.join(workspace,'node-result.json'),'utf8'));assert(result.python.includes('portal-runtime'));assert(result.node.includes('portal-runtime'));
 const config=parse(await readFile(configFile,'utf8'));config.subagent.model.model='inherited-two';await writeFile(configFile,stringify(config));
 await run('switched');assert.equal(requests.at(-1).model,'inherited-two');assert.equal(generation,1);
 const desktopSettings={endpoint:'https://fixture.invalid/being',workspace,portalConfigPath:configFile,portalName:'fixture',allowExec:true,kitsEnabled:false};
 await saveSubagentPreferences(root,desktopSettings,{provider:'portal-custom',model:'custom-fixture',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'});
 assert.equal(await syncSubagentModel(root,desktopSettings,{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'}),false);
 await run('custom');assert.equal(requests.at(-1).model,'custom-fixture');assert.equal(JSON.parse(await readFile(path.join(workspace,'custom-result.json'),'utf8')).text,'自定义子任务');
 await saveSubagentPreferences(root,desktopSettings,undefined,{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'},async()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'));
 const gateway=parse(await readFile(configFile,'utf8'));assert.equal(gateway.subagent.model.base_url,'https://101.132.86.87/llm/fixture/v1');
 // Continue protocol tests against the local service; never send fixture credentials to the gateway.
 await saveSubagentPreferences(root,desktopSettings,{provider:'portal-custom',model:'inherited-two',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'});
 const tasks=await Promise.all(['parallelA','parallelB'].map(name=>spawnCase(name,{}, {session:undefined,scene_id:undefined})));
 assert.notEqual(tasks[0].session,tasks[1].session);assert.ok(tasks.every(task=>task.session_file));
 const results=await Promise.all(tasks.map(t=>finish(t)));assert(results.every(r=>r.status==='done'));report.cases.push({name:'parallel-default-sessions',status:'done'});console.log('PASS parallel-default-sessions');
 await assert.rejects(spawnCase('wrongScene',{}, {scene_id:'isolated-scene'}),/使用当前聊天/);
 await assert.rejects(waitTasks([tasks[0].task_id],100,'isolated-scene'),/unknown task in this chat/);
 await assert.rejects(waitTasks([],100),/task_ids must contain/);
 await assert.rejects(waitTasks([tasks[0].task_id,tasks[0].task_id],100),/task_ids must be unique/);
 const finishedBatch=await waitTasks(tasks.map(task=>task.task_id),500);
 assert.equal(finishedBatch.timed_out,false);
 assert.deepEqual(finishedBatch.pending_task_ids,[]);
 assert.deepEqual(finishedBatch.completed.map(task=>task.result_head),['CASE_DONE:parallelA','CASE_DONE:parallelB']);
 const completedIds=tasks.map(task=>task.task_id);
 for(const textIds of [completedIds.join(','),JSON.stringify(completedIds),`[${completedIds.join(',')}]`]){
  const textWait=await waitTasks(textIds,'500');
  assert.deepEqual(textWait.completed.map(task=>task.result_head),finishedBatch.completed.map(task=>task.result_head));
 }
 const atCapacity=[];
 try {
  const first=await spawnCase(capacityCases[0],{}, {session:'busy-fixture'});
  atCapacity.push(first);
  await assert.rejects(spawnCase(capacityCases[0],{}, {session:'busy-fixture'}),/busy with task/);
  const peer=await spawnCase('otherScene',{}, {session:'busy-fixture'},'isolated-scene');
  assert.equal(peer.session,first.session);
  assert.notEqual(peer.session_file,first.session_file);
  const scoped=await call('portal_subagent_status',{},'isolated-scene');
  assert.ok(![...scoped.running,...scoped.completed].some(row=>row.task_id===first.task_id));
  for(const [name,args] of [['portal_subagent_status',{}],['portal_subagent_log',{}],['portal_subagent_control',{action:'cancel'}]]){
   await assert.rejects(call(name,{task_id:first.task_id,...args},'isolated-scene'),/任务所属的聊天/);
  }
  const peerWait=await waitTasks([peer.task_id],15000,'isolated-scene');
  assert.equal(peerWait.completed[0].result_head,'CASE_DONE:otherScene');
  atCapacity.push(...await Promise.all(capacityCases.slice(1).map(name=>spawnCase(name))));
  await until(()=>capacityCases.every(name=>requests.some(request=>request.case===name)));
  await assert.rejects(spawnCase('capacityOverflow'),/3\/3 sub-agent tasks already running/);
  const ids=atCapacity.map(task=>task.task_id);
  assert.deepEqual(await waitTasks(ids,100),{completed:[],pending_task_ids:ids,timed_out:true});
  const waits=[waitTasks(ids,8000),waitTasks([first.task_id],8000)];
  await call('portal_subagent_control',{action:'cancel',task_id:first.task_id});
  const [batch,single]=await Promise.all(waits);
  assert.equal(batch.timed_out,false);
  assert.equal(single.timed_out,false);
  assert.deepEqual(batch.pending_task_ids,ids.slice(1));
  assert.deepEqual(single.pending_task_ids,[]);
  assert.deepEqual(batch.completed,single.completed);
  assert.equal(batch.completed[0].task_id,first.task_id);
  assert.equal(batch.completed[0].status,'cancelled');
  assert.equal(batch.completed[0].callback,'suppressed');
  await run('capacityReplacement');
  assert.ok(!requests.some(request=>request.case==='capacityOverflow'));
 } finally {
  await Promise.all(atCapacity.map(async task=>{
   if((await call('portal_subagent_status',{task_id:task.task_id})).status==='running'){
    await call('portal_subagent_control',{action:'cancel',task_id:task.task_id});
    await finish(task);
   }
  }));
 }
 report.cases.push({name:'capacity-and-slot-release',status:'done'});console.log('PASS capacity-and-slot-release');
 report.cases.push({name:'wait-completed-batch-timeout-scene-cancel',status:'done'});console.log('PASS wait-completed-batch-timeout-scene-cancel');
 await mkdir(path.join(workspace,complexProject));
 await Promise.all(complexFiles.map((file,index)=>writeFile(path.join(workspace,complexProject,file),JSON.stringify({units:index+1}))));
 const streaming=await spawnCase('stressStream');
 try {
  await until(()=>releaseStressStream);
  await until(async()=>(await call('portal_subagent_status',{task_id:streaming.task_id})).result_head?.includes('流式校验😀'));
  const pipeline=await spawnCase('complexPipeline');
  await until(()=>requests.some(request=>request.case==='complexPipeline'));
  releaseStressStream();
  const complex=await finish(pipeline);
  assert.equal(complex.status,'done');
  assert.ok(complex.turns>=5);
  assert.deepEqual(JSON.parse(await readFile(path.join(workspace,complexProject,'complex-report.json'),'utf8')),{items:8,total:36,verified:true});
  for(const [index,file] of complexFiles.entries()){
   assert.equal(await readFile(path.join(workspace,complexProject,file),'utf8'),JSON.stringify({units:index+1}));
  }
  const delivered=await until(()=>callbacks.find(item=>item.task_id===pipeline.task_id));
  assert.equal(delivered.result.scene_id,'subagent-test-scene');
  assert.equal(delivered.result.status,'done');
  assert.deepEqual(JSON.parse(delivered.result.result),{items:8,total:36,verified:true});
  report.cases.push({name:'complex-multitool-pipeline',status:'done',turns:complex.turns,inputFiles:8});console.log('PASS complex-multitool-pipeline');
 } finally { releaseStressStream?.(); }
 assert.equal((await finish(streaming)).status,'done');
 assert.equal(await readFinal(streaming.task_id,8192),stressChunk.repeat(stressDeltas));
 report.cases.push({name:'streaming-under-parallel-load',status:'done',deltas:stressDeltas});console.log('PASS streaming-under-parallel-load');
 const live=await spawnCase('live');
 try {
  await until(async()=>(await call('portal_subagent_status',{task_id:live.task_id})).result_head?.includes('Drafting the initial answer'));
  for(const [action,message] of [['steer','New priority: check the dates'],['follow_up','Afterward, add a closing note']]){
   const response=await call('portal_subagent_control',{action,task_id:live.task_id,message});
   assert.deepEqual(response,{ok:true,queued:action});
  }
 } finally { releaseLive?.(); }
 assert.equal((await finish(live)).status,'done');
 assert.equal(livePrompts.length,3);
 assert.match(livePrompts[1],/New priority: check the dates/);
 assert.doesNotMatch(livePrompts[1],/Afterward, add a closing note/);
 assert.match(livePrompts[2],/Afterward, add a closing note/);
 report.cases.push({name:'live-control',status:'done'});console.log('PASS live-control');
 const base=await spawnCase('waitContinueBase');
 assert.equal((await waitTasks([base.task_id],15000)).completed[0].status,'done');
 const continuation=await call('portal_subagent_control',{action:'continue',task_id:base.task_id,message:'CASE:waitContinued Deliver the follow-up'});
 assert.equal(continuation.resumed,true);
 assert.equal(continuation.session,base.session);
 assert.equal((await waitTasks([continuation.task_id],15000)).completed[0].result_head,'CASE_DONE:waitContinued');
 report.cases.push({name:'wait-then-continue-same-session',status:'done'});console.log('PASS wait-then-continue-same-session');
 await run('transient');
 assert.equal(requests.filter(r=>r.case==='transient').length,2);
 const seed=await spawnCase('historySeed',{}, {session:'history',brief:'CASE:historySeed prior artifact: Moss Report'});
 assert.equal(seed.resumed,false);
 const seeded=await waitTasks([seed.task_id],15000);
 assert.equal(seeded.completed[0].status,'done');
 assert.equal(await readFinal(seed.task_id,1024),'CASE_DONE:historySeed');
 const seedLog=await call('portal_subagent_log',{task_id:seed.task_id});
 assert.match(seedLog.output,/portal_file_read/);
 const expired=await run('retryHistory','failed');
 const retried=await call('portal_subagent_control',{action:'retry',task_id:expired.task_id});
 assert.equal(retried.resumed,true);
 assert.equal((await waitTasks([retried.task_id],15000)).completed[0].result_head,'CASE_DONE:retryHistory');
 report.cases.push({name:'retry-preserves-tool-history',status:'done'});
 const missingDelivery=await run('deliveryRejected');
 const failedDelivery=await until(async()=>{const task=await call('portal_subagent_status',{task_id:missingDelivery.task_id});return task.callback==='failed'&&task;});
 assert.equal(failedDelivery.status,'done');assert.ok(completeResult.startsWith(failedDelivery.result_head.split('…[truncated]')[0]));
 const deliveryWait=await waitTasks([missingDelivery.task_id],500);
 assert.equal(deliveryWait.timed_out,false);
 assert.equal(deliveryWait.completed[0].callback,'failed');
 assert.equal(await readFinal(missingDelivery.task_id,8192,'failed'),completeResult);
 report.cases.push({name:'reports-heart-delivery-failure',status:'done'});console.log('PASS reports-heart-delivery-failure');
 const spawnArgs={name:'portal_subagent_spawn',arguments:{brief:'CASE:sceneRecovery verify fallback routing'}};
 const missingScene=await rpc('tools/call',spawnArgs);
 assert.equal(missingScene.isError,true);
 assert.match(missingScene.content[0].text,/scene_id/);
 const recoveredScene=await rpc('tools/call',{...spawnArgs,_meta:{},meta:{client:'fixture'}},{scene_id:'subagent-test-scene'});
 assert.notEqual(recoveredScene.isError,true);
 const recoveredTask=JSON.parse(recoveredScene.content[0].text);
 assert.equal((await finish(recoveredTask)).status,'done');
 assert.equal((await until(()=>callbacks.find(c=>c.task_id===recoveredTask.task_id))).scene_id,'subagent-test-scene');
 report.cases.push({name:'missing-scene-and-envelope-routing',status:'done'});
 const busy=await run('callbackBusy');
 await until(async()=>(await call('portal_subagent_status',{task_id:busy.task_id})).callback==='sent');
 const attempts=callbacks.filter(item=>item.task_id===busy.task_id);
 assert.equal(attempts.length,2);
 assert.deepEqual(attempts[0],attempts[1]);
 assert.equal(attempts[0].scene_id,'subagent-test-scene');
 assert.match(attempts[0].summary,/CASE_DONE:callbackBusy/);
 const lost=await run('lostResponse');
 await until(async()=>(await call('portal_subagent_status',{task_id:lost.task_id})).callback==='sent');
 const duplicate=callbacks.filter(item=>item.task_id===lost.task_id);
 assert.equal(duplicate.length,2);
 assert.deepEqual(duplicate[0],duplicate[1]);
 report.cases.push({name:'callback-retry-after-503-and-lost-response',status:'done'});
 const unacknowledged=await run('holdAcknowledgement');
 await until(()=>callbacks.some(callback=>callback.task_id===unacknowledged.task_id));
 const load={brief:'CASE:orchestrationInterrupted Wait for a model response',request_id:'interrupted-fixture-launch'};
 const [launchA,launchB]=await Promise.all([call('portal_subagent_spawn',load),call('portal_subagent_spawn',load)]);
 assert.equal(launchA.task_id,launchB.task_id);
 assert.equal([launchA,launchB].filter(receipt=>receipt.replayed).length,1);
 await assert.rejects(call('portal_subagent_spawn',{...load,brief:'A different brief'}),/request_id 已用于不同/);
 await until(()=>requests.some(request=>request.case==='orchestrationInterrupted'));
 await start('full-access','SIGKILL');
 await until(()=>interruptedModelClosed);
 const interrupted=await until(async()=>{const task=await call('portal_subagent_status',{task_id:launchA.task_id});return task.status==='interrupted'&&task;});
 assert.equal(interrupted.status,'interrupted');
 const interruptedEvents=await call('portal_subagent_log',{task_id:launchA.task_id,stream:'events'});
 const lastEvent=JSON.parse(interruptedEvents.output.trim().split('\n').at(-1));
 assert.equal(lastEvent.kind,'finished');
 assert.equal(lastEvent.status,'interrupted');
 await until(async()=>(await call('portal_subagent_status',{task_id:unacknowledged.task_id})).callback==='sent');
 assert.equal(await readFinal(unacknowledged.task_id,1024,'sent'),'CASE_DONE:holdAcknowledgement');
 const replayed=callbacks.filter(callback=>callback.task_id===unacknowledged.task_id);
 assert.equal(replayed.length,2);
 assert.deepEqual(replayed[0],replayed[1]);
 const recoveredReceipt=await call('portal_subagent_spawn',load);
 assert.equal(recoveredReceipt.task_id,launchA.task_id);
 assert.equal(recoveredReceipt.status,'interrupted');
 assert.equal(recoveredReceipt.replayed,true);
 assert.equal(requests.filter(request=>request.case==='orchestrationInterrupted').length,1);
 report.cases.push({name:'orchestration-launch-recovery',status:'done'});console.log('PASS orchestration-launch-recovery');
 assert.equal(await readFinal(missingDelivery.task_id,1024,'failed'),completeResult);
 const eventPage=await call('portal_subagent_log',{task_id:missingDelivery.task_id,stream:'events'});
 const events=eventPage.output.trim().split('\n').map(JSON.parse);
 assert.equal(eventPage.stream,'events');assert.equal(events[0].kind,'started');assert.equal(events.at(-1).kind,'finished');
 assert.ok(events.some(event=>event.kind==='message'&&event.output===completeResult));
 await assert.rejects(call('portal_subagent_log',{task_id:missingDelivery.task_id,stream:'events'},'isolated-scene'),/任务所属的聊天/);
 report.cases.push({name:'reads-full-result-after-crash',status:'done'});console.log('PASS reads-full-result-after-crash');
 await runBudgetCases();
 await start('supervised');await run('denied');await run('allowed');
 const archived=await call('portal_subagent_log',{task_id:seed.task_id});
 assert.deepEqual(archived.output,seedLog.output);
 const firstPage=await call('portal_subagent_log',{task_id:seed.task_id,limit:31});
 const rest=await call('portal_subagent_log',{task_id:seed.task_id,offset:firstPage.next_offset});
 assert.equal(firstPage.output+rest.output,seedLog.output);
 assert.equal((await call('portal_subagent_status',{task_id:seed.task_id})).result_head,'CASE_DONE:historySeed');
 assert.equal((await call('portal_subagent_status',{task_id:missingDelivery.task_id})).callback,'failed');
 await assert.rejects(call('portal_subagent_control',{action:'continue',task_id:seed.task_id,message:'CASE:historyResume'},'isolated-scene'),/任务所属的聊天/);
 const resumed=await call('portal_subagent_control',{action:'continue',task_id:seed.task_id,message:'CASE:historyResume'});
 assert.equal(resumed.resumed,true);assert.equal(resumed.session_file,seed.session_file);
 assert.equal((await finish(resumed)).status,'done');
 const followup=await call('portal_subagent_control',{action:'continue',task_id:resumed.task_id,message:'CASE:historyNext'});
 assert.equal(followup.resumed,true);assert.equal((await finish(followup)).status,'done');
 await assert.rejects(call('portal_subagent_control',{action:'continue',task_id:seed.task_id,message:'CASE:historyResume'}),/已有更新的任务/);
 assert.doesNotMatch((await call('portal_subagent_log',{task_id:followup.task_id})).output,/CASE:historySeed/);
 const isolated=await spawnCase('historyIsolated',{}, {session:'history'},'isolated-scene');
 assert.equal(isolated.resumed,false);assert.notEqual(isolated.session_file,seed.session_file);
 assert.equal((await waitTasks([isolated.task_id],15000,'isolated-scene')).completed[0].status,'done');
 report.cases.push({name:'scene-isolated-history-after-restart',status:'done'});console.log('PASS scene-isolated-history-after-restart');
 await assert.rejects(readFile(path.join(workspace,'denied.txt')), {code:'ENOENT'});assert.equal(await readFile(path.join(workspace,'allowed.txt'),'utf8'),'approved');assert.equal(approvals.length,2);assert(approvals.every(a=>a.sceneId==='subagent-test-scene'));
 report.cases.push({name:'approval-policy',status:'passed'});
 const waitingApproval=await spawnCase('approvalHeld');
 await until(()=>approvals.some(request=>request.args.includes('held-approval.txt')));
 await run('approvalPeer');
 assert.equal(approvalDisconnected,false);
 await call('portal_subagent_control',{action:'cancel',task_id:waitingApproval.task_id});
 assert.equal((await finish(waitingApproval)).status,'cancelled');
 await until(()=>approvalDisconnected);
 await assert.rejects(readFile(path.join(workspace,'held-approval.txt')),{code:'ENOENT'});
 report.cases.push({name:'approval-wait-and-cancel',status:'done'});console.log('PASS approval-wait-and-cancel');
 webToolsAvailable=true;
 let releaseDiscovery;
 exchangeGate=new Promise(resolve=>{releaseDiscovery=resolve;});
 try {
  const awaitingCatalog=await spawnCase('discoveryCancel');
  await until(()=>webRequests.some(request=>request.type==='catalog'&&request.sessionId===awaitingCatalog.task_id));
  await call('portal_subagent_control',{action:'cancel',task_id:awaitingCatalog.task_id});
  assert.equal((await finish(awaitingCatalog)).status,'cancelled');
  assert.ok(!requests.some(request=>request.case==='discoveryCancel'));
 } finally { releaseDiscovery();exchangeGate=undefined;homeWeb.close(); }
 report.cases.push({name:'cancel-during-tool-discovery',status:'done'});console.log('PASS cancel-during-tool-discovery');
 let releaseExchange;
 const discoveryCount=webCatalogReads;
 exchangeGate=new Promise(resolve=>{releaseExchange=resolve;});
 try {
  await run('webSlow');
  assert.equal(webCatalogReads,discoveryCount,'a slow exchange must not delay an ordinary task');
 } finally { releaseExchange();exchangeGate=undefined; }
 await until(()=>webCatalogReads===discoveryCount+1);
 await run('webLongRead');
 await run('webReadResume');
 assert.equal(longReads,1,'paging and resuming must reuse the extracted page');
 assert.equal(webCatalogReads,discoveryCount+1,'later tasks must use the warmed scoped catalog');
 homeWeb.close();
 await runWebCases();
 await run('webUnavailable');
 webToolsAvailable=true;denyWebExchange=true;
 const deniedWeb=await run('webDenied');
 assert.equal(deniedWeb.result_head,loginHint);
 assert.match(diagnostics,new RegExp(`Home web tool discovery failed.*${deniedWeb.task_id}.*web-tools/exchange.*HTTP 403.*access_denied`));
 denyWebExchange=false;
 await start('read-only');await runWebCases();
 const legacyConfig=parse(await readFile(configFile,'utf8'));legacyConfig.subagent.inherit_model=false;await writeFile(configFile,stringify(legacyConfig));
 await start('full-access');await runWebCases();
 }
 assert(requests.every(r=>r.authorized));assert(requests.every(r=>r.model!=='must-be-ignored'));
 assert(requests.every(r=>!r.tools?.includes('bash')),'All tasks must use Portal tools, including full access');
 const ledger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));assert(ledger.tasks.every(t=>t.scene_id===(/CASE:(historyIsolated|otherScene)/.test(t.brief_head)?'isolated-scene':'subagent-test-scene')));report.ledger=ledger.tasks.map(({task_id,status,scene_id,brief_head,turns})=>({task_id,status,scene_id,brief_head,turns}));
 report.status='passed';
} catch(error){report.status='failed';report.error=String(error);report.diagnostics=diagnostics;throw error;}
finally{
 homeWeb.close();
 if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}
 for(const response of held)response.destroy();for(const s of wss.clients)s.terminate();wss.close();server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});
 await mkdir('test-results/subagent',{recursive:true});await writeFile('test-results/subagent/native-results.json',JSON.stringify(report,null,2));
}
