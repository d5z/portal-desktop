import { mkdtemp, mkdir, realpath, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { WorkNetwork } from '../../desktop/main/work/network';

async function fixture() {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-registration-')));
  const runtime = { directory, endpoint: 'test', subject: 'one', workspace: directory };
  const open = () =>
    new WorkNetwork(
      () => 'beings://desktop/',
      () => ({ ...runtime }),
    );
  const input = { name: 'Example', directory: path.join(directory, 'selected') };
  await mkdir(input.directory);
  const signal = new AbortController().signal;
  const review = (answer: boolean | 'always') => ({
    submission: {},
    current: () => true,
    confirm: vi.fn(async () => answer),
  });
  return {
    open,
    input,
    review,
    signal,
    runtime,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

it('resolves the closest registered project outside chat without granting access to it or a sibling', async () => {
  const { open, input, review, signal, runtime, cleanup } = await fixture();
  runtime.workspace = path.join(runtime.directory, 'chat');
  const network = open();
  network.sceneIds = () => ['room'];
  const lookup = (target: string) =>
    network.projectSandbox(runtime.subject, 'room', path.toNamespacedPath(target), signal);
  try {
    const nested = path.join(input.directory, 'nested');
    await mkdir(nested);
    expect(await lookup(nested)).toBe('');
    for (const directory of [input.directory, nested]) {
      await network.reviewWork(
        'add-project ' + JSON.stringify({ name: path.basename(directory), directory }),
        'room',
        signal,
        review(true),
      );
    }
    expect(await lookup(path.join(nested, 'guide.md'))).toBe(nested);
    expect(await lookup(path.join(input.directory, 'other'))).toBe(input.directory);
    expect(await lookup(input.directory + '-other')).toBe('');
    expect(await network.workGrants()).toEqual([]);
    await expect(network.projectSandbox('other', 'room', nested, signal)).rejects.toThrow();
    await expect(network.projectSandbox('one', 'removed', nested, signal)).rejects.toThrow();
    runtime.subject = 'two';
    expect(await lookup(nested)).toBe('');
  } finally {
    await cleanup();
  }
});

it('returns a completed receipt only for its submission and never replays a directory creation', async () => {
  const { open, input, review, signal, cleanup } = await fixture();
  try {
    const network = open();
    const once = review(true);
    const create = {
      ...input,
      directory: path.join(input.directory, 'nested'),
      create_directory: true,
    };
    const first = await network.reviewWork(
      'add-project ' + JSON.stringify(create),
      'scene',
      signal,
      once,
    );
    expect(
      JSON.parse(
        await network.reviewWork('add-project ' + JSON.stringify(create), 'scene', signal, once),
      ),
    ).toEqual(JSON.parse(first));
    expect(once.confirm).toHaveBeenCalledTimes(1);
    expect(await network.projectGrants()).toEqual([]);
    const denied = review(false);
    expect(
      JSON.parse(
        await network.reviewWork('add-project ' + JSON.stringify(create), 'scene', signal, denied),
      ),
    ).toEqual({
      cancelled: true,
    });
    await rename(create.directory, create.directory + '-moved');
    once.confirm.mockResolvedValueOnce(false);
    expect(
      JSON.parse(
        await network.reviewWork('add-project ' + JSON.stringify(create), 'scene', signal, once),
      ),
    ).toEqual({
      cancelled: true,
    });
    await expect(realpath(create.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await cleanup();
  }
});

it('scopes a remembered registration to its owner, action, project and folder object after reopening', async () => {
  const { open, input, review, signal, runtime, cleanup } = await fixture();
  try {
    const first = JSON.parse(
      await open().reviewWork(
        'add-project ' + JSON.stringify(input),
        'scene',
        signal,
        review('always'),
      ),
    );
    const reopened = open();
    const denied = review(false);
    expect(
      JSON.parse(
        await reopened.reviewWork('add-project ' + JSON.stringify(input), 'scene', signal, denied),
      ),
    ).toEqual(first);
    expect(denied.confirm).not.toHaveBeenCalled();
    const [grant] = await reopened.projectGrants();
    expect(grant.directory).toEqual(input.directory);
    expect(first.project).not.toHaveProperty('registration');
    runtime.subject = 'two';
    expect(await reopened.projectGrants()).toEqual([]);
    await expect(reopened.revokeProjectGrant(grant.id)).rejects.toThrow();
    await reopened.reviewWork('add-project ' + JSON.stringify(input), 'scene', signal, denied);
    runtime.subject = 'one';
    await reopened.reviewWork(
      'attach-directory ' + JSON.stringify({ ...input, project_id: first.project.id }),
      'scene',
      signal,
      denied,
    );
    await reopened.reviewWork(
      'add-project ' + JSON.stringify({ ...input, name: 'Other' }),
      'scene',
      signal,
      denied,
    );
    await rename(input.directory, input.directory + '-old');
    await mkdir(input.directory);
    await reopened.reviewWork('add-project ' + JSON.stringify(input), 'scene', signal, denied);
    expect(denied.confirm).toHaveBeenCalledTimes(4);
    await reopened.revokeProjectGrant(grant.id);
    expect(await open().projectGrants()).toEqual([]);
  } finally {
    await cleanup();
  }
});

it('invalidates a pending decision on folder replacement or submission end before commit', async () => {
  const { open, input, review, signal, cleanup } = await fixture();
  try {
    const network = open();
    const stale = review('always');
    stale.confirm.mockImplementationOnce(async () => {
      await rename(input.directory, input.directory + '-old');
      await mkdir(input.directory);
      return 'always' as const;
    });
    await expect(
      network.reviewWork('add-project ' + JSON.stringify(input), 'scene', signal, stale),
    ).rejects.toThrow();
    stale.confirm.mockImplementationOnce(async () => {
      stale.current = () => false;
      return 'always' as const;
    });
    await expect(
      network.reviewWork('add-project ' + JSON.stringify(input), 'scene', signal, stale),
    ).rejects.toThrow();
    expect(await network.projectGrants()).toEqual([]);
  } finally {
    await cleanup();
  }
});
