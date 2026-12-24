import { t } from '../locales/common';
import { workDependencyIds, type WorkItem, type WorkGoal } from './domain';
import type { WorkProject, WorkSnapshot } from './types';

export type WorkDeletion = { kind: 'goal' | 'project' | 'item'; id: string; cascade: boolean };

export function workDeletionLabel(count: number) {
  return count === 1 ? t('deleteOneWorkRecord') : t('deleteWorkRecords', { count });
}

export function deletionPlan(
  target: WorkDeletion,
  source: {
    projects: WorkProject[];
    goals?: WorkGoal[];
    items?: WorkItem[];
    itemProjections?: WorkSnapshot['itemProjections'];
    connectionRevision?: string;
    approvalRevision?: string;
  },
) {
  const { kind, id, cascade } = target;
  const goal = kind === 'goal' ? source.goals?.find((row) => row.id === id) : undefined;
  const projects = source.projects.filter((row) =>
    kind === 'goal' ? row.goalId === id : kind === 'project' && row.id === id,
  );
  const projectIds = new Set(projects.map((row) => row.id));
  const items = source.items || [];
  const members = items.filter((item) => projectIds.has(item.projectId));
  const removed = kind === 'item' ? items.filter((item) => item.id === id) : cascade ? members : [];
  if (
    (kind === 'item' && removed.length !== 1) ||
    (kind === 'goal' && !goal) ||
    (kind === 'project' && projects.length !== 1)
  )
    return;
  const ids = new Set(removed.map((row) => row.id));
  const deleteProjects = kind === 'project' || cascade;
  const retained = items.filter((item) => !ids.has(item.id));
  const unlinked = goal
    ? retained.filter((item) => item.goalIds?.includes(id) || projectIds.has(item.projectId))
    : [];
  const children = retained.filter((item) => ids.has(item.parentId));
  const dependents = retained.filter((item) => workDependencyIds(item).some((key) => ids.has(key)));
  const count = Number(!!goal) + (deleteProjects ? projects.length : 0) + removed.length;
  const summary = t('workDeleteSummary', { count });
  const lines: string[] = [];
  const describe = (action: string, name: string, key: string) =>
    lines.push(action + ' · ' + JSON.stringify(name) + ' · ' + key);
  if (goal) describe(t('removeGoalRecord'), goal.title, goal.id);
  for (const project of projects)
    describe(
      deleteProjects ? t('removeProjectRecord') : t('unlinkGoalRecord'),
      project.name,
      project.id,
    );
  for (const item of removed) describe(t('removeTaskRecord'), item.title, item.id);
  if (kind === 'project' && !cascade)
    for (const item of members) describe(t('unassignTaskRecord'), item.title, item.id);
  for (const item of unlinked) describe(t('unlinkGoalRecord'), item.title, item.id);
  for (const item of children) describe(t('moveChildRecord'), item.title, item.id);
  for (const item of dependents) describe(t('missingPrerequisite'), item.title, item.id);

  // The snapshot decorates stored tasks with blocker text, callback state and preview URLs.
  // Preserve the actual delivery files, their digests and all approval revisions.
  const affected = [...new Set([...members, ...removed, ...unlinked, ...children, ...dependents])];
  const version = JSON.stringify([
    source.connectionRevision,
    source.approvalRevision,
    kind,
    id,
    cascade,
    goal,
    projects,
    affected.map((item) => ({
      ...item,
      executionDirectory: source.itemProjections?.[item.id]?.inferredDirectory
        ? undefined
        : item.executionDirectory,
      launches: source.itemProjections?.[item.id]?.interruptedLaunch
        ? item.launches?.map((launch, index, all) =>
            index === all.length - 1 ? { ...launch, status: 'starting' } : launch,
          )
        : item.launches,
      reason: undefined,
      latestCallback: undefined,
      executions: item.executions?.map((run) => ({
        ...run,
        files: run.files?.map((file) => ({ ...file, snapshotUrl: undefined })),
      })),
    })),
  ]);
  return {
    goal,
    projects,
    members,
    removed,
    children,
    dependents,
    unlinked,
    deleteProjects,
    count,
    summary,
    detail: lines.join('\n'),
    version,
  };
}
