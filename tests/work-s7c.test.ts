import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexAdapter } from '../desktop/main/agent-bridge/codex';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { AgentError, agentUnreachable, type AgentAdapter } from '../desktop/main/agent-bridge/types';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { workListed, workPlace } from './support/work-home';
import { WorkSession } from '../desktop/renderer/app/components/work-session';
import { WorkModel } from '../desktop/renderer/app/models/work';
import {
  WorkBoardModel, workActorLabel, workDraftFromSentence, workErrorWords, workEventWords, workFailureWords, workSelfRoundEnd, workSourceLabels, workUnclaimedHint,
  type WorkBoardViewId,
} from '../desktop/renderer/app/models/work-board';
import { workSample } from '../desktop/renderer/app/models/work-view-fixtures';
import type { SceneTask, SubagentStep } from '../desktop/shared/types';
import { workBuiltInExecutor, workFailureHeader, workFirstSentence, workStartButton, workUiStates, workUpdateWords, type WorkEvent } from '../desktop/shared/work';
import { endpoint, hereItem, scene, scheduleFixture } from './work-schedule-fixture';

// SPEC-S7c: 「连不上执行器」 is said only where the main process itself could not reach the executor, and the rest of the
// sentences the task service writes are finished. The task service is the real one, in a temporary directory; the page is
// drawn to static markup the way tests/work-s7b.test.ts draws it. The numbers in the titles are the items of SPEC-S7c §1.

const unreachable = '连不上执行器';
/** What nothing a Being reads back, and nothing the page shows, may say any more (SPEC-S7c §2). */
const retired = ['门槛', '闸消息', '进入等待：', '结束等待：', '负责人改为 你', '右边的「待认领」', '再执行一次'];
const said = (html: string) => html.replace(/<[^>]*>/g, '');
type Reply = Record<string, any>;

const closers: (() => unknown)[] = [];
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const close of closers.splice(0).reverse()) await close();
});

/** Codex as the test plays it: a run it was given stays `running` until the test ends it with `report`. */
function playedCodex() {
  const native: SceneTask[] = [];
  const steps = new Map<string, SubagentStep[]>();
  const adapter: AgentAdapter = {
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
    send: async () => {},
    cancel: async () => { if (options.refuseCancel) throw new Error('executor is gone'); },
    close() {},
  };
  /** `refuseCancel`: Codex cannot be told to stop, as when it is gone. */
  const options: { refuseCancel?: boolean } = {};
  return { adapter, native, steps, options };
}

/** A board on the real task service, with the executors given. Without any, Codex is the played one. */
async function liveBoard(adapters?: AgentAdapter[]) {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const played = playedCodex();
  fixture.network.bridge = new AgentBridge(adapters || [played.adapter]);
  const patrol = async () => { fixture.network.bridge!.invalidate(); await fixture.network.collectResults(); };
  const report = async (taskId: string, status: SceneTask['status'], output: string) => {
    const task = played.native.find(row => row.id === taskId)!;
    played.steps.get(task.nativeId!)!.push({ at: fixture.network.now(), kind: 'message', output });
    Object.assign(task, { status, endedAt: fixture.network.now() });
    await patrol();
  };
  const directory = path.join(fixture.root, 'project');
  await mkdir(directory);
  const project = await (await fixture.network.handle(new Request('beings://desktop/api/subagent/projects', {
    method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json() as { id: string; directory: string };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => fixture.network.handle(new Request(String(input), init))));
  const work = new WorkModel();
  work.configure(endpoint);
  const board = new WorkBoardModel(work);
  await board.load();
  expect(board.mode).toBe('live');
  board.sceneId = scene.scene_id;
  /** A task the Being took down in that project, with one check so that it can start. */
  const note = async (title: string, input: object = {}) => (await fixture.atTask('note', { title, checks: ['做出来能用'], projectId: project.id, ...input })).item_id as string;
  /** The Being gives a task to itself; it touches nothing that is asked about. */
  const self = (id: string, input: object = {}): Promise<Reply> => fixture.atTask('dispatch', { item_id: id, executor: 'self', touches: [], touches_reason: '只在本机做', ...input });
  /** A person presses the button that starts the task, with Codex. */
  const press = (id: string) => fixture.person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' });
  const eventsOf = async (id: string) => (await fixture.events()).filter(event => event.workId === id);
  /** A person types one sentence that names Codex and sends it: the task is theirs, and Codex starts on it in the project. */
  const send = async (sentence: string) => {
    await board.load();
    const id = await board.dispatch({ ...workDraftFromSentence(sentence, board.data, project.id), workdir: 'project' });
    if (!id) throw new Error(`「${sentence}」 was not sent: ${JSON.stringify(board.problem)}`);
    return id;
  };
  return { ...fixture, ...played, work, board, project, patrol, report, note, self, press, send, eventsOf };
}
const render = (board: WorkBoardModel, initial?: WorkBoardInitial) => renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now: Date.now(), initial }));
/**
 * The part of the page that lists the tasks of one pick. There is no menu of views (SPEC-UX2): what waits for the reader
 * (`mine`) is the group 等你 of the home, what is under way or unclaimed (`doing`, `unclaimed`) is the group 正在做 with
 * every row opened, and `all` is the page 全部 (`workPlace`). A row of the home is two lines (SPEC-UX3): the reason is
 * the first part of the second, and what is folded under 「详细」 is on the card in 全部 and on the page of the task.
 */
const show = (board: WorkBoardModel, view: WorkBoardViewId) => workListed(render(board, workPlace(board, view)), view);
const opened = async (board: WorkBoardModel, id: string) => { await board.load(); board.open(id); return render(board); };
const cards = (html: string) => new Map([...html.matchAll(/<li class="[^"]*(?:card|row)[^"]*"[^>]* data-state="([^"]*)"[^>]*>.*?<\/li>/gs)]
  .map(([whole]) => [/<span class="[^"]*(?:cardTitle|rowTitle)[^"]*">([^<]*)</.exec(whole)![1], whole] as const));
