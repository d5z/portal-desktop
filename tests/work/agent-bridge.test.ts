import { pendingTurn } from '../../desktop/main/work/runs/continuation';
import { expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import { ManagedCLI } from '../../desktop/main/agent-bridge/managed-cli';
import { AgentBridge, mergeProjects } from '../../desktop/main/agent-bridge/registry';
import { AgentError } from '../../desktop/main/agent-bridge/protocol';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { CodexAdapter, codexDetail } from '../../desktop/main/agent-bridge/codex';
import { JsonRpcError, JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { DeepSeekAdapter, deepseekDetail } from '../../desktop/main/agent-bridge/deepseek';
import { workOutputDirectoryPrompt } from '../../desktop/shared/work/prompts';
import { WorkNetwork } from '../../desktop/main/work/network';
import { newWorkItem, recordPlanChange, WorkItems } from '../../desktop/main/work/items';
import { WorkRequestTooLarge } from '../../desktop/shared/work/request-size';
import { workExecutors, workSessionTransport } from '../../desktop/shared/work/transport';
function adapter(id: string): AgentAdapter {
  return { id, name: id, status: async () => ({ id, name: id, available: true }), list: async () => ({ projects: [], tasks: [] }),
    start: vi.fn(async () => 'native-1'), send: vi.fn(async () => {}), cancel: vi.fn(async () => {}), read: vi.fn(async () => ({ taskId: `agent_${id}_native-1`, steps: [] })), close: vi.fn() };
}
it.skipIf(process.platform !== 'win32')('opens the native app-server from a Windows npm Codex install', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-npm-codex-'));
  const shim = path.join(directory, 'codex.cmd');
  const target = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const binary = path.join(directory, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${process.arch}`, 'vendor', target, 'codex', 'codex.exe');
  const start = vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(() => {});
  const request = vi.spyOn(JsonRpcProcess.prototype, 'request').mockResolvedValue({});
  vi.stubEnv('PATH', directory);
  vi.stubEnv('TOWN_CODEX_CLI', undefined);
  try {
    await mkdir(path.dirname(binary), { recursive: true });
    await writeFile(shim, '@echo off\r\nexit /b 1');
    await writeFile(binary, 'native app-server fixture');
    for (const codex of [new CodexAdapter(), new CodexAdapter([shim])]) {
      await codex.probe();
      expect(start.mock.lastCall?.slice(0, 2)).toEqual([binary, ['app-server']]);
      codex.close();
    }
  } finally {
    vi.unstubAllEnvs();
    request.mockRestore();
    start.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});
it('routes independent executors and starts them concurrently without nesting', async () => {
  const a = adapter('codex'), b = adapter('deepseek');
  let finish!: () => void;
  a.start = vi.fn(() => new Promise<string>(resolve => { finish = () => resolve('a'); }));
  const bridge = new AgentBridge([a, b]);
  const first = bridge.start('codex', '/project-a', 'A');
  const modelSelection = { provider: 'deepseek-account', model: 'test-model' };
  expect(await bridge.start('deepseek', '/project-b', 'B', modelSelection)).toEqual({ task_id: 'agent_deepseek_native-1' });
  finish(); expect(await first).toEqual({ task_id: 'agent_codex_a' });
  expect(b.start).toHaveBeenCalledWith('/project-b', 'B', modelSelection);
});
it('keeps one failed adapter from hiding healthy sources', async () => {
  const a = adapter('codex'), b = adapter('deepseek');
  a.list = async () => { throw new AgentError('Disconnected'); };
  const result = await new AgentBridge([a, b]).snapshot();
  expect(result.agents.map(a => a.available)).toEqual([false, true]);
  a.status = async () => { throw new AgentError('Discovery failed'); };
  expect((await new AgentBridge([a, b]).snapshot()).agents).toMatchObject([{ available: false, message: 'Discovery failed' }, { available: true }]);
});
it('diagnoses local connections independently and persists read-only execution policy', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-agent-settings-'));
  const file = path.join(directory, 'connections.json');
  const codex = new CodexAdapter([process.execPath]);
  const deepseek = adapter('deepseek');
  const probe = vi.fn(async () => { throw new Error('private transport details'); });
  codex.probe = async () => ({ name: 'Codex App Server', version: '1.2.3', loginCommand: "'/fixture/codex' 'login'" });
  codex.permissionMode = () => 'full-access';
  deepseek.probe = probe;
  const bridge = new AgentBridge([codex, deepseek], file);
  codex.executionEnabled = () => bridge.executionEnabled('codex');
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint: '' }));
  network.bridge = bridge;
  network.readTasks = async () => ({ endpoint: '', tasks: [] });
  const request = (resource = '', method = 'GET', body?: object, origin = 'beings://desktop') => network.handle(new Request(`beings://desktop/api/work/agents${resource}`, {
    method, headers: { Origin: origin, 'X-Being-Endpoint': '', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([
      { id: 'internal', diagnostic: 'unavailable' },
      { id: 'codex', available: true, enabled: true, runtime: { version: '1.2.3', loginCommand: "'/fixture/codex' 'login'" } },
      { id: 'deepseek', diagnostic: 'error' },
    ]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect((await request('/codex', 'PATCH', { enabled: false }, 'https://foreign.test')).status).toBe(403);
    expect((await request('/codex', 'PATCH', { enabled: 'false' })).status).toBe(400);
    expect((await request('/codex','PATCH',{approvalMode:'manual'})).status).toBe(400);
    expect((await request('/codex','PATCH',{inheritApprovals:true,enabled:true})).status).toBe(400);
    expect((await request('/codex','PATCH',{permission:'unsupported'})).status).toBe(400);
    expect((await request('/codex','PATCH',{permission:'ask'},'https://foreign.test')).status).toBe(403);
    expect((await request('/codex','PATCH',{permission:'full-access',enabled:true})).status).toBe(400);
    expect((await request('/internal','PATCH',{permission:'auto-review'})).status).toBe(400);
    expect((await request('/internal','PATCH',{permission:'supervised'})).status).toBe(200);
    expect((await request('/codex','PATCH',{permission:'ask'})).status).toBe(200);
    const saved = await request('/codex', 'PATCH', { enabled: false });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ id: 'codex', enabled: false });
    await expect(bridge.start('codex', '/project', 'task')).rejects.toMatchObject({ status: 403 });
    await expect(codex.native(new Request('beings://codex/project/create', { method: 'POST', body: JSON.stringify({ name: 'Blocked' }) }))).rejects.toMatchObject({ status: 403 });
    const reopened = new AgentBridge([codex, deepseek], file);
    await reopened.loadSettings();
    expect(reopened.executionEnabled('codex')).toBe(false);
    expect(reopened.executionEnabled('deepseek')).toBe(true);
    expect(reopened.permissionSettings('internal').permission).toBe('supervised');
    expect(codex.permission()).toBe('ask');
    await reopened.setPermission('codex','follow');
    expect(codex.permission()).toBe('follow');
    await writeFile(file, JSON.stringify(['deepseek']));
    await reopened.loadSettings();
    expect(reopened.executionEnabled('deepseek')).toBe(false);
    expect(reopened.permissionSettings('internal').permission).toBe('follow');
    await writeFile(file, JSON.stringify({disabled:[],permissions:{internal:'supervised',codex:'unknown'}}));
    await expect(reopened.loadSettings()).rejects.toThrow();
    expect(reopened.permissionSettings('internal').permission).toBe('supervised');
    expect(reopened.executionEnabled('codex')).toBe(false);
    expect((await request()).headers.get('Content-Type')).toMatch(/^application\/json/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
it('preserves request-based receipts for other adapters', () => {
  const runPolicy = { inheritedFrom:'Sample', reviewer:'manual', approvalPolicy:'ask', sandbox:'container', networkAccess:true } as const;
  expect(pendingTurn('sample:1',{requestId:'req',runPolicy})).toEqual({requestId:'req',runPolicy});
});
it('follows Being for new and resumed Codex turns and rejects unverified policy', async () => {
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'town-codex-policy-')));
  const thread = { id: 'local', cwd, createdAt: 1, updatedAt: 1, status: { type: 'idle' }, preview: 'Task' };
  const workspace = {
    type: 'workspaceWrite', writableRoots: [cwd], networkAccess: true,
    excludeTmpdirEnvVar: true, excludeSlashTmp: false,
  };
  let mismatch: 'reviewer' | 'network' | 'sandbox' | 'roots' | undefined;
  const turns: object[] = [];
  const adapter = new CodexAdapter([process.execPath]);
  adapter.permissionMode = () => 'full-access';
  const bridge = new AgentBridge([adapter], path.join(cwd, 'connections.json'));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: cwd, endpoint: 'being' }));
  network.bridge = bridge;
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint: 'being', tasks: [] });
  const call = async (path: string, body?: object) => {
    const response = await network.handle(new Request('beings://desktop/api/' + path, {
      method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': 'being', 'X-Work-Scene': 'scene' }, body: body && JSON.stringify(body),
    }));
    const result = await response.json();
    if (!response.ok) throw Error(JSON.stringify(result));
    return result;
  };
  const start = vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(() => {});
  const socket = vi.spyOn(JsonRpcProcess.prototype, 'openSocket').mockRejectedValue(Error('isolated'));
  const rpc = vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async (method, params) => {
    const input = params as Record<string, unknown>;
    switch (method) {
      case 'project/list': return { data: [{id:'project', name:'project', roots:[{path:cwd}]}], nextCursor: null } as never;
      case 'thread/list': return { data: turns.length ? [thread] : [], nextCursor: null } as never;
      case 'thread/turns/list': return { data: input.limit === 1 ? turns.slice(-1) : turns, nextCursor: null } as never;
      case 'thread/read': return { thread } as never;
      case 'thread/start': case 'thread/resume': {
        const sandbox = mismatch === 'sandbox' || input.sandbox === 'danger-full-access'
          ? { type:'dangerFullAccess' }
          : input.sandbox === 'read-only'
            ? { type:'readOnly', networkAccess: mismatch === 'network' }
            : { ...workspace, ...(mismatch === 'network' && { networkAccess: undefined }),
                ...(mismatch === 'roots' && { writableRoots: [42] }) };
        return { thread, approvalPolicy: input.approvalPolicy,
          approvalsReviewer: mismatch === 'reviewer' ? 'user' : input.approvalsReviewer, sandbox } as never;
      }
      case 'turn/start': {
        thread.updatedAt++;
        const turn = { id: 'turn' + turns.length, status: 'completed', startedAt: Date.now()/1000, completedAt: Date.now()/1000,
          items: [{ type:'userMessage', content: input.input }, { type:'agentMessage', text:'done' }] };
        turns.push(turn);
        return { turn } as never;
      }
      default: return {} as never;
    }
  });
  try {
    await call('subagent/projects', { directory: cwd });
    const { task_id } = await call('subagent/tasks', { executor:'codex', workdir: cwd, brief: 'first', scene_id:'scene' });
    await network.collectResults();
    expect(rpc).toHaveBeenCalledWith('thread/start', expect.objectContaining({ approvalPolicy:'never', sandbox:'danger-full-access' }));
    expect(rpc).toHaveBeenCalledWith('turn/start', expect.objectContaining({ approvalPolicy:'never', sandboxPolicy:{type:'dangerFullAccess'} }));
    await call('subagent/tasks/' + task_id + '/messages', { message: 'second' });
    await network.collectResults();
    expect(rpc).toHaveBeenCalledWith('thread/resume',{threadId:'local',approvalPolicy:'never',sandbox:'danger-full-access'});
    const renderer = workExecutors('being', 'scene', (url, init) => network.native(new Request(url, init))).codex;
    await renderer.send('local', 'third');
    await network.collectResults();
    const history = await call('subagent/tasks/' + task_id);
    expect(history.turns.map((row: { task: { runPolicy: unknown } }) => row.task.runPolicy)).toEqual(
      Array(3).fill({inheritedFrom:'Being',reviewer:'none',approvalPolicy:'never',sandbox:'danger-full-access',networkAccess:true})
    );
    await bridge.setPermission('codex','auto-review');
    await renderer.send('local','online');
    expect(rpc).toHaveBeenCalledWith('turn/start', expect.objectContaining({ approvalsReviewer:'auto_review', sandboxPolicy: { ...workspace } }));
    workspace.networkAccess = false;
    const offline = await adapter.send('local','offline');
    expect(offline.runPolicy.networkAccess).toBe(false);
    expect(rpc).toHaveBeenCalledWith('turn/start', expect.objectContaining({ approvalsReviewer:'auto_review', sandboxPolicy: workspace }));
    for (mismatch of ['reviewer', 'network', 'sandbox', 'roots'] as const) {
      await expect(renderer.send('local','rejected')).rejects.toThrow('无法确认 Codex');
    }
    await bridge.setPermission('codex','ask');
    mismatch = 'network';
    await expect(renderer.send('local','read only')).rejects.toThrow('无法确认 Codex');
    mismatch = undefined;
    const native = (body: object) => adapter.native(new Request('beings://codex/turn/start', { method:'POST', body:JSON.stringify({threadId:'local',input:[],...body}) }));
    await expect(native({ approvalsReviewer:'auto_review', approvalPolicy:'on-request', sandboxPolicy:workspace })).rejects.toMatchObject({status:400});
    await expect(native({})).rejects.toMatchObject({status:409});
    await bridge.setPermission('codex','full-access');
    await adapter.native(new Request('beings://codex/thread/resume',{method:'POST',body:JSON.stringify({threadId:'local'})}));
    await bridge.setPermission('codex','ask');
    await expect(native({})).rejects.toMatchObject({status:409});
    expect(turns).toHaveLength(5);
    await bridge.setPermission('codex','full-access');
    adapter.permissionMode = () => 'supervised';
    await expect(adapter.send('local','blocked')).rejects.toMatchObject({status:409});
  } finally {
    adapter.close(); start.mockRestore(); socket.mockRestore(); rpc.mockRestore();
    await rm(cwd, { recursive: true, force: true });
  }
});
it('uses registered model catalogs for Being, task edits and session starts', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-models-')));
  const endpoint = 'fixture';
  const groups = [{ id: '', name: 'Local', models: [{ id: 'small', name: 'Small' }] }];
  const local = adapter('local-cli');
  local.models = vi.fn(async () => groups);
  const capable = [local, adapter('codex'), adapter('deepseek')];
  for (const agent of capable) agent.status = async () => ({ id: agent.id, name: agent.name, available: true, capabilities: { models: true } });
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  network.bridge = new AgentBridge([...capable, adapter('fixed')]);
  network.readTasks = async () => ({ endpoint, tasks: [] });
  network.sceneIds = () => ['scene'];
  const transport: typeof fetch = (url, init) => network.handle(new Request(url, init));
  const request = (path: string, input: object, method = 'POST') => transport(`beings://desktop/api/${path}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  try {
    const { signal } = new AbortController();
    expect(JSON.parse(await network.context('models {"executor":"local-cli"}', signal))).toEqual({ groups });
    expect(local.models).toHaveBeenCalledExactlyOnceWith(signal);
    await expect(network.context('models {"executor":"missing"}')).rejects.toMatchObject({ status: 400 });
    const modelSelection = { model: 'small' };
    const response = await request('work/items', { title: 'Review', executor: local.id, modelSelection });
    expect(response.status).toBe(201);
    const item = await response.json();
    expect(item.modelSelection).toEqual(modelSelection);
    const edit = (input: object) => request(`work/items/${item.id}`, input, 'PATCH');
    expect(await (await edit({ title: 'Revised' })).json()).toMatchObject({ modelSelection });
    expect((await edit({ modelSelection: { model: 'other' } })).status).toBe(200);
    expect((await edit({ executor: 'fixed', modelSelection })).status).toBe(400);
    expect((await edit({ executor: 'deepseek', modelSelection })).status).toBe(400);
    expect((await edit({ executor: 'codex', modelSelection: { model: 'small', provider: 'account' } })).status).toBe(400);
    expect(await (await edit({ executor: 'fixed' })).json()).not.toHaveProperty('modelSelection');
    for (const executor of ['internal', 'fixed', 'missing']) {
      const rejected = await request('subagent/tasks', { executor, scene_id: 'scene', brief: 'Review', modelSelection });
      expect(rejected.status).toBe(400);
    }
    const session = workSessionTransport(local.id, endpoint, 'scene', transport);
    expect(await session.start('', 'Review', modelSelection)).toEqual({ task_id: 'agent_local-cli_native-1' });
    expect(local.start).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'Review', modelSelection, expect.any(Function), true);

    const input = await (await request('work/items', { title: 'Input', stage: 'done' })).json();
    const report = await (await request('work/items', { title: 'Report', executor: local.id, modelSelection })).json();
    expect((await request(`work/items/${report.id}/automation`, {
      scene_id: 'scene', dependsOn: [input.id], wakeup: { kind: 'dependencies', executor: local.id, instruction: 'Use the input' },
    })).ok).toBe(true);
    vi.mocked(local.start).mockResolvedValueOnce('native-report');
    await network.collectResults();
    expect(local.start).toHaveBeenLastCalledWith(expect.any(String), expect.stringContaining('Use the input'), modelSelection, expect.any(Function), true);
  } finally {
    network.bridge.close();
    await rm(directory, { recursive: true, force: true });
  }
});
it('installs only a registered executor from the trusted settings route and refreshes availability', async ({ onTestFinished }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-install-'));
  onTestFinished(() => rm(directory, { recursive:true, force:true }));
  let available = false;
  const agv = {
    ...adapter('agv'),
    cli: new ManagedCLI(directory, async dir => dir && available
      ? {program: process.execPath, args: ['-e', 'console.log("1.2.3")', '--'], env: process.env} : undefined, () => false),
  };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  agv.status = async () => ({ id: agv.id, name: agv.name, available });
  const install = vi.fn(async () => { await gate; available = true; })
    .mockRejectedValueOnce(new AgentError('发布服务暂时不可用。', 503, 'Release unavailable', 'text/plain'));
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: '/unused', endpoint: '' }));
  network.readTasks = async () => ({ endpoint: '', tasks: [] });
  network.bridge = new AgentBridge([agv], undefined, { agv: install });
  const request = (resource = '', method = 'GET', origin = 'beings://desktop') => network.handle(new Request(`beings://desktop/api/work/agents${resource}`, {
    method, headers: { Origin: origin, 'X-Being-Endpoint': '' },
  }));
  expect((await request('/agv/install', 'POST', 'https://foreign.test')).status).toBe(403);
  expect((await request('/missing/install', 'POST')).status).toBe(400);
  const rejected = await request('/agv/install', 'POST');
  expect(rejected.status).toBe(503);
  expect(rejected.headers.get('Content-Type')).toBe('text/plain');
  expect(await rejected.text()).toBe('Release unavailable');
  const initial = await (await request()).json();
  expect(initial[1]).toMatchObject({ available: false, canInstall: true, installing: false });
  const installs = [request('/agv/install', 'POST'), request('/agv/install', 'POST')];
  const during = await (await request()).json();
  expect(during[1]).toMatchObject({ available: false, installing: true });
  release();
  expect((await Promise.all(installs)).map(response => response.status)).toEqual([201, 201]);
  expect(install).toHaveBeenCalledTimes(2);
  expect((await (await request()).json())[1]).toMatchObject({ available: true, canInstall: false, installing: false });
  expect((await request('/agv/install', 'POST')).status).toBe(409);
});
it('merges the same project directory while preserving the local registration', () => {
  const p = { id: 'local', name: 'A', directory: '/A', createdAt: 1 };
  const distinct = { ...p, id: 'posix', directory: '/a' };
  const drive = { ...p, id: 'drive', directory: 'C:/Work/Project' };
  const share = { ...p, id: 'share', directory: String.raw`\\server\Share\Project` };
  const reported = [p, drive, share].map((project, i) => ({ ...project, id: `native-${i}`, directory: [
    '/A/', String.raw`\\?\c:\work\project`, String.raw`\\?\UNC\Server\share\project`,
  ][i] }));
  expect(mergeProjects([p, drive, share], [...reported, distinct])).toEqual([p, drive, share, distinct]);
});
it.each(['legacy', 'modern', 'no-create', 'invalid-params'])('starts and lists Codex through supported %s RPCs', async variant => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'work-codex-compat-'));
  const thread = { id: 'thread', cwd, preview: 'Fixture history', createdAt: 1, updatedAt: 2, status: { type: 'idle' },
    ...(variant === 'modern' && { projectId: 'native-project' }) };
  const turn = { id: 'turn', status: 'completed', startedAt: 1, completedAt: 2, items: [{ type: 'agentMessage', id: 'msg', text: 'done' }] };
  let rpc: JsonRpcProcess;
  const start = vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(function (this: JsonRpcProcess) { rpc = this; });
  const request = vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async (method, params) => {
    switch (method) {
      case 'project/list':
        if (variant === 'legacy') throw new JsonRpcError({ code: -32600, message: 'Invalid request: unknown variant `project/list`, expected `thread/list`' });
        if (variant === 'invalid-params') throw new JsonRpcError({ code: -32600, message: 'Invalid request: invalid type for project/list' });
        return { data: variant === 'modern' ? [{ id: 'native-project', name: 'Fixture', createdAt: 1, roots: [{ path: cwd }] }] : [] } as never;
      case 'project/create': throw new JsonRpcError({ code: -32601, message: 'Method not found' });
      case 'thread/list': return { data: [thread], nextCursor: null } as never;
      case 'thread/read': return { thread } as never;
      case 'thread/start': return { thread, approvalPolicy:'never',sandbox:{type:'dangerFullAccess'} } as never;
      case 'thread/turns/list':
        if (variant === 'legacy') expect(params).not.toHaveProperty('itemsView');
        return { data: [turn], nextCursor: null } as never;
      case 'turn/start': return { turn: { ...turn, status: 'inProgress' } } as never;
      case 'thread/backgroundTerminals/clean':
        if (variant === 'legacy') throw new JsonRpcError({ code: -32600, message: 'Invalid request: unknown variant `thread/backgroundTerminals/clean`, expected `turn/interrupt`' });
        return {} as never;
      default: return {} as never;
    }
  });
  const codex = new CodexAdapter([process.execPath]);
  codex.permissionMode = () => 'full-access';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: cwd, endpoint: 'being' }));
  network.bridge = new AgentBridge([codex]);
  network.readTasks = async () => ({ endpoint: 'being', tasks: [] });
  const failed: { url: string; response: Response }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const request = new Request(url, init);
    const response = await network.native(request);
    if (!response.ok) failed.push({ url: request.url, response: response.clone() });
    return response;
  };
  try {
    expect((await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': 'being' }, body: JSON.stringify({ directory: cwd }),
    }))).status).toBe(201);
    const renderer = workExecutors('being', undefined, fetcher).codex;
    if (variant === 'invalid-params') {
      await expect(codex.list()).rejects.toMatchObject({ code: -32600 });
      await expect(renderer.start(cwd, 'fixture')).rejects.toThrow('invalid type');
      expect(request.mock.calls.some(([method]) => method === 'thread/start')).toBe(false);
      expect(failed[0].response.status).toBe(502);
      expect(await failed[0].response.json()).toEqual({ code: -32600, message: 'Invalid request: invalid type for project/list' });
      return;
    }
    await codex.probe();
    const snapshot = await codex.list(new Set([thread.id]));
    expect(snapshot.projects[0]).toMatchObject({ directory: cwd });
    expect(snapshot.tasks[0]).toMatchObject({ nativeId: thread.id, status: 'done', projectId: snapshot.projects[0].id });
    expect((await codex.list()).projects[0].id).toBe(snapshot.projects[0].id);
    expect((await codex.read(thread.id)).turns?.[0].task.status).toBe('done');
    await expect(codex.start(cwd, 'fixture')).resolves.toBe(thread.id);
    await expect(codex.cancel(thread.id)).resolves.toBeUndefined();
    rpc!.notification('turn/completed', { threadId: thread.id, turn: { ...turn, items: [] } });
    await expect(renderer.start(cwd, 'fixture')).resolves.toBe(thread.id);
    await expect(renderer.cancel(thread.id, turn.id)).resolves.toBeUndefined();
    expect(request.mock.calls.filter(([method]) => method === 'turn/interrupt')).toHaveLength(2);
    const starts = request.mock.calls.filter(([method]) => method === 'thread/start');
    expect(starts).toHaveLength(2);
    for (const [, params] of starts) {
      expect(params).toMatchObject({ cwd, ephemeral: false });
      if (variant === 'modern') expect(params).toHaveProperty('projectId', 'native-project');
      else expect(params).not.toHaveProperty('projectId');
    }
    if (variant === 'legacy') expect(request.mock.calls.some(([method]) => method === 'project/create')).toBe(false);
    const expected = variant === 'legacy' ? [
      ['beings://codex/project/list', -32600, 'Invalid request: unknown variant `project/list`, expected `thread/list`'],
    ] : variant === 'no-create' ? [['beings://codex/project/create', -32601, 'Method not found']] : [];
    expect(await Promise.all(failed.map(async ({ url, response }) => {
      expect(response.status).toBe(502);
      expect(response.headers.get('Content-Type')).toMatch(/^application\/json/);
      const { code, message } = await response.json();
      return [url, code, message];
    }))).toEqual(expected);
  } finally { codex.close(); start.mockRestore(); request.mockRestore(); await rm(cwd, { recursive: true, force: true }); }
});
it('converts Codex history into independent turns with tool details and errors', () => {
  const result = codexDetail({ id: 'native', name: null, preview: '', cwd: '/a', projectId: null, createdAt: 1, updatedAt: 2, status: { type: 'idle' }, turns: [
    { id: 'one', status: 'completed', startedAt: 1, completedAt: 2, items: [{ id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'A' }] }, { id: 't', type: 'commandExecution', command: 'echo A', status: 'completed', aggregatedOutput: 'A' }, { id: 'm', type: 'agentMessage', text: 'Done' }] },
    { id: 'two', status: 'failed', startedAt: 3, completedAt: 4, items: [], error: { message: 'Quota' } },
  ] });
  expect(result.turns?.map(t => t.task.status)).toEqual(['done', 'failed']);
  expect(result.turns?.[0].steps.map(s => s.kind)).toEqual(['started', 'tool', 'tool-result', 'message']);
  expect(result.turns?.[1].task.error).toBe('Quota');
});
it('treats terminal errors as failures even with completion markers in Codex and DeepSeek', () => {
  const error = { message: 'HTTP 403 Forbidden' };
  const codex = codexDetail({
    id: 'native', name: null, preview: '', cwd: '/a', createdAt: 1, updatedAt: 2, status: { type: 'idle' },
    turns: [{ id: 'one', status: 'completed', startedAt: 1, completedAt: 2, items: [], error }],
  });
  expect(codex.turns?.[0].task).toMatchObject({ status: 'failed', error: error.message });
  for (const kind of ['completed', 'error']) {
    const deepseek = deepseekDetail('native', [
      { event: { type: 'turn/start', seq: 1, time: 1, data: {} } },
      { event: { type: 'turn/end', seq: 2, time: 2, data: { reason: { kind, error } } } },
    ]);
    expect(deepseek.turns?.[0].task).toMatchObject({ status: 'failed', error: error.message });
  }
});
it('keeps Computer Use completion metadata out of the Codex transcript', () => {
  const marker = '::browser-complete{title="Verified desktop playback refinements"}';
  const example = `\`\`\`text\n${marker}\n\`\`\``;
  const result = codexDetail({ id: 'native', name: null, preview: '', cwd: '/a', projectId: null, createdAt: 1, updatedAt: 2, status: { type: 'idle' }, turns: [
    { id: 'one', status: 'completed', startedAt: 1, completedAt: 2, items: [
      { id: 'request', type: 'userMessage', content: [{ type: 'text', text: marker }] },
      { id: 'progress', type: 'agentMessage', phase: 'commentary', text: 'Checking playback.' },
      { id: 'example', type: 'agentMessage', phase: 'commentary', text: example },
      { id: 'playback', type: 'mcpToolCall', tool: 'js', status: 'completed' },
      { id: 'completion', type: 'agentMessage', phase: 'commentary', text: marker },
      { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'Playback verified.' },
    ] },
  ] });
  expect(result.turns?.[0].steps.map(step => [step.kind, step.itemId ?? step.callId])).toEqual([
    ['started', 'request'], ['message', 'progress'], ['message', 'example'],
    ['tool', 'playback'], ['tool-result', 'playback'], ['message', 'reply'],
  ]);
  expect(result.turns?.[0].steps[0].input).toBe(marker);
  expect(result.turns?.[0].steps[2].output).toBe(example);
});
it('confirms a detached Codex turn only after acquiring its thread, without starting a new turn', async () => {
  const codex = new CodexAdapter([process.execPath]);
  let loaded = false;
  let busy = true;
  const turn = { id: 'old', status: 'interrupted', startedAt: 1, completedAt: null, items: [] };
  const thread = () => ({ thread: { id: 'owned', status: { type: loaded ? 'idle' : 'notLoaded' }, turns: [turn] } });
  const start = vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(() => {});
  const connect = vi.spyOn(JsonRpcProcess.prototype, 'openSocket').mockRejectedValue(new Error('private server'));
  const notify = vi.spyOn(JsonRpcProcess.prototype, 'notify').mockImplementation(() => {});
  const request = vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async method => {
    if (method === 'thread/read') return thread() as never;
    if (method === 'thread/resume') {
      if (busy) throw new Error('already has an active writer');
      loaded = true;
      return thread() as never;
    }
    if (method === 'thread/turns/list') return { data: [turn], nextCursor: null } as never;
    if (method === 'thread/unsubscribe') loaded = false;
    return {} as never;
  });
  try {
    await expect(codex.reconcileDetached('owned')).rejects.toThrow('active writer');
    busy = false;
    expect((await codex.reconcileDetached('owned'))?.turns?.[0].task.status).toBe('interrupted');
    expect(loaded).toBe(false);
    expect(request.mock.calls.filter(([method]) => method === 'thread/unsubscribe')).toHaveLength(1);
    expect(request.mock.calls.some(([method]) => method === 'turn/start')).toBe(false);
  } finally {
    codex.close(); request.mockRestore(); notify.mockRestore(); connect.mockRestore(); start.mockRestore();
  }
});

