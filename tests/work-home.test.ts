// SPEC-UX2: the Work home in one column. There is one kind of row, a thing to be done; a goal is such a row with more
// under it, a project is a word on the row that says where, and whatever waits for the reader is on top of the home.
import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { WorkGoalsPanel } from '../desktop/renderer/app/components/work-goals';
import type { WorkBoardHost } from '../desktop/renderer/app/components/work-task-detail';
import { WorkModel } from '../desktop/renderer/app/models/work';
import {
  WorkBoardModel, workDraftFromSentence, workDraftMissing, workGoalOf, workHome, workHomeEmpty, workTaskView, workViewTasks,
  type WorkBoardData, type WorkHomeRow,
} from '../desktop/renderer/app/models/work-board';
import { workSample, workSampleCases } from '../desktop/renderer/app/models/work-view-fixtures';
import { workBlock } from './support/work-home';

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
const ENDPOINT = 'https://being.test/willow';
const site = 'goal_sample_site', billing = 'goal_sample_billing', reports = 'goal_sample_reports', search = 'goal_sample_search';
/** The goal of the `multi` case that was just written: it is open, and no task is under it yet (SPEC-UX2c §1). */
const replies = 'goal_sample_replies';

const tasksOf = (data: WorkBoardData) => data.items.map(row => workTaskView(data, row));
const homeOf = (data: WorkBoardData) => workHome(tasksOf(data), data);
/** A row of 在进行 by what it is: the ID of its goal, or of its task. */
const rowId = (row: WorkHomeRow) => row.kind === 'goal' ? row.goal.id : row.task.item.id;
const ids = (rows: readonly { item: { id: string } }[]) => rows.map(row => row.item.id);
const short = (id: string) => id.replace('work_sample_', '');
/**
 * The tasks of the `multi` case that were done and are rows of 最近做完, newest first. The four that were done under a
 * goal that is itself a row there are not among them: the row of their goal lists them (SPEC-UX2c §2).
 */
const RECENT_DONE = ['pricing_page', 'shifts_rule', 'pricing_copy', 'safari', 'reports_tools'];
/** Those four, under the row of their goal, newest first. */
const DONE_UNDER = { [search]: ['search_cost', 'search_slow'], goal_sample_support: ['signature', 'forward'] };

/** A board that shows the given shape of the sample: every request fails, as in the preview. */
async function boardOf(sampleOf: (now: number) => WorkBoardData = workSample) {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
  const work = new WorkModel();
  work.configure(ENDPOINT);
  const board = new WorkBoardModel(work, () => NOW, sampleOf);
  await board.load();
  return board;
}
/** A board over a task service that answers with the given tasks. Every request is kept. */
async function liveBoard(snapshot: Partial<Pick<WorkBoardData, 'items' | 'projects' | 'goals'>>) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push({ method: init?.method || 'GET', path: url.replace('beings://desktop/api/', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = url.includes('/api/subagent/tasks') ? { endpoint: ENDPOINT, tasks: [], items: [], projects: [], goals: [], ...snapshot }
      : url.includes('/events') ? { ok: true, data: { events: [], latest: 0, hasMore: false } } : { ok: true, data: [] };
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  }));
  const work = new WorkModel();
  work.configure(ENDPOINT);
  const board = new WorkBoardModel(work, () => NOW);
  await board.load();
  return { board, calls };
}
const render = (board: WorkBoardModel, initial?: WorkBoardInitial, host: WorkBoardHost = {}) =>
  renderToStaticMarkup(createElement(WorkBoardView, { board, host, now: NOW, initial }));
const said = (html: string) => html.replace(/<[^>]*>/g, '');
/** The rows of a list in the order they are read: a task by its title, the row of a goal by its title too, anything else by its words. */
const rows = (html: string) => [...html.matchAll(/<li class="([^"]*)"[^>]*>(.*?)<\/li>/gs)].map(([, name, inner]) => ({
  kind: /card/.test(name) ? 'task' : /groupEnd/.test(name) ? 'end' : /group/.test(name) ? 'goal' : 'segment',
  below: /below/.test(name), fresh: /fresh/.test(name),
  title: /<span class="[^"]*cardTitle[^"]*">([^<]*)</.exec(inner)?.[1] ?? said(inner), html: inner,
}));
const card = (html: string, title: string) => {
  const row = rows(html).find(entry => entry.kind === 'task' && entry.title === title);
  if (!row) throw new Error(`No row for「${title}」`);
  return row.html;
};
const button = (html: string, label: string) => {
  const match = new RegExp(`<button[^>]*>(?:<[^>]*>)*${label}`).exec(html);
  if (!match) throw new Error(`No button「${label}」`);
  return match[0];
};

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('§4 workGoalOf: the goal a task counts for', () => {
  const data = workSampleCases.multi(NOW);
  const of = (id: string) => workGoalOf(data.items.find(row => row.id === id)!, data)?.id;

  it('is the goal the task names', () => {
    expect(of('work_sample_hero')).toBe(site);
    expect(of('work_sample_tax')).toBe(billing);
    for (const id of ['work_sample_hero', 'work_sample_tax']) expect(data.items.find(row => row.id === id)!.goalId).toBe(of(id));
  });

  it('is none when it names none', () => {
    expect(data.projects.find(project => project.id === 'proj_sample_tools')!.goalId).toBeUndefined();
    expect(of('work_sample_shifts')).toBeUndefined();
    // The same task in the sample as it ships, where the billing project is under no goal.
    const plain = workSample(NOW);
    expect(workGoalOf(plain.items.find(row => row.id === 'work_sample_tax')!, plain)).toBeUndefined();
  });

  it('has nothing to do with a project: a task in none is under no goal, or under the one it names (SPEC-D1 §1.1)', () => {
    expect(data.items.find(row => row.id === 'work_sample_feedback')!.projectId).toBe('');
    expect(of('work_sample_feedback')).toBeUndefined();
    // The tasks of the goal that finds something out are in no project, and under their goal.
    const study = data.items.filter(row => row.goalId === reports);
    expect(study.map(row => [short(row.id), row.projectId, row.workdirPolicy])).toEqual([['reports_tools', '', 'none'], ['reports_build', '', 'none'], ['reports_ask', '', 'none']]);
    for (const row of study) expect(workGoalOf(row, data)?.id).toBe(reports);
    // The four ways a task can stand: a goal and a project, a goal and no project, a project and no goal, neither.
    expect(['work_sample_hero', 'work_sample_reports_build', 'work_sample_shifts', 'work_sample_feedback'].map(id => {
      const row = data.items.find(item => item.id === id)!;
      return [!!workGoalOf(row, data), !!row.projectId];
    })).toEqual([[true, true], [true, false], [false, true], [false, false]]);
  });

  it('is read off the task and off nothing else: not the project it is in, not the task above it (SPEC-D1 §1.4)', () => {
    const top = data.items.find(row => row.id === 'work_sample_hero')!;
    // A task below another names the same goal as the one above it: the task service writes it there. Nothing is looked up.
    const below = { ...top, id: 'work_below', projectId: '', parentId: top.id };
    const deeper = { ...top, id: 'work_deeper', projectId: 'proj_sample_tools', parentId: below.id };
    const tree = { ...data, items: [...data.items, below, deeper] };
    expect(workGoalOf(below, tree)?.id).toBe(site);
    expect(workGoalOf(deeper, tree)?.id).toBe(site);
    // Its project does not say: in a project that gives its tasks the second goal, the task is still under the first.
    expect(data.projects.find(project => project.id === 'proj_sample_billing')!.goalId).toBe(billing);
    const elsewhere = { ...below, projectId: 'proj_sample_billing' };
    expect(workGoalOf(elsewhere, tree)?.id).toBe(site);
    // Nor does the task above it: one that names no goal is under none, below a task that is under one.
    const unnamed = { ...below, goalId: '' }, alone = { ...top, goalId: '' };
    expect(workGoalOf(unnamed, tree)).toBeUndefined();
    // And the project of a task under no goal does not put it under one.
    expect(alone.projectId).toBe('proj_sample_site');
    expect(workGoalOf(alone, tree)).toBeUndefined();
    expect(of('work_sample_shifts_job')).toBeUndefined();
    // The card and the detail read the same thing: the view of a task carries it.
    expect(workTaskView(tree, below).goal?.id).toBe(site);
  });
});

