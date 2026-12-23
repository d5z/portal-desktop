const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');

app.whenReady().then(async () => {
  const pid = Number(process.env.PORTAL_COMPUTER_BROWSER_PID);
  const helper = spawn(path.resolve('resources/heart-portal'), ['--desktop-computer']);
  helper.stderr.pipe(process.stderr);
  let sequence = 0;
  const pending = new Map();
  createInterface({ input: helper.stdout }).on('line', line => {
    const response = JSON.parse(line);
    const call = pending.get(response.id);
    if (!call) return;
    pending.delete(response.id);
    if (response.error) call.reject(new Error(response.error.code + ': ' + response.error.message));
    else call.resolve(response.result);
  });
  const send = (operation, input = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    helper.stdin.write(JSON.stringify({ id, operation, input }) + '\n');
  });
  const finish = (code, result) => {
    if (result) console.log('PORTAL_COMPUTER_BROWSER=' + JSON.stringify(result));
    helper.stdin.end();
    helper.once('exit', () => app.exit(code));
  };
  try {
    const status = await send('computer.status');
    assert.equal(status.authorizedHost, true);
    if (!status.accessibility) return finish(0, { skipped: 'Accessibility is not granted; no permission request was made.' });
    let window;
    for (let attempt = 0; attempt < 30; attempt++) {
      const listed = await send('computer.windows', { app: 'pid:' + pid });
      window = listed.windows.find(item => item.title.includes('Portal Computer local browser fixture'));
      if (window) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(window, 'The isolated Chrome window must open');
    // Keep the ordinary host window inside Chrome's bounds so raising Chrome
    // without activating it would also occlude the host on macOS.
    const host = new BrowserWindow({
      show: false, frame: false, x: window.x + 8, y: window.y + 40,
      width: window.width - 16, height: window.height - 48,
    });
    await host.loadURL('data:text/html,<title>Portal foreground fixture</title><input value="Host draft" autofocus>');
    host.show();
    app.focus({ steal: true });
    for (let attempt = 0; !host.isFocused() && attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(host.isFocused(), 'The Electron host must own the keyboard before the test');
    assert.equal(host.isAlwaysOnTop(), false);
    await host.webContents.executeJavaScript(`
      document.querySelector('input').focus();
      document.addEventListener('visibilitychange', () => { if (document.hidden) window.covered = true; });
    `);
    let blurred = false;
    host.on('blur', () => { blurred = true; });
    const checkHost = async operation => {
      if (blurred || !host.isFocused()) {
        const listed = await send('computer.windows', { app: 'pid:' + pid });
        const current = listed.windows.find(item => item.id === window.id);
        const refocused = current?.title.endsWith('(refocused)') ?? false;
        assert.fail('Host lost focus during ' + operation + '. Chrome page reported refocus: ' + refocused);
      }
      assert.ok(await host.webContents.executeJavaScript(`
        document.hasFocus() && !document.hidden && !window.covered && document.activeElement.value === 'Host draft'
      `), operation + ' covered the host or disturbed its focused editor');
    };
    await checkHost('Setup');
    const request = async (operation, input) => {
      const response = await send(operation, input);
      await checkHost(operation);
      assert.equal(response.snapshot.app.pid, pid);
      assert.equal(response.snapshot.window.id, window.id);
      if (response.action) assert.equal(response.action.delivery, 'background', operation);
      return response;
    };
    const observe = () => request('computer.observe', { app: 'pid:' + pid, window_id: window.id });
    let result;
    let button;
    for (let attempt = 0; attempt < 30; attempt++) {
      result = await observe();
      button = result.snapshot.elements.find(element => element.name === 'Change fixture text');
      if (button) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(button, 'The local page button must appear in the AX tree: ' + JSON.stringify({ window, snapshot: result?.snapshot }));
    const assertCovered = ({ frame, name }) => {
      const hostBounds = host.getBounds();
      const x = result.snapshot.window.x + frame.x + frame.width / 2;
      const y = result.snapshot.window.y + frame.y + frame.height / 2;
      assert.ok(x >= hostBounds.x && x < hostBounds.x + hostBounds.width &&
        y >= hostBounds.y && y < hostBounds.y + hostBounds.height, 'Host must overlap ' + name);
    };
    assertCovered(button);
    result = await request('computer.click', { snapshot_id: result.snapshot.id, element: button.index });
    let changed = result.snapshot.elements.some(element => element.name === 'Browser click verified' || element.value === 'Browser click verified');
    for (let attempt = 0; !changed && attempt < 10; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      result = await observe();
      changed = result.snapshot.elements.some(element => element.name === 'Browser click verified' || element.value === 'Browser click verified');
    }
    assert.ok(changed, 'The local page must show the button result');
    const linkPage = await request('computer.observe', {
      app: 'pid:' + pid, window_id: window.id, query: 'fixture.invalid/guide',
    });
    const link = linkPage.snapshot.elements.find(element => element.role === 'AXLink');
    assert.equal(link?.url, 'https://fixture.invalid/guide/verify');
    assert.doesNotMatch(JSON.stringify(linkPage), /fixture-query|fixture-fragment/);
    result = await observe();
    const field = result.snapshot.elements.find(element => element.name === 'Fixture draft');
    assert.ok(field, 'The draft field must appear after opening the conversation: ' + JSON.stringify(result.snapshot.elements));
    assertCovered(field);
    result = await request('computer.click', {snapshot_id:result.snapshot.id, element:field.index});
    assert.equal(field.value, '发送给 测试用户', 'Chromium must expose the CSS prompt as AXValue');
    result = await request('computer.type',{snapshot_id:result.snapshot.id, text:'你好', if_empty:true});
    const action = result.action;
    let verified = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      result = await observe();
      verified = result.snapshot.elements.some(element => [element.name,element.value].includes('Draft: 你好'));
      if (verified) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(verified, 'Expected one DOM input in the isolated editor: '+JSON.stringify(result.snapshot.elements));
    assert.equal(action.verified, true, JSON.stringify(action.verification));
    assert.equal(action.draftStatus, 'verified');
    assert.equal(action.verification.property, 'focusedText');
    // Identical visible text backed by a real DOM node is a draft. Simulate an editor
    // that mistakenly discards that draft and retains only the newly inserted text.
    const existing = result.snapshot.elements.find(element => element.name === 'Existing draft');
    assert.equal(existing.value, field.value);
    result = await request('computer.click', { snapshot_id: result.snapshot.id, element: existing.index });
    result = await request('computer.type', { snapshot_id: result.snapshot.id, text: 'never replace', if_empty: true });
    assert.equal(result.action.skipped, 'not_empty');
    assert.equal(result.action.draftStatus, 'preserved');
    assert.equal(result.snapshot.elements.find(element => element.name === 'Existing draft')?.value, existing.value);
    result = await request('computer.type', { snapshot_id: result.snapshot.id, text: 'Z' });
    assert.equal(result.action.verification.reason, 'text_mismatch');
    assert.equal(result.action.draftStatus, undefined, 'Ordinary typing is not a guarded draft');
    assert.equal(result.snapshot.elements.find(element => element.name === 'Existing draft')?.value, 'Z');
    const block = result.snapshot.elements.find(element => element.name === 'Block editor');
    result = await request('computer.click', { snapshot_id: result.snapshot.id, element: block.index });
    result = await observe();
    assert.ok(result.snapshot.elements.some(element => element.name === 'Block editor' && element.focused));
    // The text-only fixture imitates a prompt, but has no independent marker nodes.
    result = await request('computer.type', { snapshot_id: result.snapshot.id, text: 'never append', if_empty: true });
    assert.equal(result.action.skipped, 'not_empty');
    const insert = { snapshot_id: result.snapshot.id, text: '你好' };
    result = await request('computer.type', insert);
    assert.equal(result.action.verified, true, JSON.stringify(result.action.verification));
    assert.equal(result.action.verification.property, 'focusedText');
    await assert.rejects(request('computer.type', insert), /snapshot_stale/);
    result = await observe();
    assert.equal(result.snapshot.elements.find(element => element.name === 'Block editor')?.value, '你好');
    const typeIn = async (name, text) => {
      const input = result.snapshot.elements.find(element => element.name === name);
      assert.ok(input, name);
      const focused = await request('computer.focus', { snapshot_id: result.snapshot.id, element: input.index });
      assert.equal(focused.action.verified, true);
      result = await request('computer.type', { snapshot_id: focused.snapshot.id, text });
      assert.equal(result.action.verified, true, JSON.stringify(result.action.verification));
    };
    const oneReturn = () => assert.ok(result.snapshot.elements.some(item =>
      [item.name, item.value].includes('Return 1 in keyboard once')));
    await typeIn('Keyboard fixture', 'once');
    const enter = { snapshot_id: result.snapshot.id, key: 'RETURN' };
    result = await request('computer.key', enter);
    await assert.rejects(request('computer.key', enter), /snapshot_stale/);
    result = await observe();
    oneReturn();
    // The input handler moves focus to a different real field after one character.
    await typeIn('Moving focus', 'X');
    await assert.rejects(request('computer.key', { snapshot_id: result.snapshot.id, key: 'RETURN' }), /focus_changed/);
    result = await observe();
    oneReturn();
    await new Promise(resolve => setTimeout(resolve, 150));
    await checkHost('After background actions');
    finish(0, { isolatedChrome: true, hostKeptFocus: true, accessibilityTree: true, buttonClick: true, draftVerified: verified,
      editorKitVerified: true, staleReplayRejected: true, lostDraftDetected: true, elements: result.snapshot.elements.length });
  } catch (error) { console.error(error.stack); finish(1); }
});
