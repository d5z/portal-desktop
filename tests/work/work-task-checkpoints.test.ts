import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { t } from '../../desktop/renderer/locales/work';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { WorkTaskCheckpoints } from '../../desktop/renderer/work/tasks/task-checkpoints';
import { WorkTaskExecution } from '../../desktop/renderer/work/tasks/task-execution';
import { workStatus } from '../../desktop/shared/work/view';
import type { WorkItem } from '../../desktop/shared/work/domain';

const item: WorkItem = {
  id: 'work_one', title: 'Report', projectId: '', executor: 'codex', stage: 'review',
  priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 5,
  runIds: ['worker', 'review'], artifacts: [], notes: [],
  workflow: { workerTaskId: 'worker', reviewTaskId: 'followup', sceneId: 'main' },
  executions: [
    { taskId: 'worker', resultId: 'first', status: 'failed', at: 1, executor: 'codex' },
    { taskId: 'worker', resultId: 'retry', status: 'done', at: 2, executor: 'codex', deliveryVersion: 1 },
    { taskId: 'followup', resultId: 'report', status: 'done', at: 5, executor: 'internal' },
  ],
};

const review = {
  id: 'review',
  task: { id: 'followup', parentTaskId: 'review', sceneId: 'main', status: 'done' as const, createdAt: 4 },
  result: item.executions?.at(-1),
};

it('shows the latest worker outcome and keeps the continued review history accessible', () => {
  const html = renderToStaticMarkup(createElement(WorkTaskCheckpoints, {
    work: new WorkModel(), item, runs: [review], pendingReview: true,
  }));
  expect(html).toContain(t('viewLabelHistory', { label: t('automaticReview') }));
  expect(html).toContain(t('awaitingReview'));
  expect(html).not.toContain(workStatus.failed);
  expect(html).not.toContain(t('skipped'));
});

it('does not report an old acceptance on a reopened task', () => {
  const render = (stage: WorkItem['stage']) => renderToStaticMarkup(createElement(WorkTaskCheckpoints, {
    work: new WorkModel(), item: { ...item, stage, acceptedDeliveryVersion: 1 },
    runs: [review], pendingReview: false,
  }));
  expect(render('done')).toContain(t('accepted'));
  expect(render('blocked')).not.toContain(t('accepted'));
});

it('hides progress only when the displayed result is the latest result of that session', () => {
  const render = (visibleResultId: string) => renderToStaticMarkup(createElement(WorkTaskExecution, {
    work: new WorkModel(), sessions: [review], stage: 'review', syncError: '', showPreview: true, visibleResultId,
  }));
  expect(render('report')).toBe('');
  expect(render('retry')).toContain(t('viewRun'));
});
