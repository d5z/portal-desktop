import { afterEach, expect, it, vi } from 'vitest';
import { attentionGoals, goalWork } from '../../desktop/renderer/work/models/goal-view';
import { projectSessions, sessionDiscussion } from '../../desktop/renderer/work/models/session-history';
import { workThreads, workTaskList } from '../../desktop/shared/work/view';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { deliveryText } from '../../desktop/renderer/work/hooks/use-delivery-summary';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkLabelChips } from '../../desktop/renderer/work/tasks/task-labels';
import { combineTaskFilters, defaultTaskView, orderTaskView, taskGroups, matchTaskView, readSavedTaskViews, runningTaskRows, showTaskField, taskFilterOptions, taskStageVisible, type TaskDisplay, type TaskFilters } from '../../desktop/renderer/work/models/task-view';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import type { WorkItem } from '../../desktop/shared/work/domain';

const row = (id: string, fields: Partial<WorkItem> = {}): WorkItem => ({
  id, title: id, description: '', stage: 'todo', priority: 'none', projectId: '', executor: '', labels: [],
  dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], ...fields,
});
const projects = [{ id: 'p', name: '活动', directory: '', createdAt: 1, goalId: 'g' }];
it('includes the original task, failed follow-up and reason in a request for help', () => {
  const failed = {
    id: 'sub_follow', sceneId: 'main', createdAt: 2, status: 'failed' as const, error: 'File is locked',
  };
  const item = row('work_' + crypto.randomUUID(), { runIds: ['sub_first'], runRoots: { sub_follow: 'sub_first' } });
  const draft = sessionDiscussion('Follow-up', failed, [item]);
  expect(draft).toContain('beings://work/' + item.id + '#read');
  expect(draft).toContain('beings://work/sub_follow#read');
  expect(draft).toContain(failed.error);
  expect(sessionDiscussion('Direct session', failed, [])).toContain(failed.error);
});

it('reports tracking errors only in the view that requested tracking', async () => {
  const work = new WorkModel();
  work.configure('being');
  const latest = { id: 'sub_first', sceneId: 'main', createdAt: 1, status: 'done' as const };
  vi.stubGlobal('fetch', async () => Response.json({ error: 'Turn changed' }, { status: 409 }));
  work.openProjectPanel('sessions');
  await expect(work.trackSession(latest.id, latest)).rejects.toThrow('Turn changed');
  const pending = work.trackSession(latest.id, latest);
  work.openGoals('goal_other');
  await pending;
  expect(work.panel).toBe('goals');
});

it.each(['stay', 'switch', 'revisit'])('respects subsequent navigation while tracking a session (%s)', async (action) => {
  const work = new WorkModel();
  work.configure('being');
  const latest = { id: 'sub_follow', parentTaskId: 'sub_first', sceneId: 'main', createdAt: 2, status: 'done' as const };
  const item = row('work_tracked', { runIds: ['sub_first'] });
  const snapshot = {
    endpoint: 'being',
    tasks: [{ ...latest, id: 'sub_first', parentTaskId: undefined, createdAt: 1 }, latest],
  };
  work.snapshot = snapshot;
  work.openProjectPanel('sessions');
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') return Response.json({ id: item.id });
    return Response.json({ ...snapshot, items: [item] });
  });
  vi.stubGlobal('fetch', fetch);
  const pending = work.trackSession('sub_first', latest);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe('beings://desktop/api/work/sessions/sub_first/track');
  expect(JSON.parse(String(init.body))).toEqual({ taskId: latest.id, turnId: '' });
  if (action === 'switch') work.openGoals('goal_other');
  if (action === 'revisit') {
    work.configure('another');
    work.configure('being');
    work.openProjectPanel('sessions');
  }
  await pending;
  if (action === 'revisit') {
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(work.panel).toBe('sessions');
  } else {
    expect(work.snapshot?.items).toEqual([item]);
    if (action === 'stay') expect(work.itemId).toBe(item.id);
    else expect(work.panel).toBe('goals');
  }
});