it('keeps an acknowledged Codex turn running while native history catches up', async () => {
  const adapter = new CodexAdapter([process.execPath]);
  adapter.permissionMode = () => 'full-access';
  const thread = { id: 'owned', cwd: '/fixture', turns: [], createdAt: 1, updatedAt: 1, status: { type: 'idle' } };
  const turn = { id: 'new', status: 'inProgress', startedAt: 1, completedAt: null, items: [] };
  let history: 'unavailable' | 'live' | 'interrupted' | 'failed' = 'unavailable';
  let rpc!: JsonRpcProcess;
  const start = vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(function (this: JsonRpcProcess) { rpc = this; });
  const connect = vi.spyOn(JsonRpcProcess.prototype, 'openSocket').mockRejectedValue(new Error('private server'));
  const request = vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async (method, params) => {
    switch (method) {
      case 'thread/start': return { thread, approvalPolicy:'never',sandbox:{type:'dangerFullAccess'} } as never;
      case 'thread/read':
        if ((params as { includeTurns?: boolean }).includeTurns) {
          if (history === 'unavailable') throw new JsonRpcError({ code: -32601, message: 'list_turns is not supported yet' });
          return { thread: { ...thread, turns: [{ ...turn, id: 'previous', status: 'completed', completedAt: 1 }, turn] } } as never;
        }
        return { thread } as never;
      case 'project/list': return { data: [], nextCursor: null } as never;
      case 'thread/list': return { data: [thread], nextCursor: null } as never;
      case 'turn/start': return { turn } as never;
      case 'thread/turns/list':
        if (history === 'unavailable' || history === 'live') throw new JsonRpcError({ code: -32601, message: 'list_turns is not supported yet' });
        return { data: [{ ...turn, status: history, completedAt: history === 'failed' ? 2 : null }], nextCursor: null } as never;
      default: return {} as never;
    }
  });
  try {
    await adapter.start(thread.cwd, 'fixture', undefined, undefined, true);
    const expected = 'agent_codex_owned:new';
    const list = async () => (await adapter.list(new Set([thread.id]))).tasks[0];
    expect(await list()).toMatchObject({ status: 'running', activeTurnId: expected, latestTurnId: expected });
    expect((await adapter.read(thread.id)).turns?.at(-1)?.task).toMatchObject({ id: expected, status: 'running' });
    history = 'live';
    expect((await adapter.read(thread.id)).turns?.map(row => row.task.status)).toEqual(['done', 'running']);
    history = 'interrupted';
    expect((await adapter.read(thread.id)).turns?.at(-1)?.task.status).toBe('running');
    history = 'failed';
    rpc.notification('turn/completed', { threadId: thread.id, turn: { ...turn, status: 'failed' } });
    expect(await list()).toMatchObject({ status: 'failed', latestTurnId: expected });
    expect((await adapter.read(thread.id)).turns?.at(-1)?.task.status).toBe('failed');
  } finally { adapter.close(); request.mockRestore(); connect.mockRestore(); start.mockRestore(); }
});

