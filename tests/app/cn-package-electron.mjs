// Inspect the installed shell and its native APIs without signing in or polling for updates.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pkg from '../../package.json' with { type: 'json' };
import { desktopExecutable } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const executablePath = path.resolve(await desktopExecutable());
const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'being-cn-package-')));
const profile = path.join(directory, 'profile');
let application;
try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'language'), 'zh');
  application = await launchDesktop({
    executablePath,
    cwd: directory,
    env: {
      ...process.env,
      HOME: directory,
      USERPROFILE: directory,
      PORTAL_DESKTOP_USER_DATA: profile,
      PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
    },
  });
  const page = await application.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#rail-main-chat-trigger').waitFor();
  await page.locator('.welcome-login-button').waitFor();
  assert.match(page.url(), /^beings:\/\/desktop\//);

  await page.locator('#options-trigger').click();
  await page.locator('#open-feedback').click();
  const feedback = page.getByRole('dialog', { name: '问题反馈' });
  await feedback.getByRole('button', { name: '登录 Home' }).waitFor();
  await feedback.getByRole('button', { name: '取消' }).click();
  await feedback.waitFor({ state: 'hidden' });

  const native = await application.evaluate(({ app, Menu, BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0];
    webContents.openDevTools({ mode: 'detach', activate: false });
    return {
      packaged: app.isPackaged,
      version: app.getVersion(),
      arch: process.arch,
      profile: app.getPath('userData'),
      devTools: webContents.isDevToolsOpened() || Boolean(webContents.devToolsWebContents),
      menu:
        Menu.getApplicationMenu()?.items.some((item) =>
          item.submenu?.items.some((entry) => entry.role?.toLowerCase() === 'toggledevtools'),
        ) ?? false,
    };
  });
  assert.equal(native.packaged, true);
  assert.equal(native.version, pkg.version);
  assert.equal(await realpath(native.profile), profile);
  assert.equal(native.devTools, false);
  assert.equal(native.menu, false);

  const state = await page.evaluate(async () => {
    const api = window.beings;
    const { currentVersion, channel, releaseUrl } = await api.updateState();
    return {
      currentVersion,
      channel,
      origin: new URL(releaseUrl).origin,
      town: Object.keys(api).filter((name) => /town/i.test(name)),
      grove: 'installGrove' in api.plugins,
      plugins: Array.isArray((await api.plugins.list()).plugins),
    };
  });
  assert.deepEqual(state, {
    currentVersion: pkg.version,
    channel: 'stable',
    origin: 'https://api.meetbeing.cn',
    town: [],
    grove: false,
    plugins: true,
  });
  assert.equal(await page.locator('#rail-more-trigger').count(), 0);
  for (const key of [
    'town',
    'bonfire',
    'firesides',
    'mail',
    'contacts',
    'announcements',
    'kits',
    'seeds',
    'embers',
    'scrolls',
  ])
    assert.equal(await page.locator(`[data-navigation-key="${key}"]`).count(), 0, key);

  await page.keyboard.press('F12');
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.locator('#client-settings-dialog');
  await settings.locator('#settings-tab-shortcuts').click();
  await settings.getByText('发送工作消息', { exact: true }).waitFor();
  assert.equal(await settings.locator('#settings-tab-town').count(), 0);
  assert.equal(await settings.getByText('发送 Town 消息', { exact: true }).count(), 0);
  assert.equal(await settings.getByText('开发者工具', { exact: true }).count(), 0);
  assert.equal(
    await application.evaluate(({ webContents }) =>
      webContents.getAllWebContents().some((contents) => contents.isDevToolsOpened()),
    ),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    `PASS packaged CN ${pkg.version} (${process.platform} ${native.arch}): stable updates, local plugins, no Town or DevTools.`,
  );
} finally {
  await application?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}
