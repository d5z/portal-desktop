// Standalone fixture. Only the in-process gateway double sees the test credential.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createProxy } from '../web/proxy.mjs';
const result = await build({
  stdin: {
    contents: `
export {createChatTransport} from './desktop/renderer/chat/runtime/transport';
export {messageReferences} from './desktop/renderer/chat/attachments/services/messages';
export {attachmentAPI} from './web/attachment-api';
export {prepareAttachments} from './desktop/renderer/chat/attachments/services/attachments';
export {createComposerDraft} from './desktop/renderer/chat/runtime/composer-draft';
export {bindBrowserAttachments,attachmentFetch} from './desktop/renderer/shared/services/attachment-transport';
`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  loader: { '.svg': 'text', '.scss': 'empty' },
});
import { createRequire } from 'node:module';
const mod = { exports: {} };
new Function('module', 'exports', 'require', result.outputFiles[0].text)(
  mod,
  mod.exports,
  createRequire(import.meta.url),
);
const {
  attachmentAPI,
  prepareAttachments,
  createComposerDraft,
  bindBrowserAttachments,
  attachmentFetch,
} = mod.exports;
const server = createServer(createProxy({ attachmentAPI }));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port + '/attachment-api';
const original = globalThis.fetch;
const requests = [];
const messageId = 'msg_' + 'a'.repeat(64);
const view = {
  version: 1,
  channel: 'portal',
  message_id: messageId,
  scene_id: 'web-test',
  created_at: 1,
  delivery_status: 'pending',
  parts: [
    {
      type: 'attachment',
      name: 'test.txt',
      mime: 'text/plain',
      size: 5,
      attachment_id: 'abc',
      parse_status: 'uploaded',
    },
  ],
};
globalThis.fetch = async (url, init) => {
  const { origin, pathname } = new URL(url);
  requests.push(pathname);
  if (origin === 'https://fixture.oss-cn-test.aliyuncs.com') {
    assert(!init.headers.has('authorization'));
    assert.equal(await new Response(init.body).text(), 'hello');
    return new Response(null);
  }
  assert.equal(origin, 'https://beings.town');
  assert.equal(init.headers.get('authorization'), 'Bearer test');
  assert.equal(init.headers.get('x-being-id'), 'demo');
  if (pathname.endsWith('/uploads')) {
    assert.equal(new URL(url).searchParams.get('conversation_ref'), 'portal:web-test');
    assert.equal(JSON.parse(init.body).size, 5);
    assert(init.headers.get('idempotency-key'));
    return Response.json({
      attachment: { attachment_id: 'abc' },
      upload: { url: 'https://fixture.oss-cn-test.aliyuncs.com/file', method: 'PUT' },
    });
  }
  if (pathname.endsWith('/complete'))
    return Response.json({ status: 'ready', attachment_id: 'abc' });
  if (pathname.endsWith('/attachment-messages')) {
    const body = JSON.parse(init.body);
    assert.deepEqual(body.attachment_ids, ['abc']);
    assert.equal(body.scene_id, 'web-test');
    assert.equal(body.scene_label, '测试对话');
    assert.equal(body.text, '你看看');
    return Response.json(view);
  }
  if (pathname.endsWith(messageId)) return Response.json(view);
  if (pathname.endsWith('/parse') || pathname.endsWith('/media-jobs/job'))
    return Response.json({
      attachment_id: 'abc',
      job_id: 'job',
      status: 'succeeded',
      result_id: 'r',
    });
  if (pathname.endsWith('/parsed'))
    return Response.json({
      attachment_id: 'abc',
      parse_result_id: 'r',
      complete: true,
      total_segments: 1,
      segments: [{ text: 'hello' }],
    });
  throw Error(pathname);
};
try {
  const endpoint = 'https://echo.beings.town/demo';
  bindBrowserAttachments({
    endpoint,
    request(path, init) {
      const headers = new Headers(init.headers);
      headers.set('authorization', 'Bearer test');
      headers.set('x-being-id', 'demo');
      headers.set('x-portal-scene-id', 'web-test');
      return original(base + path, { ...init, headers });
    },
  });
  const signal = AbortSignal.timeout(10000);
  const state = {
    items: [],
    desktop: false,
    draft: '你看看',
    currentScene: { sceneId: 'web-test' },
    composer: {},
    params: new URLSearchParams(),
  };
  const composer = createComposerDraft(
    state,
    signal,
    () => 1,
    () => {},
    (_role, error) => {
      throw Error(error);
    },
  );
  composer.handleFiles([new File(['hello'], 'test.txt', { type: 'text/plain' })]);
  assert(!composer.reading);
  assert(await composer.prepareSend(null, { draft: state.draft, files: composer.snapshot() }));
  const entry = composer.stageQueuedSend(state.draft);
  assert.equal(state.files.length, 0);
  assert.equal(entry.files[0].blob.size, 5);
  const phases = [];
  const context = await prepareAttachments({
    key: 'demo',
    text: entry.text,
    files: entry.files,
    sceneId: 'web-test',
    sceneLabel: '测试对话',
    transfer: {},
    signal,
    save: async () => {},
    show: () => {},
    progress: (_, p) => phases.push(p.phase),
    request: (path, init) => attachmentFetch(endpoint, path, init),
  });
  assert.equal(context.client_ref, messageId);
  assert(context.guide.includes('hello'));
  assert(phases.includes('uploading') && phases.includes('complete'));
  assert.equal(requests.filter((path) => path.endsWith('/uploads')).length, 1);
  assert.equal((await original(base + '/api/attachments')).status, 401);
  assert.equal((await original(base + '/api/chat/stream')).status, 404);
  await assert.rejects(attachmentFetch('other', '/api/attachments'));
  globalThis.location = new URL(base);
  const transport = mod.exports.createChatTransport(
    { ...state, soul: {} },
    { connection: { api: endpoint } },
    signal,
    {},
  );
  for (const [message, guide] of [
    ['你看看', context.guide],
    ['', context.guide],
    ['长附件', context.guide + 'a'.repeat(4000)],
  ]) {
    const payload = {
      message,
      ...transport.browserScenePayload(state.currentScene, guide, context),
    };
    let sent;
    globalThis.fetch = async (url, init) => {
      assert.equal(new URL(url).pathname, '/demo/api/chat/stream');
      sent = JSON.parse(init.body);
      return new Response(null);
    };
    await transport.sendRequest(
      { method: 'POST', body: JSON.stringify(payload), signal },
      false,
      () => {},
    );
    assert.equal(sent.scene_meta.client_ref, messageId);
    assert.equal(sent.scene_meta.attachment_sources, undefined);
    assert.equal(sent.scene_id, 'web-test');
    assert(!sent.attachments);
    assert(sent.message && sent.message.startsWith(message));
    if (message === '你看看') assert.equal(sent.scene_meta.guide, guide);
    else {
      assert(!sent.scene_meta.guide);
      assert(sent.message.includes(guide));
      assert.deepEqual(mod.exports.messageReferences(sent.message), [messageId]);
    }
  }
  console.log('PASS draft → upload → parse → attachment reference, route and identity checks');
} finally {
  globalThis.fetch = original;
  server.close();
}
