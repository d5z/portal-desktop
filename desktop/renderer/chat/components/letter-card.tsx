import { t } from '../../shared/locales/home-access';
import { createContext } from 'react';
import { useLocale } from '../../shared/hooks/use-locale';
import { messageTimeLabel } from '../../shared/lib/message-time';
import styles from './letter-card.module.scss';

export type LetterEntry = { at: number; unread: boolean };
type Archive = LetterEntry & { open: () => void };
export const LetterArchive = createContext<Archive | null>(null);

export function LetterCard({ at, unread, open }: Archive) {
  useLocale();
  return (
    <button type="button" className={styles.card} onClick={open} data-unread={unread || undefined}>
      <span className={styles.envelope} aria-hidden="true">
        <span className={styles.flap} />
        <span className={styles.strip} />
      </span>
      <span>
        <strong>{t('firstLetter')}</strong>
        {unread ? (
          <span className={styles.unread}>{t('unreadLetter')}</span>
        ) : (
          <time dateTime={new Date(at).toISOString()}>
            {messageTimeLabel(at)} · {t('readAgain')}
          </time>
        )}
      </span>
    </button>
  );
}
