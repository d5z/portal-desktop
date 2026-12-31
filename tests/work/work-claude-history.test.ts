import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ClaudeAdapter } from '../../desktop/main/agent-bridge/claude';
import { ManagedCLI } from '../../desktop/main/agent-bridge/managed-cli';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { createDeliveryFixture } from './delivery-fixture';

const row = (type: string, content: unknown, extra: object = {}) => ({
  type,
  message: { role: type, content },
  timestamp: '2026-01-15T08:00:00Z',
  ...extra,
});
const jsonl = (...rows: unknown[]) => rows.map((value) => JSON.stringify(value)).join('\n') + '\n';

async function fixture() {
  const f = await createDeliveryFixture();
  const config = path.join(f.root, 'claude-config');
  const cwd = path.join(f.root, 'Client 测试');
  const project = path.join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  const records = path.join(f.root, 'work-claude-sessions');
  const id = randomUUID();
  const file = path.join(project, id + '.jsonl');
  await mkdir(project, { recursive: true });
  await mkdir(cwd);
  vi.stubEnv('CLAUDE_CONFIG_DIR', config);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  function open() {
    const adapter = new ClaudeAdapter(
      records,
      new ManagedCLI(
        undefined,
        async () => undefined,
        () => false,
      ),
    );
    const bridge = new AgentBridge([adapter]);
    f.network.bridge = bridge;
    return adapter;
  }
  const adapter = open();
  return { f, adapter, open, cwd, project, file, records, id };
}

it('syncs only selected Claude conversations while the CLI is absent, including updates after restart', async () => {
  const { f, adapter, open, cwd, project, file, id } = await fixture();
  await writeFile(
    file,
    jsonl(
      row('user', 'secret instructions', { isMeta: true }),
      row('user', '<local-command-caveat>secret caveat'),
      row('user', 'Inspect the layout', { sessionId: id, cwd, uuid: 'ask' }),
      row('assistant', [
        { type: 'thinking', thinking: 'secret reasoning' },
        { type: 'text', text: 'First check' },
        { type: 'tool_use', input: { key: 'secret' } },
      ]),
      row('user', [{ type: 'tool_result', content: 'secret result' }]),
      row('assistant', [{ type: 'text', text: 'secret sidechain' }], { isSidechain: true }),
      row('assistant', 'secret other session', { sessionId: randomUUID() }),
      row(
        'assistant',
        [
          { type: 'text', text: 'secret', isSecret: true },
          { type: 'text', text: 'Layout looks good' },
        ],
        { cwd: f.root },
      ),
      { type: 'ai-title', aiTitle: 'Generated title' },
      { type: 'custom-title', customTitle: 'Layout review' },
    ),
  );
  await writeFile(
    path.join(project, randomUUID() + '.jsonl'),
    jsonl(row('user', 'Different chat', { cwd })),
  );
  expect(await adapter.list()).toEqual({ tasks: [], projects: [] });
  const catalog = await f.api('work/imports');
  expect(catalog.projects).toMatchObject([{ directory: cwd, executor: 'claude' }]);
  expect(catalog.tasks).toHaveLength(2);
  const selected = catalog.tasks.find((task: { session: string }) => task.session === id);
  expect(selected).toMatchObject({
    historyOnly: true,
    status: 'done',
    brief: 'Layout review',
    projectId: catalog.projects[0].id,
    turns: 1,
  });
  expect(JSON.stringify(catalog)).not.toMatch(/secret|Layout looks good|Inspect the layout/);
  await f.api('work/imports', { projectIds: [selected.projectId], taskIds: [selected.id] });
  expect((await f.network.snapshot()).tasks).toMatchObject([{ id: selected.id }]);
  const detail = await adapter.read(selected.nativeId);
  expect(detail.turns).toMatchObject([
    {
      task: { userMessage: 'Inspect the layout', status: 'done' },
      steps: [
        { kind: 'started' },
        { kind: 'message', phase: 'commentary', output: 'First check' },
        { kind: 'message', phase: 'final_answer', output: 'Layout looks good' },
      ],
    },
  ]);
  expect(JSON.stringify(detail)).not.toContain('secret');
  expect(JSON.stringify(detail)).not.toContain('Different chat');
  const before = await readFile(file, 'utf8');
  await expect(adapter.send(selected.nativeId, 'continue')).rejects.toMatchObject({ status: 409 });
  expect(await readFile(file, 'utf8')).toBe(before);
  await appendFile(
    file,
    jsonl(
      row('user', [{ type: 'text', text: 'Anything else?' }], { uuid: 'next', cwd }),
      row('assistant', 'All done'),
    ) + '{"type":',
  );
  f.reopen();
  const rebooted = open();
  const snapshot = await f.network.snapshot();
  expect(snapshot.tasks).toMatchObject([
    { id: selected.id, turns: 2, latestTurnId: selected.id + ':next' },
  ]);
  expect(snapshot.tasks[0].activityRevision).not.toEqual(selected.activityRevision);
  expect((await rebooted.read(selected.nativeId)).turns?.at(-1)?.steps.at(-1)?.output).toBe(
    'All done',
  );
  await f.api('work/imports', { projectIds: [], taskIds: [] });
  expect((await f.network.snapshot()).tasks).toEqual([]);
});

