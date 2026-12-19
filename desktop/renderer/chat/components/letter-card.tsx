import { createContext } from 'react';
import { useLocale } from '../../shared/hooks/use-locale';
import { messageTimeLabel } from '../../shared/lib/message-time';
import styles from './letter-card.module.scss';

export type LetterEntry = { at: number; unread: boolean };
type Archive = LetterEntry & { open: () => void };
export const LetterArchive = createContext<Archive | null>(null);

export function LetterCard({ at, unread, open }: Archive) {
  const zh = useLocale().active.startsWith('zh');
  return (
    <button type="button" className={styles.card} onClick={open} data-unread={unread || undefined}>
      <span className={styles.envelope} aria-hidden="true" />
      <span>
        <strong>{zh ? '来自 Being 的第一封信' : 'Your first letter from Being'}</strong>
        {unread ? (
          <span className={styles.unread}>{zh ? '未读 · 拆开来信' : 'Unread · Open letter'}</span>
        ) : (
          <time dateTime={new Date(at).toISOString()}>
            {messageTimeLabel(at)} · {zh ? '重读来信' : 'Read again'}
          </time>
        )}
      </span>
    </button>
  );
}
