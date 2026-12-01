// SPEC-UX4: one solid button on a screen, an executor's error said in the reader's words and kept whole under 「详细」,
// the numbers on the home equal the tasks the model counted, and the keyboard moves between the rows.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView } from '../desktop/renderer/app/components/work-board';
import { WorkDecisionCard } from '../desktop/renderer/app/components/work-decision-card';
import { WorkGoalsPanel } from '../desktop/renderer/app/components/work-goals';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { WorkBoardModel, workErrorWords, type WorkBoardData } from '../desktop/renderer/app/models/work-board';
import { workHome, workHomeCount, workHomeWords, workRove, workRoveStop } from '../desktop/renderer/app/models/work-home';
import { workSample, workSampleCases } from '../desktop/renderer/app/models/work-view-fixtures';

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
const ENDPOINT = 'https://being.test/willow';

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
});
afterEach(() => vi.unstubAllGlobals());

async function boardOf(sampleOf: (now: number) => WorkBoardData = workSample) {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
  const work = new WorkModel();
  work.configure(ENDPOINT);
  const board = new WorkBoardModel(work, () => NOW, sampleOf);
  await board.load();
  return board;
}
const render = (board: WorkBoardModel) => renderToStaticMarkup(createElement(WorkBoardView, { board, host: { openGoal() {} }, now: NOW }));

/** The element that carries `data-screen`, from its opening tag through the tag that closes it. */
function screen(html: string, name: string) {
  const at = html.search(new RegExp(`<[a-z0-9]+[^>]*data-screen="${name}"`));
  if (at < 0) return '';
  const tag = /<([a-z0-9]+)/.exec(html.slice(at))![1];
  const token = new RegExp(`<(/?)${tag}(?=[\\s>])[^>]*>`, 'g');
  token.lastIndex = at;
  let depth = 0, match = token.exec(html);
  while (match) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(at, match.index + match[0].length);
    match = token.exec(html);
  }
  return html.slice(at);
}
/** A class that is the solid button: `primary`, or `primaryButton` on the goal page. */
const solids = (html: string) => [...html.matchAll(/class="([^"]*)"/g)]
  .filter(match => match[1].split(/\s+/).some(name => /(?:^|_)primary(?:Button)?(?:_|$)/.test(name))).length;

describe('SPEC-UX4 one solid button', () => {
  it('gives each screen at most one, and the home keeps it on the step that is open', async () => {
    const empty = await boardOf(workSampleCases.empty);
    expect(solids(screen(render(empty), 'home'))).toBe(1);
    const board = await boardOf(workSampleCases.multi);
    expect(solids(screen(render(board), 'home'))).toBeLessThanOrEqual(1);
    board.setAdding('task');
    const adding = render(board);
    expect(solids(screen(adding, 'home'))).toBe(1);
    expect(screen(adding, 'home')).toContain('>派出去<');
    board.setAdding('goal');
    const goal = render(board);
    expect(solids(screen(goal, 'home'))).toBe(1);
    expect(screen(goal, 'home')).toContain('>保存<');
    board.setAdding(undefined);
    board.open('work_sample_mail');
    expect(solids(screen(render(board), 'task'))).toBeLessThanOrEqual(1);
    board.open('work_sample_backup');
    const failed = render(board);
    expect(solids(screen(failed, 'task'))).toBe(1);
    expect(screen(failed, 'task')).toContain('>再执行一轮<');
  });

  it('leaves an open decision with no solid button and one recommendation, and fills the choice once it is made', () => {
    const decision = workSample(NOW).decisions[0];
    const open = renderToStaticMarkup(createElement(WorkDecisionCard, { decision, busy: false, onDecide() {}, onDefer() {} }));
    expect(solids(screen(open, 'decision'))).toBe(0);
    expect(open.match(/data-recommended="true"/g)).toHaveLength(1);
    const decided = { ...decision, status: 'decided' as const, choice: decision.options[0].id, decidedBy: '你', decidedAt: NOW };
    const shut = renderToStaticMarkup(createElement(WorkDecisionCard, { decision: decided, busy: false, onDecide() {}, onDefer() {} }));
    expect(screen(shut, 'decision')).toMatch(/class="[^"]*primary[^"]*"[^>]*data-chosen="true"/);
    expect(solids(screen(shut, 'decision'))).toBe(1);
  });

  it('gives the goal page one solid button', async () => {
    const board = await boardOf(workSampleCases.multi);
    const work = board.work;
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: board.data.items, goals: board.data.goals, projects: board.data.projects } as unknown as WorkModel['snapshot'];
    work.openGoals('goal_sample_billing');
    const html = renderToStaticMarkup(createElement(WorkGoalsPanel, {
      work, tasks: board.tasks, events: board.data.events, openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
    }));
    expect(solids(screen(html, 'goal'))).toBe(1);
  });
});

