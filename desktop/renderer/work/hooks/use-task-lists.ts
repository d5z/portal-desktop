import { t } from '../../locales/work';
import type { WorkProject } from '../../../shared/work/types';
import { matchTaskView, queuedTaskRows, runningTaskRows, taskProjectId } from '../models/task-view';
import { useMemo } from 'react';
import type { WorkItem } from '../../../shared/work/domain';
import { workTaskList } from '../../../shared/work/view';
import { projectSessions } from '../models/session-history';
import type { WorkModel } from '../models/work';

export const unassignedProject: WorkProject = {
  id: 'unassigned',
  get name() {
    return t('unassigned');
  },
  directory: '',
  createdAt: 0,
};
function groupProjectTasks(projects: WorkProject[], items: WorkItem[]) {
  const groups = new Map<string, WorkItem[]>();
  for (const item of items) {
    const id = item.projectId || unassignedProject.id;
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return projects.map((project) => {
    const tasks = groups.get(project.id) ?? [];
    return { ...project, items: tasks, total: tasks.length };
  });
}

export function useTaskLists(work: WorkModel) {
  const goalDetails = work.panel === 'goals' && !work.importing ? work.goal : undefined;
  const allThreads = work.threads;
  const projectEntries = useMemo(
    () => workTaskList(work.snapshot, allThreads, 'project'),
    [work.snapshot, allThreads],
  );
  const listedTasks = useMemo(
    () => projectEntries.filter((row) => !row.id.startsWith('agent_')),
    [projectEntries],
  );
  const taskScope = work.views.scopeId;
  const taskView = work.views.current;
  const scopedTasks = useMemo(
    () =>
      taskScope ? projectEntries.filter((row) => taskProjectId(row) === taskScope) : listedTasks,
    [listedTasks, projectEntries, taskScope],
  );
  const savedTaskSettings = work.views.savedSettings;
  const matchingTasks = useMemo(() => {
    const now = new Date();
    const inView = savedTaskSettings
      ? matchTaskView(scopedTasks, savedTaskSettings, work.projects, now)
      : scopedTasks;
    return matchTaskView(inView, taskView, work.projects, now);
  }, [scopedTasks, taskView, savedTaskSettings, work.projects]);
  const rowRuns = useMemo(() => {
    const runs = new Map(work.snapshot?.tasks.map((task) => [task.id, task]));
    for (const thread of allThreads) runs.set(thread.id, thread.tasks.at(-1)!);
    return runs;
  }, [work.snapshot?.tasks, allThreads]);
  const { runningTasks, queuedTasks } = useMemo(() => {
    // A local submission placeholder is not an executor queue receipt.
    const confirmed = allThreads.filter((thread) => thread.tasks.at(-1) !== work.runs.pendingTask);
    const items = workTaskList(work.snapshot, confirmed, 'running');
    return {
      runningTasks: runningTaskRows(items, rowRuns),
      queuedTasks: queuedTaskRows(items, rowRuns),
    };
  }, [work.snapshot, allThreads, rowRuns, work.runs.pendingTask]);
  const scopedSessionItem = work.snapshot?.items?.find((item) => item.id === work.sessionItemScope);
  const threads = useMemo(
    () =>
      allThreads.filter((thread) =>
        scopedSessionItem
          ? scopedSessionItem.runIds.includes(thread.id)
          : !work.projectId ||
            (work.projectId === 'unassigned'
              ? !thread.tasks[0].projectId
              : thread.tasks[0].projectId === work.projectId),
      ),
    [allThreads, work.projectId, scopedSessionItem],
  );
  const unassignedName = unassignedProject.name;
  const projectGroups = useMemo(() => {
    const groups = projectSessions(allThreads, projectEntries);
    return [{ ...unassignedProject, name: unassignedName }, ...work.projects].map((project) => ({
      ...project,
      sessions: groups.get(project.id) ?? [],
    }));
  }, [unassignedName, work.projects, projectEntries, allThreads]);
  const goalProjects = useMemo(
    () => (goalDetails ? groupProjectTasks(work.projects, work.snapshot?.items || []) : []),
    [goalDetails, work.projects, work.snapshot?.items],
  );
  return {
    projectEntries,
    scopedTasks,
    matchingTasks,
    runningTasks,
    queuedTasks,
    rowRuns,
    threads,
    projectGroups,
    goalProjects,
  };
}
