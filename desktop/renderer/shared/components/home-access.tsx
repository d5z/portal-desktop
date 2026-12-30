import { useState, useEffect, useRef, useMemo, useEffectEvent, useCallback } from 'react';
import {
  optionalLetterEnabled,
  invitation,
  letterContent,
  checkRead,
  type Access,
  type AccountRequest,
} from '../../../shared/home/onboarding';
import { syncPhase, syncWarningDelay, type SyncFailure } from '../../../shared/home/sync';
import { t as sharedText } from '../../../shared/locales/common';
import { t } from '../locales/home-access';
import { t as commonText } from '../locales/common';
import { useLocale } from '../hooks/use-locale';
import { StartupScreen } from './startup-screen';
import styles from './home-access.module.scss';

export function useSyncNotice(failure?: SyncFailure) {
  const since = failure?.since;
  const [expired, setExpired] = useState<number>();
  useEffect(() => {
    if (since === undefined) return;
    const timer = setTimeout(() => setExpired(since), syncWarningDelay(since, Date.now()));
    return () => clearTimeout(timer);
  }, [since]);
  if (!failure) return;
  const tone = syncPhase(failure, expired);
  if (tone) return { tone, message: sharedText(tone === 'warning' ? 'syncWarning' : 'syncRetry') };
}

export function useHomeRefresh({
  enabled,
  waiting,
  retry,
  refresh,
}: {
  enabled: boolean;
  waiting: boolean;
  retry: boolean;
  refresh: () => Promise<void> | void;
}) {
  const recheck = useEffectEvent(refresh);
  useEffect(() => {
    if (!enabled) return;
    const update = () => {
      if (document.hasFocus() && navigator.onLine) return recheck();
    };
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 5000;
    const poll = async () => {
      await update();
      if (retry) delay = Math.min(delay * 2, 60_000);
      if (!stopped) timer = setTimeout(poll, delay);
    };
    if (retry || waiting) timer = setTimeout(poll, delay);
    window.addEventListener('focus', update);
    window.addEventListener('online', update);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('focus', update);
      window.removeEventListener('online', update);
    };
  }, [enabled, retry, waiting]);
}

// The local history record stores only placement. Home remains authoritative for read status.
function storedLetterTime(key: string) {
  try {
    const at = Number(localStorage.getItem(key));
    return Number.isSafeInteger(at) && at > 0 && at <= 8.64e15 ? at : undefined;
  } catch {
    return undefined;
  }
}

