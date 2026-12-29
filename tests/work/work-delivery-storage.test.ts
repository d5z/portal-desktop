import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import * as deliveries from '../../desktop/main/work/deliveries';
import { WorkItems } from '../../desktop/main/work/items';
import { createDeliveryFixture } from './delivery-fixture';

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>();
  return { ...fs, writeFile: vi.fn(fs.writeFile) };
});

async function snapshots(root: string) {
  const store = path.join(root, 'work-projects', 'deliveries');
  if (!existsSync(store)) return [];
  const entries = await readdir(store, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

it('rejects 21 declared files before writing even a temporary copy', async () => {
  const { root, project } = await createDeliveryFixture();
  const names = Array.from({ length: 21 }, (_, index) => `part-${index + 1}.txt`);
  for (const name of names) await writeFile(path.join(project, name), name);
  const summary = '交付物：' + names.map((name) => `[文件](${name})`).join(' ');
  const store = path.join(root, 'work-projects', 'deliveries');
  vi.mocked(writeFile).mockClear();
  await expect(deliveries.archiveWorkDeliveries(store, project, summary)).rejects.toThrow(
    'part-21.txt',
  );
  expect(vi.mocked(writeFile).mock.calls.map(([file]) => file)).toEqual([]);
  expect(await snapshots(root)).toEqual([]);
});

it('leaves no attachment snapshots on failed retries and binds only repaired bytes', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('交付报告');
  await f.run(item);
  const attachment = path.join(f.project, 'data.csv');
  await writeFile(attachment, 'A');
  await f.finish('本轮交付：[报告](missing.md)，[附件](data.csv)');
  const [failed] = (await f.get(item)).executions!;
  expect(failed.deliveryError).toContain('missing.md');
  expect(failed.files).toBeUndefined();
  const retry = () =>
    f.request('work/items/' + item.id + '/retry-archive', { resultId: failed.resultId });
  const attempts = [await snapshots(f.root)];
  expect((await retry()).status).toBe(409);
  attempts.push(await snapshots(f.root));
  await writeFile(attachment, 'B');
  expect((await retry()).status).toBe(409);
  attempts.push(await snapshots(f.root));
  await writeFile(path.join(f.project, 'missing.md'), 'REPORT');
  expect((await retry()).status).toBe(200);
  await f.reopen().collectResults();
  const saved = await f.get(item);
  expect(saved.stage).toBe('review');
  expect(saved.executions).toHaveLength(1);
  const [repaired] = saved.executions!;
  expect(repaired).toMatchObject({ resultId: failed.resultId, deliveryVersion: 1 });
  const files = repaired.files!;
  expect(files.map((file) => file.name)).toEqual(['missing.md', 'data.csv']);
  expect(await Promise.all(files.map((file) => readFile(file.path, 'utf8')))).toEqual([
    'REPORT',
    'B',
  ]);
  expect(attempts).toEqual([[], [], []]);
  expect(await snapshots(f.root)).toEqual(files.map((file) => file.path).sort());
});

it('discards a superseded retry without removing a shared historical snapshot', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('交付报告');
  await f.run(item);
  await writeFile(path.join(f.project, 'shared.txt'), 'HISTORY');
  await f.finish('[共享](shared.txt)');
  const [original] = (await f.get(item)).executions!;
  const shared = original.files![0].path;
  await f.run(item);
  await f.finish('交付物：[共享](shared.txt) [报告](second.md)');
  const failed = (await f.get(item)).executions![1];
  expect(failed.deliveryError).toContain('second.md');
  await writeFile(path.join(f.project, 'second.md'), 'STALE');
  const archive = deliveries.archiveWorkResult;
  const pending = vi
    .spyOn(deliveries, 'archiveWorkResult')
    .mockImplementationOnce(async (...args) => {
      const result = await archive(...args);
      await f.run(item);
      return result;
    });
  try {
    const retry = await f.request('work/items/' + item.id + '/retry-archive', {
      resultId: failed.resultId,
    });
    expect(retry.status).toBe(409);
  } finally {
    pending.mockRestore();
  }
  f.reopen();
  const current = await f.get(item);
  expect(current.stage).toBe('in_progress');
  expect(current.executions).toEqual([original, failed]);
  expect(await readFile(shared, 'utf8')).toBe('HISTORY');
  expect(await snapshots(f.root)).toEqual([shared]);
});

