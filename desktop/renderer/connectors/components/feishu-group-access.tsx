import { useContext, useEffect, useRef, useState } from 'react';
import {
  feishuBotPath,
  type ConnectorResources,
  type FeishuBotSettings,
  type FeishuBotView,
} from '../../../shared/home/connectors';
import { t } from '../../locales/home';
import { CodeClipboard } from '../../shared/components/clipboard';
import { Dialog } from '../../shared/components/dialog';
import { t as common } from '../../shared/locales/common';
import styles from './feishu-group-access.module.scss';

type Attempt = { command: string; receipt: string; deadline: number };
export function GroupAccess({
  bot,
  settings,
  resources,
  disabled,
  save,
  refresh,
}: {
  bot: FeishuBotView;
  settings: FeishuBotSettings;
  resources: ConnectorResources;
  disabled: boolean;
  save: (enabled: boolean) => Promise<unknown>;
  refresh: () => void;
}) {
  const copy = useContext(CodeClipboard);
  const [confirm, setConfirm] = useState(false);
  const [attempt, setAttempt] = useState<Attempt>();
  const [remaining, setRemaining] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef<AbortController | null>(null);
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  useEffect(() => () => active.current?.abort(), [resources]);
  function close() {
    active.current?.abort();
    active.current = null;
    setPending(false);
    setAttempt(undefined);
    setError('');
  }
  async function start() {
    if (pending) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const ctx = await resources.context();
      if (controller.signal.aborted) return;
      const deadline = Date.now() + 300000;
      const result = await resources.request<FeishuBotView>(
        ctx,
        feishuBotPath,
        'PUT',
        {
          expected_being_id: bot.being_id,
          action: { configure: { setting: 'pair_owner', enabled: true } },
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const { pairing_code: code, pairing_receipt: receipt } = result.settings ?? {};
      if (!code || !receipt || result.being_id !== bot.being_id || result.app_id !== bot.app_id)
        throw new Error();
      setRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
      setAttempt({ command: '/pair-being ' + code, receipt, deadline });
    } catch {
      if (!controller.signal.aborted) setError(t('feishuError'));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  useEffect(() => {
    if (!attempt) return;
    const { deadline, receipt } = attempt;
    const controller = active.current;
    if (!controller) return;
    let inFlight = false;
    let next = Date.now() + 2000;
    async function tick() {
      if (!controller || controller.signal.aborted) return;
      const now = Date.now();
      setRemaining(Math.max(0, Math.ceil((deadline - now) / 1000)));
      if (now >= deadline || inFlight || now < next) return;
      next = now + 3000;
      inFlight = true;
      try {
        const ctx = await resources.context();
        if (controller.signal.aborted) return;
        const current = await resources.request<FeishuBotView>(
          ctx,
          feishuBotPath,
          'GET',
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (
          current.being_id !== bot.being_id ||
          current.app_id !== bot.app_id ||
          current.state !== 'connected'
        ) {
          close();
          refreshRef.current();
          return;
        }
        setError('');
        if (current.settings?.owner_verified && current.settings.pairing_receipt === receipt) {
          close();
          refreshRef.current();
        }
      } catch {
        if (!controller.signal.aborted) setError(t('botVerifyRetry'));
      } finally {
        inFlight = false;
      }
    }
    const timer = window.setInterval(() => void tick(), 1000);
    return () => window.clearInterval(timer);
  }, [attempt, resources, bot.being_id, bot.app_id]);
  async function copyCommand(open: boolean) {
    if (!attempt || Date.now() >= attempt.deadline) return;
    const controller = active.current;
    try {
      await copy(attempt.command);
      if (controller?.signal.aborted) return;
      setNotice(t('botVerifyCopied'));
      if (open && bot.app_id)
        window.open(
          'https://applink.feishu.cn/client/bot/open?appId=' + bot.app_id,
          '_blank',
          'noopener,noreferrer',
        );
    } catch {
      if (!controller?.signal.aborted) setNotice(t('botVerifyCopyFailed'));
    }
  }
  const countdown =
    String(Math.floor(remaining / 60)).padStart(2, '0') +
    ':' +
    String(remaining % 60).padStart(2, '0');
  return (
    <div className={styles.group}>
      <label className="connector-tool">
        <span>
          <strong>{t('botGuests')}</strong>
          <small>{t('botGuestsHelp')}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label={t('botGuests')}
          checked={!!settings.allow_other_mentions}
          disabled={disabled || pending}
          onChange={(e) => {
            if (e.target.checked) setConfirm(true);
            else void save(false);
          }}
        />
      </label>
      {!settings.allow_other_mentions && (
        <div className={styles.identity}>
          <small role="status">
            {settings.owner_verified ? t('botVerified') : t('botNeedsOwner')}
          </small>
          <button type="button" disabled={disabled || pending} onClick={() => void start()}>
            {settings.owner_verified ? t('botVerifyAgain') : t('botVerify')}
          </button>
        </div>
      )}
      {!attempt && error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <Dialog
        open={confirm}
        className={styles.modal}
        aria-label={t('botGuestsTitle')}
        onClose={() => setConfirm(false)}
      >
        <h3>{t('botGuestsTitle')}</h3>
        <p>{t('botGuestsRisk')}</p>
        <div className={styles.actions}>
          <button type="button" onClick={() => setConfirm(false)}>
            {common('cancel')}
          </button>
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() => {
              setConfirm(false);
              void save(true);
            }}
          >
            {t('botGuestsConfirm')}
          </button>
        </div>
      </Dialog>
      <Dialog
        open={!!attempt}
        className={styles.modal}
        aria-label={t('botVerifyTitle')}
        onClose={close}
      >
        <h3>{t('botVerifyTitle')}</h3>
        {attempt && remaining > 0 ? (
          <>
            <p>{t('botVerifyHelp')}</p>
            {settings.owner_verified && <p>{t('botVerifySame')}</p>}
            <div className={styles.command}>
              <code>{attempt.command}</code>
              <button type="button" onClick={() => void copyCommand(false)}>
                {common('copy')}
              </button>
            </div>
            <p>{t('botVerifySecret')}</p>
            <small>
              {t('botVerifyWaiting')} · {countdown}
            </small>
            <div role="status">{notice}</div>
          </>
        ) : (
          <p>{t('botVerifyExpired')}</p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button type="button" onClick={close}>
            {common('close')}
          </button>
          {remaining > 0 ? (
            bot.app_id && (
              <button type="button" className="primary" onClick={() => void copyCommand(true)}>
                {t('botVerifyOpen')}
              </button>
            )
          ) : (
            <button
              type="button"
              className="primary"
              disabled={pending}
              onClick={() => void start()}
            >
              {t('botVerifyRenew')}
            </button>
          )}
        </div>
      </Dialog>
    </div>
  );
}
