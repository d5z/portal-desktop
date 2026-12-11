import { useEffect, useState, type ReactNode } from 'react';
import type { WorkProject } from '../../../shared/types';
import { validTownIdentity } from '../../../shared/town-identity';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { workPriorities, type WorkAssignee, type WorkGoal, type WorkItem } from '../../../shared/work';
import { readWorkContacts, type WorkModel } from '../models/work';
import { goalStateLabel } from '../models/work-goal-view';
import { canSetTaskParent, showTaskField, type TaskDisplay } from '../models/work-task-view';
import { WorkChoiceList, type WorkChoice } from './work-picker';
import { PropertyButtons, WorkDateProperty, WorkProperties, WorkPropertySelect, type PropertyActions, type WorkProperty } from './work-properties';
import styles from './work-properties.module.scss';
import { WorkPriorityMark } from './work-stage-mark';

const priorities = Object.entries(workPriorities).map(([value, label]) => ({ value, label: value === 'none' ? '无优先级' : label }));
const goalStates = Object.entries(goalStateLabel).map(([value, label]) => ({ value, label }));
const dueDateLabel = '截止日';

function relationChoices(choices: WorkChoice[], icon: WorkIconName) {
  const counts = new Map<string, number>();
  for (const choice of choices) counts.set(choice.label, (counts.get(choice.label) || 0) + 1);
  return choices.map(choice => ({
    ...choice,
    detail: (counts.get(choice.label) || 0) > 1
      ? [choice.detail, choice.value.slice(-8)].filter(Boolean).join(' · ') : choice.detail,
    icon: choice.value ? <WorkIcon name={icon} width="16" height="16" /> : undefined,
  }));
}

export type TaskPropertyColumns = { project: boolean; parent: boolean };

export function WorkTaskProperties({ item, work, display, compact = false, columns, projectName, parentTitle, leading, trailing, className, layout, editRequest }: {
  item: WorkItem; work: WorkModel; display?: TaskDisplay; compact?: boolean; projectName?: string; parentTitle?: string;
  columns?: TaskPropertyColumns; layout?: 'row' | 'facts'; leading?: ReactNode; trailing?: ReactNode; className?: string;
  editRequest?: { field: 'goals' | 'assignee' | 'projectId' };
}) {
  const editable = item.id.startsWith('work_');
  const shown = (field: 'priority' | 'labels' | 'dueDate' | 'assignee') => !compact || !!(display && showTaskField(display, field, false));
  const projects = work.projects;
  const items = work.snapshot?.items || [];
  const project = projects.find(row => row.id === item.projectId);
  const projectTitle = project?.name || projectName || (item.projectId ? '未同步项目' : '无项目');
  const parent = parentTitle || (item.parentId ? items.find(row => row.id === item.parentId)?.title || '未同步父任务' : undefined);
  const fields: WorkProperty[] = [];

  if (shown('priority')) fields.push({ id: 'priority', label: '优先级', icon: 'priority', marker: <WorkPriorityMark priority={item.priority} />, popoverWidth: 168, value: item.priority === 'none' ? undefined : workPriorities[item.priority] + '优先级',
    placeholder: layout === 'row' ? '设置优先级' : undefined,
    editor: actions => <WorkPropertySelect label="优先级" choices={priorities} value={item.priority} actions={actions}
      onSave={value => work.updateTaskFields(item, { priority: value as WorkItem['priority'] })} /> });
  if (!compact || projectName || columns?.project) {
    const projectLocked = !!(item.parentId || item.workspace || item.projectId && (item.runIds.length || items.some(row => row.parentId === item.id)));
    fields.push({ id: 'projectId', label: '所属项目', icon: 'project',
      value: item.projectId ? projectTitle : undefined, hint: item.parentId ? `${projectTitle}（由父任务继承）` : projectLocked ? `${projectTitle}（已有子任务或执行记录）` : undefined,
      editor: projectLocked || !projects.length ? undefined : actions => <WorkPropertySelect label="所属项目" search="搜索项目"
        choices={relationChoices([{ value: '', label: '无项目' }, ...projects.map(row => ({ value: row.id, label: row.name, detail: row.directory || undefined }))], 'project')}
        value={item.projectId} context={!item.projectId && items.some(row => row.parentId === item.id) ? '分配项目时会一并移动子任务。' : `当前所属项目 · ${projectTitle}`} actions={actions}
        onSave={projectId => work.updateTaskFields(item, { projectId })} /> });
  }
  if (!compact || parentTitle || columns?.parent) fields.push({ id: 'parentId', label: '父任务', icon: 'task', value: parent,
    editor: actions => {
      const byId = new Map(items.map(row => [row.id, row]));
      const candidates = items.filter(row => row.id === item.parentId || canSetTaskParent(item, row, byId));
      return <WorkPropertySelect label="父任务" search="搜索父任务" context={parent ? `当前父任务 · ${parent}` : `可选范围 · ${projectTitle}`}
        choices={relationChoices([{ value: '', label: item.parentId ? '解除父级' : '无父任务' },
          ...candidates.map(row => ({ value: row.id, label: row.title, detail: byId.get(row.parentId)?.title }))], 'task')}
        value={item.parentId} actions={actions} onSave={parentId => work.updateTaskFields(item, { parentId })} />;
    } });
  if (!compact && work.goals.length) {
    const linked = work.goals.filter(goal => item.goalIds?.includes(goal.id));
    fields.push({ id: 'goals', label: '支持目标', icon: 'goal',
      value: linked[0]?.title, count: Math.max(0, linked.length - 1), hint: linked.map(goal => goal.title).join('、'),
      editor: actions => <TaskGoalChoices work={work} itemId={item.id} actions={actions} /> });
  }
  if (shown('dueDate')) {
    const date = item.dueDate;
    const overdue = !!date && item.stage !== 'done' && item.stage !== 'cancelled'
      && new Date(date + 'T23:59:59.999').getTime() < Date.now();
    fields.push({ id: 'dueDate', label: dueDateLabel,
      icon: 'deadline', popoverWidth: 284, overdue,
      marker: <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 14V3h8.5l-2 2.7 2 2.8H3.5" /></svg>,
      displayValue: layout === 'row' && date ? date.slice(5).replace('-', '/') : layout === 'facts' ? date : undefined,
      value: date ? (compact ? '' : dueDateLabel + ' ') + date + (overdue && !columns ? ' · 逾期' : '') : undefined,
      hint: overdue && columns ? date + ' · 逾期' : undefined,
      editor: actions => <WorkDateProperty label={dueDateLabel} value={date || ''} actions={actions}
        onSave={value => work.updateTaskFields(item, { dueDate: value })} /> });
  }
  if (shown('labels')) fields.push({ id: 'labels', label: '标签', icon: 'tag', value: item.labels[0],
    count: Math.max(0, item.labels.length - 1), hint: item.labels.join('、'), labels: item.labels,
    editor: actions => <TaskLabelChoices item={item} work={work} actions={actions} /> });
  if (shown('assignee')) fields.push({ id: 'assignee', label: '负责人', icon: 'person', value: item.assignee?.display || item.assignee?.townId,
    editor: actions => <TaskAssigneeChoices item={item} work={work} actions={actions} /> });

  return <WorkProperties label="任务属性" className={className} fields={editable ? fields : fields.map(field => ({ ...field, editor: undefined }))}
    compact={compact} layout={layout} leading={leading} trailing={trailing} editRequest={editRequest} />;
}

