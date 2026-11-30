import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkItems } from '../desktop/main/portal/work-items';
import { workVerdictSummary, type WorkEventActor, type WorkItemFields } from '../desktop/shared/work';

const endpoint = 'fixture';
const human: WorkEventActor = { kind: 'human' };
const being: WorkEventActor = { kind: 'being' };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 }))); });

const fields: WorkItemFields = { title: '归档只收真改过的文件', description: '', projectId: '', goalId: '', executor: 'codex', priority: 'none', labels: [], dueDate: '', parentId: '' };
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-verdicts-'));
  roots.push(root);
  const items = new WorkItems(root);
  const work = await items.create(endpoint, fields);
  const deliver = (version: number) => items.update(endpoint, data => {
    (data.items[0].executions ??= []).push({ resultId: `sub_${version}`, taskId: `sub_${version}`, executor: 'codex', at: version, status: 'done', deliveryVersion: version });
  });
  const state = async () => { const data = await items.read(endpoint); return { item: data.items[0], verdicts: data.verdicts || [] }; };
  return { items, work, deliver, state };
}

it('appends criteria without touching the existing ones and refuses an empty one', async () => {
  const { items, work, state } = await fixture();
  const first = await items.addCriterion(endpoint, work.id, ' 归档里只有这次真改过的文件 ', human);
  expect(first).toMatchObject({ id: expect.stringMatching(/^crit_[0-9a-f-]{36}$/), text: '归档里只有这次真改过的文件', addedBy: 'human' });
  const second = await items.addCriterion(endpoint, work.id, '归档里只有这次真改过的文件', being);
  expect((await state()).item.criteria).toEqual([first, second]);
  expect(second).toMatchObject({ addedBy: 'being' });
  expect(second.id).not.toBe(first.id);
  await expect(items.addCriterion(endpoint, work.id, '  ', human)).rejects.toMatchObject({ code: 'invalid_argument', status: 400, message: expect.stringContaining('缺少 text') });
  await expect(items.addCriterion(endpoint, 'work_missing', '测试通过', human)).rejects.toMatchObject({ code: 'not_found', status: 404 });
  expect((await items.events(endpoint, { workId: work.id })).events.map(event => event.type)).toEqual(['work_created', 'work_updated', 'work_updated']);
});

it('refuses a verdict without evidence, source, a criterion of this item or a delivery', async () => {
  const { items, work, deliver, state } = await fixture();
  const other = await items.create(endpoint, { ...fields, title: '另一件事' });
  const criterion = await items.addCriterion(endpoint, work.id, '测试通过', human);
  const foreign = await items.addCriterion(endpoint, other.id, '别的任务的检查项', human);
  const verdict = { criterionId: criterion.id, result: 'pass' as const, evidence: 'npx vitest run：184 通过 0 失败', judgedBy: 'judy', source: 'verified' as const, actor: being };
  await expect(items.addVerdict(endpoint, work.id, verdict)).rejects.toMatchObject({ code: 'version_conflict', status: 409, message: '这个任务还没有交出成果，不能记录判定。' });
  await deliver(1);
  for (const evidence of ['', '   ', undefined])
    await expect(items.addVerdict(endpoint, work.id, { ...verdict, evidence: evidence as string })).rejects.toMatchObject({ code: 'invalid_argument', status: 400, message: expect.stringContaining('缺少 evidence') });
  await expect(items.addVerdict(endpoint, work.id, { ...verdict, source: undefined as never })).rejects.toMatchObject({ code: 'missing_evidence_source', status: 400 });
  await expect(items.addVerdict(endpoint, work.id, { ...verdict, source: 'trust_me' as never })).rejects.toMatchObject({ code: 'invalid_argument', message: expect.stringContaining('source 无效') });
  await expect(items.addVerdict(endpoint, work.id, { ...verdict, result: 'maybe' as never })).rejects.toMatchObject({ code: 'invalid_argument', message: expect.stringContaining('result 无效') });
  await expect(items.addVerdict(endpoint, work.id, { ...verdict, criterionId: foreign.id })).rejects.toMatchObject({ code: 'not_found', status: 404, message: expect.stringContaining('检查项不属于这个任务') });
  await expect(items.addVerdict(endpoint, work.id, { ...verdict, deliveryVersion: 2 })).rejects.toMatchObject({ code: 'version_conflict', status: 409, message: expect.stringContaining('当前最新是第 1 版') });
  expect((await state()).verdicts).toEqual([]);
});

