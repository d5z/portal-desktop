import assert from 'node:assert/strict';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { build as rendererBuild } from '../../scripts/renderer-build.mjs';
import { browserAssets } from './browser-assets.mjs';
import { launchDesktop } from './electron-lifecycle.mjs';

export async function launchPlanHostDesktop({ root, endpoint, hostPid, taskId, sceneId, evidence = 'test-results/plan-04', chatHistory }) {
  const assets = path.join(root, 'plan-04-window');
  await mkdir(assets, { recursive: true });
  if (chatHistory) {
    for (const file of ['loom.html', 'chat.js', 'chat.css', 'highlight.css', 'iui-runtime.html'])
      await copyFile(path.resolve('desktop/generated', file), path.join(assets, file));
  }
  const data = JSON.stringify({ root, endpoint, hostPid, taskId, sceneId, assets, chatHistory });
  const entry = path.join(assets, 'main.cjs');
  await writeFile(path.join(assets, 'preload.cjs'), `
    const {contextBridge, ipcRenderer} = require('electron');
    contextBridge.exposeInMainWorld('beings', {
      checkLocalFiles: references => ipcRenderer.invoke('plan-test:files', references),
      previewLocalFile: reference => ipcRenderer.invoke('plan-test:preview', reference),
      releaseLocalFilePreview: id => ipcRenderer.invoke('plan-test:release', id),
      onWorkChanged: callback => {
        const handler = (_event, endpoint) => callback(endpoint);
        ipcRenderer.on('plan-test:work-changed', handler);
        return () => ipcRenderer.removeListener('plan-test:work-changed', handler);
      },
    });
  `);
  await rendererBuild({
    plugins: [browserAssets()], stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client';
      import { App } from './desktop/renderer/app/page';
      import { AppModel } from './desktop/renderer/app/models/app';
      import './desktop/renderer/app/styles.scss';
      const { endpoint, taskId, sceneId, chatHistory } = ${data};
      const model = new AppModel({ platform:'darwin', sceneTasks:async()=>({endpoint,tasks:[]}), onSceneTasks:()=>()=>{},
        appearance: async theme => theme || 'light', notifications: async () => ({ supported:false, preferences:{} }),
        clientStartup: async () => ({supported:false}), browserBounds: async()=>{}, browserState: async()=>({open:false,tabs:[]}),
        onBrowser:()=>()=>{}, openBrowser:async()=>{}, copyText:async()=>{}, onWorkChanged:window.beings.onWorkChanged });
      model.start=()=>()=>{}; model.startup='ready'; model.connection='online'; model.sbsKnown=true;
      model.snapshot={settings:{endpoint,being:'Plan 04 Test',hasToken:true},portal:{phase:'connected',logs:[]},kits:[],
        chatScene:{scene_id:sceneId,scene_meta:{scene_label:'主对话'}},chatSessions:[]};
      window.plan04Theme = theme => { model.theme=theme; model.changed(); };
      window.plan04OpenRun = id => model.openWork(id);
      if (chatHistory) model.chatSource='beings://chat/?scene_id='+encodeURIComponent(sceneId)+'&revision=native-dock&history_scope='+encodeURIComponent(endpoint);
      model.openWork(taskId, !!chatHistory);
      createRoot(document.getElementById('root')).render(<App model={model}/>);
    ` }, format: 'esm', bundle: true, outfile: path.join(assets, 'work.js'), write: true, jsx: 'automatic', loader: { '.png': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
  });
  await writeFile(path.join(assets, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/work.css"><div id="root"></div><script type="module" src="/work.js"></script>');
  await build({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
    import { app, BrowserWindow, ipcMain, net, protocol } from 'electron';
    import { readFile } from 'node:fs/promises';
    import path from 'node:path';
    import { WorkNetwork } from './desktop/main/portal/work-network';
    import { publicSceneTasks } from './desktop/main/portal/subagent-tasks';
    import { readSubagentActivity } from './desktop/main/portal/subagent-activity';
    import { registerLocalProtocol } from './desktop/main/app/protocol';
    import { ChatProxy } from './desktop/main/chat/proxy';
    import { LocalFilePreviews } from './desktop/main/app/local-file-preview';
    const { root, endpoint, hostPid, sceneId, assets, chatHistory } = ${data};
    app.setPath('userData', path.join(root,'electron-profile'));
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
    app.whenReady().then(async()=>{
      const work=new WorkNetwork(()=> 'beings://desktop/',()=>({directory:root,pid:hostPid,endpoint}),(url,init)=>net.fetch(String(url),init));
      work.sceneIds=()=>[sceneId];
      work.executionIsSupervised=()=>true;
      // This Portal is started separately from, and outlives, this Electron instance.
      work.backgroundExecutionHost=()=>true;
      work.readTasks=async()=>({endpoint,subagentReady:true,tasks:publicSceneTasks(JSON.parse(await readFile(path.join(root,'state/ledger.json'),'utf8')),new Set([sceneId]))});
      work.readDetails=(_endpoint,ids)=>Promise.all(ids.map(id=>readSubagentActivity(path.join(root,'state'),id)));
      const timer=setInterval(()=>void work.collectResults().catch(()=>{}),250);
      app.on('will-quit',()=>clearInterval(timer));
      const files=new LocalFilePreviews(()=>root);
      ipcMain.handle('plan-test:files',(_event,references)=>files.available(references));
      ipcMain.handle('plan-test:preview',(_event,reference)=>files.preview(reference));
      ipcMain.handle('plan-test:release',(_event,id)=>files.release(id));
      const proxy=new ChatProxy(()=>chatHistory ? {endpoint,token:'isolated-ui-test'} : null, async url => {
        const path = new URL(url).pathname;
        if (path.endsWith('/api/history')) return Response.json({messages:chatHistory || []});
        if (path.endsWith('/api/stream/active')) return new Response(null,{status:204});
        return Response.json({being_name:'Plan Test',sbs_enabled:false});
      },{scene_id:sceneId,scene_meta:{scene_label:'主对话'}});
      registerLocalProtocol(assets,proxy,undefined,{} as any,files,undefined,undefined,undefined,()=> 'beings://desktop/',work);
      const window = new BrowserWindow({width:1280,height:900,minWidth:920,minHeight:640,webPreferences:{
        contextIsolation:true,sandbox:true,preload:path.join(assets,'preload.cjs'),
      }});
      work.onChanged = endpoint => window.webContents.send('plan-test:work-changed',endpoint);
      window.webContents.on('console-message',(_event,details)=>{ if(details.level==='error') console.error(details.message); });
      await window.loadURL('beings://desktop/');
    });
  ` }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: entry });
  const app = await launchDesktop({ args: [entry], env: {
    ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(root, 'electron-profile'), PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
  } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  try {
    await page.getByRole('region', { name: '任务详情', exact: true }).waitFor();
    const requestWork = (resource, input, method = input ? 'POST' : 'GET') => page.evaluate(async ({ endpoint, resource, input, method }) => {
      const response = await fetch('beings://desktop/api/work/' + resource, {
        method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: input && JSON.stringify(input),
      });
      return { ok: response.ok, status: response.status, data: await response.json() };
    }, { endpoint, resource, input, method });
    const request = (delegation, input) => requestWork('delegations/' + delegation, input);
    return { app, page, request, requestWork };
  } catch (error) {
    await writeFile(path.join(evidence, 'host-desktop-error.txt'), JSON.stringify({
      errors, body: await page.locator('body').innerText().catch(() => ''),
    }, null, 2));
    await app.close(); throw error;
  }
}

export async function closePlanHostDesktop(desktop) {
  const processId = desktop.app.process().pid;
  await desktop.app.close();
  assert.throws(() => process.kill(processId, 0), { code: 'ESRCH' });
  return processId;
}
