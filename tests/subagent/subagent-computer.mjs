import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const tool = 'portal_computer';
const sourceScene = 'subagent-test-scene';
const fixtureApp = process.platform === 'darwin' ? 'com.apple.TextEdit' : 'notepad';
const observe = (app = fixtureApp) => ({ operation: 'computer.observe', input: { app } });
const click = (snapshot_id) => ({
  operation: 'computer.click',
  input: { snapshot_id, element: 1 },
});
const help = { operation: 'computer.observe.help' };
const screenshotRequest = (window_id) => ({
  operation: 'computer.observe',
  input: { app: fixtureApp, window_id, screenshot: true,
    ...(window_id !== 2 ? { screenshot_max_edge: 2048 } : {}) },
});
// Synthetic single-pixel images for testing Pi's tool image transport.
const screenshots = [
  {
    mimeType: 'image/jpeg',
    data: '/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=',
  },
  {
    mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  },
];
// A valid JPEG with comment segments exercises the high detail path above
// both the old Desktop envelope and Pi's usual per-image budget.
const jpeg = Buffer.from(screenshots[0].data, 'base64');
const comment = Buffer.alloc(60_000);
comment.writeUInt16BE(0xfffe);
comment.writeUInt16BE(comment.length - 2, 2);
const detailed = count => ({
  mimeType: 'image/jpeg',
  data: Buffer.concat([jpeg.subarray(0, 2), ...Array(count).fill(comment), jpeg.subarray(2)]).toString('base64'),
});
screenshots[0] = detailed(6);
screenshots.push(detailed(13), detailed(14));
const snapshot = {
  id: 'fixture-snapshot',
  window: { id: 1, title: 'Fixture editor' },
  app: { name: 'Fixture editor', pid: 1234 },
  elements: [{ index: 1, name: 'Test button', role: 'button' }],
};
const nextSnapshot = { ...snapshot, id: 'fixture-changed' };
const largeScreenshotSnapshot = {
  ...snapshot,
  offset: 0,
  nextOffset: 100,
  matchedCount: 140,
  truncated: true,
  elements: Array.from({ length: 100 }, (_, index) => ({
    index: index + 1,
    role: 'AXStaticText',
    name: `项目 ${index + 1}`,
    value: '多字节控件的可访问性文本完整保留。'.repeat(15),
  })),
};

function operationArguments(operation, input) {
  if (input.window_id) return { operation, input };
  const { screenshot, ...target } = input;
  return { operation, input: target };
}

