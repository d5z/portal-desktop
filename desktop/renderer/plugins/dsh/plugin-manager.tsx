import { useState, useEffect } from 'react';
import { modelCompatibilityText, type DshPluginAPI } from '../../../shared/plugins/dsh';
import { DshSlot, type DshClientRuntime } from './runtime';
import { DshCommands } from './commands';
import { DshPluginDetail } from './plugin-detail';
import { DshPluginInstaller } from './plugin-installer';
import { t } from '../../locales/plugins';
import { t as commonText } from '../../shared/locales/common';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { EmptyResults } from '../../shared/components/empty-results';
import { createPortal } from 'react-dom';
import { Icon } from '../../shared/icons/icon';
import { publicErrorMessage } from '../../../shared/errors';
import { clientErrorMessage, pluginIssue } from './issue';
import { Dialog } from '../../shared/components/dialog';
import { useManagerFocus } from './use-manager-focus';

export function DshPluginManager({
  runtime,
  degraded,
}: {
  runtime: DshClientRuntime;
  degraded: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('all');
  const [notice, setNotice] = useState('');
  const reload = runtime.restartRequired;
  const [formState, setFormState] = useState({ dirty: false, busy: false });
  const [formRevision, setFormRevision] = useState(0);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const requestLeave = useMemoizedFn((action: () => void) => {
    if (busy || formState.busy) return;
    if (formState.dirty) setLeave(() => action);
    else action();
  });
  const close = () =>
    requestLeave(async () => {
      if (runtime.closeSettings && !(await runtime.closeSettings())) return;
      runtime.closeManager();
    });
  useEffect(() => {
    runtime.requestSettingsLeave = requestLeave;
    runtime.settingsBusy = busy || formState.busy;
    runtime.changed();
    return () => {
      runtime.requestSettingsLeave = undefined;
    };
  }, [runtime, requestLeave, busy, formState.busy]);
  useManagerFocus(runtime.managerOpen && !runtime.managerHost && !runtime.settingsNavigate, close);
  const api = window.beings?.dshPlugins;
  const canActivate = runtime.phase === 'ready' && !!api;
  const act = async (operation: (api: DshPluginAPI) => Promise<unknown>, target?: string) => {
    const before = new Map(
      runtime.state.plugins
        .filter((p) => pluginIssue(p, runtime.errors[p.id]))
        .map((p) => [p.id, p.installedAt]),
    );
    setBusy(true);
    setError('');
    setNotice('');
    try {
      // A rejected activation can still leave a new, disabled installation on disk.
      let operationError: unknown;
      try {
        if ((await operation(api!)) === false) return false;
      } catch (error) {
        operationError = error;
      }
      await runtime.applyChanges();
      if (
        target &&
        runtime.managedPlugin === target &&
        runtime.state.plugins.some((plugin) => plugin.id === target && plugin.enabled)
      )
        runtime.openPlugin(target);
      const failed = runtime.state.plugins.filter((p) => pluginIssue(p, runtime.errors[p.id]));
      const affected =
        failed.find((p) => p.id === target) ??
        failed.find((p) => before.get(p.id) !== p.installedAt);
      if (affected) {
        runtime.openPlugin(affected.id);
        requestAnimationFrame(() => {
          const notice = document.getElementById(`dsh-issue-${affected.id}`);
          notice?.focus({ preventScroll: true });
          notice?.scrollIntoView({ block: 'center' });
        });
      }
      if (operationError) throw operationError;
      return !affected;
    } catch (error) {
      setError(publicErrorMessage(error, t('installRemedy')));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const selected = runtime.state.plugins.find(
    (plugin) =>
      plugin.id === (runtime.managedPlugin || runtime.panel?.owner || runtime.configuration?.owner),
  );
  const pages = {
    installed: t('installed'),
    install: t('installPlugin'),
    commands: t('commandsAndPanels'),
    help: t('compatibility'),
  } as const;
  const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const needle = normalize(query.trim());
  const visible = runtime.state.plugins.filter(
    (plugin) =>
      [
        plugin.id,
        plugin.description,
        ...Object.values(plugin.meta?.title ?? {}),
        ...Object.values(plugin.meta?.description ?? {}),
      ].some((text) => normalize(text ?? '').includes(needle)) &&
      (filter === 'all' ||
        (filter === 'enabled'
          ? plugin.enabled
          : filter === 'disabled'
            ? !plugin.enabled
            : !!pluginIssue(plugin, runtime.errors[plugin.id]))),
  );
  const manager = (
    <div className="dsh-manager-main">
      <header className="dsh-manager-heading">
        {selected && !runtime.settingsNavigate && (
          <button className="text-button" onClick={() => requestLeave(() => runtime.openManager())}>
            {t('backToPlugins')}
          </button>
        )}
        <DshSlot name="settings.header" />
        <h2 id="dsh-manager-title">{commonText('thirdPartyPlugins')}</h2>
        <DshSlot name="settings.action" />
        {!runtime.managerHost && (
          <button
            className="close"
            aria-label={commonText('close')}
            disabled={busy || formState.busy}
            onClick={close}
          >
            <span className="dsh-sr-only" aria-hidden="true">
              <DshSlot name="settings.close" />
            </span>
          </button>
        )}
      </header>

      {((error && runtime.managerPage !== 'install') || runtime.state.error) && (
        <div className="dsh-operation-issue" role="alert">
          <strong>{t('pluginActionFailed')}</strong>
          <span>
            {(runtime.managerPage !== 'install' && error) ||
              publicErrorMessage(runtime.state.error)}
          </span>
        </div>
      )}
      {leave && (
        <div className="dsh-unsaved" role="alert">
          <p>{t('discardUnsavedChanges')}</p>
          <button className="secondary" onClick={() => setLeave(null)}>
            {commonText('keepEditing')}
          </button>
          <button
            className="secondary"
            onClick={() => {
              const action = leave;
              setLeave(null);
              setFormRevision((value) => value + 1);
              setFormState({ dirty: false, busy: false });
              action();
            }}
          >
            {t('discardChanges')}
          </button>
        </div>
      )}
      <div className="dsh-manager-body">
        {!selected && (
          <nav className="dsh-manager-nav" aria-label={t('pluginNavigation')}>
            {(Object.entries(pages) as [keyof typeof pages, string][])
              .filter(([page]) => page !== 'installed')
              .map(([page, label]) => (
                <button
                  key={page}
                  className={page === 'install' ? 'primary' : 'text-button'}
                  aria-expanded={runtime.managerPage === page}
                  disabled={busy || formState.busy}
                  onClick={() =>
                    requestLeave(() => {
                      setError('');
                      setNotice('');
                      runtime.openManager(runtime.managerPage === page ? 'installed' : page);
                    })
                  }
                >
                  {label}
                </button>
              ))}
          </nav>
        )}
        {busy && runtime.managerPage !== 'install' && (
          <p className="dsh-operation-status" role="status">
            {t('processingPlugins')}
          </p>
        )}
        {notice && (
          <p className="dsh-operation-status" role="status">
            {notice}
          </p>
        )}
        {runtime.phase === 'loading' && <p role="status">{t('loadingPlugins')}</p>}
        {degraded && <p role="alert">{t('uiRecovery')}</p>}
        {Object.entries(runtime.errors)
          .filter(([id]) => !runtime.state.plugins.some((p) => p.id === id))
          .map(([id, message]) => (
            <p key={id} role="alert">
              {t('pluginMessage', { id, message: clientErrorMessage(message) })}
            </p>
          ))}
        {!selected && runtime.state.modelCompatibility && (
          <details className="dsh-model-status">
            <summary>
              {runtime.state.modelCompatibility.supported ? t('modelSupported') : t('modelLimited')}
            </summary>
            <p>{modelCompatibilityText(runtime.state.modelCompatibility)}</p>
          </details>
        )}
        {reload && (
          <p className="dsh-reload" role="status">
            {t('reloadNotice')}{' '}
            <button className="secondary" onClick={() => location.reload()}>
              {t('reloadPage')}
            </button>
          </p>
        )}
        {!selected && ['commands', 'help'].includes(runtime.managerPage) && (
          <section className="dsh-utility-section" aria-label={pages[runtime.managerPage]}>
            <button
              className="dsh-utility-close"
              aria-label={t('collapseSharedSettings')}
              disabled={busy || formState.busy}
              onClick={() => requestLeave(() => runtime.openManager())}
            >
              <Icon name="close" />
            </button>
            {runtime.managerPage === 'commands' ? (
              <DshCommands runtime={runtime} />
            ) : (
              <div className="dsh-help">
                <section>
                  <h3>{t('supportedFeatures')}</h3>
                  <p>{t('supportedScope')}</p>
                  <p>{t('compatibilityLimits')}</p>
                </section>
                <section>
                  <h3>{t('installationAndData')}</h3>
                  <p>{t('installPermissions')}</p>
                  <p>{t('modelAvailability')}</p>
                </section>
                <DshSlot name="settings.general.item" />
              </div>
            )}
          </section>
        )}
        {selected ? (
          <DshPluginDetail
            runtime={runtime}
            selected={selected}
            busy={busy || formState.busy}
            canActivate={canActivate}
            formRevision={formRevision}
            onFormState={setFormState}
            requestLeave={requestLeave}
            close={close}
            act={act}
          />
        ) : (
          <>
            <div className="dsh-list-toolbar">
              <input
                type="search"
                aria-label={t('searchInstalledPlugins')}
                placeholder={t('searchInstalledPlaceholder')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <select
                aria-label={t('pluginStatus')}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="all">{commonText('allStatuses')}</option>
                <option value="enabled">{t('enabled')}</option>
                <option value="disabled">{t('disabled')}</option>
                <option value="issue">{t('needsAttention')}</option>
              </select>
              <span className="dsh-list-count">
                {t('installedCount', { count: runtime.state.plugins.length })}
              </span>
            </div>
            {!runtime.state.plugins.length ? (
              <div className="dsh-empty">
                <h3>{t('addYourFirstPlugin')}</h3>
                <p>{t('emptyPluginsHelp')}</p>
                <button
                  className="secondary"
                  onClick={() => requestLeave(() => runtime.openManager('install'))}
                >
                  {t('choosePluginSource')}
                </button>
              </div>
            ) : !visible.length ? (
              <EmptyResults
                title={t('noMatchingPlugins')}
                description={t('filterHelp')}
                action={{
                  label: commonText('clearFilters'),
                  onClick: () => {
                    setQuery('');
                    setFilter('all');
                  },
                }}
              />
            ) : (
              <div className="dsh-plugin-list">
                {visible.map((plugin) => {
                  const issue = pluginIssue(plugin, runtime.errors[plugin.id]);
                  const title = runtime.locale.resolveText(plugin.meta?.title ?? plugin.id);
                  const description = runtime.locale.resolveText(
                    plugin.meta?.description ?? plugin.description ?? '',
                  );
                  return (
                    <article className="dsh-plugin-row" key={plugin.id}>
                      <button
                        className="dsh-plugin-select"
                        aria-label={t('configurePlugin', { id: title })}
                        disabled={busy || formState.busy}
                        onClick={() => requestLeave(() => runtime.openPlugin(plugin.id))}
                      >
                        <span className="dsh-plugin-row-heading">
                          <strong>{title}</strong>
                          {title !== plugin.id && (
                            <span className="dsh-package-name">{plugin.id}</span>
                          )}
                          <span className="dsh-plugin-version">v{plugin.version}</span>
                          <span className="dsh-status" data-issue={!!issue || undefined}>
                            {issue
                              ? t('needsAttention')
                              : !plugin.enabled
                                ? t('disabled')
                                : runtime.needsReload(plugin.id)
                                  ? t('reloadPending')
                                  : !runtime.clientsReady(plugin.id)
                                    ? t('starting')
                                    : plugin.limitations?.length
                                      ? t('limitedFeatures')
                                      : t('enabled')}
                          </span>
                        </span>
                        <span className="dsh-plugin-description">
                          {description || t('noDescriptionProvided')}
                        </span>
                        <span className="dsh-row-open" aria-hidden="true">
                          <Icon name="disclosure-down" />
                        </span>
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
  return (
    <>
      <DshPluginInstaller
        open={
          runtime.managerPage === 'install' && Boolean(runtime.managerHost || runtime.managerOpen)
        }
        busy={busy}
        error={error}
        canActivate={canActivate}
        onClose={() => {
          setError('');
          runtime.openManager();
        }}
        onInstall={async (source) => {
          if (!(await act((api) => api.install(source)))) return false;
          runtime.openManager();
          setNotice(t('pluginInstalled'));
          return true;
        }}
      />
      {runtime.managerHost
        ? createPortal(
            <section
              id="third-party-plugins"
              className="dsh-manager-embedded"
              aria-label={commonText('thirdPartyPlugins')}
              aria-busy={busy || formState.busy || undefined}
            >
              {manager}
            </section>,
            runtime.managerHost,
          )
        : runtime.managerOpen &&
          !runtime.settingsNavigate && (
            <Dialog
              id="third-party-plugins"
              modal={false}
              backdropClassName="dsh-manager-backdrop"
              busy={busy || formState.busy}
              open
              onClose={close}
              aria-labelledby="dsh-manager-title"
              tabIndex={-1}
            >
              {manager}
            </Dialog>
          )}
    </>
  );
}
