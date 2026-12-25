import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { t } from '../locales/subagent';
import { windowsEnvironment, windowsExecutable } from '../platform/windows';
import { AgentError } from './protocol';
import { workCLILoginCommand } from './cli';

async function executable(candidates: string[]) {
  for (const file of candidates) {
    if (
      await access(file, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
}

// Only the main process supplies the selected executable and fixed arguments.
// Resolves when the terminal accepts the launch, before any interactive sign-in.
export async function openAgentTerminal(
  command: { program: string; args: string[]; env: NodeJS.ProcessEnv },
  extraArgs: string[],
): Promise<void> {
  const failure = new AgentError(t('terminalLaunchFailed'));
  const windows = process.platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const args = [...command.args, ...extraArgs];
  const allowed =
    /^(NO_COLOR|PATH|HOME|USER|LOGNAME|LANG|LC_ALL|LC_CTYPE|TMPDIR|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|SYSTEMROOT|SYSTEMDRIVE|USERPROFILE|HOMEDRIVE|HOMEPATH|TEMP|TMP|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PATHEXT)$/i;
  const cliSettings =
    /^(CODEX_HOME|CLAUDE_CONFIG_DIR|GEMINI_CLI_HOME|AGY_CLI_DISABLE_AUTO_UPDATE)$/;
  const env: NodeJS.ProcessEnv = {};
  const assignments: string[] = [];
  for (const [key, value] of Object.entries(command.env)) {
    if (value && cliSettings.test(windows ? key.toUpperCase() : key))
      assignments.push(`${key}=${value}`);
    else if (!allowed.test(key)) continue;
    env[key] = value;
  }
  const directories = (command.env.PATH ?? env.Path ?? '')
    .split(paths.delimiter)
    .filter(paths.isAbsolute);
  env.PATH = directories.join(paths.delimiter);
  let program: string | undefined = command.program;
  // The Windows Gemini npm shim resolves to node.exe plus an absolute script path.
  if (windows && program === 'node.exe' && command.args[0] && paths.isAbsolute(command.args[0])) {
    program = await executable(directories.map((directory) => paths.join(directory, 'node.exe')));
  }
  if (
    !program ||
    !paths.isAbsolute(program) ||
    [program, ...args, env.PATH, ...assignments].some((value) => /\p{Cc}/u.test(value))
  )
    throw failure;
  const options = { env, cwd: os.homedir(), timeout: 30_000, windowsHide: true };
  let createdFile: string | undefined;
  try {
    await access(program, constants.X_OK);
    if (windows) {
      const script = workCLILoginCommand(program, args);
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      await promisify(execFile)(
        windowsExecutable('powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Start-Process -FilePath "$PSHOME\\powershell.exe" -WindowStyle Normal -ArgumentList '-NoProfile -NoExit -EncodedCommand ${encoded}' -ErrorAction Stop`,
        ],
        { ...options, env: windowsEnvironment(env, { PATH: env.PATH }) },
      );
    } else if (process.platform === 'darwin') {
      // Open a private, single-use document. Automating Terminal with Apple
      // events would require granting the desktop control over other windows.
      const file = path.join(os.tmpdir(), 'Being-' + randomUUID() + '.command');
      const line = workCLILoginCommand('/usr/bin/env', [
        '-u',
        'NODE_OPTIONS',
        '-u',
        'NODE_PATH',
        'PATH=' + env.PATH,
        ...(env.NO_COLOR === '1' ? ['NO_COLOR=1'] : []),
        ...assignments,
        program,
        ...args,
      ]);
      const script = [
        '#!/bin/sh',
        '/bin/unlink "$0" || exit 1',
        'cd "$HOME" || exit 1',
        'exec ' + line,
        '',
      ].join('\n');
      await writeFile(file, script, { mode: 0o700, flag: 'wx' });
      createdFile = file;
      await promisify(execFile)('/usr/bin/open', ['-b', 'com.apple.Terminal', file], options);
    } else {
      const terminal = await executable([
        '/usr/bin/x-terminal-emulator',
        '/usr/bin/gnome-terminal',
        '/usr/bin/konsole',
        '/usr/bin/xterm',
      ]);
      if (!terminal || (!env.DISPLAY && !env.WAYLAND_DISPLAY)) throw failure;
      const execute = terminal === '/usr/bin/gnome-terminal' ? '--' : '-e';
      await new Promise<void>((resolve, reject) => {
        const child = spawn(terminal, [execute, program, ...args], {
          env,
          cwd: options.cwd,
          detached: true,
          stdio: 'ignore',
          shell: false,
        });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
    }
  } catch {
    if (createdFile) await unlink(createdFile).catch(() => {});
    // Launcher errors can echo the command, arguments and stderr.
    throw failure;
  }
}
