import { workLifecycle, type WorkItem, type WorkNumericField } from '../../../shared/work';

export type TaskView = 'all' | 'today';
export type TaskSort = 'manual' | 'today' | 'updatedAt' | 'createdAt' | 'planDate' | 'dueDate' | 'priority';
export type TaskGroup = 'none' | 'today' | 'phase' | 'lifecycle' | 'project' | 'priority';
export type TaskFilter = `number:${string}` | 'lifecycle' | 'phase' | 'assignee' | 'project' | 'goal' | 'label' | 'priority' | 'planDate' | 'dueDate';
export type TaskBoardGroup = `number:${string}` | 'priority' | 'phase' | 'assignee' | 'lifecycle';
export type TaskColumn = 'priority' | 'phase' | 'assignee' | 'planDate' | 'dueDate' | 'labels' | 'project';
export type WorkTaskView = {
  query: string;
  filters: Partial<Record<TaskFilter, string[]>>;
  columns: TaskColumn[];
  sort: TaskSort;
  group: TaskGroup;
  archive: boolean;
  manualOrder: string[];
  scrollTop: number;
  focusedId: string;
  topology: boolean;
  expanded: string[];
  layout?: 'list' | 'board';
  boardGroup?: TaskBoardGroup;
  showTaskId?: boolean;
};
export type SavedWorkView = { id: string; name: string; options: WorkTaskView };
export function savedWorkViewOptions(options: WorkTaskView): WorkTaskView {
  return { ...structuredClone(options), focusedId: '', scrollTop: 0 };
}

export function defaultWorkTaskView(view: TaskView): WorkTaskView {
  return {
    query: '', filters: {}, columns: ['planDate', 'dueDate', 'project', 'priority'],
    sort: view === 'today' ? 'today' : 'manual', group: view === 'today' ? 'today' : 'none',
    archive: false, manualOrder: [], scrollTop: 0, focusedId: '', topology: false, expanded: [],
  };
}

export function localTaskDates(now = new Date()) {
  const format = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const after = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
  return { today: format(now), tomorrow: format(after), week: format(week), nextDay: after.valueOf() };
}

export function todayTaskFacts(item: WorkItem, dates: ReturnType<typeof localTaskDates>) {
  const planned = item.planDate === dates.today;
  const due = Boolean(item.dueDate && item.dueDate <= dates.tomorrow);
  const overdue = due && item.dueDate < dates.today;
  return { planned, due, overdue, group: overdue ? 'overdue' : planned ? 'planned' : 'due' };
}

const priorityOrder = ['urgent', 'high', 'medium', 'low', 'none'];
export function workTaskField(item: WorkItem, field: TaskFilter, definitions?: WorkNumericField[]): string[] {
  if (field.startsWith('number:')) {
    const id = field.slice(7);
    const definition = definitions?.find(row => row.id === id);
    const value = item.numericValues?.[id];
    return !definition ? [] : [value === undefined ? '' : value < definition.splitAt ? 'below' : 'above'];
  }
  switch (field) {
    case 'lifecycle': return [workLifecycle(item)];
    case 'phase': return [item.phaseId || ''];
    case 'assignee': return [item.assignee ? 'role' in item.assignee ? item.assignee.role : item.assignee.townId : ''];
    case 'project': return [item.projectId || 'unassigned'];
    case 'goal': return item.goalIds?.length ? item.goalIds : [''];
    case 'label': return item.labelIds || [];
    case 'priority': return [item.priority];
    case 'planDate': return [item.planDate || ''];
    case 'dueDate': return [item.dueDate];
    default: return [];
  }
}

export function filterWorkTasks(items: readonly WorkItem[], view: TaskView, options: WorkTaskView, dates: ReturnType<typeof localTaskDates>, definitions?: WorkNumericField[]) {
  const query = options.query.trim().toLowerCase();
  const dateMatches = (day: string, value: string) => {
    if (!day) return value === '';
    switch (value) {
      case 'overdue': return day < dates.today;
      case 'today': return day === dates.today;
      case 'tomorrow': return day === dates.tomorrow;
      case 'week': return day >= dates.today && day <= dates.week;
      default: return false;
    }
  };
  const index = new Map(options.manualOrder.map((id, index) => [id, index]));
  const todayOrder = ['overdue', 'planned', 'due'];
  const dateOrder = (a?: string, b?: string) => (a || '9999-99-99').localeCompare(b || '9999-99-99');
  return items.filter(item => {
    if (Boolean(item.archived) !== options.archive) return false;
    if (view === 'today') {
      const facts = todayTaskFacts(item, dates);
      if (workLifecycle(item) !== 'open' || (!facts.planned && !facts.due)) return false;
    }
    if (query && ![item.title, item.description, ...item.labels].some(value => value.toLowerCase().includes(query))) return false;
    return Object.entries(options.filters).every(([field, filter]) => !filter?.length ||
      workTaskField(item, field as TaskFilter, definitions).some(value => filter.some(checked =>
        field === 'planDate' || field === 'dueDate' ? dateMatches(value, checked) : value === checked)));
  }).sort((a, b) => {
    let order = 0;
    switch (options.sort) {
      case 'manual': order = (index.get(a.id) ?? Infinity) - (index.get(b.id) ?? Infinity); break;
      case 'today': order = todayOrder.indexOf(todayTaskFacts(a, dates).group) - todayOrder.indexOf(todayTaskFacts(b, dates).group)
        || dateOrder(a.dueDate, b.dueDate); break;
      case 'priority': order = priorityOrder.indexOf(a.priority) - priorityOrder.indexOf(b.priority); break;
      case 'dueDate': order = dateOrder(a.dueDate, b.dueDate); break;
      case 'planDate': order = dateOrder(a.planDate, b.planDate); break;
      case 'updatedAt': order = b.updatedAt - a.updatedAt; break;
      case 'createdAt': order = b.createdAt - a.createdAt; break;
    }
    return order || (options.sort === 'manual' ? a.createdAt - b.createdAt : b.createdAt - a.createdAt) || a.id.localeCompare(b.id);
  });
}
