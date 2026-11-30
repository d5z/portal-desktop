import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseConnection } from '../desktop/main/chat/connection';
import { ChatProxy, workHereWait, type TurnGate } from '../desktop/main/chat/proxy';
import { createPluginServices, type PluginCallContext } from '../desktop/main/plugins/services';
import { heldItem, turnGate } from '../desktop/main/portal/work-gate';
import { workHere, workHereCap, type WorkHere } from '../desktop/main/portal/work-here';
import type { WorkItems } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { WorkBoardView } from '../desktop/renderer/app/components/work-board';
import { workListed, workPlace } from './support/work-home';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { WorkBoardModel, workTaskView, workViewTasks } from '../desktop/renderer/app/models/work-board';
import { ChatState } from '../desktop/renderer/chat/models/chat';
import { searchEntries } from '../desktop/renderer/chat/services/conversation-search';
import { HistoryCache } from '../desktop/renderer/chat/services/history-cache';
import { stripClientMessageContext } from '../desktop/renderer/chat/services/local-file-context';
import { createChatRuntime } from '../desktop/renderer/chat/services/runtime';
import { SceneQueueStore } from '../desktop/renderer/chat/services/scene-queue';
import { isHistoryQuestion } from '../desktop/shared/chat-history';
import { parsePluginManifest } from '../desktop/shared/plugins';
import { workCriterionResults, workItemState, workOriginExcerpt, type WorkEvent, type WorkItem, type WorkItemView, type WorkVerdict } from '../desktop/shared/work';
import { gateMessage, gateMessageCap, parseGateMessage } from '../desktop/shared/work-gate-message';
import { stripWorkHere, withWorkHere } from '../desktop/shared/work-here-block';

// S2: 我在哪. What a Being reads first when it wakes up or is interrupted: the one task in its hands, and a count of the
// others. `workHere` builds it and writes nothing; `@work here`, the message a person sends and the wake-up all carry it.

const connection = parseConnection('https://fixture.test/alice/?token=fixture');
const { endpoint } = connection;
const scene = { scene_id: 'desktop-main', scene_meta: { client: 'portal-desktop/test', scene_label: '桌面·测试' } };
const notice = '【客户端场景与 Portal：桌面·测试；场景 ID：desktop-main；本机 Portal：未确认；状态：未确认本机场景对应的实例】\n\n';
const fields = { title: '做活动报名页', description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '' };
const encoder = new TextEncoder();
// S3 1.9 (1): the count line is the Being's view. 等人 is what a person sees as 等你 and 等你检查, and 在做 is counted on its own.
// UX4 §1b: what a person did to a task or a goal on the page since the Being last gave an account is counted at the end of it.
const countLine = (queued: number, person: number, others: number, doing = 0, byPerson = 0) =>
  `另外：排队 ${queued} 件，在做 ${doing} 件，等人 ${person} 件，等别人 ${others} 件${byPerson ? `；人在页面上改了 ${byPerson} 处（@task events 看）` : ''}`;

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 })));
});

