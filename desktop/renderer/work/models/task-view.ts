import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localizedLabels, localized, localeTag } from '../../../shared/i18n';
import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject } from '../../../shared/work/types';
import {
  workBlockingQuestion,
  workQueuedLaunch,
  workQueueNotice,
  workDependencyIds,
  workPriorities,
  workStages,
  type WorkGoal,
  type WorkItem,
  type WorkItemFields,
  type WorkOrderGroup,
  type WorkStage,
} from '../../../shared/work/domain';

export type WorkTaskLayout = 'list' | 'board';
export const taskListStages: WorkStage[] = [
  'review',
  'delivery_failed',
  'blocked',
  'in_progress',
  'todo',
  'backlog',
  'done',
  'cancelled',
];

export const taskFilterLabels = localizedLabels({
  projectId: () => t('project'),
  goal: () => commonText('goal'),
  stage: () => t('stage'),
  lifecycle: () => t('lifecycle'),
  priority: () => t('priority'),
  labels: () => t('labels'),
  dueDate: () => t('due'),
});
export type TaskFilterField = keyof typeof taskFilterLabels;
export type TaskFilters = Partial<Record<TaskFilterField, string[]>>;
export type TaskOption = { value: string; label: string; detail?: string };
export type TaskFilterOptions = Record<TaskFilterField, TaskOption[]>;

export const taskGroupLabels = localizedLabels({
  auto: () => t('default'),
  stage: () => t('stage'),
  project: () => t('project'),
  priority: () => t('priority'),
  labels: () => t('labels'),
  dueDate: () => t('due'),
  none: () => t('ungrouped'),
});
export type TaskGrouping = Exclude<keyof typeof taskGroupLabels, 'auto'>;

export type TaskGroup = {
  id: string;
  title: string;
  rows: WorkItem[];
  depths?: Map<string, number>;
  order?: WorkOrderGroup;
  create?: Partial<WorkItemFields>;
  project?: WorkProject;
  stage?: WorkStage;
};
export const taskSortLabels = localizedLabels({
  manual: () => t('manualOrder'),
  updated: () => t('lastUpdated'),
  created: () => t('created'),
  title: () => t('taskName'),
  priority: () => t('priority'),
  dueDate: () => t('due'),
});
export const taskDisplayLabels = localizedLabels({
  project: () => t('project'),
  execution: () => t('runDetails'),
  priority: () => t('priority'),
  dueDate: () => t('due'),
  labels: () => t('labels'),
});
export type TaskDisplayField = keyof typeof taskDisplayLabels;
export interface TaskDisplay {
  layout: WorkTaskLayout;
  group: keyof typeof taskGroupLabels;
  sort: keyof typeof taskSortLabels;
  direction?: 'asc' | 'desc';
  showDone?: boolean;
  showCancelled?: boolean;
  showEmptyGroups?: boolean;
  nested?: boolean;
  fields: Partial<Record<TaskDisplayField, boolean>>;
}

export interface TaskViewState {
  search: string;
  filters: TaskFilters;
  display: TaskDisplay;
}

export interface TaskViewDefinition {
  name: string;
  description: string;
  projectId: string;
  settings: TaskViewState;
}

export interface SavedTaskView extends TaskViewDefinition {
  id: string;
  pinned: boolean;
}

const legacyDisplay: TaskDisplay = {
  layout: 'list',
  group: 'auto',
  sort: 'manual',
  showDone: true,
  showCancelled: true,
  fields: {},
};
export const defaultGoalTaskView: TaskViewState = {
  search: '',
  filters: {},
  display: legacyDisplay,
};
export const defaultTaskView: TaskViewState = {
  search: '',
  filters: {},
  display: { ...legacyDisplay, fields: { dueDate: true, execution: false } },
};

