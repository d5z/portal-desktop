import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { removeFile, renameFile, renameFileSync, fileDiagnostics } from '../../desktop/main/platform/file-operations';
import { windowsExecutable } from '../../desktop/main/platform/windows';

it.skipIf(process.platform !== 'win32')('captures the original API and code when a directory denies listing its children', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-enumeration-'));
  const setListDenied = (denied: boolean) => {
    const script = `$ErrorActionPreference='Stop'
      $dir=Get-Item -LiteralPath $env:PORTAL_TEST_DIR
      $acl=$dir.GetAccessControl()
      $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
      $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'ListDirectory','Deny')
      if ($env:PORTAL_TEST_DENY -eq '1') { $acl.AddAccessRule($rule) } else { $acl.RemoveAccessRuleSpecific($rule) }
      $dir.SetAccessControl($acl)`;
    execFileSync(windowsExecutable('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, env: { ...process.env, PORTAL_TEST_DIR: directory, PORTAL_TEST_DENY: denied ? '1' : '0' },
    });
  };
  try {
    await writeFile(path.join(directory, 'child'), 'data');
    setListDenied(true);
    try {
      await expect(removeFile(directory, { recursive: true, force: true })).rejects.toMatchObject({
        failure: { operation: 'delete', syscall: 'readdir', win32Api: 'FindFirstFileW', win32Code: 5, path: directory, win32Message: expect.any(String) },
      });
    } finally { setListDenied(false); }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== 'win32')('logs the failing Win32 API, system message and actual paths for a sharing violation and a missing destination directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-native-files-'));
  const sourceDir = path.join(root, '暂存 A'), destinationDir = path.join(root, 'next');
  const file = path.join(sourceDir, "Being's 文件.dat");
  const renamed = path.join(sourceDir, 'renamed.dat'), moved = path.join(destinationDir, 'moved.dat');
  const log = new ClientErrorLog(root);
  const previousReporter = fileDiagnostics.report;
  fileDiagnostics.report = (context, error, fields) => { log.report(context, error, undefined, fields); };
  try {
    await mkdir(sourceDir); await mkdir(destinationDir); await writeFile(file, 'data');
    // A separate process keeps a real handle without FILE_SHARE_DELETE. Ask
    // Windows independently for the localized ERROR_SHARING_VIOLATION message.
    const script = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
      $stream=[IO.File]::Open($env:PORTAL_LOCK_TEST_FILE,'Open','Read','Read');
      try { [Console]::WriteLine([ComponentModel.Win32Exception]::new(32).Message); [Console]::ReadLine() | Out-Null }
      finally { $stream.Dispose() }`;
    const holder = spawn(windowsExecutable('powershell'), ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, env: { ...process.env, PORTAL_LOCK_TEST_FILE: file }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = once(holder, 'close');
    const lines = createInterface({ input: holder.stdout });
    try {
      const { value: systemMessage } = await lines[Symbol.asyncIterator]().next();
      expect(systemMessage).toBeTruthy();
      const sharing = { win32Code: 32, win32Message: systemMessage, path: file };
      await expect(removeFile(sourceDir, { recursive: true, force: true })).rejects.toMatchObject({
        failure: { ...sharing, operation: 'delete', win32Api: 'DeleteFileW', syscall: 'unlink' },
      });
      expect(() => renameFileSync(file, renamed)).toThrow();
      await expect(renameFile(file, moved)).rejects.toMatchObject({
        failure: { ...sharing, operation: 'move', win32Api: 'MoveFileExW', dest: moved },
      });
      await log.flush();
      const records = (await readFile(log.file, 'utf8')).split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
      for (const [operation, dest] of [['delete', null], ['rename', renamed], ['move', moved]]) {
        expect(records).toContainEqual(expect.objectContaining({ ...sharing, operation, dest }));
      }
    } finally { holder.stdin.end('\n'); await closed; lines.close(); }

    const missing = path.join(root, 'missing', 'dest');
    await expect(renameFile(file, missing)).rejects.toMatchObject({ failure: { win32Code: 3, path: file, dest: missing } });
    await writeFile(renamed, 'old'); await renameFile(file, renamed); await renameFile(renamed, moved);
    expect(await readFile(moved, 'utf8')).toBe('data');
    await symlink(destinationDir, path.join(sourceDir, 'linked-directory'), 'junction');
    const readonly = path.join(sourceDir, 'readonly'); await writeFile(readonly, 'old'); await chmod(readonly, 0o444);
    await removeFile(sourceDir, { recursive: true, force: true });
    await removeFile(sourceDir, { recursive: true, force: true });
    expect(await readFile(moved, 'utf8')).toBe('data');
  } finally {
    fileDiagnostics.report = previousReporter; await log.flush();
    await rm(root, { recursive: true, force: true });
  }
});
