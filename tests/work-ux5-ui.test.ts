// SPEC-UX5: an open decision sits against the header and its sentence opens it; a receipt names the Being;
// every non-primary 「改」 is the same text link and the same word; a goal's header is two lines.
import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView } from '../desktop/renderer/app/components/work-board';
import { WorkGoalsPanel } from '../desktop/renderer/app/components/work-goals';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { WorkBoardModel, workClock, workLookTogether, workToldText, workToldWhy, type WorkBoardData, type WorkTold } from '../desktop/renderer/app/models/work-board';
import { workSampleCases } from '../desktop/renderer/app/models/work-view-fixtures';
import type { WorkEvent } from '../desktop/shared/work';

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
const ENDPOINT = 'https://being.test/willow';
const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
});
afterEach(() => vi.unstubAllGlobals());

async function boardOf(sampleOf: (now: number) => WorkBoardData = workSampleCases.multi) {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
  const work = new WorkModel();
  work.configure(ENDPOINT);
  const board = new WorkBoardModel(work, () => NOW, sampleOf);
  await board.load();
  return board;
}
const render = (board: WorkBoardModel) => renderToStaticMarkup(createElement(WorkBoardView, { board, host: { openGoal() {} }, now: NOW }));
const sections = (html: string) => [...html.matchAll(/data-section="([^"]+)"/g)].map(match => match[1]);
const button = (html: string, label: string) => new RegExp(`<button\\b[^>]*>${label}</button>`).exec(html)?.[0] ?? '';

describe('SPEC-UX5 1 an open decision is the first section, and the header sentence opens it', () => {
  it('puts 决定 before 要做什么 and makes the header sentence a link only while one is open', async () => {
    const board = await boardOf();
    board.open('work_sample_tax');
    const open = render(board);
    expect(sections(open).indexOf('decision')).toBeLessThan(sections(open).indexOf('what'));
    expect(open).toContain('id="work-open-decision"');
    expect(button(open, '有一条决定等你')).toMatch(/class="[^"]*link[^"]*"/);
    board.open('work_sample_csv');
    const quiet = render(board);
    expect(button(quiet, '有一条决定等你')).toBe('');
    expect(quiet).not.toContain('id="work-open-decision"');
    expect(sections(quiet)).not.toContain('decision');
    await board.decide(board.data.decisions.find(row => row.workId === 'work_sample_tax')!, 'a');
    board.open('work_sample_tax');
    const decided = render(board);
    expect(button(decided, '有一条决定等你')).toBe('');
    expect(decided).not.toContain('id="work-open-decision"');
    expect(sections(decided).indexOf('what')).toBeLessThan(sections(decided).indexOf('decision'));
  });
});

