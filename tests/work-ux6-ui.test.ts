// SPEC-UX6: a row does not name its owner twice; a Chinese name sits against the words around it;
// on a task that is waiting for a decision, 「更多」 shares the reason's line.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView } from '../desktop/renderer/app/components/work-board';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { WorkBoardModel, workClosedBy, workSitName, workTaskView, type WorkBoardData } from '../desktop/renderer/app/models/work-board';
import { workHomeWords, workReasonNamesOwner } from '../desktop/renderer/app/models/work-home';
import { workItemState } from '../desktop/renderer/app/models/work-view';
import { workSampleCases } from '../desktop/renderer/app/models/work-view-fixtures';
import { workRows } from './support/work-home';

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
const said = (html: string) => html.replace(/<[^>]*>/g, '');
const second = (html: string, title: string) => {
  const row = workRows(html).find(entry => entry.title === title);
  if (!row) throw new Error(`No row for「${title}」`);
  return said(/<span class="[^"]*rowMeta[^"]*">(.*?<\/span>)<\/span><\/button>/s.exec(row.row)![1]);
};
/** One element, including the elements nested in it. `classPart` is a piece of its class. */
const element = (html: string, classPart: string) => {
  const open = html.search(new RegExp(`<div class="[^"]*${classPart}[^"]*">`));
  if (open < 0) throw new Error(`no ${classPart}`);
  const rest = html.slice(open);
  let depth = 0;
  for (const match of rest.matchAll(/<\/?div\b[^>]*>/g)) {
    depth += match[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return rest.slice(0, match.index! + match[0].length);
  }
  throw new Error(`unclosed ${classPart}`);
};

describe('SPEC-UX6 1 a reason that already names the owner is not followed by 交给', () => {
  it('decides from the display name, and the second line follows', () => {
    expect(workReasonNamesOwner('阿青负责，还没有开始', '阿青')).toBe(true);
    expect(workReasonNamesOwner('等你检查：你，第 3 条要在真机上看，阿青没有真机', '阿青')).toBe(true);
    expect(workReasonNamesOwner('执行器正在做', '阿青')).toBe(false);
    expect(workReasonNamesOwner('有一条决定等你', '阿青')).toBe(false);
    expect(workReasonNamesOwner('你负责，还没有开始', '')).toBe(false);
  });

  it('drops 交给 when the reason names them, and writes 交给阿青 with no space when it does not', async () => {
    const html = render(await boardOf());
    const named = second(html, '给值班表加自动排班');
    expect(named).toContain('阿青负责，还没有开始');
    expect(named).not.toContain('交给');
    const open = second(html, '给导出功能补上 CSV 格式');
    expect(open).toContain('交给阿青');
    expect(open).not.toContain('交给 阿青');
    expect(workHomeWords.with('阿青')).toBe('交给阿青');
    expect(workHomeWords.with('Codex')).toBe('交给 Codex');
  });
});

describe('SPEC-UX6 2 a Chinese name sits against the words around it', () => {
  it('closes the gap on the page and leaves the task contract, a Latin name, and a number as they are', () => {
    const data = workSampleCases.multi(NOW);
    const shifts = data.items.find(row => row.id === 'work_sample_shifts')!;
    expect(workItemState(shifts).stateReason).toBe('阿青 负责，还没有开始');
    expect(workTaskView(data, shifts).why).toBe('阿青负责，还没有开始');
    expect(workSitName('全部检查已通过，等 Judy 交代做完', 'Judy')).toBe('全部检查已通过，等 Judy 交代做完');
    expect(workSitName('还有 7 件', '阿青')).toBe('还有 7 件');
    expect(workClosedBy({ outcome: 'done', at: 1, by: { kind: 'being', display: '阿青' } })).toBe('阿青判定做完');
    expect(workClosedBy({ outcome: 'done', at: 1, by: { kind: 'being', display: 'Judy' } })).toBe('Judy 判定做完');
    expect(workClosedBy({ outcome: 'done', at: 1, by: { kind: 'being' } })).toBe('Being 判定做完');
  });
});

describe('SPEC-UX6 3 更多 shares the reason line when the header has no solid button', () => {
  it('puts 更多 in the same row as the reason on the decision fixture, and leaves a solid button where it was', async () => {
    const board = await boardOf();
    board.open('work_sample_tax');
    const head = /<header\b[^>]*data-screen="task"[^>]*>[\s\S]*?<\/header>/.exec(render(board))![0];
    const row = element(head, 'whyRow');
    expect(row).toMatch(/^<div class="[^"]*whyRow[^"]*">/);
    expect(row).toMatch(/<p class="[^"]*why[^"]*" data-yours="true"><button\b[^>]*>有一条决定等你<\/button><\/p>/);
    expect(row).toMatch(/<button\b[^>]*>更多<\/button>/);
    expect(row).not.toContain('把结算页的税费算法换成新规则');
    expect(row).not.toContain('data-testid');
    board.open('work_sample_mail');
    const ready = /<header\b[^>]*data-screen="task"[^>]*>[\s\S]*?<\/header>/.exec(render(board))![0];
    expect(ready).not.toContain('whyRow');
    const actions = element(ready, 'detailActions');
    expect(actions).toContain('确认完成');
    expect(actions).toContain('>更多<');
    expect(actions).not.toMatch(/<p\b/);
  });
});
