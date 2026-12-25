import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { SceneTask, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkProject } from '../../shared/work/types';
import { claudeExecutor } from '../../shared/work/executor';
import { t } from '../locales/subagent';
import { historyProject } from './project-identity';
import { AgentError, agentTaskId } from './protocol';

const transcriptName = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.jsonl$/i;
const injected =
  /^<(?:local-command-(?:caveat|stdout|stderr)|command-(?:name|message|args)|system-reminder|task-notification|teammate-message|bash-(?:input|stdout|stderr))\b/;
type Turns = NonNullable<SubagentTaskDetail['turns']>;
type Summary = { task: SceneTask; project?: WorkProject };

async function entries(directory: string) {
  return readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}

// Only project bucket roots contain primary sessions. Nested transcripts belong to subagents.
// Keep the native UUID out of the writable Work session namespace.
export class ClaudeHistory {
  private projects = path.join(
    process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
    'projects',
  );
  private summaries = new Map<string, Summary & { file: string }>();

  constructor(private records: string) {}

  private async files(ids?: Set<string>) {
    const files = new Map<string, string>();
    const knownBuckets = new Set<string>();
    const known =
      ids &&
      [...ids].every((id) => {
        const saved = this.summaries.get(id);
        if (!saved) return false;
        knownBuckets.add(path.dirname(saved.file));
        return true;
      });
    const managed = new Set((await entries(this.records)).map((entry) => entry.name));
    for (const bucket of await entries(this.projects)) {
      if (!bucket.isDirectory()) continue;
      const folder = path.join(this.projects, bucket.name);
      if (known && !knownBuckets.has(folder)) continue;
      for (const file of await entries(folder)) {
        if (!file.isFile()) continue;
        const uuid = file.name.match(transcriptName)?.[1];
        if (!uuid || managed.has(uuid + '.json')) continue;
        const id = 'history_' + uuid;
        if (ids && !ids.has(id)) continue;
        files.set(id, path.join(folder, file.name));
      }
    }
    for (const id of ids ?? this.summaries.keys()) if (!files.has(id)) this.summaries.delete(id);
    return files;
  }

  async list(ids?: Set<string>) {
    const tasks: SceneTask[] = [];
    const projects = new Map<string, WorkProject>();
    if (ids && !ids.size) return { tasks, projects: [] };
    const files = await this.files(ids);
    for (const [id, file] of files) {
      const summary = await this.parse(file, id).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'EACCES' && error.code !== 'EPERM')
          throw error;
      });
      if (!summary) continue;
      const { task, project } = summary;
      if (project) projects.set(project.id, project);
      tasks.push(task);
    }
    tasks.sort((a, b) => (b.endedAt || b.createdAt) - (a.endedAt || a.createdAt));
    return { projects: [...projects.values()], tasks };
  }

  async read(id: string): Promise<SubagentTaskDetail> {
    const file = (await this.files(new Set([id]))).get(id);
    const turns: Turns = [];
    const session = file && (await this.parse(file, id, turns));
    if (!session) throw new AgentError(t('sessionMissing', { name: claudeExecutor.name }), 404);
    return { taskId: session.task.id, steps: [], turns };
  }

  // Stream JSONL. Keep only a summary during discovery and never import tool payloads, images
  // or private reasoning. A trailing partial line will become visible after the next write.
  private async parse(file: string, id: string, turns?: Turns): Promise<Summary | undefined> {
    const { size, mtimeMs } = await stat(file);
    const revision = size + ':' + mtimeMs;
    const cached = this.summaries.get(id);
    if (!turns && cached?.file === file && cached.task.activityRevision === revision) return cached;
    const taskId = agentTaskId(claudeExecutor.id, id);
    const session = path.basename(file, '.jsonl');
    const bucket = path.basename(path.dirname(file));
    let cwd = '',
      matched = false,
      title = '',
      generated = '',
      first = '',
      count = 0,
      createdAt = 0;
    let current: Turns[number] | undefined;
    const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        !row ||
        row.isSidechain ||
        row.isMeta ||
        row.isSecret ||
        row.isSynthetic ||
        row.isApiErrorMessage ||
        row.isCompactSummary ||
        row.parentToolUseId ||
        row.parent_tool_use_id ||
        (row.sessionId && row.sessionId !== session)
      )
        continue;
      if (row.type === 'custom-title' && typeof row.customTitle === 'string')
        title = row.customTitle.trim();
      if (row.type === 'ai-title' && typeof row.aiTitle === 'string')
        generated = row.aiTitle.trim();
      if (row.type !== 'assistant' && row.type !== 'user') continue;
      if (
        !matched &&
        typeof row.cwd === 'string' &&
        path.isAbsolute(row.cwd) &&
        !/\p{Cc}/u.test(row.cwd)
      ) {
        cwd = path.normalize(row.cwd);
        matched = [cwd, cwd.normalize('NFC')].some(
          (value) => value.replace(/[^a-zA-Z0-9]/g, '-') === bucket,
        );
      }
      const message = row.message;
      if (
        message?.model === '<synthetic>' ||
        message?.isSecret ||
        (message?.role && message.role !== row.type)
      )
        continue;
      const blocks = message?.content;
      if (
        row.type === 'user' &&
        Array.isArray(blocks) &&
        blocks.some((part) => part?.type === 'tool_result')
      )
        continue;
      const text = (
        typeof blocks === 'string'
          ? blocks
          : Array.isArray(blocks)
            ? blocks
                .filter(
                  (part) =>
                    part?.type === 'text' && !part.isSecret && typeof part.text === 'string',
                )
                .map((part) => part.text)
                .join('\n')
            : ''
      ).trim();
      const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) || mtimeMs : mtimeMs;
      if (row.type === 'user') {
        if (!text || injected.test(text)) continue;
        if (!count) {
          createdAt = at;
          first = text.split('\n', 1)[0];
        }
        count++;
        const uuid =
          typeof row.uuid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(row.uuid)
            ? row.uuid
            : count;
        current = {
          task: {
            id: taskId + ':' + uuid,
            executor: claudeExecutor.id,
            nativeId: id,
            session,
            sceneId: '',
            historyOnly: true,
            createdAt: at,
            status: 'unknown',
            ...(turns && { userMessage: text }),
          },
          steps: turns ? [{ at, kind: 'started', input: text }] : [],
        };
        turns?.push(current);
      } else if (current) {
        const tool = Array.isArray(blocks) && blocks.some((block) => block?.type === 'tool_use');
        if (!text && !tool) continue;
        current.task.status = tool ? 'unknown' : 'done';
        current.task.endedAt = tool ? undefined : at;
        if (turns) {
          const prior = current.steps.at(-1);
          if (prior?.kind === 'message') prior.phase = 'commentary';
          if (text)
            current.steps.push({
              kind: 'message',
              at,
              output: text,
              phase: tool ? 'commentary' : 'final_answer',
            });
        }
      }
    }
    if (!current) return;
    const project = cwd ? historyProject(claudeExecutor.id, cwd, createdAt) : undefined;
    const task: SceneTask = {
      ...current.task,
      id: taskId,
      createdAt,
      turns: count,
      latestTurnId: current.task.id,
      activityRevision: revision,
      brief: (title || generated || first).slice(0, 200),
      projectId: project?.id,
      workdir: cwd || undefined,
    };
    if (!turns) this.summaries.set(id, { task, project, file });
    return { task, project };
  }
}
