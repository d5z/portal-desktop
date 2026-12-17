import { it, expect } from 'vitest';
import { mkdtemp, rm, writeFile, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { WorkNetwork } from '../../desktop/main/work/network';
import { portalRequest } from '../../desktop/main/work/portal';
import { WorkState } from '../../desktop/main/work/runtime';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { readStep, stepGraph } from '../../desktop/renderer/work/plan/graph';
import { editableStep, type PlanStep } from '../../desktop/shared/work/plan';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';

async function fixture() {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'plan-editor-')));
  const endpoint = 'local';
  const scene_id = 'source';
  const requests: string[] = [];
  const tasks: SceneTask[] = [];
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ endpoint, directory, pid: 7 }),
    async (_, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body.brief);
      const id = 'sub_step_' + requests.length;
      tasks.push({
        id,
        sceneId: body.scene_id,
        createdAt: Date.now(),
        status: 'running',
        workdir: body.workdir,
        session: 'work-' + new Headers(init?.headers).get('X-Work-Launch'),
      });
      return Response.json({ task_id: id }, { status: 201 });
    },
  );
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
  network.sceneIds = () => [scene_id];
  await Promise.all(
    ['.portal-ready.json', '.portal-work.json'].map((file) =>
      writeFile(
        path.join(directory, file),
        JSON.stringify({
          pid: 7,
          nonce: 'fixture',
          port: 9000,
          token: 'fixture',
          questionCallbacks: true,
        }),
      ),
    ),
  );
  const api = (resource: string, body?: object, method = body ? 'POST' : 'GET') =>
    network.handle(
      new Request('beings://desktop/api/work/' + resource, {
        method,
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const goal = await (
    await api('goals', {
      title: '发布',
      status: 'active',
      outcome: '验收交付',
      acceptanceCriteria: [],
    })
  ).json();
  const save = (...steps: PlanStep[]) =>
    api('items/plan', { targetId: goal.id, scene_id, projectId: '', steps });
  const get = async (id: string) => (await network.snapshot()).items!.find((row) => row.id === id)!;
  const close = () => rm(directory, { recursive: true, force: true });
  return { save, get, api, network, requests, tasks, directory, close, goal };
}
const step = (title: string, ...dependsOn: string[]): PlanStep => ({
  id: 'work_' + randomUUID(),
  title,
  description: '',
  role: '',
  specification: '',
  acceptanceCriteria: [],
  executor: 'internal',
  dependsOn,
});

it.each([true, false])(
  'routes a run to the source only while it exists (available: %s)',
  async (available) => {
    const { save, get, api, network, tasks, close } = await fixture();
    try {
      const row = step('交付');
      expect((await save(row)).status).toBe(200);
      network.sceneIds = () => (available ? ['source', 'current'] : ['current']);
      const launch = () =>
        api('items/' + row.id + '/runs', { scene_id: 'current', request_id: 'start' });
      expect((await launch()).status).toBe(201);
      expect((await launch()).status).toBe(200);
      const target = available ? 'source' : 'current';
      expect(tasks).toMatchObject([{ sceneId: target }]);
      expect(await get(row.id)).toMatchObject({
        sourceSceneId: 'source',
        launches: [{ sceneId: 'current', recovery: { sourceSceneId: target }, status: 'started' }],
      });
    } finally {
      await close();
    }
  },
);

it('keeps blocking questions with the running session when the dispatch room disappears', async () => {
  const { network, save, api, get, close } = await fixture();
  try {
    const row = step('跨对话交付');
    await save(row);
    network.sceneIds = () => ['source', 'current'];
    const run = await api('items/' + row.id + '/runs', {
      scene_id: 'current',
      request_id: 'start',
    });
    expect(run.status).toBe(201);
    const { task_id } = await run.json();
    const ask = async (scene: string) =>
      JSON.parse(
        await network.context(
          'ask ' + JSON.stringify({ item_id: row.id, prompt: '选择格式', blocking: true }),
          undefined,
          scene,
        ),
      );
    await expect(ask('current')).rejects.toThrow('本轮执行所属的对话');
    network.sceneIds = () => ['source'];
    const question = await ask('source');
    expect(question.resume).toMatchObject({ taskId: task_id, sceneId: 'source' });
    expect((await get(row.id)).questions).toHaveLength(1);
    expect(
      (await (await api('attention')).json()).find((entry: { id: string }) => entry.id === row.id),
    ).toMatchObject({ sourceSceneId: 'source' });
  } finally {
    await close();
  }
});

it('allows old Portal receipts, cancellation and launch reconciliation while blocking supervised execution', async () => {
  const { network, directory, close } = await fixture();
  try {
    network.bridge = new AgentBridge([]);
    await network.bridge.setPermission('internal', 'supervised');
    const runtime = { directory, endpoint: 'local', pid: 7 };
    const forwarded: string[] = [];
    const ctx = new WorkState(
      network,
      () => runtime,
      async (url) => {
        forwarded.push(new URL(String(url)).pathname);
        return Response.json({ ok: true });
      },
      directory,
    );
    const send = (path: string) =>
      portalRequest(ctx, runtime, path, {}, new AbortController().signal, {});
    const task = '/api/subagent/tasks/sub_step_1';
    for (const path of [
      '/api/subagent/tasks',
      task + '/messages',
      task + '/retry',
      task + '/steer',
    ])
      expect((await send(path)).status).toBe(409);
    const allowed = [
      task + '/cancel',
      '/api/subagent/results',
      '/api/work/questions/answered',
      '/api/subagent/dispatches/key/resolve',
    ];
    for (const path of allowed) expect((await send(path)).status).toBe(200);
    expect(forwarded).toEqual(allowed);
  } finally {
    await close();
  }
});

it('pauses a ready plan step from task settings and starts only on explicit resume', async () => {
  const { network, save, api, get, requests, close } = await fixture();
  try {
    const a = step('准备材料'),
      b = step('交付', a.id);
    const wakeup = {
      kind: 'ready' as const,
      executor: 'internal',
      instruction: '核对',
      enabled: true,
    };
    expect((await save(a, { ...b, wakeup })).status).toBe(200);
    const edit = (rule: object) =>
      api('items/' + b.id + '/automation', { scene_id: 'source', wakeup: rule });
    expect((await edit({ ...wakeup, kind: 'at', at: Date.now() - 1000 })).status).toBe(400);
    expect((await edit({ ...wakeup, enabled: false })).status).toBe(200);
    expect(readStep(await get(b.id)).wakeup).toEqual({ ...wakeup, enabled: false });
    expect((await api('items/' + a.id, { stage: 'done' }, 'PATCH')).status).toBe(200);
    await network.collectResults();
    expect(requests).toHaveLength(0);
    expect((await edit(wakeup)).status).toBe(200);
    await network.collectResults();
    await network.collectResults();
    expect(requests).toHaveLength(1);
  } finally {
    await close();
  }
});

it('blocks automatic launch on unsupported permissions until an explicit retry after upgrade', async () => {
  const { save, get, api, network, requests, directory, close } = await fixture();
  try {
    network.bridge = new AgentBridge([]);
    await network.bridge.setPermission('internal', 'supervised');
    const row = step('自动启动');
    row.wakeup = { kind: 'ready', executor: 'internal', instruction: '检查', enabled: true };
    const manual = step('手动启动');
    expect((await save(row, manual)).status).toBe(200);
    const response = await api('items/' + manual.id + '/runs', { scene_id: 'source' });
    expect(response.status).toBe(409);
    const { error } = await response.json();
    expect(error).toContain('更新并重启 Portal');
    await network.collectResults();
    await network.collectResults();
    expect(requests).toHaveLength(0);
    expect(await get(row.id)).toMatchObject({
      reason: error,
      wakeup: { status: 'failed', error },
      launches: [{ status: 'failed', error }],
    });
    const blockers = await (await api('blockers')).json();
    const issue = blockers.find((entry: { itemId: string }) => entry.itemId === row.id);
    expect(issue).toMatchObject({ rule: 'wakeup', reason: error });
    await writeFile(
      path.join(directory, '.portal-work.json'),
      JSON.stringify({
        pid: 7,
        nonce: 'fixture',
        port: 9000,
        token: 'fixture',
        executorPermissions: true,
      }),
    );
    await network.collectResults();
    expect(requests).toHaveLength(0);
    expect((await api('blockers', { id: issue.id, action: 'retry' })).status).toBe(200);
    await network.collectResults();
    await network.collectResults();
    expect(requests).toHaveLength(1);
    expect((await get(row.id)).wakeup?.status).toBe('started');
  } finally {
    await close();
  }
});

it('commits a dependency reversal atomically and rejects cycles, stale edits, duplicate submissions and unsafe cancellations', async () => {
  const { save, get, close, api, network } = await fixture();
  try {
    const a = step('页面'),
      b = step('核验', a.id);
    expect((await save(b, a)).status).toBe(200);
    expect((await save(b, a)).status).toBe(409);
    const first = readStep(await get(a.id)),
      second = readStep(await get(b.id));
    first.dependsOn = [b.id];
    expect(stepGraph([first, second], new Map()).cycle).toBe(true);
    expect((await save(first, second)).status).toBe(409);
    expect((await get(a.id)).dependsOn).toBeUndefined();
    second.dependsOn = [];
    expect((await save(first, second)).status).toBe(200);
    expect((await save({ ...step('不可见'), executor: 'unknown' })).status).toBe(400);
    expect((await save(step('不应创建'), first)).status).toBe(409);
    expect((await network.snapshot()).items).toHaveLength(2);
    const cancel = { ...readStep(await get(b.id)), cancel: true };
    expect((await save(cancel)).status).toBe(409);
    const unlink = { ...readStep(await get(a.id)), dependsOn: [] };
    expect((await save(cancel, unlink)).status).toBe(200);
    expect((await get(b.id)).stage).toBe('cancelled');
    await api('items/' + a.id, { stage: 'done' }, 'PATCH');
    expect((await save(readStep(await get(a.id)))).status).toBe(409);
  } finally {
    await close();
  }
});

it('waits for acceptance and explicit resume, then runs once with the edited role and protects the active worker', async () => {
  const { save, get, close, api, network, requests } = await fixture();
  try {
    const a = step('素材'),
      b = step('文案'),
      c = step('汇总', a.id, b.id);
    const wakeup = {
      kind: 'dependencies' as const,
      instruction: '核验交付',
      enabled: true,
      executor: 'internal',
    };
    expect((await save(a, b, { ...c, wakeup })).status).toBe(200);
    await api('items/' + a.id, { stage: 'done' }, 'PATCH');
    await network.collectResults();
    expect(requests).toHaveLength(0);
    expect(
      (await save({ ...readStep(await get(c.id)), wakeup: { ...wakeup, enabled: false } })).status,
    ).toBe(200);
    await api('items/' + b.id, { stage: 'done' }, 'PATCH');
    await network.collectResults();
    expect(requests).toHaveLength(0);
    const next = { ...readStep(await get(c.id)), wakeup, role: '校对编辑' };
    expect((await save(next)).status).toBe(200);
    const before = readStep(await get(c.id));
    await Promise.all([network.collectResults(), network.collectResults()]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('校对编辑');
    const active = await get(c.id);
    expect(active.runIds).toHaveLength(1);
    expect(editableStep(active)).toBe(false);
    expect((await save({ ...before, title: '过期修改' })).status).toBe(409);
    expect((await save({ ...readStep(active), cancel: true })).status).toBe(409);
    expect((await get(c.id)).title).toBe(c.title);
  } finally {
    await close();
  }
});

it('does not rearm an existing rule on an unrelated edit and never schedules half a plan', async () => {
  const { save, get, network, requests, close } = await fixture();
  try {
    const first = step('自动启动');
    first.wakeup = { kind: 'ready', executor: 'internal', instruction: '检查', enabled: true };
    const invalid = step('错误审核人');
    invalid.handoff = { executor: 'unknown', instruction: '复核' };
    expect((await save(first, invalid)).status).toBe(400);
    await network.collectResults();
    expect(requests).toHaveLength(0);
    expect((await save(first)).status).toBe(200);
    const saved = await get(first.id);
    const updated = { ...readStep(saved), role: '内容编辑', wakeup: undefined };
    expect((await save(updated)).status).toBe(200);
    expect((await get(first.id)).wakeup?.id).toBe(saved.wakeup?.id);
    await network.collectResults();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('内容编辑');
  } finally {
    await close();
  }
});

it('saves the goal and its steps together, rejecting stale goals and cross-goal edits', async () => {
  const { api, get, network, close, goal } = await fixture();
  try {
    const a = step('交付');
    const b = step('验收', a.id);
    const submit = (targetId: string, fields: object, ...steps: PlanStep[]) =>
      api('items/plan', { targetId, goal: fields, projectId: '', scene_id: 'source', steps });
    const newGoal = { title: '联合发布' };
    expect((await submit('', newGoal, { ...a, dependsOn: [b.id] }, b)).status).toBe(409);
    expect((await network.snapshot()).goals).toHaveLength(1);
    expect((await network.snapshot()).items).toHaveLength(0);
    const created = await (await submit('', newGoal, a, b)).json();
    expect((await get(a.id)).goalIds).toEqual([created.goal.id]);
    const next = { ...readStep(await get(a.id)), role: '负责人' };
    const renamed = { title: '修改后的目标', expectedVersion: 1 };
    expect((await submit(goal.id, renamed, next)).status).toBe(409);
    expect((await submit(a.id, renamed, step('额外步骤'))).status).toBe(409);
    expect((await submit(created.goal.id, renamed, { ...next, expectedUpdatedAt: 0 })).status).toBe(
      409,
    );
    expect((await network.snapshot()).goals?.map((row) => row.title)).not.toContain(renamed.title);
    expect((await submit(created.goal.id, renamed, next)).status).toBe(200);
    expect((await get(a.id)).role).toBe(next.role);
    expect((await submit(created.goal.id, renamed, step('过期提交'))).status).toBe(409);
    expect((await network.snapshot()).items).toHaveLength(2);
  } finally {
    await close();
  }
});

it('keeps task notification, workspace and model settings outside goal orchestration', async () => {
  const { api, save, get, network, close, goal } = await fixture();
  try {
    const modelSelection = { provider: 'test-profile', model: 'test-model' };
    network.subagentModels = async () => [
      {
        id: modelSelection.provider,
        name: 'Test',
        models: [{ id: modelSelection.model, name: 'Model' }],
      },
    ];
    const original = { executor: 'internal', modelSelection, notifyBeing: false, isolated: true };
    const response = await api('items', { title: '测试', goalIds: [goal.id], ...original });
    expect(response.status).toBe(201);
    const { id } = await response.json();
    const next = {
      ...readStep(await get(id)),
      role: '编辑',
      notifyBeing: true,
      isolated: false,
      modelSelection: null,
    };
    expect((await save(next)).status).toBe(200);
    expect(await get(id)).toMatchObject({ ...original, role: next.role });
  } finally {
    await close();
  }
});