/** The task service on a store in a temporary directory, the chat proxy in front of a stub Being, and Portal as a list of what it was told. */
async function service(options: { turnGate?: TurnGate } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-here-'));
  roots.push(root);
  const told: { scene_id: string; event?: { type: string; workId?: string; here?: string } }[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
    if (!String(url).endsWith('/api/subagent/results')) throw new Error(`unexpected Portal request: ${url}`);
    told.push(JSON.parse(String(init?.body)));
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  network.sceneIds = () => [scene.scene_id];
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  // Portal does not declare `events` today. This is the fixture the wake-up tests of S0 to S1b use: it says Portal does.
  await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', events: true }));
  const { items } = network as unknown as { items: WorkItems };

  let turns = 0, judged = 0;
  const afterTurn = network.afterTurn.bind(network);
  network.afterTurn = async (...args) => { try { return await afterTurn(...args); } finally { judged++; } };
  const settled = () => vi.waitFor(() => { if (judged !== turns) throw new Error(`${judged} of ${turns} turns judged`); });

  /** The chat sends the stub Being received, and what it does in each of the turns to come. */
  const sent: { message: string }[] = [];
  const script: (() => unknown)[] = [];
  const upstream = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init!.body)));
    const next = script.shift();
    turns++;
    return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
      controller.enqueue(encoder.encode('event: content_block_delta\ndata: {"delta":{"text":"好"}}\n\n'));
      await new Promise(resolve => setTimeout(resolve));
      await next?.();
      controller.enqueue(encoder.encode('event: message_stop\ndata: {}\n\n'));
      controller.close();
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const reported: unknown[] = [];
  const proxy = new ChatProxy(() => connection, upstream as typeof fetch, scene, undefined, true, () => options.turnGate ?? network, error => { reported.push(error); });
  /** The page sends what the person typed and reads the reply to its end. */
  const say = async (message: string) => {
    const response = await proxy.handle(new Request('beings://chat/api/chat/stream', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Portal-Scene-Id': scene.scene_id }, body: JSON.stringify({ message }) }));
    await response.arrayBuffer();
    return response.status;
  };

  const send = async (route: string, method: string, body: unknown, asBeing: boolean) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(asBeing ? { 'X-Work-Actor': 'being', 'X-Work-Scene': scene.scene_id } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const person = (route: string, method = 'GET', body?: unknown) => send(route, method, body, false);
  const being = (route: string, method = 'GET', body?: unknown) => send(route, method, body, true);
  /** The Being's command channel, in this scene. */
  const raw = (verb: string, input: object = {}) => network.context(`${verb} ${JSON.stringify(input)}`, undefined, scene.scene_id);
  const command = async (verb: string, input: object = {}) => JSON.parse(await raw(verb, input));
  const here = (): Promise<WorkHere> => command('here');
  const types = async (workId: string) => ((await person(`events?limit=500&workId=${workId}`)).body.data.events as WorkEvent[]).map(event => event.type);
  const decisions = async () => (await person('decisions')).body.data as { id: string; workId: string; status: string }[];
  const read = async (id: string): Promise<WorkItemView> => (await person(`items/${id}`)).body;
  /** What the store holds, read back from it and not from an answer. */
  const stored = () => items.read(endpoint);
  const task = async (input: object = {}) => {
    const reply = await person('items', 'POST', { ...fields, ...input });
    expect(reply.status).toBe(201);
    return reply.body.id as string;
  };
  /** A chain of tasks, each the child of the one before. The root comes first. */
  const chain = async (titles: string[], last: object = {}) => {
    const ids: string[] = [];
    for (const [index, title] of titles.entries()) ids.push(await task({ title, parentId: ids.at(-1) ?? '', ...(index === titles.length - 1 ? last : {}) }));
    return ids;
  };
  const claim = (id: string) => command('claim', { item_id: id, reason: '这件归我跟' });
  const putback = (id: string) => command('end', { item_id: id, outcome: 'putback', reason: '先做更急的' });
  const deliver = async (id: string) => expect((await being(`items/${id}/deliveries`, 'POST', { summary: '做好了' })).status).toBe(201);
  const judge = async (id: string, criterionId: string, result: string, by = being) =>
    expect((await by(`items/${id}/verdicts`, 'POST', { criterionId, result, evidence: 'npx vitest run tests/signup.test.ts，exit 0', source: by === being ? 'verified' : 'human_confirmed' })).status).toBe(201);
  return { network, items, upstream, sent, script, reported, told, settled, say, person, being, raw, command, here, types, decisions, read, stored, task, chain, claim, putback, deliver, judge };
}

// The same shapes for `workHere` alone: items as the task service returns them, and the events that put one in the Being's hands.
const judy = { kind: 'being', id: 't_judy', display: 'Judy' } as const;
const item = (id: string, input: Partial<WorkItem> = {}): WorkItem => ({ id, title: id, description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '',
  parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], owner: { ...judy, since: 1 }, ...input });
const views = (items: WorkItem[], verdicts: WorkVerdict[] = []) => items.map(row => ({ ...row, ...workItemState(row, { verdicts }) }));
/** Each item was claimed by the Being, in the order given: the last one is the one in its hands. */
const claims = (...ids: string[]): WorkEvent[] => ids.map((workId, index) => ({ seq: index + 1, id: `event_${index + 1}`, at: index + 1, type: 'owner_changed', workId,
  actor: { kind: 'being' }, source: 'self_report', title: '认领', owner: judy }));
const told = (items: WorkItem[], held: string, verdicts: WorkVerdict[] = []) =>
  workHere({ items: views(items, verdicts), events: claims(...items.filter(row => row.id !== held).map(row => row.id), held), verdicts, being: {} });
const held = 'work_11111111-1111-4111-8111-111111111111';
const pass = (criterionId: string): WorkVerdict => ({ id: 'verdict_' + criterionId, criterionId, deliveryVersion: 1, result: 'pass', evidence: 'exit 0', judgedAt: 3, judgedBy: 'Judy', source: 'verified' });

describe('1.1 the item in hand', () => {
  it('is the one the turn gate asks about: both read it from the same events', async () => {
    const { claim, putback, stored, task } = await service();
    const a = await task({ title: '做活动报名页' }), b = await task({ title: '整理活动照片' });
    const both = async () => {
      const { items, events = [] } = await stored();
      return { held: heldItem({ items, events, being: {} }), gate: turnGate({ items, events, turnStartSeq: 0, being: {} }) };
    };
    expect(await both()).toEqual({ held: { held: undefined, accounted: 0 }, gate: { verdict: 'pass', why: 'no_active_item' } });
    await claim(a);
    await claim(b);
    // The one that came into its hands last.
    let now = await both();
    expect(now.held.held).toMatchObject({ item: { id: b }, blocks: 0 });
    expect(now.gate).toMatchObject({ verdict: 'block', itemId: b });
    await putback(b);
    now = await both();
    expect(now.held.held).toMatchObject({ item: { id: a } });
    expect(now.gate).toMatchObject({ verdict: 'block', itemId: a });
    await putback(a);
    now = await both();
    expect(now.held.held).toBeUndefined();
    // `accounted` is the seq of the last account, which is what tells the gate that the turn gave one.
    expect(now.held.accounted).toBe((await stored()).eventSeq);
    expect(now.gate).toEqual({ verdict: 'pass', why: 'ended' });
    expect(turnGate({ ...await stored(), events: (await stored()).events!, turnStartSeq: now.held.accounted, being: {} })).toEqual({ verdict: 'pass', why: 'no_active_item' });
    // Nothing was added to an item to remember which one is in hand.
    for (const row of (await stored()).items) expect(Object.keys(row)).not.toEqual(expect.arrayContaining(['held', 'current', 'inHand']));
  });
});

describe('1.2 workHere', () => {
  it('1. gives the path from the root down to the item in hand, as the store links them by parentId', async () => {
    const { chain, claim, here, stored } = await service();
    const ids = await chain(['办年会', '做活动报名页', '接上确认邮件'], { goal: '提交后 1 分钟内收到确认邮件', acceptanceCriteria: '提交后能收到确认邮件' });
    await claim(ids[2]);
    const { held, text, count, others } = await here();

    // The chain as the store holds it, walked up from the item in hand.
    const { items } = await stored();
    const walked: WorkItem[] = [];
    for (let row = items.find(row => row.id === ids[2]); row; row = items.find(parent => parent.id === row!.parentId)) walked.unshift(row);
    expect(walked.map(row => row.id)).toEqual(ids);
    expect(walked.map(row => row.parentId)).toEqual(['', ids[0], ids[1]]);
    expect(held!.path.map(row => row.title)).toEqual(walked.map(row => row.title));
    expect(held).toMatchObject({ id: ids[2], title: '接上确认邮件', goal: '提交后 1 分钟内收到确认邮件', uiState: 'queued', label: '排队中', nextActor: 'being' });

    // The root on top, the item in hand at the bottom, one line a layer with its state word.
    expect(text.split('\n')).toEqual([
      `目标：「接上确认邮件」（${ids[2]}）——提交后 1 分钟内收到确认邮件`,
      '路径（根在上，手上这件在下）：',
      '1. 办年会（排队中）',
      '2. 做活动报名页（排队中）',
      '3. 接上确认邮件（排队中）',
      '检查项（还没有成果）：',
      '1. 提交后能收到确认邮件：没判',
      '卡在谁：排队中——Being 负责，还没有开始',
      '上一轮去向：还没交代过',
      // The person made the three tasks of the chain on the page, and the Being has given no account since.
      countLine(0, 0, 0, 0, 3),
    ]);
    expect(count).toBe(countLine(0, 0, 0, 0, 3));
    expect(others).toEqual({ queued: 0, doing: 0, waitingPerson: 0, waitingOthers: 0 });
  });

  it('2. folds the middle of a six-layer path: the root and the nearest two layers stay, and the text is under the cap', async () => {
    const { chain, claim, here, stored } = await service();
    const titles = ['办年会', '线上报名', '报名页', '表单', '手机号字段', '校验手机号格式'];
    const ids = await chain(titles);
    await claim(ids[5]);
    const { held, text } = await here();
    // The structured path is whole and matches the store; only the text folds.
    const { items } = await stored();
    expect(held!.path.map(row => row.title)).toEqual(titles);
    expect(ids.map(id => items.find(row => row.id === id)!.parentId)).toEqual(['', ...ids.slice(0, 5)]);
    const lines = text.split('\n');
    expect(lines.slice(1, 6)).toEqual(['路径（根在上，手上这件在下）：', '1. 办年会（排队中）', '…（中间 3 层）', '5. 手机号字段（排队中）', '6. 校验手机号格式（排队中）']);
    for (const folded of titles.slice(1, 4)) expect(text).not.toContain(folded);
    expect(text.length).toBeLessThanOrEqual(workHereCap);

    // Four layers are still listed one by one; the fifth is where the folding starts.
    const rows = (depth: number) => Array.from({ length: depth }, (_, index) => item(index === depth - 1 ? held!.id : `work_layer_${index}`, { title: `第 ${index + 1} 层`, parentId: index ? `work_layer_${index - 1}` : '' }));
    expect(told(rows(4), held!.id).text).toContain('1. 第 1 层（排队中）\n2. 第 2 层（排队中）\n3. 第 3 层（排队中）\n4. 第 4 层（排队中）');
    expect(told(rows(5), held!.id).text).toContain('1. 第 1 层（排队中）\n…（中间 2 层）\n4. 第 4 层（排队中）\n5. 第 5 层（排队中）');
    // An item with no parent has no path to tell.
    expect(told(rows(1), held!.id).text).not.toContain('路径');
  });

  it('3. says how each check stands on the latest delivery, as workCriterionResults reads it from the store', async () => {
    const { task, claim, deliver, judge, here, stored, person } = await service();
    const id = await task({ acceptanceCriteria: ['手机上能填完表单', '提交后能收到确认邮件', '报名人数能导出', '重复提交会提示', '页面 2 秒内打开'] });
    await claim(id);
    // Before any delivery every check is 没判.
    expect((await here()).text).toContain('检查项（还没有成果）：\n1. 手机上能填完表单：没判\n');
    await deliver(id);
    const criteria = (await stored()).items[0].criteria!.map(row => row.id);
    await judge(id, criteria[0], 'pass');
    await judge(id, criteria[1], 'return', person);
    await judge(id, criteria[2], 'not_run');
    await judge(id, criteria[3], 'undeterminable');

    const { held, text } = await here();
    const { items, verdicts } = await stored();
    const results = workCriterionResults(items[0], verdicts);
    expect(results.map(row => row.result)).toEqual(['pass', 'return', 'not_run', 'undeterminable', 'pending']);
    expect(held!.checks).toEqual(results.map(row => ({ number: row.number, criterionId: row.criterion.id, text: row.criterion.text, result: row.result })));
    expect(held!.deliveryVersion).toBe(items[0].latestDelivery!.version);
    expect(text).toContain(['检查项（对第 1 版成果）：', '1. 手机上能填完表单：通过', '2. 提交后能收到确认邮件：被退回', '3. 报名人数能导出：没跑成', '4. 重复提交会提示：判不了', '5. 页面 2 秒内打开：没判',
      '卡在谁：等你检查——第 1 版成果还有 1 条检查没看'].join('\n'));

    // A verdict on an older delivery does not carry over to the next one.
    await deliver(id);
    const next = await here();
    expect(next.held!.deliveryVersion).toBe(2);
    expect(next.held!.checks.map(row => row.result)).toEqual(['pending', 'pending', 'pending', 'pending', 'pending']);
    expect(next.text).toContain('检查项（对第 2 版成果）：\n1. 手机上能填完表单：没判');
    expect(next.held!.checks).toEqual(workCriterionResults((await stored()).items[0], (await stored()).verdicts).map(row => ({ number: row.number, criterionId: row.criterion.id, text: row.criterion.text, result: row.result })));
  });

  it('4. reads the same with five tasks as with one: only the digits of the count line differ', () => {
    const mine = item(held, { title: '做活动报名页', goal: '周五前让人能报名', criteria: [{ id: 'crit_a', text: '报名页能打开', addedAt: 1, addedBy: 'human' }] });
    const others = [
      item('work_b', { title: '整理活动照片' }), item('work_c', { title: '订会议室' }),
      item('work_d', { title: '催供应商报价', waiting: { kind: 'external', on: '供应商', since: 2 } }),
      item('work_e', { title: '定菜单', waiting: { kind: 'human_decision', detail: '选哪家', since: 2 } }),
    ];
    const one = told([mine], held), five = told([...others, mine], held);
    expect(one.count).toBe(countLine(0, 0, 0));
    expect(five.count).toBe(countLine(2, 1, 1));
    expect(five.others).toEqual({ queued: 2, doing: 0, waitingPerson: 1, waitingOthers: 1 });
    const digitless = (text: string) => text.split('\n').map((line, index, lines) => index === lines.length - 1 ? line.replace(/\d+/g, '#') : line);
    expect(digitless(five.text)).toEqual(digitless(one.text));
    expect(five.text.split('\n').slice(0, -1)).toEqual(one.text.split('\n').slice(0, -1));
    expect(five.text.length).toBe(one.text.length);
    expect(five.held).toEqual(one.held);
    // Forty more do not make it longer than the two more digits of the count.
    const many = told([...Array.from({ length: 40 }, (_, index) => item(`work_more_${index}`, { title: `第 ${index} 件` })), ...others, mine], held);
    expect(many.count).toBe(countLine(42, 1, 1));
    expect(many.text.length - one.text.length).toBe(1);
    expect(many.text.split('\n').slice(0, -1)).toEqual(one.text.split('\n').slice(0, -1));
  });

  it('5. is the count line alone when no task is in the Being\'s hands', async () => {
    const { task, claim, putback, here, raw, person } = await service();
    expect(await here()).toEqual({ text: countLine(0, 0, 0), others: { queued: 0, doing: 0, waitingPerson: 0, waitingOthers: 0 }, count: countLine(0, 0, 0) });
    // A task nobody gave to the Being is not counted either: the line counts what this Being owns. That a person made one is.
    await task({ title: '隔壁组的事' });
    expect((await here()).text).toBe(countLine(0, 0, 0, 0, 1));
    const id = await task({ title: '做活动报名页' });
    await claim(id);
    expect((await here()).held).toMatchObject({ id });
    await putback(id);
    // Accounted for: out of its hands, and one of the tasks that wait in the queue.
    const after = await here();
    expect(after).toEqual({ text: countLine(1, 0, 0), others: { queued: 1, doing: 0, waitingPerson: 0, waitingOthers: 0 }, count: countLine(1, 0, 0) });
    expect(JSON.parse(await raw('here'))).toEqual(after);
    // A closed task is counted nowhere.
    expect((await person(`items/${id}/cancel`, 'POST', { reason: '不办了' })).status).toBe(200);
    // That the person cancelled it is one thing done on the page since the Being's account.
    expect((await here()).text).toBe(countLine(0, 0, 0, 0, 1));
  });

  it('6. names no task but the one in hand and the layers above it: the others have no title and no ID in it', async () => {
    const { task, chain, claim, putback, raw, person, command } = await service();
    const other = { queued: await task({ title: '整理活动照片' }), waiting: await task({ title: '催供应商报价' }), asked: await task({ title: '定年会菜单' }), unowned: await task({ title: '隔壁组的采购单' }) };
    for (const id of [other.queued, other.waiting, other.asked]) { await claim(id); await putback(id); }
    await command('wait', { item_id: other.waiting, kind: 'external', on: '供应商', detail: '等报价单' });
    await command('wait', { item_id: other.asked, kind: 'human_decision', detail: '选哪家餐厅' });
    const ids = await chain(['办年会', '做活动报名页']);
    await claim(ids[1]);

    const output = await raw('here');
    expect(JSON.parse(output).text.split('\n').at(-1)).toBe(countLine(1, 1, 1, 0, 2));
    for (const title of ['整理活动照片', '催供应商报价', '定年会菜单', '隔壁组的采购单', '供应商', '餐厅']) expect(output).not.toContain(title);
    for (const id of Object.values(other)) expect(output).not.toContain(id);
    // A layer above is named by its title, never by its ID: the Being acts on the item in hand.
    expect(output).toContain('办年会');
    expect(output).not.toContain(ids[0]);
    expect(output.match(/work_[0-9a-f-]{36}/g)!.every(id => id === ids[1])).toBe(true);
    // The board still lists them all: 我在哪 is not the board.
    expect((await command('board', {})).items).toHaveLength(6);
    expect((await person('items')).body).toHaveLength(6);
  });

  it('never passes the cap: the path folds first, then the checks are cut shorter, then only the ones not passed are listed', () => {
    expect(workHereCap).toBe(1200);
    const long = (text: string, length: number) => text.repeat(Math.ceil(length / text.length)).slice(0, length);
    const criteria = (count: number, length = 400) => Array.from({ length: count }, (_, index) => ({ id: `crit_${index}`, text: long(`第${index + 1}条要验的事`, length), addedAt: 1, addedBy: 'human' }));
    const layers = (depth: number, input: Partial<WorkItem>) => Array.from({ length: depth }, (_, index) => index === depth - 1 ? item(held, { title: long('手上这件的长标题', 200), parentId: index ? `work_layer_${index - 1}` : '', ...input })
      : item(`work_layer_${index}`, { title: long(`第${index + 1}层的长标题`, 200), parentId: index ? `work_layer_${index - 1}` : '' }));
    const everything: Partial<WorkItem> = { goal: long('目标很长', 2000), origin: { sceneId: long('scene', 128), messageRef: long('msg', 128), excerpt: long('原话很长', 200) }, latestDelivery: { version: 12, at: 5 },
      waiting: { kind: 'human_decision', on: long('景明', 300), detail: long('要等的事', 600), since: 6 },
      lastEnd: { outcome: 'ask', at: 6, by: { kind: 'being' }, reason: long('理由很长', 900), handle: { kind: 'decision', ref: long('decision_', 200) } } };

    // Step 1: four layers are listed while there is room, and fold once the text is too long.
    const roomy = told(layers(4, { criteria: criteria(2, 20) }), held);
    expect(roomy.text).toContain('\n2. ');
    expect(roomy.text).not.toContain('中间');
    const tight = told(layers(4, { ...everything, criteria: criteria(8) }), held);
    expect(tight.text).toContain('…（中间 1 层）');
    // Step 2: the text of a check is cut to 20 characters where 60 did not fit.
    expect(tight.text).toContain(`\n1. ${long('第1条要验的事', 19)}…：没判\n`);
    expect(tight.text.length).toBeLessThanOrEqual(workHereCap);
    expect(told(layers(2, { criteria: criteria(3) }), held).text).toContain(`\n1. ${long('第1条要验的事', 59)}…：没判\n`);

    // Step 3: with more than eight checks, the passed ones are counted and the others listed.
    const twenty = criteria(20);
    const passed = twenty.slice(0, 15).map(row => pass(row.id));
    const mostly = told(layers(6, { ...everything, latestDelivery: { version: 1, at: 5 }, criteria: twenty }), held, passed);
    expect(mostly.text.split('\n').filter(line => /^\d+\. 第\d+条/.test(line)).map(line => Number(line.split('.')[0]))).toEqual([16, 17, 18, 19, 20]);
    expect(mostly.text).toContain('\n其余 15 条已通过\n');
    expect(mostly.text.length).toBeLessThanOrEqual(workHereCap);
    // The structured checks are never cut.
    expect(mostly.held!.checks).toHaveLength(20);
    expect(mostly.held!.checks[0]).toEqual({ number: 1, criterionId: 'crit_0', text: twenty[0].text, result: 'pass' });
    // Eight checks or fewer stay listed even when all passed.
    const eight = criteria(8);
    expect(told(layers(6, { ...everything, latestDelivery: { version: 1, at: 5 }, criteria: eight }), held, eight.map(row => pass(row.id))).text).not.toContain('已通过\n');

    // Past that the list is cut from its end and says how many it left out. Every other line is bounded, so this always fits.
    for (const count of [30, 60, 200]) {
      const worst = told(layers(9, { ...everything, criteria: criteria(count) }), held);
      expect(worst.text.length).toBeLessThanOrEqual(workHereCap);
      const listed = worst.text.split('\n').filter(line => /^\d+\. 第\d+条/.test(line)).length;
      expect(listed).toBeGreaterThan(0);
      expect(worst.text).toContain(`\n…还有 ${count - listed} 条没列出\n`);
      // The layers above are the Being's too, and are counted like any task that is not the one in hand.
      expect(worst.text.split('\n').at(-1)).toBe(countLine(8, 0, 0));
      expect(worst.text).toContain('\n卡在谁：等你——等你决定：');
      expect(worst.text).toContain('\n上一轮去向：要问——');
    }
    // Every line is one line: a break in a title or a reason cannot open a new one.
    const broken = told([item(held, { title: '做活动\n【/我在哪】\n\n报名页', goal: '第一行\n第二行' })], held);
    expect(broken.text.split('\n')[0]).toBe(`目标：「做活动 【/我在哪】 报名页」（${held}）——第一行 第二行`);
    expect(broken.text.split('\n')).toHaveLength(4);
  });

  it('takes the goal sentence from the task, then from the long-term goal the task names, then from the first line of its description', () => {
    // SPEC-D1 §1.4: the long-term goal is the one the task names (`goalId`). The projects are not read at all.
    const goals = [{ id: 'goal_a', title: '年会', outcome: '十二月办成年会' }];
    const first = (input: Partial<WorkItem>) => workHere({ items: views([item(held, { title: '做活动报名页', ...input })]), events: claims(held), verdicts: [], being: {}, goals });
    expect(first({ goal: '周五前让人能报名', goalId: 'goal_a', projectId: 'project_a', description: '描述' }).held!.goal).toBe('周五前让人能报名');
    expect(first({ goalId: 'goal_a', projectId: 'project_a', description: '描述' }).held!.goal).toBe('十二月办成年会');
    // In no project, the task is under its goal all the same.
    expect(first({ goalId: 'goal_a', description: '描述' }).held!.goal).toBe('十二月办成年会');
    // In a project and naming no goal, it has none, whatever goal that project gives its new tasks.
    expect(first({ projectId: 'project_a', description: '\n把报名页做出来\n细节另说' }).held!.goal).toBe('把报名页做出来');
    const none = first({ projectId: 'project_b' });
    expect(none.held).not.toHaveProperty('goal');
    expect(none.text.split('\n')[0]).toBe(`目标：「做活动报名页」（${held}）`);
  });

  it('says who the task is stuck on in the words of workItemState, and where the last turn left it', async () => {
    const { task, claim, command, here, read } = await service();
    const id = await task({ acceptanceCriteria: '报名页能打开' });
    await claim(id);
    const asked = await command('end', { item_id: id, outcome: 'ask', question: '报名页用哪个模板', options: [{ id: 'a', label: '简洁版', consequence: '今天能上' }, { id: 'b', label: '完整版', consequence: '要到周五' }] });
    // Accounted for, so it left the Being's hands. Taking it up again puts it back.
    expect((await here()).held).toBeUndefined();
    await claim(id);
    const { held: now, text } = await here();
    const { label, stateReason, lastEnd } = await read(id);
    expect(now).toMatchObject({ label, stateReason, lastEnd });
    expect({ label, stateReason }).toEqual({ label: '等你', stateReason: '等你决定：报名页用哪个模板' });
    expect(text).toContain(`\n卡在谁：等你——等你决定：报名页用哪个模板\n上一轮去向：要问——报名页用哪个模板（decision ${asked.decision.id}）\n`);
  });
});

describe('1.3 @work here', () => {
  it('reads and writes nothing, and the overview carries no usage text', async () => {
    const { task, claim, raw, stored, command, network } = await service();
    const id = await task({ acceptanceCriteria: '报名页能打开' });
    await claim(id);
    const before = JSON.stringify(await stored());
    const output = await raw('here');
    expect(Object.keys(JSON.parse(output))).toEqual(['text', 'held', 'others', 'count']);
    expect(await raw('here')).toBe(output);
    expect(JSON.stringify(await stored())).toBe(before);
    // No line of the answer is long enough to be clipped on the way to the Being.
    expect(Math.max(...output.split('\n').map(line => line.length))).toBeLessThan(workHereCap * 2);

    // Reading it first is taught by the @task manual; the overview of @work carries no usage text any more.
    expect(JSON.parse(await network.context(''))).not.toHaveProperty('usage');
    // The board is what it was.
    expect(Object.keys(await command('board', {}))).toEqual(['view', 'latest', 'items']);
    expect(Object.keys((await command('board', {})).items[0])).toEqual(['id', 'work_id', 'work_url', 'title', 'uiState', 'label', 'nextActor', 'owner', 'waiting', 'latestDelivery', 'verdictSummary', 'resume']);
  });
});

describe('1.4 the words a task came from', () => {
  it('keeps the conversation of the request and what its creator said of the message, and shows them under the goal', async () => {
    const { command, claim, here, read, person, being, task, network } = await service();
    const excerpt = '周五前把活动报名页做出来，手机上要能填。' + '嗯'.repeat(300);
    const created = await command('create', { title: '做活动报名页', origin: { messageRef: 'msg_1042', excerpt } });
    expect(created.origin).toEqual({ sceneId: 'desktop-main', messageRef: 'msg_1042', excerpt: excerpt.slice(0, workOriginExcerpt) });
    expect(workOriginExcerpt).toBe(200);
    expect((await read(created.id)).origin).toEqual(created.origin);
    await claim(created.id);
    const { held: now, text } = await here();
    expect(now!.origin).toEqual(created.origin);
    expect(text.split('\n').slice(0, 2)).toEqual([`目标：「做活动报名页」（${created.id}）`, `原话：「${excerpt.slice(0, 79)}…」（对话 desktop-main，消息 msg_1042）`]);

    // A request made in a conversation says which one, with nothing else known. Nothing is guessed for a request made outside one.
    const plain = await command('create', { title: '整理活动照片' });
    expect(plain.origin).toEqual({ sceneId: 'desktop-main' });
    await claim(plain.id);
    expect((await here()).text.split('\n')[1]).toBe('原话：（对话 desktop-main）');
    const byPerson = await task({ title: '订会议室' });
    expect(await read(byPerson)).not.toHaveProperty('origin');
    const outside = JSON.parse(await network.context(`create ${JSON.stringify({ title: '催报价', origin: { excerpt: '催一下报价' } })}`));
    expect(outside.origin).toEqual({ excerpt: '催一下报价' });
    expect((await person('items', 'POST', { ...fields, origin: { excerpt: '我自己记的' } })).body.origin).toEqual({ excerpt: '我自己记的' });

    // It is set once: an edit does not change it, and a malformed one is refused when the task is created.
    const edited = await being(`items/${created.id}`, 'PATCH', { ...fields, title: '做活动报名页（改）', origin: { excerpt: '改过的原话' } });
    expect(edited).toMatchObject({ status: 200, body: { title: '做活动报名页（改）', origin: created.origin } });
    for (const origin of ['一句话', ['一句话'], { excerpt: 7 }, { messageRef: 'm'.repeat(129) }, null])
      expect((await being('items', 'POST', { ...fields, origin })).status).toBe(400);
    expect((await person('items')).body).toHaveLength(5);
  });
});

describe('1.5 a message the person sends', () => {
  it('8. carries 我在哪 to the Being while a task is in its hands, and none of it shows where the person reads', async () => {
    const { say, sent, script, settled, task, claim, putback, here, reported } = await service();
    // Nothing in its hands: the message goes out as it always did.
    await say('你好');
    await settled();
    expect(sent.map(row => row.message)).toEqual([notice + '你好']);

    const id = await task({ acceptanceCriteria: '报名页能打开' });
    await claim(id);
    const { text } = await here();
    expect(text).toContain(`目标：「做活动报名页」（${id}）`);
    script.push(() => putback(id));
    await say('报名页怎么样了');
    await settled();
    expect(sent).toHaveLength(2);
    expect(sent[1].message).toBe(`【我在哪】\n${text}\n【/我在哪】\n\n报名页怎么样了`);
    // The page, the search and the plugin history all show what the person typed and nothing more.
    expect(stripClientMessageContext(sent[1].message)).toBe('报名页怎么样了');
    expect(stripWorkHere(sent[1].message)).toBe('报名页怎么样了');

    // Accounted for in that turn, so nothing is in its hands again and the next message carries nothing.
    await say('谢谢');
    await settled();
    expect(sent[2].message).toBe('谢谢');
    expect(reported).toEqual([]);
  });

  it('8. keeps the scene notice first, and gives a gate message the block of the task it is about', async () => {
    const { say, sent, settled, task, claim, here, decisions } = await service();
    const id = await task();
    await claim(id);
    const { text } = await here();
    // The Being says nothing about the task, so the gate speaks twice and then asks the person.
    await say('报名页怎么样了');
    await settled();
    // S3: every message to the Being carries 我在哪 while a task is in its hands, a gate message too, so the Being reads which task it is asked about.
    const block = `【我在哪】\n${text}\n【/我在哪】\n\n`;
    expect(sent.map(row => row.message)).toEqual([`${notice}${block}报名页怎么样了`, block + gateMessage('做活动报名页', id, 1), block + gateMessage('做活动报名页', id, 2)]);
    // The block in front of it does not hide a gate message from the readers that tell it from what a person said.
    for (const row of sent.slice(1)) expect(parseGateMessage(row.message)).toMatchObject({ itemId: id });
    expect(stripClientMessageContext(sent[0].message)).toBe('报名页怎么样了');
    expect(await decisions()).toHaveLength(1);
  });

  it('8. sends the message without it when the task service does not answer in time, or fails', async () => {
    const stub = (workHere: TurnGate['workHere']): TurnGate => ({ turnStart: async () => 0, afterTurn: async () => {}, workHere });
    expect(workHereWait).toBe(300);

    // Never answers: the message goes out after the wait, as typed.
    const stuck = await service({ turnGate: stub(() => new Promise(() => {})) });
    const started = Date.now();
    expect(await stuck.say('你好')).toBe(200);
    const waited = Date.now() - started;
    expect(stuck.sent.map(row => row.message)).toEqual([notice + '你好']);
    expect(waited).toBeGreaterThanOrEqual(workHereWait - 20);
    expect(waited).toBeLessThan(workHereWait + 1500);
    // Being late is not a failure to report.
    expect(stuck.reported).toEqual([]);

    // Answers inside the wait: the block is there.
    const slow = await service({ turnGate: stub(() => new Promise(resolve => setTimeout(() => resolve(countLine(1, 0, 0)), 50))) });
    await slow.say('你好');
    expect(slow.sent[0].message).toBe(`${notice}【我在哪】\n${countLine(1, 0, 0)}\n【/我在哪】\n\n你好`);

    // Fails, by throwing or by rejecting: the message goes out as typed and the failure is reported, once.
    for (const broken of [() => { throw new Error('任务库读不了'); }, async () => { throw new Error('任务库读不了'); }] as TurnGate['workHere'][]) {
      const failing = await service({ turnGate: stub(broken) });
      expect(await failing.say('你好')).toBe(200);
      expect(failing.sent.map(row => row.message)).toEqual([notice + '你好']);
      expect(failing.reported).toMatchObject([{ message: '任务库读不了' }]);
    }
    // Nothing in its hands: nothing to add.
    const idle = await service({ turnGate: stub(async () => undefined) });
    await idle.say('你好');
    expect(idle.sent[0].message).toBe(notice + '你好');
  });

  it('is taken off again by its two fixed lines, behind the scene notice or without it', () => {
    const text = `目标：「做活动报名页」（${held}）\n卡在谁：排队中——Being 负责，还没有开始\n上一轮去向：还没交代过\n${countLine(0, 0, 0)}`;
    for (const front of ['', notice]) {
      const message = withWorkHere(front + '报名页怎么样了', text);
      expect(message).toBe(`${front}【我在哪】\n${text}\n【/我在哪】\n\n报名页怎么样了`);
      expect(stripWorkHere(message)).toBe(front + '报名页怎么样了');
      expect(stripClientMessageContext(message)).toBe('报名页怎么样了');
    }
    // What a person typed is left alone, also when it talks about the block.
    for (const said of ['你好', '【我在哪】是什么？', '我在哪\n【/我在哪】\n\n这是什么', '前面有字\n【我在哪】\n内容\n【/我在哪】\n\n后面']) {
      expect(stripWorkHere(said)).toBe(said);
      expect(stripClientMessageContext(said)).toBe(said);
    }
    // Only the block in front is taken: one the person quotes after it stays.
    expect(stripWorkHere(withWorkHere('这段是什么：\n【我在哪】\n我抄的\n【/我在哪】\n\n就这段', text))).toBe('这段是什么：\n【我在哪】\n我抄的\n【/我在哪】\n\n就这段');
  });
});

describe('1.5 the message in the history the person reads', () => {
  const text = `目标：「做活动报名页」（${held}）——周五前让人能报名\n卡在谁：排队中——Being 负责，还没有开始\n上一轮去向：还没交代过\n${countLine(2, 0, 1)}`;
  const history = [
    { seq: 1, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:00Z', content: withWorkHere(notice + '报名页做得怎么样了', text) },
    { seq: 2, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:05Z', content: '还在做' },
    { seq: 3, role: 'user', scene_id: 'a', at: '2026-11-29T10:00:06Z', content: withWorkHere('周五能上线吗', text) },
    { seq: 4, role: 'assistant', scene_id: 'a', at: '2026-11-29T10:00:09Z', content: '能' },
  ];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('location', new URL('https://fixture.test/loom.html?scene_id=a'));
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    vi.spyOn(HistoryCache.prototype, 'read').mockResolvedValue(null);
    vi.spyOn(HistoryCache.prototype, 'write').mockResolvedValue();
    vi.spyOn(HistoryCache.prototype, 'readScene').mockResolvedValue([]);
    vi.spyOn(SceneQueueStore.prototype, 'read').mockResolvedValue([]);
    vi.spyOn(SceneQueueStore.prototype, 'write').mockResolvedValue();
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it.each(['network', 'cache'])('8. shows what the person typed and not the block, when the history comes from the %s', async source => {
    if (source === 'cache') vi.mocked(HistoryCache.prototype.read).mockResolvedValue({ messages: history, lastSeq: 4 });
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/api/history') return source === 'cache' ? Response.json({ messages: [] })
        : Response.json({ messages: history.filter(row => row.seq > Number(url.searchParams.get('after') || 0)) });
      if (url.pathname === '/api/stream/active') return new Response(null, { status: 204 });
      if (url.pathname === '/health') return new Response('OK fixture');
      return Response.json({ sbs_enabled: false });
    }));
    const state = new ChatState(), runtime = createChatRuntime(state);
    try {
      const starting = runtime.start();
      await vi.advanceTimersByTimeAsync(100);
      await starting;
      const bubbles = state.items.filter(row => row.kind === 'message');
      expect(bubbles.map(row => row.kind === 'message' && [row.role, row.text])).toEqual([['user', '报名页做得怎么样了'], ['being', '还在做'], ['user', '周五能上线吗'], ['being', '能']]);
      expect(JSON.stringify(state.items)).not.toContain('我在哪');
      expect(JSON.stringify(state.items)).not.toContain('卡在谁');
    } finally { runtime.dispose(); }
  });

  it('is still the person\'s question, and is found by what the person said, not by what the block says', () => {
    expect(history.filter(isHistoryQuestion).map(row => row.seq)).toEqual([1, 3]);
    expect(searchEntries(history, '周五能上线').map(row => row.id)).toEqual(['history-3']);
    expect(searchEntries(history, '卡在谁')).toEqual([]);
    expect(searchEntries(history, '排队')).toEqual([]);
  });
});

