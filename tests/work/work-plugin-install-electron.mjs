import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { desktopExecutable, openNavigation } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const executablePath = await desktopExecutable();
const root = await mkdtemp(path.join(os.tmpdir(), 'town-official-work-'));
const manifestFile = 'desktop.plugin.json';
const release = JSON.parse(await readFile(path.join('plugins/work-example', manifestFile), 'utf8'));
const { id, name, version } = release;
const installURL = `beings://desktop/api/plugins/${id}`;
const output = path.resolve('test-results/work');
const oldDirectory = path.join(root, 'old-release');
const oldVersion = '1.1.0';
const oldManifest = { ...release, version: oldVersion, minSdkVersion: '1.8.0',
  capabilities: release.capabilities.filter(capability => capability !== 'work.view' && capability !== 'work.import'),
  contributes: { views: release.contributes.views } };
const errors = [];
const observed = [];
let app;

async function launch(profile) {
  app = await launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile, PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1' } });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ dialog, protocol }, directory) => {
    globalThis.pluginReviews = [];
    globalThis.approvePluginReview = true;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    dialog.showMessageBox = async (_window, options) => {
      globalThis.pluginReviews.push(options);
      return { response: globalThis.approvePluginReview ? 1 : 0 };
    };
    protocol.handle('https', () => Response.json({ kits: [], count: 0 }));
  }, oldDirectory);
  await page.locator('#client-main').waitFor();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(url => {
    const fetch = window.fetch.bind(window);
    window.officialPluginReplies = [];
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (args[0] === url) void response.clone().json().then(body => window.officialPluginReplies.push(body));
      return response;
    };
  }, installURL);
  return page;
}

async function showOfficial(page) {
  await openNavigation(page, '工具库');
  await page.getByRole('radio', { name: 'Plugin', exact: true }).click();
  await page.getByRole('tab', { name: '官方插件', exact: true }).click();
  const list = page.locator('#plugin-library-town .catalog-list');
  await list.getByRole('button', { name: new RegExp(name) }).click();
  assert.equal(await list.getByRole('button', { name: new RegExp(name) }).count(), 1);
  return page.locator('#plugin-library-town .plugin-card');
}

const readInstalled = page => page.evaluate(async pluginId =>
  (await window.beings.plugins.list()).plugins.find(plugin => plugin.manifest.id === pluginId), id);

async function submit(page, action) {
  const completed = await page.evaluate(() => window.officialPluginReplies.length);
  const pending = page.waitForResponse(response => response.url() === installURL && response.request().method() === 'POST');
  await action();
  const response = await pending;
  const type = response.headers()['content-type'];
  assert.match(type, /^application\/json/, `Unexpected response type for HTTP ${response.status()}`);
  const reply = await page.waitForFunction(index => window.officialPluginReplies[index], completed);
  const body = await reply.jsonValue();
  observed.push({ url: response.url(), method: response.request().method(), status: response.status(),
    contentType: type, body });
  assert.equal(response.request().postData(), null);
  return { status: response.status(), body };
}

async function showWork(page, enabled) {
  await page.locator('#rail-work-trigger').click();
  await page.locator('body[data-view="work"]').waitFor();
  if (enabled) await page.frameLocator('#place-panel .plugin-frame').getByRole('heading', { name: '目标', exact: true }).waitFor();
  else {
    await page.locator('#place-panel').getByRole('status').getByText('连接 Being，开始工作', { exact: true }).waitFor();
    assert.equal(await page.locator('#place-panel .plugin-frame').count(), 0);
  }
}

