import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  bundle: true,
  write: false,
  jsx: 'automatic',
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { Dialog } from './desktop/renderer/shared/components/dialog';
      import { SearchMatches } from './web/search-matches';
      import { useWebSearch } from './web/use-web-search';

      window.requests = [];
      window.visits = [];
      function Fixture() {
        const search = useWebSearch(query => {
          window.requests.push(query);
          search.receive({query, loading: true, error: '', entries: []});
        });
        window.publish = (count, loading) => search.receive({
          query: search.query, loading, error: '',
          entries: Array.from({length: count}, (_, i) => ({
            id: 'history-' + i, sceneId: 'scene-' + i%2, text: 'match ' + i
          }))
        });
        return <>
          <button id="open" onClick={() => search.setOpen(true)}>Search</button>
          <Dialog open={search.open} onClose={search.close}>
            <div ref={search.body} style={{height: 260, overflow: 'auto'}}>
              <input autoFocus value={search.query} onChange={e => search.changeQuery(e.target.value)}/>
              <SearchMatches mainTitle="Main" entries={search.result?.entries ?? []}
                current={search.position} onSelect={(scene, seq) => {
                  window.visits.push([scene, seq]);
                  search.select(scene, seq);
                }}/>
            </div>
          </Dialog>
        </>;
      }
      createRoot(document.body).render(<Fixture/>);
    `,
  },
});

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  await page.setContent('<style>dialog button {display:block;height:48px;width:220px}</style>');
  await page.addScriptTag({ content: outputFiles[0].text });
  const open = () => page.locator('#open').click();
  const rows = page.locator('dialog button');
  const body = page.locator('dialog div');
  const offset = () => body.evaluate((element) => element.scrollTop);
  const publish = async (count, loading) => {
    await page.evaluate(([n, more]) => window.publish(n, more), [count, loading]);
    await rows.nth(count - 1).waitFor();
  };
  await open();
  await page.locator('input').fill('match');
  await publish(80, false);
  await body.evaluate((element) => (element.scrollTop = 1850));
  const top = await offset();
  assert.ok(top > 0);
  const original = await rows.allTextContents();
  await rows.nth(40).click();
  for (const index of [40, 41]) {
    await open();
    assert.deepEqual(await rows.allTextContents(), original);
    assert.equal(await offset(), top);
    assert.equal(await rows.nth(index).evaluate((el) => el.matches('[aria-current=true]:focus')), true);
    if (index === 40) {
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
    }
  }
  assert.deepEqual(await page.evaluate(() => window.visits), [['scene-0', 40], ['scene-1', 41]]);
  assert.deepEqual(await page.evaluate(() => window.requests), ['', 'match']);
  console.log('PASS two round trips, 80 results, current row and Tab/Enter, scrollTop', top);

  await page.locator('input').fill('other');
  assert.equal(await offset(), 0);
  assert.equal(await rows.count(), 0);
  await publish(60, true);
  assert.equal(await page.locator('[aria-current]').count(), 0);
  await body.evaluate((element) => (element.scrollTop = 1850));
  await rows.nth(40).click();
  await open();
  await page.waitForFunction(() => window.requests.at(-1) === 'other' && window.requests.length === 4);
  assert.equal(await rows.count(), 60);
  await page.evaluate(() => window.publish(10, true));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await rows.count(), 60);
  assert.equal(await offset(), top);
  await publish(90, false);
  assert.equal(await offset(), top);
  assert.equal(await rows.nth(40).getAttribute('aria-current'), 'true');
  console.log('PASS changed query resets position, resumed scan keeps rows through empty batch');

  await body.evaluate((element) => (element.scrollTop = 1120));
  await page.keyboard.press('Escape');
  await open();
  assert.equal(await offset(), 1120);
  assert.equal(await rows.count(), 90);
  assert.equal(await page.locator('[aria-current]').count(), 0);
  await page.keyboard.press('Escape');
  await open();
  assert.equal(await offset(), 1120);
  await page.locator('input').fill('new');
  assert.equal(await offset(), 0);
  assert.equal(await rows.count(), 0);
  console.log('PASS dismissing search preserves the latest offset until the query changes');
} finally {
  await browser.close();
}
