import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { PermissionMode } from '../../shared/security';
import type { ClientCommandRequest } from '../../shared/capabilities/types';
import type { ToolApproval } from './tool-approval';

// Only the private Portal transport can reach this handler. There is no unlink fallback.
export async function trashFile(
  request: ClientCommandRequest,
  signal: AbortSignal,
  approval: ToolApproval,
  mode: () => PermissionMode,
  trash: (file: string) => Promise<void>,
) {
  const value = JSON.parse(request.args);
  const { target, arguments: input } = value;
  if (
    value.tool !== 'portal_file_manage' ||
    input?.action !== 'trash' ||
    typeof target !== 'string' ||
    !path.isAbsolute(target)
  )
    throw new Error('Invalid trash request');
  const before = await lstat(target, { bigint: true });
  if (!before.isFile()) throw new Error('Only regular files can be trashed');
  const resolved = await realpath(target);
  const supervised = mode() === 'supervised';
  if (supervised || value.supervised) {
    const answer = await approval.request(
      { ...request, args: JSON.stringify({ ...value, livePermissionMode: true }) },
      signal,
    );
    if (answer !== 'allow-once')
      throw new Error(JSON.stringify({ error: 'approval_denied', retryable: false }));
  }
  if (
    input.expected_sha256 !== undefined &&
    (before.size > 10_485_760n ||
      createHash('sha256')
        .update(await readFile(target))
        .digest('hex') !== input.expected_sha256)
  )
    throw new Error('file_conflict: read the file again');
  const after = await lstat(target, { bigint: true });
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.ctimeNs !== after.ctimeNs ||
    resolved !== (await realpath(target)) ||
    (!supervised && mode() === 'supervised')
  )
    throw new Error('file_conflict: file or permissions changed during approval');
  signal.throwIfAborted();
  await trash(target);
  return JSON.stringify({ action: 'trash', path: target, status: 'completed' });
}
