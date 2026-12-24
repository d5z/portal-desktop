import { randomUUID } from 'node:crypto';
import { workQuestionMatchesRun } from '../../shared/work/domain';
import type { WorkData } from './items';
import type { WorkEndpoint } from './runtime';
import { workCommandPayload } from './commands';

type Event = { scene: string; itemId: string; taskId: string } & (
  { questionId: string } | { resultId: string; ruleId?: string }
);
export class WorkCallback {
  constructor(
    readonly owner: WorkEndpoint,
    readonly event: Event,
    readonly expires: number,
  ) {}
  authorize(data: WorkData, command: string) {
    const event = this.event;
    const item = data.items.find((row) => row.id === event.itemId);
    const at = command.indexOf(' ');
    if (!item || at < 0 || item.stage === 'cancelled' || item.stage === 'done') return;
    const name = command.slice(0, at);
    const input = workCommandPayload(command.slice(at + 1));
    const sameItem = input.item_id === item.id;
    const readItem = sameItem && (name === 'read-item' || name === 'item');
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
    if (!result || item.executions?.at(-1)?.resultId !== event.resultId || item.activeRun) return;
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
      (name === 'read-item-deliveries' && sameItem) ||
      (name === 'read-delivery' && input.result_id === event.resultId)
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
