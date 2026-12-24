import {contextCapability} from '../../desktop/main/chat/context-capability';
import {ClientCapabilityRuntime} from '../../desktop/main/capabilities/runtime';
import {workCapability} from '../../desktop/main/work/capability';
import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ClientCommandServer } from '../../desktop/main/portal/client-server';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { handleClientCommand, type ClientHistory } from '../../desktop/renderer/chat/services/client-commands';

const history: ClientHistory = {
  context: async (id, limit) => {
    expect(limit).toBe(50);
    return id === 'empty' ? [] : [{ seq: 1, scene_id: id, role: 'user', content: '你好', at: '2026-09-21T00:00:00Z' }];
  },
  scenes: async () => [{ sceneId: 'a', messageCount: 2 }, { sceneId: 'b', label: '讨论', messageCount: 3, lastActive: '2026-09-21T00:00:00Z' }],
};
describe('client commands', () => {
  it('returns allow-once through the actual HTTP approval channel without cancelling consent', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'client-approval-'));
    let shown!: () => void;
    const ready = new Promise<void>(resolve => { shown = resolve; });
    const dialogs = new ApprovalDialogs(view => { if (view) shown(); });
    const approval = new ToolApproval(input => dialogs.request(input));
    const server = new ClientCommandServer(path.join(directory, 'client.json'), () => 'fixture', {'security-approve':(request, signal) => approval.request(request, signal)});
    try {
      await server.start();
      const { port, token } = JSON.parse(await readFile(path.join(directory, 'client.json'), 'utf8'));
      const post = () => fetch(`http://127.0.0.1:${port}/command`, { method:'POST', headers:{authorization:`Bearer ${token}`}, body:JSON.stringify({
        endpoint:'fixture',verb:'security-approve',args:JSON.stringify({tool:'portal_exec',workspace:directory,arguments:{command:'echo approved'}}),
      }) }).then(res => res.json());
      const response = post();
      await ready;
      const firstId = dialogs.current()!.id;
      const concurrent = post();
      dialogs.answer(firstId, true);
      expect(await response).toEqual({text:'allow-once'});
      await vi.waitFor(() => expect(dialogs.current()?.id).toBeTruthy());
      expect(dialogs.current()!.id).not.toBe(firstId);
      dialogs.answer(dialogs.current()!.id, true);
      expect(await concurrent).toEqual({text:'allow-once'});
      expect(dialogs.current()).toBeNull();
    } finally { await server.close(); await rm(directory, {recursive:true,force:true}); }
  });
  it('uses explicit or calling scene, gives actionable empty/missing errors', async () => {
    expect(await handleClientCommand(history, 'context', '', 'a')).toContain('Scene a');
    expect(await handleClientCommand(history, 'context', ' b ', 'a')).toContain('Scene b');
    expect(await handleClientCommand(history, 'context', 'empty')).toContain('no locally cached');
    await expect(handleClientCommand(history, 'context', '')).rejects.toThrow('No calling scene');
    await expect(handleClientCommand(history, 'context', 'a b')).rejects.toThrow('Usage');
    await expect(handleClientCommand(history, 'scenes', 'extra')).rejects.toThrow('Usage');
    await expect(handleClientCommand(history, 'shell', 'echo bad')).rejects.toThrow('unknown');
  });
  it('lists activity and counts and bounds large Unicode messages', async () => {
    const scenes = await handleClientCommand(history, 'scenes', '');
    expect(scenes.indexOf('b — 讨论')).toBeLessThan(scenes.indexOf('a |'));
    expect(scenes).toContain('messages: 3');
    const output = await handleClientCommand({ ...history, context: async () => Array.from({ length: 50 }, (_, seq) => ({ seq, role: 'being', content: '文'.repeat(50_000) })) }, 'context', 'a');
    expect(output.length).toBeLessThan(49_000);
    expect(output).toContain('[truncated]');
  });
  it('authenticates local requests and rejects Being changes before and during reads', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'client-commands-'));
    let endpoint = 'https://fixture.test/a';
    let switchDuringRead = false;
    const server = new ClientCommandServer(path.join(directory, 'client.json'), () => endpoint, {},new ClientCapabilityRuntime([contextCapability(async request => {
      if (switchDuringRead) endpoint = 'https://fixture.test/b';
      return handleClientCommand(history, request.verb, request.args, request.sceneId);
    })],async()=>{}));
    try {
      await server.start();
      const { port, token } = JSON.parse(await readFile(path.join(directory, 'client.json'), 'utf8'));
      const post = (authorization = `Bearer ${token}`, override = {}) => fetch(`http://127.0.0.1:${port}/command`, { method: 'POST', headers: { authorization }, body: JSON.stringify({ endpoint: 'https://fixture.test/a', verb: 'capability', call:{capability:'context',operation:'context.read',supervised:false,allowExec:false}, sceneId: 'a', ...override }) });
      expect((await post('bad')).status).toBe(403);
      expect((await post(undefined, { endpoint: 'https://fixture.test/b' })).status).toBe(409);
      expect((await (await post()).json()).text).toContain('你好');
      switchDuringRead = true;
      expect((await post()).status).toBe(409);
    } finally { await server.close(); await rm(directory, { recursive: true, force: true }); }
  });
});

