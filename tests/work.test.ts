import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, writeFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { WorkProjects, codexDirectoryProjectId, directoryProject } from '../desktop/main/portal/work-projects';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { WorkItems } from '../desktop/main/portal/work-items';
import { publicSceneTasks } from '../desktop/main/portal/subagent-tasks';
import { WorkModel, workTaskList, workThreads } from '../desktop/renderer/app/models/work';
import type { PermissionMode } from '../desktop/shared/security';
import type { SceneTask } from '../desktop/shared/types';

const rootTask: SceneTask = { id: 'sub_root', sceneId: 'scene-main', createdAt: 1, status: 'done', brief: 'Original work', session: 'default' };
const childTask: SceneTask = { ...rootTask, id: 'sub_child', parentTaskId: 'sub_root', userMessage: 'Follow up', createdAt: 3 };
afterEach(() => vi.unstubAllGlobals());

it('refreshes a saved failure reason without duplicating the receipt or reopening a dismissed blocker', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-failure-reason-'));
  const endpoint = 'one';
  const work = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  const readLedger = () => new WorkItems(path.join(directory, 'work-projects', 'items')).read(endpoint);
  const task: SceneTask = { ...rootTask, status: 'failed', endedAt: Date.now() + 1000, error: '历史通用提示' };
  work.readTasks = async () => ({ endpoint, tasks: [task] });
  try {
    await work.collectResults();
    const [original] = (await readLedger()).blockers!;
    task.error = '模型服务拒绝了过大的请求（HTTP 413）。';
    await work.collectResults();
    const updated = await readLedger();
    expect(updated.results.map(result => result.summary)).toEqual([task.error]);
    expect(updated.blockers).toEqual([{ ...original, reason: task.error }]);
    const response = await work.handle(new Request('beings://desktop/api/work/blockers', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: original.id, action: 'ignore' }),
    }));
    expect(response.ok).toBe(true);
    await work.collectResults();
    expect((await readLedger()).blockers).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('collects a receipt for a completed native turn while a later turn is running', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-native-receipt-'));
  const endpoint = 'one';
  const session: SceneTask = { ...rootTask, id: 'agent_codex_session', nativeId: 'session', executor: 'codex', status: 'running', activeTurnId: 'agent_codex_session:first' };
  const submittedAt = Date.now();
  const work = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  work.readTasks = async () => ({ endpoint, tasks: [] });
  const bridge = work.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ tasks: [session], projects: [] }),
    read: async () => ({ taskId: session.id, steps: [], turns: [
      { task: { ...session, id: `${session.id}:first`, status: 'done' }, steps: [{ kind: 'message', at: submittedAt, output: 'First delivery' }] },
      { task: { ...session, id: `${session.id}:second` }, steps: [] },
    ] }),
    start: async () => 'session', send: async () => {}, cancel: async () => {}, close: () => {},
  }]);
  try {
    const ledgerDirectory = path.join(directory, 'work-projects', 'items');
    const ledger = new WorkItems(ledgerDirectory);
    await ledger.rememberNative(endpoint, session.id, { sceneId: 'scene-main', submittedAt, message: '', expectedTurn: `${session.id}:first` });
    await work.collectResults();
    expect((await new WorkItems(ledgerDirectory).read(endpoint)).results).toEqual([]);
    session.activeTurnId = `${session.id}:second`;
    bridge.invalidate();
    await work.collectResults();
    const { pending, results } = await new WorkItems(ledgerDirectory).read(endpoint);
    expect(pending).toEqual([]);
    expect(results).toEqual([expect.objectContaining({ id: `${session.id}:first`, status: 'done', summary: 'First delivery' })]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('keeps Being and Work sessions after clearing manual imports, without crossing Being profiles', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-parallel-import-')));
  let endpoint = 'one';
  const tasks: SceneTask[] = [];
  const add = (id: string) => tasks.push({ ...rootTask, id: `agent_codex_${id}`, nativeId: id, workdir: directory, executor: 'codex' });
  add('manual'); add('linked');
  const send = vi.fn(async () => {});
  const bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: [...tasks] }),
    read: async id => ({ taskId: `agent_codex_${id}`, steps: [] }),
    start: async (_dir, id) => { add(id); return id; },
    native: async (_request, lifecycle) => {
      add('work-ui');
      await lifecycle.created('work-ui');
      return Response.json({ thread: { id: 'work-ui' } });
    },
    send, cancel: async () => {}, close: () => {},
  }]);
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    network.bridge = bridge;
    network.sceneIds = () => ['scene-main'];
    network.readTasks = async () => ({ endpoint, tasks: [rootTask] });
    return network;
  };
  const request = (network: WorkNetwork, path: string, body?: object) => network.handle(new Request(`beings://desktop/api/${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    const linked = await ledger.create(endpoint, { title: 'Earlier task', description: '', projectId: '', executor: 'codex', stage: 'done', priority: 'none', labels: [], dueDate: '', parentId: '' });
    await ledger.update(endpoint, data => { data.items.find(item => item.id === linked.id)!.runIds.push('agent_codex_linked'); });
    const network = open();
    await request(network, 'subagent/projects', { directory });
    await request(network, 'work/imports', { projectIds: [], taskIds: ['agent_codex_manual', 'agent_codex_linked'] });
    expect((await network.snapshot()).importedTaskIds).toEqual(['agent_codex_manual']);
    const guarded = await request(network, 'subagent/tasks/agent_codex_manual/messages', { message: '操作 Arco', ui_target: 'arco' });
    expect(guarded.status).toBe(400);
    expect(await guarded.text()).toContain('ui_target');
    expect(send).not.toHaveBeenCalled();
    const submit = (brief: string) => network.context('start ' + JSON.stringify({ executor: 'codex', workdir: directory, brief }), undefined, 'scene-main');
    const [first, second, ui, selection] = await Promise.all([
      submit('being-one'), submit('being-two'),
      network.native(new Request('beings://codex/thread/start', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint } })),
      request(network, 'work/imports', { projectIds: [], taskIds: [] }),
    ]);
    expect(JSON.parse(first).task_id).toBe('agent_codex_being-one');
    expect(JSON.parse(second).task_id).toBe('agent_codex_being-two');
    expect(ui.status).toBe(200);
    expect(selection.status, await selection.clone().text()).toBe(200);
    const restarted = open();
    const managed = ['agent_codex_linked', 'agent_codex_being-one', 'agent_codex_being-two', 'agent_codex_work-ui'];
    const snapshot = await restarted.snapshot();
    expect(snapshot.tasks.map(task => task.id)).toEqual(expect.arrayContaining(managed));
    expect(snapshot.importedTaskIds).toEqual([]);
    const catalog = await (await request(restarted, 'work/imports')).json();
    expect(catalog.taskIds).toEqual([]);
    expect(catalog.tasks.map((task: SceneTask) => task.id)).toEqual(['agent_codex_manual']);
    for (const id of managed) expect((await request(restarted, `subagent/tasks/${id}`)).status).toBe(200);
    expect((await request(restarted, 'subagent/tasks/agent_codex_manual')).status).toBe(404);
    endpoint = 'two';
    expect((await restarted.snapshot()).tasks.map(task => task.id)).toEqual(['sub_root']);
    expect((await request(restarted, 'subagent/tasks/agent_codex_being-one')).status).toBe(404);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each([false, true])('keeps an imported project attached through internal dispatch (old registration %s)', async legacy => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-import-run-')));
  const endpoint = 'fixture', nativeId = 'codex_project_example_0', scene = 'scene-main';
  const projectStore = path.join(directory, 'work-projects');
  const post = (network: WorkNetwork, resource: string, body: object) => network.handle(new Request('beings://desktop/api/'+resource, {
    method:'POST', headers:{'Content-Type':'application/json','X-Being-Endpoint':endpoint}, body:JSON.stringify(body),
  }));
  const connect = () => {
    const network = new WorkNetwork(()=> 'beings://desktop/', ()=>({endpoint,directory,pid:7}), async()=>Response.json({task_id:'sub_import'}));
    network.sceneIds=()=>[scene];
    network.readTasks=async()=>({endpoint,tasks:[],subagentReady:true});
    network.bridge=new AgentBridge([{id:'codex',name:'Codex',status:async()=>({id:'codex',name:'Codex',available:true}),
      list:async()=>({projects:[{id:nativeId,directory,name:'Native',createdAt:1,executor:'codex'}],tasks:[]}),
      read:async()=>({taskId:'',steps:[]}), start:vi.fn(),send:vi.fn(),cancel:vi.fn(),close:vi.fn()}]);
    return network;
  };
  try {
    await writeFile(path.join(directory,'.portal-ready.json'),JSON.stringify({pid:7,nonce:'test'}));
    await writeFile(path.join(directory,'.portal-work.json'),JSON.stringify({pid:7,nonce:'test',port:4321,token:'test'}));
    let network=connect();
    await post(network,'work/imports',{projectIds:[nativeId],taskIds:[]});
    const item=JSON.parse(await network.context('create '+JSON.stringify({title:'From imported project',executor:'internal',projectId:nativeId}),undefined,scene));
    const existing=legacy ? await new WorkProjects(projectStore).add(endpoint,{directory}) : undefined;
    network=connect();
    const started=JSON.parse(await network.context('run '+JSON.stringify({item_id:item.id}),undefined,scene));
    expect(started.task_id).toBe('sub_import');
    const saved=await connect().snapshot();
    expect(saved.projects).toHaveLength(1);
    expect(saved.projects[0].id).toBe(existing?.id || nativeId);
    expect(saved.items?.find(row=>row.id===item.id)?.projectId).toBe(saved.projects[0].id);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

it('keeps a project-only import and an existing item runnable when Codex creates its native project', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-codex-promotion-')));
  const endpoint = 'fixture', scene = 'scene-main';
  const inferred = { id: codexDirectoryProjectId(directory), directory, name: 'My project', createdAt: 1, executor: 'codex' };
  const native = { ...inferred, id: 'codex_project_example_0', nativeId: 'example' };
  let discovered = inferred;
  const start = vi.fn(async (_directory: string) => 'new-thread');
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory }));
    network.sceneIds = () => [scene];
    network.readTasks = async () => ({ endpoint, tasks: [] });
    network.bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
      list: async () => ({ projects: [discovered], tasks: [] }), start, read: vi.fn(), send: vi.fn(), cancel: vi.fn(), close() {} }]);
    return network;
  };
  let network = connect();
  const api = (resource: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/work/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
  }));
  try {
    await api('imports', 'POST', { projectIds: [inferred.id], taskIds: [] });
    const created = await api('items', 'POST', { projectId: inferred.id, title: 'Existing card', executor: 'codex' });
    expect(created.ok).toBe(true);
    const { id } = await created.json();
    discovered = native;
    network = connect();
    expect(await (await api('imports')).json()).toMatchObject({ projectIds: [native.id], taskIds: [] });
    expect((await network.snapshot()).items).toMatchObject([{ id, projectId: native.id }]);
    network = connect();
    expect((await api('items/' + id + '/runs', 'POST', { scene_id: scene })).status).toBe(201);
    expect(start.mock.calls[0]?.[0]).toBe(directory);
    const removed = await api('imports', 'PATCH', { remove: { projectIds: [inferred.id], taskIds: [] } });
    expect((await removed.json()).projectIds).toEqual([]);
    expect((await (await api('imports')).json()).projectIds).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('groups inferred Codex sessions under the closest registered project and preserves explicit native subprojects', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-codex-nested-')));
  const endpoint = 'fixture', nested = path.join(root, 'nested'), directory = path.join(nested, 'src');
  const store = new WorkProjects(path.join(root, 'work-projects'));
  const project = { id: codexDirectoryProjectId(directory), directory, name: 'src', createdAt: 1, executor: 'codex' };
  const task = { ...rootTask, id: 'agent_codex_thread', nativeId: 'thread', executor: 'codex', workdir: directory };
  let discovered = project;
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory: root }));
  network.readTasks = async () => ({ endpoint, tasks: [] });
  network.bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [discovered], tasks: [{ ...task, projectId: discovered.id }] }),
    start: vi.fn(), read: vi.fn(), send: vi.fn(), cancel: vi.fn(), close() {} }]);
  try {
    await mkdir(directory, { recursive: true });
    await store.add(endpoint, { directory: root });
    const parent = await store.add(endpoint, { directory: nested }, 'goal_local');
    const ledger = new WorkItems(path.join(root, 'work-projects', 'items'));
    const saved = await ledger.create(endpoint, { projectId: project.id, title: 'Existing card', description: '', executor: 'codex',
      stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' });
    const selection = await network.handle(new Request('beings://desktop/api/work/imports', { method: 'POST',
      headers: { 'X-Being-Endpoint': endpoint }, body: JSON.stringify({ projectIds: [project.id], taskIds: [task.id] }) }));
    expect(selection.ok).toBe(true);
    const before = await network.snapshot();
    expect(before.projects).toHaveLength(2);
    expect(before.projects).toContainEqual(parent);
    expect(before.tasks).toMatchObject([{ id: task.id, projectId: parent.id }]);
    expect((await new WorkItems(path.join(root, 'work-projects', 'items')).read(endpoint)).items).toMatchObject([{ id: saved.id, projectId: parent.id }]);
    const native = { ...project, id: 'codex_project_nested_0', nativeId: 'nested' };
    discovered = native;
    network.bridge.invalidate();
    const after = await network.snapshot();
    expect(after.projects).toContainEqual(native);
    expect(after.tasks).toMatchObject([{ id: task.id, projectId: native.id }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([false, true])('groups a synced Git worktree under its registered root until explicitly synced (native project %s)', async native => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-codex-worktree-')));
  const endpoint = 'fixture', main = path.join(root, 'main', 'Town-Client'), checkout = path.join(root, 'side', 'Town-Client');
  const unrelated = path.join(root, 'other', 'Town-Client');
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory: root }));
    network.readTasks = async () => ({ endpoint, tasks: [] });
    network.bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
      list: async () => ({ projects, tasks }), start: vi.fn(), read: vi.fn(), send: vi.fn(), cancel: vi.fn(), close() {} }]);
    return network;
  };
  const projects = [checkout, unrelated].map((directory, index) => ({
    id: native ? `codex_project_checkout_${index}` : codexDirectoryProjectId(directory),
    ...(native && { nativeId: `checkout-${index}` }),
    directory, name: 'Town-Client', createdAt: 1, executor: 'codex',
  }));
  const tasks = projects.map((project, index) => ({ ...rootTask, id: 'agent_codex_thread' + index, nativeId: 'thread' + index,
    executor: 'codex', workdir: project.directory, projectId: project.id }));
  let network = connect();
  const api = (resource: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
  }));
  try {
    for (const directory of [main, path.dirname(checkout), unrelated]) await mkdir(directory, { recursive: true });
    execFileSync('git', ['-C', main, 'init', '-q']);
    execFileSync('git', ['-C', main, '-c', 'user.name=Work', '-c', 'user.email=work@localhost', 'commit', '--allow-empty', '-qm', 'baseline']);
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '--detach', checkout]);
    const parent = await (await api('subagent/projects', 'POST', { directory: main })).json();
    expect((await api('work/imports', 'POST', { projectIds: [], taskIds: tasks.map(task => task.id) })).status).toBe(200);
    const grouped = await network.snapshot();
    expect(grouped.projects.map(row => row.id)).toEqual([parent.id, projects[1].id]);
    expect(grouped.tasks).toMatchObject([{ id: tasks[0].id, projectId: parent.id, workdir: checkout }, { id: tasks[1].id, projectId: projects[1].id }]);
    expect((await api('work/imports', 'PATCH', { add: { projectIds: [projects[0].id], taskIds: [] } })).status).toBe(200);
    expect((await network.snapshot()).tasks[0].projectId).toBe(projects[0].id);
    await api('work/imports', 'PATCH', { remove: { projectIds: [projects[0].id], taskIds: [] } });
    expect((await api('subagent/projects/' + parent.id, 'DELETE')).status).toBe(200);
    network = connect();
    expect((await network.snapshot()).projects.map(row => row.id)).toEqual([projects[1].id]);
    expect((await network.snapshot()).tasks[0]).toMatchObject({ id: tasks[0].id, projectId: undefined, workdir: checkout });
    expect((await api('work/imports', 'PATCH', { add: { projectIds: [projects[0].id], taskIds: [] } })).status).toBe(200);
    expect((await network.snapshot()).tasks[0]).toMatchObject({ id: tasks[0].id, projectId: projects[0].id, workdir: checkout });
    expect((await api('subagent/projects/' + projects[0].id, 'DELETE')).status).toBe(200);
    expect((await (await api('work/imports')).json()).projectIds).toEqual([]);
    expect((await api('work/imports', 'PATCH', { add: { projectIds: [projects[0].id], taskIds: [] } })).status).toBe(200);
    expect((await network.snapshot()).projects).toContainEqual(projects[0]);
    expect(await realpath(main)).toBe(main);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps a task while its native session is running outside Work', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-delete-native-'));
  const endpoint = 'fixture';
  const task: SceneTask = { ...rootTask, id: 'agent_codex_native', nativeId: 'native', executor: 'codex', status: 'running' };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory }));
  network.readTasks = async () => ({ endpoint, tasks: [] });
  const bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: [{ ...task }] }), start: vi.fn(), read: vi.fn(), send: vi.fn(), cancel: vi.fn(), close() {} }]);
  network.bridge = bridge;
  try {
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    const item = await ledger.create(endpoint, { title: '已在 Codex 继续执行', description: '', projectId: '', executor: 'codex',
      stage: 'done', priority: 'none', labels: [], dueDate: '', parentId: '' });
    await ledger.update(endpoint, data => { data.items[0].runIds = [task.id]; });
    const remove = () => network.handle(new Request(`beings://desktop/api/work/items/${item.id}`, {
      method: 'DELETE', headers: { 'X-Being-Endpoint': endpoint },
    }));
    const busy = await remove();
    expect(busy.status).toBe(409);
    expect(await busy.json()).toEqual({ error: '请等派发或执行结束后再删除任务。' });
    expect((await network.snapshot()).items).toMatchObject([{ id: item.id }]);
    task.status = 'done';
    bridge.invalidate();
    expect((await remove()).status).toBe(200);
    const saved = await network.snapshot();
    expect(saved.items).toEqual([]);
    expect(saved.tasks).toMatchObject([{ id: task.id, status: 'done' }]);
  } finally { bridge.close(); await rm(directory, { recursive: true, force: true }); }
});

