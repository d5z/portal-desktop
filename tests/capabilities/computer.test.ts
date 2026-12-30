import { afterEach, expect, it, vi } from 'vitest';
import { authorizeCapability } from '../../desktop/main/capabilities/policy';
import {
  ClientCapabilityRuntime,
  type InvocationContext,
} from '../../desktop/main/capabilities/runtime';
import { ToolApproval, type ApprovalPrompt } from '../../desktop/main/chat/tool-approval';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { PortalComputer } from '../../desktop/main/computer/capability';
import { ComputerPreview } from '../../desktop/main/computer/preview';
import { ComputerError, type ComputerDriver } from '../../desktop/main/computer/driver';
import { maxComputerImageBase64, maxComputerResponse } from '../../desktop/shared/capabilities/limits';
import type { PermissionMode } from '../../desktop/shared/security';

const context: InvocationContext = {
  caller: 'heart',
  endpoint: 'fixture',
  sceneId: 'desktop-main',
  generation: 1,
  signal: new AbortController().signal,
};
const subagent = { caller: 'subagent' as const, taskId: 'sub_123' };
const app = { app: 'Fixture' };
const click = { snapshot_id: '1', element: 7 };
function snapshot(id = '1') {
  return {
    id,
    app: { name: 'Fixture', pid: 12 },
    window: { id: 34, title: 'Draft' },
    elements: [
      { index: 7, role: 'Button', name: 'Continue', enabled: true, actions: [] },
      { index: 11, role: 'Button', name: 'Close', enabled: false, actions: [] },
    ],
  };
}

function setup(permissionMode: PermissionMode = 'supervised', portalSupervised = true) {
  const call = vi.fn<ComputerDriver['call']>(async (operation) =>
    operation === 'computer.status'
      ? { platform: 'fixture' }
      : { snapshot: snapshot(operation === 'computer.observe' ? '1' : '2') },
  );
  const close = vi.fn();
  const prompt = vi.fn(async (_input: ApprovalPrompt) => true);
  const settings = { allowExec: true, permissionMode };
  const superviseTask = vi.fn(() => false);
  const approvals = new ToolApproval(() => settings.permissionMode, prompt, () => settings.allowExec, superviseTask);
  const current = vi.fn(() => true);
  const publish = vi.fn<ConstructorParameters<typeof ComputerPreview>[0]>();
  const stopPreview = vi.fn();
  const reveal = vi.fn();
  const watch = vi.fn<ComputerDriver['watchWindow']>(() => ({ stop: stopPreview, reveal }));
  const preview = new ComputerPreview(publish, watch);
  const turn = vi.fn<() => AbortSignal | undefined>(() => undefined);
  const computer = new PortalComputer(
    { call, close },
    approvals,
    current,
    () => settings.allowExec,
    preview,
    { turn },
  );
  const runtime = new ClientCapabilityRuntime([computer.capability()], (request, plan) =>
    authorizeCapability(request, plan, approvals, settings),
  );
  const invoke = async (
    operation: string,
    input: Record<string, unknown> = {},
    source: Partial<InvocationContext> = {},
  ) =>
    JSON.parse(
      await runtime.invoke(
        {
          capability: 'computer',
          operation: 'computer.' + operation,
          input,
          allowExec: true,
          supervised: portalSupervised,
        },
        { ...context, ...source },
      ),
    );
  return {
    turn,
    superviseTask,
    call,
    close,
    computer,
    prompt,
    settings,
    current,
    runtime,
    invoke,
    preview,
    publish,
    watch,
    stopPreview,
    reveal,
  };
}

afterEach(() => vi.useRealTimers());

async function approveTurn(prompt: ApprovalPrompt) {
  expect(prompt.allowTurn).toBeTypeOf('function');
  prompt.allowTurn!();
  return true;
}

it('allows successive computer reads and actions only within the granted live turn', async () => {
  const { invoke, turn, prompt, settings, computer } = setup();
  const first = new AbortController();
  turn.mockReturnValue(first.signal);
  prompt.mockImplementationOnce(approveTurn);
  await invoke('observe', app);
  await invoke('click', click);
  await invoke('observe', { ...app, screenshot: true });
  expect(prompt).toHaveBeenCalledOnce();
  expect(settings.permissionMode).toBe('supervised');
  settings.allowExec = false;
  await expect(invoke('click', click)).rejects.toThrow();
  expect(prompt).toHaveBeenCalledOnce();
  first.abort();
  turn.mockReturnValue(new AbortController().signal);
  await invoke('observe', app);
  await invoke('observe', app);
  expect(prompt).toHaveBeenCalledTimes(3);
  computer.close();
});

it('never reuses a main turn grant across a caller, scene, generation or policy change', async () => {
  const { invoke, computer, prompt, turn } = setup();
  turn.mockReturnValue(new AbortController().signal);
  prompt.mockImplementation(approveTurn);
  await invoke('observe', app);
  await invoke('observe', app, subagent);
  await invoke('observe', app);
  expect(prompt).toHaveBeenCalledTimes(2);
  await invoke('observe', app, { sceneId: 'second' });
  await invoke('observe', app, { generation: 2 });
  await invoke('observe', app, { endpoint: 'other' });
  expect(prompt).toHaveBeenCalledTimes(5);
  computer.revokeApprovals();
  await invoke('observe', app, { endpoint: 'other' });
  expect(prompt).toHaveBeenCalledTimes(6);
  computer.close();
});

it.each([
  { choice: 'task', prompts: 1 },
  { choice: 'once', prompts: 2 },
])('respects the $choice decision when Pi lists apps after a failed window lookup', async ({ choice, prompts }) => {
  const { invoke, computer, prompt, call } = setup();
  if (choice === 'task') prompt.mockImplementationOnce(approveTurn);
  call.mockRejectedValueOnce(new ComputerError('app_not_found', 'missing', 'computer.windows'));
  await expect(invoke('windows', app, subagent)).rejects.toThrow('app_not_found');
  await invoke('apps', {}, subagent);
  expect(prompt).toHaveBeenCalledTimes(prompts);
  expect(prompt.mock.calls[0][0].message).toContain(app.app);
  expect(prompt.mock.calls[0][0].message).toMatch(/窗口和标题|windows and their titles/);
  if (choice === 'once') expect(prompt.mock.calls[1][0].message).toMatch(/正在运行的应用|apps are running/);
  for (const [request] of prompt.mock.calls) {
    expect(request.message).not.toContain('computer.');
    expect(JSON.parse(request.detail)).toMatchObject({ taskId: subagent.taskId });
  }
  expect(call).toHaveBeenCalledTimes(2);
  computer.close();
});

it.each([
  ['type', { text: 'Line one\nLine two' }],
  ['paste', { text: 'Draft '.repeat(500) }],
  ['set-value', { element: 7, value: 'New subject' }],
  ['set-value', { element: 7, value: '' }],
] as const)('previews the actual input for %s without changing the request', async (operation, args) => {
  const { invoke, computer, prompt, call } = setup();
  try {
    await invoke('observe', app, subagent);
    expect(prompt.mock.lastCall![0].preview).toBeUndefined();
    const input = { snapshot_id: '1', ...args, screenshot: false };
    await invoke(operation, input, subagent);
    const { preview, detail } = prompt.mock.lastCall![0];
    const content = 'text' in args ? args.text : args.value;
    if (content) expect(preview).toContain(content);
    else expect(preview).toMatch(/清空输入框内容|Clear this field/);
    expect(JSON.parse(detail).input).toEqual(input);
    expect(call.mock.lastCall![1]).toMatchObject(input);
  } finally {
    computer.close();
  }
});

it('normalizes CRLF only in the computer preview and still escapes standalone controls', async () => {
  const { invoke, computer, prompt, call } = setup();
  try {
    await invoke('observe', app, subagent);
    const text = 'One\r\nTwo\nThree\rFour\tFive\u202e';
    await invoke('paste', { snapshot_id: '1', text }, subagent);
    const { preview, detail } = prompt.mock.lastCall![0];
    expect(preview).toContain('One\nTwo\nThree\\u000dFour\tFive\\u202e');
    expect(JSON.parse(detail).input.text).toBe(text);
    expect(call.mock.lastCall![1].text).toBe(text);
    expect(prompt).toHaveBeenCalledTimes(2);
  } finally {
    computer.close();
  }
});

