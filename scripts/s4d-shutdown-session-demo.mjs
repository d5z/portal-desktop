// S4d: a background session that a Portal shutdown stops is told to the Being by the next Portal to start, once.
//
// The binary is resources/heart-portal, the one `npm run build:portal` puts into the package. It is started the way
// the desktop starts it (client-managed, supervised, an explicit config) against a local Heart that does the relay
// handshake and keeps every callback it is sent. That Heart makes the tool calls a Being makes: portal_exec with
// background=true for `sleep 600`, and a second one that it then kills itself with portal_process. Portal is ended
// with SIGTERM, which is how the desktop ends it, and started again over the same state directory; then ended and
// started once more.
//
//   node scripts/s4d-shutdown-session-demo.mjs
//   HEART_PORTAL_BINARY=/path/to/another/heart-portal node scripts/s4d-shutdown-session-demo.mjs
//
// A binary under ~/.heart-portal is refused. Portal gets an environment written out here, with HOME in the temporary
// directory. A client-managed Portal refuses to run a command without the interpreters its package ships, so it is
// pointed at a stand-in for them in the temporary directory: two empty files and their manifest. Nothing runs them.
// Everything is on loopback and in one temporary directory. The only processes signalled are the Portal
// processes this script started, each after its PID and command line are read back from the process table, and at
// the end the two sessions if they are still the processes Portal reported (same PID, same start time).
//
// Every line under 对照 is read from the process table, from the file Portal keeps, or from what the Heart received.
// Exit code 0 when all are ✓, 1 otherwise. About 15 seconds.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'smol-toml';
import { WebSocketServer } from 'ws';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packaged = path.join(repo, 'resources', 'heart-portal');
const binary = path.resolve(process.env.HEART_PORTAL_BINARY || packaged);
// The installation in use, by the account's own home and not by $HOME.
const installed = path.join(os.userInfo().homedir, '.heart-portal');
const sceneId = 'desktop-main';
const being = 'fixture';
const loomToken = 's4d-shutdown-session-demo';