const section = (html: string, id: string) => {
  const from = html.search(new RegExp(`<section[^>]*data-section="${id}"`));
  if (from < 0) throw new Error(`No block ${id}`);
  const rest = html.slice(from + 1), next = rest.search(/<section[^>]*data-section="/);
  return html.slice(from, next < 0 ? undefined : from + 1 + next);
};
/** 动态 of the open task: who said what, the sentence under it, where it comes from, and what is folded under 「详细」. */
const updates = (html: string) => [...section(html, 'events').matchAll(/<li( data-unread="true")?><time[^>]*>[^<]*<\/time><div>(.*?)<\/div><\/li>/gs)].map(([, , body]) => {
  const lines = [...body.matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map(match => match[1]);
  return { title: said(lines[0]), detail: lines.slice(1, -1).map(said).join(' / '), source: /<span[^>]*>([^<]*)<\/span>/.exec(lines.at(-1)!)![1],
    folded: /<details[^>]*><summary>详细<\/summary><(?:q|span)[^>]*>(.*?)<\/(?:q|span)><\/details>/s.exec(body)?.[1] };
});
/** The line of a card that says why the task is where it is, and what is folded under it. */
const why = (card: string) => {
  // S7d 2: what is folded is a quotation when an executor said it, and plain text when it is the client's own account.
  const match = /<(?:p|span) class="[^"]*(?:why|rowWhy)[^"]*"[^>]*>(.*?)<\/(?:p|span)>(?:<details[^>]*><summary>详细<\/summary><(?:q|span)[^>]*>(.*?)<\/(?:q|span)><\/details>)?/s.exec(card);
  if (!match) throw new Error('No reason on the card');
  return { line: said(match[1]), quoted: /<q[^>]*>(.*?)<\/q>/s.exec(match[1])?.[1], folded: match[2] };
};
/**
 * The card of a task in 全部, after its row on the home was read in the group of `view`. A row of the home is two lines
 * and folds nothing (SPEC-UX3 3): what is folded under 「详細」 is on the card in 全部 and on the page of the task. The
 * row says the same line as the card, in the same colour, so the card is read for the rest.
 */
const carded = (board: WorkBoardModel, view: WorkBoardViewId, title: string) => {
  const row = cards(show(board, view)).get(title)!, card = cards(show(board, 'all')).get(title)!;
  const { line, quoted } = why(card);
  expect(why(row), title).toMatchObject({ line, quoted, folded: undefined });
  expect(row, title).not.toContain('<details');
  return card;
};
const event = (seq: number, type: WorkEvent['type'], fields: Partial<WorkEvent> = {}): WorkEvent =>
  ({ seq, id: `event_${seq}`, type, at: seq, workId: 'work_a', actor: { kind: 'being', display: '阿青' }, source: 'self_report', title: '（任务服务写的标题）', ...fields });
const none = { events: [], decisions: [], items: [] };

describe('S7c 1 「连不上执行器」 is the main process\'s to say, in a field, and never read from what an executor said', () => {
  const backupError = '连不上数据库：connect ETIMEDOUT 10.0.3.12:5432';

  it('shows the sample 「给订单库加每晚自动备份」, its data unchanged, as 「上一轮失败：连不上数据库…」, and says 「连不上执行器」 nowhere', async () => {
    // The sample is the one S7b got wrong. Its data is what it was: the executor's own report of a database it could not get to.
    const sample = workSample(Date.now());
    const backup = sample.items.find(row => row.title === '给订单库加每晚自动备份')!;
    expect(sample.runs.find(row => row.id === backup.runIds.at(-1))).toMatchObject({ status: 'failed', error: backupError });

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const work = new WorkModel();
    work.configure('https://being.test/willow');
    const board = new WorkBoardModel(work);
    await board.load();
    expect(board.mode).toBe('sample');
    const task = board.tasks.find(row => row.item.id === backup.id)!;
    // SPEC-UX4 7: the line is what the report comes to. The report itself is kept whole, folded, and is not 「连不上执行器」.
    const plain = workErrorWords(backupError);
    expect(task).toMatchObject({ state: 'waiting_you', failed: true, why: '上一轮失败：', plain: plain.said, next: plain.next, said: backupError });
    expect(plain.said).not.toContain(unreachable);

    const pages = (['mine', 'doing', 'unclaimed', 'all'] as const).map(view => show(board, view));
    // A row of the home says the sentence and not the report. 全部 folds the report under 「详细」.
    const row = cards(pages[0]).get(backup.title)!;
    expect(why(row)).toEqual({ line: `上一轮失败：${plain.said}`, quoted: undefined, folded: undefined });
    expect(row).not.toContain(backupError);
    const card = cards(pages[3]).get(backup.title)!;
    expect(why(card)).toEqual({ line: `上一轮失败：${plain.said}`, quoted: undefined, folded: backupError });
    expect(said(card)).toContain(backupError);
    // And on the page of the task itself. Nothing anywhere, in any view, says the executor could not be reached.
    board.open(backup.id);
    pages.push(render(board));
    expect(said(pages.at(-1)!)).toContain('连不上数据库');
    for (const html of pages) expect(html).not.toContain(unreachable);
    for (const row of board.data.events) expect(JSON.stringify(workEventWords(row, board.data))).not.toContain(unreachable);
  });

  it('has no rule left that reads a code of the network, in what an executor said, as 「连不上执行器」', () => {
    for (const error of ['connect ETIMEDOUT 104.18.7.192:443', 'connect ECONNREFUSED 127.0.0.1:8443', 'read ECONNRESET', 'getaddrinfo ENOTFOUND api.openai.com',
      'getaddrinfo EAI_AGAIN api.openai.com', 'Connection timed out', 'network request timed out after 30s', backupError]) {
      // SPEC-UX4 7: the line is one of five sentences. The words are kept whole, and none of the five is 「连不上执行器」.
      const words = workErrorWords(error);
      expect(workFailureWords(error), error).toEqual({ plain: words.said, next: words.next, said: error });
      expect(words.said, error).not.toContain('连不上执行器');
    }
    // The mark is the only thing that says it, whatever the words under it are. What is kept with it is the client's own account (S7d 2).
    expect(workFailureWords('导出目录读不出来：EACCES exports/', { kind: 'executor_unreachable' })).toEqual({ plain: '连不上执行器，过一会儿再试一次', more: '导出目录读不出来：EACCES exports/' });
    // The first sentence: up to the first full stop or line end, a question keeps its mark, and an address keeps its dots.
    expect(workFirstSentence(backupError)).toBe(backupError);
    expect(workFirstSentence('导出目录读不出来。原因是 EACCES exports/\n  at export (file.js:10)')).toBe('导出目录读不出来');
    expect(workFirstSentence('Tests failed. See log.')).toBe('Tests failed');
    expect(workFirstSentence('发给哪个邮箱？市场部还是对接人')).toBe('发给哪个邮箱？');
    expect(workFirstSentence('字'.repeat(140))).toBe(`${'字'.repeat(100)}…`);
  });

  it('shows whatever an executor that was reached reports, every one of the five codes too, as its own words, and marks nothing', async () => {
    const { board, send, report, read, eventsOf, command, network } = await liveBoard();
    const errors = ['连不上数据库：connect ETIMEDOUT 10.0.3.12:5432', 'stream disconnected: connect ECONNREFUSED 127.0.0.1:8443', 'read ECONNRESET。上游断开了连接',
      'getaddrinfo ENOTFOUND registry.npmjs.org', 'getaddrinfo EAI_AGAIN api.openai.com\n  at GetAddrInfoReqWrap.onlookup'];
    const titles = ['给订单库加每晚自动备份', '跑一遍冒烟测试', '同步上游仓库', '装依赖', '拉取模型列表'];
    const ids: string[] = [];
    for (const [index, title] of titles.entries()) {
      ids.push(await send(`让 Codex ${title}，做到跑通`));
      await report(`agent_codex_n${index + 1}`, 'failed', errors[index]);
    }
    await board.load();
    const all = cards(show(board, 'all'));
    for (const [index, title] of titles.entries()) {
      const card = all.get(title)!, words = workErrorWords(errors[index]);
      // SPEC-UX4 7: the line is what the report comes to, and the whole of the report is folded under 「详细」.
      expect(why(card), title).toEqual({ line: `上一轮失败：${words.said}`, quoted: undefined, folded: errors[index] });
      expect(said(card)).not.toContain(unreachable);
      // The record: no mark on the state, on the execution or on the update. The page and `@work events` read the same record.
      const view = await read(ids[index]);
      expect(view).toMatchObject({ label: '等你', stateReason: `上一轮失败：${errors[index]}` });
      expect(view).not.toHaveProperty('failure');
      for (const row of await eventsOf(ids[index])) expect(row).not.toHaveProperty('failure');
      for (const row of (await command('events', { workId: ids[index] })).events as WorkEvent[]) expect(row).not.toHaveProperty('failure');
      expect(await opened(board, ids[index])).not.toContain(unreachable);
    }
    expect(await network.context('events {}', undefined, scene.scene_id)).not.toContain(unreachable);
    expect(titles.map(title => why(all.get(title)!).line)).toEqual(errors.map(error => `上一轮失败：${workErrorWords(error).said}`));
    expect(titles.map(title => why(all.get(title)!).folded)).toEqual(errors);
  });

  /** The real Codex adapter over a `codex` that exits as soon as it is started. `CODEX_HOME` is a directory of the test's: the adapter looks nowhere else for a Codex that is already up. */
  async function codexThatCannotStart() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'work-s7c-codex-'));
    closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    vi.stubEnv('CODEX_HOME', path.join(root, 'codex-home'));
    const binary = path.join(root, 'codex');
    await writeFile(binary, '#!/bin/sh\nexit 1\n');
    await chmod(binary, 0o755);
    const adapter = new CodexAdapter([binary]);
    adapter.permissionMode = () => 'full-access';
    closers.push(() => adapter.close());
    return adapter;
  }

  it('counter-example: an executor that cannot be started is marked by the main process, and its card says 「连不上执行器」', async () => {
    const codex = await codexThatCannotStart();
    // The adapter itself: starting Codex and the handshake with it fail, and the error says in a field that Codex was not reached.
    const failed = await codex.start(os.tmpdir(), '跑一遍冒烟测试').then(() => undefined, error => error as AgentError);
    expect(failed).toBeInstanceOf(AgentError);
    expect(failed).toMatchObject({ failure: { kind: 'executor_unreachable' } });
    expect(failed!.message).not.toContain(unreachable);

    const { board, note, press, read, eventsOf, command, stored, atTask, person, network, adapter: played } = await liveBoard([codex]);
    const id = await note('跑一遍冒烟测试');
    expect((await person(`items/${id}/owner`, 'POST', { kind: 'human', display: '景明', reason: '我来盯' })).status).toBe(200);
    const pressed = await press(id);
    // S7d 2: the executor by the name it has on the page, and nothing about picking another one.
    expect(pressed).toEqual({ status: 409, body: { error: 'Codex 现在连不上，这次没有开工。' } });

    // The record: the start that did not happen carries the mark, in a field. Its words are what the client saw fail.
    const [launch] = (await stored()).items.find(row => row.id === id)!.launches!.slice(-1);
    expect(launch).toMatchObject({ status: 'failed', failure: { kind: 'executor_unreachable' } });
    const refused = (await eventsOf(id)).filter(row => row.type === 'run_failed_to_start');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ failure: { kind: 'executor_unreachable' }, actor: { kind: 'system' } });
    expect(refused[0].detail!.startsWith('连不上执行器，过一会儿再试一次。')).toBe(true);
    // `@work events` gives a Being the same field.
    expect(((await command('events', { workId: id })).events as WorkEvent[]).find(row => row.type === 'run_failed_to_start')).toMatchObject({ failure: { kind: 'executor_unreachable' } });
    // The state: still one of the six words, the person's move, and the mark with the reason.
    const view = await read(id);
    expect(view).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'you', stateReason: '没能开工：连不上执行器，过一会儿再试一次', failure: { kind: 'executor_unreachable' } });

    // The card says so, with what the client saw fail folded under 「详细」.
    await board.load();
    const card = carded(board, 'mine', '跑一遍冒烟测试');
    expect(why(card)).toEqual({ line: '没能开工：连不上执行器，过一会儿再试一次', quoted: undefined, folded: launch.error });
    expect(launch.error).toBe('Codex 现在连不上，这次没有开工。');
    expect(await opened(board, id)).toContain('连不上执行器，过一会儿再试一次');
    // A Being that sends a task to the same executor is told what failed, and its task carries the same mark.
    const mine = await note('整理上次活动的照片');
    expect(await atTask('dispatch', { item_id: mine, executor: 'codex', touches: [], touches_reason: '只读本机文件' })).toMatchObject({ ok: false });
    expect(await read(mine)).toMatchObject({ label: '排队中', nextActor: 'being', stateReason: '没能开工：连不上执行器，过一会儿再试一次', failure: { kind: 'executor_unreachable' } });

    // Codex is back: the person presses again, the round starts, and nothing says any more that it could not be reached.
    network.bridge = new AgentBridge([played]);
    expect((await press(id)).status).toBe(201);
    const running = await read(id);
    expect(running).toMatchObject({ label: '在做', stateReason: '执行器正在做' });
    expect(running).not.toHaveProperty('failure');
    await board.load();
    expect(cards(show(board, 'all')).get('跑一遍冒烟测试')).not.toContain(unreachable);
  });

  it('counter-example: a run whose executor went away is called lost by the patrol, marked, and its card says 「连不上执行器」', async () => {
    const { board, send, advance, patrol, read, eventsOf, stored } = await liveBoard();
    const id = await send('让 Codex 给订单库加每晚自动备份，做到跑通');
    expect(await read(id)).toMatchObject({ label: '在做' });
    // Codex says nothing more for longer than the grace period: the bridge to it is gone.
    advance(16 * 60_000);
    const lost = await read(id);
    expect(lost).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: '上一轮失败：执行器失联超过 15 分钟', failure: { kind: 'executor_unreachable' } });
    await patrol();
    const ended = (await eventsOf(id)).find(row => row.type === 'run_finished')!;
    expect(ended).toMatchObject({ actor: { kind: 'system' }, source: 'external_receipt', failure: { kind: 'executor_unreachable' } });
    expect((await stored()).items.find(row => row.id === id)!.executions!.at(-1)).toMatchObject({ status: 'failed', lost: true, failure: { kind: 'executor_unreachable' } });

    await board.load();
    const card = carded(board, 'mine', '给订单库加每晚自动备份');
    expect(why(card)).toEqual({ line: '上一轮失败：连不上执行器，过一会儿再试一次', quoted: undefined, folded: '执行器失联超过 15 分钟' });
  });

  it('marks an answer of the task service in a header only where its own connection failed', async () => {
    const { network, project, task } = await liveBoard();
    const post = (route: string, body: object) => network.handle(new Request(`beings://desktop/api/${route}`, { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    const start = { executor: 'codex', workdir: project.directory, brief: '跑一遍冒烟测试', scene_id: scene.scene_id };
    // No bridge to the executors at all: the start is refused, and the answer carries the mark next to what it says.
    const bridge = network.bridge;
    network.bridge = undefined;
    const response = await post('subagent/tasks', start);
    network.bridge = bridge;
    expect([response.status, await response.json(), response.headers.get(workFailureHeader)]).toEqual([503, { error: '执行器连接服务尚未就绪。' }, 'executor_unreachable']);
    // A refusal that is the task service's own answer, and no failed connection, carries none: a directory that is no project, a task with no check.
    const refused = await post('subagent/tasks', { ...start, workdir: os.tmpdir() });
    expect([refused.ok, refused.headers.get(workFailureHeader)]).toEqual([false, null]);
    const id = await task('没有检查项的事', { acceptanceCriteria: '' });
    const unchecked = await post(`work/items/${id}/runs`, { scene_id: scene.scene_id, executor: 'codex' });
    expect([unchecked.ok, unchecked.headers.get(workFailureHeader)]).toEqual([false, null]);
    // A start that goes straight to an executor that cannot be started: what failed is the client's own connection, and the answer says so in the header.
    network.bridge = new AgentBridge([await codexThatCannotStart()]);
    const direct = await post('subagent/tasks', start);
    expect([direct.status, await direct.json(), direct.headers.get(workFailureHeader)]).toEqual([502, { error: 'Agent connection closed.' }, 'executor_unreachable']);
    expect(agentUnreachable(new Error('spawn codex ENOENT'))).toMatchObject({ failure: { kind: 'executor_unreachable' }, status: 503, message: 'spawn codex ENOENT' });
  });
});

describe('S7c 2 「放下了，没做完」 is said only of work that was put down', () => {
  it('writes 「停下来问你：<问题首句>」 when the Being stops to ask, and tells the ways a round ends apart by a field', async () => {
    const { atTask, board, note, self, person, decisions, eventsOf, stored, command } = await liveBoard();
    const id = await note('给客户发版本说明');
    const rounds = async () => (await eventsOf(id)).filter(row => row.type === 'run_finished').map(row => [row.title, row.outcome]);

    // It stops to ask. The question is two sentences long: the update carries the first.
    expect(await self(id)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: id, outcome: 'ask', question: '发给哪个邮箱？两个邮箱都有人在用。', options: [{ label: '市场部', consequence: '走公共邮箱' }, { label: '对接人', consequence: '直接发给他' }], reason: '拿不准' })).toMatchObject({ ok: true });
    expect(await rounds()).toEqual([['停下来问你：发给哪个邮箱？', 'ask']]);
    expect((await stored()).items.find(row => row.id === id)!.executions!.at(-1)).toMatchObject({ executor: 'self', status: 'ended', endedAs: 'ask' });
    // The page: 动态 says it as it was written, and the round on the task's page is 「停下来问你」. Nothing says the work was put down.
    const asked = await opened(board, id);
    expect(updates(asked).map(row => row.title)).toContain('系统：停下来问你：发给哪个邮箱？');
    expect(said(section(asked, 'history'))).toContain('停下来问你');
    expect(said(asked)).not.toContain('放下了');
    expect(JSON.stringify((await command('events', { workId: id })).events)).not.toContain('放下了');

    // It stops to wait for a time.
    const open = (await decisions()).find(row => row.status === 'open')!;
    expect((await person(`decisions/${open.id}/decide`, 'POST', { choice: open.options[0].id, decidedBy: '景明' })).status).toBe(200);
    expect(await self(id)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: id, outcome: 'waiting', at: Date.now() + 3_600_000, reason: '等客户上班' })).toMatchObject({ ok: true });
    expect((await rounds()).at(-1)).toEqual(['停下来，到时间再接着做', 'waiting']);

    // It puts the work back: now, and only now, the work was put down.
    expect(await self(id)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: id, outcome: 'drop', reason: '先做急的' })).toMatchObject({ ok: true });
    expect((await rounds()).at(-1)).toEqual(['执行结束：放下了，没做完', 'putback']);
    expect((await stored()).items.find(row => row.id === id)!.executions!.map(row => row.endedAs)).toEqual(['ask', 'waiting', 'putback']);
    const put = await opened(board, id);
    expect(updates(put).map(row => row.title).filter(title => /放下了/.test(title))).toEqual(['系统：执行结束：放下了，没做完']);
    expect([...said(section(put, 'history')).matchAll(/停下来问你|停下来等|放下了，没做完/g)].map(match => match[0]).sort()).toEqual(['停下来等', '停下来问你', '放下了，没做完'].sort());

    // It finishes.
    expect(await self(id)).toMatchObject({ ok: true });
    expect(await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: 'npm test，exit 0' })).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: id, outcome: 'done', reason: '发出去了' })).toMatchObject({ ok: true });
    expect((await rounds()).at(-1)).toEqual(['执行结束：完成', 'done']);
  });

  it('reads the field and not the words, and rewords a record made before from the turn that ended the round', () => {
    expect([undefined, { status: 'done' }, { status: 'ended', endedAs: 'ask' as const }, { status: 'ended', endedAs: 'waiting' as const }, { status: 'ended', endedAs: 'putback' as const }, { status: 'ended' }]
      .map(workSelfRoundEnd)).toEqual(['还在做', '做完了', '停下来问你', '停下来等', '放下了，没做完', '放下了，没做完']);
    expect(workUpdateWords.selfRunEnded('ask', { question: '发给哪个邮箱\n两个都有人在用' })).toBe('停下来问你：发给哪个邮箱');
    expect(workUpdateWords.selfRunEnded('putback')).toBe('执行结束：放下了，没做完');
    expect(workUpdateWords.selfRunEnded()).toBe('执行结束：放下了，没做完');

    // Before S7c every round a Being did not finish was written 「放下了，没做完」. The turn that ended it is the next update of the task.
    const old = (outcome: WorkEvent['outcome'], fields: Partial<WorkEvent> = {}) => {
      const events = [event(4, 'run_finished', { actor: { kind: 'system', id: 'self' }, source: 'external_receipt', title: '执行结束：放下了，没做完' }),
        event(5, 'turn_ended', { outcome, title: '（那时的标题）', ...fields })];
      return workEventWords(events[0], { ...none, events }).title;
    };
    expect(old('ask', { detail: '发给哪个邮箱？两个都有人在用' })).toBe('停下来问你：发给哪个邮箱？');
    expect(old('waiting', { handle: { kind: 'at', ref: '1' } })).toBe('停下来，到时间再接着做');
    expect(old('putback')).toBe('执行结束：放下了，没做完');
    // A record written now says how the round ended in its own field, and is shown as written.
    const written = event(4, 'run_finished', { actor: { kind: 'system', id: 'self' }, source: 'external_receipt', outcome: 'putback', title: '执行结束：放下了，没做完' });
    expect(workEventWords(written, { ...none, events: [written, event(5, 'turn_ended', { outcome: 'ask' })] }).title).toBe('执行结束：放下了，没做完');
  });
});

