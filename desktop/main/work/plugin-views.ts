import { t } from '../locales/work';
import type {
  PluginWorkGoal,
  PluginWorkQuestion,
  PluginWorkResult,
  PluginWorkSession,
  PluginWorkTask,
} from '../../../plugins/sdk';
import type { SceneTask, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkSnapshot } from '../../shared/work/types';
import {
  workGoalProgress,
  workGoalTasks,
  workProjectProgress,
  workTitleFromMessage,
  type WorkItem,
  type WorkQuestion,
  type WorkResult,
} from '../../shared/work/domain';
import { workResultTitle, workTaskList, workThreads } from '../../shared/work/view';
import { AgentError } from '../agent-bridge/protocol';

// Project only SDK fields. Native session identifiers, paths and tool records stay in the host.
export function pluginWorkGoals(snapshot: WorkSnapshot) {
  const items = snapshot.items || [];
  return (snapshot.goals || []).map(
    ({
      id,
      version,
      title,
      outcome,
      status,
      acceptanceCriteria,
      chatSource,
      sourceSceneId,
    }): PluginWorkGoal => {
      const projects = snapshot.projects
        .filter((project) => project.goalId === id)
        .map(({ id, name }) => ({ id, name, progress: workProjectProgress(items, id) }));
      const tasks = workGoalTasks(items, id, snapshot.projects);
      return {
        id,
        version,
        title,
        outcome,
        status,
        acceptanceCriteria,
        projects,
        hasSource: !!(chatSource || sourceSceneId),
        tasks: tasks.map(({ id, title, stage, goalIds }) => ({
          id,
          title,
          stage,
          goalIds: goalIds || [],
        })),
        progress: workGoalProgress(items, id, snapshot.projects),
      };
    },
  );
}

export function pluginWorkTasks(snapshot: WorkSnapshot) {
  const projects = new Map(snapshot.projects.map(({ id, name }) => [id, name]));
  return workTaskList(snapshot, workThreads(snapshot.tasks)).map(
    ({
      id,
      title,
      description,
      stage,
      projectId,
      goalIds,
      priority,
      labels,
      dueDate,
      parentId,
      updatedAt,
    }): PluginWorkTask => ({
      id,
      kind: id.startsWith('sub_') ? 'session' : 'item',
      title,
      description,
      stage,
      projectId,
      goalIds: goalIds || [],
      project: projects.get(projectId),
      priority,
      labels,
      dueDate,
      parentId,
      updatedAt,
    }),
  );
}

export function pluginWorkSession(task: SceneTask): PluginWorkSession {
  return {
    id: task.id,
    title: task.brief ? workTitleFromMessage(task.brief) : t('untitledSession'),
    executor: task.executor || 'internal',
    projectId: task.projectId,
    status: task.status,
    createdAt: task.createdAt,
    hasSource: !!task.sceneId,
  };
}

export function pluginWorkResult(row: WorkResult, items: WorkItem[]): PluginWorkResult {
  const {
    id,
    taskId,
    workItemId,
    summary,
    executor,
    status,
    at,
    read,
    deliveryVersion,
    planVersion,
    portalCallback,
  } = row;
  return {
    id,
    taskId,
    workItemId,
    title: workResultTitle(row, items),
    summary,
    executor,
    status,
    at,
    read: !!read,
    deliveryVersion,
    planVersion,
    portalCallback,
    hasSource: !!row.sceneId,
    files: row.files?.map(({ name, bytes }, id) => ({ id, name, bytes })),
  };
}

export function pluginWorkQuestion({
  id,
  prompt,
  options,
  status,
  answer,
  resume,
}: WorkQuestion): PluginWorkQuestion {
  const callback = resume?.callback;
  return {
    id,
    prompt,
    options,
    status,
    answer,
    notification: resume
      ? callback?.delivered
        ? 'sent'
        : callback?.unconfirmed
          ? 'unconfirmed'
          : callback?.retryAt
            ? 'retrying'
            : callback?.error
              ? 'failed'
              : 'pending'
      : undefined,
  };
}

export function pluginWorkHistory(
  detail: SubagentTaskDetail | undefined,
  headers: Record<string, string>,
) {
  if (!detail) throw new AgentError(t('runHistoryNotFound'), 404);
  const steps = detail.turns?.length ? detail.turns.flatMap((turn) => turn.steps) : detail.steps;
  return Response.json(
    {
      entries: steps.flatMap((step) => {
        const text =
          step.kind === 'started' ? step.input : step.kind === 'message' ? step.output : undefined;
        return text ? [{ kind: step.kind, text }] : [];
      }),
    },
    { headers },
  );
}