describe('§4 workHome: the three lists of the home', () => {
  it('the sample as it ships: seven wait for the reader, one goal and three tasks are under way, three were done', () => {
    const data = workSample(NOW), home = homeOf(data);
    expect(ids(home.waiting).map(short)).toEqual(['mail', 'publish', 'backup', 'tax', 'pricing', 'hero', 'notes']);
    // Newest action first, a goal among the tasks.
    expect(home.inFlight.map(rowId).map(short)).toEqual(['csv', site, 'feedback', 'sms']);
    expect(home.inFlight.map(row => row.kind)).toEqual(['task', 'goal', 'task', 'task']);
    expect(ids(home.recentDone).map(short)).toEqual(['pricing_page', 'pricing_copy', 'safari']);
    expect(workHomeEmpty(data)).toBe(false);
  });

  it('with no goal over anything: the same seven wait, and every row under way is a task', () => {
    const data = workSampleCases.nogoal(NOW), home = homeOf(data);
    expect(data.goals).toEqual([]);
    // The same tasks, each naming no goal.
    expect(data.items).toEqual(workSample(NOW).items.map(item => ({ ...item, goalId: '' })));
    expect(tasksOf(data).filter(task => task.goal)).toEqual([]);
    expect(ids(home.waiting)).toEqual(ids(homeOf(workSample(NOW)).waiting));
    expect(home.inFlight.map(row => row.kind)).toEqual(['task', 'task', 'task']);
    expect(home.inFlight.map(rowId).map(short)).toEqual(['csv', 'feedback', 'sms']);
    expect(ids(home.recentDone)).toHaveLength(3);
    expect(workHomeEmpty(data)).toBe(false);
  });

  it('with several goals: four goals and three tasks are under way, and the two goals that are done are not among them', () => {
    const data = workSampleCases.multi(NOW), home = homeOf(data);
    // What the preview case promises (SPEC-UX2 §7, and SPEC-D1 §4: a goal that finds something out with three tasks in
    // no project, and one such goal that is done and says what came of it; SPEC-UX2c: an open goal with no task yet).
    expect(data.goals.map(goal => [goal.id, goal.status]))
      .toEqual([[site, 'active'], [billing, 'active'], ['goal_sample_support', 'done'], [reports, 'active'], [search, 'done'], [replies, 'active']]);
    expect(data.items.filter(row => row.goalId === replies)).toEqual([]);
    expect(data.projects).toHaveLength(4);
    expect(data.projects.filter(project => !project.goalId).map(project => project.id)).toEqual(['proj_sample_tools']);
    expect(data.items).toHaveLength(26);
    expect(data.items.filter(row => row.parentId)).toHaveLength(4);
    expect(data.items.filter(row => !row.projectId).map(row => short(row.id)))
      .toEqual(['feedback', 'reports_tools', 'reports_build', 'reports_ask', 'search_slow', 'search_cost', 'onboarding']);
    // Every goal that is done says what came of it, and no open one does (SPEC-D1 §1.6).
    for (const goal of data.goals) expect(!!goal.conclusion, goal.title).toBe(goal.status === 'done');

    expect(ids(home.waiting).map(short)).toEqual(['mail', 'publish', 'backup', 'tax', 'pricing', 'hero', 'notes']);
    expect(home.inFlight.map(rowId).map(short)).toEqual([billing, site, 'shifts', reports, 'feedback', replies, 'onboarding']);
    const [second, first, , third] = home.inFlight as (WorkHomeRow & { kind: 'goal' })[];
    // The goal with no task yet is a row among the others, where its last action is when it was written (SPEC-UX2c §1).
    expect(home.inFlight[5]).toEqual({ kind: 'goal', goal: data.goals[5], tasks: [], done: 0, total: 0, under: 0, waiting: 0, lastActionAt: data.goals[5].updatedAt });
    // The goal that finds something out: counted by the tasks that name it, none of which is in a project (SPEC-D1 §1.7).
    expect({ done: third.done, total: third.total, waiting: third.waiting, left: ids(third.tasks).map(short).sort() })
      .toEqual({ done: 1, total: 3, waiting: 0, left: ['reports_ask', 'reports_build'] });
    // What a goal lists are its tasks that do not wait for the reader. The ones that do are in 等你 and only counted here (SPEC-D1 §6.1).
    expect({ done: first.done, total: first.total, waiting: first.waiting, left: ids(first.tasks).map(short).sort() })
      .toEqual({ done: 3, total: 8, waiting: 4, left: ['signup'] });
    expect({ done: second.done, total: second.total, waiting: second.waiting, left: ids(second.tasks).map(short).sort() })
      .toEqual({ done: 0, total: 5, waiting: 3, left: ['csv', 'sms'] });
    for (const row of [first, second]) expect(ids(row.tasks).filter(id => ids(home.waiting).includes(id))).toEqual([]);
    expect(ids(home.recentDone).map(short)).toEqual(RECENT_DONE);
    // The goals that are done and have nothing left under them, newest first.
    expect(home.doneGoals.map(row => [row.goal.id, row.done, row.total])).toEqual([[search, 2, 2], ['goal_sample_support', 2, 2]]);
    // Each lists the tasks that were done under it, newest first, and none of those is a row of its own (SPEC-UX2c §2).
    expect(Object.fromEntries(home.doneGoals.map(row => [row.goal.id, ids(row.tasks).map(short)]))).toEqual(DONE_UNDER);
    expect(ids(home.recentDone).filter(id => home.doneGoals.some(row => ids(row.tasks).includes(id)))).toEqual([]);
    // Its time is when it was marked done, and nothing under it waits.
    expect(home.doneGoals.map(row => [row.lastActionAt, row.waiting, row.under])).toEqual(home.doneGoals.map(row => [row.goal.updatedAt, 0, 2]));
    // A task that was done under a goal that is no row of 最近做完 is a row of its own there, as before: `reports_tools`,
    // whose goal is open, and the tasks of a goal that is done while one task under it is not over.
    const left = { ...data, items: data.items.map(row => row.id === 'work_sample_search_cost' ? { ...row, closed: undefined } : row) };
    expect(homeOf(left).doneGoals.map(row => row.goal.id)).toEqual(['goal_sample_support']);
    expect(ids(homeOf(left).recentDone).map(short)).toEqual(['pricing_page', 'shifts_rule', 'pricing_copy', 'safari', 'reports_tools', 'search_slow']);
  });

  it('counts a cancelled task in neither number of a goal: it is not done, and it is not to be done', () => {
    const data = workSampleCases.multi(NOW);
    const under = tasksOf(data).filter(task => task.goal?.id === site);
    expect(under.map(task => task.state).filter(state => state === 'cancelled')).toHaveLength(1);
    const row = homeOf(data).inFlight.find(entry => rowId(entry) === site) as WorkHomeRow & { kind: 'goal' };
    expect(row.total).toBe(under.length - 1);
    expect(row.lastActionAt).toBe(Math.max(...under.map(task => task.lastActionAt)));
  });

  it('with nothing at all: three empty lists, and that is the zero state', () => {
    const data = workSampleCases.empty(NOW);
    expect(homeOf(data)).toEqual({ waiting: [], inFlight: [], doneGoals: [], recentDone: [] });
    expect(workHomeEmpty(data)).toBe(true);
  });

  it('is the zero state only with no task and no goal: a project alone does not end it, a task or a goal does', () => {
    const empty = workSampleCases.empty(NOW), sample = workSample(NOW);
    const withProjects: WorkBoardData = { ...empty, projects: sample.projects };
    expect(workHomeEmpty(withProjects)).toBe(true);
    expect(workHomeEmpty({ ...empty, goals: sample.goals })).toBe(false);
    expect(workHomeEmpty({ ...empty, items: [sample.items[0]] })).toBe(false);
  });

  it('lists a task of a goal that waits for the reader in 等你, and the row of its goal says 1 waits', () => {
    const sample = workSample(NOW);
    const hero = sample.items.find(row => row.id === 'work_sample_hero')!, csv = sample.items.find(row => row.id === 'work_sample_csv')!;
    // One goal with two tasks: one waits for the reader's check, the other is being done.
    const data = { ...sample, items: [hero, { ...csv, goalId: site }] };
    const home = homeOf(data);
    expect(ids(home.waiting)).toEqual([hero.id]);
    expect(home.waiting[0].goal?.id).toBe(site);
    expect(home.inFlight).toHaveLength(1);
    expect(home.inFlight[0]).toMatchObject({ kind: 'goal', goal: { id: site }, waiting: 1, done: 0, total: 2 });
    // The row of the goal lists the other one only: the one that waits is on top, and is on the home once (SPEC-D1 §6.1).
    expect(ids((home.inFlight[0] as WorkHomeRow & { kind: 'goal' }).tasks)).toEqual([csv.id]);
  });

  it('keeps a goal a row when every task left under it waits for the reader: it counts them and lists none', () => {
    const sample = workSample(NOW);
    const hero = sample.items.find(row => row.id === 'work_sample_hero')!, notes = sample.items.find(row => row.id === 'work_sample_notes')!;
    const home = homeOf({ ...sample, items: [hero, notes] });
    expect(ids(home.waiting).sort()).toEqual([hero.id, notes.id].sort());
    expect(home.inFlight).toMatchObject([{ kind: 'goal', goal: { id: site }, tasks: [], waiting: 2, done: 0, total: 2 }]);
  });

  it('keeps a goal that is marked done, with every task under it done, out of 在进行: it is a row of 最近做完', () => {
    const data = workSampleCases.multi(NOW);
    const under = tasksOf(data).filter(task => task.goal?.id === 'goal_sample_support');
    expect(under.map(task => task.state)).toEqual(['done', 'done']);
    expect(homeOf(data).inFlight.map(rowId)).not.toContain('goal_sample_support');
    // The goal is in 最近做完, and its tasks are on its row there and no rows of their own (SPEC-D1 §3, SPEC-UX2c §2).
    const done = homeOf(data).doneGoals.find(row => row.goal.id === 'goal_sample_support')!;
    expect(ids(done.tasks).sort()).toEqual(ids(under).sort());
    expect(ids(homeOf(data).recentDone).filter(id => ids(under).includes(id))).toEqual([]);
    // A goal with one task left is a row of 在进行 again, and the task that was done under it a row of 最近做完.
    const reopened = { ...data, items: data.items.map(row => row.id === 'work_sample_forward' ? { ...row, closed: undefined } : row) };
    expect(homeOf(reopened).inFlight.map(rowId)).toContain('goal_sample_support');
    expect(homeOf(reopened).doneGoals.map(row => row.goal.id)).not.toContain('goal_sample_support');
    expect(ids(homeOf(reopened).recentDone)).toContain('work_sample_signature');
  });

  // SPEC-UX2c §1. UX2 asserted the opposite of both: a goal that is marked 在做 was no row unless a task under it was not over.
  it('makes a goal that is not marked done a row of 在进行 whatever is under it: no task yet, or tasks that are all over', () => {
    const data = workSampleCases.multi(NOW);
    const row = (home: ReturnType<typeof homeOf>, id: string) => home.inFlight.find(entry => rowId(entry) === id);
    // ① No task under it: a row with nothing to list, and nothing counted.
    expect(tasksOf(data).filter(task => task.goal?.id === replies)).toEqual([]);
    expect(row(homeOf(data), replies)).toMatchObject({ kind: 'goal', tasks: [], done: 0, total: 0, under: 0, waiting: 0 });
    // A goal alone on a board, with no task anywhere, is that row too.
    expect(homeOf({ ...workSampleCases.empty(NOW), goals: [data.goals[5]] }).inFlight.map(rowId)).toEqual([replies]);
    // ② Tasks under it that are all over, and the goal not marked done: a row with nothing to list, that counts them.
    const active = { ...data, goals: data.goals.map(goal => ({ ...goal, status: 'active' as const })) };
    expect(row(homeOf(active), 'goal_sample_support')).toMatchObject({ kind: 'goal', tasks: [], done: 2, total: 2, under: 2, waiting: 0 });
    // It is not marked done, so it is no row of 最近做完, and the tasks that were done under it are rows of their own there.
    expect(homeOf(active).doneGoals).toEqual([]);
    expect(ids(homeOf(active).recentDone).map(short)).toEqual(['pricing_page', 'shifts_rule', 'pricing_copy', 'safari', 'reports_tools', 'search_cost', 'search_slow', 'signature', 'forward']);
    // Over is done or cancelled: a goal whose only task was cancelled has a task under it, and none that counts.
    const dropped = { ...data, items: [...data.items, { ...data.items.find(item => item.id === 'work_sample_dark')!, id: 'work_dropped', goalId: replies }] };
    expect(row(homeOf(dropped), replies)).toMatchObject({ tasks: [], done: 0, total: 0, under: 1, waiting: 0 });
    // Marked done with no task under it, a goal is a row of 最近做完 and not of 在进行.
    const closed = { ...data, goals: data.goals.map(goal => goal.id === replies ? { ...goal, status: 'done' as const, conclusion: '不上' } : goal) };
    expect(row(homeOf(closed), replies)).toBeUndefined();
    expect(homeOf(closed).doneGoals.map(entry => entry.goal.id)).toContain(replies);
  });

  it('puts the tasks below a task on its row, and never lists them as rows of their own', () => {
    const data = workSampleCases.multi(NOW), home = homeOf(data);
    const row = home.inFlight.find(entry => rowId(entry) === 'work_sample_shifts') as WorkHomeRow & { kind: 'task' };
    expect(ids(row.children).map(short).sort()).toEqual(['shifts_job', 'shifts_rule']);
    expect(home.inFlight.map(rowId)).not.toEqual(expect.arrayContaining(ids(row.children)));
    // The task above is still a row when it is over or waits and one below it is being done: the one below has no other row.
    const waits = { ...data, items: data.items.map(item => item.id === 'work_sample_shifts' ? { ...item, waiting: { kind: 'human_decision' as const, since: NOW } } : item) };
    expect(ids(homeOf(waits).waiting)).toContain('work_sample_shifts');
    expect(homeOf(waits).inFlight.map(rowId)).toContain('work_sample_shifts');
    // With nothing below it under way, a task that waits for the reader is in 等你 only.
    const sample = homeOf(workSampleCases.nogoal(NOW));
    expect(ids(sample.waiting)).toContain('work_sample_pricing');
    expect(sample.inFlight.map(rowId)).not.toContain('work_sample_pricing');
    // A task below one that is under a goal is under that goal, and no row either.
    expect(homeOf(workSample(NOW)).inFlight.map(rowId)).not.toEqual(expect.arrayContaining(['work_sample_pricing_copy', 'work_sample_pricing_page']));
  });

  it('keeps no more than the ten tasks that were done last, newest first', () => {
    const sample = workSample(NOW), safari = sample.items.find(row => row.id === 'work_sample_safari')!;
    const more = Array.from({ length: 12 }, (_, index) => ({ ...safari, id: `work_done_${index}`, closed: { ...safari.closed!, at: NOW - (index + 1) * 60_000 } }));
    const home = homeOf({ ...sample, items: [...sample.items, ...more] });
    expect(ids(home.recentDone)).toEqual(more.slice(0, 10).map(row => row.id));
    // A cancelled task was not done.
    expect(ids(homeOf(sample).recentDone)).not.toContain('work_sample_dark');
  });

  it('narrows 全部 by goal, and by the tasks that are under none', () => {
    const data = workSampleCases.multi(NOW), tasks = tasksOf(data);
    const all = { state: 'open' as const, owner: '', project: '', goal: '' };
    const open = workViewTasks(tasks, 'all', all);
    expect(ids(workViewTasks(tasks, 'all', { ...all, goal: site })).map(short).sort()).toEqual(['hero', 'notes', 'pricing', 'publish', 'signup']);
    expect(ids(workViewTasks(tasks, 'all', { ...all, goal: 'unassigned' })).map(short).sort()).toEqual(['feedback', 'onboarding', 'shifts', 'shifts_job']);
    // In no project, and found by their goal.
    expect(ids(workViewTasks(tasks, 'all', { ...all, goal: reports })).map(short).sort()).toEqual(['reports_ask', 'reports_build']);
    expect(workViewTasks(tasks, 'all', { ...all, goal: site }).length + workViewTasks(tasks, 'all', { ...all, goal: billing }).length
      + workViewTasks(tasks, 'all', { ...all, goal: reports }).length + workViewTasks(tasks, 'all', { ...all, goal: 'unassigned' }).length).toBe(open.length);
    // With the other filters: the tasks of the first goal that are done.
    expect(ids(workViewTasks(tasks, 'all', { ...all, state: 'done', goal: site })).map(short).sort()).toEqual(['pricing_copy', 'pricing_page', 'safari']);
  });
});

