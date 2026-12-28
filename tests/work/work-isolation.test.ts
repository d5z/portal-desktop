import { afterEach, expect, it, vi } from 'vitest';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { resultPage } from '../../desktop/main/work/queries/results';

afterEach(() => vi.unstubAllGlobals());

it('keeps unsent text, attachments and model together for each project and agent', () => {
  const work = new WorkModel();
  work.configure('first');
  const project = { id: 'project', name: 'Project', directory: '/project', createdAt: 1 };
  work.snapshot = {
    endpoint: 'first',
    projects: [project, { ...project, id: 'planned', goalId: 'goal_one' }],
    tasks: [],
    agents: ['internal', 'codex'].map(id => ({
      id, name: id, available: true, capabilities: { attachments: 'file', models: true },
    })),
  };
  const file = new File(['note'], 'note.txt');
  const model = { provider: 'profile', model: 'draft-model' };
  work.startNew(project.id, 'codex');
  work.newDraft = 'Review the note';
  work.runs.addDraftAttachments([file]);
  work.runs.selectSessionModel(model);
  work.startNew(project.id, 'internal');
  expect(work.newDraft).toBe('');
  expect(work.runs.draftAttachments).toHaveLength(0);
  expect(work.runs.sessionModel).toBeUndefined();
  work.startNew('planned', 'codex');
  expect(work.newProjectId).toBe('planned');
  expect(work.newDraft).toBe('');
  expect(work.runs.draftAttachments).toHaveLength(0);
  expect(work.runs.sessionModel).toBeUndefined();
  work.selectDraftProject(project.id);
  work.openProjectPanel('sessions');
  work.startNew('', 'internal');
  work.back();
  work.back();
  expect(work.creating).toBe(true);
  expect(work.executor).toBe('codex');
  expect(work.newDraft).toBe('Review the note');
  expect(work.runs.draftAttachments).toEqual([file]);
  expect(work.runs.sessionModel).toEqual(model);
  work.configure('second');
  expect(work.runs.hasNewDraft(project.id, 'codex')).toBe(false);
});

it.each([200, 409])(
  'ignores executor connection feedback from the previous Being (%i)',
  async (status) => {
    const request = vi.fn(async () => Response.json({ error: 'previous connection' }, { status }));
    vi.stubGlobal('fetch', request);
    const work = new WorkModel();
    work.configure('first');
    work.connectionNotice = 'earlier connection';
    const pending = work.connectAgent('codex');
    work.configure('second');
    await pending;
    expect(request).toHaveBeenCalledTimes(1);
    expect(work.connectionNotice).toBe('');
    expect(work.error).toBe('');
  },
);

it('shares a pending result page and discards the previous Being’s filters and response', async () => {
  const request = vi.fn(async () =>
    Response.json({ entries: [{ id: 'previous' }], next: '', unread: 0 }),
  );
  vi.stubGlobal('fetch', request);
  const work = new WorkModel();
  work.configure('first');
  work.snapshot = {
    endpoint: 'first',
    tasks: [],
    results: { entries: [], next: 'next+page', unread: 0 },
  };
  work.results.setFilters({ extension: 'txt' });
  work.results.setFilters({ extension: 'pdf' }, 'project');
  expect(work.results.getFilters().extension).toBe('txt');
  expect(work.results.getFilters('project').extension).toBe('pdf');
  const pending = work.results.loadEarlier();
  expect(work.results.loadEarlier()).toBe(pending);
  work.configure('second');
  await pending;
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    'beings://desktop/api/work/results?before=next%2Bpage',
    expect.objectContaining({
      headers: { 'X-Being-Endpoint': 'first' },
    }),
  );
  expect(work.results.entries).toEqual([]);
  expect(work.results.getFilters().extension).toBe('');
  expect(work.results.getFilters('project').extension).toBe('');
});

it('restores a saved task draft only for its original Being and goal', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  const work = new WorkModel();
  work.configure('first');
  work.items.createItem({ goalIds: ['goal_a'] });
  work.itemEditor!.fields.title = 'First goal';
  work.items.keepItemDraft();

  work.configure('second');
  work.items.createItem({ goalIds: ['goal_a'] });
  expect(work.itemEditor?.fields.title).toBe('');
  work.configure('first');
  work.items.createItem({ goalIds: ['goal_b'] });
  expect(work.itemEditor?.fields.title).toBe('');
  work.items.createItem({ goalIds: ['goal_a'] });
  expect(work.itemEditor?.fields.title).toBe('First goal');
});

