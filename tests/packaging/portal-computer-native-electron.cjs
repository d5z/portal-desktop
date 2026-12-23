const { app, BrowserWindow, nativeImage, screen } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');

const executable = path.resolve('resources/heart-portal');

async function testAutomaticFocus(request, input, bounds) {
  const fixture = createInterface({ input: process.stdin });
  const replies = fixture[Symbol.asyncIterator]();
  const control = async command => {
    console.log('fixture:' + command);
    return JSON.parse((await replies.next()).value);
  };
  const host = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    title: 'Portal foreground fixture',
  });
  const focusHost = async () => {
    app.focus({ steal: true });
    host.focus();
    for (let i = 0; !host.isFocused() && i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(host.isFocused(), true);
  };
  try {
    await focusHost();
    const { snapshot } = await request('computer.observe', input);
    assert.equal(host.isFocused(), true, 'Host must stay in front through the initial observation');
    assert.deepEqual(await control('pointerState'), { focused: false, rightClicks: 0 });
    const y = bounds.height - (screen.getCursorScreenPoint().y < bounds.y + bounds.height - 40 ? 28 : 50);
    const { action } = await request('computer.click', {
      snapshot_id: snapshot.id, x: 255, y, mouse_button: 'right',
    });
    assert.equal(action.foregroundReason, 'menu');
    assert.equal(action.delivery, 'foreground');
    const verified = await request('computer.observe', input);
    assert.equal(verified.snapshot.window.id, input.window_id);
    assert.equal(verified.snapshot.window.title, 'Fixture right clicked');
    assert.deepEqual(await control('pointerState'), { focused: true, rightClicks: 1 });
    assert.equal(host.isFocused(), false);

    const hideFixture = async () => {
      await focusHost();
      let state = await control('hide');
      for (let attempt = 0; !state.hidden && attempt < 40; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 50));
        state = await control('state');
      }
      assert.equal(state.hidden, true);
    };
    await hideFixture();
    await request('computer.observe', { app: input.app, foreground: true });
    assert.equal((await control('state')).hidden, true, 'A readable app must stay hidden during an app-level read');
    const hidden = await request('computer.observe', input);
    const restored = await request('computer.click', { snapshot_id: hidden.snapshot.id, x: 255, y });
    assert.equal(restored.action.foregroundReason, 'windowVisibility');
    assert.equal(restored.action.delivery, 'foreground');
    assert.equal(restored.snapshot.window.id, input.window_id);
    const afterRestore = await request('computer.observe', input);
    assert.equal(afterRestore.snapshot.window.title, 'Fixture clicked');
    assert.deepEqual(await control('pointerState'), { focused: true, rightClicks: 1 });

    await hideFixture();
    const background = await request('computer.observe', input);
    const field = background.snapshot.elements.find(row => row.name === 'Fixture input');
    const focused = await request('computer.focus', { snapshot_id: background.snapshot.id, element: field.index });
    assert.equal(focused.action.foregroundReason, 'windowVisibility');
    assert.equal(focused.action.verified, true);
    assert.equal(focused.snapshot.window.id, input.window_id);
    assert.equal(focused.snapshot.window.isOffscreen, false);
    assert.equal(focused.snapshot.focusedElementId, field.index);
    await control('focusSecond');
    assert.equal((await control('pointerState')).focused, false);
    const key = await request('computer.key', { snapshot_id: focused.snapshot.id, key: 'Left' });
    assert.equal(key.action.foregroundReason, 'keyWindow');
    assert.equal(key.action.delivery, 'foreground');
    assert.equal(key.snapshot.window.id, input.window_id);
    assert.equal(key.snapshot.focusedElementId, field.index);
    assert.equal((await control('pointerState')).focused, true);
  } finally {
    fixture.close();
    app.once('window-all-closed', () => {});
    host.destroy();
  }
}

