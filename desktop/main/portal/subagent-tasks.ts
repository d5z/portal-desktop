import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import path from 'node:path';
import { redactSubagentText } from './subagent-activity';
import { CALLBACK_STATES, type SceneTask } from '../../shared/types';

const statuses = new Set(['queued', 'running', 'done', 'failed', 'cancelled', 'interrupted', 'budget_exhausted', 'timeout']);
function firstStderrMessage(stderr: string[]) {
  // Python indents frames and source excerpts. The unindented exception after
  // the last traceback is the failure that escaped, including for chained errors.
  const groupTraceback = stderr.lastIndexOf('  + Exception Group Traceback (most recent call last):');
  const traceback = Math.max(stderr.lastIndexOf('Traceback (most recent call last):'), groupTraceback);
  if (traceback >= 0) {
    const record = stderr.slice(traceback + 1);
    // The outer ExceptionGroup record has a gutter before both frames and its summary.
    const body = traceback === groupTraceback ? record.map(line => line.replace(/^  \| /, '')) : record;
    const exception = body.find(line => /^[_\p{ID_Start}][\p{ID_Continue}]*(?:\.(?:<locals>|[_\p{ID_Start}][\p{ID_Continue}]*))*(?::|$)/u.test(line));
    if (exception) return exception;
  } else if (stderr.some(line => /^  File ".+", line \d+/.test(line))) {
    // Compile-time syntax errors can have a source location without a traceback header.
    const syntax = stderr.find(line => /^(?:SyntaxError|IndentationError|TabError):/.test(line));
    if (syntax) return syntax;
  }
  // Windows PowerShell can serialize errors from -EncodedCommand as CLIXML.
  const lines = stderr.map(line => line.trim()).flatMap(line => {
    if (line === '#< CLIXML') return [];
    if (!line.startsWith('<Objs ')) return [line];
    const errors = Array.from(line.matchAll(/<S S="Error">([^<]*)<\/S>/g), ([, text]) =>
      text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&')
        .replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))).join('\n').split(/\r?\n/);
    // Write-Error echoes the whole encoded script, then appends " : diagnostic" to its last line.
    if (errors[0]?.startsWith("$ProgressPreference = 'SilentlyContinue';")) {
      const metadata = errors.findIndex(text => /^\s*\+ CategoryInfo\s*:/.test(text));
      const record = metadata >= 0 ? errors.slice(0, metadata) : errors;
      const boundary = record.findIndex(text => text.startsWith(' : '));
      if (boundary >= 0) return [record[boundary].slice(3), ...record.slice(boundary + 1)];
      // Older engines didn't end the script with a newline. Skip quoted source literals on its final line.
      const last = record.map(text => text.includes(' : ')).lastIndexOf(true);
      if (last < 0) return [];
      const separator = Array.from(record[last].matchAll(/'(?:''|[^'])*'|"(?:`.|[^`"])*"|`.| : /g)).find(match => match[0] === ' : ');
      return separator ? [record[last].slice(separator.index! + 3), ...record.slice(last + 1)] : [];
    }
    // Older ledgers can already contain lossy OEM text. Keep the stable
    // PowerShell error ID if there is no readable diagnostic in that record.
    const errorId = errors.map(text => /^\s*\+ FullyQualifiedErrorId\s*:\s*(\S+)/.exec(text)?.[1]).find(Boolean);
    if (errorId && errors.some(text => text.includes('\uFFFD'))) {
      return [...errors.filter(text => !text.includes('\uFFFD')), 'PowerShell：' + errorId];
    }
    return errors;
  });
  return lines.map(line => line.trim()).find(line => line && !/^(?:At (?:line:\d+|.*:\d+ char:\d+)|所在位置\s|\+\s|[~^]+$)/i.test(line));
}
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
      ...(process.platform === 'win32' && t.status === 'failed' && t.arco_ui_task === true &&
        typeof t.error === 'string' && /\n(?:unconfirmed_foreground|missing_window_identity)$/.test(t.error.trimEnd())
        ? { windowRecovery: t.arco_window ? 'resume' as const : 'new-run' as const } : {}),
      ...(typeof t.workdir === 'string' ? { workdir: t.workdir } : {}),
      ...(typeof t.parent_task_id === 'string' ? { parentTaskId: t.parent_task_id } : {}),
      ...(typeof t.user_message === 'string' ? { userMessage: redactSubagentText(t.user_message, secrets) } : {}),
      ...(typeof t.session === 'string' ? { session: t.session } : {}), sceneId: t.scene_id || '', status: t.status,
      createdAt: t.created_ms, endedAt: Number.isFinite(t.ended_ms) ? t.ended_ms : undefined,
      ...(typeof t.brief_head === 'string' ? { brief: redactSubagentText(t.brief_head, secrets).slice(0, 200) } : {}),
      ...(Number.isSafeInteger(t.turns) && t.turns >= 0 ? { turns: t.turns } : {}),
      // Render a short reason; keep the original provider response in diagnostics.
      error: t.status === 'failed' ? (() => {
        const raw = String(t.error || '').trim();
        const delivery = /^Stopped on first error\. Last completed tool: [^\r\n]+?\. Failure: portal_archive_deliverables:\s*([^\r\n]+)/.exec(raw);
        if (delivery) return '交付文件归档失败，本轮已停止。' + redactSubagentText(delivery[1], secrets).slice(0, 400);
        const exec = /^Stopped on first error\. Last completed tool: ([^\r\n]+?)\. Failure: portal_exec:\s*/.exec(raw);
        if (exec) {
          const output = raw.slice(exec[0].length);
          const exit = /(?:^|\n)\(exit code: (-?\d+)\)(?:\r?\ncommand_(?:exit|not_found)(?:\r?\n[^\r\n]*)?)?\s*$/.exec(output);
          const lines = (exit ? output.slice(0, exit.index) : output).split(/\r?\n/);
          const marker = lines.findIndex(line => line.trim() === '--- stderr ---');
          const stderr = marker >= 0 ? lines.slice(marker + 1) : [];
          const timeout = /(?:^|\n)command_timeout(?:\r?\n[^\r\n]*)?\s*$/.test(output);
          const seconds = timeout && /Command timed out after (\d+)s; the process tree was terminated\./.exec(output)?.[1];
          const message = timeout ? (seconds ? `命令在 ${seconds} 秒后超时` : '命令执行超时')
            : firstStderrMessage(stderr) ?? (marker < 0 && !exit ? lines[0]?.trim() : '');
          return '任务在首次工具失败后停止：portal_exec' + (exit ? `（退出码 ${exit[1]}）` : '') +
            (message ? '：' + redactSubagentText(message, secrets).slice(0, 240) : '。') +
            (exec[1] === 'none' ? '' : ' 上一个成功工具：' + redactSubagentText(exec[1], secrets).slice(0, 160));
        }
        const http = raw.match(/^(?:HTTP\s+)?([45]\d\d)\b[:\s-]*/i);
        const status = http?.[1];
        if (/oversized batch of unexecuted web calls/i.test(raw)) return '模型连续生成过多网页请求，切换为逐次检索后仍未能结束本轮。';
        if (/parallel_tool_calls/i.test(raw)) return '模型端点拒绝了逐次工具调用参数，请检查该端点的工具调用兼容性。';
        if (/returned tool protocol as final text again/i.test(raw)) return '模型在回复里写出了工具指令或报错。最后一步没有执行，任务已停止。可查看执行记录，再从已有结果重试。';
        if (/reached its output limit again/i.test(raw)) return '模型连续两次耗尽单轮输出额度，任务未能完成。';
        if (/exact token repetition/i.test(raw)) return '模型服务检测到连续重复输出，已中止本轮生成。';
        if (/Local Pi request exceeds/i.test(raw)) return '发送前检测到模型请求超过 2 MiB。请缩短本轮输入或工具参数。';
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
  constructor(private publish: (tasks: SceneTask[]) => void, private scenes: () => Set<string>, private secrets: () => string[] = () => []) {}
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
      this.timer = setTimeout(async () => {
        this.timer = undefined;
        const previouslyWatching = this.watchers.length > 0;
        for (const watcher of this.watchers.splice(0)) watcher.close();
        this.arm();
        if (!previouslyWatching && !this.watchers.length) return;
        const tasks = await this.read();
        if (generation === this.generation) this.publish(tasks);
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
