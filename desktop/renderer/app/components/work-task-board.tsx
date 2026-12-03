import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, pointerWithin, rectIntersection, useDndContext, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useState, type ReactNode } from 'react';
import { workLifecycle, workPriorities, workStages, type WorkItem } from '../../../shared/work';
import { workTaskField, type TaskBoardGroup, type TaskColumn, type WorkTaskView } from '../models/work-task-view';
import type { WorkTaskMenu } from './work-task-list';
import type { WorkModel } from '../models/work';
import { Icon, type IconName } from '../../shared/icons/icon';
import { priorityIcons, workCompactTaskDate, workPropertyText } from './work-task-properties';
import { SourceTaskTag } from './plan-source/exported-controls';
import { workPhaseIcon, WorkStageMark } from './work-stage-mark';
import board from './plan-source/kanban.module.scss';
import styles from './work.module.scss';

function BoardLane({ id, label, count, icon, color, priority, create, children }: {
  id: string; label: string; count: number; icon: IconName; color?: string; priority?: string; create?: () => void; children: ReactNode;
}) {
  const { setNodeRef } = useDroppable({ id: 'lane:' + id });
  const { active, over } = useDndContext();
  const acceptsDrop = active?.data.current?.lane !== id && (over?.id === 'lane:' + id || over?.data.current?.lane === id);
  return <section ref={setNodeRef} className={board.lane} aria-label={label} data-board-lane={id} data-over={acceptsDrop || undefined}>
    <header className={board.laneHeader}>
      <Icon name={icon} data-priority-glyph={priority} width="15" height="15" style={color ? { color } : undefined} />
      <h3 title={label}>{label}</h3><small>{count}</small>
      {create && <button type="button" title={`在${label}列新建任务`} aria-label={`在${label}列新建任务`} onClick={create}>
        <Icon name="lucide-plus" width="14" height="14" />
      </button>}
    </header>
    <div className={board.laneBody}>{children}</div>
  </section>;
}

type BoardCardProps = {
  item: WorkItem; project: boolean; showTaskId?: boolean; contextActions?: ReturnType<WorkTaskMenu>; columns: TaskColumn[]; group: TaskBoardGroup; work: WorkModel; projectName?: string; reference?: string;
};

function BoardCard({ item, project, showTaskId, contextActions, columns, group, work, projectName, reference, leading, actions, busy, open }: BoardCardProps & {
  leading?: ReactNode; actions?: ReactNode; busy?: boolean; open?: () => void;
}) {
  const notice = item.executionFact === 'running' ? '执行中' : item.executionFact && item.executionFact !== 'accepted' ? workStages[item.executionFact] : '';
  const context = [notice, reference].filter(Boolean).join(' · ');
  const phase = work.snapshot?.taskSettings?.phases.find(row => row.id === item.phaseId);
  const tagNames = item.labelIds?.length
    ? work.snapshot?.taskSettings?.labels.filter(row => item.labelIds?.includes(row.id)).map(row => row.name).join(' · ')
    : item.labels.join(' · ');
  const tags: Record<TaskColumn, { value?: string; icon: IconName; label: string }> = {
    phase: { value: phase?.name, icon: workPhaseIcon(phase?.id), label: '阶段' },
    priority: { value: item.priority !== 'none' ? workPriorities[item.priority] : undefined, icon: priorityIcons[item.priority], label: '优先级' },
    assignee: { value: item.assignee ? workPropertyText('assignee', item.assignee) : undefined, icon: 'lucide-user-round', label: '负责人' },
    planDate: { value: item.planDate, icon: 'lucide-calendar-range', label: '计划日' },
    dueDate: { value: item.dueDate, icon: 'lucide-calendar-clock', label: '截止日' },
    labels: { value: tagNames, icon: 'lucide-tag', label: '标签' },
    project: { value: projectName, icon: 'lucide-folder', label: '项目' },
  };
  const properties = columns.filter(column => column !== group && tags[column].value);
  const lifecycle = workLifecycle(item);
  const stage = lifecycle === 'open' ? item.stage : lifecycle;
  const showStatus = (!project || lifecycle !== 'open') && !(group === 'phase' && phase?.name === workStages[stage]) && !(group === 'lifecycle' && lifecycle !== 'open');
  const title = open ? <button type="button" {...contextActions} data-work-item={item.id} title={item.title}
    aria-label={lifecycle === 'open' ? undefined : item.title + ' · ' + workStages[lifecycle]} onClick={open}>{item.title}</button> : <span>{item.title}</span>;
  const metadata = properties.filter(column => project ? column !== 'project' : column !== 'priority').map(column => {
    const { icon, label, value } = tags[column];
    const date = column === 'planDate' || column === 'dueDate';
    return <SourceTaskTag key={column} title={label + ' · ' + value + (column === 'dueDate' && item.dueTime ? ` · ${item.dueTime.time} ${item.dueTime.timeZone}` : '')}
      leading={<Icon style={column === 'phase' ? { color: phase?.color } : undefined} data-priority-glyph={column === 'priority' ? item.priority : undefined} name={icon} width="12" height="12" />}>{date && value
        ? <time aria-label={label + ' ' + value} dateTime={value}>{workCompactTaskDate(value)}</time> : value}</SourceTaskTag>;
  });
  return <article onContextMenu={contextActions?.onContextMenu} className={board.card} data-plan-source="board-card" data-variant={project ? 'project' : 'inbox'}>
    {showTaskId && <div className={board.issueLine}>
      <span data-task-number title={item.id}>#{item.id.replace(/^(?:work|item)_/, '').slice(0, 8)}</span>
    </div>}
    <div className={board.title}>
      {leading && <div className={board.cardHandle}>{leading}</div>}
      {!project && group !== 'priority' && columns.includes('priority') && item.priority !== 'none' &&
        <span className={board.cardPriority} role="img" aria-label={'优先级 · ' + workPriorities[item.priority]} title={'优先级 · ' + workPriorities[item.priority]}>
          <Icon data-priority-glyph={item.priority} name={priorityIcons[item.priority]} width="15" height="15" />
        </span>}
      {title}
      {actions && <div className={board.cardActions}>{actions}</div>}
    </div>
    {!project && item.description && <p className={board.excerpt}>{item.description}</p>}
    {(showStatus || metadata.length > 0 || context || busy) && <div className={board.cardFooter}>
      {showStatus && <span className={board.status}><WorkStageMark stage={stage} />{workStages[stage]}</span>}
      {metadata.length > 0 && <div className={board.cardTags}>{metadata}</div>}
      {context && <small>{context}</small>}{busy && <small role="status">正在保存…</small>}
    </div>}
  </article>;

}

