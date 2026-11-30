import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexAdapter, codexDetail } from '../desktop/main/agent-bridge/codex';
import { JsonRpcProcess } from '../desktop/main/agent-bridge/json-rpc';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { AgentError, agentNoReply, agentUnreachable, type AgentAdapter } from '../desktop/main/agent-bridge/types';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { workListed, workPlace } from './support/work-home';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { WorkBoardModel, workDraftFromSentence, workErrorWords, workEventWords, workFailureWords, workTimeline, type WorkBoardViewId } from '../desktop/renderer/app/models/work-board';
import { workSample } from '../desktop/renderer/app/models/work-view-fixtures';
import type { SceneTask, SubagentStep } from '../desktop/shared/types';
import {
  workDispatchAgain, workFailureHeader, workFailureSentence, workFirstSentence, workSaidMore, workUiStates, workUpdateWords, type WorkEvent, type WorkFailure,
} from '../desktop/shared/work';
import { scheduleMessage } from '../desktop/shared/work-schedule-message';
import { taskManual, taskManualCap } from '../desktop/shared/work-task';
import { autoRunScene, endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// SPEC-S7d: the nine things DECISION-S7c-report.md decided. Why a round failed is a mark the client itself wrote, of one
// of three kinds, and never a guess from what an executor said; and 动态 does not say one thing twice. The task service is
// the real one, in a temporary directory; the page is drawn to static markup the way tests/work-s7c.test.ts draws it.
// Where Codex has to behave in a way of its own, it is the real `CodexAdapter` over scripts/s7c-codex-stand-in.mjs, the
// process the real-window script uses. The numbers in the titles are the items of SPEC-S7d §1.

const unreachableLine = '连不上执行器，过一会儿再试一次';
const notSignedInLine = '执行器没有登录，需要你先登录一次';
const noReplyLine = 'Codex 一直没回话，这一轮停下了，过一会儿再试一次';
const said = (html: string) => html.replace(/<[^>]*>/g, '');
type Reply = Record<string, any>;

const closers: (() => unknown)[] = [];
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of closers.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

/** Codex as the test plays it: a run it was given stays `running` until the test ends it with `report`. */
function playedCodex() {
  const native: SceneTask[] = [];
  const steps = new Map<string, SubagentStep[]>();
  /** What starting a run does instead of starting it, when the test says so. */
  const options: { refuse?: () => Error } = {};
  const adapter: AgentAdapter = {
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      if (options.refuse) throw options.refuse();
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
    cancel: async () => {},
    close() {},
  };
  return { adapter, native, steps, options };
}

/** The real Codex adapter over a `codex` that exits as soon as it is started. `CODEX_HOME` is a directory of the test's: the adapter looks nowhere else for a Codex that is already up. */
async function codexThatCannotStart() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-s7d-codex-'));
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

/**
 * The real Codex adapter over the stand-in of the real-window scripts: a process that speaks the JSON-RPC of
 * `codex app-server`, runs no model and reads no credential. It ends a turn a second and a half after it took it, and
 * what a turn comes to goes by a word in its instruction (see the head of scripts/s7c-codex-stand-in.mjs):
 * 「访问日志」 is never answered, 「发布说明」 fails the way a Codex that is not signed in fails, 「鉴权」 fails with
 * 401 in its words and nothing in the field. `down()` makes it exit, and exit again whenever it is started.
 */
async function standInCodex() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-s7d-stand-in-'));
  closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  vi.stubEnv('CODEX_HOME', path.join(root, 'codex-home'));
  vi.stubEnv('S7C_CODEX_DIR', path.join(root, 'state'));
  const binary = path.join(root, 'codex');
  await writeFile(binary, `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('scripts/s7c-codex-stand-in.mjs')}" "$@"\n`);
  await chmod(binary, 0o755);
  const adapter = new CodexAdapter([binary]);
  adapter.permissionMode = () => 'full-access';
  closers.push(() => adapter.close());
  // It is up and the handshake is done before any test shortens how long a request waits.
  await adapter.probe();
  const { rpc } = adapter as unknown as { rpc: JsonRpcProcess };
  return { adapter, rpc, down: () => writeFile(path.join(root, 'state', 'down'), '') };
}

