import { t } from '../locales/plugins';
import type { PluginWorkRequestGrant } from '../../shared/plugins/manifest';
import {
  workGoalId,
  workItemId,
  workRequestId,
  workResultId,
  workSessionId,
} from '../../shared/work/location';

const taskFields = [
  'title',
  'description',
  'projectId',
  'goalIds',
  'executor',
  'priority',
  'labels',
  'dueDate',
  'parentId',
  'goal',
  'specification',
  'acceptanceCriteria',
];
const goalFields = ['title', 'outcome', 'acceptanceCriteria', 'status'];
type Operation = {
  capability: 'work.read' | 'work.write' | 'work.execute' | 'work.import';
  method: PluginWorkRequestGrant['method'];
  path: string;
  id?: RegExp;
  fields?: string[];
  scene?: boolean;
  view?: 'source';
};

export const pluginWorkOperations: Record<string, Operation> = {
  'work.projects.list': { capability: 'work.read', method: 'GET', path: '/api/subagent/projects' },
  'work.items.get': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/work/items/:id',
    id: workItemId,
  },
  'work.goals.openSource': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/work/goals/:id',
    id: workGoalId,
    view: 'source',
  },
  'work.items.openSource': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/work/items/:id',
    id: workItemId,
    view: 'source',
  },
  'work.sessions.openSource': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/subagent/tasks/:id',
    id: workSessionId,
    view: 'source',
  },
  'work.results.openSource': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/work/results/:id',
    id: workResultId,
    view: 'source',
  },
  'work.results.get': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/work/results/:id',
    id: workResultId,
  },
  'work.deliveries.preview': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/work/results/:id/files/:file',
    id: workResultId,
  },
  'work.sessions.list': { capability: 'work.read', method: 'GET', path: '/api/subagent/tasks' },
  'work.sessions.get': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/subagent/tasks/:id',
    id: workSessionId,
  },
  'work.imports.list': { capability: 'work.import', method: 'GET', path: '/api/work/imports' },
  'work.imports.change': {
    capability: 'work.import',
    method: 'PATCH',
    path: '/api/work/imports',
    fields: ['add', 'remove'],
  },
  'work.goals.create': {
    capability: 'work.write',
    method: 'POST',
    path: '/api/work/goals',
    fields: [...goalFields, 'request_id'],
  },
  'work.goals.update': {
    capability: 'work.write',
    method: 'PATCH',
    path: '/api/work/goals/:id',
    id: workGoalId,
    fields: [...goalFields, 'expectedVersion'],
  },
  'work.projects.linkGoal': {
    capability: 'work.write',
    method: 'PATCH',
    path: '/api/subagent/projects/:id',
    id: /^[A-Za-z0-9_-]{1,160}$/,
    fields: ['goalId', 'expectedGoalId'],
  },
  'work.items.create': {
    capability: 'work.write',
    method: 'POST',
    path: '/api/work/items',
    fields: [...taskFields, 'request_id'],
  },
  'work.items.update': {
    capability: 'work.write',
    method: 'PATCH',
    path: '/api/work/items/:id',
    id: workItemId,
    fields: [...taskFields, 'expectedVersion', 'expectedProjectId'],
  },
  'work.items.linkGoal': {
    capability: 'work.write',
    method: 'PATCH',
    path: '/api/work/items/:id/goals',
    id: workItemId,
    fields: ['goalId', 'add'],
  },
  'work.items.updateQuestion': {
    capability: 'work.write',
    method: 'POST',
    path: '/api/work/items/:id/questions',
    id: workItemId,
    fields: ['id', 'action', 'answer'],
  },
  'work.deliveries.accept': {
    capability: 'work.write',
    method: 'POST',
    path: '/api/work/items/:id/acceptance',
    id: workItemId,
    fields: ['resultId', 'expectedVersion', 'deliveryPlanVersion'],
  },
  'work.runs.start': {
    capability: 'work.execute',
    method: 'POST',
    path: '/api/work/items/:id/runs',
    id: workItemId,
    fields: ['request_id', 'executor', 'instruction'],
    scene: true,
  },
  'work.runs.status': {
    capability: 'work.read',
    method: 'GET',
    path: '/api/work/items/:id/dispatch',
    id: workItemId,
  },
  'work.automation.setWakeup': {
    capability: 'work.execute',
    method: 'POST',
    path: '/api/work/items/:id/automation',
    id: workItemId,
    fields: ['wakeup'],
    scene: true,
  },
};

export function pluginWorkRequest(
  method: string,
  input: unknown,
  sceneId?: string,
): Omit<PluginWorkRequestGrant, 'access'> {
  const value = input as
    | {
        resource?: string;
        before?: string;
        id?: string;
        body?: Record<string, unknown>;
        requestId?: string;
        fileId?: number;
      }
    | undefined;
  if (method === 'work.read') {
    const resource = value?.resource;
    const before = value?.before;
    if (
      !resource ||
      !['goals', 'items', 'attention', 'results'].includes(resource) ||
      (before !== undefined &&
        (resource !== 'results' || typeof before !== 'string' || before.length > 512))
    )
      throw new Error(t('invalidWorkQuery'));
    const url = new URL(`beings://desktop/api/work/${resource}?view=overview`);
    if (before) url.searchParams.set('before', before);
    return { url: url.href, method: 'GET' };
  }
  const operation = pluginWorkOperations[method];
  const id = value?.id;
  if (operation.id && (typeof id !== 'string' || !operation.id.test(id)))
    throw new Error(t('invalidResourceId'));
  const file = value?.fileId;
  if (
    method === 'work.deliveries.preview' &&
    (typeof file !== 'number' || !Number.isSafeInteger(file) || file < 0)
  )
    throw new Error(t('invalidDeliveryId'));
  const url = new URL(
    operation.path.replace(':id', encodeURIComponent(id || '')).replace(':file', String(file)),
    'beings://desktop',
  );
  url.searchParams.set('view', operation.view || 'overview');
  if (operation.method === 'GET') {
    if (method === 'work.runs.status' && value?.requestId !== undefined) {
      if (typeof value.requestId !== 'string' || !workRequestId.test(value.requestId))
        throw new Error(t('invalidRunId'));
      url.searchParams.set('request_id', value.requestId);
    }
    return { url: url.href, method: 'GET' };
  }
  // Authorize the allowed operation shape. The Work handler validates the business values.
  const body = value?.body;
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !operation.fields?.includes(key)) ||
    (method === 'work.projects.linkGoal' && typeof body.goalId !== 'string') ||
    (method === 'work.items.updateQuestion' && typeof body.id !== 'string') ||
    ((method === 'work.items.update' || method === 'work.goals.update') &&
      !Object.hasOwn(body, 'expectedVersion')) ||
    (method === 'work.runs.start' && typeof body.request_id !== 'string') ||
    (method === 'work.automation.setWakeup' &&
      body.wakeup !== null &&
      (body.wakeup as { kind?: unknown } | undefined)?.kind !== 'task_done')
  )
    throw new Error(t('invalidWorkFields'));
  if (operation.scene && !sceneId) throw new Error(t('selectClientChat'));
  return {
    url: url.href,
    method: operation.method,
    body: JSON.stringify(operation.scene ? { ...body, scene_id: sceneId } : body),
  };
}
