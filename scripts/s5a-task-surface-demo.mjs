// Walks a task from a sentence of the person to its end with `@task` alone: note (three checks) → plan (two children) →
// dispatch to itself → verify every check → end done → the scheduler hands over the next one → end drop. The task
// service is the real WorkNetwork on a store in a temporary directory, behind the real chat proxy, in front of a fake
// Being that types the commands below. Every command is printed as the Being would type it, with what the answer said.
//
// It touches nothing outside its temporary directory and reaches no Heart.
//
//   node scripts/s5a-task-surface-demo.mjs
//
// The last line is DEMO_EXIT=<code>: 0 when every line is ✓, 1 when one is ✗ or the run broke off.
import { build } from 'esbuild';
import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The task service and the fixture are TypeScript: bundle them as they are, with their packages left to Node, which finds them from inside the repository.
const bundle = path.join(repo, 'node_modules', '.cache', `s5a-task-surface-demo-${process.pid}.mjs`);
let fixture, failed = 0, finished = false;
const check = (text, ok) => { console.log(`   ${ok ? '✓' : '✗'} ${text}`); if (!ok) failed++; };
try {
  await build({ stdin: { contents: [
    `export { scheduleFixture, hereItem, scene } from './tests/work-schedule-fixture';`,
    `export { taskManual, taskManualCap } from './desktop/shared/work-task';`,
    `export { stripWorkHere } from './desktop/shared/work-here-block';`,
    `export { stripScenePortalNotice } from './desktop/shared/scene-portal-context';`,
    `export { isClientMessage } from './desktop/shared/work-schedule-message';`,
  ].join('\n'), resolveDir: repo, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent' });
  const { scheduleFixture, hereItem, scene, taskManual, taskManualCap, stripWorkHere, stripScenePortalNotice, isClientMessage } = await import(pathToFileURL(bundle).href);

  fixture = await scheduleFixture();
  const { root, network, say, behave, settled, sent } = fixture;
  /** The store, read from the file the task service wrote. */
  const store = async () => {
    const directory = path.join(root, 'work-projects', 'items');
    const [file] = (await readdir(directory)).filter(name => name.endsWith('.json'));
    return JSON.parse(await readFile(path.join(directory, file), 'utf8'));
  };
  const said = message => stripWorkHere(stripScenePortalNotice(message));
  /** One command, as the Being types it after `@task`, and its answer. */
  const answers = [];
  const at = async line => {
    console.log(`\n> @task ${line}`);
    const text = await network.task(line, undefined, scene.scene_id);
    answers.push(text);
    return JSON.parse(text);
  };
  const point = reply => console.log(`   回包：${JSON.stringify(reply)}`);
  const state = reply => ({ ok: reply.ok, label: reply.label, nextActor: reply.nextActor });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const words = '周五前把活动报名页做出来，手机上要能填完，提交后要收到确认邮件。';
  let parent, form, mail;
  /** Turn 1 answers the person. Turn 2 is the one the scheduler starts. */
  const turns = [async message => {
    console.log(`\n══ 第 1 轮 · 人的消息：${said(message)} ══`);
    console.log(`   附的「我在哪」：${hereItem(message) ? '有' : '没有（手上没有任务）'}`);

    console.log('\n── 1. note：一次入账，带 3 条检查项 ──');
    const noted = await at(`note ${JSON.stringify({ title: '做活动报名页', goal: '周五前能报名', checks: ['手机上能填完', '提交后收到确认邮件', '报名名单能导出'] })}`);
    point(noted);
    parent = noted.item_id;
    check('ok:true，状态词「排队中」，该 being 动', same(state(noted), { ok: true, label: '排队中', nextActor: 'being' }));
    check('检查项恰好 3 条', noted.checks === 3 && (await store()).items.find(item => item.id === parent).criteria.length === 3);
    check(`没传 origin，原话自动填成人的那句话（${JSON.stringify(noted.origin)}）`, same(noted.origin, { sceneId: scene.scene_id, excerpt: words }));

    console.log('\n── 2. plan：拆 2 条子任务 ──');
    const planned = await at(`plan ${JSON.stringify({ item_id: parent, children: [{ title: '写报名表单', checks: ['必填项有校验', '手机上不横向滚动'] }, { title: '接确认邮件', goal: '提交后一分钟内发出', checks: ['邮件一分钟内到'] }] })}`);
    point(planned);
    [form, mail] = planned.children.map(child => child.item_id);
    const data = await store();
    const children = data.items.filter(item => item.parentId === parent);
    check('ok:true，一次建了 2 条，上级都是『做活动报名页』', planned.ok === true && planned.item_id === parent && same(children.map(item => item.id), [form, mail]));
    check('每条的检查项条数是 2 和 1，负责人都是 being', same(children.map(item => [item.criteria.length, item.owner.kind]), [[2, 'being'], [1, 'being']])
      && same(planned.children.map(child => child.checks), [2, 1]));

    console.log('\n── 3. dispatch：把『写报名表单』派给自己 ──');
    const mine = await at(`dispatch ${JSON.stringify({ item_id: form, executor: 'self' })}`);
    point(mine);
    check('ok:true，状态词「在做」，该 being 动，执行编号是 self_…', same(state(mine), { ok: true, label: '在做', nextActor: 'being' }) && /^self_[0-9a-f-]{36}$/.test(mine.run_id));

    console.log('\n── 4. verify：逐条判，全过 ──');
    const first = await at(`verify ${JSON.stringify({ item_id: form, check: 1, result: 'pass', evidence: 'npm test -- form.required，exit 0' })}`);
    point(first);
    const second = await at(`verify ${JSON.stringify({ item_id: form, check: 2, result: 'pass', evidence: 'npm run e2e -- mobile-375，exit 0' })}`);
    point(second);
    check('两条都 ok:true，第 2 条之后 2 条全过', first.ok === true && second.ok === true && same([second.verdictSummary.pass, second.verdictSummary.total], [2, 2]));
    check('判的是序号对应的那两条检查项', same([first.criterionId, second.criterionId], children[0].criteria.map(row => row.id)));

    console.log('\n── 5. end done：交代做完 ──');
    const done = await at(`end ${JSON.stringify({ item_id: form, outcome: 'done', reason: '表单写好了，两条检查都过了' })}`);
    point(done);
    check('ok:true，状态词「已做完」', same(state(done), { ok: true, label: '已做完', nextActor: 'nobody' }) && done.outcome === 'done');
  }, async message => {
    console.log(`\n══ 第 2 轮 · ${isClientMessage(message) ? '系统消息' : '人的消息'}：${said(message)} ══`);
    console.log('\n── 6. 排程递下一件 ──');
    const handed = (await store()).events.filter(event => event.type === 'schedule_next');
    check('上一轮交代做完之后，排程递来『接确认邮件』（存储里有 1 条 schedule_next 事件）', same(handed.map(event => event.workId), [mail]) && said(message) === '【排程】下一件：『接确认邮件』。');
    check('这条消息前面附的「我在哪」指向这一件', hereItem(message) === mail);

    const here = await at('here');
    console.log(`   回包 text：\n${here.text.split('\n').map(line => '     ' + line).join('\n')}`);
    check('here 说手上是『接确认邮件』，状态词「排队中」', here.ok === true && here.item_id === mail && here.label === '排队中' && here.checks.length === 1);

    console.log('\n── 7. end drop：放回 ──');
    const refused = await at(`end ${JSON.stringify({ item_id: mail, outcome: 'drop' })}`);
    point(refused);
    check('不带 reason 被拒（ok:false）', refused.ok === false && refused.error.code === 'invalid_argument');
    const dropped = await at(`end ${JSON.stringify({ item_id: mail, outcome: 'drop', reason: '邮件服务的账号还没批下来' })}`);
    point(dropped);
    check('带了 reason：ok:true，回到「排队中」，理由写在状态里', same(state(dropped), { ok: true, label: '排队中', nextActor: 'being' }) && dropped.stateReason === '放回排队：邮件服务的账号还没批下来');
  }];
  let turn = 0;
  behave(message => turns[turn++]?.(message));

  const status = await say(words);
  if (status !== 200) throw new Error(`chat send: HTTP ${status}`);
  await settled();

  console.log('\n══ 两轮之后 ══');
  const board = await at('board');
  for (const row of board.items) console.log(`   ${row.title}：${row.label}（${row.stateReason}）  该谁动=${row.nextActor}  检查项=${row.checks} 条`);
  check('看板上还没结束的是『做活动报名页』和『接确认邮件』，都是「排队中」', same(board.items.map(row => [row.item_id, row.label]).sort(), [[parent, '排队中'], [mail, '排队中']].sort()));
  const data = await store();
  check(`存储里的事件依次有：${['work_created ×3', 'run_started', 'delivery_ready', 'verdict_recorded ×2', 'work_completed', 'run_finished', 'turn_ended', 'schedule_next', 'turn_ended'].join('、')}`,
    same(data.events.map(event => event.type),
      ['work_created', 'work_created', 'work_created', 'run_started', 'delivery_ready', 'verdict_recorded', 'verdict_recorded', 'work_completed', 'run_finished', 'turn_ended', 'schedule_next', 'turn_ended']));
  check(`being 一共收到 ${sent.length} 条消息：人的 1 条、排程的 1 条；刚放回的那件没有被再递一次，闸没有拦`, sent.length === 2 && turn === 2
    && !data.events.some(event => event.type === 'turn_blocked' || event.type === 'gate_message_sent'));
  check('being 收到的消息和每个回包里都没有 @work', ![...sent, ...answers].some(text => text.includes('@work')));
  check('闸和排程没有抛出过错误', fixture.reported.length === 0);

  console.log('\n══ 说明书 ══');
  const manual = await network.task('help', undefined, scene.scene_id);
  const length = [...manual].length;
  console.log(`说明书字数：${length}（上限 ${taskManualCap}）`);
  check('@task help 返回的就是那一份说明书，不超过上限', manual === taskManual && length <= taskManualCap);
  finished = true;
} catch (error) {
  console.error(error);
} finally {
  await fixture?.close();
  await rm(bundle, { force: true });
}
const code = finished && !failed ? 0 : 1;
console.log(`DEMO_EXIT=${code}`);
process.exit(code);
