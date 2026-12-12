import { expect, it } from 'vitest';
import type { SceneTask } from '../../desktop/shared/subagent';
import type { WorkTaskOverview } from '../../desktop/shared/work/split';
import { workProgressRows } from '../../desktop/renderer/chat/models/work-progress';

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

it('distinguishes dependency waits from the executor queue and ignores stale dispatch after closure', () => {
  const targets = [
    task('next', { waitingFor: '等待清单验收', prerequisiteId: 'work_list' }),
    task('queued', { dispatch: 'queued' }),
    task('closed', { stage: 'cancelled', dispatch: 'queued' }),
  ];
  expect(workProgressRows({ targets, records: [] }, [], 'one')).toMatchObject([
    { id: 'work_next', signal: 'waiting', status: '等待前置', detail: '等待清单验收' },
    { id: 'work_queued', signal: 'waiting', status: '已排队', runStatus: 'queued' },
  ]);
});

it('keeps the independent thread visible during a follow-up and hides it after completion', () => {
  const root = session('sub_root', { status: 'done', brief: '清点文档' });
  const followup = session('sub_next', { parentTaskId: root.id, createdAt: 3 });
  expect(workProgressRows(undefined, [followup, root], 'one')).toMatchObject([
    { id: root.id, title: root.brief, sessionId: followup.id, signal: 'running' },
  ]);
  expect(workProgressRows(undefined, [root, { ...followup, status: 'done' }], 'one')).toEqual([]);
});

it('keeps a Work launch with a delayed receipt out of independent sessions', () => {
  const managed = session('sub_starting', { session: 'work-5df29495-b934-416e-93f6-59fd86a0cd04' });
  const followup = session('sub_followup', { parentTaskId: managed.id, createdAt: 3 });
  const independent = session('sub_manual', { session: 'work-notes' });
  const targets = [task('starting', { dispatch: 'unconfirmed' })];
  expect(workProgressRows({ targets, records: [] }, [managed, followup, independent], 'one').map(row => row.id))
    .toEqual(['work_starting', 'sub_manual']);
});
