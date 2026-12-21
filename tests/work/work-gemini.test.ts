import { workInputReceipt } from '../../desktop/shared/work/prompts';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { GeminiAdapter } from '../../desktop/main/agent-bridge/gemini';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { WorkNetwork } from '../../desktop/main/work/network';

it.skipIf(process.platform === 'win32')('bridges Antigravity over ACP and replays the exact native session inside Work', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-antigravity-')));
  const cli = path.join(directory, 'agy');
  const endpoint = 'fixture';
  const denied = 'Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location.';
  const initialPrompt = '任务：ACP task\n' + workInputReceipt;
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  const adapter = new GeminiAdapter(path.join(directory, 'sessions'), '', undefined, [directory, path.dirname(process.execPath)]);
  adapter.permissionMode = () => 'full-access';
  network.bridge = new AgentBridge([adapter]);
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: true });
  network.sceneIds = () => ['scene'];
  const open = vi.fn(async () => {});
  network.openNativeSession = open;
  const request = (resource: string, body?: object, method = body ? 'POST' : 'GET') => network.handle(new Request(`beings://desktop/api/${resource}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await writeFile(cli, `#!/usr/bin/env node
const { createInterface } = require('node:readline');
if (process.argv[2] === 'models') {
  console.log('gemini-example-high\\tGemini Example (High)');
  process.exit(0);
}
if (process.argv[2] !== 'acp') process.exit(42);
const nativeId = '12345678-1234-1234-1234-123456789abc';
const emit = message => console.log(JSON.stringify({jsonrpc:'2.0',...message}));
let resumed = false;
let running;
const config = [
  { id: 'model', category: 'model', type: 'select', currentValue: 'default', options: [{ value: 'default' }, { value: 'gemini-example' }] },
  { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
];
createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params,result} = JSON.parse(line);
  if (id === 'test-approval') {
    if (result?.outcome?.optionId !== 'once') process.exit(49);
    return emit({id:running,result:{stopReason:'end_turn'}});
  }
  const reply = result => emit({id,result});
  if (method === 'initialize') return reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}});
  if (method === 'session/new' || method === 'session/resume') {
    resumed = method === 'session/resume';
    if (resumed && params.sessionId !== nativeId) process.exit(43);
    return reply({...(resumed ? {} : {sessionId:nativeId}), configOptions: config,
      models: {availableModels: [{modelId: 'gemini-example-high'}]}});
  }
  if (method === 'session/set_config_option') {
    const option = config.find(row => row.id === params.configId);
    if (params.sessionId !== nativeId || !option?.options.some(choice => choice.value === params.value)) process.exit(46);
    option.currentValue = params.value;
    return reply({configOptions: config});
  }
  if (method === 'session/load') {
    if (params.sessionId !== nativeId || params.cwd !== process.cwd()) process.exit(45);
    const fs = require('node:fs');
    const textInput = fs.existsSync('first-input') ? fs.readFileSync('first-input','utf8') : ${JSON.stringify(initialPrompt)};
    const history = [['user_message_chunk',textInput],['agent_message_chunk','Native ACP history']];
    if (fs.existsSync('denied-history') && !fs.existsSync('first-input')) {
      history.push(['user_message_chunk','denied'],['agent_message_chunk','⚠ ' + ${JSON.stringify(denied)}]);
      history.push(['user_message_chunk','external'],['agent_message_chunk','⚠ PERMISSION_DENIED (code 403): Access denied']);
    }
    for (const [sessionUpdate,text] of history)
      emit({method:'session/update',params:{sessionId:nativeId,update:{sessionUpdate,content:{type:'text',text}}}});
    return reply({});
  }
  if (method === 'session/prompt') {
    if (params.sessionId !== nativeId || params.prompt[0].type !== 'text') process.exit(44);
    if (config[0].currentValue !== 'gemini-example' || config[1].currentValue !== 'high') process.exit(47);
    if (params.prompt[0].text.startsWith('inspect')) {
      const fs = require('node:fs');
      if (!resumed) fs.writeFileSync('first-input',params.prompt[0].text);
      const image = params.prompt[1];
      if (image?.type !== 'image' || image.mimeType !== 'image/png' || image.data !== 'AQID') process.exit(51);
      const files = params.prompt[0].text.split('\\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line).path);
      if (files.length !== 3 || files.slice(1).map(file=>fs.readFileSync(file,'utf8')).join() !== 'first,second') process.exit(52);
      if (params.prompt[0].text.startsWith('inspect retry') && !fs.existsSync('retry-input')) {
        fs.writeFileSync('retry-input',params.prompt[0].text);
        return reply({stopReason:'refusal'});
      }
      if (fs.existsSync('retry-input') && fs.readFileSync('retry-input','utf8') !== params.prompt[0].text) process.exit(53);
    }
    if (params.prompt[0].text === 'ask') {
      if (process.argv.includes('--dangerously-skip-permissions')) process.exit(48);
      running=id;
      return emit({id:'test-approval',method:'session/request_permission',params:{sessionId:nativeId,toolCall:{title:'write test file'},options:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'}]}});
    }
    if (!process.argv.includes('--dangerously-skip-permissions')) process.exit(50);
    if (params.prompt[0].text === 'hold') { running = id; return; }
    const update = update => emit({method:'session/update',params:{sessionId:nativeId,update}});
    if (params.prompt[0].text === 'denied') {
      for (const text of ['\\n⚠ ', ${JSON.stringify(denied)}, '\\n'])
        update({sessionUpdate:'agent_message_chunk',messageId:'warning',content:{type:'text',text}});
      return reply({stopReason:'end_turn'});
    }
    if (params.prompt[0].text === 'discuss') {
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'The server said HTTP 403 Forbidden. Example: ⚠ ' + ${JSON.stringify(denied)}}});
      return reply({stopReason:'end_turn'});
    }
    update({sessionUpdate:'tool_call',toolCallId:'tool-1',title:'read'});
    update({sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:'completed',rawOutput:'ready'});
    for (const text of [resumed?'Resumed ':'New ','ACP answer'])
      update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
    return reply({stopReason:'end_turn'});
  }
  if (method === 'session/cancel' && params.sessionId === nativeId)
    emit({id:running,result:{stopReason:'cancelled'}});
});
`, { mode: 0o700 });
    const catalog = await request('work/agents/agv/models');
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toMatchObject([{ models: [{ id: 'gemini-example-high', name: 'Gemini Example (High)' }] }]);
    const project = await (await request('subagent/projects', { directory })).json();
    const item = await (await request('work/items', { title: 'ACP task', projectId: project.id, executor: 'agv',
      modelSelection: { model: 'gemini-example-high' } })).json();
    const launch = await request(`work/items/${item.id}/runs`, { scene_id: 'scene' });
    expect(launch.status, await launch.clone().text()).toBe(201);
    const { task_id } = await launch.json();
    const resource = `subagent/tasks/${task_id}`;
    const turn = async () => (await (await request(resource)).json()).turns.at(-1);
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'), { timeout: 5000 });
    expect((await turn()).steps).toMatchObject([
      { kind: 'started' }, { kind: 'tool', name: 'read' }, { kind: 'tool-result', callId: 'tool-1' },
      { kind: 'message', output: 'New ACP answer' },
    ]);
    const route = `work/sessions/${task_id}/open`;
    expect((await request(route)).status).toBe(405);
    const opening = await request(route, undefined, 'POST');
    expect(opening.status, await opening.clone().text()).toBe(200);
    expect(await opening.json()).toMatchObject({ task_id, openInWork: true, detail: { turns: [{ task: { id: (await turn()).task.id },
      steps: [{ kind: 'started', input: initialPrompt }, { kind: 'message', output: 'Native ACP history' }] }] } });
    expect(open).not.toHaveBeenCalled();
    expect((await request('work/sessions/agent_agv_unrelated/open', undefined, 'POST')).status).toBe(404);
    expect((await request(`${resource}/messages`, { message: 'continue' })).status).toBe(200);
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'), { timeout: 5000 });
    expect((await turn()).steps.at(-1).output).toBe('Resumed ACP answer');
    expect((await request(`${resource}/messages`, { message: 'hold' })).status).toBe(200);
    const active = await request(route, undefined, 'POST');
    expect(active.status).toBe(200);
    expect(await active.json()).toEqual({ task_id, openInWork: true });
    expect((await request(`${resource}/cancel`, {})).status).toBe(200);
    expect((await turn()).task.status).toBe('cancelled');
    expect((await request(`${resource}/messages`, { message: 'denied' })).status).toBe(200);
    const failure = { status: 'failed', error: 'HTTP 403 · ' + denied };
    await vi.waitFor(async () => expect((await turn()).task).toMatchObject(failure));
    expect((await turn()).steps).toMatchObject([{kind:'started',input:'denied'}]);
    const id = task_id.slice('agent_agv_'.length);
    const file = path.join(directory, 'sessions', id + '.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved.turns.at(-1).task).toMatchObject(failure);
    expect((await adapter.list(new Set([id]))).tasks[0]).toMatchObject({ ...failure, resultPreview: undefined });
    network.bridge.invalidate();
    await network.collectResults();
    const receipt = (await network.snapshot()).results?.entries.find(row => row.id === saved.turns.at(-1).task.id);
    expect(receipt).toMatchObject({status: 'failed', summary: failure.error});
    expect(receipt?.files).toBeUndefined();
    // A session saved by the old client should also reopen as failed.
    const old = saved.turns.at(-1);
    old.task.status = 'done';
    delete old.task.error;
    old.steps.push({kind: 'message', phase: 'final_answer', output: '⚠ ' + denied});
    await writeFile(file, JSON.stringify(saved));
    expect((await turn()).task).toMatchObject(failure);
    await writeFile(path.join(directory, 'denied-history'), '');
    const history = (await (await request(route, undefined, 'POST')).json()).detail.turns;
    expect(history.at(-2)).toMatchObject({task: {...failure, id:old.task.id}, steps:[{kind:'started'}]});
    expect(history.at(-1)).toMatchObject({
      task:{status:'failed', error:'PERMISSION_DENIED (code 403): Access denied'}, steps:[{kind:'started'}],
    });
    expect((await request(`${resource}/messages`, { message: 'discuss' })).status).toBe(200);
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'));
    expect((await turn()).steps.at(-1).output).toContain('HTTP 403 Forbidden');
    network.chooseFiles = async () => [
      new File([Uint8Array.of(1,2,3)], '图片.png', {type:'image/png'}),
      new File(['first'], '报告 1.txt'), new File(['second'], '报告 1.txt'),
    ];
    const attached = JSON.parse(await network.context('start-with-files', undefined, 'scene', {
      project_id: project.id, executor: 'agv', modelSelection: {model:'gemini-example-high'}, message: 'inspect',
    }));
    const attachedResource = 'subagent/tasks/' + attached.task_id;
    const attachedTurn = async () => (await (await request(attachedResource)).json()).turns.at(-1);
    await vi.waitFor(async () => expect((await attachedTurn()).task.status).toBe('done'));
    expect((await attachedTurn()).steps[0]).toMatchObject({input: 'inspect', attachments: [
      {type:'localImage',name:'图片.png'}, {type:'file',name:'报告 1.txt'}, {type:'file',name:'报告 1.txt'},
    ]});
    const replay = await (await request('work/sessions/' + attached.task_id + '/open', undefined, 'POST')).json();
    expect(replay.detail.turns).toHaveLength(1);
    expect(replay.detail.turns[0].steps[0]).toEqual((await attachedTurn()).steps[0]);
    expect(replay.detail.turns[0].steps[1].output).toBe('Native ACP history');
    network.bridge.invalidate();
    await network.context('send-with-files', undefined, 'scene', {task_id:attached.task_id, message:'inspect retry'});
    await vi.waitFor(async () => expect((await attachedTurn()).task.status).toBe('failed'));
    const failedInput = (await attachedTurn()).steps[0];
    const textCopy = path.join(path.dirname(failedInput.attachments[0].path), '2-报告 1.txt');
    await writeFile(textCopy, 'other');
    expect((await request(attachedResource + '/retry', {})).status).toBe(409);
    await rm(textCopy);
    expect((await request(attachedResource + '/retry', {})).status).toBe(409);
    await writeFile(textCopy, 'first');
    expect((await request(attachedResource + '/retry', {})).status).toBe(201);
    await vi.waitFor(async () => expect((await attachedTurn()).steps.at(-1).output).toBe('Resumed ACP answer'));
    expect((await attachedTurn()).steps[0]).toMatchObject({input:'inspect retry', attachments:failedInput.attachments});
    adapter.confirmApproval=vi.fn(async()=>true);
    await network.bridge.setPermission('agv','ask');
    expect((await request(`${resource}/messages`,{message:'ask'})).status).toBe(200);
    await vi.waitFor(async()=>expect((await turn()).task.status).toBe('done'),{timeout:5000});
    expect(adapter.confirmApproval).toHaveBeenCalledWith(expect.objectContaining({detail:expect.stringContaining('write test file')}));

  } finally {
    network.bridge.close();
    await rm(directory, { recursive: true, force: true });
  }
});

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
if (message.includes('legacy.txt')) {
  const file = JSON.parse(message.trim().split('\\n').at(-1)).path;
  if (readFileSync(file, 'utf8') !== 'legacy content') process.exit(52);
}
if (message === 'auth error') { console.error('Please set an Auth method in fixture-private-path'); process.exit(41); }
const session = '7657508f-c2ed-4be6-b98c-4a77681f71d0';
const emit = event => console.log(JSON.stringify({ timestamp: new Date().toISOString(), ...event }));
emit({ type: 'init', session_id: session });
if (message === 'denied') {
  emit({ type: 'error', severity: 'error', message: 'HTTP 403 Forbidden' });
  emit({ type: 'result', status: 'success' });
}
else if (message === 'wait') { setInterval(() => {}, 1000); }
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
      capabilities: { historyImport: false, steer: false, attachments: 'file' } })]));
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
    network.chooseFiles = async () => [new File(['legacy content'], 'legacy.txt')];
    network.bridge.invalidate();
    await network.context('send-with-files', undefined, 'scene', {task_id});
    await vi.waitFor(async () => expect((await lastTurn()).task.status).toBe('done'));
    expect((await lastTurn()).steps[0]).toMatchObject({input:'请查看附件。', attachments:[{type:'file',name:'legacy.txt'}]});
    expect((await request(`${resource}/messages`, { message: 'wait' })).status).toBe(200);
    expect((await request(`${resource}/cancel`, {})).status).toBe(200);
    expect((await lastTurn()).task.status).toBe('cancelled');

    expect((await request(`${resource}/messages`, { message: 'denied' })).status).toBe(200);
    await vi.waitFor(async () => expect((await lastTurn()).task).toMatchObject({status:'failed',error:'HTTP 403 Forbidden'}));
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
