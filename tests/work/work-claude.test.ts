import { workOutputDirectoryPrompt } from '../../desktop/shared/work/prompts';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ClaudeAdapter } from '../../desktop/main/agent-bridge/claude';
import { ManagedCLI } from '../../desktop/main/agent-bridge/managed-cli';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { t } from '../../desktop/main/locales/subagent';
import { workCliCommand } from '../../desktop/main/work/commands';
import { workTurnOutput } from '../../desktop/main/work/execution';
import { defaultPermissionMode } from '../../desktop/shared/security';
import { createDeliveryFixture } from './delivery-fixture';

// Run a subprocess with Claude Code's print-mode wire format. No credentials, network or CLI install.
async function fixture(scenario = 'delivery') {
  const f = await createDeliveryFixture();
  const script = path.join(f.root, 'claude.cjs');
  const log = path.join(f.root, 'invocations.jsonl');
  const records = path.join(f.root, 'records');
  await writeFile(
    script,
    String.raw`
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args.includes('--version')) { console.log('2.1.4 (Claude Code)'); process.exit(0); }
    const { scenario, log } = process.env;
    const prompt = fs.readFileSync(0, 'utf8');
    const id = args.at(-1);
    fs.appendFileSync(log, JSON.stringify({cwd:process.cwd(),args,prompt})+'\n');
    const emit = (type,fields) => console.log(JSON.stringify({type,session_id:id,...fields}));
    const text = text => ({type:'text',text});
    const message = (...content) => emit('assistant',{message:{content}});
    const call = (id,name,input={}) => message({type:'tool_use',name,id,input});
    const reply = (tool_use_id,is_error) => emit('user',{message:{content:[
      {type:'tool_result',tool_use_id,content:[text(is_error?'Permission denied':'file contents')],is_error}
    ]}});
    const finish = (result,fields) => emit('result',{subtype:'success',terminal_reason:'completed',is_error:false,result,...fields});
    console.log('CLI startup notice');
    emit('system',{subtype:'init'});
    emit('assistant',{parent_tool_use_id:'nested',message:{content:[text('nested response')]}});
    if (scenario==='hang') {
      message(text('working'));
      setInterval(()=>{},1000);
    } else if (scenario==='incomplete') {
      message(text('interim only'));
    } else if (scenario==='empty') {
      message(text('interim only'));
      finish('');
    } else if (scenario==='api') {
      emit('assistant',{message:{model:'<synthetic>',content:[text('internal diagnostics')]}});
      finish('api failure',{terminal_reason:'api_error',is_error:true});
    } else if (scenario==='aborted') {
      finish('',{terminal_reason:'aborted_streaming'});
    } else if (scenario==='foreign') {
      emit('assistant',{session_id:'foreign',message:{content:[text('secret answer')]}});
      finish('not for this session');
    } else if (scenario==='nonzero') {
      finish('do not deliver');
      console.error('private stderr');
      process.exitCode=1;
    } else if (scenario==='deny' || scenario==='question' || scenario==='alternate' || scenario==='unrelated') {
      const tool_name=scenario==='question'?'AskUserQuestion':'Write';
      const tool_input=scenario==='question'?{questions:[{question:'Which branch?',options:[{label:'main',description:'Default'},{label:'release'}]}]}:{file_path:'notes.txt'};
      call('a',tool_name,tool_input);
      reply('a',true);
      if (scenario==='unrelated') {call('b','Read',tool_input);reply('b',false);}
      if (scenario==='alternate') {call('b','Write',tool_input);reply('b',false);}
      finish(scenario==='alternate'?'Alternative report':'Misleading answer\nWORK_PROGRESS',{
        permission_denials:[{tool_name,tool_input,tool_use_id:'a'}]
      });
    } else {
      message(text('checking'));
      call('read','Read',{file_path:'notes.txt'});
      reply('read',false);
      const answer=scenario==='progress'?'checked one\nWORK_PROGRESS':'final';
      message(text(answer));
      finish(answer);
    }
  `,
  );
  let installed = true;
  function open() {
    const cli: ManagedCLI = new ManagedCLI(
      undefined,
      async () =>
        installed
          ? { program: process.execPath, args: [script], env: { scenario, log } }
          : undefined,
      () => adapter.busy(),
    );
    const adapter = new ClaudeAdapter(records, cli);
    adapter.permissionMode = () => defaultPermissionMode;
    onTestFinished(async () => {
      adapter.close();
      await vi.waitFor(() => expect(adapter.busy()).toBe(false));
    });
    return adapter;
  }
  const adapter = open();
  const wait = () => vi.waitFor(() => expect(adapter.busy()).toBe(false), { timeout: 5000 });
  const calls = async () =>
    (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  return {
    f,
    adapter,
    open,
    wait,
    calls,
    log,
    change: (next: string) => {
      scenario = next;
    },
    uninstall: () => {
      installed = false;
    },
  };
}

it('uses Claude completion despite an old progress marker and retains the UUID through resume and acceptance', async () => {
  const { f, adapter, open, wait, calls, change, uninstall } = await fixture('progress');
  const bridge = new AgentBridge([adapter]);
  f.network.bridge = bridge;
  const item = await f.make('review notes', { executor: 'claude', notifyBeing: true });
  await f.api('work/items/' + item.id + '/runs', {
    scene_id: f.scene,
    executor: 'claude',
    request_id: 'launch',
  });
  const collect = async () => {
    await wait();
    bridge.invalidate();
    await f.network.collectResults();
    await f.network.collectResults();
    return (await f.get(item)).executions!;
  };
  const [first] = await collect();
  expect(first).toMatchObject({ executor: 'claude', status: 'done', deliveryVersion: 1 });
  expect(first.progressOnly).toBeUndefined();
  const id = first.taskId.slice('agent_claude_'.length);
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  expect(first.resultId).toMatch(new RegExp('^' + first.taskId + ':'));
  expect(f.callbacks).toMatchObject([
    { event_id: first.resultId, receipt: { outcome: 'delivery' } },
  ]);
  change('delivery');
  const run = workCliCommand(
    'run send --input ' +
      JSON.stringify({ task_id: first.taskId, message: 'continue', request_id: 'resume' }),
    true,
  );
  if ('help' in run) throw new Error(run.help);
  await f.network.context(run.command, undefined, f.scene, run.workInput);
  const [, second] = await collect();
  expect(second).toMatchObject({ taskId: first.taskId, status: 'done', deliveryVersion: 2 });
  expect(second.resultId).not.toEqual(first.resultId);
  expect(f.callbacks.map((row) => row.event_id)).toEqual([first.resultId, second.resultId]);
  await f.accept(item);
  expect((await f.get(item)).acceptedResultId).toBe(second.resultId);
  const flags = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--dangerously-skip-permissions',
  ];
  expect(first.deliveryDirectory).toBeTruthy();
  expect(second.deliveryDirectory).toBeTruthy();
  expect(first.deliveryDirectory).not.toBe(second.deliveryDirectory);
  expect(await calls()).toMatchObject([
    {
      cwd: f.project,
      args: [...flags, '--session-id', id],
      prompt: 'review notes' + workOutputDirectoryPrompt(first.deliveryDirectory!),
    },
    {
      cwd: f.project,
      args: [...flags, '--resume', id],
      prompt: 'continue' + workOutputDirectoryPrompt(second.deliveryDirectory!),
    },
  ]);
  uninstall();
  const reopened = open();
  const offline = new AgentBridge([reopened]);
  expect(await reopened.status()).toMatchObject({ available: false, canExecute: false });
  expect(await offline.selectedTasks([first.taskId])).toMatchObject([
    {
      id: first.taskId,
      nativeId: id,
      latestTurnId: second.resultId,
      turns: 2,
      resultPreview: 'final',
    },
  ]);
  const { detail } = await reopened.nativeSessionLaunch(id);
  expect(detail.turns?.[1].steps).toMatchObject([
    { kind: 'started' },
    { kind: 'message', phase: 'commentary', output: 'checking' },
    { kind: 'tool', callId: 'read', name: 'Read' },
    { kind: 'tool-result', callId: 'read', output: 'file contents' },
    { kind: 'message', phase: 'final_answer', output: 'final' },
  ]);
  await expect(reopened.send(id, 'again')).rejects.toMatchObject({ status: 503 });
  await expect(reopened.read('../invocations')).rejects.toMatchObject({ status: 404 });
});