function BoardTask({ lane, labels, busy, locked, open, move, readOnly, taskMenuProps, ...card }: BoardCardProps & {
  taskMenuProps: WorkTaskMenu; lane: string; labels: [string, string][]; busy: boolean; locked: boolean; readOnly: boolean; open: () => void; move: (destination: string) => void;
}) {
  const { group, item, work } = card;
  const menu = taskMenuProps(item, readOnly ? undefined : { group, choices: labels.map(([id, label]) => ({
    label, checked: id === lane, run: locked ? undefined : () => move(id),
    icon: group === 'priority' ? priorityIcons[id as WorkItem['priority']] : group === 'assignee' ? 'lucide-user-round' : workPhaseIcon(id),
    priority: group === 'priority' ? id : undefined,
    color: group === 'phase' ? work.snapshot?.taskSettings?.phases.find(phase => phase.id === id)?.color : undefined,
  })) });
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: card.item.id, data: { lane }, disabled: locked || readOnly });
  return <li ref={setNodeRef} data-task-stage={card.item.stage} data-source-card data-dragging={isDragging || undefined}
    style={{ transform: CSS.Transform.toString(transform), transition }}>
    <BoardCard {...card} leading={!readOnly && <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} disabled={locked}
      className={board.grip} aria-label={'拖动 ' + card.item.title}>
      <Icon name="lucide-grip-vertical" width="14" height="14" />
    </button>} open={open} contextActions={menu} actions={
      <button type="button" className={board.more} aria-label={'更多任务操作 · ' + item.title} title="更多任务操作"
        aria-haspopup="menu" onClick={menu.onContextMenu}>
        <Icon name="lucide-ellipsis" width="15" height="15" />
      </button>} busy={busy} />
  </li>;
}

