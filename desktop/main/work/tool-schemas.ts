import type { SchemaObject } from 'ajv';
import { briefBytes, followUpBytes, workImageMime } from '../../shared/work/attachments';
import { workPriorities, workStages, workVerdicts } from '../../shared/work/domain';
import { workRunGroupLimit } from '../../shared/work/executor';
import {
  workGoalId,
  workPageLimit,
  workRequestId,
  workResultId,
  workSessionId,
} from '../../shared/work/location';
import { workDispatchBytes } from './runtime';

function object(properties: Record<string, SchemaObject>, ...required: string[]) {
  return { type: 'object', properties, required, additionalProperties: false };
}
const text = { type: 'string' };
const nonblank = { ...text, pattern: '\\S' };
const flag = { type: 'boolean' };
const version = { type: 'integer', minimum: 1 };
const offset = { type: 'integer', minimum: 0 };
const title = { ...nonblank, maxLength: 200 };
const bytes = (maxUtf8Bytes: number) => ({
  ...text,
  maxUtf8Bytes,
  description: 'Up to ' + maxUtf8Bytes + ' UTF-8 bytes.',
});
const choice = (...values: string[]) => ({ ...text, enum: values });
const array = (items: SchemaObject) => ({ type: 'array', items });
const empty = object({});
const scene_id = { ...text, description: 'Current conversation. Omit when supplied by Portal.' };
const item_id = {
  ...text,
  pattern: '^work_[A-Za-z0-9_-]+$',
  description: 'Work item ID from task.list.',
};
const goal_id = { ...text, pattern: workGoalId.source, description: 'Goal ID from goal.list.' };
const project_id = {
  ...text,
  pattern: '^[A-Za-z0-9_-]+$',
  description: 'Project ID from project.list.',
};
const task_id = {
  ...text,
  pattern: workSessionId.source,
  description: 'Session ID from task.get latest_run.id or run.start-session task_id.',
};
const runTaskId = {
  ...task_id,
  description: 'Copy run_id from run.list or run.history for the selected turn.',
};
const resultId = {
  ...text,
  pattern: workResultId.source,
  description: 'Verified delivery ID from delivery.for-task.',
};
const request_id = {
  ...text,
  pattern: workRequestId.source,
  description: 'Unique per write. Reuse with identical arguments on retry.',
};
const cursor = { ...text, description: 'Copy next_cursor from the same query.' };
const page = object({
  scope: {
    ...choice('scene', 'all'),
    description: 'Use scene for this conversation or all for this Being.',
  },
  cursor,
  limit: { type: 'integer', minimum: 1, maximum: workPageLimit },
});
const itemPage = object({ item_id, cursor }, 'item_id');
const expectedVersion = { ...version, description: 'Current plan_version from task.get.' };
const acceptanceCriteria = { ...array(bytes(400)), maxItems: 20 };
const goal = {
  title,
  outcome: bytes(2500),
  acceptanceCriteria: { ...acceptanceCriteria, maxItems: 12 },
  status: choice('active', 'done'),
  scene_id,
  splitRef: text,
  sourceRef: text,
};
const directory = { ...nonblank, description: 'Absolute directory path on this computer.' };
const projectDirectory = { directory, create_directory: flag };
const rule = { executor: nonblank, instruction: { ...nonblank, maxLength: 1000 } };
const nullable = (schema: SchemaObject) => ({ ...schema, type: ['object', 'null'] });
const reviewer = nullable(object(rule, 'executor', 'instruction'));
const wakeup = {
  ...nullable(
    object(
      {
        ...rule,
        enabled: flag,
        kind: choice('ready', 'at', 'children_done', 'dependencies', 'task_done'),
        at: { type: 'number', description: 'Future Unix time in milliseconds.' },
        itemId: item_id,
      },
      'executor',
      'instruction',
      'kind',
    ),
  ),
  allOf: [
    { if: { properties: { kind: { const: 'at' } } }, then: { required: ['at'] } },
    { if: { properties: { kind: { const: 'task_done' } } }, then: { required: ['itemId'] } },
  ],
};
const stage = choice(...Object.keys(workStages));
const priority = choice(...Object.keys(workPriorities));
const dueDate = { ...text, format: 'work-date', description: 'YYYY-MM-DD or empty to clear.' };
const label = { ...text, maxLength: 40 };
const goalIds = array(goal_id);
const model = { ...nonblank, description: 'Model ID from run.models.' };
const provider = {
  ...nonblank,
  description:
    'Group ID from run.models. Required for internal and deepseek. Omit for other executors.',
};
const modelSelection = {
  ...nullable(object({ model, provider }, 'model')),
  description: 'Select a model on the task before run.start. Use null to reset to the default.',
};
const internalModel = {
  ...modelSelection,
  required: ['model', 'provider'],
  description: 'Internal sessions only. Omit to inherit, null to reset.',
};
// An update without an executor inherits the current task's selection rules at save time.
const executorModel = {
  if: { properties: { executor: { enum: ['', 'internal', 'deepseek'] } } },
  then: { properties: { modelSelection: { required: ['provider'] } } },
  else: { properties: { modelSelection: { not: { type: 'object', required: ['provider'] } } } },
};
const externalModel = {
  if: { required: ['executor'], properties: { executor: { not: { enum: ['', 'internal'] } } } },
  then: {
    properties: {
      modelSelection: { properties: { model: { maxLength: 256 }, provider: { maxLength: 256 } } },
    },
  },
};
const fields = {
  title,
  goal: { ...bytes(2000), description: 'Deliverable, up to 2000 UTF-8 bytes.' },
  acceptanceCriteria,
  description: bytes(15000),
  specification: bytes(5000),
  projectId: { ...text, description: 'Project ID from project.list. Empty to unlink.' },
  parentId: { ...text, description: 'Parent task ID in the same project. Empty to unlink.' },
  goalIds,
  project_id: { ...text, description: 'Alias of projectId.' },
  parent_id: { ...text, description: 'Alias of parentId.' },
  goal_ids: { ...goalIds, description: 'Alias of goalIds.' },
  executor: text,
  modelSelection,
  notifyBeing: flag,
  isolated: flag,
  useWorkDirectory: {
    ...flag,
    description:
      'Run in a managed task folder when the project only groups tasks. Incompatible with isolated.',
  },
  stage: choice(...Object.keys(workStages).filter((name) => name !== 'delivery_failed')),
  priority,
  labels: { ...array(label), maxItems: 20 },
  dueDate,
  scene_id,
  splitRef: text,
  quote: { ...nonblank, maxLength: 2000 },
  sourceRef: text,
};
const dispatch = {
  item_id,
  executor: { ...text, pattern: '^[a-z][a-z0-9-]*$' },
  fallback_executor: { ...text, pattern: '^[a-z][a-z0-9-]*$' },
  instruction: {
    ...bytes(workDispatchBytes),
    description: 'Extra instructions only. Save requirements in goal.',
  },
};
const group = { item_id, request_id };
const session = {
  request_id,
  scene_id,
  attachments: array(
    object(
      {
        name: text,
        mediaType: { ...text, pattern: workImageMime.source },
        data: { ...nonblank, description: 'Base64 image bytes.' },
      },
      'name',
      'mediaType',
      'data',
    ),
  ),
  file_receipts: array(nonblank),
};
const review = { item_id, resultId, expectedVersion };

