// S7d：DECISION-S7c-report.md 定下的九条做完以后，在真的客户端窗口里把九条都看一遍，截图并把图上的字另存一份。起法照 scripts/s7c-real-window.mjs。
//
// 场景和它看的条目（编号是 SPEC-S7d 第 1 节的）：
//   sample  ：第 3 条。样例任务「给订单库加每晚自动备份」（样例数据没换）：原话就一句，卡上不再折「详细」；详情里从「负责人」按一下 Tab 就到「再执行一轮」。
//   ask     ：第 7 条。Being 停下来问一句：动态里不再跟一条「先停下，有件事要问你」；放回给别人接：只剩「放回待认领，等人来接」一条带理由。Being 读回来的一条不少。
//   schedule：第 6 条。人在对话里说一句，Being 做完手上那件，排程递下一件：那件的动态写「接着做下一件：<标题>」；发给 Being 的消息开头还是【排程】。
//   codex   ：第 8 条。人把一件事派给 Codex：动态写「你：交给 Codex 去做」，下面没有第二句。
//   failed  ：第 3、4、5 条。Codex 交回三种失败：一句话的（不折「详细」）、协议字段里写明没登录的（卡上「执行器没有登录，需要你先登录一次」）、
//             话里有 401 但字段里没写的（反例：卡上照引原话首句）。三条「执行结束：失败」的说话人都是 Codex。
//   silent  ：第 9、1 条。Codex 收到 turn/start 不回：等 30 秒，卡上写「Codex 一直没回话，这一轮停下了，过一会儿再试一次」，不写「连不上执行器」。
//             人派的那张在首页的「等你」里；Being 派的那张不在，在「全部」里带着另一种颜色。
//   down    ：第 2、1 条。Codex 起不来：Being 派给它，回包是 executor_unreachable、retryable、「过一会儿再派一次」；
//             卡上「连不上执行器」，「详细」里是「Codex 现在连不上，这次没有开工。」，不带引号。人点的那张和 Being 派的那张颜色不同。
//
// 起的东西：
//   - 客户端：这个仓库的主进程、预加载和界面，用 electron-forge start 起（没有打成 .app），在前台起，脚本结束前自己收掉。
//   - 门户：客户端自己起的 resources/heart-portal。
//   - Heart：这里的一个替身。它转发「Being 说的 @task / @work …」、收回调，并且接对话：客户端发来一句，它回一个字，
//     回之前照脚本定好的做几句 @task（这就是这一轮里 Being 做的事）。它不跑模型。真的 Heart 没有连。
//   - Codex：**替身**，scripts/s7c-codex-stand-in.mjs。客户端这头是真的：真的 CodexAdapter 经 TOWN_CODEX_CLI 找到这个替身，
//     按 `codex app-server` 的 JSON-RPC 和它说话。替身按指令里的词演：「订单库」交回一句话的失败，「发布说明」交回带
//     `codexErrorInfo`（401）的失败，「鉴权」交回话里有 401 的失败，「访问日志」对 turn/start 一个字不回，别的交回完成。
//     它的目录里有 down 这个文件时一起来就退：用来演「执行器起不来」。
//     真的 Codex 没登录时那张卡，由 scripts/s6b-real-window.mjs 看（那里起的是真的 Codex）。
//
// 退出码：每一行对照都过才是 0。
//
// 用法（HOME 必须是临时目录，脚本自己会查）：
//   HOME=$(mktemp -d) node scripts/s7d-real-window.mjs [场景…]
// 场景：sample、ask、schedule、codex、failed、silent、down。不写就都跑。down 里「人点的那张」用的是 silent 留下的任务，单跑 down 时没有那一段。
// 截图和每张图上的字放在 test-results/s7d/。
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const scenes = process.argv.slice(2).length ? process.argv.slice(2) : ['sample', 'ask', 'schedule', 'codex', 'failed', 'silent', 'down'];
const realHome = os.userInfo().homedir;
if (os.homedir() === realHome) { console.error('HOME 指着真实的家目录。这个脚本只在临时 HOME 下跑：HOME=$(mktemp -d) node scripts/s7d-real-window.mjs'); process.exit(2); }
if (process.env.CODEX_HOME) { console.error('CODEX_HOME 设着。这个脚本不碰任何真实的 Codex 目录：去掉它再跑。'); process.exit(2); }
const binary = path.resolve('resources/heart-portal');
if (!existsSync(binary)) { console.error(`没有 ${binary}：先跑 npm run build:portal`); process.exit(2); }
if (!existsSync('desktop/generated')) { console.error('没有 desktop/generated：先跑 npm run prepare:desktop'); process.exit(2); }
// D1 起说明书开头不再是「只用 @task 加 JSON。」。第一句从 work-task.ts 读出来比，不手抄。
const taskManualFirst = /export const taskManual = `([^。]*。)/.exec(await readFile(path.resolve('desktop/shared/work-task.ts'), 'utf8'))?.[1];
if (!taskManualFirst) throw new Error('work-task.ts 里读不出 taskManual 的第一句');

const output = path.resolve('test-results/s7d');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const lines = [];
const check = (text, ok) => { lines.push([text, !!ok]); console.log(`${ok ? '✓' : '✗'} ${text}`); };
const note = text => console.log(text);
const until = async (met, what, ms = 30_000, every = 100) => {
  for (const end = Date.now() + ms; !(await met());) {
    if (Date.now() > end) throw new Error(`一直没等到：${what}`);
    await new Promise(resolve => setTimeout(resolve, every));
  }
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's7d-window-')));
const profile = path.join(root, 'profile'), workspace = path.join(root, 'workspace');
await mkdir(workspace, { recursive: true });
const being = 'fixture', token = 's7d-window-fixture';

// ── Codex 的替身 ──
// 客户端找 Codex 时第一个看的是 TOWN_CODEX_CLI。给它一个壳，壳里用跑这个脚本的同一个 node 起替身。
const codexDir = path.join(root, 'codex-stand-in'), codexBinary = path.join(codexDir, 'codex'), codexDown = path.join(codexDir, 'down');
await mkdir(codexDir, { recursive: true });
await writeFile(codexBinary, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('scripts/s7c-codex-stand-in.mjs')}" "$@"\n`);
await chmod(codexBinary, 0o755);
const codexState = async () => JSON.parse(await readFile(path.join(codexDir, 'state.json'), 'utf8').catch(() => '{"threads":[]}'));

// ── Heart 的替身 ──
const callbacks = [], pending = new Map();
/** 客户端发到对话里的每一句（人说的，和客户端自己说的），原样。 */
const chats = [];
/** 对话里来了一句以后，Being 在这一轮里做的事。脚本的场景定它。 */
let turn;
let relay, nextId = 0;
const heart = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const url = new URL(request.url, 'http://heart');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname.endsWith('/api/callback')) { callbacks.push(JSON.parse(raw)); return json({}, 202); }
  if (url.pathname.endsWith('/api/chat/stream') && request.method === 'POST') {
    const { message } = JSON.parse(raw);
    chats.push(message);
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    response.write('event: content_block_delta\ndata: {"delta":{"text":"好"}}\n\n');
    try { await turn?.(message); } catch (error) { note(`Being 这一轮里出了错：${error.stack || error}`); }
    response.write('event: message_stop\ndata: {}\n\n');
    response.end();
    return;
  }
  if (url.pathname.endsWith('/api/status')) return json({ being_name: 'Air', description: 'S7d 的替身 Heart，不跑模型。' });
  if (url.pathname.endsWith('/health')) return json({ status: 'ok', commit: 's7d' });
  if (url.pathname.endsWith('/api/history')) return json({ messages: [] });
  if (url.pathname.endsWith('/api/stream/active')) { response.writeHead(204); response.end(); return; }
  if (url.pathname.endsWith('/api/llm/config')) return json({ model: '', provider: '', presets: [] });
  json({ being_name: 'Air', messages: [] });
});
const wss = new WebSocketServer({ server: heart, path: '/_relay' });
wss.on('connection', socket => {
  let greeted = false;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (!greeted) { greeted = true; relay = socket; socket.send(JSON.stringify({ ok: true, being_id: being, relay_keepalive: 'text-v1' })); return; }
    if (message.type === 'keepalive') { socket.send(JSON.stringify({ type: 'keepalive_ack' })); return; }
    const waiting = pending.get(message.id);
    if (waiting) { pending.delete(message.id); clearTimeout(waiting.timer); message.error ? waiting.reject(new Error(JSON.stringify(message.error))) : waiting.resolve(message.result); }
  });
});
await new Promise(resolve => heart.listen(0, '127.0.0.1', resolve));
const rpc = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`门户 90 秒没有回：${method} ${JSON.stringify(params).slice(0, 120)}`)); }, 90_000);
  pending.set(id, { resolve, reject, timer });
  relay.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
});
/** Being 说一句 @task：经中继到随包的门户，门户交给客户端。回来的是门户给 Heart 的那段字。 */
const said = [];
/** 客户端主对话的编号。Being 的话带着它，任务服务才知道是哪场对话里说的。 */
let sceneId;
const say = async command => {
  const result = await rpc('tools/call', { name: 'portal_exec', arguments: { command }, ...(sceneId ? { _meta: { scene_id: sceneId } } : {}) });
  const text = (result.content || []).map(part => part.text || '').join('');
  said.push({ command, text, isError: !!result.isError });
  return text;
};
const task = async (verb, body) => {
  const text = await say(`@task ${verb}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`);
  try { return JSON.parse(text); } catch { return { raw: text }; }
};

