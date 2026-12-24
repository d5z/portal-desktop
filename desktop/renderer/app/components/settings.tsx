import { useLocale } from '../../shared/hooks/use-locale';
import { baseSettingsTabs, pluginSettingsTab } from './settings-tabs';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Icon } from '../../shared/icons/icon';
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { AppModel } from '../models/app';
import { Dialog } from '../../shared/components/dialog';
import type { SettingsDetail } from '../../shared/components/settings-surface';
import { SubagentModelSettings } from './model-settings';
import { TownAuth } from '../../town/components/auth';
import { Portal } from '../../portal/page';
import { Diagnostics } from './diagnostics';
import { navigateTabs } from '../../shared/lib/tab-navigation';
import { dshRuntime } from '../../plugins/dsh/runtime';
import { PluginCard } from '../../plugins/page';
import { useManagerFocus } from '../../plugins/dsh/use-manager-focus';
import { useModel } from '../../shared/hooks/use-model';
import { ConnectorSettings } from '../../connectors/components/connectors';
import { WorkAgentSettings } from '../../work/sessions/agent-settings';
import { AppearanceSettings } from './appearance-settings';
import { GeneralSettings } from './general-settings';
import { NotificationSettings } from './notification-settings';
import { PortalComputerPermissions } from './portal-computer-permissions';
import { PortalSettings } from './portal-settings';
import { LocalPermissions } from './local-permissions';
import { ShortcutSettings } from './shortcut-settings';

