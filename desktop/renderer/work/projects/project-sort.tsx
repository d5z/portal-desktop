import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
} from '@dnd-kit/core';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { t } from '../../locales/work';
import styles from '../work.module.scss';

const motion = { duration: 175, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
const modifiers = [restrictToVerticalAxis];

// A project with expanded sessions can be much taller than its neighbours.
const projectCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCenter(args);
};

export function ProjectOrder({
  ids,
  onChange,
  preview,
  children,
}: {
  ids: string[];
  onChange: (ids: string[]) => void;
  preview: (id: string) => ReactNode;
  children: ReactNode;
}) {
  const [dragged, setDragged] = useState<string>();
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const position = (id: string | number) =>
    t('projectDragPosition', { position: ids.indexOf(String(id)) + 1, count: ids.length });
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      scrollBehavior: reduceMotion ? 'instant' : 'smooth',
      keyboardCodes: { start: ['Space'], end: ['Space', 'Enter'], cancel: ['Escape', 'Tab'] },
    }),
  );
  return (
    <DndContext
      sensors={sensors}
      modifiers={modifiers}
      collisionDetection={projectCollision}
      accessibility={{
        screenReaderInstructions: { draggable: t('projectReorderInstructions') },
        announcements: {
          onDragStart: ({ active }) => position(active.id),
          onDragOver: ({ over }) => (over ? position(over.id) : undefined),
          onDragEnd: ({ over }) => (over ? position(over.id) : t('cancelled')),
          onDragCancel: () => t('cancelled'),
        },
      }}
      onDragStart={({ active }) => setDragged(String(active.id))}
      onDragCancel={() => setDragged(undefined)}
      onDragEnd={({ active, over }) => {
        setDragged(undefined);
        if (!over || active.id === over.id) return;
        const from = ids.indexOf(String(active.id));
        const to = ids.indexOf(String(over.id));
        if (from >= 0 && to >= 0) onChange(arrayMove(ids, from, to));
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
      <DragOverlay
        dropAnimation={reduceMotion ? null : motion}
        transition={reduceMotion ? 'none' : undefined}
        className={styles.projectOverlay}
      >
        {dragged && <div inert>{preview(dragged)}</div>}
      </DragOverlay>
    </DndContext>
  );
}

export type ProjectHandle = Pick<
  ComponentProps<'button'>,
  'onMouseDown' | 'onTouchStart' | 'onKeyDown' | 'aria-describedby'
> & {
  ref: (node: HTMLButtonElement | null) => void;
};

export function SortableProject({
  id,
  row,
  sessions,
}: {
  id: string;
  row: (handle: ProjectHandle) => ReactNode;
  sessions: ReactNode;
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    listeners,
    attributes,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, transition: motion });
  return (
    <div
      ref={setNodeRef}
      className={sessions ? styles.projectGroup : styles.sortableProject}
      data-reordering={isDragging || undefined}
      // Only the overlay follows the pointer. Keep the hidden source at its original hit target on cancel.
      style={isDragging ? undefined : { transform: CSS.Translate.toString(transform), transition }}
    >
      {row({
        ...listeners,
        ref: setActivatorNodeRef,
        'aria-describedby': attributes['aria-describedby'],
      })}
      {sessions}
    </div>
  );
}