export function readTaskViewSettings(settings: TaskViewState): TaskViewState {
  const { assignee: _assigneeFilter, ...filters } = settings.filters as TaskFilters & {
    assignee?: string[];
  };
  const { assignee: _assigneeField, ...fields } = settings.display
    .fields as TaskDisplay['fields'] & { assignee?: boolean };
  return { ...settings, filters, display: { ...settings.display, fields } };
}

export function readSavedTaskViews(value: unknown): SavedTaskView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap<SavedTaskView>((view) => {
    if (typeof view?.name !== 'string' || typeof view.projectId !== 'string') return [];
    // Views saved before pinning was required appeared in the sidebar by default.
    const definition = {
      id: typeof view.id === 'string' && view.id ? view.id : 'legacy:' + view.name,
      name: view.name,
      description: typeof view.description === 'string' ? view.description : '',
      projectId: view.projectId,
      pinned: view.pinned !== false,
    };
    if (view.settings) return [{ ...definition, settings: readTaskViewSettings(view.settings) }];
    if (view.display && typeof view.search === 'string') {
      const fields = Object.fromEntries(
        (Object.keys(taskDisplayLabels) as TaskDisplayField[]).map((field) => [
          field,
          view.display.properties?.includes(field) ??
            showTaskField(legacyDisplay, field, !!view.projectId),
        ]),
      );
      const order = { updatedAt: 'updated', createdAt: 'created' } as Record<string, string>;
      const sort = order[view.display.order] ?? view.display.order;
      const group = view.display.group === 'projectId' ? 'project' : view.display.group;
      const filters = {
        ...view.filters,
        ...(view.filters?.projectId && {
          projectId: view.filters.projectId.map((id: string) => id || 'unassigned'),
        }),
      };
      return [
        {
          ...definition,
          settings: readTaskViewSettings({
            search: view.search,
            filters,
            display: {
              ...legacyDisplay,
              fields,
              layout: view.layout === 'board' ? 'board' : 'list',
              group: Object.hasOwn(taskGroupLabels, group) ? group : 'auto',
              sort: Object.hasOwn(taskSortLabels, sort) ? (sort as TaskDisplay['sort']) : 'manual',
              direction: view.display.direction === 'desc' ? 'desc' : 'asc',
              nested: view.display.nested !== false,
              showEmptyGroups:
                typeof view.display.showEmpty === 'boolean' ? view.display.showEmpty : undefined,
              showDone: view.display.showDone !== false,
              showCancelled: view.display.showCancelled !== false,
            },
          }),
        },
      ];
    }
    // Older clients stored one value per field and a separate project scope.
    const filters: TaskFilters = {};
    if (view.stage && Object.hasOwn(workStages, view.stage)) filters.stage = [view.stage];
    if (view.priority && Object.hasOwn(workPriorities, view.priority))
      filters.priority = [view.priority];
    return [
      {
        ...definition,
        settings: {
          search: typeof view.query === 'string' ? view.query : '',
          filters,
          display: {
            ...legacyDisplay,
            layout: view.layout === 'board' ? 'board' : 'list',
          },
        },
      },
    ];
  });
}

export function sameTaskViewDefinition(a: TaskViewDefinition, b: TaskViewDefinition) {
  return (
    a.name === b.name &&
    a.description === b.description &&
    a.projectId === b.projectId &&
    sameTaskView(a.settings, b.settings)
  );
}

// Values within one field are OR conditions. Only merge when a single set expresses their intersection.
export function combineTaskFilters(
  saved: TaskFilters,
  temporary: TaskFilters,
): TaskFilters | undefined {
  const combined = { ...saved };
  for (const key of Object.keys(taskFilterLabels) as TaskFilterField[]) {
    const extra = temporary[key];
    if (!extra?.length) continue;
    const original = saved[key];
    if (!original?.length || extra.every((value) => original.includes(value))) {
      combined[key] = extra;
      continue;
    }
    if (original.every((value) => extra.includes(value))) continue;
    if (
      key === 'labels' ||
      key === 'goal' ||
      (key === 'dueDate' && [...original, ...extra].some((value) => value.startsWith('@')))
    )
      return;
    const overlap = original.filter((value) => extra.includes(value));
    if (!overlap.length) return;
    combined[key] = overlap;
  }
  return combined;
}