it('keeps process selectors in details and uses only the bound window for the summary', async () => {
  const { invoke, computer, prompt, call } = setup();
  try {
    await invoke('observe', app, subagent);
    await invoke('click', click, subagent);
    expect(prompt.mock.lastCall![0].message).toContain('Fixture · Draft');
    const target = { app: 'pid:12' };
    await invoke('windows', target, subagent);
    const single = prompt.mock.lastCall![0];
    expect(JSON.parse(single.detail).input).toEqual(target);
    expect(call.mock.lastCall![1]).toEqual(target);
    const other = { app: 'pid:3481' };
    await invoke('batch', { steps: [{ operation: 'observe', input: other }] }, subagent);
    const batch = prompt.mock.lastCall![0];
    expect(JSON.parse(batch.detail).input.steps[0].input).toEqual(other);
    expect(call.mock.lastCall![1]).toMatchObject(other);
    for (const { message } of [single, batch]) {
      expect(message).toMatch(/指定的本机应用|Selected local app/);
      expect(message).not.toMatch(/pid:|Fixture|Draft/);
    }
    expect(prompt).toHaveBeenCalledTimes(4);
    expect(call).toHaveBeenCalledTimes(4);
  } finally {
    computer.close();
  }
});

it.each([
  ['win32', 'PID:3481', true],
  ['win32', '3481', false],
  ['linux', 'Pid:612', true],
  ['linux', '612', true],
  ['linux', '612 Editor', false],
  ['darwin', 'PID:3481', false],
  ['darwin', '3481', false],
] as const)('summarizes %s app selector %s in single and batch approvals', async (platform, name, isPid) => {
  vi.stubGlobal('process', { ...process, platform });
  const { invoke, computer, prompt, call } = setup();
  try {
    const target = { app: name };
    await invoke('windows', target, subagent);
    await invoke('batch', { steps: [{ operation: 'observe', input: target }] }, subagent);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenCalledTimes(2);
    for (const [{ message, detail }] of prompt.mock.calls) {
      if (isPid) {
        expect(message).toMatch(/指定的本机应用|Selected local app/);
        expect(message).not.toContain(name);
      } else expect(message).toContain(name);
      const { input } = JSON.parse(detail);
      expect(input.steps?.[0].input ?? input).toEqual(target);
    }
    for (const [, input] of call.mock.calls) expect(input.app).toBe(name);
  } finally {
    vi.unstubAllGlobals();
    computer.close();
  }
});

it('isolates grants by Pi task and honors a stricter executor override', async () => {
  const { invoke, computer, prompt, superviseTask } = setup();
  prompt.mockImplementationOnce(approveTurn);
  await invoke('observe', app, subagent);
  await invoke('click', click, subagent);
  expect(prompt).toHaveBeenCalledOnce();
  await invoke('observe', app, { ...subagent, taskId: 'sub_another' });
  await invoke('observe', app);
  expect(prompt).toHaveBeenCalledTimes(3);
  expect(prompt.mock.lastCall![0].allowTurn).toBeUndefined();
  superviseTask.mockReturnValue(true);
  await invoke('observe', app, subagent);
  expect(prompt.mock.lastCall![0].allowTurn).toBeUndefined();
  await invoke('observe', app, subagent);
  expect(prompt).toHaveBeenCalledTimes(5);
  computer.close();
});

it('ends only the completed Pi task preview, snapshot and grant while the scene stays busy', async () => {
  const { invoke, computer, prompt, publish, preview, watch, stopPreview } = setup();
  prompt.mockImplementation(approveTurn);
  const other = { ...subagent, taskId: 'sub_other' };
  await invoke('observe', app, other);
  await invoke('observe', app, subagent);
  const frame = publish.mock.lastCall![0]!;
  preview.control(frame.id, 'watch');
  watch.mock.lastCall![2]('frame');
  computer.endTask('another-being', subagent.taskId);
  computer.endTask(context.endpoint, 'sub_unrelated');
  expect(stopPreview).not.toHaveBeenCalled();
  computer.endTask(context.endpoint, subagent.taskId);
  expect(stopPreview).toHaveBeenCalledOnce();
  watch.mock.lastCall![2]('late');
  expect(publish).toHaveBeenLastCalledWith(null);
  await expect(invoke('click', click, subagent)).rejects.toThrow('stale_snapshot');
  await invoke('observe', app, other);
  expect(prompt).toHaveBeenCalledTimes(2);
  await invoke('observe', app, subagent);
  expect(prompt).toHaveBeenCalledTimes(3);
  computer.close();
});

