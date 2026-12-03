import { Work } from './components/work';
import { WorkspaceDrawer, DrawerPresence } from "../shared/components/workspace-drawer";
import { HomeFileViewer } from './components/home-file-viewer';
import { IconButton } from '../shared/components/icon-button';
import { Icon } from '../shared/icons/icon';
import { Toast } from '../shared/components/toast';
import { DshPluginSurfaces } from '../plugins/dsh/page';
import {AttachmentFileViewer} from './components/attachment-file-viewer';
import {AttachmentImageViewer} from './components/attachment-image-viewer';
import { useEffect, useLayoutEffect, useRef } from "react";
import type { AppModel } from "./models/app";
import { useModel } from "../shared/hooks/use-model";
import { usePointerFocus } from '../shared/hooks/use-pointer-focus';
import { presentColorScheme, renderedColorScheme } from '../shared/color-scheme';
import { useChatBridge } from "./hooks/use-chat-bridge";
import { WorkspaceNavigation, BeingInfo } from "./components/workspace-navigation";
import { PanelResizeHandle, usePanelWidth } from "../shared/components/panel-resize";
import { UIExamplesPlace } from "./components/ui-examples-place";
import { Topbar } from "./components/topbar";
import { SceneRibbon, Companion } from "./components/workspace";
import { Browser } from "../browser/page";
import { Portal } from "../portal/page";
import { Town } from "../town/page";
import { TownAuth } from "../town/components/auth";
import { TownComposer } from "../town/components/composer";
import { KitInstall } from "../town/components/kit-install";
import { KitDelete } from "../town/components/kit-delete";
import { ChatSearch } from "./components/search";
import { ConnectionSettings, ClientSettings } from "./components/settings";
import { SubagentModelSettings } from "./components/subagent-model-settings";
import { SubagentTasks } from "./components/subagent-tasks";
import { Diagnostics } from "./components/diagnostics";
import { WorkBlockerDialog } from './components/work-blocker-dialog';
import { PermissionSettings, ToolApprovalDialog } from './components/permissions';
import { EditContextMenu } from "../shared/components/context-menu";
import { CodeClipboard } from "../shared/components/clipboard";
import { PlaceHeading } from "./components/navigation";
import { Plugins, PluginCommands, PluginSlots, PluginSidebar } from '../plugins/page';
import logo from "../../../resources/branding/logo.png";
import logoWhite from "../../../resources/branding/logo-white.png";
export function App({ model }: { model: AppModel }) {
  const app = useModel(model),
    frame = useRef<HTMLIFrameElement>(null);
  const chatPanel = useRef<HTMLElement>(null);
  const [chatWidth, setChatWidth] = usePanelWidth("chat", 640);
  const [planChatWidth, setPlanChatWidth] = usePanelWidth("plan-chat", 360);
  const planLayout = app.view === 'work';
  const activeChatWidth = planLayout ? planChatWidth : chatWidth;
  usePointerFocus();
  useChatBridge(app, frame);
  useEffect(() => app.start(), [app]);
  useEffect(() => app.api?.onWorkChanged?.(endpoint => {
    if (endpoint !== app.snapshot?.settings.endpoint) return;
    window.dispatchEvent(new Event('beings:work-changed'));
    if (app.chatSource) app.post({ type: 'beings:work-changed', revision: new URL(app.chatSource).searchParams.get('revision') });
  }), [app]);
  const previousStartupNotice = useRef('');
  useEffect(() => {
    const notice = app.snapshot?.notice || '';
    if (notice) app.toast(notice);
    else if (previousStartupNotice.current && app.toastMessage === previousStartupNotice.current) app.toast('');
    previousStartupNotice.current = notice;
  }, [app, app.snapshot?.notice]);
  useLayoutEffect(() => {
    presentColorScheme(renderedColorScheme(app.theme));
  }, [app.theme]);
  useEffect(() => {
    const changed = () => { app.postAppearance(); app.changed(); };
    window.addEventListener('town:appearance-changed', changed);
    return () => window.removeEventListener('town:appearance-changed', changed);
  }, [app]);
  useLayoutEffect(() => {
    document.documentElement.dataset.platform = app.api?.platform || "";
    document.documentElement.style.setProperty(
      "--reading-size",
      app.readingSize + "px",
    );
    document.body.dataset.view = app.view;
  }, [app.view, app.readingSize, app.api]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (app.startup !== "ready") return;
      const dialog = document.querySelector("dialog[open]");
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'p' && !dialog) {
        event.preventDefault(); app.plugins.showCommands(true); return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "f" &&
        !dialog
      ) {
        event.preventDefault();
        app.openSearch();
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "1" && !dialog) {
        event.preventDefault();
        void app.returnToMainChat();
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "," && !dialog) {
        event.preventDefault();
        void app.openClientSettings();
      }
      if (event.key === "Escape" && !dialog && app.workspace.open)
        app.workspace.toggle(false);
    };
    // Capture before focused controls can consume app-level shortcuts.
    document.addEventListener("keydown", keyboard, true);
    return () => document.removeEventListener("keydown", keyboard, true);
  }, [app]);
  return (
    <HomeFileViewer api={app.api.home} frame={frame} scope={app.chatSource} onNotice={app.toast}>
      <CodeClipboard.Provider value={app.api.copyText}>
      <AttachmentFileViewer scope={`${app.chatSource}:${app.snapshot?.chatScene?.scene_id || ''}:${app.view === 'work'}`} frame={frame}>
      <DshPluginSurfaces />
      <AttachmentImageViewer key={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}`} frame={frame}/>
      <section
        id="startup-screen"
        className="startup-screen"
        aria-busy={app.startup === "loading"}
        aria-label="客户端启动"
        hidden={app.startup === "ready"}
      >
        <div className="startup-content">
          <img className="town-logo-light" src={logo} alt="Portal Desktop" width={56} height={56} />
          <img className="town-logo-dark" src={logoWhite} alt="Portal Desktop" width={56} height={56} />
          <span
            id="startup-spinner"
            className="startup-spinner"
            aria-hidden="true"
            hidden={app.startup !== "loading"}
          />
          <p id="startup-message" role="status">
            {app.startup === "error"
              ? "配置加载未完成，请重试。原配置不会被覆盖。"
              : "正在加载配置并恢复连接…"}
          </p>
          <button
            id="startup-retry"
            className="secondary"
            hidden={app.startup !== "error"}
            onClick={() => void app.initialize()}
          >
            重试
          </button>
        </div>
      </section>
      <main id="client-main" hidden={app.startup !== "ready"}>
        <div className="workspace-body">
          {app.api.platform === 'darwin' && <div className="workspace-window-drag" aria-hidden="true" />}
          <WorkspaceNavigation app={app} />
          <div className="workspace-stage">
            <div className={`workspace-content${planLayout ? ' plan-layout' : ''}${app.view !== "chat" && app.chatSplitOpen ? " split-chat" : ""}`}>
            <WorkspaceDrawer as="section" fluid ref={chatPanel} id="chat-view" className="view" open={app.view === "chat" || app.chatSplitOpen}
              style={{ "--chat-pane-width": `${activeChatWidth}px` } as import("react").CSSProperties}>
              <Topbar model={app} />
              <SceneRibbon model={app.workspace} />
              <PanelResizeHandle panel={chatPanel} label="调整并排对话宽度" edge="right" width={activeChatWidth} onResize={planLayout ? setPlanChatWidth : setChatWidth} initial={planLayout ? 360 : 640} min={300} max={1000} disabled={app.view === "chat" || !app.chatSplitOpen} />
              <div
                id="welcome"
                hidden={!app.snapshot || app.snapshot.settings.hasToken}
              >
                <div className="welcome-intro">
                  <img
                    className="welcome-logo town-logo-light"
                    src={logo}
                    alt="Portal Desktop"
                    width={88}
                    height={88}
                  />
                  <img className="welcome-logo town-logo-dark" src={logoWhite} alt="Portal Desktop" width={88} height={88} />
                  <h1>从一个想法开始</h1>
                  <p>连接你的 Being，在同一个工作台里对话、读资料、逛小镇。</p>
                </div>
                <button
                  className="welcome-connect"
                  id="connect-button"
                  onClick={() => app.showSettings()}
                >
                  <span>连接我的 Being</span>
                  <Icon name="arrow-up-right-16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
                </button>
              </div>
              <iframe
                id="chat-frame"
                ref={frame}
                title="Being 对话"
                hidden={!app.snapshot?.settings.hasToken}
                sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
                src={app.chatSource || undefined}
                onLoad={() => {
                  if (app.chatSource) app.frameLoaded();
                }}
              />
              <Companion model={app.workspace} />
            </WorkspaceDrawer>
            <DrawerPresence open={app.view !== "chat"}>{app.view !== "chat" && <WorkspaceDrawer as="section" id="place-panel" className="place-surface central-place" aria-labelledby="view-title">
              <PlaceContent app={app} view={app.view} />
            </WorkspaceDrawer>}</DrawerPresence>
            </div>
          </div>
          <SubagentTasks app={app} />
          <BeingInfo app={app} />
          <DrawerPresence open={app.subagentSettingsOpen && !app.settingsRoute}>{app.subagentSettingsOpen && !app.settingsRoute && <SubagentModelSettings app={app} />}</DrawerPresence>
          <DrawerPresence open={app.view === "chat" && (!app.subagentSettingsOpen || Boolean(app.settingsRoute))}>{app.view === "chat" && (!app.subagentSettingsOpen || Boolean(app.settingsRoute)) && <PluginSidebar model={app.plugins} theme={app.colorScheme} contextKey={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}:${app.town.live?.generation}`} />}</DrawerPresence>
          <Browser model={app} />
        </div>
      </main>
      {!app.settingsRoute && <Diagnostics model={app} />}
      <ChatSearch model={app} />
      <PluginCommands model={app.plugins} />
      <TownComposer model={app.town} />
      {app.settingsRoute !== "town" && <TownAuth model={app.town} />}
      <ClientSettings model={app} />
      {!app.settingsRoute && <ConnectionSettings model={app} />}
      <KitInstall model={app.town} />
      <KitDelete model={app.town} />
      <PermissionSettings app={app}/>
      {app.snapshot?.settings.hasToken && app.work.endpoint && <WorkBlockerDialog key={app.work.endpoint} app={app}/>}
      <ToolApprovalDialog app={app}/>
      <Toast message={app.toastMessage} copied={app.toastCopied} tone={app.toastTone} />
      <EditContextMenu edit={app.api.editSelection} rootSelector="#client-main, dialog[open]"
        selectionSelector=".reading-text, .chat-message-body, .dialog-body pre" />
      </AttachmentFileViewer>
      </CodeClipboard.Provider>
    </HomeFileViewer>
  );
}
// Keep the rendered destination stable while its drawer exits. The model can
// stop background work immediately without replacing the departing page.
function PlaceContent({ app, view }: { app: AppModel; view: string }) {
  useModel(app.town);
  const plugins = useModel(app.plugins);
  const selectedPlugin = plugins.selected?.placement === 'page'
    ? plugins.library.plugins.find(plugin => plugin.enabled && plugin.manifest.id === plugins.selected?.id)
    : undefined;
  if (view === "work") return <Work app={app} />;
  return (
    <>
      <PlaceHeading
        view={view}
        title={view === 'ui-examples' ? '智能交互示例' : view === 'plugins' ? selectedPlugin?.manifest.name : undefined}
        actions={view !== 'ui-examples' && <>
          <PluginSlots model={app.plugins} />
          {view === 'plugins' && <IconButton className="plugin-manage-button" label="管理插件" onClick={() => plugins.manage()}>
            <Icon name="more-filled" />
          </IconButton>}
        </>}
        chatExpanded={app.chatSplitOpen}
        onToggleChat={app.toggleChatSplit}
        navigate={app.navigate}
        onBack={view !== "ui-examples" && (app.settingsRoute === "portal" || app.town.returnView) ? app.returnFromPlace : undefined}
        onForward={view !== "ui-examples" && app.town.forwardView ? app.forwardFromPlace : undefined}
        onClose={view === "ui-examples" ? () => app.returnFromUIExamples() : app.closePlace}
      />
      {view === "ui-examples" ? <UIExamplesPlace key={`${app.chatSource}:${app.snapshot?.chatScene?.scene_id || ""}`} app={app} /> : <div className="plugin-place-layout">
        <div className="plugin-place-main">
          {view === "portal" ? <Portal model={app} /> : view !== "plugins" && <Town model={app.town} visible />}
          {view === 'plugins' && <Plugins model={app.plugins} theme={app.colorScheme} contextKey={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}:${app.town.live?.generation}`} />}
        </div>
        <PluginSidebar model={app.plugins} theme={app.colorScheme} contextKey={`${app.chatSource}:${JSON.stringify(app.snapshot?.chatScene)}:${app.town.live?.generation}`} />
      </div>}
    </>
  );
}
