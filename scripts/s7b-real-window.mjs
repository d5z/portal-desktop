// S7b：任务服务自己写下的字，在真的客户端窗口里看一遍，截图并把图上的字另存一份。起法照 scripts/s7a-real-window.mjs。
//
// 看的是 SPEC-S7b 第 1 节的第 1、2、5、6 条（第 3 条的来源标签顺带看）：
//   第 1 条：Being 带 handoff:"any" 放回的那件，卡片上的理由句开头是「交出来等人接：」；不带的还是「放回排队：」。
//   第 2 条：动态是任务服务写下时就有的人话。同一件任务，页面上的每一条和 Being 经 @work events 读回来的标题逐条相同。
//   第 5 条：Codex 那一轮失败，「这一路做过什么」里点开那一轮、再点开「详细」，看得到执行器的原话。
//   第 6 条：动态里写「开始执行：Codex」「派给 Codex 执行，我负责」；项目登记那一条只写末段目录名，整段路径在「详细」里。
//
// 起的东西：
//   - 客户端：这个仓库的主进程、预加载和界面，用 electron-forge start 起（没有打成 .app），在前台起，脚本结束前自己收掉。
//   - 门户：客户端自己起的 resources/heart-portal。
//   - Heart：这里的一个替身，只转发「Being 说的 @task / @work …」并收回调。它不跑模型。真的 Heart 没有连。
//
// 退出码：每一行对照都过才是 0。
//
// 用法（HOME 必须是临时目录，脚本自己会查）：
//   HOME=$(mktemp -d) node scripts/s7b-real-window.mjs [场景…]
// 场景：board（第 1、2、3、6 条，不用执行器）、run（第 5、6 条，从界面把一件任务派给 Codex；临时 HOME 里它没有登录，这一轮会失败）。不写就都跑。
// 截图和每张图上的字放在 test-results/s7b/。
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

