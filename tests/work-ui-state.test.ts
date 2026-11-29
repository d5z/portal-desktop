import { describe, expect, it } from 'vitest';
import { workLatestDelivery, workNextActor, workStateReason, workUiState, workVerdictSummary, type WorkClosed, type WorkItem, type WorkVerdict, type WorkWaiting } from '../desktop/shared/work';

const item = (fields: Partial<WorkItem> = {}): WorkItem => ({
  id: 'work_fixture', title: '整理归档', description: '', projectId: '', executor: '', priority: 'none',
  labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], ...fields,
});
const closed = (outcome: WorkClosed['outcome']): WorkClosed => ({ outcome, at: 5, by: { kind: 'human' } });
const waiting = (kind: WorkWaiting['kind']): WorkWaiting => ({ kind, on: 'GitHub', since: 1 });
const delivery = { version: 2, resultId: 'sub_second', runId: 'sub_second', at: 2 };
const criteria = [{ id: 'crit_a', text: '只收真改过的文件', addedAt: 1, addedBy: 'human' }, { id: 'crit_b', text: '测试通过', addedAt: 1, addedBy: 'human' }];
const verdict = (criterionId: string, result: WorkVerdict['result'], deliveryVersion = 2): WorkVerdict => ({
  id: `verdict_${criterionId}_${result}_${deliveryVersion}`, criterionId, deliveryVersion, result, evidence: '跑过 npx vitest run', judgedAt: 3, judgedBy: 'human', source: 'verified',
});
const running = [{ status: 'running' }];

