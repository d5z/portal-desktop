import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { permissionSubject } from '../../desktop/main/portal/service-record';
import { parseConnection } from '../../desktop/main/chat/connection';
import { approvalRange, ToolApproval } from '../../desktop/main/chat/tool-approval';

it('reviews recovered copies together without turning them into a directory grant', async () => {
  const workspace = process.cwd();
  const items = ['one','two'].map(requestId => {
    const target = path.join(workspace, requestId);
    return { requestId, target, tool: 'portal_file_copy', arguments: { path: target },
      destination: path.join(workspace,'out',requestId) };
  });
  const choices = [{id:'one',choice:'once'}, {id:'two',choice:'deny'}];
  const prompt = vi.fn().mockResolvedValue({ individual:true, choices });
  const approval = new ToolApproval(prompt);
  const ask = (fields: object) => approval.request({...request,args:JSON.stringify({
    workspace, taskId:'task', revision:0, resumed:true, items, ...fields,
  })},new AbortController().signal);
  expect(JSON.parse(await ask({}))).toEqual(choices);
  expect(prompt.mock.calls[0][0].workGrant).toBeUndefined();
  for (const [index,item] of items.entries()) {
    const display = prompt.mock.calls[0][0].items[index];
    expect(display.remember).toBeUndefined();
    expect(display.detail).toContain(JSON.stringify(item.destination));
  }
  await expect(ask({resumed:false})).rejects.toThrow();
  await expect(ask({items:[items[0],{...items[1],destination:'relative'}]})).rejects.toThrow();
  expect(prompt).toHaveBeenCalledTimes(1);
});

const request = { endpoint: 'https://fixture.test/being', verb: 'security-approve', sceneId: 'scene-a',
  args: JSON.stringify({ tool: 'portal_exec', arguments: { command: 'echo hello' }, workspace: 'D:\\work' }) };

it('offers duration only for scoped ordinary file requests, never for replacements or copies', async () => {
  const workspace = process.cwd();
  const target = path.join(workspace, 'document');
  const prompt = vi.fn().mockResolvedValueOnce(true).mockResolvedValue('always');
  const approval = new ToolApproval(prompt);
  const ask = (change:object) => approval.request({...request,args:JSON.stringify({
    workspace, target, tool:'portal_file_read',arguments:{path:target},isolation:'file-scope',
    fileAccess:'read',resourceRevision:1,chatSource:{summary:'Read the document',manual:false},...change
  })},new AbortController().signal);
  expect(await ask({})).toBe('allow-once');
  expect(await ask({tool:'portal_file_write',arguments:{path:target,append:true},fileAccess:'edit'})).toBe('allow-always');
  expect(prompt.mock.calls[0][0]).toMatchObject({scope:'resource',detail:target});
  for(const fields of [{fileAccess:'edit'},{tool:'portal_file_copy',destination:target},
    {tool:'portal_file_write',fileAccess:'edit',confirmReplacement:true},{chatSource:null}]){
    await expect(ask(fields)).rejects.toThrow();
  }
  expect(prompt).toHaveBeenCalledTimes(2);
});

it('uses the same redacted directory signature across command and file diagnostics', async () => {
  const workspace = process.cwd();
  const boundary = {root:workspace,directory:workspace,rootObject:'folder',directoryObject:'folder'};
  const prompt = vi.fn().mockResolvedValue(true);
  const approval = new ToolApproval(prompt);
  for (const tool of ['portal_exec','portal_file_list']) {
    const args = JSON.stringify({workspace,tool,arguments:{command:'private-script',path:workspace},
      taskSandbox:{boundary},managedTask:'sub_123'});
    await approval.request({...request,args},new AbortController().signal,workspace);
  }
  const diagnostic = prompt.mock.calls.map(([view])=>view.diagnostics);
  const range = approvalRange(request.sceneId,boundary);
  expect(diagnostic.map(entry=>entry.range)).toEqual([range,range]);
  expect(range).not.toBe(approvalRange('another',boundary));
  expect(JSON.stringify(diagnostic)).not.toContain('private-script');
  expect(JSON.stringify(diagnostic)).not.toContain(JSON.stringify(workspace));
});

