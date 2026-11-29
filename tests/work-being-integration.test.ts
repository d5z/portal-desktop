import { expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ClientCommandServer } from '../desktop/main/chat/client-server';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { AgentError, type AgentAdapter } from '../desktop/main/agent-bridge/types';
import type { SceneTask, SubagentTaskDetail } from '../desktop/shared/types';
import type { WorkModelSelection } from '../desktop/shared/work';

it('lets Being discover projects, launch independent executors, continue, cancel and collect complete histories through its authenticated command channel', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-being-')));
  const directories = [path.join(root, '中文 Project-A'), path.join(root, 'Project-B')];
  await Promise.all(directories.map(directory => mkdir(directory)));
  const tasks: SceneTask[] = [];
  const histories = new Map<string, SubagentTaskDetail>();
  const starts: { executor: string; directory: string; message: string; modelSelection?: WorkModelSelection }[] = [];
  let endpoint = 'fixture-being';
  const adapters: AgentAdapter[] = ['codex', 'deepseek'].map(executor => ({
    id: executor, name: executor, status: async () => ({ id: executor, name: executor, available: true, canExecute: true }),
    list: async () => ({ projects: [], tasks: tasks.filter(task => task.executor === executor) }),
    start: async (directory, message, modelSelection) => {
      const nativeId = `${executor}-${starts.length}`;
      const id = `agent_${executor}_${nativeId}`;
      starts.push({ executor, directory, message, modelSelection });
      tasks.push({ id, nativeId, executor, sceneId: '', workdir: directory, brief: message, status: 'running', createdAt: starts.length });
      histories.set(id, { taskId: id, steps: [{ at: 1, kind: 'tool', name: 'read', callId: id, input: 'welcome.html' }, { at: 2, kind: 'tool-result', callId: id, output: '完整中文🙂'.repeat(5000) + 'FIRST_RESULT_END' }] });
      return nativeId;
    },
    read: async id => histories.get(`agent_${executor}_${id}`)!,
    send: async (id, message) => {
      const task = tasks.find(task => task.nativeId === id)!;
      if (task.status === 'running') throw new AgentError('会话正在执行。', 409);
      histories.get(task.id)!.steps.push({ at: 3, kind: 'started', input: message }, { at: 4, kind: 'message', output: 'FOLLOWUP_PRIVATE_MARKER_917' });
    },
    cancel: async id => { tasks.find(task => task.nativeId === id)!.status = 'interrupted'; },
    close: () => {},
  }));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
  network.bridge = new AgentBridge(adapters);
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.sceneIds = () => ['calling-scene'];
  network.chooseProject = async suggested => suggested || null;
  const clientFile = path.join(root, 'client.json');
  const server = new ClientCommandServer(clientFile, () => endpoint, (request, signal) => network.context(request.args, signal, request.sceneId));
  try {
    await server.start();
    const { port, token } = JSON.parse(await readFile(clientFile, 'utf8'));
    const command = async (args: string) => {
      const response = await fetch(`http://127.0.0.1:${port}/command`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ endpoint, verb: 'work', args, sceneId: 'calling-scene' }) });
      expect(response.status).toBe(200);
      return response.json() as Promise<{ text?: string; error?: string }>;
    };
    expect(JSON.parse((await command('add-project')).text!)).toEqual({ cancelled: true });
    for (const directory of directories) await command(`add-project ${JSON.stringify({ directory })}`);
    const projects = JSON.parse((await command('projects')).text!).projects.sort((a: { directory: string }, b: { directory: string }) => directories.indexOf(a.directory) - directories.indexOf(b.directory));
    expect(projects.map((project: { directory: string }) => project.directory)).toEqual(directories);
    expect(JSON.parse((await command('agents')).text!)).toMatchObject([
      { id: 'internal', available: true, canExecute: true }, { id: 'codex' }, { id: 'deepseek' },
    ]);
    const goal = JSON.parse((await command(`create-goal ${JSON.stringify({
      title: '线下活动工具包', outcome: '让志愿者离线查找信息', acceptanceCriteria: ['手机可读'], status: 'active',
    })}`)).text!);
    await command(`link-project ${JSON.stringify({ project_id: projects[1].id, goal_id: goal.id })}`);
    expect((await command(`create ${JSON.stringify({ title: '无效优先级', projectId: projects[1].id, priority: 'invalid' })}`)).error)
      .toContain('请检查工作标题、描述和属性');
    const models = [{ model: 'codex-fixture' }, { provider: 'deepseek-account', model: 'deepseek-fixture' }];
    const planned = await Promise.all(projects.map(async (project: { id: string }, index: number) => {
      const fields = { title: ['生成欢迎页', '生成说明页'][index], description: '生成带分类筛选、计数与空态的自包含 HTML 页面。', projectId: project.id,
        executor: ['codex', 'deepseek'][index], modelSelection: models[index] };
      const payload = JSON.stringify(fields);
      return JSON.parse((await command(`create ${index ? JSON.stringify(payload) : payload}`)).text!);
    }));
    // A new task is queued, and its answer already says what keeps it from starting.
    expect(planned.map(item => [item.uiState, item.label, item.stateReason, item.executor, item.runIds])).toEqual([
      ['queued', '排队中', '还没有检查项，不能开工', 'codex', []], ['queued', '排队中', '还没有检查项，不能开工', 'deepseek', []]]);
    expect(planned[1]).toMatchObject({ priority: 'none', labels: [], dueDate: '', parentId: '' });
    const { modelSelection: _selection, ...legacyFields } = planned[0];
    await command(`update ${JSON.stringify({ ...legacyFields, item_id: planned[0].id })}`);
    expect(starts).toHaveLength(0);
    // Without a check the run is refused and nothing starts. One check each, and the same command goes through.
    const refused = await command(`run ${JSON.stringify({ item_id: planned[0].id, executor: 'codex' })}`);
    expect(refused.error).toContain('"code":"forbidden_boundary"');
    expect(refused.error).toContain('这件事还没有检查项，先用 @work criteria 加至少一条再开工。');
    expect(starts).toHaveLength(0);
    for (const item of planned) expect(JSON.parse((await command(`criteria ${JSON.stringify({ item_id: item.id, text: '页面能离线打开' })}`)).text!))
      .toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'nobody', stateReason: '还没有人认领' });
    const extraInstruction = '志愿者需要离线查看。完成后请用 Markdown 链接列出交付文件。';
    const receipts = await Promise.all(['codex', 'deepseek'].map((executor, index) => {
      const payload = JSON.stringify({ item_id: planned[index].id, executor, ...(index && { request_id: 'after-prior-run', instruction: extraInstruction }) });
      return command(`run ${index ? `'${payload}'` : payload}`);
    }));
    const ids = receipts.map(receipt => JSON.parse(receipt.text!).task_id as string);
    const repeated = await command(`run ${JSON.stringify({ item_id: planned[1].id, executor: 'deepseek', request_id: 'after-prior-run' })}`);
    expect(JSON.parse(repeated.text!)).toMatchObject({ task_id: ids[1], status: 'started' });
    expect(starts).toHaveLength(2);
    expect(starts.find(start => start.executor === 'codex')?.directory).toBe(directories[0]);
    expect(starts.find(start => start.executor === 'deepseek')?.directory).toBe(directories[1]);
    expect(starts.find(start => start.executor === 'codex')?.message).toBe('生成欢迎页\n\n生成带分类筛选、计数与空态的自包含 HTML 页面。');
    expect(starts.find(start => start.executor === 'deepseek')?.message).toBe(`生成说明页\n\n生成带分类筛选、计数与空态的自包含 HTML 页面。\n\n${extraInstruction}`);
    expect(['codex', 'deepseek'].map(executor => starts.find(start => start.executor === executor)?.modelSelection)).toEqual(models);
    const snapshot = await network.snapshot();
    expect(ids.map(id => snapshot.tasks.find(task => task.id === id)?.projectId)).toEqual(projects.map((project: { id: string }) => project.id));
    expect(planned.map((item, index) => snapshot.items?.find(row => row.id === item.id)?.runIds.includes(ids[index]))).toEqual([true, true]);
    expect((await command(`send ${JSON.stringify({ task_id: ids[0], message: 'Premature continuation' })}`)).error).toContain('会话正在执行');
    tasks.find(task => task.id === ids[0])!.status = 'done'; network.bridge.invalidate();
    await command(`send ${JSON.stringify({ task_id: ids[0], message: 'Actual follow-up from Being' })}`);
    await command(`cancel ${JSON.stringify({ task_id: ids[1] })}`);
    const cancelled = JSON.parse((await command(ids[1])).text!);
    // Large histories are immutable JSON text pages, including partial cancelled output.
    expect(cancelled.next).toContain('@work context ');
    let page = JSON.parse((await command(ids[0])).text!);
    let text = page.content, pageCount = 1;
    while (page.next) {
      page = JSON.parse((await command(page.next.slice('@work '.length))).text!);
      text += page.content; pageCount++;
    }
    const collected = JSON.parse(text);
    expect(pageCount).toBeGreaterThan(2);
    expect(collected.conversation[0].steps[1].output).toBe('完整中文🙂'.repeat(5000) + 'FIRST_RESULT_END');
    expect(collected.conversation[0].steps.at(-1).output).toBe('FOLLOWUP_PRIVATE_MARKER_917');
    expect(collected.conversation[0].steps.at(-2).input).toBe('Actual follow-up from Being');
    expect(collected.tasks[0].status).toBe('done');
    const project = JSON.parse((await command(`project ${projects[1].id}`)).text!);
    expect(project.tasks.map((task: SceneTask) => [task.id, task.status])).toEqual([[ids[1], 'interrupted']]);
    expect((await command(`start ${JSON.stringify({ executor: 'codex', workdir: root, brief: 'Unregistered directory' })}`)).error).toContain('请先添加此项目目录');
    expect(starts).toHaveLength(2);
    expect((await command('agent_codex_unknown')).error).toContain('不存在');
    const beforeSwitch = page;
    endpoint = 'other-being';
    expect((await command(ids[0])).error).toContain('不存在');
    expect((await command(`context ${JSON.stringify({ snapshot: beforeSwitch.snapshot, offset: 0 })}`)).error).toContain('已过期');
    expect(starts).toHaveLength(2);
  } finally { await server.close(); network.bridge.close(); await rm(root, { recursive: true, force: true }); }
});

