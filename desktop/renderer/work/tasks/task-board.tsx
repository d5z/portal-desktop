import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { flushSync } from 'react-dom';
import type { SceneTask } from '../../../shared/subagent/tasks';
import {
  workCompletion,
  workStages,
  type WorkStage,
  type WorkAttentionEntry,
  type WorkItem,
  type WorkItemFields,
} from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import {
  canSetTaskParent,
  showTaskField,
  taskGroupChange,
  type TaskDisplay,
  type TaskGroup,
  type TaskGrouping,
} from '../models/task-view';
import { WorkChoiceList, WorkPopover } from '../components/picker';
import { WorkPriorityMark, WorkStageMark } from './stage-mark';
import { WorkParentMove } from './subtasks';
import { WorkTaskRow, type WorkTaskMenu, type WorkTaskMenuAction } from './task-row';
import { WorkTaskLabelPicker } from './task-labels';
import { WorkIconButton } from '../components/controls';
import styles from './task-board.module.scss';

type Edge = 'before' | 'after';
type Placement =
  | { kind: 'group'; id: string }
  | { kind: 'parent'; id: string; group: string }
  | { kind: Edge; id: string };
type Change = { value: string; label: string; detail?: string; fields: Partial<WorkItemFields> };
type Selection = { item: WorkItem; label: string; choices: Change[] };
type ParentMove = { item: WorkItem; parentId: string; parentTitle?: string };

