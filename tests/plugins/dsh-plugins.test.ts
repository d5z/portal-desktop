import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { initializeLocale, locale, localeRuntime } from '../../desktop/shared/i18n';
import { modelCompatibility, modelCompatibilityText } from '../../desktop/shared/plugins/dsh';
import { DshPluginManager } from '../../desktop/main/plugins/dsh/manager';
import { containedFile, readDshMetadata, readDshPackage } from '../../desktop/main/plugins/dsh/package';
import { externalizePluginScripts } from '../../desktop/main/plugins/dsh/html';
import { compileIndexInjections } from '../../desktop/main/plugins/dsh/injections';
import { pluginIssue, startupPluginNotice } from '../../desktop/renderer/plugins/dsh/issue';
import { runInNewContext } from 'node:vm';
const roots: string[] = [], managers: DshPluginManager[] = [];
let workerDirectory: string, worker: string;
beforeAll(async () => {
  workerDirectory = await mkdtemp(path.join(os.tmpdir(), 'town-dsh-worker-'));
  worker = path.join(workerDirectory, 'host.cjs');
  await build({ entryPoints: ['desktop/main/plugins/dsh/worker.ts'], bundle: true, platform: 'node', format: 'cjs', target: 'node24', outfile: worker,
    banner: { js: "const __townModuleURL = require('node:url').pathToFileURL(__filename).href;" }, define: { 'import.meta.url': '__townModuleURL' } });
});
afterAll(async () => { if (workerDirectory) await rm(workerDirectory, { recursive: true, force: true }); });
afterEach(async () => { for (const m of managers.splice(0)) await m.stop(); for (const root of roots.splice(0)) await rm(root, {recursive:true,force:true}); });
async function fixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'town-dsh-contract-')); roots.push(home);
  const manager = new DshPluginManager(home, worker, path.resolve('node_modules/pnpm/bin/pnpm.mjs'), 'beings://desktop', path.resolve('resources/node-bin')); managers.push(manager);
  await manager.initialize();
  const make = async (name: string, source: string, extra = {}) => {
    const root = path.join(home, 'packages', name); await mkdir(root, {recursive:true});
    await writeFile(path.join(root,'package.json'),JSON.stringify({name,version:'1.0.0',type:'module',main:'host.js',dsh:{},...extra}));
    await writeFile(path.join(root,'host.js'),source);
    return {root,plugin:{id:name,version:'1.0.0',description:name,source:root,enabled:true,installedAt:new Date().toISOString(),status:'disabled' as const}};
  };
  return {home,manager,make};
}
describe('Town DSH compatibility host (real Cordis process)',()=>{
 it('provides the same listener, authenticated launch and helper lifecycle to unrelated plugins', async () => {
   const {manager,make}=await fixture();
   const opened=vi.fn(); manager.openClient=opened;
   for (const name of ['desktop-widget','status-panel']) {
     await manager.install(await make(name, `import {spawn} from 'node:child_process';
       export const inject=['webServer','connection'];
       export function apply(ctx) {
         const origin=ctx.webServer.getOrigin();
         if (!ctx.webServer.port || new URL(origin).port!==String(ctx.webServer.port)) throw new Error('Listener must exist during apply');
         const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},stdio:'ignore'});
         ctx.effect(()=>()=>new Promise(resolve=>{child.once('exit',resolve);child.kill();}));
         ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/${name}',handler(req,res) {
           res.setHeader('content-type','application/json');
           res.end(JSON.stringify({origin,host:ctx.webServer.host,protocol:ctx.webServer.protocol,url:ctx.connection.authenticatedUrl(origin),pid:child.pid,rejection:ctx.connection.requestRejection(req)}));
         }}));
       }`));
   }
   const state=await(await manager.resource(new Request('beings://desktop/desktop-widget'))).json();
   expect(state).toMatchObject({host:'127.0.0.1',protocol:'http:'});
   expect(state.rejection).toBeUndefined();
   expect((await fetch(state.origin+'/desktop-widget')).status).toBe(401);
   const launch=await fetch(state.url,{redirect:'manual'});
   expect(launch.status).toBe(303); expect(launch.headers.get('location')).toBe('./');
   const cookie=launch.headers.get('set-cookie')!.split(';')[0];
   expect((await fetch(state.origin+'/status-panel',{headers:{cookie}})).status).toBe(200);
   expect((await fetch(state.origin+'/status-panel',{headers:{cookie,origin:'https://foreign.test'}})).status).toBe(403);
   expect((await fetch(state.origin+'/',{headers:{cookie}})).status).toBe(200);
   await vi.waitFor(()=>expect(opened).toHaveBeenCalledOnce());
   const previous = locale;
   try {
     for (const [id, tag] of [['en', 'en-US'], ['zh', 'zh-CN']]) {
       initializeLocale(id);
       manager.updateLocale(localeRuntime.hostState());
       await vi.waitFor(async () => expect(await (await fetch(state.origin+'/',{headers:{cookie}})).text()).toContain('lang="'+tag+'"'));
     }
     const active = await (await manager.resource(new Request('beings://desktop/desktop-widget'))).json();
     expect(active.pid).toBe(state.pid);
   } finally {
     initializeLocale(previous);
     manager.updateLocale(localeRuntime.hostState());
   }
   await manager.enable('desktop-widget',false);
   expect(()=>process.kill(state.pid,0)).toThrow();
   const peer=await(await manager.resource(new Request('beings://desktop/status-panel'))).json();
   expect(peer.pid).not.toBe(state.pid);
   expect((await fetch(peer.origin+'/status-panel',{headers:{cookie}})).status).toBe(401);
 });
 it('restores the plugin host once when an installer handoff fails after shutdown',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('installer-recovery',`export const inject=['webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/recovered',handler(req,res){res.end(String(process.pid))}}))}`));
   const read=async()=>await(await manager.resource(new Request('beings://desktop/recovered'))).text();
   const before=await read();
   await manager.shutdown();
   expect((await manager.resource(new Request('beings://desktop/recovered'))).status).toBe(503);
   await Promise.all([manager.resumeAfterFailedShutdown(),manager.resumeAfterFailedShutdown()]);
   expect(manager.state().plugins[0].status).toBe('active');
   const after=await read();expect(after).not.toBe(before);
   await manager.resumeAfterFailedShutdown();expect(await read()).toBe(after);
 });
 it('normalizes every supported injection before sending it to the renderer',()=>{
   const scripts=new Map<string,string>();
   const rows=compileIndexInjections([
     {kind:'global',name:'greeting',value:'你好🌱'},
     {kind:'script',text:'globalThis.copiedGreeting = globalThis.greeting;'},
     {kind:'style',text:':root { --fixture: 1; }'},
     {kind:'script-preload',src:'/fixture.js'},
     {kind:'script-src',src:'/fixture.js',type:'module'},
     {kind:'html',placement:'body',html:'<div id="fixture">ready</div>'},
   ],[],scripts);
   const context:Record<string,unknown>={};
   for(const row of rows) if(row.kind==='script-src'&&scripts.has(row.src)) runInNewContext(scripts.get(row.src)!,context);
   expect(context).toMatchObject({greeting:'你好🌱',copiedGreeting:'你好🌱'});
   expect(rows.filter(row=>row.kind==='html').map(row=>row.html).join('')).toContain('<style>:root { --fixture: 1; }</style>');
   expect(rows).toContainEqual({kind:'html',placement:'head',html:'<link rel="preload" as="script" href="/fixture.js">'});
   expect(rows).toContainEqual({kind:'script-src',placement:'head',src:'/fixture.js',type:'module'});
   expect(rows).toContainEqual({kind:'html',placement:'body',html:'<div id="fixture">ready</div>'});
   expect(rows.every(row=>row.kind==='html'||row.kind==='script-src')).toBe(true);
 });
 it('forwards decoded compressed assets without stale encoding or length headers',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('compressed-assets',`import {gzipSync} from 'node:zlib';export const inject=['webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/compressed.js',handler(req,res){const body=gzipSync('window.greeting = "你好🌱";');res.writeHead(200,{'content-type':'text/javascript','content-encoding':'gzip','content-length':body.length});res.end(body)}}))}`));
   const response=await manager.resource(new Request('beings://desktop/compressed.js'));
   expect(await response.text()).toBe('window.greeting = "你好🌱";');
   expect(response.headers.has('content-encoding')).toBe(false);
   expect(response.headers.has('content-length')).toBe(false);
 });
 it('preserves peers through queued enable, disable, remove and reinstall operations',async()=>{
   const {manager,make}=await fixture();
   const a=await make('lifecycle-a',`export const inject=['webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/a',handler(req,res){res.end('a')}}))}`);
   const b=await make('lifecycle-b',`export const inject=['webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/b',handler(req,res){res.end('b')}}))}`);
   await manager.install(a);await manager.install(b);
   await Promise.all([manager.enable('lifecycle-b',false),manager.enable('lifecycle-b',true),manager.enable('lifecycle-b',false)]);
   expect(manager.state().plugins.find(p=>p.id==='lifecycle-b')?.enabled).toBe(false);
   expect(await (await manager.resource(new Request('beings://desktop/a'))).text()).toBe('a');
   expect(manager.matches('/b')).toBe(false);
   await manager.remove('lifecycle-b');await manager.install({...b,plugin:{...b.plugin,enabled:true}});
   expect(await (await manager.resource(new Request('beings://desktop/b'))).text()).toBe('b');
   expect(manager.state().plugins.every(p=>p.status==='active')).toBe(true);
 },15000);
 it('contains a Fetch body error without exiting the host or losing other routes',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('body-error',`export const inject=['connection','webServer'];export function apply(ctx){ctx.effect(()=>ctx.connection.fetch.register({path:'/broken-body',fetch:()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('start'));setTimeout(()=>c.error(new Error('body failed')),30)}}))}));ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/healthy',handler(req,res){res.end('healthy')}}))}`));
   const response=await manager.resource(new Request('beings://desktop/broken-body'));
   await expect(response.text()).rejects.toThrow();
   expect(await (await manager.resource(new Request('beings://desktop/healthy'))).text()).toBe('healthy');
   expect(manager.state().plugins[0].status).toBe('active');
 });
 it('does not resolve missing packages under disabled rows or groups',async()=>{
   const {manager,make}=await fixture();
   const bundle=await make('disabled-missing','',{main:undefined,dsh:{bundle:{patch:'patch.yml'}}});
   await writeFile(path.join(bundle.root,'patch.yml'),'- insert:\n    - id: absent\n      name: absent-package\n      disabled: true\n    - id: group\n      name: cordis:group\n      group: true\n      disabled: true\n      config:\n        - id: child\n          name: missing-child\n');
   await manager.install(bundle);
   expect(manager.state().plugins[0]).toMatchObject({status:'active'});
 });
 it('activates string exports entrypoints rather than reporting a silent no-op',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('string-exports',`export const inject=['webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/exports',handler(req,res){res.end('loaded')}}))}`,{main:undefined,exports:'./host.js'}));
   expect(await (await manager.resource(new Request('beings://desktop/exports'))).text()).toBe('loaded');
 });
 it('does not launch a late plugin host when Town quits during initialization',async()=>{
   const home=await mkdtemp(path.join(os.tmpdir(),'town-dsh-quit-'));roots.push(home);
   const manager=new DshPluginManager(home,worker,path.resolve('node_modules/pnpm/bin/pnpm.mjs'),'beings://desktop', path.resolve('resources/node-bin'));managers.push(manager);
   const starting=manager.initialize();
   await manager.shutdown();await starting;
   expect((await manager.resource(new Request('beings://desktop/@town-dsh/rpc'))).status).toBe(503);
   // Initialization is cached and cannot restart the host after shutdown.
   await manager.initialize();
   expect((await manager.resource(new Request('beings://desktop/@town-dsh/rpc'))).status).toBe(503);
 });
 it('externalizes executable document scripts without rewriting JSON or external scripts',()=>{
   const scripts=new Map<string,string>();
   const html=externalizePluginScripts('<!doctype html><html><head></head><body><script data-example="a>b">window.ready = true;</script><script type="application/json">{"keep":true}</script><script src="/original.js"></script></body></html>',scripts);
   expect(html).toContain('/@town-dsh/document-scripts/');
   expect([...scripts.values()]).toEqual(['window.ready = true;']);
   expect(html).toContain('<script type="application/json">{"keep":true}</script>');
   expect(html).toContain('<script src="/original.js"></script>');
 });
 it('serves authenticated routes, preserves config and removes routes on disable/restart',async()=>{
   const {home,manager,make}=await fixture();
   const entry=await make('route-plugin',`export const inject=['webServer']; export function apply(ctx,config){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/fixture',handler(req,res){res.setHeader('content-type','application/json');res.end(JSON.stringify({value:config.value||'first'}));}}));}`);
   await manager.install(entry);
   expect(manager.state().plugins[0].status).toBe('active');
   expect(await (await manager.resource(new Request('beings://desktop/fixture'))).json()).toEqual({value:'first'});
   expect((await manager.resource(new Request('beings://desktop/fixture',{method:'POST',headers:{origin:'https://attacker.invalid'}}))).status).toBe(403);
   await manager.configure('route-plugin',{value:'saved'});
   expect(await (await manager.resource(new Request('beings://desktop/fixture'))).json()).toEqual({value:'saved'});
   await manager.stop();
   const second=new DshPluginManager(home,manager.worker,manager.pnpmCLI,manager.shellOrigin,manager.nodeBin);managers.push(second);await second.initialize();
   expect(await (await second.resource(new Request('beings://desktop/fixture'))).json()).toEqual({value:'saved'});
   await second.enable('route-plugin',false);
   expect(second.matches('/fixture')).toBe(false);expect(second.state().plugins[0].status).toBe('disabled');
   await second.enable('route-plugin',true);expect(second.matches('/fixture')).toBe(true);
   await second.remove('route-plugin');expect(second.state().plugins).toHaveLength(0);
 },20000);
 it('reports missing services and never executes a dependent plugin',async()=>{
   const {manager,make}=await fixture();
   const entry = await make('agent-plugin',`export const inject=['agents','sessions'];export function apply(){throw new Error('must not run')}`);
   expect(await manager.install(entry)).toBe(false);
   const disabled = {enabled:false,status:'disabled',missingServices:['agents','sessions']};
   expect(manager.state().plugins[0]).toMatchObject(disabled);
   await expect(manager.enable('agent-plugin',true)).rejects.toThrow('已停用');
   expect(manager.state().plugins[0]).toMatchObject(disabled);
   await manager.stop();
   const restarted = new DshPluginManager(manager.home, worker, manager.pnpmCLI, manager.shellOrigin, manager.nodeBin);
   managers.push(restarted); await restarted.initialize();
   expect(restarted.state().plugins[0]).toMatchObject(disabled);
   expect(startupPluginNotice(restarted.state().plugins, {})).toBeUndefined();
 },10000);
 it('retains missing client dependencies across restart and clears them on reactivation', async () => {
   const {manager, make} = await fixture();
   const client = await make('client-service', 'export function apply(){}');
   const legacy = await make('legacy-error', 'export function apply(){}');
   await manager.install(client);
   await manager.install(legacy);
   const { id, installedAt } = client.plugin;
   const failure = { id, installedAt, error: 'Service required', missingClient: { kind: 'service' as const, ids: ['custom-service'] } };
   await expect(manager.reportFailures([failure, { ...failure, missingClient: { kind: 'module', ids: [42 as unknown as string] } }])).rejects.toThrow('无效的插件启动结果');
   expect(manager.state().plugins[0].enabled).toBe(true);
   await manager.reportFailures([{ ...failure, installedAt: 'earlier' }]);
   expect(manager.state().plugins[0].enabled).toBe(true);
   await manager.reportFailures([failure, { id: legacy.plugin.id, installedAt: legacy.plugin.installedAt, error: 'legacy failure' }]);
   await manager.stop();
   const restarted = new DshPluginManager(manager.home, worker, manager.pnpmCLI, manager.shellOrigin, manager.nodeBin);
   managers.push(restarted); await restarted.initialize();
   const [disabled, older] = restarted.state().plugins;
   expect(disabled).toMatchObject({ enabled: false, ...failure });
   expect(pluginIssue(disabled)).toMatchObject({title: '与当前 Town 不适配', reason: '插件需要的界面服务不可用：custom-service。'});
   expect(pluginIssue(older)?.detail).toBe('legacy failure');
   expect(startupPluginNotice(restarted.state().plugins, {})).toBeUndefined();
   await restarted.enable(id, true);
   const active = restarted.state().plugins[0];
   expect(active.status).toBe('active');
   expect(pluginIssue(active)).toBeUndefined();
 }, 15000);
 it('runs plugin disposers and rolls back a broken update while preserving configuration',async()=>{
   const {home,manager,make}=await fixture();
   const marker=path.join(home,'disposed');
   const entry=await make('upgrade-plugin',`import {writeFileSync} from 'node:fs';export const inject=['webServer'];export function apply(ctx,config){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/version',handler(req,res){res.end(config.value||'initial')}}));ctx.effect(()=>()=>writeFileSync(${JSON.stringify(marker)},'disposed'))}`);
   await manager.install(entry);await manager.configure('upgrade-plugin',{value:'persisted'});
   expect(await readFile(marker,'utf8')).toBe('disposed');
   const bad=await make('upgrade-broken',`export const inject=['missing'];export function apply(){}`);
   await writeFile(path.join(bad.root,'package.json'),JSON.stringify({name:'upgrade-plugin',version:'2.0.0',type:'module',main:'host.js',dsh:{}}));
   bad.plugin={...bad.plugin,id:'upgrade-plugin',version:'2.0.0'};
   await expect(manager.install(bad)).rejects.toThrow('已恢复旧版');
   expect(manager.state().plugins[0]).toMatchObject({version:'1.0.0',status:'active'});
   expect(await (await manager.resource(new Request('beings://desktop/version'))).text()).toBe('persisted');
   await manager.remove('upgrade-plugin');await manager.install(entry);
   expect(await (await manager.resource(new Request('beings://desktop/version'))).text()).toBe('persisted');
 },15000);
 it('resolves providers regardless of installation order and detects provider removal',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('consumer',`export const inject=['fixture','webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/dep',handler(req,res){res.end(ctx.fixture)}}))}`));
   await manager.install(await make('provider',`export function apply(ctx){ctx.provide('fixture','available')}`));
   expect(manager.state().plugins.find(p=>p.id==='consumer')).toMatchObject({enabled:false});
   await manager.enable('consumer',true);
   expect(manager.state().plugins.find(p=>p.id==='consumer')?.missingServices).toBeUndefined();
   expect(manager.state().plugins,JSON.stringify(manager.state().plugins)).toEqual(expect.arrayContaining([expect.objectContaining({id:'consumer',status:'active'}),expect.objectContaining({id:'provider',status:'active'})]));
   expect(await (await manager.resource(new Request('beings://desktop/dep'))).text()).toBe('available');
   await manager.enable('provider',false);expect(manager.state().plugins.find(p=>p.id==='consumer')?.status).toBe('blocked');expect(manager.matches('/dep')).toBe(false);
 },15000);
 it('ignores late activation errors after a running worker crashes and can restart it',async()=>{
   const {manager,make}=await fixture();
   const peer = await make('healthy-peer', `export function apply(){}`);
   await manager.install(peer);
   await manager.install(await make('worker-exit', `export const inject=['webServer'];export function apply(ctx){
     ctx.webServer.register({kind:'exact',path:'/exit',handler(req,res){res.end('ok');setTimeout(()=>process.kill(process.pid,'SIGKILL'),20)}});
     ctx.on('webserver/index-inject',rows=>rows.push({kind:'style',text:'.fixture{}'}));
   }`));
   expect(await (await manager.resource(new Request('beings://desktop/exit'))).text()).toBe('ok');
   await vi.waitFor(() => expect(manager.state().plugins.every(p => p.status === 'error')).toBe(true));
   expect(manager.state().injections).toEqual([]);
   await manager.reportFailures([{id:peer.plugin.id,installedAt:peer.plugin.installedAt,error:'stale client error'}]);
   expect(manager.state().plugins.every(p => p.enabled)).toBe(true);
   await manager.enable('worker-exit', false);
   expect(manager.state().plugins.find(p => p.id === peer.plugin.id)).toMatchObject({enabled:true,status:'active'});
 });
 it('contains crashing plugins and retains a usable recovery state',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('healthy-peer',`export function apply(){}`));
   expect(await manager.install(await make('crash-plugin',`export function apply(){process.exit(7)}`))).toBe(false);
   expect(manager.state().plugins.find(p=>p.id==='crash-plugin')).toMatchObject({status:'disabled',enabled:false});
   expect(manager.state().plugins.find(p=>p.id==='healthy-peer')).toMatchObject({status:'active',enabled:true});
   await manager.disableAll();expect(manager.state().plugins[0]).toMatchObject({enabled:false,status:'disabled'});
 },10000);
 it('installs a local npm plugin without running scripts, then builds with the private Node launcher after approval',async()=>{
   const {manager,make}=await fixture();
   const entry=await make('local-plugin',`export function apply(){}`,{scripts:{postinstall:'node build.cjs'}});
   await writeFile(path.join(entry.root,'build.cjs'),`require('fs').writeFileSync('built.txt',process.execPath)`);
   vi.stubEnv('PATH', process.platform === 'win32' ? path.join(process.env.SystemRoot!, 'System32') : '/usr/bin:/bin');
   try {
     const prepared=await manager.prepare(entry.root);
     expect(prepared.entry.plugin.id).toBe('local-plugin');
     await writeFile(path.join(entry.root,'build.cjs'), 'throw Error("source changed after preparation")');
     await manager.install(prepared.entry);
     expect(manager.state().plugins[0].status).toBe('active');
     const marker=path.join(prepared.entry.root,'built.txt');
     await expect(readFile(marker)).rejects.toMatchObject({code:'ENOENT'});
     await prepared.build();
     expect(await readFile(marker,'utf8')).toBe(process.execPath);
   } finally { vi.unstubAllEnvs(); }
 },60000);
 it('rejects unsupported bundle operations, engine ranges and path escapes before execution',async()=>{
   const {home,make}=await fixture();
   const {root}=await make('invalid-plugin','',{dsh:{bundle:{patch:'patch.yml'}}});
   await writeFile(path.join(root,'patch.yml'),'- remove: core\n');
   await expect(readDshPackage(root)).rejects.toThrow('insert');
   await writeFile(path.join(root,'package.json'),JSON.stringify({name:'invalid-plugin',version:'1.0.0',dsh:{},engines:{dsh:'>=99.0.0'}}));
   await expect(readDshPackage(root)).rejects.toThrow('99.0.0');
   const outside=path.join(home,'outside');
   await mkdir(outside);await writeFile(path.join(outside,'entry.js'),'');
   await symlink(outside,path.join(root,'escape'),process.platform === 'win32' ? 'junction' : 'dir');
   await expect(containedFile(root,'escape/entry.js')).rejects.toThrow('越过');
 });
 it('uses exact routes before the longest prefix regardless of registration order',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('routing',`export const inject=['webServer'];export function apply(ctx){for(const [kind,path,value] of [['prefix','/a','broad'],['prefix','/a/b','nested'],['exact','/a/b/c','exact']])ctx.effect(()=>ctx.webServer.register({kind,path,handler(req,res){res.end(value)}}));}`));
   expect(await (await manager.resource(new Request('beings://desktop/a/b/c'))).text()).toBe('exact');
   expect(await (await manager.resource(new Request('beings://desktop/a/b/d'))).text()).toBe('nested');
 });
 it('discovers bundle child clients and preserves independent row configurations through id patches',async()=>{
   const {manager,make}=await fixture();
   const bundle=await make('bundle','',{main:undefined,dsh:{bundle:{patch:'patch.yml'}}});
   const child=path.join(bundle.root,'node_modules','child');await mkdir(child,{recursive:true});
   await writeFile(path.join(child,'package.json'),JSON.stringify({name:'child',version:'1.0.0',type:'module',exports:{'.':'./host.js','./client':'./client.js'},dsh:{client:{platform:'web'}}}));
   await writeFile(path.join(child,'client.js'),'window.__ModuleLoader__.load({id:"child",factory:()=>({apply(){}})});');
   await writeFile(path.join(child,'host.js'),`export const inject=['webServer'];export function apply(ctx,config){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/child',handler(req,res){res.end(config.value)}}));}`);
   await writeFile(path.join(bundle.root,'patch.yml'),'- insert:\n    - id: child-row\n      name: child\n      config: { value: before }\n- id: child-row\n  config: { value: patched }\n');
   await manager.install(bundle);
   expect(manager.state().plugins[0]).toMatchObject({status:'active'});
   expect(manager.state().clients).toEqual([expect.objectContaining({id:'child',owner:'bundle'})]);
   expect(await (await manager.resource(new Request('beings://desktop/child'))).text()).toBe('patched');
 });
 it('combines legacy and modern injections while preserving plugin deduplication guards',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('legacy',`export const inject=['webServer'];export function apply(ctx){ctx.webServer.tapIndex(html=>html.replace('</body>','<div id="legacy-marker"></div></body>'));}`));
   await manager.install(await make('modern',`export const inject=['webServer'];export function apply(ctx){ctx.on('webserver/index-inject',rows=>rows.push({kind:'style',text:'.modern{}'},{kind:'html',placement:'body',html:'<div id="modern-marker"></div>'}));ctx.webServer.tapIndex(html=>html.includes('modern-marker')?html:html.replace('</body>','<div id="duplicate"></div></body>'));}`));
   const html=manager.state().injections.map(row=>row.kind==='html'?row.html:'').join('');
   const rows = manager.state().injections;
   expect(rows.filter(row => row.kind === 'html').map(row => row.owner)).toEqual(['modern', 'modern', 'legacy']);
   expect(html).toContain('legacy-marker');expect(html).toContain('modern-marker');expect(html).not.toContain('duplicate');expect(html).toContain('.modern{}');
 });
 it('rebases module imports, dynamic imports and import.meta.url against the plugin document',()=>{
   const scripts=new Map<string,string>();
   externalizePluginScripts('<script type="module">import "./helper.js"; export {x} from "../shared.js"; import("./lazy.js"); console.log(import.meta.url)</script>',scripts,'https://town.test/editor/index.html');
   const source=[...scripts.values()][0];
   expect(source).toContain('https://town.test/editor/helper.js');expect(source).toContain('https://town.test/shared.js');expect(source).toContain('https://town.test/editor/lazy.js');expect(source).toContain('"https://town.test/editor/index.html"');
 });
 it('keeps an active stream alive beyond the response-header timeout and propagates cancellation',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('stream',`export const inject=['webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/stream',handler(req,res){res.writeHead(200,{'content-type':'text/event-stream'});res.write('start\\n');const timer=setInterval(()=>res.write('tick\\n'),1000);res.on('close',()=>clearInterval(timer));}}));}`));
   const controller=new AbortController();const response=await manager.resource(new Request('beings://desktop/stream',{signal:controller.signal}));const reader=response.body!.getReader();
   const started=Date.now();while(Date.now()-started<31000){const chunk=await reader.read();expect(chunk.done).toBe(false);}
   controller.abort();let aborted=false;for(let i=0;i<5;i++){try{const next=await reader.read();if(next.done){aborted=true;break;}}catch{aborted=true;break;}}expect(aborted).toBe(true);
 },40000);
 it('persists settings mutations, refuses stale revisions, and restores values after restart',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('configurable',`export function apply(){}`));
   const rpc=async(method:string,args:unknown[]=[])=> (await manager.resource(new Request('beings://desktop/@town-dsh/rpc',{method:'POST',body:JSON.stringify({service:'settings',method,args})}))).json();
   const before=await rpc('describe');expect(before.value.namespaces[0].revision).toBe(0);
   for (const invalid of [null, {op:'set',path:[1]}, {op:'set',path:[],value:[]}, {op:'unset',path:['__proto__']}]) {
     const reply = await rpc('mutate',['configurable',[{op:'set',path:['color'],value:'partial'},invalid],0]);
     expect(reply).toMatchObject({ok:false});
   }
   expect((await rpc('describe')).value.namespaces[0]).toEqual(before.value.namespaces[0]);
   const saved=await rpc('mutate',['configurable',[{op:'set',path:['color'],value:'blue'}],0]);expect(saved).toMatchObject({ok:true,value:{value:{color:'blue'},revision:1}});
   expect(await rpc('mutate',['configurable',[{op:'set',path:['color'],value:'red'}],0])).toMatchObject({ok:false});
   await manager.enable('configurable',false);await manager.enable('configurable',true);
   expect((await rpc('describe')).value.namespaces[0].value).toEqual({color:'blue'});
 },15000);

 it('executes nested HTML scripts and preserves module type and inert JSON',async()=>{
   const {manager,make}=await fixture();
   await manager.install(await make('nested-script',`export function apply(ctx){ctx.on('webserver/index-inject',rows=>rows.push({kind:'html',placement:'body',html:'<div id="mount"><script type="module">import \"/helper.js\";</script><script type="application/json" id="data">{"x":1}</script></div>'}));}`));
   const rows=manager.state().injections;
   expect(rows.every(row => row.owner === 'nested-script')).toBe(true);
   expect(rows.some(row=>row.kind==='script-src'&&row.type==='module')).toBe(true);
   expect(rows.map(row=>row.kind==='html'?row.html:'').join('')).toContain('application/json');
   expect(rows.map(row=>row.kind==='html'?row.html:'').join('')).not.toContain('type="module"');
 });
 it('uses declared Remote methods for unary and streamed calls and rejects private members',async()=>{
   const {manager,make}=await fixture();
   const entry=await make('remote-fixture',`import {TypertRemoteService,Remote} from '@deepseek-ai/dsh-typert-protocol';
     const initializers=[];
     class Example extends TypertRemoteService {
       constructor(ctx){super(ctx,'fixtureRemote');for(const fn of initializers)fn.call(this)}
       echo(value){return {echo:value}} privateMethod(){return 'private'}
       async *items(){yield 1;yield 2;}
     }
     for(const name of ['echo','items']){const context={kind:'method',name,static:false,private:false,addInitializer:fn=>initializers.push(fn)};if(name==='items')Remote({mode:'stream'})(Example.prototype[name],context);else Remote(Example.prototype[name],context)}
     export function apply(ctx){new Example(ctx)}`);
   await symlink(path.resolve('node_modules'),path.join(entry.root,'node_modules'),process.platform === 'win32' ? 'junction' : 'dir');
   await manager.install(entry);expect(manager.state().plugins[0].status).toBe('active');
   const call=(method:string,args:unknown[]=[])=>manager.resource(new Request('beings://desktop/@town-dsh/rpc',{method:'POST',body:JSON.stringify({service:'fixtureRemote',method,args})}));
   expect(await (await call('echo',['test'])).json()).toEqual({ok:true,value:{echo:'test'}});
   expect(await (await call('items')).text()).toBe('{"ok":true,"value":1}\n{"ok":true,"value":2}\n');
   expect(await (await call('privateMethod')).json()).toMatchObject({ok:false});
 });
 it('redacts secrets in every settings layer and keeps nested inherited configuration',async()=>{
   const {manager,make}=await fixture();
   const entry=await make('secret-fixture',`import z from '@deepseek-ai/schemastery'; export const Config=z.object({password:z.string().role('secret').default('default-secret'),nested:z.object({left:z.number().default(1),right:z.number().default(2)})});export function apply(){}`);
   await symlink(path.resolve('node_modules'),path.join(entry.root,'node_modules'),process.platform === 'win32' ? 'junction' : 'dir');
   await manager.install(entry);await manager.configure('secret-fixture',{password:'base-secret',nested:{left:4,right:5}});
   const call=async(method:string,args:unknown[]=[])=> (await manager.resource(new Request('beings://desktop/@town-dsh/rpc',{method:'POST',body:JSON.stringify({service:'settings',method,args})}))).json();
   const changed=await call('mutate',['secret-fixture',[{op:'set',path:['nested','right'],value:8},{op:'set',path:['password'],value:'user-secret'}],0]);
   expect(changed.ok).toBe(true);expect(changed.value.value.nested).toEqual({left:4,right:8});
   const wire=JSON.stringify(await call('describe'));for(const secret of ['default-secret','base-secret','user-secret'])expect(wire).not.toContain(secret);
   expect(changed.value.secrets).toEqual(expect.arrayContaining([expect.objectContaining({path:['password'],set:true})]));
 });

 it('retains native group isolation and YAML expressions without loading disabled descendants',async()=>{
   const {manager,make}=await fixture();
   const bundle=await make('group-bundle','',{main:undefined,dsh:{bundle:{patch:'patch.yml'}}});
   for(const [name,source] of Object.entries({
     'group-provider':`export function apply(ctx,config){ctx.provide('groupValue',config.value)}`,
     'group-consumer':`export const inject=['groupValue','webServer'];export function apply(ctx){ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/isolated',handler(req,res){res.end(String(ctx.groupValue))}}))}`,
     'group-disabled':`export function apply(){throw new Error('disabled child must not run')}`
   })) { const dir=path.join(bundle.root,'node_modules',name);await mkdir(dir,{recursive:true});await writeFile(path.join(dir,'package.json'),JSON.stringify({name,version:'1.0.0',type:'module',main:'index.js'}));await writeFile(path.join(dir,'index.js'),source); }
   await writeFile(path.join(bundle.root,'patch.yml'),`- insert:
  - id: scope
    name: cordis:group
    group: true
    config:
      - id: provider-a
        name: group-provider
        isolate: {groupValue: a}
        config: {value: !!js '1 + 2'}
      - id: provider-b
        name: group-provider
        isolate: {groupValue: b}
        config: {value: 9}
      - id: consumer
        name: group-consumer
        isolate: {groupValue: a}
        disabled: !!js 'false'
  - id: disabled-group
    name: cordis:group
    group: true
    disabled: !!js 'true'
    config:
      - id: ignored
        name: group-disabled
`);
   await manager.install(bundle);expect(manager.state().plugins[0],JSON.stringify(manager.state())).toMatchObject({status:'active'});
   expect(await (await manager.resource(new Request('beings://desktop/isolated'))).text()).toBe('3');
 });

});

