// Run with the Windows Rust build environment and an interactive desktop.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { build } from 'esbuild';
import { launchDesktop } from './support/electron-lifecycle.mjs';

if (process.platform !== 'win32') process.exit(0);
const artifact = execFileSync('cargo', ['test', '--locked', '-p', 'heart-portal', '--no-run', '--message-format=json'],
  { cwd: 'heart-portal', encoding: 'utf8' }).trim().split('\n').map(line => JSON.parse(line))
  .find(item => item.target?.name === 'heart-portal' && item.profile?.test && item.executable);
assert.ok(artifact, 'Expected a compiled heart-portal test worker');
const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-electron-handoff-'));
const entry = path.join(directory, 'main.cjs');
let client;
try {
  execFileSync(path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    ['/nologo', '/target:winexe', '/out:portal-handoff-target.exe', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
      path.resolve('heart-portal/portal/tests/fixtures/WindowHandoff.cs')], { cwd: directory });
  await build({ stdin: { resolveDir: process.cwd(), contents: `
    import { app, BrowserWindow } from 'electron';
    import { spawn } from 'node:child_process';
    import { existsSync, writeFileSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    import { installWindowHandoff } from './desktop/main/app/window-handoff';
    app.setAppPath(${JSON.stringify(process.cwd())});
    app.setPath('userData', ${JSON.stringify(path.join(directory, 'profile'))});
    const cwd = ${JSON.stringify(directory)};
    app.whenReady().then(async () => {
      const chat = new BrowserWindow({ backgroundColor: '#111177' });
      let worker, asks = 0;
      installWindowHandoff(chat, () => { asks++; return worker?.pid; });
      await chat.loadURL('data:text/html,<title>Portal handoff</title>');
      globalThis.testHandoff = async () => {
        const hwnd = chat.getNativeWindowHandle().readBigUInt64LE();
        const target = spawn(${JSON.stringify(path.join(directory, 'portal-handoff-target.exe'))},
          ['target', 'unique', String(hwnd), 'give-chat-focus'], { cwd });
        try {
          const deadline = Date.now() + 10000;
          while (!existsSync(cwd + '/ready-unique') || !chat.isFocused()) {
            if (Date.now() >= deadline) throw Error('Cannot establish foreground chat');
            await delay(25);
          }
          worker = spawn(${JSON.stringify(artifact.executable)},
            ['--exact', 'tools::window_input::tests::job_handoff', '--ignored', '--nocapture'],
            { cwd, windowsHide: true, timeout: 15000, env: { ...process.env, PORTAL_TEST_HANDOFF_CASE: 'unique', HEART_PORTAL_DESKTOP_PID: String(process.pid) } });
          writeFileSync(cwd + '/managed-unique', '');
          let errors = '';
          worker.stderr.on('data', chunk => { errors += chunk; });
          const status = await new Promise((resolve, reject) => { worker.on('error', reject); worker.on('exit', resolve); });
          if (status !== 0) throw Error('Rust screenshot worker failed: ' + errors);
          return { asks, focused: chat.isFocused() };
        } finally { target.kill(); }
      };
    });
  ` }, platform: 'node', format: 'cjs', bundle: true, external: ['electron'], outfile: entry });
  client = await launchDesktop({ executablePath: electron, args: [entry],
    env: { ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(directory, 'profile') } });
  await client.firstWindow();
  const result = await client.evaluate(async () => {
    const deadline = Date.now() + 5000;
    while (!globalThis.testHandoff) {
      if (Date.now() >= deadline) throw Error('Electron handoff fixture failed to initialize');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return globalThis.testHandoff();
  });
  assert.deepEqual(result, { asks: 1, focused: true });
  console.log('PASS foreground Electron main window granted only the initial Rust screenshot handoff');
} finally {
  await client?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
