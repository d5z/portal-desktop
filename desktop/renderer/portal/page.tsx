import { t } from '../locales/portal';
import { t as commonText } from '../shared/locales/common';
import { Icon } from '../shared/icons/icon';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useModel } from '../shared/hooks/use-model';
import type { AppModel } from '../app/models/app';
import { PortalStatus, portalDisplayName, portalStatus, portalMessageText } from './status';
export function Portal({
  model,
  embedded = false,
  configuration,
}: {
  model: AppModel;
  embedded?: boolean;
  configuration?: ReactNode;
}) {
  const app = useModel(model),
    snapshot = app.snapshot,
    state = snapshot?.portal;
  const status = portalStatus(snapshot);
  const [logsOpen, setLogsOpen] = useState(false);
  const log = useRef<HTMLPreElement>(null),
    atBottom = useRef(true);
  useLayoutEffect(() => {
    if (atBottom.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [state?.logs, logsOpen]);
  const stopped = !state || ['stopped', 'error', 'external'].includes(state.phase);
  const homeBound = app.homeState?.homeBound;
  return (
    <section
      id={embedded ? 'portal-settings-page' : 'portal-view'}
      className={embedded ? 'embedded-portal-settings' : 'view'}
      hidden={!embedded && app.view !== 'portal'}
    >
      <div className="portal-content">
        <div className="section-heading">
          <div>
            {!embedded && <h1>{commonText('portalSettings')}</h1>}
            <p>{t('connectThisComputerSoBeingCan')}</p>
            <p className="field-hint">{t('keepThisComputerAwakeAndOnline')}</p>
          </div>
        </div>
        <div className="portal-card">
          <div className="portal-card-top">
            <Icon name="monitor" className="portal-symbol" />
            <div>
              <h2 id="portal-name">{portalDisplayName(snapshot)}</h2>
              <span id="portal-message">{status.message || t('localPortalHasntStarted')}</span>
            </div>
            <PortalStatus id="portal-phase" status={status} />
          </div>
          <div className="portal-details">
            {snapshot?.settings.portalName &&
              portalDisplayName(snapshot) !== snapshot.settings.portalName && (
                <div>
                  <small>{t('profileName')}</small>
                  <span>{snapshot.settings.portalName}</span>
                </div>
              )}
            <div>
              <small>{t('workingDirectory')}</small>
              <span id="workspace-label">{snapshot?.settings.workspace || '—'}</span>
            </div>
            <div>
              <small>{t('process')}</small>
              <span id="portal-pid" title={state?.runtimePath || ''}>
                {state?.pid
                  ? `PID ${state.pid}${state.managed === false ? t('managedExternally') : ''}`
                  : '—'}
              </span>
            </div>
          </div>
          <div className="portal-actions">
            <button
              className="primary"
              id="start-portal"
              disabled={
                Boolean(app.portalAction) ||
                !snapshot?.settings.hasToken ||
                (!stopped && state?.managed !== false)
              }
              onClick={() => void app.changePortal('start')}
            >
              {app.portalAction === 'start'
                ? t('starting')
                : homeBound && state?.phase === 'error'
                  ? t('retryPortal')
                  : state?.managed === false
                    ? t('useBundledPortal')
                    : t('startPortal')}
            </button>
            <button
              className="secondary"
              id="stop-portal"
              disabled={
                Boolean(app.portalAction) ||
                (stopped && !snapshot?.background?.enabled) ||
                state?.phase === 'stopping' ||
                state?.managed === false
              }
              onClick={() => void app.changePortal('stop')}
            >
              {app.portalAction === 'stop' ? t('stopping') : t('stop')}
            </button>
            <button
              className="secondary"
              id="restart-portal"
              disabled={
                Boolean(app.portalAction) ||
                !snapshot?.settings.hasToken ||
                !state ||
                state.phase === 'stopped' ||
                state.phase === 'stopping' ||
                state.managed === false
              }
              onClick={() => void app.changePortal('restart')}
              title={t('restartWarning')}
            >
              {app.portalAction === 'restart' ? t('restarting') : t('restartPortal')}
            </button>
            {!configuration && (
              <button
                className="text-button"
                id="portal-settings"
                onClick={() => app.openConnectionSettings('portal')}
              >
                {t('localSettings')}
              </button>
            )}
            {configuration && (
              <button
                type="button"
                className="text-button"
                onClick={() => void app.run(() => app.api.openWorkspace())}
              >
                {t('openWorkingDirectory')}
              </button>
            )}
          </div>
          {app.api.platform === 'win32' && !homeBound && (
            <div className="portal-recovery">
              <button
                className="text-button"
                id="force-start-portal"
                disabled={Boolean(app.portalAction) || !snapshot?.settings.hasToken}
                onClick={() => void app.changePortal('force')}
              >
                {app.portalAction === 'force'
                  ? t('forcingShutdownAndRestarting')
                  : t('forceQuitOldPortalAndStart')}
              </button>
              <p className="field-hint">{t('forceStartWarning')}</p>
            </div>
          )}
          <p id="portal-action-error" className="form-error" role="alert" hidden={!app.portalError}>
            {app.portalError}
          </p>
        </div>
        {configuration}
        <div className="capabilities">
          <div>
            <Icon name="folder-flat" />
            <strong>{t('filesAndSearch')}</strong>
            <small>
              {snapshot?.settings.permissionMode === 'full-access'
                ? t('alwaysAllowReadingAndWritingFiles')
                : t('askBeforeEachFileChange')}
            </small>
          </div>
          <div>
            <Icon name="terminal" />
            <strong>{t('commandExecution')}</strong>
            <small id="exec-label">
              {!snapshot?.settings.allowExec
                ? commonText('disabled')
                : snapshot.settings.permissionMode === 'full-access'
                  ? t('alwaysAllowCommands')
                  : t('askBeforeEachCommand')}
            </small>
          </div>
          <div>
            <Icon name="plugin" />
            <strong>{t('extensionTools')}</strong>
            <small id="kits-label">
              {snapshot?.settings.kitsEnabled
                ? snapshot.settings.permissionMode === 'full-access'
                  ? t('alwaysAllowExtensionTools')
                  : t('askBeforeEachCall')
                : commonText('disabled')}
            </small>
          </div>
        </div>
        <div className="log-heading">
          <h2>{t('logs')}</h2>
          <div className="portal-actions">
            <button type="button" onClick={() => void app.run(() => app.api.openLogs())}>
              {t('openLogFolder')}
            </button>
            <button
              type="button"
              disabled={app.logsLoading || !snapshot?.settings.hasToken}
              onClick={() => void app.sharePortalLogs()}
            >
              {app.logsLoading ? commonText('loading') : t('reviewLogsTogether')}
            </button>
          </div>
        </div>
        <details onToggle={(event) => setLogsOpen(event.currentTarget.open)}>
          <summary>{t('recentLogsCredentialsHidden')}</summary>
          {logsOpen && (
            <pre
              ref={log}
              id="portal-logs"
              role="log"
              aria-label={t('portalLogs')}
              onScroll={(event) => {
                const node = event.currentTarget;
                atBottom.current = node.scrollTop + node.clientHeight >= node.scrollHeight - 32;
              }}
            >
              {state?.logs.join('\n') || t('logsHint')}
            </pre>
          )}
        </details>
        <p className="portal-foot" id="background-status">
          {state?.managed === false
            ? t('theBundledPortalHasntStartedResolve')
            : snapshot?.background?.enabled
              ? t('stopDisablesLogin', { message: portalMessageText(snapshot.background) })
              : t('backgroundModeAndLaunchAtLogin')}
        </p>
      </div>
    </section>
  );
}
