import { spawn } from 'node:child_process';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireComputerPortal } from './portal-computer-fixture.mjs';

const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (process.platform !== 'darwin' || !await access(chromePath).then(() => true, () => false)) {
  console.log('SKIPPED: The isolated browser smoke requires macOS and an installed Google Chrome.');
  process.exit(0);
}
await requireComputerPortal();
const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-computer-browser-'));
let chrome;
let electron;
try {
  const page = path.join(directory, 'fixture.html');
  await writeFile(page, `<!doctype html><meta charset="utf-8">
    <title>Loading isolated fixture</title>
    <script>
      const fixtureTitle = 'Portal Computer local browser fixture';
      addEventListener('load', () => {
        document.title = fixtureTitle;
        addEventListener('blur', () => {
          addEventListener('focus', () => { document.title = fixtureTitle + ' (refocused)'; }, { once: true });
        }, { once: true });
      });
    </script>
    <style>[contenteditable] p:empty::before { content: "发送给 测试用户"; color: gray; }</style>
    <main><h1>Isolated local page</h1>
    <button onclick="document.querySelector('section').hidden=false">Change fixture text</button>
    <section hidden>
      <p>Browser click verified</p>
      <a href="https://fixture.invalid/guide/verify?secret=fixture-query#fixture-fragment">Fixture guide</a>
      <div role="textbox" contenteditable="true" aria-label="Fixture draft"
        style="min-height:40px;border:1px solid" oninput="document.querySelector('output').textContent='Draft: '+this.textContent"><p></p></div>
      <output></output>
      <div role="textbox" contenteditable="true" aria-label="Existing draft"
        style="min-height:40px;border:1px solid" oninput="this.textContent=event.data"><p>发送给 测试用户</p></div>
      <div role="textbox" contenteditable="true" aria-label="Block editor" class="editor-kit-container"
        style="white-space:pre-wrap;border:1px solid"></div>
      <input aria-label="Keyboard fixture" id="keyboard">
      <input aria-label="Moving focus" oninput="document.getElementById('keyboard').focus()">
      <output id="returns"></output>
      <script>
        let returns = 0;
        document.addEventListener('keydown', event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          document.getElementById('returns').textContent = 'Return ' + ++returns + ' in ' + event.target.id + ' ' + event.target.value;
        });
        const editor = document.querySelector('.editor-kit-container');
        const promptLine = '发送给 测试用户\\n';
        const emptyBlock = '\\u200b';
        editor.textContent = promptLine + emptyBlock + '\\n' + emptyBlock + '\\n' + emptyBlock;
        editor.onclick = () => getSelection().collapse(editor.firstChild, promptLine.length);
        editor.oninput = () => {
          if (!editor.textContent.startsWith(promptLine)) return;
          const offset = getSelection().focusOffset - promptLine.length;
          editor.textContent = editor.textContent.slice(promptLine.length);
          getSelection().collapse(editor.firstChild, offset);
        };
      </script>
    </section></main>`);
  chrome = spawn(chromePath, [`--user-data-dir=${path.join(directory, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps', `--app=${pathToFileURL(page).href}`], { stdio: 'ignore' });
  const env = { ...process.env, PORTAL_COMPUTER_BROWSER_PID: String(chrome.pid) };
  delete env.ELECTRON_RUN_AS_NODE;
  electron = spawn(path.resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), ['tests/packaging/portal-computer-browser-electron.cjs'], { env, stdio: 'inherit' });
  const deadline = setTimeout(() => electron.kill('SIGKILL'), 45_000);
  const [code] = await once(electron, 'exit');
  clearTimeout(deadline);
  if (code !== 0) throw new Error(`Portal Computer browser smoke failed (${code}).`);
} finally {
  if (electron && electron.exitCode === null) electron.kill('SIGTERM');
  if (chrome && chrome.exitCode === null) { chrome.kill('SIGTERM'); await once(chrome, 'exit'); }
  await rm(directory, { recursive: true, force: true });
}
