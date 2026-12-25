import { chmod, mkdir, readFile, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { archiveWorkDeliveries } from '../../desktop/main/work/deliveries';
import { createDeliveryFixture } from './delivery-fixture';

async function chain(requirement: string, review = false) {
  const fixture = await createDeliveryFixture();
  const { api, scene, make, run } = fixture;
  const item = await make('报告', { description: requirement, acceptanceCriteria: [requirement] });
  const next = await make('核对');
  await api('work/items/' + next.id + '/automation', {
    scene_id: scene, wakeup: { kind: 'task_done', itemId: item.id, executor: 'internal', instruction: '核对交付' },
  });
  if (review) await api('work/items/' + item.id + '/automation', {
    scene_id: scene, handoff: { executor: 'internal', instruction: '检查文件' },
  });
  await run(item);
  const accept = (resultId: string) => fixture.request('work/items/' + item.id + '/acceptance', { resultId, expectedVersion: 1 });
  async function blocked(...missing: string[]) {
    await fixture.reopen().collectResults();
    const saved = await fixture.get(item);
    const receipt = saved.executions!.at(-1)!;
    expect((await accept(receipt.resultId)).status).toBe(409);
    expect(saved.stage).toBe('blocked');
    expect(receipt.deliveryVersion).toBeUndefined();
    expect(receipt.files).toBeUndefined();
    const [blocker] = await api('work/blockers');
    for (const name of missing) expect(blocker.reason).toContain(name);
    await fixture.reopen().collectResults();
    expect((await fixture.get(item)).acceptedResultId).toBeUndefined();
    expect((await fixture.get(next)).stage).toBe('todo');
    expect(fixture.tasks).toHaveLength(1);
    return receipt.resultId;
  }
  return { fixture, item, blocked, accept };
}

it.each(['`B/report.txt`', '[签到表](B/report.txt)'])('never substitutes another task’s %s for a missing or repaired output', async other => {
  const { fixture: f, item, blocked, accept } = await chain('必须交 A/report.txt', true);
  await mkdir(path.join(f.project, 'B'));
  await writeFile(path.join(f.project, 'B/report.txt'), 'OTHER');
  const reply = '本轮交付：[报告](A/report.txt)。其他任务：' + other + '。';
  await f.finish(reply);
  const old = await blocked('A/report.txt', '不存在');

  await mkdir(path.join(f.project, 'A'));
  await writeFile(path.join(f.project, 'A/report.txt'), 'INTENDED');
  await f.run(item);
  await f.finish(reply + '\nWORK_DELIVERED');
  await f.network.collectResults();
  const delivery = (await f.get(item)).executions![1];
  expect(delivery.deliveryVersion).toBe(1);
  expect(delivery.files).toHaveLength(1);
  const [file] = delivery.files!;
  expect(await readFile(file.path, 'utf8')).toBe('INTENDED');
  expect((await accept(old)).status).toBe(409);
  expect(f.tasks).toHaveLength(3);
  await f.finish('WORK_REVIEW_PASS ' + delivery.resultId);
  await f.reopen().collectResults();
  expect(await f.get(item)).toMatchObject({ stage: 'done', acceptedResultId: delivery.resultId });
  expect(f.tasks).toHaveLength(4);
  expect(f.tasks.at(-1)!.brief).toContain(file.path);
});

it.each([
  ['交一份议程', '本轮交付：[议程](missing.html)。', 'missing.html'],
  ['必须给可打开的 board.csv，只有说明不算交付。', '网络错误，请稍后重试。', 'board.csv'],
  ['必须交 A/report.txt', '已完成\nWORK_DELIVERED', 'A/report.txt'],
  ['必须交 A/report.txt', '交付物：[另一份](report.txt)', 'A/report.txt'],
  ['必须交 report.txt 和 b.txt', '交付物：[报告](report.txt) [附录](b.txt)', 'b.txt'],
  ['必须交 report.txt 和 b.txt', '交付物：[报告](report.txt)', 'b.txt'],
  ['必须交付 report.txt，extra.csv', '交付物：report.txt', 'extra.csv'],
  ['提交报告', '交付物：[报告](report.txt)；[附件](extra.csv)', 'extra.csv'],
  ['提交报告', '交付文件：report.txt，extra.bin', 'extra.bin'],
  ['提交报告', '交付物：file.bin', 'file.bin'],
  ['提交报告', '交付物：\n\n[报告](missing.bin)', 'missing.bin'],
  ['必须交 report.txt，必须交 extra.csv', '交付物：report.txt', 'extra.csv'],
])('blocks incomplete results for %s with reply %s through the acceptance API', async (requirement, reply, missing) => {
  const { fixture: f, blocked } = await chain(requirement);
  await writeFile(path.join(f.project, 'report.txt'), 'FIRST');
  await f.finish(reply);
  await blocked(missing);
});

it.each([[19, false], [20, false], [21, false], [21, true]] as const)('checks every one of %i files (first missing: %s) before waking the next task', async (count, gap) => {
  const { fixture: f, item, blocked } = await chain('交齐所有文件');
  const files = Array.from({ length: count }, (_, i) => 'p' + (i + 1) + '.txt');
  for (const name of files.slice(gap ? 1 : 0)) await writeFile(path.join(f.project, name), name);
  await f.finish('交付物：' + files.map(name => '[件](' + name + ')').join(' '));
  if (count > 20) {
    await blocked('p21.txt', '20', ...(gap ? ['p1.txt'] : []));
    return;
  }
  await f.accept(item);
  await f.reopen().collectResults();
  const received = (await f.get(item)).executions![0].files!;
  expect(received.map(file => file.name)).toEqual(files);
  expect(f.tasks).toHaveLength(2);
  for (const file of received) {
    expect(f.tasks[1].brief).toContain(file.path);
    expect(await readFile(file.path, 'utf8')).toBe(file.name);
  }
});

it.each(['必须交付：report.txt', 'Must deliver report.txt using input.csv'])('only requires named outputs in %s', async requirement => {
  const { fixture: f, item } = await chain(requirement);
  await writeFile(path.join(f.project, 'report.txt'), 'REPORT');
  await f.finish('交付物：report.txt');
  await f.accept(item);
  expect((await f.get(item)).executions![0].files!.map(file => file.name)).toEqual(['report.txt']);
});

it.each([
  ['交付物：[报告](report.txt)，参考：[输入](input.csv)', ['report.txt']],
  ['交付物：[网站](https://example.org/guide.md)。其他任务：`input.csv`。', []],
  ['交付物：report.txt，另存.bin', ['report.txt', '另存.bin']],
] as const)('keeps the local manifest scoped to %s', async (reply, expected) => {
  const { root, project } = await createDeliveryFixture();
  for (const name of ['report.txt', 'input.csv', '另存.bin']) await writeFile(path.join(project, name), name);
  const files = await archiveWorkDeliveries(root, project, reply);
  expect(files.map(file => file.name)).toEqual(expected);
});

it('accepts text-only work with an input example and a web link', async () => {
  const { fixture: f, item } = await chain('参考 board.csv，仅交文字');
  await f.finish('说明见[网站](https://example.org/guide.md)，示例输入 `board.csv`。');
  await f.accept(item);
  await f.reopen().collectResults();
  expect(await f.get(item)).toMatchObject({ stage: 'done', acceptedDeliveryVersion: 1 });
  expect(f.tasks[1].brief).toContain('说明见');
});

it('explains a directory, oversized file and unreadable file without falling back to a sibling', async () => {
  const { root, project } = await createDeliveryFixture();
  await writeFile(path.join(project, 'other.txt'), 'UNRELATED');
  const target = path.join(project, 'output.txt');
  const archive = () => archiveWorkDeliveries(root, project, '交付物：[报告](output.txt)。\n\n参考 [旧稿](other.txt)。');
  await writeFile(target, '');
  await truncate(target, 32 * 1024 * 1024 + 1);
  await expect(archive()).rejects.toThrow(/32 MiB/);
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    await truncate(target);
    await chmod(target, 0);
    try { await expect(archive()).rejects.toThrow(/权限/); }
    finally { await chmod(target, 0o600); }
  }
  await mkdir(path.join(project, 'folder.txt'));
  await expect(archiveWorkDeliveries(root, project, '[文件](folder.txt) 和 `other.txt`')).rejects.toThrow(/目录/);
});

