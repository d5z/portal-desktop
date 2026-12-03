import { useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { workActionStage, workLifecycle, workLifecycles, workPriorities, workStages, type WorkItem } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import type { WorkModel } from '../models/work';
import {
  filterWorkTasks, localTaskDates, todayTaskFacts, workTaskField, type TaskBoardGroup, type TaskColumn, type TaskFilter, type TaskGroup, type TaskSort,
} from '../models/work-task-view';
import { WorkTaskPhase, WorkTaskProperty, WorkTaskState, workPropertyText } from './work-task-properties';
import { WorkTaskRow } from './work-task-row';
import { WorkTaskBoard } from './work-task-board';
import { WorkTopology } from './work-topology';
import { WorkViewSwitch } from './work-view-switch';
import styles from './work.module.scss';

type TaskMenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
const columnNames: Record<TaskColumn, string> = { phase: '阶段', priority: '优先级', assignee: '负责人', planDate: '计划日', dueDate: '截止日', labels: '标签', project: '项目' };
const sortNames: Record<TaskSort, string> = { manual: '手动排序', today: '今日相关性', updatedAt: '更新时间', createdAt: '创建时间', planDate: '计划日', dueDate: '截止日', priority: '优先级' };
const groupNames: Record<TaskGroup, string> = { none: '不分组', today: '今日相关性', phase: '阶段', lifecycle: '生命周期', project: '项目', priority: '优先级' };
const dateOptions = [['', '未设置'], ['today', '今天'], ['tomorrow', '明天'], ['overdue', '今天以前'], ['week', '未来 7 天']];
const todayGroups: Record<string, string> = { overdue: '逾期', planned: '今日计划', due: '临近截止' };

function SortableTaskRow({ task, work, sortable, open, menu, dateFacts, projectName, parentTitle, selection, columns, reference }: {
  task: WorkItem; work: WorkModel; sortable: boolean; open: () => void; menu: TaskMenuProps;
  dateFacts: string; projectName?: string; parentTitle?: string;
  columns: TaskColumn[]; reference?: string;
  selection?: { checked: boolean; disabled: boolean; toggle: () => void };
}) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: task.id, disabled: !sortable });
  const action = workActionStage(task);
  const populated = {
    phase: Boolean(task.phaseId), project: Boolean(projectName), assignee: Boolean(task.assignee),
    priority: task.priority !== 'none', planDate: Boolean(task.planDate), dueDate: Boolean(task.dueDate),
    labels: Boolean(task.labelIds?.length || task.labels.length),
  };
  const notice = task.executionFact === 'running' ? '执行中' : task.executionFact && task.executionFact !== 'accepted' ?
    task.executionFact === 'cancelled' ? '运行已取消' : workStages[task.executionFact] : '';
  return <WorkTaskRow item={task} compactList rowRef={setNodeRef}
    rowStyle={{ transform: CSS.Transform.toString(transform), transition, position: 'relative', zIndex: isDragging ? 1 : undefined }}
    parentTitle={parentTitle} notice={[notice, dateFacts, reference].filter(Boolean).join(' · ')}
    leading={<>
      {sortable && <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} className={styles.taskDrag}
        aria-label={'重排 ' + task.title} title="拖动重排任务"><Icon name="chat-grip" width="14" height="14" /></button>}
      {selection ? <input type="checkbox" aria-label={'选择 ' + task.title} checked={selection.checked}
        disabled={selection.disabled} onChange={selection.toggle} /> : <WorkTaskState work={work} item={task} compact />}
    </>}
    properties={columns.filter(column => column !== 'project' || populated.project).map(column =>
      <div key={column} data-task-column={column} data-empty={!populated[column] || undefined}>
        {column === 'phase' ? <WorkTaskPhase work={work} item={task} compact />
          : column === 'project' ? projectName && <span title={projectName}>{projectName}</span>
            : <WorkTaskProperty work={work} item={task} field={column} compact />}
      </div>)}
    {...menu} onClick={open} onKeyDown={event => {
      menu.onKeyDown?.(event);
      if (event.defaultPrevented || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
      const rows = Array.from(event.currentTarget.closest('[aria-label="任务列表"]')?.querySelectorAll<HTMLButtonElement>(
        'li:not([hidden]) > button[data-work-item]',
      ) || []);
      const visible = rows.filter(row => row.getClientRects().length);
      const next = visible[visible.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) { event.preventDefault(); next.focus(); }
    }} data-fact={action} />;
}

