import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { WorkDecisionCard } from '../desktop/renderer/app/components/work-decision-card';
import { WorkRulesEntry, type WorkRulesInitial } from '../desktop/renderer/app/components/work-rules';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { WorkBoardModel, workClock, workHanded, workTold } from '../desktop/renderer/app/models/work-board';
import { workSettingRefusals, workSettings, workThresholdOptions, type WorkDecision, type WorkEvent, type WorkSettingsView } from '../desktop/renderer/app/models/work-view';
import { workSample } from '../desktop/renderer/app/models/work-view-fixtures';
import type { SceneTask, SubagentStep } from '../desktop/shared/types';
import { withoutKeywordSlots } from './support/work-keyword-slots';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// S6a 1.1–1.6: 「规则与设置」, 「交给你看」 and the decision card whose options are its buttons. The page is drawn the way
// work-ui.test.ts draws it, to static markup. Where the task service answers, it is the real one, in a temporary
// directory: what it refuses with is what the page has to say.

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
/** The two word lists of tests/work-ui.test.ts:24–26, word for word. Neither is shortened here, and nothing below is let off either. */
const forbidden = ['投影', '对账', '拓扑', '编排', '收敛', '账本', '承诺账', '幂等', '游标', '回执', '落盘', 'payload', 'item', 'run', 'delivery', 'verdict', 'artifact'];
const retired = ['进行中', '待审核', '已阻塞', '执行中', '已完成', '待规划', '待办', '执行失败', '已中断', '状态同步中', '已达限额', '已超时', '加载失败', '暂无数据', '操作失败', '网络错误', '运行', '交付'];
/** The names the settings and the kinds of keyword go by in the code. A reader never sees one. */
const keys = /graceMinutes|autoRunLimit|autoRunHours|irreversible|outward|spend|others|ambiguous/;

/** Everything a reader can see or hear: text nodes plus the attributes assistive technology reads out. */
const readable = (html: string) => [
  html.replace(/<[^>]*>/g, '\n'),
  ...[...html.matchAll(/\s(?:aria-label|title|placeholder|alt)="([^"]*)"/g)].map(match => match[1]),
].join('\n');
/** The words alone, run together as they are read: a sentence that crosses a tag is still one sentence. */
const said = (html: string) => html.replace(/<[^>]*>/g, '');
const found = (text: string, words: readonly string[]) => words.filter(word => text.toLowerCase().includes(word.toLowerCase()));
const button = (html: string, label: string) => {
  const match = new RegExp(`<button[^>]*>(?:<[^>]*>)*${label}`).exec(html);
  if (!match) throw new Error(`No button「${label}」`);
  return { disabled: /\sdisabled(?:=""|[\s>])/.test(match[0]) };
};
/** What the Tab key stops on, in order, each named the way it is read out. The same reading as tests/work-ui.test.ts. */
const tabStops = (html: string) => {
  const stops: string[] = [];
  const open: { tag: string; shut: boolean; inside: boolean }[] = [];
  for (const match of html.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s[^>]*)?)>/g)) {
    const [whole, closing, tag, attributes] = match;
    if (closing) { while (open.length && open.pop()!.tag !== tag); continue; }
    const parent = open.at(-1);
    const shut = (tag === 'summary' ? !!parent?.shut : !!parent?.inside) || /\s(?:hidden|inert|popover)(?:=|\s|$)|\saria-hidden="true"/.test(attributes);
    const control = /^(?:button|input|textarea|select|summary)$/.test(tag) || (tag === 'a' && /\shref=/.test(attributes)) || /\stabindex="\d/.test(attributes);
    if (control && !shut && !/\sdisabled(?:=|\s|$)|\stabindex="-/.test(attributes))
      stops.push(/\saria-label="([^"]*)"/.exec(attributes)?.[1] ?? /^(?:<[^>]*>)*([^<]*)/.exec(html.slice(match.index + whole.length))![1]);
    if (!/\/$/.test(attributes) && !/^(?:input|br|hr|img|meta|link|wbr)$/.test(tag))
      open.push({ tag, shut, inside: shut || (tag === 'details' && !/\sopen(?:=|\s|$)/.test(attributes)) });
  }
  return stops;
};

const closers: (() => unknown)[] = [];
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of closers.splice(0).reverse()) await close();
});