export function useLetterPrompt(
  access: Access | undefined,
  account: string | undefined,
  home: string,
) {
  const key =
    optionalLetterEnabled && account && access?.stage === 'ready'
      ? 'beings:initial-letter:' + JSON.stringify([home, account, access.being, access.version])
      : '';
  const [record, setRecord] = useState<{ key: string; at: number }>();
  // Give the animation a real destination without persisting a deferral before it finishes.
  const [landing, setLanding] = useState<{ key: string; at: number; unread: boolean }>();
  const stored = useMemo(() => (key ? storedLetterTime(key) : undefined), [key]);
  const readAt = access?.stage === 'ready' ? access.readAt : null;
  const at = record?.key === key ? record.at : stored;
  const remember = useCallback(
    (time: number) => {
      const first = storedLetterTime(key) ?? time;
      try {
        localStorage.setItem(key, String(first));
      } catch {
        // Keep the row available in this tab if storage is disabled.
      }
      setRecord({ key, at: first });
    },
    [key],
  );
  useEffect(() => {
    if (!key) return;
    if (at === undefined && readAt !== null) remember(readAt);
    const sync = (event: StorageEvent) => {
      if (event.key !== key) return;
      const stamp = storedLetterTime(key);
      if (stamp !== undefined) setRecord({ key, at: stamp });
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key, at, readAt, remember]);
  const placed = at ?? readAt;
  const prompt = !!key && placed === null;
  const pending = readAt === null && landing?.key === key ? landing : undefined;
  const entry = useMemo(() => {
    if (pending) return { at: pending.at, unread: pending.unread };
    return key && placed !== null ? { at: placed, unread: readAt === null } : null;
  }, [key, placed, readAt, pending]);
  return {
    prompt,
    entry,
    prepareArchive: (unread: boolean) => {
      if (key && readAt === null) setLanding({ key, at: placed ?? Date.now(), unread });
    },
    dismiss: () => {
      if (prompt) remember(pending?.at ?? Date.now());
      setLanding(undefined);
    },
  };
}

export function HomeAccess({
  access,
  fromArchive,
  prepareArchive,
  request,
  refresh,
  logout,
  manage,
  close,
}: {
  access: Access;
  fromArchive: boolean;
  prepareArchive: (unread: boolean) => void;
  request: AccountRequest;
  refresh: () => void;
  logout: () => void;
  manage: () => void;
  close?: () => void;
}) {
  const zh = useLocale().active.startsWith('zh');
  const [loaded, setLoaded] = useState<{
    letter: ReturnType<typeof letterContent>;
    Envelope: typeof import('./letter/envelope').default;
  }>();
  const [confirming, setConfirming] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'' | 'confirmation' | 'invitation'>('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function act(task: () => Promise<void>, recheck = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch {
      if (alive.current) setError('confirmation');
    } finally {
      if (alive.current) {
        setBusy(false);
        if (recheck) refresh();
      }
    }
  }
  function loadLetter() {
    if (access.stage !== 'letter' && access.stage !== 'ready') return;
    return act(async () => {
      const [data, { default: Envelope }] = await Promise.all([
        request('/v1/me/initial-letter'),
        import('./letter/envelope'),
      ]);
      const letter = letterContent(data, access.being, access.version);
      if (alive.current) setLoaded({ letter, Envelope });
    });
  }
  // Both hosts key HomeAccess by account, Being, stage and letter version.
  const loadInitialLetter = useEffectEvent(loadLetter);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void loadInitialLetter();
  }, []);

  const controls = (
    <footer>
      {close ? (
        <button onClick={close}>{t('backToChat')}</button>
      ) : (
        <>
          <button disabled={busy} onClick={refresh}>
            {commonText('refresh')}
          </button>
          <button onClick={manage}>{t('account')}</button>
          <button disabled={busy} onClick={logout}>
            {t('signOut')}
          </button>
        </>
      )}
    </footer>
  );

  if (confirming) {
    return (
      <StartupScreen message={t('syncReadingStatus')}>
        <button className="secondary" onClick={refresh}>
          {commonText('refresh')}
        </button>
      </StartupScreen>
    );
  }

  if (access.stage === 'letter' || access.stage === 'ready') {
    if (!loaded) {
      if (!error) return <StartupScreen message={t('loadingLetter')} />;
      return (
        <StartupScreen loading={false} message={t('loadLetterFailed')}>
          <button className="secondary" onClick={() => void loadLetter()}>
            {t('retryLetter')}
          </button>
          {controls}
        </StartupScreen>
      );
    }
    const { Envelope, letter } = loaded;
    return (
      <Envelope
        letter={letter}
        fromArchive={fromArchive}
        prepareArchive={prepareArchive}
        reread={access.readAt !== null}
        english={!zh}
        refresh={refresh}
        complete={() => {
          setConfirming(true);
          refresh();
        }}
        close={close}
        manage={manage}
        logout={logout}
        confirm={async () => {
          if (access.readAt !== null) return;
          const receipt = await request('/v1/me/initial-letter/read', {
            being_id: access.being,
            version: access.version,
          });
          checkRead(receipt, access.being, access.version);
        }}
      />
    );
  }

  const title = {
    restricted:
      access.stage === 'restricted' && access.paused ? t('accessPaused') : t('invitationRequired'),
    account: t('checkProfile'),
    waiting: t('preparingBeing'),
    failed: t('setupFailed'),
  };
  return (
    <main className={styles.screen}>
      <section>
        <h1>{title[access.stage]}</h1>
        {access.stage === 'restricted' && (
          <>
            {access.reason && <p>{access.reason}</p>}
            {access.redeem && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = invitation(code);
                  if (!value) {
                    setError('invitation');
                    return;
                  }
                  void act(async () => {
                    await request('/v1/me/invitations/redeem', { code: value });
                  }, true);
                }}
              >
                <input
                  aria-label={t('invitationCode')}
                  placeholder={t('invitationPlaceholder')}
                  autoComplete="off"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button disabled={busy}>{t('redeem')}</button>
              </form>
            )}
          </>
        )}
        {access.stage === 'waiting' && access.position != null && (
          <p>
            {t('queuePosition')} · {access.position}
          </p>
        )}
        {access.stage === 'failed' && (
          <p>{[access.order, access.error].filter(Boolean).join(' · ')}</p>
        )}
        {error && (
          <p role="alert">{t(error === 'invitation' ? 'invalidInvitation' : 'confirmFailed')}</p>
        )}
        {controls}
      </section>
    </main>
  );
}
