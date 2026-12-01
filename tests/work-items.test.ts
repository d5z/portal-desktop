import { expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { WorkItems } from '../desktop/main/portal/work-items';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { AgentError, type AgentAdapter } from '../desktop/main/agent-bridge/types';
import type { SceneTask, SubagentTaskDetail } from '../desktop/shared/types';
import type { WorkItem, WorkItemFields, WorkItemView } from '../desktop/shared/work';

it('answers board pipes with a copyable client command and still runs board without a pipe', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-board-pipe-'));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: 'fixture' }));
  try {
    for (const payload of ['', ' {"view":"all"}']) {
      const command = `@task board${payload}`;
      expect(JSON.parse(await network.task(`board${payload}`))).toMatchObject({ ok: true });
      for (const pipe of ['| head', '| head -c 1500', '| head -n 20']) {
        expect(JSON.parse(await network.task(`board${payload} ${pipe}`))).toEqual({
          ok: false, error: { code: 'invalid_argument', message: '@task 是客户端命令，不经过 shell，不能用管道。' },
          next_action: `去掉管道后直接执行：${command}`, retryable: false,
        });
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

it('identifies unquoted pipes for task verbs while preserving pipes in JSON strings', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-task-pipe-'));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: 'fixture' }));
  network.readTasks = async () => ({ endpoint: 'fixture', tasks: [], subagentReady: true });
  try {
    for (const payload of ['', ' {"view":"all"}']) {
      for (const pipe of ['head', 'tail -5', 'jq .', 'grep x']) {
        const command = `board${payload}`;
        expect(JSON.parse(await network.task(`${command} | ${pipe}`))).toEqual({
          ok: false, error: { code: 'invalid_argument', message: '@task 是客户端命令，不经过 shell，不能用管道。' },
          next_action: `去掉管道后直接执行：@task ${command}`, retryable: false,
        });
      }
    }
    for (const command of ['here {}', 'note {"title":"example"}']) {
      expect(JSON.parse(await network.task(`${command} | head`))).toEqual({
        ok: false, error: { code: 'invalid_argument', message: '@task 是客户端命令，不经过 shell，不能用管道。' },
        next_action: `去掉管道后直接执行：@task ${command}`, retryable: false,
      });
    }
    const note = JSON.parse(await network.task('note {"title":"left | right"}'));
    expect(note, JSON.stringify(note)).toMatchObject({ ok: true, title: 'left | right' });
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

it.each(['internal', 'codex', 'deepseek'])('reconciles an accepted %s launch and preserves the goal revisions of both HTML deliveries', async executor => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-reconcile-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, pid: 7, endpoint });
  const root = executor === 'internal' ? 'sub_fixture' : `agent_${executor}_native`;
  const results = new Map<string, SubagentTaskDetail>();
  const tasks: SceneTask[] = [];
  const html = path.join(directory, '议程 (活动).html');
  const related = path.join(directory, 'sign-in.html');
  let followUp = '';
  const createTask = (id: string, session: string, parentTaskId?: string) => {
    const task: SceneTask = { id, session, parentTaskId, workdir: directory, sceneId: 'scene', status: 'running', createdAt: Date.now() };
    tasks.push(task);
    return task;
  };
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/results')) return Response.json({ delivered: true });
    if (String(url).endsWith('/messages')) {
      followUp = JSON.parse(String(init?.body)).message;
      createTask('sub_followup', tasks[0].session!, root);
      return Response.json({ task_id: 'sub_followup' });
    }
    const key = new Headers(init?.headers).get('X-Work-Launch');
    expect(key).toMatch(/^[a-f0-9-]{36}$/);
    createTask(root, `work-${key}`);
    return new Response('accepted then gateway timed out', { status: 504, headers: { 'Content-Type': 'text/plain' } });
  });
  const turns: NonNullable<SubagentTaskDetail['turns']> = [];
  const nativeStart = vi.fn<AgentAdapter['start']>(async (_directory, message, _model, onCreated) => {
    await onCreated?.('native');
    const task = createTask(root, 'native');
    turns.push({ task: { ...task, id: `${root}:first` }, steps: [{ at: task.createdAt, kind: 'started', input: message }] });
    throw new AgentError('accepted then gateway timed out', 504);
  });
  const bridge = new AgentBridge([{
    id: executor, name: executor, status: async () => ({ id: executor, name: executor, available: true }),
    list: async () => ({ projects: [], tasks: tasks.map(task => ({ ...task, executor, nativeId: 'native' })) }),
    start: nativeStart, read: async () => ({ taskId: root, steps: [], turns }),
    send: async (_id, message) => { followUp = message; return { turnId: 'second' }; }, cancel: async () => {}, close: () => {},
  }]);
  const createNetwork = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks: executor === 'internal' ? tasks : [], subagentReady: true });
    network.readDetails = async (_endpoint, ids) => ids.flatMap(id => results.get(id) || []);
    if (executor !== 'internal') network.bridge = bridge;
    return network;
  };
  let network = createNetwork();
  const request = (url: string, method = 'GET', body?: object, headers?: Record<string, string>) => network.handle(new Request(`beings://desktop/api/${url}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const goalFields = { title: '筹备社区开放日', outcome: '离线管理开放日', acceptanceCriteria: ['志愿者能在手机查看'], status: 'active' };
    const goal = JSON.parse(await network.context(`create-goal ${JSON.stringify(goalFields)}`, undefined, 'scene'));
    expect(goal).toMatchObject({ version: 1, work_url: `beings://work/${goal.id}` });
    expect(JSON.parse(await network.context('goals'))).toMatchObject([{ id: goal.id }]);
    const project = await (await request('subagent/projects', 'POST', { directory })).json();
    expect(project.goalId).toBeUndefined();
    const linked = JSON.parse(await network.context(`link-project ${JSON.stringify({ project_id: project.id, goal_id: goal.id })}`));
    // The directory has no task yet: nothing was there to come under the goal (SPEC-D1 §1.5).
    expect(linked).toMatchObject({ id: project.id, goalId: goal.id, filled: 0 });
    const plan = { title: '会议议程', description: '', executor, projectId: project.id, priority: 'none', labels: [], dueDate: '', parentId: '',
      goal: '离线浏览议程', specification: '带分类筛选', acceptanceCriteria: ['有空态'] };
    const item = await (await request('work/items', 'POST', plan)).json();
    // The task said no goal: it took the one its directory gives new tasks.
    expect(item.goalId).toBe(goal.id);
    const launch = await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' });
    expect(launch.status).toBe(504);
    if (executor === 'internal') expect(await launch.text()).toBe('accepted then gateway timed out');
    const launchedPrompt = executor === 'internal' ? JSON.parse(String(fetcher.mock.calls[0][1]?.body)).brief : nativeStart.mock.calls[0][1];
    expect(launchedPrompt).toBe('会议议程\n\n任务目标：离线浏览议程\n\n规格：带分类筛选\n\n验收标准：\n- 有空态');
    const changedGoal = { ...goalFields, goal_id: goal.id, expectedVersion: 1, outcome: '增加无障碍筛选提示' };
    expect(JSON.parse(await network.context(`update-goal ${JSON.stringify(changedGoal)}`))).toMatchObject({ version: 2 });
    expect((await request(`work/goals/${goal.id}`, 'PATCH', changedGoal)).status).toBe(409);
    network = createNetwork();
    bridge.invalidate();
    const recovered = await (await request(`work/items/${item.id}/dispatch`)).json();
    expect(recovered).toMatchObject({ task_id: root, status: 'started' });
    expect(await (await request(`work/items/${item.id}`)).json()).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor' });
    expect(await (await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' })).json()).toMatchObject({ task_id: root, status: 'started' });
    expect(tasks).toHaveLength(1);
    expect(executor === 'internal' ? fetcher : nativeStart).toHaveBeenCalledTimes(1);
    // Nothing sets a state directly: the board routes are gone and an edit cannot carry a stage. A person cannot confirm completion while the run is out.
    expect((await request('work/items/batch', 'POST', { ids: [item.id] })).status).toBe(404);
    expect((await request('work/items/order', 'POST', { id: item.id, before: '' })).status).toBe(404);
    expect((await request(`work/items/${item.id}`, 'PATCH', { ...plan, stage: 'done' })).status).toBe(400);
    const complete = () => request(`work/items/${item.id}/complete`, 'POST', { source: 'human_confirmed' });
    expect((await complete()).status).toBe(409);
    const finish = async (source: string, followup = false) => {
      await writeFile(html, source);
      await writeFile(related, '<h1>另一个任务的签到页</h1>');
      const task = tasks.at(-1)!;
      const endedAt = Date.now();
      task.status = 'done';
      task.endedAt = endedAt;
      const message = { kind: 'message' as const, at: endedAt,
        output: followup ? `新版保存为 \`${html}\`。参考了[帮助](https://example.invalid/help.html)。`
          : `本轮交付：[议程](<${html}>)。同目录的 \`${related}\` 由另一项任务交付。` };
      if (executor === 'internal') results.set(task.id, { taskId: task.id, steps: [message] });
      else if (followup) turns.push({ task: { ...task, id: `${root}:second` }, steps: [message] });
      else { Object.assign(turns[0].task, { status: 'done', endedAt }); turns[0].steps.push(message); }
      bridge.invalidate();
      if (!followup) {
        const early = await request(`subagent/tasks/${root}/messages`, 'POST', { message: '增加标题搜索' });
        expect(early.status).toBe(409);
        expect(tasks).toHaveLength(1);
      }
      await network.collectResults();
    };
    await finish('<h1>首版议程</h1>');
    const changed = { ...plan, specification: '加搜索', expectedVersion: 1 };
    expect((await request(`work/items/${item.id}`, 'PATCH', changed)).status).toBe(200);
    expect((await request(`work/items/${item.id}`, 'PATCH', changed)).status).toBe(409);
    const stale = await request(`subagent/tasks/${root}/messages`, 'POST', { message: '增加标题搜索' }, { 'X-Work-Plan-Version': '1' });
    expect(stale.status).toBe(409);
    expect(followUp).toBe('');
    // Since S6a a Being cannot go on with a run by `@work send`: it is refused and the executor hears nothing. The person goes on with it from the page.
    await expect(network.context(`send ${JSON.stringify({ task_id: root, message: '增加标题搜索' })}`, undefined, 'scene')).rejects.toThrow('"code":"forbidden_boundary"');
    expect(followUp).toBe('');
    expect((await request(`subagent/tasks/${root}/messages`, 'POST', { message: '增加标题搜索' })).status).toBeLessThan(300);
    expect(followUp).toBe('增加标题搜索');
    expect((await complete()).status).toBe(409);
    await finish('<h1>新版议程</h1><input type="search">', true);
    const delivered: WorkItemView = await (await request(`work/items/${item.id}`)).json();
    expect(delivered.planHistory?.map(row => row.version)).toEqual([1, 2]);
    expect(delivered.executions?.map(row => [row.planVersion, row.deliveryVersion])).toEqual([[1, 1], [2, 2]]);
    expect(delivered.executions?.map(row => row.goalRevision)).toEqual([{ goalId: goal.id, version: 1 }, { goalId: goal.id, version: 2 }]);
    expect(delivered.executions?.map(row => row.files?.map(file => file.source))).toEqual([[html], [html]]);
    expect(await readFile(delivered.executions![0].files![0].path, 'utf8')).toBe('<h1>首版议程</h1>');
    expect(await readFile(delivered.executions![1].files![0].path, 'utf8')).toContain('type="search"');
    const historical = JSON.parse(await network.context(`result ${delivered.executions![0].resultId}`, undefined, 'scene'));
    expect(historical).toMatchObject({ deliveryVersion: 1, files: delivered.executions![0].files });
    // The acceptance line written at creation is the task's one check. The person judges it on the second delivery, then confirms.
    expect(delivered).toMatchObject({ uiState: 'waiting_check', criteria: [{ text: '有空态', addedBy: 'human' }] });
    expect((await complete()).status).toBe(409);
    const verdict = { criterionId: delivered.criteria![0].id, result: 'pass', evidence: '清空筛选后出现空态', source: 'human_confirmed' };
    expect((await request(`work/items/${item.id}/verdicts`, 'POST', verdict)).status).toBe(201);
    expect((await (await complete()).json()).data.item).toMatchObject({ uiState: 'done', label: '已做完', acceptedDeliveryVersion: 2, closed: { outcome: 'done', by: { kind: 'human' } } });
    // SPEC-D1 §2: the tasks of a goal are the ones that name it, listed flat with how many are done; `projects` are the directories that give new tasks this goal.
    expect(JSON.parse(await network.context(`goal ${goal.id}`))).toMatchObject({ version: 2, done: 1, total: 1, waiting: 0,
      tasks: [{ id: item.id, projectId: project.id, uiState: 'done', label: '已做完', acceptedDeliveryVersion: 2 }], projects: [{ id: project.id }] });
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
});

it('archives a result when its task starts and finishes during a ledger read', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-fast-result-')));
  const endpoint = 'fixture';
  const html = path.join(directory, 'gallery.html');
  const tasks: SceneTask[] = [];
  let blockLedger = false;
  let ledgerReadStarted!: () => void;
  let resumeLedgerRead!: () => void;
  const readingLedger = new Promise<void>(resolve => { ledgerReadStarted = resolve; });
  const ledgerGate = new Promise<void>(resolve => { resumeLedgerRead = resolve; });
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const createdAt = Date.now();
    tasks.push({ id: 'sub_gallery', sceneId: 'scene', workdir: directory,
      session: `work-${new Headers(init?.headers).get('X-Work-Launch')}`, status: 'done', createdAt, endedAt: createdAt });
    return Response.json({ task_id: 'sub_gallery' });
  });
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 7 }), fetcher);
  network.sceneIds = () => ['scene'];
  network.chooseProject = async directory => directory || null;
  network.readTasks = async () => {
    if (blockLedger) {
      blockLedger = false;
      ledgerReadStarted();
      await ledgerGate;
    }
    return { endpoint, tasks, subagentReady: true };
  };
  network.readDetails = async () => [{ taskId: 'sub_gallery', steps: [{ kind: 'message', at: Date.now(), output: `[照片墙](<${html}>)` }] }];
  const command = async (args: string) => JSON.parse(await network.context(args, undefined, 'scene'));
  let collecting: Promise<void> | undefined;
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    await writeFile(html, '<h1>照片墙</h1>');
    const { project } = await command(`add-project ${JSON.stringify({ directory })}`);
    const item = await command(`create ${JSON.stringify({ title: '生成照片墙', projectId: project.id, executor: 'internal', acceptanceCriteria: '照片墙能打开' })}`);
    blockLedger = true;
    collecting = network.collectResults();
    await readingLedger;
    expect(await command(`run ${JSON.stringify({ item_id: item.id })}`)).toMatchObject({ task_id: 'sub_gallery' });
    resumeLedgerRead();
    await collecting;
    const [outcome] = await command(`results ${item.id}`);
    expect(outcome).toMatchObject({ uiState: 'waiting_check', label: '等你检查', result: { deliveryVersion: 1, files: [{ source: html }] } });
    expect(await readFile(outcome.result.files[0].path, 'utf8')).toBe('<h1>照片墙</h1>');
  } finally { resumeLedgerRead(); await collecting; await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
});

