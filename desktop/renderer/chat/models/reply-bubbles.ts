import type { ChatItem, Message } from './chat';
import type { Run } from '../../shared/models/chat-activity';
import { isFeedbackText } from '../../../shared/chat/feedback';
import { isImageGenerationText } from '../../../shared/files/generation';
import { MESSAGE_GROUP_GAP_MS } from './scenes';
import { savedReplyFor, streamCompletion } from './being-reply';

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
    if (
      !item.historySeq ||
      !item.createdAt ||
      item.streaming ||
      item.interim ||
      item.historyContentError
    ) {
      lastAnswerAt = undefined;
      continue;
    }
    // Only a distinct archived answer after a closed reply can be inferred.
    // Keep this as a display hint so uncertain history cannot affect reply matching.
    if (
      item.proactive === undefined &&
      lastAnswerAt !== undefined &&
      item.createdAt - lastAnswerAt > MESSAGE_GROUP_GAP_MS
    )
      pushes.add(item.id);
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
    if (item.kind === 'message' && (item.role === 'user' || item.role === 'being'))
      latestMessages.set(scene, item);
    if (item.kind === 'message' && item.notice === 'stop' && item.statusRunId)
      stopNotices.add(item.statusRunId);
    if (
      item.kind === 'run' &&
      !item.end &&
      !['error', 'timeout', 'stopped'].includes(item.status || item.outcome || '')
    )
      latestRuns.set(scene, item.id);
  }
  return new Set(
    [...latestRuns].flatMap(([scene, id]) => {
      const message = latestMessages.get(scene);
      return stopNotices.has(id) || (message?.role === 'being' && message.streaming) ? [] : [id];
    }),
  );
}

export function isReplyActivity(run: Run, reply: Message) {
  const id = run.progressMessageId;
  return !!id && (id === reply.id || reply.sourceMessageIds?.includes(id));
}

