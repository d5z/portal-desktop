// Standalone Chrome fixture. All HTTP requests are intercepted, including OAuth.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const release = '11111111-2222-4333-a444-555555555555';
const base = 'https://web.example/';
const home = 'https://home.example/';
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { WebConnectorSession, WebConnectorCard } from './web/connector-cards';
      import { webConnectorCards } from './web/connector-replies';
      import { createChatBridge } from './desktop/renderer/chat/services/bridge';
      import { HistoryCache } from './desktop/renderer/chat/history/history-cache';
      import { AppTools } from './web/app-tools';
      import { portalConnection } from './web/portal';
      const connection = portalConnection({base:'${base}',home:'${home}',api:'${home}',clientId:'fixture'},
        'user',{stage:'ready',being:'being',name:'Demo'},()=>{});
      const kit = {release_id:'${release}',name:'Cloud Demo'};
      const cache = new HistoryCache('${base}');
      const root = createRoot(document.getElementById('chat'));
      const settings = createRoot(document.getElementById('settings'));
      const bridge = createChatBridge({
        params:new URLSearchParams('revision=test'), embedded:true, desktop:false,
        subscribe:()=>()=>{},
      });
      bridge.start({loadSbsState:async()=>false},{});
      window.openSettings = () => settings.render(<AppTools kit={kit}
        scope={{connection,account:'user',profile:'profile'}} back={()=>settings.render(null)}/>);
      window.closeSettings = () => {
        settings.render(null);
        window.postMessage({type:'beings:chat-connector-refresh',revision:'test'},location.origin);
      };
      window.popups = 0;
      window.open = () => {
        window.popups++;
        return {document:document.implementation.createHTMLDocument(),closed:false,close(){}};
      };
      const scene = {sceneId:'a',strict:true};
      const message = {seq:1,role:'assistant',content:'Cloud Demo',scene_id:'a'};
      const key = 'connect:${release}';
      async function restore() {
        let [row] = await cache.readMessages([1]);
        if (!row && performance.getEntriesByType('navigation')[0].type !== 'reload') {
          await cache.rememberConnectorRecord(message, {key,kind:'connect',name:kit.name,
            releaseId:kit.release_id,status:'ready'});
          [row] = await cache.readMessages([1]);
        }
        const reply = {...scene,id:'reply',kind:'message',role:'being',historySeq:1,
          text:row.content,connectorRecords:row.connectorRecords};
        const followup = {...scene,id:'next',kind:'message',role:'user',text:'Read the last list item'};
        const entry = webConnectorCards([reply,followup],scene).cards.get('reply').get(key);
        window.restored = entry.action?.kind ?? 'static-' + entry.record.status;
        if (!entry.action) return;
        root.render(<WebConnectorSession connection={connection}>
          <WebConnectorCard entries={[{key,...entry}]} bridge={bridge} historySeq={1}
            onRecord={(_,record)=>{window.saved=cache.rememberConnectorRecord(message,record)}}
            onCancel={()=>{}} />
        </WebConnectorSession>);
      }
      restore();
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
  for (const scenario of ['expired', 'disconnect']) {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const writes = [],
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let installed = true,
      present = true,
      revoked = false,
      succeed = false;
    const root = '/kit-installations/inst';
    const app = '/kit-releases/' + release;
    const remove = app + '/connector-accounts/demo/remove';
    const preview = app + '/connector-preview';
    const confirm = '/kit-connector-enables/intent/confirm';
    await page.route('**/*', async (route) => {
      const req = route.request();
      if (req.url() === base)
        return route.fulfill({
          contentType: 'text/html',
          body: '<div id="chat"></div><div id="settings"></div><script src="/test.js"></script>',
        });
      if (req.url() === base + 'test.js')
        return route.fulfill({
          contentType: 'application/javascript',
          body: outputFiles[0].text,
        });
      if (!req.url().startsWith(home + 'v1/me')) return route.abort();
      const path = req.url().slice((home + 'v1/me').length);
      const headers = {
        'Access-Control-Allow-Origin': new URL(base).origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'X-Being-Web-Client, X-Being-Expected-User, Content-Type',
      };
      const reply = (json) => route.fulfill({ headers, json });
      if (req.method() === 'OPTIONS') return reply({});
      if (req.method() === 'POST') writes.push(path);
      if (path === '/feishu-cli' && req.method() === 'GET') return reply({ enabled: false });
      if (!path)
        return reply({ user: { id: 'user' }, being: { id: 'profile', being_id: 'being' } });
      if (path === '/app-catalog/' + release)
        return reply({
          kind: 'cloud_connector',
          app: {
            release_id: release,
            name: 'Cloud Demo',
            availability: 'listed',
            installation_ids: installed ? ['inst'] : [],
          },
          connector: {
            name: 'Cloud Demo',
            skills: [],
            methods: [{ method: 'oauth2', fields: [] }],
            accounts: present
              ? [
                  {
                    id: 'demo',
                    display_name: 'Demo',
                    auth_type: 'oauth2',
                    usable: !revoked,
                    status: revoked ? 'reauth_required' : 'active',
                    grant_revoked: revoked,
                    installation_ids: installed ? ['inst'] : [],
                  },
                ]
              : [],
          },
        });
      if (path === root)
        return reply({
          id: 'inst',
          root_release_id: release,
          revision: 1,
          desired_state: installed ? 'enabled' : 'removed',
          status: 'ready',
        });
      if (path === root + '/being-access')
        return reply({ being_profile_id: 'profile', enabled: true });
      if (path === root + '/connector-tools')
        return reply([
          {
            connection_id: 'demo',
            export: 'read_list',
            enabled: true,
            available: true,
            account_authorized: true,
            read_only: true,
          },
        ]);
      if (path === root + '/actions' && req.postDataJSON().action === 'uninstall') {
        installed = false;
        return reply({});
      }
      if (path === remove) {
        present = false;
        return reply({});
      }
      if (path === preview)
        return reply({
          id: 'intent',
          requires_adoption: false,
          expires_at: new Date(Date.now() + 60000).toISOString(),
        });
      if (path === confirm) {
        if (succeed) {
          revoked = false;
          installed = present = true;
        }
        return reply({ id: 'intent', release_id: release, status: succeed ? 'ready' : 'failed' });
      }
      errors.push(path);
      return route.abort();
    });
    await page.goto(base);
    await page.waitForFunction(() => window.restored);
    assert.equal(
      await page.evaluate(() => window.restored),
      'connect',
      'persisted ready must revalidate',
    );
    const ready = page.locator('#chat [data-ready=true]');
    const reconnect = page.getByRole('button', { name: /^Reconnect$|重新连接/i });
    const status = page.locator('.connector-account-row strong');
    const open = () => page.evaluate(() => window.openSettings());
    await ready.waitFor();
    await open();
    await status.filter({ hasText: /已连接|^Connected$/i }).waitFor();
    if (scenario === 'expired') {
      revoked = true;
      await page.locator('.connector-detail-actions .connector-refresh').click();
      await status.filter({ hasText: /重新连接|Reconnect/i }).waitFor();
    } else {
      const disconnect = page.locator('.connector-detail-actions .danger');
      await disconnect.click();
      await page.locator('.dialog-footer button').first().click();
      assert.deepEqual(writes, []);
      assert.equal(await ready.count(), 1);
      await status.filter({ hasText: /已连接|^Connected$/i }).waitFor();
      await disconnect.click();
      await page.locator('.dialog-footer .primary').click();
      await disconnect.waitFor({ state: 'detached' });
    }
    const expected = scenario === 'expired' ? [] : [root + '/actions', remove];
    await page.evaluate(() => window.closeSettings());
    await page.waitForTimeout(4200);
    const check = async () => {
      assert.equal(await ready.count(), 0);
      assert.equal(await reconnect.count(), 1);
      assert.match(await page.locator('#chat').innerText(), /连接已失效|Connection expired/i);
      assert.equal(await page.evaluate(() => window.popups), 0);
      assert.deepEqual(writes, expected);
    };
    await check();
    await page.evaluate(() => window.saved);
    await page.reload();
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => window.restored), 'connect');
    await check();
    await reconnect.click();
    await page.getByText(/重新连接失败|Could not reconnect/i).waitFor();
    assert.equal(await ready.count(), 0);
    succeed = true;
    await reconnect.click();
    await ready.waitFor();
    await open();
    await status.filter({ hasText: /已连接|^Connected$/i }).waitFor();
    assert.deepEqual(writes, [...expected, preview, confirm, preview, confirm]);
    assert.equal(await page.evaluate(() => window.popups), 2);
    assert.deepEqual(errors, []);
    console.log(
      'PASS',
      scenario,
      '4.2s return, 1.2s reload, no automatic auth, retry, restored',
      writes,
    );
    await page.close();
  }
} finally {
  await browser.close();
}