function TaskLabelChoices({ item, work, actions }: { item: WorkItem; work: WorkModel; actions: PropertyActions }) {
  const [labels, setLabels] = useState(item.labels);
  const names = [...new Set([...(work.snapshot?.items || []).flatMap(row => row.labels), ...item.labels, ...labels])];
  const options = names.map(name => ({ value: 'label:' + name, label: name }));
  const selection = labels.map(label => 'label:' + label);
  const changed = labels.length !== item.labels.length || labels.some(label => !item.labels.includes(label));
  return <form onSubmit={event => { event.preventDefault(); if (changed) actions.save(() => work.updateTaskFields(item, { labels })); }}>
    <WorkChoiceList label="标签" searchLabel="搜索或创建标签" options={options} selected={selection} multiple busy={actions.busy}
      createOption={name => name.length <= 40 && labels.length < 20 && !names.includes(name)
        ? { value: 'create:' + name, label: `创建「${name}」` } : undefined}
      onSelect={value => {
        const name = value.slice(value.indexOf(':') + 1);
        if (labels.includes(name)) setLabels(labels.filter(label => label !== name));
        else if (labels.length < 20) setLabels([...labels, name]);
      }} />
    {labels.length === 20 && <p className={styles.context}>最多添加 20 个标签。</p>}
    <PropertyButtons actions={actions} changed={changed} />
  </form>;
}