it('creates independent named projects without granting directory access', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-named-projects-')));
  const endpoint = 'fixture', scene = 'scene-main';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory: root }));
  network.readTasks = async () => ({ endpoint, tasks: [] });
  network.sceneIds = () => [scene];
  network.chooseProject = vi.fn();
  const api = (resource: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
  }));
  try {
    const goal = await (await api('work/goals', 'POST', { title: '保持锻炼', outcome: '', acceptanceCriteria: [], status: 'active' })).json();
    const created = await api('subagent/projects', 'POST', { name: ' 健身 ', goalId: goal.id });
    expect(created.status).toBe(201);
    expect(created.headers.get('content-type')).toBe('application/json');
    const first = await created.json();
    expect(first).toMatchObject({ name: '健身', directory: '', goalId: goal.id });
    const { project: second } = JSON.parse(await network.context('add-project {"name":"读书"}'));
    expect(network.chooseProject).not.toHaveBeenCalled();
    expect(second.id).not.toBe(first.id);
    expect((await network.snapshot()).projects).toEqual([first, second]);
    expect(await api('subagent/projects', 'POST', { name: ' ' }).then(response => response.status)).toBe(400);
    expect((await api('subagent/projects/' + second.id, 'PATCH', { goalId: goal.id })).status).toBe(200);
    expect((await network.snapshot()).projects.map(project => project.goalId)).toEqual([goal.id, goal.id]);
    const item = await (await api('work/items', 'POST', { title: '周三力量训练', projectId: first.id })).json();
    const dispatch = await api(`work/items/${item.id}/dispatch`, 'POST', { scene_id: scene, before: '' });
    expect(dispatch.status).toBe(400);
    expect(await dispatch.json()).toEqual({ error: '请先为任务所在项目关联文件夹。' });
    expect((await api(`work/items/${item.id}`, 'PATCH', { stage: 'done' })).status).toBe(200);
    expect(JSON.parse(await network.context(`directory ${JSON.stringify(root)}`))).toEqual({ allowed: false });
    const folder = path.join(root, 'records');
    const another = path.join(root, 'library');
    await mkdir(folder);
    await mkdir(another);
    const attached = await api('subagent/projects/' + first.id, 'PATCH', { directory: folder });
    expect(attached.status).toBe(200);
    expect(await attached.json()).toMatchObject({ id: first.id, name: '健身', directory: folder, goalId: goal.id });
    expect(JSON.parse(await network.context(`directory ${JSON.stringify(folder)}`))).toEqual({ allowed: true });
    expect((await api('subagent/projects/' + second.id, 'PATCH', { directory: folder })).status).toBe(409);
    const namedFolder = await api('subagent/projects', 'POST', { name: '阅读笔记', directory: another });
    expect(namedFolder.status).toBe(201);
    expect(await namedFolder.json()).toMatchObject({ name: '阅读笔记', directory: another });
    expect((await network.snapshot()).items).toMatchObject([{ id: item.id, projectId: first.id, stage: 'done' }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('applies live computer permissions to new Being deletions while preserving pending consent', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-delete-consent-'));
  const endpoint = 'fixture';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory }));
  let mode: PermissionMode = 'supervised';
  network.permissionMode = () => mode;
  let answer!: (allowed: boolean) => void;
  const confirm = vi.fn(() => new Promise<boolean>(resolve => { answer = resolve; }));
  network.confirmCommand = confirm;
  const create = async (title: string) => JSON.parse(await network.context('create ' + JSON.stringify({ title }))).id;
  const remove = (id: string) => network.context('delete ' + JSON.stringify({ item_id: id }));
  const read = (id: string) => network.handle(new Request(`beings://desktop/api/work/items/${id}`, {
    headers: { 'X-Being-Endpoint': endpoint },
  }));
  try {
    const first = await create('等待审批');
    const second = await create('下一笔操作');
    const pending = remove(first);
    expect(confirm).toHaveBeenCalledWith('删除任务', expect.stringContaining(first), expect.any(AbortSignal), true);

    mode = 'full-access';
    expect(JSON.parse(await remove(second))).toEqual({ id: second });
    expect((await read(second)).status).toBe(404);
    expect((await read(first)).status).toBe(200);
    expect(confirm).toHaveBeenCalledOnce();
    answer(false);
    expect(JSON.parse(await pending)).toEqual({ cancelled: true });
    expect((await read(first)).status).toBe(200);

    confirm.mockResolvedValueOnce(false);
    expect(JSON.parse(await network.context('imports'))).toEqual({ cancelled: true });
    expect(confirm).toHaveBeenLastCalledWith('查看本机可导入的项目和会话', '{}', expect.any(AbortSignal), false);

    mode = 'supervised';
    confirm.mockResolvedValueOnce(true);
    expect(JSON.parse(await remove(first))).toEqual({ id: first });
    expect(confirm).toHaveBeenLastCalledWith('删除任务', expect.stringContaining(first), expect.any(AbortSignal), true);
    expect((await read(first)).status).toBe(404);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('removes goals without deleting projects and lets project deletion keep or remove tasks', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-deletions-')));
  const endpoint = 'fixture';
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory: root }));
    network.readTasks = async () => ({ endpoint, tasks: [] });
    return network;
  };
  let network = connect();
  const api = (resource: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
  }));
  try {
    const fields = { title: '验收目标', outcome: '交付', acceptanceCriteria: ['上线'], status: 'active' };
    const goal = await (await api('work/goals', 'POST', fields)).json();
    const project = await (await api('subagent/projects', 'POST', { directory: root, goalId: goal.id })).json();
    const parent = await (await api('work/items', 'POST', { title: '父任务', projectId: project.id })).json();
    const child = await (await api('work/items', 'POST', { title: '子任务', projectId: project.id, parentId: parent.id })).json();
    const removed = await api('work/goals/' + goal.id, 'DELETE');
    expect(removed.status).toBe(200);
    expect(removed.headers.get('content-type')).toBe('application/json');
    expect(await removed.json()).toEqual({ id: goal.id });
    expect((await api('work/goals/' + goal.id)).status).toBe(404);
    expect((await network.snapshot()).projects[0]).toMatchObject({ id: project.id, goalId: undefined });
    expect((await api('subagent/projects/' + project.id, 'DELETE')).status).toBe(200);
    network = connect();
    const kept = await network.snapshot();
    expect(kept.projects).toEqual([]);
    expect(kept.items).toMatchObject([{ id: parent.id, projectId: '' }, { id: child.id, projectId: '', parentId: parent.id }]);
    expect((await (await api('subagent/projects')).json())).toEqual([]);
    const again = await (await api('subagent/projects', 'POST', { directory: root })).json();
    const doomed = await (await api('work/items', 'POST', { title: '可删除任务', projectId: again.id })).json();
    expect(again.id).not.toBe(project.id);
    const deleted = await api('subagent/projects/' + again.id + '?deleteTasks=true', 'DELETE');
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ id: again.id });
    expect((await api('work/items/' + doomed.id)).status).toBe(404);
    expect((await network.snapshot()).items?.map(item => item.id)).toEqual([parent.id, child.id]);
    expect(await realpath(root)).toBe(root);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('deletes a goal and its projects in one commit after their active tasks finish', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-goal-cascade-')));
  const endpoint = 'fixture';
  const run: SceneTask = { ...rootTask, status: 'running' };
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory: root }));
    network.readTasks = async () => ({ endpoint, tasks: [run] });
    return network;
  };
  let network = connect();
  const api = (resource: string, method = 'GET', body?: object) => network.handle(new Request('beings://desktop/api/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
  }));
  try {
    const fields = { title: '交付目标', outcome: '', acceptanceCriteria: [], status: 'active' };
    const goal = await (await api('work/goals', 'POST', fields)).json();
    const outside = await (await api('work/goals', 'POST', { ...fields, title: '其他目标' })).json();
    const directories = ['linked-one', 'linked-two', 'other'].map(name => path.join(root, name));
    await Promise.all(directories.map(directory => mkdir(directory)));
    const projects = [];
    for (const [index, directory] of directories.entries()) {
      projects.push(await (await api('subagent/projects', 'POST', { directory, goalId: index < 2 ? goal.id : outside.id })).json());
    }
    const items: { id: string }[] = [];
    for (const project of projects) {
      items.push(await (await api('work/items', 'POST', { title: project.name, projectId: project.id })).json());
    }
    const file = path.join(directories[0], 'delivery.md');
    await writeFile(file, '已交付');
    await new WorkItems(path.join(root, 'work-projects', 'items')).update(endpoint, data => {
      data.items[0].runIds = [run.id];
      data.results.push({ id: 'receipt', taskId: run.id, sceneId: run.sceneId, executor: 'internal', status: 'done',
        title: '交付记录', summary: '已归档', workItemId: items[0].id, at: Date.now() });
    });
    network = connect();
    const target = 'work/goals/' + goal.id;
    expect((await api(target + '?deleteProjects=invalid', 'DELETE')).status).toBe(400);
    const busy = await api(target + '?deleteProjects=true', 'DELETE');
    expect(busy.status).toBe(409);
    expect(await busy.json()).toEqual({ error: '请等项目中的任务派发或执行结束后再删除。' });
    const unchanged = await network.snapshot();
    expect(unchanged.goals?.map(row => row.id)).toEqual([goal.id, outside.id]);
    expect(unchanged.projects.map(row => row.id)).toEqual(projects.map(row => row.id));
    expect(unchanged.items?.map(row => row.id)).toEqual(items.map(row => row.id));
    run.status = 'done';
    const deleted = await api(target + '?deleteProjects=true', 'DELETE');
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ id: goal.id });
    network = connect();
    const remaining = await network.snapshot();
    expect(remaining.goals?.map(row => row.id)).toEqual([outside.id]);
    expect(remaining.projects.map(row => row.id)).toEqual([projects[2].id]);
    expect(remaining.items?.map(row => row.id)).toEqual([items[2].id]);
    expect(remaining.tasks.map(row => row.id)).toEqual([run.id]);
    expect(remaining.results?.entries).toMatchObject([{ id: 'receipt', taskId: run.id }]);
    expect(await realpath(file)).toBe(file);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== 'win32')('keeps a Windows project, its native session and existing work under the local registration', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-path-identity-'));
  const directory = await realpath(root);
  const variant = path.toNamespacedPath(directory.toUpperCase());
  const endpoint = 'test-being';
  const projectStore = path.join(directory, 'work-projects');
  const projects = new WorkProjects(projectStore);
  const ledger = new WorkItems(path.join(projectStore, 'items'));
  const imported = { id: 'codex_project_native_0', nativeId: 'native', executor: 'codex', name: 'Native', directory: variant, createdAt: 1 };
  const task = { ...rootTask, id: 'agent_codex_thread', nativeId: 'thread', executor: 'codex', projectId: imported.id, workdir: variant };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [] });
  network.bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [imported], tasks: [task] }), start: async () => 'thread', send: async () => {}, cancel: async () => {},
    read: async () => ({ taskId: task.id, steps: [] }), close() {} }]);
  try {
    expect(await realpath(variant)).toBe(directory);
    const local = await projects.add(endpoint, { directory }, 'goal_saved');
    expect((await projects.add(endpoint, { directory: variant })).id).toBe(local.id);
    await projects.setRules(endpoint, imported, { executor: 'internal', instruction: 'Preserve the local rule' });
    const saved = await ledger.create(endpoint, { projectId: imported.id, title: 'Existing work', description: 'Keep this work', executor: 'codex',
      stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' });
    const response = await network.handle(new Request('beings://desktop/api/work/imports', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint },
      body: JSON.stringify({ projectIds: [imported.id], taskIds: [task.id] }) }));
    expect(response.status).toBe(200);
    const snapshot = await network.snapshot();
    expect(snapshot.projects).toMatchObject([{ id: local.id, directory, goalId: 'goal_saved', rules: { executor: 'internal' } }]);
    expect(snapshot.tasks).toMatchObject([{ id: task.id, projectId: local.id }]);
    expect(snapshot.items).toMatchObject([{ id: saved.id, projectId: local.id, description: saved.description }]);
    expect((await new WorkItems(path.join(projectStore, 'items')).read(endpoint)).items[0].projectId).toBe(local.id);
    expect(snapshot.projects).toEqual((await network.snapshot()).projects);
  } finally { network.bridge.close(); await rm(root, { recursive: true, force: true }); }
});

