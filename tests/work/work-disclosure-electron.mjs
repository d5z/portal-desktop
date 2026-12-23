import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { desktopExecutable, linkTestRuntime } from '../support/desktop.mjs';
import {managedChat} from '../support/managed-chat.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'work-reads-'));
const profile = path.join(directory, 'profile');
const workspace = path.join(directory, 'workspace');
const stateDirectory = path.join(directory, 'state');
const config = path.join(directory, 'portal.toml');
const scene = 'desktop-'+crypto.randomUUID();
const chat=managedChat();
const output = 'test-results/work/work-disclosure-network.json';
const server = createServer((request, response) => {
  if(chat.accepts(request))return chat.receive(request,response);
  if (request.url.includes('/api/stream/active')) { response.writeHead(204).end(); return; }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ being_name: 'Work disclosure fixture', messages: [] }));
});
const sockets = new WebSocketServer({ server, path: '/_relay' });
let relay, app, nextId = 0;
const pending = new Map();
const captures = [];
sockets.on('connection', socket => {
  let ready = false;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (!ready) {
      assert.equal(message.loom_token, 'local-work-reads-fixture');
      relay = socket;
      ready = true;
      socket.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' }));
    } else if (message.type === 'keepalive') socket.send('{"type":"keepalive_ack"}');
    else pending.get(message.id)?.(message);
  });
});

function invoke(name, args, meta) {
  const requestId = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`Portal tool timed out: ${name}`)); }, 12000);
    pending.set(requestId, message => { clearTimeout(timer); pending.delete(requestId); resolve(message); });
    relay.send(JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { name, arguments: args, ...(meta && { _meta:meta }) } }));
  });
}

const now = Date.now();
const itemId = index => `work_${String(index).padStart(8, '0')}-0000-0000-0000-000000000000`;
const successful = 'sub_fixture_good';
const failed = 'sub_fixture_old_failed';
const pendingDelivery = 'sub_fixture_pending';
const title = '重打包客户端';
const secretMarker = '完整备注只由桌面原始任务对象返回';
const longLog = '日志😀，引号 "，反斜杠 \\，换行\n'.repeat(2200);
const oldLog = '历史失败 413，只有读取指定旧运行才出现';
const deliveryText = '交付证据😀，包含中文与 " 引号。\n'.repeat(550);
const requirements = '验收中文😀 "引号"\n'.repeat(550);
const base = index => ({ id: itemId(index), title: `任务 ${index}`, projectId: '', sourceSceneId: scene, description: '', stage: 'todo',
  executor: 'internal', priority: 'normal', labels: [], dueDate: '', parentId: '', artifacts: [], notes: [], runIds: [],
  createdAt: now + index, updatedAt: now + index });
const target = { ...base(0), title, stage: 'review', goal: '验证桌面新包', specification: requirements,
  notes: [{ text: secretMarker, at: now }], runIds: [failed, successful], executions: [
    { resultId: failed, taskId: failed, executor: 'internal', status: 'failed', at: now - 200 },
    { resultId: successful, taskId: successful, executor: 'internal', status: 'done', at: now - 100, deliveryVersion: 1, planVersion: 1 },
  ] };
