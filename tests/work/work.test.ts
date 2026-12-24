import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, realpath, rename, writeFile, rm, symlink, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkNetwork as DesktopWorkNetwork } from '../../desktop/main/work/network';
class WorkNetwork extends DesktopWorkNetwork {
 override confirmCommand:DesktopWorkNetwork['confirmCommand']=async()=>true;
}
import { WorkProjects } from '../../desktop/main/work/projects';
import { codexDirectoryProjectId, directoryProject } from '../../desktop/main/agent-bridge/project-identity';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { WorkItems } from '../../desktop/main/work/items';
import { publicSceneTasks } from '../../desktop/main/subagent/tasks';
import { initializeLocale, locale } from '../../desktop/shared/i18n';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { workTaskList, workThreads } from '../../desktop/shared/work/view';
import type { PermissionMode } from '../../desktop/shared/security';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import { workCompletion, type WorkStage } from '../../desktop/shared/work/domain';

const rootTask: SceneTask = { id: 'sub_root', sceneId: 'scene-main', createdAt: 1, status: 'done', brief: 'Original work', session: 'default' };
const childTask: SceneTask = { ...rootTask, id: 'sub_child', parentTaskId: 'sub_root', userMessage: 'Follow up', createdAt: 3 };
afterEach(() => vi.unstubAllGlobals());