export function sameTaskView(current: TaskViewState, saved: TaskViewState) {
  const filterFields = Object.keys(taskFilterLabels) as TaskFilterField[];
  const fields = Object.keys(taskDisplayLabels) as TaskDisplayField[];
  const a = current.display;
  const b = saved.display;
  return (
    current.search === saved.search &&
    filterFields.every(
      (field) =>
        JSON.stringify([...(current.filters[field] || [])].sort()) ===
        JSON.stringify([...(saved.filters[field] || [])].sort()),
    ) &&
    a.layout === b.layout &&
    a.group === b.group &&
    a.sort === b.sort &&
    a.direction === b.direction &&
    a.nested === b.nested &&
    a.showDone === b.showDone &&
    a.showCancelled === b.showCancelled &&
    a.showEmptyGroups === b.showEmptyGroups &&
    fields.every((field) => a.fields[field] === b.fields[field])
  );
}

export function taskViewPresentation(display: TaskDisplay, scope: string, filtering: boolean) {
  const board = display.layout === 'board';
  const grouping: TaskGrouping =
    display.group === 'auto' ? (board || scope ? 'stage' : 'project') : display.group;
  return { grouping, showEmptyGroups: display.showEmptyGroups ?? (board && !filtering) };
}

export const taskProjectId = (row: WorkItem) => row.projectId || 'unassigned';
const lifecycleLabels = localized(() => ({
  active: t('incomplete'),
  done: commonText('completed'),
  cancelled: t('cancelled'),
}));
const lifecycle = (stage: WorkStage) =>
  stage === 'done' || stage === 'cancelled' ? stage : 'active';
const includes = (values: string[] | undefined, value: string) =>
  !values?.length || values.includes(value);
const priorityOrder: WorkItem['priority'][] = ['urgent', 'high', 'medium', 'low', 'none'];

function distinguish(options: TaskOption[]) {
  const counts = new Map<string, number>();
  for (const option of options) counts.set(option.label, (counts.get(option.label) || 0) + 1);
  return options.map((option) =>
    counts.get(option.label) === 1 ? { value: option.value, label: option.label } : option,
  );
}

export function taskProjectOptions(projects: readonly WorkProject[]) {
  return distinguish(
    projects.map(({ id, name, directory }) => ({
      value: id,
      label: name,
      detail: directory || id.slice(-8),
    })),
  );
}

export function taskFilterOptions(
  rows: readonly WorkItem[],
  projects: readonly WorkProject[],
  scope: string,
  goals: readonly WorkGoal[] = [],
): TaskFilterOptions {
  const knownProjects = new Set(projects.map((project) => project.id));
  const unknownProjects = [...new Set(rows.map(taskProjectId))].filter(
    (id) => id !== 'unassigned' && !knownProjects.has(id),
  );
  const labels = [...new Set(rows.flatMap((row) => row.labels))].sort((a, b) =>
    a.localeCompare(b, localeTag),
  );
  const dates = [...new Set(rows.map((row) => row.dueDate).filter(Boolean))].sort();
  return {
    goal: [
      { value: '', label: t('noGoal') },
      ...distinguish(
        goals.map((goal) => ({ value: goal.id, label: goal.title, detail: goal.id.slice(-6) })),
      ),
    ],
    projectId: scope
      ? []
      : [
          { value: 'unassigned', label: t('noProject') },
          ...taskProjectOptions(projects),
          ...unknownProjects.map((value) => ({
            value,
            label: t('projectNotSynced'),
            detail: value.slice(-8),
          })),
        ],
    stage: taskListStages.map((value) => ({ value, label: workStages[value] })),
    lifecycle: Object.entries(lifecycleLabels()).map(([value, label]) => ({ value, label })),
    priority: priorityOrder.map((value) => ({ value, label: workPriorities[value] })),
    labels: [
      { value: '', label: t('noLabels') },
      ...labels.map((value) => ({ value, label: value })),
    ],
    dueDate: [
      { value: '', label: t('noDueDate') },
      { value: '@today', label: t('dueToday') },
      { value: '@overdue', label: t('overdue') },
      { value: '@future', label: t('dueLater') },
      ...dates.map((value) => ({ value, label: value })),
    ],
  };
}

