import { useState, type ReactNode } from 'react';
import type { ConnectorResources } from '../../../shared/home/connectors';
import { feishuAppId, feishuChatUrl, type FeishuSetting } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { t as common } from '../../shared/locales/common';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { ConnectorIcon } from '../../shared/components/connector-icon';
import { Toast } from '../../shared/components/toast';
import { Icon } from '../../shared/icons/icon';
import type { FeishuEntry } from '../models/catalog';
import { feishuStatus } from '../models/feishu';
import type { BotToolAPI } from '../hooks/use-connector-tools';
import { useFeishuBot } from '../hooks/use-feishu-bot';
import { FeishuVerification } from './feishu-verification';
import { FeishuTools } from './feishu-tools';
import styles from './feishu.module.scss';

function Setting({
  title,
  hint,
  checked,
  disabled,
  change,
  children,
}: {
  title: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  change: (enabled: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className={styles.setting}>
      <label className={'connector-tool ' + styles.toggle}>
        <span>
          <strong>{title}</strong>
          <small>{hint}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label={title}
          checked={checked}
          disabled={disabled}
          onChange={(e) => change(e.target.checked)}
        />
      </label>
      {children}
    </div>
  );
}

export function FeishuDetail({
  kit,
  resources,
  api,
  sessionVersion,
  back,
  openBrowser,
}: {
  kit: FeishuEntry;
  resources: ConnectorResources;
  api: BotToolAPI;
  sessionVersion?: () => number | undefined;
  back?: ReactNode;
  openBrowser?: (url: string) => Promise<void>;
}) {
  const { bot, run, busy, error, toolError, refresh, request, timedOut, openPage } = useFeishuBot(
    resources,
    openBrowser,
  );
  const { confirm, dialog } = useConfirmation();
  const [manual, setManual] = useState(false);
  const state = bot?.state;
  const expired = state === 'expired' || (state === 'pending' && timedOut);
  const setup = state === 'not_connected' || state === 'check_app' || expired;
  const online = state === 'connected';
  const settings = bot?.settings;
  const canStop = online || state === 'offline' || (state === 'starting' && !!settings);
  const configure = async (setting: FeishuSetting, enabled: boolean) => {
    if (
      enabled &&
      (setting === 'allow_other_mentions' ||
        (setting === 'group_mention' && settings?.allow_other_mentions)) &&
      !(await confirm({
        title: t('fsGuestsTitle'),
        message: t('fsGuestsRisk'),
        buttons: [common('cancel'), t('fsGuestsConfirm')],
      }))
    )
      return;
    await run({ configure: { setting, enabled } });
  };
  const change = async (action: 'disable' | 'unlink') => {
    const [title, message] =
      action === 'disable' ? [t('fsStop'), t('fsStopHint')] : [t('fsUnlink'), t('fsUnlinkHint')];
    if (await confirm({ title, message, detail: bot?.app_id, buttons: [common('cancel'), title] }))
      await run(action);
  };
  const appId = bot?.app_id;
  const chatUrl = online && appId && feishuChatUrl(appId);
  const verificationUrl = bot?.verification_url;
  const registrationId = bot?.registration_id;
  const stopWaiting = async (useExisting: boolean) => {
    if (!registrationId) return;
    const title = useExisting ? t('fsExisting') : t('fsCancelCreation');
    const accepted = await confirm({
      title,
      message: useExisting ? t('fsSwitchHint') : t('fsCancelHint'),
      buttons: [t('fsKeepWaiting'), title],
    });
    if (!accepted) return;
    const result = await run({ cancel: { registration_id: registrationId } });
    if (result?.state === 'not_connected') setManual(useExisting);
  };
  const permissions = appId && (
    <button
      type="button"
      className={styles.link}
      disabled={busy}
      onClick={() => void openPage({ url: 'https://open.feishu.cn/app/' + appId + '/auth' })}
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
  );
  const setting = (key: FeishuSetting, title: string, hint: string, children?: ReactNode) => (
    <Setting
      title={title}
      hint={hint}
      checked={!!settings?.[key]}
      disabled={!online || busy}
      change={(value) => void configure(key, value)}
    >
      {children}
    </Setting>
  );
  return (
    <div className={'connector-detail ' + styles.detail}>
      {dialog}
      <header className={styles.header}>
        {back}
        <ConnectorIcon name={kit.name} iconURL={kit.icon_url} />
        <div className={styles.identity}>
          <div className="connector-detail-name">
            <h3>{kit.name}</h3>
            <span className="connector-runtime-tab">{t('cloud')}</span>
          </div>
          <div className={styles.status} role="status" data-state={expired ? 'expired' : state}>
            {state
              ? feishuStatus(expired ? 'expired' : state)
              : error?.kind === 'restricted'
                ? t('fsAccessRestricted')
                : busy
                  ? common('loading')
                  : t('loadFailed')}
            {bot && <span>{bot.being_id}</span>}
          </div>
        </div>
        <div className={styles.actions}>
          {chatUrl && (
            <button
              type="button"
              className={styles.primary}
              onClick={() => window.open(chatUrl, '_blank', 'noopener,noreferrer')}
            >
              {t('fsChat')}
              <Icon
                className="connector-line-icon"
                name="arrow-up-right-16"
                width="16"
                height="16"
                aria-hidden="true"
              />
            </button>
          )}
          {state === 'disabled' && (
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => void run('resume')}
            >
              {t('fsResume')}
            </button>
          )}
          {canStop && (
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => void change('disable')}
            >
              {t('fsStop')}
            </button>
          )}
          {online && (
            <button
              type="button"
              className={styles.destructive}
              disabled={busy}
              onClick={() => void change('unlink')}
            >
              {t('fsUnlink')}
            </button>
          )}
        </div>
        <button
          type="button"
          className="connector-refresh"
          title={t('fsRefresh')}
          aria-label={t('fsRefresh')}
          aria-busy={busy}
          disabled={busy}
          onClick={() => void refresh()}
        >
          <Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" />
        </button>
      </header>
      {error?.kind === 'toast' ? (
        <Toast id="feishu-create-toast" message={error.message} tone="error" />
      ) : error?.kind === 'restricted' ? (
        <p className={styles.note} role="status">
          {error.message}
        </p>
      ) : (
        error && (
          <p role="alert" className="form-error">
            {error.message}
          </p>
        )
      )}
      {setup && (
        <section className={styles.setup}>
          <h4>{t('feishuIntro')}</h4>
          <p>
            {state === 'check_app'
              ? t('fsExistingHint')
              : expired
                ? t('fsExpiredHint')
                : t('fsIntroHint')}
          </p>
          {!manual && !expired && state !== 'check_app' ? (
            <div className={styles.actions}>
              <button
                type="button"
                className={styles.primary}
                disabled={busy}
                onClick={() => void openPage('create')}
              >
                {t('fsCreate')}
              </button>
              <button
                type="button"
                className={styles.secondary}
                disabled={busy}
                onClick={() => setManual(true)}
              >
                {t('fsExisting')}
              </button>
            </div>
          ) : (
            <form
              className={styles.form}
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const app_id = String(data.get('app_id')).trim();
                const app_secret = String(data.get('app_secret')).trim();
                e.currentTarget.reset();
                void run({ connect: { app_id, app_secret } }).then((ok) => {
                  if (ok) setManual(false);
                });
              }}
            >
              <label>
                App ID
                <input
                  name="app_id"
                  placeholder="cli_…"
                  required
                  pattern={feishuAppId.source}
                  maxLength={80}
                  spellCheck={false}
                />
              </label>
              <label>
                App Secret
                <input
                  name="app_secret"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={256}
                />
              </label>
              <div className={styles.actions}>
                <button type="submit" className={styles.primary} disabled={busy}>
                  {t('fsConnect')}
                </button>
                {state === 'expired' && (
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() => void openPage('create')}
                  >
                    {t('fsCreate')}
                  </button>
                )}
                {state === 'not_connected' && (
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() => setManual(false)}
                  >
                    {common('cancel')}
                  </button>
                )}
              </div>
            </form>
          )}
        </section>
      )}
      {state === 'pending' && !timedOut && (registrationId || verificationUrl) && (
        <section className={styles.setup}>
          <p>{t('fsWaitingHint')}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => {
                if (registrationId) void openPage({ registration_id: registrationId });
                else if (verificationUrl) void openPage({ url: verificationUrl });
              }}
            >
              {t('fsReview')}
            </button>
            {registrationId && (
              <>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => void stopWaiting(true)}
                >
                  {t('fsExisting')}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => void stopWaiting(false)}
                >
                  {t('fsCancelCreation')}
                </button>
              </>
            )}
          </div>
        </section>
      )}
      {state === 'starting' && <p className="field-help">{t('fsStartingHint')}</p>}
      {state === 'offline' && <p className="field-help">{t('fsOfflineHint')}</p>}
      {bot && !setup && state !== 'pending' && (
        <>
          {settings ? (
            <section className={styles.section}>
              <h4>{t('fsMessages')}</h4>
              <div className={styles.rows}>
                {setting('private_chat', t('fsPrivate'), t('fsPrivateHint'))}
                {setting(
                  'group_mention',
                  t('fsGroup'),
                  t('fsGroupHint'),
                  settings.group_mention &&
                    settings.owner_verified !== undefined &&
                    settings.allow_other_mentions !== undefined && (
                      <div className={styles.nested}>
                        {setting(
                          'allow_other_mentions',
                          t('fsGuests'),
                          settings.allow_other_mentions ? t('fsGuestsOn') : t('fsGuestsOff'),
                        )}
                        {!settings.allow_other_mentions && (
                          <div className={styles.ownership}>
                            <span data-verified={settings.owner_verified}>
                              {settings.owner_verified ? t('fsVerified') : t('fsVerifyNeeded')}
                            </span>
                            {online && (
                              <FeishuVerification
                                key={bot.app_id}
                                request={request}
                                appId={bot.app_id}
                                verified={!!settings.owner_verified}
                                disabled={busy}
                                refresh={refresh}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    ),
                )}
                {setting('proactive', t('fsPush'), t('fsPushHint'))}
              </div>
            </section>
          ) : (
            online && <p className="field-help">{t('fsNoSettings')}</p>
          )}
          {online &&
            (bot.tools?.installation_id ? (
              <FeishuTools
                key={bot.tools.channel_id + bot.tools.installation_id}
                installationId={bot.tools.installation_id}
                channelId={bot.tools.channel_id}
                actions={permissions}
                api={api}
                resources={resources}
                sessionVersion={sessionVersion}
                busy={busy}
                request={request}
              />
            ) : (
              <>
                {permissions}
                {toolError && (
                  <p role="alert" className="form-error">
                    {toolError}
                  </p>
                )}
              </>
            ))}
        </>
      )}
    </div>
  );
}
