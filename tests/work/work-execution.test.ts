import { expect, it } from 'vitest';
import { applyWorkOutcome, recordWorkExecution, setContinuedRun } from '../../desktop/main/work/execution';
import type { WorkData } from '../../desktop/main/work/items';
import { workReadTask } from '../../desktop/main/work/reads';
import { workLatestDelivery, workReviewExecution, type WorkItem, type WorkResult } from '../../desktop/shared/work/domain';

it.each(['pass', 'revise', 'waiting', 'manual'] as const)('keeps the original delivery through a continued review (%s)', verdict => {
  const item: WorkItem = {
    id: 'work_1', title: '交付', projectId: 'project', executor: 'codex', stage: 'in_progress',
    priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
    runIds: ['worker', 'review'], artifacts: [], notes: [], runRoots: { followup: 'review' },
    handoff: { kind: 'review', id: 'rule', sceneId: 'room', executor: 'deepseek', instruction: '核对',
      status: 'started', runId: 'review', requireHumanAcceptance: verdict === 'manual' },
  };
  const data: WorkData = { items: [item], results: [], since: 1, pending: [] };
  const delivery: WorkResult = { id: 'v1', taskId: 'worker', executor: 'codex', at: 2, planVersion: 1,
    status: 'done', sceneId: 'room', title: item.title, summary: '完成' };
  recordWorkExecution(item, delivery);
  recordWorkExecution(item, delivery);
  setContinuedRun(item, { taskId: 'followup' });
  expect(item.handoff?.runId).toBe('followup');
  if (verdict === 'waiting') item.questions = [{ id: 'q', prompt: '确认', options: [], status: 'answered',
    answer: '继续', resume: { taskId: 'followup', sceneId: 'room' } }];
  const report: WorkResult = { id: 'report', taskId: 'followup', executor: 'deepseek', at: 3,
    status: 'done', sceneId: 'room', title: item.title,
    summary: verdict === 'revise' ? 'WORK_REVIEW_REVISE v1' : 'WORK_REVIEW_PASS v1' };
  recordWorkExecution(item, report);
  expect(item.executions).toHaveLength(2);
  expect(report.deliveryVersion).toBeUndefined();
  expect(workReviewExecution(item)?.resultId).toBe('v1');
  const worker = workLatestDelivery(item)!;
  expect(worker).toMatchObject({ resultId: 'v1', deliveryVersion: 1 });
  applyWorkOutcome(data, report, item, { worker });
  expect(workReadTask(item, new Map())).toMatchObject({
    latest_run: { id: 'followup', result_id: 'report' },
    delivery: { status: verdict === 'pass' ? 'accepted' : 'available', id: 'v1', version: 1 },
  });
  expect(item.stage).toBe({ pass: 'done', revise: 'blocked', waiting: 'blocked', manual: 'review' }[verdict]);
  expect(item.acceptedResultId).toBe(verdict === 'pass' ? 'v1' : undefined);
  if (verdict === 'revise') expect(data.blockers).toMatchObject([{ taskId: 'worker', executor: 'codex' }]);
  else expect(data.blockers).toBeUndefined();
  delete item.handoff;
  recordWorkExecution(item, report);
  expect(workLatestDelivery(item)).toBe(worker);
  expect(report.deliveryVersion).toBeUndefined();
});

it('keeps the accepted delivery distinct from a newer run and falls back to version for old records', () => {
  const item: WorkItem = {
    id: 'work_2', title: '交付', projectId: 'project', executor: 'codex', stage: 'done',
    priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
    runIds: ['first', 'second'], artifacts: [], notes: [], acceptedResultId: 'v1',
    executions: [
      { resultId: 'v1', taskId: 'first', status: 'done', at: 1, executor: 'codex', deliveryVersion: 1 },
      { resultId: 'v2', taskId: 'second', status: 'done', at: 2, executor: 'codex', deliveryVersion: 2 },
    ],
  };
  expect(workLatestDelivery(item)?.resultId).toBe('v2');
  expect(workReviewExecution(item)?.resultId).toBe('v1');
  expect(workReadTask(item, new Map())).toMatchObject({
    latest_run: { id: 'second', result_id: 'v2' }, delivery: { id: 'v1', status: 'accepted' }, attention: null,
  });
  delete item.acceptedResultId;
  item.acceptedDeliveryVersion = 1;
  expect(workReadTask(item, new Map()).delivery).toMatchObject({ status: 'accepted', id: 'v1' });
});
