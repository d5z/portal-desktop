import { expect, it, vi } from 'vitest';
import { authorizeCapability } from '../../desktop/main/capabilities/policy';
import { ClientCapabilityRuntime } from '../../desktop/main/capabilities/runtime';
import { ToolApproval } from '../../desktop/main/chat/tool-approval';
import { workCapability } from '../../desktop/main/work/capability';
import type { WorkItem } from '../../desktop/shared/work/domain';
import { createDeliveryFixture } from './delivery-fixture';

const remote = 'desktop-A';
const local = 'desktop-B';

async function setup() {
  const f = await createDeliveryFixture();
  f.network.sceneIds = () => [local];
  const runtime = new ClientCapabilityRuntime(
    [workCapability((...args) => f.network.context(...args))],
    async () => {},
  );
  const call = async (operation: string, input: Record<string, unknown>, sceneId?: string) =>
    JSON.parse(
      await runtime.invoke(
        { capability: 'work', operation, input, allowExec: true, supervised: false },
        {
          endpoint: 'fixture',
          sceneId,
          caller: 'heart',
          generation: 1,
          signal: new AbortController().signal,
        },
      ),
    );
  const projectId = (await f.network.snapshot()).projects[0].id;
  const create = (title: string): Promise<WorkItem> =>
    call('task.create', { title, projectId, stage: 'todo', executor: 'internal' }, remote);
  const collect = await create('采集');
  const report = await f.get(await create('汇总'));
  const reopen = () => {
    f.reopen().sceneIds = () => [local];
  };
  return { f, call, collect, report, reopen };
}

it.each([
  ['remote transport', remote, {}],
  ['remote explicit', undefined, { scene_id: remote }],
  ['local transport', local, {}],
  ['local explicit', undefined, { scene_id: local }],
] as const)(
  'persists prerequisites without a callback or launch (%s)',
  async (_, scene, fields) => {
    const { f, call, collect, report, reopen } = await setup();
    const input = { item_id: report.id, dependsOn: [collect.id], ...fields };
    await call('task.automate', input, scene);
    reopen();
    expect(await f.get(report)).toMatchObject({ dependsOn: [collect.id], sourceSceneId: remote });
    await call('task.automate', input, scene);
    await call('task.update', { item_id: collect.id, stage: 'done' }, remote);
    reopen();
    await f.network.collectResults();
    const saved = await f.get(report);
    expect(saved).toMatchObject({
      stage: 'todo',
      sourceSceneId: remote,
      dependsOn: [collect.id],
      runIds: [],
    });
    expect(saved.wakeup).toBeUndefined();
    expect(saved.handoff).toBeUndefined();
    expect((await f.network.snapshot()).items).toHaveLength(2);
    expect(f.tasks).toEqual([]);
    expect(f.callbacks).toEqual([]);
    await call('task.automate', { ...input, dependsOn: [] }, scene);
    reopen();
    expect((await f.get(report)).dependsOn).toBeUndefined();
  },
);

it('rejects cycles and cross-project edges without replacing saved prerequisites', async () => {
  const { f, call, collect, report, reopen } = await setup();
  const other = await f.api('subagent/projects', { name: '另一项目' });
  const external = await f.make('外部任务', { projectId: other.id });
  await call('task.automate', { item_id: report.id, dependsOn: [collect.id] }, local);
  const handle = vi.spyOn(f.network, 'handle');
  await expect(
    call('task.automate', { item_id: collect.id, dependsOn: [report.id] }, remote),
  ).rejects.toThrow('循环');
  expect((await handle.mock.results.at(-1)!.value).status).toBe(409);
  await expect(
    call('task.automate', { item_id: report.id, dependsOn: [external.id] }, remote),
  ).rejects.toThrow('同项目');
  expect((await handle.mock.results.at(-1)!.value).status).toBe(400);
  reopen();
  expect((await f.get(collect)).dependsOn).toBeUndefined();
  expect((await f.get(report)).dependsOn).toEqual([collect.id]);
});

