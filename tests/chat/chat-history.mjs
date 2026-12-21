import { standaloneChat } from '../support/standalone-chat.mjs';
// Real Chromium/IndexedDB persistence, using an isolated profile and local API.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const assets = await standaloneChat();
const profile = await mkdtemp(path.join(os.tmpdir(), 'portal-chat-history-'));
let history = [], seq = 0, offline = false;
const queries = [], sent = [];
const append = (role, content, scene_id) => history.push({ seq: ++seq, role, content, scene_id, at: new Date().toISOString(), token: 'must-not-be-cached', attachments: ['not-history-fields'] });
for (let i = 1; i <= 100; i++) append(i % 2 ? 'user' : 'being', `历史 ${i}`, i % 3 ? 'loom-Willow' : 'town-mail');
history[2].scene_meta = { scene_label: '小镇私信', token: 'must-not-be-cached' };
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
    if (offline) return json({ error: 'offline fixture' }, 503);
    if (url.pathname === '/api/history') {
      const after = url.searchParams.get('after'); queries.push(after);
      const limit = Number(url.searchParams.get('limit') || 100);
      return json({ messages: after === null ? history.slice(-limit) : history.filter(m => m.seq > Number(after)).slice(0, limit) });
    }
    if (url.pathname === '/api/status') return json({ being_id: 'willow-id', being_name: 'Willow' });
    if (url.pathname === '/api/stream/active') { response.writeHead(204); response.end(); return; }
    if (url.pathname === '/api/llm/config') return json({ sbs_enabled: false });
    if (url.pathname === '/health') { response.end('OK fixture'); return; }
    if (url.pathname === '/api/chat/stream') {
      let body = ''; for await (const chunk of request) body += chunk;
      const input = JSON.parse(body); sent.push(input); append('user', input.message, 'town-mail');
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('event: meta\ndata: {"stream_id":"history-fixture"}\n\n');
      // The history cursor sync at meta must not swallow the reply sync.
      setTimeout(() => {
        append('being', '已持久化的流式回复', 'another-client');
        response.end('event: content_block_delta\ndata: {"scene_id":"another-client","delta":{"text":"已持久化的流式回复"}}\n\nevent: message_stop\ndata: {}\n\n');
      }, 100);
      return;
    }
    return json({ error: 'unexpected route' }, 404);
  }
  if (url.pathname === '/empty') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>History test</title>'); return; }
  if (!assets.has(url.pathname)) { response.writeHead(404); response.end(); return; }
  response.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
  response.end(assets.get(url.pathname));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const dbName = 'loom-history-' + encodeURIComponent(origin);
