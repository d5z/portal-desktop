import { expect, it } from 'vitest';
import { defaultTaskView, orderTaskView, taskGroups, matchTaskView, taskFilterOptions, taskStageVisible, type TaskDisplay, type TaskFilters } from '../desktop/renderer/app/models/work-task-view';
import type { WorkItem } from '../desktop/shared/work';

const row = (id: string, fields: Partial<WorkItem> = {}): WorkItem => ({
  id, title: id, description: '', stage: 'todo', priority: 'none', projectId: '', executor: '', labels: [],
  dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], ...fields,
});
const projects = [{ id: 'p', name: '活动', directory: '', createdAt: 1, goalId: 'g' }];
const defaultTaskDisplay = { ...defaultTaskView.display, showCancelled: true, nested: true };
const matchWorkTasks = (rows: WorkItem[], scopedProjects: typeof projects, projectId: string, search: string, filters: TaskFilters, now?: Date) =>
  matchTaskView(rows.filter(row => !projectId || (row.projectId || 'unassigned') === projectId),
    { ...defaultTaskView, search, filters: { ...filters, projectId: filters.projectId?.map(id => id || 'unassigned') } }, scopedProjects, now);
const groups = (rows: WorkItem[], display: TaskDisplay, grouping: 'none' | 'project', scope = '') =>
  taskGroups(orderTaskView(rows.filter(row => taskStageVisible(row.stage, display)), display.sort, display.direction), grouping, projects,
    taskFilterOptions(rows, projects, scope), scope, {}, display);
const ids = (rows: readonly WorkItem[]) => rows.map(task => task.id);

it('combines field filters, explicit empty values, search and project scope without duplicating tasks', () => {
  const rows = [
    row('a', { title: '生活计划', labels: ['活动'], stage: 'backlog', goalIds: ['g'] }),
    row('b', { title: '采购', description: '生活计划', projectId: 'p', labels: ['备选'], goalIds: ['g', 'other'] }),
    row('c', { title: '生活计划', executor: 'internal', labels: [] }),
    row('d', { title: '生活计划', projectId: 'p', stage: 'done', assignee: { townId: 't_one' } }),
  ];
  expect(ids(matchWorkTasks(rows, projects, '', ' 生活计划 ', { goal: ['g'], stage: ['todo', 'backlog'], labels: ['活动', '备选'] }))).toEqual(['a','b']);
  expect(ids(matchWorkTasks(rows, projects, 'unassigned', '', { projectId: [''], labels: [''], assignee: [''] }))).toEqual(['c']);
  expect(ids(matchWorkTasks(rows, projects, '', '', { assignee: ['t_one', 'internal'] }))).toEqual(['d']);
  expect(ids(matchWorkTasks(rows, projects, 'p', '', { goal: ['other'] }))).toEqual(['b']);
  expect(matchWorkTasks(rows, projects, 'p', '', { projectId: [''] })).toEqual([]);
});

it('matches local calendar dates, recognizes empty dates and excludes finished tasks from overdue', () => {
  const currentDate = new Date(2026, 11, 8, 23, 59);
  const rows = [row('missing'), row('today', { dueDate: '2026-12-08' }), row('later', { dueDate: '2026-12-09' }),
    row('overdue', { dueDate: '2026-12-07' }), row('done', { dueDate: '2026-12-01', stage: 'done' }),
    row('cancelled', { dueDate: '2026-12-01', stage: 'cancelled' })];
  const due = (values: string[]) => ids(matchWorkTasks(rows, [], '', '', { dueDate: values }, currentDate));
  expect(due(['@overdue', ''])).toEqual(['missing','overdue']);
  expect(due(['@today'])).toEqual(['today']);
  expect(due(['@future'])).toEqual(['later']);
});

it('sorts blanks last in both directions and keeps stored order for equal values and manual mode', () => {
  const rows = [
    row('c', { dueDate: '2026-12-10' }), row('empty'), row('a', { dueDate: '2026-12-08' }),
    row('b', { dueDate: '2026-12-08' }), row('d', { dueDate: '2026-12-10' }),
  ];
  const shown = (direction: 'asc' | 'desc', board: boolean) =>
    ids(groups(rows, { ...defaultTaskDisplay, layout: board ? 'board' : 'list', sort: 'dueDate', direction }, 'none')[0].rows);
  expect(shown('asc', false)).toEqual(['a','b','c','d','empty']);
  expect(shown('desc', true)).toEqual(['c','d','a','b','empty']);
  expect(ids(groups(rows, defaultTaskDisplay, 'none')[0].rows)).toEqual(['c','empty','a','b','d']);
});

it('keeps unmatched parents out of results and changes visible rows without mutating the matched list', () => {
  const parent = row('parent', { projectId: 'p' });
  const child = row('child', { projectId: 'p', parentId: parent.id });
  const grandchild = row('grandchild', { projectId: 'p', parentId: child.id });
  const rows = [grandchild, row('cancelled', { projectId: 'p', stage: 'cancelled' }), child, parent];
  const display = { ...defaultTaskDisplay, showCancelled: false };
  const [group] = groups(rows, display, 'project', 'p');
  expect(ids(group.rows)).toEqual(['parent','child','grandchild']);
  expect([...group.depths!.values()]).toEqual([0, 1, 2]);
  const [partial] = groups([grandchild, child], { ...display, layout: 'board' }, 'project', 'p');
  expect(ids(partial.rows)).toEqual(['child','grandchild']);
  expect([...partial.depths!.values()]).toEqual([0, 1]);
  expect(ids(rows)).toEqual(['grandchild','cancelled','child','parent']);
});

it('orders creation timestamps chronologically and preserves labels starting with @', () => {
  const rows = [row('new', { createdAt: 2 }), row('old', { labels: ['@联验'] })];
  expect(ids(orderTaskView(rows, 'created', 'asc'))).toEqual(['old', 'new']);
  expect(ids(orderTaskView(rows, 'created', 'desc'))).toEqual(['new', 'old']);
  const grouped = taskGroups(rows, 'labels', projects, taskFilterOptions(rows, projects, ''), '', {}, defaultTaskDisplay);
  expect(ids(grouped.find(group => group.id === '@联验')!.rows)).toEqual(['old']);
});
