import { afterEach, expect, it, vi } from 'vitest';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import type { SceneTask } from '../../desktop/shared/subagent/tasks';

afterEach(() => vi.unstubAllGlobals());

const id = 'agent_codex_test';
const draft = '只发给这一轮 / this turn only';

function session(status: SceneTask['status'] = 'running') {
  const work = new WorkModel();
  work.configure('fixture');
  const task: SceneTask = {
    id,
    executor: 'codex',
    nativeId: 'test',
    sceneId: 'room',
    status,
    createdAt: 1,
  };
  function show(turn: string) {
    const turnId = id + ':' + turn;
    work.snapshot = {
      endpoint: 'fixture',
      tasks: [
        { ...task, latestTurnId: turnId, activeTurnId: status === 'running' ? turnId : undefined },
      ],
      agents: [{ id: 'codex', name: 'Codex', available: true, capabilities: { steer: true } }],
    };
    work.details = [
      { taskId: id, steps: [], turns: [{ task: { ...task, id: turnId }, steps: [] }] },
    ];
  }
  work.selectedId = id;
  show('one');
  work.runs.editDraft(id, draft, work.runs.shownTurnId);
  const writes: object[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'GET')
      return Response.json(url.endsWith('/tasks') ? work.snapshot : work.details[0]);
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ error: 'limited' }, { status: 429 });
  });
  return { work, show, writes };
}

it.each(['failed', 'running'] as const)(
  'binds a rejected %s submission through outage, recheck and turn change',
  async (status) => {
    const { work, show, writes } = session(status);
    const send = () =>
      status === 'running' ? work.send() : work.retry(work.snapshot!.tasks[0], 'room');
    await expect(send()).rejects.toThrow('429');
    const issue = work.submissionIssue!;
    const original =
      status === 'running'
        ? { message: draft, expected_turn_id: id + ':one' }
        : { input_turn_id: id + ':one' };
    expect(writes).toEqual([original]);
    work.syncError = 'offline';
    await expect(issue.retry!()).rejects.toThrow();
    const recheck = work.refresh({ session: true });
    await expect(issue.retry!()).rejects.toThrow();
    await recheck;
    expect(issue.canRetry!()).toBe(true);
    expect(writes).toEqual([original]);
    show('two');
    expect(issue.canRetry!()).toBe(false);
    await expect(issue.retry!()).rejects.toThrow();
    expect(writes).toEqual([original]);
    expect(work.drafts[id]).toBe(draft);
  },
);

it('only retries once on explicit confirmation after recovery, even with a repeated callback', async () => {
  const { work, writes } = session('failed');
  await expect(work.retry(work.snapshot!.tasks[0], 'room')).rejects.toThrow('429');
  const retry = work.submissionIssue!.retry!;
  await work.refresh({ session: true });
  expect(writes).toHaveLength(1);
  const once = retry();
  await expect(retry()).rejects.toThrow();
  await expect(once).rejects.toThrow('429');
  await expect(retry()).rejects.toThrow();
  expect(writes).toEqual([{ input_turn_id: id + ':one' }, { input_turn_id: id + ':one' }]);
  expect(work.drafts[id]).toBe(draft);
});

it('requires matching visible history and a separate confirmation after advancing again', async () => {
  const { work, show, writes } = session();
  work.details = [];
  await work.send();
  show('two');
  work.resultTurnId = id + ':one';
  await work.send();
  work.resultTurnId = '';
  work.runs.editDraft(id, draft + '!', work.runs.shownTurnId);
  await work.send();
  show('three');
  work.runs.confirmDraftTurn(id, id + ':two');
  await work.send();
  expect(work.runs.needsTurnConfirmation).toBe(true);
  work.runs.confirmDraftTurn(id, id + ':three');
  expect(writes).toEqual([]);
  await expect(work.send()).rejects.toThrow('429');
  expect(writes).toEqual([{ message: draft + '!', expected_turn_id: id + ':three' }]);
});

it('keeps retyped equal text when the previous turn acknowledges late', async () => {
  const { work, show } = session();
  let finish!: (response: Response) => void;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    init.method === 'GET'
      ? Response.json(url.endsWith('/tasks') ? work.snapshot : work.details[0])
      : new Promise<Response>((resolve) => {
          finish = resolve;
        }),
  );
  const sent = work.send();
  show('two');
  work.runs.editDraft(id, '', work.runs.shownTurnId);
  work.runs.editDraft(id, draft, work.runs.shownTurnId);
  finish(Response.json({ task_id: id }));
  await sent;
  expect(work.drafts[id]).toBe(draft);
  expect(work.runs.needsTurnConfirmation).toBe(false);
});

it('does not submit the message when a recheck starts during an attachment upload', async () => {
  const work = new WorkModel();
  work.configure('fixture');
  work.selectedId = 'sub_one';
  work.snapshot = {
    endpoint: 'fixture',
    tasks: [{ id: 'sub_one', sceneId: 'room', status: 'running', createdAt: 1 }],
    agents: [
      {
        id: 'internal',
        name: 'Pi',
        available: true,
        capabilities: { steer: true, steerAttachments: true, attachments: 'file' },
      },
    ],
  };
  const file = new File(['Notes'], 'notes.txt');
  work.runs.addDraftAttachments([file]);
  let upload!: (response: Response) => void;
  let list!: (response: Response) => void;
  const writes: string[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (init.method === 'GET')
      return url.endsWith('/tasks')
        ? new Promise<Response>((resolve) => {
            list = resolve;
          })
        : Response.json({ taskId: 'sub_one', steps: [] });
    writes.push(new URL(url).pathname);
    return new Promise<Response>((resolve) => {
      upload = resolve;
    });
  });
  const sent = work.send();
  await vi.waitFor(() => expect(upload).toBeDefined());
  const checking = work.refresh({ session: true });
  upload(Response.json({ receipt_id: 'upload' }));
  await expect(sent).rejects.toThrow();
  list(Response.json(work.snapshot));
  await checking;
  expect(writes).toEqual(['/api/subagent/attachments']);
  expect(work.runs.draftAttachments).toEqual([file]);
});