it('groups distinct execution sessions by current project, folding follow-ups and excluding hidden history', () => {
  const base = { sceneId: 'main', createdAt: 1, projectId: 'old', status: 'done' as const };
  const threads = workThreads([
    { ...base, id: 'sub_first' },
    { ...base, id: 'sub_second', createdAt: 2 },
    { ...base, id: 'sub_follow', parentTaskId: 'sub_first', createdAt: 3, status: 'running' },
    { ...base, id: 'agent_codex_free', executor: 'codex', brief: 'Review' },
    { ...base, id: 'sub_hidden' },
    { ...base, id: 'sub_removed' },
  ]);
  const entries = workTaskList({
    items: [row('moved', { projectId: 'new', runIds: ['sub_first', 'sub_second'] }), row('no-run')],
    hiddenProjectSessionIds: ['sub_hidden'], removedItemRunIds: ['sub_removed'],
  }, threads, 'project');
  const groups = projectSessions(threads, entries);
  expect(groups.get('new')).toMatchObject([
    { id: 'sub_first', title: 'moved', number: 1, run: { status: 'running', id: 'sub_follow' } },
    { id: 'sub_second', title: 'moved', number: 2 },
  ]);
  expect(groups.get('old')).toMatchObject([{ id: 'agent_codex_free', title: 'Review' }]);
  expect(groups.has('unassigned')).toBe(false);
});

it('lists only executing tasks across projects and follows the current turn once per task', () => {
  const first: SceneTask = { id: 'sub_first', sceneId: 'main', status: 'done', createdAt: 1 };
  const follow: SceneTask = { ...first, id: 'sub_follow', status: 'running', createdAt: 3, parentTaskId: first.id };
  const direct: SceneTask = { ...first, id: 'sub_direct', status: 'running', createdAt: 2 };
  const child = row('work_child', {
    stage: 'in_progress', projectId: 'p', parentId: 'work_parent', runIds: [first.id],
    activeRun: { taskId: follow.id }, runRoots: { [follow.id]: first.id },
  });
  const tasks = [first, follow, direct];
  const items = workTaskList({ items: [row('work_parent'), child, row('manual', { stage: 'in_progress' })] }, workThreads(tasks), 'running');
  const runs = new Map(tasks.map(task => [task.id, task]));
  expect(runningTaskRows(items, runs).map(({item, run}) => [item.id, run.id])).toEqual([
    [child.id, follow.id], [direct.id, direct.id],
  ]);
  runs.set(follow.id, { ...follow, status: 'done' });
  expect(runningTaskRows(items, runs).map(({item}) => item.id)).toEqual([direct.id]);
});

it('shows standalone Work sessions without leaking hidden sessions or duplicating reserved launches', () => {
  const key = crypto.randomUUID();
  const root = { sceneId: 'main', createdAt: 1, status: 'running' as const };
  const threads = workThreads([
    { ...root, id: 'sub_standalone', session: 'work-' + crypto.randomUUID() },
    { ...root, id: 'sub_starting', session: 'work-' + key },
    { ...root, id: 'sub_hidden' },
    { ...root, id: 'sub_removed' },
    { ...root, id: 'agent_codex_direct' },
    { ...root, id: 'agent_imported' },
    { ...root, id: 'agent_unrelated', sceneId: '' },
  ]);
  const snapshot = {
    items: [row('work_starting', { launches: [{
      id: 'launch', sceneId: 'main', status: 'starting',
      recovery: { key, executor: 'internal', submittedAt: 1, planVersion: 1, promptHash: 'hash' },
    }] })],
    hiddenProjectSessionIds: ['sub_hidden'], removedItemRunIds: ['sub_removed'], importedTaskIds: ['agent_imported'],
  };
  const runs = new Map(threads.map(thread => [thread.id, thread.tasks[0]]));
  const rows = runningTaskRows(workTaskList(snapshot, threads, 'running'), runs);
  expect(rows.map(({item}) => item.id)).toEqual(['sub_standalone', 'agent_codex_direct']);
  expect(workTaskList(snapshot, threads).map(item => item.id)).toEqual(['work_starting']);
});

