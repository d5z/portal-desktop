import { t } from '../../shared/locales/home-access';
import { createContext } from 'react';
import { useLocale } from '../../shared/hooks/use-locale';
import { messageTimeLabel } from '../../shared/lib/message-time';
import { createSeal } from '../../shared/components/letter/seal';
import face from '../../shared/components/letter/envelope-face.module.scss';
import styles from './letter-card.module.scss';

export type LetterEntry = { at: number; unread: boolean };
type Archive = LetterEntry & { open: () => void };
export const LetterArchive = createContext<Archive | null>(null);

function paintStrip(canvas: HTMLCanvasElement | null) {
  if (canvas) createSeal(canvas)(0, 128);
}

export function LetterCard({ at, unread, open }: Archive) {
  useLocale();
  return (
    <button
      type="button"
      className={styles.card}
      onClick={open}
      data-unread={unread || undefined}
      aria-description={unread ? t('openLetter') : `${messageTimeLabel(at)} · ${t('readAgain')}`}
    >
      <span className={styles.thumb} data-letter-thumbnail="" aria-hidden="true">
        <span className={face.envelope}>
          <span className={face.lining} />
          {!unread && <span className={styles.paper} />}
          <span className={face.pocket} />
          {unread && <canvas className={face.curl} ref={paintStrip} />}
        </span>
      </span>
      <span>
        {t('firstLetter')}
        {unread && ` · ${t('unreadLetter')}`}
      </span>
    </button>
  );
}