export function taskStageMatches(stage: WorkStage, filters: TaskFilters) {
  return includes(filters.stage, stage) && includes(filters.lifecycle, lifecycle(stage));
}

// A task can be moved to In progress by hand. Only a live turn confirms execution.
export function runningTaskRows(items: readonly WorkItem[], runs: ReadonlyMap<string, SceneTask>) {
  const rows: { item: WorkItem; run: SceneTask }[] = [];
  for (const item of items) {
    if (item.stage !== 'in_progress' || workQueuedLaunch(item)) continue;
    const run = runs.get(item.activeRun?.taskId || item.runIds.at(-1) || '');
    if (run?.status !== 'running') continue;
    const check = item.activeRun?.check?.kind;
    if (check === 'input' || check === 'approval' || check === 'offline') continue;
    if (run.waiting && run.waiting.turnId === run.activeTurnId && run.waiting.kind !== 'child')
      continue;
    if (workBlockingQuestion(item) || item.questions?.some((q) => q.status === 'open')) continue;
    rows.push({ item, run });
  }
  return rows.sort((a, b) => b.run.createdAt - a.run.createdAt);
}

export function queuedTaskRows(items: readonly WorkItem[], runs: ReadonlyMap<string, SceneTask>) {
  const rows: { item: WorkItem; reason: string }[] = [];
  for (const item of items) {
    if (item.stage === 'done' || item.stage === 'cancelled') continue;
    const run = runs.get(item.activeRun?.taskId || item.runIds.at(-1) || '');
    if (workQueuedLaunch(item)) {
      rows.push({ item, reason: workQueueNotice() });
    } else if (run?.status === 'queued') {
      rows.push({ item, reason: t('executorQueueNotice') });
    }
  }
  return rows;
}

export function matchTaskView(
  rows: readonly WorkItem[],
  { search, filters }: TaskViewState,
  projects: readonly WorkProject[] = [],
  now = new Date(),
) {
  const needle = search.trim().toLocaleLowerCase();
  const projectGoals = new Map(projects.map((project) => [project.id, project.goalId]));
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
  const matchesGoal = (row: WorkItem) => {
    const goals = [...(row.goalIds || []), projectGoals.get(row.projectId)].filter(Boolean);
    return (
      !filters.goal?.length ||
      filters.goal.some((goal) => (goal ? goals.includes(goal) : !goals.length))
    );
  };
  const matchesDate = (row: WorkItem) =>
    !filters.dueDate?.length ||
    filters.dueDate.some((value) =>
      value === '@today'
        ? row.dueDate === today
        : value === '@future'
          ? row.dueDate > today
          : value === '@overdue'
            ? !!row.dueDate && row.dueDate < today && lifecycle(row.stage) === 'active'
            : row.dueDate === value,
    );
  return rows.filter(
    (row) =>
      (!needle ||
        [row.title, row.description, ...row.labels].some((value) =>
          value.toLocaleLowerCase().includes(needle),
        )) &&
      includes(filters.projectId, taskProjectId(row)) &&
      matchesGoal(row) &&
      taskStageMatches(row.stage, filters) &&
      includes(filters.priority, row.priority) &&
      matchesDate(row) &&
      (!filters.labels?.length ||
        filters.labels.some((label) => (label ? row.labels.includes(label) : !row.labels.length))),
  );
}