/** A board on the real task service, with the executors given. Without any, Codex is the played one. */
async function liveBoard(adapters?: AgentAdapter[]) {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const played = playedCodex();
  fixture.network.bridge = new AgentBridge(adapters || [played.adapter]);
  const patrol = async () => { fixture.network.bridge!.invalidate(); await fixture.network.collectResults(); };
  const report = async (taskId: string, status: SceneTask['status'], output: string, failure?: WorkFailure) => {
    const task = played.native.find(row => row.id === taskId)!;
    played.steps.get(task.nativeId!)!.push({ at: fixture.network.now(), kind: 'message', output });
    Object.assign(task, { status, endedAt: fixture.network.now(), ...(status === 'failed' ? { error: output } : {}), ...(failure ? { failure } : {}) });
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
  /** The same task made the person's own, so that the button on it is theirs to press. */
  const yours = async (title: string) => {
    const id = await note(title);
    expect((await fixture.person(`items/${id}/owner`, 'POST', { kind: 'human', display: '景明', reason: '我来盯' })).status).toBe(200);
    return id;
  };
  /** The Being gives a task to itself; it touches nothing that is asked about. */
  const self = (id: string, input: object = {}): Promise<Reply> => fixture.atTask('dispatch', { item_id: id, executor: 'self', touches: [], touches_reason: '只在本机做', ...input });
  /** The Being sends a task to Codex. */
  const toCodex = (id: string): Promise<Reply> => fixture.atTask('dispatch', { item_id: id, executor: 'codex', touches: [], touches_reason: '只读本机文件' });
  /** A person presses the button that starts the task, with Codex. */
  const press = (id: string) => fixture.person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' });
  const eventsOf = async (id: string) => (await fixture.events()).filter(event => event.workId === id);
  const launchOf = async (id: string) => (await fixture.stored()).items.find(row => row.id === id)!.launches!.at(-1)!;
  /** A person types one sentence that names Codex and sends it: the task is theirs, and Codex starts on it in the project. */
  const send = async (sentence: string) => {
    await board.load();
    const id = await board.dispatch({ ...workDraftFromSentence(sentence, board.data, project.id), workdir: 'project' });
    if (!id) throw new Error(`「${sentence}」 was not sent: ${JSON.stringify(board.problem)}`);
    return id;
  };
  /** The round of a task that is out comes back: the patrol reads the executor until the task is no longer 在做. */
  const back = async (id: string) => {
    for (const end = Date.now() + 15_000; (await fixture.read(id)).label === '在做';) {
      if (Date.now() > end) throw new Error('the round never came back');
      await new Promise(resolve => setTimeout(resolve, 200));
      await patrol();
    }
    return fixture.read(id);
  };
  return { ...fixture, ...played, work, board, project, patrol, report, note, yours, self, toCodex, press, send, back, eventsOf, launchOf };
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
/** 动态 of the open task: who said what, the sentence under it, where it comes from, and what is folded under 「详细」 with whether that is a quotation. */
const updates = (html: string) => [...section(html, 'events').matchAll(/<li( data-unread="true")?><time[^>]*>[^<]*<\/time><div>(.*?)<\/div><\/li>/gs)].map(([, , body]) => {
  const lines = [...body.matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map(match => match[1]);
  const folded = /<details[^>]*><summary>详细<\/summary><(q|span)[^>]*>(.*?)<\/(?:q|span)><\/details>/s.exec(body);
  return { title: said(lines[0]), detail: lines.slice(1, -1).map(said).join(' / '), source: /<span[^>]*>([^<]*)<\/span>/.exec(lines.at(-1)!)![1],
    ...(folded ? { folded: folded[2], quoted: folded[1] === 'q' } : {}) };
});
/**
 * The line of a card that says why the task is where it is. `quoted` is what of it is set as a quotation; `folded` is
 * what is under 「详细」, and `foldedAs` says whether that is a quotation (`q`) or the client's own account (`span`).
 * `stalled` is the mark the colour of a start that never happened hangs on; `yours` the one of the reader's own move.
 */
const why = (card: string) => {
  const match = /<(?:p|span) class="[^"]*(?:why|rowWhy)[^"]*"([^>]*)>(.*?)<\/(?:p|span)>(?:<details[^>]*><summary>详细<\/summary><(q|span)[^>]*>(.*?)<\/(?:q|span)><\/details>)?/s.exec(card);
  if (!match) throw new Error('No reason on the card');
  return { line: said(match[2]), quoted: /<q[^>]*>(.*?)<\/q>/s.exec(match[2])?.[1], folded: match[4], foldedAs: match[3],
    stalled: match[1].includes('data-stalled="true"'), yours: match[1].includes('data-yours="true"') };
};
/**
 * The card of a task in 全部, after its row on the home was read in the group of `view`. A row of the home is two lines
 * and folds nothing (SPEC-UX3 3): what is folded under 「详細」 is on the card in 全部 and on the page of the task. The
 * row says the same line as the card, in the same colour, so the card is read for the rest.
 */
const carded = (board: WorkBoardModel, view: WorkBoardViewId, title: string) => {
  const row = cards(show(board, view)).get(title)!, card = cards(show(board, 'all')).get(title)!;
  const { line, quoted, stalled, yours } = why(card);
  expect(why(row), title).toMatchObject({ line, quoted, stalled, yours, folded: undefined });
  expect(row, title).not.toContain('<details');
  return card;
};
const event = (seq: number, type: WorkEvent['type'], fields: Partial<WorkEvent> = {}): WorkEvent =>
  ({ seq, id: `event_${seq}`, type, at: seq, workId: 'work_a', actor: { kind: 'being', display: '阿青' }, source: 'self_report', title: '（任务服务写的标题）', ...fields });
const none = { events: [], decisions: [], items: [] };
const source = (file: string) => readFile(path.resolve(file), 'utf8');

describe('S7d 1 a start that never happened: where the card is listed stays, and a Being\'s own gets a colour', () => {
  it('lists the one a person pressed under 该我动 and the one a Being sent only under 全部, and marks only the Being\'s for the colour', async () => {
    const codex = await codexThatCannotStart();
    const { board, yours, note, press, toCodex, read } = await liveBoard([codex]);
    const pressed = await yours('跑一遍冒烟测试');
    expect((await press(pressed)).status).toBe(409);
    const sent = await note('整理上次活动的照片');
    expect(await toCodex(sent)).toMatchObject({ ok: false });

    // The record is the same for both but for whose move it is: 排队中, the same reason, the same mark.
    const reason = `没能开工：${unreachableLine}`;
    expect(await read(pressed)).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'you', stateReason: reason, failure: { kind: 'executor_unreachable' } });
    expect(await read(sent)).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: reason, failure: { kind: 'executor_unreachable' } });

    await board.load();
    expect(board.tasks.find(row => row.item.id === pressed)).toMatchObject({ stalled: true, nextActor: 'you', state: 'queued' });
    expect(board.tasks.find(row => row.item.id === sent)).toMatchObject({ stalled: true, nextActor: 'being', state: 'queued' });
    // 该我动: the one the person pressed, and not the one the Being sent. That is as it was.
    const mine = cards(show(board, 'mine'));
    expect([...mine.keys()]).toEqual(['跑一遍冒烟测试']);
    // 全部: both. The Being's carries the mark its colour hangs on; the person's is drawn as their own move, as before.
    const all = cards(show(board, 'all'));
    expect(why(all.get('整理上次活动的照片')!)).toMatchObject({ line: reason, stalled: true, yours: false });
    expect(why(all.get('跑一遍冒烟测试')!)).toMatchObject({ line: reason, stalled: false, yours: true });
    expect(why(mine.get('跑一遍冒烟测试')!)).toMatchObject({ stalled: false, yours: true });
    // No state word was added for it: both cards say 排队中, and the words are the six there were (and 已取消).
    for (const title of ['整理上次活动的照片', '跑一遍冒烟测试']) {
      expect(/data-state="([^"]*)"/.exec(all.get(title)!)![1]).toBe('queued');
      expect(said(all.get(title)!)).toContain('排队中');
    }
    expect(workUiStates).toEqual({ waiting_you: '等你', waiting_others: '等别人', waiting_check: '等你检查', doing: '在做', queued: '排队中', done: '已做完', cancelled: '已取消' });
    // The page of the Being's task says it in the same colour.
    expect(await opened(board, sent)).toMatch(/<p class="[^"]*why[^"]*" data-stalled="true">没能开工：/);
    expect(await opened(board, pressed)).not.toContain('data-stalled');
  });

  it('marks no other card: a round that failed, a task that waits, a task in the queue', async () => {
    const { board, send, report, note, native } = await liveBoard();
    await send('让 Codex 跑一遍冒烟测试，做到全部通过');
    await report(native[0].id, 'failed', '三个用例没过');
    await note('整理上次活动的照片');
    await board.load();
    expect(board.tasks.map(row => row.stalled)).toEqual([false, false]);
    for (const view of ['mine', 'doing', 'unclaimed', 'all'] as const) expect(show(board, view)).not.toContain('data-stalled');
    // The samples have none either.
    const sample = workSample(Date.now());
    expect(sample.items.some(row => row.launches?.some(launch => launch.failure))).toBe(false);
  });

  it('has a colour of its own for the mark, in both themes, on the line and on the edge of the card', async () => {
    const styles = await source('desktop/renderer/app/components/work-board.module.scss');
    expect(styles.match(/--board-stalled: #[0-9a-f]{6};/g)).toHaveLength(2);
    // The edge of the card is a dashed rail in the stalled colour on the reading side, whether drawn as a border or a
    // rail of its own (2026-12-01: the cards became rows of one list, and the edge became a rail).
    expect(styles).toMatch(/&:has\(> \.why\[data-stalled\]\)::before \{[^}]*inset-inline-start: 0;[^}]*background: repeating-linear-gradient\(to bottom, var\(--board-stalled\) 0 4px, transparent 4px 8px\);/);
    expect(styles).toMatch(/&\[data-stalled\] \{\s*color: var\(--board-stalled\);/);
  });
});