async function testWindowRecovery(request, target, screenRecording) {
  const app = 'town.beings.portal-computer-fixture';
  const lines = createInterface({ input: process.stdin });
  const replies = lines[Symbol.asyncIterator]();
  const control = async command => {
    console.log('fixture:' + command);
    const reply = await replies.next();
    assert.ok(!reply.done, 'Fixture closed while handling ' + command);
    return JSON.parse(reply.value);
  };
  try {
    let state = await control('hide');
    for (let attempt = 0; attempt < 40 && !state.hidden; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      state = await control('state');
    }
    assert.equal(state.hidden, true, 'AppKit must finish hiding the test window before the background launch');
    const background = await request('computer.launch', { app });
    assert.equal(background.app.pid, target.pid);
    assert.equal(background.launched, false);
    assert.equal((await control('state')).hidden, true, 'Default launch must leave a hidden app hidden');
    const activated = await request('computer.launch', { app, activate: true });
    assert.equal(activated.app.pid, target.pid);
    assert.equal(activated.launched, false);
    state = await control('state');
    for (let attempt = 0; attempt < 40 && (state.hidden || !state.visible); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      state = await control('state');
    }
    assert.equal(state.hidden, false, 'Explicit activation must unhide the existing app');
    assert.equal(state.visible, true, 'An existing window must be visible after activation');
    assert.equal(state.reopenCount, 0, 'Unhiding a readable window must not send a reopen');

    async function dismissToTray() {
      assert.equal((await control('dismissToTray')).visible, false);
      let listed;
      for (let attempt = 0; attempt < 40; attempt++) {
        listed = await request('computer.windows', { app });
        if (!listed.windows.length && listed.unreadableOffscreenCount > 0) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal(listed.windows.length, 0, 'Tray surfaces are not readable windows');
      assert.ok(listed.unreadableOffscreenCount > 0, 'WindowServer must still retain an offscreen surface');
    }
    await dismissToTray();
    const inactive = await request('computer.launch', { app });
    assert.equal(inactive.reopenRequested, false);
    await assert.rejects(request('computer.observe', { app, screenshot: false }), /window_not_found: Offscreen/);
    await assert.rejects(request('computer.observe', { app, window_id: target.window_id, foreground: true }), /window_not_found/);
    assert.equal((await control('state')).reopenCount, 0, 'Background and pinned reads must never reopen windows');
    const reopened = await request('computer.launch', { app, activate: true });
    assert.equal(reopened.app.pid, target.pid);
    assert.equal(reopened.launched, false);
    assert.equal(reopened.reopenRequested, true);
    const read = { app, query: 'Fixture input', screenshot: screenRecording };
    const back = await request('computer.observe', read);
    assert.ok(back.snapshot.elements.some(element => element.name === 'Fixture input'));
    if (screenRecording) assert.ok(back.screenshot?.data);
    assert.equal((await control('state')).reopenCount, 1, 'Exactly one reopen should reach the running app');

    await dismissToTray();
    const direct = await request('computer.observe', { ...read, foreground: true, screenshot: false });
    assert.equal(direct.snapshot.app.pid, target.pid);
    assert.equal(direct.screenshot, undefined);
    assert.ok(direct.snapshot.elements.some(element => element.name === 'Fixture input'));
    assert.equal((await control('state')).reopenCount, 2, 'Foreground observation reopens and reads in one request');

    assert.equal((await control('close')).visible, false);
    const observe = () => request('computer.observe', { app, query: 'Delayed fixture input', screenshot: screenRecording });
    await assert.rejects(observe(), error => {
      assert.match(error.message, /^window_not_found:/);
      assert.doesNotMatch(error.message, /another space|different space|switch to .*space/i);
      return true;
    });
    // Send exactly one unpinned request while no window is open. Only the driver should retry it.
    const [result, before] = await Promise.all([observe(), control('showLater')]);
    assert.equal(before.delayedId, -1);
    const ready = await control('state');
    assert.ok(ready.delayedId > 0);
    assert.equal(result.snapshot.window.id, ready.delayedId);
    assert.ok(result.snapshot.elements.some(element => element.name === 'Delayed fixture input'));
    if (screenRecording) {
      assert.equal(result.screenshot?.mimeType, 'image/jpeg');
      const capture = { app, window_id: ready.delayedId, screenshot: true, screenshot_format: 'png' };
      const compact = await request('computer.observe', capture);
      assert.ok(Buffer.from(compact.screenshot.data, 'base64').length <= 135_000);
      for (const detail of [{ screenshot_scale: 1 }, { screenshot_max_edge: 420 }]) {
        const full = await request('computer.observe', { ...capture, ...detail });
        const data = Buffer.from(full.screenshot.data, 'base64');
        assert.ok(data.length > 135_000 && data.length <= 900_000);
        assert.ok(full.imageSize.width > compact.imageSize.width && full.imageSize.width <= 420);
        assert.equal(nativeImage.createFromBuffer(data).getSize().width, full.imageSize.width);
      }
    }
  } finally {
    lines.close();
  }
}

async function testWindowPreview(helper, target, otherId, updateWindow) {
  const fixture = createInterface({ input: process.stdin });
  const state = fixture[Symbol.asyncIterator]();
  const panel = async visible => {
    for (let i = 0; i < 25; i++) {
      console.log('fixture:marker ' + helper.pid);
      const value = JSON.parse((await state.next()).value);
      if (value.visible === visible) return value;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.fail('Expected the local pointer panel visibility to be ' + visible);
  };
  const channel = helper.stdio[3];
  const lines = createInterface({ input: channel });
  const replies = lines[Symbol.asyncIterator]();
  const deadline = setTimeout(() => lines.close(), 15_000);
  const send = value => channel.write(JSON.stringify(value) + '\n');
  const read = async id => {
    const { value, done } = await replies.next();
    assert.ok(!done, 'Preview channel closed or timed out for request ' + id);
    const response = JSON.parse(value);
    assert.equal(response.id, id, 'A previous preview must not leak frames after it closes');
    return response;
  };
  const markers = [];
  const frame = async (id, small = false) => {
    let response = await read(id);
    while (response.pointer || response.paused) {
      if (response.pointer) markers.push(response.pointer);
      response = await read(id);
    }
    const { data } = response;
    assert.equal(typeof data, 'string', 'Live preview ended before sending a frame');
    const bytes = Buffer.from(data, 'base64');
    assert.ok(bytes.length <= 135000);
    assert.equal(bytes.subarray(0, 2).toString('hex'), 'ffd8');
    const {width, height} = nativeImage.createFromBuffer(bytes).getSize();
    assert.ok(width > 0 && width <= 800 && height > 0 && height <= 800);
    assert.equal(width < 300, small, 'The frame must be from the requested window');
    return data;
  };
  const stop = async id => {
    send({ id });
    // The capture queue can have a final JPEG en route before the close acknowledgement.
    let response;
    do {
      response = await read(id);
      if (response.pointer) markers.push(response.pointer);
    } while (typeof response.data === 'string' || response.pointer || response.paused);
    assert.deepEqual(response, { id });
  };
  try {
    send({ id: 1, pid: helper.pid, windowId: target.window_id });
    assert.deepEqual(await read(1), { id: 1, reason: 'window' }, 'A different owner must never receive the window');
    send({ id: 2, pid: target.pid, windowId: target.window_id });
    const original = await frame(2);
    const before = await panel(false);
    const point = await updateWindow();
    const marker = await panel(true);
    assert.equal(marker.active, before.active, 'The pointer must not change the active app');
    assert.ok(Math.abs(marker.x - point.x) < 0.01 && Math.abs(marker.y - point.y) < 0.01);
    while (await frame(2) === original) { /* skip unchanged frames */ }
    await stop(2);
    await panel(false);
    assert.equal(markers.length, 1, 'An action has just one pointer marker on its own stream');
    assert.equal(markers[0].kind, 'click');
    assert.equal(markers[0].seq, 1);
    assert.ok(Math.abs(markers[0].x - point.x) < 0.01 && Math.abs(markers[0].y - point.y) < 0.01,
      'Marker should use the original button center in window-relative coordinates');
    send({ id: 3, pid: target.pid, windowId: target.window_id });
    await frame(3);
    // Switch while the prior stream is still live, then cancel an opening
    // stream before its first sample. Neither may leak into its successor.
    send({ id: 4, pid: target.pid, windowId: otherId });
    let previous;
    do { previous = await read(3); } while (previous.data || previous.paused);
    assert.deepEqual(previous, { id: 3 });
    await frame(4, true);
    await stop(4);
    send({ id: 5, pid: target.pid, windowId: otherId });
    await stop(5);
    send({ id: 6, pid: target.pid, windowId: target.window_id });
    await frame(6);
    await stop(6);
  } finally {
    clearTimeout(deadline);
    lines.close();
    fixture.close();
  }
}

app.whenReady().then(async () => {
  const target = JSON.parse(process.env.PORTAL_COMPUTER_FIXTURE);
  const helper = spawn(executable, ['--desktop-computer'], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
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
  const request = (operation, input = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    helper.stdin.write(JSON.stringify({ id, operation, input }) + '\n');
  });
  const finish = (code, result) => {
    if (result) console.log('PORTAL_COMPUTER_SMOKE=' + JSON.stringify(result));
    helper.stdin.end();
    helper.once('exit', () => app.exit(code));
  };
  try {
    const status = await request('computer.status');
    assert.equal(status.authorizedHost, true);
    if (!status.accessibility) return finish(0, { status, skipped: 'Accessibility is not granted; no permission request was made.' });
    const input = { app: 'pid:' + target.pid, window_id: target.window_id };
    let result;
    let field;
    // AppKit can publish the window before its accessibility children are ready.
    for (let attempt = 0; attempt < 30; attempt++) {
      result = await request('computer.observe', input);
      assert.ok(!JSON.stringify(result).includes('DO_NOT_EXPOSE_FIXTURE_PASSWORD'));
      assert.equal(result.screenshot, undefined, 'Native observe must not capture implicitly');
      field = result.snapshot.elements.find(element => element.role === 'AXTextField' && element.value === 'initial-value');
      if (field) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(field, 'Missing initial fixture text field. Found roles: ' + result.snapshot.elements.map(item => item.role).join(', '));
    const originalSnapshot = result.snapshot.id;
    const running = await request('computer.launch', { app: 'town.beings.portal-computer-fixture' });
    assert.equal(running.launched, false);
    assert.equal(running.app.pid, target.pid);
    const listed = await request('computer.windows',{app:input.app});
    const other = listed.windows.find(row => row.title === 'Portal Computer other fixture');
    assert.ok(other);
    const secondary = await request('computer.observe',{ app:input.app,window_index:other.index });
    assert.equal(secondary.snapshot.window.id,other.id);
    assert.notEqual(other.id,target.window_id);
    for (const key of ['x', 'y', 'screenIndex']) assert.equal(secondary.snapshot.window[key], other[key]);
    assert.equal(secondary.snapshot.window.platform.layer, other.platform.layer);
    assert.equal(secondary.snapshot.elementCount, secondary.snapshot.elements.length);
    const backgroundWindow = secondary.snapshot.elements.find(row => row.role === 'AXWindow');
    assert.ok(backgroundWindow?.actions.includes('AXRaise'));
    await assert.rejects(request('computer.action', {
      snapshot_id:secondary.snapshot.id, element:backgroundWindow.index, action:'AXRaise',
    }), /foreground_required/);
    const fresh = await request('computer.observe',{ app:input.app,window_id:other.id });
    await assert.rejects(request('computer.focus', {
      snapshot_id:fresh.snapshot.id, element:fresh.snapshot.elements.find(row => row.role === 'AXWindow').index,
    }), /foreground_required/);
    result = await request('computer.set-value', { snapshot_id: result.snapshot.id, element: field.index, value: 'set-by-portal' });
    assert.ok(result.snapshot.elements.some(element => element.value === 'set-by-portal'));
    assert.equal(result.action.verified, true);
    assert.ok(['foreground', 'background'].includes(result.action.delivery));
    await assert.rejects(request('computer.set-value', { snapshot_id: originalSnapshot, element: field.index, value: 'stale-write' }), /snapshot_stale/);
    result = await request('computer.focus', { snapshot_id: result.snapshot.id, element:field.index });
    assert.ok(result.snapshot.elements.some(item => item.index === field.index && item.focused));
    result = await request('computer.hotkey', {snapshot_id:result.snapshot.id, key:'CmdOrCtrl+A'});
    const selectedId = result.snapshot.id;
    result = await request('computer.type', { snapshot_id: selectedId, element: field.index, text: 'never replace', if_empty: true });
    assert.equal(result.action.skipped, 'not_empty');
    assert.equal(result.action.verified, false);
    assert.notEqual(result.snapshot.id, selectedId);
    assert.equal(result.snapshot.elements.find(item => item.index === field.index).value, 'set-by-portal');
    await assert.rejects(request('computer.type', {
      snapshot_id: selectedId, text: 'never replay', if_empty: true,
    }), /snapshot_stale/);
    const wrong = result.snapshot.elements.find(item => item.name === 'Apply fixture');
    await assert.rejects(request('computer.type', {
      snapshot_id: result.snapshot.id, element: wrong.index, text: 'wrong field', if_empty: true,
    }), /focus_changed/);
    result = await request('computer.observe', input);
    result = await request('computer.set-value', { snapshot_id: result.snapshot.id, element: field.index, value: '' });
    result = await request('computer.focus', { snapshot_id: result.snapshot.id, element: field.index });
    const draft = { text: '一次性草稿', if_empty: true };
    result = await request('computer.type', { snapshot_id: result.snapshot.id, ...draft });
    assert.equal(result.action.verified, true);
    assert.equal(result.action.draftStatus, 'verified');
    result = await request('computer.type', { snapshot_id: result.snapshot.id, ...draft });
    assert.equal(result.action.skipped, 'not_empty');
    assert.equal(result.action.draftStatus, 'preserved');
    assert.equal(result.snapshot.elements.find(item => item.index === field.index).value, draft.text);
    result = await request('computer.hotkey', {snapshot_id:result.snapshot.id, key:'CmdOrCtrl+A'});
    result = await request('computer.type', {snapshot_id:result.snapshot.id,element:field.index,text:'Portal draft'});
    assert.ok(result.snapshot.elements.some(element=>element.value==='Portal draft'));
    result = await request('computer.key', {snapshot_id:result.snapshot.id,key:'Left'});
    let paste = 'unsupported';
    try {
      result = await request('computer.paste', { snapshot_id: result.snapshot.id, text: 'fixture-inserted-text' });
      assert.ok(result.snapshot.elements.some(element => typeof element.value === 'string' && element.value.includes('fixture-inserted-text')));
      assert.equal(typeof result.action.verified, 'boolean');
      paste = 'passed';
    } catch (error) {
      if (!/^(unsupported_action|focus_changed):/.test(error.message)) throw error;
    }
    const button = result.snapshot.elements.find(element => element.name === 'Apply fixture');
    assert.ok(button);
    assert.ok(button.actions.includes('AXPress'));
    result = await request('computer.action', { snapshot_id: result.snapshot.id, element: button.index, action:'AXPress' });
    assert.ok(result.snapshot.elements.some(element => element.value === 'clicked-value'));
    assert.equal(result.action.verified, false);
    const launch = await request('computer.launch',{app:'town.beings.portal-computer-fixture'});
    assert.equal(launch.app.pid,target.pid);
    assert.equal(launch.launched,false);
    await testAutomaticFocus(request, input, result.snapshot.window);
    for (const foreground of [false, true]) {
      result = await request('computer.observe', { ...input, foreground });
      const window = result.snapshot.window;
      assert.equal(window.id, target.window_id);
      // Pick a row of the fixture away from the user's cursor, never reposition it.
      const y = window.height - (screen.getCursorScreenPoint().y < window.y + window.height - 40 ? 28 : 50);
      for (const [operation, args, title] of [
        ['computer.click', { x: 255, y }, 'Fixture clicked'],
        ['computer.scroll', { x: 255, y, direction: 'down' }, 'Fixture scrolled'],
        ['computer.drag', { from_x: 255, from_y: y, to_x: 335, to_y: y }, 'Fixture dragged'],
        foreground
          ? ['computer.click', { x: 255, y, mouse_button: 'right' }, 'Fixture right clicked']
          : ['computer.click', { x: 255, y, mouse_button: 'middle' }, 'Fixture middle clicked'],
      ]) {
        result = await request(operation, { snapshot_id: result.snapshot.id, foreground, ...args });
        for (let i = 0; i < 10 && result.snapshot.window.title !== title; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          result = await request('computer.observe', input);
        }
        assert.equal(result.snapshot.window.title, title, `${operation} foreground=${foreground} returned ${result.snapshot.window.title}`);
      }
    }
    let imageBytes = 0;
    if (status.screenRecording) {
      result = await request('computer.observe', { ...input, screenshot: true, screenshot_scale: 1, screenshot_max_edge: 320 });
      assert.ok(result.imageSize, JSON.stringify(result.screenshotStatus));
      assert.ok(Math.max(result.imageSize.width, result.imageSize.height)<=320);
      assert.equal(result.screenshot.mimeType, 'image/jpeg');
      assert.ok(result.screenshot.data.length <= 180_000);
      const bytes = Buffer.from(result.screenshot.data, 'base64');
      assert.equal(bytes.subarray(0, 2).toString('hex'), 'ffd8');
      imageBytes = bytes.length;
    }
    const expandWindow = async () => {
      // Exercise the normal input pipe while the same process streams the window on FD 3.
      const observed = await request('computer.observe', { ...input, screenshot: status.screenRecording });
      if (status.screenRecording) {
        assert.equal(observed.screenshot?.mimeType, 'image/jpeg', 'Capture failed during the live preview');
        assert.ok(nativeImage.createFromBuffer(Buffer.from(observed.screenshot.data, 'base64')).getSize().width > 0);
      }
      const expand = observed.snapshot.elements.find(element => element.name === 'Show large fixture');
      assert.ok(expand, 'Missing the large fixture switch');
      const result = await request('computer.click', { snapshot_id: observed.snapshot.id, element: expand.index });
      assert.equal(result.pointer, undefined);
      const { x, y, width, height } = expand.frame;
      return {
        x: (x + width / 2) / observed.snapshot.window.width,
        y: (y + height / 2) / observed.snapshot.window.height,
      };
    };
    if (status.screenRecording) await testWindowPreview(helper, target, other.id, expandWindow);
    else await expandWindow();
    const large = await request('computer.observe', { ...input, query: 'Fixture input' });
    const largeInput = large.snapshot.elements.find(element => element.name === 'Fixture input');
    assert.ok(largeInput, 'The filtered large accessibility tree must include Fixture input');
    assert.ok(largeInput.index > 200, `Expected Fixture input after 200 elements, got ${largeInput.index}`);
    assert.ok(largeInput.parent);
    const filtered = await request('computer.observe', {
      ...input, query: 'Apply large fixture', filter_snapshot_id: large.snapshot.id,
      batch_read_indexes: [largeInput.index],
    });
    assert.equal(filtered.snapshot.id, large.snapshot.id);
    assert.ok(filtered.snapshot.subtreeRoots.includes(largeInput.index));
    const finalPage = await request('computer.observe', {
      ...input, query: 'AXWindow', filter_snapshot_id: filtered.snapshot.id,
      batch_read_indexes: [largeInput.index], screenshot: true,
    });
    assert.notEqual(finalPage.snapshot.id, filtered.snapshot.id);
    assert.ok(finalPage.snapshot.subtreeRoots.includes(largeInput.index));
    await assert.rejects(request('computer.focus', {
      snapshot_id: finalPage.snapshot.id, element: largeInput.index,
    }), /snapshot_stale/);
    const retained = await request('computer.observe', {
      snapshot_id: finalPage.snapshot.id, element: largeInput.index,
    });
    assert.equal(retained.snapshot.rootElement, largeInput.index);
    const freshLarge = await request('computer.observe', { ...input, query: 'Fixture input' });
    const ancestors = await request('computer.observe', {snapshot_id:freshLarge.snapshot.id,element:largeInput.parent,query:'Fixture input'});
    assert.equal(ancestors.snapshot.rootElement,largeInput.parent);
    assert.ok(ancestors.snapshot.elements.some(row=>row.index===largeInput.index));
    assert.ok(large.snapshot.elements.every(element =>
      [element.name, element.role, element.value].some(value => typeof value === 'string' && value.toLowerCase().includes('fixture input'))
    ), 'The query must filter the result inside the native traversal');
    const firstPage = await request('computer.observe', { ...input, max_elements: 100 });
    assert.equal(firstPage.snapshot.elements.length, 100, 'The first page must respect max_elements');
    assert.equal(firstPage.snapshot.truncated, true);
    assert.equal(firstPage.snapshot.nextOffset, 100);
    const page = await request('computer.observe', { ...input, offset: 200, max_elements: 100 });
    assert.ok(page.snapshot.elements.some(element => element.index === largeInput.index), 'Page at offset 200 must include the target');
    const firstIndexes = new Set(firstPage.snapshot.elements.map(element => element.index));
    assert.ok(page.snapshot.elements.every(element => !firstIndexes.has(element.index)), 'Pages must not reuse a stable index for another control');
    assert.ok(page.snapshot.elements.length <= 100, 'The page must respect max_elements');
    assert.equal(typeof page.snapshot.truncated, 'boolean');
    if (page.snapshot.truncated) assert.ok(Number.isInteger(page.snapshot.nextOffset) && page.snapshot.nextOffset > 200);
    const subtree = await request('computer.observe', { snapshot_id: page.snapshot.id, element: largeInput.index });
    assert.equal(subtree.snapshot.rootElement, largeInput.index);
    assert.equal(subtree.snapshot.elements[0].index, largeInput.index);
    const typed = await request('computer.set-value', { snapshot_id: subtree.snapshot.id, element: largeInput.index, value: 'Draft only' });
    assert.equal(typed.action.verified, true);
    const checked = await request('computer.observe', { ...input, query: 'Draft only' });
    assert.equal(checked.snapshot.elements[0].index, largeInput.index);
    const buttonPage = await request('computer.observe', { ...input, query: 'Apply large fixture' });
    const targetButton = buttonPage.snapshot.elements.find(item => item.name === 'Apply large fixture');
    assert.ok(targetButton?.frame);
    const captured = await request('computer.observe', { ...input, max_elements: 5, screenshot: status.screenRecording });
    assert.ok(!captured.snapshot.elements.some(item => item.index === targetButton.index));
    if (status.screenRecording) {
      assert.equal(captured.screenshot.mimeType, 'image/jpeg');
      assert.equal(Buffer.from(captured.screenshot.data, 'base64').subarray(0, 2).toString('hex'), 'ffd8');
      assert.ok(captured.imageSize.pixelsPerPoint > 0);
    }
    const box = targetButton.frame;
    await request('computer.click', {
      snapshot_id: captured.snapshot.id, x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2),
    });
    const latest = await request('computer.observe', { ...input, screenshot: status.screenRecording, screenshot_format: 'png' });
    assert.equal(latest.snapshot.window.title, 'Portal Computer large fixture applied');
    assert.equal(latest.snapshot.scanTruncated, true);
    assert.equal(latest.snapshot.elementCount, latest.snapshot.scanLimit);
    assert.ok(latest.snapshot.maxNodes > latest.snapshot.scanLimit && latest.snapshot.maxDepth > 0);
    if (status.screenRecording) assert.equal(latest.screenshot.mimeType, 'image/png');
    const lastPage = await request('computer.observe', {...input, offset:1200});
    const tail = lastPage.snapshot.elements.find(item => item.name === 'Last draft');
    assert.ok(tail, 'Pagination must cross the first native scan even in a flat window');
    const search = await request('computer.observe', {...input, query:'Last draft'});
    assert.equal(search.snapshot.elements[0]?.index,tail.index);
    const write = await request('computer.set-value',{snapshot_id:search.snapshot.id, element:tail.index, value:'Past the scan limit'});
    assert.equal(write.action.verified,true);
    const dismissible = await request('computer.observe', { app: input.app, window_id: other.id });
    const dismiss = dismissible.snapshot.elements.find(item => item.name === 'Dismiss fixture');
    assert.ok(dismiss, 'Expected a close action in the secondary window');
    await assert.rejects(request('computer.action', {
      snapshot_id: dismissible.snapshot.id, element: dismiss.index, action: 'AXPress', screenshot: status.screenRecording,
    }), /^Error: window_changed: .*computer\.windows/, 'Closing this window must not capture an unrelated window');
    const remaining = await request('computer.windows', { app: input.app });
    assert.ok(remaining.windows.some(row => row.id === input.window_id));
    assert.ok(!remaining.windows.some(row => row.id === other.id));
    await testWindowRecovery(request, target, status.screenRecording);
    finish(0, { status, observe: true, setValue: true, paste, draftPreserved: true, staleSnapshotRejected: true, click: true, largeTreeQuery: true, largeTreePagination: true, screenshotBytes: imageBytes,
      launchActivation: true, trayReopen: true, foregroundObservation: true, delayedObservation: true, automaticMenuActivation: true, hiddenWindowClick: true, sameAppKeyWindow: true,
      ...(status.screenRecording ? { windowPreview: true } : { screenshotSkipped: 'Screen recording is not granted; no permission request was made.' }) });
  } catch (error) {
    console.error(error.stack);
    finish(1);
  }
});
