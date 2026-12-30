import styles from '../desktop/renderer/shared/components/confirmation-dialog.module.scss';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { useEffect, useState } from 'react';
import { t } from './locales';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { portalRequest, type Portal } from './portal';

export function VerifyPassword({ portal, user }: { portal: Portal; user: string }) {
  const [phase, set] = useState<'closed' | 'input' | 'pending' | 'error' | 'done'>('closed');
  useEffect(() => {
    function request(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (detail?.user === user && detail?.portal === portal) set('input');
    }
    window.addEventListener('being-reauthenticate', request);
    return () => window.removeEventListener('being-reauthenticate', request);
  }, [portal, user]);
  if (phase === 'closed') return null;
  return (
    <Dialog
      open
      className={styles.dialog}
      aria-labelledby="web-verify-title"
      busy={phase === 'pending'}
      dismissOnBackdrop={false}
      onClose={() => set('closed')}
    >
      <h2 id="web-verify-title">{t('verifySubmit')}</h2>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (phase === 'pending') return;
          const password = new FormData(event.currentTarget).get('password');
          event.currentTarget.reset();
          set('pending');
          try {
            await portalRequest(
              portal,
              '/auth/session/reauthenticate',
              AbortSignal.timeout(20000),
              user,
              { password },
              'POST',
              { promptOnReauth: false },
            );
            set('done');
          } catch {
            set('error');
          }
        }}
      >
        {phase === 'done' ? (
          <p>{t('verifyDone')}</p>
        ) : (
          <>
            <label className="web-verify-field">
              {t('verifyPassword')}
              <input
                autoFocus
                disabled={phase === 'pending'}
                type="password"
                name="password"
                autoComplete="current-password"
                required
              />
            </label>
            {phase === 'error' && <p role="alert">{t('verifyFailed')}</p>}
          </>
        )}
        <footer className={styles.actions}>
          <button
            className={phase === 'done' ? styles.primary : styles.secondary}
            type="button"
            disabled={phase === 'pending'}
            onClick={() => set('closed')}
          >
            {common(phase === 'done' ? 'close' : 'cancel')}
          </button>
          {phase !== 'done' && (
            <button className={styles.primary} type="submit" disabled={phase === 'pending'}>
              {t('verifySubmit')}
            </button>
          )}
        </footer>
      </form>
    </Dialog>
  );
}