it.each(['api', 'aborted', 'nonzero', 'incomplete', 'foreign', 'deny'])(
  'rejects %s Claude output without publishing a final answer',
  async (scenario) => {
    const { adapter, f, wait } = await fixture(scenario);
    const id = await adapter.start(f.project, 'test');
    await wait();
    const detail = await adapter.read(id);
    const { task, steps } = detail.turns![0];
    const error =
      scenario === 'foreign'
        ? t('claudeSessionMismatch')
        : scenario === 'deny'
          ? t('claudePermissionDenied')
          : t('claudeIncomplete');
    expect(task).toMatchObject({ status: 'failed', error });
    expect(steps.some((step) => step.phase === 'final_answer')).toBe(false);
    expect(JSON.stringify(detail)).not.toMatch(
      /secret answer|internal diagnostics|private stderr|nested response/,
    );
  },
);

it.each([
  ['question', 'needs_input'],
  ['empty', 'delivery'],
])('reports Claude %s as %s using the native result', async (scenario, outcome) => {
  const { adapter, f, wait } = await fixture(scenario);
  const bridge = new AgentBridge([adapter]);
  f.network.bridge = bridge;
  const item = await f.make('check', { executor: 'claude', notifyBeing: true });
  await f.api('work/items/' + item.id + '/runs', {
    scene_id: f.scene,
    executor: 'claude',
    request_id: 'launch',
  });
  await wait();
  bridge.invalidate();
  await f.network.collectResults();
  const [run] = (await f.get(item)).executions!;
  expect(run.deliveryVersion).toBe(outcome === 'delivery' ? 1 : undefined);
  expect(f.callbacks).toMatchObject([{ event_id: run.resultId, receipt: { outcome } }]);
});