it('cancels an outstanding approval when its Pi task ends', async () => {
  const { invoke, computer, prompt, call } = setup();
  prompt.mockImplementationOnce(async ({ signal }) => {
    computer.endTask(context.endpoint, subagent.taskId);
    expect(signal.aborted).toBe(true);
    return true;
  });
  await expect(invoke('observe', app, subagent)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  computer.close();
});

it('does not dispatch an operation if its turn ended during the approval', async () => {
  const { invoke, turn, prompt, call, computer } = setup();
  const controller = new AbortController();
  turn.mockReturnValue(controller.signal);
  prompt.mockImplementationOnce(async (input) => {
    input.allowTurn!();
    controller.abort();
    return true;
  });
  await expect(invoke('observe', app)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  turn.mockReturnValue(undefined);
  await invoke('observe', app);
  expect(prompt).toHaveBeenCalledTimes(2);
  computer.close();
});

it('preserves a turn decision across snapshot expiry and a failed app lookup, but not lock or disconnect', async () => {
  vi.useFakeTimers();
  const { invoke, turn, prompt, call, computer } = setup();
  turn.mockReturnValue(new AbortController().signal);
  prompt.mockImplementationOnce(approveTurn);
  await invoke('observe', app);
  vi.advanceTimersByTime(121_000);
  call.mockRejectedValueOnce(new ComputerError('app_not_found', 'missing', 'computer.observe'));
  await expect(invoke('observe', app)).rejects.toThrow('app_not_found');
  await invoke('observe', app);
  expect(prompt).toHaveBeenCalledOnce();
  computer.close();
  await invoke('observe', app);
  expect(prompt).toHaveBeenCalledTimes(2);
  computer.close();
});

it('keeps the driver after a missed window lookup and never raises or replays an action', async () => {
  const { invoke, call, close, computer } = setup('full-access', false);
  await invoke('observe', app);
  call.mockRejectedValueOnce(new ComputerError('window_not_found', 'Opening', 'computer.observe'));
  await expect(invoke('observe', { app: 'Second' })).rejects.toThrow('window_not_found');
  expect(close).not.toHaveBeenCalled();
  expect(call.mock.calls.map(([operation]) => operation)).toEqual([
    'computer.observe',
    'computer.observe',
  ]);
  await invoke('click', click);
  expect(call).toHaveBeenCalledTimes(3);
  computer.close();
});

const screenshot = { mimeType: 'image/jpeg' as const, data: 'approved' };

it('only reveals the current live window on an explicit preview request', async () => {
  const { invoke, computer, preview, publish, watch, reveal } = setup();
  await invoke('observe', { ...app, screenshot: false });
  const { id } = publish.mock.lastCall![0]!;
  preview.control(id, 'watch');
  preview.control(id, 'reveal');
  watch.mock.lastCall![2]('jpeg');
  preview.control('another-preview', 'reveal');
  expect(reveal).not.toHaveBeenCalled();
  preview.control(id, 'reveal');
  expect(reveal).toHaveBeenCalledOnce();
  preview.control(id, 'dismiss');
  preview.control(id, 'reveal');
  expect(reveal).toHaveBeenCalledOnce();
  computer.close();
});

it('uses the native stream instead of the model screenshot, without changing model output or action snapshots', async () => {
  const { invoke, computer, preview, publish, call, watch, stopPreview, prompt } = setup();
  call.mockResolvedValueOnce({ snapshot: snapshot(), screenshot });
  const result = await invoke('observe', { ...app, screenshot: true });
  expect(prompt).toHaveBeenCalledOnce();
  expect(result.screenshot).toEqual(screenshot);
  const frame = publish.mock.calls[0][0]!;
  expect(frame).toMatchObject({
    endpoint: context.endpoint,
    sceneId: context.sceneId,
    live: false,
    image: '',
  });
  expect(watch).not.toHaveBeenCalled();
  preview.control('unrelated', 'watch');
  preview.control(frame.id, 'unsupported');
  expect(watch).not.toHaveBeenCalled();
  preview.control(frame.id, 'watch');
  preview.control(frame.id, 'watch');
  expect(watch).toHaveBeenCalledOnce();
  const [pid, windowId, send] = watch.mock.calls[0];
  expect([pid, windowId]).toEqual([12, 34]);
  send('local');
  expect(publish).toHaveBeenLastCalledWith({
    ...frame,
    live: true,
    image: 'data:image/jpeg;base64,local',
  });
  expect(JSON.stringify(result)).not.toContain('local');
  preview.control(frame.id, 'dismiss');
  expect(stopPreview).toHaveBeenCalledOnce();
  send('late');
  call.mockResolvedValueOnce({ snapshot: snapshot('2'), screenshot });
  await invoke('click', { ...click, screenshot: true });
  expect(publish).toHaveBeenCalledTimes(3);
  expect(publish).toHaveBeenLastCalledWith(null);
  expect(prompt).toHaveBeenCalledTimes(2);
  computer.close();
});

it('publishes a pointer on a still stream and drops stale markers after switching or dismissing', async () => {
  const { invoke, computer, preview, publish, watch, call } = setup();
  const start = async (id: number) => {
    call.mockResolvedValueOnce({
      snapshot: { ...snapshot(String(id)), window: { id, title: 'Target' } },
    });
    await invoke('observe', { ...app, window_id: id, screenshot: false });
    const frame = publish.mock.lastCall![0]!;
    preview.control(frame.id, 'watch');
    return watch.mock.lastCall!;
  };
  const first = await start(34);
  const pointer = { x: 0.4, y: 0.6, kind: 'click' as const, seq: 1 };
  first[4](pointer);
  expect(publish.mock.lastCall![0]?.pointer).toBeUndefined();
  first[2]('jpeg');
  expect(publish.mock.lastCall![0]).toMatchObject({ pointer, live: true });
  first[4]({ ...pointer, seq: 2 });
  expect(publish.mock.lastCall![0]).toMatchObject({
    pointer: { seq: 2 },
    image: 'data:image/jpeg;base64,jpeg',
  });
  const next = await start(35);
  next[2]('next');
  first[4](pointer);
  expect(publish.mock.lastCall![0]?.pointer).toBeUndefined();
  preview.control(publish.mock.lastCall![0]!.id, 'dismiss');
  next[4](pointer);
  expect(publish.mock.lastCall![0]).toBeNull();
  computer.close();
});

it('keeps a local stream across controls-only steps and stops on owner change or turn end', async () => {
  vi.useFakeTimers();
  const { invoke, computer, preview, publish, call, watch, stopPreview, turn } = setup(
    'full-access',
    false,
  );
  const controller = new AbortController();
  turn.mockReturnValue(controller.signal);
  const start = async (source = {}) => {
    call.mockResolvedValueOnce({ snapshot: snapshot() });
    const result = await invoke('observe', { ...app, screenshot: false }, source);
    expect(result.screenshot).toBeUndefined();
    const frame = publish.mock.lastCall![0]!;
    preview.control(frame.id, 'watch');
    watch.mock.lastCall![2]('local');
    return frame.id;
  };
  const first = await start();
  const second = await start(subagent);
  expect(second).not.toBe(first);
  expect(stopPreview).toHaveBeenCalledOnce();
  preview.control(first, 'end');
  watch.mock.calls[0][2]('stale');
  watch.mock.calls[0][3]();
  expect(publish.mock.lastCall![0]?.id).toBe(second);
  vi.advanceTimersByTime(130_000);
  expect(stopPreview).toHaveBeenCalledOnce();
  preview.control(second, 'end');
  expect(publish).toHaveBeenLastCalledWith(null);
  expect(stopPreview).toHaveBeenCalledTimes(2);
  const third = await start();
  await invoke('observe', { ...app, screenshot: false });
  await invoke('click', { ...click, screenshot: false });
  expect(publish.mock.lastCall![0]?.id).toBe(third);
  expect(watch).toHaveBeenCalledTimes(3);
  controller.abort();
  expect(stopPreview).toHaveBeenCalledTimes(3);
  expect(publish).toHaveBeenLastCalledWith(null);
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'starts sharing on launch and switches only to a verified target window',
  async () => {
    const { invoke, computer, preview, publish, call, watch, stopPreview, prompt } = setup();
    call.mockResolvedValueOnce({ app: snapshot().app, previewWindowId: 34, launched: true });
    const result = await invoke('launch', { ...app, activate: true });
    expect(result).not.toHaveProperty('previewWindowId');
    expect(prompt.mock.calls[0][0].message).toMatch(/实时预览|live/i);
    const initial = publish.mock.lastCall![0]!;
    preview.control(initial.id, 'watch');
    watch.mock.lastCall![2]('native');
    await invoke('observe', { ...app, screenshot: false });
    expect(publish.mock.lastCall![0]?.id).toBe(initial.id);
    const other = { ...snapshot('2'), window: { id: 42, title: 'Other' } };
    call.mockResolvedValueOnce({ snapshot: other });
    await invoke('observe', { ...app, window_id: 42, screenshot: false });
    const second = publish.mock.lastCall![0]!;
    expect(second.id).not.toBe(initial.id);
    expect(stopPreview).toHaveBeenCalledOnce();
    preview.control(second.id, 'watch');
    expect(watch.mock.lastCall!.slice(0, 2)).toEqual([12, 42]);
    watch.mock.calls[0][2]('late');
    expect(publish.mock.lastCall![0]).toEqual(second);
    watch.mock.lastCall![3](true);
    await invoke('observe', { ...app, screenshot: false });
    expect(publish.mock.lastCall![0]).toBeNull();
    computer.close();
  },
);

it('reports a failed native stream without substituting a model screenshot', async () => {
  const { invoke, computer, preview, publish, call, watch } = setup();
  call.mockResolvedValueOnce({ snapshot: snapshot(), screenshot });
  await invoke('observe', { ...app, screenshot: true });
  const frame = publish.mock.lastCall![0]!;
  preview.control(frame.id, 'watch');
  watch.mock.lastCall![3]();
  expect(publish.mock.lastCall![0]).toMatchObject({ image: '', unavailable: true, live: false });
  computer.close();
});

it('never starts a preview on denial or after the owner changes while capturing', async () => {
  const { invoke, computer, publish, prompt, call, current } = setup();
  prompt.mockResolvedValueOnce(false);
  await expect(invoke('observe', { ...app, screenshot: true })).rejects.toThrow('approval_denied');
  call.mockImplementationOnce(async () => {
    current.mockReturnValue(false);
    return { snapshot: snapshot(), screenshot };
  });
  await expect(invoke('observe', { ...app, screenshot: true })).rejects.toThrow('inactive_scene');
  expect(publish).not.toHaveBeenCalled();
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'publishes the complete macOS action catalog to both callers',
  async () => {
    const { invoke, computer } = setup();
    const names = [
      'status',
      'permissions',
      'apps',
      'launch',
      'windows',
      'observe',
      'wait',
      'click',
      'action',
      'set-value',
      'type',
      'key',
      'hotkey',
      'paste',
      'scroll',
      'drag',
      'focus',
      'screenshot',
    ];
    for (const source of [{}, subagent]) {
      for (const name of names) {
        const [method] = (await invoke(name + '.help', {}, source)).actions;
        expect(method.operation).toBe('computer.' + name);
        expect(method.inputSchema.additionalProperties).toBe(false);
      }
    }
    await invoke('observe', app);
    await invoke('key', { snapshot_id: '1', key: '+' });
    computer.close();
  },
);

it('publishes client-owned schemas, rejects forged fields, and checks status without user interaction', async () => {
  const { invoke, prompt, call, runtime, computer } = setup();
  for (const who of [context, { ...context, ...subagent }]) {
    const catalog = JSON.parse(await runtime.invoke({ allowExec: false, supervised: true }, who));
    expect(catalog.tools.computer).toBe('portal_computer');
    const help = (await invoke('observe.help', {}, who)).actions[0];
    expect(help.inputSchema.properties.offset.minimum).toBe(0);
    expect(help.toolExample.input.app).toBeTruthy();
    await expect(invoke('observe', {}, who)).rejects.toThrow('invalid_parameter');
  }
  for (const bad of [
    { ...app, taskId: 'sub_fake' },
    { ...app, sceneId: 'other' },
    { app: '../binary' },
    { app: 'a\\b' },
    { app: 'a\nb' },
    { ...app, window_id: 0 },
  ])
    await expect(invoke('observe', bad)).rejects.toThrow('invalid_parameter');
  await expect(invoke('click', { ...click, x: 1, y: 2 })).rejects.toThrow('invalid_parameter');
  await expect(invoke('click', { snapshot_id: '1', x: 1 })).rejects.toThrow('invalid_parameter');
  await expect(invoke('key', { snapshot_id: '1', key: 'cmd+v' })).rejects.toThrow();
  await expect(invoke('apps', {}, { caller: 'subagent' })).rejects.toThrow('invalid_caller');
  await expect(invoke('apps', {}, { sceneId: undefined })).rejects.toThrow('inactive_scene');
  expect(call).not.toHaveBeenCalled();
  expect(await invoke('status')).toEqual({ platform: 'fixture' });
  expect(prompt).not.toHaveBeenCalled();
  computer.close();
});

it.each([{}, subagent])('follows the effective permission on each call for %o', async (source) => {
  const { invoke, prompt, settings, computer, call } = setup('full-access', false);
  await invoke('observe', app, source);
  await invoke('click', click, source);
  expect(prompt).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(2);
  settings.allowExec = false;
  await expect(invoke('click', { ...click, snapshot_id: '2' }, source)).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(2);
  settings.allowExec = true;
  settings.permissionMode = 'supervised';
  await invoke('observe', app, source);
  expect(prompt).toHaveBeenCalledOnce();
  expect(prompt.mock.calls[0][0].livePermissionMode).toBe(true);
  computer.close();
});

it('releases a pending Pi card on full access without granting future task access', async () => {
  const { invoke, prompt, settings, computer, superviseTask, call } = setup();
  const dialogs = new ApprovalDialogs(() => {});
  superviseTask.mockReturnValue(true);
  prompt.mockImplementationOnce((request) => dialogs.request(request));
  const waiting = invoke('windows', app, subagent);
  await vi.waitFor(() => expect(dialogs.current()?.taskId).toBe(subagent.taskId));
  expect(dialogs.current()?.canAllowTurn).toBeUndefined();
  settings.permissionMode = 'full-access';
  computer.revokeApprovals();
  dialogs.renewScope(true);
  await waiting;
  expect(dialogs.current()).toBeNull();
  await invoke('apps', {}, subagent);
  await invoke('apps');
  expect(prompt).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledTimes(3);
  settings.permissionMode = 'supervised';
  computer.revokeApprovals();
  await invoke('apps', {}, subagent);
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(prompt.mock.lastCall![0].allowTurn).toBeUndefined();
  computer.close();
});

it('uses the current Portal mode for all callers even if the transport still reports its startup mode', async () => {
  const { invoke, prompt, settings, computer } = setup('full-access', true);
  await invoke('observe', app);
  await invoke('observe', app, subagent);
  expect(prompt).not.toHaveBeenCalled();
  settings.allowExec = false;
  await expect(invoke('click', click)).rejects.toThrow('命令执行已关闭');
  settings.permissionMode = 'supervised';
  await invoke('observe', app);
  expect(prompt).toHaveBeenCalledOnce();
  computer.close();
});

it('uses full desktop access for internal Pi without trusting submitted access flags', async () => {
  const { invoke, prompt, call, superviseTask } = setup('full-access', false);
  superviseTask.mockReturnValue(true);
  await invoke('observe',app,subagent);
  expect(prompt).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalled();
  await expect(invoke('observe', { ...app, fullAccess: true }, subagent)).rejects.toThrow(
    'invalid_parameter',
  );
});

it('requires one supervised approval per operation, binds the caller, and consumes the old snapshot', async () => {
  const { call, prompt, invoke, computer } = setup();
  await invoke('observe', app, subagent);
  expect(prompt.mock.calls[0][0]).toMatchObject({
    tool: 'portal_computer',
    taskId: 'sub_123',
    conversation: { endpoint: 'fixture', sceneId: 'desktop-main' },
  });
  for (const other of [
    {},
    { ...subagent, taskId: 'sub_124' },
    { ...subagent, sceneId: 'other' },
    { ...subagent, endpoint: 'another' },
    { ...subagent, generation: 2 },
  ])
    await expect(invoke('click', click, other)).rejects.toThrow('stale_snapshot');
  await expect(invoke('click', { ...click, element: 11 }, subagent)).rejects.toThrow(
    'element_disabled',
  );
  await expect(invoke('click', { ...click, element: 1 }, subagent)).rejects.toThrow(
    'stale_snapshot',
  );
  expect(await invoke('click', { ...click, changes_only: true }, subagent)).toMatchObject({
    snapshot: { treeDiff: true, elements: [], id: '2' },
  });
  expect(JSON.parse(prompt.mock.calls[1][0].detail)).toMatchObject({
    app: { pid: 12 },
    window: { id: 34 },
    control: { name: 'Continue' },
  });
  await expect(invoke('click', click, subagent)).rejects.toThrow('stale_snapshot');
  expect(call).toHaveBeenCalledTimes(2);
  expect(prompt).toHaveBeenCalledTimes(2);
  computer.close();
});

it('does not execute after approval is rejected or the execution setting changes', async () => {
  const { call, prompt, invoke, settings } = setup();
  prompt.mockResolvedValueOnce(false);
  await expect(invoke('observe', app)).rejects.toThrow('approval_denied');
  expect(call).not.toHaveBeenCalled();
  await invoke('observe', app);
  settings.allowExec = false;
  await expect(invoke('click', click)).rejects.toThrow();
  settings.allowExec = true;
  prompt.mockImplementationOnce(async () => {
    settings.allowExec = false;
    return true;
  });
  await expect(invoke('click', click)).rejects.toThrow('execution_disabled');
  expect(call).toHaveBeenCalledTimes(1);
  expect(prompt).toHaveBeenCalledTimes(3);
});

it('does not replay uncertain input and refuses results from another window', async () => {
  const { call, invoke } = setup();
  await invoke('observe', app);
  call.mockRejectedValueOnce(new Error('action_unconfirmed'));
  await expect(invoke('click', click)).rejects.toThrow('action_unconfirmed');
  await expect(invoke('click', click)).rejects.toThrow('stale_snapshot');
  expect(call).toHaveBeenCalledTimes(2);
  await invoke('observe', app);
  call.mockResolvedValueOnce({
    snapshot: { ...snapshot('2'), window: { id: 898, title: 'Elsewhere' } },
  });
  await expect(invoke('click', click)).rejects.toThrow('window_changed');
  await expect(invoke('click', { ...click, snapshot_id: '2' })).rejects.toThrow('stale_snapshot');
});

it('expires references and cancels pending approval on a session change', async () => {
  vi.useFakeTimers();
  const { invoke, close, call, prompt, computer } = setup();
  await invoke('observe', app);
  await vi.advanceTimersByTimeAsync(120000);
  expect(close).toHaveBeenCalledOnce();
  await expect(invoke('click', click)).rejects.toThrow('stale_snapshot');
  let ready!: () => void;
  const pending = new Promise<void>((resolve) => {
    ready = resolve;
  });
  prompt.mockImplementationOnce(
    async ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(true), { once: true });
        ready();
      }),
  );
  const reading = invoke('observe', app);
  await pending;
  await expect(invoke('apps', {}, subagent)).rejects.toThrow('computer_busy');
  computer.close();
  await expect(reading).rejects.toThrow();
  expect(call).toHaveBeenCalledOnce();
});

it('filters the requested window without renumbering hidden controls', async () => {
  const { invoke, computer } = setup();
  const result = await invoke('observe', { ...app, query: 'cont', max_elements: 1 });
  expect(result.snapshot.elements.map((item: { index: number }) => item.index)).toEqual([7]);
  await expect(invoke('click', { ...click, element: 11 })).rejects.toThrow('stale_snapshot');
  computer.close();
});

it('waits on read operations only, keeps the same target, and returns the matching controls', async () => {
  const { call, invoke, computer, prompt } = setup();
  const blocked = snapshot();
  blocked.elements[0].enabled = false;
  call.mockRejectedValueOnce(new ComputerError('app_not_found', 'Starting', 'computer.observe'));
  call.mockRejectedValueOnce(new ComputerError('window_not_found', 'Opening', 'computer.observe'));
  call.mockResolvedValueOnce({ snapshot: blocked });
  const result = await invoke('wait', { ...app, condition: 'enabled', query: 'CONTINUE' });
  expect(call).toHaveBeenCalledTimes(4);
  expect(call).toHaveBeenLastCalledWith(
    'computer.observe',
    { app: 'pid:12', window_id: 34, query: 'CONTINUE', screenshot: false },
    expect.any(AbortSignal),
  );
  expect(result.snapshot.elements).toEqual([snapshot().elements[0]]);
  expect(prompt).toHaveBeenCalledOnce();
  call.mockResolvedValueOnce({
    windows: [
      { id: 4, title: 'Draft' },
      { id: 5, title: 'Save As' },
    ],
  });
  expect(await invoke('wait', { ...app, condition: 'window-title', query: 'save' })).toEqual({
    windows: [{ id: 5, title: 'Save As' }],
    wait: { kind: 'window-title', value: 'save', elapsedMs: expect.any(Number) },
  });
  await expect(
    invoke('wait', { ...app, query: 'missing', condition: 'text', timeout_ms: 100 }),
  ).rejects.toThrow('wait_timeout');
  computer.close();
});

it('routes the screenshot command to a single window and states the image in the approval', async () => {
  const { invoke, call, prompt, computer } = setup();
  const target = { ...app, window_id: 34 };
  call.mockResolvedValueOnce({
    snapshot: snapshot(),
    screenshot: { mimeType: 'image/jpeg', data: '/9j/2Q==' },
  });
  await invoke('screenshot', target, subagent);
  expect(call).toHaveBeenCalledWith(
    'computer.observe',
    { ...target, screenshot: true },
    expect.any(AbortSignal),
  );
  expect(prompt).toHaveBeenCalledOnce();
  expect(prompt.mock.calls[0][0].message).not.toContain('computer.screenshot');
  expect(JSON.parse(prompt.mock.calls[0][0].detail).operation).toBe('computer.screenshot');
  expect(prompt.mock.calls[0][0].message).toMatch(/截图|screenshot/);
  await invoke('observe', { ...target, screenshot: false });
  expect(prompt.mock.calls[1][0].message).not.toMatch(/截图|screenshot/);
  call.mockResolvedValueOnce({
    snapshot: snapshot(),
    screenshotStatus: { state: 'failed', message: 'Missing recording permission' },
  });
  await expect(invoke('screenshot', target)).rejects.toThrow(
    /screenshot_unavailable.*Missing recording permission/,
  );
  computer.close();
});

it('waits for matches on later pages to be enabled too', async () => {
  const { call, invoke, computer } = setup();
  const page = {
    ...snapshot(),
    elements: snapshot().elements.slice(0, 1),
    matchedCount: 2,
    nextOffset: 1,
  };
  call.mockResolvedValueOnce({ snapshot: { ...page, allMatchesEnabled: false } });
  call.mockResolvedValueOnce({ snapshot: { ...page, allMatchesEnabled: true } });
  await invoke('wait', { ...app, condition: 'enabled', query: 'Button' });
  expect(call).toHaveBeenCalledTimes(2);
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'keeps the action and image in one approval, and rechecks subtree indexes',
  async () => {
    const { invoke, call, prompt, computer } = setup();
    await invoke('observe', app);
    expect(call.mock.calls[0][1]).toMatchObject({ screenshot: true });
    await expect(invoke('observe', { ...click, app: 'Another' })).rejects.toThrow(
      'invalid_parameter',
    );
    await expect(invoke('observe', { ...click, element: 37 })).rejects.toThrow('stale_snapshot');
    await expect(invoke('observe', click, subagent)).rejects.toThrow('stale_snapshot');
    call.mockResolvedValueOnce({ snapshot: { ...snapshot(), rootElement: 7 } });
    await invoke('observe', click);
    await invoke('click', click);
    expect(prompt).toHaveBeenCalledTimes(3);
    expect(prompt.mock.calls[2][0].message).toMatch(/截图|screenshot/);
    expect(call.mock.calls[2][1]).toMatchObject({ screenshot: true });
    computer.close();
  },
);

it('refreshes an expired target without replaying an action or restarting a working driver', async () => {
  const { invoke, call, close, computer } = setup('full-access', false);
  await invoke('observe', app);
  call.mockRejectedValueOnce(new ComputerError('focus_changed', 'Focus moved', 'computer.click'));
  await expect(invoke('click', click)).rejects.toThrow('focus_changed');
  await expect(invoke('click', click)).rejects.toThrow('stale_snapshot');
  expect(close).not.toHaveBeenCalled();
  await invoke('observe', app);
  expect(call.mock.calls.map(([operation]) => operation)).toEqual([
    'computer.observe',
    'computer.click',
    'computer.observe',
  ]);
  computer.close();
});

it('keeps a UTF-8 page and its continuation valid when bundled with a screenshot', async () => {
  const { call, invoke, computer } = setup('full-access', false);
  const elements = Array.from({ length: 200 }, (_, index) => ({
    index: index + 1,
    role: 'Button',
    name: '会议草稿'.repeat(40),
    value: '现场记录'.repeat(100),
  }));
  call.mockResolvedValueOnce({
    snapshot: { ...snapshot(), offset: 300, matchedCount: 1000, elements },
    screenshot: { mimeType: 'image/jpeg', data: 'A'.repeat(180000) },
  });
  const page = await invoke('screenshot', { ...app, window_id: 34, offset: 300 }, subagent);
  const count = page.snapshot.elements.length;
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(200);
  expect(page.snapshot.nextOffset).toBe(300 + count);
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(256000);
  expect(
    Buffer.byteLength(JSON.stringify(JSON.stringify({ ...page, screenshot: undefined }))),
  ).toBeLessThanOrEqual(120 * 1024);
  await expect(
    invoke('drag', { snapshot_id: '1', from_element: 1, to_element: count + 1 }, subagent),
  ).rejects.toThrow('stale_snapshot');
  await invoke('drag', { snapshot_id: '1', from_element: 1, to_element: count }, subagent);
  computer.close();
});

it('checks system shortcut aliases before prompting or dispatching', async () => {
  const { call, invoke, prompt, computer } = setup();
  const target = { snapshot_id: '1', foreground: process.platform !== 'darwin' };
  const blocked =
    process.platform === 'darwin'
      ? ['CmdOrCtrl+Q', 'Meta+Shift+Delete', 'command+option+esc', 'Control+Shift+super+Q']
      : process.platform === 'win32'
        ? ['ALT+F4', 'Control+Shift+Esc', 'Win+L']
        : ['cmdorctrl+q', 'alt+F4', 'ctrl+alt+Backspace'];
  await invoke('observe', app);
  for (const key of blocked) {
    await expect(invoke('hotkey', { ...target, key })).rejects.toThrow(
      'system_shortcut_blocked',
    );
  }
  expect(prompt).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledOnce();
  await invoke('hotkey', { ...target, key: 'CmdOrCtrl+A' });
  await invoke('hotkey', { ...target, snapshot_id: '2', key: blocked[0], allow_system_shortcut: true });
  expect(prompt.mock.calls[2][0].message).toMatch(/系统快捷键|system shortcut/);
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'checks execution permission when an observation restores a window',
  async () => {
    const { invoke, settings, call, computer } = setup();
    settings.allowExec = false;
    for (const operation of ['observe', 'screenshot']) {
      await expect(invoke(operation, { ...app, foreground: true })).rejects.toThrow();
    }
    expect(call).not.toHaveBeenCalled();
    await invoke('observe', { ...app, foreground: false });
    expect(call).toHaveBeenCalledOnce();
    computer.close();
  },
);

it.skipIf(process.platform !== 'darwin')(
  'binds concurrent window references and their expiry to the original task',
  async () => {
    vi.useFakeTimers();
    const { invoke, call, computer } = setup('full-access', false);
    await invoke('observe', app);
    await vi.advanceTimersByTimeAsync(60000);
    const second = { ...snapshot('other'), window: { id: 35, title: 'Other' } };
    call.mockResolvedValueOnce({ snapshot: second });
    await invoke('observe', { ...app, window_id: 35 }, subagent);
    await expect(invoke('click', click, subagent)).rejects.toThrow('stale_snapshot');
    await invoke('click', click);
    await vi.advanceTimersByTimeAsync(59000);
    await invoke('status');
    await vi.advanceTimersByTimeAsync(2000);
    await expect(invoke('click', { ...click, snapshot_id: '1' })).rejects.toThrow('stale_snapshot');
    call.mockResolvedValueOnce({ snapshot: { ...second, id: '3' } });
    await invoke('click', { ...click, snapshot_id: 'other' }, subagent);
    computer.close();
  },
);

it.skipIf(process.platform !== 'darwin')(
  'accepts ancestor IDs for subtree reads only',
  async () => {
    const { invoke, call, computer } = setup();
    call.mockResolvedValueOnce({
      snapshot: {
        ...snapshot(),
        elements: [
          { ...snapshot().elements[0], parent: 31, ancestors: [{ index: 30, name: 'Section' }] },
        ],
      },
    });
    await invoke('observe', { ...app, query: 'Continue' });
    await expect(invoke('click', { ...click, element: 30 })).rejects.toThrow('stale_snapshot');
    call.mockResolvedValueOnce({ snapshot: { ...snapshot(), rootElement: 30 } });
    await invoke('observe', { ...click, element: 30 });
    computer.close();
  },
);

it('issues diffs for safe removals but returns full rows when controls move', async () => {
  const { invoke, call, computer } = setup();
  await invoke('observe', app);
  call.mockResolvedValueOnce({
    action: { path: 'synthetic' },
    snapshot: { ...snapshot('2'), elements: snapshot().elements.slice(0, 1) },
  });
  const diff = await invoke('click', click);
  expect(diff.snapshot).toMatchObject({
    baseSnapshotId: '1',
    treeDiff: true,
    removed: 1,
    removedIndexes: [11],
    elements: [],
  });
  expect(diff.action.verification.reason).toBe('synthetic_input');
  call.mockResolvedValueOnce({
    action: { path: 'accessibility' },
    snapshot: { ...snapshot('3'), elements: [{ ...snapshot().elements[0], parent: 27 }] },
  });
  const moved = await invoke('click', { ...click, snapshot_id: '2' });
  expect(moved.snapshot.treeDiff).toBeUndefined();
  expect(moved.snapshot.elements[0].parent).toBe(27);
  computer.close();
});

it('surfaces a contradicted long write as a failure without retrying it', async () => {
  const { invoke, call } = setup('full-access', false);
  await invoke('observe', app);
  call.mockResolvedValueOnce({
    action: { verification: { state: 'unverified', reason: 'value_mismatch' } },
    snapshot: snapshot('2'),
  });
  await expect(invoke('set-value', { ...click, value: '正文'.repeat(2400) })).rejects.toThrow(
    'verification_failed',
  );
  expect(call).toHaveBeenCalledTimes(2);
});

it('rejects a provider returning the whole window for an explicit subtree', async () => {
  const { invoke, call, computer } = setup('full-access', false);
  await invoke('observe', app);
  await expect(invoke('observe', click)).rejects.toThrow('subtree_unavailable');
  await expect(invoke('click', click)).rejects.toThrow('stale_snapshot');
  expect(call).toHaveBeenCalledTimes(2);
  computer.close();
});

it('validates and normalizes exactly the key chord shown for approval', async () => {
  const { invoke, call, prompt, computer } = setup();
  const target = { snapshot_id: '1', foreground: process.platform !== 'darwin' };
  await invoke('observe', app);
  for (const key of ['Control+Shift', 'Shift+A+B', 'Cmd++X', 'Control+\u200bQ', 'Alt+\u00a0F4'])
    await expect(invoke('hotkey', { ...target, key })).rejects.toThrow('invalid_parameter');
  for (const modifiers of ['A', 'Ctrl+', 'Ctrl++Shift', 'Ctrl+Meta+Alt+Shift+Super'])
    await expect(invoke('click', { ...click, modifiers })).rejects.toThrow('invalid_parameter');
  expect(call).toHaveBeenCalledOnce();
  expect(prompt).toHaveBeenCalledOnce();
  await invoke('hotkey', { ...target, key: 'CmdOrCtrl + +' });
  expect(prompt.mock.calls[1][0].message).toContain('cmdorctrl++');
  expect(call.mock.calls[1][1]).toHaveProperty('key', 'cmdorctrl++');
  computer.close();
});

it('checks Linux system keys and aliases for single keys as well as chords', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  const { invoke, call, computer } = setup();
  try {
    await invoke('observe', app);
    for (const key of ['XF86PowerOff', 'U0041', '0xFFE9', 'XF86Switch_VT_2'])
      await expect(invoke('key', { snapshot_id: '1', key })).rejects.toThrow(
        'system_shortcut_blocked',
      );
    for (const key of ['Ctrl+Alt+L2', 'Meta+F4'])
      await expect(invoke('hotkey', { snapshot_id: '1', key, foreground: true })).rejects.toThrow(
        'system_shortcut_blocked',
      );
    expect(call).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    computer.close();
  }
});

it('reports a read-only recovery for a missing window without guessing its Space', () => {
  const message = new ComputerError('window_not_found', 'No listed window', 'computer.observe')
    .message;
  expect(JSON.parse(message)).toMatchObject({
    next_action: expect.stringContaining('computer.windows'),
    retryable: false,
    message: 'No listed window',
  });
});

it('keeps an unrelated task window through a launch and another window closing', async () => {
  const { invoke, call, close, computer } = setup('full-access', false);
  await invoke('observe', app, subagent);
  if (process.platform !== 'linux') {
    call.mockResolvedValueOnce({ launched: false });
    await invoke('launch', { app: 'Other' });
  }
  const other = { ...snapshot('other'), window: { id: 99, title: 'Temporary' } };
  call.mockResolvedValueOnce({ snapshot: other });
  await invoke('observe', { ...app, window_id: 99 });
  call.mockRejectedValueOnce(
    new ComputerError('window_changed', 'Window closed', 'computer.click'),
  );
  await expect(invoke('click', { ...click, snapshot_id: 'other' })).rejects.toThrow(
    'window_changed',
  );
  await expect(invoke('click', { ...click, snapshot_id: 'other' })).rejects.toThrow(
    'stale_snapshot',
  );
  expect(close).not.toHaveBeenCalled();
  await invoke('click', click, subagent);
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'discloses app-level foreground recovery only on requests that may reopen a window',
  async () => {
    const { invoke, call, prompt, computer } = setup();
    await invoke('observe', { ...app, foreground: true, screenshot: false });
    expect(prompt.mock.calls[0][0].message).toMatch(/重新打开窗口|reopen its window/);
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][1]).toEqual({ ...app, foreground: true, screenshot: false });
    await invoke('observe', { ...app, window_id: 34, foreground: true, screenshot: false });
    expect(call.mock.calls[1][1]).toMatchObject({ window_id: 34, foreground: false });
    expect(prompt.mock.calls[1][0].message).not.toMatch(/重新打开窗口|reopen its window/);
    await invoke('observe', { ...app, screenshot: false });
    expect(prompt.mock.calls[2][0].message).not.toMatch(/重新打开窗口|reopen its window/);
    await invoke('launch', { ...app, activate: true });
    expect(call.mock.calls[3][1]).toMatchObject({ activate: false });
    expect(prompt.mock.calls[3][0].message).toMatch(/后台启动|in the background/);
    computer.close();
  },
);

it.skipIf(process.platform !== 'darwin')(
  'lets native preflight decide focus for main and delegated actions',
  async () => {
    for (const source of [{}, subagent]) {
      const { invoke, call, prompt, computer } = setup();
      await invoke('observe', { ...app, screenshot: false }, source);
      await invoke('click', { ...click, foreground: true, screenshot: false }, source);
      expect(call.mock.calls[1][1]).toMatchObject({ ...click, foreground: false });
      expect(prompt.mock.calls[1][0].message).toMatch(/自动切换|automatically switches/);
      expect(call).toHaveBeenCalledTimes(2);
      computer.close();
    }
  },
);

const observeStep = { operation: 'observe', input: app };
const focusStep = { operation: 'focus', input: { match: 'Continue' } };
const draftStep = { operation: 'type', input: { text: 'Test draft', if_empty: true } };

it.each([
  ['linux', 'focus', { element: 7 }],
  ['win32', 'focus', { element: 7 }],
  ['linux', 'hotkey', { key: 'CmdOrCtrl+A' }],
  ['win32', 'hotkey', { key: 'CmdOrCtrl+A' }],
  ['win32', 'key', { key: 'Tab' }],
] as const)(
  'requires explicit foreground consent for %s %s before standalone or batch approval',
  async (platform, operation, args) => {
    vi.stubGlobal('process', { ...process, platform });
    const { invoke, call, prompt, computer } = setup();
    try {
      const [help] = (await invoke(operation + '.help')).actions;
      expect(help.toolExample.input.foreground).toBe(true);
      for (const input of [args, { ...args, foreground: false }]) {
        await expect(invoke(operation, { snapshot_id: '1', ...input })).rejects.toThrow(
          'invalid_parameter',
        );
        await expect(invoke('batch', { steps: [observeStep, { operation, input }] })).rejects.toThrow(
          'invalid_parameter',
        );
      }
      expect(prompt).not.toHaveBeenCalled();
      expect(call).not.toHaveBeenCalled();
      await invoke('batch', {
        steps: [observeStep, { operation, input: { ...args, foreground: true } }],
      });
      expect(call.mock.calls[1][1].foreground).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      computer.close();
    }
  },
);

it('keeps Linux accessibility Enter available without foreground control', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  const { invoke, call, computer } = setup();
  try {
    const [help] = (await invoke('key.help')).actions;
    expect(help.toolExample.input).toMatchObject({ key: 'Tab', foreground: true });
    await invoke('observe', app);
    await invoke('key', { snapshot_id: '1', key: 'Enter' });
    expect(call.mock.calls[1][1]).not.toHaveProperty('foreground');
  } finally {
    vi.unstubAllGlobals();
    computer.close();
  }
});

