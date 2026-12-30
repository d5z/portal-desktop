// Run with node tests/web-scenes-tabs.mjs.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  entryPoints: ['web/scenes.ts'],
  bundle: true,
  write: false,
  globalName: 'Directory',
});
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
  : { channel: 'chrome' });
try {
  const context = await browser.newContext();
  await context.route('https://web.test/**', route =>
    route.fulfill({ contentType: 'text/html', body: `<!doctype html><script>${outputFiles[0].text}</script>` }));
  const tabs = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all(tabs.map(tab => tab.goto('https://web.test/')));
  const load = tab => tab.evaluate(() => Directory.openScenes('alice'));
  const [main, other] = await Promise.all(tabs.map(load));
  assert.deepEqual(other, main);

  const created = await Promise.all(tabs.map((tab, index) =>
    tab.evaluate(async ({ active, create }) => {
      // Widen the read/write race while keeping Chrome's real shared storage.
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        const value = read.call(this, key);
        if (key === 'town-web:scenes:alice') {
          const until = performance.now() + 100;
          while (performance.now() < until) { /* hold the snapshot */ }
        }
        return value;
      };
      const group = await Directory.editScenes('alice', active, { create });
      return group.active;
    }, { active: main.active, create: ['Alpha', 'Beta'][index] })));
  assert.equal(new Set(created).size, 2);
  await Promise.all(tabs.map(tab => tab.reload()));
  for (const tab of tabs) {
    const group = await load(tab);
    assert.equal(group.active, main.active);
    assert.deepEqual(group.scenes[0], main.scenes[0]);
    const entries = group.scenes.slice(1).map(scene => [scene.scene_id, scene.scene_meta.scene_label]);
    assert.deepEqual(entries.sort(), [[created[0], 'Alpha'], [created[1], 'Beta']].sort());
  }
  console.log('PASS: both tabs restored main, Alpha and Beta with their original IDs');

  const [, added] = await Promise.all([
    tabs[0].evaluate(id => Directory.editScenes('alice', id, { remove: id }), created[0]),
    tabs[1].evaluate(id => Directory.editScenes('alice', id, { create: 'Gamma' }), created[1]),
  ]);
  await Promise.all(tabs.map(tab => tab.reload()));
  for (const tab of tabs) {
    const group = await load(tab);
    assert.deepEqual(group.scenes.map(scene => scene.scene_id), [main.active, created[1], added.active]);
    assert.equal(group.scenes.at(-1).scene_meta.scene_label, 'Gamma');
  }
  console.log('PASS: concurrent removal and creation keep Beta and Gamma without reviving Alpha');
} finally {
  await browser.close();
}
