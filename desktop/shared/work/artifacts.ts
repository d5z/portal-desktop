import {
  workAwaitingContinuation,
  workDirectoryKey,
  workLatestDelivery,
  type WorkExecutionVersion,
  type WorkItem,
  type WorkResult,
} from './domain';
import type { WorkSnapshot } from './types';

// Each turn gets a fresh output root. Match revisions by the full path within
// that root, keeping absolute workspace paths in a separate namespace.
export function workFileVersionKey(run: WorkExecutionVersion, source: string) {
  if (!run.deliveryDirectory) return source;
  const root = workDirectoryKey(run.deliveryDirectory);
  const prefix = root + (root.startsWith('/') ? '/' : '\\');
  const file = workDirectoryKey(source);
  return file.startsWith(prefix) ? file.slice(prefix.length) : source;
}

// After acceptance, an attachment is a task material and cannot revise a delivery.
export function pendingDelivery(item: WorkItem) {
  const last = item.executions?.at(-1);
  if (item.stage === 'review' && last?.status === 'done' && !workAwaitingContinuation(last))
    return workLatestDelivery(item);
}

export function workArtifactFolders(
  item: WorkItem,
  snapshot: Pick<WorkSnapshot, 'tasks' | 'projects'>,
  results: WorkResult[],
) {
  const delivery = pendingDelivery(item);
  const taskId = delivery?.taskId || item.activeRun?.taskId || item.runIds.at(-1);
  const projectDirectory =
    snapshot.projects.find((project) => project.id === item.projectId)?.directory || '';
  const directory =
    results.find((result) => result.id === delivery?.resultId)?.workdir ||
    snapshot.tasks.find((task) => task.id === taskId)?.workdir ||
    item.executionDirectory?.directory ||
    item.workspace?.directory ||
    (item.useWorkDirectory ? '' : projectDirectory);
  return { directory, projectDirectory };
}
