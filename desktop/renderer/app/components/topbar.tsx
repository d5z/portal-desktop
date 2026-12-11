import { shortcutAria, shortcutKeys, shortcutLabel, useShortcutBindings } from '../../shared/shortcuts';
import { ChatHistoryPicker } from '../../shared/components/chat-history-picker';
import { AnimatePresence } from "motion/react";
import { DropdownMenuMotion } from "../../shared/components/animate-ui/dropdown-menu-motion";
import { NavigationMenuMotion } from "../../shared/components/animate-ui/navigation-menu-motion";
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { NavigationIcon } from '../../shared/icons/navigation';
import { SbsControl } from "../../shared/components/sbs-control";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AppModel } from "../models/app";
import { useModel } from "../../shared/hooks/use-model";
import { UpdateProgress } from "./update-progress";
import { PortalStatus, portalStatus, portalDisplayName } from '../../portal/status';
import { GettingStarted } from './getting-started';
import { SceneCreationForm } from './scene-creation-form';
import { TOWN_ORIGIN } from '../../../shared/town-client';
import styles from './topbar.module.scss';
export function Topbar({ model }: { model: AppModel }) {
  const app = useModel(model);
  // Body portals escape the hidden startup shell; mount them only when it is ready.
  return app.startup === 'ready' ? <ReadyTopbar model={app} /> : null;
}
function ReadyTopbar({ model: app }: { model: AppModel }) {
  const settingsKeys = shortcutKeys('settings', useShortcutBindings());
  const town = useModel(app.town);
  const [expanded, setExpanded] = useState(false),
    [help, setHelp] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [creatingScene, setCreatingScene] = useState(false);
  const options = useRef<HTMLDetailsElement>(null),
    trigger = useRef<HTMLElement>(null);
  const helpButton = useRef<HTMLButtonElement>(null),
    backButton = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const pendingSectionFocus = useRef<"help" | "back" | null>(null);
  useLayoutEffect(() => {
    // The target is hidden until React commits the new section. Focusing it
    // inside the click/Escape handler fails and leaves the next key on body.
    if (expanded && pendingSectionFocus.current) {
      const target = pendingSectionFocus.current === "back" ? backButton : helpButton;
      target.current?.focus();
    }
    pendingSectionFocus.current = null;
  }, [expanded, help]);
  const showHelp = (open: boolean) => {
    pendingSectionFocus.current = open ? "back" : "help";
    setHelp(open);
  };
  useLayoutEffect(() => {
    if (expanded && pendingFocus.current !== null) {
      const buttons = options.current?.querySelectorAll<HTMLButtonElement>(
        "#options-home button:not(:disabled)",
      );
      if (buttons?.length)
        buttons[
          (pendingFocus.current + buttons.length) % buttons.length
        ]?.focus();
      pendingFocus.current = null;
    }
  }, [expanded]);
  const toggle = (open: boolean, restore = false) => {
    pendingSectionFocus.current = null;
    if (open) setHelp(false);
    setExpanded(open);
    if (restore) trigger.current?.focus();
  };
  useEffect(() => {
    const outside = (event: Event) => {
      if (!options.current?.contains(event.target as Node)) setExpanded(false);
    };
    const blur = () => setExpanded(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", blur);
    };
  }, []);
  const hasToken = app.hasToken;
  const beingName = app.homeState?.beingName || town.displayName || app.snapshot?.settings.being || "Being";
  const scene = hasToken && !app.subagentSettingsOpen ? app.snapshot?.chatScene : undefined;
  const sessions = app.snapshot?.chatSessions ?? [];
  const canCreateScene = app.canCreateChatScene;
  const checkingUpdate = app.updateChecking || app.update?.phase === "checking";
  const updateActivity = app.update?.activity;
  const localStatus = portalStatus(app.snapshot);
  const downloadUpdate = () => {
    toggle(false, true);
    void app.downloadClientUpdate();
  };
  return (
    <header className={`topbar ${styles.bar}`}>
      {scene ? <div className={styles.sceneName} title={scene.scene_meta.scene_label}>
        {sessions.length > 1 || canCreateScene
          ? <ChatHistoryPicker key={app.snapshot?.settings.endpoint} sessions={sessions} current={scene.scene_id}
            activity={app.chatSceneStatuses.current}
            select={id => void app.run(() => app.changeChatSession('select', id))} remove={id => app.changeChatSession('delete', id)}
            onCreate={canCreateScene ? () => setCreatingScene(true) : undefined} />
          : <span>{scene.scene_meta.scene_label}</span>}
        {canCreateScene && creatingScene && <SceneCreationForm create={name => app.changeChatSession('create', name)} close={() => setCreatingScene(false)} />}
      </div> : <div aria-hidden="true" />}
      <div className="pair-name" hidden={app.subagentSettingsOpen}>
        {app.beingConnected && !hasToken ? <span id="conversation-name">{beingName}</span> :
          <SbsControl name={beingName} known={hasToken && app.sbsKnown && !app.chatLoading} enabled={app.sbsEnabled}
          origin={app.chatSbsOrigin} phase={app.chatSbsPhase} showContent={app.chatShowSbsMessages} allScenes={app.chatHistoryScope==='all'}
          visibilityReady={hasToken && !app.chatLoading && !!app.chatSbsSceneId && app.chatSbsSceneId===app.snapshot?.chatScene?.scene_id}
          onVisibility={show=>app.changeChatSbsVisibility(show)} onToggle={()=>app.toggleSbs()} />}
      </div>
      <div className="topbar-actions">
        <IconButton
          id="refresh-chat"
          className="topbar-icon-button"
          label="刷新 Being 对话"
          disabled={!app.chatSource || app.chatLoading}
          aria-busy={app.chatLoading}
          onClick={() => {
            if (app.snapshot) app.applySnapshot(app.snapshot, true);
          }}
        >
          <Icon name="refresh" />
        </IconButton>
        {app.beingConnected && app.view === "chat" && !app.subagentSettingsOpen && <IconButton
          id="toggle-being-info" className="topbar-icon-button" label="资料"
          aria-controls="being-info" aria-expanded={app.beingInfoOpen} onClick={app.toggleBeingInfo}>
          <Icon name="person" />
        </IconButton>}
        {createPortal(<div className="rail-update">
        <UpdateProgress
          state={app.update}
          onDownload={downloadUpdate}
          onCancel={() => void app.run(() => app.api.cancelUpdate())}
          onInstall={() => void app.run(() => app.api.installUpdate())}
        />
        </div>, document.body)}
        {createPortal(<details
          className="rail-settings-menu"
          id="conversation-options"
          ref={options}
          open={expanded}
          onClick={(event) => {
            const button = (event.target as Element).closest("button");
            if (
              button &&
              button.id !== "check-updates" &&
              button !== helpButton.current &&
              button !== backButton.current
            )
              toggle(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (help) {
                showHelp(false);
              } else toggle(false, true);
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!expanded) {
                pendingFocus.current = event.key === "ArrowDown" ? 0 : -1;
                toggle(true);
                return;
              }
              const buttons = [
                ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  `${help ? "#options-secondary" : "#options-home"} button:not(:disabled)`,
                ),
              ];
              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              buttons[
                (index +
                  (event.key === "ArrowDown" ? 1 : index < 0 ? 0 : -1) +
                  buttons.length) %
                  buttons.length
              ]?.focus();
            }
          }}
        >
          <summary
            id="options-trigger"
            ref={trigger}
            aria-label="客户端设置"
            title="客户端设置"
            aria-expanded={expanded}
            onClick={(event) => {
              event.preventDefault();
              toggle(!expanded);
            }}
          >
            <NavigationIcon name="rail-settings" />
          </summary>
          <AnimatePresence>{expanded && <DropdownMenuMotion className="options-menu">
            <NavigationMenuMotion className="options-viewport" page={help ? "help" : "home"} forward={help}>
            {!help ? <div id="options-home">
              <button type="button" id="local-portal-status" className="options-portal-status"
                aria-label={`本机 Portal：${localStatus.label}，查看运行状态`}
                title={`${portalDisplayName(app.snapshot)} · ${localStatus.label}${localStatus.message ? `\n${localStatus.message}` : ''}`}
                onClick={() => app.openPortalSettings()}>
                <span className="options-portal-copy">
                  <strong>{portalDisplayName(app.snapshot)}</strong>
                  <span className="options-portal-meta"><span>本机 Portal</span><PortalStatus status={localStatus} /></span>
                </span>
                <Icon name="chevron-right-20" className="options-portal-chevron" />
              </button>
              <button
                id="client-settings-button" aria-keyshortcuts={shortcutAria(settingsKeys)}
                onClick={() => void app.openClientSettings()}
              >
                <Icon name="menu-settings" className="options-icon" /><span>设置</span>{settingsKeys[0] && <small>{shortcutLabel(settingsKeys[0])}</small>}
              </button>
              <button
                id="options-help"
                ref={helpButton}
                aria-controls="options-secondary"
                aria-expanded={help}
                onClick={() => showHelp(true)}
              >
                <Icon name="menu-help" className="options-icon" /><span>对话与帮助</span><span className="options-trailing" aria-hidden="true">›</span>
              </button>
              <button
                id="check-updates"
                disabled={checkingUpdate || Boolean(updateActivity && updateActivity.phase !== "ready")}
                onClick={() => {
                  if (updateActivity?.phase === "ready") {
                    toggle(false, true);
                    void app.run(() => app.api.installUpdate());
                  } else if (app.update?.phase === "available") {
                    downloadUpdate();
                  } else void app.checkClientUpdates();
                }}
              >
                <Icon name="menu-update" className="options-icon" /><span>{updateActivity?.phase === "ready" ? "安装更新"
                  : updateActivity ? updateActivity.phase === "installing" ? "正在安装…" : "正在下载更新…"
                  : checkingUpdate ? "正在检查更新…"
                  : app.update?.phase === "available" ? "下载更新" : "检查更新"}</span>
                {app.update?.phase === "available" && <small>v{app.update.latestVersion}</small>}
              </button>
              <button type="button" id="open-changelog"
                onClick={() => void app.run(() => app.api.openBrowser(`${TOWN_ORIGIN}/changelog?group=desktop`))}>
                <Icon name="external-link" className="options-icon" /><span>查看更新日志</span>
              </button>
              <button
                id="collect-logs"
                disabled={app.collectingLogs}
                onClick={() => void app.collectLogs()}
              >
                <Icon name="menu-logs" className="options-icon" /><span>{app.collectingLogs ? '正在收集日志…' : '收集日志'}</span>
              </button>
              {app.api.home && (app.homeState?.authenticated || hasToken) &&
                <button type="button" id="account-sign-out" disabled={!!app.homeBusy}
                  onClick={() => void app.homeAction('logout')}>
                  <Icon name="menu-sign-out" className="options-icon" /><span>退出登录</span>
                </button>}
              <span id="client-version" aria-label="当前客户端版本">
                {app.update?.currentVersion ? `v${app.update.currentVersion}` : "正在读取版本…"}
              </span>
            </div> : <div id="options-secondary">
              <button
                id="options-back"
                ref={backButton}
                onClick={() => showHelp(false)}
              >
                ‹ 返回
              </button>
              <div className="options-divider" />
              <button id="open-getting-started" onClick={() => { toggle(false, true); setGuideOpen(true); }}>
                连接与使用指南
              </button>
              {app.homeState?.homeBound && app.homeState.beingConnection === 'unavailable' &&
                <button disabled={!!app.homeBusy} onClick={() => void app.homeAction('retry-being')}>重试 Being 连接</button>}
              {app.homeState?.homeBound && app.homeState.beingConnection === 'ready' && app.homeState.localPortalUnavailable &&
                <span>此 Being 的本机 Portal 暂不可用</span>}
              <button
                data-chat-action="being"
                disabled={!hasToken}
                onClick={() => app.chatAction("being")}
              >
                关于 Being
              </button>
              <button
                id="open-town-guide"
                onClick={() => void app.run(() => app.api.openTownLink("/"))}
              >
                小镇说明
              </button>
              <button
                data-chat-action="privacy"
                disabled={!hasToken}
                onClick={() => app.chatAction("privacy")}
              >
                隐私说明
              </button>
            </div>}
            </NavigationMenuMotion>
          </DropdownMenuMotion>}</AnimatePresence>
        </details>, document.body)}
        {guideOpen && createPortal(<GettingStarted app={app} onClose={() => setGuideOpen(false)} />, document.body)}
      </div>
    </header>
  );
}
