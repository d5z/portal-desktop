// Real Work dispatch, Pi, engine, device policy and consent controller. Only
// the model, UI and device adapters are fixtures. Never capture the user's desktop.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function verifyDeviceTools({
  webRequests,
  dialogs,
  enableWeb,
  handlers,
  desktopPermissions,
  deviceActions,
  notices,
  setScene,
  submitted,
  steps,
  network,
  finish,
  root,
  requests,
  rpc,
  setHandler,
}) {
  const scene = 'subagent-test-scene';
  const drafts = [],
    prompts = [],
    receipts = [];
  const image = { name: 'fixture.png', mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) };
  const origin = 'https://example.org';
  const change = async (capability, enabled) => {
    const { scope, revision } = await handlers['beings:device-permissions']();
    await handlers['beings:change-device-permission'](scope, revision, {
      kind: 'switch',
      capability,
      enabled,
    });
  };
  const picked = path.join(root, 'selected.txt');
  await writeFile(picked, 'private-note-content');
  let switchScene = false;
  let accept = true,
    revoke = false;
  const run = deviceActions({
    ...desktopPermissions,
    appName: 'Fixture',
    async confirm(prompt) {
      prompts.push(prompt);
      if (!accept) return false;
      if (switchScene) setScene('other-scene');
      if (revoke) await change('microphone', false);
      if (prompt.native?.view.action === 'systemCopy') {
        const review = await prompt.native.step({ kind: 'review' }, () => {});
        assert.equal(review.state, 'review');
        const result = await prompt.native.step({ kind: 'confirm', token: review.token }, () => {});
        assert.equal(result.state, 'done');
        return true;
      }
      if (prompt.native) {
        const ready = await prompt.native.step({ kind: 'list' }, () => {});
        assert.equal(ready.state, 'ready');
        await prompt.native.step({ kind: 'apply', key: ready.targets[0].key }, () => {});
      }
      if (prompt.media) prompt.media.bytes = new Uint8Array([4, 5]);
      return true;
    },
    windows: {
      control: () => () => {},
      list: async (action) => ({
        labels: ['Screen'],
        run: async () => {
          if (action === 'clickEditor') return 'clicked';
          if (action === 'typeText') return 'inserted';
          if (action === 'pageDown') return 'scrolled';
          return image;
        },
      }),
    },
    pick: async () => picked,
    draft: async (_endpoint, source, content) => {
      assert.equal(source, scene);
      drafts.push(content);
    },
  });
  setHandler(async (request, signal) => {
    const result = await run(request, signal);
    receipts.push({ request, result });
    return result;
  });
  async function post(resource, body) {
    const response = await network.handle(
      new Request('beings://desktop/api/work/items' + resource, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': 'fixture', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    const text = await response.text();
    assert.ok(response.ok, text);
    return JSON.parse(text);
  }
  async function work(name, actions, request = '') {
    steps[name] = actions;
    const item = await post('', {
      title: ('CASE:' + name + ' ' + request).trim(),
      executor: 'internal',
    });
    const task = await post('/' + item.id + '/runs', {
      scene_id: scene,
      executor: 'internal',
      request_id: name,
    });
    const result = await finish(task);
    for (const notice of notices) {
      assert.equal(notice.id, task.task_id);
      assert.equal(notice.scene, scene);
      assert.equal(notice.kind, 'task');
    }
    assert.equal(result.status, 'done', JSON.stringify(result));
    const trace = await readFile(
      path.join(root, 'state', 'task-' + task.task_id + '.jsonl'),
      'utf8',
    );
    assert.doesNotMatch(trace, /private-note-content|fixture\.png/);
    const outcomes = trace
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((step) => step.kind === 'tool-result');
    assert.equal(outcomes.length, actions.length, trace.slice(-400));
    return outcomes;
  }
  const input = 'portal_input_control';
  const capture = ['portal_screen_capture', { action: 'captureDesktop' }];
  const record = ['portal_microphone', { source: 'microphone' }];
  const deviceNames = [
    input,
    capture[0],
    'portal_pick_notes_file',
    'portal_pick_screenshot_file',
    'portal_microphone',
    'portal_camera',
  ];
  const names = async () => (await rpc('tools/list', {})).tools.map((tool) => tool.name);
  assert(!(await names()).some((name) => deviceNames.includes(name)));
  await work('disabledBeforeDiscovery', [], 'portal_camera portal_microphone portal_camera');
  assert.deepEqual(
    notices.splice(0).map((row) => row.disabled),
    [['microphone', 'camera']],
  );
  assert.equal(prompts.length, 0);
  assert.equal(drafts.length, 0);
  await work('unrelatedDevice', [], 'camera.mjs');
  assert.equal(notices.length, 0);
  console.log('PASS disabled device guidance before any model call, no consent or draft');
  for (const key of ['notes', 'screenCapture', 'microphone', 'camera', 'inputControl'])
    await change(key, true);
  const main = await names();
  for (const retired of [
    'portal_clipboard',
    'portal_browser_selection',
    'portal_screenshot',
    'portal_desktop_action',
    'portal_record',
    'portal_system_file',
  ])
    assert(!main.includes(retired));
  const status = await rpc('tools/call', { name: 'portal_status', arguments: {} });
  const place = JSON.parse(status.content[0].text).portal.name;
  assert.equal(place, 'device-test-override');
  if (process.platform === 'win32') {
    const click = { action: 'clickEditor', xPercent: 50, yPercent: 20 };
    await change('inputControl', false);
    const blocked = await work('clickEditor', [capture, capture]);
    assert(
      blocked.every((step) => step.failed),
      JSON.stringify(blocked),
    );
    assert.deepEqual(
      notices.splice(0).map((row) => row.disabled),
      [['inputControl']],
    );
    const listed = requests.find((row) => row.case === 'clickEditor').tools;
    assert(!listed.includes(input) && listed.includes(capture[0]));
    await change('inputControl', true);
    assert.equal(prompts.length, 0);
    assert.equal(drafts.length, 0);
    const clickResult = await submitted(input, { ...click, place, text: '' });
    assert.match(clickResult.content[0].text, /Clicked once/);
    assert.equal(prompts.length, 1);
    assert.deepEqual(JSON.parse(receipts.at(-1).request.args).arguments, click);
    const operations = [click, { action: 'typeText', text: 'demo + 测试' }, { action: 'pageDown' }];
    const calls = operations.map((operation) => [input, { text: '', ...operation, place }]);
    const results = await work('deviceInputs', calls, 'portal_input_control');
    assert.equal(notices.length, 0);
    assert(
      results.every((step) => !step.failed),
      JSON.stringify(results),
    );
    assert.equal(prompts.length, 4);
    assert.deepEqual(
      receipts.slice(-3).map(({ request }) => JSON.parse(request.args).arguments),
      operations,
    );
    const beforeInvalid = receipts.length;
    const invalid = await work('deviceInvalid', [
      [input, { ...click, xPercent: null }],
      [input, { ...click, place: place + '-other' }],
      [input, { ...click, text: 'not a click' }],
    ]);
    assert(
      invalid.every((step) => step.failed),
      JSON.stringify(invalid),
    );
    for (const extra of [
      { place: place + '-other' },
      { text: 'extra' },
      { handle: 0 },
      { xPercent: 100 },
    ]) {
      const result = await submitted(input, { ...click, ...extra });
      assert(result.isError, JSON.stringify(result));
    }
    assert.equal(receipts.length, beforeInvalid);
    assert.equal(prompts.length, 4);
    console.log(
      'PASS normalized chat and Work input, invalid targets and conflicting inputs rejected before consent',
    );
    prompts.length = 0;
    for (const action of ['captureDesktop', 'captureRegion']) {
      const operation = [capture[0], { action }];
      const response = await submitted(...operation);
      assert(!response.isError, JSON.stringify(response));
      assert.deepEqual(drafts, [image]);
      assert.equal(prompts.length, 1);
      const [outcome] = await work('deviceCapture' + action, [operation]);
      assert.equal(outcome.failed, false, JSON.stringify(outcome));
      assert.deepEqual(drafts, [image, image]);
      assert.deepEqual(
        prompts.map((prompt) => prompt.native.view.action),
        [action, action],
      );
      assert.match(prompts.at(-1).message, /CASE:deviceCapture/);
      const previous = receipts.at(-1).request;
      await assert.rejects(run(previous, new AbortController().signal));
      assert.equal(prompts.length, 2);
      drafts.length = 0;
      prompts.length = 0;
    }
    console.log(
      'PASS chat and Work capture, one consent each, local draft only, expired task rejected',
    );
  }
  drafts.length = 0;
  const outcomes = await work('deviceSuite', [
    ['portal_microphone', { source: 'microphone', place }],
    ['portal_camera', { source: 'camera' }],
  ]);
  assert(
    outcomes.every((step) => !step.failed),
    JSON.stringify(outcomes),
  );
  assert.equal(drafts.length, 2);
  const advertised = requests.find((row) => row.case === 'deviceSuite').tools;
  for (const device of deviceNames)
    assert.equal(advertised.includes(device), main.includes(device), device);
  assert(!advertised.includes('portal_screenshot'));
  assert(!advertised.includes('portal_browser_selection'));
  assert(!advertised.includes('portal_clipboard'));
  console.log(
    'PASS device catalog parity, retired tools absent and draft-only microphone and camera',
  );
  const [file] = await work('deviceFile', [
    ['portal_pick_notes_file', { source: 'notes', place, permissionOnly: false }],
  ]);
  assert.equal(file.failed, false, JSON.stringify(file));
  assert.equal(Buffer.from(drafts.at(-1).bytes).toString(), 'private-note-content');
  const saved = await handlers['beings:device-permissions']();
  assert(saved.appGrants.some((g) => g.source === 'notes' && g.rule === 'allow'));
  assert(!('taskScenes' in saved));
  drafts.length = 0;
  switchScene = true;
  const [stale] = await work('deviceScene', [record]);
  assert(stale.failed);
  assert.equal(drafts.length, 0);
  setScene(scene);
  switchScene = false;
  console.log('PASS saved system app consent, selected copy and source scene switch');
  enableWeb();
  const setSite = async (rule, site = origin) => {
    const { scope, revision, sites } = await handlers['beings:device-permissions']();
    await handlers['beings:change-device-permission'](scope, revision, {
      kind: 'site',
      original: sites[site] ? site : undefined,
      origin: site,
      rule,
    });
  };
  const readSite = (...paths) => ['web_read', { urls: paths.map((page) => origin + page) }];
  const webCalls = () => webRequests.filter((row) => row.name === 'web_read').length;
  await setSite('ask');
  await work('websiteTask', [readSite('/a', '/b'), readSite('/c')]);
  assert.deepEqual(dialogs, [origin]);
  assert.equal(webCalls(), 2);
  await work('websiteAlways', [readSite('/d')]);
  assert.deepEqual(dialogs, [origin, origin]);
  assert.equal((await handlers['beings:device-permissions']()).sites[origin], 'allow');
  await work('websiteSaved', [readSite('/e')]);
  assert.equal(webCalls(), 4);
  await setSite('deny');
  const [denied] = await work('websiteBlocked', [readSite('/f')]);
  assert(denied.failed);
  const secondSite = 'https://docs.example:8443';
  await setSite('ask', secondSite);
  const [mixed] = await work('websiteMixed', [
    ['web_read', { urls: [secondSite + '/public', origin + '/blocked'] }],
  ]);
  assert(mixed.failed);
  assert.equal(webCalls(), 4);
  await work('websiteUnlisted', [
    ['web_read', { urls: ['https://docs.example/public', 'https://other.example.org/'] }],
  ]);
  assert.equal(webCalls(), 5);
  assert.deepEqual(dialogs, [origin, origin]);
  console.log(
    'PASS direct Home reads share a task approval, save website policy and stop before a blocked request',
  );
  const mode = await handlers['beings:access-mode']();
  await handlers['beings:change-access-mode'](mode.scope, mode.revision, true);
  accept = false;
  const before = prompts.length;
  const stopped = await work('deviceSkip', [
    record,
    record,
    ['portal_camera', { source: 'camera' }],
  ]);
  assert.deepEqual(
    stopped.map((step) => step.failed),
    [false, true, true],
  );
  assert.equal(prompts.length, before + 1);
  assert.equal(drafts.length, 0);
  accept = true;
  revoke = true;
  const [failed] = await work('deviceRevoke', [record]);
  assert(failed.failed, JSON.stringify(failed));
  assert.equal(prompts.length, before + 2);
  assert.equal(drafts.length, 0);
  await work('deviceDisabled', []);
  assert(
    !requests.find((row) => row.case === 'deviceDisabled').tools.includes('portal_microphone'),
  );
  console.log(
    'PASS full access still requires consent, no repeat after denial, revoked before use, disabled tool hidden',
  );
}
