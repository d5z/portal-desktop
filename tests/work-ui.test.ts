import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { WorkChecks } from '../desktop/renderer/app/components/work-checks';
import { WorkDecisionCard } from '../desktop/renderer/app/components/work-decision-card';
import { WorkDispatch } from '../desktop/renderer/app/components/work-dispatch';
import { WorkGoalsPanel, workGoalPace } from '../desktop/renderer/app/components/work-goals';
import { WorkHandoffPanel } from '../desktop/renderer/app/components/work-handoff';
import { WorkCatchUpBanner, WorkProblemNote } from '../desktop/renderer/app/components/work-notices';
import { WorkRulesEntry, type WorkRulesInitial } from '../desktop/renderer/app/components/work-rules';
import { WorkAutomation, WorkProjectAutomation } from '../desktop/renderer/app/components/work-automation';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { workHomeWords } from '../desktop/renderer/app/models/work-home';
import {
  WorkBoardModel, workChecks, workDraftFromSentence, workDraftMissing, workRoundEnd, workRunOutcome, workTaskView, workViewTasks,
  type WorkBoardViewId, type WorkTaskView,
} from '../desktop/renderer/app/models/work-board';
import { workFailedRuns, workItemState, workNextActor, workSettingRefusals, workSettings, workStateReason, workUiState, workUiStateOrder, workUiStates, type WorkClosed, type WorkEvent, type WorkUiState, type WorkViewItem } from '../desktop/renderer/app/models/work-view';
import { workSample, workSampleAwayCount, workSampleCases } from '../desktop/renderer/app/models/work-view-fixtures';
import { workGroup, workListed, workPlace } from './support/work-home';
import { withoutKeywordSlots } from './support/work-keyword-slots';

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
const ENDPOINT = 'https://being.test/willow';
/** Words the interface must never print (SPEC-ui §0.2). */
const forbidden = ['投影', '对账', '拓扑', '编排', '收敛', '账本', '承诺账', '幂等', '游标', '回执', '落盘', 'payload', 'item', 'run', 'delivery', 'verdict', 'artifact'];
/** State words and stock phrases the new board replaces. 排队中 is not among them: it is the board's own word for a task nobody is working on. */
const retired = ['进行中', '待审核', '已阻塞', '执行中', '已完成', '待规划', '待办', '执行失败', '已中断', '状态同步中', '已达限额', '已超时', '加载失败', '暂无数据', '操作失败', '网络错误', '运行', '交付'];

/** Everything a reader can see or hear: text nodes plus the attributes assistive technology reads out. */
const readable = (html: string) => [
  html.replace(/<[^>]*>/g, '\n'),
  ...[...html.matchAll(/\s(?:aria-label|title|placeholder|alt)="([^"]*)"/g)].map(match => match[1]),
].join('\n');
const found = (text: string, words: readonly string[]) => words.filter(word => text.toLowerCase().includes(word.toLowerCase()));
const button = (html: string, label: string) => {
  const match = new RegExp(`<button[^>]*>(?:<[^>]*>)*${label}`).exec(html);
  if (!match) throw new Error(`No button「${label}」`);
  return { disabled: /\sdisabled(?:=""|[\s>])/.test(match[0]) };
};
/**
 * What the Tab key stops on, in order, each named the way it is read out. A stop is a native control that is not disabled,
 * not taken out of the tab order, and not inside something hidden, inert or still closed (a popover, a folded <details>).
 */
const tabStops = (html: string) => {
  const stops: string[] = [];
  const open: { tag: string; shut: boolean; inside: boolean }[] = [];
  for (const match of html.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s[^>]*)?)>/g)) {
    const [whole, closing, tag, attributes] = match;
    if (closing) { while (open.length && open.pop()!.tag !== tag); continue; }
    const parent = open.at(-1);
    // A folded <details> still offers its own <summary>.
    const shut = (tag === 'summary' ? !!parent?.shut : !!parent?.inside) || /\s(?:hidden|inert|popover)(?:=|\s|$)|\saria-hidden="true"/.test(attributes);
    const control = /^(?:button|input|textarea|select|summary)$/.test(tag) || (tag === 'a' && /\shref=/.test(attributes)) || /\stabindex="\d/.test(attributes);
    if (control && !shut && !/\sdisabled(?:=|\s|$)|\stabindex="-/.test(attributes))
      stops.push(/\saria-label="([^"]*)"/.exec(attributes)?.[1] ?? /^(?:<[^>]*>)*([^<]*)/.exec(html.slice(match.index + whole.length))![1]);
    if (!/\/$/.test(attributes) && !/^(?:input|br|hr|img|meta|link|wbr)$/.test(tag))
      open.push({ tag, shut, inside: shut || (tag === 'details' && !/\sopen(?:=|\s|$)/.test(attributes)) });
  }
  return stops;
};

const offline = () => vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
const storage = () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) });
  return values;
};
/** A board whose every request fails, which is what the client sees until the backend lands. `sampleOf` gives it another shape of the sample to show. */
async function sampleBoard(sampleOf?: ConstructorParameters<typeof WorkBoardModel>[2]) {
  offline();
  const work = new WorkModel();
  work.configure(ENDPOINT);
  const board = new WorkBoardModel(work, () => NOW, sampleOf);
  await board.load();
  return board;
}
const render = (board: WorkBoardModel, initial?: WorkBoardInitial) =>
  renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now: NOW, initial }));
/**
 * The part of the page that lists the tasks of one pick. There is no menu of views (SPEC-UX2): what waits for the reader
 * (`mine`) is the group 等你 of the home, what is under way or unclaimed (`doing`, `unclaimed`) is the group 正在做 with
 * every row opened, and `all` is the page 全部 (`workPlace`).
 */
const show = (board: WorkBoardModel, view: WorkBoardViewId, state: 'open' | WorkUiState = 'open') => workListed(render(board, workPlace(board, view, state)), view);
const card = (html: string, title: string) => {
  const match = new RegExp(`<li[^>]*data-state="[^"]*"[^>]*>(?:(?!</li>).)*${title}(?:(?!</li>).)*</li>`, 's').exec(html);
  if (!match) throw new Error(`No card for「${title}」`);
  return match[0];
};
const item = (fields: Partial<WorkViewItem> = {}): WorkViewItem => ({
  id: 'work_1', title: '任务', description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '',
  createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], ...fields,
});
const closed = (outcome: WorkClosed['outcome']): WorkClosed => ({ outcome, at: 3, by: { kind: 'human', display: '你' } });
const criteria = [{ id: 'work_1_c1', text: '能打开', addedAt: 1, addedBy: '你' }];
const delivered = { latestDelivery: { version: 1, resultId: 'r', runId: 'sub_1', at: 2 } };

