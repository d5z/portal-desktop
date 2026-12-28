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

it('keeps task, resource and expanded scope approvals separate from ordinary commands', async () => {
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => 'full-access', prompt);
  for (const fields of [
    { taskId: 'sub_1' }, { sandbox: { root: '/project' } }, { taskSandbox: {} },
    { isolation: 'host-tool' }, { confirmReplacement: true },
    { arguments: { command: 'echo hello', sandbox_permissions: 'require_escalated' } },
  ]) {
    await expect(approval.request(sandboxCommand({ ...fields, allowOnFullAccess: true }), new AbortController().signal)).resolves.toBe('deny');
  }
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
  expect(prompt).not.toHaveBeenCalled();
  enabled = true;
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

it('honors a Portal confirmation under full access and expires it when the mode changes', async () => {
  let mode = permissionMode();
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => mode, prompt);
  const scoped = { ...request, args: JSON.stringify({
    tool: 'portal_file_write', workspace: '/work', arguments: { path: 'report.txt' },
    managedFile: true, confirmReplacement: true,
  }) };
  const signal = new AbortController().signal;
  expect(await approval.request(scoped, signal)).toBe('deny');
  prompt.mockResolvedValue(true);
  expect(await approval.request(scoped, signal)).toBe('allow-once');
  const pending = approval.request(scoped, signal);
  mode = 'supervised';
  await expect(pending).rejects.toThrow('权限模式已更改');
  expect(prompt).toHaveBeenCalledTimes(3);
});

it('rejects a mode change or cancellation without granting consent',async()=>{
  let mode:PermissionMode='supervised';
  const controller=new AbortController();
  const approval=new ToolApproval(()=>mode,async()=>true);
  const first=approval.request(request,controller.signal);
  controller.abort();
  await expect(first).rejects.toThrow('已取消');
  const second=approval.request(request,new AbortController().signal);
  mode='full-access';
  await expect(second).rejects.toThrow('权限模式已更改');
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