it('persists only chosen imports per Being, keeps native history independent of discovery, and rejects bad choices', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-imports-'));
  let endpoint = 'one';
  const tasks: SceneTask[] = ['a', 'b'].map(id => ({ ...rootTask, id: `agent_codex_${id}`, nativeId: id, executor: 'codex', projectId: 'native-project', workdir: '/native' }));
  const list = vi.fn(async () => ({ projects: [{ id: 'native-project', name: 'Native', directory: '/native', createdAt: 1, executor: 'codex' }], tasks }));
  const read = vi.fn(async (id: string) => ({ taskId: `agent_codex_${id}`, steps: [], records: ['not needed by renderer'] }));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  network.bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }), list, read, start: async () => 'a', send: async () => {}, cancel: async () => {}, close: () => {} }]);
  network.readTasks = async () => ({ endpoint, tasks: [rootTask] });
  const request = (resource: string, body?: unknown) => network.handle(new Request(`beings://desktop/api/${resource}`, { method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  try {
    expect((await network.snapshot()).tasks).toEqual([{ ...rootTask, projectId: undefined }]);
    expect((await (await request('work/imports')).json()).tasks).toHaveLength(2);
    expect((await request('work/imports', { projectIds: ['native-project'], taskIds: ['agent_codex_a'] })).status).toBe(200);
    expect((await network.snapshot()).tasks.map(task => task.id)).toEqual(['sub_root', 'agent_codex_a']);
    expect(list).toHaveBeenLastCalledWith(new Set(['a']));
    const calls = list.mock.calls.length;
    network.bridge.invalidate();
    const response = await request('subagent/tasks/agent_codex_a');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ taskId: 'agent_codex_a', steps: [] });
    expect(list).toHaveBeenCalledTimes(calls);
    // Opening an imported conversation should also work while another request discovers project aliases.
    let finishCatalog!: () => void;
    const pendingCatalog = new Promise<void>(resolve => { finishCatalog = resolve; });
    const discover = vi.fn(async () => { await pendingCatalog; return { projects: [], tasks }; });
    list.mockImplementationOnce(discover);
    const saving = network.handle(new Request('beings://desktop/api/work/imports', {
      method: 'PATCH', headers: { 'X-Being-Endpoint': endpoint },
      body: JSON.stringify({ remove: { projectIds: [codexDirectoryProjectId('/native'), 'native-project'], taskIds: [] } }),
    }));
    await vi.waitFor(() => expect(discover).toHaveBeenCalledOnce());
    const reselect = request('work/imports', { projectIds: ['native-project'], taskIds: ['agent_codex_a'] });
    try {
      read.mockClear();
      const history = request('subagent/tasks/agent_codex_a');
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith('a'));
      expect((await history).status).toBe(200);
    } finally { finishCatalog(); await Promise.all([saving, reselect]); }
    expect((await request('subagent/tasks/agent_codex_b')).status).toBe(404);
    expect((await request('work/imports', { projectIds: [], taskIds: [42] })).status).toBe(400);
    const restored = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    restored.bridge = network.bridge;
    restored.bridge.invalidate();
    restored.readTasks = network.readTasks;
    const catalog = await restored.handle(new Request('beings://desktop/api/work/imports', { headers: { 'X-Being-Endpoint': endpoint } }));
    expect(await catalog.json()).toMatchObject({ projectIds: ['native-project'], taskIds: ['agent_codex_a'] });
    expect((await restored.snapshot()).tasks.map(task => [task.id, task.projectId])).toEqual([['sub_root', undefined], ['agent_codex_a', 'native-project']]);
    network.confirmCommand = vi.fn(async () => true);
    await Promise.all([
      network.context('change-imports ' + JSON.stringify({ add: { projectIds: [], taskIds: ['agent_codex_b'] } })),
      network.context('change-imports ' + JSON.stringify({ remove: { projectIds: ['native-project'], taskIds: [] } })),
    ]);
    const saved = await (await request('work/imports')).json();
    expect(saved.projectIds).toEqual([]);
    expect(saved.taskIds).toEqual(['agent_codex_a', 'agent_codex_b']);
    endpoint = 'two';
    expect((await network.snapshot()).tasks.map(task => task.id)).toEqual(['sub_root']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('shows cached histories immediately, deduplicates opening requests, and fetches only new follow-ups', async () => {
  const work = new WorkModel(); work.configure('one');
  work.snapshot = { endpoint: 'one', tasks: [rootTask] };
  let finish!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', fetcher);
  work.select(rootTask.id);
  const pending = work.loadDetails();
  expect(fetcher).toHaveBeenCalledTimes(1);
  finish(Response.json({ taskId: rootTask.id, steps: [{ at: 1, kind: 'message', output: 'Cached response' }] }));
  await pending;
  const cached = work.details[0];
  work.select(''); work.select(rootTask.id);
  expect(work.details[0]).toBe(cached);
  expect(work.detailLoading).toBe(false);
  await work.loadDetails();
  expect(fetcher).toHaveBeenCalledTimes(1);
  work.snapshot = { endpoint: 'one', tasks: [rootTask, childTask] };
  const followup = work.loadDetails();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.at(-1)?.[0]).toBe('beings://desktop/api/subagent/tasks/sub_child');
  finish(Response.json({ taskId: childTask.id, steps: [] })); await followup;
  expect(work.details[0]).toBe(cached);
  expect(work.details).toHaveLength(2);
});

it('rereads history on manual refresh while an older read is pending', async () => {
  const work = new WorkModel(); work.configure('one');
  work.snapshot = { endpoint: 'one', tasks: [rootTask] };
  const pending: ((response: Response) => void)[] = [];
  const fetcher = vi.fn<typeof fetch>(() => new Promise(resolve => pending.push(resolve)));
  vi.stubGlobal('fetch', fetcher);
  work.select(rootTask.id);
  const olderRead = work.loadDetails();
  const refreshedRead = work.loadDetails(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][1]?.headers).toMatchObject({ 'Cache-Control': 'no-cache' });
  const latest = { taskId: rootTask.id, steps: [{ kind: 'message', at: 1, output: 'Latest reply' }] };
  pending[1](Response.json(latest));
  await refreshedRead;
  pending[0](Response.json({ taskId: rootTask.id, steps: [] }));
  await olderRead;
  work.select(''); work.select(rootTask.id);
  expect(work.details).toEqual([latest]);
});

