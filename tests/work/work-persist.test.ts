import { expect, it, vi } from 'vitest';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkProjects } from '../../desktop/main/work/projects';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

it('publishes Windows project changes only after replacement succeeds', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-persist-'));
  const saved = vi.fn();
  const store = new WorkProjects(directory, saved);
  const platform = process.platform;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const move = vi.mocked(rename);
    move.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EPERM' }));
    const first = await store.add('test', { name: 'First' });
    expect(saved).toHaveBeenCalledTimes(1);
    move.mockRejectedValueOnce(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
    await expect(store.add('test', { name: 'Second' })).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(saved).toHaveBeenCalledTimes(1);
    expect(await new WorkProjects(directory).list('test')).toEqual([first]);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
    await rm(directory, { recursive: true, force: true });
  }
});
