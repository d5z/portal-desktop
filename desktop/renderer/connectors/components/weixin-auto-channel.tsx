import { localized } from '../../../shared/i18n';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  weixinAutoChannelPath,
  type ConnectorContext,
  type ConnectorResources,
  type WeixinAutoChannel,
  type WeixinAutoChannelSettings,
} from '../../../shared/home/connectors';
import { publicErrorMessage } from '../../../shared/errors';

const labels = localized((): Record<WeixinAutoChannel['state'], string> => ({
  starting: t('startingAutomaticReplies'),
  running: t('automaticRepliesActive'),
  stopped: t('automaticRepliesStopped'),
  reauth_required: t('reconnectWechat'),
  error: t('automaticReplyError'),
}));

interface ChannelScope {
  signal: AbortSignal;
  context?: ConnectorContext;
  reading?: Promise<void>;
  writing: boolean;
  initialized: boolean;
  unavailable: boolean;
}

export function WeixinAutoChannelSettingsCard({
  resources,
  connectionId,
  installationId,
  profileId,
  canInitialize,
  busy,
  onToolsChanged,
  onReconnect,
}: {
  resources: ConnectorResources;
  connectionId: string;
  installationId: string;
  profileId?: string;
  canInitialize: boolean;
  busy: boolean;
  onToolsChanged: () => void;
  onReconnect: () => void;
}) {
  const path = weixinAutoChannelPath(connectionId);
  const scopeRef = useRef<ChannelScope | undefined>(undefined);
  const [channel, setChannel] = useState<WeixinAutoChannel>();
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);

  const readStatus = useEffectEvent(async (scope: ChannelScope) => {
    const { signal } = scope;
    try {
      const context = (scope.context ??= await resources.context());
      if (signal.aborted) return;
      const next = await resources.request<WeixinAutoChannel>(
        context,
        path,
        'GET',
        undefined,
        signal,
      );
      if (signal.aborted) return;
      setReadError('');
      if (
        next.state === 'stopped' &&
        !next.binding_id &&
        !scope.initialized &&
        !scope.writing &&
        !busy &&
        canInitialize &&
        profileId
      ) {
        scope.initialized = true;
        const body = {
          enabled: true,
          profile_id: profileId,
          installation_id: installationId,
          initialize_only: true,
        } satisfies WeixinAutoChannelSettings;
        try {
          const initialized = await resources.request<WeixinAutoChannel>(
            context,
            path,
            'PUT',
            body,
            signal,
          );
          if (!signal.aborted) {
            setChannel(initialized);
            onToolsChanged();
          }
        } catch (error) {
          if (!signal.aborted) {
            setChannel(next);
            setActionError(
              t('couldntStartAutomaticRepliesValue', {
                value: publicErrorMessage(error, t('youCanEnableThisManually')),
              }),
            );
          }
        }
      } else setChannel(next);
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof Error && 'status' in error ? error.status : undefined;
      if (status === 404 || status === 405) {
        scope.unavailable = true;
        setChannel(undefined);
        setActionError('');
        setReadError(t('autoRepliesUnavailable'));
      } else
        setReadError(
          t('couldntLoadAutomaticReplyStatusValue', {
            value: publicErrorMessage(error, t('tryAgainLater')),
          }),
        );
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    const scope: ChannelScope = {
      signal: controller.signal,
      initialized: false,
      writing: false,
      unavailable: false,
    };
    scopeRef.current = scope;
    const refresh = () => {
      if (
        scope.signal.aborted ||
        scope.unavailable ||
        scope.reading ||
        scope.writing ||
        document.hidden
      )
        return;
      scope.reading = readStatus(scope).finally(() => {
        scope.reading = undefined;
      });
    };
    refresh();
    const interval = window.setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [resources, connectionId, installationId]);

  const changeEnabled = async (enabled: boolean) => {
    const scope = scopeRef.current;
    if (!scope || scope.signal.aborted || scope.writing || !scope.context || !profileId || !channel)
      return;
    scope.writing = true;
    scope.initialized = true;
    setSaving(true);
    setActionError('');
    const { context, signal } = scope;
    try {
      await scope.reading;
      if (signal.aborted || scope.unavailable) return;
      const body = {
        enabled,
        profile_id: profileId,
        installation_id: installationId,
      } satisfies WeixinAutoChannelSettings;
      const next = await resources.request<WeixinAutoChannel>(context, path, 'PUT', body, signal);
      if (!signal.aborted) {
        setChannel(next);
        setReadError('');
        onToolsChanged();
      }
    } catch (error) {
      if (!signal.aborted)
        setActionError(
          t('autoRepliesUnconfirmed', {
            value: publicErrorMessage(error, t('checkTheStatusAgainLater')),
          }),
        );
    } finally {
      scope.writing = false;
      if (!signal.aborted) setSaving(false);
    }
  };

  if (!channel && !readError) return null;
  return (
    <section className="connector-info-section" aria-label={t('automaticReplies')}>
      <h4>{t('automaticReplies')}</h4>
      <div className="connector-app-summary connector-auto-channel">
        <div className="connector-auto-channel-copy">
          {channel && (
            <>
              <strong role="status">{labels()[channel.state]}</strong>
              {channel.state === 'running' && <small>{t('autoRepliesHint')}</small>}
              {channel.state === 'starting' && <small>{t('waitUntilTheServiceIsRunning')}</small>}
              {channel.state === 'error' && <small>{t('checkTheConnectionAndErrorDetails')}</small>}
              {channel.error_code && (
                <small>
                  {t('errorCode')} {channel.error_code}
                </small>
              )}
            </>
          )}
          {readError && (
            <p className="form-error" role="alert">
              {readError}
            </p>
          )}
          {actionError && (
            <p className="form-error" role="alert">
              {actionError}
            </p>
          )}
        </div>
        {channel && (
          <div className="connector-auto-channel-actions">
            {channel.state === 'reauth_required' && (
              <button type="button" disabled={busy || saving} onClick={onReconnect}>
                {t('reconnectWechatAction')}
              </button>
            )}
            <button
              className={channel.enabled ? 'secondary' : 'primary'}
              type="button"
              disabled={
                busy ||
                saving ||
                !profileId ||
                !!readError ||
                (!channel.enabled && channel.state === 'reauth_required')
              }
              aria-busy={saving}
              onClick={() => void changeEnabled(!channel.enabled)}
            >
              {saving
                ? commonText('saving')
                : channel.enabled
                  ? t('stopAutomaticReplies')
                  : t('enableAutomaticReplies')}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