it('removes only the imported session selection and keeps the source and task intact', async () => {
  const { f, open, file, cwd } = await fixture();
  const original = jsonl(row('user', 'Review the guide', { cwd }));
  await writeFile(file, original);
  const task = await f.get(await f.make('Keep this task'));
  const {
    tasks: [session],
  } = await f.api('work/imports');
  const projectIds = [session.projectId];
  const selection = { projectIds: [], taskIds: [session.id] };
  await f.api('work/imports', { projectIds, taskIds: selection.taskIds });
  expect((await f.network.snapshot()).importedTaskIds).toEqual(selection.taskIds);

  expect(await f.api('work/imports', { remove: selection }, 'PATCH')).toEqual({
    projectIds,
    taskIds: [],
  });
  f.reopen();
  open();
  expect((await f.network.snapshot()).tasks).toEqual([]);
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await f.get(task)).toEqual(task);
  expect((await f.api('work/imports')).tasks).toMatchObject([{ id: session.id }]);
  await f.api('work/imports', { add: selection }, 'PATCH');
  expect((await f.network.snapshot()).importedTaskIds).toEqual(selection.taskIds);
});

it('skips managed UUIDs, nested agents, symbolic links and malformed files', async () => {
  const { f, adapter, cwd, project, file, records, id } = await fixture();
  await mkdir(records);
  await writeFile(
    path.join(records, id + '.json'),
    JSON.stringify({
      turns: [
        {
          task: {
            id: 'agent_claude_' + id + ':first',
            nativeId: id,
            executor: 'claude',
            status: 'done',
            createdAt: 1,
            brief: 'Work owned',
          },
          steps: [],
        },
      ],
    }),
  );
  const hidden = jsonl(row('user', 'secret', { cwd }));
  await writeFile(file, hidden);
  const nested = path.join(project, id, 'subagents');
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(nested, randomUUID() + '.jsonl'), hidden);
  await writeFile(path.join(project, 'agent-' + randomUUID() + '.jsonl'), hidden);
  await writeFile(path.join(project, randomUUID() + '.jsonl'), 'not json\n');
  if (process.platform !== 'win32') {
    await symlink(file, path.join(project, randomUUID() + '.jsonl'));
    await symlink(nested, path.join(project, '..', 'linked'));
  }
  expect(await adapter.discover()).toEqual({ tasks: [], projects: [] });
  expect((await adapter.list(new Set([id]))).tasks).toMatchObject([{ brief: 'Work owned' }]);
  const privateSelection = { projectIds: [], taskIds: ['agent_claude_' + id] };
  expect((await f.request('work/imports', privateSelection)).status).toBe(400);
  expect((await f.request('work/imports', { add: privateSelection }, 'PATCH')).status).toBe(400);
  expect((await f.network.snapshot()).tasks).toEqual([]);
  await expect(adapter.read('history_' + id)).rejects.toMatchObject({ status: 404 });
  await expect(adapter.read('history_../' + id)).rejects.toMatchObject({ status: 404 });
});

it('retains a project-only import after restart without scanning unrelated sessions at every refresh', async () => {
  const { f, open, file, cwd } = await fixture();
  await writeFile(file, jsonl(row('user', 'Original chat', { cwd })));
  const { projects } = await f.api('work/imports');
  await f.api('work/imports', { projectIds: [projects[0].id], taskIds: [] });
  f.reopen();
  const adapter = open();
  const discover = vi.spyOn(adapter, 'discover');
  for (let index = 0; index < 2; index++) {
    f.network.bridge!.invalidate();
    const snapshot = await f.network.snapshot();
    expect(snapshot.tasks).toEqual([]);
    expect(snapshot.projects).toContainEqual(expect.objectContaining({ directory: cwd }));
  }
  expect(discover).toHaveBeenCalledTimes(1);
});

it('refreshes a relocated Claude transcript and removes deleted entries without guessing unfinished turns', async () => {
  const { adapter, cwd, project, file, id } = await fixture();
  await writeFile(
    file,
    jsonl(
      row('user', 'Unfinished', { cwd }),
      row('assistant', [{ type: 'text', text: 'still checking' }, { type: 'tool_use' }]),
    ),
  );
  const [first] = (await adapter.discover()).tasks;
  expect(first).toMatchObject({ status: 'unknown', brief: 'Unfinished' });
  const next = path.join(project, '..', 'moved');
  await rename(project, next);
  const [moved] = (await adapter.discover()).tasks;
  expect(moved.id).toBe(first.id);
  await unlink(path.join(next, id + '.jsonl'));
  expect((await adapter.list(new Set([moved.nativeId!]))).tasks).toEqual([]);
  await expect(adapter.read(moved.nativeId!)).rejects.toMatchObject({ status: 404 });
});