it('runs independent tasks in separate persistent directories and starts standalone internal sessions', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-default-directory-')));
  let workspace = path.join(directory, '我的工作区');
  await mkdir(workspace);
  let endpoint = 'first-being';
  const scene = 'scene-main';
  const tasks: SceneTask[] = [];
  const posts: { brief: string; workdir: string }[] = [];
  const dispatchKeys: string[] = [];
  const open = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, workspace, endpoint, pid: 7 }), async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      posts.push(body);
      const key = new Headers(init?.headers).get('X-Work-Launch')!;
      dispatchKeys.push(key);
      expect(JSON.parse(await network.context('directory ' + JSON.stringify(body.workdir))).allowed).toBe(true);
      const id = 'sub_fixture_' + posts.length;
      await writeFile(path.join(body.workdir, 'result.txt'), body.brief);
      tasks.push({ id, sceneId: scene, createdAt: Date.now(), status: 'running', workdir: body.workdir, session: 'work-' + key });
      return Response.json({ task_id: id }, { status: 201 });
    });
    network.readTasks = async () => ({ endpoint, tasks: endpoint === 'first-being' ? tasks : [], subagentReady: true });
    network.sceneIds = () => [scene];
    return network;
  };
  const post = (network: WorkNetwork, resource: string, body: object) => network.handle(new Request('beings://desktop/api/' + resource, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint }, body: JSON.stringify(body),
  }));
  try {
    await Promise.all(['.portal-ready.json', '.portal-work.json'].map(file => writeFile(path.join(directory, file),
      JSON.stringify({ pid: 7, nonce: 'fixture', port: 9000, token: 'fixture' }))));
    const work = open();
    const project = await (await post(work, 'subagent/projects', { name: 'No folder' })).json();
    const independent = await (await post(work, 'work/items', { title: 'Independent' })).json();
    const grouped = await (await post(work, 'work/items', { title: 'Grouped', projectId: project.id })).json();
    const wrongRoute = await post(work, 'work/items/' + independent.id + '/results?view=summary', { scene_id: scene });
    expect(wrongRoute.status).toBe(405);
    expect(posts).toHaveLength(0);
    await expect(stat(path.join(directory, 'work-projects', 'execution'))).rejects.toMatchObject({ code: 'ENOENT' });

    const dispatch = await post(work, 'work/items/' + independent.id + '/dispatch', { scene_id: scene, before: '' });
    expect(dispatch.status, await dispatch.clone().text()).toBe(201);
    const { id: dispatchId } = await dispatch.json();
    const start = (network: WorkNetwork, itemId: string, request: object) => post(network, 'work/items/' + itemId + '/runs',
      { executor: 'internal', scene_id: scene, ...request });
    const incoming = vi.spyOn(work, 'handle');
    const results = await Promise.all([start(work, independent.id, { dispatch_id: dispatchId }), start(work, grouped.id, { request_id: 'initial' })]);
    for (const result of results) expect(result.status, await result.text()).toBe(201);
    expect(incoming).toHaveBeenCalledTimes(2);
    expect(new Set(posts.map(row => row.workdir)).size).toBe(2);
    for (const row of posts) {
      expect(path.dirname(path.dirname(row.workdir))).toBe(path.join(workspace, 'Work'));
      expect(await readFile(path.join(row.workdir, 'result.txt'), 'utf8')).toBe(row.brief);
    }
    await expect(stat(path.join(directory, 'work-projects', 'execution'))).rejects.toMatchObject({ code: 'ENOENT' });

    const restarted = open();
    const replay = await start(restarted, independent.id, { dispatch_id: dispatchId });
    expect(replay.status).toBe(200);
    expect(dispatchKeys).toHaveLength(2);
    const snapshot = await restarted.snapshot();
    expect(snapshot.projects).toMatchObject([{ id: project.id, directory: '' }]);
    expect(snapshot.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: independent.id, projectId: '', runIds: expect.arrayContaining([expect.any(String)]) }),
      expect.objectContaining({ id: grouped.id, projectId: project.id, runIds: expect.arrayContaining([expect.any(String)]) }),
    ]));

    const session = await post(restarted, 'subagent/tasks', { brief: 'Standalone', scene_id: scene });
    expect(session.status, await session.text()).toBe(201);
    expect(new Set(posts.map(row => row.workdir)).size).toBe(3);
    // A completed task outlives the executor catalog and a change of default folder.
    const firstRun = tasks.find(task => task.workdir?.endsWith(independent.id))!;
    Object.assign(firstRun, { status: 'done', endedAt: Date.now() });
    restarted.readDetails = async () => [{ taskId: firstRun.id, steps: [{ kind: 'message', at: Date.now(), output: 'result.txt' }] }];
    await restarted.collectResults();
    tasks.splice(tasks.indexOf(firstRun), 1);
    await expect(restarted.pauseForWorkspaceChange()).rejects.toThrow('正在运行');
    const lastRun = tasks.find(task=>task.workdir?.endsWith(grouped.id))!;
    Object.assign(lastRun, {status:'done',endedAt:Date.now()});
    restarted.readDetails = async () => [{ taskId:lastRun.id,steps:[{ kind:'message',at:Date.now(),output:'result.txt' }] }];
    for (const task of tasks) task.status = 'done';
    const resume = await restarted.pauseForWorkspaceChange();
    expect((await post(restarted, 'subagent/tasks', {brief:'paused', scene_id:scene})).status).toBe(409);
    const source = workspace;
    workspace = path.join(directory,'migrated');
    await mkdir(workspace);
    await (await import('../../desktop/main/portal/workspace')).copyWorkspace(source, workspace);
    // A partially restored destination must not commit only the directories that survived.
    const copied = firstRun.workdir!.replace(source, workspace);
    await rename(copied, copied + '-offline');
    await expect(restarted.checkWorkspaceMigration(endpoint, source, workspace)).rejects.toMatchObject({ status: 409 });
    await expect(restarted.migrateWorkspace(endpoint, source, workspace)).rejects.toMatchObject({ status: 409 });
    expect((await restarted.snapshot()).items?.find(row => row.id === grouped.id)?.executionDirectory?.directory).toBe(lastRun.workdir);
    await rename(copied + '-offline', copied);
    await restarted.checkWorkspaceMigration(endpoint, source, workspace);
    expect((await restarted.snapshot()).items?.find(row => row.id === grouped.id)?.executionDirectory?.directory).toBe(lastRun.workdir);
    await restarted.migrateWorkspace(endpoint, source, workspace);
    await restarted.migrateWorkspace(endpoint, source, workspace);
    resume();
    await rename(source,source+'-offline');
    const relocated = copied;
    const after = await restarted.snapshot();
    expect(after.items?.find(row => row.id === independent.id)?.executionDirectory).toEqual({ directory:relocated,source:'portal' });
    // Last run finished just before the migration barrier and had not been collected.
    expect(after.results?.entries.find(row=>row.taskId===lastRun.id)?.files?.[0].source)
      .toBe(path.join(lastRun.workdir!.replace(source,workspace),'result.txt'));
    const file = after.results?.entries.find(row=>row.taskId===firstRun.id)?.files?.[0];
    expect(after.results?.entries.find(row=>row.taskId===firstRun.id)?.archivedWorkdir).toBe(firstRun.workdir);
    expect(file?.source).toBe(path.join(relocated,'result.txt'));
    expect(await readFile(file!.source,'utf8')).toBe(await readFile(file!.path,'utf8'));
    workspace = path.join(directory, 'second workspace');
    await mkdir(workspace);
    const projectDir=path.join(directory,'project');
    await mkdir(projectDir);
    const linked=await (await post(restarted,'subagent/projects',{name:'Organize only',directory:projectDir})).json();
    // Organizing an existing task must not move its files into the project.
    const assigned = await restarted.handle(new Request('beings://desktop/api/work/items/' + independent.id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint },
      body: JSON.stringify({ projectId: linked.id }),
    }));
    expect(assigned.ok, await assigned.text()).toBe(true);
    const nextRun = await start(open(), independent.id, { request_id: 'new-run' });
    expect(nextRun.status, await nextRun.clone().text()).toBe(201);
    expect(posts.at(-1)?.workdir).toBe(relocated);
    const task=await (await post(restarted,'work/items',{title:'No project files',projectId:linked.id,useWorkDirectory:true})).json();
    expect((await start(restarted,task.id,{request_id:'managed-group'})).status).toBe(201);
    expect(posts.at(-1)?.workdir).toBe(path.join((await restarted.snapshot()).workspace!.managedRoot,task.id));
    expect(posts.at(-1)?.workdir).toContain(workspace);
    expect((await post(restarted,'work/items',{title:'Invalid',projectId:linked.id,useWorkDirectory:true,isolated:true})).status).toBe(400);
    endpoint = 'second-being';
    expect(JSON.parse(await restarted.context('directory ' + JSON.stringify(relocated))).allowed).toBe(false);
    expect((await post(restarted, 'subagent/tasks', { brief: 'Wrong Being', scene_id: scene, workdir: relocated })).status).toBe(403);
    expect((await restarted.snapshot()).tasks).toEqual([]);
    expect(posts).toHaveLength(5);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('keeps old managed sessions scoped and follows workspace changes without redirecting through links', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-folders-')));
  let workspace = path.join(root, 'first');
  const records = path.join(root, 'work-projects');
  const projects = new WorkProjects(records, undefined, undefined, () => workspace);
  try {
    await mkdir(workspace);
    const first = await projects.allocateExecutionDirectory('one');
    const legacy = path.join(records, 'execution', path.basename(path.dirname(first)), path.basename(first));
    await mkdir(legacy, { recursive: true });
    expect(await projects.permitsWorkdir('one', legacy)).toBe(true);
    expect(await projects.permitsWorkdir('two', legacy)).toBe(false);
    expect(projects.isManagedDirectory(path.join(workspace, 'Work', 'existing project'))).toBe(false);
    workspace = path.join(root, 'second');
    await mkdir(workspace);
    expect(await projects.permitsWorkdir('one', first)).toBe(true);
    const reopened = new WorkProjects(records, undefined, undefined, () => workspace);
    expect(await reopened.permitsWorkdir('one', first)).toBe(true);
    expect(await reopened.permitsWorkdir('two', first)).toBe(false);
    expect(await reopened.permitsWorkdir('one', path.dirname(first))).toBe(false);
    expect(reopened.isManagedDirectory(first)).toBe(true);
    const second = await projects.allocateExecutionDirectory('one');
    expect(path.dirname(path.dirname(second))).toBe(path.join(workspace, 'Work'));
    expect(await projects.permitsWorkdir('two', second)).toBe(false);
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await symlink(outside, path.join(path.dirname(second), path.basename(first)), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(projects.allocateExecutionDirectory('one', path.basename(first))).rejects.toMatchObject({ status: 403 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('ignores legacy Work selections and retains access to the original Being’s task folders', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-legacy-')));
  const workspace = path.join(directory, 'portal');
  const selected = path.join(directory, '团队 文件');
  const records = path.join(directory, 'work-projects');
  const file = path.join(records, 'workspaces.json');
  const endpoint = 'one';
  const open = () => new WorkProjects(records, undefined, undefined, () => workspace);
  try {
    await mkdir(workspace);
    await mkdir(selected);
    const old = await new WorkProjects(records, undefined, undefined, () => selected).allocateExecutionDirectory(endpoint);
    const profile = path.basename(path.dirname(old));
    await writeFile(file, JSON.stringify({
      [profile]: { roots: [selected], selected, selectedByOwner: { ['a'.repeat(64)]: selected } },
    }));
    const projects = open();
    const session = await projects.allocateExecutionDirectory(endpoint);
    expect(path.dirname(session)).toBe(path.join(workspace, 'Work', profile));
    expect(JSON.parse(await readFile(file, 'utf8'))[profile]).toEqual({ roots: [selected, workspace] });
    const reopened = open();
    expect(await reopened.permitsWorkdir(endpoint, old)).toBe(true);
    expect(await reopened.permitsWorkdir('two', old)).toBe(false);
    expect(await reopened.permitsWorkdir(endpoint, selected)).toBe(false);
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, workspace, endpoint }));
    expect(network.matches('/api/work/workspace')).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('reports directory failures before dispatch and safely retries the same request', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-directory-error-')));
  const endpoint = 'one';
  const scene = 'scene-main';
  const upstream = vi.fn(async () => Response.json({ task_id: 'sub_retried' }, { status: 201 }));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint, pid: 2 }), upstream);
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.sceneIds = () => [scene];
  const post = (resource: string, input: object) => network.handle(new Request('beings://desktop/api/' + resource, {
    method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }));
  try {
    await Promise.all(['.portal-ready.json', '.portal-work.json'].map(file => writeFile(path.join(directory, file),
      JSON.stringify({ pid: 2, nonce: 'fixture', port: 9000, token: 'fixture' }))));
    const item = await (await post('work/items', { title: 'Retry' })).json();
    const pathToExecution = path.join(directory, 'Work');
    await writeFile(pathToExecution, 'A file is blocking directory creation');
    const run = { scene_id: scene, executor: 'internal', request_id: 'same-request' };
    const resource = 'work/items/' + item.id + '/runs';
    const failure = await post(resource, run);
    expect(failure.status).toBe(500);
    expect(await failure.json()).toMatchObject({ error: expect.stringContaining('无法创建默认工作目录') });
    expect(upstream).not.toHaveBeenCalled();

    const missing = await post('subagent/tasks', { brief: 'Use this folder', scene_id: scene, workdir: path.join(directory, 'missing') });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: expect.stringContaining('工作目录不存在') });
    const unauthorized = await post('subagent/tasks', { brief: 'Use this folder', scene_id: scene, workdir: directory });
    expect(unauthorized.status).toBe(403);
    expect(await unauthorized.json()).toMatchObject({ error: expect.stringContaining('请先添加') });
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const protectedDirectory = path.join(directory, 'read-only');
      await mkdir(protectedDirectory, { mode: 0o700 });
      await post('subagent/projects', { directory: protectedDirectory });
      await chmod(protectedDirectory, 0o500);
      try {
        const protectedRun = await post('subagent/tasks', { brief: 'Use this folder', scene_id: scene, workdir: protectedDirectory });
        expect(protectedRun.status).toBe(403);
        expect(await protectedRun.json()).toMatchObject({ error: expect.stringContaining('工作目录无法读写') });
      } finally { await chmod(protectedDirectory, 0o700); }
    }
    expect((await post(resource, { ...run, workdir: directory })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();

    await rm(pathToExecution);
    expect((await post(resource, run)).status).toBe(201);
    expect((await post(resource, run)).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['zh', 'en'] as const)('keeps Work fallback eligibility independent of %s guidance', async language => {
  const previous = locale;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-fallback-language-'));
  const endpoint = 'one';
  try {
    initializeLocale(language);
    const work = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    const failures = [
      'Configured model private-model was not found',
      'HTTP 429 private-model',
      'HTTP 401 private-model',
      'HTTP 503 {"error":{"message":"quota exceeded"}}',
    ];
    const tasks = publicSceneTasks({ tasks: failures.map((error, index) => ({
      task_id: 'sub_' + index, scene_id: 'main', status: 'failed', created_ms: 1, ended_ms: Date.now() + 1000, error,
    })) }, new Set(['main']));
    work.readTasks = async () => ({ endpoint, tasks });
    await work.collectResults();
    const ledger = await new WorkItems(path.join(directory, 'work-projects', 'items')).read(endpoint);
    expect(ledger.results.map(result => result.executorFailure)).toEqual([true, true, undefined, true]);
    expect(ledger.results[0].summary).toContain(language === 'zh' ? '找不到配置的模型' : 'Configured model not found');
    expect(JSON.stringify(ledger)).not.toContain('private-model');
  } finally {
    initializeLocale(previous);
    await rm(directory, { recursive: true, force: true });
  }
});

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
  const add = (id: string, workdir = directory) => tasks.push({ ...rootTask, id: `agent_codex_${id}`, nativeId: id, workdir, executor: 'codex' });
  add('manual'); add('linked');
  const bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: [...tasks] }),
    read: async id => ({ taskId: `agent_codex_${id}`, steps: [] }),
    start: async (_dir, id) => { add(id); return id; },
    native: async (request, lifecycle) => {
      const { cwd } = await request.json();
      const id = path.basename(cwd).startsWith('proj_') ? 'project-chat' : 'work-ui';
      add(id, cwd);
      await lifecycle.created(id);
      return Response.json({ thread: { id } });
    },
    send: async () => {}, cancel: async () => {}, close: () => {},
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
    const submit = (brief: string) => network.context('start ' + JSON.stringify({ executor: 'codex', workdir: directory, brief }), undefined, 'scene-main');
    const preparing = network.prepareSessionDirectory(endpoint, 'scene-main', 'codex');
    await expect(network.pauseForWorkspaceChange()).rejects.toMatchObject({status:409});
    const nativeDirectory = await preparing;
    const nativeStart = (cwd = nativeDirectory) => network.native(new Request('beings://codex/thread/start', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint }, body: JSON.stringify({ cwd }),
    }));
    const [first, second, ui, selection] = await Promise.all([
      submit('being-one'), submit('being-two'),
      nativeStart(),
      request(network, 'work/imports', { projectIds: [], taskIds: [] }),
    ]);
    expect(JSON.parse(first).task_id).toBe('agent_codex_being-one');
    expect(JSON.parse(second).task_id).toBe('agent_codex_being-two');
    expect(ui.status).toBe(200);
    expect(selection.status, await selection.clone().text()).toBe(200);
    const project = await (await request(network, 'subagent/projects', { name: 'Project chat' })).json();
    const projectDir = await network.prepareSessionDirectory(endpoint, 'scene-main', 'codex', project.id);
    expect((await nativeStart(projectDir)).status).toBe(200);
    const restarted = open();
    expect(await restarted.prepareSessionDirectory(endpoint, 'scene-main', 'codex', project.id)).toBe(projectDir);
    const managed = ['agent_codex_linked', 'agent_codex_being-one', 'agent_codex_being-two', 'agent_codex_work-ui', 'agent_codex_project-chat'];
    const snapshot = await restarted.snapshot();
    expect(snapshot.tasks.map(task => task.id)).toEqual(expect.arrayContaining(managed));
    expect(snapshot.importedTaskIds).toEqual([]);
    expect(snapshot.tasks.find(task => task.id === 'agent_codex_work-ui')).toMatchObject({ workdir: nativeDirectory, projectId: undefined });
    expect(snapshot.tasks.find(task => task.id === 'agent_codex_project-chat')).toMatchObject({ workdir: projectDir, projectId: project.id });
    const catalog = await (await request(restarted, 'work/imports')).json();
    expect(catalog.taskIds).toEqual([]);
    expect(catalog.tasks.map((task: SceneTask) => task.id)).toEqual(['agent_codex_manual']);
    for (const id of managed) expect((await request(restarted, `subagent/tasks/${id}`)).status).toBe(200);
    expect((await request(restarted, 'subagent/tasks/agent_codex_manual')).status).toBe(404);
    endpoint = 'two';
    expect((await restarted.snapshot()).tasks.map(task => task.id)).toEqual(['sub_root']);
    expect((await request(restarted, 'subagent/tasks/agent_codex_being-one')).status).toBe(404);
    expect((await nativeStart()).status).toBe(403);
    expect((await nativeStart(projectDir)).status).toBe(403);
    await expect(restarted.prepareSessionDirectory(endpoint, 'scene-main', 'codex', project.id)).rejects.toMatchObject({ status: 409 });
    expect((await request(restarted, 'work/imports', { projectIds: [], taskIds: ['agent_codex_work-ui'] })).status).toBe(400);
    expect((await request(restarted, 'subagent/tasks/agent_codex_work-ui')).status).toBe(404);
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

