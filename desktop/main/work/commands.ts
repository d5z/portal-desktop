import { localized } from '../../shared/i18n';
import { t } from '../locales/work';
import { workSessionId } from '../../shared/work/location';
import { workSceneInstructions } from './prompts';

// Being and the renderer share resource handlers. Only these named operations are callable.
type WorkCommand = {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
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
  'read-item': {
    method: 'GET',
    path: '/api/work/items/:item_id',
    view: 'summary',
    query: ['section', 'cursor'],
    args: 'item_id, section? (requirements | children | subtasks), cursor?',
  },
  'read-items': {
    method: 'GET',
    path: '/api/work/items',
    view: 'summary',
    query: ['scope', 'cursor'],
    args: 'scope? (scene | all), cursor?',
  },
  'read-attention': {
    method: 'GET',
    path: '/api/work/attention',
    view: 'summary',
    query: ['scope', 'cursor'],
    args: 'scope? (scene | all), cursor?',
  },
  'read-runs': {
    method: 'GET',
    path: '/api/work/items/:item_id/runs',
    view: 'summary',
    query: ['cursor'],
    args: 'item_id, cursor?',
  },
  'read-run-log': {
    method: 'GET',
    path: '/api/subagent/tasks/:task_id',
    view: 'log',
    query: ['turn_id', 'cursor'],
    args: 'task_id (run_id), turn_id?, cursor?',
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
    args: 'result_id, cursor?',
  },
  create: {
    method: 'POST',
    path: '/api/work/items',
    args: 'title, request_id?, description?, projectId?, goalIds?, executor?, modelSelection?, notifyBeing? (boolean, default true), stage?, priority?, labels?, dueDate?, parentId?, goal? (string, <=2000 bytes), specification? (string, <=5000 bytes), acceptanceCriteria? (string[], <=20 items, <=400 bytes each), isolated? (Git worktree only, requires project directory), splitRef?, quote?, sourceRef?',
  },
  update: {
    method: 'PATCH',
    path: '/api/work/items/:item_id',
    args: 'changed WorkItemFields; notifyBeing? (boolean, applies to subsequent runs), projectId?, expectedProjectId? (empty for unassigned); goal? (string, <=2000 bytes), specification? (string, <=5000 bytes), acceptanceCriteria? (string[], <=20 items, <=400 bytes each), expectedVersion?, sourceRef?',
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
  note: { method: 'POST', path: '/api/work/items/:item_id/notes', args: 'value' },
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
    method: 'POST',
    path: '/api/work/items/:item_id/runs',
    requiresScene: true,
    args: `${sceneField()}, executor?, fallback_executor?, instruction?, request_id?, dispatch_id?`,
  },
  'run-parallel': {
    method: 'POST',
    path: '/api/work/items/:item_id/run-groups',
    requiresScene: true,
    args: `${sceneField()}, request_id, runs: [{item_id, executor?, fallback_executor?, instruction?}] (2–12 direct children)`,
  },
  'resume-run-group': {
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
    args: 'prompt, options?, blocking?',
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
    method: 'POST',
    path: '/api/subagent/tasks',
    requiresScene: true,
    args: `${sceneField()}, workdir?, brief, executor?, modelSelection?, attachments? (internal)`,
  },
  send: {
    method: 'POST',
    path: '/api/subagent/tasks/:task_id/messages',
    args: 'message, attachments? (internal), modelSelection? (internal, null resets to default), question_id? (resume the original run using the saved answer)',
  },
  steer: { method: 'POST', path: '/api/subagent/tasks/:task_id/steer', args: 'message' },
  retry: {
    method: 'POST',
    path: '/api/subagent/tasks/:task_id/retry',
    args: 'modelSelection? (internal, null resets to default)',
  },
  cancel: { method: 'POST', path: '/api/subagent/tasks/:task_id/cancel' },
}));

type WorkAction = readonly [
  command: string,
  description: string,
  example?: { id: string } | { input: Record<string, unknown> },
];

