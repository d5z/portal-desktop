// Walks one dispatch across the threshold (D10) with `@task` alone: a dispatch whose instruction says 「部署到生产」 is
// stopped until the Being says what it touches → declared outward, it opens a decision and the task reads 等你 → the
// person answers 「这一类以后你自己定」 → the dispatch starts by itself and the Being is woken once → the next outward
// dispatch in the project goes ahead on the rule → the person revokes the rule → the one after that asks again.
//
// The task service is the real WorkNetwork on a store in a temporary directory. The executor is a fake Codex that only
// records what it was started with, and Portal's callback is a fake that records what the Being would be told. Every
// command is printed as the Being would type it, with what the answer said.
//
// It touches nothing outside its temporary directory and reaches no Heart.
//
//   node scripts/s5b-threshold-demo.mjs
//
// The last line is DEMO_EXIT=<code>: 0 when every line is ✓, 1 when one is ✗ or the run broke off.
import { build } from 'esbuild';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The task service and the fixture are TypeScript: bundle them as they are, with their packages left to Node, which finds them from inside the repository.
const bundle = path.join(repo, 'node_modules', '.cache', `s5b-threshold-demo-${process.pid}.mjs`);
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
  const { root, network, person, told, until } = fixture;
  /** The fake executor: it starts nothing and remembers what it was asked to start. */
  const native = [];
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const nativeId = `n${native.length + 1}`;
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      return nativeId;
    },
    read: async nativeId => {
      const task = native.find(row => row.nativeId === nativeId);
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: `${task.id}:turn` }, steps: [{ at: Date.now(), kind: 'started' }] }] };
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
  const state = reply => ({ ok: reply.ok, label: reply.label, nextActor: reply.nextActor });
  const note = async title => (await at(`note ${JSON.stringify({ title, checks: ['线上能打开'], projectId: project.id })}`)).item_id;
  const instruction = '把官网部署到生产';

  console.log('── 1. being 派一件 instruction 含「部署到生产」的任务，没有申报 ──');
  const first = await note('官网改版收尾');
  const unconfirmed = await at(`dispatch ${JSON.stringify({ item_id: first, executor: 'codex', instruction })}`);
  check('被要求确认：ok:false，error.code 是 threshold_unconfirmed，retryable:false', unconfirmed.ok === false && unconfirmed.error.code === 'threshold_unconfirmed' && unconfirmed.retryable === false);
  check(`回包列出命中的词和条目：${JSON.stringify(unconfirmed.hits)}`, same(unconfirmed.hits, [{ touch: 'outward', word: '部署' }]));
  check(`next_action：${unconfirmed.next_action}`, unconfirmed.next_action === '碰了就带 touches:[…] 重发；没碰就带 touches:[] 和 touches_reason 重发');
  check('没有开工，没有开卡，没有留下事件', native.length === 0 && !(await store()).decisions.length && !(await store()).events.some(event => /^(?:threshold_|run_started|decision_)/.test(event.type)));

  console.log('\n── 2. 带 touches:["outward"] 重发 ──');
  const asked = await at(`dispatch ${JSON.stringify({ item_id: first, executor: 'codex', instruction, touches: ['outward'] })}`);
  check('没有开工：ok:false，error.code 是 threshold_ask，回包带 decision_id', asked.ok === false && asked.error.code === 'threshold_ask' && /^decision_/.test(asked.decision_id) && native.length === 0);
  check(`next_action：${asked.next_action}`, asked.next_action === '不用重发，也不用 @task end：这件任务已经读成「等你」，人拍板后你会被叫醒');
  const [card] = (await store()).decisions;
  console.log(`   决定卡：${card.question}`);
  for (const option of card.options) console.log(`     · ${option.label}：${option.consequence}`);
  check('卡开在这件（顶层）任务上，问题里有任务名、要做什么、碰到哪一条', card.id === asked.decision_id && card.workId === first && card.status === 'open'
    && card.question === `「官网改版收尾」要开工，会碰到「会被外面看到的」这种事。要做的是：${instruction}。可以吗？`);
  check('三个选项：这次可以、不行、这一类以后你自己定', same(card.options.map(option => option.label), ['这次可以', '不行', '这一类以后你自己定']));
  const waiting = (await at('board')).items.find(row => row.item_id === first);
  const saved = (await store()).items.find(item => item.id === first);
  check('任务读成「等你」，该人动', waiting.label === '等你' && waiting.nextActor === 'you');
  check('等待类型是 authorization，句柄就是这张卡', saved.waiting.kind === 'authorization' && same(saved.waiting.handle, { kind: 'decision', ref: card.id }));

  console.log('\n── 3. 人拍「这一类以后你自己定」 ──');
  const decided = await human('这一类以后你自己定', `decisions/${card.id}/decide`, { choice: 'always', decidedBy: '景明' });
  const [rule] = (await store()).authRules;
  check('拍板成功（HTTP 200）', decided.status === 200 && decided.body.data.status === 'decided' && decided.body.data.choice === 'always');
  check(`生成 1 条授权规则：${JSON.stringify(rule)}`, (await store()).authRules.length === 1 && rule.project === project.id && rule.touch === 'outward' && rule.by === '景明'
    && rule.fromDecision === card.id && !rule.keyword && !rule.revokedAt);
  check('客户端按原参数自动开跑：假执行器收到 1 次启动，指令里是原来那句', native.length === 1 && native[0].brief.includes(instruction) && native[0].workdir === project.directory);
  const running = (await at('board')).items.find(row => row.item_id === first);
  check('任务读成「在做」，该执行器动', running.label === '在做' && running.nextActor === 'executor');
  await until(() => told.length >= 1, 'the Being to be told');
  // A second report would come in the same round as the first, or in the next one. Give it that long.
  await new Promise(resolve => setTimeout(resolve, 50));
  console.log(`   假 Heart 收到：${JSON.stringify(told.map(row => ({ scene_id: row.scene_id, title: row.title, type: row.event.type, workId: row.event.workId })))}`);
  check('假 Heart 收到恰好 1 条唤醒，说的是这件任务上的决定', told.length === 1 && told[0].event.type === 'decision_made' && told[0].event.workId === first && told[0].scene_id === scene.scene_id);

  console.log('\n── 4. 同项目再派一件 outward ──');
  const second = await note('发版本公告页');
  const passed = await at(`dispatch ${JSON.stringify({ item_id: second, executor: 'codex', instruction: '把公告页推到线上', touches: ['outward'] })}`);
  check('直接放行：ok:true，状态词「在做」，假执行器收到第 2 次启动', same(state(passed), { ok: true, label: '在做', nextActor: 'executor' }) && native.length === 2);
  const pass = (await store()).events.filter(event => event.type === 'threshold_passed' && event.workId === second);
  console.log(`   事件：${JSON.stringify(pass.map(event => ({ type: event.type, title: event.title, detail: event.detail, threshold: event.threshold })))}`);
  // S7b 1.2：句子是人话，说依据的是哪一种回答；是哪一条规则，编号记在 threshold.rules 里。
  check('留下 1 条放行事件，规则编号记在 threshold.rules 里，句子说依据的是哪种回答', pass.length === 1 && same(pass[0].threshold, { touches: ['outward'], rules: [rule.id] })
    && pass[0].title === '不用先问你，可以开工' && pass[0].detail === '开工会碰到「会被外面看到的」这种事。依据：你之前答过「这一类以后你自己定」。');
  check('没有再开卡', (await store()).decisions.length === 1);

  console.log('\n── 5. 人撤销规则 ──');
  const revoked = await human('撤销这条规则', `rules/${rule.id}/revoke`, { revokedBy: '景明' });
  check('撤销成功（HTTP 200），规则留着，带撤销时间', revoked.status === 200 && (await store()).authRules.length === 1 && Number.isFinite((await store()).authRules[0].revokedAt));
  check('撤销留了事件', (await store()).events.filter(event => event.type === 'rule_revoked').length === 1);
  const refused = await fixture.being(`rules/${rule.id}/revoke`, 'POST', { revokedBy: 'Being' });
  check(`being 自己撤不了（HTTP ${refused.status}）`, refused.status === 403);

  console.log('\n── 6. 再派一件 outward ──');
  const third = await note('给老用户发通知');
  const again = await at(`dispatch ${JSON.stringify({ item_id: third, executor: 'codex', instruction: '通知邮件走邮件服务', touches: ['outward'] })}`);
  check('重新要问：ok:false，error.code 是 threshold_ask，是一张新卡', again.ok === false && again.error.code === 'threshold_ask' && again.decision_id !== card.id);
  check('没有开工：假执行器还是只收到 2 次启动', native.length === 2);
  const last = (await at('board')).items.find(row => row.item_id === third);
  check('这件任务读成「等你」', last.label === '等你' && last.nextActor === 'you');

  console.log('\n══ 走完之后 ══');
  const data = await store();
  const kinds = data.events.map(event => event.type).filter(type => /^(?:threshold_|rule_|decision_|run_started)/.test(type));
  console.log(`   门槛留下的事件：${kinds.join('、')}`);
  check('依次是：开卡、规则生成、决定已下、放行、开工、放行、开工、规则撤销、开卡',
    same(kinds, ['decision_opened', 'rule_created', 'decision_made', 'threshold_passed', 'run_started', 'threshold_passed', 'run_started', 'rule_revoked', 'decision_opened']));
  check('假 Heart 一共只收到 1 条唤醒', told.length === 1);
  check('闸和排程没有抛出过错误', fixture.reported.length === 0);

  console.log('\n══ 说明书 ══');
  const manual = await network.task('help', undefined, scene.scene_id);
  const length = [...manual].length;
  console.log(`说明书字数：${length}（上限 ${taskManualCap}）`);
  check('@task help 返回的就是那一份说明书，不超过上限，讲了 touches 的五个值', manual === taskManual && length <= taskManualCap
    && ['irreversible', 'outward', 'spend', 'others', 'ambiguous'].every(value => manual.includes(value)));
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
