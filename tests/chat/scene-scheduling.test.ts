import { it, expect, vi } from 'vitest';
import { mkdir, mkdtemp, writeFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SceneTaskObserver, publicSceneTasks } from '../../desktop/main/subagent/tasks';
import { currentWorkContext, splitSchedulingHint, submittedPlanReceipts, withScheduling } from '../../desktop/renderer/chat/models/scheduling';
import { createSceneRuntime } from '../support/scene-runtime';
import { SceneQueueStore } from '../../desktop/renderer/chat/runtime/queue';
import { workDraftLink } from '../../desktop/renderer/shared/lib/navigation';
import type { ChatItem } from '../../desktop/renderer/chat/models/chat';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';

it('matches delayed Work execution by recorded request rather than timestamp or transport token', () => {
  const origin = { kind: 'message', role: 'user', id: 'origin', sceneId: 'a', createdAt: 1,
    text: workDraftLink('早先的任务', 'work_aaa11111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { kind: 'run', value: 'original-request' }) } as const;
  const unrelated = { ...origin, id: 'unrelated', createdAt: 10, text: '换个话题' };
  const history = [origin, unrelated] as ChatItem[];
  const run: SceneTask = { id: 'sub_a', sceneId: 'a', createdAt: 30, status: 'running', session: 'work-245f816b-d981-449a-abcb-8262aec7fa06' };
  expect(withScheduling(history, [run], { sceneId: 'a' })).toEqual(history);
  const rows = withScheduling(history, [run], { sceneId: 'a' }, { records: [], targets: [{
    id: 'work_aaa11111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: '早先的任务', stage: 'in_progress', createdAt: 1,
    launchReferences: [{ taskId: 'sub_a', requestId: 'original-request' }],
  }] });
  expect(rows[0]).toMatchObject({ id: 'origin', subagentReceipts: [run] });
  expect(rows[1]).toBe(unrelated);
});

it.each([
  [200, null],
  [199, 'running'],
  [199, 'queued'],
] as const)('retains earlier activity across %i finished rows and a %s follow-up', (count, status) => {
  const first = { task_id: 'sub_a', scene_id: 'a', status: 'running', created_ms: 1 };
  const history = Array.from({ length: count }, (_, i) => ({
    task_id: 'sub_done_' + i, scene_id: 'b', status: 'done', created_ms: i + 2,
  }));
  const last = { task_id: 'sub_b', scene_id: 'b', status, created_ms: count + 2 };
  const tasks = status ? [first, ...history, last] : [first, ...history];
  const rows = publicSceneTasks({ tasks }, new Set(['a', 'b']));
  expect(rows.map(row => [row.id, row.status])).toEqual(tasks.map(row => [row.task_id, row.status]));
});

it('caps only visible terminal history and preserves queued tasks in ledger order', () => {
  const tasks = Array.from({ length: 202 }, (_, i) => ({
    task_id: 'sub_' + i, scene_id: 'a', status: i === 1 ? 'queued' : 'cancelled', created_ms: i,
  }));
  const hidden = { task_id: 'sub_hidden', scene_id: 'private', status: 'running', created_ms: 202 };
  const rows = publicSceneTasks({ tasks: [...tasks, hidden] }, new Set(['a']));
  expect(rows.map(row => row.id)).toEqual(tasks.slice(1).map(row => row.task_id));
});

it('keeps client-only unknown status out of Portal ledger results', () => {
  const tasks = ['unknown', 'queued', 'invalid'].map(status => ({
    task_id: status, scene_id: 'a', status, created_ms: 1,
  }));
  expect(publicSceneTasks({ tasks }, new Set(['a'])).map(task => task.status)).toEqual(['queued']);
});

it.each([
  ['interrupted', 'Portal restarted while the task was running', '已写入的文件'],
  ['timeout', '', '执行时限'],
  ['failed', 'subagent exited without a status', '意外退出'],
  ['failed', 'The model made no progress for 12 seconds.', '12 秒'],
  ['failed', 'Auto-compaction failed: 400 private-response', '原会话已保留'],
  ['failed', 'Context overflow recovery failed after one compact-and-retry attempt.', '缩短输入'],
])('explains how to recover a %s run after %s', (status, error, action) => {
  const task = { task_id: 'sub_stopped', scene_id: 'a', status, created_ms: 10, error };
  const [row] = publicSceneTasks({ tasks: [task] }, new Set(['a']));
  expect(row.error).toContain(action);
  expect(row.error).not.toContain('private-response');
});

it('only exposes bounded, scene-scoped task status and generic auth errors', () => {
  const task = { task_id: 'task1', scene_id: 'a', status: 'failed', created_ms: 10, error: '401 secret-key', brief_head: 'private instructions' };
  expect(publicSceneTasks({ tasks: [task, {...task, scene_id:'other'}]}, new Set(['a']))).toEqual([
    { id:'task1', sceneId:'a', status:'failed', createdAt:10, endedAt:undefined, brief:'private instructions', error:'模型鉴权失败（HTTP 401），请检查“模型”设置中的接口凭据。' },
  ]);
  expect(publicSceneTasks({}, new Set(['a']))).toEqual([]);
  const repeated = { ...task, error: 'inference stopped after detecting an exact token repetition (secret-key)' };
  const [{ error }] = publicSceneTasks({ tasks: [repeated] }, new Set(['a']));
  expect(error).toContain('模型服务检测到连续重复输出');
  expect(error).not.toContain('secret-key');
  const oversized = { ...task, error: '413 <html>Request Entity Too Large</html>' };
  expect(publicSceneTasks({tasks:[oversized]}, new Set(['a']))[0].error).toContain('过大的请求（HTTP 413）');
  const unsupportedImage = { ...task, error: '400 This model does not support image inputs' };
  expect(publicSceneTasks({tasks:[unsupportedImage]}, new Set(['a']))[0].error).toContain('请切换支持图片的模型');
  const provider = { ...task, error: '400 {"error":{"message":"unsupported response_format; api_key=secret-key"},"request":"private-prompt"}' };
  expect(publicSceneTasks({tasks:[provider]}, new Set(['a']))[0].error).toBe('模型服务返回错误（HTTP 400）：unsupported response_format; api_key=[redacted]');
  expect(publicSceneTasks({tasks:[{...task,error:'502 <html>Bad Gateway</html>'}]}, new Set(['a']))[0].error).toBe('模型服务返回错误（HTTP 502）：Bad Gateway');
});
it('only exposes confirmed size details and keeps model rejections separate from connection failures', () => {
  const failure = (error: string) => publicSceneTasks({ tasks: [{
    task_id: 'sub_read', status: 'failed', created_ms: 1, error,
  }] }, new Set(), ['private-name'])[0];
  const known = failure('413 manual.md exceeds 3 MiB');
  expect(known.requestTooLarge).toBe(true);
  expect(known.error).toMatch(/HTTP 413.*manual.md.*3 MiB.*页码或章节.*工作目录/);
  expect(failure('413 请求体超过 2 MiB；不应展示的正文').error).toMatch(/上限为 2 MiB。请缩短/);
  expect(failure('413 Local Pi request exceeds the 2 MiB model limit.').error).toContain('发送前检测到');
  for (const detail of ['<html>Request Entity Too Large</html>', 'rate limit', 'invalid {', '{"error":{"object":"private-name.mp4","message":"secret"}}']) {
    const task = failure('HTTP 413 ' + detail);
    expect(task.error).toContain('HTTP 413');
    expect(task.executorFailure).toBeUndefined();
    expect(task.error).not.toMatch(/MiB|\.mp4|private-name|secret|html|超限对象/);
  }
  expect(failure('connection reset').requestTooLarge).toBeUndefined();
  expect(failure('HTTP 502 request body exceeds 2 MiB').requestTooLarge).toBeUndefined();
});

it('retains unscoped task metadata while presenting it beside the current scene turn', () => {
  const task = { task_id: 'unscoped', status: 'running', created_ms: 10 };
  const output = publicSceneTasks({ tasks: [task, { ...task, task_id: 'null', scene_id: null },
    { ...task, task_id: 'invalid', scene_id: 123 }, { ...task, task_id: 'other', scene_id: 'other' }] }, new Set(['a']));
  expect(output.map(task => [task.id, task.sceneId])).toEqual([['unscoped', ''], ['null', '']]);
  const user: any = { kind: 'message', role: 'user', id: 'current', sceneId: 'a', createdAt: 1, text: 'task' };
  const run:any = {kind:'run',id:'run',sceneId:'a',start:2,entries:[],label:'思考中'};
  expect(withScheduling([user,run], output)[1]).toMatchObject({ kind: 'run', sceneId: 'a', scheduling: { tasks: output } });
});
it('keeps a run with its preceding scene message when its timer predates the server timestamp', () => {
  const input:any[] = [
    {kind:'message',role:'user',id:'old',sceneId:'a',createdAt:10,text:'old task'},
    {kind:'message',role:'user',id:'new',sceneId:'a',createdAt:50,text:'new task'},
    {kind:'run',id:'current-run',sceneId:'a',start:49,entries:[],label:'思考中'},
  ];
  const old:any = {id:'old-task',sceneId:'a',createdAt:20,endedAt:30,status:'done'};
  const current:any = {id:'new-task',sceneId:'a',createdAt:60,status:'running'};
  const output:any[] = withScheduling(input,[old,current]);
  expect(output.find(item=>item.id==='current-run').scheduling.tasks).toEqual([current]);
  expect(output.map(item=>item.id)).toEqual(input.map(item=>item.id));
});
it('uses the existing run for task details and only attaches receipts to history without a run', () => {
  const ended = { task_id: 'sub_a', scene_id: 'a', status: 'done', callback: 'sent', created_ms: 15,
    ended_ms: 35, result_head: 'Receipt 012345. api_key=private-token',
    brief_head: '检查 private-token 的连接', user_message: '重试 api_key=private-token' };
  const tasks = publicSceneTasks({ tasks: [ended, { ...ended, task_id: 'sub_b', scene_id: 'b' },
    { ...ended, task_id: 'orphan', scene_id: null }] }, new Set(['a']), ['private-token']);
  expect(tasks.map(t => t.id)).toEqual(['sub_a', 'orphan']);
  expect(tasks[1].resultPreview).toBeUndefined();
  expect(tasks[0]).toMatchObject({ resultPreview: 'Receipt 012345. api_key=[redacted]',
    brief: '检查 [redacted] 的连接', userMessage: '重试 api_key=[redacted]' });
  const history: any[] = [
    { kind: 'message', role: 'user', sceneId: 'a', id: 'ask', createdAt: 10, text: '启动后台' },
    { kind: 'message', role: 'being', sceneId: 'a', id: 'dispatch', createdAt: 20, text: '已派发 sub_a' },
    { kind: 'message', role: 'user', sceneId: 'a', id: 'next', createdAt: 24, text: '另一件事' },
  ];
  const result: any[] = withScheduling(history, tasks);
  expect(result.map(message => message.subagentReceipts?.map((task: any) => task.id))).toEqual([undefined, ['sub_a'], undefined]);
  for (const status of ['queued', 'running'] as const) {
    const liveTask = { ...tasks[0], status, endedAt: undefined, callback: 'pending' as const };
    const restored: any[] = withScheduling(history, [liveTask]);
    expect(restored[1].subagentReceipts).toEqual([liveTask]);
    expect(restored[2].subagentReceipts).toBeUndefined();
  }
  expect(history[1].subagentReceipts).toBeUndefined();
  const legacy = [{ ...tasks[1], id: 'sub_a' }];
  const run = { kind: 'run' as const, id: 'thinking', sceneId: 'a', start: 12, entries: [], label: '思考中' };
  for (const source of [[tasks[0]], legacy]) {
    const timeline: any[] = withScheduling([history[0], run, ...history.slice(1)], source);
    expect(timeline[1].scheduling.tasks).toEqual(source);
    expect(timeline.some(item => item.subagentReceipts)).toBe(false);
  }
  const oldResult: any[] = withScheduling(history, legacy);
  expect(oldResult[1].subagentReceipts).toEqual(legacy);
  expect(withScheduling([history[0], history[2]], legacy)).toEqual([history[0], history[2]]);
  const followup = { ...history[1], id: 'final', createdAt: 40, text: tasks[0].resultPreview };
  expect(withScheduling([...history.slice(0, 2), followup], tasks)).toEqual([...history.slice(0, 2), followup]);
  expect(withScheduling(history, [{ ...tasks[0], callback: 'suppressed' }])).toEqual(history);
  expect(withScheduling(history, [{ ...tasks[0], session: 'work-245f816b-d981-449a-abcb-8262aec7fa06' }])).toEqual(history);
});
it('reads a ledger with 128 complete follow-up messages', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(),'scene-task-history-'));
  const observer = new SceneTaskObserver(()=>{},()=>new Set(['a']));
  try {
    const tasks = Array.from({length:128}, (_, i) => ({task_id:'sub_'+i,scene_id:'a',status:'done',created_ms:i,user_message:'文'.repeat(5270)}));
    await writeFile(path.join(directory,'ledger.json'), JSON.stringify({tasks}));
    expect(await observer.configure(directory)).toHaveLength(tasks.length);
  } finally { observer.close(); await rm(directory,{recursive:true,force:true}); }
});
it('observes atomic ledger replacement without polling and stops on dispose', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(),'scene-task-watch-'));
  const listener = vi.fn();
  const observer = new SceneTaskObserver(() => void observer.read().then(listener),()=>new Set(['a']));
  const task = {task_id:'task1',scene_id:'a',status:'running',created_ms:10};
  try {
    await writeFile(path.join(directory,'ledger.json'),JSON.stringify({tasks:[task]}));
    expect((await observer.configure(directory))[0].status).toBe('running');
    for (const status of ['done', 'running', 'cancelled']) {
      listener.mockClear();
      await writeFile(path.join(directory,'ledger.tmp'),JSON.stringify({tasks:[{...task,status}]}));
      await rename(path.join(directory,'ledger.tmp'),path.join(directory,'ledger.json'));
      await vi.waitFor(()=>expect(listener).toHaveBeenCalledWith([expect.objectContaining({status})]), { timeout: 3000 });
      if (status === 'running') {
        listener.mockClear();
        await writeFile(path.join(directory,'task-task1.jsonl'),JSON.stringify({kind:'message',output:'仍在执行'}) + '\n');
        await vi.waitFor(()=>expect(listener).toHaveBeenCalledWith([expect.objectContaining({status})]), { timeout: 3000 });
      }
    }
    observer.close(); listener.mockClear();
    await writeFile(path.join(directory,'ledger.json'),'{}');
    await new Promise(resolve=>setTimeout(resolve,150)); expect(listener).not.toHaveBeenCalled();
  } finally { observer.close(); await rm(directory,{recursive:true,force:true}); }
});
it('ignores unrelated writes while watching a missing task directory and its ledger', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'scene-task-noise-'));
  const directory = path.join(root, 'state');
  const listener = vi.fn();
  const observer = new SceneTaskObserver(listener, () => new Set(['a']));
  try {
    await observer.configure(directory);
    await writeFile(path.join(root, 'runtime.log'), 'log');
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(listener).not.toHaveBeenCalled();
    await mkdir(directory);
    await writeFile(path.join(directory, 'ledger.json'), '{}');
    await vi.waitFor(() => expect(listener).toHaveBeenCalled(), { timeout: 3000 });
    listener.mockClear();
    await writeFile(path.join(directory, 'runtime.log'), 'log');
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(listener).not.toHaveBeenCalled();
    await writeFile(path.join(directory, 'ledger.json'), '{}');
    await vi.waitFor(() => expect(listener).toHaveBeenCalled());
  } finally { observer.close(); await rm(root, { recursive: true, force: true }); }
});
it('publishes the first task when the Portal creates its state directory after subscription', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'scene-task-startup-'));
  const directory = path.join(root,'state');
  const listener = vi.fn();
  const observer = new SceneTaskObserver(() => void observer.read().then(listener),()=>new Set(['a']));
  try {
    expect(await observer.configure(directory)).toEqual([]);
    await mkdir(directory);
    await writeFile(path.join(directory,'ledger.tmp'),JSON.stringify({tasks:[
      {task_id:'sub_first',scene_id:'a',status:'running',created_ms:10},
    ]}));
    await rename(path.join(directory,'ledger.tmp'),path.join(directory,'ledger.json'));
    await vi.waitFor(()=>expect(listener).toHaveBeenCalledWith([expect.objectContaining({id:'sub_first',status:'running'})]), {timeout:3000});
  } finally { observer.close(); await rm(root,{recursive:true,force:true}); }
});
it('keeps wire metadata intact but splits the terminal Desktop hint for display',()=>{
  const hint='当前输入属于 scene_id="b"。本客户端其他场景尚在处理或等待回复：\n[{"scene_id":"a"}]';
  const wire='问题\n\n[Desktop 场景调度提示]\n'+hint+'\n[/Desktop 场景调度提示]';
  expect(splitSchedulingHint(wire)).toEqual({text:'问题',hint});
  expect(splitSchedulingHint(wire+'普通后文')).toEqual({text:wire+'普通后文',hint:''});
  expect(splitSchedulingHint('解释 [Desktop 场景调度提示]')).toEqual({text:'解释 [Desktop 场景调度提示]',hint:''});
});
it('background work stays active after a partial reply without changing another scene message',async()=>{
  const state:any={currentScene:{sceneId:'a',sceneLabel:'A'},draft:'',subagentReady:true,sceneTasks:[],sceneNames:{},changed:vi.fn()};
  const activity=vi.fn(); const messages:string[]=[];
  const runtime=createSceneRuntime(state,{onSceneActivity:activity},(_state:any,options:any)=>({
    sceneActivity:()=> 'done', syncConnection:()=>{}, waitForPendingFiles:async()=>{}, refreshHistory:async()=>{},
    send:(text:string)=>messages.push(options.prepareMessage(text)),dispose:()=>{},
  }));
  await runtime.send('A 长任务');
  const createdAt=Date.now();
  runtime.updateSceneTasks([{id:'t',sceneId:'a',createdAt,status:'running'}]);
  expect(activity.mock.lastCall?.[0].a).toBe('working');
  await runtime.selectScene({sceneId:'b',sceneLabel:'B'}); await runtime.send('B 新任务');
  expect(messages).toEqual(['A 长任务', 'B 新任务']);
  runtime.updateSceneTasks([{id:'t',sceneId:'a',createdAt,endedAt:createdAt+100,status:'done'}]);
  expect(activity.mock.lastCall?.[0].a).toBe('waiting');
  runtime.updateSceneTasks([{id:'t',sceneId:'a',createdAt,status:'failed'}]);
  expect(activity.mock.lastCall?.[0].a).toBe('task-failed');
  runtime.dispose();
});

