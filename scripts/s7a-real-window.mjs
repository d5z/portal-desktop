// S7a：界面上改过的每一处，在真的客户端窗口里渲染出来，截图并把图上的字另存一份。底子是 scripts/s6b-real-window.mjs。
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
//   HOME=$(mktemp -d) node scripts/s7a-real-window.mjs [场景…]
// 场景：board（理由行、动态、放回的两条路、决定卡、数目、窄分栏、规则与设置）、run（标题里的括号、执行器报错翻成人话）、
//       start（问题没人答，人自己点了「再执行一轮」）。不写就都跑。
// 截图和每张图上的字放在 test-results/s7a/。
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
if (os.homedir() === realHome) { console.error('HOME 指着真实的家目录。这个脚本只在临时 HOME 下跑：HOME=$(mktemp -d) node scripts/s7a-real-window.mjs'); process.exit(2); }
const binary = path.resolve('resources/heart-portal');
if (!existsSync(binary)) { console.error(`没有 ${binary}：先跑 npm run build:portal`); process.exit(2); }
if (!existsSync('desktop/generated')) { console.error('没有 desktop/generated：先跑 npm run prepare:desktop'); process.exit(2); }
// D1 起说明书开头不再是「只用 @task 加 JSON。」。第一句从 work-task.ts 读出来比，不手抄。
const taskManualFirst = /export const taskManual = `([^。]*。)/.exec(await readFile(path.resolve('desktop/shared/work-task.ts'), 'utf8'))?.[1];
if (!taskManualFirst) throw new Error('work-task.ts 里读不出 taskManual 的第一句');

const output = path.resolve('test-results/s7a');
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

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's7a-window-')));
const profile = path.join(root, 'profile'), workspace = path.join(root, 'workspace');
await mkdir(workspace, { recursive: true });
const being = 'fixture', token = 's7a-window-fixture';

// ── Heart 的替身 ──
const callbacks = [], pending = new Map();
let relay, nextId = 0;
const heart = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const url = new URL(request.url, 'http://heart');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname.endsWith('/api/callback')) { callbacks.push(JSON.parse(raw)); return json({}, 202); }
  if (url.pathname.endsWith('/api/status')) return json({ being_name: 'Air', description: 'S7a 的替身 Heart，不跑模型。' });
  if (url.pathname.endsWith('/health')) return json({ status: 'ok', commit: 's7a' });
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
const { HEART_PORTAL_EXTERNAL_TOOL: _externalTool, ...clientEnv } = process.env;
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
    { env: { ...clientEnv, PORTAL_DESKTOP_USER_DATA: profile }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
    await window.beings.save({ ...settings, ...input, portalName: 's7a-window', allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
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
  check(`经这个客户端自己起的门户发 @task help，回来的是任务说明书（${[...manual].length} 个字，开头：${manual.slice(0, 24)}）`, manual.startsWith(taskManualFirst) && manual.includes('@task board'));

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
  /**
   * SPEC-UX2 以后没有「任务视图」。SPEC-UX4 以后派发框也不常驻。
   * 「该我动」是首页「按进度」的「等你」；「在做」是「正在做」（带子任务的行都点开）。
   * 「待认领」不再是一组：没人负责的和 Being 还拿着的都在「正在做」。只看没人负责的，进「全部任务」把「负责人」筛成「待认领」。
   * 「全部」是首页列表最下面的「全部任务」。`place` 是当前找卡的范围，rowOf 只在它里面找。
   */
  const shell = page.getByRole('button', { name: 'Work 首页', exact: true });
  const home = () => page.locator('[data-screen="home"]');
  const blocks = { 该我动: 'waiting', 在做: 'doing' };
  let place = page;
  const view = async name => {
    const filters = page.getByRole('group', { name: '筛选', exact: true });
    if (name === '全部' || name === '待认领') {
      place = page.getByRole('list', { name: '全部的任务' });
      if (!await filters.isVisible()) {
        if (!await home().isVisible()) await shell.click();
        await home().waitFor();
        await page.getByRole('button', { name: /^全部任务/ }).click();
        await filters.waitFor();
      }
      await page.getByRole('combobox', { name: '负责人' }).selectOption({ label: name === '待认领' ? '待认领' : '所有人' });
      return;
    }
    await shell.click();
    await home().waitFor();
    place = page.locator(`section[data-group="${blocks[name]}"]`);
    const folded = place.locator('button[aria-expanded="false"]:not([aria-controls])');
    if (blocks[name] === 'doing') while (await folded.count()) await folded.first().click();
  };
  const openWork = async () => {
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
  const cards = page.locator('article[aria-labelledby^="work-decision-"]');
  const section = id => page.locator(`section[data-section="${id}"]`);
  const rowOf = title => place.getByRole('listitem').filter({ has: page.getByRole('button', { name: new RegExp(title) }) }).first();
  /** 一张任务卡上、标题那一行下面的每一行字。 */
  const under = async title => (await rowOf(title).locator('p').allInnerTexts()).map(flat);
  const openTask = async (title, from = '全部') => {
    await openWork();
    await view(from);
    const main = rowOf(title).locator('button[data-row]');
    await (await main.count() ? main : rowOf(title).getByRole('button').first()).click();
    await page.locator('#work-task-title').filter({ hasText: title }).waitFor();
    await page.waitForTimeout(500);
  };
  /** 详情页标题下面、按钮上面的那几行字。 */
  const headLines = async () => (await page.locator('article[aria-labelledby="work-task-title"] > header').first().locator('p').allInnerTexts()).map(flat);
  /** 动态里的每一条：谁说的什么、下面那句、来源、读没读。 */
  const updates = async () => {
    const folded = section('events').locator('xpath=ancestor::details[not(@open)]').first();
    if (await folded.count()) await folded.locator(':scope > summary').click();
    return page.locator('section[data-section="events"] ol > li').evaluateAll(rows => rows.map(row => {
    const lines = [...row.querySelectorAll(':scope > div > p')].map(p => p.innerText.replace(/\s+/g, ' ').trim());
    return { said: lines[0], detail: lines.slice(1, -1).join(' / '), meta: lines.at(-1), folded: row.querySelector(':scope > div details q, :scope > div details span')?.textContent || '', unread: row.hasAttribute('data-unread') };
    }));
  };
  const printUpdates = rows => { for (const row of rows) note(`  · ${row.said}${row.detail ? ` ｜ ${row.detail}` : ''} ｜ ${row.meta}${row.folded ? ` ｜ 详细（折着）：${row.folded.slice(0, 80)}` : ''}`); };
  /** 界面上不该露出来的工程话。 */
  const jargon = /门槛|交代去向|rule_[0-9a-f]|关键词命中|申报过的条目|等授权|外部系统返回|执行者自述|我方核验|你不在期间|已补齐/;

  if (scenes.includes('board')) {
    note('\n══ 看板：理由行、放回的两条路、动态、决定卡、数目、窄分栏 ══');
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
    // 请人检查要先有成果。Being 自己做的活没有执行器替它交，它用 @work deliver 说做了什么。
    replies['list-deliver'] = JSON.parse(await say(`@work deliver ${JSON.stringify({ item_id: list.item_id, summary: '名单核完了：42 个人里 39 个确认来，3 个没回' })}`));
    note(`@work deliver → ${JSON.stringify(replies['list-deliver']).slice(0, 300)}`);
    await step('list-check', 'end', { item_id: list.item_id, outcome: 'waiting', human_check: true, reason: '名单核完了，请你看一眼有没有漏的人' });
    const print = await step('print', 'note', { title: '等印刷厂回样张', checks: ['样张颜色和设计稿一致'] });
    await step('print-go', 'dispatch', { item_id: print.item_id, executor: 'self', touches: [], touches_reason: '只是等对方回样张' });
    await step('print-wait', 'end', { item_id: print.item_id, outcome: 'waiting', at: tomorrow, reason: '印刷厂说明天下午给样张' });
    const agenda = await step('agenda', 'note', { title: '写活动日程', checks: ['每个环节都有开始时间'] });
    await step('agenda-go', 'dispatch', { item_id: agenda.item_id, executor: 'self', touches: [], touches_reason: '只写文档' });
    await step('agenda-verify', 'verify', { item_id: agenda.item_id, check: 1, result: 'pass', evidence: 'sha256 9f2c…：日程.md 里六个环节都写了开始时间，exit 0' });
    await step('agenda-done', 'end', { item_id: agenda.item_id, outcome: 'done' });
    // 第 3 条的两条路。同一个动词、同一个结果，差的只是带不带 handoff。
    const photos = await step('photos', 'note', { title: '整理上次活动的照片', checks: ['挑出 20 张能公开的'] });
    await step('photos-go', 'dispatch', { item_id: photos.item_id, executor: 'self', touches: [], touches_reason: '只在本机挑照片' });
    const kept = await step('photos-drop', 'end', { item_id: photos.item_id, outcome: 'drop', reason: '先做急的，这件我晚点再接着做' });
    const sheet = await step('sheet', 'note', { title: '核对报名表的导出', checks: ['导出的行数和后台一致'] });
    await step('sheet-go', 'dispatch', { item_id: sheet.item_id, executor: 'self', touches: [], touches_reason: '只读导出的表' });
    const given = await step('sheet-drop', 'end', { item_id: sheet.item_id, outcome: 'drop', handoff: 'any', reason: '我读不了后台的导出表，要有后台权限的人来接' });
    const refused = await step('sheet-wrong', 'end', { item_id: photos.item_id, outcome: 'waiting', at: tomorrow, handoff: 'any', reason: '试一下：handoff 不跟放回一起用' });
    const asBeing = await step('board', 'board', { view: 'all' });
    const seen = id => (asBeing.items || []).find(item => item.item_id === id);
    check(`第 3 条 · Being 只说放回（没带 handoff）：回包 ok，Being 读到这件还是「${seen(photos.item_id)?.label}」、该它动（nextActor=${seen(photos.item_id)?.nextActor}）`,
      kept.ok && seen(photos.item_id)?.label === '排队中' && seen(photos.item_id)?.nextActor === 'being');
    check(`第 3 条 · Being 放回并带 handoff:"any"：回包 ok，Being 读到这件没有人该动（nextActor=${seen(sheet.item_id)?.nextActor}）`, given.ok && seen(sheet.item_id)?.nextActor === 'nobody');
    check(`第 3 条 · handoff 跟「在等」一起带会被拒，拒的话说清两种放回的区别：${refused.error?.message}`, refused.ok === false && /任务进待认领/.test(refused.error?.message || ''));
    await openWork();
    // 顶上那一行是「N 条新动态」这个按钮；点开以后列表才出来，role 是 status，「知道了」在列表底下。
    const catchUp = () => page.getByRole('button', { name: /^\d+ 条新动态/ });
    const banner = () => page.getByRole('status', { name: '新动态', exact: true });
    // 第 2 条：窗口到了后台（人没在看），这期间 Being 又记了两件要问的事；窗口回到前台。
    await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));
    const added = JSON.parse(await say(`@work add-project ${JSON.stringify({ directory: path.join(root, '活动报名'), create: true, reason: '活动报名的页面和素材都放这里' })}`));
    const projectId = added.project?.id;
    assert.ok(projectId, 'Being 登记的项目没有建出来');
    const inProject = async (name, title, checks, touches) => {
      const made = await step(name, 'note', { title, checks, projectId });
      await step(`${name}-go`, 'dispatch', { item_id: made.item_id, executor: 'self', touches });
      return made;
    };
    await inProject('domain', '买活动用的域名', ['域名能打开报名页'], ['spend']);
    await inProject('notice', '在官网首页挂活动通知', ['首页第一屏看得到通知'], ['outward']);
    await writeFile(path.join(output, 'board-replies.json'), JSON.stringify(replies, null, 2));
    await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
    await catchUp().waitFor();
    const bannerLine = flat(await catchUp().innerText());
    check(`第 2 条 · 顶上那一行只按没读过的条数说：「${bannerLine}」`, /^\d+ 条新动态/.test(bannerLine) && !/不在期间|补齐/.test(bannerLine));
    await shot('10-board-mine', '看板 · 该我动（顶上一行：有几条新动态）');
    await catchUp().click();
    await banner().waitFor();
    await page.waitForTimeout(400);
    const opened = await shot('11-banner-open', '点开顶上那一行：这些新动态各是什么');
    check('第 1、2 条 · 点开的新动态里没有工程话', !jargon.test(opened));
    await banner().getByRole('button', { name: '知道了', exact: true }).click();
    // 人自己派一件：这是人自己刚做的，不算新动态，顶上那一行不该再出来。
    await openNewTask(page);
    await page.getByRole('textbox', { name: '一句话派任务', exact: true }).fill('把报名页的英文说明改成中文，做到三段说明都是中文');
    await page.getByRole('button', { name: '派出去', exact: true }).click();
    // 派出成功会收起「+ 新建」，「已派出」那一行写在收起的那段里，跟着卸掉。
    await page.locator('#work-create').waitFor({ state: 'hidden' });
    await page.waitForTimeout(6000);
    await shot('12-own-dispatch', '人自己派了一件以后（顶上没有那一行）');
    check('第 2 条 · 人自己刚派了一件，顶上不出现「新动态」那一行', await catchUp().count() === 0);

    // 第 5、11 条：「全部」里五个状态各一行理由，数目两处对得上。
    await view('全部');
    const all = await shot('13-board-all', '看板 · 全部（没做完的）');
    const reasons = {};
    for (const [state, title] of [['等你', '给报名的人发确认邮件'], ['等别人', '等印刷厂回样张'], ['排队中', '整理上次活动的照片'], ['在做', '做报名页'], ['等你检查', '核对嘉宾名单']]) {
      const text = flat(await rowOf(title).innerText()), lines = await under(title);
      reasons[state] = lines;
      check(`第 5 条 · 「${state}」的「${title}」下面有一句理由：${lines.join(' ｜ ') || '没有'}`, text.startsWith(state) && lines.length === 1 && lines[0].length > 3);
    }
    const allList = page.getByRole('list', { name: '全部的任务' });
    const emptyLines = await allList.locator('li p').evaluateAll(rows => rows.filter(row => !row.innerText.trim()).length);
    const rowCount = await allList.locator('> li').count();
    const withReason = await allList.locator('> li').evaluateAll(rows => rows.filter(row => row.querySelector(':scope > p')?.innerText.trim()).length);
    check(`第 5 条 · 「全部」里 ${rowCount} 行任务，${withReason} 行下面有理由，空的理由行 ${emptyLines} 个`, rowCount > 0 && withReason === rowCount && emptyLines === 0);
    // 左栏的「全部 N」随视图导航一起撤了。一共多少个，写在列表标题的「共 N 个」里；行数仍是这一页上的行。
    const titleLine = flat(await page.locator('h2').filter({ hasText: /^全部/ }).innerText());
    note(`列表标题：${titleLine}`);
    const total = Number(/共 (\d+) 个/.exec(titleLine)[1]);
    check(`第 11 条 · 列表标题写「${titleLine}」，筛选后的行数和一共的个数说的是什么写清了`, titleLine === `全部 筛选后 ${rowCount} 个，共 ${total} 个` && rowCount < total);
    await page.getByRole('combobox', { name: '状态' }).selectOption({ label: '已做完' });
    await shot('14-board-done', '看板 · 全部 · 已做完（做完的不写理由行）');
    const doneLines = await under('写活动日程');
    check(`第 5 条 · 做完的「写活动日程」下面没有理由行（它下面的字：${doneLines.join(' ｜ ') || '没有'}）`, !doneLines.some(line => /等|排队|在做/.test(line)));
    await page.getByRole('combobox', { name: '状态' }).selectOption({ label: '没做完的' });

    // 第 3 条：两件放回的任务各在哪。
    await view('待认领');
    const unclaimed = await shot('17-board-unclaimed', '看板 · 待认领（Being 带 handoff 放回的那件在这里，只说放回的那件不在）');
    check('第 3 条 · 带 handoff 放回的「核对报名表的导出」在待认领里，负责人写「待认领」', await rowOf('核对报名表的导出').count() === 1 && flat(await rowOf('核对报名表的导出').innerText()).includes('待认领'));
    check('第 3 条 · 只说放回的「整理上次活动的照片」不在待认领里', await rowOf('整理上次活动的照片').count() === 0);
    note(`待认领里那一行：${flat(await rowOf('核对报名表的导出').innerText())}`);
    await view('全部');
    const keptRow = flat(await rowOf('整理上次活动的照片').innerText());
    check(`第 3 条 · 只说放回的那件还是 Being 的、排队中：${keptRow}`, keptRow.startsWith('排队中') && keptRow.includes('Being'));
    await openTask('核对报名表的导出', '待认领');
    await shot('18-handoff-detail', '带 handoff 放回的那件：详情');
    const handed = await updates();
    await part(section('events'), '19-handoff-updates', '带 handoff 放回的那件：动态');
    printUpdates(handed);
    // S7c 第 4 条把「负责人改为 待认领」这一句改成了「放回待认领，等人来接」。
    // S7d 第 7 条：Being 这一轮的「先不做了，放回去」和紧跟着的「放回待认领，等人来接」是同一个理由，动态里只列后一条（数据没删）。
    const reasoned = handed.filter(row => row.detail.includes('要有后台权限的人来接')).map(row => row.said);
    check(`第 3 条 · 动态里带 Being 那句理由的只有一条，是放回待认领：${reasoned.join(' ｜ ')}`, reasoned.length === 1 && reasoned[0] === 'Being：放回待认领，等人来接' && !handed.some(row => row.said === 'Being：先不做了，放回去'));

    // 第 1、7、10 条：开工前要问的那张卡。
    await openTask('给报名的人发确认邮件', '该我动');
    await shot('20-threshold-card', '详情 · 开工前要你点头的那张卡');
    const card = cards.filter({ hasText: '要开工，会碰到' }).first();
    const cardText = await part(card, '21-threshold-card-only', '那张卡本身：四个按钮，每个旁边一句说明');
    const deferLine = flat(await card.locator('div').filter({ has: page.getByRole('button', { name: '先不决定', exact: true }) }).last().innerText());
    check(`第 10 条 · 「先不决定」旁边有一句说明：${deferLine}`, deferLine.startsWith('先不决定') && deferLine.length > 20 && /停在这里/.test(deferLine));
    const waiting = flat(await section('waiting').innerText().catch(() => ''));
    note(`「在等什么」：${waiting}`);
    const held = await updates();
    await part(section('events'), '22-held-updates', '被拦下以后的动态');
    printUpdates(held);
    check('第 1 条 · 被拦下那一条说的是「这件事要你点头才能开工」，是系统说的，不是「门槛」', held.some(row => row.said === '系统：这件事要你点头才能开工' && /在上面的「决定」里选一个/.test(row.detail)));
    check('第 1 条 · 这一页上没有工程话', !jargon.test(await page.evaluate(() => document.body.innerText)));
    await card.getByRole('button', { name: '这一类以后你自己定', exact: true }).click();
    await page.waitForTimeout(1500);
    await shot('23-threshold-always', '点了「这一类以后你自己定」之后的详情');
    const lines6 = await headLines();
    check(`第 6 条 · 选完以后标题下面有一句：${lines6.join(' ｜ ') || '没有'}`, lines6.length >= 1 && lines6[0].length > 3);
    const decidedBlock = section('decision');
    const decidedText = await part(decidedBlock, '24-decided-line', '选完以后「决定」这一段：问题一行，选的那个另起一行');
    const geometry = await decidedBlock.locator('button[data-chosen]').evaluate(button => {
      const rects = [...button.getClientRects()];
      const line = button.parentElement;
      return { lines: rects.length, name: button.textContent, question: line?.previousElementSibling?.textContent };
    });
    check(`第 7 条 · 选的那个「${geometry.name}」整个在一行上（占 ${geometry.lines} 行），上一行是问题`, geometry.lines === 1 && geometry.name === '这一类以后你自己定' && geometry.question?.startsWith('已定：'));
    const after = await updates();
    await part(section('events'), '25-always-updates', '点了以后的动态');
    printUpdates(after);
    check('第 1 条 · 规则那一条不露编号，说了在哪撤销', after.some(row => /^你：.*以后不用先问/.test(row.said) && row.detail === '在「规则与设置」里随时可以撤销。') && !after.some(row => /rule_/.test(row.said + row.detail)));
    check('第 1 条 · 放行那一条写的是依据哪句话，不是规则编号', after.some(row => row.said === '系统：不用先问你，可以开工' && row.detail.includes('依据：你之前答过「这一类以后你自己定」')));
    check('第 1 条 · 等待结束那一条写的是「不用再等你点头了」', after.some(row => row.said === '你：不用再等你点头了'));
    const tags = [...new Set(after.map(row => row.meta.split(' ')[0]))];
    check(`第 1 条 · 来源的叫法：${tags.join(' / ')}`, tags.every(tag => ['做的人自己说的', '核对过的', '人确认的', '系统记下的'].includes(tag)));
    const marks = after.map(row => row.meta.replace(/^\S+ /, ''));
    note(`读没读（从上到下）：${marks.join(' ｜ ')}`);
    check('第 1 条 · 每一条都有读过（✓）或没读到（○）的记号，没读到的那几条另有颜色', marks.every(mark => /^[✓○] /.test(mark)) && after.every(row => row.unread === row.meta.includes('○')));
    check('第 1 条 · 这一页上没有工程话', !jargon.test(await page.evaluate(() => document.body.innerText)));

    // 第 7 条的另一种卡：Being 问的，选项带字母。
    await openTask('订会场', '该我动');
    const ask = cards.filter({ hasText: '会场订哪一家' }).first();
    await part(ask, '26-decision-card', 'Being 问的决定卡（「先不决定」旁边也有那句）');
    await ask.getByRole('button', { name: /江边那家/ }).click();
    await page.waitForTimeout(1500);
    await shot('27-decision-decided', 'Being 问的那张选了以后');
    check(`第 6 条 · 选完以后标题下面有一句：${(await headLines()).join(' ｜ ') || '没有'}`, (await headLines()).length >= 1);

    await openWork();
    // 第 12 条（S6b 第 14 条）：左边对话、右边任务的窄分栏。
    await view('全部');
    const measure = async () => page.evaluate(() => {
      const main = document.querySelector('[data-testid="work-main"]'), list = document.querySelector('ul[aria-label="全部的任务"]');
      const right = main.getBoundingClientRect().right - parseFloat(getComputedStyle(main).paddingRight);
      const rows = [...list.children].map(row => row.getBoundingClientRect());
      const times = [...list.querySelectorAll('[role="group"][aria-label$="的快捷动作"]')].flatMap(node => [node.previousElementSibling, node].filter(Boolean)).map(node => node.getBoundingClientRect().right);
      return { window: innerWidth, pane: Math.round(document.querySelector('[data-page]').getBoundingClientRect().width), main: main.clientWidth, scroll: main.scrollWidth,
        widest: Math.round(Math.max(...rows.map(row => row.width))), over: rows.filter(row => row.right > right + 0.5).length, cut: times.filter(edge => edge > right + 0.5).length, rows: rows.length };
    });
    const said = size => `窗口 ${size.window}，任务这一栏 ${size.pane}，列表区可见宽 ${size.main}、内容宽 ${size.scroll}，${size.rows} 行里超出右边的 ${size.over} 行，时间或快捷动作被切掉的 ${size.cut} 处`;
    const fits = size => size.scroll <= size.main && size.over === 0 && size.cut === 0;
    await page.locator('#toggle-split-chat').click();
    await page.waitForTimeout(800);
    // 任务这一栏宽过 640 是左右两列的排法，窄过 640 是上下排。S6b 截到溢出的是刚过 640 的那一种，所以两种都量。
    for (const [width, file] of [[1440, '30-split-1440'], [1380, '31-split-1380'], [1520, '32-split-1520'], [1280, '33-split-1280'], [1100, '34-split-1100']]) {
      await page.setViewportSize({ width, height: 860 });
      await page.waitForTimeout(600);
      const size = await measure();
      await shot(file, `左边对话、右边任务，窗口宽 ${width}`);
      check(`第 12 条 · 窄分栏里任务行不横向溢出：${said(size)}`, fits(size));
    }
    await page.locator('#toggle-split-chat').click();
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.waitForTimeout(600);
    check(`第 12 条 · 收起对话以后也不溢出：${said(await measure())}`, fits(await measure()));

    // 第 4 条：规则与设置里那一句说的是按钮上的名字。
    await page.getByRole('button', { name: /^规则与设置/ }).click();
    await page.waitForTimeout(800);
    const ruleBlock = page.locator('section').filter({ has: page.getByRole('heading', { name: '什么时候先问你', exact: true }) }).last();
    const sentence = flat(await ruleBlock.locator('header p').first().innerText());
    await shot('36-rules-panel', '规则与设置（第一屏）');
    check(`第 4 条 · 「什么时候先问你」下面那一句说的是按钮上的名字：${sentence}`, ['「派出去」', '「开始执行」', '「再执行一轮」'].every(name => sentence.includes(name)) && !sentence.includes('「开始」'));
    await part(page.locator('section').filter({ has: page.getByRole('heading', { name: '你答过「以后你自己定」的事', exact: true }) }).last(), '37-rules-answers', '规则与设置 · 你答过「以后你自己定」的事');
  }

  if (scenes.includes('run')) {
    note('\n══ 从界面派一件任务给执行器：标题里的括号、执行器的报错 ══');
    await openWork();
    const header = page.locator('header').filter({ has: page.locator('#view-title') });
    await header.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('dialog', { name: '更多', exact: true }).getByRole('button', { name: '执行器连接', exact: true }).click();
    const connectionSettings = page.getByRole('tabpanel', { name: '执行器连接', exact: true });
    await connectionSettings.waitFor();
    await page.waitForTimeout(2500);
    const executors = (await connectionSettings.getByRole('group', { name: '执行器列表' }).getByRole('button').allInnerTexts()).map(flat);
    note(`设置里的执行器：${executors.join(' | ')}`);
    await page.getByRole('button', { name: '关闭客户端设置', exact: true }).click();
    const ready = executors.filter(text => text.includes('可执行')).map(text => text.replace(' 可执行', ''));
    check(`界面上至少有一个能派的执行器（可执行的：${ready.join('、') || '没有'}）`, ready.length > 0);
    const executor = process.env.S7A_EXECUTOR || ready[0];
    const title = '写一个 hello.txt';
    const sentence = `让${/^[A-Za-z]/.test(executor) ? ' ' : ''}${executor} ${title}（单独开一个空目录做），做到 hello.txt 里只有 hello 这一个词`;
    note(`在派发框里打：${sentence}`);
    await openNewTask(page);
    await page.getByRole('textbox', { name: '一句话派任务', exact: true }).fill(sentence);
    await page.getByRole('button', { name: '派出去', exact: true }).click();
    // 派出成功收起「+ 新建」。「已派出：「标题」」那一行写在这段里，跟着卸掉；标题改从任务行上读。
    await page.locator('#work-create').waitFor({ state: 'hidden', timeout: 60_000 });
    await view('全部');
    const row = rowOf(title);
    await row.waitFor({ timeout: 60_000 });
    const sent = flat(await row.innerText());
    await shot('41-run-sent', '派出去以后');
    check(`第 9 条 · 派出的任务行上的标题没有括号里那句：${sent}`, (await row.getByText(title, { exact: true }).count()) === 1 && !sent.includes('单独开一个空目录做'));
    const state = async () => flat(await row.innerText().catch(() => ''));
    const first = await state();
    note(`任务行（刚派出）：${first}`);
    check(`第 5 条 · 刚派出、执行器在跑的那一行下面也有理由：${(await under(title)).join(' ｜ ') || '没有'}`, (await under(title)).length === 1);
    await shot('42-run-doing', '刚派出时的看板');
    let last = first;
    await until(async () => { last = await state(); return last && last.split(' ')[0] !== first.split(' ')[0]; }, '任务行上的状态词变了', Number(process.env.S7A_RUN_WAIT || 240_000), 1000).catch(error => note(String(error.message)));
    note(`任务行（等到的）：${last}`);
    await shot('43-run-after', '执行器回报以后的看板');
    await row.getByRole('button').first().click();
    await page.locator('#work-task-title').waitFor();
    await page.waitForTimeout(1500);
    const more = section('what').locator('details').first();
    if (await more.count() && !await more.evaluate(node => node.open)) await more.locator(':scope > summary').click();
    const detail = await shot('44-run-detail', '这件任务的详情');
    const heading = flat(await page.locator('#work-task-title').innerText());
    check(`第 9 条 · 详情的标题是「${heading}」，工作目录那一行写的是单独开空目录`, heading === title && /每次执行单独开一个空目录/.test(detail));
    const lines = await headLines();
    note(`标题下面：${lines.join(' ｜ ')}`);
    const head = page.locator('article[aria-labelledby="work-task-title"] > header').first();
    const folded = head.locator('details');
    const raw = await folded.locator('q').first().textContent().catch(() => '');
    note(`执行器的原话（折在「详细」里）：${raw}`);
    // 临时 HOME 里没有登录过任何执行器，所以这里等到的应该是「没登录」这一种。等到别的报错，这一行不过，原话在上面。
    check(`第 8 条 · 标题下面写的是人话：${lines[0]}`, lines[0] === '上一轮失败：执行器没有登录，需要你先登录一次');
    check('第 8 条 · 原话还在，折在「详细」里，没点开时看不见', raw.length > 20 && await folded.count() === 1 && !(await folded.first().evaluate(node => node.open)) && !(await folded.locator('q').first().isVisible()));
    await part(head, '45-run-head-folded', '标题下面：人话一句，「详细」折着');
    await folded.locator('summary').first().click();
    await page.waitForTimeout(300);
    await part(head, '46-run-head-open', '点开「详细」：执行器的原话一字没动');
    check('第 8 条 · 点开「详细」看到的就是执行器的原话', await folded.locator('q').first().isVisible() && flat(await folded.locator('q').first().innerText()) === flat(raw));
    const events = await updates();
    await part(section('events'), '47-run-updates', '这件任务的动态');
    printUpdates(events);
    check('第 8 条 · 动态里执行结束那一条也是人话，原话折着', events.some(row => /执行结束/.test(row.said) && row.detail === '执行器没有登录，需要你先登录一次' && row.folded === raw));
    check('第 1 条 · 人自己派出去的那一条写的是「自己点的开工，不用先问」，没有平铺的「无」', events.some(row => row.said === '你：自己点的开工，不用先问' && !row.detail) && !events.some(row => /：无。/.test(row.detail)));
    await part(section('history'), '48-run-rounds', '这一路做过什么');
    const callback = callbacks.find(entry => entry.result?.status && entry.result.status !== 'done');
    note(`门户推回 Heart 的那次执行：status=${callback?.result?.status ?? '没收到'}`);
  }

  if (scenes.includes('start')) {
    note('\n══ 问题没人答，人自己点了「再执行一轮」 ══');
    const added = JSON.parse(await say(`@work add-project ${JSON.stringify({ directory: path.join(root, '短信提醒'), create: true, reason: '提醒短信的名单和文案放这里' })}`));
    assert.ok(added.project?.id, `Being 登记的项目没有建出来：${JSON.stringify(added)}`);
    const title = '给报名的人发提醒短信';
    const made = await task('note', { title, checks: ['名单上每个人都收到一条'], projectId: added.project.id });
    const firstRun = await task('dispatch', { item_id: made.item_id, executor: 'codex', instruction: '先把名单整理成一列手机号，不要发出去', touches: [], touches_reason: '这一步只整理名单，不发' });
    note(`Being 第一次派给 Codex → ${JSON.stringify(firstRun).slice(0, 400)}`);
    check(`Being 第一次派给执行器，起了一次执行 ${firstRun.run_id}`, firstRun.ok && firstRun.run_id);
    await openWork();
    await view('全部');
    const board = async () => (await task('board', { view: 'all' })).items?.find(item => item.item_id === made.item_id);
    let now;
    await until(async () => { now = await board(); return now && /失败|失联/.test(now.stateReason); }, '第一轮结束', Number(process.env.S7A_RUN_WAIT || 240_000), 1000);
    note(`第一轮结束后 Being 读到：${now.label}（${now.stateReason}）`);
    const asked = await task('dispatch', { item_id: made.item_id, executor: 'codex', instruction: '给名单上每个人发提醒短信', touches: ['outward'] });
    check(`Being 再派被拦下，开了一张卡 ${asked.decision_id}`, asked.error?.code === 'threshold_ask' && asked.decision_id);
    await rowOf(title).getByRole('button').first().click();
    await cards.first().waitFor();
    const before = await shot('50-start-before', '人只是打开这件任务：卡还在，上面有「再执行一轮」');
    check('只打开不点：卡还在，四个按钮都在，上面有「再执行一轮」', (await cards.count()) === 1 && ['这次可以', '不行', '这一类以后你自己定', '先不决定', '再执行一轮'].every(name => before.includes(name)) && !before.includes('已作废'));
    await page.getByRole('button', { name: '再执行一轮', exact: true }).click();
    const gone = page.getByText('已作废', { exact: true });
    await gone.waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    const after = await shot('51-start-after', '人点了「再执行一轮」以后');
    const lineText = flat(await page.locator('p').filter({ has: gone }).first().locator('xpath=..').innerText());
    await part(section('decision'), '52-start-withdrawn-line', '作废的那一行');
    check(`第 4 条 · 卡变成的那一行说的是按钮上的名字：${lineText}`, (await cards.count()) === 0 && lineText.startsWith('已作废：') && lineText.endsWith('你自己点了「再执行一轮」，这个问题不用再答'));
    const events = await updates();
    await part(section('events'), '53-start-updates', '点了以后的动态');
    printUpdates(events);
    check('第 4 条 · 动态里作废那一条、等待结束那一条说的也是「再执行一轮」', events.some(row => /^你：决定作废：/.test(row.said) && row.detail.startsWith('你自己点了「再执行一轮」') && row.detail.includes('三个选项一个都没有选'))
      && events.some(row => row.said === '你：不用再等你点头了' && row.detail === '你自己点了「再执行一轮」，那张卡作废了。'));
    check('第 4 条 · 这一页上没有「开始」这个按钮上没有的名字，也没有工程话', !after.includes('「开始」') && !jargon.test(after));
    check('点了以后：页面上没有「已定」', !after.includes('已定：'));
  }

  if (process.env.S7A_PAUSE) { note(`停在这里，窗口开着，调试口 ${debugPort}。建出 ${path.join(root, 'go')} 这个文件就继续。`); await until(() => existsSync(path.join(root, 'go')), '继续的信号', 3_600_000, 500); }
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
  if (!process.env.S7A_KEEP) await rm(root, { recursive: true, force: true });
  else note(`留着现场：${root}`);
}
const bad = lines.filter(([, ok]) => !ok);
console.log(`\n${lines.length} 行对照，${bad.length} 行没过${failed ? '；中途中断' : ''}。`);
process.exit(failed || bad.length ? 1 : 0);
