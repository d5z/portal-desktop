import { createHash, randomUUID } from 'node:crypto';
import type { NativeRequests } from '../../agent-bridge/native-requests';
import type { NativeWait, SceneTask } from '../../../shared/subagent/tasks';
import {
  beingReviewState,
  workDispatchStatus,
  workLatestDelivery,
  workRunQuestions,
  workRunScene,
  type WorkCallbackReceipt,
  type WorkItem,
  type WorkQuestion,
  type WorkRunCheck,
} from '../../../shared/work/domain';
import type { WorkData } from '../items';
import type { WorkEndpoint, WorkState } from '../runtime';
import { launchStatus } from './dispatch';
import { awaitingResult } from '../queries/tasks';
import { sendPortalCallback } from './send-callback';

export const workQuietMs = 15 * 60_000;

type RequestRef = Pick<NativeWait, 'turnId' | 'requestId'>;

function sameRequest(question: WorkQuestion, waiting?: RequestRef) {
  const native = question.resume?.native;
  return (
    !!native &&
    !native.expired &&
    native.turnId === waiting?.turnId &&
    native.requestId === waiting.requestId
  );
}

/** Native forms are sent together. A partially filled form has not reached the agent. */
export function expireNativeRequest(item: WorkItem, request: RequestRef) {
  for (const question of item.questions ?? []) {
    if (!question.resume?.native || !sameRequest(question, request)) continue;
    question.resume.native.expired = true;
    delete question.resume.resumedTaskId;
    question.status = 'deferred';
  }
}

function runCheck(
  item: WorkItem,
  task: SceneTask,
  runs: Map<string, SceneTask>,
  submittedAt: number,
  now: number,
): WorkRunCheck | undefined {
  const active = item.activeRun!;
  const turnId = task.activeTurnId;
  const wait = task.waiting?.turnId === turnId ? task.waiting : undefined;
  if (wait && wait.kind !== 'child')
    return { kind: wait.kind, since: wait.since, turnId, requestId: wait.requestId };
  // A user decision or an agreed wakeup suspends the inactivity clock.
  if (
    (item.wakeup?.kind === 'at' && item.wakeup.status === 'armed' && item.wakeup.at > now) ||
    item.questions?.some((q) => q.status === 'open' && !q.resume?.native) ||
    (active.check && ['input', 'approval', 'offline'].includes(active.check.kind))
  )
    return;
  let since = Math.max(
    submittedAt,
    active.idleSince ?? 0,
    task.createdAt,
    task.lastActivityAt ?? 0,
    wait?.since ?? 0,
  );
  for (const id of wait?.childIds ?? []) {
    const child = runs.get(id);
    if (child) since = Math.max(since, child.lastActivityAt ?? child.endedAt ?? child.createdAt);
  }
  if (now - since < workQuietMs) return;
  return {
    kind: wait ? 'child' : 'silent',
    turnId,
    since,
    requestId: wait?.requestId,
    childIds: wait?.childIds,
  };
}

// Observe only the active turn. The transaction below rechecks ownership after async reads.
export function planRunChecks(
  data: WorkData,
  runs: Map<string, SceneTask>,
  observed: Map<string, SceneTask>,
  unavailable: Set<WorkData['pending'][number]>,
  nativeRequests: NativeRequests | undefined,
) {
  const now = Date.now();
  const changes = new Map<string, (current: WorkItem) => void>();
  for (const item of data.items) {
    const active = item.activeRun;
    if (!active || item.stage !== 'in_progress') continue;
    const { taskId, submittedAt, check: previous } = active;
    const pending = data.pending.find(
      (row) =>
        row.taskId === taskId && (submittedAt === undefined || row.submittedAt === submittedAt),
    );
    const task = observed.get(taskId);
    const at = pending?.submittedAt ?? submittedAt ?? 0;
    const offline = pending && unavailable.has(pending);
    if (!task && !offline) continue;
    const check: WorkRunCheck | undefined = offline
      ? { kind: 'offline', since: at, turnId: pending.expectedTurn }
      : task?.status === 'running'
        ? runCheck(item, task, runs, at, now)
        : undefined;
    const input = check?.kind === 'input' ? task?.waiting : undefined;
    // A failed session lookup can leave the original RPC and its partial answers intact.
    const liveRequest = offline ? nativeRequests?.waiting(taskId, pending.expectedTurn) : input;
    const expired =
      item.questions?.filter(
        (q) =>
          q.resume?.native &&
          !q.resume.native.expired &&
          !q.resume.resumedTaskId &&
          !sameRequest(q, liveRequest),
      ) ?? [];
    const added =
      input?.questions?.filter(
        (row) =>
          !item.questions?.some(
            (q) => sameRequest(q, input) && q.resume?.native?.questionId === row.id,
          ),
      ) ?? [];
    const changed =
      previous?.kind !== check?.kind ||
      previous?.since !== check?.since ||
      previous?.turnId !== check?.turnId ||
      previous?.requestId !== check?.requestId;
    if (!changed && !expired.length && !added.length) continue;
    changes.set(item.id, (current) => {
      const run = current.activeRun;
      if (
        current.stage !== 'in_progress' ||
        run?.taskId !== taskId ||
        run.submittedAt !== submittedAt
      )
        return;
      if (changed) {
        if (check) run.check = check;
        else {
          delete run.check;
          run.idleSince = now;
        }
      }
      for (const question of expired) {
        const saved = current.questions?.find((q) => q.id === question.id);
        if (!saved?.resume?.native || saved.resume.resumedTaskId || saved.resume.native.expired)
          continue;
        expireNativeRequest(current, saved.resume.native);
      }
      const sceneId = pending?.sceneId || workRunScene(current, taskId);
      if (input && sceneId)
        for (const row of added) {
          (current.questions ??= []).push({
            id: randomUUID(),
            prompt: row.prompt,
            options: row.options,
            status: 'open',
            resume: {
              sceneId,
              taskId,
              submittedAt,
              native: {
                turnId: input.turnId,
                requestId: input.requestId,
                questionId: row.id,
                optionsOnly: row.optionsOnly,
                descriptions: row.descriptions,
              },
            },
          });
        }
    });
  }
  return changes;
}

