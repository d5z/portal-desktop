import { standaloneChat } from '../support/standalone-chat.mjs';
import { readShellStyles } from '../support/shell-styles.mjs';
// Real generated Loom + its desktop bridge, served only by a local fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';
import { chromium } from 'playwright';

const { outputFiles } = await build({ plugins: [browserAssets()], stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { AppModel } from './desktop/renderer/app/models/app';
  import { useModel } from './desktop/renderer/shared/hooks/use-model';
  import { BeingInfo, WorkspaceNavigation } from './desktop/renderer/app/components/workspace-navigation';
  import { useBeingStatus } from './desktop/renderer/app/components/being-orb';
  import { Topbar } from './desktop/renderer/app/components/topbar';
  import { ClientSettings } from './desktop/renderer/app/components/settings';
  const app = new AppModel({ copyText: async text => { window.copiedScene = text; }, appearance: async theme => theme,
    beingModelConfig: async () => ({ model: 'fixture' }), changeChatSession: async () => snapshot });
  app.startup = 'ready';
  window.sbsApp = app;
  window.sbsStates = [];
  window.scopeStates = [];
  const scene = { scene_id: 'desktop-fixture', scene_meta: { client: 'portal-desktop/0.1.3', scene_label: '桌面·测试电脑' } };
  const snapshot = { settings: { endpoint: 'https://fixture.test/being', being: 'fixture', hasToken: true }, portal: { phase: 'stopped', logs: [] },
    chatScene: scene, chatSessions: [scene] };
  app.post = data => document.getElementById('chat-frame')?.contentWindow?.postMessage({revision:new URL(app.chatSource).searchParams.get('revision'), ...data}, location.origin);
  // HTTP transport for the fixture; production validates beings://chat and the same frame revision.
  window.addEventListener('message', event => {
    const frame = document.getElementById('chat-frame');
    if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin) return;
    const message = event.data;
    if (message?.revision !== new URL(frame.src).searchParams.get('revision')) return;
    if (message.type === 'beings:history-scope-state' && ['current', 'all'].includes(message.scope)) {
      window.scopeStates.push(message.scope);
      app.setChatHistoryScope(message.scope);
    }
    if (message.type === 'beings:chat-refreshed') window.lastRefresh = message;
    if (message.type === 'beings:sbs-state') {
      window.sbsStates.push(message);
      if (typeof message.enabled === 'boolean') app.setSbsEnabled(message.enabled);
      else if (message.known === false) app.setSbsEnabled();
    }
  });
  function Fixture() {
    useModel(app);
    const beingStatus = useBeingStatus(true, false);
    return <><ClientSettings model={app} /><div className="workspace-body"><WorkspaceNavigation app={app} /><div className="workspace-stage"><Topbar model={app} beingStatus={beingStatus} /><div className="workspace-content"><section id="chat-view" className="view"><iframe id="chat-frame" title="Loom fixture"
      src={'/loom' + new URL(app.chatSource).search} onLoad={() => app.frameLoaded()} /></section></div></div><BeingInfo app={app} beingStatus={beingStatus} /></div></>;
  }
  app.applySnapshot(snapshot);
  app.beingInfoOpen = true;
  createRoot(document.getElementById('root')).render(<Fixture />);
` }, bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'import.meta.env.DEV': 'false' } });
const css = await readShellStyles() + '\n' + outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
const assets = await standaloneChat();
const loom=assets.get('/chat.html').toString();
let enabled = false, status = 200, malformed = false, holdReads = true, holdPatch = false, rejectPatch = false;
const reads = [], patches = [], pendingReads = [], pendingPatches = [];
const history = [
  { seq: 1, role: 'user', content: '当前桌面的对话', scene_id: 'desktop-fixture', at: '2026-09-15T08:00:00Z' },
  { seq: 2, role: 'being', content: '这是来自 Loom 网页的对话', scene_id: 'loom-fixture', at: '2026-09-15T08:00:01Z' },
  { seq: 3, role: 'being', content: '共享的历史消息', at: '2026-09-15T08:00:02Z' },
];
const historyReads = [];
const historyLimits = [];
const release = queue => { for (const finish of queue.splice(0)) finish(); };
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const json = (data, code = 200) => { response.writeHead(code, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname === '/api/llm/config') {
    if (request.method === 'PATCH') {
      let body = ''; for await (const chunk of request) body += chunk;
      const patch = JSON.parse(body); patches.push(patch);
      const finish = () => {
        if (rejectPatch) return json({ error: 'fixture rejection' }, 500);
        enabled = patch.sbs_enabled === 'on';
        json({ ok: true, config: { sbs_enabled: enabled, model: 'fixture', presets: [] } });
      };
      if (holdPatch) pendingPatches.push(finish); else finish();
    } else {
      const config = { model: 'fixture', presets: [], ...(malformed ? {} : { sbs_enabled: enabled }) }, code = status;
      reads.push(config);
      const finish = () => json(config, code);
      if (holdReads) pendingReads.push(finish); else finish();
    }
    return;
  }
  if (url.pathname === '/api/status') return json({ being_name: 'fixture' });
  if (url.pathname === '/api/history') {
    const after = Number(url.searchParams.get('after') || 0);
    historyReads.push(after);
    historyLimits.push(Number(url.searchParams.get('limit')));
    return json({ messages: history.filter(row => row.seq > after) });
  }
  if (url.pathname === '/api/stream/active') { response.writeHead(204); response.end(); return; }
  if (url.pathname === '/health') return json({ status: 'ok', commit: 'fixture' });
  if (assets.has(url.pathname)) {
    response.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
    response.end(assets.get(url.pathname)); return;
  }
  if (url.pathname === '/fixture.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(outputFiles.find(file => file.path.endsWith('.js')).text); return; }
  if (url.pathname === '/loom') { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(loom); return; }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}body{display:block;background:var(--bg)}#chat-frame{height:650px}</style><body data-view="chat"><div id="root"></div><script src="/fixture.js"></script></body></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const until = async (predicate, timeout = 10000) => {
  const end = Date.now() + timeout;
  while (!await predicate()) { assert.ok(Date.now() < end, 'fixture request arrived'); await new Promise(resolve => setTimeout(resolve, 10)); }
};
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: 'chrome' }) });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [], external = [];
  page.on('pageerror', error => errors.push(error.message));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.route('**/*', route => {
    if (route.request().url().startsWith(origin + '/')) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  const button = page.getByRole('switch', { name: '自主醒来', exact: true });
  const confirmed = value => page.waitForFunction(value => {
    const button = document.querySelector('[role="switch"][aria-label="自主醒来"]');
    return button?.getAttribute('aria-checked') === String(value) && !button.disabled;
  }, value);
  const frame = () => page.frames().find(frame => frame.url().startsWith(origin + '/loom'));
  const request = () => page.evaluate(() => window.sbsApp.post({ type: 'beings:sbs-request' }));
  await page.goto(origin);
  // Hosted Windows runners can take longer to mount the generated chat frame
  // after navigation; wait for its initial config request before checking SBS.
  try { await until(() => reads.length > 0, 30000); }
  catch (error) {
    const frameState = await page.evaluate(() => {
      const doc = document.querySelector('#chat-frame')?.contentDocument;
      return { inputReady: Boolean(doc?.querySelector('#input')), alert: doc?.querySelector('[role="alert"]')?.textContent };
    }).catch(() => undefined);
    throw new Error(`Initial Loom config request missing: ${JSON.stringify({ frames: page.frames().map(frame => frame.url()), frameState, errors, external })}`, { cause: error });
  }
  assert.equal(await button.isDisabled(), true);
  assert.equal(await button.getAttribute('aria-checked'), 'false', 'Initial default is not confirmed state');
  assert.equal(await page.evaluate(() => window.sbsStates.length), 0);
  holdReads = false; release(pendingReads);
  await confirmed(false);

  const chat = page.frameLocator('#chat-frame');
  await chat.getByText('当前桌面的对话', { exact: true }).waitFor();
  await chat.getByText('这是来自 Loom 网页的对话', { exact: true }).waitFor();
  await page.waitForFunction(() => window.sbsApp.chatHistoryScopeKnown && window.sbsApp.chatHistoryScope === 'all');
  assert.equal(await chat.locator('.chat-history-scope').count(), 0, 'Embedded chat has no duplicate scope toolbar');
  await page.evaluate(() => window.sbsApp.changeChatHistoryScope('current'));
  await chat.getByText('这是来自 Loom 网页的对话', { exact: true }).waitFor({ state: 'hidden' });
  await chat.locator('#input').fill('切换时保留的草稿');
  await page.evaluate(() => { window.sbsApp.clientSettingsOpen = true; window.sbsApp.changed(); });
  await page.getByRole('tab', { name: '外观与阅读' }).click();
  const historyLimit = page.getByLabel('每次加载的历史消息数');
  assert.equal(await historyLimit.inputValue(), '100');
  await historyLimit.fill('1001');
  assert.equal(await page.locator('#client-settings-dialog').getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  await historyLimit.fill('250');
  await page.locator('#client-settings-dialog').getByRole('button', { name: '保存', exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('beings:chat-history-limit')), '250');
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/chat-history-settings.png' });
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 420, height: 820 });
  await page.evaluate(async () => { await window.sbsApp.toggleTheme(); document.documentElement.dataset.theme = window.sbsApp.theme; });
  await page.waitForFunction(() => document.querySelector('#theme-toggle')?.value === 'dark');
  assert.equal(await historyLimit.evaluate(el => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth; }), true);
  await page.screenshot({ path: 'test-results/chat-history-settings-dark-narrow.png' });
  await page.setViewportSize(viewport);
  await page.evaluate(async () => { await window.sbsApp.toggleTheme(); document.documentElement.dataset.theme = window.sbsApp.theme; });
  await page.getByRole('button', { name: '关闭客户端设置' }).click();
  assert.equal(await chat.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '切换时保留的草稿');
  await page.evaluate(() => window.sbsApp.post({ type: 'beings:history-limit', limit: 5, revision: 'stale' }));
  const beforeAll = historyReads.length;
  history.push({ seq: 4, role: 'being', content: '切换后从服务器取回的网页对话', scene_id: 'loom-fixture', at: '2026-09-15T08:00:03Z' });
  await page.evaluate(() => window.sbsApp.changeChatHistoryScope('all'));
  await chat.getByText('这是来自 Loom 网页的对话', { exact: true }).waitFor();
  await chat.getByText('切换后从服务器取回的网页对话', { exact: true }).waitFor();
  assert.ok(historyReads.length > beforeAll, 'Switching to all scenes fetches the latest history');
  assert.equal(historyLimits.at(-1), 250, 'Saved limit reaches the live chat; stale messages cannot change it');
  assert.equal(await chat.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '切换时保留的草稿');
  assert.equal(await chat.locator('#input').isDisabled(), false, '全部场景上下文仍向当前场景发送');
  const beforeCurrent = historyReads.length;
  history.push({ seq: 5, role: 'being', content: '返回时从服务器取回的桌面对话', scene_id: 'desktop-fixture', at: '2026-09-15T08:00:04Z' });
  await page.evaluate(() => window.sbsApp.changeChatHistoryScope('current'));
  await chat.getByText('这是来自 Loom 网页的对话', { exact: true }).waitFor({ state: 'hidden' });
  await chat.getByText('返回时从服务器取回的桌面对话', { exact: true }).waitFor();
  assert.ok(historyReads.length > beforeCurrent, 'Returning to the current scene also refreshes history');
  assert.equal(await chat.getByText('切换后从服务器取回的网页对话', { exact: true }).count(), 0);
  assert.equal(await chat.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '切换时保留的草稿');
  // An out-of-date frame command cannot switch the current chat.
  const scopeReplies = await page.evaluate(() => {
    const count = window.scopeStates.length;
    window.sbsApp.post({ type: 'beings:history-scope', scope: 'all', revision: 'stale' });
    window.sbsApp.post({ type: 'beings:history-scope-request', revision: new URL(window.sbsApp.chatSource).searchParams.get('revision') });
    return count;
  });
  await page.waitForFunction(count => window.scopeStates.length > count, scopeReplies);
  assert.equal(await page.evaluate(() => window.scopeStates.at(-1)), 'current');
  assert.equal(await chat.getByText('这是来自 Loom 网页的对话', { exact: true }).count(), 0);
  await page.setViewportSize({ width: 420, height: 820 });
  await page.evaluate(async () => { await window.sbsApp.toggleTheme(); document.documentElement.dataset.theme = window.sbsApp.theme; });
  await chat.locator('#input').focus();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(async () => { await window.sbsApp.toggleTheme(); document.documentElement.dataset.theme = window.sbsApp.theme; });

  // Refresh preserves either explicitly selected history view in the real frame.
  for (const scope of ['all', 'current']) {
    await page.evaluate(scope => window.sbsApp.changeChatHistoryScope(scope), scope);
    await page.waitForFunction(scope => window.sbsApp.chatHistoryScopeKnown && window.sbsApp.chatHistoryScope === scope, scope);
    const source = await page.locator('#chat-frame').getAttribute('src');
    const previous = await page.evaluate(() => window.lastRefresh?.id);
    await page.getByRole('button', { name: '刷新 Being 对话', exact: true }).click();
    await page.waitForFunction(id => window.lastRefresh?.ok && window.lastRefresh.id !== id, previous);
    assert.equal(await page.locator('#chat-frame').getAttribute('src'), source);
    assert.equal(await page.evaluate(() => window.sbsApp.chatHistoryScope), scope);
    await chat.getByText('当前桌面的对话', { exact: true }).waitFor();
    if (scope === 'all') await chat.getByText('这是来自 Loom 网页的对话', { exact: true }).waitFor();
    else assert.equal(await chat.getByText('这是来自 Loom 网页的对话', { exact: true }).count(), 0);
    await confirmed(false);
  }

  // External SBS change + the refresh button requests the new setting in place.
  enabled = true; holdReads = true;
  const beforeRefresh = reads.length;
  await page.getByRole('button', { name: '刷新 Being 对话', exact: true }).click();
  await until(() => reads.length > beforeRefresh);
  assert.equal(await button.getAttribute('aria-checked'), 'false');
  holdReads = false; release(pendingReads);
  await confirmed(true);
  assert.equal(await page.evaluate(() => window.sbsApp.chatHistoryScope), 'current');
  // Keep a read of the previous value in flight while the server changes.
  holdReads = true;
  await until(async () => { await request(); return pendingReads.length > 0; });
  enabled = false;
  // A refresh may share the in-flight read. Hold the next GET until it has
  // captured the changed value, then settle it before opening model settings.
  release(pendingReads);
  await until(async () => { await request(); return pendingReads.length > 0; });
  assert.equal(reads.at(-1).sbs_enabled, false, 'SBS request reads the server instead of the memory snapshot');
  holdReads = false; release(pendingReads);
  await confirmed(false);

  // Ordinary Loom config reads and focus refreshes also notify the shell.
  enabled = true;
  await page.evaluate(() => window.sbsApp.post({ type: 'beings:chat-action', action: 'model' }));
  await confirmed(true);
  enabled = false;
  const beforeFocus = reads.length;
  // Refresh intentionally coalesces focus/visibility events for 1.5 seconds.
  // Earlier UI interactions may have entered that window on a hosted runner.
  // Require a fresh GET through the focus handler before checking its response.
  await until(async () => {
    await frame().evaluate(() => window.dispatchEvent(new Event('focus')));
    return reads.length > beforeFocus;
  });
  await confirmed(false);

  // A rejected toggle must not optimistically flip the header.
  holdPatch = true; rejectPatch = true;
  await button.click(); await until(() => pendingPatches.length === 1);
  assert.equal(await page.evaluate(() => window.sbsApp.sbsEnabled), false);
  assert.equal(await button.isDisabled(), true);
  holdPatch = false; release(pendingPatches);
  await confirmed(false);
  rejectPatch = false;
  await button.click(); await confirmed(true);

  // An older pending GET cannot undo a subsequently confirmed successful toggle.
  // Capture a completed GET before delivering it to the frame. Holding an open
  // server connection can block the PATCH on the same URL in Chromium.
  let stale;
  const deliver = Promise.withResolvers();
  await page.route(origin + '/api/llm/config', async route => {
    const response = await route.fetch();
    stale = await response.json();
    await deliver.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  let beforeLateRead;
  try {
    await until(async () => { await request(); return stale; });
    assert.equal(stale.sbs_enabled, true);
    await button.click();
    await confirmed(false);
    beforeLateRead = await page.evaluate(() => window.sbsStates.length);
  } finally {
    deliver.resolve();
  }
  await request();
  await page.waitForFunction(index => window.sbsStates.length > index, beforeLateRead);
  await confirmed(false);
  assert.equal(await page.evaluate(index => window.sbsStates.slice(index).some(state => state.enabled === true), beforeLateRead), false);

  // Failed or malformed responses leave the state unknown; refresh recovers it.
  status = 503;
  await page.getByRole('button', { name: '刷新 Being 对话', exact: true }).click();
  await page.waitForFunction(() => window.sbsStates.at(-1)?.known === false);
  assert.equal(await button.isDisabled(), true);
  assert.equal(await button.getAttribute('aria-checked'), 'false');
  status = 200; malformed = true;
  const beforeMalformed = await page.evaluate(() => window.sbsStates.length);
  await request();
  await page.waitForFunction(index => window.sbsStates.length > index && window.sbsStates.at(-1).known === false, beforeMalformed);
  assert.equal(await button.getAttribute('aria-checked'), 'false');
  malformed = false; enabled = true;
  await page.getByRole('button', { name: '刷新 Being 对话', exact: true }).click();
  await confirmed(true);
  await page.reload(); await confirmed(true);
  assert.equal(patches.length, 3, 'Only explicit test toggles write configuration');
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS: Main conversation, scope synchronization, draft preservation, responsive themes; SBS refresh, stale-read isolation and failure recovery.');
} finally {
  release(pendingReads); release(pendingPatches);
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