it('keeps a denied AskUserQuestion actionable and a successful retry deliverable', async () => {
  const { adapter, f, wait, change } = await fixture('question');
  const id = await adapter.start(f.project, 'which?');
  await wait();
  const { task, steps } = (await adapter.read(id)).turns![0];
  expect(workTurnOutput(task, steps)).toEqual({
    needsInput: true,
    summary: 'Which branch?',
    inputQuestions: [{ prompt: 'Which branch?', options: ['main', 'release'], descriptions: ['Default', ''] }],
  });
  change('alternate');
  await adapter.send(id, 'main');
  await wait();
  const second = (await adapter.read(id)).turns![1];
  expect(second.task.status).toBe('done');
  expect(workTurnOutput(second.task, second.steps)).toEqual({ summary: 'Alternative report' });
  change('unrelated');
  await adapter.send(id, 'main');
  await wait();
  expect((await adapter.read(id)).turns![2].task.status).toBe('failed');
});

it('requires Town execution permissions again after registration and leaves no child running', async () => {
  const { adapter, f, log } = await fixture();
  expect(await adapter.probe()).toMatchObject({
    name: 'Claude Code',
    version: '2.1.4',
    loginCommand: expect.stringMatching(/auth.*login/),
  });
  adapter.permissionMode = () => 'supervised';
  expect(await adapter.status()).toMatchObject({ canExecute: false });
  await expect(adapter.start(f.project, 'test')).rejects.toMatchObject({ status: 409 });
  adapter.permissionMode = () => 'full-access';
  adapter.allowExec = () => false;
  await expect(adapter.start(f.project, 'test')).rejects.toMatchObject({ status: 409 });
  adapter.allowExec = () => true;
  const created = vi.fn(async (id: string) => {
    expect((await adapter.read(id)).turns![0].task.status).toBe('running');
    adapter.executionEnabled = () => false;
  });
  await expect(adapter.start(f.project, 'test', undefined, created)).rejects.toMatchObject({
    status: 403,
  });
  expect(created).toHaveBeenCalledOnce();
  expect(adapter.busy()).toBe(false);
  await expect(readFile(log, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('cancels an active process, refuses concurrent turns and recovers an interrupted ledger on restart', async () => {
  const { adapter, f, open, wait } = await fixture('hang');
  const id = await adapter.start(f.project, 'run');
  await vi.waitFor(async () =>
    expect((await adapter.read(id)).turns![0].steps.at(-1)?.output).toBe('working'),
  );
  expect(adapter.cli.busy()).toBe(true);
  await expect(adapter.send(id, 'duplicate')).rejects.toMatchObject({ status: 409 });
  expect((await open().read(id)).turns![0].task.status).toBe('interrupted');
  await adapter.cancel(id);
  expect((await adapter.read(id)).turns![0].task.status).toBe('cancelled');
  await adapter.send(id, 'next');
  adapter.close();
  await wait();
  expect((await open().read(id)).turns![1].task.status).toBe('cancelled');
});

it('preserves workspace copies and verifies originals before replaying a Claude turn', async () => {
  const { adapter, f, calls, wait } = await fixture();
  const filename = path.join(f.root, 'note.txt');
  await writeFile(filename, 'abc');
  const sha256 = createHash('sha256').update('abc').digest('hex');
  const id = await adapter.start(f.project, 'read', undefined, undefined, false, [
    { filename, name: 'note.txt', size: 3, sha256 },
  ]);
  await wait();
  const first = (await adapter.read(id)).turns![0];
  expect(first.steps[0].attachments).toEqual([{ type: 'file', name: 'note.txt' }]);
  const prompt = (await calls())[0].prompt;
  const file = JSON.parse(prompt.split('\n').at(-1)).path;
  expect(prompt).toBe('read\n\n' + JSON.stringify({ path: file, bytes: 3 }));
  await adapter.send(id, 'retry', first.task.id);
  await wait();
  expect((await calls())[1].prompt).toBe('retry\n\n' + JSON.stringify({ path: file, bytes: 3 }));
  await expect(adapter.send(id, 'stale', first.task.id)).rejects.toMatchObject({ status: 409 });
  const second = (await adapter.read(id)).turns![1];
  await writeFile(path.join(f.project, file), 'xyz');
  await expect(adapter.send(id, 'changed', second.task.id)).rejects.toMatchObject({ status: 409 });
  expect(await calls()).toHaveLength(2);
  await expect(adapter.send(id, 'old answer', { inputTurnId: first.task.id })).rejects.toMatchObject({ status: 409 });
  await adapter.send(id, 'new answer', { inputTurnId: second.task.id });
  await wait();
  expect((await calls()).slice(2).map(({ prompt }) => prompt)).toEqual(['new answer']);
  expect((await adapter.read(id)).turns!.at(-1)!.steps[0].attachments).toBeUndefined();
});

it('honors cancellation during session registration before any command is launched', async () => {
  const { adapter, f, log } = await fixture();
  const id = await adapter.start(f.project, 'cancel', undefined, (id) => adapter.cancel(id));
  expect(adapter.busy()).toBe(false);
  expect((await adapter.read(id)).turns![0].task.status).toBe('cancelled');
  await expect(readFile(log, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps the local failed turn when the working directory vanished before spawn', async () => {
  const { adapter, f, wait } = await fixture();
  const id = await adapter.start(path.join(f.root, 'missing'), 'start');
  await wait();
  expect((await adapter.read(id)).turns![0].task).toMatchObject({
    status: 'failed',
    error: t('claudeIncomplete'),
  });
});
