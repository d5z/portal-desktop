import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { SceneTask, SubagentTaskDetail } from '../../shared/subagent/tasks';
import { geminiExecutor } from '../../shared/work/executor';
import { workDirectoryKey } from '../../shared/work/domain';
import type { WorkProject } from '../../shared/work/types';
import { t } from '../locales/subagent';
import { matchesCliPrompt, type CliFile } from './attachments';
import { historyProject } from './project-identity';
import { AgentError, agentTaskId } from './protocol';
import type { AgentSnapshot } from './types';

const historyId = /^history_([0-9a-f]{16})_([a-zA-Z0-9_-]{1,128})$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const missing = () => new AgentError(t('sessionMissing', { name: geminiExecutor.name }), 404);

export function isGeminiHistoryId(id: string) {
  return historyId.test(id);
}

export function geminiSessionId(id: string) {
  const match = historyId.exec(id);
  if (!match) throw missing();
  return match[2];
}

type Row = Record<string, unknown>;
type Turns = NonNullable<SubagentTaskDetail['turns']>;
type Message = { type: 'user' | 'gemini' | 'error'; text: string; at: unknown };

/** Return the verified Work ledger plus any new native turns. A missing or
 * rewritten completed turn leaves the archived conversation read-only. */
export function mergeGeminiHistory(
  saved: Turns,
  native: Turns,
  files?: Record<string, CliFile[]>,
): Turns | undefined {
  const last = saved.at(-1);
  if (!last || !native.length) return;
  const { nativeId, workdir } = last.task;
  if (!nativeId || !workdir || !isGeminiHistoryId(nativeId)) return;
  if (
    native.some(
      ({ task }) =>
        task.nativeId !== nativeId ||
        !task.workdir ||
        workDirectoryKey(task.workdir) !== workDirectoryKey(workdir),
    )
  )
    return;
  let cursor = 0;
  for (const { task, steps } of saved) {
    const matched = native[cursor];
    const promptMatches = matchesCliPrompt(
      matched?.task.userMessage,
      task.userMessage ?? '',
      files?.[task.id] ?? [],
      true,
    );
    // Launch failures and cancellations can leave a Work receipt without a CLI turn.
    if (task.status !== 'done') {
      if (matched?.task.status === task.status && promptMatches) cursor++;
      continue;
    }
    if (matched?.task.status !== 'done' || !matched.task.userMessage || !promptMatches) return;
    const answer = steps.findLast((s) => s.kind === 'message')?.output?.trim();
    if (!answer || matched.steps.at(-1)?.output !== answer) return;
    cursor++;
  }
  if (cursor === native.length) return saved;
  if (last.task.status === 'done') return [...saved, ...native.slice(cursor)];
}

function object(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parse(line: string): Row | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (object(value)) return value;
  } catch {
    // A live append may end with an incomplete line.
  }
}