it.each(['WORK_PROGRESS', 'WORK_NEEDS_INPUT'])('keeps %s and its explanation when the file is not due yet', async marker => {
  const { fixture: f, item } = await chain('必须交 agenda.txt');
  const popups: boolean[] = [];
  f.network.onBlockersChanged = (_, showWindow) => popups.push(showWindow);
  await f.finish('请提供日期。\n' + marker);
  expect(popups).toEqual([marker === 'WORK_NEEDS_INPUT']);
  await f.reopen().collectResults();
  const [blocker] = await f.api('work/blockers');
  expect(blocker.reason).toContain('请提供日期。');
  expect(!!blocker.progressOnly).toBe(marker === 'WORK_PROGRESS');
  const page = await f.api('work/attention?view=summary&scope=all');
  expect(page.entries.find((row: { id:string }) => row.id === item.id)?.attention.kind)
    .toBe(marker === 'WORK_PROGRESS' ? 'continue_run' : 'answer_executor');
  expect((await f.get(item)).executions![0].deliveryVersion).toBeUndefined();
  expect(f.tasks).toHaveLength(1);
});

it.each(['', '   ', 'WORK_DELIVERED'])('rejects an empty receipt %j after reopening and blocks automatic review', async output => {
  const { fixture: f, item, blocked } = await chain('请提供简短的文字总结', true);
  await f.finish(output);
  await blocked('没有最终回复');
  expect((await f.get(item)).executions?.[0]).toMatchObject({ status:'done', noOutput:true });
});

