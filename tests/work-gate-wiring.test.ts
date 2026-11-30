import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { parseConnection } from '../desktop/main/chat/connection';
import { ChatProxy, type TurnGate } from '../desktop/main/chat/proxy';
import { gateBlockLimit, turnGate } from '../desktop/main/portal/work-gate';
import type { WorkItems } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import type { SceneTask } from '../desktop/shared/types';
import { workItemState, type WorkEvent, type WorkItem, type WorkVerdict } from '../desktop/shared/work';
import { gateMessage, gateMessageCap, parseGateMessage } from '../desktop/shared/work-gate-message';
import { stripWorkHere } from '../desktop/shared/work-here-block';

// S1b: the turn-end gate on real turns. The chat proxy tells the task service when a turn of the main conversation has
// ended; the task service judges it, and a turn that left a task without an account gets a gate message in the same chat.
// The Being here is a stub upstream: every chat send it takes is one turn, and the test says what it does in that turn.

const connection = parseConnection('https://fixture.test/alice/?token=fixture');
const { endpoint } = connection;
const scene = { scene_id: 'desktop-main', scene_meta: { client: 'portal-desktop/test', scene_label: '桌面·测试' } };
const title = '做活动报名页';
const fields = { title, description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '报名页能打开' };
const encoder = new TextEncoder();

const roots: string[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 })));
});

/** What the stub Being does in one turn before its stream ends, or the response it gives instead of a turn. */
type Turn = (() => unknown) | Response;
/** A turn that stays open until the test lets it go. */
function hold() {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  return { turn: () => held, release };
}