describe('§2 the home on the page', () => {
  it('has no menu of views, and one way to 全部, where the tasks can be narrowed by goal', async () => {
    const board = await boardOf();
    expect(board.page).toBe('home');
    const home = render(board);
    expect(home).not.toContain('aria-label="任务视图"');
    expect(home).not.toMatch(/<nav/);
    // Nothing to press is named after one of the four views.
    expect(home).not.toContain('该我动');
    expect(home).not.toMatch(/<button[^>]*>(?:<span>)?(?:该我动|在做|待认领|全部)</);
    // One text entry, and no filter on the home.
    expect(home.match(/<button[^>]*>全部任务/g)).toHaveLength(1);
    expect(home).not.toContain('aria-label="筛选"');
    // Pressing it is going to 全部.
    board.show('all');
    const all = render(board);
    const filters = /<div[^>]*role="group" aria-label="筛选">.*?<\/div>/s.exec(all)![0];
    expect([...filters.matchAll(/<label>([^<]+)<select/g)].map(match => match[1])).toEqual(['状态', '负责人', '项目', '目标']);
    const goal = /<label>目标<select[^>]*>(.*?)<\/select>/s.exec(filters)![1];
    expect([...goal.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)/g)].map(match => [match[1], match[2]]))
      .toEqual([['', '所有目标'], [site, '三月前把新版官网上线'], ['unassigned', '不在目标下的']]);
    // 全部 has no blocks: one list behind its filters, and nothing takes the reader to the home but going back.
    expect(all).not.toMatch(/data-block=|全部任务/);
    expect(all).not.toMatch(/<nav/);
    board.show('home');
    expect(render(board)).toContain('data-block="waiting"');
  });

  it('narrows the list of 全部 when a goal is chosen, says both numbers, and takes the filter off again with the others', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.show('all');
    board.filter = { ...board.filter, goal: billing };
    const html = render(board);
    expect(rows(html).filter(row => row.kind === 'task').map(row => row.title).sort())
      .toEqual(['把发票邮件换成中文模板', '把结算页的税费算法换成新规则', '接入新的短信服务商', '给导出功能补上 CSV 格式', '给订单库加每晚自动备份'].sort());
    expect(said(/<h2 class="[^"]*listTitle[^"]*">(.*?)<\/h2>/s.exec(html)![1])).toBe('全部筛选后 5 个，共 26 个');
    expect(/<option value="goal_sample_billing" selected="">/.test(html)).toBe(true);
    expect(button(html, '清掉筛选')).not.toContain('disabled');
    // Without a goal there is nothing to narrow by, and the filter is not offered.
    const bare = await boardOf(workSampleCases.nogoal);
    bare.show('all');
    expect(render(bare)).not.toContain('<label>目标<select');
  });

  it('puts the blocks in one column in the order 派发框, 等你, 在进行, 最近做完, each title a word and a number', async () => {
    const board = await boardOf(workSampleCases.multi);
    const html = render(board);
    const order = ['aria-label="一句话派任务"', 'data-block="waiting"', 'data-block="flight"', 'data-block="done"'].map(mark => html.indexOf(mark));
    expect(order.every(at => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect([...html.matchAll(/<h2[^>]*class="[^"]*blockTitle[^"]*"[^>]*>(.*?)<\/h2>/gs)].map(match => said(match[1]))).toEqual(['等你 7', '在进行 7']);
    // No icon in a title.
    for (const title of html.matchAll(/<h2[^>]*class="[^"]*blockTitle[^"]*"[^>]*>(.*?)<\/h2>/gs)) expect(title[1]).not.toMatch(/<svg|<img/);
    // 最近做完 is one folded line that counts.
    const done = workBlock(html, 'done');
    // It counts the rows it shows (SPEC-UX2c §2): two goals that are done, and the five tasks that were done under no such goal.
    expect(done).toMatch(/<details[^>]*class="[^"]*"[^>]*><summary>最近做完 7 件<span aria-hidden="true"> ›<\/span><\/summary>/);
    expect(done).not.toMatch(/<details[^>]*\sopen/);
    expect(rows(done).map(row => [row.kind, row.title])).toEqual([
      ['goal', '弄清站内搜索要不要换'], ['goal', '把客服邮箱迁到新域名'],
      ...workHome(board.tasks, board.data).recentDone.map(task => ['task', task.item.title]),
    ]);
    expect(rows(done)).toHaveLength(7);
    expect(workHome(board.tasks, board.data).recentDone.map(task => short(task.item.id))).toEqual(RECENT_DONE);
  });

  it('shows a thing once in 最近做完: the tasks done under a goal that is a row there open under that row, like under a goal of 在进行 (SPEC-UX2c §2)', async () => {
    const board = await boardOf(workSampleCases.multi);
    const host: WorkBoardHost = { openGoal() {} };
    const titleOf = (id: string) => board.data.items.find(row => row.id === `work_sample_${id}`)!.title;
    const under = Object.values(DONE_UNDER).flat().map(titleOf);
    // Folded: the goal is a row, and what was done under it is not.
    const folded = rows(workBlock(render(board, { done: true }, host), 'done'));
    expect(folded.map(row => row.title)).not.toEqual(expect.arrayContaining(under));
    expect(folded.map(row => row.title)).toEqual(['弄清站内搜索要不要换', '把客服邮箱迁到新域名', ...RECENT_DONE.map(titleOf)]);
    // The row is the row a goal has in 在进行: one button that opens it in place, the triangle and 目标 where a task has its state.
    const goal = folded[0].html;
    expect(goal).toMatch(/^<button type="button" class="[^"]*groupMain[^"]*" aria-expanded="false">.*<\/button>$/s);
    expect(goal.match(/<button/g)).toHaveLength(1);
    expect(goal).toMatch(/<span class="[^"]*groupLine[^"]*"><span class="[^"]*fold[^"]*"><svg[^>]*width="12" height="12"[^>]*aria-hidden="true"[^>]*>.*?<\/svg>目标<\/span><span class="[^"]*cardTitle[^"]*">/s);
    expect(goal).toMatch(/<span class="[^"]*progress[^"]*">做完 2\/2<\/span>/);
    // Tag for tag it is the row of a goal of 在进行 that says nothing about waiting: only the words differ.
    const flight = rows(workBlock(render(board, undefined, host), 'flight')).find(row => row.title === '弄清要不要自建报表')!.html;
    const shape = (html: string) => html.replace(/>[^<]+</g, '><');
    expect(shape(goal)).toBe(shape(flight));
    // Open: its two tasks under it, newest first, as rows of the kind a done task has, and then the way to its page.
    const open = rows(workBlock(render(board, { done: true, expanded: [search] }, host), 'done'));
    expect(open[0].html).toContain('aria-expanded="true"');
    expect(open.slice(1, 4).map(row => [row.kind, row.below, row.title])).toEqual([['task', true, '估换一套搜索要多久'], ['task', true, '查搜索慢在哪一步'], ['end', false, '打开目标页']]);
    for (const row of open.slice(1, 3)) expect(row.html, row.title).toMatch(/<span class="[^"]*state[^"]*" data-state="done"/);
    // A goal that is done takes no new task.
    expect(open[3].html).toMatch(/^<button type="button" class="[^"]*link[^"]*">打开目标页<\/button>$/);
    // The other goal stays folded, and the rows after it are where they were.
    expect(open.slice(4).map(row => row.title)).toEqual(['把客服邮箱迁到新域名', ...RECENT_DONE.map(titleOf)]);
    // With every row open, no title is in 最近做完 twice, and every task that was done is there once.
    const all = rows(workBlock(render(board, { done: true, expanded: board.data.goals.map(row => row.id) }, host), 'done')).filter(row => row.kind !== 'end');
    expect(new Set(all.map(row => row.title)).size).toBe(all.length);
    expect(all.filter(row => row.kind === 'task').map(row => row.title).sort()).toEqual(board.tasks.filter(task => task.state === 'done').map(task => task.item.title).sort());
    // What the title counts is the rows it shows folded, whatever is open under them.
    for (const expanded of [[], [search], board.data.goals.map(row => row.id)])
      expect(workBlock(render(board, { done: true, expanded }, host), 'done')).toContain('<summary>最近做完 7 件<');
    // With no page of a goal to open, what opens is the tasks alone.
    expect(rows(workBlock(render(board, { done: true, expanded: [search] }), 'done')).slice(1, 4).map(row => [row.kind, row.title]))
      .toEqual([['task', '估换一套搜索要多久'], ['task', '查搜索慢在哪一步'], ['goal', '把客服邮箱迁到新域名']]);
  });

  it('says on the row of a goal in 最近做完 the first sentence of what came of it (SPEC-D1 §3)', async () => {
    const board = await boardOf(workSampleCases.multi);
    const done = rows(workBlock(render(board, { done: true }), 'done'));
    const goal = done.find(row => row.title === '弄清站内搜索要不要换')!;
    const whole = board.data.goals.find(row => row.id === search)!.conclusion!;
    expect(whole).toBe('不换：搜索慢是因为索引一天才重建一次，改成每小时重建就够了。换一套要三周，还得重做权限，不值。');
    // The word 目标 where a task has its state, the title, how many were done, when, and the sentence under them.
    expect(said(goal.html)).toBe('目标弄清站内搜索要不要换做完 2/22 天前不换：搜索慢是因为索引一天才重建一次，改成每小时重建就够了');
    expect(goal.html).toMatch(/<span class="[^"]*groupNote[^"]*"><span class="[^"]*outcome[^"]*">不换：搜索慢是因为索引一天才重建一次，改成每小时重建就够了<\/span><\/span>/);
    expect(goal.html).not.toContain('换一套要三周');
    // The row opens in place, with a page of the goal to go to or without (SPEC-UX2c §2): the way to that page is at the
    // end of what opens, as under a goal of 在进行, and pressing the row goes nowhere.
    expect(goal.html).toMatch(/^<button type="button" class="[^"]*groupMain[^"]*" aria-expanded="false">.*<\/button>$/s);
    const linked = rows(workBlock(render(board, { done: true }, { openGoal() {} }), 'done')).find(row => row.title === '弄清站内搜索要不要换')!;
    expect(linked.html).toBe(goal.html);
    expect(rows(workBlock(render(board, { done: true }, { openGoal() {} }), 'done')).filter(row => row.kind === 'end')).toEqual([]);
    expect(rows(workBlock(render(board, { done: true, expanded: [search] }, { openGoal() {} }), 'done')).filter(row => row.kind === 'end').map(row => row.title)).toEqual(['打开目标页']);
    expect(rows(workBlock(render(board, { done: true, expanded: [search] }), 'done')).filter(row => row.kind === 'end')).toEqual([]);
    // A goal that is done while a task under it is not over is still a row of 在进行, and is not here.
    const left = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: data.items.map(row => row.id === 'work_sample_search_cost' ? { ...row, closed: undefined } : row) };
    });
    expect(rows(workBlock(render(left, { done: true }), 'done')).map(row => row.title)).not.toContain('弄清站内搜索要不要换');
    expect(rows(workBlock(render(left), 'flight')).map(row => row.title)).toContain('弄清站内搜索要不要换');
  });

  it('lists in 等你 every task that waits for the reader, flat, and ends the line that says why with the goal it counts for', async () => {
    const board = await boardOf(workSampleCases.multi);
    const waiting = workBlock(render(board), 'waiting');
    const list = rows(waiting);
    expect(list.map(row => row.kind)).toEqual(Array(7).fill('task'));
    expect(list.some(row => row.below)).toBe(false);
    expect(list.map(row => row.title)).toEqual(workHome(board.tasks, board.data).waiting.map(task => task.item.title));
    // SPEC-D1 §6.2. The goal is no line of its own: it closes the line that says why, after a dot, as plain words in a span
    // that carries its own colour. 「有一条决定等你 · 把结算服务做稳」.
    for (const [title, why, goal] of [['官网首页首屏改版', '第 2 版成果还有 2 条检查没看', '三月前把新版官网上线'], ['把结算页的税费算法换成新规则', '有一条决定等你', '把结算服务做稳']]) {
      const row = card(waiting, title);
      expect(row, title).toMatch(new RegExp(`<p class="[^"]*why[^"]*" data-yours="true">${why}<span class="[^"]*whyGoal[^"]*"> · ${goal}</span></p>`));
      expect(said(/<p class="[^"]*why[^"]*"[^>]*>.*?<\/p>/s.exec(row)![0]), title).toBe(`${why} · ${goal}`);
      // The row is two lines again: the line of the task, and that one.
      expect(row.match(/<p[\s>]/g), title).toHaveLength(1);
    }
    expect(waiting.match(/<span class="[^"]*whyGoal[^"]*">/g)).toHaveLength(7);
    expect(waiting).not.toContain('属于：');
    expect(waiting).not.toMatch(/<p class="[^"]*origin[^"]*">/);
    // The words of the goal are not the reader's move: they are in the colour of the rest, and not in bold.
    const scss = readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8');
    expect(scss).toMatch(/\.whyGoal \{\s*color: var\(--secondary\);\s*font-weight: 400;\s*\}/);
    // Where the task is done is still the word on the row, where it was.
    expect(card(waiting, '把结算页的税费算法换成新规则')).toMatch(/<button type="button" class="[^"]*address[^"]*"[^>]*>结算服务<\/button><button[^>]*aria-label="负责人：/);
    // A task under no goal says no goal.
    const plain = workBlock(render(await boardOf(workSampleCases.nogoal)), 'waiting');
    expect(rows(plain)).toHaveLength(7);
    expect(plain).not.toMatch(/属于：|whyGoal/);
  });

  it('shows a task once on the home with every row open, but for a task that waits while a task below it is under way (SPEC-D1 §6.1)', async () => {
    // Every goal, and every task with tasks below it, is opened. A row is told by its title, and a title is one task.
    const seen = (board: WorkBoardModel) => {
      const html = render(board, { expanded: [...board.data.goals, ...board.data.items].map(row => row.id) });
      const titles = board.tasks.map(task => task.item.title);
      expect(new Set(titles).size).toBe(titles.length);
      const listed = [...rows(workBlock(html, 'waiting')), ...rows(workBlock(html, 'flight'))].filter(row => row.kind === 'task')
        .map(row => board.tasks.find(task => task.item.title === row.title)!.item.id);
      return Object.fromEntries(board.tasks.map(task => [task.item.id, listed.filter(id => id === task.item.id).length]));
    };
    for (const sampleOf of [workSample, workSampleCases.nogoal, workSampleCases.multi]) {
      const board = await boardOf(sampleOf), counts = seen(board);
      expect(Math.max(...Object.values(counts))).toBe(1);
      // Every task that is not over is there, and the ones that are over are not.
      for (const task of board.tasks) expect(counts[task.item.id], task.item.title).toBe(task.state === 'done' || task.state === 'cancelled' ? 0 : 1);
    }
    // The one exception. A task that waits for the reader is in 等你; a task below it that is under way has no row but under
    // the row of the task above it, in 在进行. So the task above is on the home twice, and nothing else is.
    const board = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: data.items.map(item => item.id === 'work_sample_shifts' ? { ...item, waiting: { kind: 'human_decision' as const, since: now } } : item) };
    });
    const counts = seen(board);
    expect(Object.entries(counts).filter(([, count]) => count > 1)).toEqual([['work_sample_shifts', 2]]);
    expect(counts.work_sample_shifts_job).toBe(1);
  });

  it('opens a goal whose every task left waits for the reader onto no list: its row says how many wait, above', async () => {
    const sample = workSample(NOW);
    const board = await boardOf(() => ({ ...sample, items: sample.items.filter(row => ['work_sample_hero', 'work_sample_notes'].includes(row.id)), events: [], decisions: [] }));
    for (const expanded of [[], [site]]) {
      const flight = workBlock(render(board, { expanded }, { openGoal() {} }), 'flight');
      const list = rows(flight);
      expect(list.filter(row => row.kind === 'task' || row.kind === 'segment')).toEqual([]);
      expect(said(list[0].html)).toBe('目标三月前把新版官网上线做完 0/2最后动作 25 分钟前新访客能在首页看懂产品并完成注册。· 2 件等你（在上面）');
      // One list with the row of the goal in it, and no second, empty one under it.
      expect(flight.match(/<ul/g)).toHaveLength(1);
      expect(flight).not.toMatch(/<ul[^>]*><\/ul>/);
    }
    // A task below a task that waits is counted on the row of the task above it, and is not listed under it either.
    const multi = workSampleCases.multi(NOW);
    const below = await boardOf(() => ({ ...multi, items: [...multi.items, { ...multi.items.find(row => row.id === 'work_sample_backup')!, id: 'work_sample_shifts_check', title: '核对排班结果', projectId: 'proj_sample_tools', goalId: '', parentId: 'work_sample_shifts' }] }));
    const list = rows(workBlock(render(below, { expanded: ['work_sample_shifts'] }), 'flight'));
    const at = list.findIndex(row => row.title === '给值班表加自动排班');
    expect(list[at].html).toContain('含 3 件子任务，还有 2 件没完，1 件等你（在上面）');
    expect(list.slice(at + 1, at + 3).map(row => [row.title, row.below])).toEqual([['每周一早上自动跑一次排班', true], ['弄清要不要自建报表', false]]);
    expect(rows(workBlock(render(below), 'waiting')).map(row => row.title)).toContain('核对排班结果');
  });

  it('says 「现在没有等你的事。」 in one light line when nothing waits, and draws no empty block', async () => {
    const sample = workSample(NOW);
    // The one task is under no goal, and there is no goal: an open goal would be a row of 在进行 by itself (SPEC-UX2c §1).
    const one = (id: string) => () => ({ ...sample, items: sample.items.filter(row => row.id === id), goals: [], events: [], decisions: [] });
    // One task that is being done: nothing waits for the reader.
    const quiet = render(await boardOf(one('work_sample_csv')));
    expect(quiet).toMatch(/<p class="[^"]*quiet[^"]*" role="status">现在没有等你的事。<\/p>/);
    expect(quiet).not.toContain('data-block="waiting"');
    expect(quiet.indexOf('aria-label="一句话派任务"')).toBeLessThan(quiet.indexOf('现在没有等你的事。'));
    expect(quiet.indexOf('现在没有等你的事。')).toBeLessThan(quiet.indexOf('data-block="flight"'));
    expect(rows(workBlock(quiet, 'flight')).map(row => [row.kind, row.title])).toEqual([['task', '给导出功能补上 CSV 格式']]);
    expect(quiet).not.toContain('data-block="done"');
    // One task that waits, in a project under no goal: nothing is under way, and 在进行 is not drawn with nothing in it.
    const waiting = render(await boardOf(one('work_sample_tax')));
    expect(waiting).toContain('data-block="waiting"');
    expect(waiting).not.toContain('现在没有等你的事。');
    expect(waiting).not.toContain('data-block="flight"');
    // With the goal of the sample there, which no task of these is under, 在进行 is drawn for the goal alone.
    const withGoal = render(await boardOf(() => ({ ...one('work_sample_tax')(), goals: sample.goals })));
    expect(rows(workBlock(withGoal, 'flight')).map(row => [row.kind, row.title])).toEqual([['goal', '三月前把新版官网上线']]);
  });

  it('makes a goal with no task yet a row that says so, and opens it onto the way to add the first one and the way to its page (SPEC-UX2c §1)', async () => {
    const board = await boardOf(workSampleCases.multi);
    const host: WorkBoardHost = { openGoal() {} };
    const flight = (initial?: WorkBoardInitial, with_ = host) => rows(workBlock(render(board, initial, with_), 'flight'));
    const at = flight().findIndex(row => row.title === '弄清客服要不要上自动回复');
    expect(flight()[at].kind).toBe('goal');
    // What the goal is for, then why the row is there. It counts nothing: there is no 做完 0/0. Its time is when the goal was written.
    expect(said(flight()[at].html)).toBe('目标弄清客服要不要上自动回复最后动作 2 小时前知道哪几类问题能自动回，上不上有个说法。· 还没有任务，点开加第一件');
    expect(flight()[at].html).toMatch(/<span class="[^"]*groupNote[^"]*"><span class="[^"]*outcome[^"]*">知道哪几类问题能自动回，上不上有个说法。<\/span><span>· 还没有任务，点开加第一件<\/span><\/span>/);
    expect(flight()[at].html).not.toMatch(/progress|做完/);
    expect(flight()[at].html).toMatch(/^<button type="button"[^>]*aria-expanded="false"[^>]*>.*<\/button>$/s);
    // Open, there is no task under it and no list for one: the two things to do, and then the next row.
    const open = flight({ expanded: [replies] });
    expect(open[at].html).toContain('aria-expanded="true"');
    expect(open[at + 1].kind).toBe('end');
    expect(open[at + 1].html).toMatch(/^<button type="button" class="[^"]*link[^"]*">在这件事下加一项<\/button><button type="button" class="[^"]*link[^"]*">打开目标页<\/button>$/);
    expect(open[at + 2]).toMatchObject({ kind: 'task', below: false, title: '整理新人入职要办的事' });
    expect(open).toHaveLength(flight().length + 1);
    // With no page of a goal to open, the one thing left is to add the first task.
    expect(flight({ expanded: [replies] }, {})[at + 1].html).toMatch(/^<button type="button" class="[^"]*link[^"]*">在这件事下加一项<\/button>$/);
    // A goal with no outcome written says the one thing.
    const bare = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, goals: data.goals.map(goal => goal.id === replies ? { ...goal, outcome: '' } : goal) };
    });
    expect(said(rows(workBlock(render(bare), 'flight'))[at].html)).toBe('目标弄清客服要不要上自动回复最后动作 2 小时前还没有任务，点开加第一件');
    // The first task sent from the row is under the goal, and the row then counts and lists it like any other.
    const id = await board.dispatch({ ...workDraftFromSentence('翻最近一百封客服邮件，按问题分类', board.data), goalId: replies });
    const sent = flight({ expanded: [replies] });
    const now = sent.findIndex(row => row.title === '弄清客服要不要上自动回复');
    expect(said(sent[now].html)).toBe('目标弄清客服要不要上自动回复做完 0/1最后动作 刚刚知道哪几类问题能自动回，上不上有个说法。');
    expect(sent[now + 1]).toMatchObject({ kind: 'task', below: true, title: '翻最近一百封客服邮件，按问题分类' });
    expect(board.data.items.find(row => row.id === id)!.goalId).toBe(replies);
  });

  it('says on a goal whose tasks are all over, and that is not marked done, that a conclusion is what it waits for (SPEC-UX2c §1)', async () => {
    // The goal of the sample that is done, marked 在做 again: its two tasks are done.
    const board = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, goals: data.goals.map(goal => goal.id === 'goal_sample_support' ? { ...goal, status: 'active' as const, conclusion: undefined } : goal) };
    });
    const host: WorkBoardHost = { openGoal() {} };
    const list = rows(workBlock(render(board, { expanded: ['goal_sample_support'] }, host), 'flight'));
    const at = list.findIndex(row => row.title === '把客服邮箱迁到新域名');
    // It counts what was done, and says what to do about the goal itself. Its last action is the last one on a task under it.
    expect(said(list[at].html)).toBe('目标把客服邮箱迁到新域名做完 2/2最后动作 6 天前客户发到旧地址的信一封不丢。· 下面的事都结束了，写个结论就能标记完成');
    // Open, it lists none of the tasks that are over: the way to add one, and the way to its page, where it is marked done.
    expect(list[at + 1].kind).toBe('end');
    expect(list[at + 1].html).toMatch(/^<button type="button" class="[^"]*link[^"]*">在这件事下加一项<\/button><button type="button" class="[^"]*link[^"]*">打开目标页<\/button>$/);
    expect(list.slice(at + 1).filter(row => row.below)).toEqual([]);
    // It is not in 最近做完, and its tasks are rows of their own there.
    const done = rows(workBlock(render(board, { done: true }, host), 'done'));
    expect(done.map(row => row.title)).not.toContain('把客服邮箱迁到新域名');
    expect(done.map(row => row.title)).toEqual(expect.arrayContaining(['把回信的签名换成新域名', '旧地址的来信自动转到新地址']));
    // A goal whose only task was cancelled has nothing under it that counts, and says the same.
    const dropped = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: [...data.items, { ...data.items.find(item => item.id === 'work_sample_dark')!, id: 'work_dropped', title: '先问一圈客服', goalId: replies }] };
    });
    expect(said(rows(workBlock(render(dropped), 'flight')).find(row => row.title === '弄清客服要不要上自动回复')!.html))
      .toBe('目标弄清客服要不要上自动回复最后动作 4 天前知道哪几类问题能自动回，上不上有个说法。· 下面的事都结束了，写个结论就能标记完成');
  });

  it('makes a goal one row of 在进行: title, outcome, how far along, how many wait, last action, and no link', async () => {
    const board = await boardOf(workSampleCases.multi);
    const flight = workBlock(render(board), 'flight');
    // Folded, the list is seven rows: four goals and three tasks, newest action first, in one list.
    expect(rows(flight).map(row => [row.kind, row.title])).toEqual([
      ['goal', '把结算服务做稳'], ['goal', '三月前把新版官网上线'], ['task', '给值班表加自动排班'], ['goal', '弄清要不要自建报表'],
      ['task', '整理上季度的客户反馈'], ['goal', '弄清客服要不要上自动回复'], ['task', '整理新人入职要办的事'],
    ]);
    expect(flight.match(/<ul/g)).toHaveLength(1);
    const goal = rows(flight)[1].html;
    expect(said(goal)).toBe('目标三月前把新版官网上线做完 3/8最后动作 12 分钟前新访客能在首页看懂产品并完成注册。· 4 件等你（在上面）');
    // SPEC-D1 §6.3. Where a task has the word of its state, the row of a goal says 目标: behind the triangle, which stays
    // first, in the same column and size as a state word, in the colour of what is beside the point. No icon, no fill.
    expect(goal).toMatch(/<span class="[^"]*groupLine[^"]*"><span class="[^"]*fold[^"]*"><svg[^>]*>.*?<\/svg>目标<\/span><span class="[^"]*cardTitle[^"]*">/s);
    const scss = readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8');
    const rule = (name: string) => new RegExp(`\\n\\.${name} \\{\\n(.*?)\\n\\}`, 's').exec(scss)![1];
    for (const line of ['min-width: 86px;', 'font-size: 13px;', 'font-weight: 600;', 'gap: 6px;']) {
      expect(rule('fold'), line).toContain(line);
      expect(rule('state'), line).toContain(line);
    }
    expect(rule('fold')).toContain('color: var(--secondary);');
    expect(rule('fold')).not.toMatch(/background|border|board-you/);
    // The whole row is one button that opens it in place. It goes nowhere.
    expect(goal).toMatch(/^<button type="button"[^>]*aria-expanded="false"[^>]*>.*<\/button>$/s);
    expect(goal.match(/<button/g)).toHaveLength(1);
    expect(goal).not.toMatch(/<a\s|href=/);
    // The triangle is the one mark on it, 12px, and not read out.
    expect(goal.match(/<svg/g)).toHaveLength(1);
    expect(goal).toMatch(/<svg[^>]*width="12" height="12"[^>]*aria-hidden="true"/);
    // A goal nothing of which waits says nothing about waiting.
    const calm = { ...workSampleCases.multi(NOW) };
    calm.items = calm.items.filter(row => !['work_sample_tax', 'work_sample_mail', 'work_sample_backup'].includes(row.id));
    expect(said(rows(workBlock(render(await boardOf(() => calm)), 'flight'))[0].html)).toBe('目标把结算服务做稳做完 0/2最后动作 6 分钟前月底结账那几天不出错，出了错能当天恢复。');
  });

  it('opens a goal in place: its tasks that are under way, as rows of the same kind, and at the end the way to add one and the way to its page', async () => {
    const board = await boardOf(workSampleCases.multi);
    const opened = (host: WorkBoardHost = {}, goal = site) => rows(workBlock(render(board, { expanded: [goal] }, host), 'flight'));
    // The second goal: two of its five tasks do not wait for the reader. The three that do are in 等你, and are not listed again (SPEC-D1 §6.1).
    const settled = opened({}, billing);
    expect(settled[0]).toMatchObject({ kind: 'goal', title: '把结算服务做稳' });
    expect(settled.slice(1, 3).map(row => [row.kind, row.below, row.title])).toEqual([['task', true, '接入新的短信服务商'], ['task', true, '给导出功能补上 CSV 格式']]);
    // What opened ends with the one thing to do under it (SPEC-D1 §3), and the next row is the next goal.
    expect(settled[3]).toMatchObject({ kind: 'end', title: '在这件事下加一项' });
    expect(settled[4]).toMatchObject({ kind: 'goal', title: '三月前把新版官网上线' });
    const list = opened();
    const at = list.findIndex(row => row.kind === 'goal' && row.title === '三月前把新版官网上线');
    expect(list[at].html).toContain('aria-expanded="true"');
    // Four of the five tasks left under the first goal wait for the reader: one is listed.
    const under = list.slice(at + 1, at + 2);
    expect(under.map(row => [row.kind, row.below])).toEqual([['task', true]]);
    expect(under.map(row => row.title)).toEqual(['注册页换成新版表单']);
    expect(list.map(row => row.title)).not.toEqual(expect.arrayContaining(['官网首页首屏改版', '定价页换成新版三档价格', '把新版定价页发布到线上', '写三月版本的发布说明']));
    // They are the rows a task has everywhere: state, title, owner, why.
    for (const row of under) {
      expect(row.html, row.title).toMatch(/<span class="[^"]*state[^"]*" data-state="/);
      expect(row.html, row.title).toMatch(/aria-label="负责人：[^"]+。点开交接"/);
      expect(row.html, row.title).toMatch(/<p class="[^"]*why[^"]*"/);
      // Under its goal a task does not say again which goal it counts for.
      expect(row.html, row.title).not.toContain('属于：');
    }
    // What is done or cancelled under the goal is counted on its row and not listed.
    expect(list.map(row => row.title)).not.toEqual(expect.arrayContaining(['修复登录页在 Safari 下的白屏', '给旧版后台加深色模式', '写定价页三档的文案']));
    // One project under this goal: no line that names it between the rows.
    expect(list.filter(row => row.kind === 'segment')).toEqual([]);
    // The other goals stay folded, and the rows after it are where they were.
    expect(list.slice(at + 3).map(row => row.title)).toEqual(['给值班表加自动排班', '弄清要不要自建报表', '整理上季度的客户反馈', '弄清客服要不要上自动回复', '整理新人入职要办的事']);
    // What opened ends with text actions. 「在这件事下加一项」 is always there under a goal that is open (SPEC-D1 §3); the
    // way to the page of the goal is next to it where there is such a page to open.
    expect(list.filter(row => row.kind === 'end')).toHaveLength(1);
    expect(list[at + 2].html).toMatch(/^<button type="button" class="[^"]*link[^"]*">在这件事下加一项<\/button>$/);
    const withPage = opened({ openGoal() {} });
    expect(withPage[at + 2].kind).toBe('end');
    expect(withPage[at + 2].html).toMatch(/^<button type="button" class="[^"]*link[^"]*">在这件事下加一项<\/button><button type="button" class="[^"]*link[^"]*">打开目标页<\/button>$/);
    expect(withPage.filter(row => row.kind === 'end')).toHaveLength(1);
    // A goal that is done takes no new task: while a task under it is not over it is still a row, and opens without that action.
    const late = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: data.items.map(row => row.id === 'work_sample_search_cost' ? { ...row, closed: undefined } : row) };
    });
    expect(rows(workBlock(render(late, { expanded: [search] }), 'flight')).filter(row => row.kind === 'end')).toEqual([]);
    expect(rows(workBlock(render(late, { expanded: [search] }, { openGoal() {} }), 'flight')).filter(row => row.kind === 'end').map(row => row.title)).toEqual(['打开目标页']);
  });

  it('adds a task under a goal from its row: the box says which goal, sends the task under it with no project, and forgets the goal (SPEC-D1 §3)', async () => {
    const board = await boardOf(workSampleCases.multi);
    const form = (html: string) => /<form[^>]*aria-label="一句话派任务".*?<\/form>/s.exec(html)![0];
    // The box itself offers no goal to pick: nothing in it names one until the action on a row was pressed.
    expect(form(render(board))).not.toMatch(/<select|目标/);
    const under = form(render(board, { under: reports, expanded: [reports] }));
    expect(under).toMatch(/^<form[^>]*><p class="[^"]*dispatchUnder[^"]*">加在目标「弄清要不要自建报表」下面。<button type="button" class="[^"]*link[^"]*">不加在它下面<\/button><\/p><input/);
    expect(under).not.toMatch(/<select/);
    // A goal that is done, or that is gone, is not sent under.
    expect(form(render(board, { under: search }))).not.toContain('加在目标');
    expect(form(render(board, { under: 'goal_gone' }))).not.toContain('加在目标');
    // The task that is sent is under the goal and in no project: a goal asks for none.
    const id = await board.dispatch({ ...workDraftFromSentence('问财务每月对账要哪几张表，阿青来做，三张表的名字都有就算完', board.data), goalId: reports });
    const sent = board.data.items.find(row => row.id === id)!;
    expect(sent).toMatchObject({ goalId: reports, projectId: '', title: '问财务每月对账要哪几张表' });
    expect(board.tasks.find(task => task.item.id === id)!.goal?.id).toBe(reports);
    expect(workHome(board.tasks, board.data).inFlight.find(row => rowId(row) === reports)).toMatchObject({ total: 4, done: 1 });
    // Sent from the box alone it is under no goal.
    const plain = await board.dispatch(workDraftFromSentence('整理一下上周的会议记录', board.data));
    expect(board.data.items.find(row => row.id === plain)!.goalId).toBe('');
    // The source: the row asks, the board keeps which goal, the box takes it and gives it up once the task is sent.
    expect(readFileSync('desktop/renderer/app/components/work-home.tsx', 'utf8')).toContain("{onAdd && row.goal.status === 'active' && <button type=\"button\" className={styles.link} onClick={() => onAdd(row.goal.id)}>在这件事下加一项</button>}");
    const page = readFileSync('desktop/renderer/app/components/work-board.tsx', 'utf8');
    expect(page).toContain("const underGoal = data.goals.find(goal => goal.id === under && goal.status === 'active');");
    expect(page).toContain("goal={underGoal} onDropGoal={() => setUnder('')}");
    expect(page).toContain('onAdd={setUnder}');
    const box = readFileSync('desktop/renderer/app/components/work-dispatch.tsx', 'utf8');
    expect(box).toContain('const draft = { ...workDraftFromSentence(sentence, data, projectId), ...(goal ? { goalId: goal.id } : {}) };');
    expect(box).toMatch(/setSentence\(''\);\s*onDropGoal\?\.\(\);/);
  });

  it('asks the task service for a task under the goal, and says nothing of a goal when there is none (SPEC-D1 §2)', async () => {
    const sample = workSampleCases.multi(NOW);
    const { board, calls } = await liveBoard({ items: sample.items, projects: sample.projects, goals: sample.goals });
    const draft = workDraftFromSentence('问财务每月对账要哪几张表', board.data);
    calls.length = 0;
    await board.dispatch({ ...draft, goalId: reports });
    const sent = calls.find(call => call.method === 'POST' && call.path === 'work/items')!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ title: '问财务每月对账要哪几张表', projectId: '', goalId: reports });
    calls.length = 0;
    await board.dispatch(draft);
    // No `goalId` at all: the task service then gives the task the goal of its directory, or none.
    expect(calls.find(call => call.method === 'POST' && call.path === 'work/items')!.body).not.toHaveProperty('goalId');
  });

  it('sorts the tasks of an open goal under the project each is done in, when they are done in more than one', async () => {
    // The tasks of the tools project go under the first goal too: that goal now has tasks in two projects.
    const board = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: data.items.map(item => item.projectId === 'proj_sample_tools' ? { ...item, goalId: site } : item) };
    });
    const list = rows(workBlock(render(board, { expanded: [site] }), 'flight'));
    const at = list.findIndex(row => row.kind === 'goal' && row.title === '三月前把新版官网上线');
    const end = list.findIndex((row, index) => index > at && !row.below && row.kind !== 'segment');
    const under = list.slice(at + 1, end < 0 ? undefined : end);
    const segments = under.filter(row => row.kind === 'segment');
    expect(segments.map(row => row.title).sort()).toEqual(['内部工具', '官网改版']);
    // Every task follows the name of its own project.
    let project = '';
    for (const row of under) {
      if (row.kind === 'segment') { project = row.title; continue; }
      expect(board.tasks.find(task => task.item.title === row.title)!.project!.name, row.title).toBe(project);
      // The name is said once over the rows, and not again on each of them.
      expect(row.html, row.title).not.toMatch(/点开看这个项目的任务/);
    }
    // The three that do not wait for the reader: one in the first project, and a task with the one below it in the second.
    expect(under.filter(row => row.kind === 'task').map(row => row.title).sort()).toEqual(['注册页换成新版表单', '给值班表加自动排班', '每周一早上自动跑一次排班'].sort());
    // The name is the way to the tasks of that project.
    for (const segment of segments) expect(segment.html).toMatch(/^<button type="button"[^>]*title="\/Users\/you\/Projects\/[^"]+"[^>]*>[^<]+<\/button>$/);
  });

  it('says 「含 2 件子任务」 on a task with tasks below it, and opens them in place like a goal', async () => {
    const board = await boardOf(workSampleCases.multi);
    const folded = rows(workBlock(render(board), 'flight'));
    const top = folded.find(row => row.title === '给值班表加自动排班')!;
    expect(top.html).toMatch(/<button type="button"[^>]*aria-expanded="false"[^>]*><svg[^>]*width="12" height="12"[^>]*>.*?<\/svg>含 2 件子任务，还有 1 件没完<\/button>/s);
    expect(folded.map(row => row.title)).not.toEqual(expect.arrayContaining(['每周一早上自动跑一次排班', '把排班规则写成配置']));
    const list = rows(workBlock(render(board, { expanded: ['work_sample_shifts'] }), 'flight'));
    const at = list.findIndex(row => row.title === '给值班表加自动排班');
    expect(list[at].html).toContain('aria-expanded="true"');
    // The one that is not over is listed under it; the one that is done is counted and not listed.
    expect(list[at + 1]).toMatchObject({ kind: 'task', below: true, title: '每周一早上自动跑一次排班' });
    expect(list[at + 2]).toMatchObject({ below: false, title: '弄清要不要自建报表' });
    // A task with nothing below it has no such line.
    expect(folded.find(row => row.title === '整理上季度的客户反馈')!.html).not.toContain('子任务');
  });

  it('puts the project on a row as one small word that leads to 全部 narrowed to it, and never asks for one', async () => {
    const board = await boardOf(workSampleCases.multi);
    const html = render(board);
    const tax = card(workBlock(html, 'waiting'), '把结算页的税费算法换成新规则');
    expect(tax).toMatch(/<button type="button" class="[^"]*address[^"]*" title="\/Users\/you\/Projects\/billing" aria-label="在「结算服务」里做。点开看这个项目的任务">结算服务<\/button>/);
    // A task in no project has no such word, and nothing on the home asks for a project or a goal before sending.
    expect(card(workBlock(html, 'flight'), '整理上季度的客户反馈')).not.toMatch(/class="[^"]*address/);
    const form = /<form[^>]*aria-label="一句话派任务".*?<\/form>/s.exec(html)![0];
    expect(form).not.toMatch(/<select|项目|目标/);
    // Pressing the word is `showProject`: 全部, with that project chosen and nothing else narrowed.
    board.showProject('proj_sample_billing');
    expect(board.page).toBe('all');
    expect(board.filter).toEqual({ state: 'open', owner: '', project: 'proj_sample_billing', goal: '' });
    const all = render(board);
    expect(rows(all).filter(row => row.kind === 'task')).toHaveLength(5);
    // There the word would only say again what the filter says.
    expect(all).not.toMatch(/class="[^"]*address/);
    board.filter = { ...board.filter, project: '' };
    expect(render(board)).toMatch(/class="[^"]*address/);
  });
});