it('allows a fresh launch only after the original Portal admission is proven absent', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-missing-admission-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, pid: 7, endpoint });
  const keys: string[] = [];
  let verified = false;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const route = new URL(String(url)).pathname;
    if (route.endsWith('/resolve')) {
      expect(route).toBe(`/api/subagent/dispatches/${keys[0]}/resolve`);
      expect(JSON.parse(String(init?.body))).toEqual({ admission: 'fixture-epoch' });
      return Response.json({ status: verified ? 'not_accepted' : 'unconfirmed' });
    }
    keys.push(new Headers(init?.headers).get('X-Work-Launch')!);
    return keys.length === 1 ? new Response('not connected', { status: 408 }) : Response.json({ task_id: 'sub_retried' });
  });
  const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  const request = (route: string, method = 'GET', body?: object) => network.handle(new Request(`beings://desktop/api/${route}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', launchAdmission: 'fixture-epoch' }));
    const project = await (await request('subagent/projects', 'POST', { directory })).json();
    const item = await (await request('work/items', 'POST', { title: '生成 HTML', description: '', executor: 'internal',
      projectId: project.id, priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: ['页面能打开'] })).json();
    const launch = () => request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' });
    expect((await launch()).status).toBe(408);
    expect(await (await launch()).json()).toMatchObject({ status: 'unconfirmed' });
    expect(keys).toHaveLength(1);
    verified = true;
    expect(await (await request(`work/items/${item.id}/dispatch`)).json()).toMatchObject({ status: 'failed' });
    expect(await (await launch()).json()).toMatchObject({ task_id: 'sub_retried' });
    expect(await (await launch()).json()).toMatchObject({ task_id: 'sub_retried', status: 'started' });
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
});

it('makes a persisted result available while notification delivery is still pending', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-pending-callback-'));
  const endpoint = 'fixture';
  let started!: () => void;
  let finish!: () => void;
  const deliveryStarted = new Promise<void>(resolve => { started = resolve; });
  const holdDelivery = new Promise<void>(resolve => { finish = resolve; });
  const rows = new WorkItems(path.join(directory, 'work-projects', 'items'));
  const result = { id: 'agent_codex_fixture:turn', taskId: 'agent_codex_fixture', executor: 'codex', status: 'done' as const,
    summary: '审核完成', title: 'HTML 审核', sceneId: 'scene', at: Date.now(), deliveryVersion: 1 };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), async () => {
    started();
    await holdDelivery;
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.readDetails = async () => [];
  let publishing: Promise<void> | undefined;
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    await rows.update(endpoint, data => { data.results.push(result); });
    publishing = network.collectResults();
    await deliveryStarted;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const read = network.context('results', undefined, 'scene').then(JSON.parse);
      await expect(Promise.race([read, new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 2000); })]))
        .resolves.toEqual([result]);
    } finally { clearTimeout(timer); }
  } finally {
    finish();
    await publishing;
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

it('keeps plans separate from runs, collects native results once and restores review, notes and artifacts', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-items-')));
  const project = path.join(root, 'project');
  const endpoint = 'fixture';
  const runtime = () => ({ directory: root, pid: 7, endpoint });
  const posted: unknown[] = [];
  const native: SceneTask[] = [];
  const internal: SceneTask[] = [];
  const details = new Map<string, SubagentTaskDetail>();
  const steer = vi.fn(async () => {});
  const send = vi.fn(async () => ({ turnId: 'followup' }));
  const network = new WorkNetwork(() => 'beings://desktop/', runtime, async (url, init) => {
    expect(String(url)).toBe('http://127.0.0.1:4321/api/subagent/results');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture');
    const payload = JSON.parse(String(init?.body));
    posted.push(payload);
    if (payload.event_id === 'agent_codex_bad:bad') return Response.json({ error: 'Invalid Work result' }, { status: 400 });
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: internal, subagentReady: true });
  network.sceneIds = () => ['scene'];
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const task: SceneTask = { id: 'agent_codex_fixture', nativeId: 'fixture', executor: 'codex', workdir: directory,
        status: 'running', createdAt: Date.now(), sceneId: '', brief: message };
      native.push(task);
      details.set(task.id, { taskId: task.id, steps: [], turns: [{ task: { ...task, id: task.id + ':turn' },
        steps: [{ at: task.createdAt, kind: 'started', input: message }, { at: task.createdAt, kind: 'message', output: '完成验收' }] }] });
      return 'fixture';
    },
    read: async () => details.get(native[0].id)!,
    send, steer, cancel: async () => {}, close: () => {},
  }]);
  const request = (url: string, method = 'GET', body?: object, sceneId = 'scene') => network.handle(new Request('beings://desktop/api/' + url, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': sceneId, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await mkdir(project);
    await writeFile(path.join(project, 'result.txt'), '验收结果');
    await writeFile(path.join(root, 'outside.txt'), 'outside');
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    await new WorkItems(path.join(root, 'work-projects', 'items')).update(endpoint, data => {
      data.results.push({ id: 'agent_codex_bad:bad', taskId: 'agent_codex_bad', executor: 'codex', sceneId: '', title: '无效回执', summary: '', status: 'done', at: Date.now() });
    });
    const savedProject = await (await request('subagent/projects', 'POST', { directory: project })).json();
    const projectRules = await request(`subagent/projects/${savedProject.id}`, 'PATCH', { executor: 'codex' });
    expect(projectRules.status).toBe(200);
    expect(JSON.parse(await network.context(`project ${savedProject.id}`)).project.rules).toEqual({ executor: 'codex' });
    const fields: WorkItemFields = { title: '验证产物', description: '读取项目中的验收文件', projectId: savedProject.id, goalId: '', executor: '',
      priority: 'high', labels: ['质量'], dueDate: '2026-11-24', parentId: '' };
    const response = await request('work/items', 'POST', fields);
    expect(response.status).toBe(201);
    const plan: WorkItem = await response.json();
    expect(native).toHaveLength(0);
    const child = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, title: '检查记录', parentId: plan.id })));
    // Taking a task on does not put it in "doing": nothing is running, so it stays queued, and no run is created.
    const claimed = await request(`work/items/${child.id}/owner`, 'POST', { kind: 'human', reason: '这条我自己来' }, '');
    expect(claimed.status).toBe(200);
    expect((await claimed.json()).data.item).toMatchObject({ id: child.id, uiState: 'queued', label: '排队中', nextActor: 'you', runIds: [] });
    expect((await request('work/items/batch', 'POST', { ids: [child.id] })).status).toBe(404);
    expect((await request('work/items/' + plan.id, 'PATCH', { ...fields, parentId: child.id })).status).toBe(409);
    expect((await request('work/items/' + plan.id + '/artifacts', 'POST', { value: '../outside.txt' })).status).toBe(400);
    expect((await request('work/items/' + plan.id + '/artifacts', 'POST', { value: 'result.txt' })).status).toBe(201);
    await network.context('note ' + JSON.stringify({ item_id: plan.id, value: '只检查项目范围。' }));
    const dispatchPath = `work/items/${plan.id}/dispatch`;
    const dispatchBody = { scene_id: 'scene', before: child.id };
    // A task with no check cannot be handed out. One check added afterwards is enough.
    const unchecked = await request(dispatchPath, 'POST', dispatchBody);
    expect([unchecked.status, await unchecked.json()]).toEqual([409, { ok: false, error: { code: 'forbidden_boundary', message: '这件事还没有检查项，先用 @task note 加至少一条再开工。' },
      next_action: `先用 @task note {"item_id":"${plan.id}","checks":["…"]} 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」`, retryable: false }]);
    expect((await request(`work/items/${plan.id}/criteria`, 'POST', { text: '验收文件读得到' })).status).toBe(201);
    const dispatchResponse = await request(dispatchPath, 'POST', dispatchBody);
    expect(dispatchResponse.status).toBe(201);
    const firstDispatch = await dispatchResponse.json();
    expect(native).toHaveLength(0);
    expect(await (await request(`work/items/${plan.id}`)).json()).toMatchObject({ dispatch: firstDispatch });
    expect((await request(dispatchPath, 'POST', dispatchBody)).status).toBe(409);
    expect((await request(dispatchPath, 'PATCH', { dispatch_id: firstDispatch.id, queued: false })).status).toBe(200);
    const dispatch = await (await request(dispatchPath, 'POST', dispatchBody)).json();
    expect(dispatch.id).not.toBe(firstDispatch.id);
    expect((await request(dispatchPath, 'PATCH', { dispatch_id: dispatch.id, queued: true })).status).toBe(200);
    const run = { item_id: plan.id, dispatch_id: dispatch.id, executor: 'codex' };
    await expect(network.context('run ' + JSON.stringify({ ...run, dispatch_id: 'stale' }), undefined, 'scene')).rejects.toThrow('接管请求已变化');
    expect(native).toHaveLength(0);
    const receipt = JSON.parse(await network.context('run ' + JSON.stringify(run), undefined, 'scene'));
    expect(receipt).toMatchObject({ work_url: `beings://work/${plan.id}`, next_step: expect.stringContaining('派发轮只确认启动') });
    expect(JSON.parse(await network.context('run ' + JSON.stringify(run), undefined, 'scene'))).toMatchObject({ status: 'started', task_id: receipt.task_id });
    expect(native).toHaveLength(1);
    expect(receipt.task_id).toBe(native[0].id);
    expect((await request(`subagent/tasks/${receipt.task_id}/steer`, 'POST', { message: '补充说明' })).status).toBe(200);
    expect(steer).toHaveBeenCalledWith('fixture', '补充说明');
    expect((await request('work/items/' + plan.id + '/runs', 'POST', { scene_id: 'scene', request_id: 'new-run' })).status).toBe(409);
    expect((await network.snapshot()).items?.map(row => row.id)).toEqual([plan.id, child.id]);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({ uiState: 'doing', label: '在做', executor: 'codex', runIds: [receipt.task_id] });
    const busyDelete = await request(`work/items/${plan.id}`, 'DELETE');
    expect(busyDelete.status).toBe(409);
    expect(await busyDelete.json()).toMatchObject({ error: '请等派发或执行结束后再删除任务。' });
    native[0].status = 'done';
    details.get(native[0].id)!.turns![0].task.status = 'done';
    internal.push({ id: 'sub_fixture', status: 'failed', sceneId: 'scene', createdAt: Date.now(), endedAt: Date.now(), brief: '内置失败' });
    network.bridge.invalidate();
    await Promise.all([network.collectResults(), network.collectResults()]);
    await network.collectResults();
    expect(posted).toHaveLength(2);
    expect(posted).toEqual(expect.arrayContaining([expect.objectContaining({ event_id: 'agent_codex_bad:bad' }), expect.objectContaining({ task_id: receipt.task_id, scene_id: 'scene', summary: '完成验收' })]));
    const result = JSON.parse(await network.context('results'));
    expect(result).toHaveLength(3);
    expect(result.find((row: { id: string }) => row.id === 'agent_codex_bad:bad')).toMatchObject({ delivered: false, delivery: { error: '回执送达失败（HTTP 400）' } });
    expect(result.find((row: { taskId: string }) => row.taskId === receipt.task_id)).toMatchObject({ delivered: true, status: 'done', planVersion: 1, deliveryVersion: 1 });
    expect(JSON.parse(await network.context('results', undefined, 'scene'))).toEqual(result.filter((row: { sceneId: string }) => row.sceneId === 'scene'));
    const selected = await network.context(`results ${plan.id} ${child.id}`, undefined, 'scene');
    expect(selected.trim().split('\n')).toHaveLength(4);
    expect(JSON.parse(selected)).toMatchObject([
      { work_id: plan.id, work_url: `beings://work/${plan.id}`, uiState: 'waiting_check', label: '等你检查', result: { taskId: receipt.task_id, summary: '完成验收' } },
      { work_id: child.id, uiState: 'queued', label: '排队中', result: null },
    ]);
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'other-scene'))[0].result).toBeNull();
    const context = JSON.parse(await network.context(plan.id));
    expect(context.item).toMatchObject({ runIds: [receipt.task_id], artifacts: [path.join(project, 'result.txt')],
      notes: [expect.objectContaining({ text: '只检查项目范围。' })] });
    // The item stores no stage and no stage log. What happened to it is the event stream, and its state is derived from that.
    expect(Object.keys(context.item).filter(key => /stage/i.test(key))).toEqual([]);
    const happened: { type: string }[] = (await (await request(`work/events?workId=${plan.id}`)).json()).data.events;
    // The second entry is the run refused above while the first was still out.
    expect(happened.map(event => event.type).filter(type => /^(run|delivery)_/.test(type))).toEqual(['run_started', 'run_failed_to_start', 'run_finished', 'delivery_ready']);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({ uiState: 'waiting_check', label: '等你检查', stateReason: '第 1 版成果还有 1 条检查没看' });
    expect(context.conversation[0].turns[0].steps.at(-1).output).toBe('完成验收');
    expect((await request(`subagent/tasks/${receipt.task_id}/messages`, 'POST', { message: '补充说明' }, 'other-scene')).status).toBe(200);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.uiState).toBe('doing');
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'scene'))[0]).toMatchObject({ uiState: 'doing', label: '在做', result: null });
    native[0].status = 'failed';
    details.get(native[0].id)!.turns!.push({
      task: { ...native[0], id: native[0].id + ':followup', error: '续聊失败' },
      steps: [{ kind: 'started', at: Date.now(), input: '补充说明' }],
    });
    network.bridge.invalidate();
    await network.collectResults();
    // A failed round has no state word of its own: the task waits for you, and the reason carries the executor's error.
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({ uiState: 'waiting_you', label: '等你', stateReason: '上一轮失败：续聊失败' });
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'scene'))[0]).toMatchObject({
      uiState: 'waiting_you', label: '等你', result: { id: receipt.task_id + ':followup', sceneId: 'scene', summary: '续聊失败' },
    });
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'other-scene'))[0].result).toBeNull();
    // Cards are not dragged between columns any more: the order route is gone and both tasks are where their events put them.
    expect((await request('work/items/order', 'POST', { id: child.id, before: plan.id })).status).toBe(404);
    expect((await network.snapshot()).items?.map(row => [row.id, row.uiState])).toEqual([[plan.id, 'waiting_you'], [child.id, 'queued']]);
    // Ending a task is the person's confirmation, one task at a time. The delivered one has its check judged first.
    // This fixture's requests carry a scene, so they are the Being's. The person's requests carry none.
    expect((await request(`work/items/${child.id}/complete`, 'POST', { source: 'human_confirmed' })).status).toBe(403);
    const confirm = (id: string) => request(`work/items/${id}/complete`, 'POST', { source: 'human_confirmed' }, '');
    expect((await confirm(plan.id)).status).toBe(409);
    const [check] = (await network.snapshot()).items!.find(row => row.id === plan.id)!.criteria!;
    expect((await request(`work/items/${plan.id}/verdicts`, 'POST', { criterionId: check.id, result: 'pass', evidence: '第 1 版里读到了验收文件', source: 'human_confirmed' }, '')).status).toBe(201);
    for (const id of [plan.id, child.id]) expect((await confirm(id)).status).toBe(200);
    expect((await request('work/results/read', 'POST', { id: receipt.task_id + ':turn' })).status).toBe(200);
    const restarted = new WorkNetwork(() => 'beings://desktop/', runtime);
    restarted.readTasks = network.readTasks;
    restarted.sceneIds = network.sceneIds;
    const persisted = await restarted.snapshot();
    expect(persisted.items?.map(row => [row.uiState, row.label, row.closed?.outcome, row.closed?.by.kind])).toEqual([['done', '已做完', 'done', 'human'], ['done', '已做完', 'done', 'human']]);
    expect(persisted.results?.entries.find(row => row.id === receipt.task_id + ':turn')).toMatchObject({ read: true, delivered: true });
    expect(JSON.parse(await restarted.context('run ' + JSON.stringify(run), undefined, 'scene'))).toMatchObject({ task_id: receipt.task_id, status: 'started' });
    // A task cannot be created or edited straight into a state. A new one is queued; an edit leaves a finished one finished.
    const staged = await request('work/items', 'POST', { ...fields, title: '生成 HTML 草稿', stage: 'in_progress' });
    expect([staged.status, (await staged.json()).error]).toEqual([400, expect.stringContaining('任务没有可以直接设置的阶段（stage）')]);
    const manual = await request('work/items', 'POST', { ...fields, title: '生成 HTML 草稿' });
    expect(manual.status).toBe(201);
    expect(await manual.json()).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有检查项，不能开工', runIds: [] });
    expect((await request(`work/items/${child.id}`, 'PATCH', { ...fields, parentId: plan.id, stage: 'in_progress' })).status).toBe(400);
    const edited = await request(`work/items/${child.id}`, 'PATCH', { ...fields, title: '检查记录（补充）', parentId: plan.id });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ title: '检查记录（补充）', uiState: 'done', closed: { outcome: 'done' }, runIds: [] });
    expect(native).toHaveLength(1);
    native[0].status = 'failed';
    network.bridge.invalidate();
    expect((await request(`subagent/tasks/${receipt.task_id}/retry`, 'POST', {})).status).toBe(201);
    expect(send).toHaveBeenLastCalledWith('fixture', '补充说明');
    // Talking to the executor again does not reopen a task the person has confirmed: only a person ends a task, and nothing un-ends it.
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({ uiState: 'done', closed: { outcome: 'done' } });
    const task = { id: 'sub_html', sceneId: 'scene', status: 'done', createdAt: Date.now(), endedAt: Date.now() } as const;
    const readDetails = vi.fn().mockRejectedValueOnce(new Error('执行日志暂时不可用')).mockResolvedValue([
      { taskId: task.id, steps: [{ kind: 'message', output: '报名页已生成，移动端校验通过。' }] },
    ]);
    network.readDetails = readDetails;
    internal.push(task);
    await network.collectResults();
    expect((await network.snapshot()).results?.entries.some(row => row.id === task.id)).toBe(false);
    await network.collectResults();
    expect((await network.snapshot()).results?.entries.find(row => row.id === task.id)?.summary).toBe('报名页已生成，移动端校验通过。');
    expect(readDetails).toHaveBeenCalledTimes(2);
    const grandchild = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, title: '生成交付说明页', parentId: child.id })));
    const removed = await request(`work/items/${child.id}`, 'DELETE');
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ id: child.id });
    expect((await request(`work/items/${child.id}`)).status).toBe(404);
    expect(await (await request(`work/items/${grandchild.id}`)).json()).toMatchObject({ parentId: plan.id });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('finds a late launch after the Being command stops waiting and replays the same receipt', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-launch-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory: root, endpoint });
  const network = new WorkNetwork(() => 'beings://desktop/', runtime);
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.sceneIds = () => ['scene'];
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  const start = vi.fn(async () => {
    enter();
    await released;
    return 'late';
  });
  network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: [] }), read: async () => ({ taskId: '', steps: [] }),
    start, send: async () => {}, cancel: async () => {}, close: () => {},
  }]);
  const request = (url: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/' + url, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    const project = await (await request('subagent/projects', 'POST', { directory: root })).json();
    const plan = await (await request('work/items', 'POST', {
      title: '慢启动验收', description: '', projectId: project.id, executor: 'codex',
      priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: ['启动后能看到首屏'],
    })).json();
    const run = 'run ' + JSON.stringify({ item_id: plan.id });
    const caller = new AbortController();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = network.context(run, caller.signal, 'scene');
    await entered;
    await vi.advanceTimersByTimeAsync(6000);
    const pending = JSON.parse(await first);
    caller.abort();
    vi.useRealTimers();
    expect(pending).toMatchObject({ work_id: plan.id, status: 'starting' });
    expect(pending).toMatchObject(JSON.parse(await network.context('status ' + plan.id)));
    // Asking for the same run again is answered with the launch the first call started.
    expect(JSON.parse(await network.context(run, undefined, 'scene'))).toEqual({ ...pending, reused: true });
    release();
    await vi.waitFor(async () => {
      expect(JSON.parse(await network.context('status ' + plan.id))).toMatchObject({ status: 'started', task_id: 'agent_codex_late' });
    });
    expect(JSON.parse(await network.context(run, undefined, 'scene'))).toMatchObject({ task_id: 'agent_codex_late' });
    expect(await (await request(`work/items/${plan.id}`)).json()).toMatchObject({ uiState: 'doing', label: '在做', runIds: ['agent_codex_late'] });
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    release();
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

it('hands off review and wakes on a dependency, all children, or time only once', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-automation-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory: root, pid: 7, endpoint });
  const submitted: SceneTask[] = [];
  const callbacks: string[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    callbacks.push(JSON.parse(String(init?.body)).scene_id);
    return Response.json({ delivered: true });
  };
  const bridge = new AgentBridge(['codex', 'deepseek'].map(executor => ({
    id: executor, name: executor,
    status: async () => ({ id: executor, name: executor, available: true }),
    list: async () => ({ projects: [], tasks: submitted.filter(task => task.executor === executor) }),
    start: async (directory: string, message: string) => {
      const nativeId = String(submitted.length + 1);
      submitted.push({ id: `agent_${executor}_${nativeId}`, nativeId, executor, workdir: directory,
        status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      return nativeId;
    },
    read: async (id: string) => {
      const task = submitted.find(task => task.nativeId === id)!;
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: task.id + ':turn' }, steps: [
        { kind: 'started' as const, at: task.createdAt, input: task.brief },
        { kind: 'message' as const, at: task.createdAt, output: 'first result' },
      ] }] };
    },
    send: async () => {}, cancel: async () => {}, close: () => {},
  })));
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.bridge = bridge;
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
    return network;
  };
  const network = connect();
  const command = async (name: string, input: object) => JSON.parse(await network.context(name + ' ' + JSON.stringify(input)));
  const person = async (route: string, body: object) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/items/${route}`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    expect([route, response.status]).toEqual([route, route.endsWith('/verdicts') ? 201 : 200]);
  };
  // Only a person ends a task. One that has a delivery gets each of its checks judged on that delivery first.
  const confirmDone = async (id: string) => {
    const item = (await network.snapshot()).items!.find(row => row.id === id)!;
    if (item.latestDelivery) for (const criterion of item.criteria!)
      await person(`${id}/verdicts`, { criterionId: criterion.id, result: 'pass', evidence: 'Read the output', source: 'human_confirmed' });
    await person(`${id}/complete`, { source: 'human_confirmed' });
  };
  try {
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const savedProject = await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: root }),
    }));
    const project = await savedProject.json();
    const fields: WorkItemFields = { title: 'Primary', description: 'Initial requirements', projectId: project.id, goalId: '',
      executor: 'codex', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: ['The output is checked'] };
    const primary = await command('create', fields);
    // A task is not created in a state: asking for one is refused, and a new task is queued.
    await expect(command('create', { ...fields, title: 'Parent', stage: 'blocked' })).rejects.toThrow('任务没有可以直接设置的阶段（stage）');
    const parent = await command('create', { ...fields, title: 'Parent' });
    expect(parent).toMatchObject({ uiState: 'queued', label: '待认领' });
    const child = await command('create', { ...fields, title: 'Child', parentId: parent.id });
    const otherChild = await command('create', { ...fields, title: 'Other child', parentId: parent.id });
    await confirmDone(otherChild.id);
    const waiting = await command('create', { ...fields, title: 'Dependency' });
    const timed = await command('create', { ...fields, title: 'Timed' });
    const rule = { executor: 'deepseek', instruction: 'Check the output' };
    await expect(command('automate', { item_id: primary.id, scene_id: 'unknown', handoff: rule })).rejects.toThrow('当前客户端对话');
    await command('automate', { item_id: primary.id, scene_id: 'scene', handoff: rule });
    await command('automate', { item_id: parent.id, scene_id: 'scene', wakeup: { ...rule, kind: 'children_done' } });
    await command('automate', { item_id: waiting.id, scene_id: 'scene', wakeup: { ...rule, kind: 'task_done', itemId: primary.id } });
    const initialNow = Date.now();
    await command('automate', { item_id: timed.id, scene_id: 'scene', wakeup: { ...rule, kind: 'at', at: initialNow + 60_000 } });
    await command('run', { item_id: primary.id, scene_id: 'scene' });
    await network.collectResults();
    expect(submitted).toHaveLength(1);
    submitted[0].status = 'done';
    bridge.invalidate();
    await Promise.all([network.collectResults(), network.collectResults()]);
    expect(submitted.map(task => task.executor)).toEqual(['codex', 'deepseek']);
    expect(submitted[1].brief).toContain('first result');
    submitted[1].status = 'done';
    bridge.invalidate();
    await network.collectResults();
    expect(callbacks).toEqual(['scene', 'scene']);
    expect(submitted).toHaveLength(2);
    // The Being's update edits the plan and cannot end a task: the wake-ups below fire only once the person has confirmed.
    await expect(command('update', { ...fields, item_id: primary.id, stage: 'done' })).rejects.toThrow('任务没有可以直接设置的阶段（stage）');
    await confirmDone(primary.id);
    await confirmDone(child.id);
    const restarted = connect();
    const time = vi.spyOn(Date, 'now').mockReturnValue(initialNow + 60_001);
    try {
      await restarted.collectResults();
      await restarted.collectResults();
    } finally { time.mockRestore(); }
    expect(submitted).toHaveLength(5);
    const items = (await restarted.snapshot()).items!;
    expect(items.find(item => item.id === primary.id)?.handoff).toMatchObject({ status: 'started', runId: submitted[1].id });
    expect(items.filter(item => item.wakeup?.status === 'started')).toHaveLength(3);
    expect(submitted[2].brief).toContain(otherChild.id);
    expect(submitted[3].brief).toContain(primary.id);
    const config = await restarted.handle(new Request(`beings://desktop/api/subagent/projects/${project.id}`, {
      method: 'PATCH', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ executor: 'codex', handoff: rule }),
    }));
    expect(config.status).toBe(200);
    const inherited = JSON.parse(await restarted.context('create ' + JSON.stringify({ ...fields, title: 'Inherits project rules', executor: '' })));
    await restarted.context('run ' + JSON.stringify({ item_id: inherited.id }), undefined, 'scene');
    expect(submitted[5].executor).toBe('codex');
    submitted[5].status = 'done';
    bridge.invalidate();
    await restarted.collectResults();
    expect(submitted[6].executor).toBe('deepseek');
    expect(submitted[6].brief).toContain(rule.instruction);
    expect((await restarted.snapshot()).items?.find(item => item.id === inherited.id)?.handoff).toMatchObject({ status: 'started', runId: submitted[6].id });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('reads a file saved before events, decisions and verdicts existed and adds them on its first write', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-legacy-')));
  const endpoint = 'fixture';
  const file = path.join(root, 'work-projects', 'items', createHash('sha256').update(endpoint).digest('hex') + '.json');
  const plan = { description: '', projectId: '', executor: 'internal', priority: 'none', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 5, artifacts: [], notes: [] };
  const delivered = { ...plan, id: 'work_00000000-0000-4000-8000-000000000001', title: '旧版里交付过的任务', runIds: ['sub_old'], settledRun: { taskId: 'sub_old' },
    executions: [{ resultId: 'sub_old', taskId: 'sub_old', executor: 'internal', at: 5, status: 'done', planVersion: 1, deliveryVersion: 1 }] };
  const untouched = { ...plan, id: 'work_00000000-0000-4000-8000-000000000002', title: '旧版里没动过的任务', runIds: [] };
  const legacy = { since: 1, pending: [], items: [delivered, untouched],
    results: [{ id: 'sub_old', taskId: 'sub_old', sceneId: 'scene', executor: 'internal', status: 'done', title: '旧任务', summary: '做完了', at: 5, workItemId: delivered.id, deliveryVersion: 1 }] };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  const request = async (route: string, method = 'GET', body?: unknown) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(legacy));
    const listed = (await request('items')).body;
    expect(listed).toMatchObject([
      { ...delivered, uiState: 'waiting_check', label: '等你检查', nextActor: 'you', latestDelivery: { version: 1, resultId: 'sub_old', runId: 'sub_old', at: 5 }, criteriaCount: 0, verdictSummary: { pass: 0, return: 0, pending: 0, total: 0 } },
      { ...untouched, uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有检查项，不能开工', criteriaCount: 0, verdictSummary: { pass: 0, return: 0, pending: 0, total: 0 } },
    ]);
    for (const key of ['owner', 'waiting', 'lastSource', 'criteria']) expect(listed[0]).not.toHaveProperty(key);
    expect(listed[1]).not.toHaveProperty('latestDelivery');
    expect((await request(`items/${delivered.id}`)).body).toEqual(listed[0]);
    expect((await network.snapshot()).items).toEqual(listed);
    expect((await request('events')).body).toEqual({ ok: true, data: { events: [], latest: 0, hasMore: false } });
    expect((await request(`events?since=3&workId=${delivered.id}`)).body).toEqual({ ok: true, data: { events: [], latest: 0, hasMore: false } });
    expect((await request('decisions')).body).toEqual({ ok: true, data: [] });
    expect(JSON.parse(await network.context(`results ${delivered.id}`))[0]).toMatchObject({ uiState: 'waiting_check', label: '等你检查', result: { id: 'sub_old', deliveryVersion: 1 } });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(legacy);

    const added = await request(`items/${delivered.id}/criteria`, 'POST', { text: '旧交付也能逐条检查' });
    expect(added).toMatchObject({ status: 201, body: { ok: true, data: { criterion: { text: '旧交付也能逐条检查' }, item: { criteriaCount: 1, verdictSummary: { pending: 1, total: 1 } } } } });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved).toMatchObject({ since: 1, pending: [], results: legacy.results, decisions: [], verdicts: [], eventSeq: 1, events: [{ seq: 1, type: 'work_updated', workId: delivered.id }] });
    // SPEC-D1 §1.4: an item saved before items named their goal is written back with the goal its project gave it, here none.
    expect(saved.items[1]).toEqual({ ...untouched, goalId: '' });
    const verdict = await request(`items/${delivered.id}/verdicts`, 'POST', { criterionId: added.body.data.criterion.id, result: 'pass', evidence: '打开旧归档逐个看过', source: 'verified' });
    expect(verdict).toMatchObject({ status: 201, body: { data: { verdict: { deliveryVersion: 1 }, item: { uiState: 'waiting_you', nextActor: 'you', stateReason: '全部检查已通过，等你确认完成', verdictSummary: { pass: 1, return: 0, pending: 0, total: 1 } } } } });
    const restarted = new WorkItems(path.join(root, 'work-projects', 'items'));
    expect(await restarted.events(endpoint)).toMatchObject({ events: [{ seq: 1 }, { seq: 2, type: 'verdict_recorded' }], latest: 2 });
    expect((await restarted.read(endpoint)).verdicts).toHaveLength(1);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('serves owner, waiting, criteria, verdicts, completion and cancellation, and records each change as an event', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-task-v1-')));
  const endpoint = 'fixture';
  const tasks: SceneTask[] = [];
  const report = path.join(root, 'report.html');
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async () => {
    tasks.push({ id: `sub_run${tasks.length + 1}`, sceneId: 'scene', workdir: root, status: 'running', createdAt: Date.now() });
    return Response.json({ task_id: tasks.at(-1)!.id });
  });
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
  network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message' as const, at: Date.now(), output: `本轮交付：[报告](<${report}>)` }] }));
  const send = (route: string, method: string, body: BodyInit | undefined, being: boolean) => network.handle(new Request(`beings://desktop/api/${route}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(being ? { 'X-Work-Scene': 'scene' } : {}) }, body }));
  const request = async (route: string, method = 'GET', body?: unknown, being = false) => {
    const response = await send(route, method, body === undefined ? undefined : JSON.stringify(body), being);
    return { status: response.status, body: await response.json() };
  };
  const refused = (status: number, code: string, message: string) => ({ status, body: { ok: false, error: { code, message: expect.stringContaining(message) } } });
  const finish = async (content: string) => {
    await writeFile(report, content);
    Object.assign(tasks.at(-1)!, { status: 'done', endedAt: Date.now() });
    await network.collectResults();
  };
  try {
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const project = (await request('subagent/projects', 'POST', { directory: root })).body;
    const fields = { title: '出一份周报', description: '', projectId: project.id, executor: 'internal', priority: 'none', labels: [], dueDate: '', parentId: '' };
    const created = await request('work/items', 'POST', fields);
    expect(created.status).toBe(201);
    expect(created.body).not.toHaveProperty('ok');
    const id: string = created.body.id;
    const item = async () => (await request(`work/items/${id}`)).body;
    // Creation is never refused for want of a check. The new task is queued, says why it cannot start, and starting it is refused.
    expect(created.body).toMatchObject({ uiState: 'queued', label: '待认领', stateReason: '还没有检查项，不能开工' });
    expect(await item()).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有检查项，不能开工', lastSource: 'human_confirmed', criteriaCount: 0 });
    expect((await request('work/items')).body[0].stateReason).toBe('还没有检查项，不能开工');
    expect((await request('subagent/tasks')).body.items[0].stateReason).toBe('还没有检查项，不能开工');
    const unchecked = { status: 409, body: { ok: false, error: { code: 'forbidden_boundary', message: '这件事还没有检查项，先用 @task note 加至少一条再开工。' },
      next_action: `先用 @task note {"item_id":"${id}","checks":["…"]} 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」`, retryable: false } };
    expect(await request(`work/items/${id}/runs`, 'POST', { scene_id: 'scene' })).toEqual(unchecked);
    expect(await request(`work/items/${id}/dispatch`, 'POST', { scene_id: 'scene', before: '' })).toEqual(unchecked);
    expect(tasks).toEqual([]);

    // Changing the owner needs a reason and keeps every earlier owner.
    for (const body of [{ kind: 'being', id: 't_judy' }, { kind: 'being', reason: '  ' }, null, 'being'])
      expect(await request(`work/items/${id}/owner`, 'POST', body)).toMatchObject(refused(400, 'invalid_argument', body && typeof body === 'object' ? '缺少 reason：换负责人必须写明理由。' : 'kind 无效'));
    expect(await request(`work/items/${id}/owner`, 'POST', { kind: 'agent', reason: '交给它' })).toMatchObject(refused(400, 'invalid_argument', 'kind 无效：只能是 human / being / unclaimed'));
    expect((await item()).owner).toBeUndefined();
    const claimed = await request(`work/items/${id}/owner`, 'POST', { kind: 'being', id: 't_judy', display: 'Judy', reason: '没人认领，我先接' }, true);
    expect(claimed).toMatchObject({ status: 200, body: { ok: true, data: { item: { id, nextActor: 'being', lastSource: 'self_report',
      owner: { kind: 'being', id: 't_judy', display: 'Judy', reason: '没人认领，我先接', since: expect.any(Number) } } } } });
    // An executor runs a task and is never its owner: the refusal says what to use instead, and the owner stays.
    expect(await request(`work/items/${id}/owner`, 'POST', { kind: 'executor', id: 'internal', reason: '交给执行器跑' })).toEqual({ status: 400, body: { ok: false,
      error: { code: 'invalid_argument', message: '执行器不能当负责人：负责人只能是人、Being 或待认领，执行器只负责跑。' }, next_action: '要让执行器做，用 @task dispatch（任务还是你负责）', retryable: false } });
    expect((await item()).owner).toMatchObject({ kind: 'being', id: 't_judy' });
    const handed = await request(`work/items/${id}/owner`, 'POST', { kind: 'unclaimed', reason: '放回去，派给执行器跑' });
    // Nobody owns it and it cannot start yet: nobody can move it until it has a check.
    expect(handed.body.data.item).toMatchObject({ uiState: 'queued', nextActor: 'nobody', owner: { kind: 'unclaimed' },
      ownerHistory: [{ kind: 'being', id: 't_judy', reason: '没人认领，我先接' }, { kind: 'unclaimed', reason: '放回去，派给执行器跑' }] });

    // With checks the task can start. Until a run is out it is queued for its owner, not doing.
    const criteria: string[] = [];
    for (const text of ['数字和看板一致', '移动端能看']) {
      const added = await request(`work/items/${id}/criteria`, 'POST', { text });
      expect(added).toMatchObject({ status: 201, body: { ok: true, data: { criterion: { text, addedBy: 'human' } } } });
      criteria.push(added.body.data.criterion.id);
    }
    expect(await request(`work/items/${id}/criteria`, 'POST', {})).toMatchObject(refused(400, 'invalid_argument', '缺少 text'));
    expect(await item()).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有人认领', criteriaCount: 2 });

    // A run in flight is "doing" and cannot be closed.
    expect((await request(`work/items/${id}/runs`, 'POST', { scene_id: 'scene' })).status).toBe(200);
    expect(await item()).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor' });
    expect(await request(`work/items/${id}/complete`, 'POST', { source: 'human_confirmed' })).toMatchObject(refused(409, 'unspecified', '请先确认派发并等待执行结束'));
    await finish('<h1>周报 v1</h1>');
    expect(await item()).toMatchObject({ uiState: 'waiting_check', label: '等你检查', nextActor: 'you', lastSource: 'self_report',
      latestDelivery: { version: 1, resultId: 'sub_run1', runId: 'sub_run1', files: [{ source: report }] } });

    // Waiting says what it waits for; ending it says why.
    for (const body of [{ kind: 'external' }, { kind: 'external', on: ' ', detail: '' }])
      expect(await request(`work/items/${id}/waiting`, 'POST', body)).toMatchObject(refused(400, 'invalid_argument', '缺少 on 或 detail：进入等待必须写清在等谁、等什么。'));
    expect(await request(`work/items/${id}/waiting`, 'POST', { kind: 'blocked', on: 'GitHub' })).toMatchObject(refused(400, 'invalid_argument', 'kind 无效：只能是 human_decision / human_check / external / resource / authorization'));
    expect(await request(`work/items/${id}/waiting`, 'POST', { kind: null, detail: '没在等' })).toMatchObject(refused(409, 'unspecified', '这个任务现在不在等待中'));
    const waiting = await request(`work/items/${id}/waiting`, 'POST', { kind: 'external', on: 'GitHub 回执', detail: '等 CI 跑完' }, true);
    expect(waiting).toMatchObject({ status: 200, body: { ok: true, data: { item: { uiState: 'waiting_others', nextActor: 'nobody',
      waiting: { kind: 'external', on: 'GitHub 回执', detail: '等 CI 跑完', since: expect.any(Number) } } } } });
    for (const body of [null, { kind: null }, { kind: null, detail: '   ' }])
      expect(await request(`work/items/${id}/waiting`, 'POST', body)).toMatchObject(refused(400, 'invalid_argument', '缺少 detail：结束等待必须写清凭据'));
    expect((await item()).waiting).toMatchObject({ kind: 'external' });
    const resumed = await request(`work/items/${id}/waiting`, 'POST', { kind: null, detail: 'CI #88 已通过' });
    expect(resumed).toMatchObject({ status: 200, body: { data: { item: { uiState: 'waiting_check', nextActor: 'you' } } } });
    expect(resumed.body.data.item).not.toHaveProperty('waiting');

    // Each criterion is judged on its own, with evidence and a source.
    expect(await item()).toMatchObject({ criteriaCount: 2, verdictSummary: { pass: 0, return: 0, pending: 2, total: 2 }, uiState: 'waiting_check' });
    const judge = (criterionId: string, result: string, evidence?: string, extra: object = {}) =>
      request(`work/items/${id}/verdicts`, 'POST', { criterionId, result, evidence, source: 'verified', ...extra }, true);
    expect(await judge(criteria[0], 'pass')).toMatchObject(refused(400, 'invalid_argument', '缺少 evidence：判定必须写明证据'));
    expect(await judge(criteria[0], 'pass', '  ')).toMatchObject(refused(400, 'invalid_argument', '缺少 evidence'));
    expect(await judge(criteria[0], 'pass', '逐项对过', { source: undefined })).toMatchObject(refused(400, 'missing_evidence_source', '缺少 source'));
    expect(await judge('crit_missing', 'pass', '逐项对过')).toMatchObject(refused(404, 'not_found', '检查项不属于这个任务'));
    expect(await judge(criteria[0], 'pass', '逐项对过', { deliveryVersion: 2 })).toMatchObject(refused(409, 'version_conflict', '当前最新是第 1 版'));
    expect(await judge(criteria[0], 'pass', '逐项对过看板上的 12 个数字')).toMatchObject({ status: 201, body: { ok: true, data: {
      verdict: { criterionId: criteria[0], deliveryVersion: 1, result: 'pass', judgedBy: 'being', source: 'verified' },
      item: { uiState: 'waiting_check', verdictSummary: { pass: 1, return: 0, pending: 1, total: 2 } } } } });
    expect((await judge(criteria[1], 'return', 'iPhone SE 上表格溢出')).body.data.item).toMatchObject({
      uiState: 'queued', label: '待认领', nextActor: 'executor', stateReason: '第 2 条被退回，等重做', lastSource: 'verified', verdictSummary: { pass: 1, return: 1, pending: 0, total: 2 } });

    // A Being cannot complete the task whatever source it gives, and a person cannot while a check is returned.
    for (const source of ['self_report', 'verified', 'external_receipt', 'human_confirmed'])
      expect(await request(`work/items/${id}/complete`, 'POST', { source }, true)).toMatchObject(refused(403, 'forbidden_boundary', '第 2 条「移动端能看」被退回，退回之后还没有新成果。完成需要人确认。'));
    expect(await request(`work/items/${id}/complete`, 'POST', { source: 'verified' })).toMatchObject(refused(403, 'forbidden_boundary', '完成需要人确认。'));
    expect(await request(`work/items/${id}/complete`, 'POST', { source: 'human_confirmed' })).toMatchObject(refused(409, 'unspecified', '第 2 条「移动端能看」被退回，退回之后还没有新成果。请先把每条检查判完'));
    // There is no way around the checks: no route sets a state, for a person or for a Being, and the board routes are gone.
    const noStage = { status: 400, body: { error: '任务没有可以直接设置的阶段（stage）。状态由发生过的事推出来：认领、交接、等待、判定各有自己的命令；做完用 @task end 交代，取消由人操作。' } };
    expect(await request(`work/items/${id}`, 'PATCH', { ...fields, stage: 'done' })).toEqual(noStage);
    expect(await request(`work/items/${id}`, 'PATCH', { ...fields, stage: 'done' }, true)).toEqual(noStage);
    for (const route of ['batch', 'order']) expect((await send(`work/items/${route}`, 'POST', JSON.stringify({ id, ids: [id], before: '' }), false)).status).toBe(404);
    expect(await request(`work/items/${id}/complete`, 'POST', {})).toMatchObject(refused(400, 'missing_evidence_source', '缺少 source'));
    expect(await item()).toMatchObject({ uiState: 'queued' });
    expect(await item()).not.toHaveProperty('closed');
    expect(await item()).not.toHaveProperty('stage');

    // A new delivery is judged afresh; verdicts on the old one stay but no longer count.
    expect((await request(`work/items/${id}/runs`, 'POST', { scene_id: 'scene', request_id: 'second' })).status).toBe(200);
    await finish('<h1>周报 v2</h1>');
    expect(await item()).toMatchObject({ uiState: 'waiting_check', latestDelivery: { version: 2, runId: 'sub_run2' }, verdictSummary: { pass: 0, return: 0, pending: 2, total: 2 } });
    expect(await judge(criteria[1], 'pass', '迟到的第 1 版判定', { deliveryVersion: 1 })).toMatchObject(refused(409, 'version_conflict', '当前最新是第 2 版'));
    await judge(criteria[0], 'pass', '数字仍然一致');
    expect((await judge(criteria[1], 'pass', 'iPhone SE 上不再溢出')).body.data.item).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '全部检查已通过，等你确认完成' });
    // Every check passed, and the Being still does not close it: the last step is the person's.
    expect(await request(`work/items/${id}/complete`, 'POST', { source: 'verified', note: '两条都过了' }, true)).toMatchObject(refused(403, 'forbidden_boundary', '完成需要人确认。'));
    expect(await item()).not.toHaveProperty('closed');
    const completed = await request(`work/items/${id}/complete`, 'POST', { source: 'human_confirmed', note: '两条都过了' });
    expect(completed).toMatchObject({ status: 200, body: { ok: true, data: { item: { uiState: 'done', label: '已做完', nextActor: 'nobody', acceptedDeliveryVersion: 2, lastSource: 'human_confirmed',
      closed: { outcome: 'done', at: expect.any(Number), by: { kind: 'human' }, reason: '两条都过了' } } } } });
    // Done is final: it is not completed twice, cancelled afterwards, or started again.
    expect(await request(`work/items/${id}/complete`, 'POST', { source: 'human_confirmed' })).toMatchObject(refused(409, 'already_exists', '这个任务已经完成'));
    expect(await request(`work/items/${id}/cancel`, 'POST', { reason: '改主意了' })).toMatchObject(refused(409, 'already_exists', '这个任务已经完成'));
    expect(await request(`work/items/${id}/runs`, 'POST', { scene_id: 'scene', request_id: 'third' })).toMatchObject(refused(409, 'already_exists', '这个任务已经完成'));
    expect((await item()).closed).toMatchObject({ outcome: 'done', reason: '两条都过了' });

    const events = (await request(`work/events?workId=${id}`)).body.data;
    expect(events.events.map((event: { seq: number }) => event.seq)).toEqual([...events.events.map((event: { seq: number }) => event.seq)].sort((a, b) => a - b));
    expect(events.events.map((event: { type: string }) => event.type)).toEqual([
      'work_created', 'owner_changed', 'owner_changed', 'work_updated', 'work_updated',
      'threshold_passed', 'run_started', 'run_finished', 'delivery_ready', 'waiting_set', 'waiting_cleared', 'verdict_recorded', 'verdict_recorded',
      'threshold_passed', 'run_started', 'run_finished', 'delivery_ready',
      'verdict_recorded', 'verdict_recorded', 'work_completed',
    ]);
    expect(events.events).toMatchObject([
      { actor: { kind: 'human' }, source: 'human_confirmed', title: '任务创建：出一份周报' },
      { actor: { kind: 'being' }, source: 'self_report', title: '改由 Judy 负责', detail: '没人认领，我先接' },
      { actor: { kind: 'human' }, title: '放回待认领，等人来接', detail: '放回去，派给执行器跑' },
      { title: '新增检查项：数字和看板一致' }, { title: '新增检查项：移动端能看' },
      // S5c 1.1: a person pressed the button that starts the task. Every such start says so, and here that no keyword was found and nothing had been declared.
      { actor: { kind: 'human' }, source: 'human_confirmed', requestedBy: { kind: 'human' }, title: '自己点的开工，不用先问', threshold: { touches: [], hits: [] } },
      // The executor is said by the name it has on the page; its ID is the actor's (S7b 1.6).
      { runId: 'sub_run1', actor: { kind: 'system', id: 'internal' }, source: 'external_receipt', title: '开始执行：内置 Subagent' },
      { runId: 'sub_run1', deliveryVersion: 1, source: 'self_report', cause: { kind: 'run', ref: 'sub_run1' }, title: '执行结束：完成' },
      { runId: 'sub_run1', deliveryVersion: 1, source: 'self_report', cause: { kind: 'run', ref: 'sub_run1' }, title: '成果就绪：第 1 版，1 个文件' },
      { actor: { kind: 'being' }, title: '开始等：GitHub 回执', detail: '等 CI 跑完' },
      { actor: { kind: 'human' }, title: '不再等了：GitHub 回执', detail: 'CI #88 已通过' },
      { deliveryVersion: 1, source: 'verified', title: '检查通过：数字和看板一致' }, { deliveryVersion: 1, title: '检查退回：移动端能看', detail: 'iPhone SE 上表格溢出' },
      { title: '自己点的开工，不用先问' }, { runId: 'sub_run2' }, { runId: 'sub_run2', deliveryVersion: 2 }, { deliveryVersion: 2, title: '成果就绪：第 2 版，1 个文件' },
      { deliveryVersion: 2 }, { deliveryVersion: 2 },
      { actor: { kind: 'human' }, source: 'human_confirmed', deliveryVersion: 2, title: '任务完成：出一份周报', detail: '两条都过了' },
    ]);

    // Routes that existed before keep their answers and now leave events too.
    const other = (await request('work/items', 'POST', { ...fields, title: '顺手的小事', executor: '' }, true)).body;
    expect((await request(`work/items/${other.id}`, 'PATCH', { ...fields, title: '顺手的小事', executor: '', description: '补一句说明' })).body).toMatchObject({ id: other.id, description: '补一句说明' });
    expect((await request(`work/items/${other.id}`, 'PATCH', { ...fields, title: '顺手的小事', executor: '', description: '补一句说明' })).status).toBe(200);
    expect((await request(`work/items/${other.id}/notes`, 'POST', { value: '先放着' })).status).toBe(201);
    // Cancelling is the person's, with a reason. It is the other way a task ends, and it is as final as completion.
    expect(await request(`work/items/${other.id}/cancel`, 'POST', {})).toMatchObject(refused(400, 'invalid_argument', '缺少 reason：取消任务必须写明原因。'));
    expect(await request(`work/items/${other.id}/cancel`, 'POST', { reason: '不需要了' }, true)).toMatchObject(refused(403, 'forbidden_boundary', '取消任务要由人来做。'));
    expect(await request(`work/items/${other.id}/cancel`, 'POST', { reason: '不需要了' })).toMatchObject({ status: 200, body: { ok: true, data: { item: { uiState: 'cancelled', label: '已取消', nextActor: 'nobody',
      closed: { outcome: 'cancelled', at: expect.any(Number), by: { kind: 'human' }, reason: '不需要了' } } } } });
    expect(await request(`work/items/${other.id}/complete`, 'POST', { source: 'human_confirmed' })).toMatchObject(refused(409, 'already_exists', '这个任务已经取消'));
    expect((await request(`work/events?workId=${other.id}`)).body.data.events).toMatchObject([
      { type: 'work_created', actor: { kind: 'being' }, source: 'self_report' },
      { type: 'work_updated', title: '任务更新：顺手的小事' },
      { type: 'note_added', title: '留言', detail: '先放着' },
      { type: 'work_cancelled', actor: { kind: 'human' }, title: '任务取消：顺手的小事', detail: '不需要了' },
    ]);
    expect((await request(`work/items/${other.id}`)).body.lastSource).toBe('human_confirmed');
    // A person can confirm a task that never had a run or a delivery: that writes the same closing record and the same event.
    const quick = (await request('work/items', 'POST', { ...fields, title: '打个电话确认', executor: '' })).body;
    expect((await request(`work/items/${quick.id}/complete`, 'POST', { source: 'human_confirmed' })).body.data.item).toMatchObject({ uiState: 'done', label: '已做完', closed: { outcome: 'done', by: { kind: 'human' } } });
    expect((await request(`work/events?workId=${quick.id}`)).body.data.events).toMatchObject([
      { type: 'work_created' }, { type: 'work_completed', actor: { kind: 'human' }, source: 'human_confirmed', title: '任务完成：打个电话确认' }]);

    // Unknown items, malformed bodies and wrong methods say what is wrong.
    expect(await request('work/items/work_00000000-0000-4000-8000-000000000000/owner', 'POST', { kind: 'human', reason: '我来' })).toMatchObject(refused(404, 'not_found', '任务不存在：work_00000000'));
    const malformed = await send(`work/items/${id}/cancel`, 'POST', '{"reason":', false);
    expect([malformed.status, await malformed.json()]).toEqual([400, { ok: false, error: { code: 'invalid_argument', message: '请求体不是合法的 JSON。' } }]);
    expect((await send(`work/items/${id}/owner`, 'PATCH', '{}', false)).status).toBe(405);
    expect((await send('work/events', 'POST', '{}', false)).status).toBe(405);
    expect((await send(`work/items/${id}/unknown`, 'POST', '{}', false)).status).toBe(404);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports a store that cannot be written as missing write permission', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-readonly-')));
  const endpoint = 'fixture';
  const store = path.join(root, 'work-projects', 'items');
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  try {
    const item = await new WorkItems(store).create(endpoint, { title: '只读盘上的任务', description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '' });
    await chmod(store, 0o500);
    const response = await network.handle(new Request(`beings://desktop/api/work/items/${item.id}/cancel`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: '不做了' }) }));
    const body = await response.json();
    expect([response.status, body.ok, body.error.code]).toEqual([500, false, 'unspecified']);
    expect(body.error.message).toMatch(/^没有写权限：.+\.json\.tmp$/);
    expect(body.error.message).toContain(store);
  } finally { await chmod(store, 0o700); await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

function workdirFixture(root: string, answer: (id: string) => Response = id => Response.json({ task_id: id })) {
  const endpoint = 'fixture';
  const tasks: SceneTask[] = [];
  const launched: { workdir: string }[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (_url, init) => {
    const id = tasks.length ? `sub_run${tasks.length + 1}` : 'sub_run';
    const response = answer(id);
    launched.push(JSON.parse(String(init?.body)));
    if (response.ok) tasks.push({ id, sceneId: 'scene', workdir: launched.at(-1)!.workdir, status: 'running', createdAt: Date.now() });
    return response;
  });
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
  network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message' as const, at: Date.now(), output: '做完了。' }] }));
  const request = async (route: string, method = 'GET', body?: unknown) => {
    const response = await network.handle(new Request(`beings://desktop/api/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  // The one acceptance line becomes the task's check: a task with none cannot be started.
  const fields = { title: '写一份调研', description: '', projectId: '', executor: 'internal', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: ['结论都有出处'] };
  const ready = async () => {
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
  };
  return { endpoint, tasks, launched, network, request, fields, ready };
}

it('runs an isolated task in an empty directory of its own and delivers the files left there', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-isolated-')));
  const { tasks, launched, network, request, fields, ready } = workdirFixture(root);
  try {
    await ready();
    expect(await request('work/items', 'POST', { ...fields, workdirPolicy: 'worktree' })).toEqual({ status: 400, body: { error: 'workdirPolicy 只能是 project、isolated 或 none。' } });
    const item = (await request('work/items', 'POST', { ...fields, workdirPolicy: 'isolated' })).body;
    expect(item).toMatchObject({ workdirPolicy: 'isolated', projectId: '' });
    // An edit that does not mention the policy keeps it; one that does changes it.
    expect((await request(`work/items/${item.id}`, 'PATCH', { ...fields, workdirPolicy: 'none' })).body.workdirPolicy).toBe('none');
    expect((await request(`work/items/${item.id}`, 'PATCH', fields)).body.workdirPolicy).toBe('none');
    expect((await request(`work/items/${item.id}`, 'PATCH', { ...fields, workdirPolicy: 'isolated' })).body.workdirPolicy).toBe('isolated');
    expect((await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' })).status).toBe(200);

    // The executor is sent a new, empty directory under <state>/runs. No project is copied, linked or registered.
    const [{ workdir }] = launched;
    expect(path.dirname(workdir)).toBe(path.join(root, 'runs'));
    expect(path.basename(workdir)).toMatch(/^[0-9a-f-]{36}$/);
    expect(await readdir(workdir)).toEqual([]);
    expect((await request('subagent/projects')).body).toEqual([]);
    // Portal asks before running outside its workspace: only a run's own directory is approved.
    const allowed = async (directory: string) => JSON.parse(await network.context(`directory ${JSON.stringify(directory)}`)).allowed;
    expect([await allowed(workdir), await allowed(path.join(root, 'runs')), await allowed(root)]).toEqual([true, false, false]);

    await mkdir(path.join(workdir, 'out'));
    await mkdir(path.join(workdir, 'node_modules', 'left-pad'), { recursive: true });
    await writeFile(path.join(workdir, 'out', 'report.md'), '# 调研');
    await writeFile(path.join(workdir, 'notes.txt'), '过程笔记');
    await writeFile(path.join(workdir, 'node_modules', 'left-pad', 'index.js'), '');
    Object.assign(tasks[0], { status: 'done', endedAt: Date.now() });
    await network.collectResults();
    const delivered = (await request(`work/items/${item.id}`)).body;
    expect(delivered).toMatchObject({ uiState: 'waiting_check', label: '等你检查', latestDelivery: { version: 1, runId: 'sub_run' } });
    expect(delivered.latestDelivery.files.map((file: { source: string }) => file.source)).toEqual([path.join(workdir, 'notes.txt'), path.join(workdir, 'out', 'report.md')]);
    expect(await readFile(delivered.latestDelivery.files[1].path, 'utf8')).toBe('# 调研');
    expect((await request(`work/events?workId=${item.id}`)).body.data.events.at(-1)).toMatchObject({ type: 'delivery_ready', title: '成果就绪：第 1 版，2 个文件' });
    // The output stays where the run left it.
    expect((await readdir(workdir)).sort()).toEqual(['node_modules', 'notes.txt', 'out']);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('removes the unused directory of an isolated launch the executor refused', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-isolated-refused-')));
  const { launched, request, fields, ready } = workdirFixture(root, () => Response.json({ error: 'executor busy' }, { status: 409 }));
  try {
    await ready();
    const item = (await request('work/items', 'POST', { ...fields, workdirPolicy: 'isolated' })).body;
    expect(await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' })).toEqual({ status: 409, body: { error: 'executor busy' } });
    expect(launched).toHaveLength(1);
    expect(await readdir(path.join(root, 'runs'))).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('names the real reason a run directory cannot be used', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-workdir-')));
  const { launched, request, fields, ready } = workdirFixture(root);
  try {
    await ready();
    // The project directory was deleted after the task was planned.
    const gone = path.join(root, 'client-site');
    await mkdir(gone);
    const project = (await request('subagent/projects', 'POST', { directory: gone })).body;
    const planned = (await request('work/items', 'POST', { ...fields, projectId: project.id })).body;
    await rm(gone, { recursive: true });
    const missing = await request(`work/items/${planned.id}/runs`, 'POST', { scene_id: 'scene' });
    expect(missing).toEqual({ status: 400, body: { error: `工作目录不存在：${gone}。请先建好这个目录，或给任务换一个目录。` } });
    expect((await request(`work/items/${planned.id}/dispatch`)).body).toMatchObject({ status: 'failed', error: `工作目录不存在：${gone}。请先建好这个目录，或给任务换一个目录。` });
    // The same reason when the directory is sent straight to the task route.
    expect(await request('subagent/tasks', 'POST', { brief: '看一眼', workdir: gone, scene_id: 'scene' })).toEqual(missing);

    // A task without a directory is not started somewhere else.
    const none = (await request('work/items', 'POST', { ...fields, workdirPolicy: 'none' })).body;
    const refused = await request(`work/items/${none.id}/runs`, 'POST', { scene_id: 'scene' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('这条任务设为不使用工作目录（workdirPolicy: none），而执行器 internal 必须在一个目录里运行，所以没有启动。');

    // Without a policy the project directory is still required, as before.
    const unplaced = (await request('work/items', 'POST', fields)).body;
    expect(await request(`work/items/${unplaced.id}/runs`, 'POST', { scene_id: 'scene' })).toMatchObject({ status: 400, body: { error: '请先为工作选择项目目录。' } });
    expect(launched).toEqual([]);
    for (const reply of [missing, refused]) expect(JSON.stringify(reply.body)).not.toMatch(/重启|更新/);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports a runs folder that cannot be written as missing write permission', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-isolated-readonly-')));
  const { launched, request, fields, ready } = workdirFixture(root);
  const runs = path.join(root, 'runs');
  try {
    await ready();
    await mkdir(runs, { mode: 0o500 });
    const item = (await request('work/items', 'POST', { ...fields, workdirPolicy: 'isolated' })).body;
    const reply = await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' });
    expect(reply.status).toBe(403);
    expect(reply.body.error).toMatch(/^没有写权限：.+。请检查这个位置的写权限。$/);
    expect(reply.body.error).toContain(runs);
    expect(launched).toEqual([]);
  } finally { await chmod(runs, 0o700); await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('shows a failed run as waiting for you with the executor\'s own error until a new run starts', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-failed-run-')));
  const { tasks, network, request, fields, ready } = workdirFixture(root);
  const error = "ENOENT: no such file or directory, open '/srv/site/config.json'";
  try {
    await ready();
    const id: string = (await request('work/items', 'POST', { ...fields, workdirPolicy: 'isolated' })).body.id;
    const item = async () => (await request(`work/items/${id}`)).body;
    expect((await request(`work/items/${id}/runs`, 'POST', { scene_id: 'scene' })).status).toBe(200);
    expect(await item()).toMatchObject({ uiState: 'doing', nextActor: 'executor', stateReason: '执行器正在做' });
    Object.assign(tasks[0], { status: 'failed', endedAt: Date.now(), error });
    await network.collectResults();
    expect(await item()).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: `上一轮失败：${error}` });
    expect((await request('subagent/tasks')).body.items[0]).toMatchObject({ uiState: 'waiting_you', stateReason: `上一轮失败：${error}` });
    // The Being owns it: the failure is the Being's to pick up, so the word follows the Being and no person is waited for.
    await request(`work/items/${id}/owner`, 'POST', { kind: 'being', id: 't_judy', reason: '我来跟' });
    expect(await item()).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'being', stateReason: '上一轮执行失败，等 t_judy 决定重跑还是要问' });

    expect((await request(`work/items/${id}/runs`, 'POST', { scene_id: 'scene', request_id: 'again' })).status).toBe(200);
    expect(await item()).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor' });
    Object.assign(tasks[1], { status: 'done', endedAt: Date.now() });
    await network.collectResults();
    expect(await item()).toMatchObject({ uiState: 'waiting_check', label: '等你检查', nextActor: 'you', stateReason: '第 1 版成果还有 1 条检查没看' });
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('starts a new launch when a returned task is run again without request_id, and reuses the launch while it is still running', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-redo-run-')));
  const { tasks, launched, network, request, fields, ready } = workdirFixture(root);
  try {
    await ready();
    const { id, criteria: [criterion] } = (await request('work/items', 'POST', { ...fields, acceptanceCriteria: '按钮不会被挡住', workdirPolicy: 'isolated' })).body;
    expect(criterion).toMatchObject({ text: '按钮不会被挡住', addedBy: 'human' });
    const run = (body: object = { scene_id: 'scene' }) => request(`work/items/${id}/runs`, 'POST', body);

    expect(await run()).toMatchObject({ status: 200, body: { task_id: 'sub_run', reused: false } });
    // The same submission arriving again is still the one launch, and says so.
    expect(await run()).toMatchObject({ status: 200, body: { request_id: 'initial', task_id: 'sub_run', reused: true } });
    expect(launched).toHaveLength(1);

    Object.assign(tasks[0], { status: 'done', endedAt: Date.now() });
    await network.collectResults();
    // A finished run that is not waiting to be redone is still the answer to the same submission.
    expect(await run()).toMatchObject({ status: 200, body: { request_id: 'initial', task_id: 'sub_run', reused: true } });
    expect(launched).toHaveLength(1);
    expect((await request(`work/items/${id}/verdicts`, 'POST', { criterionId: criterion.id, result: 'return', evidence: '按钮被挡住了', source: 'verified' })).status).toBe(201);
    // Returned and not yet redone: nothing is running, so the task is queued, not doing.
    expect((await request(`work/items/${id}`)).body).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'executor', stateReason: '第 1 条被退回，等重做' });

    // The task is to be redone: without a request_id this is a new launch, not the returned launch's old task.
    const redo = await run();
    const redoId = (await request(`work/items/${id}`)).body.launches.at(-1).id;
    expect(redo).toMatchObject({ status: 200, body: { task_id: 'sub_run2', reused: false } });
    expect(redoId).not.toBe('initial');
    expect(launched).toHaveLength(2);
    expect(tasks.map(task => task.id)).toEqual(['sub_run', 'sub_run2']);
    // Repeating that new run while it is running still returns it instead of dispatching a third.
    expect(await run()).toMatchObject({ status: 200, body: { request_id: redoId, task_id: 'sub_run2', reused: true } });
    expect(launched).toHaveLength(2);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('says a Portal lacks the Work interface only when its capability file is missing, and names any other file failure', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-enoent-')));
  const { tasks, network, request, ready } = workdirFixture(root);
  const fail = (code: string, syscall: string, file: string) => { network.readDetails = async () => { throw Object.assign(new Error(`${code}: ${syscall} '${file}'`), { code, syscall, path: file }); }; };
  try {
    tasks.push({ id: 'sub_running', sceneId: 'scene', workdir: root, status: 'running', createdAt: Date.now() });
    // The Portal never wrote its capability files: that is the one case the sentence is for.
    expect(await request('subagent/tasks/sub_running/cancel', 'POST', {})).toEqual({ status: 503, body: { error: '当前 Portal 不支持 Work 续聊，请更新并重启 Portal。' } });
    await ready();

    // Any other missing file is reported as itself, with its path.
    const history = path.join(root, 'subagents', 'sub_running.jsonl');
    fail('ENOENT', 'open', history);
    expect(await request('subagent/tasks/sub_running')).toEqual({ status: 500, body: { error: `找不到文件或目录：${history}` } });
    fail('EACCES', 'open', history);
    expect(await request('subagent/tasks/sub_running')).toEqual({ status: 500, body: { error: `没有权限打开：${history}` } });
    fail('EACCES', 'scandir', path.dirname(history));
    expect(await request('subagent/tasks/sub_running')).toEqual({ status: 500, body: { error: `没有读取权限：${path.dirname(history)}` } });
    fail('EACCES', 'open', history + '.tmp');
    expect(await request('subagent/tasks/sub_running')).toEqual({ status: 500, body: { error: `没有写权限：${history}.tmp` } });
    fail('EPERM', 'rename', history);
    expect(await request('subagent/tasks/sub_running')).toEqual({ status: 500, body: { error: `没有写权限：${history}` } });

    // The store is read-only: a task endpoint names the directory it could not write to.
    const store = path.join(root, 'work-projects', 'items');
    const id: string = (await request('work/items', 'POST', { title: '先建一条', description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '' })).body.id;
    await chmod(store, 0o500);
    const denied = await request(`work/items/${id}/criteria`, 'POST', { text: '首页能打开' });
    expect(denied.status).toBe(500);
    expect(denied.body.error.message).toMatch(new RegExp(`^没有写权限：${store.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/.+\\.tmp$`));
  } finally { await chmod(path.join(root, 'work-projects', 'items'), 0o700).catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});

it('records a deferred decision, a run that could not start and a deleted task as events the Being can read from a seq', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-event-types-')));
  const { network, request, fields, ready } = workdirFixture(root, () => Response.json({ error: 'Portal 正在重启，暂时不能接任务' }, { status: 409 }));
  const events = async (input: object) => JSON.parse(await network.context(`events ${JSON.stringify(input)}`, undefined, 'scene'));
  try {
    await ready();
    const id: string = (await request('work/items', 'POST', { ...fields, workdirPolicy: 'isolated' })).body.id;
    const since: number = (await events({})).latest;
    expect(since).toBe(1);

    const options = [{ id: 'now', label: '现在做', consequence: '今天其他事往后排' }, { id: 'later', label: '下周做', consequence: '客户要多等一周' }];
    const decision = (await request('work/decisions', 'POST', { workId: id, question: '什么时候做', options })).body.data;
    const reviewAt = Date.now() + 86_400_000;
    expect((await request(`work/decisions/${decision.id}/defer`, 'POST', { reason: '等客户回信', reviewAt })).status).toBe(200);
    expect((await request(`work/items/${id}/runs`, 'POST', { scene_id: 'scene' })).status).toBe(409);
    expect((await request(`work/items/${id}`, 'DELETE')).status).toBe(200);

    const read = await events({ since });
    // S5c 1.1: the person's 「开始」 is on the record before the executor answers, so it is there when the executor refuses.
    expect(read).toMatchObject({ latest: since + 5, hasMore: false });
    expect(read.events.map((event: { type: string; seq: number }) => [event.seq, event.type])).toEqual([
      [since + 1, 'decision_opened'], [since + 2, 'decision_deferred'], [since + 3, 'threshold_passed'], [since + 4, 'run_failed_to_start'], [since + 5, 'work_deleted']]);
    expect(read.events[1]).toMatchObject({ workId: id, actor: { kind: 'human' }, source: 'human_confirmed', cause: { kind: 'decision', ref: decision.id }, title: '决定暂缓：什么时候做', detail: expect.stringContaining('等客户回信') });
    expect(read.events[2]).toMatchObject({ workId: id, actor: { kind: 'human' }, source: 'human_confirmed', title: '自己点的开工，不用先问' });
    expect(read.events[3]).toMatchObject({ workId: id, actor: { kind: 'system', id: 'internal' }, source: 'external_receipt', title: '没能开始执行：写一份调研', detail: '执行器没有接下这次任务（HTTP 409）：{"error":"Portal 正在重启，暂时不能接任务"}' });
    expect(read.events[4]).toMatchObject({ workId: id, actor: { kind: 'human' }, source: 'human_confirmed', title: '任务删除：写一份调研' });
    // Reading from a later seq leaves the earlier ones out; the events endpoint agrees with the command.
    expect((await events({ since: since + 4 })).events.map((event: { type: string }) => event.type)).toEqual(['work_deleted']);
    expect((await request(`work/events?since=${since + 1}`)).body.data.events.map((event: { type: string }) => event.type)).toEqual(['decision_deferred', 'threshold_passed', 'run_failed_to_start', 'work_deleted']);
    expect(await network.context('events {"since":-1}', undefined, 'scene').catch(error => error.message)).toBe('since 必须是 0 到 9007199254740991 之间的整数。');
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
});
