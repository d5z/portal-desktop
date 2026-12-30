import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, onTestFinished } from 'vitest';
import { WorkNetwork } from '../../desktop/main/work/network';
import type {
  SceneTask,
  SubagentStep,
  SubagentTaskDetail,
} from '../../desktop/shared/subagent/tasks';
import type { WorkItem } from '../../desktop/shared/work/domain';

// Exercise the real Work ledger, collection, dispatch and archive. Only Portal is a fixture.
export async function createDeliveryFixture({ workReceipts = true, workChecks = false } = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-delivery-')));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  await mkdir(project);
  const endpoint = 'fixture',
    scene = 'scene';
  const ready = { pid: 7, nonce: 'fixture' };
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify(ready));
  await writeFile(
    path.join(root, '.portal-work.json'),
    JSON.stringify({
      ...ready,
      port: 4321,
      token: 'fixture',
      questionCallbacks: true,
      workflowCallbacks: true,
      workReceipts,
      workChecks,
    }),
  );
  const tasks: SceneTask[] = [];
  const portal = { atCapacity: false };
  const details = new Map<string, SubagentTaskDetail>();
  const callbacks: { event_id: string; summary: string }[] = [];
  const checks: { event_id: string; kind: string }[] = [];
  function connect() {
    const network = new WorkNetwork(
      () => 'beings://desktop/',
      () => ({ directory: root, endpoint, pid: ready.pid }),
      async (url, init) => {
        const body = JSON.parse(String(init?.body));
        const parent = /\/api\/subagent\/tasks\/(sub_\d+)\/messages$/.exec(String(url));
        if (String(url).endsWith('/api/subagent/tasks') || parent) {
          if (portal.atCapacity)
            return Response.json(
              { structuredContent: { code: 'subagent_capacity_reached', capacity: 1 } },
              { status: 409 },
            );
          const id = 'sub_' + (tasks.length + 1);
          tasks.push({
            id,
            parentTaskId: parent?.[1],
            sceneId: scene,
            status: 'running',
            createdAt: Date.now(),
            brief: body.brief ?? body.message,
            workdir: body.workdir,
          });
          return Response.json({ task_id: id }, { status: 201 });
        }
        if (String(url).endsWith('/api/work/checks')) {
          checks.push(body);
          return Response.json({ delivered: true });
        }
        expect(String(url)).toMatch(/\/api\/subagent\/results$/);
        callbacks.push(body);
        return Response.json({ delivered: true });
      },
    );
    network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
    network.readDetails = async (_, ids) => ids.flatMap((id) => details.get(id) ?? []);
    network.sceneIds = () => [scene];
    return network;
  }
  let network = connect();
  const request = (resource: string, body?: object, method = body ? 'POST' : 'GET') =>
    network.handle(
      new Request('beings://desktop/api/' + resource, {
        method,
        headers: {
          'X-Being-Endpoint': endpoint,
          'X-Work-Scene': scene,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      }),
    );
  const api = async (resource: string, body?: object, method?: string) => {
    const response = await request(resource, body, method);
    const result = await response.json();
    expect(response.ok, resource + ' ' + response.status + ' ' + JSON.stringify(result)).toBe(true);
    return result;
  };
  const group = await api('subagent/projects', { directory: project });
  const make = async (title: string, fields: object = {}): Promise<WorkItem> =>
    api('work/items', { title, projectId: group.id, executor: 'internal', ...fields });
  const get = async (item: WorkItem): Promise<WorkItem> => api('work/items/' + item.id);
  let launches = 0;
  const run = (item: WorkItem) =>
    api('work/items/' + item.id + '/runs', {
      scene_id: scene,
      executor: 'internal',
      request_id: 'run_' + ++launches,
    });
  const finish = async (text: string | Omit<SubagentStep, 'at'>[], task = tasks.at(-1)!) => {
    task.endedAt = Date.now();
    task.status = 'done';
    details.set(task.id, {
      taskId: task.id,
      steps:
        typeof text === 'string'
          ? [{ kind: 'message', at: task.endedAt, output: text }]
          : text.map((step) => ({ ...step, at: task.endedAt! })),
    });
    await network.collectResults();
  };
  const accept = async (item: WorkItem) => {
    const current = await get(item);
    const delivery = current.executions!.findLast((row) => row.deliveryVersion)!;
    return api('work/items/' + item.id + '/acceptance', {
      resultId: delivery.resultId,
      expectedVersion: current.planHistory?.at(-1)?.version ?? 1,
    });
  };
  return {
    root,
    project,
    scene,
    tasks,
    portal,
    details,
    callbacks,
    checks,
    request,
    api,
    make,
    get,
    run,
    finish,
    ask: (question: string, options: string[] = [], task?: SceneTask) =>
      finish(
        [
          {
            kind: 'tool',
            name: 'ask_question',
            callId: 'ask',
            input: JSON.stringify({ question, options }),
          },
        ],
        task,
      ),
    deny: (task?: SceneTask) => finish([{ kind: 'tool-result', failed: true, denied: true }], task),
    accept,
    get network() {
      return network;
    },
    reopen() {
      network = connect();
      return network;
    },
  };
}
