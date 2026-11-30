// SPEC-UX5: the same preview window as the review entry, named ux5-*.png.
// The decision shot is measured before the focus ring is cleared, so the first screen is what the file shows.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { build as rendererBuild } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';
import { launchDesktop } from './support/electron-lifecycle.mjs';

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-ux5-preview-')));
const shots = path.resolve(process.env.UX5_SHOTS || '/Users/d5/workspace/task-v1/ux2-shots');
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

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await viewport(1280, 800, 1);
  await ready();

  await go('case=multi&open=work_sample_tax');
  await page.locator('#work-open-decision').waitFor();
  const option = await page.evaluate(() => {
    const button = document.querySelector('#work-open-decision button');
    const rect = button.getBoundingClientRect();
    return { text: button.textContent, bottom: rect.bottom, top: rect.top, focused: document.activeElement === button };
  });
  console.log(`decision option: ${JSON.stringify(option)}`);
  assert.ok(option.bottom <= 800, `首屏 800px 内应看得到第一个选项，底边在 ${option.bottom}`);
  assert.equal(option.focused, true, '打开有待决定的任务时，焦点应在第一条选项上');
  await page.evaluate(() => document.activeElement?.blur());
  await page.getByRole('button', { name: '有一条决定等你', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.closest('#work-open-decision'));
  await viewport(1280, 800, 2);
  await settle();
  await capture('ux5-decision-open.png', 1280, 2);
  await dark(true);
  await capture('ux5-decision-open-dark.png', 1280, 2);
  await dark(false);

  await go('case=multi');
  await ready();
  await page.locator('button[data-row="waiting:work_sample_tax"]').click();
  await page.waitForFunction(() => document.activeElement?.closest('#work-open-decision'));
  console.log('home row lands on the first option');

  await pair('ux5-home-items', 'case=multi');
  await pair('ux5-detail-ready', 'case=multi&open=work_sample_mail');
  await pair('ux5-goal-active', 'case=multi&goal=goal_sample_billing');
  await pair('ux5-goal-being-told', 'case=told&goal=goal_sample_billing');
  await go('case=told&goal=goal_sample_billing');
  const receipt = await page.locator('[role="status"]').filter({ hasText: '已告诉' }).innerText();
  console.log(`receipt: ${receipt}`);
  assert.match(receipt, /^已告诉阿青 · /);
  assert.doesNotMatch(receipt, /Being/);
  await pair('ux5-goal-done', 'case=multi&goal=goal_sample_support');

  await go('case=told&goal=goal_sample_billing');
  await viewport(520, 800, 2);
  await settle();
  const narrow = await page.evaluate(() => {
    const facts = document.querySelector('[class*="goalFacts"]');
    const actions = document.querySelector('[data-screen="goal"] [class*="goalActions"]');
    const heading = document.querySelector('[class*="goalHeading"]');
    const factsBox = facts.getBoundingClientRect();
    const actionsBox = actions.getBoundingClientRect();
    const headingBox = heading.getBoundingClientRect();
    return {
      factsTop: factsBox.top, factsBottom: factsBox.bottom, actionsTop: actionsBox.top,
      headingSize: parseFloat(getComputedStyle(heading).fontSize),
      factsSize: parseFloat(getComputedStyle(facts).fontSize),
      cut: facts.scrollWidth > facts.clientWidth + 1,
      text: facts.textContent,
    };
  });
  console.log(`narrow goal: ${JSON.stringify(narrow)}`);
  assert.ok(narrow.actionsTop >= narrow.factsBottom - 1, `窄窗里按钮应在事实行下面：facts ${narrow.factsBottom} actions ${narrow.actionsTop}`);
  assert.equal(narrow.cut, false, `事实行被截断：${narrow.text}`);
  assert.ok(narrow.headingSize > narrow.factsSize, '标题应比事实行大');
  await capture('ux5-narrow-goal-520.png', 520, 2);
  assert.deepEqual(errors, []);
  console.log(`ux5 preview ok, screenshots in ${shots}`);
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
