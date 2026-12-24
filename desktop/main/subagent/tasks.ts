import { t } from '../locales/subagent';
import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import path from 'node:path';
import { executorFailure } from '../agent-bridge/protocol';
import { redactSubagentText } from './activity';
import {
  CALLBACK_STATES,
  isFileStep,
  PORTAL_TASK_STATUSES,
  type SceneTask,
} from '../../shared/subagent/tasks';

const statuses = new Set(PORTAL_TASK_STATUSES);
export function publicSceneTasks(
  document: unknown,
  scenes: Set<string>,
  secrets: string[] = [],
  subject?: string,
  all = false,
): SceneTask[] {
  const tasks = (document as { tasks?: unknown })?.tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks
    .filter(
      (task) =>
        task &&
        typeof task.task_id === 'string' &&
        // An unowned legacy row is never evidence for a managed connection.
        (task.permission_subject ?? undefined) === subject &&
        (task.scene_id == null ||
          task.scene_id === '' ||
          (typeof task.scene_id === 'string' && scenes.has(task.scene_id))) &&
        (statuses.has(task.status) || task.status === 'waiting_approval') &&
        Number.isFinite(task.created_ms),
    )
    .slice(all ? 0 : -200)
    .map((task) => ({
      ...(task.scene_id && CALLBACK_STATES.includes(task.callback)
        ? {
            callback: task.callback,
            ...(task.status === 'done' && typeof task.result_head === 'string'
              ? { resultPreview: redactSubagentText(task.result_head, secrets).slice(0, 2048) }
              : {}),
          }
        : {}),
      ...(subject &&
        task.permission_subject === subject &&
        task.native_session === true &&
        (['running', 'waiting_approval'].includes(task.status) ||
          (task.status === 'interrupted' && task.paused_for_move === true)) && {
          canMoveWorkspace: true as const,
        }),
      ...(subject && task.permission_subject === subject && Array.isArray(task.checkpoint?.progress)
        ? {
            fileProgress: (task.checkpoint.progress as unknown[])
              .filter(isFileStep)
              .map(({ id, name, outcome }) => ({
                id,
                name: redactSubagentText(path.basename(name), secrets),
                outcome,
              })),
          }
        : {}),
      id: task.task_id.slice(0, 256),
      ...(typeof task.modelSelection?.provider === 'string' &&
      typeof task.modelSelection.model === 'string'
        ? {
            modelSelection: {
              provider: task.modelSelection.provider,
              model: task.modelSelection.model,
            },
          }
        : {}),
      ...(typeof task.workdir === 'string' ? { workdir: task.workdir } : {}),
      ...(typeof task.parent_task_id === 'string' ? { parentTaskId: task.parent_task_id } : {}),
      ...(typeof task.user_message === 'string'
        ? { userMessage: redactSubagentText(task.user_message, secrets) }
        : {}),
      ...(typeof task.session === 'string' ? { session: task.session } : {}),
      sceneId: task.scene_id || '',
      // A suspended step holds no executor slot and has no terminal result.
      status: task.status === 'waiting_approval' ? 'queued' : task.status,
      ...(task.status === 'waiting_approval' && { waitingApproval: true }),
      createdAt: task.created_ms,
      endedAt: Number.isFinite(task.ended_ms) ? task.ended_ms : undefined,
      ...(typeof task.brief_head === 'string'
        ? { brief: redactSubagentText(task.brief_head, secrets).slice(0, 200) }
        : {}),
      ...(Number.isSafeInteger(task.turns) && task.turns >= 0 ? { turns: task.turns } : {}),
      ...(task.status === 'failed'
        ? taskFailure(String(task.error || '').trim(), secrets)
        : {
            error:
              task.status === 'interrupted'
                ? task.paused_for_move === true
                  ? t('pausedForMove')
                  : t('interrupted')
                : task.status === 'timeout'
                  ? t('taskTimeout')
                  : undefined,
          }),
    }));
}