it('ignores delayed history and import responses when switching Being', async () => {
  const work = new WorkModel(); work.configure('one'); work.snapshot = { endpoint: 'one', tasks: [rootTask] };
  const pending: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => pending.push(resolve))));
  work.select(rootTask.id);
  const details = work.loadDetails();
  const imports = work.openImports();
  work.configure('two');
  pending[0](Response.json({ taskId: rootTask.id, steps: [] }));
  pending[1](Response.json({ projectIds: [], taskIds: [], projects: [], tasks: [], agents: [] }));
  await Promise.all([details, imports]);
  expect(work.details).toEqual([]);
  expect(work.importCatalog).toBeUndefined();
  expect(work.importing).toBe(false);
});

it('does not reuse an in-flight running history after its task completes', async () => {
  const work = new WorkModel(); work.configure('one');
  work.snapshot = { endpoint: 'one', tasks: [{ ...rootTask, status: 'running' }] };
  const pending: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => pending.push(resolve))));
  work.select(rootTask.id);
  work.snapshot = { endpoint: 'one', tasks: [rootTask] };
  const complete = work.loadDetails();
  expect(pending).toHaveLength(2);
  pending[0](Response.json({ taskId: rootTask.id, steps: [] }));
  pending[1](Response.json({ taskId: rootTask.id, steps: [{ at: 2, kind: 'message', output: 'Complete' }] }));
  await complete;
  expect(work.details[0].steps[0].output).toBe('Complete');
});

