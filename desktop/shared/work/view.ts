import type { SceneTask } from '../subagent';
import type { WorkSnapshot } from './types';
import { legacyWorkPlanPrompt, workContinuationContext, workDeliveryInstruction, workTitleFromMessage, type WorkGoal, type WorkItem, type WorkResult, type WorkStage } from './domain';

export const beingTaskActions = {
  backlog: { label: '让 Being 梳理任务', draft: (task: string) => `帮我理一理 ${task} 要做什么，做到什么样就算好。` },
  todo: { label: '让 Being 安排执行', draft: (task: string) => `开始做 ${task} 吧。` },
  in_progress: { label: '让 Being 查看进度', draft: (task: string) => `帮我看看 ${task} 现在做到哪了。` },
  review: { label: '让 Being 评估结果', draft: (task: string) => `帮我看看 ${task} 做好的结果，符合之前说的要求吗？` },
  blocked: { label: '让 Being 排查阻塞', draft: (task: string) => `帮我看看 ${task} 卡在哪儿了，接下来怎么办？` },
  done: { label: '让 Being 总结交付', draft: (task: string) => `帮我看看 ${task} 最后做成了什么。` },
  cancelled: { label: '让 Being 回顾取消', draft: (task: string) => `说说 ${task} 取消前做了哪些事。` },
} satisfies Record<WorkStage, { label: string; draft: (task: string) => string }>;

export const workStatus: Record<SceneTask['status'], string> = { queued: '排队中', running: '执行中', done: '已完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断', unknown: '同步中', budget_exhausted: '已达限额', timeout: '已超时' };
export function workTurnRequest(request: string | undefined, item: WorkItem | undefined, firstRunId: string | undefined, goals: readonly WorkGoal[]) {
  if (!request || !item) return request;
  if (firstRunId && item.runIds.includes(firstRunId)) {
    const version = item.runPlans?.[firstRunId];
    const plan = item.planHistory?.find(row => row.version === version) || (!item.planHistory ? item : undefined);
    if (!plan) return request;
    const revision = item.runGoals?.[firstRunId];
    const goal = revision && goals.find(row => row.id === revision.goalId)?.history.find(row => row.version === revision.version);
    const original = [plan.title, plan.description].filter(Boolean).join('\n\n');
    const context = legacyWorkPlanPrompt(plan, goal);
    if (request === [original, context].filter(Boolean).join('\n\n')) {
      return plan.description.startsWith(plan.title + '\n') ? plan.description : original;
    }
    return request;
  }
  const boundary = request.lastIndexOf(workContinuationContext);
  return boundary >= 0 && request.endsWith(workDeliveryInstruction) ? request.slice(0, boundary) : request;
}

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