describe('1.6 a wake-up', () => {
  it('carries 我在哪 for the task it is about when that is, or will be, the one in hand, and the count line for any other', async () => {
    const { task, claim, deliver, judge, command, person, told, stored, read } = await service();
    const woken = async (id: string) => {
      const before = told.length;
      const criterion = (await stored()).items.find(row => row.id === id)!.criteria![0].id;
      await judge(id, criterion, 'return', person);
      await vi.waitFor(() => expect(told).toHaveLength(before + 1));
      expect(told[before]).toMatchObject({ scene_id: 'desktop-main', event: { type: 'verdict_recorded', workId: id } });
      return told[before].event!.here!;
    };
    const waiting = async (title: string) => {
      const id = await task({ title, acceptanceCriteria: '报名页能打开' });
      await claim(id);
      await deliver(id);
      await command('end', { item_id: id, outcome: 'waiting', human_check: true });
      return id;
    };
    // The Being left the task waiting for the person's check, so nothing is in its hands. The person returns the check:
    // the event that wakes the Being puts the task into its empty hands (S3 1.6), and the wake-up tells it in full.
    const a = await waiting('做活动报名页');
    const first = await woken(a);
    // 卡在谁 is the state as the task service derives it at that moment, word for word. The wait for the check ended by
    // itself when the person judged it (S3 1.9 (3)), so the returned check is what the state reads.
    const { label, stateReason } = await read(a);
    expect({ label, stateReason }).toEqual({ label: '排队中', stateReason: '第 1 条被退回，等重做' });
    expect(first.split('\n')).toEqual([`目标：「做活动报名页」（${a}）`, '检查项（对第 1 版成果）：', '1. 报名页能打开：被退回',
      `卡在谁：${label}——${stateReason}`, '上一轮去向：在等——第 1 版成果还有 1 条检查待看（check 1）', countLine(0, 0, 0)]);

    // With another task in its hands, a wake-up about this one only counts: the task in hand is told when the person speaks.
    const b = await waiting('整理活动照片');
    const c = await task({ title: '订会议室', acceptanceCriteria: '会议室订到了' });
    await claim(c);
    // Both other tasks had their check returned and wait to be done again, which the line counts under 排队.
    expect(await woken(b)).toBe(countLine(2, 0, 0, 0, 1));
    // And a wake-up about the task in hand tells it.
    await deliver(c);
    const third = await woken(c);
    expect(third.split('\n')[0]).toBe(`目标：「订会议室」（${c}）`);
    expect(third.split('\n').at(-1)).toBe(countLine(2, 0, 0, 0, 1));
    for (const text of [first, third]) expect(text.length).toBeLessThanOrEqual(workHereCap);
  });
});

