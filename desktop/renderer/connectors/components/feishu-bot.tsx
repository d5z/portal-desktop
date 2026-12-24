import type { HomeConnectorAPI } from '../../../shared/home/api';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  feishuBotPath,
  type BotToolCommand,
  type ConnectorResources,
  type FeishuBotView,
  type FeishuBotSettings,
} from '../../../shared/home/connectors';
import { GroupAccess } from './feishu-group-access';
import { FeishuTools } from './feishu-tools';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';

export function feishuBotStatus(state: FeishuBotView['state']) {
  const labels = {
    pending: t('feishuWait'),
    expired: t('feishuExpired'),
    check_app: t('feishuCheck'),
    connected: t('feishuOnline'),
    not_connected: t('feishuNone'),
    disabled: t('feishuStopped'),
    starting: t('feishuPending'),
    offline: t('feishuOffline'),
  };
  return labels[state];
}

function botError(error: unknown, starting: boolean) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
  switch (code) {
    case 'feishu_gateway_unavailable':
      return starting ? t('feishuStartFailed') : t('feishuError');
    case 'feishu_bot_unavailable':
      return t('feishuUnavailable');
    case 'feishu_bot_no_being':
      return t('feishuNoBeing');
    case 'feishu_bot_changed':
      return t('feishuChanged');
    case 'feishu_bot_invalid_credentials':
      return t('feishuCredentials');
    case 'feishu_bot_in_use':
      return t('feishuInUse');
    case 'feishu_bot_profile_unavailable':
      return t('feishuProfile');
    default:
      return t('feishuError');
  }
}

type Change =
  | { tool: { channel_id: string; command: BotToolCommand } }
  | {
      configure: {
        setting:
          | Exclude<keyof FeishuBotSettings, 'owner_verified' | 'pairing_code' | 'pairing_receipt'>
          | 'pair_owner';
        enabled: boolean;
      };
    }
  | 'begin'
  | 'poll'
  | 'unlink'
  | 'disable'
  | 'resume'
  | { connect: { app_id: string; app_secret: string } };
