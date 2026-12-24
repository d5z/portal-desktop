import { t as workText } from '../../shared/locales/work';
import type { CapabilityArguments } from '../../shared/capabilities/types';
import { AgentError } from '../agent-bridge/protocol';
import { localized } from '../../shared/i18n';
import { t } from '../locales/work';
import { workSessionId } from '../../shared/work/location';
import { workToolExamples } from '../../shared/work/tool-examples';
import { workSceneInstructions } from './prompts';
import { toolArguments, toolFields } from './tool-input';
import { toolInputs } from './tool-schemas';

// Being and the renderer share resource handlers. Only these named operations are callable.
type WorkCommand = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  execute?: true;
  args?: string;
  confirm?: string;
  requiresScene?: true;
  view?: 'summary' | 'detail' | 'log';
  query?: string[];
};
const sceneField = () => t('sceneIdField');
export const workCommands = localized((): Record<string, WorkCommand> => ({
  attention: { method: 'GET', path: '/api/work/attention' },
  progress: { method: 'GET', path: '/api/work/progress' },
  items: { method: 'GET', path: '/api/work/items' },
  item: { method: 'GET', path: '/api/work/items/:item_id' },
  status: {
    method: 'GET',
    path: '/api/work/items/:item_id/dispatch',
    view: 'summary',
    query: ['request_id'],
    args: toolFields('status'),
  },
  'read-item': {
    method: 'GET',
    path: '/api/work/items/:item_id',
    view: 'summary',
    query: Object.keys(toolInputs['read-item'].properties).filter((key) => key !== 'item_id'),
    args: toolFields('read-item'),
  },
  'read-items': {
    method: 'GET',
    path: '/api/work/items',
    view: 'summary',
    query: Object.keys(toolInputs['read-items'].properties),
    args: toolFields('read-items'),
  },
  'read-attention': {
    method: 'GET',
    path: '/api/work/attention',
    view: 'summary',
    query: Object.keys(toolInputs['read-attention'].properties),
    args: toolFields('read-attention'),
  },
  'read-runs': {
    method: 'GET',
    path: '/api/work/items/:item_id/runs',
    view: 'summary',
    query: ['cursor'],
    args: toolFields('read-runs'),
  },
  'read-run-log': {
    method: 'GET',
    path: '/api/subagent/tasks/:task_id',
    view: 'log',
    query: ['turn_id', 'cursor'],
    args: toolFields('read-run-log'),
  },
  'read-deliveries': {
    method: 'GET',
    path: '/api/work/results',
    view: 'summary',
    query: ['item_id', 'cursor'],
    args: 'item_id?, cursor?',
  },
  'read-item-deliveries': {
    method: 'GET',
    path: '/api/work/items/:item_id/results',
    view: 'summary',
    query: ['cursor'],
    args: 'item_id, cursor?',
  },
  'review-start': {
    method: 'POST',
    path: '/api/work/items/:item_id/review-start',
    args: 'item_id, resultId, expectedVersion',
  },
  'read-delivery': {
    method: 'GET',
    path: '/api/work/results/:result_id',
    view: 'detail',
    query: ['cursor'],
    args: toolFields('read-delivery'),
  },
  create: {
    method: 'POST',
    path: '/api/work/items',
    args: toolFields('create'),
  },
  update: {
    method: 'PATCH',
    path: '/api/work/items/:item_id',
    args: toolFields('update'),
  },
  'link-goal': {
    method: 'PATCH',
    path: '/api/work/items/:item_id/goals',
    args: t('goalLinkFields'),
  },
  delete: { method: 'DELETE', path: '/api/work/items/:item_id', confirm: t('deleteTask') },
  move: { method: 'POST', path: '/api/work/items/batch', args: 'ids, stage' },
  order: {
    method: 'POST',
    path: '/api/work/items/order',
    args: 'id, before (empty for last), stage',
  },
  assign: {
    method: 'PATCH',
    path: '/api/work/items/:item_id/assignee',
    args: 'assignee: {townId,display?} | null',
  },
  note: { method: 'POST', path: '/api/work/items/:item_id/notes', args: 'value, request_id?' },
  artifact: {
    method: 'POST',
    path: '/api/work/items/:item_id/artifacts',
    args: 'value, result_id?',
  },
  automate: {
    method: 'POST',
    path: '/api/work/items/:item_id/automation',
    requiresScene: true,
    args: `${sceneField()}, dependsOn? (task IDs), wakeup? or handoff? (null to clear)`,
  },
  run: {
    execute: true,
    method: 'POST',
    path: '/api/work/items/:item_id/runs',
    requiresScene: true,
    args: toolFields('run'),
  },
  'run-parallel': {
    execute: true,
    method: 'POST',
    path: '/api/work/items/:item_id/run-groups',
    requiresScene: true,
    args: `${sceneField()}, request_id, runs: [{item_id, executor?, fallback_executor?, instruction?}] (2–12 direct children)`,
  },
  'resume-run-group': {
    execute: true,
    method: 'POST',
    path: '/api/work/items/:item_id/run-groups/:request_id',
    requiresScene: true,
    args: `item_id, request_id, ${sceneField()}`,
  },
  'read-run-group': {
    method: 'GET',
    path: '/api/work/items/:item_id/run-groups/:request_id',
    view: 'summary',
    query: ['wait_ms'],
    args: 'item_id (parent), request_id, wait_ms? (string, 0–5000)',
  },
  dispatch: {
    execute: true,
    method: 'POST',
    path: '/api/work/items/:item_id/dispatch',
    requiresScene: true,
    args: `${sceneField()}, before (empty for last)`,
  },
  decline: {
    method: 'PATCH',
    path: '/api/work/items/:item_id/dispatch',
    requiresScene: true,
    args: `${sceneField()}, dispatch_id, error`,
  },
  ask: {
    method: 'POST',
    path: '/api/work/items/:item_id/questions',
    args: 'prompt, options?, blocking?, request_id?',
  },
  answer: { method: 'POST', path: '/api/work/items/:item_id/questions', args: t('answerFields') },
  'review-criterion': {
    method: 'POST',
    path: '/api/work/items/:item_id/criteria',
    args: t('reviewFields'),
  },
  accept: {
    method: 'POST',
    path: '/api/work/items/:item_id/acceptance',
    args: 'resultId, expectedVersion, deliveryPlanVersion?',
  },
  'file-diff': {
    method: 'POST',
    path: '/api/work/items/:item_id/file-diff',
    args: 'source, resultId, from (result ID or null)',
  },
  'file-copy': {
    method: 'POST',
    path: '/api/work/items/:item_id/file-copy',
    args: 'source, resultId',
  },
  'result-page': { method: 'GET', path: '/api/work/results', args: 'before? (next cursor)' },
  'mark-read': { method: 'POST', path: '/api/work/results/read', args: 'id (result ID)' },
  blockers: { method: 'GET', path: '/api/work/blockers' },
  'resolve-blocker': {
    execute: true,
    method: 'POST',
    path: '/api/work/blockers',
    args: 'id, action: retry | abandon | ignore, note?',
    confirm: t('decideHowToHandleABlocker'),
  },
  'create-goal': {
    method: 'POST',
    path: '/api/work/goals',
    args: 'title, outcome?, acceptanceCriteria?, status?, request_id?, splitRef?, sourceRef?',
  },
  'update-goal': {
    method: 'PATCH',
    path: '/api/work/goals/:goal_id',
    args: 'changed goal fields (title, outcome, acceptanceCriteria or status), expectedVersion?, sourceRef?',
  },
  'delete-goal': {
    method: 'DELETE',
    path: '/api/work/goals/:goal_id',
    confirm: t('deleteGoal'),
    query: ['deleteProjects'],
    args: 'deleteProjects? (boolean, default false)',
  },
  'link-project': {
    method: 'PATCH',
    path: '/api/subagent/projects/:project_id',
    args: 'goal_id (empty to unlink), expectedGoalId?',
  },
  'rename-project': { method: 'PATCH', path: '/api/subagent/projects/:project_id', args: 'name' },
  'project-rules': {
    method: 'PATCH',
    path: '/api/subagent/projects/:project_id',
    args: 'executor?, instruction?, handoff? (null to clear), portalCallback?',
  },
  'delete-project': {
    method: 'DELETE',
    path: '/api/subagent/projects/:project_id',
    confirm: t('deleteProject'),
    query: ['deleteTasks'],
    args: 'deleteTasks? (boolean, default false)',
  },
  imports: { method: 'GET', path: '/api/work/imports', confirm: t('viewImportableProjects') },
  'change-imports': {
    method: 'PATCH',
    path: '/api/work/imports',
    args: 'add? and/or remove?: {projectIds,taskIds}',
    confirm: t('changeSyncedProjects'),
  },
  'set-imports': {
    method: 'POST',
    path: '/api/work/imports',
    args: 'projectIds, taskIds (complete selection)',
    confirm: t('changeSyncedProjects'),
  },
  'session-visibility': {
    method: 'PATCH',
    path: '/api/work/sessions/:task_id',
    args: 'projectVisible',
  },
  connections: { method: 'GET', path: '/api/work/agents' },
  'connect-agent': {
    method: 'POST',
    path: '/api/work/agents/:agent_id/connect',
    confirm: t('configureConnection'),
  },
  'set-agent': {
    method: 'PATCH',
    path: '/api/work/agents/:agent_id',
    args: 'enabled',
    confirm: t('changeLocalExecutorSettings'),
  },
  start: {
    execute: true,
    method: 'POST',
    path: '/api/subagent/tasks',
    requiresScene: true,
    args: toolFields('start'),
  },
  send: {
    execute: true,
    method: 'POST',
    path: '/api/subagent/tasks/:task_id/messages',
    args: toolFields('send'),
  },
  steer: {
    execute: true,
    method: 'POST',
    path: '/api/subagent/tasks/:task_id/steer',
    args: 'message',
  },
  retry: {
    execute: true,
    confirm: workText('retryThisRun'),
    method: 'POST',
    path: '/api/subagent/tasks/:task_id/retry',
    args: 'modelSelection? (internal, null resets to default)',
  },
  cancel: { method: 'POST', path: '/api/subagent/tasks/:task_id/cancel' },
}));

