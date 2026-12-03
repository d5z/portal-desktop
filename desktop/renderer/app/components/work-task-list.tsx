import { useEffect, useId, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import * as Menu from '@radix-ui/react-menu';
import { WorkSubmenu, type WorkMenuAction } from './work-action-menu';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { workActionStage, workLifecycle, workPriorities, workStages, type WorkItem } from '../../../shared/work';
import { IconButton } from '../../shared/components/icon-button';
import { Icon, type IconName } from '../../shared/icons/icon';
import type { WorkModel } from '../models/work';
import {
  filterWorkTasks, localTaskDates, todayTaskFacts, workTaskField, type TaskBoardGroup, type TaskColumn, type TaskFilter, type TaskGroup, type TaskSort,
} from '../models/work-task-view';
import { WorkTaskPhase, WorkTaskProperty, WorkTaskState, taskStateLabels, priorityIcons, focusWorkPicker, workPickerKeys, workPropertyText } from './work-task-properties';
import { workPhaseIcon } from './work-stage-mark';
import { WorkTaskRow } from './work-task-row';
import sourceBoard from './plan-source/kanban.module.scss';
import { WorkTaskBoard } from './work-task-board';
import { WorkTopology } from './work-topology';
import { WorkSavedViewControls } from './work-saved-view';
import { SourceFilter, SourceNewTask, SourceTaskTag } from './plan-source/exported-controls';
import styles from './work.module.scss';

type TaskMenuProps = Pick<HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
const columnNames: Record<TaskColumn, string> = { phase: '阶段', priority: '优先级', assignee: '负责人', planDate: '计划日', dueDate: '截止日', labels: '标签', project: '项目' };
const filterIcons: Record<string, IconName> = {
  lifecycle: 'lucide-circle-dot', phase: 'lucide-layers', assignee: 'lucide-user-round', project: 'lucide-folder',
  goal: 'lucide-target', label: 'lucide-tag', priority: 'work-priority-bars', planDate: 'lucide-calendar-range', dueDate: 'lucide-calendar-clock',
};
const sortNames: Record<TaskSort, string> = { manual: '手动排序', today: '今日相关性', updatedAt: '更新时间', createdAt: '创建时间', planDate: '计划日', dueDate: '截止日', priority: '优先级' };
const groupNames: Record<TaskGroup, string> = { none: '不分组', today: '今日相关性', phase: '阶段', lifecycle: '任务状态', project: '项目', priority: '优先级' };
const dateOptions = [['', '未设置'], ['today', '今天'], ['tomorrow', '明天'], ['overdue', '今天以前'], ['week', '未来 7 天']];
const todayGroups: Record<string, string> = { overdue: '逾期', planned: '今日计划', due: '临近截止' };

function SortableTaskRow({ task, work, sortable, open, menu, dateFacts, projectName, parentTitle, selection, columns, reference, showDateLabel }: {
  task: WorkItem; work: WorkModel; sortable: boolean; open: () => void; menu: TaskMenuProps;
  dateFacts: string; projectName?: string; parentTitle?: string;
  columns: TaskColumn[]; reference?: string; showDateLabel?: boolean;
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
  return <WorkTaskRow item={task} compactList rowRef={setNodeRef} dragging={isDragging}
    rowStyle={{ transform: CSS.Transform.toString(transform), transition, position: 'relative', zIndex: isDragging ? 1 : undefined }}
    parentTitle={parentTitle} notice={[notice, dateFacts, reference].filter(Boolean).join(' · ')}
    leading={<>
      {sortable && <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} className={styles.taskDrag}
        aria-label={'重排 ' + task.title} title="拖动重排任务"><Icon name="lucide-grip-vertical" width="14" height="14" /></button>}
      {!selection && columns.includes('priority') && <span className={styles.taskRowPriority} data-priority={task.priority}>
        <WorkTaskProperty work={work} item={task} field="priority" compact iconOnly />
      </span>}
      {selection ? <input type="checkbox" aria-label={'选择 ' + task.title} checked={selection.checked}
        disabled={selection.disabled} onChange={selection.toggle} /> : <WorkTaskState work={work} item={task} compact />}
    </>}
    properties={<>
      {columns.filter(column => column !== 'priority' && populated[column]).map(column =>
        <div key={column} data-task-column={column}>
          {column === 'phase' ? <WorkTaskPhase work={work} item={task} compact />
            : column === 'project' ? projectName && <SourceTaskTag title={projectName}
              leading={<Icon name="lucide-folder" width="12" height="12" strokeWidth="1.55" />}>{projectName}</SourceTaskTag>
              : <WorkTaskProperty work={work} item={task} field={column} compact listTag showDateLabel={showDateLabel} />}
        </div>)}
    </>}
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

export type BoardMoveMenu = { group: TaskBoardGroup; choices: WorkMenuAction[] };
export type WorkTaskMenu = (item: WorkItem, boardMove?: BoardMoveMenu) => TaskMenuProps;

export function WorkTaskList({ work, open, taskMenuProps, scope, scopedItems, renderList, references, askBeingToRecord, embeddedHeader, projectScope }: {
  work: WorkModel; open: (item: WorkItem) => void; taskMenuProps: WorkTaskMenu;
  scope?: string; scopedItems?: WorkItem[]; renderList?: (rows: WorkItem[], renderRow: (row: WorkItem, nested?: boolean) => ReactNode, revealMatches: boolean) => ReactNode; references?: (item: WorkItem) => string | undefined;
  askBeingToRecord?: () => void;
  embeddedHeader?: { title: string; actions?: ReactNode; emptyMessage?: string };
  projectScope?: string;
}) {
  const id = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  const [dates, setDates] = useState(localTaskDates);
  const [selection, setSelection] = useState<string[]>();
  const [collapsedMatches, setCollapsedMatches] = useState<{ query: string; groups: string[] }>();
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
    lifecycle: ['任务状态', Object.entries(taskStateLabels)],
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
    : options.group === 'none' ? (key === 'done' ? '已完成' : key === 'cancelled' ? '已取消' : '待完成')
      : choices[options.group][1].find(([value]) => value === key)?.[1] || '未设置';
  const ranked = [...groups].sort(([left], [right]) => options.group === 'none'
    ? ['', 'done', 'cancelled'].indexOf(left) - ['', 'done', 'cancelled'].indexOf(right)
    : options.group === 'today' ? Object.keys(todayGroups).indexOf(left) - Object.keys(todayGroups).indexOf(right) : 0);
  const changeFilter = (field: TaskFilter, values: string[]) => change({ filters: { ...options.filters, [field]: values } });
  const activeFilters = Object.entries(options.filters).flatMap(([key, values]) => {
    const field = key as TaskFilter;
    return (values || []).map(value => ({
      field, value, label: choices[field]?.[1].find(([id]) => id === value)?.[1] || '不可用的条件',
      name: choices[field]?.[0] || '筛选',
    }));
  });
  const filterCount = activeFilters.length + Number(options.archive);
  const empty = Boolean(work.snapshot && !work.syncError && !rows.length);
  const emptyMessage = !items.length && embeddedHeader?.emptyMessage;
  const firstTaskEmpty = empty && !filtered && !today && !scope && !work.savedViewId && Boolean(askBeingToRecord);
  const filteredEmpty = empty && filtered && !emptyMessage;
  const board = !today && options.layout === 'board';
  const topology = !today && !board && options.topology;
  const showTaskRelationsOption = !today && (!scope || Boolean(projectScope));
  const inboxTabs = board && !scope;
  const visibleFilters = activeFilters.filter(({ field, value }) => !(inboxTabs && field === 'lifecycle'
    && options.filters.lifecycle?.length === 1 && (value === 'done' || value === 'open')));
  const clearLabel = options.query.trim() ? filterCount ? '清除搜索和筛选' : '清除搜索' : '清除筛选条件';
  const showSearchChip = Boolean(embeddedHeader && !projectScope && options.query.trim());
  const lifecycleScope = inboxTabs ? filterWorkTasks(items, 'all', { ...options, filters: { ...options.filters, lifecycle: [] } }, dates, settings?.numericFields) : [];
  const boardLabels = choices[options.boardGroup || 'phase']?.[1] || [];
  const adjustSearch = () => {
    const popup = searchInput.current?.closest<HTMLElement>('[popover]');
    if (popup && !popup.matches(':popover-open')) document.querySelector<HTMLElement>(`[popovertarget="${window.CSS.escape(popup.id)}"]`)?.click();
    searchInput.current?.focus();
  };
  const openTask = (item: WorkItem) => { change({ focusedId: item.id }); open(item); };
  const search = <label className={styles.searchField}>
    <Icon name="lucide-search" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <input ref={searchInput} type="search" aria-label="搜索任务" placeholder="搜索任务" value={options.query}
      onChange={event => change({ query: event.target.value })} />
  </label>;
  return <WorkSavedViewControls work={work} available={!scope && !today}>{viewActions => {
    const toolbar = <div className={styles.planToolbar} role="group" aria-label="任务工具栏">
      {embeddedHeader && !projectScope ? <>
        <h2>{embeddedHeader.title}</h2>
        {!emptyMessage && <><IconButton className={styles.goalIconAction} label="搜索任务" popoverTarget={id + '-search'} aria-haspopup="dialog"
          data-has-value={Boolean(options.query.trim()) || undefined}>
          <Icon name="lucide-search" width="16" height="16" strokeWidth="1.55" />
        </IconButton>
        <div id={id + '-search'} role="dialog" aria-label="搜索任务" popover="auto" className={styles.taskPropertyPopover}
          onToggle={event => { if (event.newState === 'open') searchInput.current?.focus(); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
            event.preventDefault();
            event.currentTarget.hidePopover();
          }}>
          {search}
        </div></>}
      </> : <>
        {work.snapshot && inboxTabs && !firstTaskEmpty ? <div className={sourceBoard.tabs} role="group" aria-label="按任务状态查看">
          {([['', '全部'], ['open', '未完成'], ['done', '已完成']] as const).map(([value, name]) => {
            const count = value ? lifecycleScope.filter(row => workLifecycle(row) === value).length : lifecycleScope.length;
            const lifecycle = options.filters.lifecycle || [];
            return <button type="button" key={name} aria-label={name + ' · ' + count}
              aria-pressed={value ? lifecycle.length === 1 && lifecycle[0] === value : !lifecycle.length}
              onClick={() => changeFilter('lifecycle', value ? [value] : [])}>{name}<small>{count}</small></button>;
          })}
        </div> : <span className={styles.taskResultCount}>{work.snapshot ? `${rows.length} 项任务` : ''}</span>}
        {search}
      </>}
      {!emptyMessage && <><Menu.Root open={filterOpen} onOpenChange={setFilterOpen} modal={false}>
        <Menu.Anchor asChild><SourceFilter ref={filterButton} className={styles.taskTool} title="筛选任务" aria-label="筛选"
          aria-haspopup="menu" aria-expanded={filterOpen} onClick={() => setFilterOpen(!filterOpen)}
          onKeyDown={event => { if (['ArrowDown', 'Enter', ' '].includes(event.key)) { event.preventDefault(); setFilterOpen(true); } }}
          aria-describedby={filterCount ? id + '-active-filters' : undefined} data-filtered={filterCount > 0 || undefined}>
          {filterCount > 0 && <small id={id + '-active-filters'} aria-label={`已应用 ${filterCount} 个条件`}>{filterCount}</small>}
        </SourceFilter></Menu.Anchor>
        <Menu.Portal><Menu.Content className={styles.menuSurface} aria-label="任务筛选" align="end" sideOffset={4} collisionPadding={6} loop
          onKeyDownCapture={event => {
            if (event.key === 'Tab') { event.preventDefault(); setFilterOpen(false); filterButton.current?.focus({ preventScroll: true }); }
          }}
          onInteractOutside={event => { if (filterButton.current?.contains(event.target as Node)) event.preventDefault(); }}
          onCloseAutoFocus={event => { event.preventDefault(); if (document.activeElement === document.body) filterButton.current?.focus({ preventScroll: true }); }}>
          {Object.entries(choices).map(([field, [name, values]]) => {
            const selected = options.filters[field as TaskFilter] || [];
            return <WorkSubmenu key={field} label={name} icon={filterIcons[field] || 'lucide-sliders-horizontal'} count={selected.length}>
              {values.map(([value, label]) => <Menu.CheckboxItem key={value} className={styles.menuItem} checked={selected.includes(value)}
                onSelect={event => event.preventDefault()} onCheckedChange={checked => changeFilter(field as TaskFilter,
                  checked ? [...selected, value] : selected.filter(row => row !== value))}>
                {field === 'phase' && <Icon name={workPhaseIcon(value)} width="14" height="14" style={{ color: settings?.phases.find(phase => phase.id === value)?.color }} />}
                {field === 'priority' && <Icon name={priorityIcons[value as WorkItem['priority']]} width="14" height="14" data-priority-glyph={value} />}
                <span>{label}</span><Menu.ItemIndicator><Icon name="chat-check" width="14" height="14" /></Menu.ItemIndicator>
              </Menu.CheckboxItem>)}
              {!values.length && <Menu.Item className={styles.menuItem} disabled>暂无可选项</Menu.Item>}
            </WorkSubmenu>;
          })}
          <Menu.Separator className={styles.menuSeparator} />
          {!today && <Menu.CheckboxItem className={styles.menuItem} checked={options.archive} onSelect={event => event.preventDefault()}
            onCheckedChange={archive => change({ archive })}><span>只看已归档任务</span><Menu.ItemIndicator><Icon name="chat-check" width="14" height="14" /></Menu.ItemIndicator></Menu.CheckboxItem>}
          <Menu.Item className={styles.menuItem} disabled={!filterCount && !options.query}
            onSelect={() => change({ query: '', filters: {}, archive: false })}>{clearLabel}</Menu.Item>
        </Menu.Content></Menu.Portal>
      </Menu.Root>
      <button type="button" className={styles.taskTool} popoverTarget={id + '-display'} title="显示选项" aria-label="显示选项"
        aria-haspopup="dialog" aria-description={work.savedViewDirty ? '当前视图有未保存变更' : undefined} data-view-dirty={work.savedViewDirty || undefined}>
        <Icon name="lucide-sliders-horizontal" width="15" height="15" strokeWidth="1.6" /><span>显示</span>
      </button></>}
      {embeddedHeader?.actions}
    </div>;
    return <>
      <div id={id + '-display'} role="dialog" aria-label="显示选项" popover="auto" onToggle={focusWorkPicker} onKeyDown={workPickerKeys} className={`${styles.taskPropertyPopover} ${styles.viewOptions}`}>
        {!today && <div role="group" aria-label="任务展示方式" className={styles.recordListToolbar}>
          <button type="button" aria-label="切换到列表" aria-pressed={!board && !topology} onClick={() => change({ layout: 'list', topology: false })}>
            <Icon name="lucide-list" width="15" height="15" />列表
          </button>
          <button type="button" aria-label="切换到看板" aria-pressed={board} onClick={() => {
            setSelection(undefined); change({ layout: 'board', topology: false });
          }}><Icon name="lucide-kanban" width="15" height="15" />看板</button>
        </div>}
        {showTaskRelationsOption && <label>显示任务关系<input type="checkbox" checked={topology} onChange={event => {
          setSelection(undefined); setBulkError(''); change({ layout: 'list', topology: event.target.checked });
        }} /></label>}
        <label>排序<select aria-label="排序" value={options.sort} onChange={event => {
          const sort = event.target.value as TaskSort;
          change({ sort, ...(sort === 'manual' && today && { group: 'none' }) });
        }}>
          {Object.entries(sortNames).filter(([key]) => today || key !== 'today').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        {!topology && <>
          {board ? <label>看板分组<select aria-label="看板分组" value={options.boardGroup || 'phase'} onChange={event => change({ boardGroup: event.target.value as TaskBoardGroup })}>
            <option value="phase">阶段</option><option value="priority">优先级</option><option value="assignee">负责人</option><option value="lifecycle">任务状态</option>
            {settings?.numericFields?.map(field => <option key={field.id} value={`number:${field.id}`}>{field.name}（只读）</option>)}
          </select></label> : <label>分组<select aria-label="分组" value={options.group} onChange={event => change({ group: event.target.value as TaskGroup, expanded: [] })}>
            {Object.entries(groupNames).filter(([key]) => today || key !== 'today').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>}
          <fieldset className={styles.displayProperties}><legend>显示属性</legend>
            {board && <label><input type="checkbox" checked={!!options.showTaskId}
              onChange={event => change({ showTaskId: event.target.checked })} />任务编号</label>}
            {Object.entries(columnNames).filter(([key]) => (!board || key !== (options.boardGroup || 'phase')) && !(projectScope && key === 'project')).map(([key, label]) => <label key={key}><input type="checkbox" checked={options.columns.includes(key as TaskColumn)}
              onChange={event => change({ columns: event.target.checked
                ? [...options.columns, key as TaskColumn] : options.columns.filter(value => value !== key) })} />{label}</label>)}
          </fieldset>
        </>}
        {!selection && !board && rows.length > 0 && !topology && <button type="button" onClick={event => {
          setSelection([]); setBulkError('');
          event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
        }}>选择任务</button>}
        {viewActions}
      </div>
    {toolbar}
    {!emptyMessage && (visibleFilters.length > 0 || options.archive || showSearchChip) && <div className={styles.taskFilterChips} aria-label="已应用的筛选">
      {showSearchChip && <button type="button" aria-label={`清除搜索 · ${options.query.trim()}`}
        onClick={() => change({ query: '' })}>{options.query.trim()}<Icon name="lucide-x" width="12" height="12" /></button>}
      {visibleFilters.map(({ field, value, label, name }) => <button key={field + value} type="button"
        aria-label={`移除筛选 · ${name} · ${label}`}
        onClick={() => changeFilter(field, (options.filters[field] || []).filter(row => row !== value))}>
        {name} · {label}<Icon name="lucide-x" width="12" height="12" />
      </button>)}
      {options.archive && <button type="button" onClick={() => change({ archive: false })}>只看已归档任务<Icon name="lucide-x" width="12" height="12" /></button>}
    </div>}
    {!emptyMessage && selection && <div className={styles.taskBatchActions}>
      <span role="status">已选择 {selected.length} 项</span>
      <select aria-label="批量优先级" value="" disabled={!selected.length || bulkBusy}
        onChange={event => void setPriority(event.target.value as WorkItem['priority'])}>
        <option value="" disabled>设置优先级</option>
        {Object.entries(workPriorities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button type="button" disabled={bulkBusy} onClick={() => { setSelection(undefined); setBulkError(''); }}>结束选择</button>
      {bulkError && <span role="alert">{bulkError}</span>}
    </div>}
    {work.syncError && <div className={styles.error} role="alert">
      <span>{work.snapshot ? '刷新失败，显示上次读取的任务。' : '无法读取任务。'} {work.syncError}</span>
      <button type="button" onClick={() => void work.refresh()}>重试</button>
    </div>}
    {filteredEmpty && <div className={styles.empty}>
      <h3>没有匹配的任务</h3>
      <div className={styles.taskEmptyActions}>
        {filterCount > 0 ? <button type="button" className={styles.secondaryButton} onClick={() => {
          filterButton.current?.focus();
          filterButton.current?.click();
        }}>调整筛选</button> : showSearchChip && <button type="button" className={styles.secondaryButton} onClick={adjustSearch}>调整搜索</button>}
        <button type="button" onClick={() => {
          change({ query: '', filters: {}, archive: false });
          searchInput.current?.focus();
        }}>{options.query.trim() ? filterCount ? '清除搜索和筛选' : '清除搜索' : '清除筛选'}</button>
      </div>
    </div>}
    {!work.snapshot ? !work.syncError && <p className={styles.hint} role="status">正在读取任务…</p>
      : emptyMessage ? <p className={styles.hint}>{emptyMessage}</p>
      : firstTaskEmpty ? <section className={`${styles.empty} ${styles.firstTaskEmpty}`} aria-labelledby={id + '-empty-heading'}>
        <h2 id={id + '-empty-heading'}>还没有任务</h2>
        <p>新建任务只需填写标题。也可以在对话里说「帮我记下周三取件」。</p>
        <div className={styles.taskEmptyActions}>
          <SourceNewTask className={styles.primaryButton}
            aria-haspopup="dialog" onClick={() => work.openQuickTask()} />
          <button type="button" className={styles.secondaryButton} onClick={askBeingToRecord}>
            <Icon name="lucide-message-circle" width="15" height="15" strokeWidth="1.6" />请 Being 记任务
          </button>
        </div>
      </section>
      : board ? <WorkTaskBoard hideEmptyLanes={filteredEmpty} taskMenuProps={taskMenuProps} work={work} rows={rows} options={options}
        labels={boardLabels} open={openTask} references={references} scope={scope} changeOrder={manualOrder => change({ manualOrder })} />
      : filteredEmpty ? null : renderList && options.group === 'none' && !options.topology && !selection ? renderList(rows, (row, nested) =>
        <SortableTaskRow key={row.id} task={row} work={work} sortable={false} menu={taskMenuProps(row)}
          open={() => openTask(row)} columns={options.columns} dateFacts="" reference={references?.(row)}
          parentTitle={nested ? undefined : titles.get(row.parentId)} projectName={row.projectId !== projectScope ? projects.get(row.projectId) : undefined} />, filtered)
      : rows.length ? topology ? <WorkTopology items={rows} projects={work.projects} open={id => work.select(id)} />
        : <div className={styles.taskGroups} role="region" aria-label="任务列表">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
            if (!sortable || !over || active.id === over.id) return;
            const manualOrder = rows.map(item => item.id);
            change({ manualOrder: arrayMove(manualOrder, manualOrder.indexOf(String(active.id)), manualOrder.indexOf(String(over.id))) });
          }}>
            {ranked.map(([key, group]) => {
              const collapsible = !today && !options.filters.lifecycle?.length && (options.group === 'none' || options.group === 'lifecycle') &&
                (key === 'done' || key === 'cancelled');
              const query = options.query.trim();
              const collapsed = collapsedMatches?.query === query ? collapsedMatches.groups : [];
              const expanded = !collapsible || (query ? !collapsed.includes(key) : options.expanded.includes(key));
              return <section key={key} aria-label={key ? groupLabel(key) : undefined}>
                {(!embeddedHeader || key || ranked.length > 1) && <h3 className={styles.taskGroupHeading}>{collapsible ? <button type="button" aria-expanded={expanded} onClick={() => query
                  ? setCollapsedMatches({ query, groups: expanded ? [...collapsed, key] : collapsed.filter(id => id !== key) })
                  : change({ expanded: options.expanded.includes(key) ? options.expanded.filter(id => id !== key) : [...options.expanded, key],
                })}><Icon name={expanded ? 'lucide-chevron-down' : 'lucide-chevron-right'} width="14" height="14" />
                  <Icon name={key === 'done' ? 'lucide-circle-check' : 'lucide-circle-minus'} width="15" height="15" strokeWidth="1.6" />
                  {groupLabel(key)} <small>{group.length}</small></button> : <span>
                  {key === 'open' && <Icon name="lucide-circle" width="15" height="15" strokeWidth="1.6" />}{groupLabel(key)} <small>{group.length}</small>
                </span>}</h3>}
                <SortableContext items={group.map(item => item.id)} strategy={verticalListSortingStrategy}>
                  <ul className={`${styles.taskList} ${styles.planTaskList}`} hidden={!expanded}>{group.map(task => {
                    const facts = today ? todayTaskFacts(task, dates) : undefined;
                    return <SortableTaskRow key={task.id} task={task} work={work} sortable={sortable && !collapsible}
                      open={() => openTask(task)} menu={taskMenuProps(task)} projectName={task.projectId !== projectScope ? projects.get(task.projectId) : undefined} columns={options.columns} reference={references?.(task)} showDateLabel={!embeddedHeader}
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
        </div> : empty && !filteredEmpty && <div className={styles.empty}>
          <h3>{today ? '今天没有计划或临近截止的任务' : '还没有任务'}</h3>
        </div>}
  </>;}}</WorkSavedViewControls>;
}