beforeEach(() => { storage(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('state derivation (SPEC-backend §2)', () => {
  it('takes the first rule that holds, top to bottom', () => {
    const waiting = (kind: NonNullable<WorkViewItem['waiting']>['kind']) => ({ waiting: { kind, since: 1 } });
    expect(workUiState(item({ closed: closed('cancelled'), ...waiting('human_decision') }))).toBe('cancelled');
    expect(workUiState(item(waiting('human_decision')))).toBe('waiting_you');
    expect(workUiState(item({ closed: closed('done'), ...waiting('authorization') }))).toBe('waiting_you');
    expect(workUiState(item(waiting('external')))).toBe('waiting_others');
    expect(workUiState(item(waiting('resource')), { runs: [{ status: 'running' }] })).toBe('waiting_others');
    expect(workUiState(item(waiting('human_check')))).toBe('waiting_check');
    expect(workUiState(item({ closed: closed('done'), ...delivered }))).toBe('done');
    expect(workUiState(item(delivered), { runs: [{ status: 'queued' }] })).toBe('doing');
    expect(workUiState(item(delivered), { runs: [{ status: 'done' }] })).toBe('waiting_check');
    // Only a recorded close ends a task: an accepted version on an open one is still a result to look at.
    expect(workUiState(item({ ...delivered, acceptedDeliveryVersion: 1 }))).toBe('waiting_check');
    // With nothing running and nothing handed in, a task is 排队中, whoever owns it and whether or not it has a check yet.
    expect(workUiState(item())).toBe('queued');
    expect(workUiState(item({ criteria }))).toBe('queued');
    for (const kind of ['human', 'being', 'unclaimed'] as const) expect(workUiState(item({ criteria, owner: { kind, since: 1 } }))).toBe('queued');
    // 在做 takes a round that is going.
    expect(workUiState(item({ criteria, owner: { kind: 'being', since: 1 } }), { runs: [{ status: 'running' }] })).toBe('doing');
    // The word comes with the state, from the same derivation.
    expect(workItemState(item())).toEqual({ uiState: 'queued', label: '排队中', nextActor: 'nobody', stateReason: '还没有检查项，不能开工' });
  });

  it('shows 等别人, not 等你检查, when a task waits on something external and also has a result', () => {
    expect(workUiState(item({ ...delivered, waiting: { kind: 'external', since: 1 } }))).toBe('waiting_others');
    expect(workUiState(item(delivered), { waiting: { kind: 'external', since: 1 } })).toBe('waiting_others');
  });

  it('names who has to move next', () => {
    expect(workNextActor(item({ waiting: { kind: 'human_decision', since: 1 }, owner: { kind: 'being', id: 't_1', since: 1 } }))).toBe('you');
    expect(workNextActor(item({ waiting: { kind: 'human_check', since: 1 } }))).toBe('you');
    expect(workNextActor(item({ waiting: { kind: 'external', since: 1 }, owner: { kind: 'human', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item({ owner: { kind: 'human', since: 1 } }), { runs: [{ status: 'running' }] })).toBe('executor');
    expect(workNextActor(item({ ...delivered, executor: 'codex', owner: { kind: 'unclaimed', since: 1 } }))).toBe('you');
    expect(workNextActor(item({ owner: { kind: 'human', since: 1 } }))).toBe('you');
    expect(workNextActor(item({ owner: { kind: 'being', id: 't_1', since: 1 } }))).toBe('being');
    expect(workNextActor(item({ owner: { kind: 'unclaimed', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item({ closed: closed('done'), owner: { kind: 'human', since: 1 } }))).toBe('nobody');
    expect(workNextActor(item({ closed: closed('cancelled'), owner: { kind: 'human', since: 1 } }))).toBe('nobody');
  });

  it('is derived in one place: only the board model calls it, and nothing outside work-view imports the new contract from shared', () => {
    const contract = /\b(?:WorkOwner|WorkSource|WorkWaiting|WorkCriterion|WorkVerdict|WorkDecision|WorkEvent|WorkUiState|WorkItemState|WorkItemView|WorkClosed|workUiState|workNextActor|workStateReason|workItemState|workUiStateOrder|workUiStates|workOwnerKinds|workSources|workWaitingKinds|workVerdictResults|workDecisionStatus|workEventTypes)\b/;
    const callers: string[] = [];
    // work-view only passes the task contract on; it derives nothing itself.
    expect(readFileSync('desktop/renderer/app/models/work-view.ts', 'utf8').replace(/\/\*.*?\*\/|\/\/[^\n]*/gs, '')).not.toMatch(/\bfunction\b|=>/);
    for (const directory of ['desktop/renderer/app/components', 'desktop/renderer/app/models', 'desktop/renderer/app/hooks']) {
      for (const name of readdirSync(directory)) {
        if (!/\.tsx?$/.test(name) || name === 'work-view.ts') continue;
        const source = readFileSync(`${directory}/${name}`, 'utf8');
        if (/\bwork(?:UiState|NextActor|StateReason|ItemState)\(/.test(source)) callers.push(name);
        // No file turns a task's state into a word: the word arrives with the task as `label`. The word list is only read for the
        // filter's options and the goal counts, which name a state and no task.
        expect(source, name).not.toMatch(/workUiStates\[[^\]]*\.(?:state|uiState)\]/);
        for (const [statement] of source.matchAll(/import[^;]*from '[^']*shared\/work';/g)) expect(statement, name).not.toMatch(contract);
        if (/^work-(?:auth-rules|board|checks|decision-card|dispatch|handoff|notices|rules|session|status-share|task-card|task-detail|view-fixtures)\b/.test(name) || name === 'work.tsx')
          expect(source, name).not.toMatch(/from '[^']*shared\/work'/);
      }
    }
    expect(callers).toEqual(['work-board.ts']);
  });
});

describe('sample tasks', () => {
  it('cover every state, a decision, a returned check, a handoff and a catch-up', () => {
    const data = workSample(NOW);
    const states = new Set(data.items.map(row => workTaskView(data, row).state));
    expect([...states].sort()).toEqual(Object.keys(workUiStates).sort());
    expect(data.decisions.some(decision => decision.status === 'open')).toBe(true);
    expect(data.verdicts.some(row => row.result === 'return')).toBe(true);
    expect(data.items.some(row => (row.ownerHistory?.length || 0) > 1)).toBe(true);
    expect(data.events.filter(event => event.type === 'owner_changed').length).toBeGreaterThan(0);
    expect(new Set(data.events.map(event => event.source)).size).toBe(4);
    // What others wrote is read by the reader; what the reader wrote is read by the Being.
    expect(data.events.filter(event => !(event.actor.kind === 'human' ? event.beingReadAt : event.readAt))).toHaveLength(workSampleAwayCount);
  });
});

describe('goal rail', () => {
  it('shows every goal with its waiting counts and one click switches the tasks beside it', () => {
    const data = workSample(NOW);
    const site = data.goals[0];
    const billing = { ...site, id: 'goal_sample_billing', title: '把结算服务做稳' };
    const goals = [site, billing];
    // The tasks of the billing project name the second goal: a goal has the tasks that name it (SPEC-D1 §1.1).
    const projects = data.projects;
    const scoped = { ...data, goals, projects, items: data.items.map(row => row.projectId === 'proj_sample_billing' ? { ...row, goalId: billing.id } : row) };
    const tasks = scoped.items.map(row => workTaskView(scoped, row));
    const counts = (goalId: string) => {
      const rows = tasks.filter(task => task.goal?.id === goalId);
      return {
        doing: rows.filter(task => task.state === 'doing').length,
        waiting_you: rows.filter(task => task.state === 'waiting_you').length,
        waiting_check: rows.filter(task => task.state === 'waiting_check').length,
      };
    };
    const work = new WorkModel();
    work.configure(ENDPOINT);
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: scoped.items, goals, projects } as unknown as WorkModel['snapshot'];
    const renderGoals = () => renderToStaticMarkup(createElement(WorkGoalsPanel, {
      work, tasks, openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
    }));

    work.goalId = site.id;
    const siteHtml = readable(renderGoals());
    const siteCounts = counts(site.id), billingCounts = counts(billing.id);
    const pace = (id: string, counted: typeof siteCounts) => workGoalPace(counted, tasks.filter(task => task.goal?.id === id && task.state !== 'cancelled').length);
    expect(siteHtml).toContain(`${site.title}，${pace(site.id, siteCounts)}`);
    expect(siteHtml).toContain(`${billing.title}，${pace(billing.id, billingCounts)}`);
    expect(siteHtml).toContain('官网首页首屏改版');
    expect(siteHtml).toContain(workTaskView(scoped, scoped.items.find(row => row.id === 'work_sample_hero')!).label);
    expect(siteHtml).not.toContain('把结算页的税费算法换成新规则');

    work.openGoals(billing.id);
    const billingHtml = readable(renderGoals());
    expect(billingHtml).toContain('把结算页的税费算法换成新规则');
    expect(billingHtml).toContain(workTaskView(scoped, scoped.items.find(row => row.id === 'work_sample_tax')!).label);
    expect(billingHtml).not.toContain('官网首页首屏改版');
  });
});

describe('Work board', () => {
  it('still reads when every request fails: labelled samples, with what happened, why, and what to do next', async () => {
    const board = await sampleBoard();
    expect(board.mode).toBe('sample');
    // On the home the notice is a few words on the line over the list (SPEC-UX3 2). Pressing them opens it under the line.
    const shut = render(board);
    expect(shut).toMatch(/<button type="button" class="[^"]*barNote[^"]*" data-tone="note" aria-expanded="false" aria-controls="work-notes">1 条提醒<\/button>/);
    expect(shut).not.toContain('现在显示的是样例任务');
    const html = render(board, { note: true });
    expect(html).toContain('现在显示的是样例任务，不是你的真实任务');
    expect(html).toContain('连不上本机的任务服务');
    expect(html).toContain('点「再试一次」');
    expect(button(html, '再试一次').disabled).toBe(false);
    expect(readable(html)).not.toContain('加载失败');
  });

  // SPEC-UX2 §2: the menu of four views went. What it said is still said: what waits for the reader comes first and is
  // counted, and a task nobody took is in 正在做 and says 待认领 is what to press.
  it('opens on the home with what waits for the reader first and counted, no menu of views, and 待认领 as a word on its row', async () => {
    const board = await sampleBoard();
    expect(board.page).toBe('home');
    const html = render(board);
    expect(html).not.toMatch(/<nav|aria-label="任务视图"|aria-current/);
    // The groups in the order they are read, each a word and the number of its rows.
    expect([...html.matchAll(/<h2[^>]*class="[^"]*groupTitle[^"]*"[^>]*>([^<]+)<span[^>]*>([^<]+)<\/span>/g)].map(match => [match[1], match[2]]))
      .toEqual([['等你', '7 件'], ['正在做', '3 件'], ['刚做完', '3 件']]); // sample doing has no task listed under another, so the count is the rows
    const waiting = workGroup(html, 'waiting'), doing = workGroup(html, 'doing');
    expect(html.indexOf(waiting)).toBeLessThan(html.indexOf(doing));
    // The one task nobody took is a row of 正在做, and its line says what to press to take it. Who is responsible is a
    // word on the card in 全部 and on the page of the task; a row of the home has none.
    expect(doing.match(/还没有人负责，打开它交给自己或别人<\/span>/g)).toHaveLength(1);
    expect(card(doing, '整理上季度的客户反馈')).toContain('还没有人负责，打开它交给自己或别人</span>');
    expect(html).not.toContain('aria-label="负责人');
    // Ordered by state: what waits on the reader first, then checks, then what is in the reader's hands and not started.
    expect([...waiting.matchAll(/<li[^>]*data-state="([^"]+)"/g)].map(match => match[1])).toEqual(['waiting_you', 'waiting_you', 'waiting_you', 'waiting_you', 'waiting_check', 'waiting_check', 'queued']);
    expect(waiting).toContain('有一条决定等你');
    expect(waiting).toContain('第 2 版成果还有 2 条检查没看');
  });

  it('says on 该我动 that a task whose checks all passed only waits for the reader to mark it finished', async () => {
    const board = await sampleBoard();
    const task = board.tasks.find(row => row.item.id === 'work_sample_mail')!;
    expect(workChecks(board.data, task.item, task.version).map(row => row.verdict?.result)).toEqual(['pass', 'pass']);
    expect(task.item.closed).toBeUndefined();
    expect(task).toMatchObject({ state: 'waiting_you', nextActor: 'you' });
    const mine = card(show(board, 'mine'), '把发票邮件换成中文模板');
    expect(mine).toContain('data-state="waiting_you"');
    expect(mine).toMatch(/<span class="[^"]*rowWhy[^"]*" data-yours="true">全部检查已通过，等你确认完成<\/span>/);
    // That is all the task still needs, so the one thing at the end of its row is the reader's word (SPEC-UX3 3).
    expect(mine).toMatch(/<\/button><button type="button" class="[^"]*primary[^"]*"[^>]*tabindex="-1">确认完成<\/button><\/li>$/);
    expect(card(show(board, 'all'), '把发票邮件换成中文模板')).toMatch(/<p[^>]*>全部检查已通过，等你确认完成<\/p>/);
  });

  it('says on 该我动 that the last round failed, and keeps what the executor said apart from our sentence, word for word', async () => {
    const sample = workSample(NOW);
    const backup = sample.items.find(row => row.id === 'work_sample_backup')!;
    const failed = sample.runs.find(row => row.id === backup.runIds.at(-1))!;
    expect(backup.runIds).toHaveLength(1);
    expect(failed).toMatchObject({ status: 'failed', error: '连不上数据库：connect ETIMEDOUT 10.0.3.12:5432' });
    const reason = workStateReason(backup, { runs: [failed] });
    expect(reason).toBe(`上一轮失败：${failed.error}`);
    // S7c 1: what an executor said is never read for 「连不上执行器」. ETIMEDOUT here is the executor's own report of a database
    // it could not get to. SPEC-UX4 7 says that in the reader's words, and keeps the executor's words whole under 「详细」.
    const rowLine = (html: string) => {
      const match = /<span class="[^"]*rowWhy[^"]*"[^>]*>([^<]*)<\/span>/.exec(card(html, backup.title));
      if (!match) throw new Error('No reason on the row');
      return { line: match[1], quotes: card(html, backup.title).includes('<q') };
    };
    const plain = '上一轮失败：';
    const words = { why: plain, plain: '执行器太久没有回话', next: '可以再执行一轮；连着两次就看看执行器日志', said: failed.error };

    // Among the samples, which is where the wording scan reads it.
    const samples = await sampleBoard();
    expect(samples.tasks.find(row => row.item.id === backup.id)).toMatchObject({ state: 'waiting_you', nextActor: 'you', failed: true, ...words });
    expect(rowLine(show(samples, 'mine'))).toEqual({ line: `${plain}${words.plain}`, quotes: false });
    expect(show(samples, 'mine')).not.toContain(failed.error);
    expect(show(samples, 'mine')).not.toContain('连不上执行器');
    samples.open(backup.id);
    const detail = render(samples);
    expect(detail).toContain(`${words.plain}。${words.next}`);
    const folds = [...detail.matchAll(/<details class="[^"]*saidMore[^"]*">.*?<\/details>/gs)].map(match => match[0]);
    expect(folds.some(fold => fold.includes(failed.error!))).toBe(true);
    expect(detail.replace(/<details class="[^"]*saidMore[^"]*">.*?<\/details>/gs, '')).not.toContain(failed.error!);

    // And read from the task service: the same cut. The lead stays, the executor's words stay whole, folded.
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = String(input);
      const body = url.includes('/api/subagent/tasks')
        ? { endpoint: ENDPOINT, tasks: [{ ...failed, sceneId: 'scene' }], items: [backup], projects: [], goals: [] }
        : { ok: true, data: url.includes('/events') ? { events: [], latest: 0, hasMore: false } : [] };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }));
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    expect(board.mode).toBe('live');
    expect(board.tasks[0]).toMatchObject({ state: 'waiting_you', nextActor: 'you', failed: true, ...words });
    expect(board.tasks[0].why + (board.tasks[0].said || '')).toBe(reason);
    expect(rowLine(show(board, 'mine'))).toEqual({ line: `${plain}${words.plain}`, quotes: false });
  });

  it('keeps our own sentence whole when the executor gave no error, and quotes nothing', () => {
    const data = workSample(NOW);
    const backup = data.items.find(row => row.id === 'work_sample_backup')!;
    data.runs = data.runs.map(row => row.id === 'sub_sample_backup_1' ? { ...row, error: undefined } : row);
    const task = workTaskView(data, backup);
    expect(task).toMatchObject({ failed: true, why: '上一轮失败：执行器没有给出错误信息' });
    expect(task.said).toBeUndefined();
  });

  it('offers 再执行一轮 in the detail of a task whose last round failed, where the keyboard reaches it', async () => {
    const board = await sampleBoard();
    board.open('work_sample_backup');
    expect(board.task).toMatchObject({ state: 'waiting_you', nextActor: 'you', failed: true, active: false, rounds: 1 });
    const html = render(board);
    // SPEC-UX4 7: the line says what the executor's words come to, and what to do. The words themselves are folded under 「详细」. Nothing says 「连不上执行器」.
    expect(html).toMatch(/<p[^>]*>上一轮失败：执行器太久没有回话。可以再执行一轮；连着两次就看看执行器日志<\/p>/);
    expect(html).toMatch(/<details class="[^"]*saidMore[^"]*"><summary>详细<\/summary><q[^>]*>连不上数据库：connect ETIMEDOUT 10\.0\.3\.12:5432<\/q><\/details>/);
    expect(html).not.toContain('连不上执行器');
    expect(button(html, '再执行一轮').disabled).toBe(false);
    // A native button, in the tab order right after the owner: Tab reaches it, Enter or Space presses it. (S7d 3 took the stop on 「详细」 out again.)
    // The task was sent to Codex and is still yours, so there is no 接手 to offer.
    // SPEC-UX2 §3: its project is under no goal, so the facts of the task end with the way to put it under one. The
    // button is still the first of the actions, right after the facts.
    const stops = tabStops(/<article[^>]*aria-labelledby="work-task-title".*<\/article>/s.exec(html)![0]);
    expect(stops.slice(0, 5)).toEqual(['负责人：你。点开交接', '归到一个目标…', '详细', '再执行一轮', '更多']);
    // 取消任务 is in 「更多」, marked as the one that destroys, and is not a stop while that menu is shut.
    expect(html).toMatch(/popover="auto"[^>]*role="menu"[^>]*>.*?<button[^>]*data-danger="true"[^>]*>取消任务<\/button>/s);
    expect(stops).not.toContain('取消任务');
    expect(/<button[^>]*>再执行一轮/.exec(html)![0]).not.toMatch(/tabindex|aria-hidden|aria-disabled/);
    // Beside 接手 it says how the two differ: this one keeps the owner.
    expect(/<button[^>]*>再执行一轮/.exec(html)![0]).toContain('title="用同一个任务再派一次执行，负责人不变。「接手」是把负责人换成你。"');
    // Pressing it starts a round: the task is in hand again and the button leaves with the failure.
    expect(await board.start(board.task!)).toBe(true);
    expect(board.task).toMatchObject({ state: 'doing', nextActor: 'executor', failed: false, active: true, rounds: 2 });
    expect(tabStops(render(board))).not.toContain('再执行一轮');
  });

  it('decides 再执行一轮 from how the newest execution ended, never from the wording of the reason', async () => {
    type Round = { id: string; status: keyof typeof workRoundEnd; error?: string };
    /** The detail of one task as the task service returns it, with a conversation to start from. */
    const detail = async (row: WorkViewItem, rounds: Round[]) => {
      vi.stubGlobal('fetch', vi.fn(async (input: string) => {
        const url = String(input);
        const tasks = rounds.map((round, index) => ({ ...round, executor: 'codex', sceneId: 'scene', createdAt: NOW - (rounds.length - index) * 60_000 }));
        const body = url.includes('/api/subagent/tasks') ? { endpoint: ENDPOINT, tasks, items: [row], projects: [], goals: [] }
          : { ok: true, data: url.includes('/events') ? { events: [], latest: 0, hasMore: false } : [] };
        return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
      }));
      const work = new WorkModel();
      work.configure(ENDPOINT);
      const board = new WorkBoardModel(work, () => NOW);
      board.sceneId = 'scene';
      await board.load();
      board.open(row.id);
      expect(board.mode).toBe('live');
      return { task: board.task!, stops: tabStops(render(board)) };
    };
    const round = (status: Round['status'], error?: string): Round[] => [{ id: 'sub_1', status, error }];
    // No owner at all, so only the failed round can be what offers it. Each failed ending does, with or without an error. A round a
    // person stopped is one of them: it ends the round, not the task.
    const bare = item({ id: 'work_bare', runIds: ['sub_1'], criteria });
    for (const status of Object.keys(workFailedRuns) as (keyof typeof workFailedRuns)[]) {
      for (const error of [undefined, '随便一句别的话']) {
        const shown = await detail(bare, round(status, error));
        expect(shown.task, status).toMatchObject({ state: 'waiting_you', failed: true, active: false });
        expect(shown.stops, status).toContain('再执行一轮');
      }
    }
    // A reason that reads like a failure does not: the round itself ended well or left no word.
    const worded = item({ id: 'work_worded', runIds: ['sub_1'], waiting: { kind: 'human_decision', on: '你', detail: '上一轮失败：要不要重做', since: 1 } });
    for (const status of ['done', 'unknown'] as const) {
      const shown = await detail(worded, round(status));
      expect(shown.task, status).toMatchObject({ state: 'waiting_you', why: '等你决定：你，上一轮失败：要不要重做', failed: false });
      expect(shown.stops, status).not.toContain('再执行一轮');
    }
    // Not on a task that is over, and not while a newer round is already going.
    expect((await detail({ ...bare, closed: closed('cancelled') }, round('failed'))).stops).not.toContain('再执行一轮');
    expect((await detail({ ...bare, closed: closed('done') }, round('failed'))).stops).not.toContain('再执行一轮');
    const again = await detail({ ...bare, runIds: ['sub_1', 'sub_2'] }, [...round('failed'), { id: 'sub_2', status: 'running' }]);
    expect(again.task).toMatchObject({ state: 'doing', failed: false, active: true });
    expect(again.stops).not.toContain('再执行一轮');
  });

  // SPEC-UX2 §2: 待认领 is no entry with a badge any more. It is the word on the task wherever the task is listed: in
  // the line of its row on the home, and where the card says who is responsible in 全部.
  it('keeps the word 待认领 on the task nobody took, on the home and in 全部', async () => {
    const board = await sampleBoard();
    expect(card(show(board, 'unclaimed'), '整理上季度的客户反馈')).toContain('还没有人负责，打开它交给自己或别人');
    expect(card(show(board, 'all'), '整理上季度的客户反馈')).toContain('aria-label="负责人：待认领。点开交接"');
    expect(show(board, 'mine')).not.toContain('整理上季度的客户反馈');
  });

  it('renders each state as its own word and its own shape', async () => {
    const board = await sampleBoard();
    const html = show(board, 'all') + show(board, 'all', 'done') + show(board, 'all', 'cancelled');
    const shapes = new Set<string>();
    for (const state of Object.keys(workUiStates) as WorkUiState[]) {
      const mark = new RegExp(`<span[^>]*data-state="${state}"[^>]*>(<svg.*?</svg>)([^<]+)</span>`, 's').exec(html);
      expect(mark, state).not.toBeNull();
      if (state === 'queued') {
        expect(card(html, '整理上季度的客户反馈')).toMatch(/<span[^>]*data-state="queued"[^>]*>.*?<\/svg>待认领</s);
        expect(card(html, '写三月版本的发布说明')).toMatch(/<span[^>]*data-state="queued"[^>]*>.*?<\/svg>排队中</s);
      } else expect(mark![2]).toBe(workUiStates[state]);
      expect(mark![1]).toContain('aria-hidden="true"');
      shapes.add(mark![1]);
    }
    expect(shapes.size).toBe(7);
    expect(Object.values(workUiStates)).toEqual(['等你', '等别人', '等你检查', '在做', '排队中', '已做完', '已取消']);
    // Waiting on something external wins over an unchecked result.
    const waiting = card(html, '接入新的短信服务商');
    expect(waiting).toContain('data-state="waiting_others"');
    expect(waiting).toContain('等别人');
    expect(waiting).not.toContain('等你检查');
  });

  it('gives every card a state, title, owner, last action and three quick actions; the reason in 该我动 and in every other view (S7a 1.5)', async () => {
    const board = await sampleBoard();
    // The card, in 全部. When the task last moved is a time and nothing before it (SPEC-UX3 6).
    const all = card(show(board, 'all'), '官网首页首屏改版');
    expect(all).toContain('等你检查');
    // A task of the reader's says nothing of who has it (SPEC-UX4 6). Someone else's still names them, and is the way to hand it on.
    expect(all).not.toContain('负责人：你');
    expect(card(show(board, 'all'), '整理上季度的客户反馈')).toContain('aria-label="负责人：待认领。点开交接"');
    expect(all).toMatch(/<span class="[^"]*cardTime[^"]*">\d+ 分钟前<\/span>/);
    expect([...all.matchAll(/<button type="button">([^<]+)<\/button>/g)].map(match => match[1])).toEqual(['接手', '留言', '打开']);
    expect(all).toContain('第 2 版成果还有 2 条检查没看');
    // Its row on the home: the title, and one line with the reason, the goal and the time. No state word, nobody's name.
    const mine = card(show(board, 'mine'), '官网首页首屏改版');
    expect(readable(mine.replace(/\stitle="[^"]*"/, '')).split('\n').filter(Boolean)).toEqual(['官网首页首屏改版', '第 2 版成果还有 2 条检查没看', ' · ', '三月前把新版官网上线', ' · ', '20 分钟前', '›', '「官网首页首屏改版」的预览']);
    expect(readable(show(board, 'all'))).not.toMatch(/\d+\s*%/);
  });

  it('orders the task detail: an open 决定 before 要做什么, otherwise 要做什么, 成果, 决定 above 检查, 在等什么, 动态, history', async () => {
    const board = await sampleBoard();
    board.open('work_sample_tax');
    const html = render(board);
    // SPEC-UX5 1: while a decision is open it sits against the header, before 要做什么. The rest of the order is unchanged.
    expect([...html.matchAll(/data-section="([^"]+)"/g)].map(match => match[1])).toEqual(['decision', 'what', 'result', 'check', 'waiting', 'events', 'history']);
    expect(html.indexOf('id="work-task-title"')).toBeLessThan(html.indexOf('data-section="what"'));
    expect(html).toMatch(/最后动作 [^<]+ · 已经跑了 1 轮/);
    expect(html).not.toMatch(/<progress|role="progressbar"/);
    // 决定 and 在等什么 only appear when there is one.
    board.open('work_sample_csv');
    expect([...render(board).matchAll(/data-section="([^"]+)"/g)].map(match => match[1])).toEqual(['what', 'result', 'check', 'events', 'history']);
  });

  it('pairs 验收 with a line that says what it means, and tells sent from read', async () => {
    const board = await sampleBoard();
    board.open('work_sample_hero');
    const html = render(board);
    expect(html.match(/验收/g)).toHaveLength(1);
    expect(html).toMatch(/<dt>验收标准<\/dt><dd>\s*<p class="[^"]*">怎么算做完[^<]*<\/p>/);
    expect(html).toContain('未读');
    expect(html).toMatch(/已读 \d/);
    for (const source of ['做的人自己说的', '核对过的', '人确认的', '系统记下的']) expect(html).toContain(`>${source}</span>`);
    // A returned row on 第 1 版 stays on record; the other rows are not touched by it.
    expect(html).toContain('第 1 版 · 退回');
    expect(html).toContain('点了主按钮，跳到的是 /login，不是 /signup。');
    board.addNote('work_sample_hero', '主按钮我再点一次看看');
    expect(render(board)).toContain('已发出 · 未读');
  });

  it('shows your own line as read once the Being has read it, whatever your own read mark says', async () => {
    const board = await sampleBoard();
    board.open('work_sample_hero');
    const line = (title: string) => {
      const section = /<section[^>]*data-section="events".*?<\/section>/s.exec(render(board))![0];
      const match = new RegExp(`<li(?:\\s[^>]*)?>(?:(?!</li>).)*${title}(?:(?!</li>).)*</li>`, 's').exec(section);
      if (!match) throw new Error(`No line「${title}」`);
      return match[0];
    };
    const note = board.data.events.find(event => event.title === '主按钮要去 /signup，改好再交一版')!;
    expect(note).toMatchObject({ type: 'note_added', actor: { kind: 'human' }, beingReadAt: expect.any(Number) });
    expect(note.readAt).toBeUndefined();
    // Your note, read by the Being: no 已发出 · 未读, and not marked unread.
    expect(line(note.title)).toMatch(/对方已读 \d/);
    expect(line(note.title)).not.toContain('未读');
    expect(line(note.title)).not.toContain('data-unread');
    // Your note, not read by the Being yet. Your own read mark does not count for it.
    await board.addNote('work_sample_hero', '主按钮我再点一次看看');
    const sent = board.data.events.at(-1)!;
    sent.readAt = NOW;
    expect(line(sent.title)).toContain('已发出 · 未读');
    expect(line(sent.title)).toContain('data-unread="true"');
    sent.beingReadAt = NOW;
    expect(line(sent.title)).not.toContain('已发出 · 未读');
    // What someone else wrote still goes by your own read mark, not the Being's.
    const theirs = board.data.events.find(event => event.title === 'Claude 交了第 2 版成果')!;
    expect(line(theirs.title)).toMatch(/<span>未读<\/span>/);
    theirs.beingReadAt = NOW;
    expect(line(theirs.title)).toMatch(/<span>未读<\/span>/);
    theirs.readAt = NOW;
    expect(line(theirs.title)).toMatch(/<span>你已读 \d/);
    expect(line(theirs.title)).not.toContain('对方已读');
  });

  it('prints none of the forbidden or retired words anywhere a reader can see', async () => {
    const board = await sampleBoard();
    const pages: string[] = [];
    // The home as it opens, then with every row and all that was done lately opened, read by progress and by goal with
    // every preview there is, and 全部 under each state.
    const home = (of: WorkBoardModel) => {
      const pages = [render(of)];
      for (const lens of ['goals', 'progress'] as const) {
        of.setLens(lens);
        const open = workPlace(of, 'mine'), page = render(of, { ...open, note: true });
        pages.push(page);
        for (const [, row] of page.matchAll(/<button[^>]*aria-controls="work-peek-([^"]*)"/g)) { of.peek(row); pages.push(render(of, open)); }
        of.peek(of.peekId);
      }
      return pages;
    };
    pages.push(...home(board));
    for (const state of Object.keys(workUiStates) as WorkUiState[]) pages.push(show(board, 'all', state));
    // The same for the other shapes of the sample: nothing yet, no goal over anything, and several goals (SPEC-UX2 §7).
    for (const sampleOf of Object.values(workSampleCases)) {
      const other = await sampleBoard(sampleOf);
      pages.push(...home(other), render(other, workPlace(other, 'all')));
    }
    board.show('home');
    pages.push(render(board, { panel: { kind: 'handoff', id: 'work_sample_tax' } }), render(board, { panel: { kind: 'claim', id: 'work_sample_hero' } }),
      render(board, { panel: { kind: 'note', id: 'work_sample_hero' } }),
      render(board, { sentence: '让 Codex 把导出的表头改成中文', sent: { id: 'work_sample_hero', title: '把导出的表头改成中文', missing: ['owner', 'criteria', 'workdir'] } }));
    board.toggleCatchUp();
    pages.push(render(board));
    for (const row of board.data.items) {
      board.open(row.id);
      for (const detail of [undefined, 'handoff', 'claim', 'cancel', 'edit', 'goal'] as const) pages.push(render(board, { detail }));
    }
    board.open('work_missing');
    pages.push(render(board));
    // S6a: 「规则与设置」 — the way in with its count, the three blocks as they open, each form filled in each way it can be
    // stopped, and every refusal the task service words. tests/work-rules-ui.test.ts reads the same panel block by block.
    pages.push(renderToStaticMarkup(createElement(WorkRulesEntry, { board })));
    await board.openRules();
    pages.push(renderToStaticMarkup(createElement(WorkRulesEntry, { board })), render(board));
    for (const rules of [
      { setting: { key: 'autoRunLimit', value: '50' } }, { setting: { key: 'autoRunLimit', value: '500' } }, { setting: { key: 'autoRunLimit', value: '5' } },
      { setting: { key: 'graceMinutes', value: '30', reason: '网慢' } }, { setting: { key: 'autoRunHours', value: '0.1' } },
      { removing: { touch: 'outward', word: '群发' } }, { removing: { touch: 'spend', word: '付费', reason: '太宽' } },
      { adding: { touch: 'others', word: '同事的分支' } }, { adding: { touch: 'spend', word: '付费' } },
    ] as WorkRulesInitial[]) pages.push(render(board, { rules }));
    for (const meta of Object.values(workSettings)) pages.push(workSettingRefusals.range(meta), workSettingRefusals.loosened(meta, meta.min, meta.max));
    pages.push(workSettingRefusals.removed('付费'));
    await board.changeSetting('autoRunLimit', 50, '这周都在出差');
    await board.revertSetting();
    await board.changeKeyword('others', '同事的分支', 'added');
    await board.changeKeyword('outward', '群发', 'removed', '不用拦了');
    await board.decide(board.data.decisions.find(row => row.threshold)!, 'always');
    await board.openRules();
    await board.revokeRule(board.rules[0]);
    pages.push(render(board));
    board.closeRules();
    // Actions on the sample copy write their own lines; those are scanned too.
    await board.setOwner('work_sample_csv', { kind: 'human', display: '你' }, '我来收尾');
    await board.decide(board.data.decisions[0], 'a');
    await board.cancel('work_sample_feedback', '不做了');
    await board.dispatch({ ...workDraftFromSentence('让 Claude 重写定价页，做到三档价格都能下单', board.data), workdir: 'none' });
    for (const id of ['work_sample_csv', 'work_sample_tax', 'work_sample_feedback', board.data.items.at(-1)!.id]) { board.open(id); pages.push(render(board)); }
    board.problem = { what: '第 2 条的检查结果没有记下来', why: '本机的任务服务还没有「检查」这个接口，返回 404', next: '证据还在输入框里，再点一次「记下」。' };
    board.partial = { what: '动态和决定读不到', why: '「动态」返回 500', next: '点「再试一次」重读。' };
    pages.push(render(board));
    for (const [status, text] of Object.entries(workRoundEnd)) pages.push(text, workRunOutcome({ status: status as keyof typeof workRoundEnd }));

    const work = new WorkModel();
    work.configure(ENDPOINT);
    const sample = workSample(NOW);
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: sample.items, goals: sample.goals, projects: sample.projects } as unknown as WorkModel['snapshot'];
    const goals = (id: string) => {
      work.goalId = id;
      return renderToStaticMarkup(createElement(WorkGoalsPanel, {
        work, tasks: sample.items.map(row => workTaskView({ ...sample, goals: sample.goals, projects: sample.projects }, row)),
        openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
      }));
    };
    pages.push(goals(''), goals(sample.goals[0].id), goals('goal_missing'));
    // SPEC-D1: the goals of the larger sample, open and done, a goal open on the home with the box sending under it, and
    // the panel that puts a task under a goal, on every task.
    const multi = workSampleCases.multi(NOW);
    work.snapshot = { endpoint: ENDPOINT, tasks: [], items: multi.items, goals: multi.goals, projects: multi.projects } as unknown as WorkModel['snapshot'];
    for (const goal of multi.goals) {
      work.goalId = goal.id;
      pages.push(renderToStaticMarkup(createElement(WorkGoalsPanel, {
        work, tasks: multi.items.map(row => workTaskView(multi, row)), openProject() {}, openTask() {}, addDirectory() {}, discuss() {}, toastError() {},
      })));
    }
    work.snapshot = undefined;
    const larger = await sampleBoard(workSampleCases.multi);
    larger.setLens('goals');
    pages.push(renderToStaticMarkup(createElement(WorkBoardView, { board: larger, host: { openGoal() {} }, now: NOW,
      initial: { ...workPlace(larger, 'mine'), under: 'goal_sample_reports' } })));
    for (const row of larger.data.items) { larger.open(row.id); pages.push(render(larger, { detail: 'goal' })); }
    for (const kind of ['handoff', 'wakeup'] as const) pages.push(renderToStaticMarkup(createElement(WorkAutomation, { item: sample.items[0], work, sceneId: 'scene', kind })));
    pages.push(renderToStaticMarkup(createElement(WorkProjectAutomation, { project: sample.projects[0], work })));

    // What the home says only where the samples have nothing to say it of: nothing waits, nothing moves, a task with no check, a goal whose tasks are all over.
    const { lens: lenses, ...homeWords } = workHomeWords;
    const spoken = (word: unknown): string[] => typeof word === 'string' ? [word]
      : typeof word === 'function' ? [(word as (...of: number[]) => string)(2, 1, 3)]
        : Object.values(word as Record<string, unknown>).flatMap(spoken);
    pages.push(...Object.values(lenses), ...Object.values(homeWords).flatMap(spoken),
      workHomeWords.status(0, 0), workHomeWords.checks(0, 0));

    const text = readable(pages.join('\n'));
    // SPEC-S6b 6.1: what a word block of 「什么时候先问你」 holds is data, not this page's wording. The forbidden words are
    // looked for with those blocks emptied, and with nothing else left out. The sample has `truncate` among its words.
    const wording = readable(withoutKeywordSlots(pages.join('\n')));
    expect(text).toContain('删掉「truncate」');
    expect(wording).not.toContain('truncate');
    // The failed sample is among what was read: its sentence in 等你 and in its detail, and the quotation after it.
    expect(text).toContain('上一轮失败：');
    // And so are the home before anything was sent, a goal as a group with how far along it is, and the goal a task counts for.
    for (const line of ['这里放你和 Being 手上的事', '4 件等你 · 做完 3/8', '三月前把新版官网上线', '含 2 件子任务', '还有 6 件', '归到一个目标…', '不在目标下的'])
      expect(text, line).toContain(line);
    // SPEC-UX3: every word the home says of its own was read, the two ways to look at it, its groups, and what a preview says.
    for (const line of ['按进度', '按目标', '等你', '正在做', '刚做完', '没归到目标', '做完的目标', '1 条提醒', '7 件在等你 · 9 件在做',
      '确认完成', '全部任务', '打开详情', '还没有执行回报', '检查 2/3 通过'])
      expect(text, line).toContain(line);
    // What the home said before is said nowhere (SPEC-UX3 6).
    expect(found(text, ['在进行', '最近做完'])).toEqual([]);
    // SPEC-UX2c: a goal with no task yet is a group that says so, and the thing is called 目标 and nothing longer.
    expect(text).toContain('还没有任务');
    expect(text).not.toContain('长期目标');
    // And what SPEC-D1 added: a task under a goal from its row, the goal of a task from the task, and what came of a goal.
    for (const line of ['在这件事下加一项', '加在目标「弄清要不要自建报表」下面。', '不加在它下面', '换目标…', '不属于任何目标', '跟它同一个目标', '（已做完）',
      '不换：搜索慢是因为索引一天才重建一次，改成每小时重建就够了。换一套要三周，还得重做权限，不值。', '标记完成', '重新打开', '不在项目目录里做的', '在这个目录里新建的任务，默认归到这个目标。'])
      expect(text, line).toContain(line);
    expect(text).toContain('连不上数据库：connect ETIMEDOUT 10.0.3.12:5432');
    // And so are the new panel, what a top-level task hands over, and the card that asks about a dispatch.
    for (const line of ['什么时候先问你', 'Being 自己能跑多远', '你答过「以后你自己定」的事', '有 3 处 Being 改的设置你还没看', '要写一句为什么', '已经在这一类里了',
      '交给你看', 'Being 交回时没写结论，可以在对话里让它补。', '这一类以后你自己定', '已告诉 Being']) expect(text, line).toContain(line);
    expect(found(wording, forbidden)).toEqual([]);
    expect(found(text, retired)).toEqual([]);
    for (const match of text.matchAll(/验收.{0,2}/g)) expect(['验收标准', '验收条件'], match[0]).toContain(match[0]);
  });

  it('keeps the reason for each way a round can fail clear of both word lists', () => {
    const owned = item({ executor: 'codex', owner: { kind: 'human', display: '你', since: 1 }, runIds: ['sub_1'] });
    const reasons = (error?: string) => Object.keys(workFailedRuns).map(status => workStateReason(owned, { runs: [{ status, error }] }));
    // Our own words, alone: the prefix and what stands in when the executor gave no error.
    expect(reasons()).toEqual([
      '上一轮失败：执行器没有给出错误信息', '上一轮超时：执行器没有给出错误信息', '上一轮预算用尽：执行器没有给出错误信息', '上一轮中断：执行器没有给出错误信息',
      '上一轮被取消：执行器没有给出错误信息',
    ]);
    // And the whole sentence as the samples show it.
    const error = workSample(NOW).runs.find(row => row.id === 'sub_sample_backup_1')!.error!;
    expect(reasons(error)).toEqual([`上一轮失败：${error}`, `上一轮超时：${error}`, `上一轮预算用尽：${error}`, `上一轮中断：${error}`, `上一轮被取消：${error}`]);
    for (const reason of [...reasons(), ...reasons(error)]) {
      expect(found(reason, forbidden), reason).toEqual([]);
      expect(found(reason, retired), reason).toEqual([]);
    }
  });

  it('does not let the interface sources carry the forbidden wording either', () => {
    const chinese = [...forbidden.filter(word => /[^a-z]/.test(word)), ...retired.filter(word => word !== '运行' && word !== '交付')];
    const directory = 'desktop/renderer/app/components';
    for (const name of readdirSync(directory)) {
      if (!/^work.*\.tsx$/.test(name)) continue;
      const source = readFileSync(`${directory}/${name}`, 'utf8').replace(/\/\*.*?\*\/|\/\/[^\n]*/gs, '');
      expect(found(source, chinese), name).toEqual([]);
      expect(source, name).not.toMatch(/[\u4e00-\u9fff「」（）：，。]\s*(?:运行|交付)|(?:运行|交付)[\u4e00-\u9fff]/);
    }
    for (const name of ['work-board.ts', 'work-home.ts', 'work-view-fixtures.ts']) {
      const raw = readFileSync(`desktop/renderer/app/models/${name}`, 'utf8').replace(/\/\*.*?\*\/|\/\/[^\n]*/gs, '');
      // SPEC-UX4 7 names this one sentence, and it is the only place 运行 is said.
      const source = raw.replaceAll('执行器没在运行', '');
      expect(found(source, [...chinese, '运行', '交付']), name).toEqual([]);
      if (name === 'work-board.ts') expect(raw).toContain('执行器没在运行');
    }
  });

  it('explains every empty list: why it is empty and what to do next', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = String(input);
      const body = url.includes('/api/subagent/tasks') ? { endpoint: ENDPOINT, tasks: [], items: [], projects: [], goals: [] }
        : url.includes('/events') ? { ok: true, data: { events: [], latest: 0, hasMore: false } } : { ok: true, data: [] };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }));
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    expect(board.mode).toBe('live');
    expect(board.catchUp).toBeUndefined();
    // SPEC-UX2 §3: with no task and no goal the home is not three empty lists. It is what to do next, alone: the title,
    // the box with a whole sentence to copy from, one line on what the sentence is taken apart into, and the way to the samples.
    board.show('home');
    const home = render(board);
    expect(home).toContain('这里放你和 Being 手上的事。可以在对话里交代给 Being，也可以自己新建一件事或一个目标。不管谁做，Being 都看得到进度。');
    expect(home).toMatch(/<button type="button"[^>]*>\+ 新建<\/button>/);
    expect(home).not.toMatch(/<button[^>]*disabled[^>]*>\+ 新建<\/button>/);
    board.setAdding('task');
    const opened = render(board);
    expect(opened).toContain('placeholder="把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完"');
    expect(opened).toMatch(/<p>这句话会被拆成三样：谁来做、怎么算做完、在哪个目录里做。缺的可以之后补。<\/p>/);
    expect(home).not.toMatch(/data-group=|<ul|全部任务|项目|按进度/);
    // 全部 has nothing to list yet, and says so with what to do next.
    expect(show(board, 'all')).toMatch(/还没有任务。<\/p><p>[^<]{8,}/);
    // The way to the samples is offered; nothing on either page is one, or is called one.
    for (const page of [home, render(board)]) expect(page).not.toContain('样例');
  });

  it('keeps real tasks on screen when only 动态 and 决定 cannot be read, and offers the samples instead of swapping them in', async () => {
    const sample = workSample(NOW);
    vi.stubGlobal('fetch', vi.fn(async (input: string) => String(input).includes('/api/subagent/tasks')
      ? new Response(JSON.stringify({ endpoint: ENDPOINT, tasks: [], items: [sample.items[1]], projects: [], goals: [] }), { headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })));
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    expect(board.mode).toBe('live');
    const html = show(board, 'all');
    expect(html).toContain('官网首页首屏改版');
    expect(html).not.toContain('把结算页的税费算法换成新规则');
    expect(html).toMatch(/>1 条提醒<\/button>/);
    const noted = render(board, { note: true });
    expect(noted).toMatch(/<strong>动态和决定读不到<\/strong>（本机的任务服务还没有「动态」这个接口，返回 404）。任务照常显示。/);
    expect(button(noted, '再试一次').disabled).toBe(false);
    expect(button(noted, '看样例').disabled).toBe(false);
    expect(readable(html)).not.toMatch(/\/api\/|events|decisions/);
    board.showSample();
    expect(render(board, { note: true })).toContain('现在显示的是样例任务，不是你的真实任务');
  });
});

describe('handoff', () => {
  it('cannot be submitted without a reason', async () => {
    const board = await sampleBoard();
    const task = board.tasks.find(row => row.item.id === 'work_sample_csv')!;
    const panel = (initialReason: string, claim = false) => renderToStaticMarkup(createElement(WorkHandoffPanel, {
      task, people: board.data.people, busy: false, claim, initialReason, onSubmit() {}, onClose() {},
    }));
    expect(button(panel(''), '交接').disabled).toBe(true);
    expect(button(panel('   '), '交接').disabled).toBe(true);
    expect(button(panel('字段定了，我来收尾'), '交接').disabled).toBe(false);
    expect(button(panel('', true), '接手').disabled).toBe(true);
    expect(panel('')).toContain('一句理由（必填）');
    // Who had it before stays visible, and the current owner is not offered as a choice. Neither is any executor: it runs a task and never owns it.
    expect(panel('')).toContain('之前：你');
    expect([...panel('').matchAll(/<option[^>]*>([^<]*)/g)].map(match => match[1])).toEqual(['我自己', '先放回待认领']);
  });

  it('writes one line to 动态 saying who handed over to whom, and how far they got', async () => {
    const board = await sampleBoard();
    expect(await board.setOwner('work_sample_csv', { kind: 'human', display: '你' }, '我来收尾')).toBe(true);
    const task = board.tasks.find(row => row.item.id === 'work_sample_csv')!;
    expect(task.owner).toBe('你');
    expect(task.item.ownerHistory).toHaveLength(3);
    const line = board.data.events.at(-1)!;
    expect(line).toMatchObject({ type: 'owner_changed', workId: 'work_sample_csv', title: '阿青交给你：我来收尾', source: 'human_confirmed' });
    expect(line.detail).toContain('阿青做到：');
  });
});

describe('checks', () => {
  it('cannot record 通过 — or any result — without evidence, and cannot complete until every row passed', async () => {
    const board = await sampleBoard();
    const task = board.tasks.find(row => row.item.id === 'work_sample_hero')!;
    const checks = workChecks(board.data, task.item, task.version);
    const list = (evidence?: string, result: 'pass' | 'return' | 'pending' = 'pass') => renderToStaticMarkup(createElement(WorkChecks, {
      task, checks, version: task.version, busy: false, initialDraft: { criterionId: checks[1].criterion.id, result, evidence },
      onJudge: async () => true, onComplete() {},
    }));
    expect(button(list(), '记下「通过」').disabled).toBe(true);
    expect(button(list('  '), '记下「通过」').disabled).toBe(true);
    expect(button(list('点了主按钮，跳到 /signup'), '记下「通过」').disabled).toBe(false);
    expect(button(list('', 'return'), '记下「退回」').disabled).toBe(true);
    expect(button(list('', 'pending'), '记下「待看」').disabled).toBe(true);
    const html = list();
    expect([...html.matchAll(/<li data-result="([^"]+)"/g)].map(match => match[1])).toEqual(['pass', 'pending', 'pending']);
    expect(html).toContain('证据：阿青重新截图核对');
    expect(button(html, '标记完成').disabled).toBe(true);
  });

  it('returns one row without touching the others, and lets only the reader complete once all passed', async () => {
    const board = await sampleBoard();
    const hero = () => board.tasks.find(row => row.item.id === 'work_sample_hero')!;
    const rows = () => workChecks(board.data, hero().item, 2);
    await board.judge('work_sample_hero', rows()[1].criterion, 1, 2, 'return', '还是跳到 /login');
    expect(rows().map(row => row.verdict?.result)).toEqual(['pass', 'return', undefined]);
    expect(hero().state).toBe('waiting_check');
    await board.judge('work_sample_hero', rows()[1].criterion, 1, 2, 'pass', '改好了，跳到 /signup');
    await board.judge('work_sample_hero', rows()[2].criterion, 2, 2, 'pass', 'Lighthouse 93');
    // The earlier judgement on the same row is kept, not overwritten.
    expect(rows()[1].history.map(row => row.evidence)).toContain('还是跳到 /login');
    const done = renderToStaticMarkup(createElement(WorkChecks, { task: hero(), checks: rows(), version: 2, busy: false, onJudge: async () => true, onComplete() {} }));
    expect(button(done, '标记完成').disabled).toBe(false);
    await board.complete(hero());
    expect(hero().state).toBe('done');
    expect(board.data.events.at(-1)).toMatchObject({ type: 'work_completed', source: 'human_confirmed' });
  });

  it('lists the criteria alone when nothing has been delivered yet: one line says why, and no result is offered', () => {
    const task = { state: 'doing', version: 0 } as WorkTaskView;
    const checks = ['列出三条建议', '每条建议带一个例子'].map((text, index) => ({ criterion: { id: `c${index}`, text, addedAt: 1, addedBy: '你' }, index, verdict: undefined, history: [] }));
    const shown = (version: number) => renderToStaticMarkup(createElement(WorkChecks, {
      task: { ...task, version }, checks, version, busy: false, onJudge: async () => true, onComplete() {},
    }));
    const html = shown(0);
    const text = readable(html);
    expect(text).not.toContain('这一版');
    // The sentence is said once for the whole list, never once per row.
    expect(text.split('还没有成果')).toHaveLength(2);
    expect(text.split('交了第 1 版再检查')).toHaveLength(2);
    expect(text).toContain('还没有成果，2 条检查都还没有判定。交了第 1 版再检查。');
    // Each row is its number and its text. The only button left is 标记完成, and it cannot be pressed.
    expect([...html.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map(match => match[1].replace(/<span[^>]*aria-hidden="true">[^<]*<\/span>|<[^>]*>/g, '')))
      .toEqual(['第 1 条 列出三条建议', '第 2 条 每条建议带一个例子']);
    expect([...html.matchAll(/<button[^>]*>([^<]*)/g)].map(match => match[1])).toEqual(['标记完成']);
    expect(button(html, '标记完成').disabled).toBe(true);
    expect(html).not.toContain('role="group"');
    expect(found(text, forbidden)).toEqual([]);
    expect(found(text, retired)).toEqual([]);
    // Once a version is in, every row has its three results again and they can be pressed.
    const delivered = shown(1);
    expect([...delivered.matchAll(/role="group" aria-label="([^"]+)"/g)].map(match => match[1])).toEqual(['第 1 条的检查结果', '第 2 条的检查结果']);
    for (const label of ['通过', '退回', '待看']) expect(button(delivered, label).disabled).toBe(false);
    expect(readable(delivered)).toContain('这一版还没有人看过这一条。');
    expect(readable(delivered)).not.toContain('还没有成果');
  });

  it('shows 没跑成 and 判不了 as results of their own, apart from 退回, and neither lets the task be completed', async () => {
    const board = await sampleBoard();
    const hero = () => board.tasks.find(row => row.item.id === 'work_sample_hero')!;
    const rows = () => workChecks(board.data, hero().item, 2);
    const list = (draft?: { result: 'not_run' | 'undeterminable'; evidence?: string }) => renderToStaticMarkup(createElement(WorkChecks, {
      task: hero(), checks: rows(), version: 2, busy: false, initialDraft: draft && { criterionId: rows()[1].criterion.id, ...draft }, onJudge: async () => true, onComplete() {},
    }));
    // Both can be picked for any row, and both need evidence like every other result.
    for (const label of ['通过', '退回', '待看', '没跑成', '判不了']) expect(button(list(), label).disabled).toBe(false);
    expect(button(list({ result: 'not_run' }), '记下「没跑成」').disabled).toBe(true);
    expect(button(list({ result: 'undeterminable', evidence: '规格没写按钮跳到哪' }), '记下「判不了」').disabled).toBe(false);

    await board.judge('work_sample_hero', rows()[1].criterion, 1, 2, 'not_run', '预览环境打不开，没法点按钮');
    await board.judge('work_sample_hero', rows()[2].criterion, 2, 2, 'undeterminable', 'Lighthouse 三次跑出 88、91、86，说不准');
    expect(rows().map(row => row.verdict?.result)).toEqual(['pass', 'not_run', 'undeterminable']);
    const html = list();
    // Each row carries its own result, its own mark and its own word: neither is drawn as a return or as a pass.
    expect([...html.matchAll(/<li data-result="([^"]+)"/g)].map(match => match[1])).toEqual(['pass', 'not_run', 'undeterminable']);
    expect([...html.matchAll(/<span[^>]*aria-hidden="true">([^<]*)<\/span>/g)].map(match => match[1])).toEqual(['☑', '⊘', '？']);
    const words = [...html.matchAll(/<li data-result="[^"]+">.*?<\/p>/gs)].map(match => match[0].replace(/<[^>]*>/g, ''));
    expect(words[1]).toMatch(/没跑成$/);
    expect(words[2]).toMatch(/判不了$/);
    expect(words.join('')).not.toContain('退回');
    expect(readable(html)).toContain('证据：预览环境打不开，没法点按钮');
    expect(readable(html)).toContain('没跑成和判不了都不算通过');
    expect(button(html, '标记完成').disabled).toBe(true);
    // Neither is a pass, so the task goes back to be done again, and 动态 says which it was.
    expect(hero()).toMatchObject({ state: 'queued', label: '排队中' });
    expect(workItemState(hero().item, { verdicts: board.data.verdicts }).stateReason).toBe('第 2 条没跑成，第 3 条判不了，等重做');
    expect(board.data.events.slice(-2).map(event => event.title)).toEqual(['第 2 条没跑成', '第 3 条判不了']);
    expect(found(readable(html), forbidden)).toEqual([]);
    expect(found(readable(html), retired)).toEqual([]);
  });
});

describe('a task a Being judged done', () => {
  const sample = workSample(NOW);
  const source = sample.items.find(row => row.title === '修复登录页在 Safari 下的白屏')!;
  const byJudy: WorkViewItem = { ...source, closed: { outcome: 'done', at: NOW - 3_600_000, by: { kind: 'being', id: 't_judy', display: 'Judy' }, reason: 'Safari 17 真机截图里登录页正常' },
    uiState: 'done', label: '已做完', nextActor: 'nobody', stateReason: '已做完', criteriaCount: 1, verdictSummary: { pass: 1, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: 1 } };
  const { closed: _closed, acceptedDeliveryVersion: _accepted, ...open } = byJudy;
  const reopened: WorkViewItem = { ...open, uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '全部检查已通过，等你确认完成' };

  it('names who judged it, in the Being\'s own name, and only when it was not the reader', () => {
    const view = (closed?: WorkClosed) => workTaskView(sample, { ...source, closed }).closedBy;
    expect(view(byJudy.closed)).toBe('Judy 判定做完');
    expect(view({ outcome: 'done', at: 3, by: { kind: 'being' } })).toBe('Being 判定做完');
    expect(view({ outcome: 'done', at: 3, by: { kind: 'human', display: '你' } })).toBe('');
    expect(view({ outcome: 'cancelled', at: 3, by: { kind: 'human' }, reason: '不做了' })).toBe('');
    expect(view(undefined)).toBe('');
  });

  it('says so on the card and on the task, and gives the reader 重新打开, which asks the task service to reopen it', async () => {
    const calls: { url: string; method?: string }[] = [];
    let current = byJudy;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method });
      if (url.includes('/api/subagent/tasks')) return new Response(JSON.stringify({ endpoint: ENDPOINT, tasks: [], items: [current], projects: [], goals: [] }), { headers: { 'Content-Type': 'application/json' } });
      if (init?.method === 'POST' && url.endsWith('/reopen')) current = reopened;
      const data = url.includes('/events') ? { events: [], latest: 0, hasMore: false } : init?.method === 'POST' ? { item: current } : [];
      return new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
    }));
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    expect(board.mode).toBe('live');

    // The card: the state word is the one the task service gave, and the line under it says who closed it.
    const row = card(show(board, 'all', 'done'), source.title);
    expect(readable(row)).toContain('已做完');
    expect(row).toMatch(/<p[^>]*>Judy 判定做完<\/p>/);
    expect(button(row, '重新打开').disabled).toBe(false);

    // The task itself: who, why, and the same way back.
    board.open(source.id);
    const detail = render(board);
    const text = readable(detail);
    expect(text).toContain('Judy 判定做完：Safari 17 真机截图里登录页正常');
    expect(text).toContain('觉得不对可以重新打开');
    expect(text).toContain('（Judy 判定做完的那一版）');
    expect(text).not.toContain('你确认过的那一版');
    expect(button(detail, '重新打开').disabled).toBe(false);
    expect(found(text, forbidden)).toEqual([]);
    expect(found(text, retired)).toEqual([]);

    expect(await board.reopen(source.id)).toBe(true);
    expect(calls.filter(call => call.method === 'POST')).toEqual([{ url: `beings://desktop/api/work/items/${source.id}/reopen`, method: 'POST' }]);
    // Open again: the state is whatever the task service says now, and nothing claims a Being closed it.
    const after = render(board);
    expect(board.task).toMatchObject({ state: 'waiting_you', label: '等你', closedBy: '' });
    expect(readable(after)).not.toContain('Judy 判定做完');
    expect(after).not.toMatch(/<button[^>]*>重新打开/);
  });

  it('shows no such line for a task the reader completed, still offers 重新打开, and reopens a sample task in place', async () => {
    const board = await sampleBoard();
    const safari = () => board.tasks.find(row => row.item.id === source.id)!;
    expect(safari()).toMatchObject({ state: 'done', closedBy: '' });
    const row = card(show(board, 'all', 'done'), source.title);
    expect(readable(row)).not.toContain('判定做完');
    expect(button(row, '重新打开').disabled).toBe(false);
    // An open task has nothing to reopen.
    expect(card(show(board, 'all'), '官网首页首屏改版')).not.toMatch(/<button[^>]*>重新打开/);

    expect(await board.reopen(source.id)).toBe(true);
    expect(safari().item.closed).toBeUndefined();
    expect(safari().item.acceptedDeliveryVersion).toBeUndefined();
    expect(safari().state).not.toBe('done');
    expect(board.data.events.at(-1)).toMatchObject({ type: 'work_reopened', workId: source.id, title: '你重新打开了这个任务', source: 'human_confirmed' });
  });
});

describe('decision card', () => {
  const open = () => workSample(NOW).decisions[0];
  const cardOf = (props: Partial<Parameters<typeof WorkDecisionCard>[0]>) =>
    renderToStaticMarkup(createElement(WorkDecisionCard, { decision: open(), busy: false, onDecide() {}, onDefer() {}, ...props }));

  it('shows the question, each option as the button that chooses it with what follows beside it, a recommendation, and a way to put it off', () => {
    const html = cardOf({});
    expect(html).toContain('旧订单要不要按新税率重算？');
    // S6a 1.5: an option is pressed where it is read. There is no second row of 「选 A」「选 B」.
    expect(html).toMatch(/A\. 只算新订单<span[^>]*data-recommended="true">建议<\/span><\/button><span>旧订单金额不变/);
    expect(html).toMatch(/B\. 全部重算<\/button><span>规则只剩一套/);
    expect(html).toContain('建议的理由：月底前财务来不及把旧订单重新核一遍。');
    expect(html).toContain('以后同类的事：默认不动历史数据，除非财务明确要求。');
    expect([...html.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(match => match[1].replace(/<[^>]*>/g, ''))).toEqual(['A. 只算新订单建议', 'B. 全部重算', '先不决定']);
    // While it is being put off, the options are read and not pressed.
    expect([...cardOf({ initialMode: 'defer' }).matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(match => match[1])).toEqual(['返回选项', '先放着']);
  });

  it('will not defer without a reason and a time to look again', () => {
    expect(button(cardOf({ initialMode: 'defer' }), '先放着').disabled).toBe(true);
    expect(button(cardOf({ initialMode: 'defer', initialDefer: { reason: '等财务回话', reviewAt: '' } }), '先放着').disabled).toBe(true);
    expect(button(cardOf({ initialMode: 'defer', initialDefer: { reason: '', reviewAt: '2026-12-01T10:00' } }), '先放着').disabled).toBe(true);
    expect(button(cardOf({ initialMode: 'defer', initialDefer: { reason: '等财务回话', reviewAt: '2026-12-01T10:00' } }), '先放着').disabled).toBe(false);
  });

  it('folds into one line once decided, and still says how to change it', async () => {
    const board = await sampleBoard();
    await board.decide(board.data.decisions[0], 'a');
    const decided = board.data.decisions[0];
    expect(decided).toMatchObject({ status: 'decided', choice: 'a', decidedBy: '你' });
    const html = cardOf({ decision: decided });
    expect(html).toContain('<p><strong>已定</strong>：旧订单要不要按新税率重算？</p>');
    expect(html).toMatch(/<button[^>]*data-chosen="true"[^>]*>.*?A\. 只算新订单<\/button>/s);
    expect(button(html, '怎么改主意').disabled).toBe(false);
    expect(html).not.toContain('<article');
    // The task stops waiting on the reader once the decision is made.
    expect(board.tasks.find(row => row.item.id === 'work_sample_tax')!.state).not.toBe('waiting_you');
  });
});

describe('what S5a left open on the page (SPEC-S5b 1.6)', () => {
  it('1.6.10 a card whose task was put back is one line that offers nothing to choose', async () => {
    const board = await sampleBoard();
    const html = renderToStaticMarkup(createElement(WorkDecisionCard, { decision: { ...board.data.decisions[0], status: 'withdrawn' }, busy: false, onDecide() {}, onDefer() {} }));
    expect(html).toContain('<strong>已作废</strong>：旧订单要不要按新税率重算？');
    expect(readable(html)).toContain('任务被放回，这个问题跟着撤回了');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<article');
    expect(found(readable(html), [...forbidden, ...retired])).toEqual([]);
  });

  it('1.6.5 「改一改」 offers the working directory: each project, an empty directory per execution, or none', async () => {
    const board = await sampleBoard();
    const form = (id: string) => {
      board.open(id);
      const html = render(board, { detail: 'edit' });
      return /<form[^>]*aria-label="改「要做什么」".*?<\/form>/s.exec(html)![0];
    };
    const options = (html: string) => [.../<label>工作目录<select[^>]*>(.*?)<\/select>/s.exec(html)![1].matchAll(/<option value="([^"]*)"( selected="")?>([^<]*)<\/option>/g)].map(match => [match[1], match[3], !!match[2]]);
    // A task in a project that has been executed: its project is the one chosen, and it is told what it may still change to.
    const hero = form('work_sample_hero');
    expect(options(hero)).toEqual([
      ['project:proj_sample_site', '官网改版 · /Users/you/Projects/site', true], ['project:proj_sample_billing', '结算服务 · /Users/you/Projects/billing', false],
      ['isolated', '每次执行单独开一个空目录', false], ['none', '不需要目录', false]]);
    expect(readable(hero)).toContain('已经执行过的任务不能换到另一个项目的目录；可以改成单独的空目录，或不需要目录。');
    // One that needs none and was never executed: none is chosen and there is nothing to warn about.
    const notes = form('work_sample_notes');
    expect(options(notes).filter(option => option[2])).toEqual([['none', '不需要目录', true]]);
    expect(readable(notes)).not.toContain('已经执行过的任务');
    // One with neither a project nor a choice says so, and that is the one chosen.
    const bare = await board.dispatch(workDraftFromSentence('整理一下上周的会议记录', board.data));
    expect(options(form(bare!))[0]).toEqual(['', '没有指定', true]);
    expect(found(readable(hero + notes), [...forbidden, ...retired])).toEqual([]);
  });

  it('1.6.5 saving sends the directory with 要做什么 only when it changed: a project by its id, the other two with the project as it was', async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const sample = workSample(NOW);
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH') sent.push({ url: url.replace('beings://desktop/api/work/', ''), body: JSON.parse(String(init.body)) });
      const body = url.includes('/api/subagent/tasks') ? { endpoint: ENDPOINT, tasks: [], items: sample.items, projects: sample.projects, goals: [] }
        : url.includes('/events') ? { ok: true, data: { events: [], latest: 0, hasMore: false } } : { ok: true, data: [] };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }));
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    expect(board.mode).toBe('live');
    const notes = () => board.tasks.find(row => row.item.id === 'work_sample_notes')!;
    const fields = { title: notes().item.title, goal: notes().item.goal!, nonGoals: [], specification: '' };
    expect(notes().item).toMatchObject({ projectId: 'proj_sample_site', workdirPolicy: 'none' });

    expect(await board.edit(notes(), fields)).toBe(true);
    expect(sent.at(-1)!.url).toBe('items/work_sample_notes');
    expect(sent.at(-1)!.body).toMatchObject({ projectId: 'proj_sample_site', title: fields.title });
    expect(sent.at(-1)!.body).not.toHaveProperty('workdirPolicy');

    expect(await board.edit(notes(), { ...fields, workdir: 'project:proj_sample_billing' })).toBe(true);
    expect(sent.at(-1)!.body).toMatchObject({ projectId: 'proj_sample_billing', workdirPolicy: 'project' });
    expect(await board.edit(notes(), { ...fields, workdir: 'isolated' })).toBe(true);
    expect(sent.at(-1)!.body).toMatchObject({ projectId: 'proj_sample_site', workdirPolicy: 'isolated' });
    expect(await board.edit(notes(), { ...fields, workdir: 'none' })).toBe(true);
    expect(sent.at(-1)!.body).toMatchObject({ projectId: 'proj_sample_site', workdirPolicy: 'none' });
    expect(sent).toHaveLength(4);
  });
});

describe('one-sentence dispatch', () => {
  const dispatch = (fields: Partial<Parameters<typeof WorkDispatch>[0]>, board: WorkBoardModel) => renderToStaticMarkup(createElement(WorkDispatch, {
    data: board.data, projectId: '', busy: false, onDispatch: async () => undefined, onOpen() {}, ...fields,
  }));

  it('has one step and no confirmation card: the sentence goes out as it is', async () => {
    const board = await sampleBoard();
    const html = dispatch({ initialSentence: '让 Codex 把导出的表头改成中文' }, board);
    expect(button(html, '派出去').disabled).toBe(false);
    expect(html.match(/<form/g)).toHaveLength(1);
    for (const gone of ['先看确认卡', '还没有派出去', '派任务前确认', '谁来做', '有没有工作目录']) expect(html).not.toContain(gone);
    // Nothing has been sent yet, so nothing is said to have been.
    expect(html).not.toContain('已派出');
    expect(button(dispatch({}, board), '派出去').disabled).toBe(true);
  });

  it('makes the task at once with whatever the sentence left out, says what that is, and leaves the card to change or cancel it', async () => {
    const board = await sampleBoard();
    const draft = workDraftFromSentence('让 Codex 把导出的表头改成中文', board.data);
    expect(draft).toMatchObject({ title: '把导出的表头改成中文', owner: { kind: 'executor', id: 'codex' }, criteria: [] });
    expect(workDraftMissing(draft)).toEqual(['criteria', 'workdir']);
    const before = board.data.items.length;
    const id = await board.dispatch(draft);
    expect(board.data.items).toHaveLength(before + 1);
    expect(board.data.items.at(-1)).toMatchObject({ id, title: '把导出的表头改成中文', executor: 'codex', owner: { kind: 'human', display: '你' }, criteria: [] });

    const html = dispatch({ initialSent: { id: id!, title: draft.title, missing: workDraftMissing(draft) } }, board);
    const said = readable(html);
    expect(said).toContain('已派出：「把导出的表头改成中文」。没说做到什么算完，加上标准才能开工；没说在哪个目录里做，还没有开工。');
    expect(said).not.toContain('没说谁来做');
    expect(button(html, '打开这张卡，去改或撤').disabled).toBe(false);
    // With nothing left out the line only says it went out.
    expect(readable(dispatch({ initialSent: { id: id!, title: draft.title, missing: [] } }, board))).not.toContain('没说');

    // A sentence that names nobody still makes a task: it waits unclaimed.
    const bare = workDraftFromSentence('整理一下上周的会议记录', board.data);
    expect(workDraftMissing(bare)).toEqual(['owner', 'criteria', 'workdir']);
    const bareId = await board.dispatch(bare);
    const made = board.data.items.at(-1)!;
    expect(made).toMatchObject({ id: bareId, title: '整理一下上周的会议记录', executor: '' });
    expect(made.owner).toBeUndefined();
    // S6b: the line under the box said 「先放在待认领」, so that is where it is, under that name, with how to take it.
    expect(readable(show(board, 'unclaimed'))).toContain('整理一下上周的会议记录');
    const waiting = board.tasks.find(task => task.item.id === bareId)!;
    expect(waiting.owner).toBe('待认领');
    expect(waiting.why).toBe('还没有检查项，不能开工。还没有人负责，打开它交给自己或别人');
    expect(readable(show(board, 'unclaimed'))).toContain(waiting.why);
    expect(readable(show(board, 'all'))).toContain(waiting.why);
    expect(readable(show(board, 'mine'))).not.toContain('整理一下上周的会议记录');
    expect(render(board)).not.toContain('没记负责人');
    // It is unclaimed already, so the panel offers people to give it to and not 「先放回待认领」.
    const handoff = renderToStaticMarkup(createElement(WorkHandoffPanel, { task: waiting, people: board.data.people, busy: false, initialReason: '', onSubmit() {}, onClose() {} }));
    expect(readable(handoff)).toContain('现在的负责人：待认领');
    expect([...handoff.matchAll(/<option[^>]*>([^<]*)/g)].map(match => match[1])).not.toContain('先放回待认领');
    expect([...handoff.matchAll(/<option[^>]*>([^<]*)/g)].map(match => match[1])[0]).toBe('我自己');

    // The card of the new task offers both ways out: change it, or cancel it with a reason that stays on the record.
    board.open(bareId!);
    const detail = render(board);
    expect(readable(detail)).toContain('这个任务还在待认领：没有人负责，也没有派给执行器。在上面点「接手」自己来，或在「更多」里点「交给别人」。');
    expect(button(detail, '改一改').disabled).toBe(false);
    expect(button(detail, '取消任务').disabled).toBe(false);
    expect(await board.cancel(bareId!, '派错了')).toBe(true);
    expect(board.data.items.find(row => row.id === bareId)!.closed).toMatchObject({ outcome: 'cancelled', reason: '派错了' });
    expect(board.data.events.filter(event => event.workId === bareId).map(event => [event.type, event.detail])).toContainEqual(['work_cancelled', '派错了']);
  });

  it('reads the owner, the task and the finish line out of a full sentence and sends it', async () => {
    const board = await sampleBoard();
    const draft = workDraftFromSentence('让 Claude 重写官网改版的定价页，做到三档价格都能下单、手机上不横向滚动', board.data);
    expect(draft).toMatchObject({
      title: '重写官网改版的定价页', owner: { display: 'Claude' }, criteria: ['三档价格都能下单', '手机上不横向滚动'],
      projectId: 'proj_sample_site', workdir: 'project',
    });
    expect(workDraftMissing(draft)).toEqual([]);
    const id = await board.dispatch(draft);
    const created = board.data.items.at(-1)!;
    // Claude does it and you stay responsible: an executor is never the owner.
    expect(created).toMatchObject({ id, title: '重写官网改版的定价页', executor: 'claude', owner: { kind: 'human', display: '你' }, workdirPolicy: 'project' });
    expect(created.criteria?.map(row => row.text)).toEqual(['三档价格都能下单', '手机上不横向滚动']);
    // The three kinds of working directory can each be said in the sentence.
    expect(workDraftFromSentence('让 Codex 在单独目录里清点导出文件，做到列出每个文件的大小', board.data)).toMatchObject({ title: '在单独目录里清点导出文件', workdir: 'isolated' });
    expect(workDraftFromSentence('让 Codex 写一份周报，不需要目录', board.data)).toMatchObject({ workdir: 'none' });
  });

  it('writes to the task service only what the sentence said, and starts a run only when nothing is left out', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') calls.push(url.replace('beings://desktop/api/work/', '') + ' ' + init.body);
      const body = url.includes('/api/subagent/tasks') ? { endpoint: ENDPOINT, tasks: [], items: [], projects: [], goals: [], agents: [{ id: 'codex', name: 'Codex', available: true }] }
        : url.includes('/events') ? { ok: true, data: { events: [], latest: 0, hasMore: false } }
        : init?.method === 'POST' && url.endsWith('/items') ? { id: `work_${calls.length}` } : { ok: true, data: [] };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }));
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    board.sceneId = 'desktop-main';
    await board.load();
    expect(board.mode).toBe('live');

    // Nobody named, no finish line, no directory: the task is made and nothing else is written.
    expect(await board.dispatch(workDraftFromSentence('整理一下上周的会议记录', board.data))).toBe('work_1');
    expect(calls.map(call => call.split(' ')[0])).toEqual(['items']);
    expect(JSON.parse(calls[0].slice('items '.length))).toMatchObject({ title: '整理一下上周的会议记录', executor: '', projectId: '' });

    // An executor and a finish line but no directory: the owner and the check are written, and no run is asked for.
    calls.length = 0;
    const partial = workDraftFromSentence('让 Codex 把导出的表头改成中文，做到三条标题都是中文', board.data);
    expect(workDraftMissing(partial)).toEqual(['workdir']);
    const partialId = await board.dispatch(partial);
    expect(calls.map(call => call.split(' ')[0])).toEqual(['items', `items/${partialId}/owner`, `items/${partialId}/criteria`]);
    expect(board.problem).toBeUndefined();

    // Everything said: the run is asked for too.
    calls.length = 0;
    const full = workDraftFromSentence('让 Codex 写一份周报，不需要目录，做到列出三件事', board.data);
    expect(workDraftMissing(full)).toEqual([]);
    const fullId = await board.dispatch(full);
    expect(calls.map(call => call.split(' ')[0])).toEqual(['items', `items/${fullId}/owner`, `items/${fullId}/criteria`, `items/${fullId}/runs`]);
  });
});

