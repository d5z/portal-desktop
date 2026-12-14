import { execFile, execFileSync } from 'node:child_process';
import { renameSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { getSystemErrorMessage, promisify } from 'node:util';
import windowsInstaller from '../../windows-installer.json';

const execute = promisify(execFile);
const helper = () => path.join(fileDiagnostics.directory, windowsInstaller.fileOperationsHelper);

interface Win32Failure {
  operation: 'delete' | 'rename' | 'move';
  syscall: string;
  path: string;
  dest: string | null;
  win32Api: string;
  win32Code: number;
  win32Message: string;
}

// Keep existing Node-facing guidance and retry semantics. The OS code and its
// localized message are always taken verbatim from the failed native operation.
const nodeCodes = new Map<number, string>([
  [2, 'ENOENT'],
  [3, 'ENOENT'],
  [5, 'EPERM'],
  [17, 'EXDEV'],
  [32, 'EBUSY'],
  [33, 'EBUSY'],
  [80, 'EEXIST'],
  [112, 'ENOSPC'],
  [145, 'ENOTEMPTY'],
  [183, 'EEXIST'],
]);
export class Win32FileError extends Error {
  readonly code?: string;
  constructor(readonly failure: Win32Failure) {
    super(`${failure.win32Api} (${failure.win32Code}): ${failure.win32Message}`);
    this.code = nodeCodes.get(failure.win32Code);
  }
}

// Standalone Node tools use the prepared development resources. The Electron
// entry point supplies the native resource directory for the running app.
export const fileDiagnostics: {
  directory: string;
  report?: (
    context: 'windows-file-operation' | 'macos-file-operation',
    error: unknown,
    fields?: Record<string, unknown>,
  ) => void;
} = {
  directory: path.resolve('resources'),
};

function displayPath(file: string) {
  return file.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
}
function failed(error: unknown): never {
  const child = error as { code?: string | number; status?: number; stdout?: string };
  if ((child.code !== 1 && child.status !== 1) || !child.stdout?.trim()) throw error;
  const native: Win32Failure = JSON.parse(child.stdout);
  native.path = displayPath(native.path);
  if (native.dest) native.dest = displayPath(native.dest);
  const failure = new Win32FileError(native);
  fileDiagnostics.report?.('windows-file-operation', failure);
  throw failure;
}
function moveArgs(source: string, destination: string) {
  const from = path.toNamespacedPath(path.resolve(source)),
    to = path.toNamespacedPath(path.resolve(destination));
  const sameParent = path.dirname(from).toLowerCase() === path.dirname(to).toLowerCase();
  return [sameParent ? 'rename' : 'move', from, to];
}

function reportMacFailure(error: unknown, source: string, destination?: string): never {
  if (process.platform === 'darwin' && fileDiagnostics.report) {
    const native = error as NodeJS.ErrnoException & { info?: NodeJS.ErrnoException };
    // Node SystemError (e.g. ERR_FS_EISDIR) carries the underlying POSIX
    // fields in info. Ordinary filesystem errors expose libuv's negated errno.
    const system = native.info ?? native;
    const posixErrno =
      typeof system.errno === 'number' && system.errno !== 0 ? Math.abs(system.errno) : undefined;
    const failedPath = Buffer.isBuffer(system.path) ? system.path.toString() : system.path;
    // Preserve the arguments seen by the filesystem. On POSIX a symlink
    // followed by ".." can refer to a different parent than path.resolve().
    const operation =
      destination === undefined
        ? 'delete'
        : path.dirname(source) === path.dirname(destination)
          ? 'rename'
          : 'move';
    fileDiagnostics.report('macos-file-operation', error, {
      operation,
      path: failedPath ?? source,
      requestedPath: source,
      dest: destination,
      syscall: system.syscall,
      code: system.code,
      errno: system.errno,
      posixErrno,
      systemMessage:
        native.info?.message ??
        (posixErrno === undefined ? native.message : getSystemErrorMessage(-posixErrno)),
    });
  }
  throw error;
}

export async function renameFile(source: string, destination: string) {
  if (process.platform !== 'win32')
    return rename(source, destination).catch((error) =>
      reportMacFailure(error, source, destination),
    );
  await execute(helper(), moveArgs(source, destination), {
    windowsHide: true,
    encoding: 'utf8',
  }).catch(failed);
}
export function renameFileSync(source: string, destination: string) {
  if (process.platform !== 'win32') {
    try {
      return renameSync(source, destination);
    } catch (error) {
      reportMacFailure(error, source, destination);
    }
  }
  try {
    execFileSync(helper(), moveArgs(source, destination), {
      windowsHide: true,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch (error) {
    failed(error);
  }
}
export async function removeFile(
  file: string,
  options: { recursive?: boolean; force?: boolean } = {},
) {
  if (process.platform !== 'win32')
    return rm(file, options).catch((error) => reportMacFailure(error, file));
  await execute(
    helper(),
    [
      'delete',
      path.toNamespacedPath(path.resolve(file)),
      String(!!options.recursive),
      String(!!options.force),
    ],
    { windowsHide: true, encoding: 'utf8' },
  ).catch(failed);
}

export async function writeFileAtomically(file: string, contents: string | Buffer, mode = 0o600) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  const handle = await open(temp, 'wx', mode);
  try {
    await handle.writeFile(contents);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await renameFile(temp, file);
  if (process.platform !== 'win32') {
    const parent = await open(path.dirname(file), 'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  }
}
