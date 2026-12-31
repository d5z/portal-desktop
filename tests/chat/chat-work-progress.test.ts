import { expect, it } from 'vitest';
import { publicSceneTasks } from '../../desktop/main/subagent/tasks';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import type { WorkTaskOverview } from '../../desktop/shared/work/split';
import { workTaskList, workThreads } from '../../desktop/shared/work/view';
import { workDockStepIds, workProgressRows } from '../../desktop/renderer/chat/models/work-progress';

const task = (id: string, fields: Partial<WorkTaskOverview> = {}): WorkTaskOverview => ({
  id: 'work_' + id, title: id, stage: 'todo', createdAt: 1, ...fields,
});
const session = (id: string, fields: Partial<SceneTask> = {}): SceneTask => ({
  id, sceneId: 'one', status: 'running', createdAt: 2, ...fields,
});

it('does not turn a business stage into an execution or count linked sessions twice', () => {
  const targets = [
    task('draft'), task('no_receipt', { stage: 'in_progress' }),
    task('managed', { stage: 'todo', execution: { taskId: 'sub_current', runId: 'sub_current:2', relatedIds: ['sub_old'], reviewing: false } }),
  ];
  const sessions = [session('sub_current'), session('sub_old'), session('sub_child', { parentTaskId: 'sub_current' }),
    session('sub_other', { sceneId: 'two' }), session('sub_independent', { status: 'queued' })];
  expect(workProgressRows({ targets, records: [] }, sessions, 'one').map(row => [row.id, row.status])).toEqual([
    ['work_no_receipt', '状态待核对'], ['work_managed', '执行中'], ['sub_independent', '已排队'],
  ]);
});

it('shows one row for an executing task with an Ask and ignores questions on closed work', () => {
  const questions = [{ id: 'question', status: 'open' as const, prompt: '请选择', options: ['甲', '乙'] }];
  const targets = [
    task('ask', { stage: 'in_progress', questions, execution: { taskId: 'sub_active', runId: 'sub_active:2', status: 'running', reviewing: false } }),
    task('blocked', { stage: 'blocked', decision: '原目录不可用' }),
    task('closed', { stage: 'done', questions }),
    task('uncertain', { dispatch: 'unconfirmed' }),
  ];
  expect(workProgressRows({ targets, records: [] }, [], 'one')).toMatchObject([
    { id: 'work_ask', signal: 'attention', runStatus: 'running', detail: '请选择' },
    { id: 'work_blocked', signal: 'attention', detail: '原目录不可用' },
    { id: 'work_uncertain', signal: 'unknown' },
  ]);
});

it('prioritizes a live clarification over blocker text and hides it once closed', () => {
  const inputRequest = { id: 'current', questions: [{ prompt: '请选择格式', options: ['甲', '乙'] }] };
  const targets = [
    task('ask', { stage: 'blocked', inputRequest, decision: '等待处理' }),
    task('old', { stage: 'cancelled', inputRequest }),
  ];
  expect(workProgressRows({ targets, records: [] }, [], 'one')).toMatchObject([
    { id: 'work_ask', signal: 'attention', status: '待答复', detail: '请选择格式', action: '答复问题' },
  ]);
});

it('distinguishes dependency waits from the executor queue and ignores stale dispatch after closure', () => {
  const targets = [
    task('next', { waitingFor: '等待清单验收', prerequisiteId: 'work_list' }),
    task('reopened', { dispatch: 'queued', waitingFor: '等待清单重新验收', prerequisiteId: 'work_list' }),
    task('blocked', { stage: 'blocked', waitingFor: '等待清单验收', prerequisiteId: 'work_list' }),
    task('queued', { dispatch: 'queued' }),
    task('closed', { stage: 'cancelled', dispatch: 'queued' }),
  ];
  expect(workProgressRows({ targets, records: [] }, [], 'one')).toMatchObject([
    { id: 'work_next', signal: 'waiting', status: '等待前置', detail: '等待清单验收' },
    { id: 'work_reopened', signal: 'waiting', status: '等待前置', detail: '等待清单重新验收', action: '查看前置任务' },
    { id: 'work_blocked', signal: 'attention', status: '已阻塞', detail: '等待清单验收' },
    { id: 'work_queued', signal: 'waiting', status: '排队中', runStatus: 'queued' },
  ]);
});

