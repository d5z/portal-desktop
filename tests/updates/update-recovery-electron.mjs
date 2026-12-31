// Exercise the production main process/preload and mutation queue. Network,
// credentials, dialogs, staging and the OS stop command are fixtures; native service
// replacement/rollback is covered by runtime-update-native.test.ts.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import electron from 'electron';
import { desktopFixtureBanner } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'town-update-recovery-'));
const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><title>Upgrade recovery IPC fixture</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const shell = `http://127.0.0.1:${server.address().port}/`;
let app;
const json = async file => JSON.parse(await readFile(file, 'utf8'));

try {
  await build({ entryPoints: ['desktop/preload/preload.ts'], bundle: true, platform: 'node', format: 'cjs',
    external: ['electron'], outfile: path.join(root, 'preload.js') });
  await build({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
    import { app, dialog, net, safeStorage } from 'electron';
    import { BackgroundPortal } from './desktop/main/portal/background';
    globalThis.fixtureDefaultApp = true;
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = text => Buffer.from(text);
    safeStorage.decryptString = bytes => bytes.toString();
    dialog.showMessageBox = async () => ({ response: 0 });
    dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(1); };
    const fetch = net.fetch.bind(net);
    net.fetch = async (url, options) => {
      const address = typeof url === 'string' ? url : url.url;
      if (address.startsWith(${JSON.stringify(shell)})) return fetch(url, options);
      if (address.startsWith('https://beings.town/api/v1/desktop/updates?')) {
        globalThis.updateQuery = Object.fromEntries(new URL(address).searchParams);
        await new Promise(resolve => { globalThis.releaseCheck = resolve; });
        if (!globalThis.offerPreview) return Response.json({ update_available: false });
        const mac = process.platform === 'darwin';
        return Response.json({ update_available: true, release: {
          version: '99.0.0-rc.2', tag: 'v99.0.0-rc.2', channel: 'rc',
          artifact: { asset_id: 'fixture', platform: process.platform, arch: process.arch,
            name: mac ? 'Being-99.0.0-rc.2-macos-' + process.arch + '.zip' : 'Being-99.0.0-rc.2-windows-x64-Setup.exe',
            kind: mac ? 'archive' : 'installer', size: 42, sha256: 'a'.repeat(64),
            download_url: 'https://beings.town/api/v1/desktop/releases/v99.0.0-rc.2/assets/fixture/download' },
        } });
      }
      if (address.startsWith('https://fixture.invalid/') && process.env.RECOVERY_OFFLINE !== '1')
        return Response.json({ being_name: 'fixture' });
      return new Response('Fixture offline', { status: 503 });
    };
    globalThis.stoppedCandidates = [];
    BackgroundPortal.prototype.unload = async function(service) { globalThis.stoppedCandidates.push(service.root); };
    require('./desktop/main/main');
  ` }, bundle: true, platform: 'node', format: 'cjs', external: ['electron', 'bufferutil', 'utf-8-validate'],
    banner: desktopFixtureBanner,
    define: { PORTAL_DESKTOP_DEV_ASSETS: JSON.stringify(path.resolve('desktop/generated')), MAIN_WINDOW_VITE_DEV_SERVER_URL: JSON.stringify(shell), MAIN_WINDOW_VITE_NAME: '"main_window"',
      PORTAL_DESKTOP_BUILD: '"recovery-test"',
      'process.defaultApp': 'globalThis.fixtureDefaultApp' },
    plugins: [{ name: 'installer-boundary-fixture', setup(build) {
      // Exercise the real downloader on failures. Successful staging and the
      // external installer are simulated so no installed application is touched.
      build.onResolve({ filter: /^\.\/manual-installer$/ }, args => /updates[\\/]desktop\.ts$/.test(args.importer) ? { path: 'installer', namespace: 'fixture' } : undefined);
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ resolveDir: process.cwd(), contents: `
        import { stageInstaller as stage } from './desktop/main/updates/manual-installer';
        export async function stageInstaller(directory, version, source, executable, fetcher, options) {
          globalThis.stagedTarget = { version, url: source.downloadUrl };
          globalThis.stagedInstallers = (globalThis.stagedInstallers || 0) + 1;
          if (globalThis.failStage) {
            const response = globalThis.failStage === 'download'
              ? new Response(new ReadableStream({
                  start(controller) { controller.enqueue(new Uint8Array(38)); },
                  pull(controller) { controller.error(new Error('connection interrupted')); },
                }))
              : new Response(new Uint8Array(globalThis.failStage === 'short' ? 38 : source.size));
            return stage(directory, version, source, executable, async () => response, options);
          }
          return Object.assign(async () => {
            globalThis.handoffAttempts = (globalThis.handoffAttempts || 0) + 1;
            if (globalThis.failHandoff) throw new Error('fixture handoff failed');
          }, { discard: async () => {} });
        }
      `, loader: 'ts' }));
    } }],
    loader: { '.py': 'text', '.ps1': 'text' }, outfile: path.join(root, 'main.cjs') });

  // Run recovery with a saved English preference and the existing Chinese
  // takeover record. Window state transitions are covered by window-presentation.test.ts.
  const windowedEnglish = process.argv.includes('--windowed-en');
  const scenarios = ['paused-install', 'offline-rollback', 'retry-rollback', 'download-race', 'version-recovery'];
  const selected = process.argv.slice(2).filter(arg => arg !== '--windowed-en');
  assert(selected.every(scenario => scenarios.includes(scenario)), 'Unknown or unsupported recovery scenario');
  // Electron reads the base from the temporary application on every launch.
  // Only the release suffix stands in for the value inlined by Vite.
  async function launch(profile, version, offline = true) {
    const base = version.split('-')[0];
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'portal-desktop', version: base, main: 'main.cjs' }));
    app = await launchDesktop({ executablePath: electron, args: [root],
      env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile,
        PORTAL_DESKTOP_RELEASE_SUFFIX: version.slice(base.length), RECOVERY_OFFLINE: offline ? '1' : '0' } });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.beings));
    // snapshot queues behind startup, so all startup decisions are complete.
    const state = await page.evaluate(() => window.beings.snapshot());
    if (windowedEnglish) assert.equal(await page.evaluate(() => window.beings.locale), 'en');
    return { page, state };
  }
  async function assertVersion(page, current, target) {
    assert.equal(await app.evaluate(({ app }) => app.getVersion()), current.split('-')[0]);
    const update = await page.evaluate(() => window.beings.updateState());
    const report = await page.evaluate(() => window.beings.diagnostics());
    assert.equal(update.currentVersion, current);
    assert.equal(report.version, current);
    if (target) {
      const check = report.checks.find(item => item.name === (windowedEnglish ? 'Client update' : '客户端更新'));
      assert.equal(check?.status, current === target ? 'ok' : 'warning');
      assert(check.detail.includes(current) && check.detail.includes(target), check.detail);
    }
    return update;
  }
  // Only enable the download gate after startup. No real application is replaced.
  const enableDownloads = () => app.evaluate(({ app }, resources) => {
    Object.defineProperty(process, 'resourcesPath', { value: resources });
    Object.defineProperty(app, 'isPackaged', { value: true });
    globalThis.fixtureDefaultApp = false;
  }, path.resolve('resources'));
  async function installAndQuit(page) {
    const closed = app.waitForEvent('close', { timeout: 15000 });
    const installing = page.evaluate(() => window.beings.installUpdate()).catch(error => {
      if (!/closed|destroyed/i.test(String(error))) throw error;
    });
    await closed; await installing; app = undefined;
  }
  for (const scenario of selected.length ? selected : scenarios) {
    const profile = path.join(root, scenario);
    await mkdir(profile);
    if (windowedEnglish) await writeFile(path.join(profile, 'language'), 'en');
    const installFile = path.join(profile, 'client-install.json');
    if (scenario === 'version-recovery') {
      // No connection or runtime bundle. The helper handed off but the old RC
      // opened again. Matching numeric bases alone cannot confirm the upgrade.
      const previous = '99.0.0-rc.1', target = '99.0.0-rc.2';
      await writeFile(installFile, JSON.stringify({ schema: 1, from: '99.0.0', target, foreground: false, services: [] }));
      const { page } = await launch(profile, previous);
      assert.equal((await assertVersion(page, previous, target)).lastAttempt.stage, 'restart');
      await assert.rejects(readFile(installFile), { code: 'ENOENT' });
      await enableDownloads();
      await app.evaluate(() => { globalThis.offerPreview = true; });
      const checking = page.evaluate(() => window.beings.checkUpdates());
      await page.waitForFunction(async () => (await window.beings.updateState()).phase === 'checking');
      await app.evaluate(() => globalThis.releaseCheck());
      const available = await checking;
      assert.equal(available.latestVersion, target);
      assert.equal(available.lastAttempt.stage, 'restart');
      assert.equal(await app.evaluate(() => globalThis.updateQuery.current_version), previous);
      for (const stage of ['download', 'short', 'verification']) {
        await app.evaluate((_, value) => { globalThis.failStage = value; }, stage);
        const error = stage === 'download' ? /download failed|下载失败/i : /verification failed|校验失败/i;
        await assert.rejects(page.evaluate(version => window.beings.downloadUpdate(version), target), error);
        const update = await assertVersion(page, previous, target);
        assert.equal(update.lastAttempt.stage, stage === 'download' ? 'download' : 'verification');
        assert.equal(update.phase, 'available');
        assert.equal(update.activity, undefined);
        await assert.rejects(readFile(installFile), { code: 'ENOENT' });
      }
      await app.evaluate(() => { globalThis.failStage = undefined; });
      await page.evaluate(version => window.beings.downloadUpdate(version), target);
      assert.equal((await assertVersion(page, previous)).activity.phase, 'ready');
      await installAndQuit(page);
      assert.equal((await json(installFile)).target, target);
      const { page: upgraded } = await launch(profile, target);
      assert.equal((await assertVersion(upgraded, target, target)).lastAttempt.stage, 'running');
      await assert.rejects(readFile(installFile), { code: 'ENOENT' });
      await app.close(); app = undefined;
      console.log('PASS: old RC after handoff, download and verification failures, retry and confirmed target RC on relaunch');
      continue;
    }
    await writeFile(path.join(profile, 'connection.json'), JSON.stringify({ version: 1,
      settings: { workspace: root, portalName: 'fixture', autoStart: false, backgroundEnabled: false, allowExec: false, kitsEnabled: false },
      credential: Buffer.from(JSON.stringify({ link: 'https://fixture.invalid/fixture/?token=fixture' })).toString('base64') }));
    await writeFile(installFile, JSON.stringify({ schema: 1, from: '0.1.10', target: '0.1.11', foreground: false, services: [] }));
    const hold = JSON.stringify({ schema: 1, identity: 'fixture.invalid/fixture', phase: 'blocked', replacing: false,
      message: 'subagent 安装或配置失败。请检查网络和模型配置；可取消勾选后先连接 Being。' });
    await writeFile(path.join(profile, 'portal-takeover.json'), hold);
    const journalFile = path.join(profile, 'runtime-update.json');
    const previous = { label: 'isolated-fixture', root: path.join(profile, 'external'), file: path.join(profile, 'launch.plist'), existing: true };
    const candidate = { ...previous, root: path.join(profile, 'portal-service/candidate'), existing: false };
    const journal = JSON.stringify({ schema: 1, previous, candidate, enabled: false });
    if (scenario === 'offline-rollback' || scenario === 'retry-rollback') await writeFile(journalFile, scenario === 'retry-rollback' ? '{"schema":9}' : journal);
    const current = scenario === 'download-race' ? '99.0.0-rc.1' : '0.1.10';
    const { page, state } = await launch(profile, current, scenario !== 'paused-install');
    if (scenario === 'retry-rollback') {
      assert.equal(state.portal.phase, 'error');
      assert.deepEqual(await json(journalFile), { schema: 9 });
      await writeFile(journalFile, journal);
      // The trusted manual entry must retry local rollback before the offline
      // connection check, even though startup marked recovery as blocked.
      await assert.rejects(page.evaluate(() => window.beings.startPortal()), /连接|Being/);
    } else if (scenario === 'paused-install') {
      assert.equal(state.portal.phase, 'error');
      assert.equal((await json(installFile)).target, '0.1.11');
    }
    if (scenario === 'offline-rollback' || scenario === 'retry-rollback') {
      await assert.rejects(readFile(journalFile), { code: 'ENOENT' });
      assert.deepEqual(await app.evaluate(() => globalThis.stoppedCandidates), [candidate.root]);
      await assertVersion(page, current, '0.1.11');
    }
    if (scenario === 'download-race') {
      await enableDownloads();
      const cancelled = page.evaluate(() => Promise.all([window.beings.downloadUpdate(), window.beings.downloadUpdate()]));
      await page.waitForFunction(async () => (await window.beings.updateState()).phase === 'checking');
      await page.evaluate(() => window.beings.cancelUpdate());
      await app.evaluate(() => globalThis.releaseCheck());
      await cancelled;
      assert.equal(await app.evaluate(() => globalThis.stagedInstallers || 0), 0);
      const preview = await assertVersion(page, current);
      assert.equal(preview.channel, 'rc');
      if (process.platform === 'darwin') {
        const help = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items
          .find(item => ['Help', '帮助'].includes(item.label))?.submenu.items.map(item => !!item.submenu));
        assert.deepEqual(help, [false]);
      }
      assert.equal(preview.phase, 'current');
      assert.equal(await app.evaluate(() => globalThis.updateQuery.channel), 'rc');
      await assert.rejects(page.evaluate(() => window.beings.checkUpdates('stable')));
      await app.evaluate(() => { globalThis.offerPreview = true; });
      const checking = page.evaluate(() => window.beings.checkUpdates());
      await page.waitForFunction(async () => (await window.beings.updateState()).phase === 'checking');
      const query = await app.evaluate(() => globalThis.updateQuery);
      assert.equal(query.current_version, preview.currentVersion);
      assert.equal(query.channel, 'rc');
      const downloads = page.evaluate(() => Promise.all([window.beings.downloadUpdate('99.0.0-rc.2'), window.beings.downloadUpdate('99.0.0-rc.2')]));
      // Ensure both renderer IPC calls are delivered before resolving metadata.
      await page.evaluate(() => window.beings.snapshot());
      await app.evaluate(() => globalThis.releaseCheck());
      await checking; await downloads;
      assert.equal(await app.evaluate(() => globalThis.stagedInstallers), 1);
      assert.deepEqual(await app.evaluate(() => globalThis.stagedTarget), {
        version: '99.0.0-rc.2', url: 'https://beings.town/api/v1/desktop/releases/v99.0.0-rc.2/assets/fixture/download',
      });
      assert.equal((await page.evaluate(() => window.beings.updateState())).activity.phase, 'ready');
      await app.evaluate(() => { globalThis.failHandoff = true; });
      await assert.rejects(page.evaluate(() => window.beings.installUpdate()), /handoff failed/);
      const failed = await assertVersion(page, current, '99.0.0-rc.2');
      assert.equal(failed.activity.phase, 'ready');
      assert.equal(failed.lastAttempt.stage, 'handoff');
      await app.evaluate(() => { globalThis.failHandoff = false; });
      await installAndQuit(page);
      assert.equal((await json(installFile)).target, '99.0.0-rc.2');
      console.log('PASS: concurrent downloads, cancellation during metadata, failed handoff and successful in-app retry');
      continue;
    }
    // The installer-control entry uses the same prepare/recovery/shutdown path
    // as the downloaded installer, without replacing any real application.
    const closed = app.waitForEvent('close', { timeout: 15000 });
    const args = ['fixture', '--prepare-installer=0.1.12'];
    if (scenario === 'retry-rollback') args.push('--installer-release=0.1.12-rc.3');
    await app.evaluate(({ app }, argv) => app.emit('second-instance', {}, argv), args);
    await closed;
    app = undefined;
    assert.equal((await json(installFile)).target, scenario === 'retry-rollback' ? '0.1.12-rc.3' : '0.1.12');
    assert.equal(await readFile(path.join(profile, 'portal-takeover.json'), 'utf8'), hold);
    console.log(`PASS: production main/preload ${scenario}, safe installer shutdown and retained takeover decision`);
  }
} finally {
  if (app) await app.close();
  await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