type WorkAction = readonly [
  command: string,
  description: string,
  example: { input: Record<string, unknown> },
];

const examples = localized(() =>
  workToolExamples(
    t('goalExample'),
    t('taskTitleExample'),
    t('taskGoalExample'),
    t('followUpExample'),
  ),
);

const item_id = 'work_example';
const project_id = 'proj_example';
const goal_id = 'goal_00000000-0000-4000-8000-000000000001';
const task_id = 'sub_example';
const resultId = 'sub_example';
const groupRequest = { item_id, request_id: 'parallel-review' };
const workCliGroups = localized(
  () =>
    ({
      goal: {
        description: t('goalHelp'),
        actions: {
          plan: ['plan', t('planGoalHelp'), { input: {} }],
          list: ['goals', t('listGoalsHelp'), { input: {} }],
          get: ['goal <goal_id>', t('getGoalHelp'), { input: { goal_id } }],
          create: ['create-goal --input', t('createGoalHelp'), examples()['goal.create']],
          update: [
            'update-goal --input',
            t('updateGoalHelp'),
            { input: { goal_id, title: t('goalExample'), expectedVersion: 1 } },
          ],
          delete: ['delete-goal --input', t('deleteGoalHelp'), { input: { goal_id } }],
        },
      },
      project: {
        description: t('projectHelp'),
        actions: {
          list: ['projects', t('listProjectsHelp'), { input: {} }],
          get: ['project <project_id>', t('getProjectHelp'), { input: { project_id } }],
          add: [
            'add-project --input?',
            t('addProjectHelp'),
            {
              input: {
                name: t('projectName'),
                directory: t('absolutePathExample'),
                create_directory: true,
              },
            },
          ],
          'attach-directory': [
            'attach-directory --input',
            t('attachDirectoryHelp'),
            { input: { project_id, directory: t('absolutePathExample') } },
          ],
          link: ['link-project --input', t('linkProjectHelp'), { input: { project_id, goal_id } }],
          rename: [
            'rename-project --input',
            t('renameProjectHelp'),
            { input: { project_id, name: t('newName') } },
          ],
          rules: [
            'project-rules --input',
            t('projectRulesHelp'),
            { input: { project_id, executor: 'internal' } },
          ],
          delete: ['delete-project --input', t('deleteProjectHelp'), { input: { project_id } }],
        },
      },
      task: {
        description: t('taskHelp'),
        actions: {
          list: ['read-items --input?', t('listTasksHelp'), examples()['task.list']],
          get: ['read-item <item_id>', t('getTaskHelp'), examples()['task.get']],
          detail: ['item <item_id>', t('taskDetailHelp'), { input: { item_id } }],
          attention: ['read-attention --input?', t('taskAttentionHelp'), { input: { limit: 5 } }],
          create: [
            'create --input',
            t('createTaskHelp'),
            {
              input: {
                ...examples()['task.create'].input,
                acceptanceCriteria: [t('taskCriterionExample')],
              },
            },
          ],
          'create-status': [
            'create-status --input',
            t('createStatusHelp'),
            { input: { request_id: examples()['task.create'].input.request_id } },
          ],
          update: ['update --input', t('updateTaskHelp'), examples()['task.update']],
          'link-goal': [
            'link-goal --input',
            t('taskLinkHelp'),
            { input: { item_id, goalId: goal_id, add: true } },
          ],
          note: [
            'note --input',
            t('taskNoteHelp'),
            { input: { item_id, value: t('followUpExample'), request_id: 'note-1' } },
          ],
          artifact: [
            'artifact --input',
            t('taskArtifactHelp'),
            { input: { item_id, value: 'README.md', result_id: resultId } },
          ],
          ask: [
            'ask --input',
            t('taskAskHelp'),
            { input: { item_id, prompt: t('taskQuestionExample'), request_id: 'ask-1' } },
          ],
          answer: [
            'answer --input',
            t('taskAnswerHelp'),
            {
              input: {
                item_id,
                id: '00000000-0000-4000-8000-000000000001',
                action: 'answer',
                answer: 'PDF',
              },
            },
          ],
          automate: [
            'automate --input',
            t('taskAutomationHelp'),
            { input: { item_id, dependsOn: ['work_aaaa'] } },
          ],
          delete: ['delete --input', t('deleteTaskHelp'), { input: { item_id } }],
        },
      },
      run: {
        description: t('runHelp'),
        actions: {
          executors: ['agents', t('executorsHelp'), { input: {} }],
          models: ['models --input', t('runModelsHelp'), { input: { executor: 'internal' } }],
          start: [
            'run --input',
            t('startRunHelp'),
            {
              input: {
                ...examples()['run.start'].input,
                scene_id: t('sceneIdExample'),
                executor: 'codex',
                fallback_executor: 'internal',
              },
            },
          ],
          parallel: [
            'run-parallel --input',
            t('parallelRunHelp'),
            {
              input: {
                ...groupRequest,
                scene_id: t('sceneIdExample'),
                runs: [
                  { item_id: 'work_aaaa', executor: 'codex' },
                  { item_id: 'work_bbbb', executor: 'agv' },
                ],
              },
            },
          ],
          group: [
            'read-run-group --input',
            t('runGroupHelp'),
            { input: { ...groupRequest, wait_ms: '3000' } },
          ],
          'resume-group': [
            'resume-run-group --input',
            t('resumeGroupHelp'),
            { input: { ...groupRequest } },
          ],
          'start-session': [
            'start --input',
            t('startSessionHelp'),
            { input: { brief: t('taskGoalExample'), request_id: 'start-1' } },
          ],
          'request-status': [
            'request-status --input',
            t('runRequestStatusHelp'),
            {
              input: { operation: 'run.send', request_id: examples()['run.send'].input.request_id },
            },
          ],
          status: ['status <item_id>', t('runStatusHelp'), { input: { item_id } }],
          decline: [
            'decline --input',
            t('declineRunHelp'),
            { input: { item_id, dispatch_id: 'dispatch_example', error: t('chooseAnExecutor') } },
          ],
          list: ['read-runs <item_id>', t('runListHelp'), { input: { item_id } }],
          history: ['read-run-log <task_id>', t('runHistoryHelp'), { input: { task_id } }],
          page: [
            'context --input',
            t('runPageHelp'),
            { input: { snapshot: t('snapshotIdExample'), offset: 24000 } },
          ],
          send: ['send --input', t('runSendHelp'), examples()['run.send']],
          steer: [
            'steer --input',
            t('runSteerHelp'),
            { input: { task_id, message: t('followUpExample') } },
          ],
          retry: ['retry --input', t('runRetryHelp'), { input: { task_id } }],
          cancel: ['cancel --input', t('runCancelHelp'), { input: { task_id } }],
        },
      },
      delivery: {
        description: t('deliveryHelp'),
        actions: {
          list: ['read-deliveries --input?', t('deliveryListHelp'), { input: { item_id } }],
          'for-task': [
            'read-item-deliveries <item_id>',
            t('deliveryForTaskHelp'),
            { input: { item_id } },
          ],
          get: [
            'read-delivery <result_id>',
            t('deliveryGetHelp'),
            { input: { result_id: resultId } },
          ],
          'review-start': [
            'review-start --input',
            t('reviewStartHelp'),
            { input: { item_id, resultId, expectedVersion: 1 } },
          ],
          'review-criterion': [
            'review-criterion --input',
            t('reviewCriterionHelp'),
            {
              input: {
                item_id,
                resultId,
                planVersion: 1,
                index: 0,
                verdict: 'pass',
                evidence: t('reviewEvidenceExample'),
              },
            },
          ],
          accept: [
            'accept --input',
            t('acceptDeliveryHelp'),
            { input: { item_id, resultId, expectedVersion: 1 } },
          ],
        },
      },
    }) as const satisfies Record<
      string,
      { description: string; actions: Record<string, WorkAction> }
    >,
);

