import { useState, useEffect, useRef, useMemo } from 'react';
import {
  invitation,
  letterContent,
  checkRead,
  type Access,
  type AccountRequest,
} from '../../../shared/home/onboarding';
import { useLocale } from '../hooks/use-locale';
import { StartupScreen } from './startup-screen';
import styles from './home-access.module.scss';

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
    account && access?.stage === 'ready'
      ? 'beings:initial-letter:' + JSON.stringify([home, account, access.being, access.version])
      : '';
  const [record, setRecord] = useState<{ key: string; at: number }>();
  const stored = useMemo(() => (key ? storedLetterTime(key) : undefined), [key]);
  const readAt = access?.stage === 'ready' ? access.readAt : null;
  const at = record?.key === key ? record.at : stored;
  function remember(time: number) {
    const first = storedLetterTime(key) ?? time;
    try {
      localStorage.setItem(key, String(first));
    } catch {
      // Keep the row available in this tab if storage is disabled.
    }
    setRecord({ key, at: first });
  }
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
  }, [key, at, readAt]);
  const placed = at ?? readAt;
  const prompt = !!key && placed === null;
  return {
    prompt,
    entry: key && placed !== null ? { at: placed, unread: readAt === null } : null,
    dismiss: () => {
      if (prompt) remember(Date.now());
    },
  };
}

export function HomeAccess({
  access,
  request,
  refresh,
  logout,
  manage,
  close,
}: {
  access: Access;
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
  const [error, setError] = useState('');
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
      if (alive.current)
        setError(zh ? '暂时无法确认，请重试。' : 'Unable to confirm. Please retry.');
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
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void loadLetter();
  }, []);

  const controls = (
    <footer>
      {close ? (
        <button onClick={close}>{zh ? '返回对话' : 'Back to chat'}</button>
      ) : (
        <>
          <button disabled={busy} onClick={refresh}>
            {zh ? '刷新' : 'Refresh'}
          </button>
          <button onClick={manage}>{zh ? '用户中心' : 'Account'}</button>
          <button disabled={busy} onClick={logout}>
            {zh ? '退出登录' : 'Sign out'}
          </button>
        </>
      )}
    </footer>
  );

  if (confirming) {
    return (
      <StartupScreen message={zh ? '正在同步阅读状态…' : 'Syncing reading status…'}>
        <button className="secondary" onClick={refresh}>
          {zh ? '刷新' : 'Refresh'}
        </button>
      </StartupScreen>
    );
  }

  if (access.stage === 'letter' || access.stage === 'ready') {
    if (!loaded) {
      if (!error) return <StartupScreen message={zh ? '正在取信…' : 'Loading your letter…'} />;
      return (
        <StartupScreen
          loading={false}
          message={zh ? '暂时无法取信，请重试。' : 'Could not load your letter. Please retry.'}
        >
          <button className="secondary" onClick={() => void loadLetter()}>
            {zh ? '重新取信' : 'Retry'}
          </button>
          {controls}
        </StartupScreen>
      );
    }
    const { Envelope, letter } = loaded;
    return (
      <Envelope
        letter={letter}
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
    error: zh ? '暂时无法确认' : 'Unable to confirm access',
    restricted:
      access.stage === 'restricted' && access.paused
        ? zh
          ? '资格已暂停'
          : 'Access paused'
        : zh
          ? '需要邀请资格'
          : 'Invitation required',
    account: zh ? '请在用户中心核对档案或关联 Being' : 'Check your profile or link a Being',
    waiting: zh ? '正在准备你的 Being' : 'Preparing your Being',
    failed: zh ? '开通未成功' : 'Setup failed',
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
                    setError(
                      zh
                        ? '请输入包含字母和数字的六位有效邀请码。'
                        : 'Enter a valid six-character invitation code.',
                    );
                    return;
                  }
                  void act(async () => {
                    await request('/v1/me/invitations/redeem', { code: value });
                  }, true);
                }}
              >
                <input
                  aria-label={zh ? '邀请码' : 'Invitation code'}
                  placeholder={zh ? '六位邀请码' : 'Invitation code'}
                  autoComplete="off"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button disabled={busy}>{zh ? '兑换邀请码' : 'Redeem'}</button>
              </form>
            )}
          </>
        )}
        {access.stage === 'waiting' && access.position != null && (
          <p>
            {zh ? '排队位置' : 'Queue position'} · {access.position}
          </p>
        )}
        {access.stage === 'failed' && (
          <p>{[access.order, access.error].filter(Boolean).join(' · ')}</p>
        )}
        {error && <p role="alert">{error}</p>}
        {controls}
      </section>
    </main>
  );
}
