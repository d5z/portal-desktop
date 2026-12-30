import { t } from '../locales/common';
import { CopyFeedbackIcon } from './copy-feedback';
import { ChatActionTooltip } from './chat-action-tooltip';
import { Icon } from '../icons/icon';
import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import styles from './copy-message.module.scss';

export function CopyMessage({
  text,
  copy,
  requestCopy,
  appearance = 'compact',
  label = t('copyMessage'),
}: {
  text: string;
  copy: (text: string) => Promise<void>;
  requestCopy?: (performCopy: () => Promise<void>) => void;
  appearance?: 'compact' | 'chat';
  label?: string;
}) {
  const [result, setResult] = useState<'copied' | 'failed'>();
  const status =
    result === 'copied' ? t('copied') : result === 'failed' ? t('copyFailedTryAgain') : '';
  const failed = result === 'failed';
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function performCopy() {
    clearTimeout(timer.current);
    try {
      await copy(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
    timer.current = setTimeout(() => setResult(undefined), 2000);
  }
  const button = (
    <button
      type="button"
      className={clsx(styles.button, appearance === 'chat' && styles.chat)}
      data-copy-failed={failed || undefined}
      data-copy-message={result || 'idle'}
      aria-label={status || label}
      title={appearance === 'chat' ? undefined : status || label}
      onClick={(event) => {
        event.stopPropagation();
        if (requestCopy) requestCopy(performCopy);
        else void performCopy();
      }}
    >
      <CopyFeedbackIcon copied={result === 'copied'}>
        <Icon
          name={
            appearance === 'chat'
              ? failed
                ? 'chat-retry'
                : result === 'copied'
                  ? 'chat-check'
                  : 'chat-copy'
              : failed
                ? 'refresh'
                : result === 'copied'
                  ? 'check-16'
                  : 'copy-16'
          }
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth={appearance === 'chat' ? 2 : 1.3}
        />
      </CopyFeedbackIcon>
      <span className={styles.status} role="status">
        {status}
      </span>
    </button>
  );
  return appearance === 'chat' ? (
    <ChatActionTooltip content={status || label} disabled={result === 'copied'}>
      {button}
    </ChatActionTooltip>
  ) : (
    button
  );
}
