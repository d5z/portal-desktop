import { ChildProcess, type SpawnOptions } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { MutationQueue } from '../../desktop/main/app/mutations';
import { SettingsStore } from '../../desktop/main/app/settings';
import { createSkydiveLauncher } from '../../desktop/main/app/skydive';
import { homeConnection, parseConnection } from '../../desktop/main/chat/connection';
import { t } from '../../desktop/main/locales/app';
import { deliveryScope } from '../../desktop/main/portal/service-record';
import { defaultThemes, dialoguePresets } from '../../desktop/shared/theme';

const token = 'fixture-loom-token-123';
const lightTheme = { preset: 'light', ink: '#191919', surface: '#FAFAFA', accent: '#656AD9' };
const link = parseConnection(`https://fixture.test/willow/?token=${token}&secret=relay-secret`);
let resources: string;
let directory: string;
let store: SettingsStore;
beforeEach(async () => {
  resources = await mkdtemp(path.join(os.tmpdir(), 'Being & beingdive '));
  directory = await mkdtemp(path.join(resources, 'profile-'));
  store = new SettingsStore(
    directory,
    {
      isEncryptionAvailable: () => false,
      encryptString: vi.fn(),
      decryptString: vi.fn(),
    },
    'portal',
  );
  store.connection = link;
  vi.spyOn(process, 'kill').mockReturnValue(true);
  vi.stubEnv('BEING_TOKEN', 'unrelated-token');
  vi.stubEnv('BEING_FAST_URL', 'wss://untrusted.test');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(resources, { recursive: true, force: true });
});

function helper() {
  return Object.assign(new ChildProcess(), {
    pid: 12345,
    kill: vi.fn(() => true),
    stdio: [null, null, null, new PassThrough(), new PassThrough()],
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: null,
  });
}

async function fixture(platform: 'darwin' | 'win32' = 'darwin', profile = directory) {
  const program = path.join(
    resources,
    platform === 'darwin'
      ? 'beingdive.app/Contents/MacOS/beingdive'
      : 'beingdive/beingdive.exe',
  );
  await mkdir(path.dirname(program), { recursive: true });
  await writeFile(program, 'test');
  const start = vi.fn((_file: string, _args: string[], _options: SpawnOptions) => {
    const child = helper();
    child.stdin.once('finish', () => child.emit('close', 0));
    queueMicrotask(() => child.stdout.write('ready\n'));
    return child;
  });
  const appearance = { palette: defaultThemes.light };
  const launcher = createSkydiveLauncher(
    resources,
    profile,
    store,
    () => appearance.palette,
    platform,
    start,
  );
  const queue = new MutationQueue();
  const open = (scope = store.connection ? deliveryScope(store.connection) : '') =>
    launcher.open(scope, queue.run);
  return { program, start, appearance, queue, ...launcher, open };
}

it('rejects a launch queued by a previous account before sending the new login', async () => {
  const { open, start, close } = await fixture();
  store.connection = { ...link, homeAccountId: 'account-one' };
  const pending = open();
  store.connection = { ...link, homeAccountId: 'account-two' };
  await expect(pending).rejects.toThrow(t('theConnectionChangedCheckAgain'));
  expect(start).not.toHaveBeenCalled();
  await open();
  await expect(open(deliveryScope(link))).rejects.toThrow(t('theConnectionChangedCheckAgain'));
  expect(start).toHaveBeenCalledOnce();
  close();
});