it.each([
  { operation: 'edit', stage: 'done' },
  { operation: 'batch', stage: 'cancelled' },
  { operation: 'order', stage: 'done' },
] as const)('blocks $operation closing a task during a native continuation outside Work', async ({ operation, stage }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-close-native-'));
  const endpoint = 'fixture';
  const task: SceneTask = { ...rootTask, id: 'agent_codex_native', nativeId: 'native', executor: 'codex', status: 'running' };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory }));
  network.readTasks = async () => ({ endpoint, tasks: [] });
  const bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: [{ ...task }] }), start: vi.fn(), read: vi.fn(), send: vi.fn(), cancel: vi.fn(), close() {} }]);
  network.bridge = bridge;
  try {
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    const item = await ledger.create(endpoint, { title: '继续执行的任务', description: '', projectId: '', executor: 'codex',
      stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '' });
    await ledger.update(endpoint, data => { data.items[0].runIds = [task.id]; });
    const suffix = operation === 'edit' ? item.id : operation;
    const body = operation === 'edit' ? { stage } : operation === 'batch' ? { ids: [item.id], stage } : { id: item.id, before: '', stage };
    const close = () => network.handle(new Request(`beings://desktop/api/work/items/${suffix}`, {
      method: operation === 'edit' ? 'PATCH' : 'POST', headers: { 'X-Being-Endpoint': endpoint }, body: JSON.stringify(body),
    }));
    const busy = await close();
    expect(busy.status, await busy.clone().text()).toBe(409);
    expect(await busy.json()).toMatchObject({ error: expect.stringContaining('原生会话正在执行') });
    expect((await network.snapshot()).items?.[0].stage).toBe('todo');
    task.status = 'done';
    bridge.invalidate();
    expect((await close()).status).toBe(200);
    expect((await network.snapshot()).items?.[0].stage).toBe(stage);
  } finally { bridge.close(); await rm(directory, { recursive: true, force: true }); }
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