type Told = { event_id: string; scene_id: string; title: string; summary: string; task_id?: string; executor?: string; status?: string;
  event?: { id: string; seq: number; type: string; workId?: string; runId?: string; deliveryVersion?: number; title: string; actor: { kind: string }; source: string } };
type Row = { id: string; seq: number; type: string; workId?: string; title: string; beingReadAt?: number; readAt?: number; wake?: { class: string; sceneId?: string; at?: number; error?: string } };

/** A Being on its command channel, a person on the desktop routes, and a Portal that records what it is asked to pass on to the Being. */
async function taskFixture(capability: object = { events: true }) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-being-task-')));
  const endpoint = 'fixture-being';
  const project = path.join(root, 'site');
  await mkdir(project);
  const native: SceneTask[] = [];
  const internal: SceneTask[] = [];
  const details = new Map<string, SubagentTaskDetail>();
  const told: Told[] = [];
  const launched: { item: string | null; scene_id: string; workdir: string }[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith('/api/subagent/results')) { told.push(body); return Response.json({ delivered: true }); }
    const id = `sub_run${internal.length + 1}`;
    launched.push({ item: new Headers(init?.headers).get('X-Work-Item'), ...body });
    internal.push({ id, sceneId: body.scene_id, workdir: body.workdir, status: 'running', createdAt: Date.now() });
    return Response.json({ task_id: id });
  });
  network.readTasks = async () => ({ endpoint, tasks: internal, subagentReady: true });
  network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message' as const, at: Date.now(), output: '做完了。' }] }));
  network.sceneIds = () => ['calling-scene'];
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true, canExecute: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const nativeId = `session${native.length + 1}`;
      const task: SceneTask = { id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message };
      native.push(task);
      details.set(task.id, { taskId: task.id, steps: [], turns: [{ task: { ...task, id: task.id + ':turn' },
        steps: [{ at: task.createdAt, kind: 'started', input: message }, { at: task.createdAt, kind: 'message', output: '报名页做好了' }] }] });
      return nativeId;
    },
    read: async id => details.get(`agent_codex_${id}`)!,
    send: async () => {}, cancel: async () => {}, close: () => {},
  }]);
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', ...capability }));
  const clientFile = path.join(root, 'client.json');
  const server = new ClientCommandServer(clientFile, () => endpoint, (request, signal) => network.context(request.args, signal, request.sceneId));
  await server.start();
  const { port, token } = JSON.parse(await readFile(clientFile, 'utf8'));
  /** The Being: every command goes through its authenticated command channel, from the conversation it is in. */
  const being = async (verb: string, input?: object) => {
    const response = await fetch(`http://127.0.0.1:${port}/command`, { method: 'POST', headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ endpoint, verb: 'work', args: input ? `${verb} ${JSON.stringify(input)}` : verb, sceneId: 'calling-scene' }) });
    const { text, error } = await response.json() as { text?: string; error?: string };
    return error === undefined ? JSON.parse(text!) : { error };
  };
  /** The person: the desktop routes, with no conversation attached. */
  const person = async (route: string, method = 'GET', body?: unknown) => {
    const response = await network.handle(new Request(`beings://desktop/api/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  /** Ends a Codex run the way the adapter reports it, then lets the desktop collect it. */
  const finishNative = async (task: SceneTask, status: SceneTask['status'] = 'done', error?: string) => {
    Object.assign(task, { status, error });
    Object.assign(details.get(task.id)!.turns![0].task, { status, error, endedAt: Date.now() });
    network.bridge!.invalidate();
    await network.collectResults();
  };
  const close = async () => { await server.close(); network.bridge!.close(); await rm(root, { recursive: true, force: true }); };
  const projectId: string = (await person('subagent/projects', 'POST', { directory: project })).body.id;
  const fields = { title: '做活动报名页', description: '', projectId, executor: 'codex', priority: 'none', labels: [], dueDate: '', parentId: '' };
  /** The same task with one check, which is what lets it start. */
  const startable = { ...fields, acceptanceCriteria: '报名页能打开' };
  return { network, native, internal, details, told, launched, being, person, finishNative, close, fields, startable };
}

it('keeps a Being command without a conversation as a Being, including completion checks', async () => {
  const { network, native, person, finishNative, close, startable } = await taskFixture();
  try {
    const created = JSON.parse(await network.context(`create ${JSON.stringify(startable)}`));
    expect((await person(`work/items/${created.id}`)).body).toMatchObject({ lastSource: 'self_report', criteria: [{ text: '报名页能打开', addedBy: 'being' }] });

    await network.context(`run ${JSON.stringify({ item_id: created.id, executor: 'codex' })}`, undefined, 'calling-scene');
    await finishNative(native[0]);

    const statuses: number[] = [];
    const handle = network.handle.bind(network);
    const forwarded = vi.spyOn(network, 'handle').mockImplementation(async (...args) => {
      const response = await handle(...args);
      statuses.push(response.status);
      return response;
    });
    // No command sets a state. Sending the old column is refused out loud, so "done" is never read as a completion.
    await expect(network.context(`update ${JSON.stringify({ ...startable, item_id: created.id, stage: 'done' })}`))
      .rejects.toThrow('任务没有可以直接设置的阶段');
    expect(statuses).toEqual([400]);
    // There is still no @work complete, with or without a conversation. The refusal names the command that closes a task now.
    await expect(network.context(`complete ${JSON.stringify({ item_id: created.id })}`)).rejects.toThrow('没有 @work complete。做完用 @work end 交代');
    forwarded.mockRestore();
    // The desktop route refuses the Being as well, and a person's cancel is not the Being's either.
    const asBeing = async (action: string, body: object) => {
      const response = await network.handle(new Request(`beings://desktop/api/work/items/${created.id}/${action}`, {
        method: 'POST', headers: { 'X-Being-Endpoint': 'fixture-being', 'Content-Type': 'application/json', 'X-Work-Actor': 'being' }, body: JSON.stringify(body) }));
      return { status: response.status, body: await response.json() };
    };
    expect(await asBeing('complete', { source: 'human_confirmed' })).toEqual({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary',
      message: '第 1 版成果还有 1 条检查没有判定：第 1 条「报名页能打开」。完成需要人确认。' } } });
    expect(await asBeing('cancel', { reason: '我觉得不用做了' })).toMatchObject({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary' } } });
    const after = (await person(`work/items/${created.id}`)).body;
    expect(after.closed).toBeUndefined();
    expect(after).toMatchObject({ uiState: 'waiting_check', label: '等你检查' });
  } finally { await close(); }
});

