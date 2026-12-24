import type { SceneTask, SceneTaskSnapshot } from '../subagent/tasks';

export interface WorkProject {
  executor?: string;
  nativeId?: string;
  id: string;
  name: string;
  /** Empty for projects used to organize goals and tasks without a filesystem workspace. */
  directory: string;
  createdAt: number;
  goalId?: string;
  rules?: import('./domain').WorkProjectRules;
}
export interface WorkImportSelection {
  projectIds: string[];
  taskIds: string[];
}
export interface WorkImportCatalog extends WorkImportSelection {
  projects: WorkProject[];
  tasks: SceneTask[];
  agents: NonNullable<WorkSnapshot['agents']>;
}
export interface WorkSnapshot extends SceneTaskSnapshot {
  workspace?: { directory: string; managedRoot: string };
  connectionRevision?: string;
  approvalRevision?: string;
  splits?: import('./split').WorkSplitView[];
  projects: WorkProject[];
  goals?: import('./domain').WorkGoal[];
  items?: import('./domain').WorkItem[];
  /** Display-only changes to undo when comparing a deletion against the ledger. */
  itemProjections?: Record<string, { inferredDirectory: boolean; interruptedLaunch: boolean }>;
  importedTaskIds?: string[];
  removedItemRunIds?: string[];
  hiddenProjectSessionIds?: string[];
  results?: import('./domain').WorkResultPage;
  goalTaskDeliveries?: Record<string, import('./domain').WorkTaskDelivery>;
  recentArtifacts?: import('./domain').WorkRecentArtifact[];
  agents?: import('./executor').WorkAgentDescriptor[];
  portalWorkflowCallbacks?: boolean;
}

export type WorkModelGroup = {
  id: string;
  name: string;
  models: { id: string; name: string; savedProvider?: string }[];
};
