import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { Icon } from '../../shared/icons/icon';
import { AnimatePresence } from 'motion/react';
import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CollapsibleMotion } from '../../shared/components/animate-ui/collapsible-motion';
import { PermissionPicker } from '../../shared/components/permission-picker';
import type { AppModel } from "../models/app";
import { Dialog } from "../../shared/components/dialog";
import { SettingsSurface, SettingsItem, SettingsField, type SettingsDetail } from "../../shared/components/settings-surface";
import { SubagentModelSettings } from "./subagent-model-settings";
import { TownAuth } from "../../town/components/auth";
import { Portal } from "../../portal/page";
import { Diagnostics } from "./diagnostics";
import { NavigationControls } from "../../shared/components/navigation-controls";
import { navigateTabs } from "../../shared/lib/tab-navigation";
import { MAX_CHAT_HISTORY_LIMIT, validChatHistoryLimit } from '../../../shared/chat-history';
import { dshRuntime } from '../../plugins/dsh/runtime';
import { PluginCard } from '../../plugins/page';
import { useManagerFocus } from '../../plugins/dsh/use-manager-focus';
import { useModel } from '../../shared/hooks/use-model';
import { ConnectorSettings } from './connectors';
import { WorkAgentSettings } from './work-agent-settings';
import { AppearanceTheme } from './appearance-theme';
import { ShortcutSettings } from './shortcut-settings';
const showFloatingComposerSetting = false; //未充分测试，暂时隐藏
const baseSettingsTabs = [
  { id: "being", label: "Being", group: "connection", icon: "settings-being" as const },
  { id: "portal", label: "Portal", group: "connection", icon: "settings-portal" as const },
  { id: "town", label: "Town", group: "connection", icon: "settings-town" as const },
  { id: "work-agents", label: "执行器连接", group: "connection", icon: "lucide-sliders-horizontal" as const },
  { id: "models", label: "模型", group: "workspace", icon: "settings-models" as const },
  { id: "appearance", label: "外观与阅读", group: "workspace", icon: "settings-appearance" as const },
  { id: "shortcuts", label: "键盘快捷键", group: "workspace", icon: "keyboard-20" as const },
  { id: "general", label: "通用", group: "workspace", icon: "menu-settings" as const },
  { id: "apps", label: "应用", group: "extensions", icon: "web-grid" as const },
];
export const ClientSettings = memo(function ClientSettings({ model }: { model: AppModel }) {
  // A closed dialog retains its form state without reconciling
  // every control on background chat, Portal and Town notifications.
  useSyncExternalStore(model.subscribe, () => model.clientSettingsOpen || model.settingsRoute ? model.getVersion() : -1);
  useSyncExternalStore(model.town.subscribe, () => model.settingsRoute === "town" ? model.town.getVersion() : -1);
  const app = model;
  const plugins = useModel(app.plugins);
  const [pluginKind, setPluginKind] = useState<'town' | 'dsh'>('town');
  const [townPluginId, setTownPluginId] = useState('');
  const dshPluginId = useSyncExternalStore(dshRuntime.subscribe, () => dshRuntime.managedPlugin || '');
  useEffect(() => {
    dshRuntime.settingsNavigate = () => { setPluginKind('dsh'); app.openPluginSettings(); };
    return () => { dshRuntime.settingsNavigate = undefined; };
  }, [app]);
  const open = app.clientSettingsOpen || Boolean(app.settingsRoute);
  const settingsTabs = app.api.dshPlugins ? [...baseSettingsTabs, {id:'plugins', label:'插件', group:'extensions', icon:'settings-plugins' as const}] : baseSettingsTabs;
  const [tabQuery, setTabQuery] = useState("");
  const normalizedTabQuery = tabQuery.trim().toLocaleLowerCase();
  const visibleSettingsTabs = normalizedTabQuery
    ? settingsTabs.filter(item => item.label.toLocaleLowerCase().includes(normalizedTabQuery))
    : settingsTabs;
  const route = app.settingsRoute;
  const [connectorDetail, setConnectorDetail] = useState<SettingsDetail | null>(null);
  const [modelDetail, setModelDetail] = useState<SettingsDetail | null>(null);
  const [generalDetail, setGeneralDetail] = useState<'notifications' | null>(null);
  const [modelBusy, setModelBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const pluginBusy = useSyncExternalStore(dshRuntime.subscribe, () => Boolean(dshRuntime.settingsHost && dshRuntime.settingsBusy));
  const busy = pluginBusy || app.saving || modelBusy || leaving || (route === "town" && app.town.authBusy && !app.town.autoPairId);
  const leave = async (close = false, discard = false) => {
    if (busy) return false;
    if (close && app.hasConnectionDraft && !discard) { setConfirmClose(true); return false; }
    setConfirmClose(false);
    if (route === "town") {
      setLeaving(true);
      try { await app.town.closeAuth(); }
      finally { setLeaving(false); }
      if (app.town.authOpen) return false;
    }
    if (close) app.closeClientSettings();
    else app.returnToClientSettings();
    return true;
  };
  useEffect(() => {
    dshRuntime.closeSettings = open ? () => leave(true) : undefined;
    return () => { dshRuntime.closeSettings = undefined; };
  }, [app, open, busy, route]);
  const [downloadDirectory,setDownloadDirectory]=useState("");
  const [downloadError,setDownloadError]=useState("");
  const [choosingDownload,setChoosingDownload]=useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setDownloadError("");
    void app.api.downloadDirectory?.().then(value => { if (active) setDownloadDirectory(value || ""); })
      .catch(() => { if (active) setDownloadError("下载设置读取失败，请重新打开设置重试。"); });
    return () => { active = false; };
  }, [open, app.api]);
  const [tab, setTab] = useState("being");
  const body = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(max-width:720px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width:720px)");
    const update = () => setCompact(media.matches);
    update(); media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const pageScroll = useRef(new Map<string, number>());
  const [historyLimit, setHistoryLimit] = useState(String(app.chatHistoryLimit));
  useEffect(() => { setHistoryLimit(String(app.chatHistoryLimit)); }, [app.chatHistoryLimit, app.clientSettingsOpen]);

  const routeTab = route === 'connection' ? (app.connectionSettingsSection === 'subagent' ? 'models' : app.connectionSettingsSection)
    : route === 'diagnostics' ? 'general' : route === 'model' ? 'models' : route;
  useLayoutEffect(() => { if (routeTab) setTab(routeTab); if (routeTab === 'plugins') setPluginKind('dsh'); }, [routeTab]);
  const activeTab = routeTab || tab;
  const portalConfigOpen = route === 'portal' && app.settingsOpen && app.connectionSettingsSection === 'portal';
  useEffect(() => {
    if (!open || activeTab !== 'apps') setConnectorDetail(null);
  }, [open, activeTab]);
  useLayoutEffect(() => {
    if (open && compact) document.getElementById(`settings-tab-${activeTab}`)?.scrollIntoView({block:'nearest', inline:'nearest'});
  }, [activeTab, open, compact]);
  useEffect(() => { if (open && activeTab === 'plugins') void dshRuntime.refresh().catch(app.toast); }, [open, activeTab, app]);
  const townPlugin = plugins.library.plugins.find(plugin => plugin.manifest.id === townPluginId);
  const detailId = activeTab === 'plugins' ? (pluginKind === 'dsh' ? dshPluginId : townPlugin?.manifest.id) : undefined;
  const detail: SettingsDetail | null = activeTab === 'apps' ? connectorDetail : activeTab === 'models' ? modelDetail
    : route === 'diagnostics' ? { id: 'diagnostics', title: '连接诊断', back: app.returnToClientSettings }
    : activeTab === 'general' && generalDetail ? { id: generalDetail, title: '通知设置', back: () => setGeneralDetail(null) } : null;
  const title = detail?.title || (detailId ? (pluginKind === 'town' ? townPlugin?.manifest.name : dshPluginId) : settingsTabs.find(item => item.id === activeTab)?.label);
  // A path identifies the right-hand page independently of the outer modal.
  const pagePath = activeTab === 'plugins' ? `${activeTab}/${pluginKind}${detailId ? `/${detailId}` : ''}` : `${activeTab}${detail ? `/${detail.id}` : ''}`;
  const backToPlugins = () => {
    const back = () => { if (pluginKind === 'dsh') dshRuntime.openManager(); else setTownPluginId(''); };
    if (pluginKind === 'dsh' && dshRuntime.requestSettingsLeave) dshRuntime.requestSettingsLeave(back); else back();
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const continueEditing = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    if (body.current) body.current.scrollTop = pageScroll.current.get(pagePath) || 0;
    heading.current?.focus({ preventScroll: true });
  }, [pagePath, open]);
  useLayoutEffect(() => { if (confirmClose) continueEditing.current?.focus(); }, [confirmClose]);
  useEffect(() => { if (!open || !app.hasConnectionDraft) setConfirmClose(false); }, [open, app.hasConnectionDraft]);
  // The outer modal stays mounted while the right-hand page changes.
  const previouslyOpen = useRef(false);
  useLayoutEffect(() => {
    const opening = open && !previouslyOpen.current;
    previouslyOpen.current = open;
    if (!open) return;
    if (route === 'model' || opening && activeTab === 'models') app.openConnectionSettings('subagent');
    else if (opening && activeTab === 'being' && !app.settingsOpen) app.openConnectionSettings();
  }, [app, open, activeTab, route]);
  const selectTab = async (next: string) => {
    if (busy || next === activeTab) return;
    if (route && !await leave()) return;
    setTabQuery('');
    setConnectorDetail(null);
    setGeneralDetail(null);
    setModelDetail(null);
    setTab(next);
    if (next === 'being') app.openConnectionSettings();
    else if (next === 'portal') app.openPortalSettings();
    else if (next === 'town') app.openTownSettings();
    else if (next === 'models') {
      app.subagentFromConnection = false;
      app.modelSettingsTarget = 'Heart';
      app.openConnectionSettings('subagent');
    }
  };
  const closeAndContinue = async (discard = false) => {
    if (!await leave(true, discard)) return;
    const next = afterClose.current;
    afterClose.current = undefined;
    next?.();
  };
  const requestClose = (next?: () => void) => {
    if (busy) {
      if (next) app.toast('设置正在处理，请稍后重试快捷键。');
      return;
    }
    const action = () => { afterClose.current = next; void closeAndContinue(); };
    if (dshRuntime.settingsHost && dshRuntime.requestSettingsLeave) dshRuntime.requestSettingsLeave(action);
    else action();
  };
  const closeForShortcut = useEffectEvent((next: () => void) => requestClose(next));
  useLayoutEffect(() => {
    if (!open) return;
    app.leaveClientSettingsForShortcut = closeForShortcut;
    return () => { app.leaveClientSettingsForShortcut = undefined; };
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
            <h2 id="client-settings-title">设置</h2>
          </div>
          <label className="settings-nav-search">
            <Icon name="search-20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} />
            <input
              type="search"
              aria-label="搜索设置"
              placeholder="搜索设置"
              value={tabQuery}
              onChange={event => setTabQuery(event.target.value)}
            />
          </label>
          <button
            type="button"
            id="close-client-settings"
            className="close"
            aria-label="关闭客户端设置"
            disabled={busy}
            onClick={close}
          ></button>
        </div>
        <div className="settings-tabs" role={visibleSettingsTabs.length ? "tablist" : undefined} aria-label={visibleSettingsTabs.length ? "设置分类" : undefined} aria-orientation={compact ? "horizontal" : "vertical"} onKeyDown={navigateTabs}>
          {visibleSettingsTabs.map((item, index) => <div key={item.id} className="settings-tab-wrap">
            {index > 0 && item.group !== visibleSettingsTabs[index - 1]?.group && <span className="settings-tab-separator" aria-hidden="true" />}
            <button id={`settings-tab-${item.id}`} role="tab"
              aria-controls={`settings-panel-${item.id}`} aria-selected={activeTab === item.id}
              disabled={busy} tabIndex={activeTab === item.id || index === 0 && !visibleSettingsTabs.some(tab => tab.id === activeTab) ? 0 : -1} onClick={() => { const action = () => void selectTab(item.id); if (dshRuntime.settingsHost && dshRuntime.requestSettingsLeave) dshRuntime.requestSettingsLeave(action); else action(); }}
              >
              <Icon name={item.icon} />
              {item.label}
            </button>
          </div>)}
          {!visibleSettingsTabs.length && <EmptyResults compact title="没有匹配的设置" description="试试其他设置名称。" />}
        </div>
        <section className="settings-page">
        <div className="settings-page-heading">
          {(detailId || detail) && <button className="settings-page-back"
            aria-label={detailId ? '返回插件列表' : `返回${settingsTabs.find(item => item.id === activeTab)?.label}`}
            disabled={busy} onClick={detailId ? backToPlugins : detail?.back}><Icon name="chevron-left-20" /></button>}
          <h2 className="settings-page-title" ref={heading} tabIndex={-1}>{title}</h2>
        </div>
        {confirmClose && <div className="settings-unsaved" role="alert">
          <span>配置尚未保存。关闭会放弃本次修改。</span>
          <div><button ref={continueEditing} type="button" disabled={busy} onClick={async () => {
            afterClose.current = undefined;
            if (route === "portal" && app.connectionSettingsSection === "portal") {
              setConfirmClose(false);
              if (!portalConfigOpen) app.openPortalSettings(true);
            } else if (route !== "connection") {
              if (!await leave()) return;
              app.openConnectionSettings(app.connectionSettingsSection);
            } else setConfirmClose(false);
            heading.current?.focus();
          }}>继续编辑</button>
          <button type="button" disabled={busy} onClick={() => void closeAndContinue(true)}>放弃并关闭</button></div>
        </div>}
        <div className="dialog-body settings-home-body settings-inline-body" ref={body} onScroll={event => pageScroll.current.set(pagePath, event.currentTarget.scrollTop)}>
        <div id="settings-panel-plugins" role="tabpanel" aria-labelledby="settings-tab-plugins" hidden={activeTab !== 'plugins'}>
          <SegmentedTabs className="plugin-library-tabs" hidden={Boolean(detailId)} label="设置中的插件类型" value={pluginKind}
            options={([['town', '官方插件'], ['dsh', '第三方插件']] as const)
              .map(([value, label]) => ({ value, label, id: `settings-plugin-${value}`, controls: `settings-plugin-content-${value}` }))}
            onChange={value => {
              const change = () => setPluginKind(value);
              if (dshRuntime.requestSettingsLeave) dshRuntime.requestSettingsLeave(change);
              else change();
            }} />
          <div id="settings-plugin-content-town" role="tabpanel" aria-labelledby="settings-plugin-town" hidden={pluginKind !== 'town'}>
            {townPlugin ? <PluginCard embedded key={townPlugin.manifest.id} model={plugins} plugin={townPlugin} beforeOpen={() => leave(true)} /> : <div className="settings-plugin-list">{plugins.library.plugins.map(plugin => <button className="settings-plugin-link" key={plugin.manifest.id} onClick={() => setTownPluginId(plugin.manifest.id)}>
              <span><strong>{plugin.manifest.name}</strong><small>{plugin.manifest.description}</small></span><Icon name="chevron-right-20" />
            </button>)}</div>}
            {!plugins.library.plugins.length && <p className="field-help">尚未安装官方插件，可在工具库的 Plugin 中添加。</p>}
          </div>
          <div id="settings-plugin-content-dsh" role="tabpanel" aria-labelledby="settings-plugin-dsh" hidden={pluginKind !== 'dsh'}>
            {open && <div className="dsh-settings-host" ref={dshRuntime.setSettingsHost} />}
          </div>

        </div>
        <div id="settings-panel-work-agents" role="tabpanel" aria-labelledby="settings-tab-work-agents" hidden={activeTab !== 'work-agents'}>
          {open && activeTab === 'work-agents' && <WorkAgentSettings app={app} endpoint={app.snapshot?.settings.hasToken ? app.snapshot.settings.endpoint : ''} />}
        </div>
        <div id="settings-panel-being" role="tabpanel" aria-labelledby="settings-tab-being" hidden={activeTab !== 'being'}>
          {open && activeTab === 'being' && <>
            <SettingsItem label="自主醒来" htmlFor="settings-sbs" description={app.sbsKnown ? "允许 Being 在没有新消息时主动思考与行动。" : "连接 Being 后同步开关状态。"}>
              <input id="settings-sbs" type="checkbox" role="switch" checked={app.sbsKnown && app.sbsEnabled}
                disabled={!app.snapshot?.settings.hasToken || !app.sbsKnown || app.chatLoading || busy} onChange={() => app.toggleSbs()} />
            </SettingsItem>
            <ConnectionSettings model={app} embedded inline />
          </>}
        </div>
        <div id="settings-panel-town" role="tabpanel" aria-labelledby="settings-tab-town" hidden={activeTab !== 'town'}>
          {open && activeTab === 'town' && <TownAuth model={app.town} embedded inline />}
        </div>
        <div id="settings-panel-models" role="tabpanel" aria-labelledby="settings-tab-models" hidden={activeTab !== 'models'}>
          {open && activeTab === 'models' && <>
            <SubagentModelSettings app={app} embedded onBusyChange={setModelBusy} onDetailChange={setModelDetail} detailOpen={Boolean(modelDetail)} />
          </>}
        </div>
        <div id="settings-panel-portal" role="tabpanel" aria-labelledby="settings-tab-portal" hidden={activeTab !== 'portal'}>
          {open && activeTab === 'portal' && <Portal model={app} embedded configuration={
            <div className="portal-config">
              <button className="portal-config-toggle" type="button" aria-labelledby="portal-config-title" aria-describedby="portal-config-description"
                aria-expanded={portalConfigOpen} aria-controls="portal-config-content"
                disabled={busy || !app.snapshot} onClick={() => app.openPortalSettings(!portalConfigOpen)}>
                <span className="portal-config-copy">
                  <strong id="portal-config-title">本机配置</strong>
                  <small id="portal-config-description">{!portalConfigOpen && app.connectionSettingsSection === 'portal' && app.hasConnectionDraft
                    ? '有未保存的修改' : '名称、工作目录、后台常驻与工具权限'}</small>
                </span>
                <Icon name="chevron-down-20" />
              </button>
              <div id="portal-config-content" role="region" aria-labelledby="portal-config-title">
                <AnimatePresence>
                  {portalConfigOpen && <CollapsibleMotion className="portal-config-motion">
                    <ConnectionSettings model={app} embedded inline portalConfiguration />
                  </CollapsibleMotion>}
                </AnimatePresence>
              </div>
            </div>
          } />}
        </div>
        <div id="settings-panel-shortcuts" role="tabpanel" aria-labelledby="settings-tab-shortcuts" hidden={activeTab !== 'shortcuts'}>
          {open && activeTab === 'shortcuts' && <ShortcutSettings />}
        </div>
        <div
          id="settings-panel-appearance"
          role="tabpanel"
          aria-labelledby="settings-tab-appearance"
          hidden={activeTab !== "appearance"}
        >
          <section
            className="settings-group appearance-settings-group"
            aria-labelledby="settings-appearance"
          >
            <h3 id="settings-appearance">外观</h3>
            {open && activeTab === 'appearance' && <AppearanceTheme app={app} />}
            <div className="settings-section-card">
              <div className="reading-setting">
                <label htmlFor="reading-size">
                  阅读字号{" "}
                  <output id="reading-size-value" htmlFor="reading-size">
                    {app.readingSize} px
                  </output>
                </label>
                <input
                  id="reading-size"
                  type="range"
                  min="13"
                  max="21"
                  step="1"
                  value={app.readingSize}
                  style={{ backgroundImage: `linear-gradient(to right, var(--accent) ${(app.readingSize - 13) / 8 * 100}%, var(--line) ${(app.readingSize - 13) / 8 * 100}%)` }}
                  aria-describedby="reading-size-help"
                  onChange={(event) => app.setReadingSize(Number(event.target.value))}
                />
                <div className="reading-sample" aria-label="阅读字号预览">
                  <span>预览</span><p style={{fontSize:app.readingSize, fontFamily: 'var(--theme-font-content, var(--font-sans))'}}>今天，从一个小想法开始。</p>
                </div>
                <div className="reading-setting-footer">
                  <p id="reading-size-help">应用于对话与 Town 正文</p>
                  <button id="reading-reset" type="button" onClick={() => app.setReadingSize(16)}>恢复默认</button>
                </div>
              </div>
            </div>
            <h3>阅读与对话</h3>
            <div className="settings-section-card">
              <SettingsItem label="显示思考链路" htmlFor="show-reasoning" descriptionId="show-reasoning-help" description="查看服务端返回的思考过程与工具调用。关闭时，以省略号气泡提示正在处理。">
                <input id="show-reasoning" type="checkbox" role="switch" aria-label="显示思考链路" aria-describedby="show-reasoning-help"
                  checked={app.showReasoning} onChange={event => app.setShowReasoning(event.target.checked)} />
              </SettingsItem>
              <form className="reading-setting history-setting" onSubmit={event => { event.preventDefault(); app.setChatHistoryLimit(Number(historyLimit)); }}>
                <SettingsItem label="每次加载的历史消息数" descriptionId="chat-history-limit-help" description={`可设为 1–${MAX_CHAT_HISTORY_LIMIT} 条，默认 100 条。保存后用于后续加载，已有记录会保留。`}>
                  <span className="history-setting-input">
                    <input id="chat-history-limit" aria-label="每次加载的历史消息数" type="number" min="1" max={MAX_CHAT_HISTORY_LIMIT} step="1" required
                      value={historyLimit} aria-describedby="chat-history-limit-help" onChange={event => setHistoryLimit(event.target.value)} />
                    <span aria-hidden="true">条</span>
                  </span>
                  <button type="submit" disabled={!validChatHistoryLimit(Number(historyLimit)) || Number(historyLimit) === app.chatHistoryLimit}>保存</button>
                </SettingsItem>
              </form>
              <SettingsItem label="启用场景创建" htmlFor="enable-scene-creation" descriptionId="scene-creation-help" description="在历史对话列表开头显示「新建场景」。">
                <input id="enable-scene-creation" type="checkbox" role="switch" aria-label="启用场景创建"
                  aria-describedby="scene-creation-help" checked={app.sceneCreationEnabled} onChange={event => app.setSceneCreationEnabled(event.target.checked)} />
              </SettingsItem>
            </div>
          </section>
        </div>
        <div
          id="settings-panel-general"
          role="tabpanel"
          aria-labelledby="settings-tab-general"
          hidden={activeTab !== "general"}
        >
          <div hidden={Boolean(detail)}>
          <section className="settings-group general-settings-group" aria-labelledby="settings-downloads-heading">
            <h3 id="settings-downloads-heading">其他</h3>
            <div className="settings-section-card">
              <SettingsItem label={<span id="settings-downloads">下载位置</span>} description={downloadDirectory || '首次下载时选择保存位置'}>
                <button className="download-setting-change" type="button" aria-label="设置下载位置" disabled={choosingDownload} onClick={async()=>{
                  setChoosingDownload(true);setDownloadError('');
                  try {const value=await app.api.downloadDirectory?.(true);if(value)setDownloadDirectory(value);}
                  catch {setDownloadError('无法设置下载位置，请重试');}finally{setChoosingDownload(false);}
                }}>{choosingDownload ? '选择中…' : downloadDirectory ? '更改' : '选择'}</button>
              </SettingsItem>
              {downloadError && <p className="general-setting-help" role="alert">{downloadError}</p>}
            </div>
          </section>
          <section className="settings-group general-settings-group" aria-labelledby="settings-notifications-link-heading">
            <h3 id="settings-notifications-link-heading">通知</h3>
            <div className="settings-section-card">
              <button className="settings-page-link" onClick={() => setGeneralDetail('notifications')}><span><strong>通知设置</strong><small>桌面通知、私信、围炉与对话提醒</small></span><Icon name="chevron-right-20" /></button>
            </div>
          </section>
          <section className="settings-group general-settings-group" aria-labelledby="settings-system-heading">
            <h3 id="settings-system-heading">系统</h3>
            <div className="settings-section-card">
              <SettingsItem label="开机自启" htmlFor="client-startup-input" description={app.clientStartup && !app.clientStartup.supported ? app.clientStartup.message : undefined}>
                <input id="client-startup-input" type="checkbox" role="switch" checked={Boolean(app.clientStartup?.enabled)}
                  disabled={app.startupBusy || !app.clientStartup?.supported} onChange={event => void app.changeClientStartup(event.target.checked)} />
              </SettingsItem>
              {app.clientError && <p className="form-error" id="client-settings-error" role="alert">
                {app.clientError}
              </p>}
              {showFloatingComposerSetting && <SettingsItem label="桌面悬浮输入" htmlFor="floating-composer-input"
                descriptionId="floating-composer-help" description={
                  !app.api.floatingComposer
                    ? '当前客户端未加载悬浮输入功能，请更新或重新启动桌面客户端。'
                    : app.floatingComposerOpen || (app.chatSource && !app.chatLoading)
                    ? '在桌面置顶显示快捷输入和本轮活动。'
                    : 'Being 对话就绪后可开启。'
                }>
                <input id="floating-composer-input" type="checkbox" role="switch" aria-describedby="floating-composer-help"
                  checked={app.floatingComposerOpen}
                  disabled={!app.api.floatingComposer || (!app.floatingComposerOpen && (!app.chatSource || app.chatLoading))}
                  onChange={event => void app.setFloatingComposer(event.target.checked)} />
              </SettingsItem>}
              <button id="open-diagnostics" className="settings-page-link" onClick={() => app.openDiagnostics()}><span><strong>连接诊断</strong><small>检查本机服务与连接，导出诊断报告</small></span><Icon name="chevron-right-20" /></button>
            </div>
          </section>
          </div>
          {open && route === 'diagnostics' && <Diagnostics model={app} embedded />}
          <div hidden={route === 'diagnostics' || generalDetail !== 'notifications'}>
            <div className="settings-section-card">
              <SettingsItem label="桌面通知" htmlFor="notification-enabled"
                descriptionId="notification-enabled-help"
                description={app.notificationSettings ? app.notificationSettings.message || '选择允许显示桌面提醒的通知类型。' : '正在读取通知设置…'}>
                <input id="notification-enabled" type="checkbox" role="switch" aria-label="开启桌面通知" aria-describedby="notification-enabled-help"
                  checked={Boolean(app.notificationSettings?.preferences.enabled)} disabled={app.notificationsBusy || !app.notificationSettings?.supported}
                  onChange={event => void app.changeNotifications({ enabled: event.target.checked })} />
              </SettingsItem>
            </div>
            <section className="settings-group general-settings-group" aria-labelledby="settings-notifications">
              <h3 id="settings-notifications">通知类型</h3>
              <div className="settings-section-card">
                <div className="notification-switches">
                  {([
                    ["mail", "私信", "私信通知"],
                    ["firesides", "围炉", "围炉通知"],
                    ["bonfire", "篝火", "篝火通知"],
                    ["scenes", "对话完成", "对话完成通知"],
                  ] as const).map(([key, title, help]) => (
                    <SettingsItem key={key} label={title} htmlFor={`notification-${key}`}>
                      <input id={`notification-${key}`} type="checkbox" role="switch"
                        aria-label={help}
                        checked={Boolean(app.notificationSettings?.preferences[key])}
                        disabled={app.notificationsBusy || !app.notificationSettings?.supported || !app.notificationSettings.preferences.enabled}
                        onChange={event => void app.changeNotifications({ [key]: event.target.checked })} />
                    </SettingsItem>
                  ))}
                </div>
              </div>
            </section>
            {(import.meta.env.DEV || app.notificationsError) && <div className="general-settings-actions">
              {app.notificationsError && <p className="form-error" role="alert">{app.notificationsError}</p>}
              {import.meta.env.DEV && <button id="notification-test" className="secondary" type="button"
                disabled={app.notificationsBusy || !app.notificationSettings?.supported || !app.notificationSettings.preferences.enabled}
                onClick={() => void app.testNotification()}>发送测试通知</button>}
            </div>}
          </div>
        </div>
        <div
          id="settings-panel-apps"
          role="tabpanel"
          aria-labelledby="settings-tab-apps"
          hidden={activeTab !== "apps"}
        >
          {open && activeTab === 'apps' && <ConnectorSettings model={app} onDetailChange={setConnectorDetail} />}
        </div>
        </div>
        </section>
      </div>
    </Dialog>
  );
});

