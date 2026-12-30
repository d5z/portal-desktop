import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import * as deliveries from '../../desktop/main/work/deliveries';
import { recordWorkExecution } from '../../desktop/main/work/execution';
import * as portal from '../../desktop/main/work/portal';
import { workDispatchBytes } from '../../desktop/main/work/runtime';
import {
  workAcceptedDelivery,
  workLatestDelivery,
  workRunExecution,
} from '../../desktop/shared/work/domain';
import { createDeliveryFixture } from './delivery-fixture';

async function report(name = 'report.txt') {
  const f = await createDeliveryFixture();
  const item = await f.make('交一份报告', { acceptanceCriteria: ['核实报告内容'] });
  const base = 'work/items/' + item.id;
  const source = path.join(f.project, name);
  const extra = path.join(f.project, 'extra.txt');
  await writeFile(source, 'ONE');
  await writeFile(extra, 'EXTRA');
  const next = await f.make('读取验收文件');
  await f.api('work/items/' + next.id + '/automation', { scene_id: f.scene, dependsOn: [item.id] });
  const downstream = async () => {
    await f.run(next);
    const paths = f.tasks
      .at(-1)!
      .brief!.split('\n')
      .filter((line) => line.startsWith(f.root));
    return Promise.all(paths.map(async (file) => ({ file, text: await readFile(file, 'utf8') })));
  };
  return { f, item, base, source, extra, downstream };
}

it('passes only the accepted path when the original is embedded in Chinese prose', async () => {
  const { f, item, source, downstream } = await report('report.md');
  await f.run(item);
  await f.finish(`本轮交付：[报告](report.md)。原件路径是${source}（以报告为准）。\n保留结论。`);
  await f.accept(item);
  await writeFile(source, 'TWO');
  const snapshot = workAcceptedDelivery(await f.get(item))!.files![0].path;
  expect(await downstream()).toEqual([{ file: snapshot, text: 'ONE' }]);
  const brief = f.tasks.at(-1)!.brief!;
  expect(brief).not.toContain(source);
  expect(brief).toContain('保留结论。');
});

it('keeps identifiers, domains and inline code in text-only reviews and downstream briefs', async () => {
  const { f, item, base, downstream } = await report();
  await f.api(base + '/automation', {
    scene_id: f.scene,
    handoff: { executor: 'internal', instruction: '核实结果', requireHumanAcceptance: true },
  });
  const summary = '答案为 `Math.PI`。结果取自 example.com。\n通过 `object.value` 读取。';
  await f.run(item);
  await f.finish(summary);
  expect(f.tasks[1].brief).toContain(summary);
  await f.finish('已核实。');
  await f.accept(item);
  expect(await downstream()).toEqual([]);
  expect(f.tasks.at(-1)!.brief).toContain(summary);
});

it('offers the accepted snapshot for a changed delivery-file link without redirecting reveal-file', async () => {
  const { f, item, source } = await report();
  await f.run(item);
  await f.finish('[报告](report.txt)');
  const delivery = workLatestDelivery(await f.get(item))!;
  const resource = 'work/results/' + delivery.resultId + '/files/0';
  expect(await f.api(resource)).not.toHaveProperty('acceptedSha256');
  await f.accept(item);
  f.reopen();
  const { resultId, files } = workAcceptedDelivery(await f.get(item))!;
  const acceptedSha256 = createHash('sha256').update(Buffer.from('ONE', 'utf8')).digest('hex');
  expect(files![0].sha256).toBe(acceptedSha256);
  expect(await f.api(resource)).toEqual({ path: files![0].path, acceptedSha256 });
  const selection = JSON.stringify({ item_id: item.id, resultId, source });
  const preview = async () => JSON.parse(await f.network.context('delivery-file ' + selection));
  const confirm = vi.fn(async () => false);
  f.network.confirmCommand = confirm;
  expect(await preview()).toMatchObject({ path: source, snapshotPath: files![0].path });
  await writeFile(source, 'TWO');
  const reveal = vi.fn(async () => ({ ok: true as const }));
  f.network.revealFile = reveal;
  await f.network.context('reveal-file ' + selection);
  expect(reveal).toHaveBeenCalledWith(source);
  expect(confirm).not.toHaveBeenCalled();
  expect(await preview()).toEqual({ cancelled: true });
  expect(confirm.mock.calls[0]).toContain(source);
  confirm.mockResolvedValue(true);
  expect(await preview()).toMatchObject({ path: files![0].path });
  expect(await readFile(source, 'utf8')).toBe('TWO');
});