it.each(['', '第二步完成一半。\nWORK_PROGRESS'])('keeps a prior version readable but not reviewable while %j awaits continuation', async output => {
  const { fixture: f, item, accept } = await chain('交一份简短的文字报告');
  await f.finish('第一版报告');
  const first = (await f.get(item)).executions![0];
  await f.run(item);
  await f.finish(output);
  await f.reopen().collectResults();
  const base = 'work/items/' + item.id;
  expect((await f.get(item)).executions![0]).toEqual(first);
  expect((await accept(first.resultId)).status).toBe(409);
  expect((await f.request(base, { stage: 'review' }, 'PATCH')).status).toBe(409);
  expect((await f.request(base, { stage: 'done' }, 'PATCH')).status).toBe(409);
  await f.run(item);
  await f.finish('第二版完整报告\nWORK_DELIVERED');
  await f.accept(item);
  expect(await f.get(item)).toMatchObject({ stage: 'done', acceptedDeliveryVersion: 2 });
});

it.each([
  ['已核对一项。\nWORK_PROGRESS', 'progressOnly'],
  ['审核时间范围？\nWORK_NEEDS_INPUT', 'needsInput'],
  ['', 'noOutput'],
] as const)('continues the reviewer on the original delivery after %j', async (output, flag) => {
  const { fixture: f, item, accept } = await chain('交一份简短的文字报告', true);
  await f.finish('唯一一版报告');
  const [worker, reviewer] = f.tasks;
  await f.finish(output);
  await f.reopen().collectResults();
  const saved = await f.get(item);
  expect(saved.stage).toBe('blocked');
  expect(saved.executions).toMatchObject([
    { taskId: worker.id, deliveryVersion: 1 },
    { taskId: reviewer.id, [flag]: true },
  ]);
  expect(saved.executions![1].deliveryVersion).toBeUndefined();
  expect((await accept(worker.id)).status).toBe(409);
  const [blocker] = await f.api('work/blockers');
  expect(blocker.taskId).toBe(reviewer.id);
  expect(!!blocker.progressOnly).toBe(flag === 'progressOnly');
  expect(f.tasks).toHaveLength(2);
  await f.api('work/blockers', { id: blocker.id, action: 'retry', note: '继续审核三月的报告。' });
  const resumed = f.tasks[2];
  expect(resumed.parentTaskId).toBe(reviewer.id);
  expect(resumed.brief).toContain('WORK_REVIEW_PASS ' + worker.id);
  expect(resumed.brief).not.toContain('WORK_DELIVERED');
  await f.finish('核对通过\nWORK_REVIEW_PASS ' + worker.id);
  expect(await f.get(item)).toMatchObject({
    stage: 'done', acceptedResultId: worker.id, acceptedDeliveryVersion: 1,
    handoff: { runId: resumed.id },
  });
});

