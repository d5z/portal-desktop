import { it, expect, vi, onTestFinished } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile, rename, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ResourceAccess } from '../../desktop/main/portal/resource-access';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import type { ApprovalPrompt } from '../../desktop/main/chat/tool-approval';
import type { AccessDuration, LocationLevel } from '../../desktop/shared/security';
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'grant-'));
  const workspace = path.join(dir, 'workspace');
  const outside = path.join(dir, 'outside');
  await mkdir(workspace);
  await mkdir(outside);
  const owner = { workspace, subject: 'first', full: false, allowExec: true };
  let duration: AccessDuration = 'task';
  const confirm = vi.fn(async (p: ApprovalPrompt) => {
    p.duration?.(duration);
    return true;
  });
  const ctx: { turn?: AbortSignal; task?: string } = { turn: new AbortController().signal };
  const profile = path.join(dir, 'settings');
  await mkdir(profile);
  const access = new ResourceAccess(
    profile,
    () => owner,
    confirm,
    async () => ctx,
  );
  onTestFinished(async () => {
    access.close();
    await rm(dir, { recursive: true, force: true });
  });
  const run = (
    file: string,
    level: LocationLevel = 'write',
    create = false,
    strict = false,
    taskId?: string,
  ) =>
    access.authorize(
      { path: file, level, create },
      { signal: new AbortController().signal, title: '', detail: '', message: '', taskId },
      strict,
    );
  return {
    workspace,
    outside,
    owner,
    access,
    confirm,
    ctx,
    run,
    choose: (choice: AccessDuration) => {
      duration = choice;
    },
  };
}
it('covers only the workspace and honors a narrower read-only rule', async () => {
  const { workspace, outside, access, run, confirm, owner } = await fixture();
  const file = path.join(workspace, 'example');
  await writeFile(file, '');
  await run(file);
  await run(file, 'read');
  expect(confirm).not.toHaveBeenCalled();
  await access.set(file, 'read');
  await run(file);
  expect(confirm).toHaveBeenCalledOnce();
  await access.edit(access.list()[0].id, 'write');
  await run(file);
  await access.edit(access.list()[0].id);
  expect(access.list()).toEqual([]);
  owner.full = true;
  await run(outside);
  expect(confirm).toHaveBeenCalledOnce();
});
it('offers just the new directory, serializes overlapping decisions and rechecks after commit', async () => {
  const { outside, run, confirm, access } = await fixture();
  const folder = path.join(outside, 'new');
  const file = path.join(folder, 'one');
  const results = await Promise.all([
    run(file, 'write', true),
    run(path.join(folder, 'two'), 'write', true),
  ]);
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0][0].location).toMatchObject({
    folder: true,
    path: path.join(await realpath(outside), 'new'),
  });
  await mkdir(folder);
  const first = results.find((value) => value.startsWith('allow-once:'))!;
  await access.committed(first.slice('allow-once:'.length));
  await run(file, 'write', true);
  await run(path.join(folder, 'child', 'new'), 'write', true);
  expect(confirm).toHaveBeenCalledOnce();
  await run(path.join(outside, 'neighbor'), 'write', true);
  expect(confirm).toHaveBeenCalledTimes(2);
});
it('rebinds only a committed save and isolates a permanent file grant by owner', async () => {
  const { outside, owner, run, access, confirm, choose, ctx } = await fixture();
  const file = path.join(outside, 'data.txt');
  const replace = async () => {
    await writeFile(file + '.tmp', 'next');
    await rename(file + '.tmp', file);
  };
  await writeFile(file, 'original');
  choose('always');
  const receipt = await run(file);
  await replace();
  await access.committed(receipt.slice('allow-once:'.length));
  ctx.turn = new AbortController().signal;
  await run(file);
  expect(confirm).toHaveBeenCalledOnce();
  owner.subject = 'second';
  expect(access.list()).toEqual([]);
  owner.subject = 'first';
  await replace();
  await run(file);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(access.list()).toHaveLength(1);
});