it.each(['darwin', 'win32'] as const)(
  'sends the current login only on the bundled %s helper pipe',
  async (platform) => {
    const { program, start, open, close } = await fixture(platform);
    const [session, refocus] = await Promise.all([open(), open()]);
    expect(refocus.finished).toBeNull();
    expect(refocus.signal).toBe(session.signal);
    expect(start).toHaveBeenCalledTimes(1);
    const [file, args, options] = start.mock.calls[0];
    if (platform === 'darwin') {
      expect(file).toBe('/bin/sh');
      expect(args).toEqual(['-c', expect.any(String), program, '--town-session']);
      expect(args[1]).not.toContain(program);
      expect(options.detached).toBe(true);
      expect(options.stdio).toEqual(['pipe', 'pipe', 'ignore', 'pipe', 'pipe']);
    } else {
      expect(file).toBe(program);
      expect(args).toEqual(['--town-session']);
      expect(options.stdio).toEqual(['pipe', 'pipe', 'ignore']);
    }
    expect(JSON.stringify(args)).not.toContain(token);
    expect(options.env).not.toHaveProperty('BEING_TOKEN');
    expect(options.env).not.toHaveProperty('BEING_FAST_URL');
    expect(JSON.stringify(options)).not.toContain(token);
    const first = start.mock.results[0].value;
    const [login, ...commands] = first.stdin.read().toString().split('\n');
    expect(JSON.parse(login)).toEqual({
      being: 'willow',
      token,
      heartEnv: 'pre',
      controlScope: expect.stringMatching(/^[0-9a-f]{64}$/),
      theme: lightTheme,
    });
    expect(commands).toEqual(['focus', '']);
    first.emit('close', 0);
    await expect(session.finished).resolves.toBeNull();
    await open();
    expect(start).toHaveBeenCalledTimes(2);
    close();
    expect(start.mock.results[1].value.stdin.writableEnded).toBe(true);
  },
);

it('sends only the active palette on startup and on live theme changes', async () => {
  const { appearance, open, start, refreshTheme, close } = await fixture();
  appearance.palette = dialoguePresets.sea.palette;
  refreshTheme();
  expect(start).not.toHaveBeenCalled();
  await open();
  const first = start.mock.results[0].value;
  expect(JSON.parse(first.stdin.read().toString()).theme).toEqual({
    preset: 'sea',
    ink: '#E7E8E9',
    surface: '#11171B',
    accent: '#5FE3CF',
  });
  const colors = { ink: '#EFEFEF', surface: '#222222', accent: '#FFAA00' };
  appearance.palette = { ...colors, fonts: { ui: 'Private font', code: null }, contrast: 10 };
  refreshTheme();
  expect(first.stdin.read().toString()).toBe(
    JSON.stringify({ theme: { preset: 'custom', ...colors } }) + '\n',
  );
  first.emit('close', 0);
  appearance.palette = defaultThemes.light;
  refreshTheme();
  expect(first.stdin.read()).toBeNull();
  await open();
  expect(JSON.parse(start.mock.results[1].value.stdin.read().toString()).theme).toEqual(lightTheme);
  close();
});

it('isolates control preferences by profile, Home account and full Being endpoint across restarts', async () => {
  const other = await mkdtemp(path.join(resources, 'profile-'));
  async function scope(connection = link, profile = directory) {
    store.connection = connection;
    const { open, start, close } = await fixture('darwin', profile);
    await open();
    const login = JSON.parse(start.mock.results[0].value.stdin.read().toString());
    close();
    expect(login.controlScope).toMatch(/^[0-9a-f]{64}$/);
    return login.controlScope;
  }
  const original = await scope();
  expect(await scope()).toBe(original);
  expect(await scope(parseConnection(link.endpoint + '/?token=refreshed-test-token'))).toBe(
    original,
  );
  const isolated = [
    original,
    await scope(link, other),
    await scope({ ...link, homeAccountId: 'account-one' }),
    await scope({ ...link, homeAccountId: 'account-two' }),
    await scope(parseConnection(`https://other.test/willow/?token=${token}`)),
    await scope(parseConnection(`https://fixture.test/fern/?token=${token}`)),
  ];
  expect(new Set(isolated).size).toBe(isolated.length);
  // The launcher sends credentials over the pipe and creates no login cache.
  expect(await readdir(directory)).toEqual([]);
  expect(await readdir(other)).toEqual([]);
});

it('holds verified results across turns and returns one summary only on normal closure', async () => {
  const { open, start } = await fixture();
  const session = await open();
  const child = start.mock.results[0].value;
  const review = vi.fn();
  const finished = session.finished!.then(review);
  const turns = [
    { goal: '整理报表', result: '整理完毕' },
    { goal: '生成月报', result: '月报已保存' },
  ];
  for (const { goal, result } of turns) {
    child.stdout.write(JSON.stringify({ type: 'task', goal }) + '\n');
    child.stdout.write(JSON.stringify({ type: 'done', result }) + '\n');
    expect((await open()).finished).toBeNull();
    expect(review).not.toHaveBeenCalled();
  }
  expect(start).toHaveBeenCalledTimes(1);
  child.emit('close', 0);
  await finished;
  expect(review).toHaveBeenCalledExactlyOnceWith(turns);
});

