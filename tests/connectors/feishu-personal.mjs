// Isolated UI test using both resource adapters. All requests and browser launches are simulated.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { FeishuDetail } from './desktop/renderer/connectors/components/feishu-detail';
      import { homeConnectorResources } from './desktop/renderer/shared/services/home-connector-resources';
      import { createFeishuClient } from './web/feishu';


      const root = createRoot(document.querySelector('main'));
      const context = { endpoint: 'fixture', account: 'user', session: 1 };
      const portal = { api: location.origin + '/', clientId: 'fixture' };
      const connection = { endpoint: 'fixture', beingId: 'chat', portalAccount: { portal, user: 'user' } };
      const client = window.desktop
        ? {
            resources: homeConnectorResources({context: async () => context, access: async () => 'fixture'}),
            api: {},
            openBrowser: async url => window.links.push(url),
          }
        : createFeishuClient(connection, 'user', 'profile', 1, new AbortController().signal);
      window.show = () => root.render(<FeishuDetail kit={{name:'Feishu Bot'}} {...client} />);
      window.leave = () => root.render(null);
      const reply = data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
      window.fetch = async (url, init) => {
        // Chrome does not register the custom scheme as standard like Electron does.
        const path = new URL(String(url).replace('beings://desktop','https://fixture.test')).pathname;
        if (path === '/v1/me') return reply({user:{id:'user'}, being:{id:'profile', being_id:'chat'}});
        if(path==='/v1/me/feishu-bot')return reply({being_id:'bot',state:'not_connected',previously_connected:true});
        const local=path.endsWith('-local');
        if(!path.startsWith('/v1/me/feishu-cli')||(local&&!window.desktop))throw Error('Unexpected route '+path);
        const state=local?window.native:window.cloud;
        const data=init.body?JSON.parse(init.body):null;
        if(data){
          if(data.binding!==state.binding ||data.expected_being_id!=='bot')throw Error('Bad identity');
          const action=data.action;
          if(action.turn_online && window.offline) throw Error("unavailable");
          if(action.turn_online && (local || window.native.state!=='connected' ||
            action.turn_online.connection_id!==window.native.connection_id ||
            Object.keys(action.turn_online).join()!=='connection_id'))throw Error('Bad presence');
          window.writes.push({local,name:Object.keys(action)[0]});
          if(action.create) {
            state.state='creating'; state.verification_url='https://open.feishu.cn/page/launcher?user_code=fixture';
            state.connection_id='10000000-0000-4000-8000-000000000000';
          }
          if(action.disconnect) {
            state.state='not_connected';state.verification_url=null;state.connection_id=null;state.app_id=null;
          }
          if(action.begin||action.authorize||action.reuse_bot){
            if(action.reuse_bot && (local || action.reuse_bot.app_id!==state.bot_app_id || action.reuse_bot.channel_id!==state.bot_channel_id)) throw Error('wrong bot');
            if(action.begin)state.app_id=local?'cli_localtest':'cli_cloudtest';
            state.state='pending';
            state.verification_url='https://accounts.feishu.cn/activate';
            state.connection_id='10000000-0000-4000-8000-000000000000';
          }
          if(action.poll && state.state==='creating'){
            state.state='app_ready';state.verification_url=null;state.app_id='cli_created';
          }else if(action.poll){
            state.state='connected';state.verification_url=null;state.account=local?'Local user':'Cloud user';
          }
          if(action.run?.arguments.tool==='create_event'){
            window.eventIds.push(action.run.operation_id);
            if(window.eventIds.length===1)throw Error('Lost response');
          }
          if(action.run) return reply({...state,result:{channel:local?'native':'cloud'}});
          if(action.claim)state.pending[0].arguments=null;
          if(action.share){
            state.pending=[];
            return reply({...state,result:{receipt:'fixture-receipt'}});
          }
        }
        return reply(state);
      };
      const base={being_id:'bot',binding:'a'.repeat(64),interval:2,enabled:['list_chats','create_event'],state:'not_connected',pending:[]};
      window.cloud={...base,bot_app_id:'cli_bot',bot_channel_id:'30000000-0000-4000-8000-000000000000',pending:[{request_id:'20000000-0000-4000-8000-000000000000',arguments:{tool:'list_chats'}}]};
      window.native={...base};
      window.show();
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
});