const workCliGroups = localized(
  () =>
    ({
      goal: {
        description: t('goalHelp'),
        actions: {
          plan: ['plan', t('planGoalHelp')],
          list: ['goals', t('listGoalsHelp')],
          get: ['goal <goal_id>', t('getGoalHelp')],
          create: [
            'create-goal --input',
            t('createGoalHelp'),
            { input: { title: t('goalExample') } },
          ],
          update: ['update-goal --input', t('updateGoalHelp')],
          delete: ['delete-goal --input', t('deleteGoalHelp'), { input: { goal_id: 'goal_…' } }],
        },
      },
      project: {
        description: t('projectHelp'),
        actions: {
          list: ['projects', t('listProjectsHelp')],
          get: ['project <project_id>', t('getProjectHelp')],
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
          'attach-directory': ['attach-directory --input', t('attachDirectoryHelp')],
          link: ['link-project --input', t('linkProjectHelp')],
          rename: [
            'rename-project --input',
            t('renameProjectHelp'),
            { input: { project_id: 'proj_…', name: t('newName') } },
          ],
          rules: ['project-rules --input', t('projectRulesHelp')],
          delete: [
            'delete-project --input',
            t('deleteProjectHelp'),
            { input: { project_id: 'proj_…' } },
          ],
        },
      },
      task: {
        description: t('taskHelp'),
        actions: {
          list: ['read-items --input?', t('listTasksHelp')],
          get: ['read-item <item_id>', t('getTaskHelp'), { id: 'work_…' }],
          detail: ['item <item_id>', t('taskDetailHelp'), { id: 'work_…' }],
          attention: ['read-attention --input?', t('taskAttentionHelp')],
          create: [
            'create --input',
            t('createTaskHelp'),
            {
              input: {
                title: t('taskTitleExample'),
                goal: t('taskGoalExample'),
                acceptanceCriteria: [t('taskCriterionExample')],
              },
            },
          ],
          update: [
            'update --input',
            t('updateTaskHelp'),
            { input: { item_id: 'work_…', projectId: 'proj_…', expectedProjectId: '' } },
          ],
          'link-goal': [
            'link-goal --input',
            t('taskLinkHelp'),
            { input: { item_id: 'work_…', goalId: 'goal_…', add: true } },
          ],
          note: ['note --input', t('taskNoteHelp')],
          artifact: ['artifact --input', t('taskArtifactHelp')],
          ask: [
            'ask --input',
            t('taskAskHelp'),
            { input: { item_id: 'work_…', prompt: t('taskQuestionExample') } },
          ],
          answer: ['answer --input', t('taskAnswerHelp')],
          automate: ['automate --input', t('taskAutomationHelp')],
          delete: ['delete --input', t('deleteTaskHelp')],
        },
      },
      run: {
        description: t('runHelp'),
        actions: {
          executors: ['agents', t('executorsHelp')],
          models: ['models --input', t('runModelsHelp'), { input: { executor: 'internal' } }],
          start: [
            'run --input',
            t('startRunHelp'),
            {
              input: {
                item_id: 'work_…',
                scene_id: t('sceneIdExample'),
                executor: 'codex',
                fallback_executor: 'internal',
                request_id: 'first-run',
              },
            },
          ],
          parallel: [
            'run-parallel --input',
            t('parallelRunHelp'),
            {
              input: {
                item_id: 'work_parent',
                scene_id: t('sceneIdExample'),
                request_id: 'parallel-review',
                runs: [
                  { item_id: 'work_child_a', executor: 'codex' },
                  { item_id: 'work_child_b', executor: 'agv' },
                ],
              },
            },
          ],
          group: [
            'read-run-group --input',
            t('runGroupHelp'),
            { input: { item_id: 'work_parent', request_id: 'parallel-review', wait_ms: '3000' } },
          ],
          'resume-group': ['resume-run-group --input', t('resumeGroupHelp')],
          'start-session': ['start --input', t('startSessionHelp')],
          status: ['status <item_id>', t('runStatusHelp'), { id: 'work_…' }],
          decline: ['decline --input', t('declineRunHelp')],
          list: ['read-runs <item_id>', t('runListHelp')],
          history: ['read-run-log <task_id>', t('runHistoryHelp'), { id: 'sub_…' }],
          page: [
            'context --input',
            t('runPageHelp'),
            { input: { snapshot: t('snapshotIdExample'), offset: 24000 } },
          ],
          send: ['send --input', t('runSendHelp')],
          steer: ['steer --input', t('runSteerHelp')],
          retry: ['retry --input', t('runRetryHelp')],
          cancel: ['cancel --input', t('runCancelHelp')],
        },
      },
      delivery: {
        description: t('deliveryHelp'),
        actions: {
          list: ['read-deliveries --input?', t('deliveryListHelp')],
          'for-task': ['read-item-deliveries <item_id>', t('deliveryForTaskHelp')],
          get: ['read-delivery <result_id>', t('deliveryGetHelp'), { id: t('deliveryIdExample') }],
          'review-start': ['review-start --input', t('reviewStartHelp')],
          'review-criterion': [
            'review-criterion --input',
            t('reviewCriterionHelp'),
            {
              input: {
                item_id: 'work_…',
                resultId: t('deliveryIdExample'),
                planVersion: 1,
                index: 0,
                verdict: 'pass',
                evidence: t('reviewEvidenceExample'),
              },
            },
          ],
          accept: ['accept --input', t('acceptDeliveryHelp')],
        },
      },
    }) as const satisfies Record<
      string,
      { description: string; actions: Record<string, WorkAction> }
    >,
);

