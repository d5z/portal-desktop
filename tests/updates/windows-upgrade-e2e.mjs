// Real NSIS Setup and client update handoff, with an isolated installation,
// profile and local Being. PORTAL_DESKTOP_BASELINE_SETUP selects a real historical
// installer; without it the older version is a generated version fixture.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { access, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import * as asar from '@electron/asar';
import { buildWindowsInstaller } from '../../scripts/build-windows-installer.mjs';
import { parseReleaseTag } from '../../scripts/release-tag.mjs';
import { WebSocketServer } from 'ws';
import { desktopExecutable, waitForChatReady } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { interceptRelease } from '../support/upgrade-release.mjs';
import { isolateWindowsInstallation, powershell, psQuote } from '../support/windows-installation.mjs';
import { assertSingleClientWindow } from '../support/windows-client-windows.mjs';
import { processIdentity, replacementProcess } from '../support/windows-processes.mjs';

if (process.platform !== 'win32') throw new Error('Run this test on Windows.');
const execute = promisify(execFile), sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Setup was still running at 150 seconds while replacing the published installation on CI.
const setupTimeout = 300_000;
async function runProcess(file, args, env, timeout = setupTimeout) {
  await new Promise((resolve, reject) => {
    // Explorer/NSIS descendants may retain pipes after the installer exits.
    const child = spawn(file, args, { env, windowsHide: false, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${path.basename(file)} ${args.join(' ')} timed out after ${timeout} ms.`)); }, timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`${path.basename(file)} exited ${code}`)); });
  });
}
const json = async file => JSON.parse(await readFile(file, 'utf8'));
async function until(label, predicate, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await predicate(); if (value) return value; await pause(250); }
  throw new Error(`Timed out: ${label}`);
}
const root = await mkdtemp(path.join(os.tmpdir(), 'portal-win-upgrade-'));
const profile = path.join(root, 'profile'), workspace = path.join(root, '工作目录'), kits = path.join(root, 'kits');
const pkg = await json(new URL('../../package.json', import.meta.url));
const historicalSetup = process.env.PORTAL_DESKTOP_BASELINE_SETUP;
if (process.env.PORTAL_DESKTOP_REQUIRE_HISTORICAL_BASELINE === '1') {
  assert(historicalSetup && process.env.PORTAL_DESKTOP_BASELINE_VERSION, 'Release validation requires a verified historical installer and version.');
}
// Artifact builds need a valid older fixture even when the new patch number is zero.
const previous = historicalSetup
  ? (process.env.PORTAL_DESKTOP_BASELINE_VERSION || path.basename(historicalSetup).match(/^(?:Being|portal-desktop)-(\d+\.\d+\.\d+)-windows-x64-Setup\.exe$/)?.[1])
  : '0.0.1';
assert(previous, 'Specify PORTAL_DESKTOP_BASELINE_VERSION for a historical installer with a nonstandard filename.');
assert.match(previous, /^\d+\.\d+\.\d+$/);
const packaged = path.dirname(await desktopExecutable());
const bundle = await json(path.join(packaged, 'resources/runtime-bundle.json'));
const make = path.resolve(process.env.PORTAL_DESKTOP_PACKAGE_OUT || 'out', 'make/nsis');
const setups = (await readdir(make)).filter(name => /setup\.exe$/i.test(name));
assert.equal(setups.length, 1, 'Build the current Setup with pnpm run make first.');
const releaseVersion = bundle.releaseVersion ?? pkg.version;
const { channel } = parseReleaseTag('v' + releaseVersion);
const legacy = historicalSetup && /^0\.1\.(?:[0-9]|1[0-9]|2[01])$/.test(previous);
if (legacy) assert.equal(releaseVersion, '0.1.22-rc.4');
const offeredVersion = legacy ? pkg.version : releaseVersion;
const setup = path.join(make, setups[0]);
const asset = `${legacy ? 'portal-desktop' : pkg.productName}-${offeredVersion}-windows-x64-Setup.exe`;
assert.equal(setups[0], `${pkg.productName}-${pkg.version}-windows-x64-Setup.exe`);
const sums = `${sha(await readFile(setup))}  ${asset}\n`;
const installation = await isolateWindowsInstallation(root);
const env = { ...installation.environment, PORTAL_DESKTOP_USER_DATA: profile };
const installed = path.join(installation.installedRoot, `${pkg.productName}.exe`);
const ownedProcesses = new Map(), pending = new Map();
let app, upgradedPid, relay, nextId = 0, passed = false;
const token = 'local-windows-upgrade-fixture';
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://fixture.invalid');
  const reply = data => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.searchParams.get('token') !== token) { response.writeHead(401); response.end(); return; }
  if (url.pathname.endsWith('/api/status')) return reply({ being_name: 'upgrade-fixture' });
  if (url.pathname.endsWith('/api/history')) return reply({ messages: [] });
  if (url.pathname.endsWith('/api/stream/active')) { response.writeHead(204); response.end(); return; }
  if (url.pathname.endsWith('/api/llm/config')) return reply({ model: 'retained-model', provider: 'fixture' });
  reply({ status: 'ok' });
});
const wss = new WebSocketServer({ server, path: '/_relay' });
wss.on('connection', socket => {
  let ready = false;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (!ready) {
      assert.equal(message.loom_token, token); assert.equal(message.being_id, 'upgrade-fixture');
      ready = true; relay = socket;
      socket.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' })); return;
    }
    if (message.type === 'keepalive') { socket.send(JSON.stringify({ type: 'keepalive_ack' })); return; }
    const waiter = pending.get(message.id);
    if (waiter) { pending.delete(message.id); clearTimeout(waiter.timer); message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result); }
  });
});
function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId, timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC timed out: ${method}`)); }, 10_000);
    pending.set(id, { resolve, reject, timer }); relay.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
}
async function clients() {
  return JSON.parse(await powershell(`
    $root=${psQuote(installation.installedRoot + path.sep)};
    $items=@(Get-CimInstance Win32_Process -Filter "Name='Being.exe' OR Name='portal-desktop.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root,[StringComparison]::OrdinalIgnoreCase) -and $_.CommandLine -notmatch '--type=' } | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine,@{Name='MainWindowHandle';Expression={$p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if ($p) { $p.MainWindowHandle.ToInt64() } else { 0 }}});
    # Electron also runs the client's Node plugin worker, without a --type flag.
    # Count root client processes; retain orphan workers as failures.
    $mains=@($items | Where-Object { $_.ParentProcessId -notin $items.ProcessId });
    ConvertTo-Json -InputObject $mains -Compress
  `));
}
async function rememberPortal(pid) {
  const identity = await processIdentity(pid);
  assert(identity, 'The connected Portal process must be running');
  ownedProcesses.set(pid, identity);
  return identity;
}
try {
  await Promise.all([mkdir(workspace), mkdir(kits)]);
  let baselineSetup = historicalSetup && path.resolve(historicalSetup);
  if (!baselineSetup) {
  const baseline = path.join(root, 'baseline'), unpacked = path.join(root, 'asar');
  await cp(packaged, baseline, { recursive: true });
  const appAsar = path.join(baseline, 'resources/app.asar');
  asar.extractAll(appAsar, unpacked);
  const oldPackage = await json(path.join(unpacked, 'package.json'));
  await writeFile(path.join(unpacked, 'package.json'), JSON.stringify({ ...oldPackage, version: previous }));
  await asar.createPackage(unpacked, appAsar);
  asar.uncache(appAsar);
  await writeFile(path.join(baseline, 'resources/runtime-bundle.json'), JSON.stringify({ ...bundle, clientVersion: previous, releaseVersion: previous, id: sha('baseline:' + bundle.id) }));
  const baselineOutput = path.join(root, 'baseline-setup');
  await buildWindowsInstaller(baseline, baselineOutput, previous, false);
  baselineSetup = path.join(baselineOutput, `${pkg.productName}-${previous}-windows-x64-Setup.exe`);
  }
  await runProcess(baselineSetup, [`/D=${installation.installedRoot}`], env);
  console.log('NSIS installation completed; checking automatic startup.');
  const firstClient = await until('NSIS automatically opens the installed client window', async () => {
    const opened = await clients();
    return opened.length === 1 && opened[0].MainWindowHandle !== 0 ? opened[0] : false;
  });
  await until('automatic startup retains the isolated profile', () => access(profile).then(() => true, () => false));
  await assertSingleClientWindow(firstClient.ProcessId);
  const baselineExe = firstClient.ExecutablePath;
  if (legacy) {
    await rm(path.join(installation.desktop, 'Portal Desktop.lnk'));
    await installation.seedLegacyStartup();
  }
  await runProcess(baselineExe, ['--quit-for-update'], env, 30_000);
  await until('baseline client closes before controlled test launch', async () => (await clients()).length === 0);
  assert.equal(JSON.parse(asar.extractFile(path.join(installation.installedRoot, 'resources/app.asar'), 'package.json').toString()).version, previous);
  const baselineBundle = await json(path.join(installation.installedRoot, 'resources/runtime-bundle.json'));
  assert.equal(sha(await readFile(path.join(installation.installedRoot, 'resources/heart-portal.exe'))), baselineBundle.sha256);
  console.log(`PASS: real Setup installs ${previous} under the isolated installation root with its bundled Portal.`);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const configPath = path.join(root, 'custom portal.toml');
  const config = `# Preserve exact user configuration.\nworkspace = ${JSON.stringify(workspace)}\nkits_dir = ${JSON.stringify(kits)}\nkits_enabled = true\n[tools]\nexec = true\nscreenshot = false\n`;
  await writeFile(configPath, config);
  await writeFile(path.join(workspace, 'retained.txt'), '原工作文件');
  await writeFile(path.join(kits, 'retained.txt'), 'Existing Kit files');
  app = await launchDesktop({ executablePath: baselineExe, env });
  app.process().stderr.on('data', bytes => { void writeFile(path.join(root, 'client-stderr.log'), bytes, { flag: 'a' }); });
  const page = await app.firstWindow();
  await page.getByRole('button', { name: '连接我的 Being' }).waitFor();
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), previous);
  await page.evaluate(async input => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, ...input, backgroundEnabled: true, autoStart: false, allowExec: true, kitsEnabled: true, permissionMode: 'full-access' });
  }, { connectionLink: `http://127.0.0.1:${server.address().port}/upgrade-fixture/?token=${token}`, portalName: 'upgrade-fixture', ...(legacy ? { workspace } : {}), portalConfigPath: configPath });
  await until('old client Portal connects', async () => (await page.evaluate(() => window.beings.snapshot())).portal.phase === 'connected');
  const before = await page.evaluate(() => window.beings.snapshot());
  assert.equal(before.settings.workspace, workspace);
  await page.evaluate(() => window.beings.appearance('dark'));
  const oldClientPid = await app.evaluate(() => process.pid);
  const oldPortal = await rememberPortal(before.portal.pid);
  const oldTools = (await rpc('tools/list')).tools.map(tool => tool.name).sort();
  assert(oldTools.includes('portal_exec'));
  await writeFile(path.join(profile, 'retained.txt'), 'Keep user profile');
  const requestLog = path.join(root, 'release-requests.log');
  await app.evaluate(interceptRelease, {
    version: offeredVersion, channel, asset, sums, file: setup, requests: requestLog,
    repository: process.env.PORTAL_DESKTOP_UPDATE_REPOSITORY || 'd5z/portal-desktop',
  });
  const exited = new Promise(resolve => app.process().once('exit', resolve));
  await page.evaluate(async () => {
    await window.beings.checkUpdates();
    await window.beings.downloadUpdate();
    await window.beings.installUpdate();
  });
  let timer;
  try { await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Old client did not exit for installation.')), 90_000); })]); }
  finally { clearTimeout(timer); }
  app = undefined;
  console.log('Old client exited; waiting for the independent installer and new client.');
  // Give the independent installer the same budget as a direct Setup invocation.
  upgradedPid = await until('NSIS launches new client', async () => (await clients()).find(p => p.ExecutablePath === installed && p.ProcessId !== oldClientPid)?.ProcessId, setupTimeout);
  // The client process appears before setup finishes. Allow the service
  // migration and the live CIM identity check their own time on hosted Windows.
  const state = await until('new bundled Portal connects', async () => {
    const service = await json(path.join(profile, 'portal-service.json')).catch(() => null);
    if (service?.bundleId !== bundle.id) return false;
    const sample = await json(path.join(service.root, '.portal-connection-status.json')).catch(() => null);
    if (sample?.state !== 'connected') return false;
    const identity = await replacementProcess(sample.pid, oldPortal);
    if (!identity) return false;
    ownedProcesses.set(identity.pid, identity);
    return sample;
  }, 120_000);
  await until('installation transaction commits', async () => !(await readdir(profile)).includes('client-install.json'));
  const after = await json(path.join(profile, 'connection.json')), service = await json(path.join(profile, 'portal-service.json'));
  for (const key of ['endpoint', 'being', 'workspace', 'portalName', 'portalConfigPath', 'backgroundEnabled', 'autoStart', 'allowExec', 'kitsEnabled', 'permissionMode']) assert.deepEqual(after.settings[key], before.settings[key], key);
  assert.equal(sha(await readFile(path.join(service.root, 'heart-portal.exe'))), bundle.sha256);
  const actualBinary = await powershell(`(Get-CimInstance Win32_Process -Filter 'ProcessId=${state.pid}').ExecutablePath`);
  assert.equal(actualBinary.toLowerCase(), path.join(service.root, 'heart-portal.exe').toLowerCase());
  // Installers spawn many short-lived processes. A reused PID is not the old engine.
  const formerPortal = await processIdentity(before.portal.pid);
  console.log('Original Portal exit check:', { before: oldPortal, after: formerPortal });
  assert.notDeepEqual(formerPortal, oldPortal, 'The original Portal process is still running after upgrade');
  assert.equal(await readFile(configPath, 'utf8'), config);
  assert.equal(await readFile(path.join(workspace, 'retained.txt'), 'utf8'), '原工作文件');
  assert.equal(await readFile(path.join(kits, 'retained.txt'), 'utf8'), 'Existing Kit files');
  assert.equal(await readFile(path.join(profile, 'retained.txt'), 'utf8'), 'Keep user profile');
  const appearance = await json(path.join(profile, 'appearance.json'));
  assert.equal(appearance.mode ?? appearance.theme, 'dark');
  // Retain the old tools and verify the bundled file and Work tools added since the baseline.
  const expectedTools = new Set([...oldTools, 'portal_file_copy', 'portal_file_manage', 'portal_subagent_control',
    'portal_subagent_log', 'portal_subagent_spawn', 'portal_subagent_status', 'portal_client', 'portal_work']);
  assert.deepEqual((await rpc('tools/list')).tools.map(tool => tool.name).sort(), [...expectedTools].sort());
  assert.notEqual((await rpc('tools/call', { name: 'portal_file_copy', arguments: { path: 'retained.txt', destination: 'after-upgrade-copy.txt' } })).isError, true);
  assert.equal(await readFile(path.join(workspace, 'after-upgrade-copy.txt'), 'utf8'), '原工作文件');
  assert.notEqual((await rpc('tools/call', { name: 'portal_file_write', arguments: { path: 'after-upgrade.txt', content: '升级后调用成功' } })).isError, true);
  assert.equal(await readFile(path.join(workspace, 'after-upgrade.txt'), 'utf8'), '升级后调用成功');
  const execution = await rpc('tools/call', { name: 'portal_exec', arguments: { command: 'echo portal-upgrade-ok' } });
  assert.notEqual(execution.isError, true); assert(JSON.stringify(execution).includes('portal-upgrade-ok'));
  await pause(6000);
  assert.deepEqual((await clients()).map(p => p.ProcessId), [upgradedPid]);
  await assertSingleClientWindow(upgradedPid);
  assert.equal((await json(path.join(service.root, '.portal-connection-status.json'))).pid, state.pid);
  const requests = (await readFile(requestLog, 'utf8')).trim().split('\n');
  assert.deepEqual(requests, legacy ? ['latest', 'checksums', 'installer'] : ['updates', 'installer']);
  if (legacy) {
    assert.equal(sha(await readFile(baselineExe)), sha(await readFile(installed)));
    await assert.rejects(access(path.join(installation.desktop, 'Being.lnk')), { code: 'ENOENT' });
    // Read the Unicode shell link. WScript loses non-ANSI characters and
    // the shell can expand the runner's short TEMP directory name.
    const target = await powershell(`
      $programs = (New-Object -ComObject Shell.Application).NameSpace(${psQuote(installation.programs)})
      $shortcut = $programs.ParseName('Being.lnk')
      if (!$shortcut -or !$shortcut.IsLink) { throw 'Missing Being start menu shortcut' }
      [Console]::Write($shortcut.GetLink.Path)
    `);
    assert.equal((await realpath(target)).toLowerCase(), (await realpath(installed)).toLowerCase());
  }
  console.log(`PASS: ${previous} → ${pkg.version}, verified Setup download, old Portal stop, actual installer handoff and automatic relaunch; config/credentials/files/tools preserved, running Portal hash matches client bundle, one stable client and engine.`);
  // A user can also open Setup while the client is still running. Exercise
  // NSIS's graceful prepare hook, not just the already-stopped update path.
  const priorClient = upgradedPid, priorPortal = state.pid;
  const priorClientIdentity = await processIdentity(priorClient), priorPortalIdentity = ownedProcesses.get(priorPortal);
  assert(priorClientIdentity && priorPortalIdentity, 'Reinstall must begin with the client and Portal running');
  await runProcess(setup, [], env);
  upgradedPid = await until('manual reinstall starts a new client', async () => (await clients()).find(p => p.ProcessId !== priorClient)?.ProcessId);
  await until('manual reinstall resumes Portal', async () => {
    const current = await json(path.join(service.root, '.portal-connection-status.json')).catch(() => null);
    if (current?.state !== 'connected') return false;
    const identity = await replacementProcess(current.pid, priorPortalIdentity);
    if (!identity) return false;
    ownedProcesses.set(identity.pid, identity);
    return current;
  });
  await until('manual reinstall commits recovery', async () => !(await readdir(profile)).includes('client-install.json'));
  assert.notDeepEqual(await processIdentity(priorClient), priorClientIdentity, 'The original client process is still running after reinstall');
  assert.notDeepEqual(await processIdentity(priorPortal), priorPortalIdentity, 'The original Portal process is still running after reinstall');
  assert.equal(await readFile(configPath, 'utf8'), config);
  assert.equal(await readFile(path.join(profile, 'retained.txt'), 'utf8'), 'Keep user profile');
  await assertSingleClientWindow(upgradedPid);
  console.log('PASS: manually opening NSIS while the client and Portal run gracefully stops both, reinstalls, and automatically restores the same profile and Portal.');
  await runProcess(installed, ['--quit-for-update'], env, 30_000);
  await until('upgraded client closes for final UI validation', async () => (await clients()).length === 0);
  // The old process can exit before the installer's control launch reaches it.
  // A first-instance control request must exit without opening a new client.
  await runProcess(installed, [`--prepare-installer=${pkg.version}`], env, 15_000);
  await runProcess(installed, ['--quit-for-update'], env, 15_000);
  assert.equal((await clients()).length, 0, 'First-instance installer control requests must not launch the client');
  app = await launchDesktop({ executablePath: installed, env });
  const upgradedPage = await app.firstWindow();
  if (legacy) {
    await assert.rejects(access(baselineExe), { code: 'ENOENT' });
    assert.equal((await upgradedPage.evaluate(() => window.beings.clientStartup())).enabled, true);
  }
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), pkg.version);
  const update = await upgradedPage.evaluate(() => window.beings.updateState());
  assert.equal(update.currentVersion, releaseVersion);
  assert.equal(update.channel, channel);
  const notificationSettings = await upgradedPage.evaluate(() => window.beings.notifications());
  assert.equal(notificationSettings.preferences.enabled, false);
  assert.equal(await upgradedPage.evaluate(() => window.beings.appearance()), 'dark');
  await waitForChatReady(upgradedPage);
  await upgradedPage.locator('#options-trigger').click();
  await upgradedPage.locator('#client-settings-button').click();
  await upgradedPage.locator('#settings-tab-general').click();
  const notifications = channel === 'stable' ? '对话完成与任务失败通知' : '桌面通知、私信、围炉与对话提醒';
  await upgradedPage.getByRole('button', { name: '通知设置 ' + notifications, exact: true }).click();
  await upgradedPage.locator('#notification-enabled').check();
  assert.equal(await upgradedPage.locator('#notification-test').count(), 0);
  await assert.rejects(upgradedPage.evaluate(() => window.beings.testNotification()), /No handler registered/);
  const reportDirectory = path.resolve('test-results/windows-installer');
  await mkdir(reportDirectory, { recursive: true });
  await upgradedPage.screenshot({ path: path.join(reportDirectory, 'upgraded-notifications.png') });
  await writeFile(path.join(reportDirectory, 'upgrade-success.json'), JSON.stringify({ from: previous, to: pkg.version,
    historicalBaseline: Boolean(historicalSetup), baselineSha256: sha(await readFile(baselineSetup)), setupSha256: sha(await readFile(setup)),
    settingsPreserved: true, manualReinstallPassed: true, testNotificationHidden: true,

    completedAt: new Date().toISOString() }, null, 2));
  console.log('PASS: installed upgraded client retains appearance, starts notifications disabled, and exposes no development notification button or handler.');
  passed = true;
} catch (error) {
  console.error('Windows upgrade failed. Isolated artifacts:', root);
  const diagnostics = path.resolve('test-results/windows-installer');
  await mkdir(diagnostics, { recursive: true });
  await writeFile(path.join(diagnostics, 'failure.json'), JSON.stringify({
    root, profile, error: { message: error.message, stack: error.stack, code: error.code, signal: error.signal, killed: error.killed },
    clients: await clients().catch(failure => ({ error: String(failure) })),
    installerProcesses: JSON.parse(await powershell(`
      ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -in @('Being.exe', 'portal-desktop.exe') -or $_.Name -like '*Setup*' -or $_.Name -like '*Uninstall*' -or $_.Name -eq 'powershell.exe'
      } | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine,@{Name='WindowTitle';Expression={
        (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).MainWindowTitle
      }}) -Compress
    `)),
    portals: await Promise.all([...ownedProcesses.values()].map(async before => ({ before, after: await processIdentity(before.pid) }))),
    profileCreated: await access(profile).then(() => true, () => false),
  }, null, 2));
  const updates = path.join(profile, 'client-updates');
  for (const attempt of await readdir(updates).catch(() => [])) {
    for (const name of await readdir(path.join(updates, attempt))) {
      if (/\.(log|json)$/.test(name)) await cp(path.join(updates, attempt, name), path.join(diagnostics, `${attempt}-${name}`));
    }
  }
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  const service = await json(path.join(profile, 'portal-service.json')).catch(() => null);
  if (service?.label) await powershell(`$t=Get-ScheduledTask -TaskName ${psQuote(service.label)} -ErrorAction SilentlyContinue; if ($t) { $t | Disable-ScheduledTask | Out-Null; $t | Stop-ScheduledTask; $t | Unregister-ScheduledTask -Confirm:$false }`);
  for (const client of await clients()) await execute('taskkill', ['/PID', String(client.ProcessId), '/T', '/F'], { windowsHide: true }).catch(() => {});
  if (service?.root && service.root.startsWith(profile + path.sep)) {
    const status = await json(path.join(service.root, '.portal-connection-status.json')).catch(() => null);
    if (status?.pid) {
      const identity = await processIdentity(status.pid);
      if (identity?.executable?.toLowerCase().startsWith((profile + path.sep).toLowerCase())) ownedProcesses.set(status.pid, identity);
    }
  }
  for (const [pid, identity] of ownedProcesses) {
    if (isDeepStrictEqual(await processIdentity(pid), identity)) await execute('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
  }
  for (const waiter of pending.values()) clearTimeout(waiter.timer);
  for (const socket of wss.clients) socket.terminate();
  wss.close(); server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve));
  await installation.restore();
  if (passed) {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}