describe('workUiState', () => {
  it('1. shows a cancelled item as cancelled even while it waits and runs', () => {
    expect(workUiState(item({ closed: closed('cancelled'), waiting: waiting('human_decision'), latestDelivery: delivery }), { runs: running })).toBe('cancelled');
  });
  it.each(['human_decision', 'authorization'] as const)('2. waits for you on %s', kind => {
    expect(workUiState(item({ waiting: waiting(kind), latestDelivery: delivery }), { runs: running })).toBe('waiting_you');
  });
  it.each(['external', 'resource'] as const)('3. waits for others on %s, ahead of an unchecked delivery', kind => {
    expect(workUiState(item({ waiting: waiting(kind), latestDelivery: delivery }))).toBe('waiting_others');
  });
  it('4. waits for your check when a human check is requested', () => {
    expect(workUiState(item({ waiting: waiting('human_check') }), { runs: running })).toBe('waiting_check');
  });
  it('5. shows a finished item as done, but a waiting one keeps its waiting state', () => {
    expect(workUiState(item({ closed: closed('done'), latestDelivery: delivery, acceptedDeliveryVersion: 2 }), { runs: running })).toBe('done');
    expect(workUiState(item({ closed: closed('done'), waiting: waiting('external') }))).toBe('waiting_others');
  });
  it.each(['running', 'queued'])('6. is doing while a run is %s, ahead of an older unchecked delivery', status => {
    expect(workUiState(item({ latestDelivery: delivery }), { runs: [{ status: 'done' }, { status }] })).toBe('doing');
  });
  it('7. waits for your check on a delivery nobody has judged', () => {
    expect(workUiState(item({ latestDelivery: delivery }), { runs: [{ status: 'done' }] })).toBe('waiting_check');
    expect(workUiState(item({ executions: [{ resultId: 'sub_first', taskId: 'sub_first', executor: 'codex', at: 1, status: 'done', deliveryVersion: 1 }] }))).toBe('waiting_check');
    expect(workUiState(item({ latestDelivery: delivery, criteria }), { verdicts: [verdict('crit_a', 'pass')] })).toBe('waiting_check');
    expect(workUiState(item({ latestDelivery: delivery, criteria }), { verdicts: [verdict('crit_a', 'pass', 1), verdict('crit_b', 'pass', 1)] })).toBe('waiting_check');
  });
  it('8. is queued otherwise: nothing runs and nothing was delivered. Only a run in flight is doing', () => {
    expect(workUiState(item())).toBe('queued');
    expect(workUiState(item({ criteria }))).toBe('queued');
    expect(workUiState(item({ criteria, owner: { kind: 'being', id: 't_judy', since: 1 } }))).toBe('queued');
    expect(workUiState(item({ criteria, owner: { kind: 'executor', id: 'codex', since: 1 } }))).toBe('queued');
    expect(workUiState(item({ criteria, owner: { kind: 'being', id: 't_judy', since: 1 } }), { runs: running })).toBe('doing');
    // Only a recorded close ends an item. An accepted version on an open item is still a delivery to look at.
    expect(workUiState(item({ latestDelivery: delivery, acceptedDeliveryVersion: 2 }))).toBe('waiting_check');
  });
  it('R1. waits for you to confirm once every criterion of the delivery has passed', () => {
    const passed = item({ latestDelivery: delivery, criteria });
    const input = { verdicts: [verdict('crit_a', 'return'), verdict('crit_a', 'pass'), verdict('crit_b', 'pass')] };
    expect([workUiState(passed, input), workNextActor(passed, input), workStateReason(passed, input)]).toEqual(['waiting_you', 'you', '全部检查已通过，等你确认完成']);
    // Completed, it is simply done.
    expect(workUiState({ ...passed, closed: closed('done'), acceptedDeliveryVersion: 2 }, input)).toBe('done');
  });
  it('R1. is queued for a redo and names the executing side when one criterion was returned and the rest are judged', () => {
    const input = { verdicts: [verdict('crit_a', 'pass'), verdict('crit_b', 'return')] };
    const returned = (owner?: WorkItem['owner']) => item({ latestDelivery: delivery, criteria, owner });
    expect([workUiState(returned(), input), workNextActor(returned(), input), workStateReason(returned(), input)]).toEqual(['queued', 'executor', '第 2 条被退回，等重做']);
    // The redo is doing once it runs.
    expect(workUiState(returned(), { ...input, runs: running })).toBe('doing');
    expect(workNextActor(returned({ kind: 'executor', id: 'codex', since: 1 }), input)).toBe('executor');
    expect(workNextActor(returned({ kind: 'human', since: 1 }), input)).toBe('executor');
    expect(workNextActor(returned({ kind: 'being', id: 't_judy', since: 1 }), input)).toBe('being');
    expect(workStateReason(returned(), { verdicts: [verdict('crit_a', 'return'), verdict('crit_b', 'return')] })).toBe('第 1、2 条被退回，等重做');
    // A returned criterion does not hide one that nobody has looked at.
    expect(workUiState(returned(), { verdicts: [verdict('crit_b', 'return')] })).toBe('waiting_check');
  });
  it('S1. counts 没跑成 and 判不了 with the unpassed: queued for a redo, each named in its own words and never a pass', () => {
    const judged = item({ latestDelivery: delivery, criteria });
    const state = (verdicts: WorkVerdict[]) => [workUiState(judged, { verdicts }), workNextActor(judged, { verdicts }), workStateReason(judged, { verdicts })];
    expect(state([verdict('crit_a', 'pass'), verdict('crit_b', 'not_run')])).toEqual(['queued', 'executor', '第 2 条没跑成，等重做']);
    expect(state([verdict('crit_a', 'undeterminable'), verdict('crit_b', 'pass')])).toEqual(['queued', 'executor', '第 1 条判不了，等重做']);
    expect(state([verdict('crit_a', 'not_run'), verdict('crit_b', 'undeterminable')])).toEqual(['queued', 'executor', '第 1 条没跑成，第 2 条判不了，等重做']);
    expect(state([verdict('crit_a', 'return'), verdict('crit_b', 'not_run')])).toEqual(['queued', 'executor', '第 1 条被退回，第 2 条没跑成，等重做']);
    // A check nobody has looked at still comes first.
    expect(state([verdict('crit_b', 'undeterminable')])[0]).toBe('waiting_check');
  });
  it('S1. is queued again after the owner put it back, until a newer run or delivery; a wait on a run does not hide the run', () => {
    const owner = { kind: 'being' as const, id: 't_judy', since: 1 };
    const put = item({ criteria, owner, latestDelivery: delivery, lastEnd: { outcome: 'putback', at: 9, by: { kind: 'being' }, reason: '先做更急的' } });
    expect([workUiState(put), workNextActor(put), workStateReason(put)]).toEqual(['queued', 'being', '放回排队：先做更急的']);
    expect(workUiState(put, { runs: running })).toBe('doing');
    expect(workUiState({ ...put, latestDelivery: { ...delivery, version: 3, at: 10 } })).toBe('waiting_check');
    // Waiting for its own run is still 在做; waiting for a time is 等别人.
    const out = item({ criteria, owner, waiting: { kind: 'external', on: '执行器', since: 2, handle: { kind: 'run', ref: 'sub_1' } } });
    expect(workUiState(out, { runs: running })).toBe('doing');
    expect(workUiState(item({ criteria, owner, waiting: { kind: 'schedule', detail: '到 2027-01-01 09:00', since: 2, handle: { kind: 'at', ref: '1' } } }), { runs: running })).toBe('waiting_others');
  });
  it.each(['failed', 'timeout', 'budget_exhausted', 'interrupted', 'cancelled'])('R2. waits for you with the real error when the latest run ended as %s', status => {
    const error = "ENOENT: no such file or directory, open '/srv/site/config.json'";
    const input = { runs: [{ status: 'done' }, { status, error }] };
    const failed = (owner?: WorkItem['owner']) => item({ latestDelivery: delivery, owner });
    expect(workUiState(failed(), input)).toBe('waiting_you');
    expect(workStateReason(failed(), input)).toContain(error);
    expect(workStateReason(failed(), input)).toMatch(/^上一轮(失败|超时|预算用尽|中断|被取消)：/);
    expect([workNextActor(failed(), input), workNextActor(failed({ kind: 'human', since: 1 }), input), workNextActor(failed({ kind: 'executor', id: 'codex', since: 1 }), input)]).toEqual(['you', 'you', 'you']);
    expect(workNextActor(failed({ kind: 'being', id: 't_judy', since: 1 }), input)).toBe('being');
    expect(workStateReason(failed(), { runs: [{ status }] })).toMatch(/：执行器没有给出错误信息$/);
  });
  it('R2. is doing again once a newer run started after the failure, and checks the delivery once it finished', () => {
    const failed = { status: 'failed', error: 'exit code 1' };
    const retried = item({ latestDelivery: delivery });
    expect([workUiState(retried, { runs: [failed, { status: 'queued' }] }), workStateReason(retried, { runs: [failed, { status: 'queued' }] })]).toEqual(['doing', '已经派出去，等执行器开始']);
    expect([workUiState(retried, { runs: [failed, { status: 'running' }] }), workNextActor(retried, { runs: [failed, { status: 'running' }] })]).toEqual(['doing', 'executor']);
    expect(workUiState(retried, { runs: [failed, { status: 'done' }] })).toBe('waiting_check');
  });
  it('lets the caller override the saved waiting', () => {
    expect(workUiState(item({ waiting: waiting('external') }), { waiting: null })).toBe('queued');
    expect(workUiState(item(), { waiting: waiting('authorization') })).toBe('waiting_you');
  });
});

