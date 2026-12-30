// Local cross-origin fixture, no deployed service or account required.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
 import {createRoot} from 'react-dom/client';
 import {portalRequest} from './web/portal';
 import {VerifyPassword} from './web/verify-password';
 import {handoff} from './web/web-handoff';
 const portal={base:location.origin+'/',home:location.origin+'/',clientId:'test-web',api:window.api};
 const signal=AbortSignal.timeout(15000);
 const session=await portalRequest(portal,'/auth/session',signal);
 document.title=session?.user_id??'anonymous';
 if(session){
   const user=session.user_id;
   createRoot(document.querySelector('main')).render(<VerifyPassword portal={portal} user={user}/>);
   document.querySelector('button').onclick=async()=>{
     const tab=window.open('about:blank','_blank');
     tab.opener=null;
     try{await handoff({portal,user},{id:'abc',generation:1},tab,signal);}
     catch{tab.close();document.title='handoff denied';}
   };
   document.querySelector('#verify').onclick=()=>{
     window.dispatchEvent(new CustomEvent('being-reauthenticate',{detail:{portal,user}}));
   };
 }`,
  },
  jsx: 'automatic',
  format: 'esm',
  loader: { '.scss': 'empty' },
  bundle: true,
  write: false,
});
const listen = async (server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
};
let attempts = 0,
  verified = false;
const api = createServer(async (req, res) => {
  if (req.url === '/favicon.ico') return res.writeHead(204).end();
  assert.equal(req.headers.origin, origin, req.method + ' ' + req.url);
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'content-type,x-being-web-client,x-being-expected-user',
  );
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  assert.match(req.headers.cookie ?? '', /session=fixture/);
  let body = '';
  for await (const chunk of req) body += chunk;
  if (req.url === '/desktop/web/start') {
    assert.equal(req.method, 'POST');
    assert.equal(body, 'handoff=opaque');
    return res.end('confirmation');
  }
  assert.equal(req.headers['x-being-web-client'], 'test-web');
  if (req.url === '/auth/session') return res.end(JSON.stringify({ user_id: 'owner' }));
  assert.equal(req.headers['x-being-expected-user'], 'owner');
  if (req.url === '/auth/session/reauthenticate') {
    assert.equal(JSON.parse(body).password, 'fixture');
    verified = true;
    return res.writeHead(204).end();
  }
  if (req.url === '/v1/me/computer/desktop-handoff') {
    attempts++;
    if (!verified)
      return res.writeHead(403).end(JSON.stringify({ error: 'reauthentication_required' }));
    return res.end(
      JSON.stringify({
        handoff: 'opaque',
        handoff_url: base + '/desktop/web/start',
        expires_at: new Date(Date.now() + 30000),
      }),
    );
  }
  assert.equal(req.url, '/v1/me/computer');
  res.end(JSON.stringify({ id: 'abc', generation: 1, status: 'running' }));
});
const base = await listen(api);
const web = createServer((req, res) => {
  if (req.url === '/fixture.js')
    return res
      .writeHead(200, { 'Content-Type': 'text/javascript' })
      .end(bundle.outputFiles[0].contents);
  if (req.url === '/login')
    res.setHeader('Set-Cookie', 'session=fixture; Path=/; Max-Age=300; HttpOnly; SameSite=Lax');
  res.writeHead(200, { 'Content-Type': 'text/html', 'Referrer-Policy': 'no-referrer' });
  res.end(
    '<main></main><button>open</button><button id="verify">verify</button><script>window.api="' +
      base +
      '/"</script><script type="module" src="/fixture.js"></script>',
  );
});
const origin = await listen(web);
const profile = await mkdtemp(join(tmpdir(), 'web-session-'));
let context;
try {
  for (const path of ['/login', '/']) {
    context = await chromium.launchPersistentContext(profile, { channel: 'chrome' });
    const page = context.pages()[0];
    page.setDefaultTimeout(6000);
    await page.goto(origin + path);
    await page.waitForFunction(() => document.title === 'owner');
    assert.equal(await page.evaluate(() => document.cookie), '');
    if (path === '/login') await context.close();
  }
  const page = context.pages()[0];
  const open = page.getByText('open', { exact: true });
  await open.click();
  await page.waitForFunction(() => document.title === 'handoff denied');
  assert.equal(await page.locator('dialog').count(), 0);
  await page.locator('#verify').click();
  await page.locator('input[type=password]').fill('fixture');
  await page.locator('input[type=password]').press('Enter');
  await page.waitForSelector('dialog p');
  assert.equal(attempts, 1);
  await page.keyboard.press('Escape');
  const ready = context.waitForEvent('page', { timeout: 6000 });
  await open.click();
  const tab = await ready;
  await tab.waitForURL(base + '/desktop/web/start', { timeout: 6000 });
  assert.equal(attempts, 2);
  assert.equal(await tab.locator('body').innerText(), 'confirmation');
  console.log('Restart, password confirmation and top-level handoff passed');
} finally {
  await context?.close();
  web.close();
  api.close();
  await rm(profile, { recursive: true, force: true });
}