function visibleText(value: unknown) {
  return (Array.isArray(value) ? value : [value])
    .map((part) => {
      if (typeof part === 'string') return part;
      if (object(part) && !part.thought && typeof part.text === 'string') return part.text;
      return '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

function timestamp(value: unknown, fallback: number) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : fallback;
}

// Gemini 0.7x appends message replacements under the same ID and uses $set
// for metadata. Older CLIs rewrite a single JSON document with a messages array.
async function transcript(file: string) {
  let metadata: Row | undefined;
  let contextRoot: string | undefined;
  let incomplete = false;
  let awaitingTool = false;
  const messages = new Map<string | number, Message>();
  function consume(row: Row) {
    if (row.type !== 'user' && row.type !== 'gemini' && row.type !== 'error') return;
    const text = row.type === 'error' ? '' : visibleText(row.displayContent ?? row.content);
    if (row.type === 'user' && text.startsWith('<session_context>')) {
      contextRoot ??= /\*\*Workspace Directories:\*\*\s*\n\s*- (.+)/.exec(text)?.[1].trim();
      return;
    }
    awaitingTool = row.type === 'gemini' && Array.isArray(row.toolCalls) && !!row.toolCalls.length;
    if (row.type !== 'error' && !text) return;
    const key = typeof row.id === 'string' && row.id ? row.id : messages.size;
    messages.set(key, { type: row.type, text, at: row.timestamp });
  }

  if (file.endsWith('.jsonl')) {
    const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
    for await (const line of lines) {
      const row = parse(line);
      if (!row) {
        if (line.trim()) incomplete = true;
        continue;
      }
      if (!metadata && typeof row.sessionId === 'string') metadata = row;
      if (metadata && object(row.$set) && row.$set.lastUpdated)
        metadata.lastUpdated = row.$set.lastUpdated;
      consume(row);
    }
  } else {
    metadata = parse(await readFile(file, 'utf8'));
    if (!Array.isArray(metadata?.messages)) return;
    for (const row of metadata.messages) if (object(row)) consume(row);
  }
  if (!metadata || metadata.kind === 'subagent') return;
  return { metadata, contextRoot, messages, incomplete: incomplete || awaitingTool };
}

function conversationTurns(
  id: string,
  messages: Iterable<Message>,
  started: number,
  workdir?: string,
) {
  const turns: Turns = [];
  for (const { type, text, at } of messages) {
    const turn = turns.at(-1);
    const time = timestamp(at, turn?.task.createdAt ?? started);
    if (type === 'user') {
      const task: SceneTask = {
        id: agentTaskId(geminiExecutor.id, id) + ':history-' + turns.length,
        nativeId: id,
        executor: geminiExecutor.id,
        session: id,
        sceneId: '',
        workdir,
        createdAt: time,
        status: 'unknown',
        brief: text.split('\n', 1)[0].slice(0, 240),
        userMessage: text,
      };
      turns.push({ task, steps: [{ kind: 'started', at: time, input: text }] });
    } else if (turn) {
      turn.task.endedAt = time;
      turn.task.status = type === 'error' ? 'failed' : 'done';
      if (type === 'gemini') turn.steps.push({ kind: 'message', at: time, output: text });
    }
  }
  return turns;
}

async function projectRoots(base: string) {
  const roots = new Map<string, string>();
  const registry = parse(await readFile(path.join(base, 'projects.json'), 'utf8').catch(() => ''));
  if (object(registry?.projects)) {
    for (const [directory, slug] of Object.entries(registry.projects)) {
      if (typeof slug === 'string' && path.isAbsolute(directory)) roots.set(slug, directory);
    }
  }
  return roots;
}

/** No path supplied by a task ID, a transcript or the project registry is opened. */
export function geminiHistory(home = process.env.GEMINI_CLI_HOME || homedir()) {
  const base = path.join(home, '.gemini');
  const tmp = path.join(base, 'tmp');
  // Polling only needs the summary. Detail and continuation re-read the actual transcript.
  const summaries = new Map<string, { revision: string; task: SceneTask }>();

  async function scan(ids?: Set<string>, exclude?: Set<string>, readTurns = false) {
    let detail: Turns | undefined;
    const tasks = new Map<string, SceneTask>();
    const projects = new Map<string, WorkProject>();
    const register = (directory: string, createdAt: number) => {
      const project = historyProject(geminiExecutor.id, directory, createdAt);
      const old = projects.get(project.id);
      if (!old || createdAt < old.createdAt) projects.set(project.id, project);
      return project.id;
    };
    const selected = ids && [...ids].filter(isGeminiHistoryId);
    if (selected && !selected.length) return { tasks: [], projects: [], detail };
    const roots = await projectRoots(base);
    const folders = await readdir(tmp, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      },
    );
    for (const entry of folders) {
      if (!entry.isDirectory()) continue;
      const prefix = 'history_' + hash(entry.name).slice(0, 16) + '_';
      const wanted = selected?.filter((id) => id.startsWith(prefix));
      if (wanted && !wanted.length) continue;
      const folder = path.join(tmp, entry.name);
      const marker = path.join(folder, '.project_root');
      const info = await lstat(marker).catch(() => undefined);
      const root = info?.isFile() ? (await readFile(marker, 'utf8').catch(() => '')).trim() : '';
      const registered = roots.get(entry.name);
      const directory = path.isAbsolute(root) ? root : registered;
      const conflict =
        directory && registered && workDirectoryKey(registered) !== workDirectoryKey(directory);
      if (!ids && directory && !conflict) register(directory, info?.mtimeMs ?? 0);
      const chats = path.join(folder, 'chats');
      if (!(await lstat(chats).catch(() => undefined))?.isDirectory()) continue;
      for (const file of await readdir(chats, { withFileTypes: true }).catch(() => [])) {
        if (!file.isFile() || !/^session-.*\.jsonl?$/.test(file.name)) continue;
        const shortId = /-([a-f0-9]{8})\.jsonl?$/i.exec(file.name)?.[1];
        if (wanted && shortId && !wanted.some((id) => geminiSessionId(id).startsWith(shortId)))
          continue;
        const filename = path.join(chats, file.name);
        const info = await lstat(filename).catch(() => undefined);
        if (!info?.isFile()) continue;
        const revision = JSON.stringify([
          info.mtimeMs,
          info.ctimeMs,
          info.size,
          directory,
          conflict,
        ]);
        const cached = summaries.get(filename);
        if (!readTurns && ids && cached?.revision === revision) {
          const { task } = cached;
          if (!ids.has(task.nativeId!) || exclude?.has(geminiSessionId(task.nativeId!))) continue;
          if ((tasks.get(task.id)?.lastActivityAt ?? -1) >= task.lastActivityAt!) continue;
          if (task.projectId && task.workdir) register(task.workdir, task.createdAt);
          tasks.set(task.id, task);
          continue;
        }
        const history = await transcript(filename).catch(() => undefined);
        if (!history) continue;
        const { metadata, contextRoot, messages } = history;
        const native = metadata.sessionId;
        if (typeof native !== 'string' || exclude?.has(native)) continue;
        if (shortId && !native.startsWith(shortId)) continue;
        const id = prefix + native;
        if (!isGeminiHistoryId(id) || (ids && !ids.has(id))) continue;
        const taskId = agentTaskId(geminiExecutor.id, id);
        const workdir =
          directory ?? (contextRoot && path.isAbsolute(contextRoot) ? contextRoot : undefined);
        const started = timestamp(metadata.startTime, info.mtimeMs);
        const turns = conversationTurns(id, messages.values(), started, workdir);
        const last = turns.at(-1);
        if (!last) continue;
        if (history.incomplete) {
          last.task.status = 'unknown';
          delete last.task.endedAt;
        }
        const updated = timestamp(metadata.lastUpdated, info.mtimeMs);
        if ((tasks.get(taskId)?.lastActivityAt ?? -1) >= updated) continue;
        const projectId = workdir && !conflict ? register(workdir, started) : undefined;
        // Gemini has no ownership signal for an active CLI. Never resume by index,
        // by an unverified context path or while the latest question still lacks an answer.
        const canResume =
          uuid.test(native) &&
          !!directory &&
          !conflict &&
          last.task.status !== 'unknown' &&
          (metadata.projectHash === undefined || metadata.projectHash === hash(directory)) &&
          (!contextRoot || workDirectoryKey(contextRoot) === workDirectoryKey(directory));
        for (const { task, steps } of turns) {
          task.projectId = projectId;
          if (!canResume) task.historyOnly = true;
          const answer = steps.at(-1)!;
          if (task.status === 'done') answer.phase = 'final_answer';
        }
        const first = turns[0].task;
        const summary: SceneTask = {
          ...last.task,
          id: taskId,
          supportsTurnTarget: false,
          createdAt: first.createdAt,
          brief: first.brief,
          userMessage: undefined,
          latestTurnId: last.task.id,
          turns: turns.length,
          lastActivityAt: updated,
          activityRevision: info.mtimeMs + ':' + info.size,
          resultPreview:
            last.task.status === 'done' ? last.steps.at(-1)?.output?.slice(0, 500) : undefined,
          nativeOpen: { label: t('openExecutionChat'), target: 'work' },
        };
        tasks.set(taskId, summary);
        if (ids && !readTurns) summaries.set(filename, { revision, task: summary });
        if (readTurns) detail = turns;
      }
    }
    return {
      tasks: [...tasks.values()].sort((a, b) => b.createdAt - a.createdAt),
      projects: [...projects.values()],
      detail,
    };
  }

  return {
    async list(ids?: Set<string>, exclude?: Set<string>): Promise<AgentSnapshot> {
      const { tasks, projects } = await scan(ids, exclude);
      return { tasks, projects };
    },
    async read(id: string) {
      const { tasks, detail } = await scan(new Set([id]), undefined, true);
      if (!detail) throw missing();
      return { taskId: tasks[0].id, steps: [], turns: detail };
    },
  };
}