it('rejects obsolete global approvals and host escalation before display', async () => {
  const prompt=vi.fn(async()=>true);
  const approval=new ToolApproval(prompt);
  for(const patch of [{livePermissionMode:true},{arguments:{command:'echo', sandbox_permissions:'require_escalated'}}]){
    await expect(approval.request({...request,args:JSON.stringify({...JSON.parse(request.args),...patch})},new AbortController().signal)).rejects.toThrow();
  }
  expect(prompt).not.toHaveBeenCalled();
});
it('warns before each chat retry, with its original task and no reusable permission', async () => {
  const prompt = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const approval = new ToolApproval(prompt);
  const args = JSON.stringify({
    tool: 'portal_subagent_control', workspace: '/project',
    arguments: { action: 'retry', task_id: 'sub_previous' },
    chatSource: { manual: false, summary: 'Check the report' },
  });
  for (const reply of ['deny', 'allow-once']) {
    expect(await approval.request({ ...request, args }, new AbortController().signal)).toBe(reply);
    expect(prompt.mock.lastCall?.[0]).toMatchObject({
      focusDialog: true, remember: undefined,
      message: expect.stringContaining('可能重复执行'),
      detail: expect.stringContaining('sub_previous'),
    });
  }
  expect(prompt).toHaveBeenCalledTimes(2);
});

it('shows the exact operation and keeps supervised approvals one-shot', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(prompt);
  const signal = new AbortController().signal;
  expect(await approval.request(request, signal)).toBe('allow-once');
  expect(prompt.mock.calls[0]).toBeDefined();
  expect(await approval.request(request, signal)).toBe('allow-once');
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining('echo hello') }));
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ sceneId:'scene-a',taskId:undefined,conversation:{endpoint:request.endpoint,sceneId:'scene-a'},command:'echo hello' }));
});

it('rejects cancellation without granting consent',async()=>{
 const controller=new AbortController();
 const approval=new ToolApproval(async()=>true);
 const first=approval.request(request,controller.signal);
 controller.abort();
 await expect(first).rejects.toThrow('已取消');
});
it('requires independent decisions for parallel requests',async()=>{
 const replies:((value:boolean)=>void)[]=[];
 const approval=new ToolApproval(()=>new Promise<boolean>(resolve=>replies.push(resolve)));
 const calls=[0,1].map(()=>approval.request(request,new AbortController().signal));
 await vi.waitFor(()=>expect(replies).toHaveLength(1));
 replies[0](true);
 expect(await calls[0]).toBe('allow-once');
 await vi.waitFor(()=>expect(replies).toHaveLength(2));
 replies[1](false);
 expect(await calls[1]).toBe('deny');
});

it('rejects malformed and oversized operations without opening a prompt', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(prompt);
  for (const args of ['{}', 'null', JSON.stringify({tool:'portal_exec', workspace:'x', arguments:{command:'x'.repeat(21000)}})]) {
    await expect(approval.request({ ...request, args }, new AbortController().signal)).rejects.toThrow();
  }
  expect(prompt).not.toHaveBeenCalled();
});

it('does not turn rejection or a dialog failure into authorization', async () => {
  const signal = new AbortController().signal;
  expect(await new ToolApproval(async () => false).request(request, signal)).toBe('deny');
  const approval = new ToolApproval(async () => { throw new Error('window closed'); });
  await expect(approval.request(request, signal)).rejects.toThrow('window closed');
  await expect(approval.request(request, signal)).rejects.toThrow('window closed');
});

it.each([
  ['macos-seatbelt-offline', 'macOS 沙箱'],
  ['windows-lpac-offline', 'Windows 沙箱'],
  ['host-tool', '本机工具'],
])('describes the actual %s isolation in the approval', async (isolation, label) => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(prompt);
  await approval.request({ ...request, args: JSON.stringify({ ...JSON.parse(request.args), isolation }) }, new AbortController().signal);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining(label) }));
});

