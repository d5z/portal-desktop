import { WorkCreateMenu } from './components/create-menu';
import { WorkSessionList } from './sessions/session-list';
import { useWorkActions } from './components/actions';
import { useSidebarLayout, useWorkSidebar } from './components/sidebar';
import { t } from '../locales/work';
import { t as commonText } from '../shared/locales/common';
import { EmptyResults } from '../shared/components/empty-results';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppModel } from '../app/models/app';
import {
  workStages,
  type WorkGoal,
  type WorkItem,
  type WorkResult,
  type WorkStage,
} from '../../shared/work/domain';
import { beingTaskActions } from '../../shared/work/view';
import type { SessionRunTarget } from './models/work';
import { useModel } from '../shared/hooks/use-model';
import { WorkIcon } from '../shared/icons/work-icon';
import { Dialog } from '../shared/components/dialog';
import { workDraftLink, type PlaceTarget } from '../shared/lib/navigation';
import type { ComposerHandle } from '../shared/components/rich-composer';
import { WorkImports } from './projects/imports';
import { WorkTaskPanel } from './tasks/task-panel';
import { useWorkAttention, WorkAttention } from './components/attention';
import { WorkGoalDetail } from './goals/goals';
import { WorkGoalEditor } from './goals/goal-editor';
import { WorkGoalList } from './goals/goal-list';
import { WarmTooltipGroup } from '../shared/components/react-bits/WarmTooltip';
import {
  shellTooltipAppearance,
  WarmTooltipAnchors,
} from '../shared/components/warm-tooltip-anchors';
import { WorkButton } from './components/controls';
import { readableWorkTheme } from './components/theme';
import { WorkProjectEditor } from './projects/project-editor';
import { WorkProjectOverview } from './projects/project-overview';
import { WorkConversation } from './sessions/conversation';
import { ProjectRunSettings } from './projects/automation';
import { WorkResultsPanel } from './components/results';
import { revealLocalFile } from '../shared/services/local-file-reveal';
import styles from './work.module.scss';
import { useTaskLists } from './hooks/use-task-lists';
import { useWorkView } from './hooks/use-work-view';
import { useWorkScroll } from './hooks/use-work-scroll';
import { useWorkContext } from './hooks/use-work-context';
import { WorkPageHeader } from './components/page-header';
import { SessionMenu } from './sessions/session-menu';

