import { useContext, useState } from 'react';
import { personalPermissions } from '../../../shared/home/feishu-cli-scopes';
import { t } from '../../locales/home';
import { CodeClipboard } from '../../shared/components/clipboard';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { Icon } from '../../shared/icons/icon';
import { t as common } from '../../shared/locales/common';
import { useFeishuPersonal, type FeishuPersonalOptions } from '../hooks/use-feishu-personal';
import { personalStatus } from '../models/feishu';
import styles from './feishu-personal.module.scss';
import buttons from './feishu.module.scss';

function PersonalPermissions() {
  const copy = useContext(CodeClipboard);
  const [status, setStatus] = useState('');
  async function copyTemplate() {
    try {
      await copy(JSON.stringify(personalPermissions, null, 2));
      setStatus(t('fcCopiedScopes'));
    } catch {
      setStatus(t('fcCopyScopesFailed'));
    }
  }
  return (
    <div className={styles.permissions}>
      <Icon name="lucide-shield-check" width="17" height="17" aria-hidden="true" />
      <p>{t('fcUserScopesNotice')}</p>
      <div className={styles.line}>
        <button type="button" className={buttons.link} onClick={() => void copyTemplate()}>
          <Icon className="connector-line-icon" name="copy-16" aria-hidden="true" />
          {t('fcCopyScopes')}
        </button>
        {status && <span role="status">{status}</span>}
      </div>
    </div>
  );
}

export function FeishuPersonal(props: FeishuPersonalOptions) {
  const { local } = props;
  const { view, busy, installing, error, request, open } = useFeishuPersonal(props);
  const { confirm, dialog } = useConfirmation();
  const [manualBinding, setManualBinding] = useState<string>();
  const state = view?.state;
  const onboarding = state === 'creating' || state === 'app_ready' || state === 'pending';
  const id = view?.connection_id;
  const connected = state === 'connected' && !!id;
  const app = view?.app_id;
  const reuse =
    !local && view?.bot_app_id && view.bot_channel_id
      ? { app_id: view.bot_app_id, channel_id: view.bot_channel_id }
      : null;
  const disconnect = async () => {
    if (
      id &&
      (await confirm({
        title: onboarding ? t('fcCancel') : t('fsUnlink'),
        message: onboarding ? t('fcCancelDetail') : t('fcDisconnect'),
        detail: view.account ?? app ?? undefined,
        buttons: [common('cancel'), onboarding ? t('fcCancel') : t('confirmDisconnect')],
      }))
    ) {
      setManualBinding(undefined);
      await request({ disconnect: { connection_id: id } });
    }
  };
  const title = view ? personalStatus(view) : error ? t('loadFailed') : common('loading');
  return (
    <section className={styles.panel} aria-busy={busy}>
      {dialog}
      <p className={buttons.note}>{local ? t('fcLocalHint') : t('fcCloudHint')}</p>
      <p className={buttons.note}>{t('fcAttachmentNotice')}</p>
      <div className={buttons.setup}>
        <div className={styles.line}>
          <div className={styles.account}>
            <h4 title={connected ? title : undefined}>{title}</h4>
            {app && <span title={app}>{app}</span>}
          </div>
          {connected && (
            <span className={buttons.status} data-state="connected">
              {t('fcStatusOn')}
            </span>
          )}
          <button
            type="button"
            className={'connector-refresh ' + buttons.refresh}
            aria-label={t('fcRefresh')}
            title={t('fcRefresh')}
            aria-busy={busy}
            disabled={busy}
            onClick={() => void request()}
          >
            <Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" />
          </button>
        </div>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        {local && view?.local_cli === 'missing' ? (
          <div className={styles.install}>
            <span role="status">
              {t(installing ? 'fcInstalling' : id ? 'fcRepairHint' : 'fcInstallHint')}
            </span>
            {(id || error) && !installing && (
              <button
                type="button"
                className={buttons.secondary}
                disabled={busy}
                onClick={() => void request({ install: {} })}
              >
                {t('fcInstall')}
              </button>
            )}
          </div>
        ) : (
          state === 'unavailable' && (
            <p role="status">
              {t(
                !local
                  ? 'fcUnavailable'
                  : view?.local_cli === 'path'
                    ? 'fcInvalidPath'
                    : view?.local_cli === 'unsupported'
                      ? 'fcUnsupported'
                      : 'fcNativeUnavailable',
              )}
            </p>
          )
        )}
        {state === 'expired' && <p role="status">{t('fcTimeout')}</p>}
        {view?.state === 'not_connected' &&
          (manualBinding !== view.binding ? (
            <>
              <p>{t('fcChooseHint')}</p>
              <div className={buttons.actions}>
                <button
                  className={buttons.primary}
                  type="button"
                  disabled={busy}
                  onClick={() => open({ create: {} })}
                >
                  {t('fcNewApp')}
                  <Icon
                    className="connector-line-icon"
                    name="arrow-up-right-16"
                    aria-hidden="true"
                  />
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
              {reuse && (
                <div className={styles.reuse}>
                  <div className={styles.account}>
                    <strong>{t('fcBotApp')}</strong>
                    <span title={reuse.app_id}>{reuse.app_id}</span>
                  </div>
                  <button
                    className={buttons.secondary}
                    type="button"
                    disabled={busy}
                    onClick={() => open({ reuse_bot: reuse })}
                  >
                    {t('fcUseBot')}
                  </button>
                  <p>{t('fcReuseHint')}</p>
                </div>
              )}
            </>
          ) : (
            <form
              key={view.binding}
              className={buttons.form}
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                const app_id = String(form.get('app')).trim();
                const app_secret = String(form.get('secret')).trim();
                e.currentTarget.reset();
                open({ begin: { app_id, app_secret } });
              }}
            >
              <p>{t('fcSetup')}</p>
              <label>
                {t('fcApp')}
                <input
                  name="app"
                  required
                  maxLength={80}
                  spellCheck={false}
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
                  minLength={8}
                  maxLength={512}
                  autoComplete="new-password"
                />
              </label>
              <div className={buttons.actions}>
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
          ))}
        {onboarding && (
          <p role="status">
            {t(
              state === 'creating'
                ? 'fcCreating'
                : state === 'app_ready'
                  ? 'fcCreated'
                  : 'fcPending',
            )}
          </p>
        )}
        {id && (
          <div className={buttons.actions}>
            {onboarding && (
              <button
                type="button"
                disabled={busy}
                className={buttons.primary}
                onClick={() =>
                  open(state === 'app_ready' ? { authorize: { connection_id: id } } : undefined)
                }
              >
                {t(
                  state === 'creating'
                    ? 'fcContinueCreation'
                    : state === 'app_ready'
                      ? 'fcStart'
                      : 'fcResume',
                )}
              </button>
            )}
            {connected && app && /^cli_[a-z0-9_]{2,76}$/i.test(app) && (
              <button
                type="button"
                className={buttons.secondary}
                disabled={busy}
                onClick={() => open(undefined, app)}
              >
                {t('fsPermissions')}
                <Icon className="connector-line-icon" name="arrow-up-right-16" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className={onboarding ? buttons.secondary : buttons.destructive}
              disabled={busy}
              onClick={() => void disconnect()}
            >
              {onboarding ? t('fcCancel') : t('fsUnlink')}
            </button>
          </div>
        )}
        {(state === 'not_connected' || state === 'app_ready' || state === 'pending') && (
          <PersonalPermissions />
        )}
      </div>
    </section>
  );
}
