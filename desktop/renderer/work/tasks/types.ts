import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkAttentionEntry } from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import type { WorkTaskMenu } from './task-row';

export interface WorkTaskViewProps {
  work: WorkModel;
  sceneId: string;
  canOpenSource: (scene: string) => boolean;
  openArtifact: (url: string) => void;
  copyDirectory: (directory: string) => void;
  attachProjectDirectory: (id: string) => void;
  taskMenuProps: WorkTaskMenu;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
  reportError: (error: unknown) => void;
}

export interface WorkTaskOperation {
  busy: boolean;
  perform: (operation: () => Promise<unknown>) => Promise<void>;
}
