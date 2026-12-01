// S7c：「连不上执行器」改由主进程标记、句库补完以后，在真的客户端窗口里看一遍，截图并把图上的字另存一份。起法照 scripts/s7b-real-window.mjs。
//
// 看的是 SPEC-S7c 第 2 节点名的四样，外加第 1 条的反例：
//   sample ：样例任务「给订单库加每晚自动备份」那张卡（样例数据没换）。卡上写「上一轮失败：连不上数据库…」，哪里都没有「连不上执行器」。
//            （S7c 时原话全文还另折在「详细」里；S7d 第 3 条起，全文和首句一样的不再折。）
//            客户端只在读不到任务服务时才显示样例。脚本在页面里把去任务服务的请求挡掉、重载一次，换出样例那一面；看完再放开。
//   ask    ：Being 停下来问一句的任务。动态写「停下来问你：<问题首句>」，不写「放下了，没做完」；真放回的那件才写。
//   codex  ：Codex 做完的动态。「完成」「成果就绪」的说话人是 Codex，来源还是「做的人自己说的」；「交给 Codex 去做」（S7d 第 8 条改过的句子）。
//   session：Codex 交回一句带 ETIMEDOUT 的失败（真任务，不是样例）。卡上照引原话；会话页上的按钮叫「再执行一轮」。
//   down   ：反例。执行器真的起不来，Being 派给它的那件，卡上写「连不上执行器」；执行器回来以后这句话消失。
//
// 起的东西：
//   - 客户端：这个仓库的主进程、预加载和界面，用 electron-forge start 起（没有打成 .app），在前台起，脚本结束前自己收掉。
//   - 门户：客户端自己起的 resources/heart-portal。
//   - Heart：这里的一个替身，只转发「Being 说的 @task / @work …」并收回调。它不跑模型。真的 Heart 没有连。
//   - Codex：**替身**，scripts/s7c-codex-stand-in.mjs。临时 HOME 里真的 Codex 没有登录，做不完一件事，也不该借凭据让它做完。
//     客户端这头是真的：真的 CodexAdapter 经 TOWN_CODEX_CLI 找到这个替身，按 `codex app-server` 的 JSON-RPC 和它说话。
//     替身收下一轮，约一秒半后交回：指令里有「订单库」的交回失败（原话 `连不上数据库：connect ETIMEDOUT 10.0.3.12:5432`），别的交回完成。
//     它的目录里有 down 这个文件时一起来就退：用来演「执行器起不来」。
//
// 退出码：每一行对照都过才是 0。
//
// 用法（HOME 必须是临时目录，脚本自己会查）：
//   HOME=$(mktemp -d) node scripts/s7c-real-window.mjs [场景…]
// 场景：sample、ask、codex、session、down。不写就都跑。session 要先有 codex 之后的界面状态，单跑也可以。
// 截图和每张图上的字放在 test-results/s7c/。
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

const scenes = process.argv.slice(2).length ? process.argv.slice(2) : ['sample', 'ask', 'codex', 'session', 'down'];
const realHome = os.userInfo().homedir;
if (os.homedir() === realHome) { console.error('HOME 指着真实的家目录。这个脚本只在临时 HOME 下跑：HOME=$(mktemp -d) node scripts/s7c-real-window.mjs'); process.exit(2); }
if (process.env.CODEX_HOME) { console.error('CODEX_HOME 设着。这个脚本不碰任何真实的 Codex 目录：去掉它再跑。'); process.exit(2); }
const binary = path.resolve('resources/heart-portal');
if (!existsSync(binary)) { console.error(`没有 ${binary}：先跑 npm run build:portal`); process.exit(2); }
if (!existsSync('desktop/generated')) { console.error('没有 desktop/generated：先跑 npm run prepare:desktop'); process.exit(2); }
// D1 起说明书开头不再是「只用 @task 加 JSON。」。第一句从 work-task.ts 读出来比，不手抄。
const taskManualFirst = /export const taskManual = `([^。]*。)/.exec(await readFile(path.resolve('desktop/shared/work-task.ts'), 'utf8'))?.[1];
if (!taskManualFirst) throw new Error('work-task.ts 里读不出 taskManual 的第一句');

const output = path.resolve('test-results/s7c');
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

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's7c-window-')));
const profile = path.join(root, 'profile'), workspace = path.join(root, 'workspace');
await mkdir(workspace, { recursive: true });
const being = 'fixture', token = 's7c-window-fixture';

// ── Codex 的替身 ──
// 客户端找 Codex 时第一个看的是 TOWN_CODEX_CLI。给它一个壳，壳里用跑这个脚本的同一个 node 起替身。
const codexDir = path.join(root, 'codex-stand-in'), codexBinary = path.join(codexDir, 'codex'), codexDown = path.join(codexDir, 'down');
await mkdir(codexDir, { recursive: true });
await writeFile(codexBinary, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('scripts/s7c-codex-stand-in.mjs')}" "$@"\n`);
await chmod(codexBinary, 0o755);
const codexState = async () => JSON.parse(await readFile(path.join(codexDir, 'state.json'), 'utf8').catch(() => '{"threads":[]}'));