describe('§3 before anything was sent', () => {
  it('shows the title, the box with a sentence to copy from, one line on what it is taken apart into, and the way to the samples', async () => {
    const { board } = await liveBoard({});
    expect(board.mode).toBe('live');
    const html = render(board);
    expect(said(/<h2[^>]*>(.*?)<\/h2>/s.exec(html)![1])).toBe('交给 Being 做一件事');
    expect(html.match(/<h2/g)).toHaveLength(1);
    expect(html).toContain('placeholder="把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完"');
    expect(html).toContain('<p>这句话会被拆成三样：谁来做、怎么算做完、在哪个目录里做。缺的可以之后补。</p>');
    expect(button(html, '先看看样例')).not.toContain('disabled');
    // Nothing else: no block, no list, no way to 全部, and nothing that says to make a goal or add a project first.
    expect(html).not.toMatch(/data-block=|<ul|<details|全部任务|目标|项目|现在没有等你的事/);
    expect(html.match(/<button/g)).toHaveLength(2);
    // The link shows the samples.
    board.showSample();
    expect(board.mode).toBe('sample');
    expect(render(board)).toContain('data-block="waiting"');
  });

  it('reads the sentence in the box the way it says it will: who, what, and what counts as done', async () => {
    const data = workSample(NOW);
    const draft = workDraftFromSentence('把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完', data);
    expect(draft).toMatchObject({ title: '把发票邮件换成中文模板', owner: { kind: 'executor', id: 'codex' }, criteria: ['标题正文都是中文'] });
    expect(workDraftMissing(draft)).toEqual(['workdir']);
    // Who does it, said in a clause of its own after the task, in the ways a person says it.
    for (const [sentence, who] of [['把首页的图换掉，让 Claude 来做', 'claude'], ['把首页的图换掉，交给 codex 做，三张都换了才算完', 'codex'], ['把首页的图换掉, DeepSeek 负责', 'deepseek']] as const)
      expect(workDraftFromSentence(sentence, data), sentence).toMatchObject({ title: '把首页的图换掉', owner: { id: who } });
    expect(workDraftFromSentence('整理会议记录，我来做', data)).toMatchObject({ title: '整理会议记录', owner: { kind: 'human' } });
    // A name at the start still wins, and a name inside the task is part of the task.
    expect(workDraftFromSentence('让 Claude 把首页的图换掉，Codex 来做', data)).toMatchObject({ owner: { id: 'claude' } });
    expect(workDraftFromSentence('把 Codex 来做的那份报告重写一遍', data)).toMatchObject({ title: '把 Codex 来做的那份报告重写一遍', owner: undefined });
    expect(workDraftFromSentence('整理一下上周的会议记录', data).owner).toBeUndefined();
  });

  it('keeps the plain home once there is a goal and no task, and keeps the way to 全部 while a project has settings there', async () => {
    const sample = workSample(NOW);
    // A project and no task: still the zero state, and 全部 is reachable because the settings of the project are there.
    const withProject = render((await liveBoard({ projects: sample.projects })).board);
    expect(withProject).toContain('交给 Being 做一件事');
    expect(withProject.match(/<button[^>]*>全部任务/g)).toHaveLength(1);
    // A goal and no task: the home with its blocks. Nothing waits and nothing was done; the goal is the one row of
    // 在进行, and says that it has no task yet (SPEC-UX2c §1: a goal a Being just made is found here, and added to).
    const withGoal = render((await liveBoard({ goals: sample.goals })).board);
    expect(withGoal).not.toContain('交给 Being 做一件事');
    expect(withGoal).toContain('现在没有等你的事。');
    expect([...withGoal.matchAll(/data-block="([^"]*)"/g)].map(match => match[1])).toEqual(['flight']);
    expect(said(/<h2[^>]*class="[^"]*blockTitle[^"]*"[^>]*>(.*?)<\/h2>/s.exec(withGoal)![1])).toBe('在进行 1');
    const row = rows(workBlock(withGoal, 'flight'));
    expect(row.map(entry => [entry.kind, entry.title])).toEqual([['goal', '三月前把新版官网上线']]);
    expect(said(row[0].html)).toBe('目标三月前把新版官网上线最后动作 20 天前新访客能在首页看懂产品并完成注册。· 还没有任务，点开加第一件');
    // Open, it ends with the way to add the first task; the way to its page is there where the page can be opened.
    expect(rows(workBlock(render((await liveBoard({ goals: sample.goals })).board, { expanded: [site] }, { openGoal() {} }), 'flight')).map(entry => [entry.kind, said(entry.html)]))
      .toEqual([['goal', said(row[0].html)], ['end', '在这件事下加一项打开目标页']]);
    expect(withGoal.match(/<button[^>]*>全部任务/g)).toHaveLength(1);
  });

  it('goes from the zero state to the home on the first task, and marks the row of the task that was sent', async () => {
    const board = await boardOf(workSampleCases.empty);
    expect(render(board)).toContain('交给 Being 做一件事');
    const id = await board.dispatch(workDraftFromSentence('把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完', board.data));
    expect(id).toBeTruthy();
    // The component marks the task it just sent for two seconds; `fresh` is that mark, given from outside.
    const html = render(board, { fresh: id });
    expect(html).not.toContain('交给 Being 做一件事');
    const list = [...rows(workBlock(html, 'waiting')), ...rows(workBlock(html, 'flight'))];
    expect(list.filter(row => row.fresh).map(row => row.title)).toEqual(['把发票邮件换成中文模板']);
    expect(rows(render(board)).some(row => row.fresh)).toBe(false);
    // A task nobody was named for is a row of 在进行, under the word 待认领, and that is the row marked.
    const bare = await boardOf(workSampleCases.empty);
    const bareId = await bare.dispatch(workDraftFromSentence('整理一下上周的会议记录', bare.data));
    const flight = rows(workBlock(render(bare, { fresh: bareId }), 'flight'));
    expect(flight).toMatchObject([{ kind: 'task', fresh: true, title: '整理一下上周的会议记录' }]);
    expect(flight[0].html).toContain('aria-label="负责人：待认领。点开交接"');
    // Sent into a goal that is folded, the mark is on the row of the goal.
    const multi = await boardOf(workSampleCases.multi);
    const marked = rows(workBlock(render(multi, { fresh: 'work_sample_signup' }), 'flight')).filter(row => row.fresh);
    expect(marked.map(row => [row.kind, row.title])).toEqual([['goal', '三月前把新版官网上线']]);
    const open = rows(workBlock(render(multi, { fresh: 'work_sample_signup', expanded: [site] }), 'flight')).filter(row => row.fresh);
    expect(open.map(row => [row.kind, row.title])).toEqual([['task', '注册页换成新版表单']]);
    // The mark lasts two seconds and is an animation of the row, nothing that moves the page.
    const source = readFileSync('desktop/renderer/app/components/work-board.tsx', 'utf8');
    expect(source).toMatch(/setTimeout\(\(\) => setFresh\(''\), 2000\)/);
    expect(readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8')).toMatch(/\.fresh \{\s*animation: fresh 2s ease-out;/);
  });
});

describe('§3 putting a task under a goal, from the task (SPEC-D1 §3)', () => {
  // SPEC-UX2c §3: the thing is called 目标 everywhere a reader sees it, and the entry on a task that has one is 「换目标…」.
  const action = '归到一个目标…', change = '换目标…';
  const facts = (html: string) => /<div class="[^"]*detailFacts[^"]*">.*?<\/div>/s.exec(html)![0];
  const panelOf = (html: string, title: string) => new RegExp(`<form[^>]*role="dialog" aria-label="把「${title}」归到一个目标".*?</form>`, 's').exec(html)![0];
  const options = (panel: string) => [...panel.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)/g)].map(match => [match[1], match[2]]);

  it('offers it among the facts of every task, in a project or in none, and says 换 on one that is under a goal', async () => {
    const board = await boardOf();
    // In a project, under no goal.
    board.open('work_sample_backup');
    expect(facts(render(board))).toMatch(new RegExp(`<button type="button" class="[^"]*link[^"]*" aria-expanded="false">${action}</button>`));
    // Under a goal already: the same panel, to change it or to take the task out.
    board.open('work_sample_hero');
    expect(render(board)).not.toContain(action);
    expect(facts(render(board))).toMatch(new RegExp(`<button type="button" class="[^"]*link[^"]*" aria-expanded="false">${change}</button>`));
    // In no project: a task needs none to be under a goal.
    board.open('work_sample_feedback');
    expect(board.task!.project).toBeUndefined();
    expect(facts(render(board))).toMatch(new RegExp(`<button type="button" class="[^"]*link[^"]*" aria-expanded="false">${action}</button>`));
    // With no goal to choose and no way to make one here, the action would lead nowhere and is not offered.
    const bare = await boardOf(workSampleCases.nogoal);
    bare.open('work_sample_backup');
    expect(render(bare)).not.toContain(action);
    expect(render(bare, undefined, { newGoal() {} })).toContain(action);
  });

  it('offers the goals that are open and 「不属于任何目标」, says the project stays, and writes the goal on the task and the open tasks below it', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.open('work_sample_shifts');
    const html = render(board, { detail: 'goal' });
    const panel = panelOf(html, '给值班表加自动排班');
    expect(panel).toContain('目标说的是为什么做这个任务，和它在哪个项目里做没有关系：项目不动。它下面没结束的子任务会跟着一起改。');
    // The two goals that are done are not offered: nothing more goes under them. The one with no task yet is.
    expect(options(panel)).toEqual([[site, '三月前把新版官网上线'], [billing, '把结算服务做稳'], [reports, '弄清要不要自建报表'], [replies, '弄清客服要不要上自动回复'], ['', '不属于任何目标']]);
    expect(button(panel, '归进去')).not.toContain('disabled');
    expect(panel).not.toMatch(/<button[^>]*>新建目标/);
    expect(button(panelOf(render(board, { detail: 'goal' }, { newGoal() {} }), '给值班表加自动排班'), '新建目标')).not.toContain('disabled');
    expect(facts(html)).toContain('aria-expanded="true"');

    expect(board.task!.goal).toBeUndefined();
    expect(await board.setGoal(board.task!, billing)).toBe(true);
    expect(board.task!.goal?.id).toBe(billing);
    // The task below it that is not over goes with it; the one that is done stays where it was (SPEC-D1 §1.2).
    expect(board.data.items.filter(row => row.projectId === 'proj_sample_tools').map(row => [short(row.id), row.goalId]))
      .toEqual([['shifts', billing], ['shifts_rule', ''], ['shifts_job', billing]]);
    // Nothing happened to the project: it gives its tasks no goal, as before.
    expect(board.data.projects.find(project => project.id === 'proj_sample_tools')!.goalId).toBeUndefined();
    expect(board.task!.project?.id).toBe('proj_sample_tools');
    expect(render(board)).not.toContain(action);
    expect(render(board)).toContain(change);
    expect(render(board)).toMatch(/<dt>为什么做<\/dt><dd>把结算服务做稳/);
    // The panel opens on the goal the task is under, with nothing to save until another is chosen.
    const again = panelOf(render(board, { detail: 'goal' }), '给值班表加自动排班');
    expect(again).toMatch(new RegExp(`<option value="${billing}" selected="">`));
    expect(button(again, '归进去')).toContain('disabled');
    // On the home they are under the row of the goal now, and no rows of their own.
    board.show('home');
    const home = workHome(board.tasks, board.data);
    expect(home.inFlight.map(rowId)).not.toContain('work_sample_shifts');
    expect(home.inFlight.find(row => rowId(row) === billing)).toMatchObject({ total: 7, done: 0 });

    // 「不属于任何目标」 takes it out again, with the task below it.
    board.open('work_sample_shifts');
    expect(await board.setGoal(board.task!, '')).toBe(true);
    expect(board.task!.goal).toBeUndefined();
    expect(board.data.items.filter(row => row.projectId === 'proj_sample_tools').map(row => row.goalId)).toEqual(['', '', '']);
    expect(workHome(board.tasks, board.data).inFlight.map(rowId)).toContain('work_sample_shifts');
  });

  it('puts a task that is in no project under a goal, and leaves it in no project', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.open('work_sample_feedback');
    expect(options(panelOf(render(board, { detail: 'goal' }), '整理上季度的客户反馈')).map(([id]) => id)).toEqual([site, billing, reports, replies, '']);
    expect(await board.setGoal(board.task!, reports)).toBe(true);
    expect(board.task).toMatchObject({ goal: { id: reports }, item: { projectId: '', goalId: reports } });
    expect(board.task!.project).toBeUndefined();
    expect(workHome(board.tasks, board.data).inFlight.find(row => rowId(row) === reports)).toMatchObject({ total: 4, done: 1 });
  });

  it('says of a task below another that its goal is the one of the task above it, and leads there', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.open('work_sample_shifts_job');
    const panel = panelOf(render(board, { detail: 'goal' }), '每周一早上自动跑一次排班');
    expect(panel).toContain('这是「给值班表加自动排班」下面的子任务，跟它同一个目标。要换目标，改上面那个任务的，这个会跟着改。');
    expect(panel).not.toMatch(/<select|归进去|移出目标/);
    expect(button(panel, '打开上面那个任务')).not.toContain('disabled');
  });

  it('shows the goal a task is under in the list also when that goal is done, and marks it', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.open('work_sample_search_cost');
    expect(options(panelOf(render(board, { detail: 'goal' }), '估换一套搜索要多久')))
      .toEqual([[site, '三月前把新版官网上线'], [billing, '把结算服务做稳'], [reports, '弄清要不要自建报表'], [search, '弄清站内搜索要不要换（已做完）'], [replies, '弄清客服要不要上自动回复'], ['', '不属于任何目标']]);
  });

  it('asks the task service to write the goal on the task, and reads the tasks again', async () => {
    const sample = workSample(NOW), backup = sample.items.find(row => row.id === 'work_sample_backup')!;
    const { board, calls } = await liveBoard({ items: [backup], projects: sample.projects, goals: sample.goals });
    expect(board.mode).toBe('live');
    board.open('work_sample_backup');
    expect(render(board)).toContain(action);
    calls.length = 0;
    expect(await board.setGoal(board.task!, site)).toBe(true);
    expect(calls[0]).toEqual({ method: 'PATCH', path: 'work/items/work_sample_backup', body: {
      title: backup.title, description: backup.description, projectId: backup.projectId, executor: backup.executor,
      priority: backup.priority, labels: backup.labels, dueDate: backup.dueDate, parentId: backup.parentId, goalId: site,
    } });
    expect(calls.filter(call => call.method !== 'GET')).toHaveLength(1);
    expect(calls.some(call => call.method === 'GET' && call.path.startsWith('subagent/tasks'))).toBe(true);
    // The goal is the task's own field: nothing was written to its project.
    expect(calls.some(call => call.path.startsWith('subagent/projects'))).toBe(false);
    // Taking it out is the same request with an empty goal.
    calls.length = 0;
    expect(await board.setGoal(board.task!, '')).toBe(true);
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: 'work/items/work_sample_backup', body: { goalId: '' } });
  });

  it('says what went wrong, why, and what to do when the task service refuses', async () => {
    const sample = workSample(NOW);
    const { board } = await liveBoard({ items: [sample.items.find(row => row.id === 'work_sample_backup')!], projects: sample.projects, goals: sample.goals });
    board.open('work_sample_backup');
    const task = board.task!;
    const refused = '目标「三月前把新版官网上线」（goal_sample_site）已经做完，不能再往它下面放任务。要接着做，先把这个目标重新打开。';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: refused }), { status: 400, headers: { 'Content-Type': 'application/json' } })));
    expect(await board.setGoal(task, site)).toBe(false);
    expect(board.problem).toMatchObject({ what: '没能归到这个目标下', next: '任务还是原样。再点一次「归进去」。' });
    expect(board.problem!.why).toContain(refused);
    expect(await board.setGoal(task, '')).toBe(false);
    expect(board.problem).toMatchObject({ what: '没能移出这个目标', next: '任务还是原样。再点一次「移出目标」。' });
  });
});

