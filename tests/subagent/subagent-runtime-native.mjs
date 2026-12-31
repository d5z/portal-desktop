// Real Portal + pinned Pi + bundled interpreters; deterministic local model service.
// Never sends fixtures or credentials to a production model.
import assert from 'node:assert/strict';
import { computerModelStep, runComputerCases } from './subagent-computer.mjs';
import {runCompactionCases} from './subagent-compaction.mjs';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {WebSocketServer} from 'ws';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {constants} from 'node:fs';
import {cp,mkdtemp,mkdir,readFile,readdir,realpath,rename,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse,stringify} from 'smol-toml';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'subagent-native-')));
const modelModule=path.join(root,'model-settings.cjs');
await build({stdin:{contents:`export * from './desktop/main/subagent/setup';
export {SubagentModelNetwork} from './desktop/main/subagent/network';
export {copyWorkspace, setManagedWorkspace} from './desktop/main/portal/workspace';`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'cjs',outfile:modelModule});
const {saveSubagentPreferences,syncSubagentModel,readSubagentConfig,copyWorkspace,setManagedWorkspace,SubagentModelNetwork}=createRequire(import.meta.url)(modelModule);
const webModule=path.join(root,'home-web.cjs');
await build({
 stdin:{contents:`export { HomeClient } from './desktop/main/home/client';
 export { ClientCommandServer } from './desktop/main/portal/client-server';
 export { ClientCapabilityRuntime } from './desktop/main/capabilities/runtime';
 export { authorizeCapability } from './desktop/main/capabilities/policy';
 export { ToolApproval } from './desktop/main/chat/tool-approval';
 export { ResourceAccess } from './desktop/main/portal/resource-access';
 export { WorkProjects } from './desktop/main/work/projects';
 export { PortalComputer } from './desktop/main/computer/capability';
 export { HomeWebTools } from './desktop/main/home/web-tools';`,resolveDir:process.cwd()},
 define:{PORTAL_DESKTOP_HOME_DEV:'true'},bundle:true,platform:'node',format:'cjs',outfile:webModule,
});
const {HomeClient,HomeWebTools,ClientCommandServer,ClientCapabilityRuntime,PortalComputer,authorizeCapability,ToolApproval,ResourceAccess,WorkProjects}=createRequire(import.meta.url)(webModule);
const defaultWorkDirectoryOnly=process.argv.includes('--work-default-directory');
let workNetwork, openWorkNetwork;
if (defaultWorkDirectoryOnly) {
 const workModule=path.join(root,'work-network.cjs');
 await build({stdin:{contents:`export { WorkNetwork } from './desktop/main/work/network';
 export { publicSceneTasks } from './desktop/main/subagent/tasks';
 export { readSubagentActivity } from './desktop/main/subagent/activity';
 export { subagentModelGroups } from './desktop/main/work/model-selection';`,resolveDir:process.cwd()},bundle:true,platform:'node',target:'node22',format:'cjs',outfile:workModule});
 const {WorkNetwork,publicSceneTasks,readSubagentActivity,subagentModelGroups}=createRequire(import.meta.url)(workModule);
 openWorkNetwork=()=>{
  const endpoint=desktopEndpoint;
  const scene='subagent-test-scene';
  const network=new WorkNetwork(()=> 'beings://desktop/',()=>({directory:root,workspace,endpoint,pid:child.pid}));
  network.sceneIds=()=>[scene];
  network.subagentModels=async()=>subagentModelGroups(await readSubagentConfig(root,{endpoint,portalConfigPath:configFile}),['hosted-a','hosted-b']);
  network.readTasks=async()=>({endpoint,subagentReady:true,tasks:publicSceneTasks(
   JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8').catch(error=>{
    if(error.code==='ENOENT')return '{"tasks":[]}';throw error;
   })),new Set([scene]))});
  network.readDetails=async(_endpoint,ids)=>Promise.all(ids.map(taskId=>readSubagentActivity(path.join(root,'state'),taskId)));
  return network;
 };
}
let workspace=path.join(root,'中文 workspace');await mkdir(workspace);
const configFile=path.join(root,'portal.toml');
const windows=process.platform==='win32';
// Rust canonicalizes Windows paths with the extended-length prefix.
const assertSamePath=(actual,expected)=>assert.equal(path.toNamespacedPath(actual),path.toNamespacedPath(expected));
const compactionOnly=process.argv.includes('--compaction-only');
const computerOnly=process.argv.includes('--computer-only');
let compactionModel;
const budgetOnly=process.argv.includes('--budget-only');
const executionPolicyOnly=process.argv.includes('--execution-policy-only');
const windowsRestartOnly=process.argv.includes('--windows-restart');
let activeSubmission;
const fullSuite=!windowsRestartOnly&&!defaultWorkDirectoryOnly&&!budgetOnly&&!compactionOnly&&!computerOnly&&!executionPolicyOnly;
const binary=path.resolve(process.env.PORTAL_SUBAGENT_BINARY|| (windows ? 'resources/heart-portal.exe' : 'resources/heart-portal'));
const sourceRuntime=process.env.PORTAL_SUBAGENT_RUNTIME||path.join(path.dirname(binary),'portal-runtime');
const runtimeManifest=JSON.parse(await readFile(path.join(sourceRuntime,'runtime.json'),'utf8'));
const sharedRuntime=path.join(root,'portal-runtimes',runtimeManifest.id);
await mkdir(path.dirname(sharedRuntime),{recursive:true});
await cp(sourceRuntime,sharedRuntime,{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE});
let child,relay,seq=0,diagnostics='',generation=0,webToolsAvailable=false,denyWebExchange=false,inheritModel=true,permissionMode;
let releaseWorkDirectory, workDirectoryGate;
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
const quote=s=>"'"+s.replaceAll("'",windows?"''":"'\\''")+"'";
const script=(command,options={})=>({command,shell:windows?'powershell':'default',...options});
const chain=windows?'; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ':' && ';
// Write via Portal directly, then reopen from Pi in the same workspace.
const writeSheet=[
 "import os,sys,xlsxwriter",
 "assert 'portal-runtime' in sys.executable",
 "book=xlsxwriter.Workbook('audit.xlsx')",
 "book.add_worksheet('Orders').write_column('A1',[7,3,2])",
 "book.close()",
 "print(os.path.getsize('audit.xlsx'))",
].join('; ');
const readSheet=[
 "import openpyxl",
 "sheet=openpyxl.load_workbook('audit.xlsx',read_only=True)['Orders']",
 "total=sum(row[0] for row in sheet.values)",
].join('; ');
const python=`import json,pathlib,sys,sqlite3,zipfile; assert 'portal-runtime' in sys.executable; p=pathlib.Path('python-结果.json'); p.write_text(json.dumps({'sum':total,'text':'你好','python':sys.executable},ensure_ascii=False),encoding='utf-8'); db=sqlite3.connect('task.sqlite'); db.execute('create table t(v integer)'); db.execute('insert into t values(?)',(total,)); db.commit(); z=zipfile.ZipFile('task.zip','w'); z.write(p); z.close(); print('PYTHON_TASK_OK')`;
const node=`const fs=require('node:fs');if(!process.execPath.includes('portal-runtime'))throw Error('HOST_NODE');const d=JSON.parse(fs.readFileSync('python-结果.json','utf8'));if(d.sum!==12||d.text!=='你好')throw Error('BAD_DATA');d.node=process.execPath;fs.writeFileSync('node-result.json',JSON.stringify(d));console.log('NODE_TASK_OK')`;
const sampleText='MATCH 甲\nMATCH 乙\nend';
const manual='# 北馆导览\n[场馆视频](tour.mp4)\n联系方式';
const readDocument=[
 ['portal_file_write',{path:'manual.md',content:manual}],
 ['portal_file_write',{path:'draft.txt',content:'已保存的中间结果'}],
 ['portal_file_read',{path:'manual.md'}],
];
const readHeading=[['portal_file_read',{path:'manual.md',offset:0,limit:1}]];
let archiveReply,archiveWorkdir;
const archiveReads=[];
const reworkQuestions={
 reworkDetails:'报告标题和日期都要改吗？',
 reworkPath:"Please provide the missing path. I haven't changed any files.",
};
const revisedPlan={description:'给北馆志愿者',specification:'更新会场安排',acceptanceCriteria:['写明日期','保留文件名']};
const loopEdit=old_text=>['portal_file_edit',{path:'loop.txt',old_text,new_text:'verified'}];
const steps={
 readKnown:readDocument,readUnknown:readDocument,
 readKnownSlice:readHeading,readUnknownSlice:readHeading,
 repeatedEdit:Array(4).fill(loopEdit('private-needle')),
 correctedEdit:[
  loopEdit('private-needle'),loopEdit('private-needle'),loopEdit('another-needle'),loopEdit('another-needle'),
  ['portal_file_read',{path:'loop.txt'}],loopEdit('another-needle'),loopEdit('another-needle'),loopEdit('draft'),
 ],
 workDirectoryA:[['portal_file_write',{path:'report.txt',content:'Independent work A'}]],
 workDirectoryB:[['portal_file_write',{path:'report.txt',content:'Independent work B'}]],
 workDirectoryProject:[['portal_file_write',{path:'report.txt',content:'Work in a project without a folder'}]],
 workDirectoryRework:[['portal_file_write',{path:'revised.txt',content:'Revised in the original directory'}]],
 workDirectoryUpdate:[['portal_file_edit',{path:'report.txt',old_text:'Independent work B',new_text:'Revised work B'}]],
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
 python:[['portal_exec',script(`pnpm --version${chain}python3 -c ${quote(readSheet+'; '+python)}`,{timeout_secs:120})]],
 node:[['portal_exec',script(`node -e ${quote(node)}`)]],
 readImage:[['portal_file_read',{path:'wide.png'}]],
 imageHistory:[['portal_file_read',{path:'wide.png'}],['portal_file_read',{path:'wide.png'}]],
 files:[
  ['portal_file_write',{path:'edit.txt',content:'before 你好'}],
  ['portal_file_edit',{path:'edit.txt',edits:[{old_text:'before',new_text:'after'}]}],
  ['portal_file_read',{path:'edit.txt'}],
  ['portal_file_manage',{action:'mkdir',path:'empty-folder',operations:[],destination:'',expected_sha256:''}],
 ],
 denied:[['portal_file_write',{path:'denied.txt',content:'must not be written'}]],
 allowed:[['portal_file_write',{path:'allowed.txt',content:'approved'}]],
 budget:[['portal_file_write',{path:'budget.txt',content:'first turn'}],['portal_file_edit',{path:'budget.txt',edits:[{old_text:'first turn',new_text:'second turn'}]}]],
 output:[['portal_exec',script(`node -e ${quote("process.stdout.write('START'+'x'.repeat(30000)+'END')")}`)]],
 // An explicit CMD exit preserves the missing command's errorlevel (9009).
 commandFailure:[['portal_exec',{command:windows?'portal-test-missing-executable & exit /b':'portal-test-missing-executable'}]],
 modelTool:[['portal_exec',script(`node -e ${quote('setTimeout(() => console.log("tool finished"), 2500)')}`,{timeout_secs:10})]],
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
  if(windowsRestartOnly && d.verb==='chat-active'){
   assert.equal(d.sceneId,'subagent-test-scene');
   assert.equal(d.args,activeSubmission);
   res.end(JSON.stringify({text:'active'}));return;
  }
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
  if(compactionModel)return compactionModel(d,res);
  const promptIndex=d.messages.findLastIndex(message=>message.role==='user'&&/CASE:[A-Za-z]+/.test(JSON.stringify(message.content)));
  const name=JSON.stringify(d.messages[promptIndex]?.content||'').match(/CASE:([A-Za-z]+)/)?.[1]||'unknown';
  const currentMessages=d.messages.slice(promptIndex+1);
  if(defaultWorkDirectoryOnly && promptIndex >= 0)
   assert.doesNotMatch(JSON.stringify(d.messages[promptIndex].content),/WORK_(?:REVIEW|DELIVERED|NEEDS_INPUT|PROGRESS)|任务：CASE:/);
  if(name==='unknown'){res.setHeader('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');return;}
  if(name==='workDirectoryA' && workDirectoryGate) await workDirectoryGate;
  if(defaultWorkDirectoryOnly && ['reworkDetails','reworkPath','workDirectoryUpdate'].includes(name)){
   // Check only the new user message. Earlier requirements remain in Pi's session history.
   const prompt=JSON.stringify(d.messages[promptIndex].content);
   for(const field of ['CASE:workDirectoryB',revisedPlan.description,revisedPlan.specification,...revisedPlan.acceptanceCriteria])
    assert.equal(prompt.split(field).length-1,name==='reworkDetails'?1:0,name+' '+field);
  }
  if(name==='workDirectoryUpdate'){
   const history=d.messages.slice(0,promptIndex).filter(message=>message.role==='assistant');
   for(const previous of ['[交付文件](report.txt)',...Object.values(reworkQuestions)])
    assert.ok(history.some(message=>JSON.stringify(message.content).includes(previous)),previous);
  }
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
   assert.doesNotMatch(system,/In the desktop task environment|pnpm.*openpyxl.*pypdf/);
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
  if(name==='forbidden'){res.writeHead(403,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'403 model access denied',type:'permission_error'}}));return;}
  if(name==='auth'){res.writeHead(401,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'401 fixture authorization failure',type:'authentication_error'}}));return;}
  if(windowsRestartOnly&&name.startsWith('heldRestart')){
   held.push(res);return;
  }
  if(['cancel','timeout','orchestrationInterrupted','discoveryCancel',...capacityCases].includes(name)){
   if(name==='cancel'||name==='orchestrationInterrupted'){
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const content=name==='cancel'?'Partial progress before cancellation':'已检查 3 个文件，尚未写入。';
    res.write('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content}}]})+'\n\n');
   }
   if(name==='orchestrationInterrupted') res.once('close',()=>{interruptedModelClosed=true;});
   held.push(res);return;
  }
  const results=currentMessages.filter(m=>m.role==='tool');const index=results.length;
  let batch;
  let step=computerModelStep(name,d.tools??[],results,currentMessages)??steps[name]?.[index];
  if(steps[name]===readDocument && index===readDocument.length){
   assert.ok(results.at(-1).content.includes(manual));
   const known=name==='readKnown';
   res.writeHead(413,{'Content-Type':known?'application/json':'text/plain','x-should-retry':'true'});
   res.end(known?JSON.stringify({error:{message:'manual.md exceeds 3 MiB',object:'manual.md',limit_bytes:3145728}}):'Request Entity Too Large');
   return;
  }
  if(steps[name]===readHeading){
   assert.match(JSON.stringify(d.messages[promptIndex].content),/只读取第一行/);
   if(index) {
    assert.match(results[0].content,/北馆导览/);
    assert.doesNotMatch(results[0].content,/tour\.mp4|联系方式/);
   }
  }
  let archiveAnswer;
  if(name==='archiveWorker'||name==='archiveConsumer'){
   const prompt=d.messages[promptIndex].content.map(block=>block.text).join("\n");
   const reviewing=prompt.includes('检查文件');
   if(!reviewing && name==='archiveWorker') {
    if(archiveReply==='output-folder'){
     const folder=JSON.parse(prompt.split('本轮交付目录：').at(-1).split('\n')[0]);
     assert.ok(path.isAbsolute(folder) && folder.startsWith(path.join(root,'work-projects','outputs')+path.sep));
     const file=path.join(folder,'agenda.txt');
     if(!index) step=['portal_file_write',{path:file+'.part',content:'CONFIRMED'}];
     else {
      assert.equal(await readFile(file+'.part','utf8'),'CONFIRMED');
      archiveAnswer='本轮交付：[议程](<'+file+'>)。';
     }
    } else archiveAnswer=archiveReply;
   }
   else {
    const file=prompt.split('\n').find(line=>line.endsWith('agenda.txt')&&line.includes('deliveries'));
    assert.ok(file,prompt);
    assert.ok(!prompt.includes('attendance.csv'));
    if(!index){
     if(reviewing)await writeFile(path.join(archiveWorkdir,'agenda.txt'),'CHANGED');
     step=['portal_file_read',{path:file}];
    } else {
     assert.match(results[0].content,/CONFIRMED/);
     archiveReads.push(file);
     archiveAnswer='已核对';
    }
   }
  }
  if(name==='computerParallelScreenshot'&&!index) batch=[step,['portal_file_list',{}]];
  if(name==='crashForeground'||name==='crashBackground'){
   if(!index)step=['portal_exec',script('node crash-probe.cjs '+name,{background:name==='crashBackground'})];
   else if(name==='crashBackground')step=['portal_process',{action:'poll',session_id:JSON.parse(results[0].content).session_id,timeout_ms:30000}];
  }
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
  if(name==='modelIdle' && !index){
   chunk({role:'assistant',content:'Reading project instructions before answering'});
   step=['portal_file_read',{path:'AGENTS.md'}];
  }else if(name==='modelIdle'){
   assert.match(results[0].content,/fixture project instructions/);
   chunk({role:'assistant',content:'Partial output before model stalled'});
   const keepalive=setInterval(()=>res.write(': keepalive\n\n'),200);
   res.once('close',()=>clearInterval(keepalive));
   held.push(res);return;
  }
  if(name==='modelProgress'){
   for(let i=0;i<4;i++){
    chunk({role:'assistant',reasoning_content:`reasoning ${i}`});
    await new Promise(resolve=>setTimeout(resolve,650));
   }
  }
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
  else if(archiveAnswer){chunk({role:'assistant',content:archiveAnswer});chunk({},'stop');}
  else if(reworkQuestions[name]){
   const choices=name==='reworkDetails'?'\nA. 将报告改成 Revised work B\nB. 只改日期\nWORK_NEEDS_INPUT':'';
   chunk({role:'assistant',content:reworkQuestions[name]+choices});chunk({},'stop');
  }
  else {chunk({role:'assistant',content:name.startsWith('workDirectory')?'[交付文件]('+(name==='workDirectoryRework'?'revised.txt':'report.txt')+')':name==='webDenied'?loginHint:name==='deliveryRejected'?completeResult:name==='complexPipeline'?results.at(-1).content:'CASE_DONE:'+name});chunk({},'stop');}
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
const desktopEndpoint='http://127.0.0.1:'+port+'/fixture';
const registration=path.join(root,'client.json');
const workApproval=new ToolApproval(()=>permissionMode,async ({tool,workspace})=>
 ['portal_file_write','portal_file_edit','portal_file_read'].includes(tool) &&
 path.toNamespacedPath(workspace).startsWith(path.toNamespacedPath(root)+path.sep));
const clientServer=defaultWorkDirectoryOnly ? new ClientCommandServer(registration,()=>desktopEndpoint,{
 'workdir-check':({endpoint,args})=>workNetwork.checkWorkdir(endpoint,args),
 'security-approve':(request,signal)=>workApproval.request(request,signal),
 'home-web':(request,signal)=>homeWeb.execute(request.args,signal),
}):undefined;
if(clientServer) await clientServer.start();
else await writeFile(registration,JSON.stringify({port,token:'test-approval'}));
const until=async(fn,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out: '+diagnostics.slice(-5000));};
const rpc=(method,params,meta)=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timed out '+method));},20000);pending.set(id,{resolve,reject,timer});relay.send(JSON.stringify({jsonrpc:'2.0',id,method,params,meta}));});
const call=async(name,args={},scene='subagent-test-scene')=>{const r=await rpc('tools/call',{name,arguments:args,_meta:{scene_id:scene}});assert.notEqual(r.isError,true,JSON.stringify(r));return JSON.parse(r.content[0].text);};
async function stopPortal(signal='SIGTERM'){
 if(!child||child.exitCode!==null||child.signalCode!==null)return;
 const done=once(child,'exit');
 assert(child.kill(signal),'Portal did not receive '+signal);
 await done;
 child=undefined;
}
const restartSubject=windowsRestartOnly?createHash('sha256').update(root).digest('hex'):undefined;
async function start(mode=defaultWorkDirectoryOnly?'supervised':'full-access',signal='SIGTERM',probeCommand){
 await stopPortal(signal);
 const previous=generation;
 const cfg=parse(await readFile(configFile,'utf8')); cfg.security.permission_mode=mode;
 if(probeCommand) Object.assign(cfg.subagent,{command:probeCommand,inherit_model:false,state_dir:path.join(root,'probe-state')});
 await writeFile(configFile,stringify(cfg));
 permissionMode=mode;inheritModel=cfg.subagent.inherit_model;
 const env={...process.env,...(windows?{}:{PATH:'/usr/bin:/bin'}),RUST_LOG:'info',HEART_PORTAL_CLIENT_MANAGED:'1',HEART_PORTAL_RUNTIME_DIR:sharedRuntime,HEART_PORTAL_SUPERVISED:'1',HEART_PORTAL_READY_FILE:path.join(root,'.portal-ready.json'),HEART_PORTAL_READY_NONCE:'work-test',HEART_PORTAL_CLIENT_FILE:path.join(root,'client.json')};
 if(probeCommand){
  delete env.HEART_PORTAL_CLIENT_FILE;
  delete env.HEART_PORTAL_PERMISSION_SUBJECT;
 }else if(restartSubject)env.HEART_PORTAL_PERMISSION_SUBJECT=restartSubject;
 const launched=Date.now();
 child=spawn(binary,['--config',configFile,'--connect',`http://127.0.0.1:${port}/fixture/?token=local-subagent-test`],{env,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{diagnostics=(diagnostics+b).slice(-15000);});
 await until(()=>generation>previous);
 return launched;
}
const webPrompts={webSearch:'帮我找 Rust 官方的异步编程文档',webRead:'读一下 https://doc.rust-lang.org/book/ 并概述它的内容',webUnavailable:'帮我查找 Rust 官方文档',webDenied:'帮我查找 Rust 官方文档'};
const spawnCase=async(name,budget={},overrides={},scene)=>call('portal_subagent_spawn',{brief:`CASE:${name} ${webPrompts[name]??'synthetic native test'}`,session:['webLongRead','webReadResume'].includes(name)?'web-research':name,...(inheritModel?{model:'must-be-ignored'}:{}),...(name==='files'?{thinking:'high'}:{}),budget:{max_turns:10,max_tokens:10000,timeout_secs:60,...budget},...overrides},scene);
const finish=async(task,ms=40000)=>until(async()=>{const s=await call('portal_subagent_status',{task_id:task.task_id});return s.status==='running'?false:s;},ms);
async function prepareCrashProbe(){
 await writeFile(path.join(workspace,'crash-probe.cjs'),`
  require('node:fs').writeFileSync(process.argv[2]+'.pid',String(process.pid));
  setTimeout(()=>{},30000);
 `);
 return name=>until(async()=>Number(await readFile(path.join(workspace,name+'.pid'),'utf8').catch(()=>'')));
}
const waitTasks=(task_ids,timeout_ms,scene)=>call('portal_subagent_wait',{task_ids,timeout_ms},scene);
async function run(name,status='done',budget){const task=await spawnCase(name,budget);const result=await finish(task);assert.equal(result.status,status,JSON.stringify(result));const log=await call('portal_subagent_log',{task_id:task.task_id});report.cases.push({name,mode:permissionMode,status:result.status,turns:result.turns,log:JSON.stringify(log).slice(-3000)});console.log('PASS',name,result.status,permissionMode);return result;}
async function runExecutionPolicyCases(){
 assert.equal(permissionMode,'full-access');
 const original=await readFile(registration);
 const executorSettings=path.join(root,'work-agent-connections.json');
 const outside=path.join(root,'pi-external');
 await mkdir(outside);
 await writeFile(path.join(outside,'probe.txt'),'PI_EXTERNAL_OK');
 const command=script(windows?'Get-Content -Raw probe.txt':'cat probe.txt',{workdir:outside});
 const queries=[],prompts=[];
 let supervised=false;
 const approval=new ToolApproval(()=>permissionMode,async ({taskId,tool,livePermissionMode,location,duration})=>{
  prompts.push({taskId,tool,livePermissionMode,level:location?.level});
  duration?.('task');
  return true;
 },()=>true,()=>supervised);
 const projects=new WorkProjects(path.join(root,'projects'),undefined,undefined,()=>workspace);
 const profile=path.join(root,'approval-profile');
 await mkdir(profile);
 const access=new ResourceAccess(profile,
  ()=>({subject:desktopEndpoint,workspace,full:permissionMode==='full-access',allowExec:true}),
  prompt=>approval.confirm(prompt),async prompt=>({task:prompt.taskId}));
 const desktop=new ClientCommandServer(registration,()=>desktopEndpoint,{
  'security-mode':async ({args})=>{
   queries.push(args);
   return JSON.stringify(approval.executionPolicy(args));
  },
  'workdir-check':async ({endpoint,args})=>JSON.stringify(await projects.checkWorkdir(endpoint,JSON.parse(args))),
  'security-approve':(request,signal)=>approval.request(request,signal,access),
  'file-committed':request=>access.committed(request.args),
  'home-web':(request,signal)=>homeWeb.execute(request.args,signal),
 });
 try{
  await desktop.start();
  for(const internal of ['follow','supervised']){
   supervised=internal==='supervised';
   await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{internal}}));
   const name=supervised?'execSupervised':'execFollow';
   steps[name]=[['portal_exec',command]];
   const {task_id}=await run(name);
   const events=await readFile(path.join(root,'state',`task-${task_id}.jsonl`),'utf8');
   const results=events.trim().split('\n').map(JSON.parse).filter(e=>e.kind==='tool-result'&&e.name==='portal_exec');
   assert.equal(results.length,1);
   const [result]=results;
   // Full access supersedes the saved Pi prompt preference for both runs.
   assert.equal(result.failed,false,result.output);
   assert.deepEqual(queries.splice(0),[task_id]);
   assert.deepEqual(prompts,[]);
   assert.match(result.output,/PI_EXTERNAL_OK/);
  }
  if(windows || process.platform==='darwin'){
   // Start Pi in its default workspace. Only the individual tools select the project.
   supervised=false;
   permissionMode='supervised';
   await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{internal:'follow'}}));
   const project=path.join(root,'.codex','worktrees','checkout');
   const workdir=path.join(project,'build');
   await mkdir(workdir,{recursive:true});
   await projects.add(desktopEndpoint,{directory:project});
   const file=path.join(workdir,'note.txt');
   const read=script(windows?'Get-Content -Raw note.txt':'cat note.txt',{workdir});
   steps.externalProject=[
    ['portal_file_write',{path:file,content:'first'}],
    ['portal_file_edit',{path:file,old_text:'first',new_text:'updated'}],
    ['portal_exec',read],['portal_exec',read],
   ];
   const {task_id}=await run('externalProject');
   const events=await readFile(path.join(root,'state',`task-${task_id}.jsonl`),'utf8');
   const results=events.trim().split('\n').map(JSON.parse).filter(e=>e.kind==='tool-result');
   assert.equal(results.length,steps.externalProject.length);
   for(const result of results)assert.equal(result.failed,false,result.output);
   assert.equal(await readFile(file,'utf8'),'updated');
   for(const result of results.slice(-2))assert.match(result.output,/updated/);
   assert.deepEqual(prompts.map(p=>[p.taskId,p.level]),[[task_id,'write'],[task_id,'execute']]);
  }
 }finally{
  permissionMode='full-access';
  await desktop.close();
  access.close();
  await writeFile(registration,original,{mode:0o600});
  await rm(executorSettings,{force:true});
 }
}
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
async function runDefaultWorkDirectoryCases() {
 workNetwork=openWorkNetwork();
 const scene_id='subagent-test-scene';
 const foreign=path.join(root,'unregistered');
 await mkdir(foreign);
 const rejected=await rpc('tools/call',{name:'portal_subagent_spawn',arguments:{brief:'CASE:unregistered',workdir:foreign},_meta:{scene_id}});
 assert.equal(rejected.isError,true);
 assert.match(JSON.stringify(rejected.content),/registered Work projects/);
 const post=async(resource,body,expectedError)=>{
  const response=await workNetwork.handle(new Request('beings://desktop/api/'+resource,{
   method:'POST',headers:{'X-Being-Endpoint':desktopEndpoint,'Content-Type':'application/json'},body:JSON.stringify(body),
  }));
  const text=await response.text();
  if(expectedError){assert.equal(response.status,expectedError,text);return;}
  assert(response.ok,text);
  return JSON.parse(text);
 };
 const blockers=async()=> (await workNetwork.handle(new Request('beings://desktop/api/work/blockers',{headers:{'X-Being-Endpoint':desktopEndpoint}}))).json();
 const settings={endpoint:desktopEndpoint,portalConfigPath:configFile};
 const custom={provider:'portal-custom',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off'};
 for (const model of ['model-a','model-b']) {
  await saveSubagentPreferences(root,settings,{...custom,model,api_key:model==='model-a'?'fixture-model-key':''},
   undefined,fetch,{profile:{action:'add',endpoint:settings.endpoint}});
 }
 const groups=await workNetwork.subagentModels();
 assert.doesNotMatch(JSON.stringify(groups),/127\.0\.0\.1|fixture-model-key/);
 const [primary,secondary]=groups.filter(g=>g.id!=='self-hosted').map(group=>({provider:group.id,model:group.models[0].id}));
 const gateway=parse(await readFile(configFile,'utf8'));
 gateway.subagent.self_hosted_gateway={...custom,api_key:'fixture-model-key'};
 await writeFile(configFile,stringify(gateway));
 const hosted=groups.find(g=>g.id==='self-hosted');
 const hostedRuns=await Promise.all(hosted.models.map(({id})=>post('subagent/tasks',{
  brief:'CASE:workDirectoryB',scene_id,modelSelection:{provider:hosted.id,model:id},
 })));
 for (const run of hostedRuns) assert.equal((await finish(run)).status,'done');
 assert.deepEqual([...new Set(requests.filter(r=>r.case==='workDirectoryB').map(r=>r.model))].sort(),['hosted-a','hosted-b']);
 assert.equal(parse(await readFile(configFile,'utf8')).subagent.profiles.length,2);
 console.log('PASS two unconfigured IDs on one shared route with a custom default');
 // A catalog can fail after the named default has already been verified.
 const temporary=structuredClone(gateway);
 temporary.subagent.profiles.push({...gateway.subagent.self_hosted_gateway,id:'gateway',name:'hosted-a',self_hosted:true,model:'hosted-a'});
 temporary.subagent.default_profile='gateway';
 temporary.subagent.model={...gateway.subagent.self_hosted_gateway,model:'hosted-a'};
 await writeFile(configFile,stringify(temporary));
 const connection={endpoint:desktopEndpoint,being:'fixture',token:'fixture-model-key'};
 let available=false;
 const catalog=new SubagentModelNetwork(()=>'beings://desktop/',String,async()=>available
  ? Response.json({object:'list',data:[{id:'hosted-a'}]}) : new Response(null,{status:503}),()=>connection);
 workNetwork.useGatewayDefault=()=>catalog.useGatewayDefault();
 for (available of [false,true]) {
  await catalog.workModelIds();
  const receipt=await post('subagent/tasks',{brief:'CASE:workDirectoryB',scene_id});
  assert.equal(receipt.modelSelection,undefined);
  assert.equal((await finish(receipt)).status,'done');
  assert.equal(requests.at(-1).model,available?'hosted-a':'');
  assert.equal(parse(await readFile(configFile,'utf8')).subagent.model.model,'hosted-a');
 }
 await writeFile(configFile,stringify(gateway));
 console.log('PASS Work catalog failure sends an empty model for this turn and recovery restores the named default (real Portal + Pi)');
 const savedStart=requests.length;
 const project=await post('subagent/projects',{name:'无目录项目'});
 const [itemA,itemB,grouped]=await Promise.all([
  post('work/items',{title:'CASE:workDirectoryA',executor:'internal',modelSelection:primary}),
  post('work/items',{title:'CASE:workDirectoryB',executor:'internal',modelSelection:secondary,notifyBeing:false}),
  post('work/items',{title:'CASE:workDirectoryProject',projectId:project.id}),
 ]);
 const runA={item_id:itemA.id,scene_id,executor:'internal',request_id:'first'};
 const dispatch=await post('work/items/'+itemA.id+'/dispatch',{scene_id,before:''});
 workDirectoryGate=new Promise(resolve=>{releaseWorkDirectory=resolve;});
 const [runAReceipt,runBReceipt,groupedReceipt]=await Promise.all([
  workNetwork.context('run '+JSON.stringify({...runA,request_id:undefined,dispatch_id:dispatch.id}),undefined,scene_id).then(JSON.parse),
  post('work/items/'+itemB.id+'/runs',{scene_id,executor:'internal',request_id:'first'}),
  post('work/items/'+grouped.id+'/runs',{scene_id,executor:'internal',request_id:'first'}),
 ]);
 assert.match(runAReceipt.task_id,/^sub_/);
 workNetwork=openWorkNetwork();
 try {
  const live=await workNetwork.snapshot();
  assert.equal(live.tasks.find(task=>task.id===runAReceipt.task_id)?.status,'running');
  await assert.rejects(workNetwork.pauseForWorkspaceChange(), /正在运行|running|active/i);
  assert.deepEqual(live.items.find(item=>item.id===itemA.id).runIds,[runAReceipt.task_id]);
 } finally { releaseWorkDirectory(); }
 const receipts=[runAReceipt,runBReceipt,groupedReceipt];
 const results=await Promise.all(receipts.map(task=>finish(task)));
 assert.deepEqual(results.map(task=>task.status),['done','done','done']);
 await workNetwork.collectResults();
 const snapshot=await workNetwork.snapshot();
 const [first,second,third]=receipts.map(run=>snapshot.tasks.find(task=>task.id===run.task_id));
 assert.deepEqual(first.modelSelection,primary);
 assert.deepEqual(second.modelSelection,secondary);
 assert.equal(second.callback,'suppressed');
 assert.equal(snapshot.items.find(row=>row.id===itemB.id).latestCallback,'suppressed');
 await until(()=>callbacks.some(row=>row.task_id===first.id));
 assert.notEqual(first.workdir,second.workdir);
 assert.deepEqual(snapshot.projects,[project]);
 assert.deepEqual(snapshot.items.map(item=>[item.id,item.runIds[0]]).sort(),
  [[itemA.id,first.id],[itemB.id,second.id],[grouped.id,third.id]].sort());
 for (const [task,content] of [[first,'Independent work A'],[second,'Independent work B'],[third,'Work in a project without a folder']]){
  const result=snapshot.results.entries.find(entry=>entry.taskId===task.id);
  assertSamePath(path.dirname(path.dirname(task.workdir)),path.join(workspace,'Work'));
  assert.ok(result.files?.length,JSON.stringify({brief:task.brief,summary:result.summary,error:result.deliveryError}));
  assertSamePath(result.files[0].source,path.join(task.workdir,'report.txt'));
  assert.equal(await readFile(result.files[0].source,'utf8'),content);
  assert.equal(path.dirname(path.dirname(result.files[0].path)),path.join(root,'work-projects','deliveries'));
  const download=await workNetwork.handle(new Request('beings://desktop/api/work/results/'+result.id+'/files/0',{
   headers:{'X-Being-Endpoint':desktopEndpoint},
  }));
  assert.equal(download.status,200);
  assert.equal(await readFile((await download.json()).path,'utf8'),content);
  const copy=await post('work/items/'+result.workItemId+'/file-copy',{resultId:result.id,source:result.files[0].source});
  assertSamePath(path.dirname(copy.path),task.workdir);
  assert.equal(await readFile(copy.path,'utf8'),content);
 }
 // A Being can repeat the scene from run.start when it calls run.send.
 const follow=JSON.parse(await workNetwork.context('send '+JSON.stringify({
  task_id:first.id,scene_id,message:'CASE:workDirectoryRework',modelSelection:secondary,
 })));
 assert.equal((await finish(follow)).status,'done');
 assert.equal(await readFile(path.join(first.workdir,'revised.txt'),'utf8'),'Revised in the original directory');
 for (const [name,model] of [['workDirectoryA','model-a'],['workDirectoryB','model-b'],['workDirectoryRework','model-b'],['workDirectoryProject','model-a']]) {
  const calls=requests.slice(savedStart).filter(row=>row.case===name);
  assert(calls.length && calls.every(row=>row.authorized && row.model===model),name);
 }
 const session=await post('subagent/tasks',{brief:'CASE:workDirectoryB',scene_id});
 assert.equal((await finish(session)).status,'done');
 const standalone=(await workNetwork.snapshot()).tasks.find(task=>task.id===session.task_id);
 assert.notEqual(standalone.workdir,first.workdir);
 assertSamePath(path.dirname(path.dirname(standalone.workdir)),path.join(workspace,'Work'));
 assert.equal(await readFile(path.join(standalone.workdir,'report.txt'),'utf8'),'Independent work B');
 workNetwork=openWorkNetwork();
 await workNetwork.collectResults();
 const archived=(await workNetwork.snapshot()).results.entries.find(row=>row.taskId===standalone.id);
 assert.equal(await readFile(archived.files[0].path,'utf8'),'Independent work B');
 console.log('PASS default session folder, reload and archived original (real Portal + Pi)');
 assert.equal(standalone.projectId,undefined);
 assert.equal(requests.filter(row=>row.case==='workDirectoryB').at(-1).model,'model-a');
 console.log('PASS persisted Desktop profiles, concurrent Work assignments, follow-up switch and default (real Portal + Pi)');
 console.log('PASS work-default-directory (real Portal + Pi; local model fixture)');

 for(const name of ['readKnown','readUnknown']) {
  const item=await post('work/items',{title:'CASE:'+name+' 读取整份导览',executor:'internal'});
  const receipt=await post('work/items/'+item.id+'/runs',{scene_id,executor:'internal',request_id:'read'});
  const current=async()=>(await workNetwork.snapshot()).items.find(row=>row.id===item.id);
  const failed=await finish(receipt);
  assert.equal(failed.status,'failed');
  await workNetwork.collectResults();
  const task=(await workNetwork.readTasks()).tasks.find(row=>row.id===receipt.task_id);
  const blocker=(await blockers()).find(row=>row.taskId===task.id);
  assert.equal((await current()).stage,'blocked');
  assert.equal(blocker?.reason,task.error);
  assert.equal(blocker.sizeFailure,'afterRead');
  assert.match(task.error,/HTTP 413.*页码或章节.*工作目录/);
  if(name==='readKnown') assert.match(task.error,/manual\.md.*3 MiB/);
  else assert.doesNotMatch(task.error,/manual\.md|tour\.mp4|视频|MiB/);
  assert.equal(requests.filter(row=>row.case===name).length,readDocument.length+1);
  const draft=path.join(task.workdir,'draft.txt');
  assert.equal(await readFile(draft,'utf8'),'已保存的中间结果');
  const note='CASE:'+name+'Slice 只读取第一行';
  const children=async()=>(await workNetwork.readTasks()).tasks.filter(row=>row.parentTaskId===task.id);
  assert.equal((await children()).length,0);
  await post('work/blockers',{id:blocker.id,action:'retry',note});
  const [child]=await children();
  assert.equal((await finish({task_id:child.id})).status,'done');
  await workNetwork.collectResults();
  assert.equal((await children()).length,1);
  assert.equal(child.session,task.session);
  assert.equal((await current()).stage,'review');
  assertSamePath(child.workdir,task.workdir);
  assert.ok(child.userMessage.includes(note));
  assert.equal(requests.filter(row=>row.case===name+'Slice').length,readHeading.length+1);
  assert.equal(await readFile(draft,'utf8'),'已保存的中间结果');
  assert.equal(await readFile(path.join(task.workdir,'manual.md'),'utf8'),manual);
  assert.ok(!(await blockers()).some(row=>row.taskId===task.id));
  report.cases.push({name,rawError:failed.error,reason:blocker.reason,step:blocker.sizeFailure,note,status:'done'});
  console.log('PASS',name,'HTTP 413 followed by one narrower read in the original folder (real Portal + Pi)');
 }

 // Text questions are completed turns. Follow up explicitly in the same Pi session.
 const original=snapshot.results.entries.find(row=>row.taskId===second.id);
 const reworkItem=async()=> (await workNetwork.snapshot()).items.find(row=>row.id===itemB.id);
 const reworkTurns=[second.id];
 const collectFollowUp=async()=>{
  const id=(await reworkItem()).activeRun.taskId;
  const turn=(await workNetwork.readTasks()).tasks.find(row=>row.id===id);
  assert.equal(turn.parentTaskId,reworkTurns.at(-1));
  assert.equal(turn.session,second.session);
  assert.equal(turn.workdir,second.workdir);
  assert.equal((await finish({task_id:id})).status,'done');
  reworkTurns.push(id);
  await workNetwork.collectResults();
 };
 const reworkRequest='CASE:reworkDetails 请调整报告。';
 const edit=await workNetwork.handle(new Request('beings://desktop/api/work/items/'+itemB.id,{
  method:'PATCH',headers:{'X-Being-Endpoint':desktopEndpoint,'Content-Type':'application/json'},
  body:JSON.stringify({expectedVersion:1,...revisedPlan}),
 }));
 assert.ok(edit.ok,await edit.text());
 await workNetwork.context('send '+JSON.stringify({task_id:second.id,scene_id,message:reworkRequest}));
 for(const [question,note] of [
  [reworkQuestions.reworkDetails,'CASE:reworkPath 将报告改成 Revised work B'],
  [reworkQuestions.reworkPath,'CASE:workDirectoryUpdate 修改 report.txt'],
 ]){
  await collectFollowUp();
  assert.deepEqual(await blockers(),[]);
  workNetwork=openWorkNetwork();
  await workNetwork.collectResults();
  const completed=await reworkItem();
  assert.equal(completed.stage,'review');
  assert.equal(completed.inputRequest,undefined);
  assert.equal(completed.executions.at(-1).status,'done');
  assert.equal(completed.executions.at(-1).deliveryVersion,reworkTurns.length);
  assert.deepEqual(completed.executions.map(run=>run.taskId),reworkTurns);
  const result=(await workNetwork.snapshot()).results.entries.find(row=>row.taskId===reworkTurns.at(-1));
  assert.ok(result.summary.includes(question),result.summary);
  assert.deepEqual(await blockers(),[]);
  assert.equal(await readFile(original.files[0].source,'utf8'),'Independent work B');
  await post('work/items/'+itemB.id+'/acceptance',{resultId:original.id,expectedVersion:original.planVersion},409);
  await workNetwork.context('send '+JSON.stringify({task_id:reworkTurns.at(-1),scene_id,message:note}));
 }
 await collectFollowUp();
 workNetwork=openWorkNetwork();
 await workNetwork.collectResults();
 const revised=await reworkItem();
 assert.deepEqual(await blockers(),[]);
 assert.equal(revised.stage,'review');
 assert.equal(revised.latestCallback,'suppressed');
 assert.ok(reworkTurns.every(id=>!callbacks.some(row=>row.task_id===id)));
 console.log('PASS disabled task sends no Pi callback across rework, follow-ups and restart');
 assert.deepEqual(revised.runIds,[second.id]);
 assert.deepEqual((await workNetwork.readTasks()).tasks.filter(task=>task.session===second.session).map(task=>task.id),reworkTurns);
 assert.deepEqual(revised.executions.map(run=>run.deliveryVersion),[1,2,3,4]);
 assert.deepEqual(revised.executions.map(run=>run.planVersion),[1,2,2,2]);
 console.log('PASS ordinary follow-up sends the complete new plan once across Work restarts (real Portal + Pi)');
 const update=revised.executions.at(-1).files[0];
 assert.equal(update.source,original.files[0].source);
 assert.equal(await readFile(original.files[0].path,'utf8'),'Independent work B');
 assert.equal(await readFile(update.path,'utf8'),'Revised work B');
 console.log('PASS two text questions remain reviewable across Work restarts, then resume the same Pi session for v4');

 workDirectoryGate=new Promise(resolve=>{releaseWorkDirectory=resolve;});
 const occupied=await Promise.all(Array.from({length:6},()=>post('subagent/tasks',{brief:'CASE:workDirectoryA',scene_id})));
 const extra=await post('work/items',{title:'CASE:workDirectoryB',executor:'internal',modelSelection:secondary});
 const submit=()=>workNetwork.context('run '+JSON.stringify({scene_id,item_id:extra.id,executor:'internal',request_id:'waiting'}),undefined,scene_id).then(JSON.parse);
 try {
  const queued=await submit();
  assert.equal(queued.status,'queued');
  assert.equal(queued.task_id,undefined);
  assert.deepEqual(await blockers(),[]);
  workNetwork=openWorkNetwork();
  await workNetwork.collectResults();
  assert.equal((await submit()).status,'queued');
  assert.deepEqual(await blockers(),[]);
 } finally { releaseWorkDirectory(); }
 await Promise.all(occupied.map(task=>finish(task)));
 await workNetwork.collectResults();
 const resumed=await submit();
 assert.equal(resumed.status,'started');
 assert.equal((await finish(resumed)).status,'done');
 await workNetwork.collectResults();
 const done=(await workNetwork.snapshot()).items.find(item=>item.id===extra.id);
 assert.deepEqual(done.runIds,[resumed.task_id]);
 assertSamePath(done.executionDirectory.directory,path.join(snapshot.workspace.managedRoot,extra.id));
 assert.equal(requests.filter(row=>row.case==='workDirectoryB').at(-1).model,'model-b');
 assert.equal(done.stage,'review');
 assert.deepEqual(await blockers(),[]);
 const result=done.executions.at(-1);
 assert.equal(await readFile(result.files[0].source,'utf8'),'Independent work B');
 const accepted=await post('work/items/'+extra.id+'/acceptance',{resultId:result.resultId,expectedVersion:result.planVersion});
 assert.equal(accepted.stage,'done');
 console.log('PASS 6/6 Work overflow, persisted queue, one automatic launch and acceptance (real Portal + Pi)');
 // Verify both the grouped task and the queued task follow the Portal migration.
 const old=workspace;
 const release=await workNetwork.pauseForWorkspaceChange();
 try {
  await stopPortal();
  workspace=path.join(root,'迁移后的 workspace');
  await mkdir(workspace);
  await copyWorkspace(old,workspace);
  await setManagedWorkspace(configFile,await readFile(configFile,'utf8'),workspace);
  await start();
  await workNetwork.migrateWorkspace(desktopEndpoint,old,workspace);
 } finally { release(); }
 await rename(old,old+'-offline');
 workNetwork=openWorkNetwork();
 const moved=await workNetwork.snapshot();
 const expected=path.join(workspace,path.relative(path.toNamespacedPath(old),path.toNamespacedPath(third.workdir)));
 assert.equal(moved.workspace.directory,workspace);
 assertSamePath(moved.items.find(row=>row.id===grouped.id).executionDirectory.directory,expected);
 assertSamePath(moved.items.find(row=>row.id===extra.id).executionDirectory.directory,path.join(moved.workspace.managedRoot,extra.id));
 const movedReport=moved.results.entries.find(row=>row.taskId===third.id).files[0];
 assertSamePath(movedReport.source,path.join(expected,'report.txt'));
 assert.equal(await readFile(movedReport.path,'utf8'),'Work in a project without a folder');
 steps.workDirectoryProject=[['portal_file_edit',{path:'report.txt',old_text:'Work in a project without a folder',new_text:'Revised after migration'}]];
 const retry=await post('work/items/'+grouped.id+'/runs',{scene_id,executor:'internal',request_id:'post-move'});
 assert.equal((await finish(retry)).status,'done');
 await workNetwork.collectResults();
 const afterMove=await workNetwork.snapshot();
 assertSamePath(afterMove.tasks.find(task=>task.id===retry.task_id).workdir,expected);
 assert.equal(await readFile(movedReport.source,'utf8'),'Revised after migration');
 assert.equal(await readFile(movedReport.path,'utf8'),'Work in a project without a folder');
 assert.equal(afterMove.results.entries.find(row=>row.taskId===retry.task_id).deliveryVersion,2);
 assert.equal(afterMove.results.entries.find(row=>row.taskId===retry.task_id).files[0].source,movedReport.source);
 assert.deepEqual((await readdir(root)).filter(name=>name===path.basename(old)),[]);
 console.log('PASS Portal restart, original offline, migrated task rerun, queued task migration and archived bytes');
 // Portal and Pi execute the actual file operations. The model only chooses tools and replies.
 const source=await post('work/items',{title:'CASE:archiveWorker',executor:'internal',acceptanceCriteria:['必须交 agenda.txt']});
 const consumer=await post('work/items',{title:'CASE:archiveConsumer',executor:'internal'});
 const upstream='work/items/'+source.id+'/';
 const readItem=async item=>(await workNetwork.snapshot()).items.find(row=>row.id===item.id);
 await post(upstream+'automation',{scene_id,handoff:{executor:'internal',instruction:'检查文件'}});
 await post('work/items/'+consumer.id+'/automation',{scene_id,wakeup:{kind:'task_done',itemId:source.id,executor:'internal',instruction:'读取议程'}});
 for(const request_id of ['missing','error','late']){
  archiveReply=request_id==='error'?'网络错误，请稍后重试。':request_id==='late'?'output-folder':'本轮交付：[议程](agenda.txt)。其他任务：`attendance.csv`。';
  steps.archiveWorker=request_id==='missing'?[['portal_file_write',{path:'attendance.csv',content:'UNRELATED'}]]:[];
  const launch=await post(upstream+'runs',{scene_id,executor:'internal',request_id});
  assert.equal((await finish(launch)).status,'done');
  await workNetwork.collectResults();
  const owner=await readItem(source);
  const turn=owner.executions.at(-1);
  assert.equal(owner.stage,'delivery_failed');
  assert.equal(turn.status,'done');
  assert.equal(turn.files,undefined);
  assert.equal(turn.needsInput,undefined);
  assert.match(turn.deliveryError,/agenda\.txt/);
  assert.ok(!(await blockers()).some(row=>row.itemId===source.id));
  await post(upstream+'acceptance',{resultId:launch.task_id,expectedVersion:1},409);
  assert.equal((await readItem(consumer)).stage,'todo');
  workNetwork=openWorkNetwork();
  if(request_id==='late'){
   archiveWorkdir=turn.deliveryDirectory;
   assert.notEqual(archiveWorkdir,owner.executionDirectory.directory);
   const file=path.join(archiveWorkdir,'agenda.txt');
   const before=(await workNetwork.readTasks()).tasks.length;
   const retry={resultId:turn.resultId};
   await post(upstream+'retry-archive',retry,409);
   await rename(file+'.part',file);
   const saved=await post(upstream+'retry-archive',retry);
   assert.equal(saved.stage,'review');
   assert.equal(saved.deliveryVersion,1);
   assert.equal(saved.resultId,turn.resultId);
   await post(upstream+'retry-archive',retry,409);
   assert.equal((await workNetwork.readTasks()).tasks.length,before);
   assert.equal((await readItem(source)).executions.length,3);
   assert.equal((await readItem(source)).executions.at(-1).files[0].source,file);
   console.log('PASS isolated output, late file, restart and archive retry without a worker restart (real Portal + Pi)');
  }
 }
 await workNetwork.collectResults();
 const pending=await readItem(source);
 const master=pending.executions.at(-1);
 assert.equal(master.deliveryVersion,1);
 assert.equal(master.files.length,1);
 assert.equal((await finish({task_id:pending.activeRun.taskId})).status,'done');
 await workNetwork.collectResults();
 const reviewed=await readItem(source);
 assert.equal(reviewed.stage,'review');
 assert.equal(reviewed.acceptedResultId,undefined);
 assert.equal(reviewed.executions.at(-1).deliveryVersion,undefined);
 assert.equal((await readItem(consumer)).stage,'todo');
 await post(upstream+'acceptance',{resultId:master.resultId,expectedVersion:master.planVersion});
 assert.equal((await readItem(source)).acceptedResultId,master.resultId);
 await post(upstream+'artifacts',{value:'attendance.csv'});
 workNetwork=openWorkNetwork();
 await workNetwork.collectResults();
 assert.equal((await readItem(source)).executions.find(row=>row.resultId===master.resultId).files.length,1);
 assert.equal((await finish({task_id:(await readItem(consumer)).activeRun.taskId})).status,'done');
 await workNetwork.collectResults();
 assert.deepEqual(archiveReads,[master.files[0].path,master.files[0].path]);
 console.log('PASS missing required files block delivery, explicit acceptance wakes the consumer and both readers use archived bytes (real Portal + Pi)');
 await checkAssignedArtifactSources(post,scene_id);
 report.cases.push({name:'work-default-directory',status:'done'});
}

async function checkAssignedArtifactSources(post,scene_id) {
 const project=path.join(root,'Artifact project');
 const only='project-only.txt', same='same-name.txt';
 await mkdir(project);
 await writeFile(path.join(project,only),'P-ONLY-2874');
 await writeFile(path.join(project,same),'PROJECT-SAME');
 const {id:projectId}=await post('subagent/projects',{directory:project});
 const create=title=>post('work/items',{title,executor:'internal',notifyBeing:false});
 const fresh=await create('CASE:artifactFresh'), started=await create('CASE:artifactStarted');
 const assign=async item=>{
  const response=await workNetwork.handle(new Request('beings://desktop/api/work/items/'+item.id,{
   method:'PATCH',headers:{'X-Being-Endpoint':desktopEndpoint,'Content-Type':'application/json'},
   body:JSON.stringify({projectId,expectedProjectId:''}),
  }));
  assert.equal(response.status,200,await response.text());
 };
 const reads=[['portal_file_read',{path:only}],['portal_file_read',{path:same}]];
 steps.artifactFresh=steps.artifactFollow=reads;
 steps.artifactStarted=[['portal_file_write',{path:same,content:'OLD-SAME'}]];
 async function execute(item,request_id,previous) {
  const receipt=previous
   ? await post('subagent/tasks/'+previous.id+'/messages',{message:'CASE:artifactFollow'})
   : await post('work/items/'+item.id+'/runs',{executor:'internal',scene_id,request_id});
  assert.equal((await finish(receipt)).status,'done');
  await workNetwork.collectResults();
  const snapshot=await workNetwork.snapshot();
  const task=snapshot.tasks.find(row=>row.id===receipt.task_id);
  assertSamePath(snapshot.items.find(row=>row.id===item.id).executionDirectory.directory,task.workdir);
  if(request_id!=='initial'){
   const events=await readFile(path.join(root,'state','task-'+task.id+'.jsonl'),'utf8');
   const files=events.trim().split('\n').map(JSON.parse).filter(event=>event.kind==='tool-result');
   assert.equal(files[0].failed,item===started);
   if(item===fresh)assert.equal(files[0].output,'P-ONLY-2874');
   assert.equal(files[1].output,item===started?'OLD-SAME':'PROJECT-SAME');
  }
  return task;
 }
 await assign(fresh);
 assertSamePath((await execute(fresh,'project')).workdir,project);
 const first=await execute(started,'initial');
 assert.notEqual(path.toNamespacedPath(first.workdir),path.toNamespacedPath(project));
 await assign(started);
 const follow=await execute(started,'continue',first);
 assert.equal(follow.session,first.session);
 assert.equal(follow.workdir,first.workdir);
 workNetwork=openWorkNetwork();
 steps.artifactStarted=reads;
 const rerun=await execute(started,'redispatch');
 assert.notEqual(rerun.session,first.session);
 assert.equal(rerun.workdir,first.workdir);
 const add=(item,value,status)=>post('work/items/'+item.id+'/artifacts',{value},status);
 await add(started,only,400);
 await add(started,path.join(project,only),400);
 await add(started,same,409);
 for(const [item,name,folder,bytes] of [
  [fresh,only,project,'P-ONLY-2874'],[fresh,same,project,'PROJECT-SAME'],[started,same,first.workdir,'OLD-SAME'],
 ]){
  const source=path.join(folder,name);
  const saved=await add(item,item===started?source:name);
  const file=saved.executions.at(-1).files.find(row=>path.toNamespacedPath(row.source)===path.toNamespacedPath(source));
  assert.notEqual(path.toNamespacedPath(file.path),path.toNamespacedPath(source));
  assert.equal(await readFile(file.source,'utf8'),bytes);
  assert.equal(await readFile(file.path,'utf8'),bytes);
 }
 console.log('PASS project assignment, continuation, redispatch and distinct same-name archives (real Portal + Pi)');
}
async function runBudgetCases() {
 await run('auth','failed');
 const forbidden=await run('forbidden','failed');
 assert.match(forbidden.error,/403/);
 const denied=await until(()=>callbacks.find(item=>item.task_id===forbidden.task_id));
 assert.equal(denied.result.status,'failed');
 assert.match(denied.result.error,/403/);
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
 await clientServer?.close();
 homeWeb.close();
}
try{
 await writeFile(configFile,stringify({name:'subagent-native',workspace,bind:'127.0.0.1:0',kits_enabled:false,tools:{exec:true,file:true},security:{permission_mode:'full-access'},subagent:{enabled:true,inherit_model:true,auto_install:false,...(defaultWorkDirectoryOnly && {max_concurrent:6}),state_dir:path.join(root,'state'),model:{provider:'portal-custom',model:'inherited-one',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'}}}));
 await writeFile(path.join(workspace,'AGENTS.md'),'fixture project instructions');
 const skill=path.join(workspace,'.agents/skills/fixture-skill');
 await mkdir(skill,{recursive:true});
 await writeFile(path.join(skill,'SKILL.md'),'---\nname: fixture-skill\ndescription: A fixture skill.\n---\nFixture instructions');
 await start();
 const tools=await rpc('tools/list',{});assert(tools.tools.some(t=>t.name==='portal_subagent_spawn'));
 assert(!tools.tools.some(t=>t.name==='portal_subagent_wait'), 'callback-connected desktop chats dispatch asynchronously');
 const status=await call('portal_subagent_status');assert(status.command_resolved);assert(!JSON.stringify(status).includes('fixture-model-key'));
 if (executionPolicyOnly || fullSuite) await runExecutionPolicyCases();
 if (computerOnly || fullSuite) {
  await runComputerCases({
   ClientCommandServer,ClientCapabilityRuntime,PortalComputer,authorizeCapability,ToolApproval,
   registration,endpoint:desktopEndpoint,
   start,run,spawnCase,finish,waitTasks,call,until,cases:report.cases,
  });
  if (!computerOnly) await start();
 }
 if (windowsRestartOnly) {
  const {runWindowsRestarts}=await import('./subagent-windows-restart.mjs');
  await runWindowsRestarts({
   root,start,stopPortal,portal:()=>child,call,rpc,spawnCase,finish,readFinal,until,requests,callbacks,report,subject:restartSubject,prepareCrashProbe,
   triggerProbe:()=>relay.send(JSON.stringify({jsonrpc:'2.0',id:++seq,method:'tools/call',params:{name:'portal_subagent_spawn',arguments:{brief:'CASE:probe',session:'probe'}}})),
   setActive:id=>{activeSubmission=id;},
   node:path.join(sharedRuntime,runtimeManifest.node.path),
  });
 } else if (!computerOnly && !executionPolicyOnly) {
 if (defaultWorkDirectoryOnly) {
 await runDefaultWorkDirectoryCases();
 } else if (budgetOnly) {
 await runBudgetCases();
 } else if (!compactionOnly) {
 const initialGeneration=generation;
 await writeFile(path.join(workspace,'wide.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAACJgAAAAWCAAAAACj0OsQAAAARklEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACALwO9JgABY68n0AAAAABJRU5ErkJggg==','base64'));
 await run('fileTools');
 await writeFile(path.join(workspace,'loop.txt'),'draft');
 const repeated=await run('repeatedEdit','failed');
 assert.equal(requests.filter(row=>row.case==='repeatedEdit').length,3);
 assert.match(repeated.error,/portal_file_edit.*3.*重试/);
 const failedEdit=await until(()=>callbacks.find(item=>item.task_id===repeated.task_id));
 assert.equal(failedEdit.result.status,'failed');
 assert.equal(failedEdit.result.error,repeated.error);
 assert.doesNotMatch(JSON.stringify(failedEdit),/private-needle/);
 const edits=(await readFile(path.join(root,'state',`task-${repeated.task_id}.jsonl`),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(edits.filter(e=>e.kind==='tool-result'&&e.failed&&e.name==='portal_file_edit'&&/no edits were written/.test(e.output)).length,3);
 assert.equal(await readFile(path.join(workspace,'loop.txt'),'utf8'),'draft');
 // Changed arguments and a successful read must both reset the consecutive failure count.
 const corrected=await run('correctedEdit');
 assert.equal(corrected.result_head,'CASE_DONE:correctedEdit');
 assert.equal(await readFile(path.join(workspace,'loop.txt'),'utf8'),'verified');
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
 // Exec returns plain stdout and can append shell diagnostics on stderr.
 const written=await rpc('tools/call',{name:'portal_exec',arguments:script(`python3 -c ${quote(writeSheet)}`,{timeout_secs:120}),_meta:{scene_id:'subagent-test-scene'}});
 assert.equal(written.isError,false,JSON.stringify(written));
 const sheetSize=(await readFile(path.join(workspace,'audit.xlsx'))).length;
 assert(sheetSize>0);
 assert.equal(written.content[0].text.split(/\r?\n/,1)[0],String(sheetSize));
 await run('python');await run('node');await run('files');await run('output');await run('commandFailure');
 assert.equal(await readFile(path.join(workspace,'edit.txt'),'utf8'),'after 你好');
 assert.deepEqual(await readdir(path.join(workspace,'empty-folder')),[]);
 const result=JSON.parse(await readFile(path.join(workspace,'node-result.json'),'utf8'));assert(result.python.includes('portal-runtime'));assert(result.node.includes('portal-runtime'));
 const config=parse(await readFile(configFile,'utf8'));config.subagent.model.model='inherited-two';await writeFile(configFile,stringify(config));
 await run('switched');assert.equal(requests.at(-1).model,'inherited-two');assert.equal(generation,initialGeneration);
 const desktopSettings={endpoint:'https://fixture.invalid/being',workspace,portalConfigPath:configFile,portalName:'fixture',allowExec:true,kitsEnabled:false};
 await saveSubagentPreferences(root,desktopSettings,{provider:'portal-custom',model:'custom-fixture',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'},{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'});
 assert.equal(await syncSubagentModel(root,desktopSettings,{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'}),false);
 await run('custom');assert.equal(requests.at(-1).model,'custom-fixture');assert.equal(JSON.parse(await readFile(path.join(workspace,'custom-result.json'),'utf8')).text,'自定义子任务');
 await saveSubagentPreferences(root,desktopSettings,undefined,{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'},async()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'),{selfHostedModel:''});
 const gateway=parse(await readFile(configFile,'utf8'));assert.equal(gateway.subagent.model.base_url,'https://101.132.86.87/llm/fixture/v1');
 assert.equal(gateway.subagent.model.model,'');
 // Run the production worker with a transport fixture. Every fetch stays inside this process.
 const gatewayAgent=path.join(root,'gateway-agent');
 await mkdir(gatewayAgent);
 const savedProfile={modelId:'fixture/new-model',thinkingLevel:'off',profile:{baseUrl:null,api:null},taskKey:'fixture-profile-key'};
 await writeFile(path.join(gatewayAgent,'models.json'),JSON.stringify({providers:{
  'portal-custom':{
   api:'openai-completions',baseUrl:gateway.subagent.model.base_url,apiKey:'fixture-only',
   models:[{id:'glm5.3flash',name:'GLM 5.3 Flash',reasoning:true}],
  },
  // The same ID in a local Pi override must not redirect a saved Desktop profile.
  openrouter:{
   api:'openai-completions',baseUrl:'https://override.invalid/v1',apiKey:'fixture-override-key',
   models:[{id:savedProfile.modelId,name:'local override'}],
  },
 }}));
 const reasoningDeltas=['先 [r','s1:abc-1_+/=','] 再 [rs1:de','f.2]'];
 const fixtureTransport = `
   import assert from 'node:assert/strict';
   let sent = false;
   globalThis.fetch = async (url, init) => {
     assert.equal(String(url), process.env.EXPECTED_ENDPOINT);
     const payload = JSON.parse(init.body);
     assert.equal(sent,false);
     sent=true;
     const expectedId = process.env.EXPECT_ENV === 'cn' ? 'default' : process.env.EXPECTED_MODEL;
     if (expectedId) assert.equal(payload.model, expectedId);
     else assert.equal(Object.hasOwn(payload,'model'),false);
     const headers = new Headers(init.headers);
     let stream='';
     if (payload.model === 'fixture/new-model') {
       assert.equal(headers.get('authorization'),'Bearer fixture-profile-key');
       assert.equal(headers.has('X-Env'),false);
     } else {
       const expectedEnv = process.env.EXPECT_ENV || null;
       assert.equal(headers.get('X-Env'),expectedEnv);
       const key = expectedEnv ? 'fixture-'+expectedEnv+'-key' : 'fixture-only';
       assert.equal(headers.get('authorization'),'Bearer '+key);
       assert.equal(payload.reasoning_effort,'high');
       for (const message of payload.messages)
         if (message.role==='system') assert.doesNotMatch(message.content,/GLM 5\\.3 Flash/i);
       if (process.env.EXPECT_REPLAY === 'true') {
         assert.ok(init.body.includes('[rs1:abc-1_+/=]'));
         const previous=payload.messages.filter(message=>message.role==='assistant');
         assert.equal(previous.length,1);
         assert.equal(previous[0].reasoning_content,${JSON.stringify(reasoningDeltas.join(''))});
         assert.equal(previous[0].content,'MEDIUM_OK');
       } else {
         for (const reasoning_content of ${JSON.stringify(reasoningDeltas)}) {
           const chunk={model:'deepseek-v41-flash-1214',choices:[{index:0,delta:{reasoning_content},finish_reason:null}]};
           stream+='data: '+JSON.stringify(chunk)+'\\n\\n';
         }
       }
     }
     if (payload.model) {
       assert.equal(payload.messages[0].role,'system');
       assert.ok(!payload.messages.some(message=>message.role==='developer'));
     }
     const event={choices:[{index:0,delta:{role:'assistant',content:'MEDIUM_OK'},finish_reason:'stop'}]};
     return new Response(stream+'data: '+JSON.stringify(event)+'\\n\\ndata: [DONE]\\n\\n',{headers:{'Content-Type':'text/event-stream'}});
   };
 `;
 const fixtureModule=path.join(root,'gateway-transport.mjs');
 await writeFile(fixtureModule,fixtureTransport);
 // Exercise the runner installed by this Portal, keeping the Pi CLI at argv[1].
 const piDir=path.join(root,'state','pi');
 const runners=(await readdir(piDir)).filter(name=>/^pi_task-[a-f0-9]+\.mjs$/.test(name));
 assert.equal(runners.length,1,'Portal must install a task runner on disk instead of passing its source on the Windows command line');
 const runnerUrl=pathToFileURL(path.join(piDir,runners[0])).href;
 const flashEndpoint=gateway.subagent.model.base_url+'/chat/completions';
 const flash={provider:'portal-custom',modelId:'glm5.3flash',thinkingLevel:'medium',sessionFile:path.join(gatewayAgent,'flash.jsonl')};
 const gatewayProfile = {baseUrl:gateway.subagent.model.base_url,api:'openai-completions'};
 const cnBase='https://101.132.86.87/llm/Fixture_CN/v1';
 for (const [endpoint,selection,expectedEnv='',resume=false] of [
  [flashEndpoint,flash],
  [flashEndpoint,{...flash,taskKey:'fixture-pre-key',profile:{...gatewayProfile,heartEnv:'pre'}},'pre',true],
  [flashEndpoint,{...flash,modelId:gateway.subagent.model.model,taskKey:'fixture-pre-key',profile:{...gatewayProfile,heartEnv:'pre'},sessionFile:path.join(gatewayAgent,'default.jsonl')},'pre'],
  [cnBase+'/chat/completions',{...flash,taskKey:'fixture-cn-key',profile:{...gatewayProfile,baseUrl:cnBase,heartEnv:'cn'},sessionFile:path.join(gatewayAgent,'cn.jsonl')},'cn'],
  [cnBase+'/chat/completions',{...flash,modelId:'default',taskKey:'fixture-cn-key',profile:{...gatewayProfile,baseUrl:cnBase,heartEnv:'cn'},sessionFile:path.join(gatewayAgent,'cn-default.jsonl')},'cn'],
  [flashEndpoint,{...flash,taskKey:'fixture-only',profile:gatewayProfile,sessionFile:undefined}],
  ['https://openrouter.ai/api/v1/chat/completions',{provider:'openrouter',...savedProfile}],
  ['https://api.openai.com/v1/chat/completions',{provider:'openai',...savedProfile}],
 ]) {
  const worker=spawn(path.join(sharedRuntime,runtimeManifest.node.path),['--import',
   pathToFileURL(fixtureModule).href,'--input-type=module','-e',
   `await import(${JSON.stringify(runnerUrl)})`,path.join(sharedRuntime,runtimeManifest.pi.path)],
   {env:{...process.env,EXPECTED_ENDPOINT:endpoint,EXPECTED_MODEL:selection.modelId,EXPECT_ENV:expectedEnv,EXPECT_REPLAY:String(resume),PI_CODING_AGENT_DIR:gatewayAgent},timeout:30000,stdio:['pipe','pipe','pipe']});
  const workerExit=once(worker,'close');
  let workerOutput='',workerError='';
  worker.stdout.on('data',b=>{workerOutput+=b;});worker.stderr.on('data',b=>{workerError+=b;});
  worker.stdin.write(JSON.stringify({cwd:workspace,...selection,
   extension:path.resolve('heart-portal/portal/src/subagent/tool_bridge.mjs'),prompt:resume?'Reply MEDIUM_OK again':'Reply MEDIUM_OK',systemPrompt:'Answer briefly.'})+'\n');
  assert.equal((await workerExit)[0],0,workerError || workerOutput);
  assert.doesNotMatch(workerOutput+workerError,/reasoning_effort_format|fixture-(profile|override|cn|pre)-key/);
  const workerEvents=workerOutput.trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(workerEvents.some(event=>event.type==='message_end' && event.message.role==='assistant' && event.message.content.some(part=>part.text==='MEDIUM_OK')));
  assert.ok(workerEvents.filter(event=>['message_start','message_end'].includes(event.type)).every(event=>event.message.role==='assistant'));
  assert.deepEqual(workerEvents.filter(event=>['turn_end','agent_end'].includes(event.type)),[{type:'turn_end'},{type:'agent_end'}]);
  if (selection.sessionFile && !resume) {
   const rows=(await readFile(selection.sessionFile,'utf8')).trim().split('\n').map(JSON.parse);
   const answer=rows.find(row=>row.message?.role==='assistant').message;
   assert.equal(answer.model,selection.modelId);
   assert.equal(answer.content.find(part=>part.type==='thinking')?.thinking,reasoningDeltas.join(''));
   assert.equal(answer.content.find(part=>part.type==='text')?.text,'MEDIUM_OK');
  }
 }
 console.log('PASS managed gateway sends CN default, omits automatic PRE model and preserves explicit IDs and X-Env on replay');
 console.log('PASS split reasoning markers survive Pi session storage and a fresh worker replay');
 console.log('PASS saved OpenRouter and OpenAI profiles outside the Pi catalog use the exact model and isolated key');
 console.log('PASS medium gateway effort uses high (75) without a retry');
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
  const overflow=await rpc('tools/call',{name:'portal_subagent_spawn',arguments:{brief:'CASE:capacityOverflow'},_meta:{scene_id:'subagent-test-scene'}});
  assert.equal(overflow.isError,true);
  assert.match(overflow.content[0].text,/3\/3 sub-agent tasks already running/);
  assert.deepEqual(overflow.structuredContent,{code:'subagent_capacity_reached',capacity:3});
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
 const interruptedText='已检查 3 个文件，尚未写入。';
 await until(async()=>(await call('portal_subagent_status',{task_id:launchA.task_id})).result_head===interruptedText);
 const activeTools=[];
 if(!windows){
  const waitForTool=await prepareCrashProbe();
  for(const name of ['crashForeground','crashBackground']){
   const task=await spawnCase(name);
   const pid=await waitForTool(name);
   process.kill(pid,0);
   activeTools.push({task,pid});
  }
 }
 await start('full-access','SIGKILL');
 await until(()=>interruptedModelClosed);
 for(const {task,pid} of activeTools){
  assert.equal((await finish(task)).status,'interrupted');
  await until(()=>{
   try { process.kill(pid,0);return false; }
   catch(error){assert.equal(error.code,'ESRCH');return true;}
  },5000);
 }
 if(activeTools.length)report.cases.push({name:'portal-crash-stops-foreground-and-background-tools',status:'passed'});
 const interrupted=await until(async()=>{const task=await call('portal_subagent_status',{task_id:launchA.task_id});return task.status==='interrupted'&&task;});
 assert.equal(interrupted.status,'interrupted');
 assert.equal(interrupted.result_head,interruptedText);
 assert.equal((await call('portal_subagent_log',{task_id:launchA.task_id,stream:'result'})).output,interruptedText);
 const interruption=await until(()=>callbacks.find(c=>c.task_id===launchA.task_id));
 assert.equal(interruption.result.status,'interrupted');
 assert.equal(interruption.result.result,interruptedText);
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
 const executorSettings=path.join(root,'work-agent-connections.json');
 assert.equal(permissionMode,'full-access');
 await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{internal:'supervised'}}));
 // Current Portal can request resource consent even under full access. Match
 // only this task's one-shot decision, independent of earlier tools and peers.
 const checkFileDecision=async name=>{
  const first=approvals.length;
  const {task_id}=await run(name);
  const decisions=approvals.slice(first).filter(req=>req.verb==='security-approve');
  assert.equal(decisions.length,1);
  assert.equal(decisions[0].sceneId,'subagent-test-scene');
  const decision=JSON.parse(decisions[0].args);
  assert.equal(decision.taskId,task_id);
  assert.equal(decision.tool,'portal_file_write');
  const file=path.join(workspace,name+'.txt');
  assertSamePath(decision.target,file);
  if(name==='denied')await assert.rejects(readFile(file),{code:'ENOENT'});
  else assert.equal(await readFile(file,'utf8'),'approved');
 };
 await checkFileDecision('denied');
 await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{}}));
 await checkFileDecision('allowed');
 await rm(path.join(workspace,'allowed.txt'));
 await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{internal:'full-access'}}));
 await start('supervised');await checkFileDecision('denied');await checkFileDecision('allowed');
 await rm(executorSettings);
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
 await assert.rejects(call('portal_subagent_control',{action:'continue',task_id:seed.task_id,message:'CASE:historyResume'}),/已有更新的任务|This task already has a continuation/);
 assert.doesNotMatch((await call('portal_subagent_log',{task_id:followup.task_id})).output,/CASE:historySeed/);
 const isolated=await spawnCase('historyIsolated',{}, {session:'history'},'isolated-scene');
 assert.equal(isolated.resumed,false);assert.notEqual(isolated.session_file,seed.session_file);
 assert.equal((await waitTasks([isolated.task_id],15000,'isolated-scene')).completed[0].status,'done');
 report.cases.push({name:'scene-isolated-history-after-restart',status:'done'});console.log('PASS scene-isolated-history-after-restart');
 await assert.rejects(readFile(path.join(workspace,'denied.txt')), {code:'ENOENT'});
 assert.equal(await readFile(path.join(workspace,'allowed.txt'),'utf8'),'approved');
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
 await clientServer?.close();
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
 const lifetimeConfig=parse(await readFile(configFile,'utf8'));
 lifetimeConfig.subagent.model_idle_timeout_secs=2;
 await writeFile(configFile,stringify(lifetimeConfig));
 await start();
 if(compactionOnly || (!budgetOnly && !defaultWorkDirectoryOnly)){
  await runCompactionCases({workspace,root,spawnCase,finish,call,until,callbacks,report,setModel:fn=>{compactionModel=fn;}});
  compactionModel=undefined;
 }
 const idle=await call('portal_subagent_spawn',{brief:'CASE:modelIdle'});
 assert.equal(idle.budget.timeout_secs,0);
 const idleResult=await finish(idle,10000);
 assert.equal(idleResult.status,'failed');
 assert.match(idleResult.error,/model made no progress for 2 seconds/);
 assert.equal(idleResult.result_head,'Partial output before model stalled');
 assert.equal((await call('portal_subagent_log',{task_id:idle.task_id,stream:'result'})).output,idleResult.result_head);
 const idleCallback=await until(()=>callbacks.find(item=>item.task_id===idle.task_id));
 assert.equal(idleCallback.result.status,'failed');
 assert.equal(idleCallback.result.result,idleResult.result_head);
 report.cases.push({name:'model-idle-ignores-keepalive',status:'failed'});console.log('PASS model idle ignores keepalive');
 for(const name of ['modelProgress','modelTool']){
  const task=await call('portal_subagent_spawn',{brief:`CASE:${name}`});
  assert.equal(task.budget.timeout_secs,0);
  assert.equal((await finish(task,10000)).result_head,`CASE_DONE:${name}`);
  report.cases.push({name,status:'done'});console.log('PASS',name);
 }
 assert(requests.every(r=>r.authorized));assert(requests.every(r=>r.model!=='must-be-ignored'));
 assert(requests.every(r=>!r.tools?.includes('bash')),'All tasks must use Portal tools, including full access');
 const ledger=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'));assert(ledger.tasks.every(t=>t.brief_head.startsWith('CASE:autonomous')?t.scene_id==null:t.scene_id===(/CASE:(historyIsolated|otherScene)/.test(t.brief_head)?'isolated-scene':'subagent-test-scene')));report.ledger=ledger.tasks.map(({task_id,status,scene_id,brief_head,turns})=>({task_id,status,scene_id,brief_head,turns}));
 }
 report.status='passed';
} catch(error){report.status='failed';report.error=String(error);report.diagnostics=diagnostics;throw error;}
finally{
 await clientServer?.close();
 homeWeb.close();
 if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill();await done;}
 for(const response of held)response.destroy();for(const s of wss.clients)s.terminate();wss.close();server.closeAllConnections();server.close();
 await mkdir('test-results/subagent',{recursive:true});await writeFile(windowsRestartOnly?'test-results/subagent/windows-restart.json':'test-results/subagent/native-results.json',JSON.stringify(report,null,2));
 await rm(root,{recursive:true,force:true,maxRetries:3});
}