export function computerModelStep(name, definitions, results, currentMessages) {
  if (
    ![
      'computerFlow',
      'computerDraftBatch',
      'computerExecutorSupervised',
      'computerSupervised',
      'computerTaskGrant',
      'computerDenied',
      'computerForeign',
      'computerCancelled',
      'computerReadonly',
      'computerScreenshot',
      'computerParallelScreenshot',
      'computerUnavailable',
      'autonomousComputer',
    ].includes(name)
  )
    return;

  const names = definitions.map((tool) => tool.function.name);
  assert.ok(!names.includes('portal_client') && !names.includes('portal_work'));
  if (name === 'computerUnavailable' || name === 'autonomousComputer') {
    assert.ok(
      !names.includes(tool),
      'A computer tool requires a compatible desktop and source scene',
    );
    return;
  }
  assert.ok(names.includes(tool), 'The current Pi task must discover the advertised tool');

  if (name === 'computerDraftBatch') {
    assert.match(definitions.find(item => item.function.name === tool).function.description, /draftStatus/);
    if (!results.length) return [tool, {
      operation: 'computer.batch', input: { steps: [
        { operation: 'observe', input: { app: fixtureApp, query: 'Recipient' } },
        { operation: 'observe', input: { query: 'Editor' } },
      ] },
    }];
    const result = JSON.parse(results.at(-1).content);
    if (results.length === 1) {
      assert.equal(result.steps[1].reusedSnapshot, true);
      assert.equal(result.steps[0].matches[0].name, 'Recipient');
      const [field] = result.snapshot.elements;
      assert.equal(field.name, 'Editor');
      assert.equal(field.value, '');
      return [tool, {
        operation: 'computer.batch', input: { snapshot_id: result.snapshot.id, steps: [
          { operation: 'focus', input: { element: field.index } },
          { operation: 'type', input: { text: 'Fixture draft', if_empty: true } },
        ] },
      }];
    }
    assert.equal(result.completed, true);
    assert.equal(result.action.draftStatus, 'verified');
    assert.equal(result.steps[1].draftStatus, 'verified');
    return;
  }

  if (name === 'computerParallelScreenshot') {
    // Pi appends the image after both text receipts. The final, unrelated
    // directory listing must not cause the preceding screenshot to shrink.
    if (!results.length) return [tool, screenshotRequest(4)];
    assert.equal(results.length, 2);
    assert.equal(JSON.parse(results[0].content).snapshot.window.id, 4);
    const image = currentMessages.at(-1).content.find(part => part.type === 'image_url');
    assert.ok(image?.image_url.url === 'data:image/jpeg;base64,' + screenshots[3].data,
      'Parallel tool results changed the detailed screenshot');
    return;
  }
  if (name === 'computerScreenshot') {
    if (!results.length) return [tool, screenshotRequest(1)];
    const content = results.at(-1).content;
    if (results.length === 1) {
      const bytes = Buffer.byteLength(JSON.stringify(content));
      assert.ok(
        bytes > 32 * 1024 && bytes < 120 * 1024,
        'Exercise text above the generic Pi budget',
      );
    }
    const toolResult = JSON.parse(content);
    assert.deepEqual(toolResult, {
      snapshot:
        results.length === 1
          ? largeScreenshotSnapshot
          : { ...snapshot, window: { ...snapshot.window, id: results.length } },
    });
    const images = currentMessages
      .flatMap(({ content }) => (Array.isArray(content) ? content : []))
      .filter((part) => part.type === 'image_url');
    // The two largest images combined would exceed the model request limit.
    // Older frames must make room without rescaling the latest target.
    const expected = screenshots.slice(results.length > 2 ? results.length - 1 : 0, results.length);
    assert.equal(images.length, expected.length);
    for (const [i, { mimeType, data }] of expected.entries()) {
      assert.ok(images[i].image_url.url === `data:${mimeType};base64,${data}`, 'Unexpected image resize or dropped frame');
    }
    if (results.length < screenshots.length) return [tool, screenshotRequest(results.length + 1)];
    return;
  }

  if (name === 'computerForeign') {
    if (!results.length) return [tool, click(nextSnapshot.id)];
    assert.match(results[0].content, /stale_snapshot/);
    return;
  }
  if (name === 'computerDenied' || name === 'computerCancelled') {
    if (!results.length)
      return [tool, observe(name === 'computerDenied' ? 'fixture-denied' : 'fixture-held')];
    assert.match(results[0].content, /approval_denied/);
    return;
  }

  if (!results.length) return [tool, help];
  const [{ toolExample }] = JSON.parse(results[0].content).actions;
  assert.deepEqual(toolExample, observe(), 'Help returns arguments that Pi can pass directly');
  if (results.length === 1) return [tool, toolExample];
  if (name === 'computerReadonly') {
    assert.match(results[1].content, /permission mode/i);
    return;
  }
  const observed = JSON.parse(results[1].content).snapshot;
  assert.deepEqual(observed, snapshot);
  if (results.length === 2) return [tool, click(observed.id)];
  assert.deepEqual(JSON.parse(results[2].content), { status: 'acted', snapshot: nextSnapshot });
}