it('cancels a queued caller immediately without allowing a later dialog to overtake the active one', async () => {
  let finish!: (allowed: boolean) => void;
  const prompt = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
  const approval = new ToolApproval(prompt);
  const first = approval.request(request, new AbortController().signal);
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
  const cancelled = new AbortController();
  const second = approval.request(request, cancelled.signal);
  const rejected = expect(second).rejects.toThrow('已取消');
  const third = approval.request(request, new AbortController().signal);
  cancelled.abort();
  await rejected;
  expect(prompt).toHaveBeenCalledTimes(1);
  finish(true);
  expect(await first).toBe('allow-once');
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  finish(false);
  expect(await third).toBe('deny');
});

it('keeps a durable new-file request explicit and rejects changed scope',async()=>{
  const prompt=vi.fn(async()=>true);
  const approval=new ToolApproval(prompt);
  const value={tool:'portal_file_write',arguments:{path:'draft',create_only:true},workspace:'project',
    target:'draft',isolation:'file-scope',taskId:'current',requestId:'pending',revision:0};
  const ask=(args:object)=>approval.request({...request,args:JSON.stringify(args)},new AbortController().signal);
  expect(await ask(value)).toBe('allow-once');
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({resumable:true}));
  for (const patch of [{target:'changed'},{livePermissionMode:true},{revision:-1},{taskId:''}])
    await expect(ask({...value,...patch})).rejects.toThrow();
  expect(prompt).toHaveBeenCalledTimes(1);
});

it('requires an explicit source check for an unlinked action even',async()=>{
  const prompt=vi.fn(async()=>false);
  const approval=new ToolApproval(prompt);
  const input={...JSON.parse(request.args),chatSource:{summary:'my source',manual:true}};
  const ask=(args:object)=>approval.request({...request,args:JSON.stringify(args)},new AbortController().signal);
  expect(await ask(input)).toBe('deny');
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
    title:expect.stringContaining('my source'),focusDialog:true,
  }));
  await expect(ask({...input,livePermissionMode:true})).rejects.toThrow();
  await expect(ask({...input,chatSource:{manual:false}})).rejects.toThrow();
  expect(prompt).toHaveBeenCalledTimes(1);
});

it('limits remembered grants to the frozen operation and exact resource', async () => {
  const prompt = vi.fn(async () => 'always' as const);
  const approval = new ToolApproval(prompt);
  const workspace = process.cwd();
  const target = path.join(workspace,'draft');
  const entry = {workspace,target,isolation:'file-scope',requestId:'one',taskId:'task',revision:0,
    tool:'portal_file_write',arguments:{path:target,create_only:true},rememberPath:workspace};
  const ask = (patch:object) => approval.request({...request,args:JSON.stringify({...entry,...patch})},new AbortController().signal);
  expect(await ask({})).toBe('allow-always');
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({remember:{operation:'create',path:workspace}}));
  for (const patch of [{rememberPath:target},{requestId:undefined},{tool:'portal_file_copy',destination:target},
    {confirmReplacement:true,arguments:{path:target}},{tool:'portal_exec'}])
    await expect(ask(patch)).rejects.toThrow();
  expect(prompt).toHaveBeenCalledTimes(1);
  await expect(ask({rememberPath:null})).rejects.toThrow();
});

it('accepts only ordinary frozen file calls for a grouped approval', async () => {
  const workspace = process.cwd();
  const create = (id:string) => ({requestId:id,tool:'portal_file_write',target:path.join(workspace,id),
    arguments:{path:path.join(workspace,id),create_only:true},rememberPath:workspace});
  const first=create('a'), second=create('b');
  const choices=[{id:'a',choice:'always' as const},{id:'b',choice:'once' as const}];
  const prompt=vi.fn(async()=>({individual:true,choices}));
  const approval=new ToolApproval(prompt);
  const ask=(items:unknown[])=>approval.request({...request,args:JSON.stringify({workspace,taskId:'test',revision:1,items})},new AbortController().signal);
  for(const invalid of [first,{...second,tool:'portal_exec'},{...second,confirmReplacement:true},
    {...second,target:first.target},{...second,requestId:undefined},{...second,arguments:{path:second.target}}])
    await expect(ask([first,invalid])).rejects.toThrow();
  expect(JSON.parse(await ask([first,second]))).toEqual(choices);
  expect(prompt).toHaveBeenCalledTimes(1);
});

