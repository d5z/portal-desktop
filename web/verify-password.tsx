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
    <dialog
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onClose={() => set('closed')}
    >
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
            <label>
              {t('verifyPassword')}
              <input type="password" name="password" autoComplete="current-password" required />
            </label>
            {phase === 'error' && <p role="alert">{t('verifyFailed')}</p>}
            <button disabled={phase === 'pending'}>{t('verifySubmit')}</button>
          </>
        )}
        <button type="button" onClick={() => set('closed')}>
          {common('close')}
        </button>
      </form>
    </dialog>
  );
}
