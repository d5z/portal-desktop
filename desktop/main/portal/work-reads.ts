import { AgentError } from '../agent-bridge/types';
import type { SceneTask, SubagentStep } from '../../shared/types';
import type { WorkBlocker, WorkItem, WorkResult } from '../../shared/work';

const pageBytes = 8192;

// Desktop reads omit the scene. A Being request with missing metadata carries an empty scene.
export function canReadWorkScene(viewer: string | null | undefined, source?: string | null) {
  return viewer == null || (viewer !== '' && viewer === source);
}

export function workReadPage<T extends { id: string }>(rows: T[], after: string | null) {
  const offset = after === null ? 0 : rows.findIndex(row => row.id === after) + 1;
  if (after !== null && !offset) throw new AgentError('分页游标已失效，请重新读取第一页。', 400);
  const entries: T[] = [];
  for (const row of rows.slice(offset, offset + 20)) {
    const next = [...entries, row];
    if (Buffer.byteLength(JSON.stringify({ entries: next, next_cursor: row.id })) > pageBytes) break;
    entries.push(row);
  }
  if (!entries.length && offset < rows.length) throw new AgentError('单条事项记录超过分页大小。', 413);
  return { entries, next_cursor: offset + entries.length < rows.length ? entries.at(-1)!.id : null };
}

export function workReadExcerpt(text: string | undefined, limit: number) {
  if (!text) return undefined;
  const chars = Array.from(text.slice(0, limit * 2));
  return chars.length > limit || text.length > limit * 2 ? chars.slice(0, limit).join('') + '…' : text;
}

// Split the text field, never serialized JSON. Each piece can stand alone in
// the page, including escaped text, CJK characters and surrogate pairs.
export function workReadText(id: string, field: string, value: string | undefined) {
  const rows: { id: string; field: string; part: number; text: string }[] = [];
  if (!value) return rows;
  let start = 0;
  while (start < value.length) {
    let low = start, high = Math.min(start + 3000, value.length);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (Buffer.byteLength(JSON.stringify(value.slice(start, mid))) <= 3000) low = mid;
      else high = mid - 1;
    }
    const end = low < value.length && /[\uD800-\uDBFF]/.test(value[low - 1]) ? low - 1 : low;
    const part = rows.length;
    rows.push({ id: `${id}:${part}`, field, part, text: value.slice(start, end) });
    start = end;
  }
  return rows;
}

export function workReadLog(steps: SubagentStep[]) {
  return steps.flatMap((step, index) => {
    const id = String(index);
    const meta = { step: index, kind: step.kind, at: step.at, name: workReadExcerpt(step.name, 100), call_id: step.callId, failed: step.failed };
    const fields = [...workReadText(`${id}:input`, 'input', step.input), ...workReadText(`${id}:output`, 'output', step.output)];
    return fields.length ? fields.map(field => ({ ...meta, ...field })) : [{ id, ...meta }];
  });
}

export function workReadTask(item: WorkItem, tasks: Map<string, SceneTask>, blocker?: WorkBlocker, scene?: string | null) {
  const execution = item.executions?.at(-1);
  const runId = item.activeRun?.taskId || item.runIds.at(-1) || execution?.taskId;
  const session = runId ? tasks.get(runId) : undefined;
  const recorded = execution?.taskId === runId ? execution : undefined;
  const active = item.stage === 'in_progress' && item.activeRun;
  const latestStatus = active ? session?.status || 'submitted' : recorded?.status || session?.status || (runId ? 'unknown' : 'not_started');
  const delivery = item.executions?.find(run => run.resultId === item.acceptedResultId && run.deliveryVersion)
    || item.executions?.filter(run => run.deliveryVersion !== undefined).at(-1);
  const collecting = latestStatus === 'done' && !recorded && !!session;
  const pendingDelivery = collecting || (latestStatus === 'done' && !delivery && item.stage === 'review');
  const question = item.questions?.find(question => question.status === 'open');
  const closed = item.stage === 'done' || item.stage === 'cancelled';
  const attention = closed ? null : question ? { kind: 'answer_question' as const, id: question.id, reason: workReadExcerpt(question.prompt, 200) }
    : blocker || item.stage === 'blocked' ? { kind: 'inspect_blocker' as const, id: blocker?.id, reason: workReadExcerpt((canReadWorkScene(scene, blocker?.sceneId) ? blocker?.reason : undefined) || (canReadWorkScene(scene, session?.sceneId) ? session?.error : undefined), 200) }
    : item.stage === 'review' && delivery ? { kind: 'review_delivery' as const, id: delivery.resultId }
    : pendingDelivery ? { kind: 'check_delivery' as const, id: runId } : null;
  return { id: item.id, title: workReadExcerpt(item.title, 120), goal: workReadExcerpt(item.goal || item.description, 180), stage: item.stage,
    project_id: item.projectId, executor: item.executor || undefined, plan_version: item.planHistory?.at(-1)?.version || 1,
    updated_at: item.updatedAt, work_url: `beings://work/${item.id}`,
    latest_run: { id: runId, status: latestStatus, executor: session?.executor || recorded?.executor || item.executor || undefined,
      ...(recorded && !active && { result_id: recorded.resultId }) },
    delivery: delivery ? { status: delivery.resultId === item.acceptedResultId ? 'accepted' : 'available', id: delivery.resultId,
      run_id: delivery.taskId, version: delivery.deliveryVersion, plan_version: delivery.planVersion } : { status: pendingDelivery ? 'pending' : 'none' }, attention };
}

export function workReadDelivery(result: WorkResult) {
  return { id: result.id, run_id: result.taskId, item_id: result.workItemId, status: result.status,
    at: result.at, version: result.deliveryVersion, plan_version: result.planVersion, files: result.files?.length || 0,
    preview: workReadExcerpt(result.summary, 240) };
}
