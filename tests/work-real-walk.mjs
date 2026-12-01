// SPEC-UX10：用 Air 的真实任务文件把 Work 的每个入口点一遍。
// 起法和 scripts/s7a-real-window.mjs 一样（真客户端 + 临时 userData + Heart 替身），
// 因为 tests/work-matrix-preview.mjs 只渲染样例，不会走到 WorkItems.read()。
//
// 用法（HOME 必须是临时目录）：
//   HOME=$(mktemp -d) node tests/work-real-walk.mjs
// 截图和 report.json 在 test-results/real-walk/。
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const realHome = os.userInfo().homedir;
if (os.homedir() === realHome) {
  console.error('HOME 指着真实的家目录。HOME=$(mktemp -d) node tests/work-real-walk.mjs');
  process.exit(2);
}
const air = process.env.UX10_AIR || '/Users/d5/workspace/task-v1/air-real';
const itemsSource = path.join(air, 'items.json');
const projectsSource = (await readFileNames(air)).find(name => name !== 'items.json' && name.endsWith('.json'));
if (!existsSync(itemsSource) || !projectsSource) {
  console.error(`air-real 里缺 items.json 或项目列表：${air}`);
  process.exit(2);
}
const binary = path.resolve('resources/heart-portal');
if (!existsSync(binary)) { console.error(`没有 ${binary}：先跑 npm run build:portal`); process.exit(2); }
if (!existsSync('desktop/generated')) { console.error('没有 desktop/generated：先跑 npm run prepare:desktop'); process.exit(2); }

const output = path.resolve('test-results/real-walk');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ux10-walk-')));
const profile = path.join(root, 'profile');
const workspace = path.join(root, 'workspace');
await mkdir(workspace, { recursive: true });
const being = 'fixture';
const token = 'ux10-walk-fixture';

const until = async (met, what, ms = 30_000, every = 200) => {
  for (const end = Date.now() + ms; !(await met());) {
    if (Date.now() > end) throw new Error(`一直没等到：${what}`);
    await new Promise(resolve => setTimeout(resolve, every));
  }
};

