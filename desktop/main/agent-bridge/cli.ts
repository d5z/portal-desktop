import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export function workCLIPath(nodeDirectory?: string) {
  const windows = process.platform === 'win32';
  return [...new Set([
    ...(process.env.PATH || '').split(path.delimiter), nodeDirectory,
    path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.npm-global', 'bin'),
    ...(windows ? [process.env.APPDATA && path.join(process.env.APPDATA, 'npm'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'agy', 'bin')]
      : ['/opt/homebrew/bin', '/usr/local/bin']),
  ].filter((dir): dir is string => !!dir && path.isAbsolute(dir)))];
}

export async function probeWorkCLI(program: string, args: string[], env: NodeJS.ProcessEnv, timeout = 5000) {
  const { stdout } = await promisify(execFile)(program, [...args, '--version'], { env, timeout, windowsHide: true });
  return stdout.match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0];
}

/** A managed CLI may be outside the user's terminal PATH. */
export function workCLILoginCommand(program: string, args: string[] = []) {
  const command = [program, ...args];
  if (process.platform === 'win32') return '& ' + command.map(arg => "'" + arg.replaceAll("'", "''") + "'").join(' ');
  return command.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');
}