describe('catching up after being away', () => {
  const event = (seq: number): WorkEvent => ({
    seq, id: `event_${seq}`, type: 'note_added', at: NOW - (20 - seq) * 60_000, workId: 'work_sample_hero',
    actor: { kind: 'being', display: '阿青' }, source: 'verified', title: `第 ${seq} 条留言`,
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  /** A task service holding `total` updates; requests for anything after `failAfter` fail. */
  function service(state: { total: number; failAfter?: number }) {
    const sample = workSample(NOW);
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/subagent/tasks') return json({ endpoint: ENDPOINT, tasks: [], items: [sample.items[1]], projects: [], goals: [] });
      if (url.pathname === '/api/work/decisions') return json({ ok: true, data: [] });
      const since = Number(url.searchParams.get('since'));
      if (state.failAfter !== undefined && since >= state.failAfter) return json({ ok: false, error: { code: 'unavailable', message: '任务服务正在重启' } }, 503);
      const last = Math.min(state.total, state.failAfter ?? state.total);
      const events = Array.from({ length: Math.max(0, last - since) }, (_, index) => event(since + index + 1));
      return json({ ok: true, data: { events, latest: state.total, hasMore: last < state.total } });
    }));
  }
  async function returning(seen: number, state: { total: number; failAfter?: number }) {
    localStorage.setItem(`beings:work-seen:${ENDPOINT}`, String(seen));
    service(state);
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    return board;
  }
  const banner = (html: string) => /<section[^>]*aria-label="新动态".*?<\/section>/s.exec(html)?.[0] || '';

  it('says exactly as many updates as the task service returned since the reader left', async () => {
    const state = { total: 8 };
    const board = await returning(3, state);
    expect(board.catchUp?.events.map(row => row.seq)).toEqual([4, 5, 6, 7, 8]);
    const html = render(board);
    // On the home it is a few words on the line over the list (SPEC-UX3 2), and nothing under the line until they are pressed.
    expect(html).toMatch(/<button type="button" class="[^"]*barNote[^"]*" aria-expanded="false"[^>]*>5 条新动态<\/button>/);
    expect(banner(html)).toBe('');
    expect(html).not.toMatch(/<dialog|role="alertdialog"/);
    // One line, not one notice per update; expanded on request. The count stays on the line; the list is what opens.
    board.toggleCatchUp();
    expect(render(board)).toMatch(/<button type="button" class="[^"]*barNote[^"]*" aria-expanded="true"[^>]*>5 条新动态<\/button>/);
    expect(banner(render(board))).toContain('知道了');
    expect(banner(render(board)).match(/<li>/g)).toHaveLength(5);
    expect(banner(render(board))).not.toMatch(/<ol[^>]*hidden=""/);
    // The same line is on 全部 (SPEC-UX4 5). Shut, there is no list; open, the list is there.
    board.show('all');
    expect(render(board)).toMatch(/aria-expanded="true"[^>]*>5 条新动态<\/button>/);
    expect(banner(render(board)).match(/<li>/g)).toHaveLength(5);
    board.toggleCatchUp();
    expect(banner(render(board))).toBe('');
    expect(render(board)).toMatch(/aria-expanded="false"[^>]*>5 条新动态<\/button>/);
    board.show('home');
    expect(localStorage.getItem(`beings:work-seen:${ENDPOINT}`)).toBe('8');

    // Coming back a second time only counts what is new since then.
    board.dismissCatchUp();
    state.total = 12;
    await board.sync(true);
    expect(board.catchUp?.events.map(row => row.seq)).toEqual([9, 10, 11, 12]);
    expect(render(board)).toMatch(/aria-expanded="false"[^>]*>4 条新动态<\/button>/);
    expect(board.data.events).toHaveLength(12);
  });

  it('stays quiet when nothing happened, and on a first visit with nothing to compare against', async () => {
    expect((await returning(8, { total: 8 })).catchUp).toBeUndefined();
    expect((await returning(0, { total: 8 })).catchUp).toBeUndefined();
  });

  it('says how many it got and how many it could not get when the catch-up breaks off, with the reason', async () => {
    const board = await returning(3, { total: 10, failAfter: 8 });
    expect(board.mode).toBe('live');
    // The words on the line over the home say both numbers, in the colour of something that went wrong. The reason and
    // the way to try again are under the line once they are pressed.
    expect(render(board)).toMatch(/<button type="button" class="[^"]*barNote[^"]*" data-failed="true" aria-expanded="false"[^>]*>5 条新动态，另 2 条没读到<\/button>/);
    board.toggleCatchUp();
    const html = banner(render(board));
    expect(render(board)).toContain('5 条新动态，另 2 条没读到');
    expect(html).toContain('任务服务正在重启');
    expect(html).toContain('返回 503');
    expect(button(html, '再试一次').disabled).toBe(false);
    expect(html.match(/<li>/g)).toHaveLength(5);
  });

  it('renders the banner as a status line that can be dismissed', () => {
    const html = renderToStaticMarkup(createElement(WorkCatchUpBanner, {
      catchUp: { events: [event(1), event(2)], missing: 0, open: true }, titleOf: () => '官网首页首屏改版', wordsOf: row => ({ who: '阿青', title: row.title }),
      onToggle() {}, onDismiss() {}, onRetry() {}, onOpen() {},
    }));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-expanded="true"');
    expect(button(html, '知道了').disabled).toBe(false);
  });
});