it('does not report a detached Codex turn as interrupted without a recorded end', () => {
  const thread = { id: 'native', name: null, preview: '', cwd: '/a', projectId: null, createdAt: 1, updatedAt: 2,
    status: { type: 'notLoaded' }, turns: [
      { id: 'one', status: 'interrupted', startedAt: 1, completedAt: 2, items: [] },
      { id: 'two', status: 'interrupted', startedAt: 3, completedAt: null, items: [] },
    ] };
  expect(codexDetail(thread).turns?.map(t => t.task.status)).toEqual(['interrupted', 'unknown']);
  expect(codexDetail({ ...thread, status: { type: 'active' } }).turns?.map(t => t.task.status)).toEqual(['interrupted', 'running']);
  thread.turns[1].status = 'completed';
  thread.turns[1].completedAt = 4;
  expect(codexDetail(thread).turns?.map(t => t.task.status)).toEqual(['interrupted', 'done']);
});
it('retains DeepSeek user messages, tool calls and native terminal status', () => {
  const events = [ ['turn/start', { turn: 1 }], ['user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'B' }] }], ['tool/call', { callId: 't', name: 'write', arguments: '{}' }], ['tool/result', { message: { toolCallId: 't', content: [{ type: 'text', text: 'B' }], isError: false } }], ['assistant/message', { message: { content: [{ type: 'text', text: 'Done B' }] } }], ['turn/end', { reason: { kind: 'completed' } }]];
  const result = deepseekDetail('b', events.map(([type, data], seq) => ({ event: { type: type as string, data, seq, time: seq + 1 } })));
  expect(result.turns?.[0].task).toMatchObject({ status: 'done', userMessage: 'B', nativeId: 'b' });
  expect(result.turns?.[0].steps.at(-1)?.output).toBe('Done B');
});
it('preserves native HTTP failure body and rejects a foreign renderer origin', async () => {
  const a = adapter('deepseek'); a.native = async () => new Response('raw upstream failure', { status: 429, headers: { 'Content-Type': 'text/plain' } });
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ endpoint: 'one', directory: '/tmp' })); network.bridge = new AgentBridge([a]);
  const request = (origin: string) => new Request('beings://deepseek/api/session/prompt', { method: 'POST', headers: { Origin: origin, 'X-Being-Endpoint': 'one' }, body: '{}' });
  expect((await network.native(request('https://evil.test'))).status).toBe(403);
  const response = await network.native(request('beings://desktop'));
  expect(response.status).toBe(429); expect(await response.text()).toBe('raw upstream failure'); expect(response.headers.get('content-type')).toBe('text/plain');
  const options = await network.native(new Request(request('beings://desktop').url, { method: 'OPTIONS', headers: { Origin: 'beings://desktop' } }));
  expect(options.headers.get('Access-Control-Allow-Headers')).toContain('X-Work-Turn-Id');
});
it('reads the DeepSeek catalog and selects the model before submitting the first prompt', async () => {
  const calls: { url: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const value = url.endsWith('/modelCatalog') ? { groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model' }] }] }
      : url.endsWith('/workspace/create') ? { workspace: { workspaceId: 'p' } } : url.endsWith('/session/create') ? { sessionId: 's' }
      : url.endsWith('/commands/execute') ? { result: { kind: 'success' } } : { accepted: true };
    return Response.json({ result: { ok: true, value } });
  }));
  try {
    const harness = workExecutors('being').deepseek;
    expect(await harness.models(new AbortController().signal)).toMatchObject([{ id: 'provider', models: [{ id: 'model' }] }]);
    expect(await harness.start('/a', '创建一个 HTML 页面', { provider: 'provider', model: 'model' })).toBe('s');
    expect(calls.map(c => c.url)).toEqual(['beings://deepseek/api/session/modelCatalog', 'beings://deepseek/api/workspace/create', 'beings://deepseek/api/session/create', 'beings://deepseek/api/session/selectModel', 'beings://deepseek/api/session/prompt']);
    expect(calls[0].body.payload.args).toEqual({});
    expect(calls[3].body.payload.args.request).toEqual({ sessionId: 's', provider: 'provider', model: 'model' });
    expect(calls[4].body.payload.args.request).toMatchObject({ sessionId: 's', mode: 'queue', content: [{ type: 'text', text: '创建一个 HTML 页面' }] });
    expect(JSON.stringify(calls)).not.toContain('scene_id');
  } finally { vi.unstubAllGlobals(); }
});

