// 真 Electron 窗口上核对选目录 sheet：别的 app 在最前时 onscreen=true，超时后这个标题的窗口没了。
//
// 用法（HOME 必须是临时目录）：
//   HOME=$(mktemp -d) node scripts/ux13-chooser-window.mjs
import { execFileSync, spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const realHome = os.userInfo().homedir;
if (os.homedir() === realHome) {
  console.error('HOME 指着真实的家目录。这个脚本只在临时 HOME 下跑：HOME=$(mktemp -d) node scripts/ux13-chooser-window.mjs');
  process.exit(2);
}

const root = process.cwd();
const electron = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const winlist = '/tmp/winlist';
execFileSync(process.execPath, [path.join(root, 'scripts/build-mac-panel.mjs')], { stdio: 'inherit' });
execFileSync('swiftc', ['-O', '/Users/d5/workspace/task-v1/winlist.swift', '-o', winlist], { stdio: 'inherit' });
const bundle = path.join(os.tmpdir(), 'ux13-chooser.cjs');
execFileSync(path.join(root, 'node_modules/esbuild/bin/esbuild'), [
  path.join(root, 'desktop/main/app/project-chooser.ts'),
  '--bundle', '--platform=node', '--format=cjs', `--outfile=${bundle}`, '--external:electron'], { stdio: 'inherit' });

const runner = path.join(os.tmpdir(), 'ux13-chooser-run.cjs');
await writeFile(runner, `
const { app, BrowserWindow, dialog } = require('electron');
const { execFileSync, spawnSync } = require('child_process');
const { createProjectChooser } = require(${JSON.stringify(bundle)});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const winlist = tag => {
  const out = execFileSync(${JSON.stringify(winlist)}, { encoding: 'utf8' });
  console.log('WINLIST ' + tag);
  console.log(out.trimEnd());
  return out;
};
const titled = out => out.split('\\n').filter(line => /560x160|880x448/.test(line));
app.whenReady().then(async () => {
  const logs = [];
  const main = new BrowserWindow({ width: 1280, height: 830, show: true, title: 'Portal Desktop', x: 80, y: 40 });
  await sleep(400);
  spawnSync('open', ['-a', 'TextEdit']);
  await sleep(700);
  winlist('before');
  const chooser = createProjectChooser({
    BrowserWindow,
    showOpenDialog: (parent, options) => dialog.showOpenDialog(parent, options),
    owner: () => main,
    log: detail => { logs.push(detail); console.log('LOG', detail); },
    activate: () => app.focus({ steal: true }),
  });
  const pending = chooser.chooseProject();
  pending.then(value => console.log('CHOICE', JSON.stringify(value)), error => console.log('CHOICE-ERR', error));
  await sleep(900);
  spawnSync('open', ['-a', 'TextEdit']);
  await sleep(400);
  const open = winlist('open');
  const openSheet = titled(open).some(line => /880x448/.test(line) && /onscreen=true/.test(line));
  const texteditFront = /^FRONT: TextEdit/m.test(open);
  chooser.cancelProjectChoice();
  await sleep(1500);
  const after = winlist('after-timeout');
  const left = titled(after);
  const closed = logs.map(line => JSON.parse(line));
  const timeoutLogged = closed.some(row => row.event === 'closed' && row.result === 'timeout');
  console.log('SUMMARY', JSON.stringify({ openSheet, texteditFront, left: left.length, timeoutLogged, logs }));
  app.exit(openSheet && texteditFront && left.length === 0 && timeoutLogged ? 0 : 1);
}).catch(error => { console.error(error); app.exit(1); });
setTimeout(() => { console.error('WATCHDOG'); app.exit(2); }, 20000);
`);

const child = spawn(electron, [runner], { cwd: root, env: process.env, stdio: 'inherit' });
const code = await new Promise(resolve => child.once('exit', resolve));
process.exit(code ?? 1);