it('groups only related follow-ups, preserving unrelated tasks in the same runtime session', () => {
  const groups = workThreads([childTask, rootTask, { ...rootTask, id: 'sub_other', createdAt: 2 }]);
  expect(groups.map(group => group.tasks.map(task => task.id))).toEqual([['sub_root', 'sub_child'], ['sub_other']]);
});

it('lists chat dispatches under unassigned once using the latest turn, while respecting Work ownership and visibility', () => {
  const work = new WorkModel();
  const root = { ...rootTask, status: 'failed' as const };
  const copy = (id: string) => ({ ...root, id });
  const tasks = [childTask, root, copy('sub_hidden'), copy('sub_removed'), copy('sub_owned'),
    { ...copy('sub_starting'), session: 'work-5df29495-b934-416e-93f6-59fd86a0cd04' },
    { ...copy('agent_codex_native'), executor: 'codex', sceneId: '', projectId: 'project' }];
  work.snapshot = { endpoint: 'one', tasks, hiddenProjectSessionIds: ['sub_hidden'], removedItemRunIds: ['sub_removed'] };
  const [direct] = workTaskList(work.snapshot, work.threads).filter(row => row.id === root.id);
  expect(direct).toMatchObject({ id: root.id, title: 'Original work', stage: 'done', projectId: '', runIds: [root.id] });
  const owned = { ...direct, id: 'work_owned', projectId: 'project', runIds: ['sub_owned'] };
  work.snapshot = { ...work.snapshot, items: [owned] };
  expect(workTaskList(work.snapshot, work.threads).map(row => row.id)).toEqual([owned.id, root.id]);
  expect(workTaskList(work.snapshot, work.threads, true)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'agent_codex_native', executor: 'codex', projectId: 'project', stage: 'blocked' }),
  ]));
  vi.spyOn(work, 'loadDetails').mockResolvedValue();
  work.select(root.id);
  expect(work.projectId).toBe('unassigned');
  expect(work.selected?.tasks.map(task => task.id)).toEqual([root.id, childTask.id]);
  work.select('sub_owned');
  expect(work.itemId).toBe(owned.id);
});

