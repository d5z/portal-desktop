import { readShellStyles } from '../support/shell-styles.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { build } from '../../scripts/renderer-build.mjs';
import { chromium } from 'playwright';

const bundle = await build({ stdin: { contents: `
  import { createRoot } from 'react-dom/client';
  import { Topbar } from './desktop/renderer/app/components/topbar';
  import { AppModel } from './desktop/renderer/app/models/app';
  let finishDownload, failDownload;
  const app = new AppModel({
    platform: 'win32',
    openBrowser: async url => { window.changelogUrl = url; },
    checkUpdates: channel => {
      window.lastChannel = channel;
      window.checks = (window.checks || 0) + 1;
      return new Promise((resolve, reject) => {
        window.finishCheck = (phase, latestVersion = '0.2.0') => resolve({ ...app.updates.state, channel, phase, latestVersion, message: phase === 'current' ? '当前已是最新正式版本。' : phase === 'unavailable' ? '无法连接更新服务' : '发现新版本' });
        window.failCheck = () => reject(new Error('检查更新 IPC 中断'));
      });
    },
    updateState: () => new Promise(resolve => { window.finishInitialUpdate = resolve; }),
    onUpdate: listener => { window.sendUpdate = listener; return () => {}; },
    onPortal: () => () => {},
    onNotificationOpen: () => () => {},
    downloadUpdate: version => {
      window.downloadVersion = version;
      window.downloads = (window.downloads || 0) + 1;
      return new Promise((resolve, reject) => { finishDownload = resolve; failDownload = reject; });
    },
    cancelUpdate: async () => {
      window.cancellations = (window.cancellations || 0) + 1;
      window.updateActivity(undefined); finishDownload();
    },
    installUpdate: async () => { window.installations = (window.installations || 0) + 1; },
  });
  app.startup = 'ready';
  app.updates.state = { phase: 'idle', currentVersion: '0.1.22', channel: 'stable', message: '尚未检查更新', releaseUrl: '' };
  // Exercise the real update subscription/bootstrap while isolating unrelated services.
  app.plugins.refresh = async () => {};
  app.plugins.start = app.workspace.start = app.town.start = () => () => {};
  app.initialize = async () => {};
  app.start();
  window.updateActivity = activity => { window.sendUpdate({ ...app.updates.state, activity }); if (activity?.phase === 'ready') finishDownload?.(); };
  window.failDownload = (message = '下载失败，请重试') => failDownload(new Error(message));
  window.app = app;
  createRoot(document.getElementById('root')).render(<Topbar model={app} />);
`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, outfile: 'fixture.js', format: 'iife', jsx: 'automatic', platform: 'browser', define: { 'process.env.NODE_ENV': '"production"' } });
const css = await readShellStyles() + '\n' + bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
const server = createServer((request, response) => {
  if (request.url === '/app.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles.find(file => file.path.endsWith('.js')).contents); return; }
  if (request.url === '/app.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); return; }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end('<!doctype html><link rel="stylesheet" href="/app.css"><div id="root" style="width:100%"></div><script src="/app.js"></script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: 'chrome' }) });
  const page = await browser.newPage(); page.setDefaultTimeout(5000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.waitForFunction(() => typeof window.updateActivity === 'function');
  assert.equal(await page.locator('#client-update').count(), 0);
  await page.locator('#options-trigger').click();
  assert.equal(await page.locator('#check-updates').evaluate(el => el.nextElementSibling?.id), 'open-changelog');
  assert.equal(await page.locator('#client-version').textContent(), 'v0.1.22');
  assert.equal(await page.locator('#quit-client').count(), 0);
  await page.getByRole('button', { name: '查看更新日志', exact: true }).click();
  assert.equal(await page.evaluate(() => window.changelogUrl), 'https://beings.town/changelog?group=desktop');
  await page.waitForFunction(() => !document.querySelector('#conversation-options').open);
  await page.locator('#options-trigger').click();
  await page.getByRole('button', { name: '检查更新', exact: true }).click();
  await page.getByRole('button', { name: '正在检查更新…', disabled: true }).waitFor();
  assert.equal(await page.locator('#options-trigger').getAttribute('aria-expanded'), 'true');
  await page.evaluate(() => window.finishCheck('current'));
  await page.getByRole('button', { name: '检查更新', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.app.toastMessage), '当前已是最新正式版本。');
  // A delayed bootstrap snapshot must not overwrite a completed live check.
  await page.evaluate(async () => {
    window.sendUpdate({ ...window.app.updates.state, phase: 'current' });
    window.finishInitialUpdate({ ...window.app.updates.state, phase: 'checking' });
    await Promise.resolve();
  });
  assert.equal(await page.evaluate(() => window.app.updates.state.phase), 'current');
  await page.getByRole('button', { name: '检查更新', exact: true }).click();
  await page.evaluate(() => {
    window.sendUpdate({ ...window.app.updates.state, phase: 'checking' });
    window.failCheck();
  });
  await page.getByRole('button', { name: '检查更新', exact: true, disabled: false }).waitFor();
  assert.equal(await page.evaluate(() => window.app.updates.state.phase), 'unavailable');
  // An ordinary network failure must also allow retry on this same page.
  await page.getByRole('button', { name: '检查更新', exact: true }).click();
  await page.evaluate(() => window.finishCheck('unavailable'));
  await page.getByRole('button', { name: '检查更新', exact: true, disabled: false }).waitFor();
  await page.getByRole('button', { name: '检查更新', exact: true }).click();
  await page.evaluate(() => window.finishCheck('available'));
  await page.getByRole('button', { name: '下载更新 v0.2.0' }).waitFor();
  assert.equal(await page.evaluate(() => window.checks), 4);
  assert.equal(await page.locator('#options-trigger').getAttribute('aria-expanded'), 'true');
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/update-menu-available.png' });
  // An available release does not mean the previous installation succeeded.
  const warning = page.locator('#options-home').getByRole('status');
  const showFailure = async (stage, reason) => {
    const message = `${reason}，当前运行 0.1.22，目标 0.2.0。请重试。`;
    await page.evaluate(({ stage, message }) => {
      const state = window.app.updates.state;
      window.sendUpdate({
        ...state,
        activity: stage === 'handoff' ? { phase: 'ready', version: state.latestVersion } : undefined,
        lastAttempt: { stage, currentVersion: state.currentVersion, targetVersion: state.latestVersion, message },
      });
    }, { stage, message });
    if (stage !== 'restart') await page.locator('#options-trigger').click();
    await warning.filter({ hasText: message }).waitFor();
    assert.equal(await page.locator('#client-version').textContent(), 'v0.1.22');
  };
  await showFailure('restart', '重启后未更新');
  assert.match(await page.evaluate(() => window.app.toastMessage), /重启后未更新.*0\.1\.22.*0\.2\.0/);
  await page.getByRole('button', { name: '下载更新 v0.2.0' }).click();
  assert.equal(await page.evaluate(() => window.downloads), 1);
  assert.equal(await page.locator('#options-trigger').getAttribute('aria-expanded'), 'false');
  await page.getByRole('button', { name: '正在准备下载更新…' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('#conversation-options').open);
  await page.evaluate(() => window.failDownload());
  await page.getByRole('button', { name: '发现新版本 0.2.0，点击下载' }).waitFor();
  assert.match(await page.evaluate(() => window.app.toastMessage), /下载失败/);
  assert.equal(await page.locator('#options-trigger').getAttribute('aria-expanded'), 'false');
  await showFailure('download', '下载失败');
  assert(await page.getByRole('button', { name: '下载更新 v0.2.0' }).isEnabled());
  await page.locator('#options-trigger').click();
  await page.getByRole('button', { name: '发现新版本 0.2.0，点击下载' }).click();
  assert.equal(await page.evaluate(() => window.downloads), 2);
  assert.equal(await page.locator('#options-trigger').getAttribute('aria-expanded'), 'false');
  const phase = (value, extra = {}) => page.evaluate(activity => window.updateActivity(activity), { phase: value, version: '0.2.0', ...extra });
  const progress = async (received, text, degrees) => {
    await phase('downloading', { received, total: 1000 });
    const button = page.getByRole('button', { name: '正在下载更新…', exact: true });
    await button.getByText(text, { exact: true }).waitFor();
    const angle = await button.evaluate(el => getComputedStyle(el).getPropertyValue('--update-angle'));
    assert.equal(angle, degrees + 'deg');
    console.log(`PASS: ${received}/1000 bytes, text=${text}, angle=${angle}`);
  };
  await phase('metadata');
  await page.getByRole('button', { name: '正在准备下载更新…' }).waitFor();
  await phase('downloading', { received: 0, total: 1000 });
  await page.getByRole('button', { name: '正在准备下载更新…' }).locator('.client-update-progress:empty').waitFor();
  await progress(300, '30', 108);
  await progress(600, '60', 216);
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/update-progress-light.png' });
  await phase('downloading', { received: 26_214_400 });
  await page.locator('.client-update-progress:empty').waitFor();
  await page.locator('#client-update').click();
  await page.waitForFunction(() => window.cancellations === 1);
  await page.getByRole('button', { name: '发现新版本 0.2.0，点击下载' }).click();
  await progress(5, '<1', 1.8);
  await progress(290, '29', 104.4);
  await progress(1000, '100', 360);
  await phase('verifying'); await page.getByRole('button', { name: '正在校验安装包…' }).waitFor();
  await page.evaluate(() => window.failDownload('校验失败，请重试'));
  await showFailure('verification', '校验失败');
  await page.getByRole('button', { name: '下载更新 v0.2.0' }).click();
  assert.equal(await page.evaluate(() => window.downloads), 4);
  await phase('verifying');
  await phase('preparing'); await page.getByRole('button', { name: '正在准备安装文件…' }).waitFor();
  await phase('ready');
  await page.locator('#client-update').getByText('安装', { exact: true }).waitFor();
  await page.screenshot({ path: 'test-results/update-ready.png' });
  await page.getByRole('button', { name: '下载完成，点击安装' }).click();
  assert.equal(await page.evaluate(() => window.installations), 1);
  await phase('installing');
  await page.locator('#client-update:disabled').waitFor();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.setViewportSize({ width: 380, height: 640 });
  await page.screenshot({ path: 'test-results/update-progress-dark.png' });
  await showFailure('handoff', '安装交接失败');
  await page.getByRole('button', { name: '安装更新 v0.2.0' }).click();
  assert.equal(await page.evaluate(() => window.installations), 2);
  await page.evaluate(() => window.updateActivity(undefined));
  await page.getByRole('button', { name: '发现新版本 0.2.0，点击下载' }).waitFor();
  await page.evaluate(() => window.sendUpdate({
    phase: 'current', channel: 'stable', currentVersion: '0.2.0', releaseUrl: '', message: '',
    lastAttempt: { stage: 'running', currentVersion: '0.2.0', targetVersion: '0.2.0', message: '当前运行 0.2.0。' },
  }));
  await page.locator('#options-trigger').click();
  await page.locator('#client-version').filter({ hasText: 'v0.2.0' }).waitFor();
  assert.equal(await warning.count(), 0);
  assert.equal(await page.locator('#client-update').count(), 0);
  await page.locator('#options-trigger').click();
  for (const channel of ['beta', 'rc']) {
    await page.evaluate(channel => { document.documentElement.dataset.theme = channel === 'beta' ? 'light' : 'dark'; }, channel);
    const label = channel === 'beta' ? 'Beta' : 'RC';
    const target = '0.2.0-' + channel + '.2';
    await page.evaluate(channel => window.sendUpdate({
      phase: 'idle', currentVersion: '0.2.0-' + channel + '.1', channel,
      releaseUrl: '', message: '',
    }), channel);
    await page.locator('#options-trigger').click();
    const own = page.getByRole('button', { name: '检查 ' + label + ' 更新', exact: true });
    assert.equal(await page.locator('[data-update-channel]').count(), 1);
    assert.equal(await page.locator('#check-stable-updates').count(), 0);
    await page.locator('#client-version').getByText(label + ' 1', { exact: true }).waitFor();
    await own.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.lastChannel), channel);
    await page.evaluate(target => window.finishCheck('available', target), target);
    const download = page.locator('#check-updates');
    await download.getByText(label + ' 2', { exact: true }).waitFor();
    assert.equal(await download.locator('small [title]').getAttribute('title'), target);
    assert(await download.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.waitForFunction(() => !document.querySelector('.options-menu').getAnimations().length);
    await page.screenshot({ path: 'test-results/update-menu-' + channel + '.png' });
    await download.click();
    assert.equal(await page.evaluate(() => window.downloadVersion), target);
    await page.locator('#options-trigger').click();
    assert(await download.isDisabled());
    await page.keyboard.press('Escape');
    await page.locator('#client-update').click();
    await page.waitForFunction(() => !window.app.updates.state.activity);
  }
  assert.deepEqual(errors, []);
  console.log('PASS: the menu opens the desktop changelog, stays open for check results, closes on download, shows progress, recovers after failure, supports cancellation, and becomes Install when ready.');
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