// Work must not infer whether to retry from translated text. Keep raw diagnostics in Portal.
function taskFailure(raw: string, secrets: string[]): Pick<SceneTask, 'error' | 'executorFailure'> {
  const http = raw.match(/^(?:HTTP\s+)?([45]\d\d)\b[:\s-]*/i);
  const status = http?.[1];
  if (/^subagent exited without a status/i.test(raw)) return { error: t('executorExited') };
  const idle = raw.match(/^The model made no progress for (\d+) seconds/i);
  if (idle) return { error: t('idle', { seconds: idle[1] }) };
  if (/^Context overflow recovery failed after one/i.test(raw))
    return { error: t('contextTooLong') };
  if (/^(Auto-compaction failed|Context overflow recovery failed):/i.test(raw))
    return { error: t('compressionFailed') };
  if (/oversized batch of unexecuted web calls/i.test(raw)) return { error: t('webBatchFailed') };
  if (/parallel_tool_calls/i.test(raw)) return { error: t('parallelToolsRejected') };
  if (/returned tool protocol as final text again/i.test(raw))
    return { error: t('toolProtocolFailed') };
  if (/reached its output limit again/i.test(raw)) return { error: t('outputExhausted') };
  if (/exact token repetition/i.test(raw)) return { error: t('repeatedOutput') };
  if (/Local Pi request exceeds/i.test(raw)) return { error: t('requestLimit') };
  if (
    /不支持图片输入|(?:does not support|unsupported|not supported|only supports text).{0,60}(?:image|visual)|(?:image|image_url|visual).{0,60}(?:not supported|unsupported|not allowed)/i.test(
      raw,
    )
  )
    return { error: t('imageUnsupported') };
  if (status === '413') return { error: t('payloadTooLarge') };
  if (status === '401') return { error: t('unauthorized') };
  if (status === '403') return { error: t('forbidden') };
  if (status === '429') return { error: t('httpRateLimit'), executorFailure: true };
  if (/rate[ _-]?limit/i.test(raw)) return { error: t('rateLimit'), executorFailure: true };
  if (/context[ _-]?length|maximum context|too many tokens/i.test(raw))
    return { error: t('contextOverflow') };
  if (status === '404') return { error: t('notFound') };
  if (/Configured model .* was not found/i.test(raw))
    return { error: t('modelMissing'), executorFailure: true };
  if (/^(terminated|connection (?:reset|closed))$/i.test(raw.trim()))
    return { error: t('streamDisconnected') };
  let detail = raw.slice(http?.[0].length ?? 0);
  if (detail.startsWith('{')) {
    try {
      const body = JSON.parse(detail);
      detail = body?.error?.message ?? body?.message ?? body?.error ?? '';
    } catch {
      detail = '';
    }
  }
  const reason =
    typeof detail === 'string' && !/^[<\[{]/.test(detail)
      ? redactSubagentText(detail, secrets).split(/\r?\n/, 1)[0].slice(0, 240).trim()
      : '';
  const error = status
    ? t('httpError', { status, reason: reason || STATUS_CODES[status] || t('noReason') })
    : reason
      ? t('taskInterrupted', { reason })
      : t('taskStopped');
  return { error, executorFailure: executorFailure.test(reason) ? true : undefined };
}

/** Portal publishes task changes by atomically replacing ledger.json. */
export class SceneTaskObserver {
  private watchers: FSWatcher[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private file = '';
  private generation = 0;
  constructor(
    private onChange: () => void,
    private scenes: () => Set<string>,
    private secrets: () => string[] = () => [],
  ) {}
  async configure(directory?: string, subject?: string) {
    if (!directory) {
      this.close();
      this.file = '';
      return [];
    }
    const file = path.join(directory, 'ledger.json');
    if (file !== this.file || (!this.watchers.length && !this.timer)) {
      this.close();
      this.file = file;
      this.arm();
    }
    return this.read(subject);
  }
  private arm() {
    const generation = this.generation;
    const refresh = (delay: number) => {
      if (this.timer || generation !== this.generation) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        const previouslyWatching = this.watchers.length > 0;
        for (const watcher of this.watchers.splice(0)) watcher.close();
        this.arm();
        if (!previouslyWatching && !this.watchers.length) return;
        // The subscriber reads the ledger once with the current Being and scene permissions.
        this.onChange();
      }, delay);
      this.timer.unref();
    };
    // macOS directory events can miss the first rename in a newly created state
    // directory. Watch the file itself and attach to its replacement before reading.
    let target = process.platform === 'darwin' ? this.file : path.dirname(this.file);
    for (;;) {
      try {
        // Directory events also carry task-*.jsonl activity between ledger changes.
        for (const entry of target === this.file ? [target, path.dirname(target)] : [target]) {
          // Before Portal creates its state directory we may be watching a busy
          // ancestor. Only the next path component can bring the ledger closer.
          const next = path.relative(entry, this.file).split(path.sep)[0];
          const tasks = entry === path.dirname(this.file);
          const watcher = watch(entry, (_, name) => {
            if (
              !name ||
              entry === this.file ||
              name.toLowerCase() === next.toLowerCase() ||
              (tasks && /^task-.*\.jsonl$/i.test(name))
            )
              refresh(80);
          });
          this.watchers.push(watcher.on('error', () => refresh(80)));
        }
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
        if (target === this.file) {
          // The first run may create the ledger after the desktop is connected.
          refresh(500);
          return;
        }
        const parent = path.dirname(target);
        if (parent === target) return;
        target = parent;
      }
    }
  }
  async read(subject?: string, all = false) {
    try {
      return publicSceneTasks(
        JSON.parse(await readFile(this.file, 'utf8')),
        this.scenes(),
        this.secrets(),
        subject,
        all,
      );
    } catch {
      return [];
    }
  }
  close() {
    this.generation++;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const watcher of this.watchers.splice(0)) watcher.close();
  }
}
