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
const site = 'goal_sample_site', billing = 'goal_sample_billing';

const tasksOf = (data: WorkBoardData) => data.items.map(row => workTaskView(data, row));
const homeOf = (data: WorkBoardData) => workHome(tasksOf(data), data);
/** A row of 在进行 by what it is: the ID of its goal, or of its task. */
const rowId = (row: WorkHomeRow) => row.kind === 'goal' ? row.goal.id : row.task.item.id;
const ids = (rows: readonly { item: { id: string } }[]) => rows.map(row => row.item.id);
const short = (id: string) => id.replace('work_sample_', '');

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

  it('is the goal its project is under', () => {
    expect(of('work_sample_hero')).toBe(site);
    expect(of('work_sample_tax')).toBe(billing);
  });

  it('is none when its project is under no goal', () => {
    expect(data.projects.find(project => project.id === 'proj_sample_tools')!.goalId).toBeUndefined();
    expect(of('work_sample_shifts')).toBeUndefined();
    // The same task in the sample as it ships, where the billing project is under no goal.
    const plain = workSample(NOW);
    expect(workGoalOf(plain.items.find(row => row.id === 'work_sample_tax')!, plain)).toBeUndefined();
  });

  it('is none when it has no project', () => {
    expect(data.items.find(row => row.id === 'work_sample_feedback')!.projectId).toBe('');
    expect(of('work_sample_feedback')).toBeUndefined();
  });

  it('is the goal of the task above it when its own project gives none, however many layers up', () => {
    const top = data.items.find(row => row.id === 'work_sample_hero')!;
    const below = { ...top, id: 'work_below', projectId: '', parentId: top.id };
    const deeper = { ...top, id: 'work_deeper', projectId: 'proj_sample_tools', parentId: below.id };
    const tree = { ...data, items: [...data.items, below, deeper] };
    expect(workGoalOf(below, tree)?.id).toBe(site);
    expect(workGoalOf(deeper, tree)?.id).toBe(site);
    // Its own project comes first: a task below one of the first goal, in a project of the second, counts for the second.
    expect(workGoalOf({ ...below, projectId: 'proj_sample_billing' }, tree)?.id).toBe(billing);
    // And a task below one that counts for no goal counts for none.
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
    expect(data.items).toEqual(workSample(NOW).items);
    expect(tasksOf(data).filter(task => task.goal)).toEqual([]);
    expect(ids(home.waiting)).toEqual(ids(homeOf(workSample(NOW)).waiting));
    expect(home.inFlight.map(row => row.kind)).toEqual(['task', 'task', 'task']);
    expect(home.inFlight.map(rowId).map(short)).toEqual(['csv', 'feedback', 'sms']);
    expect(ids(home.recentDone)).toHaveLength(3);
    expect(workHomeEmpty(data)).toBe(false);
  });

  it('with several goals: two goals and three tasks are under way, and the goal that is all done is not among them', () => {
    const data = workSampleCases.multi(NOW), home = homeOf(data);
    // What the preview case promises (SPEC-UX2 §7).
    expect(data.goals).toHaveLength(3);
    expect(data.projects).toHaveLength(4);
    expect(data.projects.filter(project => !project.goalId).map(project => project.id)).toEqual(['proj_sample_tools']);
    expect(data.items).toHaveLength(21);
    expect(data.items.filter(row => row.parentId)).toHaveLength(4);
    expect(data.items.filter(row => !row.projectId).map(row => short(row.id))).toEqual(['feedback', 'onboarding']);

    expect(ids(home.waiting).map(short)).toEqual(['mail', 'publish', 'backup', 'tax', 'pricing', 'hero', 'notes']);
    expect(home.inFlight.map(rowId).map(short)).toEqual([billing, site, 'shifts', 'feedback', 'onboarding']);
    const [second, first] = home.inFlight as (WorkHomeRow & { kind: 'goal' })[];
    // What a goal lists are its tasks that do not wait for the reader. The ones that do are in 等你 and only counted here (SPEC-D1 §6.1).
    expect({ done: first.done, total: first.total, waiting: first.waiting, left: ids(first.tasks).map(short).sort() })
      .toEqual({ done: 3, total: 8, waiting: 4, left: ['signup'] });
    expect({ done: second.done, total: second.total, waiting: second.waiting, left: ids(second.tasks).map(short).sort() })
      .toEqual({ done: 0, total: 5, waiting: 3, left: ['csv', 'sms'] });
    for (const row of [first, second]) expect(ids(row.tasks).filter(id => ids(home.waiting).includes(id))).toEqual([]);
    expect(ids(home.recentDone).map(short)).toEqual(['pricing_page', 'shifts_rule', 'pricing_copy', 'safari', 'signature', 'forward']);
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
    expect(homeOf(data)).toEqual({ waiting: [], inFlight: [], recentDone: [] });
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
    const data = { ...sample, items: [hero, { ...csv, projectId: 'proj_sample_site' }] };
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

  it('keeps a goal whose every task is done out of 在进行, whatever the goal itself is marked', () => {
    const data = workSampleCases.multi(NOW);
    const under = tasksOf(data).filter(task => task.goal?.id === 'goal_sample_support');
    expect(under.map(task => task.state)).toEqual(['done', 'done']);
    expect(homeOf(data).inFlight.map(rowId)).not.toContain('goal_sample_support');
    // Marked 在做 and with nothing left to do, it is still no row: the row is for what is not over.
    const active = { ...data, goals: data.goals.map(goal => ({ ...goal, status: 'active' as const })) };
    expect(homeOf(active).inFlight.map(rowId)).not.toContain('goal_sample_support');
    // Its tasks are in 最近做完 like any other.
    expect(ids(homeOf(data).recentDone)).toEqual(expect.arrayContaining(ids(under)));
    // A goal with one task left is a row again.
    const reopened = { ...data, items: data.items.map(row => row.id === 'work_sample_forward' ? { ...row, closed: undefined } : row) };
    expect(homeOf(reopened).inFlight.map(rowId)).toContain('goal_sample_support');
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
    expect(workViewTasks(tasks, 'all', { ...all, goal: site }).length + workViewTasks(tasks, 'all', { ...all, goal: billing }).length
      + workViewTasks(tasks, 'all', { ...all, goal: 'unassigned' }).length).toBe(open.length);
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
    expect(said(/<h2 class="[^"]*listTitle[^"]*">(.*?)<\/h2>/s.exec(html)![1])).toBe('全部筛选后 5 个，共 21 个');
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
    expect([...html.matchAll(/<h2[^>]*class="[^"]*blockTitle[^"]*"[^>]*>(.*?)<\/h2>/gs)].map(match => said(match[1]))).toEqual(['等你 7', '在进行 5']);
    // No icon in a title.
    for (const title of html.matchAll(/<h2[^>]*class="[^"]*blockTitle[^"]*"[^>]*>(.*?)<\/h2>/gs)) expect(title[1]).not.toMatch(/<svg|<img/);
    // 最近做完 is one folded line that counts.
    const done = workBlock(html, 'done');
    expect(done).toMatch(/<details[^>]*class="[^"]*"[^>]*><summary>最近做完 6 件<span aria-hidden="true"> ›<\/span><\/summary>/);
    expect(done).not.toMatch(/<details[^>]*\sopen/);
    expect(rows(done).map(row => row.title)).toEqual(['把定价页按新文案做出来', '把排班规则写成配置', '写定价页三档的文案', '修复登录页在 Safari 下的白屏', '把回信的签名换成新域名', '旧地址的来信自动转到新地址']);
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
    const below = await boardOf(() => ({ ...multi, items: [...multi.items, { ...multi.items.find(row => row.id === 'work_sample_backup')!, id: 'work_sample_shifts_check', title: '核对排班结果', projectId: 'proj_sample_tools', parentId: 'work_sample_shifts' }] }));
    const list = rows(workBlock(render(below, { expanded: ['work_sample_shifts'] }), 'flight'));
    const at = list.findIndex(row => row.title === '给值班表加自动排班');
    expect(list[at].html).toContain('含 3 件子任务，还有 2 件没完，1 件等你（在上面）');
    expect(list.slice(at + 1, at + 3).map(row => [row.title, row.below])).toEqual([['每周一早上自动跑一次排班', true], ['整理上季度的客户反馈', false]]);
    expect(rows(workBlock(render(below), 'waiting')).map(row => row.title)).toContain('核对排班结果');
  });

  it('says 「现在没有等你的事。」 in one light line when nothing waits, and draws no empty block', async () => {
    const sample = workSample(NOW);
    const one = (id: string) => () => ({ ...sample, items: sample.items.filter(row => row.id === id), events: [], decisions: [] });
    // One task that is being done: nothing waits for the reader.
    const quiet = render(await boardOf(one('work_sample_csv')));
    expect(quiet).toMatch(/<p class="[^"]*quiet[^"]*" role="status">现在没有等你的事。<\/p>/);
    expect(quiet).not.toContain('data-block="waiting"');
    expect(quiet.indexOf('aria-label="一句话派任务"')).toBeLessThan(quiet.indexOf('现在没有等你的事。'));
    expect(quiet.indexOf('现在没有等你的事。')).toBeLessThan(quiet.indexOf('data-block="flight"'));
    expect(quiet).not.toContain('data-block="done"');
    // One task that waits, in a project under no goal: nothing is under way, and 在进行 is not drawn with nothing in it.
    const waiting = render(await boardOf(one('work_sample_tax')));
    expect(waiting).toContain('data-block="waiting"');
    expect(waiting).not.toContain('现在没有等你的事。');
    expect(waiting).not.toContain('data-block="flight"');
  });

  it('makes a goal one row of 在进行: title, outcome, how far along, how many wait, last action, and no link', async () => {
    const board = await boardOf(workSampleCases.multi);
    const flight = workBlock(render(board), 'flight');
    // Folded, the list is five rows: two goals and three tasks, newest action first, in one list.
    expect(rows(flight).map(row => [row.kind, row.title])).toEqual([
      ['goal', '把结算服务做稳'], ['goal', '三月前把新版官网上线'], ['task', '给值班表加自动排班'], ['task', '整理上季度的客户反馈'], ['task', '整理新人入职要办的事'],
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

  it('opens a goal in place: its tasks that are under way, as rows of the same kind, and a way to its page at the end', async () => {
    const board = await boardOf(workSampleCases.multi);
    const opened = (host: WorkBoardHost = {}, goal = site) => rows(workBlock(render(board, { expanded: [goal] }, host), 'flight'));
    // The second goal: two of its five tasks do not wait for the reader. The three that do are in 等你, and are not listed again (SPEC-D1 §6.1).
    const settled = opened({}, billing);
    expect(settled[0]).toMatchObject({ kind: 'goal', title: '把结算服务做稳' });
    expect(settled.slice(1, 3).map(row => [row.kind, row.below, row.title])).toEqual([['task', true, '接入新的短信服务商'], ['task', true, '给导出功能补上 CSV 格式']]);
    expect(settled[3]).toMatchObject({ kind: 'goal', title: '三月前把新版官网上线' });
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
    // The other goal stays folded, and the rows after it are where they were.
    expect(list.slice(at + 2).map(row => row.title)).toEqual(['给值班表加自动排班', '整理上季度的客户反馈', '整理新人入职要办的事']);
    // The way to the page of the goal is a text link at the end of what opened, where there is such a page to open.
    expect(list.filter(row => row.kind === 'end')).toEqual([]);
    const withPage = opened({ openGoal() {} });
    expect(withPage[at + 2]).toMatchObject({ kind: 'end', title: '打开目标页' });
    expect(withPage[at + 2].html).toMatch(/^<button type="button" class="[^"]*link[^"]*">打开目标页<\/button>$/);
    expect(withPage.filter(row => row.kind === 'end')).toHaveLength(1);
  });

  it('sorts the tasks of an open goal under the project each is done in, when they are done in more than one', async () => {
    // The tools project goes under the first goal too: that goal now has tasks in two projects.
    const board = await boardOf(now => {
      const data = workSampleCases.multi(now);
      return { ...data, projects: data.projects.map(project => project.id === 'proj_sample_tools' ? { ...project, goalId: site } : project) };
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
    expect(list[at + 2]).toMatchObject({ below: false, title: '整理上季度的客户反馈' });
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
    expect(html).not.toMatch(/data-block=|<ul|<details|全部任务|长期目标|项目|现在没有等你的事/);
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
    // A goal and no task: the home with its blocks, of which none has a row yet.
    const withGoal = render((await liveBoard({ goals: sample.goals })).board);
    expect(withGoal).not.toContain('交给 Being 做一件事');
    expect(withGoal).toContain('现在没有等你的事。');
    expect(withGoal).not.toMatch(/data-block=/);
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

describe('§3 putting a task under a goal, from the task', () => {
  const action = '归到一个长期目标…';
  const facts = (html: string) => /<div class="[^"]*detailFacts[^"]*">.*?<\/div>/s.exec(html)![0];

  it('offers it among the facts of a task whose project is under no goal, and not otherwise', async () => {
    const board = await boardOf();
    // The billing project is under no goal.
    board.open('work_sample_backup');
    expect(facts(render(board))).toMatch(new RegExp(`<button type="button" class="[^"]*link[^"]*" aria-expanded="false">${action}</button>`));
    // Its project is under a goal already.
    board.open('work_sample_hero');
    expect(render(board)).not.toContain(action);
    // It has no project: there is nothing to put under a goal (a task has no goal of its own, SPEC-UX2 §6).
    board.open('work_sample_feedback');
    expect(render(board)).not.toContain(action);
    // With no goal to choose and no way to make one here, the action would lead nowhere and is not offered.
    const bare = await boardOf(workSampleCases.nogoal);
    bare.open('work_sample_backup');
    expect(render(bare)).not.toContain(action);
    expect(render(bare, undefined, { newGoal() {} })).toContain(action);
  });

  it('says that it is the project that goes under the goal, offers the goals, and puts it there', async () => {
    const board = await boardOf(workSampleCases.multi);
    board.open('work_sample_shifts');
    const html = render(board, { detail: 'goal' });
    const panel = /<form[^>]*role="dialog" aria-label="把「内部工具」归到一个长期目标".*?<\/form>/s.exec(html)![0];
    expect(panel).toContain('归进去的是这个任务所在的项目「内部工具」：这个项目里的任务，从此都算在这个目标下。');
    expect([...panel.matchAll(/<option value="([^"]*)"/g)].map(match => match[1])).toEqual([site, billing, 'goal_sample_support']);
    expect(button(panel, '归进去')).not.toContain('disabled');
    expect(panel).not.toContain('新建长期目标');
    expect(render(board, { detail: 'goal' }, { newGoal() {} })).toContain('新建长期目标');
    expect(facts(html)).toContain('aria-expanded="true"');

    expect(board.task!.goal).toBeUndefined();
    expect(await board.linkGoal('proj_sample_tools', billing)).toBe(true);
    // The task counts for the goal, and so does every other task of the project, with the ones below them.
    expect(board.task!.goal?.id).toBe(billing);
    expect(board.tasks.filter(task => task.project?.id === 'proj_sample_tools').map(task => task.goal?.id)).toEqual([billing, billing, billing]);
    expect(render(board)).not.toContain(action);
    expect(render(board)).toMatch(/<dt>为什么做<\/dt><dd>把结算服务做稳/);
    // On the home they are under the row of the goal now, and no rows of their own.
    board.show('home');
    const home = workHome(board.tasks, board.data);
    expect(home.inFlight.map(rowId)).not.toContain('work_sample_shifts');
    expect(home.inFlight.find(row => rowId(row) === billing)).toMatchObject({ total: 8, done: 1 });
  });

  it('asks the task service to put the project under the goal, and reads the tasks again', async () => {
    const sample = workSample(NOW);
    const { board, calls } = await liveBoard({ items: [sample.items.find(row => row.id === 'work_sample_backup')!], projects: sample.projects, goals: sample.goals });
    expect(board.mode).toBe('live');
    board.open('work_sample_backup');
    expect(render(board)).toContain(action);
    calls.length = 0;
    expect(await board.linkGoal('proj_sample_billing', site)).toBe(true);
    expect(calls[0]).toEqual({ method: 'PATCH', path: 'subagent/projects/proj_sample_billing', body: { goalId: site } });
    expect(calls.filter(call => call.method !== 'GET')).toHaveLength(1);
    expect(calls.some(call => call.method === 'GET' && call.path.startsWith('subagent/tasks'))).toBe(true);
    // The task has no field of its own for the goal: nothing was written to it.
    expect(calls.some(call => call.path.startsWith('work/items'))).toBe(false);
  });

  it('says what went wrong, why, and what to do when the task service refuses', async () => {
    const sample = workSample(NOW);
    const { board } = await liveBoard({ items: [sample.items.find(row => row.id === 'work_sample_backup')!], projects: sample.projects, goals: sample.goals });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: '项目已经在另一个目标下' }), { status: 409, headers: { 'Content-Type': 'application/json' } })));
    expect(await board.linkGoal('proj_sample_billing', site)).toBe(false);
    expect(board.problem).toMatchObject({ what: '没能归到这个目标下', next: '项目还是原样。再点一次「归进去」。' });
    expect(board.problem!.why).toContain('项目已经在另一个目标下');
  });
});

describe('§3 「＋长期目标」 on 全部', () => {
  it('is a text entry over the list where a goal can be made, and is nowhere on the home', async () => {
    const board = await boardOf();
    const host: WorkBoardHost = { newGoal() {} };
    expect(render(board, undefined, host)).not.toContain('＋长期目标');
    board.show('all');
    const html = render(board, undefined, host);
    expect(html).toMatch(/<button type="button" class="[^"]*link[^"]*">＋长期目标<\/button>/);
    expect(html.indexOf('＋长期目标')).toBeLessThan(html.indexOf('aria-label="筛选"'));
    // The samples cannot be given a goal: the entry is the host's to offer.
    expect(render(board)).not.toContain('＋长期目标');
  });

  it('opens the goals with a blank goal to fill in, and the Work page gives it only over real tasks', () => {
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const sample = workSample(NOW);
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: sample.items, goals: sample.goals, projects: sample.projects } as unknown as WorkModel['snapshot'];
    const goals = (creating: boolean) => renderToStaticMarkup(createElement(WorkGoalsPanel, {
      work, creating, tasks: tasksOf(sample), projects: [], openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
    }));
    expect(goals(true)).toContain('<h2 id="work-goal-editor-title">新建目标</h2>');
    expect(goals(true)).toMatch(/<label>标题<input[^>]*value=""/);
    expect(goals(false)).not.toContain('<h2 id="work-goal-editor-title">');
    const page = readFileSync('desktop/renderer/app/components/work.tsx', 'utf8');
    expect(page).toMatch(/board\.mode === 'live' \? \{\s*openGoal: id => work\.openGoals\(id\),\s*newGoal: \(\) => \{ setNewGoal\(true\); work\.openGoals\(\); \},/);
    expect(page).toContain('<WorkGoalsPanel key={work.endpoint} work={work} creating={newGoal}');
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
