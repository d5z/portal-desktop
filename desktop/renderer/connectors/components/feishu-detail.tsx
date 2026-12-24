import { useState, type ReactNode } from 'react';
import type { HomeConnectorCatalogItem } from '../../../shared/home/api';
import type { ConnectorResources } from '../../../shared/home/connectors';
import { feishuAppId, feishuChatUrl, type FeishuSetting } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { t as common } from '../../shared/locales/common';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { ConnectorIcon } from '../../shared/components/connector-icon';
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
  restrictedFallback,
  onLegacy,
}: {
  kit: FeishuEntry;
  resources: ConnectorResources;
  api: BotToolAPI;
  sessionVersion?: () => number | undefined;
  back?: ReactNode;
  restrictedFallback?: ReactNode;
  onLegacy: (kit: HomeConnectorCatalogItem) => void;
}) {
  const { bot, run, busy, restricted, error, toolError, refresh, request } =
    useFeishuBot(resources);
  const { confirm, dialog } = useConfirmation();
  const [manual, setManual] = useState(false);
  if (restricted && restrictedFallback) return restrictedFallback;
  const state = bot?.state;
  const setup = state === 'not_connected' || state === 'check_app' || state === 'expired';
  const online = state === 'connected';
  const settings = bot?.settings;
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
  const change = async (action: 'disable' | 'unlink' | 'begin') => {
    const [title, message] =
      action === 'begin'
        ? [t('fsCreate'), t('fsCreateHint')]
        : action === 'disable'
          ? [t('fsStop'), t('fsStopHint')]
          : [t('fsUnlink'), t('fsUnlinkHint')];
    if (await confirm({ title, message, detail: bot?.app_id, buttons: [common('cancel'), title] }))
      await run(action);
  };
  const chatUrl = online && bot?.app_id && feishuChatUrl(bot.app_id);
  const verificationUrl = bot?.verification_url;
  const open = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');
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
          <div className={styles.status} role="status" data-state={state}>
            {state
              ? feishuStatus(state)
              : restricted
                ? t('fsAccessRestricted')
                : busy
                  ? common('loading')
                  : t('loadFailed')}
            {bot && <span>{bot.being_id}</span>}
          </div>
        </div>
        <div className={styles.actions}>
          {chatUrl && (
            <button type="button" className={styles.primary} onClick={() => open(chatUrl)}>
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
        </div>
      </header>
      {restricted ? (
        <p className={styles.note} role="status">
          {kit.legacy.length ? t('fsPersonalOnly') : error}
        </p>
      ) : (
        error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )
      )}
      {setup && (
        <section className={styles.setup}>
          <h4>{t('feishuIntro')}</h4>
          <p>
            {state === 'check_app'
              ? t('fsExistingHint')
              : state === 'expired'
                ? t('fsExpiredHint')
                : t('fsIntroHint')}
          </p>
          {!manual && state !== 'check_app' ? (
            <div className={styles.actions}>
              <button
                type="button"
                className={styles.primary}
                disabled={busy}
                onClick={() => void change('begin')}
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
                {state !== 'check_app' && (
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
      {state === 'pending' && verificationUrl && (
        <section className={styles.setup}>
          <p>{t('fsWaitingHint')}</p>
          <button type="button" className={styles.primary} onClick={() => open(verificationUrl)}>
            {t('fsReview')}
          </button>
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
            bot.tools &&
            (bot.tools.installation_id ? (
              <FeishuTools
                key={bot.tools.channel_id + bot.tools.installation_id}
                installationId={bot.tools.installation_id}
                channelId={bot.tools.channel_id}
                appId={bot.app_id}
                api={api}
                sessionVersion={sessionVersion}
                busy={busy}
                request={request}
              />
            ) : (
              toolError && (
                <p role="alert" className="form-error">
                  {toolError}
                </p>
              )
            ))}
          {(online || state === 'offline' || (state === 'starting' && settings)) && (
            <details className={styles.disclosure}>
              <summary>
                {t('fsManage')}
                <Icon
                  className="connector-line-icon"
                  name="chevron-down"
                  width="16"
                  height="16"
                  aria-hidden="true"
                />
              </summary>
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => void change('disable')}
                >
                  {t('fsStop')}
                </button>
                {online && bot.app_id && (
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
            </details>
          )}
        </>
      )}
      <details className={styles.disclosure} open={kit.legacy.length > 0}>
        <summary>
          {t('fsPersonal')}
          {!kit.legacy.length && <small>{t('fsLater')}</small>}
          <Icon
            className="connector-line-icon"
            name="chevron-down"
            width="16"
            height="16"
            aria-hidden="true"
          />
        </summary>
        <p>{t('fsPersonalHint')}</p>
        {kit.legacy.map((item) => (
          <button
            type="button"
            key={item.release_id}
            className={styles.secondary}
            disabled={busy}
            onClick={() => onLegacy(item)}
          >
            {t('fsLegacy')} · {item.name}
          </button>
        ))}
      </details>
    </div>
  );
}