async function service(options: { turnGate?: (network: WorkNetwork) => TurnGate | undefined } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-gate-wiring-'));
  roots.push(root);
  /** What Portal was asked to tell the Being. */
  const told: { scene_id: string; event?: { type: string; workId?: string } }[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
    if (!String(url).endsWith('/api/subagent/results')) throw new Error(`unexpected Portal request: ${url}`);
    told.push(JSON.parse(String(init?.body)));
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  network.sceneIds = () => [scene.scene_id];
  closers.push(() => network.bridge?.close());
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', events: true }));
  const { items } = network as unknown as { items: WorkItems };

  // Every turn the stub Being ran to its end is judged once. `settled` waits until none is left.
  let turns = 0, judged = 0;
  const afterTurn = network.afterTurn.bind(network);
  network.afterTurn = async (...args) => { try { return await afterTurn(...args); } finally { judged++; } };
  const settled = () => vi.waitFor(() => { if (judged !== turns) throw new Error(`${judged} of ${turns} turns judged`); });

  /** The chat sends the Being received, in order, and what it does in each of the turns to come. Without a script it just talks. */
  const sent: { message: string; scene_id: string; scene_meta: unknown }[] = [];
  const script: Turn[] = [];
  const upstream = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init!.body)));
    const next = script.shift();
    if (next instanceof Response) return next;
    turns++;
    const reply = `第 ${sent.length} 轮的回复`;
    return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
      controller.enqueue(encoder.encode(`event: content_block_delta\ndata: ${JSON.stringify({ delta: { text: reply } })}\n\n`));
      // Heart answers the send before the Being does anything in the turn.
      await new Promise(resolve => setTimeout(resolve));
      await next?.();
      controller.enqueue(encoder.encode('event: message_stop\ndata: {}\n\n'));
      controller.close();
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const reported: unknown[] = [];
  const proxy = new ChatProxy(() => connection, upstream as typeof fetch, scene, undefined, true,
    () => options.turnGate ? options.turnGate(network) : network, error => { reported.push(error); });

  /** The page sends what the person typed, in this scene. */
  const open = (message: string) => proxy.handle(new Request('beings://chat/api/chat/stream', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Portal-Scene-Id': scene.scene_id }, body: JSON.stringify({ message }) }));
  /** And reads the reply to its end. */
  const say = async (message: string) => {
    const response = await open(message);
    return { status: response.status, type: response.headers.get('content-type'), bytes: new Uint8Array(await response.arrayBuffer()) };
  };

  const send = async (route: string, method: string, body: unknown, asBeing: boolean) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(asBeing ? { 'X-Work-Actor': 'being', 'X-Work-Scene': scene.scene_id } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const person = (route: string, method = 'GET', body?: unknown) => send(route, method, body, false);
  const being = (route: string, method = 'GET', body?: unknown) => send(route, method, body, true);
  /** The Being's command channel. */
  const command = async (verb: string, input: object) => JSON.parse(await network.context(`${verb} ${JSON.stringify(input)}`, undefined, scene.scene_id));
  const events = async (workId?: string) => (await person(`events?limit=500${workId ? `&workId=${workId}` : ''}`)).body.data.events as WorkEvent[];
  const types = async (workId?: string) => (await events(workId)).map(event => event.type);
  const decisions = async () => (await person('decisions')).body.data as { id: string; workId: string; status: string; createdBy: string }[];
  const read = async (id: string) => (await person(`items/${id}`)).body;
  const task = async (name = title) => (await person('items', 'POST', { ...fields, title: name })).body.id as string;
  /** A task in the Being's hands: it claimed it and has not said where it goes. */
  const claimed = async (name = title) => {
    const id = await task(name);
    await command('claim', { item_id: id, reason: '这件归我跟' });
    return id;
  };
  const putback = (id: string) => () => command('end', { item_id: id, outcome: 'putback', reason: '先做更急的' });
  return { network, items, proxy, upstream, sent, script, reported, told, settled, judgedTurns: () => judged, open, say, person, being, command, events, types, decisions, read, task, claimed, putback };
}

describe('the gate message', () => {
  it('names the task, its ID and which reminder this is, and is read back from what Heart keeps', () => {
    const text = gateMessage(title, 'work_1f0e8c2a-0000-4000-8000-000000000001', 2);
    expect(text).toBe('【回合结束闸】你手上有「做活动报名页」（work_1f0e8c2a-0000-4000-8000-000000000001）在进行，这一轮还没交代去向。请用 @task end 交代：done 做完（附可复查证据）/ waiting 在等（附执行编号、决定编号或时间）/ ask 要问（附问题和至少两个选项）/ drop 放回（附理由）。这是第 2 次提醒，再没有交代会转成决定卡交给人。');
    expect(parseGateMessage(text)).toEqual({ title, itemId: 'work_1f0e8c2a-0000-4000-8000-000000000001', n: 2 });
    // The scene notice the proxy may put in front of a send does not hide it.
    expect(parseGateMessage(`【客户端场景与 Portal：桌面·测试；场景 ID：desktop-main；本机 Portal：未确认；状态：未确认本机场景对应的实例】\n\n${text}`)).toMatchObject({ n: 2 });
    expect(parseGateMessage(gateMessage('引号「里」的标题', 'work_a', 1))).toEqual({ title: '引号「里」的标题', itemId: 'work_a', n: 1 });
    // What a person typed is not one, even when it talks about the gate.
    for (const said of ['你好', '回合结束闸是什么？', '【回合结束闸】这个提示是什么意思', `帮我看看这句：${text}`]) expect(parseGateMessage(said)).toBeUndefined();
  });
});

describe('turnGate counts the blocks since the person last spoke', () => {
  const item: WorkItem = { id: 'work_a', title, description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '',
    createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], owner: { kind: 'being', since: 1 } };
  const stream = (...rows: WorkEvent['type'][]): WorkEvent[] => rows.map((type, index) => ({ seq: index + 1, id: `event_${index + 1}`, at: index + 1,
    type, actor: { kind: 'being' }, source: 'self_report', title: type, workId: 'work_a', ...(type === 'owner_changed' ? { owner: { kind: 'being' as const } } : {}) }));
  const gate = (events: WorkEvent[], blocksSince?: number) => turnGate({ items: [item], events, turnStartSeq: 0, blocksSince, being: {} });

  it('leaves out the blocks from before that message, so the count starts again when the person speaks', () => {
    const twice = stream('owner_changed', 'turn_blocked', 'turn_blocked');
    expect(gate(twice).verdict).toBe('escalate');
    expect(gate(twice, 0).verdict).toBe('escalate');
    expect(gate(twice, 1).verdict).toBe('escalate');
    // The person spoke after the first block, then after both.
    expect(gate(twice, 2)).toMatchObject({ verdict: 'block', itemId: 'work_a', blocksSoFar: 1 });
    expect(gate(twice, 3)).toMatchObject({ verdict: 'block', itemId: 'work_a', blocksSoFar: 0 });
    // An account starts it again too, as before.
    expect(gate(stream('owner_changed', 'turn_blocked', 'turn_blocked', 'turn_ended', 'owner_changed', 'turn_blocked'), 0)).toMatchObject({ verdict: 'block', blocksSoFar: 1 });
  });
});

describe('a turn of the main conversation', () => {
  it('1. stays chat when the Being has no task in its hands: one request, no gate message, nothing recorded', async () => {
    const { say, sent, settled, types, decisions, task, reported } = await service();
    expect((await say('今天天气怎么样')).status).toBe(200);
    await settled();
    // A task exists now, but nobody put it in the Being's hands.
    const id = await task();
    await say('随便聊聊');
    await settled();
    expect(sent.map(row => parseGateMessage(row.message))).toEqual([undefined, undefined]);
    expect(await types(id)).toEqual(['work_created']);
    expect(await decisions()).toEqual([]);
    expect(reported).toEqual([]);
  });

  it('2. sends nothing when the task was accounted for in this turn', async () => {
    const { say, sent, script, settled, types, claimed, putback } = await service();
    const id = await claimed();
    script.push(putback(id));
    await say('先放一放这件事');
    await settled();
    expect(sent).toHaveLength(1);
    expect(await types(id)).toEqual(['work_created', 'owner_changed', 'turn_ended']);
  });

  it('3. sends exactly one gate message into the same scene when the turn left the task without an account, and records the block', async () => {
    const { say, sent, script, settled, events, claimed, putback } = await service();
    const id = await claimed();
    // The turn of the gate message stays open, so what one block does can be read before anything follows it.
    const second = hold();
    script.push(() => {}, async () => { await second.turn(); await putback(id)(); });
    await say('报名页做得怎么样了');
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await vi.waitFor(async () => expect((await events(id)).map(event => event.type)).toEqual(['work_created', 'owner_changed', 'turn_blocked', 'gate_message_sent']));

    expect(sent[0].message).toContain('报名页做得怎么样了');
    // S3: a gate message comes with 我在哪 of the task it is about, like every message to the Being; what follows the block is the gate message.
    expect(sent[1].message.startsWith(`【我在哪】\n目标：「${title}」（${id}）`)).toBe(true);
    expect(stripWorkHere(sent[1].message)).toBe(gateMessage(title, id, 1));
    expect(sent[1].message).toContain(title);
    expect(sent[1].message).toContain(id);
    expect(sent[1].message).toContain('这是第 1 次提醒');
    // The same scene identity as the person's message, taken from the main process and not from the sender.
    expect({ scene_id: sent[1].scene_id, scene_meta: sent[1].scene_meta }).toEqual({ scene_id: sent[0].scene_id, scene_meta: sent[0].scene_meta });
    expect(sent[1]).toMatchObject(scene);
    // The scene notice went out with the person's message, on the same path; the gate message did not need it again.
    expect(sent[0].message).toMatch(/^【客户端场景与 Portal：桌面·测试；场景 ID：desktop-main；/);

    const [blocked, message] = (await events(id)).slice(-2);
    expect(blocked).toMatchObject({ type: 'turn_blocked', workId: id, actor: { kind: 'system' }, title: `没交代被拦：${title}` });
    expect(message).toMatchObject({ type: 'gate_message_sent', workId: id, actor: { kind: 'system', id: 'turn-gate', display: '系统' }, title: `提醒过 Being（第 1 次）：${title}`, detail: stripWorkHere(sent[1].message) });

    // The Being gives the account in that turn, and nothing more is sent.
    second.release();
    await settled();
    expect(sent).toHaveLength(2);
    expect((await events(id)).map(event => event.type).slice(-3)).toEqual(['turn_blocked', 'gate_message_sent', 'turn_ended']);
  });

  it('4. sends a second gate message, then opens a decision for the person and sends no third: 1 + 2 requests', async () => {
    const { say, sent, upstream, settled, events, types, decisions, read, claimed, reported } = await service();
    const id = await claimed();
    await say('报名页做得怎么样了');
    await settled();

    expect(upstream).toHaveBeenCalledTimes(1 + 2);
    expect(sent.slice(1).map(row => stripWorkHere(row.message))).toEqual([gateMessage(title, id, 1), gateMessage(title, id, 2)]);
    expect(await types(id)).toEqual(['work_created', 'owner_changed', 'turn_blocked', 'gate_message_sent', 'turn_blocked', 'gate_message_sent', 'decision_opened', 'turn_ended']);
    const open = await decisions();
    expect(open).toMatchObject([{ workId: id, status: 'open', createdBy: '回合结束闸', question: `『${title}』还没交代去向，怎么处理？` }]);
    // 人 · 受阻 next to the owner, who has not changed.
    expect(await read(id)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '等你决定：人 · 受阻：连续两轮没交代去向', owner: { kind: 'being' },
      waiting: { kind: 'human_decision', detail: '人 · 受阻：连续两轮没交代去向', handle: { kind: 'decision', ref: open[0].id } } });
    expect((await events(id)).at(-1)).toMatchObject({ type: 'turn_ended', actor: { kind: 'system' }, outcome: 'ask', handle: { kind: 'decision', ref: open[0].id } });
    expect(reported).toEqual([]);
  });

  it('5. stops when the turn of the gate message gave the account, and counts from zero the next time', async () => {
    const { say, sent, script, settled, types, decisions, command, claimed, putback, person } = await service();
    const id = await claimed();
    script.push(() => {}, putback(id));
    await say('报名页做得怎么样了');
    await settled();
    expect(sent).toHaveLength(2);
    expect(await types(id)).toEqual(['work_created', 'owner_changed', 'turn_blocked', 'gate_message_sent', 'turn_ended']);
    expect(await decisions()).toEqual([]);

    // Picked up again: the block from before the account is not counted.
    await command('claim', { item_id: id, reason: '现在接着做' });
    const latest = (await person('events?limit=1')).body.data.latest as number;
    expect(await command('gate', { turn_start_seq: latest })).toMatchObject({ verdict: 'block', itemId: id, blocksSoFar: 0 });
    script.push(() => {}, putback(id));
    await say('接着做吧');
    await settled();
    expect(sent).toHaveLength(4);
    expect(stripWorkHere(sent[3].message)).toBe(gateMessage(title, id, 1));
    expect(await decisions()).toEqual([]);
  });

  it('6. starts the count again when the person says something in between', async () => {
    const { say, sent, script, settled, types, decisions, claimed } = await service();
    const id = await claimed();
    // The Being is still in the turn of the first gate message when the person speaks again.
    const first = hold();
    script.push(() => {}, first.turn);
    await say('报名页做得怎么样了');
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(stripWorkHere(sent[1].message)).toBe(gateMessage(title, id, 1));

    await say('对了，周五前要上线');
    await vi.waitFor(() => expect(sent).toHaveLength(5));
    first.release();
    await settled();

    // After the person's second message: a first reminder again, a second, and then the decision. Not one message more.
    expect(sent.map(row => parseGateMessage(row.message)?.n)).toEqual([undefined, 1, undefined, 1, 2]);
    expect(sent[2].message).toContain('对了，周五前要上线');
    expect((await types(id)).filter(type => type === 'turn_blocked')).toHaveLength(3);
    expect(await decisions()).toHaveLength(1);
  });

  it('7. does not judge a turn that did not end: an upstream error, a cancelled stream, a broken stream, or a message that was only queued', async () => {
    const { say, open, sent, script, judgedTurns, types, claimed, reported } = await service();
    const id = await claimed();
    const quiet = () => new Promise(resolve => setTimeout(resolve, 50));

    script.push(Response.json({ error: 'upstream is down' }, { status: 500 }));
    expect((await say('在吗')).status).toBe(500);
    // Heart answers 202 when it queued the message into a turn that is already running. No turn ended.
    script.push(Response.json({ queued: true }, { status: 202 }));
    expect((await say('再补一句')).status).toBe(202);

    script.push(hold().turn);
    const cancelled = (await open('算了')).body!.getReader();
    expect(new TextDecoder().decode((await cancelled.read()).value)).toContain('content_block_delta');
    await cancelled.cancel();

    script.push(() => { throw new Error('连接断了'); });
    const broken = await open('还在吗');
    await expect(broken.text()).rejects.toThrow('连接断了');

    await quiet();
    expect(judgedTurns()).toBe(0);
    expect(sent).toHaveLength(4);
    expect(sent.map(row => parseGateMessage(row.message))).toEqual([undefined, undefined, undefined, undefined]);
    expect(await types(id)).toEqual(['work_created', 'owner_changed']);
    expect(reported).toEqual([]);
  });

  it('8. does not judge a native task that is continued: that turn is not one of the main conversation', async () => {
    const { network, items, upstream, judgedTurns, types, claimed } = await service();
    const id = await claimed();
    const session: SceneTask = { id: 'agent_codex_session', nativeId: 'session', executor: 'codex', sceneId: scene.scene_id, createdAt: 1, status: 'done', brief: '改报名页' };
    const continued = vi.fn(async () => {});
    network.bridge = new AgentBridge([{
      id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
      list: async () => ({ tasks: [session], projects: [] }), read: async () => ({ taskId: session.id, steps: [] }),
      start: async () => 'session', send: continued, cancel: async () => {}, close: () => {},
    }]);
    await items.rememberNative(endpoint, session.id);
    const response = await network.handle(new Request(`beings://desktop/api/subagent/tasks/${session.id}/messages`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '接着把表单做完' }) }));
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: { task_id: session.id } });
    expect(continued).toHaveBeenCalledExactlyOnceWith('session', '接着把表单做完');

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(judgedTurns()).toBe(0);
    expect(upstream).not.toHaveBeenCalled();
    // The task in the Being's hands would have been blocked, had this turn been judged.
    expect(await types(id)).toEqual(['work_created', 'owner_changed']);
  });

  it.each<[string, TurnGate]>([
    ['afterTurn throws', { turnStart: async () => 0, afterTurn: () => { throw new Error('闸坏了'); }, workHere: async () => undefined }],
    ['afterTurn rejects', { turnStart: async () => 0, afterTurn: async () => { throw new Error('闸坏了'); }, workHere: async () => undefined }],
    ['turnStart throws', { turnStart: () => { throw new Error('闸坏了'); }, afterTurn: async () => {}, workHere: async () => undefined }],
    ['turnStart rejects', { turnStart: async () => { throw new Error('闸坏了'); }, afterTurn: async () => {}, workHere: async () => undefined }],
  ])('9. gives the page the same bytes as without a gate when %s, and only reports the failure', async (_case, gate) => {
    const plain = await service({ turnGate: () => undefined });
    const expected = await plain.say('你好');
    expect(new TextDecoder().decode(expected.bytes)).toBe('event: content_block_delta\ndata: {"delta":{"text":"第 1 轮的回复"}}\n\nevent: message_stop\ndata: {}\n\n');

    const { say, reported, upstream } = await service({ turnGate: () => gate });
    const got = await say('你好');
    expect(got).toEqual(expected);
    await vi.waitFor(() => expect(reported).toHaveLength(1));
    expect(reported[0]).toMatchObject({ message: '闸坏了' });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('9. gives the page the same bytes when the task store fails while the block is recorded, and sends no gate message', async () => {
    const expected = await (await service({ turnGate: () => undefined })).say('你好');
    const { say, items, reported, sent, claimed } = await service();
    await claimed();
    vi.spyOn(items, 'recordGateBlock').mockRejectedValue(new Error('磁盘满了'));
    expect(await say('你好')).toEqual(expected);
    await vi.waitFor(() => expect(reported).toHaveLength(1));
    expect(reported[0]).toMatchObject({ message: '磁盘满了' });
    expect(sent).toHaveLength(1);
  });
});