it('retains mandatory human acceptance when resuming a review', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('人工确认报告');
  await f.api('work/items/' + item.id + '/automation', {
    scene_id: f.scene,
    handoff: { executor: 'internal', instruction: '复核内容', requireHumanAcceptance: true },
  });
  await f.run(item);
  await f.finish('报告正文');
  await f.finish('已核对一项。\nWORK_PROGRESS');
  const [worker, reviewer] = f.tasks;
  const [blocker] = await f.api('work/blockers');
  await f.api('work/blockers', { id: blocker.id, action: 'retry' });
  const resumed = f.tasks[2];
  expect(resumed.parentTaskId).toBe(reviewer.id);
  expect(resumed.brief).toContain('由用户确认');
  expect(resumed.brief).not.toContain('WORK_REVIEW_PASS');
  await f.finish('WORK_REVIEW_PASS ' + worker.id);
  expect((await f.get(item)).stage).toBe('review');
  await f.accept(item);
  expect((await f.get(item)).acceptedResultId).toBe(worker.id);
});

it('preserves URL versus literal paths and ignores links under a separate reference label', async () => {
  const { root, project } = await createDeliveryFixture();
  for (const name of ['file A.md', 'file%20A.md', 'input.csv']) await writeFile(path.join(project, name), name);
  const files = await archiveWorkDeliveries(root, project, '交付物：[报告](file%20A.md) 和 `file%20A.md`\n参考：[输入](input.csv)');
  expect(await Promise.all(files.map(file => readFile(file.path, 'utf8')))).toEqual(['file A.md', 'file%20A.md']);
});

it('keeps an unlabelled primary link alongside a separately labelled attachment', async () => {
  const { root, project } = await createDeliveryFixture();
  for (const name of ['report.txt', 'data.csv']) await writeFile(path.join(project, name), name);
  const files = await archiveWorkDeliveries(root, project, '[主件](report.txt)。另附[数据](data.csv)。');
  expect(files.map(file => file.name)).toEqual(['report.txt', 'data.csv']);
});

it('does not substitute a reference for an invalid declared target', async () => {
  const { fixture: f, blocked } = await chain('交付议程');
  await writeFile(path.join(f.project, 'other.txt'), 'OTHER');
  await mkdir(path.join(f.project, 'agenda'));
  await f.finish('本轮交付：[议程](agenda/)。其他任务：`other.txt`。');
  await blocked('agenda/');
});

it('takes an explicit file requirement from the launch title and preserves quoted spaces', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('必须交付 `report final.csv` 文件');
  await f.run(item);
  await f.finish('网络错误，请稍后重试。');
  expect((await f.get(item)).stage).toBe('blocked');
  const [blocker] = await f.api('work/blockers');
  expect(blocker.reason).toContain('report final.csv');
  await writeFile(path.join(f.project, 'report final.csv'), 'SUBMITTED');
  await f.run(item);
  await f.finish('交付物：[报告](report%20final.csv)');
  await f.accept(item);
  expect((await f.get(item)).acceptedDeliveryVersion).toBe(1);
});
