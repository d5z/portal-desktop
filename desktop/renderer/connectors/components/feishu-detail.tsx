import { useId, useState, type ReactNode } from 'react';
import type { ConnectorResources } from '../../../shared/home/connectors';
import { feishuAppId, feishuChatUrl, type FeishuSetting } from '../../../shared/home/feishu';
import { t } from '../../locales/home';
import { t as common } from '../../shared/locales/common';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { ConnectorIcon } from '../../shared/components/connector-icon';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Toast } from '../../shared/components/toast';
import { Icon } from '../../shared/icons/icon';
import type { FeishuEntry } from '../models/catalog';
import { feishuStartingHint, feishuStatus } from '../models/feishu';
import type { BotToolAPI } from '../hooks/use-connector-tools';
import { useFeishuBot } from '../hooks/use-feishu-bot';
import { FeishuVerification } from './feishu-verification';
import { FeishuTools } from './feishu-tools';
import { FeishuPersonal } from './feishu-personal';
import styles from './feishu.module.scss';
import personal from './feishu-personal.module.scss';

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
  const [tab, setTab] = useState<'bot' | 'personal'>('bot');
  const {
    bot,
    bound,
    chatAppId,
    run,
    busy,
    error,
    toolError,
    refresh,
    request,
    timedOut,
    openPage,
  } = useFeishuBot(resources, tab === 'bot', openBrowser, kit.expectedBeingId);
  const { confirm, dialog } = useConfirmation();
  const [runtime, setRuntime] = useState<'cloud' | 'local'>('cloud');
  const local = tab === 'personal' && !!resources.localFeishu && runtime === 'local';
  const tabs = useId();
  const [manual, setManual] = useState(false);
  const desktopHintId = useId();
  const state = bot?.state;
  const reconnect = bot?.state === 'not_connected' && bot.previously_connected;
  const expired = state === 'expired' || (state === 'pending' && timedOut);
  const setup = state === 'not_connected' || state === 'check_app' || expired;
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
    await run({
      configure: {
        setting:
          setting === 'allow_other_mentions' && enabled ? 'allow_other_mentions_with_cli' : setting,
        enabled,
      },
    });
  };
  const change = async (action: 'disable' | 'unlink') => {
    const [title, message] =
      action === 'disable' ? [t('fsStop'), t('fsStopHint')] : [t('fsUnlink'), t('fsUnlinkHint')];
    if (
      await confirm({
        title,
        message,
        detail: bot?.app_id ?? bot?.being_id,
        buttons: [common('cancel'), title],
      })
    )
      await run(action, { confirmed: bot });
  };
  const appId = bot?.app_id;
  // Older Homes use starting for a reconnect and can still provide a working chat link.
  const showChat = bound && !(state === 'starting' && bot?.publication_status);
  const chatUrl = chatAppId && feishuChatUrl(chatAppId);
  const registrationId = bot?.registration_id;
  const stopWaiting = async (next: 'cancel' | 'existing') => {
    if (!registrationId) return;
    const existing = next === 'existing';
    const title = existing ? t('fsExisting') : t('fsCancelCreation');
    const accepted = await confirm({
      title,
      message: existing ? t('fsSwitchHint') : t('fsCancelHint'),
      buttons: [t('fsKeepWaiting'), title],
    });
    if (!accepted) return;
    const result = await run({ cancel: { registration_id: registrationId } });
    if (result?.state === 'not_connected') setManual(existing);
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
  const botBody = (
    <>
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
            {expired
              ? t('fsExpiredHint')
              : state === 'check_app' || manual
                ? t('fsExistingHint')
                : reconnect
                  ? t('fsReconnectHint')
                  : t('fsIntroHint')}
          </p>
          {!manual && !expired && state !== 'check_app' ? (
            <div className={styles.actions}>
              <button
                type="button"
                className={reconnect ? styles.secondary : styles.primary}
                disabled={busy}
                onClick={() => void openPage('create')}
              >
                {t('fsCreate')}
              </button>
              <button
                type="button"
                className={reconnect ? styles.primary : styles.secondary}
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
                {t('fsAppId')}
                <input
                  name="app_id"
                  placeholder={t('fsAppIdPlaceholder')}
                  required
                  pattern={feishuAppId.source}
                  maxLength={80}
                  spellCheck={false}
                />
              </label>
              <label>
                {t('fsAppSecret')}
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
      {state === 'pending' && !timedOut && (
        <section className={styles.setup}>
          <p>{registrationId ? t('fsResumeHint') : t('fsWaitingHint')}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => void openPage('reopen')}
            >
              {t('fsReview')}
            </button>
            {registrationId && (
              <>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => void stopWaiting('existing')}
                >
                  {t('fsExisting')}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => void stopWaiting('cancel')}
                >
                  {t('fsCancelCreation')}
                </button>
              </>
            )}
          </div>
        </section>
      )}
      {state === 'starting' && (
        <p className="field-help">{feishuStartingHint(bot?.publication_status)}</p>
      )}
      {state === 'offline' && <p className="field-help">{t('fsOfflineHint')}</p>}
      {showChat && chatAppId === null && <p className="field-help">{t('fsChatUnavailable')}</p>}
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
                              {settings.owner_verified
                                ? t('fsVerified')
                                : online
                                  ? t('fsVerifyNeeded')
                                  : t('fsVerifyOffline')}
                            </span>
                            <FeishuVerification
                              key={JSON.stringify([
                                bot.being_id,
                                bot.app_id,
                                state,
                                sessionVersion?.(),
                              ])}
                              request={request}
                              appId={bot.app_id}
                              verified={!!settings.owner_verified}
                              disabled={!online || busy}
                              refresh={refresh}
                            />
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
    </>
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
            <span className="connector-runtime-tab">{local ? t('local') : t('cloud')}</span>
          </div>
        </div>
      </header>
      <SegmentedTabs<'bot' | 'personal'>
        className={personal.tabs}
        label={kit.name}
        value={tab}
        options={[
          {
            id: tabs + '-bot',
            value: 'bot',
            label: (
              <>
                <Icon name="settings-agents" aria-hidden="true" />
                {t('fcBot')}
              </>
            ),
            controls: tabs + '-panel',
          },
          {
            id: tabs + '-personal',
            value: 'personal',
            label: (
              <>
                <Icon name="person" aria-hidden="true" />
                {t('fcPersonal')}
              </>
            ),
            controls: tabs + '-panel',
          },
        ]}
        onChange={setTab}
      />
      <div role="tabpanel" id={tabs + '-panel'} aria-labelledby={tabs + '-' + tab}>
        <p className={styles.note}>
          {t(tab === 'bot' ? 'fcBotDescription' : 'fcPersonalDescription')}
        </p>
        {tab === 'bot' ? (
          <>
            <div className={styles.summary}>
              <div
                className={styles.status}
                role="status"
                data-publication={bot?.publication_status}
                data-state={expired ? 'expired' : state}
              >
                {state === 'starting' && !bot?.publication_status && (
                  <span className="connector-loading-spinner" aria-hidden="true" />
                )}
                {state
                  ? feishuStatus(expired ? 'expired' : state, bot?.publication_status)
                  : error?.kind === 'restricted'
                    ? t('fsAccessRestricted')
                    : busy
                      ? common('loading')
                      : t('loadFailed')}
                {bot && <span className={styles.beingId}>{bot.being_id}</span>}
              </div>
              <div className={styles.actions}>
                {showChat && (
                  <button
                    type="button"
                    className={state === 'disabled' ? styles.secondary : styles.primary}
                    disabled={!chatUrl}
                    title={chatAppId === null ? t('fsChatUnavailable') : undefined}
                    onClick={() => chatUrl && window.open(chatUrl, '_blank', 'noopener,noreferrer')}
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
                {bound && state !== 'disabled' && (
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() => void change('disable')}
                  >
                    {t('fsStop')}
                  </button>
                )}
                {bound && (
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
                className={'connector-refresh ' + styles.refresh}
                title={t('fsRefresh')}
                aria-label={t('fsRefresh')}
                aria-busy={busy}
                disabled={busy}
                onClick={() => void refresh()}
              >
                <Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" />
              </button>
            </div>
            {botBody}
          </>
        ) : (
          <>
            <div className={personal.modes}>
              <SegmentedTabs<'cloud' | 'local'>
                choice
                label={t('kitRuntime')}
                value={local ? 'local' : 'cloud'}
                options={[
                  { value: 'cloud', label: t('fcCloud') },
                  {
                    value: 'local',
                    label: t('fcLocal'),
                    disabled: !resources.localFeishu,
                    describedBy: resources.localFeishu ? undefined : desktopHintId,
                  },
                ]}
                onChange={setRuntime}
              />
              {!resources.localFeishu && <span id={desktopHintId}>{t('fcDesktop')}</span>}
            </div>
            {state === 'not_connected' && (
              <p className={styles.note} role="status">
                {t('fcBotMissing')}
              </p>
            )}
            <FeishuPersonal
              key={JSON.stringify([local, sessionVersion?.()])}
              resources={resources}
              openBrowser={openBrowser}
              local={local}
              expectedBeingId={kit.expectedBeingId}
            />
          </>
        )}
      </div>
    </div>
  );
}
