import { expect, it, vi } from 'vitest';
import { ApprovalDialogs } from '../../desktop/main/chat/approval-dialogs';
import { approvalControls } from '../../desktop/shared/security';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import path from 'node:path';

it('offers the same directory choices for one file and a batch including edits', async () => {
  const workspace = process.cwd();
  const items = ['first', 'second'].map((requestId) => {
    const target = path.join(workspace, requestId);
    return { requestId, tool: 'portal_file_edit', arguments: { path: target }, target };
  });
  const dialogs = new ApprovalDialogs(() => {});
  const approval = new ToolApproval((input) => dialogs.request(input));
  for (const batch of [false, true]) {
    const args = JSON.stringify({
      workspace, taskId: 'task', revision: 0,
      ...(batch ? { items } : { ...items[0], isolation: 'file-scope' }),
    });
    const result = approval.request(
      { endpoint: 'https://fixture.test/being', verb: 'security-approve', sceneId: 'scene', args },
      new AbortController().signal, workspace,
    );
    await vi.waitFor(() => expect(dialogs.current()).not.toBeNull());
    const first = dialogs.current()!;
    expect(approvalControls(first)).toEqual({ accessMode: true, canSave: true, kind: 'task' });
    const choices = items.map(({ requestId: id }) => ({ id, choice: 'always' }));
    if (batch) expect(() => dialogs.answer(first.id, { individual: true, choices })).toThrow();
    const save = batch ? { individual: false, choices } : 'review-always';
    dialogs.answer(first.id, save);
    const confirm = dialogs.current()!;
    expect(confirm.confirming).toBe(true);
    dialogs.answer(confirm.id, 'back');
    expect(dialogs.current()?.confirming).toBe(false);
    dialogs.answer(dialogs.current()!.id, save);
    dialogs.answer(dialogs.current()!.id, 'always');
    expect(await result).toBe('allow-always');
  }
});

it('uses one decision for authenticated and locally associated operations across executors', async () => {
  for (const kind of ['kit', 'custom', 'web']) {
    for (const source of [
      { chatSource: { manual: true, summary: 'Check version', confirmRequest: true } },
      { chatSource: { manual: false, summary: 'Check version' } },
      { managedTask: 'task' },
    ]) {
      const dialogs = new ApprovalDialogs(() => {});
      const approval = new ToolApproval((input) => dialogs.request(input));
      const details = kind === 'web'
        ? {tool: 'portal_web_fetch', arguments: { url: 'https://example.org', max_chars: 400 },
           isolation: 'public-web-read', taskRead: true }
        : {tool: 'sample_info', arguments: {}, isolation: 'host-tool',
           localOperation: {app: 'sample', operation: 'info', description: 'details', kind}};
      const args = JSON.stringify({ ...details, ...source, scopedOperation: true, operationLabel: 'workspace · abc123', workspace: process.cwd() });
      const request = {endpoint:'fixture', sceneId:'scene', args, verb:'security-approve'};
      for (const answer of [false,true,'always','named'] as const) {
        const result = approval.request(request, new AbortController().signal);
        await vi.waitFor(() => expect(dialogs.current()).not.toBeNull());
        const view = dialogs.current()!;
        expect(approvalControls(view)).toEqual({kind:'task', canSave:true, accessMode:true});
        expect(dialogs.modeApproval()).toBe(view.id);

        expect(dialogs.current()).toBe(view);
        const named = { always: 'Release notes' };
        expect(view.operationLabel).toBe('workspace · abc123');
        expect(() => dialogs.answer(view.id, named)).toThrow();
        if (answer === 'always' || answer === 'named') {
          dialogs.answer(view.id, 'review-always');
          expect(() => dialogs.answer(dialogs.current()!.id, { always: '  ' })).toThrow();
          expect(() => dialogs.answer(dialogs.current()!.id, { always: 'a'.repeat(81) })).toThrow();
          expect(dialogs.current()?.confirming).toBe(true);
          expect(dialogs.modeApproval()).toBeUndefined();
        }
        dialogs.answer(dialogs.current()!.id, answer === 'named' ? named : answer);
        expect(await result).toBe(answer === 'named' ? JSON.stringify(named)
          : answer === 'always' ? 'allow-always' : answer ? 'allow-task' : 'deny');
      }
    }
  }
});