it('keeps the timeout visible after archival while prioritizing a new question or dispatch', () => {
  const result = { id: 'run_1', at: 2, status: 'timeout' as const, summary: '超出执行时间', files: [] };
  const targets = [
    task('live', { stage: 'in_progress', execution: { taskId: 'sub_1', runId: 'run_1', reviewing: false } }),
    task('archived', { stage: 'blocked', result, decision: result.summary }),
    task('asked', { stage: 'blocked', result, questions: [{ id: 'q', status: 'open', prompt: '要重试吗？', options: [] }] }),
    task('retry', { stage: 'blocked', result, dispatch: 'failed' }),
  ];
  expect(workProgressRows({ targets, records: [] }, [session('sub_1', { status: 'timeout' })], 'one')).toMatchObject([
    { id: 'work_live', signal: 'attention', status: '执行超时' },
    { id: 'work_archived', signal: 'attention', status: '执行超时', detail: result.summary },
    { id: 'work_asked', signal: 'attention', status: '待答复' },
    { id: 'work_retry', signal: 'attention', status: '执行失败' },
  ]);
});

it.each(['running', 'failed'] as const)('keeps a removed failure out of attention when a new independent run is %s', (status) => {
  const old = session('sub_old', { status: 'failed', brief: '旧任务' });
  const next = session('sub_new', { status, createdAt: 3 });
  const sessions = [old, next];
  const progress = { records: [], targets: [], hiddenProjectSessionIds: [old.id] };
  expect(workTaskList(progress, workThreads(sessions), 'project').map(row => row.id)).toEqual([next.id]);
  const rows = workProgressRows(progress, sessions, 'one');
  expect(rows.filter(row => row.signal === 'attention').map(row => row.id))
    .toEqual(status === 'running' ? [] : [next.id]);
  expect(rows.map(row => row.id)).toEqual([next.id]);
  expect(sessions).toEqual([old, next]);
  expect(workProgressRows({ ...progress, hiddenProjectSessionIds: [] }, sessions, 'one'))
    .toContainEqual(expect.objectContaining({ id: old.id, signal: 'attention' }));
});

it('keeps other failures, questions and linked executions distinct across conversations', () => {
  const old = session('sub_old', { status: 'failed' });
  const other = session('sub_other', { sceneId: 'two' });
  const live = session('sub_live', { status: 'failed', parentTaskId: old.id, createdAt: 3 });
  const failed = session('sub_visible', { status: 'timeout' });
  const targets = [
    task('ask', { questions: [{ id: 'q', status: 'open', prompt: '选择格式', options: [] }] }),
    task('managed', { stage: 'in_progress', execution: { taskId: live.id, runId: 'run', relatedIds: [old.id], reviewing: false } }),
  ];
  const progress = { targets, records: [], hiddenProjectSessionIds: [old.id] };
  const rows = workProgressRows(progress, [old, live, other, failed], 'one');
  expect(rows.map(row => [row.id, row.signal])).toEqual([
    ['work_ask', 'attention'], ['work_managed', 'attention'], [failed.id, 'attention'],
  ]);
  expect(workProgressRows({ ...progress, targets: [] }, [old, other], 'one')).toEqual([]);
  expect(workProgressRows({ ...progress, targets: [] }, [old, other], 'two')).toMatchObject([
    { id: other.id, signal: 'running' },
  ]);
});

it('defers failure alerts until project visibility arrives without delaying a running session', () => {
  const sessions = [session('sub_old', { status: 'failed' }), session('sub_live')];
  expect(workProgressRows(undefined, sessions, 'one').map(row => row.id)).toEqual(['sub_live']);
  expect(workProgressRows(null, sessions, 'one').map(row => row.id)).toEqual(['sub_live']);
  expect(workProgressRows({ records: [], targets: [] }, sessions, 'one').map(row => row.id))
    .toEqual(['sub_old', 'sub_live']);
});

it('uses the latest turn of a removed thread without dropping live work or resurrecting its failure', () => {
  const root = session('sub_root', { status: 'failed', brief: '清点文档' });
  const followup = session('sub_next', { parentTaskId: root.id, createdAt: 3 });
  const progress = { records: [], targets: [], hiddenProjectSessionIds: [root.id] };
  expect(workProgressRows(progress, [followup, root], 'one')).toMatchObject([
    { id: root.id, title: root.brief, sessionId: followup.id, signal: 'running' },
  ]);
  for (const status of ['queued', 'unknown'] as const)
    expect(workProgressRows(progress, [root, { ...followup, status }], 'one')).toMatchObject([
      { id: root.id, sessionId: followup.id, runStatus: status },
    ]);
  for (const status of ['failed', 'timeout', 'interrupted', 'budget_exhausted'] as const)
    expect(workProgressRows(progress, [root, { ...followup, status }], 'one')).toEqual([]);
});

