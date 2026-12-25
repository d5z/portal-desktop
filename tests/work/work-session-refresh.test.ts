import { afterEach, expect, it, vi } from 'vitest';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { JsonRpcError, JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const session: SceneTask = {
  id: 'agent_codex_one',
  nativeId: 'one',
  executor: 'codex',
  sceneId: 'room',
  status: 'done',
  createdAt: 1,
  latestTurnId: 'agent_codex_one:latest',
};

function snapshot(tasks = [session]) {
  return {
    endpoint: 'first',
    projects: [],
    tasks,
    importedTaskIds: [session.id],
    agents: [{ id: 'codex', name: 'Codex', available: !!tasks.length }],
  };
}

function detail(output: string, id = session.latestTurnId!) {
  return Response.json({
    taskId: session.id,
    steps: [],
    turns: [{ task: { ...session, id }, steps: [{ kind: 'message', at: 1, output }] }],
  });
}

function setup() {
  const work = new WorkModel();
  work.configure('first');
  work.snapshot = snapshot();
  work.selectedId = session.id;
  return work;
}

it('keeps the visible transcript while reopening a native session whose summary did not change', async () => {
  const work = setup();
  const reads = vi
    .fn()
    .mockResolvedValueOnce(detail('cached'))
    .mockResolvedValueOnce(detail('new'));
  vi.stubGlobal('fetch', reads);
  await work.loadDetails();
  work.select('');
  work.select(session.id);
  expect(work.conversation[0].steps[0].output).toBe('cached');
  await work.loadDetails();
  expect(work.conversation[0].steps[0].output).toBe('new');
  expect(reads).toHaveBeenCalledTimes(2);
});

it('joins an in-flight forced read when the same conversation is selected again', async () => {
  const work = setup();
  const pending: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => pending.push(resolve)));
  const stale = work.loadDetails();
  const force = work.loadDetails(true);
  work.select('');
  work.select(session.id);
  const current = work.loadDetails();
  expect(pending).toHaveLength(2);
  pending[1](detail('new'));
  await force;
  pending[0](detail('obsolete'));
  await Promise.all([current, stale]);
  expect(work.conversation[0].steps[0].output).toBe('new');
});

it('refreshes an ACP transcript from its native journal and keeps it after a replay failure', async () => {
  const work = setup();
  const task = {
    ...session,
    id: 'agent_agv_one',
    executor: 'agv',
    latestTurnId: undefined,
    nativeOpen: { target: 'history' as const, label: 'Native history' },
  };
  work.snapshot = snapshot([task]);
  work.selectedId = task.id;
  const history = {
    taskId: task.id,
    steps: [],
    turns: [
      {
        task: { ...task, id: task.id + ':history-1' },
        steps: [{ kind: 'message', at: 1, output: 'native' }],
      },
    ],
  };
  const reads = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ openInWork: true, detail: history }))
    .mockResolvedValueOnce(Response.json({ openInWork: true }));
  vi.stubGlobal('fetch', reads);
  await work.loadDetails(true);
  expect(String(reads.mock.calls[0][0])).toContain('/work/sessions/agent_agv_one/open');
  expect(work.conversation[0].steps[0].output).toBe('native');
  await expect(work.loadDetails(true)).rejects.toThrow();
  await work.loadDetails(false, true);
  expect(work.conversation[0].steps[0].output).toBe('native');
  expect(reads).toHaveBeenCalledTimes(2);
});

it('retries a successful but incomplete terminal read until the indicated turn arrives', async () => {
  const work = setup();
  const reads = vi
    .fn()
    .mockResolvedValueOnce(detail('earlier', 'agent_codex_one:old'))
    .mockResolvedValueOnce(detail('finished'));
  vi.stubGlobal('fetch', (url: string) =>
    url.endsWith('/tasks') ? Response.json(snapshot()) : reads(),
  );
  await work.loadDetails();
  await work.refresh();
  expect(work.conversation[0].steps[0].output).toBe('finished');
  await work.refresh();
  expect(reads).toHaveBeenCalledTimes(2);
});

it('recovers after forced revalidation fails without losing the displayed transcript', async () => {
  const work = setup();
  const reads = vi
    .fn()
    .mockResolvedValueOnce(detail('old'))
    .mockResolvedValueOnce(new Response('offline', { status: 503 }))
    .mockResolvedValueOnce(detail('new'));
  vi.stubGlobal('fetch', (url: string) =>
    url.endsWith('/tasks') ? Response.json(snapshot()) : reads(),
  );
  await work.loadDetails();
  await expect(work.refresh({ session: true })).rejects.toThrow('503');
  expect(work.conversation[0].steps[0].output).toBe('old');
  await work.refresh();
  expect(work.conversation[0].steps[0].output).toBe('new');
});

it('discards native history and import replies from a previous visit to the same Being', async () => {
  const work = setup();
  const pending: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => pending.push(resolve)));
  const opening = work.openNativeSession(session.id);
  const imports = work.openImports();
  work.configure('second');
  work.configure('first');
  work.snapshot = snapshot();
  work.selectedId = session.id;
  const current = work.openImports();
  pending[0](Response.json({ openInWork: true, detail: await detail('old').json() }));
  pending[1](Response.json({ taskIds: [session.id] }));
  await Promise.all([opening, imports]);
  expect(work.importLoading).toBe(true);
  expect(work.importCatalog).toBeUndefined();
  expect(work.details).toEqual([]);
  pending[2](Response.json({ taskIds: [] }));
  await current;
  expect(work.importCatalog?.taskIds).toEqual([]);
});