it('takes a task from the board to a person\'s completion as a Being, and is woken once for each thing that needs it', async () => {
  const { network, native, told, being, person, finishNative, close, fields } = await taskFixture();
  try {
    const id: string = (await person('work/items', 'POST', { ...fields, goal: '周五前让人能报名' })).body.id;
    const other: string = (await person('work/items', 'POST', { ...fields, title: '整理活动照片', executor: '', acceptanceCriteria: '照片按日期分好' })).body.id;

    // board: nobody has the task yet.
    const board = await being('board');
    expect(board).toMatchObject({ view: 'open', latest: 2 });
    expect(board.items.map((row: { work_id: string }) => row.work_id).sort()).toEqual([id, other].sort());
    expect(board.items.find((row: { work_id: string }) => row.work_id === id)).toEqual({
      id, work_id: id, work_url: `beings://work/${id}`, title: '做活动报名页', uiState: 'queued', label: '排队中', nextActor: 'nobody', owner: null, waiting: null, latestDelivery: null,
      verdictSummary: { pass: 0, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: 0 },
      resume: { why: '周五前让人能报名', doneWhen: null, owner: '待认领', waitingOn: null, pickUp: '还没有检查项，不能开工' },
    });
    expect((await being('board', { view: 'unclaimed' })).items).toHaveLength(2);
    expect((await being('board', { view: 'mine' })).items).toEqual([]);
    expect(await being('board', { view: 'late' })).toEqual({ error: 'view 无效：只能是 mine / doing / unclaimed / all，不传就是所有还没结束的任务。' });
    const since: number = board.latest;

    // claim: a reason is required.
    expect(await being('claim', { item_id: id })).toEqual({ error: '缺少 reason：换负责人必须写明理由。' });
    expect(await being('claim', { item_id: id, reason: '报名页归我跟' })).toMatchObject({ work_id: id, owner: { kind: 'being' }, uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: '还没有检查项，不能开工' });
    // The one the Being has to move comes first.
    expect((await being('board')).items.map((row: { work_id: string; nextActor: string }) => [row.work_id, row.nextActor])).toEqual([[id, 'being'], [other, 'nobody']]);
    expect((await being('board', { view: 'mine' })).items.map((row: { work_id: string }) => row.work_id)).toEqual([id]);

    // run is refused while the task has no check: nothing is started, and the answer says what to do.
    expect(await being('run', { item_id: id, executor: 'codex' })).toEqual({ error: JSON.stringify({ ok: false, error: { code: 'forbidden_boundary', message: '这件事还没有检查项，先用 @work criteria 加至少一条再开工。' },
      next_action: '先用 @work criteria 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」', retryable: false }) });
    expect(native).toHaveLength(0);
    // criteria ×2: claimed and with checks, it is still queued until a run is out.
    const first = await being('criteria', { item_id: id, text: '手机上能填完表单' });
    const second = await being('criteria', { item_id: id, text: '提交后能收到确认邮件' });
    expect(await being('criteria', { item_id: id })).toEqual({ error: '缺少 text：请写明这条检查项要验什么。' });
    expect(first).toMatchObject({ work_id: id, uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: 'Being 负责，还没有开始', criterion: { id: expect.any(String), text: '手机上能填完表单' } });

    // run: Codex delivers, and the report that reaches the Being's conversation carries the event.
    const receipt = await being('run', { item_id: id, executor: 'codex' });
    expect(receipt).toMatchObject({ task_id: native[0].id, work_url: `beings://work/${id}` });
    expect((await being('board', { view: 'doing' })).items[0]).toMatchObject({ work_id: id, uiState: 'doing', label: '在做', nextActor: 'executor', resume: { pickUp: '执行器正在做' } });
    await finishNative(native[0]);
    expect(told).toHaveLength(1);
    const ready = (await being('events', { since, workId: id })).events.find((event: Row) => event.type === 'delivery_ready');
    expect(told[0]).toEqual({ task_id: native[0].id, event_id: native[0].id + ':turn', scene_id: 'calling-scene', executor: 'codex', title: expect.any(String), status: 'done', summary: '报名页做好了',
      event: { id: ready.id, seq: ready.seq, type: 'delivery_ready', workId: id, runId: native[0].id, deliveryVersion: 1, title: '成果就绪：第 1 版', actor: { kind: 'system', id: 'codex' }, source: 'self_report',
        // The task the Being is woken for is the one in its hands, so the wake-up carries 我在哪 for it.
        here: [`目标：「做活动报名页」（${id}）——周五前让人能报名`, '检查项（对第 1 版成果）：', '1. 手机上能填完表单：没判', '2. 提交后能收到确认邮件：没判',
          '卡在谁：等你检查——第 1 版成果还有 2 条检查没看', '上一轮去向：还没交代过', '另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件'].join('\n') } });
    expect(ready.wake).toEqual({ class: 'delivery_ready', sceneId: 'calling-scene', at: expect.any(Number) });

    expect((await being('board', { view: 'mine' })).items[0]).toMatchObject({ uiState: 'waiting_check', label: '等你检查', resume: { pickUp: '第 1 版成果还有 2 条检查没看' } });

    // One pass and one return. Evidence is required.
    expect(await being('verdict', { item_id: id, criterionId: first.criterion.id, result: 'pass' })).toEqual({ error: '缺少 evidence：判定必须写明证据：看到什么、跑了什么、在哪一行。' });
    const passed = await being('verdict', { item_id: id, criterionId: first.criterion.id, result: 'pass', evidence: '用 375 宽度走完了一遍，四个字段都能填' });
    expect(passed).toMatchObject({ verdict: { criterionId: first.criterion.id, deliveryVersion: 1, result: 'pass', source: 'verified', judgedBy: 'being' }, verdictSummary: { pass: 1, return: 0, pending: 1 } });
    // pending takes a judgement back; the same check can then be judged again.
    expect(await being('verdict', { item_id: id, criterionId: second.criterion.id, result: 'pending', evidence: '邮件服务商说今天有延迟，先不判' }))
      .toMatchObject({ uiState: 'waiting_check', verdictSummary: { pass: 1, return: 0, pending: 1 } });
    const returned = await being('verdict', { item_id: id, criterionId: second.criterion.id, result: 'return', evidence: '提交后 5 分钟没有邮件，日志里没有发信记录' });
    expect(returned).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: '第 2 条被退回，等重做', verdictSummary: { pass: 1, return: 1, pending: 0 } });
    // The Being's own return does not wake the Being.
    await network.collectResults();
    expect(told).toHaveLength(1);
    expect((await being('board', { view: 'mine' })).items[0]).toMatchObject({ latestDelivery: { version: 1, runId: native[0].id }, verdictSummary: { pass: 1, return: 1, pending: 0 },
      resume: { why: '周五前让人能报名', doneWhen: ['手机上能填完表单', '提交后能收到确认邮件'], owner: 'Being', waitingOn: null, pickUp: '第 2 条被退回，等重做' } });

    // wait: the Being says what it is waiting for, and ends the wait with what it got.
    expect(await being('wait', { item_id: id, kind: 'external', on: '邮件服务商', detail: '等发信域名审核' })).toMatchObject({ uiState: 'waiting_others', label: '等别人', waiting: { kind: 'external', on: '邮件服务商' } });
    expect((await being('board', { view: 'mine' })).items[0].resume.waitingOn).toBe('等外部：邮件服务商：等发信域名审核');
    expect(await being('wait', { item_id: id, clear: true })).toEqual({ error: '缺少 detail：结束等待必须写清凭据，例如收到了什么回执、谁做了什么决定。' });
    expect(await being('wait', { item_id: id, clear: true, detail: '审核邮件到了，域名已通过' })).toMatchObject({ uiState: 'queued', waiting: null });

    // decide-open: the person answers on the desktop, and the Being is told once.
    const options = [{ id: 'resend', label: '换一家发信服务', consequence: '今天能发，要多付一份月费' }, { id: 'wait', label: '等现在这家修好', consequence: '不花钱，可能拖到下周' }];
    expect(await being('decide-open', { item_id: id, question: '确认邮件怎么发', options: options.slice(0, 1) })).toEqual({ error: 'options 至少要有 2 个选项（最多 10 个）：只有一条路就不需要决定。' });
    const decision = await being('decide-open', { item_id: id, question: '确认邮件怎么发', options, recommendation: '换一家，周五前要上线' });
    expect(decision).toMatchObject({ id: expect.stringMatching(/^decision_/), workId: id, status: 'open', createdBy: 'being' });
    expect(await being('decisions', { item_id: id })).toMatchObject([{ id: decision.id, status: 'open', question: '确认邮件怎么发' }]);
    expect((await person(`work/decisions/${decision.id}/decide`, 'POST', { choice: 'resend', decidedBy: '泽平', note: '月费我批了' })).status).toBe(200);
    await network.collectResults();
    expect(told).toHaveLength(2);
    const made = (await being('events', { since, workId: id })).events.find((event: Row) => event.type === 'decision_made');
    expect(told[1]).toEqual({ event_id: made.id, scene_id: 'calling-scene', title: made.title, summary: expect.stringContaining('月费我批了'),
      event: { id: made.id, seq: made.seq, type: 'decision_made', workId: id, title: made.title, actor: { kind: 'human', display: '泽平' }, source: 'human_confirmed',
        here: [`目标：「做活动报名页」（${id}）——周五前让人能报名`, '检查项（对第 1 版成果）：', '1. 手机上能填完表单：通过', '2. 提交后能收到确认邮件：被退回',
          '卡在谁：排队中——第 2 条被退回，等重做', '上一轮去向：还没交代过', '另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件'].join('\n') } });
    expect(await being('decisions', { item_id: id })).toMatchObject([{ id: decision.id, status: 'decided', choice: 'resend', decidedBy: '泽平' }]);

    // A check the person returns wakes the Being too; none of the three is sent a second time.
    expect((await person(`work/items/${id}/verdicts`, 'POST', { criterionId: first.criterion.id, result: 'return', evidence: '安卓上日期选择器点不开', source: 'human_confirmed' })).status).toBe(201);
    await network.collectResults();
    await network.collectResults();
    expect((await person(`work/items/${other}/owner`, 'POST', { kind: 'human', display: '泽平', reason: '照片我自己整理' })).status).toBe(200);
    await network.collectResults();
    expect(told.map(row => row.event?.type)).toEqual(['delivery_ready', 'decision_made', 'verdict_recorded']);
    expect(told[2]).toMatchObject({ scene_id: 'calling-scene', event: { workId: id, deliveryVersion: 1, actor: { kind: 'human' }, source: 'human_confirmed' } });
    expect(new Set(told.map(row => row.event_id)).size).toBe(3);

    // events: catching up from the seq the Being last saw returns everything since, on the same numbering as what it was told.
    const caught = await being('events', { since });
    const served = (await person(`work/events?since=${since}`)).body.data;
    expect(caught.events).toEqual(served.events);
    expect(caught).toMatchObject({ latest: served.latest, hasMore: false });
    expect(caught.events).toHaveLength(caught.latest - since);
    expect(caught.events.map((event: Row) => event.seq)).toEqual(Array.from({ length: caught.latest - since }, (_, index) => since + 1 + index));
    expect(caught.events.map((event: Row) => event.type)).toEqual(['owner_changed', 'work_updated', 'work_updated', 'run_started', 'run_finished', 'delivery_ready',
      'verdict_recorded', 'verdict_recorded', 'verdict_recorded', 'waiting_set', 'waiting_cleared', 'decision_opened', 'decision_made', 'verdict_recorded', 'owner_changed']);
    for (const { event } of told) expect(caught.events.find((row: Row) => row.seq === event!.seq)).toMatchObject({ id: event!.id, type: event!.type });
    expect(caught.events.filter((event: Row) => event.wake).map((event: Row) => [event.type, event.wake!.class, typeof event.wake!.at])).toEqual([
      ['delivery_ready', 'delivery_ready', 'number'], ['decision_made', 'needs_you', 'number'], ['verdict_recorded', 'needs_you', 'number']]);
    expect(await being('events', { since, limit: 3 })).toMatchObject({ hasMore: true, events: [{ seq: since + 1 }, { seq: since + 2 }, { seq: since + 3 }] });

    // ack: the person can see what the Being has read.
    expect(await being('ack', { ids: [made.id] })).toEqual({ acknowledged: 1, seqs: [made.seq] });
    expect(await being('ack', { upTo: caught.latest + 1 })).toEqual({ error: `upTo 是 ${caught.latest + 1}，但最新一条动态的 seq 是 ${caught.latest}。只能确认已经存在的动态。` });
    expect(await being('ack', { ids: ['event_missing'] })).toEqual({ error: expect.stringContaining('event_missing') });
    // Everything up to a seq, except the one already read; asking again marks nothing new.
    expect((await being('ack', { upTo: caught.latest })).acknowledged).toBe(caught.latest - 1);
    expect(await being('ack', { upTo: caught.latest })).toEqual({ acknowledged: 0, seqs: [] });
    const seen = (await person('work/events?since=0')).body.data.events as Row[];
    expect(seen.every(event => typeof event.beingReadAt === 'number' && event.readAt === undefined)).toBe(true);

    // handoff: to a person or a Being, with a reason. Taking a task itself is claim.
    expect(await being('handoff', { item_id: other, to: { kind: 'unclaimed' }, reason: '我来' })).toEqual({ error: 'to.kind 无效：只能交给 human（人）或 being。自己接手用 @work claim。' });
    expect(await being('handoff', { item_id: other, to: { kind: 'human' } })).toEqual({ error: '缺少 reason：换负责人必须写明理由。' });
    expect(await being('handoff', { item_id: 'work_00000000-0000-4000-8000-000000000000', to: { kind: 'human' }, reason: '交给泽平' })).toEqual({ error: expect.stringContaining('任务不存在') });
    // An executor is not an owner. The refusal says what to use instead, and the owner stays who it was.
    const toExecutor = await being('handoff', { item_id: other, to: { kind: 'executor', id: 'codex', display: 'Codex' }, reason: '照片批处理交给 Codex' });
    expect(JSON.parse(toExecutor.error)).toEqual({ ok: false, error: { code: 'invalid_argument', message: '执行器不能当负责人：负责人只能是人、Being 或待认领，执行器只负责跑。' },
      next_action: '要让执行器做，用 @work run（任务还是你负责）', retryable: false });
    expect((await person(`work/items/${other}`)).body.owner).toMatchObject({ kind: 'human', display: '泽平' });
    expect(await being('handoff', { item_id: other, to: { kind: 'human', display: '小林' }, reason: '照片交给小林挑' }))
      .toMatchObject({ work_id: other, owner: { kind: 'human', display: '小林' }, uiState: 'queued', label: '排队中', nextActor: 'you', stateReason: '你负责，还没有开始' });
    expect(await being('claim', {})).toEqual({ error: '缺少 item_id：请指明是哪条任务。' });

    // complete: there is no such command, and the Being is told to say where the task goes with @work end. The person cannot complete either until the returned checks pass on a new delivery.
    expect(await being('complete', { item_id: id })).toEqual({ error: '没有 @work complete。做完用 @work end 交代：@work end {"item_id":"…","outcome":"done","reason":"做了什么"}。它要求每条检查项对最新成果都有通过的判定，证据能复查。' });
    expect((await person(`work/items/${id}/complete`, 'POST', { source: 'human_confirmed' })).body).toMatchObject({ ok: false,
      error: { message: '第 1 条「手机上能填完表单」、第 2 条「提交后能收到确认邮件」被退回，退回之后还没有新成果。请先把每条检查判完，被退回的等新成果通过后，再确认完成。' } });
    await being('run', { item_id: id, executor: 'codex', request_id: 'second-run' });
    await finishNative(native[1]);
    for (const criterion of [first, second]) await being('verdict', { item_id: id, criterionId: criterion.criterion.id, result: 'pass', evidence: '在第 2 版上重新走了一遍，通过' });
    // S3 1.9 (3): a wait for a person's check is over when no check of the latest delivery is left to look at. Both passed, so the wait
    // that was just set says nothing: the task is the Being's to end as done, and a person can still confirm it.
    expect(await being('wait', { item_id: id, kind: 'human_check', detail: '两条都过了，请你确认' })).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'being',
      stateReason: '全部检查已通过，等 Being 交代做完', waiting: { kind: 'human_check' } });
    expect((await person(`work/items/${id}/complete`, 'POST', { source: 'human_confirmed' })).body).toMatchObject({ ok: true,
      data: { item: { closed: { outcome: 'done', at: expect.any(Number), by: { kind: 'human' } }, uiState: 'done', label: '已做完', nextActor: 'nobody' } } });
    expect((await person(`work/items/${id}`)).body.waiting).toBeUndefined();
    expect((await being('board')).items.map((row: { work_id: string }) => row.work_id)).toEqual([other]);
    expect((await being('board', { view: 'all' })).items.map((row: { work_id: string; uiState: string }) => [row.work_id, row.uiState])).toEqual([[other, 'queued'], [id, 'done']]);
  } finally { await close(); }
});

