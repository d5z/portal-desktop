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
export {ChatProxy} from './desktop/main/chat/proxy';
export {deviceActions} from './desktop/main/portal/device-action';
export {registerPermissionIpc} from './desktop/main/portal/permissions';
export {permissionSubject} from './desktop/main/portal/service-record';
export {copyWorkspace, setManagedWorkspace} from './desktop/main/portal/workspace';
export {taskRuntimeHint} from './desktop/main/portal/config';`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'cjs',outfile:modelModule});
const {copyWorkspace,setManagedWorkspace,ChatProxy,deviceActions,registerPermissionIpc,permissionSubject,saveSubagentPreferences,syncSubagentModel,readSubagentConfig,taskRuntimeHint}=createRequire(import.meta.url)(modelModule);
const webModule=path.join(root,'home-web.cjs');
await build({
 stdin:{contents:`export { HomeClient } from './desktop/main/home/client';
 export { ClientCommandServer } from './desktop/main/portal/client-server';
 export { ClientCapabilityRuntime } from './desktop/main/capabilities/runtime';
 export { authorizeCapability } from './desktop/main/capabilities/policy';
 export { ToolApproval } from './desktop/main/chat/tool-approval';
 export { PortalComputer } from './desktop/main/computer/capability';
 export { HomeWebTools } from './desktop/main/home/web-tools';`,resolveDir:process.cwd()},
 define:{PORTAL_DESKTOP_HOME_DEV:'true'},bundle:true,platform:'node',format:'cjs',outfile:webModule,
});
const {HomeClient,HomeWebTools,ClientCommandServer,ClientCapabilityRuntime,PortalComputer,authorizeCapability,ToolApproval}=createRequire(import.meta.url)(webModule);
let chatProxy,submission;
const permissionConnection={token:'fixture',endpoint:'https://fixture.invalid/being',homeAccountId:root};
const moveWorkspaceOnly=process.argv.includes('--move-workspace');
const deviceToolsOnly=process.argv.includes('--device-tools');
let handleDevice, activeDeviceScene='subagent-test-scene';
const folderRules=process.argv.includes('--folder-rules');
const taskOnce=folderRules||process.argv.includes('--task-once');
const sharedSandbox=taskOnce || process.argv.includes('--shared-sandbox');
const accessModeOnly=process.argv.includes('--access-mode');
const fileRefusalOnly=process.argv.includes('--file-refusal');
const permissionRecovery=fileRefusalOnly || deviceToolsOnly || accessModeOnly || sharedSandbox || moveWorkspaceOnly || process.argv.includes('--permission-recovery');
const defaultWorkDirectoryOnly=process.argv.includes('--work-default-directory');
let workNetwork, openWorkNetwork, taskReview;
const dialogs=[];
const externalProject=path.join(root,'external project');
if (deviceToolsOnly || defaultWorkDirectoryOnly || moveWorkspaceOnly || sharedSandbox) {
 const workModule=path.join(root,'work-network.cjs');
 await build({stdin:{contents:`export { WorkNetwork } from './desktop/main/work/network';
 export { ToolApproval } from './desktop/main/chat/tool-approval';
 export { publicSceneTasks } from './desktop/main/subagent/tasks';
 export { subagentModelGroups } from './desktop/main/work/model-selection';`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'cjs',outfile:workModule});
 const {WorkNetwork,publicSceneTasks,subagentModelGroups}=createRequire(import.meta.url)(workModule);
 taskReview=new ToolApproval(async prompt=>{
  if(deviceToolsOnly && prompt.scope==='website'){
   dialogs.push(prompt.detail);
   return dialogs.length===1?true:'always';
  }
  assert.equal(prompt.workGrant,'sandbox');
  dialogs.push(prompt.items?.length??1);
  if(folderRules && dialogs.length===2)return 'always';
  if(!taskOnce && dialogs.length===1)throw Error('window closed');
  if(taskOnce || dialogs.length>3)return prompt.items?{individual:false,choices:prompt.items.map(({id})=>({id,choice:'once'}))}:true;
  return prompt.items?{individual:false,choices:prompt.items.map(({id})=>({id,choice:'always'}))}:'always';
 });
 openWorkNetwork=(defaultWorkspace=workspace)=>{
  const endpoint=defaultWorkDirectoryOnly?desktopEndpoint:'fixture';
  const scene='subagent-test-scene';
  const network=new WorkNetwork(()=> 'beings://desktop/',()=>({directory:root,endpoint,pid:child.pid,workspace:defaultWorkspace,
    ...(sharedSandbox||deviceToolsOnly?{subject:permissionSubject(permissionConnection)}:{})}));
  network.sceneIds=()=>[scene];
  network.subagentModels=async()=>subagentModelGroups(await readSubagentConfig(root,{endpoint,portalConfigPath:configFile}),['hosted-a','hosted-b']);
  network.readTasks=async()=>({endpoint,subagentReady:true,tasks:publicSceneTasks(
   JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8').catch(error=>{
    if(error.code==='ENOENT')return '{"tasks":[]}';throw error;
   })),new Set([scene]),[],permissionSubject(permissionConnection))});
  network.readDetails=async(_endpoint,ids)=>Promise.all(ids.map(async taskId=>({
   taskId,steps:[{kind:'message',output:await readFinal(taskId,12000)}],
  })));
  return network;
 };
}
let workspace=path.join(root,'中文 workspace');await mkdir(workspace);
const configFile=path.join(root,'portal.toml');
const windows=process.platform==='win32';
const compactionOnly=process.argv.includes('--compaction-only');
const computerOnly=process.argv.includes('--computer-only');
let compactionModel;
const budgetOnly=process.argv.includes('--budget-only');
const binary=path.resolve(process.env.PORTAL_SUBAGENT_BINARY|| (windows ? 'resources/heart-portal.exe' : 'resources/heart-portal'));
const sourceRuntime=process.env.PORTAL_SUBAGENT_RUNTIME||path.join(path.dirname(binary),'portal-runtime');
const runtimeManifest=JSON.parse(await readFile(path.join(sourceRuntime,'runtime.json'),'utf8'));
// An explicitly supplied runtime is already provisioned. Default runs exercise installation too.
const sharedRuntime=process.env.PORTAL_SUBAGENT_RUNTIME ? path.resolve(sourceRuntime) : path.join(root,'portal-runtimes',runtimeManifest.id);
if(!process.env.PORTAL_SUBAGENT_RUNTIME){
 await mkdir(path.dirname(sharedRuntime),{recursive:true});
 await cp(sourceRuntime,sharedRuntime,{recursive:true,verbatimSymlinks:true,mode:constants.COPYFILE_FICLONE});
}
let child,relay,seq=0,diagnostics='',generation=0,webToolsAvailable=false,denyWebExchange=false,inheritModel=true,permissionMode;
let releaseWorkDirectory, workDirectoryGate;
let exchangeGate, webCatalogReads=0, longReads=0, releaseLive, interruptedModelClosed=false;
let releaseStressStream, approvalDisconnected=false, waitingReview;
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
let archiveReply,archiveWorkdir;
const archiveReads=[];
const reworkQuestions={
 reworkDetails:'报告标题和日期都要改吗？',
 reworkPath:"Please provide the missing path. I haven't changed any files.",
};
const loopEdit=old_text=>['portal_file_edit',{path:'loop.txt',old_text,new_text:'verified'}];
const steps={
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
 files:[['portal_file_write',{path:'edit.txt',content:'before 你好'}],['portal_file_edit',{path:'edit.txt',edits:[{old_text:'before',new_text:'after'}]}],['portal_file_read',{path:'edit.txt'}]],
 reviewProtected:[['portal_file_write',{path:'.env.denied.txt',content:'must not replace'}]],
 reviewCommand:[['portal_exec',script('echo reviewed-command')]],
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
 switchApproval:[['portal_file_write',{path:'lookup/disabled.txt',append:true,content:'late'}]],
 recoveryDenied:[['portal_file_write',{path:'lookup/denied.txt',append:true,content:'denied change'}]],
 resumedRefusal:[
  ['portal_file_write',{path:'lookup/denied.txt',content:'denied change'}],
  ['portal_file_edit',{path:'lookup/denied.txt',old_text:'original',new_text:'denied retry'}],
 ],
 recoveryList:[['portal_file_list',{path:'lookup'}]],
 otherGrantAccount:[['portal_file_list',{path:'lookup'}]],
 recoverySearch:[['portal_search',{path:'lookup',pattern:'query'}]],
 recoveryRead:[['portal_file_read',{path:'resume.txt'}]],
 recoveryEdit:[['portal_file_edit',{path:'resume.txt',edits:[{old_text:'frozen',new_text:'revised'}]}]],
 recoveryAppend:[['portal_file_write',{path:'resume.txt',append:true,content:'!'}]],
 recoveryCopy:[['portal_file_copy',{path:'resume.txt',destination:'staged.txt'}]],
 moveSource:[['portal_file_write',{path:'original.md',content:'never copy this',create_only:true}]],
 moveDestination:[['portal_file_write',{path:'remaining.md',content:'only this remaining work',create_only:true}]],
 settingsResume:[['portal_file_write',{path:'after-settings.txt',content:'confirmed'}]],
 conflictSave:[['portal_file_write',{path:'delivery.md',content:'preserved draft',create_only:true}]],
 conflictCancel:[['portal_file_write',{path:'summary',content:'never delivered',create_only:true}]],
 recovery:[['portal_file_write',{path:'resume.txt',content:'original frozen output'}]],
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
 if(deviceToolsOnly && name==='web_read')return Response.json({content:[{type:'text',text:'fixture page'}]});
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
  if(deviceToolsOnly && d.verb==='security-approve' && JSON.parse(d.args).isolation==='public-site-read'){
   res.end(JSON.stringify({text:await taskReview.request(d,new AbortController().signal)}));return;
  }
  if(deviceToolsOnly && d.verb==='device-action'){
   const controller=new AbortController();
   res.once('close',()=>controller.abort());
   try { res.end(JSON.stringify({text:await handleDevice(d,controller.signal)})); }
   catch(error){res.end(JSON.stringify({error:error.message}));}
   return;
  }
  if(defaultWorkDirectoryOnly && d.verb==='work'){
   try { res.end(JSON.stringify({text:await workNetwork.context(d.args,undefined,d.sceneId)})); }
   catch(error){res.end(JSON.stringify({error:error.message}));}
   return;
  }
  if(d.verb==='home-web'){
   assert.ok([null,'subagent-test-scene','isolated-scene'].includes(d.sceneId));
   const args=JSON.parse(d.args);webRequests.push(args);
   try { res.end(JSON.stringify({text:await homeWeb.execute(d.args,AbortSignal.timeout(35000))})); }
   catch(error) { res.end(JSON.stringify({error:error.message})); }
   return;
  }
  if(d.verb==='chat-active'){
   res.end(JSON.stringify({text:chatProxy?.submissions.get(d.args)?.scene===d.sceneId?'active':'expired'}));return;
  }
  if(sharedSandbox){
   const signal=new AbortController().signal;
   const respond=promise=>promise.then(text=>res.end(JSON.stringify({text})),error=>res.end(JSON.stringify({error:error.message})));
   if(d.verb==='sandbox-active')return respond(workNetwork.sandboxActive(d.args,d.sceneId));
   const body=JSON.parse(d.args);
   if(d.verb==='sandbox-review')return respond(workNetwork.reviewWork({boundary:body.sandbox,resourceRevision:body.resourceRevision,arguments:body.arguments},d.sceneId,signal,
    {submission:{},current:()=>true,confirm:async()=>{dialogs.push('chat');return taskOnce?true:'always';}}));
   if(body.taskSandbox){
    const {boundary,subject,id}=body.taskSandbox;
    if(d.verb!=='sandbox-access')assert.equal(id,body.taskId??body.managedTask);
    return respond(workNetwork.taskSandbox(subject,d.sceneId,boundary,signal,
      d.verb==='sandbox-access'?undefined:scope=>taskReview.request(d,signal,scope)));
   }
  }
  if(d.verb==='sandbox-access'){res.end(JSON.stringify({text:'missing'}));return;}
  approvals.push(d);
  const group=JSON.parse(d.args);
  if(group.tool==='portal_subagent_control' && group.arguments.action==='retry' &&
     approvals.filter(entry=>JSON.parse(entry.args).tool==='portal_subagent_control' &&
       JSON.parse(entry.args).arguments.task_id===group.arguments.task_id).length===1){
   res.end(JSON.stringify({text:'deny'}));return;
  }
  if(group.items){
   const {items,taskId}=group;
   if(permissionRecovery && items.some(item=>item.tool==='portal_file_write' && path.basename(item.target)==='groupResume-accepted.txt') &&
      approvals.filter(a=>JSON.parse(a.args).taskId===taskId).length===1){
    res.end(JSON.stringify({error:'window closed'}));return;
   }
   const choices=items.map(item=>({id:item.requestId,choice:item.target.includes('refuse') || item.target.includes('denied.txt')?'deny':
     permissionRecovery && item.tool==='portal_file_read'?'always':'once'}));
   res.end(JSON.stringify({text:JSON.stringify(choices)}));return;
  }
  if(permissionRecovery && (d.args.includes('resume.txt') || d.args.includes('lookup')) && !JSON.parse(d.args).arguments.create_only &&
     approvals.filter(a=>JSON.parse(a.args).requestId===JSON.parse(d.args).requestId).length===1){
    res.end(JSON.stringify({error:'window closed'}));return;
  }
  if(permissionRecovery && (d.args.includes('after-settings.txt') || (d.args.includes('resume.txt') && approvals.length===1))){res.end(JSON.stringify({error:'window closed'}));return;}
  if(waitingReview && d.verb==='security-approve'){
   const abort=new AbortController();
   res.once('close',()=>{
    if(!res.writableEnded) {
     approvalDisconnected=true;
     abort.abort();
    }
   });
   try {res.end(JSON.stringify({text:await waitingReview.request(d,abort.signal)}));}
   catch(error){if(!abort.signal.aborted)res.end(JSON.stringify({error:error.message}));}
   return;
  }
  if(d.args.includes('held-approval.txt')){
   res.once('close',()=>{approvalDisconnected=true;});
   held.push(res);return;
  }
  if(permissionRecovery && JSON.parse(d.args).tool==='portal_file_list'){
   const {rememberPath,target}=JSON.parse(d.args);
   assert.equal(rememberPath,target);
   res.end(JSON.stringify({text:'allow-always'}));return;
  }
  res.end(JSON.stringify({text:d.args.includes('denied.txt')?'deny':'allow-once'}));return;
 }
 if(req.url?.includes('/v1/chat/completions')){
  let raw='';for await(const b of req)raw+=b;const d=JSON.parse(raw);if(d.stream===false){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'OK'},finish_reason:'stop'}]}));return;}const text=JSON.stringify(d.messages);
  if(compactionModel)return compactionModel(d,res);
  const promptIndex=d.messages.findLastIndex(message=>message.role==='user'&&/CASE:[A-Za-z]+/.test(JSON.stringify(message.content)));
  const name=JSON.stringify(d.messages[promptIndex]?.content||'').match(/CASE:([A-Za-z]+)/)?.[1]||'unknown';
  const currentMessages=d.messages.slice(promptIndex+1);
  if(name==='unknown'){res.setHeader('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');return;}
  if(name==='moveDestination'||name==='moveFollowup'){
    assert.doesNotMatch(text,/CASE:moveSource|never copy this|fixture project instructions/);
    if(name==='moveFollowup')assert.match(text,/CASE:moveDestination/);
  }
  if(name==='workDirectoryA' && workDirectoryGate) await workDirectoryGate;
  if(name==='workDirectoryUpdate'){
   const history=d.messages.slice(0,promptIndex).filter(message=>message.role==='assistant');
   for(const previous of ['[交付文件](report.txt)',...Object.values(reworkQuestions)])
    assert.ok(history.some(message=>JSON.stringify(message.content).includes(previous)),previous);
  }
  requests.push({case:name,mode:permissionMode,model:d.model,tools:d.tools?.map(t=>t.function.name),authorized:req.headers.authorization===(name==='otherGrantAccount'?'Bearer alternate-fixture-key':'Bearer fixture-model-key')});
  if(name==='readImage' && currentMessages.some(message=>message.role==='tool')){
   assert.match(text,/original 2200x22, displayed at 2000x20/);
   assert.match(text,/data:image\/png;base64,/);
  }
  if(name==='fileTools') assert.equal(d.reasoning_effort,undefined,'custom endpoints keep their default off behavior');
  if(name==='files'){
   const system=d.messages.find(message=>['developer','system'].includes(message.role)).content;
   assert.match(system,/Available tools:\n[\s\S]*- portal_file_read:/);
   assert.match(system,/fixture project instructions/);
   assert.match(system,/pnpm.*openpyxl.*pypdf/);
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
  if(['historyIsolated','otherSubject'].includes(name)) assert.doesNotMatch(text,/prior artifact: Moss Report|moss-verified-tool-result/);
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
  if((name==='recoveryDenied'||name==='resumedRefusal') && index)assert.match(JSON.stringify(results[0].content),/denied this operation/i);
  let batch;
  let step=computerModelStep(name,d.tools??[],results,currentMessages)??steps[name]?.[index];
  let archiveAnswer;
  if(name==='archiveWorker'||name==='archiveConsumer'){
   const prompt=d.messages[promptIndex].content.map(block=>block.text).join("\n");
   const pass=prompt.match(/WORK_REVIEW_PASS sub_[\w-]+/)?.[0];
   if(!pass && name==='archiveWorker') archiveAnswer=archiveReply;
   else {
    const file=prompt.split('\n').find(line=>line.endsWith('agenda.txt')&&line.includes('deliveries'));
    assert.ok(file,prompt);
    assert.ok(!prompt.includes('attendance.csv'));
    if(!index){
     if(pass)await writeFile(path.join(archiveWorkdir,'agenda.txt'),'CHANGED');
     step=['portal_file_read',{path:file}];
    } else {
     assert.match(results[0].content,/CONFIRMED/);
     archiveReads.push(file);
     archiveAnswer=pass||'已核对';
    }
   }
  }
  if(name==='computerParallelScreenshot'&&!index) batch=[step,['portal_file_list',{}]];
  if(name==='modeMount'){
   if(!index)batch=[['portal_exec',script('echo unexpected > moved/late.txt')]];
   else assert.match(JSON.stringify(results[0].content),/protected resource/);
  }
  if(name==='partialReplace' || name==='modeBatch'){
   if(!index)batch=[['portal_file_read',{path:'source-note.txt'}],
     ['portal_file_write',{path:'early.txt',content:'completed early',create_only:true}],
     ['portal_file_write',{path:'lookup/.env.denied.txt',content:'must not replace'}]];
   else {
    assert.equal(index,3);
    assert.match(JSON.stringify(results[0].content),/batch evidence/);
    assert.match(JSON.stringify(results[1].content),/Created new file/);
    assert.match(JSON.stringify(results[2].content),/denied this operation/i);
   }
  }
  if(name==='conflictBatch'){
   if(!index)batch=[['portal_file_write',{path:'existing.txt',content:'blocked',create_only:true}],
     ['portal_file_write',{path:'independent.txt',content:'other result',create_only:true}],
     ['portal_file_read',{path:'source-note.txt'}]];
   else {
    assert([3,4].includes(index));
    assert.match(JSON.stringify(results[0].content),/cancelled delivery/i);
    assert.match(JSON.stringify(results[1].content),/Created new file/);
    assert.match(JSON.stringify(results[2].content),/contents unavailable/i);
    assert(!JSON.stringify(results).includes('batch evidence'));
    const ids=currentMessages.flatMap(message=>message.tool_calls?.map(call=>call.id)??[]);
    assert.deepEqual(results.map(result=>result.tool_call_id),ids);
    if(index===3)batch=[['portal_file_write',{path:'later.md',content:'remaining result',create_only:true}]];
    else assert.match(JSON.stringify(results[3].content),/Created new file/);
   }
  }
  if(name==='stagedScope'){
   const nested=path.join(externalProject,'nested');
   if(!index)batch=[['portal_exec',script('echo stage',{workdir:'lookup'})]];
   else if(index===1){
    assert.match(results[0].content,/stage/);
    batch=[['portal_file_read',{path:'lookup/input.txt'}],['portal_file_read',{path:'source-note.txt'}]];
   }else if(index===3){
    assert.match(results[1].content,/current input/);
    assert.match(results[2].content,/shared source/);
    batch=[['portal_file_list',{path:nested}],['portal_file_read',{path:path.join(externalProject,'input.txt')}],
     ['portal_file_read',{path:path.join(nested,'note.txt')}]];
   }else if(index===6){
    assert.match(results[3].content,/note.txt/);
    assert.match(results[4].content,/external input/);
    assert.match(results[5].content,/inside nested/);
    batch=[['portal_exec',script('pnpm --dir "'+externalProject+'" run build')]];
   }else if(index===7){
    assert.match(results[6].content,/actual project/);
    batch=[['portal_exec',script('echo nested-command',{workdir:nested})]];
   }else {assert.equal(index,8);assert.match(results[7].content,/nested-command/);}
  }
  if(name==='folderBlocked'){
   if(!index)batch=[['portal_file_read',{path:path.join(externalProject,'input.txt')}]];
   else if(index===1){
    assert.doesNotMatch(JSON.stringify(results[0].content),/folder content/);
    assert.match(JSON.stringify(results[0].content),/prohibited|denied|restricted/i);
    batch=[['portal_exec',script('echo blocked > forbidden.txt',{workdir:externalProject})]];
   }else assert.equal(index,2);
  }
  if(name==='folderPolicy'){
   if(!index)batch=[['portal_file_read',{path:path.join(externalProject,'input.txt')}],['portal_file_list',{path:externalProject}]];
   else if(index===2){
    assert.match(results[0].content,/folder content/);
    assert.match(results[1].content,/input.txt/);
    batch=[['portal_file_write',{path:'output.txt',content:'first report'}]];
   }else if(index===3){
    batch=[['portal_file_edit',{path:'output.txt',old_text:'first',new_text:'final'}],
           ['portal_file_write',{path:'nested/another.txt',content:'another report'}]];
   }else if(index===5){
    batch=[['portal_file_write',{path:'nested/another.txt',content:'stale',expected_sha256:'0'.repeat(64)}]];
   }else if(index===6){
    assert.match(JSON.stringify(results[5].content),/changed since it was read/i);
    batch=[['portal_exec',script('echo folder-policy',{workdir:'nested'})]];
   }else {assert.equal(index,7);assert.match(results[6].content,/folder-policy/);}
  }
  if(name==='firstCommand'){
   const systemKeys=['PROCESSOR_ARCHITECTURE','ProgramFiles','ProgramFiles(x86)','SystemDrive'];
   const facts=systemKeys.map(key=>process.env[key]).join('|');
   const inspect=windows?'if ($env:PORTAL_TEST_PRIVATE -or $env:HEART_PORTAL_PS_SOURCE -or (Get-Command Get-PortalEnvironment -ErrorAction Ignore)) {throw "unexpected sandbox environment"}; Write-Output "' + systemKeys.map(key=>'$'+'{env:'+key+'}').join('|')+'"; ':'';
   if(!index){
    const prompt=JSON.stringify(d.messages[promptIndex].content);
    assert(prompt.includes('Proposed tool working directory (subject to approval): '+JSON.stringify(externalProject).slice(1,-1)), 'work prompt must name the proposed project');
    batch=[['portal_exec',script(windows?inspect+'Get-Content input.txt':'cat input.txt')]];
   }
   else if(index===1){
    assert.match(results[0].content,/external input/);
    if(windows){
     assert.doesNotMatch(d.tools.find(t=>t.function.name==='portal_exec').function.description,/Get-PortalEnvironment|TrackFileAccess|PreferredToolArchitecture/);
     assert(results[0].content.includes(facts),'sandbox must preserve native architecture and installation roots');
    }
    batch=[['portal_file_list',{path:externalProject}],['portal_file_write',{path:'from-command.txt',content:'created'}]];
   }else if(index===3){
    assert.match(results[1].content,/input.txt/);
    batch=[['portal_exec',script(windows?'Get-Content ../from-command.txt':'cat ../from-command.txt',{workdir:'nested'})]];
   }else {assert.equal(index,4);assert.match(results[3].content,/created/);}
  }
  if(name==='firstFile'){
   if(!index)batch=[['portal_file_read',{path:path.join(externalProject,'nested','note.txt')}]];
   else if(index===1){
    assert.match(results[0].content,/inside nested/);
    batch=[['portal_exec',script('node -e "require(\'node:fs\').writeFileSync(\'checked.txt\',\'done\')"')]];
   }else assert.equal(index,2);
  }
  if(['outsideOnce','outsideNext'].includes(name)){
   if(!index)batch=[['portal_file_list',{path:externalProject}]];
   else if(index===1){
    assert.match(results[0].content,/input.txt/);
    batch=[['portal_file_read',{path:'input.txt'}],['portal_file_write',{path:name+'.txt',content:'created'}]];
   }else if(index===3){
    assert.match(results[1].content,/external input/);
    batch=[['portal_exec',script(windows?'Get-Content '+name+'.txt':'cat '+name+'.txt')]];
   }else {assert.equal(index,4);assert.match(results[3].content,/created/);}
  }
  if(['sharedResume','sharedLive','sharedAgain','sharedWork','sharedItem'].includes(name)){
   if(!index)batch=[['portal_file_list',{path:'.'}],['portal_file_read',{path:'lookup/input.txt'}],
    ['portal_file_read',{path:'source-note.txt'}]];
   else if(index===3){
    assert.match(results[1].content,/current input/);
    assert.match(results[2].content,/shared source/);
    batch=[['portal_file_write',{path:'lookup/'+name+'.txt',content:taskOnce?'created'.repeat(3000):'created'}]];
   }else if(index===4)batch=[['portal_exec',script('echo child-command')]];
   else if(index===5 && taskOnce){
    assert.match(results[4].content,/child-command/);
    batch=[['portal_file_write',{path:'lookup/'+name+'.txt',content:'updated'.repeat(3000)+' report'}]];
   }else if(index===6 && taskOnce){
    batch=[['portal_file_edit',{path:'lookup/'+name+'.txt',old_text:'updated'.repeat(3000),new_text:'final'}]];
   }else if(taskOnce)assert.equal(index,7);
   else {assert.equal(index,5);assert.match(results[4].content,/child-command/);}
  }
  if(name==='groupGrants'){
   if(!index) batch=['groupLive','groupResume'].map(prefix=>['portal_file_read',{path:prefix+'-accepted.txt'}]);
   else {
    assert.equal(index,2);
    for(const result of results)assert.match(result.content,/accepted/);
   }
  }
  if(['groupLive','groupResume'].includes(name)){
   if(!index) batch=[['portal_file_read',{path:'source-note.txt'}],
     ['portal_file_write',{path:name+'-refuse.txt',content:'do not create'}],
     ['portal_file_write',{path:name+'-accepted.txt',content:'accepted'}]];
   else {
    assert.equal(index,3);
    const calls=currentMessages.find(m=>m.role==='assistant' && m.tool_calls?.length).tool_calls;
    assert.deepEqual(results.map(result=>result.tool_call_id),calls.map(call=>call.id));
    assert.match(JSON.stringify(results[0].content),/batch evidence/);
    assert.match(JSON.stringify(results[1].content),/denied/i);
   }
  }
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
  if(index===1 && name==='python')assert.match(results[0].content,/PYTHON_TASK_OK/);
  if(index===1 && name==='node')assert.match(results[0].content,/NODE_TASK_OK/);
  if(name==='processActions'&&index>0){
   const session_id=JSON.parse(results[0].content).session_id;
   if(index===1)step=['portal_process',{action:'list'}];
   if(index===2){
    assert.ok(JSON.parse(results[1].content).sessions.some(row=>Object.values(row).includes(session_id)));
    step=['portal_process',{action:'write',session_id,data:'TOOL84\n'}];
   }
   if(index===3)step=['portal_process',{action:'poll',session_id,timeout_ms:30000}];
   if(index===4){
    assert.match(JSON.parse(results[3].content).output,/TOOL84/,JSON.stringify(results.map(r=>r.content)));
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
  // A concurrent model request must not change this stream's completion ID.
  const id='fixture-'+requests.length;
  const chunk=(delta,finish=null,flushed)=>res.write('data: '+JSON.stringify({id,object:'chat.completion.chunk',created:1,model:d.model,choices:[{index:0,delta,finish_reason:finish}]})+'\n\n',flushed);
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
    await new Promise((resolve,reject)=>chunk({...(i===0?{role:'assistant'}:{}),content:stressChunk},null,
     error=>error?reject(error):resolve()));
   }
   chunk({},'stop');
  }else if(step||batch){chunk({role:'assistant',tool_calls:(batch??[step]).map(([tool,args],position)=>({index:position,id:`call_${name}_${index}_${position}`,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}))});chunk({},name==='clippedWrite'&&index===0?'length':'tool_calls');}
  else if(archiveAnswer){chunk({role:'assistant',content:archiveAnswer});chunk({},'stop');}
  else if(reworkQuestions[name]){chunk({role:'assistant',content:reworkQuestions[name]});chunk({},'stop');}
  else {chunk({role:'assistant',content:name.startsWith('workDirectory')?'[交付文件]('+(name==='workDirectoryRework'?'revised.txt':'report.txt')+')':name==='webDenied'?loginHint:name==='deliveryRejected'?completeResult:name==='complexPipeline'?results.at(-1).content:'CASE_DONE:'+name});chunk({},'stop');}
  res.write('data: '+JSON.stringify({id,object:'chat.completion.chunk',created:1,model:d.model,choices:[],usage:name==='budget'?{prompt_tokens:450000,completion_tokens:100,total_tokens:450100,prompt_tokens_details:{cached_tokens:400000}}:{prompt_tokens:20,completion_tokens:10,total_tokens:30}})+'\n\n');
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
await mkdir(path.join(root,'profile'),{recursive:true});
const desktopEndpoint='http://127.0.0.1:'+port+'/fixture';
const registration=path.join(root,'profile/client.json');
const clientServer=defaultWorkDirectoryOnly ? new ClientCommandServer(registration,()=>desktopEndpoint,{
 'chat-active':({args,sceneId})=>chatProxy?.submissions.get(args)?.scene===sceneId?'active':'expired',
 'security-approve':(request,signal)=>new ToolApproval(async prompt=>{
    dialogs.push(prompt.scope);
    return true;
 }).request(request,signal),
 'workdir-check':({endpoint,args})=>workNetwork.checkWorkdir(endpoint,args),
 'home-web':(request,signal)=>homeWeb.execute(request.args,signal),
}):undefined;
if(clientServer) await clientServer.start();
else await writeFile(registration,JSON.stringify({port,token:'test-approval'}));
const until=async(fn,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out: '+diagnostics.slice(-5000));};
const rpc=(method,params,meta)=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('RPC timed out '+method));},20000);pending.set(id,{resolve,reject,timer});relay.send(JSON.stringify({jsonrpc:'2.0',id,method,params,meta}));});
// Capture the host-generated ID per stream, including concurrent and cross-scene calls.
async function submitted(name,args,scene='subagent-test-scene',envelope=false){
 let id;
 const proxy=new ChatProxy(()=>permissionConnection,async(_url,init)=>{
  id=init.headers.get('X-Portal-Submission');
  assert(id && id!=='forged' && !init.body.includes(id));
  return new Response(new ReadableStream({}));
 },{scene_id:scene,scene_meta:{}});
 proxy.onSubmission=chatProxy.onSubmission;
 const stream=await proxy.handle(new Request('beings://chat/api/chat/stream',{method:'POST',
  headers:{'X-Portal-Submission':'forged'},body:JSON.stringify({message:args.brief??args.command??args.message??args.action})}));
 assert.equal(stream.status,200);
 submission=id;
 const meta={portal_submission:id,portal_step:name};
 const routing={scene_id:scene};
 try{
  if(taskOnce && name==='portal_subagent_spawn' && /CASE:shared(Live|Work|Item)/.test(args.brief)){
   const main=await rpc('tools/call',{name:'portal_exec',arguments:script('echo main-command'),
    _meta:args.brief.includes('sharedLive')?routing:{...routing,...meta,portal_step:'before'}});
   assert.match(main.content[0].text,/main-command/);
   const review={submissionId:id,submission:{},current:()=>true,confirm:async()=>assert.fail('internal orchestration')};
   const work=async command=>JSON.parse(await workNetwork.reviewWork(command,scene,new AbortController().signal,review));
   if(args.brief.includes('sharedWork')){
    const receipt=await work('start '+JSON.stringify({brief:args.brief,scene_id:scene,executor:'internal'}));
    return {content:[{text:JSON.stringify(receipt)}]};
   }
   if(args.brief.includes('sharedItem')){
    const item=await work('create '+JSON.stringify({title:args.brief,executor:'internal'}));
    const receipt=await work('run '+JSON.stringify({item_id:item.id,scene_id:scene,executor:'internal',request_id:'dispatch'}));
    return {content:[{text:JSON.stringify(receipt)}]};
   }
  }
  const result=await rpc('tools/call',{name,arguments:args,_meta:envelope?meta:{...routing,...meta},
   ...(envelope?{meta:{client:'fixture'}}:{})},envelope?routing:undefined);
  if(taskOnce && name==='portal_subagent_spawn' && args.brief.includes('sharedAgain')){
   await finish(JSON.parse(result.content[0].text));
   const main=await rpc('tools/call',{name:'portal_exec',arguments:script('echo after-child'),
    _meta:{...routing,...meta,portal_step:'after'}});
   assert.match(main.content[0].text,/after-child/);
  }
  return result;
 }finally{await stream.body.cancel();}
}
const call=async(name,args={},scene='subagent-test-scene')=>{
 const r=chatProxy && scene && (name==='portal_subagent_spawn'||name==='portal_exec'||
  (name==='portal_subagent_control' && ['continue','retry','steer','follow_up'].includes(args.action)))
  ?await submitted(name,args,scene)
  :await rpc('tools/call',{name,arguments:args,_meta:{scene_id:scene}});
 assert.notEqual(r.isError,true,JSON.stringify(r));
 const text=r.content[0].text;
 return JSON.parse(name==='portal_exec'?text.split('\n--- stderr ---\n')[0]:text);};
async function stopPortal(signal='SIGTERM'){
 if(!child)return;
 const done=once(child,'exit');
 child.kill(signal);
 await done;
 child=undefined;
}
async function start(mode='full-access',signal='SIGTERM',managed=true){
 await stopPortal(signal);
 const previous=generation;
 const cfg=parse(await readFile(configFile,'utf8')); cfg.security.permission_mode=mode; await writeFile(configFile,stringify(cfg));
 permissionMode=mode;inheritModel=cfg.subagent.inherit_model;
 child=spawn(binary,['--config',configFile,...(deviceToolsOnly?['--name','device-test-override']:[]),'--connect',`http://127.0.0.1:${port}/fixture/?token=local-subagent-test`],{env:{...process.env,...(windows?{PORTAL_TEST_PRIVATE:'sentinel'}:{PATH:'/usr/bin:/bin'}),RUST_LOG:'info',HEART_PORTAL_CLIENT_MANAGED:'1',HEART_PORTAL_PERMISSION_SUBJECT:managed?permissionSubject(permissionConnection):undefined,HEART_PORTAL_RUNTIME_DIR:sharedRuntime,HEART_PORTAL_SUPERVISED:'1',HEART_PORTAL_READY_FILE:path.join(root,'.portal-ready.json'),HEART_PORTAL_READY_NONCE:'work-test',HEART_PORTAL_CLIENT_FILE:path.join(root,'profile/client.json')},stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{diagnostics=(diagnostics+b).slice(-15000);});
 await until(()=>generation>previous);
}
const webPrompts={webSearch:'帮我找 Rust 官方的异步编程文档',webRead:'读一下 https://doc.rust-lang.org/book/ 并概述它的内容',webUnavailable:'帮我查找 Rust 官方文档',webDenied:'帮我查找 Rust 官方文档'};
const spawnCase=async(name,budget={},overrides={},scene)=>call('portal_subagent_spawn',{brief:`CASE:${name} ${webPrompts[name]??'synthetic native test'}`,session:['webLongRead','webReadResume'].includes(name)?'web-research':name,...(inheritModel?{model:'must-be-ignored'}:{}),...(name==='files'?{thinking:'high'}:{}),budget:{max_turns:10,max_tokens:10000,timeout_secs:60,...budget},...overrides},scene);
const finish=async(task,ms=40000)=>until(async()=>{const s=await call('portal_subagent_status',{task_id:task.task_id});return s.status==='running'||(!permissionRecovery && s.status==='waiting_approval')?false:s;},ms);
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
async function runDefaultWorkDirectoryCases(handlers) {
 workNetwork=openWorkNetwork();
 const scene_id='subagent-test-scene';
 const foreign=path.join(root,'unregistered');
 await mkdir(foreign);
 const rejected=await submitted('portal_subagent_spawn',{brief:'CASE:unregistered',workdir:foreign},scene_id);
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
 const savedTasks=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8')).tasks;
 for (const [task,content] of [[first,'Independent work A'],[second,'Independent work B'],[third,'Work in a project without a folder']]){
  const creations=savedTasks.find(row=>row.task_id===task.id).creations;
  assert.deepEqual(Object.values(creations),[{created:true,sha256:createHash('sha256').update(content).digest('hex')}]);
  // Rust canonical paths and Desktop display paths may use different Windows namespaces.
  const expected=path.toNamespacedPath(path.join(task.workdir,'report.txt'));
  assert.equal(path.toNamespacedPath(Object.keys(creations)[0]),expected);
  const result=snapshot.results.entries.find(entry=>entry.taskId===task.id);
  assert.equal(path.toNamespacedPath(path.dirname(path.dirname(task.workdir))),path.toNamespacedPath(path.dirname(snapshot.workspace.managedRoot)));
  assert.equal(path.toNamespacedPath(result.files[0].source),path.toNamespacedPath(path.join(task.workdir,'report.txt')));
  assert.equal(await readFile(result.files[0].source,'utf8'),content);
  assert.equal(path.dirname(path.dirname(result.files[0].path)),path.join(root,'work-projects','deliveries'));
  const download=await workNetwork.handle(new Request('beings://desktop/api/work/results/'+result.id+'/files/0',{
   headers:{'X-Being-Endpoint':desktopEndpoint},
  }));
  assert.equal(download.status,200);
  assert.equal(await readFile((await download.json()).path,'utf8'),content);
  const copy=await post('work/items/'+result.workItemId+'/file-copy',{resultId:result.id,source:result.files[0].source});
  assert.equal(path.toNamespacedPath(path.dirname(copy.path)),path.toNamespacedPath(task.workdir));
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
 assert.equal(path.toNamespacedPath(path.dirname(path.dirname(standalone.workdir))),path.toNamespacedPath(path.dirname(snapshot.workspace.managedRoot)));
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

 // Two completed follow-up turns asked for input. Only the third revises the original file.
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
 const reworkRequest='CASE:reworkDetails 请调整报告。文本交付标注 WORK_DELIVERED，缺少信息标注 WORK_NEEDS_INPUT。';
 await workNetwork.context('send '+JSON.stringify({task_id:second.id,scene_id,message:reworkRequest}));
 for(const [question,note] of [
  [reworkQuestions.reworkDetails,'CASE:reworkPath 将报告改成 Revised work B'],
  [reworkQuestions.reworkPath,'CASE:workDirectoryUpdate 修改 report.txt'],
 ]){
  await collectFollowUp();
  const [issue]=await blockers();
  assert.equal(issue.needsInput,true);
  assert.equal(issue.itemId,itemB.id);
  assert.equal(issue.taskId,reworkTurns.at(-1));
  assert.ok(issue.reason.includes(question),issue.reason);
  workNetwork=openWorkNetwork();
  await workNetwork.collectResults();
  const blocked=await reworkItem();
  assert.equal(blocked.stage,'blocked');
  assert.equal(blocked.executions.at(-1).status,'done');
  assert.equal(blocked.executions.at(-1).needsInput,true);
  assert.deepEqual(blocked.executions.map(run=>run.taskId),reworkTurns);
  assert.deepEqual(blocked.executions.filter(run=>run.deliveryVersion).map(run=>run.resultId),[original.id]);
  assert.equal(await readFile(original.files[0].source,'utf8'),'Independent work B');
  await post('work/items/'+itemB.id+'/acceptance',{resultId:original.id,expectedVersion:original.planVersion},409);
  await post('work/blockers',{id:issue.id,action:'retry',note:'   '},400);
  assert.deepEqual(await blockers(),[issue]);
  await post('work/blockers',{id:issue.id,action:'retry',note});
 }
 await collectFollowUp();
 workNetwork=openWorkNetwork();
 await workNetwork.collectResults();
 const revised=await reworkItem();
 assert.deepEqual(await blockers(),[]);
 assert.equal(revised.stage,'review');
 assert.equal(revised.latestCallback,'suppressed');
 assert.ok(reworkTurns.every(id=>!callbacks.some(row=>row.task_id===id)));
 console.log('PASS disabled task sends no Pi callback across rework, blocker recovery and restart');
 assert.deepEqual(revised.runIds,[second.id]);
 assert.deepEqual((await workNetwork.readTasks()).tasks.filter(task=>task.session===second.session).map(task=>task.id),reworkTurns);
 assert.deepEqual(revised.executions.map(run=>run.deliveryVersion),[1,undefined,undefined,2]);
 const update=revised.executions.at(-1).files[0];
 assert.equal(update.source,original.files[0].source);
 assert.equal(await readFile(original.files[0].path,'utf8'),'Independent work B');
 assert.equal(await readFile(update.path,'utf8'),'Revised work B');
 console.log('PASS two clarification turns preserve v1 across Work restarts, then resume the same Pi session for v2');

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
 assert.equal(done.executionDirectory.directory,path.join(snapshot.workspace.managedRoot,extra.id));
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
  const migrated=await handlers['beings:access-mode']();
  if(!migrated.full) await handlers['beings:change-access-mode'](migrated.scope,migrated.revision,true);
 } finally { release(); }
 await rename(old,old+'-offline');
 workNetwork=openWorkNetwork();
 const moved=await workNetwork.snapshot();
 const expected=path.join(workspace,path.relative(path.toNamespacedPath(old),path.toNamespacedPath(third.workdir)));
 assert.equal(moved.workspace.directory,workspace);
 assert.equal(moved.items.find(row=>row.id===grouped.id).executionDirectory.directory,expected);
 assert.equal(moved.items.find(row=>row.id===extra.id).executionDirectory.directory,path.join(moved.workspace.managedRoot,extra.id));
 const movedReport=moved.results.entries.find(row=>row.taskId===third.id).files[0];
 assert.equal(movedReport.source,path.join(expected,'report.txt'));
 assert.equal(await readFile(movedReport.path,'utf8'),'Work in a project without a folder');
 const initialProjectSteps=steps.workDirectoryProject;
 steps.workDirectoryProject=[['portal_file_edit',{path:'report.txt',old_text:'Work in a project without a folder',new_text:'Revised after migration'}]];
 const retry=await post('work/items/'+grouped.id+'/runs',{scene_id,executor:'internal',request_id:'post-move'});
 assert.equal((await finish(retry)).status,'done');
 await workNetwork.collectResults();
 const afterMove=await workNetwork.snapshot();
 assert.equal(path.toNamespacedPath(afterMove.tasks.find(task=>task.id===retry.task_id).workdir),path.toNamespacedPath(expected));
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
 for(const request_id of ['missing','error','valid']){
  archiveReply=request_id==='error'?'网络错误，请稍后重试。':'本轮交付：[议程](agenda.txt)。其他任务：`attendance.csv`。';
  steps.archiveWorker=request_id==='valid'?[['portal_file_write',{path:'agenda.txt',content:'CONFIRMED'}]]:
   request_id==='missing'?[['portal_file_write',{path:'attendance.csv',content:'UNRELATED'}]]:[];
  const launch=await post(upstream+'runs',{scene_id,executor:'internal',request_id});
  assert.equal((await finish(launch)).status,'done');
  await workNetwork.collectResults();
  const owner=await readItem(source);
  if(request_id==='valid')break;
  archiveWorkdir=owner.executionDirectory.directory;
  assert.equal(owner.stage,'blocked');
  assert.equal(owner.executions.at(-1).files,undefined);
  assert.ok((await blockers()).some(row=>row.reason.includes('agenda.txt')));
  await post(upstream+'acceptance',{resultId:launch.task_id,expectedVersion:1},409);
  assert.equal((await readItem(consumer)).stage,'todo');
  workNetwork=openWorkNetwork();
 }
 await workNetwork.collectResults();
 const pending=await readItem(source);
 const master=pending.executions.at(-1);
 assert.equal(master.deliveryVersion,1);
 assert.equal(master.files.length,1);
 assert.equal((await finish({task_id:pending.activeRun.taskId})).status,'done');
 await workNetwork.collectResults();
 assert.equal((await readItem(source)).acceptedResultId,master.resultId);
 await post(upstream+'artifacts',{value:'attendance.csv'});
 workNetwork=openWorkNetwork();
 await workNetwork.collectResults();
 assert.equal((await readItem(source)).executions.find(row=>row.resultId===master.resultId).files.length,1);
 assert.equal((await finish({task_id:(await readItem(consumer)).activeRun.taskId})).status,'done');
 await workNetwork.collectResults();
 assert.deepEqual(archiveReads,[master.files[0].path,master.files[0].path]);
 console.log('PASS missing and error replies blocked, reviewer and consumer read only accepted bytes after source change and late artifact (real Portal + Pi)');
 workNetwork=openWorkNetwork(workspace);
 steps.workDirectoryProject=initialProjectSteps;
 const configured=await post('subagent/tasks',{brief:'CASE:workDirectoryProject',scene_id});
 assert.equal((await finish(configured)).status,'done');
 const configuredSnapshot=await workNetwork.snapshot();
 const sessionDir=await realpath(configuredSnapshot.tasks.find(task=>task.id===configured.task_id).workdir);
 assert.equal(path.dirname(sessionDir),await realpath(configuredSnapshot.workspace.managedRoot));
 assert.equal(await readFile(path.join(sessionDir,'report.txt'),'utf8'),'Work in a project without a folder');
 assert(!configuredSnapshot.projects.some(project=>project.directory===workspace));
 console.log('PASS isolated session under the configured workspace, no project registration');
 report.cases.push({name:'work-default-directory',status:'done'});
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
 await writeFile(configFile,stringify({name:'subagent-native',workspace,bind:'127.0.0.1:0',kits_enabled:false,tools:{exec:true,file:true},security:{permission_mode:'full-access'},subagent:{enabled:true,inherit_model:true,auto_install:false,append_system_prompt:taskRuntimeHint,...(defaultWorkDirectoryOnly && {max_concurrent:6}),state_dir:path.join(root,'state'),model:{provider:'portal-custom',model:'inherited-one',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'}}}));
 await writeFile(path.join(workspace,'AGENTS.md'),'fixture project instructions');
 const skill=path.join(workspace,'.agents/skills/fixture-skill');
 await mkdir(skill,{recursive:true});
 await writeFile(path.join(skill,'SKILL.md'),'---\nname: fixture-skill\ndescription: A fixture skill.\n---\nFixture instructions');
 await start(taskOnce||deviceToolsOnly||fileRefusalOnly?'supervised':undefined);
 const tools=await rpc('tools/list',{});assert(tools.tools.some(t=>t.name==='portal_subagent_spawn'));
 assert(!tools.tools.some(t=>t.name==='portal_subagent_wait'), 'callback-connected desktop chats dispatch asynchronously');
 const status=await call('portal_subagent_status');assert(status.command_resolved);assert(!JSON.stringify(status).includes('fixture-model-key'));
 const handlers={};
 const deviceNotices=[];
 let taskFolder=path.join(workspace,'lookup'),desktopPermissions;
 {
  chatProxy=new ChatProxy(()=>permissionConnection,async(url,init)=>{
   submission=init.headers.get('X-Portal-Submission');
   assert(!init.body.includes(submission));
   return new Response(new ReadableStream({}));
  },{scene_id:'subagent-test-scene',scene_meta:{}});

  desktopPermissions=registerPermissionIpc((name,fn)=>handlers[name]=fn,fn=>fn(),
   {connection:permissionConnection,settings:{workspace},rememberAccess(){}},
   ()=>({directory:root,endpoint:permissionConnection.endpoint,pid:child.pid}),chatProxy,{
    currentScene:()=>activeDeviceScene,
    deviceNotice:event=>{if(event.kind!=='enabled')deviceNotices.push(event);},
    pick:async kind=>kind==='folder'?taskFolder:undefined,
   });
 }
 if (computerOnly || (!permissionRecovery && !defaultWorkDirectoryOnly && !budgetOnly && !compactionOnly)) {
  await runComputerCases({
   ClientCommandServer,ClientCapabilityRuntime,PortalComputer,authorizeCapability,ToolApproval,
   registration,endpoint:desktopEndpoint,active:({args,sceneId})=>chatProxy.submissions.get(args)?.scene===sceneId?'active':'expired',
   start,run,spawnCase,finish,waitTasks,call,until,cases:report.cases,
  });
  if (!computerOnly) await start();
 }
 if (!computerOnly) {
 if(fileRefusalOnly){
  const target=path.join(workspace,'lookup','denied.txt');
  await mkdir(path.dirname(target));
  await writeFile(target,'original');
  const task=await spawnCase('resumedRefusal');
  assert.equal((await finish(task)).status,'waiting_approval');
  const waiting=handlers['beings:waiting-permissions'];
  const review=handlers['beings:review-permission'];
  const [pending]=await waiting();
  assert.equal(pending.task,task.task_id);
  await start('supervised','SIGKILL');
  taskFolder=path.join(workspace,'other');
  await mkdir(taskFolder);
  const local=await handlers['beings:local-file-permissions']('folder');
  const folder=local.resources.find(item=>item.kind==='directory');
  await handlers['beings:save-file-rule'](folder.id,local.revision,'read');
  const [current]=await waiting();
  assert.equal(current.id,pending.id);
  assert.notEqual(current.revision,pending.revision);
  await assert.rejects(review(pending.id,pending.revision));
  await review(current.id,current.revision);
  await until(async()=>{
   const state=await call('portal_subagent_status',{task_id:task.task_id});
   assert.equal(approvals.length,2,'only the interrupted request and its explicit review may prompt');
   return state.status==='done';
  });
  assert.equal(requests.filter(entry=>entry.case==='resumedRefusal').length,3);
  assert.deepEqual(await waiting(),[]);
  assert.equal(await readFile(target,'utf8'),'original');
  console.log('PASS resumed refusal blocks a second editor after an unrelated folder rule change');
 } else if(deviceToolsOnly){
  const {verifyDeviceTools}=await import('./device-tools.mjs');
  await verifyDeviceTools({webRequests,dialogs,enableWeb:()=>{webToolsAvailable=true;},handlers,desktopPermissions,deviceActions,notices:deviceNotices,setScene:scene=>{activeDeviceScene=scene;},submitted,steps,
    network:openWorkNetwork(workspace),finish,root,requests,rpc,setHandler:fn=>{handleDevice=fn;}});
 } else if(accessModeOnly){
  const mode=await handlers['beings:access-mode']();
  assert.equal(mode.full,false);
  await handlers['beings:change-access-mode'](mode.scope,mode.revision,true);
  await mkdir(path.join(workspace,'lookup'),{recursive:true});
  const original=path.join(workspace,'lookup','.env.denied.txt');
  await writeFile(original,'original');
  await writeFile(path.join(workspace,'source-note.txt'),'batch evidence');
  const task=await spawnCase('modeBatch');
  assert.equal((await finish(task)).status,'waiting_approval');
  const [pending]=await handlers['beings:waiting-permissions']();
  assert.equal(pending.task,task.task_id);
  assert(pending.replace && !pending.approved);
  const reviews=approvals.map(request=>JSON.parse(request.args));
  assert.equal(reviews.length,1,JSON.stringify(reviews));
  assert.equal(reviews[0].confirmReplacement,true);
  assert.equal(reviews[0].tool,'portal_file_write');
  const early=path.join(workspace,'early.txt');
  assert.equal(await readFile(early,'utf8'),'completed early');
  assert.equal(await readFile(original,'utf8'),'original');
  await writeFile(early,'user edit');
  await handlers['beings:review-permission'](pending.id,pending.revision);
  await until(async()=> (await call('portal_subagent_status',{task_id:task.task_id})).status==='done');
  assert.equal(await readFile(early,'utf8'),'user edit');
  assert.equal(await readFile(original,'utf8'),'original');
  const checkpoint=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8')).tasks
    .find(row=>row.task_id===task.task_id).checkpoint;
  assert.deepEqual(checkpoint.progress.map(step=>step.outcome),['read','created','denied']);
  const active=await handlers['beings:access-mode']();
  assert.equal(active.full,true);
  await handlers['beings:change-access-mode'](active.scope,active.revision,false);
  assert.equal((await handlers['beings:access-mode']()).full,false);
  console.log('PASS real Pi mixed batch under full access, separate overwrite parked and denied, no replay after resume');
  const local=await handlers['beings:local-file-permissions']('folder');
  const folder=local.resources.find(item=>item.kind==='directory');
  await handlers['beings:save-file-rule'](folder.id,local.revision,'deny_edit');
  await rename(taskFolder,path.join(workspace,'moved'));
  await mkdir(taskFolder);
  const count=approvals.length;
  await run('modeMount');
  assert.equal(approvals.length,count);
  await assert.rejects(readFile(path.join(workspace,'moved','late.txt')),{code:'ENOENT'});
  const restored=await handlers['beings:access-mode']();
  await handlers['beings:change-access-mode'](restored.scope,restored.revision,true);
  await start('supervised','SIGKILL');
  const recovered=await handlers['beings:access-mode']();
  assert.equal(recovered.full,false);
  assert(recovered.revision>restored.revision);
  console.log('PASS real Pi rejects moved protected folder, unclean engine restart restores standard');
 } else if(moveWorkspaceOnly){
  workNetwork=openWorkNetwork(workspace);
  workNetwork.takeTaskWorkspace=desktopPermissions.takeTaskWorkspace;
  const post=async(resource,body={},expectedError)=>{
   const response=await workNetwork.handle(new Request('beings://desktop/api/'+resource,{
    method:'POST',headers:{'X-Being-Endpoint':'fixture','Content-Type':'application/json'},body:JSON.stringify(body),
   }));
   const text=await response.text();
   if(expectedError){assert.equal(response.status,expectedError,text);return;}
   assert(response.ok,text);
   return JSON.parse(text);
  };
  const scene_id='subagent-test-scene';
  const item=await post('work/items',{title:'CASE:moveSource',executor:'internal'});
  const originalDir=path.join((await workNetwork.snapshot()).workspace.managedRoot,item.id);
  await mkdir(originalDir,{recursive:true});
  await writeFile(path.join(originalDir,'original.md'),'history');
  const origin=await post('work/items/'+item.id+'/runs',{scene_id,executor:'internal',request_id:'origin'});
  const id=origin.task_id, api='subagent/tasks/'+id;
  assert.equal((await finish(origin)).status,'waiting_approval');
  const [pending]=await handlers['beings:waiting-permissions']();
  assert(pending.copy);
  await post(api+'/messages',{message:'forged',workspaceChoice:'unreviewed'},409);
  await post(api+'/pause');
  await workNetwork.collectResults();
  assert.equal((await finish(origin)).status,'interrupted');
  await assert.rejects(handlers['beings:review-permission'](pending.id,pending.revision,{number:pending.copy.number,save:true}));
  await assert.rejects(readFile(pending.copy.target),{code:'ENOENT'});
  await start('supervised','SIGKILL');
  const pick=()=>handlers['beings:select-task-workspace'](id);
  const move=(choice,status)=>post(api+'/messages',{message:'CASE:moveDestination',workspaceChoice:choice.key},status);
  taskFolder=undefined;
  assert.equal(await pick(),null);
  taskFolder=path.join(root,'新的 workspace');
  await mkdir(taskFolder);
  await post(api+'/messages',{message:'untrusted',relocation:{path:taskFolder}},400);
  const stale=await pick();
  assert.equal(stale.rule,null);
  await rename(taskFolder,taskFolder+'-previous');
  await mkdir(taskFolder);
  await move(stale,409);
  await move(stale,409);
  assert.deepEqual(await readdir(taskFolder),[]);
  const choice=await pick();
  const moved=await move(choice);
  await move(choice,409);
  assert.equal((await finish(moved)).status,'done');
  await workNetwork.collectResults();
  const snapshot=await workNetwork.snapshot();
  const previous=snapshot.tasks.find(row=>row.id===id);
  const next=snapshot.tasks.find(row=>row.id===moved.task_id);
  assert.equal(next.parentTaskId,id);
  assert.notEqual(next.session,previous.session);
  assert.equal(path.toNamespacedPath(next.workdir),path.toNamespacedPath(taskFolder));
  assert.equal(path.toNamespacedPath(previous.workdir),path.toNamespacedPath(originalDir));
  assert.equal(snapshot.items.length,1);
  assert.equal(snapshot.items[0].id,item.id);
  assert.equal(snapshot.items[0].runRoots[moved.task_id],id);
  assert.equal(snapshot.items[0].stage,'review');
  assert.deepEqual(snapshot.projects,[]);
  assert.equal(await readFile(path.join(originalDir,'original.md'),'utf8'),'history');
  assert.equal(await readFile(path.join(taskFolder,'remaining.md'),'utf8'),'only this remaining work');
  await assert.rejects(readFile(path.join(originalDir,'remaining.md')),{code:'ENOENT'});
  await assert.rejects(readFile(path.join(taskFolder,'original.md')),{code:'ENOENT'});
  assert(approvals.some(entry=>entry.args.includes('remaining.md')));
  assert.equal((await pick()).rule,null);
  await start('supervised','SIGKILL');
  const follow=await post('subagent/tasks/'+moved.task_id+'/messages',{message:'CASE:moveFollowup'});
  assert.equal((await finish(follow)).status,'done');
  assert.equal(follow.session,moved.session);
  await rename(taskFolder,taskFolder+'-gone');
  await post('subagent/tasks/'+follow.task_id+'/messages',{message:'must not use default'},404);
  await mkdir(taskFolder);
  await post('subagent/tasks/'+follow.task_id+'/messages',{message:'must not use replaced folder'},409);
  console.log('PASS new Pi session on same Work item, explicit context only, no stale grant, fallback or duplicate');
  const live=await spawnCase('cancel');
  await until(()=>requests.some(r=>r.case==='cancel'));
  await post('subagent/tasks/'+live.task_id+'/pause');
  assert.equal((await finish(live)).status,'interrupted');
  assert(!callbacks.some(row=>row.task_id===live.task_id));
  console.log('PASS pause running Pi without cancelling the Work item or sending a callback');
 } else if(folderRules){
  workNetwork=openWorkNetwork(workspace);
  taskFolder=externalProject;
  await mkdir(path.join(taskFolder,'nested'),{recursive:true});
  await writeFile(path.join(taskFolder,'input.txt'),'folder content');
  const list=()=>handlers['beings:local-file-permissions']('folder');
  const folderOf=local=>local.resources.find(row=>row.kind==='directory');
  const apply=async rule=>{
    const local=await list();
    await handlers['beings:save-file-rule'](folderOf(local).id,local.revision,rule);
  };
  const runProject=async()=>{
    await writeFile(path.join(taskFolder,'output.txt'),'previous');
    await writeFile(path.join(taskFolder,'nested','another.txt'),'previous');
    const job=await spawnCase('folderPolicy',{}, {brief:'CASE:folderPolicy Build "'+taskFolder+'"'});
    const result=await finish(job);
    assert.equal(result.status,'done',JSON.stringify(result));
    assert.equal(await readFile(path.join(taskFolder,'output.txt'),'utf8'),'final report');
    assert.equal(await readFile(path.join(taskFolder,'nested','another.txt'),'utf8'),'another report');
  };
  await apply('read');
  await runProject();
  assert.deepEqual(dialogs,[1]);
  assert.equal(folderOf(await list()).rule,'read');
  await runProject();
  assert.deepEqual(dialogs,[1,1]);
  assert.equal(folderOf(await list()).rule,'edit');
  await runProject();
  await apply('deny');
  const blocked=await spawnCase('folderBlocked',{}, {brief:'CASE:folderBlocked Build "'+taskFolder+'"'});
  assert.equal((await finish(blocked)).status,'done');
  await assert.rejects(readFile(path.join(taskFolder,'forbidden.txt')),{code:'ENOENT'});
  assert.deepEqual(dialogs,[1,1]);
  assert.equal(approvals.length,0);
  await apply(null);
  assert.equal(folderOf(await list()).rule,null);
  await runProject();
  assert.deepEqual(dialogs,[1,1,2]);
  assert.equal(approvals.length,0);
  assert.equal(folderOf(await list()).rule,null);
  console.log('PASS Pi: unconfigured project, task and permanent folder grants, overwrite, batch edit, stale digest, nested shell, deny without prompting, deletion');
 } else if(taskOnce){
  assert.equal((await handlers['beings:access-mode']()).full,false);
  workNetwork=openWorkNetwork(workspace);
  await mkdir(taskFolder);
  await writeFile(path.join(taskFolder,'input.txt'),'current input');
  await writeFile(path.join(workspace,'source-note.txt'),'shared source');
  await run('sharedLive');
  assert.deepEqual(dialogs,['chat']);
  assert.equal((await workNetwork.workGrants()).length,0);
  await run('sharedAgain');
  assert.deepEqual(dialogs,['chat',3]);
  await run('sharedWork');
  assert.deepEqual(dialogs,['chat',3,'chat']);
  const local=await handlers['beings:local-file-permissions']();
  const folder=local.resources.find(row=>row.kind==='workspace');
  await handlers['beings:save-file-rule'](folder.id,local.revision,'ask');
  await run('sharedItem');
  assert.deepEqual(dialogs,['chat',3,'chat','chat']);
  for(const name of ['sharedLive','sharedAgain','sharedWork','sharedItem'])
   assert.equal(await readFile(path.join(taskFolder,name+'.txt'),'utf8'),'final report');
  assert.deepEqual(approvals,[]);
  console.log('PASS standard access including overwrite and edit, one review apiece for direct Pi, new task, Work start and Work item with ask rule',dialogs);
 } else if(sharedSandbox){
  workNetwork=openWorkNetwork(workspace);
  await mkdir(taskFolder);
  const input=path.join(taskFolder,'input.txt');
  await writeFile(input,'old');
  await writeFile(path.join(workspace,'source-note.txt'),'shared source');
  const task=await run('sharedResume','waiting_approval');
  assert.deepEqual(dialogs,[3]);
  const waiting=()=>handlers['beings:waiting-permissions']();
  assert.equal((await waiting())[0].missing,3);
  await writeFile(input,'current input');
  await writeFile(path.join(workspace,'new-entry.txt'),'new');
  const main=async()=>{
   const result=await submitted('portal_exec',script('echo chat-command'));
   assert.notEqual(result.isError,true,JSON.stringify(result));
   assert.match(result.content[0].text,/chat-command/);
  };
  await main();
  assert.deepEqual(dialogs,[3,'chat']);
  await start('supervised','SIGKILL');
  workNetwork=openWorkNetwork(workspace);
  const [ready]=await waiting();
  assert.equal(ready.missing,0);
  assert.equal(ready.approved,true);
  await handlers['beings:review-permission'](ready.id,ready.revision);
  await until(async()=>(await call('portal_subagent_status',{task_id:task.task_id})).status==='done');
  await run('sharedLive');
  assert.deepEqual(dialogs,[3,'chat']);
  const [grant]=await workNetwork.workGrants();
  await workNetwork.revokeWorkGrant(grant.id);
  await run('sharedAgain');
  await main();
  for(const name of ['sharedResume','sharedLive','sharedAgain'])
   assert.equal(await readFile(path.join(taskFolder,name+'.txt'),'utf8'),'created');
  assert.deepEqual(dialogs,[3,'chat',3]);
  assert.deepEqual(approvals,[]);
  assert.deepEqual(await waiting(),[]);
  console.log('PASS one sandbox across chat, pending and live Pi tasks, nested files and commands, restart and revoke');
  await workNetwork.revokeWorkGrant((await workNetwork.workGrants())[0].id);
  taskFolder=externalProject;
  await mkdir(taskFolder);
  await writeFile(path.join(taskFolder,'input.txt'),'external input');
  for(const name of ['outsideOnce','outsideNext']){
   await run(name);
   assert.equal(await readFile(path.join(taskFolder,name+'.txt'),'utf8'),'created');
   await assert.rejects(readFile(path.join(workspace,name+'.txt')),{code:'ENOENT'});
  }
  assert.deepEqual(dialogs,[3,'chat',3,1,1]);
  assert.deepEqual(await workNetwork.workGrants(),[]);
  assert.deepEqual(await waiting(),[]);
  console.log('PASS one decision per unregistered external task across list, relative batch, create and offline execution');
  await mkdir(path.join(externalProject,'nested'));
  await writeFile(path.join(externalProject,'nested','note.txt'),'inside nested');
  await writeFile(path.join(externalProject,'package.json'),JSON.stringify({scripts:{build:'node build.cjs'}}));
  await writeFile(path.join(externalProject,'build.cjs'),'require("node:fs").writeFileSync("result.txt","ok");console.log("actual project");');
  await run('stagedScope');
  assert.equal(await readFile(path.join(externalProject,'result.txt'),'utf8'),'ok');
  assert.deepEqual(dialogs.slice(5),[1,1,3]);
  const firstFile=await spawnCase('firstFile',{}, {brief:'CASE:firstFile Build "'+externalProject+'"'});
  assert.equal((await finish(firstFile)).status,'done');
  assert.equal((await readFile(path.join(externalProject,'checked.txt'),'utf8')).trim(),'done');
  assert.deepEqual(dialogs.slice(8),[1]);
  console.log('PASS first nested file proposes only the task folder and later execution reuses it');
  const firstCommand=await spawnCase('firstCommand',{}, {brief:'CASE:firstCommand Build "'+externalProject+'" now'});
  assert.equal((await finish(firstCommand)).status,'done');
  assert.equal(await readFile(path.join(externalProject,'from-command.txt'),'utf8'),'created');
  await assert.rejects(readFile(path.join(workspace,'from-command.txt')),{code:'ENOENT'});
  assert.deepEqual(dialogs.slice(9),[1]);
  console.log('PASS one task folder review across implicit cwd, list, write and nested command');
  assert.deepEqual(await waiting(),[]);
  console.log('PASS narrower grant survives a root decision, external batch selects project and nested command reuses root');
 } else if(permissionRecovery){
  const permissions=async(body,status=200)=>{
   const capability=JSON.parse(await readFile(path.join(root,'.portal-work.json'),'utf8'));
   assert.equal(capability.pid,child.pid);
   const response=await fetch('http://127.0.0.1:'+capability.port+'/api/permissions',{
    method:'POST',headers:{authorization:'Bearer '+capability.token,'x-portal-subject':permissionSubject(permissionConnection),'content-type':'application/json'},body:JSON.stringify(body)});
   const json=await response.json();
   assert.equal(response.status,status,JSON.stringify(json));return json;
  };
  const unbound=await rpc('tools/call',{name:'portal_file_read',arguments:{path:'AGENTS.md',portal_submission:'forged'},_meta:{scene_id:'subagent-test-scene'}});
  assert.equal(unbound.isError,true);
  const task=await spawnCase('recovery');
  assert.equal((await finish(task)).status,'waiting_approval');
  const {requests:[pending]}=await permissions({action:'waiting'});
  assert.equal(pending.task,task.task_id);
  assert.equal(pending.id,JSON.parse(approvals[0].args).requestId);
  assert(!callbacks.some(entry=>entry.task_id===task.task_id));
  await start('supervised','SIGKILL');
  assert.deepEqual((await permissions({action:'waiting'})).requests,[pending]);
  await assert.rejects(readFile(path.join(workspace,'resume.txt')),{code:'ENOENT'});
  const review={action:'review',id:pending.id,revision:pending.revision};
  await permissions({...review,revision:review.revision+1},409);
  assert.deepEqual(await handlers['beings:waiting-permissions'](),[pending]);
  await handlers['beings:review-permission'](pending.id,pending.revision);
  await permissions(review,409);
  assert.equal(await readFile(path.join(workspace,'resume.txt'),'utf8'),'original frozen output');
  assert.equal(approvals.length,2);
  assert.equal(JSON.parse(approvals[1].args).requestId,pending.id);
  assert.deepEqual((await permissions({action:'waiting'})).requests,[]);
  const continued=await until(async()=>{
   const state=await call('portal_subagent_status',{task_id:task.task_id});
   return ['running','waiting_approval'].includes(state.status)?false:state;
  });
  assert.equal(continued.status,'done',JSON.stringify(continued));
  assert.equal(continued.task_id,task.task_id);
  await until(()=>callbacks.some(entry=>entry.task_id===task.task_id));
  assert.equal(requests.filter(entry=>entry.case==='recovery').length,2);
  const heldTask=await spawnCase('approvalHeld');
  await until(()=>approvals.some(a=>a.args.includes('held-approval.txt')));
  await start('supervised','SIGKILL');
  const [interrupted]=await handlers['beings:waiting-permissions']();
  assert.equal(interrupted.task,heldTask.task_id);
  assert(!callbacks.some(entry=>entry.task_id===heldTask.task_id));
  await call('portal_subagent_control',{action:'cancel',task_id:heldTask.task_id});
  assert.equal((await finish(heldTask)).status,'cancelled');
  await assert.rejects(handlers['beings:review-permission'](interrupted.id,interrupted.revision));
  await assert.rejects(readFile(path.join(workspace,'held-approval.txt')),{code:'ENOENT'});
  assert.equal(approvals.length,3);
  await mkdir(path.join(workspace,'lookup'));
  await writeFile(path.join(workspace,'lookup','input.txt'),'query');
  await writeFile(path.join(workspace,'lookup','denied.txt'),'original');
  await writeFile(path.join(workspace,'lookup','disabled.txt'),'original');
  const suspended=await spawnCase('switchApproval');
  assert.equal((await finish(suspended)).status,'waiting_approval');
  const [prior]=await handlers['beings:waiting-permissions']();
  assert.equal(prior.task,suspended.task_id);
  const disabled=parse(await readFile(configFile,'utf8'));
  disabled.subagent.enabled=false;
  disabled.subagent.desktop_disabled_at=Date.now();
  await writeFile(configFile,stringify(disabled));
  await start('supervised','SIGKILL');
  await assert.rejects(handlers['beings:review-permission'](prior.id,prior.revision));
  assert.deepEqual(await handlers['beings:waiting-permissions'](),[]);
  disabled.subagent.enabled=true;
  await writeFile(configFile,stringify(disabled));
  await start('supervised');
  await assert.rejects(handlers['beings:review-permission'](prior.id,prior.revision));
  assert.equal((await finish(suspended)).status,'interrupted');
  assert.equal(await readFile(path.join(workspace,'lookup','disabled.txt'),'utf8'),'original');
  assert.equal(requests.filter(entry=>entry.case==='switchApproval').length,1);
  console.log('PASS executor disable invalidates approvals and re-enable never resumes an old task');
  for(const name of ['recoveryDenied','recoveryList','recoverySearch','recoveryRead','recoveryEdit','recoveryAppend','recoveryCopy']){
   const originalTask=await spawnCase(name);
   assert.equal((await finish(originalTask)).status,'waiting_approval',name);
   const [item]=await handlers['beings:waiting-permissions']();
   assert.equal(item.task,originalTask.task_id);
   assert.equal(item.tool,JSON.parse(approvals.at(-1).args).tool);
   await start('supervised','SIGKILL');
   await handlers['beings:review-permission'](item.id,item.revision);
   const resumed=await until(async()=>{
    const state=await call('portal_subagent_status',{task_id:originalTask.task_id});
    return ['running','waiting_approval'].includes(state.status)?false:state;
   });
   assert.equal(resumed.status,'done',JSON.stringify(resumed));
   assert.equal(requests.filter(entry=>entry.case===name).length,2);
   console.log('PASS original task continued',name);
  }
  assert.equal(await readFile(path.join(workspace,'lookup','denied.txt'),'utf8'),'original');
  assert.deepEqual(await handlers['beings:waiting-permissions'](),[]);
  assert.equal(await readFile(path.join(workspace,'staged.txt'),'utf8'),'original revised output!');
  const saved=await handlers['beings:saved-file-grants']();
  assert.equal(saved.grants.length,1);
  const [grant]=saved.grants;
  assert.equal(grant.operation,'portal_file_list');
  const beforeReuse=approvals.length;
  await start('supervised','SIGKILL');
  await run('recoveryList');
  assert.equal(approvals.length,beforeReuse);
  const [reused]=(await handlers['beings:saved-file-grants']()).grants;
  assert.equal(reused.id,grant.id);
  assert(reused.lastUsed>=grant.lastUsed && reused.lastTask!==grant.lastTask);
  const originalConfig=await readFile(configFile,'utf8');
  const alternate=parse(originalConfig);
  alternate.subagent.model.api_key='alternate-fixture-key';
  await writeFile(configFile,stringify(alternate));
  await start('supervised');
  const separate=await spawnCase('otherGrantAccount');
  assert.equal((await finish(separate)).status,'waiting_approval');
  assert.equal(approvals.length,beforeReuse+1);
  assert.doesNotMatch(approvals.at(-1).args,/alternate-fixture-key/);
  await call('portal_subagent_control',{task_id:separate.task_id,action:'cancel'});
  await writeFile(configFile,originalConfig);
  await start('supervised');
  await handlers['beings:revoke-file-grant'](grant.id,saved.revision);
  await assert.rejects(handlers['beings:revoke-file-grant'](grant.id,saved.revision));
  assert.deepEqual((await handlers['beings:saved-file-grants']()).grants,[]);
  const revoked=await spawnCase('recoveryList');
  assert.equal((await finish(revoked)).status,'waiting_approval');
  assert.equal(approvals.length,beforeReuse+2);
  await call('portal_subagent_control',{task_id:revoked.task_id,action:'cancel'});
  console.log('PASS saved scope across tasks and restart, revoke, no automatic replay');
  await writeFile(path.join(workspace,'source-note.txt'),'batch evidence');
  const groupCount=approvals.length;
  await run('groupLive');
  assert.equal(approvals.length,groupCount+1);
  assert.equal(JSON.parse(approvals.at(-1).args).items.length,3);
  const groupSaved=await handlers['beings:saved-file-grants']();
  assert.deepEqual(groupSaved.grants.map(entry=>entry.operation),['portal_file_read']);
  const groupTask=await spawnCase('groupResume');
  assert.equal((await finish(groupTask)).status,'waiting_approval');
  const groupPending=await handlers['beings:waiting-permissions']();
  assert.equal(groupPending.length,1);
  assert.equal(groupPending[0].missing,2);
  const groupRequest=JSON.parse(approvals.at(-1).args);
  assert.equal(groupRequest.items.length,2);
  assert(groupRequest.items.every(item=>item.tool==='portal_file_write'));
  await assert.rejects(readFile(path.join(workspace,'groupResume-accepted.txt')),{code:'ENOENT'});
  await start('supervised','SIGKILL');
  const active=groupPending.find(item=>!item.approved);
  await handlers['beings:review-permission'](active.id,active.revision);
  assert.equal(groupRequest.resumed,false);
  assert.deepEqual(JSON.parse(approvals.at(-1).args),{...groupRequest,resumed:true});
  await assert.rejects(handlers['beings:review-permission'](active.id,active.revision));
  const groupContinued=await until(async()=>{
   const state=await call('portal_subagent_status',{task_id:groupTask.task_id});
   return ['running','waiting_approval'].includes(state.status)?false:state;
  });
  assert.equal(groupContinued.status,'done',JSON.stringify(groupContinued));
  for(const name of ['groupLive','groupResume']){
   assert.equal(await readFile(path.join(workspace,name+'-accepted.txt'),'utf8'),'accepted');
   await assert.rejects(readFile(path.join(workspace,name+'-refuse.txt')),{code:'ENOENT'});
  }
  const [resumedGrant]=(await handlers['beings:saved-file-grants']()).grants;
  assert.equal(resumedGrant.id,groupSaved.grants[0].id);
  assert.equal(resumedGrant.lastTask,groupTask.task_id);
  assert.equal(approvals.length,groupCount+3);
  console.log('PASS mixed file approval, independent denial, missing items only and grouped restart');
  await run('groupGrants');
  assert.equal(approvals.length,groupCount+4);
  const combined=await handlers['beings:saved-file-grants']();
  const pair=combined.grants.filter(entry=>entry.id!==groupSaved.grants[0].id);
  assert.equal(pair.length,2);
  assert.deepEqual(new Set(pair.map(entry=>entry.id)),new Set(JSON.parse(approvals.at(-1).args).items.map(item=>item.requestId)));
  await handlers['beings:revoke-file-grant'](pair[0].id,combined.revision);
  const remaining=await handlers['beings:saved-file-grants']();
  assert.deepEqual(remaining.grants,combined.grants.filter(entry=>entry.id!==pair[0].id));
  console.log('PASS independent revocation of one of two grants from a single decision');
  const listPermissions=handlers['beings:local-file-permissions'];
  const setRule=handlers['beings:save-file-rule'];
  const block=handlers['beings:set-grant-blocked'];
  const retained=pair[1];
  await block(retained.id,remaining.revision,true);
  await assert.rejects(block(retained.id,remaining.revision,false));
  await start('supervised');
  const blocked=await listPermissions();
  assert.equal(blocked.grants.find(item=>item.id===retained.id).blocked,true);
  assert.equal(blocked.grants.find(item=>item.id===resumedGrant.id).blocked,false);
  await block(retained.id,blocked.revision,false);
  const local=await listPermissions('folder');
  const folder=local.resources.find(row=>row.kind==='directory');
  assert.equal(folder.rule,null);
  assert.equal(await listPermissions('file'),null);
  await assert.rejects(setRule(workspace,local.revision,'edit'));
  await assert.rejects(setRule(folder.id,local.revision,'invalid'));
  await setRule(folder.id,local.revision,'deny_edit');
  await assert.rejects(setRule(folder.id,local.revision,'edit'));
  await start('supervised');
  assert.equal((await listPermissions()).resources.some(row=>row.id===folder.id),false);
  const reload=await listPermissions('folder');
  assert.equal(reload.resources.find(row=>row.id===folder.id).rule,'deny_edit');
  await setRule(folder.id,reload.revision,'ask');
  assert.equal((await listPermissions()).resources.some(row=>row.id===folder.id),false);
  assert.equal((await listPermissions('folder')).resources.find(row=>row.id===folder.id).rule,'ask');
  console.log('PASS resource decisions, scoped block, restart, cancelled picker and stale saves');
  const covered=await spawnCase('settingsResume');
  assert.equal((await finish(covered)).status,'waiting_approval');
  const [unanswered]=await handlers['beings:waiting-permissions']();
  assert.equal(unanswered.approved,false);
  const approvedCount=approvals.length;
  const directory=await permissions({action:'inspect',path:workspace});
  const before=await handlers['beings:workspace-permission']();
  const settings={action:'save',revision:before.revision,entries:[{...directory,rule:'edit'}]};
  assert.equal(before.rule,null);
  const currentWorkspace=(await listPermissions()).resources.find(item=>item.kind==='workspace');
  await setRule(currentWorkspace.id,before.revision,'edit');
  assert.equal((await handlers['beings:workspace-permission']()).revision,before.revision+1);
  await assert.rejects(setRule(currentWorkspace.id,before.revision,'read'));
  await permissions(settings,409);
  await start('supervised');
  assert.deepEqual((await permissions({action:'settings'})).entries.find(item=>item.object===directory.object),settings.entries[0]);
  const [ready]=await handlers['beings:waiting-permissions']();
  assert.equal(ready.task,covered.task_id);
  assert.equal(ready.approved,true);
  assert.equal(ready.missing,0);
  await assert.rejects(readFile(path.join(workspace,'after-settings.txt')),{code:'ENOENT'});
  await assert.rejects(handlers['beings:review-permission'](unanswered.id,unanswered.revision));
  await handlers['beings:review-permission'](ready.id,ready.revision);
  await until(async()=> (await call('portal_subagent_status',{task_id:covered.task_id})).status==='done');
  assert.equal(await readFile(path.join(workspace,'after-settings.txt'),'utf8'),'confirmed');
  console.log('PASS settings cover pending steps without submitting until explicit continuation');
  await run('allowed');
  assert.equal(approvals.length,approvedCount);
  assert.equal(await readFile(path.join(workspace,'allowed.txt'),'utf8'),'approved');
  assert.equal(callbacks.filter(entry=>entry.task_id===task.task_id).length,1);
  const scene_id='subagent-test-scene';
  const metadata={scene_id,portal_submission:submission,portal_step:'expired'};
  const read={name:'portal_file_read',arguments:{path:'allowed.txt'}};
  assert.equal((await rpc('tools/call',{...read,_meta:metadata})).isError,true);
  const stream=await chatProxy.handle(new Request('beings://chat/api/chat/stream',{method:'POST',
    body:JSON.stringify({message:'Review this file'})}));
  assert.equal(stream.status,200);
  const manual=await rpc('tools/call',{...read,_meta:{scene_id}});
  assert.notEqual(manual.isError,true,JSON.stringify(manual));
  assert.match(JSON.stringify(manual.content),/approved/);
  // A saved workspace rule covers the file. An untagged request still verifies the new message once.
  assert.deepEqual(approvals.slice(approvedCount).map(entry=>JSON.parse(entry.args)),[
    {verifySource:submission,summary:'Review this file',effect:'read',full:false}
  ]);
  const afterReview=approvals.length;
  assert.notEqual((await rpc('tools/call',{...read,_meta:{scene_id}})).isError,true);
  assert.equal(approvals.length,afterReview);
  assert.equal((await rpc('tools/call',{...read,_meta:{scene_id,portal_step:'partial'}})).isError,true);
  const current={scene_id,portal_submission:submission,portal_step:'read'};
  assert.notEqual((await rpc('tools/call',{...read,_meta:current})).isError,true);
  assert.equal(approvals.length,afterReview);
  const refusedCommand=await rpc('tools/call',{name:'portal_exec',arguments:script('echo denied.txt'),_meta:{...current,portal_step:'command'}});
  assert.equal(refusedCommand.isError,true);
  assert.equal(JSON.parse(approvals.at(-1).args).tool,'portal_exec');
  assert.equal(JSON.parse(approvals.at(-1).args).chatSource.manual,false);
  // Creating a file is already allowed. Replacing an existing file still requires confirmation.
  const heldTarget=path.join(workspace,'held-approval.txt');
  await writeFile(heldTarget,'original');
  const pendingWrite=rpc('tools/call',{name:'portal_file_write',arguments:{path:'held-approval.txt',content:'late'},_meta:{...current,portal_step:'late'}});
  const response=await until(()=>held.findLast(res=>!res.destroyed && !res.writableEnded));
  await stream.body.cancel();
  response.end(JSON.stringify({text:'allow-once'}));
  assert.equal((await pendingWrite).isError,true);
  assert.equal(await readFile(heldTarget,'utf8'),'original');
  assert(!chatProxy.submissions.has(submission));
  console.log('PASS local and Relay bindings reuse explicit directory access, reject partial metadata and invalidate late approval');
  console.log('PASS durable approval, restart, exclusive create, stale answer, settings CAS and reuse');
  for(const [name,file,save] of [['conflictSave','delivery.md',true],['conflictCancel','summary',false]]){
   const original=path.join(workspace,file);
   await writeFile(original,'keep this');
   const runTask=await spawnCase(name);
   assert.equal((await finish(runTask)).status,'waiting_approval');
   const pendingCopy=async()=>(await handlers['beings:waiting-permissions']()).find(item=>item.task===runTask.task_id);
   const item=await pendingCopy();
   assert.equal(path.basename(item.target),file);
   assert(item.approved && item.copy);
   const review=(request,allow)=>handlers['beings:review-permission'](request.id,request.revision,{number:request.copy.number,save:allow});
   await start('supervised','SIGKILL');
   assert.deepEqual(await pendingCopy(),item);
   await assert.rejects(readFile(item.copy.target),{code:'ENOENT'});
   await assert.rejects(handlers['beings:review-permission'](item.id,item.revision));
   await assert.rejects(review({...item,revision:item.revision+1},true));
   if(save){
    await writeFile(item.copy.target,'another writer');
    assert.equal((await review(item,true)).delivery,'conflict');
    const updated=await pendingCopy();
    assert.notEqual(updated.copy.target,item.copy.target);
    await assert.rejects(review(item,true));
    assert.deepEqual(await review(updated,true),{delivery:'saved',target:updated.copy.target});
    assert.equal(await readFile(item.copy.target,'utf8'),'another writer');
    assert.equal(await readFile(updated.copy.target,'utf8'),'preserved draft');
    await assert.rejects(review(updated,true));
   }else{
    assert.equal((await review(item,false)).delivery,'cancelled');
    await assert.rejects(review(item,true));
    await assert.rejects(readFile(item.copy.target),{code:'ENOENT'});
   }
   assert.equal(await readFile(original,'utf8'),'keep this');
   assert.equal(await pendingCopy(),undefined);
   const receipt=await until(async()=>{
    const state=await call('portal_subagent_status',{task_id:runTask.task_id});
    return ['running','waiting_approval'].includes(state.status)?false:state;
   });
   assert.equal(receipt.status,'done',JSON.stringify(receipt));
   assert.equal(receipt.task_id,runTask.task_id);
   console.log('PASS',name,'original task recovered, no overwrite, no replay');
  }
  await writeFile(path.join(workspace,'existing.txt'),'unchanged');
  await writeFile(path.join(workspace,'later.md'),'another original');
  const mixedTask=await spawnCase('conflictBatch');
  const checkpoint=async()=>JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8'))
    .tasks.find(row=>row.task_id===mixedTask.task_id).checkpoint;
  assert.equal((await finish(mixedTask)).status,'waiting_approval');
  const independent=path.join(workspace,'independent.txt');
  assert.equal(await readFile(independent,'utf8'),'other result');
  const first=await checkpoint();
  assert.deepEqual(first.progress.map(step=>step.outcome),['created','read']);
  assert(!JSON.stringify(first).includes('batch evidence'));
  await writeFile(independent,'changed after completion');
  await start('supervised','SIGKILL');
  const clash=(await handlers['beings:waiting-permissions']()).find(item=>item.task===mixedTask.task_id);
  assert.equal((await handlers['beings:review-permission'](clash.id,clash.revision,{number:clash.copy.number,save:false})).delivery,'cancelled');
  const next=await until(async()=> (await handlers['beings:waiting-permissions']())
    .find(item=>item.task===mixedTask.task_id && item.id!==clash.id));
  assert.equal(path.basename(next.target),'later.md');
  const second=await checkpoint();
  assert.deepEqual(second.progress.map(step=>step.outcome),['created','unavailable','cancelled']);
  assert.deepEqual(second.results,[]);
  await start('supervised','SIGKILL');
  await assert.rejects(handlers['beings:review-permission'](clash.id,clash.revision,{number:clash.copy.number,save:true}));
  const saveRemaining=()=>handlers['beings:review-permission'](next.id,next.revision,{number:next.copy.number,save:true});
  assert.equal((await saveRemaining()).delivery,'saved');
  await assert.rejects(saveRemaining());
  await until(async()=> (await call('portal_subagent_status',{task_id:mixedTask.task_id})).status==='done');
  assert.equal(await readFile(next.copy.target,'utf8'),'remaining result');
  assert.equal(await readFile(next.target,'utf8'),'another original');
  assert.equal(requests.filter(entry=>entry.case==='conflictBatch').length,3);
  assert.deepEqual((await checkpoint()).progress.map(step=>step.outcome),['created','unavailable','cancelled','created']);
  assert.equal(await readFile(independent,'utf8'),'changed after completion');
  assert.equal(await readFile(path.join(workspace,'existing.txt'),'utf8'),'unchanged');
  console.log('PASS two suspended turns, two restarts, retained receipts, skipped delivery and only one new copy');
  await writeFile(path.join(workspace,'lookup','.env.denied.txt'),'original');
  const replacement=await spawnCase('partialReplace');
  assert.equal((await finish(replacement)).status,'waiting_approval');
  const [replaceRequest]=await handlers['beings:waiting-permissions']();
  assert.equal(replaceRequest.task,replacement.task_id);
  assert(replaceRequest.replace && !replaceRequest.approved);
  const early=path.join(workspace,'early.txt');
  assert.equal(await readFile(early,'utf8'),'completed early');
  await writeFile(early,'user edit');
  await handlers['beings:review-permission'](replaceRequest.id,replaceRequest.revision);
  await until(async()=> (await call('portal_subagent_status',{task_id:replacement.task_id})).status==='done');
  assert.equal(await readFile(early,'utf8'),'user edit');
  assert.equal(await readFile(path.join(workspace,'lookup','.env.denied.txt'),'utf8'),'original');
  const replacedCheckpoint=JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8')).tasks
    .find(row=>row.task_id===replacement.task_id).checkpoint;
  assert.deepEqual(replacedCheckpoint.progress.map(step=>step.outcome),['read','created','denied']);
  console.log('PASS replacement parked after independent steps, live read restored and refusal retained');
 } else if (defaultWorkDirectoryOnly) {
 const mode=await handlers['beings:access-mode']();
 if(!mode.full) await handlers['beings:change-access-mode'](mode.scope,mode.revision,true);
 await runDefaultWorkDirectoryCases(handlers);
 } else if (budgetOnly) {
 await runBudgetCases();
 } else if (!compactionOnly) {
 const mode=await handlers['beings:access-mode']();
 if(!mode.full) await handlers['beings:change-access-mode'](mode.scope,mode.revision,true);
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
 const written=await call('portal_exec',script(`python3 -c ${quote(writeSheet)}`,{timeout_secs:120}));
 assert(written>0);
 await run('python');await run('node');await run('files');await run('output');await run('commandFailure');
 assert.equal(await readFile(path.join(workspace,'edit.txt'),'utf8'),'after 你好');
 const result=JSON.parse(await readFile(path.join(workspace,'node-result.json'),'utf8'));assert(result.python.includes('portal-runtime'));assert(result.node.includes('portal-runtime'));
 const config=parse(await readFile(configFile,'utf8'));config.subagent.model.model='inherited-two';await writeFile(configFile,stringify(config));
 await run('switched');assert.equal(requests.at(-1).model,'inherited-two');assert.equal(generation,initialGeneration);
 const desktopSettings={endpoint:'https://fixture.invalid/being',workspace,portalConfigPath:configFile,portalName:'fixture',allowExec:true,kitsEnabled:false};
 await saveSubagentPreferences(root,desktopSettings,{provider:'portal-custom',model:'custom-fixture',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'},{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'});
 assert.equal(await syncSubagentModel(root,desktopSettings,{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'}),false);
 await run('custom');assert.equal(requests.at(-1).model,'custom-fixture');assert.equal(JSON.parse(await readFile(path.join(workspace,'custom-result.json'),'utf8')).text,'自定义子任务');
 await saveSubagentPreferences(root,desktopSettings,undefined,{endpoint:desktopSettings.endpoint,being:'fixture',token:'loom-fixture'},async()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'));
 const gateway=parse(await readFile(configFile,'utf8'));assert.equal(gateway.subagent.model.base_url,'https://101.132.86.87/llm/fixture/v1');
 // Run the production worker with a transport fixture. Every fetch stays inside this process.
 const gatewayAgent=path.join(root,'gateway-agent');
 await mkdir(gatewayAgent);
 const savedProfile={modelId:'fixture/new-model',thinkingLevel:'off',profile:{baseUrl:null,api:null},taskKey:'fixture-profile-key'};
 await writeFile(path.join(gatewayAgent,'models.json'),JSON.stringify({providers:{
  'portal-custom':{
   api:'openai-completions',baseUrl:gateway.subagent.model.base_url,apiKey:'fixture-only',
   models:[{id:'glm5.3flash',name:'fixture',reasoning:true}],
  },
  // The same ID in a local Pi override must not redirect a saved Desktop profile.
  openrouter:{
   api:'openai-completions',baseUrl:'https://override.invalid/v1',apiKey:'fixture-override-key',
   models:[{id:savedProfile.modelId,name:'local override'}],
  },
 }}));
 const fixtureTransport = `
   import assert from 'node:assert/strict';
   let sent = false;
   globalThis.fetch = async (url, init) => {
     assert.equal(String(url), process.env.EXPECTED_ENDPOINT);
     const payload = JSON.parse(init.body);
     assert.equal(sent,false);
     sent=true;
     assert.equal(payload.model, process.env.EXPECTED_MODEL);
     if (payload.model === 'fixture/new-model') {
       assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-profile-key');
     } else {
       assert.equal(payload.model,'glm5.3flash');
       assert.equal(payload.reasoning_effort,'high');
     }
     assert.equal(payload.messages[0].role,'system');
     assert.ok(!payload.messages.some(message=>message.role==='developer'));
     const event={choices:[{index:0,delta:{role:'assistant',content:'MEDIUM_OK'},finish_reason:'stop'}]};
     return new Response('data: '+JSON.stringify(event)+'\\n\\ndata: [DONE]\\n\\n',{headers:{'Content-Type':'text/event-stream'}});
   };
 `;
 const fixtureModule=path.join(root,'gateway-transport.mjs');
 await writeFile(fixtureModule,fixtureTransport);
 // Exercise the runner installed by this Portal, keeping the Pi CLI at argv[1].
 const piDir=path.join(root,'state','pi');
 const runners=(await readdir(piDir)).filter(name=>/^pi_task-[a-f0-9]+\.mjs$/.test(name));
 assert.equal(runners.length,1,'Portal must install a task runner on disk instead of passing its source on the Windows command line');
 const runnerUrl=pathToFileURL(path.join(piDir,runners[0])).href;
 for (const [endpoint,selection] of [
  ['https://101.132.86.87/llm/fixture/v1/chat/completions',{provider:'portal-custom',modelId:'glm5.3flash',thinkingLevel:'medium'}],
  ['https://openrouter.ai/api/v1/chat/completions',{provider:'openrouter',...savedProfile}],
  ['https://api.openai.com/v1/chat/completions',{provider:'openai',...savedProfile}],
 ]) {
  const worker=spawn(path.join(sharedRuntime,runtimeManifest.node.path),['--import',
   pathToFileURL(fixtureModule).href,'--input-type=module','-e',
   `await import(${JSON.stringify(runnerUrl)})`,path.join(sharedRuntime,runtimeManifest.pi.path)],
   {env:{...process.env,EXPECTED_ENDPOINT:endpoint,EXPECTED_MODEL:selection.modelId,PI_CODING_AGENT_DIR:gatewayAgent},timeout:30000,stdio:['pipe','pipe','pipe']});
  const workerExit=once(worker,'close');
  let workerOutput='',workerError='';
  worker.stdout.on('data',b=>{workerOutput+=b;});worker.stderr.on('data',b=>{workerError+=b;});
  worker.stdin.write(JSON.stringify({cwd:workspace,...selection,
   extension:path.resolve('heart-portal/portal/src/subagent/tool_bridge.mjs'),prompt:'Reply MEDIUM_OK',systemPrompt:'Answer briefly.'})+'\n');
  assert.equal((await workerExit)[0],0,workerError || workerOutput);
  assert.doesNotMatch(workerOutput+workerError,/reasoning_effort_format|fixture-(profile|override)-key/);
  const workerEvents=workerOutput.trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(workerEvents.some(event=>event.type==='message_end' && event.message.role==='assistant' && event.message.content.some(part=>part.text==='MEDIUM_OK')));
  assert.ok(workerEvents.filter(event=>['message_start','message_end'].includes(event.type)).every(event=>event.message.role==='assistant'));
  assert.deepEqual(workerEvents.filter(event=>['turn_end','agent_end'].includes(event.type)),[{type:'turn_end'},{type:'agent_end'}]);
 }
 console.log('PASS saved OpenRouter and OpenAI profiles outside the Pi catalog use the exact model and isolated key');
 console.log('PASS medium gateway effort uses high (75) without a retry');
 // Continue protocol tests against the local service; never send fixture credentials to the gateway.
 await saveSubagentPreferences(root,desktopSettings,{provider:'portal-custom',model:'inherited-two',base_url:`http://127.0.0.1:${port}/v1`,api:'openai-completions',thinking:'off',api_key:'fixture-model-key'});
 await assert.rejects(spawnCase('autonomous',{}, {scene_id:null},null),/No source conversation/);
 assert(!requests.some(row=>row.case==='autonomous'));
 // Only the legacy client without a desktop subject accepts autonomous RPC.
 await start('full-access','SIGTERM',false);
 const autonomous=await spawnCase('autonomous',{}, {scene_id:null},null);
 assert.equal((await waitTasks([autonomous.task_id],90000,null)).completed[0].status,'done');
 const resumedAutonomous=await call('portal_subagent_control',{action:'continue',task_id:autonomous.task_id,message:'CASE:autonomousNext continue'},null);
 assert.ok(autonomous.session_file);
 assert.equal(resumedAutonomous.session_file,autonomous.session_file);
 assert.equal(resumedAutonomous.resumed,true);
 assert.equal((await waitTasks([resumedAutonomous.task_id],90000,null)).completed[0].status,'done');
 await start();
 await assert.rejects(call('portal_subagent_status',{task_id:autonomous.task_id},null),/unknown task/);
 console.log('PASS managed scene required, legacy autonomous continuation isolated');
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
  const overflow=await submitted('portal_subagent_spawn',{brief:'CASE:capacityOverflow'});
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
  const unbound=await rpc('tools/call',{name:'portal_subagent_control',arguments:{action:'follow_up',task_id:live.task_id,message:'unbound instruction'},_meta:{scene_id:'subagent-test-scene'}});
  assert.equal(unbound.isError,true);
  assert.match(unbound.content[0].text,/No active submission/);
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
 const beforeRetry=approvals.length;
 const callsBeforeRetry=requests.filter(row=>row.case==='retryHistory').length;
 const retryArgs={action:'retry',task_id:expired.task_id};
 await assert.rejects(call('portal_subagent_control',retryArgs),/approval denied/i);
 assert.equal(approvals.length,beforeRetry+1);
 assert.equal(requests.filter(row=>row.case==='retryHistory').length,callsBeforeRetry);
 const retried=await call('portal_subagent_control',retryArgs);
 assert.equal(approvals.length,beforeRetry+2);
 for(const entry of approvals.slice(beforeRetry)){
  const review=JSON.parse(entry.args);
  assert.equal(review.tool,'portal_subagent_control');
  assert.deepEqual(review.arguments,retryArgs);
  assert.equal(review.chatSource.manual,false);
 }
 console.log('PASS managed chat retry: denial did not run, fresh approval for the same task');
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
 assert.match(missingScene.content[0].text,/No source conversation/);
 const recoveredScene=await submitted(spawnArgs.name,spawnArgs.arguments,'subagent-test-scene',true);
 assert.notEqual(recoveredScene.isError,true);
 const recoveredTask=JSON.parse(recoveredScene.content[0].text);
 assert.equal((await finish(recoveredTask)).status,'done');
 assert.equal((await until(()=>callbacks.find(c=>c.task_id===recoveredTask.task_id))).scene_id,'subagent-test-scene');
 report.cases.push({name:'missing-scene-and-envelope-routing',status:'done'});
 // The receiving service may have applied the request before losing its reply.
 for(const name of ['callbackBusy','lostResponse']){
  const task=await run(name);
  await until(async()=>(await call('portal_subagent_status',{task_id:task.task_id})).callback==='sent');
  const attempts=callbacks.filter(item=>item.task_id===task.task_id);
  assert.equal(attempts.length,2);
  assert.deepEqual(attempts[0],attempts[1]);
  assert.equal(attempts[0].scene_id,'subagent-test-scene');
  assert(attempts[0].summary.includes('CASE_DONE:'+name));
  assert.equal(await readFinal(task.task_id,1024,'sent'),'CASE_DONE:'+name);
 }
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
  await writeFile(path.join(workspace,'crash-probe.cjs'),`
   require('node:fs').writeFileSync(process.argv[2]+'.pid',String(process.pid));
   setTimeout(()=>{},30000);
  `);
  for(const name of ['crashForeground','crashBackground']){
   const task=await spawnCase(name);
   const pid=await until(async()=>Number(await readFile(path.join(workspace,name+'.pid'),'utf8').catch(()=>'')));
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
 for(const name of ['callbackBusy','lostResponse']){
  assert.equal(callbacks.filter(c=>c.result?.brief?.startsWith('CASE:'+name)).length,2);
 }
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
 const executorSettings=path.join(path.dirname(registration),'work-agent-connections.json');
 assert.equal(permissionMode,'full-access');
 const baseline=approvals.length;
 const currentMode=await handlers['beings:access-mode']();
 if(!currentMode.full)await handlers['beings:change-access-mode'](currentMode.scope,currentMode.revision,true);
 await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{internal:'supervised'}}));
 await run('denied');
 assert.equal(approvals.length,baseline+1);
 const executorReview=JSON.parse(approvals.at(-1).args);
 assert.equal(executorReview.tool,'portal_file_write');
 assert.equal(path.basename(executorReview.target),'denied.txt');
 await assert.rejects(readFile(path.join(workspace,'denied.txt')),{code:'ENOENT'});
 await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{}}));
 await run('allowed');
 assert.equal(approvals.length,baseline+1);
 await rm(path.join(workspace,'allowed.txt'));
 const elevated=await handlers['beings:access-mode']();
 await handlers['beings:change-access-mode'](elevated.scope,elevated.revision,false);
 await writeFile(executorSettings,JSON.stringify({disabled:[],permissions:{internal:'full-access'}}));
 await start('supervised');
 const restricted=approvals.length;
 await run('denied');await run('allowed');
 assert.equal(approvals.length,restricted+2);
 await rm(path.join(workspace,'allowed.txt'));
 await rm(executorSettings);
 const protectedTarget=path.join(workspace,'.env.denied.txt');
 await writeFile(protectedTarget,'original');
 await run('reviewProtected');
 assert.equal(await readFile(protectedTarget,'utf8'),'original');
 await run('reviewCommand');
 const beforeSupervised=approvals.length;
 const reviewed=approvals.slice(0,beforeSupervised).flatMap(a=>{const value=JSON.parse(a.args);return value.items??[value];});
 assert(reviewed.some(a=>a.confirmReplacement));
 assert(reviewed.some(a=>a.tool==='portal_exec'));
 assert(reviewed.every(a=>!a.livePermissionMode));
 // Same endpoint, workspace, scene and named Pi session, different account.
 const originalAccount=permissionConnection.homeAccountId;
 permissionConnection.homeAccountId=originalAccount+'-other';
 await start('supervised');
 for(const scene of ['subagent-test-scene',null]){
  for(const tool of ['portal_subagent_status','portal_subagent_log']){
   await assert.rejects(call(tool,{task_id:seed.task_id},scene),/任务所属的聊天|unknown task/);
  }
  await assert.rejects(call('portal_subagent_log',{task_id:seed.task_id,stream:'result'},scene),/任务所属的聊天|unknown task/);
  await assert.rejects(waitTasks([seed.task_id],100,scene),/unknown task/);
 }
 await assert.rejects(call('portal_subagent_control',{action:'continue',task_id:seed.task_id,message:'CASE:historyResume'}),/任务所属的聊天/);
 const separate=await spawnCase('otherSubject',{}, {session:'history',request_id:load.request_id});
 assert.notEqual(separate.task_id,launchA.task_id);
 assert.notEqual(separate.session_file,seed.session_file);
 assert.equal(separate.resumed,false);
 assert.equal((await finish(separate)).status,'done');
 permissionConnection.homeAccountId=originalAccount;
 await start('supervised');
 await assert.rejects(call('portal_subagent_status',{task_id:separate.task_id}),/任务所属的聊天/);
 assert.equal((await call('portal_subagent_spawn',load)).task_id,launchA.task_id);
 console.log('PASS same-address subject switch isolates queries, logs, wait, Pi history and launch receipts across restarts');
 await run('denied');await run('allowed');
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
 const resumes=requests.filter(row=>row.case==='historyResume').length;
 await assert.rejects(call('portal_subagent_control',{action:'continue',task_id:seed.task_id,message:'CASE:historyResume'}),/already has a continuation/);
 assert.equal(requests.filter(row=>row.case==='historyResume').length,resumes);
 assert.doesNotMatch((await call('portal_subagent_log',{task_id:followup.task_id})).output,/CASE:historySeed/);
 const isolated=await spawnCase('historyIsolated',{}, {session:'history'},'isolated-scene');
 assert.equal(isolated.resumed,false);assert.notEqual(isolated.session_file,seed.session_file);
 assert.equal((await waitTasks([isolated.task_id],15000,'isolated-scene')).completed[0].status,'done');
 report.cases.push({name:'scene-isolated-history-after-restart',status:'done'});console.log('PASS scene-isolated-history-after-restart');
 await assert.rejects(readFile(path.join(workspace,'denied.txt')), {code:'ENOENT'});assert.equal(await readFile(path.join(workspace,'allowed.txt'),'utf8'),'approved');assert.equal(approvals.length,beforeSupervised+2);assert(approvals.slice(beforeSupervised).every(a=>a.sceneId==='subagent-test-scene' && JSON.parse(a.args).arguments.create_only));
 report.cases.push({name:'approval-policy',status:'passed'});
 // The v2 server accepts parallel requests. Only Desktop serializes the dialogs.
 const displayed=[];
 waitingReview=new ToolApproval(async prompt=>{
  displayed.push(prompt.tool);
  if(displayed.length>1)return true;
  return new Promise(resolve=>prompt.signal.addEventListener('abort',()=>resolve(false),{once:true}));
 });
 const waitingApproval=await spawnCase('approvalHeld');
 await until(()=>approvals.some(request=>request.args.includes('held-approval.txt')));
 // Managed reads without a grant queue behind the first dialog. Independent
 // model work and status queries can still complete while both files wait.
 const queuedRead=await spawnCase('approvalPeer');
 await until(()=>requests.some(row=>row.case==='approvalPeer'));
 await run('independentWhileWaiting');
 assert.equal((await call('portal_subagent_status',{task_id:queuedRead.task_id})).status,'running');
 assert.equal(approvalDisconnected,false);
 assert.deepEqual(displayed,['portal_file_write']);
 await call('portal_subagent_control',{action:'cancel',task_id:waitingApproval.task_id});
 assert.equal((await finish(waitingApproval)).status,'cancelled');
 await until(()=>approvalDisconnected);
 assert.equal((await finish(queuedRead)).status,'done');
 assert.equal(requests.filter(row=>row.case==='approvalPeer').length,2);
 assert.deepEqual(displayed,['portal_file_write','portal_file_read']);
 waitingReview=undefined;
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
 if(defaultWorkDirectoryOnly){
  const mode=await handlers['beings:access-mode']();
  if(!mode.full) await handlers['beings:change-access-mode'](mode.scope,mode.revision,true);
 }
 if(compactionOnly || (!budgetOnly && !defaultWorkDirectoryOnly && !permissionRecovery)){
  await runCompactionCases({workspace,root,spawnCase,finish,call,until,callbacks,report,setModel:fn=>{compactionModel=fn;}});
  compactionModel=undefined;
 }
 if(!fileRefusalOnly && !deviceToolsOnly && !accessModeOnly && !taskOnce){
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
  // The tool case can be the first sandbox startup in a focused suite. Its own
  // execution deadline and the model idle deadline are enforced by Portal.
  const result=name==='modelTool'?await finish(task):await finish(task,10000);
  assert.equal(result.status,'done');
  assert.equal(result.result_head,`CASE_DONE:${name}`);
  report.cases.push({name,status:'done'});console.log('PASS',name);
 }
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
 for(const response of held)response.destroy();for(const s of wss.clients)s.terminate();wss.close();server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
 await mkdir('test-results/subagent',{recursive:true});await writeFile('test-results/subagent/native-results.json',JSON.stringify(report,null,2));
}
