import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { buildAttachmentChat } from '../support/attachment-fallback.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'town-attachment-recovery-'));
const file = path.join(directory, '核对.txt');
const text = '12345';
const screenshots = process.env.ATTACHMENT_RECOVERY_SCREENSHOTS;

try {
  await writeFile(file, text);
  const main = await buildAttachmentChat(directory);
  for (const scenario of ['interrupted', 'accepted', 'rejected', 'unknown']) {
    const application = await electron.launch({ args: [main, '--fixture=recovery-' + scenario] });
    const page = await application.firstWindow();
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    page.setDefaultTimeout(20000);
    const ready = () => page.waitForFunction(() => performance.getEntriesByName('loom:ready').length);
    const reload = async () => { await page.reload(); await ready(); };
    const set = values => application.evaluate((_, changes) => { Object.assign(globalThis.fixture, changes); }, values);
    const snapshot = () => application.evaluate(() => globalThis.fixture);
    const bubble = page.locator('.message.user');
    const queued = page.locator('.composer-queue-item');
    const capture = async label => {
      if (screenshots) await page.screenshot({ path: path.join(screenshots, scenario + '-' + label + '.png') });
      const { sends, uploads, history, records, objects } = await snapshot();
      console.log(scenario, label, JSON.stringify({
        chatPosts: sends.length, receipts: history.length, reservations: uploads.length,
        uploadedObjects: objects.length, attachmentRecords: records.length,
        visible: await queued.or(bubble).allInnerTexts(),
      }));
    };
    try {
      const interrupted = scenario === 'interrupted';
      const accepted = scenario === 'accepted';
      const unknown = scenario === 'unknown';
      const caption = accepted ? '' : '请核对附件';
      await ready();
      await set({ cutUpload: interrupted, rejectUpload: !interrupted, rejectChat: scenario === 'rejected', loseChat: unknown });
      if (caption) await page.locator('#input').fill(caption);
      await page.locator('#file-input').setInputFiles(file);
      await page.getByRole('button', { name: '移除 核对.txt', exact: true }).waitFor();
      await page.locator('#send-btn').click();
      if (interrupted) {
        await queued.getByText(/附件传输中断/).waitFor();
        assert.equal((await snapshot()).sends.length, 0);
        await capture('offline');
        await reload();
        await queued.getByText(/等待连接恢复/).waitFor();
        assert.equal((await snapshot()).uploads.length, 1);
        await set({ networkDown: false });
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
      } else {
        const row = accepted ? bubble : queued;
        const choose = async original => {
          const chooser = page.waitForEvent('filechooser');
          await row.getByRole('button', { name: '选择原件单独补传' }).click();
          await (await chooser).setFiles(original);
        };
        await row.getByText(/申请上传地址失败/).waitFor();
        if (unknown) {
          await queued.getByText(/消息送达未确认/).waitFor();
          await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(360, 640));
        }
        if (!accepted) assert.ok((await row.innerText()).includes(caption));
        await capture('local');
        await set({ rejectUpload: false });
        if (accepted) {
          await choose({ name: '核对.txt', mimeType: 'text/plain', buffer: Buffer.from('54321') });
          await row.getByText(/文件与原件不匹配/).waitFor();
          assert.equal((await snapshot()).uploads.length, 1);
          await set({ loseRecord: true });
        }
        await choose(file);
        if (accepted) {
          await row.getByText(/附件记录创建未确认/).waitFor();
          await capture('lost-record');
          await reload();
          await bubble.getByRole('button', { name: '核实并恢复' }).click();
        }
        const stored = unknown ? /已确认远端附件记录，正文送达未确认/ :
          accepted ? /已确认远端附件记录/ : /已确认远端附件记录，正文未送达/;
        await row.getByText(stored).waitFor();
        assert.equal(await bubble.count(), Number(accepted));
        await capture('repaired');
        await set({ discover: true });
        await reload();
        await row.getByText(stored).waitFor();
        const { sends, records, history } = await snapshot();
        assert.equal(sends.length, 1);
        assert.equal(history.length, Number(accepted));
        assert.equal(records.length, 1);
        assert.equal(records[0].text, '');
        assert.deepEqual(records[0].attachment_ids, ['att_pdf']);
        if (!accepted) assert.equal(await bubble.count(), 0);
        if (unknown) {
          const review = queued.getByRole('button', { name: '重新核对' });
          await review.click();
          await queued.getByText(stored).waitFor();
          assert.equal((await snapshot()).sends.length, 1);
          assert.equal(await queued.getByRole('button', { name: /重试/ }).count(), 0);
          await capture('no-receipt');
          // Only the late Heart echo, including its original document reference, settles the row.
          await application.evaluate(() => {
            const f = globalThis.fixture;
            f.history.push({ seq: 1, role: 'user', content: f.sends[0].message, scene_id: 'room' });
          });
          await review.click();
        } else if (!accepted) {
          await queued.getByRole('alert').filter({ hasText: /HTTP 422.*INVALID_MESSAGE/ }).waitFor({ state: 'attached' });
          await queued.getByRole('button', { name: '重试发送消息' }).click();
        }
      }
      for (const refresh of [false, true]) {
        if (refresh) await reload();
        await page.waitForFunction(() => window.session.state.items.some(item => item.role === 'user' && item.historySeq));
        await queued.waitFor({ state: 'detached' });
        if (!interrupted) await bubble.getByText('已确认远端附件记录', { exact: true }).waitFor();
        if (caption) await bubble.getByText(caption, { exact: true }).waitFor();
        await bubble.getByText('核对.txt', { exact: true }).first().waitFor();
        assert.equal(await bubble.count(), 1);
        assert.equal((await bubble.textContent()).split('核对.txt').length - 1, 1);
        assert.doesNotMatch(await bubble.innerText(), /未送达|送达未确认|单独补传|仅本机可用/);
      }
      const { sends, history, uploads, objects, records } = await snapshot();
      assert.equal(uploads.length, 2);
      assert.ok(uploads[0].key);
      assert.equal(uploads[1].key, uploads[0].key);
      assert.deepEqual(objects, [Buffer.from(text).toString('base64')]);
      assert.equal(records.length, 1);
      if (!interrupted) assert.equal(records[0].key, uploads[0].key);
      assert.equal(sends.length, scenario === 'rejected' ? 2 : 1);
      if (sends.length === 2) assert.deepEqual(sends[1], sends[0]);
      assert.equal(history.length, 1);
      assert.deepEqual(failures, []);
      await capture('delivered');
      console.log('PASS', scenario, '— same upload key, one stored file and one received message after reload');
    } catch (error) {
      await capture('failure');
      throw error;
    } finally {
      await application.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