it('ignores a late model lookup after switching to another Being', async () => {
  const { manager } = await fixture();
  let release!: () => void;
  const old = new Promise<void>(resolve => { release = resolve; });
  manager.resolveModel = async () => {
    await old;
    return { compatibility: { supported: true, message: 'obsolete' } };
  };
  const previous = manager.refreshModelCompatibility();
  manager.resolveModel = async () => ({ compatibility: { supported: true, message: 'current' } });
  await manager.refreshModelCompatibility();
  release();
  await previous;
  expect(manager.state().modelCompatibility?.message).toBe('current');
});

it('drops access on disconnect even if a previous model lookup is still running', async () => {
  const { manager } = await fixture();
  manager.resolveModel = async () => ({ compatibility: { supported: true, message: 'connected' } });
  await manager.refreshModelCompatibility();
  const pending = manager.refreshModelCompatibility();
  manager.clearModel();
  expect(manager.state().modelCompatibility?.supported).toBe(false);
  await pending;
  expect(manager.state().modelCompatibility?.supported).toBe(false);
});


it('reads exported package translations and exchanges stable limitation ids with the live worker', async () => {
  const { manager, make } = await fixture();
  const entry = await make('localized-package', `
    export const inject = ['speechToText', 'agentDefaultModel'];
    export function apply() {}
  `, { exports: { '.': './host.js', './locale/*.json': './labels/*.json' } });
  await mkdir(path.join(entry.root, 'labels'));
  await writeFile(path.join(entry.root, 'labels/en.json'), JSON.stringify({ meta: { title: 'Tools' } }));
  await writeFile(path.join(entry.root, 'labels/zh.json'), JSON.stringify({ meta: { title: '工具', description: '一组工具' } }));
  await manager.install(entry);
  const plugin = manager.state().plugins[0];
  expect(plugin.meta).toEqual({
    title: { en: 'Tools', zh: '工具' },
    description: { en: 'localized-package', zh: '一组工具' },
  });
  expect(plugin.limitations?.sort()).toEqual(['modelService', 'speechUnsupported']);
  await manager.enable(entry.plugin.id, false);
  expect(manager.state().plugins[0].meta).toEqual(plugin.meta);
});

