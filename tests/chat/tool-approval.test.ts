import { expect, it, vi } from 'vitest';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { permissionMode, type PermissionMode } from '../../desktop/shared/security';

const request = { endpoint: 'https://fixture.test/being', verb: 'security-approve', sceneId: 'scene-a',
  args: JSON.stringify({ tool: 'portal_exec', arguments: { command: 'echo hello' }, workspace: 'D:\\work' }) };

const sandboxCommand = (fields: object = {}) => ({
  ...request,
  args: JSON.stringify({ ...JSON.parse(request.args), isolation: 'windows-lpac-offline', ...fields }),
});

const outside = '/other/project/page.tsx';
const fileRequest = (fields: object = {}) => ({
  ...request,
  args: JSON.stringify({
    tool: 'portal_file_read', isolation: 'file-scope', workspace: '/work',
    arguments: { path: outside, max_bytes: 23500 }, target: outside,
    taskId: null, managedFile: false, managedTask: null, ...fields,
  }),
});

it.each([
  ['portal_file_read', {}],
  ['portal_file_write', { confirmReplacement: true, managedFile: true }],
  ['portal_file_manage', { arguments: { action: 'move', path: outside }, destination: '/other/new.tsx' }],
  ['future_extension', { isolation: 'host-tool', scopedOperation: true }],
] as const)('resolves %s by the current Portal setting regardless of tool or path', async (tool, fields) => {
  let mode: PermissionMode = 'full-access';
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => mode, prompt);
  const run = () => approval.request(fileRequest({ tool, ...fields }), new AbortController().signal);
  await expect(run()).resolves.toBe('allow-once');
  expect(prompt).not.toHaveBeenCalled();
  mode = 'supervised';
  await expect(run()).resolves.toBe('deny');
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ livePermissionMode: true }));
});

it('reads live host and task permissions without prompting or accepting a model policy', () => {
  let enabled = true;
  let mode: PermissionMode = 'full-access';
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => mode, prompt, () => enabled, () => true);
  expect(approval.executionPolicy('')).toEqual({ fullAccess: true, allowExec: true });
  expect(approval.executionPolicy('sub_report')).toEqual({ fullAccess: false, allowExec: true });
  expect(() => approval.executionPolicy('{"fullAccess":true}')).toThrow();
  mode = 'supervised';
  enabled = false;
  expect(approval.executionPolicy('')).toEqual({ fullAccess: false, allowExec: false });
  expect(prompt).not.toHaveBeenCalled();
});

it('skips display formatting limits for an automatically approved tool batch', async () => {
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => 'full-access', prompt);
  const ids = Array.from({length:2000}, (_, i) => i);
  const request = fileRequest({ tool:'extension_batch', arguments:{ ids } });
  expect(request.args.length).toBeLessThan(16000);
  expect(JSON.stringify(JSON.parse(request.args), null, 2).length).toBeGreaterThan(20000);
  await expect(approval.request(request, new AbortController().signal)).resolves.toBe('allow-once');
  expect(prompt).not.toHaveBeenCalled();
});

it('respects the independent subagent setting for file access', async () => {
  let supervised = false;
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => 'full-access', prompt, () => true, () => supervised);
  const run = () => approval.request(fileRequest({ taskId: 'sub_1' }), new AbortController().signal);
  await expect(run()).resolves.toBe('allow-once');
  supervised = true;
  await expect(run()).resolves.toBe('deny');
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ livePermissionMode: false }));
  expect(prompt).toHaveBeenCalledTimes(1);
});

it.each([
  { isolation: 'windows-lpac-offline', livePermissionMode: true },
  { isolation: 'macos-seatbelt-offline' },
])('settles only the visible command on promotion and skips subsequent prompts for $isolation', async fields => {
  let mode: PermissionMode = 'supervised';
  const publish = vi.fn();
  const dialogs = new ApprovalDialogs(publish);
  const approval = new ToolApproval(() => mode, input => dialogs.request(input));
  const run = () => approval.request(sandboxCommand(fields), new AbortController().signal);
  const first = run();
  const visible = dialogs.current()!;
  expect(visible.livePermissionMode).toBe(true);
  const queued = run();
  mode = 'full-access';
  dialogs.renewScope(visible.id);
  expect(dialogs.current()?.scopeChanged).toBe(true);
  expect(() => dialogs.answer(visible.id, true)).toThrow();
  await expect(first).resolves.toBe('allow-once');
  dialogs.answer(dialogs.current()!.id, false);
  await expect(queued).resolves.toBe('deny');
  expect(publish).toHaveBeenLastCalledWith(null);
  publish.mockClear();
  await expect(run()).resolves.toBe('allow-once');
  expect(publish).not.toHaveBeenCalled();
  expect(dialogs.current()).toBeNull();
});

it('uses the host setting for future tools and rejects invalid task identities', async () => {
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => 'supervised', prompt);
  const signal = new AbortController().signal;
  const future = { tool:'future_extension', isolation:'new-scope', taskId:'sub_1', allowOnFullAccess:true, permissionMode:'full-access' };
  await expect(approval.request(fileRequest(future), signal)).resolves.toBe('deny');
  await expect(approval.request(fileRequest({ taskId:'invalid' }), signal)).rejects.toThrow();
  expect(prompt).toHaveBeenCalledTimes(1);
});

