import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export function workCLIPath(nodeDirectory?: string) {
  const windows = process.platform === 'win32';
  return [
    ...new Set(
      [
        nodeDirectory,
        ...(process.env.PATH || '').split(path.delimiter),
        path.join(os.homedir(), '.local', 'bin'),
        process.env.PNPM_HOME,
        path.join(os.homedir(), '.npm-global', 'bin'),
        ...(windows
          ? [
              process.env.APPDATA && path.join(process.env.APPDATA, 'npm'),
              process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'agy', 'bin'),
            ]
          : ['/opt/homebrew/bin', '/usr/local/bin']),
      ].filter((dir): dir is string => !!dir && path.isAbsolute(dir)),
    ),
  ];
}

export async function probeWorkCLI(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeout = 5000,
) {
  const { stdout } = await promisify(execFile)(program, [...args, '--version'], {
    env,
    timeout,
    windowsHide: true,
  });
  return stdout.match(/\bv?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/)?.[1];
}

export function antigravityProcessEnvironment(env: NodeJS.ProcessEnv) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return env;
  const key = 'AGY_CLI_DISABLE_AUTO_UPDATE';
  if (
    Object.entries(env).some(
      ([name, value]) =>
        value !== undefined && (process.platform === 'win32' ? name.toUpperCase() : name) === key,
    )
  )
    return env;
  return { ...env, [key]: 'true' };
}

/** A managed CLI may be outside the user's terminal PATH. */
export function workCLILoginCommand(program: string, args: string[] = []) {
  const command = [program, ...args];
  if (process.platform === 'win32') {
    // PowerShell accepts typographic single quotes as delimiters too.
    return (
      '& ' + command.map((arg) => "'" + arg.replace(/['\u2018-\u201B]/g, '$&$&') + "'").join(' ')
    );
  }
  return command.map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');
}
