import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { WorkItems } from '../../desktop/main/work/items';
import { WorkNetwork } from '../../desktop/main/work/network';
import { planDeliveryDirectory } from '../../desktop/main/work/runs/output';
import { workOutputDirectoryPrompt } from '../../desktop/shared/work/prompts';
import { workCapability } from '../../desktop/main/work/capability';
import { describeWorkChange } from '../../desktop/main/work/approval';

it('marks dispatch receipts but not task cancellation or detail queries as internal scheduling', () => {
  const work = workCapability(async () => 'ok');
  const scheduling = (operation: string, input: Record<string, unknown>) => {
    const plan = work.prepare({ operation, input });
    if ('help' in plan) throw new Error(plan.help);
    return !!plan.scheduling;
  };
  expect(scheduling('run.request-status', { operation: 'run.send', request_id: 'send_1' })).toBe(true);
  expect(scheduling('run.decline', { item_id: 'work_1', dispatch_id: 'dispatch_1', error: 'unavailable' })).toBe(true);
  expect(scheduling('run.cancel', { task_id: 'sub_1' })).toBe(false);
  expect(scheduling('task.get', { item_id: 'work_1' })).toBe(false);
});

async function fixture(portal?: typeof fetch) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-dispatch-')));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const endpoint = 'test';
  if (portal) {
    for (const name of ['.portal-ready.json', '.portal-work.json'])
      await writeFile(
        path.join(directory, name),
        JSON.stringify({ pid: 7, nonce: 'test', port: 9000, token: 'test' }),
      );
  }
  const adapter = (id: string) => ({
    id,
    name: id,
    status: vi.fn(async () => ({ id, name: id, available: true, capabilities: { models: true } })),
    list: vi.fn<AgentAdapter['list']>(async () => ({ projects: [], tasks: [] })),
    start: vi.fn<AgentAdapter['start']>(async () => 'original'),
    read: vi.fn<AgentAdapter['read']>(),
    send: vi.fn<AgentAdapter['send']>(),
    cancel: vi.fn<AgentAdapter['cancel']>(),
    close: vi.fn(),
  });
  const codex = adapter('codex');
  const other = adapter('agv');
  const open = () => {
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => ({ directory, endpoint, pid: portal ? 7 : undefined }),
      portal,
    );
    network.bridge = new AgentBridge([codex, other]);
    network.sceneIds = () => ['scene'];
    network.readTasks = vi.fn(async () => ({ endpoint, tasks: [], subagentReady: !!portal }));
    const command = async (action: string, input: object | string) =>
      JSON.parse(
        await network.context(
          action + ' ' + (typeof input === 'string' ? input : JSON.stringify(input)),
          undefined,
          'scene',
        ),
      );
    return { network, command };
  };
  const ledger = () => new WorkItems(path.join(directory, 'work-projects', 'items'));
  return { ...open(), open, ledger, directory, endpoint, codex, other };
}

it.each(['Request body exceeds 2 MiB', 'Request body exceeds 2 MiB. Not a rate limit.'])(
  'keeps the rejected plan editable and starts only the reduced dispatch after HTTP 413: %s',
  async (body) => {
    const original = '打包所有平台、构建日志和调试符号';
    const reduced = '仅打包 macOS';
    const attempts: string[] = [];
    const { command, network, endpoint, ledger, other } = await fixture(async (url, init) => {
      expect(new URL(String(url)).pathname).toBe('/api/subagent/tasks');
      const { brief } = JSON.parse(String(init?.body));
      attempts.push(brief);
      if (brief.includes(original))
        return new Response(body, { status: 413, headers: { 'Content-Type': 'text/plain' } });
      return Response.json({ task_id: 'sub_reduced' }, { status: 201 });
    });
    const { id } = await command('create', {
      title: '打包',
      description: original,
      executor: 'internal',
    });
    const change = (suffix: string, method: string, input: object) =>
      network.handle(
        new Request(`beings://desktop/api/work/items/${id}${suffix}`, {
          method,
          headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint },
          body: JSON.stringify(input),
        }),
      );
    const dispatch = () =>
      change('/runs', 'POST', { scene_id: 'scene', request_id: 'package', fallback_executor: 'agv' });
    const rejected = await dispatch();
    await network.collectResults();
    expect(other.start).not.toHaveBeenCalled();
    expect(rejected.status).toBe(413);
    expect(rejected.headers.get('content-type')).toBe('text/plain');
    expect(await rejected.text()).toBe(body);
    const { items, blockers } = await ledger().read(endpoint);
    const [item] = items;
    expect(item.description).toBe(original);
    expect(item.runIds).toEqual([]);
    expect(item.activeRun).toBeUndefined();
    expect(item.stage).toBe('todo');
    expect(item.launches?.at(-1)?.status).toBe('failed');
    expect(blockers?.[0]?.sizeFailure).toBe('submission');
    const reason = blockers?.[0]?.reason;
    expect(reason).toContain('HTTP 413');
    expect(reason).toContain('2 MiB');
    expect(reason).toMatch(/提交|派发/);
    expect(reason).toMatch(/缩短|精简|减少/);
    const replay = await network.handle(
      new Request('beings://desktop/api/work/blockers', {
        method: 'POST',
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: blockers![0].id, action: 'retry' }),
      }),
    );
    expect(replay.status).toBe(409);
    expect((await change('', 'PATCH', { description: reduced, expectedVersion: 1 })).ok).toBe(true);
    expect(attempts).toHaveLength(1);
    expect((await dispatch()).status).toBe(201);
    expect((await dispatch()).status).toBe(200);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toContain(reduced);
    expect(attempts[1]).not.toContain(original);
    expect((await ledger().read(endpoint)).items[0].runIds).toEqual(['sub_reduced']);
  },
);

