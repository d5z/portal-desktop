import {ClientCapabilityRuntime} from '../../desktop/main/capabilities/runtime';
import {workCapability} from '../../desktop/main/work/capability';
import { withoutWorkOutputDirectory, workInputReceipt, workProgressReceipt } from '../../desktop/shared/work/prompts';
import { workTurnRequest } from '../../desktop/shared/work/view';
import { expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ClientCommandServer } from '../../desktop/main/portal/client-server';
import { WorkNetwork } from '../../desktop/main/work/network';
import { workCliCommand } from '../../desktop/main/work/commands';
import { WorkItems } from '../../desktop/main/work/items';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { AgentError } from '../../desktop/main/agent-bridge/protocol';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import type { SceneTask, SubagentTaskDetail } from '../../desktop/shared/subagent/tasks';
import type { WorkModelSelection } from '../../desktop/shared/work/domain';

it('keeps Being authorship when a Work command has no scene metadata', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-being-source-'));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: 'being' }));
  try {
    const plan = workCliCommand('goal plan');
    expect(plan).toEqual({ operation: 'goal.plan', command: 'plan', workInput: {} });
    expect(await network.context('command' in plan ? plan.command : '')).toContain('work-plan');
    const help = workCliCommand('task create --help');
    const createHelp = JSON.parse('help' in help ? help.help : '').actions[0];
    const { projectId: _project, ...example } = createHelp.toolExample.input;
    const exampleItem = JSON.parse(await network.context('create ' + JSON.stringify(example)));
    expect(exampleItem.acceptanceCriteria).toEqual(['README.md 包含交付内容和验证方法。']);
    await expect(network.context('create ' + JSON.stringify({ ...example, acceptanceCriteria: 'A string instead of an array' })))
      .rejects.toThrow('acceptanceCriteria 必须是字符串数组');
    const item = JSON.parse(await network.context('create {"title":"No scene"}'));
    expect(item.planHistory[0].source).toBe('being');
    expect(item.sourceSceneId).toBeUndefined();
    const updated = JSON.parse(await network.context(`update ${JSON.stringify({ item_id: item.id, description: 'Changed by Being' })}`));
    expect(updated.planHistory.at(-1).source).toBe('being');
    const user = await network.handle(new Request(`beings://desktop/api/work/items/${item.id}`, {
      method: 'PATCH', headers: { 'X-Being-Endpoint': 'being', 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'Changed in the desktop' }),
    }));
    expect((await user.json()).planHistory.at(-1).source).toBe('user');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('links confirmed goals and tasks when the dedicated tool omits scene metadata', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-being-confirmation-'));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: 'being' }));
  network.sceneIds = () => ['source-scene', 'other-scene'];
  try {
    const quote = '制作离线报名网页并实际验证导出。';
    const splitRef = await network.saveSplit('being', 'source-scene', { title: '社区活动', body: quote });
    const goal = JSON.parse(await network.context('create-goal ' + JSON.stringify({
      title: '社区活动', outcome: quote, acceptanceCriteria: ['导出内容与报名一致'], status: 'active', splitRef,
    })));
    const item = JSON.parse(await network.context('create ' + JSON.stringify({ title: '报名网页', splitRef, quote })));
    expect(item).toMatchObject({ sourceSceneId: 'source-scene', confirmedExcerpt: { splitId: splitRef, text: quote } });
    const savedGoal = JSON.parse(await network.context('goal ' + goal.id));
    expect(savedGoal.splits[0].targetIds).toEqual([goal.id, item.id]);
    const reopened = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: 'being' }));
    reopened.sceneIds = network.sceneIds;
    const goalReplay = await reopened.context('create-goal ' + JSON.stringify({
      title: '社区活动', outcome: quote, acceptanceCriteria: ['导出内容与报名一致'], status: 'active', splitRef,
    }));
    expect(JSON.parse(goalReplay).id).toBe(goal.id);
    const create = (fields: object) => reopened.context('create ' + JSON.stringify(fields)).then(JSON.parse);
    expect((await create({ title: '报名网页', splitRef, quote })).id).toBe(item.id);
    const keyed = { title: '签到说明', request_id: 'check-in' };
    const [one, two] = await Promise.all([create(keyed), create(keyed)]);
    expect(one.id).toBe(two.id);
    await expect(create({ ...keyed, title: '报名说明' })).rejects.toThrow('不同的创建参数');
    await expect(network.context('create ' + JSON.stringify({ title: 'Wrong scene', splitRef }), undefined, 'other-scene'))
      .rejects.toThrow('找不到本次对话确认的拆分记录');
    const explicit = JSON.parse(await network.context('create ' + JSON.stringify({ title: 'Explicit source', scene_id: 'source-scene' })));
    expect(explicit.sourceSceneId).toBe('source-scene');
    await expect(network.context('create ' + JSON.stringify({ title: 'Invalid scene', scene_id: 'missing-scene' })))
      .rejects.toThrow('请选择当前客户端对话');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('lets Being discover projects, launch independent executors, continue, cancel and collect complete histories through its authenticated command channel', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-being-')));
  const directories = [path.join(root, '中文 Project-A'), path.join(root, 'Project-B')];
  await Promise.all(directories.map(directory => mkdir(directory)));
  const tasks: SceneTask[] = [];
  const histories = new Map<string, SubagentTaskDetail>();
  const starts: { executor: string; directory: string; message: string; modelSelection?: WorkModelSelection }[] = [];
  let releaseStarts!: () => void;
  const startGate = new Promise<void>(resolve => { releaseStarts = resolve; });
  let endpoint = 'fixture-being';
  const adapters: AgentAdapter[] = ['codex', 'deepseek'].map(executor => ({
    id: executor, name: executor, status: async () => ({ id: executor, name: executor, available: true, canExecute: true, capabilities: { models: true } }),
    list: async () => ({ projects: [], tasks: tasks.filter(task => task.executor === executor) }),
    start: async (directory, message, modelSelection) => {
      const nativeId = `${executor}-${starts.length}`;
      const id = `agent_${executor}_${nativeId}`;
      starts.push({ executor, directory, message, modelSelection });
      await startGate;
      tasks.push({ id, nativeId, executor, sceneId: '', workdir: directory, brief: message, status: 'running', createdAt: starts.length });
      histories.set(id, { taskId: id, steps: [{ at: Date.now(), kind: 'started', input: message },
        { at: 1, kind: 'tool', name: 'read', callId: id, input: 'welcome.html' }, { at: 2, kind: 'tool-result', callId: id, output: '完整中文🙂'.repeat(5000) + 'FIRST_RESULT_END' }] });
      return nativeId;
    },
    read: async id => {
      const task = tasks.find(task => task.nativeId === id)!;
      const history = histories.get(task.id)!;
      return { ...history, turns: [{ task: { ...task, id: task.id + ':initial' }, steps: history.steps }] };
    },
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
  network.permissionMode = () => 'full-access';
  network.confirmCommand = async () => true;
  network.chooseProject = async () => null;
  const clientFile = path.join(root, 'client.json');
  const server = new ClientCommandServer(clientFile, () => endpoint, {},new ClientCapabilityRuntime([workCapability((command,signal,sceneId,input)=>network.context(command,signal,sceneId,input))],async()=>{}));
  try {
    await server.start();
    const { port, token } = JSON.parse(await readFile(clientFile, 'utf8'));
    const command = async (args: string) => {
      const response = await fetch(`http://127.0.0.1:${port}/command`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ endpoint, verb: 'capability', call:{capability:'work',command:args,supervised:false,allowExec:true}, sceneId: 'calling-scene' }) });
      expect(response.status).toBe(200);
      return response.json() as Promise<{ text?: string; error?: string }>;
    };
    const help = JSON.parse((await command('cli --help')).text!);
    expect(help.groups).toEqual(['goal', 'project', 'task', 'run', 'delivery']);
    expect(help).toMatchObject({ tool: 'portal_work', toolHelp: { operation: 'task.get.help' } });
    const taskHelp = JSON.parse((await command('cli task --help')).text!);
    expect(taskHelp.actions.find((row: { operation: string }) => row.operation === 'task.delete')).toMatchObject({
      operation: 'task.delete', description: expect.any(String), command: 'heart-portal work task delete --input {JSON}', requiredId: 'item_id', approval: '删除任务',
    });
    const [ask] = JSON.parse((await command('tool task ask --help')).text!).actions;
    expect(ask.description).toMatch(/开工前.*省略 blocking.*答复.*run\.start/);
    expect(ask.description).toMatch(/已有执行会话.*本轮执行所属的对话.*blocking:true/);
    expect(ask.toolExample).toEqual({ operation: 'task.ask', input: { item_id: 'work_example', prompt: expect.any(String), request_id:'ask-1' } });
    const deliveryHelp = JSON.parse((await command('cli delivery --help')).text!);
    expect(deliveryHelp.actions).toContainEqual(expect.objectContaining({ operation: 'delivery.review-criterion', requiredId: 'item_id',
      toolExample: { operation: 'delivery.review-criterion', input: expect.objectContaining({ index: 0, verdict: 'pass' }) } }));
    expect((await command('cli task list && other-command')).error).toContain('请通过 --input');
    expect((await command('cli task create')).error).toContain('--input');
    expect(JSON.parse((await command('cli project add')).text!)).toEqual({ cancelled: true });
    for (const directory of directories) await command(`add-project ${JSON.stringify({ directory })}`);
    const projects = JSON.parse((await command('cli project list')).text!).projects.sort((a: { directory: string }, b: { directory: string }) => directories.indexOf(a.directory) - directories.indexOf(b.directory));
    expect(projects.map((project: { directory: string }) => project.directory)).toEqual(directories);
    expect(JSON.parse((await command('agents')).text!)).toMatchObject([
      { id: 'internal', available: true, canExecute: true }, { id: 'codex' }, { id: 'deepseek' },
    ]);
    const goal = JSON.parse((await command(`cli goal create --input ${JSON.stringify({
      title: '线下活动工具包', outcome: '让志愿者离线查找信息', acceptanceCriteria: ['手机可读'], status: 'active',
    })}`)).text!);
    await command(`link-project ${JSON.stringify({ project_id: projects[1].id, goal_id: goal.id })}`);
    expect((await command(`create ${JSON.stringify({ title: '无效优先级', projectId: projects[1].id, priority: 'invalid' })}`)).error)
      .toContain('请检查工作标题、描述和属性');
    const parent = JSON.parse((await command(`create ${JSON.stringify({ title: '并行制作线下活动工具包' })}`)).text!);
    const models = [{ model: 'codex-fixture' }, { provider: 'deepseek-account', model: 'deepseek-fixture' }];
    const planned = await Promise.all(models.map(async (modelSelection, index) => {
      const fields = { title: ['生成欢迎页', '生成说明页'][index], description: '生成带分类筛选、计数与空态的自包含 HTML 页面。',
        executor: ['codex', 'deepseek'][index], modelSelection, parentId: parent.id, ...(index === 0 && { acceptanceCriteria: ['筛选可用'] }) };
      const payload = JSON.stringify(fields);
      return JSON.parse((await command(index ? `create ${JSON.stringify(payload)}` : `cli task create --input ${payload}`)).text!);
    }));
    const assign = (projectId: string) => command(`cli task update --input ${JSON.stringify({ item_id: parent.id, projectId, expectedProjectId: '' })}`);
    const external = JSON.parse((await command('create {"title":"独立前置事项"}')).text!);
    const wakeup = { kind: 'task_done', itemId: external.id, executor: 'codex', instruction: '检查前置交付' };
    const automate = (rule: typeof wakeup | null) => command('automate ' + JSON.stringify({ item_id: planned[1].id, scene_id: 'calling-scene', wakeup: rule }));
    expect((await automate(wakeup)).error).toBeUndefined();
    expect((await assign(projects[1].id)).error).toContain('前置任务');
    for (const item of [parent, ...planned]) {
      expect(JSON.parse((await command('cli task detail ' + item.id)).text!).projectId).toBe('');
    }
    expect((await automate(null)).error).toBeUndefined();
    expect(JSON.parse((await assign(projects[1].id)).text!).projectId).toBe(projects[1].id);
    expect((await assign(projects[0].id)).error).toContain('任务属性已变化');
    for (const child of planned) {
      expect(JSON.parse((await command('cli task detail ' + child.id)).text!)).toMatchObject({ id: child.id, parentId: parent.id, projectId: projects[1].id });
    }
    expect(planned.map(item => [item.stage, item.executor, item.runIds])).toEqual([['todo', 'codex', []], ['todo', 'deepseek', []]]);
    expect(planned[1]).toMatchObject({ priority: 'none', labels: [], dueDate: '', parentId: parent.id });
    expect(JSON.parse((await command(`cli task get ${planned[0].id}`)).text!)).toMatchObject({ id: planned[0].id, executor: 'codex',
      latest_run: { status: 'not_started' } });
    const { modelSelection: _selection, ...legacyFields } = planned[0];
    await command(`update ${JSON.stringify({ ...legacyFields, projectId: projects[1].id, item_id: planned[0].id })}`);
    expect(starts).toHaveLength(0);
    const extraInstruction = '志愿者需要离线查看。完成后请用 Markdown 链接列出交付文件。';
    const request = { item_id: parent.id, request_id: 'work-agents', runs: planned.map((item, index) => ({
      item_id: item.id, executor: item.executor, ...(index ? { instruction: extraInstruction } : {}),
    })) };
    const parallel = (input: typeof request) => command(`cli run parallel --input ${JSON.stringify(input)}`);
    expect((await parallel({ ...request, runs: [request.runs[0], request.runs[0]] })).error).toContain('不能重复派发');
    expect((await parallel({ ...request, item_id: planned[0].id })).error).toContain('直接子任务');
    expect(JSON.parse((await parallel(request)).text!)).toMatchObject({ status: 'submitted', request_id: request.request_id });
    await vi.waitFor(() => expect(starts).toHaveLength(2));
    expect((await parallel({ ...request, runs: request.runs.slice().reverse() })).error).toContain('已用于另一组派发');
    await parallel(request);
    const group = async (wait_ms?: string) => JSON.parse((await command(`cli run group --input ${JSON.stringify({
      item_id: request.item_id, request_id: request.request_id, wait_ms,
    })}`)).text!);
    expect(await group('30')).toMatchObject({ status: 'running', timed_out: true });
    releaseStarts();
    let ids!: string[];
    await vi.waitFor(async () => {
      const status = await group();
      ids = status.runs.map((row: { run_id: string }) => row.run_id);
      expect(ids.every(Boolean)).toBe(true);
    });
    for (const [index, item] of planned.entries()) {
      expect(JSON.parse((await command(`cli task get ${item.id}`)).text!).latest_run)
        .toMatchObject({ id: ids[index], status: 'running', executor: item.executor });
      expect(JSON.parse((await command(`cli run list ${item.id}`)).text!).entries[0])
        .toMatchObject({ run_id: ids[index], status: 'running', executor: item.executor });
    }
    await parallel(request);
    expect(starts).toHaveLength(2);
    expect(starts.find(start => start.executor === 'codex')?.directory).toBe(directories[1]);
    expect(starts.find(start => start.executor === 'deepseek')?.directory).toBe(directories[1]);
    const brief = '生成欢迎页\n生成带分类筛选、计数与空态的自包含 HTML 页面。\n验收：筛选可用';
    const codexMessage = starts.find(start => start.executor === 'codex')!.message;
    expect(withoutWorkOutputDirectory(codexMessage)).toBe(brief);
    const codexTask = JSON.parse((await command('cli task detail ' + planned[0].id)).text!);
    expect(workTurnRequest(codexMessage, codexTask, ids[0], [])).toBe(brief);
    const reviewReceipt = '审核交付 v1。逐项核实并给出依据。通过后末行写 WORK_REVIEW_PASS sub_1；需返工写 WORK_REVIEW_REVISE sub_1；证据不足或需人工确认时保持待验收状态。';
    expect(workTurnRequest(brief + '\n' + reviewReceipt + '\n验收：原文', codexTask, ids[0], [])).toBe(brief + '\n验收：原文');
    expect(workTurnRequest('Show WORK_REVIEW_PASS sub_1', codexTask, ids[0], [])).toBe('Show WORK_REVIEW_PASS sub_1');
    for (const receipt of [workInputReceipt, workProgressReceipt])
      expect(workTurnRequest(brief + '\n' + receipt, codexTask, ids[0], [])).toBe(brief);
    expect(withoutWorkOutputDirectory(starts.find(start => start.executor === 'deepseek')!.message)).toBe(`生成说明页\n生成带分类筛选、计数与空态的自包含 HTML 页面。\n${extraInstruction}`);
    expect(['codex', 'deepseek'].map(executor => starts.find(start => start.executor === executor)?.modelSelection)).toEqual(models);
    // A delayed batch can refer to children the user has already closed on the board.
    const closed = await Promise.all(['done', 'cancelled'].map(async stage => {
      const fields = { title: stage, stage, executor: 'codex', projectId: projects[1].id, parentId: parent.id };
      return JSON.parse((await command(`create ${JSON.stringify(fields)}`)).text!);
    }));
    const closedBatch = { ...request, request_id: 'closed-children', runs: closed.map(item => ({ item_id: item.id, executor: item.executor })) };
    await parallel(closedBatch);
    await vi.waitFor(async () => {
      const status = await command(`cli run group --input ${JSON.stringify({ item_id: parent.id, request_id: closedBatch.request_id })}`);
      expect(JSON.parse(status.text!)).toMatchObject({ status: 'attention', runs: closed.map(() => ({ status: 'failed', error: '子任务已结束。' })) });
    });
    expect(starts).toHaveLength(2);
    const snapshot = await network.snapshot();
    expect(ids.map(id => snapshot.tasks.find(task => task.id === id)?.projectId)).toEqual([projects[1].id, projects[1].id]);
    expect(planned.map((item, index) => snapshot.items?.find(row => row.id === item.id)?.runIds.includes(ids[index]))).toEqual([true, true]);
    const rename = await command('cli project rename --input ' + JSON.stringify({ project_id: projects[0].id, name: '编辑后的项目' }));
    expect(JSON.parse(rename.text!)).toEqual({ id: projects[0].id, name: '编辑后的项目' });
    expect((await network.snapshot()).projects.find(row => row.id === projects[0].id)).toMatchObject({ name: '编辑后的项目', directory: directories[0] });
    expect((await command('cli task delete --input ' + JSON.stringify({ item_id: planned[0].id }))).error).toContain('再删除任务');
    expect((await command('cli project delete --input ' + JSON.stringify({ project_id: projects[1].id }))).error).toContain('再删除');
    expect((await network.snapshot()).items?.some(row => row.id === planned[0].id)).toBe(true);
    expect((await command(`send ${JSON.stringify({ task_id: ids[0], message: 'Premature continuation' })}`)).error).toContain('请等待上一轮结束');
    histories.get(ids[0])!.steps.push({ at: 3, kind: 'message', output: '欢迎页已生成，支持按分类筛选。' });
    tasks.find(task => task.id === ids[0])!.status = 'done'; network.bridge.invalidate();
    await network.collectResults();
    const [delivery] = JSON.parse((await command('cli delivery for-task ' + planned[0].id)).text!).entries;
    const check = { item_id: planned[0].id, resultId: delivery.id, planVersion: delivery.plan_version, index: 0, verdict: 'fail', evidence: '筛选后结果数量未变' };
    const record = (input: typeof check) => command('cli delivery review-criterion --input ' + JSON.stringify(input));
    expect((await record({ ...check, planVersion: check.planVersion + 1 })).error).toContain('交付或任务状态已变化');
    expect(JSON.parse((await record(check)).text!)).toEqual({ index: 0, verdict: 'fail', evidence: check.evidence });
    expect((await command('cli delivery accept --input ' + JSON.stringify({ item_id: planned[0].id, resultId: delivery.id, expectedVersion: check.planVersion }))).error).toContain('请先复核');
    const pass = { index: 0, verdict: 'pass', evidence: '复核后显示匹配的两条记录' };
    expect(JSON.parse((await record({ ...check, ...pass })).text!)).toEqual(pass);
    expect(JSON.parse((await command('cli task detail ' + planned[0].id)).text!))
      .toMatchObject({ stage: 'review', executions: [{ resultId: delivery.id, reviews: [pass] }] });
    await command(`send ${JSON.stringify({ task_id: ids[0], message: 'Actual follow-up from Being' })}`);
    await command(`cancel ${JSON.stringify({ task_id: ids[1] })}`);
    await network.collectResults();
    expect(await group()).toMatchObject({ status: 'attention', attention: true, runs: [
      { status: 'done', run_id: ids[0] }, { status: 'interrupted', run_id: ids[1] },
    ] });
    const reopened = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
    const restored = await reopened.handle(new Request(`beings://desktop/api/work/items/${parent.id}/run-groups/${request.request_id}`, {
      headers: { 'X-Being-Endpoint': endpoint },
    }));
    expect(await restored.json())
      .toMatchObject({ status: 'attention', runs: [{ status: 'done', run_id: ids[0] }, { status: 'interrupted', run_id: ids[1] }] });
    const cancelled = JSON.parse((await command(ids[1])).text!);
    // Legacy lookups keep their immutable text pages, including partial cancelled output.
    expect(cancelled.next).toContain('@work context ');
    let page = JSON.parse((await command(`cli run history ${ids[0]}`)).text!);
    const steps = [...page.entries];
    let pageCount = 1;
    while (page.next_cursor) {
      const input = JSON.stringify({ task_id: ids[0], cursor: page.next_cursor });
      const { text } = await command(`cli run history --input ${input}`);
      expect(Buffer.byteLength(text!)).toBeLessThanOrEqual(8192);
      page = JSON.parse(text!);
      steps.push(...page.entries);
      pageCount++;
    }
    expect(pageCount).toBeGreaterThan(2);
    expect(new Set(steps.map(step => step.id)).size).toBe(steps.length);
    expect(steps.filter(step => step.kind === 'tool-result').map(step => step.text).join('')).toBe('完整中文🙂'.repeat(5000) + 'FIRST_RESULT_END');
    expect(steps.at(-1)).toMatchObject({ field: 'output', text: 'FOLLOWUP_PRIVATE_MARKER_917' });
    expect(steps.at(-2).field).toBe('input');
    expect(withoutWorkOutputDirectory(steps.at(-2).text)).toBe('Actual follow-up from Being');
    async function readOverview(query: string, requirePagination = false) {
      let overview = JSON.parse((await command(query)).text!);
      if (requirePagination) expect(overview.next).toContain('@work context ');
      if (!overview.next) return overview;
      let full = overview.content;
      while (overview.next) {
        overview = JSON.parse((await command(overview.next.slice('@work '.length))).text!);
        full += overview.content;
      }
      return JSON.parse(full);
    }
    const project = await readOverview(`project ${projects[1].id}`);
    expect(project.tasks.map((task: SceneTask) => [task.id, task.status])).toEqual(expect.arrayContaining([[ids[1], 'interrupted']]));
    expect((await command(`start ${JSON.stringify({ executor: 'codex', workdir: root, brief: 'Unregistered directory' })}`)).error).toContain('请先添加此项目目录');
    expect(starts).toHaveLength(2);
    expect((await command('agent_codex_unknown')).error).toContain('不存在');
    const overviewTask = tasks.find(task => task.id === ids[0])!;
    overviewTask.brief = '工作详情'.repeat(25000);
    network.bridge.invalidate();
    for (const query of ['', `project ${projects[1].id}`]) {
      const overview = await readOverview(query, true);
      expect(overview.tasks.find((task: SceneTask) => task.id === ids[0]).brief).toBe(overviewTask.brief);
    }
    const fitness = JSON.parse((await command('create-goal {"title":"健身","outcome":"建立持续锻炼的习惯","acceptanceCriteria":[],"status":"active"}')).text!);
    const { project: fitnessProject } = JSON.parse((await command(`add-project ${JSON.stringify({ name: '健身', goal_id: fitness.id })}`)).text!);
    expect(fitnessProject).toMatchObject({ name: '健身', directory: '', goalId: fitness.id });
    const fitnessTitles = ['一周健身目标', '一个月健身目标', '三个月健身目标', '每日训练计划', '饮食计划'];
    for (const title of fitnessTitles) {
      const item = JSON.parse((await command(`create ${JSON.stringify({ title, projectId: fitnessProject.id })}`)).text!);
      expect(item).toMatchObject({ stage: 'todo', executor: '', runIds: [] });
    }
    const savedFitness = JSON.parse((await command(`goal ${fitness.id}`)).text!);
    expect(savedFitness.projects).toMatchObject([{ id: fitnessProject.id, tasks: fitnessTitles.map(title => ({ title })) }]);
    expect((await command(`start-with-files ${JSON.stringify({ project_id: fitnessProject.id })}`)).error).toBe('执行器当前无法接收此操作的附件。');
    const rules = (fields: object) => command('cli project rules --input ' + JSON.stringify({ project_id: fitnessProject.id, ...fields }));
    const changes = await Promise.all([rules({ executor: 'codex' }), rules({ instruction: '保存具体要求' })]);
    expect(changes.map(change => change.error)).toEqual([undefined, undefined]);
    expect(JSON.parse((await command('project ' + fitnessProject.id)).text!).project.rules).toEqual({ executor: 'codex', instruction: '保存具体要求' });
    expect(JSON.parse((await rules({ instruction: '' })).text!).rules).toEqual({ executor: 'codex' });
    await command('update ' + JSON.stringify({ item_id: closed[0].id, stage: 'todo' }));
    const dependency = { kind: 'task_done', itemId: closed[1].id, executor: 'codex', instruction: 'Wait for approval' };
    const setDependency = (wakeup: typeof dependency | null) => command('automate ' + JSON.stringify({ item_id: closed[0].id, wakeup }));
    expect((await setDependency(dependency)).error).toBeUndefined();
    const closedGroup = async () => JSON.parse((await command('cli run group --input ' + JSON.stringify({
      item_id: parent.id, request_id: closedBatch.request_id,
    }))).text!);
    const downstream = async () => JSON.parse((await command('cli task get ' + closed[0].id)).text!);
    expect(await downstream()).toMatchObject({
      stage: 'todo',
      attention: {kind:'check_dependency', id:closed[1].id, reason:expect.stringContaining('已取消')},
    });
    const attention = async () => JSON.parse((await command('attention')).text!).find((row: {id:string}) => row.id === closed[0].id);
    expect(await attention()).toMatchObject({check:{prerequisiteId:closed[1].id,reason:expect.stringContaining('已取消')}});
    await parallel(closedBatch);
    await vi.waitFor(async () => expect((await closedGroup()).runs[0].error).toContain('前置任务「cancelled」已取消'));
    expect((await setDependency(null)).error).toBeUndefined();
    expect(await attention()).toBeUndefined();
    await Promise.all([parallel(closedBatch), parallel(closedBatch)]);
    await vi.waitFor(async () => expect((await closedGroup()).runs).toMatchObject([
      { status: 'running', run_id: expect.stringMatching(/^agent_codex_/) }, { status: 'failed', error: '子任务已结束。' },
    ]));
    const beforeSwitch = page;
    endpoint = 'other-being';
    expect((await command(ids[0])).error).toContain('不存在');
    expect((await command(`context ${JSON.stringify({ snapshot: beforeSwitch.snapshot, offset: 0 })}`)).error).toContain('已过期');
    expect(starts).toHaveLength(3);
  } finally { releaseStarts(); await server.close(); network.bridge.close(); await rm(root, { recursive: true, force: true }); }
});

