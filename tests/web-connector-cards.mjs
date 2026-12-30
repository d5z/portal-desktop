// Standalone browser fixture. No Home account, application server or OAuth is used.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';

const entry = await readFile('web/chat.tsx', 'utf8');
assert.equal(entry.match(/<ChatApp\b/g)?.length, 1);
assert.match(
  entry,
  /<WebConnectorSession\b[^]*?<ConnectorCardRenderer.Provider[^]*?<ChatApp\b[^]*?<\/ConnectorCardRenderer.Provider>[^]*?<\/WebConnectorSession>/,
);

const release = '11111111-2222-4333-a444-555555555555';
const home = 'https://dev.beings.town/being-home/';
const base = 'https://web.example/being-web/';
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { WebConnectorSession, WebConnectorCard } from './web/connector-cards';
      import { portalConnection } from './web/portal';
      import { readFile } from './web/home';
      import { appMethods } from './web/app-routes';
      import { webConnectorCards } from './web/connector-replies';
      import { createChatTransport } from './desktop/renderer/chat/runtime/transport';
      import { connectorCards } from './desktop/renderer/chat/models/connector-cards';
      import { connectorToolResults, connectorInstallReply } from './desktop/shared/chat/connectors';
      const connection = portalConnection({base: '${base}', home: '${home}', api:'${home}',clientId:'web-test'}, 'user',
        {stage:'ready', being:'being', name:'Display Name'}, () => {});
      const payload = { _connector_action_v1: {kind: 'connect', reference: 'being-home-dev/${release}'} };
      const text = ['\x60\x60\x60json', JSON.stringify(payload), '\x60\x60\x60'].join('\\n');
      const scene = {sceneId:'a', strict:true};
      const reply = {...scene, id:'reply',kind:'message',role:'being',text};
      const actions = connectorToolResults(['kit_market_search'], [{items:[payload]}], []);
      const run = {...scene, kind:'run',id:'run', end:1,entries:[{connectorActions:actions}]};
      const cards = items => webConnectorCards(items, scene).cards.get('reply');
      const intro = 'Found **GitHub Connector v1.2.0**. Please connect.';
      const mixed = intro+'\\n\\n'+JSON.stringify(payload);
      window.checkReplies = () => {
        const inspect = (value,props={}) => {
          const model = webConnectorCards([{...reply,text:value,...props}],scene);
          return [model.cards.get('reply')?.size ?? 0,model.bodies.get('reply') ?? null];
        };
        return {
          desktopMixed: connectorCards([{...reply,text:mixed}],scene).size,
          desktopTool: connectorCards([run,{...reply,text:mixed}],scene).get('reply').size,
          desktopStandalone: connectorCards([reply],scene).get('reply').size,
          plain: inspect(mixed),
          fenced: inspect(intro+'\\r\\n\\r\\n'+text),
          only: inspect(text),
          duplicate: cards([run,{...reply,text:mixed}]).size,
          partial: inspect(mixed,{persistedFrom:'partial'}),
          user: inspect(mixed,{role:'user'}),
          wrongHome: inspect(mixed.replace('being-home-dev/','being-home/')),
          incomplete: inspect(mixed.slice(0,-2)),
          extra: inspect(mixed+'\\nMore text'),
          example: inspect('Example: '+JSON.stringify(payload)),
          foreignScene: inspect(mixed,{sceneId:'b'}),
          pending: inspect(mixed,{streaming:true}),
          badKind: inspect(mixed.replace('"connect"','"enable_tool"')),
          saved: inspect(mixed,{connectorRecords:[{kind:'connect',key:'connect:${release}',status:'cancelled'}]}),
        };
      };
      window.checkGuide = async () => {
        const transport = createChatTransport(
          {params:new URLSearchParams(),soul:{},currentScene:scene},
          {connection},new AbortController().signal,{});
        for (const hint of ['', 'existing', 'existing', 'a'.repeat(900)]) {
          const body = JSON.stringify({message:'hello',...transport.browserScenePayload(scene,hint)});
          await transport.sendRequest({method:'POST',body,signal:new AbortController().signal},false,()=>{});
        }
      };
      const entries = [...cards([{...reply,text:mixed}])].map(([key,value]) => ({key,...value}));
      window.verify = () => [
        actions.length, entries.length, cards([run,reply]).size,
        cards([run,{...reply,text:'Gmail'}]).size,
        !cards([{...reply,streaming:true}]), !cards([{...reply,sceneId:'b'}]),
        !cards([{...reply,role:'user'}]), !connectorInstallReply('example\\n'+text),
        !connectorInstallReply(text.replace('being-home-dev','being-home')),
        !connectorInstallReply(text.replace('"connect"','"reauthorize"')),
        !connectorInstallReply(text.replace('"connect"','"enable_tool"')),
        !connectorInstallReply(text.slice(0,-5)),
        appMethods('/v1/me/kit-installations/id/connector-tools/enable-all').join(),
        appMethods('/v1/me/kit-connector-enables/id/confirm').join(),
        appMethods('/v1/me/kit-connector-enables/id/cancel').length,
      ];
      window.preview = async () => new TextDecoder().decode((await readFile(connection,'example.txt',new AbortController().signal)).bytes);
      createRoot(document.getElementById('root')).render(
        <WebConnectorSession connection={connection}>
          <WebConnectorCard bridge={{subscribeConnectorCards:()=>()=>{}}} entries={entries} onCancel={()=>{}} onRecord={()=>{}} />
        </WebConnectorSession>);
    `,
  },
  define: { PORTAL_DESKTOP_HOME_DEV: 'true', 'process.env.NODE_ENV': '"production"' },
  loader: { '.scss': 'empty', '.svg': 'text' },
  jsx: 'automatic',
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(4000);
  let being = 'other';
  const requests = [];
  let adopted = true;
  let authorized = false;
  let advances = 0;
  const account = {
    id: 'gmail', auth_type: 'oauth2', status: 'active', usable: true,
    grant_revoked: false, installation_ids: ['inst'],
  };
  let reconnectResult;
  let connector = { methods: [{ method: 'api_key', fields: [] }], accounts: [] };
  const oauth = 'https://login.example/authorize?client_id=fixture';
  const sends = [];
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (req.url() === base)
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    if (req.method() === 'OPTIONS')
      return route.fulfill({
        headers: {
          'Access-Control-Allow-Origin': new URL(base).origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': 'X-Being-Web-Client, X-Being-Expected-User, Content-Type',
        },
      });
    const path = req.url().slice((home + 'v1/me').length);
    if (path === '/heart/chat/api/chat/stream') {
      sends.push(req.postDataJSON());
      return route.fulfill({
        headers: {
          'Access-Control-Allow-Origin': new URL(base).origin,
          'Access-Control-Allow-Credentials': 'true',
        },
        json: {},
      });
    }
    requests.push([
      req.method(),
      path,
      req.headers()['x-being-expected-user'],
      req.headers()['x-being-web-client'],
    ]);
    const headers = {
      'Access-Control-Allow-Origin': new URL(base).origin,
      'Access-Control-Allow-Credentials': 'true',
    };
    if (!path)
      return route.fulfill({
        headers,
        json: { user: { id: 'user' }, being: { id: 'profile', being_id: being } },
      });
    if (path === '/kit-releases/' + release + '/connector-preview') {
      assert.deepEqual(req.postDataJSON(), {method:'oauth2'});
      return route.fulfill({headers,json:{id:'intent',requires_adoption:adopted,expires_at:new Date(Date.now()+60000).toISOString()}});
    }
    if (path.startsWith('/kit-connector-enables/intent')) {
      if(path.endsWith('/confirm')) assert.deepEqual(req.postDataJSON(),{adopt:false});
      if (reconnectResult) {
        if (reconnectResult === 'success') account.grant_revoked = false;
        const status = reconnectResult === 'pending' ? 'preparing'
          : reconnectResult === 'reject' ? 'failed'
          : reconnectResult === 'cancelled' ? 'cancelled' : 'ready';
        return route.fulfill({ headers, json: { id: 'intent', release_id: release, status } });
      }
      if (path.endsWith('/advance')) {
        authorized = ++advances === 2;
        if (authorized) connector.accounts = [account];
      }
      return route.fulfill({headers,json:{id:'intent',release_id:release,status:authorized?'ready':'awaiting_account',authorization_url:oauth}});
    }
    if(path === '/kit-installations/inst') return route.fulfill({headers,json:{status:'ready',desired_state:'enabled'}});
    if (path === '/app-catalog/' + release)
      return route.fulfill({
        headers,
        json: {
          kind: 'cloud_connector',
          app: { release_id: release, availability: 'listed', name: 'Gmail', installation_ids: authorized ? ['inst'] : [] },
          connector,
        },
      });
    if (path === '/files/content?path=example.txt')
      return route.fulfill({ headers, body: 'preview' });
    return route.abort();
  });
  await page.goto(base);
  await page.evaluate(() => {
    const interval = window.setInterval.bind(window);
    window.setInterval = (fn, delay, ...args) => {
      if (delay === 60_000) window.checkVisibleCard = fn;
      return interval(fn, delay, ...args);
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => window.verify()), [
    1,
    1,
    1,
    1,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    'POST',
    'POST',
    0,
  ]);
  const intro = 'Found **GitHub Connector v1.2.0**. Please connect.';
  assert.deepEqual(await page.evaluate(() => window.checkReplies()), {
    plain: [1, intro],
    fenced: [1, intro],
    only: [1, ''],
    duplicate: 1,
    partial: [0, null],
    user: [0, null],
    wrongHome: [0, null],
    incomplete: [0, null],
    extra: [0, null],
    example: [0, null],
    foreignScene: [0, null],
    pending: [0, null],
    badKind: [0, null],
    saved: [1, intro],
    desktopMixed: 0,
    desktopTool: 1,
    desktopStandalone: 1,
  });
  await page.evaluate(() => window.checkGuide());
  const hint = '应用工具 being-home-dev kit_search_tools。连接或授权请点卡片，无卡去「设置 → 应用」。勿提 Home、管理链接及参数。';
  assert.deepEqual(
    sends.map((send) => send.scene_meta.guide),
    [hint, hint + '\nexisting', undefined, 'a'.repeat(900)],
  );
  assert.ok(sends.every((send) => send.message === 'hello'));
  const card = page.locator('.chat-connector-card');
  await card.locator('button').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(await card.locator('[data-primary]').count(), 0);
  being = 'being';
  await card.locator('button').click();
  await card.getByText('Gmail', { exact: true }).waitFor();
  await card.getByText(/应用设置|app settings/i).waitFor();
  assert.equal(await card.locator('[data-primary]').count(), 0);
  assert.ok(!requests.some(([method]) => method === 'POST'));
  connector = { methods: [{ method: 'oauth2', fields: [] }], accounts: [] };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await card.locator('[data-primary]:enabled').waitFor();
  // Capture the outbound navigation without opening a real Home authorization transaction.
  await page.evaluate(() => {
    window.open = () => ({
      document: (window.popupDocument = document.implementation.createHTMLDocument()),
      closed: false,
      location: {
        replace(url) {
          window.destination = url;
        },
      },
      close() { window.popupClosed = true; },
    });
  });
  await card.locator('[data-primary]').click();
  await page.waitForFunction(() => window.popupClosed);
  assert.match(
    await page.evaluate(() => window.popupDocument.querySelector('[role=status]').textContent),
    /正在准备授权|Preparing authorization/,
  );
  assert.equal(await page.evaluate(() => window.destination), undefined);
  assert.ok(!requests.some(([,path])=>path.endsWith('/confirm')));
  adopted=false;
  await card.locator('button').click();
  for (const result of ['cancelled', 'reject']) {
    reconnectResult = 'pending';
    await card.locator('[data-primary]:enabled').click();
    await card.getByText(/正在等待授权|Waiting for authorization/).waitFor();
    reconnectResult = result;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await card.getByText(result === 'cancelled' ? /连接已取消|Connection cancelled/ : /连接失败|Could not connect/).waitFor();
  }
  reconnectResult = undefined;
  const beforeSuccess = requests.length;
  await card.locator('[data-primary]').click();
  await page.waitForFunction(() => window.destination);
  assert.equal(await page.evaluate(() => window.destination), oauth);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await card.locator('[data-ready=true]').waitFor({ timeout: 10000 });
  assert.deepEqual(requests.slice(beforeSuccess).filter(([method])=>method==='POST').map(([,path])=>path),[
    '/kit-releases/'+release+'/connector-preview',
    '/kit-connector-enables/intent/confirm',
    '/kit-connector-enables/intent/advance',
    '/kit-connector-enables/intent/advance',
  ]);
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const reconnect = card.getByRole('button', { name: /重新连接|^Reconnect$/i });
  const ready = card.locator('[data-ready=true]');
  const beforeRefresh = requests.length;
  connector.accounts = [];
  await refresh();
  await reconnect.waitFor();
  assert.equal(await ready.count(), 0);
  connector.accounts = [account];
  await refresh();
  await ready.waitFor();
  for (const invalid of [{ usable: false }, { status: 'reauth_required' }, { grant_revoked: true }]) {
    Object.assign(account, invalid);
    connector.accounts = [account, { ...account, id: 'other', usable: true, status: 'active',
      grant_revoked: false, installation_ids: ['other'] }];
    if (invalid.usable === false) await page.evaluate(() => window.checkVisibleCard());
    else await refresh();
    await card.getByText(/连接已失效|Connection expired/i).waitFor();
    await reconnect.waitFor();
    assert.equal(await ready.count(), 0);
    if (account.grant_revoked) break;
    Object.assign(account, { usable: true, status: 'active' });
    await refresh();
    await ready.waitFor();
  }
  assert.ok(!requests.slice(beforeRefresh).some(([method]) => method === 'POST'),
    'refreshing a missing or revoked account must not start authorization');
  reconnectResult = 'pending';
  await reconnect.click();
  await card.getByText(/原账号|原账户|original account/i).waitFor();
  assert.equal(await reconnect.count(), 0);
  reconnectResult = 'cancelled';
  await refresh();
  await card.getByText(/重新连接已取消|Reconnection cancelled/).waitFor();
  reconnectResult = 'pending';
  await reconnect.click();
  await card.getByText(/原账号|original account/i).waitFor();
  reconnectResult = 'reject';
  await refresh();
  await card.getByText(/重新连接失败|Could not reconnect/i).waitFor();
  assert.equal(await ready.count(), 0);
  reconnectResult = 'stale';
  await reconnect.click();
  await page.waitForFunction(() => !document.querySelector('[data-primary]:disabled'));
  assert.equal(await ready.count(), 0, 'ready receipt alone cannot restore a revoked account');
  reconnectResult = 'success';
  await reconnect.click();
  await ready.waitFor();
  assert.equal(await reconnect.count(), 0);
  console.log('PASS: expired, revoked, unrelated account, failed reconnect, stale receipt, restored');
  assert.equal(await page.evaluate(() => window.preview()), 'preview');
  assert.ok(
    requests.every(
      ([, , user, portal]) => user === 'user' && portal === 'web-test',
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    'Passed connector receipt, scene, identity, retry, Gmail card and file preview checks',
  );
} finally {
  await browser.close();
}
