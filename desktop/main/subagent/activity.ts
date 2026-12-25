import { t } from '../locales/subagent';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SubagentStep, SubagentTaskDetail } from '../../shared/subagent/tasks';
import { redact } from '../chat/connection';

export function redactSubagentText(value: string, secrets: string[]) {
  return redact(value, secrets)
    .replace(
      /((?:authorization|x-relay-secret)\s*[":=]+\s*["']?)(?:bearer\s+)?[^\s,"'}]+/gi,
      '$1[redacted]',
    )
    .replace(
      /(["']?(?:token|secret|password|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi,
      '$1[redacted]',
    )
    .replace(/\bsk-[a-zA-Z0-9_-]+/g, '[redacted]');
}

/** Read task-owned records only; callers resolve the selected engine and authorize IDs. */
export async function readSubagentActivity(
  directory: string,
  taskId: string,
  secrets: string[] = [],
): Promise<SubagentTaskDetail> {
  const text = await readFile(path.join(directory, `task-${taskId}.jsonl`), 'utf8').catch(
    (error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    },
  );
  if (text === null) return { taskId, steps: [] };
  const clean = (value: string) => redactSubagentText(value, secrets);
  const steps: SubagentStep[] = [];
  let lastActivityAt: number | undefined;
  let streaming: SubagentStep | undefined;
  let streamingParts: string[] = [];
  // A writer's last partial line is picked up by the next directory notification.
  for (const line of text.split('\n').slice(0, -1)) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row?.kind === 'model-recovery' && Number.isFinite(row.at)) {
      const messages: Record<string, string> = {
        provider_token_repetition: t('repeatedOutputRecovery'),
        unexecuted_web_batch: t('webBatchRecovery'),
        provider_tool_protocol_text: t('toolProtocolRecovery'),
        provider_output_length: t('outputLimitRecovery'),
        provider_image_history_size: t('imageSizeRecovery'),
        reasoning_effort_format: t('reasoningRecovery'),
      };
      if (messages[row.reason])
        steps.push({ at: row.at, kind: 'thinking', output: messages[row.reason] });
      continue;
    }
    if (
      !row ||
      !Number.isFinite(row.at) ||
      ![
        'started',
        'thinking',
        'tool',
        'tool-result',
        'message',
        'message-delta',
        'turn-end',
        'finished',
      ].includes(row.kind)
    )
      continue;
    if (row.kind === 'message-delta' && typeof row.output === 'string') {
      if (!streaming) {
        streaming = { at: row.at, kind: 'message', output: '' };
        streamingParts = [];
        steps.push(streaming);
      }
      if (row.output) lastActivityAt = row.at;
      streamingParts.push(row.output);
      continue;
    }
    if (row.kind === 'message' && streaming) {
      lastActivityAt = row.at;
      streaming.output = clean(
        typeof row.output === 'string' ? row.output : streamingParts.join(''),
      );
      streaming = undefined;
      streamingParts = [];
      continue;
    }
    if (row.kind === 'turn-end' || row.kind === 'finished') {
      if (streaming) streaming.output = clean(streamingParts.join(''));
      streaming = undefined;
      streamingParts = [];
    }
    const step: SubagentStep = { at: row.at, kind: row.kind };
    for (const key of ['callId', 'name', 'input', 'output'] as const)
      if (typeof row[key] === 'string') step[key] = clean(row[key]);
    if (row.kind === 'started' && Array.isArray(row.attachments)) {
      step.attachments = row.attachments.flatMap(
        (attachment: { name?: unknown; file?: unknown } | null) =>
          typeof attachment?.name === 'string' &&
          typeof attachment.file === 'string' &&
          /^\d+\.(png|jpg|gif|webp)$/.test(attachment.file)
            ? [
                {
                  type: 'localImage',
                  name: clean(attachment.name),
                  path: path.join(directory, `task-${taskId}-attachments`, attachment.file),
                },
              ]
            : [],
      );
    }
    if (typeof row.failed === 'boolean') step.failed = row.failed;
    steps.push(step);
  }
  if (streaming) streaming.output = clean(streamingParts.join(''));
  return { taskId, steps, lastActivityAt };
}
