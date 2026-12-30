// Run after pnpm run build:chat. All files, history and credentials here are synthetic.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';

const phase = process.argv[2] || 'current';
assert(['before', 'after', 'current', 'trial'].includes(phase));
const out = resolve('test-results/pb93-v2/room', phase);
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(out, 'temp-'));
const digest = (text) => createHash('sha256').update(text).digest('hex');
const text = 'QA-NORTH-V1\n合成件 北岸 第一版';
const item = {
  path: 'north/note.txt',
  name: 'note.txt',
  size: Buffer.byteLength(text),
  sha256: digest(text),
  url: 'https://home.beings.town/v1/me/files/content?path=north%2Fnote.txt',
  content_type: 'text/plain',
};
const results = [],
  errors = [];
let electron;
try {
  for (const name of ['desktop-chat.css', 'highlight.css'])
    await copyFile(join('desktop/generated', name), join(profile, name));
  await writeFile(
    join(profile, 'index.html'),
    '<!doctype html><html lang="zh-CN" data-chat-host="desktop"><meta charset="utf-8"><link rel="stylesheet" href="desktop-chat.css"><link rel="stylesheet" href="shell.css"><div id="root"></div><script type="module" src="shell.js"></script>',
  );
  await writeFile(
    join(profile, 'main.cjs'),
    `
    const {app, BrowserWindow, session}=require('electron');
    app.setPath('userData',__dirname);
    app.setPath('sessionData',__dirname);
    app.whenReady().then(()=>{
      globalThis.external=0;
      session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
        (_,done)=>{ globalThis.external++; done({cancel:true}) });
      const win=new BrowserWindow({width:1280,height:830,show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
      win.loadFile('index.html');
    });`,
  );
  await build({
    plugins: [browserAssets()],
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
      import {createRoot} from 'react-dom/client';
      import {App} from './desktop/renderer/app/page';
      import {AppModel} from './desktop/renderer/app/models/app';
      import {homeRecentFiles} from './desktop/renderer/shared/models/home-recent-files';
      import './desktop/renderer/app/styles.scss';
      localStorage.setItem('beings:chat-storage-v1','1');
      const key='beings:recent-home-files:fixture';
      const file=${JSON.stringify(item)}, text=${JSON.stringify(text)};
      const scenes=['main','room-A','room-B'].map(scene_id=>({scene_id,scene_meta:{client:'portal-desktop',scene_label:scene_id}}));
      const snapshot=(id='room-A', endpoint='https://fixture.invalid/one')=>({
        settings:{hasToken:true,endpoint,being:'fixture'},portal:{phase:'stopped',logs:[]},kits:[],
        chatScene:scenes.find(scene=>scene.scene_id===id),chatSessions:scenes
      });
      const binding={authenticated:true,authenticating:false,username:'fixture',binding:'matched',
        canReadFiles:true,accountId:'same',sessionVersion:1,chatBeingId:'fixture',viewer:'closed'};
      const records=[], gate=Promise.withResolvers();
      const cold=location.hash==='#read';
      let held, histories=0;
      const wait=async operation=>{
        if (held!==operation) return;
        held=undefined;
        records.push('blocked:'+operation);
        await gate.promise;
        records.push('released:'+operation);
      };
      const home={bounds:async()=>{},refreshComputer:async()=>binding,state:async()=>binding,subscribe:()=>()=>{},
        checkFileAccess:async()=>{await wait('access');return 'same'},
        files:{
          list:async()=>({entries:[{path:file.path,name:file.name,size:file.size,type:'file'}]}),
          preview:async path=>{
            if(path!==file.path)throw Error('Unexpected path');
            const data=cold && !held?'QA-NORTH-V2\\n合成件 北岸 第二版':text;
            await wait('read');
            return {name:file.name,path,owner:'same',bytes:new TextEncoder().encode(data)};
          }
        }
      };
      const app=new AppModel({
        platform:'darwin',home,appearance:async theme=>theme||'light',
        notifications:async()=>({supported:false,preferences:{}}),clientStartup:async()=>({supported:false}),
        browserBounds:async()=>{},browserState:async()=>({open:false,tabs:[]}),onBrowser:()=>()=>{},
        sceneTasks:async()=>({endpoint:app.snapshot.settings.endpoint,tasks:[]}),
        changeChatSession:async(_,id)=>snapshot(id),
      });
      window.beings=app.api;
      const room=()=>app.snapshot.chatScene.scene_id;
      const receipt=JSON.stringify({type:'being.files',version:1,files:[file]});
      const messages=[
        {seq:1,role:'being',scene_id:'room-A',content:receipt},
        {seq:2,role:'being',scene_id:'room-B',content:'Only room B'}
      ];
      window.fetch=async input=>{
        const url=new URL(typeof input==='string'?input:input.url??input,location.href);
        if (url.protocol!=='beings:') { records.push('external'); throw Error('Non-fixture request'); }
        if(url.pathname.endsWith('/api/history')){
          histories++; records.push('history:'+room());
          return Response.json({messages,history_epoch:'test'});
        }
        if(url.pathname.endsWith('/api/stream/active'))return new Response(null,{status:204});
        if(url.pathname.includes('/work/'))return Response.json({targets:[]});
        if(url.pathname.endsWith('/health'))return new Response('OK');
        return Response.json({sbs_enabled:false,being_name:'fixture'});
      };
      app.start=()=>()=>{};
      app.startup='ready';
      app.town.show=view=>{app.town.view=view;app.town.changed()};
      app.applySnapshot(snapshot());
      const source=app.chatSource;
      homeRecentFiles.subscribe(()=>{if(homeRecentFiles.entries.length) records.push('recent:'+room())});
      window.test={
        app,records,hold:op=>{held=op},release:gate.resolve,
        select:()=>app.changeChatSession('select','room-B'),
        switchService:()=>app.applySnapshot(snapshot('room-A','https://fixture.invalid/two')),
        capture:()=>({room:room(),sameHost:source===app.chatSource,endpoint:app.snapshot.settings.endpoint,
          histories,panels:document.querySelectorAll('.client-file-viewer').length,
          text:document.querySelector('.client-file-body pre')?.textContent??null,
          memory:homeRecentFiles.entries.map(e=>e.path),
          persisted:(JSON.parse(localStorage.getItem(key)||'{}').entries||[]).map(e=>e.path)}),
      };
      createRoot(document.getElementById('root')).render(<App model={app}/>);
    `,
    },
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    loader: { '.png': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
    outfile: join(profile, 'shell.js'),
  });
  electron = await _electron.launch({
    args: [
      join(profile, 'main.cjs'),
      '--disable-background-networking',
      '--use-mock-keychain',
      '--lang=zh-CN',
    ],
    env: {
      PATH: process.env.PATH,
      HOME: profile,
      TMPDIR: profile,
      PORTAL_DESKTOP_USER_DATA: profile,
      PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
    },
  });
  const page = await electron.firstWindow();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => {
    console.error(e.stack);
    errors.push(e.message);
  });
  const frame = () =>
    page.evaluate(
      () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
  const card = page.locator('#messages [data-slot=file-card-open]').first();
  const capture = async () => {
    await frame();
    const state = await page.evaluate(() => window.test.capture());
    return { ...state, actual: state.text ? digest(state.text) : null };
  };
  const ready = () =>
    page.waitForFunction(
      () =>
        window.test &&
        !window.test.app.chatLoading &&
        document.querySelector('#messages[aria-busy=false]'),
    );
  for (const id of [
    'switch-room',
    'stay',
    'service',
    'library',
    'switch-room-read',
    'stay-read',
    'service-read',
  ]) {
    const cold = id.endsWith('-read'),
      service = id.startsWith('service'),
      stay = id.startsWith('stay');
    if (results.length) {
      await page.evaluate((cold) => {
        localStorage.removeItem('beings:recent-home-files:fixture');
        location.hash = cold ? 'read' : 'access';
      }, cold);
      await page.reload();
    }
    await ready();
    await card.waitFor();
    await page
      .locator('#messages')
      .getByText(cold ? '源文件已变更' : 'QA-NORTH-V1')
      .first()
      .waitFor({ state: 'attached' });
    const library = id === 'library';
    const operation = library || cold ? 'read' : 'access';
    if (library) {
      await page.evaluate(() => window.test.app.toggleBeingInfo());
      await page.locator('#being-info').getByText('资料库', { exact: true }).click();
      await page.getByRole('tab', { name: '工作区', exact: true }).click();
    }
    await page.evaluate((op) => window.test.hold(op), operation);
    if (library)
      await page
        .getByRole('list', { name: '工作区文件' })
        .getByRole('button', { name: /note\.txt/ })
        .first()
        .click();
    else await card.click();
    await page.waitForFunction((op) => window.test.records.includes('blocked:' + op), operation);
    const pending = await capture();
    assert.equal(pending.room, 'room-A');
    assert.equal(pending.panels, 1);
    assert.equal(pending.text, null);
    assert.deepEqual(pending.persisted, []);
    await page.screenshot({
      path: join(out, id + '-pending.png'),
      animations: 'disabled',
      scale: 'css',
    });
    if (service) await page.evaluate(() => window.test.switchService());
    else if (!stay) await page.evaluate(() => window.test.select());
    await ready();
    if (!service && !stay)
      await page.locator('#messages').getByText('Only room B').first().waitFor();
    const switched = await capture();
    assert.equal(switched.sameHost, !service);
    assert.equal(switched.room, service || stay ? 'room-A' : 'room-B');
    await page.evaluate(() => window.test.release());
    await page.waitForFunction((op) => window.test.records.includes('released:' + op), operation);
    const allow = stay || library;
    if (allow) await page.locator('.client-file-body pre').waitFor();
    const released = await capture();
    await page.screenshot({
      path: join(out, id + '-released.png'),
      animations: 'disabled',
      scale: 'css',
    });
    await page.locator('#refresh-chat').click();
    await page.waitForFunction((n) => window.test.capture().histories > n, released.histories);
    await ready();
    const refreshed = await capture();
    await page.screenshot({
      path: join(out, id + '-refreshed.png'),
      animations: 'disabled',
      scale: 'css',
    });
    const records = await page.evaluate(() => window.test.records);
    assert(!records.includes('external'));
    const recent = allow ? [item.path] : [];
    const pass =
      [released, refreshed].every(
        (state) =>
          state.room === switched.room &&
          state.sameHost === switched.sameHost &&
          state.panels === Number(allow) &&
          state.text === (allow ? text : null) &&
          JSON.stringify(state.memory) === JSON.stringify(recent) &&
          JSON.stringify(state.persisted) === JSON.stringify(recent),
      ) && records.filter((s) => s.startsWith('recent:')).length === Number(allow);
    const record = { id, pending, switched, released, refreshed, records, pass };
    results.push(record);
    console.log(JSON.stringify(record));
  }
  assert.equal(await electron.evaluate(() => globalThis.external), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    results.filter((r) => !r.pass).map((r) => r.id),
    [],
  );
} finally {
  if (electron) {
    await writeFile(
      join(out, 'results.json'),
      JSON.stringify(
        { item, results, errors, external: await electron.evaluate(() => globalThis.external) },
        null,
        2,
      ),
    );
    await electron.close();
  }
  await rm(profile, { recursive: true, force: true });
}