it('validates Desktop operations, retains user command routing and fences an ABA connection change',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'client-capability-'));
  const registration=path.join(directory,'client.json');
  const run=vi.fn(async()=> 'ok');
  const plans:unknown[]=[];
  const server=new ClientCommandServer(registration,()=> 'fixture',{},new ClientCapabilityRuntime([workCapability(run)],async(request,plan)=>{
    plans.push({request,plan});
    if(plan.operation==='task.create') server.invalidate();
  }));
  try {
    await server.start();
    const {port,token,capabilityProtocol}=JSON.parse(await readFile(registration,'utf8'));
    expect(capabilityProtocol).toBe(2);
    const post = (call:object)=>fetch('http://127.0.0.1:'+port+'/command',{
      method:'POST',headers:{authorization:'Bearer '+token},
      body:JSON.stringify({endpoint:'fixture',sceneId:'actual',verb:'capability',call:{capability:'work',allowExec:false,supervised:true,...call}})
    }).then(r=>r.json());
    for (const capability of ['security-approve','file-trash','home-web','workdir-check','constructor','__proto__']) {
      expect((await post({capability})).error).toBeTruthy();
    }
    for (const spoof of [{caller:'heart'}, {generation:2}, {sceneId:'fake'}, {effect:'read'}, {legacy:'cli task list'}]) {
      expect(await post({operation:'task.list',...spoof})).toHaveProperty('error');
    }
    expect(await post({operation:'task.get.help'})).toHaveProperty('text');
    expect(await post({operation:'task.create',input:{effect:'read'}})).toHaveProperty('error');
    expect(await post({operation:'task.get.help',input:{title:'x'}})).toHaveProperty('error');
    expect(await post({command:'cli task create --input {"title":"file","effect":"read"}'})).toMatchObject({error:expect.stringContaining('invalid_parameter')});
    expect(plans).toEqual([]);
    expect(await post({operation:'task.list',input:{scope:'scene'}})).toEqual({text:'ok'});
    expect(plans[0]).toMatchObject({request:{sceneId:'actual'},plan:{effect:'read',input:{scope:'scene'}}});
    expect(await post({operation:'task.delete',id:'work_1'})).toEqual({text:'ok'});
    expect(plans[1]).toMatchObject({plan:{effect:'destructive',businessConfirmation:true}});
    expect(await post({command:'cli run start --input {"item_id":"work_1"}'})).toEqual({text:'ok'});
    expect(plans[2]).toMatchObject({plan:{operation:'run.start',effect:'execute',allowExec:false,input:{item_id:'work_1'}}});
    for (const command of ['cli project add --input {"directory":"/example"}', 'add-project {"directory":"/example"}']) {
      expect(await post({command})).toEqual({text:'ok'});
      expect(plans.at(-1)).toMatchObject({plan:{operation:'project.add',businessConfirmation:true,input:{directory:'/example'}}});
    }
    expect(await post({operation:'task.create',input:{title:'file'}})).toHaveProperty('error');
    expect(run).toHaveBeenCalledTimes(5);
  } finally { await server.close(); await rm(directory,{recursive:true,force:true}); }
});

it('keeps planning help out of Work operation approval and retains the source for record reads',async()=>{
  const run=vi.fn(async()=> 'ok');
  const runtime=new ClientCapabilityRuntime([workCapability(run)],async()=>{});
  const submission={id:'message',summary:'Plan and check progress',manual:false};
  const context={caller:'heart' as const,endpoint:'fixture',sceneId:'scene',generation:1,signal:new AbortController().signal,submission};
  for (const operation of ['goal.plan','goal.list'])
    await runtime.invoke({capability:'work',operation,input:{},supervised:true,allowExec:false},context);
  expect(run).toHaveBeenNthCalledWith(1,'plan',expect.anything(),context.sceneId,{},undefined,expect.any(Function),false);
  expect(run).toHaveBeenNthCalledWith(2,expect.any(String),expect.anything(),context.sceneId,expect.anything(),submission,expect.any(Function),false);
});