it('files a late report under its own run and leaves the newer run and the task as they are', async () => {
  const { network, internal, told, launched, being, person, close, startable } = await taskFixture();
  try {
    const id: string = (await person('work/items', 'POST', { ...startable, projectId: '', executor: 'internal', workdirPolicy: 'isolated' })).body.id;
    const item = async () => (await person(`work/items/${id}`)).body;
    const finish = async (task: SceneTask, status: SceneTask['status'], error?: string) => { Object.assign(task, { status, error, endedAt: Date.now() }); await network.collectResults(); };

    expect((await being('run', { item_id: id, executor: 'internal' })).task_id).toBe('sub_run1');
    // Portal is told which task the run belongs to, so its own completion report can say so.
    expect(launched[0]).toMatchObject({ item: id, scene_id: 'calling-scene' });
    await finish(internal[0], 'done');
    expect(await item()).toMatchObject({ uiState: 'waiting_check', latestDelivery: { version: 1, runId: 'sub_run1' } });
    expect((await item()).activeRun).toBeUndefined();
    expect((await being('run', { item_id: id, executor: 'internal', request_id: 'second-run' })).task_id).toBe('sub_run2');
    expect(await item()).toMatchObject({ uiState: 'doing', nextActor: 'executor', activeRun: { taskId: 'sub_run2' } });
    const since: number = (await being('events')).latest;

    // A continuation of the first run reports after the second run started: once as a failure, once as done.
    internal.push({ id: 'sub_late_failed', parentTaskId: 'sub_run1', sceneId: 'calling-scene', workdir: internal[0].workdir, status: 'running', createdAt: Date.now() },
      { id: 'sub_late_done', parentTaskId: 'sub_run1', sceneId: 'calling-scene', workdir: internal[0].workdir, status: 'running', createdAt: Date.now() });
    await finish(internal[2], 'failed', '磁盘满了');
    await finish(internal[3], 'done');
    const late = (await being('events', { since })).events;
    expect(late.map((event: Row & { runId: string; detail: string }) => [event.type, event.runId, event.wake, event.detail])).toEqual([
      ['run_finished', 'sub_late_failed', undefined, '这是较早一次执行的迟到结果，任务状态没有变。磁盘满了'],
      ['run_finished', 'sub_late_done', undefined, '这是较早一次执行的迟到结果，任务状态没有变。做完了。']]);
    // The second run is still the one in progress; the task has the delivery it had.
    expect(await item()).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor', stateReason: '执行器正在做', activeRun: { taskId: 'sub_run2' }, latestDelivery: { version: 1, runId: 'sub_run1' } });
    expect((await item()).executions.map((run: { taskId: string; late?: boolean; deliveryVersion?: number }) => [run.taskId, run.late, run.deliveryVersion])).toEqual([
      ['sub_run1', undefined, 1], ['sub_late_failed', true, undefined], ['sub_late_done', true, undefined]]);

    await finish(internal[1], 'done');
    expect(await item()).toMatchObject({ uiState: 'waiting_check', label: '等你检查', stateReason: '第 2 版成果还有 1 条检查没看', latestDelivery: { version: 2, runId: 'sub_run2' } });
    // Internal runs are reported to the Being by Portal itself; the desktop sent nothing for them.
    expect(told).toEqual([]);
  } finally { await close(); }
});