it.each(['queued', 'running', 'done', 'failed'] as const)('keeps a completed chat reply idle while its Work task is %s', async status => {
  const state:any = {currentScene:{sceneId:'a'},items:[],draft:'',sceneTasks:[],changed:vi.fn()};
  const activity = vi.fn();
  let repliedAt = 0;
  const runtime = createSceneRuntime(state, {onSceneActivity:activity}, (_state:any, options:any) => ({
    sceneActivity:()=> 'done', replyCompletedAt:()=>repliedAt,
    isBusy:()=>false, waitForPendingFiles:async()=>{}, send:(text:string)=>options.prepareMessage(text), dispose:()=>{},
  }));
  try {
    await runtime.send('请做一个活动照片墙，开始了先告诉我。');
    const createdAt = Date.now();
    repliedAt = createdAt+5;
    const task = {id:'sub_gallery',sceneId:'a',session:'work-6e1769d9-3a48-4b98-8c5d-87bc3e3fd279',
      status,createdAt,endedAt:status === 'done' || status === 'failed' ? createdAt+10 : undefined};
    runtime.updateSceneTasks([task]);
    expect(activity.mock.lastCall?.[0].a).toBe('done');
    expect(state.sceneTasks).toEqual([task]);
  } finally {runtime.dispose();}
});

