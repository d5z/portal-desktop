import { useContext, useState } from 'react';
import { personalPermissions } from '../../../shared/home/feishu-cli-scopes';
import { Icon } from '../../shared/icons/icon';
import { CodeClipboard } from '../../shared/components/clipboard';
import type { ConnectorResources } from '../../../shared/home/connectors';
import { t } from '../../locales/home';
import { t as common } from '../../shared/locales/common';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { useFeishuPersonal } from '../hooks/use-feishu-personal';
import buttons from './feishu.module.scss';
import styles from './feishu-personal.module.scss';

function PersonalPermissions() {
  const copy = useContext(CodeClipboard);
  const [status, setStatus] = useState('');
  const template = JSON.stringify(personalPermissions, null, 2);
  async function copyTemplate() {
    try {
      await copy(template);
      setStatus(t('fcCopiedScopes'));
    } catch {
      setStatus(t('fcCopyScopesFailed'));
    }
  }
  return (
    <div className={styles.permissions}>
      <p>{t('fcUserScopesNotice')}</p>
      <div className={styles.line}>
        <button type="button" className={buttons.link} onClick={() => void copyTemplate()}>
          {t('fcCopyScopes')}
        </button>
        {status && <span role="status">{status}</span>}
      </div>
    </div>
  );
}

interface Props {
  resources: ConnectorResources;
  openBrowser?: (url: string) => Promise<void>;
  local: boolean;
}
export function FeishuPersonal({ resources, openBrowser, local }: Props) {
  const { view, busy, error, request, open } = useFeishuPersonal({
    resources,
    openBrowser,
    local,
  });
  const { confirm, dialog } = useConfirmation();
  const [manualBinding, setManualBinding] = useState<string>();
  const onboarding =
    view?.state === 'creating' || view?.state === 'app_ready' || view?.state === 'pending';
  const id = view?.connection_id;
  const connected = view?.state === 'connected' && !!id;
  const disconnect = async () => {
    if (
      id &&
      (await confirm({
        title: onboarding ? t('fcCancel') : t('disconnect'),
        message: onboarding ? t('fcCancelDetail') : t('fcDisconnect'),
        detail: view.account ?? view.app_id ?? undefined,
        buttons: [common('cancel'), onboarding ? t('fcCancel') : t('confirmDisconnect')],
      }))
    ) {
      setManualBinding(undefined);
      await request({ disconnect: { connection_id: id } });
    }
  };
  return (
    <section className={styles.panel} aria-busy={busy}>
      {dialog}
      <div className={styles.line}>
        <strong>{connected ? (view.account ?? t('fcActive')) : t('fcReady')}</strong>
        <span>{view?.app_id}</span>
        {busy && <span role="status">{t('fcWaiting')}</span>}
        <button
          type="button"
          className={buttons.link}
          disabled={busy}
          onClick={() => {
            void request();
          }}
        >
          {t('fcRefresh')}
        </button>
        {id && (
          <button
            type="button"
            className={buttons.destructive}
            disabled={busy}
            onClick={() => void disconnect()}
          >
            {onboarding ? t('fcCancel') : t('disconnect')}
          </button>
        )}
      </div>
      <p>{local ? t('fcLocalHint') : t('fcCloudHint')}</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {view?.state === 'unavailable' && (
        <p role="status">{local ? t('fcNativeUnavailable') : t('fcUnavailable')}</p>
      )}
      {view?.state === 'expired' && <p role="status">{t('fcTimeout')}</p>}
      {view?.state === 'not_connected' && manualBinding !== view.binding && (
        <div className={styles.box}>
          <p>{t('fcChooseHint')}</p>
          <div className={styles.line}>
            <button
              className={buttons.primary}
              type="button"
              disabled={busy}
              onClick={() => open({ create: {} })}
            >
              {t('fcNewApp')}
            </button>
            <button
              className={buttons.secondary}
              type="button"
              disabled={busy}
              onClick={() => setManualBinding(view.binding)}
            >
              {t('fcExisting')}
            </button>
          </div>
          {!local && view.bot_app_id && view.bot_channel_id && (
            <div className={styles.item}>
              <div className={styles.line}>
                <strong>{t('fcBotApp')}</strong>
                <span>{view.bot_app_id}</span>
                <button
                  className={buttons.secondary}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (view.bot_app_id && view.bot_channel_id)
                      open({
                        reuse_bot: { app_id: view.bot_app_id, channel_id: view.bot_channel_id },
                      });
                  }}
                >
                  {t('fcUseBot')}
                </button>
              </div>
              <p>{t('fcReuseHint')}</p>
            </div>
          )}
          <PersonalPermissions />
        </div>
      )}
      {view?.state === 'not_connected' && manualBinding === view.binding && (
        <form
          key={view.binding}
          className={styles.box}
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const credentials = {
              app_id: String(form.get('app')).trim(),
              app_secret: String(form.get('secret')).trim(),
            };
            e.currentTarget.reset();
            open({ begin: credentials });
          }}
        >
          <p>{t('fcSetup')}</p>
          <PersonalPermissions />
          <label>
            {t('fcApp')}
            <input
              name="app"
              required
              maxLength={80}
              placeholder={t('fcPrefix')}
              autoComplete="off"
            />
          </label>
          <label>
            {t('fcSecret')}
            <input
              name="secret"
              type="password"
              required
              maxLength={512}
              autoComplete="new-password"
            />
          </label>
          <div className={styles.line}>
            <button type="submit" className={buttons.primary} disabled={busy}>
              {t('fcStart')}
            </button>
            <button
              type="button"
              className={buttons.secondary}
              disabled={busy}
              onClick={() => setManualBinding(undefined)}
            >
              {t('fcChoose')}
            </button>
          </div>
        </form>
      )}
      {view?.state === 'creating' && (
        <div className={styles.box}>
          <p>{t('fcCreating')}</p>
          <button type="button" disabled={busy} className={buttons.primary} onClick={() => open()}>
            {t('fcContinueCreation')}
          </button>
        </div>
      )}
      {view?.state === 'app_ready' && id && (
        <div className={styles.box}>
          <p>{t('fcCreated')}</p>
          <PersonalPermissions />
          <button
            type="button"
            disabled={busy}
            className={buttons.primary}
            onClick={() => open({ authorize: { connection_id: id } })}
          >
            {t('fcStart')}
          </button>
        </div>
      )}
      {view?.state === 'pending' && (
        <div className={styles.box}>
          <p>{t('fcPending')}</p>
          <button type="button" disabled={busy} className={buttons.primary} onClick={() => open()}>
            {t('fcResume')}
          </button>
        </div>
      )}
      {connected && view.app_id && /^cli_[a-z0-9_]{2,76}$/i.test(view.app_id) && (
        <div className={styles.access}>
          <button
            type="button"
            className={buttons.link}
            disabled={busy}
            onClick={() => open(undefined, view.app_id ?? undefined)}
          >
            {t('fsPermissions')}
            <Icon
              className="connector-line-icon"
              name="arrow-up-right-16"
              width="16"
              height="16"
              aria-hidden="true"
            />
          </button>
        </div>
      )}
    </section>
  );
}
