import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { desktopExecutable } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'pi-budget-'));
const workspace = path.join(directory, 'workspace');
const stateDirectory = path.join(directory, 'state');
const config = path.join(directory, 'portal.toml');
const modelPath = '/llm/fixture/v1/chat/completions';
const limit = 2 * 1024 * 1024;
const threshold = 1536 * 1024;
const modelRequests = [], workRequests = [], fixtureErrors = [];
const output = 'test-results/pi-request-budget-network.json';
let app, scenario = 'settings', historyBatch = 0, videoPath;

function pngImage() {
  const width = 1024, height = 640;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  const pixels = randomBytes(width * 3 * height);
  for (let row = 0; row < height; row++) pixels.copy(rows, row * (width * 3 + 1) + 1, row * width * 3, (row + 1) * width * 3);
  const chunk = (type, data) => {
    const payload = Buffer.concat([Buffer.from(type), data]);
    const buffer = Buffer.alloc(payload.length + 8);
    buffer.writeUInt32BE(data.length);
    payload.copy(buffer, 4);
    buffer.writeUInt32BE(crc32(payload), buffer.length - 4);
    return buffer;
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const server = createServer(async (request, response) => {
  if (request.url !== modelPath) {
    if (request.url.includes('/api/stream/active')) { response.writeHead(204).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ being_name: 'Budget fixture', messages: [] }));
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const payload = JSON.parse(body);
    const messages = payload.messages;
    const calls = new Set(messages.flatMap(message => (message.tool_calls || []).map(call => call.id)));
    const toolResults = messages.filter(message => message.role === 'tool');
    assert.ok(toolResults.every(message => calls.has(message.tool_call_id)), 'Every retained tool result must have its original call');
    const imageURLs = messages.flatMap(message => Array.isArray(message.content)
      ? message.content.filter(part => part.type === 'image_url').map(part => part.image_url.url) : []);
    const compacted = messages.some(message => typeof message.content === 'string' && message.content.startsWith('Earlier context excerpts'));
    const record = { scenario, method: request.method, path: request.url, requestBytes: body.length,
      contentType: request.headers['content-type'], contentEncoding: request.headers['content-encoding'] ?? null,
      toolResults: toolResults.length, maxToolResultBytes: Math.max(0, ...toolResults.map(message => Buffer.byteLength(JSON.stringify(message.content)))),
      imageBytes: imageURLs.map(url => Buffer.byteLength(url)), compacted };
    modelRequests.push(record);
    if (scenario === 'video-file') {
      const prompt = messages.filter(message => message.role === 'user').map(message => typeof message.content === 'string'
        ? message.content : message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')).join('\n');
      videoPath = /"path":"(portal-inputs-[a-f0-9-]+\/1-review\.mp4)"/.exec(prompt)?.[1];
      assert.ok(videoPath);
      assert.ok(body.length < 128 * 1024);
      assert.equal(imageURLs.length, 0);
    }
    if (scenario === 'text-only' && imageURLs.length) {
      const error = JSON.stringify({ error: { message: 'This model does not support image inputs.' } });
      Object.assign(record, { status: 400, responseContentType: 'application/json', responseBody: error });
      response.writeHead(400, { 'content-type': 'application/json' }).end(error);
      return;
    }
    if (body.length > limit || scenario === 'upstream-reject') {
      const text = '请求体超过 2 MiB；fixture 原始错误';
      Object.assign(record, { status: 413, responseContentType: 'text/plain', responseBody: text });
      response.writeHead(413, { 'content-type': 'text/plain', 'x-should-retry': 'true' }).end(text);
      return;
    }
    assert.ok(scenario === 'settings' || JSON.stringify(messages).includes(`CASE:${scenario}`), 'Current user instructions must survive compaction');
    let tools;
    if (scenario === 'history' && historyBatch < 10) {
      const batch = historyBatch++;
      tools = Array.from({ length: 6 }, (_, index) => ({ index, id: `call_log_${batch}_${index}`, type: 'function',
        function: { name: 'portal_file_read', arguments: JSON.stringify({ path: 'build.log' }) } }));
    }
    if (scenario === 'local-reject') {
      tools = [{ index: 0, id: 'call_large_write', type: 'function', function: { name: 'portal_file_write',
        arguments: JSON.stringify({ path: 'large.txt', content: 'x'.repeat(limit + 4096) }) } }];
    }
    const done = 'MODEL_DONE:' + scenario;
    const delta = tools ? { role: 'assistant', tool_calls: tools } : { role: 'assistant', content: done };
    const data = JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason: tools ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 8192, completion_tokens: 100, total_tokens: 8292 } });
    const reply = `data: ${data}\n\ndata: [DONE]\n\n`;
    Object.assign(record, { status: 200, responseContentType: 'text/event-stream', responseBytes: Buffer.byteLength(reply),
      ...(tools ? { toolCalls: tools.length } : { responseBody: reply }) });
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end(reply);
  } catch (error) {
    fixtureErrors.push(error.message);
    response.writeHead(500).end('Fixture assertion failed');
  }
});
const sockets = new WebSocketServer({ server, path: '/_relay' });
sockets.on('connection', socket => {
  let ready = false;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (!ready) {
      assert.equal(message.loom_token, 'local-budget-fixture');
      ready = true;
      socket.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' }));
    } else if (message.type === 'keepalive') socket.send('{"type":"keepalive_ack"}');
  });
});