it('keeps the earlier verdict when the same criterion and delivery are judged again', async () => {
  const { items, work, deliver, state } = await fixture();
  const [tests, archive] = [await items.addCriterion(endpoint, work.id, '测试通过', human), await items.addCriterion(endpoint, work.id, '归档干净', human)];
  await deliver(1);
  const returned = await items.addVerdict(endpoint, work.id, { criterionId: tests.id, deliveryVersion: 1, result: 'return', evidence: 'work.test.ts:42 失败', judgedBy: 'judy', source: 'verified', actor: being });
  const kept = await items.addVerdict(endpoint, work.id, { criterionId: archive.id, result: 'pass', evidence: '归档清单与 git diff --name-only 一致', judgedBy: 'judy', source: 'verified', actor: being });
  const passed = await items.addVerdict(endpoint, work.id, { criterionId: tests.id, result: 'pass', evidence: '重跑后 184 通过', judgedBy: '泽平', source: 'human_confirmed', actor: human });
  expect(returned).toMatchObject({ id: expect.stringMatching(/^verdict_/), deliveryVersion: 1, result: 'return', judgedAt: expect.any(Number) });
  expect(passed.id).not.toBe(returned.id);
  let { item, verdicts } = await state();
  expect(verdicts).toEqual([returned, kept, passed]);
  expect(workVerdictSummary(item, verdicts)).toEqual({ pass: 2, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: 2 });
  expect((await items.events(endpoint, { workId: work.id })).events.filter(event => event.type === 'verdict_recorded')).toMatchObject([
    { deliveryVersion: 1, runId: 'sub_1', source: 'verified', actor: being, cause: { kind: 'delivery', ref: 'sub_1' }, title: '检查退回：测试通过', detail: 'work.test.ts:42 失败' },
    { title: '检查通过：归档干净' }, { source: 'human_confirmed', actor: human, title: '检查通过：测试通过' },
  ]);
  expect(item.lastSource).toBe('human_confirmed');

  await deliver(2);
  await items.addVerdict(endpoint, work.id, { criterionId: archive.id, result: 'return', evidence: '第 2 版归档里多了 README.md', judgedBy: 'judy', source: 'verified', actor: being });
  ({ item, verdicts } = await state());
  expect(verdicts.map(verdict => [verdict.deliveryVersion, verdict.result])).toEqual([[1, 'return'], [1, 'pass'], [1, 'pass'], [2, 'return']]);
  expect(workVerdictSummary(item, verdicts)).toEqual({ pass: 0, return: 1, pending: 1, not_run: 0, undeterminable: 0, total: 2 });
  await expect(items.addVerdict(endpoint, work.id, { criterionId: tests.id, deliveryVersion: 1, result: 'pass', evidence: '迟到的第 1 版判定', judgedBy: 'judy', source: 'verified', actor: being }))
    .rejects.toMatchObject({ code: 'version_conflict', status: 409 });
});

it('refuses completion while a criterion of the delivery is unjudged or returned, and says which', async () => {
  const { items, work, deliver, state } = await fixture();
  const [tests, archive, mobile] = [await items.addCriterion(endpoint, work.id, '测试通过', human), await items.addCriterion(endpoint, work.id, '归档干净', human), await items.addCriterion(endpoint, work.id, '移动端能看', human)];
  await deliver(1);
  await items.addVerdict(endpoint, work.id, { criterionId: tests.id, result: 'pass', evidence: '184 通过', judgedBy: 'judy', source: 'verified', actor: being });
  // Unjudged criteria are listed by their text, for anyone who asks.
  const unjudged = '第 1 版成果还有 2 条检查没有判定：第 2 条「归档干净」、第 3 条「移动端能看」。';
  for (const source of ['self_report', 'verified', 'external_receipt'] as const)
    await expect(items.completeWork(endpoint, work.id, { source, by: being })).rejects.toMatchObject({ code: 'forbidden_boundary', status: 403, message: `${unjudged}完成需要人确认。` });
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human })).rejects.toMatchObject({
    code: 'unspecified', status: 409, message: `${unjudged}请先把每条检查判完，被退回的等新成果通过后，再确认完成。` });

  // A returned criterion is named, together with what is still unjudged.
  await items.addVerdict(endpoint, work.id, { criterionId: archive.id, result: 'return', evidence: '多了 README.md', judgedBy: 'judy', source: 'verified', actor: being });
  const returned = '第 1 版成果还有 1 条检查没有判定：第 3 条「移动端能看」。第 2 条「归档干净」被退回，退回之后还没有新成果。';
  await expect(items.completeWork(endpoint, work.id, { source: 'verified', by: being })).rejects.toMatchObject({ code: 'forbidden_boundary', message: `${returned}完成需要人确认。` });
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human })).rejects.toMatchObject({ code: 'unspecified', status: 409, message: expect.stringContaining(returned) });
  // An explicit "pending" verdict is still not a judgement.
  await items.addVerdict(endpoint, work.id, { criterionId: mobile.id, result: 'pending', evidence: '手边没有手机，明天看', judgedBy: 'human', source: 'human_confirmed', actor: human });
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human })).rejects.toMatchObject({ message: expect.stringContaining('第 3 条「移动端能看」') });
  await items.addVerdict(endpoint, work.id, { criterionId: mobile.id, result: 'pass', evidence: 'iPhone SE 上看过', judgedBy: 'human', source: 'human_confirmed', actor: human });
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human })).rejects.toMatchObject({
    code: 'unspecified', message: '第 2 条「归档干净」被退回，退回之后还没有新成果。请先把每条检查判完，被退回的等新成果通过后，再确认完成。' });
  await expect(items.completeWork(endpoint, work.id, { source: '' as never, by: being })).rejects.toMatchObject({ code: 'missing_evidence_source' });
  expect((await state()).item.closed).toBeUndefined();

  // A new delivery starts the checks over: passes on the old one do not carry.
  await deliver(2);
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human })).rejects.toMatchObject({ message: expect.stringContaining('第 2 版成果还有 3 条检查没有判定') });
  for (const criterion of [tests, archive, mobile])
    await items.addVerdict(endpoint, work.id, { criterionId: criterion.id, result: 'pass', evidence: '第 2 版逐条看过', judgedBy: 'judy', source: 'verified', actor: being });
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human }, () => { throw new Error('还有执行没结束'); })).rejects.toThrow('还有执行没结束');
  const done = await items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human, note: '三条检查都过了' });
  expect(done).toMatchObject({ closed: { outcome: 'done', at: expect.any(Number), by: human, reason: '三条检查都过了' }, acceptedDeliveryVersion: 2, lastSource: 'human_confirmed' });
  expect((await items.events(endpoint, { workId: work.id })).events.at(-1)).toMatchObject({ type: 'work_completed', source: 'human_confirmed', deliveryVersion: 2, detail: '三条检查都过了' });
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human })).rejects.toMatchObject({ code: 'already_exists', status: 409 });
});