describe('§3 「＋目标」 on 全部', () => {
  it('is a text entry over the list where a goal can be made, and is nowhere on the home', async () => {
    const board = await boardOf();
    const host: WorkBoardHost = { newGoal() {} };
    expect(render(board, undefined, host)).not.toContain('＋目标');
    board.show('all');
    const html = render(board, undefined, host);
    expect(html).toMatch(/<button type="button" class="[^"]*link[^"]*">＋目标<\/button>/);
    expect(html.indexOf('＋目标')).toBeLessThan(html.indexOf('aria-label="筛选"'));
    // The samples cannot be given a goal: the entry is the host's to offer.
    expect(render(board)).not.toContain('＋目标');
  });

  it('calls the thing 目标 wherever a reader sees it: no 长期目标 in what the Work page, the goals and the preview print (SPEC-UX2c §3)', () => {
    // What a component prints is in its source. A comment is not printed, and neither is the name of something in the code.
    const printed = (file: string) => readFileSync(file, 'utf8').replace(/\/\*.*?\*\/|\/\/[^\n]*/gs, '');
    const directory = 'desktop/renderer/app/components';
    for (const file of [...readdirSync(directory).filter(name => /^work.*\.tsx$/.test(name)).map(name => `${directory}/${name}`), 'web/work.tsx'])
      expect(printed(file), file).not.toContain('长期目标');
    // The two entries on a task, by the names they have now.
    const detail = printed(`${directory}/work-task-detail.tsx`);
    expect(detail).toContain("{task.goal ? '换目标…' : '归到一个目标…'}");
    // What the panel says of a goal and a project is kept as it was.
    expect(detail).toContain('目标说的是为什么做这个任务，和它在哪个项目里做没有关系：项目不动。它下面没结束的子任务会跟着一起改。');
  });

  it('opens the goals with a blank goal to fill in, and the Work page gives it only over real tasks', () => {
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const sample = workSample(NOW);
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: sample.items, goals: sample.goals, projects: sample.projects } as unknown as WorkModel['snapshot'];
    const goals = (creating: boolean) => renderToStaticMarkup(createElement(WorkGoalsPanel, {
      work, creating, tasks: tasksOf(sample), openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
    }));
    expect(goals(true)).toContain('<h2 id="work-goal-editor-title">新建目标</h2>');
    expect(goals(true)).toMatch(/<label>标题<input[^>]*value=""/);
    expect(goals(false)).not.toContain('<h2 id="work-goal-editor-title">');
    const page = readFileSync('desktop/renderer/app/components/work.tsx', 'utf8');
    expect(page).toMatch(/board\.mode === 'live' \? \{\s*openGoal: id => work\.openGoals\(id\),\s*newGoal: \(\) => \{ setNewGoal\(true\); work\.openGoals\(\); \},/);
    expect(page).toContain('<WorkGoalsPanel key={work.endpoint} work={work} creating={newGoal}');
  });
});