describe('S7c 3 who is speaking', () => {
  it('says 「完成」 and 「成果就绪」 under the executor\'s name on the page, still marked 「做的人自己说的」; a failure the executor answered is its own word too (S7d 5)', async () => {
    const { board, send, report, eventsOf, command } = await liveBoard();
    const done = await send('让 Codex 写一版周报，做到能发出去');
    await report('agent_codex_n1', 'done', '周报写好了');
    const own = (await eventsOf(done)).filter(row => row.type === 'run_finished' || row.type === 'delivery_ready');
    expect(own.map(row => [row.type, row.actor, row.source, row.title])).toEqual([
      ['run_finished', { kind: 'system', id: 'codex', display: 'Codex' }, 'self_report', '执行结束：完成'],
      ['delivery_ready', { kind: 'system', id: 'codex', display: 'Codex' }, 'self_report', '成果就绪：第 1 版']]);
    // A Being reads the same speaker on `@work events`.
    expect(((await command('events', { workId: done })).events as WorkEvent[]).filter(row => row.type === 'delivery_ready').map(row => row.actor.display)).toEqual(['Codex']);
    const shown = updates(await opened(board, done));
    expect(shown.filter(row => /执行结束|成果就绪/.test(row.title)).map(row => [row.title, row.source])).toEqual(expect.arrayContaining([
      ['Codex：执行结束：完成', '做的人自己说的'], ['Codex：成果就绪：第 1 版', '做的人自己说的']]));
    expect(workSourceLabels.self_report).toBe('做的人自己说的');

    // S7d 5: a round the executor answered as failed is the executor's word, like one it answered as done. (S7c left it the system's.)
    const failed = await send('让 Codex 跑一遍冒烟测试，做到全部通过');
    await report('agent_codex_n2', 'failed', '三个用例没过');
    expect((await eventsOf(failed)).find(row => row.type === 'run_finished')).toMatchObject({ actor: { kind: 'system', id: 'codex', display: 'Codex' }, source: 'self_report', title: '执行结束：失败' });
    expect(updates(await opened(board, failed)).find(row => /执行结束/.test(row.title))).toMatchObject({ title: 'Codex：执行结束：失败', source: '做的人自己说的' });
  });

  it('gives a record made before the executor\'s name too, from its ID', () => {
    const people = [{ kind: 'executor' as const, id: 'codex', display: 'Codex' }];
    const old = (type: WorkEvent['type'], fields: Partial<WorkEvent> = {}) => event(1, type, { actor: { kind: 'system', id: 'codex' }, source: 'self_report', title: '执行结束：完成', ...fields });
    expect(workEventWords(old('run_finished'), { ...none, people }).who).toBe('Codex');
    expect(workEventWords(old('delivery_ready', { title: '成果就绪：第 1 版' }), { ...none, people }).who).toBe('Codex');
    expect(workEventWords(old('run_finished', { actor: { kind: 'system', id: 'internal' } }), { ...none, people }).who).toBe(workBuiltInExecutor.name);
    expect(workEventWords(old('run_finished', { source: 'external_receipt', title: '执行结束：失败' }), { ...none, people }).who).toBe('系统');
  });

  it('calls the turn-end gate 「系统」, in the record and on the page, and keeps its name out of the question it asks', async () => {
    const { say, settled, inHand, eventsOf, decisions, board } = await liveBoard();
    const held = await inHand('做活动报名页');
    // Two turns in a row leave the task in hand without an account: the gate reminds the Being twice, and then asks the person.
    await say('报名页做得怎么样了？');
    await settled();
    const gate = (await eventsOf(held)).filter(row => row.actor.id === 'turn-gate');
    expect(gate.map(row => [row.type, row.actor.display, row.title])).toEqual([
      ['gate_message_sent', '系统', '提醒过 Being（第 1 次）：做活动报名页'], ['gate_message_sent', '系统', '提醒过 Being（第 2 次）：做活动报名页'],
      ['decision_opened', '系统', '待你决定：『做活动报名页』还没交代去向，怎么处理？'], ['turn_ended', '系统', '先停下，有件事要问你']]);
    // The card it opened is kept under the name of the part that opened it, which is how the task service finds its own card again.
    // That is a field of the record and no speaker: nothing the person reads on the card has the name in it.
    const [card] = await decisions();
    expect(card).toMatchObject({ workId: held, status: 'open', createdBy: '回合结束闸' });
    expect(`${card.question} ${card.options.map(option => `${option.label} ${option.consequence}`).join(' ')}`).not.toMatch(/回合结束闸|排程/);
    const page = await opened(board, held);
    expect(updates(page).map(row => row.title)).toEqual(expect.arrayContaining(['系统：提醒过 Being（第 1 次）：做活动报名页', '系统：提醒过 Being（第 2 次）：做活动报名页', '系统：先停下，有件事要问你']));
    expect(said(page)).not.toMatch(/回合结束闸：|排程：/);
    expect(said(section(page, 'decision'))).not.toMatch(/回合结束闸|排程/);
  });

  it('calls the scheduler 「系统」, in the record and on the page', async () => {
    const { say, settled, behave, finish, queued, inHand, events, clientSent, board } = await liveBoard();
    const next = await queued('订会议室');
    const held = await inHand('做活动报名页');
    // The Being finishes what it holds when the gate reminds it; the scheduler then hands it the next task, which it finishes as well.
    behave(async message => {
      const id = hereItem(message);
      if (id && clientSent().includes(message)) await finish(id);
    });
    await say('报名页做得怎么样了？');
    await settled();
    expect(clientSent().map(message => message.split('\n').at(-1)!.slice(0, 7))).toEqual(['【回合结束闸】', '【排程】下一件']);
    const handed = (await events()).filter(row => row.actor.id === 'scheduler');
    expect(handed.map(row => [row.type, row.workId, row.actor.display])).toEqual([['schedule_next', next, '系统']]);
    expect(JSON.stringify((await events()).map(row => row.actor))).not.toMatch(/回合结束闸|排程/);
    const titles = updates(await opened(board, next)).map(row => row.title);
    expect(titles.filter(title => title.startsWith('系统：'))).toEqual([`系统：${handed[0].title}`]);
    for (const title of [...titles, ...updates(await opened(board, held)).map(row => row.title)]) expect(title).not.toMatch(/^(回合结束闸|排程)：/);
    // A record made before has the old names in it: the page says 系统 for those as well.
    expect([{ kind: 'system' as const, id: 'turn-gate', display: '回合结束闸' }, { kind: 'system' as const, id: 'scheduler', display: '排程' }, { kind: 'system' as const, id: 'threshold', display: '门槛' }]
      .map(workActorLabel)).toEqual(['系统', '系统', '系统']);
  });
});

