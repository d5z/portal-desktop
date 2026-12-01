// SPEC-MATRIX: one light and one dark shot of every reachable cell, plus 520-wide light for starred screens.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { build as rendererBuild } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';
import { launchDesktop } from './support/electron-lifecycle.mjs';

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-matrix-preview-')));
const shots = path.resolve(process.env.MATRIX_SHOTS || '/Users/d5/workspace/task-v1/matrix-shots');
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
    assert.equal(pngSize(image)[1], 800 * scale, `${name} 高应该是 ${800 * scale}`);
    await writeFile(path.join(shots, name), image);
    console.log(`${name} ${pngSize(image).join('x')}`);
  };
  const theme = (mode) => page.evaluate(value => { document.documentElement.dataset.theme = value; }, mode);
  const settle = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.mouse.move(0, 0);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const go = async (query) => { await page.goto(open(query)); await page.evaluate(() => document.fonts.ready); };
  const scroll = (locator) => locator.evaluate(element => element.scrollIntoView({ block: 'start' }));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const heading = (name) => page.getByRole('heading', { level: 2, name });
  const progress = async () => { await button('按进度').click(); };
  const goals = async () => { await button('按目标').click(); };
  const fresh = () => errors.length;

  const take = async ({ name, query, star, ready, focus }) => {
    const before = fresh();
    console.log(`shot ${name}`);
    await viewport(1280, 800, 1);
    await go(query);
    if (ready) await ready();
    const place = async () => { if (focus) await focus(); };
    await theme('light');
    await place();
    await settle();
    await capture(`${name}-light.png`, 1280, 1);
    await theme('dark');
    await place();
    await settle();
    await capture(`${name}-dark.png`, 1280, 1);
    if (star) {
      await theme('light');
      await viewport(520, 800, 1);
      await place();
      await settle();
      await capture(`${name}-520.png`, 520, 1);
    }
    assert.deepEqual(errors.slice(before), [], `${name} 页面报错`);
  };

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await viewport(1280, 800, 1);
  await page.getByRole('group', { name: '看法', exact: true }).waitFor();

  await take({
    name: 'home-progress-empty', query: 'case=empty', star: true,
    ready: async () => {
      await page.getByText('这里放你和 Being 手上的事').waitFor();
      assert.equal(await page.getByRole('group', { name: '看法', exact: true }).count(), 0);
    },
    focus: () => scroll(page.getByText('这里放你和 Being 手上的事')),
  });
  await take({
    name: 'home-progress-nogoal', query: 'case=nogoal', star: true,
    ready: async () => {
      await progress();
      await page.getByRole('heading', { name: /等你/ }).waitFor();
      assert.equal(await page.getByText('三月前把新版官网上线').count(), 0);
    },
    focus: () => scroll(page.getByRole('heading', { name: /等你/ })),
  });
  const multiProgress = {
    query: 'case=multi', star: true,
    ready: async () => { await progress(); await page.getByRole('heading', { name: /等你/ }).waitFor(); },
    focus: () => scroll(page.getByRole('heading', { name: /等你/ })),
  };
  await take({ name: 'home-progress-multi', ...multiProgress });
  await take({ name: 'home-progress-waiting', ...multiProgress });
  await take({
    name: 'home-progress-alldone', query: 'case=alldone', star: true,
    ready: async () => {
      await progress();
      await page.getByText('现在没有等你的事').waitFor();
      await page.getByRole('heading', { name: /刚做完/ }).waitFor();
      assert.equal(await page.getByRole('heading', { name: /正在做/ }).count(), 0);
    },
    focus: () => scroll(page.getByText('现在没有等你的事')),
  });

  await take({
    name: 'home-goals-multi', query: 'case=multi', star: true,
    ready: async () => { await goals(); await button('三月前把新版官网上线').waitFor(); },
    focus: () => scroll(button('三月前把新版官网上线')),
  });
  await take({
    name: 'home-goals-emptygoal', query: 'case=multi', star: true,
    ready: async () => { await goals(); await button('弄清客服要不要上自动回复').waitFor(); await page.getByText('还没有任务', { exact: true }).waitFor(); },
    focus: () => scroll(button('弄清客服要不要上自动回复')),
  });
  await take({
    name: 'home-goals-donegoal', query: 'case=multi', star: true,
    ready: async () => { await goals(); await button('三月前把新版官网上线').click(); await page.locator('nav[aria-label="目标列表"] summary', { hasText: /^已做完/ }).first().click(); await page.getByRole('button', { name: /^把客服邮箱迁到新域名/ }).waitFor(); },
    focus: () => scroll(page.locator('nav[aria-label="目标列表"] summary', { hasText: /^已做完/ }).first()),
  });
  await take({
    name: 'home-goals-ungrouped', query: 'case=multi', star: true,
    ready: async () => { await goals(); await page.getByRole('heading', { name: /没归到目标/ }).waitFor(); },
    focus: () => scroll(page.getByRole('heading', { name: /没归到目标/ })),
  });

  const owner = async (name) => {
    await progress();
    const radio = page.getByRole('radio', { name, exact: true });
    await radio.click();
    assert.equal(await radio.isChecked(), true, `负责人应选中「${name}」`);
  };
  const createTop = () => scroll(page.getByRole('group', { name: '新建什么' }));
  await take({
    name: 'new-task', query: 'case=multi&add=task',
    ready: async () => { await progress(); await page.getByRole('textbox', { name: '一句话派任务' }).waitFor(); assert.equal(await button('一件事').getAttribute('aria-pressed'), 'true'); },
    focus: createTop,
  });
  await take({
    name: 'new-goal-owner-me', query: 'case=multi&add=goal',
    ready: () => owner('我'),
    focus: createTop,
  });
  await take({
    name: 'new-goal-owner-being', query: 'case=multi&add=goal',
    // UX7: the middle choice is the Being's own name (阿青 in the sample), not the word 「Being」.
    ready: () => owner('阿青'),
    focus: createTop,
  });
  await take({
    name: 'new-goal-owner-later', query: 'case=multi&add=goal',
    ready: () => owner('先放着'),
    focus: createTop,
  });

  const task = (title, query, extra) => ({
    name: '', query, star: true,
    ready: async () => { await heading(title).waitFor(); if (extra) await extra(); },
    focus: () => scroll(heading(title)),
  });
  await take({ ...task('整理上季度的客户反馈', 'case=multi&open=work_sample_feedback', () => button('接手').waitFor()), name: 'task-unclaimed' });
  await take({ ...task('写三月版本的发布说明', 'case=multi&open=work_sample_notes', () => page.getByText('你负责，还没有开始').waitFor()), name: 'task-queued' });
  await take({ ...task('给导出功能补上 CSV 格式', 'case=multi&open=work_sample_csv', () => page.getByText('执行器正在做').waitFor()), name: 'task-running' });
  await take({ ...task('把发票邮件换成中文模板', 'case=multi&open=work_sample_mail', () => button('确认完成').waitFor()), name: 'task-check-allpass' });
  await take({ ...task('官网首页首屏改版', 'case=multi&open=work_sample_hero', () => button('都没问题，完成').waitFor()), name: 'ux8-waiting-check' });
  await take({ ...task('官网首页首屏改版', 'case=returned&open=work_sample_hero', () => button('退回去改（1 条）').waitFor()), name: 'ux8-returned' });
  await take({ ...task('官网首页首屏改版', 'case=notrun&open=work_sample_hero', () => page.getByText('第 2 条执行的人说没跑成。点完成就算你看过、认它通过。').waitFor()), name: 'ux8-not-run' });
  await take({ ...task('把结算页的税费算法换成新规则', 'case=multi&open=work_sample_tax', () => page.getByRole('heading', { level: 4, name: '旧订单要不要按新税率重算？' }).waitFor()), name: 'task-decision' });
  await take({ ...task('给订单库加每晚自动备份', 'case=refused&open=work_sample_backup', () => page.getByText('执行器没在运行').first().waitFor()), name: 'task-failed-refused' });
  await take({ ...task('修复登录页在 Safari 下的白屏', 'case=multi&open=work_sample_safari', () => page.getByText('已做完').first().waitFor()), name: 'task-done' });
  await take({ ...task('给旧版后台加深色模式', 'case=multi&open=work_sample_dark', () => page.getByText('已取消').first().waitFor()), name: 'task-cancelled' });

  await take({
    name: 'decision-open-advised', query: 'case=multi&open=work_sample_tax',
    ready: async () => {
      await page.getByRole('heading', { level: 4, name: '旧订单要不要按新税率重算？' }).waitFor();
      assert.ok(await page.getByText('建议', { exact: true }).count() >= 1);
    },
    focus: () => scroll(page.getByRole('heading', { level: 4, name: '旧订单要不要按新税率重算？' })),
  });
  await take({
    name: 'decision-open-unadvised', query: 'case=multi&open=work_sample_publish',
    ready: async () => {
      await button('这次可以').waitFor();
      assert.equal(await page.getByText('建议', { exact: true }).count(), 0);
    },
    focus: () => scroll(page.getByRole('heading', { level: 4, name: /要开工/ })),
  });
  await take({
    name: 'decision-defer-form', query: 'case=multi&open=work_sample_tax',
    ready: async () => { await button('先不决定').click(); await page.getByText('为什么先不决定（必填）').waitFor(); },
    focus: () => scroll(page.getByText('为什么先不决定（必填）')),
  });
  await take({
    name: 'decision-decided', query: 'case=multi&open=work_sample_tax',
    ready: async () => { await page.getByRole('button', { name: /只算新订单/ }).click(); await button('怎么改主意').waitFor(); },
    focus: () => scroll(button('怎么改主意')),
  });
  await take({
    name: 'decision-changed-mind', query: 'case=multi&open=work_sample_tax',
    ready: async () => {
      await page.getByRole('button', { name: /只算新订单/ }).click();
      await button('怎么改主意').click();
      await page.getByText('重新选一个就行').waitFor();
    },
    focus: () => scroll(page.getByText('重新选一个就行')),
  });

  const goal = (title, query, extra) => ({
    query,
    ready: async () => { await heading(title).waitFor(); if (extra) await extra(); },
    focus: () => scroll(heading(title)),
  });
  await take({ ...goal('三月前把新版官网上线', 'case=multi&goal=goal_sample_site', () => page.getByText(/负责人 你/).first().waitFor()), name: 'goal-doing-me' });
  await take({ ...goal('把结算服务做稳', 'case=told&goal=goal_sample_billing', () => page.getByText(/已告诉阿青/).first().waitFor()), name: 'goal-doing-being-told' });
  await take({ ...goal('把结算服务做稳', 'case=untold&goal=goal_sample_billing', () => page.getByText(/还没有告诉到阿青/).first().waitFor()), name: 'goal-not-told' });
  await take({ ...goal('弄清客服要不要上自动回复', 'case=multi&goal=goal_sample_replies', () => page.getByText(/还没有任务/).first().waitFor()), name: 'goal-empty' });
  await take({ ...goal('把客服邮箱迁到新域名', 'case=multi&goal=goal_sample_support', () => page.getByText(/迁完了/).first().waitFor()), name: 'goal-done-conclusion' });

  await take({
    name: 'topbar-updates', query: 'case=multi',
    ready: async () => { await progress(); await button('7 条新动态').click(); await button('知道了').waitFor(); },
    focus: () => scroll(button('7 条新动态')),
  });
  await take({
    name: 'topbar-notes', query: 'case=empty',
    ready: async () => {
      await page.getByText('这里放你和 Being 手上的事').waitFor();
      assert.equal(await page.getByRole('button', { name: /条新动态/ }).count(), 0);
      await button('1 条提醒').click();
      await page.getByText('现在显示的是样例任务').waitFor();
    },
    focus: () => scroll(button('1 条提醒')),
  });

  console.log('probe new-missing');
  await viewport(1280, 800, 1);
  await go('case=multi&add=task');
  await progress();
  await page.getByRole('textbox', { name: '一句话派任务' }).fill('整理一下上周的会议记录');
  await button('派出去').click();
  const hinted = await page.getByText('已派出').waitFor({ timeout: 2000 }).then(() => true).catch(() => false);
  console.log(`missing hint visible: ${hinted}`);
  if (hinted) {
    const before = fresh();
    await theme('light');
    await scroll(page.getByText('已派出'));
    await settle();
    await capture('new-missing-light.png', 1280, 1);
    await theme('dark');
    await settle();
    await capture('new-missing-dark.png', 1280, 1);
    assert.deepEqual(errors.slice(before), [], 'new-missing 页面报错');
  }

  assert.deepEqual(errors, []);
  console.log(`matrix preview ok, screenshots in ${shots}`);
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
