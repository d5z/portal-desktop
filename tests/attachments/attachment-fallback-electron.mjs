import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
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
          if (filename.endsWith('.dmg')) {
            // Lose the in-memory selection after enqueue. Only a saved source can resolve it.
            if (scenario === 'upload' && fixture.uploads.length === 1)
              proxy.attachmentSources = new AttachmentDownloads(app.getPath('userData'), async () => undefined, async () => '');
            fixture.failures.push('upload');
            return Response.json({ error: { code: 'UNSUPPORTED_TYPE' } }, { status: 415 });
          }
          view.parts.push({ type: 'attachment', name: filename, size, mime, attachment_id: 'att_pdf', parse_status: 'uploaded' });
          return Response.json({ attachment: { attachment_id: 'att_pdf' } });
        }
        if (p.endsWith('/complete')) return Response.json({ attachment_id: 'att_pdf', status: 'ready' });
        if (p.endsWith('/parse')) return Response.json({ job_id: 'job_pdf', attachment_id: 'att_pdf' });
        if (p === '/api/media-jobs/job_pdf') return Response.json({
          job_id: 'job_pdf', attachment_id: 'att_pdf', status: 'succeeded', result_id: 'result_pdf',
        });
        if (p.endsWith('/parsed')) return Response.json({
          attachment_id: 'att_pdf', parse_result_id: 'result_pdf', complete: true,
          total_segments: 1, segments: [{ text: 'Chapter excerpt', location: { page: 1 } }],
        });
        if (p === '/api/attachment-messages' && init.method === 'GET') return Response.json({ messages: [] });
        if (p === '/api/attachment-messages' || p === '/api/attachment-messages/' + view.message_id) {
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
          if (body.delivery_status === 'accepted' && scenario === 'jobs') view.parts.at(-1).parse_status = 'unavailable';
          return Response.json(view);
        }
        if (p.endsWith('/api/chat/stream')) {
          const sent = JSON.parse(init.body);
          fixture.sends.push(sent);
          if (!sent.message?.trim()) return Response.json({ error: 'Empty message' }, { status: 400 });
          if (scenario === 'rejected' && fixture.sends.length === 1)
            return Response.json({ error: { code: 'INVALID_MESSAGE', message: 'private' } }, { status: 422 });
          fixture.history.push({ seq: fixture.sends.length, role: 'user', scene_id: scene.scene_id,
            content: sent.message, scene_meta: sent.scene_meta, at: new Date().toISOString() });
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

  for (const [scenario, ...names] of [
    ['upload', 'Installer (1).dmg'],
    ['jobs', 'Chapter 1.pdf'],
    ['parsed', 'Chapter 2 - signed (1).pdf'],
    ['rejected', 'Chapter 3.pdf'],
    ['mixed', 'Installer.dmg', 'Chapter 4.pdf'],
  ]) {
    const sources = names.map(name => path.join(directory, name));
    for (const source of sources) {
      if (source.endsWith('.dmg')) await writeFile(source, 'synthetic disk image');
      else await copyFile('tests/fixtures/pdf-decoders/ccitt.pdf', source);
    }
    const application = await electron.launch({ args: [main, '--fixture=' + scenario] });
    try {
      const page = await application.firstWindow();
      page.setDefaultTimeout(10000);
      const ready = () => page.waitForFunction(() => performance.getEntriesByName('loom:ready').length);
      await ready();
      await page.locator('#file-input').setInputFiles(sources);
      await page.locator('#send-btn').click();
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
        if (scenario === 'mixed') {
          const visible = (await user.innerText()).replaceAll('\n', '');
          for (const name of names) assert.ok(visible.includes(name), 'Missing visible file name ' + name);
        }
        assert.equal(await page.locator('.composer-queue-item').count(), 0);
      }
      const { failures, sends, uploads } = await application.evaluate(() => globalThis.fixture);
      const hasDiskImage = names[0].endsWith('.dmg');
      assert.deepEqual(failures, hasDiskImage ? ['upload'] : scenario === 'jobs' ? ['jobs'] : []);
      assert.deepEqual(uploads.map(file => file.filename), names);
      assert.ok(uploads.every(file => file.method === 'POST'));
      if (hasDiskImage && process.platform === 'darwin')
        assert.equal(uploads[0].mime, 'application/x-apple-diskimage');
      assert.equal(sends.length, scenario === 'rejected' ? 2 : 1);
      if (scenario === 'rejected') assert.deepEqual(sends[1], sends[0]);
      const { message, scene_meta } = sends[0];
      for (const name of names) assert.ok(message.includes(name), 'A document-only send must identify ' + name);
      assert.ok(!message.includes(directory));
      assert.ok(!message.includes('Chapter excerpt'));
      assert.match(scene_meta.client_ref, scenario === 'upload' ? /^doc_[a-f0-9-]{36}$/ : /^msg_[a-f0-9]{64}$/);
      const paths = Object.fromEntries(sources.map((file, index) => [index + 1, file]));
      assert.ok(scene_meta.guide.includes(JSON.stringify(paths)));
      assert.equal(scene_meta.guide.includes('Chapter excerpt'), ['parsed', 'rejected', 'mixed'].includes(scenario));
      assert.equal(scene_meta.attachment_sources, undefined);
      assert.doesNotMatch(JSON.stringify(sends[0]), /UNSUPPORTED_TYPE|JOB_NOT_FOUND/);
      console.log('PASS ' + scenario + ' — file-only send carries a verified original, one receipt after reload');
    } finally {
      await application.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