// ── Heart 的替身 ──
const callbacks = [], pending = new Map();
let relay, nextId = 0;
const heart = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const url = new URL(request.url, 'http://heart');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname.endsWith('/api/callback')) { callbacks.push(JSON.parse(raw)); return json({}, 202); }
  if (url.pathname.endsWith('/api/status')) return json({ being_name: 'Air', description: 'S7c 的替身 Heart，不跑模型。' });
  if (url.pathname.endsWith('/health')) return json({ status: 'ok', commit: 's7c' });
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
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`门户 60 秒没有回：${method} ${JSON.stringify(params).slice(0, 120)}`)); }, 60_000);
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
/** 这一片里不该再出现的写法（SPEC-S7c 第 2 节）。 */
const retired = ['门槛', '闸消息', '进入等待：', '结束等待：', '负责人改为 你', '右边的「待认领」', '再执行一次'];
const hasRetired = text => retired.filter(word => text.includes(word));
const unreachable = '连不上执行器';
const backupError = '连不上数据库：connect ETIMEDOUT 10.0.3.12:5432';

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
  const flat = text => text.replace(/\s+/g, ' ').trim();
  const tight = text => (text || '').replace(/\s+/g, ' ').trim();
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
    // 不在 Work 里就从侧栏进。
    if (!await shell.isVisible()) await page.getByRole('button', { name: 'Work · 工作', exact: true }).click();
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
  /** 动态里的每一条：谁说的什么、下面那句、来源、读没读。 */
  const updates = async () => {
    const folded = section('events').locator('xpath=ancestor::details[not(@open)]').first();
    if (await folded.count()) await folded.locator(':scope > summary').click();
    return page.locator('section[data-section="events"] ol > li').evaluateAll(rows => rows.map(row => {
    const lines = [...row.querySelectorAll(':scope > div > p')].map(p => p.innerText.replace(/\s+/g, ' ').trim());
    return { said: lines[0], detail: lines.slice(1, -1).join(' / '), meta: lines.at(-1), folded: row.querySelector(':scope > div details q, :scope > div details span')?.textContent || '', unread: row.hasAttribute('data-unread') };
    }));
  };
  /**
   * S7d 第 7 条：动态那一栏不再列两种只是把旁边那条再说一遍的更新（数据没删，Being 照样读得到）。这里照界面的 workTimeline 再写一遍，
   * 用来把页面和 Being 读到的对上：Being 问一句时紧跟在同一个问题的决定卡后面的「先停下，有件事要问你」；放回给别人接时，下一条就是同一个理由的「放回待认领」的那条。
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
  const printUpdates = rows => { for (const row of rows) note(`  · ${row.said}${row.detail ? ` ｜ ${row.detail}` : ''} ｜ ${row.meta}${row.folded ? ` ｜ 详细（折着）：${row.folded.slice(0, 80)}` : ''}`); };
  /** Being 经 @work events 读回一件任务的动态。回来的是任务服务存着的原样。 */
  const readBack = async workId => {
    const text = await say(`@work events ${JSON.stringify({ ...(workId ? { workId } : {}), limit: 200 })}`);
    try { return JSON.parse(text).events; } catch { throw new Error(`@work events 回来的不是 JSON：${text.slice(0, 300)}`); }
  };
  /** 页面上一条动态里的那句话：去掉前面的「谁：」。 */
  const sentence = row => row.said.slice(row.said.indexOf('：') + 1);
  /** 页面是隔一会儿去读一次任务服务的。等它上面这件任务的动态跟上，再把两边都拿回来：Being 读到的，和页面上的。 */
  const caughtUp = async workId => {
    const read = await readBack(workId);
    await until(async () => (await updates()).length >= listed(read).length, `页面上的动态跟上任务服务（${listed(read).length} 条）`, 30_000, 300).catch(error => note(String(error.message)));
    await page.waitForTimeout(300);
    return { read, shown: await updates() };
  };
  /** 页面上的动态和 Being 读回来的逐条对一遍：存下的句子就是显示的句子。 */
  const sameAsRead = (what, shown, read) => {
    note(`Being 经 @work events 读回「${what}」的 ${read.length} 条：`);
    for (const event of read) note(`  · [${event.source}] ${event.actor?.display || event.actor?.kind}：${event.title}${event.detail ? ` ｜ ${tight(event.detail).slice(0, 160)}` : ''}${event.failure ? ` ｜ failure=${JSON.stringify(event.failure)}` : ''}${event.outcome ? ` ｜ outcome=${event.outcome}` : ''}`);
    // S7d 第 7 条：页面不列的那一两条（见 listed）不在对照里；Being 读到的一条不少，下面那一行查的是它读到的全部。
    const rest = listed(read);
    const differ = shown.map((row, index) => [sentence(row), rest[index]?.title]).filter(([page, record]) => page !== record);
    check(`第 4 条 · 「${what}」：页面上的 ${shown.length} 条动态和 Being 读回来的 ${read.length} 条里页面列出的 ${rest.length} 条，句子逐条相同${differ.length ? `；不同的：${JSON.stringify(differ)}` : ''}`, shown.length === rest.length && shown.length > 0 && !differ.length);
    const old = hasRetired(read.map(event => `${event.title}\n${event.detail || ''}\n${event.actor?.display || ''}`).join('\n'));
    check(`第 4 条 · 「${what}」：Being 读回来的字里没有这一片要去掉的写法${old.length ? `；有：${old.join('、')}` : ''}`, !old.length);
    return read;
  };
  const sourceNames = { self_report: '做的人自己说的', verified: '核对过的', human_confirmed: '人确认的', external_receipt: '系统记下的' };
  /** 整页的字，折着没点开的也算。 */
  const everyWord = () => page.evaluate(() => document.body.textContent);
  const pageText = () => page.evaluate(() => document.body.innerText);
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
    await window.beings.save({ ...settings, ...input, portalName: 's7c-window', allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
  }, { connectionLink: `http://127.0.0.1:${heart.address().port}/${being}/?token=${token}`, workspace });

  // 页面每次载入时先看这个开关：开着就把去任务服务的请求挡掉，和任务服务读不到时一样。
  await page.addInitScript(() => {
    if (sessionStorage.getItem('s7c-task-service-off') !== '1') return;
    const real = window.fetch;
    window.fetch = (input, init) => /\/api\/(?:work|subagent)\b/.test(typeof input === 'string' ? input : input.url) ? Promise.reject(new TypeError('fetch failed')) : real(input, init);
  });
  const reload = async off => {
    await page.evaluate(value => value ? sessionStorage.setItem('s7c-task-service-off', '1') : sessionStorage.removeItem('s7c-task-service-off'), off);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.beings));
    await page.emulateMedia({ reducedMotion: 'reduce' });
  };

  if (scenes.includes('sample')) {
    note('\n══ 样例任务「给订单库加每晚自动备份」：读不到任务服务，任务页显示的是样例 ══');
    const title = '给订单库加每晚自动备份';
    await reload(true);
    await page.getByRole('button', { name: 'Work · 工作', exact: true }).click();
    await shell.waitFor();
    await until(async () => sampleShown(page), '展开「条提醒」以后看得到「现在显示的是样例任务，不是你的真实任务」', 30_000);
    check('任务页显示的是样例任务（页面去任务服务的请求被这个脚本挡掉了）', await sampleShown(page));
    await view('该我动');
    await rowOf(title).waitFor();
    await shot('10-sample-mine', '样例 · 首页「等你」：有「给订单库加每晚自动备份」那张卡');
    const card = rowOf(title);
    const cardLines = await under(title);
    await part(card, '11-sample-backup-card', '样例备份卡');
    // SPEC-UX4 7：行上是这句人话。原话全文不在首页这一行上，折在「全部」和详情的「详细」里。
    const plain = '上一轮失败：执行器太久没有回话';
    check(`第 1 条 · 样例备份卡标题下面那一行：${cardLines.join(' ｜ ')}`, cardLines.length === 1 && cardLines[0] === plain);
    check('第 1 条 · 那一行以「上一轮失败：执行器太久没有回话」开头，首页这一行不引原话', (cardLines[0] || '').startsWith(plain) && !(await card.innerText()).includes(backupError));
    check('第 1 条 · 首页这一行没有「详细」', await card.locator('details').count() === 0 && await card.locator('q').count() === 0);
    // 哪里都没有「连不上执行器」：首页（「正在做」里能点开的都点开）、「全部」、这件任务的详情，折着没点开的字也算。
    const seen = [];
    for (const [name, at] of [['首页', '在做'], ['全部', '全部']]) {
      await view(at);
      await page.waitForTimeout(400);
      const words = await everyWord();
      seen.push([name, words.includes(unreachable), words.includes('连不上数据库')]);
    }
    await shot('13-sample-all', '样例 · 全部');
    const quoted = flat(await rowOf(title).locator('details q').evaluate(node => node.textContent || ''));
    await rowOf(title).getByRole('button').first().click();
    await page.locator('#work-task-title').filter({ hasText: title }).waitFor();
    await page.waitForTimeout(500);
    await shot('14-sample-backup-detail', '样例备份任务的详情');
    const detailLines = await headLines();
    const detailWords = await everyWord();
    seen.push(['详情', detailWords.includes(unreachable), detailWords.includes('连不上数据库')]);
    const detailQuote = flat(await head().locator('details q').evaluate(node => node.textContent || ''));
    check(`第 1 条 · 详情标题下面也是这一句：${detailLines[0]}；详细里：${detailQuote}`, detailLines[0] === '上一轮失败：执行器太久没有回话。可以再执行一轮；连着两次就看看执行器日志' && detailQuote === backupError);
    const sampleUpdates = await updates();
    await part(section('events'), '15-sample-backup-updates', '样例备份任务的动态');
    printUpdates(sampleUpdates);
    await part(section('history'), '16-sample-backup-rounds', '样例备份任务：这一路做过什么');
    check(`第 1 条 · 首页、「全部」和详情里，整页的字（折着的也算）都没有「连不上执行器」：${seen.map(([name, bad]) => `${name}${bad ? '有' : '无'}`).join('、')}`, seen.every(([, bad]) => !bad));
    const where = seen.filter(([, , has]) => has).map(([name]) => name).join('、');
    check(`第 1 条 · 「连不上数据库」在：${where}；「全部」的详细里是原话全文`, where === '全部、详情' && seen[0][2] === false && quoted === backupError);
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
  check(`经这个客户端自己起的门户发 @task help，回来的是任务说明书（${[...manual].length} 个字，开头：${manual.slice(0, 24)}）`, manual.startsWith(taskManualFirst) && manual.includes('@task board'));
  sceneId = JSON.parse(await readFile(path.join(profile, 'chat-scene.json'), 'utf8')).scene_id;
  // 任务页从样例换成真实任务。
  if (!await shell.isVisible()) await page.getByRole('button', { name: 'Work · 工作', exact: true }).click();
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

  if (scenes.includes('ask')) {
    note('\n══ Being 停下来问一句：写的是「停下来问你」，不是「放下了，没做完」 ══');
    await step('here', 'here');
    const title = '给报名的人发确认邮件', question = '确认邮件用哪个发件人？两个邮箱都能发。';
    const mail = await step('mail', 'note', { title, checks: ['每个报名的人都收到一封'] });
    await step('mail-go', 'dispatch', { item_id: mail.item_id, executor: 'self', touches: [], touches_reason: '先只写草稿，不发出去' });
    const asked = await step('mail-ask', 'end', { item_id: mail.item_id, outcome: 'ask', question, options: [
      { label: '活动组的公共邮箱', consequence: '回信大家都看得到' }, { label: '我自己的邮箱', consequence: '回信只到我这里' }], reason: '两个邮箱都能发' });
    check(`第 2 条 · Being 停下来问，任务服务收下了（${asked.label}）`, asked.ok && asked.label === '等你');
    await openTask(title, '该我动');
    const { read, shown } = await caughtUp(mail.item_id);
    await shot('20-ask-detail', '停下来问一句的那件：详情');
    await part(section('events'), '21-ask-updates', '停下来问一句的那件：动态');
    printUpdates(shown);
    const stopped = shown.find(row => /停下来问你/.test(row.said));
    check(`第 2 条 · 动态里这一轮的收尾写的是：${stopped?.said}`, stopped?.said === '系统：停下来问你：确认邮件用哪个发件人？');
    check('第 2 条 · 这一页整页（折着的也算）没有「放下了」', !(await everyWord()).includes('放下了'));
    const ended = read.find(event => event.type === 'run_finished');
    check(`第 2 条 · Being 读到的那一条：「${ended?.title}」，结构字段 outcome=${ended?.outcome}`, ended?.title === '停下来问你：确认邮件用哪个发件人？' && ended?.outcome === 'ask');
    const history = section('history');
    const round = flat(await history.locator('[data-testid="work-rounds"] > details').first().locator('> summary').innerText());
    await part(history, '22-ask-rounds', '停下来问一句的那件：这一路做过什么');
    check(`第 2 条 · 「这一路做过什么」里第 1 轮那一行：${round}`, round.startsWith('第 1 轮') && round.endsWith('停下来问你'));
    sameAsRead(title, shown, read);

    // 对照：真放回的那一件，才写「放下了，没做完」。
    const photos = await step('photos', 'note', { title: '整理上次活动的照片', checks: ['挑出 20 张能公开的'] });
    await step('photos-go', 'dispatch', { item_id: photos.item_id, executor: 'self', touches: [], touches_reason: '只在本机挑照片' });
    await step('photos-drop', 'end', { item_id: photos.item_id, outcome: 'drop', handoff: 'any', reason: '这件要有相册权限的人来接' });
    await openTask('整理上次活动的照片', '待认领');
    const { read: putRead, shown: put } = await caughtUp(photos.item_id);
    await shot('23-putback-detail', '真放回的那件：详情');
    await part(section('events'), '24-putback-updates', '真放回的那件：动态');
    printUpdates(put);
    check('第 2 条 · 真放回的那件，这一轮的收尾写的是「系统：执行结束：放下了，没做完」', put.some(row => row.said === '系统：执行结束：放下了，没做完'));
    check(`第 2 条 · Being 读到的那一条 outcome=${putRead.find(event => event.type === 'run_finished')?.outcome}`, putRead.find(event => event.type === 'run_finished')?.outcome === 'putback');
    check('第 4 条 · 放回待认领那一条写的是「Being：放回待认领，等人来接」', put.some(row => row.said === 'Being：放回待认领，等人来接'));
    sameAsRead('整理上次活动的照片', put, putRead);
    // 第 6 条：没人负责的这件，卡片和详情上怎么说去认领。
    const putHead = await headLines();
    check(`第 6 条 · 详情标题下面：${putHead.join(' ｜ ')}`, putHead.some(line => line === '交出来等人接：这件要有相册权限的人来接。还没有人负责。点「接手」自己来，或在「更多」里点「交给别人」。'));
    await openWork();
    await view('待认领');
    await page.waitForTimeout(600);
    const unclaimed = await under('整理上次活动的照片');
    await shot('25-unclaimed-board', '首页 ·「正在做」：放回的那件，那一行说还没有人负责');
    await part(rowOf('整理上次活动的照片'), '26-unclaimed-card', '待认领的那张卡');
    check(`第 6 条 · 卡上那一行：${unclaimed.join(' ｜ ')}`, unclaimed.length === 1 && unclaimed[0] === '交出来等人接：这件要有相册权限的人来接。还没有人负责，打开它交给自己或别人');
    check('第 6 条 · 这一页上没有「点右边的」「点上面的」', !/点(右边|上面)的/.test(await pageText()));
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
    await shot(name, `「${title}」：执行器交回以后的看板`);
    return last;
  };
  const boardItem = async title => (await task('board', { view: 'all' })).items?.find(item => item.title === title);

  if (scenes.includes('codex') || scenes.includes('session') || scenes.includes('down')) {
    const { all, ready } = await executors();
    note(`设置里的执行器：${all.join(' | ')}`);
    check(`界面上「Codex」能派（可执行的：${ready.join('、') || '没有'}）`, ready.includes('Codex'));
  }

  if (scenes.includes('codex')) {
    note('\n══ Codex 做完：「完成」「成果就绪」是 Codex 说的 ══');
    const title = '写一个 hello.txt';
    const last = await dispatch(`让 Codex ${title}（单独开一个空目录做），做到 hello.txt 里只有 hello 这一个词`, title, '30-codex-done-board');
    const threads = (await codexState()).threads;
    check(`这一轮是替身 Codex 收下并交回的（替身那头有 ${threads.length} 个会话，最后一轮 ${threads.at(-1)?.turns.at(-1)?.status}）`, threads.length === 1 && threads[0].turns.at(-1)?.status === 'completed');
    check(`Codex 交回以后，任务行上的状态词不是「在做」了：${last.split(' ')[0]}`, !!last && last.split(' ')[0] !== '在做');
    await rowOf(title).getByRole('button').first().click();
    await page.locator('#work-task-title').waitFor();
    await page.waitForTimeout(1000);
    const item = await boardItem(title);
    assert.ok(item?.item_id, 'Being 的看板里没有这件任务');
    const { read, shown } = await caughtUp(item.item_id);
    await shot('31-codex-done-detail', 'Codex 做完的那件：详情');
    await part(section('events'), '32-codex-done-updates', 'Codex 做完的那件：动态');
    printUpdates(shown);
    const done = shown.find(row => /执行结束/.test(row.said)), ready = shown.find(row => /成果就绪/.test(row.said));
    check(`第 3 条 · 「完成」那一条的说话人是 Codex：${done?.said} ｜ 来源「${done?.meta.split(' ')[0]}」`, done?.said === 'Codex：执行结束：完成' && done?.meta.split(' ')[0] === '做的人自己说的');
    check(`第 3 条 · 「成果就绪」那一条的说话人是 Codex：${ready?.said} ｜ 来源「${ready?.meta.split(' ')[0]}」`, /^Codex：成果就绪：第 1 版/.test(ready?.said || '') && ready?.meta.split(' ')[0] === '做的人自己说的');
    const own = read.filter(event => event.type === 'run_finished' || event.type === 'delivery_ready');
    check(`第 3 条 · Being 读到的这两条，说话人字段是 ${own.map(event => `${event.actor?.kind}/${event.actor?.id}/${event.actor?.display}`).join('、')}，来源 ${own.map(event => event.source).join('、')}`,
      own.length === 2 && own.every(event => event.actor?.kind === 'system' && event.actor?.id === 'codex' && event.actor?.display === 'Codex' && event.source === 'self_report'));
    const started = shown.find(row => /开始执行/.test(row.said));
    check(`第 3 条 · 系统自己记的那一条没变：${started?.said} ｜ 来源「${started?.meta.split(' ')[0]}」`, started?.said === '系统：开始执行：Codex' && started?.meta.split(' ')[0] === '系统记下的');
    // S7d 第 8 条：这一条的句子从「你交给 Codex 去做」改成「交给 Codex 去做」（前面的「你：」是说话人），下面那句「派给 Codex 执行，我负责」不再写。
    const owner = shown.find(row => /交给 Codex 去做/.test(row.said));
    check(`第 4 条 · 自己派给执行器的那一条：${owner?.said} ｜ 下面那句：${owner?.detail || '（没有）'}`, owner?.said === '你：交给 Codex 去做' && owner?.detail === '');
    check('第 4 条 · 这一页整页（折着的也算）没有「负责人改为」', !(await everyWord()).includes('负责人改为'));
    check('第 3 条 · 页面上每一条的来源标签，和 Being 读到的来源是同一个', shown.every((row, index) => row.meta.split(' ')[0] === sourceNames[listed(read)[index]?.source]));
    sameAsRead(title, shown, read);
  }

  if (scenes.includes('session')) {
    note('\n══ Codex 交回一句带 ETIMEDOUT 的失败：照引原话；会话页的按钮叫「再执行一轮」 ══');
    const title = '给订单库加每晚自动备份';
    const last = await dispatch(`让 Codex ${title}（单独开一个空目录做），做到每晚 2 点自动备份一次`, title, '40-failed-board');
    check(`替身 Codex 交回的是失败：任务行 ${last.slice(0, 60)}`, last.split(' ')[0] === '等你');
    const cardLines = await under(title);
    await part(rowOf(title), '41-failed-card', '真任务里的同一句报错：卡片');
    check(`第 1 条 · 真任务的卡上那一行：${cardLines.join(' ｜ ')}`, cardLines.length === 1 && cardLines[0] === '上一轮失败：执行器太久没有回话');
    check('第 1 条 · 看板整页（折着的也算）没有「连不上执行器」', !(await everyWord()).includes(unreachable));
    await rowOf(title).getByRole('button').first().click();
    await page.locator('#work-task-title').waitFor();
    await page.waitForTimeout(1000);
    const item = await boardItem(title);
    assert.ok(item?.item_id, 'Being 的看板里没有这件任务');
    const { read, shown } = await caughtUp(item.item_id);
    await shot('42-failed-detail', '真任务里的同一句报错：详情');
    printUpdates(shown);
    const ended = read.find(event => event.type === 'run_finished');
    check(`第 1 条 · Being 读到的执行结束那一条：${ended?.title} ｜ ${ended?.detail}；结构字段 failure=${JSON.stringify(ended?.failure)}`, ended?.detail === backupError && ended?.failure === undefined && read.every(event => event.failure === undefined));
    check(`第 1 条 · Being 的看板上这件的理由：${item.stateReason}`, item.stateReason === `上一轮失败：${backupError}` && !JSON.stringify(item).includes(unreachable));
    check('第 1 条 · 详情整页（折着的也算）没有「连不上执行器」', !(await everyWord()).includes(unreachable));
    const detailButton = page.locator('article[aria-labelledby="work-task-title"]').getByRole('button', { name: '再执行一轮', exact: true });
    check('第 5 条 · 详情上的按钮叫「再执行一轮」', await detailButton.count() === 1);
    // 「这一路做过什么」里点开那一轮，再打开这次执行的对话：会话页。
    await openProcess();
    const round = section('history').locator('[data-testid="work-rounds"] > details').first();
    await round.locator('> summary').click();
    await page.waitForTimeout(300);
    await part(section('history'), '43-failed-round-open', '点开第 1 轮：原话就这一句（S7d 第 3 条：全文和首句一样，不再折「详细」）');
    const roundLines = (await round.locator('> p').allInnerTexts()).map(flat);
    const roundQuote = flat(await round.locator('details q').evaluate(node => node.textContent || ''));
    check(`第 1 条 · 第 1 轮点开以后：${roundLines.join(' ｜ ')}；详细里：${roundQuote}`, roundLines.includes('执行器太久没有回话。可以再执行一轮；连着两次就看看执行器日志') && roundQuote === backupError && !roundLines.some(line => line.includes(unreachable)));
    await round.getByRole('button', { name: '打开这次执行的对话', exact: true }).click();
    const again = page.getByRole('button', { name: /^再执行一/ });
    await again.first().waitFor();
    await page.waitForTimeout(800);
    const sessionText = await shot('44-session-page', '会话页：这一轮失败以后，输入框旁边的按钮');
    const names = (await again.allInnerTexts()).map(flat);
    await part(page.locator('form').filter({ has: again }).first(), '45-session-composer', '会话页的输入区：按钮本身');
    check(`第 5 条 · 会话页上那个按钮叫：${names.join('、')}`, names.length === 1 && names[0] === '再执行一轮');
    check('第 5 条 · 会话页整页没有「再执行一次」', !sessionText.includes('再执行一次') && !(await everyWord()).includes('再执行一次'));
    check('第 5 条 · 按钮能按（这一轮没做成）', await again.first().isEnabled());
    // 按下去：同一件任务再派一轮。替身还是交回同一句失败。
    await again.first().click();
    await until(async () => (await codexState()).threads.flatMap(thread => thread.turns).filter(turn => turn.status === 'failed').length === 2, '第 2 轮也交回了', 60_000, 500).catch(error => note(String(error.message)));
    await page.waitForTimeout(5000);
    await openTask(title);
    // 轮次是任务服务回写以后才出现在标题行上。截图那一帧已经是 2 轮时，这一行可能还停在 1 轮，等到字换过来再读。
    await head().getByText('已经跑了 2 轮').waitFor({ timeout: 30_000 }).catch(() => {});
    const rounds = flat(await head().innerText());
    await shot('46-failed-second-round', '在会话页点了「再执行一轮」以后的详情');
    check(`第 5 条 · 点了以后同一件任务跑了第 2 轮：${/已经跑了 \d+ 轮/.exec(rounds)?.[0]}`, /已经跑了 2 轮/.test(rounds));
  }

  if (scenes.includes('down')) {
    note('\n══ 反例：执行器真的起不来，卡上写「连不上执行器」 ══');
    const directory = path.join(root, '冒烟测试');
    const added = JSON.parse(await say(`@work add-project ${JSON.stringify({ directory, create: true, reason: '冒烟测试在这里跑' })}`));
    assert.ok(added.project?.id, `Being 登记的项目没有建出来：${JSON.stringify(added)}`);
    const title = '跑一遍冒烟测试';
    const smoke = await step('smoke', 'note', { title, checks: ['全部用例通过'], projectId: added.project.id });
    // 把替身停掉，并让它再也起不来：客户端自己去连，连不上。
    await writeFile(codexDown, '');
    await sleep(6000);
    const { all, ready } = await executors();
    note(`替身停掉以后，设置里的执行器：${all.join(' | ')}`);
    check(`替身停掉以后，界面上「Codex」不在能派的里面了（可执行的：${ready.join('、') || '没有'}）`, !ready.includes('Codex'));
    const refused = await step('smoke-go', 'dispatch', { item_id: smoke.item_id, executor: 'codex', touches: [], touches_reason: '只在本机跑测试' });
    check(`第 1 条 · Being 派给 Codex 没派成：${refused.error?.message}`, refused.ok === false);
    const read = await readBack(smoke.item_id);
    const failedStart = read.find(event => event.type === 'run_failed_to_start');
    note(`Being 读到的没能开工那一条：${failedStart?.title} ｜ ${failedStart?.detail}`);
    check(`第 1 条 · 那一条动态的结构字段 failure.kind=${failedStart?.failure?.kind}（主进程自己连执行器失败时打的标记）`, failedStart?.failure?.kind === 'executor_unreachable');
    const item = await boardItem(title);
    check(`第 1 条 · Being 的看板上这件：${item?.label} ｜ ${item?.stateReason}`, item?.label === '排队中' && item?.stateReason === '没能开工：连不上执行器，过一会儿再试一次');
    await openWork();
    await view('全部');
    await rowOf(title).waitFor();
    await page.waitForTimeout(1500);
    await shot('50-down-board', '执行器起不来以后的看板');
    const cardLines = await under(title);
    const card = rowOf(title);
    await part(card, '51-down-card', '执行器起不来的那张卡：「详细」折着');
    check(`第 1 条 · 反例的卡上那一行：${cardLines.join(' ｜ ')}`, cardLines.length === 1 && cardLines[0] === '没能开工：连不上执行器，过一会儿再试一次');
    check(`状态词还是六个里的一个：${flat(await card.innerText()).split(' ')[0]}`, ['等你', '等别人', '等你检查', '在做', '排队中', '已做完'].includes(flat(await card.innerText()).split(' ')[0]));
    // S7d 第 2 条：「详细」里是客户端自己的话，不是谁的原话，所以不带引号（span，不是 q）；那句话用界面名，不说「换一个」。
    const folded = card.locator('details');
    check('第 1 条 · 卡上有「详细」，折着', await folded.count() === 1 && !(await folded.locator('span').isVisible()));
    await folded.locator('summary').click();
    await page.waitForTimeout(300);
    const saw = flat(await folded.locator('span').innerText());
    await part(card, '52-down-card-open', '执行器起不来的那张卡：点开「详细」');
    check(`第 1 条 · 「详细」里是客户端自己看到的失败，不带引号：${saw}`, saw === 'Codex 现在连不上，这次没有开工。' && await card.locator('q').count() === 0);
    await openTask(title);
    const { shown } = await caughtUp(smoke.item_id);
    await shot('53-down-detail', '执行器起不来的那件：详情');
    await part(section('events'), '54-down-updates', '执行器起不来的那件：动态');
    printUpdates(shown);
    check(`第 1 条 · 详情标题下面：${(await headLines())[0]}`, (await headLines())[0] === '没能开工：连不上执行器，过一会儿再试一次');
    // 同一块看板上，执行器交回 ETIMEDOUT 的那一件还是照引原话。
    if (scenes.includes('session')) {
      await openWork();
      await view('全部');
      const other = await under('给订单库加每晚自动备份');
      const otherQuote = flat(await rowOf('给订单库加每晚自动备份').locator('details q').evaluate(node => node.textContent || ''));
      check(`第 1 条 · 同一块看板上，执行器交回 ETIMEDOUT 的那件还是：${other.join(' ｜ ')}；详细里：${otherQuote}`, other.length === 1 && other[0] === '上一轮失败：执行器太久没有回话' && otherQuote === backupError);
    }

    // 执行器回来：再派一次，这句话就没有了。
    await rm(codexDown);
    let again;
    await until(async () => { again = await task('dispatch', { item_id: smoke.item_id, executor: 'codex', touches: [], touches_reason: '只在本机跑测试' }); return again.ok; }, 'Codex 回来以后派得出去', 60_000, 4000).catch(error => note(String(error.message)));
    note(`执行器回来以后再派：${JSON.stringify(again).slice(0, 300)}`);
    check(`第 1 条 · 执行器回来以后，Being 再派就派出去了（${again?.label}）`, again?.ok === true);
    await until(async () => (await boardItem(title))?.stateReason !== '执行器正在做', '这一轮交回', 60_000, 1000).catch(error => note(String(error.message)));
    await openWork();
    await view('全部');
    await page.waitForTimeout(2500);
    const back = await under(title);
    await shot('55-back-board', '执行器回来、再派一次以后的看板');
    check(`第 1 条 · 执行器回来以后，这张卡不再说「连不上执行器」：${back.join(' ｜ ')}`, back.length === 1 && !back[0].includes(unreachable) && !(await rowOf(title).innerText()).includes(unreachable));
  }

  const spoken = hasRetired(JSON.stringify(said)), pushed = hasRetired(JSON.stringify(callbacks));
  check(`第 4 条 · 这一趟里 Being 读到的每一段回话（${said.length} 段）和门户推回 Heart 的每一次回调（${callbacks.length} 次）里，都没有这一片要去掉的写法${spoken.length || pushed.length ? `；有：${[...spoken, ...pushed].join('、')}` : ''}`, !spoken.length && !pushed.length);

  if (process.env.S7C_PAUSE) { note(`停在这里，窗口开着，调试口 ${debugPort}。建出 ${path.join(root, 'go')} 这个文件就继续。`); await until(() => existsSync(path.join(root, 'go')), '继续的信号', 3_600_000, 500); }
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
  if (!process.env.S7C_KEEP) await rm(root, { recursive: true, force: true });
  else note(`留着现场：${root}`);
}
const bad = lines.filter(([, ok]) => !ok);
console.log(`\n${lines.length} 行对照，${bad.length} 行没过${failed ? '；中途中断' : ''}。`);
process.exit(failed || bad.length ? 1 : 0);