describe('problems', () => {
  it('always carry what happened, why, and what to do next', async () => {
    const html = renderToStaticMarkup(createElement(WorkProblemNote, {
      problem: { what: '没能把任务交给「Codex」', why: '本机的任务服务还没有「交接」这个接口，返回 404。', next: '任务还在原来的人手上。点负责人再交一次。' },
    }));
    expect(html).toBe('<div class="' + /class="([^"]*)"/.exec(html)![1] + '" data-tone="error" role="alert"><p><strong>没能把任务交给「Codex」</strong>（本机的任务服务还没有「交接」这个接口，返回 404）。任务还在原来的人手上。点负责人再交一次。</p></div>');

    // A failed action against the real task service reports all three, and never the request path.
    const sample = workSample(NOW);
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => String(input).includes('/api/subagent/tasks')
      ? new Response(JSON.stringify({ endpoint: ENDPOINT, tasks: [], items: [sample.items[1]], projects: [], goals: [] }), { headers: { 'Content-Type': 'application/json' } })
      : init?.method === 'POST' ? new Response(JSON.stringify({ ok: false, error: { code: 'stale', message: '这一版已经不是最新的成果' } }), { status: 409, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({ ok: true, data: String(input).includes('/events') ? { events: [], latest: 0, hasMore: false } : [] }), { headers: { 'Content-Type': 'application/json' } })));
    const work = new WorkModel();
    work.configure(ENDPOINT);
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    expect(await board.judge(sample.items[1].id, sample.items[1].criteria![0], 0, 2, 'pass', '看过了')).toBe(false);
    expect(board.problem).toEqual({ what: '第 1 条的检查结果没有记下来', why: '这一版已经不是最新的成果（「检查」返回 409）', next: '证据还在输入框里，再点一次「记下」。' });
    expect(readable(render(board))).not.toMatch(/\/api\/|verdicts/);
  });

  it('lists tasks by state, 等你 first and 排队中 last of the open ones, not by time', () => {
    const data = workSample(NOW);
    const tasks = data.items.map(row => workTaskView(data, row));
    const all = workViewTasks(tasks, 'all', { state: 'open', owner: '', project: '', goal: '' });
    const order = all.map(row => row.state);
    expect(workUiStateOrder).toEqual({ waiting_you: 0, waiting_others: 1, waiting_check: 2, doing: 3, queued: 4, done: 5, cancelled: 6 });
    expect(order).toEqual([...order].sort((a, b) => workUiStateOrder[a] - workUiStateOrder[b]));
    expect(new Set(order)).toEqual(new Set(['waiting_you', 'waiting_others', 'waiting_check', 'doing', 'queued']));
    expect(all.every(row => row.state !== 'done' && row.state !== 'cancelled')).toBe(true);
    expect(workViewTasks(tasks, 'doing', { state: 'open', owner: '', project: '', goal: '' }).map(row => row.item.id)).toEqual(['work_sample_csv']);
    expect(workViewTasks(tasks, 'all', { state: 'open', owner: '', project: 'proj_sample_site', goal: '' }).map(row => row.item.id).sort())
      .toEqual(['work_sample_hero', 'work_sample_notes', 'work_sample_pricing', 'work_sample_publish']);
  });
});
