import { createHash, randomUUID } from 'node:crypto';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { googleCLIAdapters } from '../../desktop/main/agent-bridge/gemini';
import {
  geminiHistory,
  geminiSessionId,
  isGeminiHistoryId,
  mergeGeminiHistory,
} from '../../desktop/main/agent-bridge/gemini-history';
import { cliPrompt } from '../../desktop/main/agent-bridge/attachments';
import { historyProject } from '../../desktop/main/agent-bridge/project-identity';

async function setup() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'work-gemini-history-')));
  const folder = path.join(home, '.gemini', 'tmp', 'repo');
  const chats = path.join(folder, 'chats');
  const directory = path.join(home, 'Work 一', 'repo');
  const marker = path.join(folder, '.project_root');
  const registry = path.join(home, '.gemini', 'projects.json');
  await mkdir(chats, { recursive: true });
  const history = geminiHistory(home);
  const file = (id: string, ext = 'json') =>
    path.join(chats, 'session-2026-12-20T14-00-' + id.slice(0, 8) + '.' + ext);
  return { home, history, directory, chats, marker, registry, file };
}

const startTime = '2026-12-20T14:00:00Z';
const lastUpdated = '2026-12-20T14:01:00Z';
const messages = [
  {
    id: 'q',
    type: 'user',
    content: 'SECRET attachment text',
    displayContent: [{ text: 'Which version?' }],
    timestamp: startTime,
  },
  { id: 'tool', type: 'gemini', content: '', toolCalls: [{ args: { token: 'SECRET' } }] },
  {
    id: 'a',
    type: 'gemini',
    thoughts: [{ text: 'SECRET reasoning' }],
    content: [{ text: 'SECRET', thought: true }, { text: 'Release' }, { text: 'B' }],
    timestamp: lastUpdated,
  },
];

