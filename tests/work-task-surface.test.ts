import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { ClientCommandServer } from '../desktop/main/chat/client-server';
import { withComposerCommandContext } from '../desktop/renderer/chat/services/composer-command-context';
import { withScenePortalNotice } from '../desktop/shared/scene-portal-context';
import type { SceneTask } from '../desktop/shared/types';
import { workDispatchReply, workNoCheckStop, workRuleStopped } from '../desktop/shared/work';
import { gateMessage } from '../desktop/shared/work-gate-message';
import { scheduleMessage } from '../desktop/shared/work-schedule-message';
import { taskChecksNextAction, taskManual, taskManualCap, taskVerbs } from '../desktop/shared/work-task';
import { endpoint, hereItem, scene, scheduleFixture } from './work-schedule-fixture';

// S5a: `@task`, the seven verbs a Being works its tasks with, and the one manual that teaches them.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** What S4 answers when something is started that has no check. Since S5b it names the verb of `@task` that adds one, with the task filled in. */
const noCheck = (id: string) => ({ ok: false, error: { code: 'forbidden_boundary', message: '这件事还没有检查项，先用 @task note 加至少一条再开工。' },
  next_action: `先用 @task note {"item_id":"${id}","checks":["…"]} 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」`, retryable: false });
const selfReply = '这一次由你自己做，没有执行器在跑。做完或放下时用 @task end 交代去向，这次执行跟着结束。';
type Reply = Record<string, any>;