/** A board whose every request fails: it shows the sample tasks, and with them the sample of 「规则与设置」. */
async function sampleBoard() {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
  const work = new WorkModel();
  work.configure('https://being.test/willow');
  const board = new WorkBoardModel(work, () => NOW);
  await board.load();
  return board;
}
/** A board on the real task service. `calls` is every request the page made that was not a read. */
async function liveBoard() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const calls: { method: string; path: string; body?: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const method = init?.method || 'GET';
    if (method !== 'GET') calls.push({ method, path: new URL(String(input)).pathname.replace('/api/work/', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return fixture.network.handle(new Request(String(input), init));
  }));
  const work = new WorkModel();
  work.configure(endpoint);
  const board = new WorkBoardModel(work);
  await board.load();
  expect(board.mode).toBe('live');
  const settings = async () => (await fixture.person('settings')).body.data as WorkSettingsView;
  return { ...fixture, board, calls, settings };
}
const render = (board: WorkBoardModel, initial?: WorkBoardInitial) => renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now: board.mode === 'sample' ? NOW : Date.now(), initial }));
const entry = (board: WorkBoardModel) => renderToStaticMarkup(createElement(WorkRulesEntry, { board }));
/** 「规则与设置」 as it is on the page, with whatever the forms start with. */
const panel = (board: WorkBoardModel, rules?: WorkRulesInitial) => {
  const html = /<article[^>]*aria-labelledby="work-rules-title".*<\/article>/s.exec(render(board, { rules }))?.[0];
  if (!html) throw new Error('「规则与设置」 is not on the page');
  return html;
};
const block = (html: string, id: 'ask' | 'reach' | 'standing' | 'handed' | 'decision') => {
  const from = html.search(new RegExp(`<section[^>]*data-section="${id}"`));
  if (from < 0) throw new Error(`No block ${id}`);
  const rest = html.slice(from + 1), next = rest.search(/<section[^>]*data-section="/);
  return html.slice(from, next < 0 ? undefined : from + 1 + next);
};
/** One setting: its line, its form and what the form says. */
const setting = (html: string, label: string) => {
  const row = /<ul[^>]*aria-label="三个数"[^>]*>(.*?)<\/ul>/s.exec(html)![1].split('</li>').find(part => part.includes(`<strong>${label}：`));
  if (!row) throw new Error(`No setting「${label}」`);
  return row;
};
/** The words of one kind, with their forms. */
const group = (html: string, touch: string) => new RegExp(`<section[^>]*aria-labelledby="work-keywords-${touch}"[^>]*>.*?</section>`, 's').exec(html)![0];
const labels = { grace: workSettings.graceMinutes.label, limit: workSettings.autoRunLimit.label, hours: workSettings.autoRunHours.label };
/** The one name each kind goes by, on this panel and everywhere else (SPEC-S6b 6.2). Written out here, not read from the code. */
const titles = ['撤不回的', '会被外面看到的', '要花钱的', '会动到别人东西的'];

describe('1.1 the way in', () => {
  it('names the three settings the way SPEC-S6a 1.2 does', () => {
    expect(labels).toEqual({ grace: '执行器多久没动静算失联', limit: '连续做完几件没人看就停下', hours: '没人看最多自己跑多久' });
  });

  // SPEC-UX2 §2: the board has two pages, the home and 全部, and no menu of four views. The button is over both.
  it('is a button in the page header on both pages of the board and over the sample tasks, and opens the panel from either', async () => {
    // The header is the Work page's own, outside the board: nothing a page of the board shows takes the button away. It is
    // there whenever the board is (the home, 全部, a task, the samples), and not on an execution, the goals or the imports.
    const page = readFileSync('desktop/renderer/app/components/work.tsx', 'utf8');
    expect(page).toMatch(/<div className=\{styles\.headerActions\}>\s*(?:\{\/\*[^*]*\*\/\}\s*)?\{endpoint && onBoard && <WorkRulesEntry board=\{board\} \/>\}/);
    expect(page).toContain("const onBoard = !work.importing && !inSession && !goalView;");

    const board = await sampleBoard();
    expect(board.mode).toBe('sample');
    for (const name of ['home', 'all'] as const) {
      board.show(name);
      expect(board.rulesOpen).toBe(false);
      expect(entry(board), name).toMatch(/^<button type="button"[^>]*>规则与设置/);
      expect(tabStops(entry(board)), name).toHaveLength(1);
      expect(render(board), name).not.toContain('work-rules-title');
      await board.openRules();
      expect(board.rulesOpen, name).toBe(true);
      const html = render(board);
      expect(html, name).toContain('<h2 id="work-rules-title" tabindex="-1">规则与设置</h2>');
      // Nothing on the board is the current place while the panel is up, and the button is.
      expect(html, name).not.toContain('aria-current');
      expect(entry(board), name).toContain('aria-current="page"');
      // The panel is there in place of the page, not over it; going to the page again puts the panel away.
      expect(html, name).not.toMatch(/data-group=|aria-label="筛选"/);
      board.show(name);
      expect(board.rulesOpen, name).toBe(false);
      expect(render(board), name).toMatch(name === 'home' ? /data-group="waiting"/ : /aria-label="筛选"/);
    }
    board.show('all');
    expect(board.rulesOpen).toBe(false);
    // Pressed while the panel is open, a task from the list takes its place.
    await board.openRules();
    board.open('work_sample_tax');
    expect(board.rulesOpen).toBe(false);
    expect(render(board)).not.toContain('work-rules-title');
  });

  it('opens over real tasks too, and says so when the task service has no settings to give', async () => {
    const { board } = await liveBoard();
    expect(entry(board)).toBe(`<button type="button" class="${/class="([^"]*)"/.exec(entry(board))![1]}">规则与设置</button>`);
    await board.openRules();
    expect(readable(panel(board))).toContain('什么时候先问你');

    // A task service from before the settings answers something else. The tasks stay; the panel says what happened and what to do.
    const sample = workSample(NOW);
    vi.stubGlobal('fetch', vi.fn(async (input: string) => String(input).includes('/api/subagent/tasks')
      ? new Response(JSON.stringify({ endpoint, tasks: [], items: [sample.items[1]], projects: [], goals: [] }), { headers: { 'Content-Type': 'application/json' } })
      : String(input).includes('/events') ? Response.json({ ok: true, data: { events: [], latest: 0, hasMore: false } })
      : String(input).endsWith('/decisions') ? Response.json({ ok: true, data: [] })
      : new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })));
    const work = new WorkModel();
    work.configure(endpoint);
    const old = new WorkBoardModel(work, () => NOW);
    await old.load();
    expect(old.mode).toBe('live');
    expect(entry(old)).toContain('>规则与设置</button>');
    await old.openRules();
    const text = readable(panel(old));
    expect(said(panel(old))).toContain('「规则与设置」读不到（本机的任务服务还没有「规则与设置」这个接口，返回 404）。任务照常显示。点「再试一次」重读。');
    expect(button(panel(old), '再试一次').disabled).toBe(false);
    expect(panel(old)).not.toContain('data-section=');
    expect(found(text, [...forbidden, ...retired])).toEqual([]);
  });

  it('puts the three blocks in the order 什么时候先问你, Being 自己能跑多远, 你答过「以后你自己定」的事, and no longer lists the rules under 全部', async () => {
    const board = await sampleBoard();
    board.show('all');
    const all = render(board);
    expect(all).not.toContain('规则列表');
    expect(all).not.toContain('以后你自己定');
    await board.openRules();
    const html = panel(board);
    expect([...html.matchAll(/data-section="([^"]+)"/g)].map(match => match[1])).toEqual(['ask', 'reach', 'standing']);
    expect([...html.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map(match => match[1])).toEqual(['什么时候先问你', 'Being 自己能跑多远', '你答过「以后你自己定」的事']);
    expect(block(html, 'standing')).toContain('aria-label="规则列表"');

    // The same on real tasks: the list of rules is in the panel and nowhere on 全部.
    const live = await liveBoard();
    live.board.show('all');
    expect(render(live.board)).not.toContain('以后你自己定');
    await live.board.openRules();
    expect([...panel(live.board).matchAll(/data-section="([^"]+)"/g)].map(match => match[1])).toEqual(['ask', 'reach', 'standing']);
  });

  it('carries a dot and says how many of the Being\'s changes are unseen; opening the panel is seeing them', async () => {
    const board = await sampleBoard();
    expect(board.unseen).toBe(3);
    expect(entry(board)).toContain('aria-label="规则与设置，有 3 处 Being 改的设置你还没看"');
    expect(entry(board)).toMatch(/<span class="[^"]*rulesDot[^"]*" aria-hidden="true"><\/span>/);
    await board.openRules();
    expect(board.unseen).toBe(0);
    expect(entry(board)).not.toContain('aria-label');
    expect(entry(board)).not.toContain('rulesDot');
    // What was unseen stays marked for as long as the panel is open: one word, one number, one directory.
    const open = panel(board);
    expect(readable(open)).toContain('有 3 处是 Being 改的，你之前没看过。下面标了「你还没看过」。');
    expect([...open.matchAll(/<li data-fresh="true">(.*?)<\/li>/gs)].map(match => match[1].replace(/<[^>]*>/g, ''))).toEqual([
      '你还没看过Being 在「会被外面看到的」里加了「群发」 · 5 小时前 · 理由：群发是发给外面的人看的',
      '你还没看过Being 把「连续做完几件没人看就停下」从 10 件改成 5 件 · 3 小时前 · 没写理由',
      '你还没看过Being 登记了 /Users/you/Projects/site-copy · 4 小时前 · 理由：定价页的文案在这个仓库里，要改就得先登记',
    ]);
    // Closed and opened again, nothing is new.
    board.closeRules();
    await board.openRules();
    expect(panel(board)).not.toContain('你还没看过');
    expect(panel(board)).not.toContain('data-fresh');
  });

  it('counts what a real Being changed — a setting, a word, a directory it registered — and tells the task service they were seen', async () => {
    const { board, calls, command, settings, root } = await liveBoard();
    expect(board.unseen).toBe(0);
    await command('config', { key: 'autoRunLimit', value: 4 });
    await command('config', { touch: 'outward', add: '群发' });
    await command('add-project', { directory: root, reason: '要在这个目录里干活' });
    // The person's own change is not the Being's, and is not counted.
    await board.changeKeyword('spend', '续费', 'added');
    expect((await settings()).unseen).toHaveLength(3);
    expect(board.unseen).toBe(3);
    expect(entry(board)).toContain('aria-label="规则与设置，有 3 处 Being 改的设置你还没看"');

    calls.length = 0;
    await board.openRules();
    expect(calls).toEqual([{ method: 'POST', path: 'events/read', body: { ids: expect.any(Array) } }]);
    expect((calls[0].body as { ids: string[] }).ids).toHaveLength(3);
    expect(board.unseen).toBe(0);
    expect(entry(board)).not.toContain('aria-label');
    expect((await settings()).unseen).toEqual([]);
    const fresh = [...panel(board).matchAll(/<li data-fresh="true">(.*?)<\/li>/gs)].map(match => match[1].replace(/<[^>]*>/g, ''));
    expect(fresh).toEqual([
      'Being 在「会被外面看到的」里加了「群发」 · 刚刚 · 没写理由',
      `Being 把「${labels.limit}」从 10 件改成 4 件 · 刚刚 · 没写理由`,
      `Being 登记了 ${realpathSync(root)} · 刚刚 · 理由：要在这个目录里干活`,
    ].map(line => `你还没看过${line}`));
    // The person's own word is listed and not marked.
    expect(said(panel(board))).toContain('你在「要花钱的」里加了「续费」 · 刚刚 · 没写理由');

    // What the Being changes while the panel is open is seen there, at the next read.
    await command('config', { key: 'graceMinutes', value: 5 });
    await board.sync();
    expect(board.unseen).toBe(0);
    expect((await settings()).unseen).toEqual([]);
    expect(panel(board)).toContain(`你还没看过</strong>Being 把「${labels.grace}」从 15 分钟改成 5 分钟`);
    // Read again after a restart, it is no longer new.
    board.closeRules();
    await board.load();
    expect(entry(board)).not.toContain('aria-label');
  });
});

describe('1.2 how far the Being goes by itself', () => {
  it('shows each setting by what it does, with its value, its default and its range as the task service gave them, and no name from the code', async () => {
    const { board, settings } = await liveBoard();
    await board.openRules();
    const html = panel(board), reach = block(html, 'reach');
    const { meta } = await settings();
    expect(meta).toEqual(workSettings);
    for (const row of Object.values(meta)) {
      const line = setting(reach, row.label);
      expect(line).toContain(`<strong>${row.label}：${row.initial} ${row.unit}</strong>`);
      expect(line).toContain(`默认 ${row.initial} ${row.unit}，可调 ${row.min} 到 ${row.max} ${row.unit}`);
    }
    expect(said(reach)).toContain(`${labels.grace}：15 分钟默认 15 分钟，可调 1 到 1440 分钟`);
    expect(said(reach)).toContain(`${labels.limit}：10 件默认 10 件，可调 1 到 100 件`);
    expect(said(reach)).toContain(`${labels.hours}：8 小时默认 8 小时，可调 0.5 到 72 小时`);
    expect(readable(html)).not.toMatch(keys);
    // The range on the page is the answer's, not a copy kept by the page.
    const narrowed = await sampleBoard();
    const sample = narrowed.settings!;
    (narrowed as unknown as { sample: { settings: WorkSettingsView } }).sample.settings = { ...sample, meta: { ...sample.meta, autoRunLimit: { ...sample.meta.autoRunLimit, initial: 7, min: 2, max: 9 } } };
    await narrowed.openRules();
    expect(setting(panel(narrowed), labels.limit)).toContain('默认 7 件，可调 2 到 9 件');
    expect(said(setting(panel(narrowed, { setting: { key: 'autoRunLimit', value: '10' } }), labels.limit))).toContain(`「${labels.limit}」只能填 2 到 9 之间的数（件）。`);
  });

  it('will not send a larger value without a reason: the button cannot be pressed, and the line under it is the task service\'s own refusal', async () => {
    const { board, calls, person } = await liveBoard();
    await board.openRules();
    calls.length = 0;
    const blank = setting(panel(board), labels.limit);
    expect(button(blank, '改成这个数').disabled).toBe(true);
    expect(blank).not.toContain('调大（必填）');

    const larger = setting(panel(board, { setting: { key: 'autoRunLimit', value: '20' } }), labels.limit);
    expect(button(larger, '改成这个数').disabled).toBe(true);
    expect(larger).toContain(`aria-label="为什么把「${labels.limit}」调大（必填）"`);
    // What the task service says to the same change is what the page says before it is sent.
    const refused = await person('settings', 'PUT', { key: 'autoRunLimit', value: 20 });
    expect(refused).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_argument' } } });
    const words = refused.body.error.message as string;
    expect(words).toBe(workSettingRefusals.loosened(workSettings.autoRunLimit, 10, 20));
    expect(words).toBe(`把「${labels.limit}」从 10 调大到 20 件是放宽，要写一句为什么。调小不用。`);
    expect(/<p[^>]*role="status"[^>]*>([^<]*)<\/p>/.exec(larger)![1]).toBe(words);
    // Spaces are no reason.
    expect(button(setting(panel(board, { setting: { key: 'autoRunLimit', value: '20', reason: '   ' } }), labels.limit), '改成这个数').disabled).toBe(true);
    const reasoned = setting(panel(board, { setting: { key: 'autoRunLimit', value: '20', reason: '这周都在出差' } }), labels.limit);
    expect(button(reasoned, '改成这个数').disabled).toBe(false);
    expect(reasoned).not.toContain('role="status"');

    // Sent past the page all the same, it is refused, and the page says what happened in the task service's words.
    expect(await board.changeSetting('autoRunLimit', 20, '')).toBe(false);
    expect(board.problem).toEqual({ what: '这个数没有改成', why: `${words}（「规则与设置」返回 400）`, next: '数还是原来的。照上面说的改好，再点一次「改成这个数」。' });
    expect(said(render(board))).toContain(`这个数没有改成（${words}（「规则与设置」返回 400））。数还是原来的。照上面说的改好，再点一次「改成这个数」。`);
    expect(board.settings!.settings.autoRunLimit).toBe(10);

    expect(await board.changeSetting('autoRunLimit', 20, '这周都在出差')).toBe(true);
    expect(calls.filter(call => call.path === 'settings').at(-1)).toEqual({ method: 'PUT', path: 'settings', body: { key: 'autoRunLimit', value: 20, reason: '这周都在出差' } });
    expect(board.problem).toBeUndefined();
    const after = panel(board);
    expect(setting(after, labels.limit)).toContain(`<strong>${labels.limit}：20 件</strong>`);
    expect(said(block(after, 'reach'))).toContain(`你把「${labels.limit}」从 10 件改成 20 件 · 刚刚 · 理由：这周都在出差`);
  });

  it('sends a smaller value as it is, with no reason asked, and it holds at once', async () => {
    const { board, calls, settings } = await liveBoard();
    await board.openRules();
    calls.length = 0;
    const smaller = setting(panel(board, { setting: { key: 'autoRunHours', value: '2.5' } }), labels.hours);
    expect(button(smaller, '改成这个数').disabled).toBe(false);
    expect(smaller).not.toContain('调大（必填）');
    expect(smaller).not.toContain('role="status"');
    expect(await board.changeSetting('autoRunHours', 2.5, '')).toBe(true);
    expect(calls).toEqual([{ method: 'PUT', path: 'settings', body: { key: 'autoRunHours', value: 2.5 } }]);
    expect((await settings()).settings.autoRunHours).toBe(2.5);
    expect(setting(panel(board), labels.hours)).toContain(`<strong>${labels.hours}：2.5 小时</strong>`);
    expect(said(block(panel(board), 'reach'))).toContain(`你把「${labels.hours}」从 8 小时改成 2.5 小时 · 刚刚 · 没写理由`);
  });

  it('stops a value outside the range, and one that changes nothing, with a sentence that says why', async () => {
    const { board, person } = await liveBoard();
    await board.openRules();
    const outside = setting(panel(board, { setting: { key: 'graceMinutes', value: '0' } }), labels.grace);
    expect(button(outside, '改成这个数').disabled).toBe(true);
    const refused = await person('settings', 'PUT', { key: 'graceMinutes', value: 0 });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe(`「${labels.grace}」只能填 1 到 1440 之间的数（分钟）。`);
    expect(/<p[^>]*role="status"[^>]*>([^<]*)<\/p>/.exec(outside)![1]).toBe(refused.body.error.message);
    const same = setting(panel(board, { setting: { key: 'graceMinutes', value: '15' } }), labels.grace);
    expect(button(same, '改成这个数').disabled).toBe(true);
    expect(/<p[^>]*role="status"[^>]*>([^<]*)<\/p>/.exec(same)![1]).toBe('现在就是 15 分钟，不用改。');
  });

  it('takes the last change back through settings/revert, and offers nothing to take back before there is one', async () => {
    const { board, calls, settings } = await liveBoard();
    await board.openRules();
    const before = block(panel(board), 'reach');
    expect(button(before, '撤回上一次改动').disabled).toBe(true);
    expect(said(before)).toContain('现在没有可以撤回的改动。');
    expect(said(before)).toContain('这三个数还没有人改过，现在都是默认值。');

    await board.changeSetting('autoRunLimit', 3, '');
    const changed = block(panel(board), 'reach');
    expect(button(changed, '撤回上一次改动').disabled).toBe(false);
    expect(said(changed)).toContain(`会把「${labels.limit}」从 3 件改回 10 件。只撤回你自己最近改的那一次。`);
    calls.length = 0;
    expect(await board.revertSetting()).toBe(true);
    expect(calls).toEqual([{ method: 'POST', path: 'settings/revert', body: {} }]);
    expect((await settings()).settings.autoRunLimit).toBe(10);
    const after = block(panel(board), 'reach');
    expect(setting(after, labels.limit)).toContain(`<strong>${labels.limit}：10 件</strong>`);
    expect([...after.matchAll(/<ol[^>]*aria-label="最近改过的数"[^>]*>(.*?)<\/ol>/gs)][0][1].split('</li>').filter(Boolean).map(row => row.replace(/<[^>]*>/g, ''))).toEqual([
      `你把「${labels.limit}」从 3 件改成 10 件 · 刚刚 · 理由：撤回上一次改动`,
      `你把「${labels.limit}」从 10 件改成 3 件 · 刚刚 · 没写理由`,
    ]);
  });

  it('lists the last changes with who, when, from what to what and why, the Being\'s marked until the reader has seen them', async () => {
    const board = await sampleBoard();
    await board.openRules();
    const list = /<ol[^>]*aria-label="最近改过的数"[^>]*>(.*?)<\/ol>/s.exec(panel(board))![1];
    expect(list.split('</li>').filter(Boolean).map(row => row.replace(/<[^>]*>/g, ''))).toEqual([
      '你还没看过Being 把「连续做完几件没人看就停下」从 10 件改成 5 件 · 3 小时前 · 没写理由',
      `你把「没人看最多自己跑多久」从 8 小时改成 12 小时 · ${workClock(board.settings!.changes[0].at)} · 理由：这周白天都在开会，晚上才有空看`,
    ]);
    // Within a day it says how long ago and keeps the exact time on hover; older than that it says the date.
    expect(NOW - board.settings!.changes[0].at).toBeGreaterThan(24 * 3_600_000);
    expect(list).toContain(`<time dateTime="${new Date(board.settings!.changes[1].at).toISOString()}" title="${workClock(board.settings!.changes[1].at)}">3 小时前</time>`);
    expect(list).toMatch(/<li data-fresh="true"><strong[^>]*>你还没看过<\/strong>Being 把/);
  });
});

describe('1.3 when the Being asks first', () => {
  it('opens with the sentence that says what the words do, and groups them under four titles a person would use', async () => {
    const board = await sampleBoard();
    await board.openRules();
    const ask = block(panel(board), 'ask');
    expect(/<header>.*?<p>([^<]*)<\/p>/s.exec(ask)![1]).toBe('Being 派出去的活里出现这些词，开工前会先问你。你自己点「派出去」「开始执行」或「再执行一轮」开的工，不会被问。');
    expect([...ask.matchAll(/<h4 id="work-keywords-[a-z]+">([^<]+)</g)].map(match => match[1])).toEqual(titles);
    // Each word is a block of its own with a way to remove it, and each kind ends in a box that adds one.
    const words = board.settings!.keywords;
    expect(tabStops(ask)).toEqual([
      ...words.irreversible.map(word => `删掉「${word}」`), '给「撤不回的」加一个词',
      ...words.outward.map(word => `删掉「${word}」`), '给「会被外面看到的」加一个词',
      ...words.spend.map(word => `删掉「${word}」`), '给「要花钱的」加一个词',
      '给「会动到别人东西的」加一个词',
    ]);
    expect(said(group(ask, 'others'))).toContain('这一类还没有词，Being 派出去的活不会因为这一类先问你。在下面加第一个。');
    expect(readable(ask)).not.toMatch(keys);
  });

  it('asks why before it removes a word, in the task service\'s own words, and removes nothing without it', async () => {
    const { board, calls, person, settings } = await liveBoard();
    await board.openRules();
    calls.length = 0;
    const asking = group(panel(board, { removing: { touch: 'spend', word: '付费' } }), 'spend');
    expect(button(asking, '删掉这个词').disabled).toBe(true);
    expect(button(asking, '不删了').disabled).toBe(false);
    expect(asking).toContain('为什么删掉「付费」（必填）');
    const refused = await person('settings/keywords', 'PUT', { touch: 'spend', remove: '付费' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe('删掉「付费」以后，带这个词的派发不再被拦下来确认，要写一句为什么。加词不用。');
    expect(said(asking)).toContain(refused.body.error.message);
    expect(button(group(panel(board, { removing: { touch: 'spend', word: '付费', reason: '  ' } }), 'spend'), '删掉这个词').disabled).toBe(true);
    expect(button(group(panel(board, { removing: { touch: 'spend', word: '付费', reason: '这个词太宽，买书也被拦' } }), 'spend'), '删掉这个词').disabled).toBe(false);
    // The form belongs to its own kind: no other kind shows it.
    expect(group(panel(board, { removing: { touch: 'spend', word: '付费' } }), 'outward')).not.toContain('删掉这个词');

    expect(await board.changeKeyword('spend', '付费', 'removed', '')).toBe(false);
    expect(board.problem).toEqual({ what: '「付费」没有删掉', why: `${refused.body.error.message}（「规则与设置」返回 400）`, next: '词还在表里。再点一次「删掉这个词」。' });
    expect((await settings()).keywords.spend).toContain('付费');
    expect(await board.changeKeyword('spend', '付费', 'removed', '这个词太宽，买书也被拦')).toBe(true);
    expect(calls.at(-1)).toEqual({ method: 'PUT', path: 'settings/keywords', body: { touch: 'spend', remove: '付费', reason: '这个词太宽，买书也被拦' } });
    expect((await settings()).keywords.spend).not.toContain('付费');
    const after = block(panel(board), 'ask');
    expect(group(after, 'spend')).not.toContain('删掉「付费」');
    expect(said(after)).toContain('你从「要花钱的」里删了「付费」 · 刚刚 · 理由：这个词太宽，买书也被拦');
  });

  it('adds a word with no reason asked, and says so when the word is already there', async () => {
    const { board, calls, settings } = await liveBoard();
    await board.openRules();
    calls.length = 0;
    const empty = group(panel(board), 'others');
    expect(button(empty, '加上').disabled).toBe(true);
    const typed = group(panel(board, { adding: { touch: 'others', word: '同事的分支' } }), 'others');
    expect(button(typed, '加上').disabled).toBe(false);
    // Adding has one box and one button: there is nowhere to write a reason, and none is sent.
    expect(tabStops(typed)).toEqual(['给「会动到别人东西的」加一个词', '加上']);
    expect(await board.changeKeyword('others', '同事的分支', 'added')).toBe(true);
    expect(calls).toEqual([{ method: 'PUT', path: 'settings/keywords', body: { touch: 'others', add: '同事的分支' } }]);
    expect((await settings()).keywords.others).toEqual(['同事的分支']);
    const after = panel(board);
    expect(tabStops(group(after, 'others'))).toEqual(['删掉「同事的分支」', '给「会动到别人东西的」加一个词']);
    expect(said(block(after, 'ask'))).toContain('你在「会动到别人东西的」里加了「同事的分支」 · 刚刚 · 没写理由');

    const again = group(panel(board, { adding: { touch: 'others', word: '同事的分支' } }), 'others');
    expect(button(again, '加上').disabled).toBe(true);
    expect(said(again)).toContain('「同事的分支」已经在这一类里了。');
  });

  it('lists the last changes of the words under the four kinds', async () => {
    const board = await sampleBoard();
    await board.openRules();
    const list = /<ol[^>]*aria-label="最近改过的词"[^>]*>(.*?)<\/ol>/s.exec(panel(board))![1];
    expect(list.split('</li>').filter(Boolean).map(row => row.replace(/<[^>]*>/g, ''))).toEqual([
      '你还没看过Being 在「会被外面看到的」里加了「群发」 · 5 小时前 · 理由：群发是发给外面的人看的',
      `你从「要花钱的」里删了「订阅」 · ${workClock(board.settings!.keywordChanges[0].at)} · 理由：订阅邮件列表是免费的`,
    ]);
    const { board: live } = await liveBoard();
    await live.openRules();
    expect(said(block(panel(live), 'ask'))).toContain('还没有人改过这些词，现在是一开始的那一套。');
  });
});

describe('1.4 what a top-level task hands over', () => {
  const titled = (board: WorkBoardModel, id: string) => { board.open(id); return render(board); };

  it('opens the detail of a top-level task that waits for the reader\'s check with 交给你看: one conclusion, the evidence of each check, where the result is', async () => {
    const board = await sampleBoard();
    const html = titled(board, 'work_sample_pricing');
    expect(board.task).toMatchObject({ state: 'waiting_check', label: '等你检查' });
    // It is the first block of the detail, above 要做什么.
    expect([...html.matchAll(/data-section="([^"]+)"/g)].map(match => match[1]).slice(0, 2)).toEqual(['handed', 'what']);
    const handed = block(html, 'handed');
    expect(handed).toContain('<h3 id="work-section-handed">交给你看</h3>');
    const lines = handed.replace(/<\/(?:p|li|h3)>/g, '\n').replace(/<[^>]*>/g, '').split('\n').map(line => line.trim()).filter(Boolean);
    expect(lines).toEqual([
      '交给你看',
      '第 1 版成果等你检查。先看结论，再对一遍每条检查的证据。',
      `结论：定价页已经换成新版三档价格：九个价格和价目表逐个对过，每一档下面都列了功能。手机上的排版我只在模拟窗口里看过，真机请你看一眼。 · 阿青 写的 · ${workClock(NOW - (4 * 60 + 40) * 60_000)}`,
      '第 1 条 三档价格和财务给的价目表一致：通过',
      '证据：node scripts/check-prices.mjs，exit 0：九个价格都和价目表一样。 · 阿青 · 核对过的',
      '第 2 条 每一档都列出包含的功能：通过',
      '证据：npm test -- pricing，exit 0：三档下面的功能列表都显示出来了。 · 阿青 · 核对过的',
      '第 3 条 手机上三档上下排开，不用横向滚动：待看',
      '证据：我这边没有真机，只在 390 宽的模拟窗口里看过，没有横向滚动条。真机请你看一眼。 · 阿青 · 做的人自己说的',
      'index.tsxsrc/pages/pricing/index.tsx',
      'tiers.jsonsrc/pages/pricing/tiers.json',
      'pricing.module.scsssrc/pages/pricing/pricing.module.scss',
      'https://staging.example.com/pricing',
      '拆成 2 件，全部做完。',
      '看完以后，在下面的「检查」里一条一条记结果；都通过了再点「标记完成」。',
    ]);
  });

  it('does not lay out the tasks below it: they are one line that counts them', async () => {
    const board = await sampleBoard();
    const handed = block(titled(board, 'work_sample_pricing'), 'handed');
    for (const child of board.data.items.filter(row => row.parentId === 'work_sample_pricing')) {
      expect(child.title).toBeTruthy();
      expect(handed).not.toContain(child.title);
    }
    expect(board.data.items.filter(row => row.parentId === 'work_sample_pricing')).toHaveLength(2);
    expect(handed).not.toMatch(/<(?:details|button|a)[\s>]/);
    expect(tabStops(handed)).toEqual([]);
    // The count is of the tasks directly below, and says how many are not over yet.
    const data = workSample(NOW);
    const task = (items = data.items) => ({ ...board.tasks.find(row => row.item.id === 'work_sample_pricing')!, item: items.find(row => row.id === 'work_sample_pricing')! });
    expect(workHanded(data, task())!.below).toEqual({ total: 2, open: 0, done: 2, cancelled: 0 });
    const open = data.items.map(row => row.id === 'work_sample_pricing_page' ? { ...row, closed: undefined } : row);
    expect(workHanded({ ...data, items: open }, task(open))!.below).toEqual({ total: 2, open: 1, done: 1, cancelled: 0 });
  });

  it('shows on the page 「还有 M 件没完」 when a task below is not over, and is absent from a task that is itself below another', async () => {
    const sample = workSample(NOW);
    // The same sample, with the first-screen task moved under the pricing task: it waits for a check and is not top-level.
    const items = sample.items.map(row => row.id === 'work_sample_hero' ? { ...row, parentId: 'work_sample_pricing' } : row);
    vi.stubGlobal('fetch', vi.fn(async (input: string) => String(input).includes('/api/subagent/tasks')
      ? Response.json({ endpoint, tasks: [], items, verdicts: sample.verdicts, projects: sample.projects, goals: sample.goals })
      : String(input).includes('/events') ? Response.json({ ok: true, data: { events: [], latest: 0, hasMore: false } })
      : Response.json({ ok: true, data: [] })));
    const work = new WorkModel();
    work.configure(endpoint);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    expect(board.mode).toBe('live');
    const hero = titled(board, 'work_sample_hero');
    expect(board.task).toMatchObject({ state: 'waiting_check' });
    expect(hero).not.toContain('data-section="handed"');
    expect(readable(hero)).not.toContain('交给你看');
    const pricing = block(titled(board, 'work_sample_pricing'), 'handed');
    expect(said(pricing)).toContain('拆成 3 件，还有 1 件没完。');
    expect(pricing).not.toContain('官网首页首屏改版');
  });

  it('is on no task that does not wait for the reader\'s check, whatever else it waits for', async () => {
    const board = await sampleBoard();
    const shown = board.data.items.filter(row => { board.open(row.id); return render(board).includes('data-section="handed"'); }).map(row => row.id);
    expect(shown).toEqual(board.tasks.filter(task => !task.item.parentId && task.state === 'waiting_check').map(task => task.item.id));
    expect(shown).toEqual(['work_sample_hero', 'work_sample_pricing']);
    for (const task of board.tasks) expect(!!workHanded(board.data, task), task.item.id).toBe(shown.includes(task.item.id));
  });

  it('says 「Being 没写结论」 when nothing was said about the result, and still shows the evidence', async () => {
    const board = await sampleBoard();
    const handed = block(titled(board, 'work_sample_hero'), 'handed');
    const text = said(handed);
    expect(text).toContain('结论：Being 交回时没写结论，可以在对话里让它补。 直接看下面的证据和成果。');
    expect(handed).toMatch(/<strong>结论<\/strong>：Being 交回时没写结论，可以在对话里让它补。<span[^>]*> 直接看下面的证据和成果。<\/span>/);
    expect(text).toContain('第 2 版成果等你检查。');
    expect([...handed.matchAll(/<li><p><strong>第 (\d) 条<\/strong>/g)].map(match => match[1])).toEqual(['1', '2', '3']);
    // A check somebody judged shows the result and its evidence; one nobody has looked at says so.
    expect(text).toContain('第 1 条 首屏在 1440 和 390 两个宽度下都不出现横向滚动条：通过证据：阿青重新截图核对：两个宽度都没有横向滚动条。 · 阿青 · 核对过的');
    expect(text).toContain('第 2 条 首屏主按钮跳到 /signup：还没人看这一版还没有人看过这一条，没有证据。');
    // No task below it: the line that counts them is not there.
    expect(text).not.toContain('拆成');
    // A summary of spaces is no conclusion either.
    const data = workSample(NOW);
    const pricing = data.items.find(row => row.id === 'work_sample_pricing')!;
    const blank = { ...pricing, deliveries: pricing.deliveries!.map(row => ({ ...row, summary: '  ' })) };
    expect(workHanded(data, { item: blank, state: 'waiting_check', version: 1 })!.conclusion).toBeUndefined();
  });
});

describe('1.5 the decision card', () => {
  const card = (decision: WorkDecision, props: Partial<Parameters<typeof WorkDecisionCard>[0]> = {}) =>
    renderToStaticMarkup(createElement(WorkDecisionCard, { decision, busy: false, onDecide() {}, onDefer() {}, ...props }));

  it('makes every option the button that chooses it, and gives each of the three answers to a dispatch one sentence', async () => {
    const board = await sampleBoard();
    const decision = board.data.decisions.find(row => row.threshold)!;
    expect(decision.options).toEqual(workThresholdOptions(['outward']));
    const html = card(decision);
    expect([...html.matchAll(/<li[^>]*><button[^>]*>([^<]*)(?:<span[^>]*>建议<\/span>)?<\/button><span>([^<]*)/g)].map(match => [match[1], match[2]])).toEqual([
      ['这次可以', '只放行这一次，马上按原样开工；下次碰到同样的事还会再问你。'],
      ['不行', '这次不开工；会告诉 Being，由它决定这件任务接下来怎么办。'],
      ['这一类以后你自己定', '这次马上按原样开工，并记成一条规则：这个项目里碰到「会被外面看到的」这种事，以后不用先问你；在「规则与设置」里随时能撤销。'],
    ]);
    expect(tabStops(html)).toEqual(['这次可以', '不行', '这一类以后你自己定', '先不决定']);
    expect(html).not.toMatch(/选 [A-C]/);
    // Any other decision letters its options, and they are buttons all the same.
    const other = card(board.data.decisions.find(row => !row.threshold)!);
    expect(tabStops(other)).toEqual(['A. 只算新订单', 'B. 全部重算', '先不决定']);
    // While it is busy nothing can be pressed twice.
    expect(tabStops(card(decision, { busy: true }))).toEqual([]);
  });

  it('says on the card that the Being was told and when, and does not say so before it was', async () => {
    const board = await sampleBoard();
    const asked = board.data.decisions.find(row => row.threshold)!;
    expect(workTold(board.data.events, asked)).toBeUndefined();
    await board.decide(asked, 'once');
    const decided = board.data.decisions.find(row => row.id === asked.id)!;
    const told = workTold(board.data.events, decided);
    expect(told).toEqual({ at: NOW, error: undefined, retrying: false });
    const line = card(decided, { told });
    expect(line).not.toContain('<article');
    // The question is one paragraph and the answer the next (S7a 1.7), so nothing stands between them once the tags are gone.
    expect(line).toContain(`<p><strong>已定</strong>：${asked.question}</p>`);
    expect(line).toMatch(/data-chosen="true"[^>]*>.*?这次可以/);
    expect(said(line)).toContain(`已定：${asked.question}`);
    expect(said(line)).toContain(`这次可以你 · ${workClock(NOW)}`);
    expect(said(line)).toContain(`已告诉 Being · ${workClock(NOW)}`);
    expect(line).toMatch(new RegExp(`<span[^>]*role="status">已告诉 Being · ${workClock(NOW)}</span>`));
    // On the page, in the task: the same line.
    board.open(decided.workId!);
    // SPEC-UX5 2: this task's owner is the Being 阿青, so the page names 阿青. A card rendered without a name still says Being.
    expect(said(block(render(board), 'decision'))).toContain(`已告诉阿青 · ${workClock(NOW)}`);

    // Not yet told, it says so. Refused, it says why, and whether it will be tried again.
    const event = (wake: WorkEvent['wake']): WorkEvent => ({ ...board.data.events.at(-1)!, wake });
    const waiting = workTold([event({ class: 'needs_you' })], decided);
    expect(waiting).toEqual({ at: undefined, error: undefined, retrying: false });
    expect(said(card(decided, { told: waiting }))).toContain('正在告诉 Being…');
    expect(said(card(decided, { told: waiting }))).not.toContain('已告诉 Being');
    const failed = workTold([event({ class: 'needs_you', error: 'Being 连不上。', retryAt: NOW + 60_000 })], decided);
    expect(said(card(decided, { told: failed }))).toContain('还没有告诉到 Being：Being 连不上。过一会儿会自动再试。');
    expect(said(card(decided, { told: workTold([event({ class: 'needs_you', error: 'Being 连不上' })], decided) }))).toMatch(/还没有告诉到 Being：Being 连不上。(?!过一会儿)/);
    // An answer with no update to read the telling from says nothing about it.
    expect(said(card(decided))).not.toMatch(/告诉/);
  });

  it('shows the rule in the third block of 「规则与设置」 as soon as 「这一类以后你自己定」 is chosen', async () => {
    const board = await sampleBoard();
    const asked = board.data.decisions.find(row => row.threshold)!;
    await board.openRules();
    expect(said(block(panel(board), 'standing'))).toContain('1 条在用。');
    await board.decide(asked, 'always');
    const standing = block(panel(board), 'standing');
    expect(said(standing)).toContain('2 条在用。');
    expect(said(standing)).toContain(`在用：官网改版里碰到「会被外面看到的」这种事，不用先问你 · 你 · ${workClock(NOW)} 定的`);
    // The newest rule in force is first.
    expect(tabStops(standing)).toEqual(['撤销这条规则：碰到「会被外面看到的」这种事，不用先问你', '撤销这条规则：碰到「要花钱的」这种事、并且带「续费」这个词，不用先问你']);
    // Taken back, it stays in sight and no longer offers 撤销.
    await board.revokeRule(board.rules.find(rule => rule.fromDecision === asked.id)!);
    expect(said(block(panel(board), 'standing'))).toContain(`已撤销：官网改版里碰到「会被外面看到的」这种事，不用先问你 · 你 · ${workClock(NOW)} 定的 · ${workClock(NOW)} 撤销`);
    expect(tabStops(block(panel(board), 'standing'))).toEqual(['撤销这条规则：碰到「要花钱的」这种事、并且带「续费」这个词，不用先问你']);
  });

  it('does the same against the task service: the answer makes the rule, and the panel has it at the next look', async () => {
    const { board, atTask, person, calls, until } = await liveBoard();
    const project = (await (await fetch('beings://desktop/api/subagent/projects', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: process.cwd() }) })).json()) as { id: string; name: string };
    const id = (await atTask('note', { title: '给客户发版本说明', checks: ['客户收到了'], projectId: project.id })).item_id as string;
    const stopped = await atTask('dispatch', { item_id: id, executor: 'self', touches: ['outward'] });
    expect(stopped).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    await board.load();
    const asked = board.data.decisions.find(row => row.id === stopped.decision_id)!;
    expect(asked.options).toEqual(workThresholdOptions(['outward']));
    await board.openRules();
    expect(said(block(panel(board), 'standing'))).toContain('还没有规则。开工前问你的时候，点「这一类以后你自己定」，这里就会多一条。');
    // With no rule there is nothing to count.
    expect(said(block(panel(board), 'standing'))).not.toContain('条在用');

    calls.length = 0;
    expect(await board.decide(asked, 'always')).toBe(true);
    expect(calls[0]).toEqual({ method: 'POST', path: `decisions/${asked.id}/decide`, body: { choice: 'always', decidedBy: '你' } });
    expect(board.rules).toMatchObject([{ project: project.id, touch: 'outward', fromDecision: asked.id }]);
    const standing = block(panel(board), 'standing');
    expect(said(standing)).toContain('1 条在用。');
    expect(said(standing)).toContain(`在用：${project.name}里碰到「会被外面看到的」这种事，不用先问你 · 你 · `);
    expect((await person('settings')).body.data.rules).toHaveLength(1);

    // The card folds into its line, and says the Being was told once it has been.
    await until(async () => { await board.sync(); return !!workTold(board.data.events, board.data.decisions.find(row => row.id === asked.id)!)?.at; }, 'the Being to be told of the answer');
    board.open(id);
    expect(said(block(render(board), 'decision'))).toMatch(/已定：.*可以吗？.*?这一类以后你自己定.*?已告诉 Being/);
  });
});

describe('words, and the keyboard', () => {
  /** 「规则与设置」 in every state it has on the sample: as it opens, each form filled in each way, and after each action, refused or not. */
  async function everyPanel() {
    const board = await sampleBoard();
    const pages: string[] = [entry(board)];
    await board.openRules();
    pages.push(entry(board), render(board));
    for (const rules of [
      { setting: { key: 'autoRunLimit', value: '50' } }, { setting: { key: 'autoRunLimit', value: '50', reason: '这周都在出差' } },
      { setting: { key: 'autoRunLimit', value: '500' } }, { setting: { key: 'autoRunLimit', value: '5' } }, { setting: { key: 'graceMinutes', value: '3' } },
      { setting: { key: 'autoRunHours', value: '0.1' } }, { setting: { key: 'autoRunHours', value: '24' } },
      { removing: { touch: 'outward', word: '群发' } }, { removing: { touch: 'outward', word: '群发', reason: '不用拦了' } },
      { removing: { touch: 'irreversible', word: 'rm -rf' } }, { removing: { touch: 'spend', word: '付费' } },
      { adding: { touch: 'others', word: '同事的分支' } }, { adding: { touch: 'spend', word: '付费' } }, { adding: { touch: 'irreversible', word: '清空' } },
    ] as WorkRulesInitial[]) pages.push(render(board, { rules }));
    await board.changeSetting('graceMinutes', 3, '');
    await board.changeSetting('autoRunLimit', 50, '这周都在出差');
    await board.revertSetting();
    await board.changeKeyword('others', '同事的分支', 'added');
    await board.changeKeyword('outward', '群发', 'removed', '不用拦了');
    await board.decide(board.data.decisions.find(row => row.threshold)!, 'always');
    await board.revokeRule(board.rules[0]);
    pages.push(render(board));
    return { board, pages };
  }

  it('prints none of the forbidden or retired words in 「规则与设置」: the way in, the three blocks, every form, every refusal', async () => {
    const { board, pages } = await everyPanel();
    // Every refusal the page shows before sending, and every one the task service sends back, in the sentence the page wraps it in.
    for (const meta of Object.values(workSettings)) pages.push(workSettingRefusals.range(meta), workSettingRefusals.loosened(meta, meta.min, meta.max));
    pages.push(workSettingRefusals.removed('付费'));
    const live = await liveBoard();
    await live.board.openRules();
    for (const refused of [
      () => live.board.changeSetting('autoRunLimit', 500, ''), () => live.board.changeSetting('autoRunLimit', 50, ''), () => live.board.revertSetting(),
      () => live.board.changeKeyword('spend', '付费', 'removed', ''), () => live.board.changeKeyword('spend', '没有这个词', 'removed', '删掉'),
      () => live.board.changeKeyword('others', '  ', 'added'), () => live.board.changeSetting('autoRunLimit', Number.NaN, ''),
    ]) {
      expect(await refused()).toBe(false);
      const { what, why, next } = live.board.problem!;
      pages.push(`${what}（${why}）。${next}`);
    }
    // The settings unread, and the settings being read.
    live.board.settingsProblem = { what: '「规则与设置」读不到', why: '连不上本机的任务服务，「规则与设置」这个请求没有发出去', next: '任务照常显示。点「再试一次」重读。' };
    pages.push(panel(live.board).replace(/<section[^>]*data-section="ask".*$/s, ''));
    const text = readable(pages.join('\n'));
    for (const line of ['什么时候先问你', 'Being 自己能跑多远', '你答过「以后你自己定」的事', '要写一句为什么', '只能填 1 到 100 之间的数（件）', '已经在这一类里了', '没有可以撤回的改动', '读不到', '已撤销'])
      expect(text, line).toContain(line);
    // SPEC-S6b 6.1: the forbidden words are looked for in the page's own wording, with what the word blocks hold left out.
    expect(found(readable(withoutKeywordSlots(pages.join('\n'))), forbidden)).toEqual([]);
    expect(found(text, retired)).toEqual([]);
    expect(text).not.toMatch(keys);
    expect(text).not.toMatch(/\/api\/|settings|keywords|@work|@task/);
    expect(board.problem).toBeUndefined();
  });

  it('prints none of them in 「规则与设置」 over real tasks before anything was changed: the panel with the words the task service ships reads clean', async () => {
    const { board } = await liveBoard();
    await board.openRules();
    const html = panel(board);
    const text = readable(html);
    // Every block is in its empty state here.
    for (const line of ['还没有人改过这些词，现在是一开始的那一套。', '这三个数还没有人改过，现在都是默认值。', '现在没有可以撤回的改动。',
      'Being 还没有自己登记过项目目录。它登记了，这里会多一行。', '还没有规则。开工前问你的时候，点「这一类以后你自己定」，这里就会多一条。'])
      expect(text, line).toContain(line);
    expect(found(text, retired)).toEqual([]);
    // SPEC-S6b 6.1 (REPORT-S6a 0.1 asked which of the two gives way). SPEC-S5b 1.1 makes `truncate` a default keyword and
    // the panel shows every keyword as it is; the letters of the forbidden `run` are in it. A keyword is data, typed by a
    // person or the Being, so the scan reads the page with the word blocks emptied. The lists are the ones at the top
    // of this file, unshortened, and the panel is the real one: the word is on it, twice, and the scan is clean.
    expect(board.settings!.keywords.irreversible).toContain('truncate');
    expect([...text.matchAll(/[^\n]*run[^\n]*/gi)].map(match => match[0])).toEqual(['truncate', '删掉「truncate」']);
    expect(found(readable(withoutKeywordSlots(html)), forbidden)).toEqual([]);
  });

  it('leaves out of that scan the word blocks and nothing else: the same letters anywhere else on the panel are reported', async () => {
    const { board } = await liveBoard();
    await board.openRules();
    const html = panel(board);
    const words = Object.values(board.settings!.keywords).flat();
    const lines = (text: string) => text.split('\n').filter(Boolean);
    const scan = (page: string) => found(readable(withoutKeywordSlots(page)), forbidden);

    // What the emptying takes away is each word once and its echo in the name of its own button once. Every other line is still read.
    const whole = lines(readable(html)), emptied = lines(readable(withoutKeywordSlots(html)));
    expect(words.length).toBeGreaterThan(10);
    expect(whole.filter(line => !emptied.includes(line)).sort()).toEqual([...words, ...words.map(word => `删掉「${word}」`)].sort());
    expect(emptied.filter(line => line === '删掉「」')).toHaveLength(words.length);
    expect(emptied.filter(line => line !== '删掉「」')).toEqual(whole.filter(line => !words.includes(line) && !/^删掉「.*」$/.test(line)));
    for (const line of ['什么时候先问你', '撤不回的', '给「撤不回的」加一个词', 'Being 自己能跑多远', '你答过「以后你自己定」的事']) expect(emptied, line).toContain(line);

    // 1. Wording of the page with `run` in it, inside the same block of the panel and right beside the word blocks, is reported.
    const sentence = 'Being 派出去的活里出现这些词，开工前会先问你。你自己点「派出去」「开始执行」或「再执行一轮」开的工，不会被问。';
    expect(html).toContain(`<p>${sentence}</p>`);
    expect(scan(html.replace(sentence, `${sentence}每次 run 之前都查。`))).toEqual(['run']);
    expect(scan(html.replace('>撤不回的<span', '>撤不回的（dry run 不算）<span'))).toEqual(['run']);
    // 2. So is a name read out by assistive technology that is not the name of a word block's own button.
    expect(scan(html.replace('aria-label="给「撤不回的」加一个词"', 'aria-label="给「撤不回的」加一个词，下一次 run 生效"'))).toEqual(['run']);
    // 3. The panel's own form that asks why a word is removed says the word again, outside its block. That is read too:
    //    the form for `truncate` is reported, and the form for a word without those letters is not.
    expect(readable(panel(board, { removing: { touch: 'irreversible', word: 'truncate' } }))).toContain('为什么删掉「truncate」（必填）');
    expect(scan(panel(board, { removing: { touch: 'irreversible', word: 'truncate' } }))).toEqual(['run']);
    expect(scan(panel(board, { removing: { touch: 'irreversible', word: 'rm -rf' } }))).toEqual([]);
    // 4. Only the echo of the block's own word is taken out of its button: any other name there, or one more attribute, is read.
    const block = /<span data-slot="keyword">truncate<\/span><button[^>]*aria-label="删掉「truncate」"[^>]*>/.exec(html)![0];
    expect(scan(html.replace(block, block.replace('删掉「truncate」', '删掉「run」')))).toEqual(['run']);
    expect(scan(html.replace(block, block.replace('aria-label="删掉「truncate」"', 'aria-label="删掉「truncate」" title="run"')))).toEqual(['run']);
    // 5. And every forbidden word is still found when it is wording: none got lost with the blocks.
    expect(scan(`${html}<p>${forbidden.join('，')}</p>`)).toEqual(forbidden);
  });

  it('prints none of them in 交给你看 or on a card that asks about a dispatch, open and answered', async () => {
    const board = await sampleBoard();
    const pages: string[] = [];
    for (const id of ['work_sample_pricing', 'work_sample_hero', 'work_sample_publish']) { board.open(id); pages.push(render(board)); }
    const asked = board.data.decisions.find(row => row.threshold)!;
    const card = (decision: WorkDecision, props: object = {}) => renderToStaticMarkup(createElement(WorkDecisionCard, { decision, busy: false, onDecide() {}, onDefer() {}, ...props }));
    pages.push(card(asked), card(asked, { initialMode: 'defer' }));
    for (const choice of ['once', 'no', 'always']) {
      const fresh = await sampleBoard();
      const decision = fresh.data.decisions.find(row => row.threshold)!;
      await fresh.decide(decision, choice);
      fresh.open(decision.workId!);
      pages.push(render(fresh));
      const decided = fresh.data.decisions.find(row => row.id === decision.id)!;
      pages.push(card(decided, { told: { retrying: false } }), card(decided, { told: { error: 'Being 连不上', retrying: true } }), card(decided, { told: { at: NOW, retrying: false } }),
        card(decided, { initialMode: 'change' }));
    }
    const data = workSample(NOW);
    const pricing = data.items.find(row => row.id === 'work_sample_pricing')!;
    expect(workHanded({ ...data, items: [{ ...pricing, criteria: [] }] }, { item: { ...pricing, criteria: [] }, state: 'waiting_check', version: 1 })!.checks).toEqual([]);
    const text = readable(pages.join('\n'));
    for (const line of ['交给你看', 'Being 交回时没写结论，可以在对话里让它补。', '拆成 2 件，全部做完。', '这一类以后你自己定', '已告诉 Being', '正在告诉 Being…', '还没有告诉到 Being'])
      expect(text, line).toContain(line);
    expect(found(text, forbidden)).toEqual([]);
    expect(found(text, retired)).toEqual([]);
  });

  it('reaches with Tab everything in 「规则与设置」 that can be pressed or typed in, in the order it is read', async () => {
    const board = await sampleBoard();
    await board.openRules();
    const words = board.settings!.keywords;
    const stops = tabStops(panel(board));
    expect(stops).toEqual([
      '回到任务',
      ...words.irreversible.map(word => `删掉「${word}」`), '给「撤不回的」加一个词',
      ...words.outward.map(word => `删掉「${word}」`), '给「会被外面看到的」加一个词',
      ...words.spend.map(word => `删掉「${word}」`), '给「要花钱的」加一个词',
      '给「会动到别人东西的」加一个词',
      `把「${labels.grace}」改成多少分钟`, `把「${labels.limit}」改成多少件`, `把「${labels.hours}」改成多少小时`,
      '撤回上一次改动',
      '撤销这条规则：碰到「要花钱的」这种事、并且带「续费」这个词，不用先问你',
    ]);
    // Nothing that can be used is left out: every control that is not disabled is a stop, and none is taken out of the order.
    const html = panel(board, { setting: { key: 'autoRunLimit', value: '50', reason: '这周都在出差' }, removing: { touch: 'spend', word: '付费', reason: '太宽' }, adding: { touch: 'others', word: '同事的分支' } });
    const filled = tabStops(html);
    expect(filled).toHaveLength([...html.matchAll(/<(?:button|input)(?![^>]*\sdisabled)[^>]*>/g)].length);
    expect(html).not.toMatch(/tabindex="-1"[^>]*>(?!规则与设置)/);
    expect(filled.slice(filled.indexOf('删掉「purchase」') + 1, filled.indexOf('给「会动到别人东西的」加一个词') + 2)).toEqual([
      '为什么删掉「付费」（必填）', '不删了', '删掉这个词', '给「要花钱的」加一个词', '给「会动到别人东西的」加一个词', '加上']);
    expect(filled.slice(filled.indexOf(`把「${labels.limit}」改成多少件`), filled.indexOf(`把「${labels.hours}」改成多少小时`))).toEqual([
      `把「${labels.limit}」改成多少件`, `为什么把「${labels.limit}」调大（必填）`, '改成这个数']);
    // Every button starts with what it does. None is a bare 确定, 提交 or 执行.
    const names = [...html.matchAll(/<button[^>]*>(?:<[^>]*>)*([^<]*)/g)].map(match => match[1]);
    expect(names.filter(name => /^(?:确定|确认|提交|执行|OK|好的?)$/.test(name))).toEqual([]);
    expect(new Set(names)).toEqual(new Set(['回到任务', '×', '不删了', '删掉这个词', '加上', '改成这个数', '撤回上一次改动', '撤销']));
  });

  it('keeps `@work` out of everything under desktop/renderer/app (1.6)', () => {
    const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true })
      .flatMap(row => row.isDirectory() ? files(`${directory}/${row.name}`) : [`${directory}/${row.name}`]);
    const hits = files('desktop/renderer/app').filter(file => /\.(?:tsx?|scss|css|md)$/.test(file)).filter(file => readFileSync(file, 'utf8').includes('@work'));
    expect(hits).toEqual([]);
    expect(readFileSync('desktop/renderer/app/components/work-checks.tsx', 'utf8')).toContain('a Being closes a task through `@task end`');
  });
});

