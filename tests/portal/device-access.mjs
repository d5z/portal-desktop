import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { clickWhenPointerReady } from '../support/desktop.mjs';

// No model or device call. An unavailable tool has no activity row to localize.
export async function verifyDeviceNotices({ page, replies, promptCount }) {
  const notice = page.locator('[data-device-notice]');
  const users = page.locator('#chat-frame .message.user');
  const submit = async (message) => {
    const index = await users.count();
    const answer = 'Fixture reply ' + index;
    replies.push((res, { scene_id }) => {
      const stream_id = crypto.randomUUID();
      const emit = (event, data) =>
        res.write('event: ' + event + '\ndata: ' + JSON.stringify({ scene_id, ...data }) + '\n\n');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      emit('meta', { stream_id });
      emit('content_block_delta', { delta: { text: answer } });
      emit('message_stop', { stream_id });
      res.end();
    });
    await page.locator('#chat-frame #input').click();
    await page.keyboard.insertText(message);
    await page.locator('#chat-frame #send-btn').click();
    await page.getByText(answer, { exact: true }).first().waitFor();
    return users.nth(index).locator('[data-device-notice="message"]');
  };
  const toggle = async (capability, enabled) =>
    page.evaluate(
      async ({ capability, enabled }) => {
        const { scope, revision } = await window.beings.devicePermissions();
        await window.beings.changeDevicePermission(scope, revision, {
          kind: 'switch',
          capability,
          enabled,
        });
      },
      { capability, enabled },
    );
  const initial = promptCount();
  const media = await submit('portal_camera portal_microphone portal_camera');
  await media.getByText(/麦克风.*摄像头.*设置 → 权限/).waitFor();
  await toggle('microphone', true);
  await media.getByText(/本机已关闭「摄像头」/).waitFor();
  await notice.getByRole('button', { name: '关闭', exact: true }).click();
  await submit('camera.mjs');
  assert.equal(await notice.count(), 0);
  await toggle('screenCapture', true);
  const request = '请调用 portal_desktop_action，使用 clickEditor 定位光标。不要使用其他工具。';
  const first = await submit(request);
  await first.getByText(/鼠标与键盘控制.*设置 → 权限/).waitFor();
  assert.equal(await notice.count(), 1);
  const other = await submit('Unrelated message');
  assert.equal(await other.count(), 0);
  const second = await submit(request);
  await second.waitFor();
  assert.equal(await notice.count(), 2);
  await first.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await first.count(), 0);
  assert(await second.isVisible());
  assert(
    await second.evaluate(
      (el) =>
        el.getBoundingClientRect().top >= el.previousElementSibling.getBoundingClientRect().bottom,
    ),
  );
  await page.screenshot({ path: 'test-results/device-inline-chat.png' });
  assert.doesNotMatch(await notice.innerText(), /屏幕捕获|portal_|inputControl/);
  await notice.getByRole('button', { name: '前往权限设置' }).click();
  const panel = page.locator('#settings-panel-permissions');
  const control = panel.getByRole('switch', { name: /^鼠标与键盘控制/ });
  await control.click();
  await notice.waitFor({ state: 'detached' });
  assert(await control.isChecked());
  await page.locator('#close-client-settings').click();
  await submit(request);
  assert.equal(await notice.count(), 0);
  await toggle('inputControl', false);
  await page.locator('#options-trigger').click();
  await clickWhenPointerReady(page, page.locator('#client-settings-button'));
  await page.locator('#settings-tab-general').click();
  await page.locator('#display-language').selectOption('en');
  await page.locator('html[lang=en-US]').waitFor();
  await page.locator('#close-client-settings').click();
  await submit('portal_input_control');
  await notice.getByText(/Mouse and keyboard control.*Settings → Permissions/).waitFor();
  await notice.getByRole('button', { name: 'Open permissions' }).waitFor();
  assert.equal(promptCount(), initial);
  assert.equal(await page.locator('#pending-files .pending-file').count(), 0);
  console.log(
    'PASS disabled guidance with no tool calls, old and new names, permissions link, enable, dismiss and language change',
  );
}