try {
  await mkdir(oldDirectory);
  await mkdir(output, { recursive: true });
  await writeFile(path.join(oldDirectory, manifestFile), JSON.stringify(oldManifest));
  await writeFile(path.join(oldDirectory, 'index.html'), '<!doctype html><h1>旧版事项示例</h1>');

  const fresh = path.join(root, 'fresh');
  let page = await launch(fresh);
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  const packagedVersion = await app.evaluate(async () => {
    const fs = process.getBuiltinModule('node:fs/promises');
    const path = process.getBuiltinModule('node:path');
    return JSON.parse(await fs.readFile(path.join(process.resourcesPath, 'work-example', 'desktop.plugin.json'), 'utf8')).version;
  });
  assert.equal(packagedVersion, version);
  let card = await showOfficial(page);
  assert.equal(await readInstalled(page), undefined);
  const install = () => card.getByRole('button', { name: '安装 Plugin', exact: true }).click();
  assert.deepEqual(await submit(page, install), { status: 201, body: { installed: true, version } });
  await card.getByRole('button', { name: '停用', exact: true }).waitFor();
  assert.equal((await readInstalled(page)).source.kind, 'bundled');
  await showWork(page, true);
  card = await showOfficial(page);
  await card.getByRole('button', { name: '停用', exact: true }).click();
  await card.getByRole('button', { name: '启用', exact: true }).waitFor();
  await showWork(page, false);
  await app.close();
  app = undefined;

  const old = path.join(root, 'existing');
  page = await launch(old);
  card = await showOfficial(page);
  await page.getByRole('button', { name: '导入插件目录', exact: true }).click();
  const update = card.getByRole('button', { name: `更新至 v${version}`, exact: true });
  await update.waitFor();
  await card.getByText('显示位置与图标', { exact: true }).click();
  const placement = card.getByLabel(`${release.contributes.views[0].title}显示位置`, { exact: true });
  await placement.selectOption('navigation');
  const view = release.contributes.views[0].id;
  await page.waitForFunction(async ({ id, view }) => {
    const { plugins } = await window.beings.plugins.list();
    return plugins.find(plugin => plugin.manifest.id === id)?.placements?.[view] === 'navigation';
  }, { id, view });
  await card.getByRole('button', { name: '停用', exact: true }).click();
  await card.getByRole('button', { name: '启用', exact: true }).waitFor();

  const settings = { filter: '待判断', showArchived: true };
  const dataFile = path.join(old, 'plugins', 'data', `${id}.json`);
  await mkdir(path.dirname(dataFile), { recursive: true });
  await writeFile(dataFile, JSON.stringify(settings));
  const before = await readInstalled(page);
  assert.equal(before.manifest.version, oldVersion);
  assert.equal(before.source.kind, 'local');
  assert.equal(before.enabled, false);

  await app.evaluate(() => { globalThis.approvePluginReview = false; });
  assert.deepEqual(await submit(page, () => update.click()), { status: 200, body: { installed: false } });
  assert.deepEqual(await readInstalled(page), before);
  await update.waitFor();
  await app.evaluate(() => { globalThis.approvePluginReview = true; });

  assert.deepEqual(await submit(page, () => update.click()), { status: 200, body: { installed: true, version } });
  await update.waitFor({ state: 'detached' });
  assert.equal(await placement.inputValue(), 'navigation');
  const after = await readInstalled(page);
  assert.equal(after.manifest.version, version);
  assert.equal(after.source.kind, 'bundled');
  assert.equal(after.enabled, false);
  assert.equal(after.installedAt, before.installedAt);
  assert.deepEqual(after.placements, before.placements);
  assert.equal(await readFile(dataFile, 'utf8'), JSON.stringify(settings));
  const reviews = await app.evaluate(() => globalThis.pluginReviews);
  assert.match(reviews.at(-1).detail, /新增能力：启用时接管事项入口.*外部会话同步范围/);
  assert.match(reviews.at(-1).message, /从 v1\.1\.0 更新至/);

  const repeated = await submit(page, () => page.evaluate(async url => { await fetch(url, { method: 'POST' }); }, installURL));
  assert.equal(repeated.status, 409);
  assert.match(repeated.body.error, /已是当前版本或更新版本/);
  await showWork(page, false);
  card = await showOfficial(page);
  await card.getByRole('button', { name: '启用', exact: true }).click();
  await card.getByRole('button', { name: '停用', exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'official-work-plugin-installed.png') });
  await showWork(page, true);

  await app.close();
  app = undefined;
  page = await launch(old);
  assert.equal((await readInstalled(page)).manifest.version, version);
  assert.equal((await readInstalled(page)).enabled, true);
  assert.deepEqual((await readInstalled(page)).placements, before.placements);
  assert.equal(await readFile(dataFile, 'utf8'), JSON.stringify(settings));
  await showWork(page, true);
  card = await showOfficial(page);
  await card.getByRole('button', { name: '停用', exact: true }).click();
  await card.getByRole('button', { name: '启用', exact: true }).waitFor();
  await showWork(page, false);
  assert.deepEqual(errors, []);
  await writeFile(path.join(output, 'official-work-plugin-network.json'), JSON.stringify(observed, null, 2) + '\n');
  console.log('PASS: packaged client installed and upgraded the official Work plugin, preserved configuration, and restored native Work when disabled.');
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
