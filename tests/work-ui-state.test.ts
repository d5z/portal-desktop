import { describe, expect, it } from 'vitest';
import { workLatestDelivery, workNextActor, workUiState, workVerdictSummary, type WorkItem, type WorkVerdict, type WorkWaiting } from '../desktop/shared/work';

const item = (fields: Partial<WorkItem> = {}): WorkItem => ({
  id: 'work_fixture', title: '整理归档', description: '', projectId: '', executor: '', stage: 'in_progress', priority: 'none',
  labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], ...fields,
});
const waiting = (kind: WorkWaiting['kind']): WorkWaiting => ({ kind, on: 'GitHub', since: 1 });
const delivery = { version: 2, resultId: 'sub_second', runId: 'sub_second', at: 2 };
const criteria = [{ id: 'crit_a', text: '只收真改过的文件', addedAt: 1, addedBy: 'human' }, { id: 'crit_b', text: '测试通过', addedAt: 1, addedBy: 'human' }];
const verdict = (criterionId: string, result: WorkVerdict['result'], deliveryVersion = 2): WorkVerdict => ({
  id: `verdict_${criterionId}_${result}_${deliveryVersion}`, criterionId, deliveryVersion, result, evidence: '跑过 npx vitest run', judgedAt: 3, judgedBy: 'human', source: 'verified',
});
const running = [{ status: 'running' }];

describe('workUiState', () => {
  it('1. shows a cancelled item as cancelled even while it waits and runs', () => {
    expect(workUiState(item({ stage: 'cancelled', waiting: waiting('human_decision'), latestDelivery: delivery }), { runs: running })).toBe('cancelled');
  });
  it.each(['human_decision', 'authorization'] as const)('2. waits for you on %s', kind => {
    expect(workUiState(item({ waiting: waiting(kind), latestDelivery: delivery }), { runs: running })).toBe('waiting_you');
  });
  it.each(['external', 'resource'] as const)('3. waits for others on %s, ahead of an unchecked delivery', kind => {
    expect(workUiState(item({ stage: 'review', waiting: waiting(kind), latestDelivery: delivery }))).toBe('waiting_others');
  });
  it('4. waits for your check when a human check is requested', () => {
    expect(workUiState(item({ waiting: waiting('human_check') }), { runs: running })).toBe('waiting_check');
  });
  it('5. shows a finished item as done, but a waiting one keeps its waiting state', () => {
    expect(workUiState(item({ stage: 'done', latestDelivery: delivery, acceptedDeliveryVersion: 2 }), { runs: running })).toBe('done');
    expect(workUiState(item({ stage: 'done', waiting: waiting('external') }))).toBe('waiting_others');
  });
  it.each(['running', 'queued'])('6. is doing while a run is %s, ahead of an older unchecked delivery', status => {
    expect(workUiState(item({ latestDelivery: delivery }), { runs: [{ status: 'done' }, { status }] })).toBe('doing');
  });
  it('7. waits for your check on a delivery nobody has judged', () => {
    expect(workUiState(item({ stage: 'review', latestDelivery: delivery }), { runs: [{ status: 'done' }] })).toBe('waiting_check');
    expect(workUiState(item({ stage: 'review', executions: [{ resultId: 'sub_first', taskId: 'sub_first', executor: 'codex', at: 1, status: 'done', deliveryVersion: 1 }] }))).toBe('waiting_check');
    expect(workUiState(item({ stage: 'review', latestDelivery: delivery, criteria }), { verdicts: [verdict('crit_a', 'pass')] })).toBe('waiting_check');
    expect(workUiState(item({ stage: 'review', latestDelivery: delivery, criteria }), { verdicts: [verdict('crit_a', 'pass', 1), verdict('crit_b', 'pass', 1)] })).toBe('waiting_check');
  });
  it('8. is doing otherwise: nothing delivered, the delivery accepted, or every criterion judged', () => {
    expect(workUiState(item({ stage: 'todo' }))).toBe('doing');
    expect(workUiState(item({ stage: 'blocked' }), { runs: [{ status: 'failed' }] })).toBe('doing');
    expect(workUiState(item({ stage: 'todo', latestDelivery: delivery, acceptedDeliveryVersion: 2 }))).toBe('doing');
    expect(workUiState(item({ stage: 'review', latestDelivery: delivery, criteria }), { verdicts: [verdict('crit_a', 'pass'), verdict('crit_b', 'return')] })).toBe('doing');
  });
  it('lets the caller override the saved waiting', () => {
    expect(workUiState(item({ waiting: waiting('external') }), { waiting: null })).toBe('doing');
    expect(workUiState(item(), { waiting: waiting('authorization') })).toBe('waiting_you');
  });
});

describe('workVerdictSummary', () => {
  it('counts each criterion once by its newest verdict on the latest delivery', () => {
    const judged = item({ latestDelivery: delivery, criteria });
    expect(workVerdictSummary(judged)).toEqual({ pass: 0, return: 0, pending: 2, total: 2 });
    expect(workVerdictSummary(judged, [verdict('crit_a', 'return'), verdict('crit_a', 'pass'), verdict('crit_b', 'pass', 1)])).toEqual({ pass: 1, return: 0, pending: 1, total: 2 });
    expect(workVerdictSummary(item({ criteria }), [verdict('crit_a', 'pass')])).toEqual({ pass: 0, return: 0, pending: 2, total: 2 });
    expect(workVerdictSummary(item())).toEqual({ pass: 0, return: 0, pending: 0, total: 0 });
  });
  it('reads the latest delivery from executions saved before latestDelivery existed', () => {
    const files = [{ source: '/p/a.html', path: '/d/a.html', name: 'a.html', sha256: 'a', bytes: 1 }];
    expect(workLatestDelivery(item({ executions: [
      { resultId: 'r2', taskId: 't2', executor: 'codex', at: 20, status: 'done', deliveryVersion: 2, files },
      { resultId: 'r3', taskId: 't3', executor: 'codex', at: 30, status: 'failed' },
      { resultId: 'r1', taskId: 't1', executor: 'codex', at: 10, status: 'done', deliveryVersion: 1 },
    ] }))).toEqual({ version: 2, resultId: 'r2', runId: 't2', at: 20, files });
    expect(workLatestDelivery(item())).toBeUndefined();
  });
});

describe('workNextActor', () => {
  it('names who has to move', () => {
    expect(workNextActor(item({ waiting: waiting('human_decision') }))).toBe('you');
    expect(workNextActor(item({ stage: 'review', latestDelivery: delivery }))).toBe('you');
    expect(workNextActor(item({ waiting: waiting('external'), owner: { kind: 'human', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item({ stage: 'done' }))).toBe('nobody');
    expect(workNextActor(item({ stage: 'cancelled' }))).toBe('nobody');
    expect(workNextActor(item({ owner: { kind: 'human', since: 1 } }), { runs: running })).toBe('executor');
    expect(workNextActor(item({ owner: { kind: 'human', since: 1 } }))).toBe('you');
    expect(workNextActor(item({ owner: { kind: 'being', id: 't_judy', since: 1 } }))).toBe('being');
    expect(workNextActor(item({ owner: { kind: 'executor', id: 'codex', since: 1 } }))).toBe('executor');
    expect(workNextActor(item({ owner: { kind: 'unclaimed', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item())).toBe('nobody');
  });
});