it('does not request a review if the helper crashes', async () => {
  const { open, start } = await fixture();
  const session = await open();
  const child = start.mock.results[0].value;
  child.stdout.write('{"type":"task","goal":"整理报表"}\n');
  child.emit('close', 1);
  await expect(session.finished).resolves.toBeNull();
});

it('keeps only the task and its first verified result, including output drained after exit', async () => {
  const { open, start } = await fixture();
  const session = await open();
  const child = start.mock.results[0].value;
  const report = (event: unknown) => child.stdout.write(JSON.stringify(event) + '\n');
  child.stdout.write('not a task\n');
  report({ type: 'done', result: 'no target' });
  report({ type: 'task', goal: false });
  report({ type: 'task', goal: 'a'.repeat(161) });
  report({ type: 'task', goal: '   ' });
  report({ type: 'task', goal: '整理报表', steps: ['private'] });
  report({ type: 'done', result: 'first step\nsecond step' });
  report({ type: 'task', goal: '生成月报' });
  report({ type: 'log', result: 'private' });
  child.emit('exit', 0);
  report({ type: 'done', result: '月报已保存', screenshot: 'private' });
  report({ type: 'done', result: 'duplicate' });
  child.emit('close', 0);
  await expect(session.finished).resolves.toEqual([
    { goal: '整理报表' },
    { goal: '生成月报', result: '月报已保存' },
  ]);
  expect(session.signal.aborted).toBe(false);
  store.connection = null;
  expect(session.signal.aborted).toBe(true);
});

it('removes login secrets before preview and drops interrupted sessions on account changes', async () => {
  const { open, start } = await fixture();
  const first = await open();
  const child = start.mock.results[0].value;
  child.stdout.write(JSON.stringify({ type: 'task', goal: '检查 ' + token }) + '\n');
  child.stdout.write(JSON.stringify({ type: 'done', result: '检查完成 relay-secret' }) + '\n');
  child.emit('close', 0);
  await expect(first.finished).resolves.toEqual([
    { goal: '检查 [redacted]', result: '检查完成 [redacted]' },
  ]);
  const second = await open();
  const active = start.mock.results[1].value;
  active.stdout.write('{"type":"task","goal":"整理文件"}\n');
  store.connectionAllowed = false;
  await expect(second.finished).resolves.toBeNull();
  expect(second.signal.aborted).toBe(true);
  expect(active.stdin.writableEnded).toBe(true);
});

it('follows the active Home binding, token rotation, account switches, logout and access revocation', async () => {
  const { open, start } = await fixture();
  const home = homeConnection(
    {
      endpoint: 'https://fixture.test/fern',
      heart_being_id: 'fern',
      auth_mode: 'loom_token',
      credential: token,
    },
    'account-one',
  )!;
  store.connection = home;
  await open();
  const first = start.mock.results[0].value;
  const login = JSON.parse(first.stdin.read().toString());
  expect(login).toEqual({
    being: 'fern',
    token,
    heartEnv: 'pre',
    controlScope: expect.stringMatching(/^[0-9a-f]{64}$/),
    theme: lightTheme,
  });
  store.connection = { ...home };
  await open();
  expect(first.stdin.read().toString()).toBe('focus\n');
  store.connection = { ...home, token: 'new-fixture-token' };
  expect(first.stdin.writableEnded).toBe(true);
  await open();
  const second = start.mock.results[1].value;
  expect(JSON.parse(second.stdin.read().toString())).toEqual({
    being: 'fern',
    token: 'new-fixture-token',
    heartEnv: 'pre',
    controlScope: login.controlScope,
    theme: lightTheme,
  });
  expect(second.stdin.writableEnded).toBe(false);
  store.connection = { ...store.connection, homeAccountId: 'account-two' };
  expect(second.stdin.writableEnded).toBe(true);
  await open();
  const switched = JSON.parse(start.mock.results[2].value.stdin.read().toString());
  expect(switched.controlScope).not.toBe(login.controlScope);
  store.connectionAllowed = false;
  expect(start.mock.results[2].value.stdin.writableEnded).toBe(true);
  await expect(open()).rejects.toThrow(t('skydiveLoginRequired'));
  store.connectionAllowed = true;
  await open();
  await store.forgetConnection();
  expect(start.mock.results[3].value.stdin.writableEnded).toBe(true);
  await expect(open()).rejects.toThrow(t('skydiveLoginRequired'));
  expect(start).toHaveBeenCalledTimes(4);
});