describe('S7c 4 the sentences that were still the task service\'s own terms', () => {
  /** One Being and one person through everything whose sentence S7c changed. */
  async function throughEverything() {
    const live = await liveBoard();
    const { atTask, command, person, press, report, say, settled, behave, queued, clientSent, board, send, advance, patrol, options } = live;
    const answers: string[] = [];
    const task = async (verb: string, input?: object) => { const reply = await atTask(verb, input); answers.push(JSON.stringify(reply)); return reply as Reply; };

    // A dispatch whose words are asked about, and the Being says they do not count.
    const declined = (await task('note', { title: '把更新说明上线前再校对一遍', checks: ['没有错字'], projectId: live.project.id })).item_id as string;
    expect(await task('dispatch', { item_id: declined, executor: 'self', touches: [] })).toMatchObject({ ok: false });
    expect(await task('dispatch', { item_id: declined, executor: 'self', touches: [], touches_reason: '只校对文档，不动线上' })).toMatchObject({ ok: true });
    // It waits for something outside, and the wait ends.
    await command('wait', { item_id: declined, kind: 'external', on: 'GitHub 回执', detail: '等 CI 跑完' });
    await command('wait', { item_id: declined, clear: true, detail: 'CI 过了' });
    // It stops to ask; the person answers; it gives the task away for anyone to take.
    expect(await task('end', { item_id: declined, outcome: 'ask', question: '错字要不要顺手改？', options: [{ label: '改', consequence: '多花十分钟' }, { label: '不改', consequence: '只列出来' }] })).toMatchObject({ ok: true });
    const asked = (await live.decisions()).find(row => row.status === 'open')!;
    expect((await person(`decisions/${asked.id}/decide`, 'POST', { choice: asked.options[0].id, decidedBy: '景明' })).status).toBe(200);
    expect(await task('dispatch', { item_id: declined, executor: 'self', touches: [], touches_reason: '只校对文档，不动线上' })).toMatchObject({ ok: true });
    expect(await task('end', { item_id: declined, outcome: 'drop', handoff: 'any', reason: '这件我接不了' })).toMatchObject({ ok: true });

    // A person gives a task to Codex in one sentence; Codex fails, the person presses 「再执行一轮」, and Codex finishes.
    const given = await send('让 Codex 写一版周报，做到能发出去');
    await report('agent_codex_n1', 'failed', '模板目录读不出来');
    expect((await press(given)).status).toBe(201);
    await report('agent_codex_n2', 'done', '周报写好了');
    // The side door a Being may not use, and a run that worked and cannot be run again.
    for (const [verb, input] of [['retry', { task_id: 'agent_codex_n1' }], ['start', { executor: 'codex', workdir: '/tmp', brief: '顺手把首页改了' }]] as const)
      answers.push(await command(verb, input).then(JSON.stringify, error => (error as Error).message));
    const retried = await live.network.handle(new Request('beings://desktop/api/subagent/tasks/agent_codex_n2/retry', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: '{}' }));
    answers.push(await retried.text());

    // A run that was lost: 我在哪 tells the Being that it may still be changing things.
    const lost = (await task('note', { title: '导出上个月的报名名单', checks: ['有文件'], projectId: live.project.id })).item_id as string;
    expect(await task('dispatch', { item_id: lost, executor: 'codex', touches: [], touches_reason: '只读本机文件' })).toMatchObject({ ok: true });
    options.refuseCancel = true;
    advance(16 * 60_000);
    await patrol();
    await task('here');

    // A turn that leaves its task without an account is reminded, and the scheduler hands over the next one.
    const next = await queued('订会议室');
    behave(async message => {
      const id = hereItem(message);
      if (!id || !clientSent().includes(message)) return;
      if (id === next) return void await atTask('end', { item_id: id, outcome: 'drop', reason: '今天订不了' });
      await atTask('end', { item_id: id, outcome: 'drop', reason: '先放一放' });
    });
    await say('名单导出来了吗？');
    await settled();
    await task('here');
    await task('board');
    await task('board', { view: 'all' });
    await board.load();
    return { ...live, declined, given, lost, next, answers };
  }

  it('writes each of them in a reader\'s words, and the page shows what was written', async () => {
    const { board, declined, given, lost, eventsOf, events, sent, answers } = await throughEverything();
    const titles = async (id: string) => (await eventsOf(id)).map(row => row.title);
    // work-threshold.ts: the Being said the words do not count.
    expect(await titles(declined)).toEqual(expect.arrayContaining([
      '申报：这件事不算「会被外面看到的」',
      // work-items.ts: a wait begins and ends.
      '开始等：GitHub 回执', '不再等了：GitHub 回执', '不再等你决定了',
      // Given away for anyone to take.
      '放回待认领，等人来接']));
    // A person gave the task to Codex and stays responsible for it.
    const owner = (await eventsOf(given)).filter(row => row.type === 'owner_changed');
    // S7d 8: 「交给 Codex 去做」, and the reason, which says the same, is not written under it.
    expect(owner.map(row => [row.actor.kind, row.title, row.detail])).toEqual([['human', '交给 Codex 去做', undefined]]);
    // work-network.ts: the reminder of the turn-end gate.
    const reminded = (await events('gate_message_sent')).map(row => row.title);
    expect(reminded.length).toBeGreaterThan(0);
    for (const title of reminded) expect(title).toMatch(/^提醒过 Being（第 \d 次）：/);
    // work-here.ts: what the Being reads when it wakes is the sentence the page has for the same thing.
    const here = `上一次执行：${workUpdateWords.mayStillRun}`;
    expect(here).toBe('上一次执行：没能确认它已经完全停下，它也许还在后台改东西。');
    expect(sent.filter(message => message.includes(here)).length).toBeGreaterThan(0);
    expect(answers.filter(answer => answer.includes(here)).length).toBeGreaterThan(0);
    expect((await eventsOf(lost)).find(row => row.type === 'run_finished')!.detail).toContain(workUpdateWords.mayStillRun);
    expect(updates(await opened(board, lost)).find(row => /执行结束/.test(row.title))!.detail).toContain(workUpdateWords.mayStillRun);

    // The sentence that is stored is the sentence that is shown: nothing is reworded on the way to the page.
    for (const id of [declined, given, lost]) {
      const rows = board.data.events.filter(row => row.workId === id);
      expect(rows.length).toBeGreaterThan(4);
      for (const row of rows) {
        const words = workEventWords(row, board.data);
        // A failed round is said as what it comes to; the sentence that was stored is the one folded under it (SPEC-UX4 7).
        if (words.said) expect({ title: words.title, said: words.said }, row.title).toEqual({ title: row.title, said: row.detail });
        else expect({ title: words.title, detail: words.detail ?? row.detail }, row.title).toEqual({ title: row.title, detail: row.detail });
      }
    }
    expect(updates(await opened(board, given)).map(row => row.title)).toContain('你：交给 Codex 去做');
    expect(updates(await opened(board, declined)).map(row => row.title)).toEqual(expect.arrayContaining(['Being：申报：这件事不算「会被外面看到的」', 'Being：开始等：GitHub 回执', 'Being：放回待认领，等人来接']));
  });

  it('gives a Being none of the old terms: on every reply of @task, in @work events as it is written, in a wake-up and in a message from the scheduler', async () => {
    const { answers, command, network, told, clientSent, sent, events, declined, given, lost } = await throughEverything();
    const clean = (text: string, where: string) => { for (const word of retired) expect(text, `${where} says 「${word}」`).not.toContain(word); };
    // `@task`: every reply, a refusal too.
    expect(answers.length).toBeGreaterThan(12);
    for (const [index, answer] of answers.entries()) clean(answer, `@task reply ${index + 1}`);
    expect(answers.join('\n')).toContain('再执行一轮');
    // `@work events`: the record as it is written, the whole of it and each task's.
    const whole = await network.context('events {}', undefined, scene.scene_id);
    expect(whole.length).toBeGreaterThan(2000);
    clean(whole, '@work events');
    for (const id of [declined, given, lost]) clean(await network.context(`events ${JSON.stringify({ workId: id })}`, undefined, scene.scene_id), `@work events of ${id}`);
    for (const row of await events()) clean(`${row.title}\n${row.detail ?? ''}\n${row.actor.display ?? ''}`, `the update ${row.type}`);
    expect(((await command('events', {})).events as WorkEvent[]).map(row => row.title)).toEqual(expect.arrayContaining([
      '申报：这件事不算「会被外面看到的」', '开始等：GitHub 回执', '不再等了：GitHub 回执', '交给 Codex 去做', '放回待认领，等人来接']));
    // A wake-up carries the title of the update it is about.
    expect(told.length).toBeGreaterThan(0);
    for (const call of told) clean(JSON.stringify(call), 'a wake-up');
    // What the client itself sends into the chat: the reminder of the gate and the scheduler's next task, 我在哪 in front of them included.
    expect(clientSent().some(message => message.includes('【排程】'))).toBe(true);
    expect(clientSent().some(message => message.includes('【回合结束闸】'))).toBe(true);
    for (const message of sent) clean(message, 'a message to the Being');
  });

  it('still words a record made before with the sentence the task service writes now', () => {
    const people = [{ kind: 'executor' as const, id: 'codex', display: 'Codex' }];
    const you = { kind: 'human' as const, display: '你' };
    const hits = { touches: [], hits: [{ touch: 'outward' as const, word: '上线' }] };
    const old: [WorkEvent, { title: string; detail?: string }][] = [
      [event(1, 'threshold_declined', { title: '申报不碰门槛：不算「会被外面看到的」这种事', detail: '命中的词：上线。Being 的理由：只写文档', threshold: hits }),
        { title: '申报：这件事不算「会被外面看到的」', detail: '命中的词：上线。Being 的理由：只写文档' }],
      [event(2, 'gate_message_sent', { actor: { kind: 'system', id: 'turn-gate', display: '回合结束闸' }, source: 'external_receipt', title: '闸消息已发（第 2 次）：做活动报名页', detail: '【回合结束闸】…' }),
        { title: '提醒过 Being（第 2 次）：做活动报名页', detail: '【回合结束闸】…' }],
      [event(3, 'waiting_set', { title: '进入等待：等外部（GitHub 回执）', detail: '等 CI 跑完' }), { title: '开始等：GitHub 回执', detail: '等 CI 跑完' }],
      [event(4, 'waiting_cleared', { title: '结束等待：等外部（GitHub 回执）', detail: 'CI 过了' }), { title: '不再等了：GitHub 回执', detail: 'CI 过了' }],
      [event(5, 'waiting_set', { title: '进入等待：等你决定' }), { title: '开始等你决定' }],
      [event(6, 'waiting_cleared', { title: '结束等待：等你决定', detail: '决定已下：市场部' }), { title: '不再等你决定了', detail: '决定已下：市场部' }],
      [event(7, 'waiting_set', { title: '进入等待：等时间' }), { title: '开始等：时间到' }],
      [event(8, 'owner_changed', { actor: you, owner: { kind: 'human' }, title: '负责人改为 你', detail: '派给Codex执行，我负责' }), { title: '交给 Codex 去做' }],
      [event(9, 'owner_changed', { actor: you, owner: { kind: 'human' }, title: '负责人改为 你', detail: '我来接' }), { title: '改由你负责', detail: '我来接' }],
      [event(10, 'owner_changed', { owner: { kind: 'unclaimed' }, title: '负责人改为 待认领', detail: '这件我接不了' }), { title: '放回待认领，等人来接', detail: '这件我接不了' }],
      [event(11, 'owner_changed', { owner: { kind: 'human' }, title: '负责人改为 Judy', detail: '交给她' }), { title: '改由 Judy 负责', detail: '交给她' }],
      [event(12, 'work_created', { title: '任务创建：整理照片', detail: '带 1 条检查项：有文件。申报不碰门槛：只在本机做' }), { title: '任务创建：整理照片', detail: '带 1 条检查项：有文件。申报什么都不碰：只在本机做' }],
      [event(13, 'run_failed_to_start', { actor: { kind: 'system' }, source: 'external_receipt', title: '没能开始执行：整理照片',
        detail: '没能开工的原因：执行器没有接下。原样是指同一个执行器、同一条指令、touches 不比上次多：这样再派不用再问人。换了执行器或指令、多报了条目，照常过门槛。' }),
        { title: '没能开始执行：整理照片', detail: `没能开工的原因：执行器没有接下。${workUpdateWords.resendUnchanged}` }],
    ];
    for (const [row, now] of old) {
      const words = workEventWords(row, { ...none, people });
      expect({ title: words.title, detail: words.detail }, row.title).toEqual(now);
      for (const word of retired) expect(`${words.who}：${words.title} ${words.detail ?? ''}`, row.title).not.toContain(word);
    }
    // S7d 8: what S7c wrote for it, 「你交给 Codex 去做」 with the reason under it, is a record made before now, and is shown as the sentence written now.
    const written = event(20, 'owner_changed', { actor: you, owner: { kind: 'human' }, title: '你交给 Codex 去做', detail: '派给 Codex 执行，我负责' });
    expect(workEventWords(written, { ...none, people })).toEqual({ who: '你', title: '交给 Codex 去做', detail: undefined });
    // A record written now is shown as it is.
    expect(workEventWords(event(21, 'owner_changed', { actor: you, owner: { kind: 'human' }, title: '交给 Codex 去做', detail: undefined }), { ...none, people })).toEqual({ who: '你', title: '交给 Codex 去做', detail: undefined });
  });

  it('has none of the old terms left in a sentence the task service or the page writes', async () => {
    const root = path.join(__dirname, '..', 'desktop');
    const files = ['main/portal/work-threshold.ts', 'main/portal/work-network.ts', 'main/portal/work-here.ts', 'main/portal/work-items.ts', 'main/portal/work-gate.ts', 'shared/work-gate-message.ts',
      'shared/work-schedule-message.ts', 'shared/work-task.ts', 'renderer/app/components/work-session.tsx', 'renderer/app/components/work-task-detail.tsx', 'renderer/app/components/work-task-card.tsx'];
    for (const file of files) {
      // What is left of a file once its comments are gone: the sentences are in its strings.
      const code = (await readFile(path.join(root, file), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
      for (const word of retired) expect(code, `${file} says 「${word}」`).not.toContain(word);
    }
  });
});

describe('S7c 5 one name for the button that runs a task again', () => {
  it('calls it 「再执行一轮」 on the page of one execution, as on the task, and refuses by that name', async () => {
    const { work, board, send, report, network } = await liveBoard();
    const id = await send('让 Codex 写一版周报，做到能发出去');
    await report('agent_codex_n1', 'failed', '模板目录读不出来');
    expect(workStartButton(true)).toBe('再执行一轮');
    // The task's own page.
    expect(await opened(board, id)).toMatch(/<button[^>]*>再执行一轮<\/button>/);
    // The page of that execution: the conversation with Codex, and under it the button for a round that did not work.
    await work.refresh();
    work.select('agent_codex_n1');
    expect(work.selected?.tasks.at(-1)).toMatchObject({ id: 'agent_codex_n1', status: 'failed' });
    const app = { toastError: () => {}, api: {} };
    const session = renderToStaticMarkup(createElement(WorkSession, { app: app as never, work, endpoint, sceneId: scene.scene_id, onPlace: () => {}, showProperties: false, closeProperties: () => {}, refreshed: 0 }));
    expect([...session.matchAll(/<button type="button"[^>]*>(再执行[^<]*)<\/button>/g)].map(match => match[1])).toEqual(['再执行一轮']);
    expect(session).not.toContain('再执行一次');

    // The route behind it, on a run that worked.
    await send('让 Codex 跑一遍冒烟测试，做到全部通过');
    await report('agent_codex_n2', 'done', '全过了');
    const retried = await network.handle(new Request('beings://desktop/api/subagent/tasks/agent_codex_n2/retry', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: '{}' }));
    expect([retried.status, await retried.json()]).toEqual([409, { error: '只有没做成的那一轮才能点「再执行一轮」。' }]);
  });
});

