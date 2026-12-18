import {
  submittedWorkSplits,
  type SubmittedWorkSplit,
  type WorkSceneProgress,
} from '../../../shared/work/split';
import { workTaskReferences } from '../../shared/lib/navigation';
import { composerWorkReferences } from '../services/composer-command-context';
import type { ChatItem, Message } from './chat';
import type { Run, MessageScene } from '../../shared/models/chat-activity';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent/tasks';

import { workLaunchSession } from '../../../shared/work/view';

/** Keep the latest proposal in each scene available across follow-up questions. Shared proposals are submitted from the main scene. */
export function submittedPlanReceipts(items: ChatItem[], mainSceneId?: string) {
  const proposals = new Map<string, string>();
  const receipts = new Map<string, SubmittedWorkSplit[]>();
  for (const item of items) {
    if (item.kind !== 'message' || item.queued) continue;
    const scene = item.sceneId || (item.role === 'being' ? mainSceneId : undefined) || '';
    if (item.role === 'being' && item.text.includes('```work-plan')) proposals.set(scene, item.id);
    if (item.role !== 'user') continue;
    const proposal = proposals.get(scene);
    if (!proposal) continue;
    const splits = submittedWorkSplits(item.text);
    if (splits.length) {
      receipts.set(proposal, splits);
      proposals.delete(scene);
    }
  }
  return receipts;
}

/** Keep the wire text intact for history matching; separate Desktop metadata only for presentation. */
export function splitSchedulingHint(text: string) {
  // i18n-ignore: Historical scheduling envelope stored by Heart.
  const marker = '\n\n[Desktop 场景调度提示]\n';
  // i18n-ignore: Closing marker for the same envelope.
  const end = '\n[/Desktop 场景调度提示]';
  const start = text.lastIndexOf(marker);
  if (start < 0 || !text.endsWith(end)) return { text, hint: '' };
  const hint = text.slice(start + marker.length, -end.length);
  // i18n-ignore: Identify only scheduler-generated metadata in saved messages.
  if (
    !hint.startsWith('当前输入属于 scene_id=') ||
    !hint.includes('本客户端其他场景尚在处理或等待回复：')
  )
    return { text, hint: '' };
  return { text: text.slice(0, start), hint };
}

/** Attach delegated tasks to the run, or retain a disclosure for history that has no run.
 * Rebuild both views from the ledger without changing wire messages or chat history.
 */