it('attaches interleaved scene tasks and hints to their own turn without mutating runtime state', () => {
  const user = (id:string, sceneId:string, createdAt:number, text = 'question'):any => ({kind:'message',id,role:'user',sceneId,createdAt,text});
  const run = (id:string,sceneId:string,start:number):any => ({kind:'run',id,sceneId,start,end:start+1,entries:[],label:'已回复'});
  const hint = 'question\n\n[Desktop 场景调度提示]\n当前输入属于 scene_id="b"。本客户端其他场景尚在处理或等待回复：[]\n[/Desktop 场景调度提示]';
  const input = [user('a1','a',10),user('b1','b',20,hint),run('b-run','b',21),run('a-run','a',11),user('a2','a',50)];
  const task:any = {id:'task-a',sceneId:'a',createdAt:30,status:'running',brief:'子任务完整说明只在详情中展示'};
  const output:any[] = withScheduling(input,[task]);
  expect(output).toHaveLength(input.length);
  expect(output.find(i=>i.id==='a-run')).toMatchObject({label:'已回复',end:12,scheduling:{tasks:[task]}});
  expect(output.find(i=>i.id==='b-run').scheduling.hint).toContain('scene_id="b"');
  expect(output.find(i=>i.id==='a2').scheduling).toBeUndefined();
  expect(input[3].label).toBe('已回复');
  expect(output.find(i=>i.id==='a-run').context).toBeUndefined();
  expect(output.find(i=>i.id==='a-run').scheduling.tasks[0].brief).toBe(task.brief);
});
it.each(['running','done','failed'] as const)('does not rebuild process rows from refreshed history with %s tasks', status => {
  const input:any[] = [ {kind:'message',role:'user',id:'a',sceneId:'a',createdAt:10,text:'task'},
    {kind:'message',role:'being',id:'stage',sceneId:'a',createdAt:20,text:'已委派'} ];
  const tasks:any[] = [{id:'t1',sceneId:'a',createdAt:15,endedAt:30,status}];
  expect(withScheduling(input,tasks)).toEqual(input);
  const final = [...input,{...input[1],id:'final',createdAt:40}];
  expect(withScheduling(final,tasks)).toEqual(final);
});