it('renames projects by ID without changing directories, relationships, or rules', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-project-rename-')));
  const endpoint = 'fixture', scene = 'scene-main';
  const directory = path.join(root, 'original-folder');
  const ledger = new WorkItems(path.join(root, 'work-projects', 'items'));
  const session = { ...rootTask, workdir: directory };
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory: root }));
    network.readTasks = async () => ({ endpoint, tasks: [session], subagentReady: true });
    network.readDetails = async () => [{ taskId: session.id, steps: [{ kind: 'message', at: 1, output: 'Original result' }] }];
    network.sceneIds = () => [scene];
    return network;
  };
  let work = connect();
  const api = (resource: string, method = 'GET', body?: unknown) => work.handle(new Request('beings://desktop/api/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  try {
    await mkdir(directory);
    const artifact = path.join(directory, 'result.txt');
    await writeFile(artifact, 'Result bytes');
    const createGoal = await api('work/goals', 'POST', { title: 'Goal', outcome: '', acceptanceCriteria: [], status: 'active' });
    expect(createGoal.status, await createGoal.clone().text()).toBe(201);
    const goal = await createGoal.json();
    const project = await (await api('subagent/projects', 'POST', { name: 'Original', directory, goalId: goal.id })).json();
    const plain = await (await api('subagent/projects', 'POST', { name: 'Without folder' })).json();
    const item = await (await api('work/items', 'POST', { title: 'Parent', projectId: project.id })).json();
    const child = await (await api('work/items', 'POST', { title: 'Child', parentId: item.id, projectId: project.id })).json();
    await ledger.update(endpoint, data => {
      data.items.find(row => row.id === item.id)!.runIds.push(session.id);
      data.results.push({ id: session.id, taskId: session.id, workItemId: item.id, status: 'done', at: 1, executor: 'internal',
        sceneId: scene, title: 'Result', summary: 'Original result', files: [{ path: artifact, source: artifact, name: 'result.txt', sha256: createHash('sha256').update('Result bytes').digest('hex'), bytes: 12 }] });
    });
    work = connect();
    const resource = 'subagent/projects/' + project.id;
    const [rename, rules] = await Promise.all([
      api(resource, 'PATCH', { name: ' Shared name ' }),
      api(resource, 'PATCH', { executor: 'internal', instruction: 'Keep this rule' }),
    ]);
    expect(rename.status, await rename.clone().text()).toBe(200);
    expect(rules.status).toBe(200);
    expect((await rename.json()).id).toBe(project.id);
    expect((await api('subagent/projects/' + plain.id, 'PATCH', { name: 'Shared name' })).status).toBe(200);
    for (const body of [{ name: '' }, { name: 'a'.repeat(201) }, { name: null },
      { name: 'Ignored', directory }, { goalId: '', name: 'Ignored' }, { directory, executor: '' },
      { executor: '', typo: true }, { executor: '', handoff: { executor: 'internal', instruction: 'Check', typo: true } }, { expectedGoalId: goal.id }, null, [], {}])
      expect((await api(resource, 'PATCH', body)).status).toBe(400);

    work = connect();
    const snapshot = await work.snapshot();
    expect(snapshot.projects).toEqual([
      { ...project, name: 'Shared name', rules: { executor: 'internal', instruction: 'Keep this rule' } },
      { ...plain, name: 'Shared name' },
    ]);
    expect(snapshot.items).toEqual([{ ...item, runIds: [session.id], executionDirectory: {directory, source:'project'} }, child]);
    // Reading an old task can resolve the execution path without rewriting its ledger.
    expect((await new WorkItems(path.join(root,'work-projects','items')).read(endpoint)).items).toEqual([{ ...item, runIds: [session.id] }, child]);
    expect(snapshot.tasks[0]).toMatchObject({ id: session.id, workdir: directory, projectId: project.id });
    expect(await (await api('subagent/tasks/' + session.id)).json()).toMatchObject({ taskId: session.id });
    const runs = await (await api('work/items/' + item.id + '/runs?view=summary')).json();
    expect(runs.entries).toMatchObject([{ run_id: session.id }]);
    const file = await (await api('work/results/' + session.id + '/files/0')).json();
    expect(file).toEqual({ path: artifact });
    expect(await readFile(file.path, 'utf8')).toBe('Result bytes');
    expect(await realpath(directory)).toBe(directory);
    expect((await (await api('work/goals/' + goal.id)).json()).projects).toMatchObject([{ id: project.id, name: 'Shared name' }]);
    expect((await (await api('subagent/projects')).json()).map((row: { name: string }) => row.name)).toEqual(['Shared name', 'Shared name']);
    expect(JSON.parse(await work.context('project ' + project.id)).project.name).toBe('Shared name');

    expect((await api('subagent/projects/missing', 'PATCH', { name: 'Missing' })).status).toBe(404);
    expect((await api(resource, 'DELETE')).status).toBe(200);
    expect((await api(resource, 'PATCH', { name: 'Deleted' })).status).toBe(404);
    expect((await connect().snapshot()).projects).toEqual([{ ...plain, name: 'Shared name' }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('retains an imported project display name through native rediscovery and Codex identity reconciliation', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-native-project-rename-')));
  const endpoint = 'fixture';
  const inferred = { id: codexDirectoryProjectId(directory), name: 'Original directory name', directory, executor: 'codex', createdAt: 1 };
  const native = { ...inferred, id: 'codex_project_actual_0', name: 'Native project name', nativeId: 'actual' };
  let discovered = inferred;
  const connect = () => {
    const work = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory }));
    work.readTasks = async () => ({ endpoint, tasks: [] });
    work.bridge = new AgentBridge([{ id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
      list: async () => ({ projects: [discovered], tasks: [] }), read: vi.fn(), start: vi.fn(), send: vi.fn(), cancel: vi.fn(), close() {} }]);
    return work;
  };
  let work = connect();
  const patch = (id: string, name: string) => work.handle(new Request('beings://desktop/api/subagent/projects/' + id, {
    method: 'PATCH', headers: { 'X-Being-Endpoint': endpoint }, body: JSON.stringify({ name }),
  }));
  try {
    expect((await patch(inferred.id, 'Unselected')).status).toBe(404);
    await work.handle(new Request('beings://desktop/api/work/imports', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint },
      body: JSON.stringify({ projectIds: [inferred.id], taskIds: [] }) }));
    expect((await patch(inferred.id, 'Local project name')).status).toBe(200);
    expect((await connect().snapshot()).projects).toEqual([{ ...inferred, name: 'Local project name' }]);

    discovered = native;
    work = connect();
    expect((await work.snapshot()).projects).toEqual([{ ...native, name: 'Local project name' }]);
    const data = await new WorkItems(path.join(directory, 'work-projects', 'items')).read(endpoint);
    expect(data.projectNames?.[native.id]).toBe('Local project name');
    expect((await patch(native.id, 'Updated local name')).status).toBe(200);
    discovered = { ...native, name: 'Rediscovered name' };
    const catalog = await connect().handle(new Request('beings://desktop/api/work/imports', { headers: { 'X-Being-Endpoint': endpoint } }));
    expect(await catalog.json()).toMatchObject({ projectIds: [native.id], projects: [{ ...native, name: 'Updated local name' }] });
    expect((await connect().snapshot()).projects).toEqual([{ ...native, name: 'Updated local name' }]);
    expect((await new WorkProjects(path.join(directory, 'work-projects')).registered(endpoint))).toEqual([]);
    expect(JSON.parse(await work.context('directory ' + JSON.stringify(directory))).allowed).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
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
    expect(dispatch.status).toBe(409);
    expect(await dispatch.json()).toEqual({ error: '当前没有可用的执行器。' });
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
  network.readTasks = async () => ({ endpoint, tasks: [] });
  let mode: PermissionMode = 'supervised';
  network.sceneIds=()=>['scene-delete'];
  network.permissionMode = () => mode;
  let answer!: (allowed: boolean) => void;
  const confirm = vi.fn(() => new Promise<boolean>(resolve => { answer = resolve; }));
  network.confirmCommand = confirm;
  const create = async (title: string) => JSON.parse(await network.context('create ' + JSON.stringify({ title }))).id;
  const remove = (id: string) => network.context('delete ' + JSON.stringify({ item_id: id }), undefined, 'scene-delete');
  const read = (id: string) => network.handle(new Request(`beings://desktop/api/work/items/${id}`, {
    headers: { 'X-Being-Endpoint': endpoint },
  }));
  try {
    const first = await create('等待审批');
    const second = await create('下一笔操作');
    const pending = remove(first);
    await vi.waitFor(()=>expect(confirm).toHaveBeenCalledWith('删除任务',expect.stringContaining(first),expect.any(AbortSignal),true,'scene-delete',expect.any(Number)));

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
    expect(confirm).toHaveBeenLastCalledWith('查看本机可导入的项目和会话', '{}', expect.any(AbortSignal), false, undefined);
    const goal = JSON.parse(await network.context('create-goal {"title":"网站发布"}'));
    const { project } = JSON.parse(await network.context('add-project ' + JSON.stringify({ name: '产品官网', goal_id: goal.id })));
    confirm.mockResolvedValue(false);
    for (const command of [
      'delete-goal ' + JSON.stringify({ goal_id: goal.id, deleteProjects: true }),
      'delete-project ' + JSON.stringify({ project_id: project.id, deleteTasks: true }),
      'set-agent {"agent_id":"codex","enabled":true}',
    ]) expect(JSON.parse(await network.context(command))).toEqual({ cancelled: true });
    expect(JSON.parse(await network.context('delete-goal ' + JSON.stringify({ goal_id: goal.id })))).toEqual({ id: goal.id });
    expect(JSON.parse(await network.context('delete-project ' + JSON.stringify({ project_id: project.id })))).toEqual({ id: project.id });
    expect(confirm).toHaveBeenCalledTimes(5);

    mode = 'supervised';
    confirm.mockResolvedValueOnce(true);
    expect(JSON.parse(await remove(first))).toEqual({ id: first });
    expect(confirm).toHaveBeenLastCalledWith('删除任务', expect.stringContaining(first), expect.any(AbortSignal), true, 'scene-delete', 1);
    expect((await read(first)).status).toBe(404);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each<{ stages: WorkStage[]; expected: object }>([
  { stages: ['done', 'todo', 'todo'], expected: { total: 3, denominator: 3, completed: 1, remaining: 2, cancelled: 0 } },
  { stages: ['done', 'todo', 'cancelled'], expected: { total: 3, denominator: 2, completed: 1, remaining: 1, cancelled: 1, label: '1 / 2 项已完成 · 1 项已取消' } },
  { stages: ['cancelled', 'cancelled', 'cancelled'], expected: { total: 3, denominator: 0, completed: 0, remaining: 0, cancelled: 3, label: '3 项已取消' } },
  { stages: ['done', 'done', 'done'], expected: { total: 3, denominator: 3, completed: 3, remaining: 0, cancelled: 0 } },
  { stages: [], expected: { total: 0, denominator: 0, completed: 0, remaining: 0, cancelled: 0, label: '暂无任务' } },
  { stages: ['backlog', 'todo', 'in_progress', 'review', 'blocked'], expected: { total: 5, denominator: 5, completed: 0, remaining: 5, cancelled: 0 } },
])('counts stages in $stages with a separate denominator', ({ stages, expected }) => {
  expect(workCompletion(stages.map(stage => ({ stage })))).toMatchObject(expected);
});

it('shares hierarchy-aware progress across Goal, Project, subtask and scene reads', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-progress-')));
  const endpoint = 'fixture';
  const makeNetwork = () => {
    const work = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    work.readTasks = async () => ({ endpoint, tasks: runs });
    work.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [] }));
    return work;
  };
  const runs = [rootTask, childTask, { ...childTask, id: 'sub_third' }];
  let work = makeNetwork();
  const request = async (resource: string, method = 'GET', body?: object) => {
    const response = await work.handle(new Request('beings://desktop/api/' + resource, {
      method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
    }));
    expect(response.ok, await response.clone().text()).toBe(true);
    return response.json();
  };
  const context = async (args: string) => JSON.parse(await work.context(args, undefined, 'scene-main'));
  const createGoal = (title: string) => context('create-goal ' + JSON.stringify({ title, outcome: '', acceptanceCriteria: [], status: 'active' }));
  const itemPath = (id: string) => 'work/items/' + id;
  const childProgress = async (id: string) => (await request(itemPath(id) + '?view=summary')).subtask_progress;
  const setStage = (id: string, stage: WorkStage) => request(itemPath(id), 'PATCH', { stage });
  try {
    const goal = await createGoal('Project and direct contributions');
    const direct = await createGoal('Direct contributions only');
    const project = await request('subagent/projects', 'POST', { name: 'Project', goalId: goal.id });
    const empty = await request('subagent/projects', 'POST', { name: 'Empty project' });
    const createTask = (title: string, stage: WorkStage, parentId = '', goalIds: string[] = []) =>
      request('work/items', 'POST', { projectId: project.id, title, stage, parentId, goalIds });
    const parent = await createTask('Parent', 'todo', '', [goal.id, direct.id]);
    const a = await createTask('Child A', 'done', parent.id);
    const b = await createTask('Child B', 'todo', parent.id);
    const c = await createTask('Child C', 'cancelled', parent.id);
    const deeper = await createTask('Grandchild', 'done', a.id, [goal.id, direct.id]);
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    await ledger.update(endpoint, data => { data.items.find(item => item.id === parent.id)!.runIds = runs.map(run => run.id); });

    const projectProgress = async () => (await context('project ' + project.id)).progress;
    const readGoal = async (goalId: string) => context('goal ' + goalId);
    expect(await context('projects')).toHaveProperty('projectProgressScope', 'top_level_items');
    expect(await context('project ' + project.id)).toMatchObject({ projectProgressScope: 'top_level_items',
      progress: { total: 1, completed: 0, denominator: 1 } });
    expect((await context('project ' + empty.id)).progress).toMatchObject({ total: 0, denominator: 0, label: '暂无任务' });
    expect(await childProgress(parent.id)).toMatchObject({ total: 3, completed: 1, denominator: 2, cancelled: 1 });
    expect(await childProgress(a.id)).toMatchObject({ total: 1, completed: 1, denominator: 1 });
    expect(await childProgress(deeper.id)).toMatchObject({ total: 0 });
    expect((await request(itemPath(parent.id) + '?view=overview')).subtaskProgress).toEqual(await childProgress(parent.id));
    const combined = await readGoal(goal.id);
    expect(combined.tasks).toHaveLength(5);
    expect(combined.progress).toMatchObject({ total: 1, completed: 0, denominator: 1 });
    expect((await context('goals')).find((row: { id: string }) => row.id === goal.id).progress).toEqual(combined.progress);
    expect((await request('work/goals?view=overview')).find((row: { id: string }) => row.id === goal.id).progress).toEqual(combined.progress);
    expect((await request('subagent/projects?view=overview')).find((row: { id: string }) => row.id === project.id).progress).toEqual(await projectProgress());
    const scene = await context('progress');
    expect(scene.targets.find((row: { id: string }) => row.id === goal.id).progress).toEqual(combined.progress);
    expect(scene.targets.find((row: { id: string }) => row.id === parent.id).subtaskProgress).toEqual(await childProgress(parent.id));
    expect((await readGoal(direct.id)).progress).toMatchObject({ total: 1, denominator: 1 });
    await request(itemPath(parent.id) + '/goals', 'PATCH', { goalId: direct.id, add: false });
    expect((await readGoal(direct.id)).progress).toMatchObject({ total: 1, completed: 1 });

    await setStage(b.id, 'done');
    expect(await childProgress(parent.id)).toMatchObject({ completed: 2, denominator: 2 });
    expect((await request(itemPath(parent.id))).stage).toBe('todo');
    await setStage(b.id, 'todo');
    expect(await childProgress(parent.id)).toMatchObject({ completed: 1, denominator: 2 });
    await setStage(b.id, 'cancelled');
    expect(await childProgress(parent.id)).toMatchObject({ completed: 1, denominator: 1, cancelled: 2 });
    await setStage(b.id, 'todo');
    expect(await childProgress(parent.id)).toMatchObject({ completed: 1, denominator: 2 });
    await request(itemPath(b.id), 'PATCH', { parentId: a.id });
    expect(await childProgress(parent.id)).toMatchObject({ total: 2, denominator: 1 });
    expect(await childProgress(a.id)).toMatchObject({ total: 2, denominator: 2 });
    await request(itemPath(c.id), 'DELETE');
    expect(await childProgress(parent.id)).toMatchObject({ total: 1, cancelled: 0 });
    await request('subagent/projects/' + project.id, 'PATCH', { goalId: direct.id, expectedGoalId: goal.id });
    expect((await readGoal(direct.id)).progress).toEqual(await projectProgress());
    expect((await readGoal(goal.id)).tasks).toHaveLength(2);
    expect((await readGoal(goal.id)).progress).toEqual(await projectProgress());
    work = makeNetwork();
    expect((await readGoal(direct.id)).progress).toMatchObject({ total: 1, denominator: 1 });
    expect(await childProgress(a.id)).toMatchObject({ total: 2, completed: 1 });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('links existing tasks directly to multiple goals without changing task or project ownership', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-task-goals-')));
  let endpoint = 'one';
  const network = () => {
    const work = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
    work.readTasks = async () => ({ endpoint, tasks: [] });
    return work;
  };
  let work = network();
  const api = (resource: string, method = 'GET', body?: object) => work.handle(new Request('beings://desktop/api/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body && JSON.stringify(body),
  }));
  const request = async (resource: string, method?: string, body?: object) => {
    const response = await api(resource, method, body);
    expect(response.ok, await response.clone().text()).toBe(true);
    return response.json();
  };
  const goal = (title: string) => request('work/goals', 'POST', { title, outcome: '', acceptanceCriteria: [], status: 'active' });
  const link = (itemId: string, goalId: string, add: boolean) => api('work/items/' + itemId + '/goals', 'PATCH', { goalId, add });

  try {
    const foreign = await goal('Another Being');
    endpoint = 'two';
    const first = JSON.parse(await work.context('create-goal ' + JSON.stringify({
      title: 'First', outcome: '', acceptanceCriteria: [], status: 'active',
    }), undefined, 'main'));
    const [second, third] = await Promise.all([goal('Second'), goal('Third')]);
    const direct = await request('work/items', 'POST', { title: 'Direct', goal: 'Original requirement', goalIds: [first.id, first.id] });
    expect(direct).toMatchObject({ projectId: '', goalIds: [first.id], goal: 'Original requirement' });
    expect((await work.snapshot()).projects).toEqual([]);
    const independent = await request('work/items', 'POST', { title: 'Existing independent task' });
    const command = 'link-goal ' + JSON.stringify({ item_id: independent.id, goalId: first.id, add: true });
    expect(JSON.parse(await work.context(command))).toEqual({ id: independent.id, goalIds: [first.id] });
    const project = await request('subagent/projects', 'POST', { name: 'Project', goalId: first.id });
    const projected = await request('work/items', 'POST', { title: 'Project task', projectId: project.id });
    const child = await request('work/items', 'POST', { title: 'Child', projectId: project.id, parentId: projected.id });
    await Promise.all([first, second, third, second].map(async value => {
      expect((await link(child.id, value.id, true)).status).toBe(200);
    }));
    const childRead = await request('work/items/' + child.id);
    expect(childRead.goalIds).toEqual(expect.arrayContaining([first.id, second.id, third.id]));
    expect(childRead.goalIds).toHaveLength(3);
    expect({ ...childRead, goalIds: undefined }).toEqual({ ...child, goalIds: undefined });
    expect((await link(child.id, foreign.id, true)).status).toBe(404);
    expect((await link(child.id, 'bad-id', true)).status).toBe(400);
    expect((await api('work/items', 'POST', { title: 'Invalid', goalIds: [foreign.id] })).status).toBe(404);
    expect((await api('work/items/' + child.id, 'PATCH', { goalIds: [foreign.id], title: 'Invalid' })).status).toBe(404);
    expect((await link(child.id, second.id, false)).status).toBe(200);

    const goalDetail = JSON.parse(await work.context('goal ' + first.id));
    expect(goalDetail.tasks.map((row: { id: string }) => row.id)).toEqual([direct.id, independent.id, projected.id, child.id]);
    const scene = JSON.parse(await work.context('progress', undefined, 'main'));
    expect(scene.targets.filter((row: { id: string }) => row.id === direct.id)).toMatchObject([{ goalId: '', goalIds: [first.id] }]);
    expect(scene.targets.filter((row: { id: string }) => row.id === child.id)).toMatchObject([{ goalId: first.id, goalIds: [first.id, third.id] }]);
    const summary = await request('work/items/' + child.id + '?view=summary');
    expect(summary.goal_ids).toEqual([first.id, third.id]);
    const overview = await request('work/goals?view=overview');
    expect(overview.find((row: { id: string }) => row.id === first.id).progress.total).toBe(3);
    expect((await request('work/goals/' + third.id)).tasks).toMatchObject([{ id: child.id, projectId: project.id }]);

    await request('work/items/' + direct.id, 'PATCH', { projectId: project.id });
    expect((await request('work/items/' + direct.id)).goalIds).toEqual([first.id]);
    await request('subagent/projects/' + project.id, 'PATCH', { goalId: second.id, expectedGoalId: first.id });
    expect((await request('work/goals/' + first.id)).tasks.map((row: { id: string }) => row.id)).toEqual([direct.id, independent.id, child.id]);

    expect((await api('work/goals/' + first.id, 'DELETE')).status).toBe(200);
    expect((await link(child.id, first.id, true)).status).toBe(404);
    work = network();
    const restored = await request('work/items/' + child.id);
    expect(restored).toMatchObject({ parentId: projected.id, projectId: project.id, goalIds: [third.id] });
    expect((await request('work/items/' + independent.id)).id).toBe(independent.id);
    expect((await request('work/items/' + independent.id)).goalIds || []).toEqual([]);
    expect((await request('work/items/' + direct.id)).goal).toBe('Original requirement');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('creates an independent goal from a title and preserves the existing goal lifecycle', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-manual-goal-')));
  const endpoint = 'fixture';
  const connect = () => {
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory: root }));
    network.readTasks = async () => ({ endpoint, tasks: [] });
    network.sceneIds = () => ['main'];
    return network;
  };
  let network = connect();
  const api = (resource: string, method = 'GET', body?: unknown) => network.handle(new Request('beings://desktop/api/' + resource, {
    method, headers: { 'X-Being-Endpoint': endpoint }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  try {
    expect(await (await api('work/goals')).json()).toEqual([]);
    const response = await api('work/goals', 'POST', { title: '  Manual goal  ' });
    expect(response.status, await response.clone().text()).toBe(201);
    const manual = await response.json();
    expect(manual).toMatchObject({ title: 'Manual goal', outcome: '', acceptanceCriteria: [], status: 'active', version: 1,
      history: [{ title: 'Manual goal', outcome: '', acceptanceCriteria: [], version: 1 }] });
    expect(manual).not.toHaveProperty('sourceSceneId');
    expect(manual).not.toHaveProperty('chatSource');
    expect(await (await api('work/goals/' + manual.id + '?view=source')).status).toBe(404);
    expect(await network.snapshot()).toMatchObject({ projects: [], items: [], tasks: [] });
    expect(JSON.parse(await network.context('goal ' + manual.id, undefined, 'main')).id).toBe(manual.id);

    const fields = { title: 'Complete goal', outcome: 'Publish the report', acceptanceCriteria: ['Report is readable'] };
    const complete = await (await api('work/goals', 'POST', { ...fields, status: 'active' })).json();
    expect(complete).toMatchObject({ ...fields, status: 'active', version: 1 });
    const other = JSON.parse(await network.context('create-goal {"title":"Being goal"}', undefined, 'main'));
    expect(other).toMatchObject({ title: 'Being goal', sourceSceneId: 'main', outcome: '', acceptanceCriteria: [], status: 'active' });
    for (const invalid of [{}, { title: '  ' }, { title: 'x'.repeat(201) }, { title: 'Invalid', outcome: null },
      { title: 'Invalid', acceptanceCriteria: null }, { title: 'Invalid', status: null }]) {
      const rejected = await api('work/goals', 'POST', invalid);
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ error: expect.any(String) });
    }
    const resource = 'work/goals/' + complete.id;
    const edit = await (await api(resource, 'PATCH', { title: 'Updated title', expectedVersion: 1 })).json();
    expect(edit).toMatchObject({ ...fields, title: 'Updated title', version: 2,
      history: [{ ...fields, version: 1 }, { ...fields, title: 'Updated title', version: 2 }] });
    expect((await api(resource, 'PATCH', { title: 'Stale', expectedVersion: 1 })).status).toBe(409);
    expect(await (await api(resource, 'PATCH', { status: 'done', expectedVersion: 2 })).json()).toMatchObject({ status: 'done', version: 2 });
    expect(await (await api(resource, 'PATCH', { status: 'active', expectedVersion: 2 })).json()).toMatchObject({ status: 'active', version: 2 });

    const project = await (await api('subagent/projects', 'POST', { name: 'Existing project' })).json();
    expect((await api('subagent/projects/' + project.id, 'PATCH', { goalId: manual.id })).status).toBe(200);
    expect(await (await api('work/goals/' + manual.id)).json()).toMatchObject({ id: manual.id, projects: [{ id: project.id }] });
    expect((await api('subagent/projects/' + project.id, 'PATCH', { goalId: '', expectedGoalId: manual.id })).status).toBe(200);
    network = connect();
    expect(await (await api('work/goals/' + manual.id)).json()).toMatchObject({ id: manual.id, projects: [], version: 1 });
    expect((await (await api('work/goals')).json()).map((row: { id: string }) => row.id)).toEqual([manual.id, complete.id, other.id]);
    expect((await api('work/goals/' + manual.id, 'DELETE')).status).toBe(200);
    expect((await api('work/goals/' + manual.id)).status).toBe(404);
  } finally { await rm(root, { recursive: true, force: true }); }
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
    await projects.setRules(endpoint, imported, () => ({ executor: 'internal', instruction: 'Preserve the local rule' }));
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

it('preserves completed turns during streaming and isolates the same session ID across Beings', async () => {
  const work = new WorkModel();
  const session: SceneTask = { ...rootTask, id: 'agent_codex_shared', executor: 'codex', nativeId: 'shared' };
  let reply = 'Streaming';
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ taskId: session.id, steps: [], turns: [
    { task: { ...session, id: session.id + ':first' }, steps: [{ kind: 'message', at: 1, output: 'First turn' }] },
    { task: { ...session, id: session.id + ':second' }, steps: [{ kind: 'message', at: 2, output: reply }] },
  ] }));
  vi.stubGlobal('fetch', fetcher);
  const open = async (endpoint: string) => {
    work.configure(endpoint);
    work.snapshot = { endpoint, tasks: [session] };
    work.select(session.id);
    expect(work.conversation[0]?.steps).toEqual([]);
    await work.loadDetails();
  };
  await open('one');
  const [first, second] = work.conversation;
  reply = 'Finished';
  await work.loadDetails(true);
  expect(work.conversation[0]).toBe(first);
  expect(work.conversation[1]).not.toBe(second);
  expect(work.conversation[1].steps[0].output).toBe('Finished');
  reply = 'Another Being';
  await open('two');
  expect(work.conversation[1].steps[0].output).toBe('Another Being');
  expect(fetcher).toHaveBeenCalledTimes(3);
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

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(finish => { resolve = finish; });
  return { promise, resolve };
}

