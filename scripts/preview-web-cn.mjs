import { readFileSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { chromium } from 'playwright';

// Only this isolated Chrome context sees the local build. OAuth and API calls use real TLS.
const config = parseEnv(readFileSync(new URL('../deploy/web-cn.env', import.meta.url), 'utf8'));
Object.assign(process.env, config);
if (!process.argv.includes('--local-preview')) throw Error('Use pnpm run dev:web:cn');
const { output: root } = await import('./build-web-static.mjs');

const site = new URL(config.PORTAL_WEB_PUBLIC_URL);
const smoke = process.argv.includes('--smoke');
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: smoke });
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: null });
  await context.route(
    (url) => url.origin === site.origin && url.pathname.startsWith(site.pathname),
    async (route) => {
      const request = route.request();
      const relative = new URL(request.url()).pathname.slice(site.pathname.length);
      const file = path.resolve(root, relative || 'index.html');
      if (
        !['GET', 'HEAD'].includes(request.method()) ||
        !file.startsWith(root + path.sep) ||
        !(await stat(file).catch(() => null))?.isFile()
      )
        return route.fulfill({ status: 404 });
      await route.fulfill({
        path: file,
        headers: {
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "frame-ancestors 'self'; object-src 'none'; base-uri 'self'",
        },
      });
    },
  );
  const page = await context.newPage();
  // Playwright routes only handle the first request of a redirect chain.
  // Serve the local entry document on OAuth return as well as initial navigation.
  const cdp = await context.newCDPSession(page);
  const index = readFileSync(path.join(root, 'index.html')).toString('base64');
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin !== site.origin || url.pathname !== site.pathname || request.method !== 'GET')
      return cdp.send('Fetch.continueRequest', { requestId });
    await cdp.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'text/html; charset=utf-8' },
        { name: 'Cache-Control', value: 'no-store' },
        { name: 'Referrer-Policy', value: 'no-referrer' },
        { name: 'Content-Security-Policy', value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'" },
      ],
      body: index,
    });
  });
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: site.href + '*', resourceType: 'Document' }],
  });
  const missing = new Set();
  context.on('response', (response) => {
    const url = new URL(response.url());
    if (url.origin === site.origin && response.status() >= 400) missing.add(url.pathname);
  });
  const api = new URL(config.WEB_HOME_API_URL);
  const sessionURL = new URL('auth/session', api);
  const [session] = await Promise.all([
    page.waitForResponse((response) => response.url() === sessionURL.href),
    page.goto(site.href),
  ]);
  if (session.status() !== 401) throw Error('Expected an anonymous CN session');
  await page.locator('main button:has(.welcome-connect-arrow)').click();
  const login = new URL('auth/login', config.BEING_HOME_BASE_URL);
  await page.waitForURL((url) => url.origin === login.origin && url.pathname === login.pathname);
  await page.locator('input[type=password]').first().waitFor();
  if (missing.size) throw Error('Missing local assets: ' + [...missing].join(', '));
  console.log('Local Portal reached CN login. No credentials were submitted.');
  if (!smoke) {
    // Keep OAuth queries, identifiers, request bodies and cookies out of the console.
    const operations = new Set([
      'auth/session/callback',
      'auth/session',
      'v1/me',
      'v1/me/heart',
      'v1/me/computer/live-view-session',
    ]);
    context.on('response', (response) => {
      const url = new URL(response.url());
      if (url.origin === 'https://echo.beings.town') {
        const operation = /^\/[\w-]+\/(api\/(?:llm\/config|chat\/stream))$/.exec(url.pathname);
        if (operation) console.log(operation[1], response.status());
        return;
      }
      if (url.origin !== api.origin || !url.pathname.startsWith(api.pathname)) return;
      const operation = url.pathname.slice(api.pathname.length);
      if (operations.has(operation)) console.log(operation, response.status());
    });
    await page.waitForEvent('close', { timeout: 0 });
  }
} finally {
  await browser?.close();
  await rm(root, { recursive: true, force: true });
}