it.each(['queued','thinking','working','replying','waiting','reconnecting','done','stopped','error','timeout'] as const)(
  'keeps parent %s authoritative across child lifecycle changes', status => {
    const terminal=['done','stopped','error','timeout'].includes(status);
    const parent:any={kind:'run',id:'parent',sceneId:'a',start:11,end:terminal?50:undefined,
      entries:[{type:'tool',name:'portal_exec',done:terminal}],status,label:'主对话状态',hint:'主对话提示',
      outcome:terminal?status:undefined,waitingForReply:status==='waiting',replyConfirmed:status==='done'};
    const input:any[]=[{kind:'message',role:'user',id:'user',sceneId:'a',createdAt:10,text:'task'},parent];
    for(const childStatus of ['queued','running','done','failed'] as const) {
      const task:any={id:'child',sceneId:'a',createdAt:20,endedAt:childStatus==='done'||childStatus==='failed'?40:undefined,status:childStatus};
      const result:any=withScheduling(input,[task])[1];
      expect(result).toEqual({...parent,scheduling:{hint:'',tasks:[task]}});
      expect(parent.scheduling).toBeUndefined();
    }
  },
);

it('leaves final-reply reconciliation to the runtime when task history arrives separately', () => {
  const input:any[] = [
    {kind:'message',role:'user',id:'user',sceneId:'a',createdAt:10,text:'task'},
    {kind:'run',id:'run',sceneId:'a',start:11,entries:[],label:'后台执行中',status:'working',waitingForReply:true},
    {kind:'message',role:'being',id:'reply',sceneId:'a',createdAt:40,text:'已完成',streaming:false},
  ];
  const output:any[] = withScheduling(input,[{id:'task-a',sceneId:'a',createdAt:20,endedAt:30,status:'done'}]);
  expect(output.find(item=>item.id==='run')).toMatchObject(input[1]);
  expect(output.find(item=>item.id==='run').end).toBeUndefined();
});