/** Keep activity above its reply, or after the question before a reply arrives. */
export function placeReplyActivity(items: ChatItem[]): ChatItem[] {
  if (!items.some((item) => item.kind === 'run' && item.progressMessageId)) return items;
  const messages = new Map<string, Message>();
  for (const item of items) {
    if (item.kind !== 'message') continue;
    messages.set(item.id, item);
    for (const id of item.sourceMessageIds || []) messages.set(id, item);
  }
  const activity = new Map<Message, Run[]>();
  const remaining = items.filter((item) => {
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
    if (runs && item.kind === 'message' && item.role === 'being') {
      timeline.push(...runs, item);
    } else {
      timeline.push(item);
      if (runs) timeline.push(...runs);
    }
  }
  return timeline;
}

/** A durable fragment may be displayed inside a combined reply bubble. */
export function historyTargetBubble(
  items: ChatItem[],
  timeline: ChatItem[],
  seq: number,
): Message | undefined {
  const source = items.find(
    (item): item is Message => item.kind === 'message' && item.historySeq === seq,
  );
  return (
    source &&
    timeline.find(
      (item): item is Message =>
        item.kind === 'message' &&
        (item.id === source.id || !!item.sourceMessageIds?.includes(source.id)),
    )
  );
}

/** Keep durable fragments intact; only combine adjacent speech from one reply. */
export function replyBubbles(items: ChatItem[]): ChatItem[] {
  const result: ChatItem[] = [];
  let covered: Set<ChatItem> | undefined;
  for (const item of items) {
    // Keep the live row until the writer settles. A later tool event may
    // still turn this fragment into a separate progress message.
    if (item.kind === 'message' && item.streaming) {
      const saved = streamCompletion(items, item);
      if (saved) (covered ??= new Set()).add(saved);
    } else if (
      item.kind === 'message' &&
      item.replyId === item.id &&
      !item.interim &&
      !item.uncertainBoundary
    ) {
      // A late partial may cover just the prefix of an already completed
      // live answer. Hide the duplicate without treating it as a receipt.
      const partial = savedReplyFor(items, item, 'partial');
      if (partial?.text && item.text.startsWith(partial.text)) (covered ??= new Set()).add(partial);
    }
    const previous = result.at(-1);
    if (
      item.kind === 'message' &&
      item.role === 'being' &&
      item.replyId &&
      previous?.kind === 'message' &&
      previous.role === 'being' &&
      !previous.historyContentError &&
      !item.historyContentError &&
      !isFeedbackText(previous.text) &&
      !isFeedbackText(item.text) &&
      !isImageGenerationText(previous.text) &&
      !isImageGenerationText(item.text) &&
      previous.replyId === item.replyId &&
      previous.proactive === item.proactive &&
      (!previous.sceneId || !item.sceneId || previous.sceneId === item.sceneId)
    ) {
      const combined: Message = {
        ...previous,
        archived: previous.archived || item.archived,
        sceneId: previous.sceneId || item.sceneId,
        sceneLabel: previous.sceneLabel || item.sceneLabel,
        text: `${previous.text}\n\n${item.text}`,
        streaming: item.streaming,
        interim: item.interim,
        persistedFrom: item.persistedFrom,
        sourceMessageIds: [...(previous.sourceMessageIds || [previous.id]), item.id],
        connectorRecords: item.connectorRecords
          ? [...(previous.connectorRecords ?? []), ...item.connectorRecords]
          : previous.connectorRecords,
      };
      result[result.length - 1] = combined;
    } else result.push(item);
  }
  return covered ? result.filter((item) => !covered.has(item)) : result;
}

// i18n-data: Detect message tone from the original text regardless of the interface language.
const keywords = {
  warm: [
    '❤',
    '🌸',
    '😊',
    '感谢',
    '谢谢',
    '爱',
    '亲',
    '温暖',
    '开心',
    '幸福',
    '抱',
    'love',
    '喜欢',
    '美',
    '感动',
    '陪',
    '一起',
  ],
  cool: [
    '代码',
    'code',
    'bug',
    'error',
    'config',
    'deploy',
    'server',
    'port',
    'api',
    'curl',
    'ssh',
    'debug',
    '修',
    '报错',
  ],
  deep: [
    '意识',
    '存在',
    '灵魂',
    '自由',
    '连接',
    '本源',
    '觉察',
    '感受',
    '活着',
    'consciousness',
    '缝隙',
    '呼吸',
    '梦',
  ],
  bright: ['哈哈', '😂', '🤣', '笑', '牛逼', 'nb', '爽', '振奋', '！！', '666'],
};

/** The last six completed replies determine the conversation glow. */
export function messageMood(texts: string[]) {
  type Mood = keyof typeof keywords | 'neutral';
  const counts = new Map<Mood, number>();
  for (const text of texts) {
    const lower = text.toLowerCase();
    let best: Mood = 'neutral',
      score = 0;
    for (const [name, words] of Object.entries(keywords)) {
      const hits = words.filter((word) => lower.includes(word)).length;
      if (hits > score) {
        score = hits;
        best = name as keyof typeof keywords;
      }
    }
    counts.set(best, (counts.get(best) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || 'neutral';
}

// The transcript and the chat index must agree on which system notices
// belong to a visible reply, including a reply built from several segments.
export function groupVisibleMessages(visibleItems: ChatItem[]) {
  const visibleBubbleIds = new Set(
    visibleItems.flatMap((item) =>
      item.kind === 'message' && item.role !== 'system' ? item.sourceMessageIds || [item.id] : [],
    ),
  );
  const bubbleNotices = new Map<string, Message[]>();
  const attachedNoticeIds = new Set<string>();
  for (const item of visibleItems) {
    if (
      item.kind !== 'message' ||
      item.role !== 'system' ||
      !item.statusMessageId ||
      !visibleBubbleIds.has(item.statusMessageId)
    )
      continue;
    const notices = bubbleNotices.get(item.statusMessageId) || [];
    notices.push(item);
    bubbleNotices.set(item.statusMessageId, notices);
    attachedNoticeIds.add(item.id);
  }
  const visibleTimeline = attachedNoticeIds.size
    ? visibleItems.filter((item) => !attachedNoticeIds.has(item.id))
    : visibleItems;
  return { visibleItems, visibleTimeline, attachedNoticeIds, bubbleNotices };
}