it.each([{ screenshot_max_edge: 4096 }, { screenshot_scale: 1 }])(
  'returns the final action receipt with a detailed batch image requested via %o',
  async (size) => {
    const { invoke, call, computer } = setup();
    const data = 'A'.repeat(maxComputerImageBase64);
    call.mockResolvedValueOnce({ snapshot: snapshot() }).mockResolvedValueOnce({
      snapshot: snapshot('written'),
      action: { verified: true },
      screenshot: { mimeType: 'image/jpeg', data },
    });
    const result = await invoke('batch', {
      steps: [observeStep, { operation: 'set-value', input: { element: 7, value: 'Draft', ...size } }],
      screenshot: true,
    }, subagent);
    expect(call.mock.calls[1][1]).toMatchObject({ ...size, screenshot: true });
    expect(result.completed).toBe(true);
    expect(result.steps[1].verified).toBe(true);
    expect(result.screenshot.data).toBe(data);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(maxComputerResponse);
    computer.close();
  },
);

it.skipIf(process.platform !== 'darwin')(
  'filters consecutive queries on one native tree and keeps pagination and the last page independent',
  async () => {
    const { invoke, call, computer } = setup();
    const target = { ...app, window_index: 0 };
    const start = snapshot('tree');
    const end = { ...snapshot('tree'), elements: [snapshot().elements[1]], offset: 2 };
    call.mockResolvedValueOnce({ snapshot: start }).mockResolvedValueOnce({ snapshot: end });
    const result = await invoke('batch', { steps: [
      { operation: 'observe', input: { ...target, query: 'Continue' } },
      { operation: 'observe', input: { ...target, query: 'Close', offset: 2, max_elements: 1 } },
    ] });
    expect(call.mock.calls[1][1]).toEqual({
      app: 'pid:12', window_id: 34, query: 'Close', offset: 2, max_elements: 1,
      filter_snapshot_id: 'tree', batch_read_indexes: [7, 11], screenshot: false,
    });
    expect(result.steps[1].reusedSnapshot).toBe(true);
    expect(result.steps[0].matches[0].name).toBe('Continue');
    expect(result.snapshot.elements[0].name).toBe('Close');
    await expect(invoke('click', { snapshot_id: 'tree', element: 7 })).rejects.toThrow('stale_snapshot');
    expect(call).toHaveBeenCalledTimes(2);
    computer.close();
  },
);