it('shares a pending task list and re-reads it once after concurrent changes', async () => {
  const work = new WorkModel();
  work.configure('one');
  const first = pendingResponse();
  const second = pendingResponse();
  const reads = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  vi.stubGlobal('fetch', (url: string) => url.endsWith('/api/subagent/tasks') ? reads() : Response.json({}));
  const initial = [work.refresh(), work.refresh(), work.refresh()];
  expect(reads).toHaveBeenCalledTimes(1);
  const update = work.renameProject('project', 'Renamed');
  const change = work.refresh({ changed: true });
  first.resolve(Response.json({ endpoint: 'one', tasks: [rootTask] }));
  await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
  expect(work.snapshot).toBeUndefined();
  second.resolve(Response.json({ endpoint: 'one', tasks: [childTask] }));
  await Promise.all([...initial, update, change]);
  expect(work.snapshot?.tasks).toEqual([childTask]);
  expect(work.loading).toBe(false);
  expect(reads).toHaveBeenCalledTimes(2);
});

it('refreshes after a write while ignoring previous visits to the same Being', async () => {
  const work = new WorkModel();
  work.configure('one');
  const stale = pendingResponse();
  const updating = pendingResponse();
  const reads = vi.fn().mockReturnValueOnce(stale.promise).mockReturnValueOnce(updating.promise)
    .mockResolvedValueOnce(Response.json({ endpoint: 'one', tasks: [rootTask] }));
  vi.stubGlobal('fetch', (url: string) => url.endsWith('/api/subagent/tasks') ? reads() : Response.json({}));
  const prior = work.refresh();
  work.configure('two');
  work.configure('one');
  const current = work.refresh();
  const update = work.renameProject('project', 'Renamed');
  stale.resolve(Response.json({ endpoint: 'one', tasks: [childTask] }));
  await prior;
  expect(work.snapshot).toBeUndefined();
  expect(reads).toHaveBeenCalledTimes(2);
  updating.resolve(new Response('offline', { status: 503 }));
  await Promise.all([current, update]);
  expect(work.snapshot?.tasks).toEqual([rootTask]);
  expect(work.syncError).toBe('');
  expect(reads).toHaveBeenCalledTimes(3);
});

