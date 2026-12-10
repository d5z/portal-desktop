import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { GeminiAdapter } from '../desktop/main/agent-bridge/gemini';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { WorkNetwork } from '../desktop/main/portal/work-network';

it('dispatches AGV through Work and retains results, resume context, and cancellation', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-gemini-')));
  const cli = path.join(directory, process.platform === 'win32' ? 'node_modules/@google/gemini-cli/dist/index.js' : 'gemini');
  const sessions = path.join(directory, 'sessions');
  const endpoint = 'fixture';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [] });
  network.sceneIds = () => ['scene'];
  const openBridge = () => {
    const adapter = new GeminiAdapter(sessions, '', undefined, [directory, path.dirname(process.execPath)]);
    adapter.permissionMode = () => 'full-access';
    return new AgentBridge([adapter]);
  };
  const request = (resource: string, body?: object, method = body ? 'POST' : 'GET') => network.handle(new Request(`beings://desktop/api/${resource}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await mkdir(path.dirname(cli), { recursive: true });
    await writeFile(cli, `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.32.1'); process.exit(0); }
if (!args.includes('stream-json') || !args.includes('yolo')) process.exit(42);
const message = readFileSync(0, 'utf8');
if (message === 'auth error') { console.error('Please set an Auth method in fixture-private-path'); process.exit(41); }
const session = '7657508f-c2ed-4be6-b98c-4a77681f71d0';
const emit = event => console.log(JSON.stringify({ timestamp: new Date().toISOString(), ...event }));
emit({ type: 'init', session_id: session });
if (message === 'wait') { setInterval(() => {}, 1000); }
else {
  emit({ type: 'tool_use', tool_id: 'read-1', tool_name: 'read_file', parameters: { cwd: process.cwd() } });
  emit({ type: 'tool_result', tool_id: 'read-1', status: 'success', output: 'fixture' });
  emit({ type: 'message', role: 'assistant', content: args[args.indexOf('--resume') + 1] === session ? 'Resumed ' : 'New ', delta: true });
  emit({ type: 'message', role: 'assistant', content: 'AGV result', delta: true });
  emit({ type: 'result', status: 'success' });
}
`, { mode: 0o700 });
    network.bridge = openBridge();
    const project = await (await request('subagent/projects', { directory })).json();
    const item = JSON.parse(await network.context(`create ${JSON.stringify({ title: '生成活动说明', projectId: project.id, executor: 'agv' })}`));
    const connections = await request('work/agents');
    expect(connections.status).toBe(200);
    expect(await connections.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'agv', available: true, canExecute: true,
      capabilities: { historyImport: false, steer: false } })]));
    const imports = await request('work/imports');
    expect(imports.status).toBe(200);
    expect((await imports.json()).agents).toEqual([]);
    const launch = await request(`work/items/${item.id}/runs`, { scene_id: 'scene' });
    expect(launch.status, await launch.clone().text()).toBe(201);
    const { task_id } = await launch.json();
    expect(task_id).toMatch(/^agent_agv_/);
    const resource = `subagent/tasks/${task_id}`;
    const lastTurn = async () => (await (await request(resource)).json()).turns.at(-1);
    await vi.waitFor(async () => expect((await lastTurn()).task.status).toBe('done'));
    expect((await lastTurn()).steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'tool', callId: 'read-1', input: JSON.stringify({ cwd: directory }) }),
      expect.objectContaining({ kind: 'message', output: 'New AGV result' }),
    ]));
    await vi.waitFor(async () => {
      network.bridge!.invalidate();
      await network.collectResults();
      expect((await network.snapshot()).items?.find(row => row.id === item.id)?.executions?.[0]).toMatchObject({ taskId: task_id });
    }, { timeout: 3000 });

    network.bridge.close();
    network.bridge = openBridge();
    expect((await request(`${resource}/messages`, { message: 'continue' })).status).toBe(200);
    await vi.waitFor(async () => expect((await lastTurn()).steps.at(-1)?.output).toBe('Resumed AGV result'));
    await vi.waitFor(async () => expect((await lastTurn()).task.status).toBe('done'));
    expect((await request(`${resource}/messages`, { message: 'wait' })).status).toBe(200);
    expect((await request(`${resource}/cancel`, {})).status).toBe(200);
    expect((await lastTurn()).task.status).toBe('cancelled');

    expect((await request(`${resource}/messages`, { message: 'auth error' })).status).toBe(200);
    await vi.waitFor(async () => expect((await lastTurn()).task).toMatchObject({ status: 'failed', error: '请在终端先登录 gemini，再重试此事项。' }));
    expect((await request('work/agents/agv', { enabled: false }, 'PATCH')).status).toBe(200);
    const rejected = await request(`${resource}/messages`, { message: 'disabled' });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toEqual({ error: '已关闭此执行器的事项执行权限。' });
  } finally {
    network.bridge?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