// Never save or transmit device content. In the hardware run the OS status,
// browser device API and streams are unmodified.
export async function verifyInputs({ page, application, chat, call, directory, synthetic }) {
  const inventory = await application.evaluate(({ app, systemPreferences }) => ({
    fake: app.commandLine.hasSwitch('use-fake-device-for-media-stream'),
    microphone: systemPreferences.getMediaAccessStatus('microphone'),
    camera: systemPreferences.getMediaAccessStatus('camera'),
  }));
  assert.equal(inventory.fake, synthetic);
  const counts = await page.evaluate(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return ['audioinput', 'videoinput'].map(
      (kind) => devices.filter((d) => d.kind === kind).length,
    );
  });
  console.log('System status', inventory, 'audio/video input counts', counts);
  await page.bringToFront();
  const dialog = page.locator('#tool-approval-dialog[open]');
  const draft = page.locator('#pending-files .pending-file');
  const emit = (event) =>
    application.evaluate(({ powerMonitor }, event) => powerMonitor.emit(event), event);
  if (synthetic)
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const open = devices.getUserMedia.bind(devices);
      window.tracks = [];
      devices.getUserMedia = async (constraints) => {
        const stream = await open(constraints);
        window.tracks.push(...stream.getTracks());
        return stream;
      };
    });
  const set = (capability, enabled) =>
    page.evaluate(
      async ({ capability, enabled }) => {
        const { scope, revision } = await window.beings.devicePermissions();
        await window.beings.changeDevicePermission(scope, revision, {
          kind: 'switch',
          capability,
          enabled,
        });
      },
      { capability, enabled },
    );
  for (const source of ['microphone', 'camera']) {
    await set(source, true);
    const request = (run) =>
      chat.step(page, 'Check ' + source, async (meta) => {
        const reply = call('', 'portal_' + source, { source }, meta);
        await Promise.race([dialog.waitFor(), reply.then((r) => assert.fail(JSON.stringify(r)))]);
        await run();
        await dialog.waitFor({ state: 'hidden' });
        const response = await reply;
        assert.match(JSON.stringify(response), /skipped/);
        assert.equal(await draft.count(), 0);
      });
    if (synthetic) {
      await request(async () => {
        await dialog.getByText('等待你确认', { exact: true }).waitFor();
        await emit('lock-screen');
      });
      await emit('unlock-screen');
      assert.equal(
        await page.evaluate(() => window.tracks.some((t) => t.readyState === 'live')),
        false,
      );
    }
    await request(async () => {
      const title = dialog.locator('#tool-approval-title');
      const start = dialog.getByRole('button', { name: '仅本次允许并开始' });
      if (!synthetic && counts[source === 'microphone' ? 0 : 1] === 0) {
        const label = source === 'microphone' ? '麦克风' : '摄像头';
        await title.filter({ hasText: `未检测到可用的${label}` }).waitFor();
        assert.equal(await start.count(), 0);
        console.log('Device result', source, await title.innerText());
        await dialog.screenshot({ path: `test-results/missing-${source}.png` });
        await dialog.getByRole('button', { name: '拒绝' }).click();
        return;
      }
      await start.click();
      const status = dialog.getByRole('status');
      await dialog
        .getByText(
          /正在录制|未检测到|可能被其他应用占用|未获准|未能完成录制|系统未允许|系统策略限制|尚未确认/,
        )
        .first()
        .waitFor();
      const recording = await dialog.getByRole('button', { name: '停止并加入草稿' }).isVisible();
      if (synthetic) {
        assert(recording, await status.innerText());
        assert.equal(
          await page.evaluate(() => window.tracks.filter((t) => t.readyState === 'live').length),
          1,
        );
        await emit('lock-screen');
      } else {
        console.log('Device result', source, await title.innerText(), await status.innerText());
        if (!recording) await dialog.getByText(/手选已有文件/).waitFor();
        await dialog.getByRole('button', { name: '拒绝' }).click();
      }
    });
    if (synthetic) {
      await page.waitForFunction(() => window.tracks.every((t) => t.readyState === 'ended'));
      await emit('unlock-screen');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      assert.equal(await dialog.count(), 0);
      assert.equal(
        await page.evaluate(() => window.tracks.length),
        source === 'microphone' ? 1 : 2,
      );
      console.log('PASS injected lock pending and recording, ended once, no resume', source);
    }
    await set(source, false);
  }
  if (synthetic) console.log('PASS no draft and no automatic capture on return');
  else {
    // Exercise the original conversation's existing-file path after skipping.
    // The chooser gets a local image of the test composer, never a device frame.
    const file = path.join(directory, 'manual.png');
    await page.locator('#composer-dock').screenshot({ path: file });
    await page.locator('.composer-add-trigger').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('menuitem', { name: '上传附件' }).click(),
    ]);
    await chooser.setFiles(file);
    await draft.locator('.pending-file-open[aria-label*="manual.png"]').waitFor();
    assert.equal(await draft.count(), 1);
    await draft.hover();
    await draft.locator('.remove').click();
    await draft.waitFor({ state: 'detached' });
    console.log('PASS skip without draft, manual file added to original chat and removed');
  }
}