it('keeps an older follow-up late when its result comes in after the newer follow-up was collected', async () => {
  const { network, internal, being, person, close, fields } = await taskFixture();
  try {
    // The check is added on its own, not written into the plan: a task with a written plan takes one follow-up at a time, and this one overlaps two.
    const id: string = (await person('work/items', 'POST', { ...fields, projectId: '', executor: 'internal', workdirPolicy: 'isolated' })).body.id;
    expect((await person(`work/items/${id}/criteria`, 'POST', { text: '报名页能打开' })).status).toBe(201);
    const item = async () => (await person(`work/items/${id}`)).body;
    const runs = async () => (await item()).executions.map((run: { taskId: string; status: string; late?: boolean; deliveryVersion?: number }) => [run.taskId, run.status, run.late, run.deliveryVersion]);
    const finish = async (task: SceneTask, status: SceneTask['status'], error?: string) => { Object.assign(task, { status, error, endedAt: Date.now() }); await network.collectResults(); };

    expect((await being('run', { item_id: id, executor: 'internal' })).task_id).toBe('sub_run1');
    await finish(internal[0], 'done');
    expect(await item()).toMatchObject({ uiState: 'waiting_check', latestDelivery: { version: 1, runId: 'sub_run1' } });
    // The result is in, so the item no longer names a run it is waiting for.
    expect((await item()).activeRun).toBeUndefined();

    // Two follow-ups to the first run are sent one after the other, before either has a result. Portal runs each as a child of the first run.
    for (const [message, taskId] of [['再改一下', 'sub_run2'], ['再改第二下', 'sub_run3']]) {
      expect(await person('subagent/tasks/sub_run1/messages', 'POST', { message })).toEqual({ status: 200, body: { task_id: taskId } });
      Object.assign(internal.at(-1)!, { parentTaskId: 'sub_run1', sceneId: 'calling-scene', workdir: internal[0].workdir });
    }
    expect(await item()).toMatchObject({ uiState: 'doing', nextActor: 'executor', activeRun: { taskId: 'sub_run3' } });
    const since: number = (await being('events')).latest;

    // The newer follow-up fails first and is collected.
    await finish(internal[2], 'failed', '磁盘满了');
    expect(await item()).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: '上一轮失败：磁盘满了', latestDelivery: { version: 1, runId: 'sub_run1' } });
    expect((await item()).activeRun).toBeUndefined();

    // The older follow-up finishes after that. It is not the run the item last waited for, so it is late: no delivery, no change of state.
    await finish(internal[1], 'done');
    expect(await runs()).toEqual([['sub_run1', 'done', undefined, 1], ['sub_run3', 'failed', undefined, undefined], ['sub_run2', 'done', true, undefined]]);
    expect(await item()).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: '上一轮失败：磁盘满了', latestDelivery: { version: 1, runId: 'sub_run1' } });
    expect((await item()).activeRun).toBeUndefined();
    const events = (await being('events', { since })).events as (Row & { runId: string; detail: string })[];
    expect(events.filter(event => event.runId === 'sub_run2').map(event => [event.type, event.wake, event.detail])).toEqual([
      ['run_finished', undefined, '这是较早一次执行的迟到结果，任务状态没有变。做完了。']]);
  } finally { await close(); }
});