it('passes accepted notes alongside snapshots without sending the writable output link', async () => {
  const { f, item, source, downstream } = await report('early hall.txt');
  await f.run(item);
  await f.finish('[报告](<' + source + '>) 早场 09:00 东门集合');
  await f.accept(item);
  await writeFile(source, 'REPLACEMENT');
  const files = await downstream();
  expect(files.map(row => row.text)).toEqual(['ONE']);
  const brief = f.tasks.at(-1)!.brief!;
  expect(brief).toContain(files[0].file + '\n早场 09:00 东门集合');
  expect(brief).not.toContain(source);
});

it('reserves both snapshot references and notes before expanding long prerequisite reports', async () => {
  const f = await createDeliveryFixture();
  const first = await f.make('早场');
  const second = await f.make('晚场');
  const next = await f.make('汇总');
  await f.api('work/items/' + next.id + '/automation', {
    scene_id: f.scene,
    dependsOn: [first.id, second.id],
  });
  for (const [item, file, note] of [[first, 'a.txt', '早场东门'], [second, 'b.txt', '晚场西门']] as const) {
    await writeFile(path.join(f.project, file), note);
    await f.run(item);
    await f.finish('[' + file + '](' + file + ')\n' + '说明'.repeat(2500) + note);
    await f.accept(item);
  }
  await f.run(next);
  const brief = f.tasks.at(-1)!.brief!;
  expect(Buffer.byteLength(brief)).toBeLessThanOrEqual(workDispatchBytes);
  expect(brief).toContain('早场东门');
  expect(brief).toContain('晚场西门');
  for (const item of [first, second])
    expect(brief).toContain(workAcceptedDelivery(await f.get(item))!.files![0].path);
});

it('keeps accepted files and the original receipt immutable across material edits, replay and restart', async () => {
  const { f, item, base, source, extra, downstream } = await report();
  await f.run(item);
  await f.finish('[报告](report.txt)');
  await f.accept(item);
  const approved = workAcceptedDelivery(await f.get(item))!;
  expect(approved.files).toMatchObject([{ name: 'report.txt', source }]);
  const original = await f.api('work/results/' + approved.resultId + '?view=detail');
  expect(
    (await f.request(base + '/artifacts', { value: extra, result_id: approved.resultId })).status,
  ).toBe(409);
  await f.api(base + '/artifacts', { value: extra });
  await f.api(base + '/artifacts', { value: extra });
  await writeFile(source, 'REPLACEMENT');
  await f.reopen().collectResults();
  const saved = await f.get(item);
  expect(saved).toMatchObject({ stage: 'done', acceptedDeliveryVersion: 1, artifacts: [extra] });
  expect(saved.executions).toEqual([approved]);
  expect(await f.api('work/results/' + approved.resultId + '?view=detail')).toEqual(original);
  const replay = {
    id: approved.resultId,
    taskId: approved.taskId,
    executor: approved.executor,
    at: approved.at,
    title: item.title,
    sceneId: f.scene,
    summary: 'late',
    status: 'done' as const,
    files: [{ ...approved.files![0], source: extra, path: extra }],
  };
  recordWorkExecution(saved, replay);
  expect(saved.executions).toEqual([approved]);
  expect(replay.files).toEqual(approved.files);
  expect(await downstream()).toEqual([{ file: approved.files![0].path, text: 'ONE' }]);
});