export function Work({ app }: { app: AppModel }) {
  const work = useModel(app.work);
  const endpoint = app.snapshot?.settings.endpoint || '';
  const palette = app.desktopPalette;
  const workTheme = useMemo(() => readableWorkTheme(palette), [palette]);
  const openPlace = useCallback(
    ({ view, id, resultId }: PlaceTarget) => {
      if (view === 'work') app.openWork(id, false, resultId);
      else app.navigate(view, id);
    },
    [app],
  );
  const navigation = useSidebarLayout(work);
  const { rootRef, compact, sidebarOpen, setSidebarOverlay, dismissSidebar, navigateSidebar } =
    navigation;
  const [projectSettings, setProjectSettings] = useState<{
    projectId: string;
    endpoint: string;
  }>();
  const settingsProject =
    projectSettings?.endpoint === endpoint &&
    work.projects.find((row) => row.id === projectSettings.projectId);
  const openProjectSettings = (projectId: string) => setProjectSettings({ projectId, endpoint });
  const [taskToolbarHost, setTaskToolbarHost] = useState<HTMLDivElement | null>(null);
  const [stopConfirm, setStopConfirm] = useState<{
    endpoint: string;
    target: SessionRunTarget;
    title: string;
  }>();
  const [projectEditor, setProjectEditor] = useState<{
    endpoint: string;
    goalId?: string;
    directoryRequired?: boolean;
  }>();
  const {
    projectEntries,
    scopedTasks,
    matchingTasks,
    runningTasks,
    queuedTasks,
    rowRuns,
    threads,
    projectGroups,
    goalProjects,
  } = useTaskLists(work);
  const view = useWorkView(work, endpoint, projectEntries, navigation);
  const {
    selected,
    selectedItem,
    sessionTask,
    managing,
    goalView,
    goalDetails,
    resultsView,
    attentionView,
    hasStructuredPlan,
    managedChat,
    project,
    latest,
    title,
    taskOverview,
    peeking,
    previewTask,
    openSidebarTask,
    collectionHeading,
    projectPage,
    conversationItem,
    clearPeek,
    closePeek,
    expandPeek,
  } = view;
  const attentionQueue = useWorkAttention(work, app.api);
  const attentionCount = attentionQueue.groups?.all.length ?? 0;
  const attentionById = useMemo(
    () => new Map(attentionQueue.groups?.all.map((item) => [item.id, item])),
    [attentionQueue.groups?.all],
  );
  const openProjectEditor = (goalId?: string) => setProjectEditor({ endpoint, goalId });
  useEffect(() => {
    work.configure(endpoint);
    setProjectEditor(undefined);
    setProjectSettings(undefined);
    setStopConfirm(undefined);
    void work.refresh({ revalidateNative: true });
    return work.watch(app.api);
  }, [work, app.api, endpoint]);
  const navigationError =
    work.snapshot && !work.loading && work.selectedId && !selected ? t('sessionMissing') : '';
  const workError = work.error || work.syncError || navigationError;
  const hasSnapshot = !!work.snapshot;
  const awaitingFirstRead = !!endpoint && !hasSnapshot && !workError && !attentionQueue.offline;
  const composerRef = useRef<ComposerHandle>(null);
  const workActions = useWorkActions(app, navigation, {
    focusComposer: () => composerRef.current?.focus(),
    collectionHeading,
    peeking,
    rowRuns,
    clearPeek,
    openProjectSettings,
  });

  const sidebarControls = useWorkSidebar(app, navigation, workActions, {
    projectGroups,
    attentionCount,
    runningCount: runningTasks.length,
    queuedCount: queuedTasks.length,
    collectionHeading,
    openSidebarTask,
    openProjectEditor,
  });

  const scroll = useWorkScroll(work, peeking);
  const sceneId = app.snapshot?.chatScene?.scene_id || '';
  useWorkContext(app, view, {
    taskCount:
      work.panel === 'running' ? runningTasks.length + queuedTasks.length : matchingTasks.length,
    threadCount: threads.length,
    attentionCount: attentionQueue.groups?.all.length,
    failed: !!(workError || attentionQueue.offline),
    loading: awaitingFirstRead,
  });
  const planNewGoal = () => void app.run(() => app.draftWorkMessage(t('goalDraft')));
  const canOpenSource = (scene: string) =>
    app.snapshot?.settings.endpoint === endpoint && app.hasChatSession(scene);
  const openSource = (scene: string, seq?: number) => {
    if (canOpenSource(scene)) void app.run(() => app.changeChatSession('select', scene, seq));
  };
  const planWithBeing = (target: WorkItem | WorkGoal) => {
    const reference = workDraftLink(target.title, target.id, { kind: 'plan' });
    return app.run(() =>
      app.draftWorkMessage(
        target.id.startsWith('work_')
          ? t('taskPlanDraft', { reference })
          : t('executionPlanDraft', { reference }),
      ),
    );
  };
  const discussGoal = (goal: WorkGoal, stage?: WorkStage) =>
    app
      .draftWorkMessage(
        t('discussGoalDraft', {
          goal: workDraftLink(goal.title, goal.id),
          topic: stage ? t('goalStageDraft', { value: workStages[stage] }) : t('goalProgressDraft'),
        }),
      )
      .catch(app.toastError);
  const sendResult = (result: WorkResult, title: string) =>
    app.draftWorkMessage(
      t('discussResultDraft', {
        task: workDraftLink(title, result.taskId, { kind: 'result', value: result.id }),
        result: result.deliveryVersion
          ? t('deliveryVersionDraft', { deliveryVersion: result.deliveryVersion })
          : t('resultDraft'),
      }),
      result.sceneId,
    );
  const sessionChat = (selected || work.creating) && (
    <WorkConversation
      app={app}
      endpoint={endpoint}
      sceneId={sceneId}
      composerRef={composerRef}
      conversationItem={conversationItem}
      managedChat={managedChat}
      hasStructuredPlan={hasStructuredPlan}
      openPlace={openPlace}
      newProject={() => setProjectEditor({ endpoint, directoryRequired: true })}
      confirmStop={(target) => setStopConfirm({ endpoint, target, title })}
      renderMenu={(refreshSession) => (
        <SessionMenu
          app={app}
          view={view}
          workActions={workActions}
          refreshSession={refreshSession}
        />
      )}
    />
  );
  const attention = (
    <WorkAttention
      key={work.endpoint}
      work={work}
      queue={attentionQueue}
      host={taskToolbarHost}
      discussItem={(item, kind) =>
        void app.run(() =>
          app.draftWorkMessage(
            beingTaskActions()[kind].draft(
              workDraftLink(
                item.title,
                item.id,
                kind === 'blocked' && item.reason
                  ? undefined
                  : { kind: 'stage', value: item.stage },
              ),
              kind === 'blocked' ? item.reason : undefined,
            ),
            item.sourceSceneId,
          ),
        )
      }
      discuss={(prompt) => void app.run(() => app.draftWorkMessage('/work ' + prompt))}
    />
  );
  const main = (
    <div className={styles.workMain}>
      <WorkPageHeader
        app={app}
        view={view}
        navigation={navigation}
        sidebarControls={sidebarControls}
        workActions={workActions}
        setTaskToolbarHost={setTaskToolbarHost}
        planNewGoal={planNewGoal}
      />
      {!work.views.draft && work.views.error && (
        <div className={styles.workReadError} role="alert">
          <WorkIcon name="error" width="14" height="14" />
          <span>{work.views.error}</span>
        </div>
      )}
      {!attentionView && (workError || attentionQueue.offline) && (
        <div
          className={styles.workReadError}
          data-stale={hasSnapshot || undefined}
          role={attentionQueue.offline ? 'status' : 'alert'}
        >
          <WorkIcon name={attentionQueue.offline ? 'info' : 'error'} width="14" height="14" />
          <span>
            {attentionQueue.offline
              ? work.snapshot
                ? t('offlineCached')
                : t('offlineUnableToLoadWork')
              : workError}
          </span>
          {!attentionQueue.offline && (
            <WorkButton
              onClick={() => {
                work.error = '';
                void work.refresh({ revalidateNative: true });
              }}
            >
              {commonText('retry')}
            </WorkButton>
          )}
        </div>
      )}
      {!endpoint ? (
        <EmptyResults
          quiet
          title={t('connectABeingToGetStarted')}
          action={{ label: t('goToChat'), onClick: app.closePlace }}
        />
      ) : (
        <section
          {...scroll}
          className={styles.detail}
          aria-label={t('workChat')}
          inert={compact && sidebarOpen}
        >
          {attentionView ? (
            <div className={styles.itemsPanel} data-attention-panel>
              {attention}
            </div>
          ) : awaitingFirstRead ? (
            <div className={styles.workLoading} role="status">
              <span className={styles.srOnly}>
                {goalView ? t('loadingGoals') : t('loadingWork')}
              </span>
              <div aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            </div>
          ) : !hasSnapshot && !work.importing ? null : goalView ? (
            goalDetails ? (
              <WorkGoalDetail
                key={goalDetails.id}
                goal={goalDetails}
                sceneId={sceneId}
                canOpenSource={canOpenSource}
                openSource={openSource}
                work={work}
                projects={goalProjects}
                goalMenu={workActions.goalMenuProps(goalDetails)}
                addProject={openProjectEditor}
                discuss={(goal, stage) => void discussGoal(goal, stage)}
                plan={planWithBeing}
                delegate={(project) => void workActions.delegate(project)}
                onPlace={openPlace}
                openArtifact={(url) => void app.api.openBrowser(url).catch(app.toastError)}
                projectMenu={(value, actions) =>
                  workActions.projectMenuProps(value, false, actions)
                }
                taskMenu={workActions.taskMenuProps}
                toastError={app.toastError}
                rowRuns={rowRuns}
                attentionById={attentionById}
              />
            ) : work.goalId ? (
              <div className={styles.empty}>
                <p role="alert">{t('goalNotFound')}</p>
              </div>
            ) : (
              <WorkGoalList
                beingName={app.beingNameForCopy}
                key={endpoint}
                work={work}
                planWithBeing={planNewGoal}
                host={taskToolbarHost}
                menu={workActions.goalMenuProps}
              />
            )
          ) : resultsView && !work.importing ? (
            <WorkResultsPanel
              key={projectPage?.id || 'all'}
              work={work}
              scopeProjectId={projectPage?.id}
              host={taskToolbarHost}
              searchResult={projectPage ? undefined : sidebarControls.searchResult}
              clearSearchResult={sidebarControls.clearSearchResult}
              openPlace={openPlace}
              openArtifact={(url) => void app.api.openBrowser(url).catch(app.toastError)}
              sendResult={sendResult}
              menu={workActions.menuProps}
              reportError={app.toastError}
              reveal={(path) =>
                void app.run(async () => {
                  const error = await revealLocalFile(app.api, path);
                  if (error) throw new Error(error);
                })
              }
            />
          ) : taskOverview && work.projectOverview && project ? (
            <WorkProjectOverview
              key={project.id}
              project={project}
              work={work}
              sceneId={sceneId}
              rowRuns={rowRuns}
              attentionById={attentionById}
              copyDirectory={() => workActions.copy(project.directory, t('projectPath'))}
              attachDirectory={() => workActions.attachProjectDirectory(project.id)}
              openSettings={() => openProjectSettings(project.id)}
              showTasks={() => work.selectProject(project.id)}
              showResults={() => work.openProjectPanel('results', project.id)}
              showResult={(id, resultId) => work.select(id, resultId)}
              taskMenu={workActions.taskMenuProps}
              toastError={app.toastError}
            />
          ) : managing ? (
            <>
              {managedChat && sessionChat}
              <WorkTaskPanel
                canOpenSource={canOpenSource}
                openSource={openSource}
                key={work.endpoint}
                work={work}
                scopedTasks={scopedTasks}
                matchingTasks={matchingTasks}
                runningTasks={runningTasks}
                queuedTasks={queuedTasks}
                sceneId={sceneId}
                copyDirectory={(directory) => workActions.copy(directory, t('folderPath'))}
                viewingConversation={managedChat}
                sessionTask={sessionTask}
                beingAction={
                  selectedItem && {
                    label: beingTaskActions()[selectedItem.stage].label,
                    open: () => workActions.discussItem(selectedItem),
                  }
                }
                plan={planWithBeing}
                taskMenuProps={(row, actions) =>
                  row.id.startsWith('work_')
                    ? workActions.taskMenuProps(row, actions)
                    : workActions.sessionMenuProps(row.id, row.title)
                }
                editProperty={workActions.editTaskProperty}
                attachProjectDirectory={workActions.attachProjectDirectory}
                toolbarHost={taskToolbarHost}
                peek={peeking}
                onPeek={previewTask}
                expandPeek={expandPeek}
                closePeek={closePeek}
                inspector={
                  project && !work.views.active && !work.views.draft
                    ? {
                        open: workActions.inspectorOpen,
                        toggle: () =>
                          workActions.setProjectInspector({
                            projectId: project.id,
                            open: !workActions.inspectorOpen,
                          }),
                      }
                    : undefined
                }
                rowRuns={rowRuns}
                attentionById={attentionById}
                reportError={app.toastError}
                draftRework={(threadId, message) => {
                  work.runs.appendReworkDraft(threadId, message);
                  work.select(threadId);
                  requestAnimationFrame(() => composerRef.current?.focus());
                }}
                onPlace={openPlace}
                openArtifact={(url) => void app.api.openBrowser(url).catch(app.toastError)}
              />
            </>
          ) : work.importing ? (
            work.importCatalog ? (
              <WorkImports
                key={work.endpoint}
                work={work}
                catalog={work.importCatalog}
                query={sidebarControls.query}
                clearQuery={sidebarControls.clearSearch}
                onSynced={app.toast}
              />
            ) : (
              <div className={styles.empty}>
                <h2>{work.importLoading ? t('loadingSyncList') : t('couldNotLoadSyncList')}</h2>
                {work.importError && <p role="alert">{work.importError}</p>}
                <button
                  onClick={() => navigateSidebar(() => void work.openImports())}
                  disabled={work.importLoading}
                >
                  {commonText('retry')}
                </button>
              </div>
            )
          ) : !work.creating && (!selected || !latest) ? (
            <WorkSessionList
              work={work}
              threads={threads}
              projectPage={!!projectPage}
              unavailable={!!workError || attentionQueue.offline}
              sessionMenuProps={workActions.sessionMenuProps}
            />
          ) : (
            sessionChat
          )}
        </section>
      )}
    </div>
  );
  return (
    <WarmTooltipGroup delay={450} closeDuration={80} travel={0} tooltipClassName={styles.tooltip}>
      <div
        className={styles.work}
        style={workTheme}
        ref={rootRef}
        data-things-surface=""
        data-work-popover-boundary=""
        data-warm-tooltip-scope=""
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            compact &&
            sidebarOpen &&
            !event.defaultPrevented &&
            !(event.target as Element).closest('dialog[open]') &&
            !event.currentTarget.querySelector(':popover-open, [data-reordering]')
          ) {
            event.preventDefault();
            dismissSidebar();
          }
        }}
      >
        <div className={styles.columns} data-compact={compact}>
          {sidebarControls.sidebar}
          {endpoint && compact && (
            <button
              className={styles.sidebarBackdrop}
              hidden={!sidebarOpen}
              tabIndex={-1}
              aria-hidden="true"
              onClick={dismissSidebar}
            />
          )}
          {main}
        </div>
        {work.goalEditor && (
          <WorkGoalEditor key={endpoint + work.goalEditor.id} work={work} sceneId={sceneId} />
        )}
        {endpoint && (
          <WorkCreateMenu
            key={'create:' + endpoint}
            mode="all"
            app={app}
            project={view.contextProject}
            goalId={goalView ? work.goalId : ''}
            newProject={openProjectEditor}
            navigate={navigateSidebar}
          />
        )}
        {sidebarControls.viewDialogs}
        {stopConfirm?.endpoint === endpoint && (
          <Dialog open onClose={() => setStopConfirm(undefined)} aria-labelledby="work-stop-title">
            <div className="dialog-form">
              <header className="dialog-heading">
                <h2 id="work-stop-title">{t('stopRunConfirm')}</h2>
              </header>
              <div className="dialog-body">
                <p>{stopConfirm.title}</p>
                <p>
                  {t('currentTurnValue', {
                    value: stopConfirm.target.turnId || stopConfirm.target.taskId,
                  })}
                </p>
              </div>
              <footer className="dialog-footer">
                <WorkButton variant="secondary" onClick={() => setStopConfirm(undefined)}>
                  {t('keepRunning')}
                </WorkButton>
                <WorkButton
                  variant="primary"
                  onClick={() => {
                    setStopConfirm(undefined);
                    void work.stopSessionRun(stopConfirm.target, sceneId).catch(app.toastError);
                  }}
                >
                  {t('confirmStop')}
                </WorkButton>
              </footer>
            </div>
          </Dialog>
        )}
        {projectEditor?.endpoint === endpoint && (
          <WorkProjectEditor
            directoryRequired={projectEditor.directoryRequired}
            choose={() => app.api.choose('project')}
            create={async (input) => {
              await work.createProject(input, projectEditor.goalId);
              if (projectEditor.endpoint === work.endpoint) setSidebarOverlay(false);
            }}
            close={() =>
              setProjectEditor((current) => (current === projectEditor ? undefined : current))
            }
          />
        )}
        {settingsProject && (
          <ProjectRunSettings
            key={endpoint + settingsProject.id}
            work={work}
            project={settingsProject}
            close={() => setProjectSettings(undefined)}
            notify={app.toast}
            reportError={app.toastError}
          />
        )}
        {workActions.dialogs}
        <WarmTooltipAnchors
          rootRef={rootRef}
          appearance={{ ...shellTooltipAppearance, gap: 6, radius: 8, font: 12, px: 8, py: 5 }}
          getSide={(trigger) =>
            trigger.getBoundingClientRect().top < document.documentElement.clientHeight / 2
              ? 'bottom'
              : 'top'
          }
        />
      </div>
    </WarmTooltipGroup>
  );
}
