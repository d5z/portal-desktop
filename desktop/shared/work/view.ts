import { localizedLabels, localized } from '../i18n';
import { t } from '../locales/work';
import type { SceneTask, SubagentStep } from '../subagent/tasks';
import type { WorkSnapshot } from './types';
import {
  withoutWorkOutputDirectory,
  withoutWorkReceiptInstructions,
  legacyWorkPlanPrompt,
  workContinuationContext,
  workDeliveryInstruction,
} from './prompts';
import {
  workTitleFromMessage,
  type WorkGoal,
  type WorkItem,
  type WorkResult,
  type WorkStage,
} from './domain';

export const beingTaskActions = localized(
  () =>
    ({
      backlog: {
        label: t('askBeingToOutlineTheTask'),
        draft: (task: string) => t('outlineTaskDraft', { task }),
      },
      todo: { label: t('askBeingToStart'), draft: (task: string) => t('startTaskDraft', { task }) },
      in_progress: {
        label: t('askBeingToCheckProgress'),
        draft: (task: string) => t('checkProgressDraft', { task }),
      },
      review: {
        label: t('askBeingToReviewTheResult'),
        draft: (task: string) => t('reviewResultDraft', { task }),
      },
      delivery_failed: {
        label: t('inspectArchive'),
        draft: (task: string) => t('inspectArchiveDraft', { task }),
      },
      blocked: {
        label: t('askBeingToInvestigate'),
        draft: (task: string, reason?: string, note?: string) =>
          [t('investigateBlockerDraft', { task }), reason, note].filter(Boolean).join('\n'),
      },
      done: {
        label: t('askBeingToSummarizeTheDelivery'),
        draft: (task: string) => t('summarizeDeliveryDraft', { task }),
      },
      cancelled: {
        label: t('askBeingToReviewTheCancellation'),
        draft: (task: string) => t('reviewCancellationDraft', { task }),
      },
    }) satisfies Record<WorkStage, { label: string; draft: (task: string) => string }>,
);

export const workStatus: Record<SceneTask['status'], string> = localizedLabels({
  queued: () => t('queued'),
  running: () => t('running'),
  done: () => t('completed'),
  failed: () => t('runFailed'),
  cancelled: () => t('cancelled'),
  interrupted: () => t('interrupted'),
  unknown: () => t('syncing'),
  budget_exhausted: () => t('limitReached'),
  timeout: () => t('timedOut'),
});

// Status comes from tool receipts. A progress message can also describe intended work.
export function timeoutProgress(steps: SubagentStep[] | undefined, preview?: string) {
  const completed = steps?.findLast((step) => step.kind === 'tool-result' && !step.failed);
  const last = steps?.findLast((step) => step.kind === 'tool' || step.kind === 'tool-result');
  const text =
    steps?.findLast((step) => step.kind === 'message' && step.output?.trim())?.output || preview;
  return [
    completed?.name
      ? t('lastSuccessfulTool', { name: completed.name })
      : t(steps ? 'noSuccessfulTool' : 'activityUnavailable'),
    last?.name && (last.failed || last.kind === 'tool') && t('unfinishedTool', { name: last.name }),
    text && t('timeoutProgress', { text: text.trim().slice(0, 1000) }),
  ]
    .filter(Boolean)
    .join('\n');
}

export function workTurnRequest(
  request: string | undefined,
  item: WorkItem | undefined,
  firstRunId: string | undefined,
  goals: readonly WorkGoal[],
) {
  if (!request || !item) return request;
  request = withoutWorkOutputDirectory(request);
  if (firstRunId && item.runIds.includes(firstRunId)) {
    request = withoutWorkReceiptInstructions(request);
    const version = item.runPlans?.[firstRunId];
    const plan =
      item.planHistory?.find((row) => row.version === version) ||
      (!item.planHistory ? item : undefined);
    if (!plan) return request;
    const revision = item.runGoals?.[firstRunId];
    const goal =
      revision &&
      goals
        .find((row) => row.id === revision.goalId)
        ?.history.find((row) => row.version === revision.version);
    const original = [plan.title, plan.description].filter(Boolean).join('\n\n');
    const context = legacyWorkPlanPrompt(plan, goal);
    if (request === [original, context].filter(Boolean).join('\n\n')) {
      return plan.description.startsWith(plan.title + '\n') ? plan.description : original;
    }
    return request;
  }
  const boundary = request.lastIndexOf(workContinuationContext);
  return boundary >= 0 && request.endsWith(workDeliveryInstruction)
    ? request.slice(0, boundary)
    : request;
}

