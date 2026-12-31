// pnpm run build:chat && node tests/chat/attachment-handoff-electron.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from 'playwright';
import { buildAttachmentChat } from '../support/attachment-fallback.mjs';

const directory = await mkdtemp(join(tmpdir(), 'chat-handoff-'));
const caption = '核对定稿及数量';
const draft = '下一条草稿，暂不发送';
const image = await readFile('resources/branding/notification-black@2x.png');
const document = Buffer.from('修订稿，印制 37 份');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function verify(application, late) {
  const page = await application.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(12000);
  const set = (changes) =>
    application.evaluate((_, changes) => Object.assign(globalThis.fixture, changes), changes);
  const snapshot = () => application.evaluate(() => globalThis.fixture);
  const ready = () => page.waitForFunction(() => performance.getEntriesByName('loom:ready').length);
  const outbox = () =>
    page.evaluate(async () => {
      const read = (request) =>
        new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const db = await read(indexedDB.open('portal-scene-outbox'));
      const rows = await read(db.transaction('sends').objectStore('sends').getAll());
      db.close();
      return rows.map(({ id, text, phase, files, unreadableFiles }) => ({
        id,
        text,
        phase,
        names: files.map((file) => file.name),
        missing: unreadableFiles,
      }));
    });
  const input = page.locator('#input');
  const row = page.locator('.composer-queue-item');
  const bubble = page.locator('.message.user');
  const picture = join(directory, '定稿.png');
  const source = join(directory, '初稿.txt');
  const replacement = join(directory, '修订稿.txt');
  await writeFile(picture, image);
  await writeFile(source, '废弃稿，不能上传');
  await writeFile(replacement, document);
  await ready();
  await set({ networkDown: true, rejectUpload: true, rejectChat: !late, delayReceipt: late });
  await input.fill(caption);
  await page.locator('#file-input').setInputFiles([source, picture]);
  await page.getByRole('button', { name: '移除 定稿.png' }).waitFor();
  await page.locator('#send-btn').click();
  await row.getByText(/等待连接恢复/).waitFor();
  await input.fill(draft);
  await rename(source, source + '.moved');
  await rm(picture);
  await set({ networkDown: false });
  await row.getByText(/无法读取.*初稿/).waitFor();
  const reload = async () => {
    await page.reload();
    await ready();
    await page.waitForFunction(
      (text) => document.querySelector('#input')?.editor?.getMarkdown() === text,
      draft,
    );
    assert.equal(await page.locator('.pending-file').count(), 0);
  };
  await reload();
  const id = await row.getAttribute('data-queue-id');
  const [saved] = await outbox();
  assert.deepEqual(await outbox(), [
    {
      id: saved.id,
      text: caption,
      phase: 'failed',
      names: ['定稿.png', '初稿.txt'],
      missing: [1],
    },
  ]);
  const select = async (name, file) => {
    const picker = page.waitForEvent('filechooser');
    await row.getByRole('button', { name, exact: true }).click();
    await (await picker).setFiles(file);
  };
  await select('重新选择文件', replacement);
  await row.getByText(/附件已替换/).waitFor();
  assert.equal(await row.getAttribute('data-queue-id'), id);
  assert.ok((await row.innerText()).includes(caption));
  await reload();
  await row.getByText(/附件已替换/).waitFor();
  assert.deepEqual(await outbox(), [{ ...saved, names: ['定稿.png', '修订稿.txt'], missing: [] }]);
  assert.deepEqual((await snapshot()).uploads, []);
  assert.deepEqual((await snapshot()).sends, []);
  await row.getByRole('button', { name: '重试附件处理' }).click();
  await row.getByText(/申请上传地址失败/).waitFor();
  await set({ rejectUpload: false });
  await select('选择原件单独补传', replacement);
  const status = late ? /已确认远端附件记录，正文送达未确认/ : /已确认远端附件记录，正文未送达/;
  await row.getByText(status).waitFor();
  await set({ discover: true });
  await reload();
  await row.getByText(status).waitFor();
  assert.deepEqual(await outbox(), [
    {
      ...saved,
      phase: late ? 'sending' : 'failed',
      names: ['定稿.png', '修订稿.txt'],
      missing: undefined,
    },
  ]);
  const before = await snapshot();
  assert.equal(before.sends.length, 1);
  assert.equal(before.received.length, Number(late));
  assert.equal(before.history.length, 0);
  if (late) {
    const check = row.getByRole('button', { name: '重新核对' });
    await check.click();
    await check.and(page.locator(':enabled')).waitFor();
    assert.equal(await row.getByRole('button', { name: /重试/ }).count(), 0);
    await application.evaluate(() => {
      const f = globalThis.fixture;
      f.history.push({
        seq: 1,
        role: 'user',
        scene_id: 'room',
        content: f.received[0].content[0].text,
      });
    });
    await check.click();
  } else {
    await row.getByRole('button', { name: '重试发送消息' }).click();
  }
  for (const cold of [false, true]) {
    if (cold) await reload();
    await row.waitFor({ state: 'detached' });
    await bubble.getByText(caption, { exact: true }).waitFor();
    await bubble.getByText('已确认远端附件记录', { exact: true }).waitFor();
    assert.equal(await bubble.count(), 1);
    assert.equal(await input.evaluate((el) => el.editor.getMarkdown()), draft);
    const bytes = await bubble.locator('[data-slot=image-thumbnail] img').evaluate(async (img) => {
      await img.decode();
      return new Uint8Array(await (await fetch(img.currentSrc)).arrayBuffer()).toBase64();
    });
    assert.equal(bytes, image.toString('base64'));
  }
  assert.deepEqual(await outbox(), []);
  const { sends, history, received, records, uploads, objects } = await snapshot();
  assert.equal(sends.length, late ? 1 : 2);
  assert.equal(received.length, 1);
  assert.equal(history.length, 1);
  for (const post of sends) assert.deepEqual(post, received[0]);
  const [text, photo] = received[0].content;
  assert.equal(text.text.split('\n\n[attachment-originals:')[0], caption);
  assert.equal(photo.data, image.toString('base64'));
  assert.equal(uploads.length, 2);
  assert.ok(uploads[0].key);
  assert.equal(uploads[1].key, uploads[0].key);
  assert.deepEqual(objects, [document.toString('base64')]);
  assert.equal(records.length, 1);
  assert.equal(records[0].text, '');
  assert.deepEqual(errors, []);
  console.log(
    'PASS',
    JSON.stringify({
      late,
      caption,
      draft,
      posts: sends.length,
      received: received.length,
      reservations: uploads.length,
      objects: objects.length,
      image: hash(image),
      document: hash(document),
    }),
  );
}

try {
  const main = await buildAttachmentChat(directory);
  for (const late of [true, false]) {
    const application = await electron.launch({
      args: [main, '--fixture=recovery-handoff-' + late],
    });
    try {
      await verify(application, late);
    } finally {
      await application.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
