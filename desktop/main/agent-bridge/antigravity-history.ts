import { createReadStream } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { SceneTask, SubagentTaskDetail } from '../../shared/subagent/tasks';
import { agvExecutor } from '../../shared/work/executor';
import type { WorkProject } from '../../shared/work/types';
import { t } from '../locales/subagent';
import { historyProject } from './project-identity';
import { AgentError, agentTaskId } from './protocol';
import type { AgentSnapshot } from './types';

const historyId = /^local_([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;
const missing = () => new AgentError(t('sessionMissing', { name: agvExecutor.name }), 404);
type Turns = NonNullable<SubagentTaskDetail['turns']>;

export function isAntigravityHistoryId(id: string) {
  return historyId.test(id);
}

export function antigravitySessionId(id: string) {
  const match = historyId.exec(id);
  if (!match) throw missing();
  return match[1];
}

function workspace(value: unknown, home: string) {
  if (typeof value !== 'string' || !value) return;
  let uris;
  try {
    uris = JSON.parse(value);
  } catch {
    return;
  }
  if (!Array.isArray(uris)) return;
  let fallback;
  for (const uri of uris) {
    if (typeof uri !== 'string' || !uri.startsWith('file:///')) continue;
    let directory;
    try {
      directory = path.normalize(fileURLToPath(uri));
    } catch {
      continue;
    }
    if (/\p{Cc}/u.test(directory)) continue;
    if (!fallback || fallback === home) fallback = directory;
    // ACP can record both its temporary launch directory and the user's project.
    if (
      directory !== home &&
      !directory.startsWith(tmpdir() + path.sep) &&
      !/^\/(private\/)?(tmp|var\/folders)\//.test(directory)
    )
      return directory;
  }
  return fallback;
}

function optionalFile(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  return undefined;
}

async function summaries(root: string, ids?: string[]) {
  const file = path.join(root, 'conversation_summaries.db');
  if (!(await lstat(file).catch(optionalFile))?.isFile()) return [];
  const url = pathToFileURL(file);
  // Reading a closed WAL-mode database must not create -shm/-wal sidecars.
  if (!(await lstat(file + '-wal').catch(optionalFile))?.size) url.search = '?immutable=1';
  const db = new DatabaseSync(url.href, { readOnly: true });
  try {
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(conversation_summaries)')
        .all()
        .map((row) => row.name),
    );
    if (!columns.has('conversation_id') || !columns.has('last_modified_time')) return [];
    const fields = [
      'conversation_id',
      'last_modified_time',
      'workspace_uris',
      'title',
      'preview',
      'parent_conversation_id',
      'nesting_depth',
      'not_fully_idle',
      'killed',
    ].filter((name) => columns.has(name));
    const query = db.prepare(
      'SELECT ' +
        fields.join(',') +
        ' FROM conversation_summaries' +
        (ids ? ' WHERE conversation_id IN (SELECT value FROM json_each(?))' : ''),
    );
    return ids ? query.all(JSON.stringify(ids)) : query.all();
  } finally {
    db.close();
  }
}

// The main app also indexes CLI conversations. Prefer a single copy of a transcript.
async function transcripts(root: string, uuid: string) {
  const logs = path.join(root, 'brain', uuid, '.system_generated', 'logs');
  const files = await readdir(logs, { withFileTypes: true }).catch(optionalFile);
  if (!files) return [];
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
    if (files.some((file) => file.name === name && file.isFile())) return [path.join(logs, name)];
  }
  if (!files.some((file) => file.name === 'chunks' && file.isDirectory())) return [];
  for (const kind of ['transcript_full', 'transcript']) {
    const folder = path.join(logs, 'chunks', kind);
    const chunks = await readdir(folder, { withFileTypes: true }).catch(optionalFile);
    if (!chunks) continue;
    const parts = chunks
      .filter((file) => file.isFile() && file.name.endsWith('.jsonl'))
      .map((file) => file.name);
    if (parts.length)
      return parts
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .map((name) => path.join(folder, name));
  }
  return [];
}

async function* transcriptBytes(files: string[]) {
  // Chunk boundaries can fall inside a UTF-8 character or a JSON record.
  for (const file of files) yield* createReadStream(file);
}

