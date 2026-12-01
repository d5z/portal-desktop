// SPEC-UX3: the Work home is one list read two ways, by progress or by goal. There is one kind of row, a task, two
// lines tall; what changes between the two ways is what the rows are grouped by and what the second line names. Under
// it is what SPEC-UX2 and SPEC-D1 settled and this keeps: 全部 behind its filters, the box that sends a task, the goal
// of a task, the page of a goal, the home before anything was sent.
import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { WorkGoalsPanel, workGoalSections } from '../desktop/renderer/app/components/work-goals';
import type { WorkBoardHost } from '../desktop/renderer/app/components/work-task-detail';
import { WorkModel } from '../desktop/renderer/app/models/work';
import {
  WorkBoardModel, workDraftFromSentence, workDraftMissing, workGoalOf, workHomeEmpty, workLensKey, workLensOf, workTaskView, workViewTasks,
  type WorkBoardData,
} from '../desktop/renderer/app/models/work-board';
import { workHome, workHomeWords, workPeek, type WorkHomeRow, type WorkHomeRows } from '../desktop/renderer/app/models/work-home';
import { workSample, workSampleCases } from '../desktop/renderer/app/models/work-view-fixtures';
import { workGroup, workPlace, workRows } from './support/work-home';

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
const ENDPOINT = 'https://being.test/willow';
const site = 'goal_sample_site', billing = 'goal_sample_billing', reports = 'goal_sample_reports', search = 'goal_sample_search', support = 'goal_sample_support';
/** The goal of the `multi` case that was just written: it is open, and no task is under it yet (SPEC-UX2c §1). */
const replies = 'goal_sample_replies';

const tasksOf = (data: WorkBoardData) => data.items.map(row => workTaskView(data, row));
const homeOf = (data: WorkBoardData) => workHome(tasksOf(data), data);
const short = (id: string) => id.replace('work_sample_', '');
const ids = (rows: readonly WorkHomeRow[]) => rows.map(row => short(row.task.item.id));
/** The rows of one group, in the order they are listed. */
const listed = (rows: WorkHomeRows) => [...rows.waiting, ...rows.doing, ...rows.unclaimed, ...rows.done];
/** The seven tasks of the samples that wait for the reader, in the order 等你 lists them. */
const WAITING = ['mail', 'publish', 'backup', 'tax', 'pricing', 'hero', 'notes'];
/** The tasks of the `multi` case that were done, newest first: 刚做完, all of it. */
const DONE = ['pricing_page', 'shifts_rule', 'pricing_copy', 'safari', 'reports_tools', 'search_cost', 'search_slow', 'signature', 'forward'];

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
/** The cards of 全部 in the order they are read, by title. */
const cards = (html: string) => [...html.matchAll(/<li class="[^"]*card[^"]*"[^>]*>(.*?)<\/li>/gs)].map(([, inner]) => ({
  fresh: false, title: /<span class="[^"]*cardTitle[^"]*">([^<]*)</.exec(inner)![1], html: inner,
}));
/** The titles of the rows of the home in a piece of the page, in the order they are read. */
const titles = (html: string) => workRows(html).map(row => row.title);
/** The row of a task on the home, by its title. */
const rowOf = (html: string, title: string) => {
  const row = workRows(html).find(entry => entry.title === title);
  if (!row) throw new Error(`No row for「${title}」`);
  return row.row;
};
/** The second line of a row, as it reads. */
const second = (row: string) => said(/<span class="[^"]*rowMeta[^"]*">(.*?<\/span>)<\/span><\/button>/s.exec(row)![1]);
/** The first part of that line: why the task is where it is. */
const reason = (row: string) => said(/<span class="[^"]*rowWhy[^"]*"[^>]*>(.*?)<\/span>/s.exec(row)?.[1] ?? '');
/** The groups of the home read by goal that are a goal each, in the order they are listed: the goal, what its title says, and the group as it was rendered. */
const goalGroups = (html: string) => [...html.matchAll(/<section[^>]*data-group="goal" data-goal="([^"]*)".*?<\/section>/gs)].map(([group, id]) => ({
  id, group, title: said(/<h2[^>]*>(.*?)<\/h2>/s.exec(group)![1]),
}));
const button = (html: string, label: string) => {
  const match = new RegExp(`<button[^>]*>(?:<[^>]*>)*${label}`).exec(html);
  if (!match) throw new Error(`No button「${label}」`);
  return match[0];
};

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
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

