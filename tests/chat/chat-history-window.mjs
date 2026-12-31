import { standaloneChat } from '../support/standalone-chat.mjs';
// Exercise the actual bundled React chat against a local protocol fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
const assets = await standaloneChat(undefined, {localFilePreview:true});
let seq = 1, heldResponse = null;
const history = [], requests = [];
const olderPage = Promise.withResolvers();
for (let i = 0; i < 100; i++) {
  for (const role of ['user', 'being']) history.push({ seq: seq++, role, content: `${role} 历史 ${i}\n\n第二段\n\n第三段`, scene_id: 'desktop-fixture', at: new Date().toISOString() });
}
// Restoring this reply shifts the estimated viewport by more than a page.
history[119].content = Array.from({length:135}, (_, i) => `文件说明第 ${i} 段`).join('\n\n');
const event = (response, name, data) => response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const json = data => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname === '/api/history') {
    const after=url.searchParams.get('after'),limit=Number(url.searchParams.get('limit'));
    requests.push([after,limit]);
    if (after === '60') await olderPage.promise;
    return json({messages:after===null?history.slice(-limit):history.filter(row=>row.seq>Number(after)).slice(0,limit)});
  }
  if (url.pathname === '/api/status') return json({ being_name: 'Willow' });
  if (url.pathname === '/api/llm/config') return json({ sbs_enabled: false });
  if (url.pathname === '/api/stream/active') { response.writeHead(204); response.end(); return; }
  if (url.pathname === '/api/chat/stream') {
    for await (const chunk of request) {} // Consume the request before holding the stream open.
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    heldResponse = response;
    event(response, 'meta', { stream_id: 'scroll-fixture' });
    event(response, 'thinking', { text: '思考中' });
    event(response, 'content_block_delta', { delta: { text: '开始回复。' } });
    return;
  }
  if (url.pathname === '/fixture-wide.svg') {
    await new Promise(resolve => setTimeout(resolve, 45));
    response.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="260" viewBox="0 0 480 260"><rect width="480" height="260" fill="#4f6d7a"/></svg>');
    return;
  }
  if (url.pathname === '/fixture-tall.svg') {
    await new Promise(resolve => setTimeout(resolve, 45));
    response.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360" viewBox="0 0 240 360"><rect width="240" height="360" fill="#c06c84"/></svg>');
    return;
  }
  if (assets.has(url.pathname)) {
    response.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
    response.end(assets.get(url.pathname)); return;
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(`<!doctype html><html><meta charset="utf-8"><style>body{margin:0}iframe{border:0;width:100vw;height:100vh}</style><iframe id="chat" src="/chat.html?revision=fixture&scene_id=desktop-fixture&scene_label=Desktop"></iframe><script>
    window.received=[];
    window.addEventListener('message', event => {
      if(event.source!==document.querySelector('iframe').contentWindow) return;
      window.received.push(event.data);
      if(event.data.type==='beings:scene-capture') event.source.postMessage({type:'beings:scene-captured',id:event.data.id,revision:event.data.revision},location.origin);
    });
  </script></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({headless:true,channel:'chrome'});
  const page = await browser.newPage({viewport:{width:1100,height:850}});
  page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  const frame=page.frameLocator('#chat');
  await frame.getByText('being 历史 99',{exact:true}).waitFor();
  assert.ok(requests.every(([after,limit])=>after===null&&limit===100),JSON.stringify(requests));
  const count=()=>frame.locator('.message').count();
  assert.ok(await count()<=40, 'Initial history must render only the latest page');
  const messages=frame.locator('#messages');
  const setLayout = async (layout, host = page) => {
    await host.evaluate(layout => document.querySelector('#chat').contentWindow.postMessage({
      type: 'beings:reading', revision: 'fixture', size: 16, layout,
    }, location.origin), layout);
    await host.frameLocator('#chat').locator(`.chat-root[data-chat-layout="${layout}"]`).waitFor();
  };
  // One index click must survive the synchronous highlight render and later layout.
  for (const question of [85, 92]) {
    const tick=frame.getByRole('button',{name:new RegExp(`跳转到提问 .*user 历史 ${question}`)});
    await tick.click();
    await page.waitForTimeout(200);
    const position=await messages.evaluate((el,question)=>{
      const target=[...el.querySelectorAll('.message.user')].find(node=>node.textContent.includes(`user 历史 ${question}`));
      return target.getBoundingClientRect().top-el.getBoundingClientRect().top;
    },question);
    assert.ok(Math.abs(position-24)<3,`Single index click must land on question ${question}, got offset ${position}`);
  }
  await frame.getByRole('button',{name:'回到底部',exact:true}).click();
  await messages.hover();
  await page.mouse.wheel(0,-50);
  await page.waitForTimeout(100);
  // Prepend before the reader reaches the top, not after hitting an empty edge.
  await messages.evaluate(el=>{el.scrollTop=700;});
  await page.waitForFunction(() => document.querySelector('#chat').contentDocument.querySelector('#messages').scrollTop > 3000, undefined, {timeout:2000});
  await frame.locator('.history-page-loading').waitFor({state:'detached'});
  const anchor=await messages.evaluate(el=>{
    const top=el.getBoundingClientRect().top;
    const node=[...el.querySelectorAll('.message')].find(n=>n.getBoundingClientRect().bottom>top+2);
    return {id:node.dataset.messageId,offset:node.getBoundingClientRect().top-top};
  });
  const before=await count();
  await page.waitForTimeout(400);
  const offset=await messages.evaluate((el,id)=>el.querySelector(`[data-message-id="${id}"]`).getBoundingClientRect().top-el.getBoundingClientRect().top,anchor.id);
  assert.ok(Math.abs(offset-anchor.offset)<3,'Reading position must settle without jumping after prepend');
  assert.ok(before<=40,'Prepending must evict distant rows');
  // Changing the reading layout must not reopen the session or jump to the latest turn.
  for (const layout of ['flow', 'bubble']) {
    await setLayout(layout);
    const visible = await messages.evaluate(async (el, id) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const row = el.querySelector(`[data-message-id="${id}"]`)?.getBoundingClientRect();
      const viewport = el.getBoundingClientRect();
      return row && row.bottom > viewport.top && row.top < viewport.bottom;
    }, anchor.id);
    assert.ok(visible, `Switching to ${layout} must keep the current message in view`);
    assert.ok(await count() <= 40, 'Layout changes must keep history virtualized');
  }
  // A resize and user scroll can happen in one frame before scroll dispatch.
  // Layout compensation must retain the 80px user movement, not cancel it.
  const race=await messages.evaluate(async el=>{
    const top=el.getBoundingClientRect().top;
    const target=[...el.querySelectorAll('.message')].find(n=>n.getBoundingClientRect().top>=top);
    const before=target.getBoundingClientRect().top-top;
    const earlier=el.querySelector('.message');
    earlier.style.minHeight=(earlier.getBoundingClientRect().height+180)+'px';
    el.scrollTop-=80;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return {movement:target.getBoundingClientRect().top-el.getBoundingClientRect().top-before};
  });
  assert.ok(Math.abs(race.movement-80)<3,`Resize must preserve user scroll: ${JSON.stringify(race)}`);
  // Repeated late content growth above the viewport must settle before paint.
  const growth=await messages.evaluate(async el=>{
    const top=el.getBoundingClientRect().top;
    const target=[...el.querySelectorAll('.message')].find(n=>n.getBoundingClientRect().top>=top);
    const expected=target.getBoundingClientRect().top-top, shifts=[];
    const earlier=el.querySelector('.message');
    for(let i=0;i<8;i++){
      earlier.style.minHeight=(earlier.getBoundingClientRect().height+35)+'px';
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      shifts.push(Math.abs(target.getBoundingClientRect().top-el.getBoundingClientRect().top-expected));
    }
    return shifts;
  });
  assert.ok(Math.max(...growth)<3,`Late content must preserve anchor: ${growth}`);
  await setLayout('flow');
  await messages.evaluate(el => { el.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector('#chat').contentDocument.querySelector('#messages').scrollTop > 2000);
  const visible = await messages.evaluate(async el => {
    for (let i=0; i<10; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    const viewport = el.getBoundingClientRect();
    return [...el.querySelectorAll('.message')].filter(node => {
      const row = node.getBoundingClientRect();
      return row.bottom > viewport.top && row.top < viewport.bottom;
    }).map(node => Number(node.dataset.historySeq));
  });
  assert.ok(visible.includes(121), `Prepending the long reply must keep row 121 visible, got ${visible}`);
  // Hold a cold page while the reader is still 700px from the top: background
  // prefetch starts immediately without flashing a sticky badge over the viewport.
  await messages.evaluate(el => { el.scrollTop = 700; });
  const loading = frame.locator('.history-page-loading');
  await loading.waitFor();
  assert.equal(await messages.getAttribute('aria-busy'), 'true');
  assert.ok(await loading.evaluate(node => {
    const viewport = node.closest('#messages').getBoundingClientRect();
    const badge = node.getBoundingClientRect();
    return badge.bottom <= viewport.top;
  }), 'Background prefetch must stay above the active reading viewport');
  await messages.evaluate(el => { el.scrollTop = 0; });
  assert.ok(await loading.evaluate(async node => {
    await Promise.all(node.getAnimations().map(animation => animation.finished));
    const viewport = node.closest('#messages').getBoundingClientRect();
    const badge = node.getBoundingClientRect();
    return getComputedStyle(node).opacity === '1' &&
      badge.top >= viewport.top && badge.bottom <= viewport.bottom;
  }), 'Older history loading status must appear at the top boundary when reached');
  // The first message loses its time divider when the preceding page arrives.
  const boundary = frame.locator('.message[data-history-seq="101"]');
  const boundaryTop = (await boundary.boundingBox()).y;
  olderPage.resolve();
  // A second prefetch can start between separate badge and aria-busy reads.
  await frame.locator('#messages[aria-busy="false"]:not(:has(.history-page-loading))').waitFor();
  await frame.locator('.message[data-history-seq="100"]').waitFor();
  assert.ok(Math.abs((await boundary.boundingBox()).y - boundaryTop) < 3,
    'Prepending messages from the same time group must keep the first message in place');
  // Only wheel input. Cross the initial page and the cold-cache boundary.
  const seen=new Set();
  let peak=0;
  async function traverse(direction, destination) {
    await messages.hover();
    for(let step=0;step<120;step++){
      const ids=await frame.locator('.message').evaluateAll(nodes=>nodes.map(node=>Number(node.dataset.historySeq)));
      peak=Math.max(peak,ids.length);
      assert.ok(ids.length>0&&ids.length<=40,JSON.stringify(ids));
      assert.deepEqual(ids,[...new Set(ids)].sort((a,b)=>a-b));
      for(const id of ids)seen.add(id);
      if(ids.includes(destination))return;
      await page.mouse.wheel(0,direction*640);
      await page.waitForTimeout(55);
    }
    assert.fail('Unreachable history '+destination+' '+JSON.stringify(requests));
  }
  await traverse(-1,1);
  assert.equal(await frame.locator('[data-history-seq="200"]').count(),0);
  await traverse(1,200);
  assert.equal(await frame.locator('[data-history-seq="1"]').count(),0);
  assert.equal(seen.size,200,'Both directions must cover every row');
  assert.deepEqual(requests.filter(([after])=>after!==null&&Number(after)<200),[['60',40],['20',40],['0',40]]);
  await traverse(-1,100);
  console.log({peak,unique:seen.size,requests});
  await frame.locator('#chat-jump-latest').click();
  await page.waitForFunction(()=>{
    const doc=document.querySelector('#chat').contentDocument,el=doc.querySelector('#messages');
    return doc.querySelectorAll('.message').length<=40&&el.scrollHeight-el.scrollTop-el.clientHeight<2;
  });
  await frame.getByText('being 历史 99',{exact:true}).waitFor();
  await page.reload();
  await frame.getByText('being 历史 99',{exact:true}).waitFor();
  assert.ok(await count()<=60,'Cached reload must also bound initial history');
  // This viewport puts the fourth buffered row on the overscan boundary.
  await page.setViewportSize({width:1100,height:570});
  await setLayout('flow');
  const {frames, distanceFromBottom} = await messages.evaluate(async el => {
    const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
    await tick();
    await tick();
    el.scrollTop -= 900;
    const frames = [];
    for (let i = 0; i < 20; i++) {
      await tick();
      if (i >= 12) frames.push({
        top: el.scrollTop,
        height: el.scrollHeight,
        first: el.querySelector('.message').dataset.historySeq,
      });
    }
    return {frames, distanceFromBottom: el.scrollHeight - el.scrollTop - el.clientHeight};
  });
  assert.ok(distanceFromBottom > 500, 'The scroll must reveal older messages');
  for (const sample of frames) assert.deepEqual(sample, frames[0], 'Idle history must stop shifting');
  // A fresh cache and delayed history expose late prefetches and input lost
  // when the list prepends or trims a page in the middle of a gesture.
  await page.close();
  async function checkPaging(development) {
    const cold = await browser.newPage({viewport:{width:1100,height:850}});
    const pages = [];
    // Exercise both a mixed local page and a cold history with sparse numbering.
    const source = development
      ? history.filter(row => row.seq !== 37)
      : history.map((row, i) => ({...row, seq: 1 + i * 4}));
    const latest = source.at(-1).seq;
    cold.on('pageerror', error => errors.push(error.message));
    if (development) {
      // StrictMode renders a prepend twice before the first DOM commit.
      const dev = await standaloneChat(undefined, { development: true });
      await cold.route('**/chat.js', route => route.fulfill({
        contentType: 'text/javascript', body: dev.get('/chat.js'),
      }));
    }
    await cold.route('**/api/history*', async route => {
      const params = new URL(route.request().url()).searchParams;
      const limit = Number(params.get('limit'));
      const after = Number(params.get('after'));
      if (limit === 40) {
        pages.push(after);
        await new Promise(resolve => setTimeout(resolve, 90));
      }
      const messages = params.has('after')
        ? source.filter(row => row.seq > after).slice(0, limit)
        : source.slice(-limit);
      await route.fulfill({json:{messages}});
    });
    await cold.goto('http://127.0.0.1:'+server.address().port);
    const transcript = cold.frameLocator('#chat').locator('#messages');
    await transcript.locator(`[data-history-seq="${latest}"]`).waitFor();
    await setLayout('flow', cold);
    if (development) {
      // The middle page is half local, half remote. Only the cache still has 37.
      await cold.evaluate(rows => new Promise((resolve, reject) => {
        const request = indexedDB.open('loom-history-' + encodeURIComponent(location.origin));
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('messages', 'readwrite');
          for (const row of rows) tx.objectStore('messages').put(row);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      }), history.filter(row => row.seq >= 21 && row.seq <= 59 && row.seq % 2));
    }
    const motion = await transcript.evaluate(async (el, latest) => {
      const tick = () => new Promise(requestAnimationFrame);
      await tick();
      await tick();
      const top = el.getBoundingClientRect().top + 24;
      const bottom = top + el.clientHeight - 170;
      const samples = [];
      const seen = new Set();
      let maxError = 0, stalled = 0, peak = 0;
      let time = await tick();
      for (const [delta, steps, destination] of [[-350, 22], [350, 8], [-350, 150, 1], [350, 150, latest]]) {
        for (let i = 0; i < steps; i++) {
          const rows = [...el.querySelectorAll('.message')];
          const ids = rows.map(row => Number(row.dataset.historySeq));
          if (ids.some((seq, i) => i && seq <= ids[i - 1])) throw Error('Duplicate or out-of-order messages');
          for (const id of ids) seen.add(id);
          // Archived placeholders also occupy the mounted row budget.
          peak = Math.max(peak, el.querySelectorAll('[data-row-id]').length);
          // Track a row in the overlap of consecutive viewports, even when a
          // page change makes the absolute scrollbar offset meaningless.
          const anchor = rows.find(node => {
            const box = node.getBoundingClientRect();
            return box.bottom > top + Math.max(0, delta) && box.top < bottom + Math.min(0, delta);
          });
          if (!anchor) throw Error('Empty viewport during continuous scrolling ' +
            JSON.stringify({delta, i, ids, top: el.scrollTop, height: el.scrollHeight}));
          const y = anchor.getBoundingClientRect().top;
          const before = el.scrollTop;
          el.scrollTop += delta;
          const applied = el.scrollTop - before;
          const now = await tick();
          samples.push(now - time);
          time = now;
          if (!anchor.isConnected) throw Error('Visible message unmounted during paging');
          maxError = Math.max(maxError, Math.abs(anchor.getBoundingClientRect().top - y + applied));
          if (!applied) {
            const edge = delta < 0 ? 1 : latest;
            if (el.querySelector(`[data-history-seq="${edge}"]`)) break;
            stalled++;
          }
        }
        if (destination && !el.querySelector(`[data-history-seq="${destination}"]`))
          throw Error('Did not reach message ' + destination);
      }
      return {maxError, stalled, peak, unique: seen.size, p95: samples.sort((a,b) => a-b)[Math.floor(samples.length * .95)]};
    }, latest);
    console.log('Continuous scroll', { development, pages, ...motion });
    assert.ok(motion.maxError < 3, 'Page changes must preserve the full input distance');
    assert.ok(motion.stalled < 3, 'Fetch older messages before the gesture reaches a page boundary');
    assert.ok(motion.peak <= 40, 'Fast reversals must keep the transcript virtualized');
    assert.equal(motion.unique, 200, 'Every local and remote row must remain reachable');
    assert.equal(pages.length, 3, `Expected three batches to reach the oldest message, saw ${pages}`);
    await cold.close();
  }
  await checkPaging(true);
  await checkPaging(false);

  // Embed multi-aspect images across pages so virtual rows unmount and remount
  // during up/down scrolling; verify zero height jumps and zero loading flashes.
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  for (let idx = 19; idx < 200; idx += 14) {
    const imgUrl = idx % 28 === 19 ? `${baseUrl}/fixture-wide.svg` : `${baseUrl}/fixture-tall.svg`;
    history[idx].content = `${history[idx].content}\n\n![示意图 ${idx}](${imgUrl})`;
  }
  const mediaPage = await browser.newPage({viewport:{width:1100,height:850}});
  mediaPage.on('pageerror', error => errors.push(error.message));
  await mediaPage.goto(baseUrl);
  const mediaTranscript = mediaPage.frameLocator('#chat').locator('#messages');
  await mediaTranscript.locator('[data-history-seq="200"]').waitFor();
  await mediaTranscript.evaluate(async el => {
    const imgs = [...el.querySelectorAll('.message img')];
    await Promise.all(imgs.map(img => img.complete ? undefined : new Promise(r => { img.onload = img.onerror = r; })));
  });
  const mediaMotion = await mediaTranscript.evaluate(async el => {
    const tick = () => new Promise(requestAnimationFrame);
    await tick();
    await tick();
    const viewport = () => el.getBoundingClientRect();
    let maxError = 0, flashes = 0, fixedTiles = 0, resizedTiles = 0;
    // Check stability even on the very first cold pass while uncached 45ms images decode mid-scroll.
    for (const [delta, steps] of [[-320, 36], [320, 36], [-320, 36], [320, 36]]) {
      for (let i = 0; i < steps; i++) {
        const box = viewport();
        const top = box.top + 24, bottom = top + el.clientHeight - 170;
        const rows = [...el.querySelectorAll('.message')];
        const anchor = rows.find(node => {
          const r = node.getBoundingClientRect();
          return r.bottom > top + Math.max(0, delta) && r.top < bottom + Math.min(0, delta);
        });
        if (!anchor) break;
        const y = anchor.getBoundingClientRect().top;
        const before = el.scrollTop;
        el.scrollTop += delta;
        const applied = el.scrollTop - before;
        await tick();
        if (!applied) break;
        const badge = el.querySelector('.history-page-loading');
        if (badge) {
          const b = badge.getBoundingClientRect(), v = viewport();
          if (el.scrollTop > 80 && Number(getComputedStyle(badge).opacity) > 0 && b.bottom > v.top && b.top < v.bottom)
            flashes++;
        }
        for (const thumb of el.querySelectorAll('.message [data-slot="image-thumbnail"]')) {
          const rect = thumb.getBoundingClientRect();
          if (rect.width === 80 && rect.height === 80) fixedTiles++;
          else resizedTiles++;
        }
        if (anchor.isConnected) {
          maxError = Math.max(maxError, Math.abs(anchor.getBoundingClientRect().top - y + applied));
        }
      }
    }
    return {maxError, flashes, fixedTiles, resizedTiles};
  });
  console.log('Image scroll stability', mediaMotion);
  assert.ok(mediaMotion.fixedTiles > 0, 'Expected thumbnails during scroll');
  assert.equal(mediaMotion.resizedTiles, 0, 'Every thumbnail must remain 80x80 during scroll');
  assert.ok(mediaMotion.maxError < 3, `Cold and remounted images must not jump scroll position: ${JSON.stringify(mediaMotion)}`);
  assert.equal(mediaMotion.flashes, 0, 'Background upward paging must not flash loading badge over viewport');
  await mediaPage.close();

  // The desktop host checks Markdown paths asynchronously on every virtual mount.
  history[183].proactive = true;
  history[183].content = [
    '已按 9% 费率运行完毕，以下为核对结果。',
    '**交付文件**',
    '- [rate.txt](/tmp/fees/rate.txt) — 1 字节，内容为 `9`\n- [calculate_fee.py](/tmp/fees/calculate_fee.py) — 1,019 字节，只使用 csv、json 和 pathlib\n- [fee.json](/tmp/fees/fee.json) — 87 字节',
    '**独立复算结果**',
    '有效行数 561，净额为 312,977 分。',
  ].join('\n\n');
  const files = await browser.newPage({viewport:{width:920,height:850}});
  files.setDefaultTimeout(5000);
  files.on('pageerror', error => errors.push(error.message));
  await files.goto(baseUrl);
  const chat = files.frameLocator('#chat');
  const push = chat.locator('[data-history-seq="184"] .message-push-bubble');
  const jump = question => chat.getByRole('button',{name:new RegExp(`跳转到提问 .*user 历史 ${question}`)}).click();
  await chat.locator('[data-history-seq="200"]').waitFor();
  await setLayout('flow', files);
  for (const pass of ['first', 'remount']) {
    await jump(91);
    await push.getByText('独立复算结果').waitFor();
    await files.waitForFunction(() => window.received.some(m => m.type === 'beings:local-files-check' && m.paths.includes('/tmp/fees/fee.json')));
    const measure = () => push.evaluate(async node => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const result = [...node.querySelectorAll('strong')].find(n => n.textContent === '独立复算结果');
      return {height:node.getBoundingClientRect().height, top:result.getBoundingClientRect().top};
    });
    const before = await measure();
    assert.equal(await push.locator('[data-slot="file-card-open"]:disabled').count(), 3);
    assert.equal(await push.locator('[data-local-file]').count(), 0);
    await files.evaluate(() => {
      for (const {type,id,revision,paths} of window.received.splice(0)) {
        if (type !== 'beings:local-files-check') continue;
        document.querySelector('#chat').contentWindow.postMessage({
          type:'beings:local-files-checked',id,revision,available:paths.map(() => true),
        }, location.origin);
      }
    });
    await push.locator('[data-local-file]').nth(2).waitFor();
    const after = await measure();
    console.log('Markdown card layout', pass, {before,after});
    assert.equal(after.height, before.height, 'Resolving file links must not resize a push');
    assert.ok(Math.abs(after.top - before.top) < 1, 'The paragraph below file cards must stay in place');
    if (pass === 'first') {
      // Scroll beyond the cold overscan, then reverse without loading another page.
      const reused = await push.evaluate(async node => {
        const scroller = node.closest('#messages');
        const cards = [...node.querySelectorAll('[data-local-file]')];
        const tick = () => new Promise(requestAnimationFrame);
        const start = node.getBoundingClientRect().top;
        for (const direction of [-1, 1]) {
          for (let i = 0; i < 6; i++) {
            scroller.scrollTop += direction * 300;
            await tick();
          }
        }
        await tick();
        return {
          shift: node.getBoundingClientRect().top - start,
          keptCards: cards.filter(card => card.isConnected).length,
        };
      });
      await push.getByText('独立复算结果').waitFor();
      const rechecks = await files.evaluate(() => window.received.filter(m =>
        m.type === 'beings:local-files-check' && m.paths.includes('/tmp/fees/fee.json')).length);
      console.log('Nearby scroll reversal', { ...reused, rechecks });
      assert.ok(Math.abs(reused.shift) < 2, 'Reversing the same distance must restore the push');
      assert.equal(reused.keptCards, 3, 'Keep the same card DOM on a nearby reversal');
      assert.equal(rechecks, 0, 'A nearby reversal must not check the same paths again');
      await jump(78);
      await push.waitFor({state:'detached'});
      await chat.getByRole('button',{name:'回到底部',exact:true}).click();
      await chat.locator('[data-history-seq="200"]').waitFor();
    }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: bounded initial/cache history, incremental prepend, stable reader and bidirectional virtualization.');
} finally {await browser?.close();heldResponse?.end();server.closeAllConnections();await new Promise(r=>server.close(r));}