export async function verifyRecordings({ page, application, chat, call }) {
  await application.evaluate(({ app, systemPreferences, shell }) => {
    if (!app.commandLine.hasSwitch('use-fake-device-for-media-stream'))
      throw Error('Missing synthetic media devices');
    const state = (globalThis.mediaFixture = { status: 'denied', checks: [], opened: [] });
    systemPreferences.getMediaAccessStatus = (source) => {
      state.checks.push(source);
      return state.status;
    };
    shell.openExternal = async (url) => {
      state.opened.push(url);
    };
    if (
      systemPreferences.getMediaAccessStatus('microphone') !== 'denied' ||
      state.checks.pop() !== 'microphone'
    )
      throw Error('System preferences fixture unavailable');
  });
  await page.bringToFront();
  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const start = devices.getUserMedia.bind(devices);
    const enumerate = devices.enumerateDevices.bind(devices);
    devices.enumerateDevices = async () => {
      if (window.failDetection) throw new DOMException('Test', 'InvalidStateError');
      return (await enumerate()).filter((device) => device.kind !== window.missingInput);
    };
    window.testTracks = [];
    devices.getUserMedia = async (constraints) => {
      if (window.mediaError) throw new DOMException('Synthetic failure', window.mediaError);
      const stream = await start(constraints);
      window.testTracks.push(...stream.getTracks());
      return stream;
    };
  });
  // An enabled device without the current task's one-shot grant still cannot open.
  const denied = await page.evaluate(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      stream.getTracks().forEach((track) => track.stop());
      return false;
    } catch (error) {
      return error.name === 'NotAllowedError';
    }
  });
  assert(denied);
  const state = () => application.evaluate(() => globalThis.mediaFixture);
  const set = async (status) =>
    application.evaluate((_, status) => {
      globalThis.mediaFixture.status = status;
    }, status);
  const dialog = page.locator('#tool-approval-dialog[open]');
  const click = (name) => dialog.getByRole('button', { name, exact: true }).click();
  const status = (name) =>
    dialog
      .getByText(name, { exact: true })
      .waitFor({ timeout: 5000 })
      .catch(async (e) => {
        throw Error((await dialog.innerText()) + '\n' + e);
      });
  const title = dialog.locator('#tool-approval-title');
  const request = (source, run, revoked = false, missing = false) =>
    chat.step(page, 'Record ' + source + ' for review', async (meta) => {
      const result = call('', 'portal_' + source, { source }, meta);
      await Promise.race([
        dialog.waitFor(),
        result.then((reply) => assert.fail(JSON.stringify(reply))),
      ]);
      if (!missing) {
        await status('等待你确认');
        assert.deepEqual(await dialog.locator('footer button').allTextContents(), [
          '拒绝',
          '仅本次允许并开始',
        ]);
      }
      await run();
      const reply = await result;
      assert.equal(reply.error, undefined);
      assert.equal(reply.result.isError === true, revoked, JSON.stringify(reply));
      if (revoked) assert.match(JSON.stringify(reply), /Device permissions changed/);
      assert.doesNotMatch(JSON.stringify(reply), /webm|base64|audio\/|video\//);
      return JSON.stringify(reply);
    });
  const draft = page.locator('#pending-files .pending-file-content[title*=".webm"]');
  const back = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const open = async () => {
    await click('前往系统设置');
    await status('等待系统授权');
    assert.equal(await dialog.getByText('重新检测').count(), 0);
  };
  for (const source of ['microphone', 'camera']) {
    const denied = await request(source, () => click('拒绝'));
    assert.match(denied, /skipped/);
    assert.deepEqual((await state()).checks, []);
    assert.equal(await draft.count(), 0);
  }
  for (const [source, kind, label] of [
    ['microphone', 'audioinput', '麦克风'],
    ['camera', 'videoinput', '摄像头'],
  ]) {
    await page.evaluate((kind) => {
      window.missingInput = kind;
    }, kind);
    await request(
      source,
      async () => {
        await status('请连接设备，在系统设置中启用后重新检测。');
        assert.equal(await title.innerText(), '未检测到可用的' + label);
        assert.deepEqual(await dialog.locator('footer button').allTextContents(), [
          '拒绝',
          '重新检测',
        ]);
        await page.evaluate(() => {
          window.failDetection = true;
        });
        await click('重新检测');
        await status('请检查系统隐私设置，然后重新检测。');
        await page.evaluate(() => {
          delete window.failDetection;
          delete window.missingInput;
        });
        await click('重新检测');
        await status('等待你确认');
        assert.deepEqual((await state()).checks, []);
        assert.equal(await page.evaluate(() => window.testTracks.length), 0);
        await click('拒绝');
      },
      false,
      true,
    );
  }
  console.log('PASS missing input and rescan before system access, with no automatic capture');
  const skipped = await request('camera', async () => {
    assert.deepEqual((await state()).checks, []);
    await click('仅本次允许并开始');
    await status('请前往系统设置开启访问权限，然后返回。');
    assert.equal(await title.innerText(), '系统未允许访问摄像头');
    assert.equal(await dialog.getByText('重新检测').count(), 0);
    await open();
    await page.screenshot({ path: 'test-results/system-waiting.png' });
    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page.setViewportSize({ width: 390, height: 670 });
    await dialog.screenshot({ path: 'test-results/system-narrow.png' });
    assert(
      await dialog.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth &&
          element.querySelector('dl').scrollWidth <= element.querySelector('dl').clientWidth,
      ),
    );
    await page.setViewportSize(size);
    await back();
    await status('请前往系统设置开启访问权限，然后返回。');
    assert.equal(await title.innerText(), '系统未允许访问摄像头');
    await open();
    await set('unknown');
    await back();
    await status('尚未确认');
    await set('restricted');
    const retry = dialog.getByRole('button', { name: '重新检测', exact: true });
    await retry.focus();
    await retry.press('Enter');
    await status('请联系管理员开通访问权限。');
    assert.equal(await title.innerText(), '系统策略限制了摄像头访问');
    await click('拒绝');
  });
  assert.match(skipped, /skipped/);
  assert.equal(await draft.count(), 0);
  assert.deepEqual((await state()).checks, Array(4).fill('camera'));
  assert.deepEqual((await state()).opened, Array(2).fill('ms-settings:privacy-webcam'));
  await set('denied');
  for (const source of ['microphone', 'camera']) {
    const receipt = await request(source, async () => {
      await click('仅本次允许并开始');
      if (source === 'microphone') {
        await status('请前往系统设置开启访问权限，然后返回。');
        assert.equal(await title.innerText(), '系统未允许访问麦克风');
        await open();
        await set('granted');
        await back();
      }
      await status('正在录制');
      await page.waitForTimeout(1300);
      await click('停止并加入草稿');
    });
    assert.match(receipt, /local draft/);
    await page.locator('#pending-files .pending-file-content[title^="' + source + '-"]').waitFor();
  }
  assert.deepEqual((await state()).checks.slice(4), ['microphone', 'microphone', 'camera']);
  assert.equal((await state()).opened.at(-1), 'ms-settings:privacy-microphone');
  for (const [source, label] of [
    ['microphone', '麦克风'],
    ['camera', '摄像头'],
  ]) {
    for (const [name, heading, message] of [
      ['NotFoundError', `未检测到可用的${label}`, '请检查设备连接'],
      ['NotReadableError', `${label}可能被其他应用占用`, '请关闭占用设备的应用'],
      ['NotAllowedError', `未获准访问${label}`, '请检查系统隐私设置'],
      ['AbortError', '未能完成录制', '请重新发起录制'],
    ]) {
      await page.evaluate((name) => {
        window.mediaError = name;
      }, name);
      const reply = await request(source, async () => {
        await click('仅本次允许并开始');
        await dialog.getByRole('status').filter({ hasText: message }).waitFor({ timeout: 5000 });
        assert.equal(await title.innerText(), heading);
        assert.deepEqual(await dialog.locator('footer button').allTextContents(), ['拒绝']);
        await click('拒绝');
      });
      assert.match(reply, /skipped/);
      assert.equal(await draft.count(), 2);
    }
  }
  await page.evaluate(() => {
    delete window.mediaError;
  });
  console.log(
    'PASS missing input, possible contention, access denial and unknown error for both devices',
  );
  await request(
    'microphone',
    async () => {
      await click('仅本次允许并开始');
      await status('正在录制');
      await page.evaluate(async () => {
        const { scope, revision } = await window.beings.devicePermissions();
        await window.beings.changeDevicePermission(scope, revision, {
          kind: 'switch',
          capability: 'microphone',
          enabled: false,
        });
      });
      await dialog.waitFor({ state: 'hidden' });
    },
    true,
  );
  await page.waitForFunction(() =>
    window.testTracks.every((track) => track.readyState === 'ended'),
  );
  assert.deepEqual(await page.evaluate(() => window.testTracks.map((track) => track.kind)), [
    'audio',
    'video',
    'audio',
  ]);
  assert.equal(await draft.count(), 2);
  console.log(
    'PASS denied, return, retry, skip, silent video, audio only and withdrawal with synthetic devices',
  );
}