it('does not use a newer turn reply to finish older delegated work', () => {
  const input:any[] = [
    {kind:'message',role:'user',id:'old',sceneId:'a',createdAt:10,text:'old task'},
    {kind:'run',id:'old-run',sceneId:'a',start:11,entries:[],label:'思考中'},
    {kind:'message',role:'user',id:'new',sceneId:'a',createdAt:40,text:'new question'},
    {kind:'message',role:'being',id:'new-answer',sceneId:'a',createdAt:50,text:'new answer'},
  ];
  const output:any[] = withScheduling(input,[{id:'old-task',sceneId:'a',status:'done',createdAt:20,endedAt:30}]);
  expect(output[1]).toMatchObject(input[1]);
  expect(output[1].waitingForReply).toBeUndefined();
});

it('waits for every delegated result even when tasks finish out of creation order', async () => {
  const state:any={currentScene:{sceneId:'a'},draft:'',subagentReady:true,sceneTasks:[],sceneNames:{},changed:vi.fn()};
  const activity=vi.fn(); const messages:string[]=[];
  let repliedAt=0;
  const runtime=createSceneRuntime(state,{onSceneActivity:activity},(_state:any,options:any)=>({
    sceneActivity:()=> 'done', replyCompletedAt:()=>repliedAt, syncConnection:()=>{},
    waitForPendingFiles:async()=>{},refreshHistory:async()=>{},
    send:(text:string)=>messages.push(options.prepareMessage(text)),dispose:()=>{},
  }));
  try {
    await runtime.send('A 长任务');
    const at=Date.now(); repliedAt=at+50;
    runtime.updateSceneTasks([
      {id:'slow',sceneId:'a',createdAt:at,status:'done',endedAt:at+100},
      {id:'fast',sceneId:'a',createdAt:at+1,status:'done',endedAt:at+20},
    ]);
    expect(activity.mock.lastCall?.[0].a).toBe('waiting');
    for (const [callback, expected] of [['failed','callback-failed'], ['unconfirmed','callback-failed'], ['sent','result-ready'], ['pending','waiting']]) {
      runtime.updateSceneTasks(state.sceneTasks.map((task: any) => ({ ...task, callback })));
      expect(activity.mock.lastCall?.[0].a).toBe(expected);
    }
    await runtime.selectScene({sceneId:'b'}); await runtime.send('B 新任务');
    expect(messages[1]).toBe('B 新任务');
    expect(state.sceneTasks.map((task:any) => task.id)).toEqual(['slow', 'fast']);
    repliedAt=at+110;
    runtime.updateSceneTasks(state.sceneTasks);
    expect(activity.mock.lastCall?.[0].a).toBe('done');
  } finally {runtime.dispose();}
});

it('keeps independent scene messages unchanged regardless of subagent readiness', async () => {
  const state:any={currentScene:{sceneId:'a'},draft:'',sceneTasks:[],changed:vi.fn()};
  const messages:string[]=[];
  const runtime=createSceneRuntime(state,{},(_state:any,options:any)=>({
    sceneActivity:()=> 'working',syncConnection:()=>{},waitForPendingFiles:async()=>{},refreshHistory:async()=>{},
    send:(text:string)=>messages.push(options.prepareMessage(text)),dispose:()=>{},
  }));
  try {
    await runtime.send('A unrelated task');
    await runtime.selectScene({sceneId:'b'}); await runtime.send('B unrelated task');
    expect(messages[1]).toBe('B unrelated task'); // Unknown must not mean healthy.
    runtime.updateSceneTasks([],true);
    await runtime.selectScene({sceneId:'c'}); await runtime.send('C unrelated task');
    expect(messages[2]).toBe('C unrelated task');
    runtime.updateSceneTasks([],false);
    await runtime.send('C follow-up');
    expect(messages[3]).toBe('C follow-up');
  } finally {runtime.dispose();}
});

it('does not resurrect a timed-out or stopped reply when the background task is done', () => {
  for (const outcome of ['error','timeout','stopped'] as const) {
    const input:any[]=[{kind:'message',role:'user',id:'user',sceneId:'b',createdAt:10,text:'independent'},
      {kind:'run',id:'run',sceneId:'b',start:11,end:100,entries:[],label:'等待回复超时',outcome}];
    const output:any[]=withScheduling(input,[{id:'sub-b',sceneId:'b',createdAt:20,endedAt:30,status:'done'}]);
    expect(output[1]).toMatchObject({label:'等待回复超时',outcome,end:100});
    expect(output[1].scheduling.tasks).toHaveLength(1);
  }
});