const lines = [];
const check = (text, ok) => { lines.push([text, !!ok]); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (met, what, ms = 20_000, every = 50) => {
  for (const end = Date.now() + ms; !(await met());) {
    if (Date.now() > end) throw new Error(`still waiting for ${what}`);
    await sleep(every);
  }
};
/** The process table: every process that has not exited, with when it started. */
const processes = () => spawnSync('/bin/ps', ['-axo', 'pid=,pgid=,stat=,lstart=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 }).stdout.split('\n')
  .map(row => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(row)).filter(row => row && !row[3].startsWith('Z'))
  .map(([, pid, pgid, , lstart, command]) => ({ pid: Number(pid), pgid: Number(pgid), lstart: lstart.replace(/\s+/g, ' '), command }));

let root, portal, heart, relay, diagnostics = '';
/** The sessions Portal started for this script, as the process table had them then. */
const sessions = [];
const portals = [];
try {
  if (!existsSync(binary)) throw new Error(`no Portal binary at ${binary}: run npm run build:portal, or set HEART_PORTAL_BINARY`);
  if ((await realpath(binary)).startsWith(installed + path.sep)) throw new Error(`${binary} is the installed Portal; this script only runs the one in the package`);
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's4d-shutdown-')));
  const [home, profile, state, workspace, runtime] = ['home', 'profile', 'state', 'workspace', 'runtime'].map(name => path.join(root, name));
  for (const directory of [home, profile, workspace, path.join(runtime, 'bin')]) await mkdir(directory, { recursive: true });
  for (const name of ['python3', 'node']) await writeFile(path.join(runtime, 'bin', name), '');
  await writeFile(path.join(runtime, 'runtime.json'), JSON.stringify({ schema: 1, platform: process.platform, arch: process.arch,
    python: { version: '0', path: 'bin/python3' }, node: { version: '0', path: 'bin/node' } }));
  const record = path.join(state, 'shutdown-sessions.json');
  const onFile = async () => JSON.parse(await readFile(record, 'utf8').catch(() => '{"sessions":[]}')).sessions;

  // ── The Heart: it keeps the callbacks, does the relay handshake, and makes the tool calls a Being makes. ──
  const callbacks = [];
  heart = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const url = new URL(request.url, 'http://heart');
    if (request.method !== 'POST' || url.pathname !== `/${being}/api/callback`) { response.writeHead(404).end(); return; }
    callbacks.push({ at: Date.now(), token: url.searchParams.get('token'), body: JSON.parse(raw) });
    response.writeHead(202, { 'Content-Type': 'application/json' }).end('{}');
  });
  relay = new WebSocketServer({ server: heart, path: '/_relay' });
  let socket, calls = 0;
  const waiting = new Map();
  relay.on('connection', connected => {
    let greeted = false;
    connected.on('close', () => { if (socket === connected) socket = undefined; });
    connected.on('message', data => {
      const message = JSON.parse(data);
      if (!greeted) { greeted = true; socket = connected; connected.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' })); return; }
      if (message.type === 'keepalive') { connected.send(JSON.stringify({ type: 'keepalive_ack' })); return; }
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    });
  });
  await new Promise(resolve => heart.listen(0, '127.0.0.1', resolve));
  const link = `http://127.0.0.1:${heart.address().port}/${being}/?token=${loomToken}`;
  /** One tool call over the relay, the way a Being's arrives, and the text Portal answered with. */
  const call = (name, args) => new Promise((resolve, reject) => {
    const id = ++calls;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Portal did not answer ${name} within 20 seconds`)); }, 20_000);
    waiting.set(id, message => {
      clearTimeout(timer);
      if (message.error || message.result?.isError) reject(new Error(`${name} failed: ${JSON.stringify(message.error ?? message.result)}`));
      else resolve(message.result.content[0].text);
    });
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, _meta: { scene_id: sceneId } } }));
  });

  // ── Portal, started the same way every time. ──
  const configFile = path.join(root, 'portal.toml');
  await writeFile(configFile, stringify({ name: 's4d-shutdown-session', workspace, bind: '127.0.0.1:0', kits_enabled: false,
    tools: { exec: true, file: false, screenshot: false, web_fetch: false, search: false, custom_tools_enabled: false },
    security: { permission_mode: 'full-access' },
    subagent: { enabled: false, auto_install: false, state_dir: state } }));
  const published = name => readFile(path.join(profile, name), 'utf8').then(JSON.parse).catch(() => null);
  const startPortal = async () => {
    const nonce = randomUUID();
    // Nothing is inherited: a shell a live Portal started carries that Portal's own launch identity.
    const child = spawn(binary, ['--config', configFile], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {
      HOME: home, PATH: '/usr/bin:/bin', HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1',
      HEART_PORTAL_CLIENT_FILE: path.join(profile, '.portal-client.json'), HEART_PORTAL_READY_FILE: path.join(profile, '.portal-ready.json'),
      HEART_PORTAL_READY_NONCE: nonce, HEART_PORTAL_RUNTIME_DIR: runtime, PORTAL_CONNECT_LINK: link } });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { diagnostics = (diagnostics + text).slice(-8000); });
    portal = child;
    portals.push(child);
    await until(async () => {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Portal exited with ${child.exitCode ?? child.signalCode}`);
      return (await published('.portal-ready.json'))?.nonce === nonce && !!socket;
    }, 'Portal to be ready');
    return child;
  };
  /** SIGTERM to a Portal this script started, after its PID and command line are read back. Answers how long it took to go. */
  const stopPortal = async child => {
    const self = processes().find(entry => entry.pid === child.pid);
    if (!self || !self.command.includes(binary) || !self.command.includes(configFile)) throw new Error(`pid ${child.pid} is not this script's Portal: ${self?.command}`);
    const began = Date.now(), exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
    await until(() => !socket, 'the relay connection to close');
    return (Date.now() - began) / 1000;
  };
  const openInInstalled = pid => spawnSync('/usr/sbin/lsof', ['-p', String(pid), '-Fn'], { encoding: 'utf8' }).stdout.split('\n')
    .filter(line => line.startsWith('n' + installed)).length;
  const inGroup = pgid => processes().filter(entry => entry.pgid === pgid);

  console.log('══ 1. 随包的门户，临时配置 ══');
  const first = await startPortal();
  const opened = [openInInstalled(first.pid)];
  console.log(`二进制：${binary}`);
  console.log(`sha256：${createHash('sha256').update(await readFile(binary)).digest('hex')}`);
  console.log(`门户进程 ${first.pid}，HOME ${home}，状态目录 ${state}`);
  check(`起的是随包的那个二进制（${path.relative(repo, binary) || binary}）`, binary === packaged);

  // ── 2. Two background sessions. The Being kills the second one itself. ──
  console.log('\n══ 2. Being 起两个后台会话，自己杀掉第二个 ══');
  const kept = JSON.parse(await call('portal_exec', { command: 'sleep 600', background: true }));
  const dropped = JSON.parse(await call('portal_exec', { command: 'sleep 601', background: true }));
  await until(() => inGroup(kept.pid).length > 0 && inGroup(dropped.pid).length > 0, 'the two sessions to be running');
  for (const session of [kept, dropped]) sessions.push(processes().find(entry => entry.pid === session.pid));
  console.log(`会话 ${kept.session_id}：sleep 600，进程组 ${kept.pid}，组里 ${inGroup(kept.pid).length} 个进程`);
  console.log(`会话 ${dropped.session_id}：sleep 601，进程组 ${dropped.pid}`);
  await call('portal_process', { action: 'kill', session_id: dropped.session_id });
  await until(() => inGroup(dropped.pid).length === 0, 'the killed session to be gone');
  await sleep(1000);
  check(`关机之前：sleep 600 的会话在跑，Being 用 portal_process kill 杀掉的那个不在了；假 Heart 收到 ${callbacks.length} 条回调，落盘小账本里 ${(await onFile()).length} 条`,
    inGroup(kept.pid).length > 0 && inGroup(dropped.pid).length === 0 && callbacks.length === 0 && (await onFile()).length === 0);

  // ── 3. The desktop quits: SIGTERM. ──
  console.log('\n══ 3. 关门户（SIGTERM）══');
  const took = await stopPortal(first);
  console.log(`门户进程 ${first.pid} 收到 SIGTERM 后 ${took.toFixed(1)} 秒退出（退出码 ${first.exitCode}，信号 ${first.signalCode}）`);
  const written = await onFile();
  console.log(`${path.relative(root, record)}：${JSON.stringify(written)}`);
  check('门户退出时 sleep 600 的进程组里一个进程都不剩', inGroup(kept.pid).length === 0);
  check('小账本里恰好 1 条：sleep 600 那个会话，带命令首行、起始时刻、所属对话、原因「门户关机」；被 Being 自己杀掉的那个不在里面',
    written.length === 1 && written[0].session_id === kept.session_id && written[0].command === 'sleep 600' && written[0].scene_id === sceneId
      && written[0].started_ms > 0 && written[0].stopped_ms >= written[0].started_ms && written[0].reason === '门户关机 (Portal shut down while the session was running)');
  await sleep(1000);
  check(`关机时没有回调：假 Heart 还是 ${callbacks.length} 条`, callbacks.length === 0);

  // ── 4. The next Portal tells the Being. ──
  console.log('\n══ 4. 再起门户：补发一次 ══');
  const restartedAt = Date.now();
  const second = await startPortal();
  opened.push(openInInstalled(second.pid));
  await until(() => callbacks.length >= 1, 'the Heart to be told about the session');
  await until(async () => (await onFile()).length === 0, 'the session to come off the record');
  await sleep(1500);
  console.log(`门户进程 ${second.pid}；起来后 ${((callbacks[0].at - restartedAt) / 1000).toFixed(1)} 秒假 Heart 收到回调，现在一共 ${callbacks.length} 条：`);
  for (const { body } of callbacks) console.log(`  ${JSON.stringify(body)}`);
  const told = callbacks[0]?.body;
  check('假 Heart 收到这个会话的回调恰好 1 条', callbacks.length === 1 && told.task_id === kept.session_id && told.source === 'portal' && callbacks[0].token === loomToken);
  check('状态是 interrupted，原因里有「门户关机」', told?.result?.status === 'interrupted' && told.result.error.includes('门户关机'));
  check('形状同正常退出的回调：session_id、exit_code、output、output_encoding、command、workdir、elapsed_secs、portal_name、truncated、total_output_bytes 都在',
    !!told && ['session_id', 'exit_code', 'output', 'output_encoding', 'command', 'workdir', 'elapsed_secs', 'portal_name', 'truncated', 'total_output_bytes'].every(key => key in told.result)
      && told.result.session_id === kept.session_id && told.result.command === 'sleep 600');
  check(`Heart 回了 2xx，小账本里这一条删掉了（文件${existsSync(record) ? '还在' : '不在了'}，${(await onFile()).length} 条）`, (await onFile()).length === 0);

  // ── 5. And the one after that says nothing. ──
  console.log('\n══ 5. 再关再起一次：不再发 ══');
  await stopPortal(second);
  const third = await startPortal();
  opened.push(openInInstalled(third.pid));
  await sleep(3000);
  check(`第三次起的门户（进程 ${third.pid}）没有再发：假 Heart 一共还是 ${callbacks.length} 条`, callbacks.length === 1);
  check(`三次起的门户进程都没有打开 ${installed} 下的文件（${opened.join('、')}）`, opened.every(count => count === 0));
} catch (error) {
  console.error(error);
  if (diagnostics) console.error(`Portal 的输出（末尾）：\n${diagnostics}`);
  check('脚本跑到了最后', false);
} finally {
  // ── Only what this script started ──
  if (portal && portal.exitCode === null && portal.signalCode === null) {
    const self = processes().find(entry => entry.pid === portal.pid);
    if (self && self.command.includes(binary) && self.command.includes(root)) {
      const exited = once(portal, 'exit');
      portal.kill('SIGTERM');
      const stuck = setTimeout(() => portal.kill('SIGKILL'), 15_000);
      await exited;
      clearTimeout(stuck);
    }
  }
  // A session that outlived its Portal, if it is still the process Portal reported: same PID, same start time.
  const table = processes();
  for (const session of sessions) {
    if (session && table.some(entry => entry.pid === session.pid && entry.lstart === session.lstart)) try { process.kill(-session.pid, 'SIGKILL'); } catch {}
  }
  for (const client of relay?.clients || []) client.terminate();
  relay?.close();
  heart?.closeAllConnections();
  heart?.close();
  if (root) await rm(root, { recursive: true, force: true });
}
const table = processes();
const left = [...portals.filter(child => table.some(entry => entry.pid === child.pid && entry.command.includes(binary))),
  ...sessions.filter(session => session && table.some(entry => entry.pid === session.pid && entry.lstart === session.lstart))];
check(`自己起的 ${portals.length} 个门户进程（${portals.map(child => child.pid).join('、')}）和两个会话都不在了，临时目录 ${root} 已经删掉`,
  portals.length > 0 && left.length === 0 && !!root && !existsSync(root));

console.log('\n══ 对照 ══');
for (const [text, ok] of lines) console.log(`${ok ? '✓' : '✗'} ${text}`);
process.exit(lines.every(([, ok]) => ok) ? 0 : 1);
