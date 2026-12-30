import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Children, createElement, type ReactNode } from 'react';
import { jsxDEV } from 'react/jsx-dev-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ChatSessions } from '../../desktop/main/chat/scene';
import { AppModel } from '../../desktop/renderer/app/models/app';
import { Work } from '../../desktop/renderer/work/page';
import type { DesktopAPI, Snapshot } from '../../desktop/shared/types';
import { newWorkGoalFields, type WorkItem } from '../../desktop/shared/work/domain';

vi.mock('../../desktop/renderer/shared/hooks/use-model', () => ({
  useModel: (model: unknown) => model,
}));
vi.mock('react/jsx-dev-runtime', { spy: true });

const endpoint = 'fixture';
const scene = (scene_id: string) => ({
  scene_id,
  scene_meta: { client: 'test', scene_label: '同名' },
});
const a = scene('desktop-A');
const b = scene('desktop-B');

async function device(...scenes: ReturnType<typeof scene>[]) {
  const dir = await mkdtemp(join(tmpdir(), 'work-source-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const group = { active: scenes[0].scene_id, scenes };
  await writeFile(
    join(dir, 'chat-sessions.json'),
    JSON.stringify({ version: 1, groups: { [endpoint]: group } }),
  );
  const sessions = new ChatSessions(dir, scenes[0]);
  await sessions.load();
  return sessions;
}

function fixture(sessions: ChatSessions, fields: Partial<WorkItem>) {
  vi.stubGlobal('document', {});
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
  vi.stubGlobal('navigator', { onLine: true });
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ taskId: 'sub_run', steps: [] }),
  );
  vi.stubGlobal('fetch', request);
  const item: WorkItem = {
    id: 'work_source',
    title: '来源测试',
    projectId: '',
    executor: 'internal',
    stage: 'todo',
    priority: 'none',
    description: '',
    labels: [],
    dueDate: '',
    parentId: '',
    createdAt: 1,
    updatedAt: 3,
    runIds: [],
    artifacts: [],
    notes: [],
    ...fields,
  };
  const snapshot = (key = endpoint): Snapshot => ({
    settings: {
      endpoint: key,
      being: key,
      hasToken: true,
      workspace: '',
      portalBinary: '',
      portalName: '',
      autoStart: false,
      allowExec: false,
      kitsEnabled: false,
    },
    portal: { phase: 'stopped', message: '', logs: [] },
    chatScene: sessions.current(key),
    chatSessions: sessions.list(key),
  });
  const select = vi.fn(async (operation: string, id: string, key: string) => {
    if (operation !== 'select') throw new Error(operation);
    sessions.select(key, id);
    return snapshot(key);
  });
  const app = new AppModel({ changeChatSession: select } as unknown as DesktopAPI);
  app.applySnapshot(snapshot());

  vi.spyOn(app, 'post');
  vi.spyOn(app, 'navigate');
  const run = vi.spyOn(app, 'run');
  const work = app.work;
  function show(key = endpoint) {
    work.snapshot = {
      endpoint: key,
      items: [item],
      tasks: item.runIds.map((id) => ({
        id,
        status: 'running',
        createdAt: 2,
        sceneId: b.scene_id,
      })),
    };
    work.openTask(item.id);
  }
  show();
  function render() {
    vi.mocked(jsxDEV).mockClear();
    const html = renderToStaticMarkup(createElement(Work, { app }));
    if (work.itemId) expect(html).toContain('id="work-item-details"');
    return html;
  }
  return { app, select, request, render, snapshot, run, show };
}

// SSR omits event handlers from HTML. Invoke the actual handlers from the rendered buttons.
function button(label: string) {
  const matches = vi.mocked(jsxDEV).mock.calls.flatMap(([type, props]) => {
    if (type !== 'button') return [];
    const { children, onClick, disabled } = props as {
      children: ReactNode;
      onClick?: () => void;
      disabled?: boolean;
    };
    return !disabled && onClick && Children.toArray(children).includes(label) ? [onClick] : [];
  });
  expect(matches).toHaveLength(1);
  return matches[0];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('uses only the local directory for the same task on two devices with identically named chats', async () => {
  const first = await device(a);
  const second = await device(b);
  expect(first.select(endpoint, a.scene_id)).toEqual(a);
  expect(() => second.select(endpoint, a.scene_id)).toThrow('本机没有这条对话');
  expect(second.select(endpoint, b.scene_id)).toEqual(b);
  const local = fixture(first, { sourceSceneId: a.scene_id });
  expect(local.render()).toContain('打开来源对话');
  button('打开来源对话')();
  await local.run.mock.results[0].value;
  expect(local.select).toHaveBeenCalledExactlyOnceWith('select', a.scene_id, endpoint);
  expect(local.app.post).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'beings:session-select', scene: a, historySeq: undefined }),
  );
  expect(local.app.navigate).toHaveBeenCalledWith('chat');
  expect(local.request).not.toHaveBeenCalled();
  const remote = fixture(second, { sourceSceneId: a.scene_id });
  const html = remote.render();
  expect(html).not.toMatch(/打开来源对话|查看原消息|已删除|已移除/);
  expect(html).toContain('来源对话在本机暂不可用');
  expect(remote.app.navigate).not.toHaveBeenCalled();
  expect(remote.select).not.toHaveBeenCalled();
  expect(remote.request).not.toHaveBeenCalled();
  expect(second.list(endpoint)).toEqual([b]);
});

