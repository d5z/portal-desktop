import type { WorkProject } from '../../../shared/types';
import { workCompletion, type WorkGoal, type WorkItem } from '../../../shared/work';

export const goalStateLabel: Record<WorkGoal['status'], string> = { active: '未完成', done: '已完成' };

type GoalTask = Pick<WorkItem, 'id' | 'parentId' | 'stage' | 'projectId'> & { goalIds?: readonly string[] };

export function taskGoalLinks(item: Pick<WorkItem, 'id'> & Pick<GoalTask, 'goalIds'>) {
  return item.goalIds || [];
}

export function goalWork<T extends GoalTask>(goalId: string, projects: readonly Pick<WorkProject, 'id' | 'goalId'>[], items: readonly T[]) {
  const projectIds = new Set(projects.filter(project => project.goalId === goalId).map(project => project.id));
  const tasks = items.filter(item => projectIds.has(item.projectId) || item.goalIds?.includes(goalId));
  const directTasks = tasks.filter(item => !projectIds.has(item.projectId));
  return { projectCount: projectIds.size, tasks, directTasks, progress: workCompletion(tasks) };
}