describe('S7d 2 what is said when an executor cannot be started', () => {
  it('names the executor as the page names it, tells nobody to pick another, and gives a Being a code of its own that says to send it again later', async () => {
    const codex = await codexThatCannotStart();
    const { board, yours, note, press, toCodex, launchOf, eventsOf } = await liveBoard([codex]);
    const words = 'Codex 现在连不上，这次没有开工。';
    const pressed = await yours('跑一遍冒烟测试');
    expect(await press(pressed)).toEqual({ status: 409, body: { error: words } });
    expect(await launchOf(pressed)).toMatchObject({ status: 'failed', error: words, failure: { kind: 'executor_unreachable' } });

    // What a Being is told: the code, that the same dispatch can work later, and what to do.
    const sent = await note('整理上次活动的照片');
    const refused = await toCodex(sent);
    expect(refused).toEqual({ ok: false, error: { code: 'executor_unreachable', message: words }, next_action: '过一会儿再派一次', retryable: true });
    expect(workDispatchAgain).toBe('过一会儿再派一次');
    for (const text of [words, JSON.stringify(refused)]) {
      expect(text).not.toMatch(/换一个|所选执行器/);
      expect(text).not.toMatch(/\bcodex\b/);
    }
    // The update of it: the reader's sentence, then what the client saw. Neither names the executor by its ID.
    for (const id of [pressed, sent]) {
      const [failed] = (await eventsOf(id)).filter(row => row.type === 'run_failed_to_start');
      expect(failed).toMatchObject({ actor: { kind: 'system' }, source: 'external_receipt', failure: { kind: 'executor_unreachable' }, detail: expect.stringContaining(`${unreachableLine}。${words}`) });
      expect(failed.detail).not.toMatch(/换一个|所选执行器/);
    }

    // The card: the sentence, and under 「详细」 what the client itself saw fail. Those are the client's words and nobody's quotation.
    await board.load();
    for (const title of ['跑一遍冒烟测试', '整理上次活动的照片']) {
      const card = cards(show(board, 'all')).get(title)!;
      expect(why(card)).toMatchObject({ line: `没能开工：${unreachableLine}`, quoted: undefined, folded: words, foldedAs: 'span' });
      expect(card).not.toContain('<q');
    }
    // The manual of @task was not touched, and is within its size.
    expect(taskManualCap).toBe(800);
    expect([...taskManual].length).toBeLessThanOrEqual(800);
  });

  it('keeps the client\'s own account without quotation marks wherever it is folded: a run the patrol called lost', async () => {
    const { board, send, advance, patrol, read } = await liveBoard();
    const id = await send('让 Codex 给订单库加每晚自动备份，做到跑通');
    advance(16 * 60_000);
    await patrol();
    expect(await read(id)).toMatchObject({ label: '等你', failure: { kind: 'executor_unreachable' } });
    await board.load();
    const card = carded(board, 'mine', '给订单库加每晚自动备份');
    expect(why(card)).toMatchObject({ line: `上一轮失败：${unreachableLine}`, quoted: undefined, folded: '执行器失联超过 15 分钟', foldedAs: 'span', stalled: false });
    expect(card).not.toContain('<q');
    // The round on the page of the task says the sentence. A lost round has no words of anyone's kept with it, so nothing is folded there.
    const rounds = section(await opened(board, id), 'history');
    expect(said(rounds)).toContain(`执行器失联，按没做成算${unreachableLine}`);
    expect(rounds).not.toContain('<q');
    // What an executor said stays a quotation.
    expect(workFailureWords('第一句。第二句。')).toEqual({ plain: '执行时出错了', next: '展开下面的原文看具体是什么', said: '第一句。第二句。' });
    expect(workFailureWords('等了 30 秒', { kind: 'executor_no_reply', executor: 'Codex' })).toEqual({ plain: noReplyLine, more: '等了 30 秒' });
    expect(workFailureWords('unexpected status 401', { kind: 'not_signed_in' })).toEqual({ plain: notSignedInLine, said: 'unexpected status 401' });
  });
});

describe('S7d 3 「详细」 is there only when the whole says more than the line', () => {
  it('tells a report that is one sentence from one that goes on', () => {
    for (const one of ['连不上数据库：connect ETIMEDOUT 10.0.3.12:5432', '三个用例没过。', 'read ECONNRESET', 'Command timed out after 600 seconds.', '  导出失败  ', '真的做不了吗？'])
      expect(workSaidMore(one), one).toBe(false);
    for (const more of ['三个用例没过。日志在 logs/ 里。', '第一行\n第二行', 'error: build failed. See log.', `${'很'.repeat(120)}长`])
      expect(workSaidMore(more), more).toBe(true);
    // What the line shows of a sentence it cut short is not the whole, so the whole is kept.
    expect(workFirstSentence(`${'很'.repeat(120)}长`).endsWith('…')).toBe(true);
  });

  it('folds nothing under a one-sentence report, on the card, in the round and in 动态, and folds the whole of a longer one', async () => {
    const { board, send, report, native } = await liveBoard();
    const short = await send('让 Codex 跑一遍冒烟测试，做到全部通过');
    await report(native[0].id, 'failed', '三个用例没过。');
    const long = await send('让 Codex 把导出改成四列，做到导出的文件能打开');
    const whole = '导出目录读不出来：EACCES exports/。我没有改任何文件。';
    await report(native[1].id, 'failed', whole);
    await board.load();
    const all = new Map(['跑一遍冒烟测试', '把导出改成四列'].map(title => [title, carded(board, 'mine', title)]));
    // SPEC-UX4 7: the line is what the report comes to, and the report is folded whole under 「详细」, one sentence or more.
    expect(why(all.get('跑一遍冒烟测试')!)).toMatchObject({ line: '上一轮失败：执行时出错了', quoted: undefined, folded: '三个用例没过。' });
    expect(all.get('跑一遍冒烟测试')).toContain('<summary>详细</summary>');
    expect(why(all.get('把导出改成四列')!)).toMatchObject({ line: '上一轮失败：没有权限', quoted: undefined, folded: whole });

    const pageShort = await opened(board, short), pageLong = await opened(board, long);
    const head = /<article[^>]*aria-labelledby="work-task-title".*?<\/header>/s.exec(pageShort)![0];
    expect(head).toContain('执行时出错了');
    expect(head).toContain('<summary>详细</summary>');
    expect(head.replace(/<details\b[^>]*>.*?<\/details>/gs, '')).not.toContain('三个用例没过');
    expect(section(pageShort, 'history')).toContain('<summary>详细</summary>');
    expect(section(pageLong, 'history')).toContain(`<summary>详细</summary><q`);
    expect(updates(pageShort).find(row => /执行结束/.test(row.title))).toEqual({ title: 'Codex：执行结束：失败', detail: '执行时出错了。展开下面的原文看具体是什么', source: '做的人自己说的', folded: '三个用例没过。', quoted: true });
    const sample = workSample(Date.now());
    const backup = sample.runs.find(row => row.id === 'sub_sample_backup_1')!;
    expect(backup.error).toBe('连不上数据库：connect ETIMEDOUT 10.0.3.12:5432');
    expect(workFailureWords(backup.error)).toEqual({ plain: '执行器太久没有回话', next: '可以再执行一轮；连着两次就看看执行器日志', said: backup.error });
  });
});