/** The task service of the schedule fixture with one native executor, Codex, that this test plays, and one project for it to run in. */
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const native: SceneTask[] = [];
  fixture.network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const nativeId = `n${native.length + 1}`;
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      return nativeId;
    },
    read: async nativeId => {
      const task = native.find(row => row.nativeId === nativeId)!;
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: `${task.id}:turn` }, steps: [{ at: Date.now(), kind: 'started' }] }] };
    },
    send: async () => {}, cancel: async () => {}, close() {},
  }]);
  const directory = path.join(fixture.root, 'project');
  await mkdir(directory);
  const project = await (await fixture.network.handle(new Request('beings://desktop/api/subagent/projects', {
    method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json() as { id: string };
  /** One 4-second patrol, run now. */
  const patrol = async () => { fixture.network.bridge!.invalidate(); await fixture.network.collectResults(); };
  const item = async (id: string) => (await fixture.stored()).items.find(row => row.id === id)!;
  /** The row of a task on the board the Being reads. */
  const row = async (id: string) => ((await fixture.atTask('board', { view: 'all' })).items as Reply[]).find(entry => entry.item_id === id)!;
  return { ...fixture, native, project, patrol, item, row };
}

/** Every key of an answer, at any depth. */
const keys = (value: unknown): string[] => !value || typeof value !== 'object' ? []
  : Array.isArray(value) ? value.flatMap(keys) : Object.entries(value).flatMap(([key, inner]) => [key, ...keys(inner)]);

describe('1. the seven verbs', () => {
  it('each answer ok:true and name the task item_id, label and nextActor, with the values its board row has', async () => {
    const { atTask, row, project, native, stored } = await service();
    const replies: Reply[] = [];
    /** An answer about a task says of it what the board says, under the same three names. */
    const told = async (reply: Reply) => {
      replies.push(reply);
      expect(reply.ok).toBe(true);
      const { item_id, label, nextActor } = await row(reply.item_id);
      expect({ item_id: reply.item_id, label: reply.label, nextActor: reply.nextActor }).toEqual({ item_id, label, nextActor });
      return reply;
    };

    // note: one command takes the task down whole, as the Being's own, waiting in the queue.
    const noted = await told(await atTask('note', { title: '做活动报名页', goal: '周五前能报名', checks: ['手机上能填完', '提交后收到邮件', '报名名单能导出'], priority: 'high', dueDate: '2026-12-04' }));
    expect(noted).toEqual({ ok: true, item_id: expect.stringMatching(/^work_[0-9a-f-]{36}$/), title: '做活动报名页', label: '排队中', nextActor: 'being', stateReason: 'Being 负责，还没有开始',
      checks: 3, origin: { sceneId: scene.scene_id } });
    const parent: string = noted.item_id;
    expect((await stored()).items[0]).toMatchObject({ id: parent, goal: '周五前能报名', priority: 'high', dueDate: '2026-12-04', owner: { kind: 'being' }, parentId: '' });

    // plan: its children, in one command.
    const planned = await told(await atTask('plan', { item_id: parent, children: [{ title: '写表单', checks: ['必填项有校验'] }, { title: '接邮件', goal: '提交后发确认邮件', checks: ['邮件 1 分钟内到', '退信有记录'] }] }));
    expect(planned).toEqual({ ok: true, item_id: parent, title: '做活动报名页', label: '排队中', nextActor: 'being', stateReason: 'Being 负责，还没有开始', children: [
      { item_id: expect.stringMatching(/^work_/), title: '写表单', label: '排队中', nextActor: 'being', stateReason: 'Being 负责，还没有开始', checks: 1 },
      { item_id: expect.stringMatching(/^work_/), title: '接邮件', label: '排队中', nextActor: 'being', stateReason: 'Being 负责，还没有开始', checks: 2 }] });
    for (const child of planned.children) await told({ ok: true, ...child });
    const form: string = planned.children[0].item_id;

    // dispatch to itself: no executor starts, the task is 在做 and the Being's move.
    const mine = await told(await atTask('dispatch', { item_id: form, executor: 'self' }));
    expect(mine).toEqual({ ok: true, item_id: form, title: '写表单', label: '在做', nextActor: 'being', stateReason: 'Being 自己在做',
      run_id: expect.stringMatching(/^self_[0-9a-f-]{36}$/), status: 'started', executor: 'self', reused: false, next_step: selfReply });
    expect(native).toEqual([]);

    // here: the task now in its hands, flat, with the number verify takes for each check.
    const here = await told(await atTask('here'));
    expect(here).toEqual({ ok: true, text: expect.stringContaining(`目标：「写表单」（${form}）`), item_id: form, title: '写表单',
      origin: { sceneId: scene.scene_id }, path: [{ title: '做活动报名页', label: '排队中' }, { title: '写表单', label: '在做' }],
      checks: [{ check: 1, criterionId: expect.stringMatching(/^crit_/), text: '必填项有校验', result: 'pending' }],
      label: '在做', nextActor: 'being', stateReason: 'Being 自己在做', others: { queued: 2, doing: 0, waitingPerson: 0, waitingOthers: 0 } });

    // verify: one check judged.
    const judged = await told(await atTask('verify', { item_id: form, check: 1, result: 'pass', evidence: 'npm test -- form，exit 0' }));
    expect(judged).toEqual({ ok: true, item_id: form, title: '写表单', label: '在做', nextActor: 'being', stateReason: 'Being 自己在做',
      check: 1, criterionId: here.checks[0].criterionId, result: 'pass', verdictSummary: { pass: 1, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: 1 } });

    // board: one row a task, under the same names.
    const board = await atTask('board', {});
    replies.push(board);
    expect(board).toMatchObject({ ok: true, view: 'open' });
    expect(board.items.map((entry: Reply) => Object.keys(entry))).toEqual(Array(3).fill(['item_id', 'title', 'label', 'nextActor', 'stateReason', 'owner', 'goal', 'checks']));
    expect(board.items.find((entry: Reply) => entry.item_id === form)).toEqual({ item_id: form, title: '写表单', label: '在做', nextActor: 'being', stateReason: 'Being 自己在做', owner: 'Being', goal: null, checks: 1 });
    expect((await atTask('board', { view: 'mine' })).items).toHaveLength(3);

    // end: where the task goes.
    const ended = await told(await atTask('end', { item_id: form, outcome: 'done', reason: '表单写好了' }));
    expect(ended).toEqual({ ok: true, item_id: form, title: '写表单', label: '已做完', nextActor: 'nobody', stateReason: '已做完', outcome: 'done', handle: null });

    // dispatch to an executor: the same verb, and the run is the executor's.
    const forCodex = await told(await atTask('note', { title: '导出报名名单', checks: ['导出的表能打开'], projectId: project.id, executor: 'codex' }));
    const sent = await told(await atTask('dispatch', { item_id: forCodex.item_id, instruction: '表头用中文' }));
    expect(sent).toEqual({ ok: true, item_id: forCodex.item_id, title: '导出报名名单', label: '在做', nextActor: 'executor', stateReason: expect.any(String),
      run_id: 'agent_codex_n1', executor: 'codex', reused: false, next_step: workDispatchReply });
    expect(native).toHaveLength(1);
    expect(native[0].brief).toContain('表头用中文');

    // One value has one name: no answer calls the task `id` or `work_id`, the state `uiState`, or the run `task_id`.
    const used = new Set(replies.flatMap(keys));
    for (const other of ['id', 'work_id', 'work_url', 'uiState', 'task_id', 'number', 'held', 'count']) expect(used.has(other), other).toBe(false);
  });

  it('answer the manual with no verb and with help, and refuse what they do not know by saying what they take', async () => {
    const { atTask, network, stored } = await service();
    expect(await network.task('')).toBe(taskManual);
    expect(await network.task('help')).toBe(taskManual);
    expect(await atTask('claim', { item_id: 'work_x' })).toEqual({ ok: false, error: { code: 'invalid_argument', message: '没有 @task claim。' },
      next_action: `动词只有 ${Object.keys(taskVerbs).join('、')}，用法看 @task help`, retryable: false });
    // The old name of the checks is not dropped in silence: that would make a task with no check and say nothing.
    expect(await atTask('note', { title: '做报名页', acceptanceCriteria: ['能打开'] })).toEqual({ ok: false, error: { code: 'invalid_argument', message: '@task note 不收这些字段：acceptanceCriteria。' },
      next_action: `@task note 能填的字段：${taskVerbs.note.join('、')}`, retryable: false });
    expect(await atTask('here', { other: 'work_x' })).toMatchObject({ ok: false, next_action: '@task here 不带字段' });
    expect(JSON.parse(await network.task('note 做报名页'))).toEqual({ ok: false, error: { code: 'invalid_argument', message: '@task note 后面要跟一个 JSON 对象。' },
      next_action: '照 @task help 里那个动词的例子改', retryable: false });
    expect(await atTask('end', { item_id: 'work_none', outcome: 'done' })).toMatchObject({ ok: false, error: { code: 'not_found', message: '任务不存在："work_none"' }, retryable: false });
    expect((await stored()).items).toEqual([]);
  });

  it('here without fields reports the current task; with item_id it gives a working command to read that task', async () => {
    const { atTask, network } = await service();
    const noted = await atTask('note', { title: '找回报名页', checks: ['报名页能打开'] });
    await atTask('dispatch', { item_id: noted.item_id, executor: 'self' });
    expect(await atTask('here')).toMatchObject({ ok: true, item_id: noted.item_id, title: '找回报名页', checks: [{ check: 1, text: '报名页能打开' }] });
    const refused = await atTask('here', { item_id: noted.item_id });
    expect(refused).toEqual({ ok: false, error: { code: 'invalid_argument', message: '@task here 不收这些字段：item_id。' },
      next_action: '@task here 不带字段；要看某件任务用 @work <task_id>，把 <task_id> 换成该任务的 item_id', retryable: false });
    const command = refused.next_action.match(/@work <task_id>/)![0].replace('<task_id>', noted.item_id);
    const context = JSON.parse(await network.context(command.slice('@work '.length), undefined, scene.scene_id));
    expect(context.item).toMatchObject({ id: noted.item_id, title: '找回报名页', criteria: [{ text: '报名页能打开' }] });
  });

  it('reach the Being over its command channel, where a refusal is an answer and long arguments fit', async () => {
    const { network, root } = await service();
    const file = path.join(root, 'client.json');
    // As the desktop routes it: the verb `task` goes to `WorkNetwork.task`.
    const server = new ClientCommandServer(file, () => endpoint, (request, signal) => request.verb === 'task' ? network.task(request.args.trim(), signal, request.sceneId) : network.context(request.args, signal, request.sceneId));
    await server.start();
    closers.push(() => server.close());
    const { port, token } = JSON.parse(await readFile(file, 'utf8'));
    const being = async (args: string) => await (await fetch(`http://127.0.0.1:${port}/command`, { method: 'POST', headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ endpoint, verb: 'task', args, sceneId: scene.scene_id }) })).json() as { text?: string; error?: string };
    expect(await being('help')).toEqual({ text: taskManual });
    const checks = Array.from({ length: 20 }, (_, index) => `第 ${index + 1} 条：${'报名页的每一处都要看过'.repeat(8)}`);
    const args = `note ${JSON.stringify({ title: '做活动报名页', checks })}`;
    expect(args.length).toBeGreaterThan(1024);
    expect(JSON.parse((await being(args)).text!)).toMatchObject({ ok: true, label: '排队中', checks: 20 });
    expect(JSON.parse((await being('note {"title":"做报名页","checks":"能打开"}')).text!)).toMatchObject({ ok: false, next_action: taskChecksNextAction });
  });
});

describe('2. checks are an array', () => {
  it('refuses text in one piece with the words to fix it, and takes nothing down', async () => {
    const { atTask, stored } = await service();
    const refused = { ok: false, error: { code: 'invalid_argument', message: 'checks 只收数组：一条检查项一个元素。' },
      next_action: '把验收文字拆成一条条，按数组传：checks:["…","…"]', retryable: false };
    expect(await atTask('note', { title: '做报名页', checks: '手机上能填完\n提交后收到邮件' })).toEqual(refused);
    expect(await atTask('note', { title: '做报名页', checks: { 1: '手机上能填完' } })).toEqual(refused);
    const parent = (await atTask('note', { title: '办年会' })).item_id;
    expect(await atTask('plan', { item_id: parent, children: [{ title: '定场地', checks: ['场地定了'] }, { title: '发邀请', checks: '邀请发了' }] })).toEqual(refused);
    // The child before the refused one was not made either.
    expect((await stored()).items.map(row => row.title)).toEqual(['办年会']);
  });

  it('makes exactly one check of each element, as it was written', async () => {
    const { atTask, item } = await service();
    // A line break or a list mark inside an element does not split it, and does not go.
    const checks = ['1. 手机上能填完', '提交后收到邮件\n（垃圾箱里的不算）', '- 报名名单能导出', '首页有入口'];
    const noted = await atTask('note', { title: '做报名页', checks });
    expect(noted).toMatchObject({ ok: true, checks: 4 });
    expect((await item(noted.item_id)).criteria!.map(criterion => criterion.text)).toEqual(checks);
    for (const size of [1, 7, 20]) {
      const reply = await atTask('note', { title: `${size} 条`, checks: Array.from({ length: size }, (_, index) => `第 ${index + 1} 条`) });
      expect((await item(reply.item_id)).criteria).toHaveLength(size);
    }
    expect(await atTask('note', { title: '太多', checks: Array(21).fill('一条') })).toMatchObject({ ok: false, error: { code: 'invalid_argument' }, next_action: taskChecksNextAction });
    expect(await atTask('note', { title: '有空的', checks: ['能打开', ' '] })).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
  });

  it('takes a task down with no check, and refuses to start it with what S4 answers', async () => {
    const { atTask, item, native, project, events } = await service();
    for (const checks of [undefined, []]) {
      const noted = await atTask('note', { title: '想想年会怎么办', checks, projectId: project.id, executor: 'codex' });
      expect(noted).toEqual({ ok: true, item_id: expect.any(String), title: '想想年会怎么办', label: '排队中', nextActor: 'being', stateReason: '还没有检查项，不能开工', checks: 0, origin: { sceneId: scene.scene_id } });
      expect((await item(noted.item_id)).criteria).toBeUndefined();
      expect(await atTask('dispatch', { item_id: noted.item_id, executor: 'self' })).toEqual(noCheck(noted.item_id));
      expect(await atTask('dispatch', { item_id: noted.item_id })).toEqual(noCheck(noted.item_id));
    }
    expect(native).toEqual([]);
    expect(await events('run_started')).toEqual([]);
  });
});

describe('3. plan', () => {
  it('makes three children in one command, each under the parent with its own checks, and the Being owns them', async () => {
    const { atTask, item, inHand, stored, project } = await service();
    const parent = (await atTask('note', { title: '办年会', checks: ['年会办完了'], projectId: project.id })).item_id;
    const planned = await atTask('plan', { item_id: parent, children: [
      { title: '定场地', goal: '能坐 80 人', checks: ['场地合同签了', '定金付了'] }, { title: '发邀请', checks: ['邀请都发到了'] }, { title: '想想节目' }] });
    expect(planned.children.map((child: Reply) => [child.title, child.checks, child.label, child.nextActor])).toEqual([
      ['定场地', 2, '排队中', 'being'], ['发邀请', 1, '排队中', 'being'], ['想想节目', 0, '排队中', 'being']]);
    const children = await Promise.all((planned.children as Reply[]).map(child => item(child.item_id)));
    expect(children.map(child => [child.parentId, child.projectId, child.owner?.kind, child.criteria?.map(row => row.text) ?? []])).toEqual([
      [parent, project.id, 'being', ['场地合同签了', '定金付了']], [parent, project.id, 'being', ['邀请都发到了']], [parent, project.id, 'being', []]]);
    expect(children[0].goal).toBe('能坐 80 人');
    expect((await stored()).items).toHaveLength(4);
    // None of them is in the Being's hands for having been taken down: the turn gate has nothing to ask about.
    expect(await atTask('here')).toEqual({ ok: true, text: '另外：排队 4 件，在做 0 件，等人 0 件，等别人 0 件', others: { queued: 4, doing: 0, waitingPerson: 0, waitingOthers: 0 } });

    // Without item_id it is the task in the Being's hands that is split.
    expect(await atTask('plan', { children: [{ title: '订蛋糕', checks: ['蛋糕订了'] }] })).toMatchObject({ ok: false, error: { code: 'invalid_argument', message: '手上没有任务，要写明拆的是哪一件。' }, retryable: false });
    const held = await inHand('布置会场');
    const split = await atTask('plan', { children: [{ title: '挂横幅', checks: ['横幅挂好了'] }] });
    expect(split).toMatchObject({ ok: true, item_id: held, children: [{ title: '挂横幅', checks: 1 }] });
    expect((await item(split.children[0].item_id)).parentId).toBe(held);
    // A child takes title, goal and checks, and nothing else.
    expect(await atTask('plan', { item_id: parent, children: [{ title: '订车', parent: held }] })).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
    expect(await atTask('plan', { item_id: parent, children: [] })).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
    expect(await atTask('plan', { item_id: 'work_none', children: [{ title: '订车' }] })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('4. verify', () => {
  it('judges the same check by its number and by its ID', async () => {
    const { atTask, item, stored } = await service();
    const id: string = (await atTask('note', { title: '做报名页', checks: ['手机上能填完', '提交后收到邮件', '报名名单能导出'] })).item_id;
    // Nothing to judge yet: the Being has not done anything it could hand in.
    expect(await atTask('verify', { item_id: id, check: 2, result: 'pass', evidence: 'exit 0' })).toEqual({ ok: false, error: { code: 'version_conflict', message: '这个任务还没有交出成果，不能记录判定。' },
      next_action: `自己做的：先 @task dispatch {"item_id":"${id}","executor":"self"}，做完再判；派给执行器的：等它交回成果再判`, retryable: false });
    await atTask('dispatch', { item_id: id, executor: 'self' });
    const second = (await item(id)).criteria![1];
    const byNumber = await atTask('verify', { item_id: id, check: 2, result: 'return', evidence: '邮件没到' });
    const byId = await atTask('verify', { item_id: id, check: second.id, result: 'pass', evidence: '收件箱里有，回执编号 message id 8841' });
    expect(byNumber).toMatchObject({ ok: true, check: 2, criterionId: second.id, result: 'return', verdictSummary: { pass: 0, return: 1, pending: 2, total: 3 } });
    expect(byId).toMatchObject({ ok: true, check: 2, criterionId: second.id, result: 'pass', verdictSummary: { pass: 1, return: 0, pending: 2, total: 3 } });
    const { verdicts } = await stored();
    expect(verdicts!.map(row => [row.criterionId, row.result, row.deliveryVersion, row.source])).toEqual([[second.id, 'return', 1, 'verified'], [second.id, 'pass', 1, 'verified']]);
    // What it did itself was handed in once, as its own report, when it judged the first check.
    expect((await item(id)).deliveries).toMatchObject([{ version: 1, source: 'self_report', files: [] }]);
    expect((await atTask('here')).checks.map((row: Reply) => [row.check, row.result])).toEqual([[1, 'pending'], [2, 'pass'], [3, 'pending']]);

    for (const check of [0, 4, 1.5, 'crit_none', undefined])
      expect(await atTask('verify', { item_id: id, check, result: 'pass', evidence: 'exit 0' })).toMatchObject({ ok: false, error: { code: 'not_found' },
        next_action: 'check 填 1 到 3 的序号，或那条检查项的编号（@task here 里的 criterionId）', retryable: false });
    expect(await atTask('verify', { item_id: id, check: 1, result: 'pass' })).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
    expect((await stored()).verdicts).toHaveLength(2);
  });
});

describe('5. end', () => {
  it('refuses drop without a reason, and with one puts the task back in the queue', async () => {
    const { atTask, item, read } = await service();
    const id: string = (await atTask('note', { title: '做报名页', checks: ['手机上能填完'] })).item_id;
    await atTask('dispatch', { item_id: id, executor: 'self' });
    expect(await atTask('end', { item_id: id, outcome: 'drop' })).toEqual({ ok: false, error: { code: 'invalid_argument', message: '缺少 reason：放回必须写明理由：为什么现在不接着做。' } });
    expect(await atTask('end', { item_id: id, outcome: 'drop', reason: ' ' })).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
    expect(await read(id)).toMatchObject({ label: '在做', activeRun: { taskId: expect.stringMatching(/^self_/) } });
    // The store's word for it is not one of the four.
    expect(await atTask('end', { item_id: id, outcome: 'putback', reason: '先做更急的' })).toEqual({ ok: false, error: { code: 'invalid_argument', message: 'outcome 只能是 done / waiting / ask / drop。' },
      next_action: 'done 是做完，waiting 是在等，ask 是要问，drop 是放回（带 reason）', retryable: false });

    expect(await atTask('end', { item_id: id, outcome: 'drop', reason: '先做更急的' })).toEqual({ ok: true, item_id: id, title: '做报名页', label: '排队中', nextActor: 'being',
      stateReason: '放回排队：先做更急的', outcome: 'drop', handle: null });
    expect(await item(id)).toMatchObject({ lastEnd: { outcome: 'putback', reason: '先做更急的' }, owner: { kind: 'being' } });
    expect((await item(id)).activeRun).toBeUndefined();
  });

  it('takes the other three: done when every check passed, waiting with a handle, ask with a question', async () => {
    const { atTask, read, decisions, person } = await service();
    const id: string = (await atTask('note', { title: '做报名页', checks: ['手机上能填完'] })).item_id;
    await atTask('dispatch', { item_id: id, executor: 'self' });
    // Done needs every check judged. What the Being did itself is handed in by judging, so that is what it is told to do.
    expect(await atTask('end', { item_id: id, outcome: 'done' })).toEqual({ ok: false, error: { code: 'forbidden_boundary', message: '还不能算做完：这件任务的检查项还没有判过。' },
      next_action: '先用 @task verify 逐条判（check 从 1 到 1，证据要能复查），每条都通过再交代 done', retryable: false });
    const asked = await atTask('end', { item_id: id, outcome: 'ask', question: '报名要不要收手机号？', options: [{ label: '收', consequence: '表单多一栏' }, { label: '不收', consequence: '只能发邮件通知' }] });
    expect(asked).toMatchObject({ ok: true, item_id: id, label: '等你', nextActor: 'you', outcome: 'ask', handle: { kind: 'decision' }, decision_id: expect.stringMatching(/^decision_/) });
    expect((await decisions()).map(row => row.id)).toEqual([asked.decision_id]);
    const waiting = await atTask('end', { item_id: id, outcome: 'waiting', decision_id: asked.decision_id });
    expect(waiting).toMatchObject({ ok: true, label: '等你', outcome: 'waiting', handle: { kind: 'decision', ref: asked.decision_id } });
    // S5b 1.6.10: the person answers first. The Being then goes on, judges and says done.
    const answer = (await decisions())[0].options[1].id;
    expect((await person(`decisions/${asked.decision_id}/decide`, 'POST', { choice: answer, decidedBy: '景明' })).status).toBe(200);
    expect(await read(id)).toMatchObject({ label: '排队中', nextActor: 'being' });
    await atTask('dispatch', { item_id: id, executor: 'self' });
    await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: '真机上填了一遍：npm run e2e -- signup，exit 0' });
    expect(await atTask('end', { item_id: id, outcome: 'done', reason: '做好了' })).toMatchObject({ ok: true, label: '已做完', nextActor: 'nobody', outcome: 'done' });
    expect((await read(id)).closed).toMatchObject({ outcome: 'done', by: { kind: 'being' } });
    expect(await decisions()).toMatchObject([{ id: asked.decision_id, status: 'decided', choice: answer }]);
  });
});

describe('6. the manual', () => {
  it('is at most 800 characters, has a line to copy for every verb, and says the five things a Being has to know', () => {
    expect(taskManualCap).toBe(800);
    expect([...taskManual].length).toBeLessThanOrEqual(800);
    const lines = taskManual.split('\n');
    for (const verb of Object.keys(taskVerbs)) expect(lines.filter(line => line.includes(`@task ${verb}`)), verb).not.toEqual([]);
    // The example of each verb that takes fields is a command as it is typed, with JSON that parses and only fields the verb takes.
    for (const verb of ['note', 'plan', 'dispatch', 'verify', 'end'] as const) {
      const example = lines.find(line => line.startsWith(`@task ${verb} {`))!;
      expect(example, verb).toBeDefined();
      const input = JSON.parse(example.slice(`@task ${verb} `.length));
      for (const key of Object.keys(input)) expect(taskVerbs[verb] as readonly string[], `${verb}.${key}`).toContain(key);
    }
    // S5b 1.5: the sentence S5a kept a place for is now the declaration, each of the five values with its one word, and what happens when a dispatch is stopped.
    // S5c 1.7: and that an entry left out is refused.
    for (const said of ['一轮结束前用 @task end 交代', '醒来先 @task here', '状态照抄 label', 'checks 只收数组',
      '入账、拆、派可带 touches:[…] 申报碰什么：irreversible 撤不回的、outward 会被外面看到的、spend 要花钱的、others 会动到别人东西的、ambiguous 歧义；不碰写 touches:[] 带 touches_reason；漏报被拒，补报或带理由。被拦等人拍板。'])
      expect(taskManual).toContain(said);
    expect(taskManual).not.toContain('先 ask 问');
    for (const outcome of ['done', 'waiting', 'ask', 'drop']) expect(taskManual).toContain(outcome);
    // It teaches @task alone.
    expect(taskManual).toContain('@work add-project');
    expect(taskManual).toContain('接回任务原来的对话');
    expect(taskManual).not.toMatch(/putback|criterionId|acceptanceCriteria/);
  });

  it('every example in it works as written, once the task it names exists', async () => {
    const { atTask, network } = await service();
    const example = (verb: string) => taskManual.split('\n').find(line => line.startsWith(`@task ${verb} {`))!.slice('@task '.length);
    const run = async (verb: string, id?: string) => JSON.parse(await network.task(id ? example(verb).replace('"item_id":"…"', `"item_id":"${id}"`) : example(verb), undefined, scene.scene_id));
    const noted = await run('note');
    expect(noted).toMatchObject({ ok: true, title: '做报名页', checks: 1 });
    expect(await run('dispatch', noted.item_id)).toMatchObject({ ok: true, label: '在做', executor: 'self' });
    // plan with no item_id splits the task in the Being's hands.
    expect(await run('plan')).toMatchObject({ ok: true, item_id: noted.item_id, children: [{ title: '写表单', checks: 1 }] });
    expect(await run('verify', noted.item_id)).toMatchObject({ ok: true, check: 1, result: 'pass' });
    expect(await run('end', noted.item_id)).toMatchObject({ ok: true, label: '排队中', outcome: 'drop' });
    expect(await atTask('here')).toMatchObject({ ok: true });
    expect(await atTask('board')).toMatchObject({ ok: true, view: 'open' });
  });

  it('is the only usage a Being reads: the long English one is in no source file, no scene notice, no slash context and no @work answer', async () => {
    const old = '@work agents lists executors';
    const sources = (readdirSync('desktop', { recursive: true }) as string[]).filter(file => /\.(?:ts|tsx|mjs|json|md)$/.test(file));
    expect(sources.length).toBeGreaterThan(200);
    expect(sources.filter(file => readFileSync(path.join('desktop', file), 'utf8').includes(old))).toEqual([]);

    const { network, task, inHand } = await service();
    await inHand('做报名页');
    const item = await task('订会议室');
    const link = `[@订会议室](beings://work/${item}#state=doing)`;
    const read = [
      withScenePortalNotice('你好', scene),
      withComposerCommandContext('/work 帮我建一个任务', false, undefined, undefined, scene.scene_id),
      withComposerCommandContext(`看看 ${link}`, false, undefined, undefined, scene.scene_id),
      withComposerCommandContext('请接管这项 Work 任务。', false, undefined, undefined, scene.scene_id, { itemId: item, id: 'dispatch-1' }),
      withComposerCommandContext('做得怎么样了', false, undefined, undefined, scene.scene_id, undefined, true),
      await network.context(''), await network.context('projects'), await network.context('agents'), await network.context(item), await network.context('here {}'), await network.context('board {}'),
      await network.task('here'), await network.task('board'), await network.task('help'),
    ];
    for (const text of read) {
      expect(text).not.toContain(old);
      expect(text).not.toMatch(/@work \w[\w-]* (?:lists|reads|accepts|starts|returns|registers|marks|makes|gives|says|adds|judges|asks) /);
    }
    expect(JSON.parse(await network.context(''))).not.toHaveProperty('usage');
  });
});

describe('7. what the gate, the scheduler and 我在哪 tell a Being', () => {
  it('names @task and never @work, in the words as they are written and as a chat carries them', async () => {
    const { atTask, command, queued, inHand, say, settled, behave, sent, clientSent, events } = await service();
    expect(gateMessage('做活动报名页', 'work_1', 1)).toContain('请用 @task end 交代：done 做完（附可复查证据）/ waiting 在等（附执行编号、决定编号或时间）/ ask 要问（附问题和至少两个选项）/ drop 放回（附理由）。');
    for (const text of [gateMessage('做活动报名页', 'work_1', 1), gateMessage('做活动报名页', 'work_1', 2), scheduleMessage('next', '订会议室'), scheduleMessage('due', '订会议室')]) expect(text).not.toContain('@work');

    const next = await queued('订会议室');
    const held = await inHand('做活动报名页');
    expect((await command('gate', { turn_start_seq: 0 })).prompt).toBe('你手上有『做活动报名页』在进行，这一轮结束前要交代：做完、在等、要问，还是放回？用 @task end。');
    // A turn that leaves the task open is stopped; the Being then does what the gate message says, with @task alone.
    behave(async message => {
      const id = hereItem(message);
      if (!id || !clientSent().includes(message)) return;
      if (id === next) return void await atTask('end', { item_id: id, outcome: 'drop', reason: '今天订不了' });
      await atTask('dispatch', { item_id: id, executor: 'self' });
      await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: 'npm test，exit 0' });
      await atTask('end', { item_id: id, outcome: 'done', reason: '做好了' });
    });
    await say('报名页做得怎么样了？');
    await settled();
    expect(clientSent().map(message => message.split('\n').at(-1)!.slice(0, 7))).toEqual(['【回合结束闸】', '【排程】下一件']);
    expect((await events('turn_ended')).map(event => [event.workId, event.outcome])).toContainEqual([held, 'done']);
    // Everything the Being was sent, 我在哪 in front of it included.
    expect(sent).toHaveLength(3);
    for (const message of sent) expect(message).not.toContain('@work');
    expect(sent[1]).toContain('请用 @task end 交代');
    for (const here of [await atTask('here'), await command('here')]) expect(here.text).not.toContain('@work');
    // What a refusal of the three says to do next: the verb of @task where there is one.
    expect((await events('gate_message_sent'))[0].detail).toContain('@task end');
  });
});

describe('8. a rule that would start a task with no check (REPORT-S4 7.3)', () => {
  const wakeup = { kind: 'children_done', executor: 'codex', instruction: '接着办' };

  it('stops at the first try with one event, is not tried again, and runs once a check is added and the rule is opened again', async () => {
    const { atTask, command, task, person, patrol, item, read, row, events, native, project } = await service();
    /** A parent with no check that is to start by itself once its one child is done, and that child done. */
    const ready = async (parent: string) => {
      const child = await task('定场地', { projectId: project.id, parentId: parent });
      expect((await person(`items/${child}/complete`, 'POST', { source: 'human_confirmed' })).status).toBe(200);
      expect((await person(`items/${parent}/automation`, 'POST', { scene_id: scene.scene_id, wakeup })).status).toBe(200);
    };
    const stops = async (id: string) => (await events()).filter(event => event.workId === id && event.title === workNoCheckStop);

    // The Being's own task.
    const own: string = (await atTask('note', { title: '办年会', projectId: project.id })).item_id;
    await ready(own);
    expect(await read(own)).toMatchObject({ label: '排队中', nextActor: 'being', stateReason: '还没有检查项，不能开工', wakeup: { status: 'armed' } });
    await patrol();
    expect(await stops(own)).toMatchObject([{ type: 'run_failed_to_start', cause: { kind: 'system', ref: 'wakeup' },
      detail: '加上检查项以后，这条规则要重新打开才会再试：Being 用 @work automate，人在任务页的自动规则里重新启用。' }]);
    expect(await item(own)).toMatchObject({ runIds: [], wakeup: { status: 'failed', error: workNoCheckStop } });
    expect(await read(own)).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: '自动开跑停下：这件事还没有检查项' });
    expect(await atTask('board')).toMatchObject({ items: [{ item_id: own, label: '排队中', nextActor: 'being', stateReason: workNoCheckStop }] });
    // No patrol tries again: still one event, nothing sent to the executor.
    for (let round = 0; round < 5; round++) await patrol();
    expect(await stops(own)).toHaveLength(1);
    expect((await events('run_failed_to_start')).filter(event => event.workId === own)).toHaveLength(1);
    expect(native).toEqual([]);

    // A check alone does not start it: the rule stays stopped until it is opened again.
    await command('criteria', { item_id: own, text: '年会办完了' });
    await patrol();
    expect(native).toEqual([]);
    // S5b 1.6.9: the reason goes on saying that the rule is stopped, for as long as it is.
    expect(await read(own)).toMatchObject({ label: '排队中', nextActor: 'being', stateReason: `Being 负责，还没有开始；${workRuleStopped}`, wakeup: { status: 'failed' } });
    expect(workRuleStopped).toBe('自动规则还停着，要重新打开才会再试');
    expect(await row(own)).toMatchObject({ stateReason: `Being 负责，还没有开始；${workRuleStopped}` });
    // The Being opens it again with @work automate, and the next patrol starts the task.
    await command('automate', { item_id: own, wakeup });
    expect((await item(own)).wakeup).toMatchObject({ status: 'armed' });
    await patrol();
    expect(native).toHaveLength(1);
    expect(await read(own)).toMatchObject({ label: '在做', nextActor: 'executor', runIds: [native[0].id] });
    expect((await read(own)).stateReason).not.toContain(workRuleStopped);
    expect(await stops(own)).toHaveLength(1);
  });

  it('reads 等你 when a person owns the task and 待认领 when nobody does (S5b 1.6.8), and the person opens the rule again on the page', async () => {
    const { atTask, task, person, patrol, read, events, native, project } = await service();
    const mine = await task('办年会', { projectId: project.id, acceptanceCriteria: '' });
    await person(`items/${mine}/owner`, 'POST', { kind: 'human', display: '景明', reason: '年会我自己盯' });
    const nobody = await task('办团建', { projectId: project.id, acceptanceCriteria: '' });
    for (const parent of [mine, nobody]) {
      const child = await task('定场地', { projectId: project.id, parentId: parent });
      await person(`items/${child}/complete`, 'POST', { source: 'human_confirmed' });
      expect((await person(`items/${parent}/automation`, 'POST', { scene_id: scene.scene_id, wakeup })).status).toBe(200);
    }
    for (let round = 0; round < 3; round++) await patrol();
    expect(await read(mine)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '自动开跑停下：这件事还没有检查项' });
    // A task nobody owns waits for nobody. It is not the person's move: it is unclaimed, and says so.
    expect(await read(nobody)).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '自动开跑停下：这件事还没有检查项；待认领，还没有人负责' });
    expect((await read(nobody)).owner).toBeUndefined();
    expect(((await atTask('board', { view: 'unclaimed' })).items as Reply[]).map(entry => [entry.item_id, entry.label, entry.nextActor, entry.owner])).toEqual([[nobody, '待认领', 'nobody', '待认领']]);
    for (const parent of [mine, nobody]) expect((await events()).filter(event => event.workId === parent && event.title === workNoCheckStop)).toHaveLength(1);
    expect(native).toEqual([]);

    // The person adds a check and turns the rule on again: the page's own two requests.
    expect((await person(`items/${mine}/criteria`, 'POST', { text: '年会办完了' })).status).toBe(201);
    await patrol();
    expect(native).toEqual([]);
    expect((await person(`items/${mine}/automation`, 'POST', { scene_id: scene.scene_id, wakeup })).status).toBe(200);
    await patrol();
    expect(native).toHaveLength(1);
    expect(await read(mine)).toMatchObject({ label: '在做', nextActor: 'executor' });
    // The other one still waits for its check, and for someone to take it.
    expect(await read(nobody)).toMatchObject({ label: '待认领', nextActor: 'nobody', stateReason: `${workNoCheckStop}；待认领，还没有人负责` });
  });
});

