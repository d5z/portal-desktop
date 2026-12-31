import { localized } from '../../../shared/i18n';
import type { WorkModel } from '../models/work';
import type { useWorkActions } from './actions';
import { t } from '../../locales/work';
import { t as workText } from '../../../shared/locales/work';
import { t as commonText } from '../../shared/locales/common';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
} from 'react';
import type { AppModel } from '../../app/models/app';
import { workTitleFromMessage, type WorkItem } from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import { Dialog } from '../../shared/components/dialog';
import { LocalFileAction } from '../../shared/components/local-file-link';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import { type SavedTaskView } from '../models/task-view';
import { WorkButton, WorkIconButton, WorkSearchField } from './controls';
import { WorkProjectList, type WorkSidebarSearchGroup } from '../projects/project-list';
import { workResultRows } from './results';
import styles from '../work.module.scss';

const DEFAULT_SIDEBAR_WIDTH = 236;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 300;
const SIDEBAR_CONTENT_RESERVE = 520;
export const auxiliaryViewLabels = localized(() => ({ sessions: t('runHistory') }) as const);

export function useSidebarLayout(work: WorkModel) {
  const { endpoint } = work;
  const rootRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [preferredSidebarWidth, resizeSidebar] = usePanelWidth(
    'work-navigation',
    DEFAULT_SIDEBAR_WIDTH,
  );
  const [workWidth, setWorkWidth] = useState(Infinity);
  const [sidebarOverlay, setSidebarOverlay] = useState(false);
  const availableSidebarWidth = workWidth - SIDEBAR_CONTENT_RESERVE;
  const compact = availableSidebarWidth < MIN_SIDEBAR_WIDTH;
  const sidebarWidth = Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(
      preferredSidebarWidth,
      compact ? DEFAULT_SIDEBAR_WIDTH : availableSidebarWidth,
      MAX_SIDEBAR_WIDTH,
    ),
  );
  const sidebarOpen = compact ? sidebarOverlay : !work.sidebarCollapsed;
  const mainWidth = workWidth - (sidebarOpen && !compact ? sidebarWidth : 0);
  const savedViewClickTimer = useRef(0);
  useEffect(
    () => () => window.clearTimeout(savedViewClickTimer.current),
    [compact, sidebarOpen, endpoint],
  );
  useLayoutEffect(() => {
    const root = rootRef.current!;
    const panel = root.parentElement!;
    // Choose the final layout once. The sidebar can then move with the split
    // instead of flashing as an overlay halfway through the resize.
    const measure = () => setWorkWidth(Number(panel.dataset.drawerTargetWidth) || root.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener('beings:drawer-motion', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('beings:drawer-motion', measure);
    };
  }, []);
  useLayoutEffect(() => {
    if (!sidebarOverlay) return;
    if (!compact) {
      setSidebarOverlay(false);
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (!sidebarRef.current?.contains(document.activeElement))
        sidebarRef.current?.querySelector('button')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [compact, sidebarOverlay]);
  const dismissSidebar = () => {
    window.clearTimeout(savedViewClickTimer.current);
    setSidebarOverlay(false);
    sidebarToggle.current?.focus();
  };
  const navigateSidebar = (action: () => void) => {
    window.clearTimeout(savedViewClickTimer.current);
    action();
    if (compact && sidebarOverlay) {
      setSidebarOverlay(false);
      headingRef.current?.focus();
    }
  };

  return {
    rootRef,
    sidebarRef,
    sidebarToggle,
    headingRef,
    compact,
    mainWidth,
    sidebarWidth,
    sidebarOpen,
    sidebarOverlay,
    setSidebarOverlay,
    dismissSidebar,
    navigateSidebar,
    savedViewClickTimer,
    resizeSidebar,
  };
}
export function useWorkSidebar(
  app: AppModel,
  layout: ReturnType<typeof useSidebarLayout>,
  actions: ReturnType<typeof useWorkActions>,
  {
    projectGroups,
    attentionCount,
    runningCount,
    queuedCount,
    collectionHeading,
    openSidebarTask,
    openProjectEditor,
  }: {
    projectGroups: ComponentProps<typeof WorkProjectList>['projects'];
    attentionCount: number;
    runningCount: number;
    queuedCount: number;
    collectionHeading: boolean;
    openSidebarTask(item: WorkItem): void;
    openProjectEditor(goalId?: string): void;
  },
) {
  const work = app.work;
  const endpoint = app.snapshot?.settings.endpoint || '';
  const goalView = work.panel === 'goals' && !work.importing;
  const resultsView = work.panel === 'results';
  const allThreads = work.threads;
  const {
    rootRef,
    sidebarRef,
    headingRef,
    compact,
    sidebarWidth,
    sidebarOpen,
    sidebarOverlay,
    setSidebarOverlay,
    dismissSidebar,
    navigateSidebar,
    savedViewClickTimer,
    resizeSidebar,
  } = layout;
  const { menuProps, sessionMenuProps, taskMenuProps, projectMenuProps, openMenuId, delegate } =
    actions;
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const [sidebarSearch, setSidebarSearch] = useState('');
  const sidebarSearchInput = useRef<HTMLInputElement>(null);
  const [searchHistoryError, setSearchHistoryError] = useState(false);
  const [searchResult, setSearchResult] = useState<{ id: string; filePath?: string }>();
  const clearSearchResult = () => setSearchResult(undefined);
  const previewResultFile = useContext(LocalFileAction);
  useLayoutEffect(() => {
    if (sidebarOpen && sidebarSearchOpen)
      sidebarSearchInput.current?.focus({ preventScroll: true });
  }, [sidebarOpen, sidebarSearchOpen]);
  const [viewNaming, setViewNaming] = useState<{
    rename: string;
    name: string;
    inline: boolean;
    error?: string;
  }>();
  const [viewDeleting, setViewDeleting] = useState<{ view: SavedTaskView; error?: string }>();
  const draggedView = useRef('');
  const [viewDrop, setViewDrop] = useState<{ id: string; after: boolean }>();
  const clearViewDrag = () => {
    draggedView.current = '';
    setViewDrop(undefined);
  };
  const finishViewRename = (id: string) => {
    setViewNaming(undefined);
    requestAnimationFrame(() =>
      rootRef.current
        ?.querySelector<HTMLButtonElement>(`[data-saved-view-id="${CSS.escape(id)}"]`)
        ?.focus({ preventScroll: true }),
    );
  };
  const saveViewName = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!viewNaming) return;
    try {
      work.views.rename(
        viewNaming.rename,
        String(new FormData(event.currentTarget).get('name') ?? ''),
      );
      finishViewRename(viewNaming.rename);
    } catch (error) {
      setViewNaming({ ...viewNaming, error: (error as Error).message });
    }
  };
  const sidebarLocation =
    !work.importing && !work.creating && !work.views.draft ? work.sidebarLocation : undefined;
  const searchValue = sidebarOpen && sidebarSearchOpen ? sidebarSearch.trim() : '';
  const canSearchHistory = sidebarOpen && !!searchValue && !!work.results.cursor;
  useEffect(() => {
    setSearchHistoryError(false);
    if (!canSearchHistory) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        while (active && work.endpoint === endpoint && work.results.cursor)
          await work.results.loadEarlier();
      } catch {
        if (active) setSearchHistoryError(true);
      }
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [canSearchHistory, endpoint, searchValue, work]);
  useEffect(() => {
    if ((!resultsView || work.projectId || work.importing) && searchResult) clearSearchResult();
  }, [resultsView, work.projectId, work.importing, searchResult]);
  const openSearchHit = (open: () => void) => {
    if (work.views.deferNavigation(() => openSearchHit(open))) return;
    navigateSidebar(open);
  };
  const clearSearch = () => {
    setSidebarSearch('');
    sidebarSearchInput.current?.focus();
  };
  const applySearch = () => {
    work.views.update({ search: searchValue });
    if (sidebarOverlay) dismissSidebar();
    else sidebarSearchInput.current?.focus({ preventScroll: true });
  };
  const searchAction = work.views.draft
    ? { label: t('useAsViewKeyword'), run: applySearch }
    : collectionHeading && !work.projectOverview
      ? { label: t('filterCurrentTaskList'), run: applySearch }
      : undefined;
  const pinnedTaskViews = work.views.saved.filter((view) => view.pinned);
  const hasSidebarViews = pinnedTaskViews.length > 0 || work.views.pinned.length > 0;
  const renameView = (view: SavedTaskView, inline: boolean) => {
    window.clearTimeout(savedViewClickTimer.current);
    setViewNaming({ rename: view.id, name: view.name, inline });
  };
  const savedViewMenu = (view: SavedTaskView, inline: boolean) =>
    menuProps(
      t('viewActions'),
      view.name,
      () => [
        {
          label: t('edit'),
          icon: 'edit',
          run: () => navigateSidebar(() => work.views.start('edit', view)),
        },
        { label: t('rename'), icon: 'edit', run: () => renameView(view, inline) },
        {
          label: t('duplicateView'),
          icon: 'copy',
          run: () => navigateSidebar(() => work.views.start('copy', view)),
        },
        {
          label: view.pinned ? t('unpin') : t('pinToSidebar'),
          icon: 'pin',
          run: () => {
            try {
              work.views.togglePinned(view.id);
            } catch (error) {
              app.toastError(error);
            }
          },
        },
        {
          label: t('deleteView'),
          icon: 'delete',
          danger: true,
          run: () => setViewDeleting({ view }),
        },
      ],
      'view:' + view.id,
    );
  const sidebarSavedView =
    sidebarLocation?.panel === 'items'
      ? pinnedTaskViews.find((view) => view.id === sidebarLocation.activeSavedTaskView)
      : undefined;
  const activeProjectId =
    sidebarLocation &&
    !sidebarLocation.activeSavedTaskView &&
    ['items', 'sessions', 'results'].includes(sidebarLocation.panel)
      ? sidebarLocation.projectId
      : '';
  const allTasksSelected =
    sidebarLocation?.panel === 'items' && !sidebarLocation.activeSavedTaskView && !activeProjectId;
  const taskListMenu = menuProps(t('allTaskActions'), t('allTasks'), () => [
    { label: t('askBeingToPlan'), icon: 'conversation', run: () => void delegate() },
  ]);
  const searchGroups: WorkSidebarSearchGroup[] = [];
  if (searchValue) {
    const projectNames = new Map(work.projects.map((row) => [row.id, row.name]));
    const { rows: results } = workResultRows(work);
    searchGroups.push(
      {
        label: commonText('goal'),
        rows: work.goals.map((goal) => ({
          id: goal.id,
          title: goal.title,
          description: goal.outcome,
          icon: 'goal',
          open: () => openSearchHit(() => work.openGoals(goal.id)),
        })),
      },
      {
        label: t('results'),
        rows: results.map((result) => ({
          id: result.id,
          title: result.title,
          icon: 'file',
          description: [
            result.projectName || result.sourceName,
            result.partial && workText('partialFiles'),
            result.deliveryVersion &&
              t('deliveryVersion', { deliveryVersion: result.deliveryVersion }),
          ]
            .filter(Boolean)
            .join(' · '),
          terms: [result.result?.summary || '', result.sourceName || ''],
          open: () => openSearchHit(() => openSearchResult(result.id)),
        })),
      },
      {
        label: t('files'),
        rows: results.flatMap((result) =>
          result.files.map((file) => ({
            id: file.snapshotUrl || result.id + ':' + file.path,
            title: file.name,
            icon: 'file' as const,
            description: [
              result.title,
              result.partial && workText('partialFiles'),
              result.deliveryVersion &&
                t('deliveryVersion', { deliveryVersion: result.deliveryVersion }),
            ]
              .filter(Boolean)
              .join(' · '),
            open: () =>
              openSearchHit(() => openSearchResult(result.id, file.snapshotUrl || file.path)),
          })),
        ),
      },
      {
        label: t('runSessions'),
        rows: allThreads.map((thread) => {
          const root = thread.tasks[0];
          const title =
            workTitleFromMessage(root.brief || root.userMessage || '') || t('runSessions');
          return {
            id: thread.id,
            title,
            description: projectNames.get(root.projectId || '') ?? t('unassigned'),
            icon: 'session',
            terms: thread.tasks.flatMap((task) => [task.brief || '', task.userMessage || '']),
            open: () => openSearchHit(() => work.select(thread.id)),
            menu: sessionMenuProps(thread.id, title),
          };
        }),
      },
      {
        label: t('views'),
        rows: work.views.saved.map((view) => ({
          id: view.id,
          title: view.name,
          description: view.description,
          icon: view.settings.display.layout === 'board' ? 'board' : 'list',
          open: () => openSearchHit(() => work.views.open(view)),
          menu: savedViewMenu(view, false),
        })),
      },
    );
  }
  function openSearchResult(id: string, filePath?: string) {
    work.openProjectPanel('results');
    work.results.selectedId = filePath ? '' : id;
    setSearchResult({ id, filePath });
    work.changed();
    if (filePath) {
      previewResultFile?.(filePath);
      return;
    }
    void work.results
      .markRead(work.results.entries.find((result) => result.id === id))
      .catch(app.toastError);
  }
  const addView = () => navigateSidebar(() => work.views.start('new'));
  const sidebar = endpoint && (
    <WorkspaceDrawer
      as="aside"
      ref={sidebarRef}
      edge="left"
      open={sidebarOpen}
      id="work-session-navigation"
      className={styles.sidebar}
      aria-label={t('workNavigation')}
      style={{ width: sidebarWidth }}
    >
      <div className={styles.sidebarContent}>
        <header className={styles.sidebarHeading}>
          <h2>{t('work')}</h2>
          {sidebarOpen && (
            <div className={styles.sidebarHeadingActions}>
              <WorkIconButton
                icon="search"
                compact
                label={t('search')}
                aria-expanded={sidebarSearchOpen}
                aria-controls="work-sidebar-search"
                onClick={() => setSidebarSearchOpen((open) => !open)}
              />
              <WorkIconButton
                icon="add"
                compact
                label={t('newWork')}
                aria-haspopup="dialog"
                popoverTarget="work-create"
              />
            </div>
          )}
        </header>
        {sidebarSearchOpen && (
          <WorkSearchField
            className={styles.sidebarSearch}
            clearLabel={commonText('clearSearch')}
            clear={sidebarSearch ? clearSearch : undefined}
          >
            <input
              id="work-sidebar-search"
              ref={sidebarSearchInput}
              type="search"
              aria-label={t('searchWork')}
              placeholder={t('searchPlaceholder')}
              value={sidebarSearch}
              onChange={(event) => setSidebarSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape' && searchValue) {
                  event.preventDefault();
                  event.stopPropagation();
                  clearSearch();
                }
              }}
            />
          </WorkSearchField>
        )}
        <nav className={styles.filters} aria-label={t('workViews')}>
          <button
            type="button"
            className={styles.sidebarItem}
            aria-description={attentionCount ? t('pendingCount', { attentionCount }) : undefined}
            aria-current={sidebarLocation?.panel === 'attention' ? 'page' : undefined}
            onClick={() => navigateSidebar(() => work.openPanel('attention'))}
          >
            <WorkIcon name="help-circle" width="14" height="14" />
            <span>{t('needsYou')}</span>
            {attentionCount > 0 && <small aria-hidden="true">{attentionCount}</small>}
          </button>
          <button
            type="button"
            className={styles.sidebarItem}
            aria-description={
              [
                runningCount && t('runningCount', { count: runningCount }),
                queuedCount && t('queuedCount', { count: queuedCount }),
              ]
                .filter(Boolean)
                .join(' · ') || undefined
            }
            aria-current={sidebarLocation?.panel === 'running' ? 'page' : undefined}
            onClick={() => navigateSidebar(() => work.openPanel('running'))}
          >
            <WorkIcon name="play" width="14" height="14" />
            <span>{t('runningTasks')}</span>
            {(runningCount > 0 || queuedCount > 0) && (
              <small aria-hidden="true">
                {queuedCount
                  ? [runningCount, t('queuedCount', { count: queuedCount })].join(' · ')
                  : runningCount}
              </small>
            )}
          </button>
          <button
            type="button"
            className={styles.sidebarItem}
            aria-current={allTasksSelected ? 'page' : undefined}
            {...taskListMenu}
            onClick={() => navigateSidebar(() => work.selectProject(''))}
          >
            <WorkIcon name="list" width="14" height="14" />
            <span>{t('allTasks')}</span>
          </button>
          <button
            type="button"
            className={styles.sidebarItem}
            aria-current={sidebarLocation?.panel === 'goals' ? 'page' : undefined}
            onClick={() => navigateSidebar(() => work.openGoals())}
          >
            <WorkIcon name="goal" width="14" height="14" />
            <span>{commonText('goal')}</span>
          </button>
          <button
            type="button"
            className={styles.sidebarItem}
            aria-current={
              sidebarLocation?.panel === 'results' && !sidebarLocation.projectId
                ? 'page'
                : undefined
            }
            onClick={() => navigateSidebar(() => work.openProjectPanel('results'))}
          >
            <WorkIcon name="file" width="14" height="14" />
            <span>{t('results')}</span>
          </button>
        </nav>
        {hasSidebarViews && (
          <section className={styles.savedSidebar} aria-label={t('views')}>
            <header>
              <h2 className={styles.sectionHeading}>{t('views')}</h2>
              <WorkIconButton icon="add" compact label={t('addView')} onClick={addView} />
            </header>
            <nav className={styles.filters} aria-label={t('views')}>
              {work.views.pinned.map((view) => {
                const menu = menuProps(
                  t('viewActions'),
                  auxiliaryViewLabels()[view],
                  () => [
                    {
                      label: t('unpin'),
                      icon: 'pin',
                      run: () => work.views.togglePinnedView(view),
                    },
                  ],
                  'auxiliary:' + view,
                );
                return (
                  <div key={view} className={styles.sidebarRow}>
                    <button
                      type="button"
                      className={styles.sidebarItem}
                      {...menu}
                      aria-current={
                        sidebarLocation?.panel === view && !sidebarLocation.projectId
                          ? 'page'
                          : undefined
                      }
                      onClick={() => navigateSidebar(() => work.openProjectPanel(view))}
                    >
                      <WorkIcon name="terminal" width="14" height="14" />
                      <span>{auxiliaryViewLabels()[view]}</span>
                    </button>
                    <WorkIconButton
                      className={styles.projectMore}
                      icon="more"
                      compact
                      label={t('auxiliaryViewActions', { value: auxiliaryViewLabels()[view] })}
                      {...menu}
                      aria-expanded={openMenuId === 'auxiliary:' + view}
                      onClick={menu.onContextMenu}
                    />
                  </div>
                );
              })}
              {pinnedTaskViews.map((view) => {
                const active = sidebarSavedView === view;
                const layoutIcon = view.settings.display.layout === 'board' ? 'board' : 'list';
                const menu = savedViewMenu(view, true);
                return viewNaming?.rename === view.id && viewNaming.inline ? (
                  <form
                    key={view.id}
                    className={styles.savedViewRename}
                    aria-current={active ? 'page' : undefined}
                    onSubmit={saveViewName}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) {
                        if (event.key === 'Enter') event.preventDefault();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        finishViewRename(view.id);
                      }
                    }}
                  >
                    <WorkIcon name={layoutIcon} width="14" height="14" />
                    <input
                      className={styles.textField}
                      autoFocus
                      name="name"
                      aria-label={t('viewName')}
                      defaultValue={view.name}
                      maxLength={60}
                      required
                      aria-invalid={!!viewNaming.error || undefined}
                      onFocus={(event) => event.currentTarget.select()}
                      onBlur={() =>
                        setViewNaming((current) =>
                          current?.rename === view.id ? undefined : current,
                        )
                      }
                    />
                    {viewNaming.error && (
                      <p className={styles.textFieldError} role="alert">
                        {viewNaming.error}
                      </p>
                    )}
                  </form>
                ) : (
                  <div
                    key={view.id}
                    className={styles.sidebarRow}
                    data-sidebar-drop={
                      viewDrop?.id === view.id ? (viewDrop.after ? 'after' : 'before') : undefined
                    }
                    onDragOver={(event) => {
                      if (!draggedView.current || draggedView.current === view.id) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      const { top, height } = event.currentTarget.getBoundingClientRect();
                      const after = event.clientY > top + height / 2;
                      if (viewDrop?.id !== view.id || viewDrop.after !== after)
                        setViewDrop({ id: view.id, after });
                    }}
                    onDrop={(event) => {
                      const source = draggedView.current;
                      if (!source || source === view.id) return;
                      event.preventDefault();
                      const { top, height } = event.currentTarget.getBoundingClientRect();
                      try {
                        work.views.reorder(source, view.id, event.clientY > top + height / 2);
                      } catch (error) {
                        app.toastError(error);
                      } finally {
                        clearViewDrag();
                      }
                    }}
                  >
                    <button
                      type="button"
                      className={styles.sidebarItem}
                      data-saved-view={view.name}
                      data-saved-view-id={view.id}
                      title={view.name}
                      draggable
                      onDragStart={(event) => {
                        draggedView.current = view.id;
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('application/x-being-task-view', view.id);
                      }}
                      onDragEnd={clearViewDrag}
                      aria-current={active ? 'page' : undefined}
                      {...menu}
                      onClick={(event) => {
                        if (event.detail > 1) return;
                        if (
                          compact &&
                          event.detail === 1 &&
                          event.nativeEvent instanceof PointerEvent &&
                          event.nativeEvent.pointerType === 'mouse'
                        ) {
                          work.views.open(view);
                          window.clearTimeout(savedViewClickTimer.current);
                          // Keep the drawer open long enough to receive the second click on the same row.
                          savedViewClickTimer.current = window.setTimeout(() => {
                            setSidebarOverlay(false);
                            headingRef.current?.focus();
                          }, 500);
                        } else navigateSidebar(() => work.views.open(view));
                      }}
                      onDoubleClick={() => renameView(view, true)}
                    >
                      <WorkIcon name={layoutIcon} width="14" height="14" />
                      <span>{view.name}</span>
                    </button>
                    <WorkIconButton
                      className={styles.projectMore}
                      icon="more"
                      compact
                      label={t('savedViewActions', { name: view.name })}
                      title={t('viewActions')}
                      {...menu}
                      aria-expanded={openMenuId === 'view:' + view.id}
                      onClick={menu.onContextMenu}
                    />
                  </div>
                );
              })}
            </nav>
          </section>
        )}
        <WorkProjectList
          key={endpoint}
          endpoint={endpoint}
          projects={projectGroups}
          activeProjectId={work.creating ? work.newProjectId || 'unassigned' : activeProjectId}
          openMenuId={openMenuId}
          selectedSessionId={sidebarLocation && work.selected?.id}
          selectSession={(id) => navigateSidebar(() => work.select(id))}
          sessionMenu={(id, title) => sessionMenuProps(id, title, true)}
          visible={sidebarOpen}
          query={searchValue}
          items={work.snapshot?.items || []}
          searchGroups={searchGroups}
          searchAction={searchAction}
          historyStatus={
            canSearchHistory
              ? searchHistoryError
                ? t('earlierSearchUnavailable')
                : t('searchingEarlierResults')
              : undefined
          }
          add={() => openProjectEditor(goalView ? work.goalId || undefined : undefined)}
          projectMenu={(project) => projectMenuProps(project, true)}
          taskMenu={(row) =>
            row.id.startsWith('work_') ? taskMenuProps(row) : sessionMenuProps(row.id, row.title)
          }
          selectProject={(id) =>
            searchValue
              ? openSearchHit(() => work.selectProject(id))
              : navigateSidebar(() => work.selectProject(id))
          }
          selectTask={openSidebarTask}
          reportError={app.toastError}
        />
      </div>
      <PanelResizeHandle
        panel={sidebarRef}
        label={t('resizeWorkSidebar')}
        edge="right"
        width={sidebarWidth}
        onResize={resizeSidebar}
        initial={DEFAULT_SIDEBAR_WIDTH}
        min={MIN_SIDEBAR_WIDTH}
        max={MAX_SIDEBAR_WIDTH}
        reserve={SIDEBAR_CONTENT_RESERVE}
        disabled={compact || !sidebarOpen}
      />
    </WorkspaceDrawer>
  );
  useEffect(() => {
    setViewNaming(undefined);
    setViewDeleting(undefined);
    setSidebarSearchOpen(false);
    setSidebarSearch('');
    setSearchResult(undefined);
  }, [endpoint]);
  const viewDialogs = (
    <>
      {' '}
      {work.views.pendingNavigation && (
        <Dialog
          open
          onClose={() => work.views.leaveEditor('continue')}
          aria-labelledby="work-unsaved-view-title"
        >
          <div className="dialog-form">
            <header className="dialog-heading">
              <h2 id="work-unsaved-view-title">{t('saveChangesToThisView')}</h2>
            </header>
            <footer className="dialog-footer">
              <WorkButton variant="secondary" onClick={() => work.views.leaveEditor('continue')}>
                {commonText('keepEditing')}
              </WorkButton>
              <WorkButton variant="secondary" onClick={() => work.views.leaveEditor('discard')}>
                {t('discardChanges')}
              </WorkButton>
              <WorkButton
                variant="primary"
                disabled={!work.views.draft?.definition.name.trim()}
                onClick={() => work.views.leaveEditor('save')}
              >
                {commonText('save')}
              </WorkButton>
            </footer>
          </div>
        </Dialog>
      )}
      {viewDeleting && (
        <Dialog
          open
          onClose={() => setViewDeleting(undefined)}
          aria-labelledby="work-delete-view-title"
        >
          <div className="dialog-form">
            <header className="dialog-heading">
              <h2 id="work-delete-view-title">
                {t('deleteViewName', { name: viewDeleting.view.name })}
              </h2>
            </header>
            <div className="dialog-body">
              <p>{t('deleteViewHint')}</p>
              {viewDeleting.error && <p role="alert">{viewDeleting.error}</p>}
            </div>
            <footer className="dialog-footer">
              <WorkButton variant="secondary" onClick={() => setViewDeleting(undefined)}>
                {commonText('cancel')}
              </WorkButton>
              <WorkButton
                variant="destructive"
                onClick={() => {
                  try {
                    work.views.remove(viewDeleting.view.id);
                    setViewDeleting(undefined);
                  } catch (error) {
                    setViewDeleting({ ...viewDeleting, error: (error as Error).message });
                  }
                }}
              >
                {t('deleteView')}
              </WorkButton>
            </footer>
          </div>
        </Dialog>
      )}
      {viewNaming && !viewNaming.inline && (
        <Dialog
          open
          onClose={() => setViewNaming(undefined)}
          className={`${styles.itemDialog} ${styles.standardDialog}`}
          aria-labelledby="work-save-view-title"
        >
          <form
            className={`dialog-form ${styles.itemEditor}`}
            onSubmit={saveViewName}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
                event.preventDefault();
            }}
          >
            <header className="dialog-heading">
              <h2 id="work-save-view-title">{t('renameView')}</h2>
            </header>
            <div className={`dialog-body ${styles.itemEditorBody}`}>
              <label>
                {t('viewName')}
                <input
                  className={styles.textField}
                  autoFocus
                  name="name"
                  defaultValue={viewNaming.name}
                  maxLength={60}
                  required
                  onFocus={(event) => event.currentTarget.select()}
                />
              </label>
              {viewNaming.error && (
                <p className={styles.textFieldError} role="alert">
                  {viewNaming.error}
                </p>
              )}
            </div>
            <footer className="dialog-footer">
              <WorkButton variant="secondary" onClick={() => setViewNaming(undefined)}>
                {commonText('cancel')}
              </WorkButton>
              <WorkButton type="submit" variant="primary">
                {commonText('save')}
              </WorkButton>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  );
  return {
    sidebar,
    viewDialogs,
    addView,
    savedViewMenu,
    searchResult,
    clearSearchResult,
    clearSearch,
    openSearch: () => setSidebarSearchOpen(true),
    query: sidebarSearchOpen ? sidebarSearch.trim() : '',
  };
}
