import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { buildAttachmentChat } from '../support/attachment-fallback.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'town-attachment-input-'));
const caption = '请核对附件';
const picture = path.join(directory, '示例.png');
const documentFile = path.join(directory, '核对.txt');
const empty = path.join(directory, '空文件.txt');
const unreadable = path.join(directory, '读取失败.png');
const text = '核对内容：123.45\n';
const screenshots = process.env.ATTACHMENT_INPUT_SCREENSHOTS;

async function addFiles(page, method, files) {
  if (method === 'picker') {
    await page.getByRole('button', { name: '添加附件和工具' }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: /上传附件/ }).click();
    await (await chooser).setFiles(files);
    return;
  }
  // Chromium creates trusted, disk-backed File objects so preload can verify the originals.
  const session = await page.context().newCDPSession(page);
  const { x, y, width, height } = await page.locator('#messages').boundingBox();
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await session.send('Input.dispatchDragEvent', {
      type, x: x + width / 2, y: y + height / 2, data: { items: [], files, dragOperationsMask: 1 },
    });
  }
  await session.detach();
}

async function failedSelection(application, page, method) {
  await application.evaluate(() => { globalThis.fixture.refuseSource = true; });
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (file) {
      if (file.name === '读取失败.png') throw new DOMException('Private path', 'NotReadableError');
      return read.call(this, file);
    };
  });
  await addFiles(page, method, [picture, empty, unreadable, documentFile]);
  await page.getByText(/不能添加空文件.*空文件\.txt/).waitFor();
  await page.getByRole('strong').filter({ hasText: /无法读取附件.*读取失败\.png/ }).waitFor();
  await page.getByRole('strong').filter({ hasText: /无法登记本机原件.*核对\.txt.*重新选择/ }).waitFor();
  await page.locator('.pending-file-open').waitFor();
  const visible = await page.locator('body').innerText();
  assert.doesNotMatch(visible, /Private path/);
  assert.ok(!visible.includes(directory));
  assert.equal(await page.locator('#input').innerText(), caption);
  assert.equal(await page.locator('.pending-file').count(), 1);
  assert.equal(await application.evaluate(() => globalThis.fixture.sends.length), 0);
  if (screenshots) await page.screenshot({ path: path.join(screenshots, method + '-errors.png') });
  console.log('PASS', method, '— empty file, read failure and source registration failure identified. Draft and valid image retained, zero sends.');
  await application.evaluate(() => { globalThis.fixture.refuseSource = false; });
}

try {
  const main = await buildAttachmentChat(directory);
  const image = await readFile('resources/branding/notification-black@2x.png');
  await writeFile(picture, image);
  await writeFile(documentFile, text);
  await writeFile(empty, '');
  await writeFile(unreadable, image);
  for (const method of ['drop', 'picker']) {
    for (const kind of ['image', 'document', 'reselect']) {
      const scenario = 'input-' + method + '-' + kind;
      const application = await electron.launch({ args: [main, '--fixture=' + scenario] });
      try {
        const page = await application.firstWindow();
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.waitForFunction(() => performance.getEntriesByName('loom:ready').length);
        await page.locator('#input').fill(caption);
        const hasImage = kind !== 'document', hasDocument = kind !== 'image';
        if (kind === 'reselect') await failedSelection(application, page, method);
        await addFiles(page, method, [hasDocument ? documentFile : picture]);
        const expected = [...(hasImage ? ['示例.png'] : []), ...(hasDocument ? ['核对.txt'] : [])];
        for (const name of expected)
          await page.getByRole('button', { name: '移除 ' + name, exact: true }).waitFor();
        await page.locator('#send-btn').click();
        const bubble = page.locator('.message.user');
        for (const reload of [false, true]) {
          if (reload) await page.reload();
          await page.waitForFunction(() => window.session?.state.items.some(item => item.role === 'user' && item.historySeq));
          await bubble.getByText(caption, { exact: true }).waitFor();
          for (const name of expected)
            await bubble.getByRole('button', { name: '预览 ' + name, exact: true }).waitFor();
          assert.equal(await bubble.count(), 1);
          assert.equal(await page.locator('.composer-queue-item').count(), 0);
          assert.equal(await bubble.getByRole('alert').count(), 0);
        }
        if (screenshots) await page.screenshot({ path: path.join(screenshots, scenario + '.png') });
        const { sends, history, uploads, objects } = await application.evaluate(() => globalThis.fixture);
        assert.equal(sends.length, 1);
        assert.equal(history.length, 1);
        assert.deepEqual(uploads.map(file => file.filename), hasDocument ? ['核对.txt'] : []);
        assert.deepEqual(objects, hasDocument ? [Buffer.from(text).toString('base64')] : []);
        const { content, message, scene_meta } = sends[0];
        assert.equal((message ?? content[0].text).split('\n\n[attachment-originals:')[0], caption);
        if (hasImage) {
          assert.equal(content.length, 2);
          assert.equal(content[0].type, 'text');
          assert.deepEqual(content[1], { type: 'image', media_type: 'image/png', data: image.toString('base64') });
          await bubble.getByRole('button', { name: '预览 示例.png' }).click();
          const preview = page.getByRole('dialog', { name: '图片预览：示例.png' });
          await preview.locator('img[alt="示例.png"]').first().evaluate(img => img.decode());
          await page.keyboard.press('Escape');
          await preview.waitFor({ state: 'hidden' });
        }
        if (hasDocument) {
          assert.ok(scene_meta.guide.includes(JSON.stringify({ [hasImage ? 2 : 1]: documentFile })));
          await page.evaluate(() => {
            window.addEventListener('message', ({ data, ports }) => {
              if (data.type !== 'beings:file-preview') return;
              window.previewText = data.text;
              ports[0].postMessage('close');
            });
          });
          await bubble.getByRole('button', { name: '预览 核对.txt' }).click();
          await page.waitForFunction(() => window.previewText !== undefined);
          assert.equal(await page.evaluate(() => window.previewText), text);
        }
        assert.deepEqual(errors, []);
        const received = [hasImage && content[1].data, ...objects].filter(Boolean);
        console.log('PASS', scenario, JSON.stringify({
          caption, sends: sends.length, historyAfterReload: history.length, uploads: uploads.length,
          previews: received.map((bytes, index) => ({
            name: expected[index], sha256: createHash('sha256').update(bytes, 'base64').digest('hex'),
          })),
        }));
      } finally {
        await application.close();
      }
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