describe('SPEC-UX3 §1 workHome: one set of tasks, read by progress and by goal', () => {
  it('the sample as it ships: seven wait for the reader, three are under way, three were done', () => {
    const data = workSample(NOW), home = homeOf(data);
    expect(ids(home.waiting)).toEqual(WAITING);
    // Newest action first.
    expect(ids(home.doing)).toEqual(['csv', 'sms']);
    expect(ids(home.unclaimed)).toEqual(['feedback']);
    expect(ids(home.done)).toEqual(['pricing_page', 'pricing_copy', 'safari']);
    // The rail of a row is the group it is in: the reader, somebody else, nobody claimed it, nobody any more.
    expect([home.waiting, home.doing, home.unclaimed, home.done].map(rows => [...new Set(rows.map(row => row.rail))])).toEqual([['waiting'], ['doing'], ['unclaimed'], ['done']]);
    // By goal: the one goal with what is under it, and the rest under no goal.
    expect(home.goals.map(group => [group.goal.id, ids(group.waiting), ids(group.doing), ids(group.done)]))
      .toEqual([[site, ['publish', 'pricing', 'hero', 'notes'], [], ['pricing_page', 'pricing_copy', 'safari']]]);
    expect([ids(home.loose.waiting), ids(home.loose.doing), ids(home.loose.unclaimed), ids(home.loose.done)]).toEqual([['mail', 'backup', 'tax'], ['csv', 'sms'], ['feedback'], []]);
    expect(home.doneGoals).toEqual([]);
    expect(workHomeEmpty(data)).toBe(false);
  });

  it('with no goal over anything: the same rows by progress, and by goal all of them are under no goal', () => {
    const data = workSampleCases.nogoal(NOW), home = homeOf(data);
    expect(data.goals).toEqual([]);
    // The same tasks, each naming no goal.
    expect(data.items).toEqual(workSample(NOW).items.map(item => ({ ...item, goalId: '' })));
    expect(tasksOf(data).filter(task => task.goal)).toEqual([]);
    expect([ids(home.waiting), ids(home.doing), ids(home.unclaimed), ids(home.done)]).toEqual([WAITING, ['csv', 'sms'], ['feedback'], ['pricing_page', 'pricing_copy', 'safari']]);
    expect(home.goals).toEqual([]);
    expect(home.loose).toEqual({ waiting: home.waiting, doing: home.doing, unclaimed: home.unclaimed, done: home.done, moving: home.moving, parked: home.parked });
    expect(workHomeEmpty(data)).toBe(false);
  });

  it('with several goals: seven wait, eight are under way, nine were done, and by goal they are four groups, the rest, and two goals that are done', () => {
    const data = workSampleCases.multi(NOW), home = homeOf(data);
    // What the preview case promises (SPEC-UX2 §7, and SPEC-D1 §4: a goal that finds something out with three tasks in
    // no project, and one such goal that is done and says what came of it; SPEC-UX2c: an open goal with no task yet).
    expect(data.goals.map(goal => [goal.id, goal.status]))
      .toEqual([[site, 'active'], [billing, 'active'], [support, 'done'], [reports, 'active'], [search, 'done'], [replies, 'active']]);
    expect(data.items.filter(row => row.goalId === replies)).toEqual([]);
    expect(data.projects).toHaveLength(4);
    expect(data.projects.filter(project => !project.goalId).map(project => project.id)).toEqual(['proj_sample_tools']);
    expect(data.items).toHaveLength(26);
    expect(data.items.filter(row => row.parentId)).toHaveLength(4);
    expect(data.items.filter(row => !row.projectId).map(row => short(row.id)))
      .toEqual(['feedback', 'reports_tools', 'reports_build', 'reports_ask', 'search_slow', 'search_cost', 'onboarding']);
    // Every goal that is done says what came of it, and no open one does (SPEC-D1 §1.6).
    for (const goal of data.goals) expect(!!goal.conclusion, goal.title).toBe(goal.status === 'done');

    // By progress. 「给值班表加自动排班」 is where the last action on it or under it puts it: the task below it moved 35 minutes ago.
    expect(ids(home.waiting)).toEqual(WAITING);
    expect(ids(home.doing)).toEqual(['csv', 'signup', 'shifts', 'reports_build', 'sms', 'onboarding', 'reports_ask']);
    expect(ids(home.unclaimed)).toEqual(['feedback']);
    expect(ids(home.done)).toEqual(DONE);

    // By goal (④). The goals that are being worked on: the ones with something waiting for the reader first, the most of
    // it at the top, then the rest by their last action. The one with no task yet is a group too (SPEC-UX2c §1).
    expect(home.goals.map(group => group.goal.id)).toEqual([site, billing, reports, replies]);
    expect(home.goals.map(group => [group.waiting.length, group.finished, group.total, group.under])).toEqual([[4, 3, 8, 9], [3, 0, 5, 5], [0, 1, 3, 3], [0, 0, 0, 0]]);
    expect(home.goals.map(group => [ids(group.waiting), ids(group.doing), ids(group.done)])).toEqual([
      [['publish', 'pricing', 'hero', 'notes'], ['signup'], ['pricing_page', 'pricing_copy', 'safari']],
      [['mail', 'backup', 'tax'], ['csv', 'sms'], []],
      [[], ['reports_build', 'reports_ask'], ['reports_tools']],
      [[], [], []],
    ]);
    // With no task under it, the last action on a goal is when it was written.
    expect(home.goals[3]).toEqual({ goal: data.goals[5], waiting: [], doing: [], unclaimed: [], done: [], moving: 0, parked: 0, finished: 0, total: 0, under: 0, lastActionAt: data.goals[5].updatedAt });
    // ③ The tasks that name no goal, and only those.
    expect([ids(home.loose.waiting), ids(home.loose.doing), ids(home.loose.unclaimed), ids(home.loose.done)]).toEqual([[], ['shifts', 'onboarding'], ['feedback'], ['shifts_rule']]);
    for (const row of listed(home.loose)) expect(row.task.item.goalId, row.task.item.title).toBe('');
    expect(tasksOf(data).filter(task => !task.goal && task.state !== 'cancelled').map(task => short(task.item.id)).sort())
      .toEqual([...ids(listed(home.loose)), ...home.loose.doing.flatMap(row => ids(row.below))].filter((id, at, all) => all.indexOf(id) === at).sort());
    // The goals that are done and have nothing left under them, newest first, each with the rows of the home that are under it.
    expect(home.doneGoals.map(group => [group.goal.id, ids(group.done)])).toEqual([[search, ['search_cost', 'search_slow']], [support, ['signature', 'forward']]]);
  });

  it('② lists the same tasks either way: every task that is not over, and the ones that were done lately', () => {
    for (const sampleOf of [workSample, workSampleCases.nogoal, workSampleCases.multi]) {
      const data = sampleOf(NOW), tasks = tasksOf(data), home = homeOf(data);
      // A task below a row of 正在做 that is under way itself is no row of its own: it is under that row.
      const under = (rows: readonly WorkHomeRow[]) => rows.flatMap(row => [row, ...row.below.filter(child => child.rail === 'doing' || child.rail === 'unclaimed')]);
      const all = (rows: WorkHomeRows) => [...rows.waiting, ...under(rows.doing), ...rows.unclaimed, ...rows.done].map(row => row.task.item.id);
      const byProgress = all(home);
      const byGoals = [...home.goals.flatMap(all), ...all(home.loose), ...home.doneGoals.flatMap(group => group.done.map(row => row.task.item.id))];
      // Each task once, and the same ones.
      expect(new Set(byProgress).size).toBe(byProgress.length);
      expect(new Set(byGoals).size).toBe(byGoals.length);
      expect([...byGoals].sort()).toEqual([...byProgress].sort());
      // Which are: every task that is not over, and every one that was done, while no more than ten were.
      const open = tasks.filter(task => task.state !== 'done' && task.state !== 'cancelled'), done = tasks.filter(task => task.state === 'done');
      expect(done.length).toBeLessThanOrEqual(10);
      expect([...byProgress].sort()).toEqual([...open, ...done].map(task => task.item.id).sort());
    }
  });

  it('② by goal lists only tasks of advancing goals or no goal, and summarizes goals that are done', () => {
    const data = workSampleCases.multi(NOW);
    const same = (changed: WorkBoardData) => {
      const home = homeOf(changed);
      const all = (rows: WorkHomeRows) => listed(rows).flatMap(row => [row, ...row.below]).map(row => row.task.item.id);
      const byGoals = new Set([...home.goals.flatMap(all), ...all(home.loose)]);
      const eligible = new Set(tasksOf(changed).filter(task => !task.goal || (task.goal.status === 'active' && !task.goal.archivedAt)).map(task => task.item.id));
      expect([...byGoals].sort()).toEqual([...new Set(all(home).filter(id => eligible.has(id)))].sort());
      return home;
    };
    // A done goal no longer occupies a group even while a task below it is still open; the summary still counts it.
    const left = same({ ...data, items: data.items.map(row => row.id === 'work_sample_search_cost' ? { ...row, closed: undefined } : row) });
    expect(left.goals.map(group => group.goal.id)).not.toContain(search);
    expect(left.otherGoals).toBe(2);
    expect(ids(left.done)).toContain('search_slow');
    // A task that names a goal that is not there is under no goal.
    const gone = same({ ...data, items: data.items.map(row => row.id === 'work_sample_hero' ? { ...row, goalId: 'goal_gone' } : row) });
    expect(ids(gone.loose.waiting)).toEqual(['hero']);
    // More than ten were done: the ten that were done last are the rows, by progress and by goal.
    const safari = data.items.find(row => row.id === 'work_sample_safari')!;
    const more = Array.from({ length: 12 }, (_, index) => ({ ...safari, id: `work_done_${index}`, closed: { ...safari.closed!, at: NOW - (index + 1) * 60_000 } }));
    const many = same({ ...data, items: [...data.items, ...more] });
    expect(many.done.map(row => row.task.item.id)).toEqual(more.slice(0, 10).map(row => row.id));
    expect(many.goals.find(group => group.goal.id === site)!.done.map(row => row.task.item.id)).toEqual(more.slice(0, 10).map(row => row.id));
    // Done goals stay out of the groups however old their tasks are; one summary count represents both.
    expect(many.goals.map(group => group.goal.id)).not.toContain(search);
    expect(many.otherGoals).toBe(2);
    // A cancelled task was not done, and is no row anywhere.
    expect(ids(listed(homeOf(workSample(NOW))))).not.toContain('dark');
  });

  it('counts a cancelled task in neither number of a goal: it is not done, and it is not to be done', () => {
    const data = workSampleCases.multi(NOW);
    const under = tasksOf(data).filter(task => task.goal?.id === site);
    expect(under.map(task => task.state).filter(state => state === 'cancelled')).toHaveLength(1);
    const group = homeOf(data).goals.find(entry => entry.goal.id === site)!;
    expect([group.total, group.under]).toEqual([under.length - 1, under.length]);
    expect(group.lastActionAt).toBe(Math.max(...under.map(task => task.lastActionAt)));
  });

  it('keeps an archived goal out of home groups and assignment choices while existing tasks still know their goal', async () => {
    const data = workSampleCases.multi(NOW);
    const goals = data.goals.map(goal => goal.id === reports ? { ...goal, archivedAt: NOW } : goal);
    const home = workHome(data.items.map(row => workTaskView({ ...data, goals }, row)), { ...data, goals });
    expect(home.goals.map(group => group.goal.id)).not.toContain(reports);
    expect(home.bare.map(goal => goal.id)).not.toContain(reports);
    expect(home.otherGoals).toBe(3);

    const { board } = await liveBoard({ items: data.items, projects: data.projects, goals });
    expect(board.data.goals.map(goal => goal.id)).not.toContain(reports);
    expect(board.data.archivedGoals?.map(goal => goal.id)).toEqual([reports]);
    expect(board.tasks.find(task => task.item.goalId === reports)?.goal?.id).toBe(reports);
  });

  it('with nothing at all: nothing either way, and that is the zero state', () => {
    const data = workSampleCases.empty(NOW);
    expect(homeOf(data)).toEqual({ waiting: [], doing: [], unclaimed: [], done: [], moving: 0, parked: 0, goals: [], loose: { waiting: [], doing: [], unclaimed: [], done: [], moving: 0, parked: 0 }, doneGoals: [], bare: [], otherGoals: 0 });
    expect(workHomeEmpty(data)).toBe(true);
  });

  it('is the zero state only with no task and no goal: a project alone does not end it, a task or a goal does', () => {
    const empty = workSampleCases.empty(NOW), sample = workSample(NOW);
    const withProjects: WorkBoardData = { ...empty, projects: sample.projects };
    expect(workHomeEmpty(withProjects)).toBe(true);
    expect(workHomeEmpty({ ...empty, goals: sample.goals })).toBe(false);
    expect(workHomeEmpty({ ...empty, items: [sample.items[0]] })).toBe(false);
  });

  it('④ puts the goals with something waiting for the reader first, the most of it at the top, and the rest by their last action', () => {
    const data = workSampleCases.multi(NOW);
    const order = (changed: WorkBoardData) => homeOf(changed).goals.map(group => [group.goal.id, group.waiting.length]);
    expect(order(data)).toEqual([[site, 4], [billing, 3], [reports, 0], [replies, 0]]);
    // One task fewer waits under the first goal than under the second: the second is first. Its last action is not what decides.
    const fewer = data.items.filter(row => !['work_sample_hero', 'work_sample_notes'].includes(row.id));
    expect(order({ ...data, items: fewer })).toEqual([[billing, 3], [site, 2], [reports, 0], [replies, 0]]);
    // The same number waiting: the one that moved last is first.
    const even = data.items.filter(row => row.id !== 'work_sample_hero');
    expect(homeOf({ ...data, items: even }).goals.slice(0, 2).map(group => [group.goal.id, group.waiting.length, NOW - group.lastActionAt]))
      .toEqual([[billing, 3, 6 * 60_000], [site, 3, 12 * 60_000]]);
    // Nothing waits under either of the last two: the goal that was written two hours ago is after the one a task of which moved 50 minutes ago,
    // and before it once that task is gone.
    expect(order({ ...data, items: data.items.filter(row => row.id !== 'work_sample_reports_build') }).map(([id]) => id)).toEqual([site, billing, replies, reports]);
    // A goal that is not marked done is a group whatever is under it: tasks that are all over, or one that was cancelled.
    const active = { ...data, goals: data.goals.map(goal => ({ ...goal, status: 'active' as const })) };
    expect(homeOf(active).doneGoals).toEqual([]);
    expect(homeOf(active).goals.find(group => group.goal.id === support)).toMatchObject({ waiting: [], doing: [], finished: 2, total: 2, under: 2 });
    const dropped = { ...data, items: [...data.items, { ...data.items.find(item => item.id === 'work_sample_dark')!, id: 'work_dropped', goalId: replies }] };
    expect(homeOf(dropped).goals.find(group => group.goal.id === replies)).toMatchObject({ waiting: [], doing: [], done: [], finished: 0, total: 0, under: 1 });
    // Marked done with no task under it, a goal is a row of 做完的目标 and no group.
    const closed = { ...data, goals: data.goals.map(goal => goal.id === replies ? { ...goal, status: 'done' as const, conclusion: '不上' } : goal) };
    expect(homeOf(closed).goals.map(group => group.goal.id)).toEqual([site, billing, reports]);
    expect(homeOf(closed).doneGoals.map(group => group.goal.id)).toEqual([replies, search, support]);
  });

  it('puts the tasks below a task under its row: all that were not cancelled, and a row of their own only for the ones that wait or were done', () => {
    const data = workSampleCases.multi(NOW), home = homeOf(data);
    const shifts = home.doing.find(row => row.task.item.id === 'work_sample_shifts')!;
    expect(shifts.below.map(row => [short(row.task.item.id), row.rail])).toEqual([['shifts_rule', 'done'], ['shifts_job', 'doing']]);
    // The one below it that is under way is no row of 正在做: the one that was done is a row of 刚做完.
    expect(ids(home.doing)).not.toContain('shifts_job');
    expect(ids(home.done)).toContain('shifts_rule');
    // The same by goal, in the group both are in.
    expect(ids(home.loose.doing)).toEqual(['shifts', 'onboarding']);
    expect(ids(home.loose.unclaimed)).toEqual(['feedback']);
    // The task above waits for the reader: it is a row of 等你, and the one below it has no row of 正在做 to be under, so it is one.
    const waits = homeOf({ ...data, items: data.items.map(item => item.id === 'work_sample_shifts' ? { ...item, waiting: { kind: 'human_decision' as const, since: NOW } } : item) });
    expect(ids(waits.waiting)).toContain('shifts');
    expect(ids(waits.doing)).toContain('shifts_job');
    expect(waits.waiting.find(row => row.task.item.id === 'work_sample_shifts')!.below.map(row => short(row.task.item.id))).toEqual(['shifts_rule', 'shifts_job']);
    // A task that waits for the reader below one that is under way is a row of 等你, and is under the row above it too.
    const backup = data.items.find(row => row.id === 'work_sample_backup')!;
    const asks = homeOf({ ...data, items: [...data.items, { ...backup, id: 'work_sample_shifts_check', projectId: 'proj_sample_tools', goalId: '', parentId: 'work_sample_shifts' }] });
    expect(ids(asks.waiting)).toContain('shifts_check');
    expect(asks.doing.find(row => row.task.item.id === 'work_sample_shifts')!.below.map(row => [short(row.task.item.id), row.rail]))
      .toEqual([['shifts_rule', 'done'], ['shifts_job', 'doing'], ['shifts_check', 'waiting']]);
    // Deeper ones are under the same row, after the task they are below. A cancelled one, and what is below it, is not.
    const job = data.items.find(row => row.id === 'work_sample_shifts_job')!, dark = data.items.find(row => row.id === 'work_sample_dark')!;
    const deep = homeOf({ ...data, items: [...data.items, { ...job, id: 'work_deeper', parentId: job.id }, { ...dark, id: 'work_dropped', goalId: '', parentId: 'work_sample_shifts' },
      { ...job, id: 'work_under_dropped', parentId: 'work_dropped' }] });
    expect(deep.doing.find(row => row.task.item.id === 'work_sample_shifts')!.below.map(row => short(row.task.item.id))).toEqual(['shifts_rule', 'shifts_job', 'work_deeper']);
    // The task below the cancelled one is not lost with it: it has no row to be under, so it is a row of its own.
    expect(ids(deep.doing)).toContain('work_under_dropped');
    expect(ids(deep.loose.doing)).toContain('work_under_dropped');
  });

  it('says a row is ready for the reader\'s word only when it waits for the reader and every check of its newest result passed', () => {
    const data = workSample(NOW), home = homeOf(data);
    expect(listed(home).filter(row => row.ready).map(row => short(row.task.item.id))).toEqual(['mail']);
    // Two of three passed: it waits for the reader's check, and is not ready.
    expect(home.waiting.find(row => row.task.item.id === 'work_sample_pricing')).toMatchObject({ ready: false, rail: 'waiting' });
    // The same task in a Being's hands: every check passed, and the word is not the reader's to give.
    const mail = data.items.find(row => row.id === 'work_sample_mail')!;
    const theirs = homeOf({ ...data, items: data.items.map(row => row === mail ? { ...mail, owner: { kind: 'being' as const, id: 't_judy', display: 'Judy', since: 1 } } : row) });
    expect(theirs.doing.find(row => row.task.item.id === mail.id)).toMatchObject({ ready: false, rail: 'doing' });
  });

  it('narrows 全部 by goal, and by the tasks that are under none', () => {
    const data = workSampleCases.multi(NOW), tasks = tasksOf(data);
    const all = { state: 'open' as const, owner: '', project: '', goal: '' };
    const open = workViewTasks(tasks, 'all', all);
    const picked = (filter: typeof all | { state: 'done'; owner: string; project: string; goal: string }) => workViewTasks(tasks, 'all', filter).map(task => short(task.item.id)).sort();
    expect(picked({ ...all, goal: site })).toEqual(['hero', 'notes', 'pricing', 'publish', 'signup']);
    expect(picked({ ...all, goal: 'unassigned' })).toEqual(['feedback', 'onboarding', 'shifts', 'shifts_job']);
    // In no project, and found by their goal.
    expect(picked({ ...all, goal: reports })).toEqual(['reports_ask', 'reports_build']);
    expect(workViewTasks(tasks, 'all', { ...all, goal: site }).length + workViewTasks(tasks, 'all', { ...all, goal: billing }).length
      + workViewTasks(tasks, 'all', { ...all, goal: reports }).length + workViewTasks(tasks, 'all', { ...all, goal: 'unassigned' }).length).toBe(open.length);
    // With the other filters: the tasks of the first goal that are done.
    expect(picked({ ...all, state: 'done', goal: site })).toEqual(['pricing_copy', 'pricing_page', 'safari']);
  });
});