it('shares only a delegated turn and expires task rights on completion', async () => {
  const { outside, access, confirm, ctx, run } = await fixture();
  await run(outside);
  access.delegate('sub_job', ctx.turn);
  ctx.turn = undefined;
  ctx.task = 'sub_job';
  await run(outside, 'write', false, false, 'sub_job');
  expect(confirm).toHaveBeenCalledOnce();
  access.endTask('sub_job');
  await run(outside, 'write', false, false, 'sub_job');
  expect(confirm).toHaveBeenCalledTimes(2);
  ctx.task = 'item';
  await run(outside, 'write', false, true, 'sub_first');
  await run(outside, 'write', false, true, 'sub_retry');
  expect(confirm).toHaveBeenCalledTimes(3);
  access.endTask('item');
  await run(outside, 'write', false, true, 'sub_next');
  expect(confirm).toHaveBeenCalledTimes(4);
});
it('expires only the completed task even before the first access after restart', async () => {
  const { outside, ctx, run, access, confirm, choose } = await fixture();
  ctx.turn = undefined;
  for (const id of ['done', 'active']) {
    ctx.task = id;
    await run(outside, 'write', false, false, id);
  }
  choose('always');
  await run(path.dirname(outside), 'read');
  access.close();
  access.endTask('done');
  expect(access.list()).toHaveLength(1);
  confirm.mockClear();
  await run(outside, 'write', false, false, 'active');
  expect(confirm).not.toHaveBeenCalled();
  ctx.task = 'done';
  await run(outside, 'write', false, false, 'done');
  expect(confirm).toHaveBeenCalledOnce();
});

it('retires a pending file card with its originating turn', async () => {
  const { outside, ctx, run, confirm } = await fixture();
  const turn = new AbortController();
  ctx.turn = turn.signal;
  const dialogs = new ApprovalDialogs(() => {});
  confirm.mockImplementation((prompt) => dialogs.request(prompt));
  const result = run(outside);
  await vi.waitFor(() => expect(dialogs.current()).not.toBeNull());
  turn.abort();
  expect(dialogs.current()).toBeNull();
  await expect(result).rejects.toThrow();
});

it('counts queued tasks as waiting until full access resolves both without another card', async () => {
  const { ctx, access, outside, run, confirm, owner } = await fixture();
  ctx.turn = undefined;
  let release!: (allowed: boolean) => void;
  confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (release = resolve)));
  const a = run(outside, 'read', false, false, 'first');
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  const b = run(outside, 'write', false, false, 'next');
  await vi.waitFor(() => expect(access.taskWaitSince('next')).toBeDefined());
  expect(access.taskWaitSince('first')).toBeDefined();
  owner.full = true;
  release(true);
  expect(await Promise.all([a, b])).toEqual(['allow-once', 'allow-once']);
  expect(confirm).toHaveBeenCalledOnce();
  expect(access.taskWaitSince('first')).toBeUndefined();
  expect(access.taskWaitSince('next')).toBeUndefined();
});

it('reports the actual temporary lifetime without synthesizing a task from the scene', async () => {
  const { ctx, confirm, outside, run } = await fixture();
  await run(outside);
  ctx.turn = undefined;
  await run(outside);
  ctx.task = 'item';
  await run(outside, 'write', false, false, 'sub_run');
  expect(confirm.mock.calls.map(([p]) => p.location?.temporaryScope)).toEqual([
    'turn',
    'once',
    undefined,
  ]);
});

