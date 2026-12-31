// Restart Electron with one isolated profile. Only the Home identity and upstream are fixtures.
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';
import { waitForChatReady } from '../support/desktop.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'home-history-'));
const main = path.join(directory, 'main.cjs');
const define = { PORTAL_DESKTOP_HOME_DEV: 'false', 'process.env.NODE_ENV': '"production"' };
try {
  for (const file of ['desktop-chat.css', 'legacy-storage.js'])
    await copyFile(path.join('desktop/generated', file), path.join(directory, file));
  await writeFile(path.join(directory, 'index.html'), `<!doctype html>
    <html lang="zh-CN" data-chat-host="desktop"><meta charset="utf-8">
    <link rel="stylesheet" href="desktop-chat.css"><link rel="stylesheet" href="shell.css">
    <div id="root"></div><script type="module" src="shell.js"></script></html>`);
  await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import {useRef} from 'react';
      import {createRoot} from 'react-dom/client';
      import {AppModel} from './desktop/renderer/app/models/app';
      import {createChatHost, useChatBridge} from './desktop/renderer/app/hooks/use-chat-bridge';
      import {DesktopConversation} from './desktop/renderer/chat/desktop-conversation';
      import {SceneQueueStore} from './desktop/renderer/chat/runtime/queue';
      import {HOME_CHAT_PATH, HOME_CHAT_SCENE_HEADER} from './desktop/shared/home/api';
      import './desktop/renderer/app/styles.scss';
      const params = new URLSearchParams(location.search);
      const home = {
        refresh: async () => ({
          authenticated:true, authenticating:false, viewer:'closed', desktopAccess:'home',
          accountId:params.get('account'), chatBeingId:params.get('being'),
          sessionVersion:Number(params.get('version'))
        }),
        subscribe: () => () => {}
      };
      const app = new AppModel({home});
      app.startup = 'ready';
      await app.refreshHome();
      app.applySnapshot({settings:{hasToken:false, endpoint:'', being:''}});
      const host = createChatHost(app, app.chatSource);
      window.scope = host.params.get('history_scope');
      window.outbox = async () => {
        const store = new SceneQueueStore(window.scope, () => {});
        try { return await store.read(); } finally { store.close(); }
      };
      window.historyScene = async () => {
        const response = await fetch('beings://chat' + HOME_CHAT_PATH + '/api/history', {
          headers: {'X-Home-Session':params.get('version')}
        });
        await response.text();
        return response.headers.get(HOME_CHAT_SCENE_HEADER);
      };
      window.refresh = () => new Promise(resolve => {
        const unsubscribe = host.subscribe(({data}) => {
          if (data.type !== 'beings:chat-refreshed') return;
          unsubscribe();
          resolve(data.ok);
        });
        app.refreshChat();
      });
      // A wrong cache must not flash on screen even if a later response would clear it.
      window.sawMessage = false;
      new MutationObserver(() => {
        if (document.querySelector('#messages .message')) window.sawMessage = true;
      }).observe(document.body, {childList:true, subtree:true});
      function Shell() {
        const frame = useRef(null);
        useChatBridge(app, frame, host);
        return <div ref={frame} id="chat-frame" data-chat-host="desktop" style={{position:'fixed',inset:0}}>
          <DesktopConversation host={host}/>
        </div>;
      }
      createRoot(document.getElementById('root')).render(<Shell/>);
    ` },
    bundle: true, plugins: [browserAssets()], define, jsx: 'automatic', format: 'esm',
    outfile: path.join(directory, 'shell.js'),
  });
  await build({
    stdin: { loader: 'ts', resolveDir: process.cwd(), contents: `
      import {app, BrowserWindow, protocol} from 'electron';
      import {registerLocalProtocol} from './desktop/main/app/protocol';
      import {HomeChat} from './desktop/main/home/chat';
      import {HOME_CHAT_PATH} from './desktop/shared/home/api';
      const {account, being, version, messages, epoch, send} = JSON.parse(process.env.HOME_HISTORY_CASE);
      const posted = Promise.withResolvers();
      const fixture = globalThis.fixture = {reads:[], unexpected:[], posts:[], epoch};
      app.setPath('userData', __dirname + '/profile');
      protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{
        standard:true, secure:true, supportFetchAPI:true, corsEnabled:true, stream:true
      }}]);
      app.whenReady().then(async () => {
        const home = new HomeChat({
          sessionVersion:version,
          async request(route, init, read) {
            const url = new URL(route, 'beings://chat');
            if (send && init.method === 'POST' && url.pathname === HOME_CHAT_PATH + '/api/chat/stream') {
              const {message, scene_id, scene_meta:{client_ref}} = JSON.parse(init.body);
              fixture.posts.push({message, scene_id, client_ref});
              if (fixture.posts.length === 1) {
                return read(new Response(new ReadableStream({start(controller) {
                  const emit = (event,data) => controller.enqueue(new TextEncoder().encode(
                    'event: ' + event + '\\ndata: ' + JSON.stringify(data) + '\\n\\n'));
                  emit('content_block_delta', {delta:{text:'已核对本地历史'}});
                  fixture.finish = () => {
                    emit('message_stop', {});
                    controller.close();
                    const timer = setTimeout(() => posted.reject(Error('Queued POST did not arrive')), 10000);
                    return posted.promise.finally(() => clearTimeout(timer));
                  };
                }}), {headers:{'Content-Type':'text/event-stream'}}));
              }
              posted.resolve(fixture.posts);
              // Home saved the second request but Electron exits before receiving any response.
              return new Promise(() => {});
            }
            if (init.method !== 'GET') fixture.unexpected.push(init.method);
            if (url.pathname === HOME_CHAT_PATH + '/api/history') {
              const after = Number(url.searchParams.get('after'));
              const previous = url.searchParams.get('history_epoch');
              const expired = !!previous && previous !== fixture.epoch;
              fixture.reads.push({after, previous, expired});
              if (expired) return read(Response.json({
                code:'history_cursor_expired', history_epoch:fixture.epoch
              }, {status:409}));
              return read(Response.json({history_epoch:fixture.epoch, messages:messages.filter(row => row.seq > after)}));
            }
            if (url.pathname === HOME_CHAT_PATH + '/api/stream/active')
              return read(new Response(null, {status:204}));
            if (url.pathname === HOME_CHAT_PATH + '/api/status')
              return read(Response.json({being_name:'Home fixture'}));
            fixture.unexpected.push(url.pathname);
            return read(new Response(null, {status:404}));
          }
        }, () => fixture.unexpected.push('identity conflict'), () => true, () => 'profile:' + being);
        registerLocalProtocol(__dirname, {
          handle() { fixture.unexpected.push('direct route'); return new Response(null, {status:403}); }
        }, {homeChat:() => home});
        const win = new BrowserWindow({width:960, height:720});
        win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_, done) => {
          fixture.unexpected.push('external request');
          done({cancel:true});
        });
        await win.loadURL('beings://desktop/?' + new URLSearchParams({account, being, version}));
      });
    ` },
    platform: 'node', bundle: true, external: ['electron'], define, outfile: main,
  });

  const rows = [
    {seq:1, role:'user', content:'核对本地历史'},
    {seq:2, role:'being', content:'已核对本地历史', from:'final'},
  ];
  const owner = {account:'fixture:a', being:'north'};
  const receipts = [];
  const cases = [
    {name:'seed', ...owner, messages:[...rows].reverse(), restored:true},
    {name:'other account', ...owner, account:'fixture:b'},
    {name:'other Being', ...owner, being:'south'},
    {name:'cache only', ...owner, restored:true, reset:true},
    {name:'after reset', ...owner, epoch:'second', send:true},
    {name:'first answer only', ...owner, epoch:'second', restored:true, waiting:true},
    {name:'queued receipt', ...owner, epoch:'second', messages:receipts, receipt:true},
  ];
  for (const [index, item] of cases.entries()) {
    const input = {version:index + 1, messages:[], epoch:'first', ...item};
    if (item.waiting) input.messages = receipts.slice(0, 2);
    const application = await electron.launch({
      args:[main], env:{...process.env, HOME_HISTORY_CASE:JSON.stringify(input)},
    });
    try {
      const page = await application.firstWindow();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await waitForChatReady(page);
      const messages = page.locator('#messages[aria-busy="false"]');
      await messages.waitFor();
      const scope = 'home:' + encodeURIComponent(item.account) + ':' + encodeURIComponent(item.being);
      assert.equal(await page.evaluate(() => window.scope), scope);
      const assertEmpty = async () => {
        await messages.getByText('给 Home fixture 发第一条消息，说说你想做的事。', {exact:true}).waitFor();
        assert.equal(await messages.locator('.message').count(), 0);
      };
      if (item.receipt) {
        await messages.locator('[data-history-seq="3"]').getByText(rows[0].content, {exact:true}).waitFor();
        await page.locator('.composer-queue-item').waitFor({state:'detached'});
        assert.deepEqual(await page.evaluate(() => window.outbox()), []);
        assert.equal(await messages.getByText(rows[0].content, {exact:true}).count(), 2);
        assert.equal(await page.evaluate(() => window.historyScene()), encodeURIComponent(receipts[2].scene_id));
      } else if (item.restored) {
        await messages.getByText(rows[1].content, {exact:true}).waitFor();
        assert.deepEqual(await messages.locator('.message').evaluateAll(nodes =>
          nodes.map(node => Number(node.dataset.historySeq))), [1, 2]);
        await messages.locator('[data-history-seq="1"]').getByText(rows[0].content, {exact:true}).waitFor();
      } else {
        await assertEmpty();
        assert.equal(await page.evaluate(() => window.sawMessage), false);
      }
      if (item.reset) {
        await application.evaluate(() => { globalThis.fixture.epoch = 'second'; });
        assert.equal(await page.evaluate(() => window.refresh()), true);
        await assertEmpty();
      }
      if (item.waiting) {
        await page.locator('.composer-queue-item').getByText('送达未确认', {exact:true}).waitFor();
        const pending = await page.evaluate(() => window.outbox());
        assert.deepEqual(pending.map(row => row.queuedRef), [receipts[2].scene_meta.client_ref]);
      }
      if (item.send) {
        const composer = page.locator('#input');
        await composer.fill(rows[0].content);
        await composer.press('Enter');
        await messages.getByText(rows[1].content, {exact:true}).waitFor();
        await composer.fill(rows[0].content);
        await composer.press('ControlOrMeta+Enter');
        await page.locator('.composer-queue-item').waitFor();
        const [first, second] = await application.evaluate(() => globalThis.fixture.finish());
        assert.match(first.client_ref, /^send_[a-f0-9-]{36}$/);
        assert.notEqual(first.client_ref, second.client_ref);
        assert.equal(second.scene_id, 'being-home-profile:' + item.being);
        assert.equal(second.message, rows[0].content);
        assert.match(second.client_ref, /^send_[a-f0-9-]{36}$/);
        const pending = await page.evaluate(() => window.outbox());
        assert.equal(pending.length, 1);
        assert.equal(pending[0].phase, 'sending');
        assert.equal(pending[0].queuedRef, second.client_ref);
        receipts.push(...rows.map(row => ({...row, scene_id:first.scene_id})), {
          seq:3, role:'user', content:second.message, scene_id:second.scene_id,
          scene_meta:{client_ref:second.client_ref},
        });
      }
      const {reads, unexpected, posts} = await application.evaluate(() => globalThis.fixture);
      assert.equal(posts.length, item.send ? 2 : 0);
      assert.ok(reads.length > 0);
      if (item.reset) {
        assert.ok(reads.some(r => r.after === 2 && r.previous === 'first' && !r.expired));
        const conflict = reads.findIndex(r => r.expired);
        assert.ok(conflict >= 0 && reads.slice(conflict + 1).some(r => !r.previous && !r.after));
      }
      assert.deepEqual(unexpected, []);
      assert.deepEqual(errors, []);
      console.log(item.name, JSON.stringify({serverRows:input.messages.length, restored:!!item.restored, reads, posts:posts.length}));
    } finally {
      await application.close();
    }
  }
  console.log('PASS Home cold starts isolate accounts and Beings, honor a 409 reset and reconcile one queued receipt without replay.');
} finally {
  await rm(directory, {recursive:true, force:true});
}
