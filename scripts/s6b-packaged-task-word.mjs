// S6b: the Portal binary that ships in the client knows the word `task`.
//
// The binary is resources/heart-portal, the one `npm run build:portal` puts into the package, not a build of the
// checkout. It is started the way the desktop starts it (client-managed, supervised, an explicit config) against a local
// Heart that only does the relay handshake. That Heart then sends, over the relay, the tool call a Being makes:
// portal_exec with `@task help`. What answers is the desktop's own code: its command server (the file Portal reads the
// port and the token from) in front of its own task service. So the manual that comes back went Heart → packaged Portal
// → desktop → task service and the same way back, and a Portal that takes `@task` for a shell command cannot produce it.
//
//   node scripts/s6b-packaged-task-word.mjs
//   HEART_PORTAL_BINARY=/path/to/another/heart-portal node scripts/s6b-packaged-task-word.mjs
//
// A binary under ~/.heart-portal is refused. Portal gets an environment written out here, with HOME in the temporary
// directory. Everything is on loopback and in one temporary directory, removed at the end together with the Portal
// process this script started.
//
// Every line under 对照 is read from what came back over the relay or from what the desktop's command server received.
// Exit code 0 when all are ✓, 1 otherwise.
import { build } from 'esbuild';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stringify } from 'smol-toml';
import { WebSocketServer } from 'ws';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = path.join(repo, 'resources', process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal');
const binary = path.resolve(process.env.HEART_PORTAL_BINARY || packaged);
// The installation in use, by the account's own home and not by $HOME.
const installed = path.join(os.userInfo().homedir, '.heart-portal');
const bundle = path.join(repo, 'node_modules', '.cache', `s6b-packaged-task-word-${process.pid}.mjs`);
const sceneId = 'desktop-main';
const being = 'fixture';

const lines = [];
const check = (text, ok) => { lines.push([text, !!ok]); };
const until = async (met, what, ms = 15_000, every = 50) => {
  for (const end = Date.now() + ms; !(await met());) {
    if (Date.now() > end) throw new Error(`still waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, every));
  }
};
const firstLines = (text, count = 3) => text.split('\n').slice(0, count).join(' ⏎ ');

let root, child, heart, relay, commands, network, diagnostics = '';
try {
  if (!existsSync(binary)) throw new Error(`no Portal binary at ${binary}: run npm run build:portal, or set HEART_PORTAL_BINARY`);
  if ((await realpath(binary)).startsWith(installed + path.sep)) throw new Error(`${binary} is the installed Portal; this script only runs the one in the package`);
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's6b-task-word-')));
  const [home, profile, state, workspace] = ['home', 'profile', 'state', 'workspace'].map(name => path.join(root, name));
  for (const directory of [home, profile, workspace]) await mkdir(directory);

  // ── The Heart: the relay handshake, and one tool call at a time the way a Being's arrives. It keeps nothing else. ──
  heart = createServer((request, response) => { request.resume(); response.writeHead(202, { 'Content-Type': 'application/json' }).end('{}'); });
  relay = new WebSocketServer({ server: heart, path: '/_relay' });
  let socket, calls = 0;
  const waiting = new Map();
  relay.on('connection', connected => {
    let greeted = false;
    connected.on('message', data => {
      const message = JSON.parse(data);
      if (!greeted) { greeted = true; socket = connected; connected.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' })); return; }
      if (message.type === 'keepalive') { connected.send(JSON.stringify({ type: 'keepalive_ack' })); return; }
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    });
  });
  await new Promise(resolve => heart.listen(0, '127.0.0.1', resolve));
  const link = `http://127.0.0.1:${heart.address().port}/${being}/?token=s6b-task-word-fixture`;
  /** One JSON-RPC request over the relay, and Portal's answer to it. */
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++calls;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Portal did not answer ${method} within 20 seconds`)); }, 20_000);
    waiting.set(id, message => { clearTimeout(timer); resolve(message); });
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
  /** What a Being gets back for one portal_exec: the text, and whether Portal called it an error. */
  const exec = async command => {
    const answer = await rpc('tools/call', { name: 'portal_exec', arguments: { command }, _meta: { scene_id: sceneId } });
    const text = answer.result?.content?.map(part => part.text ?? '').join('') ?? answer.error?.message ?? JSON.stringify(answer);
    return { text, failed: !!answer.error || answer.result?.isError === true };
  };

  // ── The desktop: its command server and its task service, on a store of their own. ──
  await build({ stdin: { contents: [
    `export { WorkNetwork } from './desktop/main/portal/work-network';`,
    `export { ClientCommandServer } from './desktop/main/chat/client-server';`,
    `export { parseConnection } from './desktop/main/chat/connection';`,
    `export { taskManual, taskManualCap } from './desktop/shared/work-task';`,
  ].join('\n'), resolveDir: repo, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent' });
  const { WorkNetwork, ClientCommandServer, parseConnection, taskManual, taskManualCap } = await import(pathToFileURL(bundle).href);
  const { endpoint } = parseConnection(link);
  network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: profile, pid: child?.pid ?? 0, endpoint }), fetch);
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  network.readDetails = async () => [];
  network.sceneIds = () => [sceneId];
  /** Every command Portal handed to the desktop. */
  const received = [];
  // The same two lines desktop/main/chat/desktop-commands.ts routes `work` and `task` with.
  commands = new ClientCommandServer(path.join(profile, '.portal-client.json'), () => endpoint, (request, signal) => {
    received.push({ verb: request.verb, args: request.args, sceneId: request.sceneId });
    if (request.verb === 'work') return network.context(request.args.trim(), signal, request.sceneId);
    if (request.verb === 'task') return network.task(request.args.trim(), signal, request.sceneId);
    throw new Error(`this script answers @work and @task only, not @${request.verb}`);
  });
  await commands.start();

  // ── 1. The packaged Portal ──
  const configFile = path.join(root, 'portal.toml');
  await writeFile(configFile, stringify({ name: 's6b-task-word', workspace, bind: '127.0.0.1:0', kits_enabled: false,
    // portal_exec is the tool a Being types `@task` into, so it is on. Nothing else is.
    tools: { exec: true, file: false, screenshot: false, web_fetch: false, search: false, custom_tools_enabled: false },
    security: { permission_mode: 'full-access' },
    subagent: { enabled: false, auto_install: false, state_dir: state } }));
  const nonce = randomUUID();
  // Nothing is inherited: a shell a live Portal started carries that Portal's own launch identity.
  child = spawn(binary, ['--config', configFile], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {
    HOME: home, PATH: '/usr/bin:/bin', HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1',
    HEART_PORTAL_CLIENT_FILE: path.join(profile, '.portal-client.json'), HEART_PORTAL_READY_FILE: path.join(profile, '.portal-ready.json'),
    HEART_PORTAL_READY_NONCE: nonce, PORTAL_CONNECT_LINK: link } });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { diagnostics = (diagnostics + text).slice(-8000); });
  const published = name => readFile(path.join(profile, name), 'utf8').then(JSON.parse).catch(() => null);
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`Portal exited with ${child.exitCode}`);
    return (await published('.portal-ready.json'))?.nonce === nonce && !!socket;
  }, 'Portal to be ready');
  const ready = await published('.portal-ready.json');
  const sha256 = createHash('sha256').update(await readFile(binary)).digest('hex');
  console.log('══ 1. 随包的门户 ══');
  console.log(`二进制：${binary}`);
  console.log(`sha256：${sha256}`);
  console.log(`版本 ${ready.version}，进程 ${child.pid}`);
  check(`起的是随包的那个二进制（${path.relative(repo, binary) || binary}），不是 cargo 目录里的`, binary === packaged);
  check(`.portal-ready.json 是这次起的门户进程写的（pid ${ready.pid}），它连上了这里的中继`, ready.pid === child.pid && relay.clients.size === 1);
  const open = spawnSync('/usr/sbin/lsof', ['-p', String(child.pid), '-Fn'], { encoding: 'utf8' }).stdout.split('\n').filter(line => line.startsWith('n')).map(line => line.slice(1));
  check(`门户进程打开着的 ${open.length} 个文件里，在 ${installed} 下的：${open.filter(file => file.startsWith(installed)).length} 个`, open.length > 0 && !open.some(file => file.startsWith(installed)));
  const tools = (await rpc('tools/list', {})).result?.tools?.map(tool => tool.name) ?? [];
  check(`门户报出的工具里有 portal_exec（共 ${tools.length} 个）`, tools.includes('portal_exec'));

  // ── 2. `@task help` ──
  console.log('\n══ 2. Being 发 @task help ══');
  const help = await exec('@task help');
  console.log(`回包（${[...help.text].length} 个字，前三行）：${firstLines(help.text)}`);
  check('2. 回包不是错误', !help.failed);
  check(`2. 回包逐字等于客户端的任务说明书（${[...taskManual].length} 个字，上限 ${taskManualCap}）`, help.text === taskManual);
  check('2. 这一条是门户交给客户端的，不是在 shell 里跑的：客户端的命令入口收到 1 条 {verb:"task", args:"help"}，带着发起的对话',
    received.length === 1 && received[0].verb === 'task' && received[0].args === 'help' && received[0].sceneId === sceneId);
  const bare = await exec('@task');
  check('2. 只发 @task 也回说明书', !bare.failed && bare.text === taskManual && received.length === 2 && received[1].args === '');

  // ── 3. A verb that writes, with its JSON as a Being types it ──
  console.log('\n══ 3. 用说明书里的写法记一件任务，再读回来 ══');
  const title = '门户认得 task 这个词';
  const noted = await exec(`@task note {"title":"${title}","checks":["@task help 回的是说明书"]}`);
  console.log(`@task note 的回包：${firstLines(noted.text, 1).slice(0, 200)}`);
  const made = (() => { try { return JSON.parse(noted.text); } catch { return undefined; } })();
  check('3. @task note 经随包的门户到了任务服务：回包 ok，带任务编号，JSON 里的引号和中文没有走样',
    !noted.failed && made?.ok === true && typeof made.item_id === 'string' && made.title === title && made.checks === 1);
  const board = await exec('@task board {"view":"all"}');
  check('3. @task board 读得到刚记的这一件', !board.failed && board.text.includes(title) && !!made?.item_id && board.text.includes(made.item_id));

  // ── 4. Only the whole word is the command ──
  console.log('\n══ 4. 只有整词才是命令 ══');
  const before = received.length;
  const longer = await exec('@taskx help');
  console.log(`@taskx help 的回包：${JSON.stringify(longer.text.slice(0, 200))}`);
  check('4. @taskx help 没有交给客户端（它不是这个词），回来的也不是说明书', received.length === before && longer.text !== taskManual && !longer.text.includes('只用 @task 加 JSON'));
  check(`客户端一共从门户收到 ${received.length} 条命令：${received.map(row => `@${row.verb} ${row.args.split(' ')[0]}`.trim()).join('、')}`,
    received.length === 4 && received.every(row => row.verb === 'task' && row.sceneId === sceneId));
} catch (error) {
  console.error(error);
  if (diagnostics) console.error(`Portal 的输出（末尾）：\n${diagnostics}`);
  check('脚本跑到了最后', false);
} finally {
  // ── Only what this script started ──
  await commands?.close().catch(() => {});
  network?.bridge?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill();
    const stuck = setTimeout(() => child.kill('SIGKILL'), 15_000);
    await exited;
    clearTimeout(stuck);
  }
  for (const client of relay?.clients || []) client.terminate();
  relay?.close();
  heart?.closeAllConnections();
  heart?.close();
  if (root) await rm(root, { recursive: true, force: true });
  await rm(bundle, { force: true });
}
let alive = false;
if (child) try { process.kill(child.pid, 0); alive = true; } catch {}
check(`自己起的门户进程（${child?.pid}）已经退出，临时目录 ${root} 已经删掉`, !!child && !alive && !!root && !existsSync(root));

console.log('\n══ 对照 ══');
for (const [text, ok] of lines) console.log(`${ok ? '✓' : '✗'} ${text}`);
process.exit(lines.every(([, ok]) => ok) ? 0 : 1);