export async function verifyDevices({
  page,
  application,
  chat,
  call,
  list,
  review,
  restart,
  directory,
}) {
  const policy = () => page.evaluate(() => window.beings.devicePermissions());
  const initial = await policy();
  assert.deepEqual(initial.enabled, []);
  assert.deepEqual(initial.sites, {});
  assert(!(await list()).includes('portal_record'));
  assert(!(await list()).includes('portal_clipboard'));
  assert(!(await list()).includes('portal_pick_calendar_file'));
  assert(!(await list()).includes('portal_browser_selection'));
  await application.evaluate(({ clipboard }) => {
    const stub = (globalThis.testClipboard = { text: 'fixture', writes: [], reads: 0 });
    const read = async () => {
      stub.reads++;
      return stub.text;
    };
    const write = async (text) => {
      stub.text = text;
      stub.writes.push(text);
    };
    clipboard.writeText = write;
    clipboard.readText = read;
    if (clipboard.readText !== read || clipboard.writeText !== write)
      throw Error('Clipboard stub unavailable');
  });
  const clipboard = () => application.evaluate(() => globalThis.testClipboard);
  await page.locator('#options-trigger').click();
  await clickWhenPointerReady(page, page.locator('#client-settings-button'));
  await page.getByRole('tab', {name: '权限', exact: true}).click();
  await page.getByRole('heading', {name: '本机权限', exact: true}).waitFor();
  const panel = page.locator('#settings-panel-permissions');
  const toggle = (label) => panel.getByRole('switch', { name: new RegExp('^' + label) });
  const change = async (label) => {
    const input = toggle(label);
    const enabled = await input.isChecked();
    await input.click();
    await input
      .and(page.locator(enabled ? 'input:not(:checked):enabled' : 'input:checked:enabled'))
      .waitFor();
  };
  const capture = ['屏幕捕获', '鼠标与键盘控制', '麦克风', '摄像头'];
  for (const label of [
    ...capture,
    '日历',
    '通讯录',
    '邮件',
    '提醒事项',
    '备忘录',
    '照片',
  ])
    assert.equal(await toggle(label).isChecked(), false);
  assert.equal(await panel.getByRole('heading', { name: '已保存的操作授权' }).count(), 0);
  assert(!(await list()).includes('portal_screenshot'));
  for (const [index, label] of capture.entries()) {
    await change(label);
    for (const [position, other] of capture.entries())
      assert.equal(await toggle(other).isChecked(), position <= index);
  }
  assert(!(await list()).includes('portal_screenshot'));
  assert((await list()).includes('portal_microphone'));
  assert((await list()).includes('portal_camera'));
  await change('日历');
  if (process.platform === 'darwin')
    await panel.getByText(/系统(允许读写|未允许读取|已限制|状态尚未确认)/).waitFor();
  else if (process.platform === 'win32')
    await panel.getByText('已启用 · 使用时需手动选择文件', { exact: true }).waitFor();
  else await panel.getByText('暂无授权 · 未检测系统权限。').waitFor();
  assert.equal(await toggle('剪贴板').count(), 0);
  assert.equal(await toggle('浏览器').count(), 0);
  await panel.getByRole('heading', { name: '网站权限', level: 3 }).waitFor();
  const sites = panel
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: '网站权限' }) })
    .last();
  const button = (name) => sites.getByRole('button', { name, exact: true });
  const cloudLimit = '不限制 Being 在云端独立访问网站';
  const checkScope = async () => {
    assert(await sites.getByText(cloudLimit).isVisible());
    assert.match(await sites.innerText(), /通过本机 Portal/);
  };
  await checkScope();
  const address = sites.getByLabel('网站地址');
  const save = async (rule) => {
    await sites.getByRole('combobox', { name: '网站访问' }).selectOption(rule);
    if (rule === 'deny') assert.match(await sites.innerText(), /即使选择「不允许」，Being 仍可在云端独立访问该网站/);
    await button('保存').click();
    await address.waitFor({ state: 'hidden' });
  };
  await button('添加网站').click();
  assert(await button('保存').isDisabled());
  assert.equal(await sites.getByRole('alert').count(), 0);
  await address.fill('https://blocked.test/a/..');
  await sites.getByRole('alert').waitFor();
  assert(await button('保存').isDisabled());
  await address.fill('https://BLOCKED.test:443/');
  await save('deny');
  await button('添加网站').click();
  await address.fill('https://blocked.test');
  assert(await button('保存').isDisabled());
  await address.fill('https://example.invalid');
  await save('ask');
  await button('添加网站').click();
  await address.fill('https://review.invalid');
  await save('ask');
  await button('管理 https://example.invalid').click();
  await save('allow');
  await button('管理 https://example.invalid').click();
  await address.fill('https://other.invalid');
  await button('取消').click();
  await button('添加网站').click();
  await address.fill('https://example.invalid:8443');
  await save('deny');
  assert.equal(await sites.count(), 1);
  await checkScope();
  const remove = button('移除 https://example.invalid:8443');
  await remove.click();
  await remove.waitFor({ state: 'hidden' });
  await button('添加网站').click();
  await address.fill('https://other.invalid');
  await save('ask');
  await button('管理 https://other.invalid').click();
  await save('deny');
  assert.equal((await policy()).sites['https://other.invalid'], 'deny');
  await button('移除 https://other.invalid').click();
  await button('移除 https://other.invalid').waitFor({ state: 'hidden' });
  assert(!(await list()).includes('portal_browser_selection'));
  assert.equal((await policy()).sites['https://blocked.test'], 'deny');
  await sites.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/device-permissions.png' });
  await page.locator('#close-client-settings').click();
  const update = (state, enabled) =>
    page.evaluate(
      ({ scope, revision, enabled }) =>
        window.beings.changeDevicePermission(scope, revision, {
          kind: 'switch',
          capability: 'screenCapture',
          enabled,
        }),
      { ...state, enabled },
    );
  await assert.rejects(update(initial, false));
  const saved = await policy();
  assert.deepEqual(saved.sites, {
    'https://blocked.test': 'deny',
    'https://review.invalid': 'ask',
    'https://example.invalid': 'allow',
  });
  await restart();
  assert.deepEqual(await policy(), saved);
  assert(!(await list()).includes('portal_clipboard'));
  assert(!saved.enabled.includes('clipboard'));
  assert(!(await list()).includes('portal_browser_selection'));
  assert(!saved.enabled.includes('browser'));
  assert.deepEqual(await clipboard(), { text: 'fixture', writes: [], reads: 0 });
  await chat.step(page, 'blocked site', async (meta) => {
    const result = await call('', 'portal_web_fetch', { url: 'https://blocked.test/page' }, meta);
    assert.match(JSON.stringify(result), /Website blocked/);
  });
  await chat.step(page, 'Review this public website', async (meta) => {
    const card = page.locator('#tool-approval-dialog[open]');
    const pending = call('', 'portal_web_fetch', {url:'https://review.invalid/first'}, meta);
    await Promise.race([card.waitFor(), pending.then((result) => assert.fail(JSON.stringify(result)))]);
    assert.match(await card.innerText(), /通过本机 Portal 读取这个网站的公开网页/);
    assert(await card.getByText(cloudLimit).isVisible());
    await card.locator('[data-approval-action=allow-options]').click();
    await card.locator('[data-approval-action=review-always]').click();
    await card.locator('[data-approval-action=always]').waitFor();
    assert(await card.getByText(cloudLimit).isVisible());
    await card.locator('[data-approval-action=back]').click();
    await card.locator('[data-approval-action=deny]').waitFor();
    assert.match(await card.innerText(), /https:\/\/review\.invalid/);
    assert.doesNotMatch(await card.innerText(), /\/first/);
    await card.locator('[data-approval-action=deny]').click();
    assert.match(JSON.stringify(await pending), /Website access declined/);
    await card.waitFor({state: 'hidden'});
    const repeated = await call('', 'portal_web_fetch', {url:'https://review.invalid/second'}, meta);
    assert.match(JSON.stringify(repeated), /Website access declined/);
    assert.equal(await card.count(), 0);
  });
  await chat.step(page, 'withdraw before approval', async (meta) => {
      const reply = call('', 'portal_pick_screenshot_file', { source: 'screenCapture' }, meta);
    const dialog = page.locator('#tool-approval-dialog[open]');
    await Promise.race([
      dialog.waitFor(),
      reply.then((result) => assert.fail(JSON.stringify(result))),
    ]);
    const disabled = await update(saved, false);
    await update(disabled, true);
    await dialog.locator('[data-approval-action=allow]').click();
    assert.equal((await reply).result.isError, true);
  });
  await chat.step(page, 'Retired tools', async (meta) => {
    for (const [tool, args] of [
      ['portal_clipboard', { action: 'copy', text: 'discard' }],
      ['portal_clipboard', { action: 'paste' }],
      ['portal_browser_selection', { origin: 'https://example.invalid' }],
    ]) {
      const reply = await call('', tool, args, meta);
      assert.match(JSON.stringify(reply), /Unknown tool/);
      assert.equal(await page.locator('#tool-approval-dialog[open]').count(), 0);
    }
  });
  const input = page.locator('#chat-frame #input');
  const draft = () => input.evaluate((el) => el.value ?? el.editor.getMarkdown());
  assert.equal(await draft(), '');
  assert.deepEqual(await clipboard(), { text: 'fixture', writes: [], reads: 0 });
  await page.evaluate(() => window.beings.copyText('manual copy'));
  assert.deepEqual(await clipboard(), { text: 'manual copy', writes: ['manual copy'], reads: 0 });
  assert((await list()).includes('portal_pick_calendar_file'));
  const name = 'picked.ics';
  const chosen = path.join(directory, name);
  await writeFile(
    chosen,
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nSUMMARY:Private calendar fixture\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
  );
  await application.evaluate(({ dialog }, file) => {
    globalThis.picks = [];
    dialog.showOpenDialog = async (_owner, options) => {
      globalThis.picks.push(options.filters[0].extensions);
      return globalThis.picks.length === 1
        ? { canceled: true, filePaths: [] }
        : { canceled: false, filePaths: [file] };
    };
  }, chosen);
  const pick = (ok, error) => review('portal_pick_calendar_file', { source: 'calendar' }, ok, error);
  assert.match(JSON.stringify(await pick(false, false)), /skipped/);
  assert.deepEqual(await application.evaluate(() => globalThis.picks), []);
  assert.match(JSON.stringify(await pick(true, false)), /skipped/);
  assert.equal(await page.locator('#pending-files .pending-file').count(), 0);
  const receipt = await pick(true, false);
  assert.deepEqual(await application.evaluate(() => globalThis.picks), [['ics'], ['ics']]);
  assert.doesNotMatch(JSON.stringify(receipt), /picked|Private calendar fixture|BEGIN:VEVENT/);
  await page.locator('#pending-files .pending-file-content[title^="picked.ics"]').waitFor();
  await input.click();
  await input.evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'manual paste');
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  assert.equal(await draft(), 'manual paste');
  assert.equal((await clipboard()).reads, 0);
  assert.equal(await page.locator('#tool-approval-dialog[open]').count(), 0);
  await page.screenshot({ path: 'test-results/system-draft.png' });
  const grantRequest = (permissionOnly, run) =>
    chat.step(page, permissionOnly ? '仅设置日历文件权限' : '加入手选的日历文件', async (meta) => {
      const result = call('', 'portal_pick_calendar_file', { source: 'calendar', permissionOnly }, meta);
      const dialog = page.locator('#tool-approval-dialog[open]');
      await Promise.race([
        dialog.waitFor(),
        result.then((reply) => assert.fail(JSON.stringify(reply))),
      ]);
      await run(dialog);
      return JSON.stringify(await result);
    });
  assert.deepEqual((await policy()).appGrants, []);
  await grantRequest(false, async (dialog) => {
    await dialog.locator('[data-approval-action=allow-options]').click();
    await dialog.getByRole('menuitem', { name: '始终允许' }).click();
    await dialog.getByRole('button', { name: '确认允许' }).waitFor();
    await dialog.screenshot({ path: 'test-results/system-grant-review.png' });
    assert.deepEqual((await policy()).appGrants, []);
    await dialog.getByRole('button', { name: /返回/ }).click();
    await dialog.getByRole('button', { name: '拒绝' }).click();
  });
  assert.deepEqual((await policy()).appGrants, []);
  const setOnly = await grantRequest(true, async (dialog) => {
    await dialog.getByRole('combobox').selectOption('deny');
    await dialog.getByRole('button', { name: '保存设置' }).click();
  });
  assert.match(setOnly, /Permission preference saved/);
  assert.equal((await policy()).appGrants[0].rule, 'deny');
  await chat.step(page, '已禁止日历文件', async (meta) => {
    const result = await call('', 'portal_pick_calendar_file', { source: 'calendar' }, meta);
    assert.match(JSON.stringify(result), /skipped/);
  });
  assert.equal(await application.evaluate(() => globalThis.picks.length), 2);
  await grantRequest(true, async (dialog) => {
    await dialog.getByRole('combobox').selectOption('ask');
    await dialog.getByRole('button', { name: '保存设置' }).click();
  });
  assert.deepEqual((await policy()).appGrants, []);
  const remember = () =>
    grantRequest(false, async (dialog) => {
      await dialog.locator('[data-approval-action=allow-options]').click();
      await dialog.getByRole('menuitem', { name: '始终允许' }).click();
      await dialog.getByRole('button', { name: '确认允许' }).click();
    });
  assert.match(await remember(), /Permission saved.*Added/);
  assert.equal(await application.evaluate(() => globalThis.picks.length), 3);
  const grants = (await policy()).appGrants;
  assert.equal(grants.length, 1);
  assert.equal(grants[0].rule, 'allow');
  assert.doesNotMatch(JSON.stringify(grants), /picked|Private calendar fixture|BEGIN:VEVENT/);
  await restart();
  assert.deepEqual((await policy()).appGrants, grants);
  await page.locator('#options-trigger').click();
  await clickWhenPointerReady(page, page.locator('#client-settings-button'));
  await page.locator('#settings-tab-permissions').click();
  const manage = panel.getByRole('button', { name: '日历管理权限' });
  await manage.waitFor();
  await change('日历');
  assert.equal(await manage.count(), 0);
  assert.deepEqual((await policy()).appGrants, grants);
  await change('日历');
  await manage.click();
  const grantPanel = panel
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: /日历 ·/ }) })
    .last();
  await grantPanel.getByRole('button', { name: '管理', exact: true }).click();
  await grantPanel.getByRole('combobox').selectOption('ask');
  await grantPanel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/system-grant-settings.png' });
  await grantPanel.getByRole('button', { name: '保存设置' }).click();
  await manage.waitFor({ state: 'hidden' });
  assert.deepEqual((await policy()).appGrants, []);
  await page.locator('#close-client-settings').click();
  const previousCount = await page.locator('#pending-files .pending-file').count();
  await application.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  });
  assert.match(await remember(), /Permission saved.*skipped/);
  assert.deepEqual((await policy()).appGrants, grants);
  assert.equal(await page.locator('#pending-files .pending-file').count(), previousCount);
  console.log(
    'PASS system permission only, review, cancellation, deny, restart, disable and removal',
  );
  const screenshot = path.join(directory, 'selected.png');
  await writeFile(screenshot, await page.locator('#pending-files').screenshot());
  await application.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, screenshot);
  const selected = await review('portal_pick_screenshot_file', { source: 'screenCapture' }, true, false);
  assert.doesNotMatch(JSON.stringify(selected), /selected.png|iVBOR/);
  await page.locator('#pending-files .pending-file-open[aria-label*="selected.png"]').waitFor();
  if (process.platform === 'win32') await verifyRecordings({ page, application, chat, call });
  console.log(
    'PASS device settings, restart, blocked website, revoked approval, manual copy/paste, calendar picker and retired tools',
  );
}
