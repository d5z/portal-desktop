import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const server = spawn(process.execPath, ['tests/workspace-layout.mjs'], {
  env: { ...process.env, PORTAL_LAYOUT_PREVIEW: '1', PORTAL_LAYOUT_PORT: '0' },
  stdio: ['ignore','pipe','pipe'],
});
let browser;
try {
  const origin = await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error('Preview startup timed out')), 45000);
    let output = '';
    server.stdout.on('data', line => {
      output += line;
      const match = output.match(/Layout preview: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    server.stderr.on('data', line => process.stderr.write(line));
    server.once('exit', code => { clearTimeout(timer); reject(Error('Preview exited: '+code)); });
  });
  browser = await chromium.launch({channel:'chrome',headless:true});
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error.message));
  await page.goto(origin);
  await page.locator('#chat-frame').waitFor();
  await page.evaluate(() => {
    const mock = window.personalFixture = {account:'', session:0, calls:[], period:'7d', legacy:false,
      grant:'active', failList:false, delayed:false, listeners:new Set(), profile:null, usage:0};
    const state = () => ({authenticated:!!mock.account, authenticating:false, viewer:'closed',
      binding:'mismatch', contextVersion:mock.session+':0'});
    mock.login = name => {mock.account=name; mock.session++; for (const listener of mock.listeners) listener(state());};
    window.fixtureApp.api.home = {
      state:async () => state(),
      refresh:async () => state(), bounds:async () => {}, preview:async () => null,
      subscribe:fn => {mock.listeners.add(fn); return () => mock.listeners.delete(fn);},
      action:async name => {mock.login(name==='logout' ? '' : 'alice'); return state();},
      connectorResources:{context:async () => ({account:mock.account,session:mock.session,endpoint:'',canWriteFiles:false}), access:async () => 'local-fixture-key'},
    };
    const original = window.fetch;
    const id = 'aaaaaaaa-0000-0000-0000-000000000001';
    window.fetch = async (input, init) => {
      const url = new URL(String(input),location.href);
      if (url.protocol !== 'beings:' || !url.pathname.startsWith('/api/v1/me')) return original(input,init);
      const body = init.body && JSON.parse(init.body);
      const path = url.pathname.slice('/api/v1/me'.length);
      mock.calls.push([path, init.method, body]);
      if (!path) return Response.json({user:{id:mock.account+'-id'},username:mock.account,being:mock.profile,
        storage:{capacity_bytes:1073741824,delivery_quota:{used_bytes:mock.usage,limit_bytes:4096,checked_time:null}}});
      if (path === '/bootstrap') {mock.profile={id:'profile',being_id:'being-1',display_name:'初始名',bio:''};return Response.json(mock.profile);}
      if (path === '/being') {
        if(body.display_name === 'invalid') return Response.json({error:'invalid_profile'},{status:400});
        Object.assign(mock.profile,body); return Response.json(mock.profile);
      }
      if (path === '/connections') return mock.failList ? Response.json({error:'offline'},{status:503}) : Response.json({
        connections:[{id,provider:'github',account_id:'git-account',display_name:'GitHub 账号',status:'active',grant_status:mock.grant}]});
      if (path.endsWith('/kit-usage')) return Response.json({connection_id:id,management:'kit',legacy_action_count:1,legacy_computer_access:true,
        kits:['notes','calendar'].map((kit_id,i) => ({installation_id:String(i),kit_id,installation_status:'ready',being_enabled:true}))});
      if (path.endsWith('/grant')) {mock.grant='revoked';mock.failList=true;return Response.json({grant_status:'revoked'});}
      if (path === '/usage') {
        const period=url.searchParams.get('period');
        const owner=mock.account;
        if(mock.delayed && period === '30d') await new Promise(resolve => {mock.finish=resolve;});
        if(mock.legacy) return new Response(null,{status:404});
        const kits = owner === 'bob' ? [] : [{kit_id:owner+'-notes',total:2,failed:1,unknown:0},{kit_id:'calendar',total:1,failed:0,unknown:1}];
        return Response.json({window:{period,from:'2026-01-01',to:'2026-01-08'},kit_requests:{total:kits.length?3:0,failed:kits.length?1:0,kits},
          tokens:null,model_calls:null,user_requests:null,coverage:[]});
      }
      return new Response(null,{status:404});
    };
    window.fixtureApp.openClientSettings();
  });
  const panel = page.locator('#settings-panel-personal');
  await page.getByRole('tab',{name:'个人中心',exact:true}).click();
  const click = name => panel.getByRole('button',{name,exact:true}).click();
  await click('登录 Being Home');
  await panel.getByText('alice-id').waitFor();
  assert.equal(await page.evaluate(() => personalFixture.calls.some(([p])=>p==='/bootstrap')),false);
  await panel.getByText('0 B',{exact:true}).waitFor();
  await panel.getByText(/当前聊天的 Heart/).waitFor();
  await click('初始化 Being');
  await panel.getByLabel('显示名').fill('invalid');
  await click('保存资料'); await panel.getByText(/保存失败/).waitFor();
  await panel.getByLabel('显示名').fill('我的 Being');
  await click('保存资料'); await panel.getByText('资料已保存').waitFor();
  assert.deepEqual(await page.evaluate(()=>personalFixture.calls.filter(([p])=>p==='/being').at(-1)[2]), {display_name:'我的 Being'});
  await click('我的连接'); await click('查看授权与使用方');
  await panel.getByRole('button',{name:'管理此应用'}).nth(1).waitFor();
  assert.equal(await panel.getByRole('button',{name:'管理此应用'}).count(),2);
  await click('撤销账号级授权'); await click('取消');
  assert.equal(await page.evaluate(()=>personalFixture.grant),'active');
  await click('撤销账号级授权'); await click('确认撤销');
  await panel.getByText(/Home 已确认授权状态/).waitFor();
  await page.evaluate(()=>{personalFixture.failList=false;}); await click('重试');
  await panel.getByText(/Home 授权已撤销/).waitFor();
  await click('用量'); await panel.getByText('66.7%').waitFor(); await panel.getByText('33.3%').waitFor();
  await page.evaluate(()=>{personalFixture.legacy=true;}); await click('最近 30 天');
  await panel.getByText(/尚未提供用量接口/).waitFor();
  await page.evaluate(()=>{personalFixture.legacy=false;personalFixture.delayed=true;});
  await click('重试'); await page.waitForFunction(()=>typeof personalFixture.finish==='function');
  await click('最近 7 天'); await panel.getByText('66.7%').waitFor();
  await page.evaluate(()=>{personalFixture.finish(); personalFixture.finish=undefined;});
  await click('最近 30 天'); await page.waitForFunction(()=>typeof personalFixture.finish==='function');
  await page.evaluate(()=>{personalFixture.usage=null; personalFixture.login('bob');});
  await panel.getByText('bob-id').waitFor();
  await panel.getByText('暂无读数',{exact:true}).waitFor();
  await page.evaluate(()=>personalFixture.finish());
  await click('用量'); await panel.getByText(/没有 Home 已记录/).waitFor();
  assert.equal(await panel.getByText('alice-notes').count(),0);
  await click('退出 Home 账号'); await panel.getByRole('button',{name:'登录 Being Home'}).waitFor();
  console.log('Personal center verified through global settings.');
} finally {
  await browser?.close();
  server.kill();
}
