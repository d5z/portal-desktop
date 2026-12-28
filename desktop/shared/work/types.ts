import type { SceneTask, SceneTaskSnapshot } from '../subagent/tasks';

export interface WorkArtifactSource {
  directory: string;
  projectDirectory: string;
  source: string;
  resultId: string | null;
}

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
  splits?: import('./split').WorkSplitView[];
  projects: WorkProject[];
  goals?: import('./domain').WorkGoal[];
  items?: import('./domain').WorkItem[];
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
