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
const standard = { provider: 'openai', model: 'being-only', base_url: 'https://official.test/v1' };
const writing = { provider: 'anthropic', model: '写作', base_url: 'https://write.test/api' };
const translation = { provider: 'openai', model: '翻译', base_url: 'https://translate.test/v1' };
let heart = { ...standard, thinking: 'medium', history: [] };
const savedKeys = new Set();
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let body = ''; for await (const chunk of req) body += chunk;
  const { api_key, ...patch } = body ? JSON.parse(body) : {};
  requests.push({path:url.pathname, method:req.method, body:body && JSON.stringify(patch), sentKey:api_key !== undefined});
  assert.equal(url.searchParams.get('token'), 'fixture-token');
  assert.equal(req.headers['x-relay-secret'], 'fixture-secret');
  if (url.pathname.endsWith('/keys')) { res.writeHead(429, {'Content-Type':'text/plain'}); res.end('fixture raw key rejection'); return; }
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname.endsWith('/config')) {
    if (req.method === 'GET') return res.end(JSON.stringify(heart));
    if (patch.base_url && patch.base_url !== standard.base_url) {
      if (api_key) savedKeys.add(patch.base_url);
      if (!savedKeys.has(patch.base_url)) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ needs_key: true, error: 'missing saved key' }));
      }
      heart.history = [patch, ...heart.history.filter(item =>
        item.provider !== patch.provider || item.model !== patch.model || item.base_url !== patch.base_url
      )];
    }
    heart = { ...heart, ...patch };
    return res.end(JSON.stringify({ ok: true, config: heart }));
  }
  res.end(JSON.stringify(url.pathname.endsWith('/routes') ? {
    routes:[{id:'openai',name:'OpenAI',base_url:standard.base_url,has_key:true},{id:'self-hosted',name:'Hosted'}],
    current:{provider:heart.provider,model:heart.model},
  } : {models:[{id:'being-only',name:'Being only'}]}));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}/fixture`;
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
      const proxy=new ChatProxy(()=>connection,(url,init)=>net.fetch(String(url),init));
      registerLocalProtocol(${JSON.stringify(assets)}, proxy, { subagent: modelNetwork });
      const window=new BrowserWindow({width:1100,height:850,webPreferences:{preload:${JSON.stringify(path.join(root,'preload.cjs'))},contextIsolation:true,sandbox:true,nodeIntegration:false}});
      await window.loadURL('beings://desktop/');
    });
    app.on('window-all-closed',()=>app.quit());
  `},bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(root,'main.cjs')});
  app=await launchDesktop({executablePath:electronPath,args:[path.join(root,'main.cjs')],env:{...process.env,PORTAL_DESKTOP_USER_DATA:root,PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN:'1'}});
  const page=await app.firstWindow(); page.setDefaultTimeout(12000);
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
  await checkCustomHistory(page);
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
  await page.screenshot({path:'output/playwright/review-model-history.png'});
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
  await writeFile('output/playwright/review-model-history.json',JSON.stringify({kind:'Actual Electron and production protocol/preload/UI; isolated model responses',network,raw,failedBody,requests},null,2));
  console.log('PASS: native Electron Network paths/status/raw responses, default/custom models, failed verification rollback, Being/subagent independence. Model responses are fixtures; no production credentials used.');
} catch(error) { if(app){const pages=app.windows();for(const page of pages){console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-5000));}} throw error;
} finally {if(app)await app.close();server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}

