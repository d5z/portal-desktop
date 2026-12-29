import { afterEach, expect, it, vi } from 'vitest';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';
import type { WorkExecutorCapabilities } from '../../desktop/shared/work/executor';

afterEach(() => vi.unstubAllGlobals());

// Some executors identify turns only in the transcript.
function session(capabilities: WorkExecutorCapabilities, executor = 'deepseek') {
  const work = new WorkModel();
  work.configure('fixture');
  const id = 'agent_' + executor + '_test';
  work.selectedId = id;
  function show(turn: number, status: SceneTask['status'] = 'failed') {
    const task: SceneTask = {
      id,
      executor,
      nativeId: 'test',
      sceneId: 'room',
      status,
      createdAt: 1,
    };
    work.snapshot = {
      endpoint: 'fixture',
      tasks: [task],
      agents: [{ id: executor, name: executor, available: true, capabilities }],
    };
    work.details = [
      { taskId: id, steps: [], turns: [{ task: { ...task, id: id + ':' + turn }, steps: [] }] },
    ];
    return task;
  }
  const writes: unknown[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    writes.push([new URL(url).pathname, JSON.parse(String(init.body))]);
    return new Response('limited', { status: 429 });
  });
  return { work, id, show, writes };
}

it('never substitutes the current failure for a stale retry target', async () => {
  const { work, id, show, writes } = session({});
  const old = show(1);
  const original = work.runs.shownTurnId;
  const current = show(2);
  await expect(work.retry(old, 'room', original)).rejects.toThrow();
  await expect(work.retry(old, 'room')).rejects.toThrow();
  work.resultTurnId = original!;
  await expect(work.retry(current, 'room')).rejects.toThrow();
  work.resultTurnId = '';
  work.details[0].turns![0].task.status = 'done';
  await expect(work.retry(current, 'room')).rejects.toThrow();
  expect(writes).toEqual([]);
  work.details[0].turns![0].task.status = 'failed';
  await expect(work.retry(current, 'room')).rejects.toThrow('429');
  expect(work.submissionIssue?.inputTurnId).toBe(id + ':2');
  expect(writes).toEqual([['/api/subagent/tasks/' + id + '/retry', { input_turn_id: id + ':2' }]]);
});

it.each(['failed', 'queued', 'running'] as const)(
  'does not retry or stop a %s Portal continuation from a previous failure notification',
  async (status) => {
    const work = new WorkModel();
    work.configure('fixture');
    const first: SceneTask = { id: 'sub_first', sceneId: 'room', status: 'failed', createdAt: 1 };
    const next = { ...first, id: 'sub_next', parentTaskId: first.id, status, createdAt: 2 };
    work.snapshot = { endpoint: 'fixture', tasks: [first, next], subagentReady: true };
    work.selectedId = first.id;
    work.resultTurnId = first.id;
    const writes: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      writes.push(new URL(url).pathname);
      return new Response('limited', { status: 429 });
    });
    const act = () =>
      status === 'failed'
        ? work.retry(next, 'room', work.runs.shownTurnId)
        : work.stopSessionRun(work.sessionRunTarget!);
    await expect(act()).rejects.toThrow();
    expect(writes).toEqual([]);
    expect(work.runs.statusUnconfirmed).toBe(true);

    work.resultTurnId = '';
    await expect(act()).rejects.toThrow('429');
    expect(writes).toEqual([
      '/api/subagent/tasks/sub_next/' + (status === 'failed' ? 'retry' : 'cancel'),
    ]);
  },
);

it('keeps the draft and never replays rejected work after losing retry support', async () => {
  const capabilities = { steer: false, retry: true };
  const { work, id, show, writes } = session(capabilities);
  show(1, 'running');
  const draft = 'Keep this draft';
  work.runs.editDraft(id, draft, work.runs.shownTurnId);
  await work.send();
  expect(writes).toEqual([]);
  const failed = show(1);
  await expect(work.retry(failed, 'room')).rejects.toThrow('429');
  const issue = work.submissionIssue!;
  expect(issue.canRetry!()).toBe(true);
  capabilities.retry = false;
  expect(issue.canRetry!()).toBe(false);
  await expect(issue.retry!()).rejects.toThrow();
  await expect(work.retry(failed, 'room')).rejects.toThrow();
  expect(writes).toEqual([['/api/subagent/tasks/' + id + '/retry', { input_turn_id: id + ':1' }]]);
  expect(work.drafts[id]).toBe(draft);
});