it('offers the shared mode setting on every ordinary card regardless of save support', () => {
  for (const prompt of [
    {}, { scope: 'task' }, { scope: 'operation' }, { scope: 'resource' }, { scope: 'website' },
    { workGrant: 'read' }, { workGrant: 'dispatch' }, { workGrant: 'exact' },
    { workGrant: 'organize' }, { workGrant: 'directory' }, { workGrant: 'sandbox' },
    { resumable: true }, { items: [{ id: 'one', message: '', detail: '' }] },
  ] satisfies Parameters<typeof approvalControls>[0][]) {
    expect(approvalControls(prompt).accessMode).toBe(true);
  }
  for (const prompt of [
    { scope: 'send' }, { scope: 'replacement' }, { scope: 'retry' }, { scope: 'impact' },
    { scope: 'turn' }, { removal: { kind: 'scene' } },
    { removal: { kind: 'work', count: 1 } }, { native: {} }, { media: {} },
    { confirming: true, scope: 'operation' },
  ] satisfies Parameters<typeof approvalControls>[0][]) {
    expect(approvalControls(prompt).accessMode).toBe(false);
  }
});

it('correlates displayed cards and confirmation without logging their contents', async () => {
  const log = vi.fn();
  const dialogs = new ApprovalDialogs(() => {}, log);
  const decision = dialogs.request({
    title: 'private title', message: 'private message', detail: 'private command',
    signal: new AbortController().signal, workGrant: 'sandbox',
    diagnostics: { operation: 'portal_exec', reason: 'no-matching-offline-grant' },
  });
  expect(dialogs.modeApproval()).toBe(dialogs.current()?.id);
  const id = dialogs.current()!.id;
  dialogs.answer(id, 'review-always');
  const review = dialogs.current()!.id;
  dialogs.answer(review, 'always');
  expect(await decision).toBe('always');
  expect(log).toHaveBeenCalledWith(expect.objectContaining({
    id, event: 'requested', operation: 'portal_exec', reason: 'no-matching-offline-grant',
  }));
  expect(log).toHaveBeenCalledWith(expect.objectContaining({
    event: 'transition', previousId: id, id: review, confirming: true,
  }));
  expect(JSON.stringify(log.mock.calls)).not.toContain('private');
});
it('requires a separate decision for the pending task after switching to full access', async () => {
 const dialogs = new ApprovalDialogs(()=>{});
 const first=dialogs.request({...prompt(),confirmOnFullAccess:true,workGrant:'sandbox'});
 const id=dialogs.current()!.id;
 dialogs.renewScope();
 expect(()=>dialogs.answer(id,true)).toThrow();
 expect(dialogs.current()?.scopeChanged).toBe(true);
 dialogs.answer(dialogs.current()!.id,false);
 expect(await first).toBe(false);
});

it('requires separate confirmation with a fresh id and the original deadline', async () => {
  const dialogs = new ApprovalDialogs(() => {});
  const input = { title:'file', message:'read', detail:'file', signal:new AbortController().signal, resumable:true };
  const first = dialogs.request(input);
  expect(() => dialogs.answer(dialogs.current()!.id, 'review-always')).toThrow();
  dialogs.answer(dialogs.current()!.id, false);
  expect(await first).toBe(false);
  const next = dialogs.request({...input, remember:{path:'file',operation:'portal_file_read'}});
  const original = dialogs.current()!;
  expect(() => dialogs.answer(original.id, 'always')).toThrow();
  dialogs.answer(original.id, 'review-always');
  const review = dialogs.current()!;
  expect(review.id).not.toBe(original.id);
  expect(review.expiresAt).toBe(original.expiresAt);
  expect(() => dialogs.answer(original.id, 'always')).toThrow();
  expect(() => dialogs.answer(review.id, true)).toThrow();
  dialogs.answer(review.id, 'back');
  expect(() => dialogs.answer(review.id, 'always')).toThrow();
  dialogs.answer(dialogs.current()!.id, 'review-always');
  dialogs.answer(dialogs.current()!.id, 'always');
  expect(await next).toBe('always');
});