export function withScheduling(
  items: ChatItem[],
  tasks: SceneTask[],
  currentScene?: MessageScene,
  progress?: WorkSceneProgress | null,
): ChatItem[] {
  const users = items.filter(
    (item): item is Message => item.kind === 'message' && item.role === 'user',
  );
  // Most turns have no scheduling metadata. Avoid matching every historical
  // run to a user (and allocating another timeline) on each streamed frame.
  if (!tasks.length && !users.some((user) => splitSchedulingHint(user.text).hint)) return items;
  const owner = (sceneId: string | undefined, at: number) => {
    const scope = sceneId || currentScene?.sceneId;
    let latest: Message | undefined;
    for (const user of users) {
      if ((scope && user.sceneId !== scope) || user.createdAt == null || user.createdAt > at)
        continue;
      if (!latest || user.createdAt > latest.createdAt!) latest = user;
    }
    return latest;
  };
  const groups = new Map<
    string,
    { user: Message; hint: string; tasks: SceneTask[]; run?: Run; replies: Message[] }
  >();
  const explicitDispatches = new Map<string, Message>();
  const launchKeys = new Map(
    progress?.targets.flatMap(
      (task) =>
        task.launchReferences?.map(
          (launch) => [launch.taskId, task.id + ':' + launch.requestId] as const,
        ) || [],
    ),
  );
  if (launchKeys.size)
    for (const user of users) {
      if (user.sceneId !== currentScene?.sceneId) continue;
      for (const reference of composerWorkReferences(user.text)) {
        if (reference.kind !== 'run') continue;
        const key = reference.id + ':' + reference.value;
        if (!explicitDispatches.has(key)) explicitDispatches.set(key, user);
      }
    }
  for (const user of users)
    groups.set(user.id, {
      user,
      hint: splitSchedulingHint(user.text).hint,
      tasks: [],
      replies: [],
    });
  for (const task of tasks) {
    if (!task.sceneId && task.endedAt) continue; // Historical unscoped tasks require an exact ID in a reply.
    const managed = workLaunchSession.test(task.session || '');
    // Work owns its launch record. A delayed start cannot attach itself to the
    // next unrelated turn merely because that turn precedes the executor's timestamp.
    const launch = task.sceneId === currentScene?.sceneId ? launchKeys.get(task.id) : undefined;
    const user = managed
      ? launch && explicitDispatches.get(launch)
      : owner(task.sceneId, task.createdAt);
    if (user) groups.get(user.id)!.tasks.push(task);
  }
  const replacements = new Map<string, Message | Run>();
  const unscoped = new Map(
    tasks.filter((task) => !task.sceneId && task.endedAt).map((task) => [task.id, task]),
  );
  const precedingUsers = new Map<string | undefined, Message>();
  for (const item of items) {
    if (item.kind === 'message' && item.role === 'user') precedingUsers.set(item.sceneId, item);
    if (item.kind === 'message' && item.role === 'being' && !item.streaming && !item.interim) {
      const user = precedingUsers.get(item.sceneId);
      if (user) groups.get(user.id)!.replies.push(item);
      // Older launches can lack a scene. Only offer details for exact IDs in a reply.
      if (item.sceneId && unscoped.size && item.text.includes('sub_')) {
        const named = (item.text.match(/\bsub_[\w-]+\b/g) || []).flatMap((id) => {
          const task = unscoped.get(id);
          if (!task) return [];
          unscoped.delete(id);
          return [task];
        });
        if (named.length) {
          const group = user && groups.get(user.id);
          if (group) group.tasks.push(...named);
          else replacements.set(item.id, { ...item, subagentReceipts: named });
        }
      }
    }
    if (item.kind !== 'run' || item.autonomousOrigin) continue;
    // Run timers can start before the server timestamps the user message.
    // The transcript's scene/turn order keeps that run with its actual bubble.
    const user = precedingUsers.get(item.sceneId);
    const group = user && groups.get(user.id);
    if (group && !group.run) group.run = item;
  }
  for (const group of groups.values()) {
    if (group.run) {
      if (group.hint || group.tasks.length)
        replacements.set(group.run.id, {
          ...group.run,
          scheduling: { hint: group.hint, tasks: group.tasks },
        });
      continue;
    }
    const receipts = group.tasks.filter((task) => {
      if (!task.sceneId) return true;
      if (!task.endedAt) return isActiveTaskStatus(task.status);
      return (
        task.callback &&
        task.callback !== 'suppressed' &&
        !workLaunchSession.test(task.session || '') &&
        !(
          task.callback === 'sent' &&
          group.replies.some(
            (reply) =>
              task.resultPreview &&
              (reply.createdAt ?? 0) >= task.endedAt! &&
              reply.text.includes(task.resultPreview),
          )
        )
      );
    });
    if (receipts.length) {
      const anchor = group.replies[0] || group.user;
      replacements.set(anchor.id, { ...anchor, subagentReceipts: receipts });
    }
  }
  return items.map((item) => replacements.get(item.id) || item);
}

/** A plan confirmation or a task addressed in this conversation owns the dock.
 * Scene-wide progress also contains older and independently running Work items. */
