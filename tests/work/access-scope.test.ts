import { it, expect, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  workCliCommand,
  workOperation,reviewedWorkCommand,
  canonicalWorkCommand,

} from '../../desktop/main/work/commands';
import { WorkNetwork } from '../../desktop/main/work/network';
import { workDraftLink } from '../../desktop/shared/work/draft';
import { bindWorkRuns, internalRun, WorkPermissions } from '../../desktop/main/work/permissions';
import { workReadTask } from '../../desktop/main/work/reads';
import { readLaunch } from '../../desktop/main/work/runs/dispatch';
import { sceneProgress } from '../../desktop/main/work/queries/tasks';
import { workTaskProgress } from '../../desktop/renderer/chat/models/work-progress';
import type { WorkItem } from '../../desktop/shared/work/domain';
import type { WorkState } from '../../desktop/main/work/runtime';

function help(query: string) {
  const reply = workCliCommand(query, true);
  if (!('help' in reply)) throw Error(query);
  return JSON.parse(reply.help);
}

it('keeps launch and approval status distinct and refreshes the matching run without re-dispatch', async () => {
  const item = {
    id: 'work_a',
    title: 'Build',
    stage: 'in_progress',
    runIds: ['sub_build'],
    activeRun: { taskId: 'sub_build' },
    launches: [{ id: 'initial', status: 'started', taskId: 'sub_build' }],
  } as WorkItem;
  const task = {
    id: 'sub_build',
    status: 'queued' as const,
    waitingApproval: true,
    sceneId: 'room',
    createdAt: 1,
  };
  const other = { ...task, id: 'sub_other' };
  const ctx = {
    current: () => ({ endpoint: 'being' }),
    startingItems: new Map(),
    host: { readTasks: async () => ({ endpoint: 'being', tasks: [other, task] }) },
  } as unknown as WorkState;
  const summary = () => workReadTask(item, new Map([[task.id, task]]));
  expect(await readLaunch(ctx, 'being', item)).toMatchObject({
    status: 'started',
    execution_status: 'waiting_approval',
    task_id: task.id,
    next_step: expect.any(String),
  });
  expect(summary()).toMatchObject({
    latest_run: { status: 'waiting_approval' },
    attention: { kind: 'review_permission' },
  });
  task.waitingApproval = false;
  expect(await readLaunch(ctx, 'being', item)).toMatchObject({
    status: 'started',
    execution_status: 'queued',
  });
  expect(summary().attention).toBeNull();
});

it('carries the active run approval to the chat preview instead of labelling it queued', async () => {
  const item = {
    id: 'work_active',
    title: 'Build',
    stage: 'in_progress',
    sourceSceneId: 'room',
    runIds: ['sub_old', 'sub_wait'],
    activeRun: { taskId: 'sub_wait' },
    projectId: '',
  };
  const task = { id: 'sub_wait', status: 'queued', waitingApproval: true, sceneId: 'room' };
  const ctx = {
    current: () => ({ endpoint: 'being' }),
    startingItems: new Map(),
    items: { read: async () => ({ items: [item], goals: [], results: [] }) },
    projects: { list: async () => [] },
    host: { readTasks: async () => ({ endpoint: 'being', tasks: [task] }) },
  } as unknown as WorkState;
  const preview = async () => (await sceneProgress(ctx, 'being', 'room')).targets[0];
  const waiting = await preview();
  expect(waiting.execution).toMatchObject({ taskId: task.id, waitingApproval: true });
  expect(workTaskProgress(waiting).signal).toBe('attention');
  task.waitingApproval = false;
  expect(workTaskProgress(await preview()).signal).toBe('waiting');
});

