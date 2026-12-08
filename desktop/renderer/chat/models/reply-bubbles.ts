import type { ChatItem, Message, Run } from './chat';
import { isImageGenerationText } from '../../../shared/image-generation';
import { MESSAGE_GROUP_GAP_MS } from './scenes';

/** Older history can carry a scene and timestamp without identifying the sender's trigger. */
export function inferredPushMessages(items: ChatItem[], sceneId: string): Set<string> {
  const pushes = new Set<string>();
  let hasUserTurn = false;
  let lastAnswerAt: number | undefined;

  for (const item of items) {
    if (item.kind !== 'message' || item.sceneId !== sceneId || item.queued) continue;
    if (item.role === 'user') {
      hasUserTurn = !!item.historySeq;
      lastAnswerAt = undefined;
      continue;
    }
    if (!hasUserTurn || item.role !== 'being' || item.proactive === true) continue;
    if (!item.historySeq || !item.createdAt || item.streaming || item.interim || item.historyContentError) {
      lastAnswerAt = undefined;
      continue;
    }
    // Only a distinct archived answer after a closed reply can be inferred.
    // Keep this as a display hint so uncertain history cannot affect reply matching.
    if (item.proactive === undefined && lastAnswerAt !== undefined &&
        item.createdAt - lastAnswerAt > MESSAGE_GROUP_GAP_MS) pushes.add(item.id);
    lastAnswerAt = item.createdAt;
  }
  return pushes;
}

/** Quiet mode has one typing indicator per scene; streamed text is its own progress. */
export function quietProgressRuns(items: ChatItem[]): Set<string> {
  const latestMessages = new Map<string, Message>();
  const latestRuns = new Map<string, string>();
  const stopNotices = new Set<string>();
  for (const item of items) {
    const scene = item.sceneId || '';
    if (item.kind === 'message' && (item.role === 'user' || item.role === 'being')) latestMessages.set(scene, item);
    if (item.kind === 'message' && item.notice === 'stop' && item.statusRunId) stopNotices.add(item.statusRunId);
    if (item.kind === 'run' && !item.end && !['error', 'timeout', 'stopped'].includes(item.status || item.outcome || '')) latestRuns.set(scene, item.id);
  }
  return new Set([...latestRuns].flatMap(([scene, id]) => {
    const message = latestMessages.get(scene);
    return stopNotices.has(id) || (message?.role === 'being' && message.streaming) ? [] : [id];
  }));
}

/** Show activity above its reply, or after the question and interim commentary while waiting. */
export function placeReplyActivity(items: ChatItem[]): ChatItem[] {
  if (!items.some(item => item.kind === 'run' && item.progressMessageId)) return items;
  const messages = new Map<string, Message>();
  for (const item of items) {
    if (item.kind !== 'message') continue;
    messages.set(item.id, item);
    for (const id of item.sourceMessageIds || []) messages.set(id, item);
  }
  const activity = new Map<Message, Run[]>();
  const remaining = items.filter(item => {
    if (item.kind === 'run' && item.progressMessageId) {
      const message = messages.get(item.progressMessageId);
      if (message) {
        const runs = activity.get(message) || [];
        runs.push(item);
        activity.set(message, runs);
        return false;
      }
    }
    return true;
  });
  const timeline: ChatItem[] = [];
  for (const item of remaining) {
    const runs = item.kind === 'message' ? activity.get(item) : undefined;
    if (runs && item.kind === 'message' && item.role === 'being' && !item.interim) {
      for (const run of runs) if (!run.progressAfterMessage) timeline.push(run);
      timeline.push(item);
      for (const run of runs) if (run.progressAfterMessage) timeline.push(run);
    } else {
      timeline.push(item);
      if (runs) timeline.push(...runs);
    }
  }
  return timeline;
}

/** A durable fragment may be displayed inside a combined reply bubble. */
export function historyTargetBubble(items: ChatItem[], timeline: ChatItem[], seq: number): Message | undefined {
  const source = items.find((item): item is Message => item.kind === 'message' && item.historySeq === seq);
  return source && timeline.find((item): item is Message => item.kind === 'message' &&
    (item.id === source.id || !!item.sourceMessageIds?.includes(source.id)));
}

/** Keep durable fragments intact; only combine adjacent speech from one reply. */
export function replyBubbles(items: ChatItem[]): ChatItem[] {
  const result: ChatItem[] = [];
  for (const item of items) {
    const previous = result.at(-1);
    if (item.kind === 'message' && item.role === 'being' && item.replyId &&
        previous?.kind === 'message' && previous.role === 'being' &&
        !previous.historyContentError && !item.historyContentError &&
        !isImageGenerationText(previous.text) && !isImageGenerationText(item.text) &&
        previous.replyId === item.replyId &&
        previous.proactive === item.proactive &&
        (!previous.sceneId || !item.sceneId || previous.sceneId === item.sceneId)) {
      const combined: Message = {
        ...previous,
        sceneId: previous.sceneId || item.sceneId,
        sceneLabel: previous.sceneLabel || item.sceneLabel,
        text: `${previous.text}\n\n${item.text}`,
        streaming: item.streaming,
        interim: item.interim,
        persistedFrom: item.persistedFrom,
        sourceMessageIds: [...(previous.sourceMessageIds || [previous.id]), item.id],
        connectorRecords: item.connectorRecords ? [...(previous.connectorRecords ?? []), ...item.connectorRecords] : previous.connectorRecords,
      };
      result[result.length - 1] = combined;
    } else result.push(item);
  }
  return result;
}
