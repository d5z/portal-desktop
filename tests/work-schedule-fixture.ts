import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseConnection } from '../desktop/main/chat/connection';
import { ChatProxy } from '../desktop/main/chat/proxy';
import type { WorkItems } from '../desktop/main/portal/work-items';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { stripScenePortalNotice } from '../desktop/shared/scene-portal-context';
import type { WorkDecision, WorkEvent, WorkItemView } from '../desktop/shared/work';
import { isClientMessage } from '../desktop/shared/work-schedule-message';

// S3: the scheduler on real turns. The task service writes to a store in a temporary directory, the chat proxy stands
// in front of a fake Being, and the two are wired the way the bootstrap wires them. Every chat send the fake Being
// takes is one turn. This file has no test runner in it: the tests use it, and so does scripts/work-schedule-demo.mjs.

export const connection = parseConnection('https://fixture.test/alice/?token=fixture');
export const { endpoint } = connection;
export const scene = { scene_id: 'desktop-main', scene_meta: { client: 'portal-desktop/test', scene_label: '桌面·测试' } };
const encoder = new TextEncoder();

/** The task 我在哪 in front of a message is about, or nothing when the message carries none. */
export const hereItem = (message: string) => /^【我在哪】\n目标：「.*」（(work_[0-9a-f-]+)）/.exec(stripScenePortalNotice(message))?.[1];