const browser = await chromium.launch({
  channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chromium',
});
try {
  for (const desktop of [true, false]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('https://fixture.test/', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main></main>' }),
    );
    await page.goto('https://fixture.test/');
    const set = (fields) =>
      page.evaluate((values) => {
        Object.assign(window, values);
      }, fields);
    await set({ desktop });
    await page.evaluate(() => {
      window.writes = [];
      window.eventIds = [];
      window.links = [];
      window.tabs = 0;
      window.prompts = 0;
      window.addEventListener('being-reauthenticate', () => window.prompts++);
      window.open = () => {
        window.tabs++;
        return {
          location: { replace: (url) => window.links.push(url) },
          close: () => window.tabs--,
        };
      };
    });
    await page.addScriptTag({ content: outputFiles[0].text });
    const button = (name) => page.getByRole('button', { name });

    const personal = page.getByRole('tab', { name: /Personal account|我的飞书账号/ });
    await page.getByText(/Your bot is disconnected|机器人已断开/).waitFor();
    await page.getByRole('tab', { name: /^Bot$|^飞书机器人$/ }).press('ArrowRight');
    await personal.waitFor();
    assert.equal(await personal.getAttribute('aria-selected'), 'true');
    const native = page.getByRole('radio', { name: /On this computer|本地连接/ });
    const cloud = page.getByRole('radio', { name: /Managed by Home|云端托管/ });
    const hint = page.getByText(/Use the desktop app|请使用桌面客户端/);
    assert.equal(await cloud.getAttribute('aria-checked'), 'true');
    assert.equal(await native.isVisible(), true);
    assert.equal(await native.isDisabled(), !desktop);
    assert.equal(await hint.count(), desktop ? 0 : 1);
    if (!desktop) {
      assert.equal(await hint.isVisible(), true);
      assert.equal(await native.getAttribute('aria-describedby'), await hint.getAttribute('id'));
      await native.evaluate((button) => button.click());
      assert.equal(await cloud.getAttribute('aria-checked'), 'true');
      await page.evaluate(() => {
        window.originalOpen = window.open;
        window.open = () => null;
      });
      await button(/Create a Feishu app|创建飞书应用/).click();
      await page.getByRole('alert').waitFor();
      assert.equal(await page.evaluate(() => window.writes.length), 0);
      await page.evaluate(() => {
        window.open = window.originalOpen;
      });
    }
    const authorize = async (local) => {
      await button(/Create a Feishu app|创建飞书应用/).waitFor();
      assert.equal(await page.locator('input[name=secret]').count(), 0);
      const checkTemplate = async () => {
        await button(/Copy permission template|复制权限模板/).waitFor();
        assert.equal(await page.locator('pre,details').count(), 0);
      };
      await checkTemplate();
      const reuse = button(/Use bot credentials|复用机器人凭据/);
      assert.equal(await reuse.count(), local ? 0 : 1);
      const cancel = async () => {
        await button(/Cancel connection|取消接入/).click();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: /Cancel connection|取消接入/ })
          .click();
        await button(/Create a Feishu app|创建飞书应用/).waitFor();
      };
      if (!local) {
        await reuse.click();
        await button(/Continue in Feishu|继续飞书授权/).waitFor();
        await cancel();
      }
      await button(/Create a Feishu app|创建飞书应用/).click();
      await button(/Continue creating the app|继续创建飞书应用/).click();
      await page.waitForFunction(() => window.links.at(-1)?.includes('page/launcher'));
      await button(/Authorize in Feishu|前往飞书授权/).click();
      assert.equal(
        await page.evaluate(
          (loc) => window.writes.filter((x) => x.name === 'create' && loc === x.local).length,
          local,
        ),
        1,
      );
      await cancel();
      await page.evaluate(() => {
        window.writes = [];
      });
      await button(/Connect an existing app|接入已有应用/).click();
      await checkTemplate();
      await page.locator('input[name=app]').fill('cli_fixture');
      await page.locator('input[name=secret]').fill('synthetic-secret');
      await button(/Authorize in Feishu|前往飞书授权/).click();
      await button(/Continue in Feishu|继续飞书授权/).click();
      await page.getByText(local ? 'Local user' : 'Cloud user', { exact: true }).waitFor();
      assert.equal(
        await page.evaluate(
          () => window.writes.filter((x) => x.name === 'turn_online' && !x.local).length,
        ),
        local ? 1 : 0,
      );
      assert.equal(
        await page.evaluate(
          (local) => window.writes.filter((x) => x.name === 'begin' && x.local === local).length,
          local,
        ),
        1,
      );
    };
    await authorize(false);
    await page.getByText(/Personal authorization enables tools only|个人授权仅用于调用工具/).waitFor();
    const run = button(/Run as me|以我的身份执行/);
    const checkConnected = async (local = false) => {
      await page
        .getByText(
          local
            ? /Credentials stay on this computer|凭据仅保存在这台电脑，由本机续期。使用时需要桌面客户端在线。/
            : /Home encrypts the credentials|Home 加密保存凭据，使用工具时自动续期。电脑离线也能从 Web 操作。/,
        )
        .waitFor();
      assert.equal(await run.count(), 0);
      assert.equal(await page.locator('select,[name=calendar],pre').count(), 0);
      assert.equal(await page.getByRole('switch').count(), 0);
      await button(/Feishu permissions|管理飞书应用权限/).click();
      await page.waitForFunction(
        (name) => window.links.at(-1) === 'https://open.feishu.cn/app/' + name + '/auth',
        local ? 'cli_localtest' : 'cli_cloudtest',
      );
      assert.equal(await page.locator('details').count(), 0);
      assert.equal(await page.getByText(/\d+\s*\/\s*\d+/).count(), 0);
      assert.equal(await page.getByRole('switch').count(), 0);
    };
    await checkConnected();
    if (desktop) {
      await native.click();
      assert.equal(await native.getAttribute('aria-checked'), 'true');
      await authorize(true);
      await checkConnected(true);
      await page.evaluate(() => {
        window.offline = true;
      });
      await cloud.click();
      await page.getByText('Cloud user', { exact: true }).waitFor();
      await native.click();
      await page.getByText('Local user', { exact: true }).waitFor();
      await page.evaluate(() => {
        window.offline = false;
      });
      await cloud.click();
      await page.getByText('Cloud user', { exact: true }).waitFor();
    }
    await page.getByRole('tab', { name: /^Bot$|^飞书机器人$/ }).click();
    await button(/创建飞书应用|Create a Feishu app/).waitFor();
    assert.deepEqual(errors, []);
    console.log(desktop ? 'Desktop' : 'Web', 'personal Feishu flow passed');
    await page.close();
  }
} finally {
  await browser.close();
}
