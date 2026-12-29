import { withoutWorkOutputDirectory, workInputReceipt } from '../../desktop/shared/work/prompts';
import { workTaskList, workThreads } from '../../desktop/shared/work/view';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { startAntigravityTurn } from '../../desktop/main/agent-bridge/antigravity-acp';
import { JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { GeminiAdapter, googleCLIAdapters } from '../../desktop/main/agent-bridge/gemini';
import { WorkItems } from '../../desktop/main/work/items';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { WorkNetwork } from '../../desktop/main/work/network';
import { WorkModel } from '../../desktop/renderer/work/models/work';

it.each([
  ['session/new', true],
  ['session/resume', true],
  ['session/resume', false],
] as const)('requires confirmed ask mode on %s with mode offered %s', async (method, supported) => {
  const mode = { id: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default' }] };
  vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(() => {});
  const request = vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async action => {
    if (action === 'initialize') return { protocolVersion: 1 };
    if (action === method) return { sessionId: 'current', configOptions: supported ? [mode] : [] };
    if (action === 'session/set_config_option')
      return { configOptions: [{ ...mode, currentValue: 'auto' }] };
    throw Error(action);
  });
  const onSession = vi.fn(async () => {});
  try {
    const turn = startAntigravityTurn({
      program: 'agy', args: [], cwd: process.cwd(), env: {}, message: 'read', files: [], steps: [],
      existingId: method === 'session/resume' ? 'current' : undefined,
      onSession, checkPermission() {}, ask: true, confirmApproval: async () => true,
    });
    await expect(turn.ready).rejects.toThrow('按需询问');
    expect(await turn.done).toMatchObject({status:'failed'});
    expect(onSession).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([action]) => action)).toEqual(
      supported ? ['initialize', method, 'session/set_config_option'] : ['initialize', method],
    );
  } finally {
    vi.restoreAllMocks();
  }
});

it('limits full-access Antigravity approvals to once per tool in the active session', async () => {
  let rpc!: JsonRpcProcess;
  let finish!: () => void;
  const prompt = new Promise<void>(resolve => { finish = resolve; });
  vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(function (this: JsonRpcProcess) {
    rpc = this;
  });
  vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async method => {
    if (method === 'initialize') return { protocolVersion: 1 };
    if (method === 'session/new') return { sessionId: 'current' };
    if (method === 'session/prompt') await prompt;
    return { stopReason: 'end_turn' };
  });
  const checkPermission = vi.fn(() => {});
  const confirmApproval = vi.fn(async () => true);
  const turn = startAntigravityTurn({
    program: 'agy', args: [], cwd: process.cwd(), env: {}, message: 'read', files: [], steps: [],
    onSession: async () => {}, checkPermission, ask: false, confirmApproval,
  });
  const always = { kind: 'allow_always', optionId: 'permanent' };
  const request = (overrides = {}) => rpc.serverRequest('session/request_permission', {
    sessionId: 'current', toolCall: { toolCallId: 'read' },
    options: [always, { kind: 'allow_once', optionId: 'temporary' }], ...overrides,
  }, 'request');
  const cancelled = { outcome: { outcome: 'cancelled' } };
  try {
    expect(await request()).toEqual(cancelled);
    await turn.ready;
    expect(await request()).toEqual({ outcome: { outcome: 'selected', optionId: 'temporary' } });
    expect(await request({ sessionId: 'other' })).toEqual(cancelled);
    expect(await request({ options: [always] })).toEqual(cancelled);
    expect(await request({ toolCall: { toolCallId: 'interaction_1', title: 'Choice?' } })).toEqual(cancelled);
    expect(confirmApproval).toHaveBeenCalledTimes(1);
    confirmApproval.mockResolvedValueOnce(false);
    expect(await request()).toEqual(cancelled);
    confirmApproval.mockImplementationOnce(async () => {
      checkPermission.mockImplementation(() => { throw Error('revoked'); });
      return true;
    });
    await expect(request()).rejects.toThrow('revoked');
    turn.stop();
    expect(await request()).toEqual(cancelled);
  } finally {
    finish();
    await turn.done;
    vi.restoreAllMocks();
  }
});