export function taskStageVisible(
  stage: WorkStage,
  display: TaskDisplay,
  filters?: TaskFilters,
  savedFilters?: TaskFilters,
) {
  const explicitlyIncluded = (condition?: TaskFilters) =>
    condition?.stage?.includes(stage) || condition?.lifecycle?.includes(stage);
  if (explicitlyIncluded(filters) || explicitlyIncluded(savedFilters)) return true;
  return (
    (stage !== 'done' || display.showDone !== false) &&
    (stage !== 'cancelled' || display.showCancelled !== false)
  );
}

export function orderTaskView(
  rows: WorkItem[],
  sort: TaskDisplay['sort'],
  direction?: TaskDisplay['direction'],
) {
  if (sort === 'manual') return rows;
  const multiplier = (direction ?? (sort === 'updated' ? 'desc' : 'asc')) === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    switch (sort) {
      case 'created':
        return multiplier * (a.createdAt - b.createdAt);
      case 'updated':
        return multiplier * (a.updatedAt - b.updatedAt);
      case 'title':
        return multiplier * a.title.localeCompare(b.title, localeTag);
      case 'priority':
        return multiplier * (priorityOrder.indexOf(a.priority) - priorityOrder.indexOf(b.priority));
      case 'dueDate':
        if (!a.dueDate || !b.dueDate) return Number(!a.dueDate) - Number(!b.dueDate);
        return multiplier * a.dueDate.localeCompare(b.dueDate);
    }
  });
}

export function changeTaskFilter(
  filters: TaskFilters,
  field: TaskFilterField,
  before: string | undefined,
  after: string | undefined,
) {
  const values = (filters[field] || []).filter((value) => value !== before);
  if (after !== undefined && !values.includes(after)) values.push(after);
  const next = { ...filters };
  if (values.length) next[field] = values;
  else delete next[field];
  return next;
}

export function showTaskField(
  display: TaskDisplay,
  field: TaskDisplayField,
  hasProjectContext: boolean,
) {
  return (
    display.fields[field] ?? (field === 'execution' || (field === 'project' && !hasProjectContext))
  );
}

const canStartInStage = (stage: WorkStage) =>
  stage === 'todo' || stage === 'backlog' || stage === 'in_progress';

export function taskGroups(
  rows: WorkItem[],
  grouping: TaskGrouping,
  projects: readonly WorkProject[],
  options: TaskFilterOptions,
  scope: string,
  filters: TaskFilters,
  display: TaskDisplay,
): TaskGroup[] {
  if (grouping === 'none')
    return [
      {
        id: 'all',
        title: '',
        ...taskNesting(rows, display.nested),
        order: scope
          ? { field: 'projectId', value: scope === 'unassigned' ? '' : scope }
          : undefined,
      },
    ];
  const byValue = new Map<string, WorkItem[]>();
  for (const row of rows) {
    const values =
      grouping === 'labels'
        ? row.labels.length
          ? row.labels
          : ['']
        : [grouping === 'project' ? taskProjectId(row) : row[grouping]];
    for (const value of new Set(values)) {
      let group = byValue.get(value);
      if (!group) {
        group = [];
        byValue.set(value, group);
      }
      group.push(row);
    }
  }
  if (grouping === 'stage')
    return taskListStages
      .filter(
        (stage) =>
          taskStageMatches(stage, filters) &&
          (byValue.has(stage) ||
            (stage !== 'delivery_failed' && taskStageVisible(stage, display, filters))),
      )
      .map((stage) => ({
        id: stage,
        title: workStages[stage],
        stage,
        ...taskNesting(byValue.get(stage) ?? [], display.nested),
        order: { field: 'stage', value: stage },
        create: canStartInStage(stage) ? { stage } : undefined,
      }));
  if (grouping === 'project') {
    const destinations = scope
      ? [scope]
      : ['unassigned', ...projects.map((project) => project.id), ...byValue.keys()];
    return [...new Set(destinations)]
      .filter((id) => includes(filters.projectId, id))
      .map((id) => {
        const project = projects.find((candidate) => candidate.id === id);
        const projectId = id === 'unassigned' ? '' : id;
        return {
          id,
          title: project?.name || (projectId ? t('projectNotSynced') : t('unassigned')),
          ...taskNesting(byValue.get(id) ?? [], display.nested),
          project,
          order: { field: 'projectId', value: projectId },
          create: project || !projectId ? { projectId } : undefined,
        };
      });
  }
  const candidates = options[grouping].filter(
    (option) =>
      (grouping !== 'dueDate' || !option.value.startsWith('@')) &&
      (byValue.has(option.value) || includes(filters[grouping], option.value)),
  );
  return candidates.map(({ value, label }) => {
    const metadata = {
      id: value,
      title:
        grouping === 'priority'
          ? value === 'none'
            ? t('noPriority')
            : t('groupPriority', { label })
          : label,
      ...taskNesting(byValue.get(value) ?? [], display.nested),
    };
    if (grouping === 'labels') return { ...metadata, create: { labels: value ? [value] : [] } };
    if (grouping === 'dueDate')
      return { ...metadata, order: { field: 'dueDate', value }, create: { dueDate: value } };
    return {
      ...metadata,
      order: { field: 'priority', value },
      create: { priority: value as WorkItem['priority'] },
    };
  });
}

