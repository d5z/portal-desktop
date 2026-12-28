import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import * as deliveries from '../../desktop/main/work/deliveries';
import { WorkItems } from '../../desktop/main/work/items';
import { createDeliveryFixture } from './delivery-fixture';

it('keeps the workspace intact and archives an explicit output in this run’s delivery directory', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('必须交付 A/report.txt');
  await f.run(item);
  const [worker] = f.tasks;
  const output = (await f.get(item)).runDeliveryDirectories![worker.id];
  expect(worker.workdir).toBe(f.project);
  expect(worker.brief).toContain(JSON.stringify(output));
  expect(path.isAbsolute(output)).toBe(true);
  expect(path.relative(f.project, output).split(path.sep)[0]).toBe('..');
  await mkdir(path.join(output, 'A'));
  const source = path.join(output, 'A/report.txt');
  await writeFile(source, 'OUTPUT');
  await mkdir(path.join(f.project, 'A'));
  await writeFile(path.join(f.project, 'A/report.txt'), 'PROJECT');
  await f.finish('交付物：[报告](<' + source + '>)');
  await f.reopen().collectResults();
  const saved = await f.get(item);
  expect(saved.stage).toBe('review');
  const [run] = saved.executions!;
  expect(run).toMatchObject({
    status: 'done',
    deliveryDirectory: output,
    deliveryVersion: 1,
    files: [{ source }],
  });
  const [snapshot] = run.files!;
  await rm(source);
  expect(await readFile(snapshot.path, 'utf8')).toBe('OUTPUT');
  expect(await readFile(path.join(f.project, 'A/report.txt'), 'utf8')).toBe('PROJECT');
  const base = 'work/items/' + item.id;
  const { path: copy } = await f.api(base + '/file-copy', { resultId: run.resultId, source });
  expect(copy).toBe(path.join(output, 'A/report.v1.txt'));
  expect(await readFile(copy, 'utf8')).toBe('OUTPUT');
  await f.api(base + '/artifacts', { value: copy, result_id: run.resultId });
  expect((await f.get(item)).executions!.at(-1)).toMatchObject({
    deliveryVersion: 2,
    files: [{ source }, { source: copy }],
    deliveryDirectory: output,
  });
  await f.accept(item);
});

it('compares snapshots across output folders by full relative path, independent of workspace files', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('报告');
  for (const text of ['ONE', 'TWO']) {
    await f.run(item);
    const dir = (await f.get(item)).runDeliveryDirectories![f.tasks.at(-1)!.id];
    await mkdir(path.join(dir, 'A'));
    await writeFile(path.join(f.project, 'report.txt'), 'PROJECT');
    const source = path.join(dir, 'A/report.txt');
    await writeFile(source, text);
    await f.finish('交付物：[项目](report.txt) [报告](<' + source + '>)');
  }
  const [v1, v2] = (await f.get(item)).executions!;
  const diff = await f.api('work/items/' + item.id + '/file-diff', {
    resultId: v2.resultId,
    from: v1.resultId,
    source: v2.files![1].source,
  });
  expect(diff.lines).toContain('-ONE');
  expect(diff.lines).toContain('+TWO');
});

it('retries the recorded manifest once across restarts without a new run or a second callback', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('必须交付 report.md 和 data.csv');
  const base = 'work/items/' + item.id;
  await f.run(item);
  const [worker] = f.tasks;
  const output = (await f.get(item)).runDeliveryDirectories![worker.id];
  const report = path.join(output, 'report.md');
  const data = path.join(output, 'data.csv');
  await writeFile(report, '[明细](data.csv)');
  const summary = '交付物：[报告](<' + report + '>) [明细](<' + data + '>)';
  worker.callback = 'sent';
  await f.finish(summary);
  await f.reopen().collectResults();
  const [failed] = (await f.get(item)).executions!;
  const resultId = failed.resultId;
  const retry = () => f.request(base + '/retry-archive', { resultId });
  expect(failed.deliveryError).toContain('data.csv');
  expect(await f.api(base + '?view=summary')).toMatchObject({
    stage: 'delivery_failed',
    latest_run: { status: 'done', result_id: resultId },
    delivery: { status: 'failed', id: resultId },
    attention: { kind: 'check_delivery' },
  });
  expect(await f.api('work/blockers')).toEqual([]);
  expect((await f.api('work/results')).entries).toMatchObject([
    { id: resultId, deliveryError: failed.deliveryError, portalCallback: 'sent' },
  ]);
  const missing = await retry();
  expect(missing.status).toBe(409);
  expect((await missing.json()).error).toContain('data.csv');
  await writeFile(data, 'value\n42');
  // Background collection must never upgrade an already recorded failure.
  await f.reopen().collectResults();
  expect((await f.get(item)).stage).toBe('delivery_failed');
  const responses = await Promise.all([retry(), retry()]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  await f.reopen().collectResults();
  const saved = await f.get(item);
  expect(saved.stage).toBe('review');
  expect(saved.executions).toHaveLength(1);
  const [archived] = saved.executions!;
  expect(archived).toMatchObject({
    taskId: worker.id,
    resultId,
    at: failed.at,
    status: 'done',
    deliveryVersion: 1,
    files: [{ source: report }, { source: data }],
  });
  expect(archived.deliveryError).toBeUndefined();
  expect(archived.needsInput).toBeUndefined();
  const { entries } = await f.api('work/results');
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    id: resultId,
    portalCallback: 'sent',
    summary,
    deliveryVersion: 1,
    files: archived.files,
  });
  expect(entries[0].deliveryError).toBeUndefined();
  expect(await readFile(archived.files![1].path, 'utf8')).toBe('value\n42');
  await f.accept(item);
  await writeFile(data, 'CHANGED');
  expect((await retry()).status).toBe(409);
  await f.reopen().collectResults();
  expect(await f.get(item)).toMatchObject({
    stage: 'done',
    acceptedResultId: resultId,
    executions: [archived],
  });
  expect(f.tasks).toHaveLength(1);
  expect(f.callbacks).toEqual([]);
});