it('completes only when a person confirms, even after every criterion passed or when the item has no criteria', async () => {
  const { items, work, deliver, state } = await fixture();
  const criterion = await items.addCriterion(endpoint, work.id, '测试通过', human);
  await deliver(1);
  await items.addVerdict(endpoint, work.id, { criterionId: criterion.id, result: 'pass', evidence: '184 通过', judgedBy: 'judy', source: 'verified', actor: being });
  // Every check passed, and it is still not the Being's to close, nor a person's under any other source.
  const refused = { code: 'forbidden_boundary', status: 403, message: '完成需要人确认。' };
  await expect(items.completeWork(endpoint, work.id, { source: 'verified', by: being })).rejects.toMatchObject(refused);
  await expect(items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: being })).rejects.toMatchObject(refused);
  await expect(items.completeWork(endpoint, work.id, { source: 'verified', by: human })).rejects.toMatchObject(refused);
  expect((await state()).item.closed).toBeUndefined();
  expect(await items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human })).toMatchObject({ closed: { outcome: 'done', by: human }, lastSource: 'human_confirmed' });
  const plain = await items.create(endpoint, { ...fields, title: '没有检查项的小事' });
  await expect(items.completeWork(endpoint, plain.id, { source: 'self_report', by: being })).rejects.toMatchObject(refused);
  expect(await items.completeWork(endpoint, plain.id, { source: 'human_confirmed', by: human })).toMatchObject({ closed: { outcome: 'done' } });
});

it('lets only a person complete an item that has criteria but never had a delivery, and ends the wait with the completion', async () => {
  const { items, work, state } = await fixture();
  await items.addCriterion(endpoint, work.id, '测试通过', human);
  await items.setWaiting(endpoint, work.id, { kind: 'human_check', on: '泽平' }, { actor: being });
  await expect(items.completeWork(endpoint, work.id, { source: 'verified', by: being })).rejects.toMatchObject({
    code: 'forbidden_boundary', status: 403, message: '还没有成果，1 条检查都还没有判定：第 1 条「测试通过」。完成需要人确认。' });
  const done = await items.completeWork(endpoint, work.id, { source: 'human_confirmed', by: human });
  expect(done).toMatchObject({ closed: { outcome: 'done', by: human }, lastSource: 'human_confirmed' });
  expect((await state()).item.waiting).toBeUndefined();
  expect((await items.events(endpoint, { workId: work.id })).events.slice(-2).map(event => event.type)).toEqual(['waiting_cleared', 'work_completed']);
});

it('cancels with a reason only, and only for a person', async () => {
  const { items, work } = await fixture();
  await expect(items.cancelWork(endpoint, work.id, { reason: ' ', by: human })).rejects.toMatchObject({ code: 'invalid_argument', message: expect.stringContaining('缺少 reason') });
  await expect(items.cancelWork(endpoint, work.id, { reason: '我觉得不用做了', by: being })).rejects.toMatchObject({ code: 'forbidden_boundary', status: 403, message: expect.stringContaining('取消任务要由人来做') });
  expect(await items.cancelWork(endpoint, work.id, { reason: '方向变了，不做了', by: human })).toMatchObject({ closed: { outcome: 'cancelled', at: expect.any(Number), by: human, reason: '方向变了，不做了' } });
  expect((await items.events(endpoint, { workId: work.id })).events.at(-1)).toMatchObject({ type: 'work_cancelled', actor: human, source: 'human_confirmed', detail: '方向变了，不做了' });
  await expect(items.cancelWork(endpoint, work.id, { reason: '再取消一次', by: human })).rejects.toMatchObject({ code: 'already_exists', status: 409 });
});