describe('S7d 4 「执行器没有登录」 comes from a mark the adapter writes, and from no words', () => {
  const thread = (error: object | null) => ({ id: 'thread-1', cwd: '/tmp/project', createdAt: 1, updatedAt: 2, status: { type: 'idle' },
    turns: [{ id: 'turn-1', status: 'failed', startedAt: 1, completedAt: 2, items: [], error }] }) as unknown as Parameters<typeof codexDetail>[0];
  const words = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses';

  it('marks a failed turn in the Codex adapter by the field of Codex\'s protocol, and by nothing the turn says', () => {
    const marked = (error: object | null) => codexDetail(thread(error)).turns![0].task;
    // What a Codex that is not signed in records of its first request, as the real one does (read off it in a temporary HOME).
    expect(marked({ message: words, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } })).toMatchObject({ status: 'failed', error: words, failure: { kind: 'not_signed_in' } });
    expect(marked({ message: 'stream disconnected', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } } })).toMatchObject({ failure: { kind: 'not_signed_in' } });
    expect(marked({ message: '请先登录', codexErrorInfo: 'unauthorized' })).toMatchObject({ failure: { kind: 'not_signed_in' } });
    // The same words with nothing in the field, another status, another kind of failure: no mark.
    for (const error of [{ message: words }, { message: words, codexErrorInfo: null }, { message: words, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 500 } } },
      { message: words, codexErrorInfo: 'usageLimitExceeded' }, { message: words, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: null } } }, null])
      expect(marked(error), JSON.stringify(error)).not.toHaveProperty('failure');
  });

  it('has no rule left in the page that reads what an executor said', async () => {
    const code = (await source('desktop/renderer/app/models/work-board.ts')).split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    // SPEC-UX4 7: the five codes are read in workErrorWords and nowhere else on the page.
    const rest = code.replace(/export function workErrorWords\(raw: string\)[\s\S]*?\n\}/, '');
    expect(rest).not.toMatch(/401|unauthori[sz]ed|bearer|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND/i);
    expect(code).toMatch(/function workErrorWords[\s\S]*ETIMEDOUT/);
    expect(code).toMatch(/function workErrorWords[\s\S]*ECONNREFUSED/);
    expect(code).not.toContain('workPlainError');
    for (const text of [words, '401 Unauthorized', 'Missing bearer token. Sign in first.', '执行器没有登录', '连不上执行器']) {
      const translated = workErrorWords(text);
      expect(workFailureWords(text), text).toEqual({ plain: translated.said, next: translated.next, said: text });
      expect(translated.said, text).not.toContain('连不上执行器');
    }
  });

  it('shows 「执行器没有登录，需要你先登录一次」 for a turn the adapter marked, and the first sentence of what was said for one it did not', async () => {
    const { adapter } = await standInCodex();
    const { board, send, back, eventsOf, stored, command } = await liveBoard([adapter]);
    // Both rounds are the stand-in's: the real adapter starts them, and reads them back with the patrol.
    const marked = await send('让 Codex 整理这一版的发布说明，做到每条改动一句话');
    const unmarked = await send('让 Codex 核对登录接口的鉴权，做到 13 个接口都过');
    const raw = '登录接口返回 401 Unauthorized：测试账号的令牌过期了。其余 12 个接口都过了，报告在 report.md 里。';

    // The turn Codex itself recorded as an answer of 401 to its first request: the mark, from the adapter to the card.
    expect(await back(marked)).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: `上一轮失败：${words}`, failure: { kind: 'not_signed_in' } });
    expect((await stored()).items.find(row => row.id === marked)!.executions!.at(-1)).toMatchObject({ status: 'failed', error: words, failure: { kind: 'not_signed_in' } });
    const ended = (await eventsOf(marked)).find(row => row.type === 'run_finished')!;
    expect(ended).toMatchObject({ failure: { kind: 'not_signed_in' }, detail: words });
    expect(((await command('events', { workId: marked })).events as WorkEvent[]).find(row => row.type === 'run_finished')).toMatchObject({ failure: { kind: 'not_signed_in' } });
    // The counter-example: 401 is in what the executor wrote, and the adapter marked nothing.
    const plain = await back(unmarked);
    expect(plain).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: `上一轮失败：${raw}` });
    expect(plain).not.toHaveProperty('failure');
    expect((await stored()).items.find(row => row.id === unmarked)!.executions!.at(-1)).not.toHaveProperty('failure');
    for (const row of await eventsOf(unmarked)) expect(row).not.toHaveProperty('failure');

    await board.load();
    const all = new Map(['整理这一版的发布说明', '核对登录接口的鉴权'].map(title => [title, carded(board, 'mine', title)]));
    expect(why(all.get('整理这一版的发布说明')!)).toMatchObject({ line: `上一轮失败：${notSignedInLine}`, quoted: undefined, folded: words, foldedAs: 'q' });
    expect(why(all.get('核对登录接口的鉴权')!)).toMatchObject({ line: '上一轮失败：执行时出错了', quoted: undefined, folded: raw });
    expect(said(all.get('核对登录接口的鉴权')!)).not.toContain('没有登录');
    // 动态 and the round say the same of each.
    const pageMarked = await opened(board, marked), pageUnmarked = await opened(board, unmarked);
    expect(updates(pageMarked).find(row => /执行结束/.test(row.title))).toEqual({ title: 'Codex：执行结束：失败', detail: notSignedInLine, source: '做的人自己说的', folded: words, quoted: true });
    expect(updates(pageUnmarked).find(row => /执行结束/.test(row.title))).toMatchObject({ title: 'Codex：执行结束：失败', detail: '执行时出错了。展开下面的原文看具体是什么', folded: raw });
    expect(said(section(pageMarked, 'history'))).toContain(notSignedInLine);
    expect(said(pageUnmarked)).not.toContain('没有登录');
  }, 30_000);

  it('still shows the words of a record made before the mark was written, as they were said', () => {
    // S7c and before kept no mark for it: the page read the words. It does not any more, so such a round shows what the executor said.
    const old = event(1, 'run_finished', { actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', title: '执行结束：失败', detail: words });
    expect(workEventWords(old, none)).toMatchObject({ detail: `${workErrorWords(words).said}。${workErrorWords(words).next}`, said: words });
    expect(workEventWords({ ...old, failure: { kind: 'not_signed_in' } }, none)).toMatchObject({ detail: notSignedInLine, said: words });
  });
});

