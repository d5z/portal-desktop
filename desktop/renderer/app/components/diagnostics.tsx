import { localeTag } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DiagnosticReport } from '../../../shared/host/system';
import type { AppModel } from '../models/app';
import { useModel } from '../../shared/hooks/use-model';
import { SettingsSurface } from '../../shared/components/settings-surface';
import { NavigationControls } from '../../shared/components/navigation-controls';
export function Diagnostics({ model, embedded = false }: { model: AppModel; embedded?: boolean }) {
  const app = useModel(model),
    [state, setState] = useState<DiagnosticReport>(),
    [busy, setBusy] = useState(false),
    [exporting, setExporting] = useState(false),
    [error, setError] = useState('');
  const revision = useRef(0);
  const run = useCallback(async () => {
    const request = ++revision.current;
    setBusy(true);
    setError('');
    try {
      const report = await app.api.diagnostics();
      if (request === revision.current) setState(report);
    } catch (error) {
      if (request === revision.current) {
        setError(t('checkIncompleteTryAgain'));
        app.toast(error);
      }
    } finally {
      if (request === revision.current) setBusy(false);
    }
  }, [app]);
  useEffect(() => {
    if (app.diagnosticsOpen) void run();
    return () => {
      revision.current += 1;
    };
  }, [app.diagnosticsOpen, run]);
  return (
    <SettingsSurface
      embedded={embedded}
      id="diagnostics-dialog"
      className="utility-dialog"
      aria-labelledby="diagnostics-heading"
      open={app.diagnosticsOpen}
      onClose={() => {
        app.diagnosticsOpen = false;
        app.dismissSettingsRoute();
        app.changed();
      }}
    >
      {!embedded && (
        <div className="dialog-heading">
          <div className="dialog-heading-main">
            <h2 id="diagnostics-heading">{t('connectionDiagnostics')}</h2>
            <NavigationControls
              back={app.settingsRoute === 'diagnostics' ? app.returnToClientSettings : undefined}
            />
          </div>
          <button
            id="diagnostics-close"
            className="close"
            aria-label={t('closeDiagnostics')}
            onClick={() => {
              app.diagnosticsOpen = false;
              app.dismissSettingsRoute();
              app.changed();
            }}
          />
        </div>
      )}
      <p id="diagnostics-version" className="utility-subtitle">
        {state
          ? t('diagnosticsInfo', {
              version: state.version,
              platform: state.platform,
              build: state.build,
              pid: state.pid,
              value: new Date(state.startedAt).toLocaleString(localeTag),
            })
          : ''}
      </p>
      <div id="diagnostics-checks" aria-live="polite">
        {busy
          ? t('checkingConnectionsAndLocalStatus')
          : error ||
            state?.checks.map((check, i) => (
              <div className="diagnostic-row" data-status={check.status} key={i}>
                <strong>
                  {check.status === 'ok' ? '✓' : check.status === 'error' ? '×' : '·'} {check.name}
                </strong>
                <span>{check.detail}</span>
              </div>
            ))}
      </div>
      <div className="files-footer">
        <button id="diagnostics-refresh" disabled={busy} onClick={() => void run()}>
          {t('checkAgain')}
        </button>
        <button
          id="diagnostics-export"
          disabled={exporting}
          onClick={() => {
            setExporting(true);
            void app.run(async () => {
              try {
                if (await app.api.exportDiagnostics()) app.toast(t('diagnosticsExported'));
              } finally {
                setExporting(false);
              }
            });
          }}
        >
          {t('exportDiagnostics')}
        </button>
      </div>
    </SettingsSurface>
  );
}