it.each(['wakeup', 'handoff'] as const)(
  'keeps a rejected automatic %s editable across restarts without replaying the request',
  async (rule) => {
    const attempts: string[] = [];
    const { network, command, open, endpoint } = await fixture(async (_, init) => {
      const { brief } = JSON.parse(String(init?.body));
      attempts.push(brief);
      return brief.includes('完整文稿')
        ? new Response('Request body exceeds 2 MiB', { status: 413 })
        : Response.json({ task_id: 'sub_reduced' }, { status: 201 });
    });
    const { id } = await command('create', { title: '核对', executor: 'internal' });
    const post = (target: WorkNetwork, path: string, body: object) =>
      target.handle(
        new Request('beings://desktop/api/work/' + path, {
          method: 'POST',
          headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    if (rule === 'handoff') await command('update', { item_id: id, stage: 'review' });
    const configure = (target: WorkNetwork, instruction: string) =>
      post(target, 'items/' + id + '/automation', {
        scene_id: 'scene',
        [rule]: { executor: 'internal', instruction, ...(rule === 'wakeup' && { kind: 'ready' }) },
      });
    expect((await configure(network, '完整文稿')).ok).toBe(true);
    await network.collectResults();
    const restarted = open();
    const [issue] = await restarted.command('blockers', {});
    expect(issue).toMatchObject({
      rule,
      sizeFailure: 'submission',
      reason: expect.stringContaining('413'),
    });
    expect(
      (await post(restarted.network, 'blockers', { id: issue.id, action: 'retry' })).status,
    ).toBe(409);
    await restarted.network.collectResults();
    expect(attempts).toHaveLength(1);
    expect((await configure(restarted.network, '只核对首页')).ok).toBe(true);
    await restarted.network.collectResults();
    expect(attempts).toEqual([
      expect.stringContaining('完整文稿'),
      expect.stringContaining('只核对首页'),
    ]);
    expect(await restarted.command('blockers', {})).toEqual([]);
  },
);

const revision = { prompt: '修改要求', answer: '保留中文标题，删除附录。\n请附上原始数据📎' };
const revisions = [{ prompt: '格式', answer: 'PDF' }, revision, { prompt: '署名', answer: '李' }];

it.each([
  { bytes: 16_000, questions: [revision] },
  { bytes: 16_001, questions: [revision] },
  { bytes: 16_000, questions: revisions },
  // The first two answers alone exceed the limit by one byte. The last fits without the second.
  { bytes: 16_001 + Buffer.byteLength('\n署名：李'), questions: revisions },
])(
  'dispatches saved answers atomically at $bytes UTF-8 bytes (count $questions.length)',
  async ({ bytes, questions }) => {
    const { command, open, ledger, directory, endpoint, codex, other } = await fixture();
    const title = '修订报告';
    const { id } = await command('create', { title, executor: 'codex' });
    for (const { prompt, answer } of questions) {
      const question = await command('ask', { item_id: id, prompt });
      await command('answer', { item_id: id, id: question.id, action: 'answer', answer });
    }
    const saved = (await ledger().read(endpoint)).items[0].questions;
    expect(saved).toMatchObject(questions.map((q) => ({ ...q, status: 'answered' })));
    const answers = questions.map((q) => `\n${q.prompt}：${q.answer}`).join('');
    // Each launch gets a fresh UUID of the same byte length.
    const sample = await planDeliveryDirectory(path.join(directory, 'work-projects'), endpoint, id);
    const fixed = title + '\n' + answers + sample.prompt;
    let instruction = 'x'.repeat(bytes - Buffer.byteLength(fixed));
    const dispatch = () =>
      open().network.handle(
        new Request(`beings://desktop/api/work/items/${id}/runs`, {
          method: 'POST',
          headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scene_id: 'scene',
            request_id: 'revision',
            instruction,
            fallback_executor: 'agv',
          }),
        }),
      );
    let response = await dispatch();
    let item = (await ledger().read(endpoint)).items[0];
    expect(item.questions).toEqual(saved);
    expect(other.start).not.toHaveBeenCalled();
    const excess = bytes - 16_000;
    if (excess > 0) {
      expect(response.status).toBe(400);
      const { error } = await response.json();
      expect(error).toContain('16000');
      expect(error).toContain('任务描述');
      expect(error).toContain(`至少缩短 ${excess} 个 UTF-8 字节`);
      expect(codex.start).not.toHaveBeenCalled();
      expect(item.runIds).toEqual([]);
      expect(item.launches?.at(-1)?.status).toBe('failed');
      expect(await readdir(path.join(directory, 'work-projects'))).not.toContain('outputs');
      instruction = instruction.slice(0, -excess);
      response = await dispatch();
      item = (await ledger().read(endpoint)).items[0];
      expect(item.questions).toEqual(saved);
    }
    expect(response.status).toBe(201);
    const replay = await dispatch();
    expect(replay.status).toBe(200);
    expect((await replay.json()).task_id).toBe((await response.json()).task_id);
    expect(codex.start).toHaveBeenCalledTimes(1);
    const received = codex.start.mock.calls[0][1];
    expect(Buffer.byteLength(received)).toBe(16_000);
    expect(received).toBe(
      title +
        '\n' +
        instruction +
        answers +
        workOutputDirectoryPrompt(item.activeRun!.deliveryDirectory!),
    );
  },
);

it('includes answers saved during executor discovery and refuses late changes to a frozen dispatch', async () => {
  const { command, codex, network, endpoint, ledger } = await fixture();
  const { id } = await command('create', { title: '修订', executor: 'codex' });
  const first = await command('ask', { item_id: id, prompt: '颜色？' });
  const second = await command('ask', { item_id: id, prompt: '字体？' });
  const answer = (question: string, text: string) =>
    network.handle(
      new Request(`beings://desktop/api/work/items/${id}/questions`, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: question, action: 'answer', answer: text }),
      }),
    );
  const change = 'CHANGE-37 改蓝，取消红版。';
  codex.status.mockImplementationOnce(async () => {
    expect((await answer(first.id, change)).status).toBe(200);
    expect(codex.start).not.toHaveBeenCalled();
    return codex.status();
  });
  codex.start.mockImplementationOnce(async () => {
    expect((await answer(first.id, change)).status).toBe(200);
    expect((await answer(second.id, '宋体')).status).toBe(409);
    return 'original';
  });
  const run = { item_id: id, executor: 'codex', request_id: 'revision' };
  await command('run', run);
  await command('run', run);
  expect(codex.start).toHaveBeenCalledTimes(1);
  expect(codex.start.mock.calls[0][1].split('颜色？：' + change)).toHaveLength(2);
  expect((await ledger().read(endpoint)).items[0].questions).toMatchObject([
    { status: 'answered', answer: change },
    { status: 'open' },
  ]);
  expect((await answer(second.id, '宋体')).status).toBe(200);
});

