// Walks what S5c settled about the threshold (D10), on the real task service:
//
//   1. A person presses 「开始」 on a task whose words hit the keyword table: it starts at once, nobody is asked, and one
//      event says a person pressed it and which words were found. The Being, with the same words, is stopped, and
//      cannot say it is a person.
//   2. The Being declares one entry and leaves out another the words hit: refused, with only the entry it left out.
//      With a reason it goes by, and the reason is on the record as the Being wrote it.
//   3. A person answers 「这次可以」 and the executor does not start: the answer stays, the task says so, the same
//      dispatch again starts with no new decision, and a third one asks again.
//   4. 「这次可以」 ends with the top-level task: after it is done and opened again, a task below asks again.
//
// The task service is the real WorkNetwork on a store in a temporary directory. The executor is a fake Codex that
// records what it was started with and can be told not to start, and Portal's callback is a fake. Every command is
// printed as the Being would type it, with what the answer said.
//
// It touches nothing outside its temporary directory and reaches no Heart.
//
//   node scripts/s5c-threshold-demo.mjs
//
// The last line is DEMO_EXIT=<code>: 0 when every line is ✓, 1 when one is ✗ or the run broke off.
import { build } from 'esbuild';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The task service and the fixture are TypeScript: bundle them as they are, with their packages left to Node, which finds them from inside the repository.
const bundle = path.join(repo, 'node_modules', '.cache', `s5c-threshold-demo-${process.pid}.mjs`);
let fixture, failed = 0, finished = false;
const check = (text, ok) => { console.log(`   ${ok ? '✓' : '✗'} ${text}`); if (!ok) failed++; };
try {
  await build({ stdin: { contents: [
    `export { scheduleFixture, scene, endpoint } from './tests/work-schedule-fixture';`,
    `export { AgentBridge } from './desktop/main/agent-bridge/registry';`,
    `export { taskManual, taskManualCap } from './desktop/shared/work-task';`,
  ].join('\n'), resolveDir: repo, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'silent' });
  const { scheduleFixture, scene, endpoint, AgentBridge, taskManual, taskManualCap } = await import(pathToFileURL(bundle).href);

  fixture = await scheduleFixture();
  const { root, network, person } = fixture;
  /** The fake executor: it remembers what it was asked to start, and starts nothing while `down` is set. */
  const native = [], steps = new Map(), executor = { down: false };
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      if (executor.down) throw new Error('codex did not start');
      const nativeId = `n${native.length + 1}`;
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      steps.set(nativeId, [{ at: Date.now(), kind: 'started', input: message }]);
      return nativeId;
    },
    read: async nativeId => {
      const task = native.find(row => row.nativeId === nativeId);
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: `${task.id}:turn` }, steps: steps.get(nativeId) }] };
    },
    send: async () => {}, cancel: async () => {}, close() {},
  }]);
  const directory = path.join(root, 'site');
  await mkdir(directory);
  const project = await (await network.handle(new Request('beings://desktop/api/subagent/projects', {
    method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json();

  /** The store, read from the file the task service wrote. */
  const store = async () => {
    const items = path.join(root, 'work-projects', 'items');
    const [file] = (await readdir(items)).filter(name => name.endsWith('.json'));
    return JSON.parse(await readFile(path.join(items, file), 'utf8'));
  };
  /** One command, as the Being types it after `@task`, and its answer. */
  const at = async line => {
    console.log(`\n> @task ${line}`);
    const reply = JSON.parse(await network.task(line, undefined, scene.scene_id));
    console.log(`   回包：${JSON.stringify(reply)}`);
    return reply;
  };
  /** What the person does on the page, and its answer. */
  const human = async (what, route, body) => {
    console.log(`\n> 人：${what}  (POST /api/work/${route} ${JSON.stringify(body)})`);
    const reply = await person(route, 'POST', body);
    console.log(`   回包：HTTP ${reply.status} ${JSON.stringify(reply.body)}`);
    return reply;
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const note = async (title, more = {}) => (await at(`note ${JSON.stringify({ title, checks: ['线上能打开'], projectId: project.id, ...more })}`)).item_id;
  const eventsOf = async (id, type) => (await store()).events.filter(event => event.workId === id && (!type || event.type === type));
  const said = events => JSON.stringify(events.map(event => ({ type: event.type, by: event.actor.kind, title: event.title, detail: event.detail, threshold: event.threshold })));

  console.log('── 1. 人点「开始」：标题和指令里都有门槛词（S5c 1.1）──');
  const instruction = '先购买域名再部署到生产';
  const fields = { description: '', projectId: project.id, executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '线上能打开' };
  const pressed = (await human('在页面上新建任务「发布三月版本」', 'items', { ...fields, title: '发布三月版本' })).body.id;
  const begun = await human('点「开始」', `items/${pressed}/runs`, { scene_id: scene.scene_id, executor: 'codex', instruction });
  check('直接开工：HTTP 201，假执行器收到 1 次启动，指令原样带到', begun.status === 201 && native.length === 1 && native[0].brief.includes(instruction));
  check('没有开卡', (await store()).decisions.length === 0);
  const press = await eventsOf(pressed, 'threshold_passed');
  console.log(`   事件：${said(press)}`);
  // S7b 1.2：句子是人话，说这件事碰到哪几种事；命中了哪些词记在 threshold.hits 里。
  check('留下 1 条放行事件，写明是人点的、碰到哪几种事；命中了哪些词记在 threshold.hits 里', press.length === 1 && press[0].actor.kind === 'human' && same(press[0].requestedBy, { kind: 'human' })
    && press[0].title === '自己点的开工，不用先问'
    && press[0].detail === '这件事会碰到「会被外面看到的」、「要花钱的」这种事；是你自己点的，所以没有先问。'
    && same(press[0].threshold, { touches: [], hits: [{ touch: 'outward', word: '部署' }, { touch: 'outward', word: '发布' }, { touch: 'spend', word: '购买' }] }));
  const plain = (await human('再建一件「写周报」', 'items', { ...fields, title: '写周报' })).body.id;
  await human('点「开始」', `items/${plain}/runs`, { scene_id: scene.scene_id, executor: 'codex' });
  const quiet = await eventsOf(plain, 'threshold_passed');
  check(`没命中也留一条，命中和申报都是空的：${JSON.stringify(quiet[0]?.threshold)}`, quiet.length === 1 && quiet[0].title === '自己点的开工，不用先问' && quiet[0].detail === undefined
    && same(quiet[0].threshold, { touches: [], hits: [] }) && native.length === 2);

  console.log('\n── 1b. 同样的词，being 自己派：过完整判定，也冒充不了人 ──');
  const own = await note('发布四月版本');
  const forged = await at(`dispatch ${JSON.stringify({ item_id: own, executor: 'codex', instruction, requestedBy: { kind: 'human' } })}`);
  check('带 requestedBy 冒充人：被拒，@task dispatch 不收这个字段', forged.ok === false && forged.error.code === 'invalid_argument' && forged.error.message === '@task dispatch 不收这些字段：requestedBy。');
  const stopped = await at(`dispatch ${JSON.stringify({ item_id: own, executor: 'codex', instruction })}`);
  check('不带申报：threshold_unconfirmed，三个命中都列出', stopped.ok === false && stopped.error.code === 'threshold_unconfirmed'
    && same(stopped.hits, [{ touch: 'outward', word: '部署' }, { touch: 'outward', word: '发布' }, { touch: 'spend', word: '购买' }]));
  const route = await fixture.being(`items/${own}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex', instruction, requestedBy: { kind: 'human' }, actor: { kind: 'human' } });
  console.log(`\n> being 直接打路由，请求体里自称是人  → HTTP ${route.status} ${route.body.error.code}`);
  check('路由按请求头认人，请求体里写什么都不算：HTTP 409 threshold_unconfirmed', route.status === 409 && route.body.error.code === 'threshold_unconfirmed');
  check('being 这三次都没有开工，没有留下门槛事件', native.length === 2 && !(await eventsOf(own)).some(event => /^(?:threshold_|run_started)/.test(event.type)));

  console.log('\n── 2. being 报了一条、漏了一条（S5c 1.2）──');
  const mail = await note('给客户发版本说明');
  const buy = '先购买邮件群发额度，再按模板发';
  const partial = await at(`dispatch ${JSON.stringify({ item_id: mail, executor: 'codex', instruction: buy, touches: ['outward'] })}`);
  check('被拒：threshold_unconfirmed，hits 只列没申报的那一条', partial.ok === false && partial.error.code === 'threshold_unconfirmed' && same(partial.hits, [{ touch: 'spend', word: '购买' }]));
  check(`message：${partial.error.message}`, partial.error.message === '这次派发没有开工：你申报了「会被外面看到的」，要做的事里还有别的要先问的词，那些条目你没有申报。命中：购买（spend 要花钱的）。');
  check(`next_action：${partial.next_action}`, partial.next_action === '碰了就把这些条目也写进 touches 重发；没碰就照原来的 touches 带上 touches_reason（为什么不算）重发');
  check('没有开工，没有开卡，没有留下事件', native.length === 2 && (await store()).decisions.length === 0 && !(await eventsOf(mail)).some(event => /^threshold_/.test(event.type)));
  const reason = '额度上个月买过了，这次不用再付';
  const reasoned = await at(`dispatch ${JSON.stringify({ item_id: mail, executor: 'codex', instruction: buy, touches: ['outward'], touches_reason: reason })}`);
  const declined = await eventsOf(mail, 'threshold_declined');
  console.log(`   事件：${said(declined)}`);
  check('带了理由：漏的那一条放行，事件里是理由原文', declined.length === 1 && declined[0].detail === `命中的词：购买。Being 的理由：${reason}` && declined[0].threshold.reason === reason
    && same(declined[0].threshold.hits, [{ touch: 'spend', word: '购买' }]));
  check('申报的那一条照旧要人拍板：threshold_ask，只问「会被外面看到的」', reasoned.ok === false && reasoned.error.code === 'threshold_ask' && reasoned.error.message.includes('它会碰到「会被外面看到的」这种事，'));
  const always = await human('这一类以后你自己定', `decisions/${reasoned.decision_id}/decide`, { choice: 'always', decidedBy: '景明' });
  check('人拍板后按原样开工，生成 1 条「会被外面看到的」的规则', always.status === 200 && native.length === 3 && (await store()).authRules.length === 1 && (await store()).authRules[0].touch === 'outward');
  const quote = await note('给渠道发报价单');
  const renew = '顺手把订阅续上';
  const again = await at(`dispatch ${JSON.stringify({ item_id: quote, executor: 'codex', instruction: renew, touches: ['outward'] })}`);
  check('有了「会被外面看到的」的规则，漏报「要花钱的」照样被拒', again.ok === false && again.error.code === 'threshold_unconfirmed' && same(again.hits, [{ touch: 'spend', word: '订阅' }]) && native.length === 3);
  const let_go = await at(`dispatch ${JSON.stringify({ item_id: quote, executor: 'codex', instruction: renew, touches: ['outward'], touches_reason: '续订是下个月的事，这次只发报价' })}`);
  const trail = (await eventsOf(quote)).filter(event => /^threshold_/.test(event.type));
  console.log(`   事件：${said(trail)}`);
  check('带理由重发：直接放行开工，留下「申报不碰」（带理由原文）和放行（规则记在 threshold.rules 里）两条', let_go.ok === true && let_go.label === '在做' && native.length === 4
    && same(trail.map(event => event.type), ['threshold_declined', 'threshold_passed']) && trail[0].detail === '命中的词：订阅。Being 的理由：续订是下个月的事，这次只发报价'
    && trail[1].threshold.rules?.length === 1 && trail[1].detail === '开工会碰到「会被外面看到的」这种事。依据：你之前答过「这一类以后你自己定」。');
  check('哪条事件里都没有「（没有写）」', !JSON.stringify((await store()).events).includes('没有写'));

  console.log('\n── 3. 人批准了，执行器没起来（S5c 1.4）──');
  const paid = await note('续费域名');
  const dispatch = { item_id: paid, executor: 'codex', instruction: '在注册商后台续一年', touches: ['spend'] };
  const asked = await at(`dispatch ${JSON.stringify(dispatch)}`);
  check('要人拍板：threshold_ask', asked.ok === false && asked.error.code === 'threshold_ask');
  executor.down = true;
  console.log('\n   （假执行器现在起不来）');
  const once = await human('这次可以', `decisions/${asked.decision_id}/decide`, { choice: 'once', decidedBy: '景明' });
  const card = async () => (await store()).decisions.find(row => row.id === asked.decision_id);
  check('拍板成功，执行器没有起来', once.status === 200 && native.length === 4 && !(await eventsOf(paid, 'run_started')).length);
  check('授权留着：卡上没有 usedAt', (await card()).status === 'decided' && (await card()).choice === 'once' && (await card()).threshold.usedAt === undefined);
  const failure = (await eventsOf(paid, 'run_failed_to_start')).at(-1);
  console.log(`   事件：${JSON.stringify({ type: failure.type, title: failure.title, detail: failure.detail, cause: failure.cause })}`);
  check('任务事件写着「人批准了这次派发，没能开工；可以原样再派一次」，指着那张卡', failure.title === '人批准了这次派发，没能开工；可以原样再派一次' && same(failure.cause, { kind: 'decision', ref: asked.decision_id }));
  executor.down = false;
  console.log('\n   （假执行器恢复）');
  const second = await at(`dispatch ${JSON.stringify(dispatch)}`);
  check('原样重派：直接开工，没有出卡', second.ok === true && second.label === '在做' && native.length === 5 && (await store()).decisions.filter(row => row.threshold.itemId === paid).length === 1);
  check('这一刻授权才用掉：卡上有了 usedAt', Number.isFinite((await card()).threshold.usedAt));
  const went = (await eventsOf(paid, 'threshold_passed')).at(-1);
  check(`放行事件记着那张卡（threshold.decisions），句子说依据：${went.detail}`, same(went.threshold.decisions, [asked.decision_id]) && went.detail === '开工会碰到「要花钱的」这种事。依据：你答过「这次可以」。');
  // The run ends, so that the task can be dispatched again.
  const ran = native.at(-1);
  steps.get(ran.nativeId).push({ at: Date.now(), kind: 'message', output: '注册商后台登不上' });
  Object.assign(ran, { status: 'failed', endedAt: Date.now() });
  network.bridge.invalidate();
  await network.collectResults();
  console.log('\n   （那次执行失败收场）');
  const third = await at(`dispatch ${JSON.stringify(dispatch)}`);
  check('第三次原样再派：重新要问，是一张新卡，没有开工', third.ok === false && third.error.code === 'threshold_ask' && third.decision_id !== asked.decision_id && native.length === 5);

  console.log('\n── 4. 「这次可以」跟着顶层任务结束（S5c 1.3）──');
  const top = await note('办新品发布会', { projectId: '' });
  const venue = (await at(`plan ${JSON.stringify({ item_id: top, children: [{ title: '订场地', checks: ['订好了'] }] })}`)).children[0].item_id;
  const first = await at(`dispatch ${JSON.stringify({ item_id: top, executor: 'self', touches: ['outward'] })}`);
  await human('这次可以', `decisions/${first.decision_id}/decide`, { choice: 'once', decidedBy: '景明' });
  const below = await at(`dispatch ${JSON.stringify({ item_id: venue, executor: 'self', touches: ['outward'] })}`);
  check('顶层还在手上：子任务同一条目直接放行，不再出卡', below.ok === true && below.label === '在做');
  await at(`end ${JSON.stringify({ item_id: venue, outcome: 'drop', reason: '先把主会场定了' })}`);
  await at(`verify ${JSON.stringify({ item_id: top, check: 1, result: 'pass', evidence: '彩排走完一遍，签到表 sha256 9f2c' })}`);
  const done = await at(`end ${JSON.stringify({ item_id: top, outcome: 'done', reason: '发布会办完了' })}`);
  check('顶层任务 end done', done.ok === true && done.label === '已做完');
  const reopened = await human('重新打开', `items/${top}/reopen`, { reason: '还要补一场' });
  check('人重新打开（HTTP 200）', reopened.status === 200);
  const renewed = await at(`dispatch ${JSON.stringify({ item_id: venue, executor: 'self', touches: ['outward'] })}`);
  check('子任务同一条目再派：重新要问，是一张新卡', renewed.ok === false && renewed.error.code === 'threshold_ask' && renewed.decision_id !== first.decision_id);

  console.log('\n══ 走完之后 ══');
  check('闸和排程没有抛出过错误', fixture.reported.length === 0);

  console.log('\n══ 说明书 ══');
  const manual = await network.task('help', undefined, scene.scene_id);
  const length = [...manual].length;
  console.log(`说明书字数：${length}（上限 ${taskManualCap}）`);
  check('@task help 返回的就是那一份说明书，不超过上限，写着「漏报被拒，补报或带理由」', manual === taskManual && length <= taskManualCap && manual.includes('漏报被拒，补报或带理由'));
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
