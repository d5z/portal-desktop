import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { ClientCommandServer } from '../desktop/main/chat/client-server';
import { withComposerCommandContext } from '../desktop/renderer/chat/services/composer-command-context';
import { withScenePortalNotice } from '../desktop/shared/scene-portal-context';
import type { SceneTask } from '../desktop/shared/types';
import { workDispatchReply, workNoCheckStop } from '../desktop/shared/work';
import { gateMessage } from '../desktop/shared/work-gate-message';
import { scheduleMessage } from '../desktop/shared/work-schedule-message';
import { taskChecksNextAction, taskManual, taskManualCap, taskVerbs } from '../desktop/shared/work-task';
import { endpoint, hereItem, scene, scheduleFixture } from './work-schedule-fixture';

// S5a: `@task`, the seven verbs a Being works its tasks with, and the one manual that teaches them.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

/** What S4 answers when something is started that has no check. */
const noCheck = { ok: false, error: { code: 'forbidden_boundary', message: '这件事还没有检查项，先用 @work criteria 加至少一条再开工。' },
  next_action: '先用 @work criteria 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」', retryable: false };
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
    expect(await atTask('here', { item_id: 'work_x' })).toMatchObject({ ok: false, next_action: '@task here 不带字段' });
    expect(JSON.parse(await network.task('note 做报名页'))).toEqual({ ok: false, error: { code: 'invalid_argument', message: '@task note 后面要跟一个 JSON 对象。' },
      next_action: '照 @task help 里那个动词的例子改', retryable: false });
    expect(await atTask('end', { item_id: 'work_none', outcome: 'done' })).toMatchObject({ ok: false, error: { code: 'not_found', message: '任务不存在："work_none"' }, retryable: false });
    expect((await stored()).items).toEqual([]);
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
      expect(await atTask('dispatch', { item_id: noted.item_id, executor: 'self' })).toEqual(noCheck);
      expect(await atTask('dispatch', { item_id: noted.item_id })).toEqual(noCheck);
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
    const { atTask, read, decisions } = await service();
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
    await atTask('dispatch', { item_id: id, executor: 'self' });
    await atTask('verify', { item_id: id, check: 1, result: 'pass', evidence: '真机上填了一遍：npm run e2e -- signup，exit 0' });
    expect(await atTask('end', { item_id: id, outcome: 'done', reason: '做好了' })).toMatchObject({ ok: true, label: '已做完', nextActor: 'nobody', outcome: 'done' });
    expect((await read(id)).closed).toMatchObject({ outcome: 'done', by: { kind: 'being' } });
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
    for (const said of ['一轮结束前用 @task end 交代', '醒来先 @task here', '状态照抄 label，不自己措辞', '不可逆、对外发出、花钱、动别人的东西、有两种读法，先 ask 问', 'checks 只收数组'])
      expect(taskManual).toContain(said);
    for (const outcome of ['done', 'waiting', 'ask', 'drop']) expect(taskManual).toContain(outcome);
    // It teaches @task alone.
    expect(taskManual).not.toContain('@work');
    expect(taskManual).not.toMatch(/putback|criterionId|acceptanceCriteria/);
  });

  it('every example in it works as written, once the task it names exists', async () => {
    const { atTask, network } = await service();
    const example = (verb: string) => taskManual.split('\n').find(line => line.startsWith(`@task ${verb} {`))!.slice('@task '.length);
    const run = async (verb: string, id?: string) => JSON.parse(await network.task(id ? example(verb).replace('"item_id":"…"', `"item_id":"${id}"`) : example(verb), undefined, scene.scene_id));
    const noted = await run('note');
    expect(noted).toMatchObject({ ok: true, title: '做报名页', checks: 2 });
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
    const { atTask, command, task, person, patrol, item, read, events, native, project } = await service();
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
    expect(await read(own)).toMatchObject({ label: '排队中', nextActor: 'being', stateReason: 'Being 负责，还没有开始', wakeup: { status: 'failed' } });
    // The Being opens it again with @work automate, and the next patrol starts the task.
    await command('automate', { item_id: own, wakeup });
    expect((await item(own)).wakeup).toMatchObject({ status: 'armed' });
    await patrol();
    expect(native).toHaveLength(1);
    expect(await read(own)).toMatchObject({ label: '在做', nextActor: 'executor', runIds: [native[0].id] });
    expect(await stops(own)).toHaveLength(1);
  });

  it('reads 等你 when a person owns the task or nobody does, and the person opens the rule again on the page', async () => {
    const { task, person, patrol, read, events, native, project } = await service();
    const mine = await task('办年会', { projectId: project.id, acceptanceCriteria: '' });
    await person(`items/${mine}/owner`, 'POST', { kind: 'human', display: '景明', reason: '年会我自己盯' });
    const nobody = await task('办团建', { projectId: project.id, acceptanceCriteria: '' });
    for (const parent of [mine, nobody]) {
      const child = await task('定场地', { projectId: project.id, parentId: parent });
      await person(`items/${child}/complete`, 'POST', { source: 'human_confirmed' });
      expect((await person(`items/${parent}/automation`, 'POST', { scene_id: scene.scene_id, wakeup })).status).toBe(200);
    }
    for (let round = 0; round < 3; round++) await patrol();
    for (const parent of [mine, nobody]) {
      expect(await read(parent)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '自动开跑停下：这件事还没有检查项' });
      expect((await events()).filter(event => event.workId === parent && event.title === workNoCheckStop)).toHaveLength(1);
    }
    expect(native).toEqual([]);

    // The person adds a check and turns the rule on again: the page's own two requests.
    expect((await person(`items/${mine}/criteria`, 'POST', { text: '年会办完了' })).status).toBe(201);
    await patrol();
    expect(native).toEqual([]);
    expect((await person(`items/${mine}/automation`, 'POST', { scene_id: scene.scene_id, wakeup })).status).toBe(200);
    await patrol();
    expect(native).toHaveLength(1);
    expect(await read(mine)).toMatchObject({ label: '在做', nextActor: 'executor' });
    // The other one still waits for its check.
    expect(await read(nobody)).toMatchObject({ label: '等你', stateReason: workNoCheckStop });
  });
});