it('keeps quiet runs and child waits visible but excludes unconfirmed or paused work', () => {
  const run: SceneTask = { id: 'agent_a', sceneId: 'main', status: 'running', createdAt: 1, activeTurnId: 'turn' };
  const item = row('work_a', { stage: 'in_progress', runIds: [run.id] });
  const count = (fields: Partial<WorkItem>, task: Partial<SceneTask> = {}) =>
    runningTaskRows([{ ...item, ...fields }], new Map([[run.id, { ...run, ...task }]])).length;
  for (const status of ['queued', 'unknown', 'done', 'cancelled', 'failed'] as const)
    expect(count({}, { status })).toBe(0);
  for (const stage of ['blocked', 'review', 'done', 'cancelled'] as const)
    expect(count({ stage })).toBe(0);
  for (const kind of ['input', 'approval', 'offline', 'child', 'silent'] as const)
    expect(count({ activeRun: { taskId: run.id, check: { kind, since: 1 } } })).toBe(kind === 'silent' || kind === 'child' ? 1 : 0);
  const waiting = { turnId: 'turn', requestId: 'request', since: 1, kind: 'approval' as const };
  expect(count({}, { waiting })).toBe(0);
  expect(count({}, { waiting: { ...waiting, turnId: 'old' } })).toBe(1);
  expect(count({ questions: [{ id: 'q', prompt: 'Confirm?', options: [], status: 'open' }] })).toBe(0);
});

it('surfaces descendant actions in parent goals without adding direct links or counting progress twice', () => {
  const parent = row('parent', { projectId: 'p', goalIds: ['support', 'g'] });
  const child = row('child', { projectId: 'p', parentId: parent.id });
  const tasks = [child, parent];
  expect(attentionGoals(tasks, projects)(child)).toEqual(new Set(['support', 'g']));
  expect(goalWork('support', projects, tasks).tasks).toEqual([parent]);
  expect(goalWork('g', projects, tasks).progress.total).toBe(1);
  expect(child.goalIds).toBeUndefined();
});

const defaultTaskDisplay = { ...defaultTaskView.display, nested: true };
const matchWorkTasks = (rows: WorkItem[], scopedProjects: typeof projects, projectId: string, search: string, filters: TaskFilters, now?: Date) =>
  matchTaskView(rows.filter(row => !projectId || (row.projectId || 'unassigned') === projectId),
    { ...defaultTaskView, search, filters: { ...filters, projectId: filters.projectId?.map(id => id || 'unassigned') } }, scopedProjects, now);
const groups = (rows: WorkItem[], display: TaskDisplay, grouping: 'none' | 'project', scope = '') =>
  taskGroups(orderTaskView(rows.filter(row => taskStageVisible(row.stage, display)), display.sort, display.direction), grouping, projects,
    taskFilterOptions(rows, projects, scope), scope, {}, display);
const ids = (rows: readonly WorkItem[]) => rows.map(task => task.id);

afterEach(() => vi.unstubAllGlobals());

it('shows the entire text delivery and omits redundant file receipts in review', () => {
  const file = { name: 'proof.png', source: '/project/proof.png', path: '/archive/proof.png', bytes: 42, sha256: 'abc' };
  const body = '## 质检结论\n\n**两张**图缺失。\n\n请先补齐 A、B。';
  expect(deliveryText('## Result\n\n' + body, undefined, 'body')).toBe(body);
  expect(deliveryText('## Result', [file], 'body')).toBe('');
  expect(deliveryText('`proof.png`', [file], 'body')).toBe('');
  expect(deliveryText('[图册](/project/proof.png)', [file], 'body')).toBe('');
  expect(deliveryText('proof.png\n\n' + body, [file], 'body')).toBe('proof.png\n\n' + body);
  expect(deliveryText('## Result\n\n' + body, [file], 'lead')).toBe('质检结论');
});

