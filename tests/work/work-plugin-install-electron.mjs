import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { desktopExecutable, openNavigation } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { selectPluginFixture } from '../support/plugin-fixture.mjs';
import board from '../support/plugin-manifest.json' with { type: 'json' };

const executablePath = await desktopExecutable();
const profile = await mkdtemp(path.join(os.tmpdir(), 'town-retired-plugin-'));
const id = 'beings.work-example';
const errors = [];
let app;

async function launch() {
  app = await launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile, PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1' } });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ protocol }) => {
    protocol.handle('https', () => Response.json({ kits: [], count: 0 }));
  });
  await page.locator('#client-main').waitFor();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openNavigation(page, '工具库');
  await page.getByRole('radio', { name: 'Plugin', exact: true }).click();
  await page.getByRole('tab', { name: '官方插件', exact: true }).click();
  const library = await page.evaluate(() => window.beings.plugins.list());
  assert(!library.official?.some(plugin => plugin.id === id));
  assert.deepEqual(library.problems, []);
  const response = await page.evaluate(async id => {
    const reply = await fetch('beings://desktop/api/plugins/' + id, { method: 'POST' });
    return { status: reply.status, body: await reply.json() };
  }, id);
  assert.deepEqual(response, { status: 404, body: { error: '当前客户端未提供此官方插件。' } });
  assert.equal(await page.evaluate(() => window.beings.confirmationPending()), null);
  return page;
}

try {
  let page = await launch();
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(await app.evaluate(() => {
    const fs = process.getBuiltinModule('node:fs');
    const path = process.getBuiltinModule('node:path');
    return fs.existsSync(path.join(process.resourcesPath, 'work-example'));
  }), false);
  const list = page.locator('#plugin-library-town .catalog-list');
  await page.getByRole('searchbox', { name: '搜索 Town 插件' }).fill('事项示例');
  await list.getByText('没有匹配的插件').waitFor();
  assert.deepEqual(await page.evaluate(async () => (await window.beings.plugins.list()).plugins), []);

  // Import an inert package with the retired ID and simulate its old bundled provenance.
  await selectPluginFixture(app, profile, { ...board, id });
  await page.getByRole('button', { name: '导入插件目录' }).click();
  await page.getByRole('dialog', { name: '安装客户端插件' }).getByRole('button', { name: '安装并启用' }).click();
  const card = page.locator('#plugin-library-town .plugin-card');
  await card.getByRole('button', { name: '停用', exact: true }).click();
  await card.getByRole('button', { name: '启用', exact: true }).waitFor();
  await app.close();
  app = undefined;
  const file = path.join(profile, 'plugins', 'packages', id + '.json');
  const previous = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(previous.enabled, false);
  previous.source = { kind: 'bundled' };
  await writeFile(file, JSON.stringify(previous));
  const data = path.join(profile, 'plugins', 'data', id + '.json');
  await mkdir(path.dirname(data), { recursive: true });
  await writeFile(data, '{"saved":true}');

  page = await launch();
  await page.locator('#plugin-library-town .catalog-list').getByRole('button', { name: /Board/ }).click();
  const restored = page.locator('#plugin-library-town .plugin-card');
  await restored.getByRole('button', { name: '启用', exact: true }).waitFor();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), previous);
  assert.equal(await readFile(data, 'utf8'), '{"saved":true}');
  await restored.getByRole('button', { name: '启用', exact: true }).click();
  await restored.getByRole('button', { name: '停用', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: packaged client omits the retired release, rejects its install URL and preserves existing installs.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
