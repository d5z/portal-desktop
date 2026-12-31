// Exercise production cache transactions in an isolated, real browser IndexedDB.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const { outputFiles } = await build({ stdin: {
  resolveDir: process.cwd(),
  contents: `export * from './desktop/renderer/chat/history/history-cache';
    export { ChatState } from './desktop/renderer/chat/models/chat';
    export { createChatRuntime } from './tests/support/scene-runtime';
    export {chatCacheScope} from './desktop/shared/chat/history';
    export {localAttachmentNote} from './desktop/shared/chat/guide';
    export {readHistoryPage} from './desktop/renderer/chat/history/pagination';`,
}, define: { PORTAL_DESKTOP_HOME_DEV: 'true' }, bundle: true, write: false, format: 'iife', globalName: 'HistoryCacheModule', platform: 'browser' });
const server = createServer((request, response) => { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Isolated cache test</title>'); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: 'chrome' }) });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.addScriptTag({ content: outputFiles[0].text });
  for (const kind of ['home', 'loom']) {
    const isolation = await page.evaluate(async kind => {
      const { chatCacheScope, HistoryCache, historyCacheDatabaseName, cachedHistoryEpoch } = HistoryCacheModule;
      const endpoint = location.origin + '/being';
      const dev = kind === 'loom'
        ? chatCacheScope(endpoint, { desktopAccess: 'linked', accountId: 'a:b' })
        : 'home:dev:a%3Ab:being';
      const prod = kind + ':a%3Ab:' + (kind === 'loom' ? encodeURIComponent(endpoint) : 'being');
      const production = new HistoryCache(prod);
      await production.write([{seq: 1, role: 'user', content: 'production'}], 1);
      const development = new HistoryCache(dev);
      const before = await development.read();
      await development.write([{seq: 1, role: 'user', content: 'development'}], 1);
      development.close();
      const reopened = new HistoryCache(dev);
      const older = await reopened.readBefore(2, 40);
      localStorage.setItem(historyCacheDatabaseName(dev) + ':epoch', 'dev-version');
      const result = {
        before, older: older.map(row => row.content), prod: (await production.read()).messages[0].content,
        devEpoch: cachedHistoryEpoch(dev), prodEpoch: cachedHistoryEpoch(prod),
      };
      reopened.close();
      production.close();
      return result;
    }, kind);
    assert.deepEqual(isolation, {
      before: null, older: ['development'], prod: 'production', devEpoch: 'dev-version', prodEpoch: null,
    });
  }
  const previews = await page.evaluate(async () => {
    const { HistoryCache } = HistoryCacheModule;
    const cache = new HistoryCache(location.origin + '/image-preview');
    const images = [{ name: 'photo.png', blob: new Blob(['preview']) }];
    const previews = { images, localNames: ['document.pdf'] };
    const saved = await cache.savePreviews('room', 'ref', previews);
    const hit = cache.peekPreviews('room', 'ref') === previews;
    const isolated = cache.peekPreviews('other', 'ref') === undefined;
    cache.close();
    const rejected = !(await cache.savePreviews('room', 'ref', previews));
    const cleared = cache.peekPreviews('room', 'ref') === undefined;
    const reopened = new HistoryCache(location.origin + '/image-preview');
    const { images: [file], localNames } = await reopened.readPreviews('room', 'ref');
    const content = await file.blob.text();
    reopened.close();
    return {saved, hit, isolated, rejected, cleared, content, localNames};
  });
  assert.deepEqual(previews, {saved:true, hit:true, isolated:true, rejected:true, cleared:true, content:'preview', localNames:['document.pdf']});
  const originals = await page.evaluate(async () => {
    const { HistoryCache, historyCacheDatabaseName, openHistoryDatabase, localAttachmentNote } = HistoryCacheModule;
    const endpoint = location.origin + '/old-originals';
    const target = 'loom:alice:' + encodeURIComponent(endpoint);
    const ref = 'doc_' + crypto.randomUUID(), existing = 'msg_' + 'a'.repeat(64);
    const note = localAttachmentNote(ref, {1: '/private/report.xlsx'});
    const user = {seq: 1, role: 'user', scene_id: 'room', content: 'preview' + note, missingImage: true};
    const receipt = {seq: 2, role: 'user', scene_id: 'room', content: 'keep' + note, attachmentRef: existing};
    const reply = {seq: 3, role: 'assistant', scene_id: 'room', content: 'quoted' + note};
    const request = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // Bypass the new writer to simulate a previous client having synced this conversation.
    const db = await request(openHistoryDatabase(historyCacheDatabaseName(endpoint)));
    const tx = db.transaction('messages', 'readwrite');
    for (const row of [user, receipt, reply]) tx.objectStore('messages').put(row);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    const cache = new HistoryCache(endpoint), destination = new HistoryCache(target);
    const reads = {
      search: (await cache.read(3, false)).messages,
      older: await cache.readBefore(4, 3, row => row.role !== 'user' || !row.content.includes('/private/')),
      context: await cache.context('room'),
      lookup: await cache.readMessages([1, 2, 3]),
      scene: await cache.readScene('room'),
      around: await cache.readAround(2, 'room'),
    };
    await destination.importLegacy(cache, target, () => true);
    const imported = await request(openHistoryDatabase(historyCacheDatabaseName(target)));
    reads.imported = await request(imported.transaction('messages').objectStore('messages').getAll());
    const empty = [{seq: 1, role: 'user', content: ''}];
    const merged = await cache.merge(empty);
    await cache.write(empty, 3);
    const saved = await request(db.transaction('messages').objectStore('messages').get(1));
    cache.close();
    destination.close();
    db.close();
    imported.close();
    const restored = {seq: 1, role: 'user', scene_id: 'room', content: 'preview', attachmentRef: ref};
    return {reads, merged, saved, expected: [restored, {...receipt, content: 'keep'}, reply]};
  });
  for (const [read, rows] of Object.entries(originals.reads))
    assert.deepEqual(rows, originals.expected, read);
  assert.deepEqual(originals.merged, originals.expected.slice(0, 1));
  assert.deepEqual(originals.saved, originals.expected[0]);
  for (const order of ['together', 'after restart', 'legacy caption', 'old cache', 'old cache reversed']) {
    const photos = await page.evaluate(async order => {
      const { ChatState, createChatRuntime, HistoryCache } = HistoryCacheModule;
      const endpoint = location.origin + '/photo-' + encodeURIComponent(order);
      const initialUrl = location.href, fetch = window.fetch;
      history.replaceState(null, '', '?scene_id=room&history_scope=' + encodeURIComponent(endpoint));
      const posts = [], rows = [];
      window.fetch = async (input, init) => {
        const url = new URL(input);
        if (url.pathname === '/health') return new Response('OK');
        if (url.pathname === '/api/stream/active') return new Response(null, {status: 204});
        if (url.pathname === '/api/history')
          return Response.json({ messages: rows.filter(row => row.seq > Number(url.searchParams.get('after'))) });
        if (url.pathname === '/api/chat/stream') {
          posts.push(JSON.parse(init.body));
          return Response.json({}, {status: 202});
        }
        return Response.json({name: 'Alice', being_id: 'alice', presets: []});
      };
      let state = new ChatState(), runtime = createChatRuntime(state);
      const restart = async () => {
        runtime.dispose();
        state = new ChatState();
        runtime = createChatRuntime(state);
        await runtime.start();
      };
      try {
        await runtime.start();
        await runtime.send('caption', [{name: 'photo.png', type: 'image/png', size: 3, base64: 'YWJj'}]);
        const ref = posts[0].scene_meta.client_ref;
        const live = () => state.items.filter(item => item.kind === 'message' && item.role === 'user')
          .map(item => [item.historySeq, item.attachmentRef === ref]);
        const caption = {role: 'user', content: 'caption', scene_id: 'room'};
        const first = Date.now() - (order === 'together' ? 116000 : 0);
        rows.push({...caption, seq: 1, at: new Date(first).toISOString()});
        if (order === 'after restart') {
          await runtime.refreshHistory();
          const firstPage = await runtime.historySearchCache().read();
          if (firstPage.messages[0].imageSource !== 'caption') throw new Error('Missing caption match');
          await restart();
        }
        if (order !== 'legacy caption')
          rows.push({...caption, seq: 2, at: new Date().toISOString(), scene_meta: {client_ref: ref}});
        if (order.startsWith('old cache')) {
          if (order === 'old cache reversed') {
            rows[0].scene_meta = rows[1].scene_meta;
            delete rows[1].scene_meta;
          }
          // Simulate the old client persisting two identical references without
          // their origin. The server is the only source of the correct owner.
          const old = runtime.historySearchCache();
          await old.write(rows.map(({scene_meta, ...row}) => ({...row, attachmentRef: ref})), 2);
          if (!(await old.read()).messages.every(row => row.attachmentRef === ref))
            throw new Error('Expected unresolved legacy references');
          await restart();
        }
        await runtime.refreshHistory();
        const rendered = live();
        const cache = new HistoryCache(endpoint);
        const stored = (await cache.read()).messages.map(row => [row.seq, row.attachmentRef === ref]);
        const { images: [file] } = await cache.readPreviews('room', ref);
        cache.close();
        await restart();
        return {rendered, stored, reopened: live(), posts: posts.length, bytes: await file.blob.text()};
      } finally {
        runtime.dispose();
        window.fetch = fetch;
        history.replaceState(null, '', initialUrl);
      }
    }, order);
    const expected = order === 'legacy caption' ? [[1,true]] :
      order === 'old cache reversed' ? [[1,true],[2,false]] : [[1,false],[2,true]];
    assert.deepEqual(photos, {rendered: expected, stored: expected, reopened: expected, posts: 1, bytes: 'abc'}, order);
  }
  console.log('PASS: Chrome keeps each photo on its confirmed message across refresh, legacy cache repair and restart.');
  const replayed = await page.evaluate(async () => {
    const { HistoryCache } = HistoryCacheModule;
    const endpoint = location.origin + '/photo-replay';
    const ref = 'img_' + crypto.randomUUID();
    const caption = { role: 'user', scene_id: 'room', content: 'same', attachmentRef: ref };
    const stale = { ...caption, seq: 1, imageSource: 'caption' };
    const receipt = { ...caption, seq: 2, imageSource: 'client_ref' };
    const first = new HistoryCache(endpoint);
    await first.write([receipt], 2);
    first.close();
    const reopened = new HistoryCache(endpoint);
    await reopened.write([{...stale, seq: 2, attachmentRef: 'img_' + crypto.randomUUID()}], 1);
    await reopened.write([stale], 1);
    await reopened.write([{ ...stale, seq: 3, scene_id: 'other' }], 3);
    const result = await reopened.readMessages([1, 2, 3]);
    reopened.close();
    return result.map(row => [row.seq, row.attachmentRef === ref, row.imageSource || '']);
  });
  assert.deepEqual(replayed, [[1,false,''],[2,true,'client_ref'],[3,true,'caption']]);
  const result = await page.evaluate(async () => {
    const { HistoryCache } = HistoryCacheModule;
    let cache = new HistoryCache(location.origin);
    const rows = Array.from({ length: 260 }, (_, i) => ({ seq: i + 1, role: i % 2 ? 'being' : 'user', content: `message ${i + 1}`, scene_id: i < 220 ? 'old' : 'recent', at: '2026-10-01T00:00:00Z', scene_label: 'Known room' }));
    await cache.write(rows, 260);
    // Duplicate pages with absent/empty metadata must not remove scene indexing.
    await Promise.all([
      cache.write([{ seq: 2, role: 'being', content: 'updated reply' }, { seq: 2, role: 'being', content: 'updated reply', scene_id: '' }], 2),
      cache.write([{ seq: 1, role: 'user', content: 'updated question', scene_id: undefined }], 1),
      cache.write([], 0),
    ]);
    cache.close(); cache = new HistoryCache(location.origin);
    const all = await cache.read(), scene = await cache.readScene('old', 60);
    // The nearest 40 sequences contain 20 messages from another scene.
    // Continue at 200 exactly once and respect the lower bound when scanning.
    const visited = [];
    const mixedPage = await cache.readBefore(241, 40, row => {
      visited.push(row.seq);
      return row.scene_id === 'old';
    }, {after: 181, direction: 'prev'});
    const loaded = [...scene];
    while (true) {
      const page = await cache.readBefore(loaded[0].seq, 40, row => row.scene_id === 'old');
      if (!page.length) break;
      loaded.unshift(...page);
    }
    // Missing history rows are retained, and another scene stays isolated.
    const recent = await cache.readScene('recent');
    const around = await cache.readAround(25,'old'), edge = await cache.readAround(1,'old'), missing = await cache.readAround(25,'missing');
    await cache.write([{seq:800,role:'user',content:'Target beyond sync cursor',scene_id:'old'}],0);
    cache.close(); cache = new HistoryCache(location.origin);
    const afterTarget = await cache.read(1);
    cache.close();
    cache = new HistoryCache(location.origin+'/target-only');
    await cache.write([{seq:800,role:'user',content:'First cache write is a target'}],0);
    cache.close(); cache = new HistoryCache(location.origin+'/target-only');
    const targetOnly = await cache.read(); cache.close();
    return { afterTarget, targetOnly, around:around.map(row=>row.seq), edge:edge.map(row=>row.seq), missing, count: all.messages.length, cursor: all.lastSeq, oldest: all.messages.slice(0, 2), visible: scene.length, loaded: loaded.map(row => row.seq), recent: recent.map(row => row.seq),
      visited, mixedPage: mixedPage.map(row => row.seq) };
  });
  assert.deepEqual(result.visited, Array.from({length: 59}, (_, i) => 240 - i));
  assert.deepEqual(result.mixedPage, Array.from({length: 39}, (_, i) => 182 + i));
  assert.equal(result.afterTarget.messages[0].seq,800);
  assert.equal(result.afterTarget.lastSeq,260,'Targeted fetch must not skip unsynchronized rows after reload');
  assert.equal(result.targetOnly.lastSeq,0,'Target-only cache must start normal sync from zero');
  assert.deepEqual(result.around, Array.from({length:21},(_,i)=>i+15));
  assert.deepEqual(result.edge, Array.from({length:11},(_,i)=>i+1));
  assert.deepEqual(result.missing, []);
  assert.equal(result.count, 260);
  assert.equal(result.cursor, 260);
  assert.equal(result.visible, 60);
  assert.deepEqual(result.loaded, Array.from({ length: 220 }, (_, i) => i + 1));
  assert.deepEqual(result.recent, Array.from({ length: 40 }, (_, i) => i + 221));
  // A single scene can span several batches of sparse, interleaved sequences.
  for (const legacy of [false, true]) {
    const pages = await page.evaluate(async legacy => {
      const { HistoryCache } = HistoryCacheModule;
      const cache = new HistoryCache(location.origin + '/interleaved-' + legacy);
      const store = IDBObjectStore.prototype;
      const read = store.getAllRecords;
      if (legacy) store.getAllRecords = undefined;
      try {
        await cache.write(Array.from({length: 30}, (_, i) => ({
          seq: 2 * (i + 1), role: 'user', content: 'row ' + i, scene_id: i % 3 ? 'other' : 'room',
        })), 60);
        const page = async (direction, before, after) => {
          const rows = await cache.readBefore(before, 4, row => row.scene_id === 'room', {direction, after});
          return rows.map(row => row.seq);
        };
        return {
          backward: await page('prev', 50, 8),
          forward: await page('next', 50, 8),
          partial: await page('prev', 50, 32),
          latest: await page('prev', Infinity, 0),
        };
      } finally {
        if (legacy) store.getAllRecords = read;
        cache.close();
      }
    }, legacy);
    assert.deepEqual(pages, {
      backward: [26, 32, 38, 44], forward: [14, 20, 26, 32],
      partial: [38, 44], latest: [38, 44, 50, 56],
    });
  }
  assert.deepEqual(result.oldest.map(row => [row.seq, row.content, row.scene_id, row.scene_label, row.at]), [
    [1, 'updated question', 'old', 'Known room', '2026-10-01T00:00:00Z'],
    [2, 'updated reply', 'old', 'Known room', '2026-10-01T00:00:00Z'],
  ]);
  const repaired = await page.evaluate(async () => {
    const { HistoryCache, readHistoryPage } = HistoryCacheModule;
    const cache = new HistoryCache(location.origin + '/disconnected', 'v1');
    const rows = Array.from({length: 61}, (_, i) => ({
      seq: i + 1, role: 'user', content: 'line ' + i, scene_id: i % 2 ? 'other' : 'room',
    }));
    await cache.write([...rows.slice(0, 5), ...rows.slice(40)], 61);
    const queries = [];
    const read = before => readHistoryPage(cache, before, {direction: 'prev'},
      row => row.scene_id === 'room', () => true, async after => {
        queries.push(after);
        return rows.slice(after, after + 9);
      });
    const nearest = await read(61);
    const offline = await read(41);
    const {lastSeq} = await cache.read(1);
    cache.close();
    return {
      nearest: nearest.map(row => row.seq),
      offline: offline.map(row => row.seq), queries, lastSeq,
    };
  });
  const odds = (first, count) => Array.from({length: count}, (_, i) => first + i * 2);
  assert.deepEqual(repaired, {
    nearest: odds(1, 30), offline: odds(1, 20),
    queries: [5, 14, 23, 32], lastSeq: 61,
  });
  const sparse = await page.evaluate(async () => {
    const { HistoryCache, readHistoryPage } = HistoryCacheModule;
    const cache = new HistoryCache(location.origin + '/restored');
    const row = seq => ({ seq, role: 'user', content: 'line ' + seq });
    await cache.write([2, 5, 9].map(row), 100);
    const queries = [];
    let remote = [100];
    const read = async (direction, include) => {
      const page = await readHistoryPage(cache, 12, {direction}, include, () => true, async after => {
        queries.push(after);
        return remote.filter(seq => seq > after).map(row);
      });
      return page.map(message => message.seq);
    };
    const older = await read('prev', () => true);
    const forward = await read('next', () => false);
    const scans = queries.splice(0);
    remote = [10, 100];
    const fill = await read('prev', () => true);
    cache.close();
    return { older, forward, scans, fill };
  });
  assert.deepEqual(sparse, { older: [2, 5, 9], forward: [], scans: [2, 0], fill: [2, 5, 9, 10] });
  for (const direction of ['prev', 'next']) {
    const mixed = await page.evaluate(async direction => {
      const { HistoryCache, readHistoryPage } = HistoryCacheModule;
      const cache = new HistoryCache(location.origin + '/mixed-' + direction);
      const row = seq => ({ seq, role: 'user', content: 'line ' + seq, scene_id: 'room' });
      const local = [1, 5, 9, 13, 17].map(row);
      local[2].attachmentRef = 'img_' + crypto.randomUUID();
      await cache.write(local, 99);
      const queries = [];
      const rows = await readHistoryPage(cache, 17, {after: 1, direction}, () => true, () => true,
        async (after, limit) => {
          queries.push([after, limit]);
          // 9 only exists in the local cache.
          return [3, 5, 7, 11, 13, 15, 17].filter(seq => seq > after).map(row);
        });
      const stored = await cache.read();
      cache.close();
      return { queries, seqs: rows.map(r => r.seq), saved: stored.messages.map(r => r.seq),
        attachment: rows.find(r => r.seq === 9)?.attachmentRef === local[2].attachmentRef,
        cursor: stored.lastSeq };
    }, direction);
    assert.deepEqual(mixed, { queries: [[1, 40]], seqs: odds(3, 7), saved: odds(1, 9),
      attachment: true, cursor: 99 }, direction);
  }
  const scroll = await page.evaluate(async () => {
    const { HistoryCache, readHistoryPage } = HistoryCacheModule;
    const cache = new HistoryCache(location.origin + '/scroll', 'v1');
    const row = seq => ({ seq, role: 'user', content: 'line ' + seq, scene_id: 'room' });
    const saved = Array.from({length: 41}, (_, i) => row(39505 + i * 4));
    await cache.write(saved, 39665);
    let remote = saved;
    const scan = async (direction, include, cap = 40) => {
      const queries = [];
      const rows = await readHistoryPage(cache, 39665, {after: 39505, direction}, include,
        () => true, async (after, limit) => {
          queries.push(after);
          return remote.filter(message => message.seq > after).slice(0, Math.min(limit, cap));
        });
      return { queries, seqs: rows.map(message => message.seq) };
    };
    const forward = await scan('next', () => false);
    const backward = await scan('prev', () => false);
    const capped = await scan('prev', () => false, 10);
    const older = await scan('prev', () => true);
    remote = [...saved, {...row(39510), scene_id: 'other'}, row(39602)].sort((a, b) => a.seq - b.seq);
    const fill = await scan('next', message => message.scene_id === 'room' && !saved.some(r => r.seq === message.seq), 10);
    const {lastSeq} = await cache.read(1);
    const stored = (await cache.readMessages([39510, 39602])).map(message => message.seq);
    cache.close();
    return { forward, backward, capped, older, fill, stored, lastSeq };
  });
  assert.deepEqual(scroll.forward, { queries: [39505], seqs: [] });
  assert.deepEqual(scroll.backward, { queries: [39505], seqs: [] });
  assert.deepEqual(scroll.capped, { queries: [39505, 39545, 39585, 39625], seqs: [] });
  assert.deepEqual(scroll.older, {
    queries: [39505], seqs: Array.from({length: 39}, (_, i) => 39509 + i * 4),
  });
  assert.deepEqual(scroll.fill, { queries: [39505, 39541, 39581], seqs: [39602] });
  assert.deepEqual(scroll.stored, [39510, 39602]);
  assert.equal(scroll.lastSeq, 39665);
  const migration = await page.evaluate(async () => {
    const { HistoryCache, historyCacheDatabaseName } = HistoryCacheModule;
    const endpoint = location.origin + '/legacy';
    const aliceId = 'loom:alice:' + encodeURIComponent(endpoint);
    const bobId = 'loom:bob:' + encodeURIComponent(endpoint);
    const legacy = new HistoryCache(endpoint, 'epoch-1');
    const alice = new HistoryCache(aliceId, 'epoch-1');
    const bob = new HistoryCache(bobId, 'epoch-1');
    await legacy.write([{ seq: 1, role: 'user', content: 'old' }, { seq: 2, role: 'being', content: 'previous' }], 2);
    await alice.write([{ seq: 2, role: 'being', content: 'current' }], 1);
    const before = await legacy.legacyImportAvailable(aliceId, alice);
    const cancelled = await bob.importLegacy(legacy, bobId, () => false).then(() => false, () => true);
    const counts = await alice.importLegacy(legacy, aliceId, () => true);
    const otherAvailable = await legacy.legacyImportAvailable(bobId, bob);
    const denied = await bob.importLegacy(legacy, bobId, () => true).then(() => false, () => true);
    localStorage.setItem(historyCacheDatabaseName(aliceId) + ':epoch', 'epoch-2');
    const reopened = new HistoryCache(aliceId);
    const result = {
      before, cancelled, otherAvailable, denied, counts,
      complete: await alice.legacyImportComplete(), alice: await alice.read(),
      source: (await legacy.read()).messages.map(row => row.content),
      bob: await bob.read(), next: await reopened.read(), epoch: reopened.epoch,
    };
    for (const db of [legacy, alice, bob, reopened]) db.close();
    return result;
  });
  assert.deepEqual(migration, {
    before: true, cancelled: true, otherAvailable: false, denied: true, complete: true,
    counts: { importedCount: 1, skippedCount: 1 },
    alice: { lastSeq: 1, messages: [{ seq: 1, role: 'user', content: 'old' }, { seq: 2, role: 'being', content: 'current' }] },
    source: ['old', 'previous'], bob: null, next: null, epoch: 'epoch-2',
  });
  console.log('PASS: legacy import preserves source, current rows and cursor, rejects a second account and isolates the next history epoch.');
  const overlap = await page.evaluate(async () => {
    const { HistoryCache } = HistoryCacheModule;
    const endpoint = location.origin + '/legacy-overlap';
    const target = 'loom:alice:' + encodeURIComponent(endpoint);
    const rows = Array.from({ length: 500 }, (_, i) => ({
      seq: i + 1, role: 'user', content: String(i + 1),
    }));
    const results = [];
    for (const epoch of ['partial', 'synced']) {
      const legacy = new HistoryCache(endpoint, epoch);
      const cache = new HistoryCache(target, epoch);
      await legacy.write(rows.slice(0, 300), 300);
      await cache.write(rows.slice(100), 500);
      const before = await legacy.legacyImportAvailable(target, cache);
      if (epoch === 'synced') await cache.write(rows.slice(0, 100), 500);
      const visible = await legacy.legacyImportAvailable(target, cache);
      const counts = await cache.importLegacy(legacy, target, () => true);
      results.push({ before, visible, counts, complete: await cache.legacyImportComplete() });
      legacy.close();
      cache.close();
    }
    return results;
  });
  assert.deepEqual(overlap, [
    { before: true, visible: true, counts: { importedCount: 100, skippedCount: 200 }, complete: true },
    { before: true, visible: false, counts: { importedCount: 0, skippedCount: 300 }, complete: true },
  ]);
  console.log('PASS: real IndexedDB unions pages by seq, preserves scene metadata, retains 260 rows across reopen and loads all 220 old-scene rows.');
} finally { await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