it('reads only the current Being’s Work metadata without a grant or source confirmation', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'metadata-access-'));
  const runtime = { directory, endpoint: 'being', subject: 'owner' };
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => runtime,
  );
  const confirm = vi.fn(async () => false);
  const signal = new AbortController().signal;
  const run = (command: string) =>
    network.reviewWork(canonicalWorkCommand(command), 'scene', signal, {
      submission: {},
      current: () => true,
      confirm,
      workflowOnly: true,
      combineReview: true,
    });
  try {
    const missing = 'goal_' + crypto.randomUUID();
    await expect(run('goal ' + missing)).rejects.toThrow();
    await expect(
      run('update-goal ' + JSON.stringify({ goal_id: missing, title: 'New' })),
    ).rejects.toThrow();
    await expect(run('run {"item_id":"missing"}')).rejects.toThrow();
    const goal = JSON.parse(await network.context('create-goal {"title":"Current goal"}'));
    const item = JSON.parse(
      await network.context('create {"title":"First task"}', signal, 'elsewhere'),
    );
    for (const cmd of [
      'goals',
      goal.id,
      'goal ' + goal.id,
      'read-items {"scope":"all"}',
      item.id,
      'status ' + item.id,
      ...['children', 'subtasks', 'requirements'].map(
        (section) => 'read-item ' + JSON.stringify({ item_id: item.id, section }),
      ),
    ]) {
      const result = JSON.parse(await run(cmd));
      expect(result.text, cmd).toBeTypeOf('string');
      expect(result.confirmed).toBeUndefined();
    }
    runtime.endpoint = 'other';
    await expect(run('goal ' + goal.id)).rejects.toThrow();
    expect(await run('goals')).not.toContain('Current goal');
    expect(confirm).not.toHaveBeenCalled();
    expect(await network.workGrants()).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('asks about retry risk only after finding the run on the active Being', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'retry-target-'));
  const owner = { directory, endpoint: 'being', subject: 'owner' };
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => owner,
  );
  const run = {
    id: 'sub_active',
    createdAt: Date.now(),
    sceneId: 'scene',
    status: 'failed' as const,
  };
  network.readTasks = async () => ({ endpoint: owner.endpoint, tasks: [run] });
  const confirm = vi.fn(async () => false);
  const retry = (task_id: string) =>
    network.reviewWork(
      'retry ' + JSON.stringify({ task_id }),
      run.sceneId,
      new AbortController().signal,
      { submission: {}, current: () => true, confirm },
    );
  try {
    await expect(retry('sub_missing')).rejects.toThrow();
    expect(confirm).not.toHaveBeenCalled();
    expect(JSON.parse(await retry(run.id))).toEqual({ cancelled: true });
    expect(confirm).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining(run.id),
      undefined,
      undefined,
      'retry',
    );
    expect(await network.workGrants()).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('checks the owner of paged metadata and keeps logs, file operations and sharing separate', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'metadata-pages-'));
  const owner = { directory, endpoint: 'being', subject: 'owner' };
  const permissions = new WorkPermissions(directory);
  const confirm = vi.fn(async () => false);
  const execute = vi.fn(async () => 'page');
  const ctx = {
    contexts: new Map(
      ['projects', 'contacts'].map((taskId) => [
        taskId,
        { taskId, endpoint: owner.endpoint, expires: Date.now() + 60000 },
      ]),
    ),
    items: { read: async () => ({ items: [{ id: 'item' }] }) },
    host: { readTasks: async () => ({ endpoint: owner.endpoint, tasks: [{ id: 'sub_active' }] }) },
  } as unknown as WorkState;
  const run = (command: string) =>
    permissions.run(
      owner,
      'scene',
      command,
      { submission: {}, current: () => true, confirm },
      ctx,
      execute,
    );
  try {
    expect(await run('context {"snapshot":"projects","offset":1}')).toBe('page');
    await expect(run('context {"snapshot":"missing","offset":1}')).rejects.toThrow();
    await expect(run('read-run-log {"task_id":"sub_missing"}')).rejects.toThrow();
    expect(confirm).not.toHaveBeenCalled();
    const protectedCommands = [
      'context {"snapshot":"contacts","offset":1}',
      'read-run-log {"task_id":"sub_active"}',
      'share {"item_id":"item"}',
      'delivery-file {"item_id":"item"}',
      'file-copy {"item_id":"item"}',
    ];
    for (const cmd of protectedCommands)
      expect(JSON.parse(await run(cmd))).toEqual({ cancelled: true });
    expect(confirm).toHaveBeenCalledTimes(protectedCommands.length);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await permissions.list(owner)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('shares one offline decision only within the active message and physical directory', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'offline-once-'));
  const owner = { endpoint: 'being', subject: 'owner', directory };
  const permissions = new WorkPermissions(directory);
  const boundary = { root: directory, directory, rootObject: 'root', directoryObject: 'root' };
  const confirm = vi.fn(async () => true);
  const submission = {};
  let resourceRevision = 0;
  const run = (
    args: Record<string, unknown>,
    folder = boundary,
    source = submission,
    scene = 'scene',
  ) =>
    permissions.run(
      owner,
      scene,
      {
        boundary: folder,
        resourceRevision,
        arguments: args,
        file:
          typeof args.path === 'string' ? { target: args.path, write: !!args.write } : undefined,
      },
      { submission: source, current: () => true, confirm },
      {} as WorkState,
      vi.fn(),
    );
  try {
    expect(await run({ path: path.join(directory, 'first') })).toBe('allow-once');
    expect(await run({ command: 'echo ok' })).toBe('allow-once');
    expect(await run({ path: path.join(directory, 'second'), write: true })).toBe('allow-once');
    expect(await run({ path: directory, pattern: 'find' })).toBe('allow-once');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await permissions.list(owner)).toEqual([]);
    const next = {};
    confirm.mockResolvedValueOnce(false);
    expect(await run({ command: 'echo next' }, boundary, next)).toBe('deny');
    expect(await run({ path: directory }, boundary, next)).toBe('deny');
    expect(confirm).toHaveBeenCalledTimes(2);
    await run(
      { command: 'echo nested' },
      { ...boundary, directory: path.join(directory, 'sub'), directoryObject: 'child' },
    );
    expect(confirm).toHaveBeenCalledTimes(2);
    await run(
      { command: 'other' },
      { ...boundary, directory: directory + '-other', directoryObject: 'other' },
    );
    await run(
      { command: 'echo changed' },
      { ...boundary, rootObject: 'new', directoryObject: 'new' },
    );
    await run({ command: 'echo scene' }, boundary, submission, 'other');
    owner.subject = 'different';
    await run({ command: 'echo owner' });
    expect(confirm).toHaveBeenCalledTimes(6);
    owner.subject = 'owner';
    resourceRevision++;
    await run(
      { command: 'echo after-restore' },
      { ...boundary, directory: path.join(directory, 'sub'), directoryObject: 'child' },
    );
    expect(confirm).toHaveBeenCalledTimes(7);
    await run({ path: directory });
    await run({ command: 'echo same-version' });
    expect(confirm).toHaveBeenCalledTimes(8);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('combines the source and a named permission only when the user actually reviews it', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'combined-permission-'));
  const owner = { endpoint: 'being', subject: 'owner', directory };
  const permissions = new WorkPermissions(directory);
  const confirm = vi.fn(async (): Promise<boolean | 'always'> => true);
  const execute = vi.fn(async () => 'result');
  const run = async (command: string) =>
    JSON.parse(
      await permissions.run(
        owner,
        'scene',
        command,
        { submission: {}, workflowOnly: true, combineReview: true, current: () => true, confirm },
        {} as WorkState,
        execute,
      ),
    );
  try {
    expect(await run('agents')).toEqual({ text: 'result' });
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce(false);
    expect(await run('connections')).toEqual({ denied: true });
    expect(execute).toHaveBeenCalledTimes(1);
    confirm.mockResolvedValueOnce('always');
    expect(await run('connections')).toEqual({ text: 'result', confirmed: true });
    expect(await run('connections')).toEqual({ text: null });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('scopes permission reuse to the submitted plan, current scene and approved files', async () => {
  const owner = { endpoint: 'being', subject: 'owner', directory: os.tmpdir() };
  const id = 'goal_' + crypto.randomUUID();
  const item = { id: 'work_' + crypto.randomUUID(), sourceSceneId: 'room', goalIds: [id] };
  const other = { ...item, id: 'work_' + crypto.randomUUID(), goalIds: [] };
  const result = { id: crypto.randomUUID(), sceneId: 'room' };
  const ctx = {
    items: { read: async () => ({ goals: [{ id }], items: [item, other], results: [result] }) },
    projects: { list: async () => [] },
  } as unknown as WorkState;
  const permissions = new WorkPermissions(owner.directory);
  const confirm = vi.fn(async () => false);
  const submission = {};
  const review = { submission, current: () => true, confirm, workflowOnly: true };
  const run = async (cmd: string, scene = 'room') =>
    JSON.parse(await permissions.run(owner, scene, cmd, review, ctx, async () => 'internal')).text;
  const file = path.join(owner.directory, 'report.txt');
  const ref = workDraftLink('Build ' + owner.directory, id, { kind: 'continue' });
  const binding = bindWorkRuns(submission, 'room', ref, async (target) => target === file);
  expect(binding.label).toBe('Build ' + owner.directory);
  expect(binding.scope).toEqual({ confirmed: id });
  const read = 'read-delivery ' + JSON.stringify({ result_id: result.id });
  expect(await run(read)).toBe('internal');
  expect(await run(read, 'different')).toBe('internal');
  result.sceneId = 'different';
  expect(await run(read)).toBe('internal');
  const artifact = (item_id: string, value: string) =>
    'artifact ' + JSON.stringify({ item_id, value });
  expect(await run(artifact(item.id, file))).toBe('internal');
  expect(await run(artifact(item.id, file + '.other'))).toBeNull();
  expect(await run(artifact(other.id, file))).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

it.each([true, 'always'] as const)(
  'uses one resource boundary for both lifetimes (%s)',
  async (choice) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'work-lifetime-'));
    const owner = { endpoint: 'being', subject: 'owner', directory };
    const permissions = new WorkPermissions(directory);
    const ctx = {
      items: { read: async () => ({ items: [], goals: [], results: [] }) },
    } as unknown as WorkState;
    const confirm = vi.fn(async () => choice);
    const first = {};
    const execute = vi.fn(async (command: string) => command);
    const run = (command: string, submission = first) =>
      permissions.run(
        owner,
        'room',
        command,
        { submission, current: () => true, confirm },
        ctx,
        execute,
      );
    try {
      await run('goals');
      await run('projects');
      await run('read-items {"scope":"all"}');
      await run('goal different');
      expect(confirm).not.toHaveBeenCalled();
      await run('connections');
      await run('connections');
      expect(confirm).toHaveBeenCalledTimes(1);
      await run('create-goal {"title":"One"}');
      await run('create-goal {"title":"Two"}');
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledTimes(8);
      await run('connections', {});
      expect(confirm).toHaveBeenCalledTimes(choice === true ? 3 : 2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it('continues only the approved draft, without carrying operation receipts to the confirmation', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-plan-permissions-'));
  const owner = { endpoint: 'being', subject: 'owner', directory };
  const permissions = new WorkPermissions(directory);
  const ctx = {
    items: { read: async () => ({ items: [], goals: [], results: [] }) },
  } as unknown as WorkState;
  const confirm = vi.fn(async () => true);
  const execute = vi.fn(async (command: string) => command);
  const run = (submission: object, command: string) =>
    permissions.run(
      owner,
      'room',
      command,
      { submission, current: () => true, confirm },
      ctx,
      execute,
    );
  const connection = {};
  const bind = (submission: object, message: string, continuation?: string) =>
    bindWorkRuns(submission, 'room', message, async () => false, { connection, continuation });
  const message =
    '/work 我已确认以下目标方案，请按此创建：Build\n【纳入的任务】\nOne\n【执行方式】\nLocal';
  try {
    const draft = {};
    const start = bind(draft, '/work Build');
    await run(draft, 'connections');
    const accepted = {};
    const next = bind(accepted, message, start.ticket);
    expect(start.ticket).toBeTruthy();
    expect(next.scope.confirmed).toBe(start.scope.plan);
    await run(accepted, 'connections');
    expect(confirm).toHaveBeenCalledTimes(1);
    const splitRef = crypto.randomUUID();
    next.bindSplit?.(splitRef);
    await run(accepted, 'create-goal ' + JSON.stringify({ title: 'Build', splitRef }));
    expect(confirm).toHaveBeenCalledTimes(1);
    await run(accepted, 'create-goal ' + JSON.stringify({ title: 'Other', splitRef }));
    expect(confirm).toHaveBeenCalledTimes(2);
    const replay = {};
    bind(replay, message, start.ticket);
    await run(replay, 'connections');
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(execute).toHaveBeenCalledTimes(5);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('does not associate a draft by scene, title, or a handle from another connection', () => {
  const room = 'planning';
  const connection = {};
  const message =
    '/work 我已确认以下目标方案，请按此创建：Build\n【纳入的任务】\nOne\n【执行方式】\nLocal';
  const bind = (owner: object, scene: string, text: string, continuation?: string) =>
    bindWorkRuns({}, scene, text, async () => false, { connection: owner, continuation });
  const original = bind(connection, room, '/work Build');
  expect(bind({}, room, message, original.ticket).scope.confirmed).toBeUndefined();
  expect(bind(connection, 'different', message, original.ticket).scope.confirmed).toBeUndefined();
  expect(bind(connection, room, message).scope.confirmed).toBeUndefined();
  const replaced = bind(connection, room, '/work Build');
  bind(connection, room, '/work Build');
  expect(bind(connection, room, message, replaced.ticket).scope.confirmed).toBeUndefined();
  const ref = workDraftLink('Build', 'goal_' + crypto.randomUUID(), { kind: 'plan' });
  const named = bind(connection, room, '/work ' + ref);
  const confirmed = bind(
    connection,
    room,
    '/work 我已确认 ' + ref + ' 的执行编排：Build\n【纳入的任务】\nOne\n【执行方式】\nLocal',
  );
  expect(named.scope.plan).toBeTruthy();
  expect(confirmed.scope.confirmed).toBe(named.scope.plan);
});

it('polls live status and separates repeated edits and unkeyed calls from identified replays', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-receipts-'));
  const owner = { endpoint: 'being', subject: 'owner', directory };
  const ctx = {
    projects: { list: async () => [] },
    items: { read: async () => ({ items: [{ id: 'work_1' }] }) },
    host: { readTasks: async () => ({ endpoint: owner.endpoint, tasks: [{ id: 'sub_1' }] }) },
  } as unknown as WorkState;
  const permissions = new WorkPermissions(directory);
  const confirm = vi.fn(async () => true);
  const review = { current: () => true, submission: {}, confirm };
  let calls = 0;
  const run = (command: string) =>
    permissions.run(owner, 'scene', command, review, ctx, async () => String(++calls));
  try {
    for (const query of [
      'create-status {"request_id":"create"}',
      'request-status {"request_id":"send","operation":"run.send"}',
    ]) {
      expect(workOperation(query).kind).toBe('read');
      expect(await run(query)).not.toBe(await run(query));
    }
    expect(confirm).not.toHaveBeenCalled();
    const edit = (title: string) => run('update ' + JSON.stringify({ item_id: 'work_1', title }));
    const first = await edit('A');
    await edit('B');
    expect(await edit('A')).not.toBe(first);
    for (const command of [
      'start {"brief":"test"}',
      'send {"task_id":"sub_1","message":"test"}',
      'steer {"task_id":"sub_1","message":"test"}',
    ]) expect(await run(command)).not.toBe(await run(command));
    for (const operation of ['imports', 'set-imports {"taskIds":[],"projectIds":[]}', 'set-agent {"agent_id":"executor","enabled":true}']) {
      expect(await run(operation)).not.toBe(await run(operation));
    }
    for(const operation of [
      (value:boolean)=>'set-agent '+JSON.stringify({agent_id:'executor',enabled:value}),
      (value:boolean)=>'set-imports '+JSON.stringify({taskIds:[],projectIds:[value?'first':'other']}),
    ]){
      const first=await run(operation(true));
      await run(operation(false));
      expect(await run(operation(true))).not.toBe(first);
    }
    const launch = 'run {"item_id":"work_1","request_id":"job"}';
    const states = ['starting', 'queued', 'unconfirmed', 'started'];
    const request = () => permissions.run(owner, 'scene', launch, review, ctx,
      async () => JSON.stringify({status: states.shift()}));
    for (const status of [...states, 'started']) expect(JSON.parse(await request()).status).toBe(status);
    const identified = 'send {"task_id":"sub_1","message":"test","request_id":"one"}';
    expect(await run(identified)).toBe(await run(identified));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('binds a standalone Work launch to the run reference in the live submission', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-todo-'));
  const owner = { endpoint: 'being', subject: 'owner', directory };
  const id = 'work_' + crypto.randomUUID();
  const item = { id, stage: 'todo', executor: 'internal', title: 'Build' } as WorkItem;
  const ctx = {
    items: { read: async () => ({ items: [item] }) },
    projects: { list: async () => [] },
  } as unknown as WorkState;
  const permissions = new WorkPermissions(directory);
  const confirm = vi.fn(async () => false);
  const execute = vi.fn(async (command: string, review?: { internalOnly?: boolean }) =>
    review?.internalOnly ? 'internal' : command,
  );
  const submission = {};
  const run = (command: string, source = submission, scene = 'scene', workflowOnly = false) =>
    permissions.run(
      owner,
      scene,
      command,
      { submission: source, current: () => true, confirm, workflowOnly },
      ctx,
      execute,
    );
  const launch = (request_id = 'initial', executor = 'internal') =>
    'run ' + JSON.stringify({ item_id: id, request_id, executor });
  const read = 'read-item ' + JSON.stringify({ item_id: id });
  const link = workDraftLink(item.title, id, { kind: 'run', value: 'initial' });
  const denied = JSON.stringify({ cancelled: true });
  try {
    bindWorkRuns(submission, 'scene', 'Start ' + link, async () => false);
    const workflow = async (command: string, source = submission, scene = 'scene') =>
      JSON.parse(await run(command, source, scene, true)).text;
    expect(await workflow(read, {})).toBe(read);
    expect(await workflow(read, submission, 'other')).toBe(read);
    expect(await workflow(launch('another'))).toBeNull();
    expect(await workflow('goals')).toBe('goals');
    expect(await workflow('delete ' + JSON.stringify({ item_id: id }))).toBeNull();
    item.executor = 'external';
    expect(await workflow(launch())).toBeNull();
    item.executor = 'internal';
    expect(execute).toHaveBeenCalledTimes(3);
    execute.mockClear();
    expect(await workflow(read)).toBe(read);
    expect(await workflow(launch())).toBe('internal');
    expect(await workflow(launch())).toBe('internal');
    expect(await run(launch())).toBe('internal');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(confirm).not.toHaveBeenCalled();
    expect(
      internalRun(item, 'scene', 'internal', undefined, undefined, submission, 'initial'),
    ).toBe(true);
    expect(
      internalRun(item, 'scene', 'external', undefined, undefined, submission, 'initial'),
    ).toBe(false);
    expect(await run(launch('another'))).toBe(denied);
    expect(await run(launch(), submission, 'other')).toBe(denied);
    expect(await run(read, {})).toBe(read);
    for (const message of [
      workDraftLink(item.title, id),
      '`' + link + '`',
      'Start\n\n[客户端]\n' + link,
    ]) {
      const other = {};
      bindWorkRuns(other, 'scene', message, async () => false);
      expect(await run(launch(), other)).toBe(denied);
    }
    item.stage = 'done';
    expect(
      internalRun(item, 'scene', 'internal', undefined, undefined, submission, 'initial'),
    ).toBe(false);
    expect(await permissions.list(owner)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps orchestration local only when the entire launch stays in this scene and executor', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'task-actions-'));
  const owner = { endpoint: 'being', subject: 'owner', directory };
  const items = [
    { id: 'work_01', sourceSceneId: 'scene', executor: '', isolated: false },
    { id: 'work_02', sourceSceneId: 'scene', parentId: 'work_01', executor: 'internal' },
    { id: 'work_03', sourceSceneId: 'scene', parentId: 'work_01', executor: '' },
  ];
  const ctx = {
    items: { read: async () => ({ items }) },
    projects: { list: async () => [] },
    host: { readTasks: async () => ({ subagentReady: true }) },
  } as unknown as WorkState;
  const permissions = new WorkPermissions(directory);
  const confirm = vi.fn(async () => false);
  const execute = vi.fn(async (command: string, scope?: { internalOnly?: boolean }) =>
    JSON.stringify({ command, internalOnly: scope?.internalOnly }),
  );
  const review = { current: () => true, submission: {}, confirm };
  const run = async (command: string, scene = 'scene') =>
    JSON.parse(await permissions.run(owner, scene, command, review, ctx, execute));
  const launch = 'run {"item_id":"work_01","executor":"internal"}';
  const group =
    'run-parallel {"item_id":"work_01","runs":[{"item_id":"work_02"},{"item_id":"work_03"}]}';
  try {
    const create = 'create {"title":"Build"}';
    expect(await run(create)).toEqual({ command: create });
    await run(create);
    expect(await run(launch)).toMatchObject({ internalOnly: true });
    await run(launch);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(await run(group)).toMatchObject({ internalOnly: true });
    expect(await run('run {"item_id":"work_01"}')).toMatchObject({ internalOnly: true });
    for (const command of [
      'progress',
      'read-items',
      'read-items {"scope":"all"}',
      'read-attention',
      'read-deliveries',
      'agents',
      'start {"brief":"test"}',
      'models {"executor":"internal"}',
      'read-runs {"item_id":"work_01"}',
    ])
      expect(await run(command)).toEqual({ command });
    expect(confirm).not.toHaveBeenCalled();
    expect(await permissions.list(owner)).toEqual([]);
    expect(await run(launch, 'other')).toEqual({ cancelled: true });
    for (const command of [
      'start {"brief":"test","executor":"external"}',
      'run {"item_id":"work_01","fallback_executor":"external"}',
      'run {"item_id":"work_01","executor":"external"}',
    ])
      expect(await run(command)).toEqual({ cancelled: true });
    items[2].executor = 'external';
    expect(
      await run(
        group.replace('{"item_id":"work_01"', '{"request_id":"another","item_id":"work_01"'),
      ),
    ).toEqual({ cancelled: true });
    items[0].executor = 'external';
    review.submission = {};
    expect(await run(launch)).toEqual({ cancelled: true });
    items[0].executor = 'internal';
    items[0].isolated = true;
    expect(await run(launch)).toEqual({ cancelled: true });
    await expect(
      permissions.run(owner, 'scene', create, { ...review, current: () => false }, ctx, execute),
    ).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('authorizes the actual projects of parallel tasks and checks them again after confirmation', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-dispatch-'));
  const runtime = { directory, endpoint: 'being', subject: 'owner', workspace: directory };
  const items = [
    { id: 'work_01', projectId: 'left' },
    { id: 'work_11', parentId: 'work_01', projectId: 'left' },
    { id: 'work_22', parentId: 'work_01', projectId: 'left' },
  ];
  const projects = ['left', 'right'].map((id) => ({ id, name: id, createdAt: 1 }));
  const ctx = {
    items: { read: async () => ({ items }) },
    projects: { list: async () => projects },
  } as unknown as WorkState;
  const permissions = new WorkPermissions(directory);
  const confirm = vi.fn(async (): Promise<boolean | 'always'> => false);
  const execute = vi.fn(async () => 'done');
  const run = (command: string) =>
    permissions.run(
      runtime,
      'scene',
      command,
      {
        current: () => true,
        submission: {},
        confirm,
      },
      ctx,
      execute,
    );
  const parallel =
    'run-parallel {"item_id":"work_01","request_id":"first","runs":[{"item_id":"work_11"},{"item_id":"work_22"}]}';
  try {
    confirm.mockResolvedValueOnce('always');
    expect(await run('run {"item_id":"work_01"}')).toBe('done');
    expect(await run(parallel)).toBe('done');
    expect(confirm).toHaveBeenCalledTimes(1);
    items[2].projectId = 'right';
    expect(JSON.parse(await run(parallel))).toEqual({ cancelled: true });
    confirm.mockImplementationOnce(async () => {
      items[1].projectId = 'right';
      return true;
    });
    await expect(run(parallel)).rejects.toThrow();
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('uses full access for Work writes and external dispatch without carrying grants into supervised calls', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-access-'));
  const owner = { endpoint: 'being', subject: 'owner', directory };
  const item = { id: 'work_1', title: 'Build', executor: 'codex', sourceSceneId: 'scene' };
  const ctx = {
    items: { read: async () => ({ items: [item] }) },
    projects: { list: async () => [] },
  } as unknown as WorkState;
  const permissions = new WorkPermissions(directory);
  const confirm = vi.fn(async () => false);
  const execute = vi.fn(async () => 'done');
  const run = (command: string, fullAccess: boolean, submission = {}) =>
    permissions.run(owner, 'scene', command, { current: () => true, submission, confirm, fullAccess }, ctx, execute);
  const launch = 'run {"item_id":"work_1","executor":"codex"}';
  try {
    await expect(run(launch, true)).resolves.toBe('done');
    await expect(run('note {"item_id":"work_1","value":"Ready"}', true)).resolves.toBe('done');
    await expect(run('update {"item_id":"work_1","title":"New"}', true)).resolves.toBe('done');
    expect(confirm).not.toHaveBeenCalled();
    const original = {};
    expect(JSON.parse(await run(launch, false, original))).toEqual({ cancelled: true });
    expect(JSON.parse(await run(launch, true, original))).toEqual({ cancelled: true });
    expect(confirm).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledTimes(3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('checks every advertised action through its public parser and review, without allowing effects', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-scope-'));
  const runtime = { directory, endpoint: 'being', subject: 'owner' };
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => runtime,
  );
  const signal = new AbortController().signal;
  const confirm = vi.fn(async () => false);
  network.readTasks = async () => ({ endpoint: runtime.endpoint, tasks: [] });
  const covered: string[] = [];
  try {
    const task = JSON.parse(await network.context('create {"title":"Check remaining steps"}'));
    for (const group of help('').groups) {
      for (const action of help(group + ' --help').actions) {
        const op = action.operation;
        covered.push(op);
        const command = op.replace('.', ' ');
        const usage = help(command + ' --help').actions[0];
        expect(usage.operation).toBe(op);
        const cli = workCliCommand(command + ' --help');
        if (!('help' in cli)) throw Error(op);
        const example=JSON.parse(cli.help).actions[0].toolExample;
        if(op==='project.add')example.input.directory=directory;
        const parsed=workCliCommand(op==='run.status'?{operation:op,input:{item_id:task.id}}:example,true);
        if ('help' in parsed) throw Error(op);
        if (parsed.command === 'plan') {
          expect(op).toBe('goal.plan');
          continue;
        }
        // The real deletion and registration flows need actual targets and are exercised in the package tests.
        if (op.endsWith('.delete') || op === 'project.attach-directory' || op === 'run.retry')
          continue;
        const canonical = reviewedWorkCommand(parsed.command,parsed.workInput);
        if (
          [
            'goal.list',
            'task.create',
            'goal.get',
            'project.list',
            'project.get',
            'task.list',
            'task.get',
            'task.detail',
            'task.attention',
            'run.executors',
            'run.models',
            'run.list',
            'run.group',
            'run.status',
            'task.create-status',
            'run.request-status',
            'delivery.list',
            'delivery.for-task',
            'delivery.get',
          ].includes(op)
        ) {
          expect(workOperation(canonical).internal, op).toBe(true);
          continue;
        }
        const review = network.reviewWork(canonical, 'scene', signal, {
          current: () => true,
          submission: {},
          confirm,
        });
        // Empty input cannot identify an existing record or start a new session.
        if (['project.add'].includes(op)) {
          expect(JSON.parse(await review), op).toEqual({ cancelled: true });
          expect(confirm, op).toHaveBeenCalledTimes(1);
        } else {
          const outcome=await review.then(result=>JSON.parse(result),()=>undefined);
          if(outcome===undefined)expect(confirm,op).not.toHaveBeenCalled();
          else{
            expect(outcome,op).toEqual({cancelled:true});
            expect(confirm,op).toHaveBeenCalledOnce();
          }
        }
        confirm.mockClear();
      }
    }
    expect(new Set(covered).size).toBe(covered.length);
    console.log('Reviewed Work catalog', covered.length, covered.join(' '));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('shares only an active sandbox across chat and its tasks, in both directions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'shared-sandbox-'));
  const runtime = {
    directory: root,
    workspace: root,
    endpoint: 'being',
    subject: 'owner',
    pid: 18,
  };
  const open = () => {
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => ({ ...runtime }),
    );
    network.sceneIds = () => ['scene', 'other'];
    return network;
  };
  let network = open();
  const signal = new AbortController().signal;
  const boundary = { root, directory: root, rootObject: 'original', directoryObject: 'original' };
  const nested = { ...boundary, directory: path.join(root, 'docs'), directoryObject: 'nested' };
  const confirm = vi.fn(async () => 'always' as const);
  const chat = (folder = boundary, file?: { target: string; write: boolean }) =>
    network.reviewWork(
      {
        boundary: folder,
        arguments: file ? { path: file.target } : { command: 'echo test' },
        file,
      },
      'scene',
      signal,
      { submission: {}, current: () => true, confirm },
    );
  const lookup = (folder = boundary, scene = 'scene') =>
    network.taskSandbox(runtime.subject, scene, folder, signal);
  try {
    const id = await chat();
    network = open();
    expect(await lookup()).toBe(id);
    expect(await chat(nested, { target: path.join(nested.directory, 'notes'), write: false })).toBe(
      id,
    );
    const confirmRequest = vi.fn(async () => false);
    const useSaved = () =>
      network.reviewWork(
        { boundary: nested, confirmRequest: true, arguments: { command: 'build' } },
        'scene',
        signal,
        { submission: {}, current: () => true, confirm: confirmRequest },
      );
    expect(await useSaved()).toBe('deny');
    confirmRequest.mockResolvedValue(true);
    expect(await useSaved()).toBe(id);
    expect(confirmRequest).toHaveBeenCalledTimes(2);
    expect(confirmRequest).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining(root),
      undefined,
      undefined,
      'task',
    );
    expect(await lookup(nested)).toBe(id);
    expect(await lookup({ ...nested, directory: root + '-outside' })).toBe('missing');
    expect(await lookup({ ...boundary, rootObject: 'replaced' })).toBe('missing');
    expect(await lookup(boundary, 'other')).toBe('missing');
    await expect(lookup(boundary, 'removed')).rejects.toThrow();
    await expect(network.taskSandbox('foreign', 'scene', boundary, signal)).rejects.toThrow();
    await expect(
      network.taskSandbox('owner', 'scene', boundary, AbortSignal.abort()),
    ).rejects.toThrow();
    runtime.subject = 'other';
    expect(await lookup()).toBe('missing');
    runtime.subject = 'owner';
    await network.revokeWorkGrant(id);
    expect(await lookup()).toBe('missing');
    const task = (prompt: () => Promise<string>) =>
      network.taskSandbox('owner', 'scene', boundary, signal, prompt);
    expect(await task(async () => 'allow-once')).toBe('allow-once');
    expect(await lookup()).toBe('missing');
    await expect(
      task(async () => {
        runtime.pid++;
        return 'allow-always';
      }),
    ).rejects.toThrow();
    expect(await lookup()).toBe('missing');
    const renewed = await task(async () => 'allow-always');
    expect(renewed).not.toBe(id);
    expect(await chat()).toBe(renewed);
    expect(confirm).toHaveBeenCalledTimes(1);
    const sibling = {
      root: root + '-sibling',
      directory: root + '-sibling',
      rootObject: 'other',
      directoryObject: 'other',
    };
    const unaffected = await chat(sibling);
    await network.invalidateDirectory({ path: nested.directory, object: nested.directoryObject });
    expect(await lookup()).toBe('missing');
    expect(await lookup(sibling)).toBe(unaffected);
    expect(await chat()).not.toBe(renewed);
    confirm.mockClear();
    await network.invalidateDirectory({ path: root, object: boundary.rootObject });
    await chat();
    expect(confirm).toHaveBeenCalledTimes(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('shares saved access by effect, isolates subjects and scenes and rechecks after revocation', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'work-access-'));
  const runtime = { directory, endpoint: 'being', subject: 'owner', workspace: directory };
  const open = () =>
    new WorkNetwork(
      () => 'beings://desktop/',
      () => ({ ...runtime }),
    );
  const signal = new AbortController().signal;
  const confirm = vi.fn(async (): Promise<boolean | 'always'> => false);
  let network = open();
  const run = (command: string, scene = 'a') =>
    network.reviewWork(command, scene, signal, {
      current: () => true,
      submission: {},
      confirm,
    });
  try {
    confirm.mockResolvedValueOnce('always');
    const created = JSON.parse(await run('create-goal {"title":"Test goal","status":"active"}'));
    network = open();
    const [grant] = await network.workGrants();
    expect(grant.operation).toBe('organize');
    expect(JSON.parse(await run('create-goal {"title":"Task","status":"active"}')).id).toBeTruthy();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await run('goals')).toContain(created.id);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(await run('create-goal {"title":"Other scene","status":"active"}', 'b')),
    ).toEqual({
      cancelled: true,
    });
    runtime.subject = 'second';
    expect(await network.workGrants()).toEqual([]);
    await expect(network.revokeWorkGrant(grant.id)).rejects.toThrow();
    runtime.subject = 'owner';
    await network.revokeWorkGrant(grant.id);
    expect(
      JSON.parse(await run('create-goal {"title":"After revocation","status":"active"}')),
    ).toEqual({
      cancelled: true,
    });
    expect(created.id).toBeTruthy();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['run-parallel', 'resume-run-group'])(
  'rechecks the group ledger after a submitted receipt for %s in the same message',
  async (name) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'work-group-'));
    try {
      const owner = { directory, endpoint: 'being', subject: 'owner', workspace: directory };
      const runs = ['work_11', 'work_22'].map((itemId) => ({ itemId }));
      const parent = { id: 'work_01', projectId: '', runGroups: [{ id: 'first', launchId: 'group-first', runs }] };
      const items = [
        parent,
        ...runs.map(({ itemId }) => ({ id: itemId, parentId: parent.id, projectId: '' })),
      ];
      const ctx = {
        items: { read: async () => ({ items }) },
        startingItems: new Map(),
        projects: { list: async () => [] },
      } as unknown as WorkState;
      const permissions = new WorkPermissions(directory);
      const review = {
        current: () => true,
        submission: {},
        confirm: vi.fn(async () => true),
        fullAccess: true,
      };
      const command =
        name +
        ' ' +
        JSON.stringify({
          item_id: parent.id,
          request_id: 'first',
          runs: name === 'run-parallel' ? runs.map(({ itemId }) => ({ item_id: itemId })) : undefined,
        });
      const execute = vi
        .fn(async () => JSON.stringify({ status: 'running' }))
        .mockResolvedValueOnce(JSON.stringify({ status: 'submitted' }));
      const run = () => permissions.run(owner, 'scene', command, review, ctx, execute);
      expect(JSON.parse(await run())).toEqual({ status: 'submitted' });
      expect(JSON.parse(await run())).toEqual({ status: 'running' });
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
