// Only the loopback Heart and task reports are fixtures. Qt never receives a task or controls input.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopExecutable, waitForChatReady } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

if (process.platform !== 'darwin') throw new Error('Run the packaged beingdive test on macOS.');
const profile = await mkdtemp(path.join(os.tmpdir(), 'town-skydive-'));
const token = (being) => 'skydive-fixture-token-' + being;
let app;
const sends = [];
const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  if (pathname.endsWith('/api/chat/stream')) {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    sends.push({
      method: req.method, pathname, authenticated: searchParams.get('token') === token('maple'),
      body: JSON.parse(body),
    });
    return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(
      'event: content_block_delta\ndata: {"delta":{"text":"收到同步记录"}}\n\nevent: message_stop\ndata: {}\n\n',
    );
  }
  if (pathname.endsWith('/api/stream/active')) return res.writeHead(204).end();
  const result = pathname.endsWith('/api/history')
    ? { messages: [] }
    : { being_name: pathname.split('/')[1], status: 'ok', presets: [], sbs_enabled: false };
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
});

async function until(label, check, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

function waitForExit(pid) {
  return until('beingdive to exit', () => {
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    return false;
  });
}

async function startClient() {
  app = await launchDesktop({
    executablePath: await desktopExecutable(),
    env: { ...process.env, HOME: profile, PORTAL_DESKTOP_USER_DATA: profile, PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1' },
  });
  const page = await app.firstWindow();
  await page.locator('#options-trigger').waitFor();
  // Observe the real child and pipe activity without intercepting stdin or exposing credentials.
  await app.evaluate(({ app }) => {
    if (!app.isPackaged) throw new Error('Expected a packaged client');
    const load = process.getBuiltinModule('node:module').createRequire(process.execPath);
    const devices = load(process.resourcesPath + '/macos-window.node');
    for (const method of ['skydiveDisplay', 'skydiveCapture', 'skydiveKey', 'skydivePointer',
      'skydiveEscape', 'skydivePasteboard', 'skydiveInputMonitoring', 'skydiveCanType']) {
      if (typeof devices[method] !== 'function') throw new Error('Missing native method ' + method);
    }
    if (!devices.skydiveDisplay().every(size => size > 0)) throw new Error('Missing main screen');
    const helper = process.resourcesPath + '/beingdive.app/Contents/MacOS/beingdive';
    globalThis.skydiveRuns = [];
    process.getBuiltinModule('node:diagnostics_channel').subscribe('child_process', ({ process: child }) => {
      child.once('spawn', () => {
        const args = child.spawnargs;
        if (child.spawnfile !== '/bin/sh' || args.length !== 5 || args[1] !== '-c' ||
            args[3] !== helper || args[4] !== '--town-session') return;
        const run = { child, output: '' };
        globalThis.skydiveRuns.push(run);
        child.stdout.on('data', chunk => { run.output += chunk; });
      });
    });
  });
  return page;
}

const skydiveButton = page => page.locator('#chat-frame').getByRole('button', { name: '打开 beingdive', exact: true });
function waitForHelper(index) {
  return until('Qt ready', () => app.evaluate((_electron, index) => {
    const run = globalThis.skydiveRuns[index];
    if (!run?.output.includes('ready\n')) return;
    return { pid: run.child.pid, bytes: run.child.stdin.bytesWritten };
  }, index), 65_000);
}

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await startClient();
  const shell = await app.browserWindow(page);
  const visibility = visible => until(visible ? 'shell restored' : 'shell hidden',
    () => shell.evaluate((win, expected) => win.isVisible() === expected, visible));
  const panel = page.locator('#chat-frame');
  const button = skydiveButton(page);
  const prompt = page.getByRole('dialog', { name: '同步到 Being？', exact: true });
  const preview = prompt.getByRole('region');
  const input = panel.locator('#input');
  async function connect(being, client = page) {
    const { settings, chatScene } = await client.evaluate(config => window.beings.save(config), {
      connectionLink: `http://127.0.0.1:${server.address().port}/${being}/?token=${token(being)}`,
      portalName: 'skydive-test', workspace: profile, backgroundEnabled: false,
      autoStart: false, allowExec: false, kitsEnabled: false,
    });
    assert.equal(settings.being, being);
    await waitForChatReady(client);
    return chatScene.scene_id;
  }
  let launches = 0;
  const { channel } = await page.evaluate(() => window.beings.updateState());
  const heartEnv = channel === 'stable' ? 'cn' : 'pre';
  const theme = { preset: 'light', ink: '#191919', surface: '#FAFAFA', accent: '#656AD9' };
  await page.evaluate(() => window.beings.appearance('light'));
  async function launch(being) {
    const index = launches++;
    await button.click();
    const run = await waitForHelper(index);
    await visibility(false);
    // Qt validates the scope itself. Check the frame length without intercepting the pipe.
    const login = { being, token: token(being), heartEnv, controlScope: '0'.repeat(64), theme };
    assert.equal(run.bytes, Buffer.byteLength(JSON.stringify(login) + '\n'));
    const command = execFileSync('/bin/ps', ['-wwE', '-p', String(run.pid), '-o', 'command='], { encoding: 'utf8' });
    assert.ok(command.includes('/MacOS/beingdive --town-session') && command.includes('HOME='));
    assert.ok(!command.includes('skydive-fixture-token-'), 'Credential in helper arguments or environment');
    return run;
  }
  async function expectCleanExit(pid) {
    await waitForExit(pid);
    await visibility(true);
    const exit = await app.evaluate(() => {
      const { child } = globalThis.skydiveRuns.at(-1);
      return [child.exitCode, child.signalCode];
    });
    assert.deepEqual(exit, [0, null], 'beingdive must exit cleanly with settings open');
  }
  // Feed synthetic stdout lines through the real parser. EOF asks the real Qt app to quit.
  async function report(events, quit = true) {
    const lines = events.map(event => JSON.stringify(event) + '\n');
    const pid = await app.evaluate((_electron, { lines, quit }) => {
      const { child } = globalThis.skydiveRuns.at(-1);
      for (const line of lines) child.stdout.push(Buffer.from(line));
      if (quit) child.stdin.end();
      return child.pid;
    }, { lines, quit });
    if (quit) {
      await expectCleanExit(pid);
    } else {
      // The data observer runs on the same stream as the launcher's readline parser.
      await until('task reports consumed', () => app.evaluate((_electron, records) =>
        globalThis.skydiveRuns.at(-1).output.endsWith(records), lines.join('')));
      await noPrompt();
      assert.equal(await shell.evaluate(win => win.isVisible()), false);
      assert.ok(await app.evaluate((_electron, { pid, launches }) => {
        const { child } = globalThis.skydiveRuns[launches - 1];
        return child.pid === pid && child.exitCode === null && child.signalCode === null && child.stdin.writable;
      }, { pid, launches }), 'The same Qt session must stay open between tasks');
    }
  }
  async function noPrompt() {
    assert.equal(await page.evaluate(() => window.beings.confirmationPending()), null);
    assert.equal(await prompt.count(), 0);
    assert.equal(sends.length, 0);
  }
  async function review(...batches) {
    await launch('maple');
    for (const events of batches) await report(events, false);
    await report([]);
    await prompt.waitFor();
    assert.equal(await prompt.count(), 1);
    assert.equal(await prompt.locator('h2').textContent(), '同步到 Being？');
    const summary = await preview.textContent();
    assert.equal(await preview.locator('li').count(), batches.flat().filter(event => event.type === 'task').length);
    assert.equal(sends.length, 0);
    assert.ok(summary.startsWith('beingdive 任务摘要，仅供记录，请勿重复执行。'));
    assert.match(summary, /整理报表/);
    assert.doesNotMatch(summary, /禁止同步的|旧 Being 任务/);
    return summary;
  }

  await connect('willow');
  // A previously enabled profile prompts no one. The only device call at startup
  // is a passive preflight, regardless of the host's current system grants.
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  const scope = createHash('sha256').update(JSON.stringify([
    userData, null, 'http://127.0.0.1:' + server.address().port + '/willow',
  ])).digest('hex');
  const controls = path.join(profile, 'Library/Preferences/being-skydive');
  await mkdir(controls, { recursive: true });
  await writeFile(path.join(controls, 'control-' + scope + '.enabled'), '');
  const draft = '保留这条草稿';
  await input.fill(draft);
  const first = await launch('willow');
  assert.ok(await app.evaluate(() => {
    const pipe = globalThis.skydiveRuns[0].child.stdio[3];
    return pipe.bytesRead > 0 && pipe.bytesWritten > 0;
  }), 'The packaged helper checked access through Being before reporting ready');
  await app.evaluate(({ app }) => app.emit('activate'));
  await visibility(true);
  await button.click();
  await until('focus on existing Qt process', () => app.evaluate((_electron, first) => {
    const [{ child }] = globalThis.skydiveRuns;
    return globalThis.skydiveRuns.length === 1 && child.pid === first.pid &&
      child.stdin.bytesWritten === first.bytes + 'focus\n'.length;
  }, first));
  await visibility(false);
  const changes = [{ preset: 'dark', ink: '#E8E8E8', surface: '#1C1C1C', accent: '#8C8FE2' }, theme];
  let expectedBytes = first.bytes + 'focus\n'.length;
  for (const palette of changes) {
    await page.evaluate(mode => window.beings.appearance(mode), palette.preset);
    expectedBytes += Buffer.byteLength(JSON.stringify({ theme: palette }) + '\n');
    await until('theme sent to the same Qt process', () => app.evaluate((_electron, expected) => {
      const [{ child }] = globalThis.skydiveRuns;
      return child.exitCode === null && child.stdin.bytesWritten === expected;
    }, expectedBytes));
  }
  assert.equal(await input.innerText(), draft);
  await report([{ type: 'task', goal: '旧 Being 任务' }], false);
  await connect('maple');
  await waitForExit(first.pid);
  await visibility(true);
  await noPrompt();

  await input.fill(draft);
  await launch('maple');
  await report([]);
  await noPrompt();

  // Desktop shutdown can close the device channel before stdin reaches EOF.
  const disconnected = await launch('maple');
  await app.evaluate(() => { globalThis.skydiveRuns.at(-1).child.stdio[3].destroy(); });
  await expectCleanExit(disconnected.pid);
  await noPrompt();

  const task = { type: 'task', goal: '整理报表', steps: ['禁止同步的步骤'] };
  const done = { type: 'done', result: '已生成月报', screenshot: '禁止同步的截图' };
  const extra = Array.from({ length: 14 }, (_, i) => [
    { type: 'task', goal: `核对第 ${i + 2} 份季度报表 ${'QuarterlyExpenseReconciliation'.repeat(4)}` },
    { type: 'done', result: '已核对本期支出与上期预算的差额。All amounts match the approved report. '.repeat(3) },
  ]);
  await review([task, done, ...extra.flat()]);
  const { before, after, ...layout } = await preview.evaluate(region => {
    const dialog = region.closest('dialog');
    const frame = dialog.getBoundingClientRect(), box = region.getBoundingClientRect();
    const items = [...region.querySelectorAll('li')];
    const controls = [...dialog.querySelectorAll('h2, footer button')];
    const positions = () => controls.map(node => node.getBoundingClientRect().toJSON());
    const before = positions();
    const first = items[0].getBoundingClientRect();
    const atStart = region.scrollTop === 0 && first.top >= box.top && first.bottom <= box.bottom;
    region.scrollTo({ top: region.scrollHeight, behavior: 'instant' });
    return {
      before, after: positions(),
      margins: frame.top > 0 && frame.bottom < innerHeight && frame.left >= 0 && frame.right <= innerWidth,
      fits: [dialog, region, ...items].every(node => node.scrollWidth <= node.clientWidth + 1),
      atStart,
      atEnd: /auto|scroll/.test(getComputedStyle(region).overflowY) && region.scrollTop > 0 &&
        items.at(-1).getBoundingClientRect().bottom <= box.bottom + 1,
      fixed: dialog.scrollHeight <= dialog.clientHeight + 1,
      visible: controls.length === 3 && controls.every(node => {
        const r = node.getBoundingClientRect();
        return r.top >= frame.top && r.bottom <= frame.bottom &&
          node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
    };
  });
  assert.deepEqual(after, before, 'The title and both buttons stay fixed while the preview scrolls');
  assert.deepEqual(layout, { margins: true, fits: true, atStart: true, atEnd: true, fixed: true, visible: true });
  const previous = await page.evaluate(() => window.beings.confirmationPending());
  await connect('willow');
  await prompt.waitFor({ state: 'hidden' });
  await page.evaluate(id => window.beings.answerConfirmation(id, {
    response: 1, checkboxChecked: false,
  }), previous.id);
  await noPrompt();
  const scene = await connect('maple');
  await input.fill(draft);

  assert.match(await review([task]), /未确认完成/);
  await prompt.getByRole('button', { name: '不同步', exact: true }).click();
  await prompt.waitFor({ state: 'hidden' });
  await noPrompt();
  assert.equal(await input.innerText(), draft);

  const approved = await review(
    [task, done],
    [{ type: 'task', goal: '核对明细' }, { type: 'done', result: '金额一致' }],
  );
  assert.ok(await preview.evaluate(node => node.scrollHeight <= node.clientHeight + 1),
    'A short task list fits without scrolling');
  assert.deepEqual(approved.split('\n\n').slice(1), [
    '任务 · 整理报表\n结果 · 已生成月报',
    '任务 · 核对明细\n结果 · 金额一致',
  ]);
  assert.doesNotMatch(approved, /未确认完成/);
  await prompt.getByRole('button', { name: '同步到 Being', exact: true }).click();
  await panel.getByText('收到同步记录', { exact: true }).first().waitFor();
  await prompt.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.beings.confirmationPending()), null);
  assert.equal(sends.length, 1);
  const [{ method, pathname, authenticated, body }] = sends;
  assert.equal(method, 'POST');
  assert.equal(pathname, '/maple/api/chat/stream');
  assert.ok(authenticated);
  assert.equal(body.scene_id, scene);
  assert.equal(body.message, approved);
  assert.doesNotMatch(JSON.stringify(body), /禁止同步的|旧 Being 任务|保留这条草稿|skydive-fixture-token-|controlScope/);
  assert.equal(await input.innerText(), draft);

  const final = await launch('maple');
  const shutdown = path.join(profile, 'skydive-shutdown.json');
  await app.evaluate(({ app }, file) => {
    const { child } = globalThis.skydiveRuns.at(-1);
    const status = {};
    app.once('before-quit', () => {
      status.desktopClosed = child.stdio[3].destroyed;
      status.inputEnded = child.stdin.writableEnded;
    });
    app.once('will-quit', () => {
      status.exited = child.exitCode !== null || child.signalCode !== null;
      process.getBuiltinModule('node:fs').writeFileSync(file, JSON.stringify(status));
    });
  }, shutdown);
  await app.close();
  app = undefined;
  assert.deepEqual(JSON.parse(await readFile(shutdown, 'utf8')), { desktopClosed: true, inputEnded: true, exited: true });
  await waitForExit(final.pid);

  // A frozen helper cannot respond to EOF or SIGTERM. Kill only this fixture's Electron process.
  const restarted = await startClient();
  await connect('maple', restarted);
  await skydiveButton(restarted).click();
  const { pid } = await waitForHelper(0);
  const owner = app.process();
  const ids = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'ppid=,pgid='], { encoding: 'utf8' });
  assert.deepEqual(ids.trim().split(/\s+/).map(Number), [owner.pid, pid]);
  process.kill(pid, 'SIGSTOP');
  let stopped = true;
  try {
    await until('beingdive to stop', () =>
      execFileSync('/bin/ps', ['-p', String(pid), '-o', 'state='], { encoding: 'utf8' }).trim().startsWith('T'));
    const exited = once(owner, 'exit');
    assert.ok(owner.kill('SIGKILL'));
    const [, signal] = await exited;
    app = undefined;
    assert.equal(signal, 'SIGKILL');
    await waitForExit(pid);
    stopped = false;
    await waitForExit(-pid);
  } finally {
    if (stopped) {
      try { process.kill(pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
  assert.equal(sends.length, 1);
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  // Portal can write its final connection status while the crashed client's profile is being removed.
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
console.log('PASS: packaged beingdive, shell visibility, Being isolation, one confirmed summary and cleanup on quit and crash.');