it('retains a failed follow-up draft and ignores old connection responses', async () => {
  const work = new WorkModel();
  work.configure('one'); work.snapshot = { endpoint: 'one', tasks: [rootTask] }; work.selectedId = rootTask.id; work.drafts[rootTask.id] = 'Keep this draft';
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('denied', { status: 409 })));
  await expect(work.send()).rejects.toThrow('409');
  expect(work.drafts[rootTask.id]).toBe('Keep this draft');
  expect(work.error).toBe('');
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { finish = resolve; })));
  const pending = work.refresh();
  work.configure('two');
  finish(Response.json({ endpoint: 'one', tasks: [rootTask] }));
  await pending;
  expect(work.snapshot).toBeUndefined();
  expect(work.drafts).toEqual({});
});

it('relays real HTTP path, message, status and error body without exposing the Portal capability', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-network-'));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 123, nonce: 'launch' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 123, nonce: 'launch', port: 39001, token: 'secret' }));
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(new Response('raw upstream conflict', { status: 409, headers: { 'Content-Type': 'text/plain' } }));
    let endpoint = 'one';
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 123, endpoint }), upstream);
    network.readTasks = async () => ({ endpoint, tasks: [rootTask, childTask] });
    network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({
      taskId,
      records: [{ native: 'private record' }],
      steps: [{ at: 1, kind: 'message', output: `${taskId} result`,
        attachments: [{ type: 'image', name: 'shot.png', src: 'data:image/png;base64,fixture' }] }],
    }));
    const request = (target = rootTask.id, selectedEndpoint = endpoint, origin = 'beings://desktop') => new Request(`beings://desktop/api/subagent/tasks/${target}/messages`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Being-Endpoint': selectedEndpoint }, body: JSON.stringify({ message: 'Continue this work' }),
    });
    const response = await network.handle(request());
    expect(response.status).toBe(409); expect(response.headers.get('Content-Type')).toBe('text/plain');
    expect(await response.text()).toBe('raw upstream conflict');
    expect(upstream).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:39001/api/subagent/tasks/sub_root/messages', expect.objectContaining({ method: 'POST', body: '{"message":"Continue this work"}', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret' } }));
    expect((await network.handle(request('sub_foreign'))).status).toBe(404);
    expect((await network.handle(request(rootTask.id, endpoint, 'https://foreign.invalid'))).status).toBe(403);
    endpoint = 'two';
    expect((await network.handle(request(rootTask.id, 'one'))).status).toBe(409);
    expect(upstream).toHaveBeenCalledTimes(1);
    if (process.platform === 'win32') {
      const resumeRequest = () => new Request(request(), {
        body: JSON.stringify({ message: '继续', resume_window: true }),
      });
      await network.handle(resumeRequest());
      expect(upstream).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ body: '{"message":"继续"}' }));
      await network.handle(resumeRequest(), undefined, true);
      expect(upstream).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ body: '{"message":"继续","resume_window":true}' }));
      network.readTasks = async () => ({ endpoint, tasks: [{ ...rootTask, status: 'failed' }, childTask] });
      const retryRequest = () => new Request(request().url.replace(/messages$/, 'retry'), {
        method: 'POST', headers: request().headers, body: JSON.stringify({ resume_window: true }),
      });
      await network.handle(retryRequest());
      expect(upstream).toHaveBeenLastCalledWith(expect.stringMatching(/\/retry$/), expect.objectContaining({ body: '{}' }));
      await network.handle(retryRequest(), undefined, true);
      expect(upstream).toHaveBeenLastCalledWith(expect.stringMatching(/\/retry$/), expect.objectContaining({ body: '{"resume_window":true}' }));
    }
    const context = JSON.parse(await network.context(childTask.id, undefined, rootTask.sceneId));
    expect(context.conversation.map((turn: { taskId: string }) => turn.taskId)).toEqual([rootTask.id, childTask.id]);
    expect(context.conversation[1].request).toBe('Follow up');
    expect(context.conversation[0]).not.toHaveProperty('records');
    expect(context.conversation[0].steps[0].attachments).toEqual([{ type: 'image', name: 'shot.png' }]);
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 122, nonce: 'old', port: 39001, token: 'secret' }));
    expect((await network.handle(request())).status).toBe(503);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('offers window recovery only for a failed guarded Windows task awaiting confirmation', () => {
  const row = { created_ms: 1, task_id: 'sub_arco', status: 'failed', arco_ui_task: true, error: '窗口已变化\nunconfirmed_foreground' };
  const rows = publicSceneTasks({ tasks: [row, { ...row, arco_window: { root: 42, pid: 12, process_started: 123 } }, { ...row, arco_ui_task: false }, { ...row, error: 'HTTP 413' }] }, new Set());
  expect(rows.map(task => task.windowRecovery)).toEqual(process.platform === 'win32' ? ['new-run', 'resume', undefined, undefined] : Array(4).fill(undefined));
});

