import { t } from '../locales/work';
import type { PluginWorkLocation } from '../../../plugins/sdk';

export const workGoalId = /^goal_[0-9a-f-]{36}$/;
export const workItemId = /^work_[0-9a-f-]{36}$/;
export const workRequestIdPattern = '[A-Za-z0-9_-]{1,80}';
export const workRequestId = new RegExp('^' + workRequestIdPattern + '$');
export const workPageLimit = 20;
export const workSessionId = /^(?:sub_|agent_)[A-Za-z0-9_-]{1,160}$/;
export const workResultId = /^[A-Za-z0-9_:-]{1,320}$/;
export const workResultPath =
  /^\/api\/work\/results\/(?!read(?:\/|$))((?:[A-Za-z0-9_:-]|%3[Aa]){1,320})(?:\/files\/(\d+))?$/;

export function workResultFileUrl(resultId: string, index: number) {
  return `beings://desktop/api/work/results/${encodeURIComponent(resultId)}/files/${index}`;
}

// Only file URLs issued by Work are previewable. Keep the result ID encoded for the GET.
export function workResultFileResource(value: unknown): string | undefined {
  const origin = 'beings://desktop';
  if (typeof value !== 'string' || value.length > 4096 || !value.startsWith(origin)) return;
  const path = value.slice(origin.length);
  if (workResultPath.exec(path)?.[2] !== undefined) return path.slice('/api/work/'.length);
}

const projectId = /^(?:proj_|(?:codex|deepseek|claude|gemini|agv)_project_)[A-Za-z0-9_-]{1,160}$/;
export const isWorkProjectId = (id: string) => projectId.test(id);

export function workLocation(
  id?: string,
  resultId?: string,
  alongsideChat = false,
): PluginWorkLocation {
  if (resultId) return { page: 'results', id: resultId, taskId: id };
  if (id)
    return {
      page: workGoalId.test(id) ? 'goals' : workSessionId.test(id) ? 'sessions' : 'items',
      id,
    };
  return { page: alongsideChat ? 'items' : 'goals' };
}

export function pluginWorkLocation(value: unknown): PluginWorkLocation {
  const location = value as Partial<PluginWorkLocation> | undefined;
  const { page, id, taskId } = location || {};
  if (
    page &&
    ['goals', 'items', 'attention', 'results', 'sessions', 'imports'].includes(page) &&
    (taskId === undefined ||
      (page === 'results' && typeof taskId === 'string' && workSessionId.test(taskId))) &&
    (id === undefined ||
      (typeof id === 'string' &&
        ((page === 'goals' && workGoalId.test(id)) ||
          (page === 'items' && (workItemId.test(id) || projectId.test(id))) ||
          (page === 'sessions' && workSessionId.test(id)) ||
          (page === 'results' && workResultId.test(id)))))
  )
    return { page, id, taskId };
  throw new Error(t('invalidWorkLocation'));
}
