import { useMemo, type ReactNode } from 'react';
import { HOME_DEV } from '../../../shared/home/api';
import { FeedbackForm } from '../../home/components/feedback-dialog';
import { ChatFeedback } from '../../shared/components/chat-host';
import { useModel } from '../../shared/hooks/use-model';
import type { AppModel } from '../models/app';

export function FeedbackProvider({ app, children }: { app: AppModel; children: ReactNode }) {
  const { feedback: entry, homeState } = useModel(app);
  const owner = useMemo(
    () => ({ accountId: homeState?.accountId, beingId: homeState?.chatBeingId }),
    [homeState?.accountId, homeState?.chatBeingId],
  );
  return (
    <ChatFeedback.Provider
      value={
        HOME_DEV && entry?.kind === 'draft'
          ? {
              ...owner,
              replyId: entry.replyId,
              form: (cardKey) => (
                <FeedbackForm
                  key={entry.replyId}
                  cardKey={cardKey}
                  api={app.api}
                  context={app.homeState?.authenticated ? app.homeState.contextVersion : undefined}
                  entry={entry}
                  onClose={() => {
                    app.closeFeedback();
                    document.getElementById('input')?.focus();
                  }}
                  signIn={() => {
                    app.closeFeedback();
                    void app.homeAction('login');
                  }}
                />
              ),
            }
          : owner
      }
    >
      {children}
    </ChatFeedback.Provider>
  );
}