describe('1.6 the samples', () => {
  it('have a setting the Being changed and one the person changed, a word that was added, a rule in force and one taken back, and a top-level task handed over', () => {
    const { settings, items, decisions } = workSample(NOW);
    expect(settings!.changes.map(row => [row.by, row.key, row.from, row.to, row.reason])).toEqual([
      ['human', 'autoRunHours', 8, 12, '这周白天都在开会，晚上才有空看'], ['being', 'autoRunLimit', 10, 5, null]]);
    expect(settings!.settings).toEqual({ graceMinutes: 15, autoRunLimit: 5, autoRunHours: 12 });
    expect(settings!.keywordChanges.map(row => [row.by, row.change, row.touch, row.word])).toEqual([['human', 'removed', 'spend', '订阅'], ['being', 'added', 'outward', '群发']]);
    expect(settings!.keywords.outward).toContain('群发');
    expect(settings!.keywords.spend).not.toContain('订阅');
    expect(settings!.rules.map(rule => [rule.touch, !!rule.revokedAt])).toEqual([['spend', false], ['outward', true]]);
    expect(settings!.projects).toMatchObject([{ by: 'being', directory: '/Users/you/Projects/site-copy' }]);
    // Each unseen change is one of the changes listed, and is the Being's.
    const listed = [...settings!.changes, ...settings!.keywordChanges, ...settings!.projects];
    expect(settings!.unseen.map(id => listed.find(row => row.id === id)?.by)).toEqual(['being', 'being', 'being']);
    expect(items.find(row => row.id === 'work_sample_pricing')).toMatchObject({ parentId: '', deliveries: [{ version: 1, registeredBy: '阿青' }] });
    expect(decisions.filter(row => row.threshold)).toMatchObject([{ status: 'open', workId: 'work_sample_publish' }]);
  });
});

