import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import type { AppModel } from '../../app/models/app';
import { WorkIcon } from '../../shared/icons/work-icon';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { SplitChatToggle } from '../../shared/components/split-chat-toggle';
import { WorkFieldPicker, WorkPopover } from '../components/picker';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkTaskViewsMenu } from '../tasks/task-toolbar';
import styles from '../work.module.scss';
import { useState } from 'react';
import { type WorkAncestor } from '../models/work';
import type { WorkView } from '../hooks/use-work-view';
import { unassignedProject } from '../hooks/use-task-lists';
import { sessionFilters } from '../sessions/session-list';
import { SessionMenu } from '../sessions/session-menu';
import { WorkIconButton } from './controls';
import { WorkCreateMenu } from './create-menu';
import type { useWorkActions } from './actions';
import { auxiliaryViewLabels, type useWorkSidebar, type useSidebarLayout } from './sidebar';

const projectTabs = localized(
  () =>
    [
      { value: 'items', label: commonText('task') },
      { value: 'overview', label: t('overview') },
      { value: 'sessions', label: t('run') },
      { value: 'results', label: t('results') },
    ] as const,
);
export function WorkPageHeader({
  app,
  view,
  navigation,
  sidebarControls,
  workActions,
  setTaskToolbarHost,
  planNewGoal,
}: {
  app: AppModel;
  view: WorkView;
  navigation: ReturnType<typeof useSidebarLayout>;
  sidebarControls: ReturnType<typeof useWorkSidebar>;
  workActions: ReturnType<typeof useWorkActions>;
  setTaskToolbarHost: (host: HTMLDivElement | null) => void;
  planNewGoal: () => void;
}) {
  const work = app.work;
  const hasSnapshot = !!work.snapshot;
  const {
    selected,
    selectedItem,
    selectedTask,
    project,
    goalView,
    attentionView,
    resultsView,
    managing,
    managedChat,
    latest,
    title,
    parentProject,
    projectPage,
    peeking,
    previewOrigin,
    fullTask,
    collectionHeading,
    taskOverview,
    collapsePeek,
  } = view;
  const {
    sidebarToggle,
    headingRef,
    compact,
    mainWidth,
    sidebarOpen,
    sidebarOverlay,
    setSidebarOverlay,
    dismissSidebar,
    navigateSidebar,
  } = navigation;
  const [workActionsOpen, setWorkActionsOpen] = useState(false);
  const endpoint = app.snapshot?.settings.endpoint || '';
  const filterLabel =
    project?.name ||
    (work.projectId === 'unassigned'
      ? t('unassigned')
      : sessionFilters().find(([key]) => key === work.filter)?.[1] || t('allWork'));
  const headingExecutor = latest
    ? latest.runtimeExecutor || latest.executor || 'internal'
    : undefined;
  const parentItem = selectedItem?.parentId
    ? work.snapshot?.items?.find((row) => row.id === selectedItem.parentId)
    : undefined;
  const activeView = collectionHeading ? work.views.active : undefined;
  const collectionTitle =
    project?.name || (work.projectId === 'unassigned' ? t('unassigned') : t('allTasks'));
  const ancestors: WorkAncestor[] = [];
  if (goalView && work.goalId) ancestors.push({ kind: 'goal', id: '', title: commonText('goal') });
  else if (!work.importing && (selectedTask || selected || work.creating || projectPage)) {
    const owningProject = projectPage || (peeking ? undefined : parentProject);
    const owningGoal =
      work.goalForProject(owningProject?.id) ||
      (!peeking && !owningProject && selectedItem?.goalIds?.length === 1
        ? work.goals.find((goal) => goal.id === selectedItem.goalIds?.[0])
        : undefined);
    if (owningGoal) ancestors.push({ kind: 'goal', id: owningGoal.id, title: owningGoal.title });
    if (owningProject && !projectPage)
      ancestors.push({ kind: 'project', id: owningProject.id, title: owningProject.name });
    else if (!owningGoal && !peeking && selectedTask && !selectedTask.projectId)
      ancestors.push({ kind: 'project', id: 'unassigned', title: t('unassigned') });
    const parents: WorkAncestor[] = [];
    for (
      let parent = peeking ? undefined : parentItem;
      parent;
      parent = work.snapshot?.items?.find((row) => row.id === parent?.parentId)
    ) {
      parents.push({ kind: 'task', id: parent.id, title: parent.title });
    }
    ancestors.push(...parents.reverse());
    if (selectedItem && managedChat)
      ancestors.push({ kind: 'task', id: selectedItem.id, title: selectedItem.title });
  }
  const overview = !selected && !work.creating && !work.importing && !managing;
  function pageTitle() {
    if (work.views.draft) return work.views.draft.viewId ? t('editView') : t('newView');
    if (work.importing) return t('importSync');
    if (managedChat) return t('runConversation');
    if (selectedTask || selected) return title;
    if (work.creating) return t('newRunSession');
    if (attentionView) return t('needsYou');
    if (work.panel === 'running') return t('runningTasks');
    if (goalView) return work.goal?.title || commonText('goal');
    if (projectPage) return projectPage.name;
    if (resultsView) return t('results');
    if (work.itemId) return t('taskDetailPanel');
    if (work.selectedId) return t('runHistory');
    if (taskOverview) return collectionTitle;
    return overview ? t('runHistory') : filterLabel;
  }
  const paneTitle = activeView?.name || (peeking ? collectionTitle : pageTitle());
  const sessionListMenu = overview
    ? workActions.menuProps(t('runHistoryActions'), t('runHistory'), () => [
        ...(work.executorChoices.length
          ? [
              {
                label: t('newRunSession'),
                icon: 'add' as const,
                run: () => work.startNew(project?.id ?? ''),
              },
            ]
          : []),
        {
          label: work.views.pinned.includes('sessions')
            ? t('unpinSessions', { sessions: auxiliaryViewLabels().sessions })
            : t('pinSessions', { sessions: auxiliaryViewLabels().sessions }),
          icon: 'pin',
          run: () => work.views.togglePinnedView('sessions'),
        },
      ])
    : undefined;
  const showSessionToolbar =
    selected && !work.creating && !work.importing && (!managing || managedChat);
  const scopedProject =
    projectPage ||
    (taskOverview && work.projectId === unassignedProject.id ? unassignedProject : undefined);
  const collapsedProjectMenu =
    !sidebarOpen && scopedProject && workActions.projectMenuProps(scopedProject, true);
  const hasViewTools =
    !!endpoint &&
    hasSnapshot &&
    !work.views.draft &&
    !work.importing &&
    (collectionHeading || (goalView && !work.goalId) || resultsView || overview || attentionView);
  const sessionTools = overview && (
    <div className={styles.sessionViewTools} role="group" aria-label={t('runHistoryToolbar')}>
      <WorkFieldPicker
        filterButton
        active={work.filter !== 'all'}
        label={t('filterBySessionStatus')}
        options={sessionFilters().map(([value, label]) => ({ value, label }))}
        value={work.filter as ReturnType<typeof sessionFilters>[number][0]}
        onChange={(value) => {
          work.filter = value;
          work.changed();
        }}
      />
      {sessionListMenu && (
        <WorkIconButton
          icon="more"
          compact
          label={t('runHistoryActions')}
          {...sessionListMenu}
          onClick={sessionListMenu.onContextMenu}
        />
      )}
    </div>
  );
  const pageTools = (
    <div
      className={styles.contentToolbar}
      data-project-page={!!projectPage || undefined}
      role="group"
      aria-label={t('currentPageToolbar')}
      inert={compact && sidebarOpen}
    >
      {projectPage && (
        <SegmentedTabs
          className={styles.contentTabs}
          label={t('projectView')}
          options={projectTabs()}
          value={
            work.projectOverview
              ? 'overview'
              : work.panel === 'sessions'
                ? 'sessions'
                : resultsView
                  ? 'results'
                  : 'items'
          }
          onReselect={(view) => {
            if (view === 'items' && peeking) work.selectProject(projectPage.id);
          }}
          onChange={(view) => {
            if (view === 'items') work.selectProject(projectPage.id);
            else if (view === 'overview') work.openProject(projectPage.id);
            else work.openProjectPanel(view, projectPage.id);
          }}
        />
      )}
      <div className={styles.contentTools}>
        {hasViewTools && (
          <>
            {collectionHeading && (
              <WorkTaskViewsMenu
                views={work.views.saved}
                active={activeView?.id}
                newView={sidebarControls.addView}
                saveView={work.projectOverview ? undefined : () => work.views.start('current')}
                openView={(view) => navigateSidebar(() => work.views.open(view))}
                viewMenu={(view) => sidebarControls.savedViewMenu(view, false)}
              />
            )}
            {activeView && (
              <WorkIconButton
                icon="more"
                compact
                label={t('currentViewActions')}
                {...sidebarControls.savedViewMenu(activeView, false)}
                onClick={(event) =>
                  sidebarControls.savedViewMenu(activeView, false).onContextMenu(event)
                }
              />
            )}
            <div ref={setTaskToolbarHost} className={styles.taskToolbarHost} />
            {sessionTools}
          </>
        )}
        {collapsedProjectMenu && (
          <WorkIconButton
            icon="more"
            compact
            label={t('projectActions')}
            {...collapsedProjectMenu}
            onClick={collapsedProjectMenu.onContextMenu}
          />
        )}
        {!showSessionToolbar && <SessionMenu app={app} view={view} workActions={workActions} />}
      </div>
    </div>
  );
  return (
    <>
      <header className={styles.header} data-project-page={!!projectPage || undefined}>
        {(endpoint || work.canGoBack) && (
          <div className={styles.headerNav}>
            {endpoint && (
              <WorkIconButton
                ref={sidebarToggle}
                className={styles.sidebarToggle}
                icon="panel-left"
                label={sidebarOpen ? t('collapseWorkSidebar') : t('expandWorkSidebar')}
                aria-expanded={sidebarOpen}
                aria-controls="work-session-navigation"
                onClick={() => {
                  if (compact) {
                    if (sidebarOverlay) dismissSidebar();
                    else setSidebarOverlay(true);
                  } else {
                    work.sidebarCollapsed = !work.sidebarCollapsed;
                    work.changed();
                  }
                }}
              />
            )}
            {work.canGoBack && (
              <WorkIconButton
                icon="back"
                label={work.backToTask ? t('backToTaskDetails') : t('backToPreviousPage')}
                disabled={work.importing && work.importSaving}
                onClick={() => navigateSidebar(() => work.back())}
              />
            )}
            {endpoint && (
              <div className={styles.headerShortcuts}>
                {!sidebarOpen && mainWidth >= (projectPage ? 360 : 500) && (
                  <>
                    <WorkIconButton
                      icon="search"
                      label={t('search')}
                      aria-controls="work-session-navigation"
                      onClick={() => {
                        if (compact) setSidebarOverlay(true);
                        else {
                          work.sidebarCollapsed = false;
                          work.changed();
                        }
                        sidebarControls.openSearch();
                      }}
                    />
                    <WorkIconButton
                      icon="add"
                      label={t('newWork')}
                      aria-haspopup="dialog"
                      popoverTarget="work-create"
                    />
                  </>
                )}
              </div>
            )}
          </div>
        )}
        <div className={styles.breadcrumb}>
          {ancestors.length > 0 && (
            <nav
              className={styles.headerPath}
              aria-label={t('parentLocation')}
              data-long={ancestors.length > 2 || undefined}
            >
              <ol className={styles.pathInline}>
                {[ancestors[0], undefined, ...ancestors.slice(1).slice(-1)].map((entry) =>
                  entry ? (
                    <li className={styles.pathStep} key={entry.kind + entry.id}>
                      <button
                        className={styles.pathButton}
                        type="button"
                        title={entry.title}
                        onClick={() => navigateSidebar(() => work.openAncestor(entry))}
                      >
                        {entry.kind === 'goal' &&
                        entry.title === ancestors.at(-1)?.title &&
                        ancestors.length > 1 ? (
                          <WorkIcon
                            name="goal"
                            width="16"
                            height="16"
                            role="img"
                            aria-label={entry.title}
                            aria-hidden={false}
                          />
                        ) : (
                          entry.title
                        )}
                      </button>
                      <WorkIcon
                        className={styles.pathArrow}
                        name="chevron-right"
                        width="12"
                        height="12"
                      />
                    </li>
                  ) : (
                    <li className={styles.pathOverflow} key="overflow">
                      <WorkIconButton
                        icon="more"
                        compact
                        variant="secondary"
                        label={t('showParentLocation')}
                        popoverTarget="work-ancestor-menu"
                        aria-haspopup="dialog"
                      />
                      <WorkPopover
                        id="work-ancestor-menu"
                        className={`${styles.displayMenu} ${styles.ancestorMenu}`}
                        label={t('parentLocation')}
                        width={236}
                        initialFocus="button"
                        onClick={(event) => {
                          if ((event.target as Element).closest('button'))
                            event.currentTarget.hidePopover();
                        }}
                      >
                        <p>{t('parentLocation')}</p>
                        {ancestors.map((entry) => (
                          <button
                            type="button"
                            key={entry.kind + entry.id}
                            title={entry.title}
                            aria-label={entry.title}
                            onClick={() => navigateSidebar(() => work.openAncestor(entry))}
                          >
                            <WorkIcon
                              name={
                                entry.kind === 'goal'
                                  ? 'goal'
                                  : entry.kind === 'project'
                                    ? 'project'
                                    : 'task'
                              }
                              width="16"
                              height="16"
                            />
                            <span>{entry.title}</span>
                            <small aria-hidden="true">
                              {entry.kind === 'goal'
                                ? commonText('goal')
                                : entry.kind === 'project'
                                  ? t('project')
                                  : commonText('task')}
                            </small>
                          </button>
                        ))}
                      </WorkPopover>
                      <WorkIcon
                        className={styles.pathArrow}
                        name="chevron-right"
                        width="12"
                        height="12"
                      />
                    </li>
                  ),
                )}
              </ol>
            </nav>
          )}
          {!work.importing && headingExecutor !== undefined && (
            <WorkExecutorMark executor={headingExecutor} />
          )}
          <h1
            id="view-title"
            ref={headingRef}
            tabIndex={-1}
            aria-current={ancestors.length ? 'page' : undefined}
            title={endpoint ? paneTitle : undefined}
          >
            {endpoint ? paneTitle : t('work')}
          </h1>
        </div>
        {endpoint &&
          !projectPage &&
          (mainWidth >= 360 ? (
            pageTools
          ) : (
            <div className={styles.compactTools}>
              <WorkIconButton
                icon="display"
                label={t('pageTools')}
                aria-haspopup="dialog"
                popoverTarget="work-page-tools"
              />
              <WorkPopover
                id="work-page-tools"
                label={t('pageTools')}
                align="end"
                width={246}
                initialFocus="button:enabled"
              >
                {pageTools}
              </WorkPopover>
            </div>
          ))}
        <div className={styles.headerActions}>
          {projectPage && (
            <WorkIconButton
              icon="add"
              label={t('projectCreateTask')}
              aria-haspopup="dialog"
              popoverTarget="work-project-create"
            />
          )}
          {fullTask && previewOrigin && (
            <WorkIconButton
              icon="panel-left"
              compact
              label={t('backToTaskPreview')}
              onClick={collapsePeek}
            />
          )}
          {endpoint && (
            <WorkIconButton
              icon="more"
              label={t('moreWorkActions')}
              aria-haspopup="dialog"
              aria-expanded={workActionsOpen}
              popoverTarget="work-actions"
            />
          )}
          <SplitChatToggle
            expanded={app.chatSplitVisible}
            onToggle={() => {
              app.toggleChatSplit();
              work.chatSplitPreference = app.chatSplitOpen;
            }}
            icon="rail-chat"
          />
          <WorkIconButton icon="close" label={t('closeWork')} onClick={app.closePlace} />
        </div>
      </header>
      {projectPage && (
        <WorkCreateMenu
          key={projectPage.id}
          mode="project"
          app={app}
          project={projectPage}
          delegate={workActions.delegate}
          navigate={navigateSidebar}
        />
      )}
      {projectPage && pageTools}
      {endpoint && (
        <WorkPopover
          id="work-actions"
          className={styles.displayMenu}
          label={t('moreWorkActions')}
          align="end"
          initialFocus="button:enabled"
          onOpenChange={setWorkActionsOpen}
          onClick={(event) => {
            if ((event.target as Element).closest('button:enabled'))
              event.currentTarget.hidePopover();
          }}
        >
          {goalView && !work.goalId && (
            <button type="button" onClick={planNewGoal}>
              <WorkIcon name="conversation" width="16" height="16" />
              {t('askBeingToCreateAGoal')}
            </button>
          )}
          <button
            type="button"
            onClick={() => navigateSidebar(() => work.openProjectPanel('sessions'))}
          >
            <WorkIcon name="time" width="16" height="16" />
            {t('runHistory')}
          </button>
          <button
            type="button"
            disabled={work.importLoading || work.importSaving}
            onClick={() => navigateSidebar(() => void work.openImports())}
          >
            <WorkIcon name="download" width="16" height="16" />
            {t('importSync')}
          </button>
          <button type="button" onClick={() => navigateSidebar(() => app.openWorkAgentSettings())}>
            <WorkIcon name="settings" width="16" height="16" />
            {t('executorConnections')}
          </button>
        </WorkPopover>
      )}
    </>
  );
}