it('revises a pending file list once and rejects stale checks, supplements and acceptance', async () => {
  const { f, item, base, source, extra, downstream } = await report();
  await f.run(item);
  await f.finish('[报告](report.txt)');
  const first = workLatestDelivery(await f.get(item))!;
  const claim = { resultId: first.resultId, expectedVersion: 1 };
  const check = {
    resultId: first.resultId,
    planVersion: 1,
    index: 0,
    verdict: 'pass',
    evidence: 'ONE',
  };
  await f.api(base + '/criteria', check);
  const before = workLatestDelivery(await f.get(item))!;
  expect((await f.request(base + '/artifacts', { value: extra, result_id: 'wrong' })).status).toBe(
    409,
  );
  await f.api(base + '/artifacts', { value: source, result_id: first.resultId });
  expect(workLatestDelivery(await f.get(item))).toEqual(before);
  await writeFile(source, 'REPLACEMENT');
  await f.api(base + '/artifacts', { value: extra, result_id: first.resultId });
  const second = workLatestDelivery(await f.get(item))!;
  expect(second).toMatchObject({
    deliveryVersion: 2,
    taskId: first.taskId,
    supplementOf: first.resultId,
  });
  expect(second.resultId).not.toBe(first.resultId);
  expect(second.reviews).toBeUndefined();
  expect(second.files).toEqual([first.files![0], expect.objectContaining({ source: extra })]);
  await f.api(base + '/artifacts', { value: extra, result_id: second.resultId });
  await f.reopen().collectResults();
  expect((await f.get(item)).executions).toEqual([before, second]);
  expect(
    (await f.request(base + '/artifacts', { value: extra, result_id: first.resultId })).status,
  ).toBe(409);
  expect((await f.request(base + '/criteria', check)).status).toBe(409);
  expect((await f.request(base + '/acceptance', claim)).status).toBe(409);
  expect((await f.get(item)).stage).toBe('review');
  expect((await f.request('work/results/' + first.resultId + '/files/1')).status).toBe(404);
  await f.api(base + '/criteria', {
    ...check,
    resultId: second.resultId,
    evidence: 'ONE and EXTRA',
  });
  await f.accept(item);
  await rm(extra);
  await f.reopen().collectResults();
  expect((await f.get(item)).acceptedDeliveryVersion).toBe(2);
  expect(await downstream()).toEqual([
    { file: first.files![0].path, text: 'ONE' },
    { file: second.files![1].path, text: 'EXTRA' },
  ]);
  expect(f.callbacks).toHaveLength(0);
});

it('keeps the accepted version available when a new run submits revised files', async () => {
  const { f, item, base, source, extra, downstream } = await report();
  await f.run(item);
  await f.finish('[报告](report.txt)');
  await f.accept(item);
  const first = workAcceptedDelivery(await f.get(item))!;
  await f.api(base + '/artifacts', { value: extra });
  await f.api(base, { stage: 'todo' }, 'PATCH');
  await f.run(item);
  await writeFile(source, 'TWO');
  await f.finish('[新版](report.txt) [附录](extra.txt)');
  expect(
    (await f.request(base + '/acceptance', { resultId: first.resultId, expectedVersion: 1 }))
      .status,
  ).toBe(409);
  await f.accept(item);
  await f.reopen().collectResults();
  const saved = await f.get(item);
  expect(saved.executions![0]).toEqual(first);
  expect(await readFile(first.files![0].path, 'utf8')).toBe('ONE');
  const second = workAcceptedDelivery(saved)!;
  expect(second.deliveryVersion).toBe(2);
  expect(await downstream()).toEqual([
    { file: second.files![0].path, text: 'TWO' },
    { file: second.files![1].path, text: 'EXTRA' },
  ]);
});