describe('SPEC-UX4 7 what an executor\'s error comes to', () => {
  const cases: [string, string][] = [
    ['connect ECONNREFUSED 127.0.0.1:8443', '执行器没在运行'],
    ['connect ETIMEDOUT 10.0.3.12:5432', '执行器太久没有回话'],
    ['open reports.csv: ENOENT', '找不到要用的文件或程序'],
    ['EACCES: permission denied', '没有权限'],
    ['exit code 2', '执行时出错了'],
  ];
  it('has one sentence for each kind, and never says the executor could not be reached', () => {
    for (const [raw, said] of cases) {
      expect(workErrorWords(raw).said, raw).toBe(said);
      expect(workErrorWords(raw).said, raw).not.toMatch(/连不上执行器/);
      expect(workErrorWords(raw).next.length, raw).toBeGreaterThan(0);
    }
  });

  it('keeps the raw error out of the open text and whole under 「详细」', async () => {
    const board = await boardOf();
    board.open('work_sample_backup');
    const html = render(board);
    const open = html.replace(/<details\b[^>]*>.*?<\/details>/gs, '');
    expect(open).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|ENOENT|ETIMEDOUT/);
    expect(html).toContain('连不上数据库：connect ETIMEDOUT 10.0.3.12:5432');
    expect(html).toMatch(/<details[^>]*><summary>详细<\/summary>/);
  });
});

describe('SPEC-UX4 12b the numbers are the tasks', () => {
  it('says on the line and on each group the count the model gives, for every shape of the sample', async () => {
    for (const sampleOf of [workSample, workSampleCases.nogoal, workSampleCases.multi]) {
      const board = await boardOf(sampleOf);
      const home = workHome(board.tasks, board.data);
      const html = render(board);
      const status = /<p class="[^"]*homeStatus[^"]*" role="status">([^<]*)<\/p>/.exec(html)![1];
      expect(status, sampleOf.name).toBe(workHomeWords.status(home.waiting.length, home.moving, home.parked));
      const titles = [...html.matchAll(/<h2[^>]*class="[^"]*groupTitle[^"]*"[^>]*>([^<]*)<span[^>]*>([^<]*)<\/span>/g)]
        .map(match => [match[1], match[2]]);
      const want: [string, string][] = [];
      if (home.waiting.length) want.push([workHomeWords.waiting, workHomeWords.count(home.waiting.length)]);
      if (home.doing.length || home.bare.length) want.push([workHomeWords.doing, workHomeWords.count(home.moving)]);
      if (home.unclaimed.length) want.push([workHomeWords.unclaimed, workHomeWords.count(home.parked)]);
      if (home.done.length) want.push([workHomeWords.done, workHomeWords.count(home.done.length)]);
      expect(titles, sampleOf.name).toEqual(want);
      if (home.loose.waiting.length + home.loose.doing.length + home.loose.unclaimed.length + home.loose.done.length)
        expect(workHomeCount(home.loose), sampleOf.name).toBe(home.loose.waiting.length + home.loose.moving + home.loose.parked + home.loose.done.length);
    }
  });
});

describe('SPEC-UX4 12b a line names only a button that is on its screen', () => {
  it('does not name the task page\'s buttons on a row of the home', async () => {
    const board = await boardOf(workSampleCases.multi);
    const rows = render(board);
    for (const name of ['再执行一轮', '接手', '交给别人', '保存']) expect(rows, name).not.toContain(`「${name}」`);
    board.open('work_sample_backup');
    const page = render(board);
    expect(page).toContain('再执行一轮');
    expect(page).toMatch(/<button[^>]*>再执行一轮<\/button>/);
  });
});

describe('SPEC-UX4 12 the keyboard moves between the rows', () => {
  const keys = ['a', 'b', 'c'];
  it('steps with the arrows and the letters, and stays inside the list', () => {
    expect(workRove(keys, 'a', 'ArrowDown')).toBe('b');
    expect(workRove(keys, 'b', 'j')).toBe('c');
    expect(workRove(keys, 'c', 'ArrowDown')).toBe('c');
    expect(workRove(keys, 'b', 'ArrowUp')).toBe('a');
    expect(workRove(keys, 'a', 'k')).toBe('a');
    expect(workRove(keys, 'b', 'Home')).toBe('a');
    expect(workRove(keys, 'a', 'End')).toBe('c');
    expect(workRove(keys, 'gone', 'ArrowDown')).toBe('a');
    expect(workRove(keys, 'a', 'Enter')).toBeUndefined();
    expect(workRoveStop(keys, 'b')).toBe('b');
    expect(workRoveStop(keys, 'gone')).toBe('a');
  });

  it('puts the tab stop on one row, and the rest of a row off the tab order', async () => {
    const board = await boardOf(workSampleCases.multi);
    const html = render(board);
    const mains = [...html.matchAll(/<button[^>]*data-row="[^"]*"[^>]*>/g)].map(match => match[0]);
    expect(mains.filter(button => /tabindex="0"/.test(button))).toHaveLength(1);
    expect(mains.filter(button => /tabindex="-1"/.test(button)).length).toBe(mains.length - 1);
    expect(html).not.toMatch(/<button[^>]*class="[^"]*rowPeek[^"]*"(?![^>]*tabindex="-1")/);
    expect(html).not.toMatch(/<button[^>]*class="[^"]*rowFold[^"]*"(?![^>]*tabindex="-1")/);
  });
});
