import path from 'node:path';
import { build } from 'esbuild';
import { standaloneChat } from './standalone-chat.mjs';

export async function buildAttachmentChat(directory) {
  const main = path.join(directory, 'main.cjs');
  const preload = path.join(directory, 'preload.cjs');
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
      const fixture = globalThis.fixture = { sends: [], received: [], failures: [], history: [], uploads: [], objects: [], records: [] };
      const view = { version: 1, message_id: 'msg_' + 'a'.repeat(64), channel: 'portal', scene_id: scene.scene_id,
        created_at: Math.floor(Date.now() / 1000), delivery_status: 'pending', parts: [] };
      const proxy = new ChatProxy(() => connection, async (url, init = {}) => {
        const p = new URL(url).pathname;
        if (fixture.networkDown) return new Response(null, { status: 503 });
        if (new URL(url).hostname === 'fixture.oss-cn-shanghai.aliyuncs.com' && init.method === 'PUT') {
          if (fixture.cutUpload) {
            fixture.cutUpload = false;
            fixture.networkDown = true;
            view.parts.pop();
            throw new TypeError('connection lost');
          }
          fixture.objects.push(Buffer.from(await new Response(init.body).arrayBuffer()).toString('base64'));
          return new Response(null, { status: 200 });
        }
        if (p === '/api/attachments/uploads') {
          const { filename, size, mime } = JSON.parse(init.body);
          fixture.uploads.push({ filename, mime, method: init.method, key: init.headers.get('Idempotency-Key') });
          if (fixture.rejectUpload) return Response.json({ error: { code: 'UNAVAILABLE' } }, { status: 503 });
          if (filename.endsWith('.dmg') || scenario === 'xlsx-upload') {
            // Lose the in-memory selection after enqueue. Only a saved source can resolve it.
            if (fixture.uploads.length === 1 && scenario !== 'mixed')
              proxy.attachmentSources = new AttachmentDownloads(app.getPath('userData'), async () => undefined, async () => '');
            fixture.failures.push('upload');
            return Response.json({ error: { code: 'UNSUPPORTED_TYPE' } }, { status: 415 });
          }
          view.parts.push({ type: 'attachment', name: filename, size, mime, attachment_id: 'att_pdf', parse_status: 'uploaded' });
          return Response.json({
            attachment: { attachment_id: 'att_pdf' },
            upload: scenario.startsWith('input-') || scenario.startsWith('recovery-') ? {
              url: 'https://fixture.oss-cn-shanghai.aliyuncs.com/att_pdf', method: 'PUT', headers: { 'Content-Type': mime },
            } : undefined,
          });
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
        if (p === '/api/attachment-messages' && init.method === 'GET')
          return Response.json({ messages: fixture.discover ? [view] : [] });
        if (p === '/api/attachment-messages' || p === '/api/attachment-messages/' + view.message_id) {
          if (fixture.offline) return Response.json({ error: { code: 'MESSAGE_NOT_FOUND' } }, { status: 404 });
          const body = init.body ? JSON.parse(init.body) : {};
          if (p === '/api/attachment-messages') {
            fixture.records.push({ ...body, key: init.headers.get('Idempotency-Key') });
            if (fixture.loseRecord) {
              fixture.loseRecord = false;
              fixture.discover = true;
              throw new TypeError('lost gateway receipt');
            }
          }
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
          const caption = sent.message ?? sent.content?.find(part => part.type === 'text')?.text;
          if (!caption?.trim()) return Response.json({ error: 'Empty message' }, { status: 400 });
          if (fixture.loseChat) throw new TypeError('lost chat receipt');
          if ((scenario === 'rejected' || fixture.rejectChat) && fixture.sends.length === 1)
            return Response.json({ error: { code: 'INVALID_MESSAGE', message: 'private' } }, { status: 422 });
          fixture.received.push(sent);
          if (fixture.delayReceipt) return new Response(null, { status: 503 });
          // Older Heart servers echo only the submitted text, including the attachment note.
          fixture.history.push({ seq: fixture.sends.length, role: 'user', scene_id: scene.scene_id,
            content: caption, at: new Date().toISOString() });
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
          if (channel === 'beings:attachment-source') ipcMain.handle(channel, (_, ...args) => {
            if (fixture.refuseSource) throw new Error('Private path: ' + args[0]);
            return handler(...args);
          });
        },
      });
      registerLocalProtocol(directory, proxy, { downloads });
      const window = globalThis.mainWindow = new BrowserWindow({
        show: false, webPreferences: { sandbox: true, contextIsolation: true, preload: ${JSON.stringify(preload)} },
      });
      await window.loadURL('beings://chat/?desktop_probe=1&scene_id=room&history_scope=' + encodeURIComponent(connection.endpoint));
    });
  ` } });
  return main;
}
