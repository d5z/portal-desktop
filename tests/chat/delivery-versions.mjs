import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { waitForChatReady } from '../support/desktop.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const versions = ['QA-NORTH-V1\n合成件 北岸 第一版', 'QA-NORTH-V2\n合成件 北岸 第二版'];
const files = versions.map(text => ({
  path: 'north/note.txt', name: 'note.txt', size: Buffer.byteLength(text), sha256: sha(text),
  url: 'https://home.beings.town/v1/me/files/content?path=north%2Fnote.txt', content_type: 'text/plain',
}));
const orders = [[0], [0, 1], [1, 0]];
const results = 'test-results/delivery-versions';

// Read back the actual receipt JSON. The restarted fixture has no server history.
async function persisted() {
  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const dbs = await indexedDB.databases();
  const history = dbs.find(db => db.name.startsWith('loom-history-'));
  if (!history) return false;
  const db = await request(indexedDB.open(history.name));
  const rows = await request(db.transaction('messages').objectStore('messages').getAll());
  db.close();
  const receipts = rows.filter(row => row.role === 'being' && row.content.includes('being.files'));
  return receipts.length === 3 && receipts.map(row => JSON.parse(row.content).files.map(file => file.sha256));
}

export async function testDeliveryVersions(directory) {
  assert.equal(files[0].size, files[1].size);
  assert.notEqual(files[0].sha256, files[1].sha256);
  await mkdir(results, { recursive: true });
  await mkdir(path.join(directory, 'north'));
  const write = index => writeFile(path.join(directory, files[index].path), versions[index]);
  const errors = [], clicks = [], runs = [];
  await write(0);
  for (const phase of ['warm', 'cold-V2', 'cold-V1']) {
    if (phase === 'cold-V1') await write(0);
    const app = await electron.launch({args:[path.join(directory, 'main.cjs')]});
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await waitForChatReady(page);
      const messages = page.locator('#chat-frame [data-slot=delivered-files]');
      const viewer = page.locator('.client-file-viewer');
      const reads = () => app.evaluate(() => globalThis.fixture.reads);
      async function submit(index, text) {
        const reply = JSON.stringify({type:'being.files', version:1, files:orders[index].map(i => files[i])});
        await app.evaluate((_, reply) => { globalThis.fixture.reply = reply; }, reply);
        await page.locator('#chat-frame #input').fill(text);
        await page.locator('#chat-frame #send-btn').click();
        await messages.nth(index).waitFor();
      }
      async function check(index, id, reverse = false) {
        const cards = messages.nth(index).locator('[data-slot=file-card]');
        const disk = sha(await readFile(path.join(directory, files[0].path)));
        const source = index && phase !== 'cold-V1' ? 1 : 0;
        assert.equal(disk, files[source].sha256);
        const slots = [...orders[index].entries()];
        for (const [slot, choice] of reverse ? slots.reverse() : slots) {
          const card = cards.nth(slot);
          const open = card.locator('[data-slot=file-card-open]');
          await open.scrollIntoViewIfNeeded();
          await card.getByText(/QA-NORTH-V|源文件已变更/).first().waitFor({state:'attached'});
          const cover = (await card.textContent()).match(/QA-NORTH-V\d/)?.[0] ?? null;
          const label = await open.innerText();
          const title = await open.getAttribute('title');
          const before = (await reads()).length;
          await open.click();
          const text = await viewer.locator('.client-file-body pre').textContent();
          const warning = (await viewer.locator('[role=alert]').allTextContents()).join('');
          const version = (await viewer.locator('[role=status]').allTextContents()).join('');
          const screenshot = phase + '-' + id + '-' + (slot+1) + '.png';
          await open.hover();
          await page.screenshot({path:path.join(results, screenshot), animations:'disabled'});
          const expected = files[choice].sha256, actual = sha(text);
          const changed = phase !== 'warm' && source !== choice;
          const short = expected.slice(0,8);
          const identified = label.includes(short) && title.includes(expected) && (warning || version).includes(short);
          const consistent = changed
            ? !cover && (await card.textContent()).includes('源文件已变更') &&
              warning.includes('源文件已变更') && warning.includes(short) && warning.includes(actual.slice(0,8)) &&
              actual === files[source].sha256
            : cover === versions[choice].split('\n')[0] && !warning && expected === actual;
          clicks.push({screenshot, source:source+1, choice:choice+1, disk, expected, label, cover, text, actual, version,
            warning, before, after:(await reads()).length, identified, consistent, pass:identified && consistent});
          console.log(screenshot, cover, '=>', text.split('\n')[0], {identified, consistent});
          await page.keyboard.press('Escape');
          await viewer.waitFor({state:'hidden'});
        }
      }
      if (phase === 'warm') {
        await submit(0, '暂存首版');
        await check(0, 'first');
        await check(0, 'unchanged');
        await write(1);
        await submit(1, '同一路径两个不同摘要，第一版在前');
      }
      await check(1, 'AB');
      await check(1, 'reverse', true);
      if (phase === 'warm') await submit(2, '换序，第二版在前');
      await check(2, 'BA');
      const history = await (await page.waitForFunction(persisted)).jsonValue();
      runs.push({phase, history, reads:await reads(), serverRows:await app.evaluate(() => globalThis.fixture.history.length)});
    } finally {
      await app.close();
    }
  }
  await writeFile(path.join(results,'versions.json'),JSON.stringify({files, runs, clicks, errors},null,2)+'\n');
  assert.deepEqual(errors, []);
  for (const run of runs) {
    assert.deepEqual(run.history, orders.map(order => order.map(i => files[i].sha256)));
    if (run.phase !== 'warm') assert.equal(run.serverRows, 0);
  }
  assert.deepEqual(clicks.filter(c => !c.consistent).map(c => c.screenshot), [], 'Displayed version must match the receipt or clearly indicate the current file');
  assert.deepEqual(clicks.filter(c => !c.identified).map(c => c.screenshot), [], 'Cards must identify the delivered version');
}