it('offers the newest resumable run of a work item to the chat task preview', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-preview-recovery-'));
  const endpoint = 'one';
  const upstream = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ task_id: 'sub_new' }));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 123 }), upstream);
  const failed: SceneTask = { ...rootTask, status: 'failed', windowRecovery: 'resume' };
  const resumed: SceneTask = { ...childTask, status: 'failed', windowRecovery: 'resume' };
  network.readTasks = async () => ({ endpoint, tasks: [resumed, failed] });
  try {
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    const item = await ledger.create(endpoint, { title: 'Arco test', description: '', projectId: '', executor: 'internal', stage: 'blocked', priority: 'none', labels: [], dueDate: '', parentId: '' });
    await ledger.update(endpoint, data => {
      const row = data.items.find(entry => entry.id === item.id)!;
      row.runIds.push(rootTask.id);
      row.sourceSceneId = 'scene-main';
    });
    const preview = async () => {
      const response = await network.handle(new Request('beings://desktop/api/work/progress', { headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': 'scene-main' } }));
      expect(response.status, await response.clone().text()).toBe(200);
      return (await response.json()).targets.find((target: { id: string }) => target.id === item.id);
    };
    expect((await preview()).windowRecovery).toBe(childTask.id);
    const submit = (scene: string) => network.handle(new Request(
      'beings://desktop/api/subagent/tasks/' + childTask.id + '/messages?recoveryItem=' + item.id, {
        method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': scene, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: '继续' }),
      }), undefined, true);
    Object.assign(resumed, { sceneId: 'scene-other' });
    expect((await preview()).windowRecovery).toBeUndefined();
    expect((await submit('scene-main')).status).toBe(409);
    Object.assign(resumed, { sceneId: 'scene-main' });
    if (process.platform === 'win32') {
      await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 123, nonce: 'launch' }));
      await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 123, nonce: 'launch', port: 39001, token: 'test' }));
      expect((await submit('scene-main')).ok).toBe(true);
      expect(upstream).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/sub_child/messages'),
        expect.objectContaining({ body: '{"message":"继续","resume_window":true}' }));
      expect((await preview()).windowRecovery).toBeUndefined();
      expect((await submit('scene-main')).status).toBe(409);
      expect(upstream).toHaveBeenCalledTimes(1);
    }
    Object.assign(resumed, { status: 'running', windowRecovery: undefined });
    expect((await preview()).windowRecovery).toBeUndefined();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('preserves newer typing while a previous message is being submitted', async () => {
  const work = new WorkModel();
  work.configure('one'); work.snapshot = { endpoint: 'one', tasks: [rootTask] }; work.selectedId = rootTask.id; work.drafts[rootTask.id] = 'Original message';
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn((_url, init) => init.method === 'POST' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(Response.json({ endpoint: 'one', tasks: [] }))));
  const pending = work.send();
  work.drafts[rootTask.id] = 'New text typed while sending';
  finish(Response.json({ task_id: 'sub_new' }));
  await pending;
  expect(work.drafts[rootTask.id]).toBe('New text typed while sending');
});