export const ConnectionSettings = memo(function ConnectionSettings({ model, embedded = false, inline = false, locked = false, portalConfiguration = false }: { model: AppModel; embedded?: boolean; inline?: boolean; locked?: boolean; portalConfiguration?: boolean }) {
  useSyncExternalStore(model.subscribe, () => model.settingsOpen ? model.getVersion() : -1);
  const app = model;
  const form = app.form;
  const saving = app.saving || locked;
  const section = app.connectionSettingsSection;
  const error = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (app.settingsOpen && app.formError) error.current?.focus();
  }, [app.settingsOpen, app.formError]);
  const imported = Boolean(form?.portalConfigPath);
  return (
    <SettingsSurface embedded={embedded} className={inline ? "settings-inline-form" : undefined}
      open={portalConfiguration || app.settingsOpen}
      busy={saving}
      onClose={() => app.closeSettings()}
      id="settings-dialog"
    >
      <form
        id="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          void app.saveSettings();
        }}
      >
        {!embedded && <div className="dialog-heading">
          <div className="dialog-heading-main">
            <h2>连接与设置</h2>
            <NavigationControls back={app.settingsRoute === "connection" && !saving ? app.returnToClientSettings : undefined} />
          </div>
          <button
            type="button"
            id="close-settings"
            disabled={saving}
            className="close"
            aria-label="关闭设置"
            onClick={() => app.closeSettings()}
          ></button>
        </div>}
        <fieldset className="dialog-body settings-fields" disabled={saving}>
          {section === 'being' && <>
          <SettingsField label="Being 完整连接地址" htmlFor="connection-link" descriptionId="connection-help" description="从创建 Being 的页面或管理员处取得包含 token 的完整 Loom 地址；普通聊天网址或 Being 名称不能代替。凭据加密保存在本机，请勿公开分享。">
          <input
            id="connection-link"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={form?.connectionLink || ""}
            onChange={(event) =>
              app.editForm("connectionLink", event.target.value)
            }
            required={!app.snapshot?.settings.hasToken}
            placeholder={
              app.snapshot?.settings.hasToken
                ? `${app.snapshot.settings.endpoint}/ · 已安全保存，留空保留`
                : "https://echo.beings.town/your_being/?token=…"
            }
          />
          </SettingsField>
          </>}
          {section !== 'being' && !app.snapshot?.settings.hasToken && <p className="field-help">
            请先连接 Being，再保存本机配置。<button type="button" className="text-button" onClick={() => app.openConnectionSettings()}>前往 Being 连接</button>
          </p>}
          {section === 'portal' && <>
            <div className="portal-config-fields">
              <SettingsField label="本机 Portal 名称" htmlFor="portal-name-input" descriptionId="portal-name-help" description={app.portalNameHelp}>
                <input
                  id="portal-name-input"
                  required
                  maxLength={80}
                  pattern={"[a-zA-Z0-9_\\-]+"}
                  value={form?.portalName || ""}
                  onChange={event => app.editForm("portalName", event.target.value)}
                />
              </SettingsField>
              <SettingsField label="工作目录" htmlFor="workspace-input" description="Being 通过本机 Portal 访问的默认目录。">
                <div className="picker">
                  <input
                    id="workspace-input"
                    required
                    value={form?.workspace || ""}
                    onChange={event => app.editForm("workspace", event.target.value)}
                    readOnly={imported}
                  />
                  <button
                    type="button"
                    data-pick="workspace"
                    disabled={imported}
                    onClick={() => void app.run(async () => {
                      const value = await app.api.choose("workspace");
                      if (value) app.editForm("workspace", value);
                    })}
                  >
                    选择…
                  </button>
                </div>
              </SettingsField>
            </div>
            <p className="field-help" id="existing-config-note" hidden={!imported}>
              {imported
                ? `沿用现有配置：${form?.portalConfigPath}。工作目录、命令、截图及扩展工具以该文件为准；在原配置中修改后重启 Portal 生效。`
                : ""}
            </p>
            <section className="portal-config-options" aria-labelledby="portal-config-runtime">
              <h3 id="portal-config-runtime">运行与工具</h3>
              <SettingsItem label="Portal 后台常驻与登录自启" description="打开客户端时自动启动 Portal；退出后继续运行，连续故障最多重试 5 次。未启用时，退出客户端后停止。" htmlFor="background-input">
                <input
                  id="background-input"
                  type="checkbox"
                  role="switch"
                  checked={Boolean(form?.backgroundEnabled)}
                  disabled={app.snapshot?.background?.supported === false}
                  onChange={(event) =>
                    app.editForm("backgroundEnabled", event.target.checked)
                  }
                />
              </SettingsItem>
              <SettingsItem label="允许命令执行" description="同时受下方电脑操作权限约束" htmlFor="exec-input">
                <input
                  id="exec-input"
                  type="checkbox"
                  role="switch"
                  checked={Boolean(form?.allowExec)}
                  onChange={(event) =>
                    app.editForm("allowExec", event.target.checked)
                  }
                />
              </SettingsItem>
              <SettingsItem label="启用 Kits 与自定义工具" description="允许调用已安装的扩展和工具" htmlFor="kits-input">
                <input
                  id="kits-input"
                  type="checkbox"
                  role="switch"
                  checked={Boolean(form?.kitsEnabled)}
                  onChange={(event) =>
                    app.editForm("kitsEnabled", event.target.checked)
                  }
                />
              </SettingsItem>
            </section>
            <section className="permission-settings-section" aria-labelledby="portal-permissions-heading">
              <h3 id="portal-permissions-heading" className="permission-section-heading">访问权限</h3>
              <PermissionPicker value={form?.permissionMode ?? 'supervised'} onChange={mode => app.editForm('permissionMode', mode)}/>
              <p className="permission-note">仅适用于 Portal 调用，主助手和子代理共用。</p>
            </section>
          </>}
          {section === 'subagent' && <div className="settings-item-list">
            <p className="field-help">subagent 随客户端自动启用，并直接继承当前 Being 的模型、接口和思考强度。请在“模型”设置中修改。</p>
          </div>}
          <p ref={error} tabIndex={-1} className="form-error" id="settings-error" role="alert">
            {app.formError}
          </p>
        </fieldset>
        <div className="dialog-footer">
          <span>{app.hasConnectionDraft ? "尚未保存 · 保存会一并应用 Being、Portal 与子代理的待保存配置" : "修改后保存生效，验证连接后启动 Portal"}</span>
          {app.hasConnectionDraft && <button type="button" disabled={saving} onClick={() => app.discardConnectionDraft()}>放弃修改</button>}
          <button
            className="primary"
            id="save-settings"
            type="submit"
            disabled={saving || section !== 'being' && !app.snapshot?.settings.hasToken}
          >
            {saving ? (form?.subagentSetup ? "正在连接、安装并配置…" : "正在连接…") : section === 'portal' ? "保存并启动 Portal" : "保存、连接并启动"}
          </button>
        </div>
      </form>
    </SettingsSurface>
  );
});