// CLI syntax and portal_work both normalize to these operation inputs before approval.
export const toolInputs: Record<string, ReturnType<typeof object> & SchemaObject> = {
  plan: empty,
  goals: empty,
  goal: object({ goal_id }, 'goal_id'),
  'create-goal': object({ ...goal, request_id }, 'title'),
  'update-goal': object({ goal_id, ...goal, expectedVersion: version }, 'goal_id'),
  'delete-goal': object({ goal_id, deleteProjects: flag }, 'goal_id'),
  projects: empty,
  project: object({ project_id }, 'project_id'),
  'add-project': {
    ...object({ name: title, ...projectDirectory, goal_id: text }),
    dependencies: { create_directory: ['directory'] },
  },
  'attach-directory': object({ project_id, ...projectDirectory }, 'project_id', 'directory'),
  'link-project': object(
    {
      project_id,
      goal_id: { ...text, description: 'Goal ID, or empty to unlink.' },
      expectedGoalId: text,
    },
    'project_id',
    'goal_id',
  ),
  'rename-project': object({ project_id, name: title }, 'project_id', 'name'),
  'project-rules': {
    ...object(
      {
        project_id,
        executor: text,
        instruction: { ...text, maxLength: 1000 },
        handoff: reviewer,
        portalCallback: flag,
      },
      'project_id',
    ),
    minProperties: 2,
  },
  'delete-project': object({ project_id, deleteTasks: flag }, 'project_id'),
  'read-items': page,
  'read-attention': page,
  'read-item': {
    ...object(
      { item_id, section: choice('requirements', 'children', 'subtasks'), cursor },
      'item_id',
    ),
    dependencies: { cursor: ['section'] },
  },
  item: object({ item_id }, 'item_id'),
  create: {
    ...object({ ...fields, request_id }, 'title'),
    allOf: [
      executorModel,
      externalModel,
      {
        if: { required: ['modelSelection'], properties: { modelSelection: { type: 'object' } } },
        then: { required: ['executor'], properties: { executor: nonblank } },
      },
    ],
    dependencies: { quote: ['splitRef'] },
  },
  'create-status': object({ request_id, scene_id, splitRef: text }, 'request_id'),
  update: {
    ...object(
      {
        item_id,
        ...fields,
        expectedProjectId: text,
        expectedParentId: text,
        expectedPriority: priority,
        expectedDueDate: dueDate,
        expectedStage: stage,
        expectedResultId: resultId,
        expectedVersion,
        addLabel: { ...label, ...nonblank },
      },
      'item_id',
    ),
    dependencies: { executor: { allOf: [executorModel, externalModel] }, quote: ['splitRef'] },
    not: { required: ['labels', 'addLabel'] },
  },
  'link-goal': object({ item_id, goalId: goal_id, add: flag }, 'item_id', 'goalId', 'add'),
  note: object(
    { item_id, request_id, value: { ...nonblank, maxLength: 8000 } },
    'item_id',
    'value',
  ),
  artifact: object(
    {
      item_id,
      value: {
        ...nonblank,
        maxLength: 2048,
        description:
          'HTTPS link or working folder file. Use an absolute path if the project folder differs.',
      },
      result_id: resultId,
    },
    'item_id',
    'value',
  ),
  ask: object(
    {
      item_id,
      request_id,
      prompt: { ...nonblank, maxLength: 1000 },
      options: { ...array({ ...nonblank, maxLength: 200 }), maxItems: 8 },
      blocking: flag,
    },
    'item_id',
    'prompt',
  ),
  answer: {
    ...object(
      {
        item_id,
        id: {
          ...nonblank,
          description:
            'Question ID from task.detail or the delegate_ ID explicitly provided by the user for this choice.',
        },
        action: choice('answer', 'defer', 'reopen'),
        answer: { ...nonblank, maxLength: 2000 },
      },
      'item_id',
      'id',
      'action',
    ),
    if: { properties: { action: { const: 'answer' } } },
    then: { required: ['answer'] },
  },
  automate: {
    ...object(
      {
        item_id,
        scene_id,
        dependsOn: array(item_id),
        wakeup,
        handoff: {
          ...nullable(object({ ...rule, requireHumanAcceptance: flag }, 'executor', 'instruction')),
          not: {
            required: ['executor', 'requireHumanAcceptance'],
            properties: { executor: { const: 'being' }, requireHumanAcceptance: { const: true } },
            type: 'object',
          },
        },
      },
      'item_id',
    ),
    anyOf: [{ required: ['dependsOn'] }, { required: ['wakeup'] }, { required: ['handoff'] }],
  },
  delete: object({ item_id }, 'item_id'),
  agents: empty,
  models: object({ executor: nonblank }, 'executor'),
  run: {
    ...object({ ...dispatch, scene_id, request_id, dispatch_id: nonblank }, 'item_id'),
    not: { required: ['dispatch_id', 'request_id'] },
    dependencies: { dispatch_id: ['executor'] },
  },
  'run-parallel': object(
    {
      ...group,
      scene_id,
      runs: {
        ...array(
          object({ ...dispatch, item_id: { ...item_id, pattern: '^work_[0-9a-f-]+$' } }, 'item_id'),
        ),
        minItems: 2,
        maxItems: workRunGroupLimit,
        description: 'Distinct direct children of the parent item.',
      },
    },
    'item_id',
    'request_id',
    'runs',
  ),
  'read-run-group': object(
    {
      ...group,
      wait_ms: {
        ...text,
        pattern: '^(?:[0-9]{1,3}|[0-4][0-9]{3}|5000)$',
        description: '0 to 5000 milliseconds as a string.',
      },
    },
    'item_id',
    'request_id',
  ),
  'resume-run-group': object({ ...group, scene_id }, 'item_id', 'request_id'),
  start: {
    ...object(
      {
        ...session,
        executor: text,
        modelSelection,
        workdir: directory,
        brief: { ...bytes(briefBytes), ...nonblank },
      },
      'brief',
    ),
    allOf: [
      executorModel,
      {
        ...externalModel,
        then: {
          ...externalModel.then,
          allOf: [
            { not: { required: ['executor', 'attachments'] } },
            { not: { required: ['executor', 'file_receipts'] } },
          ],
        },
      },
      {
        if: { required: ['file_receipts'], properties: { file_receipts: { minItems: 1 } } },
        then: { properties: { brief: bytes(followUpBytes) } },
      },
    ],
  },
  'request-status': object(
    { operation: choice('run.send', 'run.start-session'), request_id, scene_id },
    'operation',
    'request_id',
  ),
  status: object({ item_id, request_id }, 'item_id'),
  decline: object(
    { item_id, scene_id, dispatch_id: nonblank, error: { ...nonblank, maxLength: 240 } },
    'item_id',
    'dispatch_id',
    'error',
  ),
  'read-runs': itemPage,
  'read-run-log': object({ task_id, turn_id: text, cursor }, 'task_id'),
  context: object({ snapshot: nonblank, offset }, 'snapshot', 'offset'),
  send: object(
    {
      task_id,
      message: { ...bytes(followUpBytes), ...nonblank },
      question_id: { ...text, pattern: '^[a-f0-9-]{36}$' },
      modelSelection: internalModel,
      ...session,
    },
    'task_id',
    'message',
  ),
  steer: object(
    {
      task_id: runTaskId,
      expected_turn_id: {
        ...nonblank,
        description:
          'Required for external sessions. Copy the running turn_id from run.list or run.history.',
      },
      message: { ...bytes(briefBytes), ...nonblank },
    },
    'task_id',
    'message',
  ),
  retry: object(
    {
      task_id: runTaskId,
      input_turn_id: {
        ...nonblank,
        description:
          'Required for external sessions. Copy the full failed turn_id from run.list or run.history.',
      },
      modelSelection: internalModel,
    },
    'task_id',
  ),
  cancel: object({ task_id }, 'task_id'),
  'read-deliveries': object({ item_id, cursor }),
  'read-item-deliveries': itemPage,
  'read-delivery': object({ result_id: resultId, cursor }, 'result_id'),
  'retry-archive': object({ item_id, resultId }, 'item_id', 'resultId'),
  'review-start': object(review, 'item_id', 'resultId', 'expectedVersion'),
  'review-criterion': object(
    {
      item_id,
      resultId,
      planVersion: version,
      index: offset,
      verdict: choice(...Object.keys(workVerdicts)),
      evidence: { ...nonblank, maxLength: 2000 },
    },
    'item_id',
    'resultId',
    'planVersion',
    'index',
    'verdict',
    'evidence',
  ),
  accept: object(
    { ...review, deliveryPlanVersion: version },
    'item_id',
    'resultId',
    'expectedVersion',
  ),
};