it('publishes a slow list even while new scene activity is arriving and coalesces the follow-up', async () => {
  const work = setup();
  work.select('');
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  const pending: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => pending.push(resolve)));
  let invalidate!: () => void;
  const dispose = work.watch({
    onSceneTasks: (notify) => {
      invalidate = () => notify(snapshot());
      return () => {};
    },
  });
  const initial = work.refresh();
  invalidate();
  await vi.advanceTimersByTimeAsync(60);
  invalidate();
  expect(pending).toHaveLength(1);
  pending[0](Response.json(snapshot([])));
  await initial;
  await vi.advanceTimersByTimeAsync(100);
  expect(work.snapshot?.tasks).toEqual([]);
  expect(pending).toHaveLength(2);
  pending[1](Response.json(snapshot()));
  await work.refresh();
  expect(work.snapshot?.tasks).toEqual([session]);
  dispose();
});

it('keeps the last imported conversation read-only during an outage and rereads it on recovery', async () => {
  const work = setup();
  let current = snapshot();
  const reads = vi
    .fn()
    .mockResolvedValueOnce(detail('cached'))
    .mockResolvedValueOnce(detail('updated'));
  vi.stubGlobal('fetch', (url: string) =>
    url.endsWith('/tasks') ? Response.json(current) : reads(),
  );
  await work.loadDetails();
  work.drafts[session.id] = 'unsent';
  current = snapshot([]);
  await work.refresh();
  await work.refresh();
  expect(work.selected?.tasks[0].status).toBe('unknown');
  expect(work.ready).toBe(false);
  expect(work.conversation[0].steps[0].output).toBe('cached');
  expect(reads).toHaveBeenCalledTimes(1);
  current = snapshot();
  await work.refresh();
  expect(work.ready).toBe(true);
  expect(work.conversation[0].steps[0].output).toBe('updated');
  expect(work.drafts[session.id]).toBe('unsent');
  current = { ...snapshot([]), importedTaskIds: [] };
  await work.refresh();
  expect(work.selected).toBeUndefined();
  expect(work.details).toEqual([]);
});

it('updates an unchanged imported selection when the user syncs, and coalesces focus with visibility recovery', async () => {
  const work = setup();
  const reads = vi
    .fn()
    .mockResolvedValueOnce(detail('cached'))
    .mockResolvedValueOnce(detail('synced'))
    .mockResolvedValueOnce(detail('refocused'));
  vi.stubGlobal('fetch', (url: string) => {
    if (url.endsWith('/tasks')) return Response.json(snapshot());
    if (url.endsWith('/imports')) return Response.json({});
    return reads();
  });
  await work.loadDetails();
  const selection = { projectIds: [], taskIds: [session.id] };
  work.importCatalog = { ...selection, tasks: [], projects: [], agents: [] };
  await work.saveImports(selection);
  expect(work.conversation[0].steps[0].output).toBe('synced');
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  const dispose = work.watch({ onSceneTasks: () => () => {} });
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(100);
  expect(work.conversation[0].steps[0].output).toBe('refocused');
  dispose();
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(100);
  expect(reads).toHaveBeenCalledTimes(3);
});

it('keeps independent Codex sessions visible when a turn lookup fails and supports legacy history reads', async () => {
  const adapter = new CodexAdapter([process.execPath]);
  const threads = ['good', 'delayed', 'legacy'].map((id) => ({
    id,
    cwd: '/test',
    createdAt: 1,
    updatedAt: 2,
    status: { type: 'idle' },
  }));
  const turn = { id: 'first', status: 'completed', startedAt: 1, completedAt: 2, items: [] };
  let online = false;
  vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(() => {});
  vi.spyOn(JsonRpcProcess.prototype, 'openSocket').mockRejectedValue(new Error('fixture'));
  vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async (method, params) => {
    const { threadId, includeTurns } = params as { threadId?: string; includeTurns?: boolean };
    if (method === 'project/list') return { data: [] } as never;
    if (method === 'thread/list') return { data: threads } as never;
    if (method === 'thread/turns/list') {
      if (threadId === 'legacy')
        throw new JsonRpcError({ code: -32601, message: 'Method not found' });
      if (threadId === 'delayed' && !online) throw new Error('history unavailable');
      return { data: [turn] } as never;
    }
    if (method === 'thread/read')
      return {
        thread: {
          ...threads.find((row) => row.id === threadId),
          turns: includeTurns ? [turn] : [],
        },
      } as never;
    return {} as never;
  });
  const list = async () => (await adapter.list(new Set(threads.map((row) => row.id)))).tasks;
  try {
    expect((await list()).map((task) => task.status)).toEqual(['done', 'unknown', 'done']);
    expect(await adapter.selectedTasks(new Set(['delayed']))).toEqual([]);
    expect((await adapter.read('legacy')).turns?.[0].task.status).toBe('done');
    online = true;
    expect((await list()).map((task) => task.status)).toEqual(['done', 'done', 'done']);
    // A rapid external turn need not change the thread's second-resolution timestamp.
    turn.id = 'second';
    const latest = (await adapter.read('good')).turns?.at(-1)?.task.id;
    expect((await list())[0].latestTurnId).toBe(latest);
  } finally {
    adapter.close();
  }
});
