// Actual Electron protocol, preload and model panel; isolated HTTP model fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { build as rendererBuild } from '../../scripts/renderer-build.mjs';
import electronPath from 'electron';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
const root = await mkdtemp(path.join(os.tmpdir(), 'town-model-network-'));
const requests = [];
const glm = 'glm5.3flash', deepseek = 'deepseek-v41-flash-1017';
const models = [{id:glm,name:deepseek},{id:deepseek,name:deepseek}];
const completions = [];
let heart = {provider:'openai',model:'being-only',thinking:'medium'};
let staleRoute, rollback = false;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let body = ''; for await (const chunk of req) body += chunk;
  requests.push({path:url.pathname, method:req.method, body});
  if (url.pathname === '/v1/chat/completions') {
    completions.push(JSON.parse(body).model);
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    return res.end('data: [DONE]\n\n');
  }
  assert.equal(url.searchParams.get('token'), 'fixture-token');
  if (url.pathname.endsWith('/api/chat/stream')) {
    // The next turn is routed by the fixture's saved config, without a model hint from the page.
    assert.equal(JSON.parse(body).model, undefined);
    assert.equal(heart.base_url, hostedBase);
    const response = await fetch(heart.base_url + '/chat/completions', {
      method:'POST',body:JSON.stringify({model:heart.model}),
    });
    res.writeHead(response.status, {'Content-Type':'text/event-stream'});
    return res.end(await response.text());
  }
  assert.equal(req.headers['x-relay-secret'], 'fixture-secret');
  if (url.pathname.endsWith('/keys')) { res.writeHead(429, {'Content-Type':'text/plain'}); res.end('fixture raw key rejection'); return; }
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname.endsWith('/config')) {
    if (req.method === 'GET') return res.end(JSON.stringify(heart));
    const patch = JSON.parse(body);
    if (rollback) return res.end(JSON.stringify({ok:true,rolled_back:true,config:heart}));
    if (patch.model) staleRoute = {provider:heart.provider,model:heart.model,name:heart.model};
    heart = {...heart,...patch};
    return res.end(JSON.stringify({ok:true,config:heart}));
  }
  if (url.pathname.endsWith('/routes')) return res.end(JSON.stringify({routes:[
    {id:'openai',name:'OpenAI',has_key:true},
    {id:'self-hosted',name:'自部署',keyless_in_loom:true,base_url:hostedBase},
  ],current:staleRoute}));
  res.end(JSON.stringify({models:url.searchParams.get('route')==='self-hosted' ? models : [{id:'being-only',name:'Being only'}]}));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}/fixture`;
const hostedBase = new URL('/v1', endpoint).href;
let app;
try {
  const assets = path.join(root, 'assets'); await mkdir(assets);
  const html = await readFile('desktop/renderer/index.html','utf8');
  const csp = html.match(/<meta http-equiv="Content-Security-Policy"[^>]+>/)[0];
  await writeFile(path.join(assets,'index.html'), `<!doctype html><html>${csp}<meta charset="utf-8"><link rel="stylesheet" href="/ui.css"><div id="root"></div><script src="/ui.js"></script></html>`);
  await rendererBuild({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {SubagentModelSettings} from './desktop/renderer/app/components/model-settings';
    import './desktop/renderer/app/styles.scss';
    import { AppModel } from './desktop/renderer/app/models/app';
    const app = new AppModel(window.beings);
    app.snapshot = { settings: { hasToken: true, being:'fixture', endpoint: ${JSON.stringify(endpoint)} } };
    app.applySnapshot = () => {};
    createRoot(document.getElementById('root')).render(<div className="workspace-body" style={{height:'100vh'}}><main className="workspace-stage">本机模型网络验证</main><SubagentModelSettings app={app}/></div>);
  `},bundle:true,platform:'browser',jsx:'automatic',outfile:path.join(assets,'ui.js')});
  await build({entryPoints:['desktop/preload/preload.ts'],bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(root,'preload.cjs')});
  await build({stdin:{resolveDir:process.cwd(),loader:'ts',contents:`
    import {app,BrowserWindow,protocol,ipcMain,net} from 'electron';
    import {readFile,writeFile} from 'node:fs/promises';
    import {registerLocalProtocol} from './desktop/main/app/protocol';
    import {ChatProxy} from './desktop/main/chat/proxy';
    import {parseConnection} from './desktop/main/chat/connection';
    import {readSubagentConfig,saveSubagentPreferences} from './desktop/main/subagent/setup';
    import {SubagentModelNetwork} from './desktop/main/subagent/network';
    const root=${JSON.stringify(root)};
    app.setPath('userData',root);
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}}]);
    app.whenReady().then(async()=>{
      const connection=parseConnection(${JSON.stringify(endpoint+'/?token=fixture-token&relay_secret=fixture-secret')});
      const settings={endpoint:connection.endpoint,being:connection.being,workspace:root,portalName:'fixture',allowExec:false,kitsEnabled:false};
      const modelNetwork = new SubagentModelNetwork(()=> 'beings://desktop/', ()=> '配置验证失败', async (_target, init)=> {
        const gateway = _target.startsWith('https://101.132.86.87/llm/fixture/v1/');
        if (new Headers(init.headers).get('X-Env') !== (gateway ? 'pre' : null)) throw Error('wrong proxy environment');
        if (init.method==='GET') {
          if (_target!=='https://101.132.86.87/llm/fixture/v1/models' || init.headers.authorization!=='Bearer fixture-token' || init.body)
            throw Error('invalid catalog request');
          if (globalThis.catalogState==='failed') return new Response('catalog unavailable',{status:503});
          return Response.json({object:'list',data:globalThis.catalogState==='empty' ? [] : [{id:'glm5.3flash'},{id:'hosted-second'}]});
        }
        const body=JSON.parse(String(init?.body));
        if (gateway && init.headers.authorization!=='Bearer fixture-token') throw new Error('missing gateway authentication');
        if (body.model==='custom-second' && init.headers.authorization!=='Bearer fixture-subagent-key') throw new Error('missing saved endpoint authentication');
        if (body.model==='stream-error') return new Response('data: {"error":{"message":"model queue is full"}}'+String.fromCharCode(10,10),{headers:{'Content-Type':'text/event-stream'}});
        return body.model==='rejected' ? new Response('raw model unauthorized',{status:401,headers:{'Content-Type':'text/plain'}}) : new Response('data: '+JSON.stringify({choices:[{delta:{content:'OK'},finish_reason:'stop'}]})+String.fromCharCode(10,10)+'data: [DONE]'+String.fromCharCode(10,10),{headers:{'Content-Type':'text/event-stream'}});
      },()=>connection);
      modelNetwork.save=async(input,request)=>{
        await saveSubagentPreferences(root,settings,input.subagentSetup,connection,request,{
          defaultThinking:input.subagentDefaultThinking, selfHostedModel:input.subagentSelfHostedModel, profile:input.subagentProfile,
          maxConcurrent:input.subagentConcurrency,
        });
        return {settings};
      };
      ipcMain.handle('beings:subagent-network-prepare',(_event,input)=>modelNetwork.prepare(input,settings));
      ipcMain.handle('beings:subagent-network-result',(_event,key)=>modelNetwork.result(key));
      ipcMain.handle('beings:subagent-config',()=>readSubagentConfig(root,settings));
      ipcMain.handle('beings:subagent-status',async()=>{
        const c=await readSubagentConfig(root,settings);
        return {enabled:true,configured:true,ready:true,inheritModel:c.inherit_model,provider:c.provider,model:c.model,health:'ok'};
      });
      const proxy=new ChatProxy(()=>connection,(url,init)=>net.fetch(String(url),init),
        {scene_id:'fixture',scene_meta:{client:'desktop',scene_label:'fixture'}});
      registerLocalProtocol(${JSON.stringify(assets)}, proxy, { subagent: modelNetwork });
      const window=new BrowserWindow({width:1100,height:850,webPreferences:{preload:${JSON.stringify(path.join(root,'preload.cjs'))},contextIsolation:true,sandbox:true,nodeIntegration:false}});
      await window.loadURL('beings://desktop/');
    });
    app.on('window-all-closed',()=>app.quit());
  `},bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(root,'main.cjs')});
  const launch=()=>launchDesktop({executablePath:electronPath,args:[path.join(root,'main.cjs')],env:{...process.env,PORTAL_DESKTOP_USER_DATA:root,PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN:'1'}});
  app=await launch();
  let page=await app.firstWindow(); page.setDefaultTimeout(12000);
  page.on('pageerror',error=>console.error('PAGE',error.message));
  page.on('console',message=>{if(message.type()==='error')console.error('CONSOLE',message.text());});
  const network=[];
  const cdp=await page.context().newCDPSession(page); await cdp.send('Network.enable');
  cdp.on('Network.responseReceived', ({response})=>{if(response.url.startsWith('beings://'))network.push({url:response.url,status:response.status,mimeType:response.mimeType});});
  await page.reload();
  await page.getByRole('heading',{name:'Being only',exact:true}).waitFor();
  const raw = await page.evaluate(async(endpoint)=>{
    const response=await fetch('beings://chat/api/llm/keys',{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json','X-Portal-Being-Endpoint':endpoint},body:JSON.stringify({route:'openai',api_key:'fixture-key'})});
    return {status:response.status,type:response.headers.get('content-type'),body:await response.text()};
  }, endpoint);
  assert.deepEqual(raw,{status:429,type:'text/plain',body:'fixture raw key rejection'});
  assert.equal(await page.evaluate(()=>typeof window.beings.beingModelConfig),'undefined');
  await page.getByRole('tab',{name:'subagent',exact:true}).click();
  const current = page.getByRole('region',{name:'当前 subagent 模型'});
  const openEditor = (name='更换') => current.getByRole('button',{name,exact:true}).click();
  const list=page.waitForResponse(r=>r.url()==='beings://desktop/llm/fixture/v1/models' && r.request().method()==='GET');
  await openEditor('配置');
  const catalog=await list;
  assert.equal(catalog.status(),200);
  assert.equal(catalog.request().postData(),null);
  assert.doesNotMatch(JSON.stringify(catalog.request().headers()), /fixture-token|fixture-secret/);
  assert.deepEqual(await catalog.json(),{object:'list',data:[{id:'glm5.3flash'},{id:'hosted-second'}]});
  assert.equal(await page.getByLabel('思考强度',{exact:true}).inputValue(),'medium');
  const checkedDefault=page.waitForRequest(r=>r.url()==='beings://desktop/llm/fixture/v1/chat/completions' && r.method()==='POST');
  const verifiedDefault=page.waitForResponse(r=>r.url()==='beings://desktop/llm/fixture/v1/chat/completions' && r.status()===200);
  await page.getByRole('button',{name:'验证并应用 subagent 配置'}).click();
  assert.equal((await verifiedDefault).request().postDataJSON().reasoning_effort,'high');
  assert.equal((await checkedDefault).postDataJSON().reasoning_effort,'high');
  await page.getByText('模型验证成功，已应用并重启 Portal。',{exact:true}).waitFor();
  const configFile=path.join(root,'desktop-portal.toml');
  const defaultConfig=await readFile(configFile,'utf8');
  assert.match(defaultConfig,/glm5.3flash/);
  await page.getByRole('tab',{name:'Being 模型',exact:true}).click();
  await page.getByRole('button',{name:'高',exact:true}).click();
  await page.getByText('Being 模型已更新',{exact:true}).waitFor();
  assert.equal(await readFile(configFile,'utf8'),defaultConfig,'Being changes must not modify the default subagent');
  await page.getByRole('tab',{name:'subagent',exact:true}).click();
  await current.getByRole('heading',{name:'glm5.3flash',exact:true}).waitFor();
  await openEditor();
  await page.getByLabel('默认模型',{exact:true}).selectOption('custom');
  await page.getByLabel('接口地址',{exact:true}).fill('https://custom.example/v1');
  await page.getByLabel('模型名称',{exact:true}).fill('custom-model');
  await page.getByLabel('API 密钥',{exact:true}).fill('fixture-subagent-key');
  await page.getByRole('button',{name:'验证并应用 subagent 配置'}).click();
  await page.getByText('模型验证成功，已应用并重启 Portal。',{exact:true}).waitFor();
  const customConfig=await readFile(configFile,'utf8'); assert.match(customConfig,/custom-model/);
  await page.evaluate(async()=>{await fetch('beings://chat/api/llm/config',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({thinking:'low'})});});
  assert.equal(await readFile(configFile,'utf8'),customConfig,'Being changes must not modify custom subagent');
  await page.reload();
  await page.getByRole('tab',{name:'subagent',exact:true}).click();
  await current.getByRole('heading',{name:'custom-model',exact:true}).waitFor();
  await current.getByText('当前使用',{exact:true}).waitFor();
  assert.match(await current.innerText(),/API 密钥已保存/);
  assert.equal(await page.getByRole('form',{name:'subagent 配置'}).count(),0);
  await openEditor();
  assert.equal(await page.getByLabel('API 密钥',{exact:true}).inputValue(),'');
  await page.getByLabel('模型名称',{exact:true}).fill('stream-error');
  const streamError=page.waitForResponse(response=>response.url()==='beings://desktop/v1/chat/completions' && response.status()===200);
  await page.getByRole('button',{name:'验证并应用 subagent 配置'}).click();
  await page.getByRole('alert').filter({hasText:'model queue is full'}).waitFor();
  assert.equal(await (await streamError).text(),'data: {"error":{"message":"model queue is full"}}\n\n');
  assert.equal(await readFile(configFile,'utf8'),customConfig);
  await page.getByLabel('模型名称',{exact:true}).fill('rejected');
  const failedResponse=page.waitForResponse(response=>response.url()==='beings://desktop/v1/chat/completions'&&response.status()===401);
  await page.getByRole('button',{name:'验证并应用 subagent 配置'}).click();
  await page.getByRole('alert').filter({hasText:'401'}).waitFor();
  assert.equal(await readFile(configFile,'utf8'),customConfig);
  const failedBody=await (await failedResponse).text();
  assert.equal(failedBody,'raw model unauthorized');
  assert(network.some(r=>r.url==='beings://chat/api/llm/config'&&r.status===200));
  assert(network.some(r=>r.url==='beings://chat/api/llm/keys'&&r.status===429));
  assert(network.some(r=>r.url==='beings://desktop/llm/fixture/v1/chat/completions'&&r.status===200));
  assert(network.some(r=>r.url==='beings://desktop/v1/chat/completions'&&r.status===401));
  await mkdir('output/playwright',{recursive:true});
  await page.getByRole('alert').filter({hasText:'401'}).scrollIntoViewIfNeeded();
  await page.screenshot({path:'output/playwright/review-model-network.png'});
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await current.getByRole('heading',{name:'custom-model',exact:true}).waitFor();
  assert.equal(await current.getByRole('button',{name:'更换',exact:true}).evaluate(button=>document.activeElement===button),true);
  const add=page.locator('#subagent-add-model');
  const submit=page.getByRole('button',{name:'验证并保存',exact:true});
  const row=name=>page.getByRole('listitem',{name,exact:true});
  const checkedModel=async(model,route)=>{
    const verified=page.waitForResponse(res=>res.url()==='beings://desktop'+route && res.request().method()==='POST');
    await submit.click();
    const response=await verified;
    assert.equal(response.status(),200);
    const payload=response.request().postDataJSON();
    assert.equal(payload.model,model);
    assert.equal(payload.max_tokens, model==='hosted-second' ? 2048 : 64);
    assert.doesNotMatch(JSON.stringify(payload), /profile|api_key|fixture-token|workspace|fixture-subagent-key|base_url/);
    assert.match(await response.text(),/\[DONE\]/);
    await row(model).waitFor();
  };
  await add.click();
  assert.equal(await page.locator('#subagent-source').count(),0);
  await page.locator('#subagent-saved-endpoint').selectOption({index:1});
  await page.locator('#subagent-custom-model').fill('custom-second');
  assert.equal(await page.locator('#subagent-custom-key').inputValue(),'');
  await checkedModel('custom-second','/v1/chat/completions');
  const saved=await page.evaluate(()=>window.beings.subagentConfig());
  assert.doesNotMatch(JSON.stringify(saved),/fixture-token|fixture-subagent-key/);
  assert.deepEqual(saved.profiles.map(p=>p.model),['glm5.3flash','custom-model','custom-second']);
  assert.equal(saved.model,'custom-model');
  await openEditor();
  const picker=page.getByLabel('默认模型',{exact:true});
  const hosted=picker.locator('optgroup[label="自部署模型"] option');
  const applyGatewayModel=async model=>{
    const verified=page.waitForResponse(r=>r.url()==='beings://desktop/llm/fixture/v1/chat/completions' && r.request().method()==='POST');
    await page.getByRole('button',{name:'验证并应用 subagent 配置'}).click();
    const response=await verified;
    assert.equal(response.status(),200);
    assert.equal(response.request().postDataJSON().model,model || undefined);
    assert.equal(response.request().postDataJSON().max_tokens,2048);
    await current.getByRole('heading',{name:model || '网关默认模型',exact:true}).waitFor();
  };
  await picker.selectOption('hosted:hosted-second');
  assert.deepEqual(await hosted.allTextContents(),['glm5.3flash','hosted-second']);
  await applyGatewayModel('hosted-second');
  await page.reload();
  await page.getByRole('tab',{name:'subagent',exact:true}).click();
  await current.getByRole('heading',{name:'hosted-second',exact:true}).waitFor();
  await row('custom-second').waitFor();
  const verifyGatewayDefault=async state=>{
    await app.evaluate((_,state)=>{globalThis.catalogState=state;},state);
    const listing=page.waitForResponse(r=>r.url()==='beings://desktop/llm/fixture/v1/models' && r.request().method()==='GET');
    await openEditor();
    const catalogResponse=await listing;
    assert.equal(catalogResponse.status(),state==='failed'?503:200);
    await picker.locator('option[value="hosted:"]:enabled').waitFor({state:'attached'});
    assert.equal(await picker.locator('optgroup[label="自部署模型"]').count(),0);
    assert.equal(await page.getByText(/无法读取自部署列表/).count(),0);
    assert.equal(await picker.locator('option[value="custom"]').count(),1);
    if(state==='failed'){
      assert.equal(await picker.inputValue(),'hosted:','A failed lookup clears the previous named gateway selection');
      const raw=await page.evaluate(async endpoint=>{
        const response=await fetch('beings://desktop/llm/fixture/v1/models',{
          credentials:'omit',headers:{'X-Portal-Being-Endpoint':endpoint},
        });
        return response.text();
      },endpoint);
      assert.equal(raw,'catalog unavailable');
    }else await picker.selectOption({label:'网关默认模型'});
    await applyGatewayModel('');
  };
  await verifyGatewayDefault('failed');
  await openEditor();
  await picker.selectOption({label:'custom-second'});
  assert.equal(await page.locator('#subagent-custom-key').inputValue(),'');
  await page.getByRole('button',{name:'验证并应用 subagent 配置'}).click();
  await current.getByRole('heading',{name:'custom-second',exact:true}).waitFor();
  assert.equal((await page.evaluate(()=>window.beings.subagentConfig())).profiles.length,5);
  console.log('PASS: self-hosted list and custom model at a saved endpoint, private credentials, default switch and reload.');
  await verifyGatewayDefault('empty');
  await page.reload();
  await page.getByRole('tab',{name:'subagent',exact:true}).click();
  await current.getByText('当前使用',{exact:true}).waitFor();
  assert.equal((await page.evaluate(()=>window.beings.subagentConfig())).model,'');
  await openEditor();
  await picker.locator('option[value="hosted:"]:enabled').waitFor({state:'attached'});
  assert.equal(await picker.inputValue(),'hosted:');
  assert.equal(await picker.locator('optgroup[label="自部署模型"]').count(),0);
  console.log('PASS: failed or empty hosted catalog hides the group, keeps custom choices and omits the automatic PRE model across reload.');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await app.evaluate(()=>{delete globalThis.catalogState;});
  await openEditor();
  await picker.locator('option[value="hosted:hosted-second"]').waitFor({state:'attached'});
  assert.equal(await picker.inputValue(),'hosted:','Restoring the list keeps the saved gateway default');
  await page.getByLabel('最大并发任务数',{exact:true}).fill('3');
  await applyGatewayModel('');
  const updated=await page.evaluate(()=>window.beings.subagentConfig());
  assert.equal(updated.max_concurrent,3);
  assert.equal(updated.model,'');
  await openEditor();
  await picker.selectOption('hosted:hosted-second');
  await applyGatewayModel('hosted-second');
  console.log('PASS: catalog recovery keeps the gateway default across a concurrency edit until a named model is selected.');

  const selection = model => ({provider:'self-hosted',model,base_url:hostedBase});
  heart = selection(glm);
  staleRoute = {provider:heart.provider,model:glm,name:deepseek};
  await page.reload();
  const checks = [], switches = [];
  const verifyHeart = async (stage, model, previous) => {
    const overview = page.locator('#Heart-llm-current');
    await overview.locator('.model-detail').filter({hasText:'自部署'}).waitFor();
    const count = completions.length;
    const {config, current} = await page.evaluate(async () => {
      const config = await (await fetch('beings://chat/api/llm/config')).json();
      const {current} = await (await fetch('beings://chat/api/llm/routes')).json();
      const turn = await fetch('beings://chat/api/chat/stream', {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'probe'}),
      });
      if (!turn.ok) throw new Error('Chat probe failed: ' + turn.status);
      await turn.text();
      return {config,current};
    });
    const label = await overview.locator('.model-name').innerText();
    assert.equal(label, model);
    assert.equal(await overview.locator('.model-detail').getAttribute('title'), model);
    assert.equal(current.model, previous);
    assert.deepEqual(config, selection(model));
    assert.deepEqual(completions.slice(count), [model]);
    checks.push({stage,label,config,current,completion:completions.at(-1)});
  };
  const switchHeart = async model => {
    await page.locator('#Heart-llm-current button').click();
    const names = page.locator('#Heart-llm-model-list .model-option-name');
    await names.first().waitFor();
    assert.deepEqual((await names.allTextContents()).sort(), [deepseek,glm]);
    const selected = names.filter({hasText:model});
    await selected.click();
    assert.doesNotMatch(await selected.locator('..').innerText(), model === glm ? /deepseek/ : /glm/);
    const confirmation = page.locator('.llm-confirm');
    assert.ok((await confirmation.locator('p').innerText()).includes(model));
    if (!switches.length) await page.locator('#settings-panel').screenshot({path:'output/playwright/heart-catalog.png'});
    const saved = page.waitForResponse(r=>r.url()==='beings://chat/api/llm/config' && r.request().method()==='PATCH');
    await confirmation.getByRole('button',{name:'试连并切换'}).click();
    const response = await saved;
    const patch = response.request().postDataJSON(), result = await response.json();
    assert.deepEqual(patch, selection(model));
    assert.equal(response.status(), 200);
    assert.deepEqual(result.config, selection(rollback ? glm : model));
    switches.push({patch,status:response.status(),result});
  };
  await verifyHeart('initial',glm,glm);
  await switchHeart(deepseek);
  await verifyHeart('switch',deepseek,glm);
  await app.close();
  app=await launch();
  page=await app.firstWindow();
  await verifyHeart('restart',deepseek,glm);
  await page.locator('#settings-panel').screenshot({path:'output/playwright/heart-restart.png'});
  await switchHeart(glm);
  await verifyHeart('reverse',glm,deepseek);
  rollback = true;
  await switchHeart(deepseek);
  await page.getByRole('alert').filter({hasText:'已恢复上次可用配置'}).waitFor();
  await page.locator('#Heart-llm-picker .step2-back').click();
  await verifyHeart('rollback',glm,deepseek);
  await writeFile('output/playwright/heart-model.json', JSON.stringify({kind:'Electron with loopback Heart and completions fixtures',models,switches,checks},null,2));
  console.log('PASS: Heart catalog collisions, exact PATCH, stale routes, process restart, reverse switch, rollback and next loopback completion.');
  await writeFile('output/playwright/review-model-network.json',JSON.stringify({kind:'Actual Electron and production protocol/preload/UI; isolated model responses',network,raw,failedBody,requests},null,2));
  console.log('PASS: native Electron Network paths/status/raw responses, default/custom models, failed verification rollback, Being/subagent independence. Model responses are fixtures; no production credentials used.');
} catch(error) { if(app){const pages=app.windows();for(const page of pages){console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-5000));}} throw error;
} finally {if(app)await app.close();server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}