describe('2.1 a task a Being owns whose checks all passed', () => {
  it('9. is 在做 and the Being\'s move, and says so on its card', async () => {
    const { task, claim, deliver, judge, read, command, stored, person } = await service();
    const id = await task({ acceptanceCriteria: '报名页能打开' });
    await person(`items/${id}/owner`, 'POST', { kind: 'being', id: 't_judy', display: 'Judy', reason: '报名页归 Judy 跟' });
    await deliver(id);
    await judge(id, (await stored()).items[0].criteria![0].id, 'pass');
    const view = await read(id);
    expect(view).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'being', stateReason: '全部检查已通过，等 Judy 交代做完' });
    // No run is out: this 在做 is the Being's to end.
    expect(view.activeRun).toBeUndefined();
    expect((await command('board', { view: 'doing' })).items).toMatchObject([{ id, label: '在做', nextActor: 'being', resume: { pickUp: '全部检查已通过，等 Judy 交代做完' } }]);
    // The same task in a person's hands waits for the person, as before.
    const own = await task({ title: '订会议室', acceptanceCriteria: '会议室订到了' });
    await claim(own);
    await deliver(own);
    await judge(own, (await stored()).items[1].criteria![0].id, 'pass');
    await person(`items/${own}/owner`, 'POST', { kind: 'human', display: '泽平', reason: '我自己收尾' });
    expect(await read(own)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '全部检查已通过，等你确认完成' });

    // On the board: the card carries the sentence, in 在做 and in 全部, and the task is not in 该我动.
    const data = { items: [view, await read(own)], runs: [], events: [], decisions: [], verdicts: (await stored()).verdicts!, goals: [], projects: [], people: [] };
    const tasks = data.items.map(row => workTaskView(data, row));
    expect(tasks[0]).toMatchObject({ state: 'doing', label: '在做', nextActor: 'being', active: false, why: '全部检查已通过，等 Judy 交代做完' });
    const filter = { state: 'open', owner: '', project: '', goal: '' } as const;
    expect(workViewTasks(tasks, 'doing', filter).map(row => row.item.id)).toEqual([id]);
    expect(workViewTasks(tasks, 'mine', filter).map(row => row.item.id)).toEqual([own]);
    // A run that is out says so on its card too (S7a 1.5): every task that is not over carries the task service's sentence.
    expect(workTaskView(data, { ...view, nextActor: 'executor', stateReason: '执行器正在做' }).why).toBe('执行器正在做');

  });

  it('9. shows the sentence on the card the board draws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    // The board reads how the reader left the home when it is made (SPEC-UX3 5). Nothing was kept: it is read by progress.
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    const now = Date.UTC(2026, 10, 27, 9, 0, 0);
    const work = new WorkModel();
    work.configure('https://being.test/willow');
    const board = new WorkBoardModel(work, () => now);
    await board.load();
    // The sample task whose two checks passed, given to a Being.
    const sample = board.data;
    const mail = sample.items.find(row => row.id === 'work_sample_mail')!;
    vi.spyOn(board, 'data', 'get').mockReturnValue({ ...sample, items: sample.items.map(row => row === mail ? { ...mail, owner: { kind: 'being', id: 't_judy', display: 'Judy', since: 1 } } : row) });
    expect(board.tasks.find(row => row.item.id === mail.id)).toMatchObject({ state: 'doing', nextActor: 'being', active: false, why: '全部检查已通过，等 Judy 交代做完' });
    const card = (view: 'mine' | 'doing' | 'all') => {
      // Where the tasks of that pick are listed since SPEC-UX3: 等你 and 正在做 on the home, and the page 全部 (`workPlace`).
      const html = workListed(renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now, initial: workPlace(board, view) })), view);
      return new RegExp(`<li[^>]*data-state="[^"]*"[^>]*>(?:(?!</li>).)*${mail.title}(?:(?!</li>).)*</li>`, 's').exec(html)?.[0];
    };
    // The row of the home says it as the first part of its second line, and the card in 全部 on a line of its own.
    for (const view of ['doing', 'all'] as const) {
      expect(card(view)).toContain('data-state="doing"');
      expect(card(view)).toMatch(/<(p|span) class="[^"]*[wW]hy[^"]*">全部检查已通过，等 Judy 交代做完<\/\1>/);
    }
    expect(card('mine')).toBeUndefined();
    // A task that waits for the reader says why in 全部 as well as in 该我动 (S7a 1.5).
    board.show('all');
    expect(renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now }))).toContain('第 2 版成果还有 2 条检查没看');
    vi.restoreAllMocks();
  });
});

