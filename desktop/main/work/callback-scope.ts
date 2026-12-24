import { randomUUID } from 'node:crypto';
import { workQuestionMatchesRun } from '../../shared/work/domain';
import type { WorkData } from './items';
import type { WorkEndpoint } from './runtime';
import { awaitingResult } from './runs/lifecycle';
import { workCommandPayload } from './commands';

type Event =
  | ({ scene: string; itemId: string; taskId: string } & (
      | { questionId: string }
      | {
          resultId: string;
          ruleId?: string;
          review?: { taskId: string; resultId: string };
          receipt?: Promise<void>;
        }
    ))
  | {
      notification: true;
      scene: string;
      taskId: string;
      resultId: string;
      group?: { parentId: string; requestId: string; childId: string };
    };
export class WorkCallback {
  constructor(
    readonly owner: WorkEndpoint,
    readonly event: Event,
    readonly expires: number,
  ) {}
  authorize(data: WorkData, command: string) {
    const event = this.event;
    const at = command.indexOf(' ');
    if (at < 0) return;
    const name = command.slice(0, at);
    const input = workCommandPayload(command.slice(at + 1));
    const history = name === 'read-run-log' && input.task_id === event.taskId;
    if ('notification' in event) {
      const result = data.results.findLast((row) => row.taskId === event.taskId);
      if (
        !result ||
        result.id !== event.resultId ||
        result.sceneId !== event.scene ||
        result.deferCallback ||
        result.status === 'cancelled'
      )
        return;
      if (history) return 'read';
      const scope = event.group;
      if (
        !scope ||
        name !== 'read-run-group' ||
        input.item_id !== scope.parentId ||
        input.request_id !== scope.requestId ||
        result.workItemId !== scope.childId
      )
        return;
      const child = data.items.find((row) => row.id === scope.childId);
      const launch = child?.launches?.find((row) => row.taskId === event.taskId);
      const group = data.items
        .find((row) => row.id === scope.parentId)
        ?.runGroups?.find((row) => row.id === scope.requestId);
      if (
        child?.parentId === scope.parentId &&
        launch &&
        group &&
        group.launchId === (launch.replaces || launch.id) &&
        group.runs.some((run) => run.itemId === child.id) &&
        child.executions?.some((run) => run.taskId === event.taskId && run.resultId === result.id)
      )
        return 'read';
      return;
    }
    const item = data.items.find((row) => row.id === event.itemId);
    if (!item || item.stage === 'cancelled') return;
    const sameItem = input.item_id === item.id;
    const readItem = sameItem && (name === 'read-item' || name === 'item');
    if (item.stage === 'done' && !('review' in event && event.review)) {
      if (
        'ruleId' in event &&
        event.ruleId &&
        readItem &&
        item.acceptedResultId === event.resultId &&
        data.results.some((row) => row.id === event.resultId && row.taskId === event.taskId)
      )
        return 'read';
      return;
    }
    if ('questionId' in event) {
      const question = item.questions?.find((q) => q.id === event.questionId);
      const resume = question?.resume;
      if (
        question?.status !== 'answered' ||
        !resume ||
        resume.sceneId !== event.scene ||
        resume.taskId !== event.taskId ||
        !workQuestionMatchesRun(item, resume)
      )
        return;
      if (readItem) return 'read';
      if (
        name === 'send' &&
        input.task_id === event.taskId &&
        input.question_id === event.questionId &&
        input.scene_id === event.scene &&
        Object.keys(input).every((k) =>
          ['task_id', 'question_id', 'scene_id', 'message', 'request_id'].includes(k),
        )
      )
        return 'continue';
      return;
    }
    const result = data.results.find((r) => r.id === event.resultId && r.taskId === event.taskId);
    const review = event.review;
    const latest = item.executions?.at(-1);
    const expected = review ?? event;
    // Dispatch retains activeRun after collection. Only the collected latest turn can be reviewed.
    if (
      !result ||
      (result.workItemId && result.workItemId !== item.id) ||
      !['review', 'blocked', 'done'].includes(item.stage) ||
      (item.stage === 'done' && item.acceptedResultId !== event.resultId) ||
      latest?.resultId !== expected.resultId ||
      latest.taskId !== expected.taskId ||
      (item.activeRun && item.activeRun.taskId !== expected.taskId) ||
      awaitingResult(item, data)
    )
      return;
    if (
      review &&
      (item.workflow?.reviewTaskId !== review.taskId ||
        !item.executions?.some(
          (run) => run.taskId === result.taskId && run.resultId === result.id,
        ) ||
        !data.results.some(
          (row) =>
            row.taskId === review.taskId &&
            row.id === review.resultId &&
            (!row.workItemId || row.workItemId === item.id),
        ))
    )
      return;
    if (event.ruleId) {
      if (
        item.handoff?.id !== event.ruleId ||
        item.handoff.sceneId !== event.scene ||
        item.handoff.executor !== 'being' ||
        !['armed', 'started'].includes(item.handoff.status)
      )
        return;
    } else if (
      item.workflow?.workerTaskId !== event.taskId ||
      item.workflow.sceneId !== event.scene
    )
      return;
    if (
      readItem ||
      (item.stage !== 'done' &&
        name === 'read-run-log' &&
        [event, review].some(
          (run) =>
            run &&
            input.task_id === run.taskId &&
            (input.turn_id === undefined || input.turn_id === run.resultId),
        )) ||
      (name === 'read-item-deliveries' && sameItem) ||
      (name === 'read-delivery' &&
        (input.result_id === event.resultId || (review && input.result_id === review.resultId)))
    )
      return 'read';
    if (
      event.ruleId &&
      item.stage === 'review' &&
      result.status === 'done' &&
      sameItem &&
      input.resultId === event.resultId &&
      ['review-start', 'review-criterion', 'accept'].includes(name) &&
      !(name === 'accept' && item.handoff?.requireHumanAcceptance)
    )
      return 'review';
  }
}

export class WorkCallbacks {
  private active = new Map<string, WorkCallback>();
  register(owner: WorkEndpoint, event: Event) {
    const now = Date.now();
    for (const [id, row] of this.active) if (row.expires <= now) this.active.delete(id);
    const id = randomUUID();
    this.active.set(id, new WorkCallback(owner, event, now + 15 * 60 * 1000));
    return id;
  }
  resolve(id: string, scene: string, current: (owner: WorkEndpoint) => boolean) {
    const scope = this.active.get(id);
    if (scope && scope.event.scene === scene && scope.expires > Date.now() && current(scope.owner))
      return scope;
  }
}
