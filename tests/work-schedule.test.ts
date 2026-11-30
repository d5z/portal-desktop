import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WorkItems } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { autoRun } from '../desktop/main/portal/work-next';
import type { WorkEvent } from '../desktop/shared/work';
import { gateMessage, parseGateMessage } from '../desktop/shared/work-gate-message';
import { stripWorkHere } from '../desktop/shared/work-here-block';
import { stripScenePortalNotice } from '../desktop/shared/scene-portal-context';
import { scheduleMessage, scheduleMessageCap } from '../desktop/shared/work-schedule-message';
import { autoRunScene, endpoint, hereItem, scene, scheduleFixture, type ScheduleFixture } from './work-schedule-fixture';

// S3: the scheduler on real turns. The task service writes to a store in a temporary directory and the chat proxy
// stands in front of a fake Being; the two are wired the way the bootstrap wires them. Nothing here reaches a Heart.

let fixture: ScheduleFixture;
beforeEach(async () => { fixture = await scheduleFixture(); });
afterEach(async () => {
  // Nothing the gate or the scheduler threw went unnoticed.
  expect(fixture.reported).toEqual([]);
  await fixture.close();
});

/** What the client said, without the scene notice and 我在哪 in front of it. */
const said = (message: string) => stripWorkHere(stripScenePortalNotice(message));
const fields = { description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '做出来能用' };
const doneIds = async () => (await fixture.events('work_completed')).map(event => event.workId);
const closed = async (ids: string[]) => Promise.all(ids.map(async id => (await fixture.read(id)).label));
/** Waits until the scheduler has nothing more to do: every task named is done, and every turn was judged. */
const finished = async (ids: string[]) => {
  await fixture.until(async () => (await closed(ids)).every(label => label === '已做完'), 'the tasks to be done');
  await fixture.settled();
};

