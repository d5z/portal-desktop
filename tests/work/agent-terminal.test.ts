import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openAgentTerminal } from '../../desktop/main/agent-bridge/terminal';
import { windowsExecutable } from '../../desktop/main/platform/windows';

const run = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
  access: vi.fn(),
  writeFile: vi.fn(),
  unlink: vi.fn(),
}));
vi.mock('node:child_process', () => ({ execFile: run.execFile, spawn: run.spawn }));
vi.mock('node:fs/promises', () => ({
  access: run.access,
  writeFile: run.writeFile,
  unlink: run.unlink,
}));

const original = process.platform;
const platform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value });
const secret = 'fixture-secret-not-for-terminals';
const configDirs = {
  CODEX_HOME: '/tmp/home/.codex',
  CLAUDE_CONFIG_DIR: '/tmp/Claude work',
  GEMINI_CLI_HOME: '/tmp/Gemini $(echo fake)',
};
const env = {
  PATH: '/managed node/bin:/usr/bin:.:relative',
  HOME: '/tmp/home',
  ...configDirs,
  OPENAI_API_KEY: secret,
  ANTHROPIC_API_KEY: secret,
  GEMINI_API_KEY: secret,
  NODE_OPTIONS: secret,
  CUSTOM_CREDENTIAL: secret,
};

beforeEach(() => {
  run.access.mockResolvedValue(undefined);
  run.writeFile.mockResolvedValue(undefined);
  run.unlink.mockResolvedValue(undefined);
  run.execFile.mockImplementation((_file, _args, _options, done) => done(null, ''));
});

afterEach(() => {
  platform(original);
  vi.resetAllMocks();
});

it('opens a separate macOS terminal with literal arguments and the selected Node search path', async () => {
  platform('darwin');
  const program = "/private/tmp/工作区/O'Brien; $(echo fake) /codex";
  await openAgentTerminal({ program, args: [], env }, ['login']);
  const [launcher, argv, options] = run.execFile.mock.calls[0];
  expect(launcher).toBe('/usr/bin/open');
  const [file, script, mode] = run.writeFile.mock.calls[0];
  expect(argv).toEqual(['-b', 'com.apple.Terminal', file]);
  expect(file).toMatch(/Being-[a-f0-9-]+\.command$/);
  expect(mode).toEqual({ mode: 0o700, flag: 'wx' });
  expect(script).toContain('/bin/unlink "$0" || exit 1');
  expect(script).toContain("'PATH=/managed node/bin:/usr/bin'");
  for (const [name, value] of Object.entries(configDirs))
    expect(script).toContain(`'${name}=${value}'`);
  expect(script).not.toContain(secret);
  if (original === 'darwin') {
    const { execFileSync } =
      await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const print = script
      .split('\n')
      .find((line: string) => line.startsWith('exec '))
      .replace("exec '/usr/bin/env'", "printf '%s\\n'");
    const values = execFileSync('/bin/sh', ['-c', print], { encoding: 'utf8' }).trim().split('\n');
    expect(values.slice(-2)).toEqual([program, 'login']);
  }
  expect(options.env).toEqual({
    HOME: env.HOME,
    ...configDirs,
    PATH: '/managed node/bin:/usr/bin',
  });
  expect(JSON.stringify([argv, options])).not.toContain(secret);
  expect(run.spawn).not.toHaveBeenCalled();
});