it('binds DeepSeek attachments before opening the file picker and never follows a new turn', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-steer-files-'));
  const endpoint = 'being';
  const session = {id:'agent_deepseek_s', nativeId:'s', executor:'deepseek', status:'running' as const, sceneId:'scene', createdAt:1};
  const agent = adapter('deepseek');
  agent.status = async () => ({id:'deepseek', name:'Harness', available:true, capabilities:{attachments:'file',steerAttachments:true}});
  agent.list = async () => ({projects:[], tasks:[session]});
  let turnId = session.id + ':1';
  agent.read = async () => ({taskId:session.id, steps:[], turns:[{task:{...session, id:turnId}, steps:[]}]});
  const calls: Request[] = [];
  agent.native = async request => {
    calls.push(request);
    return Response.json(request.url.includes('uploadFileBinary')
      ? {ok:true, value:{receiptId:'receipt'}}
      : {result:{ok:true, value:{}}});
  };
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({endpoint,directory}));
  network.bridge = new AgentBridge([agent]);
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({endpoint,tasks:[]});
  const file = new File(['fixture'], 'report.txt');
  const command = (expected_turn_id?: string) => network.context('steer-with-files ' +
    JSON.stringify({task_id:session.id, message:'Check totals', expected_turn_id}), undefined, 'scene');
  try {
    await new WorkItems(path.join(directory, 'work-projects', 'items')).rememberNative(endpoint,session.id);
    const picker = vi.fn(async () => { turnId = session.id + ':2'; return [file]; });
    network.chooseFiles = picker;
    await expect(network.context('send-with-files', undefined, 'scene', {
      task_id: session.id, message: 'Old message', expected_turn_id: session.id + ':old',
    })).rejects.toMatchObject({ status: 400 });
    expect(picker).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    await expect(command()).rejects.toMatchObject({status:409});
    expect(picker).not.toHaveBeenCalled();
    await expect(command(turnId)).rejects.toMatchObject({status:409});
    expect(picker).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    await command(turnId);
    expect(calls).toHaveLength(2);
    expect(calls[0].headers.get('X-Work-Turn-Id')).toBe(encodeURIComponent(turnId));
    expect(calls[1].url).toBe('beings://deepseek/api/session/prompt');
    expect(calls[1].headers.get('X-Work-Turn-Id')).toBe(encodeURIComponent(turnId));
    expect((await calls[1].json()).payload.args.request).toEqual({
      sessionId:'s', requestId:expect.any(String), mode:'steer',
      content:[{type:'text', text:'Check totals'},{type:'file',receiptId:'receipt'}],
    });
  } finally {
    network.bridge.close();
    await rm(directory, {recursive:true, force:true});
  }
});