/** Normalize one Portal CLI invocation before approval and dispatch. */
export function workCliCommand(
  input: string,
  tool = false,
): { command: string } | { help: string } {
  const args = input.trim();
  const usage = tool
    ? 'portal_work {"operation":"<group>.<action>"}'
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
        next: tool ? { operation: '<group>' } : 'heart-portal work <group> --help',
      }),
    };
  const [, group = '', action = '', argument = ''] =
    /^([a-z]+)(?:\s+([a-z]+(?:-[a-z]+)*|--help))?(?:\s+([\s\S]*))?$/.exec(args) || [];
  if (!Object.hasOwn(workCliGroups(), group)) throw new Error(t('unknownCommandGroup', { usage }));
  const { description, actions }: { description: string; actions: Record<string, WorkAction> } =
    workCliGroups()[group as keyof ReturnType<typeof workCliGroups>];
  const groupHelp = (!action || action === '--help') && !argument;
  if (!groupHelp && !Object.hasOwn(actions, action))
    throw new Error(tool ? t('unknownToolOperation', { group }) : t('unknownOperation', { group }));
  if (groupHelp || argument === '--help') {
    const selected: [string, WorkAction][] = groupHelp
      ? Object.entries(actions)
      : [[action, actions[action]]];
    return {
      help: JSON.stringify({
        usage,
        group,
        description,
        actions: selected.map(([name, [syntax, description, example]]) => {
          const [command, option] = syntax.split(' ');
          const work = workCommands()[command];
          const operation = `${group}.${name}`;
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
            fields:
              work?.args ||
              (command === 'add-project'
                ? t('addProjectFields')
                : command === 'attach-directory'
                  ? t('attachDirectoryFields')
                  : command === 'context'
                    ? t('contextFields')
                    : undefined),
            requiredId:
              work?.path.match(/:([a-z_]+)/)?.[1] ||
              option?.match(/^<([a-z_]+)>$/)?.[1] ||
              (command === 'attach-directory' ? 'project_id' : undefined),
            toolExample: example && { operation, ...example },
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
  if (option === '--input' || option === '--input?') {
    if (!argument && option === '--input?') return { command };
    const body = /^--input(?:\s+|=)([\s\S]+)$/.exec(argument)?.[1];
    if (!body)
      throw new Error(
        tool
          ? t('invalidToolInput', { group, action })
          : t('invalidCommandInput', { group, action }),
      );
    return { command: command + ' ' + body };
  }
  if (option) {
    if (workCommands()[command]?.path.includes(':')) {
      const body = /^--input(?:\s+|=)([\s\S]+)$/.exec(argument)?.[1];
      if (body) return { command: command + ' ' + body };
      if (!/^\S+$/.test(argument) || (option === '<task_id>' && !workSessionId.test(argument)))
        throw new Error(t('provideOption', { option }));
      return { command: command + ' ' + JSON.stringify({ [option.slice(1, -1)]: argument }) };
    }
    if (!/^\S+$/.test(argument)) throw new Error(t('provideOption', { option }));
    return { command: command + ' ' + argument };
  }
  if (argument) throw new Error(t('unexpectedArgs', { group, action }));
  return { command };
}
