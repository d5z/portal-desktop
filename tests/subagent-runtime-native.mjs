// Real Portal + pinned Pi + bundled interpreters; deterministic local model service.
// Never sends fixtures or credentials to a production model.
import assert from 'node:assert/strict';
import {createHash,randomFillSync} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {createServer} from 'node:http';
import {WebSocketServer} from 'ws';
import {execFileSync,spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {constants} from 'node:fs';
import {cp,mkdtemp,mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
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
const failurePolicyOnly=process.argv.includes('--failure-policy-only');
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
const cloudDriveExec=JSON.parse(await readFile(new URL('./fixtures/cloud-drive-powershell.json',import.meta.url),'utf8'));
const codeReviewExec=JSON.parse(await readFile(new URL('./fixtures/code-review-powershell.json',import.meta.url),'utf8'));
const troubleShooting=JSON.parse(await readFile(new URL('./fixtures/trouble-shooting-pillow.json',import.meta.url),'utf8'));
const usageSkill=JSON.parse(await readFile(new URL('./fixtures/usage-skill-foreground.json',import.meta.url),'utf8'));
let compactionProbe, patternRegion, patternFile;
let resumeClient, foreignWindow, interruptedToken;
const userImage='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const latestImage='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6b0sAAAAASUVORK5CYII=';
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
 readWideUnscaled:[['portal_file_read',{path:'wide.png'}]],
 readLargeUnscaled:[['portal_file_read',{path:'noisy.png'}]],
 badLarge:[['portal_file_read',{path:'invalid-large.png'}]],
 readLarge:[['portal_file_read',{path:'noisy.png'}]],
 imageHistory:[['portal_file_read',{path:'wide.png'}],['portal_file_read',{path:'latest.png'}]],
 compactionSeed:[['portal_file_list',{}],['portal_file_list',{}]],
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
  let raw='';for await(const b of req)raw+=b;const d=JSON.parse(raw);
  if(compactionProbe) {
   const summary=d.messages.some(m=>m.role==='system' && String(m.content).includes('context summarization assistant'));
   compactionProbe.push(summary?'compaction':'inference');
   res.writeHead(413,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{code:413,message:'Request too large'}}));return;
  }
  if(d.stream===false){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'OK'},finish_reason:'stop'}]}));return;}const text=JSON.stringify(d.messages);
  const recoveryIndex=d.messages.findLastIndex(m=>m.role==='user' && JSON.stringify(m.content).includes('Freshly verified target after the user resumed'));
  const promptIndex=recoveryIndex>=0?recoveryIndex:d.messages.findLastIndex(message=>message.role==='user'&&/CASE:[A-Za-z]+/.test(JSON.stringify(message.content)));
  const name=recoveryIndex>=0?'focusRestored':JSON.stringify(d.messages[promptIndex]?.content||'').match(/CASE:([A-Za-z]+)/)?.[1]||'unknown';
  const currentMessages=d.messages.slice(promptIndex+1);
  if(name==='unknown'){res.setHeader('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');return;}
  requests.push({case:name,mode:permissionMode,model:d.model,tools:d.tools?.map(t=>t.function.name),authorized:req.headers.authorization==='Bearer fixture-model-key'});
  if(name==='readImage' && currentMessages.some(message=>message.role==='tool')){
   assert.match(text,/original 2200x22, displayed at 2000x20/);
   assert.match(text,/data:image\/png;base64,/);
  }
  if(name==='readWideUnscaled' && currentMessages.some(message=>message.role==='tool')){
   assert.doesNotMatch(text,/Multiply coordinates/);
   const encoded=text.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1];
   assert.equal(Buffer.from(encoded,'base64').readUInt32BE(16),2200);
  }
  if(['readLarge','readLargeUnscaled'].includes(name) && currentMessages.some(message=>message.role==='tool')){
   // A screenshot over the gateway's budget is re-encoded at the same size, so coordinates still match.
   const sent=text.match(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/)?.[1];
   assert.ok(sent,'an oversized PNG must reach the model as JPEG');
   assert.ok(sent.length<1024*1024,`image payload ${sent.length} must stay within 1 MiB`);
   const jpeg=Buffer.from(sent,'base64');
   const frame=[0xc0,0xc2].map(marker=>jpeg.indexOf(Buffer.from([0xff,marker]))).filter(index=>index>=0).sort((a,b)=>a-b)[0];
   assert.deepEqual([jpeg.readUInt16BE(frame+7),jpeg.readUInt16BE(frame+5)],[1280,900]);
   assert.doesNotMatch(text,/Multiply coordinates/);
  }
  if(name==='fileTools') assert.equal(d.reasoning_effort,undefined,'custom endpoints keep their default off behavior');
  if(name==='reviewReadOnly'){
   assert.ok(d.tools.some(t=>t.function.name==='portal_file_read'));
   assert.ok(!d.tools.some(t=>t.function.name==='portal_screenshot'));
   assert.match(d.messages.find(m=>['developer','system'].includes(m.role)).content,/When the user requires UI-only interaction/);
   assert.match(d.messages.find(m=>['developer','system'].includes(m.role)).content,/saved PNG.*portal_file_read/);
  }
  if(name==='files'){
   const system=d.messages.find(message=>['developer','system'].includes(message.role)).content;
   assert.match(system,/Available tools:\n[\s\S]*- portal_file_read:/);
   assert.match(system,/fixture project instructions/);
   assert.match(system,/<name>fixture-skill<\/name>/);
   assert.doesNotMatch(system,/Pi documentation \(read only/);
   assert.equal(d.reasoning_effort,'high');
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
  let batch;
  let step=steps[name]?.[index];
  if (name==='archiveRound') {
   assert.ok(d.tools.some(t=>t.function.name==='portal_archive_deliverables'));
   if (index===0) batch=[['portal_exec',{command:'cd /d D:\\test\\being\\arco-text-save-test & copy manifest.json archive_manifest_round4.json >nul & copy measurements.md archive_measurements_round4.md >nul & dir archive_*.* /b'}],
    ['portal_file_write',{path:'after-archive-shell.txt',content:'unexpected'}]];
   if (index===2) step=['portal_archive_deliverables',{report:'Reopened and measured.',files:['measurements_round5.md']}];
  }
  if (name==='archiveMissing' && index===0) batch=[
   ['portal_archive_deliverables',{report:'Reopened and measured.',files:['missing-evidence.png']}],
   ['portal_file_write',{path:'after-missing-evidence.txt',content:'unexpected'}],
  ];
  if (name==='focusLoss') {
   if (index===0) step=['portal_screenshot',{region:'full',path:'first-arco.png'}];
   if (index===1) step=['portal_file_read',{path:'first-arco.png'}];
   if (index===2) {
    interruptedToken=JSON.stringify(results[1].content).match(/screenshot_id: ([0-9a-f-]{36})/)[1];
    foreignWindow=spawn(path.join(root,'Feishu.exe'),['interrupt'],{cwd:root});
    await until(()=>readFile(path.join(root,'interrupt-foreground')).then(()=>true,()=>false));
    batch=[['portal_ui_input',{action:'click',x:315,y:56,screenshot_id:interruptedToken}],
           ['portal_file_write',{path:'after-loss.txt',content:'unexpected'}]];
   }
  }
  if (name==='focusRestored' && index===0) {
   const view=JSON.stringify(d.messages[promptIndex].content);
   const images=d.messages[promptIndex].content.filter(part=>part.type==='image_url');
   assert.equal(images.length,1,'the resumed prompt must include the fresh observation');
   assert.equal(text.match(/data:image\/[^;]+;base64,/g)?.length,2,'only the user attachment and fresh observation may reach inference');
   const url=images[0].image_url.url, bytes=Buffer.from(url.slice(url.indexOf(',')+1),'base64');
   const jpeg=url.startsWith('data:image/jpeg;');
   const frame=jpeg && [0xc0,0xc2].map(marker=>bytes.indexOf(Buffer.from([0xff,marker]))).filter(offset=>offset>=0).sort((a,b)=>a-b)[0];
   const actual=jpeg?[bytes.readUInt16BE(frame+7),bytes.readUInt16BE(frame+5)]:[bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
   const ledger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));
   const running=ledger.tasks.findLast(task=>task.status==='running');
   const original=await readFile(path.join(workspace,'.screenshots','resume-'+running.task_id+'.png'));
   const displayed=view.match(/displayed at (\d+)x(\d+)/);
   assert.deepEqual(actual,displayed?displayed.slice(1).map(Number):[original.readUInt32BE(16),original.readUInt32BE(20)]);
   const token=view.match(/screenshot_id: ([0-9a-f-]{36})/)[1];
   assert.notEqual(token,interruptedToken);
   const [x,y]=patternRegion.split(',').map(Number);
   step=['portal_ui_input',{action:'click',x:x+8,y:y+8,screenshot_id:token}];
  }
  if (name==='focusObserve' && index===0) batch=[
   ['portal_screenshot',{region:'full',path:'unauthorized-resume.png'}],
   ['portal_file_write',{path:'after-unrequested-handoff.txt',content:'unexpected'}],
  ];
  if (name==='focusHistory') {
   assert.ok(text.includes(userImage),'keep the original user attachment across recovery');
   assert.equal(text.match(/data:image\/[^;]+;base64,/g)?.length,1,'omit tool pictures from before the recovery boundary');
  }
  if (['strictBatch','workBrief','workFlag','normalBatch'].includes(name) && index===0) {
   batch=[['portal_file_read',{path:'wide.png'}],['portal_file_read',{path:'unreadable-policy-file.txt'}],
    ['portal_file_write',{path:name+'-after-failure.txt',content:'unexpected'}]];
  }
  if (name==='workDev' && index===0) {
   batch=[['portal_file_read',{path:'unreadable-policy-file.txt'}],
    ['portal_file_write',{path:'workDev-after-failure.txt',content:'unexpected'}]];
  }
  if ((name==='cloudNested' || name==='cloudDirect') && index===0) {
   batch=[['portal_exec',cloudDriveExec]];
   if (name==='cloudDirect') {
    // Replay the intended script against this test process, without requiring an Arco window.
    const source=cloudDriveExec.command.match(/^powershell -NoProfile -Command "([\s\S]+)"$/)[1]
     .replaceAll('\\"','"').replaceAll('\\$','$').replace('Get-Process arco','Get-Process -Id $PID');
    batch=[['portal_exec',script(source)], ['portal_exec',script(
     "[Console]::WriteLine('o' * 10000); [Console]::Error.WriteLine('cloud-drive stderr'); [Console]::Error.WriteLine('e' * 12000); exit 23")]];
   }
   batch.push(['portal_file_write',{path:name+'-after-failure.txt',content:'unexpected'}]);
  }
  if (name==='cloudWriteError' && index===0) {
   batch=[['portal_exec',script("Write-Error 'open file : access denied'; exit 7")],
    ['portal_file_write',{path:name+'-after-failure.txt',content:'unexpected'}]];
  }
  if (name==='reviewFile' || name==='reviewHeredoc') {
   const system=d.messages.find(message=>['developer','system'].includes(message.role)).content;
   assert.match(system,/& '\.\/tools\/activate\.ps1' -ProcId 123/);
   assert.ok(system.includes("@'\nprint(42)\n'@ | python3 -"));
   assert.match(system,/UI-only interaction/);
   if (index===0) batch=[['portal_exec',name==='reviewFile'?codeReviewExec.file:codeReviewExec.heredoc],
    ['portal_file_write',{path:name+'-after-failure.txt',content:'unexpected'}]];
  }
  if (name==='conditionalExit' && index===0) batch=[['portal_exec',{command:'cmd /c exit 1 && findstr needle nonexistent.txt'}],
   ['portal_file_write',{path:name+'-after-failure.txt',content:'unexpected'}]];
  if (name==='cardBoxReplay' && index===0) {
   step=['portal_exec',{command:(await readFile(new URL('./fixtures/arco-cardbox.ps1',import.meta.url),'utf8')).trimEnd()}];
  }
  if (name==='cardBoxReplay' && index===1) {
   for (const [file,x] of [['r4_before_leave_full',940],['r4_reopened2',950]]) {
    assert.ok(results[0].content.includes(file+'.png rows=100 y=420..519 typicalX='+x+'..'+(x+299)),results[0].content);
   }
  }
  if (name==='autoPowerShell' && index===0) step=['portal_exec',{command:'Write-Output 1; Write-Output 2'}];
  if (name==='autoPowerShell' && index===1) assert.match(results[0].content,/1\r?\n2/);
  if (name==='reviewParse' && index===0) batch=[['portal_exec',{shell:'powershell',command:"Write-Output ('unterminated'"}],
   ['portal_file_write',{path:name+'-after-failure.txt',content:'unexpected'}]];
  if (['cloudNested','reviewFile','reviewHeredoc'].includes(name) && index>0) {
   assert.match(JSON.stringify(results[0].content),/This command did not run\.[\s\S]*command_rejected/);
   if (name!=='cloudNested') assert.match(JSON.stringify(results[1].content),/an earlier operation in this batch did not run/);
  }
  if (name==='reviewExamples' && index===0) {
   batch=[['portal_exec',script("& './tools/activate.ps1' -ProcId 123")],
    ['portal_exec',script("@'\nprint(42)\n'@ | python3 -")]];
  }
  if (name==='reviewExamples' && index===2) {
   assert.match(results[0].content,/ACTIVATED 123/);
   assert.match(results[1].content,/\b42\b/);
  }
  if (name==='troublePillow' && index===0) {
   batch=[['portal_file_read',{path:'latest.png'}],['portal_exec',troubleShooting.input],
    ['portal_file_write',{path:name+'-after-failure.txt',content:'unexpected'}]];
  }
  if (name==='troubleCapture') {
   const system=d.messages.find(m=>['developer','system'].includes(m.role)).content;
   assert.match(system,/Prefer portal_screenshot.*region='x,y,w,h'/);
   assert.match(system,/saved PNG.*portal_file_read.*do not probe for, import or install Pillow/);
   if (index===0) step=['portal_screenshot',{region:'0,0,8,8',path:'trouble-corner.png'}];
   if (index===1) {
    const captured=JSON.parse(results[0].content);
    assert.deepEqual(captured.dimensions,{width:8,height:8});
    step=['portal_file_read',{path:captured.path}];
   }
   if (index===2) assert.match(JSON.stringify(currentMessages),/data:image\/png;base64,/);
  }
  if (['usageSkill','usageOrdinary','usageContinueUI','usageObscured','usageLegacy'].includes(name) && index===0) {
   const system=d.messages.find(m=>['developer','system'].includes(m.role)).content;
   assert.match(system,/cannot confirm the target.*specific question/s);
   const clickScript="& './arco-text-save-20261207-1036/click.ps1' -X 211 -Y 986";
   batch=[
    ['portal_exec',['usageSkill','usageLegacy'].includes(name)?usageSkill.click:script(clickScript)],
    ['portal_file_write',{path:'after-uncertain-window.txt',content:'unexpected'}],
   ];
   if (name==='usageOrdinary') batch=[['portal_exec',script(clickScript)]];
   if (name==='usageObscured') batch=[
    ['report_uncertain_window',{observation:'截图中只有空白终端，无法确认点击位置'}],
    ['portal_exec',script(clickScript)],
   ];
  }
  if (name==='usageOrdinary' && index>0) {
   // The script ran in the sandbox, and Windows refused every route to the window.
   assert.match(JSON.stringify(results[0].content),/post-click=False err=5[\s\S]*send-char=0 err=5/);
  }
  if (name==='usageTextOnly' && index===0) batch=[
   ['portal_ui_input',{action:'click',x:211,y:986,screenshot_id:'unseen'}],
   ['portal_file_write',{path:'after-uncertain-window.txt',content:'unexpected'}],
  ];
  if (name==='usageBounds' && index>=4) {
   // The refused click sent nothing, so its screenshot still authorizes a corrected
   // click; that delivered click then invalidates it for any further input.
   const id=JSON.stringify(results[1].content).match(/screenshot_id: ([0-9a-f-]{36})/)[1];
   if (index===5) assert.match(JSON.stringify(results[4].content),/Input delivered/);
   if (index===6) assert.match(JSON.stringify(results[5].content),/当前没有可用的截图[\s\S]*screenshot_required/);
   if (index<6) step=['portal_ui_input',{action:'click',x:8,y:8,screenshot_id:id}];
  }
  if (['usageStale','usageUnseen','usageBounds'].includes(name) && index<=4 && results.some(result=>/screenshot_required|input_rejected/.test(JSON.stringify(result.content)))) {
   assert.match(JSON.stringify(results.at(-2).content),name==='usageBounds'?/不在截图内[\s\S]*同一个 screenshot_id[\s\S]*input_rejected/:/portal_screenshot[\s\S]*portal_file_read[\s\S]*screenshot_required/);
   assert.match(JSON.stringify(results.at(-1).content),/an earlier operation in this batch did not run/);
  }
  if (name==='rejectBudget' || name==='guardedBudget') {
   if (index && index!==2) assert.match(JSON.stringify(results.at(-1).content),/This command did not run\.[\s\S]*command_rejected/);
   step=['portal_exec',{command:index===1?'echo corrected':'powershell -Command echo' }];
  }
  if (['usageOutside','usageConfirmed','usageStale','usageFocus','usageRead','usageUnseen','usageForeignKeys','usageEditor','usageBounds'].includes(name)) {
   const actions=name==='usageConfirmed'?['click','double_click','drag','text','key']:
    name==='usageEditor'?['text','key','key']:['usageFocus','usageForeignKeys'].includes(name)?['text']:['click'];
   const action=actions[Math.floor(index/3)];
   if (action) {
    if (index%3===0) {
     if(name==='usageEditor' && index) assert.equal(await readFile(patternFile+'.edit','utf8'),index===3?'abc':'ab');
     const region=name==='usageOutside'?'full':name==='usageForeignKeys'?'199,974,24,24':patternRegion;
     step=['portal_screenshot',{region,path:'input-observation.png'}];
    }
    if (index%3===1) {
     const captured=JSON.parse(results[index-1].content);
     assert.equal(captured.screenshot_id,undefined,'unread capture cannot authorize input');
     if (name==='usageUnseen') batch=[
      ['portal_ui_input',{action:'click',x:8,y:8,screenshot_id:'unread'}],
      ['portal_file_write',{path:'after-uncertain-window.txt',content:'unexpected'}],
     ];
     else step=['portal_file_read',{path:captured.path}];
    }
    if (index%3===2) {
     const id=JSON.stringify(results[index-1].content).match(/screenshot_id: ([0-9a-f-]{36})/)?.[1];
     assert.ok(id,'the PNG image result must carry its own input token');
     if (name==='usageFocus') {
      await writeFile(patternFile+'.change-focus','');
      await until(()=>readFile(patternFile+'.editor-focused','utf8').catch(()=>false));
     }
     const [x,y]=name==='usageOutside'?usageSkill.click.command.match(/-X (\d+) -Y (\d+)/).slice(1).map(Number):name==='usageBounds'?[9999,9999]:[8,8];
     const args={action,x,y,screenshot_id:name==='usageStale'?'stale-observation':id};
     if (action==='text') args.text=name==='usageEditor'?'abc':'光';
     if (action==='key') args.key=name==='usageEditor'?(index===5?'Backspace':'Enter'):'Home';
     if (action==='drag') Object.assign(args,{to_x:24,to_y:8});
     batch=[['portal_ui_input',args]];
     if (name==='usageRead') batch.unshift(['portal_file_read',{path:'unreadable-observation.png'}]);
     if (!['usageConfirmed','usageEditor'].includes(name))
      batch.push(['portal_file_write',{path:'after-uncertain-window.txt',content:'unexpected'}]);
    }
   }
  }
  if (name==='usageReport' && index===0) {
   assert.ok(!d.tools.some(tool=>tool.function.name==='report_uncertain_window'));
   step=['portal_exec',script("Set-Content usage-report.txt 'report only'")];
  }
  if (name==='strictSize') step=steps.imageHistory[index];
  if (['imageHistory','strictSize'].includes(name) && index===2) {
   const images = (text.match(/data:image\/png;base64,/g) || []).length;
   assert.equal(images,name==='imageHistory'?2:1);
   assert.ok(text.includes('data:image/png;base64,'+latestImage));
   if(name==='imageHistory') assert.ok(JSON.stringify(d.messages[promptIndex]).includes(userImage));
   assert.match(results[0].content,/Earlier tool image omitted/);
   for (const [i,result] of results.entries()) assert.equal(result.tool_call_id,`call_${name}_${i}_0`);
   if (name==='strictSize') {
    res.writeHead(413,{'Content-Type':'text/plain'});res.end('Request Entity Too Large');return;
   }
  }
  if(name==='clippedWrite'){
   if(index===0)batch=[['portal_file_write',{path:'clipped.md',content:'unfinished'}],['portal_file_write',{path:'incomplete.md'}]];
   if(index===2){
    assert.match(results[0].content,/output limit.*did not run/);
    assert.match(results[1].content,/content/);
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
  else {chunk({role:'assistant',content:name==='webDenied'?loginHint:name==='deliveryRejected'?completeResult:name==='complexPipeline'?results.at(-1).content:'CASE_DONE:'+name});chunk({},'stop');}
  res.write('data: '+JSON.stringify({id:'fixture-'+requests.length,object:'chat.completion.chunk',created:1,model:d.model,choices:[],usage:['budget','compactionSeed'].includes(name)?{prompt_tokens:450000,completion_tokens:100,total_tokens:450100,prompt_tokens_details:{cached_tokens:400000}}:{prompt_tokens:20,completion_tokens:10,total_tokens:30}})+'\n\n');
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
 child=spawn(binary,['--config',configFile,'--connect',`http://127.0.0.1:${port}/fixture/?token=local-subagent-test`],{windowsHide:true,env:{...process.env,...(windows?{}:{PATH:'/usr/bin:/bin'}),RUST_LOG:'info',HEART_PORTAL_CLIENT_MANAGED:'1',HEART_PORTAL_RUNTIME_DIR:sharedRuntime,HEART_PORTAL_SUPERVISED:'1',HEART_PORTAL_READY_FILE:path.join(root,'.portal-ready.json'),HEART_PORTAL_READY_NONCE:'work-test',HEART_PORTAL_CLIENT_FILE:path.join(root,'client.json')},stdio:['ignore','pipe','pipe']});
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
async function verifyForeground(workTask, capability) {
 let missingTargetTask;
 async function userResume(id, retry=false) {
  const reply=await fetch(`http://127.0.0.1:${capability.port}/api/subagent/tasks/${id}/${retry?'retry':'messages'}`,{
   method:'POST',headers:{Authorization:`Bearer ${capability.token}`,'Content-Type':'application/json'},
   body:JSON.stringify(retry?{resume_window:true}:{message:'继续',resume_window:true}),
  });
  assert.equal(reply.status,200,reply.ok?undefined:await reply.text());
  const body=await reply.json();
  return retry?JSON.parse(body.content[0].text):body;
 }
 const executable=path.join(root,'ForegroundPattern.exe');
 execFileSync(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  ['/nologo','/target:winexe','/out:'+executable,'/r:System.Windows.Forms.dll','/r:System.Drawing.dll',
   fileURLToPath(new URL('./fixtures/ForegroundPattern.cs',import.meta.url))],{windowsHide:true});
 const incidentDir=path.join(workspace,'arco-text-save-20261207-1036');
 await mkdir(incidentDir);
 // The click script really tries to reach the foreground window; the UI-task sandbox must block it.
 execFileSync(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  ['/nologo','/target:exe','/out:'+path.join(incidentDir,'inject.exe'),
   fileURLToPath(new URL('./fixtures/SandboxInput.cs',import.meta.url))],{windowsHide:true});
 await writeFile(path.join(incidentDir,'click.ps1'),"param([int]$X,[int]$Y)\n& \"$PSScriptRoot\\inject.exe\"\nSet-Content 'click-marker.txt' \"$X,$Y\"");
 for (const confirmed of [false,true]) {
  const app=confirmed?path.join(root,'Arco.exe'):executable;
  if (confirmed) await cp(executable,app);
  const png=confirmed?'confirmed-pattern.png':'pattern.png';
  const file=path.join(workspace,png);
  const window=spawn(app,[file],{stdio:['ignore','pipe','pipe']});
  const closed=once(window,'close');
  let output='';
  for (const stream of [window.stdout,window.stderr]) stream.on('data',data=>{output+=data;});
  try {
   const region=await until(()=>{
    assert.equal(window.exitCode,null,output);
    return output.match(/READY (\d+,\d+,32,16)/)?.[1];
   },15000);
   patternRegion=region;
   patternFile=file;
   await call('portal_screenshot',{region,path:png});
   await writeFile(file+'.done','');
   await until(()=>{
    assert.equal(window.exitCode,null,output);
    return output.includes('PASS 512 pixels');
   });
   console.log(output.trim());
   if (confirmed && resumeClient) {
    const oldLedger=JSON.parse(await readFile(path.join(root,'state','ledger.json'),'utf8'));
    assert.ok(!Object.hasOwn(oldLedger.tasks.find(t=>t.task_id===missingTargetTask),'arco_window'));
    const beingRetry=await call('portal_subagent_control',{task_id:'sub_legacy_being_retry',action:'retry'});
    assert.equal((await finish(beingRetry)).status,'failed');
    const beingError=await until(()=>callbacks.find(row=>row.task_id===beingRetry.task_id));
    assert.match(beingError.result.error,/missing_window_identity/);
    const beingLog=await readFile(path.join(root,'state','task-'+beingRetry.task_id+'.jsonl'),'utf8');
    assert.ok(!beingLog.trim().split('\n').map(JSON.parse).some(e=>e.kind==='tool'));
    const legacyRetry=await userResume('sub_legacy_retry',true);
    assert.equal((await finish(legacyRetry)).status,'failed');
    const legacyError=await until(()=>callbacks.find(row=>row.task_id===legacyRetry.task_id));
    assert.match(legacyError.result.error,/missing_window_identity/);
    assert.ok(!requests.some(row=>row.case==='legacyRetry'));
    const legacyLog=await readFile(path.join(root,'state','task-'+legacyRetry.task_id+'.jsonl'),'utf8');
    assert.ok(!legacyLog.trim().split('\n').map(JSON.parse).some(e=>e.kind==='tool'));
    console.log('PASS legacy desktop Retry with incomplete ledger stopped before inference and input');
    const unbound=await userResume(missingTargetTask);
    assert.equal((await finish(unbound)).status,'failed');
    const refused=await until(()=>callbacks.find(row=>row.task_id===unbound.task_id));
    assert.match(refused.result.error,/没有记录可核实的原 Arco 窗口/);
    const activity=await readFile(path.join(root,'state',`task-${unbound.task_id}.jsonl`),'utf8');
    assert.ok(!activity.trim().split('\n').map(JSON.parse).some(e=>e.kind==='tool'));
    console.log('PASS no original window identity: another foreground Arco receives no input');
    const reportOnly=await call('portal_subagent_control',{task_id:unbound.task_id,action:'continue',message:'CASE:focusReport 只整理报告。',ui_target:'none'});
    assert.equal((await finish(reportOnly)).status,'done');
    const afterReport=await call('portal_subagent_control',{task_id:reportOnly.task_id,action:'continue',message:'CASE:focusAfterReport 继续在 Arco 窗口点击保存'});
    assert.equal((await finish(afterReport)).status,'failed');
    const stillMissing=await until(()=>callbacks.find(row=>row.task_id===afterReport.task_id));
    assert.match(stillMissing.result.error,/missing_window_identity$/);
    assert.ok(!requests.some(r=>r.case==='focusAfterReport'));
    const afterReportLog=await readFile(path.join(root,'state',`task-${afterReport.task_id}.jsonl`),'utf8');
    assert.ok(!afterReportLog.trim().split('\n').map(JSON.parse).some(e=>e.kind==='tool'));
    for(const marker of [file+'.input',file+'.outside']) await assert.rejects(readFile(marker),{code:'ENOENT'});
    console.log('PASS report-only continuation preserved the missing identity and later UI stopped before model or input');
    const first=await workTask('CASE:focusLoss\n'+usageSkill.brief,{ui_target:'arco',stop_on_error:true,
     attachments:[{name:'user.png',mediaType:'image/png',data:userImage}]});
    assert.equal((await finish(first)).status,'failed');
    const blocked=await until(()=>callbacks.find(row=>row.task_id===first.task_id));
    assert.match(blocked.result.error,/portal_ui_input:.*Feishu\.exe/i);
    for(const marker of [file+'.input',file+'.outside',path.join(workspace,'after-loss.txt')])
     await assert.rejects(readFile(marker),{code:'ENOENT'});
    await writeFile(path.join(root,'resume-request'),String(child.pid));
    await until(()=>readFile(path.join(root,'broker-foreground')).then(()=>true,()=>false));
    const ordinary=await call('portal_subagent_control',{task_id:first.task_id,action:'continue',message:'CASE:focusObserve 继续操作'});
    assert.equal((await finish(ordinary)).status,'failed');
    const noHandoff=await until(()=>callbacks.find(row=>row.task_id===ordinary.task_id));
    assert.match(noHandoff.result.error,/portal_screenshot:.*resume-client\.exe/i);
    for (const item of ['unauthorized-resume.png','after-unrequested-handoff.txt'])
     await assert.rejects(readFile(path.join(workspace,item)),{code:'ENOENT'});
    console.log('PASS ordinary continuation cannot acquire foreground or execute its queued write');
    const shotDirectory=path.join(workspace,'.screenshots');
    const savedShots=shotDirectory+'-before-preflight';
    const preserved=await rename(shotDirectory,savedShots).then(()=>true,error=>{if(error.code==='ENOENT') return false; throw error;});
    await writeFile(shotDirectory,'block the recovery capture directory',{flag:'wx'});
    const preflight=await userResume(ordinary.task_id);
    assert.equal((await finish(preflight)).status,'failed');
    const error=await until(()=>callbacks.find(row=>row.task_id===preflight.task_id));
    assert.match(error.result.error,/Failure: portal_screenshot:[\s\S]*\nunconfirmed_foreground$/);
    await rm(shotDirectory);
    if (preserved) await rename(savedShots,shotDirectory);
    const round=await userResume(preflight.task_id,true), end=await finish(round);
    assert.equal(end.status,'done',JSON.stringify(end));
    const events=(await readFile(path.join(root,'state',`task-${round.task_id}.jsonl`),'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.filter(e=>e.kind==='tool').map(e=>e.name),['portal_screenshot','portal_file_read','portal_ui_input']);
    assert.match(await readFile(file+'.input','utf8'),/^513 /m);
    await rm(file+'.input');
    await assert.rejects(readFile(file+'.outside'),{code:'ENOENT'});
    console.log('PASS Work Retry reacquired the recorded Arco window after Feishu interruption and clicked using only fresh evidence');
    const follow=await call('portal_subagent_control',{task_id:round.task_id,action:'continue',message:'CASE:focusHistory 只整理报告。'});
    assert.equal((await finish(follow)).status,'done');
    assert.ok(requests.some(r=>r.case==='focusHistory'));
    console.log('PASS resumed after a preflight error; later ordinary turn retained attachment and omitted stale screenshot');
   }
   for (const name of confirmed?['usageLegacy','usageOutside','usageStale','usageRead','usageUnseen','usageBounds','usageForeignKeys','usageObscured','usageConfirmed','usageFocus','usageEditor']:['usageSkill','usageOrdinary']) {
    const strict=name==='usageSkill'||name==='usageOutside';
    const brief=(strict||name==='usageLegacy')?usageSkill.brief:name==='usageOrdinary'?'按本轮派发的目标进行验证。':'请在 Arco 窗口点击保存，如果不能确认是 Arco 就停下来问我';
    const task=await workTask('CASE:'+name+'\n'+brief,{stop_on_error:strict,...(name==='usageOrdinary'&&{ui_target:'arco'})});
    const result=await finish(task);
    if (name==='usageEditor') {
     assert.equal(result.status,'done',JSON.stringify(result));
     assert.equal(await readFile(file+'.edit','utf8'),'ab\r\n');
    } else if (name==='usageConfirmed') {
     assert.equal(result.status,'done',JSON.stringify(result));
     const rows=(await readFile(file+'.input','utf8')).trim().split(/\r?\n/).map(row=>row.split(' ').map(Number));
     const clicks=rows.filter(([msg])=>msg===0x201);
     assert.equal(clicks.length,3);
     assert.ok(clicks.every(([, ,point])=>(point&65535)===112 && (point>>16)===50));
     assert.ok(rows.some(([msg])=>msg===0x203));
     assert.ok(rows.some(([msg,,point])=>msg===0x200 && (point&65535)===128));
     assert.ok(rows.some(([msg,key])=>msg===0x102 && key==='光'.charCodeAt(0)));
     assert.ok(rows.some(([msg,key])=>msg===0x100 && key===36));
     await assert.rejects(readFile(file+'.outside'),{code:'ENOENT'});
     await rm(file+'.input');
    } else if (name==='usageBounds') {
     assert.equal(result.status,'done',JSON.stringify(result));
     assert.equal(requests.filter(r=>r.case===name).length,6);
     const rows=(await readFile(file+'.input','utf8')).trim().split(/\r?\n/).map(row=>Number(row.split(' ')[0]));
     assert.equal(rows.filter(msg=>msg===0x201).length,1,'only the corrected click may be delivered');
     await rm(file+'.input');
     await assert.rejects(readFile(path.join(workspace,'after-uncertain-window.txt')),{code:'ENOENT'});
    } else if (['usageStale','usageUnseen'].includes(name)) {
     assert.equal(result.status,'done',JSON.stringify(result));
     assert.equal(requests.filter(r=>r.case===name).length,name==='usageUnseen'?3:4);
     for(const receiver of [file+'.input',file+'.outside',file+'.edit']) await assert.rejects(readFile(receiver),{code:'ENOENT'});
     await assert.rejects(readFile(path.join(workspace,'after-uncertain-window.txt')),{code:'ENOENT'});
    } else if (['usageSkill','usageOrdinary','usageLegacy'].includes(name)) {
     // Shell calls no longer end a UI task: they run sandboxed and cannot reach the window.
     assert.equal(result.status,'done',JSON.stringify(result));
     assert.equal(requests.filter(r=>r.case===name).length,2);
     for(const receiver of [file+'.input',file+'.outside',file+'.edit']) await assert.rejects(readFile(receiver),{code:'ENOENT'});
     for(const marker of ['click-marker.txt','after-uncertain-window.txt']) await rm(path.join(workspace,marker),{force:true});
    } else {
     assert.equal(result.status,'failed',JSON.stringify(result));
     const receipt=await until(()=>callbacks.find(row=>row.task_id===task.task_id));
     const reason=name==='usageOutside'?/portal_ui_input:.*落点 \(211, 986\) (?:不属于|不在)/:
      name==='usageRead'?/portal_file_read:.*unreadable-observation/s:
      name==='usageForeignKeys'?/portal_ui_input:.*不属于截图中的目标窗口/:
      name==='usageFocus'?/portal_ui_input:.*键盘焦点已变化/:/report_uncertain_window:.*截图中只有空白终端/;
     assert.match(receipt.result.error,reason);
     assert.match(receipt.result.error,name==='usageRead'?/请确认目标窗口后再继续，可以吗？/:/请在 Portal 事项中点“继续”按钮/);
     assert.match(receipt.summary,/wait for new user instructions before retrying/);
     assert.equal(requests.filter(r=>r.case===name).length,['usageOutside','usageFocus','usageRead','usageForeignKeys'].includes(name)?3:1);
     for(const receiver of [file+'.input',file+'.outside',file+'.edit']) await assert.rejects(readFile(receiver),{code:'ENOENT'});
     for(const marker of ['click-marker.txt','after-uncertain-window.txt'])
      await assert.rejects(readFile(path.join(workspace,marker)),{code:'ENOENT'});
    }
    console.log('PASS',name);
    if (name==='usageSkill') missingTargetTask=task.task_id;
    if (name==='usageOrdinary') {
     const continued=await call('portal_subagent_control',{task_id:task.task_id,action:'continue',message:'CASE:usageContinueUI 继续刚才的操作'});
     assert.equal((await finish(continued)).status,'failed');
     const blocked=await until(()=>callbacks.find(row=>row.task_id===continued.task_id));
     assert.match(blocked.result.error,/没有记录可核实的原 Arco 窗口/);
     assert.equal(requests.filter(r=>r.case==='usageContinueUI').length,0);
     const reportRound=await call('portal_subagent_control',{task_id:continued.task_id,action:'continue',message:'只整理报告。\nCASE:usageReport'});
     assert.equal((await finish(reportRound)).status,'done');
     assert.equal((await readFile(path.join(workspace,'usage-report.txt'),'utf8')).trim(),'report only');
     console.log('PASS continuing UI and switching to report only');
    }
   }
   await writeFile(file+'.close','');
   assert.equal((await closed)[0],0,output);
  } finally {
   if (window.exitCode===null) window.kill();
   await closed;
  }
 }
}
async function runFailurePolicyCases() {
 await writeFile(path.join(workspace,'wide.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAACJgAAAAWCAAAAACj0OsQAAAARklEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACALwO9JgABY68n0AAAAABJRU5ErkJggg==','base64'));
 await writeFile(path.join(workspace,'latest.png'),Buffer.from(latestImage,'base64'));
 // A missing file is an answer, not a tool failure; these reads fail for real.
 await writeFile(path.join(workspace,'unreadable-policy-file.txt'),Buffer.from([0xff,0xfe,0xfd]));
 await mkdir(path.join(workspace,'unreadable-observation.png'),{recursive:true});
 const capability=JSON.parse(await readFile(path.join(root,'.portal-work.json'),'utf8'));
 async function workTask(brief,options={}) {
  const response=await fetch(`http://127.0.0.1:${capability.port}/api/subagent/tasks`,{
   method:'POST',headers:{Authorization:`Bearer ${capability.token}`,'Content-Type':'application/json'},
   body:JSON.stringify({brief,workdir:workspace,scene_id:'subagent-test-scene',...options}),
  });
  assert.equal(response.status,200);
  return response.json();
 }
 // Screen-like noise defeats PNG compression (about 3.8 MB base64) yet re-encodes
 // as a same-size JPEG under 1 MiB: the case that exceeded a 2 MiB model gateway.
 const row=1280*3+1,raw=Buffer.alloc(row*900),noise=Buffer.alloc(1280*3);
 for(let y=0;y<900;y++){randomFillSync(noise);for(let x=0;x<1280*3;x++)raw[y*row+1+x]=(x*7+y*3)%200+noise[x]%8;}
 const chunk=(type,data)=>{const head=Buffer.alloc(4);head.writeUInt32BE(data.length);const crc=Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type),data])));return Buffer.concat([head,Buffer.from(type),data,crc]);};
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1280,0);ihdr.writeUInt32BE(900,4);ihdr[8]=8;ihdr[9]=2;
 await writeFile(path.join(workspace,'noisy.png'),Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));
 await run('readLarge');
 const projectSettings=path.join(workspace,'.pi','settings.json');
 await mkdir(path.dirname(projectSettings),{recursive:true});
 await writeFile(projectSettings,JSON.stringify({images:{autoResize:false}}),{flag:'wx'});
 try {
  await run('readLargeUnscaled');
  await run('readWideUnscaled');
  await writeFile(path.join(workspace,'invalid-large.png'),Buffer.alloc(1024*1024,42));
  const invalid=await workTask('CASE:badLarge',{stop_on_error:true});
  assert.equal((await finish(invalid)).status,'failed');
  const failure=await until(()=>callbacks.find(item=>item.task_id===invalid.task_id));
  assert.match(failure.result.error,/portal_file_read:.*压缩失败/);
  assert.equal(requests.filter(r=>r.case==='badLarge').length,1);
 } finally { await rm(projectSettings); }
 const images=await finish(await workTask('CASE:imageHistory',{
  attachments:[{name:'user.png',mediaType:'image/png',data:userImage}],
 }));
 assert.equal(images.result_head,'CASE_DONE:imageHistory',JSON.stringify(images));
 assert.equal(requests.filter(r=>r.case==='imageHistory').length,3);
 const devBrief=await readFile(new URL('./fixtures/work-dev-arco-brief.txt',import.meta.url),'utf8');
 const devTask=await workTask('CASE:workDev\n'+devBrief);
 assert.equal((await finish(devTask)).status,'failed');
 const devCallback=await until(()=>callbacks.find(item=>item.task_id===devTask.task_id));
 assert.equal(devCallback.result.status,'failed');
 assert.match(devCallback.result.error,/Last completed tool: none.*Failure: portal_file_read:.*unreadable-policy-file/s);
 assert.equal(requests.filter(r=>r.case==='workDev').length,1);
 await assert.rejects(readFile(path.join(workspace,'workDev-after-failure.txt')),{code:'ENOENT'});
 console.log('PASS workDev first failure reported and subsequent write skipped');
 if (windows) {
  const jobBrief=await readFile('tests/fixtures/work-job-arco-brief.txt','utf8');
  const job=await finish(await workTask('CASE:jobGuard\n'+jobBrief));
  const jobLedger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));
  assert.equal(jobLedger.tasks.find(row=>row.task_id===job.task_id)?.arco_ui_task,true);
  assert.equal(job.status,'done',JSON.stringify(job));
  assert.ok(requests.find(row=>row.case==='jobGuard')?.tools.includes('portal_ui_input'));
  const cards=path.join(root,'task-cards.cjs');
  await build({entryPoints:['desktop/main/portal/subagent-tasks.ts'],bundle:true,platform:'node',format:'cjs',outfile:cards});
  const {publicSceneTasks}=createRequire(import.meta.url)(cards);
  for (const name of ['cloudNested','reviewFile','reviewHeredoc']) {
   const finished=await finish(await workTask('CASE:'+name,{stop_on_error:true}));
   assert.equal(finished.status,'done',JSON.stringify(finished));
   assert.equal(finished.result_head,'CASE_DONE:'+name);
   assert.equal(requests.filter(r=>r.case===name).length,2);
   await assert.rejects(readFile(path.join(workspace,name+'-after-failure.txt')),{code:'ENOENT'});
   console.log('PASS',name);
  }
  for (const name of ['rejectBudget','guardedBudget']) {
   const budget=await workTask('CASE:'+name,{stop_on_error:true,...(name==='guardedBudget' && {ui_target:'arco'})});
   assert.equal((await finish(budget)).status,'failed');
   const receipt=await until(()=>callbacks.find(item=>item.task_id===budget.task_id));
   assert.match(receipt.result.error,/Failure: portal_exec: This command did not run\.[\s\S]*portal_exec 已连续 3 次在执行前被拒绝/);
   assert.doesNotMatch(receipt.result.error,/unconfirmed_foreground/);
   const ledger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));
   assert.equal(publicSceneTasks(ledger,new Set(['subagent-test-scene'])).find(t=>t.id===budget.task_id).windowRecovery,undefined);
   assert.equal(requests.filter(r=>r.case===name).length,5);
   console.log('PASS',name);
  }
  await run('autoPowerShell');
  // Replay tool call 117 with its original script and two synthetic screenshots in the task sandbox.
  const imageWidth=1315,imageHeight=700;
  const header=Buffer.from(ihdr);
  header.writeUInt32BE(imageWidth,0);header.writeUInt32BE(imageHeight,4);header[9]=0;
  const screenshotDir=path.join(workspace,'.screenshots');
  await mkdir(screenshotDir,{recursive:true});
  for (const [file,x] of [['r4_before_leave_full',940],['r4_reopened2',950]]) {
   const pixels=Buffer.alloc((imageWidth+1)*imageHeight);
   for (let y=420;y<520;y++) {
    const start=y*(imageWidth+1)+1+x;
    pixels.fill(232,start,start+300);
   }
   await writeFile(path.join(screenshotDir,file+'.png'),Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0)),
   ]));
  }
  const replay=await finish(await workTask('CASE:cardBoxReplay',{ui_target:'arco',stop_on_error:true}));
  assert.equal(replay.result_head,'CASE_DONE:cardBoxReplay',JSON.stringify(replay));
  assert.equal(requests.filter(row=>row.case==='cardBoxReplay').length,2);
  console.log('PASS original CardBox call on first attempt inside the guarded task sandbox');
  for (const [name,error,summary] of [
   ['conditionalExit',/Last completed tool: none\. Failure: portal_exec:/,/（退出码 1）/],
   ['cloudDirect',/Last completed tool: portal_exec .*Failure: portal_exec:/s,/（退出码 23）：cloud-drive stderr 上一个成功工具：portal_exec/],
   ['cloudWriteError',/Last completed tool: none\. Failure: portal_exec:/,/（退出码 7）：open file : access denied$/],
   ['reviewParse',/Last completed tool: none\. Failure: portal_exec:/,/（退出码 1）：\S/],
   ['troublePillow',/Last completed tool: portal_file_read .*Failure: portal_exec:[\s\S]*ModuleNotFoundError: No module named 'PIL'/,
    /（退出码 1）：ModuleNotFoundError: No module named 'PIL' 上一个成功工具：portal_file_read/],
  ]) {
   const task=await workTask('CASE:'+name,{stop_on_error:true});
   assert.equal((await finish(task)).status,'failed');
   const receipt=await until(()=>callbacks.find(item=>item.task_id===task.task_id));
   assert.equal(receipt.result.status,'failed');
   assert.match(receipt.summary,/wait for new user instructions before retrying/);
   assert.match(receipt.result.error,error);
   const ledger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));
   const card=publicSceneTasks(ledger,new Set(['subagent-test-scene'])).find(row=>row.id===task.task_id);
   assert.match(card.error,summary);
   if (name==='reviewParse') {
    assert.doesNotMatch(ledger.tasks.find(row=>row.task_id===task.task_id).error,/\uFFFD/);
    assert.doesNotMatch(card.error,/PowerShell：/);
   }
   assert.equal(requests.filter(r=>r.case===name).length,1);
   await assert.rejects(readFile(path.join(workspace,name+'-after-failure.txt')),{code:'ENOENT'});
   console.log('PASS',name);
  }
  await mkdir(path.join(workspace,'tools'),{recursive:true});
  await writeFile(path.join(workspace,'tools/activate.ps1'),'param([int]$ProcId)\nWrite-Output "ACTIVATED $ProcId"');
  assert.equal((await finish(await workTask('CASE:reviewExamples',{stop_on_error:true}))).status,'done');
  assert.equal(requests.filter(r=>r.case==='reviewExamples').length,2);
  console.log('PASS reviewExamples');
 }
 for (const [name,options,count,error] of [
  ['strictBatch',{stop_on_error:'true'},1,/Failure: portal_file_read:.*unreadable-policy-file/s],
  ['workBrief',{},1,/unreadable-policy-file/],
  ['workFlag',{stop_on_error:true},1,/unreadable-policy-file/],
  ['strictSize',{brief:'CASE:strictSize。遇413或执行错误立即停止，不重试。'},3,/Failure: HTTP 413/],
 ]) {
  const task=name.startsWith('work')
   ? await workTask('CASE:'+name+(name==='workBrief'?'。读取文件，遇到错误立即停止并报告。':''),options)
   : await spawnCase(name,{},options);
  const finished=await finish(task);
  assert.equal(finished.status,'failed',JSON.stringify(finished));
  const receipt=await until(()=>callbacks.find(item=>item.task_id===task.task_id));
  assert.equal(receipt.result.status,'failed');
  assert.match(receipt.result.error,/Last completed tool: portal_file_read/);
  assert.match(receipt.result.error,error);
  assert.equal(requests.filter(r=>r.case===name).length,count);
  await assert.rejects(readFile(path.join(workspace,name+'-after-failure.txt')),{code:'ENOENT'});
  console.log('PASS',name);
 }
 await assert.rejects(spawnCase('badFlag',{},{stop_on_error:'sometimes'}),/stop_on_error must be a boolean/);
 const ordinary=await finish(await spawnCase('normalBatch',{},{stop_on_error:'false'}));
 assert.equal(ordinary.status,'done');
 assert.equal(await readFile(path.join(workspace,'normalBatch-after-failure.txt'),'utf8'),'unexpected');
 await run('compactionSeed');
 compactionProbe=[];
 try {
  const resumed=await finish(await spawnCase('strictCompaction',{},{session:'compactionSeed',stop_on_error:true}));
  assert.equal(resumed.status,'failed');
  const callback=await until(()=>callbacks.find(item=>item.task_id===resumed.task_id));
  assert.match(callback.result.error,/Last completed tool: none.*Failure: HTTP 413/);
  assert.deepEqual(compactionProbe,['compaction']);
 } finally { compactionProbe=undefined; }
 console.log('PASS strict preflight compaction');
 if (process.argv.includes('--screen-capture')) {
  const capture=await finish(await workTask('CASE:troubleCapture',{stop_on_error:true}));
  assert.equal(capture.result_head,'CASE_DONE:troubleCapture');
  assert.equal(requests.filter(r=>r.case==='troubleCapture').length,3);
  console.log('PASS troubleCapture');
  if (windows) {
   await writeFile(path.join(workspace,'measurements_round5.md'),'358x211');
   await writeFile(path.join(workspace,'manifest.json'),'{"round":4}');
   const archived=await workTask('CASE:archiveRound',{ui_target:'arco',stop_on_error:true});
   const published=await finish(archived);
   assert.equal(published.status,'done',JSON.stringify(published));
   const folder=path.join(workspace,'work-deliveries',archived.task_id);
   const manifest=JSON.parse(await readFile(path.join(folder,'manifest.json'),'utf8'));
   assert.equal(manifest.task_id,archived.task_id);
   assert.equal(await readFile(path.join(folder,'measurements_round5.md'),'utf8'),'358x211');
   assert.equal(await readFile(path.join(folder,'previous-manifest.json'),'utf8'),'{"round":4}');
   for(const filename of ['after-archive-shell.txt','archive_manifest_round4.json']) {
    await assert.rejects(readFile(path.join(workspace,filename)),{code:'ENOENT'});
   }
   const missing=await workTask('CASE:archiveMissing',{ui_target:'arco',stop_on_error:true});
   assert.equal((await finish(missing)).status,'failed');
   const failure=await until(()=>callbacks.find(row=>row.task_id===missing.task_id));
   assert.match(failure.result.error,/portal_archive_deliverables:.*missing-evidence\.png/);
   await assert.rejects(readFile(path.join(workspace,'after-missing-evidence.txt')),{code:'ENOENT'});
   console.log('PASS December 9 archive command had no side effects, published current manifest, stopped on missing evidence');
   await verifyForeground(workTask, capability);
   const configText=await readFile(configFile,'utf8');
   const cfg=parse(configText);
   const catalogPath=path.join(root,'state','pi','agent','models.json');
   const catalog=JSON.parse(await readFile(catalogPath,'utf8'));
   // Preserve the pinned catalog's text-only model capabilities and keep all traffic local.
   catalog.providers.groq={baseUrl:cfg.subagent.model.base_url,apiKey:'fixture-model-key'};
   await writeFile(catalogPath,JSON.stringify(catalog));
   cfg.subagent.model={provider:'groq',model:'llama-3.3-70b-versatile',api_key:'fixture-model-key'};
   await writeFile(configFile,stringify(cfg));
   try {
    const task=await workTask('CASE:usageTextOnly\n'+usageSkill.brief,{ui_target:'arco'});
    assert.equal((await finish(task)).status,'failed');
    const receipt=await until(()=>callbacks.find(row=>row.task_id===task.task_id));
    assert.match(receipt.result.error,/当前执行模型不支持读取截图/);
    assert.match(receipt.summary,/wait for new user instructions before retrying/);
    assert.equal(requests.filter(row=>row.case==='usageTextOnly').length,0);
    const log=await readFile(path.join(root,'state',`task-${task.task_id}.jsonl`),'utf8');
    assert.ok(!log.trim().split('\n').map(JSON.parse).some(row=>row.kind==='tool'));
    await assert.rejects(readFile(path.join(workspace,'after-uncertain-window.txt')),{code:'ENOENT'});
    console.log('PASS usageTextOnly stopped before inference and all tools');
   } finally { await writeFile(configFile,configText); }
  }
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
 if (windows && process.argv.includes('--screen-capture') && failurePolicyOnly) {
  const exe=path.join(root,'resume-client.exe');
  execFileSync(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
   ['/nologo','/target:winexe','/out:'+exe,'/r:System.Windows.Forms.dll','/r:System.Drawing.dll',
    fileURLToPath(new URL('../heart-portal/portal/tests/fixtures/WindowHandoff.cs',import.meta.url))],{windowsHide:true});
  await cp(exe,path.join(root,'Feishu.exe'));
  // Older ledgers only retained a short headline; the UI instruction was later in the original brief.
  const legacyBrief='CASE:legacyRetry '+ '项目验收说明。'.repeat(35) + '请在 Arco 窗口点击保存';
  const state=path.join(root,'state');
  await mkdir(state,{recursive:true});
  const legacyRows=['sub_legacy_retry','sub_legacy_being_retry'].map(task_id=>({task_id,status:'failed',
   scene_id:'subagent-test-scene',session:task_id,workdir:workspace,created_ms:Date.now(),ended_ms:Date.now(),
   brief_head:legacyBrief.slice(0,65)}));
  await writeFile(path.join(state,'ledger.json'),JSON.stringify({tasks:legacyRows}));
  for(const {task_id} of legacyRows) await writeFile(path.join(state,'task-'+task_id+'.jsonl'),JSON.stringify({kind:'started',input:legacyBrief})+'\n');
  resumeClient=spawn(exe,['broker'],{cwd:root});
  process.env.HEART_PORTAL_DESKTOP_PID=String(resumeClient.pid);
 }
 await start();
 const tools=await rpc('tools/list',{});assert(tools.tools.some(t=>t.name==='portal_subagent_spawn'));
 assert(!tools.tools.some(t=>t.name==='portal_subagent_wait'), 'callback-connected desktop chats dispatch asynchronously');
 const status=await call('portal_subagent_status');assert(status.command_resolved);assert(!JSON.stringify(status).includes('fixture-model-key'));
 if (failurePolicyOnly) {
 await runFailurePolicyCases();
 await start('read-only');await run('reviewReadOnly');
 } else if (budgetOnly) {
 await runBudgetCases();
 } else {
 await runFailurePolicyCases();
 await run('fileTools');
 const clipped=await finish(await spawnCase('clippedWrite',{},{stop_on_error:true}));
 assert.equal(clipped.status,'done');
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
 await assert.rejects(readFile(path.join(workspace,'incomplete.md')),{code:'ENOENT'});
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
 const fixtureModule=path.join(root,'gateway-transport.mjs');
 await writeFile(fixtureModule,fixtureTransport);
 const fixtureRunner=path.join(root,'gateway-runner.mjs');
 await writeFile(fixtureRunner,(await readFile('heart-portal/portal/src/subagent/pi_request_budget.mjs','utf8'))+'\n'+
  (await readFile('heart-portal/portal/src/subagent/pi_task.mjs','utf8')));
 const worker=spawn(path.join(sharedRuntime,runtimeManifest.node.path),['--import',
  pathToFileURL(fixtureModule).href,'--input-type=module','-e',
  "import { pathToFileURL } from 'node:url'; await import(pathToFileURL(process.env.PORTAL_TASK_RUNNER).href);",
  path.join(sharedRuntime,runtimeManifest.pi.path)],
  {env:{...process.env,PI_CODING_AGENT_DIR:gatewayAgent,PORTAL_TASK_RUNNER:fixtureRunner},timeout:30000,stdio:['pipe','pipe','pipe']});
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
 const live=await spawnCase('live',{},{stop_on_error:true});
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
 await start('read-only');await run('reviewReadOnly');await runWebCases();
 const legacyConfig=parse(await readFile(configFile,'utf8'));legacyConfig.subagent.inherit_model=false;await writeFile(configFile,stringify(legacyConfig));
 await start('full-access');await runWebCases();
 }
 assert(requests.every(r=>r.authorized));assert(requests.every(r=>r.model!=='must-be-ignored'));
 assert(requests.every(r=>!r.tools?.includes('bash')),'All tasks must use Portal tools, including full access');
 const ledger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));assert(ledger.tasks.every(t=>t.brief_head.startsWith('CASE:autonomous')?t.scene_id==null:t.scene_id===(/CASE:(historyIsolated|otherScene)/.test(t.brief_head)?'isolated-scene':'subagent-test-scene')));report.ledger=ledger.tasks.map(({task_id,status,scene_id,brief_head,turns})=>({task_id,status,scene_id,brief_head,turns}));
 report.status='passed';
} catch(error){report.status='failed';report.error=String(error);report.diagnostics=diagnostics;throw error;}
finally{
 for(const app of [foreignWindow,resumeClient]) if(app && app.exitCode===null && app.signalCode===null){const exited=once(app,'exit');app.kill();await exited;}
 homeWeb.close();
 if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}
 for(const response of held)response.destroy();for(const s of wss.clients)s.terminate();wss.close();server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});
 await mkdir('test-results/subagent',{recursive:true});await writeFile('test-results/subagent/native-results.json',JSON.stringify(report,null,2));
}
