// S3b: the pairing as it runs. A Portal binary built from the heart-portal checkout, the desktop's own WorkNetwork in
// front of it, and a local Heart behind it that only keeps what it is sent. A person's decision and a check a person
// returns each reach that Heart once, a repeat of one does not reach it again, and an executor's result carries its event.
//
//   node scripts/s3b-pairing-e2e.mjs
//   HEART_PORTAL_BINARY=/path/to/heart-portal node scripts/s3b-pairing-e2e.mjs
//
// The binary is ../heart-portal/target/release/heart-portal unless HEART_PORTAL_BINARY names another. One under
// ~/.heart-portal is refused. Portal gets an environment written out here, with HOME in the temporary directory, so
// what it keeps under its home (the instance lock) is kept there; it is started the way the desktop starts it
// (client-managed, supervised, an explicit config), which is the launch that installs nothing. Everything is on
// loopback and in one temporary directory, removed at the end together with the Portal process this script started.
//
// Every line under 对照 is read from what the Heart received, from the files Portal and the desktop wrote, or from the
// wire between them; none from a return value of the desktop's code. Exit code 0 when all are ✓, 1 otherwise.
// Step 5 waits for the desktop's own 30-second retry, so a run takes about 40 seconds.
import { build } from 'esbuild';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stringify } from 'smol-toml';
import { WebSocketServer } from 'ws';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binary = path.resolve(process.env.HEART_PORTAL_BINARY || path.join(repo, '..', 'heart-portal', 'target', 'release', 'heart-portal'));
// The installation in use, by the account's own home and not by $HOME.
const installed = path.join(os.userInfo().homedir, '.heart-portal');
const bundle = path.join(repo, 'node_modules', '.cache', `s3b-pairing-e2e-${process.pid}.mjs`);
const sceneId = 'desktop-main';
const being = 'fixture';
const loomToken = 's3b-pairing-fixture';