it('waits for a successful retry before handing the delivery to its configured reviewer once', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('复核报告');
  const base = 'work/items/' + item.id;
  await f.api(base + '/automation', {
    scene_id: f.scene,
    handoff: { executor: 'being', instruction: '确认报告内容' },
  });
  await f.run(item);
  await f.finish('交付物：[报告](report.md)');
  const { resultId } = (await f.get(item)).executions![0];
  await f.reopen().collectResults();
  expect(f.callbacks).toEqual([]);
  expect(f.tasks).toHaveLength(1);
  await writeFile(path.join(f.project, 'report.md'), 'OK');
  const receipt = await f.network.context(
    'retry-archive ' + JSON.stringify({ item_id: item.id, resultId }),
    undefined,
    f.scene,
  );
  expect(JSON.parse(receipt)).toMatchObject({ stage: 'review', resultId, deliveryVersion: 1 });
  await f.reopen().collectResults();
  await f.network.collectResults();
  expect(f.callbacks).toHaveLength(1);
  expect(f.callbacks[0].summary).toContain(resultId);
  expect((await f.get(item)).handoff?.callback).toMatchObject({ resultId, delivered: true });
  expect(f.tasks).toHaveLength(1);
});

it('prevents an old delivery or a stale retry from superseding a later run', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('报告');
  const base = 'work/items/' + item.id;
  await f.run(item);
  await f.finish('第一版');
  const [original] = (await f.get(item)).executions!;
  await f.run(item);
  await f.finish('交付物：[第二版](two.txt)');
  const second = (await f.get(item)).executions![1];
  const stale = () => f.request(base + '/retry-archive', { resultId: second.resultId });
  expect(await f.api(base + '?view=summary')).toMatchObject({
    delivery: { status: 'failed', id: second.resultId },
  });
  const claim = { resultId: original.resultId, expectedVersion: 1 };
  expect((await f.request(base + '/acceptance', claim)).status).toBe(409);
  for (const stage of ['review', 'done'])
    expect((await f.request(base, { stage }, 'PATCH')).status).toBe(409);
  await writeFile(path.join(f.project, 'two.txt'), 'STALE');
  // Start the next execution after copying the file but before the old retry commits.
  const archive = deliveries.archiveWorkResult;
  const copying = vi
    .spyOn(deliveries, 'archiveWorkResult')
    .mockImplementationOnce(async (...args) => {
      const files = await archive(...args);
      await f.run(item);
      return files;
    });
  try {
    expect((await stale()).status).toBe(409);
  } finally {
    copying.mockRestore();
  }
  expect((await f.get(item)).stage).toBe('in_progress');
  expect((await stale()).status).toBe(409);
  await f.finish('交付物：[第三版](three.txt)');
  expect((await stale()).status).toBe(409);
  const latest = (await f.get(item)).executions![2];
  expect(latest.deliveryError).toContain('three.txt');
  await writeFile(path.join(f.project, 'three.txt'), 'CURRENT');
  await f.api(base + '/retry-archive', { resultId: latest.resultId });
  await f.reopen().collectResults();
  const saved = await f.get(item);
  expect(saved.executions!.slice(0, 2)).toEqual([original, second]);
  const current = saved.executions![2];
  expect(current).toMatchObject({ resultId: latest.resultId, deliveryVersion: 2 });
  expect(await readFile(current.files![0].path, 'utf8')).toBe('CURRENT');
  expect(f.tasks).toHaveLength(3);
});