describe('the limit on gate messages', () => {
  it('is one constant, and the proxy never sends more than that after one message from the person, whatever the gate asks for', async () => {
    expect(gateMessageCap).toBe(2);
    expect(gateBlockLimit).toBe(2);
    // A gate that asks for a message after every turn, forever.
    const answers: boolean[] = [];
    const greedy: TurnGate = { turnStart: async () => 0, afterTurn: async (_endpoint, _scene, _start, { send }) => { answers.push(await send(gateMessage(title, 'work_a', answers.length + 1))); }, workHere: async () => undefined };
    const { say, sent, upstream, reported } = await service({ turnGate: () => greedy });

    await say('第一句');
    await vi.waitFor(() => expect(answers).toHaveLength(1 + gateMessageCap));
    expect(answers).toEqual([true, true, false]);
    expect(upstream).toHaveBeenCalledTimes(1 + gateMessageCap);

    // The person speaks again: the same allowance again, and not one more.
    await say('第二句');
    await vi.waitFor(() => expect(answers).toHaveLength(2 * (1 + gateMessageCap)));
    expect(answers).toEqual([true, true, false, true, true, false]);
    expect(upstream).toHaveBeenCalledTimes(2 * (1 + gateMessageCap));
    expect(sent.map(row => !!parseGateMessage(row.message))).toEqual([false, true, true, false, true, true]);
    expect(reported).toEqual([]);
  });

  it('holds when the Being accounts for one task per turn and has another in its hands each time, and the task left open goes to the person', async () => {
    const { say, sent, script, settled, types, decisions, claimed, putback, read } = await service();
    const a = await claimed('做活动报名页'), b = await claimed('整理活动照片'), c = await claimed('订会议室');
    // The task that came into its hands last is asked about first.
    script.push(() => {}, putback(c), putback(b));
    await say('这几件事怎么样了');
    await settled();

    expect(sent).toHaveLength(1 + gateMessageCap);
    expect(sent.slice(1).map(row => stripWorkHere(row.message))).toEqual([gateMessage('订会议室', c, 1), gateMessage('整理活动照片', b, 1)]);
    // The third task was found without an account with no message left to send. No third message went out: the person
    // is asked to decide, with the same card and the same events as after two blocks of one task.
    expect((await types(a)).slice(2)).toEqual(['decision_opened', 'turn_ended']);
    expect(await decisions()).toMatchObject([{ workId: a, status: 'open', createdBy: '回合结束闸', question: '『做活动报名页』还没交代去向，怎么处理？' }]);
    expect(await read(a)).toMatchObject({ uiState: 'waiting_you', nextActor: 'you', stateReason: '等你决定：人 · 受阻：连续两轮没交代去向', lastEnd: { outcome: 'ask' } });
    for (const id of [b, c]) expect(await types(id)).not.toContain('decision_opened');
  });

  it('counts the blocks of a task since the person spoke, not the messages of the chat', async () => {
    const { network, items, person, claimed, decisions } = await service();
    const id = await claimed();
    const latest = async () => (await person('events?limit=1')).body.data.latest as number;
    const messages: string[] = [];
    const send = async (message: string) => { messages.push(message); return true; };
    const spent = () => false;
    const since = await latest();
    await network.afterTurn(endpoint, scene.scene_id, since, { since, send, spent });
    await network.afterTurn(endpoint, scene.scene_id, since, { since, send, spent });
    expect(messages).toEqual([gateMessage(title, id, 1), gateMessage(title, id, 2)]);

    // The person speaks: the two blocks are behind that message, so this is a first reminder again.
    const spoke = await latest();
    await network.afterTurn(endpoint, scene.scene_id, spoke, { since: spoke, send, spent });
    expect(messages.at(-1)).toBe(gateMessage(title, id, 1));
    expect(await decisions()).toEqual([]);

    // Had the person not spoken, the same turn would have gone to a person, with no message.
    await items.recordGateBlock(endpoint, id);
    await network.afterTurn(endpoint, scene.scene_id, spoke, { since: spoke, send, spent });
    expect(messages).toHaveLength(3);
    expect(await decisions()).toMatchObject([{ workId: id, status: 'open', createdBy: '回合结束闸' }]);
  });

  it('records the block and no sent message when the Being did not take the gate message', async () => {
    const { say, sent, script, settled, types, claimed } = await service();
    const id = await claimed();
    script.push(() => {}, Response.json({ error: 'upstream is down' }, { status: 500 }));
    await say('报名页做得怎么样了');
    await settled();
    expect(sent).toHaveLength(2);
    expect(await types(id)).toEqual(['work_created', 'owner_changed', 'turn_blocked']);
  });
});