it('judges a native result that comes in after its run was collected by the submission that run was collected for', async () => {
  const { network, native, details, being, person, finishNative, close, fields } = await taskFixture();
  try {
    // As above: the check is added on its own so that two follow-ups may overlap.
    const id: string = (await person('work/items', 'POST', fields)).body.id;
    expect((await person(`work/items/${id}/criteria`, 'POST', { text: '报名页能打开' })).status).toBe(201);
    const item = async () => (await person(`work/items/${id}`)).body;
    const runs = async () => (await item()).executions.map((run: { resultId: string; status: string; late?: boolean; deliveryVersion?: number }) => [run.resultId, run.status, run.late, run.deliveryVersion]);
    await being('run', { item_id: id, executor: 'codex' });
    await finishNative(native[0]);
    const session = native[0].id;
    expect(await item()).toMatchObject({ uiState: 'waiting_check', latestDelivery: { version: 1, resultId: `${session}:turn` } });
    expect((await item()).activeRun).toBeUndefined();

    const turns = details.get(session)!.turns!;
    /** A follow-up in the same session: the desktop records the submission, then the executor opens a turn for it. */
    const followUp = async (message: string) => {
      // Submissions are told apart by their time, so no two share a millisecond.
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(await person(`subagent/tasks/${session}/messages`, 'POST', { message })).toEqual({ status: 200, body: { task_id: session } });
      const task: SceneTask = { ...native[0], id: `${session}:turn${turns.length + 1}`, status: 'running' };
      turns.push({ task, steps: [{ at: Date.now(), kind: 'started', input: message }, { at: Date.now(), kind: 'message', output: `${message}：改好了` }] });
      return task;
    };
    const end = async (turn: SceneTask, status: SceneTask['status'], error?: string) => {
      Object.assign(turn, { status, error, endedAt: Date.now() });
      network.bridge!.invalidate();
      await network.collectResults();
    };

    // Two follow-ups overlap in the one session. The item waits for the newer submission.
    const older = await followUp('先改标题');
    const newer = await followUp('再改页脚');
    expect(await item()).toMatchObject({ uiState: 'doing', nextActor: 'executor', activeRun: { taskId: session, submittedAt: expect.any(Number) } });

    // The newer one fails first. Its result is of the current run and settles the item.
    await end(newer, 'failed', '页脚模板不存在');
    const settled = [[`${session}:turn`, 'done', undefined, 1], [newer.id, 'failed', undefined, undefined]];
    expect(await runs()).toEqual(settled);
    expect(await item()).toMatchObject({ uiState: 'waiting_you', stateReason: '上一轮失败：页脚模板不存在', latestDelivery: { version: 1, resultId: `${session}:turn` } });
    expect((await item()).activeRun).toBeUndefined();
    // Collecting again does not read the collected turn a second time.
    await end(newer, 'failed', '页脚模板不存在');
    expect(await runs()).toEqual(settled);

    // The older one finishes afterwards, in the same session. It was submitted before the run the item settled on, so it is late.
    await end(older, 'done');
    expect(await runs()).toEqual([...settled, [older.id, 'done', true, undefined]]);
    expect(await item()).toMatchObject({ uiState: 'waiting_you', stateReason: '上一轮失败：页脚模板不存在', latestDelivery: { version: 1, resultId: `${session}:turn` } });

    // A follow-up sent now is the item's run again, and its result is the next delivery.
    const next = await followUp('页脚先不要了');
    expect(await item()).toMatchObject({ uiState: 'doing', activeRun: { taskId: session, submittedAt: expect.any(Number) } });
    await end(next, 'done');
    expect((await runs()).at(-1)).toEqual([next.id, 'done', undefined, 2]);
    expect(await item()).toMatchObject({ uiState: 'waiting_check', latestDelivery: { version: 2, resultId: next.id } });
    expect((await item()).activeRun).toBeUndefined();
  } finally { await close(); }
});