it.skipIf(process.platform !== 'darwin')('keeps only verified intermediate matches for subtree reads, including a fresh final image', async () => {
  const { invoke, call, computer } = setup();
  const first = { ...snapshot('tree'), elements: [snapshot().elements[0]] };
  const final = { ...snapshot('new'), elements: [snapshot().elements[1]], subtreeRoots: [7] };
  call.mockResolvedValueOnce({ snapshot: first })
    .mockResolvedValueOnce({ snapshot: { ...first, elements: [], subtreeRoots: [7] } })
    .mockResolvedValueOnce({ snapshot: final })
    .mockResolvedValueOnce({ snapshot: { ...snapshot('subtree'), rootElement: 7 } });
  const result = await invoke('batch', { screenshot: true, steps: [
    { operation: 'observe', input: { ...app, query: 'Continue' } },
    { operation: 'observe', input: { query: 'Missing' } },
    { operation: 'observe', input: { query: 'Close' } },
  ] });
  expect(call.mock.calls[2][1]).toMatchObject({
    app: 'pid:12', window_id: 34, filter_snapshot_id: 'tree', batch_read_indexes: [7], screenshot: true,
  });
  expect(result.steps[2].reusedSnapshot).toBeUndefined();
  const read = { snapshot_id: 'new', element: 7 };
  await expect(invoke('click', read)).rejects.toThrow('stale_snapshot');
  await expect(invoke('observe', read, subagent)).rejects.toThrow('stale_snapshot');
  await expect(invoke('observe', read)).resolves.toHaveProperty('snapshot.rootElement', 7);
  expect(call).toHaveBeenCalledTimes(4);
  computer.close();
});

