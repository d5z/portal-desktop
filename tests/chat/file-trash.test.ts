import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect, it, vi } from 'vitest';
import { trashFile } from '../../desktop/main/chat/file-trash';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';

it('follows full access outside the workspace and still checks the reviewed file version', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portal-trash-'));
  const target = path.join(dir, 'draft.txt');
  try {
    await writeFile(target, 'original');
    const trash = vi.fn(async () => {});
    const prompt = vi.fn(async () => false);
    const approval = new ToolApproval(() => 'full-access', prompt);
    const run = (expected_sha256?: string) => trashFile({
      verb: 'file-trash',
      endpoint: 'fixture',
      args: JSON.stringify({
        workspace: path.join(dir, 'workspace'), target, tool: 'portal_file_manage',
        isolation: 'file-scope', supervised: true, arguments: { action: 'trash', path: target, expected_sha256 },
      }),
    }, new AbortController().signal, approval, () => 'full-access', trash);
    await expect(run('0'.repeat(64))).rejects.toThrow('file_conflict');
    expect(trash).not.toHaveBeenCalled();
    await run();
    expect(trash).toHaveBeenCalledWith(target);
    expect(prompt).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('only trashes the reviewed regular file and never unlinks on failure', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'portal-trash-'));
  const target = path.join(workspace, 'target');
  try {
    await writeFile(target, 'original');
    const request = {
      verb: 'file-trash',
      endpoint: 'fixture',
      args: JSON.stringify({
        workspace,
        tool: 'portal_file_manage',
        target,
        arguments: { action: 'trash', path: target },
      }),
    };
    const trash = vi.fn(async () => {
      throw new Error('trash unavailable');
    });
    const run = (prompt: () => Promise<boolean>) =>
      trashFile(
        request,
        new AbortController().signal,
        new ToolApproval(() => 'supervised', prompt),
        () => 'supervised',
        trash,
      );
    await expect(run(async () => false)).rejects.toThrow('approval_denied');
    await expect(
      run(async () => {
        await writeFile(target, 'different');
        return true;
      }),
    ).rejects.toThrow('file_conflict');
    expect(trash).not.toHaveBeenCalled();
    await expect(run(async () => true)).rejects.toThrow('trash unavailable');
    expect(trash).toHaveBeenCalledTimes(1);
    expect(await readFile(target, 'utf8')).toEqual('different');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
