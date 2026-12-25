import type { AppModel } from '../../app/models/app';
import { workPageScope } from '../../../shared/work/prompts';
import { goalWork } from '../models/goal-view';
import { useEffect } from 'react';
import { isWorkProjectId } from '../../shared/lib/navigation';
import type { WorkView } from './use-work-view';

export function useWorkContext(
  app: AppModel,
  view: WorkView,
  {
    taskCount,
    threadCount,
    attentionCount,
    failed,
    loading,
  }: {
    taskCount: number;
    threadCount: number;
    attentionCount?: number;
    failed: boolean;
    loading: boolean;
  },
) {
  const work = app.work;
  const {
    goalContext,
    goalView,
    contextProject,
    selectedItem,
    taskOverview,
    goalDetails,
    attentionView,
    selectedTask,
    project,
    selected,
  } = view;
  const workScope = workPageScope(
    goalContext,
    goalView ? undefined : contextProject,
    work.itemId,
    selectedItem,
  );
  const contextCount = !work.snapshot
    ? undefined
    : taskOverview || work.panel === 'running'
      ? taskCount
      : goalView
        ? goalDetails
          ? goalWork(goalDetails.id, work.projects, work.snapshot?.items || []).progress.total
          : work.goals.length
        : attentionView
          ? attentionCount
          : threadCount;
  useEffect(() => {
    if (app.view === 'work')
      app.workspace.scenes.update({
        status: failed ? 'error' : loading ? 'loading' : 'ready',
        scope: workScope,
        count: contextCount,
      });
  }, [app, app.view, workScope, contextCount, failed, loading]);
  const visibleWorkId =
    !work.importing &&
    (selectedTask?.id || (goalView ? work.goal?.id : taskOverview ? project?.id : selected?.id));
  useEffect(() => {
    if (
      !visibleWorkId ||
      app.view !== 'work' ||
      !app.chatSplitVisible ||
      !app.chatSource ||
      app.chatLoading
    )
      return;
    const revision = new URL(app.chatSource).searchParams.get('revision');
    const type = 'beings:work-view';
    app.post({
      type,
      revision,
      href: `beings://work/${visibleWorkId}#${isWorkProjectId(visibleWorkId) ? 'project' : 'read'}`,
    });
    return () => app.post({ type, revision, href: '' });
  }, [app, app.view, app.chatSplitVisible, app.chatSource, app.chatLoading, visibleWorkId]);
}