try {
  await mkdir(workspace);
  await writeFile(config, `name = "budget-fixture"\nworkspace = ${JSON.stringify(workspace)}\nkits_enabled = false\n[subagent]\nstate_dir = ${JSON.stringify(stateDirectory)}\n`);
  const log = 'BUILD_START\n' + '工具输出包含中文和转义字符 " \\ \n'.repeat(1600) + '\nBUILD_END';
  await writeFile(path.join(workspace, 'build.log'), log);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const endpoint = origin + '/fixture';
  app = await launchDesktop({ executablePath: await desktopExecutable(), env: {
    ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(directory, 'profile'), PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
  } });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.beings);
  await page.evaluate(async ({ endpoint, base, workspace, config }) => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, connectionLink: endpoint + '/?token=local-budget-fixture', workspace, portalConfigPath: config,
      allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false,
      subagentInherit: false, subagentSetup: { enabled: true, provider: 'portal-custom', api: 'openai-completions',
        model: 'fixture', base_url: base, api_key: 'local-model-fixture', thinking: 'off' } });
  }, { endpoint, base: origin + '/llm/fixture/v1', workspace, config });
  await page.waitForFunction(async () => (await window.beings.snapshot()).portal.phase === 'connected');
  const scene = await page.evaluate(async () => (await window.beings.snapshot()).chatScene?.scene_id);
  assert.ok(scene);
  const request = (resource, input) => page.evaluate(async ({ endpoint, resource, input }) => {
    const method = input ? 'POST' : 'GET';
    const response = await fetch('beings://desktop/api/subagent/' + resource, { method,
      headers: { 'X-Being-Endpoint': endpoint, ...(input && { 'Content-Type': 'application/json' }) }, body: input && JSON.stringify(input) });
    return { method, status: response.status, body: await response.json() };
  }, { endpoint, resource, input });
  const project = await request('projects', { directory: workspace });
  assert.equal(project.status, 201);

  async function run(name, inputs = {}) {
    scenario = name;
    const start = await request('tasks', { brief: 'CASE:' + name, scene_id: scene, workdir: workspace, executor: 'internal', ...inputs });
    assert.ok(start.status >= 200 && start.status < 300, JSON.stringify(start));
    const id = start.body.task_id;
    assert.ok(id);
    workRequests.push({ scenario, resource: '/api/subagent/tasks', method: start.method, status: start.status, taskId: id });
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const result = await request('tasks');
      assert.equal(result.status, 200);
      const task = result.body.tasks.find(task => task.id === id);
      if (task && ['done', 'failed'].includes(task.status)) {
        const ledger = JSON.parse(await readFile(path.join(stateDirectory, 'ledger.json'), 'utf8')).tasks.find(row => row.task_id === id);
        const activity = (await readFile(path.join(stateDirectory, `task-${id}.jsonl`), 'utf8')).trim().split('\n').map(JSON.parse);
        workRequests.push({ scenario, method: 'GET', resource: '/api/subagent/tasks', status: result.status, taskId: id,
          taskStatus: task.status, rawError: ledger.error, result: ledger.result_head,
          budgeting: activity.filter(event => event.kind === 'model-request-budget') });
        return ledger;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error('Subagent did not finish: ' + name);
  }

  const image = pngImage();
  assert.ok(Buffer.byteLength(image.toString('base64')) > limit);
  assert.equal((await run('image', { attachments: [{ name: 'detail.png', mediaType: 'image/png', data: image.toString('base64') }] })).status, 'done');
  const imageCall = modelRequests.find(row => row.scenario === 'image');
  assert.equal(imageCall.status, 200);
  assert.equal(imageCall.imageBytes.length, 1);
  assert.ok(imageCall.imageBytes[0] <= 256 * 1024);
  const textOnly = await run('text-only', { attachments: [{ name: 'detail.png', mediaType: 'image/png', data: image.toString('base64') }] });
  assert.equal(textOnly.status, 'failed');
  assert.match(textOnly.error, /does not support image inputs/);
  const textOnlyTask = (await request('tasks')).body.tasks.find(task => task.id === textOnly.task_id);
  assert.match(textOnlyTask.error, /请切换支持图片的模型/);

  // The fixture exercises binary transfer and file access. The model server receives only the reference.
  const bytes = 16 * 1024 * 1024;
  const videoUpload = `beings://desktop/api/subagent/attachments?${new URLSearchParams({filename: 'review.mp4', scene_id: scene})}`;
  const observedUpload = page.waitForResponse(response => response.url() === videoUpload && response.request().method() === 'POST');
  const uploaded = await page.evaluate(async ({ endpoint, bytes, videoUpload }) => {
    const response = await fetch(videoUpload, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/octet-stream' },
      body: new Blob([new Uint8Array(bytes).fill(0x61)]),
    });
    return { status: response.status, body: await response.json() };
  }, { endpoint, bytes, videoUpload });
  const rawUpload = await observedUpload;
  assert.equal(rawUpload.status(), 200);
  assert.equal(rawUpload.request().headers()['content-type'], 'application/octet-stream');
  assert.equal(uploaded.status, rawUpload.status());
  assert.deepEqual(uploaded.body, await rawUpload.json());
  assert.match(uploaded.body.receipt_id, /^[a-f0-9-]{36}$/);
  assert.equal((await run('video-file', { file_receipts: [uploaded.body.receipt_id] })).status, 'done');
  const storedVideo = await readFile(path.join(workspace, videoPath));
  assert.equal(storedVideo.length, bytes);
  assert.equal(createHash('sha256').update(storedVideo).digest('hex'), createHash('sha256').update(Buffer.alloc(bytes, 0x61)).digest('hex'));
  assert.equal((await run('history')).status, 'done');
  const history = modelRequests.filter(row => row.scenario === 'history');
  assert.ok(history.some(row => row.compacted));
  assert.ok(history.every(row => row.requestBytes <= threshold));
  const largestResult = Math.max(...history.map(row => row.maxToolResultBytes));
  assert.ok(largestResult <= 32768 && largestResult > 32000);
  const local = await run('local-reject');
  assert.equal(local.status, 'failed');
  assert.match(local.error, /Local Pi request exceeds the 2 MiB model limit/);
  assert.equal(modelRequests.filter(row => row.scenario === 'local-reject').length, 1);
  const upstream = await run('upstream-reject');
  assert.equal(upstream.status, 'failed');
  assert.match(upstream.error, /413 请求体超过 2 MiB；fixture 原始错误/);
  assert.equal(modelRequests.filter(row => row.scenario === 'upstream-reject').length, 1);
  assert.deepEqual(fixtureErrors, []);
  console.log(`PASS: packaged client resized ${image.length}-byte image, compacted tool history, and handled local and upstream 413 without resending.`);
} finally {
  await app?.close();
  for (const socket of sockets.clients) socket.terminate();
  await new Promise(resolve => sockets.close(resolve));
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ modelRequests, workRequests, fixtureErrors }, null, 2) + '\n');
}
