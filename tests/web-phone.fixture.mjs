import { build } from 'esbuild';
import { chromium } from 'playwright';
import * as sass from 'sass';
import assert from 'node:assert/strict';

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
 import './web/language';
 import {useState} from 'react';
 import {createRoot} from 'react-dom/client';
 import logo from './resources/branding/logo.png';
 import {MobileNavigation} from './web/screens';
 import {WebSettings} from './web/settings';
 import {useSwipe} from './web/swipe';
 import {portalConnection} from './web/portal';
 import {useWebAppearance} from './web/appearance';
 import {InstallController} from './web/install';
 const installation=new InstallController(window);
 const connection=portalConnection({base:location.href,home:'https://home.test/',api:'https://home.test/',clientId:'web-test'},'owner',{stage:'ready',being:'b',name:'Xu'},'b',()=>{});
 const group={active:'0',scenes:['主对话','读书笔记整理','周末去哪里散步','整理本周的工作计划'].map((scene_label,i)=>({scene_id:String(i),scene_meta:{scene_label}}))};
 const noop=()=>{};
 function Fixture(){
 const appearance=useWebAppearance(noop);
 const [account,setAccount]=useState(connection);
 window.useDirect=()=>setAccount({endpoint:location.origin,api:location.origin,token:'fixture',name:'Xu'});
 const [open,setOpen]=useState(false),[selected,select]=useState('apps'),[settings,setSettings]=useState(false);
 useSwipe('.web-main',!open&&!settings,()=>setOpen(true));
 return <div className="web-app" data-view="chat">
 {open&& <MobileNavigation logo={logo} signOut={()=>window.didSignOut=true} about={noop} refresh={noop} active="chat" navigate={v=>setSettings(v==='settings')} close={()=>setOpen(false)} search={noop} select={noop} group={group} create={noop} online name="Xu" initial="X" busy={false}/>}
 <main className="web-main"><header className="ios-header"><div><button className="mobile-menu-trigger" onClick={()=>setOpen(true)}><span/></button><div><h1>Xu</h1></div></div></header></main>
 {settings&&<WebSettings compact close={()=>setSettings(false)} appearance={appearance} connection={account} installation={installation} selected={selected} select={select} toggleWake={noop}/>}</div>}
 createRoot(document.querySelector('#root')).render(<Fixture/>)