it('looks up the item name for approval without treating the item as an executor session', async () => {
  const { command, network, endpoint } = await fixture();
  const { id } = await command('create', { title: 'Release notes' });
  expect(await network.approvalContext(endpoint, id)).toEqual({ taskTitle: 'Release notes' });
  const { preview } = await describeWorkChange('note', { item_id: id, value: 'Ready for review' }, endpoint, network.approvalData.bind(network));
  expect(preview).toContain('Release notes');
  expect(preview).toContain('Ready for review');
  expect(preview).not.toContain(id);
});

it('reports the same starting receipt during preflight, then dispatches once across retries and reopen', async () => {
  const { command, codex, open, ledger, endpoint } = await fixture();
  const { id } = await command('create', { title: 'Plan', executor: 'codex' });
  const input = { item_id: id, executor: 'codex', request_id: 'run-once' };
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    codex.status.mockImplementationOnce(async () => {
      resolve();
      await gate;
      return codex.status();
    });
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const run = command('run', input);
  const concurrent = command('run', input);
  const joined = Promise.all([run, concurrent]);
  try {
    await entered;
    await vi.advanceTimersByTimeAsync(6001);
    const expected = { status: 'starting', request_id: input.request_id, work_id: id };
    const receipts = await joined;
    expect(receipts).toMatchObject([expected, expected]);
    const lookup = receipts[0].suggested_call;
    expect(lookup).toEqual({
      operation: 'run.status',
      input: { item_id: id, request_id: input.request_id },
    });
    expect(await command('status', lookup.input)).toMatchObject(expected);
    expect(await command('status', { ...lookup.input, request_id: 'unknown' })).toMatchObject({
      status: 'not_started',
    });
    expect(await command('status', id)).toMatchObject(expected);
    expect(await command('run', input)).toMatchObject(expected);
    expect(codex.start).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    resume();
    await vi.waitFor(async () =>
      expect(await command('status', id)).toMatchObject({ status: 'started' }),
    );
  }
  expect(await open().command('run', input)).toMatchObject({
    status: 'started',
    task_id: 'agent_codex_original',
  });
  expect((await ledger().read(endpoint)).items[0].runIds).toEqual(['agent_codex_original']);
  expect(codex.start).toHaveBeenCalledTimes(1);
});

