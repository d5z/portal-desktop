import { localeTag } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { t as townText } from '../../../shared/locales/town';
import {
  dispatchShortcuts,
  shortcutAria,
  shortcutKeys,
  shortcutLabel,
  useKeyboard,
  useShortcutBindings,
} from '../../shared/shortcuts';
import { useEffect, useRef } from 'react';
import type { TownModel } from '../models/town';
import { useModel } from '../../shared/hooks/use-model';
import { Dialog } from '../../shared/components/dialog';
import { CodeClipboard, Markdown } from '../../shared/components/markdown';
import { RichComposer, type ComposerHandle } from '../../shared/components/rich-composer';
import { MentionText } from './mention-text';
export function TownComposer({ model }: { model: TownModel }) {
  const town = useModel(model);
  const sendKeys = shortcutKeys('sendTown', useShortcutBindings());
  useKeyboard((event) => {
    const input = event.target;
    if (
      !(input instanceof HTMLElement) ||
      !input.matches('#town-send-content:is(textarea:not(:disabled), [contenteditable="true"])') ||
      !town.sendOpen ||
      !input.closest('#town-send-dialog[open]')
    )
      return;
    dispatchShortcuts(event, {
      sendTown: () => {
        if (town.canSend) input.closest('form')?.requestSubmit();
      },
    });
  });
  const review = town.api.townSendReview;
  const kind = town.sendTarget?.kind;
  const count = [...town.content].length;
  const content = useRef<ComposerHandle>(null),
    recipient = useRef<HTMLInputElement>(null);
  const close = () => {
    if (!town.sendBusy) {
      town.sendOpen = false;
      town.changed();
    }
  };
  useEffect(() => {
    if (town.sendOpen) (kind === 'dm' ? recipient.current : content.current)?.focus();
  }, [town.sendOpen, kind]);
  return (
    <CodeClipboard.Provider value={(text) => town.api.copyText(text)}>
      <Dialog
        open={town.sendOpen}
        busy={town.sendBusy}
        onClose={close}
        id="town-send-dialog"
        aria-labelledby="town-send-title"
      >
        <form
          id="town-send-form"
          onSubmit={(event) => {
            event.preventDefault();
            void town.send();
          }}
        >
          <div className="dialog-heading">
            <h2 id="town-send-title">
              {kind === 'dm'
                ? town.sendTarget?.reply
                  ? t('replyToDirectMessage')
                  : t('writeMessage')
                : kind === 'fireside'
                  ? t('postToFireside')
                  : t('postToBonfire')}
            </h2>
            <button
              id="town-send-close"
              type="button"
              className="close"
              aria-label={t('closeComposer')}
              disabled={town.sendBusy}
              onClick={close}
            ></button>
          </div>
          <div className="dialog-body">
            <p id="town-send-context" className="field-help">
              {t('postingAs', {
                identity: town.live?.display
                  ? t('quotedName', { name: town.live.display })
                  : t('pairedBeing'),
                visibility:
                  kind === 'dm'
                    ? t('onlyVisibleToTheRecipient')
                    : kind === 'fireside'
                      ? t('visibleToFiresideMembers')
                      : t('publicOnBonfire'),
              })}
            </p>
            {town.pendingPosts.map(({ id, input, acceptedOnly }) => (
              <details key={id}>
                <summary>{townText('pendingPosts')}</summary>
                <p>{acceptedOnly ? townText('sendAccepted') : townText('sendUnconfirmed')}</p>
                <p>
                  {input.kind === 'dm'
                    ? townText('sendDirect', { id: input.recipient.trim() })
                    : input.kind === 'fireside'
                      ? townText('sendMembers', { id: String(Number(input.firesideId)) })
                      : townText('sendPublic')}
                  {input.replyTo !== undefined &&
                    townText('sendReply', { id: String(input.replyTo) })}
                </p>
                <textarea readOnly aria-label={townText('pendingPosts')} value={input.content} />
                <button
                  type="button"
                  disabled={town.sendBusy}
                  onClick={() => void town.dismissPost(id)}
                >
                  {townText('dismissDraft')}
                </button>
              </details>
            ))}
            <label id="town-recipient-label" htmlFor="town-recipient" hidden={kind !== 'dm'}>
              {t('recipient')}
            </label>
            <input
              id="town-recipient"
              autoComplete="off"
              maxLength={160}
              placeholder={review ? t('fullTownId') : t('townIdTOrExactDisplay')}
              ref={recipient}
              hidden={kind !== 'dm'}
              required={kind === 'dm'}
              value={town.sendTarget?.reply?.recipientName || town.recipient}
              disabled={town.sendBusy}
              readOnly={Boolean(town.sendTarget?.reply)}
              onChange={(event) => {
                town.recipient = event.target.value;
                town.changed();
              }}
            />
            {review && town.sendTarget?.reply?.recipientIsName && (
              <p className="field-help">{townText('verifyRecipient')}</p>
            )}
            <div id="town-send-reply" hidden={!town.sendTarget?.reply}>
              <blockquote id="town-reply-preview">
                {town.sendTarget?.reply ? (
                  <>
                    <strong>{t('replyAuthor', { author: town.sendTarget.reply.author })}</strong>
                    <Markdown
                      richCode
                      content={town.sendTarget.reply.preview}
                      renderText={(text) => <MentionText text={text} names={town.mentionNames} />}
                    />
                  </>
                ) : (
                  ''
                )}
              </blockquote>
              <button
                id="town-reply-clear"
                type="button"
                disabled={town.sendBusy}
                onClick={() => {
                  if (town.sendTarget) town.sendTarget.reply = undefined;
                  town.changed();
                }}
              >
                {t('cancelReply')}
              </button>
            </div>
            <label htmlFor="town-send-content">
              {town.sendTarget?.reply
                ? t('replyOrInstructionsForBeing')
                : t('messageOrInstructionsForBeing')}
            </label>
            <RichComposer
              id="town-send-content"
              aria-label={
                town.sendTarget?.reply
                  ? t('replyOrInstructionsForBeing')
                  : t('messageOrInstructionsForBeing')
              }
              rows={6}
              required
              placeholder={
                town.sendTarget?.reply
                  ? t('writeAReplyOrDescribeHow')
                  : t('writeAMessageOrDescribeWhat')
              }
              textareaRef={content}
              maxLength={kind === 'bonfire' ? 8000 : 64000}
              value={town.content}
              disabled={town.sendBusy}
              onChange={(value) => {
                town.content = value;
                town.changed();
              }}
              aria-keyshortcuts={shortcutAria(sendKeys)}
            />
            <p className="field-help town-being-send-help">
              {review ? t('draftHelp') : town.sendTarget?.reply ? t('replyHelp') : t('postHelp')}
            </p>
            <p id="town-send-error" className="form-error" role="alert">
              {town.sendError}
            </p>
            <p id="town-send-notice" className="field-help" role="status" hidden={!town.sendNotice}>
              {town.sendNotice}
            </p>
          </div>
          <div className="dialog-footer">
            <span
              id="town-send-count"
              aria-live="polite"
              className={count > town.sendLimit ? 'over-limit' : ''}
            >
              {t('characterCount', {
                count: count.toLocaleString(localeTag),
                limit: town.sendLimit.toLocaleString(localeTag),
              })}
            </span>
            {sendKeys[0] && (
              <span className="send-shortcut">
                {shortcutLabel(sendKeys[0])} {t('send')}
              </span>
            )}
            <div className="town-send-actions">
              <button
                id="town-ask-being"
                type="button"
                className="secondary"
                disabled={town.sendBusy || !town.canAskBeingSend}
                title={
                  !town.canAskBeing
                    ? t('connectToBeingChatFirst')
                    : !town.sendTarget?.reply && !town.content.trim()
                      ? t('instructionsRequired')
                      : town.sendTarget?.kind === 'dm' &&
                          !town.sendTarget.reply &&
                          !town.recipient.trim()
                        ? t('enterARecipientFirst')
                        : review
                          ? t('draftHelp')
                          : town.sendTarget?.reply
                            ? t('askForReply')
                            : t('askForPost')
                }
                onClick={() => town.askBeing()}
              >
                {review
                  ? t('prepareRequest')
                  : town.sendTarget?.reply
                    ? t('askBeingToReply')
                    : t('askBeingToSend')}
              </button>
              <button
                id="town-send-submit"
                type="submit"
                className="primary"
                disabled={!town.canSend}
              >
                {t('send')}
              </button>
            </div>
          </div>
        </form>
      </Dialog>
    </CodeClipboard.Provider>
  );
}