describe('SPEC-D1 §3 the page of a goal', () => {
  const data = workSampleCases.multi(NOW);
  const pageOf = (goalId: string, goals = data.goals, items = data.items) => {
    const work = new WorkModel();
    work.configure(ENDPOINT);
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items, goals, projects: data.projects } as unknown as WorkModel['snapshot'];
    work.goalId = goalId;
    return renderToStaticMarkup(createElement(WorkGoalsPanel, {
      work, tasks: items.map(row => workTaskView({ ...data, goals, items }, row)), openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
    }));
  };
  const overview = (html: string) => /<section[^>]*aria-label="目标总览">.*?<\/section>/s.exec(html)![0];
  const listed = (html: string) => /<section[^>]*aria-label="目标下的项目和任务">.*?<\/section>/s.exec(html)![0];

  it('says what came of a goal that is done first, whole and unfolded, and offers to open it again', () => {
    const html = pageOf(search), top = overview(html);
    const conclusion = data.goals.find(goal => goal.id === search)!.conclusion!;
    // The first thing of the page, before the line of its state and its buttons: a paragraph, in no <details>.
    expect(top).toMatch(new RegExp(`^<section[^>]*><p class="[^"]*goalConclusion[^"]*"><strong>结论</strong>${conclusion}</p><header`));
    expect(top.slice(0, top.indexOf('</p>'))).not.toContain('<details');
    // In the size of the text around it: the rule sets no size of its own.
    const rule = /\n\.goalConclusion \{\n(.*?)\n\}/s.exec(readFileSync('desktop/renderer/app/components/work.module.scss', 'utf8'))![1];
    expect(rule).not.toContain('font-size');
    expect(said(top)).toContain('已做完第 2 版');
    expect(button(top, '重新打开')).not.toContain('disabled');
    expect(top).not.toContain('标记完成');
    // A goal that is done takes no new directory.
    expect(listed(html)).not.toMatch(/添加项目目录|关联项目/);
  });

  it('offers 「标记完成」 on a goal that is open, which asks for the conclusion before it saves', () => {
    const top = overview(pageOf(reports));
    expect(top).not.toMatch(/goalConclusion/);
    expect(button(top, '标记完成')).toContain('aria-haspopup="dialog"');
    expect(top).not.toContain('重新打开');
    // The dialog: one field that must be filled, the sentence of the task service under it, and a button that waits for the field.
    const source = readFileSync('desktop/renderer/app/components/work-goals.tsx', 'utf8');
    expect(source).toContain('<label>结论（必填）<textarea autoFocus required rows={3} maxLength={800} placeholder="成了什么，或者查明了什么" value={closing}');
    expect(source).toContain('<button type="submit" className={styles.primaryButton} disabled={busy || !closing.trim()}>标记完成</button>');
    expect(source).toContain("await work.saveGoal(goal.id, { ...said(goal), status: 'done', conclusion: closing.trim() }, goal.version);");
    expect(source).toContain('{workGoalNeedsConclusion}。');
    // Editing a goal no longer sets its state: the only ways are 「标记完成」 and 「重新打开」.
    expect(source).not.toMatch(/<option value="done">/);
    expect(source).toContain("onClick={() => void perform(() => work.saveGoal(goal.id, { ...said(goal), status: 'active' }, goal.version))}>重新打开</button>");
  });

  it('lists the tasks that name the goal: by the directory each is done in, and the ones in none in a list of their own', () => {
    // The goal that finds something out: three tasks, none in a project.
    const study = listed(pageOf(reports));
    expect(study).toContain('不在项目目录里做的');
    expect(said(study)).toContain('3 个任务，1 个已做完');
    expect([...study.matchAll(/<button type="button" class="[^"]*goalTaskTitle[^"]*">([^<]*)</g)].map(match => match[1])).toEqual(['查现成的报表工具', '估自建要多久', '问三个组现在怎么出报表']);
    expect(study).not.toMatch(/lucide-folder|在这个目录里新建的任务/);
    // A goal with tasks in a directory that gives its new tasks this goal says so under the name of the directory.
    const site1 = listed(pageOf(site));
    expect(site1).toContain('官网改版');
    expect(site1).toContain('在这个目录里新建的任务，默认归到这个目标。');
    expect(site1).not.toContain('不在项目目录里做的');
    // A goal that is done takes no new task, and its directory does not say that it gives it to its new ones.
    const mail = listed(pageOf('goal_sample_support'));
    expect(mail).toContain('客服邮箱');
    expect(mail).not.toContain('在这个目录里新建的任务');
    // A task of another directory that names this goal is listed under its own directory, which gives no goal.
    const moved = listed(pageOf(site, data.goals, data.items.map(row => row.id === 'work_sample_shifts' ? { ...row, goalId: site } : row)));
    expect(moved).toContain('内部工具');
    expect(moved).toContain('给值班表加自动排班');
    expect(moved.match(/在这个目录里新建的任务，默认归到这个目标。/g)).toHaveLength(1);
    // And a task in the directory of this goal that names another is not here.
    const away = listed(pageOf(site, data.goals, data.items.map(row => row.id === 'work_sample_signup' ? { ...row, goalId: billing } : row)));
    expect(away).not.toContain('注册页换成新版表单');
    expect(listed(pageOf(billing, data.goals, data.items.map(row => row.id === 'work_sample_signup' ? { ...row, goalId: billing } : row)))).toContain('注册页换成新版表单');
  });

  it('keeps what came of it the last time among the earlier versions of a goal that was opened again', () => {
    const closed = data.goals.find(goal => goal.id === search)!;
    const { conclusion, ...rest } = closed;
    const reopened = { ...rest, status: 'active' as const, version: 3, history: [...closed.history, { title: closed.title, outcome: closed.outcome, acceptanceCriteria: [], version: 3, at: NOW }] };
    const top = overview(pageOf(search, data.goals.map(goal => goal.id === search ? reopened : goal)));
    expect(top).not.toMatch(/goalConclusion/);
    expect(said(top)).toContain('在做第 3 版');
    expect(top).toContain(`<summary>第 2 版 · ${closed.title}</summary><p class="_itemDescription_`);
    expect(said(top)).toContain(`当时的结论：${conclusion}`);
  });
});