export function currentWorkContext(
  progress: WorkSceneProgress,
  items: ChatItem[],
  sceneId?: string,
) {
  const latest = progress.records.at(-1);
  let reference: string | undefined;
  let stepIds: string[] | undefined;
  let replyIds: string[] = [];
  let nextTurnAt = Infinity;
  let messageId: string | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const message = items[i];
    if (message.kind !== 'message' || message.sceneId !== sceneId || message.queued) continue;
    if (latest && message.createdAt !== undefined && message.createdAt < latest.at) break;
    // An unconfirmed plan owns the conversation until Work records its creation.
    if (message.role === 'being' && /^```work-plan\s*$/m.test(message.text)) return null;
    if (message.streaming) continue;
    if (
      message.role === 'being' &&
      (message.text.includes('work_') || message.text.includes('goal_'))
    ) {
      replyIds = workTaskReferences(message.text)
        .map((ref) => ref.id)
        .concat(replyIds);
    }
    if (message.role !== 'user') continue;
    const addressed = composerWorkReferences(message.text).find((ref) =>
      progress.targets.some((task) => task.id === ref.id),
    );
    // Explicit references take priority over historical links and title matches.
    if (addressed) {
      reference = addressed.id;
      messageId = message.id;
      break;
    }
    if (message.historySeq) {
      const linked = progress.targets.filter((target) =>
        target.chatUpdates?.some(
          (source) => source.sceneId === sceneId && source.seq === message.historySeq,
        ),
      );
      if (linked.length === 1) {
        reference = linked[0].id;
        messageId = message.id;
        break;
      }
    }
    // An additional round can name an existing goal while Being chooses every task title.
    if (message.createdAt !== undefined) {
      const requestedAt = message.createdAt;
      const goals = progress.targets.filter(
        (target) =>
          target.id.startsWith('goal_') &&
          target.createdAt < requestedAt &&
          message.text.includes(target.title),
      );
      if (goals.length === 1) {
        const goal = goals[0];
        const steps = progress.targets.filter(
          (target) =>
            (target.goalId === goal.id || target.goalIds?.includes(goal.id)) &&
            (!target.sourceSceneId || target.sourceSceneId === sceneId) &&
            target.createdAt >= requestedAt &&
            target.createdAt < nextTurnAt,
        );
        if (steps.length)
          return {
            id: goal.id,
            record: undefined,
            messageId: message.id,
            stepIds: steps.map((step) => step.id),
          };
      }
    }
    // A direct creation without a plan can be identified by Being's receipt for this turn.
    const requestedAt = message.createdAt ?? Infinity;
    const created = replyIds
      .map((id) => progress.targets.find((target) => target.id === id))
      .find((target) => target && target.createdAt >= requestedAt);
    reference = created?.id;
    // A reply can link just the first task of a goal created by this same request.
    const source = created?.chatSource;
    if (
      created &&
      source &&
      source.sceneId === sceneId &&
      (!message.historySeq || message.historySeq === source.seq) &&
      created.createdAt < nextTurnAt
    ) {
      const sameTurn = progress.targets.filter(
        (row) =>
          row.chatSource?.sceneId === source.sceneId &&
          row.chatSource.seq === source.seq &&
          row.createdAt >= requestedAt &&
          row.createdAt < nextTurnAt,
      );
      const goals = sameTurn.filter((row) => row.id.startsWith('goal_'));
      if (
        goals.length === 1 &&
        (created.goalId === goals[0].id || created.goalIds?.includes(goals[0].id))
      )
        reference = goals[0].id;
      // A single request can register several independent to-dos without a plan.
      if (!goals.length && sameTurn.length > 1) stepIds = sameTurn.map((row) => row.id);
    }
    if (!reference && message.createdAt !== undefined) {
      // A direct request can name its task before Being returns a clickable receipt.
      const requestedAt = message.createdAt;
      const named = progress.targets.filter(
        (target) =>
          target.id.startsWith('work_') &&
          target.createdAt >= requestedAt &&
          target.createdAt < nextTurnAt &&
          message.text.includes(target.title),
      );
      if (named.length === 1) reference = named[0].id;
    }
    if (reference) {
      messageId = message.id;
      break;
    }
    nextTurnAt = message.createdAt ?? nextTurnAt;
    replyIds = [];
  }
  const record = reference
    ? [...progress.records].reverse().find((row) => row.targets.some((t) => t.id === reference))
    : latest;
  return record
    ? { id: record.id, record, messageId }
    : reference
      ? { id: reference, record: undefined, messageId, stepIds }
      : undefined;
}