const lines = [];
const check = (text, ok) => { lines.push([text, !!ok]); };
const until = async (met, what, ms = 15_000, every = 50) => {
  for (const end = Date.now() + ms; !(await met());) {
    if (Date.now() > end) throw new Error(`still waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, every));
  }
};
const filesUnder = async directory => (await readdir(directory, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => path.relative(directory, path.join(entry.parentPath, entry.name)));

let root, child, heart, relay, network, diagnostics = '';
try {
  if (!existsSync(binary)) throw new Error(`no Portal binary at ${binary}: run cargo build --release in heart-portal, or set HEART_PORTAL_BINARY`);
  if ((await realpath(binary)).startsWith(installed + path.sep)) throw new Error(`${binary} is the installed Portal; this script only runs a build of the checkout`);
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's3b-pairing-')));
  const [home, profile, state, workspace, project] = ['home', 'profile', 'state', 'workspace', 'site'].map(name => path.join(root, name));
  for (const directory of [home, profile, workspace, project]) await mkdir(directory);
  const marker = path.join(root, 'started');
  await writeFile(marker, '');

  // ── The Heart: it takes callbacks and the relay handshake, and never calls a tool. ──
  /** Every callback, as the bytes that arrived. */
  const callbacks = [];
  heart = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const url = new URL(request.url, 'http://heart');
    if (request.method !== 'POST' || url.pathname !== `/${being}/api/callback`) { response.writeHead(404).end(); return; }
    callbacks.push({ token: url.searchParams.get('token'), raw, body: JSON.parse(raw) });
    response.writeHead(202, { 'Content-Type': 'application/json' }).end('{}');
  });
  relay = new WebSocketServer({ server: heart, path: '/_relay' });
  relay.on('connection', socket => {
    let greeted = false;
    socket.on('message', data => {
      if (!greeted) { greeted = true; socket.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' })); }
      else if (JSON.parse(data).type === 'keepalive') socket.send(JSON.stringify({ type: 'keepalive_ack' }));
    });
  });
  await new Promise(resolve => heart.listen(0, '127.0.0.1', resolve));
  const link = `http://127.0.0.1:${heart.address().port}/${being}/?token=${loomToken}`;
  /** The callbacks about one event, whichever way it travelled. */
  const received = id => callbacks.filter(({ body }) => body.result.event?.id === id);

  // ── 1. Portal ──
  const configFile = path.join(root, 'portal.toml');
  await writeFile(configFile, stringify({ name: 's3b-pairing', workspace, bind: '127.0.0.1:0', kits_enabled: false,
    tools: { exec: false, file: false, screenshot: false, web_fetch: false, search: false, custom_tools_enabled: false },
    subagent: { enabled: false, auto_install: false, state_dir: state } }));
  const nonce = randomUUID();
  // Nothing is inherited: a shell a live Portal started carries that Portal's own launch identity.
  child = spawn(binary, ['--config', configFile], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {
    HOME: home, PATH: '/usr/bin:/bin', HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1',
    HEART_PORTAL_CLIENT_FILE: path.join(profile, '.portal-client.json'), HEART_PORTAL_READY_FILE: path.join(profile, '.portal-ready.json'),
    HEART_PORTAL_READY_NONCE: nonce, PORTAL_CONNECT_LINK: link } });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { diagnostics = (diagnostics + text).slice(-8000); });
  // Portal writes these in place, so a read can catch one half written.
  const published = name => readFile(path.join(profile, name), 'utf8').then(JSON.parse).catch(() => null);
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`Portal exited with ${child.exitCode}`);
    return (await published('.portal-ready.json'))?.nonce === nonce && (await published('.portal-work.json'))?.nonce === nonce && relay.clients.size === 1;
  }, 'Portal to be ready');
  const [ready, capability] = [await published('.portal-ready.json'), await published('.portal-work.json')];
  console.log('══ 1. 门户 ══');
  console.log(`二进制：${binary}`);
  console.log(`版本 ${ready.version}，进程 ${child.pid}，状态目录 ${state}`);
  console.log(`.portal-work.json：${JSON.stringify({ ...capability, token: '（略）' })}`);
  check(`.portal-work.json 是这次起的门户进程写的（pid ${capability.pid}），里面有 events:true`, capability.pid === child.pid && ready.pid === child.pid && capability.events === true);
  const open = spawnSync('/usr/sbin/lsof', ['-p', String(child.pid), '-Fn'], { encoding: 'utf8' }).stdout.split('\n').filter(line => line.startsWith('n')).map(line => line.slice(1));
  check(`门户进程打开着的 ${open.length} 个文件里，在 ${installed} 下的：${open.filter(file => file.startsWith(installed)).length} 个`, open.length > 0 && !open.some(file => file.startsWith(installed)));

  // ── The desktop: the task service on its own store, reaching Portal the way it does in the app. ──
  await build({ stdin: { contents: [
    `export { WorkNetwork } from './desktop/main/portal/work-network';`,
    `export { AgentBridge } from './desktop/main/agent-bridge/registry';`,
    `export { parseConnection } from './desktop/main/chat/connection';`,
  ].join('\n'), resolveDir: repo, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent' });
  const { WorkNetwork, AgentBridge, parseConnection } = await import(pathToFileURL(bundle).href);
  const { endpoint } = parseConnection(link);
  /** Every request the desktop made to Portal and what Portal answered. */
  const wire = [];
  /** Says which report loses Portal's answer on its way back. It happens once. */
  let lose;
  network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: profile, pid: child.pid, endpoint }), async (url, init) => {
    const body = JSON.parse(String(init.body));
    const response = await fetch(url, init);
    const sent = { path: new URL(url).pathname, raw: String(init.body), body, status: response.status, answer: await response.clone().text() };
    wire.push(sent);
    if (lose?.(body)) { lose = undefined; sent.lost = true; throw new TypeError('fetch failed'); }
    return response;
  });
  // The executor is the one thing made up on this side: a Codex that answers at once. What collects, records and reports its run is the desktop's own code.
  const native = [], details = new Map();
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true, canExecute: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const nativeId = `session${native.length + 1}`;
      const task = { id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message };
      native.push(task);
      details.set(task.id, { taskId: task.id, steps: [], turns: [{ task: { ...task, id: task.id + ':turn' },
        steps: [{ at: task.createdAt, kind: 'started', input: message }, { at: task.createdAt, kind: 'message', output: '报名页做好了' }] }] });
      return nativeId;
    },
    read: async id => details.get(`agent_codex_${id}`),
    send: async () => {}, cancel: async () => {}, close: () => {},
  }]);
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  network.readDetails = async () => [];
  network.sceneIds = () => [sceneId];
  /** The person at the desktop, on the task routes. */
  const person = async (route, body) => {
    const response = await network.handle(new Request(`beings://desktop/api/${route}`, { method: 'POST',
      headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    const answer = await response.json();
    if (!response.ok) throw new Error(`POST ${route}: HTTP ${response.status} ${JSON.stringify(answer)}`);
    return answer;
  };
  /** The Being's command channel, from the chat it is in. A refused command throws what the Being would read. */
  const command = async (verb, input) => JSON.parse(await network.context(`${verb} ${JSON.stringify(input)}`, undefined, sceneId));
  /** The desktop's store, read from the file it wrote. */
  const store = async () => {
    const directory = path.join(profile, 'work-projects', 'items');
    const [file] = (await readdir(directory)).filter(name => name.endsWith('.json'));
    return JSON.parse(await readFile(path.join(directory, file), 'utf8'));
  };
  const eventOf = async (type, nth = 0) => (await store()).events.filter(event => event.type === type)[nth];
  const show = ({ raw }) => console.log(`   假 Heart 收到的原文：${raw}`);

  // ── 2. A task, a decision card, and the person's answer ──
  console.log('\n══ 2. 一件任务，一张决定卡，人选了一个选项 ══');
  const projectId = (await person('subagent/projects', { directory: project })).id;
  const id = (await person('work/items', { title: '做活动报名页', description: '', projectId, executor: 'codex', priority: 'none', labels: [], dueDate: '', parentId: '',
    goal: '周五前让人能报名', acceptanceCriteria: '手机上能填完表单' })).id;
  await command('claim', { item_id: id, reason: '报名页归我跟' });
  const options = [{ id: 'resend', label: '换一家发信服务', consequence: '今天能发，要多付一份月费' }, { id: 'wait', label: '等现在这家修好', consequence: '不用多付钱，可能拖到下周' }];
  const card = await command('decide-open', { item_id: id, question: '确认邮件怎么发', options, recommendation: '换一家，周五前要上线' });
  console.log(`任务「做活动报名页」（${id}），being 在对话 ${sceneId} 里认领并开卡「${card.question}」`);
  await person(`work/decisions/${card.id}/decide`, { choice: 'resend', decidedBy: '景明', note: '月费我批了' });
  console.log('人选了「换一家发信服务」');
  await until(() => callbacks.length === 1, 'the decision to reach Heart');

  // ── 3. What Heart received ──
  const made = await eventOf('decision_made');
  const [first] = callbacks;
  show(first);
  check('3. 人答了决定卡：假 Heart 收到 1 条回调，kind=work_event，event.type=decision_made', callbacks.length === 1 && first.body.result.kind === 'work_event' && first.body.result.event.type === 'decision_made');
  check(`3. event.here 指向这件任务（第一行「${first.body.result.event.here.split('\n')[0]}」）`, first.body.result.event.workId === id && first.body.result.event.here.startsWith(`目标：「做活动报名页」（${id}）`));
  check(`3. 回调带的是客户端存的那条事件（${made.id}）、开卡的对话、给人看的一句「${first.body.summary}」`,
    first.body.task_id === made.id && first.body.result.event_id === made.id && first.body.result.event.id === made.id && first.body.result.scene_id === sceneId
    && first.body.summary === `Work 动态：${made.title}` && first.body.result.summary.includes('月费我批了') && first.body.result.portal_name === 's3b-pairing' && first.body.source === 'portal');
  await until(async () => (await eventOf('decision_made')).wake.at, 'the desktop to record the report');

  // ── 4. A check the person returns ──
  console.log('\n══ 4. 人退回一条检查 ══');
  await command('deliver', { item_id: id, summary: '报名页第一版，表单四个字段' });
  const { held } = await command('here', {});
  await person(`work/items/${id}/verdicts`, { criterionId: held.checks[0].criterionId, result: 'return', evidence: '安卓上日期选择器点不开', source: 'human_confirmed' });
  console.log('being 交了第 1 版成果，人把第 1 条检查退回：安卓上日期选择器点不开');
  await until(() => callbacks.length === 2, 'the returned check to reach Heart');
  const returned = await eventOf('verdict_recorded');
  const second = callbacks[1];
  show(second);
  check('4. 人退回检查：假 Heart 又收到 1 条，kind=work_event，event.type=verdict_recorded，here 指向这件任务',
    callbacks.length === 2 && second.body.result.kind === 'work_event' && second.body.result.event.type === 'verdict_recorded' && second.body.task_id === returned.id
    && second.body.result.event.workId === id && second.body.result.event.here.startsWith(`目标：「做活动报名页」（${id}）`) && second.body.result.event.here.includes('被退回'));
  await until(async () => (await eventOf('verdict_recorded')).wake.at, 'the desktop to record the report');

  // ── 5. Portal's answer is lost, and the desktop sends the event again ──
  console.log('\n══ 5. 门户的回包丢了，客户端重试 ══');
  const again = await command('decide-open', { item_id: id, question: '日期选择器怎么修', options: [{ id: 'native', label: '换成系统自带的', consequence: '半天，样式不统一' },
    { id: 'fix', label: '修现在这个', consequence: '两天，样式不变' }] });
  lose = body => !body.task_id && body.title.startsWith('决定已下：日期选择器怎么修');
  await person(`work/decisions/${again.id}/decide`, { choice: 'native', decidedBy: '景明' });
  await until(async () => (await eventOf('decision_made', 1))?.wake.error, 'the desktop to record the lost answer');
  const lost = await eventOf('decision_made', 1);
  const sends = () => wire.filter(sent => sent.body.event_id === lost.id);
  const afterLoss = (await eventOf('decision_made', 1)).wake;
  show(received(lost.id)[0]);
  console.log(`   门户答了 HTTP ${sends()[0].status} ${sends()[0].answer}，这个回包在路上丢掉。客户端在事件上记下：${JSON.stringify({ error: afterLoss.error, retryAt: afterLoss.retryAt && new Date(afterLoss.retryAt).toISOString() })}`);
  check('5. 第一次：门户已经转给假 Heart（1 条），客户端没收到回包，把这条事件记成没送到、30 秒后重试',
    received(lost.id).length === 1 && sends().length === 1 && sends()[0].lost && sends()[0].status === 200 && !afterLoss.at && !!afterLoss.error && afterLoss.retryAt > Date.now());
  // The same bytes again, by hand, without waiting for the desktop.
  const resent = await fetch(`http://127.0.0.1:${capability.port}/api/subagent/results`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capability.token}` }, body: sends()[0].raw });
  const resentAnswer = await resent.text();
  check(`5. 手动把同一个 body 再送一次：门户答 HTTP ${resent.status} ${resentAnswer}，假 Heart 仍只有 1 条`, resent.status === 200 && resentAnswer === '{"delivered":true}' && received(lost.id).length === 1);
  console.log('   等客户端自己重试（重试时间是它记在事件上的，约 30 秒；桌面端每 4 秒收一次结果，这里也是）…');
  const waitingSince = Date.now();
  await until(async () => { await network.collectResults(); return (await eventOf('decision_made', 1)).wake.at; }, "the desktop's own retry", 60_000, 4000);
  const afterRetry = (await eventOf('decision_made', 1)).wake;
  check(`5. 客户端自己的重试（等了 ${Math.round((Date.now() - waitingSince) / 1000)} 秒）：门户答 HTTP ${sends().at(-1).status} ${sends().at(-1).answer}，客户端记成已送到，假 Heart 仍只有 1 条`,
    sends().length === 2 && !sends()[1].lost && sends()[1].status === 200 && sends()[1].raw === sends()[0].raw && !!afterRetry.at && !afterRetry.error && received(lost.id).length === 1 && callbacks.length === 3);
  const remembered = (await readFile(path.join(state, 'work-events-delivered'), 'utf8')).split('\n');
  check(`5. 门户状态目录里的 work-events-delivered 记着这 3 条事件，各 1 次`, JSON.stringify(remembered) === JSON.stringify([made.id, returned.id, lost.id]));

  // ── 6. An executor's result ──
  console.log('\n══ 6. 执行器回报 ══');
  const receipt = await command('run', { item_id: id, executor: 'codex' });
  Object.assign(native[0], { status: 'done' });
  Object.assign(details.get(native[0].id).turns[0].task, { status: 'done', endedAt: Date.now() });
  network.bridge.invalidate();
  await network.collectResults();
  await until(() => callbacks.length === 4, "the executor's result to reach Heart");
  const fourth = callbacks[3];
  const delivered = (await store()).events.filter(event => event.type === 'delivery_ready').at(-1);
  console.log(`being 让 Codex 重做（${receipt.task_id}），Codex 交回成果`);
  show(fourth);
  check('6. 执行器回报：假 Heart 收到 kind=subagent 的结果，result 里带 event（delivery_ready，指向这件任务）',
    fourth.body.result.kind === 'subagent' && fourth.body.result.executor === 'codex' && fourth.body.result.task_id === native[0].id && fourth.body.summary === 'Work codex: done'
    && fourth.body.result.event?.id === delivered.id && fourth.body.result.event.type === 'delivery_ready' && fourth.body.result.event.workId === id && fourth.body.result.event.runId === native[0].id
    && fourth.body.result.event.here.startsWith(`目标：「做活动报名页」（${id}）`));
  await until(async () => (await store()).events.find(event => event.id === delivered.id).wake.at, 'the desktop to record the report');

  const kinds = callbacks.map(({ body }) => body.result.kind);
  check(`假 Heart 一共收到 ${callbacks.length} 条回调（${kinds.join('、')}），每条都带对的 token`, kinds.join() === 'work_event,work_event,work_event,subagent' && callbacks.every(({ token }) => token === loomToken));
  check(`客户端发给门户的 ${wire.length} 个请求都打在 /api/subagent/results`, wire.every(sent => sent.path === '/api/subagent/results'));
  console.log(`\n门户的 HOME 是 ${home}，它在里面留下的文件：${(await filesUnder(home)).join('、')}`);
  const touched = spawnSync('/usr/bin/find', [installed, '-newer', marker], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  console.log(`${installed} 里在这次运行期间被改过的文件：${touched.length} 个${touched.length ? '——' + touched.join('、') + '（正在用的门户自己也会写；这个脚本起的进程没有打开过那里的文件，见 lsof 那一条）' : ''}`);
} catch (error) {
  console.error(error);
  if (diagnostics) console.error(`Portal 的输出（末尾）：\n${diagnostics}`);
  check('脚本跑到了最后', false);
} finally {
  // ── 7. Only what this script started ──
  network?.bridge?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    const stuck = setTimeout(() => child.kill('SIGKILL'), 15_000);
    await exited;
    clearTimeout(stuck);
  }
  for (const socket of relay?.clients || []) socket.terminate();
  relay?.close();
  heart?.closeAllConnections();
  heart?.close();
  if (root) await rm(root, { recursive: true, force: true });
  await rm(bundle, { force: true });
}
let alive = false;
if (child) try { process.kill(child.pid, 0); alive = true; } catch {}
check(`7. 自己起的门户进程（${child?.pid}）已经退出，临时目录 ${root} 已经删掉`, !!child && !alive && !!root && !existsSync(root));

console.log('\n══ 对照 ══');
for (const [text, ok] of lines) console.log(`${ok ? '✓' : '✗'} ${text}`);
process.exit(lines.every(([, ok]) => ok) ? 0 : 1);