it('rejects a previous run’s output even for the same item and retries only the current manifest', async () => {
  const f = await createDeliveryFixture();
  // A registered parent of the profile must not make every run's outputs accessible.
  const wide = await f.api('subagent/projects', { directory: f.root });
  const item = await f.make('报告', { projectId: wide.id });
  await f.run(item);
  const first = (await f.get(item)).runDeliveryDirectories![f.tasks[0].id];
  const oldFile = path.join(first, 'old.md');
  await writeFile(oldFile, 'OLD');
  expect((await f.request('subagent/projects', { directory: first })).status).toBe(403);
  await f.finish('第一版');
  await f.run(item);
  const second = (await f.get(item)).runDeliveryDirectories![f.tasks[1].id];
  expect(second).not.toBe(first);
  await f.finish('交付物：[报告](<' + oldFile + '>)');
  const saved = await f.get(item);
  expect(saved.stage).toBe('delivery_failed');
  const run = saved.executions![1];
  expect(run.deliveryError).toContain('old.md');
  expect((await f.request('work/items/' + item.id + '/artifacts', { value: oldFile })).status).toBe(
    400,
  );
  const response = await f.request('work/items/' + item.id + '/retry-archive', {
    resultId: run.resultId,
    deliveryDirectory: first,
    workdir: first,
  });
  expect(response.status).toBe(400);
  expect((await f.get(item)).executions![1].files).toBeUndefined();
});

it.skipIf(process.platform === 'win32')(
  'checks the real output path again when retrying',
  async () => {
    const f = await createDeliveryFixture();
    const item = await f.make('交付报告');
    await f.run(item);
    const output = (await f.get(item)).runDeliveryDirectories![f.tasks[0].id];
    const source = path.join(output, 'report.md');
    await f.finish('交付物：[报告](<' + source + '>)');
    const { resultId } = (await f.get(item)).executions![0];
    const outside = path.join(f.root, 'outside.md');
    await writeFile(outside, 'OUTSIDE');
    await symlink(outside, source);
    const retry = () => f.request('work/items/' + item.id + '/retry-archive', { resultId });
    expect((await retry()).ok).toBe(false);
    expect((await f.get(item)).stage).toBe('delivery_failed');
    await rm(source);
    await writeFile(source, 'ALLOWED');
    expect((await retry()).ok).toBe(true);
    const archived = (await f.get(item)).executions![0].files![0];
    expect(await readFile(archived.path, 'utf8')).toBe('ALLOWED');
  },
);

it.each([true, false])(
  'reopens older ledgers without dropping unrelated blockers (archive-only: %s)',
  async (archiveOnly) => {
    const f = await createDeliveryFixture();
    const item = await f.make('旧版报告');
    await f.run(item);
    await f.finish('交付物：[报告](report.md)');
    const store = new WorkItems(path.join(f.root, 'work-projects', 'items'));
    const resultId = await store.update('fixture', (data) => {
      const [owner] = data.items;
      const [run] = owner.executions!;
      const [result] = data.results;
      owner.stage = 'blocked';
      owner.stageHistory!.at(-1)!.to = 'blocked';
      delete owner.deliveryDirectory;
      delete owner.runDeliveryDirectories;
      delete run.deliveryError;
      delete run.deliveryDirectory;
      delete result.deliveryDirectory;
      run.needsInput = result.needsInput = true;
      data.blockers = [
        {
          id: 'old-blocker',
          itemId: owner.id,
          taskId: run.taskId,
          title: owner.title,
          executor: run.executor,
          reason: archiveOnly ? result.deliveryError! : '请选择月份',
          sceneId: f.scene,
          needsInput: true,
        },
      ];
      return run.resultId;
    });
    await f.reopen().collectResults();
    const saved = await f.get(item);
    if (!archiveOnly) {
      expect(saved.stage).toBe('blocked');
      expect(await f.api('work/blockers')).toMatchObject([{ reason: '请选择月份' }]);
      return;
    }
    expect(saved.stage).toBe('delivery_failed');
    expect(saved.executions![0].needsInput).toBeUndefined();
    expect(saved.executions![0].deliveryError).toContain('report.md');
    expect(await f.api('work/blockers')).toEqual([]);
    await writeFile(path.join(f.project, 'report.md'), 'RECOVERED');
    await f.api('work/items/' + item.id + '/retry-archive', { resultId });
    await f.reopen().collectResults();
    expect(await f.get(item)).toMatchObject({
      stage: 'review',
      executions: [{ status: 'done', resultId, deliveryVersion: 1 }],
    });
    expect(f.tasks).toHaveLength(1);
  },
);