export async function scheduleFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-schedule-'));
  /** What Portal was asked to tell the Being. */
  const told: { event?: { type: string; workId?: string } }[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
    if (!String(url).endsWith('/api/subagent/results')) throw new Error(`unexpected Portal request: ${url}`);
    told.push(JSON.parse(String(init?.body)));
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  network.sceneIds = () => [scene.scene_id];
  const logged: { context: string; detail: string }[] = [];
  network.log = (context, detail) => { logged.push({ context, detail }); };
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', events: true }));
  const { items } = network as unknown as { items: WorkItems };
  /** The clock the scheduler reads runs this far ahead of the machine's. */
  let ahead = 0;
  network.now = () => Date.now() + ahead;

  // Every turn the fake Being ran to its end is judged once. `settled` waits until none is left.
  let turns = 0, judged = 0;
  const afterTurn = network.afterTurn.bind(network);
  network.afterTurn = async (...args) => { try { return await afterTurn(...args); } finally { judged++; } };
  const until = async (met: () => boolean | Promise<boolean>, what: string) => {
    for (let waited = 0; !(await met()); waited += 2) {
      if (waited > 5000) throw new Error(`still waiting for ${what}`);
      await new Promise(resolve => setTimeout(resolve, 2));
    }
  };
  const settled = () => until(() => judged === turns, 'every turn to be judged');

  /** The chat sends the fake Being received, in order, and what it does in a turn before its stream ends. Until told otherwise it just answers. */
  const sent: string[] = [];
  let act: (message: string) => unknown = () => {};
  /** While set, the Being cannot be reached: a send is answered 503 and is no turn. */
  let offline = false;
  const upstream = async (_url: string | URL | Request, init?: RequestInit) => {
    if (offline) return new Response('unavailable', { status: 503 });
    const { message } = JSON.parse(String(init!.body)) as { message: string };
    sent.push(message);
    turns++;
    return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
      controller.enqueue(encoder.encode('event: content_block_delta\ndata: {"delta":{"text":"好"}}\n\n'));
      // Heart answers the send before the Being does anything in the turn.
      await new Promise(resolve => setTimeout(resolve));
      await act(message);
      controller.enqueue(encoder.encode('event: message_stop\ndata: {}\n\n'));
      controller.close();
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const reported: unknown[] = [];
  const proxy = new ChatProxy(() => connection, upstream as typeof fetch, scene, undefined, false, () => network, error => { reported.push(error); });
  // As in the bootstrap: what the scheduler says outside a turn goes out through the proxy's own chat send.
  network.chat = (to, sceneId, person) => proxy.clientChat(to, sceneId, person);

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
  /** A person at the desktop, and the Being, on the task routes. */
  const person = (route: string, method = 'GET', body?: unknown) => send(route, method, body, false);
  const being = (route: string, method = 'GET', body?: unknown) => send(route, method, body, true);
  /** The Being's command channel. A refused command throws what the Being would read. */
  const command = async (verb: string, input: object = {}) => JSON.parse(await network.context(`${verb} ${JSON.stringify(input)}`, undefined, scene.scene_id));
  /** The same channel with `@task`: one of its seven verbs. A refusal is an answer too, `{ ok: false, … }`, and is not thrown. */
  const atTask = async (verb: string, input?: object) => JSON.parse(await network.task(input ? `${verb} ${JSON.stringify(input)}` : verb, undefined, scene.scene_id));

  const fields = { description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '做出来能用' };
  const task = async (title: string, input: object = {}) => {
    const created = await person('items', 'POST', { ...fields, title, ...input });
    if (created.status !== 201) throw new Error(`could not create ${title}: ${JSON.stringify(created.body)}`);
    return created.body.id as string;
  };
  /** A task the Being owns that waits in the queue: it claimed it and put it back. */
  const queued = async (title: string, input: object = {}) => {
    const id = await task(title, input);
    await command('claim', { item_id: id, reason: '这件归我跟' });
    await command('end', { item_id: id, outcome: 'putback', reason: '排着，轮到了再做' });
    return id;
  };
  /** A task in the Being's hands: it claimed it and has not said where it goes. */
  const inHand = async (title: string, input: object = {}) => {
    const id = await task(title, input);
    await command('claim', { item_id: id, reason: '这件归我跟' });
    return id;
  };
  /** What the fake Being does with the task in its hands to end it as done: it delivers, passes every check with a made-up exit code, and says so. */
  const finish = async (id: string) => {
    await command('deliver', { item_id: id, summary: '做好了' });
    const { held } = await command('here') as { held: { id: string; checks: { criterionId: string }[] } };
    for (const { criterionId } of held.checks) await command('verdict', { item_id: id, criterionId, result: 'pass', evidence: 'npm test -- 这一件，exit 0' });
    await command('end', { item_id: id, outcome: 'done', reason: '检查都过了' });
  };
  /** The fake Being of the integration: it reads 我在哪 in front of the message and finishes the task it is about. A message with no 我在哪 it just answers. */
  const worker = async (message: string) => {
    const id = hereItem(message);
    if (id) await finish(id);
  };

  const stored = () => items.read(endpoint);
  const events = async (type?: WorkEvent['type']) => ((await stored()).events || []).filter(event => !type || event.type === type);
  const decisions = async () => (await person('decisions')).body.data as WorkDecision[];
  const read = async (id: string) => (await person(`items/${id}`)).body as WorkItemView;
  /** The chat sends that were the person's own, and the ones the client made itself. */
  const personSent = () => sent.filter(message => !isClientMessage(message));
  const clientSent = () => sent.filter(isClientMessage);

  return { root, network, proxy, items, sent, told, logged, reported, personSent, clientSent, behave: (turn: typeof act) => { act = turn; }, unreachable: (on: boolean) => { offline = on; }, advance: (ms: number) => { ahead += ms; },
    until, settled, say, person, being, command, atTask, task, queued, inHand, finish, worker, stored, events, decisions, read,
    close: () => { network.bridge?.close(); return rm(root, { recursive: true, force: true }); } };
}
export type ScheduleFixture = Awaited<ReturnType<typeof scheduleFixture>>;

/**
 * The integration scene (6.10, small): a tree of three layers and two tasks beside it. The top of the tree is the
 * person's own and has no check, so it is nobody's to schedule. Under it the Being owns one parent with three leaves,
 * and the two tasks beside the tree: five leaves that can start and one parent that can start once its leaves are done.
 *
 * The first leaf is in the Being's hands. `order` is the order the scheduler has to hand the rest over in, with the line
 * of D6 that decides each step: the parent has the highest priority of all and still comes after its last leaf.
 */
export async function autoRunScene({ task, queued, inHand, person }: ScheduleFixture) {
  const top = await task('办年会', { acceptanceCriteria: '' });
  await person(`items/${top}/owner`, 'POST', { kind: 'human', display: '景明', reason: '年会我自己盯' });
  const parent = await queued('做活动报名页', { parentId: top, priority: 'urgent' });
  const venue = await inHand('定场地', { parentId: parent });
  const invite = await queued('发邀请', { parentId: parent, dueDate: '2026-12-05' });
  const seats = await queued('排座位', { parentId: parent, dueDate: '2026-12-10' });
  const room = await queued('订会议室', { priority: 'high' });
  const photos = await queued('整理活动照片');
  return { top, parent, leaves: [venue, invite, seats], beside: [room, photos], first: venue,
    order: [{ id: room, title: '订会议室', rule: 2 }, { id: invite, title: '发邀请', rule: 4 }, { id: seats, title: '排座位', rule: 4 },
      { id: parent, title: '做活动报名页', rule: 2 }, { id: photos, title: '整理活动照片', rule: 0 }] };
}