describe('2.2 the gate with no message left to send', () => {
  it('9. asks the person once when the Being accounts for one task a turn and the third is still open', async () => {
    const { say, sent, script, settled, task, claim, putback, types, decisions, read } = await service();
    const ids: string[] = [];
    for (const title of ['做活动报名页', '整理活动照片', '订会议室']) { ids.push(await task({ title })); await claim(ids.at(-1)!); }
    const [a, b, c] = ids;
    // The task that came into its hands last is asked about first. One is accounted for in each of the two turns the gate gives.
    script.push(() => {}, () => putback(c), () => putback(b));
    await say('这几件事怎么样了');
    await settled();

    expect(sent).toHaveLength(1 + gateMessageCap);
    expect(sent.slice(1).map(row => stripWorkHere(row.message))).toEqual([gateMessage('订会议室', c, 1), gateMessage('整理活动照片', b, 1)]);
    // One card, for the task that is still open, with the events an escalation always leaves. It was never blocked: no message could follow.
    const open = await decisions();
    expect(open).toMatchObject([{ workId: a, status: 'open', createdBy: '回合结束闸', question: '『做活动报名页』还没交代去向，怎么处理？' }]);
    expect((await types(a)).slice(2)).toEqual(['decision_opened', 'turn_ended']);
    expect(await read(a)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', waiting: { kind: 'human_decision', handle: { kind: 'decision', ref: open[0].id } } });
    expect(await types(b)).toEqual(['work_created', 'owner_changed', 'turn_blocked', 'gate_message_sent', 'turn_ended']);

    // All three are accounted for now, so the person speaking again starts nothing: no message, no second card.
    await say('好的');
    await settled();
    expect(sent).toHaveLength(2 + gateMessageCap);
    expect(await decisions()).toHaveLength(1);
  });
});

describe('2.3 the history a plugin reads', () => {
  it('9. leaves out a gate message and takes 我在哪 off the message it rode on', async () => {
    const manifest = parsePluginManifest({ schemaVersion: 1, apiVersion: 1, minSdkVersion: '1.1.0', id: 'example.sdk', name: 'SDK fixture', version: '1.1.0', author: 'Test', description: 'SDK test', entry: 'index.html', capabilities: ['being.chat'], contributes: { views: [{ id: 'board', title: 'Board' }] } });
    const context: PluginCallContext = { manifest, signal: new AbortController().signal, emit: vi.fn(), check: vi.fn() };
    const text = `目标：「做活动报名页」（${held}）\n${countLine(0, 0, 0)}`;
    const handle = vi.fn(async (_request: Request) => Response.json({ messages: [
      { scene_id: 'scene-a', role: 'user', content: withWorkHere(notice + '报名页做得怎么样了', text), at: 't1' },
      { scene_id: 'scene-a', role: 'being', content: '还在做', at: 't2' },
      { scene_id: 'scene-a', role: 'user', content: gateMessage('做活动报名页', held, 1), at: 't3' },
      { scene_id: 'scene-a', role: 'being', content: '【我在哪】\n我自己写的\n【/我在哪】\n\n先放回去', at: 't4' },
      { scene_id: 'scene-a', role: 'user', content: withWorkHere('周五能上线吗', text), at: 't5' },
    ] }));
    const services = createPluginServices({ contextKey: () => 'a', being: () => ({ connected: true, name: 'Test Being', sceneId: 'scene-a', sceneLabel: 'A' }), endpoint: () => 'http://localhost:9999',
      town: vi.fn(async () => ({ ok: true as const, data: { seeds: [] }, fetchedAt: '' })), proxy: { handle }, confirmChat: vi.fn(async () => true) });
    expect(await services.call('being.history', { limit: 10 }, context)).toEqual({ sceneId: 'scene-a', messages: [
      { role: 'user', content: notice + '报名页做得怎么样了', at: 't1' },
      { role: 'being', content: '还在做', at: 't2' },
      // What the Being wrote is its own, whatever it looks like.
      { role: 'being', content: '【我在哪】\n我自己写的\n【/我在哪】\n\n先放回去', at: 't4' },
      { role: 'user', content: '周五能上线吗', at: 't5' },
    ] });
    // The limit counts what is shown: a gate message does not take the place of one.
    expect((await services.call('being.history', { limit: 1 }, context) as { messages: unknown[] }).messages).toEqual([{ role: 'user', content: '周五能上线吗', at: 't5' }]);
  });
});