it('persists projects per Being and assigns work to the closest actual directory', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-projects-')));
  try {
    const projectDirectory = path.join(root, 'product');
    await mkdir(path.join(projectDirectory, 'client'), { recursive: true });
    await mkdir(path.join(root, 'product-other'));
    const projects = new WorkProjects(path.join(root, 'records'));
    const project = await projects.add('one', { directory: projectDirectory });
    expect(await projects.add('one', { directory: projectDirectory })).toEqual(project);
    const nested = await projects.add('one', { directory: path.join(projectDirectory, 'client') });
    expect(await new WorkProjects(path.join(root, 'records')).list('one')).toEqual([project, nested]);
    expect(await projects.list('two')).toEqual([]);
    expect(directoryProject([project, nested], path.join(projectDirectory, 'client', 'src'))?.id).toBe(nested.id);
    expect(directoryProject([project], path.join(root, 'product-other'))).toBeUndefined();
    const imported = { id: 'codex_project_native_0', nativeId: 'native', executor: 'codex', name: 'Native project', directory: path.join(root, 'product-other'), createdAt: 1 };
    const linked = await projects.setGoal('one', imported, 'goal_one');
    expect(await new WorkProjects(path.join(root, 'records')).list('one')).toContainEqual({ ...imported, goalId: 'goal_one' });
    expect(await projects.registered('one')).toEqual([project, nested]);
    await expect(projects.setGoal('one', imported, 'goal_two')).rejects.toMatchObject({ status: 409 });
    const registered = await projects.add('one', { directory: imported.directory });
    expect(registered).toMatchObject({ id: linked.id, goalId: linked.goalId });
    expect(await projects.registered('one')).toEqual([project, nested, registered]);
    await writeFile(path.join(root, 'file.txt'), 'not a directory');
    await expect(projects.add('one', { directory: path.join(root, 'file.txt') })).rejects.toThrow('文件夹');
    await expect(projects.add('one', { directory: 'relative/path' })).rejects.toThrow('项目目录');
    const tasks = publicSceneTasks({ tasks: [{ task_id: 'sub_project', scene_id: 'main', status: 'done', created_ms: 1, workdir: projectDirectory }] }, new Set(['main']));
    expect(tasks[0].workdir).toBe(projectDirectory);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('exposes project creation and context through real resources and authorizes only registered directories', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-project-network-')));
  try {
    const projectDirectory = path.join(directory, 'project');
    const externalDirectory = path.join(directory, 'other');
    await mkdir(projectDirectory); await mkdir(externalDirectory);
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: 'one' }));
    network.readTasks = async () => ({ endpoint: 'one', tasks: [{ ...rootTask, workdir: projectDirectory }, { ...rootTask, id: 'sub_other', workdir: externalDirectory }] });
    const create = await network.handle(new Request('beings://desktop/api/subagent/projects', { method: 'POST', headers: { 'X-Being-Endpoint': 'one', 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: projectDirectory }) }));
    expect(create.status).toBe(201);
    const project = await create.json();
    const snapshot = await (await network.handle(new Request('beings://desktop/api/subagent/tasks', { headers: { 'X-Being-Endpoint': 'one' } }))).json();
    expect(snapshot.projects).toEqual([project]);
    network.confirmCommand = vi.fn().mockResolvedValue(false);
    expect(JSON.parse(await network.context(`add-project ${JSON.stringify({ directory: projectDirectory })}`))).toEqual({ cancelled: true });
    network.permissionMode = () => 'full-access';
    expect(JSON.parse(await network.context(`add-project ${JSON.stringify({ directory: projectDirectory })}`)).project).toEqual(project);
    expect(JSON.parse(await network.context(`add-project ${JSON.stringify({ directory: externalDirectory })}`))).toEqual({ cancelled: true });
    network.chooseProject = vi.fn().mockResolvedValue(null);
    const aborted = new AbortController(); aborted.abort();
    await expect(network.context('add-project', aborted.signal)).rejects.toThrow('取消');
    expect(network.chooseProject).not.toHaveBeenCalled();
    expect(snapshot.tasks.map((task: SceneTask) => task.projectId)).toEqual([project.id, undefined]);
    expect(JSON.parse(await network.context('projects')).projects).toEqual([project]);
    await expect(network.context('link-task {"item_id":"work_example"}')).rejects.toThrow('请用 @work help');
    await expect(network.context('results work_example 2>&1 | head')).rejects.toThrow('单独执行一条 @work 命令');
    expect(JSON.parse(await network.context(`project ${project.id}`, undefined, rootTask.sceneId)).tasks.map((task: SceneTask) => task.id)).toEqual([rootTask.id]);
    expect(JSON.parse(await network.context(`directory ${JSON.stringify(projectDirectory)}`))).toEqual({ allowed: true });
    expect(JSON.parse(await network.context(`directory ${JSON.stringify(externalDirectory)}`))).toEqual({ allowed: false });
    if (process.platform !== 'win32') {
      await symlink(externalDirectory, path.join(projectDirectory, 'outside'));
      expect(JSON.parse(await network.context(`directory ${JSON.stringify(path.join(projectDirectory, 'outside'))}`))).toEqual({ allowed: false });
    }
    const invalid = await network.handle(new Request('beings://desktop/api/subagent/projects', { method: 'POST', headers: { 'X-Being-Endpoint': 'one', 'Content-Type': 'application/json' }, body: '{"directory":"relative"}' }));
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toContain('项目目录');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('returns a completed task delivery in an ongoing project after it leaves the recent results page', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-project-results-')));
  const endpoint = 'fixture';
  const store = path.join(directory, 'work-projects');
  const ledger = new WorkItems(path.join(store, 'items'));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [rootTask] });
  try {
    const project = await new WorkProjects(store).add(endpoint, { directory }, 'goal_linked');
    const item = await ledger.create(endpoint, { projectId: project.id, title: 'Delivered work', description: '', executor: 'internal',
      stage: 'done', priority: 'none', labels: [], dueDate: '', parentId: '' });
    await ledger.update(endpoint, data => {
      const saved = data.items[0];
      saved.acceptedResultId = 'accepted';
      saved.planHistory = [1, 2].map(version => ({ version, at: version, source: 'user', title: item.title, description: '',
        acceptanceCriteria: [version === 1 ? 'Original criterion' : 'Updated criterion'] }));
      const review = { index: 0, verdict: 'pass' as const, evidence: 'Verified against the archived file' };
      saved.executions = [{ resultId: 'accepted', taskId: rootTask.id, executor: 'internal', at: 1, status: 'done',
        planVersion: 1, deliveryVersion: 1, reviews: [review] }];
      const receipt = { taskId: rootTask.id, sceneId: rootTask.sceneId, executor: 'internal', status: 'done' as const,
        title: item.title, workItemId: item.id };
      data.results.push({ ...receipt, id: 'accepted', summary: 'Accepted result', at: 1 },
        ...Array.from({ length: 50 }, (_, index) => ({ ...receipt, id: 'recent-' + index, summary: 'Newer result', at: index + 2 })));
    });
    const pending = await ledger.create(endpoint, { projectId: project.id, title: 'Pending work', description: '', executor: 'internal',
      stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' });
    const response = await network.handle(new Request('beings://desktop/api/subagent/tasks', { headers: { 'X-Being-Endpoint': endpoint } }));
    expect(response.status).toBe(200);
    const snapshot = await response.json();
    expect(snapshot.results.entries).toHaveLength(50);
    expect(snapshot.goalTaskDeliveries[pending.id]).toBeUndefined();
    expect(snapshot.goalTaskDeliveries[item.id]).toEqual({
      summary: 'Accepted result', files: [], artifacts: [],
      acceptance: { accepted: true, deliveryVersion: 1, checks: [
        { criterion: 'Original criterion', review: { index: 0, verdict: 'pass', evidence: 'Verified against the archived file' } },
      ] },
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('scopes threads by project and resets project selection when switching Being', () => {
  const work = new WorkModel();
  work.configure('one');
  work.snapshot = { endpoint: 'one', projects: [{ id: 'proj_one', name: 'One', directory: '/one', createdAt: 1 }], tasks: [{ ...rootTask, projectId: 'proj_one' }, { ...childTask, projectId: 'proj_one' }, { ...rootTask, id: 'sub_other' }] };
  work.selectProject('proj_one');
  expect(work.projectThreads.map(thread => thread.id)).toEqual([rootTask.id]);
  work.selectProject('unassigned');
  expect(work.projectThreads.map(thread => thread.id)).toEqual(['sub_other']);
  vi.spyOn(work, 'loadDetails').mockResolvedValue();
  work.select(childTask.id);
  expect(work.projectId).toBe('proj_one');
  expect(work.selected?.tasks.map(task => task.id)).toEqual([rootTask.id, childTask.id]);
  work.startNew();
  expect(work.newProjectId).toBe('proj_one');
  work.select('sub_other');
  expect(work.projectId).toBe('unassigned');
  work.configure('two');
  expect(work.projectId).toBe('');
  expect(work.projects).toEqual([]);
});

it('starts independent work with the selected project directory and preserves the exact upstream payload', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-create-')));
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 123, nonce: 'launch' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 123, nonce: 'launch', port: 39001, token: 'secret' }));
    const upstream = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ task_id: 'sub_new', status: 'running' }));
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: 'one', pid: 123 }), upstream);
    network.readTasks = async () => ({ endpoint: 'one', tasks: [] });
    network.sceneIds = () => ['main'];
    network.chooseProject = async () => directory;
    const { project } = JSON.parse(await network.context('add-project'));
    const body = { brief: 'New independent task', workdir: directory, scene_id: 'main' };
    const request = (input = body) => new Request('beings://desktop/api/subagent/tasks', { method: 'POST', headers: { 'X-Being-Endpoint': 'one', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const response = await network.handle(request());
    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledWith('http://127.0.0.1:39001/api/subagent/tasks', expect.objectContaining({ body: JSON.stringify(body), method: 'POST' }));
    upstream.mockResolvedValueOnce(Response.json({ task_id: 'sub_strict', status: 'running' }));
    const strictStart = { ...body, executor: 'internal', stop_on_error: true };
    expect(JSON.parse(await network.context('start ' + JSON.stringify(strictStart), undefined, 'main')).task_id).toBe('sub_strict');
    expect(upstream).toHaveBeenLastCalledWith('http://127.0.0.1:39001/api/subagent/tasks', expect.objectContaining({
      body: JSON.stringify({ ...body, stop_on_error: true }),
    }));
    for (const invalid of [{ ...strictStart, stop_on_error: 'true' }, { ...strictStart, executor: 'codex' }]) {
      await expect(network.context('start ' + JSON.stringify(invalid), undefined, 'main')).rejects.toThrow(/stop_on_error/);
    }
    expect((await network.handle(request({ ...body, scene_id: 'other' }))).status).toBe(400);
    const work = new WorkModel(); work.configure('one');
    work.snapshot = { endpoint: 'one', tasks: [], projects: [project], subagentReady: true };
    work.startNew(); work.newDraft = body.brief;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => init.method === 'POST' ? Response.json({ task_id: 'sub_new' }) : String(url).endsWith('/sub_new') ? Response.json({ taskId: 'sub_new', steps: [] }) : Response.json({ endpoint: 'one', projects: [project], tasks: [{ ...rootTask, id: 'sub_new', projectId: project.id }], subagentReady: true })));
    await work.createTask('main');
    expect(fetch).toHaveBeenCalledWith('beings://desktop/api/subagent/tasks', expect.objectContaining({ body: JSON.stringify(body) }));
    expect(work.selected?.id).toBe('sub_new');
    expect(work.creating).toBe(false);
    expect(work.newDraft).toBe('');
  } finally { await rm(directory, { recursive: true, force: true }); }
});


it('reads every follow-up and paginates immutable full tool records without losing content', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-context-'));
  let endpoint = 'one';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  const tasks = Array.from({ length: 9 }, (_, i) => ({ ...rootTask, id: `sub_${i}`, parentTaskId: i ? `sub_${i - 1}` : undefined, createdAt: i, userMessage: `request ${i}` }));
  const long = '头🙂\n'.repeat(10000) + 'COMPLETE_END';
  network.readTasks = async () => ({ endpoint, tasks });
  network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ at: 1, kind: 'tool', input: 'write data' }, { at: 2, kind: 'tool-result', output: taskId === 'sub_0' ? long : 'ok' }] }));
  try {
    let page = JSON.parse(await network.context('sub_0', undefined, rootTask.sceneId));
    const firstNext = page.next;
    let text = page.content;
    // Later pages must read the same snapshot, even if a native agent advances.
    network.readDetails = async () => { throw new Error('must not refetch'); };
    while (page.next) { page = JSON.parse(await network.context(page.next.slice('@work '.length), undefined, rootTask.sceneId)); text += page.content; }
    const result = JSON.parse(text);
    expect(result.tasks).toHaveLength(9);
    expect(result.conversation[0].steps[1].output).toBe(long);
    expect(result.conversation[8].request).toBe('request 8');
    endpoint = 'two';
    await expect(network.context(firstNext.slice('@work '.length), undefined, rootTask.sceneId)).rejects.toThrow('过期');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