it('binds mixed file choices to the exact list and confirms only the frozen draft', async () => {
  const dialogs = new ApprovalDialogs(() => {});
  const base = { title:'files',message:'review', detail:'files',signal:new AbortController().signal,resumable:true };
  const items = [
    {id:'read',message:'read',detail:'input',remember:{path:'input',operation:'portal_file_read' as const}},
    {id:'write',message:'create',detail:'output'},
  ];
  const waiting = dialogs.request({...base,items});
  const {id,expiresAt} = dialogs.current()!;
  const select = (choices:unknown[], individual=true) => dialogs.answer(id,{choices,individual});
  const read = {id:'read',choice:'always'}, write = {id:'write',choice:'once'};
  for (const invalid of [[read],[read,read],[write,read],[read,{...write,choice:'always'}],[read,{...write,choice:'other'}]]) {
    expect(()=>select(invalid)).toThrow();
  }
  expect(()=>dialogs.answer(id,true)).toThrow();
  expect(()=>select([read,write],false)).toThrow();
  select([read,write]);
  const confirm = dialogs.current()!;
  expect(confirm).toMatchObject({confirming:true,expiresAt});
  expect(()=>dialogs.answer(id,'always')).toThrow();
  expect(()=>dialogs.answer(confirm.id,{choices:[write,read],individual:true})).toThrow();
  dialogs.answer(confirm.id,'back');
  const back = dialogs.current()!;
  expect(back.selections?.choices).toEqual([read,write]);
  dialogs.answer(back.id,back.selections);
  read.choice='deny';
  dialogs.answer(dialogs.current()!.id,'always');
  expect(await waiting).toEqual({individual:true,choices:[{id:'read',choice:'always'},write]});
  const second = dialogs.request({...base,items});
  const denial = {individual:false,choices:items.map(({id})=>({id,choice:'deny'}))};
  dialogs.answer(dialogs.current()!.id,denial);
  expect(await second).toEqual(denial);
});

it('binds a single response to its request and rejects stale replies', async () => {
  const publish = vi.fn(); const dialogs = new ApprovalDialogs(publish);
  const waiting = dialogs.request({ title:'test', message:'run', detail:'command', scope:'turn', signal:new AbortController().signal });
  expect(dialogs.current()).toMatchObject({ scope: 'turn' });
  const id = dialogs.current()!.id;
  expect(() => dialogs.answer('forged', true)).toThrow();
  dialogs.answer(id, true);
  expect(await waiting).toBe(true);
  expect(dialogs.current()).toBeNull();
  expect(() => dialogs.answer(id, true)).toThrow();
  expect(publish).toHaveBeenLastCalledWith(null);
});
const prompt = (signal=new AbortController().signal) => ({title:'test',message:'run',detail:'command',signal,livePermissionMode:true});
it('waits past a minute and only accepts the visible request once', async () => {
  vi.useFakeTimers();
  try {
    const publish=vi.fn();
    const dialogs=new ApprovalDialogs(publish);
    const first=dialogs.request(prompt());
    const id=dialogs.current()!.id;
    const second=dialogs.request({...prompt(),detail:'different'});
    await vi.advanceTimersByTimeAsync(125000);
    expect(dialogs.current()!.id).toBe(id);
    expect(publish).toHaveBeenCalledTimes(1);
    dialogs.answer(id,true);
    expect(await first).toBe(true);
    expect(()=>dialogs.answer(id,true)).toThrow();
    const next=dialogs.current()!;
    expect(next.detail).toBe('different');
    dialogs.answer(next.id,false);
    expect(await second).toBe(false);
  } finally { vi.useRealTimers(); }
});
it('requires a fresh decision on scope change and releases cancelled callers', async () => {
  let endpoint='a';
  const controller=new AbortController();
  const dialogs=new ApprovalDialogs(()=>{},undefined,()=>endpoint);
  const first=dialogs.request(prompt(controller.signal));
  const id=dialogs.current()!.id;
  dialogs.renewScope();
  expect(()=>dialogs.answer(id,true)).toThrow();
  expect(dialogs.current()?.scopeChanged).toBe(true);
  controller.abort();
  await expect(first).rejects.toThrow();
  const second=dialogs.request(prompt());
  const previous=dialogs.current()!.id;
  endpoint='b';
  expect(()=>dialogs.answer(previous,true)).toThrow();
  await expect(second).rejects.toThrow();
  expect(dialogs.current()).toBeNull();
});

