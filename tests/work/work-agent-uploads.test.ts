import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { WorkNetwork } from '../../desktop/main/work/network';

it('binds binary uploads to the Being, source conversation and CLI until one submission', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-uploads-')));
  let endpoint = 'being-a';
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ directory, endpoint }),
  );
  network.sceneIds = () => ['a', 'b'];
  network.readTasks = async () => ({ endpoint, tasks: [] });
  const start = vi.fn<AgentAdapter['start']>(
    async (_cwd, _text, _model, _created, _managed, files) => {
      expect(files).toMatchObject([{ name: 'notes.txt', size: 5 }]);
      expect(await readFile(files![0].filename, 'utf8')).toBe('notes');
      return 'session';
    },
  );
  network.bridge = new AgentBridge(
    ['one', 'two'].map((id): AgentAdapter => ({
      id,
      name: id,
      status: async () => ({
        id,
        name: id,
        available: true,
        capabilities: { attachments: 'file' },
      }),
      list: async () => ({ projects: [], tasks: [] }),
      start,
      send: vi.fn(),
      read: vi.fn(),
      cancel: vi.fn(),
      close: vi.fn(),
    })),
  );
  const post = (resource: string, input: object | string) =>
    network.handle(
      new Request('beings://desktop/api/subagent/' + resource, {
        method: 'POST',
        headers: {
          'X-Being-Endpoint': endpoint,
          'Content-Type':
            typeof input === 'string' ? 'application/octet-stream' : 'application/json',
        },
        body: typeof input === 'string' ? input : JSON.stringify(input),
      }),
    );
  try {
    const upload = (filename: string) =>
      post('attachments?executor=one&scene_id=a&filename=' + encodeURIComponent(filename), 'notes');
    expect((await upload('../notes.txt')).status).toBe(400);
    const { receipt_id } = await (await upload('notes.txt')).json();
    expect(receipt_id).toBeTruthy();
    const submit = (scene_id = 'a', executor = 'one', file_receipts = [receipt_id]) =>
      post('tasks', { brief: 'review', scene_id, executor, file_receipts });
    endpoint = 'being-b';
    expect((await submit()).status).toBe(400);
    endpoint = 'being-a';
    expect((await submit('b')).status).toBe(400);
    expect((await submit('a', 'two')).status).toBe(400);
    expect((await submit('a', 'one', [receipt_id, receipt_id])).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
    expect((await submit()).status).toBe(201);
    await expect(readFile(start.mock.calls[0][5]![0].filename)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect((await submit()).status).toBe(400);
    expect(start).toHaveBeenCalledOnce();
  } finally {
    network.bridge.close();
    await rm(directory, { recursive: true, force: true });
  }
});