let context, page;
const errors = [];
async function launch() {
  context = await chromium.launchPersistentContext(profile, { headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: 'chrome' }) });
  page = context.pages()[0]; page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
}
async function open(suffix = '') {
  await page.goto(origin + '/chat.html?revision=' + Math.random() + suffix);
  await page.waitForFunction(() => performance.getEntriesByName('loom:ready').length > 0);
}
// Visit every row in the real scrollport, including pages restored from IndexedDB.
// Off-screen rows are expected to unmount, so count distinct sequence numbers.
async function readHistory(count) {
  await page.locator('.chat-scene-loading').waitFor({ state: 'detached' });
  await page.locator('#messages .message').first().waitFor();
  const rows = await page.locator('#messages').evaluate(async (el,count)=>{
    const seen=new Map();
    const settle=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    await document.fonts.ready;
    el.scrollTop=el.scrollHeight;
    await settle();
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline) {
      const nodes=el.querySelectorAll('.message[data-history-seq]');
      if(nodes.length>40) throw new Error('Unbounded history DOM: '+nodes.length);
      for(const node of nodes) seen.set(node.dataset.historySeq,node.innerText);
      if(seen.size>=count) break;
      // Page prepends and archived message bodies are separate IndexedDB
      // reads. Let visible placeholders hydrate before scrolling past them.
      const viewport = el.getBoundingClientRect();
      const pending = [...el.querySelectorAll('.scene-loading-bubble')].some(node => {
        const rect = node.getBoundingClientRect();
        return rect.bottom > viewport.top && rect.top < viewport.bottom;
      });
      if (!pending && !el.querySelector('.history-page-loading')) el.scrollTop -= el.clientHeight / 2;
      await settle();
    }
    if (seen.size !== count) {
      const seqs = [...seen.keys()].map(Number);
      throw new Error('History traversal incomplete: ' + JSON.stringify({
        count, seen: seen.size, oldest: Math.min(...seqs), newest: Math.max(...seqs),
        top: el.scrollTop, height: el.scrollHeight, pending: el.querySelectorAll('.scene-loading-bubble').length,
      }));
    }
    return [...seen];
  },count);
  return new Map(rows);
}
async function cached() {
  return page.evaluate(name => new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['messages', 'meta']);
      const rows = tx.objectStore('messages').getAll(), meta = tx.objectStore('meta').get('state');
      tx.oncomplete = () => { db.close(); resolve({ messages: rows.result, meta: meta.result, version: db.version }); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }), dbName);
}
async function waitCache(count) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const snapshot = await cached();
    if (snapshot.messages.length === count && snapshot.meta?.lastSeq === seq) return snapshot;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`Cache did not commit ${count} messages and cursor ${seq}`);
}
async function clearCache() {
  await page.goto(origin + '/empty'); // Dispose the mounted runtime first.
  await page.evaluate(name => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve(); request.onerror = () => reject(request.error);
  }), dbName);
}
try {
  await launch();
  // Simulate a profile written by the previous cache schema. The scene index
  // must be added in place without losing persisted messages or the cursor.
  await page.goto(origin + '/empty');
  await page.evaluate(([name, message]) => new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('messages', { keyPath: 'seq' });
      request.result.createObjectStore('meta', { keyPath: 'key' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction(['messages', 'meta'], 'readwrite');
      tx.objectStore('messages').put(message);
      tx.objectStore('meta').put({ key: 'state', lastSeq: message.seq });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), [dbName, { seq: 1, role: 'user', content: '历史 1', scene_id: 'loom-Willow', at: history[0].at }]);
  await open('&name=Willow');
  await waitCache(100);
  assert.equal((await cached()).version, 2);
  assert.ok(await page.locator('#messages .message').count() <= 40, 'Initial rendering stays bounded');
  await readHistory(100);
  await page.getByText('历史 3', { exact: true }).waitFor(); // A different scene remains visible.
  await page.locator('#input').fill('本地记录验证'); await page.locator('#send-btn').click();
  await page.getByText('已持久化的流式回复', { exact: true }).waitFor();
  const initial = await waitCache(102);
  assert.equal(sent[0].scene_id, 'loom-willow-id', 'Standalone browsers use the Being identity rather than its display name');
  // The first ordinary web turn clears a previous temporary guide after reload.
  assert.deepEqual(sent[0].scene_meta, { client: 'loom/1.8.2', scene_label: 'Loom', guide: '' });
  assert.equal(JSON.stringify(initial).includes('must-not-be-cached'), false);
  assert.equal(JSON.stringify(initial).includes('not-history-fields'), false);
  assert.ok(initial.messages.some(m => m.scene_id === 'town-mail'));
  assert.ok(initial.messages.some(m => m.scene_id === 'another-client'));
  assert.equal(initial.messages.find(m => m.seq === 3).scene_label, '小镇私信');
  assert.equal(initial.messages.some(m => m.scene_meta), false);
  // Switching views uses one all-scene cache/cursor and preserves the draft while rendering pages on demand.
  await open('&name=Willow&scene_id=loom-Willow&scene_label=Loom');
  assert.equal(await page.getByRole('checkbox', { name: '显示全部对话上下文', exact: true }).isChecked(), false);
  await readHistory(67);
  assert.equal(await page.getByText('历史 3', { exact: true }).count(), 0);
  await page.locator('#input').fill('切换时保留草稿');
  await page.locator('#messages').evaluate(el => { el.scrollTop = 120; });
  await page.waitForFunction(() => document.querySelector('#messages').scrollTop === 120);
  const queryCount = queries.length;
  await page.getByRole('checkbox', { name: '显示全部对话上下文', exact: true }).check();
  await readHistory(102);
  assert.equal(await page.getByText('历史 3', { exact: true }).count(), 1);
  assert.ok(await page.locator('.message-scene').getByText('town-mail', { exact: true }).count());
  const otherSceneMessage = page.locator('.message').filter({ has: page.getByText('历史 3', { exact: true }) });
  const otherSceneBubble = otherSceneMessage.locator('.message-bubble-body');
  const otherSceneLabel = otherSceneMessage.locator('.message-scene');
  assert.equal(await otherSceneLabel.textContent(), '小镇私信');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const seq of [1, 2]) {
    const currentSceneMessage = page.locator(`.message[data-history-seq="${seq}"]`);
    await currentSceneMessage.locator('.message-bubble-body').hover();
    assert.equal(await currentSceneMessage.locator('.message-scene').count(), 0);
  }
  await page.mouse.move(0, 0);
  assert.equal(await otherSceneLabel.evaluate(label => getComputedStyle(label).opacity), '0');
  await otherSceneBubble.hover();
  assert.equal(await otherSceneLabel.evaluate(label => getComputedStyle(label).opacity), '1');
  const bubbleBounds = await otherSceneBubble.boundingBox();
  assert((await otherSceneLabel.boundingBox()).y >= bubbleBounds.y + bubbleBounds.height);
  assert.equal(await page.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '切换时保留草稿');
  assert.match(await page.locator('.chat-scope-caption').textContent(), /发送到：Loom/);
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/chat-scenes-all.png' });
  await otherSceneBubble.focus();
  await page.mouse.move(0, 0);
  assert.equal(await otherSceneLabel.evaluate(label => getComputedStyle(label).opacity), '1');
  await page.getByRole('checkbox', { name: '显示全部对话上下文', exact: true }).uncheck();
  await readHistory(67);
  assert.ok(queries.slice(queryCount).every(after => after === '102'), 'Scope refreshes retain the global history cursor');
  assert.equal((await cached()).messages.length, 102);
  await page.screenshot({ path: 'test-results/chat-scenes-current.png' });
  await context.close(); context = null;

  // Close the browser process, then restart against the same profile offline.
  offline = true; await launch(); await open('&name=ChangedDisplayName&theme=dark');
  const offlineRows=await readHistory(102);
  assert.ok(offlineRows.get('102').includes('已持久化的流式回复'));
  await page.getByText('历史 3', { exact: true }).waitFor();

  // A gap larger than one page must not skip the earliest missed messages.
  offline = false;
  for (let i = 1; i <= 250; i++) append('being', `离线期间 ${i}`, i % 2 ? 'town-mail' : 'loom-Willow');
  queries.length = 0; await open(); await waitCache(352);
  assert.ok(queries.includes('102') && queries.includes('202') && queries.includes('302'));
  const recovered=await readHistory(352);
  assert.ok(recovered.get('103').includes('离线期间 1'));
  assert.ok(recovered.get('352').includes('离线期间 250'));

  // Latest-window responses must retain and display every cached row.
  history = history.slice(-5); await open();
  await readHistory(352);
  assert.equal(await page.getByText('历史 1', { exact: true }).count(), 1);
  assert.equal((await cached()).messages.length, 352);
  // The client reader shares IDB but does not require a mounted chat UI.
  const reader = await context.newPage();
  await reader.goto(origin + '/client-context.html');
  const run = (verb, args = '', sceneId) => reader.evaluate(
    ([endpoint, verb, args, sceneId]) => window.clientCommand(endpoint, verb, args, sceneId),
    [origin, verb, args, sceneId]);
  const crossScene = await run('context', 'town-mail');
  assert.equal((crossScene.match(/\] (user|being):/g) || []).length, 50);
  assert.ok(crossScene.indexOf('离线期间 153') < crossScene.indexOf('离线期间 249'));
  assert.ok(!crossScene.includes('离线期间 250'));
  assert.equal(await run('context', '', 'town-mail'), crossScene);
  // Context commands can also read old scenes independently of the chat UI.
  assert.match(await run('context', 'another-client'), /已持久化的流式回复/);
  const scenes = await run('scenes');
  assert.match(scenes, /town-mail — 小镇私信.*messages: 159/);
  assert.match(scenes, /another-client.*messages: 1/);
  assert.match(await reader.evaluate(endpoint => window.clientCommand(endpoint, 'scenes', ''), origin + '/other-being'), /No locally cached scenes/);
  await reader.close();

  // Push the old scene beyond the latest 300 rows, then remove its server
  // history. Both a fresh page and a scene switch must still restore its cache.
  for (let i = 1; i <= 101; i++) append('being', `最近场景 ${i}`, 'recent-room');
  await open(); await waitCache(453);
  history = history.slice(-5);
  queries.length = 0;
  await open('&scene_id=another-client&scene_strict=1');
  await page.getByText('已持久化的流式回复', { exact: true }).waitFor();
  assert.equal(await page.locator('#messages .message').count(), 1);
  assert.ok(queries.includes('453'), 'Scene cache reads keep the global cursor');

  await context.close(); context = null;
  offline = true; await launch();
  await open('&scene_id=another-client&scene_strict=1');
  await page.getByText('已持久化的流式回复', { exact: true }).waitFor();
  assert.equal(await page.locator('#messages .message').count(), 1);
  offline = false;

  await page.goto(origin + '/empty');
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.src = '/chat.html?scene_id=recent-room&scene_strict=1&revision=cache-switch';
    document.body.append(frame);
  });
  const frame = await page.waitForSelector('iframe');
  const chat = await frame.contentFrame();
  await chat.waitForFunction(() => performance.getEntriesByName('loom:ready').length > 0);
  const selectScene = async sceneId => {
    await page.evaluate(sceneId => document.querySelector('iframe').contentWindow.postMessage({
      type: 'beings:session-select', revision: 'cache-switch',
      scene: { scene_id: sceneId, scene_meta: { scene_label: sceneId } },
    }, location.origin), sceneId);
  };
  await chat.locator('#input').fill('缓存恢复时保留草稿');
  await selectScene('another-client');
  await chat.getByText('已持久化的流式回复', { exact: true }).waitFor();
  assert.equal(await chat.locator('#messages .message').count(), 1);
  await selectScene('recent-room');
  await chat.getByText('最近场景 101', { exact: true }).waitFor();
  assert.equal(await chat.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '缓存恢复时保留草稿');
  await selectScene('another-client');
  await chat.getByText('已持久化的流式回复', { exact: true }).waitFor();
  assert.equal(await chat.locator('#messages .message').count(), 1);
  assert.equal((await cached()).messages.length, 453);

  await clearCache(); await open();
  assert.equal(await page.locator('#messages .message').count(), 5);
  await waitCache(5);

  // Increasing the initial page fills older uncached rows, without resetting
  // the incremental cursor or applying the former 300-row restore window.
  await clearCache();
  history = []; seq = 0;
  for (let i = 1; i <= 450; i++) append('being', `可配置历史 ${i}`, 'configurable-room');
  await open('&history_limit=50');
  await waitCache(50);
  queries.length = 0;
  await open('&history_limit=500');
  await waitCache(450);
  await readHistory(450);
  assert.ok(queries.includes('450'), 'Larger initial pages preserve the incremental cursor');
  // Reproduce a scroll that re-enters the preload margin before Chromium
  // delivers the previous exit. The real observer still drives pagination.
  await page.addInitScript(() => {
    if (!location.search.includes('batch_history')) return;
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(callback, options) {
        super((entries, observer) => {
          const last = entries.at(-1);
          if (options?.root?.id === 'messages' && last?.isIntersecting) {
            window.batchedHistory = true;
            callback([{ target: last.target, isIntersecting: false }, last], observer);
          } else callback(entries, observer);
        }, options);
      }
    };
  });
  await open('&history_limit=500&batch_history=1');
  await readHistory(450);
  assert.equal(await page.evaluate(() => window.batchedHistory), true);
  history = history.slice(-5);
  // The network page preference must never truncate a cached scene, even offline.
  offline = true;
  await open('&history_limit=1&scene_id=configurable-room&scene_strict=1');
  await readHistory(450);
  assert.equal(await page.getByText('可配置历史 1', { exact: true }).count(), 1);
  offline = false;
  append('being', '缓存后的新消息', 'configurable-room');
  await open('&history_limit=1&scene_id=configurable-room&scene_strict=1');
  await waitCache(451);
  const refreshed=await readHistory(451);
  assert.ok(refreshed.get('451').includes('缓存后的新消息'));
  history = history.slice(-5);

  // Failed writes leave no advanced cursor; rendering still uses the network.
  await clearCache();
  await context.addInitScript(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(...args) {
      const tx = original.apply(this, args);
      if (args[1] === 'readwrite') queueMicrotask(() => tx.abort());
      return tx;
    };
  });
  await open();
  assert.equal(await page.locator('#messages .message').count(), 5);
  const failed = await cached();
  assert.deepEqual(failed.messages, []); assert.equal(failed.meta, undefined);
  await context.close(); context = null;

  await launch();
  await context.addInitScript(() => Object.defineProperty(globalThis, 'indexedDB', { value: { open() { throw new Error('storage unavailable'); } } }));
  await open();
  assert.equal(await page.locator('#messages .message').count(), 5);
  assert.deepEqual(errors, []);
  console.log('PASS: IndexedDB migrates in place, survives offline restart, restores old scenes beyond 300 rows on open/switch, keeps drafts and the global cursor, paginates missed messages, and falls back after storage failures.');
} finally {
  await context?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  const target = path.resolve(profile), temp = path.resolve(os.tmpdir());
  if (path.dirname(target) !== temp || !path.basename(target).startsWith('portal-chat-history-')) throw new Error('Unexpected test profile path');
  await rm(target, { recursive: true, force: true });
}