it('enforces the file limit and revises the same path only if its contents changed', async () => {
  const { f, item, base, source, extra } = await report();
  const names = ['report.txt', ...Array.from({ length: 19 }, (_, i) => 'note-' + i + '.txt')];
  for (const name of names.slice(1)) await writeFile(path.join(f.project, name), name);
  await f.run(item);
  await f.finish('交付物：' + names.map((name) => '[附件](' + name + ')').join(' '));
  const first = workLatestDelivery(await f.get(item))!;
  const rejected = await f.request(base + '/artifacts', { value: extra });
  expect(rejected.status).toBe(400);
  expect((await rejected.json()).error).toContain('20');
  await writeFile(source, 'TWO');
  await f.api(base + '/artifacts', { value: source, result_id: first.resultId });
  await f.api(base + '/artifacts', { value: source });
  await f.reopen().collectResults();
  const current = await f.get(item);
  expect(current.artifacts).toEqual([source]);
  expect(current.executions).toHaveLength(2);
  const second = workLatestDelivery(current)!;
  expect(second.files!.map((file) => file.name)).toEqual(names);
  expect(second.files!.slice(1)).toEqual(first.files!.slice(1));
  expect(await readFile(first.files![0].path, 'utf8')).toBe('ONE');
  expect(await readFile(second.files![0].path, 'utf8')).toBe('TWO');
});

it('rejects a supplement if acceptance commits while its file is being archived', async () => {
  const { f, item, base, extra } = await report();
  await f.run(item);
  await f.finish('[报告](report.txt)');
  const first = workLatestDelivery(await f.get(item))!;
  const archive = deliveries.archiveWorkDelivery;
  const copying = vi
    .spyOn(deliveries, 'archiveWorkDelivery')
    .mockImplementationOnce(async (...args) => {
      const file = await archive(...args);
      await f.accept(item);
      return file;
    });
  try {
    expect(
      (await f.request(base + '/artifacts', { value: extra, result_id: first.resultId })).status,
    ).toBe(409);
  } finally {
    copying.mockRestore();
  }
  await f.reopen().collectResults();
  expect(await f.get(item)).toMatchObject({ stage: 'done', artifacts: [], executions: [first] });
});

it('keeps a late Being acknowledgement on the old version without sending a duplicate event', async () => {
  const { f, item, base, extra } = await report();
  await f.api(base + '/automation', {
    scene_id: f.scene,
    handoff: { executor: 'being', instruction: '核实文件' },
  });
  await f.run(item);
  const send = portal.portalRequest;
  const delivery = vi.spyOn(portal, 'portalRequest').mockImplementationOnce(async (...args) => {
    const response = await send(...args);
    await f.api(base + '/artifacts', { value: extra });
    return response;
  });
  try {
    await f.finish('[报告](report.txt)');
  } finally {
    delivery.mockRestore();
  }
  await f.reopen().collectResults();
  const current = await f.get(item);
  const [first, second] = current.executions!;
  expect(f.callbacks).toHaveLength(1);
  expect(current.handoff?.callback?.resultId).toBe(first.resultId);
  expect((await f.api(base + '?view=summary')).attention).toMatchObject({
    kind: 'review_delivery',
    id: second.resultId,
  });
  expect(
    (await f.request(base + '/acceptance', { resultId: first.resultId, expectedVersion: 1 }))
      .status,
  ).toBe(409);
});

it('never applies a stale automatic verdict to a supplemented delivery', async () => {
  const { f, item, base, extra } = await report();
  await f.run(item);
  await f.finish('[报告](report.txt)');
  const first = workLatestDelivery(await f.get(item))!;
  await f.api(base + '/automation', {
    scene_id: f.scene,
    handoff: { executor: 'internal', instruction: '核实文件' },
  });
  await f.api(base + '/artifacts', { value: extra });
  await f.network.collectResults();
  const second = workLatestDelivery(await f.get(item))!;
  expect(f.tasks[1].brief).toBe(
    ['交一份报告', '核实文件', '待验收交付：', ...second.files!.map(file => file.path), '验收：核实报告内容'].join('\n'),
  );
  await f.finish('WORK_REVIEW_PASS ' + first.resultId);
  await f.reopen().collectResults();
  expect((await f.get(item)).stage).toBe('review');
  expect(workAcceptedDelivery(await f.get(item))).toBeUndefined();
  expect(
    (await f.request(base + '/acceptance', { resultId: first.resultId, expectedVersion: 1 }))
      .status,
  ).toBe(409);
  await f.accept(item);
  expect(workAcceptedDelivery(await f.get(item))).toEqual(second);
});