export function WorkTaskGroups({
  work,
  sceneId,
  groups,
  grouping,
  display,
  showEmptyGroups,
  filtering,
  projectContext,
  busy,
  open,
  menu,
  reportError,
  collection,
  rowRuns,
  attentionById,
  selecting,
  exitSelection,
}: {
  work: WorkModel;
  sceneId: string;
  groups: TaskGroup[];
  grouping: TaskGrouping;
  display: TaskDisplay;
  showEmptyGroups: boolean;
  filtering: boolean;
  projectContext: boolean;
  busy?: boolean;
  open: (item: WorkItem, groupId?: string) => void;
  menu: WorkTaskMenu;
  selecting?: boolean;
  exitSelection?: () => void;
  collection?: boolean;
  reportError: (error: unknown) => void;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
}) {
  const baseId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const writing = useRef(false);
  const [dragging, setDragging] = useState<{ item: WorkItem; group: string }>();
  const [target, setTarget] = useState<Placement>();
  const [selection, setSelection] = useState<Selection>();
  const [parentMove, setParentMove] = useState<ParentMove>();
  const [collapsedMatches, setCollapsedMatches] = useState<ReadonlySet<string>>(new Set());
  const query = JSON.stringify([grouping, work.views.current.search, work.views.current.filters]);
  useEffect(() => {
    setCollapsedMatches(new Set());
  }, [query]);
  const [saving, setSaving] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [batchStage, setBatchStage] = useState<WorkStage>('todo');
  const [batchResult, setBatchResult] = useState<{ completed: number; errors: string[] }>();
  useEffect(() => {
    setChecked(new Set());
    setBatchResult(undefined);
  }, [work.endpoint, work.projectId, work.activeSavedTaskView, selecting]);
  const [failure, setFailure] = useState<{ message: string; needsRead: boolean }>();
  const board = display.layout === 'board';
  const grouped = grouping !== 'none';
  const manual = display.sort === 'manual' && grouping !== 'labels';
  const dragLabel =
    grouping === 'labels' ? t('dragTaskToAddLabels') : manual ? t('dragTask') : t('dragOrderHint');
  const visible = groups.filter((group) => !grouped || group.rows.length || showEmptyGroups);
  const items = work.snapshot?.items || [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const children = new Map<string, WorkItem[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const siblings = children.get(item.parentId);
    if (siblings) siblings.push(item);
    else children.set(item.parentId, [item]);
  }
  const showChildren =
    (collection || !board) &&
    visible.some((group) => group.rows.some((item) => children.has(item.id)));
  const byProject = new Map(work.projects.map((project) => [project.id, project.name]));
  const groupedField =
    grouping === 'priority' || grouping === 'dueDate' || grouping === 'project'
      ? grouping
      : undefined;
  const rowDisplay =
    collection && board && groupedField
      ? { ...display, fields: { ...display.fields, [groupedField]: false } }
      : display;
  const projectField = showTaskField(
    rowDisplay,
    'project',
    projectContext ||
      grouping === 'project' ||
      (!!collection && work.views.current.filters.projectId?.length === 1),
  );
  const columns = board
    ? undefined
    : {
        project: projectField,
        parent:
          !collection && visible.some((group) => group.rows.some((item) => Boolean(item.parentId))),
      };
  const disabled = busy || saving || failure?.needsRead;
  const matching = new Set(
    visible.flatMap((group) => group.rows.filter((row) => byId.has(row.id)).map((row) => row.id)),
  );
  const selectedTaskIds = [...checked].filter((id) => matching.has(id));

  const focusTask = (id: string) =>
    requestAnimationFrame(() => {
      const region = viewport.current;
      const button = region?.querySelector<HTMLButtonElement>(
        `[data-work-item="${CSS.escape(id)}"]`,
      );
      (button?.offsetWidth ? button : region)?.focus({ preventScroll: true });
    });

  async function persist(operation: () => Promise<void>) {
    if (disabled || writing.current) return false;
    const endpoint = work.endpoint;
    writing.current = true;
    setSaving(true);
    setFailure(undefined);
    try {
      await operation();
      if (work.endpoint === endpoint && work.syncError)
        setFailure({ message: t('updateRefreshFailed'), needsRead: true });
      return true;
    } catch (error) {
      if (work.endpoint !== endpoint) return false;
      await work.refresh({ changed: true });
      if (work.endpoint === endpoint)
        setFailure({
          message: error instanceof TypeError ? t('updateUnconfirmed') : (error as Error).message,
          needsRead: !!work.syncError,
        });
      return false;
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  function applyBatch(change: { stage: WorkStage } | { addLabel: string }) {
    const endpoint = work.endpoint;
    void persist(async () => {
      setBatchResult(undefined);
      const completed = new Set<string>();
      const errors: string[] = [];
      for (const id of selectedTaskIds) {
        if (work.endpoint !== endpoint) return;
        try {
          if ('stage' in change)
            await work.workRequest('items/batch', 'POST', { ids: [id], stage: change.stage });
          else await work.workRequest('items/' + id, 'PATCH', change);
          completed.add(id);
        } catch (error) {
          errors.push(`${byId.get(id)?.title || id} · ${(error as Error).message}`);
          if (error instanceof TypeError) break;
        }
      }
      if (work.endpoint !== endpoint) return;
      await work.refresh({ changed: true });
      if (work.endpoint !== endpoint) return;
      setChecked((previous) => new Set([...previous].filter((id) => !completed.has(id))));
      setBatchResult({ completed: completed.size, errors });
    });
  }

  function endDrag() {
    setDragging(undefined);
    setTarget(undefined);
  }

  function allow(event: DragEvent, next: Placement) {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (
      target?.kind !== next.kind ||
      target.id !== next.id ||
      (next.kind === 'parent' && (target.kind !== 'parent' || target.group !== next.group))
    )
      setTarget(next);
  }

  function place(event: DragEvent, operation: () => Promise<void>) {
    event.preventDefault();
    event.stopPropagation();
    endDrag();
    void persist(operation);
  }

  function showMove(source: Element | null) {
    setFailure(undefined);
    const popup = document.getElementById(baseId + '-move') as
      (HTMLElement & { showPopover(options: { source?: HTMLElement }): void }) | null;
    popup?.showPopover({ source: source instanceof HTMLElement ? source : undefined });
  }

  function startSelection(item: WorkItem, label: string, choices: Change[]) {
    setSelection({ item, label, choices });
    showMove(document.activeElement);
  }

  function taskActions(item: WorkItem) {
    const actions: WorkTaskMenuAction[] = [];
    if (disabled || !byId.has(item.id)) return actions;
    const choices = groups.flatMap((next) => {
      const fields = taskGroupChange(item, next, items);
      return fields
        ? [
            {
              value: next.id,
              label: groupAction(next),
              detail: next.project?.directory || undefined,
              fields,
            },
          ]
        : [];
    });
    if (choices.length) {
      const label =
        grouping === 'project'
          ? t('moveToProject')
          : grouping === 'labels'
            ? t('addLabel')
            : t('changeGroup');
      actions.push({
        label: label + '…',
        icon: 'move',
        run: () => startSelection(item, label, choices),
      });
    }
    const parents = items.filter((parent) => canSetTaskParent(item, parent, byId));
    if (parents.length || item.parentId)
      actions.push({
        label: t('setAParentForThisTask'),
        icon: 'layers',
        run: () => {
          const choices: Change[] = [
            ...(item.parentId
              ? [{ value: '', label: t('removeParent'), fields: { parentId: '' } }]
              : []),
            ...parents.map((parent) => ({
              value: parent.id,
              label: parent.title,
              detail: parents.some(
                (other) => other.id !== parent.id && other.title === parent.title,
              )
                ? parent.id.slice(-8)
                : undefined,
              fields: { parentId: parent.id },
            })),
          ];
          startSelection(item, t('setParentTask'), choices);
        },
      });
    return actions;
  }

  return (
    <>
      {selecting && (
        <div className={styles.batch} role="group" aria-label={t('selectMultipleTasks')}>
          <WorkIconButton
            icon="close"
            compact
            label={t('exitMultiSelect')}
            onClick={exitSelection}
          />
          <span role="status">{t('selectedTasks', { length: selectedTaskIds.length })}</span>
          <button
            type="button"
            disabled={disabled || !matching.size}
            onClick={() => {
              setChecked(selectedTaskIds.length ? new Set() : new Set([...matching].slice(0, 200)));
            }}
          >
            {selectedTaskIds.length ? t('clearSelection') : t('selectCurrentResults')}
          </button>
          <label>
            {commonText('status')}{' '}
            <select
              aria-label={t('batchStatus')}
              value={batchStage}
              onChange={(event) => setBatchStage(event.target.value as WorkStage)}
            >
              {Object.entries(workStages).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={disabled || !selectedTaskIds.length}
            onClick={() => applyBatch({ stage: batchStage })}
          >
            {t('applyStatus')}
          </button>
          <WorkTaskLabelPicker
            label={t('addLabel')}
            items={items}
            disabled={disabled || !selectedTaskIds.length}
            onSelect={(name) => applyBatch({ addLabel: name })}
          />
          {batchResult && (
            <span role="status">
              {t('batchResult', {
                completed: batchResult.completed,
                length: batchResult.errors.length,
              })}
            </span>
          )}
        </div>
      )}
      {selecting && !!batchResult?.errors.length && (
        <ul className={styles.batchErrors} role="alert">
          {batchResult.errors.map((error, index) => (
            <li key={index}>{error}</li>
          ))}
        </ul>
      )}
      {failure && (
        <div className={styles.failure} role="alert">
          <span>{failure.message}</span>
          {failure.needsRead && (
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                await work.refresh({ changed: true });
                setFailure(
                  work.syncError ? { message: work.syncError, needsRead: true } : undefined,
                );
                setSaving(false);
              }}
            >
              {t('reload')}
            </button>
          )}
        </div>
      )}
      <div
        ref={viewport}
        className={board ? styles.canvas : styles.list}
        data-work-board={board ? '' : undefined}
        data-task-collection={collection || undefined}
        data-work-scroll={board ? 'board' : undefined}
        aria-busy={saving || undefined}
        role="region"
        aria-label={board ? t('taskBoard') : t('taskList')}
        tabIndex={board ? 0 : -1}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && dragging) endDrag();
        }}
        onDragOverCapture={(event) => {
          if (!dragging || !viewport.current) return;
          const region = viewport.current;
          const scrollArea = board
            ? (event.target as Element).closest('ul')
            : region.closest('[data-work-scroll="page"]');
          const bounds = region.getBoundingClientRect();
          if (board) {
            if (event.clientX > bounds.right - 24) region.scrollLeft += 20;
            else if (event.clientX < bounds.left + 24) region.scrollLeft -= 20;
          }
          if (scrollArea) {
            const area = scrollArea.getBoundingClientRect();
            if (event.clientY > area.bottom - 22) scrollArea.scrollTop += 18;
            else if (event.clientY < area.top + 22) scrollArea.scrollTop -= 18;
          }
        }}
      >
        {visible.map((group, groupIndex) => {
          const canCollapse = !board && grouped;
          const defaultOpen =
            (group.stage !== 'done' && group.stage !== 'cancelled') ||
            group.rows.some((item) => !byId.has(item.id));
          const expanded =
            !canCollapse ||
            (filtering
              ? !collapsedMatches.has(group.id)
              : work.views.groupOpen(grouping, group.id, defaultOpen));
          const toggle = () => {
            const update = () => {
              if (!filtering) {
                work.views.setGroupOpen(
                  grouping,
                  group.id,
                  !work.views.groupOpen(grouping, group.id, defaultOpen),
                );
                return;
              }
              setCollapsedMatches((previous) => {
                const next = new Set(previous);
                if (!next.delete(group.id)) next.add(group.id);
                return next;
              });
            };
            const list = viewport.current as HTMLDivElement & {
              startViewTransition?: Document['startViewTransition'];
            };
            if (!list.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches)
              return update();
            list.startViewTransition(() => flushSync(update));
          };
          const rowListId = baseId + '-' + groupIndex;
          const fieldChange =
            dragging && !disabled && dragging.group !== group.id
              ? taskGroupChange(dragging.item, group, items)
              : undefined;
          const groupTargeted = !!fieldChange && target?.kind === 'group' && target.id === group.id;
          return (
            <section
              key={group.id}
              className={styles.group}
              aria-label={group.title || undefined}
              data-board-lane={board ? group.id : undefined}
              data-task-group={grouped ? group.id : undefined}
              data-group-target={groupTargeted || undefined}
              onDragOver={(event) => {
                if (fieldChange) allow(event, { kind: 'group', id: group.id });
                else if (target) setTarget(undefined);
              }}
              onDragLeave={(event) => {
                if (
                  groupTargeted &&
                  (!(event.relatedTarget instanceof Node) ||
                    !event.currentTarget.contains(event.relatedTarget))
                )
                  setTarget(undefined);
              }}
              onDrop={(event) => {
                if (dragging && fieldChange)
                  place(event, () => work.items.updateTaskFields(dragging.item, fieldChange));
              }}
            >
              {grouped && (
                <TaskGroupHeader
                  group={group}
                  grouping={grouping}
                  canCollapse={canCollapse}
                  expanded={expanded}
                  controls={rowListId}
                  toggle={toggle}
                  open={
                    group.project && (!projectContext || work.projectId !== group.project.id)
                      ? () => work.selectProject(group.project!.id)
                      : undefined
                  }
                />
              )}
              {groupTargeted && (
                <span className={styles.groupFeedback} aria-hidden="true">
                  {groupAction(group)}
                </span>
              )}
              <ul
                id={rowListId}
                className={styles.entries}
                hidden={!expanded}
                data-work-scroll={board ? `board:${group.id}` : undefined}
              >
                {group.rows.map((item) => {
                  const editable = byId.has(item.id);
                  const canReorder =
                    manual &&
                    dragging &&
                    dragging.group === group.id &&
                    dragging.item.id !== item.id &&
                    editable &&
                    !disabled;
                  const parentZone =
                    dragging &&
                    !disabled &&
                    editable &&
                    item.id !== dragging.item.id &&
                    item.projectId === dragging.item.projectId;
                  const canParent = parentZone && canSetTaskParent(dragging.item, item, byId);
                  const edge =
                    canReorder &&
                    target?.id === item.id &&
                    (target.kind === 'before' || target.kind === 'after')
                      ? target.kind
                      : undefined;
                  const actions = taskActions(item);
                  const startDrag =
                    editable &&
                    !disabled &&
                    !selecting &&
                    (actions.length > 0 ||
                      (manual &&
                        group.rows.some((other) => other.id !== item.id && byId.has(other.id))));
                  const projectName =
                    projectField && item.projectId
                      ? byProject.get(item.projectId) || t('projectNotSynced')
                      : undefined;
                  const openRow = () => open(item, grouped ? group.id : undefined);
                  return (
                    <WorkTaskRow
                      sceneId={sceneId}
                      key={item.id}
                      item={item}
                      work={work}
                      card={board}
                      collection={collection}
                      columns={columns}
                      dragging={dragging?.item.id === item.id}
                      stageGrouped={grouping === 'stage'}
                      display={rowDisplay}
                      projectName={projectName}
                      groupedLabel={grouping === 'labels' ? group.id : undefined}
                      active={work.itemId === item.id}
                      showChildren={showChildren}
                      nested={group.depths?.get(item.id)}
                      selectionSlot={!!exitSelection}
                      selecting={selecting}
                      checked={checked.has(item.id)}
                      onCheck={
                        editable
                          ? () =>
                              setChecked((previous) => {
                                const next = new Set(previous);
                                if (next.has(item.id)) next.delete(item.id);
                                else if (next.size < 200) next.add(item.id);
                                return next;
                              })
                          : undefined
                      }
                      childProgress={
                        children.has(item.id) ? workCompletion(children.get(item.id)!) : undefined
                      }
                      parentTitle={collection ? undefined : byId.get(item.parentId)?.title}
                      run={rowRuns.get(item.activeRun?.taskId || item.runIds.at(-1) || '')}
                      attention={attentionById.get(item.id)}
                      menu={menu(item, actions)}
                      open={openRow}
                      reportError={reportError}
                      dragHandle={
                        startDrag && (
                          <span
                            draggable
                            className={styles.grip}
                            title={dragLabel}
                            data-task-drag-handle=""
                            onDragStart={(event) => {
                              event.dataTransfer.effectAllowed = 'move';
                              event.dataTransfer.setData('application/x-work-item', item.id);
                              const entry = event.currentTarget.closest('li');
                              if (entry) {
                                const { left, top } = entry.getBoundingClientRect();
                                entry.dataset.dragPreview = '';
                                event.dataTransfer.setDragImage(
                                  entry,
                                  Math.max(0, event.clientX - left),
                                  Math.max(0, event.clientY - top),
                                );
                                requestAnimationFrame(() => {
                                  delete entry.dataset.dragPreview;
                                });
                              }
                              setDragging({ item, group: group.id });
                            }}
                            onDragEnd={endDrag}
                          >
                            <WorkIcon name="grip" width="14" height="14" />
                          </span>
                        )
                      }
                      dropEdge={edge || undefined}
                      dropHandlers={
                        canReorder
                          ? {
                              onDragOver: (event) =>
                                allow(event, { kind: dropEdge(event), id: item.id }),
                              onDragLeave: (event) => {
                                if (
                                  edge &&
                                  (!(event.relatedTarget instanceof Node) ||
                                    !event.currentTarget.contains(event.relatedTarget))
                                )
                                  setTarget(undefined);
                              },
                              onDrop: (event) => {
                                const edge = dropEdge(event);
                                place(event, () =>
                                  work.items.reorderTask(dragging.item, item, edge, group.order),
                                );
                              },
                            }
                          : undefined
                      }
                      parentDrop={
                        parentZone && (
                          <span
                            className={styles.parentTarget}
                            data-parent-target={canParent ? 'available' : 'blocked'}
                            data-on={
                              (target?.kind === 'parent' &&
                                target.id === item.id &&
                                target.group === group.id) ||
                              undefined
                            }
                            onDragOver={(event) => {
                              if (canParent)
                                allow(event, { kind: 'parent', id: item.id, group: group.id });
                              else {
                                event.stopPropagation();
                                if (target) setTarget(undefined);
                              }
                            }}
                            onDragLeave={() => {
                              if (
                                target?.kind === 'parent' &&
                                target.group === group.id &&
                                target.id === item.id
                              )
                                setTarget(undefined);
                            }}
                            onDrop={(event) => {
                              event.stopPropagation();
                              if (!canParent) return;
                              event.preventDefault();
                              const source =
                                event.currentTarget
                                  .closest('li')
                                  ?.querySelector('[data-work-item]') || null;
                              setParentMove({
                                item: dragging.item,
                                parentId: item.id,
                                parentTitle: item.title,
                              });
                              endDrag();
                              showMove(source);
                            }}
                          >
                            <WorkIcon name="layers" width="14" height="14" />
                            <span>
                              {canParent
                                ? t('makeASubtaskOfThisTask')
                                : t('cannotMakeThisASubtask')}
                            </span>
                          </span>
                        )
                      }
                    />
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      <WorkPopover
        id={baseId + '-move'}
        label={parentMove ? t('confirmSubtaskRelationship') : selection?.label || t('moveTask')}
        onOpenChange={(open) => {
          if (!open) {
            setSelection(undefined);
            setParentMove(undefined);
          }
        }}
      >
        {parentMove ? (
          <WorkParentMove
            taskTitle={parentMove.item.title}
            parentTitle={parentMove.parentTitle}
            project={
              byProject.get(parentMove.item.projectId) ||
              (parentMove.item.projectId ? t('projectNotSynced') : t('noProject'))
            }
            busy={saving}
            disabled={!!disabled}
            error={failure?.message}
            cancel={() => {
              document.getElementById(baseId + '-move')?.hidePopover();
              focusTask(parentMove.item.id);
            }}
            confirm={() =>
              void persist(() =>
                work.items.updateTaskFields(parentMove.item, { parentId: parentMove.parentId }),
              ).then((saved) => {
                if (!saved) return;
                document.getElementById(baseId + '-move')?.hidePopover();
                focusTask(parentMove.item.id);
              })
            }
          />
        ) : (
          selection && (
            <WorkChoiceList
              label={selection.label}
              options={selection.choices}
              busy={saving}
              searchLabel={selection.choices.length > 8 ? t('searchOptions') : undefined}
              onSelect={(value) => {
                const change = selection.choices.find((choice) => choice.value === value);
                if (!change) return;
                if (change.fields.parentId !== undefined) {
                  setParentMove({
                    item: selection.item,
                    parentId: change.fields.parentId,
                    parentTitle: change.fields.parentId ? change.label : undefined,
                  });
                  return;
                }
                document.getElementById(baseId + '-move')?.hidePopover();
                void persist(() => work.items.updateTaskFields(selection.item, change.fields)).then(
                  () => focusTask(selection.item.id),
                );
              }}
            />
          )
        )}
      </WorkPopover>
    </>
  );
}

function dropEdge(event: DragEvent): Edge {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

function groupAction(group: TaskGroup) {
  if (group.stage === 'done' || group.stage === 'cancelled')
    return group.stage === 'done' ? t('markComplete') : t('cancelTask');
  if (group.order?.field === 'projectId')
    return group.project ? t('moveToTitle', { title: group.title }) : t('unassignProject');
  if (group.create?.labels) return t('addTitle', { title: group.title });
  return t('changeToTitle', { title: group.title });
}

function TaskGroupHeader({
  group,
  grouping,
  canCollapse,
  expanded,
  controls,
  toggle,
  open,
}: {
  group: TaskGroup;
  grouping: TaskGrouping;
  canCollapse: boolean;
  expanded: boolean;
  controls: string;
  toggle: () => void;
  open?: () => void;
}) {
  const sessions = group.rows.filter((item) => !item.id.startsWith('work_')).length;
  const count = [
    t('groupTaskCount', { value: group.rows.length - sessions }),
    sessions > 0 && t('sessionCount', { sessions }),
  ]
    .filter(Boolean)
    .join(' · ');
  const nameId = controls + '-name';
  const countId = controls + '-count';
  const labelledBy = nameId + ' ' + countId;
  const icon =
    grouping === 'project'
      ? group.id === 'unassigned'
        ? 'list'
        : group.project
          ? 'project'
          : undefined
      : !group.id
        ? undefined
        : grouping === 'labels'
          ? 'tag'
          : grouping === 'dueDate'
            ? 'deadline'
            : undefined;
  const label = (
    <>
      {group.stage && <WorkStageMark stage={group.stage} />}
      {grouping === 'priority' && group.order?.field === 'priority' && (
        <WorkPriorityMark priority={group.order.value as WorkItem['priority']} />
      )}
      {icon && <WorkIcon name={icon} width="16" height="16" />}
      <span id={nameId} className={styles.groupName} title={group.title}>
        {group.title}
      </span>
      <small id={countId} title={t('currentMatchesCount', { count })}>
        {group.rows.length}
      </small>
    </>
  );
  return (
    <header className={styles.groupHeading}>
      <div className={styles.heading}>
        <h3 aria-labelledby={labelledBy}>
          {canCollapse ? (
            <>
              <button
                type="button"
                aria-labelledby={labelledBy}
                aria-expanded={expanded}
                aria-controls={controls}
                onClick={toggle}
              >
                <WorkIcon name="chevron-right" width="10" height="10" />
              </button>
              {label}
            </>
          ) : (
            <span className={styles.headingLabel}>{label}</span>
          )}
        </h3>
        {open && (
          <WorkIconButton
            className={`${styles.groupAction} ${styles.openProject}`}
            compact
            icon="move"
            label={t('goToProjectTitle', { title: group.title })}
            onClick={open}
          />
        )}
      </div>
    </header>
  );
}