describe('S6b 6.3 the person starts a task whose question nobody answered', () => {
  /** The real task service with one executor, Codex, played here: a run stays out until `fail` ends it. */
  async function withCodex() {
    const live = await liveBoard();
    const native: SceneTask[] = [];
    const steps = new Map<string, SubagentStep[]>();
    live.network.bridge = new AgentBridge([{
      id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
      list: async () => ({ projects: [], tasks: native }),
      start: async (directory, message) => {
        const nativeId = `n${native.length + 1}`;
        native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
        steps.set(nativeId, [{ at: Date.now(), kind: 'started', input: message }]);
        return nativeId;
      },
      read: async nativeId => {
        const task = native.find(row => row.nativeId === nativeId)!;
        return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: `${task.id}:turn` }, steps: steps.get(nativeId)! }] };
      },
      send: async () => {}, cancel: async () => {}, close() {},
    }]);
    const fail = async (taskId: string, output: string) => {
      const task = native.find(row => row.id === taskId)!;
      steps.get(task.nativeId!)!.push({ at: Date.now(), kind: 'message', output });
      Object.assign(task, { status: 'failed', endedAt: Date.now() });
      live.network.bridge!.invalidate();
      await live.network.collectResults();
    };
    const project = (await (await fetch('beings://desktop/api/subagent/projects', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: live.root }) })).json()) as { id: string };
    live.board.sceneId = scene.scene_id;
    return { ...live, native, fail, project };
  }
  const detail = (html: string) => /<article[^>]*aria-labelledby="work-detail-title".*<\/article>/s.exec(html)?.[0] ?? html;

  it('leaves the card a question while the task is only opened, and once the person presses the button folds it into 已作废 with why, in the card and in the updates', async () => {
    const { board, atTask, person, calls, native, fail, project, decisions } = await withCodex();
    // A task whose first round failed, which the Being then sends out again: the dispatch is stopped and asks.
    const id = (await atTask('note', { title: '给客户发版本说明', checks: ['客户收到了'], projectId: project.id })).item_id as string;
    expect((await person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' })).status).toBe(201);
    await fail('agent_codex_n1', '连不上发信服务');
    const asked = await atTask('dispatch', { item_id: id, executor: 'codex', touches: ['outward'] });
    expect(asked).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    const question = '「给客户发版本说明」要开工，会碰到「会被外面看到的」这种事。要做的是：给客户发版本说明。可以吗？';

    // 1. Only opening the task: the page reads, writes nothing, and the card is still a question with its three answers.
    calls.length = 0;
    await board.load();
    board.open(id);
    const opened = detail(render(board));
    for (let again = 0; again < 2; again++) { await board.load(); board.open(id); render(board); }
    expect(calls).toEqual([]);
    expect((await decisions()).map(row => [row.id, row.status])).toEqual([[asked.decision_id, 'open']]);
    expect(said(opened)).toContain(question);
    expect(said(opened)).not.toContain('已作废');
    const card = /<section[^>]*aria-labelledby="work-decision-[^"]*".*?<\/section>/s.exec(opened)?.[0] ?? opened;
    expect([...card.matchAll(/<li[^>]*><button[^>]*>([^<]+)<\/button>/g)].map(match => match[1])).toEqual(['这次可以', '不行', '这一类以后你自己定']);
    // The button a person starts the task with is on the same page, enabled.
    expect(button(opened, '再执行一轮')).toEqual({ disabled: false });

    // 2. The person presses it.
    const task = board.tasks.find(row => row.item.id === id)!;
    expect(await board.start(task)).toBe(true);
    expect(calls.map(call => [call.method, call.path])).toEqual([['POST', `items/${id}/runs`]]);
    expect(native).toHaveLength(2);
    board.open(id);
    const after = detail(render(board));
    // The card is one line, in the shape of a card whose task was put back, and it says why. Nothing is left to press on it.
    // It names the button that was pressed, by the name it has on the page (S7a 1.4): this task had run once, so it was 「再执行一轮」.
    expect(after).toContain(`<p><strong>已作废</strong>：${question}</p><p class="${/class="([^"]*meta[^"]*)"/.exec(after)![1]}">你自己点了「再执行一轮」，这个问题不用再答</p>`);
    expect(said(after)).not.toContain('「开始」');
    for (const name of ['这次可以', '不行', '这一类以后你自己定', '先不决定', '怎么改主意', '现在决定']) expect(after, name).not.toMatch(new RegExp(`<button[^>]*>${name}`));
    // The updates of the task say what happened to the card and why.
    expect(said(after)).toContain(`决定作废：${question}`);
    expect(said(after)).toContain('你自己点了「再执行一轮」，这件任务已经开工。这张没有人答的卡跟着作废，不用再答；三个选项一个都没有选。');
    // S7a 1.1: the press itself and the wait it ended are said in a reader's words, with the same button in them, and nothing lists what was not found.
    expect(said(after)).toContain('你：自己点的开工，不用先问');
    expect(said(after)).toContain('你：不用再等你点头了你自己点了「再执行一轮」，那张卡作废了。');
    expect(said(after)).not.toMatch(/关键词命中|申报过的条目|门槛|等授权|「开始」/);
    // No answer was written anywhere: the decision has no choice, and no rule came of it.
    expect((await decisions())[0]).toMatchObject({ status: 'withdrawn', withdrawnBy: 'started' });
    expect((await decisions())[0]).not.toHaveProperty('choice');
    expect(board.rules).toEqual([]);
    expect((await person('rules')).body.data).toEqual([]);
    // And what the page now prints is clear of both word lists.
    expect(found(readable(after), forbidden)).toEqual([]);
    expect(found(readable(after), retired)).toEqual([]);
  });
});