it('never persists a request decision into the next chat turn', async () => {
  const { outside, ctx, confirm, run, choose } = await fixture();
  choose('request');
  await run(outside);
  await run(outside);
  expect(confirm).toHaveBeenCalledOnce();
  ctx.turn = new AbortController().signal;
  await run(outside);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it('distinguishes file writes from sandbox execution and honors the switch and read-only descendants', async () => {
  const { workspace, outside, access, run, confirm, owner } = await fixture();
  await run(workspace, 'execute');
  expect(confirm).not.toHaveBeenCalled();
  const file = path.join(outside, 'example');
  await writeFile(file, 'content');
  await access.set(file, 'write');
  await run(outside, 'execute');
  await run(outside, 'execute');
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0][0].location?.level).toBe('execute');
  await run(file);
  expect(confirm).toHaveBeenCalledOnce();
  await access.set(file, 'read');
  await expect(run(outside, 'execute')).rejects.toThrow();
  owner.allowExec = false;
  owner.full = true;
  await expect(run(workspace, 'execute')).rejects.toThrow();
  expect(confirm).toHaveBeenCalledOnce();
});
it('requires both source read and destination create or one exact copy decision', async () => {
  const { workspace, outside, access, confirm, owner } = await fixture();
  const local = path.join(workspace, 'local');
  const remote = path.join(outside, 'remote');
  const target = path.join(workspace, 'dest', 'copy');
  await mkdir(path.dirname(target));
  await writeFile(local, 'a');
  await writeFile(remote, 'b');
  const copy = (file: string) =>
    access.authorize(
      { path: file, level: 'read', copyTo: target },
      { signal: new AbortController().signal, title: '', detail: '', message: '' },
      false,
    );
  await copy(local);
  expect(confirm).not.toHaveBeenCalled();
  await access.set(path.dirname(target), 'read');
  await copy(local);
  expect(confirm).toHaveBeenCalledOnce();
  confirm.mockResolvedValueOnce(false);
  expect(await copy(remote)).toBe('deny');
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(confirm.mock.calls[1][0].duration).toBeUndefined();
  await access.edit(access.list()[0].id, 'write');
  await copy(remote);
  expect(confirm).toHaveBeenCalledTimes(3);
  await access.set(remote, 'read');
  await copy(remote);
  owner.full = true;
  await copy(path.join(outside, 'another'));
  expect(confirm).toHaveBeenCalledTimes(3);
});

it('narrows only blocked mounts and never crosses a read-only path', async () => {
  const { workspace, outside, access, confirm, owner } = await fixture();
  const clean = path.join(workspace, 'project');
  const protectedDir = path.join(workspace, 'inputs');
  const nested = path.join(protectedDir, 'nested');
  await mkdir(clean);
  await mkdir(nested, { recursive: true });
  const execute = (workdir: string) =>
    access.authorize(
      { path: workspace, level: 'execute', directory: true, workdir },
      { signal: new AbortController().signal, title: '', detail: '', message: '' },
      false,
    );
  expect(await execute(clean)).toBe('allow-once');
  await access.set(protectedDir, 'read');
  expect(await execute(clean)).toBe('allow-workdir');
  for (const unsafe of [workspace, protectedDir, nested, outside])
    await expect(execute(unsafe)).rejects.toThrow();
  owner.full = true;
  expect(await execute(clean)).toBe('allow-once');
  expect(confirm).not.toHaveBeenCalled();
});

it('narrows to a safe Pi project child without granting execution outside the workspace', async () => {
  const { workspace, outside, access, confirm, ctx } = await fixture();
  ctx.turn = undefined;
  ctx.task = 'item';
  for (const root of [workspace, outside]) {
    const project = path.join(root, 'project');
    const inputs = path.join(project, 'inputs');
    const build = path.join(project, 'build');
    await mkdir(inputs, { recursive: true });
    await mkdir(build);
    await access.set(inputs, 'read');
    const run = (workdir: string) =>
      access.authorize(
        { path: project, level: 'execute', directory: true, workdir },
        {
          signal: new AbortController().signal,
          title: '',
          detail: '',
          message: '',
          taskId: 'sub_pi',
        },
        false,
      );
    for (const denied of [root, project, inputs]) await expect(run(denied)).rejects.toThrow();
    expect(await run(build)).toBe('allow-workdir');
    expect(await run(build)).toBe('allow-workdir');
    if (root === workspace) expect(confirm).not.toHaveBeenCalled();
    else {
      expect(confirm).toHaveBeenCalledOnce();
      expect(confirm.mock.calls[0][0].location).toMatchObject({
        path: await realpath(build),
        level: 'execute',
      });
    }
  }
});

it('persists execution only after explicit approval and revokes it on downgrade', async () => {
  const { outside, access, choose, run, confirm, ctx } = await fixture();
  await access.set(outside, 'write');
  choose('always');
  await run(outside, 'execute');
  ctx.turn = new AbortController().signal;
  await run(outside, 'execute');
  expect(confirm).toHaveBeenCalledOnce();
  const saved = access.list();
  expect(saved).toHaveLength(1);
  expect(saved[0].level).toBe('execute');
  await access.edit(saved[0].id, 'write');
  await run(outside, 'execute');
  expect(confirm).toHaveBeenCalledTimes(2);
});