describe('S7d 5 a failure the executor answered is the executor\'s word', () => {
  it('says 「Codex：执行结束：失败」, marked 「做的人自己说的」; lost, never started and never answered stay the system\'s', async () => {
    const { board, send, report, advance, patrol, eventsOf, native, yours, press, options, command } = await liveBoard();
    const page = async (id: string) => updates(await opened(board, id)).find(row => /执行结束|没能开始执行/.test(row.title))!;
    const record = async (id: string, type: WorkEvent['type'] = 'run_finished') => (await eventsOf(id)).find(row => row.type === type)!;

    // Codex answered that the round failed.
    const failed = await send('让 Codex 跑一遍冒烟测试，做到全部通过');
    await report(native[0].id, 'failed', '三个用例没过');
    expect(await record(failed)).toMatchObject({ actor: { kind: 'system', id: 'codex', display: 'Codex' }, source: 'self_report', title: '执行结束：失败', detail: '三个用例没过' });
    expect(await page(failed)).toMatchObject({ title: 'Codex：执行结束：失败', source: '做的人自己说的' });
    // A Being reads the same speaker and the same source.
    expect(((await command('events', { workId: failed })).events as WorkEvent[]).find(row => row.type === 'run_finished')).toMatchObject({ actor: { display: 'Codex' }, source: 'self_report' });

    // The round was stopped: the client read that off the run. Nobody said it.
    const stopped = await send('让 Codex 把导出改成四列，做到导出的文件能打开');
    await report(native[1].id, 'interrupted', '');
    expect(await record(stopped)).toMatchObject({ actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', title: '执行结束：中断' });
    expect((await record(stopped)).actor).not.toHaveProperty('display');
    expect(await page(stopped)).toMatchObject({ title: '系统：执行结束：中断', source: '系统记下的' });

    // Codex went away, and the patrol called the round lost.
    const lost = await send('让 Codex 给订单库加每晚自动备份，做到跑通');
    advance(16 * 60_000);
    await patrol();
    expect(await record(lost)).toMatchObject({ actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', title: '执行结束：失败', failure: { kind: 'executor_unreachable' } });
    expect((await record(lost)).actor).not.toHaveProperty('display');
    expect(await page(lost)).toMatchObject({ title: '系统：执行结束：失败', source: '系统记下的' });

    // Codex could not be reached, and then did not answer: neither start happened, and nobody but the client says so.
    for (const [title, refuse, kind] of [['整理上次活动的照片', () => agentUnreachable(new Error('spawn codex ENOENT')), 'executor_unreachable'],
      ['导出上周的访问日志', () => agentNoReply('等了 30 秒，执行器没有回这一句：turn/start'), 'executor_no_reply']] as const) {
      const id = await yours(title);
      options.refuse = refuse;
      expect((await press(id)).status).toBeGreaterThanOrEqual(500);
      expect(await record(id, 'run_failed_to_start')).toMatchObject({ actor: { kind: 'system' }, source: 'external_receipt', failure: { kind } });
      expect((await record(id, 'run_failed_to_start')).actor.display).not.toBe('Codex');
      expect(await page(id)).toMatchObject({ title: expect.stringMatching(/^系统：没能开始执行/), source: '系统记下的' });
    }
  });

  it('still calls a failure recorded before 「系统」: the record says who it was written as', () => {
    const old = event(1, 'run_finished', { actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', title: '执行结束：失败', detail: '三个用例没过' });
    expect(workEventWords(old, { ...none, people: [{ kind: 'executor' as const, id: 'codex', display: 'Codex' }] })).toMatchObject({ who: '系统', title: '执行结束：失败' });
  });
});

describe('S7d 6 the scheduler\'s update says 「接着做下一件：<标题>」', () => {
  it('writes it so, and leaves the opening of the message, the speaker and the name on the card as they were', async () => {
    const fixture = await liveBoard();
    const { behave, worker, say, settled, events, clientSent, board, command, decisions, inHand } = fixture;
    const { order, parent, leaves, beside } = await autoRunScene(fixture);
    behave(worker);
    expect(await say('开始吧')).toBe(200);
    await settled();
    const handed = await events('schedule_next');
    expect(handed.map(row => row.title)).toEqual(order.map(row => `接着做下一件：${row.title}`));
    expect(workUpdateWords.nextUp('订会议室')).toBe('接着做下一件：订会议室');
    // Who wrote it, and why this one, are as before.
    expect(handed[0]).toMatchObject({ actor: { kind: 'system', id: 'scheduler', display: '系统' }, source: 'external_receipt', detail: '排序第 2 条：优先级高' });
    // The message the Being gets is not the update: it opens the way it did.
    expect(clientSent().map(message => message.split('\n').at(-1))).toEqual(order.map(row => scheduleMessage('next', row.title)));
    expect(scheduleMessage('next', '订会议室')).toBe('【排程】下一件：『订会议室』。');
    // A Being reads the new title, and the page shows what is written.
    expect(((await command('events', {})).events as WorkEvent[]).filter(row => row.type === 'schedule_next').map(row => row.title)).toEqual(handed.map(row => row.title));
    expect(updates(await opened(board, order[0].id)).map(row => row.title)).toContain('系统：接着做下一件：订会议室');
    for (const id of [parent, ...leaves, ...beside]) expect(said(await opened(board, id))).not.toContain('排程递下一件');

    // The turn-end gate: its message opens with its name, and the card it opens is kept under its name.
    behave(() => {});
    const held = await inHand('写年会主持稿');
    await say('主持稿写得怎么样了？');
    await settled();
    expect(clientSent().filter(message => message.includes('写年会主持稿')).map(message => message.split('\n').at(-1)!.slice(0, 7))).toEqual(['【回合结束闸】', '【回合结束闸】']);
    expect((await decisions()).find(row => row.workId === held)).toMatchObject({ status: 'open', createdBy: '回合结束闸' });
  });

  it('shows a record made before, 「排程递下一件：…」, as the sentence written now', () => {
    const old = event(1, 'schedule_next', { actor: { kind: 'system', id: 'scheduler', display: '排程' }, source: 'external_receipt', title: '排程递下一件：订会议室：周五下午那间', detail: '排序第 2 条：优先级高' });
    expect(workEventWords(old, none)).toEqual({ who: '系统', title: '接着做下一件：订会议室：周五下午那间', detail: '排序第 2 条：优先级高' });
    const now = { ...old, actor: { kind: 'system' as const, id: 'scheduler', display: '系统' }, title: '接着做下一件：订会议室' };
    expect(workEventWords(now, none)).toMatchObject({ who: '系统', title: '接着做下一件：订会议室' });
  });
});

describe('S7d 7 动态 does not say one thing twice', () => {
  it('leaves out 「先停下，有件事要问你」 right after the card of the same question, and keeps it in the record and in what a Being reads', async () => {
    const { atTask, board, note, self, eventsOf, command, decisions } = await liveBoard();
    const id = await note('给报名的人发确认邮件');
    expect(await self(id)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: id, outcome: 'ask', question: '确认邮件用哪个发件人？两个邮箱都能发。',
      options: [{ label: '活动组的公共邮箱', consequence: '回信大家都看得到' }, { label: '我自己的邮箱', consequence: '回信只到我这里' }], reason: '两个邮箱都能发' })).toMatchObject({ ok: true });
    const stored = await eventsOf(id);
    const [card] = await decisions();
    // The record: the card, the end of the round, and the Being's own word that it stops to ask. All three are there.
    expect(stored.slice(-3).map(row => [row.type, row.title])).toEqual([
      ['decision_opened', '待你决定：确认邮件用哪个发件人？两个邮箱都能发。'], ['run_finished', '停下来问你：确认邮件用哪个发件人？'], ['turn_ended', '先停下，有件事要问你']]);
    expect(stored.at(-1)).toMatchObject({ outcome: 'ask', handle: { kind: 'decision', ref: card.id }, actor: { kind: 'being' } });
    // What a Being reads back is the record, each row of it.
    const read = (await command('events', { workId: id })).events as WorkEvent[];
    expect(read.map(row => row.title)).toEqual(stored.map(row => row.title));
    expect(read.map(row => row.title)).toContain('先停下，有件事要问你');
    expect(await atTask('board', { view: 'all' })).toMatchObject({ items: [{ item_id: id, label: '等你' }] });

    // 动态 lists every row but that one.
    const shown = updates(await opened(board, id)).map(row => row.title);
    expect(shown).toHaveLength(stored.length - 1);
    expect(shown.slice(-2)).toEqual(['Being：待你决定：确认邮件用哪个发件人？两个邮箱都能发。', '系统：停下来问你：确认邮件用哪个发件人？']);
    expect(shown.join('\n')).not.toContain('先停下，有件事要问你');
    expect(workTimeline(stored)).toEqual(stored.filter(row => row.title !== '先停下，有件事要问你'));
    // The data the page holds is whole: only the list leaves it out.
    expect(board.data.events.filter(row => row.workId === id)).toHaveLength(stored.length);
  });

  it('leaves out the round\'s 「先不做了，放回去」 when the next row puts the task back for the same reason, and keeps both in the record', async () => {
    const { atTask, board, note, self, eventsOf, command } = await liveBoard();
    const reason = '这件要有相册权限的人来接';
    const id = await note('整理上次活动的照片');
    expect(await self(id)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: id, outcome: 'drop', handoff: 'any', reason })).toMatchObject({ ok: true });
    const stored = await eventsOf(id);
    expect(stored.slice(-3).map(row => [row.type, row.title, row.detail])).toEqual([
      ['run_finished', '执行结束：放下了，没做完', undefined], ['turn_ended', '先不做了，放回去', reason], ['owner_changed', '放回待认领，等人来接', reason]]);
    expect(((await command('events', { workId: id })).events as WorkEvent[]).map(row => row.title)).toEqual(stored.map(row => row.title));

    const shown = updates(await opened(board, id));
    expect(shown).toHaveLength(stored.length - 1);
    expect(shown.slice(-2).map(row => [row.title, row.detail])).toEqual([['系统：执行结束：放下了，没做完', ''], ['Being：放回待认领，等人来接', reason]]);
    expect(shown.filter(row => row.detail === reason)).toHaveLength(1);

    // Put back and kept: there is no second row, so the one row stays.
    const kept = await note('给报名的人发确认邮件');
    expect(await self(kept)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: kept, outcome: 'drop', reason: '先做急的' })).toMatchObject({ ok: true });
    expect(updates(await opened(board, kept)).map(row => [row.title, row.detail])).toContainEqual(['Being：先不做了，放回去', '先做急的']);
  });

  it('leaves out only those: the same sentence after another card, with another reason, from the gate, or for a dispatch that waits for a yes, stays', () => {
    const being = { kind: 'being' as const, display: '阿青' };
    const card = (seq: number, ref: string) => event(seq, 'decision_opened', { actor: being, title: '待你决定：发给谁？', cause: { kind: 'decision', ref } });
    const ask = (seq: number, ref: string, fields: Partial<WorkEvent> = {}) => event(seq, 'turn_ended', { actor: being, outcome: 'ask', handle: { kind: 'decision', ref }, title: '先停下，有件事要问你', ...fields });
    const titles = (rows: WorkEvent[]) => workTimeline(rows).map(row => row.seq);
    // Right after the card of the same question, with the end of the round between them or not: left out.
    expect(titles([card(1, 'decision_a'), ask(2, 'decision_a')])).toEqual([1]);
    expect(titles([card(1, 'decision_a'), event(2, 'run_finished', { outcome: 'ask' }), ask(3, 'decision_a')])).toEqual([1, 2]);
    // The card of another question, or something else said in between: it stays.
    expect(titles([card(1, 'decision_b'), ask(2, 'decision_a')])).toEqual([1, 2]);
    expect(titles([card(1, 'decision_a'), event(2, 'note_added'), ask(3, 'decision_a')])).toEqual([1, 2, 3]);
    expect(titles([ask(1, 'decision_a')])).toEqual([1]);
    // The gate asked, not the Being; and a dispatch that waits for a yes says something else under the same type.
    expect(titles([card(1, 'decision_a'), ask(2, 'decision_a', { actor: { kind: 'system', id: 'turn-gate', display: '系统' } })])).toEqual([1, 2]);
    expect(titles([card(1, 'decision_a'), ask(2, 'decision_a', { title: '这件事要你点头才能开工', threshold: { touches: ['outward'], hits: [] } })])).toEqual([1, 2]);

    const back = (seq: number, detail: string, fields: Partial<WorkEvent> = {}) => event(seq, 'turn_ended', { actor: being, outcome: 'putback', handoff: 'any', title: '先不做了，放回去', detail, ...fields });
    const unclaimed = (seq: number, detail: string) => event(seq, 'owner_changed', { actor: being, owner: { kind: 'unclaimed' }, title: '放回待认领，等人来接', detail });
    expect(titles([back(1, '接不了'), unclaimed(2, '接不了')])).toEqual([2]);
    // Another reason, another owner, no hand-over, or not the next row: both stay.
    expect(titles([back(1, '接不了'), unclaimed(2, '换人做')])).toEqual([1, 2]);
    expect(titles([back(1, '接不了'), event(2, 'owner_changed', { actor: being, owner: { kind: 'human' }, title: '改由 Judy 负责', detail: '接不了' })])).toEqual([1, 2]);
    expect(titles([back(1, '接不了', { handoff: undefined }), unclaimed(2, '接不了')])).toEqual([1, 2]);
    expect(titles([back(1, '接不了'), event(2, 'note_added'), unclaimed(3, '接不了')])).toEqual([1, 2, 3]);
  });
});

