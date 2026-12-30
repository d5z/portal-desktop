import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SkydiveDesktop } from '../../desktop/main/computer/skydive';
import { t } from '../../desktop/main/locales/app';

const native = vi.hoisted(() => ({
  getMediaAccessStatus: vi.fn(),
  isTrustedAccessibilityClient: vi.fn(),
  requestScreenCaptureAccess: vi.fn(),
  skydiveInputMonitoring: vi.fn(),
  skydiveDisplay: vi.fn(),
  skydiveEscape: vi.fn(),
  skydiveCanType: vi.fn(),
  skydiveCapture: vi.fn(),
  skydivePointer: vi.fn(),
  skydiveKey: vi.fn(),
  skydivePasteboard: vi.fn(),
}));
vi.mock('electron', () => ({ systemPreferences: native }));
vi.mock('../../desktop/main/app/resources', () => ({ macWindowModule: () => native }));

type Reply = { id?: number; result?: unknown; error?: string; escape?: number };
let home: string, marker: string, pipe: Duplex, desktop: SkydiveDesktop;
let serial = 0;
let replies: Reply[];

beforeEach(async () => {
  vi.resetAllMocks();
  home = await mkdtemp(path.join(os.tmpdir(), 'skydive-host-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  const scope = 'a'.repeat(64);
  marker = path.join(home, 'Library/Preferences/being-skydive', 'control-' + scope + '.enabled');
  await mkdir(path.dirname(marker), { recursive: true });
  await writeFile(marker, '');
  native.isTrustedAccessibilityClient.mockReturnValue(true);
  native.getMediaAccessStatus.mockReturnValue('granted');
  native.skydiveInputMonitoring.mockReturnValue(true);
  native.skydiveCanType.mockReturnValue(true);
  native.skydiveDisplay.mockReturnValue([1440, 900]);
  replies = [];
  pipe = new Duplex({
    read() {},
    write(chunk, _, next) {
      replies.push(JSON.parse(chunk.toString()));
      next();
    },
  });
  desktop = new SkydiveDesktop(pipe, 12500, scope);
});

afterEach(async () => {
  desktop.close();
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

function send(op: string, data: object = {}) {
  const id = ++serial;
  const line = JSON.stringify({ id, op, ...data }) + '\n';
  pipe.push(line.slice(0, 6));
  pipe.push(line.slice(6));
  return id;
}

async function ask(op: string, data?: object) {
  const id = send(op, data);
  const reply = await vi.waitFor(
    () => {
      const reply = replies.find((r) => r.id === id);
      if (!reply) throw new Error('Waiting for ' + op);
      return reply;
    },
    { interval: 4 },
  );
  return reply;
}

async function takeover() {
  const { result: turn } = await ask('arm');
  expect(turn).toBeTypeOf('number');
  expect(await ask('takeover', { turn })).toMatchObject({ result: null });
  return turn;
}

const region = { left: 32, top: 20, width: 760, height: 480, maxWidth: 960, quality: 80 };

it('only asks for missing macOS grants on save and requires the active scope to opt in', async () => {
  native.isTrustedAccessibilityClient.mockReturnValue(false);
  native.getMediaAccessStatus.mockReturnValue('denied');
  native.skydiveInputMonitoring.mockReturnValue(false);
  expect((await ask('check')).error).toContain(t('skydiveAccessibility'));
  expect((await ask('arm')).error).toContain(t('skydiveScreen'));
  expect(native.isTrustedAccessibilityClient).not.toHaveBeenCalledWith(true);
  await ask('authorize');
  expect(native.isTrustedAccessibilityClient).toHaveBeenCalledWith(true);
  expect(native.requestScreenCaptureAccess).not.toHaveBeenCalled();
  native.isTrustedAccessibilityClient.mockReturnValue(true);
  await ask('authorize');
  expect(native.requestScreenCaptureAccess).toHaveBeenCalledOnce();
  expect(native.skydiveInputMonitoring).not.toHaveBeenCalledWith(true);
  native.getMediaAccessStatus.mockReturnValue('granted');
  await ask('authorize');
  expect(native.skydiveInputMonitoring).toHaveBeenCalledWith(true);
  native.skydiveInputMonitoring.mockReturnValue(true);
  expect((await ask('authorize')).result).toBeNull();
  await rm(marker);
  expect((await ask('arm')).error).toBe(t('skydiveDisabled'));
  expect(native.skydiveCapture).not.toHaveBeenCalled();
  expect(native.skydiveEscape).not.toHaveBeenCalled();
});

it('uses the actual helper PID for filtered capture and separates observation from input', async () => {
  native.skydiveCapture.mockResolvedValue(Buffer.from('fixture'));
  const { result: turn } = await ask('arm');
  expect((await ask('display', { turn })).result).toEqual([1440, 900]);
  expect((await ask('capture', { turn, ...region, pid: 1 })).result).toBe(
    Buffer.from('fixture').toString('base64'),
  );
  expect(native.skydiveCapture).toHaveBeenCalledExactlyOnceWith(12500, 32, 20, 760, 480, 960, 80);
  expect((await ask('capture', { turn, ...region, width: 0 })).error).toBeTruthy();
  expect(native.skydiveCapture).toHaveBeenCalledOnce();
  expect((await ask('pointer', { turn, kind: 'down', x: 100, y: 200 })).error).toBeTruthy();
  expect(native.skydivePointer).not.toHaveBeenCalled();
  await ask('takeover', { turn });
  await ask('pointer', { turn, kind: 'scroll', x: 100, y: 200, dx: -4, dy: 0 });
  expect(native.skydivePointer).toHaveBeenCalledExactlyOnceWith('scroll', 100, 200, -4, 0, 0);
  await rm(marker);
  expect((await ask('key', { turn, key: 'a', down: true })).error).toBe(t('skydiveDisabled'));
  expect(native.skydiveKey).not.toHaveBeenCalled();
});

it('rechecks focus on renewed key presses and releases each held key once', async () => {
  const turn = await takeover();
  const right = { turn, key: 'right', down: true };
  await ask('key', { turn, key: 'shift', down: true });
  await ask('key', right);
  expect((await ask('key', right)).result).toBeNull();
  native.skydiveCanType.mockReturnValueOnce(false);
  expect((await ask('key', right)).error).toBe(t('skydiveFocus'));
  await ask('disarm', { turn });
  expect(native.skydiveKey.mock.calls).toEqual([
    ['shift', true, 1],
    ['right', true, 1],
    ['right', true, 1],
    ['right', false, 1],
    ['shift', false, 0],
  ]);
});

it('pairs double-click events and releases a held right button on Escape', async () => {
  const turn = await takeover();
  const point = { turn, x: 100, y: 200 };
  for (const kind of ['down', 'up', 'second_down', 'up', 'right_down']) {
    expect((await ask('pointer', { ...point, kind })).result).toBeNull();
  }
  native.skydiveEscape.mockReturnValueOnce(true);
  await vi.waitFor(() => expect(replies).toContainEqual({ escape: turn }));
  expect((await ask('pointer', { ...point, kind: 'up' })).error).toBe(t('skydiveStopped'));
  expect(native.skydivePointer.mock.calls).toEqual([
    ['down', 100, 200, 0, 0, 0],
    ['up', 100, 200, 0, 0, 0],
    ['second_down', 100, 200, 0, 0, 0],
    ['second_up', 100, 200, 0, 0, 0],
    ['right_down', 100, 200, 0, 0, 0],
    ['right_up', 100, 200, 0, 0, 0],
  ]);
});

it('releases held input on Escape and discards a late JPEG after the next turn starts', async () => {
  const turn = await takeover();
  let complete!: (value: Buffer) => void;
  native.skydiveCapture.mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const pending = send('capture', { turn, ...region });
  await ask('key', { turn, key: 'shift', down: true });
  await ask('pointer', { turn, kind: 'down', x: 100, y: 200 });
  await ask('pointer', { turn, kind: 'drag', x: 154, y: 214 });
  native.skydiveEscape.mockReturnValueOnce(true);
  await vi.waitFor(() => expect(replies).toContainEqual({ escape: turn }));
  expect(native.skydivePointer).toHaveBeenLastCalledWith('up', 154, 214, 0, 0, 1);
  expect(native.skydiveKey).toHaveBeenLastCalledWith('shift', false, 0);
  const current = await takeover();
  expect(current).not.toBe(turn);
  await ask('disarm', { turn });
  complete(Buffer.from('private frame'));
  expect((await ask('display', { turn: current })).result).toEqual([1440, 900]);
  expect(replies.find((r) => r.id === pending)).toEqual({
    id: pending,
    error: t('skydiveStopped'),
  });
  expect((await ask('key', { turn, key: 'a', down: true })).error).toBe(t('skydiveStopped'));
});

it.each(['backspace', 'delete'])('blocks Command plus %s and releases the modifier', async (key) => {
  const turn = await takeover();
  await ask('key', { turn, key: 'cmd', down: true });
  expect((await ask('key', { turn, key, down: true })).error).toBe(t('skydiveShortcut'));
  expect(native.skydiveKey.mock.calls).toEqual([
    ['cmd', true, 8],
    ['cmd', false, 0],
  ]);
});

it('blocks protected shortcuts and focused helpers, and restores pasteboard on disconnect', async () => {
  const turn = await takeover();
  await ask('key', { turn, key: 'cmd', down: true });
  expect((await ask('key', { turn, key: 'q', down: true })).error).toBe(t('skydiveShortcut'));
  expect(native.skydiveKey.mock.calls).toEqual([
    ['cmd', true, 8],
    ['cmd', false, 0],
  ]);
  native.skydiveCanType.mockReturnValueOnce(false);
  expect((await ask('paste', { turn, text: '不要输入' })).error).toBeTruthy();
  expect(native.skydivePasteboard).not.toHaveBeenCalled();
  send('paste', { turn, text: '本月报表' });
  await vi.waitFor(() => expect(native.skydivePasteboard).toHaveBeenCalledWith('本月报表'), {
    interval: 4,
  });
  expect(native.skydiveKey.mock.calls.slice(2)).toEqual([
    ['cmd', true, 8],
    ['v', true, 8],
    ['v', false, 8],
    ['cmd', false, 0],
  ]);
  pipe.push(null);
  await vi.waitFor(() => expect(pipe.destroyed).toBe(true));
  expect(native.skydivePasteboard).toHaveBeenLastCalledWith(null);
});

it('drops oversized or malformed device frames and releases the drag exactly once', async () => {
  const turn = await takeover();
  await ask('pointer', { turn, kind: 'down', x: 500, y: 200 });
  pipe.push('x'.repeat(50001));
  await vi.waitFor(() => expect(pipe.destroyed).toBe(true));
  desktop.close();
  expect(native.skydivePointer.mock.calls).toEqual([
    ['down', 500, 200, 0, 0, 0],
    ['up', 500, 200, 0, 0, 0],
  ]);
});
