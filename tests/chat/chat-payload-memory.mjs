import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { standaloneChat } from '../support/standalone-chat.mjs';

const assets = await standaloneChat(undefined, { inspectSession: true });
const count = 400;
let rows = Array.from({ length: count }, (_, i) => ({
  seq: i + 1,
  role: i % 2 ? 'being' : 'user',
  scene_id: 'memory',
  at: new Date().toISOString(),
  content: 'row ' + (i + 1) + ' ' + 'abcdefgh '.repeat(125) + ' end-' + (i + 1),
}));
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (assets.has(url.pathname)) {
    res.setHeader(
      'Content-Type',
      url.pathname.endsWith('.js')
        ? 'text/javascript'
        : url.pathname.endsWith('.css')
          ? 'text/css'
          : 'text/html;charset=utf-8',
    );
    return res.end(assets.get(url.pathname));
  }
  const json = (data) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(data));
  };
  if (url.pathname === '/api/history') {
    const after = Number(url.searchParams.get('after') ?? 0);
    return json({
      messages: rows.filter((r) => r.seq > after).slice(0, Number(url.searchParams.get('limit'))),
    });
  }
  if (url.pathname === '/api/stream/active') return res.writeHead(204).end();
  if (url.pathname === '/api/status') return json({ being_name: 'Willow' });
  return json({});
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: 860 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('beings:show-reasoning', 'true');
    window.stepReads = 0;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'steps') window.stepReads++;
      return get.call(this, key);
    };
  });
  await page.goto(
    'http://127.0.0.1:' +
      server.address().port +
      '/chat.html?scene_id=memory&history_limit=' +
      count,
  );
  await page.waitForFunction(
    () =>
      window.session?.state.items.length === 80 &&
      window.session.state.items.filter((item) => item.archived).length === 40,
  );
  const stats = () =>
    page.evaluate(() => {
      const messages = window.session.state.items.filter(
        (item) => item.kind === 'message' && item.historySeq,
      );
      return {
        total: messages.length,
        resident: messages.filter((item) => !item.archived).length,
        retained: messages.filter(
          (item) => item.archived && (item.text.length > 240 || item.persistedText),
        ).length,
        mounted: document.querySelectorAll('.message').length,
        reads: window.stepReads,
      };
    });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const first = await stats();
  assert.equal(first.total, 80);
  assert.equal(first.retained, 0);
  assert.ok(first.resident <= 40);
  assert.ok(first.mounted > 0 && first.mounted < 10,
    'Release the initial measurement rows before the reader starts scrolling');
  // Search jumps reinsert cached context outside the live window.
  await page.evaluate(async () => {
    const { runtime } = window.session;
    const cache = runtime.historySearchCache();
    const rows = await cache.readMessages([101, 102, 103]);
    if (rows.length !== 3) throw Error('Missing search context');
    runtime.revealHistory(rows);
  });
  await page.waitForFunction(
    () =>
      window.session.state.items.length === 80 &&
      !window.session.runtime.historySearchCache().hasStored(101),
  );
  async function scrollToFirst(target = page) {
    await target.locator('#messages').hover();
    const first = target.locator('[data-history-seq="1"]');
    for (let i = 0; i < count / 20 && !(await first.count()); i++) {
      await target.mouse.wheel(0, -1000000);
      await target.waitForTimeout(130);
    }
    await first.getByText('end-1', { exact: false }).first().waitFor();
  }
  await scrollToFirst();
  const reasoning = 'thinking-[rs1:Ab_-9=] ' + 'z'.repeat(14000) + ' [rs1:second]';
  await page.evaluate((reasoning) => {
    const { state } = window.session;
    state.items.splice(1, 0, {
      kind: 'run',
      id: 'memory-run',
      progressMessageId: state.items[0].id,
      sceneId: 'memory',
      start: 1,
      end: 1001,
      label: 'done',
      hint: '',
      arg: '',
      status: 'done',
      entries: [
        {
          type: 'tool',
          name: 'memory-tool',
          done: true,
          arg: 'input-brief',
          result: 'output-brief',
          inputDetail: 'input-' + 'i'.repeat(12000),
          resultDetail: 'result-' + 'r'.repeat(19000),
        },
        { type: 'think', done: true, preview: 'thinking-[rs1:Ab_-9=]', text: reasoning },
      ],
    });
    state.changed();
  }, reasoning);
  await page.waitForFunction(() =>
    window.session.state.items
      .find((item) => item.id === 'memory-run')
      ?.entries.every(
        (entry) => entry.readDetail && !entry.text && !entry.inputDetail && !entry.resultDetail,
      ),
  );
  assert.ok((await page.locator('[data-history-seq="1"]').innerText()).includes('end-1'));
  const older = await stats();
  assert.equal(older.retained, 0);
  assert.ok(older.total < 240, 'Old indexes must be evicted even while reading');
  assert.equal(
    await page.evaluate(() => window.session.runtime.historySearchCache().hasStored(250)),
    false,
  );
  assert.ok(older.resident <= 100);
  assert.equal(older.reads, 0);
  const ticks = page.locator('.chat-index-tick');
  await ticks.first().waitFor();
  assert.ok((await ticks.count()) <= 40, 'Mount only the visible question index');
  await ticks.first().focus();
  for (const [key, seq] of [
    ['End', count - 1],
    ['ArrowUp', count - 3],
    ['Home', 1],
  ]) {
    await page.keyboard.press(key);
    await page.waitForFunction(
      (seq) => document.activeElement?.getAttribute('aria-label')?.includes('row ' + seq + ' '),
      seq,
    );
  }
  await page.keyboard.press('Escape');
  const run = page.locator('.run-activity');
  await run.locator(':scope > summary').click();
  assert.equal(await page.evaluate(() => window.stepReads), 0);
  const tool = run.locator('.run-entry[data-tool]');
  await tool.locator('summary').click();
  await tool.locator('pre').last().waitFor();
  assert.deepEqual(await tool.locator('pre').allTextContents(), [
    'input-' + 'i'.repeat(12000),
    'result-' + 'r'.repeat(19000),
  ]);
  assert.equal(await page.evaluate(() => window.stepReads), 1);
  await tool.locator('summary').click();
  await tool.locator('pre').last().waitFor({ state: 'detached' });
  await tool.locator('summary').click();
  await tool.locator('pre').last().waitFor();
  assert.equal(await page.evaluate(() => window.stepReads), 2);
  const thought = run.locator('.run-entry:not([data-tool])');
  assert.equal(await thought.locator('.run-entry-chip').innerText(), 'thinking-…');
  await thought.locator('summary').click();
  const displayed = 'thinking-… ' + 'z'.repeat(14000) + ' …';
  await thought.locator('.run-entry-detail').getByText(displayed, { exact: true }).waitFor();
  await thought.locator('summary').click();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copied = JSON.parse(text);
    };
  });
  const firstBubble = page.locator('[data-history-seq="1"] .message-bubble-body');
  await firstBubble.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制对话流 JSON', exact: true }).click();
  await page.waitForFunction(() => window.copied);
  const exported = await page.evaluate(() => window.copied.timeline);
  const steps = exported.find((item) => item.kind === 'run').entries;
  assert.equal(steps[0].resultDetail, 'result-' + 'r'.repeat(19000));
  assert.equal(steps[1].text, reasoning);
  assert.equal(exported[0].text, rows[0].content);
  async function backToLatest() {
    await page.locator('#chat-jump-latest').click();
    await page.waitForFunction(
      () =>
        window.session.state.items.length === 80 &&
        window.session.state.items.filter((item) => item.archived).length === 40 &&
        !window.session.state.items.some((item) => item.id === 'memory-run'),
    );
    await page.locator(`[data-history-seq="${count}"]`).waitFor();
  }
  await backToLatest();
  const latest = await stats();
  assert.equal(latest.retained, 0);
  assert.equal(latest.resident, 40);
  const input = page.locator('#input');
  const blockRules = () =>
    input.evaluate((el) => el.editor.markdown.instance.defaults.extensions.block.length);
  const initialRules = await blockRules();
  await input.evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '**draft**\n\n- [x] complete');
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await input.locator('strong').waitFor();
  await page.evaluate(async () => {
    const { runtime } = window.session;
    await runtime.selectScene({ sceneId: 'empty', strict: true });
    await runtime.selectScene({ sceneId: 'memory', strict: true });
  });
  assert.equal(await input.locator('strong').textContent(), 'draft');
  assert.equal(await input.locator('input[type="checkbox"]').isChecked(), true);
  assert.equal(await blockRules(), initialRules, 'Scene changes must not accumulate Markdown rules');
  await input.fill('');
  await scrollToFirst();
  await page.waitForFunction(() =>
    window.session.state.items.some((item) => item.id === 'memory-run'),
  );
  const restored = await page.evaluate(async () => {
    const runs = window.session.state.items.filter((item) => item.id === 'memory-run');
    if (runs.length !== 1 || runs[0].entries[0].result !== 'output-brief')
      throw Error('Lost or duplicated summary');
    const entry = runs[0].entries[1];
    return (await entry.readDetail()).text;
  });
  assert.equal(restored, reasoning);
  // Abort the actual write transaction. The pending payload must survive unchanged.
  const kept = await page.evaluate(async () => {
    const { state } = window.session;
    const add = IDBObjectStore.prototype.add;
    const entry = {
      type: 'tool',
      done: true,
      name: 'write-failure',
      resultDetail: 'available after abort',
    };
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error('Expected an aborted step transaction')),
        5000,
      );
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name !== 'steps') return add.apply(this, args);
        IDBObjectStore.prototype.add = add;
        this.transaction.addEventListener('abort', () => {
          clearTimeout(deadline);
          resolve();
        });
        this.transaction.abort();
      };
      state.items.splice(1, 0, {
        kind: 'run',
        id: 'failed-write',
        sceneId: 'memory',
        start: 1,
        end: 1000,
        status: 'done',
        label: '',
        arg: '',
        hint: '',
        entries: [entry],
      });
      window.session.runtime.revealHistory([
        { seq: state.items.length + 1, role: 'being', scene_id: 'memory', content: 'test update' },
      ]);
    });
    return entry.resultDetail;
  });
  assert.equal(kept, 'available after abort');
  const traceNames = () =>
    page.evaluate(async () =>
      (await indexedDB.databases())
        .map(({ name }) => name)
        .filter((name) => name.startsWith('portal-session-trace-')),
    );
  assert.equal((await traceNames()).length, 1);
  const url = new URL(page.url());
  await page.goto(url.origin + '/cache-probe');
  await page.waitForFunction(
    async () =>
      !(await indexedDB.databases()).some(({ name }) => name.startsWith('portal-session-trace-')),
  );
  assert.deepEqual(await traceNames(), []);
  // A fresh profile has no fallback copy. Failed history writes cannot evict any original.
  const cold = await browser.newPage();
  cold.on('pageerror', (error) => errors.push(error.message));
  await cold.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'messages') return put.apply(this, args);
      this.transaction.addEventListener('abort', () => {
        IDBObjectStore.prototype.put = put;
        window.writeAborted = true;
      });
      this.transaction.abort();
    };
  });
  url.searchParams.set('history_limit', '80');
  await cold.goto(url.href);
  await cold.waitForFunction(() => window.writeAborted && window.session.state.items.length >= 80);
  assert.deepEqual(
    await cold.evaluate(() =>
      window.session.state.items.filter((item) => item.kind === 'message').map((item) => item.text),
    ),
    rows.slice(0, 80).map((row) => row.content),
  );
  // A later successful commit in an empty scene cannot evict the aborted batch.
  await cold.evaluate(() => window.session.runtime.selectScene({ sceneId: 'empty', strict: true }));
  await cold.waitForFunction((seq) => window.session.runtime.historySearchCache().hasStored(seq), count);
  assert.deepEqual(
    await cold.evaluate(() => window.session.state.items.slice(0, 80).map((item) => item.text)),
    rows.slice(0, 80).map((row) => row.content),
  );
  await cold.close();

  // The selected scene has no rows, but history from other scenes keeps arriving.
  const empty = await browser.newPage();
  empty.on('pageerror', (error) => errors.push(error.message));
  const allRows = rows;
  rows = allRows.slice(0, 80);
  await empty.goto(url.href);
  await empty.locator('[data-history-seq="80"]').waitFor();
  await empty.evaluate(() => window.session.runtime.selectScene({ sceneId: 'empty', strict: true }));
  await empty.locator('[data-history-seq]').first().waitFor({ state: 'detached' });
  await empty.locator('#input').fill('empty scene draft');
  for (const size of [180, count]) {
    // A wheel gesture on the empty pane must not pin the other scene's history.
    if (size === count) await empty.locator('#messages').dispatchEvent('wheel', { deltaY: -1 });
    rows = allRows.slice(0, size);
    await empty.evaluate(() => window.session.runtime.refreshHistory());
    await empty.waitForFunction((seq) => window.session.runtime.historySearchCache().hasStored(seq), size);
    const snapshot = await empty.evaluate(async () => {
      const { state, runtime } = window.session;
      const saved = await runtime.historySearchCache().read(Infinity, false);
      return {
        total: state.items.length,
        resident: state.items.filter((item) => !item.archived).length,
        bodies: saved.messages.map((row) => row.content),
      };
    });
    assert.equal(snapshot.total, 80, 'Release committed rows even in an empty conversation');
    assert.equal(snapshot.resident, 40);
    assert.deepEqual(snapshot.bodies, rows.map((row) => row.content));
    assert.equal(await empty.locator('[data-history-seq]').count(), 0);
  }
  await empty.route('**/api/history**', (route) => route.fulfill({ json: { messages: [] } }));
  await empty.evaluate(() => window.session.runtime.selectScene({ sceneId: 'memory', strict: true }));
  await empty.locator(`[data-history-seq="${count}"]`).waitFor();
  await scrollToFirst(empty);
  await empty.evaluate(() => window.session.runtime.selectScene({ sceneId: 'empty', strict: true }));
  assert.equal(await empty.locator('#input').innerText(), 'empty scene draft');
  await empty.close();

  // Exercise the desktop coordinator as well as the mounted bubbles. A small
  // DOM alone does not prevent a background fetch for every historical file.
  // Also include an older unresolved supplemental audio attachment to ensure it
  // neither traps upward pagination nor refetches its transcript on remount.
  const desktop = await browser.newPage({ viewport: { width: 1080, height: 860 } });
  desktop.on('pageerror', (error) => errors.push(error.message));
  await desktop.addInitScript(() => {
    const request = window.fetch;
    window.fetch = (url, init) => request(String(url).replace('beings://chat/', '/'), init);
  });
  const details = [];
  const delayedFiles = Promise.withResolvers();
  let transcriptFetches = 0;
  const supplementalAudioId = 'msg_' + 'f'.repeat(64);
  const files = rows.map((row, i) => i % 2 ? row : {
    ...row, content: '[attachment-message:v1:msg_' + String(row.seq).padStart(64, '0') + ']',
  });
  await desktop.route('**/api/history**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const afterParam = params.get('after');
    const limit = Number(params.get('limit') || 100);
    const matches = afterParam === null
      ? files.slice(-limit)
      : files.filter(row => row.seq > Number(afterParam)).slice(0, limit);
    return route.fulfill({ json: { messages: matches } });
  });
  await desktop.route('**/api/attachments/att_voice/parsed**', (route) => {
    transcriptFetches++;
    return route.fulfill({ json: {
      attachment_id: 'att_voice',
      parse_result_id: 'res_voice',
      segments: [{ text: '早期语音附件转写正文' }],
      next_cursor: null,
    } });
  });
  await desktop.route('**/api/local-downloads**', (route) =>
    route.fulfill({ json: { downloaded: false } }));
  const supplementalAudio = {
    version: 1,
    message_id: supplementalAudioId,
    channel: 'weixin',
    scene_id: 'memory',
    scene_label: 'Memory',
    created_at: 1,
    delivery_status: 'pending',
    parts: [{
      type: 'attachment',
      attachment_id: 'att_voice',
      name: 'voice-note.mp3',
      mime: 'audio/mpeg',
      size: 4096,
      parse_status: 'ready',
      parse_result_id: 'res_voice',
    }],
  };
  await desktop.route('**/api/attachment-messages**', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    if (id === 'attachment-messages')
      return route.fulfill({ json: { messages: [supplementalAudio], next_cursor: null } });
    if (id === supplementalAudioId) return route.fulfill({ json: supplementalAudio });
    const seq = Number(id.slice(4));
    details.push(seq);
    if (seq === 393) return delayedFiles.promise.then(() => route.fulfill({ json: {
      version: 1, message_id: id, channel: 'portal', scene_id: 'memory', created_at: 1,
      delivery_status: 'accepted',
      parts: Array.from({ length: 4 }, (_, i) => ({
        type: 'attachment', attachment_id: 'att_doc_' + i, name: 'doc-' + i + '.pdf',
        mime: 'application/pdf', size: 1200, parse_status: 'ready',
      })),
    } }));
    return route.fulfill({ json: {
      version: 1, message_id: id, channel: 'portal', scene_id: 'memory', created_at: 1,
      delivery_status: 'accepted', parts: [{ type: 'text', text: 'attachment body ' + seq }],
    } });
  });
  const desktopUrl = new URL(url);
  desktopUrl.searchParams.set('history_scope', 'https://example.invalid/memory');
  desktopUrl.searchParams.set('desktop_probe', '1');
  desktopUrl.searchParams.set('history_limit', '100');
  await desktop.goto(desktopUrl.href);
  await desktop.waitForFunction(() => {
    const state = window.session?.state;
    return state?.desktop &&
      state.items.some(row => row.id === 'attachment-' + 'msg_' + 'f'.repeat(64)) &&
      state.items.find(row => row.historySeq === 399)?.attachmentViews?.length;
  });
  assert.equal(await desktop.locator('.attachment-audio-card').count(), 0,
    'Leading supplemental audio must stay behind unloaded older Heart pages');
  assert.ok(details.length < 40, 'Do not fetch attachments outside the initial window');
  assert.ok(!details.includes(1));
  // Hold the file list until its placeholder straddles the reading boundary.
  const placeholder = desktop.locator('[data-history-seq="393"] .attachment-fallback');
  // Scroll without wheel momentum so only the delayed file response changes
  // the measured rows. The following pagination tests still use the mouse.
  const messages = desktop.locator('#messages');
  for (let step = 0; step < 10 && !(await placeholder.count()); step++) {
    await messages.evaluate(async el => {
      el.scrollBy({ top: -350, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  }
  await placeholder.waitFor();
  const next = desktop.locator('[data-history-seq="394"]');
  const { y, mounted } = await messages.evaluate(async el => {
    const deadline = performance.now() + 10000;
    let previous, stable = 0;
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame);
      const node = el.querySelector('[data-history-seq="393"] .attachment-fallback');
      const reply = el.querySelector('[data-history-seq="394"]');
      if (!node || !reply) { stable = 0; continue; }
      const delta = node.getBoundingClientRect().top - el.getBoundingClientRect().top
        - parseFloat(getComputedStyle(el).scrollPaddingTop) + 12;
      if (Math.abs(delta) >= 1) {
        el.scrollTop += delta;
        stable = 0;
        continue;
      }
      const y = reply.getBoundingClientRect().top;
      stable = y === previous ? stable + 1 : 0;
      previous = y;
      if (stable >= 3) return { y, mounted: !!el.querySelector('[data-history-seq="371"]') };
    }
    throw new Error('Attachment placeholder and next reply did not settle at the reading boundary');
  });
  // Probe beyond the 18 retained neighbours but inside the body prefetch window.
  assert.equal(mounted, false);
  const wasPrefetched = details.includes(371);
  delayedFiles.resolve();
  await desktop.locator('[data-history-seq="393"] .attachment-card').nth(3).waitFor();
  const shift = await next.evaluate(async (node, y) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return node.getBoundingClientRect().top - y;
  }, y);
  console.log('Late file card shift', shift, {wasPrefetched});
  assert.ok(Math.abs(shift) < 1, 'A late file list must not move the next visible reply');
  assert.ok(wasPrefetched, 'Read nearby file metadata before mounting its bubble');
  const roundTrip = await desktop.locator('#messages').evaluate(async el => {
    const tick = () => new Promise(requestAnimationFrame);
    const reply = () => el.querySelector('[data-history-seq="394"]');
    const before = reply().getBoundingClientRect().top;
    for (const delta of [-210, 210, -210, 210, -210, 210]) {
      for (let i = 0; i < 30; i++) {
        el.scrollTop += delta;
        await tick();
      }
      await tick();
      if (delta < 0 && reply()) throw new Error('Expected the file and reply to unmount');
    }
    return reply().getBoundingClientRect().top - before;
  });
  console.log('File scroll round trip', roundTrip);
  assert.equal(details.filter(seq => seq === 393).length, 1, 'Share the pending read and reuse its result on remount');
  assert.ok(Math.abs(roundTrip) < 3, 'Remounting file cards should preserve the reading position');
  await desktop.evaluate(() => {
    window.skeletonMounts = 0;
    const target = document.querySelector('#messages');
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof Element && (node.matches('.scene-loading-bubble') || node.querySelector('.scene-loading-bubble')))
            window.skeletonMounts++;
    }).observe(target, { childList: true, subtree: true });
  });
  // Scroll gently across the cached archived page boundary first: pre-hydration must reveal real rows without skeletons.
  await desktop.locator('#messages').hover();
  for (let step = 0; step < 6; step++) {
    await desktop.mouse.wheel(0, -420);
    await desktop.waitForTimeout(60);
  }
  assert.equal(await desktop.evaluate(() => window.skeletonMounts), 0,
    'Cached page expansion must pre-hydrate bodies without flashing skeleton bubbles');
  for (let i = 0; i < count / 10 && !(await desktop.locator('[data-history-seq="1"]').count()); i++) {
    await desktop.mouse.wheel(0, -1000000);
    await desktop.waitForTimeout(130);
  }
  await desktop.locator('[data-history-seq="1"] .attachment-message').waitFor();
  await desktop.waitForFunction(() =>
    window.session.state.items.find(row => row.historySeq === 1)?.attachmentViews?.length);
  assert.equal(details.filter(seq => seq === 1).length, 1);
  // Once Heart history reaches seq 1, the older supplemental audio card and its transcript appear cleanly.
  await desktop.mouse.wheel(0, -1000000);
  await desktop.locator('.attachment-audio-card').waitFor();
  await desktop.getByText('早期语音附件转写正文', { exact: true }).waitFor();
  assert.equal(transcriptFetches, 1);
  // Scroll far enough down to unmount the virtualized audio row, then return: transcript must reuse memory cache.
  for (let step = 0; step < 8 && await desktop.locator('.attachment-audio-card').count(); step++) {
    await desktop.mouse.wheel(0, 1200);
    await desktop.waitForTimeout(60);
  }
  assert.equal(await desktop.locator('.attachment-audio-card').count(), 0);
  for (let step = 0; step < 10 && !(await desktop.locator('.attachment-audio-card').count()); step++) {
    await desktop.mouse.wheel(0, -1200);
    await desktop.waitForTimeout(60);
  }
  await desktop.getByText('早期语音附件转写正文', { exact: true }).waitFor();
  assert.equal(transcriptFetches, 1, 'Remounting an audio card must reuse its cached transcript without refetching');
  await desktop.close();

  // Every even sequence belongs to another scene. Those gaps must not hide
  // the evicted middle of this conversation on the way back to recent rows.
  rows = rows.map(({ seq, at }) => ({
    seq,
    at,
    scene_id: seq % 2 ? 'memory' : 'other',
    role: seq % 4 < 2 ? 'user' : 'being',
    content: `row ${seq}\n\nsecond\n\nend-${seq}`,
  }));
  const mixed = await browser.newPage();
  mixed.on('pageerror', (error) => errors.push(error.message));
  url.searchParams.set('history_limit', String(count));
  await mixed.goto(url.href);
  await mixed.locator('[data-history-seq="399"]').waitFor();
  await scrollToFirst(mixed);
  const { seen, scans } = await mixed.locator('#messages').evaluate(async (el) => {
    const cache = window.session.runtime.historySearchCache();
    const read = cache.readBefore.bind(cache);
    let scans = 0;
    // Change the visible window while a real IndexedDB result is in flight.
    cache.readBefore = async (...args) => {
      scans++;
      const page = await read(...args);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return page;
    };
    const seen = new Set();
    for (let i = 0; i < 80 && !seen.has(321); i++) {
      for (const row of el.querySelectorAll('.message')) seen.add(Number(row.dataset.historySeq));
      el.scrollTop += i >= 20 && i < 24 ? -500 : 500;
      await new Promise(requestAnimationFrame);
    }
    return { seen: [...seen], scans };
  });
  assert.ok(seen.includes(321), 'Must reach the recent page');
  assert.deepEqual(
    seen.filter((seq) => seq <= 321),
    rows.filter((row) => row.scene_id === 'memory' && row.seq <= 321).map((row) => row.seq),
    'Changing direction must keep every message in the current scene reachable',
  );
  assert.ok(scans < 20, `Should reuse the intervening scene information, saw ${scans} scans`);
  await mixed.close();

  // Restoring tool rows used to move the prefetch boundary back and forth
  // even after the last wheel event. A stable bubble alone can hide that loop.
  rows = rows.map(({ seq, at }) => ({
    seq, at, scene_id: 'memory', role: seq % 2 ? 'user' : 'being',
    content: 'row ' + seq + (seq % 5 === 1 ? '\n\nparagraph'.repeat(20) : ''),
  }));
  const tools = await browser.newPage({ viewport: { width: 1100, height: 680 } });
  tools.on('pageerror', (error) => errors.push(error.message));
  await tools.goto(url.href);
  await tools.waitForFunction(() => window.session?.state.items.length === 80);
  await tools.evaluate(() => {
    document.querySelector('.chat-root').dataset.chatLayout = 'flow';
    const { state } = window.session;
    for (const item of [...state.items]) {
      if (item.role !== 'user') continue;
      state.items.splice(state.items.indexOf(item) + 1, 0, {
        kind: 'run', id: 'run-' + item.id, progressMessageId: item.id, sceneId: item.sceneId,
        start: 1, end: 1001, status: 'done', label: 'done', hint: '', arg: '',
        entries: [{ type: 'tool', name: 'memory-tool', done: true, arg: 'input', result: 'output' }],
      });
    }
    state.changed();
  });
  await tools.waitForFunction(() => {
    const runs = window.session.state.items.filter(item => item.kind === 'run');
    return runs.length > 0 && runs.length < 20;
  });
  const transcript = tools.locator('#messages');
  await tools.locator('[data-history-seq="400"]').waitFor();
  await transcript.hover();
  await tools.mouse.wheel(0, -22);
  // Tool rows can already put the last message past index 40 before the
  // browser applies the wheel delta. Measure the next scroll only after both.
  await tools.waitForFunction(() => {
    const el = document.querySelector('#messages');
    return el.scrollHeight - el.scrollTop - el.clientHeight >= 21 &&
      Number(el.querySelector('[data-history-seq="400"]')?.closest('[data-index]').dataset.index) > 40;
  });
  const settled = await transcript.evaluate(async el => {
    const tick = () => new Promise(requestAnimationFrame);
    const scroll = el.scrollTo.bind(el);
    let writes = 0;
    el.scrollTo = (...args) => {
      writes++;
      scroll(...args);
    };
    const anchor = el.querySelector('[data-history-seq="396"]');
    const before = anchor.getBoundingClientRect().top;
    el.scrollTop -= 850;
    for (let i = 0; i < 12; i++) await tick();
    const initial = writes;
    for (let i = 0; i < 16; i++) await tick();
    return { idleWrites: writes - initial, shift: anchor.getBoundingClientRect().top - before };
  });
  assert.ok(Math.abs(settled.shift - 850) < 2, JSON.stringify(settled));
  assert.equal(settled.idleWrites, 0, 'Tool restoration must settle after scrolling stops');
  await tools.close();

  // Background messages push the current scene outside the global live buffer.
  // Three activity rows cross the two-page memory limit if counted as messages.
  rows = Array.from({ length: 40 }, (_, i) => ({
    seq: i + 1, scene_id: 'memory', role: i % 2 ? 'being' : 'user',
    content: 'row ' + (i + 1) + (i % 2 ? '\n\nParagraph '.repeat(3) : ''),
    at: '2026-10-01T08:00:00Z',
  }));
  const resize = await browser.newPage({ viewport: { width: 1280, height: 680 } });
  resize.on('pageerror', (error) => errors.push(error.message));
  await resize.goto(url.href);
  await resize.locator('[data-history-seq="40"]').waitFor();
  await resize.evaluate(() => {
    const { state } = window.session;
    const anchor = state.items.find(item => item.historySeq === 9);
    const runs = Array.from({ length: 3 }, (_, i) => ({
      kind: 'run', id: 'resize-run-' + i, progressMessageId: anchor.id, sceneId: anchor.sceneId,
      start: i + 1, end: 1001, status: 'done', label: 'done', hint: '', arg: '',
      entries: [{ type: 'tool', name: 'memory-tool', done: true, arg: 'input', result: 'output' }],
    }));
    state.items.splice(state.items.indexOf(anchor) + 1, 0, ...runs);
    state.changed();
  });
  rows.push(...rows.slice(0, 38).map(row => ({ ...row, scene_id: 'other', seq: row.seq + 40 })));
  await resize.evaluate(() => window.session.runtime.refreshHistory());
  await resize.waitForFunction(() => {
    const { items } = window.session.state;
    return items.find(item => item.historySeq === 9)?.archived && !items.some(item => item.kind === 'run');
  });
  assert.equal(await resize.evaluate(() => window.session.state.items[0].historySeq), 1,
    'Archiving activity must not evict the first message of the active scene');
  await resize.evaluate(() => {
    window.bodyReads = 0;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) {
      if (this.name === 'messages' && args[0] === 9) window.bodyReads++;
      return get.apply(this, args);
    };
  });
  await resize.setViewportSize({ width: 1920, height: 1280 });
  await resize.waitForFunction(() => window.bodyReads > 0);
  const restoredTool = await resize.evaluate(async () => {
    for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame);
    const { items } = window.session.state;
    return { reads: window.bodyReads, runs: items.filter(item => item.kind === 'run').map(item => item.id) };
  });
  assert.deepEqual(restoredTool, { reads: 1, runs: ['resize-run-0', 'resize-run-1', 'resize-run-2'] },
    'Resizing must restore the message and all its activity only once');
  await resize.close();
  assert.deepEqual(errors, []);
  console.log('PASS body eviction, reverse read, tool detail demand, reopen and scene switch', {
    first,
    older,
    latest,
    scans,
  });
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
