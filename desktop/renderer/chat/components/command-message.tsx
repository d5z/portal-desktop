import { useLocale } from '../../shared/hooks/use-locale';
import { memo, type ComponentProps } from 'react';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import {
  availableComposerCommands,
  composerCommandSource,
  feedbackCommandDraft,
  parseComposerCommands,
} from '../models/composer-commands';
import { stripClientMessageContext } from '../services/local-file-context';
import { ComposerMenuIcon } from '../../shared/icons/composer-menu';

function commandContent(text: string, feedback = false) {
  const clean = stripClientMessageContext(text);
  const notes = feedback ? feedbackCommandDraft(clean) : undefined;
  const parsed =
    notes === undefined
      ? parseComposerCommands(clean, 'history')
      : { commands: ['feed' as const], rest: notes };
  const labels = parsed.commands.length ? (
    <span className="message-command-labels" data-with-body={!!parsed.rest.trim() || undefined}>
      {parsed.commands.map((id) => {
        const command = availableComposerCommands(true, feedback).find(
          (command) => command.id === id,
        )!;
        return (
          <span
            key={id}
            className="message-command-token"
            data-command={id}
            title={composerCommandSource(id)}
          >
            <ComposerMenuIcon chat kind={id} />
            <span>{command.label}</span>
          </span>
        );
      })}
    </span>
  ) : undefined;
  return { labels, text: labels ? parsed.rest : clean };
}

export const CommandMessageMarkdown = memo(function CommandMessageMarkdown({
  content,
  feedback,
  ...props
}: ComponentProps<typeof ChatMessageMarkdown> & { feedback?: boolean }) {
  useLocale();

  const message = commandContent(content, feedback);
  return (
    <ChatMessageMarkdown {...props} sent content={message.text} leadingContent={message.labels} />
  );
});

/** Attachment captions stay plain text, with the same command labels as normal bubbles. */
export function CommandMessageText({ text }: { text: string }) {
  const message = commandContent(text);
  return (
    <>
      {message.labels}
      {message.text}
    </>
  );
}
