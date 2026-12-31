import assert from 'node:assert/strict';
import { waitForChatReady } from '../support/desktop.mjs';

export async function checkHistoryRefresh(application, page) {
  await page.addInitScript(() => {
    window.readOutbox = async () => {
      const read = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const db = await read(indexedDB.open('portal-scene-outbox'));
      try { return await read(db.transaction('sends').objectStore('sends').getAll()); }
      finally { db.close(); }
    };
  });
  const text = '会议改到周五下午';
  const refresh = page.getByRole('button', { name: '刷新 Being 对话', exact: true });
  const messages = page.locator('#messages');
  const ready = () => page.locator('#messages[aria-busy="false"]').waitFor();
  const answer = messages.getByText(text, { exact: true });
  const create = async (name, releasePending) => {
    const id = await page.evaluate(async name => {
      const app = window.fixtureApp;
      app.setSceneCreationEnabled(true);
      await app.changeChatSession('create', name);
      return app.snapshot.chatScene.scene_id;
    }, name);
    if (releasePending) await releasePending();
    await messages.locator('.chat-scope-empty').waitFor();
    assert.equal(await messages.locator('.message').count(), 0);
    return id;
  };
  const sample = async stage => {
    const result = await messages.evaluate(async (el, text) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rows = [...el.querySelectorAll('.message.being')];
      const body = rows.map(row => row.querySelector('.message-bubble-body')?.innerText.trim());
      const row = rows.find(row => row.innerText.includes(text));
      const bubble = row?.querySelector('.message-bubble-body').getBoundingClientRect();
      const dock = document.querySelector('#input-area').getBoundingClientRect();
      return {
        visible: !!bubble && bubble.top >= el.getBoundingClientRect().top && bubble.bottom <= dock.top,
        body, scrollTop: el.scrollTop, max: el.scrollHeight - el.clientHeight,
        y: row ? Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top) : null,
        seq: row?.dataset.historySeq, sameReader: el === window.reader,
        sameSession: window.fixtureApp.chatSource === window.source,
        busy: el.ariaBusy, status: el.querySelector('.chat-refresh-status,.chat-scope-empty,.chat-scene-loading')?.innerText,
        activity: Object.values(window.fixtureApp.chatSceneActivity),
      };
    }, text);
    console.log(stage, JSON.stringify(result));
    if (stage.startsWith('empty '))
      await page.screenshot({path: `test-results/chat/refresh-${stage.split(' ')[1]}.png`, scale: 'css'});
    return result;
  };
  // Freeze the first upstream snapshot before allowing a later stream or scene change.
  const holdRefresh = async () => {
    await application.evaluate(() => {
      const f = globalThis.fixture;
      const gate = Promise.withResolvers();
      f.entered = Promise.withResolvers();
      f.held = [];
      f.hold = () => {
        f.held.push(f.history.length);
        f.entered.resolve();
        return gate.promise;
      };
      f.release = gate.resolve;
    });
    const requested = page.waitForRequest(r => r.url().includes('/api/history?'));
    await refresh.click();
    await requested;
    await page.locator('#messages[aria-busy="true"]').waitFor();
    const rows = await application.evaluate(async () => {
      await globalThis.fixture.entered.promise;
      return globalThis.fixture.held;
    });
    console.log('held GET /api/history rows=' + JSON.stringify(rows));
    return rows[0];
  };
  const release = async () => {
    await application.evaluate(() => { delete globalThis.fixture.hold; globalThis.fixture.release(); });
    await ready();
  };
  const results = [];
  for (const mode of ['empty', 'full', 'late']) {
    const scene = await create(mode);
    const question = '并发核对会议安排。' + '请逐项核对会议时间和参会人的日程。'.repeat(100);
    const sending = page.waitForResponse(r => r.url().endsWith('/api/chat/stream'));
    await page.locator('#input').fill(question);
    await page.locator('#send-btn').click();
    await sending;
    if (mode === 'late') assert.equal(await holdRefresh(), 0);
    const stopped = page.waitForResponse(r => r.url().includes('/api/history?'));
    await application.evaluate((_, { scene, text }) => {
      const stream = globalThis.fixture.streams.get(scene);
      for (const [event, data] of [['content_block_delta', {delta:{text}}], ['message_stop', {}]]) {
        stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify({...data, scene_id:scene})}\n\n`));
      }
      stream.close();
    }, { scene, text });
    await answer.waitFor();
    if (mode !== 'late') await stopped;
    await page.waitForFunction(() => !Object.values(window.fixtureApp.chatSceneActivity).includes('replying'));
    await messages.evaluate(el => {
      window.reader = el;
      window.source = window.fixtureApp.chatSource;
      el.scrollTop = el.scrollHeight - el.clientHeight - 16;
    });
    const before = await sample(mode + ' before');
    assert.deepEqual(before.body, [text]);
    assert.ok(before.visible);
    assert.ok(before.scrollTop > 0 && before.scrollTop < before.max);
    const persist = () => application.evaluate((_, {scene, text}) => {
      const {history, requests} = globalThis.fixture;
      const at = new Date().toISOString();
      history.push({seq:1, role:'user', scene_id:scene, content:requests.at(-1).message, at},
        {seq:2, role:'being', scene_id:scene, content:text, from:'final', at});
    }, {scene, text});
    if (mode === 'full') await persist();
    if (mode !== 'late') assert.equal(await holdRefresh(), mode === 'full' ? 2 : 0);
    const pending = await sample(mode + ' pending');
    await release();
    await stopped;
    const after = await sample(mode + ' settled');
    if (mode !== 'full') {
      await persist();
      await refresh.click();
    }
    await messages.locator('.message.being[data-history-seq="2"]').waitFor();
    await ready();
    const restored = await sample(mode + ' synced');
    if (mode === 'full') {
      // A cached answer cannot turn a failed manual read into success.
      await observeRefreshes(page);
      await application.evaluate(() => { globalThis.fixture.historyError = true; });
      const failed = page.waitForResponse(r => r.url().includes('/api/history?') && r.status() === 503);
      await refresh.click();
      await failed;
      await page.waitForFunction(() => window.refreshes.length === 1);
      assert.equal(await page.evaluate(() => window.refreshes[0].ok), false);
      await ready();
      const offline = await sample('cached 503');
      assert.deepEqual(offline.body, [text]);
      assert.equal(offline.scrollTop, before.scrollTop);
      assert.equal(offline.y, before.y);
      const alert = page.locator('#toast[role="alert"]');
      assert.equal(await alert.isVisible(), true, 'Desktop must surface a failed refresh over cached history');
      assert.match(await alert.innerText(), /刷新对话失败/);
      await application.evaluate(() => { globalThis.fixture.historyError = false; });
      const recovered = page.waitForResponse(r => r.url().includes('/api/history?') && r.ok());
      await refresh.click();
      await recovered;
      await page.waitForFunction(() => window.refreshes.length === 2);
      assert.equal(await page.evaluate(() => window.refreshes[1].ok), true);
      await ready();
      assert.equal(await alert.count(), 0);
      const online = await sample('cached recovered');
      assert.deepEqual(online.body, [text]);
      assert.equal(online.scrollTop, before.scrollTop);
      assert.equal(online.y, before.y);
    }
    if (mode === 'empty') {
      assert.equal(await holdRefresh(), 2);
      await create('new room', release);
      assert.deepEqual((await sample('switched with read pending')).body, []);
      await page.evaluate(id => window.fixtureApp.changeChatSession('select', id), scene);
      await ready();
      await answer.waitFor();
    }
    // Reopen with the same epoch and no remote rows. Only IndexedDB can restore the answer.
    await application.evaluate(() => { globalThis.fixture.history.length = 0; });
    await page.reload();
    await waitForChatReady(page);
    await ready();
    await answer.waitFor();
    const reopened = await sample(mode + ' reopened (cache only)');
    assert.deepEqual(restored.body, [text]);
    assert.deepEqual(reopened.body, [text]);
    results.push({mode, before, pending, after, restored});
    // The same empty page under a new epoch really does retire the old transcript.
    await application.evaluate((_, epoch) => { globalThis.fixture.epoch = epoch; }, mode);
    await refresh.click();
    await messages.locator('.chat-scope-empty').waitFor();
    assert.equal(await messages.locator('.message').count(), 0);
    await sample(mode + ' epoch changed');
  }
  assert.equal(await application.evaluate(() => globalThis.fixture.requests.length), 3);
  for (const {mode, before, pending, after, restored} of results) {
    for (const result of [pending, after, restored]) {
      assert.equal(result.sameReader, true);
      assert.equal(result.sameSession, true);
      assert.deepEqual(result.body, [text], mode + ' keeps the displayed reply');
      assert.ok(result.visible);
      assert.equal(result.scrollTop, before.scrollTop);
      assert.equal(result.y, before.y);
    }
  }
  for (const delivery of ['accepted', 'pending', 'no-meta', 'interleaved-stop', 'history-only']) {
    await checkQueuedInterrupt(application, page, await create(delivery), holdRefresh, release, delivery);
    await application.evaluate((_, epoch) => {
      globalThis.fixture.epoch = epoch;
      globalThis.fixture.history.length = 0;
      delete globalThis.fixture.yieldedAt;
    }, delivery);
    await refresh.click();
    await messages.locator('.chat-scope-empty').waitFor();
  }
  console.log('PASS Desktop refresh retains the reply and reading position, merges once, and respects empty scenes and epoch changes.');
}

async function observeRefreshes(page) {
  await page.evaluate(() => {
    window.refreshes = [];
    window.fixtureApp.chatHost.subscribe(({data}) => {
      if (data.type === 'beings:chat-refreshed') window.refreshes.push(data);
    });
  });
}

async function checkQueuedInterrupt(application, page, scene, holdRefresh, release, delivery) {
  const first = '并发核对库存';
  const second = '排队核对单价';
  const input = page.locator('#input');
  const queue = page.locator('.composer-queue-item');
  const messages = page.locator('#messages');
  const posts = () => application.evaluate((_, scene) =>
    globalThis.fixture.requests.filter(row => row.scene_id === scene).map(row => row.message), scene);
  const response = () => page.waitForResponse(r => r.url().endsWith('/api/chat/stream'));
  const emit = events => application.evaluate((_, { scene, events }) => {
    const f = globalThis.fixture;
    for (const [event, data] of events) {
      if (data.continuation && !f.yieldedAt) f.yieldedAt = new Date().toISOString();
      f.streams.get(scene).enqueue(new TextEncoder().encode(
        `event: ${event}\ndata: ${JSON.stringify({...data, scene_id:scene})}\n\n`));
    }
  }, { scene, events });
  const delta = text => ['content_block_delta', { delta: { text } }];
  const continuation = ['meta', { continuation: true }];
  const sending = response();
  await input.fill(first);
  await page.locator('#send-btn').click();
  assert.equal((await sending).status(), 200);
  await emit([delta('库存十件')]);
  await messages.getByText('库存十件', { exact:true }).waitFor();
  await input.fill(second);
  await input.press('ControlOrMeta+Enter');
  const promoted = response();
  await queue.getByRole('button', {name:'先看这条'}).click();
  assert.equal((await promoted).status(), 202);
  await queue.waitFor({state:'detached'});
  await input.fill(first);
  await input.press('ControlOrMeta+Enter');
  await queue.waitFor();
  const bodies = () => messages.locator('.message.being .message-bubble-body').allInnerTexts();
  if (delivery !== 'accepted' && delivery !== 'pending') {
    const stop = ['message_stop', {}];
    if (delivery === 'no-meta') await emit([delta('单价五元。'), stop]);
    if (delivery === 'interleaved-stop')
      await emit([continuation, delta('单价'), stop, delta('五元。'), stop]);
    if (delivery === 'history-only') {
      await emit([stop, continuation, stop]);
      await application.evaluate((_, {scene, first, second}) => {
        globalThis.fixture.history.push(
          {seq:1, scene_id:scene, role:'user', content:first},
          {seq:2, scene_id:scene, role:'being', content:'库存十件', from:'final'},
          {seq:3, scene_id:scene, role:'user', content:second},
          {seq:4, scene_id:scene, role:'being', content:'单价五元。', from:'final'});
      }, {scene, first, second});
    }
    await application.evaluate((_, scene) => globalThis.fixture.streams.get(scene).close(), scene);
    await page.getByRole('button', {name:'刷新 Being 对话', exact:true}).click();
    const resume = queue.getByRole('button', {name:'继续发送', exact:true});
    await resume.waitFor();
    await page.waitForFunction(async () => (await window.readOutbox())[0]?.pausedForReply);
    assert.deepEqual(await bodies(), delivery === 'interleaved-stop'
      ? ['库存十件', '单价', '五元。'] : ['库存十件', '单价五元。']);
    assert.deepEqual(await posts(), [first, second]);
    await page.reload();
    await waitForChatReady(page);
    await resume.waitFor();
    assert.deepEqual(await posts(), [first, second]);
    assert.deepEqual(await page.evaluate(async () => (await window.readOutbox()).map(row =>
      [row.text, row.phase, row.pausedForReply, !!row.queuedRef])), [[first, 'queued', true, false]]);
    const reject = delivery === 'history-only';
    if (reject) await application.evaluate(() => {
      globalThis.fixture.nextPost = () => new Response(null, {status:429});
    });
    const resumed = response();
    await resume.click();
    assert.equal((await resumed).status(), reject ? 429 : 200);
    assert.deepEqual(await posts(), [first, second, first]);
    if (reject) {
      const retry = queue.getByRole('button', {name:'重试', exact:true});
      await retry.waitFor();
      const [failed] = await page.evaluate(() => window.readOutbox());
      assert.equal(failed.phase, 'failed');
      assert.match(failed.queuedRef, /^send_/);
      // The late receipt must also win over a deliberate retry after a rejection.
      await application.evaluate((_, {scene, first, ref}) => {
        globalThis.fixture.history.push({seq:5, scene_id:scene, role:'user', content:first, scene_meta:{client_ref:ref}});
      }, {scene, first, ref:failed.queuedRef});
      await retry.click();
    }
    await queue.waitFor({state:'detached'});
    await page.waitForFunction(async () => (await window.readOutbox()).length === 0);
    assert.deepEqual(await posts(), [first, second, first]);
    console.log('PASS', delivery, 'paused through reload, explicit resume only', await posts(), {reject});
    await page.reload();
    await waitForChatReady(page);
    return;
  }
  await observeRefreshes(page);
  assert.equal(await holdRefresh(), 0);
  await emit([delta('。'), continuation, delta('单价'), continuation, delta('五元。'), ['message_stop', {}]]);
  await messages.getByText('单价五元。', {exact:true}).waitFor();
  assert.deepEqual(await posts(), [first, second]);
  assert.deepEqual(await bodies(), ['库存十件。', '单价五元。']);
  // A second click must read past the first frozen page even when stop also syncs the cursor.
  await page.getByRole('button', {name:'刷新 Being 对话', exact:true}).click();
  await application.evaluate((_, { scene, first, second }) => {
    const f = globalThis.fixture;
    const row = {scene_id:scene, at:f.yieldedAt};
    f.history.push(
      {...row, seq:5, role:'being', content:'单价五元。', from:'final'},
      {...row, seq:3, role:'system', type:'marker', from:'system', content:'[breath yielded]'},
      {...row, seq:4, role:'user', content:second},
      {...row, seq:2, role:'being', content:'库存十件。', from:'final'},
      {...row, seq:1, role:'user', content:first});
  }, {scene, first, second});
  await release();
  await page.waitForFunction(() => window.refreshes.length === 2);
  const receipts = await page.evaluate(() => window.refreshes);
  assert.notEqual(receipts[0].id, receipts[1].id);
  assert.deepEqual(receipts.map(item => item.ok), [true, true]);
  const order = () => messages.locator('.message').evaluateAll(rows => rows.map(row => row.dataset.historySeq));
  await messages.locator('[data-history-seq="5"]').waitFor();
  console.log('interrupted, refreshed twice', await order(), await posts());
  assert.deepEqual(await order(), ['1','2','4','5']);
  assert.deepEqual(await bodies(), ['库存十件。', '单价五元。']);
  assert.deepEqual(await posts(), [first, second]);
  if (delivery === 'pending') await application.evaluate(() => {
    const f = globalThis.fixture;
    f.arrived = Promise.withResolvers();
    f.nextPost = signal => new Promise((_, reject) => {
      f.arrived.resolve();
      signal.addEventListener('abort', () => reject(signal.reason), {once:true});
    });
  });
  const resending = delivery === 'accepted' ? response() : application.evaluate(() => globalThis.fixture.arrived.promise);
  await application.evaluate((_, scene) => globalThis.fixture.streams.get(scene).close(), scene);
  if (delivery === 'accepted') assert.equal((await resending).status(), 200);
  else await resending;
  assert.deepEqual(await posts(), [first, second, first]);
  const refs = await application.evaluate((_, scene) =>
    globalThis.fixture.requests.filter(row => row.scene_id === scene).map(row => row.scene_meta.client_ref), scene);
  assert.match(refs[1], /^send_/);
  assert.match(refs[2], /^send_/);
  assert.notEqual(refs[1], refs[2]);
  // The response headers commit admission, even while the reply is still streaming.
  if (delivery === 'accepted') await page.waitForFunction(async () => (await window.readOutbox()).length === 0);
  await page.reload();
  await waitForChatReady(page);
  await messages.locator('[data-history-seq="5"]').waitFor();
  if (delivery === 'accepted') {
    assert.equal(await queue.count(), 0);
    assert.deepEqual(await posts(), [first, second, first]);
    console.log('PASS third POST accepted on 200, no queue item after reload with SSE open');
    return;
  }
  // No response headers. The first identical row is below the checkpoint floor.
  const uncertain = page.locator('.composer-queue-item[data-delivery="unconfirmed"]');
  await uncertain.waitFor();
  assert.equal(await uncertain.getByRole('button', {name:'重试', exact:true}).count(), 0);
  const [pending] = await page.evaluate(() => window.readOutbox());
  assert.equal(pending.queuedRef, refs[2]);
  assert.equal(pending.historyFloor.seq, 5);
  const checked = page.waitForResponse(r => r.url().includes('/api/history?'));
  await uncertain.getByRole('button', {name:'重新核对'}).click();
  await checked;
  await uncertain.getByRole('button', {name:'重新核对'}).waitFor();
  assert.deepEqual(await posts(), [first, second, first]);
  await application.evaluate((_, {scene, first}) => {
    globalThis.fixture.history.push({seq:6, scene_id:scene, role:'user', content:first, at:new Date().toISOString()});
  }, {scene, first});
  const review = uncertain.getByRole('button', {name:'重新核对'});
  await review.click();
  await messages.locator('[data-history-seq="6"]').waitFor();
  await uncertain.waitFor();
  assert.deepEqual(await posts(), [first, second, first]);
  assert.equal((await page.evaluate(() => window.readOutbox())).length, 1);
  // A backfilled reference on the very same seq is independent evidence.
  await application.evaluate((_, ref) => {
    globalThis.fixture.history.find(row => row.seq === 6).scene_meta = {client_ref:ref};
  }, refs[2]);
  await review.click();
  await queue.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(() => window.readOutbox()), []);
  await messages.locator('[data-history-seq="6"]').waitFor();
  assert.deepEqual(await order(), ['1','2','4','5','6']);
  assert.deepEqual(await bodies(), ['库存十件。', '单价五元。']);
  assert.deepEqual(await posts(), [first, second, first]);
  console.log('PASS 202 interrupt, double refresh, out-of-order rows and recovered same-text send', await order(), await posts());
}