describe('workVerdictSummary', () => {
  it('counts each criterion once by its newest verdict on the latest delivery', () => {
    const judged = item({ latestDelivery: delivery, criteria });
    const none = { not_run: 0, undeterminable: 0 };
    expect(workVerdictSummary(judged)).toEqual({ pass: 0, return: 0, pending: 2, ...none, total: 2 });
    expect(workVerdictSummary(judged, [verdict('crit_a', 'return'), verdict('crit_a', 'pass'), verdict('crit_b', 'pass', 1)])).toEqual({ pass: 1, return: 0, pending: 1, ...none, total: 2 });
    expect(workVerdictSummary(item({ criteria }), [verdict('crit_a', 'pass')])).toEqual({ pass: 0, return: 0, pending: 2, ...none, total: 2 });
    expect(workVerdictSummary(item())).toEqual({ pass: 0, return: 0, pending: 0, ...none, total: 0 });
    // 没跑成 and 判不了 are counted on their own, apart from 退回 and from each other.
    expect(workVerdictSummary(judged, [verdict('crit_a', 'not_run'), verdict('crit_b', 'undeterminable')])).toEqual({ pass: 0, return: 0, pending: 0, not_run: 1, undeterminable: 1, total: 2 });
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
    expect(workNextActor(item({ latestDelivery: delivery }))).toBe('you');
    expect(workNextActor(item({ waiting: waiting('external'), owner: { kind: 'human', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item({ closed: closed('done') }))).toBe('nobody');
    expect(workNextActor(item({ closed: closed('cancelled') }))).toBe('nobody');
    expect(workNextActor(item({ owner: { kind: 'human', since: 1 } }), { runs: running })).toBe('executor');
    expect(workNextActor(item({ owner: { kind: 'human', since: 1 } }))).toBe('you');
    expect(workNextActor(item({ owner: { kind: 'being', id: 't_judy', since: 1 } }))).toBe('being');
    expect(workNextActor(item({ criteria, owner: { kind: 'human', since: 1 } }))).toBe('you');
    expect(workNextActor(item({ criteria, owner: { kind: 'being', id: 't_judy', since: 1 } }))).toBe('being');
    expect(workNextActor(item({ criteria, owner: { kind: 'executor', id: 'codex', since: 1 } }))).toBe('executor');
    // An executor cannot write the check it is missing, so an item with no check waits for nobody until its owner is a person or a Being.
    expect(workNextActor(item({ owner: { kind: 'executor', id: 'codex', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item({ owner: { kind: 'unclaimed', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item({ criteria, owner: { kind: 'unclaimed', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item())).toBe('nobody');
  });
});

describe('workStateReason', () => {
  it('R3. gives one reason for every branch, in the same order as the state', () => {
    const waitingOn = (kind: WorkWaiting['kind']) => item({ waiting: { kind, on: 'GitHub', detail: '等 CI 跑完', since: 1 } });
    expect([
      workStateReason(item({ closed: closed('cancelled'), waiting: waiting('human_decision') })),
      workStateReason(waitingOn('human_decision')), workStateReason(waitingOn('authorization')),
      workStateReason(waitingOn('external')), workStateReason(waitingOn('resource')), workStateReason(waitingOn('human_check')),
      workStateReason(item({ waiting: { kind: 'external', since: 1 } })),
      workStateReason(item({ closed: closed('done') })),
      workStateReason(item(), { runs: running }),
      workStateReason(item({ latestDelivery: delivery })),
      workStateReason(item({ latestDelivery: delivery, criteria }), { verdicts: [verdict('crit_a', 'pass')] }),
      workStateReason(item()), workStateReason(item({ owner: { kind: 'human', since: 1 } })),
      workStateReason(item({ criteria })), workStateReason(item({ criteria, owner: { kind: 'human', since: 1 } })),
      workStateReason(item({ criteria, owner: { kind: 'being', id: 't_judy', display: 'Judy', since: 1 } })),
      workStateReason(item({ criteria, owner: { kind: 'executor', id: 'codex', since: 1 } })),
    ]).toEqual([
      '任务已取消',
      '等你决定：GitHub，等 CI 跑完', '等授权：GitHub，等 CI 跑完',
      '等外部：GitHub，等 CI 跑完', '等资源：GitHub，等 CI 跑完', '等你检查：GitHub，等 CI 跑完',
      '等外部',
      '已做完',
      '执行器正在做',
      '第 2 版成果已就绪，等你检查',
      '第 2 版成果还有 1 条检查没看',
      '还没有检查项，不能开工', '还没有检查项，不能开工',
      '还没有人认领', '你负责，还没有开始', 'Judy 负责，还没有开始', '已交给 codex，还没有开始',
    ]);
  });
});
