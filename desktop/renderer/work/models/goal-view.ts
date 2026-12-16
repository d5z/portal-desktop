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
