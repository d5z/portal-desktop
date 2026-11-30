// SPEC-UX4 §14: the board in a real window. `?case=` is the sample the review entry already knows.
// Screenshots go to UX4_SHOTS (default /Users/d5/workspace/task-v1/ux2-shots) as ux4-*.png.
// There is no testing-library in this repo and none may be installed, so the keyboard path is driven here.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { build as rendererBuild } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';
import { launchDesktop } from './support/electron-lifecycle.mjs';

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-ux4-preview-')));
const shots = path.resolve(process.env.UX4_SHOTS || '/Users/d5/workspace/task-v1/ux2-shots');
let app;
try {
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(root, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="work.css"><body><div id="root"></div><script src="work.js"></script></body></html>');
  await rendererBuild({ plugins: [browserAssets()], entryPoints: ['web/work.tsx'], bundle: true, write: true, format: 'iife', outfile: path.join(root, 'work.js'),
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' } });
  const open = (query) => `${pathToFileURL(path.join(root, 'index.html'))}?${query}`;
  await writeFile(path.join(root, 'main.cjs'), `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(path.join(root, 'user-data'))});
    app.whenReady().then(() => new BrowserWindow({ width: 1280, height: 800, useContentSize: true }).loadURL(${JSON.stringify(open('case=multi'))}));
    app.on('window-all-closed', () => app.quit());
  `);
  app = await launchDesktop({ executablePath: electronPath, args: [path.join(root, 'main.cjs')], env: { ...process.env, PORTAL_DESKTOP_USER_DATA: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const cdp = await page.context().newCDPSession(page);
  const viewport = (width, height, scale) => cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  const pngSize = (image) => [image.readUInt32BE(16), image.readUInt32BE(20)];
  const capture = async (name, width, scale) => {
    const image = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    assert.equal(pngSize(image)[0], width * scale, `${name} 宽应该是 ${width * scale}`);
    await writeFile(path.join(shots, name), image);
    return pngSize(image);
  };
  const dark = async (on) => { await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, on ? 'dark' : 'light'); };
  const ready = async () => { await page.getByRole('group', { name: '看法', exact: true }).waitFor(); await page.evaluate(() => document.fonts.ready); };
  const settle = async () => { await page.evaluate(() => document.activeElement?.blur()); await page.mouse.move(0, 0); };
  const go = async (query) => { await page.goto(open(query)); await page.evaluate(() => document.fonts.ready); };

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await viewport(1280, 800, 1);
  await ready();
  assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [1280, 800]);
  const status = page.getByRole('status').filter({ hasText: '件在等你' });
  assert.equal(await status.textContent(), '7 件在等你 · 9 件在做');
  const bar = await page.evaluate(() => {
    const node = [...document.querySelectorAll('[role="status"]')].find(row => row.textContent.includes('件在等你'));
    const board = document.querySelector('[data-page]');
    const rect = node.parentElement.getBoundingClientRect();
    return { height: rect.height, fromBoardTop: rect.bottom - board.getBoundingClientRect().top };
  });
  console.log(`bar: ${JSON.stringify(bar)}`);
  assert.ok(bar.fromBoardTop <= 56, `顶栏以上（含）应 ≤ 56px：${bar.fromBoardTop}`);
  await settle();
  await capture('ux4-fold-1280x800.png', 1280, 1);

  const shot = async (name, width, height, scale) => {
    await viewport(width, height, scale);
    await settle();
    const size = await capture(name, width, scale);
    console.log(`${name} ${size.join('x')}`);
  };
  const pair = async (name, query, width = 1280, height = 800) => {
    await go(query);
    await dark(false);
    await shot(`${name}.png`, width, height, 2);
    await dark(true);
    await shot(`${name}-dark.png`, width, height, 2);
    await dark(false);
  };

  await pair('ux4-home-items', 'case=multi');
  await go('case=multi');
  await page.getByRole('group', { name: '看法', exact: true }).getByRole('button', { name: '按目标', exact: true }).click();
  await dark(false);
  await shot('ux4-home-goals.png', 1280, 800, 2);
  await dark(true);
  await shot('ux4-home-goals-dark.png', 1280, 800, 2);
  await dark(false);
  await pair('ux4-home-empty', 'case=empty');
  await pair('ux4-home-add-open', 'case=multi&add=task');
  await pair('ux4-new-goal', 'case=multi&add=goal');
  await pair('ux4-detail-ready', 'case=multi&open=work_sample_mail');
  await pair('ux4-detail-failed', 'case=refused&open=work_sample_backup');
  await go('case=refused&open=work_sample_backup');
  const failed = await page.locator('article').innerText();
  assert.match(failed, /执行器没在运行/);
  assert.doesNotMatch(failed.replace(/详细[\s\S]*$/m, ''), /ECONNREFUSED|127\.0\.0\.1/);
  await pair('ux4-decision-open', 'case=multi&open=work_sample_tax');
  await go('case=multi&open=work_sample_tax');
  await page.getByRole('button', { name: /只算新订单/ }).click();
  await page.getByRole('button', { name: /只算新订单/ }).waitFor();
  assert.equal(await page.locator('[data-chosen="true"]').count(), 1);
  await dark(false);
  await shot('ux4-decision-decided.png', 1280, 800, 2);
  await dark(true);
  await shot('ux4-decision-decided-dark.png', 1280, 800, 2);
  await pair('ux4-goal-active', 'case=multi&goal=goal_sample_billing');
  await pair('ux4-goal-being-told', 'case=told&goal=goal_sample_billing');
  await go('case=told&goal=goal_sample_billing');
  assert.match(await page.locator('body').innerText(), /已告诉 Being/);
  await pair('ux4-goal-done', 'case=multi&goal=goal_sample_support');

  // The keyboard, on the real window: arrows move, Enter opens, Esc comes back to the same row.
  await go('case=multi');
  await page.evaluate(() => localStorage.setItem('work.home.lens', 'progress'));
  await page.reload();
  await ready();
  await viewport(1280, 800, 1);
  const first = page.locator('section[data-group="waiting"] button[data-row]').first();
  await first.focus();
  const from = await page.evaluate(() => document.activeElement?.closest('li')?.dataset.task);
  await page.keyboard.press('ArrowDown');
  const landed = await page.evaluate(() => document.activeElement?.closest('li')?.dataset.task);
  assert.ok(from && landed && from !== landed, `焦点应从 ${from} 移到下一行，实际 ${landed}`);
  await page.keyboard.press('Enter');
  await page.locator('article[aria-labelledby="work-task-title"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('section[data-group="waiting"]').waitFor();
  const back = await page.evaluate(() => document.activeElement?.closest('li')?.dataset.task);
  assert.equal(back, landed, 'Esc 应把焦点放回打开前的那一行');
  console.log(`keyboard: ${from} -> ${landed} -> back`);

  const narrow = async (name, query, width) => {
    await go(query);
    await viewport(width, 800, 2);
    await settle();
    const measure = await page.evaluate(() => {
      const board = document.querySelector('[data-page]') || document.querySelector('main') || document.body;
      const status = [...document.querySelectorAll('[role="status"]')].find(row => row.textContent.includes('件在等你'));
      const text = board.innerText || '';
      return {
        board: board.getBoundingClientRect().width,
        statusCut: status ? status.scrollWidth > status.clientWidth + 1 : false,
        status: status?.textContent || '',
      };
    });
    console.log(`${name} ${width}: ${JSON.stringify(measure)}`);
    assert.ok(measure.board >= 320, `${name} 正文宽 ${measure.board} < 320`);
    if (measure.status) assert.equal(measure.statusCut, false, `${name} 现状句被截断：${measure.status}`);
    await capture(`${name}.png`, width, 2);
  };
  await narrow('ux4-narrow-home-520', 'case=multi', 520);
  await narrow('ux4-narrow-detail-520', 'case=multi&open=work_sample_mail', 520);
  await narrow('ux4-narrow-home-420', 'case=multi', 420);
  await narrow('ux4-narrow-home-640', 'case=multi', 640);
  await narrow('ux4-narrow-detail-640', 'case=refused&open=work_sample_backup', 640);
  assert.deepEqual(errors, []);
  console.log(`ux4 preview ok, screenshots in ${shots}`);
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