it('uploads an internal Subagent file before submitting its receipt with the prompt', async () => {
  const video = new File(['video fixture'], 'review clip.mp4', { type: 'video/mp4' });
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ receipt_id: 'receipt' }))
    .mockResolvedValueOnce(Response.json({ task_id: 'sub_started' }));
  const session = workSessionTransport('internal', 'being', 'scene-a', transport);
  expect(await session.start('/project', 'Review the clip', undefined, [video])).toEqual({ task_id: 'sub_started' });
  const [[upload, uploadInit], [start, startInit]] = transport.mock.calls;
  expect(upload).toBe('beings://desktop/api/subagent/attachments?filename=review+clip.mp4&scene_id=scene-a');
  expect(uploadInit).toMatchObject({
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Being-Endpoint': 'being' },
  });
  expect(uploadInit?.body).toBe(video);
  expect(start).toBe('beings://desktop/api/subagent/tasks');
  expect(JSON.parse(String(startInit?.body))).toEqual({
    brief: 'Review the clip', workdir: '/project', scene_id: 'scene-a', file_receipts: ['receipt'],
  });
});

it('distinguishes an oversized upload from rejection of the assembled turn', async () => {
  const file = new File(['test'], 'appendix.txt');
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: { limit_bytes: 1024 } }, { status: 413 }))
    .mockResolvedValueOnce(Response.json({ receipt_id: 'ok' }))
    .mockResolvedValueOnce(new Response('<html>too large</html>', { status: 413 }));
  const session = workSessionTransport('internal', 'being', 'scene', transport);
  const upload = session.start('/project', 'Review', undefined, [file]);
  await expect(upload).rejects.toBeInstanceOf(WorkRequestTooLarge);
  await expect(upload).rejects.toThrow(/上传.*appendix.txt.*HTTP 413.*1024 B.*移除/);
  expect(transport).toHaveBeenCalledTimes(1);
  const task = { id: 'sub_read', sceneId: 'scene', status: 'failed', createdAt: 0 } as const;
  const send = session.send(task, 'Read', { action: 'messages', files: [file] });
  await expect(send).rejects.toBeInstanceOf(WorkRequestTooLarge);
  await expect(send).rejects.toThrow(/提交失败.*HTTP 413.*未受理.*缩短/);
  await expect(send).rejects.not.toThrow(/appendix.txt|html|MiB/);
  expect(transport).toHaveBeenCalledTimes(3);
});

