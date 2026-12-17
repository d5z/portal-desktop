import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import type { WorkProject } from '../../../shared/work/types';
import {
  workGoalProgress,
  workGoalTasks,
  type WorkGoal,
  type WorkItem,
} from '../../../shared/work/domain';

export const goalStateLabel = localized((): Record<WorkGoal['status'], string> => ({
  active: t('incomplete'),
  done: commonText('completed'),
}));

type GoalTask = Pick<WorkItem, 'id' | 'parentId' | 'stage' | 'projectId' | 'goalIds'>;

// Parent links affect visibility only. Never persist inherited links or count a child twice.
export function attentionGoals(
  items: readonly GoalTask[],
  projects: readonly { id: string; goalId?: string }[],
) {
  const parents = new Map(items.map((item) => [item.id, item]));
  const byProject = new Map(projects.map((project) => [project.id, project.goalId]));
  return (item: GoalTask) => {
    const goals = new Set(item.goalIds);
    const projectGoal = byProject.get(item.projectId);
    if (projectGoal) goals.add(projectGoal);
    for (let parent = parents.get(item.parentId); parent; parent = parents.get(parent.parentId)) {
      for (const id of parent.goalIds ?? []) goals.add(id);
    }
    return goals;
  };
}

export function goalWork<T extends GoalTask>(
  goalId: string,
  projects: readonly Pick<WorkProject, 'id' | 'goalId'>[],
  items: readonly T[],
) {
  const projectIds = new Set(
    projects.filter((project) => project.goalId === goalId).map((project) => project.id),
  );
  const tasks = workGoalTasks(items, goalId, projects);
  const directTasks = tasks.filter((item) => !projectIds.has(item.projectId));
  return {
    projectCount: projectIds.size,
    tasks,
    directTasks,
    progress: workGoalProgress(items, goalId, projects),
  };
}
