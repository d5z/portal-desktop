// Real renderer, preload and IPC; log fixtures and file-manager calls stay isolated.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { build as buildRenderer } from 'vite';
import electron from 'electron';
import { strFromU8, unzipSync } from 'fflate';
import { previewRenderer, desktopFixtureBanner } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const temporary = await mkdtemp(path.join(os.tmpdir(), 'client-logs-ui-'));
let app;
const server = createServer((_request, response) => {
  response.writeHead(200, { 'Cache-Control': 'public, max-age=3600' });
  response.end('x'.repeat(1024 * 1024));
});
try {
  const assets = path.join(temporary, 'renderer'), buildDirectory = path.join(temporary, 'build');
  const profile = path.join(temporary, 'profile'), downloads = path.join(temporary, 'downloads');
  await mkdir(path.join(profile, 'logs'), { recursive: true });
  await mkdir(downloads);
  await writeFile(path.join(profile, 'language'), 'zh');
  await writeFile(path.join(profile, 'logs/client-errors.log'), 'fixture client failure\n');
  await writeFile(path.join(profile, 'logs/client-runtime.log.previous'), 'first client startup\n' + 'normal client output\n'.repeat(220000) + 'last client event\n');
  await writeFile(path.join(profile, 'portal.log'), 'fixture Portal output\n'.repeat(12000) + 'Authorization: Bearer private-fixture\n');
  await writeFile(path.join(profile, 'connection.url'), 'private connection file');
  await buildRenderer({ define: previewRenderer, configFile: path.resolve('vite.renderer.config.ts'), build: { outDir: assets } });
  await build({ entryPoints: ['desktop/main/main.ts'], outfile: path.join(buildDirectory, 'main.js'),
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], loader: { '.py': 'text', '.ps1': 'text' },
    banner: desktopFixtureBanner,
    define: { PORTAL_DESKTOP_DEV_ASSETS: JSON.stringify(assets), MAIN_WINDOW_VITE_DEV_SERVER_URL: 'undefined', MAIN_WINDOW_VITE_NAME: '"main_window"',
      'process.env.PORTAL_DESKTOP_RELEASE_SUFFIX': '"-beta.12"', PORTAL_DESKTOP_BUILD: '"logs-test"', PORTAL_DESKTOP_UPDATE_REPOSITORY: '"fixture/repo"' },
  });
  await build({ entryPoints: ['desktop/preload/preload.ts'], outfile: path.join(buildDirectory, 'preload.js'),
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
  app = await launchDesktop({ executablePath: electron, args: [path.join(buildDirectory, 'main.js')],
    env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
  await app.evaluate(({ app, shell }, downloads) => {
    app.setPath('downloads', downloads);
    shell.showItemInFolder = file => { globalThis.revealedArchive = file; };
  }, downloads);
  const page = await app.firstWindow(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('#options-trigger').click();
  await page.locator('#client-version').getByText('Beta 12', { exact: true }).waitFor();
  await page.getByRole('button', { name: '收集日志', exact: true }).click();
  await page.getByText('日志已打包，已在下载文件夹中显示。', { exact: true }).waitFor();
  const file = await app.evaluate(() => globalThis.revealedArchive);
  assert.equal(path.dirname(file), downloads);
  assert.match(file, /Being-logs-.*\.zip$/);
  const files = unzipSync(await readFile(file));
  assert.match(strFromU8(files['client/client-errors.log']), /fixture client failure/);
  assert.match(strFromU8(files['client/client-runtime.log']), /\[client-start\]/);
  assert.match(strFromU8(files['client/client-runtime.log']), /version=\d+\.\d+\.\d+-beta\.12 /);
  const completeLog = strFromU8(files['client/client-runtime.log.previous']);
  assert(completeLog.startsWith('first client startup\n'));
  assert(completeLog.endsWith('last client event\n'));
  assert(completeLog.length > 4 * 1024 * 1024);
  assert.match(strFromU8(files['portal/runtime-1/portal.log']), /fixture Portal output/);
  assert(!strFromU8(files['portal/runtime-1/portal.log']).includes('private-fixture'));
  assert(files['portal/portal-runtime.log']); assert(files['portal/portal-status.json']);
  assert(!Object.keys(files).some(name => name.endsWith('connection.url')));
  await page.locator('#options-trigger').click();
  assert.equal(await page.getByRole('button', { name: '收集日志', exact: true }).isEnabled(), true);
  assert.deepEqual(errors, []);
  console.log('PASS: More menu collects client and Portal logs into a redacted ZIP and reveals it through the native shell.');
  const attempt = path.join(profile, 'client-updates', randomUUID());
  await mkdir(attempt, { recursive: true });
  const old = path.join(attempt, 'portal-desktop-0.1.2-macos-arm64.zip');
  const next = path.join(attempt, 'portal-desktop-99.0.0-windows-x64-Setup.exe');
  await writeFile(old, 'installer');
  await writeFile(next, 'pending');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/fixture';
  await app.evaluate(async ({ session }, url) => {
    for (const jar of [session.defaultSession, session.fromPartition('persist:beings-browser')]) {
      await jar.cookies.set({ url, name: 'test', value: 'keep' });
      await (await jar.fetch(url)).arrayBuffer();
    }
  }, url);
  await page.evaluate(() => localStorage.setItem('draft', 'keep'));
  const cacheSizes = () => app.evaluate(({ session }) => Promise.all(
    [session.defaultSession, session.fromPartition('persist:beings-browser')].map(jar => jar.getCacheSize())));
  assert((await cacheSizes()).every(size => size >= 1024 * 1024));
  await page.locator('#client-settings-button').click();
  await page.locator('#settings-tab-general').click();
  const clear = page.locator('#settings-panel-general').getByRole('button', { name: '清理缓存' });
  const prompt = page.getByRole('dialog', { name: '清理缓存', exact: true });
  await clear.click();
  assert.equal(await prompt.getByRole('checkbox').isChecked(), false);
  await prompt.getByRole('button', { name: '取消' }).click();
  await prompt.waitFor({ state: 'hidden' });
  assert((await cacheSizes()).every(size => size >= 1024 * 1024));
  await clear.click();
  await prompt.getByRole('button', { name: '清理缓存' }).click();
  await page.getByText('缓存已清理。', { exact: true }).waitFor();
  assert((await cacheSizes()).every(size => size < 1024 * 1024));
  assert.equal(await readFile(old, 'utf8'), 'installer');
  await clear.click();
  await prompt.getByRole('checkbox').check();
  await prompt.getByRole('button', { name: '清理缓存' }).click();
  await prompt.waitFor({ state: 'hidden' });
  await page.waitForFunction(node => !node.disabled, await clear.elementHandle());
  await assert.rejects(readFile(old), { code: 'ENOENT' });
  assert.equal(await readFile(next, 'utf8'), 'pending');
  assert.equal(await page.evaluate(() => localStorage.getItem('draft')), 'keep');
  assert.deepEqual(await app.evaluate(async ({ session }, url) => Promise.all(
    [session.defaultSession, session.fromPartition('persist:beings-browser')].map(async jar =>
      (await jar.cookies.get({ url, name: 'test' }))[0].value)), url), ['keep', 'keep']);
  assert.deepEqual(errors, []);
  console.log('PASS: cache confirmation, optional installer cleanup, cookies and local storage.');
} finally {
  server.close();
  if (app) await app.close();
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