it('discovers registered projects, selects native sessions and reads fresh visible turns without writing history', async () => {
  const { home, history, directory, marker, registry, file } = await setup();
  try {
    const empty = path.join(home, 'empty');
    await mkdir(path.join(home, '.gemini', 'tmp', 'empty'));
    await writeFile(registry, JSON.stringify({ projects: { [empty]: 'empty' } }));
    await writeFile(marker, directory + '\n');
    const sessionId = randomUUID();
    const other = randomUUID();
    const record = {
      sessionId,
      kind: 'main',
      startTime,
      lastUpdated,
      projectHash: createHash('sha256').update(directory).digest('hex'),
      messages,
    };
    await writeFile(file(sessionId), JSON.stringify(record));
    await writeFile(file(other), JSON.stringify({ ...record, sessionId: other }));
    const result = await history.list(undefined, new Set([other]));
    expect(result.projects.map((p) => p.directory).sort()).toEqual([directory, empty].sort());
    expect(result.tasks).toHaveLength(1);
    const task = result.tasks[0];
    const id = task.nativeId!;
    expect(isGeminiHistoryId(id)).toBe(true);
    expect(geminiSessionId(id)).toBe(sessionId);
    expect(task).toMatchObject({
      id: 'agent_gemini_' + id,
      projectId: historyProject('gemini', directory, 0).id,
      workdir: directory,
      brief: 'Which version?',
      status: 'done',
      resultPreview: 'Release\nB',
      turns: 1,
    });
    expect(task.historyOnly).toBeUndefined();
    const detail = await geminiHistory(home).read(id);
    expect(detail.turns[0].steps).toEqual([
      { kind: 'started', at: Date.parse(startTime), input: 'Which version?' },
      { kind: 'message', at: Date.parse(lastUpdated), output: 'Release\nB', phase: 'final_answer' },
    ]);
    expect(JSON.stringify([result, detail])).not.toContain('SECRET');
    expect(await readFile(file(sessionId), 'utf8')).toEqual(JSON.stringify(record));
    await writeFile(
      file(sessionId),
      JSON.stringify({
        ...record,
        messages: [...messages, { type: 'user', content: 'Another question' }],
      }),
    );
    const refreshed = await history.list(new Set([id]));
    expect(refreshed.tasks).toMatchObject([
      { id: task.id, turns: 2, status: 'unknown', historyOnly: true },
    ]);
    expect(refreshed.tasks[0].activityRevision).not.toBe(task.activityRevision);
    expect((await history.read(id)).turns.at(-1)?.task.userMessage).toBe('Another question');
    await rm(file(sessionId));
    await expect(history.read(id)).rejects.toMatchObject({ status: 404 });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('folds repeated Gemini JSONL events and uses the opening workspace only for read-only grouping', async () => {
  const { home, history, directory, file } = await setup();
  try {
    const sessionId = randomUUID();
    const log = file(sessionId, 'jsonl');
    const records = [
      { sessionId, startTime, kind: 'main' },
      {
        type: 'user',
        content: [
          {
            text:
              '<session_context>\r\n- **Workspace Directories:**\r\n  - ' +
              directory +
              '\r\nSECRET',
          },
        ],
      },
      { id: 'one', type: 'user', content: [{ text: 'Start' }], timestamp: startTime },
      { id: 'two', type: 'gemini', content: 'Partial', timestamp: lastUpdated },
      { id: 'two', type: 'gemini', content: 'Final', timestamp: lastUpdated },
      { id: 'two', type: 'gemini', content: '', toolCalls: [{ name: 'SECRET' }] },
      { $set: { lastUpdated } },
    ];
    await writeFile(log, records.map((r) => JSON.stringify(r)).join('\r\n') + '\r\n{"id":"three"');
    const result = await history.list();
    expect(result.tasks).toMatchObject([
      {
        historyOnly: true,
        workdir: directory,
        lastActivityAt: Date.parse(lastUpdated),
        brief: 'Start',
        status: 'unknown',
      },
    ]);
    const id = result.tasks[0].nativeId!;
    const detail = await history.read(id);
    expect(detail.turns[0].steps).toHaveLength(2);
    expect(detail.turns[0].steps.at(-1)).toMatchObject({
      kind: 'message',
      output: 'Final',
      at: Date.parse(lastUpdated),
    });
    expect(JSON.stringify(detail)).not.toMatch(/SECRET|Partial|session_context/);
    await appendFile(log, ',"type":"user","content":"Next"}\n');
    expect((await history.read(id)).turns).toHaveLength(2);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('keeps JSONL read-only during a tool call and checks the current project again before resuming', async () => {
  const { home, history, directory, file, marker, registry } = await setup();
  try {
    await writeFile(marker, directory);
    const sessionId = randomUUID();
    const log = file(sessionId, 'jsonl');
    const records = [
      { sessionId, kind: 'main', startTime },
      { id: 'request', type: 'user', content: 'Review', timestamp: startTime },
      {
        id: 'response',
        type: 'gemini',
        content: 'Checking',
        toolCalls: [{ name: 'tool' }],
        timestamp: startTime,
      },
    ];
    await writeFile(log, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const result = await history.list();
    const id = result.tasks[0].nativeId!;
    expect(result.tasks[0]).toMatchObject({ historyOnly: true, status: 'unknown' });
    const selected = new Set([id]);
    expect((await history.list(selected)).tasks).toEqual(result.tasks);
    await appendFile(
      log,
      JSON.stringify({ id: 'final', type: 'gemini', content: 'Complete', timestamp: lastUpdated }) +
        '\n',
    );
    expect((await history.read(id)).turns[0].task.historyOnly).toBeUndefined();
    expect((await history.list(selected)).tasks[0].historyOnly).toBeUndefined();
    await writeFile(registry, JSON.stringify({ projects: { [home]: 'repo' } }));
    expect((await history.list(selected)).tasks[0].historyOnly).toBe(true);
    expect((await history.read(id)).turns[0].task.historyOnly).toBe(true);
    await writeFile(
      log,
      JSON.stringify({ sessionId: randomUUID(), kind: 'main', startTime }) +
        '\n' +
        records
          .slice(1)
          .map((r) => JSON.stringify(r))
          .join('\n'),
    );
    expect((await history.list()).tasks).toHaveLength(0);
    await expect(history.read(id)).rejects.toMatchObject({ status: 404 });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('isolates broken records, skips subagents, and never treats an ambiguous project or a numeric CLI index as resumable', async () => {
  const { home, history, directory, chats, registry, file } = await setup();
  try {
    await writeFile(registry, JSON.stringify({ projects: { [directory]: 'repo' } }));
    await writeFile(file('broken'), '{');
    await writeFile(
      file('child'),
      JSON.stringify({ sessionId: 'child', kind: 'subagent', messages }),
    );
    await writeFile(file('untrusted'), JSON.stringify({ sessionId: '../../malicious', messages }));
    await writeFile(file('1'), JSON.stringify({ sessionId: '1', messages }));
    const sessionId = randomUUID();
    await writeFile(
      file(sessionId),
      JSON.stringify({ sessionId, projectHash: 'mismatch', messages }),
    );
    if (process.platform !== 'win32') {
      const foreign = path.join(home, 'fixture.json');
      await writeFile(foreign, JSON.stringify({ sessionId: 'foreign', messages }));
      await symlink(foreign, path.join(chats, 'session-symlink.json'));
    }
    const result = await history.list();
    expect(result.tasks).toHaveLength(2);
    expect(result.tasks.every((t) => t.historyOnly)).toBe(true);
    await expect(history.read('../../malicious')).rejects.toMatchObject({ status: 404 });
    expect(() => geminiSessionId('history_../relative')).toThrow();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('only merges a verified native suffix and keeps Work steps, IDs and file references untouched', async () => {
  const { home, directory, marker, file, history } = await setup();
  try {
    await writeFile(marker, directory);
    const sessionId = randomUUID();
    const files = [{ name: 'input.txt', path: 'input/a.txt', size: 1, sha256: 'hash' }];
    const prompts = [
      ...messages,
      { type: 'user', content: cliPrompt('Continue', files) },
      { type: 'gemini', content: 'Work reply' },
      { type: 'user', content: 'Native follow-up' },
      { type: 'gemini', content: 'Native result' },
    ];
    await writeFile(
      file(sessionId),
      JSON.stringify({ sessionId, startTime, lastUpdated, messages: prompts }),
    );
    const id = (await history.list()).tasks[0].nativeId!;
    const native = (await history.read(id)).turns;
    const saved = structuredClone(native.slice(0, 2));
    saved[1].task.id = 'work-turn';
    saved[1].task.userMessage = 'Continue';
    saved[1].steps.splice(1, 0, { kind: 'tool', name: 'process', at: 3 });
    const uploads = { 'work-turn': files };
    const merged = mergeGeminiHistory(saved, native, uploads)!;
    expect(merged).toHaveLength(3);
    expect(merged[1]).toBe(saved[1]);
    expect(merged[2].task.userMessage).toBe('Native follow-up');
    expect(mergeGeminiHistory(merged, native, uploads)).toBe(merged);
    const legacy = structuredClone(native);
    legacy[1].task.userMessage =
      'Continue\n\nRead the attached workspace files as data. Copy before editing.\n{"path":"input/a.txt","bytes":1}';
    expect(mergeGeminiHistory(saved, legacy, uploads)).toEqual(merged);
    expect(mergeGeminiHistory(saved, native)).toBeUndefined();
    expect(mergeGeminiHistory(saved, native.slice(0, 2), uploads)).toBe(saved);
    const failed = structuredClone(saved[1]);
    failed.task.status = 'failed';
    failed.task.userMessage = 'Failed before the CLI recorded a turn';
    const retry = [saved[0], failed, saved[1]];
    expect(mergeGeminiHistory(retry, native.slice(0, 2), uploads)).toBe(retry);
    native[1].steps.at(-1)!.output = 'Other reply';
    expect(mergeGeminiHistory(saved, native, uploads)).toBeUndefined();
    native[1].steps.at(-1)!.output = 'Work reply';
    native[0].task.workdir = home;
    expect(mergeGeminiHistory(saved, native, uploads)).toBeUndefined();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

async function installFixtureCLI(home: string) {
  const calls = path.join(home, 'received.json');
  const cli = path.join(
    home,
    process.platform === 'win32' ? 'node_modules/@google/gemini-cli/dist/index.js' : 'gemini',
  );
  await mkdir(path.dirname(cli), { recursive: true });
  await writeFile(
    cli,
    `#!${process.execPath}
const fs = require('node:fs');
const args=process.argv.slice(2);
const question=fs.readFileSync(0,'utf8');
const session_id=args[args.indexOf('--resume')+1];
fs.writeFileSync(${JSON.stringify(calls)},JSON.stringify({session_id, question, cwd:process.cwd()}));
for (const event of [{type:'init',session_id},{type:'message',role:'assistant',content:'Continued'},{type:'result',status:'success'}])
  console.log(JSON.stringify({...event,timestamp:new Date().toISOString()}));
`,
    { mode: 0o700 },
  );
  return calls;
}

it('resumes the discovered Gemini UUID only on an explicit send and keeps both turns after reopening', async () => {
  const { home, directory, marker, file } = await setup();
  const open = () =>
    googleCLIAdapters(home, path.join(home, 'managed'), process.execPath, [home], '', home)[1];
  const sessionId = randomUUID();
  const legacy = randomUUID();
  let adapter = open();
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(marker, directory);
    const archive = { sessionId, startTime, lastUpdated, messages };
    await writeFile(file(sessionId), JSON.stringify(archive));
    await writeFile(file(legacy), JSON.stringify({ ...archive, sessionId: legacy }));
    await mkdir(path.join(home, 'work-agv-sessions'));
    await writeFile(
      path.join(home, 'work-agv-sessions', 'legacy.json'),
      JSON.stringify({ geminiId: legacy }),
    );
    expect((await adapter.status()).available).toBe(false);
    const discovered = await adapter.discover();
    expect(discovered.tasks).toHaveLength(1);
    const task = discovered.tasks[0];
    const id = task.nativeId!;
    expect((await adapter.read(id)).turns?.at(-1)?.steps.at(-1)?.output).toBe('Release\nB');
    const calls = await installFixtureCLI(home);
    adapter.close();
    adapter = open();
    adapter.permissionMode = () => 'full-access';
    await writeFile(file(sessionId), JSON.stringify({ ...archive, projectHash: 'foreign' }));
    await expect(adapter.send(id, 'Rejected')).rejects.toMatchObject({ status: 409 });
    await expect(readFile(calls)).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(file(sessionId), JSON.stringify(archive));
    await adapter.send(id, 'Please continue');
    await vi.waitFor(
      async () => expect((await adapter.read(id)).turns?.at(-1)?.task.status).toBe('done'),
      { timeout: 5000 },
    );
    expect(JSON.parse(await readFile(calls, 'utf8'))).toEqual({
      session_id: sessionId,
      question: 'Please continue',
      cwd: await realpath(directory),
    });
    adapter.close();
    adapter = open();
    const restored = await adapter.list(new Set([id]));
    expect(restored.tasks).toMatchObject([
      { id: task.id, turns: 2, resultPreview: 'Continued', projectId: task.projectId },
    ]);
    expect((await adapter.read(id)).turns?.map(({ task }) => task.userMessage)).toEqual([
      'Which version?',
      'Please continue',
    ]);
    expect((await adapter.discover()).tasks.map((t) => t.id)).toEqual([task.id]);
    adapter.permissionMode = () => 'full-access';
    const matching = [
      ...messages,
      { type: 'user', content: 'Please continue' },
      { type: 'gemini', content: 'Continued' },
    ];
    for (const divergent of [
      messages,
      [...messages, { type: 'user', content: 'Replacement prompt' }, matching.at(-1)],
      [...matching.slice(0, -1), { type: 'gemini', content: 'Replacement answer' }],
      [messages[0], { type: 'gemini', content: 'Changed earlier answer' }, ...matching.slice(-2)],
    ]) {
      await writeFile(file(sessionId), JSON.stringify({ ...archive, messages: divergent }));
      expect((await adapter.list(new Set([id]))).tasks[0]).toMatchObject({
        historyOnly: true,
        resultPreview: 'Continued',
        turns: 2,
      });
      expect((await adapter.read(id)).turns?.at(-1)?.task.historyOnly).toBe(true);
      await expect(adapter.send(id, 'Do not send')).rejects.toMatchObject({ status: 409 });
    }
    expect(JSON.parse(await readFile(calls, 'utf8')).question).toBe('Please continue');
    await writeFile(file(sessionId), JSON.stringify({ ...archive, messages: matching }));
    expect((await adapter.read(id)).turns?.at(-1)?.task.historyOnly).toBeUndefined();
    await adapter.send(id, 'Continue after restoring history');
    await vi.waitFor(
      async () => {
        const turns = (await adapter.read(id)).turns!;
        expect(turns).toHaveLength(3);
        expect(turns.at(-1)?.task.status).toBe('done');
      },
      { timeout: 5000 },
    );
    expect(JSON.parse(await readFile(calls, 'utf8'))).toMatchObject({
      session_id: sessionId,
      question: 'Continue after restoring history',
    });
  } finally {
    adapter.close();
    await rm(home, { recursive: true, force: true });
  }
});

it('refreshes the native tail after a Work continuation and keeps archived turns read-only when the source disappears', async () => {
  const { home, directory, marker, file } = await setup();
  const sessionId = randomUUID();
  const source = file(sessionId);
  const adapter = googleCLIAdapters(
    home,
    path.join(home, 'managed'),
    process.execPath,
    [home],
    '',
    home,
  )[1];
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(marker, directory);
    const calls = await installFixtureCLI(home);
    adapter.permissionMode = () => 'full-access';
    const archive = { sessionId, startTime, lastUpdated, messages };
    await writeFile(source, JSON.stringify(archive));
    const [task] = (await adapter.discover()).tasks;
    const id = task.nativeId!;
    const selected = new Set([id]);
    expect(task.supportsTurnTarget).toBe(false);
    await expect(adapter.send(id, 'Bound answer', { inputTurnId: task.latestTurnId! }))
      .rejects.toMatchObject({ status: 409, body: expect.stringContaining('work_turn_unsupported') });
    await expect(readFile(calls)).rejects.toMatchObject({ code: 'ENOENT' });
    await adapter.send(id, 'Work follow-up');
    await vi.waitFor(
      async () => expect((await adapter.read(id)).turns?.at(-1)?.task.status).toBe('done'),
      { timeout: 5000 },
    );
    const workMessages = [
      ...messages,
      { type: 'user', content: 'Work follow-up' },
      { type: 'gemini', content: 'Continued' },
    ];
    await writeFile(source, JSON.stringify({ ...archive, messages: workMessages }));
    const saved = (await adapter.read(id)).turns!;
    expect(saved).toHaveLength(2);
    expect((await adapter.list(selected)).tasks[0].supportsTurnTarget).toBe(false);
    await expect(adapter.send(id, 'Replay', saved[1].task.id))
      .rejects.toMatchObject({ status: 409, body: expect.stringContaining('work_turn_unsupported') });
    expect(JSON.parse(await readFile(calls, 'utf8')).question).toBe('Work follow-up');
    const nativeMessages = [
      ...workMessages,
      { type: 'user', content: 'Native follow-up' },
      { type: 'gemini', content: 'New native answer' },
    ];
    await writeFile(source, JSON.stringify({ ...archive, messages: nativeMessages }));
    expect((await adapter.list(selected)).tasks).toMatchObject([
      { id: task.id, turns: 3, resultPreview: 'New native answer' },
    ]);
    const refreshed = (await adapter.read(id)).turns!;
    expect(refreshed.slice(0, 2)).toEqual(saved);
    expect(refreshed[2].task.userMessage).toBe('Native follow-up');
    expect(refreshed[2].steps.at(-1)?.output).toBe('New native answer');
    expect((await adapter.read(id)).turns).toHaveLength(3);

    await rm(source);
    const [archived] = (await adapter.list(selected)).tasks;
    expect(archived).toMatchObject({
      id: task.id,
      historyOnly: true,
      turns: 2,
      resultPreview: 'Continued',
    });
    const turns = (await adapter.read(id)).turns!;
    expect(turns.map(({ task }) => task.id)).toEqual(saved.map(({ task }) => task.id));
    expect(turns.at(-1)?.task.historyOnly).toBe(true);
    expect(turns.at(-1)?.steps).toEqual(saved.at(-1)?.steps);
    await expect(adapter.send(id, 'Must not start a new chat')).rejects.toMatchObject({
      status: 409,
    });
    expect(JSON.parse(await readFile(calls, 'utf8')).question).toBe('Work follow-up');
  } finally {
    adapter.close();
    await rm(home, { recursive: true, force: true });
  }
});
