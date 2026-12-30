import { it, expect, vi } from 'vitest';
import { mkdtemp, rm, writeFile, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { WorkNetwork } from '../../desktop/main/work/network';
import { newWorkItem } from '../../desktop/main/work/items';
import { portalRequest } from '../../desktop/main/work/portal';
import { WorkState } from '../../desktop/main/work/runtime';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { readStep, stepGraph } from '../../desktop/renderer/work/plan/graph';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { editableStep, type PlanStep } from '../../desktop/shared/work/plan';
import type { WorkItem } from '../../desktop/shared/work/domain';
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
  const api = (resource: string, body?: object, method = body ? 'POST' : 'GET', service = 'work') =>
    network.handle(
      new Request('beings://desktop/api/' + service + '/' + resource, {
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
  const saveTask = (root: WorkItem, ...steps: PlanStep[]) =>
    api('items/plan', {
      targetId: root.id,
      expectedUpdatedAt: root.updatedAt,
      projectId: root.projectId,
      scene_id,
      steps,
    });
  const get = async (id: string) => (await network.snapshot()).items!.find((row) => row.id === id)!;
  const close = () => rm(directory, { recursive: true, force: true });
  return { save, saveTask, get, api, network, requests, tasks, directory, close, goal };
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
    expect(stepGraph([first, second]).cycle).toBe(true);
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

it('saves nested tasks in any order and uses dependencies separately from the task hierarchy', async () => {
  const { api, save, saveTask, get, network, requests, close } = await fixture();
  try {
    const target = step('汇总');
    expect((await save(target)).status).toBe(200);
    const root = await get(target.id);
    const design = step('设计');
    const copy = step('文案');
    const revise = { ...step('定稿', copy.id), parentId: design.id };
    const join = {
      ...readStep(root),
      role: '发布负责人',
      wakeup: {
        kind: 'children_done' as const,
        enabled: true,
        executor: 'internal',
        instruction: '核对汇总',
      },
    };
    expect((await saveTask(root, join, { ...design, dependsOn: [root.id] })).status).toBe(409);
    expect((await get(root.id)).wakeup).toBeUndefined();
    expect((await saveTask(root, revise, join, design, copy)).status).toBe(200);
    expect(await get(design.id)).toMatchObject({ parentId: root.id, goalIds: [] });
    expect(await get(revise.id)).toMatchObject({ parentId: design.id, dependsOn: [copy.id] });
    expect((await saveTask(root, step('过期提交'))).status).toBe(409);
    const current = await get(root.id);
    const final = { ...readStep(await get(revise.id)), role: '编辑' };
    expect((await saveTask(current, final)).status).toBe(200);
    expect((await get(revise.id)).role).toBe(final.role);
    const finish = (id: string) => api('items/' + id, { stage: 'done' }, 'PATCH');
    expect((await finish(revise.id)).status).toBe(409);
    expect((await finish(copy.id)).status).toBe(200);
    await network.collectResults();
    expect(requests).toHaveLength(0);
    expect((await finish(revise.id)).status).toBe(200);
    expect((await finish(design.id)).status).toBe(200);
    await network.collectResults();
    await network.collectResults();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain(join.role);
    const running = await get(root.id);
    expect((await saveTask(running, readStep(running))).status).toBe(409);
    const followUp = step('补充材料');
    expect((await saveTask(running, followUp)).status).toBe(200);
    expect((await get(followUp.id)).parentId).toBe(root.id);
    expect((await get(root.id)).runIds).toEqual(running.runIds);
  } finally {
    await close();
  }
});

it('does not arm a parent that would wait indefinitely for a previously cancelled child', async () => {
  const { save, saveTask, get, network, close } = await fixture();
  try {
    const parent = step('汇总');
    const previous = { ...step('原设计'), parentId: parent.id };
    expect((await save(parent, previous)).status).toBe(200);
    expect((await save({ ...readStep(await get(previous.id)), cancel: true })).status).toBe(200);
    const root = await get(parent.id);
    const replacement = step('新设计');
    const join = {
      ...readStep(root),
      wakeup: {
        kind: 'children_done' as const,
        enabled: true,
        executor: 'internal',
        instruction: '汇总交付',
      },
    };
    expect((await saveTask(root, join, replacement)).status).toBe(409);
    expect((await get(root.id)).wakeup).toBeUndefined();
    expect((await network.snapshot()).items).toHaveLength(2);
    expect((await saveTask(root, { ...join, wakeup: null }, replacement)).status).toBe(200);
    expect((await get(replacement.id)).parentId).toBe(root.id);
  } finally {
    await close();
  }
});

it('submits the explicitly selected model again when switching executors with the same model ID', async () => {
  const task = step('核验');
  const item = newWorkItem(
    task.id,
    {
      ...task,
      executor: 'codex',
      modelSelection: { model: 'shared-model' },
      projectId: '',
      parentId: '',
      stage: 'todo',
      priority: 'none',
      labels: [],
      dueDate: '',
    },
    1,
    'user',
  );
  const work = new WorkModel();
  work.snapshot = { endpoint: 'local', tasks: [], items: [item] };
  const request = vi.spyOn(work, 'workRequest').mockResolvedValue({});
  const save = (executor: string) =>
    work.savePlan({
      targetId: item.id,
      expectedUpdatedAt: item.updatedAt,
      scene_id: 'source',
      projectId: '',
      steps: [{ ...readStep(item), executor, modelSelection: { model: 'shared-model' } }],
    });
  await save('antigravity');
  expect(request.mock.calls[0][2]).toMatchObject({
    steps: [{ executor: 'antigravity', modelSelection: item.modelSelection }],
  });
  await save('codex');
  expect(request.mock.calls[1][2]).not.toHaveProperty('steps.0.modelSelection');
});

it('rejects parent cycles, unrelated changes and stale or closed task roots atomically', async () => {
  const { save, saveTask, get, api, network, goal, close } = await fixture();
  try {
    const first = step('主任务');
    const sibling = step('另一个任务');
    const leaf = { ...step('子任务'), parentId: first.id };
    expect((await save(leaf, first, sibling)).status).toBe(200);
    expect((await get(leaf.id)).goalIds).toEqual([goal.id]);
    const root = await get(first.id);
    const draft = { ...readStep(root), title: '不应保存' };
    const a = step('步骤甲');
    const b = { ...step('步骤乙'), parentId: a.id };
    expect((await saveTask(root, draft, { ...a, parentId: b.id }, b)).status).toBe(409);
    expect((await saveTask(root, draft, { ...a, parentId: '' })).status).toBe(409);
    expect((await saveTask(root, draft, { ...a, parentId: sibling.id })).status).toBe(409);
    expect((await saveTask(root, draft, readStep(await get(sibling.id)))).status).toBe(409);
    const move = { ...readStep(await get(leaf.id)), parentId: sibling.id };
    expect((await saveTask(root, draft, move)).status).toBe(409);
    expect((await saveTask(root, { ...draft, cancel: true })).status).toBe(409);
    expect((await saveTask({ ...root, updatedAt: 0 }, a)).status).toBe(409);
    expect((await get(root.id)).title).toBe(first.title);
    for (const stage of ['done', 'cancelled']) {
      expect((await api('items/' + sibling.id, { stage }, 'PATCH')).status).toBe(200);
      expect((await saveTask(await get(sibling.id), a)).status).toBe(409);
      expect((await save({ ...a, parentId: sibling.id })).status).toBe(409);
    }
    expect((await network.snapshot()).items).toHaveLength(3);
  } finally {
    await close();
  }
});

it('rechecks project membership after model validation and restricts task plans to their project', async () => {
  const { api, get, network, directory, goal, close, saveTask } = await fixture();
  try {
    const project = await api('projects', { directory, goalId: goal.id }, 'POST', 'subagent');
    expect(project.status).toBe(201);
    const { id: projectId } = await project.json();
    const task = await api('items', { title: '项目任务', projectId, executor: 'internal' });
    const root = await get((await task.json()).id);
    const child = { ...step('独立步骤'), isolated: true };
    expect((await saveTask({ ...root, projectId: '' }, child)).status).toBe(409);
    expect((await saveTask(root, child)).status).toBe(200);
    expect(await get(child.id)).toMatchObject({ projectId, parentId: root.id, isolated: true });
    const modelSelection = { provider: 'profile', model: 'model' };
    network.subagentModels = async () => {
      const unlink = await api(
        'projects/' + projectId,
        { goalId: '', expectedGoalId: goal.id },
        'PATCH',
        'subagent',
      );
      expect(unlink.status).toBe(200);
      return [{ id: 'profile', name: 'Profile', models: [{ id: 'model', name: 'Model' }] }];
    };
    const edit = { ...readStep(root), title: '解绑后不应修改', modelSelection };
    const save = await api('items/plan', {
      targetId: goal.id,
      projectId,
      scene_id: 'source',
      steps: [edit],
    });
    expect(save.status).toBe(409);
    expect((await get(root.id)).title).toBe(root.title);
  } finally {
    await close();
  }
});

it('validates models and workspace choices while keeping notifications and omitted settings', async () => {
  const { api, save, saveTask, get, network, close, goal } = await fixture();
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
    const edit = {
      ...readStep(await get(id)),
      role: '编辑',
      notifyBeing: true,
      isolated: undefined,
      modelSelection: undefined,
    };
    expect((await save(edit)).status).toBe(200);
    expect(await get(id)).toMatchObject({ ...original, role: edit.role });
    const root = await get(id);
    const update = {
      ...readStep(root),
      isolated: false,
      useWorkDirectory: true,
      modelSelection: null,
    };
    const child = { ...step('生成文案'), modelSelection };
    const missing = { ...child, modelSelection: { ...modelSelection, model: 'missing' } };
    expect((await saveTask(root, update, missing)).status).toBe(400);
    expect((await saveTask(root, { ...update, isolated: true })).status).toBe(400);
    expect((await saveTask(root, { ...child, isolated: true })).status).toBe(400);
    expect(await get(id)).toMatchObject(original);
    expect((await saveTask(root, update, child)).status).toBe(200);
    expect(await get(id)).toMatchObject({
      notifyBeing: false,
      isolated: false,
      useWorkDirectory: true,
      modelSelection: null,
    });
    expect(await get(child.id)).toMatchObject({ executor: 'internal', modelSelection });
  } finally {
    await close();
  }
});