describe('1.1 blockedBy', () => {
  it('is written by create and update, for a person and for the Being, and is empty on a task that names none', async () => {
    const { person, command, task, read } = fixture;
    const first = await task('搭报名表');
    expect((await read(first)).blockedBy).toEqual([]);
    const second = (await person('items', 'POST', { ...fields, title: '发报名链接', blockedBy: [first, first] })).body;
    expect(second.blockedBy).toEqual([first]);
    const third = await command('create', { ...fields, title: '统计报名人数', blockedBy: [first, second.id] });
    expect(third.blockedBy).toEqual([first, second.id]);

    // An update that does not name the field leaves it; one that names it replaces it.
    expect((await person(`items/${third.id}`, 'PATCH', { ...fields, title: '统计报名人数（每天）' })).body).toMatchObject({ title: '统计报名人数（每天）', blockedBy: [first, second.id] });
    expect((await command('update', { item_id: third.id, ...fields, title: '统计报名人数', blockedBy: [second.id] })).blockedBy).toEqual([second.id]);
    expect((await person(`items/${third.id}`, 'PATCH', { ...fields, title: '统计报名人数', blockedBy: [] })).body.blockedBy).toEqual([]);
  });

  it('takes only tasks that exist, in the same project, and not the task itself: anything else is a 400 and changes nothing', async () => {
    const { person, command, task, read, network } = fixture;
    const directory = await mkdtemp(path.join(os.tmpdir(), 'work-schedule-project-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true, maxRetries: 3 }));
    const project = await network.handle(new Request('beings://desktop/api/subagent/projects', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }));
    const projectId: string = (await project.json()).id;
    const here = await task('搭报名表');
    const elsewhere = await task('另一个项目里的事', { projectId });
    const missing = 'work_00000000-0000-4000-8000-000000000000';
    for (const blockedBy of [[missing], [here, elsewhere], 'not-a-list', [7]]) {
      expect((await person('items', 'POST', { ...fields, title: '发报名链接', blockedBy })).status).toBe(400);
      expect((await person(`items/${here}`, 'PATCH', { ...fields, title: '搭报名表', blockedBy })).status).toBe(400);
    }
    expect(await person('items', 'POST', { ...fields, title: '发报名链接', blockedBy: [missing] })).toMatchObject({ status: 400, body: { error: `blockedBy 只能填同项目里已有的任务：${missing}` } });
    expect(await person(`items/${here}`, 'PATCH', { ...fields, title: '搭报名表', blockedBy: [here] })).toMatchObject({ status: 400, body: { error: '任务不能依赖它自己。' } });
    await expect(command('update', { item_id: here, ...fields, title: '搭报名表', blockedBy: [here] })).rejects.toThrow('任务不能依赖它自己。');
    await expect(command('create', { ...fields, title: '发报名链接', blockedBy: [elsewhere] })).rejects.toThrow('blockedBy 只能填同项目里已有的任务');
    expect((await person('items')).body).toHaveLength(2);
    expect((await read(here)).blockedBy).toEqual([]);

    // A task that moves to another project cannot keep what blocks it there.
    const blocked = await task('发报名链接', { blockedBy: [here] });
    expect((await person(`items/${blocked}`, 'PATCH', { ...fields, title: '发报名链接', projectId })).status).toBe(400);
    expect((await person(`items/${blocked}`, 'PATCH', { ...fields, title: '发报名链接', projectId, blockedBy: [elsewhere] })).body.blockedBy).toEqual([elsewhere]);
  });

  it('keeps a task from being handed over until what blocks it is done, and a task that was deleted blocks nothing', async () => {
    const { person, queued, inHand, read, behave, worker, say, clientSent, events } = fixture;
    const form = await inHand('搭报名表');
    const poster = await queued('做海报');
    // The blocked one has the highest priority there is and still comes after what blocks it.
    const link = await queued('发报名链接', { blockedBy: [poster], priority: 'urgent' });
    behave(worker);
    await say('开始吧');
    await finished([form, link, poster]);
    expect(await doneIds()).toEqual([form, poster, link]);
    expect((await events('schedule_next')).map(event => [event.workId, event.rule])).toEqual([[poster, 0], [link, 0]]);
    expect(clientSent().map(said)).toEqual([scheduleMessage('next', '做海报'), scheduleMessage('next', '发报名链接')]);

    const gone = await fixture.task('不做了的事');
    const waiting = await fixture.task('等它的事', { blockedBy: [gone] });
    expect((await person(`items/${gone}`, 'DELETE')).status).toBe(200);
    expect((await read(waiting)).blockedBy).toEqual([]);
  });
});

describe('1.5 the scheduler, with a fake Being that finishes what 我在哪 is about', () => {
  it('runs the whole scene from one message of the person: every task done, the parent after its children, each message about the task it hands over', async () => {
    const { behave, worker, say, sent, personSent, clientSent, events, decisions, read, logged } = fixture;
    const { top, parent, leaves, beside, first, order } = await autoRunScene(fixture);
    behave(worker);
    expect(await say('开始吧')).toBe(200);
    await finished([parent, ...leaves, ...beside]);

    // 1. Every task of the Being's is done, in the order of D6, and the parent comes after its last child.
    const done = await doneIds();
    expect(done).toEqual([first, ...order.map(row => row.id)]);
    for (const leaf of leaves) expect(done.indexOf(parent)).toBeGreaterThan(done.indexOf(leaf));
    expect(await closed([parent, ...leaves, ...beside])).toEqual(Array(6).fill('已做完'));
    // The top of the tree is the person's own. It was never the scheduler's to hand over.
    expect(await read(top)).toMatchObject({ label: '排队中', nextActor: 'you' });

    // 2. The person said one thing. Everything after it the client said itself.
    expect(personSent().map(said)).toEqual(['开始吧']);
    expect(sent).toHaveLength(1 + order.length);
    expect(sent.slice(1)).toEqual(clientSent());

    // 3. Each schedule message says which task is next, and 我在哪 in front of it is about that task: the one of its `schedule_next` event.
    const handed = await events('schedule_next');
    expect(handed.map(event => ({ id: event.workId, rule: event.rule }))).toEqual(order.map(({ id, rule }) => ({ id, rule })));
    expect(clientSent().map(said)).toEqual(order.map(row => scheduleMessage('next', row.title)));
    expect(clientSent().map(hereItem)).toEqual(handed.map(event => event.workId));
    expect(handed[0]).toMatchObject({ actor: { kind: 'system', id: 'scheduler' }, title: '接着做下一件：订会议室', detail: '排序第 2 条：优先级高' });
    expect(handed.at(-1)).toMatchObject({ title: '接着做下一件：整理活动照片', detail: '只有这一件能开工' });
    // Each one was saved before its message went out, and the task was done after it.
    const all = await events();
    for (const event of handed) expect(all.find(row => row.type === 'work_completed' && row.workId === event.workId)!.seq).toBeGreaterThan(event.seq);

    // Six tasks are under the limit of ten: nobody was asked anything.
    expect(await decisions()).toEqual([]);
    expect(await events('budget_stop')).toEqual([]);
    expect(await events('person_spoke')).toEqual([]);
    expect(logged.filter(row => row.context === 'schedule').map(row => JSON.parse(row.detail).event)).toEqual(Array(order.length).fill('message-sent'));
  });

  it('stops at autoRunLimit: with 3 the fourth task is not handed over and a decision asks the person, who says 接着做 and the rest is done', async () => {
    const { root, behave, worker, say, person, personSent, clientSent, events, decisions, read, until, stored } = fixture;
    const { parent, leaves, beside, first, order } = await autoRunScene(fixture);
    expect((await person('settings', 'PUT', { key: 'autoRunLimit', value: 3 })).status).toBe(200);
    behave(worker);
    await say('开始吧');
    await until(async () => (await decisions()).length === 1, 'the scheduler to ask');
    await fixture.settled();

    // Three were done with nobody looking: the one in hand and the two handed over. The fourth stays where it was.
    expect(await doneIds()).toEqual([first, order[0].id, order[1].id]);
    expect(clientSent().map(said)).toEqual([scheduleMessage('next', '订会议室'), scheduleMessage('next', '发邀请')]);
    expect(await read(order[2].id)).toMatchObject({ label: '排队中', nextActor: 'being' });
    const [card] = await decisions();
    expect(card).toMatchObject({ status: 'open', sceneId: scene.scene_id, question: '自己跑到上限了：连续 3 件没人验收。最后做完的是『发邀请』。接着做还是先看看？',
      options: [{ id: 'continue', label: '接着做', consequence: '计数清零，继续往下排。' }, { id: 'look', label: '我先看看', consequence: '停着等你。' }] });
    expect(card.workId).toBeUndefined();
    const [stop] = await events('budget_stop');
    expect(stop).toMatchObject({ actor: { kind: 'system', id: 'scheduler' }, cause: { kind: 'decision', ref: card.id }, title: '自己跑到上限，停下等人', detail: card.question });
    expect(await events('budget_stop')).toHaveLength(1);
    // The counts are read from the events. Nothing keeps one: the store has the parts it had, a task has no number but its times, and the settings are the three values.
    const store = await stored();
    expect(Object.keys(store).sort()).toEqual(['decisions', 'eventSeq', 'events', 'items', 'pending', 'results', 'since', 'verdicts']);
    expect([...new Set(store.items.flatMap(item => Object.entries(item).filter(([, value]) => typeof value === 'number').map(([key]) => key)))].sort()).toEqual(['acceptedDeliveryVersion', 'createdAt', 'updatedAt']);
    expect(Object.keys(JSON.parse(await readFile(path.join(root, 'work-projects', 'settings', (await readdir(path.join(root, 'work-projects', 'settings')))[0]), 'utf8'))).sort()).toEqual(['autoRunHours', 'autoRunLimit', 'graceMinutes']);

    expect((await person(`decisions/${card.id}/decide`, 'POST', { choice: 'continue', decidedBy: '景明' })).status).toBe(200);
    await finished([parent, ...leaves, ...beside]);
    expect(await doneIds()).toEqual([first, ...order.map(row => row.id)]);
    expect(clientSent().map(said)).toEqual(order.map(row => scheduleMessage('next', row.title)));
    expect(clientSent().map(hereItem)).toEqual(order.map(row => row.id));
    // The answer started the count again: three more were done, nothing was left to hand over, and nobody was asked twice.
    expect(await decisions()).toHaveLength(1);
    expect(await events('budget_stop')).toHaveLength(1);
    expect(personSent().map(said)).toEqual(['开始吧']);
  });

  it('does not start the count again when the person only looks, and does when they say something in the chat', async () => {
    const { behave, worker, say, person, events, decisions, until, stored, network } = fixture;
    await autoRunScene(fixture);
    await person('settings', 'PUT', { key: 'autoRunLimit', value: 2 });
    behave(worker);
    await say('开始吧');
    await until(async () => (await decisions()).length === 1, 'the scheduler to ask');
    await fixture.settled();
    const run = async () => autoRun((await stored()).events || [], network.now());
    expect(await run()).toMatchObject({ done: 2, running: true });
    // The first message came before any count was running, so it left no event: chat that touches no count writes nothing.
    expect(await events('person_spoke')).toEqual([]);

    // The person opens the board, a task, the events, and marks them all read.
    const before = (await events()).length;
    const board = (await person('items')).body as { id: string }[];
    await person(`items/${board[0].id}`);
    await person('decisions');
    const { events: listed } = (await person('events?limit=500')).body.data as { events: WorkEvent[] };
    expect((await person('events/read', 'POST', { ids: listed.map(event => event.id) })).status).toBe(200);
    expect((await events()).length).toBe(before);
    expect(await run()).toMatchObject({ done: 2, running: true });

    // A message in the Being's chat is the person looking.
    await say('我回来了，先别动');
    await fixture.settled();
    const spoke = await events('person_spoke');
    expect(spoke).toHaveLength(1);
    expect(spoke[0]).toMatchObject({ actor: { kind: 'human' }, source: 'human_confirmed', title: '人在对话里发了消息' });
    expect(spoke[0].workId).toBeUndefined();
    expect(await run()).toEqual({ done: 0, lastDone: undefined, running: false, hours: 0 });
    // Chat stays chat: that turn accounted for nothing, so nothing was handed over after it.
    expect(await events('schedule_next')).toHaveLength(1);
    // And with no count running, the next message leaves no event again.
    await say('好');
    await fixture.settled();
    expect(await events('person_spoke')).toHaveLength(1);
  });

  it('stops after autoRunHours on its own, by the clock it is given: handed over at 7 hours 59 minutes, asked at 8 hours', async () => {
    const { behave, finish, say, events, decisions, advance, until, clientSent, network } = fixture;
    const { first, order } = await autoRunScene(fixture);
    const [room, invite] = order;
    // The clock starts when the scheduler first hands a task over. The fake Being takes 7 hours 59 minutes over that one, and a minute over the next.
    const takes: Record<string, number> = { [room.id]: (7 * 60 + 59) * 60_000, [invite.id]: 60_000 };
    behave(async message => {
      const id = hereItem(message);
      if (!id) return;
      advance(takes[id] ?? 0);
      await finish(id);
    });
    const started = Date.now();
    await say('开始吧');
    await until(async () => (await decisions()).length === 1, 'the scheduler to ask');
    await fixture.settled();

    expect(await doneIds()).toEqual([first, room.id, invite.id]);
    expect(clientSent().map(said)).toEqual([scheduleMessage('next', room.title), scheduleMessage('next', invite.title)]);
    // Three done is far from the limit of ten. It is the hours that stopped it.
    expect((await decisions())[0].question).toBe('自己跑到上限了：已经自己跑了 8 小时。最后做完的是『发邀请』。接着做还是先看看？');
    const handed = await events('schedule_next'), [stop] = await events('budget_stop');
    // Every time on these events is the injected clock's.
    expect(handed[1].at - handed[0].at).toBeGreaterThanOrEqual(takes[room.id]);
    expect(handed[1].at - handed[0].at).toBeLessThan(8 * 3_600_000);
    expect(stop.at - handed[0].at).toBeGreaterThanOrEqual(8 * 3_600_000);
    expect(stop.at).toBeLessThanOrEqual(network.now());
    expect(stop.at).toBeGreaterThan(started + 8 * 3_600_000 - 1);
  });

  it('asks at scheduleMessageCap instead of only logging it: a Being that puts everything back gets autoRunLimit + 1 messages, then the person is asked', async () => {
    const { behave, command, say, person, inHand, queued, clientSent, events, decisions, until, logged } = fixture;
    await person('settings', 'PUT', { key: 'autoRunLimit', value: 1 });
    expect(scheduleMessageCap(1)).toBe(2);
    await inHand('搭报名表');
    await queued('发报名链接');
    await queued('做海报');
    behave(async message => { const id = hereItem(message); if (id) await command('end', { item_id: id, outcome: 'putback', reason: '现在做不了' }); });
    await say('开始吧');
    await until(async () => (await decisions()).length === 1, 'the scheduler to ask');
    await fixture.settled();

    // Nothing was done, so the count of done tasks never reached the limit. The cap on messages did.
    expect(await events('work_completed')).toEqual([]);
    expect(clientSent()).toHaveLength(2);
    const [card] = await decisions();
    expect(card.question).toBe('自己跑到上限了：排程已经连着递了 2 件，中间没有人说话。接着做还是先看看？');
    expect(card.options.map(option => option.label)).toEqual(['接着做', '我先看看']);
    expect(await events('budget_stop')).toMatchObject([{ cause: { kind: 'decision', ref: card.id } }]);
    expect(logged.filter(row => row.context === 'schedule').map(row => JSON.parse(row.detail).event)).toEqual(['message-sent', 'message-sent', 'budget-stop']);

    // 接着做 gives it the same number again and no more.
    await person(`decisions/${card.id}/decide`, 'POST', { choice: 'continue', decidedBy: '景明' });
    await until(async () => (await decisions()).length === 2, 'the scheduler to ask again');
    await fixture.settled();
    expect(clientSent()).toHaveLength(4);
    expect(await events('budget_stop')).toHaveLength(2);

    // 我先看看 hands nothing over.
    const second = (await decisions()).find(row => row.status === 'open' && row.id !== card.id)!;
    await person(`decisions/${second.id}/decide`, 'POST', { choice: 'look', decidedBy: '景明' });
    await new Promise(resolve => setTimeout(resolve, 30));
    await fixture.settled();
    expect(clientSent()).toHaveLength(4);
    expect(await events('schedule_next')).toHaveLength(4);
  });

  it('hands nothing over from a turn the gate stopped or sent to a person, nor from one that ended as waiting or ask', async () => {
    const { behave, command, say, inHand, queued, clientSent, events, decisions, read, sent } = fixture;
    const held = await inHand('搭报名表');
    const next = await queued('发报名链接');

    // The Being answers and accounts for nothing: stopped once, stopped twice, then a decision for the person.
    await say('开始吧');
    await fixture.settled();
    expect(clientSent().map(message => parseGateMessage(message)?.n)).toEqual([1, 2]);
    expect((await decisions()).map(row => row.question)).toEqual(['『搭报名表』还没交代去向，怎么处理？']);
    expect(await events('schedule_next')).toEqual([]);
    expect(await read(next)).toMatchObject({ label: '排队中' });

    // In hand again, and ended as waiting: the gate lets the turn end, and the scheduler stays out of it.
    await command('claim', { item_id: held, reason: '接着做' });
    behave(() => command('end', { item_id: held, outcome: 'waiting', at: Date.now() + 3_600_000, detail: '等场地回话' }));
    await say('接着做吧');
    await fixture.settled();
    expect(await read(held)).toMatchObject({ label: '等别人' });
    // Ended as ask: the same.
    const other = await inHand('做海报');
    behave(() => command('end', { item_id: other, outcome: 'ask', question: '海报用哪个尺寸？', options: [{ id: 'a3', label: 'A3', consequence: '大' }, { id: 'a4', label: 'A4', consequence: '小' }] }));
    await say('海报呢');
    await fixture.settled();
    expect(await read(other)).toMatchObject({ label: '等你' });

    expect(sent).toHaveLength(5);
    expect(await events('schedule_next')).toEqual([]);
    expect(await events('budget_stop')).toEqual([]);
    expect(await read(next)).toMatchObject({ label: '排队中' });
  });
});

describe('1.6 the task the scheduler handed over is the one in the Being\'s hands', () => {
  it('stops a turn that leaves it without an account, like one the Being claimed', async () => {
    const { behave, command, finish, say, inHand, queued, sent, events, read } = fixture;
    const first = await inHand('搭报名表');
    const next = await queued('发报名链接');
    // The Being finishes the first, takes the schedule message with a nod, and puts the task back when the gate asks.
    behave(async message => {
      const id = hereItem(message);
      if (id === first) await finish(first);
      else if (parseGateMessage(message)) await command('end', { item_id: id!, outcome: 'putback', reason: '今天做不了' });
    });
    await say('开始吧');
    await fixture.settled();

    expect(sent.map(said)).toEqual(['开始吧', scheduleMessage('next', '发报名链接'), gateMessage('发报名链接', next, 1)]);
    expect(sent.map(hereItem)).toEqual([first, next, next]);
    expect((await events()).filter(event => event.workId === next).map(event => event.type).slice(-4)).toEqual(['schedule_next', 'turn_blocked', 'gate_message_sent', 'turn_ended']);
    // Put back, with nothing else ready: it is not handed straight back.
    expect(await read(next)).toMatchObject({ label: '排队中', stateReason: '放回排队：今天做不了' });
    expect(await events('schedule_next')).toHaveLength(1);
  });

  it('插话递回: with X in hand the person says something else, the Being answers and leaves X, and the gate message that follows is still about X', async () => {
    const { behave, finish, say, inHand, queued, sent, unreachable, logged, events, command } = fixture;
    const first = await inHand('搭报名表');
    const x = await queued('发报名链接');
    // The Being finishes the first task and cannot be reached when X is handed over: X is in its hands, and it has not heard so.
    behave(async message => { if (hereItem(message) === first) { await finish(first); unreachable(true); } });
    await say('开始吧');
    await fixture.until(() => logged.some(row => row.context === 'schedule'), 'the scheduler to have tried');
    expect(logged.filter(row => row.context === 'schedule').map(row => JSON.parse(row.detail))).toEqual([{ event: 'message-not-sent', sceneId: scene.scene_id, itemId: x, rule: 0 }]);
    expect((await events('schedule_next')).map(event => event.workId)).toEqual([x]);
    expect((await command('here')).held).toMatchObject({ id: x });
    unreachable(false);

    // The person asks about something else. The Being answers and says nothing about X; when the gate asks, it does X.
    behave(async message => { if (parseGateMessage(message)) await finish(x); });
    await say('明天几点开会来着');
    await fixture.settled();
    expect(sent.map(said)).toEqual(['开始吧', '明天几点开会来着', gateMessage('发报名链接', x, 1)]);
    // What the person said went out with 我在哪 of X, and so did the gate message after it: the next message of the system is still about X.
    expect(sent.map(hereItem)).toEqual([first, x, x]);
    expect(await doneIds()).toEqual([first, x]);
    expect((await events('schedule_next')).map(event => event.workId)).toEqual([x]);
  });
});

describe('1.7 a wait for a time that has come', () => {
  const minute = 60_000;
  /** The Being ends the task in its hands as waiting for a time a minute away. */
  const waitAMinute = async (id: string) => {
    const at = Date.now() + minute;
    await fixture.command('end', { item_id: id, outcome: 'waiting', at, detail: '等场地回话' });
    return at;
  };

  it('ends the wait with an event that wakes the Being and, with its hands empty, says 到点了 in the chat with 我在哪 of that task', async () => {
    const { network, root, inHand, read, events, sent, advance, behave, worker, told, stored } = fixture;
    const id = await inHand('定场地');
    const due = await waitAMinute(id);
    expect(await read(id)).toMatchObject({ label: '等别人', waiting: { kind: 'schedule', handle: { kind: 'at', ref: String(due) } } });

    // Not yet: nothing is written and nothing is said.
    const before = (await events()).length;
    advance(minute - 1000);
    await network.wakeDue();
    expect((await events()).length).toBe(before);
    expect(sent).toEqual([]);

    behave(worker);
    advance(2000);
    await network.wakeDue();
    await fixture.settled();
    const [woke] = (await events('waiting_cleared')).filter(event => event.workId === id);
    expect(woke).toMatchObject({ actor: { kind: 'system', id: 'scheduler' }, title: '到点了：定场地', wake: { class: 'needs_you', sceneId: scene.scene_id } });
    // Its time is the injected clock's: past the time the Being named, which the machine's own clock has not reached.
    expect(woke.at).toBeGreaterThanOrEqual(due);
    expect(due).toBeGreaterThan(Date.now());
    expect(sent.map(said)).toEqual([scheduleMessage('due', '定场地')]);
    expect(said(sent[0])).toBe('【排程】到点了：『定场地』。');
    expect(hereItem(sent[0])).toBe(id);
    // The fake Being did what 我在哪 was about.
    expect(await read(id)).toMatchObject({ label: '已做完' });
    expect((await read(id)).waiting).toBeUndefined();

    // The client told the Being itself, so Portal is not asked to tell it again, and a second look finds nothing due.
    await (network as unknown as { publishWakes(runtime: object): Promise<void> }).publishWakes({ directory: root, pid: 7, endpoint });
    expect(told.filter(row => row.event?.workId === id && row.event.type === 'waiting_cleared')).toEqual([]);
    const after = (await stored()).eventSeq;
    await network.wakeDue();
    expect((await stored()).eventSeq).toBe(after);
    expect(sent).toHaveLength(1);
  });

  it('says nothing while another task is in the Being\'s hands: the event is recorded, and the scheduler puts that task first once the other is accounted for', async () => {
    const { network, inHand, queued, read, events, sent, clientSent, advance, behave, worker, say, command } = fixture;
    const waited = await inHand('定场地');
    await waitAMinute(waited);
    const held = await inHand('搭报名表');
    // Ready too, and with the highest priority there is.
    const urgent = await queued('发报名链接', { priority: 'urgent' });

    advance(minute + 1000);
    await network.wakeDue();
    expect((await events('waiting_cleared')).filter(event => event.workId === waited)).toMatchObject([{ title: '到点了：定场地', wake: { class: 'needs_you' } }]);
    expect(await read(waited)).toMatchObject({ label: '排队中', nextActor: 'being' });
    expect((await read(waited)).waiting).toBeUndefined();
    expect(sent).toEqual([]);
    // What the Being has in its hands is still the other task.
    expect((await command('here')).held).toMatchObject({ id: held });

    behave(worker);
    await say('接着做');
    await finished([held, waited, urgent]);
    expect(await doneIds()).toEqual([held, waited, urgent]);
    expect((await events('schedule_next')).map(event => [event.workId, event.rule, event.detail])).toEqual([[waited, 1, '排序第 1 条：有人在等'], [urgent, 0, '只有这一件能开工']]);
    expect(clientSent().map(said)).toEqual([scheduleMessage('next', '定场地'), scheduleMessage('next', '发报名链接')]);
  });

  it('is read from the store: a wait that ran out while the client was closed ends at the first look after it starts again', async () => {
    const { inHand, root, sent } = fixture;
    const id = await inHand('定场地');
    await waitAMinute(id);
    // The client that starts a day later knows nothing but the files.
    const restarted = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }));
    restarted.now = () => Date.now() + 24 * 60 * minute;
    const heard: string[] = [];
    restarted.chat = (to, sceneId) => ({ spent: () => false, send: async message => { heard.push(`${to} ${sceneId} ${message}`); return true; } });
    await restarted.wakeDue();
    expect(heard).toEqual([`${endpoint} ${scene.scene_id} ${scheduleMessage('due', '定场地')}`]);
    const { items } = restarted as unknown as { items: WorkItems };
    const data = await items.read(endpoint);
    expect(data.items.find(item => item.id === id)!.waiting).toBeUndefined();
    expect(data.events!.at(-1)).toMatchObject({ type: 'waiting_cleared', workId: id, title: '到点了：定场地' });
    // The client that was running before did nothing meanwhile.
    expect(sent).toEqual([]);
  });
});
