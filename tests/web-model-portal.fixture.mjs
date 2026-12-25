// Standalone browser fixture. The app server and real accounts are never contacted.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
  import {createRoot} from 'react-dom/client';
  import Model from './web/model-settings';
  import {portalConnection} from './web/portal';
  const c=portalConnection({base:location.href,home:'https://home.test/',api:location.hostname==='static.test'?'https://home.test/':location.href,clientId:'web-test'},'u',{stage:'ready',being:'b',name:'B'},'b',()=>{});
  createRoot(document.body).render(<Model connection={c} compact={innerWidth<600} close={()=>{}} onBusy={()=>{}}/>);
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
  for (const direct of [true, false]) {
    const site = direct ? 'https://static.test/app/' : 'https://local.test/';
    const base = direct ? 'https://home.test/' : site;
    const page = await browser.newPage({
      locale: 'en-US',
      viewport: { width: direct ? 390 : 1250, height: 844 },
    });
    page.setDefaultTimeout(4000);
    let status = 404,
      being = 'b',
      saves = 0,
      reads = 0;
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const req = route.request();
      const headers = {
        'Access-Control-Allow-Origin': new URL(site).origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Headers': 'X-Being-Web-Client, X-Being-Expected-User, Content-Type',
        'Access-Control-Allow-Methods': 'GET,PATCH,POST',
      };
      if (req.url() === site)
        return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
      if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (
        (!req.url().startsWith(base + 'v1/me') &&
          !req.url().startsWith('https://echo.beings.town/b/api/llm/')) ||
        req.headers()['x-being-expected-user'] !== 'u' ||
        req.headers()['x-relay-secret']
      ) {
        errors.push([req.method(), req.url(), Object.keys(req.headers())]);
        return route.abort();
      }
      const ok = (json) => route.fulfill({ headers, json });
      if (req.url() === base + 'v1/me')
        return ok({ user: { id: 'u' }, being: { id: 'profile', being_id: being } });
      if (req.url() === base + 'v1/me/heart')
        return ok({ configured: true, heart_being_id: 'b' });
      const config = { provider: 'demo', model: 'alpha', thinking: 'medium', has_api_key: true };
      if (new URL(req.url()).pathname.endsWith('/llm/models')) return ok({ models: [] });
      if (req.url().endsWith('/llm/routes')) return ok({ routes: [], current: config });
      if (req.url() !== 'https://echo.beings.town/b/api/llm/config') {
        errors.push(new URL(req.url()).pathname);
        return route.abort();
      }
      if (req.method() === 'PATCH') {
        saves++;
        return ok({ ok: true, config: { ...config, ...req.postDataJSON() } });
      }
      reads++;
      return status === 200
        ? ok(config)
        : route.fulfill({ headers, status, json: { error: 'unavailable' } });
    });
    await page.goto(site);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const retry = page.locator('.home-model-access button');
    await retry.waitFor();
    status = 403;
    await retry.click();
    await page.getByText(/denied access|拒绝/).waitFor();
    status = 200;
    await retry.click();
    await page.locator('.model-name').waitFor();
    assert.equal(reads, 3);
    await page.locator('[data-val=high]').click();
    await page.locator('[data-val=high][aria-pressed=true]').waitFor();
    assert.equal(saves, 1);
    being = 'other';
    await page.locator('[data-val=medium]').click();
    await page.getByText('session_user_changed').waitFor();
    assert.equal(saves, 1);
    assert.deepEqual(errors, []);
    console.log('PASS', site);
    await page.close();
  }
} finally {
  await browser.close();
}
