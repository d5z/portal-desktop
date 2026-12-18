import { useState, useEffect, useRef } from 'react';
import {
  invitation,
  letterContent,
  checkRead,
  type Access,
  type AccountRequest,
} from '../../../shared/home/onboarding';
import { useLocale } from '../hooks/use-locale';
import styles from './home-access.module.scss';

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
  const [english, setEnglish] = useState(!zh);
  const [awake, wake] = useState(false);
  const [letter, setLetter] = useState<{ zh: string; en: string }>();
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
    letter: zh ? '你有一封来信' : 'A letter for you',
    ready: zh ? '重读来信' : 'Your letter',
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
        {(access.stage === 'letter' || access.stage === 'ready') &&
          (!letter ? (
            !awake && !close ? (
              <button disabled={busy} onClick={() => wake(true)}>
                {zh ? '轻触唤醒' : 'Tap to wake'}
              </button>
            ) : (
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const value = letterContent(
                      await request('/v1/me/initial-letter'),
                      access.being,
                      access.version,
                    );
                    if (alive.current) setLetter(value);
                  })
                }
              >
                {zh ? '拆开来信' : 'Open letter'}
              </button>
            )
          ) : (
            <>
              <article>{english ? letter.en : letter.zh}</article>
              <button disabled={busy} onClick={() => setEnglish(!english)}>
                {english ? '中文' : 'English'}
              </button>
              <button disabled={busy} onClick={() => setLetter(undefined)}>
                {zh ? '收起' : 'Fold letter'}
              </button>
              {access.stage === 'letter' && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      checkRead(
                        await request('/v1/me/initial-letter/read', {
                          being_id: access.being,
                          version: access.version,
                        }),
                        access.being,
                        access.version,
                      );
                    }, true)
                  }
                >
                  {zh ? '我读完了' : 'I’ve read it'}
                </button>
              )}
            </>
          ))}
        {error && <p role="alert">{error}</p>}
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
      </section>
    </main>
  );
}
