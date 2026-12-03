import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { archiveWorkDeliveries } from '../desktop/main/portal/work-deliveries';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { WorkItems, type WorkData } from '../desktop/main/portal/work-items';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { AgentError, type AgentAdapter } from '../desktop/main/agent-bridge/types';
import type { SceneTask, SubagentTaskDetail } from '../desktop/shared/types';
import { submittedWorkSplits } from '../desktop/shared/work-split';
import type { WorkItem, WorkItemFields } from '../desktop/shared/work';

it('backs up legacy tasks and migrates twice without interpreting display stages as run facts', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-task-migration-'));
  try {
    const endpoint = 'migration-fixture';
    const file = path.join(directory, createHash('sha256').update(endpoint).digest('hex') + '.json');
    const old: WorkData = { items: [], results: [], pending: [], since: 1 };
    for (const [index, stage] of (['todo', 'done', 'cancelled', 'review', 'blocked', 'in_progress'] as const).entries()) {
      old.items.push({ id: 'work_' + index, title: stage, description: '', stage, labels: ['Alpha', 'alpha'], projectId: '',
        parentId: '', executor: '', priority: 'none', dueDate: '2026-12-02', createdAt: index + 1, updatedAt: index + 1,
        runIds: stage === 'in_progress' ? ['agent_codex_existing'] : [], artifacts: [], notes: [],
        ...(stage === 'done' && {
          acceptedDeliveryVersion: 2, acceptedResultId: 'old-result', sourceSceneId: 'old-scene',
          executions: [{ resultId: 'old-result', taskId: 'sub_existing', executor: 'internal', status: 'done', at: 2, planVersion: 1, deliveryVersion: 2 }],
          stageHistory: [{ from: 'review', to: 'done', at: 3 }],
        }),
        ...(stage === 'in_progress' && { activeRun: { taskId: 'agent_codex_existing' },
          executions: [{ resultId: 'prior-round', taskId: 'sub_prior', executor: 'internal', status: 'done', at: 3, planVersion: 1, deliveryVersion: 1 }],
          wakeup: { id: 'old-rule', kind: 'at', status: 'armed', executor: 'codex', instruction: 'Follow up', at: 7000, sceneId: 'old-scene' } }),
      });
    }
    await writeFile(file, JSON.stringify(old), { mode: 0o600 });
    const one = await new WorkItems(directory).read(endpoint);
    const two = await new WorkItems(directory).read(endpoint);
    const three = await new WorkItems(directory).read(endpoint);
    expect(three).toEqual(two);
    expect(two).toEqual(one);
    expect(JSON.parse(await readFile(file + '.pre-task-management', 'utf8'))).toEqual(old);
    expect(one.items.map(item => [item.id, item.lifecycle, item.executionFact])).toEqual([
      ['work_0', 'open', undefined], ['work_1', 'done', 'accepted'], ['work_2', 'cancelled', undefined],
      ['work_3', 'open', undefined], ['work_4', 'open', undefined], ['work_5', 'open', 'running'],
    ]);
    expect(one.items[1]).toMatchObject({ acceptedDeliveryVersion: 2, acceptedResultId: 'old-result', sourceSceneId: 'old-scene',
      executions: old.items[1].executions, stageHistory: old.items[1].stageHistory });
    expect(one.items[3]).toMatchObject({ phaseId: 'review', labels: ['Alpha', 'alpha'] });
    expect(new Set(one.items[3].labelIds).size).toBe(2);
    expect(one.items[5]).toMatchObject({ dueDate: '2026-12-02', runIds: ['agent_codex_existing'], wakeup: old.items[5].wakeup });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('looks up a quick creation by its original ID and cannot repeat it across clients', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-create-receipt-'));
  try {
    let endpoint = 'first-being';
    const readTasks = vi.fn();
    const makeNetwork = () => {
      const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
      network.readTasks = readTasks;
      return network;
    };
    let network = makeNetwork();
    const request = (resource: string, method = 'GET', data?: object) => network.handle(new Request(
      'beings://desktop/api/work/items' + resource, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint },
        body: data && JSON.stringify(data),
      },
    ));
    const creationId = '15997df0-b538-4a61-8c4f-8b0476510f3f';
    const item = { title: '周三取件', creationId };
    const submitted = await Promise.all([request('', 'POST', item), request('', 'POST', item)]);
    expect(submitted.map(response => response.status).sort()).toEqual([201, 409]);
    network = makeNetwork();
    const id = '/work_' + creationId;
    const record = await (await request(id)).json();
    expect(record).toMatchObject({ title: item.title, stage: 'todo', projectId: '', executor: '', runIds: [] });
    expect(await (await request('')).json()).toEqual([record]);
    expect((await request(id, 'PATCH', { planDate: '2026-02-30' })).status).toBe(400);
    expect((await request(id, 'PATCH', { dueDate: '2026-12-02T00:00:00Z' })).status).toBe(400);
    const dated = await request(id, 'PATCH', { dueDate: '2026-12-03', planDate: '2026-12-02' });
    expect(await dated.json()).toMatchObject({ dueDate: '2026-12-03', planDate: '2026-12-02', runIds: [] });
    endpoint = 'second-being';
    expect((await request(id)).status).toBe(404);
    endpoint = 'first-being';
    expect((await request(id, 'DELETE')).ok).toBe(true);
    expect((await request('', 'POST', item)).status).toBe(410);
    expect(await (await request('')).json()).toEqual([]);
    expect(readTasks).not.toHaveBeenCalled();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('archives the declared output without capturing a parallel task or its reference page', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-parallel-files-')));
  try {
    for (const name of ['home-card.html', 'data.csv', 'case-card.html', 'index.html']) await writeFile(path.join(root, name), name);
    const summary = '| 项目 | 结果 |\n|---|---|\n| 新增文件 | `home-card.html` |\n\n并行任务正在改 `case-card.html`。来源为 `index.html`。另附[数据](data.csv)。';
    const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, summary);
    expect(files.map(file => file.name)).toEqual(['home-card.html','data.csv']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps the offline package and its assets across three delivery revisions', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-offline-')));
  const names = ['showcase.zip', 'styles.css', 'filter.js'];
  const references = names.map(name => '`' + name + '`').join('、');
  try {
    const revisions = [];
    const styles = ['body { margin: 0 }', 'body { margin: 1rem }', 'body { margin: 1rem }'];
    const filters = ['showAll()', 'showAll()', 'showSelected()'];
    for (let version = 0; version < styles.length; version++) {
      const assets = { 'styles.css': Buffer.from(styles[version]), 'filter.js': Buffer.from(filters[version]) };
      await writeFile(path.join(root, 'showcase.zip'), zipSync(assets));
      for (const [name, bytes] of Object.entries(assets)) await writeFile(path.join(root, name), bytes);
      const files = await archiveWorkDeliveries(path.join(root, 'archive'), root, references);
      expect(files.map(file => file.name)).toEqual(names);
      revisions.push(files);
    }
    for (const [version, [zip, css, js]] of revisions.entries()) {
      const archive = unzipSync(await readFile(zip.path));
      expect(Buffer.from(archive['styles.css']).toString()).toBe(styles[version]);
      expect(Buffer.from(archive['filter.js']).toString()).toBe(filters[version]);
      expect(await readFile(css.path, 'utf8')).toBe(styles[version]);
      expect(await readFile(js.path, 'utf8')).toBe(filters[version]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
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
    expect(linked).toMatchObject({ id: project.id, goalId: goal.id });
    const plan = { title: '会议议程', description: '', executor, projectId: project.id, stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '',
      goal: '离线浏览议程', specification: '带分类筛选', acceptanceCriteria: ['有空态'] };
    const item = await (await request('work/items', 'POST', plan)).json();
    const launch = await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' });
    expect(launch.status).toBe(504);
    if (executor === 'internal') expect(await launch.text()).toBe('accepted then gateway timed out');
    const launchedPrompt = executor === 'internal' ? JSON.parse(String(fetcher.mock.calls[0][1]?.body)).brief : nativeStart.mock.calls[0][1];
    expect(launchedPrompt).toBe('会议议程\n\n任务目标：离线浏览议程\n\n规格：带分类筛选\n\n验收标准：\n- 有空态');
    const changedGoal = { ...goalFields, goal_id: goal.id, expectedVersion: 1, outcome: '增加无障碍筛选提示' };
    const invalidGoal = await request(`work/goals/${goal.id}`, 'PATCH', { ...changedGoal, acceptanceCriteria: ['首页可打开', '验'.repeat(134)] });
    expect(invalidGoal.status).toBe(400);
    expect(await invalidGoal.text()).toContain('第 2 条验收条件');
    expect(JSON.parse(await network.context(`update-goal ${JSON.stringify(changedGoal)}`))).toMatchObject({ version: 2 });
    expect((await request(`work/goals/${goal.id}`, 'PATCH', changedGoal)).status).toBe(409);
    network = createNetwork();
    bridge.invalidate();
    const recovered = await (await request(`work/items/${item.id}/dispatch`)).json();
    expect(recovered).toMatchObject({ task_id: root, status: 'started', stage: 'in_progress' });
    expect(await (await request(`work/items/${item.id}/runs`, 'POST', { scene_id: 'scene' })).json()).toMatchObject({ task_id: root, status: 'started' });
    expect(tasks).toHaveLength(1);
    expect(executor === 'internal' ? fetcher : nativeStart).toHaveBeenCalledTimes(1);
    expect((await request('work/items/batch', 'POST', { ids: [item.id], stage: 'done' })).status).toBe(409);
    expect((await request('work/items/order', 'POST', { id: item.id, before: '', stage: 'done' })).status).toBe(409);
    expect((await request(`work/items/${item.id}`, 'PATCH', { ...plan, stage: 'done' })).status).toBe(409);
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
    const changed = { ...plan, stage: 'review', specification: '加搜索', expectedVersion: 1 };
    expect((await request(`work/items/${item.id}`, 'PATCH', changed)).status).toBe(200);
    expect((await request(`work/items/${item.id}`, 'PATCH', changed)).status).toBe(409);
    const stale = await request(`subagent/tasks/${root}/messages`, 'POST', { message: '增加标题搜索' }, { 'X-Work-Plan-Version': '1' });
    expect(stale.status).toBe(409);
    expect(followUp).toBe('');
    await network.context(`send ${JSON.stringify({ task_id: root, message: '增加标题搜索' })}`, undefined, 'scene');
    expect(followUp).toBe('增加标题搜索');
    expect((await request('work/items/batch', 'POST', { ids: [item.id], stage: 'done' })).status).toBe(409);
    const prematureCancel = await request('work/items/batch', 'POST', { ids: [item.id], stage: 'cancelled' });
    expect(prematureCancel.status).toBe(200);
    expect((await prematureCancel.json())[0]).toMatchObject({ lifecycle: 'cancelled', executionFact: 'running' });
    await finish('<h1>新版议程</h1><input type="search">', true);
    const delivered: WorkItem = await (await request(`work/items/${item.id}`)).json();
    expect(delivered).toMatchObject({ lifecycle: 'cancelled', executionFact: 'review' });
    expect((await request(`work/items/${item.id}/management`, 'PATCH', { action: 'reopen' })).status).toBe(200);
    expect(delivered.planHistory?.map(row => row.version)).toEqual([1, 2]);
    expect(delivered.executions?.map(row => [row.planVersion, row.deliveryVersion])).toEqual([[1, 1], [2, 2]]);
    expect(delivered.executions?.map(row => row.goalRevision)).toEqual([{ goalId: goal.id, version: 1 }, { goalId: goal.id, version: 2 }]);
    expect(delivered.executions?.map(row => row.files?.map(file => file.source))).toEqual([[html], [html]]);
    expect(await readFile(delivered.executions![0].files![0].path, 'utf8')).toBe('<h1>首版议程</h1>');
    expect(await readFile(delivered.executions![1].files![0].path, 'utf8')).toContain('type="search"');
    const [v1, v2] = delivered.executions!;
    const selection = { source: html, resultId: v2.resultId, from: v1.resultId };
    const diff = await request(`work/items/${item.id}/file-diff`, 'POST', selection);
    expect(diff.status).toBe(200);
    expect(await diff.json()).toMatchObject({ added: 1, removed: 1, lines: expect.arrayContaining(['-<h1>首版议程</h1>']) });
    expect((await request(`work/items/${item.id}/file-diff`, 'POST', { ...selection, source: related })).status).toBe(404);
    const copy = () => request(`work/items/${item.id}/file-copy`, 'POST', { source: html, resultId: v1.resultId });
    const restored = await copy();
    expect(restored.status).toBe(201);
    expect(await readFile((await restored.json()).path, 'utf8')).toBe('<h1>首版议程</h1>');
    expect((await copy()).status).toBe(409);
    expect(await readFile(html, 'utf8')).toContain('type="search"');
    const historical = JSON.parse(await network.context(`result ${delivered.executions![0].resultId}`, undefined, 'scene'));
    expect(historical).toMatchObject({ deliveryVersion: 1, files: delivered.executions![0].files });
    const itemPath = `work/items/${item.id}`;
    await Promise.all([
      network.context('update ' + JSON.stringify({ item_id: item.id, priority: 'high' }), undefined, 'scene'),
      request(itemPath, 'PATCH', { labels: ['验收'] }),
    ]);
    expect(await (await request(itemPath)).json()).toMatchObject({ title: plan.title, priority: 'high', labels: ['验收'], stage: 'review' });
    const acceptance = `${itemPath}/acceptance`;
    const accept = { resultId: v2.resultId, expectedVersion: 2 };
    expect((await request(acceptance, 'GET')).status).toBe(405);
    expect((await request(acceptance, 'POST', { resultId: v2.resultId })).status).toBe(400);
    expect((await request(acceptance, 'POST', accept, { 'X-Being-Endpoint': 'other' })).status).toBe(409);
    expect((await request(acceptance, 'POST', { ...accept, resultId: v1.resultId })).status).toBe(409);
    expect((await request(acceptance, 'POST', { ...accept, expectedVersion: 1 })).status).toBe(409);
    const attention = await request('work/attention');
    expect(attention.status).toBe(200);
    expect((await request('work/attention', 'POST', {})).status).toBe(405);
    expect((await request('work/attention', 'GET', undefined, { 'X-Being-Endpoint': 'other' })).status).toBe(409);
    expect(await attention.json()).toEqual(JSON.parse(await network.context('attention')));
    expect((await (await request(`work/items/${item.id}`)).json()).stage).toBe('review');
    await expect(network.context('accept ' + JSON.stringify({ item_id: item.id, ...accept }), undefined, 'scene')).rejects.toThrow('须由本人');
    const [accepted, replayed] = await Promise.all([
      request(acceptance, 'POST', accept),
      request(acceptance, 'POST', accept),
    ]);
    expect(accepted.status).toBe(200);
    expect(replayed.status).toBe(200);
    const repeat = await replayed.json();
    expect(await accepted.json()).toEqual(repeat);
    expect(repeat).toMatchObject({ id: item.id, resultId: v2.resultId, stage: 'done', acceptedDeliveryVersion: 2 });
    expect(await (await request('work/attention')).json()).toEqual([]);
    const closed = await (await request(`work/items/${item.id}`)).json() as WorkItem;
    expect(closed.planHistory).toEqual(delivered.planHistory);
    expect(closed.stageHistory?.filter(event => event.to === 'done')).toHaveLength(1);
    expect(JSON.parse(await network.context(`goal ${goal.id}`))).toMatchObject({ version: 2, projects: [{ id: project.id, tasks: [{ id: item.id, stage: 'done', acceptedDeliveryVersion: 2 }] }] });
  } finally { await rm(directory, { recursive: true, force: true }); }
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
    const item = await command(`create ${JSON.stringify({ title: '生成照片墙', projectId: project.id, executor: 'internal' })}`);
    blockLedger = true;
    collecting = network.collectResults();
    await readingLedger;
    expect(await command(`run ${JSON.stringify({ item_id: item.id })}`)).toMatchObject({ task_id: 'sub_gallery' });
    resumeLedgerRead();
    await collecting;
    const [outcome] = await command(`results ${item.id}`);
    expect(outcome).toMatchObject({ stage: 'review', result: { deliveryVersion: 1, files: [{ source: html }] } });
    expect(await readFile(outcome.result.files[0].path, 'utf8')).toBe('<h1>照片墙</h1>');
  } finally { resumeLedgerRead(); await collecting; await rm(directory, { recursive: true, force: true }); }
});