it('starts a registered project task and a standalone native session without catalog scans', async () => {
  const { network, command, codex, other, directory, endpoint } = await fixture();
  const project = await network.handle(
    new Request('beings://desktop/api/subagent/projects', {
      method: 'POST',
      headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory }),
    }),
  );
  expect(project.ok).toBe(true);
  const modelSelection = { model: 'test' };
  const { id } = await command('create', {
    title: 'Start',
    executor: 'codex',
    modelSelection,
    projectId: (await project.json()).id,
  });
  expect(await command('run', { item_id: id })).toMatchObject({ task_id: 'agent_codex_original' });
  codex.start.mockResolvedValueOnce('adhoc');
  expect(await command('start', { executor: 'codex', brief: 'New', modelSelection })).toMatchObject(
    { task_id: 'agent_codex_adhoc' },
  );
  expect(codex.start.mock.calls[0][0]).toBe(directory);
  expect(codex.list).not.toHaveBeenCalled();
  expect(other.status).not.toHaveBeenCalled();
  expect(network.readTasks).not.toHaveBeenCalled();
});

it('preserves automatic executor order without loading session catalogs', async () => {
  const { command, codex, other } = await fixture();
  const { id } = await command('create', { title: 'Automatic' });
  expect(await command('run', { item_id: id })).toMatchObject({ task_id: 'agent_codex_original' });
  expect(codex.list).not.toHaveBeenCalled();
  expect(other.list).not.toHaveBeenCalled();
});

it.each(['offline', 'missing', 'unknown', 'running'])(
  'blocks a new launch when the previous native run is %s',
  async (state) => {
    const { command, open, ledger, endpoint, codex, other } = await fixture();
    const { id } = await command('create', { title: 'Prior', executor: 'codex' });
    await ledger().update(endpoint, (data) => {
      data.items[0].runIds.push('agent_codex_prior');
    });
    if (state === 'offline') codex.list.mockRejectedValueOnce(new Error('offline'));
    if (state === 'unknown' || state === 'running')
      codex.list.mockResolvedValueOnce({
        projects: [],
        tasks: [
          {
            id: 'agent_codex_prior',
            sceneId: 'scene',
            executor: 'codex',
            nativeId: 'prior',
            status: state,
            createdAt: 1,
          },
        ],
      });
    await expect(open().command('run', { item_id: id, request_id: 'next' })).rejects.toThrow();
    expect(codex.start).not.toHaveBeenCalled();
    expect(other.status).not.toHaveBeenCalled();
  },
);

it('keeps explicit execution permissions and fallback validation on the scoped path', async () => {
  const { command, network, codex } = await fixture();
  const { id } = await command('create', { title: 'Check', executor: 'codex' });
  await expect(
    command('run', { item_id: id, executor: 'codex', fallback_executor: 'missing' }),
  ).rejects.toThrow();
  await network.bridge!.setExecutionEnabled('codex', false);
  await expect(
    command('run', { item_id: id, executor: 'codex', request_id: 'disabled' }),
  ).rejects.toThrow();
  expect(codex.start).not.toHaveBeenCalled();
});
