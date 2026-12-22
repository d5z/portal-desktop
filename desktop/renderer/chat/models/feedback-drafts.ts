import {
  isFeedbackText,
  parseFeedbackDraft,
  type FeedbackDraft,
} from '../../../shared/chat/feedback';
import type { ChatItem } from './chat';
import { feedbackCommandDraft } from './composer-commands';

export type FeedbackReply = {
  notes: string;
  historySeq?: number;
  draft?: FeedbackDraft;
  legacy?: string;
  streaming?: boolean;
};

// A valid receipt can be restored even if its user message is on an earlier history page.
// Pair older plain-text replies only with a /feed turn in the same conversation.
export function feedbackReplies(items: ChatItem[], sceneId: string) {
  const replies = new Map<string, FeedbackReply>();
  let notes: string | undefined;
  for (const item of items) {
    if (item.kind !== 'message' || item.sceneId !== sceneId || item.queued) continue;
    if (item.role === 'user') {
      notes = item.retry ? undefined : feedbackCommandDraft(item.text);
      continue;
    }
    if (item.notice) notes = undefined;
    if (item.role !== 'being' || item.proactive || item.interim) continue;
    const request = notes;
    notes = undefined;
    if (item.historyContentError || item.persistedFrom === 'partial') continue;
    if (item.streaming) {
      if (request !== undefined || item.feedbackDraftId)
        replies.set(item.id, { notes: request ?? '', streaming: true });
      continue;
    }
    const draft = parseFeedbackDraft(item.text);
    if (draft) replies.set(item.id, { notes: request ?? '', draft, historySeq: item.historySeq });
    else if (request !== undefined || item.feedbackDraftId || isFeedbackText(item.text)) {
      const legacy = /^\s*(?:[\[{]|```)/.test(item.text)
        ? undefined
        : feedbackSuggestion(item.text);
      replies.set(item.id, { notes: request ?? '', legacy, historySeq: item.historySeq });
    }
  }
  return replies;
}

function feedbackSuggestion(text: string) {
  const body = text.trim().replace(/\*\*(.+?)\*\*/g, '$1');
  if (
    !body ||
    /^[^\n]*[?？]$/u.test(body) ||
    /^(?:你想反馈|What would you like to report)[^\n]*[?？]/iu.test(body)
  )
    return;
  return body;
}