it('uses the original file name for an attachment-only task and follow-up', async () => {
  const image = new File(['image'], 'cover image.png', { type: 'image/png' });
  const task = { id: 'sub_one', sceneId: 'scene-a', status: 'done', createdAt: 0 } as const;
  const transport = vi.fn<typeof fetch>(async () => Response.json({ task_id: task.id }));
  const session = workSessionTransport(
    'internal', 'being', task.sceneId, transport, async () => 'data:image/png;base64,aW1hZ2U=',
  );
  await session.start('', '', undefined, [image]);
  await session.send(task, '', { action: 'messages', files: [image] });
  const attachments = [{ name: image.name, mediaType: image.type, data: 'aW1hZ2U=' }];
  expect(transport.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { brief: image.name, scene_id: task.sceneId, attachments },
    { message: image.name, attachments },
  ]);
});

it('checks the internal prompt budget before reading images or uploading files', async () => {
  const document = new File(['text'], 'report.txt', { type: 'text/plain' });
  const image = new File(['image'], 'image.png', { type: 'image/png' });
  const task = { id: 'sub_one', sceneId: 'scene-a', status: 'running', createdAt: 0 } as const;
  const transport = vi.fn<typeof fetch>(async (url) =>
    Response.json(String(url).includes('/attachments?') ? { receipt_id: 'file' } : { task_id: task.id }),
  );
  const encode = vi.fn(async () => 'data:image/png;base64,aW1hZ2U=');
  const session = workSessionTransport('internal', 'being', task.sceneId, transport, encode);
  const limit = '文'.repeat(5_332) + '📎';
  const imageLimit = '📎'.repeat(16_384);
  const over = limit + '!';
  await expect(session.start('', over, undefined, [image, document])).rejects.toThrow(/400.*16000/);
  await expect(session.start('', imageLimit + '!', undefined, [image])).rejects.toThrow(/400.*65536/);
  await expect(session.send(task, over, { action: 'steer', files: [document] })).rejects.toThrow(/400/);
  await expect(session.send(task, over, { action: 'messages', files: [document] })).rejects.toThrow(/400/);
  await expect(session.send(task, over, { action: 'messages', files: [image] })).rejects.toThrow(/400/);
  expect(transport).not.toHaveBeenCalled();
  expect(encode).not.toHaveBeenCalled();

  await session.start('', limit, undefined, [document]);
  expect(transport).toHaveBeenCalledTimes(2);
  await session.start('', imageLimit, undefined, [image]);
  await session.send(task, imageLimit, { action: 'steer', files: [image] });
  expect(encode).toHaveBeenCalledTimes(2);
  expect(transport).toHaveBeenCalledTimes(4);
});

it('leaves native turn and resume permissions to the main process', async () => {
  const calls: { url: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return Response.json({}); }));
  try {
    await workExecutors('being').codex.send('native', 'continue');
    expect(calls[0]).toEqual({ url: 'beings://codex/thread/resume', body: { threadId: 'native' } });
    expect(calls[1].url).toBe('beings://codex/turn/start');
  } finally { vi.unstubAllGlobals(); }
});
it('interrupts only the selected renderer turn and preserves the existing adapter cancellation contract', async () => {
  const calls: { url: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return Response.json({}); }));
  const start = vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(function (this: JsonRpcProcess) {
    this.notification('turn/started', { threadId: 'other', turn: { id: 'background' } });
  });
  const request = vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async method =>
    method === 'thread/start' ? {thread:{id:'native'},approvalPolicy:'never',sandbox:{type:'dangerFullAccess'}} as never :
    method === 'turn/start' ? { turn: { id: 'turn', status: 'inProgress' } } as never : {} as never);
  const notify = vi.spyOn(JsonRpcProcess.prototype, 'notify').mockImplementation(() => {});
  const adapter = new CodexAdapter([process.execPath]);
  adapter.permissionMode = () => 'full-access';
  try {
    await workExecutors('being').codex.cancel('native', 'turn');
    expect(calls).toEqual([
      { url: 'beings://codex/turn/interrupt', body: { threadId: 'native', turnId: 'turn' } },
    ]);
    await adapter.native(new Request('beings://codex/thread/start',{method:'POST',body:JSON.stringify({ephemeral:false})}));
    await adapter.native(new Request('beings://codex/turn/start', { method: 'POST', body: JSON.stringify({
      threadId: 'native', input: [{ type: 'text', text: 'work' }],
    }) }));
    await adapter.cancel('native');
    expect(request.mock.calls.slice(-2)).toEqual([
      ['thread/backgroundTerminals/clean', { threadId: 'native' }],
      ['turn/interrupt', { threadId: 'native', turnId: 'turn' }],
    ]);
    request.mockRejectedValueOnce(new AgentError('native cleanup failure', 502, 'original error'));
    await expect(adapter.native(new Request('beings://codex/thread/backgroundTerminals/clean', { method: 'POST', body: JSON.stringify({ threadId: 'native' }) }))).rejects.toMatchObject({ body: 'original error' });
    await expect(adapter.native(new Request('beings://codex/thread/backgroundTerminals/clean', { method: 'POST', body: JSON.stringify({ threadId: 'native', command: 'untrusted' }) }))).rejects.toMatchObject({ status: 400 });
    await expect(adapter.native(new Request('beings://codex/turn/interrupt', { method: 'POST', body: JSON.stringify({ threadId: 'native', turnId: 'previous-turn' }) }))).rejects.toMatchObject({ status: 409 });
    await expect(adapter.native(new Request('beings://codex/thread/backgroundTerminals/clean', { method: 'POST', body: JSON.stringify({ threadId: 'other' }) }))).rejects.toMatchObject({ status: 409 });
  } finally { adapter.close(); start.mockRestore(); request.mockRestore(); notify.mockRestore(); vi.unstubAllGlobals(); }
});