it('keeps an old unconfirmed send when only text and timestamp match', async () => {
  const createdAt = Date.now();
  const saved:any = {id:'saved-send',endpoint:'fixture',scene:{sceneId:'a',strict:true},text:'已送达',files:[],createdAt,phase:'sending'};
  const read = vi.spyOn(SceneQueueStore.prototype,'read').mockResolvedValue([saved]);
  const write = vi.spyOn(SceneQueueStore.prototype,'write').mockResolvedValue();
  const activity = vi.fn();
  const state:any = {items:[],currentScene:{sceneId:'a',strict:true},draft:'',files:[],sceneTasks:[],sceneNames:{},changed:vi.fn()};
  const runtime = createSceneRuntime(state,{onSceneActivity:activity},(sessionState:any) => ({
    sceneActivity:()=> 'done', isBusy:()=>false, syncConnection:()=>{}, waitForPendingFiles:async()=>{},
    refreshHistory:async()=>{}, request:async()=>new Response(null,{status:204}), send:vi.fn(), dispose:()=>{},
    stageQueuedSend(text:string,files:any[]) {
      const message:any = {kind:'message',role:'user',text,queued:true,createdAt,...sessionState.currentScene};
      sessionState.items.push(message);
      return {text,files,message};
    },
    async start() {
      sessionState.items.push({kind:'message',role:'user',text:'已送达',historySeq:9,createdAt:createdAt+1000,...sessionState.currentScene});
    },
  }));
  try {
    await runtime.start();
    expect(state.queued).toBe(1);
    expect(state.items.filter((item:any)=>item.queued)).toMatchObject([{text:'已送达',queuePhase:'sending'}]);
    expect(state.items.filter((item:any)=>item.historySeq).map((item:any)=>item.text)).toEqual(['已送达']);
    expect(write).not.toHaveBeenCalled();
    expect(activity.mock.lastCall?.[0]).toEqual({a:'queued'});
  } finally {
    runtime.dispose();
    read.mockRestore();
    write.mockRestore();
  }
});