it('protects standalone project execution and retains history and files after an approved default deletion', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-project-removal-')));
  const endpoint = 'fixture-being';
  const task: SceneTask = { id: 'sub_standalone', sceneId: 'calling-scene', workdir: root, createdAt: 1, status: 'running', brief: 'Existing native session' };
  const details: SubagentTaskDetail = { taskId: task.id, steps: [{ kind: 'message', at: 2, output: 'Existing result' }] };
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
    network.readTasks = async () => ({ endpoint, tasks: [task] });
    network.readDetails = async () => [details];
    network.confirmCommand = async () => true;
    return network;
  };
  let network = open();
  const projectPath = '/api/subagent/projects';
  const request = (url: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop' + url, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
  }));
  try {
    const artifact = path.join(root, 'existing.md');
    await writeFile(artifact, 'Existing file');
    const project = await (await request(projectPath, 'POST', { directory: root })).json();
    const retained = await (await request('/api/work/items', 'POST', { title: 'Keep this task', projectId: project.id })).json();
    expect((await network.snapshot()).tasks.find(row => row.id === task.id)?.projectId).toBe(project.id);
    const command = 'delete-project ' + JSON.stringify({ project_id: project.id });
    await expect(network.context(command)).rejects.toThrow('再删除');
    expect((await network.snapshot()).projects.some(row => row.id === project.id)).toBe(true);
    task.status = 'done';
    const ledger = new WorkItems(path.join(root, 'work-projects', 'items'));
    await ledger.update(endpoint, data => {
      data.items.find(item => item.id === retained.id)!.runIds = [task.id];
    });
    network = open();
    expect(JSON.parse(await network.context(command))).toEqual({ id: project.id });
    expect(await (await request('/api/work/items/' + retained.id)).json()).toMatchObject({ id: retained.id, projectId: '', runIds: [task.id] });
    expect(await (await request('/api/subagent/tasks/' + task.id)).json()).toEqual(details);
    expect(await readFile(artifact, 'utf8')).toBe('Existing file');
  } finally { await rm(root, { recursive: true, force: true }); }
});
