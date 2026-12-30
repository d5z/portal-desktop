import { t } from '../../locales/work';
import { useLayoutEffect, useRef, useState } from 'react';
import type { WorkItem } from '../../../shared/work/domain';
import { EmptyResults } from '../../shared/components/empty-results';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { WorkIconButton } from '../components/controls';
import type { queuedTaskRows, runningTaskRows } from '../models/task-view';
import { WorkTaskCollection } from './task-collection';
import { WorkTaskRow } from './task-row';
import { WorkTaskDetail } from './task-detail';
import { WorkTaskEditor } from './task-editor';
import { WorkSessionTaskDocument } from './task-document';
import type { WorkTaskViewProps } from './types';
import styles from '../work.module.scss';
import detailStyles from '../components/item-details.module.scss';

export function WorkTaskPanel({
  openSource,
  scopedTasks,
  matchingTasks,
  runningTasks,
  queuedTasks,
  plan,
  beingAction,
  viewingConversation,
  sessionTask,
  draftRework,
  onPlace,
  toolbarHost,
  peek,
  onPeek,
  expandPeek,
  closePeek,
  inspector,
  editProperty,
  ...view
}: WorkTaskViewProps & {
  openSource: (scene: string, seq?: number) => void;
  scopedTasks: WorkItem[];
  matchingTasks: WorkItem[];
  runningTasks: ReturnType<typeof runningTaskRows>;
  queuedTasks: ReturnType<typeof queuedTaskRows>;
  plan: (item: WorkItem) => void;
  beingAction?: { label: string; open: () => Promise<void> };
  viewingConversation: boolean;
  sessionTask?: WorkItem;
  draftRework: (threadId: string, message: string) => void;
  onPlace: (target: PlaceTarget) => void;
  toolbarHost: HTMLDivElement | null;
  peek: boolean;
  onPeek: (id: string) => void;
  expandPeek: () => void;
  closePeek: () => void;
  inspector?: { open: boolean; toggle: () => void };
  editProperty?: { itemId: string; field: 'goals' | 'projectId' };
}) {
  const { work, sceneId, rowRuns, taskMenuProps } = view;
  const items = work.snapshot?.items || [];
  const item = work.item;
  const detailTask = item || sessionTask;
  const sessionRun = sessionTask && rowRuns.get(sessionTask.id);
  const showList = work.panel === 'items' && (!work.itemId || peek);
  const editor = work.itemEditor;
  const panelRef = useRef<HTMLElement>(null);
  const peekTitle = useRef<HTMLDivElement>(null);
  const listOrigin = useRef<
    { id: string; project: string; groupId?: string; opener?: HTMLButtonElement } | undefined
  >(undefined);
  const subtaskOrigins = useRef(new Map<string, string>());
  const [created, setCreated] = useState<{ scope: string; item: WorkItem }>();
  const project = work.views.scopeId;
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || (work.panel !== 'items' && work.panel !== 'running')) return;
    if (work.itemId) {
      if (peek) peekTitle.current?.focus({ preventScroll: true });
      const returned = subtaskOrigins.current.get(work.itemId);
      if (returned) {
        subtaskOrigins.current.delete(work.itemId);
        const row = panel.querySelector<HTMLButtonElement>(
          `[data-work-subtasks] [data-work-item="${CSS.escape(returned)}"]`,
        );
        const target = row?.offsetWidth
          ? row
          : panel.querySelector<HTMLButtonElement>('[data-work-subtask-toggle]');
        target?.focus({ preventScroll: true });
      }
      return;
    }
    const origin = listOrigin.current;
    listOrigin.current = undefined;
    if (origin?.project !== project) return;
    if (origin.opener?.isConnected) {
      origin.opener.focus({ preventScroll: true });
      return;
    }
    const selector = `[data-work-item="${CSS.escape(origin.id)}"]`;
    const group =
      origin.groupId === undefined
        ? panel
        : panel.querySelector(`[data-task-group="${CSS.escape(origin.groupId)}"]`);
    const row =
      group?.querySelector<HTMLButtonElement>(selector) ??
      panel.querySelector<HTMLButtonElement>(selector);
    const target = row?.closest('ul')?.hidden
      ? row.closest('section')?.querySelector<HTMLButtonElement>('h3 button')
      : row;
    target?.focus({ preventScroll: true });
  }, [work.panel, work.itemId, project, peek]);
  const operationPending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function perform(operation: () => Promise<unknown>) {
    if (operationPending.current) return;
    operationPending.current = true;
    setError('');
    setBusy(true);
    try {
      await operation();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      operationPending.current = false;
      setBusy(false);
    }
  }
  const openItem = (row: WorkItem) => {
    setError('');
    work.select(row.id);
  };
  const openFromList = (row: WorkItem, groupId?: string, opener?: HTMLButtonElement) => {
    listOrigin.current = { id: row.id, project, groupId, opener };
    setError('');
    if (work.panel === 'running') work.select(row.id);
    else onPeek(row.id);
  };
  if (viewingConversation) return null;
  const itemProject =
    detailTask && work.projects.find((project) => project.id === detailTask.projectId);

  const parentTitle =
    detailTask?.parentId && items.find((row) => row.id === detailTask.parentId)?.title;
  const taskMenu = detailTask && taskMenuProps(detailTask);
  const titleAction = !peek && taskMenu && (
    <WorkIconButton
      icon="more"
      compact
      label={t('taskActions')}
      className={detailStyles.documentMenu}
      {...taskMenu}
      onClick={taskMenu.onContextMenu}
    />
  );
  return (
    <section
      ref={panelRef}
      data-work-scroll={showList || item ? undefined : 'page'}
      className={styles.itemsPanel}
      data-layout={showList ? work.views.layout : undefined}
      data-task-collection={showList || undefined}
      aria-label={t('workTasks')}
      aria-busy={busy}
    >
      {error && !editor && (
        <p role="alert" className={styles.itemError}>
          {error}
        </p>
      )}
      {work.itemId && !detailTask && !work.loading && (
        <p role="alert" className={styles.itemError}>
          {t('taskNotFound')}
        </p>
      )}
      {work.panel === 'running' && (
        <>
          <p className={styles.taskListCount}>{t('conversationActivity')}</p>
          {runningTasks.length > 0 && (
            <p className={styles.taskListCount}>
              {t('runningCount', { count: runningTasks.length })}
            </p>
          )}
          <ul className={styles.taskList} aria-label={t('runningTasks')}>
            {runningTasks.map(({ item, run }) => (
              <WorkTaskRow
                key={item.id}
                item={item}
                run={run}
                work={work}
                sceneId={sceneId}
                projectName={work.projects.find((project) => project.id === item.projectId)?.name}
                attention={view.attentionById.get(item.id)}
                menu={taskMenuProps(item)}
                open={() => openFromList(item)}
                reportError={view.reportError}
              />
            ))}
          </ul>
          {queuedTasks.length > 0 && (
            <>
              <p className={styles.taskListCount}>
                {t('queuedCount', { count: queuedTasks.length })}
              </p>
              <ul className={styles.taskList}>
                {queuedTasks.map(({ item, reason }) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={styles.queueEntry}
                      onClick={() => openFromList(item)}
                    >
                      <strong>{item.title}</strong>
                      <span>{reason}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!runningTasks.length && !queuedTasks.length && work.snapshot && !work.syncError && (
            <EmptyResults quiet title={t('noRunningTasks')} />
          )}
        </>
      )}
      {showList && (
        <WorkTaskCollection
          {...view}
          key={work.views.draft ? 'draft' : work.activeSavedTaskView || project}
          scopedTasks={scopedTasks}
          matchingTasks={matchingTasks}
          peek={peek}
          toolbarHost={toolbarHost}
          busy={busy}
          openFromList={openFromList}
          openItem={openItem}
          inspector={inspector}
          created={created?.scope === project ? created.item : undefined}
          dismissCreated={() => setCreated(undefined)}
        />
      )}
      {detailTask && (
        <section
          key={detailTask.id}
          id="work-item-details"
          className={styles.itemDetail}
          data-peek={peek || undefined}
          role="region"
          aria-label={t('taskDetailPanel')}
        >
          {peek && (
            <div
              className={detailStyles.peekHead}
              ref={peekTitle}
              tabIndex={-1}
              aria-label={t('taskPreviewTitle', { title: detailTask.title })}
            >
              <nav aria-label={t('taskLocation')}>
                {itemProject && (
                  <button
                    type="button"
                    title={itemProject.name}
                    onClick={() =>
                      work.openAncestor({
                        kind: 'project',
                        id: itemProject.id,
                        title: itemProject.name,
                      })
                    }
                  >
                    <WorkIcon name="project" width="14" height="14" />
                    <span>{itemProject.name}</span>
                  </button>
                )}
                {detailTask.parentId && (
                  <button
                    type="button"
                    title={parentTitle}
                    onClick={() =>
                      work.openAncestor({
                        kind: 'task',
                        id: detailTask.parentId,
                        title: parentTitle || t('parentTask'),
                      })
                    }
                  >
                    {itemProject && <WorkIcon name="chevron-right" width="12" height="12" />}
                    <span>{parentTitle || t('parentTask')}</span>
                  </button>
                )}
                {!itemProject && !detailTask.parentId && <span>{t('taskPreview')}</span>}
              </nav>
              {taskMenu && (
                <WorkIconButton
                  icon="more"
                  compact
                  variant="secondary"
                  label={t('taskActions')}
                  {...taskMenu}
                  onClick={taskMenu.onContextMenu}
                />
              )}
              <WorkIconButton
                icon="expand"
                compact
                label={t('openFullTask')}
                onClick={expandPeek}
              />
              <WorkIconButton
                icon="close"
                compact
                label={t('closeTaskPreview')}
                onClick={closePeek}
              />
            </div>
          )}
          <div className={styles.itemDetailScroll} data-work-scroll="task-document">
            <div className={detailStyles.taskLayout}>
              {item ? (
                <WorkTaskDetail
                  {...view}
                  item={item}
                  itemProject={itemProject}
                  busy={busy}
                  perform={perform}
                  titleAction={titleAction}
                  editProperty={
                    !peek && item.id === editProperty?.itemId ? editProperty : undefined
                  }
                  openItem={openItem}
                  openSubtask={(child) => {
                    subtaskOrigins.current.set(item.id, child.id);
                    openItem(child);
                  }}
                  openSource={openSource}
                  plan={plan}
                  beingAction={beingAction}
                  draftRework={draftRework}
                  onPlace={onPlace}
                />
              ) : (
                sessionTask &&
                sessionRun && (
                  <WorkSessionTaskDocument
                    item={sessionTask}
                    run={sessionRun}
                    work={work}
                    titleAction={titleAction}
                    onPlace={onPlace}
                  />
                )
              )}
            </div>
          </div>
        </section>
      )}
      {editor && (
        <WorkTaskEditor
          work={work}
          editor={editor}
          sceneId={sceneId}
          busy={busy}
          perform={perform}
          error={error}
          clearError={() => setError('')}
          onCreated={showList && !peek ? (item) => setCreated({ scope: project, item }) : undefined}
        />
      )}
    </section>
  );
}
