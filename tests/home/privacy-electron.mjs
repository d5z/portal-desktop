import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import { build } from '../../scripts/renderer-build.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'home-privacy-'));
const main = path.join(dir, 'main.cjs'),
  preload = path.join(dir, 'preload.cjs');
const credential = path.join(dir, 'home-session.json');
let app;
try {
  await writeFile(
    credential,
    JSON.stringify({
      credential: Buffer.from(
        JSON.stringify({
          version: 1,
          tokens: {
            access: 'fixture-token',
            refresh: 'fixture-refresh',
            subject: 'fixture',
            expires: Date.now() + 3600000,
            scopes: ['files:write', 'computer:write', 'account:write'],
          },
        }),
      ).toString('base64'),
    }),
  );
  await writeFile(
    path.join(dir, 'index.html'),
    '<!doctype html><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
  );
  await build({
    entryPoints: ['desktop/preload/preload.ts'],
    platform: 'node',
    bundle: true,
    external: ['electron'],
    outfile: preload,
  });
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
    import {createRoot} from 'react-dom/client';
    import {CloudData} from './desktop/renderer/home/components/cloud-data';
    import {BeingComputer} from './desktop/renderer/home/components/being-computer';
    import {BeingLibrary} from './desktop/renderer/home/components/home-library';
    import './desktop/renderer/app/styles.scss';
    const api=window.beings.home,root=createRoot(document.getElementById('root'));
    window.showTab=tab=>root.render(<aside id="being-info" className="being-info" style={{width:320,height:'100vh'}}>
      {tab==='manage'?<section className="being-privacy-panel"><div className="being-privacy-content"><CloudData api={api}/></div></section>:
      tab.startsWith('files')?<div hidden={tab!=='files'}><BeingLibrary active={tab==='files'} api={api} onConnect={()=>{}}/></div>:<BeingComputer active name="Fixture" context="test" api={api}/>}
    </aside>);
    window.showTab('manage');
  `,
    },
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    outfile: path.join(dir, 'fixture.js'),
  });
  await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'ts',
      contents: `
    import {app,BrowserWindow,ipcMain,protocol} from 'electron';
    import {registerLocalProtocol} from './desktop/main/app/protocol';
    import {HomeClient} from './desktop/main/home/client';
    import {HomeService} from './desktop/main/home/service';
    import {HomePrivacy} from './desktop/main/home/privacy';
    import {HomeFiles} from './desktop/main/home/files';
    import {ConnectorNetwork} from './desktop/main/home/network';
    import {registerHomeIpc} from './desktop/main/home/ipc';
    import {parseConnection} from './desktop/main/chat/connection';
    const directory=${JSON.stringify(dir)};
    app.setPath('userData',directory);
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
    app.whenReady().then(async()=>{
      const window=new BrowserWindow({width:600,height:820,webPreferences:{preload:${JSON.stringify(preload)},sandbox:true,contextIsolation:true,nodeIntegration:false}});
      const f=globalThis.fixture={revision:crypto.randomUUID(),computer:'enabled',filesystem:'enabled',entries:[{name:'a #.txt',path:'a #.txt',type:'file',size:5},{name:'folder',path:'folder',type:'directory',size:0}],writes:[],clearing:false};
      const fileDeleted=new Promise(resolve=>{f.finishDelete=resolve});
      if(process.env.FIXTURE_FS_TASK)f.filesystem='closing';
      const fail=(error,status)=>new Response(JSON.stringify({error}),{status,headers:{'Content-Type':'application/problem+json'}});
      const client=new HomeClient(directory,{isEncryptionAvailable:()=>true,encryptString:value=>Buffer.from(value),decryptString:value=>value.toString()},async()=>{},async(url,init)=>{
        const {pathname:p,searchParams:q}=new URL(url);
        if(init.headers.Authorization!=='Bearer fixture-token')throw Error('unexpected auth');
        const actions=f.filesystem==='closed'?['reopen_filesystem']:f.filesystem==='closing'?[]:[f.computer==='enabled'?'close_computer':'reopen_computer','close_filesystem'];
        if(p==='/v1/me/eligibility')return Response.json({state:'active',can_redeem:false});
        if(p==='/v1/me/onboarding')return Response.json({status:'ready',being_id:'being'});
        if(p==='/v1/me/first-use')return Response.json({being_id:'being',version:'1',requires_read:false});
        if(p==='/v1/me')return Response.json({user:{id:'fixture'},username:'fixture',being:{id:'p',being_id:'being'},computer_enabled:true,files_enabled:true,storage_enabled:true,storage:{status:'ready'},lifecycle:{revision:f.revision,computer:f.computer,filesystem:f.filesystem,allowed_actions:actions,impacts:actions.map(action=>({action,will_close:action==='close_filesystem'?['computer','filesystem']:action==='close_computer'?['computer']:[],will_keep:['account','being','heart','external_grants','backups'],will_erase:action==='close_filesystem'?['private_home','work','workspace','browser_profile']:action==='close_computer'?['browser_profile']:[],irreversible:action.startsWith('close')})),operation:f.fsTask||null}});
        if(p==='/v1/me/heart')return Response.json({configured:true,heart_being_id:'willow',origin:'https://heart.example'});
        if(p==='/v1/me/computer')return Response.json({id:'pc',being_profile_id:'p',status:f.running?'running':'stopped',generation:1,browser_reset_pending:f.clearing});
        if(p==='/v1/me/computer/desktop-ticket')return Response.json({ticket:'fixture',connect_url:'/desktop/connect?ticket=fixture',expires_at:new Date(Date.now()+60000).toISOString()});
        if(p==='/v1/me/computer/browser')return Response.json({ready:!f.clearing});
        if(p==='/v1/me/files')return Response.json({entries:f.entries});
        if(p.startsWith('/v1/me/computer/operations/'))return Response.json({id:f.pcTask.id,status:'succeeded',error_code:null});
        if(init.method==='DELETE'){
          f.writes.push([p,q.get('path'),q.get('recursive'),init.body]);
          if(q.get('recursive')==='false')return fail('directory_not_empty',409);
          f.entries=f.entries.filter(entry=>entry.path!==q.get('path'));
          if(p.endsWith('/content')){
            await fileDeleted;
            return new Response(null,{status:204});
          }
          return Response.json({deleted_count:1,usage_refreshed:false});
        }
        const body=JSON.parse(init.body);
        f.writes.push([p,init.headers['Idempotency-Key'],Object.keys(body)]);
        if(p.endsWith('/reset')){f.clearing=!f.running;return Response.json({status:f.running?'cleared':'scheduled'})}
        if(p.endsWith('/filesystem/close')&&body.current_password!=='fixture-pass')return fail('verification_failed',403);
        if(body.revision!==f.revision||!body.confirmed)return fail('stale_revision',409);
        const [, , ,resource,verb]=p.split('/');
        const pc=resource==='computer';
        const task={id:crypto.randomUUID(),action:verb+'_'+resource,phase:'drain',status:'pending',error_code:null};
        f.revision=crypto.randomUUID();
        f[resource]=verb==='reopen'?'enabled':pc?'closed':'closing';
        if(pc)f.pcTask=task;
        else f.fsTask={...task,status:verb==='reopen'?'succeeded':'pending'};
        return Response.json(task,{status:202,headers:{Location:pc?'/v1/me/computer/operations/'+task.id:'/v1/me'}});
      });
      await client.load();
      const viewer={close(){home.update({viewer:'closed'})},open(){home.update({viewer:'page'})},preview:async()=>null,setBounds(){}};
      const home=new HomeService(client,viewer,()=>parseConnection('https://heart.example/willow/?token=fixture'),state=>window.webContents.send('beings:home-state',state));
      const network=new ConnectorNetwork(()=> 'beings://desktop/');
      const privacy=new HomePrivacy(client,home);
      network.privacy=req=>privacy.handle(req);
      registerLocalProtocol(directory,{}, {connectors:network});
      const files=new HomeFiles(client,home,{});
      registerHomeIpc((channel,callback)=>ipcMain.handle(channel,(_event,...args)=>callback(...args)),home,viewer,files,{},network);
      await window.loadURL('beings://desktop/');
    });
    app.on('window-all-closed',()=>app.quit());
  `,
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: main,
  });
  const launch = (task = '') =>
    launchDesktop({
      executablePath: electronPath,
      args: [main],
      env: {
        ...process.env,
        FIXTURE_FS_TASK: task,
        PORTAL_DESKTOP_USER_DATA: dir,
        PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
      },
    });
  app = await launch();
  let page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  page.on('pageerror', (error) => console.error(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const openTab = (tab) => page.evaluate((tab) => window.showTab(tab), tab);
  const writes = () => app.evaluate(() => globalThis.fixture.writes);
  await button('注销云电脑').waitFor();
  await button('注销云电脑').click();
  await app.evaluate(() => {
    globalThis.fixture.revision = crypto.randomUUID();
  });
  await button('确认注销云电脑').click();
  await page
    .getByText(/资源状态已变化/)
    .first()
    .waitFor();
  assert.deepEqual(await writes(), []);
  await openTab('files');
  await page.getByRole('tab', { name: '工作区' }).click();
  for (const name of ['a #.txt', 'folder']) {
    const deletion = page.waitForResponse((response) => response.request().method() === 'DELETE');
    if (name === 'folder') {
      await page.getByText(name, { exact: true }).first().hover();
      await button('folder的操作').click();
    } else await page.getByText(name, { exact: true }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '永久删除' }).click();
    await button('永久删除').click();
    if (name !== 'folder') {
      await openTab('files-hidden');
      await page.getByRole('tab', { name: '工作区' }).waitFor({ state: 'hidden' });
      await app.evaluate(() => globalThis.fixture.finishDelete());
    }
    assert.equal((await deletion).status(), name === 'folder' ? 409 : 204);
    if (name === 'folder') {
      await page.getByText(/文件夹非空/).waitFor();
      await button('永久删除').click();
    }
    await page.getByText(name, { exact: true }).first().waitFor({ state: 'detached' });
    await openTab('files');
    await page.getByRole('status').filter({ hasText: /已删除 1 项/ }).waitFor();
  }
  assert.deepEqual(
    (await writes()).map((row) => row.slice(0, 3)),
    [
      ['/v1/me/files/content', 'a #.txt', null],
      ['/v1/me/files/directories', 'folder', 'false'],
      ['/v1/me/files/directories', 'folder', 'true'],
    ],
  );
  await openTab('computer');
  await button('云电脑更多操作').click();
  await button('清除浏览器数据').click();
  await page.getByRole('dialog').getByRole('button', { name: '清除浏览器数据' }).click();
  await page.getByText(/已预约清理/).waitFor();
  assert(await button('唤醒').isEnabled());
  await app.evaluate(() => {
    globalThis.fixture.running = true;
    globalThis.fixture.clearing = false;
  });
  await button('刷新电脑状态').click();
  await button('打开浏览器').waitFor();
  await button('云电脑更多操作').click();
  await button('清除浏览器数据').click();
  await page.getByRole('dialog').getByRole('button', { name: '清除浏览器数据' }).click();
  const cleared = page.getByText('已清除浏览器数据', { exact: true });
  await cleared.waitFor();
  await cleared.waitFor({ state: 'hidden', timeout: 4500 });
  await button('打开浏览器').click();
  await button('放大展示云端浏览器').waitFor();
  assert.equal(await cleared.count(), 0);
  assert.equal((await writes()).filter(([path]) => path.endsWith('/reset')).length, 2);
  await openTab('manage');
  for (const title of ['注销云电脑', '重开云电脑']) {
    await button(title).click();
    assert.equal(await page.locator('input[type=password]').count(), 0);
    const accepted = page.waitForResponse((r) => r.status() === 202);
    await button('确认' + title).click();
    assert.match((await accepted).headers().location, /computer\/operations/);
  }
  await button('注销文件系统').click();
  const field = page.getByLabel('当前 Home 密码'),
    confirm = button('确认注销文件系统');
  assert(await confirm.isDisabled());
  assert(
    await page.locator('.being-privacy-content').evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  if (process.env.HOME_PRIVACY_SCREENSHOT)
    await page.locator('#being-info').screenshot({ path: process.env.HOME_PRIVACY_SCREENSHOT });
  await field.fill('wrong');
  const rejected = page.waitForResponse((r) => r.status() === 403);
  await confirm.click();
  const response = await rejected;
  assert.equal(response.headers()['content-type'], 'application/problem+json');
  assert.deepEqual(await response.json(), { error: 'verification_failed' });
  await page.getByText(/密码验证失败/).waitFor();
  assert.equal(await field.inputValue(), '');
  await field.fill('fixture-pass');
  // Fail the real atomic receipt write while Home accepts the operation.
  await mkdir(credential + '.tmp');
  const accepted = page.waitForResponse(r => r.url().endsWith('/filesystem/close'));
  await confirm.click();
  const receipt = await accepted;
  assert.equal(receipt.status(), 202);
  assert.equal(receipt.headers().location, '/v1/me');
  const warning = page.getByText(/回执暂未保存到本机/);
  await warning.waitFor();
  await page.getByText((await receipt.json()).id, {exact: true}).waitFor();
  const writesBeforeRetry = await writes();
  await rm(credential + '.tmp', {recursive: true});
  await button('刷新状态').click();
  await warning.waitFor({state: 'hidden'});
  assert.deepEqual(await writes(), writesBeforeRetry);
  await page.getByText('注销中', { exact: true }).waitFor();
  assert.equal(await button('重开文件系统').count(), 0);
  const saved = JSON.parse(
    Buffer.from(JSON.parse(await readFile(credential, 'utf8')).credential, 'base64').toString(),
  );
  assert.equal(saved.resource.progress.action, 'close_filesystem');
  assert(!JSON.stringify(saved).includes('fixture-pass'));
  await assert.rejects(page.evaluate(() => window.beings.home.files.list('')));
  const beforeRestart = await writes();
  await app.close();
  app = await launch(saved.resource.progress.id);
  page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  await page.getByText(saved.resource.progress.id, { exact: true }).waitFor();
  assert.deepEqual(await writes(), []);
  await app.evaluate(({}, task) => {
    const f = globalThis.fixture;
    f.filesystem = f.computer = 'closed';
    f.fsTask = { ...task, status: 'succeeded' };
  }, saved.resource.progress);
  await button('刷新状态').click();
  await button('重开文件系统').click();
  await button('确认重开文件系统').click();
  await button('重开云电脑').waitFor();
  const keys = [...beforeRestart, ...(await writes())].slice(3).map((row) => row[1]);
  assert.equal(keys.length, 7);
  assert(keys.every((key) => key?.length === 36));
  assert.equal(new Set(keys).size, keys.length);
  console.log(
    'PASS Home privacy: real renderer, preload, protocol and HomeClient with isolated mock Home and keychain.',
  );
} finally {
  if (app) await app.close();
  await rm(dir, { recursive: true, force: true });
}
