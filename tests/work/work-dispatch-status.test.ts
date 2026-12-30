import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import type { AgentAdapter } from '../../desktop/main/agent-bridge/types';
import { WorkItems } from '../../desktop/main/work/items';
import { WorkNetwork } from '../../desktop/main/work/network';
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

async function fixture() {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-dispatch-')));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const endpoint = 'test';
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
      () => ({ directory, endpoint }),
    );
    network.bridge = new AgentBridge([codex, other]);
    network.sceneIds = () => ['scene'];
    network.readTasks = vi.fn(async () => ({ endpoint, tasks: [] }));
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