it('uses the same task decision for offline programs, a file, and a unified batch', async () => {
  const workspace = process.cwd();
  const ask = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    .mockResolvedValueOnce({ individual: false, choices: ['a', 'b'].map(id => ({ id, choice: 'once' })) });
  const approval = new ToolApproval(ask);
  const read = (id: string) => ({
    requestId: id, tool: 'portal_file_read', target: path.join(workspace, id),
    arguments: { path: path.join(workspace, id) }, rememberPath: path.join(workspace, id),
  });
  const task = { taskId: 'internal-id', revision: 1, workspace };
  for (const input of [
    JSON.parse(request.args),
    { ...task, isolation: 'file-scope', ...read('a') },
    { ...task, items: [read('a'), read('b')] },
  ]) {
    expect(await approval.request({ ...request, args: JSON.stringify(input) },
      new AbortController().signal, workspace)).toBe('allow-task');
    const card = ask.mock.lastCall![0];
    expect(card.detail).toBe(workspace);
    expect(card.workGrant).toBe('sandbox');
    expect(card.title + card.message).not.toMatch(/internal-id|portal_|echo hello/);
  }
});

it('isolates accounts and direct credentials while allowing Home credential rotation',()=>{
  const direct=parseConnection('https://fixture.invalid/one?token=alpha');
  const home={...direct,homeAccountId:'first'};
  expect(permissionSubject(home)).toBe(permissionSubject({...home,token:'rotated',relaySecret:'rotated'}));
  expect(permissionSubject(home)).not.toBe(permissionSubject({...home,homeAccountId:'second'}));
  expect(permissionSubject(home)).not.toBe(permissionSubject({...home,endpoint:'https://fixture.invalid/two'}));
  expect(permissionSubject(home)).not.toBe(permissionSubject(direct));
  expect(permissionSubject(direct)).not.toBe(permissionSubject({...direct,token:'rotated'}));
});

it('combines local tool use and the reviewed operation without granting persistent access', async () => {
  const prompt = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const approval = new ToolApproval(prompt);
  const signal = new AbortController().signal;
  for (const kind of ['kit', 'custom']) {
    const args = JSON.stringify({
      tool: 'reports_list', workspace: '/project', isolation: 'host-tool',
      arguments: { count: 4, localOperation: { app: 'spoof' } },
      localOperation: { kind, app: 'Reports', operation: 'list', description: 'List project files' },
    });
    expect(await approval.request({ ...request, args }, signal)).toBe(kind === 'kit' ? 'deny' : 'allow-once');
    expect(prompt.mock.lastCall?.[0]).toMatchObject({
      message: expect.stringMatching(/Reports.*list/),
      detail: expect.stringMatching(/List project files[\s\S]*"count": 4/),
      focusDialog: true, remember: undefined,
    });
  }
  expect(prompt).toHaveBeenCalledTimes(2);
});

it('rejects mislabelled local operations and embedded file grants before display', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(prompt);
  const localOperation = { kind: 'custom', app: 'Charts', operation: 'plot', description: '' };
  for (const patch of [
    { tool: 'portal-exec' }, { isolation: 'file-scope' }, { rememberPath: '/project' },
    { localOperation: { ...localOperation, app: '' } }, { localOperation: { ...localOperation, kind: 'cloud' } },
  ]) {
    const args = JSON.stringify({ tool: 'plot', workspace: '/project', isolation: 'host-tool',
      arguments: {}, localOperation, ...patch });
    await expect(approval.request({ ...request, args }, new AbortController().signal)).rejects.toThrow();
  }
  expect(prompt).not.toHaveBeenCalled();
});

it('distinguishes an exclusive file delivery and shows the source and resolved destination', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(prompt);
  const input = { ...request, args: JSON.stringify({
    tool: 'portal_file_copy', workspace: '/work', isolation: 'file-scope', arguments: { path: 'file' },
    target: '/source/file', destination: '/work/inputs/file',
  }) };
  expect(await approval.request(input, new AbortController().signal)).toBe('allow-once');
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('保留原件'),
    detail: expect.stringMatching(/\/source\/file[\s\S]*\/work\/inputs\/file/),
  }));
});