it('does not reuse filters across requests, actions, refreshes or new targets', async () => {
  const { invoke, call, computer } = setup();
  const first = { operation: 'observe', input: { ...app, query: 'Continue' } };
  const next = { operation: 'observe', input: { query: 'Close' } };
  for (const input of [
    { ...app, query: 'Continue' },
    { ...app, window_id: 33, query: 'Close' },
    { app: 'Other', query: 'Close' },
    { query: 'Continue' },
    {},
  ]) await invoke('batch', { steps: [first, { operation: 'observe', input }] });
  await invoke('batch', { steps: [first, { operation: 'click', input: { element: 7 } }, next] });
  await invoke('batch', { snapshot_id: '1', steps: [next] });
  if (process.platform === 'darwin')
    await invoke('batch', { steps: [first, { operation: 'observe', input: { ...app, query: 'Close', foreground: true } }] });
  for (const [, input] of call.mock.calls) expect(input).not.toHaveProperty('filter_snapshot_id');
  await expect(invoke('observe', { ...app, filter_snapshot_id: '1' })).rejects.toThrow('invalid_parameter');
  await expect(invoke('observe', { ...app, batch_read_indexes: [7] })).rejects.toThrow('invalid_parameter');
  await expect(invoke('batch', { steps: [first, { operation: 'observe', input: { filter_snapshot_id: '1' } }] }))
    .rejects.toThrow('invalid_parameter');
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'relays the native draft check without a new observation or an input retry',
  async () => {
    for (const draftStatus of ['verified', 'preserved', 'unconfirmed'] as const) {
      const { call, invoke, computer } = setup();
      call.mockResolvedValueOnce({ snapshot: snapshot('read') }).mockResolvedValueOnce({
        snapshot: snapshot('after'),
        action: {
          draftStatus,
          verified: draftStatus === 'verified',
          skipped: draftStatus === 'preserved' ? 'not_empty' : undefined,
        },
      });
      const result = await invoke('batch', { steps: [observeStep, draftStep] }, subagent);
      expect(result.completed).toBe(draftStatus === 'verified');
      expect(result.action.draftStatus).toBe(draftStatus);
      expect(result.steps[1].draftStatus).toBe(draftStatus);
      expect(call.mock.calls.map(([name]) => name)).toEqual(['computer.observe', 'computer.type']);
      computer.close();
    }
  },
);

it.skipIf(process.platform !== 'darwin')(
  'chains snapshots with one decision, without captures until the requested final step',
  async () => {
    const { call, prompt, invoke, computer } = setup();
    call
      .mockResolvedValueOnce({ snapshot: snapshot('read') })
      .mockResolvedValueOnce({ snapshot: { ...snapshot('focused'), focusedElementId: 7 }, action: { verified: true } })
      .mockResolvedValueOnce({ snapshot: snapshot('typed'), action: { verified: true } });
    const result = await invoke(
      'batch',
      { steps: [observeStep, focusStep, draftStep], screenshot: true },
      subagent,
    );
    expect(result.completed).toBe(true);
    expect(result.steps.map((s: { operation: string }) => s.operation)).toEqual([
      'computer.observe',
      'computer.focus',
      'computer.type',
    ]);
    expect(result.snapshot.id).toBe('typed');
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0][0].detail).toContain('Test draft');
    expect(call.mock.calls.map(([op, args]) => [op, args])).toEqual([
      ['computer.observe', { ...app, screenshot: false }],
      ['computer.focus', { element: 7, snapshot_id: 'read', screenshot: false }],
      ['computer.type', { ...draftStep.input, snapshot_id: 'focused', screenshot: true }],
    ]);
    await expect(invoke('click', { ...click, snapshot_id: 'typed' })).rejects.toThrow(
      'stale_snapshot',
    );
    await invoke('click', { ...click, snapshot_id: 'typed' }, subagent);
    computer.close();
  },
);