export function workCommandPayload(raw: string) {
  const json = raw.trim();
  const value = JSON.parse(json.startsWith("'") && json.endsWith("'") ? json.slice(1, -1) : json);
  const payload = typeof value === 'string' ? JSON.parse(value) : value;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw new AgentError(t('commandJsonRequired'), 400);
  return payload;
}

/** Normalize one Portal CLI invocation before approval and dispatch. */
// All Work entry points share the same operation and typed argument identity.
// Local review must cover exactly the arguments already validated by the v2 schema.
export function reviewedWorkCommand(command: string, input?: Record<string, unknown>) {
  if (!input || !Object.keys(input).length) return canonicalWorkCommand(command);
  if (command === 'goal' || command === 'project')
    return canonicalWorkCommand(command + ' ' + input[command + '_id']);
  return canonicalWorkCommand(command + ' ' + JSON.stringify(input));
}

export function canonicalWorkCommand(raw: string) {
  if (/^work_[0-9a-f-]{36}$/.test(raw)) return 'read-item ' + JSON.stringify({ item_id: raw });
  if (/^goal_[0-9a-f-]{36}$/.test(raw)) return 'goal ' + raw;
  const at = raw.indexOf(' ');
  const name = at < 0 ? raw : raw.slice(0, at);
  const args = at < 0 ? '' : raw.slice(at + 1).trim();
  if (!args) return name;
  if (name === 'status' && /^work_[0-9a-f-]{36}$/.test(args))
    return name + ' ' + JSON.stringify({ item_id: args });
  if (
    !Object.hasOwn(workCommands(), name) &&
    ![
      'add-project',
      'attach-directory',
      'models',
      'context',
      'share',
      'delivery-file',
      'reveal-file',
      'open-codex',
      'start-with-files',
      'send-with-files',
      'steer-with-files',
    ].includes(name)
  )
    return name + ' ' + args;
  const input = workCommandPayload(args);
  if (!Object.keys(input).length && Object.hasOwn(workCommands(), name)) return name;
  return (
    name +
    ' ' +
    JSON.stringify(input, (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, value[k]]),
          )
        : value,
    )
  );
}

