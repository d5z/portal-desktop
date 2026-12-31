import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { waitForChatReady } from '../support/desktop.mjs';

const output = process.env.IMAGE_EVIDENCE || 'test-results/chat/image-previews';
const sha = (data) => createHash('sha256').update(data).digest('hex');

async function storedImage([scene, ref]) {
  const read = (request) =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const { name } = (await indexedDB.databases()).find((db) => db.name.startsWith('loom-history-'));
  const db = await read(indexedDB.open(name));
  const row = await read(db.transaction('meta').objectStore('meta').get(['images', scene, ref]));
  db.close();
  const { blob } = row.images[0];
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return { sha256: new Uint8Array(hash).toHex(), type: blob.type, count: row.images.length };
}

async function checkImage(locator, expected) {
  await locator.waitFor();
  const result = await locator.evaluate(async (img) => {
    await img.decode();
    const bytes = await (await fetch(img.currentSrc)).arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { sha256: hash.toHex(), width: img.getBoundingClientRect().width };
  });
  assert.equal(result.sha256, expected);
  return result;
}

async function send(page, source) {
  const data = await page.evaluate((moved) => {
    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = moved ? '#703042' : '#175751';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'white';
    ctx.font = 'bold 100px sans-serif';
    ctx.fillText(moved ? '终稿 02' : '终稿 01', 185, 215);
    return canvas.toDataURL().split(',')[1];
  }, source.moved);
  const bytes = Buffer.from(data, 'base64');
  source.sha256 = sha(bytes);
  await writeFile(source.file, bytes);
  await page.locator('#file-input').setInputFiles(source.file);
  await checkImage(page.locator('#pending-files .pending-file-preview'), source.sha256);
  if (source.moved) await rename(source.file, source.file + '.moved');
  await page.locator('#input').fill(source.caption);
  await page.locator('#send-btn').click();
  await page.getByText('回复：' + source.caption, { exact: true }).waitFor();
}

export async function testImagePreviews(directory) {
  await mkdir(output, { recursive: true });
  const sources = ['请按终稿制版 01', '请按终稿制版 02'].map((caption, i) => ({
    caption,
    file: path.join(directory, 'final-' + (i + 1) + '.png'),
    moved: i === 1,
  }));
  const errors = [],
    results = [],
    receipts = [];
  for (const cold of [false, true]) {
    const app = await electron.launch({ args: [path.join(directory, 'main.cjs')] });
    try {
      const page = await app.firstWindow();
      page.on('pageerror', (error) => errors.push(error.message));
      page.setDefaultTimeout(10000);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await waitForChatReady(page);
      if (!cold) {
        for (const source of sources) await send(page, source);
        const { requests, history } = await app.evaluate(() => {
          const { requests, history } = globalThis.fixture;
          return { requests, history };
        });
        assert.equal(requests.length, sources.length);
        for (const [i, source] of sources.entries()) {
          const { content, scene_meta, scene_id } = requests[i];
          assert.equal(content.length, 2);
          assert.deepEqual(content[0], { type: 'text', text: source.caption });
          assert.equal(content[1].type, 'image');
          const received = sha(Buffer.from(content[1].data, 'base64'));
          assert.equal(received, source.sha256);
          assert.match(scene_meta.client_ref, /^img_/);
          const stored = await page.evaluate(storedImage, [scene_id, scene_meta.client_ref]);
          assert.deepEqual(stored, { sha256: received, type: 'image/png', count: 1 });
          receipts.push({ caption: source.caption, ref: scene_meta.client_ref, received, stored });
        }
        // The restarted Heart fixture retains captions and references, never image bytes.
        assert(history.every((row) => typeof row.content === 'string'));
        await writeFile(path.join(directory, 'image-receipts.json'), JSON.stringify(history));
      }
      for (const phase of cold ? ['cold'] : ['sent', 'reopen']) {
        if (phase === 'reopen') {
          await page.reload();
          await waitForChatReady(page);
        }
        for (const source of sources) {
          const sourcePresent = existsSync(source.file);
          assert.equal(sourcePresent, !source.moved);
          const thumb = page
            .locator('.message.user')
            .filter({ hasText: source.caption })
            .locator('[data-slot=image-thumbnail] img');
          const thumbnail = await checkImage(thumb, source.sha256);
          await thumb.click();
          const preview = page.locator('dialog[open] [data-ready] img');
          const enlarged = await checkImage(preview, source.sha256);
          assert(enlarged.width > thumbnail.width);
          const screenshot = phase + (source.moved ? '-moved.png' : '-kept.png');
          await page.screenshot({ path: path.join(output, screenshot), animations: 'disabled' });
          await page.keyboard.press('Escape');
          await preview.waitFor({ state: 'hidden' });
          results.push({
            phase,
            pid: app.process().pid,
            sourcePresent,
            original: source.sha256,
            thumbnail,
            enlarged,
            screenshot,
          });
        }
        await page.mouse.move(5, 5);
        await page.screenshot({
          path: path.join(output, phase + '-thumbnails.png'),
          animations: 'disabled',
        });
        assert.equal(
          await app.evaluate(() => globalThis.fixture.requests.length),
          cold ? 0 : sources.length,
        );
      }
    } finally {
      await app.close();
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(output, 'results.json'),
    JSON.stringify({ receipts, results, errors }, null, 2) + '\n',
  );
  console.log(
    'PASS desktop image previews, source kept and moved before send, reload and process restart',
  );
}
