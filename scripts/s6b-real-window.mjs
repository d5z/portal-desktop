// S6b 第 3、4 节：真的客户端窗口 + 随包的门户二进制。
//
// 起的东西：
//   - 客户端：这个仓库的主进程、预加载和界面，用 electron-forge start 起（没有打成 .app）。
//   - 门户：客户端自己起的 resources/heart-portal，就是 npm run build:portal 放进去的那个。
//   - Heart：这里的一个替身。它只做三件事：答应中继握手、把「Being 说的 @task …」经中继发给门户、收门户推回来的回调。
//     它不跑模型，也不替任务服务做任何判断。真的 Heart 没有连。
//
// 退出码：每一行对照都过才是 0。执行器起来了、回报了、但回报的是报错（比如临时 HOME 里没有登录），也算没过，退出码是 1。
//
// 用法（HOME 必须是临时目录，脚本自己会查）：
//   HOME=$(mktemp -d) node scripts/s6b-real-window.mjs [场景…]
// 场景：board（看板、决定卡、待认领、规则与设置）、run（从界面派一件任务给执行器）、start（问题没人答，人自己点了开始）。不写就都跑。
// 截图和每张图上的字放在 test-results/s6b/。
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const scenes = process.argv.slice(2).length ? process.argv.slice(2) : ['board', 'run', 'start'];
const realHome = os.userInfo().homedir;
if (os.homedir() === realHome) { console.error('HOME 指着真实的家目录。这个脚本只在临时 HOME 下跑：HOME=$(mktemp -d) node scripts/s6b-real-window.mjs'); process.exit(2); }
const binary = path.resolve('resources/heart-portal');
if (!existsSync(binary)) { console.error(`没有 ${binary}：先跑 npm run build:portal`); process.exit(2); }
if (!existsSync('desktop/generated')) { console.error('没有 desktop/generated：先跑 npm run prepare:desktop'); process.exit(2); }

const output = path.resolve('test-results/s6b');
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

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's6b-window-')));
const profile = path.join(root, 'profile'), workspace = path.join(root, 'workspace');
await mkdir(workspace, { recursive: true });
const being = 'fixture', token = 's6b-window-fixture';

// ── Heart 的替身 ──
const callbacks = [], pending = new Map();
let relay, nextId = 0;
const heart = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const url = new URL(request.url, 'http://heart');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname.endsWith('/api/callback')) { callbacks.push(JSON.parse(raw)); return json({}, 202); }
  if (url.pathname.endsWith('/api/status')) return json({ being_name: 'Air', description: 'S6b 的替身 Heart，不跑模型。' });
  if (url.pathname.endsWith('/health')) return json({ status: 'ok', commit: 's6b' });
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
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`门户 20 秒没有回：${method} ${JSON.stringify(params).slice(0, 120)}`)); }, 20_000);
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

