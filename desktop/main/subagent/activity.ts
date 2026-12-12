import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SubagentStep, SubagentTaskDetail } from '../../shared/subagent';
import { redact } from '../chat/connection';

export function redactSubagentText(value: string, secrets: string[]) {
  return redact(value, secrets)
    .replace(/((?:authorization|x-relay-secret)\s*[":=]+\s*["']?)(?:bearer\s+)?[^\s,"'}]+/gi, '$1[redacted]')
    .replace(/(["']?(?:token|secret|password|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1[redacted]')
    .replace(/\bsk-[a-zA-Z0-9_-]+/g, '[redacted]');
}

/** Read task-owned records only; callers resolve the selected engine and authorize IDs. */
export async function readSubagentActivity(directory: string, taskId: string, secrets: string[] = []): Promise<SubagentTaskDetail> {
  const text = await readFile(path.join(directory, `task-${taskId}.jsonl`), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (text === null) return { taskId, steps: [] };
  const clean = (value: string) => redactSubagentText(value, secrets);
  const steps: SubagentStep[] = [];
  let streaming: SubagentStep | undefined;
  let streamingParts: string[] = [];
  // A writer's last partial line is picked up by the next directory notification.
  for (const line of text.split('\n').slice(0, -1)) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.kind === 'model-recovery' && Number.isFinite(row.at)) {
      const messages: Record<string, string> = {
        provider_token_repetition: '模型服务因重复输出中止了上一轮，正在沿用已有结果继续任务。',
        unexecuted_web_batch: '模型连续生成了多项尚未执行的网页请求，正在切换为逐次检索。',
        provider_tool_protocol_text: '上一轮将工具调用或错误写成了正文，正在根据实际执行记录继续任务。',
        provider_output_length: '上一轮达到模型输出上限，正在根据已有结果继续交付。',
        provider_image_history_size: '模型请求过大，正在保留最近一次工具图片和已有结果继续执行。',
        reasoning_effort_format: '已按当前模型端点支持的格式继续使用中等思考强度。',
      };
      if (messages[row.reason]) steps.push({ at: row.at, kind: 'thinking', output: messages[row.reason] });
      continue;
    }
    if (!row || !Number.isFinite(row.at) || !['started','thinking','tool','tool-result','message','message-delta','turn-end','finished'].includes(row.kind)) continue;
    if (row.kind === 'message-delta' && typeof row.output === 'string') {
      if (!streaming) { streaming = { at: row.at, kind: 'message', output: '' }; streamingParts = []; steps.push(streaming); }
      streamingParts.push(row.output);
      continue;
    }
    if (row.kind === 'message' && streaming) {
      streaming.output = clean(typeof row.output === 'string' ? row.output : streamingParts.join(''));
      streaming = undefined; streamingParts = [];
      continue;
    }
    if (row.kind === 'turn-end' || row.kind === 'finished') {
      if (streaming) streaming.output = clean(streamingParts.join(''));
      streaming = undefined; streamingParts = [];
    }
    const step: SubagentStep = { at: row.at, kind: row.kind };
    for (const key of ['callId', 'name', 'input', 'output'] as const) if (typeof row[key] === 'string') step[key] = clean(row[key]);
    if (row.kind === 'started' && Array.isArray(row.attachments)) {
      step.attachments = row.attachments.flatMap((attachment: { name?: unknown; file?: unknown } | null) =>
        typeof attachment?.name === 'string' && typeof attachment.file === 'string' && /^\d+\.(png|jpg|gif|webp)$/.test(attachment.file)
          ? [{ type: 'localImage', name: clean(attachment.name), path: path.join(directory, `task-${taskId}-attachments`, attachment.file) }] : []);
    }
    if (typeof row.failed === 'boolean') step.failed = row.failed;
    steps.push(step);
  }
  if (streaming) streaming.output = clean(streamingParts.join(''));
  return { taskId, steps };
}