it('keeps an explicit no-cache read independent of an earlier background request', async () => {
  const work = new WorkModel();
  work.configure('one');
  const stale = pendingResponse();
  const reads = vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValueOnce(new Response('offline', { status: 503 }));
  vi.stubGlobal('fetch', reads);
  const pending = work.refresh();
  await expect(work.refresh({ session: true })).rejects.toThrow('503');
  expect(reads.mock.calls[1][1].headers['Cache-Control']).toBe('no-cache');
  stale.resolve(Response.json({ endpoint: 'one', tasks: [childTask] }));
  await pending;
  expect(work.refreshingSession).toBe(false);
  expect(work.snapshot).toBeUndefined();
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

it('counts UTF-8 bytes for direct sessions, file references, follow-ups and assembled item instructions', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-prompt-limits-')));
  try {
    const endpoint = 'one';
    const scene_id = 'scene-main';
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 9000, token: 'fixture' }));
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ task_id: 'sub_next' }, { status: 201 }));
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), upstream);
    network.sceneIds = () => [scene_id];
    network.readTasks = async () => ({ endpoint, tasks: [rootTask], subagentReady: true });
    const post = (path: string, body: object) => network.handle(new Request('beings://desktop/api/' + path, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    const brief = '📎'.repeat(16_384);
    const message = '文'.repeat(5_332) + '📎';
    const start = 'subagent/tasks';
    const task = start + '/' + rootTask.id;
    expect((await post(start, { scene_id, brief })).status).toBe(201);
    const oversized = await post(start, { scene_id, brief: brief + '!' });
    expect(oversized.status).toBe(400);
    expect((await oversized.json()).error).toContain('65536');
    expect((await post(start, { scene_id, brief: message + '!', file_receipts: ['file'] })).status).toBe(400);
    expect((await post(task + '/steer', { message: brief })).status).toBe(201);
    expect((await post(task + '/steer', { message: brief + '!' })).status).toBe(400);
    expect((await post(task + '/messages', { message })).status).toBe(201);
    expect((await post(task + '/messages', { message: message + '!' })).status).toBe(400);
    const item = await (await post('work/items', { title: 'Report', executor: 'internal' })).json();
    const dispatch = await post('work/items/' + item.id + '/runs', { scene_id, instruction: message });
    expect(dispatch.status).toBe(400);
    expect((await dispatch.json()).error).toContain('16000');
    expect(upstream).toHaveBeenCalledTimes(3);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('controls existing Pi runs without discovering native executors', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-pi-controls-')));
  try {
    const endpoint = 'one';
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 9000, token: 'fixture' }));
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ task_id: 'sub_next' }));
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 7, endpoint }), upstream);
    network.bridge = new AgentBridge([]);
    const discovery = vi.spyOn(network.bridge, 'snapshot');
    const task: SceneTask = { ...rootTask, status: 'running', workdir: directory };
    network.readTasks = async () => ({ endpoint, tasks: [task] });
    const post = (action: string, body: object = {}, id = task.id) => network.handle(new Request(`beings://desktop/api/subagent/tasks/${id}/${action}`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    expect((await post('steer', { message: 'One more step' })).ok).toBe(true);
    expect((await post('cancel')).ok).toBe(true);
    task.status = 'failed';
    expect((await post('retry')).ok).toBe(true);
    expect((await post('messages', { message: 'Continue' })).ok).toBe(true);
    expect((await post('messages', { message: 'Redirect', workdir: directory })).status).toBe(400);
    expect((await post('cancel', {}, 'sub_foreign')).status).toBe(404);
    network.readTasks = async () => ({ endpoint: 'two', tasks: [task] });
    expect((await post('cancel')).status).toBe(409);
    const source = await network.handle(new Request(`beings://desktop/api/subagent/tasks/${task.id}?view=source`, {
      headers: { 'X-Being-Endpoint': endpoint },
    }));
    expect(source.status).toBe(409);
    expect(upstream.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(
      ['steer', 'cancel', 'retry', 'messages'].map(action => '/api/subagent/tasks/sub_root/' + action));
    expect(discovery).not.toHaveBeenCalled();
  } finally { await rm(directory, { recursive: true, force: true }); }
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
    network.bridge = new AgentBridge([]);
    await network.bridge.setPermission('internal','supervised');
    const unsupported = await network.handle(request());
    expect(unsupported.status).toBe(409);
    expect((await unsupported.json()).error).toContain('Portal');
    expect(upstream).not.toHaveBeenCalled();
    await network.bridge.setPermission('internal','follow');
    const response = await network.handle(request());
    expect(response.status).toBe(409); expect(response.headers.get('Content-Type')).toBe('text/plain');
    expect(await response.text()).toBe('raw upstream conflict');
    expect(upstream).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:39001/api/subagent/tasks/sub_root/messages', expect.objectContaining({ method: 'POST', body: '{"message":"Continue this work"}', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret' } }));
    expect((await network.handle(request('sub_foreign'))).status).toBe(404);
    expect((await network.handle(request(rootTask.id, endpoint, 'https://foreign.invalid'))).status).toBe(403);
    endpoint = 'two';
    expect((await network.handle(request(rootTask.id, 'one'))).status).toBe(409);
    expect(upstream).toHaveBeenCalledTimes(1);
    const context = JSON.parse(await network.context(childTask.id));
    expect(context.conversation.map((turn: { taskId: string }) => turn.taskId)).toEqual([rootTask.id, childTask.id]);
    expect(context.conversation[1].request).toBe('Follow up');
    expect(context.conversation[0]).not.toHaveProperty('records');
    expect(context.conversation[0].steps[0].attachments).toEqual([{ type: 'image', name: 'shot.png' }]);
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ pid: 122, nonce: 'old', port: 39001, token: 'secret' }));
    expect((await network.handle(request())).status).toBe(503);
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
    network.chooseProject = vi.fn().mockResolvedValue(null);
    const aborted = new AbortController(); aborted.abort();
    await expect(network.context('add-project', aborted.signal)).rejects.toThrow('取消');
    expect(network.chooseProject).not.toHaveBeenCalled();
    expect(snapshot.tasks.map((task: SceneTask) => task.projectId)).toEqual([project.id, undefined]);
    expect(JSON.parse(await network.context('projects')).projects).toEqual([{
      ...project, progress: { total: 0, completed: 0, cancelled: 0, remaining: 0, denominator: 0, label: '暂无任务' },
    }]);
    await expect(network.context('link-task {"item_id":"work_example"}')).rejects.toThrow('请用 @work help');
    await expect(network.context('results work_example 2>&1 | head')).rejects.toThrow('单独执行一条 @work 命令');
    expect(JSON.parse(await network.context(`project ${project.id}`)).tasks.map((task: SceneTask) => task.id)).toEqual([rootTask.id]);
    expect(JSON.parse(await network.context(`directory ${JSON.stringify(projectDirectory)}`))).toEqual({ allowed: true });
    expect(JSON.parse(await network.context(`directory ${JSON.stringify(externalDirectory)}`))).toEqual({ allowed: false });
    if (process.platform !== 'win32') {
      await symlink(externalDirectory, path.join(projectDirectory, 'outside'));
      expect(JSON.parse(await network.context(`directory ${JSON.stringify(path.join(projectDirectory, 'outside'))}`))).toEqual({ allowed: false });
    }
    const external = JSON.parse(await network.context(`add-project ${JSON.stringify({ directory: externalDirectory })}`));
    expect(external.project.directory).toBe(externalDirectory);
    expect(network.confirmCommand).toHaveBeenCalledOnce();
    expect(JSON.parse(await network.context(`directory ${JSON.stringify(externalDirectory)}`))).toEqual({ allowed: true });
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
    expect((await network.handle(request({ ...body, scene_id: 'other' }))).status).toBe(400);
    const work = new WorkModel(); work.configure('one');
    work.snapshot = { endpoint: 'one', tasks: [], projects: [project], subagentReady: true };
    work.startNew(project.id); work.newDraft = body.brief;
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
    let page = JSON.parse(await network.context('sub_0'));
    const firstNext = page.next;
    let text = page.content;
    // Later pages must read the same snapshot, even if a native agent advances.
    network.readDetails = async () => { throw new Error('must not refetch'); };
    while (page.next) { page = JSON.parse(await network.context(page.next.slice('@work '.length))); text += page.content; }
    const result = JSON.parse(text);
    expect(result.tasks).toHaveLength(9);
    expect(result.conversation[0].steps[1].output).toBe(long);
    expect(result.conversation[8].request).toBe('request 8');
    endpoint = 'two';
    await expect(network.context(firstNext.slice('@work '.length))).rejects.toThrow('过期');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('collects results for the current Being without waiting for the previous ledger', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-switch-'));
  let endpoint = 'one';
  const work = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const reads: string[] = [];
  work.readTasks = async () => {
    const current = endpoint;
    reads.push(current);
    if (current === 'one') await pending;
    return { endpoint: current, tasks: [{ ...rootTask, status: 'failed', error: current, endedAt: Date.now() + 10000 }] };
  };
  const first = work.collectResults();
  try {
    endpoint = 'two';
    const second = Promise.all([work.collectResults(), work.collectResults()]);
    expect(reads).toEqual(['one', 'two']);
    await second;
    const ledger = new WorkItems(path.join(directory, 'work-projects', 'items'));
    expect((await ledger.read('two')).results).toMatchObject([{ summary: 'two' }]);
  } finally {
    release();
    await first;
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([409, 503])('allows a manual stop retry after HTTP %i without reporting the task stopped', async status => {
  const work = new WorkModel();
  work.configure('one');
  const task = { ...rootTask, status: 'running' as const };
  work.snapshot = { endpoint: 'one', tasks: [task] };
  work.selectedId = task.id;
  const target = work.sessionRunTarget!;
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('not stopped', { status }))
    .mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json(work.snapshot))
    .mockResolvedValueOnce(Response.json({ taskId: task.id, steps: [] }));
  vi.stubGlobal('fetch', fetcher);
  await expect(work.stopSessionRun(target)).rejects.toThrow(String(status));
  expect(work.awaitingStop).toBeUndefined();
  expect(work.sessionRunTarget).toEqual(target);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await work.stopSessionRun(target);
  expect(work.awaitingStop).toEqual(target);
  await expect(work.stopSessionRun(target)).rejects.toThrow('运行状态已经变化');
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url))
    .toEqual(Array(2).fill('beings://desktop/api/subagent/tasks/sub_root/cancel'));
});