`,
  },
  define: { PORTAL_DESKTOP_HOME_DEV: 'false', 'process.env.NODE_ENV': '"production"' },
  format: 'esm',
  loader: { '.css': 'empty', '.scss': 'empty', '.svg': 'text', '.png': 'dataurl' },
  jsx: 'automatic',
  bundle: true,
  write: false,
});
const css = sass.compile('web/styles.scss', { logger: sass.Logger.silent }).css;
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on('pageerror', (e) => {
    console.log(e.stack);
    errors.push(e.message);
  });
  const site = 'https://web.test/';
  let failed = false;
  await page.route('**/*', (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname;
    const headers = {
      'Access-Control-Allow-Origin': 'https://web.test',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'X-Being-Web-Client, X-Being-Expected-User',
    };
    if (req.url() === site)
      return r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>',
      });
    if (req.method() === 'OPTIONS') return r.fulfill({ headers, status: 204 });
    if (path.endsWith('/me'))
      return r.fulfill({
        headers,
        json: { user: { id: 'owner' }, being: { id: 'profile', being_id: 'b' } },
      });
    if (path.endsWith('/kit-installations'))
      return r.fulfill({
        headers,
        json: {
          items: [
            { id: 'inst', root_release_id: 'github', kit_id: 'github', desired_state: 'enabled' },
          ],
        },
      });
    const config = { provider: 'demo', model: 'alpha', thinking: 'medium', has_api_key: true };
    if (path.endsWith('web-config.json'))
      return r.fulfill({ json: { mode: 'static', apiBase: '' } });
    if (path.endsWith('/llm/config')) return r.fulfill({ headers, json: config });
    if (path.endsWith('/llm/routes'))
      return r.fulfill({
        headers, json: { routes: [{ id: 'demo', name: 'Demo', has_key: true }], current: config },
      });
    if (path.endsWith('/llm/models'))
      return r.fulfill({
        headers, json: {
          models: [
            { id: 'alpha', name: 'Alpha' },
            { id: 'beta', name: 'Beta' },
          ],
        },
      });
    if (path.endsWith('/app-catalog'))
      return r.fulfill({
        headers,
        status: failed ? 500 : 200,
        json: {
          enabled: true,
          items: ['GitHub', 'Gmail', 'Notion', 'Google Calendar', 'Slack', 'Cursor'].map(
            (name, i) => ({
              name,
              kit_id: name.toLowerCase(),
              release_id: name.toLowerCase(),
              installation_ids: i ? [] : ['inst'],
              runtimes: [i === 5 ? 'local' : 'cloud'],
              availability: 'listed',
              description: [
                '浏览仓库、议题与合并请求',
                '查找和整理邮件',
                '搜索笔记与团队文档',
                '查看日程，安排会议',
                '查找频道与消息',
                '在本机协助编写代码',
              ][i],
            }),
          ),
        },
      });
    return r.fulfill({ headers, json: {} });
  });
  await page.goto(site);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ type: 'module', content: bundle.outputFiles[0].text });
  const cdp = await page.context().newCDPSession(page);
  async function swipe(from, to, y = 480) {
    for (let i = 0; i <= 6; i++)
      await cdp.send('Input.dispatchTouchEvent', {
        type: i === 0 ? 'touchStart' : i === 6 ? 'touchEnd' : 'touchMove',
        touchPoints: i === 6 ? [] : [{ x: from + ((to - from) * i) / 5, y }],
      });
  }
  const snap = async (name) => {
    await page.waitForTimeout(350);
    if (process.argv[2]) await page.screenshot({ path: process.argv[2] + '/' + name + '.png' });
  };
  await page.waitForSelector('.mobile-menu-trigger');

  await swipe(80, 310);
  await page.waitForSelector('#web-mobile-nav[open]');
  await snap('drawer');
  assert.deepEqual(
    await page.locator('.drawer-discover a').evaluateAll((links) => links.map((a) => a.href)),
    ['https://beings.town/seeds', 'https://beings.town/embers', 'https://beings.town/grove'],
  );
  assert.equal(
    await page
      .locator('#web-mobile-nav')
      .getByText(/小镇|Town|卷轴/)
      .count(),
    0,
  );
  await swipe(240, 60);
  await page.waitForSelector('#web-mobile-nav', { state: 'detached' });
  await page.tap('.mobile-menu-trigger');
  const drawer = page.locator('#web-mobile-nav');
  await drawer.getByText('对话与帮助').tap();
  await snap('drawer-help');
  await drawer.getByText('对话与帮助').tap();
  await page.setViewportSize({ width: 320, height: 680 });
  await snap('drawer-small');
  assert.ok(await drawer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await drawer.getByText('对话与帮助').tap();
  page.once('dialog', (dialog) => dialog.dismiss());
  await drawer.getByText('退出登录').tap();
  assert.ok(!(await page.evaluate(() => window.didSignOut)));
  await drawer.getByText('对话与帮助').tap();
  assert.equal(await drawer.getByText('重读来信').count(), 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#web-mobile-nav', { state: 'detached' });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.tap('.mobile-menu-trigger');
  await drawer.getByText('对话与帮助').tap();
  assert.ok(
    await drawer.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
    ),
  );
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.tap('.mobile-menu-trigger');
  await drawer.getByRole('button', { name: '设置', exact: true }).tap();

  await page.getByText('GitHub', { exact: true }).first().waitFor();
  await snap('apps');
  await swipe(75, 300);
  await page.waitForSelector('#settings-panel-general');
  await snap('general');
  await swipe(300, 75);
  await page.waitForSelector('#settings-panel-apps .connector-card');
  for (const width of [280, 320, 360, 430, 720, 390]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(
      await page
        .locator('#settings-panel-apps')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
  }
  assert.equal(await page.locator('#settings-tab-shortcuts').count(), 1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByText('本地', { exact: true }).tap();
  assert.equal(await page.locator('.connector-card').count(), 1);
  await page.getByText('全部', { exact: true }).tap();
  failed = true;
  await page.tap('.connector-refresh');
  await page.waitForSelector('.web-catalog-error');
  await snap('failure');
  failed = false;
  await page.tap('.web-catalog-error button');
  await page.waitForSelector('.connector-card');
  await page.tap('.mobile-settings-title button');
  await page.fill('.settings-nav-search input', '通用');
  await page.tap('#settings-tab-general');
  await page.waitForSelector('#settings-panel-general');
  assert.equal(await page.locator('#settings-tab-town,#settings-tab-plugins').count(), 0);
  for (const id of ['appearance', 'shortcuts', 'models']) {
    await page.tap('#settings-tab-' + id);
    await page.waitForSelector('#settings-panel-' + id);
    if (id === 'shortcuts') {
      const row = page.locator('.shortcut-settings-row').first();
      const key = row.locator('.shortcut-record');
      const initial = await key.textContent();
      const reset = row.locator('.shortcut-reset');
      assert.ok(await reset.isDisabled());
      await key.tap();
      await row.getByRole('button', { name: 'Ctrl', exact: true }).tap();
      await row.locator('select').selectOption('KeyJ');
      assert.match(await key.textContent(), /J/);
      await reset.tap();
      assert.equal(await key.textContent(), initial);
      await row.locator('.shortcut-clear').tap();
      await page.tap('.shortcut-reset-all');
      assert.equal(await key.textContent(), initial);
      assert.equal(await page.locator('.shortcut-settings-actions[data-fixed] button').count(), 0);
    }
    await snap(id);
    for (const [width, height] of [[320, 568], [721, 900], [844, 390], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const panel = page.locator('.settings-inline-body');
      if (id === 'appearance') {
        const toolbar = page.locator('.desktop-theme-toolbar');
        const controls = await toolbar.locator('button, select').evaluateAll(elements =>
          elements.map(el => el.getBoundingClientRect().toJSON()));
        assert.ok(controls.length >= 2);
        assert.ok(controls.every(rect => rect.width >= 44 && rect.height >= 44 &&
          Math.abs(rect.y - controls[0].y) < 1), 'Theme actions fit one row at ' + width);
        assert.ok((await panel.boundingBox()).height > height / 2, 'Settings body fills the phone');
      }
      assert.ok(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        id + ' ' + width,
      );
    }
  }
  await page.locator('.model-name').waitFor();
  const search = await page.locator('.mobile-settings-title button').boundingBox();
  const close = await page.locator('#close-client-settings').boundingBox();
  assert.ok(Math.abs(search.y + search.height / 2 - close.y - close.height / 2) < 1);
  await page.evaluate(() => window.useDirect());
  await page.waitForSelector('.model-name');
  await snap('direct');
  await page.tap('.llm-custom-link');
  await page.waitForSelector('.llm-model-row');
  await snap('picker');
  await page.setViewportSize({ width: 320, height: 700 });
  assert.ok(
    await page
      .locator('.settings-inline-body')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  await swipe(300, 75);
  await page.tap('.settings-page-back');
  await page.waitForSelector('.model-name');
  assert.deepEqual(errors, []);
  console.log('OK');
} finally {
  await browser.close();
}