export async function runComputerCases({
  ClientCommandServer,
  ClientCapabilityRuntime,
  PortalComputer,
  authorizeCapability,
  ToolApproval,
  registration,
  endpoint,
  start,
  run,
  spawnCase,
  finish,
  waitTasks,
  call,
  until,
  cases,
}) {
  const original = await readFile(registration);
  const executorSettings = path.join(path.dirname(registration), 'work-agent-connections.json');
  const observed = [];
  const approved = [];
  const scoped = [];
  const desktopSettings = { allowExec: true, permissionMode: 'full-access' };
  let superviseTask = false;
  let waiting = false;
  let discarded = false;
  let grantNextTask = false;
  const approval = new ToolApproval(
    () => desktopSettings.permissionMode,
    async ({
      tool: approvalTool,
      taskId,
      conversation,
      detail,
      signal,
      livePermissionMode,
      allowTurn,
    }) => {
      assert.equal(approvalTool, tool);
      assert.deepEqual(conversation, { endpoint, sceneId: sourceScene });
      assert.equal(livePermissionMode, true);
      const { operation, input } = JSON.parse(detail);
      approved.push({ taskId, ...operationArguments(operation, input) });
      if (grantNextTask) {
        grantNextTask = false;
        allowTurn();
      }
      if (input.app === 'fixture-denied') return false;
      if (input.app === 'fixture-held') {
        waiting = true;
        await new Promise((_, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              discarded = true;
              reject(signal.reason);
            },
            { once: true },
          );
        });
      }
      return true;
    },
    () => desktopSettings.allowExec,
    () => superviseTask,
  );
  const computer = new PortalComputer(
    {
      async call(operation, input) {
        observed.push(operationArguments(operation, input));
        if (operation === 'computer.observe' && input.query) {
          const recipient = input.query === 'Recipient';
          if (!recipient) assert.equal(input.filter_snapshot_id, snapshot.id);
          const row = recipient
            ? { index: 1, role: 'AXStaticText', name: 'Recipient' }
            : { index: 218, role: 'AXTextArea', name: 'Editor', value: '' };
          return { snapshot: { ...snapshot, elements: [row] } };
        }
        if (operation === 'computer.focus') return {
          snapshot: { ...nextSnapshot, focusedElementId: input.element },
          action: { verified: true },
        };
        if (operation === 'computer.type') {
          assert.equal(input.if_empty, true);
          assert.equal(input.snapshot_id, nextSnapshot.id);
          return { snapshot: { ...snapshot, id: 'written' }, action: { verified: true, draftStatus: 'verified' } };
        }
        if (operation !== 'computer.observe') return { status: 'acted', snapshot: nextSnapshot };
        if (!input.screenshot || !input.window_id) return { snapshot };
        return {
          snapshot:
            input.window_id === 1
              ? largeScreenshotSnapshot
              : { ...snapshot, window: { ...snapshot.window, id: input.window_id } },
          screenshot: screenshots[input.window_id - 1],
        };
      },
      close() {},
    },
    approval,
    ({ sceneId, taskId }) => sceneId === sourceScene && /^sub_[\w-]+$/.test(taskId),
    () => true,
  );
  const runtime = new ClientCapabilityRuntime([computer.capability()], async (context, plan) => {
    const { endpoint: callerEndpoint, caller, sceneId, taskId } = context;
    assert.equal(callerEndpoint, endpoint);
    assert.equal(caller, 'subagent');
    assert.equal(sceneId, sourceScene);
    assert.match(taskId, /^sub_[\w-]+$/);
    const decision = await authorizeCapability(context, plan, approval, desktopSettings);
    scoped.push({ taskId, operation: plan.operation, supervised: plan.supervised, decision });
    return decision;
  });
  const desktop = new ClientCommandServer(
    registration,
    () => endpoint,
    { 'home-web': async () => JSON.stringify({ scope: '', tools: [] }) },
    runtime,
  );

  await run('computerUnavailable');
  try {
    await desktop.start();
    const advertised = JSON.parse(await readFile(registration, 'utf8'));
    assert.equal(advertised.capabilityProtocol, 2);
    assert.equal(advertised.computerProtocol, 1);
    const supported = await run('computerFlow');
    assert.equal(supported.result_head, 'CASE_DONE:computerFlow');
    assert.deepEqual(
      approved,
      [],
      'Portal full access permits observation and clicking without a prompt',
    );
    assert.deepEqual(observed, [observe(), click(snapshot.id)]);
    assert.deepEqual(
      scoped.map(({ taskId, operation, supervised, decision }) => [
        taskId,
        operation,
        supervised,
        decision,
      ]),
      [observe(), click(snapshot.id)].map(({ operation }) => [
        supported.task_id,
        operation,
        false,
        'full-access',
      ]),
    );

    const foreign = await run('computerForeign');
    assert.equal(foreign.result_head, 'CASE_DONE:computerForeign');
    assert.equal(scoped.at(-1).taskId, foreign.task_id);
    assert.equal(approved.length, 0);
    assert.equal(observed.length, 2, 'Another task cannot reuse the previous snapshot');

    if (process.platform === 'darwin') {
      const before = scoped.length;
      const drafted = await run('computerDraftBatch');
      assert.equal(drafted.result_head, 'CASE_DONE:computerDraftBatch');
      assert.deepEqual(scoped.slice(before).map(item => item.operation), ['computer.batch', 'computer.batch']);
      assert.deepEqual(observed.slice(2).map(item => item.operation),
        ['computer.observe', 'computer.observe', 'computer.focus', 'computer.type']);
      const pictured = await run('computerScreenshot');
      assert.equal(pictured.result_head, 'CASE_DONE:computerScreenshot');
      assert.deepEqual(observed.slice(-screenshots.length), screenshots.map((_, i) => screenshotRequest(i + 1)));
      const parallel = await run('computerParallelScreenshot');
      assert.equal(parallel.result_head, 'CASE_DONE:computerParallelScreenshot');
      assert.equal(approved.length, 0);
    }
    const priorActions = observed.length;

    await writeFile(
      executorSettings,
      JSON.stringify({ disabled: [], permissions: { internal: 'supervised' } }),
    );
    superviseTask = true;
    const executor = await run('computerExecutorSupervised');
    assert.equal(executor.result_head, 'CASE_DONE:computerExecutorSupervised');
    assert.deepEqual(approved, []);
    assert.ok(scoped.slice(-2).every(({ decision }) => decision === 'full-access'));
    desktopSettings.permissionMode = 'supervised';
    await start('supervised');
    const restored = await run('computerExecutorSupervised');
    assert.deepEqual(approved, [
      { taskId: restored.task_id, ...observe() },
      { taskId: restored.task_id, ...click(snapshot.id) },
    ]);
    assert.ok(
      scoped.slice(-2).every(({ supervised, decision }) => supervised && decision === undefined),
    );
    await rm(executorSettings);
    superviseTask = false;

    const supervised = await run('computerSupervised');
    assert.equal(supervised.result_head, 'CASE_DONE:computerSupervised');
    assert.deepEqual(approved.slice(2), [
      { taskId: supervised.task_id, ...observe() },
      { taskId: supervised.task_id, ...click(snapshot.id) },
    ]);
    assert.equal(observed.length, priorActions + 6);

    grantNextTask = true;
    const granted = await run('computerTaskGrant');
    assert.equal(granted.result_head, 'CASE_DONE:computerTaskGrant');
    assert.deepEqual(approved.slice(4), [{ taskId: granted.task_id, ...observe() }]);
    assert.deepEqual(observed.slice(-2), [observe(), click(snapshot.id)]);
    const afterGrant = observed.length;

    const denied = await run('computerDenied');
    assert.equal(denied.result_head, 'CASE_DONE:computerDenied');
    assert.deepEqual(approved.at(-1), {
      taskId: denied.task_id,
      ...observe('fixture-denied'),
    });
    assert.equal(observed.length, afterGrant);

    const pending = await spawnCase('computerCancelled');
    await until(() => waiting);
    assert.deepEqual(approved.at(-1), {
      taskId: pending.task_id,
      ...observe('fixture-held'),
    });
    await call('portal_subagent_control', { action: 'cancel', task_id: pending.task_id });
    assert.equal((await finish(pending)).status, 'cancelled');
    await until(() => discarded);
    assert.equal(observed.length, afterGrant, 'A cancelled approval must never reach the driver');

    const autonomous = await spawnCase('autonomousComputer', {}, { scene_id: null }, null);
    assert.equal((await waitTasks([autonomous.task_id], 8000, null)).completed[0].status, 'done');
    const priorCalls = scoped.length;
    desktopSettings.permissionMode = 'full-access';
    await start('read-only');
    const readOnly = await run('computerReadonly');
    assert.equal(readOnly.result_head, 'CASE_DONE:computerReadonly');
    assert.equal(scoped.length, priorCalls);
    assert.equal(approved.length, 7, 'Read-only observation must never reach desktop approval');
    assert.equal(observed.length, afterGrant);
    cases.push({ name: 'subagent-computer-scope-and-cancellation', status: 'done' });
    console.log('PASS subagent portal_computer (real Portal/Pi, synthetic desktop and approvals)');
  } finally {
    await rm(executorSettings, { force: true });
    computer.close();
    await desktop.close();
    await writeFile(registration, original, { mode: 0o600 });
  }
}