const heart = createServer((request, response) => {
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  const url = new URL(request.url || '/', 'http://heart');
  if (url.pathname.endsWith('/api/callback')) { response.writeHead(202); response.end('{}'); return; }
  if (url.pathname.endsWith('/api/status')) return json({ being_name: 'Air', description: 'UX10 走查的替身 Heart，不跑模型。' });
  if (url.pathname.endsWith('/health')) return json({ status: 'ok', commit: 'ux10' });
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
    if (!greeted) { greeted = true; socket.send(JSON.stringify({ ok: true, being_id: being, relay_keepalive: 'text-v1' })); return; }
    if (message.type === 'keepalive') socket.send(JSON.stringify({ type: 'keepalive_ack' }));
  });
});
await new Promise(resolve => heart.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${heart.address().port}/${being}`;
const fileName = createHash('sha256').update(endpoint).digest('hex') + '.json';
await mkdir(path.join(profile, 'work-projects', 'items'), { recursive: true });
await copyFile(itemsSource, path.join(profile, 'work-projects', 'items', fileName));
await copyFile(path.join(air, projectsSource), path.join(profile, 'work-projects', fileName));
const seeded = JSON.parse(await readFile(itemsSource, 'utf8'));
console.log(`endpoint ${endpoint}`);
console.log(`放入 ${fileName}：${seeded.items.length} 件任务，${seeded.goals.length} 个目标，${seeded.events.length} 条事件`);

const debugPort = 9400 + Math.floor(Math.random() * 400);
const { HEART_PORTAL_EXTERNAL_TOOL: _external, ...clientEnv } = process.env;
let client, browser, page, clientLog = '';
const stopClient = async () => {
  await browser?.close().catch(() => {});
  if (client && client.exitCode === null) {
    try { process.kill(-client.pid, 'SIGTERM'); } catch { /* 已经退了。 */ }
    await Promise.race([new Promise(resolve => client.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 8000))]);
    try { process.kill(-client.pid, 'SIGKILL'); } catch { /* 已经退了。 */ }
  }
};

const steps = [];
const pageErrors = [];
const consoleErrors = [];
const navigations = [];
let shotIndex = 0;

const fallbackText = async () => {
  if (!page) return '';
  const text = await page.locator('body').innerText().catch(() => '');
  const hits = ['这一块没显示出来', '页面加载未完成，请重新加载'].filter(line => text.includes(line));
  return hits.join(' | ');
};

const shot = async (name, wide = true) => {
  const file = path.join(output, `${String(++shotIndex).padStart(2, '0')}-${name}${wide ? '' : '-520'}.png`);
  await page.screenshot({ path: file }).catch(error => console.log(`截图失败 ${name}: ${error.message}`));
  const textFile = file.replace(/\.png$/, '.txt');
  const text = await page.locator('body').innerText().catch(() => '');
  await writeFile(textFile, text).catch(() => {});
  return path.relative(process.cwd(), file);
};

const step = async (entry, action, { narrow = false } = {}) => {
  const from = { page: pageErrors.length, console: consoleErrors.length, nav: navigations.length };
  let thrown = '';
  try { await action(); }
  catch (error) { thrown = error instanceof Error ? error.message : String(error); }
  await page.waitForTimeout(250).catch(() => {});
  const errors = [];
  if (thrown) errors.push(thrown);
  errors.push(...pageErrors.slice(from.page).map(line => `pageerror: ${line}`));
  errors.push(...consoleErrors.slice(from.console).map(line => `console: ${line}`));
  errors.push(...navigations.slice(from.nav).map(url => `reload: ${url}`));
  const fallback = await fallbackText();
  if (fallback) errors.push(`兜底: ${fallback}`);
  const result = errors.length ? 'fail' : 'pass';
  const screenshot = page ? await shot(entry.replace(/[^\w\u4e00-\u9fff-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)) : '';
  let narrowShot = '';
  if (narrow && page && result === 'pass') {
    await page.setViewportSize({ width: 520, height: 800 }).catch(() => {});
    await page.waitForTimeout(200);
    narrowShot = await shot(entry.replace(/[^\w\u4e00-\u9fff-]+/g, '-').replace(/^-|-$/g, '').slice(0, 50), false);
    await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
  }
  steps.push({ entry, result, errors, screenshot, ...(narrowShot ? { narrow: narrowShot } : {}) });
  console.log(`${result === 'pass' ? '✓' : '✗'} ${entry}${errors.length ? ' — ' + errors[0].slice(0, 180) : ''}`);
  return result === 'pass';
};

const openDetails = async () => {
  for (let guard = 0; guard < 40; guard++) {
    const summary = page.locator('details:not([open]) > summary').first();
    if (!await summary.count()) return;
    await summary.scrollIntoViewIfNeeded().catch(() => {});
    if (!await summary.isVisible().catch(() => false)) return;
    await summary.click();
    await page.waitForTimeout(80);
  }
};

const dismiss = async () => {
  for (const name of ['不换了', '不取消了', '不删了', '不留了', '不发了', '知道了', '先不删', '取消', '不改了']) {
    const button = page.getByRole('button', { name, exact: true }).first();
    if (await button.count() && await button.isVisible().catch(() => false)) { await button.click(); return; }
  }
  await page.keyboard.press('Escape').catch(() => {});
};

try {
  client = spawn('npx', ['electron-forge', 'start', '--', `--remote-debugging-port=${debugPort}`, '--use-mock-keychain'],
    { env: { ...clientEnv, PORTAL_DESKTOP_USER_DATA: profile }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  client.stdout.on('data', chunk => { clientLog += chunk; });
  client.stderr.on('data', chunk => { clientLog += chunk; });
  await until(async () => (await fetch(`http://127.0.0.1:${debugPort}/json/version`).then(reply => reply.ok, () => false)), '客户端窗口起来', 120_000, 300);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  await until(() => Boolean(page = browser.contexts().flatMap(context => context.pages()).find(candidate => /localhost|beings:/.test(candidate.url()))), '客户端的页面');
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(`${message.text().slice(0, 300)} @ ${message.location().url}`); });
  page.on('response', response => { if (response.status() >= 400) console.log(`HTTP ${response.status()} ${response.url()}`); });
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForFunction(() => Boolean(window.beings));
  await page.evaluate(async input => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, ...input, portalName: 'ux10-walk', allowExec: true, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
    await window.beings.startPortal();
  }, { connectionLink: `${endpoint}/?token=${token}`, workspace });
  await until(async () => (await page.evaluate(() => window.beings.snapshot())).portal?.phase === 'connected', '门户连上', 60_000);
  const portal = await page.evaluate(() => window.beings.snapshot().then(shot => shot.portal));
  const openFiles = execFileSync('/usr/sbin/lsof', ['-p', String(portal.pid), '-Fn'], { encoding: 'utf8' }).split('\n').filter(line => line.startsWith('n/')).map(line => line.slice(1));
  const leaked = openFiles.filter(file => file.startsWith(`${realHome}/.heart-portal`) || file.startsWith(`${realHome}/Library`));
  console.log(leaked.length ? `门户打开了真实家目录下的文件：${leaked.join(', ')}` : '门户没有打开真实 ~/.heart-portal 或 ~/Library');

  const home = () => page.locator('[data-screen="home"]');
  const workHome = async () => {
    for (let hop = 0; hop < 4 && !await home().isVisible().catch(() => false); hop++) {
      const backToTasks = page.getByRole('button', { name: '回到任务', exact: true });
      const crumb = page.getByRole('button', { name: 'Work 首页', exact: true });
      const back = page.getByRole('button', { name: '返回', exact: true });
      if (await backToTasks.isVisible().catch(() => false)) await backToTasks.click();
      else if (await crumb.isVisible().catch(() => false)) await crumb.click({ force: true });
      else if (await back.isVisible().catch(() => false)) await back.click({ force: true });
      else await page.getByRole('button', { name: 'Work · 工作', exact: true }).click({ force: true });
      await page.waitForTimeout(300);
    }
    await home().waitFor();
    for (let guard = 0; guard < 6; guard++) {
      const openPeek = page.locator('[data-screen="home"] button[aria-expanded="true"][aria-label$="的预览"]');
      if (!await openPeek.count()) break;
      await openPeek.first().click({ force: true });
    }
    for (let guard = 0; guard < 8; guard++) {
      const more = page.locator('[data-screen="home"]').getByRole('button', { name: /^还有 \d+ 件$/ });
      if (!await more.count()) break;
      await more.first().click({ force: true });
    }
    const children = page.locator('[data-screen="home"] button[aria-expanded="false"][aria-label$="的子任务"]');
    for (let guard = 0; await children.count() && guard < 12; guard++) await children.first().click();
  };

  const openTask = async title => {
    await workHome();
    const button = page.locator('[data-screen="home"] button[data-row]').filter({ hasText: title }).first();
    await button.click();
    await page.locator('#work-task-title').waitFor();
  };

  await step('打开 Work', workHome, { narrow: true });

  await step('看法 · 按进度', async () => {
    const button = page.getByRole('group', { name: '看法' }).getByRole('button', { name: '按进度', exact: true });
    if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  }, { narrow: true });

  const titles = async () => {
    const nodes = page.locator('[data-screen="home"] button[data-row] span').first();
    const rows = page.locator('[data-screen="home"] button[data-row]');
    const found = [];
    for (let index = 0; index < await rows.count(); index++) {
      const title = (await rows.nth(index).locator('span').first().innerText()).trim();
      if (title && !found.includes(title)) found.push(title);
    }
    void nodes;
    return found;
  };
  const progressTitles = await titles();
  console.log(`按进度 ${progressTitles.length} 张卡：${progressTitles.join(' / ')}`);

  const seen = new Set();
  for (const title of progressTitles) {
    await step(`任务 · ${title}`, async () => {
      await openTask(title);
      await openDetails();
      const earlier = page.getByText(/更早的 \d+ 条动态/);
      if (await earlier.count()) {
        await earlier.first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(output, `process-${title.slice(0, 24).replace(/[^\w\u4e00-\u9fff-]+/g, '-')}.png`) }).catch(() => {});
      }
      await page.locator('#work-task-title').scrollIntoViewIfNeeded().catch(() => {});
      if (!seen.has(title)) {
        seen.add(title);
        const taskMore = () => page.locator('[data-screen="task"]').getByRole('button', { name: '更多', exact: true });
        if (await taskMore().count()) {
          await taskMore().click();
          const menu = page.getByRole('menu', { name: '更多任务操作' });
          await menu.waitFor();
          const labels = await menu.getByRole('menuitem').allInnerTexts();
          await page.keyboard.press('Escape');
          for (const label of labels.map(line => line.trim()).filter(Boolean)) {
            if (!await page.locator('#work-task-title').isVisible().catch(() => false)) await openTask(title);
            await taskMore().click();
            await page.getByRole('menuitem', { name: label, exact: true }).click();
            await page.waitForTimeout(200);
            const select = page.locator('form[role="dialog"] select, [role="dialog"] select').last();
            if (await select.count() && await select.isVisible().catch(() => false)) {
              const options = await select.locator('option').allInnerTexts();
              steps.push({ entry: `交接下拉 · ${title}`, result: 'pass', errors: [], options, screenshot: '' });
              console.log(`  交接下拉：${options.join(' | ')}`);
            }
            await dismiss();
          }
        }
      }
    }, { narrow: true });
  }

  await step('看法 · 按目标', async () => {
    await workHome();
    await page.getByRole('group', { name: '看法' }).getByRole('button', { name: '按目标', exact: true }).click();
  }, { narrow: true });
  const goalCardTitles = await titles();
  for (const title of goalCardTitles) {
    if (seen.has(title)) {
      await step(`按目标再点开 · ${title}`, async () => { await openTask(title); await page.getByRole('button', { name: '返回', exact: true }).click(); });
    }
  }

  const goalTitles = (seeded.goals || []).map(goal => goal.title);
  for (const title of goalTitles) {
    await step(`目标 · ${title}`, async () => {
      await workHome();
      await page.getByRole('group', { name: '看法' }).getByRole('button', { name: '按目标', exact: true }).click();
      await page.getByRole('button', { name: title, exact: true }).click();
      await page.locator('[data-screen="goal"]').waitFor();
      await openDetails();
      const change = page.getByRole('button', { name: '改', exact: true });
      if (await change.count()) {
        await change.click();
        const form = page.getByRole('form', { name: new RegExp(`交接「`) });
        await form.waitFor();
        const options = await form.locator('option').allInnerTexts();
        const recorded = { entry: `目标交接下拉 · ${title}`, result: 'pass', errors: [], options, screenshot: '' };
        steps.push(recorded);
        console.log(`${recorded.result === 'pass' ? '✓' : '✗'} 目标交接下拉 · ${title}：${options.join(' | ')}`);
        await page.getByRole('button', { name: '不改了', exact: true }).click();
      }
    }, { narrow: true });
  }

  await step('目标 · 更多里的删除（不确认）', async () => {
    await page.getByRole('button', { name: '更多目标操作' }).click();
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    const leave = page.getByRole('button', { name: '知道了', exact: true }).or(page.getByRole('button', { name: '先不删', exact: true }));
    await leave.first().click();
  });

  await step('目标页 · 已做完与已归档', async () => {
    const completed = page.locator('summary', { hasText: /^已做完/ });
    console.log(`已做完段 ${await completed.count()}（真实数据里没有已做完的目标）`);
    if (await completed.count()) await completed.first().click({ force: true });
    await page.getByRole('button', { name: '更多目标操作' }).click();
    await page.getByRole('menuitem', { name: '归档', exact: true }).click();
    await page.getByText('已归档。').waitFor();
    const section = page.locator('summary', { hasText: /^已归档/ });
    console.log(`归档后已归档段 ${await section.count()}，可见 ${await section.count() ? await section.first().isVisible().catch(() => false) : false}`);
    if (await section.count() && await section.first().isVisible().catch(() => false)) await section.first().click();
    const undo = page.getByRole('button', { name: '取消归档', exact: true }).or(page.getByRole('button', { name: '撤销', exact: true }));
    await undo.first().click();
  });

  await step('新建目标（不保存）', async () => {
    await workHome();
    await page.getByRole('button', { name: /^全部任务/ }).click();
    await page.getByRole('button', { name: '＋目标', exact: true }).click();
    await page.locator('#work-goal-editor-title').waitFor();
    const who = page.getByRole('group', { name: '谁来推进' });
    console.log(`新建目标里「谁来推进」：${(await who.innerText()).replace(/\s+/g, ' ')}`);
    await page.getByRole('button', { name: '取消', exact: true }).click();
  });

  await step('全部任务', async () => {
    await workHome();
    await page.getByRole('button', { name: /^全部任务/ }).click();
    await page.getByRole('list', { name: '全部的任务' }).waitFor();
  });

  await step('全部 · 负责人筛到待认领再回到所有人', async () => {
    await page.getByRole('combobox', { name: '负责人' }).selectOption({ label: '待认领' });
    await page.waitForTimeout(200);
    await page.getByRole('combobox', { name: '负责人' }).selectOption({ label: '所有人' });
  });

  await step('全部 · 打开一张卡的交接（不提交）', async () => {
    const owner = page.getByRole('button', { name: /点开交接/ }).first();
    if (!await owner.count()) { console.log('全部里没有「点开交接」'); return; }
    await owner.click();
    const form = page.locator('form[role="dialog"]').last();
    await form.waitFor();
    console.log(`卡上交接：${(await form.locator('option').allInnerTexts()).join(' | ')}`);
    await page.getByRole('button', { name: '不换了', exact: true }).click();
  });

  await step('规则与设置', async () => {
    await page.getByRole('button', { name: '规则与设置' }).click();
    await page.locator('#view-title', { hasText: '规则与设置' }).waitFor();
    await openDetails();
  });

  await step('顶栏 · 更多（不点会打开系统选目录的「添加项目目录」）', async () => {
    await workHome();
    await page.getByRole('button', { name: '更多', exact: true }).click();
    const menu = page.getByRole('dialog', { name: '更多' });
    await menu.waitFor();
    const labels = (await menu.getByRole('button').allInnerTexts()).map(line => line.replace(/\s+/g, ' ').trim());
    console.log(`顶栏更多：${labels.join(' | ')}`);
    await page.keyboard.press('Escape');
    if (labels.some(label => label.includes('导入'))) {
      await page.getByRole('button', { name: '更多', exact: true }).click();
      await page.getByRole('button', { name: /导入/ }).click();
      await page.waitForTimeout(500);
      const back = page.getByRole('button', { name: '返回', exact: true });
      if (await back.count()) await back.click();
      else await page.getByRole('button', { name: 'Work 首页', exact: true }).click();
    }
    await page.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('button', { name: '执行器连接', exact: true }).click();
    await page.getByRole('heading', { name: '执行器连接' }).first().waitFor();
    const closeSettings = page.getByRole('button', { name: '关闭设置', exact: true }).or(page.getByRole('button', { name: '关闭客户端设置', exact: true }));
    await closeSettings.first().click();
  });

  await step('左侧导航', async () => {
    for (const name of ['对话', '查找对话', '更多功能']) {
      const button = page.getByRole('button', { name, exact: true });
      if (!await button.count()) { console.log(`左侧没有「${name}」`); continue; }
      if (await button.isDisabled()) { console.log(`「${name}」不可用`); continue; }
      await button.click({ force: true });
      await page.waitForTimeout(300);
      if (name === '更多功能') {
        const close = page.getByRole('button', { name: '收起更多功能', exact: true });
        if (await close.count()) await close.click();
      }
    }
    await page.getByRole('button', { name: 'Work · 工作', exact: true }).click({ force: true });
    await home().waitFor();
  });

  await step('首页 · 新建的两种（不提交）', async () => {
    await workHome();
    await page.keyboard.press('Escape').catch(() => {});
    const create = page.getByRole('button', { name: '+ 新建', exact: true });
    await create.click({ force: true });
    const kinds = page.getByRole('group', { name: '新建什么' });
    await kinds.waitFor();
    await kinds.getByRole('button', { name: '一件事', exact: true }).click();
    await page.getByRole('textbox', { name: '一句话派任务', exact: true }).waitFor();
    await kinds.getByRole('button', { name: '一个目标', exact: true }).click();
    await page.getByRole('form', { name: '新建一个目标' }).waitFor();
    await create.click();
  });

  const failed = steps.filter(row => row.result === 'fail');
  const report = {
    endpoint,
    file: fileName,
    tasks: seeded.items.length,
    goals: seeded.goals.length,
    events: seeded.events.length,
    passed: failed.length === 0 && pageErrors.length === 0 && navigations.length === 0,
    note: consoleErrors.length ? '有 console error，见 consoleErrors。退出码只看步骤、pageerror、兜底文案和导航。' : '',
    pageErrors,
    consoleErrors,
    navigations,
    steps,
  };
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n${steps.length} 步，失败 ${failed.length}，pageerror ${pageErrors.length}，console error ${consoleErrors.length}，导航 ${navigations.length}`);
  console.log(`报告 ${path.relative(process.cwd(), path.join(output, 'report.json'))}`);
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  console.error(error);
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: false, error: String(error), log: clientLog.slice(-4000), steps, pageErrors, consoleErrors }, null, 2)).catch(() => {});
  process.exitCode = 1;
} finally {
  await stopClient();
  heart.close();
}

async function readFileNames(directory) {
  const { readdir } = await import('node:fs/promises');
  return readdir(directory);
}