export function WorkTaskBoard({ work, rows, options, labels, open, changeOrder, references, scope, taskMenuProps, hideEmptyLanes }: {
  work: WorkModel; rows: WorkItem[]; options: WorkTaskView; labels: [string, string][];
  hideEmptyLanes: boolean; taskMenuProps: WorkTaskMenu; open: (item: WorkItem) => void; changeOrder: (ids: string[]) => void; references?: (item: WorkItem) => string | undefined; scope?: string;
}) {
  const [draggingId, setDraggingId] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<WorkItem>();
  const group: TaskBoardGroup = options.boardGroup || 'phase';
  const readOnly = group.startsWith('number:');
  const projects = new Map(work.projects.map(project => [project.id, project.name]));
  const project = Boolean(scope && projects.has(scope));
  const dragging = rows.find(item => item.id === draggingId);
  const field = (item: WorkItem) => workTaskField(item, group, work.snapshot?.taskSettings?.numericFields)[0];
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const move = async (item: WorkItem, destination: string) => {
    if (readOnly || field(item) === destination || pending) return;
    setPending(item.id); setError(''); setSaved(undefined);
    try {
      if (group === 'phase') await work.manageTask(item, 'phase', { phaseId: destination, expectedPhaseId: item.phaseId || '' });
      else if (group === 'lifecycle') {
        const action = destination === 'open' ? 'reopen' : destination === 'done' ? 'complete' : 'cancel';
        await work.manageTask(item, action, { expectedLifecycle: workLifecycle(item) });
      } else if (group === 'priority') {
        await work.workRequest(`items/${item.id}`, 'PATCH', { priority: destination, expectedFields: { priority: item.priority } });
        await work.refresh();
      } else {
        const assignee = !destination ? null : destination === 'self' || destination === 'being' ? { role: destination }
          : work.snapshot?.items?.find(row => row.assignee && 'townId' in row.assignee && row.assignee.townId === destination)?.assignee;
        if (assignee === undefined) throw new Error('负责人已不可用，请重选。');
        await work.workRequest(`items/${item.id}/assignee`, 'PATCH', { assignee, expectedFields: { assignee: item.assignee ?? null } });
        await work.refresh();
      }
      setSaved(item);
    } catch (error) {
      setError((error as Error).message);
      await work.refresh();
    } finally { setPending(undefined); }
  };
  return <>
    {error && <p role="alert" className={styles.itemError}>{error}</p>}
    {saved && !rows.some(row => row.id === saved.id) && <div role="status">已保存。任务已离开当前筛选。 <button type="button" onClick={() => open(saved)}>打开任务</button></div>}
    {!hideEmptyLanes && <DndContext sensors={sensors} onDragStart={({ active }) => setDraggingId(String(active.id))}
      onDragCancel={() => setDraggingId(undefined)} collisionDetection={args => {
      const pointed = pointerWithin(args);
      return pointed.length ? [...pointed].sort((a, b) => Number(String(a.id).startsWith('lane:')) - Number(String(b.id).startsWith('lane:'))) : rectIntersection(args);
    }} onDragEnd={({ active, over }) => {
      setDraggingId(undefined);
      if (readOnly || !over || over.id === active.id || pending) return;
      const item = rows.find(row => row.id === active.id);
      const target = rows.find(row => row.id === over.id);
      const destination = target ? field(target) : String(over.id).startsWith('lane:') ? String(over.id).slice(5) : undefined;
      if (!item || destination === undefined) return;
      if (destination !== field(item)) { void move(item, destination); return; }
      if (target && options.sort === 'manual') {
        const ids = rows.map(row => row.id);
        const reorder = arrayMove(ids, ids.indexOf(item.id), ids.indexOf(target.id));
        const original = [...new Set([...options.manualOrder, ...ids])];
        let index = 0;
        changeOrder(original.map(id => ids.includes(id) ? reorder[index++] : id));
      }
    }}>
      <div className={board.canvas} role="region" aria-label="任务看板">{labels.map(([id, name]) => {
        const cards = rows.filter(row => field(row) === id || id === '' && !labels.some(([key]) => key === field(row)));
        const completed = group === 'lifecycle' && id === 'done';
        return <BoardLane key={id} id={id} label={name} count={cards.length}
          priority={group === 'priority' ? id : undefined} color={completed ? 'var(--work-completed-lane)'
            : group === 'phase' ? work.snapshot?.taskSettings?.phases.find(phase => phase.id === id)?.color : undefined}
          icon={completed ? 'work-board-completed' : group === 'priority' ? priorityIcons[id as WorkItem['priority']] : group === 'assignee' ? 'lucide-user-round'
            : group === 'phase' || group === 'lifecycle' ? workPhaseIcon(id) : 'lucide-layers'}
          create={group === 'phase' ? () => work.openQuickTask(scope && work.projects.some(project => project.id === scope) ? { kind: 'projectId', id: scope }
            : scope?.startsWith('goal_') ? { kind: 'goalId', id: scope } : undefined, id) : undefined}>
          <SortableContext items={cards.map(row => row.id)} strategy={verticalListSortingStrategy}>
            <ul className={board.cards}>{cards.map(row => <BoardTask taskMenuProps={taskMenuProps} showTaskId={options.showTaskId} key={row.id} item={row} project={project} lane={id} labels={labels} columns={options.columns} group={group}
              work={work} projectName={row.projectId ? projects.get(row.projectId) : undefined} reference={references?.(row)}
              busy={pending === row.id} locked={Boolean(pending)} readOnly={readOnly} open={() => open(row)} move={destination => void move(row, destination)} />)}</ul>
          </SortableContext>
        </BoardLane>;
      })}</div>
      <DragOverlay className={board.preview} style={{ pointerEvents: 'none' }} dropAnimation={null}>
        {dragging && <div aria-hidden="true" data-board-drag-preview>
          <BoardCard showTaskId={options.showTaskId} item={dragging} project={project} group={group} columns={options.columns} work={work}
            projectName={dragging.projectId ? projects.get(dragging.projectId) : undefined} reference={references?.(dragging)}
            leading={<span className={board.grip}><Icon name="lucide-grip-vertical" width="14" height="14" /></span>}
            actions={<span className={board.more} />} />
        </div>}
      </DragOverlay>
    </DndContext>}
  </>;
}