async function checkCustomHistory(page) {
  const panel = page.locator('#settings-panel');
  const change = panel.locator('#Heart-llm-current button');
  const route = name => panel.locator('.llm-route-list').getByRole('button', { name, exact: true });
  const form = panel.locator('.llm-custom-form');
  const rows = form.locator('.llm-model-row');
  const address = form.locator('input[type=url]');
  const model = form.locator('input[type=text]');
  const protocol = form.locator('select');
  const key = form.locator('input[type=password]');
  const submit = form.locator('.btn-apply');
  const edits = () => requests.filter(request => request.method === 'PATCH');
  const reopen = async () => {
    const loaded = page.waitForResponse(r => r.url() === 'beings://chat/api/llm/config' && r.request().method() === 'GET');
    await page.reload();
    const response = await loaded;
    assert.equal(response.status(), 200);
    assert.match(response.headers()['content-type'], /application\/json/);
    return response.json();
  };
  const restore = async () => {
    await change.click();
    await route('OpenAI').click();
    await panel.locator('.llm-model-row').filter({ hasText: 'Being only' }).click();
    await panel.locator('.llm-confirm .btn-apply').click();
    await panel.getByRole('heading', { name: 'Being only' }).waitFor();
    assert.deepEqual(JSON.parse(edits().at(-1).body), standard);
  };
  for (const item of [writing, translation]) {
    await change.click();
    await route('自定义').click();
    if (item === writing) {
      assert.equal(await rows.count(), 0);
      assert.equal(await address.inputValue(), '');
      assert.equal(await model.inputValue(), '');
    }
    await address.fill(item.base_url);
    await model.fill(item.model);
    await protocol.selectOption(item.provider);
    await key.fill('fixture-only');
    await submit.click();
    await panel.getByRole('heading', { name: item.model, exact: true }).waitFor();
    assert.deepEqual(JSON.parse(edits().at(-1).body), item);
    assert.equal(edits().at(-1).sentKey, true);
  }
  await restore();
  const { history } = await reopen();
  assert.deepEqual(history, [translation, writing]);
  await change.click();
  await route('自定义').click();
  await route('OpenAI').click();
  await route('自定义').click();
  await mkdir('output/playwright', { recursive: true });
  const snapshot = async name => panel.screenshot({ path: 'output/playwright/' + name + '.png' });
  await snapshot('custom-history');
  console.log('Heart GET history:', JSON.stringify(history), 'custom choices:', await rows.count());
  assert.equal(await rows.count(), history.length);
  const before = edits().length;
  await rows.first().click();
  await form.getByRole('button', { name: '新增配置' }).click();
  assert.equal(await address.inputValue(), '');
  assert.equal(await model.inputValue(), '');
  for (const item of [writing, translation]) {
    await key.fill('unsaved');
    await rows.filter({ hasText: item.base_url }).filter({ hasText: item.model }).press('Enter');
    assert.equal(await address.inputValue(), item.base_url);
    assert.equal(await model.inputValue(), item.model);
    assert.equal(await protocol.inputValue(), item.provider);
    assert.equal(await key.inputValue(), '');
  }
  assert.equal(edits().length, before);
  await submit.click();
  await change.waitFor();
  assert.deepEqual(JSON.parse(edits().at(-1).body), translation);
  assert.equal(edits().at(-1).sentKey, false);
  assert.equal((await reopen()).base_url, translation.base_url);
  await panel.getByRole('heading', { name: translation.model, exact: true }).waitFor();
  await panel.locator('.model-detail').filter({ hasText: translation.base_url }).waitFor();
  await snapshot('custom-current');
  await change.click();
  await form.waitFor();
  assert.equal(await rows.filter({ hasText: translation.base_url }).getAttribute('aria-pressed'), 'true');
  assert.equal(await address.inputValue(), translation.base_url);
  assert.equal(await key.inputValue(), '');
  await snapshot('custom-reopened');
  savedKeys.delete(writing.base_url);
  await rows.filter({ hasText: writing.model }).click();
  const rejected = page.waitForResponse(r => r.url() === 'beings://chat/api/llm/config' && r.status() === 401);
  await submit.click();
  assert.deepEqual(await (await rejected).json(), { needs_key: true, error: 'missing saved key' });
  await panel.getByRole('alert').waitFor();
  assert.equal(heart.base_url, translation.base_url);
  assert.equal(await rows.count(), 2);
  assert.equal(await key.inputValue(), '');
  await panel.getByRole('alert').scrollIntoViewIfNeeded();
  await snapshot('custom-rejected');
  // Heart owns history deletion. A fresh read must remove stale options.
  heart.history = [translation];
  await reopen();
  await change.click();
  await rows.first().waitFor();
  assert.deepEqual(await rows.locator('.model-option-name').allTextContents(), [translation.model]);
  await snapshot('custom-deleted');
  await page.keyboard.press('Escape');
  await restore();
  heart.history = [];
  assert.deepEqual(await reopen(), { ...standard, thinking: 'medium', history: [] });
  await panel.getByRole('heading', { name: 'Being only' }).waitFor();
  await snapshot('custom-default');
  await change.click();
  await route('自定义').click();
  assert.equal(await rows.count(), 0);
  assert.equal(await address.inputValue(), '');
  assert.equal(await model.inputValue(), '');
  await snapshot('custom-empty');
  await page.keyboard.press('Escape');
  console.log('PASS: Heart custom history, explicit key-free reselection, reopen, expired key, removed history and default route.');
}