it('dispatches the result manifest in order even when the execution index is stale', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('交付报告');
  const next = await f.make('复核报告');
  await f.api('work/items/' + next.id + '/automation', {
    scene_id: f.scene,
    dependsOn: [item.id],
  });
  await f.run(item);
  await writeFile(path.join(f.project, 'first.md'), 'FIRST');
  await writeFile(path.join(f.project, 'second.md'), 'SECOND');
  await f.finish('[报告](first.md) [附录](second.md)');
  await f.accept(item);
  const [delivery] = (await f.get(item)).executions!;
  const expected = delivery.files!.map((file) => file.path);
  const store = new WorkItems(path.join(f.root, 'work-projects', 'items'));
  await store.update('fixture', (data) => {
    data.items.find((row) => row.id === item.id)!.executions![0].files!.reverse();
  });
  f.reopen();
  await f.run(next);
  const inputs = f.tasks
    .at(-1)!
    .brief!.split('\n')
    .filter((line) => line.startsWith(f.root));
  expect(inputs).toEqual(expected);
});

it('counts all result files when a legacy execution lacks its copy of the manifest', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('交付报告');
  await f.run(item);
  const names = Array.from({ length: 20 }, (_, index) => `part-${index + 1}.txt`);
  for (const name of names) await writeFile(path.join(f.project, name), name);
  await f.finish('交付物：' + names.map((name) => `[文件](${name})`).join(' '));
  const [delivery] = (await f.get(item)).executions!;
  expect(delivery.files).toHaveLength(20);
  const store = new WorkItems(path.join(f.root, 'work-projects', 'items'));
  await store.update('fixture', (data) => {
    delete data.items[0].executions![0].files;
  });
  f.reopen();
  const { source, path: snapshotPath } = delivery.files![0];
  const selection = { item_id: item.id, resultId: delivery.resultId, source };
  const picked = JSON.parse(await f.network.context('delivery-file ' + JSON.stringify(selection)));
  expect(picked).toMatchObject({ path: source, snapshotPath });
  const extra = path.join(f.project, 'extra.txt');
  await writeFile(extra, 'EXTRA');
  const rejected = await f.request('work/items/' + item.id + '/artifacts', {
    result_id: delivery.resultId,
    value: extra,
  });
  expect(rejected.status).toBe(400);
  expect((await rejected.json()).error).toContain('20');
  expect((await f.get(item)).executions).toHaveLength(1);
  expect(await snapshots(f.root)).toEqual(delivery.files!.map((file) => file.path).sort());
});

it('rolls back only the new snapshot when saving the ledger fails', async () => {
  const { root, project } = await createDeliveryFixture();
  const store = path.join(root, 'work-projects', 'deliveries');
  await writeFile(path.join(project, 'old.md'), 'OLD');
  await writeFile(path.join(project, 'new.md'), 'NEW');
  const [old] = await deliveries.archiveWorkDeliveries(store, project, '[old](old.md)');
  {
    await using batch = new deliveries.DeliveryArchive();
    const files = await deliveries.archiveWorkDeliveries(
      store,
      project,
      '[old](old.md) [new](new.md)',
      undefined,
      undefined,
      batch,
    );
    await expect(
      batch.commit([{ files }], async () => {
        expect(await readFile(files[1].path, 'utf8')).toBe('NEW');
        throw new Error('ledger write failed');
      }),
    ).rejects.toThrow('ledger write failed');
  }
  expect(await snapshots(root)).toEqual([old.path]);
  expect(await readFile(old.path, 'utf8')).toBe('OLD');
});

it('refuses to relabel or replace changed bytes at a historical snapshot address', async () => {
  const { root, project } = await createDeliveryFixture();
  const store = path.join(root, 'work-projects', 'deliveries');
  await writeFile(path.join(project, 'report.md'), 'ORIGINAL');
  const archive = () => deliveries.archiveWorkDeliveries(store, project, '[报告](report.md)');
  const [old] = await archive();
  await writeFile(old.path, 'MODIFIED');
  await expect(archive()).rejects.toThrow('report.md');
  expect(await readFile(old.path, 'utf8')).toBe('MODIFIED');
});
