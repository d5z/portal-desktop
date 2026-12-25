import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppModel } from '../../desktop/renderer/app/models/app';
import { t } from '../../desktop/renderer/locales/work';
import { WorkCreateMenu } from '../../desktop/renderer/work/components/create-menu';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import type { WorkAgentDescriptor } from '../../desktop/shared/work/executor';

afterEach(() => vi.unstubAllGlobals());

const project = { id: 'p', name: 'Project', directory: '/project', createdAt: 1 };
const internal = { id: 'internal', name: 'Subagent', available: true };
const claude: WorkAgentDescriptor = {
  id: 'claude',
  name: 'Claude Code',
  available: true,
  defaultAgent: true,
  capabilities: { attachments: 'file' },
};
const codex: WorkAgentDescriptor = {
  id: 'codex',
  name: 'Codex',
  available: true,
};

function model(agents: WorkAgentDescriptor[] = [internal, codex, claude]) {
  const work = new WorkModel();
  work.configure('first');
  work.snapshot = { endpoint: work.endpoint, projects: [project], tasks: [], agents };
  return work;
}

it.each(['all', 'project'] as const)(
  'offers a single in-app session per agent in the %s create menu',
  (mode) => {
    const work = model();
    const app = { work } as AppModel;
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    work.startNew(project.id);
    work.newDraft = 'message';
    const menu = renderToStaticMarkup(
      createElement(WorkCreateMenu, {
        app,
        project,
        navigate: (action) => action(),
        ...(mode === 'project'
          ? { mode, delegate: () => {} }
          : { mode, goalId: '', newProject: () => {} }),
      }),
    );
    expect([...menu.matchAll(/data-value="([^"]+)"/g)].map((match) => match[1])).toEqual([
      'claude',
      'internal',
      'codex',
    ]);
    expect(menu).toContain(t('agentChat'));
    expect(menu).toContain(t('chatDraft'));
    expect(request).not.toHaveBeenCalled();
    expect(work.executorChoices.map((agent) => agent.id)).toEqual(['internal', 'codex', 'claude']);
  },
);

it('applies an enabled chat default on new sessions without replacing the current choice, history or task rules', () => {
  const work = model();
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  work.startNew(project.id);
  expect(work.currentExecutor).toBe('claude');
  work.newDraft = 'Claude draft';
  work.snapshot!.agents = [
    { ...internal, defaultAgent: true },
    codex,
    { ...claude, defaultAgent: undefined },
  ];
  expect(work.currentExecutor).toBe('claude');
  work.startNew(project.id, 'codex');
  work.newDraft = 'Codex draft';
  work.startNew(project.id);
  expect(work.currentExecutor).toBe('codex');
  expect(work.newDraft).toBe('Codex draft');
  work.startNew(project.id, 'claude');
  expect(work.newDraft).toBe('Claude draft');
  work.openProjectPanel('sessions', project.id);
  work.startNew(project.id);
  expect(work.currentExecutor).toBe('internal');
  work.openProjectPanel('sessions', project.id);
  work.snapshot!.tasks = [
    {
      id: 'agent_codex_thread',
      executor: 'codex',
      nativeId: 'thread',
      sceneId: 'main',
      status: 'done',
      createdAt: 1,
    },
  ];
  work.selectedId = 'agent_codex_thread';
  expect(work.currentExecutor).toBe('codex');
  work.items.createItem({ projectId: project.id });
  expect(work.itemEditor?.fields.executor).toBe('');
  expect(request).not.toHaveBeenCalled();
});

it('sends the chosen agent the draft through Work in the selected project', async () => {
  const work = model();
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      requests.push(url);
      expect(JSON.parse(String(init.body))).toMatchObject({
        executor: 'claude',
        workdir: project.directory,
        brief: 'send as chat',
      });
      return Response.json({ task_id: 'agent_claude_first' });
    }
    return Response.json(work.snapshot);
  });
  work.startNew(project.id, 'claude');
  work.newDraft = 'send as chat';
  await work.createTask('main');
  expect(requests).toEqual(['beings://desktop/api/subagent/tasks']);
  expect(work.selectedId).toBe('agent_claude_first');
});

it('preserves a draft and attachments while a send is in progress', () => {
  const work = model();
  work.startNew(project.id, 'claude');
  work.newDraft = 'unsent';
  const file = new File(['content'], 'note.txt');
  work.runs.addDraftAttachments([file]);
  work.sending = true;
  work.startNew('', 'codex');
  expect(work.currentExecutor).toBe('claude');
  expect(work.newProjectId).toBe(project.id);
  expect(work.newDraft).toBe('unsent');
  expect(work.runs.draftAttachments).toEqual([file]);
});

it.each([{ available: false }, { canExecute: false }])(
  'ignores an unavailable default (%o)',
  (flags) => {
    const work = model([internal, { ...claude, ...flags }]);
    expect(work.newSessionChoices.map((agent) => agent.id)).toEqual(['internal']);
    work.startNew(project.id);
    expect(work.currentExecutor).toBe('internal');
  },
);

it('hides the chat list when nothing can run and keeps a settings entry', () => {
  const work = model([
    { ...internal, available: false },
    { ...codex, canExecute: false },
  ]);
  expect(work.executorChoices).toEqual([]);
  expect(work.agents.map((agent) => agent.id)).toEqual(['internal', 'codex']);
  const menu = renderToStaticMarkup(
    createElement(WorkCreateMenu, {
      mode: 'project',
      app: { work } as AppModel,
      project,
      navigate: (action) => action(),
      delegate: () => {},
    }),
  );
  expect(menu).not.toContain(t('agentChat'));
  expect(menu).toContain(t('executorConnections'));
  expect(menu).toContain(t('newTask'));
});

it('uses a runnable option when the built-in agent is offline, without redirecting a draft', () => {
  const work = model([{ ...internal, available: false }, codex]);
  work.startNew(project.id);
  expect(work.currentExecutor).toBe('codex');
  work.newDraft = 'Only for Codex';
  work.snapshot!.agents = [internal, { ...codex, canExecute: false }];
  work.startNew(project.id);
  expect(work.currentExecutor).toBe('');
  expect(work.ready).toBe(false);
  expect(work.newDraft).toBe('Only for Codex');
  work.snapshot!.agents = [internal, codex];
  expect(work.currentExecutor).toBe('codex');
  expect(work.newDraft).toBe('Only for Codex');
});