it('launches a visible no-profile PowerShell with UTF-16 arguments and the trusted Node executable', async () => {
  platform('win32');
  const script = "C:\\用户\\O'Brien’s $app; (temp)\\gemini.js";
  const runtime = 'C:\\Node Tools\\node.exe';
  run.access.mockImplementation(async (file) => {
    if (file !== runtime && file !== script) throw new Error('missing');
  });
  await openAgentTerminal(
    {
      program: 'node.exe',
      args: [script],
      env: {
        ...env,
        Path: 'C:\\incorrect',
        PATH: '.;unsafe;C:\\missing;C:\\Node Tools',
      },
    },
    [],
  );
  const [launcher, argv, options] = run.execFile.mock.calls[0];
  expect(launcher).toBe(windowsExecutable('powershell.exe'));
  expect(argv.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
  expect(argv[3]).toContain('Start-Process');
  expect(argv[3]).toContain('-WindowStyle Normal');
  const encoded = /-NoProfile -NoExit -EncodedCommand ([\w+/=]+)/.exec(argv[3])![1];
  expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(
    "& 'C:\\Node Tools\\node.exe' 'C:\\用户\\O''Brien’’s $app; (temp)\\gemini.js'",
  );
  expect(options.env.PATH).toMatch(/^C:\\missing;C:\\Node Tools;/);
  expect(options.env.Path).toBeUndefined();
  expect(options.env).toMatchObject(configDirs);
  expect(JSON.stringify([argv, options])).not.toContain(secret);
});

it.each([
  ['/usr/bin/x-terminal-emulator', '-e'],
  ['/usr/bin/gnome-terminal', '--'],
])(
  'passes Linux CLI arguments directly to %s and releases the launcher on spawn',
  async (terminal, flag) => {
    platform('linux');
    const program = '/opt/Tool Path/agy';
    run.access.mockImplementation(async (file) => {
      if (file !== terminal && file !== program) throw new Error('missing');
    });
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    run.spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
    await openAgentTerminal({ program, args: [], env: { ...env, DISPLAY: ':1' } }, ['login']);
    const [launcher, argv, options] = run.spawn.mock.calls[0];
    expect(launcher).toBe(terminal);
    expect(argv).toEqual([flag, program, 'login']);
    expect(options).toMatchObject({
      detached: true,
      shell: false,
      stdio: 'ignore',
      env: { DISPLAY: ':1', ...configDirs },
    });
    expect(JSON.stringify([argv, options])).not.toContain(secret);
    expect(child.unref).toHaveBeenCalledTimes(1);
  },
);

it('rejects relative executables, terminal control characters, and unavailable targets', async () => {
  platform('darwin');
  for (const program of ['codex', '/tmp/safe\nother', '/tmp/a\tb']) {
    await expect(openAgentTerminal({ program, args: [], env }, [])).rejects.toMatchObject({
      status: 502,
    });
  }
  for (const key of Object.keys(configDirs)) {
    await expect(
      openAgentTerminal({ program: '/tmp/cli', args: [], env: { ...env, [key]: '/tmp/\n' } }, []),
    ).rejects.toMatchObject({ status: 502 });
  }
  run.access.mockRejectedValue(new Error(secret));
  await expect(
    openAgentTerminal({ program: '/missing/agy', args: [], env }, []),
  ).rejects.toMatchObject({ status: 502 });
  platform('win32');
  await expect(
    openAgentTerminal(
      { program: 'node.exe', args: ['C:\\gemini.js'], env: { PATH: '.;relative' } },
      [],
    ),
  ).rejects.toMatchObject({ status: 502 });
  expect(run.execFile).not.toHaveBeenCalled();
  expect(run.spawn).not.toHaveBeenCalled();
});

it('does not expose native launcher diagnostics or report a failed launch as a sign-in', async () => {
  platform('darwin');
  run.execFile.mockImplementationOnce((_file, _argv, _options, done) => done(new Error(secret)));
  const command = { program: '/private/cli', args: [], env: { ...env, DISPLAY: ':0' } };
  const request = openAgentTerminal(command, []);
  await expect(request).rejects.toMatchObject({ status: 502 });
  await expect(request).rejects.not.toThrow(secret);
  expect(run.unlink).toHaveBeenCalledWith(run.writeFile.mock.calls[0][0]);
  platform('linux');
  run.spawn.mockImplementation(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('error', new Error(secret)));
    return child;
  });
  await expect(openAgentTerminal(command, [])).rejects.toMatchObject({ status: 502 });
});