describe('the Work page around the board', () => {
  const page = readFileSync('desktop/renderer/app/components/work.tsx', 'utf8');

  it('goes back from 全部 to the home, and from a task to the page it was opened from', async () => {
    // 返回 is shown on 全部, and leaves it for the home.
    expect(page).toContain("(onBoard && (board.rulesOpen || board.page === 'all'))");
    expect(page).toContain("else if (onBoard && !work.itemId && board.page === 'all') board.show('home');");
    // The name of the place in the title bar goes home from anywhere on the board.
    expect(page).toMatch(/aria-label="Work 首页" onClick=\{\(\) => \{ work\.projectId = ''; work\.openPanel\('items'\); board\.show\('home'\); \}\}/);
    // The model: a task opened from 全部 closes onto 全部, and `show` puts away whatever is open.
    const board = await boardOf();
    board.show('all');
    board.open('work_sample_tax');
    expect(board.task?.item.id).toBe('work_sample_tax');
    board.work.select('');
    expect(board.page).toBe('all');
    expect(render(board)).toContain('aria-label="筛选"');
    board.open('work_sample_tax');
    board.show('home');
    expect(board.openId).toBe('');
    expect(render(board)).toContain('data-block="waiting"');
  });

  it('offers a way back to the list when a task cannot be opened, and no longer points at a menu on the left', async () => {
    const board = await boardOf();
    board.open('work_missing');
    const html = render(board);
    expect(html).toContain('<strong>打不开这个任务</strong>');
    expect(html).not.toContain('左边');
    expect(button(html, '回到任务列表')).not.toContain('disabled');
  });
});