it.skipIf(process.platform === 'win32')('bridges Antigravity over ACP and replays the exact native session inside Work', { timeout: 30_000 }, async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-antigravity-')));
  const cli = path.join(directory, 'agy');
  const endpoint = 'fixture';
  const denied = 'Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location.';
  const initialPrompt = 'ACP task';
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
if (process.argv[2] === '--version') {
  console.log('0.9.0');
  process.exit(0);
}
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
  { id: 'mode', category: 'mode', type: 'select', currentValue: 'auto', options: [{ value: 'default' }, { value: 'auto' }] },
];
createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params,result} = JSON.parse(line);
  if (id === 'test-approval') {
    if (result?.outcome?.optionId !== 'once') process.exit(49);
    return emit({id:running,result:{stopReason:'end_turn'}});
  }
  if (id === 'test-protected') {
    if (result?.action !== 'cancel') process.exit(56);
    return emit({id:running,result:{stopReason:'end_turn'}});
  }
  if (id === 'test-form' || id === 'test-write-in' || id === 'test-choice' || id === 'test-denial') {
    if (id === 'test-form' ? result?.action !== 'accept' || result.content?.q1 !== '12' || 'q1_other' in result.content :
        id === 'test-write-in' ? result?.action !== 'accept' || result.content?.q1 !== 'other' || result.content.q1_other !== 'August' :
        id === 'test-choice' ? result?.outcome?.outcome !== 'selected' || result.outcome.optionId !== 'blue' :
        result?.outcome?.outcome !== 'cancelled')
      process.exit(54);
    if (id === 'test-write-in')
      emit({method:'session/update',params:{sessionId:nativeId,update:{
        sessionUpdate:'tool_call_update',toolCallId:'form-call',title:'Run ask_question',
        status:'completed',rawOutput:result.content,
      }}});
    if (id !== 'test-denial')
      emit({method:'session/update',params:{sessionId:nativeId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Received '+id}}}});
    return emit({id:running,result:{stopReason:'end_turn'}});
  }
  const reply = result => emit({id,result});
  if (method === 'initialize') {
    if (!params.clientCapabilities?.elicitation?.form) process.exit(55);
    return reply({protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}});
  }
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
    const textInput = fs.existsSync('first-input') ? fs.readFileSync('first-input','utf8') : fs.readFileSync('task-input','utf8');
    const history = [['user_message_chunk',textInput],['agent_message_chunk','Native ACP history']];
    if (fs.existsSync('denied-history') && !fs.existsSync('first-input')) {
      history.push(['user_message_chunk',fs.readFileSync('denial-input','utf8')],['agent_message_chunk','⚠ ' + ${JSON.stringify(denied)}]);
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
    const command = params.prompt[0].text.split('\\n', 1)[0];
    if (command === 'ACP task') require('node:fs').writeFileSync('task-input',params.prompt[0].text);
    if (command === 'denied') require('node:fs').writeFileSync('denial-input',params.prompt[0].text);
    if (command === 'ask' || command === 'decline' || command === 'follow') {
      if (process.argv.includes('--dangerously-skip-permissions') !== (command === 'follow') ||
          (command !== 'follow' && config.find(row => row.id === 'mode').currentValue !== 'default')) process.exit(48);
      running=id;
      const approval = command === 'decline' ? 'test-denial' : 'test-approval';
      const toolCall = {toolCallId:'write',title:'write test file',name:'run_command',
        args:{CommandLine:'echo hello'},rawInput:{CommandLine:command === 'ask' ? 'echo hello' : 'echo different'}};
      return emit({id:approval,method:'session/request_permission',params:{sessionId:nativeId,toolCall,options:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'}]}});
    }
    if (command === 'question-protected') {
      running=id;
      return emit({id:'test-protected',method:'elicitation/create',params:{
        sessionId:nativeId,mode:'form',message:'Enter the password',
        requestedSchema:{properties:{token:{type:'string',format:'password',title:'Enter the password'}}}
      }});
    }
    if (command === 'question-form' || command === 'question-write-in') {
      running=id;
      const custom = command === 'question-write-in';
      emit({method:'session/update',params:{sessionId:nativeId,
        update:{sessionUpdate:'tool_call',title:custom?'Run ask_question':'ask_question',toolCallId:'form-call',status:'pending'}}});
      return emit({id:custom?'test-write-in':'test-form',method:custom?'elicitation/create':'_antigravity/elicitation/create',params:{
        sessionId:nativeId,toolCallId:'form-call',mode:'form',message:'The agent has a question.',
        requestedSchema:{required:['q1'],properties:{
          q1:{type:'string',title:'Which month?',oneOf:[
            {const:'12',title:'December'},{const:'other',title:'Other'}
          ]},
          q1_other:{type:'string',title:'Specify another month'}
        }}
      }});
    }
    if (command === 'question-choice') {
      running=id;
      return emit({id:'test-choice',method:'session/request_permission',params:{
        sessionId:nativeId,toolCall:{toolCallId:'interaction_1',title:'Choose a color.'},
        options:[{kind:'allow_once',optionId:'blue',name:'Blue'}]
      }});
    }
    if (command === 'question-ended') {
      emit({method:'session/update',params:{sessionId:nativeId,update:{
        sessionUpdate:'tool_call',title:'Run ask_question',toolCallId:'ask-layout',status:'failed',
        rawInput:{question:'Which layout?',options:['Grid','List']},
      }}});
      return reply({stopReason:'end_turn'});
    }
    if (command === 'Grid' && resumed) {
      emit({method:'session/update',params:{sessionId:nativeId,update:{
        sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Grid layout applied.'},
      }}});
      return reply({stopReason:'end_turn'});
    }
    if (!process.argv.includes('--dangerously-skip-permissions')) process.exit(50);
    if (command === 'hold') { running = id; return; }
    const update = update => emit({method:'session/update',params:{sessionId:nativeId,update}});
    if (command === 'denied') {
      for (const text of ['\\n⚠ ', ${JSON.stringify(denied)}, '\\n'])
        update({sessionUpdate:'agent_message_chunk',messageId:'warning',content:{type:'text',text}});
      return reply({stopReason:'end_turn'});
    }
    if (command === 'discuss') {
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
    expect((await adapter.probe()).loginCommand).toMatch(/\/agy' 'login'$/);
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
    const firstInput = (await turn()).steps[0].input;
    expect(withoutWorkOutputDirectory(firstInput)).toBe(initialPrompt);
    expect((await turn()).steps).toMatchObject([
      { kind: 'started' }, { kind: 'tool', name: 'read' }, { kind: 'tool-result', callId: 'tool-1' },
      { kind: 'message', output: 'New ACP answer' },
    ]);
    const route = `work/sessions/${task_id}/open`;
    expect((await request(route)).status).toBe(405);
    const opening = await request(route, undefined, 'POST');
    expect(opening.status, await opening.clone().text()).toBe(200);
    expect(await opening.json()).toMatchObject({ task_id, openInWork: true, detail: { turns: [{ task: { id: (await turn()).task.id },
      steps: [{ kind: 'started', input: firstInput }, { kind: 'message', output: 'Native ACP history' }] }] } });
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
    expect((await turn()).steps).toMatchObject([{kind:'started'}]);
    expect(withoutWorkOutputDirectory((await turn()).steps[0].input)).toBe('denied');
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
    // Simulate a failed turn saved before Work stopped adding receipt instructions.
    const sessionFile = path.join(directory, 'sessions', attached.task_id.slice('agent_agv_'.length) + '.json');
    const legacy = JSON.parse(await readFile(sessionFile, 'utf8'));
    const failedTurn = legacy.turns.at(-1);
    failedTurn.task.userMessage += '\n' + workInputReceipt;
    failedTurn.steps[0].input = failedTurn.task.userMessage;
    await writeFile(sessionFile, JSON.stringify(legacy));
    const textCopy = path.join(path.dirname(failedInput.attachments[0].path), '2-报告 1.txt');
    const retryAttached = () => request(attachedResource + '/retry', { input_turn_id: failedTurn.task.id });
    expect((await request(attachedResource + '/retry', {})).status).toBe(409);
    await writeFile(textCopy, 'other');
    expect((await retryAttached()).status).toBe(409);
    await rm(textCopy);
    expect((await retryAttached()).status).toBe(409);
    await writeFile(textCopy, 'first');
    expect((await retryAttached()).status).toBe(201);
    await vi.waitFor(async () => expect((await attachedTurn()).steps.at(-1).output).toBe('Resumed ACP answer'));
    expect((await attachedTurn()).steps[0]).toMatchObject({input:'inspect retry', attachments:failedInput.attachments});
    adapter.confirmApproval=vi.fn(async()=>true);
    expect((await request(`${resource}/messages`,{message:'follow'})).status).toBe(200);
    await vi.waitFor(async()=>expect((await turn()).task.status).toBe('done'),{timeout:5000});
    expect(adapter.confirmApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({taskId:task_id}), true);
    adapter.confirmApproval=vi.fn(async()=>true);
    await network.bridge.setPermission('agv','ask');
    expect((await request(`${resource}/messages`,{message:'ask'})).status).toBe(200);
    await vi.waitFor(async()=>expect((await turn()).task.status).toBe('done'),{timeout:5000});
    expect(adapter.confirmApproval).toHaveBeenCalledWith(expect.objectContaining({preview:'echo hello',detail:expect.stringContaining('write test file')}), false);
    for (const [message, question, requestId, answer] of [
      ['question-form', 'Which month?', 'test-form', 'December'],
      ['question-write-in', 'Which month?', 'test-write-in', 'August'],
      ['question-choice', 'Choose a color.', 'test-choice', 'Blue'],
    ]) {
      expect((await request(`${resource}/messages`, {message})).status).toBe(200);
      await vi.waitFor(async () => expect((await turn()).task.waiting).toMatchObject({kind:'input',requestId}));
      const before = (await turn()).task;
      await network.collectResults();
      const route = `work/items/${item.id}`;
      const pending = (await (await request(route)).json()).questions.at(-1);
      expect(pending).toMatchObject({status:'open',prompt:question,
        resume:{taskId:task_id,native:{turnId:before.id,requestId}}});
      const reply = (answer:string) => request(route+'/questions',{id:pending.id,action:'answer',answer});
      if (requestId === 'test-choice') {
        expect(pending.options).toEqual(['Blue']);
        expect((await reply('Red')).status).toBe(400);
      } else {
        expect(pending.options).toEqual(['December']);
        expect(pending.resume.native.optionsOnly).toBeUndefined();
      }
      expect((await reply(answer)).status).toBe(200);
      expect((await reply(answer)).status).toBe(200);
      expect((await reply(answer+'!')).status).toBe(409);
      await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'));
      expect((await turn()).task.id).toBe(before.id);
      if (requestId === 'test-write-in')
        expect((await turn()).steps).toMatchObject([
          {kind:'started'}, {kind:'tool',name:'ask_question'},
          {kind:'tool-result',failed:false,output:JSON.stringify({q1:'other',q1_other:'August'})},
          {kind:'message'},
        ]);
      network.bridge.invalidate();
      await network.collectResults();
      const receipt = (await network.snapshot()).results?.entries.find(row => row.id === before.id);
      expect(receipt).toMatchObject({status:'done',summary:'Received '+requestId,taskId:task_id});
      expect(receipt?.needsInput).toBeFalsy();
      expect(adapter.confirmApproval).toHaveBeenCalledTimes(1);
    }
    expect((await request(resource+'/messages',{message:'question-protected'})).status).toBe(200);
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'));
    expect(JSON.stringify((await turn()).steps)).not.toContain('Enter the password');
    network.bridge.invalidate();
    await network.collectResults();
    const protectedItem = (await network.snapshot()).items?.find(row=>row.id===item.id);
    expect(protectedItem?.inputRequest).toBeUndefined();
    expect(protectedItem?.questions?.some(question => question.status === 'open')).toBe(false);
    adapter.confirmApproval = vi.fn(async () => false);
    expect((await request(`${resource}/messages`, {message:'decline'})).status).toBe(200);
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'));
    const deniedTurn = await turn();
    expect(adapter.confirmApproval).toHaveBeenCalledWith(expect.objectContaining({
      preview:undefined, detail:expect.stringContaining('echo different'),
    }), false);
    expect(deniedTurn.steps.at(-1)).toMatchObject({kind:'tool-result',callId:'write',failed:true});
    network.bridge.invalidate();
    await network.collectResults();
    const denial = (await network.snapshot()).results?.entries.find(row => row.id === deniedTurn.task.id);
    expect(denial).toMatchObject({status:'done',noOutput:true,taskId:task_id});
    expect(denial?.deliveryVersion).toBeUndefined();

    expect((await request(resource+'/messages',{message:'question-ended'})).status).toBe(200);
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'));
    network.bridge.invalidate();
    await network.collectResults();
    const issue = (await network.snapshot()).items?.find(row=>row.id===item.id)?.inputRequest;
    expect(issue?.questions).toEqual([{prompt:'Which layout?',options:['Grid','List']}]);
    const reply = await request('work/blockers',{id:issue!.id,action:'retry',answers:['Grid']});
    expect(reply.status,await reply.clone().text()).toBe(200);
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('done'));
    network.bridge.invalidate();
    await network.collectResults();
    expect((await network.snapshot()).items?.find(row=>row.id===item.id)?.stage).toBe('review');
    expect(adapter.confirmApproval).not.toHaveBeenCalledWith(expect.objectContaining({detail:expect.stringContaining('Grid')}), expect.any(Boolean));

    expect((await request(resource+'/messages',{message:'question-form'})).status).toBe(200);
    await vi.waitFor(async () => expect((await turn()).task.waiting?.kind).toBe('input'));
    await network.collectResults();
    adapter.close();
    await vi.waitFor(async () => expect((await turn()).task.status).toBe('interrupted'));
    network.bridge.invalidate();
    await network.collectResults();
    expect((await network.snapshot()).items?.find(row=>row.id===item.id)?.stage).toBe('blocked');
  } finally {
    network.bridge.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('dispatches Gemini CLI through Work and retains results, resume context, and cancellation', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-gemini-')));
  const cli = path.join(directory, process.platform === 'win32' ? 'node_modules/@google/gemini-cli/dist/index.js' : 'gemini');
  const endpoint = 'fixture';
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory, endpoint }));
  network.readTasks = async () => ({ endpoint, tasks: [] });
  network.sceneIds = () => ['scene'];
  const openBridge = () => {
    const adapters = googleCLIAdapters(directory, path.join(directory, 'managed'), process.execPath, [directory], '', directory);
    const bridge = new AgentBridge([...adapters]);
    for (const adapter of adapters) {
      adapter.permissionMode = () => 'full-access';
      adapter.executionEnabled = () => bridge.executionEnabled(adapter.id);
    }
    return bridge;
  };
  const request = (resource: string, body?: object, method = body ? 'POST' : 'GET') => network.handle(new Request(`beings://desktop/api/${resource}`, {
    method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }));
  try {
    await mkdir(path.dirname(cli), { recursive: true });
    if (process.platform !== 'win32') await symlink(process.execPath, path.join(directory, 'node'));
    await writeFile(cli, `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.32.1'); process.exit(0); }
if (!args.includes('stream-json') || !args.includes('yolo')) process.exit(42);
const prompt = readFileSync(0, 'utf8');
const message = prompt.split('\\n', 1)[0];
if (prompt.includes('legacy.txt')) {
  const file = JSON.parse(prompt.trim().split('\\n').at(-1)).path;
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
else if (message === 'tool-denied') {
  emit({type:'tool_use',tool_id:'write',tool_name:'write_file',parameters:{file_path:'report.md'}});
  emit({type:'tool_result',tool_id:'write',status:'error',error:{type:'permission_denied',message:'No permission'}});
  emit({type:'message',role:'assistant',content:'Generated report.\\nWORK_DELIVERED'});
  emit({type:'result',status:'success'});
}
else if (message === 'wait') { setInterval(() => {}, 1000); }
else {
  emit({ type: 'tool_use', tool_id: 'read-1', tool_name: 'read_file', parameters: { cwd: process.cwd() } });
  emit({ type: 'tool_result', tool_id: 'read-1', status: 'success', output: 'fixture' });
  emit({ type: 'message', role: 'assistant', content: args[args.indexOf('--resume') + 1] === session ? 'Resumed ' : 'New ', delta: true });
  emit({ type: 'message', role: 'assistant', content: 'Gemini result', delta: true });
  emit({ type: 'result', status: 'success' });
}
`, { mode: 0o700 });
    network.bridge = openBridge();
    const project = await (await request('subagent/projects', { directory })).json();
    const item = JSON.parse(await network.context(`create ${JSON.stringify({ title: '生成活动说明', projectId: project.id, executor: 'gemini' })}`));
    const connections = await request('work/agents');
    expect(connections.status).toBe(200);
    expect(await connections.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'agv', available: false, canExecute: false }),
      expect.objectContaining({ id: 'gemini', available: true, canExecute: true, source: 'external',
        runtime: expect.objectContaining({version:'0.32.1'}),
        capabilities: { historyImport: true, steer: false, attachments: 'file' } }),
    ]));
    expect((await request('work/agents/gemini/models')).status).toBe(404);
    expect((await request('work/agents/gemini', { permission: 'ask' }, 'PATCH')).status).toBe(400);
    await expect(network.bridge.start('agv',directory,'wrong CLI')).rejects.toMatchObject({status:503});
    const imports = await request('work/imports');
    expect(imports.status).toBe(200);
    expect((await imports.json()).agents.map((agent: { id: string }) => agent.id)).toEqual(['agv', 'gemini']);
    const launch = await request(`work/items/${item.id}/runs`, { scene_id: 'scene' });
    expect(launch.status, await launch.clone().text()).toBe(201);
    const { task_id } = await launch.json();
    expect(task_id).toMatch(/^agent_gemini_/);
    const resource = `subagent/tasks/${task_id}`;
    const lastTurn = async () => (await (await request(resource)).json()).turns.at(-1);
    await vi.waitFor(async () => expect((await lastTurn()).task.status).toBe('done'));
    expect(withoutWorkOutputDirectory((await lastTurn()).steps[0].input)).toBe(item.title);
    expect((await lastTurn()).steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'started' }),
      expect.objectContaining({ kind: 'tool', callId: 'read-1', input: JSON.stringify({ cwd: directory }) }),
      expect.objectContaining({ kind: 'message', output: 'New Gemini result' }),
    ]));
    await vi.waitFor(async () => {
      network.bridge!.invalidate();
      await network.collectResults();
      expect((await network.snapshot()).items?.find(row => row.id === item.id)?.executions?.[0]).toMatchObject({ taskId: task_id });
    }, { timeout: 3000 });

    network.bridge.close();
    network.bridge = openBridge();
    expect((await request(`${resource}/messages`, { message: 'continue' })).status).toBe(200);
    await vi.waitFor(async () => expect((await lastTurn()).steps.at(-1)?.output).toBe('Resumed Gemini result'));
    await vi.waitFor(async () => expect((await lastTurn()).task.status).toBe('done'));
    network.chooseFiles = async () => [new File(['legacy content'], 'legacy.txt')];
    network.bridge.invalidate();
    await network.context('send-with-files', undefined, 'scene', {task_id});
    await vi.waitFor(async () => expect((await lastTurn()).task.status).toBe('done'));
    expect(withoutWorkOutputDirectory((await lastTurn()).steps[0].input)).toBe('legacy.txt');
    expect((await lastTurn()).steps[0]).toMatchObject({attachments:[{type:'file',name:'legacy.txt'}]});
    expect((await request(`${resource}/messages`, { message: 'wait' })).status).toBe(200);
    expect((await request(`${resource}/cancel`, {})).status).toBe(200);
    expect((await lastTurn()).task.status).toBe('cancelled');

    expect((await request(`${resource}/messages`, {message:'tool-denied'})).status).toBe(200);
    await vi.waitFor(async()=>expect((await lastTurn()).task.status).toBe('done'));
    const refusal = await lastTurn();
    expect(refusal.steps).toContainEqual(expect.objectContaining({kind:'tool-result',denied:true,failed:true}));
    network.bridge.invalidate();
    await network.collectResults();
    const result = (await network.snapshot()).results?.entries.find(row=>row.id===refusal.task.id);
    expect(result).toMatchObject({status:'done',noOutput:true});
    expect(result?.deliveryVersion).toBeUndefined();

    expect((await request(`${resource}/messages`, { message: 'denied' })).status).toBe(200);
    await vi.waitFor(async () => expect((await lastTurn()).task).toMatchObject({status:'failed',error:'HTTP 403 Forbidden'}));
    expect((await request(`${resource}/messages`, { message: 'auth error' })).status).toBe(200);
    await vi.waitFor(async () => expect((await lastTurn()).task).toMatchObject({ status: 'failed', error: '请在终端先登录 gemini，再重试此事项。' }));
    expect((await request('work/agents/gemini', { enabled: false }, 'PATCH')).status).toBe(200);
    const rejected = await request(`${resource}/messages`, { message: 'disabled' });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toEqual({ error: '已关闭此执行器的事项执行权限。' });
  } finally {
    network.bridge?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('uses the selected Gemini package for new and legacy sessions without claiming agy is installed', async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work google managed-')));
  const managed = path.join(directory, 'work-executors');
  const endpoint = 'fixture';
  const nativeId = '0c3d5ad2-4225-4161-864b-3184b4bdeeb1';
  const taskId = 'agent_agv_' + nativeId;
  const agv = path.join(directory, 'work-agv-sessions');
  const sessionId = 'c8153e44-6175-47e9-81f2-83d30843a003';
  const [antigravity, gemini] = googleCLIAdapters(directory, managed, process.execPath, [], '');
  const install = vi.fn(async (root: string) => {
    const legacy = install.mock.calls.length === 1;
    const entry = path.join(root, 'node_modules/@google/gemini-cli', legacy ? 'dist/index.js' : 'bundle/gemini.js');
    await mkdir(path.dirname(entry), { recursive: true });
    await writeFile(entry, `
      const args = process.argv.slice(2);
      const version = '${legacy ? '0.32.1' : '0.74.1'}';
      if (args.includes('--version')) { console.log(version); process.exit(0); }
      if (!args.includes('stream-json') || args.includes('acp')) process.exit(42);
      const message = require('node:fs').readFileSync(0, 'utf8');
      const emit = event => console.log(JSON.stringify(event));
      const resumed = args.includes('--resume') && args[args.indexOf('--resume') + 1] === '${sessionId}';
      emit({type:'init', session_id:'${sessionId}'});
      emit({type:'message', role:'assistant', content:version + (resumed ? ':resumed' : ':new')});
      if (message === 'wait') setInterval(() => {}, 1000);
      else emit({type:'result',status:'success'});
    `);
  });
  const bridge = new AgentBridge([antigravity, gemini], undefined, {gemini:install});
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({directory, endpoint}));
  network.bridge = bridge;
  network.readTasks = async () => ({endpoint,tasks:[]});
  network.sceneIds = () => ['scene'];
  const submitLegacy = (message: string) => network.handle(new Request(`beings://desktop/api/subagent/tasks/${taskId}/messages`, {
    method:'POST', headers:{'X-Being-Endpoint':endpoint,'Content-Type':'application/json'}, body:JSON.stringify({message}),
  }));
  const legacyTurn = async () => (await antigravity.read(nativeId)).turns!.at(-1)!;
  try {
    await mkdir(agv);
    const legacyFile = path.join(agv, nativeId + '.json');
    const log = JSON.stringify({geminiId:sessionId,turns:[{
      task:{id:taskId+':start',nativeId,executor:'agv',session:nativeId,workdir:directory,sceneId:'scene',
        createdAt:1,endedAt:2,status:'done',brief:'Old Gemini'},
      steps:[{at:2,kind:'message',output:'Legacy answer'}],
    }]});
    await writeFile(legacyFile, log);
    const ledger = new WorkItems(path.join(directory,'work-projects','items'));
    await ledger.rememberNative(endpoint, taskId);
    expect(await antigravity.nativeSessionLaunch(nativeId)).toEqual({kind:'work'});
    expect(await readFile(legacyFile,'utf8')).toBe(log);
    await expect(gemini.read(nativeId)).rejects.toMatchObject({status:404});
    // A second ledger can contain the same native ID. Only the full Work ID selects a session.
    const otherId = 'agent_gemini_' + nativeId;
    const otherFile = path.join(directory, 'work-gemini-sessions', nativeId + '.json');
    const otherLog = JSON.stringify({cli:'gemini',geminiId:'other-session',turns:[{
      task:{id:otherId+':start',nativeId,executor:'gemini',session:nativeId,workdir:directory,sceneId:'scene',
        createdAt:3,endedAt:4,status:'done',brief:'New Gemini'},
      steps:[{at:4,kind:'message',output:'Separate answer'}],
    }]});
    await mkdir(path.dirname(otherFile));
    await writeFile(otherFile, otherLog);
    await ledger.rememberNative(endpoint, otherId);
    const snapshot = await network.snapshot();
    expect(snapshot.tasks).toContainEqual(expect.objectContaining({
      id:taskId, executor:'agv', runtimeExecutor:'gemini', resultPreview:'Legacy answer',
    }));
    const threads = workThreads(snapshot.tasks);
    expect(workTaskList(snapshot, threads, 'project').map(row => [row.id, row.executor])).toEqual([
      [otherId, 'gemini'], [taskId, 'gemini'],
    ]);
    expect((await bridge.selectedTasks([taskId,otherId])).map(row=>[row.id,row.resultPreview])).toEqual([
      [taskId,'Legacy answer'],[otherId,'Separate answer'],
    ]);
    expect(await bridge.install('gemini')).toMatchObject({changed:true});
    expect(await gemini.probe()).toMatchObject({version:'0.32.1',loginCommand:expect.stringContaining('index.js')});
    expect((await bridge.connections()).map(row=>[row.id,row.available,row.canExecute])).toEqual([
      ['agv',false,false],['gemini',true,false],
    ]);
    await expect(gemini.start(directory,'supervised')).rejects.toMatchObject({status:409});
    for(const adapter of [antigravity,gemini]) {
      adapter.permissionMode = () => 'full-access';
      adapter.executionEnabled = () => bridge.executionEnabled(adapter.id);
    }
    for (const id of ['agv','gemini']) {
      await bridge.setExecutionEnabled(id,false);
      expect((await submitLegacy('disabled')).status).toBe(403);
      await bridge.setExecutionEnabled(id,true);
    }
    await bridge.setPermission('agv','ask');
    expect((await submitLegacy('ask')).status).toBe(409);
    await bridge.setPermission('agv','follow');
    const started = await submitLegacy('wait');
    expect(started.status, await started.text()).toBe(200);
    await vi.waitFor(async()=>expect((await legacyTurn()).steps.at(-1)?.output).toBe('0.32.1:resumed'));
    await expect(bridge.install('gemini','upgrade')).rejects.toMatchObject({status:409});
    expect(install).toHaveBeenCalledTimes(1);
    await antigravity.cancel(nativeId);
    bridge.invalidate();
    await network.collectResults();
    expect(await bridge.install('gemini','upgrade')).toMatchObject({changed:true});
    expect(await gemini.probe()).toMatchObject({version:'0.74.1',loginCommand:expect.stringContaining('gemini.js')});
    network.chooseFiles = async () => [new File(['attached'], 'legacy.txt')];
    const resumed = await network.context('send-with-files', undefined, 'scene', {
      task_id: taskId, message: 'continue',
    });
    expect(JSON.parse(resumed)).toEqual({task_id:taskId});
    await vi.waitFor(async()=>expect(await legacyTurn()).toMatchObject({task:{status:'done',executor:'agv'}}));
    expect((await legacyTurn()).steps[0]).toMatchObject({
      input:'continue', attachments:[{type:'file',name:'legacy.txt'}],
    });
    expect((await legacyTurn()).steps.at(-1)?.output).toBe('0.74.1:resumed');
    expect((await legacyTurn()).task.id).toMatch(/^agent_agv_/);
    bridge.invalidate();
    await network.collectResults();
    expect((await network.snapshot()).results?.entries).toContainEqual(expect.objectContaining({
      taskId, executor:'gemini', status:'done',
    }));
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => network.handle(new Request(url, init)));
    const work = new WorkModel();
    work.configure(endpoint);
    work.snapshot = await network.snapshot();
    work.selectedId = otherId;
    await work.loadDetails();
    expect(work.conversation[0].steps[0].output).toBe('Separate answer');
    work.select(taskId);
    await work.loadDetails();
    expect(work.conversation[0].steps[0].output).toBe('Legacy answer');
    expect(work.currentExecutor).toBe('gemini');
    expect(work.ready).toBe(true);
    work.drafts[taskId] = 'from renderer';
    work.runs.addDraftAttachments([new File(['attached'], 'renderer.txt')]);
    await work.runs.send(false, 'scene');
    await vi.waitFor(async () => expect(await legacyTurn()).toMatchObject({
      task: {status:'done', userMessage:'from renderer'},
      steps: expect.arrayContaining([expect.objectContaining({
        attachments:[expect.objectContaining({name:'renderer.txt'})],
      })]),
    }));
    expect(await readFile(otherFile,'utf8')).toBe(otherLog);
    const id = await gemini.start(directory,'new');
    await vi.waitFor(async()=>expect((await gemini.read(id)).turns?.[0].task.status).toBe('done'));
    expect((await gemini.read(id)).turns?.[0].steps.at(-1)?.output).toBe('0.74.1:new');
    await expect(antigravity.read(id)).rejects.toMatchObject({status:404});
    expect((await antigravity.status()).available).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    bridge.close();
    await rm(directory,{recursive:true,force:true});
  }
});