it('keeps a new message available on an imported Gemini history without a retry target', async () => {
  const { work, id, show, writes } = session({ steer: false }, 'gemini');
  const imported = show(1);
  imported.supportsTurnTarget = false;
  const draft = 'A new request';
  work.runs.editDraft(id, draft, work.runs.shownTurnId);
  await expect(work.retry(imported, 'room')).rejects.toThrow();
  expect(writes).toEqual([]);
  await expect(work.send()).rejects.toThrow('429');
  expect(writes).toEqual([['/api/subagent/tasks/' + id + '/messages', { message: draft }]]);
  expect(work.drafts[id]).toBe(draft);
});

it('does not revive a rejected steer when the executor stops advertising support', async () => {
  const capabilities = { steer: true };
  const { work, id, show, writes } = session(capabilities);
  show(1, 'running');
  const draft = 'Only turn one';
  work.runs.editDraft(id, draft, work.runs.shownTurnId);
  await expect(work.send()).rejects.toThrow('429');
  const issue = work.submissionIssue!;
  expect(issue.inputTurnId).toBe(id + ':1');
  expect(issue.canRetry!()).toBe(true);
  capabilities.steer = false;
  expect(issue.canRetry!()).toBe(false);
  await expect(issue.retry!()).rejects.toThrow();
  expect(work.drafts[id]).toBe(draft);
  expect(writes).toEqual([
    ['/api/subagent/tasks/' + id + '/steer', { message: draft, expected_turn_id: id + ':1' }],
  ]);
});

it('binds a file-only draft when the chooser opens and keeps the file until confirmation', async () => {
  const { work, id, show, writes } = session({
    steer: true,
    steerAttachments: true,
    attachments: 'file',
  });
  show(1, 'running');
  const target = { id: work.runs.shownTurnId };
  const file = new File(['A only'], 'input.txt');
  show(2, 'running');
  work.runs.addDraftAttachments([file], target);
  expect(work.runs.needsTurnConfirmation).toBe(true);
  await work.send();
  work.runs.confirmDraftTurn(id, target.id!);
  await work.send();
  expect(writes).toEqual([]);
  expect(work.runs.draftAttachments).toEqual([file]);
  work.runs.confirmDraftTurn(id, id + ':2');
  expect(work.runs.needsTurnConfirmation).toBe(false);
  expect(writes).toEqual([]);
});

it('allows only one pending answer across the dialog and chat', async () => {
  const work = new WorkModel();
  work.configure('fixture');
  const received: unknown[] = [];
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json({ endpoint: 'fixture', tasks: [] });
    received.push([url, JSON.parse(String(init.body))]);
    await ready;
    return Response.json({ id: 'question', action: 'retry' });
  });
  const request = { id: 'question', questions: [{ prompt: 'Format?', options: ['HTML', 'PDF'] }] };
  const first = work.answerInput(request, ['HTML']);
  const duplicate = work.answerInput(request, ['PDF']);
  release();
  await Promise.all([first, expect(duplicate).rejects.toThrow()]);
  expect(received).toEqual([
    ['beings://desktop/api/work/blockers', { id: 'question', action: 'retry', answers: ['HTML'] }],
  ]);
});

it('keeps a rejected answer for correction and isolates late receipts across Being visits', async () => {
  const work = new WorkModel();
  work.configure('a');
  const answer = 'HTML';
  const id = 'question';
  const key = id + ':0';
  const first = work.items.answerDrafts;
  first.set(key, answer);
  const requests: unknown[] = [];
  const pending: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'GET') {
      requests.push([url, 'GET']);
      return Response.json({ endpoint: 'a', tasks: [] });
    }
    requests.push([url, JSON.parse(String(init.body))]);
    return new Promise<Response>((resolve) => pending.push(resolve));
  });
  const respond = () =>
    work.answerInput({ id, questions: [{ prompt: 'Format?', options: [] }] }, [answer]);
  const rejected = respond();
  pending.shift()!(Response.json({ error: 'turn changed' }, { status: 409 }));
  await expect(rejected).rejects.toThrow('turn changed');
  expect(first.get(key)).toBe(answer);
  const late = respond();
  work.configure('b');
  work.configure('a');
  const current = work.items.answerDrafts;
  current.set(key, answer);
  pending.shift()!(Response.json({ id, action: 'retry' }));
  await late;
  // The original form deletes its own submitted draft when the receipt succeeds.
  first.delete(key);
  expect(current.get(key)).toBe(answer);
  expect(requests).toEqual(
    Array(2).fill([
      'beings://desktop/api/work/blockers',
      { id, action: 'retry', answers: [answer] },
    ]),
  );
});