describe('§7 the preview and its samples', () => {
  it('shows a named shape of the sample for ?case=, and the sample as it ships without it', () => {
    expect(Object.keys(workSampleCases)).toEqual(['empty', 'nogoal', 'multi']);
    const entry = readFileSync('web/work.tsx', 'utf8');
    expect(entry).toContain('new URLSearchParams(location.search).get("case")');
    expect(entry).toContain('Object.hasOwn(workSampleCases, sample) ? workSampleCases[sample as keyof typeof workSampleCases] : undefined');
    // With no shape given the model makes the sample it always made.
    const model = readFileSync('desktop/renderer/app/models/work-board.ts', 'utf8');
    expect(model).toContain('private readonly sampleOf: (now: number) => WorkBoardData = workSample');
  });

  it('leaves the sample as it ships untouched: the same tasks, goals and projects as before', async () => {
    const sample = workSample(NOW);
    expect(sample.items).toHaveLength(14);
    expect(sample.goals.map(goal => goal.id)).toEqual([site]);
    expect(sample.projects.map(project => [project.id, project.goalId])).toEqual([['proj_sample_site', site], ['proj_sample_billing', undefined]]);
    const board = await boardOf();
    expect(board.data).toEqual(sample);
    // The other shapes are made from it and do not change it.
    for (const sampleOf of Object.values(workSampleCases)) sampleOf(NOW);
    expect(workSample(NOW)).toEqual(sample);
  });

  it('keeps every sample in the fixtures: no component makes one or asks whether it is showing one of them', () => {
    const directory = 'desktop/renderer/app/components';
    for (const name of readdirSync(directory)) {
      if (!/^work.*\.tsx$/.test(name)) continue;
      const source = readFileSync(`${directory}/${name}`, 'utf8').replace(/\/\*.*?\*\/|\/\/[^\n]*/gs, '');
      expect(source, name).not.toMatch(/work-view-fixtures|workSample|location\.search|\bcase=/);
    }
  });
});
