import { readShellStyles } from '../support/shell-styles.mjs';
import { browserAssets } from '../support/browser-assets.mjs';
// Exercise the styled menu through the real chat component, shell bridge and Electron clipboard.
import assert from 'node:assert/strict';
import { build } from '../../scripts/renderer-build.mjs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const require = createRequire(import.meta.url);
const dir = await mkdtemp(path.join(tmpdir(), 'town-chat-menu-'));
await writeFile(path.join(dir, 'shell.css'), await readShellStyles());
async function bundle(name, contents, platform = 'node') {
  const result = await build({ stdin: { contents, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, outfile: path.join(dir, name), platform, format: platform === 'node' ? 'cjs' : 'iife',
    external: platform === 'node' ? ['electron'] : [], jsx: 'automatic',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    plugins: platform === 'browser' ? [browserAssets()] : [],
    define: { 'process.env.NODE_ENV': '"production"' } });
  for (const file of result.outputFiles) await writeFile(file.path, file.contents);
}
await bundle('preload.cjs', "import './desktop/preload/preload';");
await bundle('shell.js', `
  import './desktop/renderer/app/styles.scss';
  import { createRoot } from 'react-dom/client';
  import { useRef, useState } from 'react';
  import { ChatApp } from './desktop/renderer/chat/page';
  import {createChatHost,useChatBridge} from './desktop/renderer/app/hooks/use-chat-bridge';
  import { AppModel } from './desktop/renderer/app/models/app';
  import { EditContextMenu } from './desktop/renderer/shared/components/context-menu';
  import { Dialog } from './desktop/renderer/shared/components/dialog';
  import { TownFeed } from './desktop/renderer/town/components/feed';
  const model = new AppModel(window.beings);
  model.chatSource = 'beings://chat/?revision=fixture&scene_id=desktop-fixture&theme=light';
  window.fixtureModel = model;
  function Shell() {
    const frame = useRef(null);
    const [place, setPlace] = useState('');
    const [host] = useState(()=>createChatHost(model,model.chatSource));
    useChatBridge(model, frame, host);
    model.town.view = place;
    return <><div ref={frame} data-chat-host="desktop" id="chat-frame"><ChatApp host={host} /></div>
      <div style={{ position: 'fixed', top: 0, left: 0 }}>
        <button onClick={() => setPlace('bonfire')}>打开篝火</button><button onClick={() => setPlace('firesides')}>打开围炉</button>
      </div>
      <Dialog id="place-sheet" open={!!place} onClose={() => setPlace('')}>
        <h2>{place === 'bonfire' ? '篝火' : '围炉'}</h2>
        <TownFeed key={place} town={model.town} filterKey={place} data={{ messages: [{ seq: 1, being: 'Willow', message: '**弹窗正文** 可以复制。', at: new Date().toISOString() }] }} />
        <textarea aria-label="弹窗草稿" defaultValue="弹窗输入测试" />
      </Dialog>
      <EditContextMenu edit={command => window.fixtureEditFailure ? Promise.resolve(false) : window.beings.editSelection(command)} rootSelector="dialog[open]" selectionSelector=".reading-text, .dialog-body, #town-body" />
    </>;
  }
  createRoot(document.getElementById('root')).render(<Shell />);
`, 'browser');
await bundle('main.cjs', `
  import { app, BrowserWindow, ipcMain, protocol, clipboard } from 'electron';
  import { readFile } from 'node:fs/promises';
  import path from 'node:path';
  import { editChat } from './desktop/main/app/context-menu';
  import { configureLocalSession } from './desktop/main/app/protocol';
  app.setPath('userData', process.env.PORTAL_DESKTOP_USER_DATA);
  protocol.registerSchemesAsPrivileged([{ scheme: 'beings', privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true } }]);
  app.whenReady().then(async () => {
    configureLocalSession();
    protocol.handle('beings', async request => {
      const url = new URL(request.url);
      if (url.hostname === 'desktop') {
        if (url.pathname === '/desktop-chat.css') return new Response(await readFile(path.join(${JSON.stringify(path.resolve('desktop/generated'))}, 'desktop-chat.css')), { headers: { 'Content-Type': 'text/css' } });
        if (url.pathname === '/shell.css') return new Response(await readFile(path.join(__dirname, 'shell.css')), { headers: { 'Content-Type': 'text/css' } });
        if (url.pathname === '/shell.js') return new Response(await readFile(path.join(__dirname, 'shell.js')), { headers: { 'Content-Type': 'text/javascript' } });
        return new Response('<!doctype html><html data-chat-host="desktop"><meta charset="utf-8"><link rel="stylesheet" href="/desktop-chat.css"><link rel="stylesheet" href="/shell.css"><style>html,body,#root{margin:0;height:100%;width:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style><div id="root"></div><script src="/shell.js"></script>', { headers: { 'Content-Type': 'text/html' } });
      }
      const headers={'Access-Control-Allow-Origin':'beings://desktop','Access-Control-Allow-Headers':'content-type,x-portal-being-endpoint,x-portal-scene-id'};
      if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
      if (url.pathname === '/api/history') return Response.json({ messages: [{ seq: 1, scene_id: 'desktop-fixture', role: 'being', content: '右键选择文字，复制到剪贴板。', at: new Date().toISOString() }] },{headers});
      if (url.pathname === '/api/status') return Response.json({ being_name: '菜单测试' },{headers});
      if (url.pathname === '/api/stream/active') return new Response(null, { status: 204,headers });
      if (url.pathname === '/api/llm/config') return Response.json({ sbs_enabled: false },{headers});
      return new Response(null,{status:404,headers});
    });
    // On macOS a frontmost app change closes popovers mid-interaction. Keep this
    // fixture offscreen and rendering while testing real shell/iframe focus.
    const show = process.platform !== 'darwin';
    const win = new BrowserWindow({
      width: 1000, height: 780, show,
      webPreferences: { backgroundThrottling: show, preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true },
    });
    globalThis.fixtureEdit = (command, scope) => editChat(win, command, scope);
    ipcMain.handle('beings:chat-edit', (event, command) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== 'beings://desktop/') throw new Error('Untrusted sender');
      return editChat(win, command, 'shell');
    });
    ipcMain.handle('beings:selection-edit', (event, command) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== 'beings://desktop/') throw new Error('Untrusted sender');
      return editChat(win, command, 'shell');
    });
    ipcMain.handle('beings:clipboard-copy', (event, text) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || typeof text !== 'string') throw new Error('Untrusted sender');
      clipboard.writeText(text);
    });
    await win.loadURL('beings://desktop/');
  });
`);

const env = { ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(dir, 'profile') };
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await launchDesktop({ executablePath: require('electron'), args: [path.join(dir, 'main.cjs')], env, timeout: 20000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const frame = page.locator('#chat-frame'), input = frame.locator('#input');
  await input.waitFor();
  const child = page.mainFrame();
  if (!child) throw new Error('Chat frame did not load.');
  // The input mounts before history/storage restoration finishes. A cold Windows
  // CI runner can need longer than the menu interaction timeout to reach the
  // runtime readiness mark, so keep the short action timeout and widen only this
  // initialization barrier (matching the chat-history integration test).
  await child.waitForFunction(
    () => performance.getEntriesByName('loom:ready').length > 0,
    undefined,
    { timeout: 15000 },
  );
  await app.evaluate(async ({ clipboard, ClipboardItem }) => {
    // Electron can return an item with no formats for an empty native clipboard.
    // Such items carry no data and cannot be passed to the ClipboardItem constructor.
    globalThis.snapshotClipboard = async () => Promise.all((await clipboard.read()).filter(item => item.types.length > 0).map(async item => new ClipboardItem(
      Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))))));
    globalThis.savedClipboard = await globalThis.snapshotClipboard();
  });
  // A fresh Windows runner can expose an empty item, rather than an empty array.
  assert.deepEqual(await app.evaluate(async ({ clipboard }) => {
    await clipboard.clear();
    const empty = await globalThis.snapshotClipboard();
    await clipboard.write(empty);
    // macOS may retain Electron's private find-text format after clear().
    return empty.map(item => item.types.filter(type => !type.startsWith("electron "))).filter(types => types.length);
  }), []);
  assert.deepEqual(await app.evaluate(async ({ clipboard, ClipboardItem }) => {
    await clipboard.write([new ClipboardItem({
      'text/plain': new Blob(['剪贴板备份测试'], { type: 'text/plain' }),
      'text/html': new Blob(['<b>剪贴板备份测试</b>'], { type: 'text/html' }),
    })]);
    const saved = await globalThis.snapshotClipboard();
    await clipboard.clear();
    await clipboard.write(saved);
    const restored = (await clipboard.read()).find(item => item.types.includes('text/html'));
    return { text: await clipboard.readText(), hasHtml: (await (await restored.getType('text/html')).text()).includes('<b>剪贴板备份测试</b>') };
  }), { text: '剪贴板备份测试', hasHtml: true });
  const menu = page.getByRole('menu', { name: '编辑菜单' });
  async function open(target = input) { await target.click({ button: 'right' }); await menu.waitFor(); }
  async function choose(label) { await menu.getByRole('menuitem', { name: new RegExp('^' + label) }).click(); await menu.waitFor({ state: 'hidden' }); }
  async function textIs(text) { await child.waitForFunction(text => {
    const el = document.querySelector('#input');
    return (el.value ?? el.editor.getMarkdown()) === text;
  }, text); }
  for(const selector of ['#messages','.message-time-divider','#send-btn']){
    await frame.locator(selector).first().dispatchEvent('contextmenu',{button:2,clientX:2,clientY:2});
    assert.equal(await page.getByRole('menu').count(),0,'No custom menu on blank space or controls');
  }
  await input.fill('保留草稿与选区');
  await child.waitForFunction(() => document.hasFocus());
  await open();
  assert.equal(await menu.getByRole('menuitem').count(), 4);
  assert.equal(await menu.getByText(/撤销|重做/).count(), 0);
  assert.equal(await menu.getByRole('menuitem', { name: /^复制/ }).isDisabled(), true);
  assert.equal(await menu.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle === 'none'), true);
  await page.keyboard.press('ArrowDown');
  assert.equal(await menu.getByRole('menuitem', { name: /^粘贴/ }).evaluate(el => el === document.activeElement && el.matches(':focus-visible')), true);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await open(); await page.keyboard.press('ArrowUp');
  assert.equal(await menu.getByRole('menuitem', { name: /^全选/ }).evaluate(el => el === document.activeElement), true);
  await choose('全选');
  assert.equal(await input.evaluate(el => el instanceof HTMLTextAreaElement
    ? el.selectionEnd - el.selectionStart : getSelection().toString().length), '保留草稿与选区'.length);
  await open(); await choose('复制');
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), '保留草稿与选区');
  await open(); await choose('剪切'); await textIs('');
  await open(); await choose('粘贴'); await textIs('保留草稿与选区');
  await input.evaluate(el => {
    if (el instanceof HTMLTextAreaElement) el.setSelectionRange(2, 4);
    else {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange(); range.setStart(text, 2); range.setEnd(text, 4);
      getSelection().removeAllRanges(); getSelection().addRange(range);
    }
  });
  await input.evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 500 })));
  await choose('粘贴'); await textIs('保留保留草稿与选区与选区');

  await app.evaluate(({ clipboard, ClipboardItem }) => clipboard.write([new ClipboardItem({ 'image/png': new Blob([
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  ], { type: 'image/png' }) })]));
  await app.evaluate(async ({ clipboard }) => {
    const image = await globalThis.snapshotClipboard();
    await clipboard.clear();
    await clipboard.write(image);
  });
  await open(); await choose('粘贴'); await frame.locator('#pending-files.active').waitFor();
  const message = frame.locator('.message.being .content').first();
  const bubbleMenu=page.getByRole('menu',{name:'消息操作'});
  await message.click({button:'right'});await bubbleMenu.waitFor();
  await bubbleMenu.getByRole('menuitem',{name:'复制',exact:true}).click();
  await bubbleMenu.waitFor({state:'hidden'});
  assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /右键选择文字/);

  await open(); await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' });
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
  await open(); await page.keyboard.press('End'); await page.keyboard.press('Enter'); await menu.waitFor({ state: 'hidden' });
  await open(); await message.click(); await menu.waitFor({ state: 'hidden' });
  // Moving focus outside the conversation closes its menu without a pointer event.
  await open();
  await page.getByRole('button', { name: '打开篝火' }).focus();
  assert.equal(await input.evaluate(el => el === document.activeElement), false);
  await menu.waitFor({ state: 'hidden' });
  await open(); await child.evaluate(() => window.dispatchEvent(new Event('resize'))); await menu.waitFor({ state: 'hidden' });

  await mkdir('test-results', { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await open();
    await page.screenshot({ path: 'test-results/chat-context-menu-' + theme + '.png' });
    const bounds = await menu.boundingBox(), viewport = await child.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
    await page.keyboard.press('Escape');
  }
  assert.equal(await app.evaluate(() => globalThis.fixtureEdit('undo')), false);
  assert.equal(await app.evaluate(() => globalThis.fixtureEdit('copy', 'shell')), true);
  for (const [place, theme] of [['篝火', 'light'], ['围炉', 'dark']]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.getByRole('button', { name: '打开' + place }).click();
    const dialog = page.locator('#place-sheet'), body = dialog.locator('.reading-text');
    await dialog.locator('h2').dispatchEvent('contextmenu',{button:2});
    assert.equal(await page.getByRole('menu').count(),0,'No context menu on dialog headings');
    const popup = page.getByRole('menu', { name: '编辑菜单' });
    const bubblePopup=page.getByRole('menu',{name:'消息操作'});
    await body.click({button:'right'});await bubblePopup.waitFor();
    assert.equal(await bubblePopup.evaluate(el=>el.matches(':popover-open')&&!!el.closest('dialog[open]')),true);
    await page.screenshot({ path: 'test-results/dialog-context-menu-' + theme + '.png', animations: 'disabled' });
    await bubblePopup.getByRole('menuitem',{name:'复制',exact:true}).click();
    assert.equal((await app.evaluate(({ clipboard }) => clipboard.readText())).trim(), '**弹窗正文** 可以复制。');
    const draft = dialog.getByRole('textbox', { name: '弹窗草稿' });
    await draft.click({ button: 'right' });
    await popup.getByRole('menuitem', { name: /^全选/ }).click();
    await draft.click({ button: 'right' });
    await popup.getByRole('menuitem', { name: /^粘贴/ }).click();
    await page.waitForFunction(() => document.querySelector('textarea').value.trim() === '**弹窗正文** 可以复制。');
    await draft.click({ button: 'right' });
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    assert.equal(await dialog.evaluate(el => el.open), true);
    assert.equal(await draft.evaluate(el => el === document.activeElement), true);
    await page.evaluate(() => { window.fixtureEditFailure = true; });
    await draft.click({ button: 'right' });
    await popup.getByRole('menuitem', { name: /^粘贴/ }).click();
    const notice = dialog.getByRole('status').filter({ hasText: '操作未完成' });
    await notice.waitFor();
    assert.equal(await notice.evaluate(el => el.matches(':popover-open')), true);
    await page.evaluate(() => { window.fixtureEditFailure = false; });
    await draft.click({ button: 'right' });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  }
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.evaluate(() => { const el = document.createElement('input'); document.body.append(el); el.focus(); });
  assert.equal(await app.evaluate(() => globalThis.fixtureEdit('paste')), false);
  assert.deepEqual(errors, []);
  console.log('PASS: empty/text/HTML/image clipboard backup, themed context menu, inline chat editing, bonfire/fireside modal copy/select-all/paste, modal stacking and Escape, keyboard/dismissal, bounds and command restrictions.');
} catch (error) {
  if (app) {
    const page = await app.firstWindow();
    console.error(await page.mainFrame()?.evaluate(() => ({
      focused: document.hasFocus(), viewport: [innerWidth, innerHeight], menu: document.querySelector('[role="menu"][aria-label="编辑菜单"]')?.outerHTML,
      bounds: document.querySelector('[role="menu"][aria-label="编辑菜单"]')?.getBoundingClientRect().toJSON(),
      draft: document.querySelector('#input')?.outerHTML,
      markdown: document.querySelector('#input')?.editor?.getMarkdown(),
    })));
    await mkdir('test-results', { recursive: true });
    await page.screenshot({ path: 'test-results/chat-context-menu-failure.png' });
  }
  throw error;
} finally {
  if (app) {
    try {
      await app.evaluate(async ({ clipboard }) => { if (globalThis.savedClipboard) await clipboard.write(globalThis.savedClipboard); });
    } finally { await app.close(); }
  }
}