it('keeps a wake-up it cannot send on the event, with the reason, when the Portal only accepts executor results', async () => {
  const { network, native, told, being, person, finishNative, close, startable } = await taskFixture({});
  try {
    const id: string = (await person('work/items', 'POST', startable)).body.id;
    await being('claim', { item_id: id, reason: '报名页归我跟' });
    await being('run', { item_id: id, executor: 'codex' });
    await finishNative(native[0]);
    // The executor's result still reaches the Being the way it always has, without the event attached.
    expect(told).toEqual([{ task_id: native[0].id, event_id: native[0].id + ':turn', scene_id: 'calling-scene', executor: 'codex', title: expect.any(String), status: 'done', summary: '报名页做好了' }]);
    const options = [{ id: 'a', label: '用旧模板', consequence: '今天能上线' }, { id: 'b', label: '重新设计', consequence: '要多三天' }];
    const decision = await being('decide-open', { item_id: id, question: '页面用哪个模板', options });
    await person(`work/decisions/${decision.id}/decide`, 'POST', { choice: 'a', decidedBy: '泽平' });
    await network.collectResults();
    expect(told).toHaveLength(1);
    const made = (await being('events', { workId: id })).events.find((event: Row) => event.type === 'decision_made');
    expect(made.wake).toEqual({ class: 'needs_you', sceneId: 'calling-scene',
      error: '这个 Portal 只接收 Codex 和 DeepSeek 的执行结果，这条动态没法主动告诉 Being。Being 下次读动态的时候能看到。' });
  } finally { await close(); }
});

it('starts a new run when a Being runs a failed task again without a request_id', async () => {
  const { native, being, person, finishNative, close, startable } = await taskFixture();
  try {
    const id: string = (await person('work/items', 'POST', startable)).body.id;
    const first = await being('run', { item_id: id, executor: 'codex' });
    expect(first).toMatchObject({ task_id: native[0].id, reused: false });
    await finishNative(native[0], 'failed', '找不到 node：/usr/local/bin/node');

    // The same command without a request_id is a redo, not the failed launch's old task.
    const redo = await being('run', { item_id: id, executor: 'codex' });
    expect(redo).toMatchObject({ task_id: native[1].id, reused: false });
    expect(redo.task_id).not.toBe(first.task_id);
    expect(native).toHaveLength(2);
  } finally { await close(); }
});

it('wakes the Being when a run fails, with the event of that failure, and describes every task command in the usage text', async () => {
  const { native, told, being, person, finishNative, close, startable } = await taskFixture();
  try {
    const id: string = (await person('work/items', 'POST', startable)).body.id;
    await being('claim', { item_id: id, reason: '报名页归我跟' });
    await being('run', { item_id: id, executor: 'codex' });
    await finishNative(native[0], 'failed', '找不到 node：/usr/local/bin/node');
    const failed = (await being('events', { workId: id })).events.find((event: Row) => event.type === 'run_finished');
    expect(failed.wake).toEqual({ class: 'failure', sceneId: 'calling-scene', at: expect.any(Number) });
    expect(told).toEqual([{ task_id: native[0].id, event_id: native[0].id + ':turn', scene_id: 'calling-scene', executor: 'codex', title: expect.any(String), status: 'failed', summary: '找不到 node：/usr/local/bin/node',
      event: { id: failed.id, seq: failed.seq, type: 'run_finished', workId: id, runId: native[0].id, title: '执行结束：失败', actor: { kind: 'system', id: 'codex' }, source: 'external_receipt',
        here: [`目标：「做活动报名页」（${id}）`, '检查项（还没有成果）：', '1. 报名页能打开：没判', '卡在谁：在做——上一轮执行失败，等 Being 决定重跑还是要问', '上一轮去向：还没交代过',
          '另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件'].join('\n') } }]);
    // The failure is the Being's to pick up: 在做, with the Being to move. The executor's own words are in the event that woke it.
    expect((await being('board', { view: 'mine' })).items[0]).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'being', resume: { pickUp: '上一轮执行失败，等 Being 决定重跑还是要问' } });

    const { usage } = await being('') as { usage: string };
    for (const command of ['here', 'board', 'events', 'ack', 'claim', 'handoff', 'wait', 'criteria', 'verdict', 'decide-open', 'decisions', 'end', 'gate']) expect(usage).toContain(`@work ${command} {`);
    // 我在哪 is what a Being reads first, and 在做 is no longer only a run that is out.
    expect(usage).toContain('@work here {} reads 我在哪 and changes nothing; 醒来或被打断后先读它');
    expect(usage).toContain('doing means a run is out, or a task you own has passed every check and only waits for you to end it as done');
    expect(usage).not.toContain('doing means a run is out. ');
    // Closing is taught as @work end, one line each for end and gate, and nothing teaches a wait in place of a completion.
    expect(usage).toContain('There is no @work complete: say where the task goes with @work end.');
    expect(usage).toContain('\n@work end {item_id,outcome:"done|waiting|ask|putback",…}：一轮结束前交代手上任务的去向。');
    expect(usage).toContain('\n@work gate {turn_start_seq}：只读，查这一轮能不能结束。');
    expect(usage).toContain('result:"pass|return|pending|not_run|undeterminable"');
    for (const retired of ['a person confirms completion; use @work wait', 'use @work wait with kind human_check to ask them to look']) expect(usage).not.toContain(retired);
    expect(usage).toContain('to redo a task whose check was returned or whose last run failed, run again without request_id');
    // The state words, where they come from, and the two rules of this slice are all in the text a Being reads.
    expect(usage).toContain('one of waiting_you, waiting_others, waiting_check, doing, queued, done, cancelled');
    expect(usage).toContain('label is the same state in the words the person sees (等你, 等别人, 等你检查, 在做, 排队中, 已做完, 已取消)');
    expect(usage).toContain('nothing sets it directly');
    expect(usage).toContain('A task with no check cannot be started: run answers 409 forbidden_boundary until @work criteria has added at least one');
    expect(usage).toContain('each line becomes one check of the task');
    // `blockedBy` is a field of a task (S3 1.1), not the old column.
    for (const column of ['stage', 'backlog', 'blocked', 'planning column']) expect(usage.replaceAll('blockedBy', '')).not.toContain(column);
    expect(usage).toContain('the id that @work create returns, the id and work_id on a board row, and the item_id a command takes are the same value');
  } finally { await close(); }
});

