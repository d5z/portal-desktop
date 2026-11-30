import { expect, it } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import type { SceneTask } from '../desktop/shared/types';

it('uses the executor a run names and refuses an unavailable one instead of falling back', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-executor-choice-')));
  const projectDirectory = path.join(directory, 'site');
  await mkdir(projectDirectory);
  const endpoint = 'one';
  const native: SceneTask[] = [];
  const internal: SceneTask[] = [];
  const launched: { executor?: string }[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    launched.push(body);
    const id = `sub_${internal.length + 1}`;
    internal.push({ id, sceneId: body.scene_id, workdir: body.workdir, status: 'running', createdAt: Date.now() });
    return Response.json({ task_id: id });
  });
  network.readTasks = async () => ({ endpoint, tasks: internal, subagentReady: true });
  network.sceneIds = () => ['main'];
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true, canExecute: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (workdir, brief) => {
      const nativeId = String(native.length + 1);
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir, brief, status: 'running', createdAt: Date.now(), sceneId: '' });
      return nativeId;
    },
    read: async id => ({ taskId: `agent_codex_${id}`, steps: [] }),
    send: async () => {}, cancel: async () => {}, close: () => {},
  }]);
  await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
  /** The person's desktop routes, without a conversation attached. */
  const person = async <T>(route: string, method = 'GET', body?: unknown) => {
    const response = await network.handle(new Request(`beings://desktop/api/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) }));
    return await response.json() as T;
  };
  try {
    const { id: projectId } = await person<{ id: string }>('subagent/projects', 'POST', { directory: projectDirectory });
    // A task starts only with something to check its result against, so these are planned with one check.
    const fields = { title: '做报名页', description: '', projectId, executor: 'codex', acceptanceCriteria: '页面能打开', priority: 'none', labels: [], dueDate: '', parentId: '' };
    const planned = await person<{ id: string }>('work/items', 'POST', fields);

    // The task is planned for Codex, but this run names the built-in executor.
    const started = JSON.parse(await network.context(`run ${JSON.stringify({ item_id: planned.id, executor: 'internal' })}`, undefined, 'main'));
    expect(started).toMatchObject({ task_id: 'sub_1', executor: 'internal' });
    expect(native).toHaveLength(0);
    expect(launched).toEqual([expect.objectContaining({ workdir: projectDirectory })]);
    expect(await person(`work/items/${planned.id}`)).toMatchObject({ executor: 'internal', runIds: ['sub_1'],
      launches: [{ status: 'started', taskId: 'sub_1', recovery: { executor: 'internal' } }] });

    // Another task is planned for Codex. Naming an executor the desktop cannot use must not start Codex instead.
    const other = await person<{ id: string }>('work/items', 'POST', { ...fields, title: '整理照片' });
    await expect(network.context(`run ${JSON.stringify({ item_id: other.id, executor: 'missing' })}`, undefined, 'main'))
      .rejects.toThrow('missing 现在连不上，这次没有开工。');
    expect(native).toHaveLength(0);
    expect(internal).toHaveLength(1);
    expect(await person(`work/items/${other.id}`)).toMatchObject({ executor: 'codex', runIds: [] });
  } finally { network.bridge!.close(); await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
});
