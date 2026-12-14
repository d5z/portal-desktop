import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import path from 'node:path';
import { redactSubagentText } from './activity';
import { CALLBACK_STATES, PORTAL_TASK_STATUSES, type SceneTask } from '../../shared/subagent';

const statuses = new Set(PORTAL_TASK_STATUSES);
export function publicSceneTasks(document: unknown, scenes: Set<string>, secrets: string[] = []): SceneTask[] {
  const tasks = (document as { tasks?: unknown })?.tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks.filter(t => t && typeof t.task_id === 'string' &&
    (t.scene_id == null || t.scene_id === '' || typeof t.scene_id === 'string' && scenes.has(t.scene_id)) && statuses.has(t.status)
    && Number.isFinite(t.created_ms)).slice(-200).map(t => ({
      ...(t.scene_id && CALLBACK_STATES.includes(t.callback) ? {
        callback: t.callback,
        ...(t.status === 'done' && typeof t.result_head === 'string'
          ? { resultPreview: redactSubagentText(t.result_head, secrets).slice(0, 2048) } : {}),
      } : {}),
      id: t.task_id.slice(0, 256),
      ...(typeof t.workdir === 'string' ? { workdir: t.workdir } : {}),
      ...(typeof t.parent_task_id === 'string' ? { parentTaskId: t.parent_task_id } : {}),
      ...(typeof t.user_message === 'string' ? { userMessage: redactSubagentText(t.user_message, secrets) } : {}),
      ...(typeof t.session === 'string' ? { session: t.session } : {}), sceneId: t.scene_id || '', status: t.status,
      createdAt: t.created_ms, endedAt: Number.isFinite(t.ended_ms) ? t.ended_ms : undefined,
      ...(typeof t.brief_head === 'string' ? { brief: redactSubagentText(t.brief_head, secrets).slice(0, 200) } : {}),
      ...(Number.isSafeInteger(t.turns) && t.turns >= 0 ? { turns: t.turns } : {}),
      // Render a short reason; keep the original provider response in diagnostics.
      error: t.status === 'interrupted' ? '执行已中断，请先查看执行记录和已写入的文件，确认进度后再重试。'
        : t.status === 'timeout' ? '任务已达到执行时限。请核对已有产物，缩小剩余任务范围后再继续。'
        : t.status === 'failed' ? (() => {
        const raw = String(t.error || '').trim();
        const http = raw.match(/^(?:HTTP\s+)?([45]\d\d)\b[:\s-]*/i);
        const status = http?.[1];
        if (/^subagent exited without a status/i.test(raw)) return '执行器意外退出，未确认任务完成。请先核对执行记录和已写入的文件，再重试。';
        const idle = raw.match(/^The model made no progress for (\d+) seconds/i);
        if (idle) return `模型已连续 ${idle[1]} 秒没有返回有效内容。请检查模型连接，核对已有进度后重试。`;
        if (/^Context overflow recovery failed after one/i.test(raw)) return '压缩后仍超出模型上下文窗口。请缩短输入或将长材料放入文件，再继续执行。';
        if (/^(Auto-compaction failed|Context overflow recovery failed):/i.test(raw))
          return '上下文压缩失败，原会话已保留。请检查模型服务，核对已有进度后重试。';
        if (/oversized batch of unexecuted web calls/i.test(raw)) return '模型连续生成过多网页请求，切换为逐次检索后仍未能结束本轮。';
        if (/parallel_tool_calls/i.test(raw)) return '模型端点拒绝了逐次工具调用参数，请检查该端点的工具调用兼容性。';
        if (/returned tool protocol as final text again/i.test(raw)) return '模型在回复里写出了工具指令或报错。最后一步没有执行，任务已停止。可查看执行记录，再从已有结果重试。';
        if (/reached its output limit again/i.test(raw)) return '模型连续两次耗尽单轮输出额度，任务未能完成。';
        if (/exact token repetition/i.test(raw)) return '模型服务检测到连续重复输出，已中止本轮生成。';
        if (/Local Pi request exceeds/i.test(raw)) return '发送前检测到模型请求超过 2 MiB。请缩短本轮输入或工具参数。';
        if (/不支持图片输入|(?:does not support|unsupported|not supported|only supports text).{0,60}(?:image|visual)|(?:image|image_url|visual).{0,60}(?:not supported|unsupported|not allowed)/i.test(raw))
          return '当前模型无法接收图片。请切换支持图片的模型，或提供文字与字幕。';
        if (status === '413') return '模型服务拒绝了过大的请求（HTTP 413）。可在任务目录查看已保存的文件。';
        if (status === '401') return '模型鉴权失败（HTTP 401），请检查“模型”设置中的接口凭据。';
        if (status === '403') return '模型服务拒绝访问（HTTP 403），请检查当前凭据的模型权限。';
        if (status === '429') return '模型请求触发限流（HTTP 429），请稍后重试。';
        if (/rate[ _-]?limit/i.test(raw)) return '模型请求触发限流，请稍后重试。';
        if (/context[ _-]?length|maximum context|too many tokens/i.test(raw)) return '任务上下文超出模型窗口上限，请精简输入或新开任务';
        if (status === '404') return '所选模型或接口地址不可用（HTTP 404），请检查“模型”设置。';
        if (/Configured model .* was not found/i.test(raw)) return '找不到配置的模型，请检查“模型”设置。';
        if (/^(terminated|connection (?:reset|closed))$/i.test(raw.trim())) return '模型响应流提前断开，未收到具体的上游错误原因。';
        let detail = raw.slice(http?.[0].length ?? 0);
        if (detail.startsWith('{')) {
          try {
            const body = JSON.parse(detail);
            detail = body?.error?.message ?? body?.message ?? body?.error ?? '';
          } catch { detail = ''; }
        }
        const reason = typeof detail === 'string' && !/^[<\[{]/.test(detail)
          ? redactSubagentText(detail, secrets).split(/\r?\n/, 1)[0].slice(0, 240).trim() : '';
        if (status) return `模型服务返回错误（HTTP ${status}）：${reason || STATUS_CODES[status] || '服务未提供具体原因'}`;
        return reason ? '任务中断：' + reason : '任务已停止，执行器未返回错误原因。';
      })() : undefined,
    }));
}

/** Portal publishes task changes by atomically replacing ledger.json. */
export class SceneTaskObserver {
  private watchers: FSWatcher[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private file = '';
  private generation = 0;
  constructor(private onChange: () => void, private scenes: () => Set<string>, private secrets: () => string[] = () => []) {}
  async configure(directory?: string) {
    if (!directory) { this.close(); this.file = ''; return []; }
    const file = path.join(directory, 'ledger.json');
    if (file !== this.file || (!this.watchers.length && !this.timer)) {
      this.close(); this.file = file;
      this.arm();
    }
    return this.read();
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
          const watcher = watch(entry, () => refresh(80));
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
  async read() {
    try {
      return publicSceneTasks(JSON.parse(await readFile(this.file, 'utf8')), this.scenes(), this.secrets());
    } catch { return []; }
  }
  close() {
    this.generation++;
    clearTimeout(this.timer); this.timer = undefined;
    for (const watcher of this.watchers.splice(0)) watcher.close();
  }
}
