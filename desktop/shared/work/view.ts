import type { SceneTask } from '../subagent';
import type { WorkSnapshot } from './types';
import { workTitleFromMessage, type WorkItem, type WorkResult, type WorkStage } from './domain';

// Portal reserves this session name before Work receives the executor's task ID.
export const workLaunchSession = /^work-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const workSessionStages: Record<SceneTask['status'], WorkStage> = {
  queued: 'todo', running: 'in_progress', unknown: 'in_progress', done: 'done', cancelled: 'cancelled',
  failed: 'blocked', interrupted: 'blocked', budget_exhausted: 'blocked', timeout: 'blocked',
};

export function workThreads(tasks: SceneTask[]) {
  const roots = new Map<string, SceneTask[]>();
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const task of tasks) {
    let root = task;
    while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
    const thread = roots.get(root.id) || [];
    thread.push(task);
    roots.set(root.id, thread);
  }
  return [...roots].map(([id, tasks]) => ({ id, tasks: tasks.sort((a, b) => a.createdAt - b.createdAt) }))
    .sort((a, b) => b.tasks.at(-1)!.createdAt - a.tasks.at(-1)!.createdAt);
}

export function workTaskList(snapshot: Pick<WorkSnapshot, 'items' | 'hiddenProjectSessionIds' | 'removedItemRunIds'> | undefined, threads: ReturnType<typeof workThreads>, includeNativeSessions = false): WorkItem[] {
  const items = snapshot?.items || [];
  const hidden = new Set([...items.flatMap(item => item.runIds), ...(snapshot?.hiddenProjectSessionIds || []), ...(snapshot?.removedItemRunIds || [])]);
  const directTasks: WorkItem[] = [];
  for (const thread of threads) {
    const native = includeNativeSessions && thread.id.startsWith('agent_');
    if ((!native && !thread.id.startsWith('sub_')) || thread.tasks.some(task => hidden.has(task.id))) continue;
    const root = thread.tasks.find(task => task.id === thread.id)!;
    if (!native && (!root.sceneId || workLaunchSession.test(root.session || ''))) continue;
    const latest = thread.tasks.at(-1)!;
    const description = root.userMessage || root.brief || '';
    directTasks.push({ id: root.id, title: workTitleFromMessage(description) || (native ? '未命名会话' : '子智能体任务'), description,
      stage: workSessionStages[latest.status], projectId: root.projectId || '', executor: root.executor || 'internal', sourceSceneId: root.sceneId,
      createdAt: root.createdAt, updatedAt: latest.endedAt || latest.createdAt, runIds: [root.id],
      priority: 'none', labels: [], dueDate: '', parentId: '', notes: [], artifacts: [] });
  }
  return [...items, ...directTasks];
}

export function workResultTitle(result: Pick<WorkResult, 'title' | 'taskId'>, items: readonly Pick<WorkItem, 'title' | 'runIds'>[]) {
  return items.find(item => item.runIds.includes(result.taskId))?.title || result.title.split('\n')[0];
}

export function compareWorkResults(a: Pick<WorkResult, 'at' | 'id'>, b: Pick<WorkResult, 'at' | 'id'>) {
  return b.at - a.at || a.id.localeCompare(b.id);
}

export function isRecentWorkArtifact(name: string) {
  return /\.(?:html?|md|markdown|txt|rtf|pdf|docx?|odt|pptx?|odp|xlsx?|ods|csv|tsv|png|jpe?g|gif|webp|avif|svg|mp4|mov|webm|mp3|wav|m4a)$/i.test(name);
}