// SPEC-S5b 1.6: what REPORT-S5a section 8 left to be decided, as it was decided. 1.6.1 is the Portal's Rust test, 1.6.5 is in
// work-ui.test.ts, and 1.6.8 is the second test of section 8 above.
describe('9. what S5a left open (SPEC-S5b 1.6)', () => {
  it('1.6.3 note with an item_id adds checks to a task that exists, by the rules of a new one, and changes nothing else of it', async () => {
    const { atTask, item, events, project } = await service();
    const id: string = (await atTask('note', { title: '想想年会怎么办', goal: '年底前办完', projectId: project.id, priority: 'high' })).item_id;
    const before = await item(id);
    expect(await atTask('dispatch', { item_id: id, executor: 'self' })).toEqual(noCheck(id));

    // The command the refusal names, with the checks filled in.
    expect(await atTask('note', { item_id: id, checks: ['场地定了', '邀请发了'] })).toEqual({ ok: true, item_id: id, title: '想想年会怎么办', label: '排队中', nextActor: 'being',
      stateReason: 'Being 负责，还没有开始', checks: 2, added: 2 });
    const { criteria, updatedAt: _after, ...rest } = await item(id);
    const { updatedAt: _before, ...was } = before;
    expect(criteria!.map(row => row.text)).toEqual(['场地定了', '邀请发了']);
    expect(rest).toEqual(was);
    expect((await events('work_updated')).filter(event => event.workId === id).map(event => [event.title, event.actor.kind])).toEqual([['新增检查项：场地定了', 'being'], ['新增检查项：邀请发了', 'being']]);
    // They are added behind the ones that are there, and the answer counts all of them.
    expect(await atTask('note', { item_id: id, checks: ['节目排好了'] })).toMatchObject({ ok: true, checks: 3, added: 1 });
    expect((await item(id)).criteria!.map(row => row.text)).toEqual(['场地定了', '邀请发了', '节目排好了']);

    // An array only, each element a sentence, and at least one.
    expect(await atTask('note', { item_id: id, checks: '再加一条' })).toEqual({ ok: false, error: { code: 'invalid_argument', message: 'checks 只收数组：一条检查项一个元素。' }, next_action: taskChecksNextAction, retryable: false });
    expect(await atTask('note', { item_id: id, checks: ['能打开', ' '] })).toMatchObject({ ok: false, error: { code: 'invalid_argument', message: 'checks 最多 20 条，每条是一句不超过 400 字节的文字。' } });
    const onlyChecks = `只带 item_id 和 checks：@task note {"item_id":"${id}","checks":["…"]}`;
    for (const none of [{ item_id: id }, { item_id: id, checks: [] }])
      expect(await atTask('note', none)).toEqual({ ok: false, error: { code: 'invalid_argument', message: '没有要加的检查项：checks 至少一条。' }, next_action: onlyChecks, retryable: false });
    // Nothing else of the task is changed this way.
    expect(await atTask('note', { item_id: id, title: '改个名', priority: 'low', checks: ['蛋糕订了'] })).toEqual({ ok: false,
      error: { code: 'invalid_argument', message: '带 item_id 的 @task note 只给已有任务补检查项，不改别的：title、priority 不收。' }, next_action: onlyChecks, retryable: false });
    expect(await atTask('note', { item_id: 'work_none', checks: ['蛋糕订了'] })).toMatchObject({ ok: false, error: { code: 'not_found' } });

    // Twenty at most, counting the ones that are there. One too many adds none of them.
    const more = (count: number) => Array.from({ length: count }, (_, index) => `第 ${index + 4} 条`);
    expect(await atTask('note', { item_id: id, checks: more(18) })).toEqual({ ok: false, error: { code: 'invalid_argument', message: '这件任务已有 3 条检查项，再加 18 条就超过 20 条了。' },
      next_action: '最多还能加 17 条；检查项只能加不能改，挑最要紧的加', retryable: false });
    expect((await item(id)).criteria).toHaveLength(3);
    expect(await atTask('note', { item_id: id, checks: more(17) })).toMatchObject({ ok: true, checks: 20, added: 17 });
    expect(await atTask('note', { item_id: id, checks: ['第 21 条'] })).toMatchObject({ ok: false, error: { message: '这件任务已有 20 条检查项，再加 1 条就超过 20 条了。' }, next_action: '最多还能加 0 条；检查项只能加不能改，挑最要紧的加' });
    expect((await item(id)).criteria).toHaveLength(20);

    // It can start now. Without an item_id, note is what it was: a new task.
    expect(await atTask('dispatch', { item_id: id, executor: 'self' })).toMatchObject({ ok: true, label: '在做' });
    expect(await atTask('note', { title: '订蛋糕', checks: ['蛋糕订了'] })).toMatchObject({ ok: true, item_id: expect.not.stringMatching(id), checks: 1 });
  });

  it('1.6.3 every refusal for want of a check names @task note with the task filled in, and none names @work criteria, claim or deliver', async () => {
    const { atTask, command, inHand, task, read } = await service();
    const id = await inHand('想想年会怎么办', { acceptanceCriteria: '' });
    const add = `@task note {"item_id":"${id}","checks":["…"]}`;
    expect(await atTask('dispatch', { item_id: id, executor: 'self' })).toEqual(noCheck(id));
    expect(await atTask('end', { item_id: id, outcome: 'done' })).toEqual({ ok: false, error: { code: 'forbidden_boundary', message: `没有检查项，不能算做完。先用 ${add} 写下怎么算做完，交出成果并逐条判定，再交代做完。` } });
    await command('deliver', { item_id: id, summary: '想了三个方案' });
    expect(await atTask('end', { item_id: id, outcome: 'waiting', human_check: true })).toEqual({ ok: false, error: { code: 'invalid_argument', message: `这个任务没有检查项，没有可以请人逐条看的。先用 ${add} 加检查项。` } });
    // No claim is needed: giving a task nobody owns to itself is how the Being takes it, and that is what it is told.
    const unowned = await task('订场地');
    expect(await atTask('end', { item_id: unowned, outcome: 'drop', reason: '不是我的' })).toEqual({ ok: false, error: { code: 'forbidden_boundary',
      message: `这个任务的负责人是待认领，还不是你。先用 @task dispatch {"item_id":"${unowned}","executor":"self"} 派给自己（待认领的任务这样就归你），再交代它的去向。` } });
    expect(await atTask('dispatch', { item_id: unowned, executor: 'self' })).toMatchObject({ ok: true, label: '在做', nextActor: 'being' });
    expect((await read(unowned)).owner).toMatchObject({ kind: 'being', reason: '派给自己，认领了这件任务' });
    expect(await atTask('end', { item_id: unowned, outcome: 'drop', reason: '先做急的' })).toMatchObject({ ok: true, label: '排队中' });

    const sources = (readdirSync('desktop', { recursive: true }) as string[]).filter(file => /\.(?:ts|tsx)$/.test(file));
    expect(sources.filter(file => /@work (?:criteria|claim|deliver)/.test(readFileSync(path.join('desktop', file), 'utf8')))).toEqual([]);
  });

  it('1.6.4 the first check a Being judges on what it did itself needs evidence, which is the delivery; the done gate is as strict as it was', async () => {
    const { atTask, item, stored, events } = await service();
    const id: string = (await atTask('note', { title: '做报名页', checks: ['手机上能填完', '提交后收到邮件'] })).item_id;
    await atTask('dispatch', { item_id: id, executor: 'self' });
    const missing = (check: number, result: string) => ({ ok: false, error: { code: 'invalid_argument', message: '自己做的任务，第一次判要带 evidence：一句不超过 400 字节的话，写做了什么、在哪能看到。这句话登记成第 1 版成果。' },
      next_action: `补上 evidence 再发一次：@task verify {"item_id":"${id}","check":${check},"result":"${result}","evidence":"做了什么、在哪能看到"}`, retryable: false });
    expect(await atTask('verify', { item_id: id, check: 1, result: 'pass' })).toEqual(missing(1, 'pass'));
    expect(await atTask('verify', { item_id: id, check: 2, result: 'return', evidence: '  ' })).toEqual(missing(2, 'return'));
    expect(await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: 42 })).toEqual(missing(1, 'pass'));
    // 400 bytes at most: 134 Chinese characters are 402.
    expect(Buffer.byteLength('写'.repeat(134))).toBe(402);
    expect(await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: '写'.repeat(134) })).toEqual(missing(1, 'pass'));
    // A result that is none is refused before anything is handed in, too.
    expect(await atTask('verify', { item_id: id, check: 1, result: 'ok', evidence: '表单写好了' })).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
    // Not one of the refusals registered a delivery or a verdict.
    expect(await item(id)).not.toHaveProperty('deliveries');
    expect(await item(id)).not.toHaveProperty('latestDelivery');
    expect((await stored()).verdicts).toEqual([]);
    expect(await events('delivery_ready')).toEqual([]);

    // With it, the sentence is the delivery: the Being's own report, in its own words.
    const evidence = `${'写'.repeat(133)}a`;
    expect(Buffer.byteLength(evidence)).toBe(400);
    expect(await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence })).toMatchObject({ ok: true, check: 1, result: 'pass', verdictSummary: { pass: 1, pending: 1, total: 2 } });
    expect((await item(id)).deliveries).toEqual([{ id: expect.stringMatching(/^delivery_/), version: 1, at: expect.any(Number), summary: evidence, files: [], source: 'self_report', registeredBy: 'being' }]);
    expect((await events('delivery_ready')).map(event => [event.workId, event.source, event.deliveryVersion, event.detail])).toEqual([[id, 'self_report', 1, evidence]]);
    expect((await stored()).verdicts).toMatchObject([{ deliveryVersion: 1, result: 'pass', evidence, source: 'verified' }]);
    // The next check is judged on that delivery. It is handed in once.
    expect(await atTask('verify', { item_id: id, check: 2, result: 'pass', evidence: '收件箱里看到了确认邮件' })).toMatchObject({ ok: true, verdictSummary: { pass: 2, total: 2 } });
    expect((await item(id)).deliveries).toHaveLength(1);

    // Both checks passed on the Being's word alone, with nothing in it another reader could check again: not done.
    expect(await atTask('end', { item_id: id, outcome: 'done' })).toMatchObject({ ok: false, error: { code: 'missing_evidence_source',
      message: expect.stringContaining('第 1 条「手机上能填完」的证据里没有可以复查的东西；第 2 条「提交后收到邮件」的证据里没有可以复查的东西') } });
    expect((await item(id)).closed).toBeUndefined();
    await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: 'npm run e2e -- signup，exit 0' });
    await atTask('verify', { item_id: id, check: 2, result: 'pass', evidence: '确认邮件的回执编号 message id 8841' });
    expect(await atTask('end', { item_id: id, outcome: 'done', reason: '做好了' })).toMatchObject({ ok: true, label: '已做完' });
  });

  it('1.6.5 the working directory of a task is changed with the request the page sends when 要做什么 is edited', async () => {
    const { task, person, read, events, project, root, network } = await service();
    const id = await task('做报名页', { projectId: project.id });
    const second = path.join(root, 'second');
    await mkdir(second);
    const other = await (await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: second }) }))).json() as { id: string };
    const { title, description, executor, priority, labels, dueDate, parentId } = await read(id);
    const fields = { title, description, executor, priority, labels, dueDate, parentId, goal: '', specification: '', nonGoals: [], expectedVersion: 1 };
    expect(await read(id)).not.toHaveProperty('workdirPolicy');
    expect((await person(`items/${id}`, 'PATCH', { ...fields, projectId: project.id, workdirPolicy: 'isolated' })).body).toMatchObject({ projectId: project.id, workdirPolicy: 'isolated' });
    expect((await person(`items/${id}`, 'PATCH', { ...fields, projectId: other.id, workdirPolicy: 'project' })).body).toMatchObject({ projectId: other.id, workdirPolicy: 'project' });
    expect((await person(`items/${id}`, 'PATCH', { ...fields, projectId: other.id, workdirPolicy: 'none' })).body).toMatchObject({ projectId: other.id, workdirPolicy: 'none' });
    expect((await events('work_updated')).filter(event => event.workId === id)).toHaveLength(3);
    expect(await person(`items/${id}`, 'PATCH', { ...fields, projectId: other.id, workdirPolicy: 'elsewhere' })).toMatchObject({ status: 400 });
  });

  it('1.6.7 the usage a Being is given is in Chinese and names @task, /work teaches @task alone, and a refusal names a verb of @task where there is one', async () => {
    const { network, atTask, being, task, root } = await service();
    const projects = JSON.parse(await network.context('projects'));
    const added = JSON.parse(await network.context(`add-project ${JSON.stringify({ directory: path.join(root, 'second'), create: true })}`));
    expect(projects.usage).toBe('往项目里记任务：@task note {"title":"…","projectId":"<项目的 id>","checks":["…"]}；任务的状态看 @task board。');
    expect(added.usage).toBe('用返回的 project.id 往这个项目里记任务：@task note {"title":"…","projectId":"<project.id>","checks":["…"]}，再用 @task dispatch 一件件派出。');
    // What the usage says works as it says: a task is taken down in the project that was just added.
    expect(await atTask('note', { title: '做报名页', projectId: added.project.id, checks: ['能打开'] })).toMatchObject({ ok: true, checks: 1 });
    const sources = (readdirSync('desktop', { recursive: true }) as string[]).filter(file => /\.(?:ts|tsx)$/.test(file));
    expect(sources.filter(file => /usage: 'Use /.test(readFileSync(path.join('desktop', file), 'utf8')))).toEqual([]);

    const slash = withComposerCommandContext('/work 帮我建一个任务', false, undefined, undefined, scene.scene_id);
    expect(slash).toContain(taskManual);
    expect(slash).toContain('@work add-project');
    const scope = readFileSync('desktop/renderer/app/components/work.tsx', 'utf8').split('\n').filter(line => line.includes('scope: `Work'));
    expect(scope).toHaveLength(1);
    expect(scope[0]).toContain('通过 portal_exec 的 @task 命令记任务、派发、判定和交代去向，用法看 @task help');
    expect(scope[0]).not.toContain('@work');

    // Refusals that used to name @work wait, claim and deliver.
    const id = await task('订场地');
    expect(await being(`items/${id}/cancel`, 'POST', { reason: '不办了' })).toEqual({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary',
      message: '取消任务要由人来做。你可以用 @task end 的 ask 问人要不要取消，写明为什么建议取消。' } } });
    const mine: string = (await atTask('note', { title: '写周报', checks: ['三件事都写了'] })).item_id;
    await atTask('dispatch', { item_id: mine, executor: 'self' });
    await atTask('verify', { item_id: mine, check: 1, result: 'return', evidence: '只写了两件' });
    expect((await being(`items/${mine}/end`, 'POST', { outcome: 'done' })).body.error.message).toBe('还不能算做完：第 1 条「三件事都写了」被退回。每条检查项对第 1 版成果都要有「通过」的判定。');
    const none: string = (await atTask('note', { title: '写月报', checks: ['写完了'] })).item_id;
    expect((await being(`items/${none}/end`, 'POST', { outcome: 'done' })).body.error.message).toBe(
      '还不能算做完：第 1 条「写完了」还没有判定。还没有成果：派给执行器的等它交回；自己做的用 @task verify 判第一条，带上 evidence（做了什么、在哪能看到），那句话登记成第 1 版成果。');
  });

  it('1.6.9 a handoff rule that stops for want of a check reads like a wake-up that did, and the reason keeps saying so once there is a check', async () => {
    const { atTask, person, patrol, read, item, events, native, project } = await service();
    const handoff = { executor: 'codex', instruction: '复查一遍' };
    const stopped = async (title: string, owner?: object) => {
      const id: string = (await atTask('note', { title, projectId: project.id })).item_id;
      if (owner) expect((await person(`items/${id}/owner`, 'POST', owner)).status).toBe(200);
      // A handoff follows a delivery, and this one was handed in without a run.
      expect((await person(`items/${id}/deliveries`, 'POST', { summary: '初稿写好了' })).status).toBe(201);
      expect(await read(id)).toMatchObject({ label: '等你检查', stateReason: '第 1 版成果已就绪，等你检查' });
      expect((await person(`items/${id}/automation`, 'POST', { scene_id: scene.scene_id, handoff })).status).toBe(200);
      return id;
    };
    const own = await stopped('写周报');
    const theirs = await stopped('写月报', { kind: 'human', display: '景明', reason: '月报我自己写' });
    const nobody = await stopped('写年报', { kind: 'unclaimed', reason: '还没定谁写' });
    for (let round = 0; round < 3; round++) await patrol();
    for (const id of [own, theirs, nobody]) {
      expect(await item(id)).toMatchObject({ handoff: { status: 'failed', error: workNoCheckStop }, runIds: [] });
      expect((await events('run_failed_to_start')).filter(event => event.workId === id).map(event => [event.title, event.cause])).toEqual([[workNoCheckStop, { kind: 'system', ref: 'handoff' }]]);
    }
    // The three readings a stopped wake-up has (section 8), now for a handoff.
    expect(await read(own)).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: workNoCheckStop });
    expect(await read(theirs)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: workNoCheckStop });
    expect(await read(nobody)).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: `${workNoCheckStop}；待认领，还没有人负责` });
    expect(native).toEqual([]);

    // A check alone does not open the rule again, and the reason says so whatever else it says.
    expect(await atTask('note', { item_id: own, checks: ['三件事都写了'] })).toMatchObject({ ok: true, label: '等你检查', stateReason: `第 1 版成果还有 1 条检查没看；${workRuleStopped}` });
    await patrol();
    expect(native).toEqual([]);
    expect(await read(own)).toMatchObject({ label: '等你检查', stateReason: `第 1 版成果还有 1 条检查没看；${workRuleStopped}`, handoff: { status: 'failed' } });
    // Opened again, the reminder goes and the next patrol starts the handoff.
    expect((await person(`items/${own}/automation`, 'POST', { scene_id: scene.scene_id, handoff })).status).toBe(200);
    expect(await read(own)).toMatchObject({ stateReason: '第 1 版成果还有 1 条检查没看', handoff: { status: 'armed' } });
    await patrol();
    expect(native).toHaveLength(1);
    expect(await read(own)).toMatchObject({ label: '在做', nextActor: 'executor', stateReason: expect.not.stringContaining(workRuleStopped) });
  });

  it('1.6.10 does not take done while a decision on the task is unanswered, and drop takes the question back with the task', async () => {
    const { atTask, read, decisions, person, events } = await service();
    const id: string = (await atTask('note', { title: '做报名页', checks: ['手机上能填完'] })).item_id;
    await atTask('dispatch', { item_id: id, executor: 'self' });
    await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: '真机上填了一遍：npm run e2e -- signup，exit 0' });
    const asked = await atTask('end', { item_id: id, outcome: 'ask', question: '报名要不要收手机号？', options: [{ label: '收', consequence: '表单多一栏' }, { label: '不收', consequence: '只能发邮件通知' }] });
    const [card] = await decisions();
    expect(card).toMatchObject({ id: asked.decision_id, status: 'open' });

    // The Being goes on by itself and would close the task with its question still open.
    await atTask('dispatch', { item_id: id, executor: 'self' });
    expect(await atTask('end', { item_id: id, outcome: 'done', reason: '做好了' })).toEqual({ ok: false, error: { code: 'forbidden_boundary', message: '还不能算做完：这件任务上有 1 张决定卡还没有人答：「报名要不要收手机号？」。' },
      next_action: `等人答：@task end {"item_id":"${id}","outcome":"waiting","decision_id":"${card.id}"}，答了你会被叫醒；不等了就先撤回那张卡：@task end {"item_id":"${id}","outcome":"drop","reason":"…"}，放回时卡随之作废`, retryable: false });
    expect((await read(id)).closed).toBeUndefined();
    expect(await events('work_completed')).toEqual([]);
    // Either thing the refusal names works as it is written. Waiting first:
    expect(await atTask('end', { item_id: id, outcome: 'waiting', decision_id: card.id })).toMatchObject({ ok: true, label: '等你', handle: { kind: 'decision', ref: card.id } });
    expect((await decisions())[0].status).toBe('open');

    // Then drop: the card goes with the task, on the record.
    expect(await atTask('end', { item_id: id, outcome: 'drop', reason: '手机号的事先不问了' })).toMatchObject({ ok: true, label: '排队中', nextActor: 'being' });
    expect(await decisions()).toMatchObject([{ id: card.id, status: 'withdrawn' }]);
    expect((await events('decision_withdrawn')).map(event => [event.workId, event.actor.kind, event.cause, event.title, event.detail])).toEqual([
      [id, 'being', { kind: 'decision', ref: card.id }, '决定作废：报名要不要收手机号？', '任务被放回，这张没有人答的决定卡随之作废。']]);
    // A card that went can be neither answered, deferred nor waited for.
    const gone = { status: 409, body: { ok: false, error: { code: 'already_exists', message: '这张决定卡已经作废：它所在的任务被放回了，问题随之撤回。' } } };
    expect(await person(`decisions/${card.id}/decide`, 'POST', { choice: card.options[0].id, decidedBy: '景明' })).toEqual(gone);
    expect(await person(`decisions/${card.id}/defer`, 'POST', { reason: '再想想', reviewAt: Date.now() + 60_000 })).toEqual(gone);
    expect(await atTask('end', { item_id: id, outcome: 'waiting', decision_id: card.id })).toMatchObject({ ok: false, error: { code: 'invalid_argument', message: expect.stringContaining('这个决定已经作废了') } });

    // With no question open the same done goes through.
    await atTask('dispatch', { item_id: id, executor: 'self' });
    expect(await atTask('end', { item_id: id, outcome: 'done', reason: '做好了' })).toMatchObject({ ok: true, label: '已做完', nextActor: 'nobody' });
    expect((await decisions())[0].status).toBe('withdrawn');
  });
});
