import { expect, it, onTestFinished, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { DeepSeekAdapter } from '../../desktop/main/agent-bridge/deepseek';
import { WorkNetwork } from '../../desktop/main/work/network';
import { WorkItems } from '../../desktop/main/work/items';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { workExecutors } from '../../desktop/shared/work/transport';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'turn-target-'));
  const endpoint = 'fixture';
  const task: SceneTask = {
    id: 'agent_deepseek_s',
    executor: 'deepseek',
    nativeId: 's',
    status: 'running',
    sceneId: 'scene',
    createdAt: 1,
  };
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ endpoint, directory }),
  );
  const agent = new DeepSeekAdapter(directory);
  agent.permissionMode = () => 'full-access';
  agent.list = async () => ({ projects: [], tasks: [task] });
  network.bridge = new AgentBridge([agent]);
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks: [] });
  onTestFinished(async () => {
    vi.unstubAllGlobals();
    network.bridge!.close();
    await rm(directory, { recursive: true, force: true });
  });
  await mkdir(path.join(directory, 'town-bridge'));
  await writeFile(path.join(directory, 'town-bridge/host.json'), '{}');
  await new WorkItems(path.join(directory, 'work-projects', 'items')).rememberNative(
    endpoint,
    task.id,
  );
  const post = (action: string, body: object) =>
    network.handle(
      new Request('beings://desktop/api/subagent/tasks/' + task.id + '/' + action, {
        method: 'POST',
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  return { network, agent, task, post, endpoint };
}

it.each(['latest', 'older'])(
  'rejects stale DeepSeek steer while a %s history page is in flight',
  async (timing) => {
    const { agent, network, task, endpoint } = await fixture();
    const work = new WorkModel();
    work.configure(endpoint);
    work.snapshot = await network.snapshot();
    const descriptor = work.snapshot.agents!.find((row) => row.id === agent.id)!;
    expect(descriptor.capabilities).toMatchObject({
      attachments: 'file',
      steer: false,
      steerAttachments: false,
      retry: false,
    });
    // A stale UI can still submit. Simulate an independent history read that returns A
    // even though Harness has advanced to B before the page reaches the caller.
    descriptor.capabilities = { steer: true };
    const shown = task.id + ':101';
    const message = 'Only A / 仅限 A';
    work.selectedId = task.id;
    work.details = [
      { taskId: task.id, steps: [], turns: [{ task: { ...task, id: shown }, steps: [] }] },
    ];
    work.runs.editDraft(task.id, message, shown);
    let current = 101;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const methods: string[] = [];
    const received: unknown[] = [];
    vi.spyOn(agent, 'call').mockImplementation(async (method, request) => {
      methods.push(method);
      if (method !== 'session/page') {
        received.push({ method, request, current });
        throw Error('unexpected write');
      }
      const older = !!(request as { beforeSeq?: number }).beforeSeq;
      const seq = older ? 1 : current;
      if ((older ? 'older' : 'latest') === timing) {
        current = 104;
        await hold;
      }
      return {
        records: [{ event: { type: 'turn/start', seq, time: seq, data: {} } }],
        hasMore: timing === 'older' && !older,
        cursor: 102,
      };
    });
    const pending = agent.read('s');
    await vi.waitFor(() => expect(current).toBe(104));
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const response = await network.handle(new Request(url, init));
      posts.push([
        url,
        JSON.parse(String(init.body)),
        response.status,
        (await response.clone().json()).code,
      ]);
      return response;
    });
    try {
      await expect(work.send()).rejects.toThrow('409');
      expect(posts).toEqual([
        [
          'beings://desktop/api/subagent/tasks/' + task.id + '/steer',
          { message, expected_turn_id: shown },
          409,
          'work_turn_unsupported',
        ],
      ]);
      expect(work.drafts[task.id]).toBe(message);
      expect(work.submissionIssue?.retry).toBeUndefined();
      expect(received).toEqual([]);
      expect(methods).toEqual(Array(timing === 'older' ? 2 : 1).fill('session/page'));
    } finally {
      release();
      expect((await pending).turns?.at(-1)?.task.id).toBe(shown);
    }
  },
);

it('blocks unsupported bound requests before reading history, picking files or forwarding uploads', async () => {
  const { agent, network, task, post, endpoint } = await fixture();
  const target = task.id + ':101';
  const message = 'Only A';
  const picker = (network.chooseFiles = vi.fn(async () => [new File(['A'], 'source.txt')]));
  const requests = vi.spyOn(agent, 'call');
  const upstream = vi.fn(async () => new Response(null, { status: 500 }));
  vi.stubGlobal('fetch', upstream);
  await expect(
    network.context(
      'steer-with-files ' +
        JSON.stringify({
          task_id: task.id,
          expected_turn_id: target,
          message,
        }),
      undefined,
      'scene',
    ),
  ).rejects.toMatchObject({ status: 409 });
  expect(picker).not.toHaveBeenCalled();
  const local: string[] = [];
  const harness = workExecutors(endpoint, 'scene', async (url, init) => {
    const request = new Request(url, init);
    local.push(new URL(request.url).pathname);
    expect(request.headers.get('X-Work-Turn-Id')).toBe(encodeURIComponent(target));
    return network.native(request);
  }).deepseek;
  await expect(
    harness.steer('s', message, [new File(['A'], 'source.txt')], target),
  ).rejects.toThrow('409');
  expect(local).toEqual(['/api/session/uploadFileBinary']);
  task.status = 'failed';
  const misplaced = await post('messages', { message, expected_turn_id: target });
  expect(misplaced.status).toBe(400);
  for (const action of ['messages', 'retry']) {
    const response = await post(action, { message, input_turn_id: target });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'work_turn_unsupported' });
  }
  const nativePrompt = (mode: string, content: unknown[]) =>
    network.native(
      new Request('beings://deepseek/api/session/prompt', {
        method: 'POST',
        headers: { 'X-Being-Endpoint': endpoint },
        body: JSON.stringify({
          type: 'client-request',
          method: 'session/prompt',
          payload: { args: { request: { sessionId: 's', requestId: 'old', mode, content } } },
        }),
      }),
    );
  expect((await nativePrompt('queue', [])).status).toBe(409);
  expect((await nativePrompt('steer', [{ type: 'text', text: message }])).status).toBe(409);
  expect((await nativePrompt('unknown', [{ type: 'text', text: message }])).status).toBe(400);
  expect(requests).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});