it('rolls a sending transition back and clears activity when disposal wins the dispatch race', async () => {
  vi.useFakeTimers();
  const writes:any[] = [];
  let releaseSending!:()=>void;
  const sending = new Promise<void>(resolve => { releaseSending = resolve; });
  const read = vi.spyOn(SceneQueueStore.prototype,'read').mockResolvedValue([]);
  const write = vi.spyOn(SceneQueueStore.prototype,'write').mockImplementation(async (row:any) => {
    writes.push(typeof row === 'string' ? row : {...row});
    if (typeof row !== 'string' && row.phase === 'sending') await sending;
  });
  const busy:Record<string,boolean> = {a:true,b:false};
  const sent = vi.fn();
  const activity = vi.fn();
  const state:any = {items:[],currentScene:{sceneId:'a',strict:true},draft:'',files:[],sceneTasks:[],sceneNames:{},changed:vi.fn()};
  const runtime = createSceneRuntime(state,{onSceneActivity:activity},(sessionState:any) => ({
    sceneActivity:()=> 'done', isBusy:()=>busy[sessionState.currentScene.sceneId] === true,
    syncConnection:()=>{}, waitForPendingFiles:async()=>{}, refreshHistory:async()=>{},
    request:async()=>new Response(null,{status:204}), send:sent, dispose:()=>{}, start:async()=>{},
    stageQueuedSend(text:string,files:any[] = []) {
      const message:any = {kind:'message',role:'user',text,queued:true,createdAt:Date.now(),...sessionState.currentScene};
      sessionState.items.push(message);
      return {text,files,message};
    },
  }));
  try {
    await runtime.start();
    await runtime.selectScene({sceneId:'b',strict:true});
    await runtime.send('等待发送',[]);
    expect(state.queued).toBe(1);
    busy.a = false;
    runtime.updateSceneTasks([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(writes.map(row=>row.phase)).toEqual(['queued','sending']);
    runtime.dispose();
    releaseSending();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes.map(row=>row.phase)).toEqual(['queued','sending','queued']);
    expect(sent).not.toHaveBeenCalled();
    expect(state.queued).toBe(0);
    expect(activity.mock.lastCall?.[0]).toEqual({});
  } finally {
    releaseSending();
    runtime.dispose();
    read.mockRestore();
    write.mockRestore();
    vi.useRealTimers();
  }
});

it.each(['running', 'done'] as const)('does not block a new scene on a %s ledger row without runtime ownership', async status => {
  const state:any = {items:[],currentScene:{sceneId:'a'},draft:'',files:[],sceneTasks:[],changed:vi.fn()};
  const sent = vi.fn();
  const runtime = createSceneRuntime(state, {}, (_state:any, options:any) => ({
    sceneActivity:()=> 'done', isBusy:()=>false, syncConnection:()=>{},
    waitForPendingFiles:async()=>{}, refreshHistory:async()=>{}, dispose:()=>{},
    send:(text:string)=>sent(options.prepareMessage(text)),
    stageQueuedSend:()=>{throw new Error('Idle runtime must not queue');},
  }));
  try {
    await runtime.send('A');
    runtime.updateSceneTasks([{id:'old',sceneId:'a',createdAt:Date.now(),endedAt:Date.now()+100,status}]);
    await runtime.selectScene({sceneId:'b'});
    await runtime.send('B');
    expect(sent.mock.calls.map(call=>call[0])).toEqual(['A','B']);
  } finally { runtime.dispose(); }
});

it.each([{interim:true}, {streaming:true}])('does not finish delegated work on an unfinished reply (%j)', flags => {
  const input:any[] = [
    {kind:'message',role:'user',id:'u',sceneId:'a',createdAt:10,text:'task'},
    {kind:'run',id:'run',sceneId:'a',start:11,entries:[],label:'思考中'},
    {kind:'message',role:'being',id:'a',sceneId:'a',createdAt:40,text:'stage',...flags},
  ];
  const output:any[] = withScheduling(input,[{id:'t',sceneId:'a',createdAt:20,endedAt:30,status:'done'}]);
  expect(output[1]).toMatchObject(input[1]);
  expect(output[1].end).toBeUndefined();
});

it('shows failed delegated work even when another task completed', async () => {
  const state:any={currentScene:{sceneId:'a'},draft:'',sceneTasks:[],changed:vi.fn()};
  const activity=vi.fn();
  const runtime=createSceneRuntime(state,{onSceneActivity:activity},(_state:any,options:any)=>({
    sceneActivity:()=> 'done', syncConnection:()=>{}, waitForPendingFiles:async()=>{}, refreshHistory:async()=>{},
    send:(text:string)=>options.prepareMessage(text),dispose:()=>{},
  }));
  try {
    await runtime.send('two tasks');
    const at=Date.now();
    const tasks:any[]=[{id:'ok',sceneId:'a',createdAt:at,endedAt:at+10,status:'done'},
      {id:'bad',sceneId:'a',createdAt:at,endedAt:at+20,status:'failed'}];
    runtime.updateSceneTasks(tasks);
    expect(activity.mock.lastCall?.[0].a).toBe('task-failed');
    const input:any[]=[{kind:'message',role:'user',id:'u',sceneId:'a',createdAt:at-1,text:'two tasks'},
      {kind:'run',id:'run',sceneId:'a',start:at,end:at+20,entries:[],label:'已回复'}];
    expect(withScheduling(input,tasks)[1]).toMatchObject({...input[1],scheduling:{tasks}});
  } finally {runtime.dispose();}
});

it.each([
  {name:'old failure before the latest question', taskAt:20, replyAt:0, interim:false, expected:undefined},
  {name:'current unresolved failure', taskAt:60, replyAt:0, interim:false, expected:'task-failed'},
  {name:'current failure followed by a final reply', taskAt:60, replyAt:80, interim:false, expected:undefined},
  {name:'current failure followed only by progress', taskAt:60, replyAt:80, interim:true, expected:'task-failed'},
])('restores the scene badge from history: $name', ({taskAt, replyAt, interim, expected}) => {
  const state:any = {items:[
    {kind:'message',role:'user',id:'old',sceneId:'a',createdAt:10,text:'old task'},
    {kind:'message',role:'user',id:'current',sceneId:'a',createdAt:50,text:'current question'},
    ...(replyAt ? [{kind:'message',role:'being',id:'answer',sceneId:'a',createdAt:replyAt,text:'reply',streaming:false,interim}] : []),
  ],currentScene:{sceneId:'a'},draft:'',sceneTasks:[],changed:vi.fn()};
  const activity = vi.fn();
  const runtime = createSceneRuntime(state,{onSceneActivity:activity},()=>({
    sceneActivity:()=>null, replyCompletedAt:()=>0, isBusy:()=>false, syncConnection:()=>{}, dispose:()=>{},
  }));
  try {
    const task:any = {id:'failed',sceneId:'a',createdAt:taskAt,endedAt:taskAt+5,status:'failed'};
    runtime.updateSceneTasks([task]);
    expect(activity.mock.lastCall?.[0].a).toBe(expected);
    expect(state.sceneTasks).toEqual([task]);
  } finally {runtime.dispose();}
});

it.each(['queued','thinking','replying','working','waiting','reconnecting'] as const)('prioritizes the current %s stream over an old task ledger', status => {
  const state:any={items:[],currentScene:{sceneId:'a'},sceneTasks:[],changed:vi.fn()};
  const activity=vi.fn();
  const runtime=createSceneRuntime(state,{onSceneActivity:activity},()=>({
    sceneActivity:()=>status,isBusy:()=>true,syncConnection:()=>{},dispose:()=>{},
  }));
  try {
    runtime.updateSceneTasks([
      {id:'old-failure',sceneId:'a',createdAt:10,endedAt:20,status:'failed'},
      {id:'old-running',sceneId:'a',createdAt:11,status:'running'},
    ]);
    expect(activity.mock.lastCall?.[0].a).toBe(status);
    expect(state.sceneTasks).toHaveLength(2);
  } finally {runtime.dispose();}
});

it('restores a submitted plan after a clarification without consuming a draft or a different scene', () => {
  const proposal = { kind:'message', role:'being', id:'plan', sceneId:'river', text:'```work-plan\n{}\n```',
    timestamp:'', label:'', streaming:false, consecutive:false } as const;
  const confirm = { ...proposal, id:'confirmation', role:'user', text:'/work 我已确认以下目标方案，请按此创建：河岸手册\n【纳入的步骤】\n制作日程\n【执行方式】\n开工' } as const;
  const messages = [proposal, {...proposal,id:'other-plan',sceneId:'exhibition'}, {...confirm,id:'question',text:'几点开始？'},
    {...confirm,id:'queued',queued:true}];
  expect(submittedPlanReceipts(messages).size).toBe(0);
  expect([...submittedPlanReceipts([...messages,confirm]).keys()]).toEqual(['plan']);
});

it('follows a newly named Work task even when its dispatch receipt has no link', () => {
  const request = { kind: 'message', role: 'user', sceneId: 'main', id: 'request', createdAt: 100,
    timestamp: '', label: '', streaming: false, consecutive: false,
    text: '给原目标补一项「首页案例入口改稿」。' } as const;
  const target = { id: 'work_revision', title: '首页案例入口改稿', createdAt: 110, stage: 'in_progress' } as const;
  const progress = { records: [], targets: [target] };
  expect(currentWorkContext(progress, [request], 'main')?.id).toBe(target.id);
  expect(currentWorkContext(progress, [request], 'another')).toBeUndefined();
  expect(currentWorkContext(progress, [{ ...request, createdAt: 115 }], 'main')).toBeUndefined();
  expect(currentWorkContext(progress, [request, { ...request, id: 'later', createdAt: 105, text: '别的事情' }], 'main')).toBeUndefined();
  expect(currentWorkContext({ records: [], targets: [target, { ...target, id: 'work_other' }] }, [request], 'main')).toBeUndefined();
});

it('follows the new branches of a named goal before and after the dispatch receipt', () => {
  const request = { kind: 'message', role: 'user', sceneId: 'main', id: 'revision', createdAt: 100,
    timestamp: '', label: '', streaming: false, consecutive: false, text: '给「官网交付」补一轮改稿' } as const;
  const goal = { id: 'goal_website', title: '官网交付', createdAt: 10, stage: 'in_progress' } as const;
  const first = { id: 'work_a', goalId: goal.id, title: '导览卡', createdAt: 110, stage: 'in_progress' } as const;
  const second = { ...first, id: 'work_b', goalId: '', goalIds: [goal.id], title: '案例卡', createdAt: 112 };
  const progress = { records: [], targets: [goal, first, second, { ...first, id: 'work_old', createdAt: 20 },
    { ...first, id: 'work_unrelated', goalId: 'goal_other' }, { ...first, id: 'work_elsewhere', sourceSceneId: 'other' }] };
  const expected = { id: goal.id, messageId: request.id, stepIds: [first.id, second.id] };
  expect(currentWorkContext(progress, [request], 'main')).toMatchObject(expected);
  expect(currentWorkContext(progress, [request, { ...request, id: 'reply', role: 'being', text: '两项已派发。' }], 'main')).toMatchObject(expected);
  expect(currentWorkContext(progress, [{ ...request, createdAt: 120 }], 'main')).toBeUndefined();
});

it('groups independent to-dos registered from one source message without including other turns', () => {
  const source = { sceneId: 'main', seq: 3 };
  const first = { id: 'work_6e1769d9-3a48-4b98-8c5d-87bc3e3fd279', title: '签到', stage: 'todo', createdAt: 101, chatSource: source } as const;
  const second = { ...first, id: 'work_23921416-514b-4b94-a11f-91f5f44af548', title: '指南', createdAt: 102 };
  const request = { kind: 'message', role: 'user', sceneId: 'main', id: 'add', createdAt: 100, historySeq: 3,
    timestamp: '', label: '', streaming: false, consecutive: false, text: '/work 登记两条待办，先别开工。' } as const;
  const receipt = { ...request, role: 'being', id: 'reply', createdAt: 104, historySeq: 4,
    text: `[签到](beings://work/${first.id})、[指南](beings://work/${second.id})已登记。` } as const;
  const next = { ...request, id: 'next', createdAt: 110, historySeq: 5, text: '只查一下清单' };
  const progress = { records: [], targets: [
    first, second, { ...first, id: 'work_old', createdAt: 99 }, { ...first, id: 'work_later', createdAt: 111 },
    { ...first, id: 'work_other_room', chatSource: { sceneId: 'other', seq: 3 } },
    { ...first, id: 'work_other_request', chatSource: { sceneId: 'main', seq: 2 } },
  ] };
  expect(currentWorkContext(progress, [request, receipt, next], 'main')).toMatchObject({
    id: first.id, stepIds: [first.id, second.id], messageId: request.id,
  });
  const addressed = { ...next, text: `查看 [@指南](beings://work/${second.id}#read)` };
  const context = currentWorkContext(progress, [request, receipt, addressed], 'main');
  expect(context?.id).toBe(second.id);
  expect(context?.stepIds).toBeUndefined();
});

it.each([false, true])('tracks a directly created goal when its reply links just one of its tasks (direct task association: %s)', direct => {
  const source = { sceneId: 'main', seq: 3 };
  const goal = { id: 'goal_a', title: '旧书交换会', stage: 'in_progress', createdAt: 101, chatSource: source } as const;
  const task = { ...goal, ...(direct ? { goalIds: [goal.id, 'goal_other'] } : { goalId: goal.id }), id: 'work_6e1769d9-3a48-4b98-8c5d-87bc3e3fd279', title: '签到', createdAt: 102 };
  const request = { kind: 'message', role: 'user', sceneId: source.sceneId, id: 'direct', createdAt: 100, historySeq: source.seq,
    timestamp: '', label: '', streaming: false, consecutive: false, text: '按这三项建吧。' } as const;
  const reply = { ...request, role: 'being', id: 'receipt', createdAt: 104, historySeq: 4, text: '请确认[签到](beings://work/' + task.id + ')的地点。' } as const;
  const progress = { records: [], targets: [goal, task, { ...task, id: 'work_guide', title: '现场指南' }] };
  const messages = [request, reply];
  expect(currentWorkContext(progress, messages, 'main')?.id).toBe(goal.id);
  expect(currentWorkContext(progress, [{...request,historySeq:undefined}, reply], 'main')?.id).toBe(goal.id);
  expect(currentWorkContext(progress, [{...request,historySeq:8}, reply], 'main')?.id).toBe(task.id);
  expect(currentWorkContext(progress, [{...request,text:'继续 [@签到](beings://work/'+task.id+'#continue)'},reply], 'main')?.id).toBe(task.id);
  for (const targets of [
    [task,{...goal,createdAt:80}], [task,{...goal,chatSource:{sceneId:'other',seq:3}}],
    [task,{...goal,chatSource:{sceneId:'main',seq:2}}], [...progress.targets,{...goal,id:'goal_b'}],
  ]) expect(currentWorkContext({records:[],targets}, messages, 'main')?.id).toBe(task.id);
});

it('uses a verified follow-up after a rename and lets an explicit reference override it', () => {
  const update = { sceneId:'main', seq:27 };
  const task = { id:'work_6e1769d9-3a48-4b98-8c5d-87bc3e3fd279', title:'访谈', stage:'in_progress', createdAt:1 } as const;
  const renamed = { ...task, id:'work_b', title:'三月清单', chatUpdates:[update] };
  const progress = {records:[], targets:[task,renamed]};
  const request = { kind:'message', role:'user', id:'update', sceneId:'main', historySeq:27, createdAt:100,
    timestamp:'', label:'', streaming:false, consecutive:false, text:'换成三月。' } as const;
  expect(currentWorkContext(progress,[request],'main')?.id).toBe(renamed.id);
  expect(currentWorkContext(progress,[{...request,text:'继续 [@访谈](beings://work/'+task.id+'#continue)'}],'main')?.id).toBe(task.id);
  expect(currentWorkContext(progress,[{...request,sceneId:'other'}],'other')?.id).not.toBe(renamed.id);
});