it('keeps results displaced from the first page during and after a history load', async () => {
  const work = new WorkModel();
  work.configure('first');
  const result = (at: number) => ({
    id: 'result-' + at,
    taskId: 'sub_one',
    sceneId: 'main',
    at,
    title: 'Report',
    executor: 'internal',
    status: 'done' as const,
    summary: String(at),
  });
  const ledger = Array.from({ length: 51 }, (_, i) => result(i));
  const snapshot = () => ({ endpoint: 'first', tasks: [], results: resultPage(ledger) });
  work.snapshot = snapshot();
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/results')) {
      await waiting;
      return Response.json(resultPage(ledger, url.searchParams.get('before')));
    }
    return Response.json(snapshot());
  });
  const pending = work.results.loadEarlier();
  ledger.push(result(51));
  await work.refresh();
  release();
  await pending;
  ledger.push(result(52));
  await work.refresh();
  expect(work.results.cursor).toBe('');
  expect(work.results.entries.map((entry) => entry.id).sort()).toEqual(
    ledger.map((row) => row.id).sort(),
  );
});

it('keeps the active conversation when a different session finishes starting', async () => {
  const work = new WorkModel();
  work.configure('first');
  const task = { id: 'sub_existing', sceneId: 'main', status: 'done' as const, createdAt: 1 };
  const snapshot = { endpoint: 'first', tasks: [task], subagentReady: true };
  work.snapshot = snapshot;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'POST') return Response.json({ task_id: 'sub_new' });
      return Response.json(
        url.endsWith('/sub_existing') ? { taskId: task.id, steps: [] } : snapshot,
      );
    }),
  );
  work.startNew();
  work.newDraft = 'Run independently';
  const pending = work.createTask('main', async () => '/project');
  work.select(task.id);
  await pending;
  expect(work.selectedId).toBe(task.id);
  expect(work.selected?.id).toBe(task.id);
  expect(work.newDraft).toBe('');
  expect(work.sending).toBe(false);
});

it('keeps the original retry target when only the transcript identifies the native turn', async () => {
  const work = new WorkModel();
  work.configure('first');
  const task = {
    id: 'agent_deepseek_session',
    executor: 'deepseek',
    sceneId: 'main',
    status: 'failed' as const,
    createdAt: 1,
  };
  work.snapshot = { endpoint: 'first', tasks: [task] };
  work.selectedId = task.id;
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ error: 'denied' }, { status: 403 }),
  );
  vi.stubGlobal('fetch', request);
  await expect(work.retry(task, 'main')).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  const turn = (id: string) => ({ task: { ...task, id: task.id + ':' + id }, steps: [] });
  work.details = [{ taskId: task.id, turns: [turn('1')], steps: [] }];
  await expect(work.retry(task, 'main')).rejects.toThrow('403');
  expect(JSON.parse(String(request.mock.calls[0][1].body))).toEqual({
    input_turn_id: task.id + ':1',
  });
  const retry = work.submissionIssue!.retry!;
  work.details = [{ taskId: task.id, turns: [turn('1'), turn('2')], steps: [] }];
  await expect(retry()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(['createTask', 'send', 'retry'])(
  'isolates %s receipts and failures across visits to the same Being',
  async (operation) => {
    for (const status of [200, 409]) {
      const work = new WorkModel();
      const project = { id: 'p', name: 'P', directory: '/project', createdAt: 1 };
      const task = { id: 'sub_existing', sceneId: 'main', status: 'done' as const, createdAt: 1 };
      const snapshot = {
        endpoint: 'first',
        tasks: [task],
        projects: [project],
        subagentReady: true,
      };
      const pending: ((response: Response) => void)[] = [];
      const request = vi.fn(async (url: string, init: RequestInit) => {
        if (init.method === 'POST')
          return new Promise<Response>((resolve) => pending.push(resolve));
        return Response.json(
          url.endsWith('/sub_existing') ? { taskId: task.id, steps: [] } : snapshot,
        );
      });
      vi.stubGlobal('fetch', request);
      const submit = () => {
        work.configure('first');
        work.snapshot = snapshot;
        if (operation === 'createTask') {
          work.startNew(project.id);
          work.newDraft = 'Same message';
          return work.createTask('main');
        }
        work.selectedId = task.id;
        work.drafts[task.id] = 'Same message';
        return operation === 'send' ? work.send() : work.retry(task, 'main');
      };
      const old = submit();
      work.configure('second');
      const current = submit();
      expect(pending).toHaveLength(2);
      pending[0](Response.json({ task_id: 'sub_old' }, { status }));
      await old;
      expect(request).toHaveBeenCalledTimes(2);
      expect(work.sending).toBe(true);
      expect(work.creating).toBe(operation === 'createTask');
      expect(work.selectedId).toBe(operation === 'createTask' ? '' : task.id);
      expect(work.newDraft || work.drafts[task.id]).toBe('Same message');
      expect(work.submissionIssue).toBeUndefined();
      pending[1](Response.json({ task_id: 'sub_new' }));
      await current;
      expect(work.sending).toBe(false);
      if (operation === 'createTask') expect(work.selectedId).toBe('sub_new');
      if (operation === 'send') expect(work.drafts[task.id]).toBe('');
    }
  },
);