const items = [target, { ...base(1), stage: 'in_progress', runIds: [pendingDelivery] }, base(2),
  { ...base(3), stage: 'blocked', sourceSceneId: 'other-scene' }, ...Array.from({ length: 34 }, (_, index) => ({
    ...base(index + 4), parentId: target.id, title: '长任务😀'.repeat(40), goal: '仅需一个问题的简短摘要'.repeat(30),
    questions: [{ id: `question-${index}`, prompt: '请确认😀当前验收口径' + '内容说明'.repeat(100), status: 'open' }],
  }))];

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/fixture`;
  const modulePath=path.join(directory,'scope.cjs');
  await build({stdin:{contents:`export {permissionSubject} from './desktop/main/portal/service-record';
    export {parseConnection} from './desktop/main/chat/connection';
    export {workStorageKey} from './desktop/main/work/persist';`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'cjs',outfile:modulePath});
  const {permissionSubject,parseConnection,workStorageKey}=createRequire(import.meta.url)(modulePath);
  const link=endpoint+'/?token=local-work-reads-fixture';
  const subject=permissionSubject(parseConnection(link));
  const workDirectory = path.join(profile, 'work-projects', 'items');
  await Promise.all([mkdir(workspace), mkdir(stateDirectory), mkdir(workDirectory, { recursive: true })]);
  await writeFile(path.join(profile,'chat-scene.json'),JSON.stringify({scene_id:scene}));
  const fixtureFile = path.join(workspace, 'evidence.txt');
  await writeFile(config, `name = "work-reads-fixture"\nworkspace = ${JSON.stringify(workspace)}\nkits_enabled = false\n[subagent]\nstate_dir = ${JSON.stringify(stateDirectory)}\n`);
  await writeFile(fixtureFile, 'proof');
  await writeFile(path.join(workDirectory, workStorageKey(endpoint,subject) + '.json'), JSON.stringify({ items, since: now + 1000, pending: [], results: [
    { id: failed, taskId: failed, workItemId: target.id, sceneId: scene, executor: 'internal', status: 'failed', title, summary: oldLog, at: now - 200 },
    { id: successful, taskId: successful, workItemId: target.id, sceneId: scene, executor: 'internal', status: 'done', title,
      summary: deliveryText, at: now - 100, deliveryVersion: 1, planVersion: 1,
      files: [{ name: 'evidence.txt', path: fixtureFile, source: fixtureFile, bytes: 5, sha256: createHash('sha256').update('proof').digest('hex') }] },
  ] }));
  const task = (id, status) => ({ permission_subject:subject,task_id: id, status, scene_id: null, session: id, brief_head: title, workdir: workspace,
    created_ms: now - 500, ended_ms: now - 100, error: status === 'failed' ? oldLog : undefined });
  await writeFile(path.join(stateDirectory, 'ledger.json'), JSON.stringify({ tasks: [task(failed, 'failed'), task(successful, 'done'), task(pendingDelivery, 'done')] }));
  await writeFile(path.join(stateDirectory, `task-${successful}.jsonl`), JSON.stringify({ kind: 'message', at: now - 110, output: longLog }) + '\n');
  await writeFile(path.join(stateDirectory, `task-${failed}.jsonl`), JSON.stringify({ kind: 'message', at: now - 210, output: oldLog }) + '\n');

  await linkTestRuntime(profile);
  app = await launchDesktop({ executablePath: await desktopExecutable(), env: {
    ...process.env, PORTAL_DESKTOP_USER_DATA: profile, PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
  } });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.beings);
  await page.evaluate(async ({ link, workspace, config }) => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, connectionLink: link, workspace, portalConfigPath: config,
      allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
  }, { link, workspace, config });
  const deadline = Date.now() + 15000;
  while (!relay && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(relay, 'Packaged Portal did not connect');

  const call=(name,args)=>chat.step(page,args.operation||args.command,async meta=>{
    const result=invoke(name,args,meta);
    const approval=page.locator('#tool-approval-dialog[open]');
    const prompt=await Promise.race([approval.waitFor().then(()=>true),result.then(()=>false)]);
    if(prompt){
      await approval.locator('[data-approval-action=allow]').click();
      await approval.waitFor({state:'hidden'});
    }
    return result;
  });
  async function read(resource, query, operation, args, status = 200) {
    const url = `beings://desktop${resource}${query ? '?' + new URLSearchParams(query) : ''}`;
    const responseEvent = page.waitForResponse(response => response.url() === url && response.request().method() === 'GET');
    const body = await page.evaluate(async ({ url, endpoint, scene }) => {
      const response = await fetch(url, { headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': scene } });
      return response.text();
    }, { url, endpoint, scene });
    const response = await responseEvent;
    assert.equal(response.status(), status);
    assert.match(response.headers()['content-type'], /^application\/json\b/);
    assert.equal(response.request().postData(), null);
    const wire = JSON.parse(body);
    const tool = await call('portal_client', { capability: 'work', operation, ...args });
    assert.equal(!!tool.result?.isError, status !== 200, JSON.stringify(tool));
    if (status === 200) assert.deepEqual(JSON.parse(tool.result.content[0].text), wire, operation);
    else assert.match(tool.result.content[0].text, new RegExp(wire.error));
    const bytes = Buffer.byteLength(body);
    assert.ok(bytes <= 8192, `${operation} emitted ${bytes} bytes`);
    captures.push({ operation, method: 'GET', url, status, contentType: response.headers()['content-type'], bytes, body,
      toolText: tool.result.content[0].text });
    return wire;
  }

  async function readPages(resource, query, operation, input) {
    const entries = [];
    let cursor = null;
    do {
      const page = await read(resource, { ...query, ...(cursor && { cursor }) }, operation, { input: { ...input, ...(cursor && { cursor }) } });
      assert.ok(page.entries.length || page.next_cursor === null);
      assert.ok(page.next_cursor === null || page.next_cursor !== cursor);
      entries.push(...page.entries);
      cursor = page.next_cursor;
    } while (cursor !== null);
    assert.equal(entries.length, new Set(entries.map(entry => entry.id)).size, 'Rows must not be lost or repeated between pages');
    return entries;
  }

  const targetURL = `/api/work/items/${target.id}`;
  const brief = await read(targetURL, { view: 'summary' }, 'task.get', { id: target.id });
  assert.deepEqual(brief.latest_run, { id: successful, status: 'done', result_id: successful, executor: 'internal' });
  assert.deepEqual(brief.delivery, { status: 'available', id: successful, run_id: successful, version: 1, plan_version: 1 });
  assert.equal(brief.attention.kind, 'review_delivery');
  const children = await readPages(targetURL, { view: 'summary', section: 'children' }, 'task.get', { item_id: target.id, section: 'children' });
  assert.equal(brief.child_count, 34);
  assert.deepEqual(children.map(row => row.id), items.filter(row => row.parentId === target.id).map(row => row.id));
  assert.doesNotMatch(JSON.stringify(brief), /完整备注|历史失败|验收中文|交付证据/);
  const alias = await call('portal_exec', { command: '@work ' + target.id });
  assert.deepEqual(JSON.parse(alias.result.content[0].text), brief);

  const current = await readPages('/api/work/attention', { view: 'summary' }, 'task.attention', {});
  assert.equal(current.length, 36);
  assert.ok(current.slice(0, 34).every(row => row.attention.kind === 'answer_question'));
  assert.equal(current.at(-2).attention.kind, 'check_delivery');
  assert.equal(current.at(-2).delivery.status, 'pending');
  assert.equal(current.at(-1).id, target.id);
  assert.deepEqual((await readPages('/api/work/items', { view: 'summary' }, 'task.list', {})).map(row => row.id), current.map(row => row.id));
  const all = await readPages('/api/work/items', { view: 'summary', scope: 'all' }, 'task.list', { scope: 'all' });
  assert.equal(all.length, items.length);
  assert.equal(all.find(row => row.id === itemId(2)).latest_run.status, 'not_started');
  assert.ok(all.some(row => row.id === itemId(3)));

  const runs = await readPages(targetURL + '/runs', { view: 'summary' }, 'run.list', { item_id: target.id });
  assert.deepEqual(runs.map(row => [row.run_id, row.status]), [[successful, 'done'], [failed, 'failed']]);
  assert.ok(runs[1].reason.endsWith(oldLog));
  const runsWithoutDelivery = await readPages(`/api/work/items/${itemId(1)}/runs`, { view: 'summary' }, 'run.list', { item_id: itemId(1) });
  assert.equal(runsWithoutDelivery[0].status, 'done');
  const deliveries = await readPages(targetURL + '/results', { view: 'summary' }, 'delivery.for-task', { item_id: target.id });
  assert.deepEqual(deliveries.map(row => row.id), [successful]);
  const delivery = await readPages(`/api/work/results/${successful}`, { view: 'detail' }, 'delivery.get', { result_id: successful });
  assert.equal(delivery.filter(row => row.field === 'summary').map(row => row.text).join(''), deliveryText);
  assert.equal(delivery.find(row => row.field === 'file').name, 'evidence.txt');

  const logs = await readPages(`/api/subagent/tasks/${successful}`, { view: 'log' }, 'run.history', { task_id: successful });
  assert.equal(logs.map(row => row.text).join(''), longLog);
  const old = await read(`/api/subagent/tasks/${failed}`, { view: 'log' }, 'run.history', { id: failed });
  assert.equal(old.entries[0].text, oldLog);
  const requirementsPage = await readPages(targetURL, { view: 'summary', section: 'requirements' }, 'task.get', { item_id: target.id, section: 'requirements' });
  assert.equal(requirementsPage.map(row => row.text).join(''), '任务目标：验证桌面新包\n\n规格：' + requirements);
  await read(`/api/work/items/${itemId(999)}`, { view: 'summary' }, 'task.get', { id: itemId(999) }, 404);
  await read('/api/work/attention', { view: 'summary', cursor: 'obsolete' }, 'task.attention', { input: { cursor: 'obsolete' } }, 400);
  const invalidBody = { title: 'Invalid criterion shape', acceptanceCriteria: 'must be an array' };
  const createURL = 'beings://desktop/api/work/items';
  const invalidResponse = page.waitForResponse(response => response.url() === createURL && response.request().method() === 'POST');
  const invalidText = await page.evaluate(async ({ url, body, endpoint }) => {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint }, body: JSON.stringify(body) });
    return response.text();
  }, { url: createURL, body: invalidBody, endpoint });
  const rejected = await invalidResponse;
  assert.equal(rejected.status(), 400);
  assert.deepEqual(JSON.parse(rejected.request().postData()), invalidBody);
  assert.match(invalidText, /acceptanceCriteria 必须是字符串数组/);
  captures.push({ operation: 'task.create', method: 'POST', url: createURL, status: rejected.status(),
    contentType: rejected.headers()['content-type'], body: invalidText });
  const help = await call('portal_work', { operation: 'task.create.help' });
  const example = JSON.parse(help.result.content[0].text).actions[0].toolExample.input;
  delete example.projectId;
  const input={ operation: 'task.create', input: example };
  const unscoped=await invoke('portal_work',input);
  assert.equal(unscoped.result?.isError,true);
  const created = await call('portal_work',input);
  assert.equal(!!created.result?.isError, false, JSON.stringify(created));
  const createdItem = JSON.parse(created.result.content[0].text);
  assert.deepEqual(createdItem.acceptanceCriteria, example.acceptanceCriteria);
  assert.equal(createdItem.planHistory[0].source, 'being');
  assert.equal(createdItem.sourceSceneId, scene);
  console.log(`PASS: packaged Portal tool and renderer Network agree on ${captures.length} responses, including scoped task summaries, UTF-8 pages, delivery and logs.`);
} finally {
  await app?.close();
  for (const socket of sockets.clients) socket.terminate();
  await new Promise(resolve => sockets.close(resolve));
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(captures, null, 2) + '\n');
}