it('refuses relay credentials and incompatible links without spawning or opening a manual login', async () => {
  const { start, open } = await fixture();
  for (const invalid of [
    { authMode: 'relay_header' as const, relaySecret: token },
    { token: 'short' },
    { token: 'x'.repeat(2049) },
    { token: token + '/' },
    { being: '../other' },
    { being: 'a'.repeat(129) },
  ]) {
    store.connection = { ...link, ...invalid };
    await expect(open()).rejects.toThrow(t('skydiveLoginUnsupported'));
  }
  expect(start).not.toHaveBeenCalled();
});

it('waits through a cold start without treating progress as ready or launching twice', async () => {
  const { open, start, queue, close } = await fixture();
  vi.useFakeTimers();
  const child = helper();
  start.mockReturnValueOnce(child);
  const opened = vi.fn();
  const first = open().then(opened);
  const second = open();
  await queue.revision;
  // The helper focuses its window on startup. A second click must only join the wait.
  expect(child.stdin.read().toString().split('\n')).toEqual([expect.any(String), '']);
  vi.advanceTimersByTime(20_000);
  child.stdout.write('starting-qt\nstarting-engine\nshowing-window\n');
  await vi.advanceTimersByTimeAsync(0);
  expect(opened).not.toHaveBeenCalled();
  expect(start).toHaveBeenCalledOnce();
  child.stdout.write('ready\n');
  await first;
  const joined = await second;
  expect(joined.finished).toBeNull();
  await open();
  expect(child.stdin.read().toString()).toBe('focus\n');
  vi.advanceTimersByTime(60_000);
  expect(child.stdin.writableEnded).toBe(false);
  close();
  expect(joined.signal.aborted).toBe(true);
  expect(process.kill).not.toHaveBeenCalled();
  child.emit('exit', 0);
  child.emit('close', 0);
  vi.advanceTimersByTime(2_000);
  expect(process.kill).not.toHaveBeenCalled();
});

it('logs the last startup stage, terminates a stalled helper and isolates the retry', async () => {
  const { open, start, queue, close } = await fixture();
  vi.useFakeTimers();
  const child = helper();
  start.mockReturnValueOnce(child);
  const pending = open().catch((error: Error) => error);
  await queue.revision;
  vi.advanceTimersByTime(45_000);
  child.stdout.write('starting-qt\nstarting-engine\n');
  vi.advanceTimersByTime(15_000);
  const error = await pending;
  expect(error).toBeInstanceOf(Error);
  const log = new ClientErrorLog(directory);
  expect(log.report('beings:open-skydive', error)).toBe(t('skydiveLaunchTimeout'));
  await log.flush();
  const detail = await readFile(log.file, 'utf8');
  expect(detail).toContain('"stage":"starting-engine"');
  expect(detail).toContain('"elapsedMs":60000');
  expect(detail).not.toContain(token);
  expect(child.stdin.writableEnded).toBe(true);
  expect(process.kill).toHaveBeenCalledExactlyOnceWith(-child.pid, 'SIGTERM');
  const retry = open();
  const joined = open();
  await queue.revision;
  child.stdout.write('ready\n');
  expect(start).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1_999);
  expect(process.kill).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(process.kill).toHaveBeenNthCalledWith(2, -child.pid, 'SIGKILL');
  expect(start).toHaveBeenCalledOnce();
  child.emit('exit', null, 'SIGKILL');
  expect(child.stdio[4]!.destroyed).toBe(true);
  child.emit('close', null, 'SIGKILL');
  expect((await retry).signal.aborted).toBe(false);
  expect((await joined).finished).toBeNull();
  expect(start).toHaveBeenCalledTimes(2);
  close();
});