const shots = [];
const unreachable = '连不上执行器';
const unreachableLine = '连不上执行器，过一会儿再试一次';
const noReplyLine = 'Codex 一直没回话，这一轮停下了，过一会儿再试一次';
const notSignedInLine = '执行器没有登录，需要你先登录一次';
const backupError = '连不上数据库：connect ETIMEDOUT 10.0.3.12:5432';
const stateWords = ['等你', '等别人', '等你检查', '在做', '排队中', '已做完'];

// ── 客户端 ──
const debugPort = 9300 + Math.floor(Math.random() * 500);
let client, browser, page, clientLog = '';
const { HEART_PORTAL_EXTERNAL_TOOL: _externalTool, ...clientEnv } = process.env;
const stopClient = async () => {
  await browser?.close().catch(() => {});
  if (client && client.exitCode === null) {
    try { process.kill(-client.pid, 'SIGTERM'); } catch { /* 已经退了。 */ }
    await Promise.race([new Promise(resolve => client.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 8000))]);
    try { process.kill(-client.pid, 'SIGKILL'); } catch { /* 已经退了。 */ }
  }
};
/** 这一趟起过的进程里还活着的：命令行里带着这次的临时目录或这次的调试口的。 */
const leftover = () => {
  try { return execFileSync('/usr/bin/pgrep', ['-fl', `${path.basename(root)}|remote-debugging-port=${debugPort}`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean); }
  catch { return []; }
};
let failed;
try {
  client = spawn('npx', ['electron-forge', 'start', '--', `--remote-debugging-port=${debugPort}`, '--use-mock-keychain'],
    { env: { ...clientEnv, PORTAL_DESKTOP_USER_DATA: profile, TOWN_CODEX_CLI: codexBinary, S7C_CODEX_DIR: codexDir }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  client.stdout.on('data', chunk => { clientLog += chunk; });
  client.stderr.on('data', chunk => { clientLog += chunk; });
  await until(async () => (await fetch(`http://127.0.0.1:${debugPort}/json/version`).then(reply => reply.ok, () => false)), '客户端窗口起来', 120_000, 300);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  await until(() => Boolean(page = browser.contexts().flatMap(context => context.pages()).find(candidate => /localhost|beings:/.test(candidate.url()))), '客户端的页面');
  page.setDefaultTimeout(15_000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.waitForFunction(() => Boolean(window.beings));
  await page.emulateMedia({ reducedMotion: 'reduce' });

  /** 截一张图，并把这张图上的字另存一份。 */
  const shot = async (name, what) => {
    await page.waitForTimeout(400);
    const file = path.join(output, `${name}.png`);
    await page.screenshot({ path: file });
    const text = await page.evaluate(() => document.body.innerText);
    await writeFile(path.join(output, `${name}.txt`), text);
    shots.push({ name, what, file });
    note(`截图 ${path.relative(process.cwd(), file)}：${what}`);
    return text;
  };
  /** 一块区域的截图，和它上面的字。 */
  const part = async (locator, name, what) => {
    const folded = locator.locator('xpath=ancestor::details[not(@open)]').first();
    if (await folded.count()) await folded.locator(':scope > summary').click();
    await locator.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const file = path.join(output, `${name}.png`);
    await locator.screenshot({ path: file });
    const text = await locator.innerText();
    await writeFile(path.join(output, `${name}.txt`), text);
    shots.push({ name, what, file });
    note(`截图 ${path.relative(process.cwd(), file)}：${what}`);
    return text;
  };
  const flat = text => (text || '').replace(/\s+/g, ' ').trim();
  /** 把这几张任务卡滚到看得见的地方，再截整页的图：卡多了以后，要看的那几张常在一屏以下。 */
  const show = async (...titles) => { for (const title of titles) await rowOf(title).evaluate(card => card.scrollIntoView({ block: 'nearest' })); };
  /** 详情页滚回最上面：标题和它下面那一行在图里。 */
  const toTop = () => page.locator('#work-task-title').evaluate(node => node.scrollIntoView({ block: 'center' }));
  /**
   * SPEC-UX2 以后没有四个视图的导航了。原来「到某个视图里找一张卡」的地方，现在按那张卡在页面上的位置找：
   * 「该我动」是首页「按进度」的「等你」那一组；「在做」「待认领」是「正在做」那一组（带子任务的行都点开）。SPEC-UX3 以后
   * 首页的行是两行：标题一行，原因、为了什么、时间一行，行上没有状态词和负责人；刚启动的客户端没选过看法，就是「按进度」。
   * 「全部」是首页列表最下面的「全部任务」。SPEC-UX4 以后派发框不常驻，回首页不等那只输入框。`place` 是当前找卡的范围，rowOf 只在它里面找。
   */
  const shell = page.getByRole('button', { name: 'Work 首页', exact: true });
  const home = () => page.locator('[data-screen="home"]');
  const blocks = { 该我动: 'waiting', 在做: 'doing', 待认领: 'unclaimed' };
  let place = page;
  const view = async name => {
    const filters = page.getByRole('group', { name: '筛选', exact: true });
    if (name === '全部') {
      place = page;
      if (await filters.isVisible()) return;
      await shell.click();
      await home().waitFor();
      await page.getByRole('button', { name: /^全部任务/ }).click();
      await filters.waitFor();
      return;
    }
    // 标题栏上的「Work」从哪儿都回首页：开着的任务、一次执行的对话、「规则与设置」都收起来。
    await shell.click();
    await home().waitFor();
    place = page.locator(`section[data-group="${blocks[name]}"]`);
    // 行右端的「›」也带 aria-expanded，它开的是预览，同时只开一个；这里只点开子任务的小三角。
    const folded = place.locator('button[aria-expanded="false"]:not([aria-controls])');
    if (blocks[name] === 'doing') while (await folded.count()) await folded.first().click();
  };
  const openWork = async () => {
    // 不在 Work 里就从侧栏进。并排对话把任务栏挤到 620px 以内时，「Work」这个按钮按容器查询收起来，
    // 先收起对话，栏变宽它才回来。侧栏的 Work 在已经开着 Work 时不会收起并排。
    if (!await shell.isVisible()) {
      const foldChat = page.getByRole('button', { name: '收起对话', exact: true });
      if (await foldChat.isVisible().catch(() => false)) {
        await foldChat.click();
        await shell.waitFor({ timeout: 5_000 }).catch(() => {});
      }
      if (!await shell.isVisible().catch(() => false)) await page.locator('#rail-work-trigger').click();
    }
    await shell.waitFor();
    if (!await home().isVisible()) await shell.click();
    await home().waitFor();
  };
  /** 在首页派一件事：点开「+ 新建」，确认「一件事」是按下的。派出或 Esc 之后这段会收起，再派要再打开。 */
  const openNewTask = async page => {
    await openWork();
    const create = page.locator('#work-create');
    if (!await create.isVisible()) {
      await page.getByRole('button', { name: '+ 新建', exact: true }).click();
      await create.waitFor();
    }
    const taskKind = page.getByRole('group', { name: '新建什么', exact: true }).getByRole('button', { name: '一件事', exact: true });
    if ((await taskKind.getAttribute('aria-pressed')) !== 'true') await taskKind.click();
    if ((await taskKind.getAttribute('aria-pressed')) !== 'true') throw new Error('「+ 新建」里「一件事」没有选中');
    await page.getByRole('textbox', { name: '一句话派任务', exact: true }).waitFor();
  };
  const section = id => page.locator(`section[data-section="${id}"]`);
  const openProcess = async () => {
    const summary = page.locator('article[aria-labelledby="work-task-title"] > details > summary').filter({ hasText: /^过程 ·/ }).first();
    if (await summary.count() && !(await summary.evaluate(node => node.parentElement.open))) await summary.click();
  };
  const rowOf = title => place.getByRole('listitem').filter({ has: page.getByRole('button', { name: new RegExp(title) }) }).first();
  /**
   * 标题下面说原因的那一段。首页行按钮的第二行第一段是它；「全部」的卡上是 li 下面第一段 p。
   * 这两处的 class 都被测试按「class 后面紧跟 data-yours 或 >」钉死，加 data-testid 会改掉那串标记。
   */
  const under = async title => {
    const row = rowOf(title);
    const onHome = row.locator('button[data-row] > span:nth-of-type(2) > span').first();
    const line = await onHome.count() ? onHome : row.locator(':scope > p').first();
    if (!await line.count()) return [];
    return [flat(await line.innerText())];
  };
  /** 一张任务卡上「详细」里折着的东西：有没有、是引文（q）还是客户端自己的话（span）、全文。 */
  const foldOf = async title => rowOf(title).evaluate(card => {
    const fold = card.querySelector('details');
    const inside = fold?.querySelector('q, span');
    return { there: !!fold, as: inside?.tagName.toLowerCase(), text: inside?.textContent || '', quotes: card.querySelectorAll('q').length };
  });
  /** 一张任务卡的样子：那一行字的颜色、卡左边那条边、两个标记。 */
  /** 左边那条虚线读卡的 ::before 背景：一段一段的渐变。 */
  const paint = async title => rowOf(title).evaluate(card => {
    const line = card.querySelector(':scope > p'), ink = getComputedStyle(line), rail = getComputedStyle(card, '::before');
    return { color: ink.color, edge: rail.backgroundImage,
      stalled: line.hasAttribute('data-stalled'), yours: line.hasAttribute('data-yours'), word: card.innerText.trim().split(/\s+/)[0] };
  });
  const openTask = async (title, from = '全部') => {
    await openWork();
    await view(from);
    // 首页的行整行可点，带子任务的行最前面还有一个小三角；「全部」的卡第一个按钮就是标题。
    const main = rowOf(title).locator('button[data-row]');
    await (await main.count() ? main : rowOf(title).getByRole('button').first()).click();
    await page.locator('#work-task-title').filter({ hasText: title }).waitFor();
    await page.waitForTimeout(500);
  };
  const head = () => page.locator('article[aria-labelledby="work-task-title"] > header').first();
  /** 详情页标题下面、按钮上面的那几行字。 */
  const headLines = async () => (await head().locator('p').allInnerTexts()).map(flat);
  /** 动态里的每一条：谁说的什么、下面那句、来源、「详细」里折着的话和它是不是引文。 */
  const updates = async () => {
    const folded = section('events').locator('xpath=ancestor::details[not(@open)]').first();
    if (await folded.count()) await folded.locator(':scope > summary').click();
    return page.locator('section[data-section="events"] ol > li').evaluateAll(rows => rows.map(row => {
    const lines = [...row.querySelectorAll(':scope > div > p')].map(p => p.innerText.replace(/\s+/g, ' ').trim());
    const inside = row.querySelector(':scope > div details q, :scope > div details span');
    return { said: lines[0], detail: lines.slice(1, -1).join(' / '), meta: lines.at(-1), folded: inside?.textContent || '', foldedAs: inside?.tagName.toLowerCase() };
    }));
  };
  const printUpdates = rows => { for (const row of rows) note(`  · ${row.said}${row.detail ? ` ｜ ${row.detail}` : ''} ｜ ${row.meta}${row.folded ? ` ｜ 详细（折着，${row.foldedAs === 'q' ? '引文' : '不带引号'}）：${row.folded.slice(0, 90)}` : ''}`); };
  /** Being 经 @work events 读回一件任务的动态。回来的是任务服务存着的原样。 */
  const readBack = async workId => {
    const text = await say(`@work events ${JSON.stringify({ ...(workId ? { workId } : {}), limit: 200 })}`);
    try { return JSON.parse(text).events; } catch { throw new Error(`@work events 回来的不是 JSON：${text.slice(0, 300)}`); }
  };
  const printRead = (what, read) => {
    note(`Being 经 @work events 读回「${what}」的 ${read.length} 条：`);
    for (const event of read) note(`  · [${event.source}] ${event.actor?.display || event.actor?.kind}：${event.title}${event.detail ? ` ｜ ${flat(event.detail).slice(0, 160)}` : ''}${event.failure ? ` ｜ failure=${JSON.stringify(event.failure)}` : ''}${event.outcome ? ` ｜ outcome=${event.outcome}` : ''}`);
  };
  /**
   * 动态那一栏列出哪些：和界面里 workTimeline 同一条规则，这里照着再写一遍，用来把页面和 Being 读到的对上。
   * 不列的只有两种：Being 问一句时紧跟在同一个问题的决定卡后面的「先停下，有件事要问你」；放回给别人接时，下一条就是同一个理由的「放回待认领」的那条。
   */
  const listed = read => read.filter((event, index) => {
    if (event.type !== 'turn_ended') return true;
    if (event.outcome === 'ask' && event.handle?.kind === 'decision' && event.actor?.kind === 'being' && !event.threshold) {
      const card = read.slice(0, index).reverse().find(row => row.type !== 'run_finished');
      return !(card?.type === 'decision_opened' && card.cause?.ref === event.handle.ref);
    }
    const next = read[index + 1];
    return !(event.outcome === 'putback' && event.handoff && next?.type === 'owner_changed' && next.owner?.kind === 'unclaimed' && next.detail === event.detail);
  });
  /** 页面上一条动态里的那句话：去掉前面的「谁：」。 */
  const sentence = row => row.said.slice(row.said.indexOf('：') + 1);
  /** 页面是隔一会儿去读一次任务服务的。等它上面这件任务的动态跟上，再把两边都拿回来：Being 读到的，和页面上的。 */
  const caughtUp = async workId => {
    const read = await readBack(workId);
    await until(async () => (await updates()).length >= listed(read).length, `页面上的动态跟上任务服务（${listed(read).length} 条）`, 30_000, 300).catch(error => note(String(error.message)));
    await page.waitForTimeout(300);
    return { read, shown: await updates() };
  };
  const sourceNames = { self_report: '做的人自己说的', verified: '核对过的', human_confirmed: '人确认的', external_receipt: '系统记下的' };
  /** 整页的字，折着没点开的也算。 */
  const everyWord = () => page.evaluate(() => document.body.textContent);
  /**
   * 样例那句收在「N 条提醒」里，折着时不在页面上。先展开再看那句在不在。
   * 折着不能当成已经回到真实任务。
   */
  const sampleShown = async page => {
    const sentence = '现在显示的是样例任务，不是你的真实任务';
    const note = page.getByText(sentence);
    if (await note.isVisible().catch(() => false)) return true;
    const toggle = page.locator('button[aria-controls="work-notes"]');
    if (await toggle.count().catch(() => 0) === 0) return false;
    if (await toggle.first().getAttribute('aria-expanded').catch(() => null) !== 'true') {
      const opened = await toggle.first().click({ timeout: 3_000 }).then(() => true, () => false);
      if (!opened) return false;
      await page.locator('#work-notes').waitFor({ timeout: 5_000 }).catch(() => {});
    }
    return note.isVisible().catch(() => false);
  };
  /** 看板已经画出来、而且不在「正在读任务…」，才谈得上样例还在不在。 */
  const boardSettled = async () => (await page.locator('[data-page]').count()) > 0
    && !await page.getByRole('status', { name: '正在读任务…', exact: true }).isVisible().catch(() => false);

  await page.evaluate(async input => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, ...input, portalName: 's7d-window', allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
  }, { connectionLink: `http://127.0.0.1:${heart.address().port}/${being}/?token=${token}`, workspace });

  // 页面每次载入时先看这个开关：开着就把去任务服务的请求挡掉，和任务服务读不到时一样。
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s7d-task-service-off') !== '1') return;
    const real = window.fetch;
    window.fetch = (input, init) => /\/api\/(?:work|subagent)\b/.test(typeof input === 'string' ? input : input.url) ? Promise.reject(new TypeError('fetch failed')) : real(input, init);
  });
  const reload = async off => {
    await page.evaluate(value => value ? sessionStorage.setItem('s7d-task-service-off', '1') : sessionStorage.removeItem('s7d-task-service-off'), off);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.beings));
    await page.emulateMedia({ reducedMotion: 'reduce' });
  };

  if (scenes.includes('sample')) {
    note('\n══ 第 3 条 · 样例任务「给订单库加每晚自动备份」：原话就一句，不折「详细」 ══');
    const title = '给订单库加每晚自动备份';
    await reload(true);
    await page.locator('#rail-work-trigger').click();
    await shell.waitFor();
    await until(async () => sampleShown(page), '展开「条提醒」以后看得到「现在显示的是样例任务，不是你的真实任务」', 30_000);
    check('任务页显示的是样例任务（页面去任务服务的请求被这个脚本挡掉了）', await sampleShown(page));
    await view('该我动');
    await rowOf(title).waitFor();
    await shot('10-sample-mine', '样例 · 首页「等你」：有「给订单库加每晚自动备份」那张卡');
    const cardLines = await under(title), fold = await foldOf(title);
    await part(rowOf(title), '11-sample-backup-card', '样例备份卡：一行字，下面没有「详细」');
    check(`样例数据没换 · 备份卡标题下面那一行：${cardLines.join(' ｜ ')}`, cardLines.length === 1 && cardLines[0] === '上一轮失败：执行器太久没有回话');
    check(`第 3 条 · 首页这一行没有「详细」，也不引原话：details ${fold.there ? '有' : '无'}，引文 ${fold.quotes} 处`, !fold.there && fold.quotes === 0);
    // 首页（「正在做」里能点开的都点开）和「全部」两页，再加详情。
    const seen = [];
    for (const [name, at] of [['首页', '在做'], ['全部', '全部']]) {
      await view(at);
      await page.waitForTimeout(400);
      seen.push([name, (await everyWord()).includes(unreachable)]);
    }
    await view('全部');
    const allQuote = flat(await rowOf(title).locator('details q').evaluate(node => node.textContent || ''));
    await rowOf(title).getByRole('button').first().click();
    await page.locator('#work-task-title').filter({ hasText: title }).waitFor();
    await page.waitForTimeout(500);
    seen.push(['详情', (await everyWord()).includes(unreachable)]);
    check(`样例数据没换 · 首页、「全部」和详情里，整页的字（折着的也算）都没有「连不上执行器」：${seen.map(([name, bad]) => `${name}${bad ? '有' : '无'}`).join('、')}`, seen.every(([, bad]) => !bad));
    const detailLines = await headLines();
    const detailQuote = flat(await head().locator('details q').evaluate(node => node.textContent || ''));
    check(`第 3 条 · 详情标题下面是这一句，原话在「详细」里：${detailLines[0]}；${detailQuote}`, detailLines[0] === '上一轮失败：执行器太久没有回话。可以再执行一轮；连着两次就看看执行器日志' && await head().locator('details').count() === 1 && detailQuote === backupError && allQuote === backupError);
    // 键盘：焦点放在「负责人」上，往后按 Tab。目标的入口在前，SPEC-UX4 7 起「详细」夹在它和「再执行一轮」中间。
    const ownerButton = head().getByRole('button', { name: /^负责人：/ }).first();
    await ownerButton.focus();
    const from = flat(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent));
    await page.keyboard.press('Tab');
    const between = flat(await page.evaluate(() => document.activeElement?.textContent));
    await page.keyboard.press('Tab');
    const folded = flat(await page.evaluate(() => document.activeElement?.textContent));
    await page.keyboard.press('Tab');
    const to = flat(await page.evaluate(() => document.activeElement?.textContent));
    await shot('12-sample-backup-detail-tab', '样例备份任务的详情：从「负责人」按 Tab，经过目标的入口和「详细」，焦点在「再执行一轮」上');
    check(`第 3 条 · 从「${from}」按 Tab，先落在：${between}，再落在：${folded}，再按一下落在：${to}`, /^(?:归到一个目标|换目标)…$/.test(between) && folded === '详细' && to === '再执行一轮');
    await openProcess();
    await section('history').locator('[data-testid="work-rounds"] > details').first().locator('> summary').click();
    await page.waitForTimeout(300);
    await part(section('history'), '13-sample-backup-round', '样例备份任务：点开第 1 轮，原话一句，没有「详细」');
    const roundQuote = flat(await section('history').locator('[data-testid="work-rounds"] > details').first().locator('details q').evaluate(node => node.textContent || ''));
    check(`第 3 条 · 「这一路做过什么」里点开第 1 轮，原话在「详细」里：${roundQuote}`, await section('history').locator('[data-testid="work-rounds"] > details').first().locator('details').count() === 1 && roundQuote === backupError);
    await reload(false);
  }

  // ── 起门户，接上真的任务服务 ──
  await page.evaluate(() => window.beings.startPortal());
  const portal = async () => (await page.evaluate(() => window.beings.snapshot())).portal;
  await until(async () => (await portal()).phase === 'connected' && relay, '门户连上中继', 60_000);
  const portalPid = (await portal()).pid;
  const portalBinary = execFileSync('/bin/ps', ['-o', 'comm=', '-p', String(portalPid)], { encoding: 'utf8' }).trim();
  const sha = createHash('sha256').update(await readFile(binary)).digest('hex');
  check(`客户端起的门户进程（${portalPid}）就是 ${path.relative(process.cwd(), binary)}（sha256 ${sha}）`, await realpath(portalBinary) === await realpath(binary));
  const openFiles = execFileSync('/usr/sbin/lsof', ['-p', String(portalPid), '-Fn'], { encoding: 'utf8' }).split('\n').filter(line => line.startsWith('n/')).map(line => line.slice(1));
  const real = openFiles.filter(file => file.startsWith(`${realHome}/.heart-portal`) || file.startsWith(`${realHome}/.codex`));
  check(`门户进程打开着的 ${openFiles.length} 个文件里，在 ${realHome}/.heart-portal 或 ${realHome}/.codex 下的：${real.length} 个`, !real.length);
  const manual = await say('@task help');
  check(`第 2 条 · 经这个客户端自己起的门户发 @task help，回来的任务说明书 ${[...manual].length} 个字（不超过 800）`, manual.startsWith(taskManualFirst) && [...manual].length <= 800);
  sceneId = JSON.parse(await readFile(path.join(profile, 'chat-scene.json'), 'utf8')).scene_id;
  // 任务页从样例换成真实任务。
  if (!await shell.isVisible()) await page.locator('#rail-work-trigger').click();
  await until(async () => {
    if (!await boardSettled()) return false;
    if (await sampleShown(page)) {
      await page.locator('#work-notes').getByRole('button', { name: /^(再试一次|回到真实任务)$/ }).click({ timeout: 3_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      return false;
    }
    return true;
  }, '任务页换成真实任务', 60_000, 500);
  await openWork();
  await shot('00-live-board', '门户连上以后的任务页：真实任务，还是空的');

  const replies = {};
  const step = async (name, verb, body) => { replies[name] = await task(verb, body); note(`@task ${verb} ${JSON.stringify(body)}\n  → ${JSON.stringify(replies[name]).slice(0, 600)}`); return replies[name]; };
  const boardItem = async title => (await task('board', { view: 'all' })).items?.find(item => item.title === title);

  if (scenes.includes('ask')) {
    note('\n══ 第 7 条 · Being 停下来问一句：动态里不再连着说两遍 ══');
    await step('here', 'here');
    const title = '给报名的人发确认邮件', question = '确认邮件用哪个发件人？两个邮箱都能发。';
    const mail = await step('mail', 'note', { title, checks: ['每个报名的人都收到一封'] });
    await step('mail-go', 'dispatch', { item_id: mail.item_id, executor: 'self', touches: [], touches_reason: '先只写草稿，不发出去' });
    const asked = await step('mail-ask', 'end', { item_id: mail.item_id, outcome: 'ask', question, options: [
      { label: '活动组的公共邮箱', consequence: '回信大家都看得到' }, { label: '我自己的邮箱', consequence: '回信只到我这里' }], reason: '两个邮箱都能发' });
    check(`Being 停下来问，任务服务收下了（${asked.label}）`, asked.ok && asked.label === '等你');
    await openTask(title, '该我动');
    const { read, shown } = await caughtUp(mail.item_id);
    await shot('20-ask-detail', '停下来问一句的那件：详情');
    await part(section('events'), '21-ask-updates', '停下来问一句的那件：动态。决定卡一条、「停下来问你」一条，后面没有第三条');
    printUpdates(shown);
    printRead(title, read);
    const again = '先停下，有件事要问你';
    check(`第 7 条 · Being 读回来的 ${read.length} 条里，「${again}」还在（数据没删）`, read.filter(event => event.title === again).length === 1);
    check(`第 7 条 · 页面动态 ${shown.length} 条，比 Being 读到的少 1 条，少的就是那一条`, shown.length === read.length - 1 && !shown.some(row => row.said.includes(again)));
    check(`第 7 条 · 页面动态最后两条：${shown.slice(-2).map(row => row.said).join(' ｜ ')}`,
      shown.at(-2)?.said === `Being：待你决定：${question}` && shown.at(-1)?.said === '系统：停下来问你：确认邮件用哪个发件人？');
    check('第 7 条 · 这一页整页（折着的也算）没有「先停下，有件事要问你」', !(await everyWord()).includes(again));
    const rest = listed(read);
    check('第 7 条 · 页面列出的每一条，和 Being 读到的其余各条句子逐条相同', shown.length === rest.length && shown.every((row, index) => sentence(row) === rest[index].title));

    // 放回给别人接：这一轮的「先不做了，放回去」和「放回待认领，等人来接」是同一个理由，页面只留后一条。
    const reason = '这件要有相册权限的人来接';
    const photos = await step('photos', 'note', { title: '整理上次活动的照片', checks: ['挑出 20 张能公开的'] });
    await step('photos-go', 'dispatch', { item_id: photos.item_id, executor: 'self', touches: [], touches_reason: '只在本机挑照片' });
    await step('photos-drop', 'end', { item_id: photos.item_id, outcome: 'drop', handoff: 'any', reason });
    await openTask('整理上次活动的照片', '待认领');
    const { read: putRead, shown: put } = await caughtUp(photos.item_id);
    await shot('22-putback-detail', '放回给别人接的那件：详情');
    await part(section('events'), '23-putback-updates', '放回给别人接的那件：动态。带理由的只有「放回待认领，等人来接」一条');
    printUpdates(put);
    printRead('整理上次活动的照片', putRead);
    const twice = putRead.filter(event => event.detail === reason).map(event => event.title);
    check(`第 7 条 · Being 读回来的里面，带这个理由的有两条：${twice.join(' ｜ ')}`, twice.length === 2 && twice[0] === '先不做了，放回去' && twice[1] === '放回待认领，等人来接');
    const once = put.filter(row => row.detail === reason).map(row => row.said);
    check(`第 7 条 · 页面动态里带这个理由的只有一条：${once.join(' ｜ ')}`, once.length === 1 && once[0] === 'Being：放回待认领，等人来接' && put.length === putRead.length - 1);
    check('第 7 条 · 这一轮的收尾那一条还在：「系统：执行结束：放下了，没做完」', put.some(row => row.said === '系统：执行结束：放下了，没做完'));
    const putRest = listed(putRead);
    check('第 7 条 · 页面列出的每一条，和 Being 读到的其余各条句子逐条相同', put.length === putRest.length && put.every((row, index) => sentence(row) === putRest[index].title));
  }

  if (scenes.includes('schedule')) {
    note('\n══ 第 6 条 · 排程递下一件：动态写「接着做下一件：<标题>」 ══');
    const first = '确认会场的投影', next = '订周五的会议室';
    const room = await step('room', 'note', { title: next, checks: ['订到了，有确认邮件'] });
    const screen = await step('screen', 'note', { title: first, checks: ['能投出来'] });
    await step('screen-go', 'dispatch', { item_id: screen.item_id, executor: 'self', touches: [], touches_reason: '只在会场里试' });
    // Being 在对话的每一轮里做的事：人问的那一轮，把手上那件做完；排程递来下一件的那一轮，接下来、说在等谁。
    let turns = 0;
    turn = async message => {
      turns++;
      const last = message.split('\n').at(-1);
      note(`对话第 ${turns} 轮，Being 收到的最后一行：${last}`);
      if (turns === 1) {
        await step('screen-verify', 'verify', { item_id: screen.item_id, check: 1, result: 'pass', evidence: '投了一页测试图，照片 sha256 3f1c…，exit 0' });
        await step('screen-done', 'end', { item_id: screen.item_id, outcome: 'done', reason: '投影试过了' });
      } else if (last.includes(next)) {
        await step('room-go', 'dispatch', { item_id: room.item_id, executor: 'self', touches: [], touches_reason: '只是订一间内部会议室' });
        await step('room-wait', 'end', { item_id: room.item_id, outcome: 'waiting', at: Date.now() + 3_600_000, reason: '等行政回确认邮件' });
      }
    };
    // 人在对话里说一句：真的在窗口里打字、按回车。
    // 从侧栏点「对话」：对话在主页面里的一个 iframe 里（#chat-frame），任务页留在它右边。
    await page.locator('#rail-chat-trigger').click();
    const chat = page.frameLocator('#chat-frame');
    const input = chat.locator('#input');
    await input.waitFor();
    await input.fill('会场的事做得怎么样了？');
    await input.press('Enter');
    await until(() => replies['room-wait'], '排程把下一件递给 Being，Being 接下', 90_000, 300).catch(error => note(String(error.message)));
    await page.waitForTimeout(1500);
    turn = undefined;
    await shot('30-schedule-chat', '对话页：人说了一句，Being 回了；排程的那句是客户端自己发给 Being 的');
    const sent = chats.map(message => message.split('\n').at(-1));
    note(`这一段里客户端发到对话里的 ${chats.length} 句（各取最后一行）：${JSON.stringify(sent)}`);
    check(`第 6 条 · 发给 Being 的那句开头没变：${sent[1]}`, sent.length === 2 && sent[0] === '会场的事做得怎么样了？' && sent[1] === `【排程】下一件：『${next}』。`);
    await openTask(next);
    const { read, shown } = await caughtUp(room.item_id);
    await shot('31-schedule-detail', '排程递过来的那件：详情');
    await part(section('events'), '32-schedule-updates', '排程递过来的那件：动态里的「接着做下一件」');
    printUpdates(shown);
    printRead(next, read);
    const handed = read.find(event => event.type === 'schedule_next'), row = shown.find(update => /下一件/.test(update.said));
    check(`第 6 条 · 页面动态里那一条：${row?.said} ｜ ${row?.detail} ｜ 来源「${row?.meta.split(' ')[0]}」`, row?.said === `系统：接着做下一件：${next}` && row?.meta.split(' ')[0] === '系统记下的');
    check(`第 6 条 · Being 读到的那一条：${handed?.title}（说话人 ${handed?.actor?.kind}/${handed?.actor?.id}/${handed?.actor?.display}）`, handed?.title === `接着做下一件：${next}` && handed?.actor?.id === 'scheduler' && handed?.actor?.display === '系统');
    check('第 6 条 · 这一页整页（折着的也算）没有「排程递下一件」', !(await everyWord()).includes('排程递下一件') && !JSON.stringify(read).includes('排程递下一件'));
  }

  /** 设置里看得到的执行器，和其中能派的。 */
  const executors = async () => {
    await openWork();
    const header = page.locator('header').filter({ has: page.locator('#view-title') });
    await header.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('dialog', { name: '更多', exact: true }).getByRole('button', { name: '执行器连接', exact: true }).click();
    const settings = page.getByRole('tabpanel', { name: '执行器连接', exact: true });
    await settings.waitFor();
    await page.waitForTimeout(2500);
    const all = (await settings.getByRole('group', { name: '执行器列表' }).getByRole('button').allInnerTexts()).map(flat);
    await page.getByRole('button', { name: '关闭客户端设置', exact: true }).click();
    return { all, ready: all.filter(text => text.includes('可执行')).map(text => text.replace(' 可执行', '')) };
  };
  /** 在派发框里打一句话派出去，等任务行上的状态词变。回来的是那一行最后的字。 */
  const dispatch = async (typed, title, name) => {
    note(`在派发框里打：${typed}`);
    await openNewTask(page);
    await page.getByRole('textbox', { name: '一句话派任务', exact: true }).fill(typed);
    await page.getByRole('button', { name: '派出去', exact: true }).click();
    await page.locator('#work-create').waitFor({ state: 'hidden', timeout: 60_000 });
    await view('全部');
    const row = rowOf(title);
    const state = async () => flat(await row.innerText().catch(() => ''));
    const first = await state();
    note(`任务行（刚派出）：${first}`);
    let last = first;
    await until(async () => { last = await state(); return last && last.split(' ')[0] !== first.split(' ')[0]; }, '任务行上的状态词变了', 60_000, 500).catch(error => note(String(error.message)));
    note(`任务行（等到的）：${last}`);
    if (name) await shot(name, `「${title}」：执行器交回以后的看板`);
    return last;
  };
  /** 一件任务的详情里，「这一路做过什么」的第 1 轮点开以后的那几行，和里面折着的。 */
  const firstRound = async () => {
    await openProcess();
    const round = section('history').locator('[data-testid="work-rounds"] > details').first();
    await round.locator('> summary').click();
    await page.waitForTimeout(300);
    const inside = await round.evaluate(node => { const fold = node.querySelector('details'), words = fold?.querySelector('q, span'); return { there: !!fold, as: words?.tagName.toLowerCase(), text: words?.textContent || '' }; });
    return { lines: (await round.locator('> p').allInnerTexts()).map(flat), fold: inside };
  };

  if (['codex', 'failed', 'silent', 'down'].some(name => scenes.includes(name))) {
    const { all, ready } = await executors();
    note(`设置里的执行器：${all.join(' | ')}`);
    check(`界面上「Codex」能派（可执行的：${ready.join('、') || '没有'}）`, ready.includes('Codex'));
  }

  if (scenes.includes('codex')) {
    note('\n══ 第 8 条 · 人把一件事派给 Codex：「你：交给 Codex 去做」，下面没有第二句 ══');
    const title = '写一个 hello.txt';
    const last = await dispatch(`让 Codex ${title}（单独开一个空目录做），做到 hello.txt 里只有 hello 这一个词`, title, '40-codex-done-board');
    check(`Codex 交回以后，任务行上的状态词不是「在做」了：${last.split(' ')[0]}`, !!last && last.split(' ')[0] !== '在做');
    await rowOf(title).getByRole('button').first().click();
    await page.locator('#work-task-title').waitFor();
    await page.waitForTimeout(1000);
    const item = await boardItem(title);
    assert.ok(item?.item_id, 'Being 的看板里没有这件任务');
    const { read, shown } = await caughtUp(item.item_id);
    await shot('41-codex-done-detail', 'Codex 做完的那件：详情');
    await part(section('events'), '42-codex-done-updates', 'Codex 做完的那件：动态。「你：交给 Codex 去做」下面没有第二句');
    printUpdates(shown);
    printRead(title, read);
    const owner = shown.find(row => /交给/.test(row.said));
    check(`第 8 条 · 派给执行器的那一条：${owner?.said} ｜ 下面那句：${owner?.detail || '（没有）'}`, owner?.said === '你：交给 Codex 去做' && owner?.detail === '');
    const events = flat(await section('events').innerText());
    check('第 8 条 · 动态这一栏里没有「你交给」，也没有「派给 Codex 执行，我负责」', !events.includes('你交给') && !events.includes('派给 Codex 执行，我负责'));
    const stored = read.find(event => event.type === 'owner_changed');
    check(`第 8 条 · Being 读到的那一条：${stored?.title} ｜ detail=${JSON.stringify(stored?.detail)}`, stored?.title === '交给 Codex 去做' && stored?.detail === undefined);
    const done = shown.find(row => /执行结束/.test(row.said));
    check(`做完的那一条还是 Codex 说的：${done?.said} ｜ 来源「${done?.meta.split(' ')[0]}」`, done?.said === 'Codex：执行结束：完成' && done?.meta.split(' ')[0] === '做的人自己说的');
    check('页面上每一条的来源标签，和 Being 读到的来源是同一个', shown.length === read.length && shown.every((row, index) => row.meta.split(' ')[0] === sourceNames[read[index]?.source]));
  }

  if (scenes.includes('failed')) {
    note('\n══ 第 3、4、5 条 · Codex 交回三种失败 ══');
    const signedOut = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses';
    const says401 = '登录接口返回 401 Unauthorized：测试账号的令牌过期了。其余 12 个接口都过了，报告在 report.md 里。';
    const cases = [
      { title: '给订单库加每晚自动备份', typed: '做到每晚 2 点自动备份一次', line: '上一轮失败：执行器太久没有回话', fold: { as: 'q', text: backupError }, mark: undefined, raw: backupError, pageDetail: '执行器太久没有回话。可以再执行一轮；连着两次就看看执行器日志', what: '原话里有 ETIMEDOUT' },
      { title: '整理这一版的发布说明', typed: '做到每条改动一句话', line: `上一轮失败：${notSignedInLine}`, fold: { as: 'q', text: signedOut }, mark: 'not_signed_in', raw: signedOut, what: '协议字段里写明没登录' },
      { title: '核对登录接口的鉴权', typed: '做到 13 个接口都过', line: '上一轮失败：执行时出错了', fold: { as: 'q', text: says401 }, mark: undefined, raw: says401, pageDetail: '执行时出错了。展开下面的原文看具体是什么', what: '反例：话里有 401，字段里没写' },
    ];
    for (const [index, each] of cases.entries()) {
      const last = await dispatch(`让 Codex ${each.title}（单独开一个空目录做），${each.typed}`, each.title);
      check(`替身 Codex 交回的是失败（${each.what}）：任务行 ${last.slice(0, 70)}`, last.split(' ')[0] === '等你');
      const cardLines = await under(each.title), fold = await foldOf(each.title);
      await part(rowOf(each.title), `5${index}-failed-card-${index + 1}`, `「${each.title}」的卡（${each.what}）`);
      check(`第 ${index === 0 ? 3 : 4} 条 · 「${each.title}」卡上那一行：${cardLines.join(' ｜ ')}`, cardLines.length === 1 && cardLines[0] === each.line);
      check(`第 ${index === 0 ? 3 : 4} 条 · 这张卡的「详细」：${fold.there ? `有，${fold.as === 'q' ? '引文' : '不带引号'}，${fold.text.slice(0, 60)}…` : '没有'}`,
        each.fold ? fold.there && fold.as === each.fold.as && fold.text === each.fold.text : !fold.there);
      const item = await boardItem(each.title);
      assert.ok(item?.item_id, 'Being 的看板里没有这件任务');
      // Being 的看板上是任务服务的原句：前一半是我们的话，后一半是执行器的原话，一个字没换。人话那一句是页面按标记说的。
      check(`第 4 条 · Being 的看板上这件的理由，带的是执行器的原话：${item.stateReason.slice(0, 80)}`, item.stateReason === `上一轮失败：${each.raw}`);
      await rowOf(each.title).getByRole('button').first().click();
      await page.locator('#work-task-title').filter({ hasText: each.title }).waitFor();
      await page.waitForTimeout(800);
      const { read, shown } = await caughtUp(item.item_id);
      printUpdates(shown);
      const ended = read.find(event => event.type === 'run_finished'), row = shown.find(update => /执行结束/.test(update.said));
      check(`第 5 条 · 这一轮的「失败」是 Codex 说的：${row?.said} ｜ 来源「${row?.meta.split(' ')[0]}」；Being 读到 ${ended?.actor?.kind}/${ended?.actor?.id}/${ended?.actor?.display}、${ended?.source}`,
        row?.said === 'Codex：执行结束：失败' && row?.meta.split(' ')[0] === '做的人自己说的' && ended?.actor?.display === 'Codex' && ended?.source === 'self_report');
      check(`第 4 条 · Being 读到的那一条的结构字段 failure=${JSON.stringify(ended?.failure)}，原话 detail 没动`, ended?.failure?.kind === each.mark && ended?.detail === each.raw);
      if (each.mark) check(`第 4 条 · 动态里那一条下面写的是人话，原话折在「详细」里（引文）：${row?.detail}`, row?.detail === notSignedInLine && row?.foldedAs === 'q' && row?.folded === each.raw);
      else check(`第 ${index === 0 ? 3 : 4} 条 · 动态里那一条下面是这一句，原话折在「详细」里：${row?.detail}`, row?.detail === each.pageDetail && row?.folded === each.raw && row?.foldedAs === 'q' && !String(row?.detail).includes('没有登录'));
      const round = await firstRound();
      await shot(`5${index}-failed-detail-${index + 1}`, `「${each.title}」的详情，第 1 轮点开（${each.what}）`);
      const saidLine = each.pageDetail || each.line.slice('上一轮失败：'.length);
      check(`第 ${index === 0 ? 3 : 4} 条 · 点开第 1 轮：${round.lines.join(' ｜ ').slice(0, 120)}；「详细」${round.fold.there ? `有，${round.fold.as === 'q' ? '引文' : '不带引号'}，${round.fold.text.slice(0, 80)}` : '没有'}`,
        each.fold ? round.fold.there && round.fold.as === 'q' && round.fold.text === each.raw && round.lines.includes(saidLine) : !round.fold.there && round.lines.includes(each.raw));
      if (!each.mark) check(`第 4 条 · 这一页整页（折着的也算）没有「没有登录」，也没有「连不上执行器」`, !(await everyWord()).includes('没有登录') && !(await everyWord()).includes(unreachable));
    }
    await openWork();
    await view('该我动');
    await page.waitForTimeout(800);
    await shot('53-failed-board', '首页 ·「等你」：三种失败的三张卡在一起');
  }

  /** 一件 Being 入账的任务。project 是 Being 登记的一个空目录。 */
  let projectId;
  const beingProject = async () => {
    if (projectId) return projectId;
    const directory = path.join(root, '日志导出');
    const added = JSON.parse(await say(`@work add-project ${JSON.stringify({ directory, create: true, reason: '导出和测试都在这里跑' })}`));
    assert.ok(added.project?.id, `Being 登记的项目没有建出来：${JSON.stringify(added)}`);
    return projectId = added.project.id;
  };
  const yoursTitle = '导出上周的访问日志', beingTitle = '导出上个月的访问日志';

  if (scenes.includes('silent')) {
    note('\n══ 第 9、1 条 · Codex 收到了不回：「一直没回话」，不是「连不上执行器」 ══');
    // 人派的那件：在派发框里打一句。客户端等 Codex 回 turn/start，等 30 秒。
    const typed = `让 Codex ${yoursTitle}（单独开一个空目录做），做到导出成一个 csv`;
    note(`在派发框里打：${typed}`);
    await openNewTask(page);
    await page.getByRole('textbox', { name: '一句话派任务', exact: true }).fill(typed);
    const pressedAt = Date.now();
    await page.getByRole('button', { name: '派出去', exact: true }).click();
    let yours;
    await until(async () => (yours = await boardItem(yoursTitle))?.stateReason?.startsWith('没能开工'), '客户端等到时限、这一次开工停下', 90_000, 1000).catch(error => note(String(error.message)));
    const waited = Math.round((Date.now() - pressedAt) / 1000);
    note(`从点「派出去」到这一次开工停下：约 ${waited} 秒`);
    await page.waitForTimeout(1500);
    await shot('60-silent-after-press', '点了「派出去」、等到时限以后的任务页');
    check(`第 9 条 · 客户端是等到时限才停下的（约 ${waited} 秒，时限 30 秒）`, waited >= 29 && waited < 80);
    const threads = (await codexState()).threads;
    check(`第 9 条 · 替身 Codex 那头：会话开了（${threads.length} 个），那一轮它没收下（最后一个会话 ${threads.at(-1)?.turns.length} 轮）。它是被连上了的`, threads.length >= 1 && threads.at(-1)?.turns.length === 0);
    check(`第 9 条 · Being 的看板上这件：${yours?.label} ｜ ${yours?.stateReason}`, yours?.label === '排队中' && yours?.stateReason === `没能开工：${noReplyLine}`);
    const yoursStart = (await readBack(yours?.item_id)).find(event => event.type === 'run_failed_to_start');
    check(`第 9 条 · 这件没能开工那一条的结构字段 failure=${JSON.stringify(yoursStart?.failure)}`, yoursStart?.failure?.kind === 'executor_no_reply' && yoursStart?.failure?.executor === 'Codex');

    // Being 派的那件：同一个 Codex，同样不回。Being 等 6 秒先拿到「还在起」，开工在 30 秒时停下。
    const mine = await step('log', 'note', { title: beingTitle, checks: ['导出成一个 csv'], projectId: await beingProject() });
    const sent = await step('log-go', 'dispatch', { item_id: mine.item_id, executor: 'codex', touches: [], touches_reason: '只读本机的日志文件' });
    note(`Being 派出去时拿到的回包：${JSON.stringify(sent).slice(0, 300)}`);
    let theirs;
    await until(async () => (theirs = await boardItem(beingTitle))?.stateReason?.startsWith('没能开工'), 'Being 派的那一次开工也停下', 90_000, 1000).catch(error => note(String(error.message)));
    check(`第 9 条 · Being 的看板上它自己派的那件：${theirs?.label} ｜ ${theirs?.stateReason} ｜ nextActor=${theirs?.nextActor}`,
      theirs?.label === '排队中' && theirs?.stateReason === `没能开工：${noReplyLine}` && theirs?.nextActor === 'being');
    const read = await readBack(mine.item_id);
    printRead(beingTitle, read);
    const start = read.find(event => event.type === 'run_failed_to_start');
    check(`第 9、5 条 · 没能开工那一条是系统记的，结构字段 failure=${JSON.stringify(start?.failure)}：${flat(start?.detail).slice(0, 90)}`,
      start?.failure?.kind === 'executor_no_reply' && start?.actor?.kind === 'system' && start?.source === 'external_receipt' && flat(start?.detail).startsWith(`${noReplyLine}。`));

    // 两张卡：人派的在首页的「等你」里，Being 派的不在；「全部」里两张都在，颜色不同。
    await openWork();
    await view('该我动');
    await page.waitForTimeout(1200);
    await show(yoursTitle);
    await shot('61-silent-mine', '首页 ·「等你」：人派的那张在，Being 派的那张不在');
    check('第 1 条 · 首页的「等你」里有人派的那张，没有 Being 派的那张', await rowOf(yoursTitle).count() === 1 && await rowOf(beingTitle).count() === 0);
    await view('全部');
    await page.waitForTimeout(1200);
    await show(yoursTitle, beingTitle);
    await shot('62-silent-all', '看板 · 全部：两张没能开工的卡，颜色不同');
    const yoursLines = await under(yoursTitle), theirsLines = await under(beingTitle);
    check(`第 9 条 · 人派的那张卡上：${yoursLines.join(' ｜ ')}`, yoursLines.length === 1 && yoursLines[0] === `没能开工：${noReplyLine}`);
    check(`第 9 条 · Being 派的那张卡上：${theirsLines.join(' ｜ ')}`, theirsLines.length === 1 && theirsLines[0] === `没能开工：${noReplyLine}`);
    const a = await paint(yoursTitle), b = await paint(beingTitle);
    note(`人派的那张：状态词「${a.word}」，那一行的颜色 ${a.color}，左边 ${a.edge}，data-yours=${a.yours} data-stalled=${a.stalled}`);
    note(`Being 派的那张：状态词「${b.word}」，那一行的颜色 ${b.color}，左边 ${b.edge}，data-yours=${b.yours} data-stalled=${b.stalled}`);
    check(`第 1 条 · 两张卡那一行字的颜色不同（人派的 ${a.color}，Being 派的 ${b.color}），Being 派的左边是一条虚线（${b.edge}）`, a.color !== b.color && b.stalled && !a.stalled && a.yours && !b.yours && b.edge.includes('repeating-linear-gradient') && !a.edge.includes('repeating-linear-gradient'));
    check(`第 1 条 · 状态词没有加新的：两张都是「${a.word}」「${b.word}」，在六个词里`, a.word === '排队中' && b.word === '排队中' && stateWords.includes(a.word));
    await part(rowOf(yoursTitle), '63-silent-card-yours', '人派的那张卡（「详细」折着）');
    await part(rowOf(beingTitle), '64-silent-card-being', 'Being 派的那张卡：另一种颜色（「详细」折着）');
    const fold = await foldOf(beingTitle);
    await rowOf(beingTitle).locator('details > summary').click();
    await page.waitForTimeout(300);
    await part(rowOf(beingTitle), '65-silent-card-being-open', 'Being 派的那张卡：点开「详细」，客户端自己的话，不带引号');
    check(`第 9、2 条 · 「详细」里是客户端自己看到的，不带引号：${fold.text}`, fold.there && fold.as === 'span' && fold.quotes === 0 && fold.text === '等了 30 秒，执行器没有回这一句：turn/start');
    check('第 9 条 · 看板整页（折着的也算）没有「连不上执行器」', !(await everyWord()).includes(unreachable));
    await openTask(beingTitle);
    const { shown } = await caughtUp(mine.item_id);
    await toTop();
    await shot('66-silent-detail', 'Being 派的那件：详情，标题下面那一行是另一种颜色');
    printUpdates(shown);
    const lines = await headLines();
    const tone = await head().locator('p').first().evaluate(node => ({ color: getComputedStyle(node).color, stalled: node.hasAttribute('data-stalled') }));
    check(`第 9、1 条 · 详情标题下面：${lines[0]}（颜色 ${tone.color}）`, lines[0] === `没能开工：${noReplyLine}` && tone.stalled && tone.color === b.color);
    const startRow = shown.find(row => /没能开始执行/.test(row.said));
    check(`第 5 条 · 动态里没能开工那一条的说话人是系统：${startRow?.said} ｜ 来源「${startRow?.meta.split(' ')[0]}」`, startRow?.said === `系统：没能开始执行：${beingTitle}` && startRow?.meta.split(' ')[0] === '系统记下的');
    check('第 9 条 · 详情整页（折着的也算）没有「连不上执行器」', !(await everyWord()).includes(unreachable));
  }

  if (scenes.includes('down')) {
    note('\n══ 第 2、1 条 · Codex 真的起不来：「连不上执行器」，「详细」里用界面名、不带引号 ══');
    const title = '跑一遍冒烟测试';
    const smoke = await step('smoke', 'note', { title, checks: ['全部用例通过'], projectId: await beingProject() });
    // 把替身停掉，并让它再也起不来：客户端自己去连，连不上。
    await writeFile(codexDown, '');
    await sleep(6000);
    const { all, ready } = await executors();
    note(`替身停掉以后，设置里的执行器：${all.join(' | ')}`);
    check(`替身停掉以后，界面上「Codex」不在能派的里面了（可执行的：${ready.join('、') || '没有'}）`, !ready.includes('Codex'));
    const refused = await step('smoke-go', 'dispatch', { item_id: smoke.item_id, executor: 'codex', touches: [], touches_reason: '只在本机跑测试' });
    const words = 'Codex 现在连不上，这次没有开工。';
    check(`第 2 条 · Being 派给 Codex 没派成，回包的话：${refused.error?.message}`, refused.ok === false && refused.error?.message === words && !/换一个|所选执行器/.test(JSON.stringify(refused)));
    check(`第 2 条 · 回包的错误码 ${refused.error?.code}，retryable=${refused.retryable}，next_action=${refused.next_action}`, refused.error?.code === 'executor_unreachable' && refused.retryable === true && refused.next_action === '过一会儿再派一次');
    const read = await readBack(smoke.item_id);
    printRead(title, read);
    const failedStart = read.find(event => event.type === 'run_failed_to_start');
    check(`第 2、5 条 · 没能开工那一条是系统记的，failure.kind=${failedStart?.failure?.kind}：${flat(failedStart?.detail).slice(0, 80)}`,
      failedStart?.failure?.kind === 'executor_unreachable' && failedStart?.actor?.kind === 'system' && flat(failedStart?.detail).startsWith(`${unreachableLine}。${words}`));
    const item = await boardItem(title);
    check(`第 2 条 · Being 的看板上这件：${item?.label} ｜ ${item?.stateReason}`, item?.label === '排队中' && item?.stateReason === `没能开工：${unreachableLine}`);

    // 人点的那张：silent 留下的那件是人的。人在它的详情里点「开始执行」，这回 Codex 是起不来。
    let pressed = false;
    if (scenes.includes('silent')) {
      await openTask(yoursTitle, '该我动');
      const start = page.locator('article[aria-labelledby="work-task-title"]').getByRole('button', { name: '开始执行', exact: true });
      check('人的那件（上一段留下的）详情里有「开始执行」', await start.count() === 1 && await start.isEnabled());
      await start.click();
      await until(async () => (await boardItem(yoursTitle))?.stateReason === `没能开工：${unreachableLine}`, '人点的这一次也没能开工', 60_000, 1000).catch(error => note(String(error.message)));
      await page.waitForTimeout(1500);
      await shot('70-down-after-press', '人点了「开始执行」、Codex 起不来以后的详情');
      const mine = await boardItem(yoursTitle);
      const starts = (await readBack(mine?.item_id)).filter(event => event.type === 'run_failed_to_start');
      pressed = mine?.stateReason === `没能开工：${unreachableLine}`;
      check(`第 9 条 · 同一件任务，上一次是没回话、这一次是连不上：${mine?.stateReason} ｜ 两次没能开工的 failure.kind=${starts.map(event => event.failure?.kind).join('、')}`,
        pressed && starts.length === 2 && starts[0].failure?.kind === 'executor_no_reply' && starts[1].failure?.kind === 'executor_unreachable');
    }
    await openWork();
    await view('该我动');
    await page.waitForTimeout(1200);
    if (pressed) await show(yoursTitle);
    await shot('71-down-mine', '首页 ·「等你」：人点的那张在，Being 派的两张不在');
    check(`第 1 条 · 首页的「等你」里没有 Being 派的那张「${title}」${pressed ? '，有人点的那张' : ''}`, await rowOf(title).count() === 0 && (!pressed || await rowOf(yoursTitle).count() === 1));
    await view('全部');
    await rowOf(title).waitFor();
    await page.waitForTimeout(1200);
    await show(...(pressed ? [yoursTitle] : []), title);
    await shot('72-down-all', '看板 · 全部：起不来以后的几张卡');
    const cardLines = await under(title);
    check(`第 2 条 · Being 派的那张卡上：${cardLines.join(' ｜ ')}`, cardLines.length === 1 && cardLines[0] === `没能开工：${unreachableLine}`);
    const b = await paint(title);
    note(`Being 派的那张：状态词「${b.word}」，那一行的颜色 ${b.color}，左边 ${b.edge}，data-yours=${b.yours} data-stalled=${b.stalled}`);
    check(`第 1 条 · Being 派的那张带着颜色标记，状态词还是六个里的「${b.word}」`, b.stalled && !b.yours && b.edge.includes('repeating-linear-gradient') && stateWords.includes(b.word));
    if (pressed) {
      const a = await paint(yoursTitle);
      note(`人点的那张：状态词「${a.word}」，那一行的颜色 ${a.color}，左边 ${a.edge}，data-yours=${a.yours} data-stalled=${a.stalled}`);
      check(`第 1 条 · 人点的那张和 Being 派的那张，同一句话、颜色不同（${a.color} / ${b.color}）`, (await under(yoursTitle))[0] === cardLines[0] && a.color !== b.color && a.yours && !a.stalled);
      const mineFold = await foldOf(yoursTitle);
      note(`人点的那张「详细」里（客户端自己看到的，${mineFold.as === 'q' ? '引文' : '不带引号'}）：${mineFold.text}`);
      check('第 2 条 · 人点的那张「详细」里也不带引号', mineFold.there && mineFold.as === 'span' && mineFold.quotes === 0);
      await part(rowOf(yoursTitle), '73-down-card-yours', '人点的那张卡');
    }
    await part(rowOf(title), '74-down-card-being', 'Being 派的那张卡：另一种颜色（「详细」折着）');
    const fold = await foldOf(title);
    await rowOf(title).locator('details > summary').click();
    await page.waitForTimeout(300);
    await part(rowOf(title), '75-down-card-being-open', 'Being 派的那张卡：点开「详细」');
    check(`第 2 条 · 「详细」里的话：${fold.text}（${fold.as === 'q' ? '引文' : '不带引号'}）`, fold.there && fold.as === 'span' && fold.quotes === 0 && fold.text === words);
    check('第 2 条 · 这张卡上没有「所选执行器」「换一个」，也没有小写的 codex', !/所选执行器|换一个|\bcodex\b/.test(await rowOf(title).evaluate(card => card.textContent)));
    await openTask(title);
    const { shown } = await caughtUp(smoke.item_id);
    await toTop();
    await shot('76-down-detail', 'Being 派的那件：详情');
    await part(section('events'), '77-down-updates', 'Being 派的那件：动态');
    printUpdates(shown);
    check(`第 2 条 · 详情标题下面：${(await headLines())[0]}`, (await headLines())[0] === `没能开工：${unreachableLine}`);
    check('第 9 条 · 这一页整页（折着的也算）没有「一直没回话」', !(await everyWord()).includes('一直没回话'));

    // 执行器回来：Being 照回包说的，过一会儿再派一次，就派出去了。
    await rm(codexDown);
    let again;
    await until(async () => { again = await task('dispatch', { item_id: smoke.item_id, executor: 'codex', touches: [], touches_reason: '只在本机跑测试' }); return again.ok; }, 'Codex 回来以后派得出去', 60_000, 4000).catch(error => note(String(error.message)));
    note(`执行器回来以后再派：${JSON.stringify(again).slice(0, 300)}`);
    check(`第 2 条 · 执行器回来以后，Being 再派一次就派出去了（${again?.label}）`, again?.ok === true);
    await until(async () => (await boardItem(title))?.stateReason !== '执行器正在做', '这一轮交回', 60_000, 1000).catch(error => note(String(error.message)));
    await openWork();
    await view('全部');
    await page.waitForTimeout(2500);
    const back = await under(title), after = await paint(title);
    await show(title);
    await shot('78-back-board', '执行器回来、再派一次以后的看板');
    check(`第 1 条 · 执行器回来以后，这张卡不再说「连不上执行器」，颜色标记也没有了：${back.join(' ｜ ')}`, back.length === 1 && !back[0].includes(unreachable) && !after.stalled && !after.edge.includes('repeating-linear-gradient'));
  }

  if (process.env.S7D_PAUSE) { note(`停在这里，窗口开着，调试口 ${debugPort}。建出 ${path.join(root, 'go')} 这个文件就继续。`); await until(() => existsSync(path.join(root, 'go')), '继续的信号', 3_600_000, 500); }
  await writeFile(path.join(output, 'replies.json'), JSON.stringify(replies, null, 2));
  check(`页面没有报错（${pageErrors.length} 条）${pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''}`, pageErrors.length === 0);
} catch (error) {
  failed = error;
  console.error(`\n中断：${error.stack || error}`);
  console.error(`\n客户端最后的输出：\n${clientLog.split('\n').slice(-25).join('\n')}`);
  // 中断时窗口上是什么样子。
  await page?.screenshot({ path: path.join(output, '99-interrupted.png') }).catch(() => {});
  await page?.evaluate(() => document.body.innerText).then(text => writeFile(path.join(output, '99-interrupted.txt'), text), () => {});
} finally {
  await stopClient();
  for (const socket of wss.clients) socket.terminate();
  wss.close(); heart.closeAllConnections();
  await new Promise(resolve => heart.close(resolve));
  await writeFile(path.join(output, 'said.json'), JSON.stringify(said, null, 2));
  await writeFile(path.join(output, 'chats.json'), JSON.stringify(chats, null, 2));
  await writeFile(path.join(output, 'callbacks.json'), JSON.stringify(callbacks, null, 2));
  await writeFile(path.join(output, 'client.log'), clientLog);
  await writeFile(path.join(output, 'codex-stand-in.json'), JSON.stringify(await codexState(), null, 2));
  await writeFile(path.join(output, 'shots.json'), JSON.stringify(shots.map(({ name, what }) => ({ file: `${name}.png`, what })), null, 2));
  // 收场：这一趟起的进程一个不留。
  await sleep(1000);
  let alive = leftover();
  for (const line of alive) { try { process.kill(Number(line.split(' ')[0]), 'SIGKILL'); } catch { /* 已经退了。 */ } }
  if (alive.length) { await sleep(1000); note(`收场时还活着、被这个脚本杀掉的进程：\n${alive.join('\n')}`); alive = leftover(); }
  check(`收场以后，这一趟起的进程一个不留（还活着的：${alive.length} 个）`, alive.length === 0);
  if (!process.env.S7D_KEEP) await rm(root, { recursive: true, force: true });
  else note(`留着现场：${root}`);
}
const bad = lines.filter(([, ok]) => !ok);
console.log(`\n${lines.length} 行对照，${bad.length} 行没过${failed ? '；中途中断' : ''}。`);
process.exit(failed || bad.length ? 1 : 0);