// Portal reserves this session name before Work receives the executor's task ID.
export const workLaunchSession = /^work-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const workSessionStages: Record<SceneTask['status'], WorkStage> = {
  queued: 'todo',
  running: 'in_progress',
  unknown: 'in_progress',
  done: 'done',
  cancelled: 'cancelled',
  failed: 'blocked',
  interrupted: 'blocked',
  budget_exhausted: 'blocked',
  timeout: 'blocked',
};

export function workThreads(tasks: SceneTask[]) {
  const roots = new Map<string, SceneTask[]>();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    let root = task;
    while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
    const thread = roots.get(root.id) || [];
    thread.push(task);
    roots.set(root.id, thread);
  }
  return [...roots]
    .map(([id, tasks]) => ({ id, tasks: tasks.sort((a, b) => a.createdAt - b.createdAt) }))
    .sort((a, b) => b.tasks.at(-1)!.createdAt - a.tasks.at(-1)!.createdAt);
}

// Portal can evict the root before its follow-ups. The first surviving turn
// still carries its parent's ID, including for older root-only visibility lists.
export function workThreadMatches(tasks: readonly SceneTask[], ids: ReadonlySet<string>) {
  return tasks.some(
    ({ id, parentTaskId }) => ids.has(id) || (parentTaskId && ids.has(parentTaskId)),
  );
}

export function workTaskList(
  snapshot:
    | Pick<
        WorkSnapshot,
        'items' | 'hiddenProjectSessionIds' | 'removedItemRunIds' | 'importedTaskIds'
      >
    | undefined,
  threads: ReturnType<typeof workThreads>,
  scope: 'tasks' | 'project' | 'running' = 'tasks',
): WorkItem[] {
  const items = snapshot?.items || [];
  const hidden = new Set([
    ...items.flatMap((item) => item.runIds),
    ...(snapshot?.hiddenProjectSessionIds || []),
    ...(snapshot?.removedItemRunIds || []),
  ]);
  // Portal names both standalone sessions and reserved task launches work-<uuid>.
  // Keep a launch out of the live list until its owner has received the run ID.
  const reserved = new Set<string>();
  if (scope === 'running') {
    for (const id of snapshot?.importedTaskIds ?? []) hidden.add(id);
    for (const item of items) {
      const launch = item.launches?.at(-1);
      if (launch?.recovery && (launch.status === 'starting' || launch.status === 'unconfirmed'))
        reserved.add('work-' + launch.recovery.key);
    }
  }
  const directTasks: WorkItem[] = [];
  for (const thread of threads) {
    const latest = thread.tasks.at(-1)!;
    if (scope === 'running' && latest.status !== 'running' && latest.status !== 'queued') continue;
    const native = scope !== 'tasks' && thread.id.startsWith('agent_');
    if ((!native && !thread.id.startsWith('sub_')) || workThreadMatches(thread.tasks, hidden))
      continue;
    const root = thread.tasks.find((task) => task.id === thread.id)!;
    const session = root.session || '';
    const sourceSceneId = root.sceneId || (scope === 'running' ? latest.sceneId : '');
    if (scope === 'running') {
      if (!sourceSceneId || reserved.has(session)) continue;
    } else if (!native && (!root.sceneId || workLaunchSession.test(session))) continue;
    const description = root.userMessage || root.brief || '';
    directTasks.push({
      id: root.id,
      title:
        workTitleFromMessage(description) || (native ? t('untitledSession') : t('subagentTask')),
      description,
      stage: workSessionStages[latest.status],
      projectId: root.projectId || '',
      executor: root.runtimeExecutor || root.executor || 'internal',
      sourceSceneId,
      createdAt: root.createdAt,
      updatedAt: latest.endedAt || latest.createdAt,
      runIds: [root.id],
      priority: 'none',
      labels: [],
      dueDate: '',
      parentId: '',
      notes: [],
      artifacts: [],
    });
  }
  return [...items, ...directTasks];
}

export function workResultTitle(
  result: Pick<WorkResult, 'title' | 'taskId'>,
  items: readonly Pick<WorkItem, 'title' | 'runIds'>[],
) {
  return (
    items.find((item) => item.runIds.includes(result.taskId))?.title || result.title.split('\n')[0]
  );
}

export function compareWorkResults(
  a: Pick<WorkResult, 'at' | 'id'>,
  b: Pick<WorkResult, 'at' | 'id'>,
) {
  return b.at - a.at || a.id.localeCompare(b.id);
}

export function isRecentWorkArtifact(name: string) {
  return /\.(?:html?|md|markdown|txt|rtf|pdf|docx?|odt|pptx?|odp|xlsx?|ods|csv|tsv|png|jpe?g|gif|webp|avif|svg|mp4|mov|webm|mp3|wav|m4a)$/i.test(
    name,
  );
}