export function WorkTaskList({ work, open, taskMenuProps = () => ({}), scope, scopedItems, renderList, references }: {
  work: WorkModel; open: (item: WorkItem) => void; taskMenuProps?: (item: WorkItem) => TaskMenuProps;
  scope?: string; scopedItems?: WorkItem[]; renderList?: (rows: WorkItem[]) => ReactNode; references?: (item: WorkItem) => string | undefined;
}) {
  const id = useId();
  const [dates, setDates] = useState(localTaskDates);
  const [selection, setSelection] = useState<string[]>();
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(timer);
      const next = localTaskDates();
      setDates(next);
      timer = setTimeout(reset, Math.max(100, next.nextDay - Date.now()) + 100);
    };
    reset();
    window.addEventListener('focus', reset);
    document.addEventListener('visibilitychange', reset);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', reset);
      document.removeEventListener('visibilitychange', reset);
    };
  }, []);
  const options = work.taskSettingsFor(scope);
  const change = (patch: Parameters<WorkModel['updateTaskView']>[0]) => work.updateTaskView(patch, scope);
  const today = !scope && !work.savedViewId && work.taskView === 'today';
  const items = scopedItems || work.snapshot?.items || [];
  const projects = new Map(work.projects.map(project => [project.id, project.name]));
  const titles = new Map(items.map(item => [item.id, item.title]));
  const settings = work.snapshot?.taskSettings;
  const assignees = new Map([['', '未指定'], ['self', '本人'], ['being', 'Being']]);
  for (const item of items) {
    if (item.assignee && 'townId' in item.assignee) assignees.set(item.assignee.townId, workPropertyText('assignee', item.assignee));
  }
  const choices: Record<TaskFilter, [string, [string, string][]]> = {
    lifecycle: ['生命周期', Object.entries(workLifecycles)],
    phase: ['阶段', [['', '无阶段'], ...(settings?.phases.map(({ id, name }): [string, string] => [id, name]) || [])]],
    assignee: ['负责人', Array.from(assignees)],
    project: ['项目', [['unassigned', '未分配项目'], ...projects]],
    goal: ['直接关联目标', [['', '无直接关联'], ...work.goals.map(({ id, title }): [string, string] => [id, title])]],
    label: ['标签', settings?.labels.map(row => [row.id, row.name + (row.archived ? '（已归档）' : '')]) || []],
    priority: ['优先级', Object.entries(workPriorities)],
    planDate: ['计划日', dateOptions as [string, string][]],
    dueDate: ['截止日', dateOptions as [string, string][]],
  };
  for (const field of settings?.numericFields || []) {
    choices[`number:${field.id}`] = [field.name, [
      ['', '未设置'], ['below', `低于 ${field.splitAt} ${field.unit}`], ['above', `${field.splitAt} ${field.unit}及以上`],
    ]];
  }
  const rows = filterWorkTasks(items, today ? 'today' : 'all', options, dates, settings?.numericFields);
  const selected = selection ? rows.filter(task => selection.includes(task.id)) : [];
  const setPriority = async (priority: WorkItem['priority']) => {
    if (!selected.length || bulkBusy) return;
    const endpoint = work.endpoint;
    setBulkBusy(true); setBulkError('');
    const changed = selected.filter(task => task.priority !== priority);
    const results = await Promise.allSettled(changed.map(task => work.workRequest(`items/${task.id}`, 'PATCH', {
      priority, expectedFields: { priority: task.priority },
    })));
    if (endpoint !== work.endpoint) return;
    await work.refresh();
    const failures = changed.filter((_task, index) => results[index].status === 'rejected');
    setSelection(failures.map(task => task.id));
    if (failures.length) setBulkError('部分任务未保存，请查看最新属性后重试：' + failures.map(task => task.title).join('、'));
    setBulkBusy(false);
  };
  const filtered = Boolean(options.query.trim() || Object.values(options.filters).some(values => values?.length) || options.archive);
  const sortable = !selection && options.sort === 'manual' && options.group === 'none' && !options.topology && !filtered;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const groups = new Map<string, WorkItem[]>();
  for (const row of rows) {
    const key = options.group === 'none' ? (today ? '' : workLifecycle(row) === 'open' ? '' : workLifecycle(row))
      : options.group === 'today' ? todayTaskFacts(row, dates).group : workTaskField(row, options.group)[0];
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const groupLabel = (key: string) => options.group === 'today' ? todayGroups[key]
    : options.group === 'none' ? workLifecycles[key as keyof typeof workLifecycles]
      : choices[options.group][1].find(([value]) => value === key)?.[1] || '未设置';
  const ranked = [...groups].sort(([left], [right]) => options.group === 'none'
    ? ['', 'done', 'cancelled'].indexOf(left) - ['', 'done', 'cancelled'].indexOf(right)
    : options.group === 'today' ? Object.keys(todayGroups).indexOf(left) - Object.keys(todayGroups).indexOf(right) : 0);
  const changeFilter = (field: TaskFilter, values: string[]) => change({ filters: { ...options.filters, [field]: values } });
  const missing = Object.entries(options.filters).flatMap(([field, values]) => (values || [])
    .filter(id => !choices[field as TaskFilter]?.[1].some(([key]) => key === id)).map(id => ({ field: field as TaskFilter, id })));
  const filterCount = Object.values(options.filters).reduce((total, values) => total + (values?.length || 0), Number(options.archive));
  const board = !today && options.layout === 'board';
  const boardLabels = choices[options.boardGroup || 'phase']?.[1] || [];
  const openTask = (item: WorkItem) => { change({ focusedId: item.id }); open(item); };
  return <>
    <div className={`${styles.taskListToolbar} ${styles.planToolbar}`}>
      <label className={styles.searchField}>
        <Icon name="rail-search" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <input type="search" aria-label="搜索任务" placeholder="搜索任务" value={options.query}
          onChange={event => change({ query: event.target.value })} />
      </label>
      <select aria-label="筛选项目" value={options.filters.project?.length === 1 ? options.filters.project[0] : ''}
        onChange={event => changeFilter('project', event.target.value ? [event.target.value] : [])}>
        <option value="">全部项目</option>
        {choices.project[1].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button type="button" className={styles.secondaryButton} popoverTarget={id + '-filters'} aria-label="筛选" aria-describedby={filterCount ? id + '-active-filters' : undefined} data-filtered={filterCount > 0 || undefined}>
        筛选{filterCount > 0 && <small id={id + '-active-filters'} aria-label={`已应用 ${filterCount} 个条件`}>{filterCount}</small>}
      </button>
      <div id={id + '-filters'} role="dialog" aria-label="任务筛选" popover="auto" className={styles.taskPropertyPopover}>
        {Object.entries(choices).map(([field, [name, values]]) => <details key={field}>
          <summary>{name}{options.filters[field as TaskFilter]?.length ? ` · ${options.filters[field as TaskFilter]?.length}` : ''}</summary>
          {values.map(([value, label]) => {
            const selected = options.filters[field as TaskFilter] || [];
            return <label key={value}><input type="checkbox" checked={selected.includes(value)} onChange={event => changeFilter(field as TaskFilter,
              event.target.checked ? [...selected, value] : selected.filter(row => row !== value))} />{label}</label>;
          })}
        </details>)}
        {!today && <label><input type="checkbox" checked={options.archive} onChange={event => change({ archive: event.target.checked })} />已归档</label>}
        <button type="button" onClick={() => change({ query: '', filters: {}, archive: false })}>清除筛选条件</button>
      </div>
      {!today && <div role="group" aria-label="布局" className={styles.recordListToolbar}>
        <button type="button" aria-pressed={!board} className={styles.secondaryButton} onClick={() => change({ layout: 'list' })}>List</button>
        <button type="button" aria-pressed={board} className={styles.secondaryButton} onClick={() => {
          setSelection(undefined); change({ layout: 'board', topology: false, ...(!options.layout && !options.filters.lifecycle?.length && { filters: { ...options.filters, lifecycle: ['open'] } }) });
        }}>Board</button>
      </div>}
      <button type="button" className={styles.secondaryButton} popoverTarget={id + '-display'}>显示选项</button>
      <div id={id + '-display'} role="dialog" aria-label="显示选项" popover="auto" className={styles.taskPropertyPopover}>
        <label>排序<select aria-label="排序" value={options.sort} onChange={event => {
          const sort = event.target.value as TaskSort;
          change({ sort, ...(sort === 'manual' && today && { group: 'none' }) });
        }}>
          {Object.entries(sortNames).filter(([key]) => today || key !== 'today').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        {board ? <label>看板分组<select aria-label="看板分组" value={options.boardGroup || 'phase'} onChange={event => change({ boardGroup: event.target.value as TaskBoardGroup })}>
          <option value="phase">阶段</option><option value="assignee">负责人</option><option value="lifecycle">生命周期</option>
          {settings?.numericFields?.map(field => <option key={field.id} value={`number:${field.id}`}>{field.name}（只读）</option>)}
        </select></label> : <label>分组<select aria-label="分组" value={options.group} onChange={event => change({ group: event.target.value as TaskGroup, expanded: [] })}>
          {Object.entries(groupNames).filter(([key]) => today || key !== 'today').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>}
        {Object.entries(columnNames).map(([key, label]) => <label key={key}><input type="checkbox" checked={options.columns.includes(key as TaskColumn)}
          onChange={event => change({ columns: event.target.checked
            ? [...options.columns, key as TaskColumn] : options.columns.filter(value => value !== key) })} />{label}</label>)}
        {!today && !board && !scope && <WorkViewSwitch topology={options.topology} onChange={topology => {
          setSelection(undefined); setBulkError(''); change({ topology });
        }} />}
      </div>
      {!board && rows.length > 0 && (!options.topology || today) && <button type="button" className={styles.secondaryButton} disabled={bulkBusy}
        aria-pressed={Boolean(selection)} onClick={() => {
          setSelection(selection ? undefined : []); setBulkError('');
        }}>{selection ? '结束选择' : '选择任务'}</button>}
    </div>
    {!!missing.length && <div role="status" className={styles.taskBatchActions}>{missing.map(({ field, id }) => <button key={field + id} type="button"
      onClick={() => changeFilter(field, (options.filters[field] || []).filter(value => value !== id))}>移除不可用条件 · {choices[field]?.[0] || '字段已不可用'}</button>)}</div>}
    {selection && <div className={styles.taskBatchActions}>
      <span role="status">已选择 {selected.length} 项</span>
      <select aria-label="批量优先级" value="" disabled={!selected.length || bulkBusy}
        onChange={event => void setPriority(event.target.value as WorkItem['priority'])}>
        <option value="" disabled>设置优先级</option>
        {Object.entries(workPriorities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      {bulkError && <span role="alert">{bulkError}</span>}
    </div>}
    {work.syncError && <div className={styles.error} role="alert">
      <span>{work.snapshot ? '刷新失败，显示上次读取的任务。' : '无法读取任务。'} {work.syncError}</span>
      <button type="button" onClick={() => void work.refresh()}>重试</button>
    </div>}
    {!work.snapshot ? !work.syncError && <p className={styles.hint} role="status">正在读取任务…</p>
      : board ? <WorkTaskBoard work={work} rows={rows} options={options}
        labels={boardLabels} open={openTask} references={references} scope={scope} changeOrder={manualOrder => change({ manualOrder })} />
      : renderList && options.group === 'none' && !selection ? renderList(rows)
      : rows.length ? options.topology && !today ? <WorkTopology items={rows} projects={work.projects} open={id => work.select(id)} />
        : <div className={styles.taskGroups} role="region" aria-label="任务列表">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
            if (!sortable || !over || active.id === over.id) return;
            const manualOrder = rows.map(item => item.id);
            change({ manualOrder: arrayMove(manualOrder, manualOrder.indexOf(String(active.id)), manualOrder.indexOf(String(over.id))) });
          }}>
            {ranked.map(([key, group]) => {
              const collapsible = !today && !options.filters.lifecycle?.length && (options.group === 'none' || options.group === 'lifecycle') &&
                (key === 'done' || key === 'cancelled');
              const expanded = !collapsible || options.expanded.includes(key) || Boolean(options.query.trim());
              return <section key={key} aria-label={key ? groupLabel(key) : undefined}>
                {key && <h3>{collapsible ? <button type="button" aria-expanded={expanded} onClick={() => change({
                  expanded: options.expanded.includes(key) ? options.expanded.filter(id => id !== key) : [...options.expanded, key],
                })}>{groupLabel(key)} <small>{group.length}</small></button> : <>{groupLabel(key)} <small>{group.length}</small></>}</h3>}
                <SortableContext items={group.map(item => item.id)} strategy={verticalListSortingStrategy}>
                  <ul className={`${styles.taskList} ${styles.planTaskList}`} hidden={!expanded}>{group.map(task => {
                    const facts = today ? todayTaskFacts(task, dates) : undefined;
                    return <SortableTaskRow key={task.id} task={task} work={work} sortable={sortable && !collapsible}
                      open={() => openTask(task)} menu={taskMenuProps(task)} projectName={projects.get(task.projectId)} columns={options.columns} reference={references?.(task)}
                      selection={selection && { checked: selection.includes(task.id), disabled: bulkBusy, toggle: () =>
                        setSelection(previous => previous?.includes(task.id) ? previous.filter(id => id !== task.id) : [...(previous || []), task.id]) }}
                      parentTitle={titles.get(task.parentId)} dateFacts={facts ? [
                        facts.planned && '计划今天', facts.due && (facts.overdue ? '已逾期' : task.dueDate === dates.today ? '今天截止' : '明天截止'),
                      ].filter(Boolean).join(' · ') : ''} />;
                  })}</ul>
                </SortableContext>
              </section>;
            })}
          </DndContext>
        </div> : !work.syncError && <div className={styles.empty}>
          <h3>{filtered ? '没有匹配的任务' : today ? '今天没有计划或临近截止的任务' : '还没有任务'}</h3>
          {filtered && <button type="button" onClick={() => change({ query: '', filters: {}, archive: false })}>清除筛选</button>}
        </div>}
  </>;
}
