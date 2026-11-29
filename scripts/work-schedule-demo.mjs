// Runs the scheduler on a small scene: a tree of three layers and two tasks beside it, in a temporary store, through the
// task service's own routes and commands and the chat proxy's own send path, in front of a fake Being. The person sends
// one message. `autoRunLimit` is 3, so the scheduler stops once and asks; the person answers 接着做.
//
// Every event and every state it prints is read from the store file on disk, not from an answer of the service. The
// messages are the ones the fake Being received. It touches nothing outside its temporary directory and reaches no Heart.
//
//   node scripts/work-schedule-demo.mjs
//
// Exit code 0 when every line under 对照 is true, 1 when one is not.
import { build } from 'esbuild';
import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The task service and the fixture are TypeScript: bundle them as they are, with their packages left to Node, which finds them from inside the repository.
const bundle = path.join(repo, 'node_modules', '.cache', `work-schedule-demo-${process.pid}.mjs`);
let fixture, matches = false;
try {
  await build({ stdin: { contents: [
    `export { scheduleFixture, autoRunScene, hereItem } from './tests/work-schedule-fixture';`,
    `export { workItemState } from './desktop/shared/work';`,
    `export { stripWorkHere } from './desktop/shared/work-here-block';`,
    `export { stripScenePortalNotice } from './desktop/shared/scene-portal-context';`,
    `export { isClientMessage, scheduleMessage, scheduleMessageCap } from './desktop/shared/work-schedule-message';`,
  ].join('\n'), resolveDir: repo, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent' });
  const { scheduleFixture, autoRunScene, hereItem, workItemState, stripWorkHere, stripScenePortalNotice, isClientMessage, scheduleMessage, scheduleMessageCap } = await import(pathToFileURL(bundle).href);

  fixture = await scheduleFixture();
  const { root, person, say, behave, finish, until, settled, sent } = fixture;
  /** The store, read from the file the task service wrote. */
  const store = async () => {
    const directory = path.join(root, 'work-projects', 'items');
    const [file] = (await readdir(directory)).filter(name => name.endsWith('.json'));
    return JSON.parse(await readFile(path.join(directory, file), 'utf8'));
  };
  const said = message => stripWorkHere(stripScenePortalNotice(message));

  const scene = await autoRunScene(fixture);
  const limit = 3;
  const changed = await person('settings', 'PUT', { key: 'autoRunLimit', value: limit });
  if (changed.status !== 200) throw new Error(`settings: HTTP ${changed.status} ${JSON.stringify(changed.body)}`);

  const before = await store();
  const title = id => before.items.find(item => item.id === id)?.title;
  console.log('══ 场景（读存储文件）══');
  for (const item of before.items) console.log(`- ${item.title}  负责人=${item.owner?.kind === 'human' ? '人（' + item.owner.display + '）' : 'being'}  优先级=${item.priority}  到期=${item.dueDate || '无'}`
    + `  上级=${title(item.parentId) || '无'}  检查项=${item.criteria?.length || 0} 条  状态词=${workItemState(item, { verdicts: before.verdicts }).label}`);
  console.log(`手上这一件：${title(scene.first)}。配置 autoRunLimit=${limit}（改动事件：${before.events.filter(event => event.type === 'settings_changed').map(event => event.title).join('；')}），排程消息硬上限 scheduleMessageCap=${scheduleMessageCap(limit)}。`);

  // What is printed while it runs: the events the store file gained since the last look, then the message of the round.
  const shown = new Set(['work_completed', 'schedule_next', 'budget_stop', 'decision_opened', 'decision_made', 'person_spoke']);
  let seen = before.eventSeq;
  const printEvents = async () => {
    const data = await store();
    for (const event of data.events.filter(row => row.seq > seen && shown.has(row.type)))
      console.log(`   事件 #${event.seq} ${event.type}${event.workId ? `（${title(event.workId)}）` : ''}：${event.title}${event.type === 'schedule_next' ? ` —— ${event.detail}` : event.type === 'budget_stop' ? ` —— ${event.detail}` : ''}`);
    seen = data.eventSeq;
    return data;
  };
  let round = 0;
  behave(async message => {
    await printEvents();
    const id = hereItem(message);
    console.log(`第 ${++round} 轮  ${isClientMessage(message) ? '系统消息' : '人的消息'}：${said(message)}`);
    console.log(`   附的「我在哪」指向：${id ? `${title(id)}（${id}）` : '没有附'}`);
    if (!id) return;
    await finish(id);
    console.log(`   假 being：对『${title(id)}』逐条判通过（证据写假的退出码），@work end done`);
  });

  console.log('\n══ 每一轮 ══');
  const status = await say('开始吧');
  if (status !== 200) throw new Error(`chat send: HTTP ${status}`);
  await until(async () => (await store()).decisions.length === 1, 'the scheduler to ask');
  await settled();
  const stopped = await printEvents();
  const [card] = stopped.decisions;
  const handedAtStop = stopped.events.filter(event => event.type === 'schedule_next').length;
  const doneAtStop = stopped.events.filter(event => event.type === 'work_completed').length;
  const sentAtStop = sent.length;
  console.log('\n── 停下了：下一件没有递。决定卡（读存储文件）──');
  console.log(`   问题：${card.question}`);
  for (const option of card.options) console.log(`   选项「${option.label}」：${option.consequence}`);
  console.log(`   这时做完 ${doneAtStop} 件，排程递过 ${handedAtStop} 件；下一件『${scene.order[handedAtStop].title}』没有递。`);

  console.log('\n── 人在卡上选「接着做」──');
  const decided = await person(`decisions/${card.id}/decide`, 'POST', { choice: 'continue', decidedBy: '景明' });
  if (decided.status !== 200) throw new Error(`decide: HTTP ${decided.status} ${JSON.stringify(decided.body)}`);
  const beings = [scene.parent, ...scene.leaves, ...scene.beside];
  await until(async () => { const data = await store(); return beings.every(id => data.items.find(item => item.id === id).closed); }, 'the rest to be done');
  await settled();
  const data = await printEvents();

  console.log('\n══ 最后每件任务的状态词（用存储文件里的数据现推，状态词本身不落盘）══');
  const states = data.items.map(item => ({ item, state: workItemState(item, { verdicts: data.verdicts }) }));
  for (const { item, state } of states) console.log(`- ${item.title}：${state.label}（${state.stateReason}）`);

  // What the scheduler has to do here, written down by hand in the fixture: the order, and the line of D6 that decides each step.
  const handed = data.events.filter(event => event.type === 'schedule_next');
  const stops = data.events.filter(event => event.type === 'budget_stop');
  const done = data.events.filter(event => event.type === 'work_completed').map(event => event.workId);
  const scheduled = fixture.clientSent(), people = fixture.personSent();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const lines = [
    [`排程顺序符合 D6（预期 ${scene.order.map(row => `${row.title}〔第 ${row.rule} 条〕`).join(' → ')}；0 表示只有这一件能开工）`,
      same(handed.map(event => [event.workId, event.rule]), scene.order.map(row => [row.id, row.rule]))],
    [`做完的顺序是手上那件加上排程顺序：${done.map(title).join(' → ')}`, same(done, [scene.first, ...scene.order.map(row => row.id)])],
    ['父任务『做活动报名页』排在它的三件子任务之后', scene.leaves.every(leaf => done.indexOf(scene.parent) > done.indexOf(leaf))],
    [`being 负责的 ${beings.length} 件全部已做完`, beings.every(id => states.find(row => row.item.id === id).state.label === '已做完')],
    [`人的消息数：${people.length}（第一条之后 ${people.length - 1} 条）`, people.length === 1 && said(sent[0]) === '开始吧'],
    [`排程消息 ${scheduled.length} 条，逐条是「【排程】下一件：『标题』。」，附的「我在哪」都指向对应 schedule_next 事件里的那件`,
      same(scheduled.map(hereItem), handed.map(event => event.workId)) && same(scheduled.map(said), handed.map(event => scheduleMessage('next', title(event.workId))))],
    [`预算卡出现 ${stops.length} 次：做完 ${doneAtStop} 件（= autoRunLimit）时停下，第 ${limit + 1} 件没有递`, stops.length === 1 && data.decisions.length === 1 && stops[0].cause?.ref === card.id
      && doneAtStop === limit && handedAtStop === limit - 1 && sentAtStop === limit],
    ['卡的问题句和两个选项符合规格', card.question === `自己跑到上限了：连续 ${limit} 件没人验收。最后做完的是『${scene.order[limit - 2].title}』。接着做还是先看看？`
      && same(card.options.map(option => option.label), ['接着做', '我先看看'])],
    ['人选「接着做」之后走完，没有第二张卡', data.decisions[0].status === 'decided' && data.decisions[0].choice === 'continue' && done.length === beings.length],
    ['存储里没有计数器字段（顶层只有 items/results/pending/since/events/decisions/verdicts/eventSeq）', same(Object.keys(data).sort(), ['decisions', 'eventSeq', 'events', 'items', 'pending', 'results', 'since', 'verdicts'])],
    ['闸和排程没有抛出过错误', fixture.reported.length === 0],
  ];
  console.log('\n══ 对照 ══');
  for (const [text, ok] of lines) console.log(`${ok ? '✓' : '✗'} ${text}：${ok}`);
  matches = lines.every(([, ok]) => ok);
} catch (error) {
  console.error(error);
} finally {
  await fixture?.close();
  await rm(bundle, { force: true });
}
process.exit(matches ? 0 : 1);