const rule = { executor: 'internal', instruction: '检查结果' };
it.each([
  { handoff: rule },
  { wakeup: { ...rule, kind: 'dependencies' } },
  { handoff: null },
  { wakeup: null },
])('requires a local scene for rule changes alongside prerequisites %j', async (change) => {
  const { f, call, collect, report, reopen } = await setup();
  const input = { item_id: report.id, dependsOn: [collect.id], ...change };
  await expect(call('task.automate', { ...input, scene_id: local }, remote)).rejects.toThrow(
    '未保存',
  );
  await expect(call('task.automate', { ...input, scene_id: remote })).rejects.toThrow('未保存');
  reopen();
  expect(await f.get(report)).toEqual(report);
  await call('task.automate', input, local);
  expect((await f.get(report)).dependsOn).toEqual([collect.id]);
});

it.each(['handoff', 'dependencies', 'ready', 'task_done'])(
  'keeps an existing %s rule under local control',
  async (kind) => {
    const { f, call, collect, report, reopen } = await setup();
    const settings =
      kind === 'task_done'
        ? { wakeup: { ...rule, kind, itemId: collect.id } }
        : {
            dependsOn: [collect.id],
            ...(kind === 'handoff' ? { handoff: rule } : { wakeup: { ...rule, kind } }),
          };
    const saved = await call('task.automate', { item_id: report.id, ...settings }, local);
    expect((saved.wakeup ?? saved.handoff).sceneId).toBe(local);
    await expect(
      call('task.automate', { item_id: report.id, dependsOn: [] }, remote),
    ).rejects.toThrow('未保存');
    reopen();
    await f.network.collectResults();
    expect(await f.get(report)).toEqual(saved);
    expect(f.tasks).toEqual([]);
    expect(f.callbacks).toEqual([]);
  },
);

it('still requires a valid source and a local scene for execution', async () => {
  const { f, call, collect, report } = await setup();
  const input = { item_id: report.id, dependsOn: [collect.id] };
  await expect(call('task.automate', input)).rejects.toThrow('当前客户端对话');
  await expect(call('task.automate', { ...input, scene_id: '' })).rejects.toThrow('当前客户端对话');
  await expect(call('run.start', { item_id: report.id }, remote)).rejects.toThrow('当前客户端对话');
  await expect(call('run.start', { item_id: report.id, scene_id: remote })).rejects.toThrow(
    '当前客户端对话',
  );
  expect(await f.get(report)).toEqual(report);
  expect(f.tasks).toEqual([]);
});

it('requires write approval for remote dependencies and separate execution permission to start', async () => {
  const { f, collect, report, reopen } = await setup();
  const prompt = vi.fn(async () => false);
  const approval = new ToolApproval(() => 'supervised', prompt);
  const settings = { allowExec: false };
  const runtime = new ClientCapabilityRuntime(
    [workCapability((...args) => f.network.context(...args))],
    (context, plan) => authorizeCapability(context, plan, approval, settings),
  );
  const context = {
    endpoint: 'fixture',
    sceneId: remote,
    generation: 1,
    caller: 'heart' as const,
    signal: new AbortController().signal,
  };
  const change = {
    capability: 'work',
    operation: 'task.automate',
    input: { item_id: report.id, dependsOn: [collect.id] },
    supervised: true,
    allowExec: false,
  };
  await expect(runtime.invoke(change, context)).rejects.toThrow('approval_denied');
  reopen();
  expect(await f.get(report)).toEqual(report);
  prompt.mockResolvedValueOnce(true);
  await runtime.invoke(change, context);
  reopen();
  expect(await f.get(report)).toMatchObject({ dependsOn: [collect.id], sourceSceneId: remote });
  expect(prompt).toHaveBeenCalledTimes(2);
  const start = { ...change, operation: 'run.start', input: { item_id: collect.id } };
  const onDevice = { ...context, sceneId: local };
  await expect(runtime.invoke({ ...start, allowExec: true }, onDevice)).rejects.toThrow('命令执行已关闭');
  settings.allowExec = true;
  await expect(runtime.invoke(start, onDevice)).rejects.toThrow('命令执行已关闭');
  expect(f.tasks).toEqual([]);
  await runtime.invoke({ ...start, allowExec: true }, onDevice);
  expect(f.tasks).toHaveLength(1);
  expect((await f.get(report)).runIds).toEqual([]);
});
