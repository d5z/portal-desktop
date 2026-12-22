import { useCallback, useContext, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatHost } from '../../shared/services/chat-host';
import { feedbackCardKey, feedbackSubmitted } from '../../shared/services/feedback-status';
import { ChatFeedback } from '../../shared/components/chat-host';
import { Icon } from '../../shared/icons/icon';
import { t } from '../../locales/feedback';
import { t as common } from '../../shared/locales/common';
import type { ChatItem, ChatState } from '../models/chat';
import { feedbackReplies, type FeedbackReply } from '../models/feedback-drafts';
import styles from './feedback-draft.module.scss';

export function useFeedbackEditor(state: ChatState, items: ChatItem[], scope: string) {
  const active = useContext(ChatFeedback);
  const edit = state.isMainChat ? state.host?.actions.editFeedbackDraft : undefined;
  const { sceneId } = state.currentScene;
  const replies = useMemo(
    () => (edit && sceneId ? feedbackReplies(items, sceneId) : undefined),
    // Only settled text and structural changes affect the card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [edit, sceneId, state.historyRevision],
  );
  const replyId = edit ? active.replyId : undefined;
  const cardKey = (reply: FeedbackReply | undefined) =>
    feedbackCardKey(
      active.accountId,
      active.beingId || scope,
      state.historyEpoch,
      sceneId,
      reply?.historySeq,
    );
  // Preserve the form during virtual row recycling.
  const [host] = useState(() => document.createElement('div'));
  const mount = useCallback(
    (slot: HTMLDivElement | null) => {
      if (slot) slot.appendChild(host);
    },
    [host],
  );
  const form =
    replyId && active.form && createPortal(active.form(cardKey(replies?.get(replyId))), host);
  return { edit, replies, replyId, mount, form, cardKey };
}

export function FeedbackDraft({
  id,
  reply,
  edit,
  mount,
  cardKey,
}: {
  cardKey?: string;
  mount?: (slot: HTMLDivElement | null) => void;
  id: string;
  reply: FeedbackReply;
  edit: NonNullable<ChatHost['actions']['editFeedbackDraft']>;
}) {
  const active = useContext(ChatFeedback);
  if (cardKey && feedbackSubmitted(cardKey))
    return (
      <section className={`content ${styles.submitted}`} role="status" data-feedback-submitted="">
        <span>
          <Icon name="chat-check" width="16" height="16" /> {t('success')}
        </span>
      </section>
    );
  const description = reply.draft?.description ?? reply.legacy ?? reply.notes;
  const history = !mount && !reply.streaming;
  return (
    <section className={`content ${styles.card}`} data-chat-feedback-history={history || undefined}>
      <header className={styles.title}>
        <Icon name="lucide-message-circle-question-mark" width="17" height="17" />
        <strong role="status">{reply.streaming ? t('drafting') : common('feedback')}</strong>
        {history && (
          <button
            type="button"
            disabled={!!active.replyId}
            onClick={() => edit(id, description, reply.draft?.category)}
          >
            {t('editFeedback')}
          </button>
        )}
      </header>
      {mount && <div ref={mount} data-feedback-slot="" />}
      {history && <div className={styles.summary}>{description || t('manual')}</div>}
    </section>
  );
}
