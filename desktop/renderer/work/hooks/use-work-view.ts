import { t } from '../../locales/work';
import { useState, useEffect } from 'react';
import type { WorkItem } from '../../../shared/work/domain';
import type { useSidebarLayout } from '../components/sidebar';
import type { WorkModel } from '../models/work';

export function useWorkView(
  work: WorkModel,
  endpoint: string,
  projectEntries: WorkItem[],
  navigation: ReturnType<typeof useSidebarLayout>,
) {
  const { navigateSidebar, headingRef } = navigation;
  const [taskPeek, setTaskPeek] = useState<{
    endpoint: string;
    projectId: string;
    itemId: string;
    expanded?: boolean;
  }>();
  const selected = work.selected;
  const selectedItem = work.item;
  const sessionTask =
    !selectedItem && work.itemId ? projectEntries.find((row) => row.id === work.itemId) : undefined;
  const selectedTask = selectedItem || sessionTask;
  const selectedProjectId = selectedTask
    ? selectedTask.projectId || 'unassigned'
    : selected
      ? selected.tasks[0].projectId || 'unassigned'
      : '';
  const managing = work.panel !== 'sessions' && !work.importing;
  const goalView = work.panel === 'goals' && !work.importing;
  const goalDetails = goalView ? work.goal : undefined;
  const resultsView = work.panel === 'results';
  const attentionView = work.panel === 'attention' && !work.importing;
  const goalContext = goalView
    ? work.goal
    : resultsView || attentionView || work.importing
      ? undefined
      : work.goalForProject(
          work.creating ? work.newProjectId : selectedProjectId || work.projectId,
        );
  const hasStructuredPlan = !!(
    goalContext ||
    selectedItem?.goal ||
    selectedItem?.specification ||
    selectedItem?.acceptanceCriteria?.length
  );
  const managedChat = managing && !!selectedItem && !!selected;
  const project = work.project;
  const latest = selected?.tasks.at(-1);
  const title =
    selectedTask?.title || selected?.tasks[0].brief?.split('\n')[0] || t('subagentWork');
  const parentProject = work.projects.find(
    (row) => row.id === (work.creating ? work.newProjectId : selectedProjectId),
  );
  const contextProject =
    parentProject || (!selectedProjectId && !work.creating ? project : undefined);
  const taskOverview = work.panel === 'items' && !work.importing && !work.itemId;
  const previewOrigin =
    !!selectedTask &&
    !work.selectedId &&
    !work.importing &&
    work.panel === 'items' &&
    taskPeek?.itemId === selectedTask.id &&
    taskPeek.endpoint === endpoint &&
    taskPeek.projectId === work.projectId;
  const peeking = previewOrigin && !taskPeek?.expanded;
  const fullTask =
    work.panel === 'items' && !peeking && !work.selectedId ? selectedTask : undefined;
  const previewTask = (itemId: string, remember = !peeking) => {
    if (work.views.deferNavigation(() => previewTask(itemId, remember))) return;
    setTaskPeek({ endpoint, projectId: work.projectId, itemId });
    work.openTask(itemId, remember);
  };
  const openSidebarTask = (item: WorkItem) =>
    navigateSidebar(() => {
      if (work.panel === 'items' && !work.importing && !work.selectedId) previewTask(item.id);
      else {
        setTaskPeek(undefined);
        work.openTask(item.id);
      }
    });
  useEffect(() => {
    if (
      taskPeek &&
      (taskPeek.endpoint !== endpoint ||
        (taskPeek.itemId !== work.itemId && taskPeek.itemId !== selected?.id))
    )
      setTaskPeek(undefined);
  }, [taskPeek, endpoint, work.itemId, selected?.id]);
  const collectionHeading = taskOverview || peeking;
  const projectPage =
    project &&
    !work.views.active &&
    !work.views.draft &&
    !work.importing &&
    !work.creating &&
    !work.selectedId &&
    !work.sessionItemScope &&
    (collectionHeading || resultsView || work.panel === 'sessions')
      ? project
      : undefined;
  const linkedItem =
    !selectedItem && selected
      ? work.snapshot?.items?.find((item) => item.runIds.includes(selected.id))
      : undefined;
  const conversationItem = selectedItem || linkedItem;
  const clearPeek = () => setTaskPeek(undefined);
  const closePeek = () => {
    clearPeek();
    work.back();
  };
  const expandPeek = () => {
    setTaskPeek((previous) => previous && { ...previous, expanded: true });
    requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
  };
  const collapsePeek = () =>
    setTaskPeek((previous) => previous && { ...previous, expanded: false });
  return {
    selected,
    selectedItem,
    sessionTask,
    selectedTask,
    managing,
    goalView,
    goalDetails,
    resultsView,
    attentionView,
    goalContext,
    hasStructuredPlan,
    managedChat,
    project,
    latest,
    title,
    parentProject,
    contextProject,
    taskOverview,
    previewOrigin,
    peeking,
    fullTask,
    previewTask,
    openSidebarTask,
    collectionHeading,
    projectPage,
    conversationItem,
    clearPeek,
    closePeek,
    expandPeek,
    collapsePeek,
  };
}
export type WorkView = ReturnType<typeof useWorkView>;