export function FeishuBot({
  resources,
  api,
}: {
  resources?: ConnectorResources;
  api?: HomeConnectorAPI;
}) {
  const [bot, setBot] = useState<FeishuBotView>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [editing, setEditing] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const request = useCallback(
    async (action?: Change, expected?: string) => {
      if (!resources || flight.current || (action && !expected)) return;
      const controller = new AbortController();
      flight.current = controller;
      if (action !== 'poll') setBusy(true);
      setError('');
      setEditing(false);
      setUnlinking(false);
      try {
        const ctx = await resources.context();
        if (controller.signal.aborted) return;
        const result = await resources.request<FeishuBotView>(
          ctx,
          feishuBotPath,
          action ? 'PUT' : 'GET',
          action ? { expected_being_id: expected, action } : undefined,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          if (expected && result.being_id !== expected) throw new Error(t('feishuChanged'));
          if (
            typeof action === 'object' &&
            'tool' in action &&
            action.tool.channel_id !== result.tools?.channel_id
          )
            throw new Error(t('feishuChanged'));
          setBot(
            result.tools ? { ...result, tools: { ...result.tools, output: undefined } } : result,
          );
          if (typeof action === 'object' && 'tool' in action) {
            return result.tools;
          }
          // An explicit null means Home supports installing tools for this binding.
          if (
            api &&
            result.state === 'connected' &&
            result.tools?.installation_id === null &&
            (action === undefined ||
              action === 'poll' ||
              action === 'resume' ||
              action === 'begin' ||
              (typeof action === 'object' && 'connect' in action))
          ) {
            const channel = result.tools.channel_id;
            setBusy(true);
            try {
              const installed = await resources.request<FeishuBotView>(
                ctx,
                feishuBotPath,
                'PUT',
                {
                  expected_being_id: result.being_id,
                  action: { tool: { channel_id: channel, command: { install: {} } } },
                },
                controller.signal,
              );
              if (controller.signal.aborted) return;
              if (
                installed.being_id === result.being_id &&
                installed.state === 'connected' &&
                installed.tools?.channel_id === channel &&
                installed.tools.installation_id
              ) {
                setBot(installed);
              }
            } catch {
              // Keep the connected bot visible. Refresh retries tool setup independently.
            }
          }
          if (action === 'begin' && result.state === 'pending' && result.verification_url)
            window.open(result.verification_url, '_blank', 'noopener,noreferrer');
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          if (typeof action === 'object' && 'tool' in action) throw e;
          setError(botError(e, action === 'begin'));
          setBot(undefined);
        }
      } finally {
        if (flight.current === controller) {
          flight.current = null;
          setBusy(false);
        }
      }
    },
    [api, resources],
  );
  function run(action?: Change) {
    return request(action, bot?.being_id);
  }
  useEffect(() => {
    void request();
    return () => {
      flight.current?.abort();
      flight.current = null;
    };
  }, [request]);
  useEffect(() => {
    if (bot?.state !== 'pending' && bot?.state !== 'starting') return;
    const timer = window.setInterval(
      () => void request(bot.state === 'pending' ? 'poll' : undefined, bot.being_id),
      6000,
    );
    return () => window.clearInterval(timer);
  }, [bot?.state, bot?.being_id, request]);
  const setup =
    bot?.state === 'not_connected' || bot?.state === 'expired' || bot?.state === 'check_app';
  const waiting = bot?.state === 'pending';
  const finishing = bot?.state === 'starting' && !bot.settings;
  const resume = bot?.state === 'disabled';
  const switches = [
    ['private_chat', t('botPrivate'), t('botPrivateHelp')],
    ['group_mention', t('botGroup'), t('botGroupHelp')],
    ['proactive', t('botPush'), t('botPushHelp')],
  ] as const;
  const settings = bot?.settings;
  return (
    <section className="connector-info-section" aria-label={t('feishuBot')}>
      <h4>{t('feishuBot')}</h4>
      <div className="connector-app-summary connector-auto-channel">
        <div className="connector-auto-channel-copy">
          <strong role="status">
            {busy
              ? commonText('loading')
              : bot
                ? feishuBotStatus(bot.state)
                : !resources
                  ? t('feishuUnavailable')
                  : null}
          </strong>
          {bot && <small>{bot.being_id}</small>}
          <p className="field-help">
            {finishing
              ? t('feishuFinishing')
              : waiting
                ? t('feishuWaitHelp')
                : setup
                  ? t('feishuAutoHelp')
                  : t('feishuBotHelp')}
          </p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="connector-auto-channel-actions">
          {resources && (
            <button
              type="button"
              disabled={busy || editing}
              onClick={() => void run(waiting ? 'poll' : undefined)}
            >
              {t('feishuRefresh')}
            </button>
          )}
          {bot?.state === 'connected' && bot.app_id && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                window.open(
                  'https://applink.feishu.cn/client/bot/open?appId=' + bot.app_id,
                  '_blank',
                  'noopener,noreferrer',
                )
              }
            >
              {t('feishuChat')}
            </button>
          )}
          {waiting && bot.verification_url && (
            <button
              type="button"
              className="primary"
              onClick={() => window.open(bot.verification_url, '_blank', 'noopener,noreferrer')}
            >
              {t('feishuReview')}
            </button>
          )}
          {bot && setup && !editing && bot.state !== 'check_app' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (window.confirm(t('feishuCreateConfirm'))) void run('begin');
              }}
            >
              {t('feishuAuto')}
            </button>
          )}
          {bot && !setup && !waiting && !finishing && !editing && (
            <button
              type="button"
              className={resume ? 'primary' : 'danger'}
              disabled={busy}
              onClick={() => (resume ? void run('resume') : setEditing(true))}
            >
              {resume ? t('feishuResume') : t('feishuStop')}
            </button>
          )}
          {bot?.state === 'connected' && bot.app_id && !editing && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setUnlinking(true);
                setEditing(true);
              }}
            >
              {t('feishuUnlink')}
            </button>
          )}
        </div>
      </div>
      {bot &&
        !setup &&
        !waiting &&
        !finishing &&
        (settings ? (
          <div className="connector-tools">
            <div className="connector-tool-list">
              {switches
                .filter(([key]) => settings[key] !== undefined)
                .map(([setting, label, help]) => (
                  <Fragment key={setting}>
                    <label className="connector-tool">
                      <span>
                        <strong>{label}</strong>
                        <small>{help}</small>
                      </span>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={label}
                        checked={settings[setting]}
                        disabled={busy || editing}
                        onChange={(event) =>
                          void run({ configure: { setting, enabled: event.target.checked } })
                        }
                      />
                    </label>
                    {setting === 'group_mention' &&
                      settings.group_mention &&
                      settings.allow_other_mentions !== undefined &&
                      settings.owner_verified !== undefined &&
                      resources && (
                        <GroupAccess
                          key={bot.being_id + ':' + bot.app_id}
                          bot={bot}
                          settings={settings}
                          resources={resources}
                          disabled={busy || editing || bot.state !== 'connected'}
                          save={(enabled) =>
                            run({ configure: { setting: 'allow_other_mentions', enabled } })
                          }
                          refresh={() => void run()}
                        />
                      )}
                  </Fragment>
                ))}
            </div>
          </div>
        ) : (
          <p className="field-help">{t('botNoSettings')}</p>
        ))}
      {bot?.state === 'connected' && bot.tools && !editing && (
        <FeishuTools
          api={api}
          appId={bot.app_id}
          key={bot.tools.channel_id + (bot.tools.installation_id ?? '')}
          tools={bot.tools}
          busy={busy}
          send={(command) => run({ tool: { channel_id: bot.tools!.channel_id, command } })}
        />
      )}
      {setup && !editing && (
        <button className="primary" type="button" disabled={busy} onClick={() => setEditing(true)}>
          {t('feishuManual')}
        </button>
      )}
      {editing && (
        <form
          className="connector-preview"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void run(
              setup
                ? {
                    connect: {
                      app_id: String(data.get('app_id')).trim(),
                      app_secret: String(data.get('app_secret')).trim(),
                    },
                  }
                : unlinking
                  ? 'unlink'
                  : 'disable',
            );
          }}
        >
          <p>
            {setup
              ? t('feishuSetupHint')
              : unlinking
                ? t('feishuUnlinkPrompt') + ' ' + bot?.app_id
                : t('feishuConfirmStop')}
          </p>
          {setup && (
            <>
              <label>
                <span>{t('feishuAppId')}</span>
                <input
                  name="app_id"
                  autoComplete="off"
                  required
                  maxLength={80}
                  pattern="cli_[a-zA-Z0-9_]+"
                />
              </label>
              <label>
                <span>{t('feishuAppSecret')}</span>
                <input
                  type="password"
                  name="app_secret"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={256}
                />
              </label>
            </>
          )}
          <div className="connector-action-row">
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setUnlinking(false);
              }}
            >
              {commonText('cancel')}
            </button>
            <button type="submit" className={setup ? 'primary' : 'danger'}>
              {setup ? t('feishuSetup') : unlinking ? t('feishuUnlink') : t('feishuStop')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