it.skipIf(process.platform === 'win32')('starts persistent Codex threads in the project on the shared control socket', async () => {
  const home = await mkdtemp('/tmp/town-codex-rpc-');
  const socket = path.join(home, 'app-server-control/app-server-control.sock');
  const target = path.join(home, 'rpc.sock');
  await mkdir(path.dirname(socket));
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const replies: Record<string, object> = {
    initialize: {},
    'project/list': { data: [{ id: 'native-project', roots: [{ path: '/work' }, { path: '/second' }] }], nextCursor: null },
    'thread/list': { data: [{id:'image-thread',projectId:'native-project',cwd:'/second/source',status:{type:'idle'},updatedAt:1}], nextCursor:null },
    'thread/read': {thread:{id:'image-thread',cwd:'/second/source',createdAt:1,status:{type:'idle'}}},
    'thread/turns/list': {data:[{id:'original',status:'failed',items:[{type:'userMessage',content:[{type:'image',url:'data:image/png;base64,aGVsbG8='}]}]}],nextCursor:null},
    'thread/resume': {thread:{id:'image-thread'},approvalPolicy:'never',sandbox:{type:'dangerFullAccess'}},

    'thread/start': { thread: { id: 'native-thread', projectId: 'native-project' },approvalPolicy:'never',sandbox:{type:'dangerFullAccess'} },
    'turn/start': { turn: { id: 'turn', status: 'inProgress' } },
  };
  const decisions = new Map<string, unknown>();
  wss.on('connection', client => client.on('message', bytes => {
    const request = JSON.parse(bytes.toString());
    if (request.id === undefined) return;
    if (!request.method) { decisions.set(request.id, request.result); return; }
    calls.push(request);
    client.send(JSON.stringify({ id: request.id, result: replies[request.method] }));
  }));
  await new Promise<void>(resolve => server.listen(target, resolve));
  await chmod(target, 0o600);
  await symlink(target, socket);
  vi.stubEnv('CODEX_HOME', home);
  const adapter = new CodexAdapter([process.execPath]);
  adapter.permissionMode = () => 'full-access';
  try {
    await expect(adapter.start('/work', 'Run this')).resolves.toBe('native-thread');
    expect(calls.find(call => call.method === 'thread/start')?.params).toMatchObject({ cwd: '/work', projectId: 'native-project', ephemeral: false });
    expect(calls.find(call => call.method === 'turn/start')?.params.threadId).toBe('native-thread');
    const catalog = await adapter.list(new Set(['image-thread']));
    expect(catalog.tasks[0].projectId).toBe('codex_project_native-project_1');
    await adapter.send('image-thread', '', 'agent_codex_image-thread:original');
    expect(calls.filter(call => call.method === 'turn/start').at(-1)?.params.input).toEqual([{type:'image',url:'data:image/png;base64,aGVsbG8='}]);
    const dialogs = new ApprovalDialogs(() => {});
    adapter.confirmApproval = input => dialogs.request(input);
    const peer = [...wss.clients][0];
    const ask = (id: string, action: string, extra = {}) => peer.send(JSON.stringify({ id, method: 'item/' + action + '/requestApproval',
      params: { threadId: 'native-thread', turnId: 'turn', itemId: 'operation', ...extra } }));
    ask('allow', 'commandExecution', { command: 'pwd' });
    await vi.waitFor(() => expect(dialogs.current()?.detail).toContain('pwd'));
    expect(dialogs.current()).toMatchObject({ taskId:'agent_codex_native-thread', turnId:'agent_codex_native-thread:turn' });
    expect(decisions.has('allow')).toBe(false);
    dialogs.answer(dialogs.current()!.id, true);
    await vi.waitFor(() => expect(decisions.get('allow')).toEqual({ decision: 'accept' }));
    ask('deny', 'fileChange', { reason: 'change index.html' });
    await vi.waitFor(() => expect(dialogs.current()?.message).toContain('文件修改'));
    dialogs.answer(dialogs.current()!.id, false);
    await vi.waitFor(() => expect(decisions.get('deny')).toEqual({ decision: 'decline' }));
    ask('grant', 'permissions', { permissions: { network: { enabled: true }, fileSystem: null } });
    await vi.waitFor(() => expect(dialogs.current()?.scope).toBe('turn'));
    dialogs.answer(dialogs.current()!.id, true);
    await vi.waitFor(() => expect(decisions.get('grant')).toEqual({ permissions: { network: { enabled: true } }, scope: 'turn' }));
    ask('withdraw', 'commandExecution', { command: 'pwd' });
    await vi.waitFor(() => expect(dialogs.current()).toBeTruthy());
    peer.send(JSON.stringify({ method: 'serverRequest/resolved', params: { requestId: 'withdraw', threadId: 'native-thread' } }));
    await vi.waitFor(() => expect(dialogs.current()).toBeNull());
    ask('foreign', 'commandExecution', { turnId: 'other-turn' });
    ask('next', 'commandExecution', { command: 'pwd' });
    await vi.waitFor(() => expect(dialogs.current()?.detail).toContain('pwd'));
    expect(decisions.has('foreign')).toBe(false);
    expect(decisions.has('withdraw')).toBe(false);
    dialogs.answer(dialogs.current()!.id, false);
    await vi.waitFor(() => expect(decisions.get('next')).toEqual({ decision: 'decline' }));
  } finally {
    adapter.close(); vi.unstubAllEnvs();
    await new Promise<void>(resolve => server.close(() => resolve()));
    wss.close();
    await rm(home, { recursive: true, force: true });
  }
});
it('excludes Harness runtime context from user-visible conversation', () => {
  const records = [
    { event: { type: 'turn/start', seq: 1, time: 1, data: {} } },
    { event: { type: 'user/message', seq: 2, time: 2, data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'private runtime hints' }] } } },
    { event: { type: 'user/message', seq: 3, time: 3, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'actual request' }] } } },
  ];
  expect(deepseekDetail('native', records).turns?.[0].task.userMessage).toBe('actual request');
});


it('rejects external execution under per-tool approval while leaving history readable', async () => {
  const { CodexAdapter } = await import('../../desktop/main/agent-bridge/codex');
  const { DeepSeekAdapter } = await import('../../desktop/main/agent-bridge/deepseek');
  for (const external of [new CodexAdapter([]), new DeepSeekAdapter('/missing')]) {
    await expect(external.start('/a', 'write')).rejects.toMatchObject({ status: 409 });
    await expect(external.send('native', 'write')).rejects.toMatchObject({ status: 409 });
    const read = vi.spyOn(external, 'read').mockResolvedValue({ taskId: 'native', steps: [] });
    await external.read('native'); expect(read).toHaveBeenCalled();
    external.close();
  }
});

it('stops a DeepSeek turn if permission sync fails or Town permission changes', async () => {
  const { DeepSeekAdapter } = await import('../../desktop/main/agent-bridge/deepseek');
  const external = new DeepSeekAdapter('/missing');
  external.permissionMode = () => 'full-access';
  vi.spyOn(external as any, 'followApprovals').mockResolvedValue(undefined);
  const call = vi.spyOn(external, 'call').mockResolvedValue({ result: { kind: 'error', text: 'cannot set permission' } });
  await expect(external.send('native', 'hello')).rejects.toThrow('cannot set permission');
  expect(call).toHaveBeenCalledTimes(1);
  call.mockImplementation(async () => { external.permissionMode = () => 'supervised'; return { result: { kind: 'success' } } as never; });
  await expect(external.send('native', 'hello')).rejects.toMatchObject({ status: 409 });
  expect(call).toHaveBeenCalledTimes(2);
});

it('fails pending requests on disconnect and ignores the previous process exit after reconnect', async () => {
  const { JsonRpcProcess } = await import('../../desktop/main/agent-bridge/json-rpc');
  const rpc = new JsonRpcProcess();
  rpc.start(process.execPath, ['-e', 'process.stdin.resume()']);
  const old = rpc.request('start', {});
  const rejection = expect(old).rejects.toThrow('closed');
  rpc.close();
  rpc.start(process.execPath, ['-e', `require('readline').createInterface({input:process.stdin}).on('line', line => { const q = JSON.parse(line); console.log(JSON.stringify({id:q.id,result:q.params})); });`]);
  try {
    await rejection;
    expect(await Promise.all([rpc.request('one', 'A'), rpc.request('two', 'B')])).toEqual(['A', 'B']);
    expect(await rpc.request('after-old-exit', 'C')).toBe('C');
  } finally { rpc.close(); }
});

it('settles malformed protocol output and can connect again', async () => {
  const { JsonRpcProcess } = await import('../../desktop/main/agent-bridge/json-rpc');
  const rpc = new JsonRpcProcess();
  rpc.start(process.execPath, ['-e', `process.stdin.once('data', () => console.log('bad json'));`]);
  await expect(rpc.request('read', {})).rejects.toThrow('invalid JSON-RPC');
  await expect(rpc.request('again', {})).rejects.toMatchObject({ status: 503 });
  rpc.close();
});


it('honors the client command-execution switch even with full access', async () => {
  const { CodexAdapter } = await import('../../desktop/main/agent-bridge/codex');
  const { DeepSeekAdapter } = await import('../../desktop/main/agent-bridge/deepseek');
  for (const external of [new CodexAdapter([]), new DeepSeekAdapter('/missing')]) {
    external.permissionMode = () => 'full-access';
    external.allowExec = () => false;
    await expect(external.start('/a', 'write')).rejects.toThrow('关闭命令执行');
    await expect(external.send('native', 'write')).rejects.toThrow('关闭命令执行');
    expect((await external.status()).canExecute).toBe(false);
    external.close();
  }
});

