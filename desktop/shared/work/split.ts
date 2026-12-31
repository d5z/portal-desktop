import type { SceneTask } from '../subagent/tasks';
import {
  workTaskSignal,
  type beingReviewState,
  type WorkCompletion,
  type WorkFileReference,
  type WorkGoal,
  type WorkInputRequest,
  type WorkItem,
  type WorkResult,
  type WorkRunCheck,
  type WorkStage,
} from './domain';

// The confirmation is editable in the composer. Archive the submitted text so
// Work reflects the user's final wording, including custom answers and omissions.
export interface WorkSplitRecord {
  id: string;
  sceneId: string;
  scope?: string;
  title: string;
  body: string;
  at: number;
  targetIds: string[];
}

export interface WorkSplitTarget {
  id: string;
  title: string;
  stage: WorkStage;
  createdAt: number;
  executor?: string;
  history?: WorkItem['stageHistory'];
}
export interface WorkSplitView extends Pick<
  WorkSplitRecord,
  'id' | 'title' | 'body' | 'at' | 'scope'
> {
  targets: WorkSplitTarget[];
}

export interface WorkTaskOverview extends WorkSplitTarget {
  progress?: WorkCompletion;
  subtaskProgress?: WorkCompletion;
  goalId?: string;
  goalIds?: string[];
  sourceSceneId?: string;
  chatSource?: WorkItem['chatSource'];
  chatUpdates?: WorkItem['chatUpdates'];
  projectId?: string;
  project?: string;
  parent?: string;
  execution?: {
    runPolicy?: SceneTask['runPolicy'];
    branch?: string;
    runId?: string;
    taskId?: string;
    status?: SceneTask['status'];
    progressOnly?: true;
    deliveryError?: string;
    check?: string;
    checkKind?: WorkRunCheck['kind'];
    relatedIds?: string[];
    reviewer?: string;
    reviewing: boolean;
    beingReview?: ReturnType<typeof beingReviewState>;
  };
  launchReferences?: { taskId: string; requestId: string }[];
  dispatch?: 'pending' | 'queued' | 'starting' | 'unconfirmed' | 'failed';
  description?: string;
  criteria?: string[];
  currentPlanVersion?: number;
  deliveryPlanVersion?: number;
  upstreamChanged?: boolean;
  unresolvedChecks?: number;
  decision?: string;
  inputRequest?: WorkInputRequest;
  questions?: WorkItem['questions'];
  waitingFor?: string;
  prerequisiteId?: string;
  result?: Pick<WorkResult, 'id' | 'at' | 'status' | 'summary'> & {
    files: WorkFileReference[];
  };
}

export function workOverviewSignal(task: WorkTaskOverview) {
  return workTaskSignal(
    task.stage,
    task.dispatch,
    !!task.execution?.reviewing,
    task.inputRequest?.questions[0]?.prompt ??
      task.questions?.find((q) => q.status === 'open')?.prompt,
    task.decision,
    task.waitingFor,
    task.execution?.beingReview,
    task.execution?.progressOnly,
    task.execution?.check
      ? { kind: task.execution.checkKind, reason: task.execution.check }
      : undefined,
    task.execution?.deliveryError,
  );
}

export interface WorkSceneProgress {
  subagentModels?: import('./types').WorkModelGroup[];
  /** Desktop-only project visibility. The session history remains available. */
  hiddenProjectSessionIds?: string[];
  records: WorkSplitView[];
  targets: WorkTaskOverview[];
}

export function workSplitTarget(row: WorkItem | WorkGoal): WorkSplitTarget {
  return 'stage' in row
    ? {
        id: row.id,
        title: row.title,
        createdAt: row.createdAt,
        stage: row.stage,
        executor: row.executor || row.wakeup?.executor,
        history: row.stageHistory,
      }
    : {
        id: row.id,
        title: row.title,
        createdAt: row.createdAt,
        stage: row.status === 'done' ? 'done' : 'in_progress',
      };
}

export function workSplitViews(
  records: WorkSplitRecord[] | undefined,
  items: WorkItem[],
  goals: WorkGoal[] = [],
): WorkSplitView[] {
  if (!records?.length) return [];
  const targets = new Map([...items, ...goals].map((row) => [row.id, workSplitTarget(row)]));
  return records.map(({ id, title, body, at, scope, targetIds }) => ({
    id,
    title,
    body,
    at,
    scope,
    targets: targetIds.flatMap((key) => targets.get(key) || []),
  }));
}

export interface SubmittedWorkSplit {
  title: string;
  body: string;
  scope?: string;
}

export function submittedWorkSplits(message: string): SubmittedWorkSplit[] {
  // i18n-ignore: Submitted /work headers are part of the stored transcript format.
  if (!message.includes('/work 我已确认')) return [];
  const userText = message.split(/\n\n\[客户端/)[0];
  const headers = [...userText.matchAll(/^\/work 我已确认([^\n]*)\n/gm)];
  return headers.flatMap((header, i) => {
    const body = userText.slice(header.index + header[0].length, headers[i + 1]?.index).trim();
    // i18n-ignore: Match all supported historical work-plan section markers.
    if (
      (!body.includes('【纳入的步骤】') &&
        !body.includes('【纳入的任务】') &&
        !body.includes('【任务交付】')) ||
      !body.includes('【执行方式】')
    )
      return [];
    const title = header[1].match(/(?:的执行编排：|请按此创建：)(.+)$/)?.[1].trim();
    const scope = /beings:\/\/work\/((?:work|goal)_[0-9a-f-]{36})#plan\)/.exec(header[1])?.[1];
    return title ? [{ title, body, scope }] : [];
  });
}
