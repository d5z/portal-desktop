// Real shell, preload and beings:// protocol. Host IPC and network responses are isolated fixtures.
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import pkg from '../../package.json' with { type: 'json' };
import { desktopDefines } from '../../scripts/home-environment.mjs';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';
import { desktopFixtureBanner, waitForChatReady } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

delete process.env.CI_COMMIT_TAG;
delete process.env.PORTAL_DESKTOP_GITHUB_MIGRATION;
for (const [suffix, town] of [['-rc.1', true], ['', false]]) {
  const channel = town ? 'pre' : 'cn';
  const model = town ? 'hosted-pre' : 'default';
  const models = town ? ['glm5.3flash', model] : [model];
  process.env.PORTAL_DESKTOP_RELEASE_TAG = (suffix ? 'v' : 'cn-v') + pkg.version + suffix;
  const define = { ...desktopDefines(false), 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'being-desktop-env-'));
  const main = path.join(dir, 'main.cjs'), preload = path.join(dir, 'preload.js');
  let application;
  try {
    for (const file of ['desktop-chat.css', 'highlight.css', 'legacy-storage.js'])
      await copyFile(path.join('desktop/generated', file), path.join(dir, file));
    await writeFile(path.join(dir, 'index.html'), `<!doctype html>
      <html lang="zh-CN" data-chat-host="desktop"><meta charset="utf-8">
      <link rel="stylesheet" href="shell.css"><link rel="stylesheet" href="desktop-chat.css">
      <div id="root"></div><script type="module" src="shell.js"></script></html>`);
    await build({
      entryPoints: ['desktop/renderer/main.tsx'], plugins: [browserAssets()], bundle: true,
      format: 'esm', jsx: 'automatic', define, outfile: path.join(dir, 'shell.js'),
      banner: { js: `localStorage.setItem('beings:pinned-navigation', '["bonfire","firesides","mail"]');` },
    });
    const nodeBuild = { platform: 'node', bundle: true, external: ['electron'], define };
    await build({ ...nodeBuild, entryPoints: ['desktop/preload/preload.ts'], outfile: preload });
    await build({ ...nodeBuild, banner: desktopFixtureBanner, outfile: main, stdin: { resolveDir: process.cwd(), contents: `
      import {app, ipcMain, protocol} from 'electron';
      import {createMainWindow} from './desktop/main/app/window';
      import {installApplicationMenu} from './desktop/main/app/tray';
      import {createLocalRequestHandler} from './desktop/main/app/protocol';
      import {homeConnection} from './desktop/main/chat/connection';
      import {HomeService} from './desktop/main/home/service';
      import {registerPortalIpc} from './desktop/main/portal/ipc';
      import {SubagentModelNetwork} from './desktop/main/subagent/network';
      import {readSubagentConfig, saveSubagentPreferences} from './desktop/main/subagent/setup';
      import {HEART_ORIGIN} from './desktop/shared/environment';
      app.setPath('userData', process.env.PORTAL_DESKTOP_USER_DATA);
      protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{
        standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true
      }}]);
      const calls = globalThis.calls = [];
      const credential = 'relay-fixture-${channel}';
      const connection = homeConnection({
        endpoint: HEART_ORIGIN + '${town ? '/fixture/' : '/opaque/Route/'}',
        heart_being_id:'fixture', auth_mode:'relay_header', credential,
      }, 'owner');
      const {endpoint, being} = connection;
      const account = {
        '/v1/me':{user:{id:'owner'}, being:{id:'profile',being_id:being,display_name:'Fixture'}},
        '/v1/me/eligibility':{state:'active',can_redeem:false},
        '/v1/me/onboarding':{status:'linked',being_id:being},
        '/v1/me/first-use':{being_id:being,version:'1',requires_read:false},
        '/v1/me/heart':{configured:true,origin:HEART_ORIGIN,heart_being_id:being,endpoint},
      };
      const service = new HomeService({
        authenticated:true, accountId:'owner', sessionVersion:1, cancelRequests(){},
        request:async path => account[path],
      }, {close(){}}, () => connection, () => {});
      service.setAutomaticConnection(1, 'ready', true);
      const home = service.refresh();
      const scene = {scene_id:'main', scene_meta:{scene_label:'主对话'}};
      const replies = {
        snapshot:{deliveryScope:'fixture-owner', skydiveAvailable:${town},
          settings:{hasToken:true, being, endpoint, workspace:__dirname, portalName:'fixture', allowExec:false, kitsEnabled:false},
          portal:{phase:'stopped',logs:[]}, kits:[], chatScene:scene, chatSessions:[scene]},
        'home-state':home, 'home-refresh':home, 'home-bounds':null, 'home-connector-network-key':'fixture',
        'desktop-theme':{mode:'light',scheme:'light',themes:{}}, 'update-state':{phase:'idle'},
        'plugins-list':{plugins:[],problems:[]}, 'plugins-context':null,
        'dsh-state':{plugins:[],clients:[],routes:[],injections:[]},
        'browser-state':{open:false,tabs:[]}, 'browser-bounds':null,
        'scene-tasks':{endpoint,tasks:[]}, 'scene-notification':null,
        'confirmation-pending':null, 'tool-approval-pending':null, 'notification-target':null,
        'client-startup':{supported:false}, notifications:{supported:true,preferences:{enabled:true}},
        'download-directory':'', 'subagent-status':{ready:true,health:'ok'},
        'town-live':{phase:'unpaired',revision:1,generation:1,versions:{}}, 'town-auth':{configured:false},
      };
      for (const [key,value] of Object.entries(replies))
        ipcMain.handle('beings:'+key, () => { calls.push(key); return value; });
      globalThis.portalSnapshot = replies.snapshot;
      // Both channels share the Heart ID. The gateway echoes its fixture key to exercise redaction.
      const network = new SubagentModelNetwork(() => 'beings://desktop/', () => 'probe failed', async (url, init) => {
        const headers = new Headers(init.headers);
        if (headers.get('X-Env') !== '${channel}' || headers.get('Authorization') !== 'Bearer ' + credential)
          throw new Error('Wrong gateway authorization');
        const base = 'https://101.132.86.87/llm/fixture/v1/';
        if (init.method === 'GET' && url === base + 'models')
          return Response.json({object:'list',data:${JSON.stringify(models.map(id => ({id})))},echo:credential});
        if (init.method !== 'POST' || url !== base + 'chat/completions' || JSON.parse(init.body).model !== '${model}')
          throw new Error('Wrong gateway route or model');
        const result = {choices:[{delta:{content:'OK'},finish_reason:'stop'}],echo:credential};
        return new Response('data: ' + JSON.stringify(result) + '\\n\\ndata: [DONE]\\n\\n',
          {headers:{'Content-Type':'text/event-stream'}});
      }, () => connection);
      const {settings} = replies.snapshot;
      const config = () => readSubagentConfig(__dirname,settings,connection);
      ipcMain.handle('beings:subagent-config',config);
      registerPortalIpc({
        handle:(key,fn) => ipcMain.handle(key,(_event,...args) => fn(...args)),
        network, snapshot:() => replies.snapshot, exclusive:fn => fn(), beforeSave(){}, afterSave(){},
        controller:{
          subagentConfig:config,
          save:(input,request) => saveSubagentPreferences(__dirname,settings,input.subagentSetup,connection,request,{
            selfHostedModel:input.subagentSelfHostedModel,defaultThinking:input.subagentDefaultThinking,
          }),
          start:() => replies.snapshot.portal = {
            phase:'connected', messageKey:'connected', managed:true, beingEndpoint:endpoint, logs:[],
          },
        },
      });
      app.whenReady().then(async () => {
        const handle = createLocalRequestHandler(__dirname, {handle(request) {
          const path = new URL(request.url).pathname;
          if (path === '/api/stream/active') return new Response(null,{status:204});
          if (path === '/api/chat/stream') return new Response('event: message_stop\\ndata: {}\\n\\n',
            {headers:{'content-type':'text/event-stream'}});
          if (path === '/api/history') return Response.json({messages:[
            {seq:1,role:'user',scene_id:'main',content:'历史记录已加载'}
          ]});
          return Response.json({being_name:'Fixture', routes:[], models:[], sbs_enabled:true});
        }}, {
          subagent:network,
          connectors:{handle(request) {
            if (new URL(request.url).pathname !== '/api/v1/me/app-catalog') return new Response(null,{status:404});
            return Response.json({items:[{icon_url:'/icons/fixture.png'}]});
          }},
          work:{
            nativeHost:()=>false, matches:path=>path==='/api/subagent/tasks',
            handle:()=>Response.json({endpoint,tasks:[],projects:[],items:[],results:[],goals:[]}),
          },
        });
        protocol.handle('beings', request => {
          const url = new URL(request.url);
          if (url.hostname === 'chat') calls.push(url.pathname);
          return handle(request);
        });
        installApplicationMenu(() => {}, () => {});
        const {window:win} = createMainWindow({
          shellURL:() => 'beings://desktop/', isQuitting:() => true, isSessionEnding:() => false,
          markSessionEnding() {}, onBrowser() {}, onClosed() {}, onHideError(error) { throw error; },
          openExternal() { calls.push('external'); },
        });
        // An occluded CI window still needs animation frames for layout and input.
        win.webContents.setBackgroundThrottling(false);
        win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_,done) => {
          calls.push('external'); done({cancel:true});
        });
      });
    ` } });
    application = await launchDesktop({ executablePath: electronPath, args: [main], env: {
      ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(dir, 'profile'), PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
    } });
    const page = await application.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      // The first window can still be on about:blank while the cold renderer loads.
      await page.waitForURL('beings://desktop/', { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.locator('#chat-frame').waitFor({ state: 'attached', timeout: 30000 });
      await waitForChatReady(page);
      await page.locator('#chat-frame').getByText('历史记录已加载', { exact: true }).first().waitFor();
    } catch (error) {
      const renderer = await page.locator('html').evaluate(() => ({
        document: document.readyState,
        visibility: document.visibilityState,
        preload: !!window.beings,
        chat: !!document.querySelector('#chat-frame'),
        input: !!document.querySelector('#chat-frame #input'),
        ready: performance.getEntriesByName('loom:ready').length,
      }), undefined, { timeout: 2000 }).catch(() => null);
      const calls = await application.evaluate(() => globalThis.calls.slice(-12)).catch(() => []);
      console.error('Desktop startup failed', process.env.PORTAL_DESKTOP_RELEASE_TAG, { renderer, calls, errors });
      throw error;
    }
    await page.locator('#options-trigger').click();
    await page.locator('#open-feedback').waitFor();
    await page.keyboard.press('Escape');
    const dive = page.locator('#chat-frame').getByRole('button', { name: '打开 beingdive', exact: true });
    assert.equal(await dive.count(), Number(town && ['darwin', 'win32'].includes(process.platform)));
    const catalog = await page.evaluate(() => window.beings.home.connectors.catalog());
    const home = town ? 'https://home.beings.town' : 'https://api.meetbeing.cn';
    assert.equal(catalog.items[0].icon_url, home + '/icons/fixture.png');
    await page.locator('#rail-work-trigger').click();
    await page.locator('#place-panel [data-things-surface]').waitFor();
    await page.locator('#rail-chat-trigger').click();
    await page.locator('#chat-frame #input').waitFor();
    assert.equal(await page.evaluate(() => typeof window.beings.town === 'function'), town);
    for (const id of ['bonfire','firesides','mail'])
      assert.equal(await page.locator(`[data-navigation-key="${id}"]`).count(), Number(town), id);
    assert.equal(await page.locator('#rail-more-trigger').count(), Number(town));
    if (!town) {
      const bytes = Buffer.from('CN attachment fixture');
      await page.locator('#chat-frame #file-input').setInputFiles({
        name:'fixture.txt', mimeType:'text/plain', buffer:bytes,
      });
      await page.locator('#chat-frame #input').fill('测试附件');
      const sent = page.waitForRequest(request =>
        request.method() === 'POST' && request.url() === 'beings://chat/api/chat/stream');
      await page.locator('#chat-frame #send-btn').click();
      const body = (await sent).postDataJSON();
      assert.deepEqual(body.attachments, [{ media_type:'text/plain', data:bytes.toString('base64') }]);
    }
    await page.keyboard.press('ControlOrMeta+,');
    const settings = page.locator('#client-settings-dialog');
    await settings.locator('#settings-tab-apps').waitFor();
    await settings.locator('#settings-tab-permissions').waitFor();
    assert.equal(await settings.locator('#settings-tab-town').count(), Number(town));
    await settings.locator('#settings-tab-models').click();
    if (town) await settings.getByRole('tab', {name:'subagent', exact:true}).click();
    assert.equal(await settings.getByRole('tab', {name:'Being 模型', exact:true}).count(), Number(town));
    const binding = await page.evaluate(() => window.beings.home.state());
    assert.equal(binding.homeBound, true);
    assert.equal(binding.subagentModelsUnavailable, false);
    const stale = await page.evaluate(async endpoint => (await fetch('beings://desktop/llm/fixture/v1/models', {
      headers:{'X-Portal-Being-Endpoint':endpoint},
    })).status, town ? 'https://api.beings.global/opaque/Route/' : 'https://echo.beings.town/fixture');
    assert.equal(stale, 409);
    const checkGateway = async (route, button) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === 'beings://desktop/llm/fixture/v1/' + route),
        button.click(),
      ]);
      assert.equal(response.status(), 200);
      const request = response.request();
      if (route === 'chat/completions') assert.equal(request.postDataJSON().model, model);
      assert.doesNotMatch(JSON.stringify([request.headers(), request.postData(), await response.text()]), /relay-fixture-/);
    };
    await checkGateway('models', settings.locator('#subagent-change-model'));
    const picker = settings.locator('#subagent-source');
    await picker.locator(`option[value="hosted:${model}"]`).waitFor({state:'attached'});
    assert.equal(await picker.inputValue(), 'hosted:' + models[0]);
    if (town) await picker.selectOption('hosted:' + model);
    await checkGateway('chat/completions', settings.getByRole('button',{name:'验证并应用 subagent 配置'}));
    await settings.getByRole('region', {name:'当前 subagent 模型'}).getByRole('heading', {name:model, exact:true}).waitFor();
    const config = await page.evaluate(() => window.beings.subagentConfig());
    assert.equal(config.api_key_configured, true);
    assert.doesNotMatch(JSON.stringify([binding,config]), /relay-fixture-/);
    assert.doesNotMatch(await readFile(path.join(dir,'desktop-portal.toml'),'utf8'), /relay-fixture-/);
    await application.evaluate(({BrowserWindow}, home) => {
      BrowserWindow.getAllWindows()[0].webContents.send('beings:home-state', {
        ...home, revision:home.revision + 1, subagentModelsUnavailable:true,
      });
    }, binding);
    await settings.getByText('当前 Being 的鉴权方式暂不支持配置 subagent 模型。').waitFor();
    assert.equal(await settings.getByRole('heading', {name:model, exact:true}).count(), 0);
    await settings.locator('#settings-tab-portal').click();
    assert.equal(await settings.locator('#portal-message').textContent(), '本机 Portal 尚未启动');
    assert.equal(await settings.locator('#restart-portal').isEnabled(), false);
    await settings.locator('#start-portal').click();
    await settings.locator('#portal-phase[data-tone="healthy"]').waitFor();
    await settings.locator('#restart-portal:enabled').waitFor();
    assert.equal(await settings.locator('#start-portal').isEnabled(), false);
    await application.evaluate(({BrowserWindow}) => {
      globalThis.portalSnapshot.portal = {
        phase:'error', managed:true, pid:321, message:'Relay 拒绝了 Portal 握手。', logs:[],
      };
      BrowserWindow.getAllWindows()[0].webContents.send('beings:portal-state', globalThis.portalSnapshot.portal);
    });
    await settings.locator('#portal-phase[data-tone="error"]').waitFor();
    assert.equal(await settings.locator('#start-portal').isEnabled(), false);
    assert.equal(await settings.locator('#stop-portal').isEnabled(), true);
    assert.equal(await settings.locator('#restart-portal').isEnabled(), true);
    await settings.locator('#settings-tab-shortcuts').click();
    await settings.getByText('发送工作消息', {exact:true}).waitFor();
    assert.equal(await settings.getByText('发送 Town 消息', {exact:true}).count(), Number(town));
    const devTools = suffix !== '';
    assert.equal(await settings.getByText('开发者工具', {exact:true}).count(), Number(devTools));
    await settings.locator('#settings-tab-general').click();
    const description = town ? '桌面通知、私信、围炉与对话提醒' : '对话完成与任务失败通知';
    await settings.getByRole('button', {name:'通知设置 ' + description, exact:true}).click();
    await settings.locator('#notification-scenes').waitFor();
    for (const id of ['bonfire','firesides','mail'])
      assert.equal(await settings.locator('#notification-' + id).count(), Number(town), id);
    const calls = await application.evaluate(() => globalThis.calls);
    assert.ok(calls.includes('home-state'));
    assert.equal(calls.includes('town-live'), town);
    assert.ok(calls.includes('/api/history'));
    if (town) assert.ok(calls.includes('/api/llm/config'));
    else {
      assert.ok(!calls.includes('/health'));
      assert.ok(calls.includes('/api/stream/active'));
      const legacy = /^\/api\/(llm|attachment-messages|attachments|media-jobs|being-service)(\/|$)/;
      assert.deepEqual(calls.filter(path => legacy.test(path)), []);
    }
    assert.ok(!calls.includes('external'));
    assert.deepEqual(errors, []);
    const hasMenuItem = await application.evaluate(({Menu}) =>
      Menu.getApplicationMenu()?.items.some(item =>
        item.submenu?.items.some(entry => entry.role?.toLowerCase() === 'toggledevtools')) ?? false);
    assert.equal(hasMenuItem, devTools && process.platform !== 'win32');
    const opened = await application.evaluate(async ({BrowserWindow}, enabled) => {
      const win = BrowserWindow.getAllWindows()[0];
      const contents = win.webContents;
      win.focus();
      contents.focus();
      const result = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('F12 did not reach the desktop window')), 5000);
        contents.once('devtools-opened', () => {
          clearTimeout(timer);
          resolve(true);
        });
        contents.on('before-input-event', (_event, input) => {
          if (enabled || input.key !== 'F12' || input.type !== 'keyDown') return;
          // Also try the native API to check that the window itself denies DevTools.
          contents.openDevTools({mode:'detach'});
          clearTimeout(timer);
          resolve(!!contents.devToolsWebContents);
        });
      });
      contents.sendInputEvent({type:'keyDown',keyCode:'F12'});
      contents.sendInputEvent({type:'keyUp',keyCode:'F12'});
      const opened = await result;
      if (opened) contents.closeDevTools();
      return opened;
    }, devTools);
    assert.equal(opened, devTools);
    console.log(process.env.PORTAL_DESKTOP_RELEASE_TAG, 'desktop smoke passed');
  } finally {
    await application?.close();
    await rm(dir, { recursive: true, force: true });
  }
}
