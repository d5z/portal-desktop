import { expect, it, vi } from 'vitest';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { permissionMode, type PermissionMode } from '../../desktop/shared/security';

const request = { endpoint: 'https://fixture.test/being', verb: 'security-approve', sceneId: 'scene-a',
  args: JSON.stringify({ tool: 'portal_exec', arguments: { command: 'echo hello' }, workspace: 'D:\\work' }) };

it('defaults to asking every time and rejects unknown policy values', () => {
  expect(permissionMode(undefined)).toBe('supervised');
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
