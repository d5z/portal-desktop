import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import {
  antigravityHistory,
  antigravitySessionId,
  isAntigravityHistoryId,
} from '../../desktop/main/agent-bridge/antigravity-history';

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function setup() {
  const home = await mkdtemp(path.join(tmpdir(), 'agy history #'));
  homes.push(home);
  const cli = path.join(home, '.gemini', 'antigravity-cli');
  const app = path.join(home, '.gemini', 'antigravity');
  const ide = path.join(home, '.gemini', 'antigravity-ide');
  return { home, cli, app, ide, history: antigravityHistory(home) };
}

async function index(
  root: string,
  rows: { id: string; title?: string; preview?: string; parent?: string; uris?: string }[],
) {
  await mkdir(root, { recursive: true });
  const file = path.join(root, 'conversation_summaries.db');
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, last_modified_time DATETIME,
        parent_conversation_id TEXT, workspace_uris TEXT, raw_summary BLOB
      );`);
    const insert = db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?)');
    for (const row of rows)
      insert.run(
        row.id,
        row.title || '',
        row.preview || '',
        '2026-11-20 04:15:22.560498+00:00',
        row.parent || '',
        row.uris ?? '',
        Buffer.from('private index'),
      );
  } finally {
    db.close();
  }
  return file;
}

async function transcript(root: string, id: string, lines: string[]) {
  const logs = path.join(root, 'brain', id, '.system_generated', 'logs');
  await mkdir(logs, { recursive: true });
  await writeFile(path.join(logs, 'transcript.jsonl'), lines.join('\n'));
  return logs;
}

const input = JSON.stringify({
  step_index: 0,
  source: 'USER_EXPLICIT',
  type: 'USER_INPUT',
  created_at: '2026-11-20T04:00:00Z',
  content:
    '<USER_REQUEST>我的问题</USER_REQUEST>\n<ADDITIONAL_METADATA>private metadata</ADDITIONAL_METADATA>',
});
const answer = JSON.stringify({
  step_index: '1',
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  created_at: '2026-11-20T04:01:00Z',
  content: '本地答复',
  thinking: 'private thinking',
  tool_calls: [{ content: 'private tools' }],
});

it('reads local CLI and desktop history once, scoped to selected IDs and never writes to the index', async () => {
  const { home, cli, app, ide, history } = await setup();
  const a = randomUUID(),
    b = randomUUID(),
    c = randomUUID(),
    child = randomUUID(),
    managed = randomUUID();
  const folder = path.join(home, '本地 项目');
  await mkdir(folder);
  const uris = JSON.stringify([pathToFileURL(home).href, pathToFileURL(folder).href]);
  const db = await index(cli, [
    { id: a, title: 'Renamed', uris },
    { id: b, title: 'Mirror' },
    { id: child, parent: a, title: 'Nested' },
    { id: managed, title: 'Being session' },
    { id: '../escape', title: 'Unsafe' },
    { id: randomUUID() },
  ]);
  await index(app, [
    { id: a, title: 'Mirror' },
    { id: b, preview: 'Desktop', uris },
  ]);
  await index(ide, [{ id: c, title: 'Summary', uris: 'invalid' }]);
  const logs = await transcript(cli, a, [input, answer]);
  await writeFile(
    path.join(logs, 'transcript_full.jsonl'),
    [
      input,
      JSON.stringify({
        step_index: 1,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        content: 'private system',
      }),
      JSON.stringify({ step_index: 2, source: 'MODEL', type: 'GENERIC', content: 'private tool' }),
      answer,
      JSON.stringify({
        step_index: 4,
        source: 'USER',
        type: 'REQUEST',
        content: 'Second question',
      }),
      '{"step_index":',
    ].join('\n'),
  );
  await transcript(app, b, [input, answer]);
  const before = await readFile(db);
  const entries = await readdir(cli);
  const { tasks, projects } = await history.list(undefined, new Set([managed]));
  expect(tasks).toHaveLength(3);
  expect(projects).toMatchObject([{ directory: folder, executor: 'agv' }]);
  const id = 'local_' + a;
  expect(isAntigravityHistoryId(id)).toBe(true);
  expect(antigravitySessionId(id)).toBe(a);
  const selected = await history.list(new Set([id, managed, '../escape']));
  expect(selected.tasks).toMatchObject([
    {
      id: 'agent_agv_' + id,
      nativeId: id,
      session: a,
      executor: 'agv',
      brief: 'Renamed',
      workdir: folder,
      projectId: projects[0].id,
      historyOnly: true,
      nativeOpen: { target: 'history' },
    },
  ]);
  expect(tasks.find((task) => task.session === b)).toMatchObject({
    brief: 'Desktop',
    workdir: folder,
  });
  expect(tasks.find((task) => task.session === b)?.nativeOpen).toBeUndefined();
  const detail = await history.read(id);
  expect(detail.taskId).toBe('agent_agv_' + id);
  expect(detail.turns).toMatchObject([
    {
      task: { userMessage: '我的问题', historyOnly: true, status: 'done' },
      steps: [
        { kind: 'started', input: '我的问题' },
        { kind: 'message', output: '本地答复' },
      ],
    },
    { task: { userMessage: 'Second question', status: 'unknown' }, steps: [{ kind: 'started' }] },
  ]);
  expect(JSON.stringify(detail)).not.toContain('private');
  await rm(folder, { recursive: true });
  expect((await history.list(new Set([id]))).tasks[0].nativeOpen).toBeUndefined();
  expect((await history.read(id)).turns).toHaveLength(2);
  const summary = await history.read('local_' + c);
  expect(summary.turns).toMatchObject([
    { task: { historySummary: true, historyOnly: true }, steps: [] },
  ]);
  await expect(history.read('local_' + child)).rejects.toMatchObject({ status: 404 });
  await expect(history.read('local_../escape')).rejects.toMatchObject({ status: 404 });
  expect(await readdir(cli)).toEqual(entries);
  expect(await readFile(db)).toEqual(before);
});

it('reassembles split UTF-8 chunks in numeric order and follows index changes', async () => {
  const { cli, history } = await setup();
  expect(await history.list()).toEqual({ tasks: [], projects: [] });
  const uuid = randomUUID(),
    id = 'local_' + uuid;
  const dbFile = await index(cli, [
    { id: uuid, title: 'First', uris: '["https://example.org/","file://outside/share"]' },
  ]);
  const directory = path.join(
    cli,
    'brain',
    uuid,
    '.system_generated',
    'logs',
    'chunks',
    'transcript_full',
  );
  await mkdir(directory, { recursive: true });
  const bytes = Buffer.from([input, answer].join('\n'));
  const split = bytes.indexOf('我的') + 1;
  await writeFile(path.join(directory, 'chunk_10.jsonl'), bytes.subarray(split));
  await writeFile(path.join(directory, 'chunk_2.jsonl'), bytes.subarray(0, split));
  const [task] = (await history.list()).tasks;
  expect(task.workdir).toBeUndefined();
  expect(task.nativeOpen).toBeUndefined();
  expect(task.brief).toBe('First');
  expect((await history.read(id)).turns).toMatchObject([
    { task: { userMessage: '我的问题' }, steps: [{ kind: 'started' }, { output: '本地答复' }] },
  ]);
  await writeFile(
    path.join(directory, 'chunk_11.jsonl'),
    '\n' + input.replace('"step_index":0', '"step_index":2'),
  );
  expect((await history.list(new Set([id]))).tasks[0].activityRevision).not.toBe(
    task.activityRevision,
  );
  expect((await history.read(id)).turns).toHaveLength(2);
  const db = new DatabaseSync(dbFile);
  try {
    db.exec("UPDATE conversation_summaries SET title='New title'");
    expect((await history.list(new Set([id]))).tasks[0].brief).toBe('New title');
    db.exec('DELETE FROM conversation_summaries');
    await expect(history.read(id)).rejects.toMatchObject({ status: 404 });
  } finally {
    db.close();
  }
});