it('revises the worker delivery after a review report and still requires human acceptance', async () => {
  const { f, item, base, extra } = await report();
  await f.api(base + '/automation', {
    scene_id: f.scene,
    handoff: { executor: 'internal', instruction: '复核', requireHumanAcceptance: true },
  });
  await f.run(item);
  await f.finish('[报告](report.txt)');
  const first = workLatestDelivery(await f.get(item))!;
  await f.finish('WORK_REVIEW_PASS ' + first.resultId);
  const review = (await f.get(item)).executions![1];
  expect(
    (await f.request(base + '/artifacts', { value: extra, result_id: review.resultId })).status,
  ).toBe(409);
  await f.api(base + '/artifacts', { value: extra, result_id: first.resultId });
  await f.reopen().collectResults();
  const pending = await f.get(item);
  expect(pending.stage).toBe('review');
  expect(pending.executions!.slice(0, 2)).toEqual([first, review]);
  expect(workLatestDelivery(pending)).toMatchObject({ deliveryVersion: 2, taskId: first.taskId });
  expect(f.tasks).toHaveLength(2);
  await f.accept(item);
  expect((await f.get(item)).acceptedDeliveryVersion).toBe(2);
});

it.each([false, true])(
  'keeps the latest execution receipt separate from a supplement after restart (review: %s)',
  async (review) => {
    const { f, item, base, extra } = await report();
    if (review)
      await f.api(base + '/automation', {
        scene_id: f.scene,
        handoff: { executor: 'internal', instruction: '复核', requireHumanAcceptance: true },
      });
    await f.run(item);
    await f.finish('[报告](report.txt)');
    const worker = workLatestDelivery(await f.get(item))!;
    if (review) await f.finish('WORK_REVIEW_PASS ' + worker.resultId);
    const before = (await f.api(base + '?view=summary')).latest_run;
    await f.api(base + '/artifacts', { value: extra, result_id: worker.resultId });
    const saved = await f.get(item);
    const updated = workLatestDelivery(saved)!;
    expect(workRunExecution(saved, worker.taskId)).toEqual(worker);
    const readTasks = vi.spyOn(f.reopen(), 'readTasks');
    f.tasks.length = 0;
    const summary = await f.api(base + '?view=summary');
    expect(summary.delivery).toMatchObject({
      id: updated.resultId,
      run_id: worker.taskId,
      version: 2,
    });
    expect(summary.latest_run).toEqual(before);
    expect(readTasks).not.toHaveBeenCalled();
  },
);