const scenes = process.argv.slice(2).length ? process.argv.slice(2) : ['board', 'run'];
const realHome = os.userInfo().homedir;
if (os.homedir() === realHome) { console.error('HOME 指着真实的家目录。这个脚本只在临时 HOME 下跑：HOME=$(mktemp -d) node scripts/s7b-real-window.mjs'); process.exit(2); }
const binary = path.resolve('resources/heart-portal');
if (!existsSync(binary)) { console.error(`没有 ${binary}：先跑 npm run build:portal`); process.exit(2); }
if (!existsSync('desktop/generated')) { console.error('没有 desktop/generated：先跑 npm run prepare:desktop'); process.exit(2); }
// D1 起说明书开头不再是「只用 @task 加 JSON。」。第一句从 work-task.ts 读出来比，不手抄。
const taskManualFirst = /export const taskManual = `([^。]*。)/.exec(await readFile(path.resolve('desktop/shared/work-task.ts'), 'utf8'))?.[1];
if (!taskManualFirst) throw new Error('work-task.ts 里读不出 taskManual 的第一句');

const output = path.resolve('test-results/s7b');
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

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 's7b-window-')));
const profile = path.join(root, 'profile'), workspace = path.join(root, 'workspace');
await mkdir(workspace, { recursive: true });
const being = 'fixture', token = 's7b-window-fixture';

// ── Heart 的替身 ──
const callbacks = [], pending = new Map();
let relay, nextId = 0;
const heart = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const url = new URL(request.url, 'http://heart');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.pathname.endsWith('/api/callback')) { callbacks.push(JSON.parse(raw)); return json({}, 202); }
  if (url.pathname.endsWith('/api/status')) return json({ being_name: 'Air', description: 'S7b 的替身 Heart，不跑模型。' });
  if (url.pathname.endsWith('/health')) return json({ status: 'ok', commit: 's7b' });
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
    await window.beings.save({ ...settings, ...input, portalName: 's7b-window', allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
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

  /** Being 经 @work events 读回一件任务的动态。回来的是任务服务存着的原样。 */
  const readBack = async workId => {
    const text = await say(`@work events ${JSON.stringify({ ...(workId ? { workId } : {}), limit: 200 })}`);
    try { return JSON.parse(text).events; } catch { throw new Error(`@work events 回来的不是 JSON：${text.slice(0, 300)}`); }
  };
  /** 页面上一条动态里的那句话：去掉前面的「谁：」。 */
  const sentence = row => row.said.slice(row.said.indexOf('：') + 1);
  /** 任务服务以前写的标题和句子。Being 读回来的、页面上显示的，都不该再有。 */
  const oldWords = /交代去向：|门槛放行：|授权规则生成：|授权规则撤销：|进入等待：等你点头|结束等待：等你点头|关键词命中|申报过的条目|人点了「开始」|开始执行：(?:codex|internal)|派给Codex|可能还有副作用在跑/;
  const tight = text => (text || '').replace(/\s+/g, ' ').trim();
  /** 页面是隔一会儿去读一次任务服务的。等它上面这件任务的动态跟上，再把两边都拿回来：Being 读到的，和页面上的。 */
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
  const caughtUp = async workId => {
    const read = await readBack(workId);
    await until(async () => (await updates()).length >= listed(read).length, `页面上的动态跟上任务服务（${listed(read).length} 条）`, 30_000, 300).catch(error => note(String(error.message)));
    await page.waitForTimeout(300);
    return { read, shown: await updates() };
  };
  /** 页面上的动态和 Being 读回来的逐条对一遍。Being 读到的是全部；对的是其中页面列出的那些（见 listed）。 */
  const sameAsRead = (what, shown, all) => {
    note(`Being 经 @work events 读回「${what}」的 ${all.length} 条：`);
    for (const event of all) note(`  · [${event.source}] ${event.title}${event.detail ? ` ｜ ${tight(event.detail).slice(0, 160)}` : ''}`);
    const read = listed(all);
    const differ = shown.map((row, index) => [sentence(row), read[index]?.title]).filter(([page, record]) => page !== record);
    check(`第 2 条 · 「${what}」：页面上的 ${shown.length} 条动态和 Being 读回来的 ${all.length} 条里页面列出的 ${read.length} 条，标题逐条相同${differ.length ? `；不同的：${JSON.stringify(differ)}` : ''}`, shown.length === read.length && shown.length > 0 && !differ.length);
    // 下面那句也一样。执行器的报错翻成人话的那一种是页面自己的：原话折在「详细」里，折着的那句和 Being 读到的相同。
    const details = shown.map((row, index) => [tight(row.folded || row.detail), tight(read[index]?.detail)]).filter(([page, record]) => page !== record);
    check(`第 2 条 · 「${what}」：标题下面那句也逐条相同${details.length ? `；不同的：${JSON.stringify(details)}` : ''}`, !details.length);
    check(`第 2 条 · 「${what}」：Being 读回来的字里没有以前的写法`, !oldWords.test(all.map(event => `${event.title} ${event.detail || ''}`).join('\n')));
    return all;
  };
  const sourceNames = { self_report: '做的人自己说的', verified: '核对过的', human_confirmed: '人确认的', external_receipt: '系统记下的' };
  const pageText = () => page.evaluate(() => document.body.innerText);

  if (scenes.includes('board')) {
    note('\n══ 看板：交出来等人接、写下时就是人话的动态、项目登记 ══');
    const replies = {};
    const step = async (name, verb, body) => { replies[name] = await task(verb, body); note(`@task ${verb} ${JSON.stringify(body)}\n  → ${JSON.stringify(replies[name]).slice(0, 600)}`); return replies[name]; };
    await step('here', 'here');

    // 第 1 条：同一个动词、同一个结果，差的只是带不带 handoff。
    const photos = await step('photos', 'note', { title: '整理上次活动的照片', checks: ['挑出 20 张能公开的'] });
    await step('photos-go', 'dispatch', { item_id: photos.item_id, executor: 'self', touches: [], touches_reason: '只在本机挑照片' });
    const keptReason = '先做急的，这件我晚点再接着做';
    const kept = await step('photos-drop', 'end', { item_id: photos.item_id, outcome: 'drop', reason: keptReason });
    const sheet = await step('sheet', 'note', { title: '核对报名表的导出', checks: ['导出的行数和后台一致'] });
    await step('sheet-go', 'dispatch', { item_id: sheet.item_id, executor: 'self', touches: [], touches_reason: '只读导出的表' });
    const givenReason = '我读不了后台的导出表，要有后台权限的人来接';
    const given = await step('sheet-drop', 'end', { item_id: sheet.item_id, outcome: 'drop', handoff: 'any', reason: givenReason });
    check(`第 1 条 · Being 带 handoff:"any" 放回，它读到的理由是：${given.stateReason}（状态词「${given.label}」）`, given.ok && given.stateReason === `交出来等人接：${givenReason}` && given.label === '排队中');
    check(`第 1 条 · Being 只说放回，它读到的理由是：${kept.stateReason}（状态词「${kept.label}」）`, kept.ok && kept.stateReason === `放回排队：${keptReason}` && kept.label === '排队中');
    await openWork();
    await view('全部');
    await page.waitForTimeout(1500);
    await shot('10-board-all', '看板 · 全部：两件放回的任务，一件交出来了，一件没有');
    const givenLines = await under('核对报名表的导出'), keptLines = await under('整理上次活动的照片');
    await part(rowOf('核对报名表的导出'), '11-card-handed-over', '带 handoff 放回的那一行');
    await part(rowOf('整理上次活动的照片'), '12-card-put-back', '只说放回的那一行');
    check(`第 1 条 · 带 handoff 的那一行，理由句是：${givenLines.join(' ｜ ')}`, givenLines.length === 1 && givenLines[0] === `交出来等人接：${givenReason}。还没有人负责，打开它交给自己或别人`);
    check(`第 1 条 · 不带 handoff 的那一行，理由句没变：${keptLines.join(' ｜ ')}`, keptLines.length === 1 && keptLines[0] === `放回排队：${keptReason}`);
    const words = [flat(await rowOf('核对报名表的导出').innerText()).split(' ')[0], flat(await rowOf('整理上次活动的照片').innerText()).split(' ')[0]];
    check(`第 1 条 · 交出来的那行状态词是「待认领」，只说放回的那行还是「排队中」（UX7 起没人负责就叫待认领）：${words.join('、')}`, words[0] === '待认领' && words[1] === '排队中');
    await view('待认领');
    await page.waitForTimeout(600);
    await shot('13-board-unclaimed', '看板 · 待认领：交出来的那件在这里');
    check('第 1 条 · 交出来的那件在「待认领」里，只说放回的那件不在', await rowOf('核对报名表的导出').count() === 1 && await rowOf('整理上次活动的照片').count() === 0);
    await openTask('核对报名表的导出', '待认领');
    const handedHead = await headLines();
    const { read: handedRead, shown: handed } = await caughtUp(sheet.item_id);
    await shot('14-handed-over-detail', '交出来的那件：详情');
    check(`第 1 条 · 详情标题下面也是这一句：${handedHead.join(' ｜ ')}`, handedHead.some(line => line.startsWith(`交出来等人接：${givenReason}`)));
    await part(section('events'), '15-handed-over-updates', '交出来的那件：动态');
    printUpdates(handed);
    sameAsRead('核对报名表的导出', handed, handedRead);
    const ended = handedRead.find(event => event.type === 'turn_ended');
    check(`第 1 条 · 「交给别人接」记在那一条动态的字段里（handoff=${ended?.handoff}），标题就是「${ended?.title}」`, ended?.handoff === 'any' && ended?.title === '先不做了，放回去');

    // 第 2 条：一件开工前要问的事，从拦下到点头。
    const mail = await step('mail', 'note', { title: '给报名的人发确认邮件', checks: ['每个报名的人都收到一封'] });
    const stopped = await step('mail-go', 'dispatch', { item_id: mail.item_id, executor: 'self', touches: ['outward'] });
    check(`第 2 条 · Being 的派发被拦下（${stopped.error?.code}），回包里没有以前的写法`, stopped.error?.code === 'threshold_ask' && !oldWords.test(JSON.stringify(stopped)));
    await openTask('给报名的人发确认邮件', '该我动');
    const { read: heldRead, shown: held } = await caughtUp(mail.item_id);
    await shot('20-held-detail', '被拦下的那件：详情');
    await part(section('events'), '21-held-updates', '被拦下以后的动态');
    printUpdates(held);
    check('第 2 条 · 拦下那一条：「系统：这件事要你点头才能开工」', held.some(row => row.said === '系统：这件事要你点头才能开工' && /在上面的「决定」里选一个/.test(row.detail)));
    sameAsRead('给报名的人发确认邮件（被拦下）', held, heldRead);
    await cards.filter({ hasText: '要开工，会碰到' }).first().getByRole('button', { name: '这一类以后你自己定', exact: true }).click();
    await page.waitForTimeout(2000);
    const { read: passedRead, shown: after } = await caughtUp(mail.item_id);
    await shot('22-passed-detail', '点了「这一类以后你自己定」以后的详情');
    await part(section('events'), '23-passed-updates', '点了以后的动态');
    printUpdates(after);
    sameAsRead('给报名的人发确认邮件（点头以后）', after, passedRead);
    check('第 2 条 · Being 读到的规则那一条不带编号，编号在 threshold.rules 里', passedRead.some(event => event.type === 'rule_created' && !/rule_/.test(`${event.title}${event.detail}`) && /^rule_/.test(event.threshold?.rules?.[0] || '')));
    // 第 3 条：系统自己写的两条，来源是「系统记下的」。
    const system = after.filter(row => /^系统：(不用先问你，可以开工|开始执行：)/.test(row.said)).map(row => [row.said, row.meta.split(' ')[0]]);
    check(`第 3 条 · 系统自己写的两条，来源都是「系统记下的」：${JSON.stringify(system)}`, system.length === 2 && system.every(([, tag]) => tag === '系统记下的'));
    check('第 3 条 · 页面上每一条的来源标签，和 Being 读到的来源是同一个', after.every((row, index) => row.meta.split(' ')[0] === sourceNames[passedRead[index]?.source]));
    // Being 接着把这一轮交代掉：停下来问一句。
    await step('mail-ask', 'end', { item_id: mail.item_id, outcome: 'ask', question: '确认邮件用哪个发件人？', options: [
      { label: '活动组的公共邮箱', consequence: '回信大家都看得到' }, { label: '我自己的邮箱', consequence: '回信只到我这里' }], reason: '两个邮箱都能发' });
    await openTask('给报名的人发确认邮件', '该我动');
    const { read: askedRead, shown: asked } = await caughtUp(mail.item_id);
    await part(section('events'), '24-asked-updates', 'Being 停下来问了一句以后的动态');
    printUpdates(asked);
    // S7d 第 7 条：这一条紧跟在同一个问题的决定卡后面，说的是同一件事，动态里不再列它；Being 读回来的里面它还在。
    check('第 2 条 · Being 停下来问的那一条「先停下，有件事要问你」：Being 读得到，页面动态里不再重复列（前面已经有同一个问题的决定卡）',
      askedRead.some(event => event.title === '先停下，有件事要问你') && !asked.some(row => row.said.includes('先停下，有件事要问你')) && asked.some(row => row.said === 'Being：待你决定：确认邮件用哪个发件人？'));
    sameAsRead('给报名的人发确认邮件（问了一句以后）', asked, askedRead);
    const heldPage = await pageText();
    check('第 2 条 · 这一页上没有工程话，也没有以前的写法', !jargon.test(heldPage) && !oldWords.test(heldPage));

    // 第 6 条：Being 登记一个目录。窗口在后台的时候登记的，回到前台，顶上那一行里有它。
    await openWork();
    // 顶上那一行是「N 条新动态」；点开以后才是列表（role=status），「知道了」在列表底下。
    const catchUp = () => page.getByRole('button', { name: /^\d+ 条新动态/ });
    const banner = () => page.getByRole('status', { name: '新动态', exact: true });
    if (await catchUp().count()) {
      if ((await catchUp().getAttribute('aria-expanded')) !== 'true') await catchUp().click();
      await banner().getByRole('button', { name: '知道了', exact: true }).click();
    }
    await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));
    const directory = path.join(root, '客户资料', '活动报名');
    const added = JSON.parse(await say(`@work add-project ${JSON.stringify({ directory, create: true, reason: '活动报名的页面和素材都放这里' })}`));
    assert.ok(added.project?.id, `Being 登记的项目没有建出来：${JSON.stringify(added)}`);
    const whole = added.project.directory;
    note(`Being 登记的目录：${whole}`);
    const registered = (await readBack()).filter(event => event.type === 'project_registered').at(-1);
    check(`第 6 条 · Being 读到的那一条：「${registered?.title}」；整段路径在 project.directory 里`, registered?.title === 'Being 登记了项目目录：活动报名' && registered?.project?.directory === whole);
    await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
    await catchUp().waitFor();
    await catchUp().click();
    await banner().waitFor();
    await page.waitForTimeout(500);
    const row = banner().getByRole('listitem').filter({ hasText: '登记了项目目录' }).last();
    const more = row.locator('details');
    const line = flat(await row.locator('div > span').first().innerText());
    await shot('30-banner-registered', '顶上那一行点开：项目登记那一条只写末段目录名，「详细」折着');
    await part(banner(), '31-banner-registered-folded', '顶上那一行本身：「详细」折着');
    check(`第 6 条 · 项目登记那一条写的是：${line}`, line === 'Being：Being 登记了项目目录：活动报名');
    check('第 6 条 · 整段路径没点开时看不见', await more.count() === 1 && !(await more.first().evaluate(node => node.open)) && !(await banner().innerText()).includes(path.dirname(whole)));
    await more.locator('summary').click();
    await page.waitForTimeout(300);
    await part(banner(), '32-banner-registered-open', '点开「详细」：整段路径');
    const shownPath = flat(await more.locator('span').first().innerText());
    check(`第 6 条 · 点开「详细」看到的是整段路径：${shownPath}`, shownPath === whole);
    await banner().getByRole('button', { name: '知道了', exact: true }).click();
    await writeFile(path.join(output, 'board-replies.json'), JSON.stringify(replies, null, 2));
  }

  if (scenes.includes('run')) {
    note('\n══ 从界面把一件任务派给 Codex：动态里的名字、失败那一轮的原话 ══');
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
    const executor = process.env.S7B_EXECUTOR || 'Codex';
    check(`界面上「${executor}」能派（可执行的：${ready.join('、') || '没有'}）`, ready.includes(executor));
    const title = '写一个 hello.txt';
    const typed = `让${/^[A-Za-z]/.test(executor) ? ' ' : ''}${executor} ${title}（单独开一个空目录做），做到 hello.txt 里只有 hello 这一个词`;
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
    await shot('40-run-doing', '刚派出时的看板');
    let last = first;
    await until(async () => { last = await state(); return last && last.split(' ')[0] !== first.split(' ')[0]; }, '任务行上的状态词变了', Number(process.env.S7B_RUN_WAIT || 240_000), 1000).catch(error => note(String(error.message)));
    note(`任务行（等到的）：${last}`);
    await shot('41-run-after', '执行器回报以后的看板');
    await row.getByRole('button').first().click();
    await page.locator('#work-task-title').waitFor();
    await page.waitForTimeout(1500);
    await shot('42-run-detail', '这件任务的详情');
    const head = page.locator('article[aria-labelledby="work-task-title"] > header').first();
    const lines = await headLines();
    const raw = await head.locator('details q').first().textContent().catch(() => '') || '';
    note(`标题下面：${lines.join(' ｜ ')}`);
    note(`执行器的原话（标题下面折着的）：${raw}`);
    // 临时 HOME 里 Codex 没有登录，所以这一轮应该是失败的。它要是做成了，下面看失败那一轮的几行都不过。
    check(`这一轮是失败的（标题下面：${lines[0]}）`, /^上一轮失败：/.test(lines[0] || '') && raw.length > 20);

    // 第 6 条：动态里的名字。
    const taskId = (await task('board', { view: 'all' })).items?.find(item => item.title === title)?.item_id;
    assert.ok(taskId, 'Being 的看板里没有这件任务');
    const { read, shown: events } = await caughtUp(taskId);
    await part(section('events'), '43-run-updates', '这件任务的动态');
    printUpdates(events);
    const started = events.find(row => /开始执行/.test(row.said));
    check(`第 6 条 · 开始执行那一条写的是界面上的名字：${started?.said}`, started?.said === `系统：开始执行：${executor}`);
    // S7c 第 4 条把这一条的句子从「负责人改为 你」改成了「你交给 <执行器界面名> 去做」；S7d 第 8 条再改成「交给 <执行器界面名> 去做」
    //（前面的「你：」是说话人），下面那句「派给 <执行器界面名> 执行，我负责」不再写。理由还在负责人上，交接面板照旧显示（见下）。
    const owner = events.find(row => /交给 .*去做/.test(row.said));
    check(`第 6 条 · 负责人那一条：${owner?.said} ｜ 下面那句：${owner?.detail || '（没有）'}`, owner?.said === `你：交给 ${executor} 去做` && owner?.detail === '');
    check('第 6 条 · 这一页上没有内部名、没有贴在一起的中英文', !/开始执行：(?:codex|internal)|派给Codex|Codex执行/.test(await pageText()));
    check(`第 3 条 · 开始执行那一条的来源是「${started?.meta.split(' ')[0]}」`, started?.meta.split(' ')[0] === '系统记下的');
    sameAsRead(title, events, read);

    // 第 5 条：「这一路做过什么」里那一轮，点开，再点开「详细」。
    const history = section('history');
    const round = history.locator('[data-testid="work-rounds"] > details').first();
    await part(history, '44-rounds-closed', '这一路做过什么：第 1 轮，没点开');
    const summary = flat(await round.locator('> summary').innerText());
    check(`第 5 条 · 第 1 轮那一行：${summary}`, summary.startsWith('第 1 轮') && summary.includes(executor));
    await round.locator('> summary').click();
    await page.waitForTimeout(300);
    await part(history, '45-round-open', '点开第 1 轮：人话一句，「详细」折着');
    const more = round.locator('details');
    const plain = (await round.locator('> p').allInnerTexts()).map(flat);
    note(`第 1 轮点开以后：${plain.join(' ｜ ')}`);
    check(`第 5 条 · 点开第 1 轮，里面有一句人话：${plain[0]}`, plain.includes('执行器没有登录，需要你先登录一次'));
    check('第 5 条 · 里面有「详细」，没点开时原话看不见', await more.count() === 1 && flat(await more.locator('summary').innerText()) === '详细' && !(await more.locator('q').isVisible()));
    await more.locator('summary').click();
    await page.waitForTimeout(300);
    await part(history, '46-round-detail-open', '点开「详细」：执行器的原话');
    const shown = await more.locator('q').isVisible() ? flat(await more.locator('q').innerText()) : '';
    note(`「详细」里：${shown}`);
    check('第 5 条 · 点开「详细」看到的是执行器的原话，和标题下面折着的那句一字不差', shown.length > 20 && shown === flat(raw));
    await shot('47-run-detail-rounds-open', '详情整页：那一轮和「详细」都点开了');
    const finished = read.find(event => event.type === 'run_finished');
    check('第 5 条 · Being 读到的执行结束那一条里也是这句原话', tight(finished?.detail).length > 20 && flat(raw).startsWith(tight(finished.detail).slice(0, 200)));

    // 第 6 条：交接面板里写的负责人理由。
    await page.locator('article[aria-labelledby="work-task-title"]').getByRole('button', { name: /^负责人：/ }).first().click();
    const handoff = page.getByRole('dialog', { name: /^交接/ });
    await handoff.waitFor();
    await page.waitForTimeout(400);
    const current = flat(await handoff.locator('p').filter({ hasText: '现在的负责人' }).first().innerText());
    await part(handoff, '48-handoff-panel', '交接面板：现在的负责人和理由');
    check(`第 6 条 · 交接面板写的是：${current}`, current === `现在的负责人：你（派给 ${executor} 执行，我负责）`);
    await page.keyboard.press('Escape');
  }

  check(`这一趟里 Being 读到的每一段回话（${said.length} 段）和门户推回 Heart 的每一次回调（${callbacks.length} 次）里，都没有以前的写法`, !oldWords.test(JSON.stringify(said)) && !oldWords.test(JSON.stringify(callbacks)));

  if (process.env.S7B_PAUSE) { note(`停在这里，窗口开着，调试口 ${debugPort}。建出 ${path.join(root, 'go')} 这个文件就继续。`); await until(() => existsSync(path.join(root, 'go')), '继续的信号', 3_600_000, 500); }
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
  if (!process.env.S7B_KEEP) await rm(root, { recursive: true, force: true });
  else note(`留着现场：${root}`);
}
const bad = lines.filter(([, ok]) => !ok);
console.log(`\n${lines.length} 行对照，${bad.length} 行没过${failed ? '；中途中断' : ''}。`);
process.exit(failed || bad.length ? 1 : 0);