export function workOperation(command: string) {
  const at = command.indexOf(' ');
  const name = at < 0 ? command : command.slice(0, at);
  const args = at < 0 ? '' : command.slice(at + 1);
  const spec = Object.hasOwn(workCommands(), name) ? workCommands()[name] : undefined;
  let operation = name;
  for (const [group, { actions }] of Object.entries(workCliGroups())) {
    for (const [action, [syntax]] of Object.entries(actions)) {
      if (syntax.split(' ')[0] === name) operation = group + '.' + action;
    }
  }
  const project = projectDirectoryRequest(command);
  if (project) return { kind: 'directory' as const, project };
  // Only records owned by the current Being. Executor logs, files, imports
  // and other host resources are not Work metadata, even for GET operations.
  const metadata =
    (spec?.method === 'GET' &&
      (spec.view === 'summary' ||
        [
          'attention',
          'progress',
          'items',
          'item',
          'blockers',
          'result-page',
          'read-delivery',
        ].includes(name))) ||
    [
      'goals',
      'goal',
      'projects',
      'project',
      'status',
      'create-status',
      'request-status',
      'results',
      'result',
    ].includes(name);
  const input =
    args && (spec || name === 'models' || name === 'context') ? workCommandPayload(args) : {};
  // The resource comes from the registered route, not arbitrary input fields.
  const field = spec?.path.match(/:(\w+)/)?.[1];
  const resource = !metadata && field ? { field, id: input[field] } : undefined;
  if (spec?.confirm)
    return {
      kind: 'impact' as const,
      resource,
      // Asking for confirmation does not make a read or a reversible setting idempotent.
      replayable:
        spec.method === 'DELETE' ||
        (!!spec.execute && typeof input.request_id === 'string' && !!input.request_id.trim()),
    };
  const required =
    name === 'create-goal' || name === 'create' ? 'title' : name === 'start' ? 'brief' : undefined;
  if (required && (typeof input[required] !== 'string' || !input[required].trim()))
    throw new AgentError(t('requiredCommandKey', { key: required }), 400);
  const internal =
    metadata ||
    (name === 'agents' && !args) ||
    (name === 'models' && input.executor === 'internal') ||
    name === 'create' ||
    (name === 'start' &&
      (!input.executor || input.executor === 'internal') &&
      input.attachments === undefined &&
      input.file_receipts === undefined);
  // Only named Work queries can be saved. Snapshots and recovery probes
  // remain bound to the active submission.
  const query =
    spec?.method === 'GET' ||
    ['goals', 'goal', 'projects', 'project', 'agents', 'models'].includes(name);
  const transient = [
    'context',
    'status',
    'create-status',
    'request-status',
    'result',
    'results',
    'sessions',
    'recent-artifacts',
    'share',
    'delivery-file',
  ].includes(name);
  if (!query && !transient) {
    const organize = [
      'create-goal',
      'update-goal',
      'rename-project',
      'link-project',
      'create',
      'update',
      'note',
      'link-goal',
      'order',
      'move',
      'add-project',
    ].includes(name);
    const group = name === 'run-parallel' || name === 'resume-run-group';
    const run = name === 'run' || group;
    return {
      kind: 'action' as const,
      // A task launch has an implicit initial dispatch. Independent session
      // starts and sends without IDs get fresh request IDs in context.ts.
      // The group ledger decides which members still need a launch after a 202.
      replayable:
        !group &&
        (run ||
          ['create-goal', 'create', 'add-project'].includes(name) ||
          (typeof input.request_id === 'string' && !!input.request_id.trim())),
      resource,
      internal,
      operation,
      args,
      access: organize ? ('organize' as const) : run ? ('dispatch' as const) : ('exact' as const),
      named: operation !== name,
    };
  }
  let target = args;
  if (args && (spec || name === 'context')) {
    for (const field of ['cursor', 'wait_ms'])
      if (spec?.query?.includes(field)) delete input[field];
    if (name === 'context') delete input.offset;
    target = Object.keys(input).length ? JSON.stringify(input) : '';
  }
  return {
    kind: 'read' as const,
    internal,
    metadata,
    resource,
    snapshot: name === 'context' ? input.snapshot : undefined,
    operation,
    args: target,
    access: 'read' as const,
    named: name !== operation || !!spec,
  };
}