describe('what S1 left open', () => {
  const judged = async ({ being, person, command, task }: Awaited<ReturnType<typeof service>>, owner?: object) => {
    const id = await task();
    const criterionId: string = (await read(person, id)).criteria[0].id;
    if (owner) expect((await person(`items/${id}/owner`, 'POST', owner)).status).toBe(200);
    else await command('claim', { item_id: id, reason: '这件归我跟' });
    expect((await being(`items/${id}/deliveries`, 'POST', { summary: '报名页做好了' })).status).toBe(201);
    return { id, criterionId };
  };
  const read = async (person: Awaited<ReturnType<typeof service>>['person'], id: string) => (await person(`items/${id}`)).body;

  it('a. refuses a Being that records its own verdict as confirmed by a person', async () => {
    const context = await service();
    const { being, person, items } = context;
    const { id, criterionId } = await judged(context);
    const verdict = { criterionId, result: 'pass', evidence: '我看过了，没问题', source: 'human_confirmed' };

    expect(await being(`items/${id}/verdicts`, 'POST', verdict)).toEqual({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary',
      message: '人确认只能由人记录。你自己的判定用 verified，证据里写出可以复查的东西；要人确认，就请人来看（@task end 的 waiting 带 human_check:true）。' } } });
    await expect(items.addVerdict(endpoint, id, { ...verdict, result: 'pass', source: 'human_confirmed', judgedBy: 'being', actor: { kind: 'being' } })).rejects.toMatchObject({ code: 'forbidden_boundary', status: 403 });
    // Nothing was recorded, so the done gate still has no pass to rest on.
    expect((await read(person, id)).verdictSummary).toMatchObject({ pass: 0, pending: 1 });
    expect((await being(`items/${id}/end`, 'POST', { outcome: 'done' })).status).toBe(409);
    expect((await context.types(id)).includes('verdict_recorded')).toBe(false);

    // Its own judgement under its own name still goes through, and so does the person's confirmation.
    expect((await being(`items/${id}/verdicts`, 'POST', { ...verdict, source: 'verified' })).status).toBe(201);
    expect((await being(`items/${id}/verdicts`, 'POST', { ...verdict, source: 'self_report' })).status).toBe(201);
    expect((await person(`items/${id}/verdicts`, 'POST', verdict)).status).toBe(201);
    expect((await being(`items/${id}/end`, 'POST', { outcome: 'done' })).status).toBe(200);
  });

  it('b. wakes the Being when a person opens a task again, the way a returned check does', async () => {
    const context = await service();
    const { being, person, events, told } = context;
    const { id, criterionId } = await judged(context);
    expect((await being(`items/${id}/verdicts`, 'POST', { criterionId, result: 'pass', evidence: 'npx vitest run tests/signup.test.ts，exit 0', source: 'verified' })).status).toBe(201);
    expect((await being(`items/${id}/end`, 'POST', { outcome: 'done', reason: '报名页通了' })).status).toBe(200);
    expect(told).toEqual([]);

    expect((await person(`items/${id}/reopen`, 'POST', { reason: '安卓上日期选择器点不开' })).status).toBe(200);
    const reopened = (await events(id)).at(-1)!;
    // The report goes to the chat the Being worked on this task in.
    expect(reopened).toMatchObject({ type: 'work_reopened', actor: { kind: 'human' }, wake: { class: 'needs_you', sceneId: scene.scene_id } });
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(told[0]).toMatchObject({ scene_id: scene.scene_id, event_id: reopened.id, event: { type: 'work_reopened', workId: id, seq: reopened.seq, actor: { kind: 'human' } } });
    await vi.waitFor(async () => expect((await events(id)).at(-1)!.wake).toMatchObject({ class: 'needs_you', at: expect.any(Number) }));

    // The check a person returns, for comparison: the same class, the same chat.
    expect((await person(`items/${id}/verdicts`, 'POST', { criterionId, result: 'return', evidence: '安卓上点不开', source: 'human_confirmed' })).status).toBe(201);
    expect((await events(id)).at(-1)).toMatchObject({ type: 'verdict_recorded', wake: { class: 'needs_you', sceneId: scene.scene_id } });
    // A Being cannot reopen, so nothing of its own wakes it here.
    expect((await being(`items/${id}/reopen`, 'POST', {})).status).toBe(403);
    await vi.waitFor(() => expect(told).toHaveLength(2));
  });

  it('c. says whose move a fully passed task is: the person confirms their own, a Being accounts for its own', async () => {
    const context = await service();
    const { being, person } = context;
    const { id, criterionId } = await judged(context, { kind: 'being', id: 't_judy', display: 'Judy', reason: '报名页归 Judy 跟' });
    expect((await being(`items/${id}/verdicts`, 'POST', { criterionId, result: 'pass', evidence: 'npx vitest run tests/signup.test.ts，exit 0', source: 'verified' })).status).toBe(201);
    // 在做, and the Being's move: nothing here waits for the person.
    expect(await read(person, id)).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'being', stateReason: '全部检查已通过，等 Judy 交代做完' });
    // The Being reads the same sentence on its board.
    expect((await context.command('board', { view: 'mine' })).items[0]).toMatchObject({ id, resume: { pickUp: '全部检查已通过，等 Judy 交代做完' } });
    expect((await person(`items/${id}/owner`, 'POST', { kind: 'human', display: '泽平', reason: '我自己收尾' })).status).toBe(200);
    expect(await read(person, id)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '全部检查已通过，等你确认完成' });

    // On the function that derives it: every owner but a Being keeps the sentence, and a Being's never says 等你.
    const item: WorkItem = { id: 'work_a', title, description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1,
      runIds: [], artifacts: [], notes: [], criteria: [{ id: 'crit_a', text: '报名页能打开', addedAt: 1, addedBy: 'human' }], latestDelivery: { version: 1, at: 2 } };
    const verdicts: WorkVerdict[] = [{ id: 'verdict_a', criterionId: 'crit_a', deliveryVersion: 1, result: 'pass', evidence: 'exit 0', judgedAt: 3, judgedBy: 'being', source: 'verified' }];
    const reason = (owner?: WorkItem['owner']) => workItemState({ ...item, owner }, { verdicts }).stateReason;
    for (const owner of [undefined, { kind: 'unclaimed', since: 1 }, { kind: 'human', display: '泽平', since: 1 }] as const)
      expect(reason(owner)).toBe('全部检查已通过，等你确认完成');
    expect(reason({ kind: 'being', id: 't_judy', display: 'Judy', since: 1 })).toBe('全部检查已通过，等 Judy 交代做完');
    expect(reason({ kind: 'being', id: 't_judy', since: 1 })).toBe('全部检查已通过，等 t_judy 交代做完');
    expect(reason({ kind: 'being', since: 1 })).toBe('全部检查已通过，等 Being 交代做完');
    for (const owner of [{ kind: 'being', display: 'Judy', since: 1 }, { kind: 'being', since: 1 }] as const) expect(reason(owner)).not.toContain('等你');
  });
});
