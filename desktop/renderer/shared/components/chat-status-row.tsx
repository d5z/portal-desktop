import { ErrorIndicator } from './error-indicator';
import type { ReactNode } from 'react';
import { Icon } from '../icons/icon';
import { MessageAction } from './message-action-slot';

export function ChatStatusRow({
  title,
  detail,
  tone = 'neutral',
  retry,
  children,
  inActions,
  mediaStatus,
}: {
  title: string;
  detail?: string;
  tone?: 'neutral' | 'error' | 'stopped';
  retry?: { label: string; run(): void; disabled?: boolean };
  children?: ReactNode;
  inActions?: boolean;
  mediaStatus?: boolean;
}) {
  const className = mediaStatus ? 'chat-status-row message-action-status' : 'chat-status-row';
  if (tone === 'error') {
    const description = detail && detail !== title ? `${title} · ${detail}` : title;
    const feedback = (
      <>
        <ErrorIndicator description={description} retry={retry} />
        {children && <div className="chat-status-actions">{children}</div>}
      </>
    );
    return inActions ? (
      <MessageAction>{feedback}</MessageAction>
    ) : (
      <div className={className} data-tone="error">
        {!mediaStatus && (
          <span className="chat-status-copy" role="status">
            <strong>{title}</strong>
          </span>
        )}
        {feedback}
      </div>
    );
  }
  const icon = tone === 'stopped' ? 'chat-stop' : 'chat-info';
  return (
    <div className={className} data-tone={tone} data-copy-group>
      <Icon name={icon} />
      <div className="chat-status-copy" role="status">
        <strong>{title}</strong>
        {detail && <span>{detail}</span>}
      </div>
      {children && <div className="chat-status-actions">{children}</div>}
    </div>
  );
}
