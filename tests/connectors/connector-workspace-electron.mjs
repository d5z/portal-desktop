import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import { build } from '../../scripts/renderer-build.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'connector-workspace-'));
const resource = '/v1/me/connector-imports/fixture_export';
const html = '<!doctype html><div id="root"></div><script type="module" src="/fixture.js"></script>';
let app;
try {
  const renderer = path.join(directory, 'fixture.js'), main = path.join(directory, 'main.cjs'), preload = path.join(directory, 'preload.cjs');
  await Promise.all(['loom.html', 'chat.js', 'chat.css', 'highlight.css', 'chat-fonts.css', 'NotoSansSC.ttf']
    .map(name => copyFile(path.join('desktop/generated', name), path.join(directory, name))));
  await writeFile(path.join(directory, 'index.html'), html);
  await writeFile(preload, `const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('fixtureAccess', () => ipcRenderer.invoke('fixture-access'));`);
  await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import { createRoot } from 'react-dom/client';
    import { useRef } from 'react';
    import { HomeFileViewer } from './desktop/renderer/home/components/home-file-viewer';
    let context = { session: 1, endpoint: 'fixture-being', account: '', canWriteFiles: false };
    const listeners = new Set();
    const state = () => ({ authenticated: !!context.account, username: context.account, contextVersion: String(context.session) });
    window.setHome = next => { context = next; listeners.forEach(fn => fn(state())); };
    const api = { state: async () => state(), subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      connectorResources: { context: async () => context, access: () => window.fixtureAccess() } };
    function Fixture() {
      const frame = useRef(null);
      return <HomeFileViewer api={api} frame={frame} scope="fixture"><iframe ref={frame} style={{ width: '100%', height: '85vh' }}
        src="beings://chat/loom.html?revision=fixture&scene_id=connector-scene" /></HomeFileViewer>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  ` }, bundle: true, format: 'esm', jsx: 'automatic', outfile: renderer });
  await build({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
    import { app, BrowserWindow, ipcMain, protocol } from 'electron';
    import { registerLocalProtocol } from './desktop/main/app/protocol';
    import { HomeConnectorResources } from './desktop/main/home/connector-resources';
    import { ConnectorNetwork } from './desktop/main/home/network';
    app.setPath('userData', ${JSON.stringify(directory)});
    protocol.registerSchemesAsPrivileged([{ scheme:'beings', privileges:{ standard:true, secure:true, supportFetchAPI:true, corsEnabled:true, stream:true } }]);
    app.whenReady().then(async () => {
      const network = new ConnectorNetwork(() => 'beings://desktop/');
      const calls = [];
      const fixture = globalThis.fixture = { calls, hold: false, reject: false, context: { session:1, endpoint:'fixture-being', account:'', canWriteFiles:false } };
      const client = { get authenticated() { return !!fixture.context.account; }, get sessionVersion() { return fixture.context.session; },
        get scopes() { return fixture.context.canWriteFiles ? ['files:write'] : ['files:read']; },
        request: async (url, init, read) => {
          calls.push({ url, method: init.method, session: fixture.context.session });
          if (fixture.hold) await new Promise(resolve => fixture.release = resolve);
          if (fixture.reject || fixture.context.account === 'unrelated') return read(Response.json({error:'fixture_import_unavailable'}, {status:404}));
          return read(Response.json({ import_id:'fixture_export', state:'ready', name:'飞书测试导出.pdf', path:'exports/fixture.pdf' }));
        } };
      const resources = new HomeConnectorResources(client, { fileAccess: async () => () => {} }, () => fixture.context.endpoint);
      network.resource = request => resources.handle(request);
      const proxy = { handle: async request => {
        switch (new URL(request.url).pathname) {
          case '/api/history': return Response.json({ messages: [] });
          case '/api/status': return Response.json({being_name:'Fixture'});
          case '/health': return new Response('OK');
          case '/api/chat/stream': return new Response([
            ['meta', {stream_id:'fixture-stream'}],
            ['tool_use', {id:'export', name:'feishu_export'}],
            ['tool_result', {toolCallId:'export', workspace_file:{import_id:'fixture_export',state:'pending',path:null}}],
            ['content_block_delta', {delta:{text:'Fixture export'}}], ['message_stop', {}],
          ].map(([name,data]) => 'event: ' + name + '\\ndata: ' + JSON.stringify(data) + '\\n\\n').join(''), {headers:{'Content-Type':'text/event-stream'}});
          default: return new Response(null, {status:204});
        }
      } };
      registerLocalProtocol(${JSON.stringify(directory)}, proxy, { connectors: network });
      const window = new BrowserWindow({ width:1000, height:800, webPreferences:{preload:${JSON.stringify(preload)},sandbox:true,contextIsolation:true,nodeIntegration:false} });
      ipcMain.handle('fixture-access', event => {
        if (event.senderFrame !== window.webContents.mainFrame) throw Error('Fixture access is restricted to the shell');
        return network.key;
      });
      await window.loadURL('beings://desktop/');
    });
    app.on('window-all-closed', () => app.quit());
  ` }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: main });
  app = await launchDesktop({ executablePath: electronPath, args: [main], env: { ...process.env, PORTAL_DESKTOP_USER_DATA: directory } });
  const page = await app.firstWindow();
  const frame = page.frameLocator('iframe[src^="beings://chat/"]');
  await frame.locator('#input').fill('Export fixture');
  await frame.locator('#send-btn').click();
  const card = frame.getByRole('region', { name: 'Connector 工作区文件' });
  const preview = card.getByRole('button', { name: '查看文件' });
  const remove = card.getByRole('button', { name: '删除工作区副本' });
  await card.getByRole('alert').filter({ hasText: '请连接当前 Being' }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.fixture.calls), []);
  let context = { session: 1, endpoint: 'fixture-being', account: '', canWriteFiles: false };
  const changeHome = async patch => {
    context = { ...context, ...patch };
    await app.evaluate(({}, next) => { globalThis.fixture.context = next; }, context);
    await page.evaluate(next => window.setHome(next), context);
  };
  const wrongAccount = page.waitForResponse(response => response.url() === 'beings://desktop' + resource && response.status() === 404);
  await changeHome({ session: 2, account: 'unrelated' });
  assert.deepEqual(await (await wrongAccount).json(), { error: 'fixture_import_unavailable' });
  await card.getByRole('alert').filter({ hasText: 'fixture_import_unavailable' }).waitFor();
  const correctAccount = page.waitForResponse(response => response.url() === 'beings://desktop' + resource && response.status() === 200);
  await changeHome({ session: 3, account: 'first', canWriteFiles: true });
  assert.equal((await (await correctAccount).json()).import_id, 'fixture_export');
  await preview.waitFor();
  assert(await remove.isEnabled());
  await changeHome({ session: 4, canWriteFiles: false });
  await remove.waitFor();
  assert(await remove.isDisabled());
  await app.evaluate(() => { globalThis.fixture.hold = true; });
  await changeHome({ session: 5 });
  await app.evaluate(async () => {
    for (let attempt = 0; attempt < 100 && !globalThis.fixture.release; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
    if (!globalThis.fixture.release) throw new Error('The earlier Home request did not reach the upstream fixture');
  });
  await preview.waitFor({ state: 'detached' });
  await changeHome({ session: 6, account: 'second' });
  await card.getByRole('alert').filter({ hasText: '连接已切换' }).waitFor();
  await app.evaluate(() => { globalThis.fixture.hold = false; globalThis.fixture.release?.(); });
  await preview.waitFor({ state: 'detached' });
  await changeHome({ session: 7, account: 'first', endpoint: 'other-being' });
  await card.getByRole('alert').filter({ hasText: '连接已切换' }).waitFor();
  await changeHome({ session: 8, endpoint: 'fixture-being', account: '' });
  await card.getByRole('alert').filter({ hasText: '请连接当前 Being' }).waitFor();
  await app.evaluate(() => { globalThis.fixture.reject = true; });
  const networkFailure = page.waitForResponse(response => response.url() === 'beings://desktop' + resource && response.status() === 404);
  await changeHome({ session: 9, account: 'first' });
  const failure = await networkFailure;
  assert.match(failure.headers()['content-type'], /^application\/json/);
  assert.deepEqual(await failure.json(), { error: 'fixture_import_unavailable' });
  await card.getByRole('alert').filter({ hasText: 'fixture_import_unavailable' }).waitFor();
  await app.evaluate(() => { globalThis.fixture.reject = false; });
  await card.getByRole('button', { name: '刷新保存状态' }).click();
  await preview.waitFor();
  const calls = await app.evaluate(() => globalThis.fixture.calls);
  assert.deepEqual([...new Set(calls.map(call => call.session))], [2, 3, 4, 5, 9]);
  assert(calls.every(call => call.url === resource && call.method === 'GET' && [2, 3, 4, 5, 9].includes(call.session)));
  await changeHome({ session: 10, canWriteFiles: true });
  const deletion = page.getByRole('dialog', { name: '删除工作区副本' });
  await remove.click();
  await deletion.getByRole('button', { name: '取消', exact: true }).click();
  await deletion.waitFor({ state: 'hidden' });
  await remove.click();
  await deletion.waitFor();
  await changeHome({ session: 11, account: 'second' });
  await deletion.waitFor({ state: 'hidden' });
  await card.getByRole('alert').filter({ hasText: '连接已切换' }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.fixture.calls.filter(call => call.method === 'DELETE').length), 0);
  await changeHome({ session: 12, account: 'first' });
  await remove.click();
  const deleted = page.waitForResponse(response => response.url() === 'beings://desktop' + resource &&
    response.request().method() === 'DELETE');
  await deletion.getByRole('button', { name: '删除副本', exact: true }).click();
  assert.equal((await deleted).status(), 200);
  assert.equal(await app.evaluate(() => globalThis.fixture.calls.filter(call => call.method === 'DELETE').length), 1);
  console.log('PASS: mounted Feishu export follows Home sign-in, permissions and reauthentication, rejects scope switches, and preserves raw Network errors.');
} finally {
  try { await app?.close(); } finally { await rm(directory, { recursive: true, force: true }); }
}
