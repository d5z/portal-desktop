import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const bundle = await build({
  bundle: true,
  write: false,
  jsx: 'automatic',
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
import { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Dialog } from './desktop/renderer/shared/components/dialog';
import { ConversationSearch } from './desktop/renderer/chat/history/conversation-search';
import { SearchMatches } from './web/search-matches';
import { useWebSearch } from './web/use-web-search';
import { searchView } from './web/search';
const scenes = ['east', 'west'].map((scene_id) => ({
  scene_id,
  scene_meta: { scene_label: '布展记录' },
}));
const history = scenes.flatMap(({ scene_id }, i) =>
  Array.from({ length: 24 }, (_, k) => ({
    seq: i * 100 + k + 1,
    role: 'user',
    scene_id,
    scene_label: '布展记录',
    content:
      (i ? '西岸布展 · 水杉' : '东岸布展 · 银杏') +
      '清单 ' +
      String(k + 1).padStart(2, '0') +
      ' · 核对灯光',
  })),
);
let cache, engine, controller;
window.mode = 'ok';
window.errors = [];
function reset() {
  cache = { read: async () => ({ messages: [] }) };
  engine = new ConversationSearch(
    async (path) => {
      const cursor = Number(new URLSearchParams(path.split('?')[1]).get('after'));
      if (window.mode === 'pause' && cursor === 8)
        await new Promise((resolve) => {
          window.resume = resolve;
        });
      const page = history.filter((r) => r.seq > cursor).slice(0, 8);
      if (window.mode === 'fail' && (cursor === 8 || cursor === 124)) {
        window.errors.push(cursor);
        return new Response('', { status: 503 });
      }
      return Response.json({ messages: page });
    },
    () => cache,
  );
}
reset();
window.cold = () => {
  cache = { read: async () => ({ messages: [] }) };
};
function App() {
  const s = useWebSearch(request);
  window.switchScope = (scope) => {
    window.scope = scope;
    s.close();
  };
  const latest = useRef(s);
  latest.current = s;
  const view = searchView(s.query, s.result);
  async function request(query) {
    controller?.abort();
    const { signal } = (controller = new AbortController());
    s.receive({ query, entries: [], loading: !!query, error: '' });
    if (!query) return;
    const send = (loading, error = '') => {
      if (!signal.aborted)
        latest.current.receive({
          query,
          entries: engine.entries(query).filter((e) => !window.scope || window.scope === e.sceneId),
          loading,
          error,
        });
    };
    try {
      await engine.sync(signal, () => send(true), query);
      send(false);
    } catch (e) {
      send(false, '分页中断');
    }
  }
  return (
    <>
      <button id="open" onClick={() => s.setOpen(true)}>
        搜索
      </button>
      <output />
      <Dialog open={s.open} onClose={s.close}>
        <button id="close" onClick={s.close}>
          关闭
        </button>
        <div id="body" ref={s.body} data-state={view.status}>
          <input autoFocus value={s.query} onChange={(e) => s.changeQuery(e.target.value)} />
          <SearchMatches
            group={{ scenes }}
            mainTitle="主对话"
            entries={view.entries}
            current={s.position}
            onSelect={(id, seq) => {
              const row = history.find((x) => x.scene_id === id && x.seq === seq);
              document.querySelector('output').textContent =
                id + ' / ' + seq + ' / ' + row?.content;
              s.select(id, seq);
            }}
          />
          {view.status === 'partial' && (
            <button
              id="retry"
              onClick={() => {
                s.receive({ query: s.query, entries: view.entries, loading: true, error: '' });
                request(s.query);
              }}
            >
              分页中断 重试
            </button>
          )}
        </div>
      </Dialog>
    </>
  );
}
createRoot(document.body).render(<App />);
`,
  },
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const p = await browser.newPage({ viewport: { width: 1320, height: 880 }, offline: true });
  p.setDefaultTimeout(3500);
  p.on('pageerror', (e) => console.error(e.message));
  await p.route('**/*', (r) => r.abort());
  console.log(
    'Synthetic R52, Chrome',
    browser.version(),
    '1320x880, offline, 24 x 40 + 23 - 300 = 683',
  );
  await p.setContent(
    '<style>#body{width:470px;height:300px;overflow:auto}input,#body button{display:block;box-sizing:border-box;width:100%;height:40px}input{height:23px}.search-result-icon svg{width:23px;height:23px}</style>',
  );
  await p.addScriptTag({ content: bundle.outputFiles[0].text });
  const rows = p.locator('#body button:not(#retry)'),
    input = p.locator('input');
  const state = async () =>
    p.evaluate(() => {
      const body = document.querySelector('#body'),
        b = body.getBoundingClientRect();
      const list = [...body.querySelectorAll('button:not(#retry)')];
      return {
        top: body.scrollTop,
        count: list.length,
        status: body.dataset.state,
        visible: list
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.top >= b.top && r.bottom <= b.bottom;
          })
          .map((el) => el.textContent.match(/清单 (\d+)/)?.[1]),
        current: list.findIndex((el) => el.matches('[aria-current=true]')),
        focus: list.indexOf(document.activeElement),
      };
    });
  const check = async (label, expected) => {
    const actual = await state();
    console.log(label, JSON.stringify(actual));
    for (const [key, value] of Object.entries(expected)) assert.equal(actual[key], value);
    if (expected.top === 683) assert.ok(['06', '05'].every((n) => actual.visible.includes(n)));
  };
  const open = async () => {
    await p.click('#open');
    await input.waitFor();
  };
  const done = async () => p.waitForSelector('[data-state=matches]');
  const bottom = async () => p.locator('#body').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await open();
  for (const [term, id, base, bank] of [
    ['银杏', 'east', 0, '东岸'],
    ['水杉', 'west', 100, '西岸'],
  ]) {
    await input.fill(term);
    await done();
    await check(term + ' query', { top: 0, count: 24, current: -1 });
    const original = await rows.allTextContents();
    assert.ok(original.every((x) => x.includes('布展记录 · ' + id) && x.includes(term)));
    await bottom();
    await p.waitForTimeout(1690);
    await check('idle 1.69s', { top: 683, count: 24 });
    for (const close of ['button', 'Escape']) {
      if (close === 'button') await p.click('#close');
      else await p.keyboard.press('Escape');
      await open();
      await done();
      await p.waitForTimeout(100);
      await check('dismiss ' + close, { top: 683, count: 24, current: -1 });
      assert.deepEqual(await rows.allTextContents(), original);
    }
    for (const n of [6, 5]) {
      if (n === 6) await rows.nth(18).click();
      else {
        await p.keyboard.press('Tab');
        await p.keyboard.press('Enter');
      }
      await input.waitFor({ state: 'hidden' });
      const actual = await p.locator('output').textContent();
      assert.equal(
        actual,
        id + ' / ' + (base + n) + ' / ' + bank + '布展 · ' + term + '清单 0' + n + ' · 核对灯光',
      );
      console.log('PASS synthetic target', actual);
      await open();
      await done();
      await check('return', { top: 683, count: 24, current: 24 - n, focus: 24 - n });
      assert.deepEqual(await rows.allTextContents(), original);
    }
  }
  await input.fill('银杏');
  await done();
  await bottom();
  for (const cold of [false, true]) {
    await p.click('#close');
    await p.evaluate((cold) => {
      window.mode = 'fail';
      if (cold) window.cold();
    }, cold);
    await open();
    await p.waitForSelector('#retry');
    await check(cold ? 'OBSERVED cold cache 503' : 'warm cache 503', {
      status: 'partial',
      count: cold ? 8 : 24,
      top: cold ? 43 : 683,
    });
    await p.evaluate(() => (window.mode = 'ok'));
    await p.click('#retry');
    await done();
    await check('retry', { count: 24, status: 'matches', top: 683 });
  }
  await input.fill('水杉');
  await done();
  await bottom();
  await check('west before failure', { count: 24, top: 683 });
  await p.click('#close');
  await p.evaluate(() => {
    window.cold();
    window.mode = 'fail';
  });
  await open();
  await p.waitForSelector('#retry');
  await check('OBSERVED cold cache 503 before first hit', { count: 0, top: 0, status: 'partial' });
  await p.click('#close');
  await p.evaluate(() => (window.mode = 'pause'));
  await open();
  await p.waitForFunction(() => !!window.resume);
  await check('empty intermediate page', { count: 0, status: 'loading', top: 0 });
  await p.evaluate(() => {
    window.resume();
    window.resume = null;
  });
  await done();
  const reopened = await state();
  await check('reopen after error', { count: 24 });
  await bottom();
  await check('before direct retry', { count: 24, top: 683 });
  await p.click('#close');
  await p.evaluate(() => {
    window.cold();
    window.mode = 'fail';
  });
  await open();
  await p.waitForSelector('#retry');
  await check('zero hits before retry', { count: 0, status: 'partial', top: 0 });
  await p.evaluate(() => (window.mode = 'ok'));
  await p.click('#retry');
  await done();
  await p.waitForTimeout(200);
  await check('west retry after zero hits', { count: 24, status: 'matches', top: 683 });
  assert.equal(reopened.top, 683);
  assert.deepEqual(await p.evaluate(() => window.errors), [124, 8, 8, 8]);
  await input.fill('银杏');
  await done();
  await bottom();
  await p.click('#close');
  await p.evaluate(() => {
    window.cold();
    window.mode = 'fail';
  });
  await open();
  await p.waitForSelector('#retry');
  await p.evaluate(() => (window.mode = 'pause'));
  await p.click('#retry');
  await p.waitForFunction(() => !!window.resume);
  await p.locator('#body').hover();
  await p.mouse.wheel(0, -18);
  await p.waitForFunction(() => document.querySelector('#body').scrollTop === 25);
  await check('manual change during partial', { count: 8, top: 25 });
  await p.evaluate(() => {
    window.mode = 'ok';
    window.resume();
  });
  await done();
  await check('manual anchor after 16 rows prepended', { count: 24, top: 665 });
  await p.click('#close');
  await p.evaluate(() => {
    window.cold();
    window.mode = 'fail';
  });
  await open();
  await p.waitForSelector('#retry');
  await p.locator('#body').hover();
  await p.mouse.wheel(0, -25);
  await p.waitForFunction(() => document.querySelector('#body').scrollTop === 0);
  await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  await check('manual return to top before retry', { count: 8, top: 0 });
  await p.evaluate(() => (window.mode = 'ok'));
  await p.click('#retry');
  await done();
  await check('respect new top after retry', { count: 24, top: 0 });
  await input.fill('无此记录');
  await p.waitForSelector('[data-state=empty]');
  await check('no results', { count: 0, top: 0, current: -1 });
  for (const scope of ['east', 'west']) {
    await p.evaluate((scope) => window.switchScope(scope), scope);
    await open();
    if (scope === 'east') await input.fill('布展');
    await p.waitForFunction(
      (scope) => document.querySelector('#body .search-result-copy strong')?.textContent.endsWith(scope),
      scope,
    );
    await done();
    await check('scope ' + scope, { count: 24, top: 0, current: -1 });
    assert.ok((await rows.allTextContents()).every((x) => x.includes('布展记录 · ' + scope)));
    await bottom();
  }
  console.log('PASS synthetic R52 and retry paths');
} finally {
  await browser.close();
}