describe('S7d 8 「交给 Codex 去做」, once', () => {
  it('writes 「交给 Codex 去做」 under 「你」 with no second sentence, and keeps the reason on the owner', async () => {
    const { board, send, eventsOf, read, command } = await liveBoard();
    const id = await send('让 Codex 写一个 hello.txt，做到里面只有 hello 这一个词');
    const [owner] = (await eventsOf(id)).filter(row => row.type === 'owner_changed');
    expect(owner).toMatchObject({ actor: { kind: 'human' }, title: '交给 Codex 去做' });
    expect(owner).not.toHaveProperty('detail');
    expect(workUpdateWords.handedTo('Codex')).toBe('交给 Codex 去做');
    // The reason is still the owner's, where the hand-over panel reads it.
    expect((await read(id)).owner).toMatchObject({ kind: 'human', reason: '派给 Codex 执行，我负责' });
    expect(((await command('events', { workId: id })).events as WorkEvent[]).find(row => row.type === 'owner_changed')).toMatchObject({ title: '交给 Codex 去做' });

    const page = await opened(board, id);
    const row = updates(page).find(update => /交给/.test(update.title))!;
    // The page puts who said it in front: 「你：交给 Codex 去做」, and no line under it.
    expect(row).toMatchObject({ title: '你：交给 Codex 去做', detail: '' });
    expect(said(section(page, 'events'))).not.toContain('你交给');
    expect(said(section(page, 'events'))).not.toContain('派给 Codex 执行，我负责');
  });

  it('shows the two older ways it was written as the sentence written now', () => {
    const people = [{ kind: 'executor' as const, id: 'codex', display: 'Codex' }];
    const you = { kind: 'human' as const, display: '你' };
    const row = (title: string, detail?: string) => workEventWords(event(1, 'owner_changed', { actor: you, owner: { kind: 'human' }, title, detail }), { ...none, people });
    expect(row('你交给 Codex 去做', '派给 Codex 执行，我负责')).toEqual({ who: '你', title: '交给 Codex 去做', detail: undefined });
    expect(row('负责人改为 你', '派给Codex执行，我负责')).toEqual({ who: '你', title: '交给 Codex 去做' });
    expect(row('你交给内置 Subagent 去做', '派给内置 Subagent 执行，我负责')).toEqual({ who: '你', title: '交给内置 Subagent 去做', detail: undefined });
    // A reason that says something else is kept under it, and a hand-over to a person is not this sentence at all.
    expect(row('你交给 Codex 去做', '它那边有环境')).toEqual({ who: '你', title: '交给 Codex 去做', detail: '它那边有环境' });
    expect(row('改由你负责', '我来接')).toMatchObject({ title: '改由你负责', detail: '我来接' });
  });
});