it('publishes the new Being’s callback while the previous Being’s delivery is pending', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-switch-callback-'));
  const ledgerPath = path.join(directory, 'work-projects', 'items');
  const ledger = new WorkItems(ledgerPath);
  let endpoint = 'one';
  const sent: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, pid: 123, endpoint }), async (_url, init) => {
    const id = JSON.parse(String(init?.body)).event_id;
    sent.push(id);
    if (id === 'one') await pending;
    return Response.json({ delivered: true });
  });
  network.readTasks = async () => ({ endpoint, tasks: [] });
  const launch = { pid: 123, nonce: 'launch' };
  let first: Promise<void> | undefined;
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify(launch));
    await writeFile(path.join(directory, '.portal-work.json'), JSON.stringify({ ...launch, port: 39001, token: 'fixture' }));
    for (const id of ['one', 'two']) await ledger.update(id, data => {
      data.results.push({ id, taskId: 'agent_codex_' + id, sceneId: 'room', executor: 'codex',
        status: 'done', summary: id, title: id, at: 1 });
    });
    first = network.collectResults();
    await vi.waitFor(() => expect(sent).toEqual(['one']));
    endpoint = 'two';
    const second = network.collectResults();
    await vi.waitFor(() => expect(sent).toEqual(['one', 'two']));
    await second;
    expect((await new WorkItems(ledgerPath).read('two')).results[0].delivered).toBe(true);
  } finally {
    release();
    await first;
    await rm(directory, { recursive: true, force: true });
  }
});

it('recovers the final reply after the task list completes but the detail request fails', async () => {
  const work = new WorkModel();
  work.configure('one');
  work.snapshot = { endpoint: 'one', tasks: [{ ...rootTask, status: 'running' }] };
  work.selectedId = rootTask.id;
  const detail = (output: string) => Response.json({ taskId: rootTask.id, steps: [{ at: 1, kind: 'message', output }] });
  const reads = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(detail('working'))
    .mockResolvedValueOnce(new Response('temporarily offline', { status: 503 }))
    .mockResolvedValueOnce(detail('complete'));
  vi.stubGlobal('fetch', (url: string) => url.endsWith('/tasks')
    ? Response.json({ endpoint: 'one', tasks: [rootTask] }) : reads());
  await work.loadDetails();
  await work.refresh();
  expect(work.error).toContain('503');
  expect(work.conversation[0].steps[0].output).toBe('working');
  await work.refresh();
  expect(work.conversation[0].steps[0].output).toBe('complete');
  expect(work.error).toBe('');
  await work.refresh();
  expect(reads).toHaveBeenCalledTimes(3);
});

