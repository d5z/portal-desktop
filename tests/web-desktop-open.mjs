// Real Chrome + local cross-site HTTP servers. No production accounts, cookies or tickets.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { HomePanel } from './web/home-panel';
      import { portalConnection } from './web/portal';
      const portal = { base: location.href, home: window.fixtureHome, direct: true };
      const connection = portalConnection(portal, 'user', { stage: 'ready', being: 'b', name: 'B' }, () => {});
      createRoot(document.body).render(<HomePanel embedded connection={connection} details="Demo" close={() => {}} />);
    `,
  },
  define: { PORTAL_DESKTOP_HOME_DEV: 'false', 'process.env.NODE_ENV': '"production"' },
  loader: { '.css': 'empty', '.scss': 'empty', '.svg': 'text' },
  format: 'esm',
  jsx: 'automatic',
  bundle: true,
  write: false,
});
const site = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html', 'Referrer-Policy': 'no-referrer' });
  res.end('<meta name="referrer" content="no-referrer"><body></body>');
});
const posts = [],
  unexpected = [];
let mode;
const home = createServer(async (req, res) => {
  if (req.url === '/favicon.ico') return res.writeHead(204).end();
  if (req.url === '/being-home/desktop/portal/open' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    posts.push({ headers: req.headers, body });
    return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Confirm</h1>');
  }
  const me = '/being-home/portal/api/v1/me';
  const routes = {
    [me]: {
      user: { id: mode === 'account' ? 'changed' : 'user' },
      being: { id: 'profile', being_id: 'b' },
      computer_enabled: true,
    },
    [me + '/computer']: {
      id: 'vm',
      generation: mode === 'generation' ? 8 : 7,
      being_profile_id: 'profile',
      status: 'running',
    },
    [me + '/computer/browser']: { ready: mode !== 'unready' },
  };
  if (!Object.hasOwn(routes, req.url) || !['GET', 'OPTIONS'].includes(req.method)) {
    unexpected.push([req.method, req.url]);
    return res.writeHead(403).end();
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Headers', 'X-Being-Portal, X-Being-Expected-User');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(routes[req.url]));
});
const browser = await chromium.launch({ channel: 'chrome' });
let origin;
try {
  for (const server of [site, home]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  origin = `http://127.0.0.1:${site.address().port}`;
  const base = `http://localhost:${home.address().port}/being-home/`;
  for (const scenario of ['ok', 'account', 'generation', 'unready', 'blocked']) {
    mode = 'initial';
    const page = await browser.newPage();
    const context = page.context();
    page.setDefaultTimeout(5000);
    page.on('pageerror', (error) => unexpected.push(error.message));
    await page.goto(origin + '/being-web/');
    await page.evaluate((url) => {
      window.fixtureHome = url;
    }, base);
    await page.addScriptTag({ type: 'module', content: outputFiles[0].text });
    await page.locator('#web-tab-computer').click();
    const open = page.locator('.being-computer-primary.primary:enabled');
    await open.waitFor();
    mode = scenario;
    if (mode === 'blocked')
      await page.evaluate(() => {
        window.open = () => null;
      });
    if (mode === 'ok') {
      const [tab] = await Promise.all([
        context.waitForEvent('page', { timeout: 5000 }),
        open.click(),
      ]);
      assert.equal(context.pages().length, 2);
      await tab.getByText('Confirm').waitFor({ timeout: 5000 });
      assert.equal(await tab.evaluate(() => window.opener), null);
      assert.equal(tab.url(), base + 'desktop/portal/open');
      const { headers, body } = posts[0];
      assert.equal(headers.origin, origin);
      assert.equal(headers['sec-fetch-mode'], 'navigate');
      assert.equal(headers['sec-fetch-dest'], 'document');
      assert.equal(headers['sec-fetch-site'], 'cross-site');
      assert.equal(headers['content-type'], 'application/x-www-form-urlencoded');
      assert.equal(headers['x-being-portal'], undefined);
      assert.equal(headers.authorization, undefined);
      assert.deepEqual([...new URLSearchParams(body)].sort(), [
        ['computer_id', 'vm'],
        ['expected_user', 'user'],
        ['generation', '7'],
      ]);
      assert.equal(
        await page.evaluate(() => document.querySelector('meta[name=referrer]').content),
        'no-referrer',
      );
      console.log(
        'POST',
        tab.url(),
        headers.origin,
        headers['sec-fetch-mode'],
        headers['sec-fetch-dest'],
        body,
      );
    } else {
      await open.click();
      await page.getByRole('alert').waitFor();
      assert.equal(context.pages().length, 1);
    }
    assert.equal(posts.length, 1);
    assert.deepEqual(unexpected, []);
    console.log('Passed:', scenario);
    await context.close();
  }
} finally {
  await browser.close();
  site.close();
  home.close();
}