it.skipIf(process.platform !== 'darwin')(
  'uses the verified focus beyond page one without accepting a changed or unrelated editor',
  async () => {
    for (const focusedElementId of [218, 219, undefined]) {
      const { call, invoke, computer } = setup();
      const read = snapshot('read');
      read.elements[0].index = 218;
      call
        .mockResolvedValueOnce({ snapshot: read })
        .mockResolvedValueOnce({
          snapshot: { ...snapshot('first-page'), focusedElementId, nextOffset: 200 },
          action: { verified: true },
        })
        .mockResolvedValueOnce({ snapshot: snapshot('written'), action: { verified: true } });
      const request = invoke('batch', {
        steps: [
          observeStep,
          { operation: 'focus', input: { element: 218 } },
          { operation: 'type', input: { ...draftStep.input, element: 218 } },
        ],
      });
      if (focusedElementId === 218) {
        expect((await request).completed).toBe(true);
        expect(call.mock.calls[2][1]).toEqual({
          ...draftStep.input, snapshot_id: 'first-page', screenshot: false,
        });
      } else {
        await expect(request).rejects.toThrow('focus_changed');
        expect(call).toHaveBeenCalledTimes(2);
      }
      computer.close();
    }
  },
);

it('checks every batch step before approval, rejects nested calls, unsafe shortcuts and window changes', async () => {
  const { invoke, call, prompt, computer } = setup();
  for (const steps of [
    [],
    Array(9).fill(observeStep),
    [observeStep, { operation: 'batch', input: {} }],
    [observeStep, { operation: 'computer.type', input: {} }],
    [observeStep, { operation: 'key', input: { key: 'a', snapshot_id: 'foreign' } }],
    [observeStep, { operation: 'click', input: { match: 'Continue', element: 7 } }],
    [
      observeStep,
      { operation: 'hotkey', input: { key: 'CmdOrCtrl+Q', allow_system_shortcut: true } },
    ],
    [observeStep, focusStep, { operation: 'observe', input: { app: 'Other' } }],
    [observeStep, { operation: 'observe', input: { foreground: true } }],
    [{ operation: 'observe', input: { ...app, window_index: 0, foreground: true } }],
    [{ operation: 'observe', input: { ...app, window_id: 34, foreground: true } }],
  ])
    await expect(invoke('batch', { steps })).rejects.toThrow('invalid_parameter');
  if (process.platform === 'darwin')
    await expect(
      invoke('batch', { steps: [observeStep, { operation: 'hotkey', input: { key: 'Cmd+Q' } }] }),
    ).rejects.toThrow('system_shortcut_blocked');
  expect(call).not.toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
  computer.close();
});

