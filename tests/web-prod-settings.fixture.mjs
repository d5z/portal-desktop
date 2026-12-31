// Independent browser fixture. All origins are intercepted, including the simulated production Home.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const release = 'c36bc42a-4ce1-41e1-add7-f86063c33a14';
const site = 'https://www.meetbeing.cn/being-web/';
const home = 'https://account.meetbeing.cn/';
const api = 'https://api.meetbeing.cn/';
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {createRoot} from 'react-dom/client';
    import {WebConnectorSession, WebConnectorCard} from './web/connector-cards';
    import Model from './web/model-settings';
    import {portalConnection} from './web/portal';
    const account = portalConnection({base:'${site}',home:'${home}',api:'${api}',issuer:'${api}oidc/',clientId:'being-web-cn'},'owner',
      {stage:'ready',being:'b',name:'B'},()=>{});
    const direct = {endpoint:location.origin,api:location.origin,token:'fixture',relaySecret:'fixture',name:'B'};
    const entry={key:'connect:${release}',action:{kind:'connect',releaseId:'${release}',reference:'being-home/${release}'}};
    const root=createRoot(document.getElementById('root'));
    const noop=()=>{};
    const bridge={subscribeConnectorCards:()=>noop};
    window.view=(mode)=>root.render(mode==='card'?
      <WebConnectorSession connection={account}><WebConnectorCard bridge={bridge} entries={[entry]} onRecord={noop} onCancel={noop}/></WebConnectorSession>:
      <Model connection={mode==='direct'?direct:account} close={noop} onBusy={noop} onDetailChange={noop}/>);
    window.view('card');
  `,
  },
  define: { PORTAL_DESKTOP_HOME_DEV: 'false', 'process.env.NODE_ENV': '"production"' },
  loader: { '.scss': 'empty', '.svg': 'text' },
  jsx: 'automatic',
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ locale: 'en-US' });
  const errors = [],
    calls = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(4500);
  let mode = 'blocked';
  const history = [
    { provider: 'openai', model: 'beta', base_url: 'https://writing.test/v1' },
    { provider: 'openai', model: 'beta', base_url: 'https://translation.test/v1' },
  ];
  const config = { provider: 'demo', model: 'alpha', thinking: 'medium', has_api_key: true, history };
  await page.route('**/*', (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    const headers = {
      'Access-Control-Allow-Origin': new URL(site).origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'X-Being-Web-Client, X-Being-Expected-User',
    };
    const ok = (json) => route.fulfill({ headers, json });
    if (req.url() === site)
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    if (path.endsWith('web-config.json')) return ok({ mode: 'static', apiBase: '' });
    if (path.startsWith('/api/llm/')) {
      calls.push([req.method(), path + url.search.replace(/([?&])token=fixture/, '')]);
      assert.equal(req.headers()['x-relay-secret'], 'fixture');
      if (path.endsWith('/config')) {
        if (req.method() === 'PATCH') {
          Object.assign(config, req.postDataJSON());
          if (config.provider === 'openai') {
            const { provider, model, base_url } = config;
            return ok({ ok: true, config: { provider, model, base_url } });
          }
          return ok({ ok: true, config });
        }
        return ok(config);
      }
      if (path.endsWith('/routes'))
        return ok({
          routes: [
            { id: 'demo', name: 'Demo', has_key: true },
            { id: 'openai', name: 'OpenAI', base_url: 'https://catalog.test/v1', has_key: true },
          ],
          current: config,
        });
      if (path.endsWith('/models'))
        return ok({
          models: [
            { id: 'alpha', name: 'Alpha' },
            { id: 'beta', name: 'Beta' },
          ],
        });
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
    if (path.startsWith('/v1/me/heart/chat/api/llm/'))
      return route.fulfill({ headers, status: 404 });
    if (path.startsWith('/v1/me')) {
      assert.equal(url.origin, new URL(api).origin);
      assert.equal(req.headers()['x-being-expected-user'], 'owner');
      if (path.endsWith('/me'))
        return ok({ user: { id: 'owner' }, being: { being_id: mode === 'wrong' ? 'other' : 'b' } });
      if (path === '/v1/me/feishu-cli')
        return ok({
          being_id: 'b',
          binding: 'a'.repeat(64),
          state: 'not_connected',
          enabled: [],
          pending: [],
        });
      if (path.endsWith('/app-catalog/' + release)) {
        if (mode === 'blocked') return route.abort();
        return ok({
          kind: 'cloud_connector',
          app: {
            release_id: release,
            name: 'GitHub',
            availability: 'listed',
            installation_ids: mode === 'ready' ? ['inst'] : [],
          },
          connector: {
            methods: ['oauth2'],
            accounts:
              mode === 'ready'
                ? [
                    {
                      id: 'github',
                      auth_type: 'oauth2',
                      status: 'active',
                      usable: true,
                      grant_revoked: false,
                      installation_ids: ['inst'],
                    },
                  ]
                : [],
          },
        });
      }
      if (path.endsWith('/kit-installations/inst'))
        return ok({ status: 'ready', desired_state: 'enabled' });
    }
    errors.push(path);
    return route.abort();
  });
  await page.goto(site);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const link = page.locator('.web-connector-home');
  await page.locator('.chat-connector-card button').waitFor();
  assert.equal(await link.count(), 0);
  mode = 'wrong';
  await page.locator('.chat-connector-card button').click();
  await page.waitForFunction(() => !document.querySelector('.chat-connector-card button:disabled'));
  assert.equal(await link.count(), 0);
  mode = 'available';
  await page.locator('.chat-connector-card button').click();
  await page.locator('.chat-connector-card [data-primary]').waitFor();
  await page.getByText('GitHub', { exact: true }).waitFor();
  mode = 'ready';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.locator('[data-ready=true]').waitFor();
  console.log('GitHub without management links, identity isolation, available and ready passed');
  await page.evaluate(() => window.view('home'));
  await page.getByRole('tab', { name: 'subagent' }).click();
  await page.getByText(/Configure local subagent|本机 subagent/).waitFor();
  await page.getByRole('tab').first().click();
  await page.locator('.home-model-access button').click();
  await page.locator('.home-model-access').waitFor();
  assert.deepEqual(calls, []);
  await page.evaluate(() => window.view('direct'));
  await page.locator('.model-name').waitFor();
  await page.locator('[data-val=high]').click();
  await page.locator('[data-val=high][aria-pressed=true]').waitFor();
  await page.locator('.llm-custom-link').click();
  await page.getByText('Beta', { exact: true }).first().waitFor();
  await page.locator('.llm-model-row').filter({ hasText: 'Beta' }).click();
  await page.locator('.llm-confirm .btn-apply').click();
  await page.locator('.model-name').filter({ hasText: /beta/i }).waitFor();
  assert.equal(config.model, 'beta');
  assert(calls.some(([method, path]) => method === 'PATCH' && path === '/api/llm/config'));
  assert(calls.some(([, path]) => path === '/api/llm/models?route=demo'));
  const change = page.locator('.llm-current-top .llm-custom-link');
  await change.click();
  await page.getByRole('button', { name: 'OpenAI', exact: true }).click();
  await page.locator('.llm-model-row').filter({ hasText: 'Beta' }).waitFor();
  assert.equal(await page.locator('.llm-model-list .provider-group-label').count(), 0);
  await page.locator('#Heart-llm-picker .llm-route-list button:last-child').click();
  const custom = page.locator('.llm-custom-form .llm-model-row');
  assert.equal(await custom.count(), 2);
  await custom.filter({ hasText: 'translation.test' }).click();
  assert.equal(await page.locator('#Heart-llm-custom-base_url').inputValue(), history[1].base_url);
  assert.equal(await page.locator('#Heart-llm-custom-key').inputValue(), '');
  assert.equal(config.provider, 'demo', 'Choosing a saved endpoint must not apply it');
  const patch = page.waitForRequest(
    (req) => req.method() === 'PATCH' && new URL(req.url()).pathname === '/api/llm/config',
  );
  const refreshed = page.waitForResponse(
    (res) => res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/llm/config',
  );
  await page.locator('.llm-custom-form .btn-apply').click();
  assert.deepEqual((await patch).postDataJSON(), history[1]);
  assert.deepEqual((await (await refreshed).json()).history, history);
  await change.click();
  assert.match(
    await page.locator('.llm-custom-form .llm-model-row.selected').innerText(),
    /translation\.test/,
  );
  assert.equal(await page.locator('#Heart-llm-custom-base_url').inputValue(), history[1].base_url);
  assert.deepEqual(errors, []);
  console.log('Home access, direct model settings, reasoning save and custom model history passed');
} finally {
  await browser.close();
}
