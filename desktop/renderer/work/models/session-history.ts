import {
  isActiveTaskStatus,
  type SceneTask,
  type SubagentTaskDetail,
} from '../../../shared/subagent/tasks';
import { workRunOwner, type WorkItem } from '../../../shared/work/domain';
import {
  beingTaskActions,
  workSessionStages,
  workStatus,
  workThreads,
} from '../../../shared/work/view';
import { t } from '../../locales/work';
import { workDraftLink } from '../../shared/lib/navigation';

export function sessionDiscussion(title: string, run: SceneTask, items: WorkItem[]) {
  const reference = workDraftLink(title, run.id);
  if (workSessionStages[run.status] !== 'blocked') return t('sessionDraft', { reference });
  const owner = workRunOwner(items, run.id);
  const reason =
    run.error ||
    (owner?.executions?.at(-1)?.taskId === run.id && owner.reason) ||
    workStatus[run.status];
  return beingTaskActions().blocked.draft(
    owner ? workDraftLink(owner.title, owner.id) : reference,
    reason,
    owner && reference,
  );
}

export type ProjectSession = { id: string; title: string; run: SceneTask; number?: number };

export function projectSessions(threads: ReturnType<typeof workThreads>, entries: WorkItem[]) {
  // The project task list already resolves moved tasks and excludes hidden or removed sessions.
  const owners = new Map<string, { item: WorkItem; number?: number }>();
  for (const item of entries) {
    item.runIds.forEach((id, index) =>
      owners.set(id, { item, number: item.runIds.length > 1 ? index + 1 : undefined }),
    );
  }
  const groups = new Map<string, ProjectSession[]>();
  for (const thread of threads) {
    const owner = owners.get(thread.id);
    if (!owner) continue;
    const { item, number } = owner;
    const projectId = item.projectId || 'unassigned';
    const sessions = groups.get(projectId) ?? [];
    sessions.push({ id: thread.id, title: item.title, run: thread.tasks.at(-1)!, number });
    groups.set(projectId, sessions);
  }
  return groups;
}

/** One Being's session history. WorkModel owns selection and decides which reads can commit. */
export class SessionHistory {
  private detailCache = new Map<string, { signature: string; detail: SubagentTaskDetail }>();
  private detailRequests = new Map<string, Promise<SubagentTaskDetail>>();
  private threadSource?: SceneTask[];
  private threadPending?: SceneTask;
  private threadCache: ReturnType<typeof workThreads> = [];
  private conversationDetails?: SubagentTaskDetail[];
  private conversationTasks?: SceneTask[];
  private conversationCache: { task: SceneTask; steps: SubagentTaskDetail['steps'] }[] = [];

  constructor(
    private readonly fetchDetail: (id: string, fresh: boolean) => Promise<SubagentTaskDetail>,
  ) {}

  threads(tasks?: SceneTask[], pending?: SceneTask) {
    if (tasks !== this.threadSource || pending !== this.threadPending) {
      this.threadSource = tasks;
      this.threadPending = pending;
      this.threadCache = workThreads(
        pending && !tasks?.some((task) => task.id === pending.id)
          ? [...(tasks || []), pending]
          : tasks || [],
      );
    }
    return this.threadCache;
  }

  conversation(tasks: SceneTask[] | undefined, details: SubagentTaskDetail[]) {
    if (tasks !== this.conversationTasks || details !== this.conversationDetails) {
      this.conversationTasks = tasks;
      this.conversationDetails = details;
      const byId = new Map(details.map((detail) => [detail.taskId, detail]));
      this.conversationCache =
        tasks?.flatMap((task) => {
          const detail = byId.get(task.id);
          return (
            detail?.turns?.map((turn) =>
              turn.task.workdir || !task.workdir
                ? turn
                : {
                    ...turn,
                    task: { ...turn.task, workdir: task.workdir },
                  },
            ) || [{ task, steps: detail?.steps || [] }]
          );
        }) || [];
    }
    return this.conversationCache;
  }

  cached(tasks: SceneTask[]) {
    return tasks.flatMap((task) => this.detailCache.get(task.id)?.detail || []);
  }

  matches(task: SceneTask) {
    return this.detailCache.get(task.id)?.signature === JSON.stringify(task);
  }

  remember(task: SceneTask, detail: SubagentTaskDetail, signature = JSON.stringify(task)) {
    this.detailCache.delete(task.id);
    this.detailCache.set(task.id, { signature, detail });
    // Bound retained full histories while keeping recent switches instant.
    if (this.detailCache.size > 24) this.detailCache.delete(this.detailCache.keys().next().value!);
  }

  private requestRunDetail(taskId: string, signature: string, fresh: boolean) {
    const requestKey = `${taskId}:${signature}:${fresh}`;
    let request = this.detailRequests.get(requestKey);
    if (!request) {
      request = this.fetchDetail(taskId, fresh);
      this.detailRequests.set(requestKey, request);
      void request
        .finally(() => {
          if (this.detailRequests.get(requestKey) === request)
            this.detailRequests.delete(requestKey);
        })
        .catch(() => {});
    }
    return request;
  }

  async preview(task: SceneTask) {
    const signature = JSON.stringify(task);
    const cached = this.detailCache.get(task.id);
    return cached?.signature === signature
      ? cached.detail
      : this.requestRunDetail(task.id, signature, false);
  }

  load(tasks: SceneTask[], fresh: boolean, isCurrent: () => boolean) {
    return Promise.all(
      tasks.map(async (task) => {
        const signature = JSON.stringify(task);
        const cached = this.detailCache.get(task.id);
        if (
          !fresh &&
          cached?.signature === signature &&
          !isActiveTaskStatus(task.status) &&
          task.status !== 'unknown'
        )
          return cached.detail;
        let detail = await this.requestRunDetail(task.id, signature, fresh);
        if (!isCurrent()) return detail;
        // Preserve unchanged turn identities so streaming only rerenders the active turn.
        if (detail.turns && cached?.detail.turns) {
          const previous = new Map(cached.detail.turns.map((turn) => [turn.task.id, turn]));
          detail.turns = detail.turns.map((turn) => {
            const saved = previous.get(turn.task.id);
            return saved &&
              JSON.stringify(saved.task) === JSON.stringify(turn.task) &&
              saved.steps.length === turn.steps.length &&
              JSON.stringify(saved.steps) === JSON.stringify(turn.steps)
              ? saved
              : turn;
          });
          if (
            detail.turns.length === cached.detail.turns.length &&
            detail.turns.every((turn, index) => turn === cached.detail.turns![index])
          )
            detail = cached.detail;
        } else if (
          cached &&
          !detail.turns &&
          !cached.detail.turns &&
          JSON.stringify(detail.steps) === JSON.stringify(cached.detail.steps)
        ) {
          detail = cached.detail;
        }
        this.remember(task, detail, signature);
        return detail;
      }),
    );
  }
}