it('requires a fresh replacement decision on each invocation', async () => {
  const prompt = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const approval = new ToolApproval(prompt);
  const input = { ...request, args: JSON.stringify({
    tool: 'portal_file_write', workspace: '/work', isolation: 'file-scope', arguments: { content: 'new' },
    target: '/work/report.txt', confirmReplacement: true,
  }) };
  expect(await approval.request(input, new AbortController().signal)).toBe('deny');
  expect(await approval.request(input, new AbortController().signal)).toBe('allow-once');
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('/work/report.txt'),
    scope: 'replacement', focusDialog: true, remember: undefined,
    detail: expect.stringContaining('\n"new"'),
  }));
});

it('keeps resumed edits bound to the reviewed target and rejects a durable decision', async () => {
  const prompt = vi.fn().mockResolvedValueOnce('always').mockResolvedValueOnce(true);
  const approval = new ToolApproval(prompt);
  const target = path.resolve('draft.md');
  const operation = {
    requestId: 'edit', taskId: 'task', revision: 1, tool: 'portal_file_edit',
    workspace: path.dirname(target), isolation: 'file-scope', target, confirmReplacement: true,
    arguments: { path: target, old_text: 'old', new_text: 'revised' },
  };
  const ask = (change = {}) => approval.request(
    { ...request, args: JSON.stringify({ ...operation, ...change }) }, new AbortController().signal,
  );
  await expect(ask({ target: path.resolve('other.md') })).rejects.toThrow();
  await expect(ask({ rememberPath: target })).rejects.toThrow();
  await expect(ask()).rejects.toThrow();
  expect(await ask()).toBe('allow-once');
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
    resumable: true, scope: 'replacement', detail: expect.stringMatching(/"old"[\s\S]*"revised"/),
  }));
});

it('shows the full transformation when the requested content is encoded', async () => {
  const prompt = vi.fn().mockResolvedValue(false);
  const args = { path: 'report', content: 'YQ==', encoding: 'base64' };
  const approval = new ToolApproval(prompt);
  await approval.request({ ...request, args: JSON.stringify({
    tool: 'portal_file_write', workspace: '/work', isolation: 'file-scope', arguments: args,
    target: '/work/report', confirmReplacement: true,
  }) }, new AbortController().signal);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
    detail: expect.stringContaining(JSON.stringify(args, null, 2)),
  }));
});

it('never downgrades inconsistent replacement requests to live-mode access', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(prompt);
  const operation = {
    tool: 'portal_file_write', workspace: '/project', isolation: 'file-scope',
    target: '/project/draft', confirmReplacement: true, arguments: {},
  };
  for (const change of [
    { target: '' }, { isolation: 'host-tool' }, { tool: 'portal_file_read' },
    { arguments: { create_only: true } }, { arguments: { append: true } },
    { confirmReplacement: 'true' }, { destination: '/another' },
    { arguments: { create_only: 'true' } }, { arguments: { append: 'true' } },
  ]) {
    const args = JSON.stringify({ ...operation, ...change });
    await expect(approval.request({ ...request, args }, new AbortController().signal)).rejects.toThrow();
  }
  expect(prompt).not.toHaveBeenCalled();
});

it('keeps the guarded diff and digest alongside a literal replacement preview', async () => {
  const prompt=vi.fn(async()=>true);
  const approval=new ToolApproval(prompt);
  const digest='a'.repeat(64);
  for(const args of [{content:'revised'},{old_text:'draft',new_text:'revised'}]) {
    const input={...request,args:JSON.stringify({tool:'content' in args?'portal_file_write':'portal_file_edit',
      workspace:'/work',isolation:'file-scope',target:'/work/document',confirmReplacement:true,
      arguments:{...args,path:'document',expected_sha256:digest,diff:{line:1,before:'draft',after:'revised'}}})};
    expect(await approval.request(input,new AbortController().signal)).toBe('allow-once');
    expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({detail:expect.stringMatching(/\n"revised"\n\n[\s\S]*"before": "draft"[\s\S]*"expected_sha256": "a{64}"/)}));
  }
});
