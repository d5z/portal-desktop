import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import ExcelJS from 'exceljs';
import { _electron as electron } from 'playwright';
import { standaloneChat } from '../support/standalone-chat.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'town-attachment-fallback-'));
const main = path.join(directory, 'main.cjs');
const preload = path.join(directory, 'preload.cjs');
try {
  await standaloneChat(directory, { inspectSession: true });
  const options = { bundle: true, platform: 'node', external: ['electron'] };
  await build({ ...options, entryPoints: ['desktop/preload/preload.ts'], outfile: preload });
  await build({ ...options, outfile: main, stdin: { loader: 'ts', resolveDir: process.cwd(), contents: `
    import { app, BrowserWindow, ipcMain, protocol } from 'electron';
    import { registerShellIpc } from './desktop/main/app/shell-ipc';
    import { AttachmentDownloads } from './desktop/main/chat/downloads';
    import { ChatProxy } from './desktop/main/chat/proxy';
    import { registerLocalProtocol } from './tests/support/chat-protocol';

    const scenario = app.commandLine.getSwitchValue('fixture');
    const directory = ${JSON.stringify(directory)};
    app.setPath('userData', directory + '/' + scenario);
    protocol.registerSchemesAsPrivileged([{
      scheme: 'beings', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    }]);
    app.whenReady().then(async () => {
      const connection = { endpoint: 'https://echo.beings.town/alice', being: 'alice', token: 'fixture', homeAccountId: 'test' };
      const scene = { scene_id: 'room', scene_meta: { client: 'portal', scene_label: 'Room' } };
      const fixture = globalThis.fixture = { sends: [], failures: [], history: [], uploads: [] };
      const view = { version: 1, message_id: 'msg_' + 'a'.repeat(64), channel: 'portal', scene_id: scene.scene_id,
        created_at: Math.floor(Date.now() / 1000), delivery_status: 'pending', parts: [] };
      const proxy = new ChatProxy(() => connection, async (url, init = {}) => {
        const p = new URL(url).pathname;
        if (p === '/api/attachments/uploads') {
          const { filename, size, mime } = JSON.parse(init.body);
          fixture.uploads.push({ filename, mime, method: init.method });
          if (filename.endsWith('.dmg') || scenario === 'xlsx-upload') {
            // Lose the in-memory selection after enqueue. Only a saved source can resolve it.
            if (fixture.uploads.length === 1 && scenario !== 'mixed')
              proxy.attachmentSources = new AttachmentDownloads(app.getPath('userData'), async () => undefined, async () => '');
            fixture.failures.push('upload');
            return Response.json({ error: { code: 'UNSUPPORTED_TYPE' } }, { status: 415 });
          }
          view.parts.push({ type: 'attachment', name: filename, size, mime, attachment_id: 'att_pdf', parse_status: 'uploaded' });
          return Response.json({ attachment: { attachment_id: 'att_pdf' } });
        }
        if (p.endsWith('/complete')) return Response.json({ attachment_id: 'att_pdf', status: 'ready' });
        if (p.endsWith('/parse')) return Response.json({ job_id: 'job_pdf', attachment_id: 'att_pdf' });
        if (p === '/api/media-jobs/job_pdf') {
          if (scenario === 'xlsx-resume' || scenario.endsWith('-cancel') ||
              (scenario === 'xlsx-caption' && !fixture.finishParsing)) {
            fixture.parsing = true;
            return Response.json({ job_id: 'job_pdf', attachment_id: 'att_pdf', status: 'running' });
          }
          if (scenario === 'xlsx-parse') {
            fixture.failures.push('parse');
            Object.assign(view.parts.at(-1), { parse_status: 'failed', parse_result_id: null });
            return Response.json({ job_id: 'job_pdf', attachment_id: 'att_pdf', status: 'failed' });
          }
          return Response.json({
            job_id: 'job_pdf', attachment_id: 'att_pdf', status: 'succeeded', result_id: 'result_pdf',
          });
        }
        if (p.endsWith('/parsed')) return Response.json({
          attachment_id: 'att_pdf', parse_result_id: 'result_pdf', complete: true,
          total_segments: 1, segments: [{ text: scenario.startsWith('xlsx-') ? '报价 123.45' : 'Chapter excerpt', location: { page: 1 } }],
        });
        if (p === '/api/attachment-messages' && init.method === 'GET') return Response.json({ messages: [] });
        if (p === '/api/attachment-messages' || p === '/api/attachment-messages/' + view.message_id) {
          if (fixture.offline) return Response.json({ error: { code: 'MESSAGE_NOT_FOUND' } }, { status: 404 });
          const body = init.body ? JSON.parse(init.body) : {};
          if (body.text) view.parts.unshift({ type: 'text', text: body.text });
          if (body.jobs && scenario === 'jobs') {
            fixture.failures.push('jobs');
            return Response.json({ error: { code: 'JOB_NOT_FOUND' } }, { status: 404 });
          }
          if (body.jobs) Object.assign(view.parts.at(-1), {
            job_id: 'job_pdf', parse_result_id: 'result_pdf', parse_status: 'ready',
          });
          if (body.delivery_status) view.delivery_status = body.delivery_status;
          if (body.delivery_status === 'cancelled') fixture.cancelled = true;
          if (body.delivery_status === 'accepted' && scenario === 'jobs') view.parts.at(-1).parse_status = 'unavailable';
          return Response.json(view);
        }
        if (p.endsWith('/api/chat/stream')) {
          const sent = JSON.parse(init.body);
          fixture.sends.push(sent);
          if (!sent.message?.trim()) return Response.json({ error: 'Empty message' }, { status: 400 });
          if (scenario === 'rejected' && fixture.sends.length === 1)
            return Response.json({ error: { code: 'INVALID_MESSAGE', message: 'private' } }, { status: 422 });
          // Older Heart servers echo only the submitted text, including the attachment note.
          fixture.history.push({ seq: fixture.sends.length, role: 'user', scene_id: scene.scene_id,
            content: sent.message, at: new Date().toISOString() });
          return Response.json({}, { status: 202 });
        }
        if (p.endsWith('/api/history')) return Response.json({ messages: fixture.history });
        if (p.endsWith('/api/stream/active')) return new Response(null, { status: 204 });
        if (p.endsWith('/health')) return new Response('OK');
        return Response.json({ name: 'Alice', being_id: 'alice' });
      }, scene);
      const downloads = new AttachmentDownloads(app.getPath('userData'), async () => undefined, async () => '');
      registerShellIpc({
        directory, store: { connection }, currentScene: () => scene.scene_id, attachmentDownloads: downloads,
        handle(channel, handler) {
          if (channel === 'beings:attachment-source') ipcMain.handle(channel, (_, ...args) => handler(...args));
        },
      });
      registerLocalProtocol(directory, proxy, { downloads });
      const window = globalThis.mainWindow = new BrowserWindow({
        show: false, webPreferences: { sandbox: true, contextIsolation: true, preload: ${JSON.stringify(preload)} },
      });
      await window.loadURL('beings://chat/?desktop_probe=1&scene_id=room&history_scope=' + encodeURIComponent(connection.endpoint));
    });
  ` } });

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