it('owns draft navigation, group expansion and pinned task views per Being', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const work = new WorkModel();
  const leave = vi.fn();
  work.configure('first');
  work.openGoals('origin');
  work.views.togglePinnedView('sessions');
  work.views.start('new');
  work.views.updateDraft({ name: 'Review' });
  work.views.setGroupOpen('priority', 'high', false);
  expect(work.views.groupOpen('priority', 'high')).toBe(false);
  expect(work.views.deferNavigation(leave)).toBe(true);
  work.configure('second');
  expect(work.views.draft).toBeUndefined();
  expect(work.views.pendingNavigation).toBeUndefined();
  expect(work.views.pinned).toEqual([]);
  work.configure('first');
  expect(work.panel).toBe('items');
  expect(work.views.pinned).toEqual(['sessions']);
  expect(work.views.draft?.definition.name).toBe('Review');
  expect(work.views.groupOpen('priority', 'high')).toBe(true);
  expect(work.views.cancelDraft()).toBe(true);
  expect(work.panel).toBe('goals');
  expect(work.goalId).toBe('origin');
  expect(leave).not.toHaveBeenCalled();
});

it('retains the edited view and defers navigation when persistence fails', () => {
  const work = new WorkModel();
  const leave = vi.fn();
  work.configure('first');
  vi.stubGlobal('localStorage', { setItem() { throw new DOMException('full', 'QuotaExceededError'); } });
  work.views.start('new');
  work.views.updateDraft({ name: 'Review' });
  expect(work.views.deferNavigation(leave)).toBe(true);
  work.views.leaveEditor('save');
  expect(leave).not.toHaveBeenCalled();
  expect(work.views.error).toBeTruthy();
  expect(work.views.draft?.definition.name).toBe('Review');
  expect(work.views.saved).toEqual([]);
});