it('keeps Work callbacks and unowned files separate across subjects sharing an address', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-owner-'));
  const endpoint = 'one',
    ledgerPath = path.join(directory, 'work-projects', 'items');
  const launch = { pid: 3, nonce: 'local' };
  let subject = 'new';
  const sent: string[] = [];
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ directory, endpoint, pid: 3, subject }),
    async (_, init) => {
      sent.push(subject + ':' + JSON.parse(String(init?.body)).event_id);
      return Response.json({ delivered: true });
    },
  );
  network.readTasks = async () => ({ endpoint, tasks: [] });
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify(launch));
    await writeFile(
      path.join(directory, '.portal-work.json'),
      JSON.stringify({ ...launch, port: 39001, token: 'fixture' }),
    );
    for (const owner of ['old', undefined]) {
      const id = owner ?? 'unowned';
      await new WorkItems(ledgerPath, undefined, owner).update(endpoint, (data) => {
        data.results.push({
          id,
          taskId: 'agent_codex_' + id,
          sceneId: 'room',
          executor: 'codex',
          status: 'done',
          title: id,
          summary: id,
          at: 1,
        });
      });
    }
    await network.collectResults();
    expect(sent).toEqual([]);
    expect((await network.snapshot()).results?.entries).toEqual([]);
    subject = 'old';
    await network.collectResults();
    await network.collectResults();
    expect(sent).toEqual(['old:old']);
    expect((await new WorkItems(ledgerPath).read(endpoint)).results[0].delivered).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('resumes scheduled Work notifications after reload without resending accepted events', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-old-retry-'));
  const endpoint = 'shared';
  const launch = { pid: 7, nonce: 'local' };
  const sent: string[] = [];
  const ledgerPath = path.join(directory, 'work-projects', 'items');
  const desktop = () => {
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => ({ directory, endpoint, pid: launch.pid }),
      async (_, init) => {
        sent.push(JSON.parse(String(init?.body)).event_id);
        return Response.json({ delivered: true });
      },
    );
    network.readTasks = async () => ({ endpoint, tasks: [] });
    return network;
  };
  try {
    await writeFile(path.join(directory, '.portal-ready.json'), JSON.stringify(launch));
    await writeFile(
      path.join(directory, '.portal-work.json'),
      JSON.stringify({ ...launch, port: 39001, token: 'fixture' }),
    );
    for (const title of ['workflow', 'handoff', 'question']) {
      const created = await desktop().handle(
        new Request('beings://desktop/api/work/items', {
          method: 'POST',
          headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
          body: JSON.stringify({ title }),
        }),
      );
      expect(created.ok).toBe(true);
    }
    await new WorkItems(ledgerPath).update(endpoint, (data) => {
      const callback = { delivered: false, error: 'lost response', retryAt: Date.now() - 1 };
      const sceneId = 'room',
        taskId = 'agent_codex_unknown';
      const [workflow, handoff, question] = data.items;
      workflow.workflow = {
        sceneId,
        workerTaskId: taskId,
        reviewError: 'review unavailable',
        callback,
      };
      handoff.handoff = {
        id: 'review',
        sceneId,
        executor: 'being',
        instruction: 'check',
        kind: 'review',
        status: 'armed',
        callback: { ...callback, resultId: 'unknown' },
      };
      question.questions = [
        {
          id: 'answer',
          prompt: 'ready?',
          options: [],
          status: 'answered',
          answer: 'yes',
          resume: { sceneId, taskId, callback },
        },
      ];
      for (const id of ['unknown', 'fresh', 'preflight'])
        data.results.push({
          id,
          taskId: 'agent_codex_' + id,
          sceneId: 'room',
          executor: 'codex',
          status: 'done',
          title: id,
          summary: id,
          at: 1,
          ...(id !== 'fresh'
            ? {
                delivery: {
                  error: 'unavailable',
                  retryAt: Date.now() - 1,
                  retryBeforeSend: id === 'preflight' || undefined,
                },
              }
            : {}),
        });
    });
    await desktop().collectResults();
    await desktop().collectResults();
    // Independent callbacks read capabilities concurrently. Require exact counts in either order.
    expect([...sent].sort()).toEqual(['agent_codex_unknown:workflow', 'fresh', 'preflight', 'unknown']);
    const saved = await new WorkItems(ledgerPath).read(endpoint);
    const [workflow, handoff, question] = saved.items;
    expect(saved.results.every(result => result.delivered)).toBe(true);
    expect(workflow.workflow?.callback?.delivered).toBe(true);
    // A retry date cannot revive an obsolete handoff or resume an unrelated run.
    expect(handoff.handoff?.callback?.delivered).toBe(false);
    expect(question.questions?.[0].resume?.callback?.delivered).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('rejects stale Work approvals at commit and deletes exactly the last reviewed set', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-review-'));
  const endpoint = 'stable';
  let connectionRevision = 'first';
  let approvalRevision = 'initial';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({endpoint,directory,connectionRevision,approvalRevision}));
  network.readTasks = async () => ({endpoint,tasks:[]});
  const call = async (command:string, input:object) => JSON.parse(await network.context(command+' '+JSON.stringify(input)));
  const approve = vi.fn(async (_title:string, _detail:string) => true);
  network.confirmCommand = approve;
  try {
    const goal = await call('create-goal',{title:'审核范围'});
    const addProject = (name:string) => call('add-project',{name,goal_id:goal.id});
    const {project} = await addProject('资料');
    const addTask = (title:string) => call('create',{title,projectId:project.id});
    const original = await addTask('原任务');
    const direct = await call('create',{title:'单独关联',goalIds:[goal.id]});
    const cascade = () => call('delete-goal',{goal_id:goal.id,deleteProjects:true});
    const remove = () => call('delete-project',{project_id:project.id,deleteTasks:true});
    approve.mockImplementationOnce(async (_,detail) => {
      expect(detail).toContain('删除 3 条');
      for (const row of [goal,project,original,direct]) expect(detail).toContain(row.id);
      expect(detail).toContain('保留并解除目标关联');
      await addProject('后来加入');
      return true;
    });
    await expect(cascade()).rejects.toThrow('重新核对');
    approve.mockImplementationOnce(async () => { await addTask('后来加入'); return true; });
    await expect(remove()).rejects.toThrow('重新核对');
    approve.mockImplementationOnce(async () => {
      await call('rename-project',{project_id:project.id,name:'改名'});
      return true;
    });
    await expect(remove()).rejects.toThrow('重新核对');
    approve.mockImplementationOnce(async () => {
      await call('update-goal',{goal_id:goal.id,outcome:'新版本'});
      return true;
    });
    await expect(cascade()).rejects.toThrow('重新核对');
    approve.mockImplementationOnce(async () => { connectionRevision='second'; return true; });
    await expect(remove()).rejects.toThrow('重新核对');
    approve.mockImplementationOnce(async () => { approvalRevision = 'changed'; return true; });
    await expect(remove()).rejects.toThrow('重新核对');
    const itemDelete = () => call('delete',{item_id:original.id});
    approve.mockImplementationOnce(async () => {
      await call('create',{title:'新子任务',parentId:original.id,projectId:project.id});
      return true;
    });
    await expect(itemDelete()).rejects.toThrow('重新核对');
    approve.mockResolvedValueOnce(false);
    expect(await itemDelete()).toEqual({cancelled:true});
    expect(approve.mock.calls.at(-1)?.[1]).toContain('新子任务');
    approve.mockImplementationOnce(async () => {
      await call('update',{item_id:original.id,description:'只改内容'});
      return true;
    });
    await expect(itemDelete()).rejects.toThrow('重新核对');
    const ephemeral = await addTask('单独删除');
    approve.mockImplementationOnce(async () => {
      expect(await call('delete',{item_id:ephemeral.id})).toEqual({id:ephemeral.id});
      return true;
    });
    await expect(remove()).rejects.toThrow('重新核对');
    const before = await network.snapshot();
    expect(before.items).toHaveLength(4);
    expect(before.projects).toHaveLength(2);
    expect(await cascade()).toEqual({id:goal.id});
    expect(approve.mock.calls.at(-1)?.[1]).toContain('删除 6 条');
    const after = await network.snapshot();
    expect(after.items).toMatchObject([{id:direct.id,goalIds:[]}]);
    expect(after.projects).toHaveLength(0);
    expect(after.goals).toHaveLength(0);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

it('discards Work responses if a different subject takes over the same address', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-subject-'));
  const endpoint = 'shared';
  let subject = 'first';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint, directory, subject }));
  try {
    network.readTasks = async () => {
      subject = 'second';
      return { endpoint, tasks: [] };
    };
    const reply = await network.handle(new Request('beings://desktop/api/work/agents', {
      headers: {'X-Being-Endpoint': endpoint},
    }));
    expect(reply.status).toBe(409);
    network.contactDirectory = async () => {
      subject = 'third';
      return Response.json({ contacts: [] });
    };
    await expect(network.context('contacts')).rejects.toMatchObject({status:409});
  } finally {
    await rm(directory, { recursive:true, force:true });
  }
});

it.each(['sceneId','taskId'] as const)('ignores the previous question receipt after %s changes', async field => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-question-'));
  const endpoint = 'shared';
  const launch = { pid: 7, nonce: 'local' };
  const runtime = { endpoint, directory, pid:launch.pid };
  const sceneId = 'room', taskId = 'agent_codex_question';
  const send = vi.fn(async () => {
    await items.update(endpoint, data => {
      const question = data.items[0].questions![0];
      question.resume = {...question.resume!, [field]:'changed'};
    });
    return Response.json({delivered:true});
  });
  const network = new WorkNetwork(()=>'beings://desktop/', () => runtime, send);
  const items = network['state'].items;
  network.sceneIds = () => [sceneId];
  network.readTasks = async () => ({endpoint,tasks:[]});
  try {
    await writeFile(path.join(directory,'.portal-ready.json'),JSON.stringify(launch));
    await writeFile(path.join(directory,'.portal-work.json'),JSON.stringify({...launch,port:39001,token:'fixture'}));
    await network.context('create '+JSON.stringify({title:'Question'}));
    await items.update(endpoint, data => {
      const item = data.items[0];
      item.runIds.push(taskId);
      item.questions = [{id:'answer',prompt:'ready?',options:[],status:'answered',answer:'yes',resume:{sceneId,taskId}}];
    });
    await network.collectResults();
    expect(send).toHaveBeenCalledTimes(1);
    const resume = (await items.read(endpoint)).items[0].questions![0].resume!;
    expect(resume[field]).toBe('changed');
    expect(resume.callback).toBeUndefined();
  } finally {
    await rm(directory, {recursive:true,force:true});
  }
});