it('targets the exact original scene and seq even when the current and legacy scenes differ', async () => {
  const sessions = await device(b, a);
  const f = fixture(sessions, {
    sourceSceneId: b.scene_id,
    chatSource: { sceneId: a.scene_id, seq: 28 },
  });
  expect(f.render()).toContain('查看原消息');
  button('查看原消息')();
  await f.run.mock.results[0].value;
  expect(f.select).toHaveBeenCalledExactlyOnceWith('select', a.scene_id, endpoint);
  expect(sessions.current(endpoint)).toEqual(a);
  expect(f.app.navigate).toHaveBeenCalledWith('chat');
  expect(f.app.post).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'beings:session-select',
      scene: a,
      scope: 'current',
      historySeq: 28,
    }),
  );
  expect(f.request).not.toHaveBeenCalled();
});

it.each(['查看执行', '查看会话'])(
  'keeps %s independent and read-only when the original message is not local',
  async (entry) => {
    const f = fixture(await device(b), {
      stage: 'in_progress',
      runIds: ['sub_run'],
      sourceSceneId: b.scene_id,
      chatSource: { sceneId: a.scene_id, seq: 28 },
    });
    if (entry === '查看会话') f.app.work.setTaskDetailSection('task-workflow');
    const html = f.render();
    expect(html).toContain(entry);
    expect(f.request).not.toHaveBeenCalled();
    button(entry)();
    expect(f.app.work.selectedId).toBe('sub_run');
    expect(f.select).not.toHaveBeenCalled();
    expect(f.request.mock.calls.map(([url, init]) => [new URL(url).pathname, init.method])).toEqual(
      [['/api/subagent/tasks/sub_run', 'GET']],
    );
    expect(html).not.toMatch(/查看原消息|打开来源对话/);
    expect(html).toContain('来源对话在本机暂不可用');
  },
);

it('rechecks after directory loading, deletion and a Being switch, even for stale handlers', async () => {
  const sessions = await device(b, a);
  const f = fixture(sessions, { sourceSceneId: a.scene_id });
  f.app.applySnapshot({ ...f.snapshot(), chatScene: a, chatSessions: undefined });
  const pending = f.render();
  expect(pending).not.toContain('打开来源对话');
  expect(pending).toContain('来源对话在本机暂不可用');
  f.app.applySnapshot({ ...f.snapshot(), chatSessions: [] });
  expect(f.render()).toContain('来源对话在本机暂不可用');
  f.app.applySnapshot(f.snapshot());
  expect(f.render()).toContain('打开来源对话');
  const stale = button('打开来源对话');
  f.app.applySnapshot(f.snapshot('other'));
  f.show('other');
  expect(f.render()).toContain('来源对话在本机暂不可用');
  f.app.applySnapshot({ ...f.snapshot('other'), chatSessions: [b, a] });
  stale();
  f.app.applySnapshot(f.snapshot());
  f.show();
  expect(f.render()).toContain('打开来源对话');
  const removed = button('打开来源对话');
  await sessions.remove(endpoint, a.scene_id);
  f.app.applySnapshot(f.snapshot());
  const html = f.render();
  expect(html).not.toMatch(/打开来源对话|已删除|已移除/);
  expect(html).toContain('来源对话在本机暂不可用');
  removed();
  expect(f.select).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
  expect(sessions.list(endpoint)).toEqual([b]);
});

it('does not invent an origin for a task without a source', async () => {
  const f = fixture(await device(b), {});
  expect(f.render()).not.toMatch(/来源对话|查看原消息|查看执行/);
  expect(f.select).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});

it('checks each update and assignment against its own scene without hiding a local source', async () => {
  const f = fixture(await device(b), {
    sourceSceneId: b.scene_id,
    chatUpdates: [{ sceneId: a.scene_id, seq: 42 }],
    dispatch: { id: 'dispatch', sceneId: a.scene_id, before: '', expiresAt: 0, error: 'fixture' },
  });
  const html = f.render();
  expect(html).toContain('打开来源对话');
  expect(html).not.toMatch(/查看最近补充|查看交办对话/);
  expect(f.select).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});

it('retains local updates and assignment when the original source is remote', async () => {
  const f = fixture(await device(b), {
    sourceSceneId: a.scene_id,
    chatUpdates: [{ sceneId: b.scene_id, seq: 42 }],
    dispatch: { id: 'dispatch', sceneId: b.scene_id, before: '', expiresAt: 0, error: 'fixture' },
  });
  const html = f.render();
  expect(html).toContain('查看最近补充');
  expect(html).toContain('查看交办对话');
  button('查看最近补充')();
  await f.run.mock.results[0].value;
  expect(f.select).toHaveBeenCalledExactlyOnceWith('select', b.scene_id, endpoint);
  expect(f.app.post).toHaveBeenCalledWith(expect.objectContaining({ scene: b, historySeq: 42 }));
  expect(f.request).not.toHaveBeenCalled();
  expect(html).toContain('来源对话在本机暂不可用');
});

it('checks the same source in goal history', async () => {
  const f = fixture(await device(b, a), {});
  const work = f.app.work;
  const goal = {
    ...newWorkGoalFields,
    id: 'goal_fixture',
    title: '目标',
    history: [],
    version: 1,
    createdAt: 1,
    updatedAt: 2,
    sourceSceneId: a.scene_id,
  };
  work.snapshot!.goals = [goal];
  work.openGoals(goal.id);
  work.collapsible('历史与高级操作').onOpenChange(true);
  expect(f.render()).toContain('打开来源对话');
  f.app.applySnapshot({ ...f.snapshot(), chatSessions: [b] });
  const html = f.render();
  expect(html).not.toContain('打开来源对话');
  expect(html).toContain('来源对话在本机暂不可用');
});