it('keeps a hidden failure out of chat and projects when the parent drops out of Portal history', () => {
  const progress = { records: [], targets: [], hiddenProjectSessionIds: ['sub_root'] };
  const tasks = [
    { task_id: 'sub_root', scene_id: 'one', status: 'done', created_ms: 1 },
    { task_id: 'sub_next', parent_task_id: 'sub_root', scene_id: 'one', status: 'failed', created_ms: 2 },
    ...Array.from({ length: 199 }, (_, i) => ({
      task_id: 'sub_other_' + i, scene_id: 'two', status: 'done', created_ms: i + 3,
    })),
  ];
  const sessions = publicSceneTasks({ tasks }, new Set(['one', 'two']));
  expect(sessions[0]).toMatchObject({ id: 'sub_next', parentTaskId: 'sub_root' });
  expect(workProgressRows(progress, sessions, 'one')).toEqual([]);
  expect(workTaskList(progress, workThreads(sessions), 'project').some(row => row.id === 'sub_next')).toBe(false);
  expect(workProgressRows(progress, [{ ...sessions[0], status: 'running' }], 'one'))
    .toMatchObject([{ id: 'sub_next', signal: 'running' }]);
  expect(workProgressRows({ ...progress, hiddenProjectSessionIds: [] }, sessions, 'one'))
    .toMatchObject([{ id: 'sub_next', signal: 'attention' }]);
});

it('keeps the independent thread visible during a follow-up and hides it after completion', () => {
  const root = session('sub_root', { status: 'done', brief: '清点文档' });
  const followup = session('sub_next', { parentTaskId: root.id, createdAt: 3 });
  expect(workProgressRows(undefined, [followup, root], 'one')).toMatchObject([
    { id: root.id, title: root.brief, sessionId: followup.id, signal: 'running' },
  ]);
  expect(workProgressRows(undefined, [root, { ...followup, status: 'done' }], 'one')).toEqual([]);
  expect(workProgressRows({ records: [], targets: [] }, [{ ...root, status: 'failed' }, { ...followup, status: 'done' }], 'one')).toEqual([]);
});

it('keeps a Work launch with a delayed receipt out of independent sessions', () => {
  const managed = session('sub_starting', { session: 'work-5df29495-b934-416e-93f6-59fd86a0cd04' });
  const followup = session('sub_followup', { parentTaskId: managed.id, createdAt: 3 });
  const independent = session('sub_manual', { session: 'work-notes' });
  const targets = [task('starting', { dispatch: 'unconfirmed' })];
  expect(workProgressRows({ targets, records: [] }, [managed, followup, independent], 'one').map(row => row.id))
    .toEqual(['work_starting', 'sub_manual']);
});

it('keeps checks, automatic reviews and real questions distinct from a manual review', () => {
  const execution = { reviewing: true, reviewer: 'being' };
  const targets = [
    task('starting', { dispatch: 'starting' }),
    task('receipt', { dispatch: 'unconfirmed', decision: '请求超时' }),
    task('automatic', { stage: 'review', execution }),
    task('question', { stage: 'review', execution, questions: [{ id: 'q', prompt: '需要附件吗？', options: [], status: 'open' }] }),
  ];
  expect(workProgressRows({ targets, records: [] }, [], 'one')).toMatchObject([
    { status: '正在启动', action: '查看进度' },
    { status: '派发待核对', action: '核对原派发', detail: '请求超时' },
    { status: '自动审核中', action: '查看审核进度', signal: 'running' },
    { status: '待答复', action: '答复问题', signal: 'attention' },
  ]);
});

it('keeps later independent activity visible without mixing goals, older items, or other chat receipts', () => {
  const extra = { createdAt: 5, sourceSceneId: 'one', stage: 'blocked' } as const;
  const targets = [
    task('first'), task('second', { createdAt: 3 }),
    task('later', extra), task('older', { ...extra, createdAt: 2 }),
    task('another', { ...extra, sourceSceneId: 'two' }),
    task('other_turn', { ...extra, chatSource: { sceneId: 'one', seq: 6 } }),
    task('goal', { ...extra, goalIds: ['goal_site'] }),
    task('closed', { ...extra, stage: 'done' }),
  ];
  const progress = { targets, records: [] };
  const rows = workProgressRows(progress, [], 'one');
  const stepIds = ['work_first', 'work_second'];
  expect(workDockStepIds({ id: 'work_first', stepIds }, progress, rows, 'one'))
    .toEqual([...stepIds, 'work_later']);
  expect(workDockStepIds({ id: 'goal_site', stepIds }, progress, rows, 'one')).toEqual(stepIds);
});
