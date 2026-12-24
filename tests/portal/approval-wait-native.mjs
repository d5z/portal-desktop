// Real Desktop command server and bundled Portal, with a local Loom peer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { build } from 'esbuild';

const folder=await realpath(await mkdtemp(path.join(os.tmpdir(),'town-approval-wait-')));
const entry=path.join(folder,'commands.cjs');
const profile=path.join(folder,'client.json');
const config=path.join(folder,'portal.toml');
const server=new WebSocketServer({host:'127.0.0.1',port:0});
await once(server,'listening');
const endpoint='http://127.0.0.1:'+server.address().port+'/approval';
let engine, commands, socket;
const replies=[];
async function until(condition){
 const start=Date.now();
 while(!condition()){
   if(Date.now()-start>12000)throw Error('Timed out waiting for '+String(condition));
   await delay(30);
 }
}
try{
 await build({stdin:{contents:['chat/approval-dialogs','chat/tool-approval','portal/client-server'].map(name=>"export * from './desktop/main/"+name+"'").join(';'),resolveDir:process.cwd()},bundle:true,platform:'node',outfile:entry});
 const {default:{ApprovalDialogs,ToolApproval,ClientCommandServer}}=await import(pathToFileURL(entry));
 const dialogs=new ApprovalDialogs(()=>{});
 const approval=new ToolApproval(()=>'supervised',input=>dialogs.request(input));
 commands=new ClientCommandServer(profile,()=>endpoint,{'security-approve':(request,signal)=>approval.request(request,signal)});
 await commands.start();
 server.on('connection',peer=>peer.on('message',bytes=>{
  const message=JSON.parse(bytes);
  if(message.loom_token){socket=peer;peer.send(JSON.stringify({ok:true,relay_keepalive:'text-v1'}));}
  else if(message.type==='keepalive')peer.send(JSON.stringify({type:'keepalive_ack'}));
  else if(message.id)replies.push(message);
 }));
 await writeFile(config,'name = "approval"\nworkspace = '+JSON.stringify(folder)+'\nkits_enabled = false\n[subagent]\nenabled = false\n');
 engine=spawn(process.env.PORTAL_SANDBOX_BINARY || path.resolve('resources',process.platform==='win32'?'heart-portal.exe':'heart-portal'),['--config',config,'--connect',endpoint+'/?token=test-approval','--permission-mode','supervised'],{
  cwd:folder,windowsHide:true,stdio:'ignore',env:{...process.env,HOME:folder,USERPROFILE:folder,HEART_PORTAL_CLIENT_MANAGED:'1',HEART_PORTAL_SUPERVISED:'1',HEART_PORTAL_CLIENT_FILE:profile}
 });
 await until(()=>socket);
 const file=path.join(folder,'approval-result.txt');
 socket.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'portal_file_write',arguments:{path:file,content:'approved once'}}}));
 await until(()=>dialogs.current());
 const {id}=dialogs.current();
 console.log('Waiting past the former 60/65/70 second deadlines');
 await delay(125000);
 assert.equal(replies.length,0);
 assert.equal(dialogs.current()?.id,id);
 await assert.rejects(readFile(file),{code:'ENOENT'});
 dialogs.answer(id,true);
 assert.throws(()=>dialogs.answer(id,true));
 await until(()=>replies.length);
 assert.equal(replies.length,1);
 assert.equal(replies[0].id,1);
 assert.equal(await readFile(file,'utf8'),'approved once');
 console.log('PASS approved original call after 125 seconds with one response and no redispatch');
}finally{
 engine?.kill();
 for(const client of server.clients)client.terminate();
 server.close();
 await commands?.close();
 await rm(folder,{recursive:true,force:true,maxRetries:3});
}