describe('S7d 9 a request that was not answered in time is its own kind, and is not 「连不上执行器」', () => {
  it('says each of the three kinds in its own sentence, with the executor by the name the page has for it', () => {
    expect(workFailureSentence({ kind: 'executor_unreachable' })).toBe(unreachableLine);
    expect(workFailureSentence({ kind: 'not_signed_in' })).toBe(notSignedInLine);
    expect(workFailureSentence({ kind: 'executor_no_reply', executor: 'Codex' })).toBe(noReplyLine);
    expect(workFailureSentence({ kind: 'executor_no_reply', executor: '内置 Subagent' })).toBe('内置 Subagent 一直没回话，这一轮停下了，过一会儿再试一次');
    // A record that does not say which executor still reads as a sentence.
    expect(workFailureSentence({ kind: 'executor_no_reply' })).toBe('执行器一直没回话，这一轮停下了，过一会儿再试一次');
  });

  it('marks a request with no answer `executor_no_reply`, and a connection that is gone `executor_unreachable`, in the JSON-RPC layer every native executor is spoken to through', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'work-s7d-rpc-'));
    closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    // A process that reads and never answers.
    const silent = path.join(root, 'silent');
    await writeFile(silent, '#!/bin/sh\nexec cat > /dev/null\n');
    await chmod(silent, 0o755);
    const rpc = new JsonRpcProcess();
    closers.push(() => rpc.close());
    expect(rpc.patience).toBe(30000);
    rpc.patience = 200;
    rpc.start(silent, []);
    const unanswered = await rpc.request('turn/start', {}).then(() => undefined, error => error as AgentError);
    expect(unanswered).toBeInstanceOf(AgentError);
    expect(unanswered).toMatchObject({ failure: { kind: 'executor_no_reply' }, status: 504, message: '等了 0.2 秒，执行器没有回这一句：turn/start' });
    // The process goes away while a request waits: that is a connection, and it is gone.
    const waiting = rpc.request('thread/read', {}).then(() => undefined, error => error as AgentError);
    rpc.close();
    expect(await waiting).toMatchObject({ failure: { kind: 'executor_unreachable' }, message: 'Agent connection closed.' });
    expect(await rpc.request('thread/read', {}).then(() => undefined, error => error as AgentError)).toMatchObject({ failure: { kind: 'executor_unreachable' }, status: 503, message: 'Agent is not connected.' });
    // The two helpers are the only places a mark is made, and neither reads what it is given.
    expect(agentNoReply('ECONNREFUSED')).toMatchObject({ failure: { kind: 'executor_no_reply' }, status: 504 });
    expect(agentUnreachable(new Error('timed out'))).toMatchObject({ failure: { kind: 'executor_unreachable' }, status: 503 });
    // A handshake that was not answered is still a connection that was never made.
    expect(agentUnreachable(agentNoReply('等了 30 秒，执行器没有回这一句：initialize'))).toMatchObject({ failure: { kind: 'executor_unreachable' }, status: 504 });
  });

  it('no_reply: Codex takes the request and never answers. The start ends, the card says 「Codex 一直没回话…」, and nothing says it could not be reached', async () => {
    const { adapter, rpc } = await standInCodex();
    const { board, yours, note, press, toCodex, read, eventsOf, launchOf, command, network } = await liveBoard([adapter]);
    // The real client waits 30 seconds. The stand-in answers everything else at once, so a second is long enough to tell.
    rpc.patience = 1000;
    const saw = '等了 1 秒，执行器没有回这一句：turn/start';
    const title = '导出上周的访问日志';
    const id = await yours(title);
    const pressed = await network.handle(new Request(`beings://desktop/api/work/items/${id}/runs`, { method: 'POST',
      headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ scene_id: scene.scene_id, executor: 'codex' }) }));
    expect([pressed.status, await pressed.json(), pressed.headers.get(workFailureHeader)]).toEqual([504, { error: saw }, 'executor_no_reply']);

    // The record: the start failed, marked with its kind and the executor by its name. A press starts a new one.
    const failure = { kind: 'executor_no_reply', executor: 'Codex' };
    expect(await launchOf(id)).toMatchObject({ status: 'failed', error: saw, failure });
    const [failed] = (await eventsOf(id)).filter(row => row.type === 'run_failed_to_start');
    expect(failed).toMatchObject({ actor: { kind: 'system' }, source: 'external_receipt', failure, detail: expect.stringContaining(`${noReplyLine}。${saw}`) });
    expect(((await command('events', { workId: id })).events as WorkEvent[]).find(row => row.type === 'run_failed_to_start')).toMatchObject({ failure });
    expect(await read(id)).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'you', stateReason: `没能开工：${noReplyLine}`, failure });
    expect((await read(id)).runIds).toEqual([]);

    // The card: the sentence, and under 「详细」 what the client saw, in its own words and no quotation.
    await board.load();
    const card = carded(board, 'mine', title);
    expect(why(card)).toMatchObject({ line: `没能开工：${noReplyLine}`, quoted: undefined, folded: saw, foldedAs: 'span', yours: true });
    const page = await opened(board, id);
    for (const html of [card, page, show(board, 'all')]) expect(said(html)).not.toContain('连不上执行器');
    expect(updates(page).find(row => /没能开始执行/.test(row.title))).toMatchObject({ title: `系统：没能开始执行：${title}`, source: '系统记下的' });

    // A Being that sends a task to it is told the same in a code of its own, and its card is the one with the colour.
    const mine = await note('导出上个月的访问日志');
    expect(await toCodex(mine)).toEqual({ ok: false, error: { code: 'executor_no_reply', message: saw }, next_action: '过一会儿再派一次', retryable: true });
    expect(await read(mine)).toMatchObject({ label: '排队中', nextActor: 'being', stateReason: `没能开工：${noReplyLine}`, failure });
    await board.load();
    expect(why(cards(show(board, 'all')).get('导出上个月的访问日志')!)).toMatchObject({ line: `没能开工：${noReplyLine}`, stalled: true, yours: false });

    // Codex was reached all along: it answers the next thing it is asked, and a task with other words in it starts.
    await adapter.probe();
    const other = await yours('写一个 hello.txt');
    expect((await press(other)).status).toBe(201);
    expect(await read(other)).toMatchObject({ label: '在做' });
    // And pressing the first again starts a new launch, which meets the same silence: one more of the same kind, never an open one.
    expect((await press(id)).status).toBe(504);
    expect((await eventsOf(id)).filter(row => row.type === 'run_failed_to_start')).toHaveLength(2);
    expect(await launchOf(id)).toMatchObject({ status: 'failed', failure });
  }, 30_000);

  it('unreachable: the same Codex is gone. The card says 「连不上执行器」, and nothing says it did not answer', async () => {
    const { adapter, down } = await standInCodex();
    const { board, yours, press, read, eventsOf, launchOf, network } = await liveBoard([adapter]);
    const title = '导出上周的访问日志';
    const id = await yours(title);
    // The process exits, and exits again each time the client starts it.
    await down();
    await new Promise(resolve => setTimeout(resolve, 500));
    network.bridge!.invalidate();
    const pressed = await press(id);
    expect(pressed.status).toBeGreaterThanOrEqual(400);
    expect(await launchOf(id)).toMatchObject({ status: 'failed', failure: { kind: 'executor_unreachable' } });
    expect((await launchOf(id)).failure).not.toHaveProperty('executor');
    const [failed] = (await eventsOf(id)).filter(row => row.type === 'run_failed_to_start');
    expect(failed).toMatchObject({ failure: { kind: 'executor_unreachable' }, detail: expect.stringContaining(`${unreachableLine}。`) });
    expect(await read(id)).toMatchObject({ label: '排队中', nextActor: 'you', stateReason: `没能开工：${unreachableLine}`, failure: { kind: 'executor_unreachable' } });
    await board.load();
    const card = carded(board, 'mine', title);
    expect(why(card)).toMatchObject({ line: `没能开工：${unreachableLine}`, foldedAs: 'span' });
    for (const html of [card, await opened(board, id)]) expect(said(html)).not.toContain('一直没回话');
  }, 30_000);

  it('keeps 「连不上执行器」 for the client\'s own connection: no bridge, and an executor that is named and is not there', async () => {
    const { network, project, note, toCodex } = await liveBoard();
    const post = (route: string, body: object) => network.handle(new Request(`beings://desktop/api/${route}`, { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    const start = { executor: 'codex', workdir: project.directory, brief: '跑一遍冒烟测试', scene_id: scene.scene_id };
    const bridge = network.bridge;
    network.bridge = undefined;
    const response = await post('subagent/tasks', start);
    expect([response.status, response.headers.get(workFailureHeader)]).toEqual([503, 'executor_unreachable']);
    // No executor of that name is on the list: the Being is told with the code, and the task is marked.
    network.bridge = new AgentBridge([]);
    const id = await note('整理上次活动的照片');
    expect(await toCodex(id)).toMatchObject({ ok: false, error: { code: 'executor_unreachable', message: 'codex 现在连不上，这次没有开工。' }, retryable: true, next_action: '过一会儿再派一次' });
    network.bridge = bridge;
    // A refusal the task service gave for a reason of its own carries neither mark: a task with no check.
    const unchecked = await network.task(`dispatch ${JSON.stringify({ item_id: (await network.task(`note ${JSON.stringify({ title: '没有检查项的事' })}`, undefined, scene.scene_id).then(JSON.parse)).item_id, executor: 'codex', touches: [], touches_reason: '只读' })}`, undefined, scene.scene_id).then(JSON.parse);
    expect(unchecked.ok).toBe(false);
    expect(['executor_unreachable', 'executor_no_reply']).not.toContain(unchecked.error.code);
    expect(unchecked.next_action).not.toBe('过一会儿再派一次');
  });
});