function TaskAssigneeChoices({ item, work, actions }: { item: WorkItem; work: WorkModel; actions: PropertyActions }) {
  const original = item.assignee?.townId || '';
  const [selection, setSelection] = useState(original);
  const [contacts, setContacts] = useState<WorkAssignee[]>([]);
  const [status, setStatus] = useState('正在读取通讯录…');
  useEffect(() => {
    const controller = new AbortController();
    void readWorkContacts(controller.signal).then(entries => { setContacts(entries); setStatus(''); }, () => {
      if (!controller.signal.aborted) setStatus('通讯录暂不可用，可输入完整的 Town ID。');
    });
    return () => controller.abort();
  }, []);
  const byId = new Map(contacts.map(owner => [owner.townId, owner]));
  if (item.assignee && !byId.has(item.assignee.townId)) byId.set(item.assignee.townId, item.assignee);
  const options: WorkChoice[] = [{ value: '', label: '无负责人' }, ...[...byId.values()].map(owner => ({
    value: owner.townId, label: owner.display || owner.townId, detail: owner.display ? owner.townId : undefined,
  }))];
  return <form onSubmit={event => {
    event.preventDefault();
    if (selection !== original) actions.save(() => work.setTaskAssignee(item, selection ? byId.get(selection) || { townId: selection } : null));
  }}>
    <WorkChoiceList label="负责人" options={options} searchLabel="搜索通讯录或输入 Town ID" selected={[selection]} busy={actions.busy}
      createOption={query => query.startsWith('t_') && validTownIdentity(query) && !byId.has(query)
        ? { value: query, label: `选择 ${query}` } : undefined} onSelect={setSelection} />
    {status && <p className={styles.context} role="status">{status}</p>}
    <PropertyButtons actions={actions} changed={selection !== original} />
  </form>;
}

function TaskGoalChoices({ work, itemId, actions }: { work: WorkModel; itemId: string; actions: PropertyActions }) {
  const current = work.snapshot?.items?.find(item => item.id === itemId)?.goalIds || [];
  const options = relationChoices(work.goals.map(goal => ({
    value: goal.id, label: goal.title, action: current.includes(goal.id) ? '解除关联' : '关联',
  })), 'goal');
  return <>
    <WorkChoiceList label="支持目标" options={options} searchLabel="搜索目标" multiple selected={current}
      busy={actions.busy} onSelect={goalId => actions.save(() => work.linkTaskGoal(itemId, goalId, !current.includes(goalId)), true)} />
    <div className={styles.actions}><button type="button" disabled={actions.busy} onClick={actions.cancel}>完成</button></div>
  </>;
}

export function WorkProjectProperties({ project, work, facts }: { project: WorkProject; work: WorkModel; facts?: boolean }) {
  const goal = work.goals.find(row => row.id === project.goalId);
  return <WorkProperties label="项目属性" layout={facts ? 'facts' : undefined} className={styles.objectStrip} fields={work.goals.length || project.goalId ? [{
    id: 'goalId', label: '所属目标', icon: 'goal', value: goal?.title || (project.goalId ? '未同步目标' : undefined),
  }] : []} />;
}

export function WorkGoalProperties({ goal, work }: { goal: WorkGoal; work: WorkModel }) {
  const items = work.snapshot?.items || [];
  const linked = items.filter(item => item.goalIds?.includes(goal.id));
  return <WorkProperties label="目标属性" fields={[
    { id: 'status', label: '目标状态', icon: goal.status === 'done' ? 'check' : 'task', value: goalStateLabel[goal.status],
      editor: actions => <WorkPropertySelect label="目标状态" choices={goalStates} value={goal.status} actions={actions}
        onSave={status => work.saveGoal(goal.id, { status: status as WorkGoal['status'] }, goal.version)} /> },
    { id: 'tasks', label: '直接支持的任务', icon: 'task', value: linked.length ? `直接关联 ${linked.length} 项` : undefined,
      editor: actions => <GoalTaskChoices goalId={goal.id} work={work} actions={actions} /> },
  ]} />;
}

function GoalTaskChoices({ goalId, work, actions }: { goalId: string; work: WorkModel; actions: PropertyActions }) {
  const projects = new Map(work.projects.map(project => [project.id, project.name]));
  const items = work.snapshot?.items || [];
  const linked = items.filter(item => item.goalIds?.includes(goalId)).map(item => item.id);
  const options = relationChoices(items.map(item => ({ value: item.id, label: item.title, detail: projects.get(item.projectId) || '无项目',
    action: linked.includes(item.id) ? '解除关联' : '关联' })), 'task');
  return <>
    <WorkChoiceList label="直接支持的任务" options={options} searchLabel="搜索任务" multiple selected={linked} busy={actions.busy}
      onSelect={itemId => actions.save(() => work.linkTaskGoal(itemId, goalId, !linked.includes(itemId)), true)} />
    <div className={styles.actions}><button type="button" disabled={actions.busy} onClick={actions.cancel}>完成</button></div>
  </>;
}
