import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { workTaskProgress } from '../../desktop/renderer/chat/models/work-progress';
import { workResultRows } from '../../desktop/renderer/work/components/results';
import { defaultTaskView, taskFilterOptions, taskGroups } from '../../desktop/renderer/work/models/task-view';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { WorkTaskDetail } from '../../desktop/renderer/work/tasks/task-detail';
import { taskStageChoices } from '../../desktop/renderer/work/tasks/task-row';
import type { WorkItem } from '../../desktop/shared/work/domain';

const run = {
  taskId: 'sub_report', resultId: 'turn2', status: 'done' as const, at: 3, executor: 'internal',
  deliveryDirectory: '/outputs/second', deliveryError: 'Missing report.md',
};
const item: WorkItem = {
  id: 'work_report', title: 'Report', projectId: '', executor: 'internal', stage: 'delivery_failed',
  priority: 'none', description: '', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 3,
  runIds: [run.taskId], artifacts: [], notes: [],
  executions: [
    { taskId: run.taskId, resultId: 'turn1', status: 'done', at: 2, executor: 'internal', deliveryVersion: 1 },
    run,
  ],
};

afterEach(() => vi.unstubAllGlobals());

it('shows the completed run and archive recovery without offering an old delivery for acceptance', () => {
  const work = new WorkModel();
  work.snapshot = {
    endpoint: 'being', items: [item],
    tasks: [{ id: run.taskId, status: 'done', createdAt: 1, sceneId: 'main' }],
    results: { next: '', unread: 0, entries: [{
      ...run, id: run.resultId, sceneId: 'main', title: item.title, summary: '[Report](/outputs/second/report.md)',
    }] },
  };
  const render = () => renderToStaticMarkup(createElement(WorkTaskDetail, {
    work, item, sceneId: 'main', rowRuns: new Map(), attentionById: new Map(),
    busy: false, perform: vi.fn(), taskMenuProps: () => ({}), reportError: vi.fn(),
    openArtifact: vi.fn(), copyDirectory: vi.fn(), attachProjectDirectory: vi.fn(),
    openItem: vi.fn(), openSubtask: vi.fn(), canOpenSource: () => false, openSource: vi.fn(), plan: vi.fn(),
    draftRework: vi.fn(), onPlace: vi.fn(),
  }));
  const html = render();
  expect(html).toContain('执行已完成，交付归档失败');
  expect(html).toContain(run.deliveryError);
  expect(html).toContain(run.deliveryDirectory);
  expect(html).toContain('重试归档');
  expect(html).toContain('要求修改');
  expect(html).not.toContain('验收 v1');
  expect(workResultRows(work).rows).toHaveLength(0);
  work.deliveryResultId = 'turn1';
  const previous = render();
  expect(previous).not.toContain('重试归档');
  expect(previous).not.toContain('验收 v1');
  expect(previous).not.toContain('要求修改');
});

it('keeps the chat task in attention and prevents manual archive transitions', () => {
  expect(workTaskProgress({
    id: item.id, title: item.title, createdAt: item.createdAt, stage: item.stage,
    execution: { taskId: run.taskId, status: run.status, reviewing: false, deliveryError: run.deliveryError },
  })).toMatchObject({
    status: '交付归档失败', signal: 'attention', runStatus: 'done', action: '查看任务', detail: run.deliveryError,
  });
  expect(taskStageChoices({ ...item, stage: 'review' }).some(({ value }) => value === 'delivery_failed')).toBe(false);
  expect(taskStageChoices(item).some(({ value }) => value === 'review' || value === 'done')).toBe(false);
  const lanes = (items: WorkItem[]) => taskGroups(
    items, 'stage', [], taskFilterOptions(items, [], ''), '', {}, defaultTaskView.display,
  ).map((group) => group.stage);
  expect(lanes([item])).toContain('delivery_failed');
  expect(lanes([])).not.toContain('delivery_failed');
});

it('retries only the selected archive, refreshing even when the files are still unavailable', async () => {
  const work = new WorkModel();
  work.configure('being');
  const fetch = vi.fn(async (_url: string, init: RequestInit) => init.method === 'POST'
    ? Response.json({ error: run.deliveryError }, { status: 409 })
    : Response.json({ endpoint: 'being', tasks: [], items: [item] }));
  vi.stubGlobal('fetch', fetch);
  await expect(work.items.retryArchive(item.id, run.resultId)).rejects.toThrow(run.deliveryError);
  const writes = fetch.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(writes).toHaveLength(1);
  expect(writes[0][0]).toBe('beings://desktop/api/work/items/work_report/retry-archive');
  expect(JSON.parse(String(writes[0][1].body))).toEqual({ resultId: run.resultId });
  expect(work.snapshot?.items).toEqual([item]);
});