it('checks command validity, cancellation and the execution switch even under full access', async () => {
  let enabled = true;
  let mode: PermissionMode = 'full-access';
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(() => mode, prompt, () => enabled);
  const signal = new AbortController().signal;
  await expect(approval.request(sandboxCommand({ arguments: {} }), signal)).rejects.toThrow();
  await expect(approval.request(sandboxCommand(), AbortSignal.abort())).rejects.toThrow();
  enabled = false;
  await expect(approval.request(sandboxCommand(), signal)).rejects.toThrow('命令执行已关闭');
  const stdin = sandboxCommand({tool:'portal_process', isolation:'host-tool', arguments:{action:'write',data:'yes'}});
  await expect(approval.request(stdin, signal)).rejects.toThrow('命令执行已关闭');
  enabled = true;
  await expect(approval.request(stdin, signal)).resolves.toBe('allow-once');
  expect(prompt).not.toHaveBeenCalled();
  mode = 'supervised';
  const reply = approval.request(sandboxCommand(), signal);
  enabled = false;
  await expect(reply).rejects.toThrow('命令执行已关闭');
});

it('defaults to full access and rejects unknown policy values', () => {
  expect(permissionMode(undefined)).toBe('full-access');
  expect(() => permissionMode(null)).toThrow();
  expect(() => permissionMode('auto-approve')).toThrow();
});

it('shows the exact operation and keeps supervised approvals one-shot', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(() => 'supervised', prompt);
  const signal = new AbortController().signal;
  expect(await approval.request(request, signal)).toBe('allow-once');
  expect(prompt.mock.calls[0]).toBeDefined();
  expect(await approval.request(request, signal)).toBe('allow-once');
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining('echo hello') }));
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ sceneId:'scene-a',taskId:undefined,detail: expect.stringContaining('scene-a') }));
});

it('keeps explicit business confirmations independent of the global setting', async () => {
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => 'full-access', prompt);
  const input = { title:'Delete tasks', message:'Confirm', detail:'Two tasks', signal:new AbortController().signal };
  await expect(approval.confirm(input, false)).resolves.toBe(false);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ livePermissionMode:false }));
});

it('expires a pending explicit confirmation after a permission change', async () => {
  let mode: PermissionMode = 'full-access';
  const approval = new ToolApproval(() => mode, async () => true);
  const pending = approval.confirm({title:'Agent', message:'Extend access', detail:'', signal:new AbortController().signal}, false);
  mode = 'supervised';
  await expect(pending).rejects.toThrow('权限模式已更改');
});

it('checks cancellation before granting access and after an open approval', async () => {
  const controller = new AbortController();
  const approval = new ToolApproval(() => 'supervised', async () => true);
  const pending = approval.request(request, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow('已取消');
  await expect(approval.request(request, controller.signal)).rejects.toThrow('已取消');
});
it('keeps parallel approvals independent even when the user switches to full access',async()=>{
  let mode:PermissionMode='supervised';
  const replies:((value:boolean)=>void)[]=[];
  const approval=new ToolApproval(()=>mode,() =>new Promise<boolean>(resolve=>replies.push(resolve)));
  const live={...request,args:JSON.stringify({...JSON.parse(request.args),livePermissionMode:true})};
  const calls=[0,1].map(()=>approval.request(live,new AbortController().signal));
  mode='full-access';
  expect(replies).toHaveLength(2);
  replies[1](false);
  expect(await calls[1]).toBe('deny');
  replies[0](true);
  expect(await calls[0]).toBe('allow-once');
});

it('escapes misleading control characters in native previews and raw arguments', async () => {
  const prompt = vi.fn(async () => false);
  const text = 'file\u202etxt\r\nnext';
  const visible = 'file\\u202etxt\\u000d\nnext';
  await new ToolApproval(() => 'supervised', prompt).confirm({
    signal:new AbortController().signal, title:'agent', message:'change', detail:text, preview:text,
  });
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({preview:visible, detail:visible}));
});

it('rejects malformed and oversized operations without opening a prompt', async () => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(() => 'supervised', prompt);
  for (const args of ['{}', 'null', JSON.stringify({tool:'portal_exec', workspace:'x', arguments:{command:'x'.repeat(21000)}})]) {
    await expect(approval.request({ ...request, args }, new AbortController().signal)).rejects.toThrow();
  }
  expect(prompt).not.toHaveBeenCalled();
});

it('does not turn rejection or a dialog failure into authorization', async () => {
  const signal = new AbortController().signal;
  expect(await new ToolApproval(() => 'supervised', async () => false).request(request, signal)).toBe('deny');
  const approval = new ToolApproval(() => 'supervised', async () => { throw new Error('window closed'); });
  await expect(approval.request(request, signal)).rejects.toThrow('window closed');
  await expect(approval.request(request, signal)).rejects.toThrow('window closed');
});

it.each([
  ['macos-seatbelt-offline', 'macOS 沙箱'],
  ['windows-lpac-offline', 'Windows 沙箱'],
  ['host-tool', '本机工具'],
])('describes the actual %s isolation in the approval', async (isolation, label) => {
  const prompt = vi.fn(async () => true);
  const approval = new ToolApproval(() => 'supervised', prompt);
  await approval.request({ ...request, args: JSON.stringify({ ...JSON.parse(request.args), isolation }) }, new AbortController().signal);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining(label) }));
});