it.each([true, false])(
  'binds the Being review to the version actually sent (sent before addition: %s)',
  async (sent) => {
    const { f, item, base, extra } = await report();
    const handoff = { executor: 'being', instruction: '核实文件' };
    if (sent) await f.api(base + '/automation', { scene_id: f.scene, handoff });
    await f.run(item);
    await f.finish('[报告](report.txt)');
    const first = workLatestDelivery(await f.get(item))!;
    if (!sent) await f.api(base + '/automation', { scene_id: f.scene, handoff });
    expect(f.callbacks).toHaveLength(sent ? 1 : 0);
    const previous = { resultId: first.resultId, expectedVersion: 1 };
    if (sent) await f.api(base + '/review-start', previous);
    await f.api(base + '/artifacts', { value: extra });
    await f.reopen().collectResults();
    await f.network.collectResults();
    const second = workLatestDelivery(await f.get(item))!;
    expect((await f.request(base + '/review-start', previous)).status).toBe(409);
    expect((await f.request(base + '/acceptance', previous)).status).toBe(409);
    const summary = await f.api(base + '?view=summary');
    const page = await f.api('work/results');
    expect(f.callbacks).toHaveLength(1);
    expect(f.callbacks[0].summary).toContain(sent ? first.resultId : second.resultId);
    expect(f.callbacks[0].summary).toContain('path 归档快照');
    expect(
      page.entries.find((row: { id: string }) => row.id === second.resultId).portalCallback,
    ).toBe(sent ? 'suppressed' : 'sent');
    const current = { resultId: second.resultId, expectedVersion: 1 };
    if (sent) {
      expect(summary.being_review).toBeUndefined();
      expect(summary.attention).toMatchObject({ kind: 'review_delivery', id: second.resultId });
      expect((await f.request(base + '/review-start', current)).status).toBe(409);
    } else {
      expect(summary.being_review.status).toBe('sent');
      await f.api(base + '/review-start', current);
    }
    await f.accept(item);
    expect(workAcceptedDelivery(await f.get(item))).toEqual(second);
  },
);

it.each(['overwrite', 'delete', 'manual'])(
  'reviews and passes the same archived bytes downstream after %s',
  async (mode) => {
    const { f, item, base, source, downstream } = await report('report.md');
    const relative = 'assets/series.csv';
    const markdown = 'ONE [数据](assets/series.csv)';
    await writeFile(source, markdown);
    await mkdir(path.join(f.project, 'assets'));
    const asset = path.join(f.project, relative);
    await writeFile(asset, 'asset-v1');
    // Registering the original as task material must not reintroduce it into a review brief.
    await f.api(base + '/artifacts', { value: source });
    await f.api(base + '/automation', {
      scene_id: f.scene,
      handoff: {
        executor: 'internal',
        instruction: '核实文件',
        requireHumanAcceptance: mode === 'manual',
      },
    });
    await f.run(item);
    await f.finish('[报告](report.md) [数据](assets/series.csv)');
    const delivery = workLatestDelivery(await f.get(item))!;
    const review = f.tasks[1];
    expect(review.brief).not.toContain(source);
    expect(review.brief).not.toContain(asset);
    expect(review.brief).toContain(relative);
    expect(review.brief).not.toMatch(/请只读|WORK_REVIEW|逐项报告/);
    const files = review.brief!.split('\n').filter((line) => line.startsWith(f.root));
    expect(files).toEqual(delivery.files!.map((file) => file.path));
    if (mode === 'delete') await rm(source);
    else await writeFile(source, 'TWO');
    await writeFile(asset, 'asset-v2');
    const read = await Promise.all(
      files.map(async (file) => ({ file, text: await readFile(file, 'utf8') })),
    );
    expect(read.map((row) => row.text)).toEqual([markdown, 'asset-v1']);
    const reference = await f.api('work/results/' + delivery.resultId + '/files/0');
    expect(reference.links).toContainEqual([
      relative,
      'beings://desktop/api/work/results/' + delivery.resultId + '/files/1',
    ]);
    await f.finish('WORK_REVIEW_PASS ' + delivery.resultId);
    await f.reopen().collectResults();
    expect((await f.get(item)).stage).toBe('review');
    expect(workAcceptedDelivery(await f.get(item))).toBeUndefined();
    if (mode === 'manual') {
      const preview = JSON.parse(
        await f.network.context(
          'delivery-file ' +
            JSON.stringify({
              item_id: item.id,
              resultId: delivery.resultId,
              source,
            }),
        ),
      );
      expect(preview).toMatchObject({ path: source, snapshotPath: files[0] });
      expect(await readFile(preview.path, 'utf8')).toBe('TWO');
    }
    await f.accept(item);
    expect(workAcceptedDelivery(await f.get(item))).toEqual(delivery);
    expect(await downstream()).toEqual(read);
  },
);
