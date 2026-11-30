// SPEC-UX6: the same preview window as UX5, three shots.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { build as rendererBuild } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';
import { launchDesktop } from './support/electron-lifecycle.mjs';

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-ux6-preview-')));
const shots = path.resolve(process.env.UX6_SHOTS || '/Users/d5/workspace/task-v1/ux2-shots');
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
  const settle = async () => { await page.evaluate(() => document.activeElement?.blur()); await page.mouse.move(0, 0); };
  const go = async (query) => { await page.goto(open(query)); await page.evaluate(() => document.fonts.ready); };
  const line = () => page.evaluate(() => {
    const head = document.querySelector('[data-screen="task"]');
    const why = head.querySelector('[class*="whyRow"] p');
    const more = [...head.querySelectorAll('button')].find(button => button.textContent === '更多');
    const reason = why.getBoundingClientRect();
    const menu = more.getBoundingClientRect();
    const row = why.parentElement.getBoundingClientRect();
    return {
      sameParent: why.parentElement === more.parentElement.parentElement,
      reasonTop: reason.top, reasonBottom: reason.bottom, reasonLeft: reason.left, reasonRight: reason.right,
      moreTop: menu.top, moreBottom: menu.bottom, moreLeft: menu.left, moreRight: menu.right,
      rowTop: row.top, rowBottom: row.bottom, rowWidth: row.width,
    };
  });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await viewport(1280, 800, 1);
  await page.getByRole('group', { name: '看法', exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);

  await go('case=multi&open=work_sample_tax');
  await page.locator('#work-open-decision').waitFor();
  await page.evaluate(() => document.activeElement?.blur());
  const wide = await line();
  console.log(`decision line 1280: ${JSON.stringify(wide)}`);
  assert.equal(wide.sameParent, true, '更多应和原因句在同一个行容器里');
  assert.ok(wide.moreTop < wide.reasonBottom && wide.moreBottom > wide.reasonTop, `更多应和原因句同一行：${JSON.stringify(wide)}`);
  assert.ok(wide.moreLeft >= wide.reasonRight - 1, '更多应在原因句右边');
  await viewport(1280, 800, 2);
  await settle();
  const openSize = await capture('ux6-decision-open.png', 1280, 2);
  console.log(`ux6-decision-open.png ${openSize.join('x')}`);

  await viewport(520, 800, 1);
  await settle();
  const narrow = await line();
  console.log(`decision line 520: ${JSON.stringify(narrow)}`);
  assert.equal(narrow.sameParent, true);
  assert.ok(narrow.moreTop < narrow.reasonBottom && narrow.moreBottom > narrow.reasonTop, `窄窗里更多不应独占一行：${JSON.stringify(narrow)}`);
  await viewport(520, 800, 2);
  await settle();
  const narrowSize = await capture('ux6-decision-open-narrow-520.png', 520, 2);
  console.log(`ux6-decision-open-narrow-520.png ${narrowSize.join('x')}`);

  await go('case=multi');
  await page.getByRole('group', { name: '看法', exact: true }).waitFor();
  await viewport(1280, 800, 2);
  await settle();
  const home = await capture('ux6-home-items.png', 1280, 2);
  console.log(`ux6-home-items.png ${home.join('x')}`);
  const shifts = await page.locator('button[data-row="doing:work_sample_shifts"]').innerText();
  console.log(`shifts row: ${JSON.stringify(shifts)}`);
  assert.match(shifts, /阿青负责/);
  assert.doesNotMatch(shifts, /交给/);
  assert.deepEqual(errors, []);
  console.log(`ux6 preview ok, screenshots in ${shots}`);
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