describe('S7c 6 how to take a task nobody has', () => {
  it('says where to take a task nobody has, on the card and on the task\'s page, and nowhere says which side the button is on', async () => {
    const { atTask, board, note, self, read, task } = await liveBoard();
    const id = await note('整理上次活动的照片');
    expect(await self(id)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: id, outcome: 'drop', handoff: 'any', reason: '这件我接不了' })).toMatchObject({ ok: true });
    expect(workUnclaimedHint).toBe('还没有人负责，打开它交给自己或别人');
    expect(await read(id)).toMatchObject({ label: '待认领', owner: { kind: 'unclaimed' } });
    await board.load();
    // The list.
    const lists = [show(board, 'unclaimed'), show(board, 'all')];
    for (const html of lists) expect(said(cards(html).get('整理上次活动的照片')!)).toContain('交出来等人接：这件我接不了。还没有人负责，打开它交给自己或别人');
    // The task's own page names the two controls that are there, and so does the line where it has had no round.
    const detail = await opened(board, id);
    expect(said(detail)).toContain('还没有人负责。点「接手」自己来，或在「更多」里点「交给别人」。');
    const fresh = await task('核对报名名单');
    const never = await opened(board, fresh);
    expect(said(never)).toContain('这个任务还在待认领：没有人负责，也没有派给执行器。在上面点「接手」自己来，或在「更多」里点「交给别人」。');
    for (const html of [...lists, detail, never]) expect(said(html)).not.toMatch(/点(右边|左边)的/);
    // And the button the page names is there to be pressed.
    expect(detail).toMatch(/<button[^>]*>(?:<[^>]*>)*接手/);
  });

  it('leaves the six state words as they were', () => {
    expect(workUiStates).toEqual({ waiting_you: '等你', waiting_others: '等别人', waiting_check: '等你检查', doing: '在做', queued: '排队中', done: '已做完', cancelled: '已取消' });
  });
});