it('accepts a temporary grant only on the exact trusted computer request', async () => {
  const dialogs = new ApprovalDialogs(() => {});
  const spoofed = dialogs.request({ ...prompt(), tool: 'portal_computer' });
  const id = dialogs.current()!.id;
  expect(() => dialogs.answer(id, 'allow-turn')).toThrow();
  dialogs.answer(id, false);
  expect(await spoofed).toBe(false);
  const allowTurn = vi.fn();
  const approved = dialogs.request({ ...prompt(), computer: { allowTurn, followsPortal: () => true } });
  expect(dialogs.current()?.canAllowTurn).toBe(true);
  expect(dialogs.current()).not.toHaveProperty('computer');
  expect(() => dialogs.answer(id, 'allow-turn')).toThrow();
  dialogs.answer(dialogs.current()!.id, 'allow-turn');
  expect(await approved).toBe(true);
  expect(allowTurn).toHaveBeenCalledOnce();
});
it('expires a suspended prompt before a late reply or mode change can use it', async () => {
  vi.useFakeTimers();
  try {
    const dialogs = new ApprovalDialogs(() => {});
    const prompt = { title: 'review', message: 'operation', detail: 'file', signal: new AbortController().signal };
    for (const reply of [true, false, 'defer'] as const) {
      const waiting = expect(dialogs.request({ ...prompt, resumable: true })).rejects.toThrow();
      const { id, expiresAt } = dialogs.current()!;
      vi.setSystemTime(expiresAt!);
      expect(() => dialogs.answer(id, reply)).toThrow();
      await waiting;
      expect(dialogs.current()).toBeNull();
    }
    const stale = expect(dialogs.request({...prompt,resumable:true})).rejects.toThrow();
    vi.setSystemTime(dialogs.current()!.expiresAt!);
    expect(dialogs.current()).toBeNull();
    await stale;
    const fresh = dialogs.request(prompt);
    dialogs.answer(dialogs.current()!.id, true);
    expect(await fresh).toBe(true);
  } finally { vi.useRealTimers(); }
});

it('denies the active request on native window close and rejects its late reply', async () => {
  const publish = vi.fn();
  const log = vi.fn();
  const dialogs = new ApprovalDialogs(publish, log);
  const prompt = { title: 'test', message: 'run', detail: 'command', signal: new AbortController().signal };
  const first = dialogs.request(prompt);
  const firstId = dialogs.current()!.id;
  dialogs.denyForWindowClose();
  expect(await first).toBe(false);
  expect(publish).toHaveBeenLastCalledWith(null);
  expect(log).toHaveBeenLastCalledWith({ event: 'settled', id: firstId, source: 'window-close', outcome: 'denied', elapsedMs: expect.any(Number) });
});

it('saving full access leaves both computer operations pending', async () => {
  const dialogs = new ApprovalDialogs(() => {});
  const first = dialogs.request({ ...prompt(), computer: { followsPortal: () => true } });
  const id = dialogs.current()!.id;
  const other = dialogs.request({ ...prompt(), computer: { followsPortal: () => false } });
  dialogs.renewScope();
  expect(()=>dialogs.answer(id,true)).toThrow();
  dialogs.answer(dialogs.current()!.id,true);
  expect(await first).toBe(true);
  const pending = dialogs.current()!.id;
  dialogs.renewScope();
  expect(dialogs.current()?.scopeChanged).toBe(true);
  expect(() => dialogs.answer(pending, true)).toThrow();
  dialogs.answer(dialogs.current()!.id, false);
  expect(await other).toBe(false);
});

it('leaves durable decisions unresolved on dismissal or window close and preserves explicit denial',async()=>{
  const dialogs=new ApprovalDialogs(()=>{});
  const input={title:'file',message:'create',detail:'target',signal:new AbortController().signal,resumable:true};
  const first=expect(dialogs.request(input)).rejects.toThrow();
  const id=dialogs.current()!.id;
  dialogs.answer(id,'defer');
  await first;
  const second=expect(dialogs.request(input)).rejects.toThrow();
  expect(()=>dialogs.answer(id,true)).toThrow();
  dialogs.denyForWindowClose();
  await second;
  const last=dialogs.request(input);
  dialogs.answer(dialogs.current()!.id,false);
  expect(await last).toBe(false);
});