export const ClientSettings = memo(function ClientSettings({ model }: { model: AppModel }) {
  useLocale();

  // A closed dialog retains its form state without reconciling
  // every control on background chat, Portal and Town notifications.
  useSyncExternalStore(model.subscribe, () =>
    model.clientSettingsOpen || model.settingsRoute ? model.getVersion() : -1,
  );
  useSyncExternalStore(model.town.subscribe, () =>
    model.settingsRoute === 'town' ? model.town.getVersion() : -1,
  );
  const app = model;
  const plugins = useModel(app.plugins);
  const [pluginKind, setPluginKind] = useState<'town' | 'dsh'>('town');
  const [townPluginId, setTownPluginId] = useState('');
  const dshPluginId = useSyncExternalStore(
    dshRuntime.subscribe,
    () => dshRuntime.managedPlugin || '',
  );
  useEffect(() => {
    dshRuntime.settingsNavigate = () => {
      setPluginKind('dsh');
      app.openPluginSettings();
    };
    return () => {
      dshRuntime.settingsNavigate = undefined;
    };
  }, [app]);
  const open = app.clientSettingsOpen || Boolean(app.settingsRoute);
  const settingsTabs = app.api.dshPlugins
    ? [...baseSettingsTabs(), pluginSettingsTab()]
    : baseSettingsTabs();
  const [tabQuery, setTabQuery] = useState('');
  const normalizedTabQuery = tabQuery.trim().toLocaleLowerCase();
  const visibleSettingsTabs = normalizedTabQuery
    ? settingsTabs.filter((item) => item.label.toLocaleLowerCase().includes(normalizedTabQuery))
    : settingsTabs;
  const route = app.settingsRoute;
  const [connectorDetail, setConnectorDetail] = useState<SettingsDetail | null>(null);
  const [modelDetail, setModelDetail] = useState<SettingsDetail | null>(null);
  const [generalDetail, setGeneralDetail] = useState<'notifications' | null>(null);
  const [executor, setExecutor] = useState('internal');
  const [modelBusy, setModelBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const pluginBusy = useSyncExternalStore(dshRuntime.subscribe, () =>
    Boolean(dshRuntime.settingsHost && dshRuntime.settingsBusy),
  );
  const busy =
    pluginBusy ||
    app.saving ||
    modelBusy ||
    leaving ||
    (route === 'town' && app.town.pairing.busy && !app.town.pairing.autoPairId);
  const leave = useCallback(
    async (close = false, discard = false) => {
      if (busy) return false;
      if (close && app.hasConnectionDraft && !discard) {
        console.info('[settings-close] unsaved');
        setConfirmClose(true);
        return false;
      }
      setConfirmClose(false);
      if (route === 'town') {
        setLeaving(true);
        try {
          await app.town.pairing.close();
        } finally {
          setLeaving(false);
        }
        if (app.town.pairing.open) return false;
      }
      if (close) {
        app.closeClientSettings();
        console.info('[settings-close] closed');
      } else app.returnToClientSettings();
      return true;
    },
    [app, busy, route],
  );
  useEffect(() => {
    dshRuntime.closeSettings = open ? () => leave(true) : undefined;
    return () => {
      dshRuntime.closeSettings = undefined;
    };
  }, [leave, open]);
  const [tab, setTab] = useState('general');
  const body = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(
    () => typeof matchMedia !== 'undefined' && matchMedia('(max-width:720px)').matches,
  );
  useEffect(() => {
    const media = matchMedia('(max-width:720px)');
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const pageScroll = useRef(new Map<string, number>());

  const runtime = route === 'local-apps' ? 'local' : route === 'cloud-apps' ? 'cloud' : undefined;
  const routeTab =
    route === 'local-apps' || route === 'cloud-apps'
      ? 'apps'
      : route === 'connection'
        ? app.connectionSettingsSection === 'subagent'
          ? 'models'
          : app.connectionSettingsSection
        : route === 'diagnostics'
          ? 'general'
          : route === 'model'
            ? 'models'
            : route;
  useLayoutEffect(() => {
    if (routeTab) setTab(routeTab);
    if (routeTab === 'plugins') setPluginKind('dsh');
  }, [routeTab]);
  const activeTab = routeTab || tab;
  useEffect(() => {
    setExecutor('internal');
  }, [app.snapshot?.settings.endpoint]);
  const portalConfigOpen =
    route === 'portal' && app.settingsOpen && app.connectionSettingsSection === 'portal';
  useEffect(() => {
    if (!open || activeTab !== 'apps') setConnectorDetail(null);
  }, [open, activeTab]);
  useLayoutEffect(() => {
    if (open && !tabQuery)
      document
        .getElementById(`settings-tab-${activeTab}`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab, open, compact, tabQuery]);
  useEffect(() => {
    if (open && activeTab === 'plugins') void dshRuntime.refresh().catch(app.toast);
  }, [open, activeTab, app]);
  const townPlugin = plugins.library.plugins.find((plugin) => plugin.manifest.id === townPluginId);
  const detailId =
    activeTab === 'plugins'
      ? pluginKind === 'dsh'
        ? dshPluginId
        : townPlugin?.manifest.id
      : undefined;
  const detail: SettingsDetail | null =
    activeTab === 'apps'
      ? (connectorDetail ??
        (runtime
          ? {
              id: runtime + '-apps',
              title: runtime === 'local' ? t('localApps') : t('cloudApps'),
              back: () => app.openLocalPermissions(),
            }
          : null))
      : activeTab === 'models'
        ? modelDetail
        : route === 'diagnostics'
          ? {
              id: 'diagnostics',
              title: t('connectionDiagnostics'),
              back: app.returnToClientSettings,
            }
          : activeTab === 'general' && generalDetail
            ? {
                id: generalDetail,
                title: t('notificationSettings'),
                back: () => setGeneralDetail(null),
              }
            : null;
  const title =
    detail?.title ||
    (detailId
      ? pluginKind === 'town'
        ? townPlugin?.manifest.name
        : dshPluginId
      : settingsTabs.find((item) => item.id === activeTab)?.label);
  // A path identifies the right-hand page independently of the outer modal.
  const pagePath =
    activeTab === 'plugins'
      ? `${activeTab}/${pluginKind}${detailId ? `/${detailId}` : ''}`
      : `${activeTab}${detail ? `/${detail.id}` : ''}`;
  const backToPlugins = () => {
    const back = () => {
      if (pluginKind === 'dsh') dshRuntime.openManager();
      else setTownPluginId('');
    };
    if (pluginKind === 'dsh' && dshRuntime.requestSettingsLeave)
      dshRuntime.requestSettingsLeave(back);
    else back();
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const continueEditing = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    if (body.current) body.current.scrollTop = pageScroll.current.get(pagePath) || 0;
    heading.current?.focus({ preventScroll: true });
  }, [pagePath, open]);
  useLayoutEffect(() => {
    if (confirmClose) continueEditing.current?.focus();
  }, [confirmClose]);
  useEffect(() => {
    if (!open || !app.hasConnectionDraft) setConfirmClose(false);
  }, [open, app.hasConnectionDraft]);
  // The outer modal stays mounted while the right-hand page changes.
  const previouslyOpen = useRef(false);
  useLayoutEffect(() => {
    const opening = open && !previouslyOpen.current;
    previouslyOpen.current = open;
    if (!open) return;
    if (route === 'model' || (opening && activeTab === 'models'))
      app.openConnectionSettings('subagent');
  }, [app, open, activeTab, route]);
  const selectTab = async (next: string) => {
    if (busy) return;
    if (next === activeTab) {
      if (tabQuery) {
        setTabQuery('');
        heading.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (route && !(await leave())) return;
    setTabQuery('');
    setConnectorDetail(null);
    setGeneralDetail(null);
    setModelDetail(null);
    setTab(next);
    if (next === 'permissions') app.openLocalPermissions();
    else if (next === 'portal') app.openPortalSettings();
    else if (next === 'town') app.openTownSettings();
    else if (next === 'models') {
      app.subagentFromConnection = false;
      app.modelSettingsTarget = 'Heart';
      app.openConnectionSettings('subagent');
    }
  };
  const closeAndContinue = async (discard = false) => {
    if (!(await leave(true, discard))) return;
    const next = afterClose.current;
    afterClose.current = undefined;
    next?.();
  };
  const requestClose = (next?: () => void) => {
    console.info(
      '[settings-close] request',
      JSON.stringify({
        route: route || tab,
        saving: app.saving,
        pluginBusy,
        modelBusy,
        leaving,
        busy,
        draft: app.hasConnectionDraft,
      }),
    );
    if (busy) {
      if (next) app.toast(t('settingsAreBusyTryTheShortcut'));
      return;
    }
    const action = () => {
      afterClose.current = next;
      void closeAndContinue();
    };
    if (dshRuntime.settingsHost && dshRuntime.requestSettingsLeave)
      dshRuntime.requestSettingsLeave(action);
    else action();
  };
  const closeForShortcut = useEffectEvent((next: () => void) => requestClose(next));
  useLayoutEffect(() => {
    if (!open) return;
    app.leaveClientSettingsForShortcut = closeForShortcut;
    return () => {
      app.leaveClientSettingsForShortcut = undefined;
    };
  }, [app, open]);
  const close = () => requestClose();
  // Community settings open editors/previews in document.body. Keep the frame
  // out of Chromium's top layer, with the same background and focus isolation.
  useManagerFocus(open, close, 'client-settings-dialog');
  return (
    <Dialog
      open={open}
      modal={false}
      backdropClassName="client-settings-backdrop"
      aria-modal="true"
      busy={busy}
      onClose={close}
      id="client-settings-dialog"
      aria-labelledby="client-settings-title"
    >
      <div className="client-settings-content">
        <div className="dialog-heading">
          <div className="dialog-heading-main">
            <h2 id="client-settings-title">{commonText('settings')}</h2>
          </div>
          <label className="settings-nav-search">
            <Icon
              name="search-20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
            />
            <input
              type="search"
              aria-label={t('searchSettings')}
              placeholder={t('searchSettings')}
              value={tabQuery}
              onChange={(event) => setTabQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape' && tabQuery) {
                  event.preventDefault();
                  event.stopPropagation();
                  setTabQuery('');
                }
                if (
                  busy ||
                  !visibleSettingsTabs.length ||
                  !['Enter', 'ArrowDown'].includes(event.key)
                )
                  return;
                event.preventDefault();
                const first = document.getElementById(`settings-tab-${visibleSettingsTabs[0].id}`);
                if (event.key === 'Enter' && normalizedTabQuery) first?.click();
                else first?.focus();
              }}
            />
          </label>
        </div>
        <button
          type="button"
          id="close-client-settings"
          className="close"
          aria-label={t('closeSettings')}
          aria-disabled={busy || undefined}
          onClick={close}
        ></button>
        <div
          className="settings-tabs"
          role={visibleSettingsTabs.length ? 'tablist' : undefined}
          aria-label={visibleSettingsTabs.length ? t('settingsCategories') : undefined}
          aria-orientation={compact ? 'horizontal' : 'vertical'}
          onKeyDown={navigateTabs}
        >
          {visibleSettingsTabs.map((item, index) => (
            <div key={item.id} className="settings-tab-wrap">
              {index > 0 && item.group !== visibleSettingsTabs[index - 1]?.group && (
                <span className="settings-tab-separator" aria-hidden="true" />
              )}
              <button
                id={`settings-tab-${item.id}`}
                role="tab"
                aria-controls={`settings-panel-${item.id}`}
                aria-selected={activeTab === item.id}
                disabled={busy}
                tabIndex={
                  activeTab === item.id ||
                  (index === 0 && !visibleSettingsTabs.some((tab) => tab.id === activeTab))
                    ? 0
                    : -1
                }
                onClick={() => {
                  const action = () => void selectTab(item.id);
                  if (dshRuntime.settingsHost && dshRuntime.requestSettingsLeave)
                    dshRuntime.requestSettingsLeave(action);
                  else action();
                }}
              >
                <Icon name={item.icon} />
                {item.id === 'permissions' ? t('permissions') : item.label}
              </button>
            </div>
          ))}
          {!visibleSettingsTabs.length && (
            <EmptyResults
              compact
              title={t('noMatchingSettings')}
              description={t('tryAnotherSettingName')}
            />
          )}
        </div>
        <section className="settings-page">
          <div className="settings-page-heading">
            {(detailId || detail) && (
              <button
                className="settings-page-back"
                aria-label={
                  runtime && !connectorDetail
                    ? t('backToLabel', {
                        label: settingsTabs.find((item) => item.id === 'permissions')?.label,
                      })
                    : detailId
                      ? t('backToPlugins')
                      : t('backToLabel', {
                          label: settingsTabs.find((item) => item.id === activeTab)?.label,
                        })
                }
                disabled={busy}
                onClick={detailId ? backToPlugins : detail?.back}
              >
                <Icon name="chevron-left-20" />
              </button>
            )}
            <h2 className="settings-page-title" ref={heading} tabIndex={-1}>
              {title}
            </h2>
          </div>
          {busy && (
            <p className="settings-busy" role="status">
              {t('settingsInProgress')}
            </p>
          )}
          {confirmClose && (
            <div className="settings-unsaved" role="alert">
              <span>{t('closingWillDiscardYourUnsavedChanges')}</span>
              <div>
                <button
                  ref={continueEditing}
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    afterClose.current = undefined;
                    if (route === 'portal' && app.connectionSettingsSection === 'portal') {
                      setConfirmClose(false);
                      if (!portalConfigOpen) app.openPortalSettings(true);
                    } else if (route !== 'connection') {
                      if (!(await leave())) return;
                      app.openConnectionSettings(app.connectionSettingsSection);
                    } else setConfirmClose(false);
                    heading.current?.focus();
                  }}
                >
                  {commonText('keepEditing')}
                </button>
                <button type="button" disabled={busy} onClick={() => void closeAndContinue(true)}>
                  {t('discardAndClose')}
                </button>
              </div>
            </div>
          )}
          <div
            className="dialog-body settings-home-body settings-inline-body"
            ref={body}
            onScroll={(event) => pageScroll.current.set(pagePath, event.currentTarget.scrollTop)}
          >
            <div
              id="settings-panel-plugins"
              role="tabpanel"
              aria-labelledby="settings-tab-plugins"
              hidden={activeTab !== 'plugins'}
            >
              <SegmentedTabs
                className="plugin-library-tabs"
                hidden={Boolean(detailId)}
                label={t('pluginCategories')}
                value={pluginKind}
                options={(
                  [
                    ['town', t('officialPlugins')],
                    ['dsh', commonText('thirdPartyPlugins')],
                  ] as const
                ).map(([value, label]) => ({
                  value,
                  label,
                  id: `settings-plugin-${value}`,
                  controls: `settings-plugin-content-${value}`,
                }))}
                onChange={(value) => {
                  const change = () => setPluginKind(value);
                  if (dshRuntime.requestSettingsLeave) dshRuntime.requestSettingsLeave(change);
                  else change();
                }}
              />
              <div
                id="settings-plugin-content-town"
                role="tabpanel"
                aria-labelledby="settings-plugin-town"
                hidden={pluginKind !== 'town'}
              >
                {townPlugin ? (
                  <PluginCard
                    embedded
                    key={townPlugin.manifest.id}
                    model={plugins}
                    plugin={townPlugin}
                    beforeOpen={() => leave(true)}
                  />
                ) : (
                  <div className="settings-plugin-list">
                    {plugins.library.plugins.map((plugin) => (
                      <button
                        className="settings-plugin-link"
                        key={plugin.manifest.id}
                        onClick={() => setTownPluginId(plugin.manifest.id)}
                      >
                        <span>
                          <strong>{plugin.manifest.name}</strong>
                          <small>{plugin.manifest.description}</small>
                        </span>
                        <Icon name="chevron-right-20" />
                      </button>
                    ))}
                  </div>
                )}
                {!plugins.library.plugins.length && (
                  <p className="field-help">{t('noOfficialPluginsInstalledAddOne')}</p>
                )}
              </div>
              <div
                id="settings-plugin-content-dsh"
                role="tabpanel"
                aria-labelledby="settings-plugin-dsh"
                hidden={pluginKind !== 'dsh'}
              >
                {open && <div className="dsh-settings-host" ref={dshRuntime.setSettingsHost} />}
              </div>
            </div>
            <div
              id="settings-panel-work-agents"
              role="tabpanel"
              aria-labelledby="settings-tab-work-agents"
              hidden={activeTab !== 'work-agents'}
            >
              {open && activeTab === 'work-agents' && (
                <WorkAgentSettings
                  key={JSON.stringify([
                    app.snapshot?.deliveryScope,
                    app.snapshot?.settings.endpoint,
                    app.snapshot?.settings.being,
                    app.snapshot?.portal.pid,
                  ])}
                  app={app}
                  selected={executor}
                  onSelect={setExecutor}
                  endpoint={app.snapshot?.settings.hasToken ? app.snapshot.settings.endpoint : ''}
                />
              )}
            </div>
            <div
              id="settings-panel-town"
              role="tabpanel"
              aria-labelledby="settings-tab-town"
              hidden={activeTab !== 'town'}
            >
              {open && activeTab === 'town' && <TownAuth model={app.town} embedded inline />}
            </div>
            <div
              id="settings-panel-models"
              role="tabpanel"
              aria-labelledby="settings-tab-models"
              hidden={activeTab !== 'models'}
            >
              {open && activeTab === 'models' && (
                <SubagentModelSettings
                  app={app}
                  embedded
                  onBusyChange={setModelBusy}
                  onDetailChange={setModelDetail}
                />
              )}
            </div>
            <div
              id="settings-panel-permissions"
              role="tabpanel"
              aria-labelledby="settings-tab-permissions"
              hidden={activeTab !== 'permissions'}
            >
              {open && activeTab === 'permissions' && (
                <LocalPermissions
                  app={app}
                  key={JSON.stringify([
                    app.snapshot?.settings.endpoint,
                    app.snapshot?.settings.being,
                    app.snapshot?.settings.workspace,
                    app.snapshot?.portal.pid,
                    app.homeState?.contextVersion,
                  ])}
                />
              )}
            </div>
            <div
              id="settings-panel-portal"
              role="tabpanel"
              aria-labelledby="settings-tab-portal"
              hidden={activeTab !== 'portal'}
            >
              {open && activeTab === 'portal' && (
                <Portal
                  model={app}
                  embedded
                  configuration={
                    <>
                      {app.api.platform === 'darwin' &&
                        app.api.computerPermissionStatus &&
                        app.api.requestComputerPermission && (
                          <PortalComputerPermissions
                            check={app.api.computerPermissionStatus}
                            request={app.api.requestComputerPermission}
                          />
                        )}
                      <PortalSettings app={app} expanded={portalConfigOpen} busy={busy} />
                    </>
                  }
                />
              )}
            </div>
            <div
              id="settings-panel-shortcuts"
              role="tabpanel"
              aria-labelledby="settings-tab-shortcuts"
              hidden={activeTab !== 'shortcuts'}
            >
              {open && activeTab === 'shortcuts' && <ShortcutSettings />}
            </div>
            <div
              id="settings-panel-appearance"
              role="tabpanel"
              aria-labelledby="settings-tab-appearance"
              hidden={activeTab !== 'appearance'}
            >
              {app.clientSettingsOpen && (
                <AppearanceSettings
                  app={app}
                  active={activeTab === 'appearance'}
                  onDefineTheme={() => requestClose(() => app.defineThemeWithBeing())}
                />
              )}
            </div>
            <div
              id="settings-panel-general"
              role="tabpanel"
              aria-labelledby="settings-tab-general"
              hidden={activeTab !== 'general'}
            >
              <div hidden={Boolean(detail)}>
                <GeneralSettings
                  app={app}
                  open={open}
                  busy={busy}
                  onOpenNotifications={() => setGeneralDetail('notifications')}
                />
              </div>
              {open && route === 'diagnostics' && <Diagnostics model={app} embedded />}
              <div hidden={route === 'diagnostics' || generalDetail !== 'notifications'}>
                <NotificationSettings app={app} />
              </div>
            </div>
            <div
              id="settings-panel-apps"
              role="tabpanel"
              aria-labelledby="settings-tab-apps"
              hidden={activeTab !== 'apps'}
            >
              {open && activeTab === 'apps' && (
                <ConnectorSettings
                  model={app}
                  onDetailChange={setConnectorDetail}
                  initialRuntime={runtime}
                />
              )}
            </div>
          </div>
        </section>
      </div>
    </Dialog>
  );
});