describe('SPEC-UX5 2 a receipt names the Being who is responsible', () => {
  const told = (): WorkTold => ({ at: NOW, retrying: false });
  it('uses the name when one is given and the old sentence when none is', () => {
    expect(workToldText(told(), '阿青')).toBe(`已告诉阿青 · ${workClock(NOW)}`);
    expect(workToldText(told())).toBe(`已告诉 Being · ${workClock(NOW)}`);
    expect(workToldText({ retrying: false }, '阿青')).toBe('正在告诉阿青…');
    expect(workToldText({ retrying: false })).toBe('正在告诉 Being…');
    expect(workToldText({ error: '连不上。', retrying: true }, '阿青')).toBe('还没有告诉到阿青');
    expect(workToldWhy('连不上。', '阿青', true)).toEqual({ summary: '为什么没告诉到', text: '连不上。过一会儿会自动再试。', action: undefined });
    const untold = '不知道该在哪个对话里告诉 Being：这个目标下还没有 Being 在对话里处理过的任务，旁边也没有开着的对话。';
    expect(workToldWhy(untold, '阿青')).toEqual({
      summary: '为什么没告诉到',
      text: '这个目标下还没有阿青在对话里处理过的任务，也没有开着的对话。不知道该在哪个对话里告诉阿青：这个目标下还没有阿青在对话里处理过的任务，旁边也没有开着的对话。',
      action: '在阿青开着对话时点「改一改」再保存一次，就会告诉到。',
    });
    expect(workToldText({ error: '连不上。', retrying: true })).toBe('还没有告诉到 Being：连不上。过一会儿会自动再试。');
    expect(workLookTogether({ kind: 'being', display: '阿青' })).toBe('让阿青一起看');
    expect(workLookTogether({ kind: 'human', display: '你' })).toBe('让 Being 一起看');
    expect(workLookTogether(undefined)).toBe('让 Being 一起看');
  });

  it('says 阿青 on the goal that Being owns, and keeps Being where the owner is a person', async () => {
    const board = await boardOf();
    const at = NOW - 35 * 24 * 60 * 60 * 1000;
    const events: WorkEvent[] = [...board.data.events, {
      seq: 900, id: 'event_goal_told', type: 'goal_created', at, workId: '',
      actor: { kind: 'human', display: '你' }, source: 'human_confirmed',
      cause: { kind: 'goal', ref: 'goal_sample_billing', by: 'human', what: 'created' },
      title: '新建目标：把结算服务做稳',
      wake: { class: 'needs_you', sceneId: 'desktop-main', at },
    }];
    const work = board.work;
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: board.data.items, goals: board.data.goals, projects: board.data.projects } as unknown as WorkModel['snapshot'];
    const page = (id: string) => {
      work.openGoals(id);
      return renderToStaticMarkup(createElement(WorkGoalsPanel, {
        work, tasks: board.tasks, events, openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
      }));
    };
    const billing = page('goal_sample_billing');
    const status = [...billing.matchAll(/<span[^>]*role="status"[^>]*>([^<]*)<\/span>/g)].map(match => match[1]);
    expect(status).toContain(`已告诉阿青 · ${workClock(at)}`);
    expect(status.find(line => line.startsWith('已告诉'))).not.toContain('Being');
    expect(billing).toContain('>让阿青一起看<');
    expect(billing).not.toContain('让 Being 一起看');
    expect(page('goal_sample_site')).toContain('>让 Being 一起看<');
  });
});

describe('SPEC-UX5 3 one word and one look for 改', () => {
  it('uses 改一改 and does not also say 编辑目标', () => {
    const source = readdirSync('desktop/renderer/app/components').filter(name => /^work.*\.tsx$/.test(name))
      .map(name => readFileSync(`desktop/renderer/app/components/${name}`, 'utf8')).join('\n');
    expect(source.includes('改一改') && source.includes('编辑目标')).toBe(false);
    expect(source).toContain('改一改');
  });

  it('draws the task page and the goal page change as a text link', async () => {
    const board = await boardOf();
    board.open('work_sample_csv');
    expect(button(render(board), '改一改')).toMatch(/class="[^"]*link[^"]*"/);
    const work = board.work;
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: board.data.items, goals: board.data.goals, projects: board.data.projects } as unknown as WorkModel['snapshot'];
    work.openGoals('goal_sample_billing');
    const goal = renderToStaticMarkup(createElement(WorkGoalsPanel, {
      work, tasks: board.tasks, events: board.data.events, openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
    }));
    expect(button(goal, '改一改')).toMatch(/class="[^"]*textButton[^"]*"/);
  });
});

describe('SPEC-UX5 4 a goal header is a title, then one quiet line', () => {
  it('hides 第 1 版 and keeps a later version against the state word', async () => {
    const board = await boardOf();
    const work = board.work;
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: board.data.items, goals: board.data.goals, projects: board.data.projects } as unknown as WorkModel['snapshot'];
    const page = (id: string) => {
      work.openGoals(id);
      const html = renderToStaticMarkup(createElement(WorkGoalsPanel, {
        work, tasks: board.tasks, events: board.data.events, openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
      }));
      return /<p class="[^"]*goalFacts[^"]*">([\s\S]*?)<\/p>/.exec(html)![1].replace(/<[^>]+>/g, '');
    };
    expect(page('goal_sample_billing')).not.toMatch(/第 \d+ 版/);
    expect(page('goal_sample_support')).toContain('已做完第 2 版');
  });
});
