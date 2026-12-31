// Real desktop shell, isolated browser storage and synthetic services.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const server = spawn(process.execPath, ['tests/app/workspace-layout.mjs'], {
  env: { ...process.env, PORTAL_LAYOUT_PREVIEW: '1', PORTAL_LAYOUT_PORT: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Preview startup timed out')), 20000);
    let output = '';
    server.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/Layout preview: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Preview exited: ${code}`));
    });
  });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(origin);

  await page.evaluate(() => {
    window.libraryCalls = []; window.historyCalls = 0;
    window.fixtureCurrentModel = 'glm5.3flash';
    const fetchUpstream = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(String(input), location.href);
      if (url.pathname === '/api/llm/config') {
        if (init?.method === 'PATCH') {
          const { model } = JSON.parse(init.body);
          window.fixtureCurrentModel = model;
          window.fixtureModelReadGate = new Promise(resolve => { window.resumeModelReads = resolve; });
          const config = { provider: 'self-hosted', model };
          return Promise.resolve(Response.json({ ok: true, config }));
        }
        const active = { provider: 'self-hosted', model: window.fixtureCurrentModel };
        return Promise.resolve(Response.json({ ...active, history: [active] }));
      }
      if (url.pathname === '/api/llm/routes') {
        return Promise.resolve(window.fixtureModelReadGate).then(() => Response.json({
          routes: [{ id: 'self-hosted', name: '自部署', keyless_in_loom: true }],
          current: { provider: 'self-hosted', model: 'glm5.3flash', name: 'GLM 5.3 Flash' },
        }));
      }
      if (url.pathname === '/api/llm/models' && url.searchParams.get('route') === 'self-hosted') {
        return Promise.resolve(Response.json({ models: [
          { id: 'glm5.3flash', name: 'deepseek-v41-flash-1017' },
          { id: 'deepseek-v41-flash-1017', name: 'deepseek-v41-flash-1017' },
        ] }));
      }
      return fetchUpstream(input, init);
    };
    const listeners = new Set();
    let home = {authenticated:true,authenticating:false,username:'fixture',binding:'matched',viewer:'closed'};
    window.setLibraryHome = patch => { home={...home,...patch}; for(const receive of listeners) receive(home); };
    window.fixtureApp.api.recentChatHistory = async () => {window.historyCalls++; return [];};
    window.fixtureApp.api.home = {
      state:async()=>home,subscribe:receive=>{listeners.add(receive);return()=>listeners.delete(receive);},bounds:async()=>{},
      files:{
        list:async path=>{
          window.libraryCalls.push(path);
          if(!home.authenticated) throw new Error('请先连接');
          if(window.libraryCalls.length===1) await new Promise(resolve=>window.finishFirstListing=resolve);
          return {entries: path ? Array.from({length:40},(_,i)=>({name:`报告 ${i}.txt`,path:`项目/报告 ${i}.txt`,type:'file',size:24})) : [{name:'项目',path:'项目',type:'directory',size:0}]};
        },
        preview:async path=>({path,name:path.split('/').pop(),bytes:new TextEncoder().encode('preview')}),download:async()=>true,
      },
    };
    window.fixtureApp.changed();
  });
  const toggle=page.getByRole('button',{name:'打开右侧栏',exact:true});
  const library=page.getByRole('tab',{name:'资料库',exact:true});
  const details=page.getByRole('tab',{name:'详情',exact:true});
  const files=page.getByRole('list',{name:'工作区文件'});
  assert.deepEqual(await page.evaluate(()=>window.libraryCalls),[], 'Closed library does not fetch');
  await toggle.click();
  assert.equal(await details.getAttribute('aria-selected'),'true', 'Sidebar opens details by default');
  const modelPreview = page.locator('.being-model-entry small');
  await modelPreview.filter({ hasText: /^glm5\.3flash$/ }).waitFor();
  await page.locator('.being-model-entry').click();
  const settings = page.locator('#client-settings-dialog');
  await settings.getByRole('button', { name: '更换', exact: true }).click();
  const rows = settings.locator('.llm-model-row');
  assert.equal(await rows.first().innerText(), 'glm5.3flash', 'Recent models use their saved ID');
  await settings.getByRole('searchbox', { name: '搜索模型' }).fill('deepseek');
  await settings.getByRole('button', { name: /deepseek-v41-flash-1017/ }).click();
  await settings.getByRole('button', { name: '试连并切换', exact: true }).click();
  // The Home row must update while settings is still open and the follow-up GET is pending.
  await modelPreview.filter({ hasText: /^deepseek-v41-flash-1017$/ }).waitFor({ state: 'attached' });
  assert.equal(await modelPreview.getAttribute('title'), 'deepseek-v41-flash-1017');
  assert.equal(await page.evaluate(() => window.fixtureCurrentModel), 'deepseek-v41-flash-1017');
  await page.evaluate(() => window.resumeModelReads());
  await page.waitForFunction(() => document.activeElement?.textContent === '更换');
  const current = settings.locator('#Heart-llm-current');
  assert.equal(await current.locator('.model-detail').getAttribute('title'), 'deepseek-v41-flash-1017');
  await settings.getByRole('button', { name: '关闭客户端设置' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.being-model-entry').click();
  await current.locator('.model-detail').filter({hasText:'自部署'}).waitFor();
  assert.equal(await current.locator('.model-name').innerText(), 'deepseek-v41-flash-1017');
  assert.equal(await modelPreview.getAttribute('title'), 'deepseek-v41-flash-1017');
  await settings.getByRole('button', { name: '关闭客户端设置' }).click();
  assert.ok(await details.isVisible());
  assert.equal(await toggle.count(), 0, 'The opener stays hidden after leaving settings');
  assert.deepEqual(await page.evaluate(()=>window.libraryCalls),[], 'Opening details does not load the library');
  await library.click();
  await page.getByRole('tab',{name:'工作区',exact:true}).click();
  await page.getByText('正在读取工作区…',{exact:true}).waitFor();
  await details.click(); await library.click();
  assert.deepEqual(await page.evaluate(()=>window.libraryCalls),[''], 'Switches reuse the in-flight listing');
  await page.evaluate(()=>window.finishFirstListing());
  await files.getByText('40 项',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.libraryCalls),['','项目'], 'Only visible folders request counts');
  await files.getByRole('button',{name:'项目',exact:true}).click();
  await files.locator('li').nth(39).waitFor();
  await page.getByRole('searchbox',{name:'搜索当前文件夹'}).fill('报告');
  await page.locator('.being-info-content').evaluate(e=>e.scrollTop=200);
  await page.waitForFunction(()=>document.querySelector('.being-info-content').scrollTop===200);
  await details.click(); await library.click();
  assert.equal(await page.getByRole('searchbox').inputValue(),'报告');
  assert.equal(await page.locator('.being-info-content').evaluate(e=>e.scrollTop),200);
  assert.deepEqual(await page.evaluate(()=>window.libraryCalls),['','项目','项目']);
  await page.getByRole('button',{name:'关闭 Being 信息',exact:true}).click();
  await toggle.click();
  assert.equal(await details.getAttribute('aria-selected'),'true', 'Reopening returns to details');
  await library.click();
  assert.equal(await page.getByRole('searchbox').inputValue(),'报告');
  assert.equal(await files.locator('li').count(),40);
  assert.equal(await page.locator('.being-info-content').evaluate(e=>e.scrollTop),200);
  assert.deepEqual(await page.evaluate(()=>window.libraryCalls),['','项目','项目']);
  await page.getByRole('button',{name:'刷新资料库',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.libraryCalls),['','项目','项目','项目']);
  // Portaled previews cannot remain over another tab or a closed info panel.
  await files.getByRole('button',{name:'报告 0.txt 24 B',exact:true}).click();
  const preview = page.getByRole('complementary',{name:'文件预览：报告 0.txt'});
  await preview.waitFor();
  await page.evaluate(()=>window.fixtureApp.toggleBeingInfo());
  await preview.waitFor({state:'hidden'});
  await toggle.click();
  assert.equal(await preview.count(),0);
  await details.click();
  await page.evaluate(()=>window.setLibraryHome({authenticated:false,username:undefined,binding:undefined}));
  await library.click();
  await page.getByText('请先连接',{exact:true}).waitFor();
  assert.equal(await files.locator('li').count(),0,'Auth changes clear retained private entries');
  await page.evaluate(()=>window.setLibraryHome({authenticated:true,username:'next',binding:'matched'}));
  await files.getByRole('button',{name:'项目',exact:true}).waitFor();
  assert.equal(await page.getByRole('searchbox').inputValue(),'');
  await details.click();
  await page.evaluate(()=>{window.fixtureApp.snapshot.settings.being='another-being';window.fixtureApp.changed();});
  const before = await page.evaluate(()=>window.libraryCalls.length);
  await library.click();
  await page.getByRole('tab',{name:'工作区',exact:true}).click();
  await files.getByRole('button',{name:'项目',exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(n=>window.libraryCalls.slice(n).filter(path=>!path),before),[''],'Different Being gets a new library');
  assert.equal(await page.getByRole('tab',{name:'动态',exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>window.historyCalls),0,'Removed activity tab must not fetch history');
  assert.deepEqual(errors,[]);
  console.log('Being tabs: lazy load, in-flight deduplication, retained path/search/scroll, close/reopen, explicit refresh, preview dismissal and identity invalidation passed.');
} finally {
  await browser?.close();
  server.kill();
}