it('answers the original DeepSeek approval on its authenticated event stream and releases withdrawn requests', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'town-harness-'));
  const dialogs = new ApprovalDialogs(() => {});
  const adapter = new DeepSeekAdapter(home);
  const bridge = new AgentBridge([adapter]);
  adapter.permissionMode = () => 'full-access';
  const approval = new ToolApproval(adapter.permissionMode, input => dialogs.request(input));
  adapter.confirmApproval = approval.confirm.bind(approval);
  let requestId = '';
  const presets:string[]=[];
  let toolPath='index.html';
  let prompt: unknown;
  let turnSeq = 1;
  const prompts: unknown[] = [];
  let failed = false;
  const steering: unknown[] = [];
  const decisions = new Map<string, unknown>();
  const server = createServer(async (req, res) => {
    if (req.url === '/connect') { res.writeHead(303, { 'set-cookie': 'session=fixture' }); res.end(); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { method, payload } = JSON.parse(body);
    expect(req.headers.cookie).toBe('session=fixture');
    expect(req.url).toBe('/api/' + method);
    const args = payload.args;
    let value: unknown = {};
    if (method === 'commands/execute') {
      presets.push(args.line);
      value = { result: { kind: 'success' } };
    }
    if (method === 'session/prompt') {
      requestId = args.request.requestId;
      prompt = args.request.content;
      prompts.push([req.headers['x-work-turn-id'], args.request]);
      if (args.request.mode === 'steer') steering.push([req.headers['x-work-turn-id'], args.request]);
    }
    if (method === 'session/page') value = { records: [
      { event: { type: 'user/message', seq: turnSeq, time: 1, data: { source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'update homepage' }] } } },
      { event: { type: 'tool/call', seq: turnSeq + 1, time: 2, data: { callId: 'tool-1', name: 'write', arguments: { path: toolPath } } } },
      ...(failed ? [{event:{ type:'turn/end', seq:turnSeq + 2, time:3, data:{reason:{kind:'error'}} }}] : []),
    ], hasMore: false };
    if (method === '$events/result') {
      expect(args.clientId).toBe('client-1');
      decisions.set(args.eventId, args.outcome);
    }
    res.end(JSON.stringify({ result: { ok: true, value } }));
  });
  const wss = new WebSocketServer({ server, path: '/api/remote.mux' });
  wss.on('connection', peer => peer.on('message', bytes => {
    const { endpoint, streamId } = JSON.parse(bytes.toString());
    peer.send(JSON.stringify({ type: 'item', streamId, value: endpoint === '$events'
      ? { type: 'ready', clientId: 'client-1' } : { type: 'baseline', value: { items: [], archivedSessionIds: [] } } }));
  }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  try {
    await mkdir(path.join(home, 'town-bridge'));
    await writeFile(path.join(home, 'town-bridge/host.json'), JSON.stringify({ version: 1, pid: process.pid, url: 'http://127.0.0.1:' + address.port + '/connect' }));
    await adapter.send('website', 'update homepage');
    const frame = (value: object) => [...wss.clients][0].send(JSON.stringify({ type: 'item', streamId: 'town-events', value }));
    const ask = (eventId: string, agentId = 'website') => frame({ type: 'waterfall', event: 'approval/request', eventId, agentId, request: { toolName: 'write', callId: 'tool-1', reason: 'save homepage' } });
    ask('inherited');
    await vi.waitFor(() => expect(decisions.get('inherited')).toEqual({ kind: 'result', value: 'allowed-once' }));
    expect(dialogs.current()).toBeNull();
    adapter.permission = () => 'ask';
    await adapter.send('website', 'update homepage');
    for (const [id, allow] of [['allow', true], ['deny', false]] as const) {
      ask(id);
      await vi.waitFor(() => expect(dialogs.current()?.detail).toContain('index.html'));
      expect(dialogs.current()?.turnId).toMatch(/^agent_deepseek_website:\d+$/);
      expect((await adapter.read('website')).turns!.at(-1)?.task.waiting).toMatchObject({
        kind:'approval', requestId:id, turnId:dialogs.current()?.turnId,
      });
      expect(decisions.has(id)).toBe(false);
      dialogs.answer(dialogs.current()!.id, allow);
      await vi.waitFor(() => expect(decisions.get(id)).toEqual({ kind: 'result', value: allow ? 'allowed-once' : 'rejected' }));
      expect(bridge.nativeRequests.waiting('agent_deepseek_website')).toBeUndefined();
    }
    ask('changed');
    await vi.waitFor(()=>expect(dialogs.current()?.detail).toContain('index.html'));
    const previous=dialogs.current()!.id;
    toolPath='new.html';
    dialogs.answer(previous,true);
    await vi.waitFor(()=>expect(dialogs.current()?.detail).toContain('new.html'));
    expect(decisions.has('changed')).toBe(false);
    expect(()=>dialogs.answer(previous,true)).toThrow();
    dialogs.answer(dialogs.current()!.id,false);
    await vi.waitFor(()=>expect(decisions.get('changed')).toEqual({kind:'result',value:'rejected'}));
    ask('withdraw');
    await vi.waitFor(() => expect(dialogs.current()?.title).toBe('DeepSeek Harness'));
    frame({ type: 'cancel', eventId: 'withdraw' });
    await vi.waitFor(() => expect(dialogs.current()).toBeNull());
    expect(decisions.has('withdraw')).toBe(false);
    ask('other', 'native-app');
    await vi.waitFor(() => expect(decisions.get('other')).toEqual({ kind: 'next' }));
    expect(dialogs.current()).toBeNull();
    const original = (await adapter.read('website')).turns!.at(-1)!.task.id;
    ask('permission-changed');
    await vi.waitFor(() => expect(dialogs.current()?.title).toBe('DeepSeek Harness'));
    adapter.permission=()=> 'workspace-write';
    dialogs.answer(dialogs.current()!.id, true);
    await vi.waitFor(() => expect(decisions.get('permission-changed')).toEqual({ kind: 'result', value: 'rejected' }));
    expect(bridge.nativeRequests.waiting('agent_deepseek_website')).toBeUndefined();
    await expect(adapter.send('website', '', original)).rejects.toMatchObject({status:409});
    await adapter.send('website', 'Check the homepage');
    expect(presets).toEqual(['/permission danger-full-access','/permission read-only','/permission workspace-write']);
    ask('workspace');
    await vi.waitFor(() => expect(dialogs.current()?.title).toBe('DeepSeek Harness'));
    dialogs.answer(dialogs.current()!.id, false);
    await vi.waitFor(() => expect(decisions.get('workspace')).toEqual({ kind: 'result', value: 'rejected' }));
    expect(prompt).toEqual([{type:'text',text:'Check the homepage'}]);
    await expect(adapter.send('website', '', original + '-old')).rejects.toMatchObject({status:409});
    const attachment = { type: 'file', receiptId: 'fixture' };
    const ledger = path.join(home, 'work-projects', 'items');
    await new WorkItems(ledger).update('being', data => {
      const item = newWorkItem('work_site', {
        title: 'Homepage', description: 'Draft', projectId: '', executor: 'deepseek',
        stage: 'review', priority: 'none', labels: [], dueDate: '', parentId: '',
      }, 1, 'user');
      item.runIds.push('agent_deepseek_website');
      recordPlanChange(item, { ...item, description: 'Final mobile report' }, 2, 'user');
      item.description = 'Final mobile report';
      data.items.push(item);
    });
    const work = new WorkNetwork(() => 'beings://desktop/', () => ({directory:home,endpoint:'being'}));
    work.bridge = bridge;
    work.sceneIds = () => ['scene'];
    const native = (mode: 'queue' | 'steer', turnId?: string) => work.native(new Request('beings://deepseek/api/session/prompt', {
      method: 'POST',
      headers: { 'X-Being-Endpoint': 'being', 'X-Work-Scene': 'scene',
        ...(turnId && { 'X-Work-Turn-Id': encodeURIComponent(turnId) }) },
      body: JSON.stringify({
        type: 'client-request', method: 'session/prompt',
        payload: { args: { request: { sessionId: 'website', requestId: mode, mode,
          content: [{ type: 'text', text: 'Write a report' }, attachment],
        } } },
      }),
    }));
    expect((await native('queue')).ok).toBe(true);
    const saved = await new WorkItems(ledger).read('being');
    expect(saved.pending[0].planVersion).toBe(2);
    const revised = (prompt as {text:string}[])[0].text;
    expect(revised).toMatch(/^Write a report\n\n.*v2.*\nHomepage\nFinal mobile report/);
    expect(revised.endsWith(workOutputDirectoryPrompt(saved.pending[0].deliveryDirectory!))).toBe(true);
    expect(prompt).toEqual([{ type: 'text', text: revised }, attachment]);
    expect((await native('steer')).status).toBe(409);
    expect((await native('steer', original)).status).toBe(409);
    expect((await native('queue', original)).status).toBe(409);
    await expect(adapter.steer('website', '补充说明', original)).rejects.toMatchObject({status:409});
    turnSeq += 2;
    expect((await native('steer', original)).status).toBe(409);
    await expect(adapter.steer('website', 'Old draft', 'agent_deepseek_website:' + turnSeq)).rejects.toMatchObject({status:409});
    failed = true;
    const failure = (await adapter.read('website')).turns!.at(-1)!;
    expect(failure.task.status).toBe('failed');
    await expect(adapter.send('website', 'Retry', failure.task.id)).rejects.toMatchObject({status:409});
    await expect(adapter.send('website', 'HTML', {inputTurnId:failure.task.id})).rejects.toMatchObject({status:409});
    expect(steering).toEqual([]);
    const expected = (text: string) => [undefined, {
      sessionId:'website', requestId:expect.any(String), mode:'queue', content:[{type:'text',text}],
    }];
    expect(prompts).toEqual([
      expected('update homepage'), expected('update homepage'), expected('Check the homepage'),
      [undefined, { mode:'queue', sessionId:'website', requestId:'queue', content:[
        {type:'text', text:revised}, attachment,
      ] }],
    ]);
    expect(presets).toEqual(['/permission danger-full-access','/permission read-only','/permission workspace-write','/permission workspace-write']);
  } finally {
    bridge.close(); wss.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});
