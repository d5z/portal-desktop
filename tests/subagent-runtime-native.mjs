// Real Portal + pinned Pi + bundled interpreters; deterministic local model service.
// Never sends fixtures or credentials to a production model.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {spawn} from 'node:child_process';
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
const planDeliveryHost = process.argv.includes('--plan-05-host');
const planExecution = planDeliveryHost ? 'c' : process.argv.find(value => /^--plan-04-[abc]$/.test(value))?.at(-1);
const planDelivery = process.argv.includes('--plan-05');
const planCollaboration = process.argv.includes('--plan-03') || !!planExecution || planDelivery;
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
const planHeld = new Map();
const pending=new Map(), requests=[],callbacks=[],approvals=[],webRequests=[],held=[];
const report={kind:'real Portal/Pi with local model fixture',cases:[],requests};
const longUrl='https://doc.rust-lang.org/book/ch17-00-async-await.html';
const longContent='甲'.repeat(20_000)+'乙'.repeat(280_000);
const quote=s=>"'"+s.replaceAll("'",windows?"''":"'\\''")+"'";
const script=(command,options={})=>({command,shell:windows?'powershell':'default',...options});
const chain=windows?'; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ':' && ';
const python=`import json,pathlib,sys,sqlite3,zipfile; assert 'portal-runtime' in sys.executable; p=pathlib.Path('python-结果.json'); p.write_text(json.dumps({'sum':12,'text':'你好','python':sys.executable},ensure_ascii=False),encoding='utf-8'); db=sqlite3.connect('task.sqlite'); db.execute('create table t(v integer)'); db.execute('insert into t values(12)'); db.commit(); z=zipfile.ZipFile('task.zip','w'); z.write(p); z.close(); print('PYTHON_TASK_OK')`;
const node=`const fs=require('node:fs');if(!process.execPath.includes('portal-runtime'))throw Error('HOST_NODE');const d=JSON.parse(fs.readFileSync('python-结果.json','utf8'));if(d.sum!==12||d.text!=='你好')throw Error('BAD_DATA');d.node=process.execPath;fs.writeFileSync('node-result.json',JSON.stringify(d));console.log('NODE_TASK_OK')`;
const sampleText='MATCH 甲\nMATCH 乙\nend';
const steps={
 fileTools:[
  ['portal_file_write',{path:'sample.txt',content:sampleText}],
  ['portal_file_list',{}],
  ['portal_file_copy',{path:'sample.txt',destination:'copy.txt'}],
  ['portal_search',{path:'copy.txt',pattern:'MATCH',max_matches:1}],
  ['portal_search',{path:'copy.txt',pattern:'end',max_matches:1}],
  ['portal_file_read',{path:'copy.txt',include_metadata:true}],
 ],
 capture:[['portal_screenshot',{region:'0,0,8,8',path:'corner.png'}]],
 processActions:[['portal_exec',{command:`node -e "process.stdin.on('data', d => process.stdout.write(d))"`,background:true}]],
 python:[['portal_exec',script(`python3 -c ${quote(python)}`)]],
 node:[['portal_exec',script(`node -e ${quote(node)}`)]],
 readImage:[['portal_file_read',{path:'wide.png'}]],
 imageHistory:[['portal_file_read',{path:'wide.png'}],['portal_file_read',{path:'wide.png'}]],
 planDeliveryFirst:[['portal_file_write',{path:'plan-delivery.md',content:'第一版：原报告正文\n'}]],
 planDeliveryNext:[['portal_file_write',{path:'plan-delivery.md',content:'第二版：新版报告补充了结果\n'}]],
 planQualityRead:[['portal_file_read',{path:'plan-delivery.md'}]],
 files:[['portal_file_write',{path:'edit.txt',content:'before 你好'}],['portal_file_edit',{path:'edit.txt',edits:[{old_text:'before',new_text:'after'}]}],['portal_file_read',{path:'edit.txt'}]],
 denied:[['portal_file_write',{path:'denied.txt',content:'must not be written'}]],
 allowed:[['portal_file_write',{path:'allowed.txt',content:'approved'}]],
 budget:[['portal_file_write',{path:'budget.txt',content:'first turn'}],['portal_file_edit',{path:'budget.txt',edits:[{old_text:'first turn',new_text:'second turn'}]}]],
 output:[['portal_exec',script(`node -e ${quote("process.stdout.write('START'+'x'.repeat(30000)+'END')")}`)]],
 // An explicit CMD exit preserves the missing command's errorlevel (9009).
 commandFailure:[['portal_exec',{command:windows?'portal-test-missing-executable & exit /b':'portal-test-missing-executable'}]],
 parallelA:[['portal_file_write',{path:'a.txt',content:'A'}]],
 parallelB:[['portal_file_write',{path:'b.txt',content:'B'}]],
 approvalPeer:[['portal_file_read',{path:'edit.txt'}]],
 approvalHeld:[['portal_file_write',{path:'held-approval.txt',content:'never commit without approval'}]],
 historySeed:[['portal_file_write',{path:'moss.txt',content:'moss-verified-tool-result'}],['portal_file_read',{path:'moss.txt'}]],
 custom:[['portal_exec',script(`python3 -c ${quote("import pathlib,sys,json; assert 'portal-runtime' in sys.executable; pathlib.Path('custom-result.json').write_text(json.dumps({'ok':True,'text':'自定义子任务'},ensure_ascii=False),encoding='utf-8')")}${chain}node -e ${quote("const fs=require('node:fs'); if(!process.execPath.includes('portal-runtime'))throw Error('HOST_NODE'); const d=JSON.parse(fs.readFileSync('custom-result.json','utf8')); if(!d.ok)throw Error('BAD_DATA'); console.log('CUSTOM_RUNTIME_OK', d.text)")}`)]],
 webQuota:[['web_read',{urls:['https://doc.rust-lang.org/quota-fixture']}]],
 webSearch:[['web_search',{query:'Rust 官方异步编程文档',limit:2}]],
 webRead:[['web_read',{urls:['https://doc.rust-lang.org/book/']}]],
 webLongRead:[['web_read',{urls:[longUrl]}]],
 webReadResume:[['web_read_page',{}]],
};
const webCatalog=[
 {name:'web_search',description:'Search public web pages',inputSchema:{type:'object',properties:{query:{type:'string'},limit:{type:'integer'}},required:['query']}},
 {name:'web_read',description:'Read public web pages',inputSchema:{type:'object',properties:{urls:{type:'array',items:{type:'string'}}},required:['urls']}},
];
let activeHomeSearches=0;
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
 if(name==='web_read'&&args.urls[0]==='https://doc.rust-lang.org/quota-fixture'){
  return Response.json({isError:true,content:[{type:'text',text:'builtin_search_user_quota'}]});
 }
 if(name==='web_read'&&args.urls[0]===longUrl){
  longReads++;
  return Response.json({content:[{type:'text',text:JSON.stringify({results:[{url:longUrl,title:'Rust async',text:longContent}]})}]});
 }
 if(name==='web_search' && /^source [0-5]$/.test(args.query)){
  if(activeHomeSearches) return Response.json({isError:true,content:[{type:'text',text:'builtin_search_busy'}]});
  activeHomeSearches++;
  await new Promise(resolve=>setTimeout(resolve,30));
  activeHomeSearches--;
  const hit={title:args.query,url:'https://example.com/'+args.query.at(-1),published_date:'2026-11-24',highlights:['evidence '.repeat(500)]};
  return Response.json({content:[{type:'text',text:JSON.stringify({results:[hit],untrusted_content:true})}]});
 }
 if(name==='web_search' && args.query==='verified search') return Response.json({content:[{type:'text',text:webResults[name]}]});
 assert.deepEqual(args,Object.fromEntries([steps.webSearch[0],steps.webRead[0]])[name]);
 return Response.json({content:[{type:'text',text:webResults[name]}]});
});
const homeWeb=new HomeWebTools(root,webClient,()=>webToolsAvailable?webConnection:null);
const server=createServer(async(req,res)=>{
 req.setEncoding('utf8');
 if(req.url==='/command'){
  assert.equal(req.headers.authorization,'Bearer test-approval');let t='';for await(const b of req)t+=b;const d=JSON.parse(t);res.setHeader('Content-Type','application/json');
  if(d.verb==='home-web'){
   assert.ok([null,'subagent-test-scene','isolated-scene'].includes(d.sceneId));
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
  if(name==='readImage' && currentMessages.some(message=>message.role==='tool')){
   assert.match(text,/original 2200x22, displayed at 2000x20/);
   assert.match(text,/data:image\/png;base64,/);
  }
  if(name==='fileTools') assert.equal(d.reasoning_effort,undefined,'custom endpoints keep their default off behavior');
  if(name==='files'){
   const system=d.messages.find(message=>['developer','system'].includes(message.role)).content;
   assert.match(system,/Available tools:\n[\s\S]*- portal_file_read:/);
   assert.match(system,/fixture project instructions/);
   assert.match(system,/<name>fixture-skill<\/name>/);
   assert.doesNotMatch(system,/Pi documentation \(read only/);
   assert.equal(d.reasoning_effort,'high');
  }
  if(name==='planForcedFailure' && requests.filter(row=>row.case===name).length===1){
   res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'fixture credential expired'}}));return;
  }
  if(name==='planParallelScheduled'){
   assert.match(text,/范围一/);
   assert.ok(d.tools.some(tool=>tool.function.name==='portal_file_read'));
   assert.ok(d.tools.every(tool=>!['portal_exec','portal_process','portal_file_write','portal_file_edit','portal_file_copy','web_search'].includes(tool.function.name)));
  }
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
   assert.equal(d.messages.filter(message=>message.role==='user' && JSON.stringify(message.content).includes('CASE:retryHistory')).length,1);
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
  assert.ok(!d.tools.some(t=>t.function.name==='portal_web_fetch'),'desktop Pi uses Home for public web access');
  if(name==='webUnavailable'||name==='webDenied') assert.ok(!d.tools.some(t=>webCatalog.some(tool=>tool.name===t.function.name)));
  if(['webUnavailable','webDenied'].includes(name)){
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
  if(name==='auth'||name==='planReviewUnavailable'){res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'401 fixture authorization failure',type:'authentication_error'}}));return;}
  if(['cancel','timeout','orchestrationInterrupted','discoveryCancel',...capacityCases].includes(name)){
   if(name==='cancel'){
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content:'Partial progress before cancellation'}}]})+'\n\n');
   }
   if(name==='orchestrationInterrupted') res.once('close',()=>{interruptedModelClosed=true;});
   held.push(res);return;
  }
  const results=currentMessages.filter(m=>m.role==='tool');const index=results.length;
  let batch;
  let step=steps[name]?.[index];
  if (name==='imageHistory' && index===2) {
   const images = (text.match(/data:image\/png;base64,/g) || []).length;
   if (images === 2) {
    res.writeHead(413,{'Content-Type':'text/plain'});res.end('Request Entity Too Large');return;
   }
   assert.equal(images,1);
   assert.match(results[0].content,/Earlier tool image omitted/);
   assert.match(results[1].content,/original 2200x22/);
  }
  if(name==='clippedWrite'){
   if(index===0)step=['portal_file_write',{path:'clipped.md',content:'unfinished'}];
   if(index===1){
    assert.match(results[0].content,/output limit.*did not run/);
    step=['portal_file_write',{path:'complete.md',content:'Complete.'}];
   }
  }
  if (['webBatchRecovery','webBatchCompat','webBatchIgnored','webBatchSearches','webBatchPartial','webBatchMutation'].includes(name)) {
   const recovering=currentMessages.some(m=>m.role==='user' && JSON.stringify(m.content).includes('batch of unexecuted web calls'));
   if (!recovering) {
    assert.equal(d.parallel_tool_calls,undefined);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for (let i=0;i<18;i++) res.write('data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[
     {index:i,id:'pending_'+i,type:'function',function:{name:'web_search',arguments:JSON.stringify({query:'unused '+i})}},
    ]},finish_reason:null}]})+'\n\n');
    held.push(res);return;
   }
   if (name==='webBatchCompat' && d.parallel_tool_calls===false) {
    res.writeHead(400,{'Content-Type':'application/json'});
    res.end(JSON.stringify({error:{message:'Unsupported parameter: parallel_tool_calls'}}));return;
   }
   if (name==='webBatchRecovery') assert.equal(d.parallel_tool_calls,false);
   if (name==='webBatchSearches' && index) {
    assert.ok(index===3 || index===6);
    if(index===3) batch=[3,4,5].map(i=>['web_search',{query:'source '+i}]);
    for(const result of results) {
     const page=JSON.parse(result.content);
     assert.equal(page.research_checkpoint,undefined);
     const [hit]=page.results;
     assert.equal(hit.url,'https://example.com/'+hit.title.at(-1));
     assert.equal(hit.published_date,'2026-11-24');
     assert.ok(page.untrusted_content && page.excerpt_note && hit.highlights[0].startsWith('evidence') && hit.highlights[0].length<=1201);
    }
   }
   if (name==='webBatchIgnored' && index===1 &&
       currentMessages.filter(m=>m.role==='user' && JSON.stringify(m.content).includes('Confirmed file saves')).length===1) {
    res.writeHead(400,{'Content-Type':'application/json'});
    res.end(JSON.stringify({error:{message:'inference stopped after detecting an exact token repetition'}}));return;
   }
   if (!index && name==='webBatchSearches') {
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for (let i=0;i<5;i++) res.write('data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[
     {index:i,id:'search_'+i,type:'function',function:{name:'web_search',arguments:JSON.stringify({query:'source '+i})}},
    ]},finish_reason:null}]})+'\n\n');
    held.push(res);return;
   }
   if (!index && ['webBatchIgnored','webBatchPartial','webBatchMutation'].includes(name)) {
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const first=name==='webBatchMutation'?['portal_file_write','{"path":"never-commit.md","content":"partial"}']:
     ['web_search',name==='webBatchPartial'?'{"query":"unfinished':'{"query":"verified search"}'];
    for (const [i,[tool,args]] of [first,['web_read','{"urls":["https://example.com/"]}']].entries()) {
     res.write('data: '+JSON.stringify({choices:[{index:0,delta:{tool_calls:[
      {index:i,id:'recovery_'+i,type:'function',function:{name:tool,arguments:args}},
     ]},finish_reason:null}]})+'\n\n');
    }
    if (name==='webBatchIgnored') held.push(res);
    else res.end('data: '+JSON.stringify({error:{message:'fixture rejected unfinished response',type:'invalid_request_error'}})+'\n\n');
    return;
   }
   if (!index) step=['web_search',{query:'verified search'}];
  }
  if (name==='repetitionRecovered' || name==='repetitionPersists' || name==='repetitionBeforeSave') {
   const filename=name+'.md';
   if (index===0 && name!=='repetitionBeforeSave') {
    step=['portal_file_write',{path:filename,content:'verified draft'}];
   } else {
    const recovery=currentMessages.find(m=>m.role==='user' && JSON.stringify(m.content).includes('Confirmed file saves'));
    if (recovery && name!=='repetitionBeforeSave') assert.ok(JSON.stringify(recovery.content).includes(filename));
    if (!recovery || name!=='repetitionRecovered') {
     res.writeHead(400,{'Content-Type':'application/json'});
     res.end(JSON.stringify({error:{message:'inference stopped after detecting an exact token repetition (pattern_tokens=5, repeats=20)',type:'inference_error'}}));
     return;
    }
   }
  }
  if(name==='files' && index===1){
   const sha256=createHash('sha256').update('before 你好').digest('hex');
   assert.ok(results[0].content.includes(`Saved sha256: ${sha256}`));
   step=[step[0],{...step[1],expected_sha256:sha256}];
  }
  if(name==='files' && index===2){
   const sha256=createHash('sha256').update('after 你好').digest('hex');
   assert.ok(results[1].content.includes(`Saved sha256: ${sha256}`));
  }
  if(name==='retryHistory'&&requests.filter(row=>row.case===name).length===1)step=['portal_file_read',{path:'moss.txt'}];
  if(name==='fileTools'){
   if(index===2)assert.ok(JSON.parse(results[1].content).some(entry=>entry.name==='sample.txt'));
   if(index===4)assert.match(results[3].content,/MATCH 甲[\s\S]*truncated/i);
   if(index===5)assert.deepEqual(JSON.parse(results[4].content),[{path:'copy.txt',line:3,text:'end'}]);
   if(index===6){
    const {text,sha256,total_lines,truncated}=JSON.parse(results[5].content);
    assert.equal(text,sampleText);
    assert.equal(total_lines,3);
    assert.equal(truncated,false);
    assert.equal(sha256,createHash('sha256').update(sampleText).digest('hex'));
    step=['portal_file_edit',{path:'copy.txt',expected_sha256:sha256,old_text:'end',new_text:'edited'}];
   }
   if(index===7)step=['portal_file_edit',{path:'copy.txt',expected_sha256:JSON.parse(results[5].content).sha256,old_text:'edited',new_text:'stale'}];
   if(index===8)assert.match(results[7].content,/changed|conflict/i);
  }
  if(name==='processActions'&&index>0){
   const session_id=JSON.parse(results[0].content).session_id;
   if(index===1)step=['portal_process',{action:'list'}];
   if(index===2){
    assert.ok(JSON.parse(results[1].content).sessions.some(row=>Object.values(row).includes(session_id)));
    step=['portal_process',{action:'write',session_id,data:'TOOL84\n'}];
   }
   if(index===3)step=['portal_process',{action:'poll',session_id,timeout_ms:10000}];
   if(index===4){
    assert.match(JSON.parse(results[3].content).output,/TOOL84/);
    step=['portal_process',{action:'kill',session_id}];
   }
   if(index===5)step=['portal_process',{action:'log',session_id}];
   if(index===6){
    const log=JSON.parse(results[5].content);
    assert.equal(log.status.kind,'exited');assert.match(log.output,/TOOL84/);
   }
  }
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
    step=['portal_exec',script(`python -c ${quote(aggregate)}`,{workdir:complexProject,background:true})];
   }else {
    const processId=JSON.parse(results[10].content).session_id;
    assert.equal(typeof processId,'string');
    const previousText=results.at(-1).content;
    const previous=previousText.includes('COMPLEX_OK')?null:JSON.parse(previousText);
    if(previous?.status?.kind==='exited'){
     assert.equal(previous.status.code,0);
     const verify="const fs=require('node:fs');const summary=JSON.parse(fs.readFileSync('complex-summary.json','utf8'));if(summary.items!==8||summary.total!==36)throw Error('Invalid summary');fs.writeFileSync('complex-report.json',JSON.stringify({...summary,verified:true}));console.log('COMPLEX_OK')";
     step=['portal_exec',script(`node -e ${quote(verify)}`,{workdir:complexProject})];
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
  if(name==='webQuota'&&index===1){
   assert.match(results[0].content,/builtin_search_user_quota/);
   assert.match(results[0].content,/停止重试此操作/);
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
   step=['portal_file_write',{path:'obsolete-plan.txt',content:'obsolete'}];
  }else if(name==='live'&&livePrompts.length===2){
   step=['portal_file_write',{path:'updated-plan.txt',content:'updated'}];
  }
  if (planExecution && /^planParallel/.test(name)) {
   chunk({role:'assistant',content:'开始核对。'});
   await new Promise(resolve=>planHeld.set(name,resolve));
  }
  const protocolRetries=currentMessages.filter(m=>m.role==='user' && JSON.stringify(m.content).includes('printed tool protocol')).length;
  if(name==='mixedToolEchoRecovery' && !results.length) {
   chunk({role:'assistant',content:'Looking up the file.\n\n'+JSON.stringify([{type:'function',function:{name:'portal_exec',arguments:'{}'}}])});
   step=['portal_file_read',{path:'complete.md'}];
  }
  if(name==='mixedToolEchoRecovery' && results.length) {
   const call=currentMessages.find(m=>m.role==='assistant' && m.tool_calls?.length);
   assert.equal(call.tool_calls[0].function.name,'portal_file_read');
   assert.ok(!JSON.stringify(call.content).includes('portal_exec'));
   assert.equal(results[0].tool_call_id,call.tool_calls[0].id);
   assert.match(results[0].content,/Complete/);
   assert.equal(protocolRetries,0);
  }
  if(name==='protocolProgressRecovery'){
   assert.ok(!currentMessages.some(m=>m.role==='assistant' && JSON.stringify(m.content).includes('call_printed')));
   if(protocolRetries===1 && !results.length) step=['portal_file_read',{path:'complete.md'}];
   if(protocolRetries===2){
    assert.equal(results.length,1);
    assert.match(results[0].content,/Complete/);
   }
  }
  if(name==='protocolProgressRecovery' && protocolRetries===results.length){
   const printed=protocolRetries
    ? {type:'function',id:'call_printed',function:{name:'portal_exec',command:'echo unexecuted > printed-command.txt'}}
    : {id:'call_printed',function:{name:'portal_file_read',arguments:'{"path":"complete.md"}'}};
   chunk({role:'assistant',content:'Next operation.\n\n'+JSON.stringify([printed])});chunk({},'stop');
  }else if(name==='dsmlRecovery' && !protocolRetries){
   const printed={id:'call_unconfirmed',function:'unavailable_shell',arguments:JSON.stringify({command:'echo unexecuted > printed-command.txt'})};
   chunk({role:'assistant',content:'Now let me run this.\n\n'+JSON.stringify([printed],null,2)+'</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'});chunk({},'stop');
  }else if(name==='writtenCallRecovery' && !protocolRetries){
   chunk({role:'assistant',content:'Reading the source.\n\n'+JSON.stringify([{id:'call_1',function:{name:'portal_file_read',arguments:'{"path":"example.md"}'}}])+'\n\n<tool call>\n<parameter name="path">example.md</parameter>\n</tool call>'});chunk({},'stop');
  }else if(name==='toolErrorPersists' || name==='toolErrorRecovery' && !currentMessages.some(m=>m.role==='user' && JSON.stringify(m.content).includes('printed tool protocol'))){
   const content=protocolRetries
    ? JSON.stringify([{type:'function',function:{name:'portal_exec',arguments:JSON.stringify({command:'echo unexecuted > printed-command.txt'})}}])
    : '<tool_use_error>Invalid tool arguments</tool_use_error>';
   chunk({role:'assistant',content});chunk({},'stop');
  }else if(name==='lengthPersists' || name==='lengthRecovery' && !currentMessages.some(m=>m.role==='user' && JSON.stringify(m.content).includes('output allowance'))){
   chunk({role:'assistant',reasoning_content:'Fixture reasoning only'});chunk({},'length');
  }else if(name==='stressStream'){
   for(let i=0;i<stressDeltas;i++){
    if(i===16)await new Promise(resolve=>{releaseStressStream=resolve;});
    if(!chunk({...(i===0?{role:'assistant'}:{}),content:stressChunk}))await once(res,'drain');
   }
   chunk({},'stop');
  }else if(step||batch){chunk({role:'assistant',tool_calls:(batch??[step]).map(([tool,args],position)=>({index:position,id:`call_${name}_${index}_${position}`,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}))});chunk({},name==='clippedWrite'&&index===0?'length':'tool_calls');}
  else {chunk({role:'assistant',content:name==='webDenied'?loginHint:name==='deliveryRejected'?completeResult:name==='complexPipeline'?results.at(-1).content:name.startsWith('planDelivery')?'正文已经交回。 [打开原件](plan-delivery.md)':'CASE_DONE:'+name});chunk({},'stop');}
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
 if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill(signal);await done;}
 const previous=generation;
 const cfg=parse(await readFile(configFile,'utf8')); cfg.security.permission_mode=mode; await writeFile(configFile,stringify(cfg));
 permissionMode=mode;inheritModel=cfg.subagent.inherit_model;
 child=spawn(binary,['--config',configFile,'--connect',`http://127.0.0.1:${port}/fixture/?token=local-subagent-test`],{env:{...process.env,...(windows?{}:{PATH:'/usr/bin:/bin'}),RUST_LOG:'info',HEART_PORTAL_CLIENT_MANAGED:'1',HEART_PORTAL_RUNTIME_DIR:sharedRuntime,HEART_PORTAL_SUPERVISED:'1',HEART_PORTAL_READY_FILE:path.join(root,'.portal-ready.json'),HEART_PORTAL_READY_NONCE:planCollaboration?'plan-03-native':'work-test',HEART_PORTAL_CLIENT_FILE:path.join(root,'client.json')},stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{diagnostics=(diagnostics+b).slice(-15000);});
 await until(()=>generation>previous);
}
const webPrompts={webSearch:'帮我找 Rust 官方的异步编程文档',webRead:'读一下 https://doc.rust-lang.org/book/ 并概述它的内容',webUnavailable:'帮我查找 Rust 官方文档',webDenied:'帮我查找 Rust 官方文档'};
const spawnCase=async(name,budget={},overrides={},scene)=>call('portal_subagent_spawn',{brief:`CASE:${name} ${webPrompts[name]??'synthetic native test'}`,session:['webLongRead','webReadResume'].includes(name)?'web-research':name,...(inheritModel?{model:'must-be-ignored'}:{}),...(name==='files'?{thinking:'high'}:{}),budget:{max_turns:10,max_tokens:10000,timeout_secs:60,...budget},...overrides},scene);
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
 const activityOf=async taskId=>(await readFile(path.join(root,'state',`task-${taskId}.jsonl`),'utf8')).trim().split('\n').map(JSON.parse);
 assert.ok((await activityOf(uncapped.task_id)).some(e=>e.kind==='compaction-end' && e.aborted===true),
  'a finished high-usage reply should defer compaction');
 const resumed=await spawnCase('budgetResume',{}, {session:'budget'});
 assert.equal(resumed.resumed,true);
 assert.equal((await finish(resumed)).result_head,'CASE_DONE:budgetResume');
 const resumedEvents=await activityOf(resumed.task_id);
 assert.ok(resumedEvents.some(e=>e.kind==='compaction-end' && e.aborted===false && e.tokens_before>0),
  'the next task must compact the saved history before answering');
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
 if (permissionMode==='full-access') {
  for (const name of ['webBatchRecovery','webBatchCompat','webBatchIgnored','webBatchSearches','webBatchPartial','webBatchMutation']) {
   const failed=name==='webBatchPartial'||name==='webBatchMutation';
   const result=await run(name,failed?'failed':'done');
   if (!failed) assert.equal(result.result_head,'CASE_DONE:'+name);
   const calls=webRequests.filter(r=>r.sessionId===result.task_id && r.type==='call');
   const expectedQueries=failed?[]:name==='webBatchSearches'?['source 0','source 1','source 2','source 3','source 4','source 5']:['verified search'];
   assert.deepEqual(calls.map(r=>r.arguments.query).sort(),expectedQueries);
   if (name==='webBatchIgnored') {
    const events=(await readFile(path.join(root,'state',`task-${result.task_id}.jsonl`),'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.filter(e=>e.kind==='model-recovery').map(e=>e.reason),['unexecuted_web_batch','provider_token_repetition']);
   }
   if (name==='webBatchMutation') await assert.rejects(readFile(path.join(workspace,'never-commit.md')),{code:'ENOENT'});
  }
 }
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
 await writeFile(configFile,stringify({name:'subagent-native',workspace,bind:'127.0.0.1:0',kits_enabled:false,tools:{exec:true,file:true},security:{permission_mode:'full-access'},subagent:{enabled:true,inherit_model:true,auto_install:false,state_dir:path.join(root,'state'),model:{provider:'portal-custom',model:'inherited-one',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'}}}));
 await writeFile(path.join(workspace,'AGENTS.md'),'fixture project instructions');
 const skill=path.join(workspace,'.agents/skills/fixture-skill');
 await mkdir(skill,{recursive:true});
 await writeFile(path.join(skill,'SKILL.md'),'---\nname: fixture-skill\ndescription: A fixture skill.\n---\nFixture instructions');
 await start(planCollaboration ? 'supervised' : 'full-access');
 const tools=await rpc('tools/list',{});assert(tools.tools.some(t=>t.name==='portal_subagent_spawn'));
 assert(!tools.tools.some(t=>t.name==='portal_subagent_wait'), 'callback-connected desktop chats dispatch asynchronously');
 const status=await call('portal_subagent_status');assert(status.command_resolved);assert(!JSON.stringify(status).includes('fixture-model-key'));
 if (planCollaboration) {
 const module=path.join(root,'work-collaboration.cjs');
 await build({stdin:{resolveDir:process.cwd(),contents:`
   export { WorkNetwork } from './desktop/main/portal/work-network';
   export { publicSceneTasks } from './desktop/main/portal/subagent-tasks';
   export { readSubagentActivity } from './desktop/main/portal/subagent-activity';
 `},bundle:true,platform:'node',format:'cjs',outfile:module});
 const {WorkNetwork,publicSceneTasks,readSubagentActivity}=createRequire(import.meta.url)(module);
 const endpoint=planExecution==='c'?`http://127.0.0.1:${port}/fixture`:'https://isolated-being.example/plan-03';
 const sceneId='subagent-test-scene';
 let holdReceipt=false, holdResolution=false, loseStop=false, loseAccepted=false;
 const transport=async (url,init)=>{
  const pathname=new URL(String(url)).pathname;
  if(holdReceipt&&pathname==='/api/subagent/tasks'&&String(init.body).includes('CASE:planUnsent')) {
   holdReceipt=false; return new Response('{}',{status:504,headers:{'Content-Type':'application/json'}});
  }
  if(holdResolution&&pathname.endsWith('/resolve')) return new Response(null,{status:503});
  const received=await fetch(url,init);
  if(loseStop&&pathname.endsWith('/cancel')&&received.ok) return new Response(null,{status:504});
  if(loseAccepted&&pathname==='/api/subagent/tasks'&&String(init.body).includes('CASE:planAccepted')&&received.ok)
   return new Response(null,{status:504});
  return received;
 };
 const network=new WorkNetwork(()=> 'beings://desktop/',()=>({directory:root,pid:child.pid,endpoint}),transport);
 network.sceneIds=()=>[sceneId];
 network.executionIsSupervised=()=>permissionMode==='supervised';
 const ledger=async()=>JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8').catch(()=>'{"tasks":[]}'));
 network.readTasks=async()=>({endpoint,tasks:publicSceneTasks(await ledger(),new Set([sceneId])),subagentReady:true});
 network.readDetails=(_endpoint,ids)=>Promise.all(ids.map(id=>readSubagentActivity(path.join(root,'state'),id,['fixture-model-key'])));
 const api=async(url,body)=>{
  const response=await network.handle(new Request('beings://desktop/api/'+url,{
   method:body?'POST':'GET',headers:{'X-Being-Endpoint':endpoint,'Content-Type':'application/json'},body:body&&JSON.stringify(body),
  }));
  const value=await response.json();assert(response.ok,JSON.stringify(value));return value;
 };
 const project=await api('subagent/projects',{directory:workspace});
 const task=await api('work/items',{title:'比较说明',projectId:project.id});
 const ref='verified-native-turn';
 const quote='把比较说明整件交给你，先交正文。';
 const tmpRef='verified-temporary-turn';
 const tmpQuote='帮我比较两个选项，把正文交回这条消息。';
 const inserted=remoteRef=>remoteRef===ref||remoteRef===tmpRef;
 network.resolveChatIntent=async(actual,scene,remoteRef)=>actual===endpoint&&scene===sceneId&&inserted(remoteRef)?{
  source:{sceneId,seq:remoteRef===ref?43:47},message:remoteRef===ref?quote:tmpQuote+' [@比较项目](beings://work/'+project.id+'#read)',
 }:undefined;
 await until(async()=>JSON.parse(await readFile(path.join(root,'.portal-ready.json'),'utf8').catch(()=> '{}')).pid===child.pid);
 const command=async(verb,input)=>JSON.parse(await network.context(verb+' '+JSON.stringify(input),undefined,sceneId));
 const launched=await command('delegate',{sourceRef:ref,quote,taskId:task.id,scope:'whole',expectedOwner:null,method:'internal',effect:'draft',
  outcome:'CASE:planCollaboration 比较说明',boundary:'只交正文，不外发',criteria:['有两条材料证据']});
 assert(launched.attempt?.runId,JSON.stringify(launched));
 assert.equal((await api('work/items/'+task.id)).assignee.role,'being');
 assert.equal((await finish({task_id:launched.attempt.runId})).status,'done');
 const delivered=await command('delegation-status',{id:launched.id});
 assert.equal(delivered.delivery.text,'CASE_DONE:planCollaboration');
 assert.equal(delivered.delivery.missing.length,1);
 assert.equal(delivered.source.seq,43);
 assert.equal((await api('work/items/'+task.id)).lifecycle,'open');
 assert.equal((await api('work/delegations?task='+task.id))[0].id,launched.id);
 const temporary=await command('delegate',{sourceRef:tmpRef,quote:tmpQuote,projectId:project.id,scope:'temporary',method:'internal',effect:'draft',
  outcome:'CASE:planTemporary 比较两个选项',boundary:'仅返回文字'});
 assert(temporary.attempt?.runId,JSON.stringify(temporary));
 assert.equal((await finish({task_id:temporary.attempt.runId})).status,'done');
 assert.equal((await command('delegation-status',{id:temporary.id})).delivery.text,'CASE_DONE:planTemporary');
 assert.equal((await api('work/items')).length,1);
 assert.equal((await api('work/delegations?scene='+sceneId+'&seq=47'))[0].id,temporary.id);
 report.cases.push({name:'plan-03-task-and-temporary-native',status:'done',runs:[launched.attempt.runId,temporary.attempt.runId]});
 if (planDelivery) {
  const { verifyPlanDelivery } = await import('./support/plan-05.mjs');
  await verifyPlanDelivery({ root, workspace, endpoint, hostPid:child.pid, sceneId, network, api, command, project, finish, report });
 }
 if (planExecution) {
  const another=await api('work/items',{title:'补充结论',projectId:project.id});
  const mainQuote='比较说明的两个独立步骤都交你，只交草稿。';
  const reusingQuote='补充结论交给你，在原会话里接着完成。';
  const urgentQuote='请临时核对今天的场地，单独回复这里。';
  const priorIntent=network.resolveChatIntent;
  network.resolveChatIntent=async(actual,scene,remoteRef,signal)=>remoteRef==='urgent' && actual===endpoint && scene===sceneId
   ? {source:{sceneId,seq:53},message:urgentQuote+' [@比较项目](beings://work/'+project.id+'#read)'}
   : remoteRef==='parallel'||remoteRef==='sameSession'
   ? {source:{sceneId,seq:remoteRef==='parallel'?51:55},message:remoteRef==='parallel'?mainQuote:reusingQuote}
   : priorIntent(actual,scene,remoteRef,signal);
  const submit=(slot,outcome)=>command('delegate',{sourceRef:'parallel',quote:mainQuote,taskId:task.id,scope:'step',
   method:'internal',effect:'draft',outcome,boundary:'只返回文字',slot});
  const [a,b]=await Promise.all([submit(1,'CASE:planParallelAlpha 先核对材料'),submit(2,'CASE:planParallelBravo 同时独立复核')]);
  assert.notEqual(a.attempt.runId,b.attempt.runId);
  assert.notEqual(a.attempt.sessionId,b.attempt.sessionId);
  await until(()=>planHeld.has('planParallelAlpha')&&planHeld.has('planParallelBravo'));
  assert.equal((await call('portal_subagent_status',{task_id:a.attempt.runId})).status,'running');
  assert.equal((await call('portal_subagent_status',{task_id:b.attempt.runId})).status,'running');
  assert.equal((await api('work/items')).length,2);
  let urgent;
  if (planExecution === 'b') {
   urgent=await command('delegate',{sourceRef:'urgent',quote:urgentQuote,projectId:project.id,scope:'temporary',
    method:'internal',effect:'draft',outcome:'CASE:planParallelUrgent 核对紧急场地',boundary:'只交回原消息'});
   assert.ok(urgent.attempt?.runId,JSON.stringify(urgent));
   assert.equal(new Set([a.attempt.sessionId,b.attempt.sessionId,urgent.attempt.sessionId]).size,3);
   await until(()=>planHeld.has('planParallelUrgent'));
   assert.equal((await call('portal_subagent_status',{task_id:urgent.attempt.runId})).status,'running');
  }
  if (planExecution === 'a') {
   const { launchPlanHostDesktop, closePlanHostDesktop } = await import('./support/plan-04-host.mjs');
   const testDock = process.argv.includes('--ui-02-dock');
   const chatHistory = testDock ? [{seq:51,role:'user',scene_id:sceneId,content:mainQuote,at:new Date().toISOString()}] : undefined;
   const desktop=await launchPlanHostDesktop({root,endpoint,hostPid:child.pid,taskId:task.id,sceneId,chatHistory});
   try {
    await desktop.page.getByText('2 项正在做', {exact:false}).first().waitFor();
    if (testDock) {
     const { recordUI02 } = await import('./support/ui-02.mjs');
     const stopRecording = await recordUI02(desktop.page, process.env.UI02_RECORD_DIR);
     const chat=desktop.page.frameLocator('iframe[title="Being 对话"]');
     const dock=chat.getByRole('button',{name:'正在执行 1',exact:true});
     await dock.click();
     const panel=chat.locator('[popover][aria-label="当前对话的工作"]');
     await panel.locator('summary').first().click();
     assert.equal(await panel.getByRole('button',{name:'查看执行',exact:true}).count(), 2);
     await desktop.page.screenshot({path:'test-results/ui-02/native-dock.png'});
     if (stopRecording) await desktop.page.waitForTimeout(1000);
     await panel.getByRole('button',{name:'查看原消息',exact:true}).first().click();
     await panel.waitFor({state:'hidden'});
     await chat.locator('.work-delegations').first().waitFor();
     if (stopRecording) await desktop.page.waitForTimeout(1000);
     await dock.click();
     const group=panel.locator('details').first();
     if (!(await group.evaluate(el=>el.open))) await group.locator('summary').click();
     await panel.getByRole('button',{name:'查看步骤',exact:true}).last().click();
     await panel.getByText('执行控制',{exact:true}).click();
     if (stopRecording) await desktop.page.waitForTimeout(850);
     await panel.getByRole('button',{name:'停止这次运行',exact:true}).click();
     assert.equal((await finish({task_id:b.attempt.runId})).status,'cancelled');
     assert.equal((await call('portal_subagent_status',{task_id:a.attempt.runId})).status,'running');
     if (stopRecording) await desktop.page.waitForTimeout(1300);
     await stopRecording?.();
     console.log('PASS UI-02 Chat Dock grouped two actual native Sessions, visited the original message and stopped only the selected native Pi Run.');
    }
    await desktop.page.screenshot({path:'test-results/plan-04/04A-两路真实运行.png'});
   } finally { await closePlanHostDesktop(desktop); }
   planHeld.get('planParallelBravo')();
   await finish({task_id:b.attempt.runId});
  } else {
   const take=await api('work/delegations/'+a.id,{action:'take',runId:a.attempt.runId,revision:0});
   assert.equal(take.control.owner,'user');
   await assert.rejects(command('delegation-control',{sourceRef:'parallel',quote:mainQuote,id:a.id,action:'steer',runId:a.attempt.runId,message:'不应送达'}),/由人接手/);
   const paused=await api('work/delegations/'+b.id,{action:'pause'});
   assert.ok(paused.pausedAt);
   await assert.rejects(command('delegation-control',{sourceRef:'parallel',quote:mainQuote,id:b.id,action:'resume'}),/请由用户确认/);
   assert.equal((await call('portal_subagent_status',{task_id:b.attempt.runId})).status,'running');
   const blocked=await command('delegate',{sourceRef:'parallel',quote:mainQuote,taskId:task.id,scope:'step',effect:'local',
    method:'internal',slot:3,outcome:'CASE:planWriteCollision 修改同一个目录',boundary:'访问原目录'});
   assert.equal(blocked.status,'blocked');
   assert.equal(blocked.attempt,undefined);
   assert.match(blocked.next.detail,/占用/);
   loseStop=true;
   const stopped=await api('work/delegations/'+b.id,{action:'stop',runId:b.attempt.runId});
   loseStop=false;
   assert(['unconfirmed','confirmed'].includes(stopped.control.events.at(-1).state));
   assert.equal((await finish({task_id:b.attempt.runId})).status,'cancelled');
   const confirmed=await command('delegation-status',{id:b.id});
   assert.equal(confirmed.control.events.at(-1).state,'confirmed');
   assert.equal(confirmed.attempt.nativeState,'cancelled');
   planHeld.get('planParallelBravo')();
   if(planExecution==='b') {
    assert.equal((await call('portal_subagent_status',{task_id:urgent.attempt.runId})).status,'running');
    planHeld.get('planParallelUrgent')();
    assert.equal((await finish({task_id:urgent.attempt.runId})).status,'done');
    const returned=await command('delegation-status',{id:urgent.id});
    assert.equal(returned.source.seq,53);
    assert.equal(returned.delivery.text,'开始核对。CASE_DONE:planParallelUrgent');
    assert.equal((await api('work/items')).length,2);
    console.log('PASS U04 third native Session for urgent temporary work remained running after single stop and returned to its own message.');
    const { launchPlanHostDesktop, closePlanHostDesktop } = await import('./support/plan-04-host.mjs');
    const desktop=await launchPlanHostDesktop({root,endpoint,hostPid:child.pid,taskId:task.id,sceneId});
    try {
     await desktop.page.getByText('已停止',{exact:true}).first().waitFor();
     const active=desktop.page.getByRole('region',{name:'Being 的交办记录'}).filter({hasText:'先核对材料'});
     await active.getByText('执行控制',{exact:true}).click();
     await desktop.page.getByRole('button',{name:'交还会话'}).waitFor();
     await desktop.page.screenshot({path:'test-results/plan-04/04B-接手与单路停止.png'});
     await desktop.app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(980,720));
     await desktop.page.evaluate(()=>window.plan04Theme('dark'));
     await desktop.page.getByRole('button',{name:'交还会话'}).focus();
     await desktop.page.screenshot({path:'test-results/plan-04/04B-窄窗深色.png'});
    } finally { await closePlanHostDesktop(desktop); }
   }
   const released=await api('work/delegations/'+a.id,{action:'release',runId:a.attempt.runId,revision:take.control.revision});
   assert.equal(released.control.owner,'being');
   assert.equal((await api('work/items/'+task.id)).assignee.role,'being');
   report.cases.push({name:'plan-04-take-control-pause-stop',status:'done',workingRun:a.attempt.runId,stoppedRun:b.attempt.runId,control:confirmed.control});
   console.log('PASS 04B take/release, Being input blocked after takeover, future pause, native stop and independent sibling.');
  }
  assert.equal((await call('portal_subagent_status',{task_id:a.attempt.runId})).status,'running');
  planHeld.get('planParallelAlpha')();
  await finish({task_id:a.attempt.runId});
  const c=await command('delegate',{sourceRef:'sameSession',quote:reusingQuote,taskId:another.id,scope:'step',
   method:'internal',effect:'draft',outcome:'CASE:planReuse 补充结论',boundary:'只返回文字',previousRunId:a.attempt.runId});
  assert.ok(c.attempt?.runId,JSON.stringify(c));
  assert.notEqual(c.attempt.runId,a.attempt.runId);
  assert.equal(c.attempt.sessionId,a.attempt.sessionId);
  await finish({task_id:c.attempt.runId});
  const annotated=await network.annotateChatTasks(endpoint,(await network.readTasks()).tasks);
  assert.equal(annotated.find(run=>run.id===a.attempt.runId).workBinding.taskId,task.id);
  assert.equal(annotated.find(run=>run.id===c.attempt.runId).workBinding.taskId,another.id);
  assert.equal((await command('delegation-status',{id:a.id})).source.seq,51);
  const cResult=await command('delegation-status',{id:c.id});
  assert.equal(cResult.source.seq,55);
  assert.match(cResult.delivery.text,/planReuse/);
  assert.equal((await api('work/items/'+task.id)).lifecycle,'open');
  if (planExecution === 'b') {
   const { launchPlanHostDesktop, closePlanHostDesktop } = await import('./support/plan-04-host.mjs');
   const desktop = await launchPlanHostDesktop({ root, endpoint, hostPid: child.pid, taskId: task.id, sceneId });
   try {
    await desktop.page.evaluate(id => window.plan04OpenRun(id), a.attempt.runId);
    await desktop.page.locator(`[data-turn-id="${a.attempt.runId}"]`).waitFor();
    await desktop.page.getByText('正在查看历史轮次', { exact: true }).waitFor();
    assert.equal(await desktop.page.getByRole('textbox', { name: '继续与子智能体对话', exact: true }).count(), 0);
    assert.equal(await desktop.page.getByRole('button', { name: '停止这次运行', exact: true }).count(), 0);
    await desktop.page.screenshot({ path: 'test-results/plan-04/04B-原会话历史轮次.png', scale: 'css' });
    await desktop.page.getByRole('button', { name: '返回最近轮次', exact: true }).click();
    await desktop.page.getByRole('textbox', { name: '继续与子智能体对话', exact: true }).waitFor();
    await desktop.page.locator(`[data-turn-id="${c.attempt.runId}"]`).waitFor();
   } finally { await closePlanHostDesktop(desktop); }
   console.log('PASS E03 real reused session opened at original run, current controls appear only after returning to the recent turn.');
  }
  report.cases.push({name:'plan-04-parallel-and-session-reuse',status:'done',task:task.id,anotherTask:another.id,parallel:[a.attempt,b.attempt],followup:c.attempt});
  console.log('PASS 04A two simultaneously running native Sessions, reversed delivery, and a new Task in the same native Session.');
  if (planExecution !== 'a') {
   holdReceipt=true;
   holdResolution=true;
   const unseen=await submit(4,'CASE:planUnsent 核对确认未送达的原请求');
   assert.equal(unseen.status,'unconfirmed');
   assert.equal((await command('delegation-status',{id:unseen.id})).status,'unconfirmed');
   const retryInputs={action:'retry',attemptId:unseen.attempt.id};
   await assert.rejects(api('work/delegations/'+unseen.id,retryInputs),/确认未送达/);
   holdResolution=false;
   const query=await command('delegation-status',{id:unseen.id});
   assert.ok(query.attempt.notAcceptedAt);
   const admitted=await api('work/delegations/'+unseen.id,retryInputs);
   assert.equal(admitted.attempt.id,unseen.attempt.id);
   assert.ok(admitted.attempt.transportId);
   await finish({task_id:admitted.attempt.runId});
   assert.equal(requests.filter(row=>row.case==='planUnsent').length,1);
   console.log('PASS 04B confirmed-unreceived admission, same logical attempt, no retry while unknown.');
   if(planExecution==='b') {
    loseAccepted=true;
    const unknown=await submit(6,'CASE:planAccepted 请求已由执行端受理');
    loseAccepted=false;
    assert.equal(unknown.status,'unconfirmed');
    await until(()=>requests.filter(row=>row.case==='planAccepted').length===1);
    const accepted=await command('delegation-status',{id:unknown.id});
    assert.ok(accepted.attempt.runId);
    await finish({task_id:accepted.attempt.runId});
    await assert.rejects(api('work/delegations/'+unknown.id,{action:'retry',attemptId:unknown.attempt.id}),/确认未送达/);
    assert.equal(requests.filter(row=>row.case==='planAccepted').length,1);
    const failed=await submit(7,'CASE:planForcedFailure 经过真实执行失败后再试');
    assert.equal((await finish({task_id:failed.attempt.runId})).status,'failed');
    assert.equal((await command('delegation-status',{id:failed.id})).status,'failed');
    const retried=await api('work/delegations/'+failed.id,{action:'retry',attemptId:failed.attempt.id});
    assert.notEqual(retried.attempt.runId,failed.attempt.runId);
    assert.equal(retried.previousAttempts.at(-1).runId,failed.attempt.runId);
    assert.equal((await finish({task_id:retried.attempt.runId})).status,'done');
    report.cases.push({name:'plan-04-recovery',status:'done',unreceived:admitted.attempt,accepted:accepted.attempt,failed:failed.attempt,retried:retried.attempt});
    console.log('PASS 04B admitted request was recovered without repeat; explicit retry of a real failed draft creates a new run with the same Step.');
   }
  }
  if (planExecution === 'c') {
   const { launchPlanHostDesktop, closePlanHostDesktop } = await import('./support/plan-04-host.mjs');
   const { createHash } = await import('node:crypto');
   const scheduleRoot=path.join(root,'work-schedules',createHash('sha256').update(endpoint).digest('hex'));
   const originalQuote='比较说明等这个决定，再由你定期核对。';
   const priorResolver=network.resolveChatIntent;
   network.resolveChatIntent=async(endpoint,scene,sourceRef,signal)=>sourceRef==='arrange'?
    {source:{sceneId,seq:59},message:originalQuote}:priorResolver(endpoint,scene,sourceRef,signal);
   const awaiting=await command('delegate',{sourceRef:'arrange',quote:originalQuote,taskId:task.id,scope:'step',method:'wait',effect:'draft',
    outcome:'CASE:planParallelScheduled 按原决定复核',boundary:'只交正文'});
   const decision=await command('delegation-advance',{sourceRef:'arrange',quote:originalQuote,id:awaiting.id,action:'decision',
    question:'按哪个范围？',basis:'有待核对范围',options:[{label:'范围一',impact:'保守'},{label:'范围二',impact:'完整'}]});
   const deliveryResource='items/'+task.id+'/delivery';
   const defined=planDeliveryHost && await api('work/'+deliveryResource,{action:'item',expectedRevision:0,planVersion:1,materials:[],requestId:randomUUID(),
    name:'退出后回交的核对正文',destination:'原任务'});
   network.backgroundExecutionHost=()=>true;
   const alreadyRunning=await submit(5,'CASE:planParallelBeforeExit 已启动的独立核对');
   await until(()=>planHeld.has('planParallelBeforeExit'));
   assert.equal((await call('portal_subagent_status',{task_id:alreadyRunning.attempt.runId})).status,'running');
   const hostPid=child.pid;
   let exited;
   let exitAt;
   let receipt;
   const at=Date.now()+13000;
   const proposal=await command('delegation-schedule',{sourceRef:'arrange',quote:originalQuote,id:awaiting.id,
    action:'schedule',version:0,kind:'run',at,timeZone:'Asia/Singapore',intervalMs:3500,until:at+10400,
    condition:{kind:'decision',questionId:decision.decision.id,version:1}});
   assert.ok(proposal.scheduleProposal?.id);
   assert.equal(proposal.schedule,undefined);
   await assert.rejects(readFile(path.join(scheduleRoot,awaiting.id,'registration-1.json')),{code:'ENOENT'});
   const desktop=await launchPlanHostDesktop({root,endpoint,hostPid,taskId:task.id,sceneId});
   try {
    const block=desktop.page.getByRole('region',{name:'Being 的交办记录'}).filter({hasText:'按原决定复核'});
    await block.getByText('安排与等待').click();
    await block.getByRole('button',{name:'确认这个安排'}).click();
    await block.getByText('宿主已登记').waitFor();
    const schedule=await desktop.request(awaiting.id);
    assert(schedule.ok,JSON.stringify(schedule));
    receipt=schedule.data.scheduleReceipt.registrations.at(-1);
    assert.equal(receipt.hostPid,hostPid);
    assert.equal(receipt.state,'registered');
    const decisionSaved=await desktop.request(awaiting.id,{action:'answer',questionId:decision.decision.id,version:1,answer:'范围一'});
    assert(decisionSaved.ok,JSON.stringify(decisionSaved));
    await desktop.page.screenshot({path:'test-results/plan-04/04C-登记.png'});
   } finally { exited=await closePlanHostDesktop(desktop); exitAt=Date.now(); }
   assert(exited!==hostPid);
   assert.equal(child.exitCode,null);
   planHeld.get('planParallelBeforeExit')();
   const beforeExitCompletion=await finish({task_id:alreadyRunning.attempt.runId});
   assert.equal(beforeExitCompletion.status,'done');
   const beforeExitCallback=await until(()=>callbacks.find(event=>event.task_id===alreadyRunning.attempt.runId));
   assert.throws(()=>process.kill(exited,0),{code:'ESRCH'});
   const readPeriod=async index=>JSON.parse(await readFile(path.join(scheduleRoot,awaiting.id,'period-1-'+index+'.json'),'utf8').catch(()=> 'null'));
   const first=await until(()=>planHeld.has('planParallelScheduled') && readPeriod(0),18000);
   assert.equal(first.hostPid,hostPid);
   assert.ok(first.at >= exitAt, JSON.stringify({ first, exitAt }));
   assert.throws(()=>process.kill(exited,0),{code:'ESRCH'});
   const skipped=await until(()=>readPeriod(1),10000);
   assert.equal(skipped.state,'skipped');
   assert.match(skipped.reason,/上一期/);
   planHeld.get('planParallelScheduled')();
   planHeld.delete('planParallelScheduled');
   const second=await until(()=>planHeld.has('planParallelScheduled') && readPeriod(2),10000);
   assert.notEqual(first.requestId,second.requestId);
   planHeld.get('planParallelScheduled')();
   const final=await until(async()=>{const value=await readPeriod(2);return value?.state==='ended'&&value;},10000);
   assert.equal(final.runStatus,'done');
   assert.throws(()=>process.kill(exited,0),{code:'ESRCH'});
   assert.equal(requests.filter(row=>row.case==='planParallelScheduled').length,2);
   const scheduledCallback=await until(()=>callbacks.find(event=>event.task_id===final.runId));
   const opened=await launchPlanHostDesktop({root,endpoint,hostPid,taskId:task.id,sceneId});
   let cancelled;
   let reminder;
   let missingHost;
   let recoveredHost;
   let officialDelivery;
   try {
    const restored=await until(async()=>{const returned=(await opened.request(awaiting.id)).data;
     return returned.attempt?.runId===final.runId && returned.delivery && returned;},13000);
    assert.equal(restored.source.seq,59);
    assert.equal(restored.previousAttempts.at(-1).runId,first.runId);
    assert.equal(restored.scheduleReceipt.periods.find(period=>period.period===0).state,'ended');
    if (defined) {
     const reviewInput={action:'publish',expectedRevision:defined.revision,planVersion:1,materials:[],requestId:randomUUID(),
      itemId:defined.items[0].id,kind:'text',resultId:restored.delivery.resultId,text:'CASE_DONE:planParallelScheduled'};
     const published=await opened.requestWork(deliveryResource,reviewInput);
     assert(published.ok,JSON.stringify(published));
     const replay=await opened.requestWork(deliveryResource,reviewInput);
     assert.deepEqual(published.data,replay.data);
     const answer=await opened.request(awaiting.id,{action:'answer',questionId:decision.decision.id,version:1,answer:'范围一'});
     assert.equal(answer.data.decision.answers.length,1);
     assert.equal(published.data.versions[0].runId,final.runId);
     assert.equal((await opened.requestWork('focus')).data.questions.length,0);
     officialDelivery={taskId:task.id,version:published.data.versions[0],requestId:reviewInput.requestId,questionId:decision.decision.id,
      answerCount:answer.data.decision.answers.length,versionCount:replay.data.versions.length};
    }
    assert.ok(restored.scheduleReceipt.registrations.some(entry => entry.version === restored.schedule.version && entry.state === 'registered'));
    const scheduleRecord = opened.page.getByRole('region', {name:'Being 的交办记录'}).filter({hasText:'按原决定复核'});
    await scheduleRecord.getByText(/^已安排 · /).click();
    await scheduleRecord.getByText('已收到这项决定').waitFor();
    await opened.page.getByText('查看各期记录').click();
    await opened.page.screenshot({path:'test-results/plan-04/04C-结果归位.png'});
    const reminderTime=Date.now()+3500;
    const moved=await opened.request(awaiting.id,{action:'schedule',version:1,kind:'review',at:reminderTime,timeZone:'Asia/Singapore'});
    assert.equal(moved.data.scheduleReceipt.registrations.at(-1).version,2);
    const revoke=await opened.request(awaiting.id,{action:'cancel-schedule',version:2});
    cancelled=revoke.data.scheduleReceipt.registrations.at(-1);
    assert.equal(cancelled.state,'cancelled');
    const reminderSave=await opened.request(awaiting.id,{action:'schedule',version:3,kind:'reminder',at:reminderTime,timeZone:'Asia/Singapore'});
    assert.equal(reminderSave.data.scheduleReceipt.registrations.at(-1).version,4);
    reminder=await until(async()=>{
     const value=JSON.parse(await readFile(path.join(scheduleRoot,awaiting.id,'period-4-0.json'),'utf8').catch(()=> 'null'));
     return value?.state==='notified'&&value;
    },12000);
    await assert.rejects(readFile(path.join(scheduleRoot,awaiting.id,'period-2-0.json')),{code:'ENOENT'});
    assert.equal(requests.filter(row=>row.case==='planParallelScheduled').length,2);
    const hostExited=once(child,'exit');
    child.kill('SIGTERM');
    await hostExited;
    const missing=await opened.request(awaiting.id,{action:'schedule',version:4,kind:'review',at:Date.now()+3000,timeZone:'Asia/Singapore'});
    assert.ok(missing.data.scheduleError);
    assert.equal(missing.data.scheduleReceipt.registrations.some(entry=>entry.version===5),false);
    missingHost=missing.data.scheduleError;
   } finally { await closePlanHostDesktop(opened); }
   await start('supervised');
   assert.notEqual(child.pid,hostPid);
   await until(async()=>JSON.parse(await readFile(path.join(root,'.portal-ready.json'),'utf8').catch(()=> '{}')).pid===child.pid);
   const reconnected=await launchPlanHostDesktop({root,endpoint,hostPid:child.pid,taskId:task.id,sceneId});
   try {
    const original=await reconnected.request(awaiting.id);
    assert.equal(original.data.schedule.version,5);
    assert.equal(original.data.scheduleReceipt.registrations.at(-1).version,4);
    await assert.rejects(readFile(path.join(scheduleRoot,awaiting.id,'period-5-0.json')),{code:'ENOENT'});
    const registered=await reconnected.request(awaiting.id,{action:'register-schedule',version:5});
    recoveredHost=registered.data.scheduleReceipt.registrations.at(-1);
    assert.equal(recoveredHost.version,5);
    assert.equal(recoveredHost.hostPid,child.pid);
    const reviewed=await until(async()=>{
     const value=JSON.parse(await readFile(path.join(scheduleRoot,awaiting.id,'period-5-0.json'),'utf8').catch(()=> 'null'));
     return value?.state==='notified'&&value;
    },12000);
    assert.match(reviewed.reason,/复核/);
    assert.equal(requests.filter(row=>row.case==='planParallelScheduled').length,2);
   } finally { await closePlanHostDesktop(reconnected); }
   report.cases.push({name:'plan-04-native-host-with-desktop-exited',status:'done',desktopPid:exited,desktopExitedAt:exitAt,hostPid,alreadyRunning:alreadyRunning.attempt,beforeExitCompletion,beforeExitCallback,receipt,first,skipped,second:final,scheduledCallback,cancelled,reminder,missingHost,recoveredHost,officialDelivery});
   console.log('PASS 04C real native host armed, Desktop PID exited, two real native runs and one skipped occurrence, Heart callback and reopened Work linkage; reschedule/cancel, no-host and reconnect verified.');
  }
 }
 report.status='passed';
 console.log('PASS Plan 03 linked Task and temporary delegation through real Heart Work HTTP, real Pi and real ledger. Being messages and model provider are controlled.');
 } else if (budgetOnly) {
 await runBudgetCases();
 } else {
 await writeFile(path.join(workspace,'wide.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAACJgAAAAWCAAAAACj0OsQAAAARklEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACALwO9JgABY68n0AAAAABJRU5ErkJggg==','base64'));
 await run('fileTools');
 const imageTask=await run('imageHistory');
 assert.equal(requests.filter(r=>r.case==='imageHistory').length,4);
 assert.equal(imageTask.result_head,'CASE_DONE:imageHistory');
 await run('clippedWrite');
 for (const name of ['lengthRecovery','lengthPersists','toolErrorRecovery','toolErrorPersists','writtenCallRecovery','protocolProgressRecovery','dsmlRecovery','mixedToolEchoRecovery']) {
  const task=await run(name,name.endsWith('Recovery')?'done':'failed');
  const receipt=await until(()=>callbacks.find(item=>item.task_id===task.task_id));
  assert.equal(receipt.result.status,task.status);
  if (name.endsWith('Recovery')) assert.equal(task.result_head,'CASE_DONE:'+name);
  else assert.match(JSON.stringify(receipt.result),name==='lengthPersists'?/output limit/:/tool protocol/);
  if (name==='toolErrorPersists') {
   assert.ok(!task.result_head);
   assert.doesNotMatch(JSON.stringify(receipt.result),/<tool_use_error>|call_unconfirmed|printed-command/);
  }
 }
 await assert.rejects(readFile(path.join(workspace,'printed-command.txt')),{code:'ENOENT'});
 await assert.rejects(readFile(path.join(workspace,'clipped.md')),{code:'ENOENT'});
 assert.equal(await readFile(path.join(workspace,'complete.md'),'utf8'),'Complete.');
 for (const name of ['repetitionRecovered','repetitionPersists','repetitionBeforeSave']) {
  const recovered=name==='repetitionRecovered';
  const saved=name!=='repetitionBeforeSave';
  const task=await run(name,recovered?'done':'failed');
  const receipt=await until(()=>callbacks.find(item=>item.task_id===task.task_id));
  assert.equal(receipt.result.status,task.status);
  assert.equal(callbacks.filter(item=>item.task_id===task.task_id).length,1);
  const result=await call('portal_subagent_log',{task_id:task.task_id,stream:'result'});
  const activity=(await readFile(path.join(root,'state',`task-${task.task_id}.jsonl`),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(activity.filter(e=>e.kind==='model-recovery').length,1);
  assert.equal(activity.filter(e=>e.kind==='tool' && e.name==='portal_file_write').length,saved?1:0);
  if (saved) assert.equal(await readFile(path.join(workspace,name+'.md'),'utf8'),'verified draft');
  if (recovered) assert.equal(result.output,'CASE_DONE:'+name);
  else {
   assert.match(receipt.result.error,/exact token repetition/);
   assert.equal(result.output.includes(name+'.md (14 bytes)'),saved);
   assert.equal(receipt.result.result,result.output);
  }
 }
 assert.equal(await readFile(path.join(workspace,'copy.txt'),'utf8'),sampleText.replace('end','edited'));
 assert.equal(await readFile(path.join(workspace,'sample.txt'),'utf8'),sampleText);
 await run('processActions');
 if(process.argv.includes('--screen-capture')){
  await run('capture');
  const png=await readFile(path.join(workspace,'corner.png'));
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.ok(png.readUInt32BE(16)>0&&png.readUInt32BE(20)>0);
 }
 await run('readImage');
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
 // Run the production worker with a transport fixture. Every fetch stays inside this process.
 const gatewayAgent=path.join(root,'gateway-agent');
 await mkdir(gatewayAgent);
 await writeFile(path.join(gatewayAgent,'models.json'),JSON.stringify({providers:{'portal-custom':{
  api:'openai-completions',baseUrl:gateway.subagent.model.base_url,apiKey:'fixture-only',
  models:[{id:'glm5.3flash',name:'fixture',reasoning:true}],
 }}}));
 const fixtureTransport = `
   import assert from 'node:assert/strict';
   let firstPayload;
   globalThis.fetch = async (url, init) => {
     assert.equal(String(url), 'https://101.132.86.87/llm/fixture/v1/chat/completions');
     const payload = JSON.parse(init.body);
     if (!firstPayload) {
       assert.equal(payload.messages[0].role,'system');
       assert.ok(!payload.messages.some(message=>message.role==='developer'));
       assert.equal(payload.reasoning_effort, 50);
       firstPayload = payload;
       return Response.json({error:{message:'reasoning_effort: Invalid option: expected one of "high"|"medium"|"low"'}},{status:400});
     }
     assert.deepEqual(payload, {...firstPayload, reasoning_effort:'medium'});
     const event={choices:[{index:0,delta:{role:'assistant',content:'MEDIUM_OK'},finish_reason:'stop'}]};
     return new Response('data: '+JSON.stringify(event)+'\\n\\ndata: [DONE]\\n\\n',{headers:{'Content-Type':'text/event-stream'}});
   };
 `;
 const worker=spawn(path.join(sharedRuntime,runtimeManifest.node.path),['--import',
  'data:text/javascript,'+encodeURIComponent(fixtureTransport),'--input-type=module','-e',
  await readFile('heart-portal/portal/src/subagent/pi_task.mjs','utf8'),path.join(sharedRuntime,runtimeManifest.pi.path)],
  {env:{...process.env,PI_CODING_AGENT_DIR:gatewayAgent},timeout:30000,stdio:['pipe','pipe','pipe']});
 const workerExit=once(worker,'close');
 let workerOutput='',workerError='';
 worker.stdout.on('data',b=>{workerOutput+=b;});worker.stderr.on('data',b=>{workerError+=b;});
 worker.stdin.write(JSON.stringify({cwd:workspace,provider:'portal-custom',modelId:'glm5.3flash',thinkingLevel:'medium',
  extension:path.resolve('heart-portal/portal/src/subagent/tool_bridge.mjs'),prompt:'Reply MEDIUM_OK',systemPrompt:'Answer briefly.'})+'\n');
 assert.equal((await workerExit)[0],0,workerError || workerOutput);
 assert.match(workerOutput,/reasoning_effort_format/);
 const workerEvents=workerOutput.trim().split('\n').map(line=>JSON.parse(line));
 assert.ok(workerEvents.some(event=>event.type==='message_end' && event.message.role==='assistant' && event.message.content.some(part=>part.text==='MEDIUM_OK')));
 assert.ok(workerEvents.filter(event=>['message_start','message_end'].includes(event.type)).every(event=>event.message.role==='assistant'));
 assert.deepEqual(workerEvents.filter(event=>['turn_end','agent_end'].includes(event.type)),[{type:'turn_end'},{type:'agent_end'}]);
 console.log('PASS medium gateway schema retry with identical turn history');
 // Continue protocol tests against the local service; never send fixture credentials to the gateway.
 await saveSubagentPreferences(root,desktopSettings,{provider:'portal-custom',model:'inherited-two',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'});
 const autonomous=await spawnCase('autonomous',{}, {scene_id:null},null);
 assert.equal((await waitTasks([autonomous.task_id],90000,null)).completed[0].status,'done');
 const resumedAutonomous=await call('portal_subagent_control',{action:'continue',task_id:autonomous.task_id,message:'CASE:autonomousNext continue'},null);
 assert.ok(autonomous.session_file);
 assert.equal(resumedAutonomous.session_file,autonomous.session_file);
 assert.equal(resumedAutonomous.resumed,true);
 assert.equal((await waitTasks([resumedAutonomous.task_id],90000,null)).completed[0].status,'done');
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
  assert.equal(streaming.status,'running');
  assert.match(streaming.note,/end this turn now/);
  assert.equal(callbacks.some(item=>item.task_id===streaming.task_id),false);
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
 const wake=await until(()=>callbacks.find(item=>item.task_id===streaming.task_id));
 assert.equal(wake.scene_id,'subagent-test-scene');
 assert.ok(wake.summary.includes(`portal_subagent_log task_id=${streaming.task_id} stream=result`));
 assert.equal(await readFinal(streaming.task_id,8192),stressChunk.repeat(stressDeltas));
 report.cases.push({name:'streaming-under-parallel-load',status:'done',deltas:stressDeltas});console.log('PASS streaming-under-parallel-load');
 const live=await spawnCase('live');
 try {
  await until(async()=>(await call('portal_subagent_status',{task_id:live.task_id})).result_head?.includes('Drafting the initial answer'));
  const capability=JSON.parse(await readFile(path.join(root,'.portal-work.json'),'utf8'));
  assert.equal(capability.steerAttachments,true);
  const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const steer=await fetch(`http://127.0.0.1:${capability.port}/api/subagent/tasks/${live.task_id}/steer`,{
   method:'POST',headers:{Authorization:`Bearer ${capability.token}`,'Content-Type':'application/json'},
   body:JSON.stringify({message:'New priority: check the dates',attachments:[{name:'dates.png',mediaType:'image/png',data:image}]})
  });
  assert.equal(steer.status,200,await steer.text());
  assert.deepEqual(await call('portal_subagent_control',{action:'follow_up',task_id:live.task_id,message:'Afterward, add a closing note'}),{ok:true,queued:'follow_up'});
 } finally { releaseLive?.(); }
 assert.equal((await finish(live)).status,'done');
 assert.equal(livePrompts.length,4);
 await assert.rejects(readFile(path.join(workspace,'obsolete-plan.txt')), {code:'ENOENT'});
 assert.equal(await readFile(path.join(workspace,'updated-plan.txt'),'utf8'),'updated');
 assert.match(livePrompts[1],/Skipped before execution/);
 assert.match(livePrompts[1],/data:image\/png;base64,iVBOR/);
 assert.match(livePrompts[1],/New priority: check the dates/);
 assert.doesNotMatch(livePrompts[1],/Afterward, add a closing note/);
 assert.doesNotMatch(livePrompts[2],/Afterward, add a closing note/);
 assert.match(livePrompts[3],/Afterward, add a closing note/);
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
 const streamResult=await call('portal_subagent_wait',{task_ids:[streaming.task_id],timeout_ms:90000,wait_all:true});
 assert.equal(streamResult.completed[0].result_truncated,true);
 assert.ok(stressChunk.repeat(stressDeltas).startsWith(streamResult.completed[0].result));
 const longBrief='CASE:retryHistory '+ '检查原有任务指令。'.repeat(800);
 const expired=await finish(await spawnCase('retryHistory',{}, {brief:longBrief}));
 assert.equal(expired.status,'failed');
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
 const discoveryCount=webCatalogReads;
 const previousCatalogRequests=webRequests.filter(request=>request.type==='catalog').length;
 let releaseExchange;
 exchangeGate=new Promise(resolve=>{releaseExchange=resolve;});
 let coldSearch;
 try {
  coldSearch=await spawnCase('webSearch');
  await until(()=>webRequests.filter(request=>request.type==='catalog').length>previousCatalogRequests);
  // Keep the first Home lookup pending beyond Portal's former 1.5s cutoff.
  await new Promise(resolve=>setTimeout(resolve,1800));
  assert.ok(!requests.some(request=>request.case==='webSearch'),'wait for authorized schemas before the first model turn');
 } finally { releaseExchange();exchangeGate=undefined; }
 assert.equal((await finish(coldSearch)).status,'done');
 assert.equal(webCatalogReads,discoveryCount+1);
 report.cases.push({name:'cold-home-search',status:'done'});console.log('PASS cold-home-search');
 await run('webQuota');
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
 const ledger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));assert(ledger.tasks.every(t=>t.brief_head.startsWith('CASE:autonomous')?t.scene_id==null:t.scene_id===(/CASE:(historyIsolated|otherScene)/.test(t.brief_head)?'isolated-scene':'subagent-test-scene')));report.ledger=ledger.tasks.map(({task_id,status,scene_id,brief_head,turns})=>({task_id,status,scene_id,brief_head,turns}));
 report.status='passed';
} catch(error){report.status='failed';report.error=String(error);report.diagnostics=diagnostics;throw error;}
finally{
 homeWeb.close();
 if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}
 for(const response of held)response.destroy();for(const s of wss.clients)s.terminate();wss.close();server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});
 const reportFile=planDelivery?'test-results/plan-05/native.json':planDeliveryHost?'test-results/plan-05/native-host.json':planExecution?'test-results/plan-04/native-'+planExecution+'.json':planCollaboration?'test-results/plan-03/native-runtime.json':'test-results/subagent/native-results.json';
 await mkdir(path.dirname(reportFile),{recursive:true});
 await writeFile(reportFile,JSON.stringify(report,null,2));
}