async function readTurns(session: SceneTask, files: string[]) {
  const turns: Turns = [];
  if (!files.length) return turns;
  const lines = createInterface({
    input: Readable.from(transcriptBytes(files)),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof row?.content !== 'string' || !row.content.trim() || !/^\d+$/.test(row.step_index))
      continue;
    const at = Date.parse(row.created_at) || session.createdAt;
    if (
      (row.source === 'USER_EXPLICIT' || row.source === 'USER') &&
      (row.type === 'USER_INPUT' || row.type === 'REQUEST')
    ) {
      const text = row.content.split('<ADDITIONAL_METADATA>', 1)[0];
      const input = (/<USER_REQUEST>([\s\S]*)<\/USER_REQUEST>/.exec(text)?.[1] ?? text).trim();
      if (!input) continue;
      turns.push({
        task: {
          ...session,
          id: session.id + ':' + row.step_index,
          createdAt: at,
          endedAt: undefined,
          status: 'unknown',
          userMessage: input,
        },
        steps: [{ kind: 'started', at, input }],
      });
    } else if (row.source === 'MODEL' && row.type === 'PLANNER_RESPONSE') {
      const turn = turns.at(-1);
      if (!turn) continue;
      const last = turn.steps.at(-1);
      if (last?.kind === 'message') last.phase = 'commentary';
      turn.steps.push({ kind: 'message', at, phase: 'final_answer', output: row.content });
      turn.task.endedAt = at;
      turn.task.status = row.status === 'ERROR' ? 'failed' : 'done';
    }
  }
  return turns;
}

export function antigravityHistory(home = homedir()) {
  async function sessions(ids?: Set<string>, exclude?: Set<string>) {
    const selected = ids && [...ids].filter(isAntigravityHistoryId).map(antigravitySessionId);
    const rows = new Map<string, { task: SceneTask; project?: WorkProject; files: string[] }>();
    if (selected && !selected.length) return rows;
    for (const folder of ['antigravity-cli', 'antigravity', 'antigravity-ide']) {
      const root = path.join(home, '.gemini', folder);
      const index = await summaries(root, selected);
      for (const row of index) {
        const session = row.conversation_id;
        if (
          typeof session !== 'string' ||
          exclude?.has(session) ||
          row.parent_conversation_id ||
          row.nesting_depth
        )
          continue;
        const id = 'local_' + session;
        const existing = rows.get(id);
        if (!isAntigravityHistoryId(id) || existing?.files.length) continue;
        const brief = [row.title, row.preview].find(
          (value) => typeof value === 'string' && value.trim(),
        );
        const at = Date.parse(String(row.last_modified_time));
        if (typeof brief !== 'string' || !Number.isFinite(at)) continue;
        const files = await transcripts(root, session);
        if (existing && !files.length) continue;
        // An open session can flush its last text after the summary timestamp advances.
        const tail = files.at(-1);
        const revision = tail && (await lstat(tail).catch(optionalFile));
        const workdir = workspace(row.workspace_uris, home);
        const project = workdir ? historyProject(agvExecutor.id, workdir, at) : undefined;
        // Deleted temporary projects can still have readable local transcripts.
        const canOpen =
          folder === 'antigravity-cli' &&
          workdir &&
          (await stat(workdir).then(
            (info) => info.isDirectory(),
            () => false,
          ));
        const task: SceneTask = {
          id: agentTaskId(agvExecutor.id, id),
          nativeId: id,
          session,
          executor: agvExecutor.id,
          sceneId: '',
          status: row.killed ? 'cancelled' : row.not_fully_idle ? 'unknown' : 'done',
          brief: brief.trim().slice(0, 200),
          workdir,
          projectId: project?.id,
          historyOnly: true,
          ...(!files.length && { historySummary: true }),
          ...(canOpen && {
            nativeOpen: { label: t('openAntigravitySession'), target: 'history' as const },
          }),
          createdAt: at,
          activityRevision: revision
            ? [row.last_modified_time, files.length, revision.mtimeMs, revision.size].join(':')
            : String(row.last_modified_time),
        };
        rows.set(id, { task, project, files });
      }
    }
    return rows;
  }
  return {
    async list(ids?: Set<string>, exclude?: Set<string>): Promise<AgentSnapshot> {
      const projects = new Map<string, WorkProject>();
      const tasks = [];
      for (const { task, project } of (await sessions(ids, exclude)).values()) {
        if (project) projects.set(project.id, project);
        tasks.push(task);
      }
      tasks.sort((a, b) => b.createdAt - a.createdAt);
      return { projects: [...projects.values()], tasks };
    },
    async read(id: string): Promise<SubagentTaskDetail> {
      const source = (await sessions(new Set([id]))).get(id);
      if (!source) throw missing();
      const { task, files } = source;
      const turns = await readTurns(task, files);
      if (!turns.length)
        turns.push({
          task: {
            ...task,
            id: task.id + ':summary',
            historySummary: true,
            userMessage: task.brief,
          },
          steps: [],
        });
      return { taskId: task.id, steps: [], turns };
    },
  };
}