// ── 客户端 ──
const debugPort = 9300 + Math.floor(Math.random() * 500);
let client, browser, clientLog = '';
const stopClient = async () => {
  await browser?.close().catch(() => {});
  if (client && client.exitCode === null) {
    try { process.kill(-client.pid, 'SIGTERM'); } catch { /* 已经退了。 */ }
    await Promise.race([new Promise(resolve => client.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 8000))]);
    try { process.kill(-client.pid, 'SIGKILL'); } catch { /* 已经退了。 */ }
  }
};
let failed;
try {
  client = spawn('npx', ['electron-forge', 'start', '--', `--remote-debugging-port=${debugPort}`, '--use-mock-keychain'],
    { env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  client.stdout.on('data', chunk => { clientLog += chunk; });
  client.stderr.on('data', chunk => { clientLog += chunk; });
  await until(async () => (await fetch(`http://127.0.0.1:${debugPort}/json/version`).then(reply => reply.ok, () => false)), '客户端窗口起来', 120_000, 300);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  let page;
  await until(() => Boolean(page = browser.contexts().flatMap(context => context.pages()).find(candidate => /localhost|beings:/.test(candidate.url()))), '客户端的页面');
  page.setDefaultTimeout(15_000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.waitForFunction(() => Boolean(window.beings));
  await page.evaluate(async input => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, ...input, portalName: 's6b-window', allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
    await window.beings.startPortal();
  }, { connectionLink: `http://127.0.0.1:${heart.address().port}/${being}/?token=${token}`, workspace });
  const portal = async () => (await page.evaluate(() => window.beings.snapshot())).portal;
  await until(async () => (await portal()).phase === 'connected' && relay, '门户连上中继', 60_000);
  const portalPid = (await portal()).pid;
  const portalBinary = execFileSync('/bin/ps', ['-o', 'comm=', '-p', String(portalPid)], { encoding: 'utf8' }).trim();
  const sha = createHash('sha256').update(await readFile(binary)).digest('hex');
  check(`客户端起的门户进程（${portalPid}）就是 ${path.relative(process.cwd(), binary)}（sha256 ${sha}）`, await realpath(portalBinary) === await realpath(binary));
  const openFiles = execFileSync('/usr/sbin/lsof', ['-p', String(portalPid), '-Fn'], { encoding: 'utf8' }).split('\n').filter(line => line.startsWith('n/')).map(line => line.slice(1));
  check(`门户进程打开着的 ${openFiles.length} 个文件里，在 ${realHome}/.heart-portal 下的：${openFiles.filter(file => file.startsWith(`${realHome}/.heart-portal`)).length} 个`, !openFiles.some(file => file.startsWith(`${realHome}/.heart-portal`)));
  const manual = await say('@task help');
  check(`经这个客户端自己起的门户发 @task help，回来的是任务说明书（${[...manual].length} 个字，开头：${manual.slice(0, 24)}）`, manual.startsWith('只用 @task 加 JSON。') && manual.includes('@task board'));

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
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await shot('00-first-window', '连上以后的第一屏');

  sceneId = JSON.parse(await readFile(path.join(profile, 'chat-scene.json'), 'utf8')).scene_id;
  const openWork = async () => {
    const box = page.getByRole('textbox', { name: '一句话派任务', exact: true });
    if (!await page.getByRole('navigation', { name: '任务视图' }).isVisible()) await page.getByRole('button', { name: 'Work · 工作', exact: true }).click();
    const back = page.getByRole('button', { name: '回到任务', exact: true });
    if (await back.isVisible()) await back.click();
    if (!await box.isVisible()) await view('该我动');
    await box.waitFor();
  };
  const view = name => page.getByRole('navigation', { name: '任务视图' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();

  if (scenes.includes('board')) {
    note('\n══ 看板、决定卡、待认领 ══');
    const tomorrow = Date.now() + 24 * 3600_000;
    const replies = {};
    const step = async (name, verb, body) => { replies[name] = await task(verb, body); note(`@task ${verb} ${JSON.stringify(body)}\n  → ${JSON.stringify(replies[name]).slice(0, 600)}`); return replies[name]; };
    await step('here', 'here');
    const page1 = await step('page', 'note', { title: '做报名页', checks: ['手机上能填完', '提交后看得到「报名成功」'] });
    await step('page-go', 'dispatch', { item_id: page1.item_id, executor: 'self', touches: [], touches_reason: '只在本机改页面，不上线' });
    const mail = await step('mail', 'note', { title: '给报名的人发确认邮件', checks: ['每个报名的人都收到一封'] });
    await step('mail-go', 'dispatch', { item_id: mail.item_id, executor: 'self', touches: ['outward'] });
    const hall = await step('hall', 'note', { title: '订会场', checks: ['订到能坐 80 人的场地'] });
    await step('hall-go', 'dispatch', { item_id: hall.item_id, executor: 'self', touches: [], touches_reason: '先比价，不付钱' });
    await step('hall-ask', 'end', { item_id: hall.item_id, outcome: 'ask', question: '会场订哪一家？', options: [
      { label: '江边那家', consequence: '离地铁近，贵两千' }, { label: '园区里那家', consequence: '便宜，周末不开空调' }] });
    const list = await step('list', 'note', { title: '核对嘉宾名单', checks: ['名单上每个人都确认过来不来'] });
    await step('list-go', 'dispatch', { item_id: list.item_id, executor: 'self', touches: [], touches_reason: '只在表格里核对' });
    await step('list-check', 'end', { item_id: list.item_id, outcome: 'waiting', human_check: true, reason: '名单核完了，请你看一眼有没有漏的人' });
    const print = await step('print', 'note', { title: '等印刷厂回样张', checks: ['样张颜色和设计稿一致'] });
    await step('print-go', 'dispatch', { item_id: print.item_id, executor: 'self', touches: [], touches_reason: '只是等对方回样张' });
    await step('print-wait', 'end', { item_id: print.item_id, outcome: 'waiting', at: tomorrow, reason: '印刷厂说明天下午给样张' });
    const agenda = await step('agenda', 'note', { title: '写活动日程', checks: ['每个环节都有开始时间'] });
    await step('agenda-go', 'dispatch', { item_id: agenda.item_id, executor: 'self', touches: [], touches_reason: '只写文档' });
    await step('agenda-verify', 'verify', { item_id: agenda.item_id, check: 1, result: 'pass', evidence: 'sha256 9f2c…：日程.md 里六个环节都写了开始时间，exit 0' });
    await step('agenda-done', 'end', { item_id: agenda.item_id, outcome: 'done' });
    const photos = await step('photos', 'note', { title: '整理上次活动的照片', checks: ['挑出 20 张能公开的'] });
    await step('photos-go', 'dispatch', { item_id: photos.item_id, executor: 'self', touches: [], touches_reason: '只在本机挑照片' });
    await step('photos-drop', 'end', { item_id: photos.item_id, outcome: 'drop', reason: '先做急的，这件谁有空谁接' });
    // 一个项目，和它里面三件各碰到一类事的任务。目录在临时目录下，名字叫「活动报名」。
    const added = JSON.parse(await say(`@work add-project ${JSON.stringify({ directory: path.join(root, '活动报名'), create: true, reason: '活动报名的页面和素材都放这里' })}`));
    note(`@work add-project → ${JSON.stringify(added).slice(0, 400)}`);
    const projectId = added.project?.id;
    assert.ok(projectId, 'Being 登记的项目没有建出来');
    const inProject = async (name, title, checks, touches) => {
      const made = await step(name, 'note', { title, checks, projectId });
      await step(`${name}-go`, 'dispatch', { item_id: made.item_id, executor: 'self', touches });
      return made;
    };
    await inProject('domain', '买活动用的域名', ['域名能打开报名页'], ['spend']);
    await inProject('purge', '清掉去年的报名数据', ['去年的名单不再出现在后台'], ['irreversible']);
    await inProject('poster', '改市场部共享盘里的海报', ['海报上的日期是今年的'], ['others']);
    await inProject('notice', '在官网首页挂活动通知', ['首页第一屏看得到通知'], ['outward']);
    await step('board', 'board');
    await writeFile(path.join(output, 'board-replies.json'), JSON.stringify(replies, null, 2));

    await openWork();
    await shot('10-board-mine', '看板 · 该我动');
    for (const [file, name] of [['11-board-doing', '在做'], ['12-board-unclaimed-empty', '待认领（还没有东西时）'], ['13-board-all', '全部']]) {
      await view(name.split('（')[0]);
      await shot(file, `看板 · ${name}`);
    }
    const stateOptions = await page.getByRole('combobox', { name: '状态' }).locator('option').allTextContents();
    note(`「状态」筛选里的词：${stateOptions.join(' / ')}`);

    // 人从界面派一件没说谁负责的任务：它该出现在哪。
    const box = page.getByRole('textbox', { name: '一句话派任务', exact: true });
    await box.fill('把报名页的英文说明改成中文，做到三段说明都是中文');
    await page.getByRole('button', { name: '派出去', exact: true }).click();
    await page.getByRole('status').filter({ hasText: '已派出' }).waitFor();
    await shot('15-dispatch-nobody', '人派了一件没说谁负责的任务，派发框下面那一行');
    await view('该我动');
    await shot('16-board-mine-after', '看板 · 该我动（多了一件没人负责的之后）');
    await view('待认领');
    await shot('17-board-unclaimed', '看板 · 待认领（有一件没人负责的）');

    // 门槛决定卡。
    await view('该我动');
    await page.getByRole('button', { name: /给报名的人发确认邮件/ }).first().click();
    await page.getByRole('heading', { name: /给报名的人发确认邮件/ }).first().waitFor();
    await shot('20-threshold-card', '详情 · 门槛决定卡（Being 要开工，会碰到一类要先问的事）');
    const cards = page.locator('article[aria-labelledby^="work-decision-"]');
    const card = cards.filter({ hasText: '要开工，会碰到' }).first();
    const part = async (locator, name, what) => {
      await locator.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const file = path.join(output, `${name}.png`);
      await locator.screenshot({ path: file });
      await writeFile(path.join(output, `${name}.txt`), await locator.innerText());
      shots.push({ name, what, file });
      note(`截图 ${path.relative(process.cwd(), file)}：${what}`);
    };
    await part(card, '21-threshold-card-only', '门槛决定卡本身');
    note(`门槛卡上的按钮：${(await card.getByRole('button').allTextContents()).join(' / ')}`);
    await card.getByRole('button', { name: '这一类以后你自己定', exact: true }).click();
    await page.waitForTimeout(1200);
    await shot('22-threshold-always', '点了「这一类以后你自己定」之后的详情');
    await part(page.locator('section, div').filter({ has: page.getByRole('heading', { name: '决定', exact: true }) }).last(), '23-threshold-always-line', '点了以后，决定这一段');

    // 普通的决定卡（Being 问人选哪个）。
    await view('该我动');
    await page.getByRole('button', { name: /订会场/ }).first().click();
    const ask = cards.filter({ hasText: '会场订哪一家' }).first();
    await ask.waitFor();
    await part(ask, '24-decision-card', 'Being 问的决定卡');
    await ask.getByRole('button', { name: /江边那家/ }).click();
    await page.waitForTimeout(1200);
    await shot('25-decision-decided', '选了以后的详情');

    // 另外三类事的卡，各点一个不同的按钮。
    const answer = async (title, button, file) => {
      await view('该我动');
      await page.getByRole('button', { name: new RegExp(title) }).first().click();
      const asked = cards.filter({ hasText: '要开工，会碰到' }).first();
      await asked.waitFor();
      await part(asked, `${file}-card`, `「${title}」的门槛卡`);
      if (!button) return;
      await asked.getByRole('button', { name: button, exact: true }).click();
      await page.waitForTimeout(1200);
      await shot(`${file}-after`, `「${title}」点了「${button}」之后`);
    };
    await answer('买活动用的域名', '这次可以', '26-spend');
    await answer('清掉去年的报名数据', '不行', '27-irreversible');
    await answer('在官网首页挂活动通知', '这一类以后你自己定', '28-outward-project');
    await answer('改市场部共享盘里的海报', '', '29-others');

    // 人取消一件。
    await view('全部');
    await page.getByRole('button', { name: /整理上次活动的照片/ }).first().click();
    await page.getByRole('button', { name: '取消任务', exact: true }).click();
    await page.waitForTimeout(500);
    await shot('2a-cancel-panel', '点了「取消任务」');
    await page.getByLabel('为什么取消（必填）').fill('照片今年不用了');
    await page.getByRole('button', { name: '取消这个任务', exact: true }).click();
    await page.waitForTimeout(1000);
    await shot('2b-cancelled', '取消以后的详情');
    await view('全部');
    await page.getByRole('combobox', { name: '状态' }).selectOption({ label: '已取消' });
    await shot('2c-board-cancelled', '看板 · 全部 · 已取消');
    await page.getByRole('combobox', { name: '状态' }).selectOption({ label: '已做完' });
    await shot('2d-board-done', '看板 · 全部 · 已做完');
    await page.getByRole('combobox', { name: '状态' }).selectOption({ label: '没做完的' });
    await shot('2e-board-all-end', '看板 · 全部（这一轮点完以后）');

    // 规则与设置。
    const rulesButton = page.getByRole('button', { name: /^规则与设置/ });
    note(`「规则与设置」入口读出来的名字：${await rulesButton.getAttribute('aria-label') || await rulesButton.innerText()}`);
    await rulesButton.click();
    await page.waitForTimeout(800);
    await shot('30-rules-panel', '规则与设置（第一屏）');
    // 「Being 自己登记的项目目录」和「Being 自己能跑多远」在界面上是同一块，拍一张，名字里写清楚。
    for (const [file, heading, what] of [['31-rules-words', '什么时候先问你'], ['32-rules-limits-and-projects', 'Being 自己能跑多远', 'Being 自己能跑多远（下半块是 Being 自己登记的项目目录）'], ['34-rules-answers', '你答过「以后你自己定」的事']]) {
      const block = page.locator('section').filter({ has: page.getByRole('heading', { name: heading, exact: true }) }).last();
      await part(block, file, `规则与设置 · ${what || heading}`);
    }
  }

  if (scenes.includes('run')) {
    note('\n══ 从界面派一件任务给执行器 ══');
    await openWork();
    const header = page.locator('header').filter({ has: page.locator('#view-title') });
    await header.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('dialog', { name: '更多', exact: true }).getByRole('button', { name: '执行器连接', exact: true }).click();
    const connectionSettings = page.getByRole('tabpanel', { name: '执行器连接', exact: true });
    await connectionSettings.waitFor();
    await page.waitForTimeout(2500);
    const executors = await connectionSettings.getByRole('group', { name: '执行器列表' }).getByRole('button').allInnerTexts();
    note(`设置里的执行器：${executors.map(text => text.replace(/\s+/g, ' ')).join(' | ')}`);
    await shot('40-executors', '设置 · 执行器连接');
    const subagent = await page.evaluate(async () => (await window.beings.subagentStatus?.().catch(error => ({ message: String(error) }))) || {});
    note(`内置 Subagent：${subagent.ready ? '就绪' : `未就绪（${subagent.message}）`}`);
    await page.getByRole('button', { name: '关闭客户端设置', exact: true }).click();
    const ready = executors.map(text => text.replace(/\s+/g, ' ')).filter(text => text.includes('可执行')).map(text => text.replace(' 可执行', ''));
    check(`界面上至少有一个能派的执行器（可执行的：${ready.join('、') || '没有'}）`, ready.length > 0);
    const executor = process.env.S6B_EXECUTOR || ready[0];
    const title = '写一个 hello.txt';
    const sentence = `让${/^[A-Za-z]/.test(executor) ? ' ' : ''}${executor} ${title}（单独开一个空目录做），做到 hello.txt 里只有 hello 这一个词`;
    note(`在派发框里打：${sentence}`);
    const writes = [];
    page.on('response', async response => {
      const request = response.request();
      if (request.method() !== 'GET' && /\/api\/work\//.test(response.url())) writes.push({ at: new Date().toISOString(), method: request.method(), url: response.url().replace(/^.*\/api\//, ''), status: response.status(), body: (await response.text().catch(() => '')).slice(0, 2000) });
    });
    await openWork();
    await page.getByRole('textbox', { name: '一句话派任务', exact: true }).fill(sentence);
    await page.getByRole('button', { name: '派出去', exact: true }).click();
    const line = page.getByRole('status').filter({ hasText: '已派出' });
    await line.waitFor({ timeout: 60_000 });
    const sent = (await line.innerText()).replace(/\s+/g, ' ');
    check(`① 派出：派发框下面写着「${sent}」`, sent.includes('已派出'));
    await shot('41-run-sent', '派出去以后');
    const started = writes.find(row => row.method === 'POST' && /items\/[^/]+\/runs$/.test(row.url));
    const run = started && JSON.parse(started.body || '{}');
    check(`② 开始跑：界面向任务服务发了开工（${started ? `${started.method} ${started.url.replace(/work_[0-9a-f-]+/, '…')} → ${started.status}` : '没有发'}），执行器起了一次执行 ${run?.task_id}`,
      started && started.status >= 200 && started.status < 300 && run.executor && run.task_id);
    // 这次执行是哪个程序在跑：从客户端进程往下找叫 codex 的子进程。
    const processes = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' }).split('\n').map(row => /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(row)).filter(Boolean).map(([, pid, ppid, comm]) => ({ pid: Number(pid), ppid: Number(ppid), comm }));
    const under = pid => { for (let at = processes.find(row => row.pid === pid); at; at = processes.find(row => row.pid === at.ppid)) if (at.pid === client.pid) return true; return false; };
    const runners = processes.filter(row => /codex|dsh|pi$/i.test(path.basename(row.comm)) && under(row.pid));
    note(`客户端下面正在跑的执行器进程：${runners.map(row => `${row.pid} ${row.comm}`).join(' | ') || '没找到'}`);
    await view('全部');
    const row = page.getByRole('listitem').filter({ hasText: title }).first();
    const state = async () => (await row.innerText().catch(() => '')).replace(/\s+/g, ' ');
    const first = await state();
    note(`任务行（刚派出）：${first}`);
    await shot('42-run-doing', '刚派出时的看板');
    // 等执行器回报一次：任务行上的状态词不再是刚派出时的那个，或者行上多了一句话。
    let last = first;
    await until(async () => { last = await state(); return last && last.split(' ')[0] !== first.split(' ')[0]; }, '任务行上的状态词变了', Number(process.env.S6B_RUN_WAIT || 240_000), 1000).catch(error => note(String(error.message)));
    note(`任务行（等到的）：${last}`);
    check(`③④ 回报一次、状态变了：任务行从「${first.split(' ')[0]}」变成「${last.split(' ')[0]}」`, last.split(' ')[0] !== first.split(' ')[0]);
    await shot('43-run-after', '执行器回报以后的看板');
    // 执行器把它跑过的每个目录都当成自己的项目，名字取目录名；单独开的空目录是一串编号，不该出现在看板的「项目」筛选里。
    const projectNames = await page.locator('label').filter({ hasText: /^项目/ }).locator('option').allTextContents();
    check(`看板的「项目」筛选里没有编号当名字的项目（现在是：${projectNames.join(' / ')}）`, projectNames.length >= 2 && !projectNames.some(name => /[0-9a-f]{8}-[0-9a-f]{4}/.test(name)));
    await row.getByRole('button').first().click();
    await page.waitForTimeout(1500);
    await shot('44-run-detail', '这件任务的详情');
    await writeFile(path.join(output, 'run-writes.json'), JSON.stringify(writes, null, 2));
    const asked = await task('board', { view: 'all' });
    await writeFile(path.join(output, 'run-board-as-being.json'), JSON.stringify(asked, null, 2));
    const seen = (asked.items || []).find(item => item.title.startsWith(title));
    check(`Being 经随包的门户读 @task board，读到这一件：${seen ? `${seen.label}（${seen.stateReason}）` : '没读到'}`, !!seen);
    await until(() => callbacks.some(row => row.result?.task_id === run?.task_id), '门户把这次执行的结果推回 Heart', 30_000).catch(error => note(String(error.message)));
    const back = callbacks.find(row => row.result?.task_id === run?.task_id);
    check(`随包的门户把这次执行的结果推回了 Heart 那一头：${back ? `${back.summary}，status=${back.result.status}，event=${back.result.event?.type}` : '没收到'}`, !!back);
    note(`这一轮执行器最后说的：${back?.result?.result ?? seen?.stateReason}`);
    // 四步通了不等于活做成了：执行器回报的是成果还是报错，单独一行，不让前面四个 ✓ 盖住它。
    check(`⑤ 执行器回报的是成果，不是报错（这次回报的 status=${back?.result?.status ?? '没收到'}）`, back?.result?.status === 'done');
    await writeFile(path.join(output, 'run-callback.json'), JSON.stringify(back ?? null, null, 2));
    // S7d 第 4 条：这一轮没做成时（临时 HOME 里执行器没有登录），那张卡写的是「执行器没有登录，需要你先登录一次」，
    // 而且这句话是从执行器适配层打的结构标记 failure.kind=not_signed_in 来的，不是从报错的字面上认出来的。
    if (back?.result?.status !== 'done' && seen) {
      const lines = (await page.locator('article[aria-labelledby="work-task-title"] > header').first().locator('p').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
      check(`这一轮没做成，详情标题下面写的是：${lines[0]}`, lines[0] === '上一轮失败：执行器没有登录，需要你先登录一次');
      const events = JSON.parse(await say(`@work events ${JSON.stringify({ workId: seen.item_id, limit: 200 })}`)).events;
      const ended = events.find(event => event.type === 'run_finished');
      check(`这句话是标记带出来的：任务服务存的执行结束那一条 failure=${JSON.stringify(ended?.failure)}，原话没动（${String(ended?.detail).slice(0, 60)}…）`,
        ended?.failure?.kind === 'not_signed_in' && seen.stateReason === `上一轮失败：${ended?.detail}`);
    }
  }

  if (scenes.includes('start')) {
    note('\n══ 6.3：问题没人答，人自己点了开始 ══');
    const added = JSON.parse(await say(`@work add-project ${JSON.stringify({ directory: path.join(root, '短信提醒'), create: true, reason: '提醒短信的名单和文案放这里' })}`));
    assert.ok(added.project?.id, `Being 登记的项目没有建出来：${JSON.stringify(added)}`);
    const title = '给报名的人发提醒短信';
    const made = await task('note', { title, checks: ['名单上每个人都收到一条'], projectId: added.project.id });
    note(`@task note → ${JSON.stringify(made).slice(0, 300)}`);
    const firstRun = await task('dispatch', { item_id: made.item_id, executor: 'codex', instruction: '先把名单整理成一列手机号，不要发出去', touches: [], touches_reason: '这一步只整理名单，不发' });
    note(`Being 第一次派给 Codex → ${JSON.stringify(firstRun).slice(0, 400)}`);
    check(`Being 第一次派给执行器，起了一次执行 ${firstRun.run_id}`, firstRun.ok && firstRun.run_id);
    await openWork();
    const rulesInUse = async () => {
      await page.getByRole('button', { name: /^规则与设置/ }).click();
      await page.getByRole('heading', { name: '你答过「以后你自己定」的事', exact: true }).waitFor();
      await page.waitForTimeout(600);
      return (await page.evaluate(() => document.body.innerText)).split('在用：').length - 1;
    };
    const rulesBefore = await rulesInUse();
    await openWork();
    await view('全部');
    const row = page.getByRole('listitem').filter({ hasText: title }).first();
    const board = async () => (await task('board', { view: 'all' })).items?.find(item => item.item_id === made.item_id);
    let now;
    await until(async () => { now = await board(); return now && /失败|失联/.test(now.stateReason); }, '第一轮结束', Number(process.env.S6B_RUN_WAIT || 240_000), 1000);
    note(`第一轮结束后 Being 读到：${now.label}（${now.stateReason}）`);
    const asked = await task('dispatch', { item_id: made.item_id, executor: 'codex', instruction: '给名单上每个人发提醒短信', touches: ['outward'] });
    note(`Being 再派，这次要发出去 → ${JSON.stringify(asked).slice(0, 400)}`);
    check(`Being 再派被拦下，开了一张卡 ${asked.decision_id}`, asked.error?.code === 'threshold_ask' && asked.decision_id);
    await row.getByRole('button').first().click();
    const cards = page.locator('article[aria-labelledby^="work-decision-"]');
    await cards.first().waitFor();
    await shot('50-start-before', '人只是打开这件任务：卡还在，三个按钮都在');
    const before = await page.evaluate(() => document.body.innerText);
    check('只打开不点：卡还在，三个按钮都在，上面有「再执行一轮」', (await cards.count()) === 1 && ['这次可以', '不行', '这一类以后你自己定', '再执行一轮'].every(name => before.includes(name)) && !before.includes('已作废'));
    const still = await task('board', { view: 'all' });
    check('只打开不点：Being 读到的还是「等你」', still.items?.find(item => item.item_id === made.item_id)?.label === '等你');
    await page.getByRole('button', { name: '再执行一轮', exact: true }).click();
    const gone = page.getByText('已作废', { exact: true });
    await gone.waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    const after = await shot('51-start-after', '人点了「再执行一轮」以后');
    // S7a 起这是两行：上一行「已作废：问题」，下一行是为什么作废，说的是按钮上的名字（原来是一行，说的是「开始」）。
    const lineText = (await page.locator('p').filter({ has: gone }).first().locator('xpath=..').innerText()).replace(/\s+/g, ' ');
    note(`卡变成的那两行：${lineText}`);
    check('点了以后：卡不见了，变成「已作废：…」和下一行「你自己点了「再执行一轮」，这个问题不用再答」', (await cards.count()) === 0 && lineText.startsWith('已作废：') && lineText.endsWith('你自己点了「再执行一轮」，这个问题不用再答'));
    check('点了以后：动态里有一条作废的记录', after.includes('决定作废：') && after.includes('三个选项一个都没有选'));
    check('点了以后：页面上没有「已定」，「规则与设置」里也没有多出规则', !after.includes('已定：'));
    const line = page.locator('div').filter({ has: gone }).last();
    await line.scrollIntoViewIfNeeded();
    await line.screenshot({ path: path.join(output, '52-start-withdrawn-line.png') });
    shots.push({ name: '52-start-withdrawn-line', what: '作废的那一行', file: path.join(output, '52-start-withdrawn-line.png') });
    const rulesAfter = await rulesInUse();
    await page.getByRole('heading', { name: '你答过「以后你自己定」的事', exact: true }).scrollIntoViewIfNeeded();
    await shot('53-start-rules', '点了以后的规则与设置（滚到「你答过『以后你自己定』的事」）');
    check(`点了以后：「你答过『以后你自己定』的事」里在用的规则没有多（点之前 ${rulesBefore} 条，点之后 ${rulesAfter} 条）`, rulesAfter === rulesBefore);
  }

  if (process.env.S6B_PAUSE) { note(`停在这里，窗口开着，调试口 ${debugPort}。建出 ${path.join(root, 'go')} 这个文件就继续。`); await until(() => existsSync(path.join(root, 'go')), '继续的信号', 3_600_000, 500); }
  check(`页面没有报错（${pageErrors.length} 条）${pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''}`, pageErrors.length === 0);
} catch (error) {
  failed = error;
  console.error(`\n中断：${error.stack || error}`);
  console.error(`\n客户端最后的输出：\n${clientLog.split('\n').slice(-25).join('\n')}`);
} finally {
  await stopClient();
  for (const socket of wss.clients) socket.terminate();
  wss.close(); heart.closeAllConnections();
  await new Promise(resolve => heart.close(resolve));
  await writeFile(path.join(output, 'said.json'), JSON.stringify(said, null, 2));
  await writeFile(path.join(output, 'callbacks.json'), JSON.stringify(callbacks, null, 2));
  await writeFile(path.join(output, 'client.log'), clientLog);
  await writeFile(path.join(output, 'shots.json'), JSON.stringify(shots.map(({ name, what }) => ({ file: `${name}.png`, what })), null, 2));
  if (!process.env.S6B_KEEP) await rm(root, { recursive: true, force: true });
  else note(`留着现场：${root}`);
}
const bad = lines.filter(([, ok]) => !ok);
console.log(`\n${lines.length} 行对照，${bad.length} 行没过${failed ? '；中途中断' : ''}。`);
process.exit(failed || bad.length ? 1 : 0);
