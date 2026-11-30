// SPEC-UX3 第 8 节：Work 首页在真窗口里的样子。用界面预览（web/work.tsx，?case=multi）在 Electron 里真渲染，
// 量 1280×800 一屏里放不放得下，按空格开收预览，切看法后重新载入还在不在，并把截图存到 UX3_SHOTS 指的目录。
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { build as rendererBuild } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';
import { launchDesktop } from './support/electron-lifecycle.mjs';

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-home-preview-')));
const shots = path.resolve(process.env.UX3_SHOTS || 'test-results/work-home');
const url = `${pathToFileURL(path.join(root, 'index.html'))}?case=multi`;
let app;
try {
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(root, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="work.css"><body><div id="root"></div><script src="work.js"></script></body></html>');
  await rendererBuild({ plugins: [browserAssets()], entryPoints: ['web/work.tsx'], bundle: true, write: true, format: 'iife', outfile: path.join(root, 'work.js'),
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' } });
  await writeFile(path.join(root, 'main.cjs'), `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(path.join(root, 'user-data'))});
    app.whenReady().then(() => new BrowserWindow({ width: 1280, height: 800, useContentSize: true }).loadURL(${JSON.stringify(url)}));
    app.on('window-all-closed', () => app.quit());
  `);
  app = await launchDesktop({ executablePath: electronPath, args: [path.join(root, 'main.cjs')], env: { ...process.env, PORTAL_DESKTOP_USER_DATA: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const cdp = await page.context().newCDPSession(page);
  // 视口大小和像素倍数由这里定，不看这台机器的屏幕有多大。
  const viewport = (width, height, scale) => cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  // 截图直接向浏览器要：画出来多少像素就是多少像素。存之前读 PNG 头，宽度必须是 1280 乘上要的倍数。
  const capture = async (name, scale) => {
    const image = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    assert.equal(image.readUInt32BE(16), 1280 * scale, `${name} 应该是 ${scale}x`);
    await writeFile(path.join(shots, name), image);
    return [image.readUInt32BE(16), image.readUInt32BE(20)];
  };
  const sizes = {};
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await viewport(1280, 800, 1);
  const lens = name => page.getByRole('group', { name: '看法', exact: true }).getByRole('button', { name, exact: true });
  const rows = group => page.locator(`section[data-group="${group}"] li[data-task]`);
  const box = locator => locator.evaluate(node => { const { top, bottom, left, right, height, width } = node.getBoundingClientRect(); return { top, bottom, left, right, height, width }; });
  const ready = async () => { await lens('按进度').waitFor(); await page.evaluate(() => document.fonts.ready); };
  await ready();

  // ⑧ 1280×800：顶栏现状句、派发框、「等你」的第 7 行都在一屏里。
  assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [1280, 800]);
  assert.equal(await lens('按进度').getAttribute('aria-pressed'), 'true', '默认按进度');
  const status = page.getByRole('status').filter({ hasText: '件在等你' });
  assert.equal(await status.textContent(), '7 件在等你 · 8 件在做');
  const bar = await box(status.locator('xpath=..')), dispatch = await box(page.getByRole('form', { name: '一句话派任务' }));
  assert.equal(await rows('waiting').count(), 7);
  const seventh = await box(rows('waiting').nth(6));
  const fold = { viewport: [1280, 800], bar, dispatch, seventh };
  console.log(`fold 1280x800: ${JSON.stringify(fold)}`);
  assert.equal(bar.height, 48, '顶栏一行高 48px');
  assert.equal(dispatch.height, 40, '派发框一行高 40px');
  for (const [name, rect] of Object.entries({ bar, dispatch, seventh })) assert.ok(rect.top >= 0 && rect.bottom <= 800, `${name} 不在 800px 以内：${JSON.stringify(rect)}`);
  sizes['ux3-fold-1280x800.png'] = await capture('ux3-fold-1280x800.png', 1);
  assert.deepEqual(sizes['ux3-fold-1280x800.png'], [1280, 800], '一屏，1x，不滚动');

  // 行：每一行都是 52px 高、两行字，没有第三行；标题和第二行都不换行。
  const measured = await page.locator('li[data-task]').evaluateAll(nodes => nodes.map(node => {
    const main = node.querySelector(':scope > button:not([aria-expanded])'), [title, meta] = main.children;
    return { height: node.getBoundingClientRect().height, lines: main.children.length, title: title.getBoundingClientRect().height, meta: meta.getBoundingClientRect().height,
      font: [getComputedStyle(title).fontSize, getComputedStyle(meta).fontSize], text: node.textContent };
  }));
  assert.ok(measured.length >= 18);
  for (const row of measured) assert.deepEqual([row.height, row.lines, row.title, row.meta, row.font], [52, 2, 20, 16, ['15px', '12px']], row.text);

  // ⑦ 空格开预览，再按一次收起；同时只开一个；Esc 收起；列表不跳走。
  const peeks = page.locator('li[data-task] [role="group"]');
  const main = index => rows('waiting').nth(index).locator(':scope > button:not([aria-expanded])');
  const tops = () => page.locator('li[data-task]').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
  const before = await tops();
  await main(1).focus();
  await page.keyboard.press('Space');
  assert.equal(await peeks.count(), 1);
  assert.equal(await rows('waiting').nth(1).locator('[role="group"]').count(), 1);
  assert.deepEqual(await tops(), before, '预览是浮层，列表不跳走');
  assert.equal(await rows('waiting').count(), 7, '按空格没有打开详情');
  await page.keyboard.press('Space');
  assert.equal(await peeks.count(), 0, '再按空格收起');
  await page.keyboard.press('Space');
  await main(3).focus();
  await page.keyboard.press('Space');
  assert.equal(await peeks.count(), 1, '同时只开一个');
  assert.equal(await rows('waiting').nth(3).locator('[role="group"]').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await peeks.count(), 0, 'Esc 收起');
  // 点「›」也开，里面有最近一条执行回报、检查通过数和「打开详情」。
  await page.locator('section[data-group="waiting"] li[data-task="work_sample_pricing"]').getByRole('button', { name: /的预览$/ }).click();
  const said = peeks.locator('p').first();
  console.log(`peek: ${JSON.stringify(await peeks.locator('p').allTextContents())}`);
  assert.match(await said.textContent(), /^定价页已经换成新版三档价格/);
  assert.equal(await peeks.locator('p').nth(1).textContent(), '检查 2/3 通过打开详情');
  const saidLines = await said.evaluate(node => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight));
  assert.ok(saidLines <= 3, `执行回报最多 3 行：${saidLines}`);
  await peeks.getByRole('button', { name: '打开详情', exact: true }).waitFor();
  await viewport(1280, 800, 2);
  sizes['ux3-peek.png'] = await capture('ux3-peek.png', 2);
  await viewport(1280, 800, 1);
  await page.keyboard.press('Escape');

  // 截图用的高度：整个列表都在一屏里，不滚动。
  const tall = async () => {
    await viewport(1280, 800, 2);
    const height = await page.evaluate(() => { const main = document.querySelector('[data-page] > div'); return Math.ceil(main.scrollHeight + main.getBoundingClientRect().top); });
    await viewport(1280, Math.max(800, height), 2);
  };
  const shot = async name => {
    // 截图里不留焦点框和悬停的底色。
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(0, 0);
    await tall();
    sizes[name] = await capture(name, 2);
    await viewport(1280, 800, 1);
  };
  const dark = async on => { await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, on ? 'dark' : 'light'); };
  await shot('ux3-progress.png');
  await dark(true); await shot('ux3-progress-dark.png'); await dark(false);

  // ② 两种看法下出现的任务是同一批：带子任务的行、「还有 N 件」、「做完的目标」都点开以后比。
  const everything = async () => {
    const shut = page.locator('li button[aria-expanded="false"]:not([aria-label$="的预览"]), h2 button[aria-expanded="false"]').or(page.getByRole('button', { name: /^还有 \d+ 件$/ }));
    while (await shut.count()) await shut.first().click();
    return [...new Set(await page.locator('li[data-task]').evaluateAll(nodes => nodes.map(node => node.dataset.task)))].sort();
  };
  const byProgress = await everything();
  await lens('按目标').click();
  assert.equal(await lens('按目标').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => localStorage.getItem('work.home.lens')), 'goals');
  assert.equal(await status.textContent(), '7 件在等你 · 8 件在做', '顶栏的现状句不随看法变');
  const byGoals = await everything();
  console.log(`ids: progress ${byProgress.length}, goals ${byGoals.length}`);
  assert.deepEqual(byGoals, byProgress);
  assert.equal(byProgress.length, 26 - 1, '除了取消的那一件，样例里的任务都在');

  // 按目标：切过去以后重新载入，还是按目标（重新挂载）。
  await page.reload();
  await ready();
  assert.equal(await lens('按目标').getAttribute('aria-pressed'), 'true', '重新载入后仍按目标');
  const groups = await page.locator('section[data-group="goal"] h2').evaluateAll(nodes => nodes.map(node => node.textContent));
  console.log(`goal groups: ${JSON.stringify(groups)}`);
  assert.equal(await page.locator('section[data-group="loose"] h2').textContent(), '没归到目标4 件');
  assert.equal(await page.locator('section[data-group="doneGoals"] li').count(), 0, '「做完的目标」默认折叠');
  // 组标题吸顶：往下滚以后，当前这一组的标题贴在列表顶上。
  const pinned = await page.evaluate(() => {
    const main = document.querySelector('[data-page] > div'), title = document.querySelector('section[data-group="goal"] h2');
    main.scrollTop = 200;
    const top = title.getBoundingClientRect().top - main.getBoundingClientRect().top;
    main.scrollTop = 0;
    return { top, position: getComputedStyle(title).position, ground: getComputedStyle(title).backgroundColor };
  });
  console.log(`sticky: ${JSON.stringify(pinned)}`);
  assert.deepEqual([pinned.top, pinned.position], [0, 'sticky']);
  assert.notEqual(pinned.ground, 'rgba(0, 0, 0, 0)', '吸顶的标题有底色，行不会透上来');
  await shot('ux3-goals.png');
  await dark(true); await shot('ux3-goals-dark.png'); await dark(false);
  // 点组标题左边的小三角，把这一组收起来。
  const first = page.locator('section[data-group="goal"]').first();
  for (const section of await page.locator('section[data-group="goal"]').all()) await section.locator('h2 button[aria-expanded]').click();
  assert.equal(await first.locator('li').count(), 0);
  assert.equal(await page.locator('section[data-group="goal"] li').count(), 0);
  await shot('ux3-goals-collapsed.png');
  // 折叠不记：重新载入后都开着。看法记着。
  await page.reload();
  await ready();
  assert.ok(await first.locator('li[data-task]').count() > 0, '组的折叠不持久化');
  // 存的值不认识，就按进度。
  await page.evaluate(() => localStorage.setItem('work.home.lens', 'board'));
  await page.reload();
  await ready();
  assert.equal(await lens('按进度').getAttribute('aria-pressed'), 'true', '非法值回落到按进度');
  assert.deepEqual(errors, []);
  console.log(`screenshots (px): ${JSON.stringify(sizes)}`);
  console.log(`work home preview: ok, screenshots in ${shots}`);
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