function taskNesting(rows: WorkItem[], enabled?: boolean) {
  if (!enabled) return { rows };
  const ids = new Set(rows.map((row) => row.id));
  const children = new Map<string, WorkItem[]>();
  for (const row of rows) {
    const key = ids.has(row.parentId) ? row.parentId : '';
    const collection = children.get(key);
    if (collection) collection.push(row);
    else children.set(key, [row]);
  }
  const ordered: WorkItem[] = [];
  const depths = new Map<string, number>();
  const visit = (row: WorkItem, depth: number) => {
    if (depths.has(row.id)) return;
    depths.set(row.id, depth);
    ordered.push(row);
    for (const child of children.get(row.id) || []) visit(child, depth + 1);
  };
  for (const row of children.get('') || []) visit(row, 0);
  for (const row of rows) visit(row, 0);
  return { rows: ordered, depths };
}

export function canMoveTaskStage(item: Pick<WorkItem, 'stage' | 'stageLocked'>, to: WorkStage) {
  return (
    !item.stageLocked &&
    to !== 'delivery_failed' &&
    !(item.stage === 'delivery_failed' && (to === 'done' || to === 'review'))
  );
}

export function taskGroupChange(
  item: WorkItem,
  target: TaskGroup,
  items: readonly WorkItem[],
): Partial<WorkItemFields> | undefined {
  const order = target.order;
  if (target.stage)
    return item.stage !== target.stage && canMoveTaskStage(item, target.stage)
      ? { stage: target.stage }
      : undefined;
  if (target.create?.labels) {
    const label = target.create.labels[0];
    if (label && !item.labels.includes(label)) return { labels: [...item.labels, label] };
    return;
  }
  if (!target.create || !order || item[order.field] === order.value) return;
  if (
    order.field === 'projectId' &&
    (item.parentId ||
      item.workspace ||
      item.runIds.length ||
      item.handoff?.status === 'armed' ||
      item.wakeup?.status === 'armed' ||
      item.wakeup?.status === 'paused' ||
      (item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now()) ||
      item.dependsOn?.length ||
      items.some((row) => row.parentId === item.id || workDependencyIds(row).includes(item.id)))
  )
    return;
  return target.create;
}

export function canSetTaskParent(
  item: WorkItem,
  parent: WorkItem,
  items: ReadonlyMap<string, WorkItem>,
) {
  if (
    !parent.id.startsWith('work_') ||
    item.projectId !== parent.projectId ||
    item.parentId === parent.id
  )
    return false;
  for (
    let ancestor: WorkItem | undefined = parent;
    ancestor;
    ancestor = items.get(ancestor.parentId)
  ) {
    if (ancestor.id === item.id) return false;
  }
  return true;
}