// Only these commands have a mandatory, concrete folder review in Work.
export function projectDirectoryRequest(command: string) {
  const match = /^(add-project|attach-directory) ([\s\S]+)$/.exec(command);
  if (!match) return;
  const input = workCommandPayload(match[2]);
  if (typeof input.directory === 'string' && input.directory)
    return { attach: match[1] === 'attach-directory', input };
}

export function workOperationDescription(operation: string): string | undefined {
  const parts = operation.split('.');
  const groups = workCliGroups();
  if (parts.length !== 2 || !Object.hasOwn(groups, parts[0])) return;
  const actions: Record<string, WorkAction> = groups[parts[0] as keyof typeof groups].actions;
  if (Object.hasOwn(actions, parts[1])) return actions[parts[1]][1];
}

export function workCliCommand(
  input: string | CapabilityArguments,
  tool = false,
): { operation: string; command: string; workInput: Record<string, unknown> } | { help: string } {
  const call = typeof input === 'string' ? undefined : input;
  const args = typeof input === 'string' ? input.trim() : input.operation || '';
  const usage = tool
    ? 'portal_work {"operation":"<group>.<action>","input":{}}'
    : 'heart-portal work <group> <action> [<id> | --input {JSON}]';
  if (!args || args === '--help')
    return {
      help: JSON.stringify({
        usage,
        groups: Object.keys(workCliGroups()),
        descriptions: Object.fromEntries(
          Object.entries(workCliGroups()).map(([group, { description }]) => [group, description]),
        ),
        tool: 'portal_work',
        toolHelp: { operation: 'task.get.help' },
        example: tool
          ? { operation: 'task.create', ...workCliGroups().task.actions.create[2] }
          : t('createTaskExample'),
        next: tool ? { operation: 'task' } : 'heart-portal work <group> --help',
      }),
    };
  const [, group = '', action = '', argument = ''] = call
    ? ['', ...args.replace(/\.help$/, '').split('.'), ...(args.endsWith('.help') ? ['--help'] : [])]
    : /^([a-z]+)(?:\s+([a-z]+(?:-[a-z]+)*|--help))?(?:\s+([\s\S]*))?$/.exec(args) || [];
  if (!Object.hasOwn(workCliGroups(), group)) {
    const message = t('unknownCommandGroup', { usage });
    throw new Error(
      tool
        ? JSON.stringify({
            error: 'unknown_operation',
            message,
            allowed: Object.keys(workCliGroups()),
            suggested_call: {},
          })
        : message,
    );
  }
  const { description, actions }: { description: string; actions: Record<string, WorkAction> } =
    workCliGroups()[group as keyof ReturnType<typeof workCliGroups>];
  const groupHelp = (!action || action === '--help') && !argument;
  if (!groupHelp && !Object.hasOwn(actions, action))
    throw new Error(
      tool
        ? JSON.stringify({
            error: 'unknown_operation',
            message: t('unknownToolOperation', { group }),
            allowed: Object.keys(actions).map((name) => group + '.' + name),
            suggested_call: { operation: group },
          })
        : t('unknownOperation', { group }),
    );
  if (groupHelp || argument === '--help') {
    const localFields: Record<string, string> = {
      'create-status': toolFields('create-status'),
      'request-status': toolFields('request-status'),
      'add-project': t('addProjectFields'),
      'attach-directory': t('attachDirectoryFields'),
      context: t('contextFields'),
    };
    const selected: [string, WorkAction][] = groupHelp
      ? Object.entries(actions)
      : [[action, actions[action]]];
    return {
      help: JSON.stringify({
        usage,
        group,
        description,
        next: tool && groupHelp ? { operation: group + '.' + selected[0][0] + '.help' } : undefined,
        actions: selected.map(([name, [syntax, description, example]]) => {
          const [command, option] = syntax.split(' ');
          const work = workCommands()[command];
          const operation = `${group}.${name}`;
          if (tool && groupHelp)
            return {
              operation,
              description: description.split(/(?<=。)|(?<=\.)\s/, 1)[0],
              required: toolInputs[command].required,
            };
          const suffix =
            option === '--input'
              ? ' --input {JSON}'
              : option === '--input?'
                ? ' [--input {JSON}]'
                : option
                  ? ` ${option}${work?.path.includes(':') ? ' | --input {JSON}' : ''}`
                  : '';
          return {
            operation,
            description,
            command: tool ? undefined : `heart-portal work ${group} ${name}${suffix}`,
            fields: tool ? toolFields(command) : (work?.args ?? localFields[command]),
            inputSchema: tool ? toolInputs[command] : undefined,
            requiredId:
              work?.path.match(/:([a-z_]+)/)?.[1] ||
              option?.match(/^<([a-z_]+)>$/)?.[1] ||
              (command === 'attach-directory' ? 'project_id' : undefined),
            toolExample: { operation, ...example },
            pagination: work?.query?.includes('cursor') ? t('paginationHelp') : undefined,
            scene: work?.requiresScene ? workSceneInstructions : undefined,
            example: !tool && command === 'run' ? t('runStartExample') : undefined,
            fallback: command === 'run' ? t('fallbackHelp') : undefined,
            approval: work?.confirm,
          };
        }),
      }),
    };
  }
  const [command, option] = actions[action][0].split(' ');
  const body = /^--input(?:\s+|=)([\s\S]+)$/.exec(argument)?.[1];
  if (!tool) {
    if (option === '--input' || option === '--input?') {
      if (!body && (argument || option === '--input'))
        throw new Error(t('invalidCommandInput', { group, action }));
    } else if (option) {
      if (
        !(body && workCommands()[command]?.path.includes(':')) &&
        (!/^\S+$/.test(argument) || (option === '<task_id>' && !workSessionId.test(argument)))
      )
        throw new Error(t('provideOption', { option }));
    } else if (argument) throw new Error(t('unexpectedArgs', { group, action }));
  }
  const spec = toolInputs[command];
  const idField =
    spec.required.length === 1 && spec.required[0].endsWith('_id') ? spec.required[0] : undefined;
  const id = call?.id ?? argument;
  const raw =
    call?.input ?? (body ? JSON.parse(body) : !id ? {} : idField ? { [idField]: id } : id);
  const operation = group + '.' + action;
  return { operation, command, workInput: toolArguments(command, operation, raw) };
}