it('answers @work end and @work gate on the Being\'s command channel in fixed shapes', async () => {
  const { native, being, person, finishNative, close, startable } = await taskFixture();
  try {
    const id: string = (await person('work/items', 'POST', startable)).body.id;
    const turn: number = (await being('board')).latest;
    // gate: nothing in hand, then the task the Being just took.
    expect(await being('gate', { turn_start_seq: turn })).toEqual({ verdict: 'pass', why: 'no_active_item' });
    await being('claim', { item_id: id, reason: '报名页归我跟' });
    expect(await being('gate', { turn_start_seq: turn })).toEqual({ verdict: 'block', itemId: id, blocksSoFar: 0,
      prompt: '你手上有『做活动报名页』在进行，这一轮结束前要交代：做完、在等、要问，还是放回？用 @work end。' });
    expect(await being('gate', {})).toEqual({ error: 'turn_start_seq 必须是不小于 0 的整数：这一轮开始时 @work events 返回的 latest。' });

    // end waiting: the reply is the task as the board shows it, plus what was said.
    const receipt = await being('run', { item_id: id, executor: 'codex' });
    const owner = { kind: 'being', since: expect.any(Number), reason: '报名页归我跟' };
    const waiting = await being('end', { item_id: id, outcome: 'waiting', run_id: receipt.task_id });
    expect(waiting).toEqual({ work_id: id, work_url: `beings://work/${id}`, title: '做活动报名页', uiState: 'doing', label: '在做', nextActor: 'executor', stateReason: '执行器正在做', owner,
      waiting: { kind: 'external', on: '执行器', detail: '等这次执行交回结果', since: expect.any(Number), handle: { kind: 'run', ref: receipt.task_id } },
      verdictSummary: { pass: 0, return: 0, pending: 1, not_run: 0, undeterminable: 0, total: 1 },
      end: { outcome: 'waiting', handle: { kind: 'run', ref: receipt.task_id }, verdictIds: null } });
    expect(await being('gate', { turn_start_seq: turn })).toEqual({ verdict: 'pass', why: 'ended' });
    await finishNative(native[0]);

    // end done: refused with the reason in words, then accepted once the pass can be re-checked.
    const criterionId: string = (await person(`work/items/${id}`)).body.criteria[0].id;
    expect(await being('end', { item_id: id, outcome: 'done' })).toEqual({ error: '还不能算做完：第 1 条「报名页能打开」还没有判定。每条检查项对第 1 版成果都要有「通过」的判定。' });
    await being('verdict', { item_id: id, criterionId, result: 'pass', evidence: '打开看过，没问题' });
    expect(await being('end', { item_id: id, outcome: 'done' })).toEqual({ error: expect.stringContaining('第 1 条「报名页能打开」的证据里没有可以复查的东西') });
    const verdict = await being('verdict', { item_id: id, criterionId, result: 'pass', evidence: 'curl -sI http://localhost:4321/signup → 200，exit 0' });
    const done = await being('end', { item_id: id, outcome: 'done', reason: '报名页能打开了' });
    expect(done).toEqual({ work_id: id, work_url: `beings://work/${id}`, title: '做活动报名页', uiState: 'done', label: '已做完', nextActor: 'nobody', stateReason: '已做完', owner, waiting: null,
      verdictSummary: { pass: 1, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: 1 },
      end: { outcome: 'done', handle: null, verdictIds: [verdict.verdict.id] } });
    expect((await person(`work/items/${id}`)).body.closed).toEqual({ outcome: 'done', at: expect.any(Number), by: { kind: 'being', sceneId: 'calling-scene' }, reason: '报名页能打开了' });
    expect(await being('end', { item_id: id, outcome: 'putback', reason: '再放回去' })).toEqual({ error: '这个任务已经完成。已经结束的任务没有去向可交代。' });
    expect(await being('reopen', { item_id: id })).toEqual({ error: '重新打开要由人来做。你觉得结错了，用 @work note 留言说明，或开一张决定卡请人定。' });

    // end ask: the reply carries the decision it opened. end without an item, or for a task that is not the Being's, says so.
    const other: string = (await person('work/items', 'POST', { ...startable, title: '整理活动照片' })).body.id;
    expect(await being('end', { outcome: 'putback', reason: '不做了' })).toEqual({ error: '缺少 item_id：请指明是哪条任务。' });
    expect(await being('end', { item_id: other, outcome: 'putback', reason: '不做了' })).toEqual({ error: '这个任务的负责人是待认领，还不是你。先用 @work claim 认领，再交代它的去向。' });
    await being('claim', { item_id: other, reason: '照片也归我' });
    const options = [{ id: 'date', label: '按日期分', consequence: '找某一天的方便' }, { id: 'person', label: '按人分', consequence: '找某个人的方便，要先认脸' }];
    const asked = await being('end', { item_id: other, outcome: 'ask', question: '照片怎么分', options });
    expect(asked).toMatchObject({ work_id: other, uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '等你决定：照片怎么分',
      waiting: { kind: 'human_decision', detail: '照片怎么分', handle: { kind: 'decision', ref: asked.decision.id } },
      end: { outcome: 'ask', handle: { kind: 'decision', ref: asked.decision.id }, verdictIds: null },
      decision: { id: expect.stringMatching(/^decision_/), workId: other, status: 'open', question: '照片怎么分', options, createdBy: 'being' } });
    expect(Object.keys(asked).sort()).toEqual(['decision', 'end', 'label', 'nextActor', 'owner', 'stateReason', 'title', 'uiState', 'verdictSummary', 'waiting', 'work_id', 'work_url']);
    // The same answer on the desktop route, wrapped as every task route is.
    expect((await person(`work/gate?turn_start_seq=${turn}`)).body).toEqual({ ok: true, data: { verdict: 'pass', why: 'ended' } });
  } finally { await close(); }
});
