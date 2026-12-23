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
        dialogs.modeChanged(view.id);
        dialogs.modeChanged();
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
it('only a mode change confirmed on the same card can approve its pending task', async () => {
  const dialogs = new ApprovalDialogs(() => {});
  const ask = () => dialogs.request({
    title: 'task', message: 'offline', detail: 'directory', confirmOnFullAccess: true,
    signal: new AbortController().signal, workGrant: 'sandbox',
  });
  const first = ask();
  const id = dialogs.current()!.id;
  dialogs.modeChanged(id);
  expect(await first).toBe(true);
  for (const other of [undefined, id]) {
    const pending = ask();
    dialogs.modeChanged(other);
    await expect(pending).rejects.toThrow();
    expect(dialogs.current()).toBeNull();
  }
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
it('distinguishes timeout, cancelled calls, and concurrent requests from user denial', async () => {
  vi.useFakeTimers();
  try {
    const log = vi.fn();
    const dialogs = new ApprovalDialogs(() => {}, log);
    const controller = new AbortController();
    const input = { title:'test', message:'run', detail:'command', signal:controller.signal };
    const waiting = expect(dialogs.request(input)).rejects.toThrow('已取消');
    await expect(dialogs.request(input)).rejects.toThrow('另一个操作');
    controller.abort(); await waiting;
    const expiring = expect(dialogs.request({ ...input, signal:new AbortController().signal })).rejects.toThrow('60 秒');
    const id = dialogs.current()!.id;
    await vi.advanceTimersByTimeAsync(60001);
    await expiring;
    expect(dialogs.current()).toBeNull();
    expect(log).toHaveBeenLastCalledWith({ event: 'settled', id, source: 'timeout', outcome: 'unavailable_or_cancelled', elapsedMs: 60000 });
  } finally { vi.useRealTimers(); }
});

it('expires a suspended prompt before a late reply or mode change can use it', async () => {
  vi.useFakeTimers();
  try {
    const dialogs = new ApprovalDialogs(() => {});
    const prompt = { title: 'review', message: 'operation', detail: 'file', signal: new AbortController().signal };
    for (const reply of [true, false, 'defer'] as const) {
      const waiting = expect(dialogs.request({ ...prompt, resumable: true })).rejects.toThrow();
      const { id, expiresAt } = dialogs.current()!;
      vi.setSystemTime(expiresAt);
      expect(() => dialogs.answer(id, reply)).toThrow();
      await waiting;
      expect(dialogs.current()).toBeNull();
    }
    const stale = expect(dialogs.request(prompt)).rejects.toThrow();
    vi.setSystemTime(dialogs.current()!.expiresAt);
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

  const next = dialogs.request(prompt);
  const nextId = dialogs.current()!.id;
  expect(() => dialogs.answer(firstId, true)).toThrow('审批已过期或不存在');
  expect(log).toHaveBeenLastCalledWith({ event: 'answer-rejected', id: firstId, pendingId: nextId, reason: 'stale-id' });
  dialogs.answer(nextId, true);
  expect(await next).toBe(true);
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