it('tracks an internal retry from the Portal tool receipt and recovers older empty active runs', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-retry-receipt-')));
  const endpoint = 'fixture';
  const tasks: SceneTask[] = [{ id: 'sub_first', sceneId: 'scene', workdir: directory, createdAt: Date.now(), endedAt: Date.now(), status: 'failed' }];
  const receipt = { content: [{ type: 'text', text: JSON.stringify({ task_id: 'sub_retry', status: 'running' }) }] };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 7 }), async () => Response.json(receipt), directory);
  network.sceneIds = () => ['scene'];
  network.chooseProject = async directory => directory || null;
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
  const command = async (args: string) => JSON.parse(await network.context(args, undefined, 'scene'));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
    const { project } = await command(`add-project ${JSON.stringify({ directory })}`);
    const item = await command(`create ${JSON.stringify({ title: '核对现有文件', projectId: project.id, executor: 'internal' })}`);
    const store = new WorkItems(path.join(directory, 'items'));
    await store.update(endpoint, data => {
      const row = data.items.find(row => row.id === item.id)!;
      row.runIds = ['sub_first'];
      row.activeRun = JSON.parse('{}');
      row.runPlans = { undefined: 1 };
    });
    const restored = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 7 }), async () => Response.json(receipt), directory);
    restored.readTasks = network.readTasks;
    const reply = await restored.handle(new Request('beings://desktop/api/subagent/tasks/sub_first/retry', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: '{}',
    }));
    expect(await reply.json()).toEqual(receipt);
    const saved = (await new WorkItems(path.join(directory, 'items')).read(endpoint)).items[0];
    expect(saved.activeRun).toEqual({ taskId: 'sub_retry' });
    expect(saved.runPlans).not.toHaveProperty('undefined');
  } finally { await rm(directory, { recursive: true, force: true }); }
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
    const item = await (await request('work/items', 'POST', { title: '生成 HTML', description: '', stage: 'todo', executor: 'internal',
      projectId: project.id, priority: 'none', labels: [], dueDate: '', parentId: '' })).json();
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
  } finally { await rm(directory, { recursive: true, force: true }); }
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
  let activePid: number | undefined;
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: activePid, endpoint }), async () => {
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
    // Keep the pending notification while the new connection waits for its Portal.
    await network.collectResults();
    expect((await rows.read(endpoint)).results).toEqual([result]);
    activePid = 7;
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
    await rm(directory, { recursive: true, force: true });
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
  let nativeOnline = true;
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
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: nativeOnline, message: nativeOnline ? undefined : 'CLI 连接已断开' }),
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
    const fields: WorkItemFields = { title: '验证产物', description: '读取项目中的验收文件', projectId: savedProject.id, executor: '',
      stage: 'todo', priority: 'high', labels: ['质量'], dueDate: '2026-11-24', parentId: '' };
    const response = await request('work/items', 'POST', fields);
    expect(response.status).toBe(201);
    const plan: WorkItem = await response.json();
    expect(native).toHaveLength(0);
    const child = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, title: '检查记录', parentId: plan.id })));
    const statusUpdate = await request('work/items/batch', 'POST', { ids: [child.id], stage: 'in_progress' });
    expect(statusUpdate.status).toBe(200);
    expect(await statusUpdate.json()).toMatchObject([{ id: child.id, stage: 'in_progress', runIds: [] }]);
    expect((await request('work/items/' + plan.id, 'PATCH', { ...fields, parentId: child.id })).status).toBe(409);
    expect((await request('work/items/' + plan.id + '/artifacts', 'POST', { value: '../outside.txt' })).status).toBe(400);
    expect((await request('work/items/' + plan.id + '/artifacts', 'POST', { value: 'result.txt' })).status).toBe(201);
    await network.context('note ' + JSON.stringify({ item_id: plan.id, value: '只检查项目范围。' }));
    const dispatchPath = `work/items/${plan.id}/dispatch`;
    const dispatchBody = { scene_id: 'scene', before: child.id };
    const dispatchResponse = await request(dispatchPath, 'POST', dispatchBody);
    expect(dispatchResponse.status).toBe(201);
    const firstDispatch = await dispatchResponse.json();
    expect(native).toHaveLength(0);
    expect(await (await request(`work/items/${plan.id}`)).json()).toMatchObject({ stage: 'todo', dispatch: firstDispatch });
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
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({ stage: 'in_progress', executor: 'codex', runIds: [receipt.task_id] });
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
      { work_id: plan.id, work_url: `beings://work/${plan.id}`, stage: 'review', result: { taskId: receipt.task_id, summary: '完成验收' } },
      { work_id: child.id, stage: 'in_progress', result: null },
    ]);
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'other-scene'))[0].result).toBeNull();
    const context = JSON.parse(await network.context(plan.id));
    expect(context.item).toMatchObject({ stage: 'review', runIds: [receipt.task_id], artifacts: [path.join(project, 'result.txt')],
      stageHistory: [{ from: 'todo', to: 'in_progress', at: expect.any(Number) }, { from: 'in_progress', to: 'review', at: expect.any(Number) }],
      notes: [expect.objectContaining({ text: '只检查项目范围。' })] });
    expect(context.conversation[0].turns[0].steps.at(-1).output).toBe('完成验收');
    expect((await request(`subagent/tasks/${receipt.task_id}/messages`, 'POST', { message: '补充说明' }, 'other-scene')).status).toBe(200);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.stage).toBe('in_progress');
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'scene'))[0]).toMatchObject({ stage: 'in_progress', result: null });
    nativeOnline = false;
    network.bridge.invalidate();
    await network.collectResults();
    const offline = (await (await request('work/blockers')).json()).find((row: { itemId: string }) => row.itemId === plan.id);
    expect(offline).toMatchObject({ executor: 'codex', reason: 'CLI 连接已断开', checkOnly: true });
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, offline.sceneId))[0].pendingDecisions)
      .toEqual([{ executor: 'codex', reason: offline.reason, checkOnly: true }]);
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'another-scene'))[0].pendingDecisions).toEqual([]);
    expect((await request('work/blockers', 'POST', { id: offline.id, action: 'retry' })).status).toBe(409);
    network.confirmCommand = vi.fn(async () => true);
    await network.context('resolve-blocker ' + JSON.stringify({ id: offline.id, action: 'ignore' }), undefined, 'scene');
    expect(network.confirmCommand).toHaveBeenCalledOnce();
    await network.collectResults();
    expect((await (await request('work/blockers')).json()).some((row: { itemId: string }) => row.itemId === plan.id)).toBe(false);
    nativeOnline = true;
    native[0].status = 'failed';
    details.get(native[0].id)!.turns!.push({
      task: { ...native[0], id: native[0].id + ':followup', error: '续聊失败' },
      steps: [{ kind: 'started', at: Date.now(), input: '补充说明' }],
    });
    network.bridge.invalidate();
    await network.collectResults();
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.stage).toBe('blocked');
    const blockers = await (await request('work/blockers')).json();
    const nativeFailure = blockers.find((row: { itemId: string }) => row.itemId === plan.id);
    expect(nativeFailure).toMatchObject({ executor: 'codex', taskId: receipt.task_id, reason: '续聊失败' });
    expect((await request('work/blockers', 'POST', { id: nativeFailure.id, action: 'ignore' })).ok).toBe(true);
    await network.collectResults();
    expect((await (await request('work/blockers')).json()).some((row: { id: string }) => row.id === nativeFailure.id)).toBe(false);
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)?.stage).toBe('blocked');
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'scene'))[0]).toMatchObject({
      stage: 'blocked', result: { id: receipt.task_id + ':followup', sceneId: 'scene', summary: '续聊失败' },
    });
    expect(JSON.parse(await network.context(`results ${plan.id}`, undefined, 'other-scene'))[0].result).toBeNull();
    expect((await request('work/items/order', 'POST', { id: child.id, before: plan.id, stage: 'blocked' })).status).toBe(200);
    expect((await network.snapshot()).items?.map(row => [row.id, row.stage])).toEqual([[child.id, 'blocked'], [plan.id, 'blocked']]);
    expect((await request('work/items/batch', 'POST', { ids: [plan.id, child.id], stage: 'done' })).status).toBe(200);
    expect((await request('work/results/read', 'POST', { id: receipt.task_id + ':turn' })).status).toBe(200);
    const restarted = new WorkNetwork(() => 'beings://desktop/', runtime);
    restarted.readTasks = network.readTasks;
    restarted.sceneIds = network.sceneIds;
    const persisted = await restarted.snapshot();
    expect(persisted.items?.map(row => row.stage)).toEqual(['done', 'done']);
    expect(persisted.results?.entries.find(row => row.id === receipt.task_id + ':turn')).toMatchObject({ read: true, delivered: true });
    expect(JSON.parse(await restarted.context('run ' + JSON.stringify(run), undefined, 'scene'))).toMatchObject({ task_id: receipt.task_id, status: 'started' });
    const manual = await request('work/items', 'POST', { ...fields, title: '生成 HTML 草稿', stage: 'in_progress' });
    expect(manual.status).toBe(201);
    expect(await manual.json()).toMatchObject({ stage: 'in_progress', runIds: [] });
    const edited = await request(`work/items/${child.id}`, 'PATCH', { ...fields, parentId: plan.id, stage: 'in_progress' });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ stage: 'in_progress', runIds: [] });
    expect((await request('work/items/batch', 'POST', { ids: [child.id], stage: 'todo' })).status).toBe(200);
    const ordered = await request('work/items/order', 'POST', { id: child.id, before: '', stage: 'in_progress' });
    expect(ordered.status).toBe(200);
    expect(await ordered.json()).toMatchObject({ id: child.id, stage: 'in_progress', runIds: [] });
    expect(native).toHaveLength(1);
    native[0].status = 'failed';
    network.bridge.invalidate();
    const latestTurn = details.get(native[0].id)!.turns!.at(-1)!;
    latestTurn.task.status = 'done';
    const sendsBeforeRetry = send.mock.calls.length;
    expect((await request(`subagent/tasks/${receipt.task_id}/retry`, 'POST', {})).status).toBe(409);
    expect(send).toHaveBeenCalledTimes(sendsBeforeRetry);
    latestTurn.task.status = 'failed';
    expect((await request(`subagent/tasks/${receipt.task_id}/retry`, 'POST', {})).status).toBe(201);
    expect(send).toHaveBeenLastCalledWith('fixture', '补充说明', receipt.task_id + ':followup');
    expect((await network.snapshot()).items?.find(row => row.id === plan.id)).toMatchObject({ lifecycle: 'done', executionFact: 'running' });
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
  } finally { await rm(root, { recursive: true, force: true }); }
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
      title: '慢启动验收', description: '', projectId: project.id, executor: 'codex', stage: 'todo',
      priority: 'none', labels: [], dueDate: '', parentId: '',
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
    expect(JSON.parse(await network.context(run, undefined, 'scene'))).toEqual(pending);
    release();
    await vi.waitFor(async () => {
      expect(JSON.parse(await network.context('status ' + plan.id))).toMatchObject({ status: 'started', task_id: 'agent_codex_late' });
    });
    expect(JSON.parse(await network.context(run, undefined, 'scene'))).toMatchObject({ task_id: 'agent_codex_late' });
    expect(await (await request(`work/items/${plan.id}`)).json()).toMatchObject({ stage: 'in_progress', runIds: ['agent_codex_late'] });
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    release();
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
});

