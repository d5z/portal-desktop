// Use the same Pi installation as the desktop runtime after pnpm run build:portal.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { portalSource } from '../../scripts/portal-source.mjs';
import recipe from '../../scripts/portal-runtime/pi/package.json' with { type: 'json' };
const piPackage = '@mariozechner/pi-coding-agent';
const piRoot = path.resolve('resources/portal-runtime/pi/node_modules', piPackage);
const version = JSON.parse(readFileSync(path.join(piRoot, 'package.json'), 'utf8')).version;
assert.equal(version, recipe.dependencies[piPackage]);
const { createAgentSession, DefaultResourceLoader, SessionManager } = await import(pathToFileURL(path.join(piRoot,'dist/index.js')));
const fixture = mkdtempSync(path.join(os.tmpdir(),'portal-pi-bridge-'));
const agentDir = path.join(fixture,'agent'); mkdirSync(agentDir);
const extension = path.join(fixture,'bridge.mjs');
const definitions = [{name:'portal_file_read',description:'Read via Portal',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']} }];
const batch={tools:definitions.map(tool=>tool.name),limit:2,bytes:512};
writeFileSync(extension,readFileSync(path.join(portalSource, 'portal/src/subagent/tool_bridge.mjs'),'utf8')
  .replace('/*PORTAL_TOOL_DEFINITIONS*/[]',JSON.stringify(definitions))
  .replace('/*PORTAL_FILE_BATCH*/null',JSON.stringify(batch)));
const received=[];
const server = net.createServer(socket => {
  let text='';
  socket.setEncoding('utf8');
  socket.on('data',data=>{
    text+=data;
    if(!text.includes('\n'))return;
    const message=JSON.parse(text);
    received.push(message);
    const result=label=>({content:[{type:'text',text:label}]});
    const response=message.fileCalls?.map(call=>result(call.callId))??result('broker-result');
    socket.end(JSON.stringify(response)+'\n');
  });
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
process.env.PORTAL_TOOL_PORT=String(server.address().port); process.env.PORTAL_TOOL_TOKEN='test-capability';
let session;
try {
  const { default: portalTools } = await import(pathToFileURL(extension));
  const resourceLoader = new DefaultResourceLoader({
    cwd: fixture, agentDir, noExtensions: true, noSkills: true, noPromptTemplates: true,
    extensionFactories: [pi => portalTools(pi, undefined, () => false)],
  });
  await resourceLoader.reload();
  const result = await createAgentSession({cwd:fixture,agentDir,tools:[],resourceLoader,sessionManager:SessionManager.inMemory()});
  session=result.session;
  assert.deepEqual(result.extensionsResult.errors,[]);
  await session.bindExtensions({});
  assert.equal((await session.extensionRunner.emitToolCall({type:'tool_call',toolName:'bash',toolCallId:'forged',input:{command:'echo bypass'}})).block,true);
  assert.deepEqual(session.getActiveToolNames(),['portal_file_read']);
  // Pi retains an inactive built-in catalog; only active tools reach the model.
  assert.deepEqual(session.agent.state.tools.map(t=>t.name),['portal_file_read']);
  const tool = session.agent.state.tools.find(t=>t.name==='portal_file_read');
  const value=await tool.execute('test-id',{path:'notes.txt'},new AbortController().signal);
  assert.equal(value.content[0].text,'broker-result');
  assert.deepEqual(received.shift(),{token:'test-capability',callId:'test-id',tool:'portal_file_read',arguments:{path:'notes.txt'}});
  const signal=new AbortController().signal;
  const invoke=(id,owner=signal,file=id)=>tool.execute(id,{path:file},owner);
  const pair=await Promise.all([invoke('first'),invoke('second')]);
  assert.deepEqual(pair.map(item=>item.content[0].text),['first','second']);
  assert.equal(received.length,1);
  const group=received.shift();
  assert.equal(group.token,process.env.PORTAL_TOOL_TOKEN);
  assert.deepEqual(group.fileCalls.map(call=>call.callId),['first','second']);
  // Distinct execution signals and excessive count or encoded size keep the single-call transport.
  await Promise.all([invoke('other',new AbortController().signal),invoke('original')]);
  await Promise.all([invoke('a'),invoke('b'),invoke('c')]);
  await Promise.all([invoke('large',signal,'字'.repeat(batch.bytes/2)),invoke('small')]);
  assert.equal(received.length,7);
  assert(received.every(message=>message.tool===tool.name && !message.fileCalls));
  const abort=new AbortController(); abort.abort();
  await assert.rejects(()=>tool.execute('cancelled',{path:'notes.txt'},abort.signal),/cancel/i);
  console.log(`Pi ${version} loaded the Portal extension and verified tool access, grouped calls, signal isolation, fallback and cancellation.`);
} finally {session?.dispose();server.close();delete process.env.PORTAL_TOOL_PORT;delete process.env.PORTAL_TOOL_TOKEN;rmSync(fixture,{recursive:true,force:true});}