it('allows logout to cancel an unready helper through the same settings queue', async () => {
  const { open, start, queue } = await fixture();
  const child = helper();
  start.mockReturnValueOnce(child);
  const pending = expect(open()).rejects.toThrow(t('theConnectionChangedCheckAgain'));
  await queue.run(async () => { store.connection = null; });
  await pending;
  expect(process.kill).toHaveBeenCalledExactlyOnceWith(-child.pid, 'SIGTERM');
  expect(child.stdin.writableEnded).toBe(true);
  child.emit('close', null, 'SIGTERM');
});

it('stops escalating as soon as the process exits, before stdout finishes draining', async () => {
  const { open, start, queue, close } = await fixture();
  vi.useFakeTimers();
  const child = helper();
  start.mockReturnValueOnce(child);
  const pending = expect(open()).rejects.toThrow(t('theConnectionChangedCheckAgain'));
  await queue.revision;
  const closed = close();
  await pending;
  child.emit('exit', null, 'SIGTERM');
  vi.advanceTimersByTime(2_000);
  expect(process.kill).toHaveBeenCalledExactlyOnceWith(-child.pid, 'SIGTERM');
  child.emit('close', null, 'SIGTERM');
  await closed;
});

it.each(['darwin', 'win32'] as const)(
  'waits for a ready but unresponsive %s helper on shutdown and cancels queued reopens',
  async (platform) => {
    const { open, start, queue, close, refreshTheme } = await fixture(platform);
    vi.useFakeTimers();
    const child = helper();
    start.mockReturnValueOnce(child);
    const opened = open();
    await queue.revision;
    child.stdout.write('ready\n');
    const session = await opened;
    child.stdin.read();
    const stopped = vi.fn();
    const closing = close()!.then(stopped);
    expect(child.stdin.writableEnded).toBe(true);
    const retry = expect(open()).rejects.toThrow(t('theConnectionChangedCheckAgain'));
    await queue.revision;
    refreshTheme();
    expect(child.stdin.read()).toBeNull();
    close();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(stopped).not.toHaveBeenCalled();
    if (platform === 'darwin') {
      expect(process.kill).toHaveBeenCalledExactlyOnceWith(-child.pid, 'SIGKILL');
    } else {
      expect(process.kill).not.toHaveBeenCalled();
      expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    }
    child.emit('close', null, 'SIGKILL');
    await closing;
    await retry;
    expect(start).toHaveBeenCalledOnce();
    await expect(session.finished).resolves.toBeNull();
  },
);

it('rejects startup errors and invalid acknowledgments without echoing secrets, and allows retry', async () => {
  const { open, start, close } = await fixture();
  for (const failure of ['error', 'exit', 'pipe', 'unexpected']) {
    const child = helper();
    start.mockImplementationOnce(() => {
      queueMicrotask(() => {
        if (failure === 'unexpected') child.stdout.write(token + '\n');
        else if (failure === 'pipe') child.stdin.emit('error', new Error(token));
        else if (failure === 'error') child.emit('error', new Error(token));
        else child.emit('close', 1);
      });
      return child;
    });
    await expect(open()).rejects.toMatchObject({
      message: t('skydiveLaunchFailed'), cause: expect.not.stringContaining(token),
    });
    expect(child.stdin.writableEnded).toBe(true);
    if (failure !== 'exit') child.emit('close', 1);
  }
  await open();
  close();
});

it('never falls back to a system app or follows a redirected resource', async () => {
  const start = vi.fn();
  const palette = () => defaultThemes.light;
  const { run } = new MutationQueue();
  await expect(
    createSkydiveLauncher(resources, directory, store, palette, 'linux', start).open(deliveryScope(link), run),
  ).rejects.toThrow(t('skydiveUnsupported'));
  const { open } = createSkydiveLauncher(resources, directory, store, palette, 'win32', start);
  await expect(open(deliveryScope(link), run)).rejects.toThrow(t('skydiveMissing'));
  const other = path.join(resources, 'other');
  await mkdir(other);
  await writeFile(path.join(other, 'beingdive.exe'), 'test');
  await symlink(other, path.join(resources, 'beingdive'), 'junction');
  await expect(open(deliveryScope(link), run)).rejects.toThrow(t('skydiveMissing'));
  expect(start).not.toHaveBeenCalled();
});
