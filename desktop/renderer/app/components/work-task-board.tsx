import { DndContext, KeyboardSensor, PointerSensor, pointerWithin, rectIntersection, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useState, type ReactNode } from 'react';
import { workLifecycle, workPriorities, workStages, type WorkItem } from '../../../shared/work';
import { workTaskField, type TaskBoardGroup, type WorkTaskView } from '../models/work-task-view';
import type { WorkModel } from '../models/work';
import { WorkTaskRow } from './work-task-row';
import styles from './work.module.scss';

function BoardLane({ id, label, count, create, children }: { id: string; label: string; count: number; create?: () => void; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'lane:' + id });
  return <section ref={setNodeRef} className={styles.boardLane} aria-label={label} data-board-lane={id} data-over={isOver || undefined}>
    <h3>{label} <small>{count}</small>
      {create && <button type="button" aria-label={`在${label}列新建任务`} title="New Task" onClick={create}>+</button>}
    </h3>
    {children}
  </section>;
}

function BoardTask({ item, lane, labels, options, busy, open, move, reference, readOnly }: {
  item: WorkItem; lane: string; labels: [string, string][]; options: WorkTaskView;
  busy: boolean; readOnly: boolean; open: () => void; move: (destination: string) => void; reference?: string;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: busy || readOnly });
  const notice = item.executionFact === 'running' ? '执行中' : item.executionFact && item.executionFact !== 'accepted' ? workStages[item.executionFact] : '';
  return <WorkTaskRow item={item} compactList rowRef={setNodeRef}
    rowStyle={{ transform: CSS.Transform.toString(transform), transition, position: 'relative', zIndex: isDragging ? 1 : undefined }}
    notice={[notice, reference].filter(Boolean).join(' · ')} onClick={open} leading={!readOnly && <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} disabled={busy}
      aria-label={'拖动 ' + item.title}>⠿</button>}
    properties={<>
      {options.columns.includes('priority') && item.priority !== 'none' && <span title="优先级">{workPriorities[item.priority]}</span>}
      {options.columns.includes('dueDate') && item.dueDate && <time dateTime={item.dueDate}>{item.dueDate}{item.dueTime && ` ${item.dueTime.time} ${item.dueTime.timeZone}`}</time>}
      {!readOnly && <select aria-label={'移动任务到列 · ' + item.title} value={lane} disabled={busy} onChange={event => move(event.target.value)}>
        {labels.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>}
      {busy && <small role="status">正在保存…</small>}
    </>} />;
}

export function WorkTaskBoard({ work, rows, options, labels, open, changeOrder, references, scope }: {
  work: WorkModel; rows: WorkItem[]; options: WorkTaskView; labels: [string, string][];
  open: (item: WorkItem) => void; changeOrder: (ids: string[]) => void; references?: (item: WorkItem) => string | undefined; scope?: string;
}) {
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<WorkItem>();
  const group: TaskBoardGroup = options.boardGroup || 'phase';
  const readOnly = group.startsWith('number:');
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
    <DndContext sensors={sensors} collisionDetection={args => {
      const pointed = pointerWithin(args);
      return pointed.length ? [...pointed].sort((a, b) => Number(String(a.id).startsWith('lane:')) - Number(String(b.id).startsWith('lane:'))) : rectIntersection(args);
    }} onDragEnd={({ active, over }) => {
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
      <div className={styles.taskBoard} role="region" aria-label="任务看板">{labels.map(([id, name]) => {
        const cards = rows.filter(row => field(row) === id || id === '' && !labels.some(([key]) => key === field(row)));
        return <BoardLane key={id} id={id} label={name} count={cards.length}
          create={group === 'phase' ? () => work.openQuickTask(scope && work.projects.some(project => project.id === scope) ? { kind: 'projectId', id: scope }
            : scope?.startsWith('goal_') ? { kind: 'goalId', id: scope } : undefined, id) : undefined}>
          <SortableContext items={cards.map(row => row.id)} strategy={verticalListSortingStrategy}>
            <ul className={styles.taskList}>{cards.map(row => <BoardTask key={row.id} item={row} lane={id} labels={labels} options={options} reference={references?.(row)}
              busy={pending === row.id} readOnly={readOnly} open={() => open(row)} move={destination => void move(row, destination)} />)}</ul>
          </SortableContext>
        </BoardLane>;
      })}</div>
    </DndContext>
  </>;
}
