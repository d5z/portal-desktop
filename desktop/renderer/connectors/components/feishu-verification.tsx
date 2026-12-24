import { useContext, useEffect, useRef, useState } from 'react';
import { feishuChatUrl } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { t as common } from '../../shared/locales/common';
import { CodeClipboard } from '../../shared/components/clipboard';
import { Dialog } from '../../shared/components/dialog';
import type { BotRequest } from '../hooks/use-feishu-bot';
import { feishuError } from '../models/feishu';
import styles from './feishu.module.scss';

interface Attempt {
  command: string;
  receipt: string;
  expires: number;
}

export function FeishuVerification({
  request,
  appId,
  verified,
  disabled,
  refresh,
}: {
  request: BotRequest;
  appId?: string;
  verified: boolean;
  disabled: boolean;
  refresh: () => void;
}) {
  const clipboard = useContext(CodeClipboard);
  const active = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState<Attempt>();
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [copyState, setCopyState] = useState('');
  useEffect(() => () => active.current?.abort(), []);
  const close = () => {
    active.current?.abort();
    setOpen(false);
    setAttempt(undefined);
  };
  const start = async () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setOpen(true);
    setAttempt(undefined);
    setError('');
    setCopyState('');
    const expires = Date.now() + 300000;
    try {
      const { settings } = await request(
        { configure: { setting: 'pair_owner', enabled: true } },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!settings?.pairing_receipt || !settings.pairing_code) throw new Error();
      setSeconds(Math.max(0, Math.ceil((expires - Date.now()) / 1000)));
      setAttempt({
        command: '/pair-being ' + settings.pairing_code,
        receipt: settings.pairing_receipt,
        expires,
      });
    } catch (e) {
      if (!controller.signal.aborted) setError(feishuError(e));
    }
  };
  useEffect(() => {
    if (!attempt) return;
    const { signal } = active.current!;
    let checking = false;
    const check = async () => {
      if (signal.aborted || checking || Date.now() >= attempt.expires) return;
      checking = true;
      try {
        const { settings } = await request(undefined, signal);
        if (signal.aborted || Date.now() >= attempt.expires) return;
        setError('');
        // A previously verified account does not prove this challenge was completed.
        if (settings?.owner_verified && settings.pairing_receipt === attempt.receipt) {
          close();
          refresh();
        }
      } catch (e) {
        if (signal.aborted) return;
        if (e && typeof e === 'object' && 'code' in e && e.code === 'feishu_bot_changed') {
          close();
          refresh();
        } else setError(t('fsChecking'));
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((attempt.expires - Date.now()) / 1000));
      setSeconds(left);
      if (!left) {
        clearInterval(timer);
        active.current?.abort();
        setError('');
      } else if (left % 3 === 0) void check();
    }, 1000);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [attempt, request, refresh]);

  const copy = async (launch: boolean) => {
    if (!attempt || Date.now() >= attempt.expires) return;
    const { signal } = active.current!;
    try {
      await clipboard(attempt.command);
      if (signal.aborted) return;
      setCopyState(common('copied'));
      if (launch && appId) window.open(feishuChatUrl(appId), '_blank', 'noopener,noreferrer');
    } catch {
      if (!signal.aborted) setCopyState(t('fsCopyFailed'));
    }
  };
  return (
    <>
      <button
        type="button"
        className={styles.link}
        disabled={disabled}
        onClick={() => void start()}
      >
        {verified ? t('fsAgain') : t('fsVerify')}
      </button>
      {open && (
        <Dialog open onClose={close} aria-label={t('fsVerify')} className={styles.dialog}>
          <h2>{t('fsVerify')}</h2>
          {attempt && seconds > 0 ? (
            <>
              <p>{t('fsVerifyHint')}</p>
              {verified && <p>{t('fsSameAccount')}</p>}
              <code className={styles.command}>{attempt.command}</code>
              <p>
                {t('fsSecret')} · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
              </p>
              <div role="status">{copyState}</div>
            </>
          ) : (
            <p>{attempt ? t('fsTimedOut') : !error && common('loading')}</p>
          )}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <footer className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={close}>
              {common('close')}
            </button>
            {attempt && seconds > 0 ? (
              <>
                <button type="button" className={styles.secondary} onClick={() => void copy(false)}>
                  {common('copy')}
                </button>
                {appId && (
                  <button type="button" className={styles.primary} onClick={() => void copy(true)}>
                    {t('fsCopyOpen')}
                  </button>
                )}
              </>
            ) : (
              (attempt || error) && (
                <button type="button" className={styles.primary} onClick={() => void start()}>
                  {t('fsRenew')}
                </button>
              )
            )}
          </footer>
        </Dialog>
      )}
    </>
  );
}