describe('SPEC-UX3 §5 the way the home is read is the reader\'s, and is kept', () => {
  it('① reads by progress until the reader says otherwise, keeps what they chose, and takes anything else that was kept for by progress', async () => {
    expect([workLensKey, workLensOf(null), workLensOf('goals'), workLensOf('progress')]).toEqual(['work.home.lens', 'progress', 'goals', 'progress']);
    // What an older client kept, or anything that is neither word.
    for (const kept of ['', 'board', 'goal', 'GOALS', 'mine', 'true', '1']) expect(workLensOf(kept), kept).toBe('progress');

    const pressed = (html: string) => [...html.matchAll(/<button type="button" aria-pressed="(true|false)">([^<]*)<\/button>/g)].map(match => [match[2], match[1] === 'true']);
    const board = await boardOf(workSampleCases.multi);
    // Nothing was kept: by progress, and nothing is written for it.
    expect(board.lens).toBe('progress');
    expect(pressed(render(board))).toEqual([['按进度', true], ['按目标', false]]);
    expect([...render(board).matchAll(/data-group="([^"]*)"/g)].map(match => match[1])).toEqual(['waiting', 'doing', 'unclaimed', 'done']);
    expect(kept.has(workLensKey)).toBe(false);
    // The reader chooses by goal: it is so at once, and it is kept.
    board.setLens('goals');
    expect(kept.get(workLensKey)).toBe('goals');
    expect(pressed(render(board))).toEqual([['按进度', false], ['按目标', true]]);
    expect([...render(board).matchAll(/data-group="([^"]*)"/g)].map(match => match[1])).toEqual(['goal', 'goal', 'goal', 'goal', 'loose']);
    expect(render(board)).toContain('另有 2 个做完或归档的目标');
    // The board made again, as when the window is opened again: still by goal.
    const again = await boardOf(workSampleCases.multi);
    expect(again.lens).toBe('goals');
    expect(pressed(render(again))).toEqual([['按进度', false], ['按目标', true]]);
    expect(render(again)).toContain('data-group="loose"');
    // And back.
    again.setLens('progress');
    expect(kept.get(workLensKey)).toBe('progress');
    expect((await boardOf(workSampleCases.multi)).lens).toBe('progress');
    // Something else was kept under the name: by progress.
    kept.set(workLensKey, 'kanban');
    const other = await boardOf(workSampleCases.multi);
    expect(other.lens).toBe('progress');
    expect(pressed(render(other))).toEqual([['按进度', true], ['按目标', false]]);
  });

  it('never changes it by itself: not when nothing waits, not when there is no goal, not when a task is sent or opened', async () => {
    // No goal at all, read by goal: everything is under 没归到目标, and it stays by goal.
    kept.set(workLensKey, 'goals');
    const bare = await boardOf(workSampleCases.nogoal);
    expect(bare.lens).toBe('goals');
    expect([...render(bare).matchAll(/data-group="([^"]*)"/g)].map(match => match[1])).toEqual(['loose']);
    await bare.dispatch(workDraftFromSentence('整理一下上周的会议记录', bare.data));
    bare.open('work_sample_tax');
    bare.show('all');
    bare.show('home');
    await bare.retry();
    expect(bare.lens).toBe('goals');
    // Nothing waits, read by progress: it stays by progress.
    kept.set(workLensKey, 'progress');
    const sample = workSample(NOW);
    const quiet = await boardOf(() => ({ ...sample, items: sample.items.filter(row => row.id === 'work_sample_csv'), events: [], decisions: [] }));
    expect(quiet.lens).toBe('progress');
    // The model writes it in one place, where the reader chooses.
    const model = readFileSync('desktop/renderer/app/models/work-board.ts', 'utf8');
    expect(model.match(/this\.lens = /g)).toHaveLength(1);
    expect(model).toContain('setLens(lens: WorkLens) { this.lens = lens;');
    // The control is two words: no icon, nothing that explains it, nothing that shows on hover.
    const control = /<div class="[^"]*lens[^"]*" role="group" aria-label="看法">(.*?)<\/div>/s.exec(render(quiet))![1];
    expect(control).toBe('<button type="button" aria-pressed="true">按进度</button><button type="button" aria-pressed="false">按目标</button>');
  });

  it('keeps every word the home says of its own in one place', () => {
    expect(workHomeWords).toMatchObject({
      lens: { progress: '按进度', goals: '按目标' }, waiting: '等你', doing: '正在做', done: '刚做完', loose: '没归到目标', doneGoals: '做完的目标',
      nothingWaiting: '现在没有等你的事', noTask: '还没有任务', add: '在这件事下加一项', confirm: '确认完成', all: '全部任务', openDetail: '打开详情',
    });
    expect([workHomeWords.status(3, 2), workHomeWords.status(3, 0), workHomeWords.status(0, 2), workHomeWords.status(0, 0)])
      .toEqual(['3 件在等你 · 2 件在做', '3 件在等你', '2 件在做', '现在没有等你的事']);
    expect([workHomeWords.goal(2, 3, 8), workHomeWords.goal(0, 3, 8), workHomeWords.goal(2, 0, 0), workHomeWords.goal(0, 0, 0)]).toEqual(['2 件等你 · 做完 3/8', '做完 3/8', '2 件等你', '']);
    expect([workHomeWords.count(3), workHomeWords.more(6), workHomeWords.below(2), workHomeWords.checks(2, 3), workHomeWords.checks(0, 0)]).toEqual(['3 件', '还有 6 件', '含 2 件子任务', '检查 2/3 通过', '没有检查项']);
    // The component that draws the home writes no word of its own: what it prints is from there, or is the task's.
    const source = readFileSync('desktop/renderer/app/components/work-home.tsx', 'utf8').replace(/\/\*.*?\*\/|\/\/[^\n]*/gs, '');
    expect(source.match(/[\u4e00-\u9fff]+/g) ?? []).toEqual([]);
    // And the words the home said before are in no source a reader's words come from (SPEC-UX3 6).
    for (const file of ['components/work-home.tsx', 'components/work-board.tsx', 'components/work-task-card.tsx', 'components/work-dispatch.tsx', 'models/work-home.ts', 'models/work-board.ts']) {
      const printed = readFileSync(`desktop/renderer/app/${file}`, 'utf8').replace(/\/\*.*?\*\/|\/\/[^\n]*/gs, '');
      expect(printed, file).not.toMatch(/在进行|最近做完|最后动作/);
    }
    expect(readFileSync('docs/work.md', 'utf8')).not.toMatch(/在进行|最近做完/);
  });
});

describe('SPEC-UX3 §2 the home on the page', () => {
  it('has no menu of views, and one way to 全部, where the tasks can be narrowed by goal', async () => {
    const board = await boardOf();
    expect(board.page).toBe('home');
    const home = render(board);
    expect(home).not.toContain('aria-label="任务视图"');
    expect(home).not.toMatch(/<nav/);
    // Nothing to press is named after one of the four views.
    expect(home).not.toContain('该我动');
    expect(home).not.toMatch(/<button[^>]*>(?:<span>)?(?:该我动|在做|待认领|全部)</);
    // One text entry, under the list, and no filter on the home.
    expect(home.match(/<button[^>]*>全部任务/g)).toHaveLength(1);
    expect(home.indexOf('data-group="done"')).toBeLessThan(home.indexOf('>全部任务'));
    expect(home).not.toContain('aria-label="筛选"');
    // Pressing it is going to 全部.
    board.show('all');
    const all = render(board);
    const filters = /<div[^>]*role="group" aria-label="筛选">.*?<\/div>/s.exec(all)![0];
    expect([...filters.matchAll(/<label>([^<]+)<select/g)].map(match => match[1])).toEqual(['状态', '负责人', '项目', '目标']);
    const goal = /<label>目标<select[^>]*>(.*?)<\/select>/s.exec(filters)![1];
    expect([...goal.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)/g)].map(match => [match[1], match[2]]))
      .toEqual([['', '所有目标'], [site, '三月前把新版官网上线'], ['unassigned', '不在目标下的']]);
    // 全部 has no groups and no line over it: one list behind its filters, and nothing takes the reader to the home but going back.
    expect(all).not.toMatch(/data-group=|全部任务|按进度|按目标/);
    expect(all).not.toMatch(/<nav/);
    board.show('home');
    expect(render(board)).toContain('data-group="waiting"');
  });

  it('narrows the list of 全部 when a goal is chosen, says both numbers, and takes the filter off again with the others', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.show('all');
    board.filter = { ...board.filter, goal: billing };
    const html = render(board);
    expect(cards(html).map(row => row.title).sort())
      .toEqual(['把发票邮件换成中文模板', '把结算页的税费算法换成新规则', '接入新的短信服务商', '给导出功能补上 CSV 格式', '给订单库加每晚自动备份'].sort());
    expect(said(/<h2 class="[^"]*listTitle[^"]*">(.*?)<\/h2>/s.exec(html)![1])).toBe('全部筛选后 5 个，共 26 个');
    expect(/<option value="goal_sample_billing" selected="">/.test(html)).toBe(true);
    expect(button(html, '清掉筛选')).not.toContain('disabled');
    // Without a goal there is nothing to narrow by, and the filter is not offered.
    const bare = await boardOf(workSampleCases.nogoal);
    bare.show('all');
    expect(render(bare)).not.toContain('<label>目标<select');
  });

  it('is three things from the top: one line that says where things stand, the box in one row, and the list', async () => {
    const board = await boardOf(workSampleCases.multi);
    const html = render(board);
    const order = ['role="status">7 件在等你 · 8 件在做 · 1 件待认领<', 'aria-label="看法"', 'data-group="waiting"', 'data-group="doing"', 'data-group="unclaimed"', 'data-group="done"', '>全部任务'].map(mark => html.indexOf(mark));
    expect(order.every(at => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The box is not on the page until 「+ 新建」 is pressed (SPEC-UX4 1). It then sits under the line and over the list.
    expect(html).not.toMatch(/<form[^>]*aria-label="一句话派任务"/);
    // ① The line. What is on the reader and what is under way, in a sentence: it counts the tasks of 等你 and of 正在做.
    const bar = /<div class="[^"]*homeBar[^"]*">.*?<\/div><\/div>/s.exec(html)![0];
    expect(said(/<p class="[^"]*homeStatus[^"]*" role="status">(.*?)<\/p>/s.exec(bar)![1])).toBe('7 件在等你 · 8 件在做 · 1 件待认领');
    // What else there is to say is in the same line, as small buttons that open what they stand for: how many updates
    // were not read, and how many reminders there are. Then the way to make something, and the two ways to read the list.
    expect([...bar.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(match => said(match[1]))).toEqual(['7 条新动态', '1 条提醒', '+ 新建', '按进度', '按目标']);
    expect(bar.match(/class="[^"]*barNote[^"]*"[^>]*aria-expanded="false"/g)).toHaveLength(2);
    expect(bar).toMatch(/<\/button><\/div><\/span><\/div><\/div>$/);
    // Neither is drawn a second time as a banner over the page, until it is opened.
    expect(html).not.toMatch(/class="[^"]*catchUp[^"]*"|class="[^"]*problem[^"]*"|role="alert"/);
    expect(html.match(/7 条新动态/g)).toHaveLength(1);
    // Opened, each is what it was before this line: the list of updates, and the note with its way back to the real tasks.
    const open = render(board, { note: true });
    expect(open).toMatch(/class="[^"]*barNote[^"]*" data-tone="note" aria-expanded="true" aria-controls="work-notes">1 条提醒</);
    expect(said(/<div class="[^"]*problem[^"]*" data-tone="sample" role="status">.*?<\/div>/s.exec(open)![0])).toMatch(/^现在显示的是样例任务.*再试一次$/s);
    board.toggleCatchUp();
    expect(render(board)).toMatch(/<button type="button" class="[^"]*barNote[^"]*" aria-expanded="true" aria-controls="work-catch-up">7 条新动态<\/button>/);
    expect(render(board)).toMatch(/class="[^"]*catchUp[^"]*"/);
    board.toggleCatchUp();
    // ② The box, once opened: the field and the button that sends, and no line that explains it.
    board.setAdding('task');
    const form = /<form[^>]*aria-label="一句话派任务".*?<\/form>/s.exec(render(board))![0];
    expect(form).toMatch(/^<form[^>]*><input[^>]*><button[^>]*>派出去<\/button><\/form>$/);
    board.setAdding(undefined);
    // ③ The list: each group under a title that is a word and how many tasks are under it. 正在做 counts the task that is listed under another.
    expect([...html.matchAll(/<h2[^>]*class="[^"]*groupTitle[^"]*"[^>]*>(.*?)<span[^>]*>(.*?)<\/span><\/h2>/gs)].map(match => [match[1], match[2]]))
      .toEqual([['等你', '7 件'], ['正在做', '8 件'], ['待认领', '1 件'], ['刚做完', '9 件']]);
    for (const title of html.matchAll(/<h2[^>]*>(.*?)<\/h2>/gs)) expect(title[1]).not.toMatch(/<svg|<img/);
    // Nothing on the home is folded behind a summary, and the old three blocks are gone.
    expect(html).not.toMatch(/<details|data-block=/);
    // The sizes the page is laid out by: the line is 48px, the field and its button 40px, a title stays at the top while its rows scroll under it.
    const scss = readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8');
    const rule = (name: string) => new RegExp(`\\n\\.${name} \\{\\n(.*?)\\n\\}`, 's').exec(scss)![1];
    expect(rule('homeBar')).toContain('height: 48px;');
    expect(rule('dispatch')).toMatch(/\n {2}input \{[^}]*height: 40px;\n {2}\}\n {2}> button \{\n {4}height: 40px;/s);
    expect(scss).toMatch(/\.groupTitle,\n\.goalTitle \{\n {2}position: sticky;\n {2}z-index: 2;\n {2}top: calc\(-1 \* var\(--board-top\)\);[^}]*border-bottom: 1px solid var\(--line\);\n {2}background: var\(--board-ground\);\n\}/s);
    expect(rule('groupTitle')).toMatch(/color: var\(--secondary\);\n {2}font-size: 12px;/);
  });

  it('says where things stand with the part that counts nothing left out', async () => {
    const sample = workSample(NOW);
    const only = (...keep: string[]) => () => ({ ...sample, items: sample.items.filter(row => keep.includes(row.id)), goals: [], events: [], decisions: [] });
    const status = async (...keep: string[]) => said(/<p class="[^"]*homeStatus[^"]*" role="status">(.*?)<\/p>/s.exec(render(await boardOf(only(...keep))))![1]);
    expect(await status('work_sample_tax', 'work_sample_csv')).toBe('1 件在等你 · 1 件在做');
    expect(await status('work_sample_tax')).toBe('1 件在等你');
    expect(await status('work_sample_csv', 'work_sample_sms')).toBe('2 件在做');
    // Only something that was done: neither part counts anything.
    expect(await status('work_sample_safari')).toBe('现在没有等你的事');
  });

  it('by progress: 等你 and 正在做 whole, 刚做完 three rows and a line that shows the rest, and only tasks', async () => {
    const board = await boardOf(workSampleCases.multi);
    const home = workHome(board.tasks, board.data), html = render(board);
    const name = (rows: readonly WorkHomeRow[]) => rows.map(row => row.task.item.title);
    expect(titles(workGroup(html, 'waiting'))).toEqual(name(home.waiting));
    expect(titles(workGroup(html, 'doing'))).toEqual(name(home.doing));
    expect(titles(workGroup(html, 'waiting'))).toHaveLength(7);
    expect(titles(workGroup(html, 'doing'))).toHaveLength(7);
    expect(titles(workGroup(html, 'unclaimed'))).toEqual(['整理上季度的客户反馈']);
    // 刚做完: the three that were done last, and how many more there are.
    const done = workGroup(html, 'done');
    expect(titles(done)).toEqual(name(home.done).slice(0, 3));
    expect(done).toMatch(/<li class="[^"]*rowMore[^"]*"><button type="button" class="[^"]*link[^"]*">还有 6 件<\/button><\/li><\/ul><\/section>$/);
    // The line pressed, all nine are there and the line is not.
    const whole = workGroup(render(board, { more: true }), 'done');
    expect(titles(whole)).toEqual(name(home.done));
    expect(whole).not.toContain('还有');
    // Three or fewer: no such line.
    expect(workGroup(render(await boardOf()), 'done')).not.toContain('还有');
    expect(titles(workGroup(render(await boardOf()), 'done'))).toHaveLength(3);
    // No row is a goal, and no title is one: a goal is only what a row says it is for.
    expect(html).not.toMatch(/data-goal=|goalTitle|goalName/);
    for (const goal of board.data.goals) expect(titles(html), goal.title).not.toContain(goal.title);
    // The rail of a row is the group it is in.
    for (const group of ['waiting', 'doing', 'done'] as const)
      expect([...new Set(workRows(workGroup(html, group)).map(row => row.rail))]).toEqual([group]);
  });

  it('by progress, says 「现在没有等你的事」 in one light line when nothing waits, and draws no empty group', async () => {
    const sample = workSample(NOW);
    const one = (id: string) => () => ({ ...sample, items: sample.items.filter(row => row.id === id), goals: [], events: [], decisions: [] });
    // One task that is being done: nothing waits for the reader.
    const quiet = render(await boardOf(one('work_sample_csv')));
    expect(quiet).toMatch(/<p class="[^"]*quiet[^"]*" role="status">现在没有等你的事<\/p>/);
    expect(quiet).not.toContain('data-group="waiting"');
    expect(quiet.indexOf('aria-label="一句话派任务"')).toBeLessThan(quiet.indexOf('现在没有等你的事'));
    expect(quiet.indexOf('现在没有等你的事')).toBeLessThan(quiet.indexOf('data-group="doing"'));
    expect(titles(workGroup(quiet, 'doing'))).toEqual(['给导出功能补上 CSV 格式']);
    expect(quiet).not.toContain('data-group="done"');
    // One task that waits: nothing is under way, and 正在做 is not drawn with nothing in it.
    const waiting = render(await boardOf(one('work_sample_tax')));
    expect(waiting).toContain('data-group="waiting"');
    expect(waiting).not.toContain('现在没有等你的事');
    expect(waiting).not.toMatch(/data-group="(doing|done)"/);
    // The line is a paragraph of the weak colour, and no group with a title over nothing.
    expect(readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8')).toMatch(/\n\.quiet \{[^}]*color: var\(--secondary\);/s);
  });

  it('④ by goal: a group for every goal that is being worked on, its title the name of the goal and 「N 件等你 · 做完 X/Y」', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.setLens('goals');
    const host: WorkBoardHost = { openGoal() {} };
    const html = render(board, undefined, host), groups = goalGroups(html);
    // The order: the most waiting first, then by last action. The numbers: what waits under the goal, what was done of what counts.
    expect(groups.map(group => [group.id, group.title])).toEqual([
      [site, '三月前把新版官网上线4 件等你 · 做完 3/8'], [billing, '把结算服务做稳3 件等你 · 做完 0/5'], [reports, '弄清要不要自建报表做完 1/3'], [replies, '弄清客服要不要上自动回复'],
    ]);
    // They are what is under the goal: the rows of 等你 it has, and the tasks that name it, the cancelled one not counted.
    for (const group of groups) {
      const under = board.tasks.filter(task => task.goal?.id === group.id && task.state !== 'cancelled');
      const waits = workRows(group.group).filter(row => row.rail === 'waiting').length;
      const words = workHomeWords.goal(waits, under.filter(task => task.state === 'done').length, under.length);
      expect(group.title, group.id).toBe(`${board.data.goals.find(goal => goal.id === group.id)!.title}${words}`);
    }
    // No part that counts nothing: no 「0 件等你」, and no 「做完 0/0」 on the goal with no task.
    expect(html).not.toMatch(/>0 件等你|做完 0\/0/);
    // Then what is under no goal, followed by one link for the goals that are done or archived.
    expect([...html.matchAll(/data-group="([^"]*)"/g)].map(match => match[1])).toEqual(['goal', 'goal', 'goal', 'goal', 'loose']);
    expect(html.indexOf('data-group="loose"')).toBeLessThan(html.indexOf('另有 2 个做完或归档的目标'));
    // The title of a goal: a triangle that folds the group, the name as the way to the page of the goal, the numbers small at the far end.
    expect(/<h2[^>]*>.*?<\/h2>/s.exec(groups[0].group)![0]).toMatch(new RegExp('^<h2 class="[^"]*goalTitle[^"]*" data-rail="waiting">'
      + '<button type="button" class="[^"]*rowFold[^"]*" aria-expanded="true" aria-label="「三月前把新版官网上线」这一组"><svg[^>]*width="12" height="12"[^>]*aria-hidden="true"[^>]*>.*?</svg></button>'
      + '<button type="button" id="work-group-goal_sample_site" class="[^"]*goalName[^"]*">三月前把新版官网上线</button>'
      + '<span class="[^"]*groupCount[^"]*">4 件等你 · 做完 3/8</span></h2>$', 's'));
    // The rail of a title says whether something under it waits for the reader.
    expect(groups.map(group => /<h2[^>]*data-rail="([^"]*)"/.exec(group.group)![1])).toEqual(['waiting', 'waiting', 'doing', 'doing']);
    // With no page of a goal to open, the name is words and nothing to press.
    expect(goalGroups(render(board))[0].group).toMatch(/<span id="work-group-goal_sample_site" class="[^"]*goalName[^"]*">三月前把新版官网上线<\/span>/);
    // 4px of rail, the name at 16px and 600.
    const scss = readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8');
    expect(scss).toMatch(/\n\.goalTitle \{\n {2}min-height: 40px;\n {2}font-size: 16px;\n {2}font-weight: 600;\n\n {2}&::before \{[^}]*width: 4px;/s);
  });

  it('by goal: under each goal its tasks, not indented, what waits first, then what is under way, then three that were done', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.setLens('goals');
    const home = workHome(board.tasks, board.data), groups = goalGroups(render(board));
    for (const [at, group] of groups.entries()) {
      const rows = home.goals[at], seen = workRows(group.group);
      expect(seen.map(row => row.id), group.id).toEqual([...rows.waiting, ...rows.doing, ...rows.done.slice(0, 3)].map(row => row.task.item.id));
      // Waiting, then under way, then done.
      const rails = seen.map(row => ['waiting', 'doing', 'done'].indexOf(row.rail));
      expect([...rails].sort((a, b) => a - b), group.id).toEqual(rails);
      // The rows start where the rows of the other way start: none is set in under the name of its goal.
      for (const row of seen) expect(row.row, row.title).not.toContain('data-depth');
    }
    expect(groups.map(group => workRows(group.group).map(row => short(row.id)))).toEqual([
      ['publish', 'pricing', 'hero', 'notes', 'signup', 'pricing_page', 'pricing_copy', 'safari'], ['mail', 'backup', 'tax', 'csv', 'sms'], ['reports_build', 'reports_ask', 'reports_tools'], [],
    ]);
    // More than three were done under a goal: three rows, and the line that shows the rest of them.
    const safari = board.data.items.find(row => row.id === 'work_sample_safari')!;
    const busy = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: [...data.items, ...['a', 'b', 'c'].map((id, at) => ({ ...safari, id: `work_done_${id}`, title: `做完的第 ${id} 件`, closed: { ...safari.closed!, at: now - (at + 1) * 60_000 } }))] };
    });
    const first = goalGroups(render(busy))[0].group;
    expect(workRows(first).filter(row => row.rail === 'done').map(row => row.title)).toEqual(['做完的第 a 件', '做完的第 b 件', '做完的第 c 件']);
    expect(first).toMatch(/<li class="[^"]*rowMore[^"]*"><button type="button" class="[^"]*link[^"]*">还有 3 件<\/button><\/li><\/ul>/);
    expect(workRows(goalGroups(render(busy, { more: true }))[0].group).filter(row => row.rail === 'done')).toHaveLength(6);
    // The model says what a goal counts: the three more are done, and counted.
    expect(goalGroups(render(busy))[0].title).toBe('三月前把新版官网上线4 件等你 · 做完 6/11');
  });

  it('by goal: a goal with no task yet is a group that says so and offers the way to add the first one', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.setLens('goals');
    const empty = goalGroups(render(board))[3];
    expect(empty.id).toBe(replies);
    // No list under it: one light line, and the entry that puts the box under the goal.
    expect(empty.group).not.toMatch(/<ul|<li/);
    expect(empty.group).toMatch(/<\/h2><p class="[^"]*groupFoot[^"]*"><span>还没有任务<\/span><button type="button" class="[^"]*link[^"]*">在这件事下加一项<\/button><\/p><\/section>$/);
    // A goal alone on a board, with no task anywhere: by goal it is that group, and by progress there is no row for it.
    const alone = await boardOf(() => ({ ...workSampleCases.empty(NOW), goals: [workSampleCases.multi(NOW).goals[5]] }));
    alone.setLens('goals');
    expect(goalGroups(render(alone)).map(group => [group.id, group.title])).toEqual([[replies, '弄清客服要不要上自动回复']]);
    expect(said(goalGroups(render(alone))[0].group)).toBe('弄清客服要不要上自动回复还没有任务在这件事下加一项');
    alone.setLens('progress');
    expect(render(alone)).toContain('现在没有等你的事');
    // By progress a goal with no task is not a row of tasks, and the list names it after 正在做 (SPEC-UX4 12b 3).
    const progress = render(alone);
    expect(progress).toContain('data-bare');
    expect(progress).toContain('还没有任务的目标：');
    expect(said(progress)).toContain('弄清客服要不要上自动回复');
    // The first task sent from there is under the goal, and the group then counts and lists it like any other.
    alone.setLens('goals');
    const id = await alone.dispatch({ ...workDraftFromSentence('翻最近一百封客服邮件，按问题分类', alone.data), goalId: replies });
    expect(alone.data.items.find(row => row.id === id)!.goalId).toBe(replies);
    const sent = goalGroups(render(alone))[0];
    expect(sent.title).toBe('弄清客服要不要上自动回复做完 0/1');
    expect(titles(sent.group)).toEqual(['翻最近一百封客服邮件，按问题分类']);
    expect(sent.group).not.toContain('还没有任务');
    // The entry stays under a goal that has tasks: it is the one way to add a task under it from the home.
    expect(sent.group).toMatch(/<\/ul><p class="[^"]*groupFoot[^"]*"><button type="button" class="[^"]*link[^"]*">在这件事下加一项<\/button><\/p><\/section>$/);
  });

  it('by goal: says on a goal whose tasks are all over, and that is not marked done, that a conclusion is what it waits for (SPEC-UX2c §1)', async () => {
    // The goal of the sample that is done, marked 在做 again: its two tasks are done.
    const board = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, goals: data.goals.map(goal => goal.id === support ? { ...goal, status: 'active' as const, conclusion: undefined } : goal) };
    });
    board.setLens('goals');
    const group = goalGroups(render(board)).find(entry => entry.id === support)!;
    // It counts what was done and lists it, as what was done lately under it.
    expect(group.title).toBe('把客服邮箱迁到新域名做完 2/2');
    expect(titles(group.group)).toEqual(['把回信的签名换成新域名', '旧地址的来信自动转到新地址']);
    // It is not among the goals that are done.
    expect(workGroup(render(board, { doneGoals: true }), 'doneGoals')).not.toContain('把客服邮箱迁到新域名');
    // With those two done too long ago to be rows, and with a goal whose only task was cancelled, there is nothing to
    // list, and the group says what to do about the goal itself.
    const dropped = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: [...data.items, { ...data.items.find(item => item.id === 'work_sample_dark')!, id: 'work_dropped', title: '先问一圈客服', goalId: replies }] };
    });
    dropped.setLens('goals');
    const over = goalGroups(render(dropped)).find(entry => entry.id === replies)!;
    expect(said(over.group)).toBe('弄清客服要不要上自动回复下面的事都结束了，写个结论就能标记完成在这件事下加一项');
    expect(over.group).not.toMatch(/<ul|还没有任务/);
  });

  it('by goal: a goal that is done while a task under it is not over takes no group and is counted in the summary', async () => {
    const late = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: data.items.map(row => row.id === 'work_sample_search_cost' ? { ...row, closed: undefined } : row) };
    });
    late.setLens('goals');
    const html = render(late, { doneGoals: true });
    expect(goalGroups(html).map(entry => entry.id)).not.toContain(search);
    expect(titles(html)).not.toContain('估换一套搜索要多久');
    expect(html).toContain('另有 2 个做完或归档的目标');
  });

  it('③ by goal: the tasks that name no goal are one group, 没归到目标, after the goals, and it is not drawn with nothing in it', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.setLens('goals');
    const html = render(board), loose = workGroup(html, 'loose');
    expect(said(/<h2[^>]*>(.*?)<\/h2>/s.exec(loose)![1])).toBe('没归到目标5 件');
    // It is a title like the ones of the other way: a word and a number, nothing to fold. The number counts the task listed under another.
    expect(/<h2[^>]*>.*?<\/h2>/s.exec(loose)![0]).toMatch(/^<h2 id="work-group-loose" class="[^"]*groupTitle[^"]*">没归到目标<span class="[^"]*groupCount[^"]*">5 件<\/span><\/h2>$/);
    expect(workRows(loose).map(row => [short(row.id), row.rail])).toEqual([['shifts', 'doing'], ['onboarding', 'doing'], ['feedback', 'unclaimed'], ['shifts_rule', 'done']]);
    // Every row of it names no goal, and no row of a goal's group does.
    for (const row of workRows(loose)) expect(board.data.items.find(item => item.id === row.id)!.goalId, row.title).toBe('');
    for (const group of goalGroups(html)) for (const row of workRows(group.group)) expect(board.data.items.find(item => item.id === row.id)!.goalId, row.title).toBe(group.id);
    // It is after every goal that is being worked on, and before the summary of done or archived goals.
    expect(html.lastIndexOf('data-group="goal"')).toBeLessThan(html.indexOf('data-group="loose"'));
    expect(html.indexOf('data-group="loose"')).toBeLessThan(html.indexOf('另有 2 个做完或归档的目标'));
    // A task that is taken out of its goal is there the next time the home is drawn.
    board.open('work_sample_hero');
    expect(await board.setGoal(board.task!, '')).toBe(true);
    board.show('home');
    expect(workRows(workGroup(render(board), 'loose')).map(row => short(row.id))).toEqual(['hero', 'shifts', 'onboarding', 'feedback', 'shifts_rule']);
    expect(goalGroups(render(board))[1].title).toBe('三月前把新版官网上线3 件等你 · 做完 3/7');
    // With no goal at all everything is in it, and with every task under a goal it is not drawn.
    const bare = await boardOf(workSampleCases.nogoal);
    bare.setLens('goals');
    expect([...render(bare).matchAll(/data-group="([^"]*)"/g)].map(match => match[1])).toEqual(['loose']);
    expect(said(/<h2[^>]*>(.*?)<\/h2>/s.exec(workGroup(render(bare), 'loose'))![1])).toBe('没归到目标13 件');
    const sample = workSample(NOW);
    const under = await boardOf(() => ({ ...sample, items: sample.items.filter(row => row.goalId) }));
    under.setLens('goals');
    expect(render(under)).not.toMatch(/data-group="loose"|没归到目标/);
  });

  it('by goal: goals that are done become one quiet link to the goal page', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.setLens('goals');
    const host: WorkBoardHost = { openGoal() {} };
    const summary = render(board, undefined, host);
    expect(summary).toMatch(/<button type="button" class="[^"]*link[^"]*">另有 2 个做完或归档的目标<\/button>/);
    expect(summary).not.toMatch(/data-group="doneGoals"|做完的目标/);
    const whole = board.data.goals.find(row => row.id === search)!.conclusion!;
    expect(whole).toBe('不换：搜索慢是因为索引一天才重建一次，改成每小时重建就够了。换一套要三周，还得重做权限，不值。');
    // Two lines: the name, and the first sentence of the conclusion. The whole of it is on the page of the goal.
    expect(summary).not.toContain('不换：搜索慢是因为索引一天才重建一次');
    expect(summary).not.toMatch(/data-goal="goal_sample_search"/);
    expect(summary).not.toContain('换一套要三周');
    // The row is the way to the page of the goal; where there is no such page it is nothing to press.
    expect(summary).toContain('另有 2 个做完或归档的目标');
    expect(render(board, { doneGoals: true })).not.toContain('data-group="doneGoals"');
    // The tasks that were done under it lately are not lost by this way of reading: they open under its row, set in like the tasks below a task.
    expect(workRows(summary).some(row => row.id === 'work_sample_search_cost')).toBe(false);
    expect(summary).not.toContain('「弄清站内搜索要不要换」这一组');
    const under = workRows(render(board, { doneGoals: true, expanded: [search] }, host));
    expect(under.map(row => row.id)).not.toContain('work_sample_search_cost');
    // A goal none of whose tasks is a row of the home has nothing to open.
    const safari = board.data.items.find(row => row.id === 'work_sample_safari')!;
    const old = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: [...data.items, ...Array.from({ length: 10 }, (_, at) => ({ ...safari, id: `work_done_${at}`, closed: { ...safari.closed!, at: now - at * 1000 } }))] };
    });
    old.setLens('goals');
    const none = render(old, { doneGoals: true, expanded: [search, support] });
    expect(none).toContain('另有 2 个做完或归档的目标');
    expect(none).not.toMatch(/data-goal="goal_sample_(search|support)"/);
    // With no goal that is done there is no such link.
    const plain = await boardOf();
    plain.setLens('goals');
    expect(render(plain)).not.toMatch(/另有 \d+ 个做完或归档的目标/);
  });

  it('② by goal omits tasks of done or archived goals while progress keeps every task', async () => {
    for (const sampleOf of [workSample, workSampleCases.nogoal, workSampleCases.multi]) {
      const board = await boardOf(sampleOf);
      const seen = (lens: 'progress' | 'goals') => {
        board.setLens(lens);
        const open = workPlace(board, 'mine');
        return [...new Set(workRows(render(board, open)).map(row => row.id))].sort();
      };
      const byProgress = seen('progress'), byGoals = seen('goals');
      const expectedByGoal = board.tasks.filter(task => task.state !== 'cancelled' && (!task.goal || (task.goal.status === 'active' && !task.goal.archivedAt))).map(task => task.item.id).sort();
      expect(byGoals).toEqual(expectedByGoal);
      // Every task that is not over, and every one that was done: the cancelled one is the only task of the samples that is no row.
      expect(byProgress).toEqual(board.tasks.filter(task => task.state !== 'cancelled').map(task => task.item.id).sort());
      expect(board.tasks.filter(task => task.state === 'cancelled').map(task => task.item.id)).toEqual(['work_sample_dark']);
    }
    // As it is first drawn, nothing opened: every task that is not over is a row either way, but for the one below a task of 正在做, which is under that row.
    const board = await boardOf(workSampleCases.multi);
    for (const lens of ['progress', 'goals'] as const) {
      board.setLens(lens);
      const rows = new Set(workRows(render(board)).map(row => row.id));
      expect(board.tasks.filter(task => task.state !== 'done' && task.state !== 'cancelled' && !rows.has(task.item.id)).map(task => short(task.item.id)), lens).toEqual(['shifts_job']);
    }
  });

  it('⑤ says on the second line of a row why, what for, and when: by progress what for is the goal, by goal it is the project', async () => {
    const board = await boardOf(workSampleCases.multi);
    const goals = board.data.goals.map(goal => goal.title);
    const html = render(board);
    // 等你, by progress: the reason, the name of the goal, the time. Every row of it names its goal.
    expect(workRows(workGroup(html, 'waiting')).map(row => second(row.row))).toEqual([
      '全部检查已通过，等你确认完成 · 把结算服务做稳 · 6 小时前',
      '有一条决定等你 · 交给阿青 · 三月前把新版官网上线 · 4 小时前',
      '上一轮失败：执行器太久没有回话 · 把结算服务做稳 · 3 小时前',
      '有一条决定等你 · 把结算服务做稳 · 40 分钟前',
      '等你检查：你，第 3 条要在真机上看，阿青没有真机 · 三月前把新版官网上线 · 4 小时前 · 含 2 件子任务',
      '第 2 版成果还有 2 条检查没看 · 三月前把新版官网上线 · 20 分钟前',
      '你负责，还没有开始 · 三月前把新版官网上线 · 5 小时前',
    ]);
    for (const row of workRows(workGroup(html, 'waiting'))) {
      const task = board.tasks.find(entry => entry.item.id === row.id)!;
      expect(/<span class="[^"]*rowPlace[^"]*">([^<]*)<\/span>/.exec(row.row)![1], row.title).toBe(task.goal!.title);
    }
    // A task under no goal says the project it is done in, and one that has neither says nothing there: no gap, no second dot.
    expect(second(rowOf(html, '给值班表加自动排班'))).toBe('阿青负责，还没有开始 · 内部工具 · 2 小时前 · 含 2 件子任务');
    expect(second(rowOf(html, '整理新人入职要办的事'))).toBe('阿青负责，还没有开始 · 9 小时前');
    expect(rowOf(html, '整理新人入职要办的事')).not.toMatch(/rowPlace/);
    // By goal: the name of the goal is over the group, and the row says the project. No row says the name of any goal.
    board.setLens('goals');
    const byGoal = render(board, workPlace(board, 'mine'));
    for (const group of goalGroups(byGoal)) for (const row of workRows(group.group)) {
      const task = board.tasks.find(entry => entry.item.id === row.id)!;
      expect(/<span class="[^"]*rowPlace[^"]*">([^<]*)<\/span>/.exec(row.row)?.[1], row.title).toBe(task.project?.name);
      for (const goal of goals) expect(second(row.row), row.title).not.toContain(goal);
      expect(/title="([^"]*)"/.exec(row.row)![1], row.title).not.toContain(task.goal!.title);
    }
    expect(goalGroups(byGoal)[1].id).toBe(billing);
    expect(workRows(goalGroups(byGoal)[1].group).map(row => second(row.row))).toEqual([
      '全部检查已通过，等你确认完成 · 结算服务 · 6 小时前',
      '上一轮失败：执行器太久没有回话 · 结算服务 · 3 小时前',
      '有一条决定等你 · 结算服务 · 40 分钟前',
      '执行器正在做 · 交给阿青 · 结算服务 · 6 分钟前',
      '等外部：短信服务商，正式签名还没批下来，测试签名发不到真实手机 · 交给阿青 · 结算服务 · 3 小时前',
    ]);
    // In no project, under a goal: the reason and the time.
    expect(workRows(goalGroups(byGoal)[2].group).map(row => second(row.row))).toEqual(['执行器正在做 · 交给阿青 · 50 分钟前', '阿青负责，还没有开始 · 20 小时前', '阿青判定做完 · 3 天前']);
    // The time is how long ago, and nothing before it says what it is the time of.
    for (const row of workRows(`${html}${byGoal}`)) expect(second(row.row), row.title).toMatch(/(?:^| · )(?:刚刚|\d+ (?:分钟|小时|天)前)(?: · 含 \d+ 件子任务)?$/);
    // It is one run of words with a dot between its parts: spans in a line, no columns, no picture of who.
    const parts = /<span class="[^"]*rowMeta[^"]*">(.*?<\/span>)<\/span><\/button>/s.exec(rowOf(html, '官网首页首屏改版'))![1];
    expect(parts.replace(/class="[^"]*?_?(row[A-Za-z]+)_[^"]*"/g, 'class="$1"')).toBe('<span class="rowWhy" data-yours="true">第 2 版成果还有 2 条检查没看</span><span class="rowDot"> · </span>'
      + '<span class="rowPlace">三月前把新版官网上线</span><span class="rowDot"> · </span><span class="rowFact">20 分钟前</span>');
    expect(`${html}${byGoal}`).not.toMatch(/<img|avatar|负责人：/);
  });

  it('⑥ makes every row two lines and never a third, with no word of its state on it', async () => {
    const scss = readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8');
    const rule = (name: string) => new RegExp(`\\n\\.${name} \\{\\n(.*?)\\n\\}`, 's').exec(scss)![1];
    for (const sampleOf of [workSample, workSampleCases.nogoal, workSampleCases.multi]) {
      const board = await boardOf(sampleOf);
      for (const lens of ['progress', 'goals'] as const) {
        board.setLens(lens);
        const rows = workRows(render(board, workPlace(board, 'mine')));
        expect(rows.length).toBeGreaterThan(12);
        for (const row of rows) {
          const task = board.tasks.find(entry => entry.item.id === row.id)!;
          // What a row is made of: the triangle where tasks are below it, the two lines, and the one thing at the far end.
          const shape = row.row.replace(/<svg.*?<\/svg>/gs, '').replace(/ (?:title|aria-label|aria-controls)="[^"]*"/g, '');
          expect(shape, row.title).toMatch(new RegExp('^<li class="[^"]*" data-task="[^"]*" data-state="[^"]*" data-rail="[^"]*"(?: data-depth="\\d")?>'
            + '(?:<button type="button" class="[^"]*rowFold[^"]*" tabindex="-1" aria-expanded="(?:true|false)"></button>)?'
            + '<button type="button" class="[^"]*rowMain[^"]*" data-row="[^"]*" tabindex="(?:0|-1)"><span class="[^"]*rowTitle[^"]*">[^<]*</span><span class="[^"]*rowMeta[^"]*">.*?</span></button>'
            + '(?:<button type="button" class="[^"]*rowConfirm[^"]*" tabindex="-1">确认完成</button>|<button type="button" class="[^"]*rowPeek[^"]*" tabindex="-1" aria-expanded="false"><span aria-hidden="true">›</span></button>)</li>$', 's'));
          // The lines are the two spans of the main part, and there is nothing else in it that makes a line.
          const main = /<button type="button" class="[^"]*rowMain[^"]*"[^>]*>(.*?)<\/button>/s.exec(row.row)![1];
          expect(main.match(/<span class="[^"]*(?:rowTitle|rowMeta)[^"]*">/g), row.title).toHaveLength(2);
          expect(main, row.title).not.toMatch(/<(?:p|div|br|ul|li|details|summary)[\s>]/);
          // Inside the second line there are only spans and the quotation of what an executor said, all of them in the line.
          expect([...new Set([...main.matchAll(/<([a-z]+)[\s>]/g)].map(match => match[1]))].filter(tag => tag !== 'span' && tag !== 'q'), row.title).toEqual([]);
          // No word of its state: nothing drawn as one, and none of the words in what the row says, but for the sentence
          // of the task contract that says why, which is shown as it was given (「有一条决定等你」).
          expect(row.row, row.title).not.toMatch(/class="[^"]*(?:state|badge|owner|address)[^"]*"/);
          const text = said(row.row), why = `${task.why}${task.plain || ''}${task.closedBy}`;
          expect(reason(row.row), row.title).toBe(why);
          const rest = `${said(/<span class="[^"]*rowTitle[^"]*">.*?<\/span>/s.exec(row.row)![0])}|${second(row.row).slice(why.length)}|${text.slice(text.indexOf(second(row.row)) + second(row.row).length)}`;
          for (const word of ['等你', '在进行', '正在做', '最后动作', '刚做完', '待认领', '已做完']) {
            if (!task.item.title.includes(word)) expect(rest, `${row.title}: ${word}`).not.toContain(word);
          }
          expect(text, row.title).not.toMatch(/在进行|最后动作/);
          // The whole of both lines is what shows on hover, for the row that was cut short.
          // What an executor said is set apart as a quotation: on the row by the marks of a <q>, in plain words by 「」.
          const whole = said(/<span class="[^"]*rowMeta[^"]*">(.*?<\/span>)<\/span><\/button>/s.exec(row.row)![1].replace(/<q[^>]*>/g, '「').replace(/<\/q>/g, '」'));
          expect(/<button type="button" class="[^"]*rowMain[^"]*" title="([^"]*)"/.exec(row.row)![1].replace(/&quot;/g, '"').replace(/&#x27;/g, '\'').replace(/&amp;/g, '&'), row.title)
            .toBe(`${task.item.title}\n${whole}`);
        }
      }
    }
    // The height is fixed, each line is one line that is cut with an ellipsis, and the two are 15px and 12px.
    expect(rule('row')).toMatch(/display: flex;\n {2}align-items: center;\n {2}height: 52px;/);
    expect(rule('rowTitle')).toMatch(/overflow: hidden;\n {2}font-size: 15px;\n {2}font-weight: 500;\n {2}line-height: 20px;\n {2}text-overflow: ellipsis;\n {2}white-space: nowrap;/);
    expect(rule('rowMeta')).toMatch(/overflow: hidden;\n {2}color: var\(--secondary\);\n {2}font-size: 12px;\n {2}font-weight: 400;\n {2}line-height: 16px;\n {2}white-space: nowrap;/);
    // The rail is 3px: the reader's colour, the colour of what is under way, and grey for what is over.
    expect(rule('row')).toMatch(/&::before \{[^}]*width: 3px;\n {4}background: var\(--board-over\);[^}]*\}\n {2}&\[data-rail='waiting'\]::before \{\n {4}background: var\(--board-you\);\n {2}\}\n {2}&\[data-rail='doing'\]::before \{\n {4}background: var\(--board-doing\);/s);
    // The line between two rows starts where the titles start.
    expect(rule('row')).toMatch(/& \+ &::after,[^}]*inset-inline: var\(--board-gutter\) 0;/s);
  });

  it('puts one thing at the far end of a row: the reader\'s word where every check passed, and otherwise the mark that opens the preview', async () => {
    const board = await boardOf(workSampleCases.multi);
    const html = render(board);
    const end = (row: string) => row.slice(row.indexOf('</button>', row.indexOf('rowMain')) + '</button>'.length, -'</li>'.length);
    // The one task of 等你 with every check of its newest result passed.
    const ready = workRows(html).filter(row => /rowConfirm/.test(row.row));
    expect(ready.map(row => [short(row.id), row.rail])).toEqual([['mail', 'waiting']]);
    expect(end(ready[0].row)).toMatch(/^<button type="button" class="[^"]*primary[^"]*rowConfirm[^"]*" tabindex="-1">确认完成<\/button>$/);
    // Every other row: the mark, named for whoever does not see it, and nothing else.
    for (const row of workRows(html).filter(entry => entry.id !== 'work_sample_mail'))
      expect(end(row.row), row.title).toMatch(new RegExp(`^<button type="button" class="[^"]*rowPeek[^"]*" tabindex="-1" aria-expanded="false" aria-controls="work-peek-[^"]*" aria-label="「${row.title}」的预览"><span aria-hidden="true">›</span></button>$`));
    // Pressing the word is what 「确认完成」 always was: the task is done, and is a row of 刚做完.
    const mail = board.tasks.find(task => task.item.id === 'work_sample_mail')!;
    expect(await board.complete(mail)).toBe(true);
    const after = render(board);
    expect(titles(workGroup(after, 'waiting'))).not.toContain(mail.item.title);
    expect(workRows(workGroup(after, 'done'))[0]).toMatchObject({ id: 'work_sample_mail', rail: 'done' });
    expect(after).not.toMatch(/rowConfirm/);
    expect(said(/<p class="[^"]*homeStatus[^"]*" role="status">(.*?)<\/p>/s.exec(after)![1])).toBe('6 件在等你 · 8 件在做 · 1 件待认领');
    // The whole row is the way into the task, and the source says what each of the three does.
    const source = readFileSync('desktop/renderer/app/components/work-home.tsx', 'utf8');
    expect(source).toContain('onClick={() => board.open(id)}');
    expect(source).toContain('onClick={() => void board.complete(task)}>{words.confirm}</button>');
    expect(source).toContain('onClick={() => board.peek(key)}>');
  });

  it('⑦ opens the preview of a row under it and shuts it again, one at a time', async () => {
    const board = await boardOf(workSampleCases.multi);
    const peeks = (html: string) => [...html.matchAll(/<div id="work-peek-([^"]*)" class="[^"]*peek[^"]*" role="group" aria-label="([^"]*)">(.*?)<\/div>/gs)].map(([, key, label, inner]) => ({ key, label, inner }));
    expect(board.peekId).toBe('');
    expect(peeks(render(board))).toEqual([]);
    // Space on a row, or its mark, is `peek` with where the row is.
    board.peek('waiting:work_sample_pricing');
    const open = render(board), [first] = peeks(open);
    expect(peeks(open)).toHaveLength(1);
    expect(first).toMatchObject({ key: 'waiting:work_sample_pricing', label: '「定价页换成新版三档价格」的预览' });
    // It is inside its row, after the mark, which says that it is open: the rows around it are where they were.
    expect(rowOf(open, '定价页换成新版三档价格')).toMatch(/aria-expanded="true" aria-controls="work-peek-waiting:work_sample_pricing"[^>]*><span aria-hidden="true">›<\/span><\/button><div id="work-peek-waiting:work_sample_pricing"/);
    expect(titles(open)).toEqual(titles(render(await boardOf(workSampleCases.multi))));
    // What it says: the newest report of an execution, how many checks passed, and the way into the task.
    expect(first.inner).toMatch(/^<p class="[^"]*peekSaid[^"]*">定价页已经换成新版三档价格：九个价格和价目表逐个对过，每一档下面都列了功能。手机上的排版我只在模拟窗口里看过，真机请你看一眼。<\/p><p class="[^"]*peekFoot[^"]*"><span>检查 2\/3 通过<\/span><button type="button" class="[^"]*link[^"]*" tabindex="-1">打开详情<\/button><\/p>$/);
    // Another row: the first shuts, and one is open.
    board.peek('waiting:work_sample_hero');
    expect(peeks(render(board)).map(peek => peek.key)).toEqual(['waiting:work_sample_hero']);
    expect(said(peeks(render(board))[0].inner)).toBe('Claude：Claude 交了第 2 版成果\n改了 3 个文件。检查 1/3 通过打开详情');
    expect(rowOf(render(board), '定价页换成新版三档价格')).toContain('aria-expanded="false"');
    // The same row again, as Space a second time or Esc: none is open.
    board.peek('waiting:work_sample_hero');
    expect(board.peekId).toBe('');
    expect(peeks(render(board))).toEqual([]);
    // A row that offers the reader's word has no mark, and Space opens its preview all the same.
    board.peek('waiting:work_sample_mail');
    expect(peeks(render(board)).map(peek => [peek.key, said(peek.inner)])).toEqual([['waiting:work_sample_mail', 'Codex：Codex 交了第 1 版成果\n改了 2 个文件。检查 2/2 通过打开详情']]);
    expect(rowOf(render(board), '把发票邮件换成中文模板')).toMatch(/确认完成<\/button><div id="work-peek-waiting:work_sample_mail"/);
    // A task that is listed twice has a preview where it was asked for: under the task it is below, and not on its own row.
    board.peek('doing:work_sample_shifts:work_sample_shifts_rule');
    const twice = render(board, { expanded: ['work_sample_shifts'], more: true });
    expect(workRows(twice).filter(row => row.id === 'work_sample_shifts_rule').map(row => [row.rail, /data-depth/.test(row.row), /role="group"/.test(row.row)])).toEqual([['done', true, true], ['done', false, false]]);
    // Nothing reported yet, and nothing to check.
    expect(said(peeks(twice)[0].inner)).toBe('还没有执行回报检查 0/1 通过打开详情');
    // It shuts when the reader goes somewhere else: the other way of reading, a task, another page.
    board.setLens('goals');
    expect(board.peekId).toBe('');
    board.peek(`${site}:work_sample_hero`);
    expect(peeks(render(board)).map(peek => peek.key)).toEqual([`${site}:work_sample_hero`]);
    board.open('work_sample_hero');
    expect(board.peekId).toBe('');
    board.show('home');
    board.peek(`${site}:work_sample_hero`);
    board.show('all');
    expect(board.peekId).toBe('');
    // The keys, in the source: Space on the row opens and shuts it and does not press the row, Esc shuts it.
    const source = readFileSync('desktop/renderer/app/components/work-home.tsx', 'utf8');
    expect(source).toContain("if (event.key === ' ') { event.preventDefault(); board.peek(key); }");
    expect(source).toContain("if (event.key === ' ') event.preventDefault();");
    expect(source).toContain("if (event.key === 'Escape' && peeked) { event.stopPropagation(); board.peek(key); }");
    // It hangs under the row, over the rows that follow, and takes no room in the list.
    const scss = readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8');
    expect(/\n\.peek \{\n(.*?)\n\}/s.exec(scss)![1]).toMatch(/position: absolute;\n {2}z-index: 3;\n {2}inset-block-start: calc\(100% - 4px\);/);
    expect(/\n\.peekSaid \{\n(.*?)\n\}/s.exec(scss)![1]).toContain('-webkit-line-clamp: 3;');
  });

  it('⑦ says in a preview no more than the first three lines of the newest report, and counts the checks of the newest result', () => {
    const data = workSampleCases.multi(NOW), tasks = tasksOf(data);
    const of = (id: string, from: WorkBoardData = data) => workPeek(from, workTaskView(from, from.items.find(row => row.id === id)!));
    // A result that was registered with a summary is said by it.
    expect(of('work_sample_pricing')).toEqual({ lines: ['定价页已经换成新版三档价格：九个价格和价目表逐个对过，每一档下面都列了功能。手机上的排版我只在模拟窗口里看过，真机请你看一眼。'], passed: 2, total: 3 });
    // Any other report by what the update says: who, what, and the detail.
    expect(of('work_sample_hero')).toEqual({ lines: ['Claude：Claude 交了第 2 版成果', '改了 3 个文件。'], passed: 1, total: 3 });
    expect(of('work_sample_backup')).toEqual({ lines: ['Codex：第 1 轮没有交成果', '执行器太久没有回话。可以再执行一轮；连着两次就看看执行器日志'], passed: 0, total: 2 });
    // No execution reported anything: no line. A task with no check counts none.
    expect(of('work_sample_tax')).toEqual({ lines: [], passed: 0, total: 2 });
    expect(of('work_sample_dark')).toEqual({ lines: [], passed: 0, total: 0 });
    // A summary of five lines, some of them blank: the first three that say something.
    const pricing = data.items.find(row => row.id === 'work_sample_pricing')!;
    const long = { ...data, items: data.items.map(row => row === pricing ? { ...pricing, deliveries: pricing.deliveries!.map(delivery => ({ ...delivery, summary: '一\n\n  二  \n三\n四\n五' })) } : row) };
    expect(of('work_sample_pricing', long).lines).toEqual(['一', '二', '三']);
    // The newest report is the one that counts: an update that is no report, after it, does not change what is said.
    const last = data.events.filter(event => event.workId === 'work_sample_hero').at(-1)!;
    const later = { ...data, events: [...data.events, { ...last, id: 'event_later', seq: last.seq + 1000, type: 'note_added' as const }] };
    expect(of('work_sample_hero', later).lines).toEqual(of('work_sample_hero').lines);
    expect(tasks.every(task => workPeek(data, task).lines.length <= 3)).toBe(true);
  });

  it('says 「含 N 件子任务」 at the end of the second line of a task with tasks below it, and opens them in place, set in, as the same rows', async () => {
    const board = await boardOf(workSampleCases.multi);
    const folded = render(board);
    const top = rowOf(folded, '给值班表加自动排班');
    expect(second(top)).toMatch(/ · 含 2 件子任务$/);
    // The triangle is before the lines, in the room the rows keep left of their titles, and is what opens them: the row itself opens the task.
    expect(top).toMatch(/^<li[^>]*><button type="button" class="[^"]*rowFold[^"]*" tabindex="-1" aria-expanded="false" aria-label="「给值班表加自动排班」的子任务"><svg[^>]*width="12" height="12"[^>]*aria-hidden="true"[^>]*>.*?<\/svg><\/button><button type="button" class="[^"]*rowMain/s);
    expect(titles(workGroup(folded, 'doing'))).not.toContain('每周一早上自动跑一次排班');
    // A task with nothing below it has neither.
    expect(rowOf(folded, '整理上季度的客户反馈')).not.toMatch(/子任务|rowFold/);
    // Open: the tasks below it follow it, whatever they wait for, each set in by one step, and the next row is where it was.
    const list = workRows(workGroup(render(board, { expanded: ['work_sample_shifts'] }), 'doing'));
    const at = list.findIndex(row => row.title === '给值班表加自动排班');
    expect(list[at].row).toContain('aria-expanded="true"');
    expect(list.slice(at + 1, at + 4).map(row => [row.title, row.rail, /data-depth="(\d)"/.exec(row.row)?.[1]]))
      .toEqual([['把排班规则写成配置', 'done', '1'], ['每周一早上自动跑一次排班', 'doing', '1'], ['估自建要多久', 'doing', undefined]]);
    // They are rows like any other: the same parts, in the same order, and a rail of their own.
    const shape = (row: string) => row.replace(/>[^<]+</g, '><').replace(/ (?:title|aria-label|aria-controls|data-[a-z]+)="[^"]*"/g, '');
    expect(shape(list[at + 2].row)).toBe(shape(rowOf(folded, '注册页换成新版表单')));
    // 16px a step.
    const scss = readFileSync('desktop/renderer/app/components/work-board.module.scss', 'utf8');
    expect(scss).toMatch(/&\[data-depth='1'\] \{\n {4}padding-inline-start: calc\(var\(--board-gutter\) \+ 16px\);/);
    // In 等你 too: the task that waits lists what is below it, and they were done.
    const waiting = workRows(workGroup(render(board, { expanded: ['work_sample_pricing'] }), 'waiting'));
    expect(waiting.filter(row => /data-depth/.test(row.row)).map(row => [short(row.id), row.rail])).toEqual([['pricing_copy', 'done'], ['pricing_page', 'done']]);
    expect(waiting.filter(row => !/data-depth/.test(row.row))).toHaveLength(7);
    // Counted are the tasks below it however deep, the cancelled ones left out; a task below one of those opens under the same row, a step further in.
    const job = board.data.items.find(row => row.id === 'work_sample_shifts_job')!;
    const deep = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, items: [...data.items, { ...job, id: 'work_deeper', title: '排班跑完发一条通知', parentId: job.id }] };
    });
    expect(second(rowOf(render(deep), '给值班表加自动排班'))).toMatch(/ · 含 3 件子任务$/);
  });

  it('adds a task under a goal from its group: the box says which goal, sends the task under it with no project, and forgets the goal (SPEC-D1 §3)', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.setLens('goals');
    const form = (html: string) => /<form[^>]*aria-label="一句话派任务".*?<\/form>/s.exec(html)![0];
    // The box is not on the page until it is opened, and it offers no goal to pick: nothing in it names one until the entry under a goal was pressed.
    expect(render(board)).not.toMatch(/aria-label="一句话派任务"/);
    board.setAdding('task');
    expect(form(render(board))).not.toMatch(/<select|目标/);
    const under = form(render(board, { under: reports }));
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
    expect(workHome(board.tasks, board.data).goals.find(group => group.goal.id === reports)).toMatchObject({ total: 4, finished: 1 });
    expect(goalGroups(render(board)).find(group => group.id === reports)!.title).toBe('弄清要不要自建报表做完 1/4');
    // Sent from the box alone it is under no goal.
    const plain = await board.dispatch(workDraftFromSentence('整理一下上周的会议记录', board.data));
    expect(board.data.items.find(row => row.id === plain)!.goalId).toBe('');
    expect(titles(workGroup(render(board), 'loose'))).toContain('整理一下上周的会议记录');
    // The source: the group asks, the board keeps which goal, the box takes it and gives it up once the task is sent.
    const home = readFileSync('desktop/renderer/app/components/work-home.tsx', 'utf8');
    expect(home).toContain("const add = onAdd && goal.status === 'active';");
    expect(home).toContain('{add && <button type="button" className={styles.link} onClick={() => onAdd(id)}>{words.add}</button>}');
    const page = readFileSync('desktop/renderer/app/components/work-board.tsx', 'utf8');
    expect(page).toContain("const underGoal = data.goals.find(goal => goal.id === under && goal.status === 'active');");
    expect(page).toContain('goal={underGoal}');
    expect(page).toContain("onDropGoal={() => setUnder('')}");
    expect(page).toContain("onAdd={id => { setUnder(id); board.setAdding('task'); }}");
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

  it('names the project on a row of the home as words, and on a card of 全部 as the way to 全部 narrowed to it; nothing asks for one', async () => {
    const board = await boardOf(workSampleCases.nogoal);
    const html = render(board);
    // With no goal, what a task is for is the project it is done in: plain words in the second line.
    expect(rowOf(html, '把结算页的税费算法换成新规则')).toMatch(/<span class="[^"]*rowPlace[^"]*">结算服务<\/span>/);
    expect(rowOf(html, '整理上季度的客户反馈')).not.toMatch(/rowPlace/);
    expect(html).not.toMatch(/aria-label="一句话派任务"/);
    board.setAdding('task');
    const form = /<form[^>]*aria-label="一句话派任务".*?<\/form>/s.exec(render(board))![0];
    expect(form).not.toMatch(/<select|项目|目标/);
    // On 全部 the word is a button, and pressing it is `showProject`: 全部, with that project chosen and nothing else narrowed.
    board.show('all');
    expect(cards(render(board)).find(row => row.title === '把结算页的税费算法换成新规则')!.html)
      .toMatch(/<button type="button" class="[^"]*address[^"]*" title="\/Users\/you\/Projects\/billing" aria-label="在「结算服务」里做。点开看这个项目的任务">结算服务<\/button>/);
    board.showProject('proj_sample_billing');
    expect(board.page).toBe('all');
    expect(board.filter).toEqual({ state: 'open', owner: '', project: 'proj_sample_billing', goal: '' });
    const all = render(board);
    expect(cards(all)).toHaveLength(5);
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
    expect(html).toContain('这里放你和 Being 手上的事。可以在对话里交代给 Being，也可以自己新建一件事或一个目标。不管谁做，Being 都看得到进度。');
    expect(html.match(/<h2/g)).toBeNull();
    expect(html).toMatch(/<button[^>]*class="[^"]*primary[^"]*"[^>]*>\+ 新建<\/button>/);
    expect(html).not.toMatch(/aria-label="一句话派任务"/);
    // The box, once that button is pressed: the sentence to copy from, and the one line on what it is taken apart into.
    board.setAdding('task');
    const opened = render(board);
    expect(opened).toContain('placeholder="把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完"');
    expect(opened).toContain('<p>这句话会被拆成三样：谁来做、怎么算做完、在哪个目录里做。缺的可以之后补。</p>');
    // Nothing else on the shut page: no line over it, no group, no list, no way to 全部, and nothing that says to add a project first.
    expect(html).not.toMatch(/data-group=|<ul|<details|全部任务|项目|按进度|现在没有/);
    expect(html.match(/<button/g)).toHaveLength(1);
    // The link shows the samples.
    board.showSample();
    expect(board.mode).toBe('sample');
    expect(render(board)).toContain('data-group="waiting"');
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
    expect(withProject).toContain('这里放你和 Being 手上的事');
    expect(withProject.match(/<button[^>]*>全部任务/g)).toHaveLength(1);
    // A goal and no task: the home with its line and its list. Nothing waits, nothing is under way and nothing was done,
    // so by progress, where only tasks are rows, the list is the one line that says so.
    const { board } = await liveBoard({ goals: sample.goals });
    const withGoal = render(board);
    expect(withGoal).not.toContain('这里放你和 Being 手上的事');
    expect(said(/<p class="[^"]*homeStatus[^"]*" role="status">(.*?)<\/p>/s.exec(withGoal)![1])).toBe('现在没有等你的事');
    expect(withGoal).not.toMatch(/<p class="[^"]*quiet[^"]*" role="status">现在没有等你的事<\/p>/);
    // A goal with no task is named after 正在做, so that way of reading still shows it (SPEC-UX4 12b 3).
    expect(withGoal).toMatch(/data-group="doing"/);
    expect(withGoal).toContain('还没有任务的目标：');
    expect(withGoal.match(/<button[^>]*>全部任务/g)).toHaveLength(1);
    // By goal the goal is a group that says it has no task yet, and is where the first one is added (SPEC-UX2c §1: a
    // goal a Being just made is found on the home, and added to). Its name is the way to its page where there is one.
    board.setLens('goals');
    const byGoal = render(board, undefined, { openGoal() {} });
    expect([...byGoal.matchAll(/data-group="([^"]*)"/g)].map(match => match[1])).toEqual(['goal']);
    expect(said(goalGroups(byGoal)[0].group)).toBe('三月前把新版官网上线还没有任务在这件事下加一项');
    expect(goalGroups(byGoal)[0].group).toMatch(/<button type="button" id="work-group-goal_sample_site" class="[^"]*goalName[^"]*">三月前把新版官网上线<\/button><\/h2>/);
  });

  it('goes from the zero state to the home on the first task, and marks the row of the task that was sent', async () => {
    const board = await boardOf(workSampleCases.empty);
    expect(render(board)).toContain('这里放你和 Being 手上的事');
    const id = await board.dispatch(workDraftFromSentence('把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完', board.data));
    expect(id).toBeTruthy();
    // The component marks the task it just sent for two seconds; `fresh` is that mark, given from outside.
    const html = render(board, { fresh: id });
    expect(html).not.toContain('这里放你和 Being 手上的事');
    const fresh = (page: string) => workRows(page).filter(row => /^<li class="[^"]*fresh[^"]*"/.test(row.row)).map(row => row.title);
    expect(fresh(html)).toEqual(['把发票邮件换成中文模板']);
    expect(fresh(render(board))).toEqual([]);
    // A task nobody was named for is a row of 待认领, and that is the row marked. It says that nobody took it yet.
    const bare = await boardOf(workSampleCases.empty);
    const bareId = await bare.dispatch(workDraftFromSentence('整理一下上周的会议记录', bare.data));
    const doing = workRows(workGroup(render(bare, { fresh: bareId }), 'unclaimed'));
    expect(doing.map(row => [row.title, row.rail])).toEqual([['整理一下上周的会议记录', 'unclaimed']]);
    expect(fresh(doing[0].row)).toEqual(['整理一下上周的会议记录']);
    expect(reason(doing[0].row)).toContain('还没有人负责');
    // Either way of reading has a row for the task that was sent, so the mark is always on that row: by goal it is in the group of its goal.
    const multi = await boardOf(workSampleCases.multi);
    expect(fresh(render(multi, { fresh: 'work_sample_signup' }))).toEqual(['注册页换成新版表单']);
    multi.setLens('goals');
    expect(fresh(render(multi, { fresh: 'work_sample_signup' }))).toEqual(['注册页换成新版表单']);
    expect(fresh(goalGroups(render(multi, { fresh: 'work_sample_signup' }))[0].group)).toEqual(['注册页换成新版表单']);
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
    expect(render(board)).not.toContain('<dt>为什么做</dt>');
    expect(render(board)).toContain('>换目标…</button>');
    // The panel opens on the goal the task is under, with nothing to save until another is chosen.
    const again = panelOf(render(board, { detail: 'goal' }), '给值班表加自动排班');
    expect(again).toMatch(new RegExp(`<option value="${billing}" selected="">`));
    expect(button(again, '归进去')).toContain('disabled');
    // On the home, by goal, they are in the group of the goal now, and not among the tasks under none.
    board.show('home');
    const home = workHome(board.tasks, board.data);
    expect(ids(home.loose.doing)).not.toContain('shifts');
    expect(home.goals.find(group => group.goal.id === billing)).toMatchObject({ total: 7, finished: 0 });
    expect(ids(home.goals.find(group => group.goal.id === billing)!.doing)).toContain('shifts');

    // 「不属于任何目标」 takes it out again, with the task below it.
    board.open('work_sample_shifts');
    expect(await board.setGoal(board.task!, '')).toBe(true);
    expect(board.task!.goal).toBeUndefined();
    expect(board.data.items.filter(row => row.projectId === 'proj_sample_tools').map(row => row.goalId)).toEqual(['', '', '']);
    expect(ids(workHome(board.tasks, board.data).loose.doing)).toContain('shifts');
  });

  it('puts a task that is in no project under a goal, and leaves it in no project', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.open('work_sample_feedback');
    expect(options(panelOf(render(board, { detail: 'goal' }), '整理上季度的客户反馈')).map(([id]) => id)).toEqual([site, billing, reports, replies, '']);
    expect(await board.setGoal(board.task!, reports)).toBe(true);
    expect(board.task).toMatchObject({ goal: { id: reports }, item: { projectId: '', goalId: reports } });
    expect(board.task!.project).toBeUndefined();
    expect(workHome(board.tasks, board.data).goals.find(group => group.goal.id === reports)).toMatchObject({ total: 4, finished: 1 });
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
    const named = renderToStaticMarkup(createElement(WorkGoalsPanel, {
      work, creating: true, being: { id: 't_judy', display: 'Judy' }, tasks: tasksOf(sample), openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
    }));
    expect(named).toContain('/>Judy</label>');
    expect(named).not.toContain('/>Being</label>');
    const source = readFileSync('desktop/renderer/app/components/work-goals.tsx', 'utf8');
    expect(source).toContain('<option value="being">{beingLabel}</option>');
    expect(source).not.toContain('>Being</option>');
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
    const reopened = { ...rest, status: 'active' as const, version: 3, history: [...closed.history, { title: closed.title, outcome: closed.outcome, acceptanceCriteria: [], owner: closed.history[0].owner, version: 3, at: NOW }] };
    const top = overview(pageOf(search, data.goals.map(goal => goal.id === search ? reopened : goal)));
    expect(top).not.toMatch(/goalConclusion/);
    expect(said(top)).toContain('在推进第 3 版');
    expect(top).toContain(`<summary>第 2 版 · ${closed.title}</summary><p class="_itemDescription_`);
    expect(said(top)).toContain(`当时的结论：${conclusion}`);
  });

  it('splits advancing, done and archived goals in both wide and narrow lists, newest action first', () => {
    const goals = data.goals.map(goal => goal.id === reports ? { ...goal, archivedAt: NOW - 1000, updatedAt: NOW - 1000 } : goal);
    const html = pageOf(site, goals);
    expect(html).toMatch(/<h2>在推进的<\/h2>/);
    expect(html).toMatch(/<summary>已做完（2）<\/summary>/);
    expect(html).toMatch(/<summary>已归档（1）<\/summary>/);
    expect(html).toMatch(/<optgroup label="在推进的">/);
    expect(html).toMatch(/<optgroup label="已做完（2）">/);
    expect(html).toMatch(/<optgroup label="已归档（1）"><option value="goal_sample_reports">弄清要不要自建报表<\/option><\/optgroup>/);
    expect(html).not.toMatch(/<details[^>]*open/);
    const sections = workGoalSections(goals, data.items.map(row => workTaskView({ ...data, goals }, row)));
    expect(sections.archived.map(goal => goal.id)).toEqual([reports]);
    expect(sections.advancing.every(goal => goal.status === 'active' && !goal.archivedAt)).toBe(true);
  });

  it('shows an archived tag and only unarchive plus discuss actions, with the undo path wired after archive', () => {
    const goals = data.goals.map(goal => goal.id === reports ? { ...goal, archivedAt: NOW } : goal);
    const top = overview(pageOf(reports, goals));
    expect(said(top)).toContain('已归档');
    expect(button(top, '取消归档')).not.toContain('disabled');
    expect(top).toContain('让阿青一起看');
    expect(top).not.toMatch(/标记完成|改一改|更多目标操作|>归档<|>删除</);
    const source = readFileSync('desktop/renderer/app/components/work-goals.tsx', 'utf8');
    expect(source).toContain("setArchivedNotice(archived ? row.id : '');");
    expect(source).toContain('已归档。<button type="button" className={styles.textButton} disabled={busy} onClick={() => archive(goal, false)}>撤销</button>');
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
    expect(render(board)).toContain('data-group="waiting"');
  });

  it('keeps only the three settings entries in the top-right menu and separates them from execution actions', () => {
    expect(page).not.toContain('让 Being 安排一个任务');
    expect(page).not.toContain('直接开一次执行（不建任务）');
    expect(page).not.toContain('>目标</button>');
    expect(page).toContain('<div className={styles.displayMenuHeading} data-separated={!!(codexThread || (session && sessionItem) || (session && latest)) || undefined}>设置</div>');
    const entries = ['添加项目目录', '导入 / 同步', '执行器连接'];
    const settings = page.slice(page.indexOf('className={styles.displayMenuHeading}'));
    expect(entries.map(entry => settings.indexOf(entry))).toEqual([...entries].map(entry => settings.indexOf(entry)).sort((a, b) => a - b));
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
    expect(entry).toContain('new URLSearchParams(location.search)');
    expect(entry).toContain('params.get("case")');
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