function notification(ctx: WorkState, endpoint: string, item: WorkItem, data: WorkData) {
  if (
    item.stage === 'cancelled' ||
    item.stage === 'done' ||
    ctx.startingItems.has(endpoint + ':' + item.id)
  )
    return;
  // An explicitly assigned Being review is independent of routine completion notifications.
  const rule = item.handoff;
  const followUp = rule?.callback?.followUp;
  const dispatch = followUp && workDispatchStatus(item);
  if (
    rule &&
    followUp &&
    (!dispatch || dispatch === 'failed') &&
    beingReviewState(item, data.items) === 'due'
  ) {
    if (awaitingResult(item, data) || workRunQuestions(item).length) return;
    const delivery = workLatestDelivery(item)!;
    return {
      key: ['review', item.id, delivery.resultId, followUp.planVersion],
      body: {
        kind: 'review',
        scene_id: rule.sceneId,
        task_id: delivery.taskId,
        result_id: delivery.resultId,
        plan_version: followUp.planVersion,
      },
      receipt: followUp.receipt,
      record(receipt: WorkCallbackReceipt) {
        followUp.receipt = { ...receipt, deliveredAt: receipt.delivered ? Date.now() : undefined };
      },
    };
  }
  if (item.notifyBeing === false) return;
  const launch = item.launches?.at(-1);
  const recovery = launch?.recovery;
  if (launch && recovery && launchStatus(ctx, endpoint, item).status === 'unconfirmed') {
    return {
      key: ['unconfirmed', launch.id, recovery.key],
      body: {
        kind: 'unconfirmed',
        scene_id: recovery.sourceSceneId || launch.sceneId,
        launch_id: launch.id,
        since: recovery.submittedAt,
      },
      receipt: recovery.checkCallback,
      record(receipt: WorkCallbackReceipt) {
        recovery.checkCallback = receipt;
      },
    };
  }
  const active = item.activeRun;
  const check = active?.check;
  if (!active || !check || item.stage !== 'in_progress') return;
  const pending = data.pending.find(
    (row) =>
      row.taskId === active.taskId &&
      (active.submittedAt === undefined || row.submittedAt === active.submittedAt),
  );
  return {
    key: [
      check.kind,
      active.taskId,
      active.submittedAt,
      check.turnId,
      check.requestId,
      check.since,
    ],
    body: {
      kind: check.kind,
      scene_id: pending?.sceneId || workRunScene(item),
      task_id: active.taskId,
      turn_id: check.turnId,
      since: check.since,
    },
    receipt: check.callback,
    record(receipt: WorkCallbackReceipt) {
      check.callback = receipt;
    },
  };
}

export async function publishRunChecks(ctx: WorkState, runtime: WorkEndpoint, data: WorkData) {
  const { endpoint } = runtime;
  const scenes = ctx.host.sceneIds();
  const due = data.items
    .flatMap((item) => {
      const notice = notification(ctx, endpoint, item, data);
      if (!notice?.body.scene_id || !scenes.includes(notice.body.scene_id)) return [];
      const { receipt } = notice;
      if (receipt && (receipt.delivered || !receipt.retryAt || receipt.retryAt > Date.now()))
        return [];
      return [{ itemId: item.id, key: JSON.stringify(notice.key), body: notice.body }];
    })
    .slice(0, 10);
  if (!due.length) return;
  const replies = await Promise.all(
    due.map(async ({ itemId, key, body }) => {
      const receipt = await sendPortalCallback(ctx, runtime, '/api/work/checks', {
        item_id: itemId,
        event_id: itemId + ':check:' + createHash('sha256').update(key).digest('hex'),
        ...body,
      });
      return { itemId, key, receipt };
    }),
  );
  await ctx.items.update(endpoint, (current) => {
    for (const { itemId, key, receipt } of replies) {
      const item = current.items.find((row) => row.id === itemId);
      const notice = item && notification(ctx, endpoint, item, current);
      if (notice && JSON.stringify(notice.key) === key) notice.record(receipt);
    }
  });
}