it('keeps saved label text and colors when the display language changes', () => {
  const chips = renderToStaticMarkup(createElement(WorkLabelChips, { labels: ['生活', 'Personal'] }));
  expect(chips).toContain('生活');
  expect(chips).toContain('Personal');
  expect(chips.match(/background-color:#78a18b/g)).toHaveLength(2);
  const custom = renderToStaticMarkup(createElement(WorkLabelChips, { labels: ['Personal notes'] }));
  expect(custom).toContain('Personal notes');
  expect(custom).not.toContain('background-color:');
});

it('uses quiet defaults for new views while retaining existing view settings', () => {
  const current = defaultTaskView.display;
  expect((['execution', 'priority', 'labels'] as const).every(field => !showTaskField(current, field, false))).toBe(true);
  expect(showTaskField(current, 'dueDate', false)).toBe(true);
  expect(showTaskField(current, 'project', false)).toBe(true);
  expect(showTaskField(current, 'project', true)).toBe(false);
  const old = { search: '', filters: {}, display: { ...current, fields: { labels: true, dueDate: false } } };
  const [saved] = readSavedTaskViews([{ name: '旧视图', projectId: 'p', settings: old }]);
  expect(saved.settings).toEqual(old);
  expect(showTaskField(saved.settings.display, 'execution', true)).toBe(true);
  expect(showTaskField(saved.settings.display, 'dueDate', true)).toBe(false);
});

it('drops retired assignee filters and columns from both saved view formats', () => {
  const old = { search: '', filters: { assignee: ['t_one'], stage: ['todo'] },
    display: { ...defaultTaskView.display, fields: { assignee: true, dueDate: true } } };
  const legacy = { name: '旧版待办', projectId: '', search: '', filters: old.filters, display: { properties: ['assignee', 'dueDate'] } };
  const views = readSavedTaskViews([{ name: '活动待办', projectId: 'p', settings: old }, legacy]);
  for (const { settings } of views) {
    expect(settings.filters).toEqual({ stage: ['todo'] });
    expect(settings.display.fields).not.toHaveProperty('assignee');
    expect(showTaskField(settings.display, 'dueDate', false)).toBe(true);
    expect(ids(matchTaskView([row('a'), row('b', { assignee: { townId: 't_two' } }), row('c', { stage: 'done' })], settings))).toEqual(['a','b']);
  }
});

it('preserves visible legacy views and explicitly unpinned views without changing their settings', () => {
  const settings = { ...defaultTaskView, search: '交付', filters: { stage: ['review'] } };
  expect(readSavedTaskViews([
    { name: '旧版视图', projectId: 'p', settings },
    { name: '取消固定', projectId: 'p', settings, pinned: false },
    { name: '固定', projectId: '', settings, pinned: true },
  ])).toEqual([
    { id: 'legacy:旧版视图', name: '旧版视图', description: '', projectId: 'p', settings, pinned: true },
    { id: 'legacy:取消固定', name: '取消固定', description: '', projectId: 'p', settings, pinned: false },
    { id: 'legacy:固定', name: '固定', description: '', projectId: '', settings, pinned: true },
  ]);
});

it('combines field filters, explicit empty values, search and project scope without duplicating tasks', () => {
  const rows = [
    row('a', { title: '生活计划', labels: ['活动'], stage: 'backlog', goalIds: ['g'] }),
    row('b', { title: '采购', description: '生活计划', projectId: 'p', labels: ['备选'], goalIds: ['g', 'other'] }),
    row('c', { title: '生活计划', executor: 'internal', labels: [] }),
    row('d', { title: '生活计划', projectId: 'p', stage: 'done', assignee: { townId: 't_one' } }),
  ];
  expect(ids(matchWorkTasks(rows, projects, '', ' 生活计划 ', { goal: ['g'], stage: ['todo', 'backlog'], labels: ['活动', '备选'] }))).toEqual(['a','b']);
  expect(ids(matchWorkTasks(rows, projects, 'unassigned', '', { projectId: [''], labels: [''] }))).toEqual(['c']);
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

it('only saves an exact intersection of saved and temporary conditions', () => {
  expect(combineTaskFilters({ stage: ['todo', 'blocked'], labels: ['x', 'y'] },
    { stage: ['blocked', 'done'], labels: ['y'], priority: ['high'] })).toEqual({
    stage: ['blocked'], labels: ['y'], priority: ['high'],
  });
  expect(combineTaskFilters({ stage: ['todo'] }, { stage: ['blocked'] })).toBeUndefined();
  expect(combineTaskFilters({ labels: ['x', 'y'] }, { labels: ['y', 'z'] })).toBeUndefined();
  expect(combineTaskFilters({ goal: ['g1'] }, { goal: ['g2'] })).toBeUndefined();
  expect(combineTaskFilters({ dueDate: ['@today'] }, { dueDate: ['2026-12-11'] })).toBeUndefined();
  expect(combineTaskFilters({ dueDate: ['2026-12-10', '2026-12-11'] },
    { dueDate: ['2026-12-11', '2026-12-12'] })).toEqual({ dueDate: ['2026-12-11'] });
});

it('shows finished tasks by default and respects explicit display choices and filters', () => {
  expect(taskStageVisible('done', defaultTaskView.display)).toBe(true);
  expect(taskStageVisible('cancelled', defaultTaskView.display)).toBe(true);
  const settings = { ...defaultTaskView, display: { ...defaultTaskView.display, showDone: false, showCancelled: false } };
  const [saved] = readSavedTaskViews([{ name: '进行中的任务', projectId: 'p', settings }]);
  const display = saved.settings.display;
  expect(taskStageVisible('done', display)).toBe(false);
  expect(taskStageVisible('done', display, { lifecycle: ['done'] })).toBe(true);
  expect(taskStageVisible('cancelled', display, {}, { stage: ['cancelled'] })).toBe(true);
  expect(taskStageVisible('cancelled', display, { lifecycle: ['done'] })).toBe(false);
});

it('orders creation timestamps chronologically and preserves labels starting with @', () => {
  const rows = [row('new', { createdAt: 2 }), row('old', { labels: ['@联验'] })];
  expect(ids(orderTaskView(rows, 'created', 'asc'))).toEqual(['old', 'new']);
  expect(ids(orderTaskView(rows, 'created', 'desc'))).toEqual(['new', 'old']);
  const grouped = taskGroups(rows, 'labels', projects, taskFilterOptions(rows, projects, ''), '', {}, defaultTaskDisplay);
  expect(ids(grouped.find(group => group.id === '@联验')!.rows)).toEqual(['old']);
});
