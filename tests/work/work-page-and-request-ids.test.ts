import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { pluginWorkRequest } from '../../desktop/main/plugins/work';
import { WorkNetwork } from '../../desktop/main/work/network';
import { workDraftReference } from '../../desktop/renderer/shared/lib/navigation';

async function fixture() {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-params-')));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const runtime = { directory, endpoint: 'test', pid: 7 };
  const capability = JSON.stringify({ pid: runtime.pid, nonce: 'test', port: 4010, token: 'test' });
  for (const file of ['.portal-work.json', '.portal-ready.json'])
    await writeFile(path.join(directory, file), capability);
  let started = 0;
  const submit = vi.fn(async () =>
    Response.json({ task_id: 'sub_test_' + ++started }, { status: 201 }),
  );
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => runtime,
    submit,
  );
  network.sceneIds = () => ['here', 'elsewhere'];
  network.readTasks = async () => ({ endpoint: runtime.endpoint, tasks: [], subagentReady: true });
  const command = async (name: string, data: object, scene = 'here') =>
    JSON.parse(await network.context(name + ' ' + JSON.stringify(data), undefined, scene));
  const list = (name: string, query: string) =>
    network.handle(
      new Request('beings://desktop/api/work/' + name + '?view=summary&' + query, {
        headers: { 'X-Being-Endpoint': runtime.endpoint, 'X-Work-Scene': 'here' },
      }),
    );
  return { command, list, submit };
}

it('limits the sorted, scoped task and attention pages without skipping entries', async () => {
  const { command, list } = await fixture();
  await command('create', { title: 'Hidden', stage: 'blocked' }, 'elsewhere');
  const todo = await command('create', { title: 'To do' });
  const blocked = [];
  for (let i = 0; i < 3; i++)
    blocked.push((await command('create', { title: 'Blocked ' + i, stage: 'blocked' })).id);
  for (const resource of ['items', 'attention']) {
    const first = await (await list(resource, 'limit=2')).json();
    expect(first.entries).toHaveLength(2);
    expect(first.next_cursor).toBe(first.entries[1].id);
    const second = await (await list(resource, 'limit=2&cursor=' + first.next_cursor)).json();
    expect(second.entries).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    const ids = [...first.entries, ...second.entries].map((row) => row.id);
    expect(ids.sort()).toEqual(blocked.sort());
    const page = await (await list(resource, 'scope=scene&limit=1')).json();
    expect(page.entries).toEqual(first.entries.slice(0, 1));
    const full = await (await list(resource, 'scope=scene')).json();
    expect(full.entries.some((row: { id: string }) => row.id === todo.id)).toBe(
      resource === 'items',
    );
    for (const invalid of ['', '0', '-1', '1.5', '21', 'NaN', '1e1']) {
      const response = await list(resource, 'limit=' + invalid);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain('limit');
    }
  }
});

it('keeps the 8 KiB byte bound before a full page and resumes from the last returned task', async () => {
  const { command, list } = await fixture();
  for (let i = 0; i < 10; i++)
    await command('create', { title: '标题'.repeat(60) + i, goal: '交付'.repeat(90) });
  const first = await list('items', 'scope=scene&limit=20');
  const bytes = await first.arrayBuffer();
  expect(bytes.byteLength).toBeLessThanOrEqual(8192);
  const page = JSON.parse(new TextDecoder().decode(bytes));
  expect(page.next_cursor).toBe(page.entries.at(-1).id);
  const next = await (
    await list('items', 'scope=scene&limit=20&cursor=' + page.next_cursor)
  ).json();
  expect(next.next_cursor).toBeNull();
  const ids = [...page.entries, ...next.entries].map((row) => row.id);
  expect(new Set(ids).size).toBe(10);
  expect(ids).toHaveLength(10);
});

it('replays underscored request IDs for direct and parallel dispatch without starting another run', async () => {
  const { command, submit } = await fixture();
  const request_id = 'request_1-'.padEnd(80, 'x');
  const { id } = await command('create', { title: 'Task', request_id });
  const direct = { item_id: id, executor: 'internal', request_id };
  for (const invalid of ['', request_id + 'x', 'a/b', 'a b', 2]) {
    await expect(command('run', { ...direct, request_id: invalid })).rejects.toThrow();
    await expect(command('run-parallel', { item_id: id, request_id: invalid })).rejects.toThrow(
      /request_id/,
    );
  }
  await expect(command('run', { ...direct, dispatch_id: 'other' })).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
  await command('run', direct);
  expect(await command('run', direct)).toMatchObject({ status: 'started', request_id });
  expect(submit).toHaveBeenCalledTimes(1);
  const plugin = pluginWorkRequest('work.runs.status', { id, requestId: request_id });
  expect(new URL(plugin.url).searchParams.get('request_id')).toBe(request_id);
  expect(workDraftReference('beings://work/' + id + '#run=' + request_id)).toEqual({
    kind: 'run',
    id,
    value: request_id,
  });

  const parent = await command('create', { title: 'Parent' });
  const group = { item_id: parent.id, request_id };
  const runs = [];
  for (const title of ['A', 'B']) {
    const child = await command('create', { title, parentId: parent.id });
    runs.push({ item_id: child.id, executor: 'internal' });
  }
  await command('run-parallel', { ...group, runs });
  await vi.waitFor(async () => {
    const result = await command('read-run-group', group);
    expect(result.request_id).toBe(request_id);
    expect(result.runs).toMatchObject([{ status: 'running' }, { status: 'running' }]);
  });
  await command('resume-run-group', group);
  await command('run-parallel', { ...group, runs });
  expect(submit).toHaveBeenCalledTimes(3);
});