it('allows multi-app reads with execution disabled and blocks mixed batches before any I/O', async () => {
  const { invoke, call, settings, computer } = setup();
  settings.allowExec = false;
  const second = { ...snapshot('two'), app: { name: 'Second', pid: 17 } };
  call.mockResolvedValueOnce({ snapshot: snapshot() }).mockResolvedValueOnce({ snapshot: second });
  const result = await invoke('batch', {
    steps: [observeStep, { operation: 'computer.observe', input: { app: 'Second' } }],
  });
  expect(result.steps[0].matches[0].name).toBe('Continue');
  expect(result.snapshot.app.pid).toBe(17);
  await expect(
    invoke('batch', { steps: [observeStep, { operation: 'click', input: { element: 7 } }] }),
  ).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(2);
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'allows an explicit macOS reopen in a multi-app observation only with execution permission and never replays it',
  async () => {
    const { invoke, call, prompt, settings, computer } = setup();
    const target = { app: 'pid:17', foreground: true };
    const steps = [observeStep, { operation: 'observe', input: target }];
    settings.allowExec = false;
    await expect(invoke('batch', { steps })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
    settings.allowExec = true;
    call
      .mockResolvedValueOnce({ snapshot: snapshot() })
      .mockRejectedValueOnce(new ComputerError('window_not_found', 'Loading', 'computer.observe'))
      .mockResolvedValueOnce({ snapshot: { ...snapshot('two'), app: { name: 'Second', pid: 17 } } });
    const read = await invoke('batch', { steps });
    expect(prompt.mock.calls.at(-1)![0].message).toMatch(/reopen|重新打开/);
    expect(call.mock.calls[1][1]).toMatchObject(target);
    expect(call.mock.calls[2][1]).toMatchObject({ app: 'pid:17', foreground: false });
    expect(read.steps[1].recovered).toBe('window_not_found');
    expect(read.snapshot.app.pid).toBe(17);
    expect(call).toHaveBeenCalledTimes(3);
    computer.close();
  },
);

it('retains other windows and the native session after a failed batch lookup', async () => {
  const { invoke, call, close, computer } = setup();
  await invoke('observe', app);
  const missing = new ComputerError('window_not_found', 'Loading', 'computer.observe');
  call.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);
  await expect(invoke('batch', { steps: [{ operation: 'observe', input: { app: 'Other' } }] }))
    .rejects.toThrow(/Never replay the batch.*"failedStep":1/);
  expect(close).not.toHaveBeenCalled();
  await invoke('click', click);
  computer.close();
});

it.skipIf(process.platform !== 'darwin')(
  'refreshes a stale named control only before delivery, and never repeats an unconfirmed write',
  async () => {
    const { invoke, call, computer } = setup();
    const fresh = snapshot('new');
    fresh.elements[0].index = 51;
    call
      .mockResolvedValueOnce({ snapshot: snapshot('first') })
      .mockRejectedValueOnce(new ComputerError('snapshot_stale', 'Refresh', 'computer.focus'))
      .mockResolvedValueOnce({ snapshot: fresh })
      .mockResolvedValueOnce({ snapshot: { ...snapshot('focused'), focusedElementId: 51 }, action: { verified: true } })
      .mockRejectedValueOnce(
        new ComputerError('action_unconfirmed', 'Check the field', 'computer.type'),
      );
    await expect(
      invoke('batch', { steps: [observeStep, focusStep, draftStep, focusStep] }),
    ).rejects.toThrow('"failedStep":3');
    expect(call.mock.calls[2][1]).toMatchObject({
      app: 'pid:12',
      window_id: 34,
      query: 'Continue',
    });
    expect(call.mock.calls[3][1]).toMatchObject({ element: 51, snapshot_id: 'new' });
    expect(call.mock.calls.filter(([name]) => name === 'computer.type')).toHaveLength(1);
    expect(call).toHaveBeenCalledTimes(5);
    computer.close();
  },
);

it.skipIf(process.platform !== 'darwin')(
  'stops on an existing draft and returns a fresh snapshot without any following keys',
  async () => {
    const { invoke, call, computer } = setup();
    await invoke('observe', app);
    call.mockResolvedValueOnce({
      snapshot: snapshot('retained'),
      action: { skipped: 'not_empty', verified: false },
    });
    const result = await invoke('batch', {
      snapshot_id: '1',
      steps: [draftStep, { operation: 'key', input: { key: 'Return' } }],
    });
    expect(result.steps).toHaveLength(1);
    expect(result.action.skipped).toBe('not_empty');
    expect(result.completed).toBe(false);
    expect(result.snapshot.id).toBe('retained');
    expect(call).toHaveBeenCalledTimes(2);
    computer.close();
  },
);

it('binds click and observe to the issued window even if the caller repeats its selectors', async () => {
  const { invoke, call, prompt, computer } = setup();
  await invoke('observe', app);
  const clickThenRead = (selectors: Record<string, unknown>) => invoke('batch', {
    snapshot_id: '1', steps: [
      { operation: 'click', input: { element: 7 } },
      { operation: 'observe', input: { ...selectors, query: 'AXTextArea' } },
    ],
  });
  for (const conflict of [
    { app: 'pid:22', window_id: 34 }, { app: 'pid:12', window_id: 35 },
    { app: 'Other' }, { window_index: 0 }, { window_id: '34' },
    { app: 'Fixture', foreground: true },
  ]) await expect(clickThenRead(conflict)).rejects.toThrow('invalid_parameter');
  expect(call).toHaveBeenCalledTimes(1);
  expect(prompt).toHaveBeenCalledTimes(1);
  for (const same of [{ app: 'pid:12', window_id: 34 }, { window_id: 34 }, app, {}]) {
    await clickThenRead(same);
    expect(call.mock.calls.at(-1)?.[1]).toEqual({
      app: 'pid:12', window_id: 34, query: 'AXTextArea', screenshot: false,
    });
  }
  expect(call.mock.calls.filter(([op]) => op === 'computer.click')).toHaveLength(4);
  computer.close();
});

it('uses the first observation as the window binding before actions', async () => {
  const { invoke, call, computer } = setup();
  const first = { ...app, window_index: 0 };
  if (process.platform !== 'darwin') call.mockResolvedValueOnce({ windows: [snapshot().window] });
  await invoke('batch', { steps: [
    { operation: 'observe', input: first },
    { operation: 'click', input: { element: 7 } },
    { operation: 'observe', input: { ...first, query: 'Draft' } },
  ] });
  expect(call.mock.calls.at(-1)?.[1]).toEqual({
    app: 'pid:12', window_id: 34, query: 'Draft', screenshot: false,
  });
  computer.close();
});

it('can refresh or filter a bound window without offset and never reuses another task’s snapshot', async () => {
  const { invoke, call, computer } = setup();
  await invoke('observe', app);
  const input = { snapshot_id: '1', query: 'Continue', screenshot: false };
  await expect(invoke('observe', input, subagent)).rejects.toThrow('stale_snapshot');
  await expect(invoke('observe', { ...input, window_id: 34 })).rejects.toThrow('invalid_parameter');
  await invoke('observe', input);
  await invoke('observe', { snapshot_id: '1', screenshot: false });
  expect(call.mock.calls[1][1]).toEqual({ app: 'pid:12', window_id: 34, query: 'Continue', screenshot: false });
  expect(call.mock.calls[2][1]).toEqual({ app: 'pid:12', window_id: 34, screenshot: false });
  computer.close();
});

it('pins snapshot pagination and a batch refresh to the same PID and window', async () => {
  const { invoke, call, computer } = setup();
  await invoke('observe', app);
  await invoke('observe', { snapshot_id: '1', offset: 120, screenshot: false });
  expect(call.mock.calls[1][1]).toEqual({
    app: 'pid:12',
    window_id: 34,
    offset: 120,
    screenshot: false,
  });
  call.mockRejectedValueOnce(new ComputerError('window_not_found', 'Loading', 'computer.observe'));
  const read = await invoke('batch', {
    snapshot_id: '1',
    steps: [{ operation: 'observe', input: { query: 'Continue' } }],
  });
  expect(read.steps[0].recovered).toBe('window_not_found');
  expect(call.mock.calls[2][1]).toEqual(call.mock.calls[3][1]);
  expect(call.mock.calls[3][1]).toMatchObject({ app: 'pid:12', window_id: 34 });
  computer.close();
});

it('rechecks execution and owner on every step and cancels a full access batch at turn end', async () => {
  for (const mode of ['permission', 'scene', 'cancel']) {
    const { invoke, call, settings, current, computer, turn } = setup('full-access', false);
    const controller = new AbortController();
    turn.mockReturnValue(controller.signal);
    call.mockImplementationOnce(async () => {
      if (mode === 'permission') settings.allowExec = false;
      if (mode === 'scene') current.mockReturnValue(false);
      if (mode === 'cancel') controller.abort();
      return { snapshot: snapshot() };
    });
    await expect(
      invoke('batch', { steps: [observeStep, { operation: 'click', input: { element: 7 } }] }),
    ).rejects.toThrow();
    expect(call).toHaveBeenCalledOnce();
    computer.close();
  }
});