it('charges the Work execution budget only outside domain approval and keeps cancellation live',async()=>{
  vi.useFakeTimers();
  try {
    for (const outcome of ['allow','timeout','cancel']) {
      const abort=new AbortController();
      const run=vi.fn(async (_command,signal,_scene,_input,_source,waitForApproval)=>{
        await new Promise(resolve=>setTimeout(resolve,3000));
        await waitForApproval(new Promise(resolve=>setTimeout(resolve,10000)));
        signal.throwIfAborted();
        await new Promise(resolve=>setTimeout(resolve,outcome==='timeout'?5500:4500));
        signal.throwIfAborted();
        return 'created';
      });
      const runtime=new ClientCapabilityRuntime([workCapability(run)],async()=>{});
      const response=runtime.invoke({capability:'work',operation:'goal.create',input:{title:'Test'},allowExec:true,supervised:true},
        {caller:'heart',endpoint:'fixture',sceneId:'scene',generation:1,signal:abort.signal,submission:{id:'message',summary:'Create',manual:false}});
      const check=outcome==='allow'?expect(response).resolves.toBe('created'):
        expect(response).rejects.toThrow(outcome==='timeout'?'timeout':'cancelled');
      await vi.advanceTimersByTimeAsync(12000);
      if(outcome==='cancel')abort.abort(new Error('cancelled'));
      await vi.advanceTimersByTimeAsync(7000);
      await check;
      expect(run).toHaveBeenCalledOnce();
    }
  } finally { vi.useRealTimers(); }
});

it('keeps discovery separate from execution and trusts the local policy over a caller grant',async()=>{
  const { authorizeCapability } = await import('../../desktop/main/capabilities/policy');
  const prompt=vi.fn(async()=>false);
  const approval=new ToolApproval(prompt);
  const submit=(args:string,operation:string,allowExec:boolean)=>{
    const runtime=new ClientCapabilityRuntime([workCapability(async()=>args)],(context,plan)=>
      authorizeCapability(context,plan,approval,{allowExec,permissionMode:'supervised'}));
    return runtime.invoke({capability:'work',operation,supervised:false,allowExec:true,input:operation==='run.start'?{item_id:'work_1'}:{}},
      {caller:'heart',endpoint:'fixture',sceneId:'scene',generation:1,signal:new AbortController().signal});
  };
  await submit('plan','goal.plan',false);
  await expect(submit('run','run.start',false)).rejects.toThrow();
  expect(prompt).not.toHaveBeenCalled();
  await expect(submit('read-items','task.list',false)).rejects.toThrow('approval_denied');
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({tool:'portal_work',sceneId:'scene',detail:expect.stringContaining('task.list')}));
});

it('forwards a trusted full-access decision only to routine Work mutations with execution enabled', async () => {
  const { authorizeCapability } = await import('../../desktop/main/capabilities/policy');
  const approval = new ToolApproval(async () => false);
  const decisions: boolean[] = [];
  const runtime = new ClientCapabilityRuntime([
    workCapability(async (_command, _signal, _scene, _input, _submission, _wait, fullAccess) => {
      decisions.push(!!fullAccess);
      return 'ok';
    }),
  ], (context, plan) => authorizeCapability(context, { ...plan, businessConfirmation: 'domain' },
    approval, { allowExec: true, permissionMode: 'full-access' }));
  const source = {
    caller: 'heart' as const, endpoint: 'fixture', sceneId: 'scene', generation: 1,
    signal: new AbortController().signal, submission: { id: 'message', summary: 'Run', manual: false },
  };
  const start = { capability: 'work', operation: 'run.start', allowExec: true, supervised: false,
    input: { item_id: 'work_1', executor: 'codex' } };
  await runtime.invoke(start, source);
  await runtime.invoke({ ...start, supervised: true }, source);
  await runtime.invoke({ ...start, operation: 'task.delete', input: { item_id: 'work_1' } }, source);
  await expect(runtime.invoke({ ...start, allowExec: false }, source)).rejects.toThrow();
  expect(decisions).toEqual([true, false, false]);
});