it('ignores exported locale resources outside the package and invalid metadata', async () => {
  const { home, make } = await fixture();
  const entry = await make('unsafe-label', '', { exports: { './locale/*.json': './locale/*.json' } });
  const dir = path.join(home, 'outer');
  await mkdir(dir);
  await writeFile(path.join(dir, 'en.json'), JSON.stringify({ meta: { title: 'Outside' } }));
  await symlink(dir, path.join(entry.root, 'locale'), 'junction');
  expect(await readDshMetadata(entry.root, entry.plugin)).toBeUndefined();
  const broken = await make('broken-label', '', { exports: { './locale/*.json': './locale/*.json' } });
  await mkdir(path.join(broken.root, 'locale'));
  await writeFile(path.join(broken.root, 'locale/en.json'), '{');
  expect(await readDshMetadata(broken.root, broken.plugin)).toBeUndefined();
});

it('translates existing model status without rerunning model discovery or changing raw errors', () => {
  const previous = locale;
  try {
    initializeLocale('zh');
    const status = structuredClone(modelCompatibility({ key: 'subagentProtocol', modelId: 'my-model', protocol: 'my-protocol' }, { key: 'modelReadFailed', status: 503 }));
    expect(status.message).toContain('当前模型');
    initializeLocale('en');
    expect(modelCompatibilityText(status)).toMatch(/HTTP 503.*my-model.*my-protocol/);
    expect(modelCompatibilityText({ supported: false, message: '原始错误 {status}' })).toBe('原始错误 {status}');
  } finally {
    initializeLocale(previous);
  }
});
