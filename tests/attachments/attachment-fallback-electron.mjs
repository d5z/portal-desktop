import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { _electron as electron } from 'playwright';
import { buildAttachmentChat } from '../support/attachment-fallback.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'town-attachment-fallback-'));
try {
  const main = await buildAttachmentChat(directory);
  const spreadsheet = '积分设置与报价对照.xlsx';
  const book = new ExcelJS.Workbook();
  book.addWorksheet('价格').addRow(['报价', 123.45]);
  const workbook = await book.xlsx.writeBuffer();
  for (const [scenario, ...names] of [
    ['xlsx-upload', spreadsheet],
    ['xlsx-parse', spreadsheet],
    ['xlsx-ready', spreadsheet],
    ['xlsx-resume', spreadsheet],
    ['xlsx-caption', spreadsheet],
    ['xlsx-cancel', spreadsheet],
    ['xlsx-images-cancel', spreadsheet, 'first.png', 'second.png'],
    ['upload', 'Installer (1).dmg'],
    ['jobs', 'Chapter 1.pdf'],
    ['parsed', 'Chapter 2 - signed (1).pdf'],
    ['rejected', 'Chapter 3.pdf'],
    ['mixed', 'Installer.dmg', 'Chapter 4.pdf'],
  ]) {
    const sources = names.map(name => path.join(directory, name));
    for (const source of sources) {
      if (source.endsWith('.xlsx')) await writeFile(source, workbook);
      else if (source.endsWith('.png')) await copyFile('resources/branding/tray-black.png', source);
      else if (source.endsWith('.dmg')) await writeFile(source, 'synthetic disk image');
      else await copyFile('tests/fixtures/pdf-decoders/ccitt.pdf', source);
    }
    const application = await electron.launch({ args: [main, '--fixture=' + scenario] });
    try {
      const page = await application.firstWindow();
      page.setDefaultTimeout(10000);
      const ready = () => page.waitForFunction(() => performance.getEntriesByName('loom:ready').length);
      await ready();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.locator('#file-input').setInputFiles(sources);
      const cancel = scenario.endsWith('-cancel');
      const caption = scenario === 'xlsx-caption' || scenario === 'xlsx-cancel' ? '内容是什么' : '';
      if (caption) await page.evaluate(() => { document.documentElement.dataset.dialogueTheme = 'mist'; });
      if (cancel)
        await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(330, 640));
      if (caption) await page.locator('#input').fill(caption);
      await page.locator('#send-btn').click();
      let pendingCard;
      if (scenario === 'xlsx-resume' || caption || cancel) {
        await page.waitForFunction(() => window.session.state.items.some(item =>
          item.attachmentViews?.[0]?.parts.some(part => part.parse_status === 'parsing')));
        const row = page.locator('.composer-queue-item[data-delivery="sending"]');
        await row.getByRole('status').filter({ hasText: '解析中' }).waitFor();
        const card = row.locator('.attachment-card');
        await card.waitFor();
        pendingCard = await card.boundingBox();
        const pending = (await row.innerText()).replaceAll('\n', '');
        assert.equal(pending.split(spreadsheet).length - 1, 1);
        assert.ok(pending.includes('XLSX'));
        assert.ok(pending.includes(Number((workbook.byteLength / 1024).toFixed(1)) + ' KiB'));
        assert.equal(await application.evaluate(() => globalThis.fixture.sends.length), 0);
        if (caption) {
          const text = await row.getByText(caption, { exact: true }).boundingBox();
          assert.ok(pendingCard.y + pendingCard.height <= text.y);
          const wrapper = await row.locator('.composer-queue-caption').boundingBox();
          assert.ok(Math.abs(pendingCard.x + pendingCard.width - wrapper.x - wrapper.width) < 1);
        } else if (scenario === 'xlsx-images-cancel') {
          await row.locator('.composer-queue-thumbnail').waitFor();
          assert.ok(pending.includes('2 张图片'), pending);
        } else assert.equal(await row.locator('.composer-queue-content').count(), 0);
        if (cancel) {
          await row.getByRole('button', { name: /^取消排队/ }).click();
          await page.locator('.composer-queue-item').waitFor({ state: 'detached' });
          await page.reload();
          await ready();
          assert.equal(await page.locator('.composer-queue-item, .message.user').count(), 0);
          assert.ok(await application.evaluate(() => globalThis.fixture.cancelled && !globalThis.fixture.sends.length));
          console.log('PASS ' + scenario + ' — cancelling during parsing clears the queue without sending');
          continue;
        }
        if (caption) await application.evaluate(() => { globalThis.fixture.finishParsing = true; });
      }
      if (scenario === 'xlsx-resume') {
        await application.evaluate(() => {
          if (!globalThis.fixture.parsing || globalThis.fixture.sends.length) throw Error('Expected a pending parse');
          globalThis.fixture.offline = true;
        });
        await page.reload();
        await ready();
      }
      if (scenario === 'rejected') {
        const row = page.locator('.composer-queue-item[data-delivery="failed"]');
        await row.locator('.queue-delivery').filter({ hasText: 'HTTP 422' }).waitFor();
        assert.match(await row.getByRole('alert').textContent(), /HTTP 422.*INVALID_MESSAGE/);
        assert.doesNotMatch(await row.textContent(), /private/);
        await page.reload();
        await ready();
        await row.locator('.queue-delivery').filter({ hasText: 'HTTP 422' }).waitFor();
        assert.equal(await application.evaluate(() => globalThis.fixture.sends.length), 1);
        await row.locator('.composer-queue-steer').click();
        await row.waitFor({ state: 'hidden' });
      }
      const user = page.locator('.message.user');
      await user.or(page.locator('.composer-queue-item[data-delivery="failed"]')).first().waitFor();
      assert.deepEqual(await page.locator('.composer-queue-item [role="alert"]').allTextContents(), [], scenario);
      for (const reload of [false, true]) {
        if (reload) {
          await page.reload();
          await ready();
        }
        await page.waitForFunction(() => window.session.state.items.some(item => item.role === 'user' && item.historySeq));
        for (const name of names) await user.filter({ hasText: name }).waitFor();
        assert.equal(await user.count(), 1);
        assert.equal(await user.getAttribute('data-arrival'), null, scenario + ' flew in again after parsing');
        if (names.includes(spreadsheet) && scenario !== 'xlsx-upload')
          await user.getByRole('button', { name: '预览 ' + spreadsheet, exact: true }).waitFor();
        assert.deepEqual(await user.getByRole('alert').allTextContents(), [], scenario);
        const visible = (await user.innerText()).replaceAll('\n', '');
        for (const name of names) assert.ok(visible.includes(name), 'Missing visible file name ' + name);
        if (caption) {
          assert.equal(await user.locator('.attachment-file-row').count(), 1);
          const card = await user.locator('.attachment-card').boundingBox();
          assert.equal(card.width, pendingCard.width);
          assert.equal(card.height, pendingCard.height);
          assert.equal(visible.split(spreadsheet).length - 1, 1);
          assert.equal(visible.split(caption).length - 1, 1);
        }
        const clientRef = await application.evaluate(() => globalThis.fixture.sends.at(-1).scene_meta.client_ref);
        assert.ok(!visible.includes(directory), 'Local path visible in ' + scenario);
        assert.ok(!visible.includes(clientRef), 'Attachment reference visible in ' + scenario);
        assert.equal(await page.locator('.composer-queue-item').count(), 0);
      }
      const { failures, sends, uploads } = await application.evaluate(() => globalThis.fixture);
      const hasDiskImage = names[0].endsWith('.dmg');
      const localOnly = scenario === 'upload' || scenario === 'xlsx-upload';
      const expectedFailures = {
        'xlsx-upload': ['upload'], 'xlsx-parse': ['parse'], upload: ['upload'], mixed: ['upload'], jobs: ['jobs'],
      };
      assert.deepEqual(failures, expectedFailures[scenario] ?? []);
      assert.deepEqual(uploads.map(file => file.filename), names);
      assert.ok(uploads.every(file => file.method === 'POST'));
      if (hasDiskImage && process.platform === 'darwin')
        assert.equal(uploads[0].mime, 'application/x-apple-diskimage');
      assert.equal(sends.length, scenario === 'rejected' ? 2 : 1);
      if (scenario === 'rejected') assert.deepEqual(sends[1], sends[0]);
      const { message, scene_meta } = sends[0];
      if (caption) assert.ok(message.startsWith(caption));
      else {
        for (const name of names) assert.ok(message.includes(name), 'A document-only send must identify ' + name);
      }
      assert.ok(message.includes(scene_meta.client_ref), scenario);
      assert.ok(!message.includes('Chapter excerpt'));
      assert.match(scene_meta.client_ref, localOnly ? /^doc_[a-f0-9-]{36}$/ : /^msg_[a-f0-9]{64}$/);
      const paths = Object.fromEntries(sources.map((file, index) => [index + 1, file]));
      assert.ok(message.includes(JSON.stringify(paths)), scenario);
      assert.ok(scene_meta.guide.includes(JSON.stringify(paths)));
      assert.equal(scene_meta.guide.includes('报价 123.45'), scenario === 'xlsx-ready' || scenario === 'xlsx-caption');
      assert.ok(!message.includes('报价 123.45'));
      assert.equal(scene_meta.guide.includes('Chapter excerpt'), ['parsed', 'rejected', 'mixed'].includes(scenario));
      assert.equal(scene_meta.attachment_sources, undefined);
      assert.doesNotMatch(JSON.stringify(sends[0]), /UNSUPPORTED_TYPE|JOB_NOT_FOUND|MESSAGE_NOT_FOUND/);
      if (scenario === 'xlsx-parse') {
        // A modified file can no longer substitute for an unavailable parse.
        await writeFile(sources[0], 'changed');
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await user.getByRole('alert').filter({ hasText: spreadsheet }).waitFor({ state: 'attached' });
      }
      console.log('PASS ' + scenario + ' — attachment send carries a verified original, one receipt after reload');
    } finally {
      await application.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