it('hands off review and wakes on a dependency, all children, or time only once', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-automation-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory: root, pid: 7, endpoint });
  const submitted: SceneTask[] = [];
  const verdicts = new Map<string, string>();
  const callbacks: string[] = [];
  const workflowCallbacks: Array<Record<string, unknown>> = [];
  let retryWorkflowCallback = true;
  const fetcher: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith('/messages')) {
      const parentTaskId = String(url).split('/').at(-2)!;
      const worker = submitted.find(task => task.id === parentTaskId)!;
      const id = 'sub_' + (submitted.length + 1);
      submitted.push({ id, parentTaskId, sceneId: worker.sceneId, workdir: worker.workdir, brief: body.message, status: 'running', createdAt: Date.now() });
      return Response.json({ task_id: id }, { status: 201 });
    }
    if (String(url).endsWith('/tasks')) {
      expect(body.defer_callback).toBe(true);
      const id = 'sub_' + (submitted.length + 1);
      submitted.push({ id, sceneId: body.scene_id, workdir: body.workdir, brief: body.brief, status: 'running', createdAt: Date.now() });
      return Response.json({ task_id: id });
    }
    callbacks.push(body.scene_id);
    if (body.workflow) {
      workflowCallbacks.push(body);
      if (retryWorkflowCallback) return Response.json({ error: 'Busy' }, { status: 503 });
    }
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
        { kind: 'message' as const, at: task.createdAt, output: verdicts.get(task.id) || 'first result' },
      ] }] };
    },
    send: async () => {}, cancel: async () => {}, close: () => {},
  })));
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', runtime, fetcher);
    network.bridge = bridge;
    network.sceneIds = () => ['scene'];
    network.readTasks = async () => ({ endpoint, tasks: submitted.filter(task => !task.executor), subagentReady: true });
    network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message', at: Date.now(), output: 'Worker delivery' }] }));
    return network;
  };
  const network = connect();
  const command = async (name: string, input: object) => JSON.parse(await network.context(name + ' ' + JSON.stringify(input)));
  try {
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', workflowCallbacks: true }));
    const savedProject = await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: root }),
    }));
    const project = await savedProject.json();
    const fields: WorkItemFields = { title: 'Primary', description: 'Initial requirements', projectId: project.id,
      executor: 'codex', stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' };
    execFileSync('git', ['-C', root, 'init', '-q']);
    execFileSync('git', ['-C', root, '-c', 'user.name=Work', '-c', 'user.email=work@localhost', 'commit', '--allow-empty', '-qm', 'D5 baseline']);
    const quote = '交付一个可以离线打开的首页。';
    const splitRef = await network.saveSplit(endpoint, 'scene', { title: '官网', body: quote + '\n另一项任务负责案例页。' });
    const primary = JSON.parse(await network.context('create ' + JSON.stringify({ ...fields, isolated: true, splitRef, quote }), undefined, 'scene'));
    expect(primary.next_step).toContain('@work automate');
    const parent = await command('create', { ...fields, title: 'Parent', stage: 'blocked' });
    const child = await command('create', { ...fields, title: 'Child', parentId: parent.id });
    const otherChild = await command('create', { ...fields, title: 'Other child', parentId: parent.id, stage: 'done' });
    const extraChildren = [];
    for (const title of ['Copy', 'Cases', 'Offline assets']) {
      extraChildren.push(await command('create', { ...fields, title, parentId: parent.id, stage: 'done' }));
    }
    const waiting = await command('create', { ...fields, title: 'Dependency' });
    const draftStep = await command('create', { ...fields, title: 'D5 官网移动端验收' });
    const timed = await command('create', { ...fields, title: 'Timed' });
    const cancelledTimed = await command('create', { ...fields, title: 'Cancelled timer' });
    const rule = { executor: 'deepseek', instruction: 'Check the output' };
    await expect(command('automate', { item_id: primary.id, scene_id: 'unknown', handoff: rule })).rejects.toThrow('当前客户端对话');
    await command('automate', { item_id: primary.id, scene_id: 'scene', handoff: rule });
    await command('automate', { item_id: parent.id, scene_id: 'scene', wakeup: { ...rule, kind: 'children_done' } });
    const childMove = await command('preview-ownership', { item_id: child.id, projectId: project.id });
    expect(childMove.retainsChildRules).toContain(parent.title);
    await command('move-ownership', { item_id: child.id, projectId: project.id, token: childMove.token });
    expect((await network.snapshot()).items?.find(row => row.id === parent.id)?.wakeup).toMatchObject({
      kind: 'children_done', childIds: expect.arrayContaining([child.id, otherChild.id]),
    });
    await command('automate', { item_id: waiting.id, scene_id: 'scene', wakeup: { ...rule, kind: 'task_done', itemId: primary.id } });
    await command('automate', { item_id: draftStep.id, scene_id: 'scene', wakeup: { ...rule, kind: 'task_done', itemId: primary.id, enabled: false } });
    const initialNow = Date.now();
    await command('automate', { item_id: timed.id, scene_id: 'scene', wakeup: { ...rule, kind: 'at', at: initialNow + 60_000 } });
    await command('automate', { item_id: cancelledTimed.id, scene_id: 'scene', wakeup: { ...rule, kind: 'at', at: initialNow + 60_000 } });
    await command('manage-task', { item_id: cancelledTimed.id, action: 'cancel' });
    await command('manage-task', { item_id: timed.id, action: 'phase', phaseId: 'in_progress' });
    await command('run', { item_id: primary.id, scene_id: 'scene' });
    await command('manage-task', { item_id: primary.id, action: 'phase', phaseId: '' });
    await network.collectResults();
    expect(submitted).toHaveLength(1);
    expect(submitted[0].brief).toContain(quote);
    expect(submitted[0].brief).not.toContain('另一项任务');
    const assetNames = ['index.html', 'cases.html', 'cases.json', 'copy.md', 'site.css', 'site.js', 'release.zip'];
    for (const name of assetNames) await writeFile(path.join(submitted[0].workdir!, name), name);
    verdicts.set(submitted[0].id, 'first result ' + assetNames.map(name => '[' + name + '](' + name + ')').join(' '));
    submitted[0].status = 'done';
    bridge.invalidate();
    await Promise.all([network.collectResults(), network.collectResults()]);
    expect(submitted.map(task => task.executor)).toEqual(['codex', 'deepseek']);
    expect(submitted[1].brief).toContain('first result');
    await expect(command('automate', { item_id: primary.id, scene_id: 'scene', handoff: null })).rejects.toThrow('请等待本轮审核结束');
    verdicts.set(submitted[1].id, 'Reviewer evidence only');
    submitted[1].status = 'done';
    bridge.invalidate();
    await network.collectResults();
    expect(callbacks).toEqual(['scene', 'scene']);
    expect(submitted).toHaveLength(2);
    await expect(command('update', { ...fields, item_id: primary.id, stage: 'done' })).rejects.toThrow('有交付待审核');
    const pendingDelivery = (await network.snapshot()).items!.find(item => item.id === primary.id)!.executions!.find(run => run.deliveryVersion)!;
    await command('accept', { item_id: primary.id, resultId: pendingDelivery.resultId, expectedVersion: 1 });
    await command('update', { ...fields, item_id: child.id, title: 'Child', parentId: '', stage: 'done' });
    const restarted = connect();
    const time = vi.spyOn(Date, 'now').mockReturnValue(initialNow + 60_001);
    try {
      await restarted.collectResults();
      await restarted.collectResults();
    } finally { time.mockRestore(); }
    expect(submitted).toHaveLength(5);
    expect(submitted[0].workdir).not.toBe(root);
    expect(submitted[1]).toMatchObject({ executor: 'deepseek', workdir: submitted[0].workdir });
    const items = (await restarted.snapshot()).items!;
    expect(items.find(item => item.id === cancelledTimed.id)).toMatchObject({ lifecycle: 'cancelled', runIds: [], wakeup: { status: 'paused' } });
    expect(items.find(item => item.id === timed.id)).toMatchObject({ phaseId: 'in_progress', wakeup: { status: 'started' } });
    expect(items.find(item => item.id === primary.id)?.handoff).toMatchObject({ status: 'started', runId: submitted[1].id });
    expect(items.find(item => item.id === draftStep.id)?.wakeup).toMatchObject({ status: 'paused', itemId: primary.id });
    expect(items.filter(item => item.wakeup?.status === 'started')).toHaveLength(3);
    expect(submitted[2].brief).toContain(otherChild.id);
    for (const child of extraChildren) expect(submitted[2].brief).toContain(child.id);
    expect(submitted[3].brief).toContain(primary.id);
    const archivedZip = items.find(item => item.id === primary.id)?.executions?.[0].files?.find(file => file.name === 'release.zip');
    expect(archivedZip).toBeDefined();
    expect(submitted[3].brief).toContain(JSON.stringify(archivedZip!.path));
    expect(submitted[3].brief).toContain('first result');
    expect(submitted[3].brief).not.toContain('Reviewer evidence only');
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

    const projectRules = await restarted.handle(new Request(`beings://desktop/api/subagent/projects/${project.id}`, {
      method: 'PATCH', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ executor: 'internal', handoff: rule, portalCallback: true }),
    }));
    expect(await projectRules.json()).toMatchObject({ rules: { executor: 'internal', handoff: rule, portalCallback: true } });
    const flow = JSON.parse(await restarted.context('create ' + JSON.stringify({ ...fields, title: 'Release review', executor: '' })));
    const run = await restarted.context('run ' + JSON.stringify({ item_id: flow.id }), undefined, 'scene');
    const worker = submitted.at(-1)!;
    expect(JSON.parse(run).task_id).toBe(worker.id);
    await restarted.collectResults();
    expect(workflowCallbacks).toHaveLength(0);
    Object.assign(worker, { status: 'done', endedAt: Date.now() });
    bridge.invalidate();
    await restarted.collectResults();
    const reviewer = submitted.at(-1)!;
    expect(reviewer.executor).toBe('deepseek');
    expect(reviewer.brief).toContain('Worker delivery');
    expect(workflowCallbacks).toHaveLength(0);
    const beforeReview = callbacks.length;
    reviewer.status = 'done';
    bridge.invalidate();
    await restarted.collectResults();
    expect(callbacks).toHaveLength(beforeReview + 1);
    expect(workflowCallbacks[0]).toMatchObject({ task_id: worker.id, event_id: `${worker.id}:workflow`, executor: 'internal', scene_id: 'scene', status: 'done',
      workflow: { work_id: flow.id, review_task_id: reviewer.id } });
    expect(workflowCallbacks[0].summary).toContain('Worker delivery');
    expect(workflowCallbacks[0].summary).toContain('first result');
    const retry = connect();
    const getFlow = async () => (await retry.snapshot()).items!.find(item => item.id === flow.id)!;
    const completedFlow = await getFlow();
    expect(completedFlow).toMatchObject({ stage: 'review', workflow: { reviewTaskId: reviewer.id, callback: { delivered: false } } });
    expect(completedFlow.executions?.map(execution => execution.deliveryVersion)).toEqual([1, undefined]);
    await retry.collectResults();
    expect(workflowCallbacks).toHaveLength(1);
    retryWorkflowCallback = false;
    const afterRetry = vi.spyOn(Date, 'now').mockReturnValue(completedFlow.workflow!.callback!.retryAt!);
    try { await retry.collectResults(); await retry.collectResults(); }
    finally { afterRetry.mockRestore(); }
    expect(workflowCallbacks).toHaveLength(2);
    expect(workflowCallbacks[1]).toEqual(workflowCallbacks[0]);
    expect((await getFlow()).workflow?.callback).toEqual({ delivered: true });

    const failed = JSON.parse(await retry.context('create ' + JSON.stringify({ ...fields, title: 'Failed worker', executor: 'codex' })));
    await retry.context('run ' + JSON.stringify({ item_id: failed.id }), undefined, 'scene');
    const failedWorker = submitted.at(-1)!;
    expect(failedWorker.executor).toBe('codex');
    const workerCount = submitted.length;
    const callbackCount = callbacks.length;
    failedWorker.status = 'failed';
    bridge.invalidate();
    await retry.collectResults();
    expect(submitted).toHaveLength(workerCount);
    expect(callbacks).toHaveLength(callbackCount + 1);
    expect(workflowCallbacks.at(-1)).toMatchObject({ task_id: failedWorker.id, status: 'failed', workflow: { work_id: failed.id } });
    expect((await retry.snapshot()).items?.find(row => row.id === failed.id)).toMatchObject({ lifecycle: 'open', executionFact: 'blocked' });

    const cancelledWorkerTask = JSON.parse(await retry.context('create ' + JSON.stringify({ ...fields,
      title: 'Cancelled worker', executor: 'internal' })));
    await retry.context('run ' + JSON.stringify({ item_id: cancelledWorkerTask.id }), undefined, 'scene');
    const cancelledWorker = submitted.at(-1)!;
    Object.assign(cancelledWorker, { status: 'cancelled', endedAt: Date.now() });
    await retry.collectResults();
    const cancelledWorkerRecord = (await retry.snapshot()).items?.find(row => row.id === cancelledWorkerTask.id);
    expect(cancelledWorkerRecord).toMatchObject({ lifecycle: 'open', executionFact: 'cancelled', runIds: [cancelledWorker.id] });

    const reviewCommand = async (name: string, input: object) => JSON.parse(await retry.context(name + ' ' + JSON.stringify(input), undefined, 'scene'));
    const automatic = await reviewCommand('create', { ...fields, title: 'Being 验收', executor: 'internal', isolated: true });
    await reviewCommand('automate', { item_id: automatic.id, scene_id: 'scene', handoff: { executor: 'being', instruction: '核对交付' } });
    await retry.context('run ' + JSON.stringify({ item_id: automatic.id }), undefined, 'scene');
    const autoWorker = submitted.at(-1)!;
    const beforeCallback = callbacks.length;
    Object.assign(autoWorker, { status: 'done', endedAt: Date.now() });
    await retry.collectResults();
    await connect().collectResults();
    expect(callbacks).toHaveLength(beforeCallback + 1);
    expect(workflowCallbacks.at(-1)?.summary).toContain(autoWorker.id);
    expect(workflowCallbacks.at(-1)?.summary).toContain(autoWorker.workdir);
    expect(autoWorker.workdir).not.toBe(root);
    expect((await retry.snapshot()).items?.find(row => row.id === automatic.id)).toMatchObject({
      stage: 'review', handoff: { executor: 'being', callback: { delivered: true, resultId: autoWorker.id } },
    });

    const unsuccessful = await reviewCommand('create', { ...fields, title: 'Being 审核失败回执', executor: 'internal' });
    await reviewCommand('automate', { item_id: unsuccessful.id, scene_id: 'scene', handoff: { executor: 'being', instruction: '核对交付' } });
    await reviewCommand('run', { item_id: unsuccessful.id });
    const timedOut = submitted.at(-1)!;
    Object.assign(timedOut, { status: 'timeout', endedAt: Date.now(), error: '执行超时' });
    const beforeTimeout = callbacks.length;
    await retry.collectResults();
    await connect().collectResults();
    expect(callbacks.length).toBe(beforeTimeout + 1);
    expect(workflowCallbacks.at(-1)).toMatchObject({status:'timeout', scene_id:'scene', workflow:{work_id:unsuccessful.id}});
    expect((await retry.snapshot()).items?.find(item => item.id === unsuccessful.id)?.stage).toBe('blocked');

    for (const [verdict, stage] of [['WORK_REVIEW_PASS', 'review'], ['WORK_REVIEW_REVISE', 'blocked']]) {
      const task = await reviewCommand('create', { ...fields, title: verdict, executor: 'internal' });
      await retry.context('run ' + JSON.stringify({ item_id: task.id }), undefined, 'scene');
      const work = submitted.at(-1)!;
      Object.assign(work, { status: 'done', endedAt: Date.now() });
      await retry.collectResults();
      const review = submitted.at(-1)!;
      expect(review.brief).toContain('WORK_REVIEW_PASS ' + work.id);
      verdicts.set(review.id, verdict + ' ' + work.id);
      review.status = 'done';
      bridge.invalidate();
      await retry.collectResults();
      const result = (await retry.snapshot()).items?.find(row => row.id === task.id);
      expect(result?.stage).toBe(stage);
      expect(result?.executions?.filter(run => run.deliveryVersion)).toHaveLength(1);
      if (stage === 'review') {
        expect(result?.lifecycle).toBe('open');
        expect(result?.acceptedDeliveryVersion).toBeUndefined();
      }
      else {
        const request = (body?: object) => retry.handle(new Request('beings://desktop/api/work/blockers', {
          method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
        }));
        const blockers = await (await request()).json();
        const blocker = blockers.find((row: { itemId: string }) => row.itemId === task.id);
        expect((await request({ id: blocker.id, action: 'retry' })).status).toBe(200);
        expect(submitted.at(-1)).toMatchObject({ parentTaskId: work.id, brief: expect.stringContaining(verdict) });
        expect((await retry.snapshot()).items?.find(row => row.id === task.id)?.stage).toBe('in_progress');
      }
    }
    const oldGoal = await reviewCommand('create-goal', { title: '旧目标', outcome: 'A', acceptanceCriteria: ['A'], status: 'active' });
    const newGoal = await reviewCommand('create-goal', { title: '新目标', outcome: 'B', acceptanceCriteria: ['B'], status: 'active' });
    await reviewCommand('link-project', { project_id: project.id, goal_id: oldGoal.id });
    const moved = await reviewCommand('create', { ...fields, title: '审核期间改挂目标', executor: 'internal' });
    await reviewCommand('run', { item_id: moved.id });
    const original = submitted.at(-1)!;
    Object.assign(original, { status: 'done', endedAt: Date.now() });
    await retry.collectResults();
    const oldReview = submitted.at(-1)!;
    expect(oldReview.id).not.toBe(original.id);
    await reviewCommand('link-project', { project_id: project.id, goal_id: newGoal.id, expectedGoalId: oldGoal.id });
    verdicts.set(oldReview.id, 'WORK_REVIEW_PASS ' + original.id);
    oldReview.status = 'done';
    bridge.invalidate();
    await retry.collectResults();
    expect((await retry.snapshot()).items?.find(item => item.id === moved.id)?.stage).toBe('review');
    await reviewCommand('note', { item_id: primary.id, value: '保留已有交付的样式' });
    await reviewCommand('note', { item_id: child.id, value: '仅限其他任务的记录' });
    await reviewCommand('update', { ...fields, item_id: primary.id, stage: 'todo', executor: 'deepseek' });
    await reviewCommand('run', { item_id: primary.id, request_id: 'new-executor' });
    await reviewCommand('manage-task', { item_id: primary.id, action: 'phase', phaseId: 'in_progress' });
    expect((await retry.snapshot()).items?.find(item => item.id === primary.id)).toMatchObject({
      lifecycle: 'open', executionFact: 'running', acceptedResultId: pendingDelivery.resultId, acceptedDeliveryVersion: 1,
    });
    const resumed = submitted.at(-1)!;
    expect(resumed).toMatchObject({ executor: 'deepseek', workdir: submitted[0].workdir });
    for (const fact of [quote, 'Reviewer evidence only', '保留已有交付的样式', archivedZip!.source]) expect(resumed.brief).toContain(fact);
    expect(resumed.brief).not.toContain('仅限其他任务的记录');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('queues budget and launch failures for the active Being, retries with a note, and persists decisions', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-blockers-')));
  const endpoint = 'fixture';
  const runtime = () => ({ directory, endpoint, pid: 7 });
  let available = false;
  const sent: string[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', runtime, async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)).brief);
    return Response.json({ task_id: 'sub_recovered' });
  });
  const tasks: SceneTask[] = [];
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: available });
  network.sceneIds = () => ['scene'];
  network.chooseProject = async () => directory;
  const signal = vi.fn();
  network.onBlockersChanged = signal;
  const request = (path: string, body?: object, target = network) => target.handle(new Request('beings://desktop/api/' + path, {
    method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'test' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'test', port: 4321, token: 'fixture' }));
    const { project } = JSON.parse(await network.context('add-project ' + JSON.stringify({ directory }), undefined, 'scene'));
    const item = JSON.parse(await network.context('create ' + JSON.stringify({ title: '生成官网', projectId: project.id, executor: 'internal' }), undefined, 'scene'));
    expect((await request('work/items/' + item.id + '/runs', { scene_id: 'scene', executor: 'internal' })).status).toBe(409);
    const [environment] = await (await request('work/blockers')).json();
    expect(environment).toMatchObject({ itemId: item.id, executor: 'internal', title: '生成官网', reason: expect.stringContaining('不可用') });
    expect(signal).toHaveBeenCalledWith(endpoint, true);
    expect(sent).toEqual([]);
    available = true;
    expect((await request('work/blockers', { id: environment.id, action: 'retry', note: '先生成首页' })).ok).toBe(true);
    expect(sent).toEqual([expect.stringContaining('先生成首页')]);
    expect((await request('work/blockers', { id: environment.id, action: 'retry' })).status).toBe(409);
    tasks.push({ id: 'sub_recovered', status: 'budget_exhausted', error: 'Budget exceeded', sceneId: 'scene', createdAt: Date.now(), endedAt: Date.now() });
    await network.collectResults();
    await network.collectResults();
    const issues = await (await request('work/blockers')).json();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ itemId: item.id, reason: 'Budget exceeded' });
    const missing = path.join(directory, 'deleted-project');
    await mkdir(missing);
    network.chooseProject = async () => missing;
    const added = JSON.parse(await network.context('add-project ' + JSON.stringify({ directory: missing }), undefined, 'scene'));
    const site = JSON.parse(await network.context('create ' + JSON.stringify({ title: '检查网站目录', projectId: added.project.id, executor: 'internal' }), undefined, 'scene'));
    await rm(missing, { recursive: true });
    const failure = await request('work/items/' + site.id + '/runs', { scene_id: 'scene', executor: 'internal' });
    expect(failure.status).toBe(404);
    const { error } = await failure.json();
    expect(error).toContain('工作目录不存在');
    const directoryIssue = (await (await request('work/blockers')).json()).find((row: WorkItem) => row.title === site.title);
    expect(directoryIssue).toMatchObject({ itemId: site.id, executor: 'internal', reason: error });
    expect((await request('work/blockers', { id: directoryIssue.id, action: 'ignore' })).ok).toBe(true);
    const reopened = new WorkNetwork(() => 'beings://desktop/', runtime);
    expect((await (await request('work/blockers', undefined, reopened)).json()).some((row: WorkItem) => row.title === site.title)).toBe(false);
    const restarted = new WorkNetwork(() => 'beings://desktop/', runtime);
    expect(await (await request('work/blockers', undefined, restarted)).json()).toEqual(issues);
    expect((await request('work/blockers', { id: issues[0].id, action: 'abandon' }, restarted)).ok).toBe(true);
    expect((await (await request('work/items/' + item.id, undefined, restarted)).json()).stage).toBe('cancelled');
    expect(await (await request('work/blockers', undefined, restarted)).json()).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('restores independent chat split choices and task progress after restart, including repeated submissions and different conversations', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-split-'));
  const endpoint = 'fixture';
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
    return network;
  };
  try {
    const original = open();
    const body = '【范围选择】\n页面范围\n自定义：先做产品首页\n\n【未纳入的步骤】\n多页导航\n\n【纳入的步骤】\n交付首页\n\n【执行方式】\n先建成待办。';
    const incoming = `/work 我已确认以下任务方案，请按此创建：D5 官网\n\n${body}`;
    const splits = submittedWorkSplits(incoming + '\n\n' + incoming.replace('先做产品首页', '已跳过') + '\n\n[客户端斜杠功能上下文]\ntransport instructions');
    expect(splits).toHaveLength(2);
    expect(splits[0].body).toBe(body);
    const refs = await Promise.all(splits.map(split => original.saveSplit(endpoint, 'main', split)));
    expect(await original.saveSplit(endpoint, 'main', splits[0])).toBe(refs[0]);
    expect(refs[1]).not.toBe(refs[0]);
    const create = (scene: string, splitRef: string, quote = '先做产品首页') => original.context('create ' + JSON.stringify({ title: '首页', splitRef, quote }), undefined, scene);
    const item = JSON.parse(await create('main', refs[0]));
    await expect(create('another', refs[0])).rejects.toThrow('找不到本次对话');
    await expect(create('main', refs[1])).rejects.toThrow('逐字引用');
    await expect(create('main', refs[0], '提前上线')).rejects.toThrow('逐字引用');
    const restored = open();
    expect(JSON.parse(await restored.context('progress', undefined, 'another'))).toEqual({ records: [], targets: [] });
    const main = JSON.parse(await restored.context('progress', undefined, 'main'));
    expect(main.records).toHaveLength(2);
    expect(main.records.find((r: { id: string }) => r.id === refs[0])).toMatchObject({ body, targets: [{ id: item.id, stage: 'todo' }] });
    expect(main.records.find((r: { id: string }) => r.id === refs[1]).targets).toEqual([]);
    expect((await restored.snapshot()).items).toMatchObject([{ confirmedExcerpt: { splitId: refs[0], text: '先做产品首页' } }]);
    const revised = JSON.parse(await restored.context('update ' + JSON.stringify({ ...item, item_id: item.id, splitRef: refs[1], quote: '交付首页' }), undefined, 'main'));
    expect(revised.planHistory.map((plan: WorkItem) => plan.confirmedExcerpt?.text)).toEqual(['先做产品首页', '交付首页']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
