import { mkdir, mkdtemp, readFile, rename, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSystemErrorMessage } from 'node:util';
import { expect, it, vi } from 'vitest';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { fileDiagnostics, removeFile, renameFile, renameFileSync } from '../../desktop/main/platform/file-operations';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

it('records macOS file failures at the operation boundary even when callers ignore the exception', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-files-'));
  const log = new ClientErrorLog(root);
  const previous = fileDiagnostics.report;
  // On macOS these are native Darwin operations. Other hosts exercise the
  // same reporting branch with their own filesystem and system messages.
  const platform = process.platform === 'darwin' ? undefined : vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
  fileDiagnostics.report = (context, error, fields) => { log.report(context, error, undefined, fields); };
  try {
    const folder = path.join(root, '运行 A');
    const missing = path.join(folder, 'missing');
    const renamed = path.join(folder, 'renamed');
    const moved = path.join(root, 'moved');
    await mkdir(folder);
    await renameFile(missing, moved).catch(() => {});
    try { renameFileSync(missing, renamed); } catch { /* The log must survive this catch. */ }
    await removeFile(folder).catch(() => {}); // Node SystemError with nested info (EISDIR).
    await removeFile(missing, { force: true }); // Successful no-op.

    const nested = Object.assign(new Error('child inaccessible'), {
      syscall: 'unlink', code: 'EACCES', errno: -os.constants.errno.EACCES, path: Buffer.from(missing),
    });
    vi.mocked(rm).mockRejectedValueOnce(nested);
    await expect(removeFile(folder, { recursive: true })).rejects.toBe(nested);
    const linkedTarget = path.join(folder, 'nested');
    await mkdir(linkedTarget);
    const link = path.join(root, 'link');
    await symlink(linkedTarget, link, 'junction');
    // Keep the literal ".." in the actual syscall. On macOS link/.. is
    // the target's parent (folder), while lexical normalization yields root.
    const viaLink = [link, '..', 'absent'].join(path.sep);
    const toLink = [link, '..', 'next'].join(path.sep);
    // Windows Node can normalize its error.path even though the caller
    // supplied "..". The log must retain both sources of information.
    const nativePath = await rename(viaLink, toLink).then(() => undefined, (err: NodeJS.ErrnoException) => err.path);
    expect(nativePath).toBeTruthy();
    await renameFile(viaLink, toLink).catch(() => {});
    await renameFile(viaLink, path.join(root, 'next')).catch(() => {});
    await log.flush();
    const text = await readFile(log.file, 'utf8');
    expect(text.match(/\[macos-file-operation\]/g)).toHaveLength(6);
    const entries = text.split('\n').filter(line => line.startsWith('{"operation"')).map(line => JSON.parse(line));
    expect(entries).toHaveLength(6);
    for (const [operation, dest] of [['rename', toLink], ['move', path.join(root, 'next')]]) {
      expect(entries).toContainEqual(expect.objectContaining({ operation, requestedPath: viaLink, path: nativePath, dest }));
    }
    for (const [operation, dest] of [['rename', renamed], ['move', moved]]) {
      const record = entries.find(entry => entry.operation === operation);
      expect(record).toMatchObject({ path: missing, dest, syscall: 'rename', code: 'ENOENT', posixErrno: Math.abs(record.errno) });
      expect(record.systemMessage).toBe(getSystemErrorMessage(record.errno));
      if (!platform) expect(record.posixErrno).toBe(os.constants.errno.ENOENT);
    }
    expect(entries).toContainEqual(expect.objectContaining({
      operation: 'delete', path: folder, syscall: 'rm', code: 'EISDIR', posixErrno: os.constants.errno.EISDIR, systemMessage: expect.any(String),
    }));
    expect(entries).toContainEqual(expect.objectContaining({
      operation: 'delete', path: missing, requestedPath: folder, syscall: 'unlink', code: nested.code, errno: nested.errno,
      posixErrno: os.constants.errno.EACCES,
    }));
  } finally {
    platform?.mockRestore();
    fileDiagnostics.report = previous;
    await log.flush();
    await rm(root, { recursive: true, force: true });
  }
});
